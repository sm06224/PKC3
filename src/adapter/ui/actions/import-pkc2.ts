/**
 * P6b: PKC2 ファイルの取込(実行部)。
 *
 * 流れ: 判別 → HTML から container 抽出 → 変換 core(純関数)→ bytes を Blob へ →
 * bulk 書込 → 再 boot。**判別できない / 壊れている入力は可視で断る**
 * (「読めたつもりで 0 件」を作らない ── それが最悪の結果)。
 *
 * ⚠ base64 の復号は**ここで 1 件ずつ**行い、その場で Blob にして捨てる。
 * 復号済み文字列を配列に溜めない(PKC2 の +293MB 常駐と同型の穴を作らない)。
 * 復号**前**の base64 も、使い終わったら参照を切って GC に返す(review M-9 ──
 * 「溜めない」だけでは不十分で、実測で asset 実体の 3.2 倍が常駐していた)。
 */
import { errorText, isQuotaFailure } from '@features/error-text';
import { failImport } from './import-failure';
import type { JobControl } from './job-control';
import { isOperationCancelled, type CancelToken } from '@features/job-cancel';
import type { Dispatcher } from '@adapter/state/dispatcher';
import { hasUnsavedTyping, phaseBlockReason, SECTION_DRAFT_NOTE } from '@adapter/state/app-state';
import {
  duplicateNote,
  findDuplicates,
  narrowByLength,
} from '@features/import/duplicate-scan';
import type { EntryUpsert } from '@adapter/platform/storage/schema';
import type { EncodedChainInput, TrashNoteInput } from '@adapter/platform/storage/protocol';
import { sniffMagic, detectPkc2Format } from '@features/import/detect-format';
import { parsePkc2Html } from '@features/import/pkc2-html';
import { decodeAsset } from '@adapter/platform/asset/asset-codec';
import { readPkc2Package, peekZipFormat } from '@features/import/pkc2-package';
import { DIFF_FORMAT } from '@features/sync/diff-file';
import { ASSET_PACK_FORMAT } from '@features/sync/asset-pack';
import { isTemplateZip, importTemplateZip } from './import-template';
import { isMarkdownZip, importMarkdownZip } from './import-markdown-zip';
import { MD_FORMAT } from '@features/export/pkc3-markdown-zip';
import {
  archivePreviewOf,
  peekArchivePreview,
  type ArchivePreview,
} from '@features/import/archive-preview';
import { readTextBundle, readTextlogBundle } from '@features/import/pkc2-bundle';
import { readContainerBundle, isBatchFormat } from '@features/import/pkc2-container-bundle';
import {
  readFolderExportBundle,
  FOLDER_EXPORT_FORMAT,
} from '@features/import/pkc2-folder-export';
import { readEntryBundle, ENTRY_BUNDLE_FORMAT } from '@features/import/pkc2-entry-bundle';
import {
  readArchive,
  restoreArchive,
  ARCHIVE_FORMAT,
  type Pkc3Archive,
} from '@features/export/pkc3-archive';
import {
  assetSourceSize,
  readAssetSource,
  type AssetSource,
  type ReadableAssetSource,
} from '@features/import/zip-reader';
import {
  convertPkc2Container,
  remapAssetKeys,
  type RevisionChain,
} from '@features/import/pkc2-convert';
import {
  changedPairs,
  isEmptyRemap,
  remapImportedBody,
  type ImportRemap,
} from '@features/import/body-remap';
import {
  assetKeyFromHash,
  generateAssetKey,
  HASH_MAX_BYTES,
} from '@adapter/platform/storage/asset-key';
import { extractMeta } from '@features/flavor';
import { PORTABLE_SNIFF_BYTES } from '@features/import/portable-html';
import { portableHtmlToArchive, type ReadImageArchive } from './import-portable';
import { createProgressThrottle } from './progress-throttle';
import { NOT_PKC_ZIP_REFUSAL, isImportRefusal, unreadableZipMessage } from '@features/import/refusal-text';
import { TOO_LARGE_TO_READ_REFUSAL, isTooLargeToRead } from '@features/import/too-large';
import { EMPTY_KIND_TALLY, kindPhrase, tallyKinds, type KindTally } from '@features/entry-kind-count';

export interface ImportDeps {
  /**
   * 衝突判定に使う lid 集合。**生存 entry だけでは足りない** ── ゴミ箱の lid
   * (entries に居ないが revisions を持つ)と衝突すると、その item がゴミ箱から
   * 消え、取り込んだ entry が他人の履歴を背負う(review H-1)。
   */
  existingLids(): Promise<ReadonlySet<string>>;
  /**
   * 🔴 **既に在るノートの頭**(#399 ②)。⚠ **省略可** ── 無い配線では
   *   重なりを数えないだけで、取込そのものは今までどおり動く。
   * 🔑 本文は入れない ── 全件読むのは高いので、**文字数で先に絞る**
   *   (`features/import/duplicate-scan.ts`)。
   */
  existingHeads?(): readonly { lid: string; bodyChars: number | null }[];
  /** 🔴 絞った lid の本文だけ読む(#399 ②)。⚠ **省略可**。 */
  readBodies?(lids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * 既存 relation id 集合(upsert が後勝ちで潰すため、衝突は再採番する)。
   * ⚠ ゴミ箱のノートの辺も含める(DB に問う ── #1087)ので Promise を返してよい。
   */
  existingRelationIds(): ReadonlySet<string> | Promise<ReadonlySet<string>>;
  /** 既存 entryOrder の最大値。 */
  orderBase(): number;
  genLid(): string;
  genAssetKey(): string;
  genRelationId(): string;
  bulkUpsertEntries(entries: EntryUpsert[]): Promise<void>;
  bulkUpsertRelations(
    relations: Array<{ id: string; fromLid: string; toLid: string; kind: string }>,
  ): Promise<void>;
  /** 履歴を鎖として積む(全文では積まない ── P5c の符号化に合流させる)。 */
  importRevisionChains(chains: RevisionChain[]): Promise<{
    added: number;
    skippedNoChange: number;
    droppedOverLimit: number;
    skippedEntries: string[];
  }>;
  /**
   * アーカイブの**保存形の鎖**を復元する(P6e)。
   * ⚠ decode は worker の中 ── ここで逆向きパッチを解くと codec が二重になる。
   */
  restoreRevisionChains(chains: EncodedChainInput[]): Promise<{
    added: number;
    skippedNoChange: number;
    droppedOverLimit: number;
    skippedEntries: string[];
    brokenChains: string[];
  }>;
  /**
   * 🔴 **バックアップの中のゴミ箱のノートを、ゴミ箱の中へ戻す**(台帳 #1852 束 F2 / 依頼 105-2・297 A)。⚠ **省略可** ──
   * 無い配線は戻さない(「戻せませんでした」と言う)。ゴミ箱から「戻す」で使える状態で入る。
   */
  restoreTrashNotes?(notes: TrashNoteInput[]): Promise<{
    added: number;
    skippedEntries: string[];
    brokenChains: string[];
  }>;
  /**
   * 🔴 **途中でやめる**(台帳 #1852 束 F2 / 依頼 253)。⚠ **省略可** ── 無い配線は「やめる」ボタンを出さない(従来どおり最後まで走る)。
   * 区切り(添付 1 件ごと・書き込みの段ごと)で印を見て、立っていればそこまでに入れた分を元に戻して抜ける。
   */
  job?: JobControl;
  /**
   * 🔴 **直前の取り込みを取り消す**(`import-undo.ts` の `undo()`)── やめたときに、ここまでに入れたノートをゴミ箱へ移す(依頼 253)。
   * ⚠ 省略可 ── 無い配線は `DELETE_ENTRIES` を直に撃つ(同じ「ゴミ箱へ入れる」)。
   */
  undoImport?(): void;
  /**
   * 🔴 **バックアップのタグの色を戻す**(#1457)。⚠ **省略可** ── 無い配線では色を戻さない。
   * ⚠ いま付けている色は動かさず、付いていないタグの分だけ足す(`kept` = 見送った数)。
   */
  /**
   * 🔴 **バックアップのピン留めを戻す**(#1377)。⚠ **省略可**。いま留めている物は動かさず、足りない分だけ足す
   * (満杯なら断った数を返す)。戻すのは取り込んだノートに在るものだけ(呼び側が絞ってある)。
   * @returns 足した数 / 上限で見送った数
   */
  /** ⚠ `alsoLids` = 今回ゴミ箱へ戻したノートの lid(一覧には出ないが、色は戻す)。 */
  importNoteLabels?(
    entries: ReadonlyArray<{ lid: string; color: number }>,
    alsoLids?: ReadonlySet<string>,
  ): Promise<{ added: number; addedEntries?: ReadonlyArray<{ lid: string; color: number }> }>;
  importNotePins?(
    lids: readonly string[],
  ): Promise<{
    added: number;
    overLimit: number;
    /** 🔴 足したピンの lid(取り消しが外す対象)。省略可。 */
    addedLids?: readonly string[];
  }>;
  importTagColors?(
    incoming: readonly import('@features/tag-color').TagColorEntry[],
  ): Promise<{
    added: number;
    kept: number;
    overLimit: number;
    /** 🔴 足した色そのもの(依頼 119-5)。取り消しが「この取り込みで足した色だけ」を外すために憶える。省略可。 */
    addedColors?: readonly import('@features/tag-color').TagColorEntry[];
  }>;
  /**
   * 既に **bytes を持っている** key の集合。
   * ⚠ **meta 行で代用しない**(review H-1)── bytes は IDB、meta は sqlite と
   * 別ストアで、GC は `deleteBlob` → `deleteMeta` の順に消して途中失敗を
   * 「次回 purge が回収する」設計にしている。つまり「bytes なし / meta あり」は
   * **到達しうる状態**であり、そこで put を省くと参照だけが書かれる。
   */
  listStoredBlobKeys(): Promise<ReadonlySet<string>>;
  putBlob(assetKey: string, blob: Blob): Promise<void>;
  putAssetMeta(meta: {
    key: string;
    mime: string;
    size: number;
    hash: string | null;
  }): Promise<void>;
  /**
   * 添付 1 件の**展開とハッシュ**(P8 段⑮)。
   *
   * 🔴 実測でここが取込の支配項だった(添付 20 件 × 200KB で **406ms** ──
   * 内訳は gzip 展開 103ms / SHA-256 33ms / IDB 46ms / base64 4ms)。
   * `main.ts` はワーカーを渡す(不可侵指示「重い処理はワーカーへ」)。
   * ⚠ 渡した `bytes` は **transfer で切り離される**ので、呼び側は後で使わない。
   * ⚠ 省略するとその場で同じ関数を回す ── ワーカーは速さの話であって
   * 正しさの話ではない(test / 非対応環境で経路が分かれない)。
   */
  processAsset?(
    view: Uint8Array<ArrayBuffer>,
    gzipped: boolean,
  ): Promise<{ bytes: ArrayBuffer; hash: string | null }>;
  /** 取込後の再読込(boot と同じ経路で state を作り直す)。 */
  reload(): Promise<void>;
  /** 進捗・完了の可視化(件数が多いと無反応に見えるため)。 */
  notify?(message: string): void;
  /**
   * **注意の全件**を渡す(review H-2)。`notify` は 1 行の status footer なので
   * `notes[0]` しか user に届かない ── 段④ は warning 件数が内側 bundle 数に
   * 比例するので、全件を出せる面が要る。
   */
  report?(notes: readonly string[]): void;
  /** 🔴 失敗の理由を「取り込み時の注意」の面へ(`import-failure.ts`)。 */
  reportFailure?(message: string, undoable?: boolean): void;
  /**
   * 🔴 **取り込んだノートを画面に出す**(2026-08-05、user 報告
   * 「開いたら何も起きずに終わる」)。md 経路(`import-markdown.ts`)が使う。
   * ⚠ PKC2 の container 取込では**呼ばない** ── 何十件も入るので、
   *    どれを開くのが正しいか決められない。1 ファイル = 1 entry の md と、
   *    **ノートが 1 件だけの PKC3 のバックアップ**(#1643)。
   */
  focus?(lid: string): void;
  /**
   * 取り込んだ lid を **files と同じ順**で返す(2026-08-05)。
   * ⚠ `focus` と同じ理由で **md 経路だけ**が呼ぶ ── PKC2 の container 取込は
   *    ファイルと entry が 1:1 でないので、順で結べない。
   */
  imported?(
    lids: readonly string[],
    opts?: {
      readonly tagColors?: boolean;
      /** 🔴 この取り込みで足した色(依頼 119-5)。取り消しはこれだけを外す(前から在った色は触らない)。 */
      readonly addedColors?: readonly import('@features/tag-color').TagColorEntry[];
      /** 🔴 この取り込みで足したピン留め(#1377)。取り消しはこれだけを外す。 */
      readonly addedPins?: readonly string[];
      /** 🔴 この取り込みで足した色ラベル(#1982 段 4)。取り消しはこれだけを外す。 */
      readonly addedLabels?: ReadonlyArray<{ lid: string; color: number }>;
    },
  ): void;
  /**
   * ハッシュを取る上限(既定 `HASH_MAX_BYTES` = 64MB)。
   *
   * ⚠ **test の観測点として在る**(review M-1)。この閾値は WebCrypto に
   * streaming digest が無いことに由来する実運用上の分岐だが、64MB の fixture は
   * test で作れないため、下げられないと**分岐ごと消しても誰も気づかない**
   * (実際に mutation が生存していた)。
   */
  hashMaxBytes?: number;
  /**
   * 🔴 **PKC3 のバックアップ(`.pkc3-full.zip` / `-notes` / `-part` / 旧
   * `.pkc3.zip`)を取り込む前に、中身を言って確認する**(#1017 段④b 追補)。
   *
   * ⚠ **省略可** ── 渡さなければ確認せずに素通しする(既存の呼び側 / test を壊さない)。
   * ⚠ **判定は manifest.format だけ**(`peekArchivePreview` 内)。file 名の末尾は
   * 見ない ── 旧 `.pkc3.zip` でも同じ表が出る(`archive-kind.ts` と同じ規律)。
   * @returns `false` なら**取込を始めずに終える**(OP_FAILED は出さない ──
   *   やめるのは失敗ではない)
   */
  confirmArchiveImport?(preview: ArchivePreview, fileName?: string): Promise<boolean>;
  /**
   * 🔴 **PKC3 入り HTML(`.pkc3.html`)の中身を読む口**(#1416)。⚠ **省略可** ── 渡さない配線では
   * PKC3 入り HTML を断る(理由を言う)。渡すと、バックアップ(`.pkc3-full.zip`)の形に直して
   * **同じ取り込みの道**へ流す(`import-portable.ts`)。
   */
  readImageArchive?: ReadImageArchive;
  /**
   * 🔴 **取り込みの間だけ true**(「離れますか」の確認を出すため。`unload-guard.ts` の `setWriting`)。
   *   ⚠ 取り込みの書込(添付・本文・つながり・履歴)は保存の係へ直接送るので、保存の効果層の
   *   「書いている」には乗らない ── 取り込みの最中にタブを閉じても確認が出なかった。
   *   始まりで true、終わり(成功・失敗・やめた、どれでも)で false。⚠ **省略可** ── 渡さない配線は従来どおり。
   */
  onWriting?(writing: boolean): void;
  /**
   * 🔴 **端末間の同期の差分ファイルを取り込む**(#2000 段 2)。⚠ **省略可** ── 渡さない配線は差分ファイルを断る。
   * 失敗・断り・やめるは**実体側が自分で言う**(ここでは `null` を返すだけ)。
   */
  importSyncDiff?(file: File): Promise<{ ok: boolean; count: number }>;
  /**
   * 🔴 **大型添付の直送パック(`.pkc3-assets.zip`)を取り込む**(#2152 段 3-案 A)。手元に無い添付だけを置く(本文は変えない)。
   * ⚠ **省略可** ── 渡さない配線はパックを断る。失敗は実体側が自分で言う。
   */
  importAssetPack?(file: File): Promise<{ ok: boolean; count: number }>;
  /**
   * 🔴 **バックアップに添えられた同期の種の指紋を、記録にする**(#2000 段 2。設計 doc §12.1 の約束 2)。⚠ **省略可**。
   * 渡るのは lid が変わらずに入ったノートの集合だけ(振り直した物は種にしない)。設定がオフのときは実体側が何もしない。
   */
  seedSync?(seed: import('@features/sync/sync-seed').SyncSeed, keptLids: ReadonlySet<string>): Promise<void>;
}

/** base64 → bytes。`fromBase64` があれば中間のバイナリ文字列を作らない。 */
function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const fast = (
    Uint8Array as unknown as { fromBase64?(s: string): Uint8Array<ArrayBuffer> }
  ).fromBase64;
  if (fast) return fast.call(Uint8Array, base64);
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * ⚠ かつてここに `decodeAssetBytes`(base64 復号 + gzip 展開)が在った。
 * P8 段⑮ で**展開は `asset-worker.ts` へ移した** ── 実測で gzip 展開 103ms +
 * SHA-256 33ms が取込の long task の中身だったため(不可侵指示「重い処理は
 * ワーカーへ」)。base64 の復号(実測 4ms)だけがここに残っている。
 */

/**
 * base64 を **取り出すと同時に手放す**。生成物の寿命をここで終端する規律を
 * 1 箇所に閉じ込める(review M-15 ── 参照を切る行は消えても誰も気づかなかった)。
 */
export function consumeBase64(a: { base64: string }): string {
  const b = a.base64;
  a.base64 = '';
  return b;
}

/**
 * 在り処を **引くと同時に手放す**(`consumeBase64` と対称。review M-4)。
 *
 * ⚠ `AssetSource` は **内側 ZIP の Blob を強参照する**。batch では内側 ZIP が
 * 添付の数だけ map に載るので、参照を切らないと**全内側 ZIP が取込の最後まで
 * 同時に生存する**。store なら view なので実体は増えないが、deflate の内側 ZIP は
 * 実体化されている ── 「最大の内側 ZIP 1 個」を保つには参照を切る側が要る。
 */
function consumeSource(
  map: Map<string, ReadableAssetSource> | null,
  oldKey: string | null,
): ReadableAssetSource | null {
  if (map === null || oldKey === null) return null;
  const src = map.get(oldKey) ?? null;
  map.delete(oldKey);
  return src;
}

/**
 * 在り処を読む。**先頭が壊れていたら控えを試す**(review M-5)。
 *
 * batch では同じ添付が内側 ZIP ごとに丸ごと複製される。同一性の判定は中央
 * ディレクトリの crc/size だけで bytes を読まないので、**データ部だけが腐って
 * CD が無傷**なら「同一」と判定して畳んでしまう ── PKC2 は畳まなかったので
 * 健全な複製が生き残っていた。畳み込みで冗長性まで捨てると PKC2 より弱くなる。
 */
async function readWithFallback(
  src: ReadableAssetSource,
  alternates: readonly AssetSource[] | undefined,
  onFallback: (n: number) => void,
): Promise<{ blob: Blob; src: ReadableAssetSource }> {
  try {
    return { blob: await readAssetSource(src), src };
  } catch (first) {
    let n = 0;
    for (const alt of alternates ?? []) {
      if (alt === src) continue;
      n++;
      try {
        const blob = await readAssetSource(alt);
        onFallback(n);
        // ⚠ **復号は「実際に読めた在り処」の符号化で決める**(review M-5)。
        // 控えは符号化が違いうる ── PKC2 は同じ添付を `.text.zip`(生バイト)と
        // `.entry.zip`(base64)の両方に入れるので、先頭のフラグで解釈すると
        // 控えから読んだ瞬間に base64 の文字列が添付として保存される
        return { blob, src: alt };
      } catch {
        // 次の複製へ
      }
    }
    throw first; // どれも読めなければ最初の理由を返す(原因が一番近い)
  }
}

/**
 * 在り処の中身をバイト列にする。
 * ⚠ `pkc2-entry-bundle` の `assets/<key>` は **base64 テキスト**で、同じ ZIP の
 * text/textlog bundle が書く**生バイト**と非互換(実物で確認、2026-08-02)。
 * 取り違えると base64 の文字列が添付として保存され、**開けないのに壊れて見えない**。
 */
async function bytesOfSource(blob: Blob, src: ReadableAssetSource): Promise<Uint8Array<ArrayBuffer>> {
  if (!src.base64) return new Uint8Array(await blob.arrayBuffer());
  return decodeBase64(await blob.text());
}

/** 1 メッセージに載せる履歴の目安(postMessage に全履歴を一度に載せない)。 */
const REVISION_BATCH_BYTES = 4 * 1024 * 1024;

/**
 * 履歴を「1 メッセージあたりの全文量」で切って渡す。**鎖は割らない** ──
 * 1 entry の履歴は隣接差分で符号化されるうえ、worker は「既に履歴を持つ entry」を
 * 丸ごと skip するので、割ると **1 entry につき最古の 1 版しか入らず残りが黙って
 * 落ちる**(review M-6 で実証)。
 *
 * ⚠ **1 本の鎖が巨大なとき予算は効かない**(鎖と鎖の間でしか切れないため)。
 * 1 entry × 500 版で 10M chars を 1 メッセージで送る ── 既知の限界として記録する
 * (割るには worker 側に「続きを積む」口が要る。P6c 以降の課題)。
 *
 * snapshot の暫定 asset key は **in-place** で写す ── 写しを作ると元と写しが
 * 同時生存して 2 倍になる(review M-8)。`chains` は呼び出し側の作業用データで、
 * この関数の外では使わない
 */
/**
 * 保存形の鎖も**予算で切って送る**(P6e、review M-3)。
 * ⚠ `batchChains` と同じ作法 ── postMessage に全履歴を一度に載せない。
 * 送り終えた鎖は手放す。
 *
 * ⚠ **1 本の鎖が巨大なとき予算は効かない**(鎖と鎖の間でしか切れない)──
 * `batchChains` と同じ既知の限界。
 */
function* batchEncoded(chains: readonly EncodedChainInput[]): Generator<EncodedChainInput[]> {
  let batch: EncodedChainInput[] = [];
  let bytes = 0;
  for (const chain of chains) {
    const size = chain.rows.reduce((n, r) => n + r.snapshot.length, 0);
    if (batch.length > 0 && bytes + size > REVISION_BATCH_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(chain);
    bytes += size;
  }
  if (batch.length > 0) yield batch;
}

/** ゴミ箱のノートも 1 メッセージの量を抑える(`batchEncoded` と同じ作法)。1 件が巨大なら予算は効かない(既知の限界)。 */
function* batchTrash(notes: readonly TrashNoteInput[]): Generator<TrashNoteInput[]> {
  let batch: TrashNoteInput[] = [];
  let bytes = 0;
  for (const n of notes) {
    const size = n.body.length + n.rows.reduce((t, r) => t + r.snapshot.length, 0);
    if (batch.length > 0 && bytes + size > REVISION_BATCH_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(n);
    bytes += size;
  }
  if (batch.length > 0) yield batch;
}

function* batchChains(
  chains: readonly RevisionChain[],
  keyMap: ReadonlyMap<string, string>,
): Generator<RevisionChain[]> {
  let batch: RevisionChain[] = [];
  let bytes = 0;
  for (const chain of chains) {
    let size = 0;
    for (const s of chain.snapshots) {
      if (keyMap.size > 0) s.body = remapAssetKeys(s.body, keyMap);
      size += s.body.length;
    }
    if (batch.length > 0 && bytes + size > REVISION_BATCH_BYTES) {
      yield batch;
      // 送り終えた鎖は手放す(次の batch を作る前に GC に返す)
      for (const c of batch) c.snapshots = [];
      batch = [];
      bytes = 0;
    }
    batch.push(chain);
    bytes += size;
  }
  if (batch.length > 0) yield batch;
}

/**
 * 取込本体。**失敗は必ず可視**(OP_FAILED)で終える。
 * @returns 取り込んだ entry 数(失敗時は null)
 */
export async function importPkc2File(
  dispatcher: Dispatcher,
  deps: ImportDeps,
  inputFile: File,
): Promise<number | null> {
  // 🔴 出口は 1 本ではない(断り・失敗・成功・例外)── `finally` で必ず戻す。戻し忘れると、
  //   終わった後もずっと「離れますか」が出続ける
  deps.onWriting?.(true);
  /** 🔴 やめる印(依頼 253)。重い読み込みに入るとき `begin` で受け取り、出口(`finally`)で必ず返す。 */
  const job: { token: CancelToken | null } = { token: null };
  try {
    return await runImport(dispatcher, deps, inputFile, job);
  } finally {
    if (job.token !== null) deps.job?.finish(job.token);
    deps.onWriting?.(false);
  }
}

async function runImport(
  dispatcher: Dispatcher,
  deps: ImportDeps,
  inputFile: File,
  job: { token: CancelToken | null },
): Promise<number | null> {
  const file: File = inputFile;
  /**
   * 🔴 **やめられる仕事を始める**(依頼 253)。⚠ 確認の窓(取り込む / やめる)を**待っている間は始めない** ──
   * 待っている間に「取り込み中」の欄が出ると、確認の窓と二重に見える。重い読み込みの直前に 1 度だけ呼ぶ。
   */
  const begin = (): void => {
    if (job.token === null && deps.job !== undefined) job.token = deps.job.start('import');
  };
  /** 区切りで呼ぶ。やめる印が立っていれば `OperationCancelled` を投げる(下の `catch` が「やめました」と言う)。 */
  const stop = (): void => job.token?.throwIfCancelled();
  /**
   * 🔴 **進行中の字(「取込中…」)を出している間だけ true**(#1017 C5)。⚠ 直す前は、失敗しても
   *   やめても「取込中…」が画面下に**残った**(エラーの行と並んで「まだ続いている」と読める)。
   *   失敗の出口は全部この `fail` を通るので、**ここで 1 度だけ**消す。やめたとき(下の
   *   `proceed` が偽)も同じ。⚠ 出す前の断りは消さない ── 別の知らせを巻き込まない。
   */
  let progressShown = false;
  const clearProgress = (): void => {
    if (progressShown) deps.notify?.('');
    progressShown = false;
  };
  const fail = (msg: string, undoable = false): null => {
    clearProgress();
    return failImport(dispatcher, deps, msg, undoable);
  };
  const reason = (e: unknown): string => errorText(e);
  /**
   * 🔴 **章の欄が開いている間も断る**(#1087)── md / 連絡先 / 予定 / pptx の取り込みと**同じ判定**
   *   (`hasUnsavedTyping`、断りの字も同じ)に揃える(§7)。章の欄は `phase` を `ready` のまま保つので、
   *   `phase` だけ見ていると素通りして、打ちかけた字と取り込みが同時に走る。
   * ⚠ 書く直前の再確認は足さない(他の取り込みも持っていない)。
   */
  const startState = dispatcher.getState();
  if (hasUnsavedTyping(startState)) {
    return fail(
      startState.phase === 'editing'
        ? `${phaseBlockReason(startState.phase)}取り込んでください`
        : SECTION_DRAFT_NOTE,
    );
  }
  const phase = startState.phase;
  if (phase !== 'ready') {
    return fail(`${phaseBlockReason(phase)}取り込んでください`);
  }

  /** この取り込みでタグの色を 1 件でも足したか。 */
  let colorsAdded = false;
  /** 🔴 足した色そのもの(依頼 119-5。取り消しが外す対象)。 */
  const addedColors: import('@features/tag-color').TagColorEntry[] = [];
  /** 🔴 足したピン留めの lid(取り消しが外す対象。#1377)。 */
  const addedPins: string[] = [];
  /** 🔴 足した色ラベル(取り消しが外す対象。#1982 段 4)。 */
  const addedLabels: Array<{ lid: string; color: number }> = [];
  /** 取り消しに渡す形(`tagColors` は従来どおり、足した色が分かるときだけ `addedColors` を添える)。 */
  const undoOpts = (): {
    tagColors: boolean;
    addedColors?: readonly import('@features/tag-color').TagColorEntry[];
    addedPins?: readonly string[];
    addedLabels?: ReadonlyArray<{ lid: string; color: number }>;
  } => ({
    tagColors: colorsAdded,
    ...(addedColors.length > 0 ? { addedColors: [...addedColors] } : {}),
    ...(addedPins.length > 0 ? { addedPins: [...addedPins] } : {}),
    ...(addedLabels.length > 0 ? { addedLabels: [...addedLabels] } : {}),
  });
  // 書込の到達点。失敗時に「どこまで書けたか」を user に言うために持つ ──
  // 「失敗しました」とだけ言って disk に残すと、素直な再取込が二重取込になる
  let entriesWritten = 0;
  /** 🔴 書いた分の種類ごとの数(#2339)── 知らせで、フォルダや添付の行を「ノート」と数えない。 */
  let writtenKinds: KindTally = EMPTY_KIND_TALLY;
  // 🔴 **disk に書けた lid だけ**(取り消しの対象)── 書けていない lid を消そうとしない。
  //   `bulkUpsertEntries` が返った後にだけ埋める(途中で落ちた bulk は、どこまで書けたか分からないので空のまま)
  let writtenLids: readonly string[] = [];
  const revStats = { added: 0, dropped: 0, skipped: 0 };
  /** ゴミ箱へ入れ直せたノートの数(台帳 #1852 束 F2)。 */
  let trashRestored = 0;
  /**
   * 🔴 **やめた回の終わり方**(台帳 #1852 束 F2 / 依頼 253)。⚠ 失敗ではない(`OP_FAILED` は出さない)。
   * ノートをまだ 1 件も書いていなければ何も残らない。書いていたら、**取り込みの取り消しと同じ道**(ゴミ箱へ入れる ── 新しい消し方は作らない)で
   * ここまでに入れた分を元に戻す。⚠ 保存の最中などで取り消せないときは、残っていることをそのまま言う(戻したと偽らない)。
   */
  const finishCancelled = async (): Promise<null> => {
    clearProgress();
    if (entriesWritten === 0) {
      deps.notify?.('取り込みをやめました(ノートは 1 件も追加されていません)');
      return null;
    }
    // 書けた分を画面に出してから消す(state に居ない lid の削除は黙って捨てられる)
    await deps.reload().catch(() => {});
    deps.imported?.(writtenLids, undoOpts());
    const blocked = phaseBlockReason(dispatcher.getState().phase);
    if (blocked !== null) {
      deps.notify?.(
        `取り込みをやめました。ここまでに入れた ${kindPhrase(writtenKinds)}は残っています。${blocked}「取り込みを取り消す」を押してください`,
      );
      return null;
    }
    if (deps.undoImport !== undefined) deps.undoImport();
    else dispatcher.dispatch({ type: 'DELETE_ENTRIES', lids: [...writtenLids] });
    deps.notify?.(
      `取り込みをやめました。ここまでに入れた ${kindPhrase(writtenKinds)}はゴミ箱へ移しました(ゴミ箱から戻せます)`,
    );
    return null;
  };

  try {
    const head = new Uint8Array(await file.slice(0, PORTABLE_SNIFF_BYTES).arrayBuffer());
    const isZip = sniffMagic(head) === 'zip';
    const detected = isZip ? null : detectPkc2Format(head, null, file.name);
    if (!isZip && detected !== 'html' && detected !== 'pkc3-html') {
      // ⚠ **受理するものを全部言う**(P8 段⑲)── かつては存在しない拡張子
      //    `.pkc2.zip` を名乗り、実際に受理している PKC3 のバックアップに触れていなかった。
      // 🔴 **末尾は判定に使わない**(この分岐の上の `peekZipFormat` が manifest.format
      //   を読む)が、案内には**受ける全部**を書く(#1017 段④b。3 種 + 旧形式)。
      return fail(
        `取り込めない形式です(「${file.name}」)。PKC2 の書き出し(HTML / zip)か ` +
          `PKC3 のバックアップ(.pkc3-full.zip / .pkc3-notes.zip / .pkc3-part.zip / 旧 .pkc3.zip)、` +
          'PKC3 入り HTML(.pkc3.html)、.md / .txt / .vcf / .ics / .pptx、Markdown をフォルダごと固めた zip を選んでください。' +
          '写真や PDF などは、取り込むのではなく添付で入れてください',
      );
    }

    deps.notify?.('取り込み中…(ファイルを読んでいます)');
    progressShown = true;

    // 🔴 **PKC3 入り HTML(#1416)**: 印で見分けた(`detectPkc2Format`)。中身を取り出して
    //   **バックアップを読んだ後の形(`Pkc3Archive`)に直し**、ここから下は zip と同じ道
    //   (確認 → 付け替え → 添付 → … → タグの色)を通る。⚠ zip は作らない(添付が 1 部余計に増える)。
    //   ⚠ 新しい取り込みの道は作らない。直せなかった理由はそのまま断り文にする
    let portable: Pkc3Archive | null = null;
    if (detected === 'pkc3-html') {
      if (deps.readImageArchive === undefined) {
        return fail(`「${file.name}」: この画面からは PKC3 入り HTML を取り込めません`);
      }
      try {
        begin();
        portable = await portableHtmlToArchive(file, deps.readImageArchive, new Date());
      } catch (e) {
        return fail(`「${file.name}」: ${reason(e)}`);
      }
    }

    // ── 入力の違いは「container をどう得るか」と「bytes をどこから取るか」だけ。
    // それ以降(変換 → asset → entries → 履歴 → 再読込)は **1 本の経路**に合流する
    // ── 経路ごとに取込の作法が違う状態を作らない
    let container: unknown;
    let gzipped = false;
    let light = false;
    /** PKC3 のアーカイブ復元(convert を通さない ── body は既に PKC-Markdown)。 */
    let restored: ReturnType<typeof restoreArchive> | null = null;
    let zipAssets: Map<string, ReadableAssetSource> | null = null;
    let zipAlternates: Map<string, AssetSource[]> | null = null;
    const preWarnings: string[] = [];

    if (isZip || portable !== null) {
      // ⚠ 形式は **manifest.format** で決まる(拡張子でもファイル名でもない)。
      // ネストした ZIP でも各段でこれを呼ぶ ── 判別は 1 段ぶんしか効かない
      const format = portable !== null ? ARCHIVE_FORMAT : await peekZipFormat(file);
      // 🔴 **端末間の同期の差分ファイル(`.pkc3-diff.zip`。#2000 段 2)**。⚠ 判定は manifest.format(名前は見ない)。
      //   取り込みは「ノートを足して lid を振り直す」道ではなく、lid を保って合流する別の道(`sync-diff.ts`)。
      //   設定が切のときの断り・確認・1 つの tx・取り消しの登録はあちらが持つ。
      if (format === DIFF_FORMAT) {
        if (deps.importSyncDiff === undefined) return fail(`「${file.name}」: この画面からは差分ファイルを取り込めません`);
        begin();
        progressShown = true;
        const r = await deps.importSyncDiff(file);
        clearProgress();
        return r.ok ? r.count : null;
      }
      // 🔴 **大型添付の直送パック(`.pkc3-assets.zip`。#2152)**。判定は manifest.format。ノートは足さず、添付の置き場へ足すだけ
      if (format === ASSET_PACK_FORMAT) {
        if (deps.importAssetPack === undefined) return fail(`「${file.name}」: この画面からは添付のパックを取り込めません`);
        begin();
        progressShown = true;
        const r = await deps.importAssetPack(file);
        clearProgress();
        return r.ok ? r.count : null;
      }
      // 📦 **自分の書出しを自分で読み戻す**(P6d)── バックアップの復元。
      // ⚠ PKC2 経路の convert を通さない(body は既に PKC-Markdown。通すと二重変換)
      if (format === ARCHIVE_FORMAT) {
        // 🔴 **取込前に中身を言う**(#1017 段④b 追補)。⚠ 判定は上の
        // `peekZipFormat`(manifest.format)と同じ土台 ── file 名は見ないので、
        // 旧 `.pkc3.zip` でも同じ表が出る。`preview` が `null`(counts の無い
        // ごく古い manifest)のときは**確認せず素通し**する(壊すより通す)。
        const preview = portable !== null ? archivePreviewOf(portable) : await peekArchivePreview(file);
        if (preview && deps.confirmArchiveImport) {
          const proceed = await deps.confirmArchiveImport(preview, file.name);
          if (!proceed) {
            // やめるのは失敗ではない ── OP_FAILED は出さない。⚠ 進行中の字は消す(もう進まない)
            clearProgress();
            return null;
          }
        }
        begin();
        const archive = portable ?? (await readArchive(file));
        restored = restoreArchive(archive, {
          existingLids: await deps.existingLids(),
          existingRelationIds: await deps.existingRelationIds(),
          orderBase: deps.orderBase(),
          genLid: deps.genLid,
          genRelationId: deps.genRelationId,
        });
        zipAssets = new Map(archive.assetSources);
        // 🔑 添付の在り処は `zipAssets` だけが持つ(1 件ずつ読むたびに手放す)。元の表を残すと、
        //   PKC3 入り HTML の添付 Blob が取り込みの最後まで解放されない
        archive.assetSources.clear();
        portable = null;
        preWarnings.push(...restored.warnings);
        container = null;
      } else if (format === null) {
        // 🔴 無印 PKC のテンプレート zip(`template.yaml`)は、PKC のバックアップではないが読める(#2002 段 3)
        if (portable === null && (await isTemplateZip(file))) {
          begin();
          return await importTemplateZip(deps, file, fail, clearProgress);
        }
        // 🔴 フォルダごと固めた Markdown(OS の「圧縮」・ほかのノートアプリの書き出し)は、フォルダの形のまま取り込む(user 指示 2026-12-17)
        if (portable === null && (await isMarkdownZip(file))) {
          begin();
          return await importMarkdownZip(deps, file, false, fail, clearProgress);
        }
        return fail(
          // ⚠ 内部の部品名(manifest.json)を出さない(#1087)
          `「${file.name}」: ${NOT_PKC_ZIP_REFUSAL}`,
        );
      }
      const read = restored
        ? null // アーカイブ経路は PKC2 の受理器を通さない
        :
        format === 'pkc2-package'
          ? readPkc2Package
          : format === 'pkc2-text-bundle'
            ? readTextBundle
            : format === 'pkc2-textlog-bundle'
              ? readTextlogBundle
              : // batch 3 形式(段④)
                isBatchFormat(format)
                ? readContainerBundle
                : // フォルダ書き出し(段⑤)── 階層まで復元する
                  format === FOLDER_EXPORT_FORMAT
                  ? readFolderExportBundle
                  : // 単体 `.entry.zip`(段⑥)
                    format === ENTRY_BUNDLE_FORMAT
                    ? readEntryBundle
                    : null;
      // 🔴 PKC3 自身の Markdown の zip も、展開せずにそのまま取り込める(user 指示 2026-12-17)
      if (!read && !restored && format === MD_FORMAT) {
        begin();
        return await importMarkdownZip(deps, file, true, fail, clearProgress);
      }
      if (!read && !restored) {
        // 未対応の形式は**名指しで**断る(「不明」に混ぜると原因を誤解する)
        // 🔑 まず user の言葉で言い、形式の名前は末尾の括弧へ(問い合わせのときの手がかり。#1087)
        return fail(unreadableZipMessage(file.name, format));
      }
      if (read) {
        begin();
        const pkg = await read(file);
        container = pkg.container;
        zipAssets = pkg.assetSources;
        zipAlternates = 'assetAlternates' in pkg ? pkg.assetAlternates : null;
        preWarnings.push(...pkg.warnings);
      }
    } else {
      begin();
      const payload = parsePkc2Html(await file.text());
      container = payload.container;
      gzipped = payload.exportMeta.assetEncoding === 'gzip+base64';
      light = payload.exportMeta.mode === 'light';
    }

    const result = restored
      ? {
          entries: restored.entries.map((e) => ({ ...e })),
          relations: restored.relations,
          // 暫定 key は使わない ── アーカイブの key はそのまま「旧 key」として扱い、
          // adapter が bytes のハッシュで最終 key を決める(content addressing)
          assets: restored.assets.map((a) => ({
            key: a.key,
            oldKey: a.key,
            base64: '',
            // ⚠ mime を落とすと Blob の type と meta.mime が空になり、画像が
            // preview されなくなる(無言で ── review M-4)
            mime: a.mime,
          })),
          revisionChains: [] as RevisionChain[],
          /** アーカイブ経路だけが持つ**保存形の鎖**(P6e)。 */
          encodedChains: restored.revisionChains,
          /** 🔴 アーカイブ経路だけが持つ**ゴミ箱へ入れ直すノート**(台帳 #1852 束 F2)。 */
          trash: restored.trash,
          /** 🔴 アーカイブ経路だけが持つ**タグの色**(#1457)。 */
          tagColors: restored.tagColors,
          /** 🔴 アーカイブ経路だけが持つ**ピン留め**(#1377。付け替えた lid は写し済み)。 */
          notePins: restored.notePins,
          /** 🔴 アーカイブ経路だけが持つ**色ラベル**(#1982 段 4。付け替えた lid は写し済み)。 */
          noteLabels: restored.noteLabels,
          /** 🔴 アーカイブ経路だけが持つ**付け替えた lid**(本文の `entry:` を写す。下の `remap`)。 */
          lidRemap: restored.lidRemap,
          sourceCid: restored.sourceCid,
          /** 🔴 同期の種の指紋(#2000 段 2)。 */
          syncSeed: restored.syncSeed,
          warnings: [] as string[],
        }
      : convertPkc2Container(container as never, {
      // ZIP では bytes が container の外(ZIP entry)にある ── convert には
      // **key だけ**を渡す(`assetsIn[oldKey] ?? ''` がそのまま効く)
      ...(zipAssets
        ? { assetKeys: [...zipAssets.keys()] }
        : {}),
      existingLids: await deps.existingLids(),
      existingRelationIds: await deps.existingRelationIds(),
      orderBase: deps.orderBase(),
      genLid: deps.genLid,
      genAssetKey: deps.genAssetKey,
      genRelationId: deps.genRelationId,
        });
    result.warnings.unshift(...preWarnings);
    // 🔴 **取り込めるノートが 0 件なら、成功にしない**(I-5)── 「取り込み完了: 0 件」と言った上で、
    //   憶えている「前の取り込みを取り消す」の対象を空の一覧で上書きしていた(前の取り込みを取り消せなくなる)。
    //   添付を書く前に断る(書いた添付が使われないまま残らない)。`imported` も `report` も呼ばない
    if (result.entries.length === 0) {
      return fail('取り込めるノートが 1 件も入っていませんでした');
    }
    // 🔴 読み込みが済んだところが最初の区切り(依頼 253)── まだ何も書いていないので、やめても残る物は無い
    stop();
    // ── assets: 1 件ずつ復号 → **中身のハッシュで key を決める** → 未所持なら書く
    // (content addressing / user 指示 2026-08-01「ZFS と同じ発想」)。同じ bytes は
    // 必ず同じ key に落ちるので、再取込も、取込と添付の混在も、1 回の取込の中の
    // 重複も、すべて構造的に 1 部しか持たない
    // ⚠ 順序が規約: **bytes を先に、参照(entries)を後に**。逆順にすると
    // 「参照はあるが bytes が無い」entry が残る ── 逆向き(参照なし bytes)は
    // 明示 purge で回収できる。test は opLog で順序そのものを pin している
    // ⚠ ワーカーが無い環境(test / 古い環境)では**同じ関数**をその場で回す
    //    ── 出口を 2 本作らない(ワーカーは速さの話であって正しさの話ではない)
    const runAsset = deps.processAsset ?? decodeAsset;
    const known = new Set(await deps.listStoredBlobKeys());
    // convert は純関数なので content key を決められない ── 暫定 key を配ってあり、
    // ここで本物へ写す(body の書換は下の remapAssetKeys)
    const keyMap = new Map<string, string>();
    /**
     * 🔴 **添付の注意は、どのノートの添付かで言う**(#1087)── 直す前は `ast-…` / PKC2 の key を
     *   そのまま出しており、user にはどの添付のことか分からなかった。本文は暫定 key で
     *   書き換え済みなので、それを含むノートの題名を引く(見つからなければ「添付」とだけ言う)。
     */
    // 🔴 添付ごとに全ノートの本文を舐めない(失敗が続くと N × M になっていた)── 最初に 1 回だけ、
    //   本文の中の語を拾って「添付 key → 最初に含むノートの題名」を作る。語として拾えなかった key
    //   (`.` を含む素の key など)だけ、従来どおり本文を探す
    let ownerTitleOf: Map<string, string> | null = null;
    const assetName = (key: string): string => {
      if (ownerTitleOf === null) {
        const wanted = new Set(result.assets.map((x) => x.key));
        const m = new Map<string, string>();
        for (const e of [...result.entries, ...('trash' in result ? result.trash : [])]) {
          if (m.size === wanted.size) break;
          for (const t of e.body.match(/[A-Za-z0-9_-]+/g) ?? []) {
            if (wanted.has(t) && !m.has(t)) m.set(t, e.title);
          }
        }
        ownerTitleOf = m;
      }
      const title = ownerTitleOf.get(key) ?? result.entries.find((e) => e.body.includes(key))?.title;
      return title !== undefined ? `「${title || '(無題)'}」の添付` : '題名の分からないノートの添付';
    };
    // 🔑 添付が数百件あると「取り込み中…」が止まって見える ── 間引いて (N / M) を出す
    //   ⚠ 字に「…」を付けない ── これは新しく始まる知らせではなく、上の「取り込み中…」の途中経過
    //   (「…」は始まりの印として status-lifetime の門が数え、終わりの知らせとの対を見ている)
    const assetProgress = createProgressThrottle((n, m) =>
      deps.notify?.(`取り込み中(添付を書き込んでいます ${n} / ${m})`),
    );
    let assetsDone = 0;
    // 🔴 空き容量で書けなかったら、そこで取り込み全体を止める(I-3)── 続けると、添付が 1 つも入らないまま
    //   ノートだけが N 件入り(画像が全部壊れた参照になる)、同じ注意が N 行並んでいた
    let quotaHit = false;
    for (const a of result.assets) {
      // 🔴 添付 1 件ごとの区切り(依頼 253)── ここまでに書けた添付は、どのノートからも指されないまま残る(「使われていない添付を消す」で回収できる)
      stop();
      assetProgress(assetsDone++, result.assets.length);
      try {
        // ⚠ gzip は **export 単位**の符号化なので、body 内蔵だった legacy data
        // (oldKey === null)には掛かっていない(review M-9 ── 一律に展開すると
        //  legacy 添付だけが必ず復号に失敗して死んだ参照になる)
        const src = consumeSource(zipAssets, a.oldKey);
        // 🔴 ZIP 経路では base64 が常に空なので、在り処を引けないまま下へ落ちると
        // **SHA-256("") の key で 0 バイトの添付を無警告で書く**(review H-2)。
        // 壊れた参照(= 開けない)ではなく「中身が空のファイル」として開けてしまう
        // ので、user は欠損に気づけない。既存の per-asset catch に合流させて
        // 「復元できませんでした」を出し、参照は壊れたまま温存する(§4-B)。
        //
        // ⚠ **いまは到達不能で、したがって test で pin できていない**(正直に書く)。
        // convert は `assetKeys` に渡した key ぶんしか asset を返さず、その
        // `assetKeys` は `zipAssets.keys()` から作っているため。**tripwire として置く**
        // ── ① 上の `consumeSource` は引くと同時に消すので、同じ oldKey が 2 回来たら
        // 2 回目がここに落ちる ② 段⑤以降で「複数 bundle の map を合成する」際に
        // key 集合がずれると、その瞬間ここが唯一の防壁になる
        if (zipAssets !== null && a.oldKey !== null && src === null) {
          throw new Error(`zip の中に添付の実体がありません(${a.oldKey})`);
        }
        // ⚠ 閾値超の asset は **heap に載せない** ── ハッシュを取らない
        // (= dedupe 対象外)ので読む理由が無く、読めばそのまま常駐する。
        // **破損検査は落とさない**: reader は stream で舐めて検証し view を返すので、
        // 全量を載せずに CRC を確かめられる(重複排除だけが外れる)
        // ⚠ **base64 の在り処はこの経路に乗せない**(段⑥)── そのまま putBlob すると
        // **base64 の文字列そのものが添付として保存される**(開けないファイルができ、
        // しかも「壊れている」とは見えない)。復号は下の共通経路で行う
        if (src && !src.base64 && assetSourceSize(src) > (deps.hashMaxBytes ?? HASH_MAX_BYTES)) {
          // ⚠ 採番 key は `ast-<ms base36>-<6 桁 base36>` なので**同一 ms 内で
          // 衝突しうる**。衝突すると putBlob が後勝ちで上書きし、2 つの添付が
          // 同じ bytes を指す(無言のデータ消失)── convert 側は takenKeys で
          // 守っているのに、この分岐だけ外にあった(review M-10)
          let key = generateAssetKey();
          while (known.has(key)) key = generateAssetKey();
          known.add(key);
          keyMap.set(a.key, key);
          await deps.putBlob(
            key,
            (
              await readWithFallback(src, zipAlternates?.get(a.oldKey!), (n) =>
                result.warnings.push(
                  `${assetName(a.key)}が読み込めなかったので ${n} 個目の複製から復元しました`,
                ),
              )
            ).blob,
          );
          await deps.putAssetMeta({
            key,
            mime: a.mime,
            size: assetSourceSize(src),
            hash: null,
          });
          result.warnings.push(
            `${assetName(a.key)}は大きいので、同じ添付をまとめる対象から外しました(読めるかどうかは確かめました)`,
          );
          continue;
        }
        // bytes の出どころは 2 通り。**それ以外は同じ**
        // ⚠ gzip は **export 単位**の符号化なので、body 内蔵だった legacy data
        // (oldKey === null)には掛かっていない(review M-9 ── 一律に展開すると
        //  legacy 添付だけが必ず復号に失敗して死んだ参照になる)
        // ⚠ 読むのは **`src.zip`**(外側の `file` ではない)── batch では内側 ZIP の
        // entry なので、外側から読むと別位置を読んで壊れる
        // 🔑 **重い所だけワーカーへ出す**(P8 段⑮)。base64 の復号は
        //    `Uint8Array.fromBase64` で 4ms しか掛からない(実測)ので手元でやり、
        //    **gzip 展開と SHA-256**(実測 103ms + 33ms)を外へ出す。
        // ⚠ 渡した ArrayBuffer は transfer で**切り離される**ので、以後は
        //    返ってきた `out.bytes` だけを使う
        let raw: Uint8Array<ArrayBuffer>;
        let deflated = false;
        if (src) {
          const got = await readWithFallback(src, zipAlternates?.get(a.oldKey!), (n) =>
            result.warnings.push(`${assetName(a.key)}が読み込めなかったので ${n} 個目の複製から復元しました`),
          );
          raw = await bytesOfSource(got.blob, got.src);
        } else {
          raw = decodeBase64(consumeBase64(a));
          // ⚠ gzip は **export 単位**の符号化 ── body 内蔵だった legacy data
          //    (oldKey === null)には掛かっていない
          deflated = gzipped && a.oldKey !== null;
        }
        // ⚠ 口が **view を受ける**ので、ここで ArrayBuffer を組み立てない
        //    (部分参照をそのまま渡す事故が構造的に起きない)
        const out = await runAsset(raw, deflated);
        const bytes = new Uint8Array(out.bytes);
        const { key, hash } = assetKeyFromHash(out.hash);
        keyMap.set(a.key, key); // ⚠ put を省いた時も**必ず**写す(review M-30)
        if (!known.has(key)) {
          await deps.putBlob(key, new Blob([bytes], { type: a.mime }));
          known.add(key);
        }
        // meta は bytes を書いたかに関わらず入れる ── upsert なので冪等で、
        // 「bytes はあるが meta が無い」状態(GC の途中失敗)も自己修復する
        await deps.putAssetMeta({ key, mime: a.mime, size: bytes.byteLength, hash });
      } catch (e) {
        // 1 件の添付が壊れていても取込全体は止めない(欠損は可視化する)
        a.base64 = '';
        if (isQuotaFailure(e)) {
          quotaHit = true;
          break;
        }
        result.warnings.push(`${assetName(a.key)}を復元できませんでした: ${reason(e)}`);
      }
    }
    if (quotaHit) {
      // ⚠ ノートはまだ 1 件も書いていない(bytes が先、参照が後)── 書けた添付はどのノートからも
      //   指されないまま残るが、「使われていない添付を消す」で回収できる
      return fail(
        '空きが足りないため取り込めませんでした(ノートは 1 件も追加されていません)。' +
          'このタブの外で空きを作ってから、もう一度取り込んでください',
      );
    }

    /**
     * 🔴 **本文に当てる付け替えは 1 つにまとめる**(#1087、バックアップ往復の見直し)── 添付の key と、
     *   アーカイブで付け替えた lid。履歴の鎖にも**同じ**付け替えを当てる(下の `encoded`)ので、
     *   規則は `remapImportedBody` 1 本に寄せる。
     * ⚠ PKC2 の経路は lid を convert の中で写し終えている(`lidRemap` を持たない)。
     */
    const remap: ImportRemap = {
      assetKeys: changedPairs(keyMap),
      lids: 'lidRemap' in result ? result.lidRemap : [],
      ...('sourceCid' in result && result.sourceCid !== '' ? { cid: result.sourceCid } : {}),
    };
    /**
     * 書き出したときの本文(履歴の起点)。⚠ 付け替えが 1 組でも在れば**全ノート**ぶん持つ ──
     *   いまの本文に旧 ID が無くても、**古い版だけ**が旧 lid・旧 key を指していることがある
     *   (本文が変わったノートだけに絞ると、その版は旧 ID のまま積まれる。着地前レビュー)。
     *   文字列は `result.entries` と同じ参照なので、写しは作らない。
     */
    const sourceTips = new Map<string, string>();
    const rows: EntryUpsert[] = result.entries.map((e) => {
      const body = isEmptyRemap(remap) ? e.body : remapImportedBody(e.body, remap);
      if (!isEmptyRemap(remap)) sourceTips.set(e.lid, e.body);
      const ext = extractMeta(e.archetype, body);
      return {
        lid: e.lid,
        title: e.title,
        archetype: e.archetype,
        body,
        entryOrder: e.entryOrder,
        status: ext.status,
        date: ext.date,
        archived: ext.archived,
        // PKC3 のバックアップは書き出した時刻を運ぶ(#1087)。PKC2 の経路には無い = 取込時の今
        createdAt: 'createdAt' in e ? e.createdAt : null,
        updatedAt: 'updatedAt' in e ? e.updatedAt : null,
      };
    });

    /**
     * 🔴 **同じものを 2 回取り込んだことに気づけるようにする**(#399 ②)。
     *
     * ⚠ **取込は止めない** ── 止める側へ倒すと「**黙って取り込まれない**」に
     *   なり、いまより悪い(増えたのは見えるが、入らなかったのは見えない)。
     *   選ばせるのは段②である。
     * 🔑 全件は読まない ── **文字数で絞って**から、当たった分だけ読む。
     * ⚠ 数えられなくても取込は続ける(口が無い配線 / 読めなかった)。
     */
    if (deps.existingHeads !== undefined && deps.readBodies !== undefined) {
      try {
        const incoming = rows.map((r) => ({ lid: r.lid, title: r.title, body: r.body }));
        const lids = narrowByLength(incoming, deps.existingHeads());
        if (lids.length > 0) {
          const note = duplicateNote(findDuplicates(incoming, await deps.readBodies(lids)));
          if (note !== null) result.warnings.push(note);
        }
      } catch {
        // ⚠ 数えられなかっただけ ── 取込を止める理由にはならない
      }
    }

    // 🔴 ノートを書き始める直前の区切り(依頼 253)── ここから先は、やめるとここまでに入れた分を元に戻す
    stop();
    // ── entries / relations は bulk(1 行ずつ書かない ── journal 増幅の教訓)
    deps.notify?.(`取り込み中…(${rows.length} 件を書き込んでいます)`);
    // どの段で落ちたかを user に正しく伝える(review L-11 ── 履歴で落ちても
    // 「関連の書込で失敗」と出ていた)
    let stage = '本文';
    try {
      await deps.bulkUpsertEntries(rows);
      entriesWritten = rows.length;
      writtenKinds = tallyKinds(rows);
      writtenLids = rows.map((r) => r.lid);
      stop();
      if (result.relations.length > 0) {
        stage = 'つながり';
        await deps.bulkUpsertRelations(result.relations);
      }
      // 履歴は entries の**後**(worker が tip = entries.body を基準に符号化する)
      if (result.revisionChains.length > 0) {
        stage = '履歴';
        for (const batch of batchChains(result.revisionChains, keyMap)) {
          stop();
          const r = await deps.importRevisionChains(batch);
          revStats.added += r.added;
          revStats.dropped += r.droppedOverLimit;
          revStats.skipped += r.skippedEntries.length;
        }
      }
      // アーカイブの復元(P6e)── 保存形の鎖をそのまま worker へ渡す。
      // 🔴 **付け替えが在る取り込みでは、鎖に書き出したときの本文と付け替えを添える**(#1087)。
      //    worker はその本文から戻し、戻した各版に同じ付け替えを当てて積む ── 付け替えた tip から
      //    戻すと古い版の hash が合わず、**鎖ごと捨てていた**(添付の key が変わった / lid が衝突した回)。
      // ⚠ パッチそのものは書き換えない(差分の行番号は書き出したときの本文に対するもの)
      const encoded = ('encodedChains' in result ? result.encodedChains : []).map((c) => {
        const tip = sourceTips.get(c.entryLid);
        return tip === undefined ? c : { ...c, rewrite: { tip, remap } };
      });
      if (encoded.length > 0) {
        stage = '履歴';
        for (const batch of batchEncoded(encoded)) {
          stop();
          const r = await deps.restoreRevisionChains(batch);
          revStats.added += r.added;
          revStats.dropped += r.droppedOverLimit;
          revStats.skipped += r.skippedEntries.length;
          // 壊れて復元できなかった鎖は**名指しで**言う(件数だけだと直しようがない)
          for (const broken of r.brokenChains) {
            result.warnings.push(`履歴を復元できませんでした: ${broken}`);
          }
        }
      }
      // 🔴 ゴミ箱のノート(台帳 #1852 束 F2 / 依頼 105-2・297 A)── 生きたノート・つながり・履歴の後。ゴミ箱の中へ積むだけで、一覧には出ない
      const trashNotes = 'trash' in result ? result.trash : [];
      const restoredTrashLids = new Set<string>();
      if (trashNotes.length > 0) {
        stage = 'ゴミ箱のノート';
        if (deps.restoreTrashNotes === undefined) {
          result.warnings.push(`ゴミ箱のノート ${trashNotes.length} 件は、この画面からは戻せませんでした`);
        } else {
          const inputs: TrashNoteInput[] = trashNotes.map((t) => ({
            entryLid: t.lid,
            title: t.title,
            archetype: t.archetype,
            body: t.body,
            trashedAt: t.trashedAt,
            entryCreatedAt: t.createdAt,
            entryUpdatedAt: t.updatedAt,
            entryOrder: t.entryOrder,
            rows: t.rows,
            // 🔴 本文と各版に、ノート・添付と同じ付け替えを当てる(`remapImportedBody` 1 本)
            ...(isEmptyRemap(remap) ? {} : { remap }),
          }));
          const titleOf = new Map(trashNotes.map((t) => [t.lid, t.title] as const));
          for (const batch of batchTrash(inputs)) {
            stop();
            const r = await deps.restoreTrashNotes(batch);
            trashRestored += batch.length - r.skippedEntries.length;
            // 🔴 戻らなかったノートは題名で言う(内部の ID は user には読めない)
            for (const lid of r.skippedEntries) {
              result.warnings.push(`ゴミ箱のノート「${titleOf.get(lid) ?? '(無題)'}」は戻せませんでした`);
            }
            const skipped = new Set(r.skippedEntries);
            for (const b of batch) if (!skipped.has(b.entryLid)) restoredTrashLids.add(b.entryLid);
          }
        }
      }
      // 🔴 タグの色(#1457)── 履歴の後。色は本文ではないので、戻せなくても取込は失敗にしない
      const colors = 'tagColors' in result ? result.tagColors : [];
      if (colors.length > 0 && deps.importTagColors !== undefined) {
        try {
          // ⚠ 戻せたときは黙る(「注意」に数えない)。付いている色を残した分は仕様どおり。上限で落ちた分は言う
          const r = await deps.importTagColors(colors);
          if (r.added > 0) colorsAdded = true;
          if (r.addedColors !== undefined) addedColors.push(...r.addedColors);
          if (r.overLimit > 0) {
            result.warnings.push(`上限のため ${r.overLimit} 件の色を戻せませんでした(色を付けられるタグは 500 個までです)`);
          }
        } catch (e) {
          result.warnings.push(`タグの色を戻せませんでした: ${reason(e)}`);
        }
      }
      // 🔴 ピン留め(#1377)── 色の後。本文ではないので、戻せなくても取込は失敗にしない
      const pins = 'notePins' in result ? result.notePins : [];
      if (pins.length > 0 && deps.importNotePins !== undefined) {
        try {
          const r = await deps.importNotePins(pins);
          if (r.addedLids !== undefined) addedPins.push(...r.addedLids);
          if (r.overLimit > 0) {
            result.warnings.push(`上限のため ${r.overLimit} 件のピン留めを戻せませんでした(ピン留めは 20 件までです)`);
          }
        } catch (e) {
          result.warnings.push(`ピン留めを戻せませんでした: ${reason(e)}`);
        }
      }
      // 🔴 同期の種(#2000 段 2)── 戻せなくても取込は失敗にしない(競合が増えるだけで、何も失わない)
      const seed = 'syncSeed' in result ? result.syncSeed : null;
      if (seed !== null && seed !== undefined && deps.seedSync !== undefined) {
        try {
          await deps.seedSync(seed, new Set(result.entries.map((e) => e.lid)));
        } catch (e) {
          result.warnings.push(`同期の記録を作れませんでした(初めて同期するとき、編集したノートが競合として出ることがあります): ${reason(e)}`);
        }
      }
      // 🔴 色ラベル(#1982 段 4)── ピン留めの後。本文ではないので、戻せなくても取込は失敗にしない
      const labels = 'noteLabels' in result ? result.noteLabels : [];
      if (labels.length > 0 && deps.importNoteLabels !== undefined) {
        try {
          const r = await deps.importNoteLabels(labels, restoredTrashLids);
          if (r.addedEntries !== undefined) addedLabels.push(...r.addedEntries);
        } catch (e) {
          result.warnings.push(`色ラベルを戻せませんでした: ${reason(e)}`);
        }
      }
    } catch (e) {
      // 🔴 やめた(依頼 253)── 失敗ではない。書けた分は元に戻して終える
      if (isOperationCancelled(e)) return finishCancelled();
      // 書けた分は必ず画面へ出す ── 「失敗」と言いながら disk に残すのが最悪
      await deps.reload().catch(() => {});
      // 🔴 書けた分は戻せるようにする(片道にしない)── `report` より先に憶える
      if (entriesWritten > 0) deps.imported?.(writtenLids, undoOpts());
      return fail(
        entriesWritten > 0
          ? `${kindPhrase(writtenKinds)}まで取り込みました。${stage}の取り込みで失敗しました。もう一度取り込むと同じノートが二重になります(「取り込みを取り消す」で、取り込んだ分をゴミ箱へ入れられます): ${reason(e)}`
          : `取り込みに失敗しました(ノートは 1 件も追加されていません): ${reason(e)}`,
        entriesWritten > 0,
      );
    }

    await deps.reload();
    // 具体的な注意(どのファイルが欠けたか)を先に出す ── 総論の light 表示を
    // 先頭に置くと、50 件欠けていても user は何が欠けたか分からない
    // 🔴 同じ文が並ぶときは 1 行にして件数を添える(同じ理由で添付が何本も落ちたとき、同じ行が N 本並んでいた)
    const foldedWarnings: string[] = [];
    {
      const seen = new Map<string, number>();
      for (const w of result.warnings) seen.set(w, (seen.get(w) ?? 0) + 1);
      for (const [w, n] of seen) foldedWarnings.push(n > 1 ? `${w}(${n} 件)` : w);
    }
    const notes = [
      ...foldedWarnings,
      ...(revStats.dropped > 0
        ? [`保持上限を超えた古い版 ${revStats.dropped} 件は取り込みませんでした`]
        : []),
      ...(revStats.skipped > 0
        // ⚠ 見送りの理由は 1 つではない(既に鎖を持つ / 復元先に entry が無い)──
        // 片方だけを名乗ると、もう片方を踏んだ user が原因を誤解する
        ? [`${revStats.skipped} 件のノートは履歴を追加しませんでした(既に履歴がある / 取り込み先のノートが無い)`]
        : []),
      ...(light ? ['添付の中身は含まれていない export です(light)'] : []),
    ];
    // 🔴 戻した物を言う(履歴が増えた / ゴミ箱のノートが戻った)。履歴だけのときは従来と同じ「(履歴 N 版)」
    const tailParts = [
      ...(revStats.added > 0 ? [`履歴 ${revStats.added} 版`] : []),
      ...(trashRestored > 0 ? [`ゴミ箱のノート ${trashRestored} 件`] : []),
    ];
    const revNote = tailParts.length > 0 ? `(${tailParts.join('・')})` : '';
    /**
     * 🔴 **取り込んだ id を憶える**(#535 ② の漏れ。利用者目線の見直し 2026-10-13)── md / 連絡先 / 予定 /
     *   pptx は憶えていたのに、ここ(PKC2 の書き出し・PKC3 のバックアップ)だけ憶えていなかった。
     *   ⚠ 帰結は 2 つ:マニュアルが約束する「取り込みを取り消す」が出ない / **前の取り込みの取り消しが
     *   残っていると、それが出る**(押すと前の取り込み分が消える)。⚠ `report` より先に呼ぶ ──
     *   面の操作は `report` の中で `pending()` から組む。
     */
    deps.imported?.(rows.map((r) => r.lid), undoOpts());
    // 🔴 **1 件のノートのバックアップは、そのノートを開く**(依頼 38-1 の裁定 B。#1643)── 1 件だけ渡したメモが
    //   どこに入ったか、画面から分からなかった。⚠ 2 件以上は開かない(どれを開くのが正しいか決められない)。
    //   PKC2 の書き出しは対象外(何十件も入る)── 開くのは PKC3 のバックアップ(`restored`)だけ
    if (restored !== null && rows.length === 1) deps.focus?.(rows[0]!.lid);
    // ⚠ **全件を出す**(review H-2)。1 行の status には件数だけを載せ、中身は
    // 閉じるまで残る面へ ── notes[0] だけ出して残りを捨てるのは「可視化」ではない
    deps.report?.(notes);
    progressShown = false; // ⚠ 次の「取り込み完了」が進行中の欄を空にする(`status-lifetime.ts` ── 結果は進行中の終わりでもある)
    if (notes.length > 0) {
      // 警告は握りつぶさない。ただし**成功を失敗の見た目にしない** ──
      // OP_FAILED は state.error に載って「⚠ エラー」表示になる(review L-11)
      deps.notify?.(`取り込み完了: ${rows.length} 件${revNote}(注意 ${notes.length} 件)`);
    } else {
      deps.notify?.(`取り込み完了: ${rows.length} 件${revNote}`);
    }
    return rows.length;
  } catch (e) {
    // 🔴 やめた(依頼 253)── 読み込み・添付の段でやめた回はここに来る(ノートはまだ 1 件も書いていない)
    if (isOperationCancelled(e)) return finishCancelled();
    if (entriesWritten > 0) {
      await deps.reload().catch(() => {});
      deps.imported?.(writtenLids, undoOpts());
      return fail(
        `${kindPhrase(writtenKinds)}まで取り込みましたが、その後で失敗しました(もう一度取り込むと同じノートが二重になります。「取り込みを取り消す」で、取り込んだ分をゴミ箱へ入れられます): ${reason(e)}`,
        true,
      );
    }
    // 🔴 大きすぎて文字列にできなかった(`RangeError: Invalid string length`)── 英語の例外の字を出さず、平らな字で言う(#1087)
    //   ⚠ 上限は決めない。読んでみて作れなかったときだけ。ノートは 1 件も書いていない(上の `entriesWritten > 0` で別に言う)
    if (isTooLargeToRead(e)) {
      return fail(`「${file.name}」: ${TOO_LARGE_TO_READ_REFUSAL}(ノートは 1 件も追加されていません)`);
    }
    // 🔑 対象外のファイルは壊れていない ── 「失敗しました」を前に付けず、断りとして出す(#1087)
    if (isImportRefusal(reason(e))) return fail(reason(e));
    return fail(`取り込みに失敗しました: ${reason(e)}`);
  }
}
