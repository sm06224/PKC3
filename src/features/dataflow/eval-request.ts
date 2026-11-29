/**
 * 🔴 **ノート内データフローを評価する依頼の形**(#2115 Phase 1 / PR-3)。
 *
 * 計画(`planViewEvaluation`)を、worker の使い捨て `:memory:` SQLite へ渡す**素のオブジェクト**にする。
 * 評価そのもの(SQLite)は `storage-worker.ts` の `runNoteDataflow`、呼ぶ窓口は
 * `adapter/ui/render/dataflow-engine.ts`。ここは**形・既定の上限・断り文**だけを持つ(pure)。
 *
 * ⚠ pure module ── DOM / `window` / Worker / adapter 層を import しない。
 */
import {
  SQL_EMBED_FETCH_ROWS,
  SQL_EMBED_MAX_MS,
  SQL_EMBED_MAX_STEPS,
} from '@features/markdown/sql-embed';
import { CSV_TABLE_RESERVED } from '@features/query/csv-tables';
import { sqlRunFailureText } from '@features/query/sql-guard';
import { formatMissingSourceError, type DataflowNames } from './dataflow-dag';
import { foldName } from './names';
import type { DatasetColumnType, NoteAssetFormat, ViewEvaluationPlanOk } from './types';

/** 評価の上限。⚠ 呼び手が決める(本文の下見は小さく・グラフ〔PR-4〕は大きく渡せる)。 */
export interface DataflowEvalLimits {
  readonly maxRows: number;
  readonly maxSteps: number;
  readonly maxMs: number;
}

/**
 * 🔴 **本文の下見の既定の上限** ── ` ```sql embed ` と同じ数(閲覧用・保存を待たせない)。
 * ⚠ 別窓(follower)は本体への依頼を 10 秒で諦めるので、`maxMs` はそれより十分手前。
 */
export const DATAFLOW_VIEW_LIMITS: DataflowEvalLimits = {
  maxRows: SQL_EMBED_FETCH_ROWS,
  maxSteps: SQL_EMBED_MAX_STEPS,
  maxMs: SQL_EMBED_MAX_MS,
};

/**
 * 🔴 **グラフ(` ```chart ` の `"source": "view:…"` / `"dataset:…"`)の評価の上限**(v4.2 PR-4)。
 * 本文の下見(1,000 行)より多くの行を描き、追従のタイムアウト(10 秒)より十分手前で止める。
 */
export const DATAFLOW_CHART_LIMITS: DataflowEvalLimits = {
  maxRows: 50_000,
  maxSteps: 200_000,
  maxMs: 4000,
};

/** 本文に値を持つ表(列の型は読む側〔`numericColumns`〕が決めた物をそのまま運ぶ)。 */
export interface DataflowWireInlineTable {
  readonly kind: 'inline';
  readonly name: string;
  readonly columns: readonly string[];
  readonly types: readonly DatasetColumnType[];
  readonly rows: readonly (readonly string[])[];
}

/** 添付の表。⚠ bytes は adapter が IDB から読んで渡す(worker が解く ── 主スレッドで升を組まない)。 */
export interface DataflowWireAssetTable {
  readonly kind: 'asset';
  readonly name: string;
  readonly assetKey: string;
  readonly bytes: Uint8Array;
  readonly format: NoteAssetFormat;
  readonly noHeader: boolean;
}

export type DataflowWireTable = DataflowWireInlineTable | DataflowWireAssetTable;

/** worker へ渡す依頼(`runNoteDataflow`)。 */
export interface DataflowEvalRequest {
  readonly tables: readonly DataflowWireTable[];
  /** 評価の順(トポロジカル順)。⚠ どれも読み取り専用の門を通った字。 */
  readonly views: readonly { readonly name: string; readonly sql: string }[];
  /** 最後に `SELECT * FROM "<target>"` する名前。 */
  readonly target: string;
  readonly limits: DataflowEvalLimits;
}

/** worker が返す答え。 */
export interface DataflowEvalResult {
  readonly columns: string[];
  readonly rows: Array<Array<string | number | null>>;
  /** 結果の列の型の見当(1 行目の値から。行が無ければ `null`)。 */
  readonly columnTypes: Array<'REAL' | 'INTEGER' | 'TEXT' | null>;
  /** `maxRows + 1` 行目が在った(= まだ続く)。 */
  readonly truncated: boolean;
  readonly ms: number;
  /**
   * 🔴 評価した器(v4.2 PR-7)。`'duckdb'` のときだけ画面の 1 行が「· DuckDB」と言う。
   * ⚠ 省略 = 内蔵の SQLite(worker の答えは今までどおり付けない ── 表示の字を 1 文字も変えない)。
   */
  readonly engine?: 'sqlite' | 'duckdb';
}

/** SQL の識別子として引用する(`"…"`。中の `"` は `""`)。 */
export function quoteSqlIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * 計画を依頼にする。
 * @param assetBytes 添付の鍵 → bytes(計画に添付が在るなら全部要る)
 * @returns 添付が足りなければ理由の字
 */
export function buildDataflowEvalRequest(
  plan: ViewEvaluationPlanOk,
  assetBytes: ReadonlyMap<string, Uint8Array>,
  limits: DataflowEvalLimits = DATAFLOW_VIEW_LIMITS,
): DataflowEvalRequest | string {
  const tables: DataflowWireTable[] = [];
  for (const d of plan.datasets) {
    if (d.kind === 'asset') {
      const bytes = assetBytes.get(d.assetKey);
      if (bytes === undefined) return missingAssetText(d.name, d.assetKey);
      tables.push({ kind: 'asset', name: d.name, assetKey: d.assetKey, bytes, format: d.format, noHeader: d.noHeader });
    } else {
      tables.push({ kind: 'inline', name: d.name, columns: d.columns, types: d.types, rows: d.rows });
    }
  }
  return {
    tables,
    views: plan.views.map((v) => ({ name: v.name, sql: v.sql })),
    target: plan.target,
    limits,
  };
}

/** 添付が見つからないときの 1 文。 */
export function missingAssetText(name: string, assetKey: string): string {
  return `データセット「${name}」の添付(asset:${assetKey})が見つかりません。添付を消したか、添付の名前が違います`;
}

/** 🔴 PKC の内部の表を引いたときの案内(ノート内のビューは隔離した器で評価する)。 */
export const DATAFLOW_RESERVED_HINT =
  'ノート内ビューでは、このノートのデータセットとビューだけを参照できます(全ノートを調べるには ```sql embed を使ってください)';

/**
 * 🔴 **評価の失敗を画面に出せる字へ直す**。
 * - `no such table: entries` 等、PKC の内部の表(`CSV_TABLE_RESERVED`)なら {@link DATAFLOW_RESERVED_HINT}
 * - それ以外の見つからない表は、このノートで使える名前を添える(`formatMissingSourceError`)
 * - ほかは SQL を打つ面と同じ断り文(`sqlRunFailureText`)
 */
export function dataflowFailureText(rawIn: string, names: DataflowNames): string {
  // ⚠ worker は `String(err)` で返すので頭に `Error: ` が付く(画面には要らない)
  const raw = rawIn.replace(/^Error:\s*/, '');
  const table = /no such table:\s*(?:(?:main|temp)\.)?["'`[]?([^\s"'`\]]+)/i.exec(raw);
  if (table !== null) {
    const name = table[1] ?? '';
    if (CSV_TABLE_RESERVED.some((r) => foldName(r) === foldName(name))) {
      return `「${name}」は PKC の内部の表です。${DATAFLOW_RESERVED_HINT}`;
    }
    return formatMissingSourceError(name, names);
  }
  return sqlRunFailureText(raw);
}
