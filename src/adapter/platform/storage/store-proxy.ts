/**
 * 多重タブの storage proxy(#177 ── 設計 doc §4.5「BroadcastChannel での読取追従」の実体)。
 *
 * SAHPool は実質単一接続なので、DB(sqlite worker)を開けるのは lease 保持タブ
 * (holder)だけ。2 枚目以降(follower)は **holder 経由で**同じ storage protocol を話す:
 *
 *   follower の ProxyStoreClient ──(BroadcastChannel)── holder の StoreProxyHost ── 実 worker
 *
 * - **書込も通す**(user 要望: 複数タブで別々のノートを編集したい)。書込は holder の
 *   worker(単一 queue)が直列化する。**同じノート**の同時編集だけを per-lid の
 *   編集ロックで止める ── last-write-wins のデータ欠損を作らない(CLAUDE.md §7 の向き)。
 * - mutation が通るたび holder が 'changed' を放送し、**発信者以外の**タブが取り込んで
 *   描き直す(発信者の state は自分の dispatcher が既に更新している)。
 * - holder が閉じると Web Locks が待ち行列の先頭タブへ lease を渡す ── そのタブは
 *   `promote()` で**その場で実 worker に乗り換え**、新しい holder になる(reload 不要。
 *   編集中の下書きもタブの中で生き続ける)。
 * - 旧ビルドの holder(この proxy を持たない)相手では handshake が時間切れになる ──
 *   呼び側は従来の「別のタブで開いています」待機に落とす(graceful fallback)。
 *
 * ⚠ BroadcastChannel は **transfer できない**(structured clone のみ)が、この protocol の
 *   payload は文字列と小さな行 object だけ(asset の bytes は IDB Blob 直読みで通らない)。
 * ⚠ postMessage は**自分の channel instance には配られない** ── 'changed' の
 *   「発信者以外」はこの性質 + origin 判定の両方で守る(host は発信者の代理で放送するため)。
 */
import type { InitResult, RequestFor, ResultMap, StorageRequest } from './protocol';

/**
 * StoreClient と同じ口。実 worker(StoreClient)と proxy(ProxyStoreClient)を
 * 呼び側で差し替えられるようにするための最小面。
 */
export interface StoreClientLike {
  request<Op extends StorageRequest['op']>(req: RequestFor<Op>): Promise<ResultMap[Op]>;
  terminate(): void;
}

export const STORE_PROXY_CHANNEL = 'pkc3-store-proxy';

/** follower の要求に holder が応えない(旧ビルド / 死んだ直後)と判断するまで。 */
export const HANDSHAKE_TIMEOUT_MS = 1500;
/** 要求→応答の上限。超えたら reject(永久 hang を作らない ── StoreClient と同じ規律)。 */
export const REQUEST_TIMEOUT_MS = 10_000;

/** 本体のタブが「いま重い保守の最中」と放送する種類(依頼 359)。いまは保存領域を縮めるだけ。 */
export type HolderBusy = 'vacuum';

/** 保存領域を縮めている間の断り文(書き込み / 読み)。画面の字 ── 「保存領域を縮める」はシステムのボタンの字。 */
export const VACUUM_WRITE_TEXT = '本体のタブで保存領域を縮めています。終わると保存されます';
export const VACUUM_READ_TEXT = '本体のタブで保存領域を縮めています。終わってからもう一度お試しください';

/**
 * 🔴 **応答が無かった要求の断り文**(#1087、複数タブの見直し J5)。
 *
 * ⚠ 応答が無いのは、たいてい**メインのタブが別の重い処理で塞がっている**ときである ──
 *   要求そのものは届いて並んでおり、**塞がりが解けた後に実行される**(取り消す口は無い)。
 *   書き込みに「通信できません」とだけ言うと、user は**保存されなかった**と読んで打ち直し、
 *   後から両方が入る(追記が 2 回入る)。
 * 🔑 だから書き込みのときは「**保存されたかどうか分からない**」と言い、確かめる手を添える。
 *   読みだけの要求は今までどおり(後から何も起きない)。
 */
export function timeoutText(op: StorageRequest['op'], busy: HolderBusy | null = null): string {
  /**
   * 🔴 **本体が保存領域を縮めている最中なら、そのことを言う**(依頼 359)。⚠ 直す前は 1GB で 13〜18 秒かかる縮めの間、
   *   ほかのタブの保存が 10 秒で理由なく「応答がありません」になった ── 縮めている最中だとは出なかった。
   *   要求は本体に並んでいて、縮め終わった後に実行される(書き込みは取り消す口が無い)ので、書き込みは
   *   「終わると保存されます」と言い切れる。読みだけの要求は後から何も起きない。
   */
  if (busy === 'vacuum') return MUTATING_OPS.has(op) ? VACUUM_WRITE_TEXT : VACUUM_READ_TEXT;
  return MUTATING_OPS.has(op)
    ? 'メインのタブから応答がありません。この変更は、あとから保存されることがあります(ノートを開き直して確かめてから、もう一度操作してください)'
    : 'メインのタブと通信できません(応答がありません)';
}
/** 遅れて来た返事(#2326)。⚠ reject しない形にする(誰も聞いていない時に「捕まえていない失敗」を出さない)。 */
export type LateReply = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error: string };

/**
 * 🔴 **書き込みの返事が上限までに来なかった失敗**(#2326、外部レビュー Q-046)── 「断られた」とは別の種類。
 *
 * ⚠ 頼んだ物はメインのタブに並んでいて、塞がりが解けると実行される(取り消す口は無い)。直す前は時間切れを
 *   断りと同じ失敗にしていたので、呼び側(`store-effects.ts`)は画面を元へ戻し、遅れて来た返事は捨てていた ──
 *   画面は元の場所、保存は移した先、と食い違ったまま残った。
 * 🔑 `late` は遅れて来た返事で決まる(来なければ決まらない)。呼び側はこれを待って、書けたらそのまま・断られたら
 *   その時に画面を戻す。読みだけの要求は今までどおりのただの失敗(後から何も起きない)。
 */
export class ReplyTimeoutError extends Error {
  readonly late: Promise<LateReply>;
  readonly busy: HolderBusy | null;
  constructor(message: string, late: Promise<LateReply>, busy: HolderBusy | null) {
    super(message);
    this.name = 'ReplyTimeoutError';
    this.late = late;
    this.busy = busy;
  }
}

/** 遅れて来る返事を待つ数の上限(古い物から手放す ── 来なかった物を溜め続けない)。 */
export const LATE_REPLY_MAX = 200;

/**
 * 編集ロックの生存確認間隔(follower → holder)と、掃除の閾値。
 * ⚠ TTL は **crash した follower の置き土産**を掃除するためだけの物 ──
 *   holder 自身のロックには適用しない(tryLock 参照。レビュー H-1: 適用すると
 *   本体タブで 45 秒編集しただけで別タブに同じノートを取られる)。
 * ⚠ 5 分にしてあるのは背面タブの timer throttling 対策(レビュー L-3 ──
 *   Chrome は背面の interval を 60 秒に間引くので、45 秒だと ping が TTL を跨ぐ)。
 */
export const EDIT_PING_MS = 15_000;
export const EDIT_LOCK_TTL_MS = 300_000;

/**
 * **他タブの表示に効く**書込 op(= 'changed' を放送する op)。
 *
 * ⚠ 「protocol.ts の mutation 全数」ではない(2026-08-19 に訂正)──
 * `resolveContainer` は `containers` へ INSERT しうるが、entries / relations を
 * 1 行も動かさないので他タブは描き直す必要が無い。そもそも `broadcastChanged` が
 * `if (!('cid' in req)) return;` で早期 return するため、入れても何も起きない。
 * 🔴 **完全性は test が見る**(#1087、複数タブの見直し)── `protocol.ts` の op は、この集合か
 *   `NOT_BROADCAST`(放送しない理由つき)のどちらかに必ず在る(`tests/adapter/store-proxy-ops.test.ts`)。
 *   直す前は Office の書き戻し(`replaceAssetRefs`)が漏れていて、他タブの本文が古いまま残り、
 *   そのタブの保存が書き戻しを黙って巻き戻していた。
 */
export const MUTATING_OPS: ReadonlySet<StorageRequest['op']> = new Set([
  'upsertEntry',
  // ⚠ **足し忘れると、他タブの一覧に古い題名が残る**(#178)
  'renameEntry',
  // ⚠ 同じ理由 ── 足し忘れると、他タブの一覧が**古い並び**のままになる
  'reorderEntry',
  // 🔴 まとめて書く並べ替え(#2335)── 足し忘れると、他タブの一覧が古い並びのまま
  'reorderEntries',
  'bulkUpsertEntries',
  'deleteEntry',
  'setEntryParent',
  'bulkUpsertRelations',
  'deleteRelation',
  'importRevisionChains',
  'restoreRevisionChains',
  // ⚠ ゴミ箱の中へ積む(台帳 #1852 束 F2)── 足し忘れると、他タブのゴミ箱の一覧が古いまま
  'restoreTrashNotes',
  'purgeTrash',
  'putAssetMeta',
  'deleteAssetMeta',
  // ⚠ **足し忘れると、他タブのタグの色が古いまま**(#1457)── 受け手は main.ts の `onRemoteChanged`
  //    (`listTagColors` を読み直す)。当たり先の lid は無い(`changedLids` は null)
  'putTagColor',
  // ⚠ **足し忘れると、他タブのピン留めが古いまま**(#1377)── 受け手は main.ts の `onRemoteChanged`(`listNotePins` を読み直す)
  'putNotePin',
  // ⚠ **足し忘れると、他タブの色ラベルが古いまま**(#1982 段 4)── 受け手は main.ts の `reloadNoteLabels`
  'putNoteLabel',
  // ⚠ **足し忘れると、他タブの本文が古いまま残る**(#1087)── 添付を参照するノートを何件も書き換える。
  //   当たり先は書く前に分からないので `changedLids` は null(全面の読み直し。保存のたびではなく稀)
  'replaceAssetRefs',
  // ⚠ **足し忘れると、他タブの本文が古いリンクの字のまま残る**(#1163 依頼 177)── 書き換えた先は書く前に分からない
  'renameLinkTexts',
  // ⚠ **足し忘れると、他タブの本文が包む前の字のまま残る**(#1966 4-1)── 言及をリンクに包んだノートを書き換える
  'linkMentions',
  // ⚠ **足し忘れると、他タブの本文が引き継ぐ前のまま残る**(#1966 4-4)── 前の日と今日の 2 冊を書き換える
  'carryOverTasks',
  // ⚠ **足し忘れると、他タブの一覧が古いまま残る**(#2000 段 2)── 差分の取り込みと取り消しは何件ものノートを書き換える(当たり先は null = 全面の読み直し)
  'syncApply',
  'syncUndo',
]);

/**
 * **放送しない op**(`MUTATING_OPS` の完全性の相方)。⚠ 新しい op を足したら、どちらかへ必ず入れる。
 * ⚠ 理由は字ではなく注釈で書く ── 製品の文字列に内部の語を置かない(`tests/features/ui-terms.test.ts`)。
 */
export const NOT_BROADCAST: ReadonlySet<StorageRequest['op']> = new Set([
  // 保存先を開く / 閉じるだけ
  'init',
  'close',
  'openContainer',
  // 入れ物の一覧に足すだけで、ノートもつながりも動かない(broadcastChanged は cid を見て早期 return する)
  'resolveContainer',
  // ワークスペース(#1455)── 器の一覧・名前・「次に開く器」の印だけを動かす。ほかのタブの一覧は描き直さない
  // (使っている器の中身は動かない。削除は使っていない器だけ)
  'createWorkspace',
  'switchWorkspace',
  'renameWorkspace',
  'deleteWorkspace',
  // システムのメッセージはノートの一覧に出ない。知らせのたびに他タブを読み直させない
  'appendMessage',
  // 端末間の同期(#2000 段 2)── 入 / 切を worker に教えるだけ・現在の指紋を読むだけ・書き出し前に連番を進めるだけ(ノートは動かない)
  'syncConfigure',
  'syncSnapshot',
  'syncCommitExport',
  'syncSeed',
  'syncMeasureNotes',
  'syncForget',
  // 選択同期(#2066 段 5-A)の設定 ── 同期の対象の印(`__sync__:<cid>` の行)だけを書く。ノートは動かない
  'syncSetSelectiveScope',
  // 中身を消す操作は、他タブへは onContainerWiped で知らせる
  'wipeStorage',
  // 中身を変えない保守(救出の読み出し / 詰め直し / 索引の作り直し / 検査の記録)
  'rescueEntries',
  'rescueRelations',
  'rescueRevisions',
  'vacuum',
  'optimizeIndexes',
  'integrityStamp',
  // 別の SQLite を読む / 書き出し用の複製を扱う(この入れ物を書かない)
  'openSqlGuest',
  'closeSqlGuest',
  'openSqliteExport',
  'closeSqliteExport',
  // 読むだけ
  'checkIntegrity',
  'integrityPlan',
  'counts',
  'contactScan',
  'workLogScan',
  'exportImage',
  'exportRevisionChain',
  'exportSqliteTable',
  'findAssetOwner',
  'assetShareProbe',
  'findBacklinks',
  'findUnlinkedMentions',
  'getBodies',
  'getBody',
  'getRevision',
  'listAssetMetas',
  'listBodies',
  'listContainerIds',
  'listWorkspaces',
  'listEntryMetas',
  // 選択同期(#2066 段 5-B)の画面の写しの材料 ── 読むだけ
  'syncSelectiveView',
  'listRelations',
  'listRevisionLids',
  'listRevisionMetas',
  'listSystemEntries',
  'listTagColors',
  'listNotePins',
  'listNoteLabels',
  'listTrash',
  'listTrashHeads',
  'queryScan',
  'readImageArchive',
  'revisionCounts',
  'revisionDiffStats',
  // ノート内データフロー(#2115 PR-3)── 使い捨ての :memory: で評価するだけ(主の DB を読み書きしない)
  'runNoteDataflow',
  'runReadOnlySql',
  'scanAssetRefs',
  'searchDetail',
  'searchEntries',
  'smartScan',
  'snippetScan',
  'storageGauge',
  'storageProfile',
  'taskScan',
]);

/** 変更の当たり先(null = 特定できない → 全面 refresh)。 */
function changedLids(req: StorageRequest): string[] | null {
  switch (req.op) {
    case 'upsertEntry':
      // ⚠ 居場所も書く形(#258)は**親フォルダの中身も変わる** ── 当たり先を
      //    子だけに絞ると、部分更新へ変えた日に親の一覧が古いまま残る
      return req.parent ? null : [req.entry.lid];
    case 'deleteEntry':
    case 'setEntryParent':
    case 'renameEntry':
    case 'reorderEntry':
      // ⚠ 改名 / 並べ替え(#178)も**その 1 行だけ**が当たり先である
      //    ── 本文にも辺にも触らない。
      //    ⚠ 注記を `case` の間に置かない(`no-fallthrough` の目印を隠して lint が落ちる)
      return [req.lid];
    case 'bulkUpsertEntries':
      return req.entries.map((e) => e.lid);
    case 'reorderEntries':
      return req.rows.map((r) => r.lid);
    // 言及をリンクに包むのは、包んだ 1 冊の本文だけ(#1966 4-1)
    case 'linkMentions':
      return [req.sourceLid];
    // 前の日の未完了の引き継ぎは、前の日と今日の 2 冊(#1966 4-4)
    case 'carryOverTasks':
      return [req.sourceLid, req.lid];
    default:
      return null;
  }
}

/** BroadcastChannel の最小面(test では fake hub を差す ── office-window と同じ作法)。 */
export interface Broadcaster {
  postMessage(data: unknown): void;
  close(): void;
  onmessage: ((ev: MessageEvent) => void) | null;
}

export type ProxyWire =
  | { kind: 'hello'; from: string }
  /**
   * `to` が在るときは**その 1 枚だけ**に宛てた返事(新しいタブの `hello` への答え。#1087)。
   * ⚠ 無いときは起動の名乗り(全員宛て ── 待機中の follower が再送・再主張する)。
   */
  | { kind: 'holder-here'; holder: string; init: InitResult; to?: string; busy?: HolderBusy }
  /** 🔴 本体のタブが重い保守を始めた / 終えた(依頼 359)。受けたタブは、時間切れの理由に使う。 */
  | { kind: 'holder-busy'; busy: HolderBusy | null }
  | { kind: 'req'; from: string; id: number; req: StorageRequest }
  | { kind: 'res'; to: string; id: number; ok: true; result: unknown }
  | { kind: 'res'; to: string; id: number; ok: false; error: string }
  | { kind: 'changed'; origin: string; cid: string; lids: string[] | null }
  | { kind: 'edit-acquire'; from: string; id: number; cid: string; lid: string }
  | { kind: 'edit-res'; to: string; id: number; granted: boolean }
  | { kind: 'edit-release'; from: string; cid: string; lid: string }
  | { kind: 'edit-ping'; from: string; keys: string[] }
  /** 🔴 握っていると思っている編集ロックが、もう別のタブのものになっている(#1087)。 */
  | { kind: 'edit-revoked'; to: string; key: string }
  | { kind: 'editing-ask'; from: string; id: number }
  | { kind: 'editing-res'; to: string; id: number; editing: boolean }
  | { kind: 'bye'; from: string };

/**
 * 編集権の返答は 3 値(レビュー M-7)。⚠ boolean にすると「返事が無い」と
 * 「別タブが編集中」が同じ顔になり、holder 不在のとき user に**存在しない
 * 編集タブを探させる**文言を出してしまう。
 */
export type EditGrant = 'granted' | 'denied' | 'unreachable';

/**
 * 🔴 **どこかのタブが編集中か**(#253)。⚠ `EditGrant` と同じ理由で **3 値**である
 * ── `unknown`(本体と話せない)を `editing` と同じ顔にすると、
 * **存在しない編集タブを user に探させる**文言を出してしまう。
 */
export type EditingState = 'editing' | 'idle' | 'unknown';

/** タブ間で同期すべきことの口(holder / follower の両実装が同じ形で持つ)。 */
export interface TabSync {
  role(): 'holder' | 'follower';
  /** この lid の編集権を取る。denied = 別タブが編集中 / unreachable = 本体と話せない。 */
  acquireEdit(cid: string, lid: string): Promise<EditGrant>;
  releaseEdit(cid: string, lid: string): void;
  /** 自分以外のタブが書き込んだとき(lids = null は全面 refresh)。 */
  onChanged(fn: (cid: string, lids: string[] | null) => void): () => void;
  /**
   * 🔴 **いずれかのタブが編集中か**(#253)。
   *
   * ⚠ 未参照 asset の整理は「保存済みの本文」しか走査しないので、**別のタブが
   * 編集中に貼った画像**(bytes は在るが参照は未保存の欄の中)を「使っていない」と
   * 数えて消す。自タブの `phase` を見るだけでは**そのタブのことしか分からない**。
   */
  anyEditing(): Promise<EditingState>;
}

const lockKey = (cid: string, lid: string): string => `${cid}\uE000${lid}`;

function makeTabId(): string {
  const c = globalThis.crypto;
  return c && 'randomUUID' in c ? c.randomUUID() : `tab-${Math.random().toString(36).slice(2)}`;
}

interface CommonDeps {
  readonly makeChannel?: (name: string) => Broadcaster;
  readonly now?: () => number;
  readonly tabId?: string;
  /**
   * 🔴 **放送路の名前**(#400 段③)。既定は `STORE_PROXY_CHANNEL`。
   *
   * ⚠ 可搬単一 HTML は `file://` で開かれ、そこでは **origin が全部 `file://` に
   * 潰れる**(2026-08-25 実測)── 名前が同じだと、**別のバンドルのタブ**が
   * 互いを holder と見なし、**片方のノートがもう片方の DB に書かれる**。
   * 🔑 だから可搬のときだけ、バンドル固有の名前を渡す。
   */
  readonly channel?: string;
}

function openChannel(deps: CommonDeps): Broadcaster {
  const name = deps.channel ?? STORE_PROXY_CHANNEL;
  return deps.makeChannel
    ? deps.makeChannel(name)
    : (new BroadcastChannel(name) as unknown as Broadcaster);
}

/* ------------------------------------------------------------------ holder */

export interface StoreProxyHostDeps extends CommonDeps {
  /** 実 worker への client(このタブが lease を握って init 済みのもの)。 */
  readonly client: StoreClientLike;
  /** init の結果(follower の handshake にそのまま返す)。 */
  readonly init: InitResult;
  /**
   * 昇格時に引き継ぐ自タブの編集ロック(follower として握っていたもの)。
   * ⚠ 台帳へ**先に**入れてから名乗る ── 名乗りを聞いた他 follower の再主張が
   * こちらの編集中ノートを取ってしまわないように。
   */
  readonly heldLocks?: ReadonlyArray<{ cid: string; lid: string }>;
  /**
   * 🔴 **DB が変わった**(#400 段③ ── 可搬単一 HTML の保存が聞く)。
   *
   * 🔑 **holder しか呼ばれない**のが要点である ── 実 worker を持っているのは
   * holder だけなので、器へ書けるのも holder だけ。follower の書込も
   * ここを通る(holder が代わりに実行する)ので、**聞く場所は 1 つで足りる**。
   * ⚠ 「mutation か」の判定を呼び側にもう 1 つ作らない(CLAUDE.md §7)。
   */
  readonly onMutation?: () => void;
  /**
   * 🔴 **書込 op を日誌へ足す**(#1589 の根治。`portable-journal.ts`)。op を worker へ出す**直前**に `begin`、
   * **成功したら** `commit()`、**失敗したら** `abort()`(飛行中の op を日誌が数えるので、どちらかを必ず呼ぶ)。⚠ 番号は出す瞬間に振る(完了の瞬間では画像との前後が合わない)。
   * 🔑 自タブの書込も follower の書込も `runMutating` の 1 か所を通る。
   */
  readonly journal?: { begin(req: StorageRequest): { commit(): void; abort(): void } };
}

/**
 * holder 側。follower の要求を実 worker へ回し、mutation を 'changed' で放送し、
 * 編集ロックを裁定する。holder タブ自身のアプリは `localClient()` を使う
 * (自分の mutation も放送に乗る ── 判定を 2 か所に書かない)。
 */
export class StoreProxyHost implements TabSync {
  private readonly ch: Broadcaster;
  private readonly real: StoreClientLike;
  private readonly init: InitResult;
  private readonly id: string;
  private readonly now: () => number;
  /** lockKey → { tab, seenAt } ── seenAt は edit-ping で更新、TTL 超えは掃除。 */
  private readonly locks = new Map<string, { tab: string; seenAt: number }>();
  private readonly changedListeners = new Set<(cid: string, lids: string[] | null) => void>();
  private readonly onMutation: (() => void) | null;
  private readonly journal: { begin(req: StorageRequest): { commit(): void; abort(): void } } | null;
  private closed = false;
  /** いま走らせている重い保守(依頼 359)。新しく来たタブにも教える。 */
  private busy: HolderBusy | null = null;

  constructor(deps: StoreProxyHostDeps) {
    this.real = deps.client;
    this.init = deps.init;
    this.id = deps.tabId ?? makeTabId();
    this.now = deps.now ?? ((): number => Date.now());
    this.onMutation = deps.onMutation ?? null;
    this.journal = deps.journal ?? null;
    for (const l of deps.heldLocks ?? [])
      this.locks.set(lockKey(l.cid, l.lid), { tab: this.id, seenAt: this.now() });
    this.ch = openChannel(deps);
    this.ch.onmessage = (ev: MessageEvent): void => {
      void this.receive(ev.data as ProxyWire);
    };
    // 起動を名乗る ── 待機中の follower(前の holder の死で宙に浮いた要求を持つ)が
    // これを見て再送・ロック再主張する
    this.ch.postMessage({ kind: 'holder-here', holder: this.id, init: this.init });
  }

  role(): 'holder' {
    return 'holder';
  }

  /** holder タブ自身のアプリが使う client(mutation を放送に乗せる包み)。 */
  localClient(): StoreClientLike {
    return {
      request: async <Op extends StorageRequest['op']>(
        req: RequestFor<Op>,
      ): Promise<ResultMap[Op]> => {
        const result = await this.runMutating(req);
        if (MUTATING_OPS.has(req.op)) this.afterMutation(this.id, req);
        return result;
      },
      terminate: () => {
        this.real.terminate();
      },
    };
  }

  /** 書込 op なら日誌に控えながら `runReal` を呼ぶ。⚠ 日誌の番号は worker へ出す直前に振る。 */
  private async runMutating<Op extends StorageRequest['op']>(req: RequestFor<Op>): Promise<ResultMap[Op]> {
    const ticket = this.journal && MUTATING_OPS.has(req.op) ? this.journal.begin(req) : null;
    try {
      const result = await this.runReal(req);
      ticket?.commit();
      return result;
    } catch (e) {
      ticket?.abort();
      throw e;
    }
  }

  /**
   * 実 worker に頼む唯一の口(本体自身の要求も follower の要求も通る)。
   * 🔴 保存領域を縮める間だけ「縮めている」と放送する(依頼 359)── ⚠ 2 つの経路を別々に包むと片方が漏れる。
   *   終わりは成否に関わらず必ず放送する(`finally`)── 放送しそびれると、ほかのタブが以後ずっと「縮めている」と言う。
   */
  private async runReal<Op extends StorageRequest['op']>(req: RequestFor<Op>): Promise<ResultMap[Op]> {
    if (req.op !== 'vacuum') return this.real.request(req);
    this.busy = 'vacuum';
    this.ch.postMessage({ kind: 'holder-busy', busy: 'vacuum' } satisfies ProxyWire);
    try {
      return await this.real.request(req);
    } finally {
      this.busy = null;
      if (!this.closed) this.ch.postMessage({ kind: 'holder-busy', busy: null } satisfies ProxyWire);
    }
  }

  acquireEdit(cid: string, lid: string): Promise<EditGrant> {
    return Promise.resolve(this.tryLock(lockKey(cid, lid), this.id) ? 'granted' : 'denied');
  }

  releaseEdit(cid: string, lid: string): void {
    const key = lockKey(cid, lid);
    if (this.locks.get(key)?.tab === this.id) this.locks.delete(key);
  }

  /**
   * 台帳を見て答える(#253)。⚠ **判定はここ 1 か所** ── 自分が聞かれたときも
   * follower に聞かれたときも同じ関数を通す(2 か所に書くと必ずずれる)。
   */
  anyEditing(): Promise<EditingState> {
    return Promise.resolve(this.editingNow());
  }

  /**
   * @param except このタブのロックは数えない(**聞いた本人**の分)。
   *   ⚠ 数えると、呼び側が自タブの `phase` で既に見ている事実で二重に断り、
   *   「他のタブで編集中です」という**嘘の文言**になる。
   * ⚠ **失効した follower のロックは数えない** ── crash して `bye` も `ping` も
   *   出せなかったタブの残骸で、整理が永久に断られる。
   */
  private editingNow(except?: string): EditingState {
    const now = this.now();
    for (const [key, v] of this.locks) {
      if (v.tab !== this.id && now - v.seenAt > EDIT_LOCK_TTL_MS) this.locks.delete(key);
    }
    return [...this.locks.values()].some((v) => v.tab !== except) ? 'editing' : 'idle';
  }

  onChanged(fn: (cid: string, lids: string[] | null) => void): () => void {
    this.changedListeners.add(fn);
    return () => {
      this.changedListeners.delete(fn);
    };
  }

  close(): void {
    this.closed = true;
    this.ch.close();
  }

  private tryLock(key: string, tab: string): boolean {
    const cur = this.locks.get(key);
    if (cur && cur.tab !== tab) {
      // 🔴 **holder 自身のロックは時間で失効させない**(レビュー H-1)。
      //    holder が生きている限り有効 ── 死ねば台帳ごと消えるので TTL は不要。
      //    TTL の対象は「crash して bye も ping も出せなかった follower」だけ。
      const stale = cur.tab !== this.id && this.now() - cur.seenAt > EDIT_LOCK_TTL_MS;
      if (!stale) return false;
    }
    this.locks.set(key, { tab, seenAt: this.now() });
    return true;
  }

  /**
   * 書込が 1 件通った後の始末。
   *
   * 🔑 **`MUTATING_OPS` を数える場所を増やさないための 1 か所**である ──
   * 自タブの書込(`localClient`)も follower の書込も、必ずここを通る。
   */
  private afterMutation(origin: string, req: StorageRequest): void {
    this.onMutation?.();
    this.broadcastChanged(origin, req);
  }

  private broadcastChanged(origin: string, req: StorageRequest): void {
    if (!('cid' in req)) return;
    this.ch.postMessage({
      kind: 'changed',
      origin,
      cid: req.cid,
      lids: changedLids(req),
    } satisfies ProxyWire);
  }

  private async receive(msg: ProxyWire): Promise<void> {
    if (this.closed || !msg || typeof msg !== 'object') return;
    switch (msg.kind) {
      case 'hello':
        // 🔴 **新しいタブにだけ返す**(#1087)。全員宛てだと、既存の follower 全員が
        //    「holder が替わった」と読んで宙に浮いた要求を再送し、追記(appendMessage など
        //    やり直すと二重に入る op)が重なる
        this.ch.postMessage({
          kind: 'holder-here',
          holder: this.id,
          init: this.init,
          to: msg.from,
          // 縮めている最中に開いたタブにも理由が言えるよう、いまの状態を添える(依頼 359)
          ...(this.busy === null ? {} : { busy: this.busy }),
        } satisfies ProxyWire);
        return;
      case 'req': {
        const { from, id, req } = msg;
        // ⚠ follower の 'close' を実 worker に通さない ── holder の DB ごと閉じる。
        //    そのタブのロックだけ返して成功を返す
        if (req.op === 'close') {
          this.dropLocksOf(from);
          this.ch.postMessage({ kind: 'res', to: from, id, ok: true, result: null } satisfies ProxyWire);
          return;
        }
        try {
          const result = await this.runMutating(req as RequestFor<StorageRequest['op']>);
          this.ch.postMessage({ kind: 'res', to: from, id, ok: true, result } satisfies ProxyWire);
          if (MUTATING_OPS.has(req.op)) {
            this.afterMutation(from, req);
            // 🔑 holder 自身のアプリにも知らせる ── follower の書込は holder の
            //    dispatcher を通らないので、放送(自分には届かない)とは別に直接呼ぶ
            if ('cid' in req)
              for (const fn of this.changedListeners) fn(req.cid, changedLids(req));
          }
        } catch (e) {
          this.ch.postMessage({
            kind: 'res',
            to: from,
            id,
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          } satisfies ProxyWire);
        }
        return;
      }
      case 'edit-acquire': {
        const granted = this.tryLock(lockKey(msg.cid, msg.lid), msg.from);
        this.ch.postMessage({
          kind: 'edit-res',
          to: msg.from,
          id: msg.id,
          granted,
        } satisfies ProxyWire);
        return;
      }
      case 'edit-release': {
        const key = lockKey(msg.cid, msg.lid);
        if (this.locks.get(key)?.tab === msg.from) this.locks.delete(key);
        return;
      }
      case 'edit-ping': {
        for (const key of msg.keys) {
          const cur = this.locks.get(key);
          if (cur && cur.tab === msg.from) cur.seenAt = this.now();
          /**
           * 🔴 **もう別のタブのものなら、握っているつもりのタブに知らせる**(#1087、複数タブの見直し)。
           * ⚠ 応答の無かったタブのロックは 5 分で移せる(`tryLock`)が、移したことを元のタブへ言う口が
           *   無かった ── 戻ってきたタブは握っているつもりで編集を続け、2 つのタブが同じノートを編集できた。
           * ⚠ 台帳に無いときは握り直させない ── 手放した直後に飛んでいた ping で握り直すと、
           *   誰も編集していないのに 5 分ほかのタブが編集できなくなる。
           */
          else if (cur && cur.tab !== msg.from)
            this.ch.postMessage({ kind: 'edit-revoked', to: msg.from, key } satisfies ProxyWire);
        }
        return;
      }
      case 'editing-ask': {
        this.ch.postMessage({
          kind: 'editing-res',
          to: msg.from,
          id: msg.id,
          // ⚠ **聞いた本人のロックは数えない**(`editingNow` の注記)
          editing: this.editingNow(msg.from) === 'editing',
        } satisfies ProxyWire);
        return;
      }
      case 'bye':
        this.dropLocksOf(msg.from);
        return;
      default:
        return;
    }
  }

  private dropLocksOf(tab: string): void {
    for (const [key, v] of this.locks) if (v.tab === tab) this.locks.delete(key);
  }
}

/* ---------------------------------------------------------------- follower */

export interface FollowerDeps extends CommonDeps {
  readonly handshakeTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly editPingMs?: number;
  readonly setTimeoutFn?: typeof setTimeout;
  readonly clearTimeoutFn?: typeof clearTimeout;
  readonly setIntervalFn?: typeof setInterval;
  readonly clearIntervalFn?: typeof clearInterval;
}

interface Pending {
  readonly req: StorageRequest;
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * follower 側。`connect()` が holder と handshake できたら成立(null = holder 不在
 * か旧ビルド ── 呼び側は従来の待機画面へ)。lease が回ってきたら `promote()` で
 * 実 worker に乗り換える。
 */
export class ProxyStoreClient implements StoreClientLike, TabSync {
  private readonly ch: Broadcaster;
  private readonly id: string;
  private readonly deps: FollowerDeps;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** cid/lid を持つのは holder 交代時の**再送**のため(レビュー M-7)。 */
  private readonly editWaiters = new Map<
    number,
    { cid: string; lid: string; settle: (g: EditGrant) => void; released?: boolean }
  >();
  /**
   * 時間切れで呼び手へ `unreachable` を返した取得(id → 対象)。⚠ holder には届いていて、
   * **あとから許可が来る**ことがある ── 来たら握らずに返す(返さないと、台帳に誰も使わない
   * ロックが ping で最大 5 分生き残る。#1087)。
   */
  private readonly abandonedAcquires = new Map<number, { cid: string; lid: string }>();
  /** 「誰か編集中?」の待ち(#253)。⚠ 返事が来ない = `unknown`。 */
  private readonly editingWaiters = new Map<number, (v: EditingState) => void>();
  /** 自分が握っている編集ロック(holder 交代時の再主張と ping に使う)。 */
  private readonly heldEdits = new Map<string, { cid: string; lid: string }>();
  private readonly changedListeners = new Set<(cid: string, lids: string[] | null) => void>();
  private readonly revokedListeners = new Set<(cid: string, lid: string) => void>();
  /** 'dead' = 昇格失敗(レビュー H-2)── 以後の要求は**即断る**(静かに積まない)。 */
  private state: 'channel' | 'promoting' | 'real' | 'dead' = 'channel';
  /** 本体のタブが放送した「いま重い保守の最中」(依頼 359)。時間切れの理由に使う。 */
  private holderBusy: HolderBusy | null = null;
  /** 新しい本体が名乗った(依頼 360)。⚠ 宛名つきの返事(新しいタブへの答え)は数えない。 */
  private readonly holderBackListeners = new Set<() => void>();
  private realClient: StoreClientLike | null = null;
  private buffered: Array<{ req: StorageRequest; resolve: (v: unknown) => void; reject: (e: Error) => void }> = [];
  /** 上限を過ぎた書き込みの、遅れて来る返事の受け口(#2326)。入れた順(古い物から手放す)。 */
  private readonly late = new Map<number, (r: LateReply) => void>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private terminated = false;
  initResult: InitResult | null = null;

  private constructor(deps: FollowerDeps) {
    this.deps = deps;
    this.id = deps.tabId ?? makeTabId();
    this.ch = openChannel(deps);
    this.ch.onmessage = (ev: MessageEvent): void => {
      this.receive(ev.data as ProxyWire);
    };
  }

  /**
   * handshake して follower を作る。holder が応えなければ null(⚠ その場合も
   * channel は閉じて返す ── 開きっぱなしの 1 本を残さない)。
   */
  static connect(deps: FollowerDeps = {}): Promise<ProxyStoreClient | null> {
    const f = new ProxyStoreClient(deps);
    const setT = deps.setTimeoutFn ?? setTimeout;
    return new Promise((resolve) => {
      let done = false;
      const timer = setT(() => {
        if (done) return;
        done = true;
        f.ch.close();
        resolve(null);
      }, deps.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);
      f.onHolderHere = () => {
        if (done) return;
        done = true;
        (deps.clearTimeoutFn ?? clearTimeout)(timer);
        f.startPing();
        /**
         * タブ終了で 'bye'(レビュー L-1)── 出せれば holder が即ロックを返すので、
         * 「閉じたのに数分ロックが残る」を縮める。⚠ crash では出ない ── そのときの
         * 保険が TTL(EDIT_LOCK_TTL_MS)。⚠ bfcache 誤発火(window-close.ts の教訓)は
         * 実害が無い ── 誤って bye しても、次の編集で取り直すだけで壊れない。
         */
        if (typeof window !== 'undefined') {
          window.addEventListener('pagehide', () => {
            if (!f.terminated && f.state === 'channel')
              f.ch.postMessage({ kind: 'bye', from: f.id } satisfies ProxyWire);
          });
          // 🔴 bfcache から戻ったら、`bye` で落ちた錠を取り直す(#1087)
          window.addEventListener('pageshow', (ev) => {
            if ((ev as PageTransitionEvent).persisted) f.resumeFromPageCache();
          });
        }
        resolve(f);
      };
      f.ch.postMessage({ kind: 'hello', from: f.id } satisfies ProxyWire);
    });
  }

  private onHolderHere: (() => void) | null = null;

  role(): 'holder' | 'follower' {
    return this.state === 'real' ? 'holder' : 'follower';
  }

  request<Op extends StorageRequest['op']>(req: RequestFor<Op>): Promise<ResultMap[Op]> {
    if (this.terminated) return Promise.reject(new Error('store client terminated'));
    if (this.state === 'dead')
      return Promise.reject(
        new Error('メインのタブへの切り替えに失敗しています(タブを再読み込みしてください)'),
      );
    if (this.state === 'real' && this.realClient) return this.realClient.request(req);
    if (this.state === 'promoting') {
      return new Promise((resolve, reject) => {
        this.buffered.push({ req, resolve: resolve as (v: unknown) => void, reject });
      });
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const setT = this.deps.setTimeoutFn ?? setTimeout;
      const p: Pending = {
        req,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer: null,
      };
      p.timer = setT(() => {
        this.pending.delete(id);
        const text = timeoutText(req.op, this.holderBusy);
        if (!MUTATING_OPS.has(req.op)) {
          reject(new Error(text));
          return;
        }
        // 🔴 書き込みは「分からない」で返し、遅れて来る返事を受ける口を残す(#2326)
        const late = new Promise<LateReply>((settle) => {
          this.late.set(id, settle);
        });
        if (this.late.size > LATE_REPLY_MAX) {
          const oldest = this.late.keys().next().value;
          if (oldest !== undefined) this.late.delete(oldest);
        }
        reject(new ReplyTimeoutError(text, late, this.holderBusy));
      }, this.deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
      this.pending.set(id, p);
      this.ch.postMessage({ kind: 'req', from: this.id, id, req } satisfies ProxyWire);
    });
  }

  acquireEdit(cid: string, lid: string): Promise<EditGrant> {
    if (this.terminated || this.state === 'dead') return Promise.resolve('unreachable');
    const key = lockKey(cid, lid);
    if (this.state !== 'channel') {
      /**
       * 🔴 **乗り換えの途中は許可しない**(#1087、複数タブの見直し)。
       * ⚠ 乗り換えが済めば呼び側は host の TabSync に乗り換える(`onPromoted`)ので、ここへ来るのは
       *   **乗り換えの途中**(新しい host の台帳ができる前・呼び側が乗り換える前)だけである。
       *   直す前はここで台帳を見ずに許可していたので、旧本体の台帳でそのノートを握っていた別のタブと
       *   **同じノートを同時に編集**できた(後に保存したほうが勝つ)。
       * 🔑 「通信できない」と同じ顔で断る(編集させない側へ倒す。押し直せば新しい台帳で裁定される)。
       */
      return Promise.resolve('unreachable');
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      const setT = this.deps.setTimeoutFn ?? setTimeout;
      const timer = setT(() => {
        this.editWaiters.delete(id);
        this.abandonedAcquires.set(id, { cid, lid });
        // 返事が無い = holder 不在。安全側(編集させない)へ倒すが、
        // 「別のタブが編集中」とは**別の顔**で返す(M-7 ── 文言の嘘を作らない)
        resolve('unreachable');
      }, this.deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
      const waiter: {
        cid: string;
        lid: string;
        settle: (g: EditGrant) => void;
        released?: boolean;
      } = {
        cid,
        lid,
        settle: (g) => {
          (this.deps.clearTimeoutFn ?? clearTimeout)(timer);
          if (g === 'granted') {
            // 🔴 待っている間に呼び手が手放していた(作った直後に保存 / 取り消した、など。#1087)→
            //    握らずに返す。⚠ 返事が来る前の `releaseEdit` は台帳に何も無く、素通りしていた
            if (waiter.released) this.releaseLate(cid, lid);
            else this.heldEdits.set(key, { cid, lid });
          }
          resolve(g);
        },
      };
      this.editWaiters.set(id, waiter);
      this.ch.postMessage({ kind: 'edit-acquire', from: this.id, id, cid, lid } satisfies ProxyWire);
    });
  }

  releaseEdit(cid: string, lid: string): void {
    const key = lockKey(cid, lid);
    if (!this.heldEdits.delete(key)) {
      // 🔴 まだ許可が届いていない取得は、届いたときに返すよう印を付ける(#1087)
      for (const w of this.editWaiters.values())
        if (w.cid === cid && w.lid === lid) w.released = true;
      return;
    }
    if (this.state === 'channel')
      this.ch.postMessage({ kind: 'edit-release', from: this.id, cid, lid } satisfies ProxyWire);
  }

  /**
   * 握らずに返す(あとから届いた許可 / 手放し済みの取得の許可)。
   * ⚠ **同じノートを別の取得が握った / 待っているなら返さない** ── 台帳はタブ単位で 1 件なので、
   *   返すとその取得の錠まで落とす。
   */
  private releaseLate(cid: string, lid: string): void {
    if (this.state !== 'channel') return;
    if (this.heldEdits.has(lockKey(cid, lid))) return;
    for (const w of this.editWaiters.values())
      if (w.cid === cid && w.lid === lid && !w.released) return;
    this.ch.postMessage({ kind: 'edit-release', from: this.id, cid, lid } satisfies ProxyWire);
  }

  /**
   * 🔴 **戻る・進むで復元されたとき(bfcache)、握っていた錠を取り直す**(#1087)。
   * ⚠ 離れるときの `bye` で本体は台帳から落としている ── 取り直さないと、復元されたタブは
   *   握っているつもりで編集を続け、別のタブが同じノートを取れてしまう。
   * 手順は holder 交代のときの再主張と同じ(否認されたら `onEditRevoked` で知らせる)。
   */
  resumeFromPageCache(): void {
    if (this.terminated || this.state !== 'channel') return;
    this.reclaimHeldEdits();
  }

  private reclaimHeldEdits(): void {
    for (const [key, { cid, lid }] of this.heldEdits) {
      const id = this.nextId++;
      this.editWaiters.set(id, {
        cid,
        lid,
        settle: (g) => {
          if (g === 'granted') return;
          this.heldEdits.delete(key);
          for (const fn of this.revokedListeners) fn(cid, lid);
        },
      });
      this.ch.postMessage({ kind: 'edit-acquire', from: this.id, id, cid, lid } satisfies ProxyWire);
    }
  }

  /**
   * 本体タブに聞く(#253)。⚠ **返事が無いときは `unknown`** ── 「編集中」と
   * 同じ顔にすると、user は**存在しない編集タブを探しに行く**(M-7 と同じ理由)。
   */
  anyEditing(): Promise<EditingState> {
    if (this.terminated || this.state === 'dead') return Promise.resolve('unknown');
    // 昇格後は自分が裁定者 ── 自分の台帳で答える(呼び側は host へ乗り換えている)
    if (this.state !== 'channel') return Promise.resolve('unknown');
    const id = this.nextId++;
    return new Promise((resolve) => {
      const setT = this.deps.setTimeoutFn ?? setTimeout;
      const timer = setT(() => {
        this.editingWaiters.delete(id);
        resolve('unknown');
      }, this.deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
      this.editingWaiters.set(id, (v) => {
        (this.deps.clearTimeoutFn ?? clearTimeout)(timer);
        resolve(v);
      });
      this.ch.postMessage({ kind: 'editing-ask', from: this.id, id } satisfies ProxyWire);
    });
  }

  onChanged(fn: (cid: string, lids: string[] | null) => void): () => void {
    this.changedListeners.add(fn);
    return () => {
      this.changedListeners.delete(fn);
    };
  }

  /**
   * 🔴 **本体のタブが(起動し直して)名乗ったとき**(依頼 360)。⚠ 宛名つきの返事は数えない ──
   * 新しいタブへの答えであって、本体が替わった合図ではない。中身を消す・作り直す操作の後、
   * 本体が読み込み直して戻ってくるのを待つ側(`main.ts`)が使う。
   */
  onHolderBack(fn: () => void): () => void {
    this.holderBackListeners.add(fn);
    return () => {
      this.holderBackListeners.delete(fn);
    };
  }

  /** holder 交代時のロック再主張が**否認された**とき(編集権を失った)。 */
  onEditRevoked(fn: (cid: string, lid: string) => void): () => void {
    this.revokedListeners.add(fn);
    return () => {
      this.revokedListeners.delete(fn);
    };
  }

  /** 自分が握っている編集ロック(昇格時に新 host の台帳へ引き継ぐ)。 */
  heldEditLocks(): Array<{ cid: string; lid: string }> {
    return [...this.heldEdits.values()];
  }

  /**
   * lease が回ってきた ── 実 worker に乗り換える(このタブが新 holder になる)。
   * 呼び側は返ってきた client/init で `StoreProxyHost` を建てること。
   * 乗り換え中に来た要求はバッファし、実 client 成立後に流す。
   */
  async promote(
    makeReal: () => Promise<{ client: StoreClientLike; init: InitResult }>,
  ): Promise<{ client: StoreClientLike; init: InitResult }> {
    this.state = 'promoting';
    this.stopPing();
    // 宙に浮いている channel 要求は新 client で引き継ぐ(旧 holder は死んでいる)
    for (const [id, p] of this.pending) {
      if (p.timer !== null) (this.deps.clearTimeoutFn ?? clearTimeout)(p.timer);
      this.pending.delete(id);
      this.buffered.push({ req: p.req, resolve: p.resolve, reject: p.reject });
    }
    let real: { client: StoreClientLike; init: InitResult };
    try {
      real = await makeReal();
    } catch (e) {
      /**
       * 🔴 失敗を静かに hang させない(レビュー H-2)。ここで止まると promoting の
       * バッファに以後の全要求が**無期限に**積まれ、保存が「できたように見えて
       * disk に無い」最悪の形になる ── 積んだ物を全部断り、以後も即断る。
       */
      this.state = 'dead';
      const msg = e instanceof Error ? e.message : String(e);
      const toReject = this.buffered;
      this.buffered = [];
      for (const b of toReject)
        b.reject(new Error(`メインのタブへの切り替えに失敗しました: ${msg}`));
      this.ch.close();
      throw e;
    }
    this.realClient = real.client;
    this.initResult = real.init;
    this.state = 'real';
    const toFlush = this.buffered;
    this.buffered = [];
    for (const b of toFlush) {
      real.client
        .request(b.req as RequestFor<StorageRequest['op']>)
        .then(b.resolve, (e: Error) => b.reject(e));
    }
    this.ch.close();
    return real;
  }

  terminate(): void {
    this.terminated = true;
    this.stopPing();
    if (this.state === 'channel')
      this.ch.postMessage({ kind: 'bye', from: this.id } satisfies ProxyWire);
    this.ch.close();
    for (const p of this.pending.values()) {
      if (p.timer !== null) (this.deps.clearTimeoutFn ?? clearTimeout)(p.timer);
      p.reject(new Error('store client terminated'));
    }
    this.pending.clear();
    this.realClient?.terminate();
  }

  private startPing(): void {
    const setI = this.deps.setIntervalFn ?? setInterval;
    this.pingTimer = setI(() => {
      if (this.heldEdits.size === 0) return;
      this.ch.postMessage({
        kind: 'edit-ping',
        from: this.id,
        keys: [...this.heldEdits.keys()],
      } satisfies ProxyWire);
    }, this.deps.editPingMs ?? EDIT_PING_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) (this.deps.clearIntervalFn ?? clearInterval)(this.pingTimer);
    this.pingTimer = null;
  }

  private receive(msg: ProxyWire): void {
    if (this.terminated || !msg || typeof msg !== 'object') return;
    switch (msg.kind) {
      case 'holder-here': {
        // 🔴 別の新しいタブ宛ての返事は読まない(#1087)── 読むと再送・再主張が重なる
        if (msg.to !== undefined && msg.to !== this.id) return;
        if (this.onHolderHere) {
          const fn = this.onHolderHere;
          this.onHolderHere = null;
          this.initResult = msg.init;
          this.holderBusy = msg.busy ?? null;
          fn();
          return;
        }
        if (this.state !== 'channel') return;
        // 本体が(替わって)名乗り直した ── 縮めている最中の印は古い。待っていた側に戻ったと知らせる(依頼 359・360)
        this.holderBusy = null;
        for (const fn of [...this.holderBackListeners]) fn();
        // holder 交代(前の holder が死に、別タブが昇格した)。
        // ① 宙に浮いた要求を新 holder へ再送(旧 holder が適用済みでも upsert は
        //    同内容の上書きで、データが欠ける向きにはならない)
        for (const [id, p] of this.pending)
          this.ch.postMessage({ kind: 'req', from: this.id, id, req: p.req } satisfies ProxyWire);
        // ②' 待っている edit-acquire も再送(M-7 ── 再送しないと、新 holder が
        //     1 秒で立っても user の「編集」は 10 秒の満了まで黙って待たされる)
        for (const [id, w] of this.editWaiters)
          this.ch.postMessage({
            kind: 'edit-acquire',
            from: this.id,
            id,
            cid: w.cid,
            lid: w.lid,
          } satisfies ProxyWire);
        // ② 編集ロックの再主張(新 holder の台帳は空で始まる)
        this.reclaimHeldEdits();
        return;
      }
      case 'res': {
        if (msg.to !== this.id) return;
        const p = this.pending.get(msg.id);
        if (!p) {
          // 🔴 上限を過ぎた書き込みの返事が遅れて来た(#2326)── 捨てずに呼び側へ渡す
          const settle = this.late.get(msg.id);
          if (settle === undefined) return;
          this.late.delete(msg.id);
          settle(msg.ok ? { ok: true, result: msg.result } : { ok: false, error: msg.error });
          return;
        }
        this.pending.delete(msg.id);
        if (p.timer !== null) (this.deps.clearTimeoutFn ?? clearTimeout)(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error));
        return;
      }
      case 'edit-revoked': {
        if (msg.to !== this.id) return;
        const held = this.heldEdits.get(msg.key);
        if (!held) return;
        this.heldEdits.delete(msg.key);
        for (const fn of this.revokedListeners) fn(held.cid, held.lid);
        return;
      }
      case 'edit-res': {
        if (msg.to !== this.id) return;
        const w = this.editWaiters.get(msg.id);
        if (!w) {
          // 🔴 時間切れで呼び手へ「通信できない」と返した後に許可が届いた ── 握らずに返す(#1087)
          const late = this.abandonedAcquires.get(msg.id);
          this.abandonedAcquires.delete(msg.id);
          if (late && msg.granted) this.releaseLate(late.cid, late.lid);
          return;
        }
        this.editWaiters.delete(msg.id);
        w.settle(msg.granted ? 'granted' : 'denied');
        return;
      }
      case 'editing-res': {
        if (msg.to !== this.id) return;
        const w = this.editingWaiters.get(msg.id);
        if (!w) return;
        this.editingWaiters.delete(msg.id);
        w(msg.editing ? 'editing' : 'idle');
        return;
      }
      case 'holder-busy': {
        this.holderBusy = msg.busy;
        return;
      }
      case 'changed': {
        if (msg.origin === this.id) return; // 自分の書き込みは自分の state が既に知っている
        for (const fn of this.changedListeners) fn(msg.cid, msg.lids);
        return;
      }
      default:
        return;
    }
  }
}
