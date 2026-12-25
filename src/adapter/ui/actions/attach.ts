/**
 * 添付取込(P4a): **File → Blob 直 put**。
 *
 * PKC2 からの総合的見直し(調査 2026-07-31):
 * - base64 経路(FileReader → container.assets[key] = base64)を書き込み側から
 *   廃止 ── PKC2 の +293MB 常駐と「250MB 上限(根拠が base64 ヒープ)」を持ち込まない。
 *   上限は quota preflight(storage.estimate)に置き換える
 * - asset key 規則は `ast-<ts36>-<rand>` の **1 本**(PKC2 は 3 規則混在。
 *   旧規則は P6 import 側で受理する)
 * - dedupe は **content addressing**(key = bytes の SHA-256)── 台帳を引かずに
 *   構造的に一意になる(user 指示 2026-08-01「ZFS と同じ発想」)。実体は
 *   `storage/asset-key.ts`。PKC2 は base64 文字列 hash で、経路により
 *   「toast のみ / 再利用」が不一致だった
 * - hash/size メタは put と同時に書く(後付け reconcile 走査を構造的に不要にする
 *   ── PKC2 は走査が 500MB データで boot OOM を誘発した)
 */
import { errorText } from '@features/error-text';
import { markName } from '@features/message/message-log';
import type { Dispatcher } from '@adapter/state/dispatcher';
import { phaseBlockReason } from '@adapter/state/app-state';
import { attachedNotInBodyElsewhereText, dropCursor, noteToPutInto, putAssetIntoNote, type DroppedAt } from './asset-into-note';
import { editedElsewhereReason, type EditLockPort } from '@adapter/state/edited-elsewhere';
import { createWritableQueue } from './writable-queue';
import { attachmentBody } from '@features/flavor/attachment-flavor';
import { identifyAsset, assetKeyFromHash } from '@adapter/platform/storage/asset-key';
import { SHRINK_REMEMBER_LABEL, shrinkPlan, shrinkQuestion } from '@features/asset/image-shrink';
import { generateLid } from './binder';
import { isAppendable } from '@features/flavor/append-spec';
import { noticeUnlessRefused } from '@adapter/ui/render/refusal-watch';

export interface AttachDeps {
  /**
   * 🔴 **別のタブ・窓が編集中のノートへは、本文に入れない**(#1087。追記・収録と同じ門 = `editedElsewhereReason`)。
   * ⚠ 省略 = 問い合わせない(口の無い環境。アプリは必ず渡す)。確かめるのは**取り込みの回に 1 度**。
   */
  lock?: EditLockPort;
  putBlob(assetKey: string, blob: Blob): Promise<void>;
  /**
   * 🔴 **預かった取込を、資産の門(`withAssetGate`)の中で走らせる口**(#724 ⑤)。
   *
   * ⚠ 編集中に預かった `run` は、呼び側の `withAssetGate(() => attachFiles(...))` の
   *   鎖が**解けた後**に `writable-queue` から走る ── そのとき `putBlob` → `CREATE_ENTRY`
   *   の間(bytes はあるが参照が無い窓)を誰も排他していなかった。整理(未参照 GC)が
   *   重なると取込中の bytes を消す(`asset-gate.ts` が禁じている当の窓)。
   * 🔑 だから預かった `run` は**この口で包んで**走らせる。アプリは `withAssetGate.queued`
   *   を渡す(user はもう file を選んでいるので、断る側ではなく待つ側)。
   * ⚠ optional にしない ── 渡し忘れを tsc が黙ると、症状は「まれに添付が消える」という
   *   いちばん気づけない形で戻る(CLAUDE.md §7「待ちの口は optional にしない」)。
   */
  gate(run: () => Promise<void>): Promise<void>;
  putMeta(meta: {
    key: string;
    mime: string;
    size: number;
    hash: string | null;
  }): Promise<void>;
  /**
   * 🔴 **bytes(blob)側に既に在る key**(#1087)── 「同じ物は書かない」の判定に使う。
   * ⚠ meta 行で判定しない:整理(GC)は `deleteBlob` → `deleteMeta` の順なので、
   *   途中で落ちると meta だけが残る(設計上の想定内)。meta で見ると bytes を書かずに
   *   参照だけを作り、**開けない添付**ができる(取り込みの側は review H-1 で既に直してある)。
   */
  listStoredBlobKeys(): Promise<readonly string[]>;
  /**
   * 🔴 **登録行（`assets` 表）側に既に在る key**（#1087）── bytes が在るのに登録行が無い物を埋めるのに使う。
   * ⚠ 作り直しは sqlite を捨てるので、bytes（IndexedDB）だけ残って登録行が無い添付が起きうる。
   *   そこへ同じ添付をもう一度付けても、bytes が在ると `putMeta` を呼ばないので**登録行が戻らず**、
   *   書き出し・容量の内訳に出ないままになっていた。
   * ⚠ 省略可（無い環境は今までどおり、bytes が在れば登録行には触らない）。アプリは必ず渡す。
   */
  listMetaKeys?(): Promise<readonly string[]>;
  /**
   * 🔴 **登録行の種類(鍵 → mime)**(#1163 依頼 290 = A)。同じ中身を 2 回添付したとき、1 回目の種類が「不明」
   * (`application/octet-stream` / 空)なら、2 回目に分かった種類で登録を直すのに使う(本文の `[x](asset:…)` に
   * 再生ボタンが出るかは登録の種類で決まる ── 添付の順番で見え方が変わらないように)。
   * ⚠ 省略可。渡すと `listMetaKeys` の代わりに使われる(同じ「登録行が無い物を埋める」も兼ねる)。アプリは必ず渡す。
   */
  listMetaMimes?(): Promise<ReadonlyMap<string, string>>;
  /** quota preflight(無い環境では省略可)。 */
  estimate?(): Promise<{ usage?: number; quota?: number }>;
  /**
   * 🔴 **ハッシュを取る口**(P8 段㉓)。アプリからは**必ずワーカーを渡す**。
   *
   * 省略すると `identifyAsset` にそのまま落ちる = ハッシュがメインで走る。
   * 同じビルドの A/B(32MB の添付)で、メインの最大欠測が
   * **10/14ms(ワーカー)対 500/726ms(メイン)**。
   * user から実機で「添付とかでメインスレッドブロックするのは気になるね」と報告。
   *
   * ⚠ `identifyAsset` を直接 import しているとここで差し替えられない ──
   *   だから attach 側は**この口だけ**を見る。
   */
  hashBlob?(blob: Blob): Promise<string | null>;
  /**
   * 🔴 **画像を縮める口**(#412)。⚠ 復号と再符号化は重いのでワーカーへ。
   * ⚠ **渡さなければ縮めない**(元のまま入る = 安全側)。
   */
  shrinkImage?(blob: Blob, mime: string): Promise<{
    width: number;
    height: number;
    shrunk: { blob: Blob; width: number; height: number } | null;
  }>;
  /**
   * 🔴 **user に聞く口**(#412)。⚠ **渡さなければ縮めない**。
   *
   * 🔴 写真は user のものであり、縮めるのは**不可逆**である ──
   *   だから**黙って縮める道を作らない**。口が無ければ、聞けないので縮めない。
   */
  askShrink?(
    question: string,
    opts?: { readonly rememberLabel?: string },
  ): Promise<boolean | { readonly ok: boolean; readonly remember: boolean }>;
}


/**
 * file.type が空のときの拡張子 fallback(PKC2 は無くて後段の補正 hack を生んだ)。
 *
 * 🔴 **export する**(2026-08-16、着地前レビュー R11)。⚠ 同じ「拡張子 ↔ MIME」の
 * 対応が **3 か所**に在る(ここ / `pkc3-markdown-zip.ts` の `EXT_BY_MIME` /
 * `office-entry.ts` の `OFFICE_MIMES` + `OFFICE_EXTS`)── 手写しの例を並べた test
 * では**表ごと消す変異が生き延びる**ので、**母集団をここから採って全数で回す**。
 */
export const EXT_MIME: Record<string, string> = {
  md: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  /**
   * 🔴 **文字のファイル**(#1087)。OS が種類を付けない拡張子は `application/octet-stream` に落ち、
   * 添付のその場の表示(字として出す)が出なかった。
   * ⚠ 全部 `text/plain` にする ── 書き出し側の逆表(`EXT_BY_MIME`)は `text/plain` → `txt` の 1 本で、
   *   往復の検査(`ext-mime-parity`)がそれを求める。字として出すかは種類が `text/*` かで決まる。
   * ⚠ これは**宣言が空のときだけ**効く(`resolveMime` は `File.type` を先に採る)── ブラウザが
   *   `video/mp2t`(`.ts`)や `text/javascript`(`.js`)を付けたときは、そちらが勝つ。
   */
  log: 'text/plain',
  yaml: 'text/plain',
  yml: 'text/plain',
  xml: 'text/plain',
  py: 'text/plain',
  js: 'text/plain',
  ts: 'text/plain',
  sh: 'text/plain',
  toml: 'text/plain',
  ini: 'text/plain',
  c: 'text/plain',
  h: 'text/plain',
  go: 'text/plain',
  rs: 'text/plain',
  java: 'text/plain',
  json:'application/json',
  html: 'text/html',
  /**
   * 🔴 **拡張子は分かるのに「この種類は画面に出せません」になっていた物**(#1163 依頼 296。Gemini の裁定:推薦 A =
   * 表に足す)。種類が付かない取り込み(zip・フォルダ・Office の窓からの保存)では、この表だけが種類を決める。
   * ⚠ ブラウザが再生・表示できる物は、再生ボタンや画像で出る。見えていた物は変わらない(足すだけ)。
   * ⚠ 書き出しの逆表(`EXT_BY_MIME`)にも同じ対応を足した(往復は `ext-mime-parity` が全数で見る)。
   * ⚠ `weba` は `audio/webm`(書き出すと `.webm` に戻る ── 音と動画で容器が同じ。上の `webm` の注釈と同じ事情)。
   */
  htm: 'text/html',
  markdown: 'text/markdown',
  tsv: 'text/plain',
  jsonl: 'text/plain',
  sql: 'text/plain',
  css: 'text/plain',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  ico: 'image/x-icon',
  jfif: 'image/jpeg',
  apng: 'image/apng',
  jxl: 'image/jxl',
  opus: 'audio/opus',
  flac: 'audio/flac',
  aac: 'audio/aac',
  weba: 'audio/webm',
  oga: 'audio/ogg',
  aiff: 'audio/aiff',
  amr: 'audio/amr',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
  '3gp': 'video/3gpp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  // #1087: スマホの写真(heic / heif)と avif / bmp。書き出しの逆表(`EXT_BY_MIME`)にも同じ対応が要る
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  /**
   * 🔴 **録音が出しうる拡張子**(2026-09-09)。⚠ `capture-text.ts` の表は
   *   `ogg` / `m4a` / `mkv` を出しうるのに、ここに無かった ── 一度書き出して
   *   入れ直すと **`application/octet-stream`** になり、
   *   **その場で聞けなくなる**(`assetPreviewKind` が音と読めない)。
   * ⚠ `webm` は音と動画で同じ拡張子なので、ここは `video/webm` のまま
   *   (中身が音でも `<video>` で鳴る ── 逆に音として決め打つと動画が映らない)。
   */
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mkv: 'video/x-matroska',
  mp4: 'video/mp4',
  webm: 'video/webm',
  // 🔴 **Office**(2026-08-16、#205)。⚠ 10 種とも**1 つも入っていなかった** ──
  //    OS が MIME を付けない環境と、**Office の窓から戻ってきた bytes**
  //    (`File` ではないので `type` が無い)が全部 `application/octet-stream` に
  //    落ちていた。帰結: preview が出ない / md zip 書出しの名前が **`.bin`** になる
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  rtf: 'application/rtf',
  // ⚠ 入口(`office-entry.ts` の `OFFICE_EXTS`)には**前から在った**のに、
  //    この表と書出しの逆表に無かった ── 「開けるのに書き出すと `.bin`」だった
  odg: 'application/vnd.oasis.opendocument.graphics',
  fodt: 'application/vnd.oasis.opendocument.text-flat-xml',
  fods: 'application/vnd.oasis.opendocument.spreadsheet-flat-xml',
  fodp: 'application/vnd.oasis.opendocument.presentation-flat-xml',
};

export function resolveMime(name: string, declared: string): string {
  // ⚠ `application/octet-stream` は「種類不明」の宣言(ブラウザは拡張子を知らない型に付ける)── 宣言なしと同じに扱い、
  //   拡張子から引く(`a.pdf` が octet-stream のまま PDF として開けない、を作らない)
  if (declared && declared !== 'application/octet-stream') return declared;
  if (!name.includes('.')) return 'application/octet-stream'; // 拡張子なし
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return EXT_MIME[ext] ?? 'application/octet-stream';
}

/** 種類が分からない(登録行が空、または一般の種類)。 */
export function isUnknownMime(mime: string): boolean {
  return mime === '' || mime === 'application/octet-stream';
}

/**
 * 取り込む 1 件。⚠ **`File` でなくてよい** ── Office の窓から戻ってきた bytes は
 * `File` ではないので、`name` / `type` を**外から**与える形にしてある(#205)。
 */
export interface AttachItem {
  readonly name: string;
  /** 宣言 MIME(空なら拡張子から引く)。 */
  readonly type: string;
  readonly size: number;
  readonly blob: Blob;
}

/** 取り込めたか。⚠ `null` = 取り込まなかった(理由は既に `OP_FAILED` で出ている)。 */
export interface AttachedOne {
  readonly lid: string;
  readonly assetKey: string;
  readonly mime: string;
  readonly hash: string | null;
  /**
   * 🔴 **同じ中身の bytes が、この取り込みの前から在ったか**(#1163 依頼 213。Gemini の裁定:
   * 「同じファイルがすでにあります」と 1 行知らせる ── 作業は止めない)。
   * ⚠ `known` を渡した取り込み(添付ボタン・ドロップ)だけが言える。渡さない経路(録音・Office の保存)は常に未設定。
   */
  readonly duplicate?: boolean;
}

/** 資産として置いた結果。⚠ **ノート(entry)は作らない** ── それは呼び側の仕事。 */
export interface StoredAsset {
  readonly assetKey: string;
  readonly mime: string;
  readonly hash: string | null;
  /** 同じ中身の bytes が、置く前から在った(`known` に載っていた)。`AttachedOne.duplicate` の元。 */
  readonly already: boolean;
}

/**
 * 🔴 **同じファイルをもう一度添付したときの、知らせの頭**(#1163 依頼 213)。
 * ⚠ 作業は止めない ── 添付のノートは今までどおり作り、本文にも入れる。取り込みの知らせの文頭に 1 文足すだけ。
 */
export const DUPLICATE_ATTACH_NOTE = '同じファイルがすでにあります。';

/** まとめて取り込んだ回の、同じファイルの件数の言い方。 */
export function duplicateAttachSummary(count: number): string {
  return count === 1 ? DUPLICATE_ATTACH_NOTE : `同じファイルがすでにあるものが ${count} 件あります。`;
}

/**
 * 空き不足の知らせ。収録の経路(`fromCapture`)は録った物が残らないので、事実を言う。
 */
export function quotaShortMessage(name: string, fromCapture: boolean): string {
  return fromCapture
    ? `録った物を保存する空き容量が不足しています: 「${name}」(この録音・録画は残っていません。「使われていない添付を消す」で空きを作ってから、録り直してください)`
    : `添付を保存する空き容量が不足しています: 「${name}」(「使われていない添付を消す」で空きを作ってから、もう一度お試しください)`;
}

/**
 * 🔴 **bytes を資産として置く**(2026-08-18 に `attachOne` から取り出した ── #250 で
 * **スクショの貼付**が同じ道を通るため)。
 *
 * ⚠ **ノートを作らない**のが要である。`CREATE_ENTRY` の reducer は
 * `phase !== 'ready'` を**黙って捨てる**ので、**編集中に貼った画像**をノートにしようと
 * すると bytes だけ書かれて参照が消える。編集中の貼付は「資産を置いて、本文に参照を
 * 差す」── そこが body 走査の GC に拾われるので、迷子にならない。
 *
 * ⚠ 空きが足りないときは**投げる**(呼び側が user に見える形へ変える)。
 */
export async function storeAsset(
  deps: AttachDeps,
  item: AttachItem,
  known?: Set<string>,
  /**
   * 🔴 **録った物か**(#1087)。録音・画面録画は取り込めなかった時点で bytes が残らない
   *   ので、「もう一度お試しください」と言うと嘘になる。添付は選び直せるので今のまま。
   */
  fromCapture = false,
): Promise<StoredAsset> {
  // quota preflight ── 足りないときは黙って壊れる前に可視で止める
  if (deps.estimate) {
    const est = await deps.estimate();
    if (
      est.quota !== undefined &&
      est.usage !== undefined &&
      est.quota - est.usage < item.size * 1.2
    ) {
      // 🔑 次にすることも言う(#1087 の見直し 2026-10-13)── 同じ原因で断る `WRITE_QUOTA_REFUSAL` と同じ向き
      throw new Error(quotaShortMessage(item.name, fromCapture));
    }
  }

  const mime = resolveMime(item.name, item.type);
  // key = 中身のハッシュ。同一 bytes なら**必ず**同じ key に落ちる
  // ⚠ 帰結 2 点(review #5): sqlite assets.mime は**初回 file のまま**
  // (表示は entry frontmatter 側 mime を使うので正しい ── assets.mime を
  // 信じる消費者を作らない)。asset 削除は参照カウント前提になる
  // (PKC3 の GC は body 走査ベースなので元から正しい)
  // 🔑 ハッシュは**ワーカーで取る**(段㉓)。口が無い環境だけその場で回す
  //    ── 返る key は同じ関数(`assetKeyFromHash`)から出るので、
  //    「ワーカーは速さの話であって、正しさの話ではない」が保たれる
  const { key: assetKey, hash } = deps.hashBlob
    ? assetKeyFromHash(await deps.hashBlob(item.blob))
    : await identifyAsset(item.blob);
  const already = known?.has(assetKey) === true;
  if (!already) {
    await deps.putBlob(assetKey, item.blob);
    await deps.putMeta({ key: assetKey, mime, size: item.size, hash });
    known?.add(assetKey);
  } else if (deps.listMetaMimes !== undefined) {
    const metas = await deps.listMetaMimes().catch((): ReadonlyMap<string, string> => new Map());
    const had = metas.get(assetKey);
    // 登録行が無ければ書く(下と同じ)。在るときは**触らない**が、1 回目の種類が不明で今回は分かるなら直す(#1163 依頼 290)
    if (had === undefined || (isUnknownMime(had) && !isUnknownMime(mime))) {
      await deps.putMeta({ key: assetKey, mime, size: item.size, hash });
    }
  } else if (deps.listMetaKeys !== undefined) {
    /**
     * 🔴 **bytes は在るが登録行が無い**なら書く（#1087）。
     * ⚠ 登録行が在るときは触らない ── 初回の mime を保つ（上の「初回 file のまま」）。
     */
    const metaKeys = await deps.listMetaKeys().catch((): readonly string[] => []);
    if (!metaKeys.includes(assetKey)) {
      await deps.putMeta({ key: assetKey, mime, size: item.size, hash });
    }
  }

  return { assetKey, mime, hash, already };
}

/**
 * 🔴 **添付 1 件を取り込む。**(2026-08-16 に `attachFiles` から取り出した ── #205 で
 * Office の保存が同じ道を通るため。⚠ **`attachFiles` をそのまま呼ばせない**:
 * あちらは「編集中なら預かる」「gate が断る」「選択を奪う」の 3 つを user のクリック
 * 前提で持っており、**別窓から非同期に届く保存**に当てると bytes ごと失われる)
 *
 * ⚠ `known` は content addressing の重複判定。**渡さなければ毎回 put する** ──
 * IDB の `put` は同じ key なら上書きなので壊れないが、無駄に書く。
 */
export async function attachOne(
  dispatcher: Dispatcher,
  deps: AttachDeps,
  item: AttachItem,
  known?: Set<string>,
  /**
   * 🔴 **置き場と、画面を動かさないこと**(#275 段②-1b ── 編集した PDF を、元の添付と同じフォルダへ)。
   * ⚠ 省略 = これまでどおり(ルート。編集中だけ選択を動かさない)。
   * - `parentLid`: 入れ先のフォルダ。ルートなら `null`。⚠ 辺は**フォルダの中に置く構造の辺だけ**(つながりは張らない)
   * - `keepSelection`: `true` なら、読んでいるノートも選択も絞りも**動かさずに**作る(#683 の「切り出したら読んでいたノートが消えた」)
   */
  place?: { readonly parentLid: string | null; readonly keepSelection: boolean },
  /** 収録(録音・画面録画)の経路から来たか。空き不足の字が変わる(`quotaShortMessage`)。 */
  fromCapture = false,
): Promise<AttachedOne | null> {
  let stored: StoredAsset;
  try {
    stored = await storeAsset(deps, item, known, fromCapture);
  } catch (e) {
    // 🔴 英語の理由をそのまま出さない。どの file か分かる形で(#1087)
    dispatcher.dispatch({
      type: 'OP_FAILED',
      error: `添付の取り込みに失敗しました(「${markName(item.name)}」): ${errorText(e)}`,
    });
    return null;
  }
  const { assetKey, mime, hash, already } = stored;

  const lid = generateLid();
  dispatcher.dispatch({
    type: 'CREATE_ENTRY',
    archetype: 'attachment',
    lid,
    title: item.name,
    body: attachmentBody({ name: item.name, mime, size: item.size, assetKey, hash }),
    edit: false, // 添付は editor に入らない(PKC2 の silent attach と同じ)
    // 🔴 編集中は選択も編集も動かさずに作る(#1085)
    keepSelection: place?.keepSelection === true || dispatcher.getState().phase === 'editing',
    ...(place?.parentLid != null ? { parentLid: place.parentLid, relationId: generateLid() } : {}),
  });
  // 🔴 **作れたことを確かめてから「作れた」と言う。** `CREATE_ENTRY` の reducer は
  //    `phase !== 'ready'` を**黙って捨てる** ── 確かめないと、Office の保存を
  //    「取り込んだ」ことにして棚から消し、**文書が消える**
  if (!dispatcher.getState().entryMetas.has(lid)) return null;
  return { lid, assetKey, mime, hash, ...(already ? { duplicate: true } : {}) };
}

/**
 * 縮める候補か(形式と大きさだけで決まる。画素数は読まないと分からないので見ない)。
 * ⚠ `maybeShrink` の入口と、`newShrinkRun` の数え方が**同じ判定**を通る(2 か所に書かない)。
 */
function isShrinkCandidate(item: AttachItem): boolean {
  const mime = resolveMime(item.name, item.type);
  return shrinkPlan(mime, item.size, Number.MAX_SAFE_INTEGER, 1) !== null;
}

/**
 * 🔴 **まとめて入れる 1 回のあいだ持ち回る、縮めるかの記憶**(#1652 3)。
 *
 * - `total`: 縮める候補の写真の数(「5 枚中 2 枚目」の分母)
 * - `seen`: 何枚目まで来たか
 * - `remembered`: 窓で「残りも同じにする」を選んだとき、その答え(`null` = まだ決めていない)
 * ⚠ 呼び側が 1 回の取り込みごとに 1 つ作る(次の取り込みへ持ち越さない)。
 */
export interface ShrinkRun {
  readonly total: number;
  seen: number;
  remembered: boolean | null;
}

export function newShrinkRun(items: readonly AttachItem[]): ShrinkRun {
  return { total: items.filter(isShrinkCandidate).length, seen: 0, remembered: null };
}

/**
 * 🔴 **大きな画像なら、縮めるか聞く**(#412)。
 *
 * ⚠ **縮めてから、本当の数字で聞く** ── 見積もりを見せない
 *   (「約 1.4MB」と言って 3MB になったら、それは嘘である)。
 * ⚠ 断られたら縮めたほうを**その場で捨てる**(参照を持たないので、
 *   関数を抜けた時点で回収される ── 2026-07-27 の不可侵指示と同じ向き)。
 * 🔴 **口が 1 つでも無ければ、何もしない** ── 黙って縮める道を作らない。
 * 🔑 `run` を渡すと(#1652 3)窓にファイル名と「5 枚中 2 枚目」を出し、残りの写真が在るあいだは
 *   「残りも同じにする」を選べる。選んだ答えは**窓で user が言ったこと**だけを残りへ当てる
 *   (選ばなければ、これまでどおり 1 枚ずつ聞く)。
 *
 * @returns 取り込む item(縮めたなら差し替わっている)
 */
export async function maybeShrink(
  deps: AttachDeps,
  item: AttachItem,
  run?: ShrinkRun,
): Promise<AttachItem> {
  if (!deps.shrinkImage || !deps.askShrink) return item;
  const mime = resolveMime(item.name, item.type);
  // ⚠ 触る形式かどうかは**純関数が決める** ── ここで綴りを書き直さない
  if (!isShrinkCandidate(item)) return item;
  if (run !== undefined) run.seen += 1;
  // 🔑 「残りはそのまま」と答えた回は、縮める支度(ワーカー)も起こさない
  if (run?.remembered === false) return item;
  let out;
  try {
    out = await deps.shrinkImage(item.blob, mime);
  } catch {
    // ⚠ 縮めるのに失敗しても取込は続ける(元のまま入る)
    return item;
  }
  if (out.shrunk === null) return item;
  const take = { ...item, size: out.shrunk.blob.size, blob: out.shrunk.blob };
  if (run?.remembered === true) return take;
  const more = run !== undefined && run.seen < run.total;
  const raw = await deps.askShrink(
    shrinkQuestion(
      { width: out.width, height: out.height, bytes: item.size },
      { width: out.shrunk.width, height: out.shrunk.height, bytes: out.shrunk.blob.size },
      run === undefined ? undefined : { name: item.name, index: run.seen, total: run.total },
    ),
    more ? { rememberLabel: SHRINK_REMEMBER_LABEL } : undefined,
  );
  const ok = typeof raw === 'boolean' ? raw : raw.ok;
  if (more && typeof raw !== 'boolean' && raw.remember) run!.remembered = ok;
  if (!ok) return item;
  return take;
}

/** 1 枚目にこれだけかかったら、進み具合を出す(#1652 4)。 */
export const SLOW_FIRST_MS = 1000;

/** 取込本体。file ごとに独立に成否を扱う(1 個の失敗が batch を殺さない)。 */
/** 選択を動かさずにルートへ作る(`attachFiles` が、開いているノートへ入れる回に使う)。 */
const STAY_PLACE = { parentLid: null, keepSelection: true } as const;

export async function attachFiles(
  dispatcher: Dispatcher,
  deps: AttachDeps,
  files: readonly File[],
  /**
   * 文頭に付ける事情(「編集欄が閉じたため、打っていた所へは差せませんでした。」)。
   *
   * 🔴 **呼び側が別の 1 行で言ってはいけない**(#666 の着地前レビュー 1)。
   * ⚠ `OP_FAILED` に載せると **`CREATE_ENTRY` の reducer が `error: null` を書く**
   *   ので、**添付を作った瞬間に消える** ── user は一度も読めない。
   *   `capture.ts` の同じ注記が既にこれを戒めていた(そこを踏み直した)。
   * 🔑 だから事情は**取込の知らせと同じ 1 行**に載せる ── 録音の
   *   「共有が終わったので画面録画を止めました。」と同じ seam である。
   */
  why = '',
  /**
   * 🔴 **落とした所**(#684 段④)── 読む面の本文へ落としたときだけ渡る。
   * ⚠ 省略 = これまでどおり**本文のいちばん下**(添付ボタン / 貼付 / 窓の地へ落とした回)。
   * ⚠ 落とした本文が**入れ先のノートと違う**なら位置は使わない(`placeFor` が見る)──
   *   別のノートの行番号を信じる形にしない。⚠ ㋑ の後は、入れられる種類へ落とせば
   *   入れ先もその本文になるので、ここが食い違うのは**入れられない種類**へ落ちた回だけ。
   */
  at?: DroppedAt,
  /**
   * 🔴 **入れ先を名指しする**(#826)。⚠ 省略 = これまでどおり**いま選んでいるノート**。
   *
   * ⚠ 名指しが要るのは、**選ぶ間ずっと画面を止めていない**口(書庫の別の窓)が
   *   できたからである ── 選んでいる間に user が主の窓で別のノートへ移ると、
   *   `selectedLid` は**押したときと違うノート**を指す。
   * ⚠ `at`(落とした所)とは**別の話**である ── あちらは「どの本文のどこへ」、
   *   こちらは「そもそもどのノートへ」。⚠ 両方渡した回は、これまでどおり
   *   `at` の側が勝つ(落とした先の本文が正しい入れ先である)。
   */
  intoLid?: string | null,
): Promise<void> {
  if (files.length === 0) return;

  /**
   * 🔴 **入れ先は「押した時点で開いているノート」を先に控える**(user 裁定
   * 2026-09-02、#666「読んでいたノートの本文に入る」)。
   *
   * ⚠ **輪の外で採る理由を、実測に合わせて書き直した**(#666 の着地前レビュー 2)──
   *   1 稿目は「中で採ると 20 枚落として 19 枚が迷子になる」と書いたが、**それは
   *   起きない**。`putAssetIntoNote` が `SELECT_ENTRY` で選択を**同期に返す**ので、
   *   ノートを開いていれば次の周回でも同じノートが読める(変異試験で 5 枚落として
   *   知らせの列まで完全に一致した ── CLAUDE.md §1「外して壊れるのを見る」)。
   * 🔑 **本当に変わるのは「何も開いていないとき」だけ**である ── 中で採ると
   *   2 枚目以降は**1 枚目の添付**を入れ先だと読み、断り文が
   *   「ノートを開いていないので」から「追記できない種類なので」へ**化ける**
   *   (user は開いてもいないノートの種類を理由に断られる)。
   *   `attach-intake.test.ts` の「開いていないまま 3 枚」がそこを pin する。
   * 🔑 選択を返す / 本文へ入れる / 書けないなら預かるは `asset-into-note.ts`
   *   **1 か所** ── 録音・画面録画と同じ口である(CLAUDE.md §7)。
   */
  const opened = noteToPutInto(dispatcher, intoLid);
  /**
   * 🔴 **落とした本文のノートへ入れる**(#684 ㋑、user 裁定待ちの推薦を実装)。
   *
   * ⚠ 直す前は入れ先が **`selectedLid` 固定**だったので、**横に留めた枠**へ落としても
   *   そこには 1 バイトも入らず、主の枠のノートのいちばん下へ落ちていた ──
   *   塊(段③)も一覧の行(段②)も**落とした枠のノート**へ書くので、file だけ違った。
   * 🔑 **選択は動かさない** ── 入れ先だけを付け替え、画面は主の枠のまま返す
   *   (`selectBack`)。⚠ 開き直すと「補助的な物が主の作業領域を奪う」(#300)になる。
   * ⚠ 入れられない種類なら**付け替えない**(これまでどおり開いているノートへ ──
   *   落とす側が線を出さないので、普通はここへ来ない)。
   */
  const dropped = at === undefined ? undefined : dispatcher.getState().entryMetas.get(at.lid);
  const elsewhere =
    at !== undefined && dropped !== undefined && at.lid !== opened.lid && isAppendable(dropped.archetype);
  const into = elsewhere ? { lid: at!.lid, archetype: dropped!.archetype } : opened;
  /**
   * 🔴 **開いているノートへ入れる回は、添付を作るときに選択を動かさない**(v4.1 仕上げ。PR #2108 の気づき)。
   *
   * ⚠ 直す前は `CREATE_ENTRY` が選択を**作った添付へ一瞬移し**、`putAssetIntoNote` が `SELECT_ENTRY` で戻していた ──
   *   最後に開いているノートは同じだが、中央の描画は「別のノート → 元のノート」と 2 回入れ替わり、本文の差分描画の土台
   *   (`bodyView`)が空に戻って**全部の塊を作り直していた**。`id=` の無い ```html のウィジェットは状態を持ち越さないので、
   *   ウィジェットの確認バーの「このノートへ添付」・左の列の「添付」・貼り付けのたびに、**打っていた中身が消えた**。
   * 🔑 着地点は同じ(選択は開いていたノートのまま)なので、途中を飛ばすだけ。本文はリンクの塊だけが差分で入る。
   * ⚠ 横の枠へ落とした回(`elsewhere`。戻し先は主の枠)と、何も開いていない回(戻し先は「無い」)は今までどおり。
   */
  const stayOnOpened = !elsewhere && opened.lid !== null && opened.lid === dispatcher.getState().selectedLid;
  /**
   * 🔴 **横に枠を留めているときは、中央へ入った回も名前を言う**(#809-2、2026-09-09。
   * user 推薦 A)。
   *
   * ⚠ 直す前、中央のノートへ入った回の字は「「猫.png」を落とした所に入れました」で、
   *   **どのノートかを 1 文字も言わなかった** ── 枠を 2〜3 枚並べていると、
   *   user は**どの本文に入ったのか字から読めない**(画面には本文が 3 つ出ている)。
   * 🔑 だから**枠を 1 枚でも留めているときだけ**名前を足す ──
   *   ⚠ 枠を使わない user には 1 語も増やさない(本文が 1 つしか無いなら
   *   「どれに入ったか」は自明で、要らない字である)。
   */
  const manyBodies = dispatcher.getState().splitLids.length > 0;
  const namedTitle = elsewhere
    ? dropped!.title
    : manyBodies
      ? dispatcher.getState().entryMetas.get(opened.lid ?? '')?.title
      : undefined;
  const queue = createWritableQueue(dispatcher);
  /**
   * 🔴 **落とした所は、この 1 回のあいだ持ち回る**(#684 段④)── 1 枚入るたびに
   *   「その行の下」へ進むので、まとめて落とした写真が**落とした順**に並ぶ。
   * ⚠ 輪の中で作り直すと、2 枚目以降が 1 枚目の**上**へ入って順番が逆になる。
   */
  const place = at === undefined ? undefined : dropCursor(at);
  /**
   * 🔴 **この 1 回の取り込みの印**(#668 C)── 同じ印で入れた行は「元に戻す」1 回で
   *   まとめて消える(3 枚落としたら 3 行が 1 手)。⚠ 直す前は最後の 1 枚しか戻らなかった。
   */
  const batch = generateLid();
  // 🔑 `open` は「開く」の身元(#668 A)── state へ運ぶのはここ 1 か所
  const notify = (text: string, open?: string): void =>
    dispatcher.dispatch({ type: 'OP_NOTICE', message: text, ...(open === undefined ? {} : { open }) });

  /**
   * 🔴 **まとめて入れた回は、件数で締める**(#668 E)──「3 件を本文に入れました(c.png ほか)」。
   *
   * ⚠ 知らせの行は 1 本なので、3 枚落とすと user が最後に読むのは **3 枚目の 1 行**だけ
   *   である ── 1・2 枚目が入ったかは、本文を見に行かないと分からない。
   * 🔑 `put` は**本文へ入った物**(`onPut`)、`expected` は**添付になった物**。入れ先
   *   (`into`)は回の全件で同じなので、入るなら全件・入らないなら 0 件 ── 両者が揃うのは
   *   **全部入ったとき**だけで、入れられない種類の回は締めない(件数が嘘にならない)。
   *   ⚠ 「入れる予定か」を `putAssetIntoNote` に返させて数え分ける形は、差を作れない
   *   冗長だった(変異試験 S2 が SURVIVED で教えた)── 無条件に数える。
   * ⚠ 締めるのは**全部入ってから** ── 2 枚目以降は錠が解けるまで預かられるので、
   *   輪を抜けた時点ではまだ入っていない(`intakeDone` と `put === expected` の両方を見る)。
   * ⚠ 1 件だけの回は締めない(F の「本文のいちばん下に入れました」がそのまま残る)。
   */
  const tally = { expected: 0, put: 0, last: '', dup: 0 };
  let intakeDone = false;
  const summarize = (): void => {
    if (!intakeDone || tally.expected < 2 || tally.put !== tally.expected) return;
    /**
     * 🔴 **締めの 1 行も、行き先を落とさない**(#684 ㋑、着地前の動線レビュー)。
     *
     * ⚠ 締めは**知らせを上書きする**ので、1 枚ごとの行が言っていた「行き先の名前」と
     *   「開く」が、まとめて落とした回だけ**消えていた**(`OP_NOTICE` は
     *   `noticeOpen: action.open ?? null` ── 添えなければ前の道も畳まれる)。
     * 🔑 つまり **2 枚以上落とした user だけ、戻す道が無くなる**という、
     *   いちばん気づけない形の欠け方だった(CLAUDE.md §7「同じ値を複数の描画経路へ」)。
     */
    /**
     * ⚠ **締めの 1 行も、1 枚ごとの行と同じ物差しで名前を出す**(#809-2)──
     *   片方だけ名前を落とすと、まとめて落とした user だけ行き先が読めなくなる。
     */
    // 🔴 同じファイルがあった回は、締めの 1 行にも言う(#1163 依頼 213 ── 1 枚ごとの行を上書きするので、ここでも言わないと消える)
    const lead = `${tally.dup > 0 ? duplicateAttachSummary(tally.dup) : ''}${why}`;
    // 🔴 入れた先の本文の書込が保存側に断られたら、締めの 1 行も札から取り下げる(#2319)
    const intoLid = into.lid;
    const sayUnlessRefused = (text: string, open?: string): void =>
      noticeUnlessRefused(dispatcher, intoLid === null ? [] : [intoLid], text, () => notify(text, open));
    if (elsewhere) {
      sayUnlessRefused(`${lead}${tally.put} 件を『${dropped!.title}』の本文に入れました(「${tally.last}」ほか)`, at!.lid);
      return;
    }
    sayUnlessRefused(
      namedTitle === undefined
        ? `${lead}${tally.put} 件を本文に入れました(「${tally.last}」ほか)`
        : `${lead}${tally.put} 件を『${namedTitle}』の本文に入れました(「${tally.last}」ほか)`,
    );
  };

  /**
   * 取込の本体。⚠ **bytes を置くのもここから**(編集中は 1 バイトも書かない ──
   *   `CREATE_ENTRY` が黙殺されて参照されない asset が残留する、を作らない。P4a review #1)。
   */
  const run = async (): Promise<void> => {
    // content addressing なので**台帳を引かない**。同じ bytes は同じ key に落ちる
    // ので、既に持っているかは key の存在だけで決まる(batch 内の重複も自動で潰れる)
    const known = new Set(await deps.listStoredBlobKeys().catch(() => []));

    /**
     * 🔴 **入れ先が別のタブ・窓で編集中なら、この回は 1 枚も本文に入れない**(#1087)。
     * ⚠ 確かめるのは回に 1 度 ── 添付は作る(残す)が、落とした所へも末尾へも書かず、知らせは最後に 1 行。
     * ⚠ 問い合わせが落ちた回は断らない(`unreachable` と同じ ── 新しい断りを足さない)。
     */
    const heldElsewhere =
      deps.lock !== undefined && into.lid !== null && isAppendable(into.archetype)
        ? await editedElsewhereReason(dispatcher, deps.lock, into.lid).then(
            (r) => r !== null,
            () => false,
          )
        : false;
    let heldCount = 0;
    let heldLast = '';

    /**
     * 🔴 **入れている間の進み具合**(#1652 4。Gemini 裁定 B)。
     *
     * ⚠ 速いときは出さない ── **1 枚目に 1 秒かかったときだけ**出す(`…` で終わる字は
     *   画面下の進行中の欄へ出る。取り込むほうの「取り込み中…」と同じ欄)。
     * ⚠ 1 枚目の途中で 1 秒たったら、その場で出す(1 枚だけの大きなファイルも対象)。
     * 🔑 縮めるかの窓が開いている間は数えない(user が考えている時間は「遅い」ではない)。
     */
    const total = files.length;
    let showProgress = false;
    let slowTimer: ReturnType<typeof setTimeout> | null = null;
    const stopSlowTimer = (): void => {
      if (slowTimer !== null) clearTimeout(slowTimer);
      slowTimer = null;
    };
    const progress = (name: string, n: number): void =>
      notify(`『${name}』を入れています…(${n}/${total})`);
    // ⚠ 最後の 1 枚が終わったら進行中の字を空にする(結果の知らせの前に。結果が「開く」を持つので後ろでは消さない)
    const endProgress = (n: number): void => {
      stopSlowTimer();
      if (showProgress && n === total) notify('');
    };
    const shrinkRun = newShrinkRun(
      files.map((f) => ({ name: f.name, type: f.type, size: f.size, blob: f })),
    );
    const askingDeps: AttachDeps =
      deps.askShrink === undefined
        ? deps
        : {
            ...deps,
            askShrink: async (q, o) => {
              stopSlowTimer();
              return deps.askShrink!(q, o);
            },
          };

    let n = 0;
    for (const file of files) {
      n += 1;
      const at = n;
      if (showProgress) progress(file.name, at);
      else if (at === 1) {
        slowTimer = setTimeout(() => {
          slowTimer = null;
          showProgress = true;
          progress(file.name, 1);
        }, SLOW_FIRST_MS);
      }
      try {
        const item = await maybeShrink(
          askingDeps,
          { name: file.name, type: file.type, size: file.size, blob: file },
          shrinkRun,
        );
        const attached = await attachOne(dispatcher, deps, item, known, stayOnOpened ? STAY_PLACE : undefined);
        endProgress(at);
        // ⚠ `null` は `attachOne` が既に理由を出している(二重に言わない)
        if (attached === null) continue;
        if (attached.duplicate === true) tally.dup += 1;
        putAssetIntoNote({
          dispatcher,
          queue,
          notify,
          into,
          attachedLid: attached.lid,
          assetKey: attached.assetKey,
          name: item.name,
          // 🔑 **拡張子から解いた mime を渡す**(`file.type` ではない)── OS が
          //    MIME を付けない経路(共有 / D&D / Office の窓)でも、`猫.png` が
          //    ちゃんと**絵として**入る(`attach-intake.test.ts` が pin)
          mime: attached.mime,
          // 🔴 同じファイルがすでに在ったら、その 1 文を文頭に足す(#1163 依頼 213。作業は止めない)
          why: attached.duplicate === true ? `${DUPLICATE_ATTACH_NOTE}${why}` : why,
          batch,
          ...(place === undefined ? {} : { place }),
          ...(elsewhere ? { selectBack: opened.lid } : {}),
          ...(heldElsewhere ? { skipBody: true } : {}),
          ...(namedTitle === undefined ? {} : { intoTitle: namedTitle }),
          onPut: (n) => {
            tally.put += 1;
            tally.last = n;
            summarize();
          },
        });
        // ⚠ 1 枚目は `onPut` が**この行より先に**同期で走ることがある ── だから
        //    `summarize` は `intakeDone` も見る(数え終わる前に締めない)
        if (heldElsewhere) {
          heldCount += 1;
          heldLast = attached.lid;
        } else {
          tally.expected += 1;
        }
      } catch (e) {
        endProgress(at);
        dispatcher.dispatch({
          type: 'OP_FAILED',
          error: `添付の取り込みに失敗しました(「${file.name}」): ${errorText(e)}`,
        });
      }
    }
    stopSlowTimer();
    intakeDone = true;
    summarize();
    if (heldCount > 0) notify(attachedNotInBodyElsewhereText(why, heldCount), heldLast);
  };

  const phase = dispatcher.getState().phase;
  // 🔴 落とした先が横に留めた別のノート(elsewhere)なら、編集中でも待たずに入る(#1085)
  if (phase === 'ready' || (phase === 'editing' && elsewhere)) {
    // ⚠ **待ってから返す** ── 呼び側(`withAssetGate`)は取込と整理を排他している
    await run();
    return;
  }
  /**
   * 🔴 **編集中は断らず、預かる**(#668 B。PR #667 の着地前レビュー)。
   *
   * ⚠ 直す前は「編集を保存するか、編集をやめてから添付してください」と断っていた ── user は
   *   ファイルの選択をやり直すことになる(選び直す間に、何を添えようとしたかを
   *   忘れる)。録音・画面録画は**編集中に終わっても預かる**(`capture.ts`)のに、
   *   同じ帯の隣の「添付」だけが断る、という釣り合いの崩れでもあった。
   * 🔑 預かりの仕掛けは `writable-queue.ts` の **1 本**(録音と同じ口)──
   *   編集が終わって書けるようになった瞬間に `run` が走る。
   * ⚠ **`await` しない** ── 編集が終わるまで解けない約束を返すと、`withAssetGate`
   *   の鎖が編集の間ずっと詰まり、整理(未参照 GC)まで待たされる。
   * ⚠ 入れ先(`into`)は**押した時点**で控えてある ── 落とした本文のノート
   *   (どこにも落としていなければ、編集していたノート)に入る。
   * ⚠ `editing` 以外の `ready` でない相(起動前 / 致命エラー)は、これまでどおり断る。
   *   ⚠ ここは手で「編集を保存するか、編集をやめてから」と書かず `phaseBlockReason` から採る
   *   (C11b / #1045)── 直す前は `error` の相でも「編集を保存するか、編集をやめてから」と言っていた
   *   (`editing` 以外を弾く条件そのものが、まさにこの嘘を自覚して書かれていた)。
   */
  if (phase !== 'editing') {
    dispatcher.dispatch({
      type: 'OP_FAILED',
      error: `${phaseBlockReason(phase)}添付してください`,
    });
    return;
  }
  /**
   * 🔴 **預かった回は、編集していたノートのぶんだけ落とした所を捨てる**(#684 段④ / ㋑)。
   *
   * ⚠ 編集していたノートは、取り込みごと編集の後まで待つあいだに**本文が別物**になる
   *   ので、落とした時の行番号は別の所を指す ── だからいちばん下へ入れる。
   * 🔑 ⚠ **横に留めた枠(`elsewhere`)は別である**(着地前レビュー 重大 ②)──
   *   そちらは編集していないので本文は動かない。捨てると「線を出した所に入らない」
   *   という守れない約束になるので、**位置を残す**。
   * ⚠ ここで判断しないと `putAssetIntoNote` の門は素通りする ── あちらが見るのは
   *   **入れる時**の状態で、その時はもう編集が終わっている(だから走っている)。
   */
  if (place !== undefined && !elsewhere) place.at = null;
  // 🔴 門の中で走らせる(#724 ⑤)── `queue` が走らせる時点では呼び側の鎖は解けている
  queue.push(() => deps.gate(run), into.lid ?? undefined);
  const what = files.length === 1 ? `「${files[0]!.name}」` : `${files.length} 件`;
  /**
   * 🔴 **線を出した所に入らない回は、その場でそう言う**(#684 ㋑、着地前の
   *   動線レビュー 欠陥 1)。
   *
   * ⚠ 編集していたノートへの回は落とした所を捨てる(すぐ上)ので、入るのは
   *   **いちばん下**である ── 黙っていると「ここに入る」と見せておいて別の所へ入れた
   *   ことになる。
   * 🔴 **横に留めた枠(`elsewhere`)は落とした所を残す**(すぐ上)ので、そちらは
   *   「**落とした所**に入れます」と言う(#1081 の動線レビュー)。⚠ 直す前はここも
   *   「いちばん下」と言っていた ── 実際には落とした所へ入るので、**字と起きることが
   *   食い違っていた**。落とした所が無い回(線を出さずに落とした)だけ「いちばん下」。
   * 🔑 だから**どのノートの、どこへ入るか**を預かった時点で言い切る。
   */
  notify(
    elsewhere
      ? `${why}${what}は、編集中なのでまだ入れていません。編集を終えると『${dropped!.title}』の本文の${place === undefined ? 'いちばん下' : 'ドロップした所'}に入れます`
      : namedTitle === undefined
        ? `${why}${what}は、編集中なのでまだ入れていません。編集を終えると本文に入れます`
        : `${why}${what}は、編集中なのでまだ入れていません。編集を終えると『${namedTitle}』の本文のいちばん下に入れます`,
  );
}
