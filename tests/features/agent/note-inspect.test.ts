/** @vitest-environment node */
/**
 * 🔴 **ノートの構造を AI が読める形にする純関数**(#2119 セクション B ── `pkc_inspect_note` の中身)。
 *
 * 守る主張:
 * 1. 見出し木(level・text・line)を 1 始まりの行番号で返す(囲みの中の `#` は見出しにしない)
 * 2. ブロック構成(段落・リスト・引用・表・コード・SQL・データの表・図・グラフ・HTML ツール)の件数と開始行
 * 3. データフローは `buildDataflowLineage` / `buildNoteDataflow` の答えと同じ物(2 本目の読み方を作らない)
 * 4. グラフの囲みは本文の順に通し番号が付き、参照先(view / dataset / asset / インライン)を読み分ける
 * 5. 診断(循環・見つからない名前)を 1 始まりの行で返す
 */
import { describe, expect, it } from 'vitest';
import { findNoteDataset, findNoteView, inspectNote, listChartFences } from '@features/agent/note-inspect';
import { buildDataflowLineage } from '@features/dataflow/lineage';
import { buildNoteDataflow } from '@features/dataflow/dataflow-dag';

const F = '```';
const body = (...lines: string[]): string => lines.join('\n');

const NOTE = body(
  '# 売上の記録', // 1
  '', // 2
  '最初の段落です。', // 3
  '2 行目も同じ段落。', // 4
  '', // 5
  '## データ', // 6
  `${F}csv name=売上`, // 7
  '月,金額', // 8
  '1,10', // 9
  '2,20', // 10
  F, // 11
  '', // 12
  '%% dataset: 目標 %%', // 13
  '| 月 | 目標 |', // 14
  '|---|---|', // 15
  '| 1 | 15 |', // 16
  '', // 17
  `${F}sql view=月別`, // 18
  'SELECT 月, sum(金額) AS 合計 FROM 売上 GROUP BY 月', // 19
  F, // 20
  '### グラフ', // 21
  `${F}chart`, // 22
  '{ "source": "view:月別", "title": "月別の合計", "type": "bar" }', // 23
  F, // 24
  `${F}chart`, // 25
  '{ "type": "line", "data": { "labels": ["a"], "datasets": [{ "label": "x", "data": [1] }] } }', // 26
  F, // 27
  '- 箇条 1', // 28
  '- 箇条 2', // 29
  '', // 30
  '> 引用', // 31
  '', // 32
  `${F}mermaid`, // 33
  'graph TD; A-->B', // 34
  F, // 35
  `${F}ts`, // 36
  '# これは見出しではない', // 37
  F, // 38
  `${F}html id="w1"`, // 39
  '<script>pkcWidget.readView("月別")</script>', // 40
  F, // 41
);

describe('inspectNote', () => {
  const r = inspectNote(NOTE);

  it('見出し木を 1 始まりの行で返す(囲みの中の # は見出しにしない)', () => {
    expect(r.lineBase).toBe(1);
    expect(r.headings).toEqual([
      { level: 1, text: '売上の記録', line: 1 },
      { level: 2, text: 'データ', line: 6 },
      { level: 3, text: 'グラフ', line: 21 },
    ]);
    expect(r.lineCount).toBe(41);
  });

  it('ブロック構成の件数と開始行', () => {
    expect(r.blocks.paragraph, '1 行のコメント(%% … %%)を段落に数えた').toEqual({ count: 1, lines: [3] });
    expect(r.blocks.table).toEqual({ count: 1, lines: [14] });
    expect(r.blocks.dataTable).toEqual({ count: 1, lines: [7] });
    expect(r.blocks.sql).toEqual({ count: 1, lines: [18] });
    expect(r.blocks.chart).toEqual({ count: 2, lines: [22, 25] });
    expect(r.blocks.list).toEqual({ count: 1, lines: [28] });
    expect(r.blocks.quote).toEqual({ count: 1, lines: [31] });
    expect(r.blocks.diagram).toEqual({ count: 1, lines: [33] });
    expect(r.blocks.code).toEqual({ count: 1, lines: [36] });
    expect(r.blocks.htmlTool).toEqual({ count: 1, lines: [39] });
  });

  it('🔴 データフローは既存の DAG・依存図と同じ物(名前・行・依存)', () => {
    const g = buildNoteDataflow(NOTE);
    const lineage = buildDataflowLineage(NOTE, g);
    expect(r.dataflow.datasets.map((d) => d.name)).toEqual([...g.datasets.keys()]);
    expect(r.dataflow.views.map((v) => v.name)).toEqual([...g.views.keys()]);
    const sales = r.dataflow.datasets.find((d) => d.name === '売上')!;
    expect(sales).toMatchObject({ kind: 'csv', line: 7, columns: ['月', '金額'], rows: 2 });
    expect(r.dataflow.datasets.find((d) => d.name === '目標')).toMatchObject({ kind: 'markdown', rows: 1 });
    const v = r.dataflow.views[0]!;
    expect(v).toMatchObject({ name: '月別', line: 18, deps: ['売上'], missingRefs: [], error: null });
    expect(v.sql).toContain('FROM 売上');
    expect(v.engine).toBe(lineage.nodes.find((n) => n.id === 'view:月別')?.engine);
    expect(r.dataflow.charts).toEqual([
      { index: 0, line: 22, title: '月別の合計', type: 'bar', source: 'view:月別', error: null },
      { index: 1, line: 25, title: null, type: 'line', source: null, error: null },
    ]);
    expect(r.dataflow.htmlTools).toEqual([{ name: 'w1', line: 39, reads: ['月別'], readsAll: false, error: null }]);
    expect(r.dataflow.problems).toEqual([]);
  });

  it('🔴 診断: 循環と見つからない名前を、1 始まりの行と理由で返す', () => {
    const bad = body(
      `${F}sql view=a`,
      'SELECT * FROM b',
      F,
      `${F}sql view=b`,
      'SELECT * FROM a',
      F,
      `${F}sql view=c`,
      'SELECT * FROM 無い表',
      F,
    );
    const x = inspectNote(bad);
    const a = x.dataflow.views.find((v) => v.name === 'a')!;
    expect(a.error).toContain('循環');
    const c = x.dataflow.views.find((v) => v.name === 'c')!;
    expect(c.missingRefs).toEqual(['無い表']);
    expect(c.error).not.toBeNull();
    expect(x.dataflow.problems.length).toBeGreaterThan(0);
    // 行は 1 始まり(0 始まりのままなら 0 が混じる)
    expect(x.dataflow.problems.every((p) => p.line >= 1)).toBe(true);
    expect(x.dataflow.problems.some((p) => p.line === 1 || p.line === 4)).toBe(true);
  });

  it('空のノートは全部 0(データフローも空)', () => {
    const e = inspectNote('');
    expect(e.headings).toEqual([]);
    expect(Object.values(e.blocks).every((b) => b.count === 0)).toBe(true);
    expect(e.dataflow.datasets).toEqual([]);
    expect(e.dataflow.charts).toEqual([]);
  });

  it('前置き(frontmatter)の中は見出しにも段落にもしない', () => {
    const e = inspectNote(body('---', 'title: x', '# no', '---', '# 本当の見出し', '本文'));
    expect(e.headings).toEqual([{ level: 1, text: '本当の見出し', line: 5 }]);
    expect(e.blocks.paragraph).toEqual({ count: 1, lines: [6] });
  });
});

describe('listChartFences', () => {
  it('参照先を読み分け、壊れた JSON は理由を持つ', () => {
    const b = body(
      `${F}chart`,
      '{ "source": "dataset:売上" }',
      F,
      `${F}chart`,
      '{ "source": "asset:ast-1" }',
      F,
      `${F}chart`,
      '{ 壊れている',
      F,
    );
    const c = listChartFences(b);
    expect(c.map((x) => x.index)).toEqual([0, 1, 2]);
    expect(c[0]!.source).toEqual({ kind: 'dataset', name: '売上' });
    expect(c[1]!.source).toEqual({ kind: 'asset', key: 'ast-1' });
    expect(c[2]!.spec).toBeNull();
    expect(c[2]!.parseError).toContain('JSON として読めません');
    expect(inspectNote(b).dataflow.charts[2]!.error).toContain('JSON として読めません');
  });
});

describe('findNoteDataset / findNoteView', () => {
  it('大文字・小文字を区別せずに名前で探し、種類を取り違えない', () => {
    const g = buildNoteDataflow(body(`${F}csv name=Sales`, 'a', '1', F, `${F}sql view=Monthly`, 'SELECT * FROM Sales', F));
    expect(findNoteDataset(g, 'sales')?.name).toBe('Sales');
    expect(findNoteView(g, 'MONTHLY')?.name).toBe('Monthly');
    expect(findNoteDataset(g, 'Monthly')).toBeNull();
    expect(findNoteView(g, 'Sales')).toBeNull();
  });
});
