/**
 * 🔴 Widget Bridge v2 の純関数と箱の中の台本(v4.2 PR-5、#2115)。
 *
 * 守る主張:
 * 1. `clipWidgetViewResult` ── 行・列・升を上限で切り、1 つでも切れば `truncated: true`。元の配列を書き換えない
 * 2. `listWidgetDataflow` ── データセット(定義順)→ 評価できるビュー(循環は外す)。診断の件数を添える
 * 3. `parseWidgetDataflowRequest` ── 答えようのない合図は捨て、名前の誤りは断る(SQL を受け付ける欄は無い)
 * 4. 流量の門 ── 窓の中で上限を超えたら `false`、窓を過ぎれば戻る
 * 5. 箱の中の `listViews` / `readView` / `readDataset` ── 親へ名前だけを送り、親の答えを形を整えて返す。答えが来なければ断る
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  allowWidgetDataflowRequest,
  answerFromBakedViews,
  clipWidgetViewResult,
  listWidgetDataflow,
  parseWidgetDataflowRequest,
  WIDGET_DATAFLOW_ERRORS,
  WIDGET_DATAFLOW_NAME_MAX,
  WIDGET_DATAFLOW_RATE_LIMIT,
  WIDGET_DATAFLOW_RATE_WINDOW_MS,
  WIDGET_DATAFLOW_REQ_MSG_TYPE,
  WIDGET_DATAFLOW_RES_MSG_TYPE,
  type WidgetViewResult,
} from '../../../src/features/markdown/widget-dataflow';
import {
  WIDGET_CONTEXT_MAX_CELL,
  WIDGET_CONTEXT_MAX_COLS,
  WIDGET_CONTEXT_MAX_ROWS,
} from '../../../src/features/markdown/widget-context';
import { buildNoteDataflow } from '../../../src/features/dataflow';
import { WIDGET_CONTEXT_TIMEOUT_MS, widgetThemePreludeScript } from '../../../src/features/markdown/widget-bridge';

const F = '```';

describe('clipWidgetViewResult', () => {
  it('上限の内なら切らない(truncated は評価の値のまま)・値は素の字 / 有限の数 / null に直す', () => {
    const raw = {
      columns: ['a', 'b', 'c'],
      rows: [
        ['x', 1, null],
        ['y', Number.NaN, undefined],
      ] as unknown[][],
      columnTypes: ['TEXT', 'REAL', 'bogus'],
      truncated: false,
    };
    const r = clipWidgetViewResult('v', 'view', raw);
    expect(r).toEqual({
      ok: true,
      name: 'v',
      kind: 'view',
      columns: ['a', 'b', 'c'],
      rows: [
        ['x', 1, null],
        ['y', null, null],
      ],
      columnTypes: ['TEXT', 'REAL', null],
      truncated: false,
    });
    // ⚠ 新しい配列を返す(評価器のキャッシュの物を書き換えさせない)
    expect(r.rows[0]).not.toBe(raw.rows[0]);
    expect(clipWidgetViewResult('v', 'view', { ...raw, truncated: true }).truncated).toBe(true);
  });

  it('🔴 行数の上限で切る', () => {
    const rows = Array.from({ length: WIDGET_CONTEXT_MAX_ROWS + 1 }, (_, i) => [i]);
    const r = clipWidgetViewResult('v', 'view', { columns: ['n'], rows, columnTypes: ['INTEGER'], truncated: false });
    expect(r.rows).toHaveLength(WIDGET_CONTEXT_MAX_ROWS);
    expect(r.truncated).toBe(true);
    const ok = clipWidgetViewResult('v', 'view', { columns: ['n'], rows: rows.slice(0, WIDGET_CONTEXT_MAX_ROWS), truncated: false });
    expect(ok.truncated).toBe(false);
  });

  it('🔴 列数の上限で切る(見出しも行も同じ幅)', () => {
    const cols = Array.from({ length: WIDGET_CONTEXT_MAX_COLS + 3 }, (_, i) => `c${String(i)}`);
    const r = clipWidgetViewResult('v', 'dataset', { columns: cols, rows: [cols.map(() => 1)], truncated: false });
    expect(r.columns).toHaveLength(WIDGET_CONTEXT_MAX_COLS);
    expect(r.rows[0]).toHaveLength(WIDGET_CONTEXT_MAX_COLS);
    expect(r.columnTypes).toHaveLength(WIDGET_CONTEXT_MAX_COLS);
    expect(r.truncated).toBe(true);
  });

  it('🔴 升の字数の上限で切る(1 つでも切れば truncated)', () => {
    const long = 'あ'.repeat(WIDGET_CONTEXT_MAX_CELL + 10);
    const r = clipWidgetViewResult('v', 'view', { columns: ['t'], rows: [['短い'], [long]], truncated: false });
    expect((r.rows[1]![0] as string).length).toBe(WIDGET_CONTEXT_MAX_CELL);
    expect(r.rows[0]![0]).toBe('短い');
    expect(r.truncated).toBe(true);
    const exact = clipWidgetViewResult('v', 'view', { columns: ['t'], rows: [['x'.repeat(WIDGET_CONTEXT_MAX_CELL)]], truncated: false });
    expect(exact.truncated).toBe(false);
  });
});

describe('listWidgetDataflow', () => {
  it('🔴 データセット → 評価できるビュー(依存つき)。循環しているビューは出さず、診断の件数を数える', () => {
    const body = [
      `${F}csv name=売上`,
      '地域,金額',
      '東,1',
      F,
      '',
      '%% dataset: 目標 %%',
      '| 地域 | 目標 |',
      '|---|---|',
      '| 東 | 2 |',
      '',
      `${F}sql view=地域別`,
      'SELECT * FROM 売上 JOIN 目標 USING (地域)',
      F,
      '',
      `${F}sql view=甲`,
      'SELECT * FROM 乙',
      F,
      '',
      `${F}sql view=乙`,
      'SELECT * FROM 甲',
      F,
    ].join('\n');
    const graph = buildNoteDataflow(body);
    const l = listWidgetDataflow(graph);
    expect(l.items).toEqual([
      { name: '売上', kind: 'dataset' },
      { name: '目標', kind: 'dataset' },
      { name: '地域別', kind: 'view', deps: ['売上', '目標'] },
    ]);
    expect(l.diagnosticsCount).toBe(graph.diagnostics.length);
    expect(l.diagnosticsCount).toBeGreaterThan(0);
  });

  it('名前付きの表もビューも無い本文は空の一覧・診断 0', () => {
    expect(listWidgetDataflow(buildNoteDataflow('# 見出し\n\n| a |\n|---|\n| 1 |\n'))).toEqual({ items: [], diagnosticsCount: 0 });
  });
});

describe('parseWidgetDataflowRequest', () => {
  const base = { type: WIDGET_DATAFLOW_REQ_MSG_TYPE, id: 'f1', reqId: 3 };
  it('一覧・読み取り(readView は expect なし / readDataset は expect: dataset)', () => {
    expect(parseWidgetDataflowRequest({ ...base, op: 'list' })).toEqual({ reqId: 3, id: 'f1', op: 'list' });
    expect(parseWidgetDataflowRequest({ ...base, op: 'read', name: ' 売上 ' })).toEqual({
      reqId: 3,
      id: 'f1',
      op: 'read',
      name: '売上',
      expect: null,
    });
    expect(parseWidgetDataflowRequest({ ...base, op: 'read', name: '売上', expect: 'dataset' })).toMatchObject({ expect: 'dataset' });
  });
  it('🔴 答えようのない合図は捨てる(型違い・reqId が整数でない・id が無い)', () => {
    expect(parseWidgetDataflowRequest({ ...base, type: 'x', op: 'list' })).toBeNull();
    expect(parseWidgetDataflowRequest({ ...base, reqId: 1.5, op: 'list' })).toBeNull();
    expect(parseWidgetDataflowRequest({ ...base, reqId: '1', op: 'list' })).toBeNull();
    expect(parseWidgetDataflowRequest({ type: WIDGET_DATAFLOW_REQ_MSG_TYPE, reqId: 1, op: 'list' })).toBeNull();
  });
  it('🔴 名前の誤り・知らない op は断る(SQL の欄は読まない)', () => {
    const bad = { reqId: 3, error: WIDGET_DATAFLOW_ERRORS.badName };
    expect(parseWidgetDataflowRequest({ ...base, op: 'read' })).toEqual(bad);
    expect(parseWidgetDataflowRequest({ ...base, op: 'read', name: 42 })).toEqual(bad);
    expect(parseWidgetDataflowRequest({ ...base, op: 'read', name: '   ' })).toEqual(bad);
    expect(parseWidgetDataflowRequest({ ...base, op: 'read', name: 'x'.repeat(WIDGET_DATAFLOW_NAME_MAX + 1) })).toEqual(bad);
    expect(parseWidgetDataflowRequest({ ...base, op: 'sql', sql: 'SELECT * FROM entries' })).toEqual(bad);
    const r = parseWidgetDataflowRequest({ ...base, op: 'read', name: '売上', sql: 'DROP TABLE entries' });
    expect(r).not.toHaveProperty('sql');
  });
});

describe('allowWidgetDataflowRequest(流量の門)', () => {
  it('🔴 窓の中で上限まで通し、超えたら断る。窓を過ぎれば戻る', () => {
    const stamps: number[] = [];
    for (let i = 0; i < WIDGET_DATAFLOW_RATE_LIMIT; i++) expect(allowWidgetDataflowRequest(stamps, 1000 + i)).toBe(true);
    expect(allowWidgetDataflowRequest(stamps, 1000 + WIDGET_DATAFLOW_RATE_LIMIT)).toBe(false);
    expect(allowWidgetDataflowRequest(stamps, 1000 + WIDGET_DATAFLOW_RATE_WINDOW_MS)).toBe(true);
  });
});

describe('answerFromBakedViews(書き出しの控えからの答え ── PR-6 の枠)', () => {
  const V: Record<string, WidgetViewResult> = {
    地域別: { ok: true, name: '地域別', kind: 'view', columns: ['a'], rows: [[1]], columnTypes: ['INTEGER'], truncated: false },
    売上: { ok: true, name: '売上', kind: 'dataset', columns: ['b'], rows: [['x']], columnTypes: ['TEXT'], truncated: false },
    壊れ: { ok: false, error: '循環しています' },
  };
  it('控えが在れば一覧と読み取りを返す(readDataset にビューの名前は断る)', () => {
    expect(answerFromBakedViews(V, { reqId: 1, id: 'f', op: 'list' })).toEqual({
      items: [
        { name: '地域別', kind: 'view' },
        { name: '売上', kind: 'dataset' },
      ],
      diagnosticsCount: 0,
    });
    expect(answerFromBakedViews(V, { reqId: 1, id: 'f', op: 'read', name: '地域別', expect: null })).toBe(V['地域別']);
    expect(answerFromBakedViews(V, { reqId: 1, id: 'f', op: 'read', name: '地域別', expect: 'dataset' })).toEqual({
      ok: false,
      error: `「地域別」${WIDGET_DATAFLOW_ERRORS.notDataset}`,
    });
    expect(answerFromBakedViews(V, { reqId: 1, id: 'f', op: 'read', name: '壊れ', expect: null })).toEqual(V['壊れ']);
  });
  it('🔴 控えが無ければ一覧は空・読み取りは「含まれていません」', () => {
    expect(answerFromBakedViews(undefined, { reqId: 1, id: 'f', op: 'list' })).toEqual({ items: [], diagnosticsCount: 0 });
    expect(answerFromBakedViews(null, { reqId: 1, id: 'f', op: 'read', name: 'x', expect: null })).toEqual({
      ok: false,
      error: WIDGET_DATAFLOW_ERRORS.notExported,
    });
    expect(answerFromBakedViews(V, { reqId: 1, id: 'f', op: 'read', name: 'toString', expect: null })).toEqual({
      ok: false,
      error: WIDGET_DATAFLOW_ERRORS.notExported,
    });
  });
});

/** 箱の中の window を模して prelude を走らせる(親へ送った物と、親から届ける口を返す)。 */
function runPrelude(standalone = false): {
  api: {
    listViews: () => Promise<unknown>;
    readView: (n: unknown) => Promise<unknown>;
    readDataset: (n: unknown) => Promise<unknown>;
  };
  sent: Record<string, unknown>[];
  deliver: (data: unknown, fromParent?: boolean) => void;
} {
  const html = widgetThemePreludeScript('frame-1', null);
  const src = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const sent: Record<string, unknown>[] = [];
  const listeners: ((e: { source: unknown; data: unknown }) => void)[] = [];
  const parentWin = { postMessage: (m: Record<string, unknown>) => sent.push(m) };
  const win: Record<string, unknown> = {
    addEventListener: (t: string, cb: (e: { source: unknown; data: unknown }) => void) => {
      if (t === 'message') listeners.push(cb);
    },
    localStorage: null,
  };
  win.parent = standalone ? win : parentWin;
  const fakeDoc = {
    documentElement: { style: { setProperty() {}, removeProperty() {} }, setAttribute() {} },
    addEventListener() {},
  };
  win.HTMLAnchorElement = { prototype: { click() {} } };
  win.URL = { createObjectURL: () => '', revokeObjectURL: () => undefined };
  new Function('window', 'document', src)(win, fakeDoc);
  return {
    api: win.pkcWidget as never,
    sent,
    deliver: (data, fromParent = true) => {
      for (const l of listeners) l({ source: fromParent ? parentWin : {}, data });
    },
  };
}

describe('🔴 箱の中の listViews / readView / readDataset(台本を実際に走らせる)', () => {
  afterEach(() => vi.useRealTimers());

  it('🔴 親へは op と名前だけを送り(SQL は無い)、親からの答えだけを受ける', async () => {
    const { api, sent, deliver } = runPrelude();
    const pl = api.listViews();
    const pv = api.readView('地域別');
    const pd = api.readDataset('売上');
    const reqs = sent.filter((m) => m.type === WIDGET_DATAFLOW_REQ_MSG_TYPE);
    expect(reqs.map((m) => ({ op: m.op, name: m.name, expect: m.expect, id: m.id }))).toEqual([
      { op: 'list', name: undefined, expect: undefined, id: 'frame-1' },
      { op: 'read', name: '地域別', expect: undefined, id: 'frame-1' },
      { op: 'read', name: '売上', expect: 'dataset', id: 'frame-1' },
    ]);
    for (const m of reqs) expect(Object.keys(m).sort()).toEqual(m.op === 'list' ? ['id', 'op', 'reqId', 'type'] : expect.arrayContaining(['name']));
    const ids = reqs.map((m) => m.reqId);
    expect(new Set(ids).size).toBe(3);
    // 親以外からの答えは捨てる
    deliver({ type: WIDGET_DATAFLOW_RES_MSG_TYPE, reqId: ids[0], result: { items: [{ name: '偽', kind: 'view' }] } }, false);
    deliver({
      type: WIDGET_DATAFLOW_RES_MSG_TYPE,
      reqId: ids[0],
      result: { items: [{ name: '売上', kind: 'dataset' }, { name: '地域別', kind: 'view', deps: ['売上', 1] }, { name: 3 }], diagnosticsCount: 2 },
    });
    const view = { ok: true, name: '地域別', kind: 'view', columns: ['a'], rows: [[1]], columnTypes: ['INTEGER'], truncated: true };
    deliver({ type: WIDGET_DATAFLOW_RES_MSG_TYPE, reqId: ids[1], result: view });
    deliver({ type: WIDGET_DATAFLOW_RES_MSG_TYPE, reqId: ids[2], result: { ok: false, error: '見つかりません' } });
    expect(await pl).toEqual({
      items: [
        { name: '売上', kind: 'dataset' },
        { name: '地域別', kind: 'view', deps: ['売上'] },
      ],
      diagnosticsCount: 2,
    });
    expect(await pv).toEqual(view);
    expect(await pd).toEqual({ ok: false, error: '見つかりません' });
  });

  it('🔴 答えが来なければ待ち時間の後に断る(例外を投げない)', async () => {
    vi.useFakeTimers();
    const { api } = runPrelude();
    const pl = api.listViews();
    const pv = api.readView('x');
    vi.advanceTimersByTime(WIDGET_CONTEXT_TIMEOUT_MS + 1);
    expect(await pl).toEqual({ items: [], diagnosticsCount: 0 });
    expect(await pv).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.timeout });
  });

  it('名前の誤りは親へ送らずに断る・親の居ない所では待たずに断る', async () => {
    const { api, sent } = runPrelude();
    expect(await api.readView(42)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.badName });
    expect(await api.readDataset('  ')).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.badName });
    expect(sent.filter((m) => m.type === WIDGET_DATAFLOW_REQ_MSG_TYPE)).toHaveLength(0);
    const alone = runPrelude(true);
    expect(await alone.api.readView('x')).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.standalone });
    expect(await alone.api.listViews()).toEqual({ items: [], diagnosticsCount: 0 });
  });

  it('壊れた答え(列の無い成功)は断りに直す', async () => {
    const { api, sent, deliver } = runPrelude();
    const p = api.readView('x');
    const id = sent.find((m) => m.type === WIDGET_DATAFLOW_REQ_MSG_TYPE)!.reqId;
    deliver({ type: WIDGET_DATAFLOW_RES_MSG_TYPE, reqId: id, result: { ok: true, rows: 'x' } });
    expect(await p).toMatchObject({ ok: false });
  });
});
