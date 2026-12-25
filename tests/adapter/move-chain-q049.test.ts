/** @vitest-environment happy-dom */
/**
 * 🔴 外部レビュー Q-049 ── 同じノートを続けて 2 回移し、1 回目だけ断られると、画面は最初の場所・保存は 2 回目の場所。
 * 両方断られると、画面は 1 回目の場所・保存は最初の場所、と食い違った(断られた移動が「その移動の 1 つ前」へ画面を戻していた)。
 * 🔑 本物の store-effects に、返事を test が決める保存先をつなぐ。保存先は「書けた分だけ動く」居場所を持ち、画面と突き合わせる。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { clearDualMoveOffer, currentDualMoveOffer, offerDualMoveUndo } from '../../src/adapter/ui/render/dual-move-undo';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import type { EntryMeta } from '../../src/core/model/entry-meta';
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
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `answers[i]` = i 回目の移動を書けるか。保存先の居場所(`disk`)は書けた分だけ動く。 */
function rig(answers: readonly boolean[]) {
  const d = new Dispatcher();
  let calls = 0;
  const disk = { parent: null as string | null };
  connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async () => null,
    deleteEntry: async () => {},
    setEntryParent: async (_lid, parentLid) => {
      const ok = answers[calls] ?? true;
      calls += 1;
      if (!ok) throw new Error('輪');
      disk.parent = parentLid;
    },
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () => Promise.reject(new Error('この test では使わない')),
    reorderEntry: async () => stubStamps(),
    persistEntry: async () => stubStamps(),
  });
  d.dispatch({
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta('a', 1, 'あ'), meta('f1', 2, 'はこ', 'folder'), meta('f2', 3, 'たな', 'folder')],
    relations: [],
  });
  const screen = (): string | null =>
    d.getState().relations.find((r) => r.kind === 'structural' && r.toLid === 'a')?.fromLid ?? null;
  const moveTwice = (): void => {
    d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f1', relationId: 'r1' });
    d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f2', relationId: 'r2' });
  };
  return { d, disk, screen, moveTwice };
}

describe('同じノートを続けて 2 回移した時の画面と保存(Q-049)', () => {
  it('🔴 1 回目だけ断られた: 画面は 2 回目の場所(保存と同じ)/ 「元の場所に戻しました」と言わない', async () => {
    const t = rig([false, true]);
    t.moveTwice();
    await tick(20);
    expect(t.disk.parent).toBe('f2');
    expect(t.screen(), '画面が保存と食い違う(最初の場所へ戻した)').toBe('f2');
    expect(t.d.getState().error).toBe('「あ」をフォルダへ移せませんでした(画面は、続けて移した分の結果に合わせます): 輪');
  });
  it('🔴 両方断られた: 画面は最初の場所(保存と同じ)', async () => {
    const t = rig([false, false]);
    t.moveTwice();
    await tick(20);
    expect(t.disk.parent).toBe(null);
    expect(t.screen(), '画面が保存と食い違う(1 回目の場所に残った)').toBe(null);
    expect(t.d.getState().error).toBe('「あ」をフォルダへ移せませんでした(画面は元の場所に戻しました): 輪');
    expect(t.d.getState().errorAbout?.lids).toEqual(['a']);
  });
  it('⚠ 対照: 1 回目が書けて 2 回目が断られた: 画面は 1 回目の場所(今までどおり)', async () => {
    const t = rig([true, false]);
    t.moveTwice();
    await tick(20);
    expect(t.disk.parent).toBe('f1');
    expect(t.screen()).toBe('f1');
  });
  it('⚠ 対照: 1 回だけ移して断られた: 画面は元の場所(今までどおり)', async () => {
    const t = rig([false]);
    t.d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f1', relationId: 'r1' });
    await tick(20);
    expect(t.screen()).toBe(null);
    expect(t.d.getState().error ?? '').toContain('画面は元の場所に戻しました');
  });
  it('⚠ 対照: 両方書けた: 画面も保存も 2 回目の場所、エラー無し', async () => {
    const t = rig([true, true]);
    t.moveTwice();
    await tick(20);
    expect(t.disk.parent).toBe('f2');
    expect(t.screen()).toBe('f2');
    expect(t.d.getState().error).toBeNull();
  });
});

describe('続けて移した 2 回目の「元に戻す」(Q-049)', () => {
  afterEach(() => clearDualMoveOffer());
  it('🔴 両方断られて画面が最初の場所へ戻ったら、2 回目の「移しました」と「元に戻す」も引っ込める', async () => {
    const t = rig([false, false]);
    t.moveTwice();
    offerDualMoveUndo(t.d, [{ lid: 'a', from: 'f1', to: 'f2' }], '1 件を「たな」へ移しました');
    await tick(20);
    expect(t.screen()).toBe(null);
    expect(currentDualMoveOffer(), '画面は最初の場所なのに「たなへ移しました」の「元に戻す」が残っている').toBeNull();
  });
  it('⚠ 対照: 1 回目だけ断られた(画面は 2 回目の場所)なら、2 回目の「元に戻す」は残す', async () => {
    const t = rig([false, true]);
    t.moveTwice();
    offerDualMoveUndo(t.d, [{ lid: 'a', from: 'f1', to: 'f2' }], '1 件を「たな」へ移しました');
    await tick(20);
    expect(currentDualMoveOffer()?.moves.map((m) => m.lid)).toEqual(['a']);
  });
});
