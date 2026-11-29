/**
 * 🔴 **ノート内データフローの器を選ぶ**(v4.2 PR-7 / #2115「エンジンの段階構成」)。
 *
 * 通常の規模は今までどおり**使い捨ての `:memory:` SQLite**(storage worker)で評価し、
 * DuckDB は次のどれかのときだけ使う(DuckDB は使うときだけ載る ── `DuckDbLease`):
 *
 * 1. 添付が Parquet / JSON / NDJSON(内蔵の SQLite では読めない形式)→ `reason: 'format'`
 * 2. 本文の表の升の合計が `CSV_TABLE_CELLS_MAX` を超える / 区切りの字の添付の合計が
 *    {@link DATAFLOW_SQLITE_ASSET_MAX_BYTES} を超える → `reason: 'large'`
 *
 * ⚠ 判定は**依頼の形だけ**を見る(bytes の中身は読まない ── 大きさは `byteLength`)。呼ぶのは窓口
 *   (`adapter/ui/render/dataflow-engine.ts`)の 1 か所だけ ── 本文の下見・グラフ・Widget Bridge・書き出しの焼き込みの
 *   4 つが同じ判定を通る。
 * ⚠ pure module ── DOM / `window` / Worker / adapter 層を import しない。
 */
import { CSV_TABLE_CELLS_MAX } from '@features/query/csv-tables';
import type { DataflowWireTable } from './eval-request';
import { isDelimitedAssetFormat } from './note-datasets';

/** 区切りの字の添付の合計がこれを超えたら DuckDB で評価する(2 MB)。 */
export const DATAFLOW_SQLITE_ASSET_MAX_BYTES = 2 * 1024 * 1024;

export type DataflowEngineChoice =
  | { readonly engine: 'sqlite' }
  | { readonly engine: 'duckdb'; readonly reason: 'format' | 'large' };

/** 🔴 依頼の表から器を選ぶ(形式 → 大きさの順)。 */
export function selectDataflowEngine(tables: readonly DataflowWireTable[]): DataflowEngineChoice {
  if (tables.some((t) => t.kind === 'asset' && !isDelimitedAssetFormat(t.format))) {
    return { engine: 'duckdb', reason: 'format' };
  }
  let cells = 0;
  let bytes = 0;
  for (const t of tables) {
    // ⚠ 数え方は SQLite の天井(`csvCellsOverBudget`)と同じ ── 行が 0 でも 1 行と数える
    if (t.kind === 'inline') cells += Math.max(1, t.rows.length) * t.columns.length;
    else bytes += t.bytes.byteLength;
  }
  if (cells > CSV_TABLE_CELLS_MAX || bytes > DATAFLOW_SQLITE_ASSET_MAX_BYTES) {
    return { engine: 'duckdb', reason: 'large' };
  }
  return { engine: 'sqlite' };
}
