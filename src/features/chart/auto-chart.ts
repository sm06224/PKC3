/**
 * 🔴 **表(列と行)→ グラフの仕様**(v4.2 PR-4、#2115 提案 3・4)── ` ```chart ` の `"source": "view:名前"` /
 * `"dataset:名前"` が評価した結果(`DataflowEvalResult` と同じ形)から、確定した `GpuChartSpec` を組む純関数。
 *
 * ## 形の決め方(`type` を省いたとき。決定論的で、表を見れば予想できる規則)
 *
 * 1. 数値の列が 1 つも無ければ描かない(正直に断る)
 * 2. `xColumn` を書いていなければ、**左から最初の「数値でない列」**を横軸にする
 *    - それが日付・時刻の列 → 折れ線(`line`)
 *    - それが区分の列 → 行が {@link AUTO_CHART_BAR_MAX_ROWS} 行まで棒(`bar`)、超えたら折れ線(棒が潰れない)
 * 3. 数値でない列が無いとき
 *    - 数値の列が 2 つ以上 → 最初の数値の列が横軸。昇順(重複なし)なら折れ線、そうでなければ散布図(`scatter`)
 *    - 数値の列が 1 つ → 横軸は行の番号(1, 2, …)。{@link AUTO_CHART_BAR_MAX_ROWS} 行まで棒、超えたら折れ線
 * 4. 縦軸は横軸(と `seriesColumn`)以外の全部の数値の列(系列の上限まで)
 * 5. `type` / `xColumn` / `yColumns` / `seriesColumn` を書けば、それを厳密に優先する(無い列は候補付きで断る)
 *
 * 推定で決めた物があれば、`notes` に「自動表示(…)」の 1 行を添える(どう書けば固定できるかも言う)。
 *
 * ⚠ features 層の pure module ── DOM / adapter を持たない。
 */
import { MAX_LABEL_CHARS } from '@features/markdown/chart-fence';
import {
  barSlotOf,
  GPU_CHART_MAX_DATASETS,
  GPU_CHART_MAX_HEATMAP_CELLS,
  GPU_CHART_MAX_POINTS,
  sortSeriesByX,
  toNum,
  type GpuChartColumnPick,
  type GpuChartHeatmap,
  type GpuChartParseResult,
  type GpuChartSeries,
  type GpuChartSpec,
  type GpuChartType,
} from './gpu-chart-spec';

/** 評価した表(`DataflowEvalResult` と同じ形 ── features 層から adapter の型を引かないための写し)。 */
export interface AutoChartTable {
  readonly columns: readonly string[];
  readonly rows: ReadonlyArray<ReadonlyArray<string | number | null>>;
  readonly columnTypes: ReadonlyArray<'REAL' | 'INTEGER' | 'TEXT' | null>;
  readonly truncated: boolean;
}

/** 手で書いた指定(書いた物だけ)。 */
export interface AutoChartOverrides extends GpuChartColumnPick {
  readonly type?: GpuChartType;
}

/** 列の役割。 */
export type AutoColumnKind = 'number' | 'date' | 'category';

/** 棒にする行の上限(超えたら折れ線 ── 棒が細く潰れるのを防ぐ)。 */
export const AUTO_CHART_BAR_MAX_ROWS = 20;
/** 日付・時刻とみなす割合(空でないセルのうち)。 */
export const AUTO_CHART_DATE_RATIO = 0.8;

const KIND_NAME: Readonly<Record<GpuChartType, string>> = {
  line: '折れ線グラフ',
  bar: '棒グラフ',
  scatter: '散布図',
  heatmap: 'ヒートマップ',
};

/** ISO 形式の日付・日時(`YYYY-MM-DD` / `YYYY/MM/DD` / `YYYY-MM` / `YYYY-MM-DD HH:mm(:ss)` / `YYYY-MM-DDTHH:mm…`)。 */
const DATE_RE = /^\d{4}(?:-\d{1,2}(?:-\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?|\/\d{1,2}\/\d{1,2}(?: \d{1,2}:\d{2}(?::\d{2})?)?)$/;

/** 日付・時刻の字か。 */
export function isDateText(s: string): boolean {
  return DATE_RE.test(s.trim());
}

const clamp = (v: unknown): string => [...(typeof v === 'string' ? v : String(v ?? ''))].slice(0, MAX_LABEL_CHARS).join('');

/** セルを数へ(空・空白だけ・数でない字は `NaN`)。 */
function cellNum(v: string | number | null | undefined): number {
  if (typeof v === 'string' && v.trim() === '') return NaN;
  return toNum(typeof v === 'string' ? v.trim() : v);
}

const isBlank = (v: string | number | null | undefined): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * 🔑 **列の役割を決める**(1 か所)。
 * - 数値: SQLite の型が `INTEGER` / `REAL`、または空でないセルが全部有限の数として読める(空でないセルが 1 つ以上)
 * - 日付・時刻: 空でないセルの {@link AUTO_CHART_DATE_RATIO} 以上が ISO の日付・日時
 * - 区分: それ以外
 */
export function classifyColumns(table: AutoChartTable): AutoColumnKind[] {
  return table.columns.map((_, c) => {
    const t = table.columnTypes[c];
    if (t === 'INTEGER' || t === 'REAL') return 'number';
    let filled = 0;
    let nums = 0;
    let dates = 0;
    for (const row of table.rows) {
      const v = row[c];
      if (isBlank(v)) continue;
      filled++;
      if (!Number.isNaN(cellNum(v))) nums++;
      if (typeof v === 'string' && isDateText(v)) dates++;
    }
    if (filled === 0) return 'category';
    if (nums === filled) return 'number';
    if (dates / filled >= AUTO_CHART_DATE_RATIO) return 'date';
    return 'category';
  });
}

/** 列の名前か番号を引く。無ければ候補付きの理由の文。 */
function resolveColumn(table: AutoChartTable, ref: string | number): number | string {
  const list = table.columns.join('、');
  if (typeof ref === 'number') {
    return ref >= 0 && ref < table.columns.length ? ref : `列 ${String(ref)} がありません(0 から数えます。利用可能な列: ${list})`;
  }
  const exact = table.columns.indexOf(ref);
  if (exact >= 0) return exact;
  // ASCII の大小は畳む(SQLite の列の名前と同じ)
  const fold = (s: string): string => s.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
  const folded = table.columns.findIndex((c) => fold(c) === fold(ref));
  if (folded >= 0) return folded;
  return `列「${ref}」が見つかりません(利用可能な列: ${list})`;
}

/** 区切り(横軸)の字の一覧。 */
const labelOf = (v: string | number | null | undefined): string => clamp(isBlank(v) ? '' : String(v).trim());

/** 狭義の昇順か(重複なし)。 */
function strictlyIncreasing(xs: readonly number[]): boolean {
  for (let i = 1; i < xs.length; i++) if (!(xs[i]! > xs[i - 1]!)) return false;
  return true;
}

export interface AutoChartBase {
  readonly title?: string;
  readonly height: number;
  readonly width?: GpuChartSpec['width'];
  readonly notes?: readonly string[];
  /** 確定した仕様にそのまま運ぶ(`source` 等)。 */
  readonly source?: GpuChartSpec['source'];
}

/**
 * 🔴 **表 → 確定したグラフの仕様**。読めなければ具体的な理由(`グラフを描けません: …`)。
 * @param sourceLabel 理由の文に出す名前(例: `ビュー「地域別」`)
 */
export function autoChartFromTable(
  table: AutoChartTable,
  overrides: AutoChartOverrides,
  base: AutoChartBase,
  sourceLabel = 'データ',
): GpuChartParseResult {
  const fail = (error: string): GpuChartParseResult => ({ ok: false, error: `グラフを描けません: ${error}` });
  const width = table.columns.length;
  if (width === 0) return fail(`${sourceLabel}に列がありません`);
  if (table.rows.length === 0) return fail(`${sourceLabel}に行がありません(列: ${table.columns.join('、')})`);
  const kinds = classifyColumns(table);
  const notes: string[] = [...(base.notes ?? [])];

  // 手で書いた列を引く
  const want = (ref: string | number | undefined): number | string | undefined => (ref === undefined ? undefined : resolveColumn(table, ref));
  const xr = want(overrides.xColumn);
  if (typeof xr === 'string') return fail(`横軸の${xr}`);
  const sr = want(overrides.seriesColumn);
  if (typeof sr === 'string') return fail(`系列の${sr}`);
  let yManual: number[] | undefined;
  if (overrides.yColumns !== undefined && overrides.yColumns.length > 0) {
    yManual = [];
    for (const ref of overrides.yColumns) {
      const r = resolveColumn(table, ref);
      if (typeof r === 'string') return fail(`縦軸の${r}`);
      yManual.push(r);
    }
  }

  const numeric = kinds.map((k, i) => (k === 'number' ? i : -1)).filter((i) => i >= 0);
  if (numeric.length === 0 && yManual === undefined) {
    return fail(`数値として描ける列がありません(列: ${table.columns.join('、')})`);
  }

  const name = (c: number): string => clamp(table.columns[c] ?? `列 ${String(c)}`) || `列 ${String(c)}`;
  const rows = table.rows;
  const nRows = rows.length;

  if (overrides.type === 'heatmap') {
    return heatmapFromTable(table, kinds, xr, sr, yManual, base, notes, fail, sourceLabel);
  }

  // ── 横軸を決める
  const autoX = xr === undefined;
  /** -1 = 行の番号。 */
  let xCol: number;
  if (!autoX) xCol = xr;
  else {
    const firstText = kinds.findIndex((k, i) => k !== 'number' && i !== sr);
    if (firstText >= 0) xCol = firstText;
    else {
      // 数値の列だけ: 2 つ以上なら最初の数値の列(縦軸に書いた列は除く)、1 つなら行の番号
      const nums = numeric.filter((i) => i !== sr);
      const free = yManual === undefined ? nums : nums.filter((i) => !yManual.includes(i));
      xCol = nums.length >= 2 && free.length > 0 ? free[0]! : -1;
    }
  }
  const xKind: AutoColumnKind | 'row' = xCol < 0 ? 'row' : kinds[xCol]!;

  // ── 縦軸を決める
  const autoY = yManual === undefined;
  let yCols = autoY ? numeric.filter((i) => i !== xCol && i !== sr) : yManual!;
  if (yCols.length === 0) return fail(`${sourceLabel}に縦軸にする数値の列がありません(列: ${table.columns.join('、')})`);
  if (sr !== undefined) yCols = yCols.slice(0, 1);
  if (yCols.length > GPU_CHART_MAX_DATASETS) {
    notes.push(`系列は ${String(GPU_CHART_MAX_DATASETS)} 本までです(${String(yCols.length - GPU_CHART_MAX_DATASETS)} 列は描いていません)`);
    yCols = yCols.slice(0, GPU_CHART_MAX_DATASETS);
  }

  // ── 横軸の値(数の列なら数、そうでなければ区分の番号 + 見出し)
  const xNumeric = xKind === 'number';
  const labels: string[] = [];
  const xsAll: number[] = [];
  /** 行 → 横軸の値(数でない数値の横軸の行は外す = NaN)。 */
  for (let i = 0; i < nRows; i++) {
    if (xCol < 0) xsAll.push(i + 1);
    else if (xNumeric) xsAll.push(cellNum(rows[i]![xCol]));
    else {
      xsAll.push(i);
      if (labels.length < GPU_CHART_MAX_POINTS) labels.push(labelOf(rows[i]![xCol]));
    }
  }

  // ── 形を決める
  const autoType = overrides.type === undefined;
  let type: GpuChartType;
  if (!autoType) type = overrides.type!;
  else if (xKind === 'date') type = 'line';
  else if (xKind === 'category' || xKind === 'row') type = nRows <= AUTO_CHART_BAR_MAX_ROWS ? 'bar' : 'line';
  else type = strictlyIncreasing(xsAll.filter((x) => !Number.isNaN(x))) ? 'line' : 'scatter';

  // ── 系列を作る
  const bucket = new Map<string, { xs: number[]; ys: number[] }>();
  const order: string[] = [];
  let cut = false;
  let droppedGroups = 0;
  if (sr === undefined) {
    for (const c of yCols) {
      order.push(String(c));
      bucket.set(String(c), { xs: [], ys: [] });
    }
  }
  for (let i = 0; i < nRows; i++) {
    const x = xsAll[i]!;
    if (Number.isNaN(x)) continue;
    const row = rows[i]!;
    if (sr !== undefined) {
      const g = labelOf(row[sr]);
      let b = bucket.get(g);
      if (b === undefined) {
        if (order.length >= GPU_CHART_MAX_DATASETS) {
          droppedGroups++;
          continue;
        }
        b = { xs: [], ys: [] };
        bucket.set(g, b);
        order.push(g);
      }
      const y = cellNum(row[yCols[0]!]);
      if (Number.isNaN(y) && type === 'scatter') continue;
      if (b.xs.length >= GPU_CHART_MAX_POINTS) {
        cut = true;
        continue;
      }
      b.xs.push(x);
      b.ys.push(y);
    } else {
      for (const c of yCols) {
        const y = cellNum(row[c]);
        if (Number.isNaN(y) && type === 'scatter') continue;
        const b = bucket.get(String(c))!;
        if (b.xs.length >= GPU_CHART_MAX_POINTS) {
          cut = true;
          continue;
        }
        b.xs.push(x);
        b.ys.push(y);
      }
    }
  }
  const series: GpuChartSeries[] = [];
  const unreadable: string[] = [];
  for (const key of order) {
    const b = bucket.get(key)!;
    const label = sr === undefined ? name(Number(key)) : key || '(空)';
    if (!b.ys.some((y) => !Number.isNaN(y))) {
      unreadable.push(label);
      continue;
    }
    const raw = { xs: Float64Array.from(b.xs), ys: Float64Array.from(b.ys) };
    const sorted = type === 'scatter' ? raw : sortSeriesByX(raw.xs, raw.ys);
    series.push({ label, xs: sorted.xs, ys: sorted.ys });
  }
  if (series.length === 0) {
    return fail(`${sourceLabel}の縦軸の列(${yCols.map(name).join('、')})に数値がありません`);
  }

  // ── 注記(推定したこと・切ったこと)
  if (autoType || autoX || autoY) {
    const xText = xCol < 0 ? '行の番号' : name(xCol);
    const yText = sr === undefined ? series.map((s) => s.label).join('・') : `${name(yCols[0]!)}(${name(sr)}ごと)`;
    notes.unshift(`自動表示(${KIND_NAME[type]}: 横軸=${xText}, 縦軸=${yText})。type / xColumn / yColumns で指定できます`);
  }
  if (unreadable.length > 0) notes.push(`${unreadable.join('・')} は数が読めないため描いていません`);
  if (droppedGroups > 0) notes.push(`系列は ${String(GPU_CHART_MAX_DATASETS)} 本までです(残りの ${String(droppedGroups)} 行は描いていません)`);
  if (cut) notes.push(`点は 1 系列 ${GPU_CHART_MAX_POINTS.toLocaleString('en-US')} までです(超えた分は描いていません)`);
  if (table.truncated) notes.push(`${sourceLabel}は先頭の ${nRows.toLocaleString('en-US')} 行だけを描いています(残りの行は省きました)`);

  const useLabels = !xNumeric && xCol >= 0;
  const spec: GpuChartSpec = {
    type,
    ...(base.title === undefined ? {} : { title: base.title }),
    height: base.height,
    ...(base.width === undefined ? {} : { width: base.width }),
    labels: useLabels ? labels : [],
    xIsIndex: type === 'bar' ? !xNumeric : useLabels,
    series,
    heatmap: null,
    source: base.source ?? null,
    barSlot: barSlotOf(series),
    notes,
  };
  return { ok: true, spec };
}

/**
 * ヒートマップ(`type: "heatmap"` を書いたときだけ)。
 * - 縦持ち: 横の区分の列(`xColumn` か最初の数値でない列)× 縦の区分の列(`seriesColumn` か 2 つ目の数値でない列)× 値の列(`yColumns[0]` か最初の数値の列)
 * - 行列: 数値でない列が 1 つまでなら、1 行 = 1 段、数値の列 = 横の区分
 */
function heatmapFromTable(
  table: AutoChartTable,
  kinds: readonly AutoColumnKind[],
  xr: number | undefined,
  sr: number | undefined,
  yManual: readonly number[] | undefined,
  base: AutoChartBase,
  notes: string[],
  fail: (e: string) => GpuChartParseResult,
  sourceLabel: string,
): GpuChartParseResult {
  const texts = kinds.map((k, i) => (k !== 'number' ? i : -1)).filter((i) => i >= 0);
  const nums = kinds.map((k, i) => (k === 'number' ? i : -1)).filter((i) => i >= 0);
  const rows = table.rows;
  let hm: GpuChartHeatmap;
  const xCol = xr ?? texts[0];
  const rCol = sr ?? texts.find((i) => i !== xCol);
  if (xCol !== undefined && rCol !== undefined) {
    const vCol = yManual?.[0] ?? nums.find((i) => i !== xCol && i !== rCol);
    if (vCol === undefined) return fail(`${sourceLabel}にヒートマップの値にする数値の列がありません`);
    const xLabels: string[] = [];
    const yLabels: string[] = [];
    const xi = new Map<string, number>();
    const yi = new Map<string, number>();
    const cells: Array<[number, number, number]> = [];
    for (const row of rows) {
      const xl = labelOf(row[xCol]);
      const yl = labelOf(row[rCol]);
      if (!xi.has(xl)) {
        xi.set(xl, xLabels.length);
        xLabels.push(xl);
      }
      if (!yi.has(yl)) {
        yi.set(yl, yLabels.length);
        yLabels.push(yl);
      }
      cells.push([xi.get(xl)!, yi.get(yl)!, cellNum(row[vCol])]);
    }
    const cols = xLabels.length;
    const nr = yLabels.length;
    if (cols * nr > GPU_CHART_MAX_HEATMAP_CELLS) {
      return fail(`ヒートマップのセルは ${GPU_CHART_MAX_HEATMAP_CELLS.toLocaleString('en-US')} 個までです(${String(cols)} × ${String(nr)})`);
    }
    const values = new Float64Array(cols * nr).fill(NaN);
    for (const [c, r, v] of cells) values[r * cols + c] = v;
    hm = { cols, rows: nr, values, xLabels, yLabels, ...rangeOf(values) };
  } else {
    // 行列: 1 行 = 1 段
    const valueCols = yManual ?? nums.filter((i) => i !== xCol);
    if (valueCols.length === 0) return fail(`${sourceLabel}にヒートマップの値にする数値の列がありません`);
    const cols = valueCols.length;
    let nr = rows.length;
    if (nr * cols > GPU_CHART_MAX_HEATMAP_CELLS) {
      nr = Math.max(1, Math.floor(GPU_CHART_MAX_HEATMAP_CELLS / cols));
      notes.push(`セルは ${GPU_CHART_MAX_HEATMAP_CELLS.toLocaleString('en-US')} 個までです(超えた行は描いていません)`);
    }
    const values = new Float64Array(nr * cols).fill(NaN);
    for (let r = 0; r < nr; r++) for (let c = 0; c < cols; c++) values[r * cols + c] = cellNum(rows[r]![valueCols[c]!]);
    hm = {
      cols,
      rows: nr,
      values,
      xLabels: valueCols.map((c) => clamp(table.columns[c] ?? '')),
      yLabels: xCol === undefined ? [] : rows.slice(0, nr).map((row) => labelOf(row[xCol])),
      ...rangeOf(values),
    };
  }
  if (hm.values.every((v) => Number.isNaN(v))) return fail(`${sourceLabel}にヒートマップの数値がありません`);
  if (table.truncated) notes.push(`${sourceLabel}は先頭の ${rows.length.toLocaleString('en-US')} 行だけを描いています(残りの行は省きました)`);
  return {
    ok: true,
    spec: {
      type: 'heatmap',
      ...(base.title === undefined ? {} : { title: base.title }),
      height: base.height,
      ...(base.width === undefined ? {} : { width: base.width }),
      labels: [],
      xIsIndex: false,
      series: [],
      heatmap: hm,
      source: base.source ?? null,
      barSlot: 1,
      notes,
    },
  };
}

function rangeOf(values: Float64Array): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (Number.isNaN(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return Number.isFinite(min) ? { min, max } : { min: 0, max: 0 };
}

/** ` ```chart ` の仕様から、表を描く手の指定を写す(書いた物だけ)。 */
export function autoChartOverridesOf(spec: GpuChartSpec): AutoChartOverrides {
  const src = spec.source;
  if (src === null || src.kind !== 'dataflow') return {};
  return {
    ...(src.autoType ? {} : { type: spec.type }),
    ...(src.xColumn === undefined ? {} : { xColumn: src.xColumn }),
    ...(src.yColumns === undefined ? {} : { yColumns: src.yColumns }),
    ...(src.seriesColumn === undefined ? {} : { seriesColumn: src.seriesColumn }),
  };
}
