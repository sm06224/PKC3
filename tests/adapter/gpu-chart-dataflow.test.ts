/** @vitest-environment happy-dom */
/**
 * 🔴 **グラフの `"source": "view:…"` / `"dataset:…"` を、本物の worker(実 :memory: SQLite)で通す**(v4.2 PR-4、#2115 提案 3・4)。
 *
 * 見るのは:
 * - csv + Markdown の表 → ` ```sql view= ` → ` ```chart { "source": "view:…" } ` が `ready` になり、自動表示の注記と系列が入る
 * - 存在しない名前・循環で `failed` + 理由と利用可能な名前
 * - 無関係な段落の編集ではキャッシュに当たり(走らない・描き直さない)、上流の表を直せば更新される
 * - 評価器は同じノートの ` ```sql view= ` の下見と共有できる(渡した器を使う)
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ResultMap, StorageRequest, StorageResponse } from '../../src/adapter/platform/storage/protocol';
import {
  GPU_CHART_SRC_ATTR,
  hydrateGpuChart,
  refreshDataflowCharts,
  resolveGpuChartDataflow,
  setGpuChartTestHooks,
} from '../../src/adapter/ui/render/gpu-chart';
import { DataflowEngine } from '../../src/adapter/ui/render/dataflow-engine';
import type { GpuSurface, GpuSurfaceOptions } from '../../src/adapter/platform/render/gpu-lease';
import { DATAFLOW_CHART_LIMITS, type DataflowEvalRequest } from '../../src/features/dataflow/eval-request';
import { parseGpuChartSpec } from '../../src/features/chart/gpu-chart-spec';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import { setChartPopoutHostForTest } from '../../src/adapter/platform/chart-popout';
import { resetChartPopoutLinksForTest } from '../../src/adapter/ui/render/gpu-chart-popout-link';

void THREE;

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
  await request({ op: 'init', dbName: 'unit-gpu-chart-dataflow' });
}, 30_000);
afterAll(async () => {
  await request({ op: 'close' });
});

let surfaces: number;
function fakeFactory(opts: GpuSurfaceOptions): GpuSurface {
  void opts;
  surfaces += 1;
  return { state: 'idle', invalidate() {}, setPinned() {}, dispose() {} } as unknown as GpuSurface;
}

let host: HTMLElement;
beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly cb: (e: Array<{ target: Element; isIntersecting: boolean }>) => void) {}
      observe(el: Element): void {
        this.cb([{ target: el, isIntersecting: true }]);
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  surfaces = 0;
  runs = [];
  setGpuChartTestHooks({ createSurface: fakeFactory });
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  setGpuChartTestHooks(null);
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const F = '```';
const note = (...lines: string[]): string => lines.join('\n');
const SALES = (east = '100', south = false): string =>
  note(
    '# 売上',
    '',
    `${F}csv name=売上`,
    '地域,金額',
    `東,${east}`,
    '西,250',
    '東,50',
    ...(south ? ['南,10'] : []),
    F,
    '',
    '%% dataset: 目標 %%',
    '| 地域 | 目標 |',
    '|---|---|',
    '| 東 | 120 |',
    '| 西 | 300 |',
    ...(south ? ['| 南 | 5 |'] : []),
    '',
    `${F}sql view=地域別`,
    'SELECT s.地域, sum(s.金額) AS 合計, t.目標 FROM 売上 s JOIN 目標 t ON s.地域 = t.地域 GROUP BY s.地域 ORDER BY s.地域',
    F,
    '',
    `${F}chart`,
    '{ "source": "view:地域別" }',
    F,
    '',
  );

/** 器の答えが出るまで待つ(SQLite の評価は非同期)。 */
async function settle(el: Element): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const st = el.getAttribute('data-pkc-gpu-chart-state');
    if (st === 'ready' || st === 'failed') {
      await new Promise((r) => setTimeout(r, 0));
      return;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('器が ready / failed にならない');
}

describe('` ```chart { "source": "view:…" } ` を描く(実 SQLite)', () => {
  it('🔴 csv + Markdown の表 → sql view → chart が ready になり、自動表示の注記と系列が入る', async () => {
    let body = SALES();
    host.innerHTML = renderMarkdown(body);
    const el = host.querySelector(`[${GPU_CHART_SRC_ATTR}]`)!;
    expect(el, '最小指定(type 無し)が GPU の器にならない').not.toBeNull();
    const engine = new DataflowEngine({ run, readAsset: null });
    const scope = hydrateGpuChart(host, { getDataflowEngine: () => engine, getDataflowBody: () => body });
    await settle(el);
    expect(el.getAttribute('data-pkc-gpu-chart-error')).toBeNull();
    expect(el.getAttribute('data-pkc-gpu-chart-state')).toBe('ready');
    expect(surfaces).toBe(1);
    const noteText = el.querySelector('[data-pkc-gpu-chart-note]')!.textContent;
    expect(noteText).toContain('自動表示(棒グラフ: 横軸=地域, 縦軸=合計・目標)。type / xColumn / yColumns で指定できます');
    expect(el.querySelector('[data-pkc-gpu-chart-info="points"]')!.textContent).toBe('4 点');
    expect(runs).toHaveLength(1);
    // 🔑 グラフ用の上限で評価する(本文の下見の 1,000 行より多い)
    expect(runs[0]!.limits).toEqual(DATAFLOW_CHART_LIMITS);

    // 🔑 同じ本文のままの描き直し(sqlEmbeds.sync が毎回呼ぶ)では評価器を呼ばない(添付の指紋も取り直さない)
    const evalSpy = vi.spyOn(engine, 'evaluate');
    refreshDataflowCharts(host);
    await new Promise((r) => setTimeout(r, 10));
    expect(evalSpy).not.toHaveBeenCalled();
    evalSpy.mockRestore();

    // 🔴 無関係な段落の編集 → 引き直してもキャッシュに当たり、走らない
    body = body.replace('# 売上', '# 売上(メモを足した)');
    refreshDataflowCharts(host);
    await new Promise((r) => setTimeout(r, 30));
    expect(runs).toHaveLength(1);
    expect(engine.cacheSizeForTest).toBe(1);

    // 🔴 上流の表を直す(南を足す)→ 走り、点が増える(器はそのまま、描画面も作り直さない)
    body = SALES('900', true);
    refreshDataflowCharts(host);
    for (let i = 0; i < 200 && runs.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    expect(runs).toHaveLength(2);
    expect(surfaces).toBe(1);
    expect(el.querySelector('[data-pkc-gpu-chart-info="points"]')!.textContent).toBe('6 点');
    scope.dispose();
    expect(el.hasAttribute('data-pkc-gpu-chart-dataflow')).toBe(false);
  });

  it('🔴 存在しないビュー名は failed + 理由と利用可能な名前', async () => {
    const body = SALES().replace('"view:地域別"', '"view:無い"');
    host.innerHTML = renderMarkdown(body);
    const el = host.querySelector(`[${GPU_CHART_SRC_ATTR}]`)!;
    const scope = hydrateGpuChart(host, { getDataflowEngine: () => new DataflowEngine({ run, readAsset: null }), getDataflowBody: () => body });
    await settle(el);
    expect(el.getAttribute('data-pkc-gpu-chart-state')).toBe('failed');
    const why = el.getAttribute('data-pkc-gpu-chart-error')!;
    expect(why).toContain('データセットまたはビュー「無い」が見つかりません');
    expect(why).toContain('利用可能な名前');
    expect(why).toContain('地域別');
    expect(why).toContain('売上');
    expect(surfaces).toBe(0);
    expect(runs).toHaveLength(0);
    scope.dispose();
  });

  it('🔴 循環参照は failed + 理由(SQLite を起動しない)', async () => {
    const body = note(
      `${F}sql view=A`,
      'SELECT * FROM B',
      F,
      `${F}sql view=B`,
      'SELECT * FROM A',
      F,
      `${F}chart`,
      '{ "source": "view:A", "type": "line" }',
      F,
      '',
    );
    host.innerHTML = renderMarkdown(body);
    const el = host.querySelector(`[${GPU_CHART_SRC_ATTR}]`)!;
    const scope = hydrateGpuChart(host, { getDataflowEngine: () => new DataflowEngine({ run, readAsset: null }), getDataflowBody: () => body });
    await settle(el);
    expect(el.getAttribute('data-pkc-gpu-chart-state')).toBe('failed');
    expect(el.getAttribute('data-pkc-gpu-chart-error')).toContain('循環');
    expect(runs).toHaveLength(0);
    scope.dispose();
  });

  it('数値の列が無いビューは正直に断る / 直すと描ける(failed → ready)', async () => {
    let body = SALES().replace('SELECT s.地域, sum(s.金額) AS 合計, t.目標', 'SELECT s.地域');
    host.innerHTML = renderMarkdown(body);
    const el = host.querySelector(`[${GPU_CHART_SRC_ATTR}]`)!;
    const engine = new DataflowEngine({ run, readAsset: null });
    const scope = hydrateGpuChart(host, { getDataflowEngine: () => engine, getDataflowBody: () => body });
    await settle(el);
    expect(el.getAttribute('data-pkc-gpu-chart-error')).toContain('数値として描ける列がありません(列: 地域)');
    body = SALES();
    refreshDataflowCharts(host);
    for (let i = 0; i < 200 && el.getAttribute('data-pkc-gpu-chart-state') !== 'ready'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(el.getAttribute('data-pkc-gpu-chart-state')).toBe('ready');
    expect(el.hasAttribute('data-pkc-gpu-chart-error')).toBe(false);
    scope.dispose();
  });

  it('dataset: でデータセットを直に描く / 本文を渡さない面では理由を出す', async () => {
    const body = SALES().replace('"view:地域別"', '"dataset:目標", "type": "bar", "height": 200');
    host.innerHTML = renderMarkdown(body);
    const el = host.querySelector(`[${GPU_CHART_SRC_ATTR}]`)!;
    const scope = hydrateGpuChart(host, { getDataflowEngine: () => new DataflowEngine({ run, readAsset: null }), getDataflowBody: () => body });
    await settle(el);
    expect(el.getAttribute('data-pkc-gpu-chart-state')).toBe('ready');
    // type を書いたが xColumn / yColumns は推定 → 注記は出る
    expect(el.querySelector('[data-pkc-gpu-chart-note]')!.textContent).toContain('自動表示(棒グラフ: 横軸=地域, 縦軸=目標)');
    scope.dispose();

    host.innerHTML = renderMarkdown(body);
    const el2 = host.querySelector(`[${GPU_CHART_SRC_ATTR}]`)!;
    const s2 = hydrateGpuChart(host);
    await settle(el2);
    expect(el2.getAttribute('data-pkc-gpu-chart-error')).toContain('この画面ではノート内のデータ');
    s2.dispose();
  });

  it('resolveGpuChartDataflow: 縦横の固定・題名を確定した仕様へ引き継ぐ', async () => {
    const p = parseGpuChartSpec('{ "source": "view:地域別", "title": "比較", "width": "60%" }', { height: 150 });
    if (!p.ok) throw new Error(p.error);
    const r = await resolveGpuChartDataflow(p.spec, SALES(), new DataflowEngine({ run, readAsset: null }));
    if (r === null || typeof r === 'string') throw new Error(String(r));
    expect(r.spec.height).toBe(150);
    expect(r.spec.width).toEqual({ value: 60, unit: '%' });
    expect(r.spec.title).toBe('比較');
    expect(r.spec.type).toBe('bar');
    expect(r.spec.series.map((s) => s.label)).toEqual(['合計', '目標']);
    expect([...r.spec.series[0]!.ys]).toEqual([150, 250]);
  });

  it('🔴 別ウィンドウで開いている間に上流が変わったら、新しいデータを別ウィンドウへ送る', async () => {
    const pushed: Array<{ token: string; points: number }> = [];
    const fakeHost = {
      open: () => ({ ok: true, token: 'tok-1' }),
      has: () => true,
      isReady: () => true,
      pushUpdate: (token: string, u: { spec: { series: Array<{ ys: Float64Array }> } }) => {
        pushed.push({ token, points: u.spec.series.reduce((n, x) => n + x.ys.length, 0) });
        return true;
      },
      notifySourceClosed: () => undefined,
      dispose: () => undefined,
    };
    setChartPopoutHostForTest(fakeHost as never);
    try {
      let body = SALES();
      host.innerHTML = renderMarkdown(body);
      const el = host.querySelector(`[${GPU_CHART_SRC_ATTR}]`)!;
      const engine = new DataflowEngine({ run, readAsset: null });
      const scope = hydrateGpuChart(host, { getDataflowEngine: () => engine, getDataflowBody: () => body });
      await settle(el);
      const btn = el.querySelector<HTMLButtonElement>('[data-pkc-gpu-chart-op="popout"]');
      expect(btn, '別ウィンドウのボタンが無い').not.toBeNull();
      btn!.click();
      body = SALES('100', true);
      refreshDataflowCharts(host);
      for (let i = 0; i < 200 && pushed.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
      expect(pushed).toEqual([{ token: 'tok-1', points: 6 }]);
      scope.dispose();
    } finally {
      setChartPopoutHostForTest(null);
      resetChartPopoutLinksForTest();
    }
  });
});
