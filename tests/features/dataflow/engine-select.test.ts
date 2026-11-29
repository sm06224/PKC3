/**
 * 🔴 **ノート内データフローの器の選び方**(v4.2 PR-7)── ふつうの規模は SQLite、Parquet / JSON / 大きいデータだけ DuckDB。
 */
import { describe, expect, it } from 'vitest';
import {
  DATAFLOW_SQLITE_ASSET_MAX_BYTES,
  selectDataflowEngine,
} from '../../../src/features/dataflow/engine-select';
import type { DataflowWireTable } from '../../../src/features/dataflow/eval-request';
import { CSV_TABLE_CELLS_MAX } from '../../../src/features/query/csv-tables';

const asset = (format: 'csv' | 'tsv' | 'psv' | 'parquet' | 'json' | 'ndjson', bytes = 10): DataflowWireTable => ({
  kind: 'asset',
  name: 'a',
  assetKey: 'k',
  bytes: new Uint8Array(bytes),
  format,
  noHeader: false,
});
const inline = (cols: number, rows: number): DataflowWireTable => ({
  kind: 'inline',
  name: 't',
  columns: Array.from({ length: cols }, (_, i) => `c${String(i)}`),
  types: Array.from({ length: cols }, () => 'TEXT' as const),
  rows: Array.from({ length: rows }, () => Array.from({ length: cols }, () => 'x')),
});

describe('selectDataflowEngine', () => {
  it('ふつうの csv / Markdown 表 / tsv / psv の添付は sqlite', () => {
    expect(selectDataflowEngine([inline(3, 10), asset('csv'), asset('tsv'), asset('psv')])).toEqual({ engine: 'sqlite' });
    expect(selectDataflowEngine([])).toEqual({ engine: 'sqlite' });
  });

  it.each(['parquet', 'json', 'ndjson'] as const)('🔴 %s の添付は duckdb(format)', (f) => {
    expect(selectDataflowEngine([inline(2, 2), asset(f)])).toEqual({ engine: 'duckdb', reason: 'format' });
  });

  it('🔴 形式の判定が大きさより先(小さい parquet でも format)', () => {
    expect(selectDataflowEngine([asset('parquet', 1), asset('csv', DATAFLOW_SQLITE_ASSET_MAX_BYTES + 1)])).toEqual({
      engine: 'duckdb',
      reason: 'format',
    });
  });

  it('🔴 区切りの字の添付の合計が 2 MB を超えたら duckdb(large)・ちょうどは sqlite(境界)', () => {
    expect(DATAFLOW_SQLITE_ASSET_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(selectDataflowEngine([asset('csv', DATAFLOW_SQLITE_ASSET_MAX_BYTES)])).toEqual({ engine: 'sqlite' });
    expect(selectDataflowEngine([asset('csv', DATAFLOW_SQLITE_ASSET_MAX_BYTES + 1)])).toEqual({ engine: 'duckdb', reason: 'large' });
    // 合計で見る(1 MB + 1 MB + 1 byte)
    const half = DATAFLOW_SQLITE_ASSET_MAX_BYTES / 2;
    expect(selectDataflowEngine([asset('csv', half), asset('tsv', half + 1)])).toEqual({ engine: 'duckdb', reason: 'large' });
  });

  it('🔴 本文の表の升の合計が 20 万を超えたら duckdb(large)・ちょうどは sqlite(境界)', () => {
    expect(CSV_TABLE_CELLS_MAX).toBe(200_000);
    expect(selectDataflowEngine([inline(2, 50_000), inline(2, 50_000)])).toEqual({ engine: 'sqlite' });
    expect(selectDataflowEngine([inline(2, 50_000), inline(2, 50_001)])).toEqual({ engine: 'duckdb', reason: 'large' });
  });

  it('行の無い表も 1 行と数える(SQLite の天井と同じ数え方)', () => {
    expect(selectDataflowEngine([inline(200_001, 0)])).toEqual({ engine: 'duckdb', reason: 'large' });
  });
});
