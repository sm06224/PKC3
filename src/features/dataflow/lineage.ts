/**
 * 🔴 **ノート内データフローの依存図(リネージ)**(v4.3 Phase 3 / #2130)。
 *
 * 1 つのノートの本文から、上流(データセット)→ 中流(SQL ビュー)→ 下流(` ```chart ` のグラフ・` ```html ` のツール)
 * までの依存を 1 枚の図にする。3 段に分けた純関数:
 *
 * 1. {@link buildDataflowLineage} ── 本文 → ノードと辺(循環・見つからない名前・評価できない下流を `error` で持つ)
 * 2. {@link layoutDataflowLineage} ── 左 → 右の層状の配置(座標・辺のベジェ曲線・`viewBox`)。決定論的
 * 3. {@link renderDataflowLineageSvg} ── インラインの SVG の字(テーマの色の変数だけを使う)
 *
 * ## 既存の正本を通す
 *
 * - データセットとビューは `buildNoteDataflow`(DAG・循環・診断)を**そのまま**使う(2 本目の読み方を作らない)。
 * - グラフの参照は `"source": "view:名前"` / `"dataset:名前"`(`gpu-chart-spec.ts` と同じ接頭辞)。
 * - ツールの参照は `readView("…")` / `readDataset("…")` / `listViews()`(`widget-dataflow.ts` の口)。
 *   引数が字そのものでない呼び出しと `listViews()` は「全ビュー参照」として描く。
 *
 * ## 定常コスト 0
 *
 * {@link mayHaveDataflow} が本文の字を 1 回なめるだけで「データフローは無い」と言えるノートでは、何も組まない。
 *
 * ⚠ pure module ── DOM / `window` / Worker / adapter 層を import しない(`purity.test.ts`)。
 * ⚠ 行番号はすべて**原文の行番号・0 始まり**(`FenceSpan` と同じ数え方)。
 */
import { fenceText } from '@features/query/csv-tables';
import { fenceInfo, quoteLead, splitLines } from '@features/markdown/source-blocks';
import { fencesBelowFrontmatter } from '@features/markdown/table-convert';
import { widgetFenceId } from '@features/markdown/widget-state-block';
import { buildNoteDataflow } from './dataflow-dag';
import { foldName } from './names';
import {
  DUCKDB_FORECAST_NOTE,
  DUCKDB_FORECAST_REASON_TEXT,
  forecastDataflowEngine,
  type DataflowAssetBytes,
  type DataflowEngineChoice,
} from './engine-select';
import type { NoteDataflowGraph, NoteDataset } from './types';

/** ノードの種類。`missing` = 参照されているがノートのどこにも無い名前。 */
export type LineageNodeKind = 'dataset' | 'view' | 'chart' | 'html' | 'missing';

/** 詰まっている理由。 */
export type LineageErrorKind = 'cycle' | 'blocked' | 'missing' | 'eval';

export interface LineageNode {
  /** 図の中で一意な印(`ds:売上` / `view:月別` / `chart:12` / `html:30` / `missing:売上x`)。 */
  readonly id: string;
  readonly kind: LineageNodeKind;
  /** 表示する名前(データセット・ビューは名前、グラフは題名か「グラフ」、ツールは id か「HTML ツール」)。 */
  readonly name: string;
  /** 種別の札(`表` / `CSV` / `添付 · Parquet` / `ビュー · SQLite` / `グラフ` / `HTML ツール` …)。 */
  readonly badge: string;
  /** 跳ぶ先の原文の行(0 始まり)。`missing` は、その名前を最初に引いている下流の行。 */
  readonly line: number;
  /** ビューの見込みの器(静的な見当。実行の答えが来たら描く側が上書きする)。 */
  readonly engine?: 'sqlite' | 'duckdb';
  /** 🔑 DuckDB の見込みの理由(#2162 §3 の事前予告)。`engine === 'duckdb'` のときだけ在る。 */
  readonly engineReason?: 'format' | 'large';
  /** データセットの行数(本文の中の表だけ)。 */
  readonly rows?: number;
  /** ツールが全ビューを読む(`listViews()` か、名前が字でない呼び出し)。 */
  readonly readsAll?: boolean;
  readonly error: LineageErrorKind | null;
  /** 詰まっている理由の文(画面にそのまま出せる日本語)。 */
  readonly why: readonly string[];
}

export interface LineageEdge {
  readonly from: string;
  readonly to: string;
  readonly error: boolean;
  /** 全ビュー参照の辺(点線で描く)。 */
  readonly dynamic?: boolean;
}

export interface DataflowLineage {
  /** データセット・ビュー・消費先がどれも 0。 */
  readonly empty: boolean;
  readonly nodes: readonly LineageNode[];
  readonly edges: readonly LineageEdge[];
  /** 本文の診断(行の順)── 凡例の下の「エラーの要約」に出す。 */
  readonly problems: readonly { readonly line: number; readonly why: string }[];
  readonly counts: { readonly datasets: number; readonly views: number; readonly consumers: number };
}

const EMPTY: DataflowLineage = {
  empty: true,
  nodes: [],
  edges: [],
  problems: [],
  counts: { datasets: 0, views: 0, consumers: 0 },
};

/**
 * 🔴 **本文にデータフローの印が在りうるか**(定常コスト 0 の門)。
 * ⚠ 多めに `true` を返す向きに倒す(`true` でも組んだ結果が空なら何も出ない)。`false` なら確実に何も無い。
 */
export function mayHaveDataflow(body: string): boolean {
  return /name\s*=|dataset\s*:|view\s*=|\]\(asset:/i.test(body);
}

/** グラフの参照(`"source": "view:名前"`)。⚠ 囲みの JSON が壊れていても参照は拾う(壊れた図こそ繋がりを見たい)。 */
const CHART_SOURCE_RE = /["']?source["']?\s*:\s*["'](view|dataset):([^"'\n]*)["']/i;
const CHART_TITLE_RE = /["']?title["']?\s*:\s*["']([^"'\n]*)["']/;
/** ツールの呼び出し。`readView("売上")` の引数が字そのものなら名前を、ほかは全ビュー参照。 */
const WIDGET_CALL_RE = /\b(readView|readDataset)\s*\(\s*(?:(['"`])([^'"`\n]*)\2\s*\)|[^)]*\))/g;
const WIDGET_LIST_RE = /\blistViews\s*\(/;

/** 名前を短く切る(図の幅に収める ── 全部は `<title>` に)。 */
export function clipLabel(text: string, max = 14): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
}

function datasetBadge(d: NoteDataset): string {
  if (d.kind === 'markdown') return '表';
  if (d.kind === 'asset') {
    const f = d.format === 'ndjson' ? 'NDJSON' : d.format === 'parquet' ? 'Parquet' : d.format.toUpperCase();
    return `添付 · ${f}`;
  }
  return d.kind.toUpperCase();
}

function engineFields(c: DataflowEngineChoice): Pick<LineageNode, 'engine' | 'engineReason'> {
  return c.engine === 'duckdb' ? { engine: 'duckdb', engineReason: c.reason } : { engine: 'sqlite' };
}

interface Consumer {
  readonly kind: 'chart' | 'html';
  readonly line: number;
  readonly name: string;
  readonly refs: readonly { readonly name: string; readonly refKind: 'view' | 'dataset' | 'any' }[];
  readonly readsAll: boolean;
}

/** 下流(グラフ・ツール)を本文から拾う。 */
function collectConsumers(body: string): Consumer[] {
  const lines = splitLines(body);
  const out: Consumer[] = [];
  for (const span of fencesBelowFrontmatter(body)) {
    const raw = lines[span.start] ?? '';
    const lead = quoteLead(raw, span.quote);
    const info = fenceInfo(lead === null ? raw : raw.slice(lead)) ?? '';
    const lang = (info.split(/\s/)[0] ?? '').toLowerCase();
    if (lang === 'chart') {
      const text = fenceText(lines, span);
      const m = CHART_SOURCE_RE.exec(text);
      if (m === null) continue;
      const title = CHART_TITLE_RE.exec(text)?.[1]?.trim();
      out.push({
        kind: 'chart',
        line: span.start,
        name: title !== undefined && title !== '' ? title : 'グラフ',
        refs: [{ name: (m[2] ?? '').trim(), refKind: (m[1] ?? '').toLowerCase() === 'view' ? 'view' : 'dataset' }],
        readsAll: false,
      });
      continue;
    }
    const wid = widgetFenceId(info);
    const isHtml = wid !== null || /^(html|react|jsx)(-render|-both)?$/.test(lang);
    if (!isHtml) continue;
    const text = fenceText(lines, span);
    const refs: { name: string; refKind: 'view' | 'dataset' | 'any' }[] = [];
    let readsAll = WIDGET_LIST_RE.test(text);
    for (const m of text.matchAll(WIDGET_CALL_RE)) {
      const lit = m[3];
      if (lit === undefined) {
        readsAll = true;
        continue;
      }
      const name = lit.trim();
      if (name === '' || refs.some((r) => foldName(r.name) === foldName(name))) continue;
      refs.push({ name, refKind: m[1] === 'readDataset' ? 'dataset' : 'any' });
    }
    if (refs.length === 0 && !readsAll) continue;
    out.push({ kind: 'html', line: span.start, name: wid ?? 'HTML ツール', refs, readsAll });
  }
  return out;
}

/**
 * 🔴 **本文 → 依存図のノードと辺**。
 * @param graph すでに組んだ DAG(同じ本文で `DataflowEngine.graph` が持っている物)。省略 = ここで組む
 */
export function buildDataflowLineage(body: string, graph?: NoteDataflowGraph, assetBytes?: DataflowAssetBytes): DataflowLineage {
  if (graph === undefined && !mayHaveDataflow(body)) return EMPTY;
  const g = graph ?? buildNoteDataflow(body);
  const consumers = collectConsumers(body);
  if (g.datasets.size === 0 && g.views.size === 0 && consumers.length === 0) return EMPTY;

  const nodes: LineageNode[] = [];
  const edges: LineageEdge[] = [];
  const byFold = new Map<string, string>();
  for (const n of g.datasets.keys()) byFold.set(foldName(n), `ds:${n}`);
  for (const n of g.views.keys()) byFold.set(foldName(n), `view:${n}`);

  for (const d of g.datasets.values()) {
    nodes.push({
      id: `ds:${d.name}`,
      kind: 'dataset',
      name: d.name,
      badge: datasetBadge(d),
      line: d.line,
      ...(d.kind === 'asset' ? {} : { rows: d.rows.length }),
      error: null,
      why: [],
    });
  }

  const cyclic = new Set<string>();
  for (const c of g.cycles) for (const n of c) cyclic.add(n);
  const whyOf = (name: string, kinds: readonly string[]): string[] =>
    g.diagnostics.filter((d) => d.name === name && kinds.includes(d.kind)).map((d) => d.why);

  const missing = new Map<string, { name: string; line: number; why: string[] }>();
  const addMissing = (name: string, line: number, why: string): string => {
    const k = foldName(name);
    const hit = missing.get(k);
    if (hit === undefined) missing.set(k, { name, line, why: [why] });
    else if (!hit.why.includes(why)) hit.why.push(why);
    return `missing:${k}`;
  };

  for (const v of g.views.values()) {
    const id = `view:${v.name}`;
    let error: LineageErrorKind | null = null;
    let why: string[] = [];
    if (cyclic.has(v.name)) {
      error = 'cycle';
      why = whyOf(v.name, ['cycle']);
    } else if (g.diagnostics.some((d) => d.kind === 'blocked' && d.name === v.name)) {
      error = 'blocked';
      why = whyOf(v.name, ['blocked']);
    } else if (v.missingRefs.length > 0) {
      error = 'missing';
      why = whyOf(v.name, ['missing-ref']);
    }
    nodes.push({
      id,
      kind: 'view',
      name: v.name,
      badge: '',
      line: v.line,
      ...engineFields(forecastDataflowEngine(g, v.name, assetBytes)),
      error,
      why,
    });
    for (const dep of v.deps) {
      const from = byFold.get(foldName(dep));
      if (from === undefined) continue;
      const loop = cyclic.has(v.name) && cyclic.has(dep);
      edges.push({ from, to: id, error: loop });
    }
    for (const m of v.missingRefs) {
      const from = addMissing(m, v.line, `ビュー「${v.name}」が「${m}」を引いていますが、このノートにありません`);
      edges.push({ from, to: id, error: true });
    }
  }

  const viewIds = [...g.views.keys()].map((n) => `view:${n}`);
  const dsIds = [...g.datasets.keys()].map((n) => `ds:${n}`);
  for (const c of consumers) {
    const id = `${c.kind}:${String(c.line)}`;
    const why: string[] = [];
    let error: LineageErrorKind | null = null;
    const seen = new Set<string>();
    for (const r of c.refs) {
      let from = r.name === '' ? undefined : byFold.get(foldName(r.name));
      // ⚠ `"view:x"` が実はデータセット(またはその逆)でも評価は通る(名前は 1 つの空間)── 辺はそのまま張る
      if (from !== undefined && r.refKind === 'dataset' && c.kind === 'html' && from.startsWith('view:')) {
        error = 'missing';
        why.push(`「${r.name}」はビューです。readView で読んでください`);
      }
      if (from === undefined) {
        const label = r.name === '' ? '(名前が空)' : r.name;
        const msg = `${c.kind === 'chart' ? 'グラフ' : 'ツール'}が引く「${label}」は、このノートにありません`;
        from = addMissing(label, c.line, msg);
        error = 'missing';
        why.push(msg);
      }
      if (seen.has(from)) continue;
      seen.add(from);
      edges.push({ from, to: id, error: from.startsWith('missing:') });
    }
    if (c.readsAll) {
      const all = viewIds.length > 0 ? viewIds : dsIds;
      for (const from of all) {
        if (seen.has(from)) continue;
        seen.add(from);
        edges.push({ from, to: id, error: false, dynamic: true });
      }
    }
    // 🔴 上流が詰まっている(循環・見つからない)ならグラフも描けない ── 理由を引き継ぐ
    if (error === null) {
      for (const from of seen) {
        const up = nodes.find((n) => n.id === from);
        if (up !== undefined && up.error !== null && c.kind === 'chart') {
          error = 'blocked';
          why.push(`上流の「${up.name}」が評価できないため、このグラフは描けません`);
        }
      }
    }
    nodes.push({
      id,
      kind: c.kind,
      name: c.name,
      badge: c.kind === 'chart' ? 'グラフ' : 'HTML ツール',
      line: c.line,
      ...(c.readsAll ? { readsAll: true } : {}),
      error,
      why,
    });
  }

  for (const [k, m] of missing) {
    nodes.push({
      id: `missing:${k}`,
      kind: 'missing',
      name: m.name,
      badge: '見つからない名前',
      line: m.line,
      error: 'missing',
      why: m.why,
    });
  }

  const problems: { line: number; why: string }[] = g.diagnostics.map((d) => ({ line: d.line, why: d.why }));
  for (const n of nodes) {
    if ((n.kind === 'chart' || n.kind === 'html') && n.error !== null) {
      for (const w of n.why) problems.push({ line: n.line, why: w });
    }
  }
  problems.sort((a, b) => a.line - b.line);
  return {
    empty: false,
    nodes,
    edges,
    problems,
    counts: { datasets: g.datasets.size, views: g.views.size, consumers: consumers.length },
  };
}

// ── 配置 ──────────────────────────────────────────────────────────────

/** 配置の寸法(CSS px。⚠ 変えたら layout の test の座標も変わる)。 */
export const LINEAGE_GEOMETRY = {
  nodeWidth: 176,
  nodeHeight: 56,
  columnGap: 64,
  rowGap: 20,
  pad: 12,
} as const;

export interface PlacedNode extends LineageNode {
  readonly layer: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PlacedEdge extends LineageEdge {
  /** SVG の `path` の `d`(滑らかなベジェ曲線)。 */
  readonly d: string;
}

export interface DataflowLineageLayout {
  readonly nodes: readonly PlacedNode[];
  readonly edges: readonly PlacedEdge[];
  readonly width: number;
  readonly height: number;
  readonly viewBox: string;
  readonly layers: number;
}

/**
 * 🔴 **左 → 右の層状の配置**。層 0 = データセット(と見つからない名前)、層 1〜k = ビューの深さ、最終層 = グラフ・ツール。
 * ⚠ 循環していても止まる(深さは「いま辿っている途中の名前」を 0 と数える)。同じ入力なら同じ座標。
 */
export function layoutDataflowLineage(lineage: DataflowLineage): DataflowLineageLayout {
  const G = LINEAGE_GEOMETRY;
  if (lineage.nodes.length === 0) {
    return { nodes: [], edges: [], width: 0, height: 0, viewBox: '0 0 0 0', layers: 0 };
  }
  const byId = new Map(lineage.nodes.map((n) => [n.id, n]));
  const preds = new Map<string, string[]>();
  for (const e of lineage.edges) preds.set(e.to, [...(preds.get(e.to) ?? []), e.from]);

  // ビューの深さ(循環は「辿っている途中」を 0 と数えて断ち切る)
  const depth = new Map<string, number>();
  const onPath = new Set<string>();
  const viewDepth = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (onPath.has(id)) return 0;
    onPath.add(id);
    let d = 1;
    for (const p of preds.get(id) ?? []) {
      if (byId.get(p)?.kind === 'view') d = Math.max(d, viewDepth(p) + 1);
    }
    onPath.delete(id);
    depth.set(id, d);
    return d;
  };
  let maxView = 0;
  for (const n of lineage.nodes) if (n.kind === 'view') maxView = Math.max(maxView, viewDepth(n.id));
  const layerOf = (n: LineageNode): number =>
    n.kind === 'dataset' || n.kind === 'missing' ? 0 : n.kind === 'view' ? viewDepth(n.id) : maxView + 1;

  const layers: LineageNode[][] = [];
  for (const n of lineage.nodes) {
    const l = layerOf(n);
    while (layers.length <= l) layers.push([]);
    layers[l]!.push(n);
  }
  // 空の層は詰める(ビューが無いノートでは 0 → 2 にならないように)
  const compact = layers.filter((l) => l.length > 0);
  // 並べ方: 層 0 は行の順、以降は上流の位置の平均(同点は行の順)── 辺の交差を減らす
  const rank = new Map<string, number>();
  compact.forEach((col, li) => {
    if (li === 0) col.sort((a, b) => a.line - b.line || a.id.localeCompare(b.id));
    else {
      const bary = (n: LineageNode): number => {
        const ps = (preds.get(n.id) ?? []).map((p) => rank.get(p)).filter((r): r is number => r !== undefined);
        return ps.length === 0 ? Number.MAX_SAFE_INTEGER : ps.reduce((s, r) => s + r, 0) / ps.length;
      };
      col.sort((a, b) => bary(a) - bary(b) || a.line - b.line || a.id.localeCompare(b.id));
    }
    col.forEach((n, i) => rank.set(n.id, i));
  });

  const tallest = Math.max(...compact.map((c) => c.length));
  const colHeight = (k: number): number => k * G.nodeHeight + (k - 1) * G.rowGap;
  const height = G.pad * 2 + colHeight(tallest);
  const width = G.pad * 2 + compact.length * G.nodeWidth + (compact.length - 1) * G.columnGap;
  const placed = new Map<string, PlacedNode>();
  compact.forEach((col, li) => {
    const top = G.pad + (colHeight(tallest) - colHeight(col.length)) / 2;
    col.forEach((n, i) => {
      placed.set(n.id, {
        ...n,
        layer: li,
        x: G.pad + li * (G.nodeWidth + G.columnGap),
        y: top + i * (G.nodeHeight + G.rowGap),
        width: G.nodeWidth,
        height: G.nodeHeight,
      });
    });
  });

  const r = (v: number): string => String(Math.round(v * 10) / 10);
  /** 層ごとのノード(上から順)。 */
  const columns: PlacedNode[][] = compact.map((col) => col.map((n) => placed.get(n.id)!));
  /** その層で `want` にいちばん近い、ノードの無い高さ(ノードの間・上・下)。 */
  const gapNear = (col: readonly PlacedNode[], want: number): number => {
    if (col.length === 0) return want;
    const free: number[] = [col[0]!.y - G.rowGap / 2];
    for (let i = 0; i + 1 < col.length; i += 1) free.push((col[i]!.y + col[i]!.height + col[i + 1]!.y) / 2);
    const last = col[col.length - 1]!;
    free.push(last.y + last.height + G.rowGap / 2);
    // 既に空いている高さ(ノードに掛からない)ならそのまま
    if (col.every((n) => want < n.y - 2 || want > n.y + n.height + 2)) return want;
    return free.reduce((best, y) => (Math.abs(y - want) < Math.abs(best - want) ? y : best), free[0]!);
  };
  const edges: PlacedEdge[] = [];
  for (const e of lineage.edges) {
    const a = placed.get(e.from);
    const b = placed.get(e.to);
    if (a === undefined || b === undefined) continue;
    let d: string;
    if (a.id === b.id) {
      // 自分自身を引く ── 右肩から上を回って左肩へ
      const x1 = a.x + a.width;
      const y1 = a.y + a.height * 0.35;
      const x2 = a.x;
      const y2 = a.y + a.height * 0.35;
      d = `M${r(x1)} ${r(y1)} C${r(x1 + 28)} ${r(a.y - 26)} ${r(x2 - 28)} ${r(a.y - 26)} ${r(x2)} ${r(y2)}`;
    } else if (b.layer > a.layer) {
      const x1 = a.x + a.width;
      const y1 = a.y + a.height / 2;
      const x2 = b.x;
      const y2 = b.y + b.height / 2;
      // 🔴 層をまたぐ辺は、間の層ではノードの隙間を通す(ノードの上を横切らない)
      const pts: Array<[number, number]> = [[x1, y1]];
      for (let li = a.layer + 1; li < b.layer; li += 1) {
        const colX = G.pad + li * (G.nodeWidth + G.columnGap);
        const want = y1 + ((y2 - y1) * (li - a.layer)) / (b.layer - a.layer);
        const y = gapNear(columns[li] ?? [], want);
        pts.push([colX, y], [colX + G.nodeWidth, y]);
      }
      pts.push([x2, y2]);
      let path = `M${r(x1)} ${r(y1)}`;
      for (let i = 1; i < pts.length; i += 1) {
        const [px, py] = pts[i - 1]!;
        const [qx, qy] = pts[i]!;
        if (i % 2 === 0 && i < pts.length - 1) {
          // 層の中は水平に抜ける
          path += ` L${r(qx)} ${r(qy)}`;
          continue;
        }
        const dx = Math.max(24, (qx - px) / 2);
        path += ` C${r(px + dx)} ${r(py)} ${r(qx - dx)} ${r(qy)} ${r(qx)} ${r(qy)}`;
      }
      d = path;
    } else {
      // 逆向き・同じ層(循環)── 下側を回り込む
      const x1 = a.x + a.width / 2;
      const y1 = a.y + a.height;
      const x2 = b.x + b.width / 2;
      const y2 = b.y + b.height;
      const dip = Math.max(y1, y2) + 30;
      d = `M${r(x1)} ${r(y1)} C${r(x1)} ${r(dip)} ${r(x2)} ${r(dip)} ${r(x2)} ${r(y2)}`;
    }
    edges.push({ ...e, d });
  }
  // 回り込む辺のぶん下に余白(⚠ 循環が在るときだけ)
  const extra = edges.some((e) => {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    return a.id !== b.id && b.layer <= a.layer;
  })
    ? 34
    : 0;
  const top = lineage.edges.some((e) => e.from === e.to) ? 24 : 0;
  const h = height + extra + top;
  return {
    nodes: [...placed.values()],
    edges,
    width,
    height: h,
    viewBox: `0 ${String(-top)} ${String(width)} ${String(h)}`,
    layers: compact.length,
  };
}

// ── SVG ──────────────────────────────────────────────────────────────

/** 実行時に分かった、ビュー・データセットの評価の答え(名前 → 状態)。 */
export type LineageRuntimeStatus = ReadonlyMap<
  string,
  | { readonly ok: true; readonly rows: number; readonly truncated: boolean; readonly engine: 'sqlite' | 'duckdb' }
  | { readonly ok: false; readonly error: string }
>;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
}

const ERROR_TEXT: Record<LineageErrorKind, string> = {
  cycle: '循環参照',
  blocked: '上流が評価できません',
  missing: '見つからない名前',
  eval: '評価エラー',
};

/** ノードの札と下の状態文(実行の答えを反映した後)。 */
export function lineageNodeText(
  n: LineageNode,
  runtime?: LineageRuntimeStatus,
): { badge: string; status: string; error: LineageErrorKind | null; why: readonly string[] } {
  const rt = n.kind === 'view' || n.kind === 'dataset' ? runtime?.get(n.name) : undefined;
  let error = n.error;
  let why = n.why;
  let badge = n.badge;
  let status = '';
  if (n.kind === 'view') {
    const engine = rt !== undefined && rt.ok ? rt.engine : (n.engine ?? 'sqlite');
    badge = `ビュー · ${engine === 'duckdb' ? 'DuckDB' : 'SQLite'}`;
  }
  if (rt !== undefined && error === null) {
    if (rt.ok) status = `${String(rt.rows)}${rt.truncated ? '+' : ''} 行`;
    else {
      error = 'eval';
      why = [rt.error];
    }
  }
  if (status === '' && n.rows !== undefined) status = `${String(n.rows)} 行`;
  // 🔑 評価の前の事前予告(#2162 §3)── 答えが来る前だけ、DuckDB の見込みを状態の行と理由に出す
  if (n.kind === 'view' && n.engineReason !== undefined && rt === undefined) {
    if (status === '') status = 'DuckDB 予定';
    why = [...why, `${DUCKDB_FORECAST_NOTE}: ${DUCKDB_FORECAST_REASON_TEXT[n.engineReason]}`];
  }
  if (n.kind === 'html' && n.readsAll === true) status = '全ビュー参照';
  if (error !== null) status = n.kind === 'missing' ? 'このノートに定義がありません' : ERROR_TEXT[error];
  return { badge, status, error, why };
}

/**
 * 🔴 **配置 → インラインの SVG の字**。色はテーマの変数(`--surface` / `--border` / `--fg` / `--muted` /
 * `--accent` / `--danger`)だけ。ノードは `tabindex="0"` / `role="button"` で、押す先の行を `data-pkc-lineage-line` に持つ。
 */
export function renderDataflowLineageSvg(
  layout: DataflowLineageLayout,
  runtime?: LineageRuntimeStatus,
  /** 矢じりの id の接頭辞(同じ文書に図を 2 つ並べるとき、id を重ねない)。 */
  idPrefix = 'pkc-lineage',
): string {
  const mk = esc(idPrefix.replace(/[^A-Za-z0-9_-]/g, ''));
  const texts = new Map(layout.nodes.map((n) => [n.id, lineageNodeText(n, runtime)]));
  const failed = new Set(layout.nodes.filter((n) => texts.get(n.id)!.error !== null).map((n) => n.id));
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" class="pkc-lineage-svg" data-pkc-lineage-svg="" viewBox="${layout.viewBox}" width="${String(layout.width)}" height="${String(layout.height)}" role="group" aria-label="データフロー図">`,
  );
  parts.push(
    `<defs><marker id="${mk}-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--muted)"/></marker><marker id="${mk}-arrow-bad" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--danger)"/></marker></defs>`,
  );
  for (const e of layout.edges) {
    // 🔴 「評価エラー」は下流へ流れる辺も赤くする(どこで詰まっているかを線で追える)
    const bad = e.error || failed.has(e.from);
    parts.push(
      `<path class="pkc-lineage-edge" data-pkc-lineage-edge="${esc(`${e.from}>${e.to}`)}"${bad ? ' data-pkc-lineage-error=""' : ''}${e.dynamic === true ? ' data-pkc-lineage-dynamic=""' : ''} d="${e.d}" fill="none" stroke="${bad ? 'var(--danger)' : 'var(--muted)'}" stroke-width="${bad ? '2' : '1.5'}"${e.dynamic === true ? ' stroke-dasharray="4 3"' : ''} marker-end="url(#${mk}-arrow${bad ? '-bad' : ''})"/>`,
    );
  }
  for (const n of layout.nodes) {
    const t = texts.get(n.id)!;
    const bad = t.error !== null;
    const title = [`${t.badge}「${n.name}」`, `${String(n.line + 1)} 行目`, ...t.why].join('\n');
    const aria = `${t.badge} ${n.name}${t.status === '' ? '' : ` ${t.status}`}。押すと本文の該当箇所へ移動します`;
    parts.push(
      `<g class="pkc-lineage-node" tabindex="0" role="button" aria-label="${esc(aria)}" data-pkc-lineage-node="${esc(n.id)}" data-pkc-lineage-kind="${n.kind}" data-pkc-lineage-line="${String(n.line)}"${bad ? ` data-pkc-lineage-error="${t.error!}"` : ''} transform="translate(${String(n.x)} ${String(n.y)})">`,
    );
    parts.push(`<title>${esc(title)}</title>`);
    parts.push(
      `<rect class="pkc-lineage-box" width="${String(n.width)}" height="${String(n.height)}" rx="8" fill="var(--surface)" stroke="${bad ? 'var(--danger)' : n.kind === 'view' ? 'var(--accent)' : 'var(--border)'}" stroke-width="${bad ? '2' : '1'}"${n.kind === 'missing' ? ' stroke-dasharray="5 3"' : ''}/>`,
    );
    parts.push(
      `<text x="10" y="18" font-size="11" fill="${bad ? 'var(--danger)' : 'var(--muted)'}">${esc(clipLabel(t.badge, 18))}</text>`,
    );
    parts.push(`<text x="10" y="36" font-size="13" font-weight="600" fill="var(--fg)">${esc(clipLabel(n.name))}</text>`);
    if (t.status !== '') {
      parts.push(
        `<text x="10" y="50" font-size="10" fill="${bad ? 'var(--danger)' : 'var(--muted)'}">${esc(clipLabel(t.status, 22))}</text>`,
      );
    }
    parts.push('</g>');
  }
  parts.push('</svg>');
  return parts.join('');
}
