/**
 * 🔴 **いまどこを読んでいるかを、スクロールを聞かずに知る**(v4.1 PR-8、#2095 中盤)。
 *
 * - 本文の目印(見出し `h{level}` / 改ページ `hr.pkc-section-break` / ログの日付の見出し)を
 *   **スクロールの器を root にした `IntersectionObserver`** で見る。`scroll` を聞かない・位置を測らない(同期の配置計算 0)。
 * - 画面の上の帯(上 5%〜35%)を越えた目印のうち最後の物を「いま読んでいる所」とし、変わったときだけ `ChartContextSignal` を送る。
 * - 🔑 **定常コスト 0**: 聞く人(連動グラフ・PR-9 の別窓)が 0 になった瞬間に `disconnect()` する。
 *   `"bind"` の無いノートでは 1 つも作らない(作るのは `subscribeChartContext` を呼んだときだけ)。
 * - 本文の目印の並びは features 層の抽出(`gpu-chart-bind.ts`)と同じ数え方 ── 本文に行番号の印
 *   (`data-pkc-source-line`)が付いた物だけを数える(埋め込んだ別ノートの見出しを数えない)。
 */
import {
  logDayOfText,
  pageLabel,
  type ChartBindSpec,
  type ChartContextSignal,
} from '@features/chart/gpu-chart-bind';
import { preferredScrollBehavior } from './scroll-behavior';

export interface ChartAnchor {
  readonly el: Element;
  readonly key: string;
  readonly label: string;
}

/** 本文そのものの塊か(行番号の印があり、引用の中でも連動グラフ自身の中でもない)。 */
function ownBlock(root: Element, el: Element): boolean {
  if (!el.hasAttribute('data-pkc-source-line')) return false;
  const q = el.parentElement?.closest('blockquote, .pkc-gpu-chart');
  return q === null || q === undefined || !root.contains(q);
}

/**
 * 🔑 **目印を集める**(並びは本文の順)。heading / page は番号、log-day は日付が鍵。
 */
export function collectChartAnchors(root: Element, bind: Pick<ChartBindSpec, 'mode' | 'level'>): ChartAnchor[] {
  if (bind.mode === 'heading') {
    const hs = [...root.querySelectorAll(`h${bind.level}`)].filter((h) => ownBlock(root, h));
    return hs.map((el, i) => ({ el, key: String(i), label: (el.textContent ?? '').trim() }));
  }
  if (bind.mode === 'page') {
    const breaks = [...root.querySelectorAll('hr.pkc-section-break')].filter((h) => ownBlock(root, h));
    // 1 ページ目の目印 = 本文の最初の塊(連動グラフ自身は除く ── 上端に固定すると常に見えてしまう)
    const first = [...root.children].find((c) => c.querySelector('.pkc-gpu-chart') === null && !c.classList.contains('pkc-gpu-chart'));
    const els = [first ?? root, ...breaks];
    return els.map((el, i) => ({ el, key: String(i), label: pageLabel(i, els.length) }));
  }
  const out: ChartAnchor[] = [];
  for (const h of root.querySelectorAll('h2')) {
    if (!ownBlock(root, h)) continue;
    const day = logDayOfText(h.textContent ?? '');
    if (day !== null) out.push({ el: h, key: day, label: day });
  }
  return out;
}

export type ChartContextListener = (signal: ChartContextSignal) => void;

type AnchorState = 'above' | 'in' | 'below';

interface IoEntryLike {
  readonly target: Element;
  readonly isIntersecting: boolean;
  readonly boundingClientRect: { readonly top: number; readonly bottom: number };
  readonly rootBounds: { readonly top: number; readonly bottom?: number } | null;
}
type IoCtor = new (
  cb: (entries: readonly IoEntryLike[]) => void,
  opts?: { root?: Element | null; rootMargin?: string; threshold?: number | number[] },
) => { observe(el: Element): void; unobserve(el: Element): void; disconnect(): void };

/**
 * 「いま読んでいる所」の帯(画面の上 5%〜50%)。
 * 🔴 下端は 50%(v4.1 PR-9 の実ブラウザ smoke で 35% から広げた)── 上端に固定したグラフ(描画域は最大 32vh + 操作の行)が
 *   35% までを覆うので、前へ / 次へで見出しを「グラフのすぐ下」へ動かすと帯の外に出て、現在地が 1 つ前の節のまま
 *   (= グラフが元の節へ戻る)になっていた。固定したグラフのすぐ下を「読んでいる所」に含める。
 */
export const CHART_CONTEXT_BAND = { top: 0.05, bottom: 0.5 } as const;
export const CHART_CONTEXT_ROOT_MARGIN = '-5% 0px -50% 0px';

/** 固定したグラフの真下からの見出しの着地位置(px)。 */
export const CHART_CONTEXT_LAND_GAP = 8;

/**
 * 🔴 **固定したグラフの真下までを「読んでいる所」にする**(v4.2 PR-9 ③)。
 *
 * 直す前: 帯は常に画面の上 5%〜50% で、`scrollToChartContext` は見出しを帯の中へ押し込むために
 *   着地位置を `Math.min(offset + 8, 帯の下端 − 24)` で切り詰めていた ── 固定したグラフ(実サイズで広げた等)が
 *   帯の下端より高いと、**移動先の見出しと表の先頭行がグラフの裏に隠れた**。
 * 🔑 直し方: 着地はいつも「グラフの真下」(`offset + 8`)。帯の**下端**をグラフの真下の 1 段
 *   (`offset + max(48px, 画面の 10%)`)まで下げる ── 着地した見出しは帯に入り、現在地がその節に留まる。
 * ⚠ 帯の**上端は動かさない**(5% のまま)。上端をグラフの下端へずらすと帯が細くなり、一気に飛んだとき
 *   (見出しへ移る・Home キー)に帯を跨ぐ目印が 1 つも無く、`IntersectionObserver` の報告が来ないまま
 *   現在地が古いまま残った(実ブラウザ smoke で判明)。グラフの裏の見出しは帯の中 = 読み過ぎた所として数える。
 * @param offset 上端に固定したグラフの高さ(グラフの真下が 50% より上なら従来どおりの帯)
 * @param viewH スクロールの器の見えている高さ
 */
export function chartContextRootMargin(offset: number, viewH: number): string {
  if (!(offset > 0) || !(viewH > 0)) return CHART_CONTEXT_ROOT_MARGIN;
  const bottomLine = Math.min(viewH - 1, offset + Math.max(48, viewH * 0.1));
  if (bottomLine <= viewH * CHART_CONTEXT_BAND.bottom) return CHART_CONTEXT_ROOT_MARGIN;
  return `-${CHART_CONTEXT_BAND.top * 100}% 0px -${Math.max(0, Math.round(viewH - bottomLine))}px 0px`;
}

/** 見出しの着地位置(器の上端から px)。⚠ グラフが画面より高いときだけ、画面の中に収まる所で止める。 */
export function chartContextLanding(offset: number, viewH: number): number {
  const land = offset + CHART_CONTEXT_LAND_GAP;
  return viewH > 0 && land > viewH - 24 ? Math.max(CHART_CONTEXT_LAND_GAP, viewH - 24) : land;
}

class ContextWatch {
  readonly listeners = new Set<ChartContextListener>();
  private io: InstanceType<IoCtor> | null = null;
  private mo: MutationObserver | null = null;
  private anchors: ChartAnchor[] = [];
  private readonly states = new Map<Element, AnchorState>();
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** 聞き手ごとの「上端に固定したグラフの高さ」(帯をずらす量は一番高い物)。 */
  private readonly offsets = new Map<ChartContextListener, number>();
  private appliedOffset = 0;
  last: ChartContextSignal | null = null;

  constructor(
    readonly root: Element,
    readonly scrollRoot: Element | null,
    readonly lid: string,
    readonly bind: Pick<ChartBindSpec, 'mode' | 'level'>,
    private readonly onEmpty: () => void,
  ) {}

  private viewHeight(): number {
    const sr = this.scrollRoot as HTMLElement | null;
    if (sr !== null) return sr.clientHeight || 0;
    return (globalThis as { innerHeight?: number }).innerHeight ?? 0;
  }

  private makeIo(): void {
    const Io = (globalThis as { IntersectionObserver?: IoCtor }).IntersectionObserver;
    if (Io === undefined) return;
    const rootMargin =
      this.appliedOffset > 0 ? chartContextRootMargin(this.appliedOffset, this.viewHeight()) : CHART_CONTEXT_ROOT_MARGIN;
    this.io = new Io((entries) => this.onEntries(entries), { root: this.scrollRoot, rootMargin, threshold: 0 });
  }

  /** 🔴 聞き手の固定したグラフの高さを受ける(変わったら帯をずらして見張り直す ── v4.2 PR-9 ③)。 */
  setOffset(fn: ChartContextListener, px: number): void {
    if (px > 0) this.offsets.set(fn, px);
    else this.offsets.delete(fn);
    this.applyOffset();
  }

  private applyOffset(): void {
    const next = Math.round(Math.max(0, ...this.offsets.values()));
    if (next === this.appliedOffset) return;
    this.appliedOffset = next;
    if (this.io === null) return;
    // ⚠ `rootMargin` は作るときにしか渡せない ── 作り直して同じ目印を見る(最初の報告で今の位置が届く)
    this.io.disconnect();
    this.io = null;
    this.makeIo();
    const io = this.io as InstanceType<IoCtor> | null; // ⚠ `makeIo` が置き直す(TS は null のままと読む)
    for (const a of this.anchors) io?.observe(a.el);
  }

  start(): void {
    this.makeIo();
    this.collect();
    // 本文の塊が差し替わったら目印を集め直す(⚠ スクロールでは動かない ── DOM が変わったときだけ)
    const MO = (globalThis as { MutationObserver?: typeof MutationObserver }).MutationObserver;
    if (MO !== undefined) {
      this.mo = new MO(() => this.scheduleRefresh());
      // ⚠ 直下の塊の出入りだけを見る(本文の塊はここで差し替わる)── グラフ自身の字の書き換えでは動かない
      this.mo.observe(this.root, { childList: true });
    }
    // 目印が見えない環境(IntersectionObserver が無い)では、最初の目印を現在地にする
    if (this.io === null) this.emit(0);
  }

  get observing(): boolean {
    return this.io !== null;
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.collect();
    }, 0);
  }

  private collect(): void {
    const next = collectChartAnchors(this.root, this.bind);
    const same = next.length === this.anchors.length && next.every((a, i) => a.el === this.anchors[i]!.el && a.key === this.anchors[i]!.key);
    if (same) {
      // 🔑 本文の塊が差し替わった(保存した)── 目印は同じでも、今の場所のデータが変わったかもしれない。
      //    今の 1 通をもう一度届ける(受け手が本文を比べ、変わっていなければ何もしない)
      if (this.last !== null) for (const fn of [...this.listeners]) fn(this.last);
      return;
    }
    for (const a of this.anchors) this.io?.unobserve(a.el);
    this.states.clear();
    this.anchors = next;
    for (const a of next) this.io?.observe(a.el);
  }

  private onEntries(entries: readonly IoEntryLike[]): void {
    const fresh = new Map<Element, AnchorState>();
    for (const e of entries) {
      let s: AnchorState;
      if (e.isIntersecting) s = 'in';
      else {
        const top = e.rootBounds?.top ?? 0;
        s = e.boundingClientRect.bottom <= top ? 'above' : 'below';
      }
      this.states.set(e.target, s);
      fresh.set(e.target, s);
    }
    const band = entries.find((e) => e.rootBounds !== null && typeof e.rootBounds.bottom === 'number')?.rootBounds;
    if (band !== undefined && band !== null) this.settleByPosition(fresh, band.top, band.bottom!);
    else this.settleByOrder(fresh);
    let cur = -1;
    this.anchors.forEach((a, i) => {
      const s = this.states.get(a.el);
      if (s === 'in' || s === 'above') cur = i;
    });
    this.emit(Math.max(0, cur));
  }

  /**
   * 🔴 **報告の無かった目印の状態を、本文の順で正す**(v4.1 PR-9 の実ブラウザ smoke で判明)。
   * ⚠ `IntersectionObserver` は**交差が変わった目印しか**報告しない ── Q3 を読んでいる所から先頭へ一気に戻る
   *   (Home キー・スクロールバーを掴んで動かす・「先頭へ」)と、Q2 は「帯の上で交差せず」→「帯の下で交差せず」と
   *   交差の有無が変わらないので報告が来ず、古い `above` のまま残る ── 現在地が Q1 ではなく Q2 になっていた。
   * 🔑 実ブラウザ: 報告の無かった目印だけ今の位置を読む(`settleByPosition`)。帯の下端が分からない環境では、
   *   本文の順で推す ── 「帯の中 / 下」と報告された目印より後ろは上に在りえず、「帯の中 / 上」より前は下に在りえない。
   *   ⚠ どちらも見張りを増やさない(スクロールの口を張らない ── 読むのは報告が届いたときだけ)。
   */
  private settleByPosition(fresh: ReadonlyMap<Element, AnchorState>, top: number, bottom: number): void {
    // 🔑 報告の無かった目印だけ、今の位置で読む(`IntersectionObserver` の報告はレイアウトの後に届く ── 読み直しを強いない)
    for (const a of this.anchors) {
      if (fresh.has(a.el)) continue;
      const r = a.el.getBoundingClientRect();
      this.states.set(a.el, r.bottom <= top ? 'above' : r.top >= bottom ? 'below' : 'in');
    }
  }

  private settleByOrder(fresh: ReadonlyMap<Element, AnchorState>): void {
    if (fresh.size === 0) return;
    let firstNotAbove = Infinity;
    let lastNotBelow = -1;
    this.anchors.forEach((a, i) => {
      const s = fresh.get(a.el);
      if (s === undefined) return;
      if (s !== 'above' && i < firstNotAbove) firstNotAbove = i;
      if (s !== 'below') lastNotBelow = i;
    });
    this.anchors.forEach((a, i) => {
      if (fresh.has(a.el)) return;
      const s = this.states.get(a.el);
      if (s === 'above' && i > firstNotAbove) this.states.set(a.el, 'below');
      else if (s === 'below' && i < lastNotBelow) this.states.set(a.el, 'above');
    });
  }

  private emit(index: number): void {
    const a = this.anchors[index];
    if (a === undefined) return;
    const signal: ChartContextSignal = {
      lid: this.lid,
      mode: this.bind.mode,
      key: a.key,
      label: a.label,
      index,
      total: this.anchors.length,
    };
    const l = this.last;
    if (l !== null && l.key === signal.key && l.index === signal.index && l.total === signal.total) return;
    this.last = signal;
    for (const fn of [...this.listeners]) fn(signal);
  }

  remove(fn: ChartContextListener): void {
    this.listeners.delete(fn);
    if (this.offsets.delete(fn) && this.listeners.size > 0) this.applyOffset();
    if (this.listeners.size > 0) return;
    this.stop();
    this.onEmpty();
  }

  stop(): void {
    this.io?.disconnect();
    this.io = null;
    this.mo?.disconnect();
    this.mo = null;
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.states.clear();
    this.anchors = [];
  }
}

/** 本文の根 → 種類ごとの見張り(同じ本文の連動グラフ・別窓は 1 本を共有する)。 */
const watches = new WeakMap<Element, Map<string, ContextWatch>>();
let liveWatchCount = 0;

/** test 用: 生きている見張り(= 動いている `IntersectionObserver`)の数。 */
export function liveChartContextWatches(): number {
  return liveWatchCount;
}

export interface ChartContextWatchOptions {
  /** 本文の根(`[data-pkc-field="detail-body"]`)。 */
  readonly root: Element;
  /** スクロールの器(`null` なら画面)。 */
  readonly scrollRoot: Element | null;
  readonly lid: string;
  readonly bind: Pick<ChartBindSpec, 'mode' | 'level'>;
}

/**
 * 🔴 **現在地を聞く**。最初の 1 人で見張りを作り、最後の 1 人が抜けたら `disconnect()` する。返り値で抜ける。
 * ⚠ 既に現在地が分かっていれば、聞き始めた人へすぐ 1 通送る(後から来た連動グラフも今の場所に揃う)。
 */
export function subscribeChartContext(opts: ChartContextWatchOptions, fn: ChartContextListener): () => void {
  const key = `${opts.bind.mode}:${opts.bind.mode === 'heading' ? opts.bind.level : 0}`;
  let byKey = watches.get(opts.root);
  if (byKey === undefined) {
    byKey = new Map();
    watches.set(opts.root, byKey);
  }
  let w = byKey.get(key);
  if (w === undefined) {
    const created = new ContextWatch(opts.root, opts.scrollRoot, opts.lid, opts.bind, () => {
      liveWatchCount -= 1;
      const m = watches.get(opts.root);
      m?.delete(key);
      if (m !== undefined && m.size === 0) watches.delete(opts.root);
    });
    byKey.set(key, created);
    liveWatchCount += 1;
    created.listeners.add(fn);
    created.start();
    w = created;
  } else {
    w.listeners.add(fn);
    if (w.last !== null) fn(w.last);
  }
  const watch = w;
  let done = false;
  offsetSetters.set(fn, (px) => {
    if (!done) watch.setOffset(fn, px);
  });
  return () => {
    offsetSetters.delete(fn);
    if (done) return;
    done = true;
    watch.remove(fn);
  };
}

const offsetSetters = new WeakMap<ChartContextListener, (px: number) => void>();

/**
 * 🔴 **聞き手の上端に固定したグラフの高さを知らせる**(v4.2 PR-9 ③)── 現在地の帯をグラフの真下へずらす。
 * `0` で元の帯へ戻す。⚠ `subscribeChartContext` に渡したのと同じ `fn` で呼ぶ(抜けた後は何もしない)。
 */
export function setChartContextOffset(fn: ChartContextListener, px: number): void {
  offsetSetters.get(fn)?.(px);
}

/**
 * 🔴 **その見出しへ動かすときの行き先(スクロールの位置)**(#2313)。器(`scrollRoot`)で動かすときだけ数で返す(無ければ `null`)。
 * 🔴 見出しは**いつも固定したグラフの真下**へ置く(v4.2 PR-9 ③ ── 帯の下端で切り詰めるとグラフの裏に隠れた)。
 *    現在地が 1 つ前の節に戻らないのは、帯のほうをグラフの下端へずらしているから(`chartContextRootMargin`)
 * ⚠ 動かす側(`scrollToChartContext`)と、着いたかを見る側(`gpu-chart-bound.ts` の着地の控え)が同じ数を使う。
 */
export function chartContextScrollTop(el: Element, sr: Element | null, offset: number): number | null {
  if (sr === null || typeof (sr as HTMLElement).scrollTo !== 'function') return null;
  const land = chartContextLanding(offset, (sr as HTMLElement).clientHeight);
  const top = el.getBoundingClientRect().top - sr.getBoundingClientRect().top + sr.scrollTop - land;
  return Math.max(0, top);
}

/**
 * 🔑 **目印へ動かす**(連動グラフの「前へ / 次へ」とラベルから本文へ ── 双方向)。
 * 位置を測るのは押したときの 1 回だけ。`prefers-reduced-motion: reduce` では即時に動かす。
 * @param target 番号(heading / page)か鍵(log-day の日付)
 * @param offset 上端に固定したグラフの高さぶん下げる(見出しがグラフの裏に隠れない)
 * @returns 目印が見つかったか
 */
export function scrollToChartContext(
  root: Element,
  bind: Pick<ChartBindSpec, 'mode' | 'level'>,
  target: { readonly index: number } | { readonly key: string },
  opts: { readonly scrollRoot?: Element | null; readonly offset?: number; readonly instant?: boolean } = {},
): boolean {
  const anchors = collectChartAnchors(root, bind);
  const a = 'key' in target ? anchors.find((x) => x.key === target.key) : anchors[target.index];
  if (a === undefined) return false;
  // ⚠ 別ウィンドウから動かすときは即時(裏の窓の滑らかなスクロールは間引かれて途中で止まりうる ── 見ているのは別ウィンドウ)
  const behavior: ScrollBehavior = opts.instant === true ? 'instant' : preferredScrollBehavior();
  const sr = opts.scrollRoot ?? null;
  const top = chartContextScrollTop(a.el, sr, opts.offset ?? 0);
  if (sr !== null && top !== null) {
    (sr as HTMLElement).scrollTo({ top, behavior });
    return true;
  }
  if (typeof (a.el as HTMLElement).scrollIntoView === 'function') (a.el as HTMLElement).scrollIntoView({ behavior, block: 'start' });
  return true;
}
