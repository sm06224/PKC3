/** @vitest-environment happy-dom */
/**
 * 🔴 **候補の小窓: 欄が動いたら付いていく**(#2427)。
 * (#2426 の「選んだ行を件数の行の上まで送る」は、件数の行を送りの箱の外に出した #2429 で要らなくなり、外した。
 *  隠れないことは `inline-complete-box-2429.test.ts` で見る)
 *
 * 直す前:
 * - 小窓は窓の `resize` と `scroll` しか聞かず、窓の幅を変えた時やペインの境目を動かした時に前の位置に残った。
 * happy-dom には配置が無いので、欄の位置(`getBoundingClientRect`)と `ResizeObserver` を差し替えて測る。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bindInlineComplete, type CompleteItem } from '../../src/adapter/ui/render/inline-complete';

const REGION = '[data-pkc-region="inline-complete"]';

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
