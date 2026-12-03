/** @vitest-environment node */
import { describe, expect, it } from 'vitest';
import { readDiffZip, writeDiffZip, type DiffManifest } from '../../../src/features/sync/diff-file';
import { ZipWriter } from '../../../src/features/export/zip-writer';

const D = '0011223344556677';

async function write(extra: Partial<DiffManifest> = {}): Promise<Blob> {
  async function* notes() {
    yield { lid: 'n1', title: 'メモ', archetype: 'text', parentLid: null, body: '本文' };
  }
  const out = await writeDiffZip({
    manifest: { exported_at: '2026-12-02T00:00:00Z', device: D, seq: 1, cid: 'c', title: 'ws', complete: true, ...extra },
    notes: notes(),
    relations: [],
    tombstones: [],
    fingerprints: [],
    peerBase: [],
    labels: [],
    pins: [],
    assets: () => [],
    getAssetBlob: async () => null,
  });
  return out.blob;
}

async function rawManifest(m: Record<string, unknown>): Promise<Blob> {
  const w = new ZipWriter();
  await w.add('manifest.json', [JSON.stringify({ format: 'pkc3-diff', version: 2, exported_at: '', device: D, seq: 1, cid: 'c', title: 'ws', complete: true, ...m })]);
  await w.add('container.json', [JSON.stringify({ notes: [], relations: [], tombstones: [], fingerprints: [], peerBase: [], assets: [], labels: [], pins: [] })]);
  return w.finish();
}

describe('差分ファイルの書き手の名乗り(#2119 C)', () => {
  it('peerKind / peerLabel を書いて読める(版は上げない)', async () => {
    const f = await readDiffZip(await write({ peerKind: 'ai', peerLabel: 'Claude CLI' }));
    expect(f.manifest.peerKind).toBe('ai');
    expect(f.manifest.peerLabel).toBe('Claude CLI');
    expect(f.manifest.version).toBe(2);
  });

  it('後方互換: 名乗りの無い従来のファイルはそのまま読め、名乗りは付かない', async () => {
    const f = await readDiffZip(await write());
    expect(f.manifest.peerKind).toBeUndefined();
    expect(f.manifest.peerLabel).toBeUndefined();
    expect(f.container.notes.map((n) => n.lid)).toEqual(['n1']);
    const g = await readDiffZip(await rawManifest({}));
    expect('peerKind' in g.manifest).toBe(false);
  });

  it.each([
    [{ peerKind: 'robot' }, 'peerKind'],
    [{ peerKind: 1 }, 'peerKind'],
    [{ peerKind: null }, 'peerKind'],
    [{ peerLabel: '' }, 'peerLabel'],
    [{ peerLabel: 'a'.repeat(41) }, 'peerLabel'],
    [{ peerLabel: 'Claude\u0000CLI' }, 'peerLabel'],
    [{ peerLabel: 'Claude\u202eCLI' }, 'peerLabel'],
    [{ peerLabel: ['x'] }, 'peerLabel'],
  ])('不正な名乗りは断る %#', async (m, word) => {
    await expect(readDiffZip(await rawManifest(m))).rejects.toThrow(word);
  });

  it('human の名乗り・40 字ちょうどは読める', async () => {
    const f = await readDiffZip(await rawManifest({ peerKind: 'human', peerLabel: 'あ'.repeat(40) }));
    expect(f.manifest.peerKind).toBe('human');
    expect(f.manifest.peerLabel).toBe('あ'.repeat(40));
  });
});

describe('🔴 共有添付(omitted: blob。#2152 段 2)', () => {
  const H = 'ab'.repeat(32);
  async function withAssets(assets: Array<Record<string, unknown>>, getAssetBlob: (k: string) => Promise<Blob | null> = async () => new Blob(['x'])): Promise<{ blob: Blob; read: string[] }> {
    const read: string[] = [];
    async function* notes() {
      yield { lid: 'n1', title: 'メモ', archetype: 'text', parentLid: null, body: '![a](asset:ast-big) ![b](asset:ast-small)' };
    }
    const out = await writeDiffZip({
      manifest: { exported_at: '', device: D, seq: 1, cid: 'c', title: 'ws', complete: true },
      notes: notes(),
      relations: [],
      tombstones: [],
      fingerprints: [],
      peerBase: [],
      labels: [],
      pins: [],
      assets: () => assets as never,
      getAssetBlob: async (k) => (read.push(k), getAssetBlob(k)),
    });
    return { blob: out.blob, read };
  }
  it('往復する・実体は ZIP に入らない・getAssetBlob を呼ばない・版は上げない', async () => {
    const { blob, read } = await withAssets([
      { key: 'ast-big', mime: 'video/mp4', size: 200000, hash: H, omitted: 'blob' },
      { key: 'ast-small', mime: 'image/png', size: 1, hash: null },
    ]);
    expect(read, '共有添付の実体を読んだ').toEqual(['ast-small']);
    const f = await readDiffZip(blob);
    expect(f.manifest.version).toBe(2);
    expect(f.container.assets.find((a) => a.key === 'ast-big')).toEqual({ key: 'ast-big', mime: 'video/mp4', size: 200000, hash: H, omitted: 'blob' });
    expect(f.container.assets.find((a) => a.key === 'ast-small')?.omitted).toBeUndefined();
    expect([...f.assetSources.keys()], 'ZIP の中の実体').toEqual(['ast-small']);
    expect(f.manifest.counts.assets).toBe(1);
  });
  it('書く側: 不正な hash の共有添付は書かない(throw)', async () => {
    await expect(withAssets([{ key: 'ast-big', mime: 'x', size: 9, hash: 'AB'.repeat(32), omitted: 'blob' }])).rejects.toThrow('hash');
    await expect(withAssets([{ key: 'ast-big', mime: 'x', size: 9, hash: null, omitted: 'blob' }])).rejects.toThrow('hash');
  });
  it('🔴 読む側: 不正な hash の omitted: blob は受けない(足りない添付の扱いへ)/ size-limit は今までどおり', async () => {
    const w = new ZipWriter();
    await w.add('manifest.json', [JSON.stringify({ format: 'pkc3-diff', version: 2, exported_at: '', device: D, seq: 1, cid: 'c', title: 'ws', complete: true })]);
    const assets = [
      { key: 'a1', size: 1, hash: '../../keyring.json', omitted: 'blob' },
      { key: 'a2', size: 1, hash: H.toUpperCase(), omitted: 'blob' },
      { key: 'a3', size: 1, omitted: 'blob' },
      { key: 'a4', size: 1, hash: H, omitted: 'blob' },
      { key: 'a5', size: 1, hash: H, omitted: 'other' },
      { key: 'a6', size: 1, hash: null, omitted: 'size-limit' },
    ];
    await w.add('container.json', [JSON.stringify({ notes: [], relations: [], tombstones: [], fingerprints: [], peerBase: [], assets, labels: [], pins: [] })]);
    const f = await readDiffZip(w.finish());
    expect(f.container.assets.map((a) => [a.key, a.omitted])).toEqual([
      ['a1', undefined],
      ['a2', undefined],
      ['a3', undefined],
      ['a4', 'blob'],
      ['a5', undefined],
      ['a6', 'size-limit'],
    ]);
  });
});
