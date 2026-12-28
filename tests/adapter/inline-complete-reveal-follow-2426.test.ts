/** @vitest-environment happy-dom */
/**
 * 🔴 **候補の小窓: 選んだ行が件数の行に隠れない / 欄が動いたら付いていく**(#2426 / #2427 / 外部レビュー Q-096)。
 *
 * 直す前:
 * - いちばん下の候補を ↓ で選ぶと、`scrollIntoView({ block: 'nearest' })` が行を小窓の下端に合わせ、
 *   下に残る件数の行(`sticky`)の下に入って、2 段目が読めなかった(#2425 の副作用)。
 * - 小窓は窓の `resize` と `scroll` しか聞かず、窓の幅を変えた時やペインの境目を動かした時に前の位置に残った。
 * happy-dom には配置が無いので、行と件数の行の位置(`getBoundingClientRect`)と `ResizeObserver` を差し替えて測る。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bindInlineComplete, revealAboveNote, withCompleteNote, type CompleteItem } from '../../src/adapter/ui/render/inline-complete';

const REGION = '[data-pkc-region="inline-complete"]';
const NOTE = '[data-pkc-field="inline-complete-note"]';

const rect = (top: number, bottom: number): DOMRect =>
  ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

function setup(list: readonly CompleteItem[]) {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.innerHTML = '<div data-pkc-region="detail"><textarea data-pkc-field="editor-body"></textarea></div>';
  document.body.append(root);
  const ta = root.querySelector('textarea')!;
  const unbind = bindInlineComplete(root, { items: () => list });
  const type = (v: string): void => {
    ta.focus();
    ta.value = v;
    ta.setSelectionRange(v.length, v.length);
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  const down = (): void => {
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  };
  return { root, ta, type, down, unbind, menu: () => root.querySelector<HTMLElement>(REGION) };
}

const items = (n: number): CompleteItem[] =>
  Array.from({ length: n }, (_, i) => ({ title: `報告${String(i + 1)}`, sub: '添え書き', stacked: true, accept: () => undefined }));

describe('#2426 選んだ行を件数の行の上まで送る', () => {
  it('🔴 件数の行と重なった分だけ送る / 重ならなければ送らない / 件数の行が無ければ何もしない', () => {
    const list = document.createElement('div');
    const sel = document.createElement('div');
    const note = document.createElement('div');
    note.setAttribute('data-pkc-field', 'inline-complete-note');
    list.append(sel, note);
    note.getBoundingClientRect = () => rect(300, 324);
    sel.getBoundingClientRect = () => rect(290, 330);
    list.scrollTop = 0;
    revealAboveNote(list, sel);
    // happy-dom の scrollTop は配置が無くても値を持つ
    expect(list.scrollTop).toBe(30);
    sel.getBoundingClientRect = () => rect(250, 290);
    list.scrollTop = 0;
    revealAboveNote(list, sel);
    expect(list.scrollTop, '重ならない時は送らない(上へ送る時と同じ)').toBe(0);
    note.remove();
    sel.getBoundingClientRect = () => rect(290, 330);
    revealAboveNote(list, sel);
    expect(list.scrollTop, '件数の行が無い時は何もしない').toBe(0);
  });

  it('🔴 ↓ で選んだ時に通る(小窓の描き直しから呼ばれる)', () => {
    const s = setup(withCompleteNote(items(8), '12 件のうち 8 件を出しています。続けて打つと絞れます'));
    // 描き直すたびに新しい行ができるので、行の位置は原型で差し替える
    const orig = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.matches(NOTE)) return rect(300, 324);
      if (this.getAttribute('aria-selected') === 'true') return rect(290, 330);
      return orig.call(this);
    };
    try {
      s.type('@報');
      const m = s.menu()!;
      m.scrollTop = 0;
      s.down();
      expect(s.menu()!.scrollTop).toBe(30);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = orig;
      s.unbind();
    }
  });
});

describe('#2427 欄の大きさが変わったら小窓を置き直す', () => {
  const win = window as unknown as { ResizeObserver?: unknown };
  const saved = win.ResizeObserver;
  afterEach(() => {
    win.ResizeObserver = saved;
  });

  it('🔴 開いている間だけ欄を見て、変わったら置き直し、閉じたら外す', () => {
    const seen: { target: Element; cb: () => void; off: boolean }[] = [];
    win.ResizeObserver = class {
      private rec: { target: Element; cb: () => void; off: boolean } | null = null;
      constructor(private cb: () => void) {}
      observe(t: Element): void {
        this.rec = { target: t, cb: this.cb, off: false };
        seen.push(this.rec);
      }
      disconnect(): void {
        if (this.rec !== null) this.rec.off = true;
      }
    };
    const s = setup(items(3));
    s.type('@報');
    expect(s.menu()).not.toBeNull();
    expect(seen.length).toBe(1);
    expect(seen[0]!.target).toBe(s.ta);
    // 欄が右へ動いた(ペインの境目を動かした等)
    const orig = s.ta.getBoundingClientRect.bind(s.ta);
    s.ta.getBoundingClientRect = () => ({ ...orig(), left: 120, top: 200 }) as DOMRect;
    const before = s.menu()!.style.top;
    seen[0]!.cb();
    expect(s.menu()!.style.top, '欄の位置に合わせて置き直す').not.toBe(before);
    s.ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(s.menu()).toBeNull();
    expect(seen[0]!.off, '閉じたら見るのをやめる').toBe(true);
    s.unbind();
  });

  it('対照: ResizeObserver の無い環境でも開ける', () => {
    win.ResizeObserver = undefined;
    const s = setup(items(3));
    s.type('@報');
    expect(s.menu()).not.toBeNull();
    s.unbind();
  });
});
