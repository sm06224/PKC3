/**
 * 🔴 **データフロー図(リネージ)の純関数**(v4.3 Phase 3 / #2130)。
 *
 * 守る主張:
 * 1. データセット → 多段のビュー → グラフ / HTML ツールまでのノードと辺を拾う(種別の札・行番号つき)
 * 2. 循環・見つからない名前は `error` のノードと辺になり、下流のグラフにも理由が届く
 * 3. `listViews()` と名前が字でない呼び出しは「全ビュー参照」(点線の辺)
 * 4. 配置は左 → 右の層(データセット < ビューの深さ < 消費先)で、同じ層のノードは重ならない。決定論的
 * 5. データフローの無い本文は即座に空(DAG も組まない)
 * 6. SVG はテーマの変数だけで色を付け、押せるノードと本文の字のエスケープを持つ
 */
import { describe, expect, it } from 'vitest';
import {
  LINEAGE_GEOMETRY,
  buildDataflowLineage,
  layoutDataflowLineage,
  lineageNodeText,
  mayHaveDataflow,
  renderDataflowLineageSvg,
  type DataflowLineageLayout,
} from '../../../src/features/dataflow';
import { sampleById } from '../../../src/features/snippet/sample-templates';
import { widgetTemplateBlock, WIDGET_TEMPLATES } from '../../../src/features/markdown/widget-templates';

const F = '```';
const body = (...lines: string[]): string => lines.join('\n');
const view = (name: string, sql: string): string[] => [`${F}sql view=${name}`, sql, F];
const csv = (name: string, ...rows: string[]): string[] => [`${F}csv name=${name}`, ...rows, F];
const chart = (src: string, title?: string): string[] => [
  `${F}chart`,
  `{ "source": "${src}"${title === undefined ? '' : `, "title": "${title}"`} }`,
  F,
];
const html = (id: string, script: string): string[] => [`${F}html id="${id}"`, `<script>${script}</script>`, F];

const MULTI = body(
  '# 多段',
  ...csv('売上', '月,金額', '1,10', '2,20'),
  '',
  '%% dataset: 目標 %%',
  '| 月 | 目標 |',
  '|---|---|',
  '| 1 | 15 |',
  '',
  ...view('月別', 'SELECT 月, sum(金額) AS 合計 FROM 売上 GROUP BY 月'),
  ...view('比較', 'SELECT m.月, m.合計, t.目標 FROM 月別 m JOIN 目標 t ON m.月 = t.月'),
  ...view('要約', 'SELECT count(*) AS 件数 FROM 比較'),
  ...chart('view:要約', '件数の推移'),
  ...chart('dataset:売上'),
  ...html('w1', 'pkcWidget.readView("比較"); pkcWidget.readDataset(\'目標\')'),
);

const ids = (l: { nodes: readonly { id: string }[] }): string[] => l.nodes.map((n) => n.id);
const edge = (l: { edges: readonly { from: string; to: string }[] }): string[] => l.edges.map((e) => `${e.from}>${e.to}`);

function overlaps(layout: DataflowLineageLayout): boolean {
  const ns = layout.nodes;
  for (let i = 0; i < ns.length; i += 1) {
    for (let j = i + 1; j < ns.length; j += 1) {
      const a = ns[i]!;
      const b = ns[j]!;
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) return true;
    }
  }
  return false;
}

describe('buildDataflowLineage', () => {
  it('データセット → 多段ビュー → グラフ / ツールを拾う', () => {
    const l = buildDataflowLineage(MULTI);
    expect(l.empty).toBe(false);
    expect(ids(l)).toEqual([
      'ds:売上',
      'ds:目標',
      'view:月別',
      'view:比較',
      'view:要約',
      `chart:${String(MULTI.split('\n').findIndex((s) => s === `${F}chart`))}`,
      expect.stringMatching(/^chart:\d+$/),
      expect.stringMatching(/^html:\d+$/),
    ]);
    expect(edge(l)).toEqual(
      expect.arrayContaining([
        'ds:売上>view:月別',
        'view:月別>view:比較',
        'ds:目標>view:比較',
        'view:比較>view:要約',
        expect.stringMatching(/^view:要約>chart:\d+$/),
        expect.stringMatching(/^ds:売上>chart:\d+$/),
        expect.stringMatching(/^view:比較>html:\d+$/),
        expect.stringMatching(/^ds:目標>html:\d+$/),
      ]),
    );
    const badges = Object.fromEntries(l.nodes.map((n) => [n.id, n.badge]));
    expect(badges['ds:売上']).toBe('CSV');
    expect(badges['ds:目標']).toBe('表');
    const ch = l.nodes.find((n) => n.kind === 'chart')!;
    expect(ch.name).toBe('件数の推移');
    expect(ch.line).toBe(MULTI.split('\n').findIndex((s) => s === `${F}chart`));
    expect(l.nodes.find((n) => n.kind === 'html')!.name).toBe('w1');
    expect(l.nodes.every((n) => n.error === null)).toBe(true);
    expect(l.counts).toEqual({ datasets: 2, views: 3, consumers: 3 });
    // 行番号は原文の 0 始まり(sql の開き行)
    expect(l.nodes.find((n) => n.id === 'view:月別')!.line).toBe(MULTI.split('\n').indexOf(`${F}sql view=月別`));
  });

  it('循環は error の辺とノード(下流のグラフにも理由が届く)', () => {
    const b = body(
      ...csv('t', 'a', '1'),
      ...view('甲', 'SELECT * FROM 乙'),
      ...view('乙', 'SELECT * FROM 甲'),
      ...chart('view:甲'),
    );
    const l = buildDataflowLineage(b);
    const byId = new Map(l.nodes.map((n) => [n.id, n]));
    expect(byId.get('view:甲')!.error).toBe('cycle');
    expect(byId.get('view:乙')!.error).toBe('cycle');
    expect(byId.get('view:甲')!.why.join('')).toContain('循環');
    expect(l.edges.filter((e) => e.error).map((e) => `${e.from}>${e.to}`).sort()).toEqual(
      ['view:乙>view:甲', 'view:甲>view:乙'].sort(),
    );
    const c = l.nodes.find((n) => n.kind === 'chart')!;
    expect(c.error).toBe('blocked');
    expect(c.why[0]).toContain('甲');
    // 配置が止まり、座標が有限
    const lay = layoutDataflowLineage(l);
    expect(lay.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
    expect(overlaps(lay)).toBe(false);
  });

  it('自分自身を引くビューも止まる', () => {
    const l = buildDataflowLineage(body(...csv('t', 'a', '1'), ...view('自分', 'SELECT * FROM 自分 JOIN t')));
    const lay = layoutDataflowLineage(l);
    expect(l.nodes.find((n) => n.id === 'view:自分')!.error).toBe('cycle');
    expect(lay.edges.some((e) => e.from === e.to)).toBe(true);
  });

  it('見つからない名前はノードになり、跳ぶ先は引いている下流の行', () => {
    const b = body(
      ...csv('売上', 'a', '1'),
      ...view('集計', 'SELECT * FROM 売上x'),
      '',
      ...chart('view:無い'),
    );
    const l = buildDataflowLineage(b);
    const miss = l.nodes.filter((n) => n.kind === 'missing');
    expect(miss.map((n) => n.name).sort()).toEqual(['売上x', '無い'].sort());
    const lines = b.split('\n');
    expect(miss.find((n) => n.name === '売上x')!.line).toBe(lines.indexOf(`${F}sql view=集計`));
    expect(miss.find((n) => n.name === '無い')!.line).toBe(lines.indexOf(`${F}chart`));
    expect(l.nodes.find((n) => n.id === 'view:集計')!.error).toBe('missing');
    expect(l.nodes.find((n) => n.kind === 'chart')!.error).toBe('missing');
    expect(l.edges.filter((e) => e.from.startsWith('missing:')).every((e) => e.error)).toBe(true);
    expect(l.problems.length).toBeGreaterThanOrEqual(2);
  });

  it('listViews と名前が字でない呼び出しは全ビュー参照(点線)', () => {
    const b = body(
      ...csv('t', 'a', '1'),
      ...view('v1', 'SELECT * FROM t'),
      ...view('v2', 'SELECT * FROM t'),
      ...html('x', 'pkcWidget.listViews().then(()=>{})'),
      ...html('y', 'pkcWidget.readView(name)'),
    );
    const l = buildDataflowLineage(b);
    const tools = l.nodes.filter((n) => n.kind === 'html');
    expect(tools.map((n) => n.readsAll)).toEqual([true, true]);
    const dyn = l.edges.filter((e) => e.dynamic === true).map((e) => `${e.from}>${e.to.slice(0, 5)}`);
    expect(dyn.sort()).toEqual(['view:v1>html:', 'view:v1>html:', 'view:v2>html:', 'view:v2>html:']);
    expect(lineageNodeText(tools[0]!).status).toBe('全ビュー参照');
  });

  it('readDataset にビューの名前を渡したツールは誤りとして示す', () => {
    const l = buildDataflowLineage(
      body(...csv('t', 'a', '1'), ...view('v', 'SELECT * FROM t'), ...html('z', 'pkcWidget.readDataset("v")')),
    );
    const t = l.nodes.find((n) => n.kind === 'html')!;
    expect(t.error).toBe('missing');
    expect(t.why[0]).toContain('readView');
  });

  it('データフローの無い本文は空(DAG を組まない門も効く)', () => {
    const plain = body('# 普通のノート', '', '本文だけ。', '', `${F}js`, 'const a = 1;', F, '| a | b |', '|---|---|', '| 1 | 2 |');
    expect(mayHaveDataflow(plain)).toBe(false);
    const l = buildDataflowLineage(plain);
    expect(l.empty).toBe(true);
    expect(l.nodes).toEqual([]);
    expect(layoutDataflowLineage(l).nodes).toEqual([]);
    // 門を通っても(名前の無い csv)空
    const unnamed = body(`${F}csv`, 'a,b', '1,2', F, 'name=x という字だけ');
    expect(mayHaveDataflow(unnamed)).toBe(true);
    expect(buildDataflowLineage(unnamed).empty).toBe(true);
  });

  it('データセット・ビューを名乗る記法は、どれも門(mayHaveDataflow)を通る(図のボタンが出ないまま評価だけ動かない)', () => {
    const forms = [
      body(...csv('a', 'x', '1')),
      body(`${F}tsv name=a`, 'x', '1', F),
      body(`${F}psv name=a`, 'x', '1', F),
      body('%% dataset: a %%', '| x |', '|---|', '| 1 |'),
      body('%% name=a %%', '| x |', '|---|', '| 1 |'),
      body('<!-- dataset: a -->', '| x |', '|---|', '| 1 |'),
      body('<!-- name=a -->', '| x |', '|---|', '| 1 |'),
      body('<!-- dataset: a=asset:ast-1 -->'),
      body('[売上.csv](asset:ast-1)'),
      body('[天気.parquet](asset:ast-2)'),
      body(`${F}parquet name=a asset:ast-3`, F),
      body(...view('v', 'SELECT 1 AS x')),
    ];
    for (const f of forms) {
      expect(mayHaveDataflow(f), f).toBe(true);
      const l = buildDataflowLineage(f);
      expect(l.counts.datasets + l.counts.views, f).toBeGreaterThan(0);
    }
  });

  it('表 1 つだけのノートでもノード 1 つで描ける', () => {
    const l = buildDataflowLineage(body(...csv('売上', '月,金額', '1,10')));
    expect(ids(l)).toEqual(['ds:売上']);
    expect(l.nodes[0]!.rows).toBe(1);
    const lay = layoutDataflowLineage(l);
    expect(lay.layers).toBe(1);
    expect(lay.width).toBe(LINEAGE_GEOMETRY.pad * 2 + LINEAGE_GEOMETRY.nodeWidth);
  });

  it('添付の Parquet を引くビューは DuckDB の見込み、ふつうは SQLite', () => {
    const b = body(
      '<!-- dataset: 天気=asset:ast-1 parquet -->',
      '',
      ...csv('t', 'a', '1'),
      ...view('重い', 'SELECT * FROM 天気'),
      ...view('軽い', 'SELECT * FROM t'),
    );
    const l = buildDataflowLineage(b);
    const byId = new Map(l.nodes.map((n) => [n.id, n]));
    expect(byId.get('ds:天気')?.badge).toBe('添付 · Parquet');
    expect(lineageNodeText(byId.get('view:重い')!).badge).toBe('ビュー · DuckDB');
    expect(lineageNodeText(byId.get('view:軽い')!).badge).toBe('ビュー · SQLite');
  });

  it('スターターノート(表とグラフのスターター)+ ビュー集計ツールでも破綻しない', () => {
    const tpl = WIDGET_TEMPLATES.find((t) => /readView|listViews/.test(t.html))!;
    const b = `${sampleById('dataflow-starter')!.body}\n\n${widgetTemplateBlock(tpl, 'view-sum')}`;
    const l = buildDataflowLineage(b);
    expect(l.nodes.map((n) => n.kind)).toEqual(['dataset', 'dataset', 'view', 'chart', 'html']);
    expect(l.nodes.every((n) => n.error === null)).toBe(true);
    const lay = layoutDataflowLineage(l);
    expect(overlaps(lay)).toBe(false);
    expect(lay.layers).toBe(3);
  });
});

describe('layoutDataflowLineage', () => {
  it('層は左 → 右(データセット < ビューの深さ < 消費先)で重ならない', () => {
    const lay = layoutDataflowLineage(buildDataflowLineage(MULTI));
    const L = new Map(lay.nodes.map((n) => [n.id, n.layer]));
    expect(L.get('ds:売上')).toBe(0);
    expect(L.get('ds:目標')).toBe(0);
    expect(L.get('view:月別')).toBe(1);
    expect(L.get('view:比較')).toBe(2);
    expect(L.get('view:要約')).toBe(3);
    for (const n of lay.nodes) if (n.kind === 'chart' || n.kind === 'html') expect(n.layer).toBe(4);
    // x は層で単調に増える
    const xs = new Map(lay.nodes.map((n) => [n.layer, n.x]));
    for (let i = 1; i < lay.layers; i += 1) expect(xs.get(i)!).toBeGreaterThan(xs.get(i - 1)!);
    expect(overlaps(lay)).toBe(false);
    // 全ノードが viewBox の中
    for (const n of lay.nodes) {
      expect(n.x + n.width).toBeLessThanOrEqual(lay.width);
      expect(n.y + n.height).toBeLessThanOrEqual(lay.height);
    }
    // 辺は滑らかな 3 次ベジェ
    expect(lay.edges.length).toBeGreaterThan(0);
    for (const e of lay.edges) expect(e.d).toMatch(/^M[\d.-]+ [\d.-]+ C/);
  });

  it('層をまたぐ辺は、間の層ではノードの隙間を水平に抜ける(ノードの上を横切らない)', () => {
    const lay = layoutDataflowLineage(buildDataflowLineage(MULTI));
    const long = lay.edges.filter((e) => {
      const a = lay.nodes.find((n) => n.id === e.from)!;
      const b = lay.nodes.find((n) => n.id === e.to)!;
      return b.layer - a.layer > 1;
    });
    expect(long.length).toBeGreaterThan(0);
    for (const e of long) {
      const a = lay.nodes.find((n) => n.id === e.from)!;
      const b = lay.nodes.find((n) => n.id === e.to)!;
      const ls = [...e.d.matchAll(/L([\d.-]+) ([\d.-]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
      expect(ls.length).toBe(b.layer - a.layer - 1);
      for (const [x, y] of ls) {
        for (const n of lay.nodes) {
          if (x >= n.x && x - LINEAGE_GEOMETRY.nodeWidth <= n.x + n.width) {
            expect(y > n.y && y < n.y + n.height, `${e.from}>${e.to} が ${n.id} を横切る`).toBe(false);
          }
        }
      }
    }
  });

  it('決定論的(同じ入力なら同じ座標と SVG)', () => {
    const a = layoutDataflowLineage(buildDataflowLineage(MULTI));
    const b = layoutDataflowLineage(buildDataflowLineage(MULTI));
    expect(b).toEqual(a);
    expect(renderDataflowLineageSvg(b)).toBe(renderDataflowLineageSvg(a));
  });

  it('ビューが無いと消費先は層 1(空の層を詰める)', () => {
    const lay = layoutDataflowLineage(buildDataflowLineage(body(...csv('t', 'a', '1'), ...chart('dataset:t'))));
    expect(lay.layers).toBe(2);
    expect(lay.nodes.find((n) => n.kind === 'chart')!.layer).toBe(1);
  });
});

describe('renderDataflowLineageSvg', () => {
  it('テーマの変数だけで色を付け、押せるノードを持つ', () => {
    const svg = renderDataflowLineageSvg(layoutDataflowLineage(buildDataflowLineage(MULTI)));
    expect(svg.startsWith('<svg')).toBe(true);
    const colors = [...svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)].map((m) => m[1]!);
    expect(colors.length).toBeGreaterThan(10);
    for (const c of colors) expect(c).toMatch(/^(none|var\(--(surface|surface-hover|border|fg|muted|accent|danger)\))$/);
    expect(svg.match(/<g class="pkc-lineage-node" tabindex="0" role="button"/g)?.length).toBe(8);
    expect(svg).toContain('data-pkc-lineage-line="');
    expect(svg).toContain('>ビュー · SQLite<');
    expect(svg).toContain('>グラフ<');
    expect(svg).toContain('>HTML ツール<');
    expect(svg).not.toMatch(/stroke="var\(--danger\)"/);
  });

  it('エラーは --danger で強調し、理由を <title> に出す', () => {
    const l = buildDataflowLineage(body(...csv('t', 'a', '1'), ...view('甲', 'SELECT * FROM 乙'), ...view('乙', 'SELECT * FROM 甲')));
    const svg = renderDataflowLineageSvg(layoutDataflowLineage(l));
    expect(svg).toMatch(/data-pkc-lineage-error="cycle"/);
    expect(svg).toMatch(/stroke="var\(--danger\)"/);
    expect(svg).toMatch(/<title>[^<]*循環して参照しています/);
    expect(svg).toContain('>循環参照<');
  });

  it('実行時の答え(行数・器・評価エラー)を札に反映する', () => {
    const l = buildDataflowLineage(MULTI);
    const lay = layoutDataflowLineage(l);
    const runtime = new Map([
      ['月別', { ok: true as const, rows: 12, truncated: false, engine: 'duckdb' as const }],
      ['比較', { ok: false as const, error: 'no such column: x' }],
    ]);
    const svg = renderDataflowLineageSvg(lay, runtime);
    expect(svg).toContain('>12 行<');
    expect(svg).toContain('>ビュー · DuckDB<');
    expect(svg).toContain('>評価エラー<');
    expect(svg).toMatch(/data-pkc-lineage-node="view:比較"[^>]*data-pkc-lineage-error="eval"/);
    // 評価エラーの下流へ流れる辺も赤い
    expect(svg).toMatch(/data-pkc-lineage-edge="view:比較&#62;view:要約" data-pkc-lineage-error=""/);
  });

  it('本文の字はエスケープする', () => {
    const l = buildDataflowLineage(body(...csv('t', 'a', '1'), ...chart('dataset:t', '<img src=x onerror=1>')));
    const svg = renderDataflowLineageSvg(layoutDataflowLineage(l));
    expect(svg).not.toContain('<img');
    expect(svg).toContain('&#60;img');
  });
});
