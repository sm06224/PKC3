/**
 * 🔴 **端末間の同期(#2000)段 2 ── 差分ファイル(`*.pkc3-diff.zip`)の書き出しと取り込みの実行部**。
 *
 * 設計と約束は設計 doc §12.1。ここは配線(store → 純関数 → worker の 1 つの tx → 画面への知らせ)で、判断は
 * `features/sync/`(`sync-plan.ts` / `sync-export.ts` / `diff-file.ts`)と worker の `syncApply` が持つ。
 *
 * - 設定「端末間の同期」が切のときは、どちらも**何もせず**、設定画面の場所を言って断る(黙って無視しない)。
 * - 取り込みは **ワークスペースの対応**(`pair:<相手の端末 id>`)を初回に確認する。対応が無いまま書かない。
 * - 添付の実体は**先に**書く(参照だけ残る形を作らない。`import-pkc2.ts` と同じ順序)。足りない添付は参照を残して一覧で言う。
 * - 反映は worker の 1 回の tx。失敗したら何も書かれない(ノートも同期の記録も)。
 */
import { errorText } from '@features/error-text';
import type { ShareOutcome } from '@adapter/platform/share-file';
import { asKindTally, kindPhrase, type KindTally } from '@features/entry-kind-count';
import { readDiffZip, writeDiffZip, DIFF_SUFFIX, type DiffAssetMeta, type DiffFile, type DiffFingerprint, type DiffNote } from '@features/sync/diff-file';
import { fingerprintDigest, planExport, planFolderExport, type SelectiveExport } from '@features/sync/sync-export';
import { resolveSelectiveClosure, type SelectiveClosure } from '@features/sync/selective-sync';
import { planSyncImport, type SyncPlan } from '@features/sync/sync-plan';
import { sha256Hex } from '@features/sync/sha256';
import { markOf, type MarkRow } from '@features/sync/sync-marks';
import { isNoteKey } from '@features/sync/sync-attr';
import { deviceIdFromBytes, isSameDevice } from '@features/sync/sync-state';
import { deviceOfFileName, folderWriteKey } from '@features/sync/sync-folder';
import { HASH_MAX_BYTES, sha256Hex as blobSha256Hex } from '@adapter/platform/storage/asset-key';
import { E2EError } from '@features/sync/e2e-crypto';
import { ASSET_PACK_ACTION_LABEL, serializeSyncAssetLimit, type SyncAssetLimit } from '@features/sync/asset-limit';
import { formatSyncBytes } from '@features/sync/sync-visibility';
import { isSha256Hex, syncAssetCarry } from '@features/sync/sync-blob';
import { seedFromBackup, type SyncSeed } from '@features/sync/sync-seed';
import { SYNC_FORGET_LABEL, SYNC_OFF_REFUSAL, SYNC_SETTING_LABEL } from '@features/sync/sync-setting';
import type { Baseline, Fp, KeyedState, Tombstone } from '@features/sync/change-set';
import { assetRefsIn } from '@features/asset/asset-ref-scan';
import { safeName } from '@features/export/file-name';
import { dayStamp } from '@features/datetime/date-math';
import { assetSourceSize, readAssetSource, type ReadableAssetSource } from '@features/import/zip-reader';
import type { NoticeAction } from './import-undo';
import { peerNeedsReview, type PeerKind, type PeerPref } from '@features/sync/sync-peers';
import { aiChannelNeedsReview } from '@features/sync/ai-channel';
import { buildSyncReview, reviewConfirmText, reviewTrashLine, type SyncReview } from '@features/sync/sync-review';
import type { ResultMap, StorageRequest, SyncUndoToken } from '@adapter/platform/storage/protocol';

type SyncOp = 'syncSnapshot' | 'syncCommitExport' | 'syncApply' | 'syncUndo' | 'syncSeed' | 'syncMeasureNotes' | 'getBodies' | 'listAssetMetas';

export interface SyncDeps {
  cid: string;
  /** いまのワークスペースの題名。 */
  title(): string;
  /** 設定「端末間の同期」。 */
  enabled(): boolean;
  request<O extends SyncOp>(req: Extract<StorageRequest, { op: O }>): Promise<ResultMap[O]>;
  /** 飛んでいる書込が着地してから読む(書き出しは保存を追い越さない)。 */
  settle(): Promise<void>;
  getAssetBlob(key: string): Promise<Blob | null>;
  /**
   * 🔴 **同期に含める添付の上限**(#2152 段 1。端末の設定)。省略 = 制限なし(今までどおり全部入れる)。
   * 上限を超える添付は実体を読まずに目録だけ運ぶ(`omitted: 'size-limit'`)。
   */
  assetLimit?(): SyncAssetLimit;
  listStoredBlobKeys(): Promise<ReadonlySet<string>>;
  putBlob(key: string, blob: Blob): Promise<void>;
  putAssetMeta(meta: { key: string; mime: string; size: number; hash: string | null }): Promise<void>;
  download(name: string, blob: Blob): void;
  /**
   * 🔴 **手で運ぶ差分ファイルを渡す口**(#2146 段 1)── iPhone・Mac では共有シート(AirDrop・iCloud Drive)、それ以外はダウンロード。
   * 省略時は `download`。`'cancelled'` = 共有をやめた(失敗ではない)。
   */
  deliver?(name: string, blob: Blob): Promise<ShareOutcome>;
  notify?(message: string): void;
  /** 結果の一覧(取り込み時の注意の面へ)。`conflicts` = 競合のノートを一覧する(検索する)ボタンも出す。 */
  report(notes: readonly string[], opts?: { conflicts?: boolean }): void;
  /**
   * worker への「入 / 切」の通知が済んでいることを保つ(失敗していたらやり直す。⚠ 失敗を握りつぶさない = 呼び側がメッセージへ積む)。
   * 失敗したら throw する。
   */
  ensureConfigured?(): Promise<void>;
  reportProblem?(message: string): void;
  /** 書き出しの結果の一覧(省略時は `report`)。⚠ 取り込みの結果の面と違い、取り消しの操作を載せない。 */
  reportExport?(notes: readonly string[]): void;
  /** 取り込み後の再読込。 */
  reload(): Promise<void>;
  /** 確認(`false` = やめる)。ボタンの名前を渡せる配線では渡す。 */
  confirmAction(message: string, opts?: { okLabel?: string; cancelLabel?: string }): Promise<boolean>;
  genLid(): string;
  /** 乱数 8 バイト(端末 id の作り直し)。 */
  randomBytes?(n: number): Uint8Array;
  now?(): Date;
  /** 「取り込みを取り消す」の登録(1 回分)。 */
  rememberUndo?(info: { count: number; run: () => Promise<{ restored: number; skipped: number }>; token: SyncUndoToken }): void;
  /** system 領域のメッセージ(競合の知らせ・同期の設定の失敗)。 */
  postMessage?(input: { kind: 'caution' | 'result' | 'problem'; source: string; text: string; fixedHead?: string }): void;
  /**
   * 🔴 **相手(ピア)の設定**(#2119 C)── 表示名・「取り込む前に毎回確認する」・名乗りの記録。省略 = 記録しない(確認は手で選んだファイルだけ)。
   */
  peers?: {
    get(device: string): PeerPref | undefined;
    noteSeen(device: string, seen: { kind?: PeerKind; label?: string; at?: string }): void;
  };
  /**
   * 🔴 **範囲の差し替え**(#2160 段 2 の AI ピア連携)── 在れば、worker の選択同期の設定(= 通常の同期の範囲)の代わりに、
   * この範囲で書き出し・取り込みをする。省略 = 通常の同期(worker の設定)。
   * ⚠ 差し替えている間、取り込みで新しく入ったノートは worker の設定へ書かず、`addScopeLids` へ渡す(通常の同期の範囲を動かさない)。
   */
  scope?(): SyncScopeOverride;
  /** 範囲を差し替えている取り込みで、新しく入ったノートを範囲へ足す口。 */
  addScopeLids?(lids: readonly string[]): void;
}

/** 範囲の差し替え(`SyncDeps.scope`)。`all` = コレクション全体 / `selective` = 直接選んだ物(と関連の範囲)。 */
export type SyncScopeOverride =
  | { readonly mode: 'all' }
  | { readonly mode: 'selective'; readonly directLids: readonly string[]; readonly related: 'off' | '1hop' | 'recursive' };

/** 取り込み結果の面に出す「競合のノートを一覧する」ボタン(受け口は binder の `show-sync-conflicts`)。 */
export const SHOW_SYNC_CONFLICTS_ACTION: NoticeAction = {
  label: '競合のノートを一覧する',
  action: 'show-sync-conflicts',
  title: '題名に「同期の競合」が付いたノートを、左の一覧に絞り込んで表示します',
};

const toBaseline = (list: Record<string, { content: string; place?: string }>): Baseline => list;

/**
 * 🔴 **選択同期(#2066 段 5-A)の閉包**。設定が `'selective'` のときだけ返す(`'all'` = `null` = 今までと同じ動き)。
 * 書き出し・取り込みの両方がここを通る(同じ問いに 2 か所で答えない)。
 */
export function selectiveClosureOf(snap: ResultMap['syncSnapshot'], override: SyncScopeOverride | null = null): SelectiveClosure | null {
  // 🔴 差し替え(AI ピア連携の範囲。#2160 段 2)が在れば、worker の設定(通常の同期の範囲)を読まない
  const sel = override ?? snap.selective;
  if (sel.mode !== 'selective') return null;
  return resolveSelectiveClosure({
    notes: snap.notes,
    relations: snap.relations,
    bodyRefs: snap.bodyRefs,
    directLids: [...sel.directLids],
    relatedMode: sel.related,
  });
}

/**
 * 🔴 **全体のバックアップに添える種の指紋**(設計 doc §12.1 の約束 2)。⚠ 設定がオンのときだけ。書き出す**時点**の指紋(復元後の編集を含めない)。
 * 端末 id が無ければ作る(オンの端末の書き出しだけが作る。オフのときは行を 1 本も書かない)。
 */
export async function backupSyncSeed(deps: Pick<SyncDeps, 'cid' | 'enabled' | 'request' | 'ensureConfigured'>): Promise<SyncSeed | null> {
  if (!deps.enabled()) return null;
  await deps.ensureConfigured?.();
  const snap = await deps.request({ op: 'syncSnapshot', cid: deps.cid, ensureDevice: true });
  if (snap.device === null) return null;
  return {
    device: snap.device,
    fingerprints: snap.states.map((s) => (s.place === undefined ? { key: s.key, c: s.content } : { key: s.key, c: s.content, p: s.place })),
  };
}

/** バックアップの種を、書き出した端末の「前回の合意」として記録する(取り込み側)。⚠ 設定がオフなら何もしない。自分の id の種は捨てる。 */
export async function seedSyncFromBackup(deps: Pick<SyncDeps, 'cid' | 'enabled' | 'request' | 'now' | 'ensureConfigured'>, seed: SyncSeed, keptLids: ReadonlySet<string>): Promise<void> {
  if (!deps.enabled()) return;
  await deps.ensureConfigured?.();
  const snap = await deps.request({ op: 'syncSnapshot', cid: deps.cid, ensureDevice: true });
  if (snap.device === null || snap.device === seed.device) return;
  const baseline = seedFromBackup(seed, keptLids);
  if (Object.keys(baseline).length === 0) return;
  await deps.request({ op: 'syncSeed', cid: deps.cid, peer: seed.device, baseline, nowIso: (deps.now?.() ?? new Date()).toISOString() });
}

/** 差分を作る先。`download` = 手で運ぶファイル(段 2)/ `folder` = 同期フォルダの自分のファイル(段 3)。 */
export type DiffTarget =
  | { kind: 'download'; all: boolean }
  | {
      kind: 'folder';
      /** 同期フォルダに居る、自分以外の端末。 */
      others: readonly string[];
      /** 自分に「全件をください」と言っている端末。 */
      wantedBy: readonly string[];
      /** 自分が「全件をください」と言う端末(取り込んだ差分に本文が足りなかった)。 */
      want: readonly string[];
      ownFilePresent: boolean;
      /** 前回書いたときの要約(同じなら書かない)。 */
      lastKey: string | null;
      /**
       * 🔴 **共有添付(`pkc3-blob-*`。#2152 段 2)**。在れば、`minBytes` 以上の添付を差分ファイルから外す(`omitted: 'blob'`)。
       * `present` = 保管先に**いまの形(暗号化 / 平文)で**既に在る共有添付の hash ── 在る物は実体を 1 バイトも読まない。
       * 省略 = 外さない(今までどおり差分ファイルに入れる)。
       */
      blobs?: { present: ReadonlySet<string>; minBytes: number };
    };

/** 🔴 保管先へ新しく置く共有添付(#2152 段 2)。⚠ 実体は持たない ── 置く直前に 1 つずつ `open` で引く(大きな添付を同時にメモリへ載せない)。 */
export interface SyncBlobUpload {
  hash: string;
  key: string;
  size: number;
  open(): Promise<Blob | null>;
}

export interface BuiltDiff {
  skipped: false;
  blob: Blob;
  counts: { notes: number; relations: number; deletions: number; assets: number; total: number };
  /** 🔴 `counts.notes` の種類ごとの内訳(#2339)。省略 = 分からない(ノートだけの数として言う)。 */
  kinds?: KindTally;
  missingAssets: string[];
  complete: boolean;
  /** 🔴 実際に同梱した添付の合計バイト数(#2151。運んだ添付の `size` の合算 ── 追加の読み書きはしない)。 */
  assetBytes: number;
  /** 選択同期(選んだノートだけ)で作ったか(#2151)。 */
  selective: boolean;
  /** 🔴 上限(#2152)を超えたので実体を入れず目録だけ運んだ添付の数と合計バイト数。 */
  skippedLargeAssets: number;
  skippedLargeBytes: number;
  /** 🔴 共有添付へ外して参照だけ運んだ添付の数と合計(#2152 段 2。差分ファイルの大きさには入らない)。 */
  sharedAssets: number;
  sharedAssetBytes: number;
  /** 🔴 差分ファイルを書く**前に**保管先へ置く共有添付(保管先にまだ無い物だけ。hash で重複なし)。 */
  blobUploads: SyncBlobUpload[];
  /** 書いた中身の要約(次に同じなら書かない)。 */
  key: string;
  device: string;
  seq: number;
}

/**
 * 🔴 **差分ファイルを作る(転送手段に依らない核)**。ダウンロード(段 2)も同期フォルダ(段 3)もここを通る。
 * ⚠ 同期フォルダで中身が前回と同じなら、連番を進めず `skipped` を返す(定期の回で同じファイルを書き続けない)。
 * ⚠ 失敗は throw する(呼び手が言い方を決める)。
 */
export async function buildSyncDiff(deps: SyncDeps, target: DiffTarget): Promise<BuiltDiff | { skipped: true; key: string }> {
  await deps.ensureConfigured?.();
  await deps.settle();
  const snap = await deps.request({ op: 'syncSnapshot', cid: deps.cid, ensureDevice: true });
  if (snap.device === null) throw new Error('端末の記録を作れませんでした');
  const nowMs = (deps.now?.() ?? new Date()).getTime();
  const limit: SyncAssetLimit = deps.assetLimit?.() ?? null;
  // 🔴 選択同期: 運ぶ集合 S と、こちらで生きている全部のキー(選択から外れただけの物を削除と取り違えない)
  // 🔴 範囲の差し替え(AI ピア連携。#2160 段 2)が在れば、そちらの範囲で書く(通常の同期の範囲を読まない)
  const override = deps.scope?.() ?? null;
  const closure = selectiveClosureOf(snap, override);
  const selected = closure === null ? null : new Set(closure.lids);
  const sel = override ?? snap.selective;
  // 削除の記録を運んでよい物: 直接指定・どの相手との記録にも在った物・選択のフォルダの中で消した物(`scopeParents`)
  // ⚠ 差し替えている(AI ピア連携の置き場)ときは、その置き場に居る相手との記録だけを見る(通常の同期の相手と共有した物の削除を AI へ運ばない)
  const shared = new Set(sel.mode === 'selective' ? sel.directLids : []);
  const channelPeers = override !== null && target.kind === 'folder' ? new Set(target.others) : null;
  for (const [d, b] of Object.entries(snap.bases)) if (channelPeers === null || channelPeers.has(d)) for (const k of Object.keys(b.baseline)) shared.add(k);
  const selective: SelectiveExport | undefined =
    closure === null || selected === null
      ? undefined
      : { selectedLids: selected, allLiveKeys: new Set(snap.states.map((x) => x.key)), sharedKeys: shared, scopeParents: closure.directAndDescendant };
  /**
   * 🔴 版の印(#2378)。今の版の印が在るノートはそのまま、無い(前に書き出した版から変わった)ノートは、この回の連番で新しく振る
   * (連番は書き出しの時に決まるので、ここでは見込み。違ったら書いた後で直す)。⚠ 印の行を知らない(`marks` が無い)時は振らない。
   */
  const ownMarks = snap.marks === undefined ? undefined : new Map<string, string>();
  const keptMarks = new Set<string>();
  if (ownMarks !== undefined) {
    const rows = new Map((snap.marks ?? []).map((m) => [m.key, m] as const));
    for (const st of snap.states) {
      if (!isNoteKey(st.key)) continue;
      const own = rows.get(st.key)?.own;
      if (own !== undefined && own.content === st.content && own.place === st.place) {
        ownMarks.set(st.key, own.v);
        keptMarks.add(st.key);
      } else ownMarks.set(st.key, markOf(snap.device, snap.seq + 1));
    }
  }
  let plan: { scope: 'all' | 'selective'; complete: boolean; noteLids: string[]; tombstones: Tombstone[]; fingerprints: DiffFingerprint[]; peerBase: DiffFingerprint[]; peerBases?: Record<string, DiffFingerprint[]> };
  let key: string;
  if (target.kind === 'folder') {
    // 🔴 フォルダに自分しか居ない間は、置いたファイル(最初の回の全件)をそのままにする ── 読む相手が居ないのに書き直さない。
    //   新しい端末が加わると `others` に入り、記録の無い相手が居るので次の回に全件を書き直す(古いままにはならない)
    // ⚠ AI ピア連携(範囲の差し替え。#2160 段 2)では書き直す ── AI は人のファイルを読んでから自分の差分を書くので、共有範囲を広げた・
    //   ノートを直したのに古いファイルのままだと、AI がいつまでも新しいノートを読めない(書くかどうかは下の `lastKey` で決める)
    if (override === null && target.others.length === 0 && target.ownFilePresent) return { skipped: true, key: target.lastKey ?? '' };
    // 🔴 AI ピア連携の範囲が 0 件(選んだ物だけ・まだ選んでいない)の間は、自分のファイルを置かない(勝手に何も書き出さない)。
    //   ⚠ 前に置いたファイルが在るときは、0 件のファイルで書き直す(外した物を置き場に残し続けない)
    if (override !== null && selected !== null && selected.size === 0 && !target.ownFilePresent) return { skipped: true, key: target.lastKey ?? '' };
    const fp = planFolderExport({
      device: snap.device,
      seq: snap.seq + 1,
      states: snap.states,
      tombstones: snap.tombstones,
      bases: Object.fromEntries(Object.entries(snap.bases).map(([d, b]) => [d, { baseline: toBaseline(b.baseline), at: b.at, ...(b.marks === undefined ? {} : { marks: b.marks }) }])),
      ...(ownMarks === undefined ? {} : { marks: ownMarks }),
      others: target.others,
      wantedBy: target.wantedBy,
      // ⚠ AI ピア連携で置き場に自分しか居ない間は、毎回全件(いまの範囲のすべて)で書く ── 差分の基準になる相手が居ないので、
      //   「前のファイルからの差分」では範囲を広げた物が載らない
      ownFilePresent: target.ownFilePresent && !(override !== null && target.others.length === 0),
      nowMs,
      ...(selective === undefined ? {} : { selective }),
    });
    key = folderWriteKey(fp.writeKey, target.want, snap.pairs);
    // 🔴 戻した記録が変わったら書き直す(#2363)。⚠ 無いときは要約を変えない(既存の端末が書き直しに走らない)
    const revKey = (selected === null ? snap.revivals : snap.revivals.filter((r) => selected.has(r.key))).map((r) => JSON.stringify([r.key, r.device, r.seq])).sort();
    if (revKey.length > 0) key = `${key}|rev:${sha256Hex(revKey.join(','))}`;
    // 🔴 取り消した版が変わったら書き直す(#2374)。⚠ 無いときは要約を変えない
    const undKey = (selected === null ? snap.undone : snap.undone.filter((u) => selected.has(u.key))).map((u) => JSON.stringify([u.key, u.content])).sort();
    if (undKey.length > 0) key = `${key}|und:${sha256Hex(undKey.join(','))}`;
    // 🔴 上限を変えたら次の回で書き直す(既定の「制限なし」では要約を変えない ── 既存の端末が書き直しに走らない)
    if (limit !== null) key = `${key}|alim:${serializeSyncAssetLimit(limit)}`;
    if (target.ownFilePresent && target.lastKey === key) return { skipped: true, key };
    plan = { ...fp, peerBase: [] };
  } else {
    // 相手の選び方: 記録のある相手が 1 台ならその相手との差分。2 台以上・「すべて」なら全件(どの相手にも渡せる)
    const peers = Object.entries(snap.bases);
    const peer = !target.all && peers.length === 1 ? (peers[0] as [string, { baseline: Baseline; at: string | null; marks?: Record<string, string> }])[1] : null;
    plan = planExport({
      device: snap.device,
      seq: snap.seq + 1,
      states: snap.states,
      tombstones: snap.tombstones,
      peer: peer === null ? null : { baseline: toBaseline(peer.baseline), at: peer.at, ...(peer.marks === undefined ? {} : { marks: peer.marks }) },
      ...(ownMarks === undefined ? {} : { marks: ownMarks }),
      all: target.all,
      nowMs,
      ...(selective === undefined ? {} : { selective }),
    });
    key = '';
  }
  // 🔴 版の印(#2378)は書く前に憶える(新しく振る物は `v` を空けて渡し、進めた連番で振ってもらう)
  const markReq = ownMarks === undefined ? undefined : plan.fingerprints.filter((f) => f.v !== undefined).map((f) => ({ key: f.key, content: f.c, ...(f.p === undefined ? {} : { place: f.p }), ...(keptMarks.has(f.key) ? { v: f.v as string } : {}) }));
  const committed = await deps.request({ op: 'syncCommitExport', cid: deps.cid, digest: fingerprintDigest(plan.fingerprints), ...(markReq === undefined ? {} : { marks: markReq }) });
  if (committed.marks !== undefined) {
    const got = new Map(committed.marks.map((m) => [m.key, m.v] as const));
    for (const f of plan.fingerprints) if (f.v !== undefined) f.v = got.get(f.key) ?? f.v;
  }
  const metaByLid = new Map(snap.notes.map((n) => [n.lid, n] as const));
  const assetMetas = await deps.request({ op: 'listAssetMetas', cid: deps.cid });
  const assetKeys = assetMetas.map((a) => a.key);
  const carried = new Map<string, DiffAssetMeta>();
  const byKey = new Map(assetMetas.map((a) => [a.key, a] as const));
  const noteLids = plan.noteLids;
  // 🔴 共有添付(#2152 段 2)── 同期フォルダ・保管先の回だけ。手で運ぶ差分ファイルは常に実体を入れる
  const blobOpt = target.kind === 'folder' ? target.blobs : undefined;
  const uploads = new Map<string, SyncBlobUpload>();
  const unreadable: string[] = [];
  /**
   * 添付の運び方を決める。⚠ 保管先に既に在る hash は実体を読まない(読み込み・暗号化・送信ゼロ)。
   * まだ無い物だけ、ここで 1 つずつ実体の SHA-256 を確かめる(中身の違う添付で共有添付を作らない ── 名前が中身を言う不変のファイルなので、
   * 1 度置くと直せない)。hash を持たない古い添付は、ここで測って目録にも残す(次からは読まずに済む)。
   */
  async function carryOf(meta: DiffAssetMeta): Promise<DiffAssetMeta | null> {
    const how = syncAssetCarry(meta.size, limit, blobOpt === undefined ? null : blobOpt.minBytes);
    if (how === 'size-limit') return { ...meta, omitted: 'size-limit' };
    if (how === 'inline' || blobOpt === undefined) return meta;
    if (isSha256Hex(meta.hash) && blobOpt.present.has(meta.hash)) return { ...meta, omitted: 'blob' };
    // ⚠ hash を取らない大きさ(asset-key の上限)の添付は、全体を読まないと測れない ── 今までどおり差分ファイルに入れる
    if (!isSha256Hex(meta.hash) && meta.size > HASH_MAX_BYTES) return meta;
    const blob = await deps.getAssetBlob(meta.key);
    if (blob === null) {
      unreadable.push(meta.key);
      return null;
    }
    if (meta.size > 0 && blob.size !== meta.size) {
      unreadable.push(meta.key);
      return null;
    }
    const hash = await blobSha256Hex(blob);
    if (isSha256Hex(meta.hash) && hash !== meta.hash) {
      unreadable.push(meta.key);
      return null;
    }
    if (meta.hash !== hash) await deps.putAssetMeta({ key: meta.key, mime: meta.mime, size: blob.size, hash }).catch(() => undefined);
    const size = meta.size > 0 ? meta.size : blob.size;
    if (!blobOpt.present.has(hash) && !uploads.has(hash)) uploads.set(hash, { hash, key: meta.key, size, open: () => deps.getAssetBlob(meta.key) });
    return { ...meta, size, hash, omitted: 'blob' };
  }
  async function* notes(): AsyncGenerator<DiffNote> {
    const BATCH = 200;
    for (let i = 0; i < noteLids.length; i += BATCH) {
      const lids = noteLids.slice(i, i + BATCH);
      const rows = await deps.request({ op: 'getBodies', cid: deps.cid, lids });
      for (const r of rows) {
        const m = metaByLid.get(r.lid);
        if (m === undefined) continue;
        for (const k of assetRefsIn(r.body, assetKeys)) {
          const a = byKey.get(k);
          if (a === undefined || carried.has(k)) continue;
          const meta: DiffAssetMeta = { key: k, mime: a.mime ?? 'application/octet-stream', size: a.size ?? 0, hash: a.hash };
          // 🔴 上限を超える添付・共有添付へ外す添付は目録だけ(実体は `writeDiffZip` が読まない)。ノートの `asset:<key>` はそのまま
          const c = await carryOf(meta);
          if (c !== null) carried.set(k, c);
        }
        yield { lid: r.lid, title: m.title, archetype: m.archetype, parentLid: m.parentLid, body: r.body };
      }
    }
  }
  const want = target.kind === 'folder' && target.want.length > 0 ? { want: [...target.want].sort() } : {};
  // 同期フォルダでは、確認済みの対応も添える(相手が自分の id を見つけたら、初回の確認を省ける)
  // 🔴 範囲を差し替えている(AI ピア連携)ときは、その置き場に居る相手の分だけ(通常の同期の相手の端末 ID を AI の置き場へ出さない)
  const pairEntries = Object.entries(snap.pairs).filter(([d]) => channelPeers === null || channelPeers.has(d));
  const pairs = target.kind === 'folder' && pairEntries.length > 0 ? { pairs: Object.fromEntries(pairEntries) } : {};
  // 🔴 選択同期: つながり(両端が S)・色ラベル・ピン留めも S の中だけ(S の外のノートの存在を 1 つも出さない)。範囲を書くとバージョン 3
  const relations = selected === null ? snap.relations : snap.relations.filter((r) => selected.has(r.from) && selected.has(r.to));
  const labels = selected === null ? snap.labels : snap.labels.filter((l) => selected.has(l.lid));
  const pins = selected === null ? snap.pins : snap.pins.filter((lid) => selected.has(lid));
  const scope = plan.scope === 'selective' ? { scope: 'selective' as const } : {};
  // 🔴 戻した記録(#2363)。選択同期では S の中だけ(S の外のノートの存在を出さない)
  const revivals = selected === null ? snap.revivals : snap.revivals.filter((r) => selected.has(r.key));
  // 🔴 取り消した版(#2374)。選択同期では S の中だけ
  const undone = selected === null ? snap.undone : snap.undone.filter((u) => selected.has(u.key));
  const out = await writeDiffZip({
    manifest: { exported_at: (deps.now?.() ?? new Date()).toISOString(), device: committed.device, seq: committed.seq, cid: deps.cid, title: deps.title(), complete: plan.complete, ...want, ...pairs, ...scope },
    notes: notes(),
    relations,
    tombstones: plan.tombstones,
    fingerprints: plan.fingerprints,
    peerBase: plan.peerBase,
    ...(plan.peerBases === undefined ? {} : { peerBases: plan.peerBases }),
    labels,
    pins,
    ...(revivals.length === 0 ? {} : { revivals }),
    ...(undone.length === 0 ? {} : { undone }),
    assets: () => [...carried.values()],
    getAssetBlob: (k) => deps.getAssetBlob(k),
  });
  // 同梱できなかった添付(`missingAssets`)は合計に入れない
  const missing = new Set(out.missingAssets);
  const okBytes = (m: DiffAssetMeta): number => (!Number.isFinite(m.size) || m.size < 0 ? 0 : m.size);
  const assetBytes = [...carried.values()].reduce((a, m) => a + (missing.has(m.key) || m.omitted !== undefined ? 0 : okBytes(m)), 0);
  const skipped = [...carried.values()].filter((m) => m.omitted === 'size-limit');
  const sharedOut = [...carried.values()].filter((m) => m.omitted === 'blob');
  return {
    skipped: false,
    blob: out.blob,
    counts: out.counts,
    kinds: out.kinds,
    // 🔴 共有添付にしようとして実体が読めなかった・記録と合わなかった物も「足りない添付」(参照は残る)
    missingAssets: [...out.missingAssets, ...unreadable],
    complete: plan.complete,
    assetBytes,
    selective: plan.scope === 'selective',
    skippedLargeAssets: skipped.length,
    skippedLargeBytes: skipped.reduce((a, m) => a + okBytes(m), 0),
    sharedAssets: sharedOut.length,
    sharedAssetBytes: sharedOut.reduce((a, m) => a + okBytes(m), 0),
    blobUploads: [...uploads.values()],
    key,
    device: committed.device,
    seq: committed.seq,
  };
}

/** 差分の書き出し(ダウンロード)。 */
export async function exportSyncDiff(deps: SyncDeps, opts: { all?: boolean } = {}): Promise<void> {
  const fail = (m: string): void => {
    deps.notify?.(''); // 進行中の字を残さない(失敗の回に「書き出しています…」が居座らない)
    if (deps.reportProblem) deps.reportProblem(m);
    else deps.notify?.(m);
  };
  if (!deps.enabled()) return fail(SYNC_OFF_REFUSAL);
  try {
    deps.notify?.('差分を書き出しています…');
    const out = await buildSyncDiff(deps, { kind: 'download', all: opts.all === true });
    if (out.skipped) return; // ダウンロードでは起きない(型の都合)
    const name = `${safeName(deps.title() || 'pkc3')}-${dayStamp(deps.now?.() ?? new Date(), '')}${DIFF_SUFFIX}`;
    let how: ShareOutcome = 'downloaded';
    if (deps.deliver === undefined) deps.download(name, out.blob);
    else how = await deps.deliver(name, out.blob);
    // 🔴 共有をやめたのは失敗ではない ── 静かに終わり、もう一度押せばよいと言う
    if (how === 'cancelled') return deps.notify?.(SYNC_DIFF_SHARE_CANCELLED);
    const lines = [
      // 🔴 種類ごとに言う(#2339)── フォルダや添付の行を「ノート」と数えない。添付の中身の数は「添付のファイル」と呼び分ける
      `差分ファイルを${how === 'shared' ? '共有しました' : '書き出しました'}(${out.complete ? '全件' : '前回の同期から変わった分'}: ${kindPhrase(out.kinds ?? asKindTally(out.counts.notes), { sep: ' / ' })} / 削除の記録 ${out.counts.deletions} 件 / 添付のファイル ${out.counts.assets} 件)`,
    ];
    if (out.skippedLargeAssets > 0) lines.push(syncSkippedLargeLine(out.skippedLargeAssets, out.skippedLargeBytes));
    if (out.missingAssets.length > 0) lines.push(`添付の実体が見つからず、入れられなかった物が ${out.missingAssets.length} 件あります(参照は残っています)`);
    if (!out.complete) lines.push('初めての端末や、前回から日が空いた端末には「差分を書き出す(全件)」で書き出してください');
    deps.notify?.(lines[0] as string);
    if (lines.length > 1) (deps.reportExport ?? deps.report)(lines);
  } catch (e) {
    fail(`差分を書き出せませんでした: ${errorText(e)}`);
  }
}

/** 書き出しで上限により省いた添付の 1 行(#2152)。 */
export function syncSkippedLargeLine(count: number, bytes: number): string {
  return `同期に含める添付の上限を超えたので、実体を入れずに省いた添付: ${count} 件(合計 ${formatSyncBytes(bytes)})。設定の「端末間の同期」の「${ASSET_PACK_ACTION_LABEL}」で別に渡せます`;
}

/** 取り込みで上限により省かれていた添付の 1 行(#2152)。⚠ 「足りない添付」(壊れ・行方不明)とは分けて言う。 */
export function syncOmittedAssetsLine(count: number, bytes: number): string {
  return `サイズ上限により省かれた添付: ${count} 件(合計 ${formatSyncBytes(bytes)})。元の端末から『${ASSET_PACK_ACTION_LABEL}』で取り込めます(ノートの参照は残しています)`;
}

/** 🔴 保管先の共有添付をまだ読めていない添付の 1 行(#2152 段 2)。⚠ 「足りない添付」(相手の端末で書き出し直す)とは分けて言う。 */
export function syncSharedMissingLine(count: number): string {
  return `保管先の共有添付をまだ受け取れていない添付: ${count} 件(ノートの参照は残しています。保管先に届けば次の同期で受け取ります。「今すぐ同期」を押すとすぐにもう一度受け取ります)`;
}

/** 共有シートでやめたときの字(#2146)。 */
export const SYNC_DIFF_SHARE_CANCELLED = '共有をやめました(差分ファイルは渡していません。もう一度押すと作り直します)';

/** 本文が参照する添付の key(`asset:<key>`)。 */
function referencedAssets(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/asset:([A-Za-z0-9_.-]+)/g)) out.add(m[1] as string);
  return [...out];
}

const pad = (n: number): string => String(n).padStart(2, '0');
function dateOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 書き出した日時(端末の時刻で `YYYY-MM-DD HH:mm`)。読めなければ空。 */
export function exportStamp(iso: string): string {
  const t = new Date(iso);
  if (iso === '' || Number.isNaN(t.getTime())) return '';
  return `${dateOf(t)} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

/** 画面に出す相手の呼び方(端末 id の先頭 4 文字)。 */
export const peerLabel = (device: string): string => `相手の端末(${device.slice(0, 4)})`;

/** 競合したノートの直し方(取り込み結果・メッセージ・マニュアルで同じ文を使う)。 */
export const CONFLICT_HOWTO =
  '競合したノートは、題名に「同期の競合」が付いた別のノートとして残っています。見比べて、不要な方をゴミ箱へ移し、残す方の題名から「(同期の競合 日付)」の部分を消してください';

/** 取り消しの限界(取り込み結果の最後の行)。 */
export const UNDO_LIMIT_LINE = '取り消せるのは最新の取り込み 1 回分だけで、画面を再読み込みするまでです。取り込み後に編集したノートは、取り消してもそのままにします';

/** 結果の一覧を、画面に出す文にする(取り込み結果の面へ)。 */
/**
 * 🔴 **初めての相手から取り込む時に書く 1 行**(#2383 / Q-066)── 何が入るか(件数)と、この端末で消したノートが戻りうること。
 * ⚠ 字は計画の件数だけから作る(相手のファイルの題名・本文は入れない)。
 * `trashShown` = ゴミ箱へ移すノートを、題名つきの別の行で書いた(#2395 / Q-082)── ここでは件数を繰り返さない。
 */
export function firstContactLines(plan: Pick<SyncPlan, 'summary'>, trashShown = false): string[] {
  const s = plan.summary;
  const parts = [
    s.created > 0 ? `新しく入るノート ${s.created} 件` : '',
    s.updated + s.merged > 0 ? `相手の版に合わせるノート ${s.updated + s.merged} 件` : '',
    s.restored > 0 ? `ゴミ箱から戻るノート ${s.restored} 件` : '',
    s.trashed > 0 && !trashShown ? `ゴミ箱へ移すノート ${s.trashed} 件` : '',
    s.conflicts > 0 ? `両方で違うので別のノートとして足す物 ${s.conflicts} 件` : '',
  ].filter((x) => x !== '');
  const head = parts.length === 0 ? (trashShown ? '' : '取り込んでも、変わるノートはありません。') : `取り込むと: ${parts.join(' / ')}。`;
  const back = s.created + s.restored > 0 ? 'この端末で消したノートでも、相手が持っていれば戻ることがあります(ゴミ箱や「取り込みを取り消す」で戻せます)。' : '';
  const line = `${head}${back}`;
  return line === '' ? [] : [line];
}

export function summaryLines(
  plan: SyncPlan,
  file: Pick<DiffFile, 'manifest' | 'dropped'>,
  extra: {
    missingAssets: string[];
    placedAtRoot: number;
    regenerated: boolean;
    /** 内容が添付の一覧の hash と合わず、取り込まなかった添付。 */
    badAssets: string[];
    /** 🔴 送り手の上限(#2152)で省かれていて、こちらにまだ無い添付(件数と合計)。省略 = 無し。 */
    omittedAssets?: { count: number; bytes: number };
    /** 🔴 保管先の共有添付(#2152 段 2)をまだ読めていない添付(見つからない・届いていない・通信の失敗)。省略 = 無し。 */
    sharedMissing?: readonly string[];
    /** 計画の後・反映の前にこちらで編集されていた物。 */
    raced: ReadonlyArray<{ lid: string; title: string; copyLid?: string; copyTitle?: string; trash?: boolean }>;
    /** 🔴 置き換えたが本文は前と同じだったノート(#2408)。省略 = 分からない(今までどおり全部を「置き換えた」と言う)。 */
    sameBody?: readonly string[];
    warnings: readonly string[];
    undoable: boolean;
    /**
     * 🔴 初めての相手から、確認なしで取り込んだ(相手の端末で人が確認済み。#2383 / Q-066)。その旨と、消したノートが戻りうることを
     *   書く ── この端末では確認が出ないので、ここが唯一の知らせ。
     */
    firstContactAuto?: boolean;
  },
): string[] {
  const s = plan.summary;
  const when = exportStamp(file.manifest.exported_at);
  const out: string[] = [`差分ファイルを取り込みました(${peerLabel(file.manifest.device)}「${file.manifest.title}」${when === '' ? '' : `、書き出し ${when}`})`];
  const add = (n: number, text: string): void => {
    if (n > 0) out.push(text.replace('{n}', String(n)));
  };
  const racedCopies = extra.raced.filter((x) => x.copyLid !== undefined);
  if (extra.firstContactAuto === true) {
    out.push('初めてつないだ端末です(相手の端末で同じ物として確認済みなので、この端末では確認せずに取り込みました)');
    if (s.created + s.restored > 0) out.push('この端末で消したノートでも、相手が持っていれば戻ることがあります(ゴミ箱や「取り込みを取り消す」で戻せます)');
  }
  add(s.created, '新しく入ったノート: {n} 件');
  /**
   * 🔴 **本文が同じだった物は分けて書く**(#2408 / 外部レビュー Q-088)── 直す前は、相手が題名だけ変えたノートも「前の本文は
   *   履歴に残っています」と言ったが、本文が変わらないので版は積まれない(履歴を開いても無い)。数えるのは「置き換えた」物だけ。
   */
  const same = new Set(extra.sameBody ?? []);
  const titleOnly = plan.upserts.filter((u) => u.reason === 'take' && u.existed && u.content !== undefined && same.has(u.lid)).length;
  add(s.updated - titleOnly, '相手の版に置き換えたノート: {n} 件(前の本文は履歴に残っています)');
  add(titleOnly, '題名や種類だけ相手に合わせたノート: {n} 件(本文はそのままです)');
  add(s.merged, '移動と編集を合わせたノート: {n} 件');
  add(s.restored, 'ゴミ箱から戻したノート: {n} 件(相手で編集されていたため)');
  add(s.trashed, '相手で消えたのでゴミ箱へ移したノート: {n} 件(ゴミ箱から戻せます)');
  add(s.keptLocal, 'こちらの版を残したノート: {n} 件(次に「差分を書き出す」と相手へ送られます)');
  add(s.firstSync, '初回の同期で内容が違った物: {n} 件(両方にあって内容が違う物。こちらを残し、相手の版を別のノートとして足しました)');
  add(s.conflicts - s.firstSync, '競合: {n} 件(両方で変えた物。こちらを残し、相手の版を別のノートとして足しました)');
  add(racedCopies.length, '取り込む直前にこちらで編集されたノート: {n} 件(こちらを残し、相手の版を別のノートとして足しました)');
  add(extra.raced.filter((x) => x.copyLid === undefined).length, '取り込む直前にこちらで編集されたため、反映しなかったノート: {n} 件(こちらの版を残しています)');
  add(s.relationsAdded, '足したつながり: {n} 本');
  add(s.relationsRemoved, '外したつながり: {n} 本');
  add(extra.placedAtRoot + s.orphans, '入れるフォルダが無く、いちばん上へ置いたノート: {n} 件');
  add(s.danglingRelations, 'つなぐ先のノートが無く、足さなかったつながり: {n} 本');
  add(s.labelsChanged, '相手に合わせた色ラベル: {n} 件');
  add(s.pinsChanged, '相手に合わせたピン留め: {n} 件');
  add(s.attrConflicts, '両方で違う色ラベル・ピン留めにしていた物: {n} 件(こちらの色ラベル・ピン留めを残しました。次の同期で相手へ送ります)');
  add(
    s.skippedUnselected,
    'この端末で同期の対象に選んでいないため、相手からの変更を反映しなかった物: {n} 件(対象外のノートと、その色ラベル・ピン留め・つながり。こちらのノートはそのままです)',
  );
  for (const c of plan.conflicts) {
    const what =
      c.kind === 'first-sync'
        ? '初回の同期で内容が違う'
        : c.kind === 'both-edited'
          ? '両方で編集'
          : c.kind === 'deleted-here-edited-there'
            ? 'こちらで消したが相手で編集'
            : '相手で消したがこちらで編集';
    out.push(`  ・${what}: 「${c.title}」${c.copyTitle === undefined ? '' : ` → 別のノート「${c.copyTitle}」`}`);
  }
  for (const x of racedCopies) out.push(`  ・取り込む直前に編集: 「${x.title}」 → 別のノート「${x.copyTitle ?? ''}」`);
  if (plan.conflicts.length + racedCopies.length > 0) out.push(CONFLICT_HOWTO);
  if (plan.needFull.length > 0) {
    out.push(`本文が差分に入っていなくて取り込めなかったノート: ${plan.needFull.length} 件。相手の端末で「差分を書き出す(全件)」を選んで書き出し直してください`);
    for (const t of plan.needFull.slice(0, 20)) out.push(`  ・「${t}」`);
  }
  if (extra.missingAssets.length > 0) {
    out.push(`足りない添付: ${extra.missingAssets.length} 件(ノートの参照は残しています。相手の端末で書き出し直すと入ります)`);
    for (const t of extra.missingAssets.slice(0, 20)) out.push(`  ・${t}`);
  }
  if (extra.omittedAssets !== undefined && extra.omittedAssets.count > 0) out.push(syncOmittedAssetsLine(extra.omittedAssets.count, extra.omittedAssets.bytes));
  if (extra.sharedMissing !== undefined && extra.sharedMissing.length > 0) {
    out.push(syncSharedMissingLine(extra.sharedMissing.length));
    for (const t of extra.sharedMissing.slice(0, 20)) out.push(`  ・${t}`);
  }
  if (extra.badAssets.length > 0) {
    out.push(`内容が差分ファイルの添付の一覧(hash)と合わず、取り込まなかった添付: ${extra.badAssets.length} 件(ファイルが読めない状態か、書き換えられた可能性があります。参照は残しています)`);
    for (const t of extra.badAssets.slice(0, 20)) out.push(`  ・${t}`);
  }
  if (file.dropped.reserved > 0) out.push(`アプリ自身のノート(システム領域)を指す行が ${file.dropped.reserved} 件あったので、取り込みませんでした`);
  if (file.dropped.relations > 0) out.push(`取り込めない種類のつながりが ${file.dropped.relations} 本あったので、足しませんでした(フォルダの親子は、ノートの置き場所として別に取り込みます)`);
  if (extra.regenerated) out.push('この端末の記録が別の端末と重なっていたため、端末の ID を作り直しました。同期の記録は最初からになります');
  out.push(...extra.warnings);
  // ⚠ 最後の行は取り消しの限界(取り消せる回だけ)
  if (extra.undoable) out.push(UNDO_LIMIT_LINE);
  return out;
}

/** 相手のノートの指紋を worker で測る(本文を主スレッドで SHA-256 しない)。 */
async function measureRemoteNotes(deps: SyncDeps, notes: readonly DiffNote[]): Promise<Map<string, Fp>> {
  const out = new Map<string, Fp>();
  const BATCH = 200;
  for (let i = 0; i < notes.length; i += BATCH) {
    const rows = await deps.request({ op: 'syncMeasureNotes', notes: notes.slice(i, i + BATCH).map((n) => ({ lid: n.lid, title: n.title, archetype: n.archetype, parentLid: n.parentLid, body: n.body })) });
    for (const r of rows) out.set(r.lid, { content: r.content, place: r.place });
  }
  return out;
}

/** 差分の取り込み。⚠ 呼ぶのは `import-pkc2.ts`(manifest.format が `pkc3-diff` のとき)。 */
export async function importSyncDiff(deps: SyncDeps, file: File | Blob, name: string): Promise<{ ok: boolean; count: number }> {
  const fail = (m: string): { ok: false; count: 0 } => {
    deps.notify?.(''); // 進行中の字を残さない
    (deps.reportProblem ?? deps.notify)?.(m);
    return { ok: false, count: 0 };
  };
  if (!deps.enabled()) return fail(SYNC_OFF_REFUSAL);
  let diff: DiffFile;
  try {
    deps.notify?.('取り込み中…(差分ファイルを読んでいます)');
    diff = await readDiffZip(file);
  } catch (e) {
    return fail(`「${name}」: ${errorText(e)}`);
  }
  const r = await applySyncDiff(deps, diff, name);
  return { ok: r.ok, count: r.count };
}

/** 取り込みの結果(同期フォルダが次の回の振る舞いを決めるのに使う)。 */
export interface ApplyOutcome {
  ok: boolean;
  count: number;
  /**
   * 無人の回(`auto`)で、人の確認が要るので取り込まなかった理由。`pair` = 初めての相手(ワークスペースの対応)/
   * `device` = 自分の端末 id のファイルが自分の記録に無い(端末のデータの複製)。手で同期すると確認を出す。
   */
  pending?: 'pair' | 'device' | 'review';
  /** 🔴 `pending: 'review'` のときの変更サマリ(#2119 C。同期フォルダが「確認待ち」の知らせに使う)。 */
  review?: SyncReview;
  /** 手で同期した回で、確認に「やめる」と答えた(取り込んでいない ── 取り込んだことにしない)。 */
  declined?: boolean;
  /** 取り込めなかった理由(`ok: false`)。⚠ 無人の回は自分では言わず、ここで返す(呼び手が同じ理由を繰り返さないように束ねる)。 */
  reason?: string;
  /** 本文が入っていなくて取り込めなかったノートがある(相手に全件を頼む)。 */
  needFull: boolean;
  /** 反映した件数(ノート・印)と競合の数。 */
  changed: number;
  conflicts: number;
  /** 🔴 送り手の上限(#2152)で省かれていて、こちらにまだ無い添付(同期フォルダが「未取得の大型添付」として出す)。 */
  omittedAssets?: Array<{ key: string; size: number }>;
  /** 🔴 保管先の共有添付をまだ受け取れていない hash(#2152 段 2。保管先に現れたら、同期フォルダが同じファイルをもう一度取り込む)。 */
  missingBlobs?: string[];
}

/** 🔴 保管先の共有添付を読む口(#2152 段 2。同期フォルダ・保管先から読んだときだけ)。`null` = 保管先に無い。 */
export type FetchExternalBlob = (hash: string) => Promise<Blob | null>;

/**
 * 🔴 **読んだ差分ファイルを取り込む(転送手段に依らない核)**。手で選んだファイル(段 2)も同期フォルダ(段 3)もここを通る。
 * `auto`(同期フォルダの定期の回)では**確認を出さない** ── 確認が要る物(初めての相手・端末 id の重複)は取り込まずに `pending` を返し、
 * 結果の面も「何か変わった・注意がある」ときだけ出す(何も変わらない回に面を出さない)。
 */
/**
 * 🔴 **取り込みをやめた時の知らせは、どの確認で止まったかを頭に書く**(#2390 / 外部レビュー Q-081)。
 * ⚠ 直す前は 3 つとも「取り込みをやめました」で始まり、違いは末尾の括弧だけだった(確認が 2 つ続くと、1 つ目で止まったのか
 *   2 つ目で止まったのか分からない)。「何も書き換えていません」は言い過ぎ ── やめても、相手の端末の名前は「同期の相手」に憶える
 *   ので、言うのは「ノートは変わっていません」。
 */
export const SYNC_DECLINED_PAIR = '同じ物かどうかの確認で、取り込みをやめました(ノートは変わっていません)';
export const SYNC_DECLINED_REVIEW = '内容の確認で、取り込みをやめました(ノートは変わっていません)';
export const SYNC_DECLINED_REGEN = '端末の ID を作り直す確認で、取り込みをやめました(ノートは変わっていません)';

export async function applySyncDiff(
  deps: SyncDeps,
  diff: DiffFile,
  name: string,
  /**
   * `auto` = 無人の回。`folder` = 同期フォルダから読んだ(user が選んだフォルダの中のファイル)──
   * このときだけ、相手のファイルが言う「確認済みの対応」(`manifest.pairs`)で初回の確認を省く。手で選んだファイルでは省かない。
   */
  opts: {
    auto?: boolean;
    folder?: boolean;
    fetchExternalBlob?: FetchExternalBlob;
    /**
     * 🔴 `ai` = AI ピア連携の置き場から読んだ(#2160 段 2)。名乗り(`peerKind`)に依らず、取り込む前に毎回確認する
     * (user がその相手に「確認を省く」を明示したときだけ省く)。
     */
    channel?: 'ai';
  } = {},
): Promise<ApplyOutcome> {
  const auto = opts.auto === true;
  const fail = (m: string): ApplyOutcome => {
    deps.notify?.(''); // 進行中の字を残さない
    // 🔴 無人の回は言わない(5 分ごとに同じ問題をメッセージへ積まない)── 理由を返し、同期フォルダの係が 1 度だけ言う
    if (!auto) (deps.reportProblem ?? deps.notify)?.(m);
    return { ok: false, count: 0, needFull: false, changed: 0, conflicts: 0, reason: m };
  };
  const quiet = (extra: Partial<ApplyOutcome> = {}): ApplyOutcome => ({ ok: true, count: 0, needFull: false, changed: 0, conflicts: 0, ...extra });
  if (!deps.enabled()) return fail(SYNC_OFF_REFUSAL);
  // 🔴 同期フォルダのファイルは、名前の端末 id と中身の端末 id が同じでなければ読まない(名前で「誰のファイルか」を決めているため)
  if (opts.folder === true && deviceOfFileName(name) !== diff.manifest.device) {
    return fail(`「${name}」は、ファイル名と中身の端末が違うため取り込みませんでした(名前を変えたファイルか、別の端末のファイルをコピーした可能性があります)`);
  }
  let committed = false;
  try {
    await deps.ensureConfigured?.();
    await deps.settle();
    const snap = await deps.request({ op: 'syncSnapshot', cid: deps.cid, ensureDevice: true });
    if (snap.device === null) return fail('端末の記録を作れませんでした');
    const peerDevice = diff.manifest.device;
    // 🔴 相手を憶える(設定の「同期の相手」の一覧。名乗りは写す ── AI と一度名乗った端末は AI のまま)。対応づけ済みの相手も一覧へ
    for (const d of Object.keys(snap.pairs)) if (d !== peerDevice && d !== snap.device && deps.peers?.get(d) === undefined) deps.peers?.noteSeen(d, {});
    if (!isSameDevice(snap.device, peerDevice)) deps.peers?.noteSeen(peerDevice, {
      ...(diff.manifest.peerKind === undefined ? {} : { kind: diff.manifest.peerKind }),
      ...(diff.manifest.peerLabel === undefined ? {} : { label: diff.manifest.peerLabel }),
      at: (deps.now?.() ?? new Date()).toISOString(),
    });
    const from = `${peerLabel(peerDevice)}、${exportStamp(diff.manifest.exported_at) || '書き出しの日時は不明'}`;
    // ── 端末 id の重複(約束 4)
    let regenerate: string | undefined;
    if (isSameDevice(snap.device, peerDevice)) {
      // 🔴 自分の差分を、別のワークスペースへ取り込もうとしている(複製ではない)── 記録を巻き込まないよう断る
      if (diff.manifest.cid !== deps.cid) {
        return fail(
          `この差分ファイルは、この端末の別のワークスペース「${diff.manifest.title}」から書き出した物です(書き出した端末が同じ)。このワークスペースへは取り込めません。` +
            `別の端末のファイルを取り込んでください。端末の記録を最初からにしたいときは、設定の「${SYNC_SETTING_LABEL}」の「${SYNC_FORGET_LABEL}」を使います`,
        );
      }
      const mine = snap.outs[diff.manifest.seq];
      if (mine !== undefined && mine === fingerprintDigest(diff.container.fingerprints)) {
        deps.notify?.('この端末が書き出した差分ファイルです。取り込む物はありません');
        return quiet();
      }
      // 無人の回は確認を出さない(作り直しは同期の記録を全部消すので、人が見ているときだけ)
      if (auto) return quiet({ pending: 'device' });
      // 🔴 自分の記録に無い(古い・端末のデータの複製)── 端末 ID の作り直しは同期の記録を全部消すので、専用の確認を取る
      const ok = await deps.confirmAction(
        'この差分ファイルは、この端末が書き出した物に見えますが、この端末の記録にはありません(記録が古くなったか、端末のデータを複製した可能性があります)。' +
          '続けると、この端末の ID を作り直し、すべての同期の記録(相手との対応・前回の同期の記録)を最初からにします。作り直して取り込みますか?',
        { okLabel: '作り直して取り込む', cancelLabel: 'やめる' },
      );
      if (!ok) {
        deps.notify?.(SYNC_DECLINED_REGEN);
        return quiet({ declined: true });
      }
      regenerate = deviceIdFromBytes((deps.randomBytes ?? ((n) => crypto.getRandomValues(new Uint8Array(n))))(8));
    }
    // 作り直す端末は、同期の記録を捨てて始める(相手との対応も含む)
    const knownPeerCid = regenerate === undefined ? snap.pairs[peerDevice] : undefined;
    // ── ワークスペースの対応(約束 1)。対応が無いまま取り込まない
    if (knownPeerCid !== undefined && knownPeerCid !== diff.manifest.cid) {
      return fail(
        `${peerLabel(peerDevice)}の、別のワークスペースと対応づけてあるため、この差分ファイル(元のワークスペース「${diff.manifest.title}」)は取り込めません。` +
          `対応づけを最初からにするには、設定の「${SYNC_SETTING_LABEL}」の「${SYNC_FORGET_LABEL}」を押してください(ノートは消えません)`,
      );
    }
    // 🔴 無人の回で初めての相手: 相手の側で、この端末のこのワークスペースとの対応を人が確認済みなら、そのまま取り込む(確認は 1 度で済む)
    const confirmedThere = opts.folder === true && diff.manifest.pairs?.[snap.device] === deps.cid;
    if (knownPeerCid === undefined && auto && !confirmedThere) return quiet({ pending: 'pair' });
    const baseline = regenerate === undefined ? toBaseline(snap.bases[peerDevice]?.baseline ?? {}) : {};
    const localStates: KeyedState[] = snap.states.map((s) => ({ key: s.key, content: s.content, ...(s.place === undefined ? {} : { place: s.place }) }));
    const now = deps.now?.() ?? new Date();
    // 🔴 本文の指紋は worker で測る(主スレッドで SHA-256 しない)
    const remoteNoteFps = await measureRemoteNotes(deps, diff.container.notes);
    // 🔴 1 つのファイルを複数の相手が読む形(同期フォルダ)では、自分宛ての記録を使う(競合の連鎖を止める `peerBase`)
    const mineBase = diff.container.peerBases?.[snap.device];
    const remote = mineBase === undefined ? diff : { ...diff, container: { ...diff.container, peerBase: mineBase } };
    // 🔴 こちらが選択同期: 対象の外のノートへの相手の変更・削除を反映しない / 新しく入るノートを直接指定へ足す
    // 🔴 範囲の差し替え(AI ピア連携。#2160 段 2)── その範囲の外への変更は反映しない(通常の同期の範囲は読まない)
    const scopeOverride = deps.scope?.() ?? null;
    const localClosure = selectiveClosureOf(snap, scopeOverride);
    const plan = planSyncImport({
      remote,
      remoteNoteFps,
      localStates,
      localRelations: snap.relations,
      localTitles: new Map(snap.notes.map((n) => [n.lid, n.title] as const)),
      localTombstones: snap.tombstones,
      localRevivals: snap.revivals,
      localUndone: snap.undone,
      baseline,
      // 🔴 版の印(#2378)。印の行を知らない時は渡さない(今までと同じ判定)
      ...(snap.marks === undefined
        ? {}
        : {
            localMarks: new Map<string, MarkRow>(
              snap.marks.map((m) => [
                m.key,
                m.own === undefined ? { seen: m.seen } : { own: { fp: m.own.place === undefined ? { content: m.own.content } : { content: m.own.content, place: m.own.place }, v: m.own.v }, seen: m.seen },
              ]),
            ),
            baselineMarks: regenerate === undefined ? (snap.bases[peerDevice]?.marks ?? {}) : {},
          }),
      date: dateOf(now),
      genLid: deps.genLid,
      ...(localClosure === null ? {} : { localSelective: { selectedLids: new Set(localClosure.lids), directAndDescendantLids: localClosure.directAndDescendant } }),
    });

    /**
     * 🔴 **初めての相手の確認に、何が入るかと、消したノートが戻りうることを書く**(#2383 / 外部レビュー Q-066)。
     * ⚠ 直す前は、ワークスペースの名前と端末の名前・日時だけで、押すと相手が持っている古いノートも入り、消したはずのノートが
     *   戻っても、押した時の確認とは結び付かなかった。⚠ 何も書かない計画を先に立ててから聞く(書くのは聞いた後)。
     */
    if (knownPeerCid === undefined && !confirmedThere) {
      const same = diff.manifest.title === deps.title();
      /**
       * 🔴 **ゴミ箱へ移るノートの題名を、同意の行のすぐ下に書く**(#2395 / Q-082)。同期フォルダの道では、この確認の次に
       *   「取り込みますか?」は出ない(確認の要る相手でなければ)── 直す前は件数だけで、どのノートが消えるか分からないまま進んだ。
       *   題名の出し方とピン留め・色ラベルの印は、取り込む前の確認(#2370 / Q-074)と同じ部品。題名はこの端末のノートの物。
       * 🔴 **字の順番**(Q-066 の続き。表 67 行 H): 題名が違う時の注意 → 同意 → ゴミ箱へ移すノート → 件数と戻りうること →
       *   切り替えの手順 → 端末と日時。
       */
      const trashLine = reviewTrashLine(
        buildSyncReview({
          plan,
          localTitles: new Map(snap.notes.map((n) => [n.lid, n.title] as const)),
          peer: { device: peerDevice },
          newAssets: 0,
          firstContact: true,
          pinnedLids: new Set(snap.pins),
          labeledLids: new Set(snap.labels.map((l) => l.lid)),
        }),
        true,
      );
      const msg = [
        same ? null : '題名が違います。別のワークスペースのつもりなら、いったんやめてください。',
        `相手の端末のワークスペース「${diff.manifest.title}」を、このワークスペース「${deps.title()}」と同じ物として取り込みますか?(次からは確認しません)`,
        trashLine,
        ...firstContactLines(plan, trashLine !== null),
        same ? null : '別のワークスペースへ取り込むときは、先に切り替えるか新しく作ってから取り込んでください。',
        `(${from})`,
      ]
        .filter((x): x is string => x !== null)
        .join('\n');
      if (!(await deps.confirmAction(msg, { okLabel: '同じ物として取り込む', cancelLabel: 'やめる' }))) {
        deps.notify?.(SYNC_DECLINED_PAIR);
        return quiet({ declined: true });
      }
    }
    // ── 🔴 取り込む前の人の確認(#2119 C)。手で選んだファイルは毎回、同期フォルダ・保管先は「毎回確認する」相手(AI は既定)だけ。
    //   自動の回は確認を出さずに確認待ち(`pending: 'review'`)で返す ── 黙って反映しない。やめたら 1 バイトも書かない
    const peerPref = deps.peers?.get(peerDevice);
    const needsReview = opts.channel === 'ai' ? aiChannelNeedsReview(peerPref) : peerNeedsReview(peerPref, diff.manifest.peerKind);
    if (opts.folder !== true || needsReview) {
      const stored = await deps.listStoredBlobKeys();
      const newAssets = new Set<string>();
      for (const u of plan.upserts) if (u.content !== undefined) for (const k of referencedAssets(u.content.body)) if (!stored.has(k)) newAssets.add(k);
      const review = buildSyncReview({
        plan,
        localTitles: new Map(snap.notes.map((n) => [n.lid, n.title] as const)),
        peer: {
          device: peerDevice,
          // 🔴 AI ピア連携の置き場から読んだ相手は、名乗りが無くても AI ピアとして見せる(#2160 段 2)。⚠ 表示だけ ── 相手の記録
          //   (`noteSeen`)には写さない(同じ人の別の端末が AI の置き場に居ても、通常の同期で AI 扱いにしない)
          ...(diff.manifest.peerKind !== undefined
            ? { kind: diff.manifest.peerKind }
            : opts.channel === 'ai'
              ? { kind: 'ai' as const }
              : {}),
          ...(diff.manifest.peerLabel === undefined ? {} : { label: diff.manifest.peerLabel }),
          ...(peerPref === undefined ? {} : { pref: peerPref }),
        },
        newAssets: newAssets.size,
        // 🔴 初めて接続する相手(この相手との前回の同期の記録が無い)は、確認にそう添える
        firstContact: snap.bases[peerDevice] === undefined,
        // 🔴 ゴミ箱へ移すノートにピン留め・色ラベルが付いていれば、その印も書く(#2370 / Q-074)
        pinnedLids: new Set(snap.pins),
        labeledLids: new Set(snap.labels.map((l) => l.lid)),
      });
      if (review.hasChanges) {
        if (auto) return quiet({ pending: 'review', review });
        if (!(await deps.confirmAction(reviewConfirmText(review, from), { okLabel: '取り込む', cancelLabel: 'やめる' }))) {
          deps.notify?.(SYNC_DECLINED_REVIEW);
          return quiet({ declined: true });
        }
      }
    }

    // ── 反映(1 つの tx)。⚠ 添付の実体は**反映のあとに**書く(失敗したら何も書かれていない = 言葉どおり)
    const applied = await deps.request({
      op: 'syncApply',
      cid: deps.cid,
      input: {
        peer: peerDevice,
        peerCid: diff.manifest.cid,
        peerSeq: diff.manifest.seq,
        ...(regenerate === undefined ? {} : { regenerateDevice: regenerate }),
        upserts: plan.upserts.map((u) => ({
          lid: u.lid,
          ...(u.content === undefined ? {} : { content: u.content }),
          ...(u.place === undefined ? {} : { place: u.place }),
          ...(u.expect === undefined ? {} : { expect: u.expect }),
          ...(u.fallback === undefined ? {} : { fallback: u.fallback }),
        })),
        trash: plan.trash,
        trashExpect: plan.trashExpect,
        ...(Object.keys(plan.trashNames).length === 0 ? {} : { trashNames: plan.trashNames }),
        ...(plan.revivals.length === 0 ? {} : { revivals: plan.revivals }),
        ...(Object.keys(plan.baselineMarks).length === 0 ? {} : { baselineMarks: plan.baselineMarks }),
        ...(plan.markUpdates.length === 0 ? {} : { markUpdates: plan.markUpdates }),
        relationAdds: plan.relationAdds,
        relationRemoves: plan.relationRemoves,
        labelSets: plan.labelSets,
        pinSets: plan.pinSets,
        // ⚠ 範囲を差し替えている(AI ピア連携)ときは worker の設定(通常の同期の範囲)へ書かない ── 下で `addScopeLids` へ渡す
        ...(plan.selectiveSelectAdds.length === 0 || scopeOverride !== null ? {} : { selectiveSelectAdds: plan.selectiveSelectAdds }),
        baseline: plan.baseline,
        nowIso: now.toISOString(),
      },
    });
    committed = true;
    if (scopeOverride !== null && plan.selectiveSelectAdds.length > 0) deps.addScopeLids?.(plan.selectiveSelectAdds);

    // ── 添付(参照されている物だけ)と、足りない添付・内容が合わない添付の一覧
    const stored = await deps.listStoredBlobKeys();
    const available = new Map<string, ReadableAssetSource>(diff.assetSources);
    const metaByKey = new Map<string, DiffAssetMeta>(diff.container.assets.map((a) => [a.key, a] as const));
    const missing: string[] = [];
    const bad: string[] = [];
    const omitted = new Map<string, number>();
    const done = new Set<string>();
    const sharedMissing: string[] = [];
    const missingBlobs = new Set<string>();
    const fetchExternal = opts.fetchExternalBlob;
    /**
     * 🔴 保管先の共有添付を 1 つ受け取る(#2152 段 2)。⚠ 中身の SHA-256(と大きさ)が目録と合わなければ 1 バイトも置かない。
     * 見つからない・通信の失敗 → まだ受け取れていない(次の回・「今すぐ同期」で受け取り直す)/ 合わない・復号できない → 取り込まない。
     */
    const fetchShared = async (key: string, meta: DiffAssetMeta, label: string): Promise<void> => {
      done.add(key);
      const hash = meta.hash as string;
      if (fetchExternal === undefined) {
        sharedMissing.push(label);
        return;
      }
      let blob: Blob | null;
      try {
        blob = await fetchExternal(hash);
      } catch (e) {
        if (e instanceof E2EError) bad.push(label);
        else {
          sharedMissing.push(label);
          missingBlobs.add(hash);
        }
        return;
      }
      if (blob === null) {
        sharedMissing.push(label);
        missingBlobs.add(hash);
        return;
      }
      if ((meta.size > 0 && blob.size !== meta.size) || (await blobSha256Hex(blob)) !== hash) {
        bad.push(label);
        return;
      }
      await deps.putBlob(key, blob);
      await deps.putAssetMeta({ key, mime: meta.mime, size: blob.size, hash });
    };
    for (const u of plan.upserts) {
      if (u.content === undefined) continue;
      for (const key of referencedAssets(u.content.body)) {
        if (stored.has(key) || done.has(key)) continue;
        const label = `「${u.content.title || '(無題)'}」の添付`;
        const src = available.get(key);
        if (src === undefined) {
          // 🔴 送り手が上限で省いた添付は「足りない(壊れ・行方不明)」ではない ── 分けて数え、直送パックへ案内する
          const om = metaByKey.get(key);
          if (om?.omitted === 'blob') await fetchShared(key, om, label);
          else if (om?.omitted === 'size-limit') omitted.set(key, Number.isFinite(om.size) && om.size > 0 ? om.size : 0);
          else missing.push(label);
          continue;
        }
        done.add(key);
        try {
          const blob = await readAssetSource(src);
          const meta = metaByKey.get(key);
          // 🔴 添付の一覧の hash と内容が合うか(合わなければ置かない。内容が違う添付を、正しい key の下へ入れない)
          if (meta?.hash != null && (await blobSha256Hex(blob)) !== meta.hash) {
            bad.push(label);
            continue;
          }
          // 🔴 hash を持たない添付(大きくて hash を取らなかった物)は、大きさだけでも合わせる(#2000 段 4a-1 のついで。user 指摘)
          //   ── 途中で切れた・取り違えた添付を、正しい key の下へ黙って入れない
          //   ⚠ 大きさが 0 の目録は照合しない(読む側は欠けた大きさを 0 で埋める ── 0 と比べると正しい添付を落とす)
          if (meta?.hash == null && typeof meta?.size === 'number' && meta.size > 0 && blob.size !== meta.size) {
            bad.push(label);
            continue;
          }
          await deps.putBlob(key, blob);
          await deps.putAssetMeta({ key, mime: meta?.mime ?? 'application/octet-stream', size: meta?.size ?? assetSourceSize(src), hash: meta?.hash ?? null });
        } catch {
          missing.push(`${label}(読み込めませんでした)`);
        }
        available.delete(key); // 引くと同時に手放す(zip の参照を最後まで持たない)
      }
    }
    // 🔴 受け取り直し(#2152 段 2)── ノートは前の回に取り込み済みでも、共有添付だけ受け取れていない物がある(通信の失敗・
    //   保管先への届きが遅れた)。⚠ いまこの端末で生きているノートの本文が参照している物だけ(消したノートの添付は取らない)。
    //   既に手元に在る物は読まない(保管先への読み込みゼロ)
    if (fetchExternal !== undefined) {
      const want = diff.container.assets.filter((a) => a.omitted === 'blob' && !stored.has(a.key) && !done.has(a.key));
      if (want.length > 0) {
        const keys = new Set(want.map((a) => a.key));
        const live = new Set(snap.notes.map((n) => n.lid));
        const upserted = new Set(plan.upserts.map((u) => u.lid));
        const byNote = new Map<string, string[]>();
        for (const n of diff.container.notes) {
          if (!live.has(n.lid) || upserted.has(n.lid)) continue;
          const ks = referencedAssets(n.body).filter((k) => keys.has(k));
          if (ks.length > 0) byNote.set(n.lid, ks);
        }
        const lids = [...byNote.keys()];
        const titles = new Map(snap.notes.map((n) => [n.lid, n.title] as const));
        for (let i = 0; i < lids.length; i += 200) {
          const rows = await deps.request({ op: 'getBodies', cid: deps.cid, lids: lids.slice(i, i + 200) });
          for (const r of rows) {
            const refs = new Set(referencedAssets(r.body));
            for (const key of byNote.get(r.lid) ?? []) {
              if (done.has(key) || !refs.has(key)) continue;
              const meta = metaByKey.get(key);
              if (meta === undefined) continue;
              await fetchShared(key, meta, `「${titles.get(r.lid) || '(無題)'}」の添付`);
            }
          }
        }
      }
    }

    await deps.reload();
    const token: SyncUndoToken = applied.undo;
    // 🔴 無人の回(`auto`)は「取り込みを取り消す」を登録しない ── 登録は 1 回分なので、直前に人が手で取り込んだ回の取り消しを奪ってしまう
    const undoable = !auto && (token.entries.length > 0 || token.relationsAdded.length > 0 || token.relationsRemoved.length > 0 || (token.attrs?.length ?? 0) > 0);
    if (undoable) {
      deps.rememberUndo?.({
        count: token.entries.length,
        token,
        run: async () => {
          const r = await deps.request({ op: 'syncUndo', cid: deps.cid, token });
          await deps.reload();
          return r;
        },
      });
    }
    const lines = summaryLines(plan, diff, {
      missingAssets: missing,
      placedAtRoot: applied.placedAtRoot,
      regenerated: regenerate !== undefined,
      badAssets: bad,
      ...(omitted.size === 0 ? {} : { omittedAssets: { count: omitted.size, bytes: [...omitted.values()].reduce((a, n) => a + n, 0) } }),
      ...(sharedMissing.length === 0 ? {} : { sharedMissing }),
      raced: applied.raced,
      ...(applied.sameBody === undefined ? {} : { sameBody: applied.sameBody }),
      warnings: diff.warnings,
      undoable,
      ...(knownPeerCid === undefined && confirmedThere ? { firstContactAuto: true } : {}),
    });
    const conflictCount = plan.conflicts.length + applied.raced.filter((x) => x.copyLid !== undefined).length;
    const changed = applied.written + applied.trashed + applied.relationsAdded + applied.relationsRemoved + applied.labelsChanged + applied.pinsChanged;
    const worthReport = changed > 0 || conflictCount > 0 || plan.needFull.length > 0 || missing.length > 0 || bad.length > 0 || omitted.size > 0 || sharedMissing.length > 0 || plan.summary.attrConflicts > 0 || regenerate !== undefined;
    // 無人の回は、何も変わらず注意も無ければ面を出さない(5 分ごとに空の結果を出さない)
    if (!auto || worthReport) deps.report(lines, { conflicts: conflictCount > 0 });
    if (conflictCount > 0) {
      const text = `端末間の同期で競合したノートが ${conflictCount} 件あります。${CONFLICT_HOWTO}。一覧は、ノートの検索で「同期の競合」を探すと出せます(取り込み結果の「競合のノートを一覧する」ボタンでも探せます)`;
      deps.postMessage?.({ kind: 'caution', source: 'sync', text, fixedHead: text });
    }
    deps.notify?.(`差分を取り込みました(${plan.summary.created + plan.summary.updated + plan.summary.merged + plan.summary.restored + plan.summary.trashed} 件を反映、競合 ${conflictCount} 件)`);
    return {
      ok: true,
      count: applied.written + applied.trashed,
      needFull: plan.needFull.length > 0,
      changed,
      conflicts: conflictCount,
      ...(omitted.size === 0 ? {} : { omittedAssets: [...omitted].map(([key, size]) => ({ key, size })) }),
      ...(missingBlobs.size === 0 ? {} : { missingBlobs: [...missingBlobs] }),
    };
  } catch (e) {
    return fail(
      committed
        ? `「${name}」の取り込みは反映済みですが、後の処理で失敗しました(画面を再読み込みしてください): ${errorText(e)}`
        : `「${name}」を取り込めませんでした(何も書き込んでいません): ${errorText(e)}`,
    );
  }
}
