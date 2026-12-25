/** @vitest-environment happy-dom */
/**
 * 🔴 #2313 ── 「前へ / 次へ」で本文を動かしている途中に、読む人が別の場所へ動かしたら、押した時点の控えを外す。
 * ⚠ 直す前は、動かし終えるまでに届いた現在地を全部「押した時点に着いた」と読み、先頭(Q1)を読んでいるのにグラフが
 *   押した時点(Q2)のまま残った(画面の自動テストが重い回だけ落ちて分かった)。判定は `landingInterrupted` の 1 か所。
 */
import { describe, expect, it } from 'vitest';
import { landingInterrupted } from '../../src/adapter/ui/render/gpu-chart-bound';
import { chartContextLanding, chartContextScrollTop } from '../../src/adapter/ui/render/chart-context-watch';

describe('landingInterrupted (#2313)', () => {
  it('行き先へ近づいている間は控えを外さない(滑らかなスクロールの途中)', () => {
    expect(landingInterrupted(800, 500, false)).toBe(false);
    expect(landingInterrupted(500, 120, false)).toBe(false);
    expect(landingInterrupted(120, 0, true)).toBe(false);
  });
  it('丸めの 2px までの揺れは見逃す', () => {
    expect(landingInterrupted(0, 2, false)).toBe(false);
    expect(landingInterrupted(0, 2, true)).toBe(false);
  });
  it('🔴 行き先から離れていく動きは読む人が動かした(途中で先頭へ戻した)', () => {
    // 前へ(Q2 へ 800px)の途中、残り 500px の所で先頭(残り 1400px)へ戻した
    expect(landingInterrupted(500, 1400, false)).toBe(true);
    // 止まった後の 1 回でも同じ
    expect(landingInterrupted(0, 900, true)).toBe(true);
  });
  it('🔴 止まった所が行き先から離れていれば外す(近づきながら手前で止めた)', () => {
    expect(landingInterrupted(300, 300, true)).toBe(true);
    // ⚠ 対照: 同じ残りでも、まだ動いていれば待つ
    expect(landingInterrupted(300, 300, false)).toBe(false);
    // ⚠ 対照: 行き先の近く(24px 以内)で止まったのは着いた
    expect(landingInterrupted(20, 20, true)).toBe(false);
  });
});

describe('chartContextScrollTop (#2313)', () => {
  it('動かす側と着いたかを見る側が同じ行き先を使う ── 見出しを固定したグラフの真下へ置く位置', () => {
    const sr = document.createElement('div');
    const h = document.createElement('h2');
    sr.append(h);
    document.body.append(sr);
    Object.defineProperty(sr, 'clientHeight', { value: 600 });
    Object.defineProperty(sr, 'scrollTop', { value: 100, writable: true });
    sr.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
    h.getBoundingClientRect = () => ({ top: 950 }) as DOMRect;
    const got = chartContextScrollTop(h, sr, 200);
    expect(got).toBe(950 - 50 + 100 - chartContextLanding(200, 600));
    // 本文の先頭より上へは行かない
    h.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    expect(chartContextScrollTop(h, sr, 200)).toBe(0);
    // 器が無ければ分からない(今までどおり止まるのを待つだけ)
    expect(chartContextScrollTop(h, null, 200)).toBeNull();
    sr.remove();
  });
});
