/**
 * 🔴 #2186 ③ ── 2 MB を超える区切りの字(CSV / TSV)の添付も、評価の前に DuckDB を予告する。
 *
 * 守る主張:
 * - 大きさは呼び手が渡す `assetBytes`(手元にある数)だけで決める ── 純関数のまま・添付の中身は読まない
 * - 境界は `selectDataflowEngine` と同じ(`> DATAFLOW_SQLITE_ASSET_MAX_BYTES` で DuckDB、ちょうど 2 MB は SQLite)
 * - 数え方も同じ(データセットごとに足す)── 複数の CSV の合計で超えれば予告する
 * - 大きさの分からない添付は 0(予告しない ── 従来どおり)
 */
import { describe, expect, it, vi } from 'vitest';
import { buildNoteDataflow } from '../../../src/features/dataflow';
import {
  DATAFLOW_SQLITE_ASSET_MAX_BYTES,
  forecastDataflowEngine,
  forecastDuckDbViews,
  selectDataflowEngine,
} from '../../../src/features/dataflow/engine-select';
import { buildDataflowLineage, lineageNodeText } from '../../../src/features/dataflow/lineage';

const F = '```';
const MB2 = DATAFLOW_SQLITE_ASSET_MAX_BYTES;
const body = (...lines: string[]): string => lines.join('\n');

const ONE = body('[売上.csv](asset:ast-a)', '', `${F}sql view=v`, 'SELECT * FROM 売上', F);
const TWO = body(
  '[東.csv](asset:ast-e)',
  '',
  '[西.tsv](asset:ast-w)',
  '',
  `${F}sql view=both`,
  'SELECT * FROM 東 UNION ALL SELECT * FROM 西',
  F,
  '',
  `${F}sql view=east`,
  'SELECT * FROM 東',
  F,
);
const sizes = (m: Record<string, number>) => (k: string) => m[k];

describe('🔴 #2186 ③ 2 MB 超の CSV / TSV 添付の事前予告', () => {
  it('前提: 添付は区切りの字のデータセットとして読まれている(空振り防止)', () => {
    const g = buildNoteDataflow(TWO);
    expect([...g.datasets.values()].map((d) => (d.kind === 'asset' ? `${d.assetKey}:${d.format}` : d.kind))).toEqual([
      'ast-e:csv',
      'ast-w:tsv',
    ]);
  });

  it('境界: ちょうど 2 MB は sqlite / 2 MB + 1 B は duckdb(large)── selectDataflowEngine と同じ向き', () => {
    const g = buildNoteDataflow(ONE);
    expect(forecastDataflowEngine(g, 'v', sizes({ 'ast-a': MB2 }))).toEqual({ engine: 'sqlite' });
    expect(forecastDataflowEngine(g, 'v', sizes({ 'ast-a': MB2 + 1 }))).toEqual({ engine: 'duckdb', reason: 'large' });
    expect(forecastDuckDbViews(g, sizes({ 'ast-a': MB2 }))).toEqual([]);
    expect(forecastDuckDbViews(g, sizes({ 'ast-a': MB2 + 1 }))).toEqual([{ name: 'v', reason: 'large' }]);
    // 対照: 評価時の判定(実 bytes)と同じ境界
    const wire = (n: number) => [{ kind: 'asset' as const, name: '売上', assetKey: 'ast-a', bytes: new Uint8Array(n), format: 'csv' as const, noHeader: false }];
    expect(selectDataflowEngine(wire(MB2))).toEqual({ engine: 'sqlite' });
    expect(selectDataflowEngine(wire(MB2 + 1))).toEqual({ engine: 'duckdb', reason: 'large' });
  });

  it('複数の添付の合計で超えたら予告する(使うビューだけ)', () => {
    const g = buildNoteDataflow(TWO);
    const half = sizes({ 'ast-e': MB2 / 2 + 1, 'ast-w': MB2 / 2 });
    expect(forecastDataflowEngine(g, 'both', half)).toEqual({ engine: 'duckdb', reason: 'large' });
    expect(forecastDataflowEngine(g, 'east', half)).toEqual({ engine: 'sqlite' });
    expect(forecastDuckDbViews(g, half)).toEqual([{ name: 'both', reason: 'large' }]);
  });

  it('大きさの分からない添付・壊れた数は 0 と数える(従来どおり予告しない)', () => {
    const g = buildNoteDataflow(TWO);
    expect(forecastDataflowEngine(g, 'both')).toEqual({ engine: 'sqlite' });
    expect(forecastDuckDbViews(g)).toEqual([]);
    expect(forecastDataflowEngine(g, 'both', sizes({ 'ast-e': MB2 }))).toEqual({ engine: 'sqlite' });
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
      expect(forecastDataflowEngine(g, 'both', () => bad)).toEqual({ engine: 'sqlite' });
    }
  });

  it('参照口は鍵を引くだけ(呼び手が渡した関数以外に何も読まない)', () => {
    const g = buildNoteDataflow(TWO);
    const ask = vi.fn((k: string) => (k === 'ast-e' ? MB2 + 1 : undefined));
    expect(forecastDuckDbViews(g, ask)).toEqual([
      { name: 'both', reason: 'large' },
      { name: 'east', reason: 'large' },
    ]);
    expect(new Set(ask.mock.calls.map((c) => c[0]))).toEqual(new Set(['ast-e', 'ast-w']));
  });

  it('データフロー図のノードに「DuckDB 予定」が出る', () => {
    const big = sizes({ 'ast-a': MB2 + 1 });
    const n = buildDataflowLineage(ONE, undefined, big).nodes.find((x) => x.id === 'view:v')!;
    expect(n.engine).toBe('duckdb');
    expect(n.engineReason).toBe('large');
    expect(lineageNodeText(n).status).toBe('DuckDB 予定');
    const small = buildDataflowLineage(ONE, undefined, sizes({ 'ast-a': 10 })).nodes.find((x) => x.id === 'view:v')!;
    expect(small.engineReason).toBeUndefined();
  });
});
