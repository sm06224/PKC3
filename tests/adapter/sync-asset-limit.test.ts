/** @vitest-environment node */
/**
 * 🔴 **同期に含める添付の上限と直送パック(#2152 段 1 + 段 3-案 A)を、実物の worker(2 台)で通す**。
 *
 * - 上限を超える添付は `getAssetBlob` を**一度も呼ばない**(メモリに載せない)・目録と本文の参照は残る。
 * - 受け手は「足りない添付」ではなく「サイズ上限により省かれた添付」として案内する。
 * - 直送パック: 不足だけを置く・既存は上書きしない・SHA-256 が合わない物は置かない・本文は 1 文字も変えない。
 * 空振り防止: 対照群(上限なし・上限以下の添付)を同じ回で並べ、差が出ることを数で見る。
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSyncDiff, exportSyncDiff, importSyncDiff } from '../../src/adapter/ui/actions/sync-diff';
import { assetPackTargets, exportAssetPack, importAssetPack, ASSET_PACK_NONE_TEXT, type SyncAssetsDeps } from '../../src/adapter/ui/actions/sync-assets';
import { readDiffZip } from '../../src/features/sync/diff-file';
import { readAssetPack, writeAssetPack } from '../../src/features/sync/asset-pack';
import type { SyncAssetLimit } from '../../src/features/sync/asset-limit';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

const MB = 1024 * 1024;
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const devices: SyncDevice[] = [];
async function dev(name: string): Promise<SyncDevice> {
  const d = await spawnDevice(name);
  devices.push(d);
  await d.setEnabled(true);
  return d;
}
afterEach(async () => {
  for (const d of devices.splice(0)) await d.close().catch(() => undefined);
});
const body = async (d: SyncDevice, lid: string): Promise<string | null> => (await d.request({ op: 'getBodies', cid: d.cid, lids: [lid] }))[0]?.body ?? null;
const lastReport = (d: SyncDevice): string => (d.reports[d.reports.length - 1] ?? []).join('\n');

/** 大きさ `size` の添付を置いて登録する(中身は fill の繰り返し)。 */
async function addAsset(d: SyncDevice, key: string, size: number, fill: number, mime = 'video/mp4'): Promise<Uint8Array<ArrayBuffer>> {
  const b = new Uint8Array(size).fill(fill);
  d.blobs.set(key, new Blob([b], { type: mime }));
  await d.request({ op: 'putAssetMeta', cid: d.cid, meta: { key, mime, size, hash: sha(b) } });
  return b;
}

/** `getAssetBlob` を呼んだ key を数える deps。 */
function counted(d: SyncDevice, limit: SyncAssetLimit): { deps: ReturnType<SyncDevice['deps']>; read: string[] } {
  const read: string[] = [];
  const deps = d.deps({
    assetLimit: () => limit,
    getAssetBlob: async (k) => {
      read.push(k);
      return d.blobs.get(k) ?? null;
    },
  });
  return { deps, read };
}

function assetDeps(d: SyncDevice, limit: SyncAssetLimit, out: { delivered: Array<{ name: string; blob: Blob }>; notes: string[]; reports: string[][]; problems: string[]; refreshed: string[][] }): SyncAssetsDeps {
  return {
    cid: d.cid,
    title: () => `ワークスペース${d.name}`,
    request: d.request as SyncAssetsDeps['request'],
    settle: async () => {},
    assetLimit: () => limit,
    getAssetBlob: async (k) => d.blobs.get(k) ?? null,
    listStoredBlobKeys: async () => new Set(d.blobs.keys()),
    putBlob: async (k, b) => void d.blobs.set(k, b),
    sha256Hex: async (b) => sha(new Uint8Array(await b.arrayBuffer())),
    deliver: async (name, blob) => {
      out.delivered.push({ name, blob });
      return 'downloaded';
    },
    notify: (m) => void out.notes.push(m),
    report: (_t, lines) => void out.reports.push([...lines]),
    reportProblem: (m) => void out.problems.push(m),
    refreshAssets: (keys) => void out.refreshed.push([...keys]),
    now: () => new Date('2026-12-03T09:00:00'),
  };
}
const sink = () => ({ delivered: [] as Array<{ name: string; blob: Blob }>, notes: [] as string[], reports: [] as string[][], problems: [] as string[], refreshed: [] as string[][] });

describe('書き出し: 上限を超える添付は実体を読まない', () => {
  it('上限 1 MB: 大型添付の getAssetBlob は 0 回・目録は omitted 付きで残る・小さい添付は入る(対照)', async () => {
    const a = await dev('A');
    await addAsset(a, 'ast-big', MB + 1, 1);
    await addAsset(a, 'ast-small', MB, 2, 'image/png'); // ちょうど上限 = 入る
    await a.put('n1', '動画と絵', '![動画](asset:ast-big)\n\n![絵](asset:ast-small)');
    const { deps, read } = counted(a, MB);
    const built = await buildSyncDiff(deps, { kind: 'download', all: true });
    if (built.skipped) throw new Error('skipped');
    expect(read, '上限を超える添付の実体を読んだ').toEqual(['ast-small']);
    expect(built.skippedLargeAssets).toBe(1);
    expect(built.skippedLargeBytes).toBe(MB + 1);
    expect(built.assetBytes).toBe(MB);
    expect(built.counts.assets).toBe(1);
    const diff = await readDiffZip(built.blob);
    expect(diff.container.assets.find((x) => x.key === 'ast-big')).toMatchObject({ omitted: 'size-limit', size: MB + 1 });
    expect(diff.container.assets.find((x) => x.key === 'ast-small')?.omitted).toBeUndefined();
    expect([...diff.assetSources.keys()]).toEqual(['ast-small']);
    expect(diff.container.notes[0]?.body).toContain('asset:ast-big');
  });
  it('対照: 制限なし(既定 = assetLimit 省略)は今までどおり全部読む・omitted を書かない', async () => {
    const a = await dev('A');
    await addAsset(a, 'ast-big', MB + 1, 1);
    await a.put('n1', '動画', '![動画](asset:ast-big)');
    const read: string[] = [];
    const built = await buildSyncDiff(a.deps({ getAssetBlob: async (k) => (read.push(k), a.blobs.get(k) ?? null) }), { kind: 'download', all: true });
    if (built.skipped) throw new Error('skipped');
    expect(read).toEqual(['ast-big']);
    expect(built.skippedLargeAssets).toBe(0);
    const diff = await readDiffZip(built.blob);
    expect(diff.container.assets[0]?.omitted).toBeUndefined();
  });
  it('上限 0 = 添付を入れない: 大きさ 1 バイトでも読まない', async () => {
    const a = await dev('A');
    await addAsset(a, 'ast-tiny', 1, 1, 'image/png');
    await a.put('n1', '小さい絵', '![絵](asset:ast-tiny)');
    const { deps, read } = counted(a, 0);
    const built = await buildSyncDiff(deps, { kind: 'download', all: true });
    if (built.skipped) throw new Error('skipped');
    expect(read).toEqual([]);
    expect(built.skippedLargeAssets).toBe(1);
  });
  it('同期フォルダの要約: 上限を変えると要約が変わる(次の回で書き直す)/ 制限なしは要約を変えない', async () => {
    const a = await dev('A');
    await a.put('n1', 'メモ', '本文');
    const target = { kind: 'folder' as const, others: ['0123456789abcdef'], wantedBy: [], want: [], ownFilePresent: false, lastKey: null };
    const k0 = await buildSyncDiff(a.deps(), target);
    const kNull = await buildSyncDiff(a.deps({ assetLimit: () => null }), target);
    const k1 = await buildSyncDiff(a.deps({ assetLimit: () => MB }), target);
    expect(kNull.key).toBe(k0.key);
    expect(k1.key).not.toBe(k0.key);
    expect(k1.key).toContain('alim:');
  });
  it('書き出しの結果に、省いた添付の件数と合計を言う', async () => {
    const a = await dev('A');
    await addAsset(a, 'ast-big', 2 * MB, 1);
    await a.put('n1', '動画', '![動画](asset:ast-big)');
    await exportSyncDiff(a.deps({ assetLimit: () => MB }), { all: true });
    expect(lastReport(a)).toContain('実体を入れずに省いた添付: 1 件(合計 2.0 MB)');
  });
});

describe('取り込み: 上限で省かれた添付の案内 → 直送パックで復旧', () => {
  it('「足りない添付」ではなく「サイズ上限により省かれた添付」と言う・本文の参照は残る → パックで復元・本文は不変', async () => {
    const a = await dev('A');
    const b = await dev('B');
    const big = await addAsset(a, 'ast-big', 2 * MB, 5);
    await addAsset(a, 'ast-small', 10, 6, 'image/png');
    await a.put('n1', '動画つき', '![動画](asset:ast-big)\n\n![絵](asset:ast-small)');
    a.lastDiff = null;
    await exportSyncDiff(a.deps({ assetLimit: () => MB }), { all: true });
    const r = await importSyncDiff(b.deps(), a.lastDiff!.blob, a.lastDiff!.name);
    expect(r.ok).toBe(true);
    const report = lastReport(b);
    expect(report).toContain('サイズ上限により省かれた添付: 1 件(合計 2.0 MB)');
    expect(report).toContain('大型添付をまとめて渡す');
    expect(report, '上限で省いた添付を「足りない」と言った').not.toContain('足りない添付');
    expect(b.blobs.has('ast-big')).toBe(false);
    expect(b.blobs.has('ast-small'), '対照: 上限以下の添付が入っていない').toBe(true);
    const before = await body(b, 'n1');
    expect(before).toContain('asset:ast-big');

    // ── A が大型添付をまとめて渡す → B が取り込む
    const outA = sink();
    await exportAssetPack(assetDeps(a, MB, outA));
    expect(outA.problems).toEqual([]);
    expect(outA.delivered).toHaveLength(1);
    expect(outA.delivered[0]!.name.endsWith('.pkc3-assets.zip')).toBe(true);
    const pack = await readAssetPack(outA.delivered[0]!.blob);
    expect(pack.manifest.assets.map((x) => x.key)).toEqual(['ast-big']); // 上限以下の添付は入れない
    const outB = sink();
    const got = await importAssetPack(assetDeps(b, null, outB), outA.delivered[0]!.blob, outA.delivered[0]!.name);
    expect(got).toEqual({ ok: true, count: 1 });
    expect(new Uint8Array(await b.blobs.get('ast-big')!.arrayBuffer())).toEqual(big);
    expect((await b.request({ op: 'listAssetMetas', cid: b.cid })).find((m) => m.key === 'ast-big')).toMatchObject({ size: 2 * MB, hash: sha(big) });
    expect(await body(b, 'n1'), '本文を書き換えた').toBe(before);
    expect(outB.refreshed).toEqual([['ast-big']]);
    expect(outB.reports[0]!.join('\n')).toContain('追加 1 件 2.0 MB / すでにあり 0 件 / ハッシュ不一致 0 件');
  });
  it('既存の添付は上書きせずスキップ・改ざんされた添付(SHA-256 不一致)は置かない', async () => {
    const b = await dev('B');
    const original = new Uint8Array(10).fill(1);
    b.blobs.set('ast-have', new Blob([original]));
    const good = new Uint8Array(30).fill(2);
    const fake = new Uint8Array(30).fill(3);
    const blobs = new Map<string, Blob>([['ast-have', new Blob([new Uint8Array(10).fill(9)])], ['ast-new', new Blob([good])], ['ast-evil', new Blob([fake])]]);
    const out = await writeAssetPack({
      exportedAt: '2026-12-03T00:00:00.000Z',
      assets: [
        { key: 'ast-have', mime: 'image/png', size: 10, hash: null },
        { key: 'ast-new', mime: 'image/png', size: 30, hash: sha(good) },
        { key: 'ast-evil', mime: 'image/png', size: 30, hash: sha(good) },
      ],
      getAssetBlob: async (k) => blobs.get(k) ?? null,
    });
    const s = sink();
    const r = await importAssetPack(assetDeps(b, null, s), out.blob, 'x.pkc3-assets.zip');
    expect(r).toEqual({ ok: true, count: 1 });
    expect(new Uint8Array(await b.blobs.get('ast-have')!.arrayBuffer()), '既存の添付を上書きした').toEqual(original);
    expect(b.blobs.has('ast-new')).toBe(true);
    expect(b.blobs.has('ast-evil'), '改ざんされた添付を置いた').toBe(false);
    expect((await b.request({ op: 'listAssetMetas', cid: b.cid })).map((m) => m.key)).toEqual(['ast-new']);
    expect(s.reports[0]!.join('\n')).toContain('追加 1 件 30 B / すでにあり 1 件 / ハッシュ不一致 1 件');
  });
  it('壊れたパックは何も書かずに断る', async () => {
    const b = await dev('B');
    const s = sink();
    const r = await importAssetPack(assetDeps(b, null, s), new Blob([new Uint8Array(50).fill(7)]), 'broken.pkc3-assets.zip');
    expect(r.ok).toBe(false);
    expect(s.problems[0]).toContain('何も書き込んでいません');
    expect(b.blobs.size).toBe(0);
  });
});

describe('渡す対象', () => {
  it('ノートから参照されている、上限を超える物だけ(制限なしなら 5 MB 超)・大きい順。0 件なら知らせて何も渡さない', async () => {
    const a = await dev('A');
    await addAsset(a, 'ast-6m', 6 * MB, 1);
    await addAsset(a, 'ast-2m', 2 * MB, 2);
    await addAsset(a, 'ast-orphan', 7 * MB, 3); // どのノートも参照しない
    await a.put('n1', '動画', '![a](asset:ast-6m) ![b](asset:ast-2m)');
    const deps = assetDeps(a, null, sink());
    expect((await assetPackTargets(deps)).map((x) => x.key)).toEqual(['ast-6m']);
    expect((await assetPackTargets({ ...deps, assetLimit: () => MB })).map((x) => x.key)).toEqual(['ast-6m', 'ast-2m']);
    const s = sink();
    await exportAssetPack(assetDeps(a, 10 * MB, s));
    expect(s.delivered).toEqual([]);
    expect(s.notes).toContain(ASSET_PACK_NONE_TEXT);
  });
});
