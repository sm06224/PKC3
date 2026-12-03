/**
 * 🔴 **大型添付の直送パック(`*.pkc3-assets.zip`)の形と読み書き**(#2152 段 3-案 A)。
 *
 * 同期の差分ファイルから上限で省いた添付(`omitted: 'size-limit'`)の実体を、R2 などの保管先を通さずに
 * AirDrop・共有シート・USB で端末から端末へ直接渡すための zip。**添付の実体だけ**を運び、ノートの本文は運ばない。
 *
 * ## 中身
 * - `manifest.json`: `{ format: 'pkc3-assets', version: 1, exported_at, counts: { assets, bytes }, assets: DiffAssetMeta[] }`
 * - `assets/<key>`: 添付の生バイト(store 固定の zip。Blob をそのまま積む)
 *
 * ## 取り込みの約束
 * - **ノートの本文は 1 文字も書き換えない**(添付の置き場に足すだけ ── 競合は起きない)。
 * - すでに手元にある添付(同じ key)は**上書きしない**(スキップ)。
 * - 目録に hash があれば **必ず SHA-256 を照合**し、合わない物は置かない。hash の無い物は大きさだけでも合わせる。
 * - 形の違う zip は必ず断る(部分的に読めた気にさせない): format・版・目録の行・重複 key・`assets/` 以外への書き込み
 *   (パストラバーサル)・目録と中身の食い違い。
 *
 * ⚠ pure module(Blob / zip は browser 標準の物だけ。`diff-file.ts` と同じ層)。SHA-256 は呼び手が渡す。
 */
import { ZipWriter } from '../export/zip-writer';
import { readZipDirectory, readZipText, readAssetSource, unwrapSingleTopDir, ZipReadError, type ReadableAssetSource, type ZipEntry } from '../import/zip-reader';
import { isTooLargeToRead } from '../import/too-large';
import type { DiffAssetMeta } from './diff-file';
import { ASSET_PACK_ARCHIVE_SUFFIX } from '../export/archive-kind';

export const ASSET_PACK_FORMAT = 'pkc3-assets';
export const ASSET_PACK_VERSION = 1;
/** 名前の末尾(二重拡張子で中身の型を言う)。 */
export const ASSET_PACK_SUFFIX = ASSET_PACK_ARCHIVE_SUFFIX;
/** 1 つのパックに入れられる添付の数の上限(壊れた・悪意ある目録で画面を止めない)。 */
export const ASSET_PACK_MAX_ASSETS = 100_000;
const MANIFEST = 'manifest.json';
const ASSET_PREFIX = 'assets/';

export interface AssetPackManifest {
  format: typeof ASSET_PACK_FORMAT;
  version: number;
  exported_at: string;
  counts: { assets: number; bytes: number };
  assets: DiffAssetMeta[];
}

/** 名前で直送パックと分かるか(表示・案内用。⚠ 取り込みの判定は `peekZipFormat` の manifest.format)。 */
export function isAssetPackName(name: string): boolean {
  return name.toLowerCase().endsWith(ASSET_PACK_SUFFIX);
}

/**
 * 🔴 **添付の key として受けてよい字か**(パストラバーサルを断る 1 か所)。`asset:<key>` の字の規則
 * (`[A-Za-z0-9_.-]+`)に収まり、`.` / `..` だけの名前でない物。
 */
export function isSafeAssetKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && key.length <= 200 && /^[A-Za-z0-9_.-]+$/u.test(key) && key !== '.' && key !== '..';
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/u.test(v);
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** 1 行の目録を確かめる(読めなければ `null`)。 */
function cleanMeta(v: unknown): DiffAssetMeta | null {
  if (!isObj(v) || !isSafeAssetKey(v.key) || !isSize(v.size)) return null;
  if (!(v.hash === null || v.hash === undefined || isHash(v.hash))) return null;
  if (v.mime !== undefined && typeof v.mime !== 'string') return null;
  return { key: v.key, mime: typeof v.mime === 'string' && v.mime !== '' ? v.mime : 'application/octet-stream', size: v.size, hash: isHash(v.hash) ? v.hash : null };
}

/** 🔴 **直送パックの目録か**(形を確かめる 1 か所。重複 key・パストラバーサル・壊れた行は偽)。 */
export function isAssetPackManifest(v: unknown): v is AssetPackManifest {
  if (!isObj(v) || v.format !== ASSET_PACK_FORMAT || v.version !== ASSET_PACK_VERSION) return false;
  if (typeof v.exported_at !== 'string' || !isObj(v.counts) || !isSize(v.counts.assets) || !isSize(v.counts.bytes)) return false;
  if (!Array.isArray(v.assets) || v.assets.length > ASSET_PACK_MAX_ASSETS || v.assets.length !== v.counts.assets) return false;
  const seen = new Set<string>();
  for (const a of v.assets) {
    const m = cleanMeta(a);
    if (m === null || seen.has(m.key)) return false;
    seen.add(m.key);
  }
  return true;
}

export interface AssetPackWriteInput {
  exportedAt: string;
  /** 入れる添付の目録(重複 key は先の 1 件だけ)。 */
  assets: readonly DiffAssetMeta[];
  /** 実体を引く(Blob をそのまま積む。無ければ `null` = 入れられなかった添付)。 */
  getAssetBlob(key: string): Promise<Blob | null>;
}

/** 直送パックを書く。戻り = zip と、実体が見つからず入れられなかった添付の key。⚠ 目録に無い key は書かない。 */
export async function writeAssetPack(input: AssetPackWriteInput): Promise<{ blob: Blob; counts: { assets: number; bytes: number }; missing: string[] }> {
  const w = new ZipWriter();
  const written: DiffAssetMeta[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  for (const a of input.assets) {
    if (seen.has(a.key)) continue;
    seen.add(a.key);
    if (!isSafeAssetKey(a.key)) {
      missing.push(a.key);
      continue;
    }
    const blob = await input.getAssetBlob(a.key);
    if (blob === null) {
      missing.push(a.key);
      continue;
    }
    // ⚠ 目録の大きさは実体に合わせる(受け手が大きさで照合する)
    const meta: DiffAssetMeta = { key: a.key, mime: a.mime || 'application/octet-stream', size: blob.size, hash: isHash(a.hash) ? a.hash : null };
    await w.add(`${ASSET_PREFIX}${a.key}`, [blob]); // Blob をそのまま(コピーしない)
    written.push(meta);
    bytes += blob.size;
  }
  const manifest: AssetPackManifest = { format: ASSET_PACK_FORMAT, version: ASSET_PACK_VERSION, exported_at: input.exportedAt, counts: { assets: written.length, bytes }, assets: written };
  await w.add(MANIFEST, [JSON.stringify(manifest)]);
  return { blob: w.finish(), counts: manifest.counts, missing };
}

export interface AssetPack {
  manifest: AssetPackManifest;
  /** 目録の各 key の在り処(目録にあって zip に無い物は入らない)。 */
  sources: Map<string, ReadableAssetSource>;
  /** 目録にあるのに実体が入っていない key。 */
  absent: string[];
}

/** 直送パックを読む。⚠ 形が違えば必ず throw(`ZipReadError`)。 */
export async function readAssetPack(zip: Blob): Promise<AssetPack> {
  const dir = unwrapSingleTopDir(await readZipDirectory(zip)).entries;
  const heads = dir.filter((e) => e.name === MANIFEST);
  if (heads.length !== 1) throw new ZipReadError(`添付のパックの内容一覧(manifest.json)が${heads.length === 0 ? '入っていません' : ` ${heads.length} 個あります`}(この zip は読み取れません)`);
  let raw: unknown;
  try {
    raw = JSON.parse(await readZipText(zip, heads[0]!)) as unknown;
  } catch (e) {
    if (e instanceof ZipReadError || isTooLargeToRead(e)) throw e;
    throw new ZipReadError('添付のパックの内容一覧を読み取れません(JSON として読めません)');
  }
  if (!isObj(raw) || raw.format !== ASSET_PACK_FORMAT) throw new ZipReadError('PKC3 の添付のパックではありません');
  if (raw.version !== ASSET_PACK_VERSION) {
    throw new ZipReadError(`この PKC3 が読める添付のパックのバージョンは ${ASSET_PACK_VERSION} です(このファイルは ${String(raw.version)}。PKC3 を新しくしてください)`);
  }
  if (!isAssetPackManifest(raw)) throw new ZipReadError('添付のパックの内容一覧の形が違います(読み取れない行・重複した添付・使えない名前があります)');
  const manifest: AssetPackManifest = {
    format: ASSET_PACK_FORMAT,
    version: ASSET_PACK_VERSION,
    exported_at: raw.exported_at,
    counts: { assets: raw.counts.assets, bytes: raw.counts.bytes },
    assets: raw.assets.map((a) => cleanMeta(a)!),
  };
  const byName = new Map<string, ZipEntry>();
  for (const e of dir) {
    if (e.isDirectory || e.name === MANIFEST) continue;
    // 🔴 `assets/<key>` 以外の置き場・使えない名前(`../` を含む等)は断る(取り込みで想定外の場所を読まない)
    if (!e.name.startsWith(ASSET_PREFIX) || !isSafeAssetKey(e.name.slice(ASSET_PREFIX.length))) {
      throw new ZipReadError(`添付のパックに、想定外の場所のファイルがあります: ${e.name.slice(0, 80)}`);
    }
    const key = e.name.slice(ASSET_PREFIX.length);
    if (byName.has(key)) throw new ZipReadError(`添付の ID が重複しています: ${key}`);
    byName.set(key, e);
  }
  const sources = new Map<string, ReadableAssetSource>();
  const absent: string[] = [];
  const listed = new Set(manifest.assets.map((a) => a.key));
  for (const key of byName.keys()) if (!listed.has(key)) throw new ZipReadError(`添付のパックに、内容一覧に無い添付があります: ${key}`);
  for (const a of manifest.assets) {
    const e = byName.get(a.key);
    if (e === undefined) {
      absent.push(a.key);
      continue;
    }
    sources.set(a.key, { zip, entry: e });
  }
  return { manifest, sources, absent };
}

export interface AssetPackApplyDeps {
  /** すでに手元にある添付の key。 */
  stored: ReadonlySet<string>;
  sha256Hex(blob: Blob): Promise<string>;
  /** 置く(実体と目録)。 */
  put(meta: DiffAssetMeta, blob: Blob): Promise<void>;
}

export interface AssetPackApplyResult {
  added: string[];
  /** すでに手元にあったので置かなかった。 */
  existing: string[];
  /** 内容が目録の hash・大きさと合わず置かなかった。 */
  bad: string[];
  /** 目録にあるのに中身が無い・読めなかった。 */
  missing: string[];
}

/**
 * 🔴 **パックの添付を手元へ置く**(判断はここ。置く口は呼び手)。手元にある物はスキップ、hash・大きさが合わない物は置かない。
 * ⚠ 1 件ずつ読んで置く(全部をヒープに載せない)。
 */
export async function applyAssetPack(pack: AssetPack, deps: AssetPackApplyDeps): Promise<AssetPackApplyResult> {
  const out: AssetPackApplyResult = { added: [], existing: [], bad: [], missing: [...pack.absent] };
  for (const meta of pack.manifest.assets) {
    const src = pack.sources.get(meta.key);
    if (src === undefined) continue; // absent(上で数えた)
    if (deps.stored.has(meta.key)) {
      out.existing.push(meta.key);
      continue;
    }
    let blob: Blob;
    try {
      blob = await readAssetSource(src);
    } catch {
      out.missing.push(meta.key);
      continue;
    }
    if (blob.size !== meta.size) {
      out.bad.push(meta.key);
      continue;
    }
    if (meta.hash !== null && (await deps.sha256Hex(blob)) !== meta.hash) {
      out.bad.push(meta.key);
      continue;
    }
    await deps.put(meta, blob);
    out.added.push(meta.key);
  }
  return out;
}
