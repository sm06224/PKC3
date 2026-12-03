/** @vitest-environment node */
/**
 * 🔴 大型添付の直送パック(#2152 段 3-案 A)── 書く → 読むの往復・形の違う zip を断る・取り込みの判断(スキップ・照合)。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ZipWriter } from '../../../src/features/export/zip-writer';
import {
  applyAssetPack,
  ASSET_PACK_FORMAT,
  ASSET_PACK_SUFFIX,
  isAssetPackManifest,
  isAssetPackName,
  isSafeAssetKey,
  readAssetPack,
  writeAssetPack,
} from '../../../src/features/sync/asset-pack';
import { peekZipFormat } from '../../../src/features/import/pkc2-package';
import { isBackupFileName } from '../../../src/features/export/archive-kind';

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const sha256Hex = async (blob: Blob): Promise<string> => sha(new Uint8Array(await blob.arrayBuffer()));
const bytes = (n: number, fill: number): Uint8Array<ArrayBuffer> => new Uint8Array(n).fill(fill);

async function zipOf(files: Record<string, string | Uint8Array<ArrayBuffer>>): Promise<Blob> {
  const w = new ZipWriter();
  for (const [name, v] of Object.entries(files)) await w.add(name, [typeof v === 'string' ? v : new Blob([v])]);
  return w.finish();
}
const manifest = (assets: unknown[], over: Record<string, unknown> = {}): string =>
  JSON.stringify({ format: ASSET_PACK_FORMAT, version: 1, exported_at: '2026-12-03T00:00:00.000Z', counts: { assets: assets.length, bytes: 0 }, assets, ...over });

describe('名前', () => {
  it('二重拡張子 .pkc3-assets.zip / 落としたら取り込みの道へ', () => {
    expect(ASSET_PACK_SUFFIX).toBe('.pkc3-assets.zip');
    expect(isAssetPackName('動画-20261203.PKC3-ASSETS.ZIP')).toBe(true);
    expect(isAssetPackName('x.pkc3-diff.zip')).toBe(false);
    expect(isBackupFileName('動画-20261203.pkc3-assets.zip')).toBe(true);
  });
  it('key の字: パストラバーサル・区切り・空は断る', () => {
    for (const k of ['ast-1', 'a.b_c-D', 'x'.repeat(200)]) expect(isSafeAssetKey(k), k).toBe(true);
    for (const k of ['', '.', '..', '../x', 'a/b', 'a\\b', '日本語', 'x'.repeat(201), 3]) expect(isSafeAssetKey(k), String(k)).toBe(false);
  });
});

describe('書く → 読む(往復)', () => {
  it('実体と目録が往復し、manifest.format で見分けられる・大きさは実体に合わせる', async () => {
    const a = bytes(3000, 7);
    const b = bytes(10, 9);
    const blobs = new Map<string, Blob>([['ast-a', new Blob([a])], ['ast-b', new Blob([b])]]);
    const out = await writeAssetPack({
      exportedAt: '2026-12-03T00:00:00.000Z',
      assets: [
        { key: 'ast-a', mime: 'video/mp4', size: 1, hash: sha(a) },
        { key: 'ast-b', mime: 'image/png', size: 10, hash: null },
        { key: 'ast-a', mime: 'video/mp4', size: 1, hash: sha(a) }, // 重複は 1 件
        { key: 'ast-gone', mime: 'image/png', size: 5, hash: null }, // 実体が無い
        { key: '../evil', mime: 'image/png', size: 5, hash: null }, // 使えない名前
      ],
      getAssetBlob: async (k) => blobs.get(k) ?? null,
    });
    expect(out.counts).toEqual({ assets: 2, bytes: 3010 });
    expect(out.missing).toEqual(['ast-gone', '../evil']);
    expect(await peekZipFormat(out.blob)).toBe(ASSET_PACK_FORMAT);
    const pack = await readAssetPack(out.blob);
    expect(pack.manifest.assets).toEqual([
      { key: 'ast-a', mime: 'video/mp4', size: 3000, hash: sha(a) },
      { key: 'ast-b', mime: 'image/png', size: 10, hash: null },
    ]);
    expect([...pack.sources.keys()]).toEqual(['ast-a', 'ast-b']);
    expect(pack.absent).toEqual([]);
  });
});

describe('形の違う zip を断る', () => {
  const ok = { key: 'ast-a', mime: 'image/png', size: 3, hash: null };
  it('パストラバーサル(目録の key)', async () => {
    const z = await zipOf({ 'manifest.json': manifest([{ ...ok, key: '../../x' }]), 'assets/ast-a': bytes(3, 1) });
    await expect(readAssetPack(z)).rejects.toThrow('内容一覧の形が違います');
  });
  it('パストラバーサル(zip の中の置き場)', async () => {
    const z = await zipOf({ 'manifest.json': manifest([ok]), 'assets/ast-a': bytes(3, 1), 'assets/../x': bytes(1, 1) });
    await expect(readAssetPack(z)).rejects.toThrow('想定外の場所');
    const z2 = await zipOf({ 'manifest.json': manifest([ok]), 'assets/ast-a': bytes(3, 1), 'other/x': bytes(1, 1) });
    await expect(readAssetPack(z2)).rejects.toThrow('想定外の場所');
  });
  it('目録の重複 key', async () => {
    const z = await zipOf({ 'manifest.json': manifest([ok, ok]), 'assets/ast-a': bytes(3, 1) });
    await expect(readAssetPack(z)).rejects.toThrow('内容一覧の形が違います');
  });
  it('zip の中で同じ添付が 2 回(後勝ちで片方を黙って捨てない)', async () => {
    // ⚠ ZipWriter は同じ名前を書かない ── 同じ長さの別名で書き、名前の字だけを書き換えて作る(store なので CRC は中身だけ)
    const raw = new Uint8Array(await (await zipOf({ 'manifest.json': manifest([ok]), 'assets/ast-a': bytes(3, 1), 'assets/ast-z': bytes(3, 2) })).arrayBuffer());
    const from = new TextEncoder().encode('assets/ast-z');
    const to = new TextEncoder().encode('assets/ast-a');
    let patched = 0;
    for (let i = 0; i + from.length <= raw.length; i++) {
      if (from.every((b, j) => raw[i + j] === b)) {
        raw.set(to, i);
        patched++;
      }
    }
    expect(patched, '前提: ローカルヘッダと中央ディレクトリの 2 か所を書き換えた').toBe(2);
    await expect(readAssetPack(new Blob([raw]))).rejects.toThrow('重複');
  });
  it('目録に無い実体', async () => {
    const z = await zipOf({ 'manifest.json': manifest([ok]), 'assets/ast-a': bytes(3, 1), 'assets/ast-x': bytes(3, 1) });
    await expect(readAssetPack(z)).rejects.toThrow('内容一覧に無い添付');
  });
  it('不正な manifest(format・版・JSON・数の食い違い・hash の形・無い)', async () => {
    await expect(readAssetPack(await zipOf({ 'manifest.json': manifest([ok], { format: 'pkc3-diff' }) }))).rejects.toThrow('添付のパックではありません');
    await expect(readAssetPack(await zipOf({ 'manifest.json': manifest([ok], { version: 2 }) }))).rejects.toThrow('バージョン');
    await expect(readAssetPack(await zipOf({ 'manifest.json': '{not json' }))).rejects.toThrow('JSON');
    await expect(readAssetPack(await zipOf({ 'manifest.json': manifest([ok], { counts: { assets: 5, bytes: 0 } }) }))).rejects.toThrow('内容一覧の形');
    await expect(readAssetPack(await zipOf({ 'manifest.json': manifest([{ ...ok, hash: 'XYZ' }]) }))).rejects.toThrow('内容一覧の形');
    await expect(readAssetPack(await zipOf({ 'manifest.json': manifest([{ ...ok, size: -1 }]) }))).rejects.toThrow('内容一覧の形');
    await expect(readAssetPack(await zipOf({ 'assets/ast-a': bytes(3, 1) }))).rejects.toThrow('内容一覧(manifest.json)が入っていません');
  });
  it('壊れた zip', async () => {
    await expect(readAssetPack(new Blob([bytes(100, 3)]))).rejects.toThrow();
  });
  it('isAssetPackManifest は正しい形だけ真', () => {
    expect(isAssetPackManifest(JSON.parse(manifest([ok])))).toBe(true);
    expect(isAssetPackManifest(JSON.parse(manifest([ok, { ...ok, key: 'ast-b' }])))).toBe(true);
    expect(isAssetPackManifest(null)).toBe(false);
    expect(isAssetPackManifest(JSON.parse(manifest([ok, ok])))).toBe(false);
  });
});

describe('取り込みの判断(applyAssetPack)', () => {
  it('手元にある物はスキップ・無い物は照合して置く・改ざんは置かない・中身の無い物は missing', async () => {
    const good = bytes(20, 1);
    const tampered = bytes(20, 2);
    const nohash = bytes(8, 3);
    const z = await zipOf({
      'manifest.json': manifest([
        { key: 'ast-have', mime: 'image/png', size: 20, hash: sha(good) },
        { key: 'ast-good', mime: 'image/png', size: 20, hash: sha(good) },
        { key: 'ast-bad', mime: 'image/png', size: 20, hash: sha(good) },
        { key: 'ast-nohash', mime: 'video/mp4', size: 8, hash: null },
        { key: 'ast-short', mime: 'video/mp4', size: 99, hash: null },
        { key: 'ast-absent', mime: 'video/mp4', size: 1, hash: null },
      ]),
      'assets/ast-have': good,
      'assets/ast-good': good,
      'assets/ast-bad': tampered,
      'assets/ast-nohash': nohash,
      'assets/ast-short': nohash,
    });
    const pack = await readAssetPack(z);
    const put: string[] = [];
    const r = await applyAssetPack(pack, { stored: new Set(['ast-have']), sha256Hex, put: async (m) => void put.push(m.key) });
    expect(r.added).toEqual(['ast-good', 'ast-nohash']);
    expect(r.existing).toEqual(['ast-have']);
    expect(r.bad).toEqual(['ast-bad', 'ast-short']);
    expect(r.missing).toEqual(['ast-absent']);
    expect(put).toEqual(['ast-good', 'ast-nohash']);
  });
});
