/**
 * 🔴 **ノートの構造を、AI が読める形にする**(#2119 セクション B ── WebMCP の `pkc_inspect_note` / `pkc_read_note_data`)。
 *
 * AI が画面ではなく**構造とデータ**でノートを理解できるよう、本文から次を取り出す:
 *
 * - 見出し木(`level` / `text` / `line`)
 * - ブロック構成(段落・表・コード・図・グラフ・HTML ツール … の件数と行番号)
 * - データフロー(データセット・SQL ビュー・グラフ・HTML ツール・診断)── **`buildDataflowLineage` をそのまま使う**
 *   (2 本目の読み方を作らない)
 * - グラフの囲みの一覧(`pkc_read_note_data` の `kind: 'chart'` が `chartIndex` で選ぶ)
 *
 * ## 守っていること
 *
 * - ⚠ pure module ── DOM / `window` / Worker / adapter 層を import しない(評価〔SQLite〕は adapter の仕事)。
 * - 🔑 **行番号は 1 始まり**(AI が「12 行目」と人に言える数)。内部の 0 始まり(`FenceSpan` / lineage)から +1 して返す。
 * - ⚠ 本文の字は返さない(見出しの字・名前・SQL・グラフの仕様だけ)── 本文全体は `pkc_read_note` の役目。
 */
import { buildNoteDataflow } from '@features/dataflow/dataflow-dag';
import { buildDataflowLineage } from '@features/dataflow/lineage';
import { foldName } from '@features/dataflow/names';
import type { NoteDataflowGraph, NoteDataset, NoteSqlView } from '@features/dataflow/types';
import { fenceText } from '@features/query/csv-tables';
import { frontmatterLineCount } from '@features/markdown/frontmatter';
import { fenceInfo, quoteLead, splitLines, type FenceSpan } from '@features/markdown/source-blocks';
import { fencesBelowFrontmatter } from '@features/markdown/table-convert';
import { widgetFenceId } from '@features/markdown/widget-state-block';

/** 見出し 1 つ。 */
export interface InspectHeading {
  readonly level: number;
  readonly text: string;
  /** 1 始まり。 */
  readonly line: number;
}

/** ブロックの種類(件数と行番号を持つ)。 */
export type InspectBlockKind =
  | 'paragraph'
  | 'list'
  | 'quote'
  | 'table'
  | 'code'
  | 'sql'
  | 'dataTable'
  | 'diagram'
  | 'chart'
  | 'htmlTool';

export interface InspectBlockSummary {
  readonly count: number;
  /** 各ブロックの開始行(1 始まり)。 */
  readonly lines: readonly number[];
}

/** 図として描く囲みの言語(`markdown-render.ts` の描ける囲みのうち、グラフ・表・HTML を除いた物)。 */
const DIAGRAM_LANGS = new Set(['mermaid', 'svg', 'plotly', '3d']);
const DATA_TABLE_LANGS = new Set(['csv', 'tsv', 'psv']);

/** グラフの囲み 1 つ(`pkc_read_note_data` の `kind: 'chart'` が使う)。 */
export interface ChartFence {
  /** 本文の中のグラフの囲みの通し番号(0 始まり・本文の順)。 */
  readonly index: number;
  /** 1 始まり。 */
  readonly line: number;
  readonly title: string | null;
  readonly type: string | null;
  /** 参照先(`"source": "view:名前"` / `"dataset:名前"` / `"asset:鍵"`)。無ければ `null`(インラインのデータ)。 */
  readonly source:
    | { readonly kind: 'view' | 'dataset'; readonly name: string }
    | { readonly kind: 'asset'; readonly key: string }
    | null;
  /** 仕様の JSON(読めたとき)。⚠ 呼び手が大きさを確かめて返す。 */
  readonly spec: Record<string, unknown> | null;
  /** JSON として読めなかった理由。 */
  readonly parseError: string | null;
}

export interface NoteInspection {
  /** 行番号の数え方(常に 1)。 */
  readonly lineBase: 1;
  readonly lineCount: number;
  readonly headings: readonly InspectHeading[];
  readonly blocks: Readonly<Record<InspectBlockKind, InspectBlockSummary>>;
  readonly dataflow: {
    readonly datasets: ReadonlyArray<{
      readonly name: string;
      readonly kind: string;
      readonly line: number;
      readonly columns?: readonly string[];
      readonly rows?: number;
      readonly assetKey?: string;
    }>;
    readonly views: ReadonlyArray<{
      readonly name: string;
      readonly line: number;
      readonly sql: string;
      readonly deps: readonly string[];
      readonly missingRefs: readonly string[];
      readonly engine?: 'sqlite' | 'duckdb';
      readonly error: string | null;
    }>;
    readonly charts: ReadonlyArray<{
      readonly index: number;
      readonly line: number;
      readonly title: string | null;
      readonly type: string | null;
      readonly source: string | null;
      readonly error: string | null;
    }>;
    readonly htmlTools: ReadonlyArray<{
      readonly name: string;
      readonly line: number;
      readonly reads: readonly string[];
      readonly readsAll: boolean;
      readonly error: string | null;
    }>;
    readonly problems: ReadonlyArray<{ readonly line: number; readonly why: string }>;
  };
}

const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t#]*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const LIST_RE = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s/;
const QUOTE_RE = /^ {0,3}>/;
const COMMENT_RE = /^\s*%%.*%%\s*$/;

function fenceLang(lines: readonly string[], span: FenceSpan): { lang: string; info: string } {
  const raw = lines[span.start] ?? '';
  const lead = quoteLead(raw, span.quote);
  const info = fenceInfo(lead === null ? raw : raw.slice(lead)) ?? '';
  return { lang: (info.split(/\s/)[0] ?? '').toLowerCase(), info };
}

function emptySummary(): { count: number; lines: number[] } {
  return { count: 0, lines: [] };
}

/** 本文の中のグラフの囲み(本文の順)。 */
export function listChartFences(body: string): ChartFence[] {
  const lines = splitLines(body);
  const out: ChartFence[] = [];
  for (const span of fencesBelowFrontmatter(body)) {
    const { lang } = fenceLang(lines, span);
    if (lang !== 'chart') continue;
    const text = fenceText(lines, span);
    let spec: Record<string, unknown> | null = null;
    let parseError: string | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        spec = parsed as Record<string, unknown>;
      } else parseError = 'グラフの仕様が JSON のオブジェクトではありません';
    } catch (e) {
      parseError = `グラフの仕様を JSON として読めません(${e instanceof Error ? e.message : String(e)})`;
    }
    const rawSource = typeof spec?.source === 'string' ? spec.source.trim() : null;
    let source: ChartFence['source'] = null;
    if (rawSource !== null) {
      const m = /^(view|dataset|asset):(.*)$/i.exec(rawSource);
      if (m !== null) {
        const k = (m[1] ?? '').toLowerCase();
        const name = (m[2] ?? '').trim();
        source = k === 'asset' ? { kind: 'asset', key: name } : { kind: k === 'view' ? 'view' : 'dataset', name };
      }
    }
    const title = typeof spec?.title === 'string' ? spec.title : null;
    const type = typeof spec?.type === 'string' ? spec.type : null;
    out.push({ index: out.length, line: span.start + 1, title, type, source, spec, parseError });
  }
  return out;
}

/** 名前でデータセットを探す(大文字・小文字を区別しない ── SQL の名前と同じ空間)。 */
export function findNoteDataset(graph: NoteDataflowGraph, name: string): NoteDataset | null {
  const k = foldName(name.trim());
  for (const d of graph.datasets.values()) if (foldName(d.name) === k) return d;
  return null;
}

/** 名前でビューを探す(同上)。 */
export function findNoteView(graph: NoteDataflowGraph, name: string): NoteSqlView | null {
  const k = foldName(name.trim());
  for (const v of graph.views.values()) if (foldName(v.name) === k) return v;
  return null;
}

/**
 * 🔴 **本文 → 構造**(見出し木・ブロック構成・データフロー)。
 * @param graph 既に組んだ DAG(省略 = ここで組む)
 */
export function inspectNote(body: string, graph?: NoteDataflowGraph): NoteInspection {
  const lines = splitLines(body);
  const fm = frontmatterLineCount(body);
  const spans = fencesBelowFrontmatter(body);
  const inFence = new Uint8Array(lines.length);
  const blocks: Record<InspectBlockKind, { count: number; lines: number[] }> = {
    paragraph: emptySummary(),
    list: emptySummary(),
    quote: emptySummary(),
    table: emptySummary(),
    code: emptySummary(),
    sql: emptySummary(),
    dataTable: emptySummary(),
    diagram: emptySummary(),
    chart: emptySummary(),
    htmlTool: emptySummary(),
  };
  const add = (kind: InspectBlockKind, line0: number): void => {
    blocks[kind].count += 1;
    blocks[kind].lines.push(line0 + 1);
  };
  for (const span of spans) {
    for (let i = span.start; i <= span.end && i < lines.length; i += 1) inFence[i] = 1;
    // ⚠ 引用の中の囲みも数える(行番号は囲みの開き行)
    const { lang, info } = fenceLang(lines, span);
    if (lang === 'chart') add('chart', span.start);
    else if (widgetFenceId(info) !== null || /^(html|react|jsx)(-render|-both)?$/.test(lang)) add('htmlTool', span.start);
    else if (DIAGRAM_LANGS.has(lang)) add('diagram', span.start);
    else if (DATA_TABLE_LANGS.has(lang)) add('dataTable', span.start);
    else if (lang === 'sql') add('sql', span.start);
    else add('code', span.start);
  }

  const headings: InspectHeading[] = [];
  // 前の行がどのブロックの続きか(段落・リスト・引用・表は、続く行を 1 つのブロックとして数える)
  let prev: InspectBlockKind | 'heading' | null = null;
  for (let i = fm; i < lines.length; i += 1) {
    if (inFence[i] === 1) {
      prev = null;
      continue;
    }
    const line = lines[i] ?? '';
    if (line.trim() === '') {
      prev = null;
      continue;
    }
    // ⚠ `%% … %%` のコメント(データセットの名前など)は描かれない ── ブロックに数えない
    if (COMMENT_RE.test(line)) {
      prev = null;
      continue;
    }
    const h = HEADING_RE.exec(line);
    if (h !== null) {
      headings.push({ level: (h[1] ?? '#').length, text: (h[2] ?? '').trim(), line: i + 1 });
      prev = 'heading';
      continue;
    }
    if (prev === 'table' && line.includes('|')) continue;
    if (line.includes('|') && TABLE_SEP_RE.test(lines[i + 1] ?? '') && inFence[i + 1] !== 1) {
      add('table', i);
      prev = 'table';
      i += 1; // 区切りの行
      continue;
    }
    if (QUOTE_RE.test(line)) {
      if (prev !== 'quote') add('quote', i);
      prev = 'quote';
      continue;
    }
    if (LIST_RE.test(line)) {
      if (prev !== 'list') add('list', i);
      prev = 'list';
      continue;
    }
    // リストの続きの字下げ行はリストのうち
    if (prev === 'list' && /^\s{2,}\S/.test(line)) continue;
    if (prev !== 'paragraph' && prev !== 'list' && prev !== 'quote') add('paragraph', i);
    if (prev !== 'list' && prev !== 'quote') prev = 'paragraph';
  }

  // 🔴 データフローは既存の正本(DAG と依存図)を**そのまま**使う
  const g = graph ?? buildNoteDataflow(body);
  const lineage = buildDataflowLineage(body, g);
  const nodeOf = new Map(lineage.nodes.map((n) => [n.id, n] as const));
  const charts = listChartFences(body);
  const chartError = (line1: number): string | null => {
    const n = nodeOf.get(`chart:${String(line1 - 1)}`);
    return n === undefined || n.error === null ? null : n.why.join(' / ') || n.error;
  };
  const datasets = [...g.datasets.values()].map((d) =>
    d.kind === 'asset'
      ? { name: d.name, kind: `asset:${d.format}`, line: d.line + 1, assetKey: d.assetKey }
      : { name: d.name, kind: d.kind, line: d.line + 1, columns: [...d.columns], rows: d.rows.length },
  );
  const views = [...g.views.values()].map((v) => {
    const n = nodeOf.get(`view:${v.name}`);
    return {
      name: v.name,
      line: v.line + 1,
      sql: v.sql,
      deps: [...v.deps],
      missingRefs: [...v.missingRefs],
      ...(n?.engine === undefined ? {} : { engine: n.engine }),
      error: n === undefined || n.error === null ? null : n.why.join(' / ') || n.error,
    };
  });
  const htmlTools = lineage.nodes
    .filter((n) => n.kind === 'html')
    .map((n) => ({
      name: n.name,
      line: n.line + 1,
      reads: lineage.edges
        .filter((e) => e.to === n.id && e.dynamic !== true)
        .map((e) => nodeOf.get(e.from)?.name ?? e.from),
      readsAll: n.readsAll === true,
      error: n.error === null ? null : n.why.join(' / ') || n.error,
    }));
  return {
    lineBase: 1,
    lineCount: lines.length,
    headings,
    blocks,
    dataflow: {
      datasets,
      views,
      charts: charts.map((c) => ({
        index: c.index,
        line: c.line,
        title: c.title,
        type: c.type,
        source:
          c.source === null ? null : c.source.kind === 'asset' ? `asset:${c.source.key}` : [c.source.kind, c.source.name].join(':'),
        error: c.parseError ?? chartError(c.line),
      })),
      htmlTools,
      problems: lineage.problems.map((p) => ({ line: p.line + 1, why: p.why })),
    },
  };
}
