/**
 * 🔴 **時間で消えた「元に戻す」も「直前の操作」に残り、後から押せる**(#2388 / 外部レビュー Q-079。#2384 の続き)。
 *
 * 開発版の画面(1 回): ゴミ箱へ移した時の「元に戻す」が、7 秒で消えると「直前の操作」に残らなかった。原因は情報ペインの
 * 「○○を戻す」と同じ ── 各部品の時計が、控える口(浮き札の寿命の口)を通らずに知らせを降ろしていた。
 * 見る物:
 * - 降ろす**前**に控えが呼ばれる(ゴミ箱・題名・スタック・目次で飛んだ)
 * - 「直前の操作」から押すと戻る / 同じ押し口を「直前の操作」の外(ショートカットキーの道)から押しても、時間切れの後は何もしない
 * - 🔴 その間に直した字を古い字で上書きしない(題名をもう一度変えていたら戻さない / 戻して直したノートはゴミ箱から上書きしない)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { setOfferKeeper } from '../../src/adapter/ui/render/offer-keep';
import { clearTrashOffer, currentTrashOffer, offerTrashUndo, TRASH_OFFER_MS } from '../../src/adapter/ui/render/trash-undo';
import { clearRenameOffer, currentRenameOffer, renameOfferingUndo, RENAME_OFFER_MS } from '../../src/adapter/ui/render/rename-undo';
import { clearStackOffer, offerStackClearUndo, STACK_OFFER_MS } from '../../src/adapter/ui/render/stack-undo';
import { clearJumpBackOffer, JUMP_BACK_OFFER_MS, offerJumpBack, snapshotScroll } from '../../src/adapter/ui/render/jump-back';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));
function meta(lid: string, title: string, order: number): EntryMeta {
  return { lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: order, status: null, date: null, archived: false, bodyChars: null };
}

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  clearTrashOffer();
  clearRenameOffer();
  clearStackOffer();
  clearJumpBackOffer();
  setOfferKeeper(null);
  vi.useRealTimers();
  document.body.innerHTML = '';
});

function rig(over: Record<string, unknown> = {}): { d: Dispatcher; root: HTMLElement; sent: Array<{ type: string } & Record<string, unknown>> } {
  const d = new Dispatcher();
  connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async () => '本文\n',
    deleteEntry: async () => {},
    renameEntry: async () => stubStamps(),
    listTrash: async () => [],
    ...over,
  } as never);
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', '買い物', 1), meta('b', '旅行', 2)], relations: [] });
  const sent: Array<{ type: string } & Record<string, unknown>> = [];
  const orig = d.dispatch.bind(d);
  d.dispatch = ((a: { type: string }) => {
    sent.push(a as never);
    return orig(a as never);
  }) as typeof d.dispatch;
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  document.body.append(root);
  stop = bindActions(root, d);
  return { d, root, sent };
}

/** 「直前の操作」の押し口(main.ts が写す物と同じ属性)。`inKept=false` は同じ押し口を外に置いた物(ショートカットキーの道の代わり)。 */
function keptButton(root: HTMLElement, action: string, inKept = true): HTMLButtonElement {
  const box = document.createElement('div');
  if (inKept) box.setAttribute('data-pkc-field', 'popover-kept-actions');
  const b = document.createElement('button');
  b.setAttribute('data-pkc-action', action);
  b.textContent = '元に戻す';
  box.append(b);
  root.append(box);
  return b;
}

describe('#2388 時間で消えた「元に戻す」(ゴミ箱・題名・スタック)', () => {
  it('🔴 ゴミ箱: 降ろす前に控え、「直前の操作」から押すと戻す', async () => {
    const { d, root, sent } = rig({ listTrash: async () => [{ id: 'rev-a', entry_lid: 'a' }] });
    vi.useFakeTimers();
    let shownAtKeep: string | null | undefined;
    setOfferKeeper(() => void (shownAtKeep = d.getState().notice));
    d.dispatch({ type: 'DELETE_ENTRY', lid: 'a' });
    offerTrashUndo(d, [{ lid: 'a', title: '買い物', order: 1 }]);
    const msg = d.getState().notice;
    vi.advanceTimersByTime(TRASH_OFFER_MS + 1);
    vi.useRealTimers();
    expect(shownAtKeep, '降ろす前に控えていない').toBe(msg);
    expect(currentTrashOffer(), '前提: 時間で降ろしていない').toBeNull();
    // 対照: 「直前の操作」の外から押しても(ショートカットキーの道)、時間切れの後は何もしない
    keptButton(root, 'undo-trash', false).click();
    await tick();
    expect(sent.some((a) => a.type === 'UNDO_TRASH'), '時間切れの後に外の道で戻した').toBe(false);
    keptButton(root, 'undo-trash').click();
    await tick();
    const undo = sent.find((a) => a.type === 'UNDO_TRASH');
    expect(undo, '「直前の操作」から押しても戻らない').toBeDefined();
    expect(undo!['lids']).toEqual(['a']);
    expect(sent.some((a) => a.type === 'RESTORE_TRASH' && a['entryLid'] === 'a'), 'ゴミ箱から戻す要求が出ない').toBe(true);
    // 2 度目は何もしない
    const n = sent.filter((a) => a.type === 'UNDO_TRASH').length;
    keptButton(root, 'undo-trash').click();
    expect(sent.filter((a) => a.type === 'UNDO_TRASH').length, '2 度戻した').toBe(n);
  });

  it('🔴 ゴミ箱: その間に戻して直したノートは、後から押しても古い字で上書きしない', async () => {
    const { d, root, sent } = rig({ listTrash: async () => [{ id: 'rev-a', entry_lid: 'a' }] });
    vi.useFakeTimers();
    setOfferKeeper(() => {});
    offerTrashUndo(d, [{ lid: 'a', title: '買い物', order: 1 }]);
    vi.advanceTimersByTime(TRASH_OFFER_MS + 1);
    vi.useRealTimers();
    // 'a' は一覧に居る(戻して直した後)── ゴミ箱の行が残っていても戻さない
    keptButton(root, 'undo-trash').click();
    await tick();
    expect(sent.some((a) => a.type === 'UNDO_TRASH'), '前提: 押しが届いていない').toBe(true);
    expect(sent.some((a) => a.type === 'RESTORE_TRASH'), '居るノートをゴミ箱の古い版で上書きしようとした').toBe(false);
    expect(d.getState().error ?? '').toContain('同じ ID のノートがあるため戻せませんでした');
  });

  it('🔴 題名: 「直前の操作」から押すと戻り、その間にもう一度変えていたら戻さない', () => {
    const { d, root } = rig();
    vi.useFakeTimers();
    let kept = 0;
    setOfferKeeper(() => void kept++);
    renameOfferingUndo(d, 'a', () => d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: '買い物リスト' }));
    vi.advanceTimersByTime(RENAME_OFFER_MS + 1);
    expect(kept, '降ろす前に控えていない').toBe(1);
    expect(currentRenameOffer()).toBeNull();
    keptButton(root, 'undo-rename').click();
    expect(d.getState().entryMetas.get('a')?.title, '「直前の操作」から押しても戻らない').toBe('買い物');
    // その間に直した字は守る
    renameOfferingUndo(d, 'b', () => d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'b', title: '旅行の計画' }));
    vi.advanceTimersByTime(RENAME_OFFER_MS + 1);
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'b', title: '旅行の計画(直した)' });
    keptButton(root, 'undo-rename').click();
    expect(d.getState().entryMetas.get('b')?.title, 'その間に直した字を古い字で上書きした').toBe('旅行の計画(直した)');
    expect(d.getState().notice).toContain('戻せるものがありません');
  });

  it('スタック: 「直前の操作」から押すと載せ直す', () => {
    const { d, root } = rig();
    vi.useFakeTimers();
    let kept = 0;
    setOfferKeeper(() => void kept++);
    offerStackClearUndo(d, ['a']);
    vi.advanceTimersByTime(STACK_OFFER_MS + 1);
    expect(kept).toBe(1);
    keptButton(root, 'undo-stack-clear').click();
    expect(d.getState().splitLids, '載せ直していない').toContain('a');
  });
  it('目次で飛んだ: 「直前の操作」から押すと元の位置へ戻る', () => {
    const { d, root } = rig();
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    const box = document.createElement('div');
    const inner = document.createElement('p');
    box.append(inner);
    root.append(box);
    box.scrollTop = 0;
    vi.useFakeTimers();
    let kept = 0;
    setOfferKeeper(() => void kept++);
    offerJumpBack(d, snapshotScroll(inner), '見出し');
    vi.advanceTimersByTime(JUMP_BACK_OFFER_MS + 1);
    expect(kept).toBe(1);
    keptButton(root, 'undo-jump').click();
    expect(d.getState().notice, '戻っていない').toBe('元の位置へ戻りました');
  });
});
