/**
 * 🔴 **追記欄の季節の演出**(#2170 段 2)── 判断と動きの計算だけを持つ純関数の束。
 *
 * ## 物語
 *
 * 追記欄のカード(段 1)の上端に、季節の小さな粒(桜の花びら・雨・ほたる・落ち葉・粉雪)を
 * 静かに舞わせ、いくつかをカードの上端に溜める。仕事中に視界の隅でふっと季節を感じる程度に抑える
 * (粒の数・速さ・濃さは控えめ)。
 *
 * ## ここに在るもの / 無いもの
 *
 * - 在る: 月 → 季節の判定、設定値の検証と既定、選択肢の一覧(字)、粒の生成と 1 コマの動き(位置・寿命・溜まり)。
 * - 無い: 描画(canvas)・時計(`Date`)・保存(`localStorage`)・可視の監視 ── それは adapter
 *   (`render/append-season.ts` / `render/append-season-setting.ts`)が持つ。⚠ browser API を入れない(`core ← features ← adapter`)。
 * - 乱数は呼び側が渡す(`rand`)── test は固定の列を渡して、溜まり・寿命の枝を確かに通す。
 */

/** 演出の季節。⚠ 6 月だけを「梅雨」として独立させる(12 か月を隙間なく 5 つへ割る ── `seasonOfMonth`)。 */
export type AppendSeason = 'spring' | 'rainy' | 'summer' | 'autumn' | 'winter';

/** 設定の値。`auto` = 暦から判定(既定)/ 5 季節の固定 / `off` = 出さない。 */
export type AppendSeasonSetting = 'auto' | AppendSeason | 'off';

/** 設定の既定。⚠ 読めない値・知らない値はすべてここへ落とす(`parseAppendSeasonSetting`)。 */
export const APPEND_SEASON_DEFAULT: AppendSeasonSetting = 'auto';

/**
 * 設定画面に並べる選択肢(並びが画面の並び)。⚠ 字は「何が起きるか」で書く(説明は `hint`)。
 */
export const APPEND_SEASON_CHOICES: readonly {
  readonly id: AppendSeasonSetting;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: 'auto', label: '自動', hint: '季節に合わせて切り替えます(3〜5 月は桜、6 月は雨、7〜8 月はほたる、9〜11 月は落ち葉、12〜2 月は雪)' },
  { id: 'spring', label: '春(桜)', hint: '桜の花びらが舞い、カードの上に数枚たまります' },
  { id: 'rainy', label: '梅雨(雨)', hint: '細い雨が斜めに降り、カードの上に小さな水滴と波紋ができます' },
  { id: 'summer', label: '夏(ほたる)', hint: 'ほたるの光がゆらゆら漂って明滅し、カードの上にとまります' },
  { id: 'autumn', label: '秋(落ち葉)', hint: '紅葉と銀杏の葉が舞い、カードの上に少しずつ積もります' },
  { id: 'winter', label: '冬(雪)', hint: '粉雪が降り、カードの上にうっすら積もって角に霜が降ります' },
  { id: 'off', label: 'オフ', hint: '季節の演出を出しません' },
];

const SETTINGS: ReadonlySet<string> = new Set(APPEND_SEASON_CHOICES.map((c) => c.id));

/** 保存の字を設定値へ。⚠ 知らない値・空・型違いは既定(`auto`)へ落とす。 */
export function parseAppendSeasonSetting(raw: unknown): AppendSeasonSetting {
  return typeof raw === 'string' && SETTINGS.has(raw) ? (raw as AppendSeasonSetting) : APPEND_SEASON_DEFAULT;
}

/**
 * 🔴 **月(1〜12)→ 季節**。12 か月を隙間なく割る:
 *   3〜5 = 春 / 6 = 梅雨 / 7〜8 = 夏 / 9〜11 = 秋 / 12・1・2 = 冬。
 * ⚠ 範囲外・小数は 1〜12 へ丸める(時計の誤りで演出が消えない)。
 */
export function seasonOfMonth(month: number): AppendSeason {
  const m = Number.isFinite(month) ? ((((Math.round(month) - 1) % 12) + 12) % 12) + 1 : 1;
  if (m >= 3 && m <= 5) return 'spring';
  if (m === 6) return 'rainy';
  if (m === 7 || m === 8) return 'summer';
  if (m >= 9 && m <= 11) return 'autumn';
  return 'winter';
}

/** 設定 + 月 → いま出す季節。`off` なら `null`(出さない)。 */
export function resolveAppendSeason(setting: AppendSeasonSetting, month: number): AppendSeason | null {
  if (setting === 'off') return null;
  if (setting === 'auto') return seasonOfMonth(month);
  return setting;
}

/** 季節の短い名前(案内の字に使う)。 */
export function appendSeasonName(season: AppendSeason): string {
  return APPEND_SEASON_CHOICES.find((c) => c.id === season)?.label ?? season;
}

// ── 動き ──────────────────────────────────────────

/**
 * 演出の帯の寸法(CSS px)。⚠ CSS(`app.css` の `append-season`)の `top` / `height` と同じ値 ──
 *   帯はカードの上端より `ABOVE` だけ上から始まり、カードの中へ `BAND_HEIGHT - ABOVE` だけ入る。
 */
export const APPEND_SEASON_ABOVE_PX = 24;
export const APPEND_SEASON_BAND_PX = 60;
/** カードの上端の線の高さ(帯の座標)。粒はここに「溜まる」。 */
export const APPEND_SEASON_EDGE_Y = APPEND_SEASON_ABOVE_PX - 1;

/** 1 粒。⚠ 座標は帯の CSS px(左上が原点)。 */
export interface SeasonParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 大きさ(半径に近い値)。 */
  size: number;
  /** 揺れ・明滅の位相。 */
  phase: number;
  /** 回転(rad)と回転の速さ。 */
  rot: number;
  vr: number;
  /** 色の選び(季節ごとの色の表の添字)。 */
  tint: number;
  /** 生まれてからの秒。 */
  age: number;
  /** `fall` = 舞っている / `rest` = 上端に溜まっている / `fade` = 消えていく。 */
  state: 'fall' | 'rest' | 'fade';
  /** `rest` の残り秒 / `fade` の残り秒。 */
  timer: number;
  /** ほたるの寿命(秒)。他の季節は使わない。 */
  life: number;
  /** 雨が上端に溜まったときの波紋の経過秒(無ければ -1)。 */
  ripple: number;
  /** 上端の線を 1 度通ったか(溜まるかの判定は 1 粒 1 回)。 */
  landed: boolean;
}

/** 0〜1 の乱数の口(呼び側が渡す)。 */
export type SeasonRand = () => number;

/** 帯の幅に対する粒の目安の数。⚠ 抑えめ(本文の集中を奪わない)。 */
export function seasonParticleBudget(season: AppendSeason, widthPx: number): number {
  const perHundred = { spring: 0.7, rainy: 1.4, summer: 0.45, autumn: 0.55, winter: 1.1 }[season];
  const n = Math.round((Math.max(0, widthPx) / 100) * perHundred);
  return Math.max(2, Math.min(season === 'rainy' ? 18 : 12, n));
}

/** 上端に同時に溜めておく数の上限(季節ごと)。 */
export function seasonRestMax(season: AppendSeason): number {
  return { spring: 5, rainy: 6, summer: 3, autumn: 7, winter: 0 }[season];
}

const between = (rand: SeasonRand, lo: number, hi: number): number => lo + (hi - lo) * rand();

/** 新しい 1 粒を作る。⚠ ほたるは帯の中に、他は帯の上の外から始める。 */
export function spawnSeasonParticle(season: AppendSeason, widthPx: number, rand: SeasonRand): SeasonParticle {
  const base: SeasonParticle = {
    x: between(rand, 4, Math.max(5, widthPx - 4)),
    y: -8,
    vx: 0,
    vy: 0,
    size: 3,
    phase: between(rand, 0, Math.PI * 2),
    rot: between(rand, 0, Math.PI * 2),
    vr: 0,
    tint: Math.floor(rand() * 3) % 3,
    age: 0,
    state: 'fall',
    timer: 0,
    life: 0,
    ripple: -1,
    landed: false,
  };
  switch (season) {
    case 'spring':
      return { ...base, vy: between(rand, 9, 16), size: between(rand, 2.6, 3.8), vr: between(rand, -1.6, 1.6) };
    case 'rainy': {
      const vy = between(rand, 85, 125);
      return { ...base, y: -12, vy, vx: vy * 0.26, size: between(rand, 6, 10) };
    }
    case 'summer':
      return {
        ...base,
        y: between(rand, 3, APPEND_SEASON_EDGE_Y - 5),
        vx: between(rand, -6, 6),
        vy: between(rand, -2, 2),
        size: between(rand, 1.3, 2),
        life: between(rand, 8, 14),
      };
    case 'autumn':
      return { ...base, vy: between(rand, 8, 14), size: between(rand, 3.4, 4.8), vr: between(rand, -1.2, 1.2) };
    case 'winter':
      return { ...base, vy: between(rand, 7, 13), size: between(rand, 0.8, 1.9) };
  }
}

/**
 * 🔴 **1 粒を 1 コマ進める**。消えたら `false`(呼び側が捨てる)。
 * @param dt 経過秒(呼び側が 0.05 で頭打ちにする ── タブが戻った直後に飛ばない)
 * @param resting いま上端に溜まっている数(上限 `seasonRestMax` を超えて溜めない)
 * @param land 粒が上端に落ちた(溜まった / 雪が積もった)ときに呼ぶ
 */
export function stepSeasonParticle(
  p: SeasonParticle,
  season: AppendSeason,
  dt: number,
  widthPx: number,
  resting: number,
  rand: SeasonRand,
  land?: (p: SeasonParticle) => void,
): boolean {
  p.age += dt;
  if (p.ripple >= 0) p.ripple += dt;
  const edge = APPEND_SEASON_EDGE_Y;
  if (p.state === 'fade') {
    p.timer -= dt;
    if (season === 'summer') {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    return p.timer > 0;
  }
  if (p.state === 'rest') {
    p.timer -= dt;
    if (p.timer <= 0) {
      if (season === 'summer') {
        // ほたるは上端から飛び立つ(上へゆっくり)
        p.state = 'fall';
        p.vy = between(rand, -7, -4);
        p.vx = between(rand, -5, 5);
        p.y -= 1;
        return true;
      }
      p.state = 'fade';
      p.timer = 1.4;
    }
    return true;
  }
  // ── 舞っている ──
  if (season === 'summer') {
    // ゆらゆら漂う(ゆっくり向きが変わる)
    p.vx += Math.sin(p.age * 0.9 + p.phase) * 4 * dt;
    p.vy += Math.cos(p.age * 1.3 + p.phase) * 3 * dt;
    p.vx = Math.max(-9, Math.min(9, p.vx));
    p.vy = Math.max(-5, Math.min(5, p.vy));
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.y < 2) p.vy = Math.abs(p.vy);
    if (p.x < 2 || p.x > widthPx - 2) p.vx = -p.vx;
    // 上端の近くへ下りてきたら、とまることがある
    if (p.y >= edge - 3 && p.vy > 0) {
      if (resting < seasonRestMax(season) && rand() < 0.5 && p.age < p.life - 3) {
        p.state = 'rest';
        p.y = edge - 1.5;
        p.vx = 0;
        p.vy = 0;
        p.timer = between(rand, 3.5, 7);
        land?.(p);
        return true;
      }
      p.vy = -Math.abs(p.vy) - 1;
    }
    if (p.age >= p.life) {
      p.state = 'fade';
      p.timer = 1.2;
    }
    return true;
  }
  if (season === 'rainy') {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.y >= edge && !p.landed) {
      p.landed = true;
      if (resting < seasonRestMax(season) && rand() < 0.35) {
        p.state = 'rest';
        p.y = edge - 1;
        p.size = between(rand, 1.1, 1.9);
        p.timer = between(rand, 3, 7);
        p.ripple = 0;
        land?.(p);
        return true;
      }
    }
    return p.y < APPEND_SEASON_BAND_PX + 10 && p.x < widthPx + 20;
  }
  // 桜・落ち葉・雪: 揺れながら落ちる
  const sway = season === 'winter' ? 6 : 12;
  p.x += (Math.sin(p.age * 1.6 + p.phase) * sway + p.vx) * dt;
  p.y += p.vy * dt;
  p.rot += p.vr * dt;
  if (p.y >= edge - p.size * 0.5 && !p.landed) {
    p.landed = true; // 判定は 1 回だけ(以後は通り抜けて薄れる)
    if (season === 'winter') {
      if (rand() < 0.55) {
        land?.(p);
        return false; // 積もった雪の層へ吸い込まれる
      }
    } else if (resting < seasonRestMax(season) && rand() < (season === 'autumn' ? 0.45 : 0.35)) {
      p.state = 'rest';
      p.y = edge - p.size * 0.45;
      p.timer = season === 'autumn' ? between(rand, 10, 20) : between(rand, 6, 14);
      land?.(p);
      return true;
    }
  }
  return p.y < APPEND_SEASON_BAND_PX + 6 && p.x > -20 && p.x < widthPx + 20;
}

/**
 * 粒の見えの濃さ(0〜1)。⚠ カードの中へ入った粒は下へ行くほど薄れる(本文の字に重ねない)。
 */
export function seasonParticleAlpha(p: SeasonParticle, season: AppendSeason): number {
  let a = 1;
  if (season === 'summer') {
    // 明滅(2.6〜4 秒で 1 回)+ 生まれ・消えの出入り
    const blink = 0.5 + 0.5 * Math.sin(p.age * 1.9 + p.phase);
    a = 0.25 + 0.75 * blink * blink;
    a *= Math.min(1, p.age / 1.2);
  }
  if (p.state === 'fade') a *= Math.max(0, p.timer / 1.4);
  else if (p.state === 'fall' && season !== 'summer') {
    const below = p.y - APPEND_SEASON_EDGE_Y;
    if (below > 0) a *= Math.max(0, 1 - below / 22);
    if (p.y < 0) a *= Math.max(0, 1 + p.y / 8);
  }
  return Math.max(0, Math.min(1, a));
}
