/**
 * 🔴 #2335(外部レビュー Q-051 の残り)── 並べ替え・移動の並び・改名のリンクの字を、遅れや別のタブの操作が間に挟まっても
 * 食い違わない形で書く worker の口。
 *
 * 守る主張:
 * 1. `reorderEntries` は何行かを 1 つの tx で書き、行ごとの刻みを頼んだ順に返す
 * 2. 1 行でもノートが無ければ 1 行も書かない(片側だけ載せない)
 * 3. `setEntryParent` に `entryOrder` を渡すと、居場所と並びを同じ tx で書き `orderWritten` を返す(渡さなければ並びに触らず null)
 * 4. `renameLinkTexts` に `onlyIfTitle` を渡すと、改名したノートの題名がもう別の字なら 1 冊も書かない
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ResultMap, StorageRequest, StorageResponse } from '../../src/adapter/platform/storage/protocol';
import type { EntryUpsert } from '../../src/adapter/platform/storage/schema';

type Op = StorageRequest['op'];
const pending = new Map<number, (resp: StorageResponse) => void>();
let seq = 0;
const workerSelf: {
  onmessage: ((ev: { data: { id: number; req: StorageRequest } }) => void) | null;
} = { onmessage: null };

function request<O extends Op>(req: Extract<StorageRequest, { op: O }>): Promise<ResultMap[O]> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (resp) => (resp.ok ? resolve(resp.result as ResultMap[O]) : reject(new Error(resp.error))));
    workerSelf.onmessage!({ data: { id, req } });
  });
}

const CID = 'c-batch-2335';
const put = (lid: string, body: string, over: Partial<EntryUpsert> = {}) =>
  request({
    op: 'upsertEntry',
    cid: CID,
    entry: {
      lid,
      title: `t-${lid}`,
      archetype: 'text',
      body,
      entryOrder: 1,
      status: null,
      date: null,
      archived: false,
      ...over,
    },
    checkpoint: false,
  });
const orderOf = async (lid: string): Promise<number | undefined> =>
  (await request({ op: 'listEntryMetas', cid: CID })).find((m) => m.lid === lid)?.entry_order;

beforeAll(async () => {
  (globalThis as unknown as Record<string, unknown>).self = workerSelf;
  (globalThis as unknown as Record<string, unknown>).postMessage = (msg: StorageResponse) => {
    const cb = pending.get(msg.id);
    pending.delete(msg.id);
    cb?.(msg);
  };
  await import('../../src/adapter/platform/storage/storage-worker');
  await request({ op: 'init', dbName: 'unit-test-batch-2335' });
  await request({ op: 'openContainer', cid: CID, title: 'batch' });
  await put('x', 'x\n', { entryOrder: 1 });
  await put('y', 'y\n', { entryOrder: 2 });
  await put('f', 'f\n', { entryOrder: 3, archetype: 'folder' });
  await put('target', '的\n', { title: '旧い題名', entryOrder: 4 });
  await put('linker', '[旧い題名](entry:target)\n', { entryOrder: 5 });
}, 30_000);

describe('reorderEntries(並べ替えを 1 つの tx で)', () => {
  it('🔴 何行かを書き、刻みを頼んだ順に返す', async () => {
    const r = await request({
      op: 'reorderEntries',
      cid: CID,
      rows: [
        { lid: 'x', entryOrder: 2 },
        { lid: 'y', entryOrder: 1 },
      ],
    });
    expect(r.missing).toBeNull();
    expect(r.stamps).toHaveLength(2);
    expect(await orderOf('x')).toBe(2);
    expect(await orderOf('y')).toBe(1);
  });
  it('🔴 1 行でもノートが無ければ 1 行も書かない(片側だけ載せない)', async () => {
    const r = await request({
      op: 'reorderEntries',
      cid: CID,
      rows: [
        { lid: 'x', entryOrder: 9 },
        { lid: 'no-such', entryOrder: 10 },
      ],
    });
    expect(r).toEqual({ stamps: null, missing: 'no-such' });
    expect(await orderOf('x'), '無い行の前の行だけ書いた').toBe(2);
  });
});

describe('setEntryParent の並び(同じ tx)', () => {
  it('🔴 entryOrder を渡すと、居場所と並びを一緒に書き orderWritten を返す', async () => {
    const r = await request({ op: 'setEntryParent', cid: CID, lid: 'x', parentLid: 'f', relationId: 'rx', entryOrder: 42 });
    expect(r).toEqual({ orderWritten: true });
    expect(await orderOf('x')).toBe(42);
    const rels = (await request({ op: 'listRelations', cid: CID })).filter((rel) => rel.to_lid === 'x');
    expect(rels.map((rel) => rel.from_lid)).toEqual(['f']);
  });
  it('⚠ 対照: 渡さなければ並びに触らず null(今までどおり)', async () => {
    const r = await request({ op: 'setEntryParent', cid: CID, lid: 'x', parentLid: null, relationId: 'rx2' });
    expect(r).toBeNull();
    expect(await orderOf('x')).toBe(42);
  });
});

describe('renameLinkTexts の onlyIfTitle', () => {
  it('🔴 改名したノートの題名がもう別の字なら、リンクの字を 1 冊も書かない', async () => {
    await request({ op: 'renameEntry', cid: CID, lid: 'target', title: 'もっと新しい題名' });
    const r = await request({
      op: 'renameLinkTexts',
      cid: CID,
      lid: 'target',
      oldTitle: '旧い題名',
      newTitle: '新しい題名',
      skipLids: [],
      onlyIfTitle: '新しい題名',
    });
    expect(r).toEqual({ wrote: [], links: 0 });
    expect(await request({ op: 'getBody', cid: CID, lid: 'linker' })).toBe('[旧い題名](entry:target)\n');
  });
  it('⚠ 対照: 題名が同じなら今までどおり書く', async () => {
    const r = await request({
      op: 'renameLinkTexts',
      cid: CID,
      lid: 'target',
      oldTitle: '旧い題名',
      newTitle: 'もっと新しい題名',
      skipLids: [],
      onlyIfTitle: 'もっと新しい題名',
    });
    expect(r.wrote.map((w) => w.lid)).toEqual(['linker']);
  });
});
