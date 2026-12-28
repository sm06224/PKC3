/** @vitest-environment happy-dom */
/**
 * 🔴 外部レビュー Q-050 と Q-046 の残り ── 2 枚目のタブで、メインのタブの返事が上限(10 秒)までに来なかった書き込み。
 * - 並べ替え: 入れ替える 2 つのうち 1 行目の返事が遅れると「保存できませんでした」と言って 2 行目を書かず、1 行目は後から書かれた
 *   (同じ並びの値が 2 つ残る)。
 * - ゴミ箱へ移す・名前を変える・保存(コピー): 10 秒で「できませんでした」と言い(「元に戻す」も引っ込め)、後から書かれた。
 * 🔑 時間切れ(`ReplyTimeoutError`)は「まだ確かめられていません」と言い、遅れて来た返事で決める。並べ替えは返事を待ってから残りを書く。
 */
import { describe, expect, it } from 'vitest';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { ReplyTimeoutError, type LateReply } from '../../src/adapter/platform/storage/store-proxy';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { notYetSavedText } from '../../src/features/message/caution-events';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const meta = (lid: string, order: number, title: string): EntryMeta => ({
  lid,
  title,
  archetype: 'text',
  createdAt: null,
  updatedAt: null,
  entryOrder: order,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 1 回目の呼び出しだけ返事が遅れる(`settle` で決める)。2 回目からはすぐ書ける。 */
function lateOnce() {
  let settle: (r: LateReply) => void = () => {};
  const late = new Promise<LateReply>((r) => {
    settle = r;
  });
  let first = true;
  return {
    settle: (r: LateReply) => settle(r),
    call: <T>(value: () => T): Promise<T> => {
      if (first) {
        first = false;
        return Promise.reject(new ReplyTimeoutError('メインのタブから応答がありません', late, null));
      }
      return Promise.resolve(value());
    },
  };
}
function rig(over: Record<string, unknown>) {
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
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', 1, 'あ'), meta('b', 2, 'い')], relations: [] });
  return d;
}

describe('並べ替え(Q-050)', () => {
  const setup = () => {
    const once = lateOnce();
    const written: string[] = [];
    const d = rig({
      reorderEntry: (lid: string) =>
        once.call(() => {
          written.push(lid);
          return stubStamps();
        }),
    });
    d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'b', direction: 'up' });
    return { d, once, written };
  };
  it('🔴 1 行目の返事が遅れたら、2 行目は返事を待つ / 書けたと届いたら 2 行目も書く', async () => {
    const t = setup();
    await tick(20);
    expect(t.written, '1 行目の返事が来ないうちに 2 行目を書いた(または諦めた)').toEqual([]);
    expect(t.d.getState().error).toBe(notYetSavedText('並べ替え', false));
    t.once.settle({ ok: true, result: stubStamps() });
    await tick(20);
    expect(t.written, '遅れて書けたのに 2 行目を書いていない(片側だけ保存に載る)').toHaveLength(1);
    expect(t.d.getState().notice).toBe('並べ替えを保存しました(メインのタブから遅れて返事が来ました)');
  });
  it('🔴 1 行目が遅れて断られたら、2 行目は書かずに断りを言う', async () => {
    const t = setup();
    await tick(20);
    t.once.settle({ ok: false, error: '輪' });
    await tick(20);
    expect(t.written).toEqual([]);
    expect(t.d.getState().error).toBe('「い」ほか 1 件の並べ替えを保存できませんでした(画面の並びも元に戻しました): 輪');
    expect(t.d.getState().errorAbout?.lids.length).toBe(2);
  });
});

describe('ゴミ箱へ移す・名前を変える・保存(Q-046 の残り)', () => {
  it('🔴 ゴミ箱: 返事が来ないうちは「移せませんでした」と言わない / 遅れて断られたら断りを言う(ノートを控える)', async () => {
    const once = lateOnce();
    const d = rig({ deleteEntry: () => once.call(() => undefined) });
    d.dispatch({ type: 'DELETE_ENTRY', lid: 'a' });
    await tick(20);
    expect(d.getState().error).toBe(notYetSavedText('ゴミ箱への移動', false));
    expect(d.getState().errorAbout, '返事待ちの字で「ゴミ箱へ移しました」を取り下げる手がかりを出した').toBeNull();
    once.settle({ ok: false, error: '断った' });
    await tick(20);
    expect(d.getState().error).toBe('「あ」をゴミ箱へ移せませんでした(一覧に戻しました): 断った');
    expect(d.getState().errorAbout?.lids).toEqual(['a']);
  });
  it('🔴 ゴミ箱: 遅れて書けたら、そう言う', async () => {
    const once = lateOnce();
    const d = rig({ deleteEntry: () => once.call(() => undefined) });
    d.dispatch({ type: 'DELETE_ENTRY', lid: 'a' });
    await tick(20);
    once.settle({ ok: true, result: null });
    await tick(20);
    expect(d.getState().notice).toBe('ゴミ箱への移動を保存しました(メインのタブから遅れて返事が来ました)');
  });
  it('🔴 名前: 遅れて書けたら、ほかのノートのリンクの字も直す(書けた後の手順を飛ばさない)', async () => {
    const once = lateOnce();
    const linked: string[] = [];
    const d = rig({
      renameEntry: () => once.call(() => stubStamps()),
      renameLinkTexts: async (a: { newTitle: string }) => {
        linked.push(a.newTitle);
        return { wrote: [] };
      },
    });
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: 'ああ' });
    await tick(20);
    expect(d.getState().error).toBe(notYetSavedText('名前の変更', false));
    expect(linked).toEqual([]);
    once.settle({ ok: true, result: stubStamps() });
    await tick(20);
    expect(linked, '遅れて書けた後に、リンクの字を直していない').toEqual(['ああ']);
  });
  it('🔴 名前: 遅れて断られたら、今までどおりの断り(ノートを控える)', async () => {
    const once = lateOnce();
    const d = rig({ renameEntry: () => once.call(() => stubStamps()) });
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: 'ああ' });
    await tick(20);
    once.settle({ ok: false, error: '断った' });
    await tick(20);
    expect(d.getState().error).toBe('「ああ」に名前を変えられませんでした(画面の名前も元に戻しました): 断った');
    expect(d.getState().errorAbout?.lids).toEqual(['a']);
  });
  it('🔴 作ったノート(コピー)の保存: 返事が来ないうちは「保存できませんでした」と言わない / 遅れて書けたら保存済みにする', async () => {
    const once = lateOnce();
    const d = rig({ persistEntry: () => once.call(() => stubStamps()) });
    d.dispatch({ type: 'CREATE_ENTRY', archetype: 'text', lid: 'n1', title: 'メモ', body: 'ab', edit: false });
    await tick(20);
    expect(d.getState().error).toBe(notYetSavedText('「メモ」', false));
    expect(d.getState().errorAbout, '返事待ちで「作りました / コピーしました」を取り下げる手がかりを出した').toBeNull();
    once.settle({ ok: true, result: stubStamps() });
    await tick(20);
    expect(d.getState().notice).toBe('「メモ」を保存しました(メインのタブから遅れて返事が来ました)');
  });
  it('🔴 作ったノートの保存: 遅れて断られたら今までどおりの断り(ノートを控える)', async () => {
    const once = lateOnce();
    const d = rig({ persistEntry: () => once.call(() => stubStamps()) });
    d.dispatch({ type: 'CREATE_ENTRY', archetype: 'text', lid: 'n1', title: 'メモ', body: 'ab', edit: false });
    await tick(20);
    once.settle({ ok: false, error: '断った' });
    await tick(20);
    expect(d.getState().errorAbout?.lids).toEqual(['n1']);
  });
  it('⚠ 対照: ふつうの断り(時間切れでない)は今までどおりすぐ言う', async () => {
    const d = rig({
      deleteEntry: async () => {
        throw new Error('断った');
      },
    });
    d.dispatch({ type: 'DELETE_ENTRY', lid: 'a' });
    await tick(20);
    expect(d.getState().error).toBe('「あ」をゴミ箱へ移せませんでした(一覧に戻しました): 断った');
  });
});
