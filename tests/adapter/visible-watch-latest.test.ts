/** @vitest-environment happy-dom */
/**
 * 🔴 #2315 ── 見えたの便り(`IntersectionObserver`)が 2 回分まとめて届いたら、同じ要素はいちばん新しい 1 通で決める。
 * ⚠ 直す前は束を頭から読み、「見えた → もう見えない」の古いほうで、画面の外の図を打ち始めに焼き始めた
 *   (画面の自動テスト `mermaid.smoke.spec.ts` の #1467 が重い回だけ落ちた)。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { watchVisible } from '../../src/adapter/ui/render/visible-watch';

type Cb = (entries: IntersectionObserverEntry[]) => void;
let last: { cb: Cb; observed: Set<Element> } | null = null;
const real = globalThis.IntersectionObserver;
beforeEach(() => {
  globalThis.IntersectionObserver = class {
    observed = new Set<Element>();
    constructor(cb: Cb) {
      last = { cb, observed: this.observed };
    }
    observe(el: Element): void {
      this.observed.add(el);
    }
    unobserve(el: Element): void {
      this.observed.delete(el);
    }
    disconnect(): void {
      this.observed.clear();
    }
  } as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  globalThis.IntersectionObserver = real;
  last = null;
});
const entry = (target: Element, isIntersecting: boolean): IntersectionObserverEntry =>
  ({ target, isIntersecting }) as IntersectionObserverEntry;

describe('watchVisible (#2315)', () => {
  it('🔴 「見えた → もう見えない」が 1 束で届いたら呼ばない(観測は続ける)', () => {
    const seen: Element[] = [];
    const w = watchVisible((h) => seen.push(h));
    const top = document.createElement('div');
    const bottom = document.createElement('div');
    w.observe(top);
    w.observe(bottom);
    last!.cb([entry(bottom, true), entry(top, true), entry(bottom, false)]);
    expect(seen).toEqual([top]);
    // 後で本当に見えたら、そのとき呼ぶ(外さずに観測を続けている)
    expect(last!.observed.has(bottom)).toBe(true);
    last!.cb([entry(bottom, true)]);
    expect(seen).toEqual([top, bottom]);
  });
  it('対照: 「見えない → 見えた」なら呼ぶ / 1 通だけなら今までどおり', () => {
    const seen: Element[] = [];
    const w = watchVisible((h) => seen.push(h));
    const a = document.createElement('div');
    const b = document.createElement('div');
    w.observe(a);
    w.observe(b);
    last!.cb([entry(a, false), entry(a, true), entry(b, true)]);
    expect(seen).toEqual([a, b]);
    expect(last!.observed.size).toBe(0);
  });
});
