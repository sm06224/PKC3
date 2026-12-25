/** @vitest-environment happy-dom */
/**
 * 🔴 #2333(#2332 の直しの穴、外部レビュー Q-050 の続き)── 遅れて「書けた」と届いた後に続きを書く形で、待つ間に同じ物へ別の操作が
 * 挟まると、古い続きが新しい操作の後に書かれ、画面と保存が食い違った(直す前の版では続きを書かなかったので食い違わなかった)。
 * - 並べ替え: 入れ替えの 1 行目が遅れる → その間に元へ戻す → 遅れて書けた後に古い 2 行目を書いていた。
 * - 名前: 遅れる → その間にまた名前を変える → 遅れて書けた後に、リンクの字を古い題名へ揃えていた。
 * - 移動の並び: 移して末尾へ並べる → 遅れる → その間に並べ替える → 遅れて書けた後に古い並びを書いていた。
 * 🔑 保存先は「頼まれた順に、頼まれた時に書く」(メインのタブは並んだ順に実行する)。遅れるのは返事だけ。画面と保存を突き合わせる。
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

/** 最初の 1 回だけ返事が遅れる。書くこと自体は頼まれた時に起きる(`apply`)。 */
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

describe('遅れて書けた後の続きと、待つ間の別の操作(#2333)', () => {
  it('🔴 並べ替え: 1 行目が遅れる間に元へ戻したら、遅れて書けた後に古い 2 行目を書かない(保存の並びが画面と同じ)', async () => {
    const once = lateFirst();
    const disk = new Map<string, number>([
      ['a', 1],
      ['b', 2],
    ]);
    const d = rig(
      {
        reorderEntry: (lid: string, order: number) =>
          once.call(() => {
            disk.set(lid, order);
            return stubStamps();
          }),
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い')],
    );
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    await tick(20);
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'down' }); // 元へ戻す
    await tick(20);
    once.settle({ ok: true, result: stubStamps() });
    await tick(20);
    const screen = (lid: string): number | undefined => d.getState().entryMetas.get(lid)?.entryOrder;
    expect(disk.get('a'), '古い 2 行目が後から書かれ、保存の並びが画面と食い違う').toBe(screen('a'));
    expect(disk.get('b')).toBe(screen('b'));
  });
  it('🔴 名前: 遅れる間にまた名前を変えたら、遅れて書けた後もリンクの字はいちばん新しい題名へ揃える', async () => {
    const once = lateFirst();
    const linked: string[] = [];
    const d = rig(
      {
        renameEntry: () => once.call(() => stubStamps()),
        renameLinkTexts: async (a: { newTitle: string }) => {
          linked.push(a.newTitle);
          return { wrote: [] };
        },
      },
      [meta('a', 1, 'あ')],
    );
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: 'ああ' });
    await tick(20);
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: 'あああ' });
    await tick(20);
    once.settle({ ok: true, result: stubStamps() });
    await tick(20);
    expect(linked.at(-1), '遅れて書けた後、リンクの字を古い題名へ揃えた').toBe('あああ');
  });
  it('🔴 移動の並び: 移して末尾へ並べた後、遅れる間に並べ替えたら、遅れて書けた後に古い並びを書かない', async () => {
    const once = lateFirst();
    const orders: Array<[string, number]> = [];
    const d = rig(
      {
        setEntryParent: () => once.call(() => undefined),
        reorderEntry: async (lid: string, order: number) => {
          orders.push([lid, order]);
          return stubStamps();
        },
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い'), meta('f', 3, 'はこ', 'folder')],
      [rel('rb', 'f', 'b')],
    );
    d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f', relationId: 'ra', toEnd: true });
    await tick(20);
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'a', direction: 'up' }); // はこ の中で い の上へ
    await tick(20);
    const afterSwap = orders.length;
    expect(afterSwap, '前提: 並べ替えが書かれていない').toBeGreaterThan(0);
    once.settle({ ok: true, result: null });
    await tick(20);
    expect(orders.length, '遅れて書けた後に、移した時の古い並びを書いた').toBe(afterSwap);
  });
  it('⚠ 対照: 待つ間に何もしなければ、遅れて書けた後に続きを書く(#2332 のまま)', async () => {
    const once = lateFirst();
    const disk = new Map<string, number>();
    const d = rig(
      {
        reorderEntry: (lid: string, order: number) =>
          once.call(() => {
            disk.set(lid, order);
            return stubStamps();
          }),
      },
      [meta('a', 1, 'あ'), meta('b', 2, 'い')],
    );
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    await tick(20);
    once.settle({ ok: true, result: stubStamps() });
    await tick(20);
    expect(disk.get('a')).toBe(d.getState().entryMetas.get('a')?.entryOrder);
    expect(disk.get('b')).toBe(d.getState().entryMetas.get('b')?.entryOrder);
  });
});
