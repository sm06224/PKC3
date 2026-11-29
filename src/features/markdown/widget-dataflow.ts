/**
 * 🔴 **Widget Bridge v2 ── ウィジェットが読める「同じノートの名前付きの表とビューの結果」**(v4.2 Phase 2 / PR-5、#2115)。
 *
 * `window.pkcWidget.listViews()` / `readView(name)` / `readDataset(name)` の契約(型・上限・断り文・合図の綴り・
 * 入力の検め・切り詰め)をここに置く。評価そのもの(隔離した `:memory:` SQLite)は adapter の `DataflowEngine`、
 * 箱の中の台本は `widget-bridge.ts` の prelude、配る HTML の親は `export/portable-widget-bridge.ts`。
 *
 * ## 🔴 渡してよい物(ここで決めて、親はそれに従う)
 *
 * - **評価済みの素の結果セットだけ**(`columns` / `rows` / `columnTypes` / `truncated`)── JSON にできる値だけ。
 *   DB の手綱・SQLite の接続・任意の SQL を打つ口・他のノートのデータは**型の上にも無い**。
 * - どのノートの本文を読むかは親が**登録した `(lid, widgetId)`** から決める(箱の名乗りは使わない)。
 * - 箱が渡せるのは**名前 1 つ**だけ(SQL は受け付けない ── 名前は本文の DAG で引き、無ければ断る)。
 *
 * ## `readView` と `readDataset` の違い(仕様の固定)
 *
 * - `readView(name)` ── 名前付きのビュー**とデータセットの両方**を引ける(名前が 1 つの空間なので、どちらでも同じ答え)。
 * - `readDataset(name)` ── **データセットだけ**。ビューの名前を渡すと「ビューです」と断る(取り違えを黙って通さない)。
 *
 * ⚠ pure module ── DOM / `window` / adapter 層を import しない。
 */
import type { NoteDataflowGraph } from '@features/dataflow/types';
import { WIDGET_CONTEXT_MAX_CELL, WIDGET_CONTEXT_MAX_COLS, WIDGET_CONTEXT_MAX_ROWS } from './widget-context';

/** 箱 → 親(一覧 / 読み取り)。`{ type, id: 箱の id, reqId, op: 'list' | 'read', name?, expect? }`。 */
export const WIDGET_DATAFLOW_REQ_MSG_TYPE = 'pkc-widget-dataflow-req';
/** 親 → 箱。`{ type, reqId, result }`(`result` は {@link WidgetDataflowList} か {@link WidgetViewResult})。 */
export const WIDGET_DATAFLOW_RES_MSG_TYPE = 'pkc-widget-dataflow-res';

/** 名前の字数の上限(本文の名前はこれより十分短い ── 箱から長い字を流し込ませない)。 */
export const WIDGET_DATAFLOW_NAME_MAX = 200;

/** 🔴 流量の上限(1 つの箱につき {@link WIDGET_DATAFLOW_RATE_WINDOW_MS} に {@link WIDGET_DATAFLOW_RATE_LIMIT} 回)。 */
export const WIDGET_DATAFLOW_RATE_LIMIT = 10;
export const WIDGET_DATAFLOW_RATE_WINDOW_MS = 1000;

/** 断りの文(画面にそのまま出せる字)。⚠ 綴りの正本はここ ── 箱の台本・配る HTML の親もここから焼く。 */
export const WIDGET_DATAFLOW_ERRORS = {
  rateLimited: '問い合わせが多すぎます。少し待ってからやり直してください',
  badName: '表やビューの名前を文字列で渡してください',
  notDataset: 'はビューです。readView で読んでください',
  noEngine: 'この画面ではビューを評価できません。ノートを読む画面で開いてください',
  notHere: 'この画面ではノートのデータを読めません',
  timeout: '答えが返りませんでした。少し待ってからやり直してください',
  standalone: 'この HTML は PKC3 の外で開いているため、ノートのデータを読めません',
  notExported: 'この書き出しにはビューのデータが含まれていません',
} as const;

export type WidgetDataflowKind = 'dataset' | 'view';

export interface WidgetDataflowItem {
  readonly name: string;
  readonly kind: WidgetDataflowKind;
  /** ビューだけ ── SQL が引いている、このノートのデータセット / ビューの名前。 */
  readonly deps?: string[];
}

export interface WidgetDataflowList {
  readonly items: WidgetDataflowItem[];
  /** 本文の診断の件数(名前の誤り・循環・見つからない参照など。0 なら全部読める)。 */
  readonly diagnosticsCount: number;
}

export type WidgetColumnType = 'REAL' | 'INTEGER' | 'TEXT' | null;
export type WidgetCell = string | number | null;

export interface WidgetViewResultOk {
  readonly ok: true;
  readonly name: string;
  readonly kind: WidgetDataflowKind;
  readonly columns: string[];
  readonly rows: WidgetCell[][];
  readonly columnTypes: WidgetColumnType[];
  /** 行・列・升を上限で切り詰めたか(評価で行の上限に届いたときも `true`)。 */
  readonly truncated: boolean;
}

export interface WidgetViewResultError {
  readonly ok: false;
  readonly error: string;
}

export type WidgetViewResult = WidgetViewResultOk | WidgetViewResultError;

/** 空の一覧(登録の無い箱・本文の読めないとき)。⚠ 呼ぶたびに新しい物を返す。 */
export function emptyWidgetDataflowList(): WidgetDataflowList {
  return { items: [], diagnosticsCount: 0 };
}

/** 断りの答え。 */
export function widgetViewError(error: string): WidgetViewResultError {
  return { ok: false, error };
}

/**
 * 🔴 **本文の DAG から一覧を組む**(SQLite を起動しない)。
 * - データセット(定義順)→ 評価できるビュー(定義順)。⚠ 循環しているビューは一覧に出さない(読めば断られるだけ)。
 * - `diagnosticsCount` は本文の診断の件数(読めない物が在ることを、ツールが正直に出せる)。
 */
export function listWidgetDataflow(graph: NoteDataflowGraph): WidgetDataflowList {
  const items: WidgetDataflowItem[] = [];
  for (const name of graph.datasets.keys()) items.push({ name, kind: 'dataset' });
  const evaluable = new Set(graph.order);
  for (const [name, v] of graph.views) {
    if (!evaluable.has(name)) continue;
    items.push({ name, kind: 'view', deps: [...v.deps] });
  }
  return { items, diagnosticsCount: graph.diagnostics.length };
}

/** 箱へ渡してよい升の値(素の字・有限の数・null だけ)。 */
function cellOf(v: unknown, cut: () => void): WidgetCell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  const s = typeof v === 'string' ? v : String(v);
  if (s.length <= WIDGET_CONTEXT_MAX_CELL) return s;
  cut();
  return s.slice(0, WIDGET_CONTEXT_MAX_CELL);
}

function typeOf(v: unknown): WidgetColumnType {
  return v === 'REAL' || v === 'INTEGER' || v === 'TEXT' ? v : null;
}

/** 評価の素の答え(`DataflowEvalResult` と同じ形の一部 ── features 同士で型を結ばない)。 */
export interface WidgetRawResultSet {
  readonly columns: readonly unknown[];
  readonly rows: readonly (readonly unknown[])[];
  readonly columnTypes?: readonly unknown[];
  readonly truncated?: boolean;
}

/**
 * 🔴 **箱へ渡す結果セットに切り詰める**(行 {@link WIDGET_CONTEXT_MAX_ROWS} / 列 {@link WIDGET_CONTEXT_MAX_COLS} /
 * 升 {@link WIDGET_CONTEXT_MAX_CELL} 字)。1 つでも切ったら `truncated: true`。
 * ⚠ 必ず新しい配列を作る(評価器のキャッシュの物を箱へ渡す経路で書き換えさせない)。
 */
export function clipWidgetViewResult(name: string, kind: WidgetDataflowKind, raw: WidgetRawResultSet): WidgetViewResultOk {
  let truncated = raw.truncated === true;
  const cut = (): void => {
    truncated = true;
  };
  const cols = Array.isArray(raw.columns) ? raw.columns : [];
  if (cols.length > WIDGET_CONTEXT_MAX_COLS) truncated = true;
  const width = Math.min(cols.length, WIDGET_CONTEXT_MAX_COLS);
  const columns = cols.slice(0, width).map((c) => {
    const s = typeof c === 'string' ? c : String(c);
    if (s.length <= WIDGET_CONTEXT_MAX_CELL) return s;
    truncated = true;
    return s.slice(0, WIDGET_CONTEXT_MAX_CELL);
  });
  const types = Array.isArray(raw.columnTypes) ? raw.columnTypes : [];
  const columnTypes = columns.map((_, i) => typeOf(types[i]));
  let srcRows = Array.isArray(raw.rows) ? raw.rows : [];
  if (srcRows.length > WIDGET_CONTEXT_MAX_ROWS) {
    truncated = true;
    srcRows = srcRows.slice(0, WIDGET_CONTEXT_MAX_ROWS);
  }
  const rows = srcRows.map((r) => {
    const row = Array.isArray(r) ? r : [];
    if (row.length > width) truncated = true;
    const out: WidgetCell[] = [];
    for (let i = 0; i < width; i += 1) out.push(cellOf(row[i], cut));
    return out;
  });
  return { ok: true, name, kind, columns, rows, columnTypes, truncated };
}

export type WidgetDataflowRequest =
  | { readonly reqId: number; readonly id: string; readonly op: 'list' }
  | {
      readonly reqId: number;
      readonly id: string;
      readonly op: 'read';
      readonly name: string;
      /** `'dataset'` = `readDataset`(データセットだけ)。省略 = `readView`(どちらでも)。 */
      readonly expect: WidgetDataflowKind | null;
    };

/**
 * 🔴 **箱からの問い合わせを検める**。
 * @returns `null` = 答えようのない合図(型が違う・`reqId` が整数でない・`id` が無い)── 黙って捨てる。
 *   `{ error }` = 答えは返すが断る(名前が字でない・長すぎる・`op` が違う)。
 */
export function parseWidgetDataflowRequest(
  d: Readonly<Record<string, unknown>>,
): WidgetDataflowRequest | { readonly reqId: number; readonly error: string } | null {
  if (d.type !== WIDGET_DATAFLOW_REQ_MSG_TYPE) return null;
  const reqId = d.reqId;
  if (typeof reqId !== 'number' || !Number.isInteger(reqId)) return null;
  if (typeof d.id !== 'string' || d.id === '') return null;
  if (d.op === 'list') return { reqId, id: d.id, op: 'list' };
  if (d.op !== 'read') return { reqId, error: WIDGET_DATAFLOW_ERRORS.badName };
  const name = typeof d.name === 'string' ? d.name.trim() : '';
  if (name === '' || name.length > WIDGET_DATAFLOW_NAME_MAX) return { reqId, error: WIDGET_DATAFLOW_ERRORS.badName };
  const expect = d.expect === 'dataset' ? 'dataset' : d.expect === 'view' ? 'view' : null;
  return { reqId, id: d.id, op: 'read', name, expect };
}

/**
 * 🔴 **流量の門**(箱ごとの時刻の控え `stamps` を書き換える)。窓の中の回数が上限に届いていれば `false`。
 * ⚠ 中身を検める前に数える(壊れた問い合わせを連打されても門で止まる)。
 */
export function allowWidgetDataflowRequest(stamps: number[], now: number): boolean {
  while (stamps.length > 0 && now - (stamps[0] ?? 0) >= WIDGET_DATAFLOW_RATE_WINDOW_MS) stamps.shift();
  if (stamps.length >= WIDGET_DATAFLOW_RATE_LIMIT) return false;
  stamps.push(now);
  return true;
}

/** `readDataset` にビューの名前を渡したときの断り文。 */
export function notDatasetText(name: string): string {
  return `「${name}」${WIDGET_DATAFLOW_ERRORS.notDataset}`;
}

/**
 * 🔴 **書き出した HTML の親が持つ控え(`ctx.views`)から答える**(PR-6 で書き出し時に埋める枠)。
 * ⚠ 配る HTML の親(`portable-widget-bridge.ts`)は ES5 の写しを持つ ── 同じ答えを返すことを test が突き合わせる。
 */
export function answerFromBakedViews(
  views: Readonly<Record<string, WidgetViewResult>> | null | undefined,
  req: WidgetDataflowRequest,
): WidgetDataflowList | WidgetViewResult {
  const has = views !== null && views !== undefined && typeof views === 'object';
  if (req.op === 'list') {
    if (!has) return emptyWidgetDataflowList();
    const items: WidgetDataflowItem[] = [];
    for (const k of Object.keys(views)) {
      const v = views[k];
      if (v && v.ok === true) items.push({ name: k, kind: v.kind });
    }
    return { items, diagnosticsCount: 0 };
  }
  if (!has || !Object.prototype.hasOwnProperty.call(views, req.name)) {
    return widgetViewError(WIDGET_DATAFLOW_ERRORS.notExported);
  }
  const v = views[req.name]!;
  if (v.ok === true && req.expect === 'dataset' && v.kind === 'view') return widgetViewError(notDatasetText(req.name));
  return v;
}
