/**
 * 🔴 **スクロール連動グラフの操作バーと配線**(v4.1 PR-8、#2095 中盤)。
 *
 * - 現在地(`chart-context-watch.ts` の `ChartContextSignal`)が変わったら、本文から作った時点のデータ
 *   (`extractBoundChartFrames`)へ `updateData(…, { animate: true })` で切り替える。
 * - 操作バー(`bind` の付いたグラフだけ): 現在の連動先 / 前へ・次へ / 追従 ON ⇄ 固定中 / 上端に固定 ⇄ 固定を解除。
 *   どれも押し直せば元へ戻る(片道の操作を作らない ── CLAUDE.md §2-9)。
 * - 本文は**読むたびに比べる**: 本文が変わっていれば(保存した)時点のデータを作り直す。変わっていなければ作り直さない。
 */
import {
  BOUND_EMPTY_REASON,
  BOUND_FRAMES_SOURCE_LABEL,
  BOUND_FRAMES_SOURCE_TIP,
  extractBoundChartFrames,
  frameForSignal,
  type BoundChartDataset,
  type BoundChartFrame,
  type BoundChartSource,
  type ChartContextSignal,
} from '@features/chart/gpu-chart-bind';
import type { ChartBindSpec, GpuChartSpec } from '@features/chart/gpu-chart-spec';
import { compactLayoutOf, type CompactLayout } from '@features/chart/gpu-chart-floating';
import {
  chartContextScrollTop,
  collectChartAnchors,
  scrollToChartContext,
  setChartContextOffset,
  subscribeChartContext,
  type ChartContextListener,
} from './chart-context-watch';
import type { GpuChartView } from './gpu-chart';

/** 上端に固定したときに付ける印(`app.css`)。 */
export const GPU_CHART_STICKY_CLASS = 'pkc-gpu-chart-sticky';
/** 🔴 縮小表示の印(グラフの枠 `.pkc-gpu-chart` に `"true"` / `"false"`。v4.2 PR-1)。 */
export const GPU_CHART_COMPACT_ATTR = 'data-pkc-gpu-chart-compact';

/**
 * 🔑 **固定するのは本文の根の直下の塊**(器そのものではない)。
 * ⚠ 器は差分描画の塊(`.pkc-md-block` › `.pkc-render-slot`)に包まれている ── `position: sticky` は親の箱の中でしか
 *   留まらないので、器に付けると親の高さ(= グラフの高さ)の中で動けず、そのまま流れる(実ブラウザの smoke で判明)。
 */
export function stickyTargetOf(host: HTMLElement, bodyRoot: HTMLElement): HTMLElement {
  let el: HTMLElement = host;
  while (el.parentElement !== null && el.parentElement !== bodyRoot) el = el.parentElement;
  return el.parentElement === bodyRoot ? el : host;
}

/**
 * 🔑 **本文の今の閲覧位置**(親の追従 ON / 固定中に関係なく)── 別ウィンドウ(PR-9)へ配る中身。
 * ⚠ 親が固定中でも、別ウィンドウには読んでいる場所を配る(追従・固定の判断は別ウィンドウ側が持つ)。
 */
export interface ChartReadingPoint {
  readonly signal: ChartContextSignal | null;
  readonly index: number;
  readonly total: number;
  readonly frame: BoundChartFrame | null;
  readonly mode: ChartBindSpec['mode'];
}

export interface ChartBindingHandle {
  readonly following: boolean;
  readonly sticky: boolean;
  /** 🔴 上端に固定したまま実描画の大きさへ広げているか(v4.2 PR-1)。固定していないときは常に `false`。 */
  readonly expanded: boolean;
  /** 縮小表示の今の倍率と見た目の大きさ(縮小していなければ `null`)。 */
  readonly compact: CompactLayout | null;
  /** 実描画の大きさへ広げる(`true`)/ 縮小に戻す(`false`)。⚠ 固定していないときは何もしない。 */
  setExpanded(on: boolean): void;
  /** いま見せている時点の番号。 */
  readonly index: number;
  setFollowing(on: boolean): void;
  setSticky(on: boolean): void;
  /** 前(-1)・次(+1)の時点へ。 */
  step(dir: 1 | -1): void;
  /** 本文の今の閲覧位置(本文が変わっていれば作り直してから)。 */
  reading(): ChartReadingPoint;
  /** 時点の名前の一覧(別ウィンドウの前へ・次への判定)。 */
  framesMeta(): readonly { key: string; label: string }[];
  /** 🔑 データの所在(`'frames'` = グラフ内定義 / `'body'` = 本文の表)── 別ウィンドウの所在の印(#2186 ②)。 */
  dataSource(): BoundChartSource;
  /** 番号の時点(別ウィンドウの「前へ / 次へ」への返事に使う)。 */
  frameAt(i: number): BoundChartFrame | null;
  /** 本文をその時点の場所へ動かす(別ウィンドウからの `jump` ── 双方向。⚠ 即時に動かす)。 */
  jump(i: number): void;
  /**
   * 閲覧位置・データの変化を聞く(親の追従 ON / 固定中に関係なく)。返り値で抜ける。
   * @param dataChanged 本文が変わって時点のデータを作り直した
   */
  onReading(fn: (p: ChartReadingPoint, dataChanged: boolean) => void): () => void;
  dispose(): void;
}

export interface ChartBindingArgs {
  readonly view: GpuChartView;
  /** グラフの器。 */
  readonly host: HTMLElement;
  readonly base: GpuChartSpec & { readonly bind: ChartBindSpec };
  /** 本文の根(目印を探す所)。 */
  readonly bodyRoot: HTMLElement;
  readonly scrollRoot: Element | null;
  readonly lid: string;
  readonly getNoteBody: () => string | null;
  /** 器を置いたときに作った時点のデータ(作り直さないで済むように渡す)。 */
  readonly initial: { readonly body: string; readonly data: BoundChartDataset };
}

/** 連動先の表示(`連動: Q2 (2 / 4)` / `連動: ページ 2 / 4` / `連動: 2026-11-20 (3 / 10)`)。 */
export function bindLabelText(mode: ChartBindSpec['mode'], frame: BoundChartFrame | null, index: number, total: number): string {
  if (frame === null) return '連動: (なし)';
  if (mode === 'page' || index < 0) return `連動: ${frame.label}`;
  return `連動: ${frame.label} (${index + 1} / ${total})`;
}

/** 目印の数と本文の区切りの数が合わないときの文(どの節のデータかを取り違えて描かない)。 */
export const BIND_MISMATCH_REASON = '本文の見出しの数とグラフの区切りの数が合わないため、この場所のデータを特定できません';

/**
 * 🔑 **現在地 → 時点**。heading / page は番号で引くが、⚠ 本文の目印の数(`signal.total`)と時点の数が違うときは
 * 番号の対応が崩れている(setext 見出し・リストの中の見出しなど)── heading は見出しの字で引き直し、
 * それでも引けなければ「特定できない」を返す(隣の節のデータを描かない)。
 */
export function resolveFrame(
  data: BoundChartDataset,
  s: ChartContextSignal,
): { index: number; frame: BoundChartFrame | null; mismatch?: true } {
  if (data.mode === 'log-day') {
    const f = frameForSignal(data, s);
    return { index: f === null ? -1 : data.frames.indexOf(f), frame: f };
  }
  if (s.total === data.frames.length) return { index: s.index, frame: data.frames[s.index] ?? null };
  if (data.mode === 'heading') {
    const k = data.frames.findIndex((f) => f.label === s.label);
    if (k >= 0) return { index: k, frame: data.frames[k]! };
  }
  return { index: -1, frame: { key: '', label: s.label, spec: null, reason: BIND_MISMATCH_REASON }, mismatch: true };
}

/** 着地を待つ時計(本文のスクロールが止まったかを見る間隔と、止まったと見る回数・最長の回数)。 */
const LANDING_TICK_MS = 60;
const LANDING_STILL_TICKS = 3;
const LANDING_MAX_TICKS = 40;
/**
 * 🔴 着いた所が行き先からこれ以上離れていたら、読む人が動かしたと読む(#2313)。⚠ 1 行ぶんより小さく、端数より大きく
 *   (丸めのずれで「動かした」と読まない)。
 */
const LANDING_AWAY_PX = 24;

/**
 * 🔴 **「前へ / 次へ」で動かしている途中に、読む人が別の場所へ動かしたか**(#2313)。純関数(単体テストで押さえる)。
 * 引数は行き先までの残り(px、絶対値)── 前に見た時(`prevDist`)と今(`dist`)。
 * - 動いている途中: 残りが**増えた**(滑らかなスクロールは近づくだけ)。丸めの 2px は見逃す。
 * - 止まった時(`stopped`): 残りが `LANDING_AWAY_PX` より大きい。
 * ⚠ 残りは毎回、その時の行き先で測る(位置どうしで比べると、本文が伸びて画面ごとずれた分を「動かした」と読む)。
 */
export function landingInterrupted(prevDist: number, dist: number, stopped: boolean): boolean {
  if (dist > prevDist + 2) return true;
  return stopped && dist > LANDING_AWAY_PX;
}

/** 2 通の現在地が同じ場所を指すか(配り直しの見分け)。 */
export function sameChartSignal(a: ChartContextSignal, b: ChartContextSignal): boolean {
  return a.key === b.key && a.index === b.index && a.total === b.total && a.label === b.label;
}

/**
 * 🔴 **連動を付ける**。返り値の `dispose()` で現在地の購読を抜ける(最後の 1 人なら見張りごと止まる)。
 */
export function attachChartBinding(args: ChartBindingArgs): ChartBindingHandle {
  const { view, host, base, bodyRoot, scrollRoot, lid } = args;
  const bind = base.bind;
  const doc = host.ownerDocument;
  const stickyEl = stickyTargetOf(host, bodyRoot);
  let body = args.initial.body;
  let data = args.initial.data;
  let index = -1;
  let following = true;
  let sticky = bind.sticky;
  /** 🔴 上端に固定したまま実描画の大きさへ広げているか(v4.2 PR-1)。固定し直すたびに縮小から始める。 */
  let expanded = false;
  let compact: CompactLayout | null = null;
  /** 縮小に戻した直後、見出しを置き直すまで帯を動かさない(`setExpanded`)。 */
  let relanding = false;
  let lastSignal: ChartContextSignal | null = null;
  /** 今の絵を描いたときの本文(配り直しで描き直すかの判断 ── 本文が変わっていれば描き直す)。 */
  let shownBody = body;
  let disposed = false;

  /** 本文が変わっていれば時点のデータを作り直す。作り直したら真。 */
  const refreshData = (): boolean => {
    const now = args.getNoteBody();
    if (now === null || now === body) return false;
    body = now;
    data = extractBoundChartFrames(now, base);
    return true;
  };
  const freshData = (): BoundChartDataset => {
    refreshData();
    return data;
  };

  // ── 操作バー
  const bar = doc.createElement('div');
  bar.className = 'pkc-gpu-chart-bind';
  bar.setAttribute('data-pkc-field', 'gpu-chart-bind');
  bar.setAttribute('data-pkc-gpu-chart-bind-mode', bind.mode);
  const mkBtn = (op: string, text: string, tip: string): HTMLButtonElement => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'pkc-gpu-chart-btn';
    b.setAttribute('data-pkc-variant', 'ghost');
    b.setAttribute('data-pkc-gpu-chart-op', op);
    b.textContent = text;
    b.title = tip;
    return b;
  };
  const label = mkBtn('bind-jump', '連動: ', '本文のこの場所へ移動します');
  label.classList.add('pkc-gpu-chart-bind-label');
  label.setAttribute('data-pkc-field', 'gpu-chart-bind-label');
  const prev = mkBtn('bind-prev', '◀ 前へ', '前の場所のデータを表示します(追従中は本文もその場所へ移動します)');
  const next = mkBtn('bind-next', '次へ ▶', '次の場所のデータを表示します(追従中は本文もその場所へ移動します)');
  const follow = mkBtn('bind-follow', '追従 ON', '');
  follow.setAttribute('data-pkc-field', 'gpu-chart-follow');
  const stick = mkBtn('bind-sticky', '', '');
  stick.setAttribute('data-pkc-field', 'gpu-chart-sticky');
  // 🔴 縮小 ⇄ 実サイズ(v4.2 PR-1)── 上端に固定しているときだけ出す
  const expand = mkBtn('bind-expand', '', '');
  expand.setAttribute('data-pkc-field', 'gpu-chart-expand');
  // 🔑 データの所在(#2162 §6)── `"frames"` 直書きのときだけ控えめに出す(本文の表から作る連動には出さない)
  const sourceMark = doc.createElement('span');
  sourceMark.setAttribute('data-pkc-field', 'gpu-chart-bind-source');
  sourceMark.textContent = BOUND_FRAMES_SOURCE_LABEL;
  sourceMark.title = BOUND_FRAMES_SOURCE_TIP;
  const spacer = doc.createElement('span');
  spacer.className = 'pkc-gpu-chart-spacer';
  bar.append(label, sourceMark, spacer, prev, next, follow, expand, stick);
  const firstBar = view.element.querySelector('[data-pkc-field="gpu-chart-bar"]');
  if (firstBar !== null) firstBar.after(bar);
  else view.element.prepend(bar);

  /**
   * 🔴 **縮小の枠**(v4.2 PR-1)── 描画面(`.pkc-gpu-chart-stage`)を包む。縮小中は枠の高さを見た目の高さにして
   *   `overflow: hidden`、中の描画面は実描画の大きさのまま `transform: scale()` で縮めて見せる。
   *   ⚠ 描画面の `clientWidth` / `clientHeight`(描く論理解像度)は transform の影響を受けない ── 縮めても描き直さない。
   */
  const stage = view.element.querySelector<HTMLElement>('[data-pkc-gpu-chart-stage]');
  const viewport = doc.createElement('div');
  viewport.className = 'pkc-gpu-chart-viewport';
  viewport.setAttribute('data-pkc-field', 'gpu-chart-viewport');
  const hint = doc.createElement('span');
  hint.className = 'pkc-gpu-chart-compact-hint';
  hint.setAttribute('data-pkc-field', 'gpu-chart-compact-hint');
  hint.setAttribute('aria-hidden', 'true');
  hint.textContent = 'クリックで実サイズ表示';
  if (stage !== null) {
    stage.before(viewport);
    viewport.append(stage, hint);
  }

  /** 縮小の見た目を当てる / 外す(DOM だけ。状態は `sticky && !expanded`)。 */
  const applyCompact = (): void => {
    const on = sticky && !expanded && stage !== null;
    if (on) {
      // 🔑 実描画の大きさは描画面の箱(transform の影響を受けない)から読む。高さは指定どおり(`spec.height`)
      const renderW = stage.clientWidth || stage.offsetWidth || 1;
      const renderH = stage.clientHeight || view.currentSpec().height;
      compact = compactLayoutOf(renderW, renderH, bind);
      viewport.style.height = `${compact.visualH}px`;
      stage.style.transform = `scale(${compact.scale})`;
      stage.style.transformOrigin = 'top left';
      viewport.setAttribute('role', 'button');
      viewport.tabIndex = 0;
      viewport.setAttribute('aria-label', 'グラフを縮小して表示しています。押すと実サイズで表示します');
    } else {
      compact = null;
      viewport.style.removeProperty('height');
      stage?.style.removeProperty('transform');
      stage?.style.removeProperty('transform-origin');
      viewport.removeAttribute('role');
      viewport.removeAttribute('tabindex');
      viewport.removeAttribute('aria-label');
    }
    view.element.setAttribute(GPU_CHART_COMPACT_ATTR, on ? 'true' : 'false');
    viewport.setAttribute('aria-expanded', on ? 'false' : 'true');
    hint.hidden = !on;
  };

  const syncButtons = (): void => {
    follow.setAttribute('aria-pressed', following ? 'false' : 'true');
    follow.textContent = following ? '追従 ON' : '固定中';
    follow.title = following
      ? '本文を読み進めるとグラフが切り替わります。押すと今のグラフに固定します'
      : 'グラフを固定しています(スクロールしても切り替わりません)。押すと今読んでいる場所に戻ります';
    stick.setAttribute('aria-pressed', sticky ? 'true' : 'false');
    stick.textContent = sticky ? '固定を解除' : '上端に固定';
    stick.title = sticky
      ? 'グラフを画面の上端に固定しています。押すと本文と一緒に流れる配置に戻ります'
      : 'スクロールしてもグラフが画面の上端に残るようにします';
    stickyEl.classList.toggle(GPU_CHART_STICKY_CLASS, sticky);
    expand.hidden = !sticky;
    expand.setAttribute('aria-expanded', sticky && !expanded ? 'false' : 'true');
    expand.textContent = expanded ? '縮小に戻す' : '実サイズで表示';
    expand.title = expanded
      ? 'グラフを縮小した表示に戻します(Esc キーでも)'
      : 'グラフを実際の大きさで表示します(縮小したグラフを押しても広がります)';
    applyCompact();
    sourceMark.hidden = data.source !== 'frames';
    view.element.setAttribute('data-pkc-gpu-chart-following', following ? 'true' : 'false');
    const total = data.frames.length;
    prev.disabled = index <= 0;
    next.disabled = index < 0 || index >= total - 1;
  };

  /** 時点を見せる(データが無い時点は理由を出し、古い絵を隠す)。 */
  const show = (i: number, frame: BoundChartFrame | null, animate: boolean): void => {
    const total = data.frames.length;
    index = i;
    shownBody = body;
    label.textContent = bindLabelText(bind.mode, frame, i, total);
    view.element.setAttribute('data-pkc-gpu-chart-bind-key', frame?.key ?? '');
    if (frame === null || frame.spec === null) {
      view.setEmpty(frame?.reason ?? BOUND_EMPTY_REASON[bind.mode]);
    } else {
      view.setEmpty(null);
      view.updateData(frame.spec, { animate, resetViewport: true });
    }
    syncButtons();
  };

  /**
   * 🔴 **着地の控え**(#2159 §1)── 「次へ / 前へ」(追従中)・連動先の字・別ウィンドウの前へ / 次へで本文を動かした先の時点。
   * ⚠ 動かした先の見出しが、そのまま「読んでいる所」の帯に入るとは限らない:
   *   - 節が短いと、着いた見出しの次の見出しも帯(画面の上 5%〜50%)に入り、現在地が 1 つ先の節になる(Q2 を押して Q3 になる)
   *   - 本文の終わりが近いと見出しが帯まで上がらず、現在地が 1 つ前の節のまま残る(Q2 を押して Q1 に戻る)
   *   直す前はその便りがそのまま届き、押した時点から外れた(別ウィンドウへもその時点を送っていた)。
   * 🔑 動かし終えるまでに届いた便りは「押した時点に着いた」と読み、着いた場所の便りを覚える。読む人がそこから
   *   別の場所へ動かしたら(違う便りが届いたら)控えを外し、今までどおり現在地を追う。
   */
  let landing: { index: number; key: string | null; settling: boolean } | null = null;
  const signalKeyOf = (s: ChartContextSignal | null): string | null => (s === null ? null : `${s.key}\u0000${String(s.index)}\u0000${String(s.total)}`);
  /** 本文のスクロールが止まるまで待つ(滑らかなスクロールの途中で「着いた」としない)。⚠ 裏の窓でも進むよう時計で見る。 */
  const scrollPos = (): number =>
    scrollRoot !== null ? (scrollRoot as HTMLElement).scrollTop : ((globalThis as { scrollY?: number }).scrollY ?? 0);
  /**
   * 🔴 **読む人が途中で別の場所へ動かしたら、控えを外して現在地へ戻す**(#2313)。
   * ⚠ 直す前は、動かし終えるまでに届いた便りを全部「押した時点に着いた」と読んでいた ── 「前へ」の滑らかなスクロールの
   *   途中で読む人が先頭へ戻すと、先頭(Q1)を読んでいるのにグラフは押した時点(Q2)のまま残った(次に別の節へ動かすまで)。
   *   ⚠ 書き手の画面でも、読んでいる所と違う図が出る(CI の重い回で smoke が落ちて分かった。順番を作って毎回再現)。
   * 🔑 滑らかなスクロールは行き先へ近づくだけ ── 行き先から**離れていく**動き、または止まった所が行き先から離れている
   *   (行き先は本文の端で切り詰める)のは、読む人が動かした。行き先が分からない動かし方(器を持たない)は今までどおり。
   */
  const dropLanding = (): void => {
    landing = null;
    if (disposed || lastSignal === null) return;
    if (readers.size > 0) {
      const p = reading();
      for (const fn of [...readers]) fn(p, false);
    }
    if (following) applySignal(lastSignal, true);
  };
  /** 行き先(本文の端で切り詰める ── 端の近くでは見出しが行き先まで上がらない)。 */
  const reachable = (target: number): number => {
    const el = scrollRoot as HTMLElement | null;
    return el === null ? target : Math.min(target, Math.max(0, el.scrollHeight - el.clientHeight));
  };
  /**
   * ⚠ 行き先は毎回測り直す(`goalOf`)── 上の図が描き終わって本文が伸びると、ブラウザが見えている字を動かさないよう
   *   スクロールの位置も一緒にずらす。押した時に測った数のままだと、そのずれを「読む人が動かした」と読み違える。
   */
  const land = (i: number, goalOf: (() => number | null) | null = null): void => {
    const mine = { index: i, key: signalKeyOf(lastSignal), settling: true };
    landing = mine;
    /** 行き先までの残り(行き先が分からなければ `null` ── 今までどおり止まるのを待つだけ)。 */
    const distNow = (pos: number): number | null => {
      const target = goalOf === null ? null : goalOf();
      return target === null ? null : Math.abs(pos - reachable(target));
    };
    let prevPos = scrollPos();
    let prevDist = distNow(prevPos);
    let still = 0;
    let tries = 0;
    const tick = (): void => {
      if (disposed || landing !== mine) return;
      const pos = scrollPos();
      still = pos === prevPos ? still + 1 : 0;
      const stopped = still >= LANDING_STILL_TICKS || tries + 1 > LANDING_MAX_TICKS;
      // 行き先から離れていく / 離れた所で止まった ── 読む人が動かした
      const dist = distNow(pos);
      if (dist !== null && prevDist !== null && landingInterrupted(prevDist, dist, stopped)) {
        dropLanding();
        return;
      }
      prevPos = pos;
      prevDist = dist;
      tries += 1;
      if (stopped) {
        mine.settling = false;
        mine.key = signalKeyOf(lastSignal);
        return;
      }
      setTimeout(tick, LANDING_TICK_MS);
    };
    setTimeout(tick, LANDING_TICK_MS);
  };
  /** 現在地 → 見せる時点(着地の控えがあれば、押した時点)。 */
  const resolveNow = (d: BoundChartDataset, s: ChartContextSignal): { index: number; frame: BoundChartFrame | null } => {
    if (landing !== null) {
      const f = d.frames[landing.index];
      if (f !== undefined) return { index: landing.index, frame: f };
      landing = null; // 本文が変わって時点が減った ── 控えは捨てる
    }
    return resolveFrame(d, s);
  };

  const applySignal = (s: ChartContextSignal, animate: boolean, changedBefore = false): void => {
    // 🔴 同じ場所でも、本文が変わった(保存した)なら描き直す(古い数のまま残さない)
    // ⚠ 先に聞き手へ配るために作り直していたら、その事実を引き継ぐ(2 回目の比較は「変わっていない」と答える)
    const changed = refreshData() || changedBefore;
    const d = data;
    const r = resolveNow(d, s);
    if (!changed && r.index === index && r.frame !== null && r.frame.spec !== null && view.element.getAttribute('data-pkc-gpu-chart-bind-key') === r.frame.key) return;
    show(r.index, r.frame, animate);
  };

  /** 本文の該当場所へ(上端に固定していればそのぶん下げる)。 */
  const jumpTo = (i: number, instant = false, offsetOverride?: number): void => {
    const f = data.frames[i];
    if (f === undefined) return;
    const offset = offsetOverride ?? (sticky ? stickyEl.getBoundingClientRect().height : 0);
    const target = bind.mode === 'log-day' ? { key: f.key } : { index: i };
    // 🔑 行き先の位置を先に控える(着いたか / 読む人が途中で動かしたかを見る ── #2313)
    const anchors = collectChartAnchors(bodyRoot, bind);
    const a = bind.mode === 'log-day' ? anchors.find((x) => x.key === f.key) : anchors[i];
    const goalOf = a === undefined ? null : (): number | null => (a.el.isConnected ? chartContextScrollTop(a.el, scrollRoot, offset) : null);
    if (scrollToChartContext(bodyRoot, bind, target, { scrollRoot, offset, instant })) land(i, goalOf);
  };

  const step = (dir: 1 | -1): void => {
    const d = freshData();
    const i = Math.max(0, Math.min(d.frames.length - 1, (index < 0 ? 0 : index) + dir));
    if (i === index) return;
    show(i, d.frames[i] ?? null, true);
    // 🔑 追従中は本文もその場所へ動かす(グラフ → 本文の向き)。固定中はグラフだけめくる(読んでいる場所は動かさない)
    if (following) jumpTo(i);
  };

  const setFollowing = (on: boolean): void => {
    following = on;
    syncButtons();
    if (on && lastSignal !== null) applySignal(lastSignal, true);
  };
  const setSticky = (on: boolean): void => {
    sticky = on;
    // 🔑 固定し直したら縮小から始める / 解除したら(広げていても)本文の中の実描画の大きさへ戻る
    expanded = false;
    syncButtons();
    watchStickyHeight();
  };
  const setExpanded = (on: boolean): void => {
    if (!sticky || expanded === on) return;
    // 🔴 縮小に戻すとき、いまの節の見出しが広げたグラフの真下に在れば、縮小したグラフの真下へ置き直す(v4.2 PR-9 ③)
    //    ── 置き直さないと見出しが「読んでいる所」の帯の下へ取り残され、グラフが 1 つ前の節へ戻る(実ブラウザ smoke で判明)
    const keep = !on && following && index >= 0 && headingRightBelowChart();
    expanded = on;
    syncButtons();
    if (!keep) {
      pushOffset();
      return;
    }
    // ⚠ 置き直すまでは帯を縮めない ── 縮めると見出しが帯の下に出て、置き直す前に現在地が 1 つ前の節へ戻る
    relanding = true;
    const at = index;
    const finish = (): void => {
      relanding = false;
      if (!disposed && sticky && !expanded && index === at) jumpTo(at, true);
      pushOffset();
    };
    /**
     * ⚠ 縮む動き(0.18s)が終わってから測って置く ── 途中で測ると広げたときの高さぶん下へ置く。
     *   縮む間はスクロールの固定(`overflow-anchor`)が見えている字を動かさないので、置き直しは縮み終わってから。
     *   高さが 2 コマ続けて変わらなくなるまで待つ(最大 1 秒)。
     */
    const settle = (prev: number, tries: number): void => {
      requestAnimationFrame(() => {
        if (disposed) return;
        const h = stickyEl.getBoundingClientRect().height;
        if (Math.abs(h - prev) < 0.5 || tries > 60) finish();
        else settle(h, tries + 1);
      });
    };
    setTimeout(() => settle(-1, 0), 200);
  };
  /** いまの節の見出しが固定したグラフのすぐ下(48px 以内)に見えているか。 */
  const headingRightBelowChart = (): boolean => {
    const f = data.frames[index];
    if (f === undefined) return false;
    const anchors = collectChartAnchors(bodyRoot, bind);
    const a = bind.mode === 'log-day' ? anchors.find((x) => x.key === f.key) : anchors[index];
    if (a === undefined) return false;
    const gap = a.el.getBoundingClientRect().top - stickyEl.getBoundingClientRect().bottom;
    return gap >= -4 && gap <= 48;
  };

  /**
   * 🔴 **固定したグラフの高さを現在地の見張りへ知らせる**(v4.2 PR-9 ③)── 帯をグラフの真下へずらし、
   *   「見出しがグラフの真下に見える」と「現在地がその節に留まる」を両立させる。
   * 🔑 高さは縮小 ⇄ 実サイズの動き(0.18s)の後に決まる ── 固定している間だけ `ResizeObserver` で聞く
   *   (固定していなければ見張らない ── 定常コスト 0)。
   */
  let onSignal: ChartContextListener | null = null;
  let stickyRo: ResizeObserver | null = null;
  const pushOffset = (): void => {
    if (onSignal === null || disposed || relanding) return;
    setChartContextOffset(onSignal, sticky ? stickyEl.getBoundingClientRect().height : 0);
  };
  const watchStickyHeight = (): void => {
    pushOffset();
    if (sticky && stickyRo === null) {
      const RO = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
      if (RO !== undefined) {
        stickyRo = new RO(() => pushOffset());
        stickyRo.observe(stickyEl);
      }
    } else if (!sticky && stickyRo !== null) {
      stickyRo.disconnect();
      stickyRo = null;
    }
  };

  const onPrev = (): void => step(-1);
  const onNext = (): void => step(1);
  const onFollow = (): void => setFollowing(!following);
  const onStick = (): void => setSticky(!sticky);
  const onJump = (): void => jumpTo(index);
  const onExpand = (): void => setExpanded(!expanded);
  /**
   * 🔴 **縮小中の押す・触るは「実サイズで表示」に専念させる**(v4.2 PR-1)── 先に枠で受けて描画面へ渡さない
   *   (ドラッグでの移動・ホバーの詳細・ホイールの拡大が縮小した絵の上で誤って動かない)。
   */
  const blockWhileCompact = (e: Event): void => {
    if (compact === null) return;
    e.stopPropagation();
  };
  const onViewportPointerDown = (e: Event): void => {
    if (compact === null) return;
    e.stopPropagation();
    e.preventDefault();
  };
  /** 広げたら焦点を描画面へ(キーボードの操作と `Esc` がそのまま効く)。⚠ 見えている位置を動かさない。 */
  const expandByUser = (): void => {
    setExpanded(true);
    stage?.focus({ preventScroll: true });
  };
  const onViewportClick = (e: Event): void => {
    if (compact === null) return;
    e.stopPropagation();
    expandByUser();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (compact !== null && e.target === viewport && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      e.stopPropagation();
      expandByUser();
      return;
    }
    if (sticky && expanded && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setExpanded(false);
      viewport.focus({ preventScroll: true });
    }
  };
  expand.addEventListener('click', onExpand);
  viewport.addEventListener('pointerdown', onViewportPointerDown, true);
  viewport.addEventListener('pointermove', blockWhileCompact, true);
  viewport.addEventListener('wheel', blockWhileCompact, true);
  viewport.addEventListener('dblclick', blockWhileCompact, true);
  viewport.addEventListener('click', onViewportClick, true);
  view.element.addEventListener('keydown', onKey, true);
  prev.addEventListener('click', onPrev);
  next.addEventListener('click', onNext);
  follow.addEventListener('click', onFollow);
  stick.addEventListener('click', onStick);
  label.addEventListener('click', onJump);

  // 最初の時点(現在地が届くまで)── 1 つ目
  show(0, data.frames[0] ?? null, false);

  const readers = new Set<(p: ChartReadingPoint, dataChanged: boolean) => void>();
  const reading = (): ChartReadingPoint => {
    const d = freshData();
    if (lastSignal === null) return { signal: null, index: d.frames.length > 0 ? 0 : -1, total: d.frames.length, frame: d.frames[0] ?? null, mode: bind.mode };
    const r = resolveNow(d, lastSignal);
    return { signal: lastSignal, index: r.index, total: d.frames.length, frame: r.frame, mode: bind.mode };
  };

  const listener: ChartContextListener = (s) => {
    const prevSignal = lastSignal;
    lastSignal = s;
    if (disposed) return;
    const changed = refreshData();
    /**
     * 🔴 **同じ場所の便りの配り直しで、見せている時点を巻き戻さない**(#2159 §1)。
     * ⚠ 見張りは本文の塊が差し替わるたび(保存・描き直し・差分の当て直し)に、今の 1 通を**もう一度**届ける
     *   (`chart-context-watch.ts` の `collect`)。直す前はそれを「読む場所が変わった」と読み、
     *   「次へ」で Q2 を見せていた親のグラフを閲覧位置(Q1)へ戻し、開いたばかりの別ウィンドウにも Q1 を送っていた。
     * 🔑 本文が変わっていない同じ場所の配り直しは何もしない。本文が変わったときは今までどおり描き直す。
     * ⚠ 本文は別の口(`reading()` など)が先に読み直していることがある ── 追従中の絵が古い本文のものかも見る。
     */
    const redraw = changed || (following && shownBody !== body);
    if (!redraw && prevSignal !== null && sameChartSignal(prevSignal, s)) return;
    if (landing !== null) {
      const k = signalKeyOf(s);
      if (landing.settling) landing.key = k; // まだ動いている ── 着いた場所の便りとして覚える
      else if (k !== landing.key) landing = null; // 読む人が別の場所へ動かした ── 今までどおり現在地を追う
    }
    if (readers.size > 0) {
      // 🔑 別ウィンドウへは親の追従 ON / 固定中に関係なく配る
      const p = reading();
      for (const fn of [...readers]) fn(p, changed);
    }
    if (!following) return;
    applySignal(s, true, redraw);
  };
  const unsubscribe = subscribeChartContext({ root: bodyRoot, scrollRoot, lid, bind }, listener);
  onSignal = listener;
  watchStickyHeight();

  return {
    get following() {
      return following;
    },
    get sticky() {
      return sticky;
    },
    get expanded() {
      return expanded;
    },
    get compact() {
      return compact;
    },
    setExpanded,
    get index() {
      return index;
    },
    setFollowing,
    setSticky,
    step,
    reading,
    framesMeta: () => freshData().frames.map((f) => ({ key: f.key, label: f.label })),
    dataSource: () => freshData().source,
    frameAt: (i) => freshData().frames[i] ?? null,
    jump: (i) => {
      const d = freshData();
      // 🔑 追従中は親のグラフもその時点へ(本文が動いた先の便りを待たない ── 便りが変わらない短い本文でも揃う)
      if (following && i !== index && d.frames[i] !== undefined) show(i, d.frames[i]!, true);
      jumpTo(i, true);
    },
    onReading: (fn) => {
      readers.add(fn);
      return () => readers.delete(fn);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      readers.clear();
      stickyRo?.disconnect();
      stickyRo = null;
      unsubscribe();
      prev.removeEventListener('click', onPrev);
      next.removeEventListener('click', onNext);
      follow.removeEventListener('click', onFollow);
      stick.removeEventListener('click', onStick);
      label.removeEventListener('click', onJump);
      expand.removeEventListener('click', onExpand);
      viewport.removeEventListener('pointerdown', onViewportPointerDown, true);
      viewport.removeEventListener('pointermove', blockWhileCompact, true);
      viewport.removeEventListener('wheel', blockWhileCompact, true);
      viewport.removeEventListener('dblclick', blockWhileCompact, true);
      viewport.removeEventListener('click', onViewportClick, true);
      view.element.removeEventListener('keydown', onKey, true);
      bar.remove();
      stickyEl.classList.remove(GPU_CHART_STICKY_CLASS);
      // 🔑 縮小の枠を外して、描画面を元の場所へ戻す(器が使い回されても縮小の見た目を残さない)
      sticky = false;
      applyCompact();
      if (stage !== null && viewport.parentElement !== null) viewport.replaceWith(stage);
      view.element.removeAttribute(GPU_CHART_COMPACT_ATTR);
    },
  };
}
