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
import { planViewEvaluation } from './dataflow-dag';
import type { NoteDataflowGraph } from './types';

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

/** 事前予告の理由の字(図の注記・ビュー枠の title で共通)。 */
export const DUCKDB_FORECAST_REASON_TEXT: Readonly<Record<'format' | 'large', string>> = {
  format: 'Parquet / JSON の添付を読むため',
  large: '表が大きいため',
};

/** 事前予告の注記の字(初回の読込と通信が要ることを言う)。 */
export const DUCKDB_FORECAST_NOTE = 'DuckDB で評価(初回は読込・通信が必要)';

/**
 * 🔴 **評価の前に、そのビュー / データセットが DuckDB で評価される見込みかを言う**(#2162 §3)。
 *
 * - 判定は {@link selectDataflowEngine} と同じ向き(形式 → 大きさ)を、**本文から読める物と、渡された添付の大きさだけ**で行う:
 *   添付が Parquet / JSON / NDJSON なら `format`、本文の表の升の合計が `CSV_TABLE_CELLS_MAX` を超えるか、
 *   区切りの字の添付の大きさの合計が {@link DATAFLOW_SQLITE_ASSET_MAX_BYTES} を超えたら `large`(#2186 ③)。
 * - 🔑 添付の大きさは `assetBytes`(呼び手が**すでに手元に持っている**大きさ)だけを見る ── 添付の中身は読まない
 *   (定常コスト 0)。大きさの分からない添付は 0 と数える(予告を出さないだけ ── 評価の答えは図の札・ビュー枠の状態の 1 行に出る)。
 * - ⚠ DuckDB を起動しない・添付を読まない純関数。評価できない名前(見つからない・循環)は `sqlite` と答える。
 */
export function forecastDataflowEngine(graph: NoteDataflowGraph, name: string, assetBytes?: DataflowAssetBytes): DataflowEngineChoice {
  const plan = planViewEvaluation(graph, name);
  if (!plan.ok) return { engine: 'sqlite' };
  let cells = 0;
  let bytes = 0;
  for (const d of plan.datasets) {
    if (d.kind === 'asset') {
      if (!isDelimitedAssetFormat(d.format)) return { engine: 'duckdb', reason: 'format' };
      // ⚠ 数え方は `selectDataflowEngine` と同じ(データセットごとに足す)
      bytes += knownBytes(assetBytes, d.assetKey);
    } else cells += Math.max(1, d.rows.length) * d.columns.length;
  }
  return cells > CSV_TABLE_CELLS_MAX || bytes > DATAFLOW_SQLITE_ASSET_MAX_BYTES ? { engine: 'duckdb', reason: 'large' } : { engine: 'sqlite' };
}

/**
 * 🔑 **添付の大きさの参照口**(#2186 ③)── 添付の鍵 → bytes の数。分からなければ `undefined`(0 と数える)。
 * ⚠ 呼び手は手元に在る数だけを返す(Blob を開かない・取りに行かない)。
 */
export type DataflowAssetBytes = (assetKey: string) => number | undefined;

/** 分からない・壊れた数は 0(予告を出さない側へ倒す)。 */
function knownBytes(assetBytes: DataflowAssetBytes | undefined, assetKey: string): number {
  const n = assetBytes?.(assetKey);
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}

/** 🔑 このノートで DuckDB で評価される見込みのビュー(定義順)。⚠ データセットが小さく区切りの字だけなら即 0 件。`assetBytes` は {@link forecastDataflowEngine} と同じ。 */
export function forecastDuckDbViews(
  graph: NoteDataflowGraph,
  assetBytes?: DataflowAssetBytes,
): readonly { readonly name: string; readonly reason: 'format' | 'large' }[] {
  if (graph.views.size === 0) return [];
  let cells = 0;
  let bytes = 0;
  let duckFormat = false;
  for (const d of graph.datasets.values()) {
    if (d.kind === 'asset') {
      duckFormat ||= !isDelimitedAssetFormat(d.format);
      bytes += knownBytes(assetBytes, d.assetKey);
    } else cells += Math.max(1, d.rows.length) * d.columns.length;
  }
  // 🔑 定常の門 ── どのビューも DuckDB にならない形なら、ビューごとの計画を組まない
  if (!duckFormat && cells <= CSV_TABLE_CELLS_MAX && bytes <= DATAFLOW_SQLITE_ASSET_MAX_BYTES) return [];
  const out: { name: string; reason: 'format' | 'large' }[] = [];
  for (const v of graph.views.keys()) {
    const c = forecastDataflowEngine(graph, v, assetBytes);
    if (c.engine === 'duckdb') out.push({ name: v, reason: c.reason });
  }
  return out;
}
