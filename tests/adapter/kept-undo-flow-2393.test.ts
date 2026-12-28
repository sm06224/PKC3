/**
 * 🔴 **時計で消えた「元に戻す」が、画面と同じ流れで「直前の操作」に残る**(#2393 / 外部レビュー Q-079。#2384・#2388 の直し残し)。
 *
 * 開発版の画面(ゴミ箱・情報ペイン、各 1 回): 7 秒で消えた後、「メッセージ」を開いても「直前の操作」が出なかった。
 * 原因: 控えは呼ばれていた(#2388)が、`main.ts` の描画が「画面下に字が出ている間は毎回」直前の操作を空にしていた。時計で
 * 降ろした後も札には同じ字が 30 秒残る(押す口を持つ知らせの寿命)ので、控えたそばから消えた。#2388 の test は部品だけを
 * 通し、この描画の口を通っていなかった。
 * 見る物: `main.ts` と同じ配線(state の知らせ → 札の寿命 → 押し口の描画 → 控え)で、7 秒で消えた後・札の寿命が切れた後も
 * 「直前の操作」に残り、押すと戻る / 対照: 新しい知らせが出たら空になる。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { setOfferKeeper } from '../../src/adapter/ui/render/offer-keep';
import { createStatusNotices, STATUS_ACTION_VISIBLE_MS, type StatusNotices } from '../../src/adapter/ui/render/status-lifetime';
import { paintStatusUndo } from '../../src/adapter/ui/render/status-open';
import { snapshotKeptActions, type KeptAction } from '../../src/adapter/ui/render/message-entry';
import { clearTrashOffer, offerTrashUndo, TRASH_OFFER_MS } from '../../src/adapter/ui/render/trash-undo';
import { clearPaneFoldOffer, offerPaneRestore, PANE_FOLD_OFFER_MS } from '../../src/adapter/ui/render/pane-fold-offer';

function meta(lid: string, title: string, order: number): EntryMeta {
  return { lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: order, status: null, date: null, archived: false, bodyChars: null };
}

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  clearTrashOffer();
  clearPaneFoldOffer();
  setOfferKeeper(null);
  vi.useRealTimers();
  document.body.innerHTML = '';
});

/** `main.ts` と同じ配線(札の寿命・押し口の描画・控え・新しい知らせで空にする)。 */
function app(): { d: Dispatcher; root: HTMLElement; kept: () => readonly KeptAction[]; sent: string[]; notices: StatusNotices } {
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', '買い物', 1)], relations: [] });
  const sent: string[] = [];
  const orig = d.dispatch.bind(d);
  d.dispatch = ((a: { type: string }) => {
    sent.push(a.type);
    return orig(a as never);
  }) as typeof d.dispatch;
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  const status = document.createElement('div');
  status.setAttribute('data-pkc-region', 'status');
  const btn = document.createElement('button');
  btn.setAttribute('data-pkc-field', 'status-undo');
  btn.hidden = true;
  status.append(btn);
  root.append(status);
  document.body.append(root);
  stop = bindActions(root, d);
  let kept: readonly KeptAction[] = [];
  const keep = (): void => {
    const k = snapshotKeptActions(status);
    if (k.length > 0) kept = k;
  };
  // main.ts の `paint`(画面下の描画)。⚠ 直す前は、ここで「字が出ている間は毎回」直前の操作を空にしていた
  const paint = (): void => {};
  const notices: StatusNotices = createStatusNotices({
    post: () => {},
    paint,
    paintActions: () => {
      const ok = paintStatusUndo(btn, d.getState(), notices.noticeLine());
      btn.hidden = !ok;
      return ok;
    },
    expire: (text) => {
      keep();
      d.dispatch({ type: 'NOTICE_EXPIRED', message: text });
    },
    // main.ts と同じ: 新しい知らせが押し口を持つ時だけ空にする(#2397)
    onNewNotice: () => {
      if (snapshotKeptActions(status).length > 0) kept = [];
    },
  });
  setOfferKeeper(keep);
  let shown: string | null = null;
  d.onState((s) => {
    if (s.notice === null) shown = null;
    if (s.notice !== null && s.notice !== shown) {
      shown = s.notice;
      notices.show(s.notice, { post: false });
      return;
    }
    // main.ts と同じ: state が動くたびに描き、札の時計を合わせる
    paint();
    notices.settle();
  });
  return { d, root, kept: () => kept, sent, notices };
}

function pressKept(root: HTMLElement, k: KeptAction): void {
  const box = document.createElement('div');
  box.setAttribute('data-pkc-field', 'popover-kept-actions');
  const b = document.createElement('button');
  for (const [n, v] of Object.entries(k.attrs)) b.setAttribute(n, v);
  b.textContent = k.label;
  box.append(b);
  root.append(box);
  b.click();
}

describe('#2393 時計で消えた押し口は、画面と同じ流れで「直前の操作」に残る', () => {
  it('🔴 ゴミ箱: 7 秒で消えた後も、札の寿命が切れた後も残り、押すと戻す', () => {
    vi.useFakeTimers();
    const a = app();
    offerTrashUndo(a.d, [{ lid: 'a', title: '買い物', order: 1 }]);
    vi.advanceTimersByTime(TRASH_OFFER_MS + 50);
    expect(a.kept().map((k) => k.label), '7 秒で消えた後に「直前の操作」が空').toEqual(['元に戻す']);
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS + 1000);
    expect(a.kept().map((k) => k.label), '札の寿命が切れた後に空になった').toEqual(['元に戻す']);
    pressKept(a.root, a.kept()[0]!);
    expect(a.sent, '「直前の操作」から押しても戻さない').toContain('UNDO_TRASH');
  });

  it('🔴 情報ペイン: 7 秒で消えた後も残る', () => {
    vi.useFakeTimers();
    const a = app();
    offerPaneRestore(a.d, 'inspector');
    vi.advanceTimersByTime(PANE_FOLD_OFFER_MS + 50);
    expect(a.kept().map((k) => k.label)).toEqual(['情報ペインを戻す']);
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS + 1000);
    expect(a.kept().map((k) => k.label)).toEqual(['情報ペインを戻す']);
  });

  it('対照: 押し口を持つ新しい知らせが出たら「直前の操作」は入れ替わる(空→新しい控え)', () => {
    vi.useFakeTimers();
    const a = app();
    offerTrashUndo(a.d, [{ lid: 'a', title: '買い物', order: 1 }]);
    vi.advanceTimersByTime(TRASH_OFFER_MS + 50);
    expect(a.kept().length, '前提: 控えていない').toBe(1);
    offerPaneRestore(a.d, 'inspector');
    expect(a.kept(), '押し口を持つ新しい知らせの後も前の押し口が残った').toEqual([]);
  });

  it('🔴 #2397: 戻す物の無い知らせ(リンクをコピーしました)では「直前の操作」は消えない', () => {
    vi.useFakeTimers();
    const a = app();
    offerTrashUndo(a.d, [{ lid: 'a', title: '買い物', order: 1 }]);
    vi.advanceTimersByTime(TRASH_OFFER_MS + 50);
    expect(a.kept().length, '前提: 控えていない').toBe(1);
    a.d.dispatch({ type: 'OP_NOTICE', message: 'リンクをコピーしました' });
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS + 1000);
    expect(a.kept().map((k) => k.label), 'コピーの知らせで控えが消えた').toEqual(['元に戻す']);
    pressKept(a.root, a.kept()[0]!);
    expect(a.sent).toContain('UNDO_TRASH');
  });
});
