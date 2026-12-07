/**
 * 🔴 **#2170 段 2 ── 季節の演出の判断**(純関数)。
 *
 * 守る主張:
 * 1. 1〜12 月がすべて 5 季節のどれかへ隙間なく割れる(境目 2→3 / 5→6 / 6→7 / 8→9 / 11→12 を含む)
 * 2. 知らない設定値・空・型違いは「自動」へ落ちる / 「オフ」は出さない / 固定の季節は月に依らない
 * 3. 粒は上端に溜まり(上限を超えない)、寿命が来たら消える(乱数は固定の列で枝を確かに通す)
 */
import { describe, expect, it } from 'vitest';
import {
  APPEND_SEASON_BAND_PX,
  APPEND_SEASON_CHOICES,
  APPEND_SEASON_EDGE_Y,
  parseAppendSeasonSetting,
  resolveAppendSeason,
  seasonOfMonth,
  seasonParticleAlpha,
  seasonParticleBudget,
  seasonRestMax,
  spawnSeasonParticle,
  stepSeasonParticle,
  type AppendSeason,
} from '../../src/features/append-season';

describe('月 → 季節(自動の判定)', () => {
  it('🔴 1〜12 月の全数(固定の期待値)', () => {
    const got = Array.from({ length: 12 }, (_, i) => seasonOfMonth(i + 1));
    expect(got).toEqual([
      'winter', // 1
      'winter', // 2
      'spring', // 3
      'spring', // 4
      'spring', // 5
      'rainy', // 6
      'summer', // 7
      'summer', // 8
      'autumn', // 9
      'autumn', // 10
      'autumn', // 11
      'winter', // 12
    ]);
  });

  it('🔴 境目の月で季節が切り替わる(2→3 / 5→6 / 6→7 / 8→9 / 11→12)', () => {
    const pairs: [number, AppendSeason, AppendSeason][] = [
      [2, 'winter', 'spring'],
      [5, 'spring', 'rainy'],
      [6, 'rainy', 'summer'],
      [8, 'summer', 'autumn'],
      [11, 'autumn', 'winter'],
    ];
    for (const [m, before, after] of pairs) {
      expect(seasonOfMonth(m), `${m} 月`).toBe(before);
      expect(seasonOfMonth(m + 1), `${m + 1} 月`).toBe(after);
    }
  });

  it('⚠ 範囲外・小数・NaN でも 5 季節のどれかを返す(時計の誤りで消えない)', () => {
    expect(seasonOfMonth(13)).toBe('winter'); // = 1 月
    expect(seasonOfMonth(0)).toBe('winter'); // = 12 月
    expect(seasonOfMonth(-6)).toBe('rainy'); // = 6 月
    expect(seasonOfMonth(6.4)).toBe('rainy');
    expect(seasonOfMonth(Number.NaN)).toBe('winter');
  });
});

describe('設定値', () => {
  it('🔴 不正な値は「自動」へ落ちる', () => {
    for (const bad of [null, undefined, '', 'AUTO', 'summer ', 'fall', 7, {}, 'tsuyu']) {
      expect(parseAppendSeasonSetting(bad), String(bad)).toBe('auto');
    }
    for (const ok of ['auto', 'spring', 'rainy', 'summer', 'autumn', 'winter', 'off']) {
      expect(parseAppendSeasonSetting(ok)).toBe(ok);
    }
  });

  it('🔴 自動は月から、固定は月に依らず、オフは出さない', () => {
    expect(resolveAppendSeason('auto', 7)).toBe('summer');
    expect(resolveAppendSeason('auto', 12)).toBe('winter');
    expect(resolveAppendSeason('summer', 12)).toBe('summer');
    expect(resolveAppendSeason('rainy', 1)).toBe('rainy');
    expect(resolveAppendSeason('off', 6)).toBeNull();
  });

  it('選択肢は 7 つ(自動・5 季節・オフ)で、字と説明を持つ', () => {
    expect(APPEND_SEASON_CHOICES.map((c) => c.id)).toEqual(['auto', 'spring', 'rainy', 'summer', 'autumn', 'winter', 'off']);
    expect(APPEND_SEASON_CHOICES.map((c) => c.label)).toEqual(['自動', '春(桜)', '梅雨(雨)', '夏(ほたる)', '秋(落ち葉)', '冬(雪)', 'オフ']);
    for (const c of APPEND_SEASON_CHOICES) expect(c.hint.length, c.id).toBeGreaterThan(8);
  });
});

/** 固定の乱数の列(尽きたら最後の値を繰り返す)。 */
function seq(...xs: number[]): () => number {
  let i = 0;
  return () => xs[Math.min(i++, xs.length - 1)]!;
}

describe('粒の動き', () => {
  it('🔴 粒の数は控えめ(下限 2・上限あり)で、幅に応じて増える', () => {
    for (const s of ['spring', 'rainy', 'summer', 'autumn', 'winter'] as const) {
      expect(seasonParticleBudget(s, 0)).toBe(2);
      expect(seasonParticleBudget(s, 390)).toBeGreaterThanOrEqual(2);
      expect(seasonParticleBudget(s, 1920)).toBeGreaterThan(seasonParticleBudget(s, 390) - 1);
      expect(seasonParticleBudget(s, 100000)).toBeLessThanOrEqual(18);
    }
  });

  it('🔴 桜: 上端まで落ちて溜まり、時間が来たら薄れて消える', () => {
    const p = spawnSeasonParticle('spring', 400, seq(0.5));
    p.y = APPEND_SEASON_EDGE_Y - 2;
    let landed = 0;
    // 溜まる判定で 0.1(溜まる)→ 寿命の乱数 0.5
    const r2 = seq(0.1, 0.5);
    expect(stepSeasonParticle(p, 'spring', 0.2, 400, 0, r2, () => landed++)).toBe(true);
    expect(p.state).toBe('rest');
    expect(landed).toBe(1);
    expect(p.y).toBeLessThan(APPEND_SEASON_EDGE_Y);
    // 溜まっている間は動かない
    const y = p.y;
    stepSeasonParticle(p, 'spring', 1, 400, 1, r2);
    expect(p.y).toBe(y);
    // 寿命(6〜14 秒)が来たら fade → 消える
    for (let i = 0; i < 20 && p.state === 'rest'; i++) stepSeasonParticle(p, 'spring', 1, 400, 1, r2);
    expect(p.state).toBe('fade');
    let alive = true;
    for (let i = 0; i < 10 && alive; i++) alive = stepSeasonParticle(p, 'spring', 0.3, 400, 0, r2);
    expect(alive).toBe(false);
  });

  it('🔴 溜まる数は上限を超えない(上限に達していれば通り抜けて、帯の下で消える)', () => {
    const p = spawnSeasonParticle('autumn', 400, seq(0.5));
    p.y = APPEND_SEASON_EDGE_Y - 1;
    const r = seq(0); // 確率の判定は必ず「溜まる」側
    stepSeasonParticle(p, 'autumn', 0.1, 400, seasonRestMax('autumn'), r);
    expect(p.state, '上限に達しているのに溜まった').toBe('fall');
    let alive = true;
    for (let i = 0; i < 200 && alive; i++) alive = stepSeasonParticle(p, 'autumn', 0.05, 400, seasonRestMax('autumn'), r);
    expect(alive, '帯の下へ抜けても消えない').toBe(false);
    expect(p.y).toBeGreaterThan(APPEND_SEASON_EDGE_Y);
  });

  it('🔴 雪: 上端に落ちると積もり(land が呼ばれ)、粒は消える', () => {
    const p = spawnSeasonParticle('winter', 400, seq(0.5));
    p.y = APPEND_SEASON_EDGE_Y - 0.5;
    let landed = 0;
    expect(stepSeasonParticle(p, 'winter', 0.1, 400, 0, seq(0.1), () => landed++)).toBe(false);
    expect(landed).toBe(1);
  });

  it('🔴 雨: 上端で水滴になり、波紋が広がる', () => {
    const p = spawnSeasonParticle('rainy', 400, seq(0.5));
    p.y = APPEND_SEASON_EDGE_Y - 1;
    stepSeasonParticle(p, 'rainy', 0.05, 400, 0, seq(0.1, 0.5));
    expect(p.state).toBe('rest');
    expect(p.ripple).toBe(0);
    stepSeasonParticle(p, 'rainy', 0.3, 400, 1, seq(0.5));
    expect(p.ripple).toBeCloseTo(0.3);
  });

  it('🔴 ほたる: 帯の中に生まれ、上端にとまり、また飛び立つ', () => {
    const p = spawnSeasonParticle('summer', 400, seq(0.5));
    expect(p.y).toBeGreaterThan(0);
    expect(p.y).toBeLessThan(APPEND_SEASON_EDGE_Y);
    p.y = APPEND_SEASON_EDGE_Y - 2;
    p.vy = 3;
    p.age = 1;
    stepSeasonParticle(p, 'summer', 0.1, 400, 0, seq(0.1, 0.5));
    expect(p.state).toBe('rest');
    for (let i = 0; i < 20 && p.state === 'rest'; i++) stepSeasonParticle(p, 'summer', 1, 400, 1, seq(0.5));
    expect(p.state).toBe('fall');
    expect(p.vy, '飛び立つ(上へ)').toBeLessThan(0);
  });

  it('濃さ: カードの中へ入った粒は下へ行くほど薄れる(本文の字に重ねない)', () => {
    const p = spawnSeasonParticle('spring', 400, seq(0.5));
    p.y = APPEND_SEASON_EDGE_Y - 4;
    const above = seasonParticleAlpha(p, 'spring');
    p.y = APPEND_SEASON_EDGE_Y + 15;
    const inside = seasonParticleAlpha(p, 'spring');
    p.y = APPEND_SEASON_BAND_PX;
    expect(above).toBe(1);
    expect(inside).toBeLessThan(above);
    expect(seasonParticleAlpha(p, 'spring')).toBe(0);
  });
});
