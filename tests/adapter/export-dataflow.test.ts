/** @vitest-environment happy-dom */
/**
 * 🔴 **書き出し(閲覧用 HTML・配布パッケージ・Word)でのノート内データフローの焼き込み**(v4.2 Phase 3 / PR-6、#2115)。
 *
 * 本物の worker(実 `:memory:` SQLite)で、押した所(`exportArchive`)から落ちたファイルの中身まで通す:
 * - ` ```sql view=x ` は状態の 1 行 + `<details>` の静的な表、` ```sql view=x embed ` は開いた表、断りは理由の 1 行
 * - `"source": "view:…"` / `"asset:…"` のグラフは PNG の `<img>`(同じ原文でもノートごとのデータで焼く)
 * - ウィジェットの在るノートに `ctx.views`(データフローの無いノートには付かない)
 * - 評価器は終わりに必ず手放す・データフローの無い書き出しでは作らない
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResultMap, StorageRequest, StorageResponse } from '../../src/adapter/platform/storage/protocol';
import { DataflowEngine, setDataflowRunner } from '../../src/adapter/ui/render/dataflow-engine';
import { renderGpuChartPng } from '../../src/adapter/ui/render/gpu-chart';
import { exportArchive, exportEntryDocx, type ExportDeps } from '../../src/adapter/ui/actions/export-archive';
import { createExportDataflow } from '../../src/adapter/ui/actions/export-dataflow';
import type { DataflowEvalRequest } from '../../src/features/dataflow/eval-request';
import type { ArchiveSource } from '../../src/features/export/pkc3-archive';
import { readZipDirectory, readZipText } from '../../src/features/import/zip-reader';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import { PORTABLE_VIEW_TOO_LARGE } from '../../src/features/export/portable-dataflow';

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
  await request({ op: 'init', dbName: 'unit-export-dataflow' });
}, 30_000);
afterAll(async () => {
  await request({ op: 'close' });
});

/** 描いた字を canvas ごとに控える 2D の偽物 ── PNG の bytes = その canvas に描いた字の JSON(どのデータで焼いたかが読める)。 */
const texts = new WeakMap<HTMLCanvasElement, string[]>();
beforeEach(() => {
  runs = [];
  setDataflowRunner(run);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const mine: string[] = [];
    texts.set(this, mine);
    return new Proxy({ fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '' } as Record<string, unknown>, {
      get(t, k: string) {
        if (k in t) return t[k];
        if (k === 'measureText') return (s: string) => ({ width: s.length * 6 });
        if (k === 'fillText') return (s: string) => void mine.push(String(s));
        return () => {};
      },
      set(t, k: string, v) {
        t[k] = v;
        return true;
      },
    }) as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
    cb(new Blob([JSON.stringify(texts.get(this) ?? [])], { type: 'image/png' }));
  });
});
afterEach(() => {
  setDataflowRunner(null);
  vi.restoreAllMocks();
});

const F = '```';
const note = (...lines: string[]): string => lines.join('\n');
/** 名前付きの表 2 つ → ビュー → グラフ(+ ウィジェット)。`regions` を変えると同じ原文のグラフが別のデータになる。 */
const SALES = (regions: [string, string], opts: { embed?: boolean; widget?: boolean } = {}): string =>
  note(
    '# 売上',
    '',
    `${F}csv name=売上`,
    '地域,金額',
    `${regions[0]},100`,
    `${regions[1]},250`,
    `${regions[0]},50`,
    F,
    '',
    '%% dataset: 目標 %%',
    '| 地域 | 目標 |',
    '|---|---|',
    `| ${regions[0]} | 120 |`,
    `| ${regions[1]} | 300 |`,
    '',
    `${F}sql view=地域別${opts.embed ? ' embed' : ''}`,
    'SELECT s.地域, sum(s.金額) AS 合計, t.目標 FROM 売上 s JOIN 目標 t ON s.地域 = t.地域 GROUP BY s.地域 ORDER BY s.地域',
    F,
    '',
    `${F}sql view=壊れ`,
    'SELECT * FROM 無い表',
    F,
    '',
    `${F}chart`,
    '{ "source": "view:地域別" }',
    F,
    '',
    ...(opts.widget ? [`${F}html`, '<p>tool</p>', F, ''] : []),
  );
const ASSET_CHART = note('添付のグラフ', '', `${F}chart`, '{ "type": "line", "source": "asset:ast-csv" }', F, '');
const PLAIN = '# ふつうのノート\n\n本文だけ。\n';
const WIDGET_ONLY = note('# 道具だけ', '', `${F}html`, '<p>tool</p>', F, '');

interface Row {
  lid: string;
  body: string;
}
function src(rows: Row[]): ArchiveSource {
  const assets: Record<string, string> = { 'ast-csv': 'x,y\n1,2\n2,5\n3,4\n' };
  return {
    cid: 'c1',
    title: 'コンテナ',
    listEntryMetas: async () =>
      rows.map((r, i) => ({
        lid: r.lid,
        title: r.lid,
        archetype: 'text',
        created_at: null,
        updated_at: null,
        entry_order: i + 1,
        status: null,
        date: null,
        archived: 0,
      })),
    getBody: async (lid) => rows.find((r) => r.lid === lid)?.body ?? null,
    listBodies: async () => ({ rows: rows.map((r) => ({ lid: r.lid, body: r.body })), done: true }),
    listRelations: async () => [],
    listAssetMetas: async () => Object.entries(assets).map(([key, t]) => ({ key, mime: 'text/csv', size: t.length, hash: null })),
    getAssetBlob: async (k) => (assets[k] !== undefined ? new Blob([assets[k]!]) : null),
    listRevisionLids: async () => [],
    getRevisionChain: async () => [],
  };
}

/** `main.ts` の `renderFigure` と同じ配線(GPU のグラフにだけ参照するデータを渡す)。 */
function deps(rows: Row[]): { deps: ExportDeps; files: Array<{ name: string; blob: Blob }>; figureCalls: unknown[][] } {
  const files: Array<{ name: string; blob: Blob }> = [];
  const figureCalls: unknown[][] = [];
  return {
    files,
    figureCalls,
    deps: {
      source: src(rows),
      download: (name, blob) => void files.push({ name, blob }),
      report: () => {},
      settle: async () => {},
      renderBody: async (t, o) => renderMarkdown(t, o),
      renderFigure: async (kind, source, paper, size, data) => {
        figureCalls.push([kind, source, paper, size, data]);
        if (kind !== 'gpu-chart') return null;
        return renderGpuChartPng(source, {
          ...(size === undefined ? {} : { size }),
          ...(data?.getAssetBlob === undefined ? {} : { getAssetBlob: data.getAssetBlob }),
          ...(data?.noteBody === undefined ? {} : { noteBody: data.noteBody }),
          ...(data?.dataflowEngine === undefined ? {} : { dataflowEngine: data.dataflowEngine }),
        });
      },
      renderFigureVector: async () => null,
      renderIcon: async () => null,
      askSql: async () => {
        throw new Error('引かない');
      },
      now: () => new Date('2026-11-29T00:00:00.000Z'),
    },
  };
}
function ready(): Dispatcher {
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [], relations: [] });
  return d;
}
interface Entry {
  lid: string;
  html: string;
  ctx?: { frontmatter: unknown; tables: unknown[]; views?: Record<string, { ok: boolean; kind?: string; columns?: string[]; rows?: unknown[][]; error?: string }> };
}
async function htmlEntries(blob: Blob): Promise<Entry[]> {
  const text = await blob.text();
  const data = /<script id="pkc-data" type="application\/json">([\s\S]*?)<\/script>/.exec(text)![1]!;
  return (JSON.parse(data) as { entries: Entry[] }).entries;
}
/** 焼いた PNG(偽物の bytes = 描いた字の JSON)を読む。 */
function bakedChartTexts(html: string): string[][] {
  return [...html.matchAll(/<img alt="グラフ"[^>]* src="data:image\/png;base64,([^"]+)"/g)].map((m) => {
    const bin = atob(m[1]!);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as string[];
  });
}

describe('閲覧用 HTML へのノート内データフローの焼き込み(実 SQLite)', () => {
  it('🔴 sql view= は状態の行 + <details> の表、embed は開いた表、断りは理由の 1 行で焼く', async () => {
    const x = deps([
      { lid: 'a', body: SALES(['東', '西']) },
      { lid: 'b', body: SALES(['北', '南'], { embed: true }) },
    ]);
    expect(await exportArchive(ready(), x.deps, 'html')).toBe(2);
    const [a, b] = await htmlEntries(x.files[0]!.blob);
    // embed なし → 閉じた <details> の中に表(配る側に JS が無くても開ける)
    expect(a!.html).toContain('data-pkc-sql-view="地域別" data-pkc-sql-view-state="baked"');
    expect(a!.html).toContain('ビュー 地域別 ← 売上, 目標 · 2 行 × 3 列');
    expect(a!.html).toMatch(/<details><summary>結果表を見る<\/summary><div data-pkc-field="sql-view-table"><table>.*<td>東<\/td><td>150<\/td><td>120<\/td>/);
    // embed あり → 開いた表(<details> にしない)
    expect(b!.html).toContain('data-pkc-sql-view-open="1" data-pkc-sql-view-state="baked"');
    expect(b!.html).toMatch(/data-pkc-sql-view-open="1" data-pkc-sql-view-state="baked"><div data-pkc-field="sql-view-status">[^]*?<\/div><div data-pkc-field="sql-view-table"><table>/);
    expect(b!.html).toContain('<td>北</td><td>150</td><td>120</td>');
    // 断り → 理由の 1 行(空にしない)
    expect(a!.html).toMatch(/data-pkc-sql-view="壊れ" data-pkc-sql-view-state="failed">.*data-pkc-field="sql-view-error" role="alert">ビューを評価できませんでした: .*無い表/);
  });

  it('🔴 view: のグラフは PNG に焼き、同じ原文でもノートごとのデータで別々に焼く(キャッシュが混ざらない)', async () => {
    const x = deps([
      { lid: 'a', body: SALES(['東', '西']) },
      { lid: 'b', body: SALES(['北', '南']) },
    ]);
    await exportArchive(ready(), x.deps, 'html');
    const [a, b] = await htmlEntries(x.files[0]!.blob);
    expect(a!.html).not.toContain('data-pkc-gpu-chart-src');
    const ta = bakedChartTexts(a!.html);
    const tb = bakedChartTexts(b!.html);
    expect(ta).toHaveLength(1);
    expect(tb).toHaveLength(1);
    expect(ta[0]).toContain('東');
    expect(ta[0]).not.toContain('北');
    expect(tb[0]).toContain('北');
    expect(tb[0]).not.toContain('東');
    // 🔑 グラフの産出器には、そのノートの全文と評価器が渡る
    const gpu = x.figureCalls.filter((c) => c[0] === 'gpu-chart');
    expect(gpu).toHaveLength(2);
    expect((gpu[0]![4] as { noteBody?: string }).noteBody).toContain('東,100');
    expect((gpu[1]![4] as { noteBody?: string }).noteBody).toContain('北,100');
  });

  it('🔴 asset: のグラフも PNG に焼く(対話グラフの「原文の字で出ます」の注意が消える)', async () => {
    const x = deps([{ lid: 'c', body: ASSET_CHART }]);
    const reports: string[][] = [];
    x.deps.report = (w) => void reports.push([...w]);
    await exportArchive(ready(), x.deps, 'html');
    const [c] = await htmlEntries(x.files[0]!.blob);
    expect(bakedChartTexts(c!.html)).toHaveLength(1);
    expect(c!.html).not.toContain('data-pkc-gpu-chart-src');
    expect(reports.flat().some((w) => w.includes('対話グラフ'))).toBe(false);
  });

  it('🔴 焼けなかったグラフ(添付が無い)は原文の器のまま残り、注意の件数に数える', async () => {
    const x = deps([{ lid: 'c', body: ASSET_CHART.replace('ast-csv', 'ast-none') }]);
    const reports: string[][] = [];
    x.deps.report = (w) => void reports.push([...w]);
    await exportArchive(ready(), x.deps, 'html');
    const [c] = await htmlEntries(x.files[0]!.blob);
    expect(c!.html).toContain('data-pkc-gpu-chart-src');
    expect(reports.flat()).toContain('対話グラフ 1 件は、開いた先では原文の字で出ます');
  });

  it('🔴 ウィジェットの在るノートに ctx.views を添え、データフローの無いノートには付けない', async () => {
    const x = deps([
      { lid: 'w', body: SALES(['東', '西'], { widget: true }) },
      { lid: 'p', body: WIDGET_ONLY },
    ]);
    await exportArchive(ready(), x.deps, 'html');
    const [w, p] = await htmlEntries(x.files[0]!.blob);
    const views = w!.ctx!.views!;
    expect(Object.keys(views)).toEqual(['売上', '目標', '地域別', '壊れ']);
    expect(views['地域別']).toMatchObject({ ok: true, kind: 'view', columns: ['地域', '合計', '目標'] });
    expect(views['地域別']!.rows).toEqual([
      ['東', 150, 120],
      ['西', 250, 300],
    ]);
    expect(views['売上']).toMatchObject({ ok: true, kind: 'dataset' });
    // 🔑 評価できなかったビューは黙って落とさず、理由つきの断りとして入れる(ウィジェットが理由を出せる)
    expect(views['壊れ']).toMatchObject({ ok: false });
    expect(views['壊れ']!.error).toContain('無い表');
    expect(p!.ctx).toBeDefined();
    expect('views' in p!.ctx!).toBe(false);
  });

  it('🔴 評価器は終わりに必ず手放す・データフローの無い書き出しでは SQLite を起動しない', async () => {
    const release = vi.spyOn(DataflowEngine.prototype, 'release');
    const x = deps([{ lid: 'p', body: PLAIN }]);
    await exportArchive(ready(), x.deps, 'html');
    expect(runs).toHaveLength(0);
    const y = deps([{ lid: 'a', body: SALES(['東', '西']) }]);
    await exportArchive(ready(), y.deps, 'html');
    expect(runs.length).toBeGreaterThan(0);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('配布パッケージ(.pkc3-site.zip)', () => {
  it('🔴 ノートの HTML に sql view= の表とグラフの PNG、ウィジェットのノートに ctx.views が入る', async () => {
    const x = deps([{ lid: 'w', body: SALES(['東', '西'], { widget: true }) }]);
    await exportArchive(ready(), x.deps, 'site');
    const blob = x.files[0]!.blob;
    const dir = await readZipDirectory(blob);
    const code = await readZipText(blob, dir.find((e) => e.name === 'data/note-0.js')!);
    let payload: Entry | null = null;
    new Function('window', code)({ __PKC_SITE_NOTE__: (_i: number, p: Entry) => void (payload = p) });
    const p = payload as unknown as Entry;
    expect(p.html).toContain('data-pkc-sql-view-state="baked"');
    expect(bakedChartTexts(p.html)).toHaveLength(1);
    expect(p.ctx!.views!['地域別']).toMatchObject({ ok: true, kind: 'view' });
  });
});

describe('Word(同じ産出器・同じ評価器)', () => {
  it('🔴 view: のグラフにノートの全文と評価器を渡し、書き出しの後に手放す', async () => {
    const release = vi.spyOn(DataflowEngine.prototype, 'release');
    const x = deps([{ lid: 'a', body: SALES(['東', '西']) }]);
    await exportEntryDocx(ready(), x.deps, 'a');
    const gpu = x.figureCalls.filter((c) => c[0] === 'gpu-chart');
    expect(gpu).toHaveLength(1);
    expect(gpu[0]![2]).toBe(true);
    expect((gpu[0]![4] as { noteBody?: string }).noteBody).toContain('東,100');
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('renderGpuChartPng(実 SQLite)', () => {
  it('🔴 view: を評価して PNG を返し、本文や評価器が無ければ断る', async () => {
    const df = createExportDataflow(async () => null);
    try {
      const r = await renderGpuChartPng('{ "source": "view:地域別" }', df.figureData(SALES(['東', '西'])));
      expect(JSON.parse(await r.blob.text())).toContain('東');
      await expect(renderGpuChartPng('{ "source": "view:無い" }', df.figureData(SALES(['東', '西'])))).rejects.toThrow('グラフを描けません');
    } finally {
      df.release();
    }
    expect(df.startedForTest).toBe(false);
  });
  it('🔑 評価器は使うまで作らない', () => {
    const df = createExportDataflow(async () => null);
    df.figureData();
    expect(df.startedForTest).toBe(false);
    void PORTABLE_VIEW_TOO_LARGE;
  });
});
