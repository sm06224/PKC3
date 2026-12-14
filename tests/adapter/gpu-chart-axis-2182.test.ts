/** @vitest-environment happy-dom */
/**
 * 🔴 **#2182 ── 埋め込み幅の GPU グラフ: 区分の名前を全部出す・系列の凡例・1 段の操作バー**。
 *
 * 守る主張:
 *  1. 区分の軸(棒・ヒートマップの列)は字の実際の幅で置く ── 6 本・360px(`ICON / JMA / 標準 / GFS / ECMWF / GEM`)は
 *     刻み 1・水平・欠け 0(直す前は「90px に 1 つ」で刻み 2 になり、JMA・GFS・GEM が消えていた)
 *  2. 水平で重なる長い名前は、刻み 1 のまま 35〜45° に寝かせ、下の余白を字の長さから広げる(上限・「…」で切る)
 *  3. 区分が多すぎて斜めでも重なるときだけ、重ならない最小の刻み(2 以上)で間引く
 *  4. 数の軸(x が数)は今までどおり(見やすい刻み・水平)
 *  5. 2 系列以上は凡例(色の見本 + 名前)を描画面の上に出す ── 横にはみ出さず、多ければ「ほか N 系列」。
 *     1 系列は名前に意味があるときだけ。2D・PNG・書き出しの焼き込みは同じ 1 本で描く
 *  6. 上の行は 1 段の標準のバー(アイコンだけ・名前と説明・入り切らなければ「⋯」へ・「⋯」の項目は元のボタンを押す)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  layoutChart,
  mountGpuChart,
  paintChart2d,
  PAPER_CHART_THEME,
  setGpuChartTestHooks,
} from '../../src/adapter/ui/render/gpu-chart';
import {
  CATEGORY_LABEL_GAP,
  estimateTextWidth,
  fitCategoryAxis,
  homeRangeOf,
  layoutChartLegend,
  legendSeriesOf,
  LEGEND_MAX_ROWS,
  LEGEND_ROW,
  type MeasureText,
} from '../../src/features/chart/gpu-chart-viewport';
import { parseGpuChartSpec, type GpuChartSpec } from '../../src/features/chart/gpu-chart-spec';
import type { GpuSurface } from '../../src/adapter/platform/render/gpu-lease';
import { BAR_STD_ATTR, OVERFLOW_ATTR, refitBar, rowCount } from '../../src/adapter/ui/render/bar-overflow';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { bindActions } from '../../src/adapter/ui/actions/binder';

function spec(src: string | object): GpuChartSpec {
  const r = parseGpuChartSpec(typeof src === 'string' ? src : JSON.stringify(src));
  if (!r.ok) throw new Error(r.error);
  return r.spec;
}

/** 測りの口: 半角 6.6px・全角 11px(11px の字の実測に近い固定値 ── 実装の見積りとは別の式で持つ)。 */
const measure: MeasureText = (t) => [...t].reduce((w, ch) => w + ((ch.codePointAt(0) ?? 0) >= 0x2e80 ? 11 : 6.6), 0);

/** 字の幅を返す偽の 2D の器(描いた字・回した角度を控える)。 */
function fake2d(): { ctx: Record<string, unknown>; texts: Array<{ text: string; rotated: boolean }>; rects: number } {
  const texts: Array<{ text: string; rotated: boolean }> = [];
  let rotation = 0;
  const saved: number[] = [];
  let rects = 0;
  const base: Record<string, unknown> = { fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '', textAlign: '', textBaseline: '', lineJoin: '' };
  const ctx = new Proxy(base, {
    get(t, k: string) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s: string) => ({ width: measure(s) });
      if (k === 'fillText') return (s: string) => texts.push({ text: s, rotated: rotation !== 0 });
      if (k === 'rotate') return (a: number) => (rotation += a);
      if (k === 'save') return () => saved.push(rotation);
      if (k === 'restore') return () => (rotation = saved.pop() ?? 0);
      if (k === 'fillRect') return () => (rects += 1);
      return () => {};
    },
    set(t, k: string, v) {
      t[k] = v;
      return true;
    },
  });
  return { ctx, texts, get rects() { return rects; } } as never;
}

const SIX = ['ICON', 'JMA', '標準', 'GFS', 'ECMWF', 'GEM'];
const sixBars = (labels = SIX, datasets: object[] = [{ label: '降水量', data: [3, 5, 4, 6, 2, 7] }]) =>
  spec({ type: 'bar', labels, datasets });

describe('🔴 区分の軸の字(fitCategoryAxis / layoutChart)', () => {
  it('6 本・360px(実報告の 6 モデル)は刻み 1・水平・欠け 0', () => {
    const s = sixBars();
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 360, 300);
    expect(l.xTicks.step).toBe(1);
    expect(l.xTicks.labels).toEqual(SIX);
    expect(l.xLabelAngle).toBe(0);
    // 隣どうしの字が重ならない(独立に測る ── 区分の中心は 1 区分の幅ずつ並ぶ)
    const pitch = l.rect.w / (homeRangeOf(s).xMax - homeRangeOf(s).xMin);
    for (let i = 1; i < SIX.length; i++) expect((measure(SIX[i - 1]!) + measure(SIX[i]!)) / 2 + CATEGORY_LABEL_GAP).toBeLessThanOrEqual(pitch);
  });

  it('canvas が無いとき(見積り)も 6 本・360px は全部出る / 実際に描く字も 6 つ(重なり飛ばしで消えない)', () => {
    const s = sixBars();
    const l = layoutChart(null, s, homeRangeOf(s), 360, 300);
    expect(l.xTicks.labels).toEqual(SIX);
    const c = document.createElement('canvas');
    const f = fake2d();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => f.ctx as never);
    paintChart2d(c, s, homeRangeOf(s), 360, 300, 1, PAPER_CHART_THEME);
    for (const name of SIX) expect(f.texts.some((t) => t.text === name), `「${name}」が描かれない`).toBe(true);
  });

  it('長い日本語の名前は刻み 1 のまま斜めにし、下の余白を広げる(上限つき・長すぎる名前は「…」)', () => {
    const long = ['東京都千代田区の観測点', '大阪府大阪市の観測点', '愛知県名古屋市の観測点', '福岡県福岡市の観測点', '北海道札幌市の観測点', '宮城県仙台市の観測点'];
    const s = sixBars(long);
    const { ctx } = fake2d();
    const short = layoutChart(ctx as never, sixBars(), homeRangeOf(s), 360, 300);
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 360, 300);
    expect(l.xTicks.step).toBe(1);
    expect(l.xTicks.values).toHaveLength(6);
    expect(l.xLabelAngle).toBeGreaterThanOrEqual(35);
    expect(l.xLabelAngle).toBeLessThanOrEqual(45);
    const bottom = (x: typeof l) => 300 - x.rect.y - x.rect.h;
    expect(bottom(l), '下の余白が広がらない').toBeGreaterThan(bottom(short) + 20);
    expect(bottom(l), '下の余白の上限(高さの 35%)を超えた').toBeLessThanOrEqual(Math.round(300 * 0.35) + 4);
    // 寝かせた字どうしの間(字の向きに直交する距離)が字の高さに届く
    const pitch = l.rect.w / 6;
    expect(pitch * Math.sin((l.xLabelAngle * Math.PI) / 180)).toBeGreaterThanOrEqual(13);
    // 名前は頭から読める(切ったなら「…」で終わる)
    l.xTicks.labels.forEach((t, i) => {
      if (t !== long[i]) {
        expect(t.endsWith('…')).toBe(true);
        expect(long[i]!.startsWith(t.slice(0, -1))).toBe(true);
      }
    });
  });

  it('斜めの字は回して描く(2D・PNG・書き出しの同じ 1 本)', () => {
    const s = sixBars(['東京都千代田区の観測点', '大阪府大阪市の観測点', '愛知県名古屋市', '福岡県福岡市', '北海道札幌市', '宮城県仙台市']);
    const f = fake2d();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => f.ctx as never);
    paintChart2d(document.createElement('canvas'), s, homeRangeOf(s), 360, 300, 1, PAPER_CHART_THEME);
    const rotated = f.texts.filter((t) => t.rotated).map((t) => t.text);
    expect(rotated.filter((t) => t.includes('福岡')).length).toBeGreaterThan(0);
    expect(new Set(rotated).size).toBe(6);
  });

  it('60 区分・360px は間引く(刻み 2 以上)── 残った字どうしは重ならない', () => {
    const labels = Array.from({ length: 60 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`);
    const s = sixBars(labels, [{ label: 'v', data: labels.map((_, i) => i) }]);
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 360, 300);
    expect(l.xTicks.step).toBeGreaterThan(1);
    expect(l.xTicks.values.length).toBeLessThan(60);
    expect(l.xTicks.values.length).toBeGreaterThan(1);
    const pitch = l.rect.w / 60;
    const gap = l.xTicks.step * pitch;
    if (l.xLabelAngle === 0) {
      for (let i = 1; i < l.xTicks.labels.length; i++) expect((measure(l.xTicks.labels[i - 1]!) + measure(l.xTicks.labels[i]!)) / 2 + 4).toBeLessThanOrEqual(gap);
    } else expect(gap * Math.sin((l.xLabelAngle * Math.PI) / 180)).toBeGreaterThanOrEqual(13);
    // 重ならない最小の刻み: 1 つ小さい刻みでは重なる
    const smaller = l.xTicks.step - 1;
    if (smaller >= 2) {
      const flatOk = (() => {
        const vs: number[] = [];
        for (let v = 0; v < 60; v += smaller) vs.push(v);
        return vs.every((v, i) => i === 0 || (measure(labels[vs[i - 1]!]!) + measure(labels[v]!)) / 2 + 4 <= smaller * pitch);
      })();
      expect(flatOk || smaller * pitch * Math.sin(Math.PI / 4) >= 14).toBe(false);
    }
  });

  it('区分が多すぎても字は 200 以下・刻みは整数(数千区分でも試す回数は抑えてある)', () => {
    const fit = fitCategoryAxis({ min: 0, max: 99_999, labels: [], pitch: 0.003, xOf: (v) => 40 + v * 0.003, measure, lineHeight: 13, maxDrop: 100 });
    expect(fit.ticks.values.length).toBeLessThanOrEqual(200);
    expect(fit.ticks.values.length).toBeGreaterThan(1);
    expect(Number.isInteger(fit.ticks.step)).toBe(true);
  });

  it('ヒートマップの列も同じ置き方(列の中心に字・全部の列名)', () => {
    const s = spec({ type: 'heatmap', xLabels: SIX, yLabels: ['a', 'b'], matrix: [[1, 2, 3, 4, 5, 6], [6, 5, 4, 3, 2, 1]] });
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 360, 300);
    expect(l.xTicks.labels).toEqual(SIX);
    expect(l.xTicks.values).toEqual([0.5, 1.5, 2.5, 3.5, 4.5, 5.5]);
  });

  it('数の軸(x が数)は今までどおり水平の見やすい刻み', () => {
    const s = spec({ type: 'line', datasets: [{ label: 'a', data: [{ x: 0, y: 1 }, { x: 1000, y: 2 }] }] });
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 600, 300);
    expect(l.xLabelAngle).toBe(0);
    expect(l.xTicks.values[0]).toBe(0);
    expect(l.xTicks.step).toBeGreaterThanOrEqual(100);
    expect(300 - l.rect.y - l.rect.h).toBe(24);
  });

  it('見積り(canvas 無し)は全角を広めに数える', () => {
    expect(estimateTextWidth('標準', 11)).toBe(22);
    expect(estimateTextWidth('GFS', 11)).toBeGreaterThan(18);
  });
});

describe('🔴 #2197 ② 斜めの字の左端も全文(左の余白を張り出しの分だけ広げる)', () => {
  // 実報告(2026-12-14): 12 区分・2 系列・カード約 640px で、左端の 1 件だけ「北海道札…」と切れていた
  const CITIES = ['北海道札幌市', '宮城県仙台市', '東京都新宿区', '神奈川県横浜市', '愛知県名古屋市', '大阪府大阪市', '兵庫県神戸市', '広島県広島市', '福岡県福岡市', '新潟県新潟市', '埼玉県さいたま市', '千葉県千葉市'];
  const twelve = () =>
    spec({
      type: 'bar',
      labels: CITIES,
      datasets: [
        { label: '売上', data: CITIES.map((_, i) => 100 + i * 7) },
        { label: '原価', data: CITIES.map((_, i) => 60 + i * 5) },
      ],
    });

  it('12 区分・640px: 刻み 1 の斜めで、左端を含む全部が全文(「…」が 0)', () => {
    const s = twelve();
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 640, 320);
    expect(l.xTicks.step).toBe(1);
    expect(l.xLabelAngle).toBeGreaterThan(0);
    expect(l.xTicks.labels).toEqual(CITIES);
  });

  it('左の余白は Y の字の分より広がるが、上限 160px を超えない', () => {
    const s = twelve();
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 640, 320);
    let yW = 0;
    for (const t of l.yTicks.labels) yW = Math.max(yW, measure(t));
    expect(l.rect.x).toBeGreaterThan(Math.round(Math.max(32, yW + 12)));
    expect(l.rect.x).toBeLessThanOrEqual(160);
  });

  it('上限 160px でも入らない長い名前は、従来どおり頭から読める形で「…」で切る', () => {
    const longFirst = ['北海道札幌市中央区北一条西二丁目の観測点', ...CITIES.slice(1)];
    const s = spec({ type: 'bar', labels: longFirst, datasets: [{ label: '売上', data: longFirst.map((_, i) => i + 1) }] });
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 640, 320);
    expect(l.rect.x).toBeLessThanOrEqual(160);
    const first = l.xTicks.labels[0]!;
    expect(first.endsWith('…')).toBe(true);
    expect(longFirst[0]!.startsWith(first.slice(0, -1))).toBe(true);
  });

  it('水平に入る短い名前では左の余白は変わらない(Y の字の幅だけで決まる)', () => {
    const s = sixBars();
    const { ctx } = fake2d();
    const l = layoutChart(ctx as never, s, homeRangeOf(s), 360, 300);
    expect(l.xLabelAngle).toBe(0);
    let yW = 0;
    for (const t of l.yTicks.labels) yW = Math.max(yW, measure(t));
    expect(l.rect.x).toBe(Math.round(Math.min(160, Math.max(32, yW + 12))));
  });

  it('fitCategoryAxis: 斜めのときだけ leftOverhang を返す(左に足りない幅。余りは負)', () => {
    const base = { labels: CITIES, measure, lineHeight: 13, maxDrop: 110 } as const;
    const tight = fitCategoryAxis({ ...base, min: 0, max: 11, pitch: 48, xOf: (v) => 10 + (v + 0.5) * 48 });
    expect(tight.angle).toBeGreaterThan(0);
    expect(tight.leftOverhang).toBeGreaterThan(0);
    const roomy = fitCategoryAxis({ ...base, min: 0, max: 11, pitch: 48, xOf: (v) => 400 + (v + 0.5) * 48 });
    expect(roomy.leftOverhang).toBeLessThanOrEqual(0);
    const flat = fitCategoryAxis({ ...base, labels: ['A', 'B'], min: 0, max: 1, pitch: 100, xOf: (v) => 40 + v * 100 });
    expect(flat.angle).toBe(0);
    expect(flat.leftOverhang).toBe(-Infinity);
  });
});

describe('🔴 系列の凡例', () => {
  it('並べる系列: 2 系列以上は全部 / 1 系列は名前に意味があるときだけ / ヒートマップは出さない', () => {
    expect(legendSeriesOf(sixBars(SIX, [{ label: '予報', data: [1] }, { label: '実績', data: [2] }]))).toEqual([0, 1]);
    expect(legendSeriesOf(sixBars(SIX, [{ data: [1, 2] }]))).toEqual([]); // 自動の名前(系列 1)
    expect(legendSeriesOf(sixBars(SIX, [{ label: '降水量', data: [1, 2] }]))).toEqual([0]);
    expect(legendSeriesOf(spec({ type: 'bar', title: '降水量', labels: SIX, datasets: [{ label: '降水量', data: [1] }] }))).toEqual([]);
    expect(legendSeriesOf(spec({ type: 'heatmap', xLabels: ['a'], yLabels: ['b'], matrix: [[1]] }))).toEqual([]);
  });

  it('多い系列・長い名前でも横にはみ出さず、行の上限を超える分は「ほか N 系列」', () => {
    const datasets = Array.from({ length: 12 }, (_, i) => ({ label: `とても長い系列の名前その${String(i + 1)}(観測値・補正済み)`, data: [i] }));
    const s = spec({ type: 'line', labels: ['a'], datasets });
    const lg = layoutChartLegend(s, 360, measure)!;
    expect(lg.items.length).toBeGreaterThan(0);
    for (const it of lg.items) {
      expect(it.x).toBeGreaterThanOrEqual(0);
      expect(it.x + 14 + measure(it.text)).toBeLessThanOrEqual(360);
    }
    const rows = new Set(lg.items.map((it) => it.y));
    expect(rows.size).toBeLessThanOrEqual(LEGEND_MAX_ROWS);
    expect(lg.more).toBe(12 - lg.items.length);
    expect(lg.more).toBeGreaterThan(0);
    expect(lg.moreAt!.text).toBe(`ほか ${String(lg.more)} 系列`);
    expect(lg.moreAt!.x + measure(lg.moreAt!.text)).toBeLessThanOrEqual(360);
    expect(lg.height).toBeLessThanOrEqual(4 + LEGEND_MAX_ROWS * LEGEND_ROW + 2);
  });

  it('2 系列: 描画域の上に凡例の行ぶん空け、2D(PNG・書き出しの焼き込み)に色の見本と名前を描く', () => {
    const two = sixBars(SIX, [{ label: '予報', data: [1, 2, 3, 4, 5, 6] }, { label: '実績', data: [2, 3, 4, 5, 6, 7] }]);
    const one = sixBars(SIX, [{ data: [1, 2, 3, 4, 5, 6] }]);
    const { ctx } = fake2d();
    const lTwo = layoutChart(ctx as never, two, homeRangeOf(two), 360, 300);
    const lOne = layoutChart(ctx as never, one, homeRangeOf(one), 360, 300);
    expect(lTwo.legend).not.toBeNull();
    expect(lOne.legend).toBeNull();
    expect(lTwo.rect.y).toBeGreaterThan(lOne.rect.y + 10);
    const f = fake2d();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => f.ctx as never);
    paintChart2d(document.createElement('canvas'), two, homeRangeOf(two), 360, 300, 2, PAPER_CHART_THEME);
    // 凡例はデータの上に 1 回だけ
    expect(f.texts.filter((t) => t.text === '予報')).toHaveLength(1);
    expect(f.texts.filter((t) => t.text === '実績')).toHaveLength(1);
  });
});

// ───────────────────────────── 操作バー

function fakeFactory(): GpuSurface {
  return { state: 'idle', invalidate() {}, setPinned() {}, dispose() {} } as GpuSurface;
}

function rectAt(el: Element, x: number, y: number, w: number, h: number): void {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y, toJSON: () => ({}) }) as DOMRect;
}

/** 小さな配置: 子を左から詰め、幅 `W` を超えたら次の段。題名は 4 字ぶん(56px)まで縮む。 */
function layoutBar(bar: HTMLElement, W: number): void {
  rectAt(bar, 0, 0, W, 36);
  const place = (): Map<Element, [number, number, number]> => {
    const m = new Map<Element, [number, number, number]>();
    let x = 0;
    let y = 0;
    for (const c of bar.children) {
      if (c.hasAttribute(OVERFLOW_ATTR)) continue;
      const w = c.classList.contains('pkc-gpu-chart-title') ? 56 : 32;
      if (x + w > W && x > 0) {
        x = 0;
        y += 40;
      }
      m.set(c, [x, y, w]);
      x += w + 4;
    }
    return m;
  };
  const watch = (): void => {
    for (const c of bar.children) {
      (c as HTMLElement).getBoundingClientRect = () => {
        const p = place().get(c);
        const [x, y, w] = p ?? [0, 0, 0];
        return { left: x, top: y, right: x + w, bottom: y + (p ? 32 : 0), width: w, height: p ? 32 : 0, x, y, toJSON: () => ({}) } as DOMRect;
      };
    }
  };
  watch();
  // 「⋯」が後から入っても配置に乗せる
  new MutationObserver(watch).observe(bar, { childList: true });
}

describe('🔴 1 段の操作バー(#2177 標準)', () => {
  let root: HTMLElement;
  beforeEach(() => {
    document.body.textContent = '';
    setGpuChartTestHooks({ createSurface: fakeFactory });
    root = document.createElement('div');
    root.setAttribute('data-pkc-slot', 'root');
    document.body.append(root);
  });
  afterEach(() => {
    setGpuChartTestHooks(null);
    vi.restoreAllMocks();
  });

  it('標準のバーの印・ボタンは全部アイコンだけで名前(aria-label + 器の中の字)と説明(名前: 起きること)を持つ', () => {
    const v = mountGpuChart(root, sixBars());
    const bar = v.element.querySelector<HTMLElement>('[data-pkc-field="gpu-chart-bar"]')!;
    expect(bar.hasAttribute(BAR_STD_ATTR)).toBe(true);
    const btns = [...bar.querySelectorAll<HTMLButtonElement>('button[data-pkc-gpu-chart-op]')];
    expect(btns.map((b) => b.getAttribute('data-pkc-gpu-chart-op'))).toEqual(['zoom-out', 'zoom-in', 'reset', 'save']);
    expect(btns.map((b) => b.getAttribute('aria-label'))).toEqual(['縮小', '拡大', '全体表示', 'PNG で保存']);
    for (const b of btns) {
      expect(b.hasAttribute('data-pkc-icon-only')).toBe(true);
      expect(b.querySelector('[data-pkc-icon]')).not.toBeNull();
      expect(b.textContent).toBe(b.getAttribute('aria-label'));
      expect(b.title.startsWith(`${b.getAttribute('aria-label')!}: `)).toBe(true);
    }
    // 題名は省略記号で縮む(説明に全文)
    expect(bar.querySelector('.pkc-gpu-chart-title')).not.toBeNull();
    v.dispose();
  });

  it('狭い幅では後ろから「⋯」へ引っ込め、「⋯」の項目を押すと元のボタンが動く(1 段に戻る)', () => {
    bindActions(root, new Dispatcher(), {});
    const v = mountGpuChart(root, spec({ type: 'bar', title: 'モデル別の降水量', labels: SIX, datasets: [{ label: 'a', data: [1, 2, 3, 4, 5, 6] }] }));
    const bar = v.element.querySelector<HTMLElement>('[data-pkc-field="gpu-chart-bar"]')!;
    layoutBar(bar, 150); // 題名 56 + ボタン 4 つ(36 ずつ)は入らない
    refitBar(bar);
    const tucked = [...bar.querySelectorAll<HTMLElement>(`[${OVERFLOW_ATTR}]`)];
    expect(tucked.length, '何も引っ込まない').toBeGreaterThan(0);
    expect(tucked.at(-1)!.getAttribute('data-pkc-gpu-chart-op'), '後ろから引っ込めていない').toBe('save');
    expect(rowCount([...bar.children].filter((c) => !c.hasAttribute(OVERFLOW_ATTR)) as HTMLElement[])).toBe(1);
    const more = bar.querySelector<HTMLButtonElement>('[data-pkc-field="bar-more"]')!;
    expect(more).not.toBeNull();
    // 「⋯」→「PNG で保存」の項目 → 元のボタンの click
    const saveBtn = bar.querySelector<HTMLButtonElement>('[data-pkc-gpu-chart-op="save"]')!;
    let clicked = 0;
    saveBtn.addEventListener('click', () => (clicked += 1));
    more.click();
    const items = [...root.querySelectorAll<HTMLElement>('[data-pkc-region="context-menu"] [data-pkc-action="click-bar-item"]')];
    const item = items.find((i) => (i.textContent ?? '').includes('PNG で保存'));
    expect(item, '「⋯」に PNG で保存が無い').toBeDefined();
    item!.click();
    expect(clicked).toBe(1);
    // 広い幅では何も引っ込めない
    layoutBar(bar, 800);
    refitBar(bar);
    expect(bar.querySelectorAll(`[${OVERFLOW_ATTR}]`)).toHaveLength(0);
    v.dispose();
  });
});
