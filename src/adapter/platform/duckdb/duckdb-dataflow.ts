/**
 * 🔴 **ノート内データフローを DuckDB で評価する**(v4.2 PR-7 / #2115「エンジンの段階構成」)。
 *
 * 振り分けは窓口(`adapter/ui/render/dataflow-engine.ts`)の `selectDataflowEngine` 1 か所 ── ここへ来るのは
 * Parquet / JSON / NDJSON の添付か、大きいデータを含む依頼だけである(ふつうの規模は今までどおり `:memory:` SQLite)。
 *
 * ## 🔴 規律(`duckdb-runner.ts` / `DuckDbLease` と同じ)
 *
 * - **使うときだけ載る**:作るだけでは何も起きない。`hold` を立てないので 30 秒使わなければ器ごと畳む。
 * - **外を塞ぐ**:表を写し切ってから `DUCKDB_SEAL_SQL`(`SET enable_external_access=false`)。
 * - **写した file はすぐ外す**:`put` → `CREATE TABLE … AS SELECT` → **直後に `drop`**(同じ中身を 2 回持たない)。
 * - **別のノートのデータを残さない**:器の鍵は**表の名前と中身の指紋**。鍵が変われば `DuckDbLease` が器ごと畳んで
 *   起こし直す(塞いだ器へは 2 件目を差し込めない ── 作り直すのが唯一の道)。ビューは評価のたびに定めて `finally` で消す。
 * - **字の門を 2 度通す**:ビューの SQL は `checkReadOnlySql` と `checkDuckDbSql` の両方を通った物だけ打つ。
 *
 * ## ⚠ 区切りの字(csv / tsv / psv)と本文の表の読み方
 *
 * 内蔵の SQLite の道(`delimitedTextDataset` → `numericColumns`)と**同じ列の名前と型**になるよう、いったん
 * 全列を字(`all_varchar`)で仮の表へ写し、見出しの名前は `csvColumnNames` で、数の列は `isCanonicalNumber` と
 * 同じ形の正規表現で決めてから本当の表を作る(engine によって列の名前や型が変わると、同じビューが通らなくなる)。
 */
import { checkDuckDbSql } from '@features/query/duckdb-guard';
import { checkReadOnlySql } from '@features/query/sql-guard';
import { duckDbTable, type DuckDbRaw } from '@features/query/duckdb-rows';
import { csvColumnNames, widenHeader } from '@features/query/csv-tables';
import { decodeImportTextInfo } from '@features/import/text-decode';
import { sha256HexOfBytes } from '@features/sync/sha256';
import {
  quoteSqlIdent,
  type DataflowEvalRequest,
  type DataflowEvalResult,
  type DataflowWireAssetTable,
  type DataflowWireInlineTable,
} from '@features/dataflow/eval-request';
import { isDelimitedAssetFormat } from '@features/dataflow/note-datasets';
import type { DatasetColumnType } from '@features/dataflow/types';
import type { DuckDbHandle, DuckDbLease } from './duckdb-lease';
import { DUCKDB_LOAD_MAX_MS, DUCKDB_SEAL_SQL, sqlQuote } from './duckdb-runner';

/** 🔴 DuckDB の評価の時間の門の下限(ms)。⚠ 器を起こす所は別の時計(`DUCKDB_LOAD_MAX_MS`)。 */
export const DATAFLOW_DUCKDB_MIN_MS = 10_000;

/** 🔴 DuckDB を起こせなかったときの 1 文(オフラインの初回など)。 */
export const DATAFLOW_DUCKDB_NEEDED =
  'このデータ(Parquet / JSON / 大容量データ)を評価するには DuckDB が必要です。初回はネットワークにつながった状態で開き直してください';

/** 仮の表(全列が字)の名前。⚠ user の名前とぶつからない字(`__` 始まりは名前の門が通さない)。 */
const STAGE = '"__pkc_dataflow_stage"';
/** 器の中での file 名。⚠ 題名を使わない(`'` や改行を SQL の字へ混ぜない)。 */
const fileOf = (i: number, ext: string): string => `dataflow_${String(i + 1)}.${ext}`;

/** 🔴 `isCanonicalNumber`(`csv-tables.ts`)と同じ向きの判定を SQL で書いた物(`'-0'`・末尾の 0・16 桁以上は字)。 */
function numericSql(col: string): string {
  const c = quoteSqlIdent(col);
  return (
    `(bool_and(${c} IS NULL OR ${c} = '' OR (regexp_full_match(${c}, '-?(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?') ` +
    `AND ${c} <> '-0' AND length(ltrim(replace(replace(${c}, '-', ''), '.', ''), '0')) <= 15)) ` +
    `AND count(NULLIF(${c}, '')) > 0)`
  );
}

/** 区切りの字の 1 字。 */
const DELIM: Readonly<Record<'csv' | 'tsv' | 'psv', string>> = { csv: ',', tsv: '\t', psv: '|' };

/** 全列を字で仮の表へ写す `read_csv`。⚠ 空の升は `''`(引用の中の空 = 空の字)、足りない升は NULL(後で `''` に)。 */
function stageSql(file: string, delim: string): string {
  return (
    `CREATE OR REPLACE TABLE ${STAGE} AS SELECT * FROM read_csv(${sqlQuote(file)}, header=false, all_varchar=true, ` +
    `delim=${sqlQuote(delim)}, quote='"', escape='"', null_padding=true, allow_quoted_nulls=false)`
  );
}

/** 本文の表を CSV の bytes にする(全部の升を引用する ── 空の升を NULL にしない)。 */
function inlineCsvBytes(t: DataflowWireInlineTable): Uint8Array {
  const q = (v: string): string => `"${v.replace(/"/g, '""')}"`;
  const lines = t.rows.map((r) => t.columns.map((_c, i) => q(r[i] ?? '')).join(','));
  return new TextEncoder().encode(lines.join('\n') + '\n');
}

/** 添付の区切りの字を DuckDB が読める UTF-8 にする。⚠ UTF-8 ならそのまま(BOM だけ外す ── 写しを作らない)。 */
function utf8Of(bytes: Uint8Array): Uint8Array {
  const decoded = decodeImportTextInfo(bytes);
  if (decoded.used === 'utf8') return decoded.bom === true ? bytes.subarray(3) : bytes;
  return new TextEncoder().encode(decoded.text);
}

/** 器の鍵(表の名前・形式・中身の指紋)。🔑 鍵が変われば器ごと作り直す ── 別のノートの表が残らない。 */
export async function dataflowTablesKey(tables: DataflowEvalRequest['tables']): Promise<string> {
  const parts: unknown[] = [];
  for (const t of tables) {
    if (t.kind === 'asset') parts.push(['asset', t.name, t.format, t.noHeader, await fingerprint(t.bytes)]);
    else parts.push(['inline', t.name, t.columns, t.types, t.rows]);
  }
  return `dataflow:${await fingerprint(new TextEncoder().encode(JSON.stringify(parts)))}`;
}

async function fingerprint(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle !== undefined) {
    try {
      const d = new Uint8Array(await subtle.digest('SHA-256', bytes as unknown as BufferSource));
      return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // 下の同期の 1 本へ
    }
  }
  return sha256HexOfBytes(bytes);
}

/** 1 行目の値から列の型の見当(SQLite の道と同じ作り)。 */
function columnTypesOf(columns: readonly string[], rows: readonly (readonly unknown[])[]): DataflowEvalResult['columnTypes'] {
  const out: DataflowEvalResult['columnTypes'] = columns.map(() => null);
  for (const row of rows) {
    row.forEach((v, i) => {
      if (out[i] !== null && out[i] !== undefined) return;
      out[i] = v === null ? null : typeof v === 'number' ? (Number.isInteger(v) ? 'INTEGER' : 'REAL') : 'TEXT';
    });
  }
  return out;
}

/** 仮の表から本当の表を作る(列の名前を付け直し、数の列を DOUBLE にする)。 */
async function finishFromStage(
  h: DuckDbHandle,
  name: string,
  stageCols: readonly string[],
  columns: readonly string[],
  types: readonly DatasetColumnType[],
  skipFirst: boolean,
): Promise<void> {
  const exprs = stageCols.map((sc, i) => {
    const src = quoteSqlIdent(sc);
    const as = quoteSqlIdent(columns[i] ?? sc);
    return types[i] === 'REAL' ? `TRY_CAST(NULLIF(${src}, '') AS DOUBLE) AS ${as}` : `COALESCE(${src}, '') AS ${as}`;
  });
  const where = skipFirst ? ` WHERE rowid > (SELECT min(rowid) FROM ${STAGE})` : '';
  await h.query(
    `CREATE OR REPLACE TABLE ${quoteSqlIdent(name)} AS SELECT ${exprs.join(', ')} FROM ${STAGE}${where} ORDER BY rowid`,
  );
}

/** 区切りの字の添付を写す(列の名前・型は SQLite の道と同じ決め方)。 */
async function loadDelimited(h: DuckDbHandle, t: DataflowWireAssetTable, file: string, delim: string): Promise<void> {
  const bytes = utf8Of(t.bytes);
  if (bytes.byteLength === 0) throw new Error(`添付のデータセット「${t.name}」は空です`);
  await h.put(file, bytes);
  try {
    await h.query(stageSql(file, delim));
  } finally {
    // 🔴 表へ写し終えた file はすぐ外す(同じ中身を 2 回持たない)
    await h.drop(file);
  }
  const head = await h.query(`SELECT * FROM ${STAGE} ORDER BY rowid LIMIT 1`, 1);
  const stageCols = head.columns;
  if (stageCols.length === 0 || head.rows.length === 0) throw new Error(`添付のデータセット「${t.name}」は空です`);
  const header = t.noHeader
    ? Array.from({ length: stageCols.length }, (_, i) => `col${String(i + 1)}`)
    : widenHeader(
        (head.rows[0] ?? []).map((v) => (v === null || v === undefined ? '' : String(v))),
        stageCols.length,
      );
  const columns = csvColumnNames(header, []);
  const flags = await h.query(
    `SELECT ${stageCols.map((c) => numericSql(c)).join(', ')} FROM ${STAGE}` +
      (t.noHeader ? '' : ` WHERE rowid > (SELECT min(rowid) FROM ${STAGE})`),
    1,
  );
  const types = stageCols.map((c, i): DatasetColumnType => {
    if (columns[i]?.startsWith('_') === true) return 'TEXT';
    return flags.rows[0]?.[i] === true ? 'REAL' : 'TEXT';
  });
  await finishFromStage(h, t.name, stageCols, columns, types, !t.noHeader);
}

/** 本文の表を写す(列の名前と型は読む側〔`numericColumns`〕が決めた物のまま)。 */
async function loadInline(h: DuckDbHandle, t: DataflowWireInlineTable, file: string): Promise<void> {
  if (t.columns.length === 0) throw new Error(`表「${t.name}」に列がありません`);
  if (t.rows.length === 0) {
    // ⚠ 行の無い表も列は持つ(read_csv は空の file を読めない)
    const cols = t.columns.map((c, i) => `${quoteSqlIdent(c)} ${t.types[i] === 'REAL' ? 'DOUBLE' : 'VARCHAR'}`);
    await h.query(`CREATE OR REPLACE TABLE ${quoteSqlIdent(t.name)} (${cols.join(', ')})`);
    return;
  }
  await h.put(file, inlineCsvBytes(t));
  try {
    await h.query(stageSql(file, ','));
  } finally {
    await h.drop(file);
  }
  const head = await h.query(`SELECT * FROM ${STAGE} LIMIT 0`, 0);
  await finishFromStage(h, t.name, head.columns, t.columns, t.types, false);
}

/** Parquet / JSON / NDJSON を写す(列の名前は書いた人が決めた物のまま)。 */
async function loadNative(h: DuckDbHandle, t: DataflowWireAssetTable, file: string): Promise<void> {
  await h.put(file, t.bytes);
  try {
    const from =
      t.format === 'parquet'
        ? `read_parquet(${sqlQuote(file)})`
        : t.format === 'ndjson'
          ? `read_json_auto(${sqlQuote(file)}, format='newline_delimited')`
          : `read_json_auto(${sqlQuote(file)})`;
    await h.query(`CREATE OR REPLACE TABLE ${quoteSqlIdent(t.name)} AS SELECT * FROM ${from}`);
  } finally {
    // 🔴 写し終えた file は直後に外す(失敗した回も)
    await h.drop(file);
  }
}

/** 🔴 依頼の表を全部写し、**外を塞ぐ**。⚠ 塞ぐのは全部を写し切った後に 1 度だけ(塞いだ後は file を読めない)。 */
async function loadAll(h: DuckDbHandle, tables: DataflowEvalRequest['tables']): Promise<void> {
  try {
    for (const [i, t] of tables.entries()) {
      if (t.kind === 'inline') await loadInline(h, t, fileOf(i, 'csv'));
      else if (isDelimitedAssetFormat(t.format)) await loadDelimited(h, t, fileOf(i, t.format), DELIM[t.format]);
      else await loadNative(h, t, fileOf(i, t.format === 'parquet' ? 'parquet' : t.format));
    }
  } finally {
    await h.query(`DROP TABLE IF EXISTS ${STAGE}`).catch(() => undefined);
  }
  await h.query(DUCKDB_SEAL_SQL);
}

/** 🔴 ビューの SQL を 2 つの門に通す(読み取り専用 + DuckDB の語)。@throws 通らなければ理由 */
export function guardViewSql(name: string, sql: string): void {
  const base = checkReadOnlySql(sql);
  if (!base.ok) throw new Error(`ビュー「${name}」: ${base.why}`);
  const duck = checkDuckDbSql(sql);
  if (!duck.ok) throw new Error(`ビュー「${name}」: ${duck.why}`);
}

/** DuckDB での評価の口(`DataflowEngine` に差す形)。 */
export interface DuckDbDataflowRunner {
  run(input: DataflowEvalRequest): Promise<DataflowEvalResult>;
  /** いま畳む(飛んでいる間は何もしない ── `DuckDbLease.release`)。 */
  release(): Promise<void>;
  /** ⚠ test と計測の観測点。 */
  readonly awake: boolean;
}

/**
 * 🔴 **DuckDB の貸し出し 1 つの上に、データフローの評価器を作る**。
 * ⚠ 貸し出しは SQL で調べる画面と**分ける**(`DuckDbRunner.newLease()`)── 画面で作った表を巻き込まない。
 */
export function createDuckDbDataflowRunner(lease: DuckDbLease): DuckDbDataflowRunner {
  return {
    get awake() {
      return lease.awake;
    },
    release: () => lease.release(),
    run: async (input) => {
      const started = Date.now();
      // 🔴 打つ前に門を通す(器を起こす前に断れる物は起こさない)
      for (const v of input.views) guardViewSql(v.name, v.sql);
      const key = await dataflowTablesKey(input.tables);
      const maxRows = Math.max(0, Math.floor(input.limits.maxRows));
      /** 器が起きて、写す / 打つ所まで届いたか(届く前に落ちた = DuckDB を起こせなかった)。 */
      let reached = false;
      let raw: DuckDbRaw;
      try {
        raw = await lease.runWith(
          {
            maxMs: Math.max(input.limits.maxMs, DATAFLOW_DUCKDB_MIN_MS),
            loadMaxMs: DUCKDB_LOAD_MAX_MS,
            maxRows: maxRows + 1,
            data: {
              key,
              load: (h) => {
                reached = true;
                return loadAll(h, input.tables);
              },
            },
          },
          async (h) => {
            reached = true;
            const made: string[] = [];
            try {
              for (const v of input.views) {
                await h.query(`CREATE OR REPLACE VIEW ${quoteSqlIdent(v.name)} AS ${v.sql}`);
                made.push(v.name);
              }
              return await h.query(
                `SELECT * FROM ${quoteSqlIdent(input.target)} LIMIT ${String(maxRows + 1)}`,
                maxRows + 1,
              );
            } finally {
              // 🔴 定めたビューは毎回消す(後に定めた物から ── 上流のビューを先に消すと落ちる)
              for (const name of made.reverse()) {
                await h.query(`DROP VIEW IF EXISTS ${quoteSqlIdent(name)}`).catch(() => undefined);
              }
            }
          },
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // 🔴 器を起こせなかった(写す前に落ちた)= DuckDB が無い。理由を添えて正直に言う
        if (!reached) throw new Error(`${DATAFLOW_DUCKDB_NEEDED}(${msg})`, { cause: e });
        throw e instanceof Error ? e : new Error(msg);
      }
      const table = duckDbTable(raw);
      const truncated = table.rows.length > maxRows;
      const rows = truncated ? table.rows.slice(0, maxRows) : table.rows;
      return {
        columns: table.columns,
        rows,
        columnTypes: columnTypesOf(table.columns, rows),
        truncated,
        ms: Date.now() - started,
        engine: 'duckdb',
      };
    },
  };
}
