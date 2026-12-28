/** @vitest-environment happy-dom */
/**
 * 🔴 **2 ペインで移した / コピーした直後の「元に戻す」も、7 秒で消えた後に「直前の操作」から押せる**(#2397 / Q-079 の続き)。
 *
 * 直す前: 7 秒の時計で降ろす時に控えず(`keepOfferActions` を呼ばない)、中身も捨てていたので、「メッセージ」の
 * 「直前の操作」に残らなかった(#2388 はゴミ箱・名前・スタック・ジャンプだけ)。
 * 見る物: 消えた後に「直前の操作」から押すと戻る / その間に別の場所へ動かした物・直した複製は、古い物で上書きしない /
 * 対照: 画面の下の口(控えではない)からは消えた後は押せない。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { setOfferKeeper } from '../../src/adapter/ui/render/offer-keep';
import {
  clearDualMoveOffer,
  DUAL_MOVE_OFFER_MS,
  offerDualCopyUndo,
  offerDualMoveUndo,
} from '../../src/adapter/ui/render/dual-move-undo';

const meta = (lid: string, title: string, order: number, archetype = 'text'): EntryMeta => ({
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

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  clearDualMoveOffer();
  setOfferKeeper(null);
  vi.useRealTimers();
  document.body.innerHTML = '';
});

function app() {
  const d = new Dispatcher();
  d.dispatch({
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta('a', 'あ', 1), meta('c', 'あ(コピー)', 4), meta('f1', 'はこ', 2, 'folder'), meta('f2', 'たな', 3, 'folder')],
    relations: [{ id: 'r0', fromLid: 'f1', toLid: 'a', kind: 'structural', createdAt: null, updatedAt: null }],
  });
  const sent: { type: string; lids?: readonly string[] }[] = [];
  const orig = d.dispatch.bind(d);
  d.dispatch = ((a: { type: string; lids?: readonly string[] }) => {
    sent.push(a);
    return orig(a as never);
  }) as typeof d.dispatch;
  const root = document.createElement('div');
  document.body.append(root);
  stop = bindActions(root, d);
  let kept = 0;
  setOfferKeeper(() => {
    kept += 1;
  });
  const parent = (): string | null =>
    d.getState().relations.find((r) => r.kind === 'structural' && r.toLid === 'a')?.fromLid ?? null;
  /** 押す: `kept` = 「メッセージ」の「直前の操作」から / それ以外 = 画面の下の口から。 */
  const press = (fromKept: boolean): void => {
    const b = document.createElement('button');
    b.setAttribute('data-pkc-action', 'undo-dual-move');
    if (fromKept) {
      const box = document.createElement('div');
      box.setAttribute('data-pkc-field', 'popover-kept-actions');
      box.append(b);
      root.append(box);
    } else root.append(b);
    b.click();
  };
  const moveToF2 = (): void => {
    d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f2', relationId: 'r1' });
    offerDualMoveUndo(d, [{ lid: 'a', from: 'f1', to: 'f2' }], '1 件を「たな」へ移しました');
  };
  return { d, sent, root, kept: () => kept, parent, press, moveToF2 };
}

describe('#2397 2 ペインの「元に戻す」は消えた後も「直前の操作」から押せる', () => {
  it('🔴 移す: 7 秒で消えても控え、「直前の操作」から押すと元のフォルダへ戻る', () => {
    vi.useFakeTimers();
    const a = app();
    a.moveToF2();
    expect(a.parent(), '前提: 移っている').toBe('f2');
    vi.advanceTimersByTime(DUAL_MOVE_OFFER_MS + 50);
    expect(a.kept(), '7 秒で消える時に「直前の操作」へ控えていない').toBe(1);
    a.press(false);
    expect(a.parent(), '対照: 画面の下の口からは、消えた後は戻さない').toBe('f2');
    a.press(true);
    expect(a.parent(), '「直前の操作」から押しても戻らない').toBe('f1');
  });

  it('🔴 移す: 消えた後に別の場所へ動かしていたら、後から押しても上書きしない', () => {
    vi.useFakeTimers();
    const a = app();
    a.moveToF2();
    vi.advanceTimersByTime(DUAL_MOVE_OFFER_MS + 50);
    a.d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: null, relationId: 'r2' });
    a.press(true);
    expect(a.parent(), 'その後に動かした場所を古い場所で上書きした').toBe(null);
    expect(a.d.getState().notice).toBe('戻せるものがありません(移した後に、別の場所へ動かしています)');
  });

  it('🔴 移す: 消えた後に新しく移したら、古い控えは使わない(戻すのは新しい 1 手だけ・1 回だけ)', () => {
    vi.useFakeTimers();
    const a = app();
    a.moveToF2();
    vi.advanceTimersByTime(DUAL_MOVE_OFFER_MS + 50);
    a.d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f1', relationId: 'r3' });
    offerDualMoveUndo(a.d, [{ lid: 'a', from: 'f2', to: 'f1' }], '1 件を「はこ」へ移しました');
    a.press(true);
    expect(a.parent(), '戻すのは新しい 1 手(f1 → f2)').toBe('f2');
    a.press(true);
    expect(a.parent(), '2 回目の押しで古い控えを使った').toBe('f2');
  });

  it('🔴 コピー: 7 秒で消えても控え、押すと複製をゴミ箱へ入れる', () => {
    vi.useFakeTimers();
    const a = app();
    offerDualCopyUndo(a.d, ['c'], '1 件をコピーしました');
    vi.advanceTimersByTime(DUAL_MOVE_OFFER_MS + 50);
    expect(a.kept()).toBe(1);
    a.press(true);
    expect(a.sent.find((s) => s.type === 'DELETE_ENTRIES')?.lids).toEqual(['c']);
  });

  it('🔴 コピー: 消えた後に複製を直していたら、後から押してもゴミ箱へ入れない', () => {
    vi.useFakeTimers();
    const a = app();
    offerDualCopyUndo(a.d, ['c'], '1 件をコピーしました');
    vi.advanceTimersByTime(DUAL_MOVE_OFFER_MS + 50);
    a.d.dispatch({ type: 'ENTRY_STAMPED', lid: 'c', createdAt: '2026-12-28T00:00:00Z', updatedAt: '2026-12-28T00:05:00Z' });
    a.press(true);
    expect(a.sent.some((s) => s.type === 'DELETE_ENTRIES'), '直した複製をゴミ箱へ入れた').toBe(false);
    expect(a.d.getState().notice).toBe('戻せるものがありません(コピーした後に、複製を直しています)');
  });

  it('⚠ 対照: 7 秒の間に押した時は今までどおり(直していても作った複製をゴミ箱へ入れる)', () => {
    vi.useFakeTimers();
    const a = app();
    offerDualCopyUndo(a.d, ['c'], '1 件をコピーしました');
    a.d.dispatch({ type: 'ENTRY_STAMPED', lid: 'c', createdAt: '2026-12-28T00:00:00Z', updatedAt: '2026-12-28T00:05:00Z' });
    a.press(false);
    expect(a.sent.find((s) => s.type === 'DELETE_ENTRIES')?.lids).toEqual(['c']);
  });
});
