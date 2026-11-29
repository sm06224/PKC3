/** @vitest-environment happy-dom */
/**
 * 🔴 **Widget Bridge v2 の親側を、本物の worker(実 `:memory:` SQLite)で通す**(v4.2 PR-5、#2115)。
 *
 * 見るのは:
 * - 登録した箱の `listViews()` / `readView('地域別')` / `readDataset('売上')` が、そのノートの名前付きの表・ビューの
 *   列と行を返す(評価は面の `DataflowEngine` ── ` ```sql view= ` の下見と同じキャッシュ)
 * - 存在しない名前・循環・`readDataset` にビューの名前 → `{ ok: false, error }`
 * - 流量の上限を超えた問い合わせ → 断り
 * - なりすまし(別の窓が箱の id を名乗る)・登録の無い箱・別のノートへ持ち越された箱には中身を 1 字も渡さない
 * - 箱から SQL を送っても評価しない(読むのは名前だけ)
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResultMap, StorageRequest, StorageResponse } from '../../src/adapter/platform/storage/protocol';
import {
  installWidgetBridge,
  registerWidgetDataflowRoot,
  setWidgetNoteHost,
  WIDGET_DATAFLOW_LIMITS,
  WIDGET_LID_ATTR,
  hydrateWidgets,
  type WidgetNoteHost,
} from '../../src/adapter/ui/render/widget-bridge';
import { DataflowEngine } from '../../src/adapter/ui/render/dataflow-engine';
import type { DataflowEvalRequest } from '../../src/features/dataflow/eval-request';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import { buildHtmlSandboxIframe } from '../../src/features/markdown/html-sandbox';
import {
  WIDGET_DATAFLOW_ERRORS,
  WIDGET_DATAFLOW_RATE_LIMIT,
  WIDGET_DATAFLOW_REQ_MSG_TYPE,
  WIDGET_DATAFLOW_RES_MSG_TYPE,
} from '../../src/features/markdown/widget-dataflow';
import { WIDGET_CONTEXT_MAX_ROWS } from '../../src/features/markdown/widget-context';

type Op = StorageRequest['op'];
const pending = new Map<number, (resp: StorageResponse) => void>();
let seq = 0;
const workerSelf: { onmessage: ((ev: { data: { id: number; req: StorageRequest } }) => void) | null } = { onmessage: null };
function request<O extends Op>(req: Extract<StorageRequest, { op: O }>): Promise<ResultMap[O]> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (resp) => (resp.ok ? resolve(resp.result as ResultMap[O]) : reject(new Error(resp.error))));
    workerSelf.onmessage!({ data: { id, req } });
  });
}
let runs: DataflowEvalRequest[] = [];
const run = (input: DataflowEvalRequest): Promise<ResultMap['runNoteDataflow']> => {
  runs.push(input);
  return request({ op: 'runNoteDataflow', input });
};

beforeAll(async () => {
  (globalThis as unknown as Record<string, unknown>).self = workerSelf;
  (globalThis as unknown as Record<string, unknown>).postMessage = (msg: StorageResponse) => {
    const cb = pending.get(msg.id);
    pending.delete(msg.id);
    cb?.(msg);
  };
  await import('../../src/adapter/platform/storage/storage-worker');
  await request({ op: 'init', dbName: 'unit-widget-dataflow-bridge' });
}, 30_000);
afterAll(async () => {
  await request({ op: 'close' });
});

const F = '```';
const NOTE = [
  '# 売上',
  '',
  `${F}csv name=売上`,
  '地域,金額',
  '東,100',
  '西,250',
  '東,50',
  F,
  '',
  '%% dataset: 目標 %%',
  '| 地域 | 目標 |',
  '|---|---|',
  '| 東 | 120 |',
  '| 西 | 300 |',
  '',
  `${F}sql view=地域別`,
  'SELECT s.地域, sum(s.金額) AS 合計, t.目標 FROM 売上 s JOIN 目標 t ON s.地域 = t.地域 GROUP BY s.地域 ORDER BY s.地域',
  F,
  '',
  `${F}sql view=甲`,
  'SELECT * FROM 乙',
  F,
  '',
  `${F}sql view=乙`,
  'SELECT * FROM 甲',
  F,
  '',
  `${F}html id="tool"`,
  '<p>tool</p>',
  F,
  '',
].join('\n');
const OTHER = [`${F}csv name=秘密`, 'x', '他のノートの字', F, ''].join('\n');

type FakeWin = { posted: unknown[]; postMessage: (m: unknown) => void };
const fakeWin = (): FakeWin => {
  const w: FakeWin = { posted: [], postMessage: (m) => w.posted.push(m) };
  return w;
};
function giveWindow(f: HTMLIFrameElement): FakeWin {
  const w = fakeWin();
  Object.defineProperty(f, 'contentWindow', { value: w, configurable: true });
  return w;
}
function post(data: unknown, source: object | null): void {
  const ev = new MessageEvent('message', { data });
  Object.defineProperty(ev, 'source', { value: source, configurable: true });
  window.dispatchEvent(ev);
}
const req = (id: string, reqId: number, extra: Record<string, unknown>): Record<string, unknown> => ({
  type: WIDGET_DATAFLOW_REQ_MSG_TYPE,
  id,
  reqId,
  ...extra,
});
/** その reqId の答えが届くまで待つ(評価は非同期)。 */
async function answer(w: FakeWin, reqId: number): Promise<Record<string, unknown>> {
  for (let i = 0; i < 400; i++) {
    const m = w.posted.find(
      (x) => (x as { type?: string }).type === WIDGET_DATAFLOW_RES_MSG_TYPE && (x as { reqId?: number }).reqId === reqId,
    ) as { result: Record<string, unknown> } | undefined;
    if (m) return m.result;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`reqId ${String(reqId)} の答えが来ない`);
}

const bodies: Record<string, string> = {};
const host: WidgetNoteHost = {
  bodyOf: (lid) => bodies[lid] ?? null,
  writeBlockReason: () => null,
  saveState: () => undefined,
  removeState: () => Promise.resolve(true),
  fail: () => undefined,
};

let off: (() => void) | null = null;
let offRoot: (() => void) | null = null;
let engine: DataflowEngine;
let root: HTMLElement;
let scope: ReturnType<typeof hydrateWidgets> | null = null;

/** 読む面(評価器を登録した器)に、lid つきの本文を描いてウィジェットを置く。 */
function mount(lid: string, md: string): { frame: HTMLIFrameElement; id: string; w: FakeWin; body: HTMLElement } {
  const body = document.createElement('div');
  body.setAttribute(WIDGET_LID_ATTR, lid);
  body.innerHTML = renderMarkdown(md, { liveWidgets: true });
  root.append(body);
  scope = hydrateWidgets(body);
  const frame = body.querySelector<HTMLIFrameElement>('iframe.pkc-widget-frame')!;
  expect(frame, '箱が置かれていない').toBeTruthy();
  return { frame, id: frame.getAttribute('data-pkc-html-render-id')!, w: giveWindow(frame), body };
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  vi.stubGlobal('IntersectionObserver', undefined);
  bodies.L1 = NOTE;
  bodies.L2 = OTHER;
  runs = [];
  root = document.createElement('div');
  document.body.append(root);
  engine = new DataflowEngine({ run, readAsset: null });
  offRoot = registerWidgetDataflowRoot(root, () => engine);
  setWidgetNoteHost(host);
  off = installWidgetBridge();
});
afterEach(() => {
  scope?.dispose();
  scope = null;
  off?.();
  offRoot?.();
  setWidgetNoteHost(null);
  vi.unstubAllGlobals();
});

describe('🔴 Widget Bridge v2(実 :memory: SQLite)', () => {
  it('🔴 listViews は SQLite を起動せずに、データセットと評価できるビューを返す(循環は外す)', async () => {
    const { id, w } = mount('L1', NOTE);
    post(req(id, 1, { op: 'list' }), w);
    const r = await answer(w, 1);
    expect(r.items).toEqual([
      { name: '売上', kind: 'dataset' },
      { name: '目標', kind: 'dataset' },
      { name: '地域別', kind: 'view', deps: ['売上', '目標'] },
    ]);
    expect(r.diagnosticsCount).toBeGreaterThan(0);
    expect(runs, '一覧で SQLite を起動した').toHaveLength(0);
  });

  it('🔴 readView("地域別") は JOIN と集計の結果の列・行を返す(評価の上限は箱へ渡す行数)', async () => {
    const { id, w } = mount('L1', NOTE);
    post(req(id, 2, { op: 'read', name: '地域別' }), w);
    const r = await answer(w, 2);
    expect(r).toEqual({
      ok: true,
      name: '地域別',
      kind: 'view',
      columns: ['地域', '合計', '目標'],
      rows: [
        ['東', 150, 120],
        ['西', 250, 300],
      ],
      columnTypes: expect.any(Array),
      truncated: false,
    });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.limits).toEqual(WIDGET_DATAFLOW_LIMITS);
    expect(WIDGET_DATAFLOW_LIMITS.maxRows).toBe(WIDGET_CONTEXT_MAX_ROWS);
    // 🔑 同じ評価器のキャッシュに当たる(2 回目は走らない)
    post(req(id, 3, { op: 'read', name: '地域別' }), w);
    expect((await answer(w, 3)).ok).toBe(true);
    expect(runs).toHaveLength(1);
  });

  it('🔴 readDataset("売上") はデータセットの列と行。readView でもデータセットを読める', async () => {
    const { id, w } = mount('L1', NOTE);
    post(req(id, 4, { op: 'read', name: '売上', expect: 'dataset' }), w);
    const a = await answer(w, 4);
    expect(a).toMatchObject({ ok: true, name: '売上', kind: 'dataset', columns: ['地域', '金額'] });
    expect((a.rows as unknown[]).length).toBe(3);
    post(req(id, 5, { op: 'read', name: '目標' }), w);
    expect(await answer(w, 5)).toMatchObject({ ok: true, kind: 'dataset', rows: [['東', 120], ['西', 300]] });
  });

  it('🔴 存在しない名前・循環・readDataset にビューの名前 → { ok: false, error }', async () => {
    const { id, w } = mount('L1', NOTE);
    post(req(id, 6, { op: 'read', name: '無い' }), w);
    post(req(id, 7, { op: 'read', name: '甲' }), w);
    post(req(id, 8, { op: 'read', name: '地域別', expect: 'dataset' }), w);
    const [a, b, c] = [await answer(w, 6), await answer(w, 7), await answer(w, 8)];
    expect(a.ok).toBe(false);
    expect(String(a.error)).toContain('無い');
    expect(b.ok).toBe(false);
    expect(String(b.error)).toMatch(/循環/);
    expect(c).toEqual({ ok: false, error: `「地域別」${WIDGET_DATAFLOW_ERRORS.notDataset}` });
    expect(runs, '断る名前で SQLite を起動した').toHaveLength(0);
  });

  it('🔴 流量の上限を超えた問い合わせは断る', async () => {
    const { id, w } = mount('L1', NOTE);
    for (let i = 0; i < WIDGET_DATAFLOW_RATE_LIMIT; i++) post(req(id, 100 + i, { op: 'list' }), w);
    post(req(id, 200, { op: 'list' }), w);
    expect(await answer(w, 200)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.rateLimited });
    expect((await answer(w, 100)).items).toBeTruthy();
  });

  it('🔴 なりすまし・登録の無い箱・別のノートへ持ち越された箱には中身を渡さない(他のノートも読めない)', async () => {
    const { id, w, body } = mount('L1', NOTE);
    // ① 別の窓が箱の id を名乗る
    const spoof = fakeWin();
    post(req(id, 1, { op: 'read', name: '地域別' }), spoof);
    post(req(id, 2, { op: 'list' }), spoof);
    expect(await answer(spoof, 1)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.notHere });
    expect(await answer(spoof, 2)).toEqual({ items: [], diagnosticsCount: 0 });
    // ② id= の無い(登録の無い)箱
    const plain = document.createElement('div');
    plain.setAttribute(WIDGET_LID_ATTR, 'L1');
    plain.innerHTML = buildHtmlSandboxIframe('<p>y</p>', '', 0);
    root.append(plain);
    const pf = plain.querySelector('iframe')!;
    const pw = giveWindow(pf);
    post(req(pf.getAttribute('data-pkc-html-render-id')!, 3, { op: 'read', name: '地域別' }), pw);
    expect(await answer(pw, 3)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.notHere });
    // 🔑 一覧は評価を通らない ── 登録の照合そのものが効いていること(後段の生存確認に救われない)
    post(req(pf.getAttribute('data-pkc-html-render-id')!, 30, { op: 'list' }), pw);
    expect(await answer(pw, 30)).toEqual({ items: [], diagnosticsCount: 0 });
    // ③ 別のノート(L2)へ持ち越された箱 ── L2 の表も L1 の表も返さない
    body.setAttribute(WIDGET_LID_ATTR, 'L2');
    post(req(id, 4, { op: 'read', name: '秘密' }), w);
    post(req(id, 5, { op: 'list' }), w);
    expect(await answer(w, 4)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.notHere });
    expect(await answer(w, 5)).toEqual({ items: [], diagnosticsCount: 0 });
    expect(JSON.stringify([...w.posted, ...spoof.posted, ...pw.posted])).not.toContain('他のノートの字');
    expect(runs).toHaveLength(0);
  });

  it('🔴 他のノートのデータセット名を名乗っても、置いたノートの本文の中でしか引かない', async () => {
    const { id, w } = mount('L1', NOTE);
    post(req(id, 9, { op: 'read', name: '秘密' }), w);
    const r = await answer(w, 9);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(w.posted)).not.toContain('他のノートの字');
  });

  it('🔴 任意の SQL は受け付けない(sql の欄は読まず、名前で引く)', async () => {
    const { id, w } = mount('L1', NOTE);
    post(req(id, 10, { op: 'read', name: 'SELECT * FROM entries' }), w);
    post(req(id, 11, { op: 'sql', sql: 'SELECT * FROM entries' }), w);
    post(req(id, 12, { op: 'read', name: '売上', sql: 'SELECT 1 AS hacked' }), w);
    expect((await answer(w, 10)).ok).toBe(false);
    expect(await answer(w, 11)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.badName });
    const c = await answer(w, 12);
    expect(c).toMatchObject({ ok: true, name: '売上', columns: ['地域', '金額'] });
    for (const r of runs) expect(JSON.stringify(r)).not.toContain('hacked');
  });

  it('🔴 評価の最中に箱が別のノートへ持ち越されたら、結果を渡さない(評価の後にも照合する)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let started = false;
    engine = new DataflowEngine({
      run: async (input) => {
        started = true;
        await gate;
        return run(input);
      },
      readAsset: null,
    });
    const { id, w, body } = mount('L1', NOTE);
    post(req(id, 20, { op: 'read', name: '地域別' }), w);
    for (let i = 0; i < 200 && !started; i++) await new Promise((r) => setTimeout(r, 5));
    expect(started, '評価が始まらない').toBe(true);
    body.setAttribute(WIDGET_LID_ATTR, 'L2');
    release();
    expect(await answer(w, 20)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.notHere });
    expect(JSON.stringify(w.posted)).not.toContain('250');
  });

  it('評価器を貸す面の外の箱は評価できないと断る(一覧は DAG だけで返す)', async () => {
    offRoot?.();
    offRoot = null;
    const { id, w } = mount('L1', NOTE);
    post(req(id, 13, { op: 'read', name: '地域別' }), w);
    post(req(id, 14, { op: 'list' }), w);
    expect(await answer(w, 13)).toEqual({ ok: false, error: WIDGET_DATAFLOW_ERRORS.noEngine });
    expect(((await answer(w, 14)).items as unknown[]).length).toBe(3);
  });
});
