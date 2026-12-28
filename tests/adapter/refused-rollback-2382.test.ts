/**
 * 🔴 **断られた書込の画面を元に戻す**(#2382 / 外部レビュー Q-056 ほか)。フォルダの移動を断られた時と同じ形にそろえる。
 *
 * 守るもの(直す前は、どれも画面だけ変わったまま残り、再読み込みで戻っていた):
 * - ゴミ箱へ移すのを断られた → 一覧へ戻る(居場所のつながりも)
 * - 名前の変更を断られた → 画面の名前が元に戻る。あとの改名が返事待ちなら戻さない(あとの改名の結果で決まる)
 * - 複製を断られた → 一覧から外れる。⚠ 編集中のノート(打った字)は外さない
 * - 並べ替えを断られた・目印が見つからなかった(Q-056)→ 画面の並びが元に戻る。あとの並べ替えが返事待ちなら戻さない
 * - 打ちかけの字・保存できていない字が、元へ戻す時に消えない
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

function meta(lid: string, title: string, order: number, archetype = 'text'): EntryMeta {
  return { lid, title, archetype, createdAt: null, updatedAt: null, entryOrder: order, status: null, date: null, archived: false, bodyChars: null };
}

function rig(over: Record<string, unknown>): { d: Dispatcher } {
  const d = new Dispatcher();
  connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async () => '本文\n',
    deleteEntry: async () => {},
    setEntryParent: async () => {},
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () => Promise.reject(new Error('使わない')),
    reorderEntry: async () => stubStamps(),
    persistEntry: async () => stubStamps(),
    ...over,
  } as never);
  d.dispatch({
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta('f', 'フォルダ', 0, 'folder'), meta('a', '買い物', 1), meta('b', '旅行の計画', 2), meta('c', 'メモ', 3)],
    relations: [{ id: 'r1', fromLid: 'f', toLid: 'a', kind: 'structural', createdAt: null } as never],
  });
  return { d };
}
const refuse = async (): Promise<never> => {
  throw new Error('断った');
};
const titleOf = (d: Dispatcher, lid: string): string | undefined => d.getState().entryMetas.get(lid)?.title;
const orderOf = (d: Dispatcher, lid: string): number | undefined => d.getState().entryMetas.get(lid)?.entryOrder;

describe('#2382 断られたら、画面をすぐ元へ戻す', () => {
  it('🔴 ゴミ箱へ移すのを断られた → 一覧へ戻り、フォルダの中に居る', async () => {
    const { d } = rig({ deleteEntry: refuse });
    d.dispatch({ type: 'DELETE_ENTRY', lid: 'a' });
    expect(d.getState().entryMetas.has('a'), '前提: 先に画面から消える').toBe(false);
    await tick();
    expect(d.getState().entryMetas.has('a'), '一覧へ戻っていない').toBe(true);
    expect(d.getState().order).toContain('a');
    expect(d.getState().relations.some((r) => r.fromLid === 'f' && r.toLid === 'a'), '居場所が戻っていない').toBe(true);
    expect(d.getState().error).toBe('「買い物」をゴミ箱へ移せませんでした(一覧に戻しました): 断った');
  });

  it('まとめてゴミ箱へ移して断られた → 全部戻る', async () => {
    const { d } = rig({ deleteEntry: refuse });
    d.dispatch({ type: 'DELETE_ENTRIES', lids: ['a', 'b'] });
    await tick();
    expect(['a', 'b'].map((l) => d.getState().entryMetas.has(l))).toEqual([true, true]);
  });

  it('対照: ゴミ箱へ移せた時は戻さない', async () => {
    const { d } = rig({});
    d.dispatch({ type: 'DELETE_ENTRY', lid: 'a' });
    await tick();
    expect(d.getState().entryMetas.has('a')).toBe(false);
  });

  it('🔴 名前の変更を断られた → 画面の名前が元に戻る', async () => {
    const { d } = rig({ renameEntry: refuse });
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: '買い物リスト' });
    expect(titleOf(d, 'a'), '前提: 先に画面が変わる').toBe('買い物リスト');
    await tick();
    expect(titleOf(d, 'a'), '元の名前に戻っていない').toBe('買い物');
    expect(d.getState().error).toBe('「買い物リスト」に名前を変えられませんでした(画面の名前も元に戻しました): 断った');
  });

  it('名前を続けて 2 回変えて 1 回目だけ断られた → 戻さない(2 回目の名前のまま)', async () => {
    let n = 0;
    const { d } = rig({
      renameEntry: async () => {
        n += 1;
        if (n === 1) throw new Error('断った');
        return stubStamps();
      },
    });
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: '1 回目' });
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: '2 回目' });
    await tick();
    expect(titleOf(d, 'a'), 'あとの改名を巻き戻した').toBe('2 回目');
  });

  it('🔴 複製(コピー)を断られた → 一覧から外れる', async () => {
    const { d } = rig({ persistEntry: refuse });
    d.dispatch({ type: 'CREATE_ENTRY', archetype: 'text', lid: 'copy1', title: '買い物 (コピー)', body: '本文\n', edit: false });
    expect(d.getState().entryMetas.has('copy1'), '前提: 先に一覧に出る').toBe(true);
    await tick();
    expect(d.getState().entryMetas.has('copy1'), '作れなかったコピーが一覧に残った').toBe(false);
  });

  it('🔴 作ったばかりのノートで字を打っている時に断られた → 外さず、打った字も残る', async () => {
    let calls = 0;
    const { d } = rig({
      persistEntry: async () => {
        calls += 1;
        throw new Error('断った');
      },
    });
    d.dispatch({ type: 'CREATE_ENTRY', archetype: 'text', lid: 'n1', title: '新しいノート', edit: true });
    expect(d.getState().phase, '前提: 編集に入る').toBe('editing');
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: '打ちかけの字' });
    await tick();
    expect(calls, '前提: 書込が断られた').toBeGreaterThan(0);
    expect(d.getState().entryMetas.has('n1'), '編集中のノートを外した').toBe(true);
    expect(d.getState().openBody?.body, '打ちかけの字が消えた').toBe('打ちかけの字');
  });

  it('🔴 並べ替えを断られた(Q-056)→ 画面の並びが元に戻る', async () => {
    const { d } = rig({ reorderEntries: refuse });
    const before = d.getState().order;
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'down' });
    expect(d.getState().order, '前提: 先に画面が動く').not.toEqual(before);
    await tick();
    expect(d.getState().order, '並びが戻っていない').toEqual(before);
    expect([orderOf(d, 'b'), orderOf(d, 'c')]).toEqual([2, 3]);
    expect(d.getState().error).toContain('(画面の並びも元に戻しました)');
  });

  it('🔴 並べ替えの目印が見つからなかった(Q-056 の手順)→ 画面の並びが元に戻る', async () => {
    const { d } = rig({ reorderEntries: async () => ({ stamps: null, missing: 'c' }) });
    const before = d.getState().order;
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'down' });
    await tick();
    expect(d.getState().order).toEqual(before);
    expect(d.getState().error).toContain('「メモ」が見つかりません');
  });

  it('並べ替えを続けて 2 回して 1 回目だけ断られた → 戻さない(2 回目の結果で決まる)', async () => {
    let n = 0;
    const { d } = rig({
      reorderEntries: async (rows: Array<{ lid: string }>) => {
        n += 1;
        if (n === 1) throw new Error('断った');
        return { stamps: rows.map(() => stubStamps()), missing: null };
      },
    });
    // c を上へ 2 回(1 回目は b と、2 回目はフォルダ f と入れ替わる)。1 回目だけ断られる
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'c', direction: 'up' });
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'c', direction: 'up' });
    expect(d.getState().order.indexOf('c'), '前提: 2 回とも動いた').toBe(0);
    const c2 = orderOf(d, 'c');
    await tick();
    expect(orderOf(d, 'c'), 'あとの並べ替えの値を巻き戻した').toBe(c2);
    expect(d.getState().error).toContain('並べ替えを保存できませんでした');
  });

  it('対照: 編集中の本文は、ほかのノートを戻しても変わらない', async () => {
    const { d } = rig({ deleteEntry: refuse });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'b' });
    d.dispatch({ type: 'BODY_LOADED', lid: 'b', body: '本文\n' });
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: '保存していない字' });
    // 編集中でもゴミ箱へは移せない画面もあるので、戻す動きだけを直に見る
    d.dispatch({ type: 'ROLLBACK_DELETE', meta: meta('z', '別のノート', 9), relations: [] });
    expect(d.getState().openBody?.body, '保存していない字が消えた').toBe('保存していない字');
    expect(d.getState().entryMetas.has('z')).toBe(true);
  });
});
