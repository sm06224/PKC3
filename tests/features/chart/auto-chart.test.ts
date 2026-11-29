/**
 * 🔴 表 → グラフの形推定(v4.2 PR-4、#2115 提案 3・4)── `autoChartFromTable` の規則と注記。
 */
import { describe, expect, it } from 'vitest';
import {
  AUTO_CHART_BAR_MAX_ROWS,
  autoChartFromTable,
  autoChartOverridesOf,
  classifyColumns,
  isDateText,
  type AutoChartOverrides,
  type AutoChartTable,
} from '../../../src/features/chart/auto-chart';
import { GPU_CHART_MAX_DATASETS, parseGpuChartSpec, type GpuChartSpec } from '../../../src/features/chart/gpu-chart-spec';

type Cell = string | number | null;
const t = (columns: string[], rows: Cell[][], truncated = false): AutoChartTable => ({
  columns,
  rows,
  columnTypes: columns.map((_, c) => {
    const v = rows.find((r) => r[c] !== null)?.[c];
    return v === undefined || v === null ? null : typeof v === 'number' ? (Number.isInteger(v) ? 'INTEGER' : 'REAL') : 'TEXT';
  }),
  truncated,
});
const base = { height: 320 };
function ok(table: AutoChartTable, o: AutoChartOverrides = {}): GpuChartSpec {
  const r = autoChartFromTable(table, o, base, 'ビュー「v」');
  if (!r.ok) throw new Error(r.error);
  return r.spec;
}
function err(table: AutoChartTable, o: AutoChartOverrides = {}): string {
  const r = autoChartFromTable(table, o, base, 'ビュー「v」');
  if (r.ok) throw new Error('描けてしまった');
  return r.error;
}
const autoNote = (s: GpuChartSpec): string | undefined => s.notes.find((n) => n.startsWith('自動表示'));
const rowsOf = (n: number, f: (i: number) => Cell[]): Cell[][] => Array.from({ length: n }, (_, i) => f(i));

describe('列の役割', () => {
  it('日付・時刻の字を見分ける', () => {
    for (const s of ['2026-11-29', '2026/11/29', '2026-11', '2026-11-29 09:30', '2026-11-29 09:30:15', '2026-11-29T09:30:00Z'])
      expect(isDateText(s), s).toBe(true);
    for (const s of ['11/29', '2026', '令和8年', 'abc', '2026-11-29x']) expect(isDateText(s), s).toBe(false);
  });
  it('数値 / 日付 / 区分(SQLite の型が TEXT でも全部数なら数値。80% 以上が日付なら日付)', () => {
    const tb: AutoChartTable = {
      columns: ['d', 'n', 's', 'c', 'mix'],
      rows: [
        ['2026-01-01', 1, '10', 'a', '2026-01-01'],
        ['2026-01-02', 2, ' 20 ', 'b', '2026-01-02'],
        ['2026-01-03', null, '', 'c', 'x'],
      ],
      columnTypes: ['TEXT', 'INTEGER', 'TEXT', 'TEXT', 'TEXT'],
      truncated: false,
    };
    expect(classifyColumns(tb)).toEqual(['date', 'number', 'number', 'category', 'category']);
  });
});

describe('形推定(type 省略)', () => {
  it('日付 + 数値 → 折れ線(横軸 = 日付、縦軸 = 全数値列)', () => {
    const s = ok(t(['日付', '売上', '件数'], [['2026-01-01', 10, 1], ['2026-01-02', 20, 2], ['2026-01-03', 15, 3]]));
    expect(s.type).toBe('line');
    expect(s.labels).toEqual(['2026-01-01', '2026-01-02', '2026-01-03']);
    expect(s.series.map((x) => x.label)).toEqual(['売上', '件数']);
    expect([...s.series[0]!.ys]).toEqual([10, 20, 15]);
    expect(autoNote(s)).toBe('自動表示(折れ線グラフ: 横軸=日付, 縦軸=売上・件数)。type / xColumn / yColumns で指定できます');
  });
  it(`区分 + 数値: ${AUTO_CHART_BAR_MAX_ROWS} 行まで棒、超えたら折れ線`, () => {
    const few = ok(t(['地域', '合計'], [['東', 3], ['西', 5]]));
    expect(few.type).toBe('bar');
    expect(few.xIsIndex).toBe(true);
    expect(few.labels).toEqual(['東', '西']);
    expect(autoNote(few)).toBe('自動表示(棒グラフ: 横軸=地域, 縦軸=合計)。type / xColumn / yColumns で指定できます');
    const at = ok(t(['k', 'v'], rowsOf(AUTO_CHART_BAR_MAX_ROWS, (i) => [`k${i}`, i])));
    expect(at.type).toBe('bar');
    const many = ok(t(['k', 'v'], rowsOf(AUTO_CHART_BAR_MAX_ROWS + 1, (i) => [`k${i}`, i])));
    expect(many.type).toBe('line');
    expect(many.labels).toHaveLength(AUTO_CHART_BAR_MAX_ROWS + 1);
  });
  it('左から最初の数値でない列が横軸(日付が後ろにあっても先頭の区分を採る)', () => {
    const s = ok(t(['地域', '日付', '売上'], [['東', '2026-01-01', 1], ['西', '2026-01-02', 2]]));
    expect(s.type).toBe('bar');
    expect(s.labels).toEqual(['東', '西']);
  });
  it('数値 × 数値: 昇順なら折れ線、そうでなければ散布図', () => {
    const inc = ok(t(['x', 'y'], [[1, 5], [2, 6], [4, 1]]));
    expect(inc.type).toBe('line');
    expect([...inc.series[0]!.xs]).toEqual([1, 2, 4]);
    expect(inc.xIsIndex).toBe(false);
    expect(autoNote(inc)).toContain('折れ線グラフ: 横軸=x, 縦軸=y');
    const dup = ok(t(['x', 'y'], [[1, 5], [1, 6], [2, 1]]));
    expect(dup.type).toBe('scatter');
    const non = ok(t(['身長', '体重', '年齢'], [[170, 60, 30], [160, 55, 20], [180, 70, 40]]));
    expect(non.type).toBe('scatter');
    expect(non.series.map((x) => x.label)).toEqual(['体重', '年齢']);
    expect([...non.series[0]!.xs]).toEqual([170, 160, 180]);
  });
  it('数値 1 列だけ: 横軸は行の番号。20 行まで棒、超えたら折れ線', () => {
    const s = ok(t(['値'], [[3], [1], [2]]));
    expect(s.type).toBe('bar');
    expect([...s.series[0]!.xs]).toEqual([1, 2, 3]);
    expect(autoNote(s)).toContain('横軸=行の番号');
    expect(ok(t(['値'], rowsOf(21, (i) => [i]))).type).toBe('line');
  });
  it('数値の列が無ければ正直に断る(列の一覧つき)', () => {
    expect(err(t(['名前', 'メモ'], [['a', 'x']]))).toBe('グラフを描けません: 数値として描ける列がありません(列: 名前、メモ)');
    expect(err(t(['a'], []))).toContain('行がありません');
  });
  it(`系列は ${GPU_CHART_MAX_DATASETS} 本まで(注記)`, () => {
    const cols = ['k', ...Array.from({ length: GPU_CHART_MAX_DATASETS + 2 }, (_, i) => `v${i}`)];
    const s = ok(t(cols, [['a', ...cols.slice(1).map((_, i) => i)]]));
    expect(s.series).toHaveLength(GPU_CHART_MAX_DATASETS);
    expect(s.notes.some((n) => n.includes('2 列は描いていません'))).toBe(true);
  });
  it('結果が切られていた(truncated)ら注記する', () => {
    const s = ok(t(['k', 'v'], [['a', 1]], true));
    expect(s.notes).toContain('ビュー「v」は先頭の 1 行だけを描いています(残りの行は省きました)');
  });
  it('欠測は NaN(0 で埋めない)', () => {
    const s = ok(t(['日', 'v'], [['2026-01-01', 1], ['2026-01-02', null], ['2026-01-03', 3]]));
    expect(Number.isNaN(s.series[0]!.ys[1]!)).toBe(true);
  });
});

describe('手で書いた指定を優先する', () => {
  const tb = t(['地域', '月', '売上', '件数'], [['東', '2026-01', 10, 1], ['西', '2026-01', 20, 2], ['東', '2026-02', 30, 3]]);
  it('type / xColumn / yColumns を全部書けば「自動表示」の注記は出ない', () => {
    const s = ok(tb, { type: 'line', xColumn: '月', yColumns: ['件数'] });
    expect(s.type).toBe('line');
    expect(s.labels).toEqual(['2026-01', '2026-01', '2026-02']);
    expect(s.series.map((x) => x.label)).toEqual(['件数']);
    expect(autoNote(s)).toBeUndefined();
  });
  it('一部だけ書けば残りは推定し、注記を出す', () => {
    const s = ok(tb, { type: 'scatter' });
    expect(s.type).toBe('scatter');
    expect(autoNote(s)).toContain('散布図: 横軸=地域');
    const y = ok(tb, { yColumns: [3] });
    expect(y.series.map((x) => x.label)).toEqual(['件数']);
    expect(y.type).toBe('bar');
    expect(autoNote(y)).toBeDefined();
  });
  it('seriesColumn: その列の値ごとに系列を分ける', () => {
    const s = ok(tb, { xColumn: '月', seriesColumn: '地域', yColumns: ['売上'] });
    expect(s.series.map((x) => x.label)).toEqual(['東', '西']);
    expect([...s.series[0]!.ys]).toEqual([10, 30]);
    expect(autoNote(s)).toContain('縦軸=売上(地域ごと)');
  });
  it('無い列は候補付きで断る(名前・番号とも)', () => {
    expect(err(tb, { xColumn: '県' })).toBe('グラフを描けません: 横軸の列「県」が見つかりません(利用可能な列: 地域、月、売上、件数)');
    expect(err(tb, { yColumns: ['売上', '利益'] })).toContain('縦軸の列「利益」が見つかりません(利用可能な列: 地域、月、売上、件数)');
    expect(err(tb, { seriesColumn: 9 })).toContain('系列の列 9 がありません');
  });
  it('ASCII の大小は畳んで引く', () => {
    const s = ok(t(['Region', 'Total'], [['a', 1]]), { xColumn: 'region', yColumns: ['TOTAL'] });
    expect(s.series[0]!.label).toBe('Total');
  });
  it('縦軸に数でない列を書いたら理由を出す', () => {
    expect(err(tb, { yColumns: ['地域'] })).toContain('数値がありません');
  });
});

describe('ヒートマップ(type: heatmap を書いたとき)', () => {
  it('縦持ち(横の区分 × 縦の区分 × 値)', () => {
    const s = ok(t(['曜日', '時', '件数'], [['月', '9時', 1], ['火', '9時', 2], ['月', '10時', 3]]), { type: 'heatmap' });
    expect(s.type).toBe('heatmap');
    expect(s.heatmap!.xLabels).toEqual(['月', '火']);
    expect(s.heatmap!.yLabels).toEqual(['9時', '10時']);
    expect(s.heatmap!.values[1 * 2 + 0]).toBe(3);
    expect(Number.isNaN(s.heatmap!.values[1 * 2 + 1]!)).toBe(true);
    expect(s.heatmap!.max).toBe(3);
  });
  it('行列(1 行 = 1 段、数値の列 = 横の区分)', () => {
    const s = ok(t(['名前', 'a', 'b'], [['x', 1, 2], ['y', 3, 4]]), { type: 'heatmap' });
    expect(s.heatmap!.xLabels).toEqual(['a', 'b']);
    expect(s.heatmap!.yLabels).toEqual(['x', 'y']);
    expect([...s.heatmap!.values]).toEqual([1, 2, 3, 4]);
  });
  it('数値が無ければ理由を出す', () => {
    expect(err(t(['a', 'b'], [['x', 'y']]), { type: 'heatmap' })).toContain('数値');
  });
});

describe('仕様からの写し(autoChartOverridesOf)', () => {
  it('type を省いた参照は type を推定に回し、書いた列だけを渡す', () => {
    const p = parseGpuChartSpec('{ "source": "view:v", "xColumn": "月" }');
    expect(p.ok && autoChartOverridesOf(p.spec)).toEqual({ xColumn: '月' });
    const q = parseGpuChartSpec('{ "source": "view:v", "type": "bar" }');
    expect(q.ok && autoChartOverridesOf(q.spec)).toEqual({ type: 'bar' });
  });
  it('大きさ・題名は確定した仕様へ引き継ぐ', () => {
    const r = autoChartFromTable(t(['k', 'v'], [['a', 1]]), {}, { height: 120, width: { value: 60, unit: '%' }, title: '題' });
    expect(r.ok && r.spec.height).toBe(120);
    expect(r.ok && r.spec.width).toEqual({ value: 60, unit: '%' });
    expect(r.ok && r.spec.title).toBe('題');
  });
});
