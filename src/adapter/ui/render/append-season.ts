/**
 * 🔴 **追記欄のカードに重ねる季節の演出**(#2170 段 2)── 桜・梅雨・ほたる・落ち葉・雪と霜。
 *
 * ## 物語
 *
 * 段 1 で追記欄はコンポーザーカードになった(`append-form` は `position: relative` の 1 枚の境界)。
 * その上端に、季節の小さな粒を静かに舞わせ、いくつかをカードの上端に溜める。
 * 仕事道具の静けさを壊さないよう、粒は少なく・遅く・薄く(本文の字の上では下へ行くほど消える)。
 *
 * ## 操作を一切妨げない
 *
 * - 演出の帯は 1 枚の `<canvas>`(`data-pkc-field="append-season"`)── `aria-hidden="true"`・
 *   `pointer-events: none`(CSS)。押す・掴む・落とす・選ぶ・打つ・`＋` の上開きのどれにも当たらない。
 * - DOM の粒を作らない(1 枚の canvas に描く)── 器を作り直さない(`append-box.ts` の原則)。
 *
 * ## 🔴 定常負荷 0(止める条件は `shouldRun` の 1 か所)
 *
 * 次のどれかなら **`requestAnimationFrame` を 1 本も持たない**(帯もボタンも隠す):
 *   ① 設定が `off`(見張りも外す ── `disarm`)② 動きを減らす設定(`prefers-reduced-motion: reduce`)
 *   ③ タブが裏(`visibilityState === 'hidden'`。戻ったら再開)
 *   ④ 追記欄が打てない(編集中・書込中・ロック中・面が違う ── `setActive(false)`)/ 畳んでいる・ペインが隠れている
 *     (カードの大きさが 0)/ スマホの別ページ(祖先が `inert`)/ 別ウィンドウ(`setHeld(true)`)
 *   ⑤ 印刷(`@media print` が追記欄ごと消す ── 大きさ 0 で ④ に落ちる)
 * 見張り(`visibilitychange` / `matchMedia` / `ResizeObserver` / `MutationObserver`)は設定が `off` でない間だけ張り、
 * `off`・`dispose` で 1 本残らず外す。
 *
 * 🔑 判断(月 → 季節・設定の検証・粒の動き)は `features/append-season.ts`。ここは描くのと止めるのだけ。
 */
import {
  APPEND_SEASON_BAND_PX,
  APPEND_SEASON_EDGE_Y,
  resolveAppendSeason,
  seasonParticleAlpha,
  seasonParticleBudget,
  spawnSeasonParticle,
  stepSeasonParticle,
  type AppendSeason,
  type SeasonParticle,
} from '@features/append-season';
import { appAppendSeason, type AppendSeasonStore } from './append-season-setting';
import { markVariant } from './icons';

/** 演出の帯(canvas)の field 名。 */
export const APPEND_SEASON_FIELD = 'append-season';
/** `演出を隠す ×` の押し先。 */
export const APPEND_SEASON_HIDE_ACTION = 'hide-append-season';
/** `演出を隠す ×` の field 名。 */
export const APPEND_SEASON_HIDE_FIELD = 'append-season-hide';
/** 動いている間だけ帯に立つ印(smoke・単体の観測点。始めと止めでだけ書く ── 毎コマ書かない)。 */
export const APPEND_SEASON_RUNNING_ATTR = 'data-pkc-season-running';
/** いまの季節(帯に立てる。CSS は読まない ── 観測点)。 */
export const APPEND_SEASON_ATTR = 'data-pkc-season';
/** 隠したときの案内(双方向 ── 戻し方を言う)。 */
export const APPEND_SEASON_HIDDEN_NOTE = '季節の演出をオフにしました(設定の「表示」からいつでも戻せます)';

/** 差し替え口(unit が時計・乱数・コマ・見張りを固定する)。 */
export interface AppendSeasonDeps {
  readonly store?: AppendSeasonStore;
  /** いまの月(1〜12)。既定は端末の時計。 */
  readonly month?: () => number;
  readonly rand?: () => number;
  readonly requestFrame?: (cb: (t: number) => void) => number;
  readonly cancelFrame?: (id: number) => void;
  readonly matchMedia?: (q: string) => MediaQueryList | undefined;
}

/** 生きている演出の束(設定を変えたら全部へ映す ── `repaintAppendSeasons`)。 */
const LIVE = new Set<AppendSeasonLayer>();

/** 🔴 設定を変えた後に呼ぶ ── 生きている演出がすべて読み直す(描き直しを待たない)。 */
export function repaintAppendSeasons(): void {
  for (const layer of LIVE) layer.refresh();
}

/** 季節ごとの新しい粒の出る速さ(1 秒あたりの目安)。 */
const SPAWN_PER_SEC: Readonly<Record<AppendSeason, number>> = {
  spring: 0.9,
  rainy: 5,
  summer: 0.7,
  autumn: 0.7,
  winter: 2.4,
};

/** 描くのは 1 秒に 30 コマまで(粒の動きはこれで十分。CPU を半分にする)。 */
const MIN_FRAME_MS = 1000 / 30 - 2;

export class AppendSeasonLayer {
  /** 演出の帯。⚠ `aria-hidden`・`pointer-events: none`(CSS)。 */
  readonly canvas: HTMLCanvasElement;
  /** `演出を隠す ×`(ゴーストのボタン)。演出が出ている間だけ出す。 */
  readonly chip: HTMLButtonElement;
  private readonly form: HTMLElement;
  private readonly store: AppendSeasonStore;
  private readonly month: () => number;
  private readonly rand: () => number;
  private readonly win: (Window & typeof globalThis) | null;
  private readonly deps: AppendSeasonDeps;
  /** 追記欄が打てる状態か(`append-box.ts` が渡す)。 */
  private active = false;
  /** 別ウィンドウ(付箋・組み込みタイルの窓)か。 */
  private held = false;
  /** カードに大きさがあるか(畳み・ペイン非表示・印刷で 0)。⚠ 見張りが無い環境では「ある」とみなす。 */
  private cardShown = true;
  private width = 0;
  private dark = false;
  /** カードの角丸(px)── 霜をカードの内側に切り抜く。 */
  private radius = 12;
  private season: AppendSeason | null = null;
  private particles: SeasonParticle[] = [];
  /** 雪の積もり(px)。 */
  private snow = 0;
  private raf: number | null = null;
  private lastT = 0;
  private lastDraw = 0;
  private frames = 0;
  private disposed = false;
  /** 張った見張りの外し方(`off` で全部外す)。 */
  private off: (() => void)[] = [];
  private motion: MediaQueryList | null = null;

  constructor(form: HTMLElement, deps: AppendSeasonDeps = {}) {
    this.form = form;
    this.deps = deps;
    this.store = deps.store ?? appAppendSeason;
    this.month = deps.month ?? (() => new Date().getMonth() + 1);
    this.rand = deps.rand ?? Math.random;
    this.win = (form.ownerDocument.defaultView as (Window & typeof globalThis) | null) ?? null;
    const doc = form.ownerDocument;
    this.canvas = doc.createElement('canvas');
    this.canvas.setAttribute('data-pkc-field', APPEND_SEASON_FIELD);
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.hidden = true;
    this.chip = doc.createElement('button');
    this.chip.type = 'button';
    // ⚠ 押し先は字のまま書く(出口の対応表 `action-outlets` が静的に追う)
    this.chip.setAttribute('data-pkc-action', 'hide-append-season');
    this.chip.setAttribute('data-pkc-field', APPEND_SEASON_HIDE_FIELD);
    markVariant(this.chip, 'ghost');
    this.chip.setAttribute('aria-label', '季節の演出を隠す');
    this.chip.title = '季節の演出を隠す(設定の「表示」の「季節の演出」でいつでも戻せます)';
    const label = doc.createElement('span');
    label.textContent = '演出を隠す';
    const x = doc.createElement('span');
    x.setAttribute('aria-hidden', 'true');
    x.setAttribute('data-pkc-field', 'append-season-x');
    x.textContent = '×';
    this.chip.append(label, x);
    this.chip.hidden = true;
    LIVE.add(this);
  }

  /** 追記欄が打てる状態か(`ready` のときだけ真)。 */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.refresh();
  }

  /** 別ウィンドウで開いているか(真なら出さない)。 */
  setHeld(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    this.refresh();
  }

  /** 動いているか(`requestAnimationFrame` を持っているか)。 */
  isRunning(): boolean {
    return this.raf !== null;
  }

  /** いま出している季節(出していなければ `null`)。 */
  shownSeason(): AppendSeason | null {
    return this.canvas.hidden ? null : this.season;
  }

  /** いまの粒の数(test の観測点)。 */
  particleCount(): number {
    return this.particles.length;
  }

  /** 張っている見張りの数(test の観測点 ── `off` で 0 に戻るか)。 */
  watcherCount(): number {
    return this.off.length;
  }

  /**
   * 🔴 **出すか・動かすかを決め直す**(判断はここ 1 か所)。何度呼んでも同じ結果(冪等)。
   */
  refresh(): void {
    if (this.disposed) return;
    const season = resolveAppendSeason(this.store.setting(), this.month());
    if (season === null || !this.form.isConnected) {
      // ① オフ / 器が文書から外れた ── 帯もボタンも隠し、粒を捨て、見張りも外す(描画器は眠る)
      this.disarm();
      this.stop(true);
      this.show(false);
      if (season === null) {
        this.season = null;
        this.canvas.removeAttribute(APPEND_SEASON_ATTR);
      }
      return;
    }
    this.arm();
    if (season !== this.season) {
      this.season = season;
      this.particles = [];
      this.snow = 0;
      this.canvas.setAttribute(APPEND_SEASON_ATTR, season);
    }
    const shown =
      this.active &&
      !this.held &&
      !this.reducedMotion() &&
      this.cardShown &&
      !this.folded() &&
      !this.inInertPage() &&
      this.ctx() !== null; // 描けない環境(canvas の 2D が無い)では出さない(押しても消す物が無いボタンを出さない)
    this.show(shown);
    if (!shown) {
      this.stop(true);
      return;
    }
    // ③ タブが裏 ── 止める(粒は持ったまま。戻ったら続きから)
    if (this.form.ownerDocument.visibilityState === 'hidden') {
      this.stop(false);
      return;
    }
    this.start();
  }

  /** 🔴 後始末 ── コマ・見張りを 1 本残らず外し、束から抜ける。 */
  dispose(): void {
    this.stop(true);
    this.disarm();
    this.disposed = true;
    LIVE.delete(this);
  }

  private show(shown: boolean): void {
    if (this.canvas.hidden !== !shown) this.canvas.hidden = !shown;
    if (this.chip.hidden !== !shown) this.chip.hidden = !shown;
  }

  private reducedMotion(): boolean {
    return this.motion?.matches === true;
  }

  /**
   * 追記欄を畳んでいる(手で畳んだ / 低い窓で自動に畳んだ)。⚠ 読むのは CSS と同じ 1 つの印
   *   (shell の `data-pkc-hidden-panes`)── 畳みの台帳(`pane-visibility.ts`)を 2 本にしない。
   */
  private folded(): boolean {
    const panes = this.form.closest('[data-pkc-region="shell"]')?.getAttribute('data-pkc-hidden-panes') ?? '';
    return panes.split(/\s+/).includes('append');
  }

  /** スマホの画面でノートのページが隠れている(祖先に `inert`)。 */
  private inInertPage(): boolean {
    return this.form.closest('[inert]') !== null;
  }

  /** 見張りを張る(設定が `off` でない間だけ)。⚠ 2 度張らない。 */
  private arm(): void {
    if (this.off.length > 0) return;
    const doc = this.form.ownerDocument;
    const onVisible = (): void => this.refresh();
    doc.addEventListener('visibilitychange', onVisible);
    this.off.push(() => doc.removeEventListener('visibilitychange', onVisible));
    const mm = this.deps.matchMedia ?? ((q: string) => this.win?.matchMedia?.(q));
    const motion = mm('(prefers-reduced-motion: reduce)') ?? null;
    this.motion = motion;
    if (motion !== null && typeof motion.addEventListener === 'function') {
      const onMotion = (): void => this.refresh();
      motion.addEventListener('change', onMotion);
      this.off.push(() => motion.removeEventListener('change', onMotion));
    }
    this.off.push(() => {
      this.motion = null;
    });
    const RO = this.win?.ResizeObserver;
    if (typeof RO === 'function') {
      const ro = new RO(() => {
        const w = this.form.clientWidth;
        const h = this.form.clientHeight;
        this.cardShown = w > 0 && h > 0;
        if (w !== this.width) this.resize(w);
        this.readTheme();
        this.refresh();
      });
      ro.observe(this.form);
      this.off.push(() => {
        ro.disconnect();
        this.cardShown = true;
      });
    }
    // 🔑 畳み(`data-pkc-hidden-panes`)・スマホのページ(`data-pkc-page` / `inert`)の切替を見張る(待つ間の仕事は 0)
    const MO = this.win?.MutationObserver;
    const shell = this.form.closest('[data-pkc-region="shell"]');
    if (typeof MO === 'function' && shell !== null) {
      const mo = new MO(() => this.refresh());
      mo.observe(shell, { attributes: true, subtree: true, attributeFilter: ['inert', 'data-pkc-page', 'data-pkc-hidden-panes'] });
      this.off.push(() => mo.disconnect());
    }
    this.width = this.form.clientWidth;
    this.resize(this.width);
    this.readTheme();
  }

  private disarm(): void {
    const off = this.off;
    this.off = [];
    for (const fn of off) fn();
  }

  private start(): void {
    // 季節を替えた直後(粒を捨てた)も、すぐ数粒見えるように
    if (this.particles.length === 0) this.prefill();
    if (this.raf !== null) return;
    const request = this.deps.requestFrame ?? ((cb: (t: number) => void) => this.win?.requestAnimationFrame?.(cb) ?? -1);
    this.lastT = 0;
    this.lastDraw = 0;
    this.raf = request((t) => this.tick(t));
    if (this.raf === -1) {
      this.raf = null; // コマが無い環境(描けない)
      return;
    }
    this.canvas.setAttribute(APPEND_SEASON_RUNNING_ATTR, '');
  }

  /**
   * 🔴 止める。`clear` なら粒も積もりも捨てて帯を拭く(隠すとき)。⚠ タブが裏のときは持ったまま。
   */
  private stop(clear: boolean): void {
    if (this.raf !== null) {
      const cancel = this.deps.cancelFrame ?? ((id: number) => this.win?.cancelAnimationFrame?.(id));
      cancel(this.raf);
      this.raf = null;
    }
    if (this.canvas.hasAttribute(APPEND_SEASON_RUNNING_ATTR)) this.canvas.removeAttribute(APPEND_SEASON_RUNNING_ATTR);
    if (clear) {
      this.particles = [];
      this.snow = 0;
      this.ctx()?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  /** 出した瞬間から少し見えるよう、帯の中へ数粒置いておく。 */
  private prefill(): void {
    const season = this.season;
    if (season === null) return;
    const n = Math.ceil(seasonParticleBudget(season, this.width || 600) / 2);
    for (let i = 0; i < n; i++) {
      const p = spawnSeasonParticle(season, this.width || 600, this.rand);
      if (season !== 'summer') p.y = -8 + this.rand() * (APPEND_SEASON_EDGE_Y + 4);
      this.particles.push(p);
    }
  }

  private tick(t: number): void {
    this.raf = null;
    const season = this.season;
    if (season === null || this.canvas.hidden) {
      this.stop(false);
      return;
    }
    const request = this.deps.requestFrame ?? ((cb: (t: number) => void) => this.win?.requestAnimationFrame?.(cb) ?? -1);
    // 30 コマ / 秒まで(間の呼び出しは次を頼むだけ)
    if (this.lastDraw !== 0 && t - this.lastDraw < MIN_FRAME_MS) {
      this.raf = request((n) => this.tick(n));
      return;
    }
    const dt = this.lastT === 0 ? 1 / 30 : Math.min(0.05, Math.max(0, (t - this.lastT) / 1000));
    this.lastT = t;
    this.lastDraw = t;
    this.step(season, dt);
    this.frames += 1;
    // 配色(ライト / ダーク)は時々読み直す(テーマを替えたとき)
    if (this.frames % 90 === 0) this.readTheme();
    this.draw(season);
    this.raf = request((n) => this.tick(n));
    if (this.raf === -1) this.raf = null;
  }

  private step(season: AppendSeason, dt: number): void {
    const w = this.width || 600;
    let resting = 0;
    for (const p of this.particles) if (p.state === 'rest') resting += 1;
    const land = (): void => {
      if (season === 'winter') this.snow = Math.min(2.4, this.snow + 0.05);
    };
    const next: SeasonParticle[] = [];
    for (const p of this.particles) {
      const wasRest = p.state === 'rest';
      if (stepSeasonParticle(p, season, dt, w, resting, this.rand, land)) next.push(p);
      if (!wasRest && p.state === 'rest') resting += 1;
      if (wasRest && p.state !== 'rest') resting -= 1;
    }
    this.particles = next;
    let falling = 0;
    for (const p of next) if (p.state === 'fall') falling += 1;
    if (falling < seasonParticleBudget(season, w) && this.rand() < dt * SPAWN_PER_SEC[season]) {
      this.particles.push(spawnSeasonParticle(season, w, this.rand));
    }
  }

  private ctx(): CanvasRenderingContext2D | null {
    try {
      return this.canvas.getContext('2d');
    } catch {
      return null; // 描けない環境(test の素の DOM)
    }
  }

  private resize(width: number): void {
    this.width = width;
    const dpr = Math.max(1, Math.min(3, this.win?.devicePixelRatio ?? 1));
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.round(APPEND_SEASON_BAND_PX * dpr);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  /** カードの地の明るさから、ライト / ダークを決める(色の表を選ぶ)。 */
  private readTheme(): void {
    const cs = this.win?.getComputedStyle?.(this.form);
    const bg = cs?.backgroundColor ?? '';
    this.dark = luminance(bg) < 0.45;
    const r = parseFloat(cs?.borderTopLeftRadius ?? '');
    if (Number.isFinite(r) && r >= 0) this.radius = r;
  }

  private draw(season: AppendSeason): void {
    const ctx = this.ctx();
    if (ctx === null) return;
    const dpr = this.canvas.width / Math.max(1, this.width || 1);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const dark = this.dark;
    if (season === 'winter') drawWinterEdge(ctx, this.width, this.snow, dark, this.radius);
    if (season === 'summer' && dark) ctx.globalCompositeOperation = 'lighter';
    for (const p of this.particles) {
      const a = seasonParticleAlpha(p, season);
      if (a <= 0.01) continue;
      ctx.globalAlpha = a;
      switch (season) {
        case 'spring':
          drawPetal(ctx, p, dark);
          break;
        case 'rainy':
          drawRain(ctx, p, dark);
          break;
        case 'summer':
          drawFirefly(ctx, p, dark);
          break;
        case 'autumn':
          drawLeaf(ctx, p, dark);
          break;
        case 'winter':
          drawFlake(ctx, p, dark);
          break;
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}

/** `rgb(…)` / `rgba(…)` / `color(srgb …)` の明るさ(0〜1)。読めなければ明るい側(1)。 */
export function luminance(color: string): number {
  const srgb = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(color);
  let r: number;
  let g: number;
  let b: number;
  if (srgb !== null) {
    r = Number(srgb[1]);
    g = Number(srgb[2]);
    b = Number(srgb[3]);
  } else {
    const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(color);
    if (m === null) return 1;
    r = Number(m[1]) / 255;
    g = Number(m[2]) / 255;
    b = Number(m[3]) / 255;
  }
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// ── 描き方(季節ごと)──────────────────────────
// ⚠ 色は控えめに。ライトでは白い地に溶けないよう少し濃く、ダークでは淡く。

const PETAL = { light: ['#ee9fb7', '#f4b8cb', '#e68aa6'], dark: ['#f6c6d4', '#fadbe5', '#f2b0c4'] };
const LEAF = { light: ['#c4442a', '#d9752a', '#d2a31a'], dark: ['#e0674c', '#ef9a4c', '#ecc54a'] };

function drawPetal(ctx: CanvasRenderingContext2D, p: SeasonParticle, dark: boolean): void {
  const s = p.size;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.rot);
  ctx.fillStyle = (dark ? PETAL.dark : PETAL.light)[p.tint % 3]!;
  ctx.beginPath();
  // 先に小さな切れ込みのある花びら
  ctx.moveTo(0, s * 1.5);
  ctx.bezierCurveTo(s * 1.3, s * 0.6, s * 0.9, -s * 1.2, s * 0.25, -s * 1.4);
  ctx.lineTo(0, -s * 1.0);
  ctx.lineTo(-s * 0.25, -s * 1.4);
  ctx.bezierCurveTo(-s * 0.9, -s * 1.2, -s * 1.3, s * 0.6, 0, s * 1.5);
  ctx.fill();
  ctx.restore();
}

function drawRain(ctx: CanvasRenderingContext2D, p: SeasonParticle, dark: boolean): void {
  if (p.state === 'fall') {
    const len = p.size / Math.max(1, Math.hypot(p.vx, p.vy));
    ctx.strokeStyle = dark ? 'rgba(170, 200, 235, 0.45)' : 'rgba(80, 120, 170, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x - p.vx * len, p.y - p.vy * len);
    ctx.stroke();
    return;
  }
  // 上端の水滴(小さな丸 + 光)
  ctx.fillStyle = dark ? 'rgba(185, 212, 245, 0.6)' : 'rgba(105, 145, 195, 0.5)';
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
  ctx.beginPath();
  ctx.arc(p.x - p.size * 0.35, p.y - p.size * 0.35, p.size * 0.35, 0, Math.PI * 2);
  ctx.fill();
  // 落ちた瞬間の波紋(0.9 秒で広がって消える)
  if (p.ripple >= 0 && p.ripple < 0.9) {
    const k = p.ripple / 0.9;
    const rx = 2 + k * 10;
    ctx.globalAlpha *= 1 - k;
    ctx.strokeStyle = dark ? 'rgba(185, 212, 245, 0.7)' : 'rgba(90, 130, 180, 0.6)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.ellipse(p.x, APPEND_SEASON_EDGE_Y, rx, rx * 0.3, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawFirefly(ctx: CanvasRenderingContext2D, p: SeasonParticle, dark: boolean): void {
  // 淡いハロー + 芯。ライトでは白い地に溶けないよう、黄緑を少し深くして輪郭の薄い影を添える
  const r = p.size * (dark ? 5.5 : 6.5);
  const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
  if (dark) {
    g.addColorStop(0, 'rgba(225, 255, 140, 0.55)');
    g.addColorStop(0.35, 'rgba(190, 240, 90, 0.18)');
    g.addColorStop(1, 'rgba(190, 240, 90, 0)');
  } else {
    g.addColorStop(0, 'rgba(150, 190, 10, 0.6)');
    g.addColorStop(0.35, 'rgba(185, 200, 30, 0.28)');
    g.addColorStop(1, 'rgba(225, 205, 60, 0)');
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = dark ? '#f4ffb0' : '#6f8c06';
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.size * (dark ? 0.7 : 0.9), 0, Math.PI * 2);
  ctx.fill();
  if (!dark) {
    ctx.fillStyle = 'rgba(250, 255, 200, 0.9)';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawLeaf(ctx: CanvasRenderingContext2D, p: SeasonParticle, dark: boolean): void {
  const s = p.size;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.rot);
  ctx.fillStyle = (dark ? LEAF.dark : LEAF.light)[p.tint % 3]!;
  ctx.beginPath();
  if (p.tint % 3 === 2) {
    // 銀杏(扇の形 + 短い軸)
    ctx.moveTo(0, s * 0.9);
    ctx.lineTo(-s * 1.2, -s * 0.5);
    ctx.quadraticCurveTo(0, -s * 1.4, s * 1.2, -s * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, s * 0.9);
    ctx.lineTo(0, s * 1.5);
    ctx.stroke();
  } else if (p.tint % 3 === 1) {
    // 楕円の葉(中央の葉脈を地の色で抜く)
    ctx.moveTo(0, -s * 1.4);
    ctx.quadraticCurveTo(s * 1.0, -s * 0.2, 0, s * 1.2);
    ctx.quadraticCurveTo(-s * 1.0, -s * 0.2, 0, -s * 1.4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.1);
    ctx.lineTo(0, s * 1.6);
    ctx.stroke();
  } else {
    // 紅葉(5 つの丸い裂片 ── 星形にしない)+ 短い軸
    // ⚠ 角度の順に一周する(下の軸の根元から時計回り: 左下 → 左上 → 上 → 右上 → 右下)
    const lobes = [150, 210, 270, 330, 390];
    const len = [0.8, 1.05, 1.3, 1.05, 0.8];
    ctx.moveTo(0, s * 0.35);
    lobes.forEach((deg, i) => {
      const a = (deg * Math.PI) / 180;
      const r = s * len[i]!;
      const w = 0.32;
      ctx.lineTo(Math.cos(a - w) * r * 0.45, Math.sin(a - w) * r * 0.45);
      ctx.quadraticCurveTo(Math.cos(a) * r * 1.15, Math.sin(a) * r * 1.15, Math.cos(a + w) * r * 0.45, Math.sin(a + w) * r * 0.45);
    });
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, s * 0.3);
    ctx.lineTo(0, s * 1.3);
    ctx.stroke();
  }
  ctx.restore();
}

function drawFlake(ctx: CanvasRenderingContext2D, p: SeasonParticle, dark: boolean): void {
  ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.9)' : 'rgba(150, 178, 212, 0.85)';
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
  ctx.fill();
}

/** 冬: 上端の積もった雪 + 角の霜。 */
function drawWinterEdge(ctx: CanvasRenderingContext2D, width: number, snow: number, dark: boolean, radius: number): void {
  const edge = APPEND_SEASON_EDGE_Y;
  // 角の霜(左右の上の角に淡い青白の滲みと短い結晶の線)── ⚠ カードの角丸の内側に切り抜く(外へ四角くはみ出さない)
  ctx.save();
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(0, edge, width, APPEND_SEASON_BAND_PX - edge, [radius, radius, 0, 0]);
  else ctx.rect(0, edge, width, APPEND_SEASON_BAND_PX - edge);
  ctx.clip();
  for (const cx of [0, width]) {
    const g = ctx.createRadialGradient(cx, edge, 0, cx, edge, 26);
    g.addColorStop(0, dark ? 'rgba(205, 228, 255, 0.32)' : 'rgba(140, 180, 225, 0.3)');
    g.addColorStop(1, 'rgba(140, 180, 225, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx === 0 ? 0 : width - 26, edge - 6, 26, 32);
    ctx.strokeStyle = dark ? 'rgba(220, 236, 255, 0.45)' : 'rgba(120, 160, 210, 0.4)';
    ctx.lineWidth = 0.7;
    const dir = cx === 0 ? 1 : -1;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of [
      [4, 4, 12, 10],
      [8, 2, 10, 13],
      [3, 11, 9, 16],
    ] as const) {
      ctx.moveTo(cx + dir * x1, edge + y1);
      ctx.lineTo(cx + dir * x2, edge + y2);
    }
    ctx.stroke();
  }
  ctx.restore();
  if (snow <= 0.05) return;
  // 積もった雪(上端に沿って、ゆるい凹凸)
  const inset = 14;
  ctx.fillStyle = dark ? 'rgba(240, 246, 255, 0.8)' : 'rgba(236, 243, 251, 0.98)';
  ctx.beginPath();
  ctx.moveTo(inset, edge + 0.5);
  for (let x = inset; x <= width - inset; x += 6) {
    const k = Math.min(1, (x - inset) / 18, (width - inset - x) / 18);
    ctx.lineTo(x, edge + 0.5 - snow * k * (0.75 + 0.25 * Math.sin(x * 0.07)));
  }
  ctx.lineTo(width - inset, edge + 0.5);
  ctx.closePath();
  ctx.fill();
  if (!dark) {
    ctx.strokeStyle = 'rgba(150, 178, 212, 0.55)';
    ctx.lineWidth = 0.6;
    ctx.stroke();
  }
}
