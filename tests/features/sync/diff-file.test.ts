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
