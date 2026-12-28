/** @vitest-environment happy-dom */
/**
 * 🔴 #2335(外部レビュー Q-051 の残り)── 2 枚目のタブで並べ替えて返事を待つ間に、**別のタブで**同じ物を並べ替えると、先の残り半分が
 * 後から書かれて上書きされた(#2333 の番号は同じタブの操作しか見ない)。
 * 🔑 並べ替えを 1 つの依頼・1 つの tx で書けば「残り」が無くなる。メインのタブは届いた順に実行するので、後の並べ替えが必ず勝つ。
 * 保存先は「頼まれた順に、頼まれた時に書き、返事だけ遅れる」形(メインのタブと同じ)。別のタブの書き込みは保存先へ直に書く。
 */
import { describe, expect, it } from 'vitest';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { ReplyTimeoutError, type LateReply } from '../../src/adapter/platform/storage/store-proxy';
import type { EntryMeta, Relation } from '../../src/core/model/entry-meta';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const meta = (lid: string, order: number, title: string, archetype = 'text'): EntryMeta => ({
  lid,
  title,
  archetype,
  createdAt: null,
  updatedAt: null,
  entryOrder: order,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});
const rel = (id: string, fromLid: string, toLid: string): Relation => ({
  id,
  fromLid,
  toLid,
  kind: 'structural',
  createdAt: null,
  updatedAt: null,
});
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

function lateFirst() {
  let settle: (r: LateReply) => void = () => {};
  const late = new Promise<LateReply>((r) => {
    settle = r;
  });
  let first = true;
  return {
    settle: (r: LateReply) => settle(r),
    call: <T>(apply: () => T): Promise<T> => {
      const v = apply();
      if (first) {
        first = false;
        return Promise.reject(new ReplyTimeoutError('メインのタブから応答がありません', late, null));
      }
      return Promise.resolve(v);
    },
  };
}
function rig(over: Record<string, unknown>, metas: EntryMeta[], relations: Relation[] = []) {
  const d = new Dispatcher();
  connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async () => null,
    deleteEntry: async () => {},
    setEntryParent: async () => {},
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () => Promise.reject(new Error('この test では使わない')),
    reorderEntry: async () => stubStamps(),
    persistEntry: async () => stubStamps(),
    ...over,
  } as never);
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas, relations });
  return d;
}

describe('並べ替えを 1 つの依頼で書く(#2335)', () => {
  it('🔴 返事を待つ間に別のタブが同じ物を並べ替えても、遅れて書けた後に先の残りで上書きしない', async () => {
    const once = lateFirst();
    const disk = new Map<string, number>([
      ['a', 1],
      ['b', 2],
    ]);
    const singles: string[] = [];
    const d = rig(
      {
        reorderEntries: (rows: Array<{ lid: string; entryOrder: number }>) =>
          once.call(() => {
            for (const r of rows) disk.set(r.lid, r.entryOrder);
            return { stamps: rows.map(() => stubStamps()), missing: null };
          }),
        reorderEntry: async (lid: string, order: number) => {
          singles.push(lid);
          disk.set(lid, order);
          return stubStamps();
        },
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い')],
    );
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    await tick(20);
    // 別のタブが同じ 2 つを元の順へ戻した(メインのタブは先の依頼の後に実行する)
    disk.set('a', 1);
    disk.set('b', 2);
    once.settle({ ok: true, result: { stamps: [stubStamps(), stubStamps()], missing: null } });
    await tick(20);
    expect(singles, '1 行ずつの続きを書いた').toEqual([]);
    expect(disk.get('a'), '先の残りが後から書かれ、別のタブの並べ替えを上書きした').toBe(1);
    expect(disk.get('b')).toBe(2);
    expect(d.getState().notice).toBe('並べ替えを保存しました(メインのタブから遅れて返事が来ました)');
  });
  it('🔴 遅れて断られたら、1 行も書かれていない(断りを言う)', async () => {
    const once = lateFirst();
    const d = rig(
      {
        reorderEntries: (rows: Array<{ lid: string; entryOrder: number }>) =>
          once.call(() => ({ stamps: rows.map(() => stubStamps()), missing: null })),
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い')],
    );
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    await tick(20);
    once.settle({ ok: false, error: '断った' });
    await tick(20);
    expect(d.getState().error).toBe('「い」ほか 1 件の並べ替えを保存できませんでした(画面の並びも元に戻しました): 断った');
  });
  it('⚠ 旧い worker(「未知の op」と断る)なら、1 行ずつ書く(今までどおり)', async () => {
    const singles: string[] = [];
    const d = rig(
      {
        reorderEntries: async () => {
          throw new Error('未知の op です: reorderEntries');
        },
        reorderEntry: async (lid: string) => {
          singles.push(lid);
          return stubStamps();
        },
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い')],
    );
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    await tick(20);
    expect(singles.sort()).toEqual(['a', 'b']);
    expect(d.getState().error).toBeNull();
  });
  it('⚠ 1 行でもノートが無ければ、そう言う', async () => {
    const d = rig(
      { reorderEntries: async () => ({ stamps: null, missing: 'a' }) },
      [meta('a', 1, 'あ'), meta('b', 2, 'い')],
    );
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    await tick(20);
    expect(d.getState().error).toBe('並べ替え: 「あ」が見つかりません(別のタブで消されたかもしれません)');
  });
});

describe('移して末尾へ並べる時は、居場所と並びを 1 つの依頼で(#2335)', () => {
  it('🔴 worker が並びも書いたと言えば、並びを別の依頼で書かない', async () => {
    const parentCalls: Array<number | undefined> = [];
    const singles: string[] = [];
    const d = rig(
      {
        setEntryParent: async (_l: string, _p: string, _r: string, _a: unknown, order?: number) => {
          parentCalls.push(order);
          return order === undefined ? null : { orderWritten: true };
        },
        reorderEntry: async (lid: string) => {
          singles.push(lid);
          return stubStamps();
        },
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い'), meta('f', 3, 'はこ', 'folder')],
      [rel('rb', 'f', 'b')],
    );
    d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f', relationId: 'ra', toEnd: true });
    await tick(20);
    expect(parentCalls).toHaveLength(1);
    expect(parentCalls[0], '並びを居場所と一緒に頼んでいない').toBe(d.getState().entryMetas.get('a')?.entryOrder);
    expect(singles, '並びを別の依頼でも書いた').toEqual([]);
  });
  it('⚠ 旧い worker(並びを知らずに無視して null)なら、並びを別の依頼で書く(今までどおり)', async () => {
    const singles: string[] = [];
    const d = rig(
      {
        setEntryParent: async () => null,
        reorderEntry: async (lid: string) => {
          singles.push(lid);
          return stubStamps();
        },
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い'), meta('f', 3, 'はこ', 'folder')],
      [rel('rb', 'f', 'b')],
    );
    d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f', relationId: 'ra', toEnd: true });
    await tick(20);
    expect(singles).toEqual(['a']);
  });
});
