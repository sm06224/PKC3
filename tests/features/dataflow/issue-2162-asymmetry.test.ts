/**
 * #2162 §3〜§5 ── DuckDB の事前予告・ノート内ビューの参照範囲の案内・全角英数字の名前の診断(全経路)。
 */
import { describe, expect, it } from 'vitest';
import {
  DATAFLOW_SCOPE_HINT,
  buildNoteDataflow,
  planViewEvaluation,
} from '../../../src/features/dataflow';
import {
  forecastDataflowEngine,
  forecastDuckDbViews,
} from '../../../src/features/dataflow/engine-select';
import { buildDataflowLineage, lineageNodeText } from '../../../src/features/dataflow/lineage';
import { dataflowFailureText } from '../../../src/features/dataflow/eval-request';
import { CSV_TABLE_CELLS_MAX } from '../../../src/features/query/csv-tables';

const F = '```';
const body = (...lines: string[]): string => lines.join('\n');

describe('#2162 §5 全角英数字の名前は、どの宣言の経路でも該当字入りの理由が診断に出る', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['csv の囲み', body(`${F}csv name=ｓａｌｅｓ`, 'a,b', '1,2', F)],
    ['tsv の囲み', body(`${F}tsv name=ｓａｌｅｓ`, 'a\tb', '1\t2', F)],
    ['csv の囲み(添付)', body(`${F}csv name=ｓａｌｅｓ asset:ast-1`, F)],
    ['parquet の囲み(添付)', body(`${F}parquet name=ｓａｌｅｓ asset:ast-1`, F)],
    ['<!-- dataset: --> + 表', body('<!-- dataset: ｓａｌｅｓ -->', '| a | b |', '|---|---|', '| 1 | 2 |')],
    ['<!-- name= --> + 表', body('<!-- name=ｓａｌｅｓ -->', '| a | b |', '|---|---|', '| 1 | 2 |')],
    ['%% dataset: %% + 表', body('%% dataset: ｓａｌｅｓ %%', '| a | b |', '|---|---|', '| 1 | 2 |')],
    ['%% name= %% + 表', body('%% name=ｓａｌｅｓ %%', '| a | b |', '|---|---|', '| 1 | 2 |')],
    ['<!-- dataset: 名前=asset: -->', body('<!-- dataset: ｓａｌｅｓ=asset:ast-1 -->')],
    ['%% dataset: 名前=asset: 形式 %%', body('%% dataset: ｓａｌｅｓ=asset:ast-1 parquet %%')],
    ['sql view=', body(`${F}sql view=ｓａｌｅｓ`, 'SELECT 1', F)],
    ['sql view= embed', body(`${F}sql embed view=ｓａｌｅｓ`, 'SELECT 1', F)],
  ];
  for (const [label, text] of cases) {
    it(label, () => {
      const g = buildNoteDataflow(text);
      const d = g.diagnostics.filter((x) => x.kind === 'invalid-name');
      expect(d, JSON.stringify(g.diagnostics)).toHaveLength(1);
      expect(d[0]!.name).toBe('ｓａｌｅｓ');
      expect(d[0]!.why).toContain('全角の英数字・記号は使えません');
      expect(d[0]!.why).toContain('「ｓ」が全角です');
      expect(g.datasets.size + g.views.size).toBe(0);
    });
  }

  it('依存図の「問題」にも同じ理由が届く', () => {
    const lin = buildDataflowLineage(body('%% dataset: ｓａｌｅｓ %%', '| a |', '|---|', '| 1 |', '', `${F}sql view=v`, 'SELECT 1', F));
    expect(lin.problems.map((p) => p.why).join('\n')).toContain('「ｓ」が全角です');
  });

  it('記号の全角(＿)も字を名指す', () => {
    const g = buildNoteDataflow(body(`${F}csv name=a＿b`, 'x', '1', F));
    expect(g.diagnostics[0]!.why).toContain('「＿」が全角です');
  });
});

describe('#2162 §4 ノート内ビューの参照範囲の案内', () => {
  it('missing-ref の診断に案内が付く', () => {
    const g = buildNoteDataflow(body(`${F}sql view=v`, 'SELECT * FROM 他ノートの表', F));
    const d = g.diagnostics.find((x) => x.kind === 'missing-ref');
    expect(d?.why).toContain(DATAFLOW_SCOPE_HINT);
    expect(DATAFLOW_SCOPE_HINT).toContain('このノートの中の表だけを参照します');
    expect(DATAFLOW_SCOPE_HINT).toContain('SQL 画面または sql 埋め込み');
  });
  it('評価計画の失敗・実行時の「表が無い」にも同じ案内が付く', () => {
    const g = buildNoteDataflow('本文だけ');
    const p = planViewEvaluation(g, '売上');
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error).toContain(DATAFLOW_SCOPE_HINT);
    expect(dataflowFailureText('Error: no such table: 売上', g)).toContain(DATAFLOW_SCOPE_HINT);
    expect(dataflowFailureText('Catalog Error: Table with name 売上 does not exist!', g)).not.toContain('undefined');
  });
  it('内部の表(entries)の断り文には付けない(別の理由)', () => {
    expect(dataflowFailureText('no such table: entries', buildNoteDataflow(''))).not.toContain(DATAFLOW_SCOPE_HINT);
  });
});

describe('#2162 §3 DuckDB の事前予告', () => {
  const small = body(`${F}csv name=s`, 'a,b', '1,2', F, '', `${F}sql view=v`, 'SELECT * FROM s', F);
  const parquet = body(
    '[センサー.parquet](asset:ast-1)',
    '',
    `${F}csv name=s`,
    'a',
    '1',
    F,
    '',
    `${F}sql view=pv`,
    'SELECT * FROM センサー',
    F,
    '',
    `${F}sql view=sv`,
    'SELECT * FROM s',
    F,
  );
  it('SQLite だけのノートでは何も予告しない', () => {
    const g = buildNoteDataflow(small);
    expect(forecastDuckDbViews(g)).toEqual([]);
    expect(forecastDataflowEngine(g, 'v')).toEqual({ engine: 'sqlite' });
    const n = buildDataflowLineage(small).nodes.find((x) => x.id === 'view:v')!;
    expect(n.engineReason).toBeUndefined();
    expect(lineageNodeText(n).status).toBe('');
  });
  it('Parquet の添付を引くビューだけを format で予告する', () => {
    const g = buildNoteDataflow(parquet);
    expect(forecastDuckDbViews(g)).toEqual([{ name: 'pv', reason: 'format' }]);
    const lin = buildDataflowLineage(parquet);
    const pv = lin.nodes.find((x) => x.id === 'view:pv')!;
    expect(pv.engine).toBe('duckdb');
    expect(pv.engineReason).toBe('format');
    const t = lineageNodeText(pv);
    expect(t.badge).toBe('ビュー · DuckDB');
    expect(t.status).toBe('DuckDB 予定');
    expect(t.why.join('')).toContain('初回は読込・通信が必要');
    expect(t.why.join('')).toContain('Parquet');
    // 答えが来たら予告は引っ込む
    const done = lineageNodeText(pv, new Map([['pv', { ok: true, rows: 3, truncated: false, engine: 'duckdb' as const }]]));
    expect(done.status).toBe('3 行');
    expect(done.why).toEqual([]);
    const sv = lin.nodes.find((x) => x.id === 'view:sv')!;
    expect(sv.engineReason).toBeUndefined();
  });
  it('本文の表の升が上限を超えると large で予告する', () => {
    const rows = Math.ceil(CSV_TABLE_CELLS_MAX / 2) + 1;
    // ⚠ 1 つの表は上限で断られる ── 2 つの表を合わせて超える形
    const half = Array.from({ length: Math.floor(rows / 2) }, (_, i) => `${String(i)},${String(i)}`);
    const text = body(
      `${F}csv name=a`, 'x,y', ...half, F, '',
      `${F}csv name=b`, 'x,y', ...half, ...half.slice(0, 2), F, '',
      `${F}sql view=big`, 'SELECT * FROM a UNION ALL SELECT * FROM b', F,
    );
    const g = buildNoteDataflow(text);
    expect(g.datasets.size).toBe(2);
    expect(forecastDataflowEngine(g, 'big')).toEqual({ engine: 'duckdb', reason: 'large' });
    expect(forecastDuckDbViews(g)).toEqual([{ name: 'big', reason: 'large' }]);
  });
  it('評価できない名前は sqlite(見つからない・循環)', () => {
    const g = buildNoteDataflow(parquet);
    expect(forecastDataflowEngine(g, '無い')).toEqual({ engine: 'sqlite' });
  });
});
