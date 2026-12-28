/**
 * 🔴 **端末間の同期(#2000)段 2 ── 差分ファイル(`*.pkc3-diff.zip`)の形と読み書き**。
 *
 * ## 中身
 * - `manifest.json`: `format: 'pkc3-diff'` / 版 / 書き出した端末の id・連番・ワークスペースの cid と題名 / 全件か差分か。
 * - `container.json`: ノート(本文つき。**前回の同期の記録から変わった物**、全件のときは全部)/ つながり(全件。小さい)/
 *   削除の記録 / **全件の指紋の一覧**(種の同期の記録・全件の突き合わせ用。設計 doc §12.1 の約束 2・3)/
 *   **送り手が受け手について持っている記録**(`peerBase`。両側が同じ版から直したときの競合の連鎖を止める)/ 添付の目録。
 * - `assets/<key>`: 本文が参照する添付のうち、送り手が運ぶと決めた物の実体(生バイト)。
 *
 * ⚠ 書き出す側は端末 id の決まらない相手を想定する(受け手が id で自分の記録を引く)。
 * ⚠ 中身の形式はバックアップ(`pkc3-archive`)とは別の `format`(`peekZipFormat` が見分ける)。PKC2 は読めない(一方通行)。
 * ⚠ pure module(Blob / zip は browser 標準の物だけ。`pkc3-archive.ts` と同じ層)。
 */
import { ZipWriter, type ZipPart } from '../export/zip-writer';
import {
  readZipDirectory,
  readZipText,
  unwrapSingleTopDir,
  ZipReadError,
  type ReadableAssetSource,
} from '../import/zip-reader';
import { isTooLargeToRead } from '../import/too-large';
import { isDeviceId } from './sync-state';
import { DIFF_ARCHIVE_SUFFIX } from '../export/archive-kind';
import type { Tombstone } from './change-set';
import { isReservedSyncLid, isSyncRelationKind } from './sync-guard';
import { attrKeyTouchesReserved, isAttrKey } from './sync-attr';
import { isNoteLabelColor } from '../note-label';
import { isPeerKind, isValidPeerLabel, type PeerKind } from './sync-peers';
import { isSha256Hex } from './sync-blob';
import { kindSlot, type KindTally } from '../entry-kind-count';

export { isReservedSyncLid, isSyncRelationKind };

/** つながりのキー(`rel:<from>|<to>|<kind>`)が system の lid に触れるか。 */
function relKeyTouchesReserved(key: string): boolean {
  if (!key.startsWith('rel:')) return false;
  const [from, to] = key.slice(4).split('|');
  return isReservedSyncLid(from ?? '') || isReservedSyncLid(to ?? '');
}
const keyIsReserved = (key: string): boolean => (isAttrKey(key) ? attrKeyTouchesReserved(key) : isReservedSyncLid(key) || relKeyTouchesReserved(key));

export const DIFF_FORMAT = 'pkc3-diff';
/**
 * 書くバージョン。⚠ 2 = 色ラベル・ピン留め(`labels` / `pins`)と印の指紋(`pin:` / `lab:`)を運ぶ(段 3)。
 * 1 を読む古い PKC3 は 2 を断る(印のキーをノートと取り違えて「本文が無い」と言わないため、版を上げた)。
 */
export const DIFF_VERSION = 2;
/**
 * 🔴 **選択同期のファイルだけが書くバージョン**(#2066 段 5-A)。`manifest.scope = 'selective'`(一部のノートだけを運ぶ)。
 * 2 しか読めない v3.9.0 はこのファイルを断る ── 読めてしまうと、載っていないノートを「相手で消えた」と読んで
 * ゴミ箱へ移す(部分の一覧を全件と取り違える)。`'all'` のファイルは今までどおり 2 で書く(v3.9.0 と行き来できる)。
 */
export const DIFF_VERSION_SELECTIVE = 3;
/** 読めるバージョン(1 = 段 2 の形。印を運ばない ── 取り込み側は印を判定に入れない / 3 = 選択同期の範囲 `scope` を持つ)。 */
export const DIFF_READABLE_VERSIONS: readonly number[] = [1, 2, 3];

/** 書くバージョン(範囲で決める 1 か所)。 */
export function diffVersionFor(scope: DiffScope | undefined): number {
  return scope === 'selective' ? DIFF_VERSION_SELECTIVE : DIFF_VERSION;
}

/** 差分ファイルが運ぶ範囲。`all` = 全部のノート / `selective` = 選んだノートだけ(載っていない物は「消えた」ではない)。 */
export type DiffScope = 'all' | 'selective';
/** 差分ファイルの名前の末尾(二重拡張子。中身の型を名前で言う)。 */
export const DIFF_SUFFIX = DIFF_ARCHIVE_SUFFIX;
const MANIFEST = 'manifest.json';
const CONTAINER = 'container.json';
const ASSET_PREFIX = 'assets/';
const NOTE_CHUNK = 500;

export interface DiffManifest {
  format: string;
  version: number;
  exported_at: string;
  /** 書き出した端末の id。 */
  device: string;
  /** 書き出した端末の連番(相手の連番に追い付く用。端末をまたいだ大小は比べない)。 */
  seq: number;
  /** 書き出し元のワークスペースの cid と題名(受け手が対応づける)。 */
  cid: string;
  title: string;
  /** 全件(前回の同期の記録が無い・古い・「すべて」を選んだ)か、変わった分だけか。 */
  complete: boolean;
  counts: { notes: number; relations: number; deletions: number; assets: number; total: number };
  /**
   * 同期フォルダ(段 3)で、この端末が**全件を書き出してほしい**相手の端末 id(取り込んだ差分に本文が足りなかった)。
   * ⚠ 省略可(手で運ぶ差分ファイルでは付けない)。
   */
  want?: string[];
  /**
   * 同期フォルダ(段 3)で、書き出した端末が**すでに対応づけた相手**(相手の端末 id → 相手のワークスペースの cid)。
   * 受け手は、自分の id と今のワークスペースの cid が載っていれば、相手の側で人が確認済みとして初回の確認を省く。⚠ 省略可。
   */
  pairs?: Record<string, string>;
  /**
   * 運ぶ範囲(#2066 段 5-A)。⚠ 省略 = `'all'`。`'selective'` はバージョン 3 のファイルだけが持つ
   * (受け手は相手の一覧に無いノートを消えたと見なさない)。
   */
  scope?: DiffScope;
  /**
   * 🔴 **書き手の種類**(#2119 セクション C)。`'ai'` = AI(CLI・エージェント)が書いた差分 ── 受け手は既定で、取り込む前に人の確認を取る。
   * ⚠ 省略可(省略 = 従来どおりの一般の端末)。版は上げない(知らない古い PKC3 は読み飛ばす)。不正な値のファイルは断る。
   */
  peerKind?: PeerKind;
  /** 書き手の名乗り(例: `Claude CLI`。40 字まで・制御文字なし)。⚠ 省略可。 */
  peerLabel?: string;
}

export interface DiffNote {
  lid: string;
  title: string;
  archetype: string;
  /** 親フォルダの lid(ルートは null)。 */
  parentLid: string | null;
  body: string;
}

export interface DiffRelation {
  from: string;
  to: string;
  kind: string;
}

export interface DiffFingerprint {
  key: string;
  c: string;
  p?: string;
  /** 🔴 版の印(#2378。ノートだけ)。読み飛ばせる欄 ── 古い版は読まない。 */
  v?: string;
}

export interface DiffAssetMeta {
  key: string;
  mime: string;
  size: number;
  hash: string | null;
  /**
   * 🔴 **実体を入れなかった理由**(#2152 段 1)。`'size-limit'` = 送り手の「同期に含める添付の上限」を超えたので目録だけ運ぶ
   * (実体は `assets/` に無い。受け手は「足りない添付」ではなく「上限で省いた添付」として案内し、直送パックで受け取る)。
   * 🔴 `'blob'` = 保管先の共有添付(`pkc3-blob-<hash>`。#2152 段 2)へ外した。`hash` は必ず 64 桁の小文字 hex
   * (受け手は保管先からその名前を読み、SHA-256 を照らしてから置く)。同期フォルダ・保管先の差分ファイルだけが書く。
   * ⚠ 省略可。版は上げない(知らない古い PKC3 は読み飛ばし、今までの「足りない添付」として参照だけ残す)。
   */
  omitted?: 'size-limit' | 'blob';
}

export interface DiffContainer {
  notes: DiffNote[];
  relations: DiffRelation[];
  tombstones: Tombstone[];
  fingerprints: DiffFingerprint[];
  peerBase: DiffFingerprint[];
  assets: DiffAssetMeta[];
  /**
   * 同期フォルダ(段 3)で 1 つのファイルを複数の相手が読むときの、相手ごとの `peerBase`(相手の端末 id → 記録)。
   * 取り込む側は自分の id の分があれば `peerBase` の代わりに使う。⚠ 省略可。
   */
  peerBases?: Record<string, DiffFingerprint[]>;
  /**
   * 色ラベル(全件)。⚠ `undefined` = この差分ファイルは印を運ばない(バージョン 1)。空の配列(印が 1 つも無い)と区別する ──
   * 区別しないと、印を知らない古いファイルを「相手は印を全部外した」と読んでしまう。
   */
  labels?: Array<{ lid: string; color: number }>;
  /** ピン留め(全件の lid)。`undefined` の意味は `labels` と同じ。 */
  pins?: string[];
  /**
   * 🔴 戻した記録(#2363): 取り消した削除の名前(消した端末と連番)。受け手はこの名前の削除の記録を判定に入れない。
   * ⚠ 省略可。版は上げない(知らない古い PKC3 は読み飛ばす)。空のときは書かない(今までと同じバイト列)。
   */
  revivals?: Array<{ key: string; device: string; seq: number }>;
  /**
   * 🔴 取り消した版(#2374): この端末が「取り込みを取り消す」で戻した、受け取ったばかりのノートの版(本文の指紋)。
   * 読み手はこの端末がそのノートを持っていないと読み直す。⚠ 省略可。版は上げない。空のときは書かない。
   */
  undone?: Array<{ key: string; c: string }>;
}

export interface DiffWriteInput {
  manifest: Omit<DiffManifest, 'format' | 'version' | 'counts'>;
  /** ノートを 1 件ずつ(heap に全件を溜めない)。 */
  notes: AsyncIterable<DiffNote>;
  relations: readonly DiffRelation[];
  tombstones: readonly Tombstone[];
  fingerprints: readonly DiffFingerprint[];
  peerBase: readonly DiffFingerprint[];
  /** 相手ごとの `peerBase`(同期フォルダ)。省略可。 */
  peerBases?: Readonly<Record<string, readonly DiffFingerprint[]>>;
  /** 色ラベル・ピン留め(全件)。 */
  labels: ReadonlyArray<{ lid: string; color: number }>;
  pins: readonly string[];
  /** 戻した記録(#2363)。省略・空なら書かない。 */
  revivals?: ReadonlyArray<{ key: string; device: string; seq: number }>;
  /** 取り消した版(#2374)。省略・空なら書かない。 */
  undone?: ReadonlyArray<{ key: string; content: string }>;
  /** 運ぶ添付の目録。⚠ ノートを書き終えた後に呼ぶ(ノートの本文が参照する物を数えながら溜めるため)。 */
  assets: () => readonly DiffAssetMeta[];
  /** 実体を引く(Blob をそのまま積む。無ければ null = 足りない添付)。 */
  getAssetBlob(key: string): Promise<Blob | null>;
}

const j = (v: unknown): string => JSON.stringify(v);

/**
 * 差分ファイルを書く。戻り = zip と、実体が見つからなかった添付の key。
 * 🔴 `kinds` は `counts.notes` の種類ごとの内訳(#2339)── 知らせで、フォルダや添付の行を「ノート」と数えないため。
 *   ⚠ manifest には書かない(ファイルの形を変えない)。
 */
export async function writeDiffZip(
  input: DiffWriteInput,
): Promise<{ blob: Blob; counts: DiffManifest['counts']; kinds: KindTally; missingAssets: string[] }> {
  const parts: ZipPart[] = ['{"notes":['];
  let notes = 0;
  const kinds = { notes: 0, attachments: 0, folders: 0, smart: 0 };
  let chunk = '';
  let inChunk = 0;
  for await (const n of input.notes) {
    chunk += notes === 0 ? j(n) : `,${j(n)}`;
    notes++;
    kinds[kindSlot(n.archetype)] += 1;
    inChunk++;
    if (inChunk >= NOTE_CHUNK) {
      parts.push(new Blob([chunk]));
      chunk = '';
      inChunk = 0;
    }
  }
  if (chunk !== '') parts.push(new Blob([chunk]));
  const assets: DiffAssetMeta[] = [];
  const blobs: Array<{ key: string; blob: Blob }> = [];
  const missingAssets: string[] = [];
  for (const a of input.assets()) {
    // 🔴 上限で省いた添付・共有添付へ外した添付は実体を引かない(メモリに 1 バイトも載せない)── 目録だけ運ぶ
    if (a.omitted === 'size-limit' || a.omitted === 'blob') {
      // ⚠ 共有添付は正しい hash が要る(受け手が保管先の名前を作れない差分ファイルを書かない)
      if (a.omitted === 'blob' && !isSha256Hex(a.hash)) throw new Error(`共有添付にする添付の hash が正しくありません: ${a.key}`);
      assets.push(a);
      continue;
    }
    const blob = await input.getAssetBlob(a.key);
    if (blob === null) {
      missingAssets.push(a.key);
      continue;
    }
    assets.push(a);
    blobs.push({ key: a.key, blob });
  }
  parts.push(
    `],"relations":${j(input.relations)},"tombstones":${j(input.tombstones)},"fingerprints":${j(input.fingerprints)},"peerBase":${j(input.peerBase)},"assets":${j(assets)},"labels":${j(input.labels)},"pins":${j(input.pins)}${input.peerBases === undefined ? '' : `,"peerBases":${j(input.peerBases)}`}${
      input.revivals === undefined || input.revivals.length === 0 ? '' : `,"revivals":${j(input.revivals.map((r) => ({ key: r.key, device: r.device, seq: r.seq })))}`
    }${input.undone === undefined || input.undone.length === 0 ? '' : `,"undone":${j(input.undone.map((u) => ({ key: u.key, c: u.content })))}`}}`,
  );
  const counts = {
    notes,
    relations: input.relations.length,
    deletions: input.tombstones.length,
    // ⚠ 実体を入れた添付の数(上限で省いた・共有添付へ外した目録だけの行は数えない)
    assets: blobs.length,
    total: input.fingerprints.length,
  };
  const w = new ZipWriter();
  // 🔴 `'all'` は今までどおりバージョン 2・`scope` を書かない(v3.9.0 が読める形のまま)。`'selective'` だけがバージョン 3
  const { scope, ...rest } = input.manifest;
  const head = scope === 'selective' ? { format: DIFF_FORMAT, version: DIFF_VERSION_SELECTIVE, ...rest, scope, counts } : { format: DIFF_FORMAT, version: DIFF_VERSION, ...rest, counts };
  await w.add(MANIFEST, [j(head)]);
  await w.add(CONTAINER, parts);
  for (const b of blobs) await w.add(`${ASSET_PREFIX}${b.key}`, [b.blob]); // Blob をそのまま(コピーしない)
  return { blob: w.finish(), counts, kinds, missingAssets };
}

export interface DiffFile {
  manifest: DiffManifest;
  container: DiffContainer;
  assetSources: Map<string, ReadableAssetSource>;
  warnings: string[];
  /** 取り込まずに捨てた行(system の lid・運べない種類のつながり)の数。結果の一覧で言う。 */
  dropped: { reserved: number; relations: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

/** ⚠ 指紋は本文・つながりの写しなので、捨てた数は数えない(同じ物を 2 度数えない)。 */
function fpList(v: unknown, what: string): DiffFingerprint[] {
  if (!Array.isArray(v)) throw new ZipReadError(`差分ファイルの${what}が読み取れません`);
  const out: DiffFingerprint[] = [];
  for (const x of v) {
    if (!isObj(x) || !isStr(x.key) || !isStr(x.c) || x.c === '' || (x.p !== undefined && !isStr(x.p))) {
      throw new ZipReadError(`差分ファイルの${what}に、読み取れない行があります`);
    }
    if (keyIsReserved(x.key)) continue;
    // 運べない種類のつながり(structural・知らない種類)の指紋は持たない(判定に入れると、つながりを追加・外す判定が出る)
    if (x.key.startsWith('rel:') && !isSyncRelationKind(x.key.slice(4).split('|')[2] ?? '')) continue;
    const f: DiffFingerprint = x.p === undefined ? { key: x.key, c: x.c } : { key: x.key, c: x.c, p: x.p };
    // 🔴 版の印(#2378)。形の違う印は無かった物として扱う(行は捨てない)
    if (isStr(x.v) && x.v !== '' && x.v.length <= 64) f.v = x.v;
    out.push(f);
  }
  return out;
}

/** 相手ごとの記録(同期フォルダ)。⚠ 端末 id でない鍵は捨てる。 */
function peerBasesOf(v: Record<string, unknown>): Record<string, DiffFingerprint[]> {
  const out: Record<string, DiffFingerprint[]> = Object.create(null) as Record<string, DiffFingerprint[]>;
  for (const [k, list] of Object.entries(v)) if (isDeviceId(k)) out[k] = fpList(list, '相手の記録');
  return out;
}

/**
 * 🔴 **差分ファイルの連番と書き出した時刻だけを読む**(#2359、外部レビュー Q-068)── 平文の同期ファイルでも、取り込む前に
 *   巻き戻し・差し替えを見分けるため。本体(container)は読まない。読めない形なら `null`(取り込みの側が今までどおり断る)。
 */
export async function readDiffStamp(zip: Blob): Promise<{ seq: number; exportedAt: string } | null> {
  try {
    const dir = unwrapSingleTopDir(await readZipDirectory(zip)).entries;
    const hits = dir.filter((e) => e.name === MANIFEST);
    if (hits.length !== 1) return null;
    const m = JSON.parse(await readZipText(zip, hits[0]!)) as unknown;
    if (!isObj(m) || m.format !== DIFF_FORMAT || typeof m.seq !== 'number' || !Number.isInteger(m.seq) || m.seq < 0) return null;
    return { seq: m.seq, exportedAt: isStr(m.exported_at) ? m.exported_at : '' };
  } catch {
    return null;
  }
}

/** 差分ファイルを読む。⚠ 形が違えば必ず throw(部分的に読めた気にさせない)。 */
export async function readDiffZip(zip: Blob): Promise<DiffFile> {
  const dir = unwrapSingleTopDir(await readZipDirectory(zip)).entries;
  const only = (name: string): import('../import/zip-reader').ZipEntry => {
    const hits = dir.filter((e) => e.name === name);
    const what = name === CONTAINER ? '差分ファイルの本体' : '差分ファイルの概要';
    if (hits.length !== 1) throw new ZipReadError(`${what}が ${hits.length === 0 ? '入っていません' : `${hits.length} 個あります`}(この zip は読み取れません)`);
    return hits[0]!;
  };
  const parse = async (name: string, what: string): Promise<unknown> => {
    try {
      return JSON.parse(await readZipText(zip, only(name))) as unknown;
    } catch (e) {
      if (e instanceof ZipReadError || isTooLargeToRead(e)) throw e;
      throw new ZipReadError(`${what}を読み取れません(JSON として読めません)。別の差分ファイルを選んでください`);
    }
  };
  const m = await parse(MANIFEST, '差分ファイルの概要');
  if (!isObj(m) || m.format !== DIFF_FORMAT) throw new ZipReadError('PKC3 の差分ファイルではありません');
  if (typeof m.version !== 'number' || !DIFF_READABLE_VERSIONS.includes(m.version)) {
    throw new ZipReadError(`この PKC3 が読める差分ファイルのバージョンは ${DIFF_READABLE_VERSIONS.join(' / ')} です(このファイルは ${String(m.version)}。PKC3 を新しくしてください)`);
  }
  const version = m.version;
  // 🔴 バージョン 3 から範囲を持つ。読めない値は断る(部分の一覧を全件と取り違えない)。2 以下は常に全件
  let scope: DiffScope = 'all';
  if (version >= 3) {
    if (m.scope !== 'all' && m.scope !== 'selective') throw new ZipReadError('差分ファイルの概要の形が違います(運ぶ範囲が読み取れません)');
    scope = m.scope;
  }
  // 🔴 書き手の種類・名乗り(#2119 C)。省略は従来どおり。⚠ 値が在って読めないときは断る(AI の名乗りを黙って捨てて確認を抜けさせない)
  if (m.peerKind !== undefined && !isPeerKind(m.peerKind)) throw new ZipReadError('差分ファイルの概要の形が違います(書き手の種類 peerKind は "human" か "ai" です)');
  if (m.peerLabel !== undefined && !isValidPeerLabel(m.peerLabel)) throw new ZipReadError('差分ファイルの概要の形が違います(書き手の名前 peerLabel は 40 字までの 1 行です)');
  if (!isDeviceId(m.device) || typeof m.seq !== 'number' || !Number.isInteger(m.seq) || m.seq < 0 || !isStr(m.cid) || m.cid === '' || !isStr(m.title) || typeof m.complete !== 'boolean') {
    throw new ZipReadError('差分ファイルの概要の形が違います(書き出した端末の情報が読み取れません)');
  }
  const manifest: DiffManifest = {
    format: DIFF_FORMAT,
    version,
    exported_at: isStr(m.exported_at) ? m.exported_at : '',
    device: m.device,
    seq: m.seq,
    cid: m.cid,
    title: m.title,
    complete: m.complete,
    ...(Array.isArray(m.want) && m.want.every((x) => isDeviceId(x)) ? { want: m.want as string[] } : {}),
    ...(isObj(m.pairs) ? { pairs: Object.fromEntries(Object.entries(m.pairs).filter((e): e is [string, string] => isDeviceId(e[0]) && isStr(e[1]) && e[1] !== '')) } : {}),
    counts: isObj(m.counts) ? (m.counts as unknown as DiffManifest['counts']) : { notes: 0, relations: 0, deletions: 0, assets: 0, total: 0 },
    scope,
    ...(isPeerKind(m.peerKind) ? { peerKind: m.peerKind } : {}),
    ...(isValidPeerLabel(m.peerLabel) ? { peerLabel: m.peerLabel } : {}),
  };
  const c = await parse(CONTAINER, '差分ファイルの本体');
  if (!isObj(c) || !Array.isArray(c.notes)) throw new ZipReadError('差分ファイルの本体に、ノートの記載がありません');
  const dropped = { reserved: 0, relations: 0 };
  const notes: DiffNote[] = [];
  for (const n of c.notes) {
    if (!isObj(n) || !isStr(n.lid) || n.lid === '' || !isStr(n.title) || !isStr(n.archetype) || !isStr(n.body) || !(n.parentLid === null || isStr(n.parentLid))) {
      throw new ZipReadError('差分ファイルのノートに、読み取れない行があります');
    }
    if (isReservedSyncLid(n.lid)) {
      dropped.reserved++;
      continue;
    }
    // 親が system の lid のときはルートへ(親にできないので宛先なしと同じ扱い)
    notes.push({ lid: n.lid, title: n.title, archetype: n.archetype, parentLid: n.parentLid !== null && isReservedSyncLid(n.parentLid) ? null : n.parentLid, body: n.body });
  }
  const relations: DiffRelation[] = [];
  for (const r of Array.isArray(c.relations) ? c.relations : []) {
    if (!(isObj(r) && isStr(r.from) && isStr(r.to) && isStr(r.kind))) continue;
    if (isReservedSyncLid(r.from) || isReservedSyncLid(r.to)) {
      dropped.reserved++;
      continue;
    }
    if (!isSyncRelationKind(r.kind)) {
      dropped.relations++;
      continue;
    }
    relations.push({ from: r.from, to: r.to, kind: r.kind });
  }
  const tombstones: Tombstone[] = [];
  for (const t of Array.isArray(c.tombstones) ? c.tombstones : []) {
    if (isObj(t) && isStr(t.key) && keyIsReserved(t.key)) {
      dropped.reserved++;
      continue;
    }
    if (
      isObj(t) && isStr(t.key) && isObj(t.lastFp) && isStr(t.lastFp.content) && t.lastFp.content !== '' &&
      (t.lastFp.place === undefined || isStr(t.lastFp.place)) && isDeviceId(t.device) && typeof t.seq === 'number'
    ) {
      tombstones.push({
        key: t.key,
        lastFp: t.lastFp.place === undefined ? { content: t.lastFp.content } : { content: t.lastFp.content, place: t.lastFp.place },
        device: t.device,
        seq: t.seq,
        ...(isStr(t.deletedAt) ? { deletedAt: t.deletedAt } : {}),
      });
    }
  }
  // ── 取り消した版(#2374)。⚠ 欄が無い(古い版のファイル)なら `undefined` のまま
  let undone: Array<{ key: string; c: string }> | undefined;
  if (Array.isArray(c.undone)) {
    undone = [];
    for (const u of c.undone) {
      if (isObj(u) && isStr(u.key) && keyIsReserved(u.key)) {
        dropped.reserved++;
        continue;
      }
      if (isObj(u) && isStr(u.key) && u.key !== '' && isStr(u.c) && u.c !== '') undone.push({ key: u.key, c: u.c });
    }
  }
  // ── 戻した記録(#2363)。⚠ 欄が無い(古い版のファイル)なら `undefined` のまま
  let revivals: Array<{ key: string; device: string; seq: number }> | undefined;
  if (Array.isArray(c.revivals)) {
    revivals = [];
    for (const r of c.revivals) {
      if (isObj(r) && isStr(r.key) && keyIsReserved(r.key)) {
        dropped.reserved++;
        continue;
      }
      if (isObj(r) && isStr(r.key) && r.key !== '' && isDeviceId(r.device) && typeof r.seq === 'number' && Number.isInteger(r.seq) && r.seq >= 0) {
        revivals.push({ key: r.key, device: r.device, seq: r.seq });
      }
    }
  }
  const assets: DiffAssetMeta[] = [];
  for (const a of Array.isArray(c.assets) ? c.assets : []) {
    if (isObj(a) && isStr(a.key) && a.key !== '') {
      // 🔴 共有添付(`'blob'`)は正しい hash を持つ行だけ受ける(不正な字で保管先の名前を作らせない)。⚠ 受けない行は「足りない添付」の扱い
      const omitted = a.omitted === 'size-limit' ? 'size-limit' : a.omitted === 'blob' && isSha256Hex(a.hash) ? 'blob' : undefined;
      assets.push({
        key: a.key,
        mime: isStr(a.mime) ? a.mime : 'application/octet-stream',
        size: typeof a.size === 'number' ? a.size : 0,
        hash: isStr(a.hash) ? a.hash : null,
        ...(omitted === undefined ? {} : { omitted }),
      });
    }
  }
  // ── 色ラベル・ピン留め(バージョン 2 から)。⚠ 1 では `undefined` のまま(印を運ばないファイル)
  let labels: Array<{ lid: string; color: number }> | undefined;
  let pins: string[] | undefined;
  if (version >= 2) {
    if (!Array.isArray(c.labels) || !Array.isArray(c.pins)) throw new ZipReadError('差分ファイルの本体に、色ラベル・ピン留めの記載がありません');
    labels = [];
    const seenLab = new Set<string>();
    for (const x of c.labels) {
      if (!isObj(x) || !isStr(x.lid) || x.lid === '' || !isNoteLabelColor(x.color)) throw new ZipReadError('差分ファイルの色ラベルに、読み取れない行があります');
      if (isReservedSyncLid(x.lid)) {
        dropped.reserved++;
        continue;
      }
      if (seenLab.has(x.lid)) continue;
      seenLab.add(x.lid);
      labels.push({ lid: x.lid, color: x.color });
    }
    pins = [];
    const seenPin = new Set<string>();
    for (const x of c.pins) {
      if (!isStr(x) || x === '') throw new ZipReadError('差分ファイルのピン留めに、読み取れない行があります');
      if (isReservedSyncLid(x)) {
        dropped.reserved++;
        continue;
      }
      if (seenPin.has(x)) continue;
      seenPin.add(x);
      pins.push(x);
    }
  }
  const warnings: string[] = [];
  const assetSources = new Map<string, ReadableAssetSource>();
  for (const e of dir) {
    if (e.isDirectory || !e.name.startsWith(ASSET_PREFIX)) continue;
    const key = e.name.slice(ASSET_PREFIX.length);
    if (key === '' || key.includes('/')) {
      warnings.push('差分ファイルの添付の置き場に、想定外のファイルがあったので無視しました');
      continue;
    }
    if (assetSources.has(key)) throw new ZipReadError(`添付の ID が重複しています: ${key}`);
    assetSources.set(key, { zip, entry: e });
  }
  return {
    manifest,
    container: {
      notes,
      relations,
      tombstones,
      fingerprints: fpList(c.fingerprints, '指紋の一覧'),
      peerBase: fpList(c.peerBase ?? [], '相手の記録'),
      assets,
      ...(isObj(c.peerBases) ? { peerBases: peerBasesOf(c.peerBases) } : {}),
      ...(labels === undefined ? {} : { labels }),
      ...(pins === undefined ? {} : { pins }),
      ...(revivals === undefined ? {} : { revivals }),
      ...(undone === undefined ? {} : { undone }),
    },
    assetSources,
    warnings,
    dropped,
  };
}
