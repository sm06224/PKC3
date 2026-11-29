/**
 * 🔴 **配る形(閲覧用 HTML・配布パッケージ)へ、ノート内データフローを焼く口**(v4.2 Phase 3 / PR-6、#2115)。
 *
 * 配る HTML には SQLite / DuckDB を 1 バイトも載せない。書き出す**その時点**に、アプリの評価器
 * (adapter の `DataflowEngine` → `evaluateNoteDataflowTarget`)で答えを出し、結果だけを焼く:
 *
 * - ` ```sql view= ` の枠 → 状態の 1 行と静的な表(`bakeSqlViews`)
 * - ウィジェットの `readView` / `readDataset` → `ctx.views`(評価済みの結果セット。{@link buildPortableViews})
 * - `"source": "view:…"` のグラフ → PNG(`figure-bake.ts` が本文を添えて産出器へ渡す)
 *
 * ⚠ pure module ── 評価器そのものは型の上にも持たない(呼び手が渡す {@link PortableDataflow} だけ)。
 */
import { buildNoteDataflow } from '@features/dataflow/dataflow-dag';
import {
  clipWidgetViewResult,
  listWidgetDataflow,
  widgetViewError,
  type WidgetDataflowKind,
  type WidgetViewResult,
} from '../markdown/widget-dataflow';
import type { SqlViewEvalAnswer } from '../markdown/sql-embed';

/** 評価の答え(`DataflowTargetResult` と同じ形の一部)。 */
export type PortableDataflowAnswer =
  | (Extract<SqlViewEvalAnswer, { ok: true }> & {
      readonly target: string;
      readonly targetKind: WidgetDataflowKind;
      readonly answer: { readonly columnTypes?: ReadonlyArray<'REAL' | 'INTEGER' | 'TEXT' | null> };
    })
  | Extract<SqlViewEvalAnswer, { ok: false }>;

/**
 * 書き出し 1 回ぶんの評価器(呼び手 = adapter が作り、書き出しの終わりに `finally` で手放す)。
 * @param use `'view'` = 本文の ` ```sql view= ` の上限 / `'widget'` = ウィジェットへ渡す上限(行は箱の上限 + 1)
 */
export interface PortableDataflow {
  evaluate(body: string, name: string, use: 'view' | 'widget'): Promise<PortableDataflowAnswer>;
}

/**
 * 🔴 **1 ノートの `ctx.views` の大きさの天井**(JSON の UTF-8 バイト数)。配る HTML を肥らせない。
 * ⚠ 超えた物は黙って落とさず、{@link PORTABLE_VIEW_TOO_LARGE} の断りとして入れる(ウィジェットが理由を出せる)。
 */
export const PORTABLE_VIEWS_MAX_BYTES = 1_500_000;
/** 天井を超えたビューの断り文。 */
export const PORTABLE_VIEW_TOO_LARGE = 'データが大きすぎるため、この書き出しには含めていません';

/** 焼いた `ctx.views`(名前 → 評価済みの結果、または断り)。 */
export type PortableViews = Record<string, WidgetViewResult>;

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/**
 * 🔴 **ウィジェットへ渡す `ctx.views` を組む**。
 * @returns 本文に名前付きの表もビューも無ければ `null`(評価器を 1 度も呼ばない ── `ctx` は 1 バイトも変わらない)
 */
export async function buildPortableViews(
  body: string,
  dataflow: PortableDataflow,
  maxBytes: number = PORTABLE_VIEWS_MAX_BYTES,
): Promise<PortableViews | null> {
  const graph = buildNoteDataflow(body);
  if (graph.datasets.size === 0 && graph.views.size === 0) return null;
  const { items } = listWidgetDataflow(graph);
  const out: PortableViews = {};
  let used = 2; // `{}`
  for (const item of items) {
    // ⚠ 写し先の形を変えさせない鍵は焼かない
    if (item.name === '__proto__' || item.name === 'constructor' || item.name === 'prototype') continue;
    let res: WidgetViewResult;
    try {
      const r = await dataflow.evaluate(body, item.name, 'widget');
      res = r.ok ? clipWidgetViewResult(r.target, r.targetKind, r.answer) : widgetViewError(r.error);
    } catch (e) {
      res = widgetViewError(e instanceof Error ? e.message : String(e));
    }
    // 🔑 名前 + `:` + `,` の分も数える
    const cost = (r: WidgetViewResult): number => utf8Bytes(JSON.stringify(r)) + utf8Bytes(JSON.stringify(item.name)) + 2;
    if (res.ok && used + cost(res) > maxBytes) res = widgetViewError(PORTABLE_VIEW_TOO_LARGE);
    used += cost(res);
    out[item.name] = res;
  }
  return out;
}
