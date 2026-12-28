/** @vitest-environment happy-dom */
/**
 * 🔴 **境目の線で畳んだ直後の「○○を戻す」**(#2380 / 外部レビュー Q-078)。
 *
 * 観測点: 線を押して / 線を引いて畳むと、知らせと押し口が出て、押すと戻る。
 * 対照群: 線でない口(「…」の一覧など)から畳んだ時は出さない / もう出ているペインを畳み直さない / 時間で降ろす。
 * ⚠ 常に出る目印は足さない(user 指示 2026-11-22「目立ちすぎ」)── 帯の `::after` が今も `content: none` のままかも見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { installPaneResize } from '../../src/adapter/ui/render/pane-resize';
import { AppendBoxRenderer } from '../../src/adapter/ui/render/append-box';
import { appPanes } from '../../src/adapter/ui/render/pane-visibility';
import { paintStatusUndo } from '../../src/adapter/ui/render/status-open';
import { clearPaneFoldOffer, currentPaneFoldOffer, offerPaneRestore, PANE_FOLD_OFFER_MS, setPaneFoldKeeper } from '../../src/adapter/ui/render/pane-fold-offer';
import { snapshotKeptActions, type KeptAction } from '../../src/adapter/ui/render/message-entry';
import { blocksFor, decl, stripComments, withoutMedia } from '../helpers/css-blocks';

let detach: (() => void) | null = null;
let stopBind: (() => void) | null = null;
let d: Dispatcher;

function mounted(): HTMLElement {
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  document.body.append(root);
  const regions = buildShell(root);
  new AppendBoxRenderer(regions.append);
  d = new Dispatcher();
  stopBind = bindActions(root, d);
  detach = installPaneResize(root, { onGripFold: (id) => offerPaneRestore(d, id) });
  return root;
}

const shellOf = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-pkc-region="shell"]')!;
const hidden = (root: HTMLElement): string => shellOf(root).getAttribute('data-pkc-hidden-panes') ?? '';
const grip = (root: HTMLElement, pane: string) => root.querySelector<HTMLButtonElement>(`[data-pkc-region="pane-grip"][data-pkc-pane="${pane}"]`)!;
function measure(el: HTMLElement, box: { width?: number; height?: number }): void {
  el.getBoundingClientRect = () => ({ width: box.width ?? 0, height: box.height ?? 0 }) as DOMRect;
}
function drag(g: HTMLElement, dx: number, dy: number): void {
  const opts = { bubbles: true, pointerId: 1, button: 0 };
  g.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: 0, clientY: 0 }));
  document.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: dx, clientY: dy }));
  document.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: dx, clientY: dy }));
  g.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}
/** 画面の下の押し口を塗って返す(`main.ts` と同じ `paintStatusUndo`)。 */
function statusButton(root: HTMLElement): HTMLButtonElement | null {
  const btn = document.createElement('button');
  root.append(btn);
  return paintStatusUndo(btn, d.getState(), d.getState().notice ?? '') ? btn : null;
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  appPanes.setHidden([]);
});
afterEach(() => {
  detach?.();
  stopBind?.();
  detach = null;
  stopBind = null;
  clearPaneFoldOffer();
  setPaneFoldKeeper(null);
  vi.useRealTimers();
});

describe('境目の線で畳んだ直後の「○○を戻す」(#2380 / Q-078)', () => {
  it('🔴 右の情報ペインの線を押して畳む → 知らせと「情報ペインを戻す」が出て、押すと戻る', () => {
    const root = mounted();
    grip(root, 'inspector').click();
    expect(hidden(root), '前提: 畳めていない').toBe('inspector');
    expect(d.getState().notice, '知らせが出ない').toBe('情報ペインを折りたたみました(境目の線を押すと戻ります)');
    const btn = statusButton(root);
    expect(btn, '押し口が出ない').not.toBeNull();
    expect(btn!.getAttribute('data-pkc-action')).toBe('restore-pane');
    expect(btn!.getAttribute('data-pkc-pane')).toBe('inspector');
    expect(btn!.textContent, '「戻す」だけの字になっている').toBe('情報ペインを戻す');
    btn!.click();
    expect(hidden(root), '戻っていない').toBe('');
    expect(d.getState().notice).toBe('情報ペインを戻しました');
    expect(currentPaneFoldOffer(), '押した後も持っている').toBeNull();
  });

  it('🔴 左の一覧の線を引いて畳む → 「一覧ペインを戻す」が出て、押すと戻る', () => {
    const root = mounted();
    const side = root.querySelector<HTMLElement>('[data-pkc-region="sidebar"]')!;
    measure(side, { width: 300 });
    drag(grip(root, 'sidebar'), -280, 0);
    expect(hidden(root), '前提: 引いて畳めていない').toBe('sidebar');
    expect(currentPaneFoldOffer()?.pane).toBe('sidebar');
    const btn = statusButton(root);
    expect(btn?.textContent).toBe('一覧ペインを戻す');
    btn!.click();
    expect(hidden(root)).toBe('');
  });

  it('対照: 線でない口(「…」の一覧など)から畳んだ時は出さない', () => {
    const root = mounted();
    const menu = document.createElement('button');
    menu.setAttribute('data-pkc-action', 'toggle-pane');
    menu.setAttribute('data-pkc-pane', 'inspector');
    root.append(menu);
    menu.click();
    expect(hidden(root), '前提: 畳めていない').toBe('inspector');
    expect(currentPaneFoldOffer(), '線でない口で知らせを出した').toBeNull();
    expect(statusButton(root)).toBeNull();
  });

  it('対照: 線を押して戻した時は出さない / もう出ているペインを、残った押し口で畳み直さない', () => {
    const root = mounted();
    grip(root, 'inspector').click();
    const btn = statusButton(root)!;
    grip(root, 'inspector').click();
    expect(hidden(root), '前提: 線で戻せていない').toBe('');
    expect(currentPaneFoldOffer(), '戻した時に知らせを出した').toBeNull();
    // 「直前の操作」に残った押し口を後から押した
    btn.click();
    expect(hidden(root), 'もう出ているペインを畳み直した').toBe('');
    expect(d.getState().notice).toBe('情報ペインはもう出ています');
  });

  it('数秒で知らせごと降ろす', () => {
    vi.useFakeTimers();
    const root = mounted();
    grip(root, 'inspector').click();
    expect(d.getState().notice).not.toBeNull();
    vi.advanceTimersByTime(PANE_FOLD_OFFER_MS + 1);
    expect(d.getState().notice, '降ろしていない').toBeNull();
    expect(currentPaneFoldOffer()).toBeNull();
  });

  it('常に出る目印は足していない(左右の境目の `⋮` は出さないまま。user 指示 2026-11-22)', () => {
    const css = withoutMedia(stripComments(readFileSync('src/styles/app.css', 'utf8')));
    const blocks = blocksFor(css, "[data-pkc-region='pane-grip']:not([data-pkc-axis='y'])::after");
    expect(blocks.length, '規則が見つからない(検査の空振り)').toBeGreaterThan(0);
    expect(blocks.some((b) => decl('content', 'none').test(b)), '左右の境目に常に出る目印が戻った').toBe(true);
  });
});

/**
 * 🔴 **7 秒で消えた「○○を戻す」が「メッセージ」の「直前の操作」に残る**(#2384 / Q-078 の直し残し)。
 * 開発版の画面(1 回): 消えた後、「直前の操作」にボタンが無かった(お知らせの字と違う)。⚠ 直す前の test は「降ろす」しか見ていなかった。
 * 見る物: 時間で降ろす**前**に控えが呼ばれ、その時は押し口がまだ画面の下に在る / 控えた押し口を後で押すと戻る。
 */
describe('#2384 時間で消えた「○○を戻す」は「直前の操作」に残る', () => {
  it('🔴 降ろす前に控えが呼ばれ、控えた「情報ペインを戻す」を後で押すと戻る', () => {
    vi.useFakeTimers();
    const root = mounted();
    const status = document.createElement('div');
    root.append(status);
    const btn = document.createElement('button');
    btn.setAttribute('data-pkc-field', 'status-undo');
    status.append(btn);
    // main.ts と同じ: 知らせが変わるたびに画面の下の押し口を塗る
    const paint = (): void => {
      btn.hidden = !paintStatusUndo(btn, d.getState(), d.getState().notice ?? '');
    };
    d.onState(paint);
    let kept: KeptAction[] = [];
    let noticeAtKeep: string | null | undefined;
    setPaneFoldKeeper(() => {
      noticeAtKeep = d.getState().notice;
      kept = snapshotKeptActions(status);
    });
    grip(root, 'inspector').click();
    paint();
    expect(hidden(root), '前提: 畳めていない').toBe('inspector');
    expect(btn.hidden, '前提: 押し口が出ていない').toBe(false);
    vi.advanceTimersByTime(PANE_FOLD_OFFER_MS + 1);
    expect(noticeAtKeep, '控える前に知らせを降ろした(控えが呼ばれない)').toBe('情報ペインを折りたたみました(境目の線を押すと戻ります)');
    expect(kept.map((k) => k.label), '「直前の操作」に残らない').toEqual(['情報ペインを戻す']);
    expect(kept[0]!.attrs['data-pkc-action']).toBe('restore-pane');
    expect(kept[0]!.attrs['data-pkc-pane']).toBe('inspector');
    expect(d.getState().notice, '降ろしていない').toBeNull();
    // 「直前の操作」の押し口(属性を写した物)を後で押す
    const later = document.createElement('button');
    for (const [k, v] of Object.entries(kept[0]!.attrs)) later.setAttribute(k, v);
    later.textContent = kept[0]!.label;
    root.append(later);
    later.click();
    expect(hidden(root), '控えた押し口で戻らない').toBe('');
  });

  it('対照: 戻した後に時間が来ても控えない(押し口が無いので空のまま)', () => {
    vi.useFakeTimers();
    const root = mounted();
    let called = 0;
    setPaneFoldKeeper(() => void called++);
    grip(root, 'inspector').click();
    grip(root, 'inspector').click();
    vi.advanceTimersByTime(PANE_FOLD_OFFER_MS + 1);
    expect(called, '戻した後にも控えを呼んだ').toBe(0);
  });
});
