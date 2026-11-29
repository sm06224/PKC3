/** @vitest-environment happy-dom */
/**
 * 🔴 **書き出しへのノート内データフローの焼き込み ── pure な部品**(v4.2 Phase 3 / PR-6、#2115)。
 * - `bakeSqlViews`: 開いた表 / `<details>` / 断り / 枠の無い HTML は 1 バイトも変えず評価器を呼ばない
 * - `buildPortableViews`: 名前付きの表・ビューの無い本文は `null`・予算の天井を超えた物は正直な断り
 * - `bakeFigures`: 同じキャッシュを別のノートと共有しても、GPU のグラフは本文ごとに焼く
 * - `writePortableHtml`: データフローの無いノートは評価器を渡しても出力が 1 バイトも変わらない
 */
import { describe, expect, it } from 'vitest';
import { bakeSqlViews, sqlViewHostHtml, type SqlViewEvalAnswer } from '../../src/features/markdown/sql-embed';
import {
  buildPortableViews,
  PORTABLE_VIEW_TOO_LARGE,
  PORTABLE_VIEWS_MAX_BYTES,
  type PortableDataflow,
  type PortableDataflowAnswer,
} from '../../src/features/export/portable-dataflow';
import { bakeFigures, type FigureBakers } from '../../src/features/export/figure-bake';
import { writePortableHtml } from '../../src/features/export/pkc3-html';
import type { ArchiveSource } from '../../src/features/export/pkc3-archive';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';

const OK = (rows: Array<Array<string | number | null>>, truncated = false): SqlViewEvalAnswer => ({
  ok: true,
  deps: ['売上'],
  answer: { columns: ['地域', '合計'], rows, truncated },
});

describe('bakeSqlViews', () => {
  it('🔴 embed は開いた表、embed なしは <details>(閉じた形)、断りは理由の 1 行', async () => {
    const html = `<p>a</p>${sqlViewHostHtml('開く', true)}${sqlViewHostHtml('畳む', false)}${sqlViewHostHtml('壊れ', false)}`;
    const asked: string[] = [];
    const out = await bakeSqlViews(html, 'BODY', async (b, n) => {
      asked.push(`${b}:${n}`);
      if (n === '壊れ') return { ok: false, error: '見つかりません', deps: [] };
      return OK([['東', 1]]);
    });
    expect(asked).toEqual(['BODY:開く', 'BODY:畳む', 'BODY:壊れ']);
    expect(out).toContain(
      '<div data-pkc-sql-view="開く" data-pkc-sql-view-open="1" data-pkc-sql-view-state="baked"><div data-pkc-field="sql-view-status"><span>ビュー 開く ← 売上 · 1 行 × 2 列</span></div><div data-pkc-field="sql-view-table"><table>',
    );
    expect(out).toContain(
      '<div data-pkc-sql-view="畳む" data-pkc-sql-view-state="baked"><div data-pkc-field="sql-view-status"><span>ビュー 畳む ← 売上 · 1 行 × 2 列</span></div><details><summary>結果表を見る</summary><div data-pkc-field="sql-view-table"><table>',
    );
    expect(out).toContain('<p data-pkc-field="sql-view-error" role="alert">ビューを評価できませんでした: 見つかりません</p>');
    // 押し所は焼かない(配る側に受け手が居ない)
    expect(out).not.toContain('<button');
  });

  it('🔴 行が多ければ 200 行まで出して残りを注記する(押せる「さらに」は出さない)', async () => {
    const rows = Array.from({ length: 205 }, (_, i) => [`r${String(i)}`, i]);
    const out = await bakeSqlViews(sqlViewHostHtml('多い', true), '', async () => OK(rows, true));
    expect((out.match(/<tr>/g) ?? []).length).toBe(201);
    expect(out).toContain('ほかに 5 行あります(ここには 200 行まで出しています)');
    expect(out).toContain('205 行以上');
  });

  it('🔴 同じ名前は 1 回だけ評価・評価器が投げても理由の 1 行', async () => {
    let n = 0;
    const out = await bakeSqlViews(`${sqlViewHostHtml('x', false)}${sqlViewHostHtml('x', true)}`, '', async () => {
      n += 1;
      throw new Error('壊れた');
    });
    expect(n).toBe(1);
    expect((out.match(/ビューを評価できませんでした: 壊れた/g) ?? []).length).toBe(2);
  });

  it('🔴 枠の無い HTML は同じ文字列を返し、評価器を 1 度も呼ばない', async () => {
    const html = '<pre><code>data-pkc-sql-view は字</code></pre><p>本文</p>';
    let called = false;
    const out = await bakeSqlViews(html, '', async () => {
      called = true;
      return OK([]);
    });
    expect(out).toBe(html);
    expect(called).toBe(false);
  });
});

const F = '```';
const DATA_BODY = [`${F}csv name=売上`, '地域,金額', '東,1', F, '', `${F}sql view=合計`, 'SELECT * FROM 売上', F, ''].join('\n');

function fakeDataflow(rowsOf: (name: string) => number, log: string[] = []): PortableDataflow {
  return {
    evaluate: async (_b, name, use): Promise<PortableDataflowAnswer> => {
      log.push(`${name}:${use}`);
      const rows = Array.from({ length: rowsOf(name) }, (_, i) => [`値${String(i)}`.repeat(20), i] as Array<string | number | null>);
      return {
        ok: true,
        target: name,
        targetKind: name === '売上' ? 'dataset' : 'view',
        deps: [],
        answer: { columns: ['a', 'b'], rows, truncated: false, columnTypes: ['TEXT', 'INTEGER'] },
      };
    },
  };
}

describe('buildPortableViews', () => {
  it('🔴 名前付きの表もビューも無い本文は null(評価器を呼ばない)', async () => {
    const log: string[] = [];
    expect(await buildPortableViews('# ただの本文\n\n| a |\n|---|\n| 1 |\n', fakeDataflow(() => 1, log))).toBeNull();
    expect(log).toEqual([]);
  });

  it('🔴 データセット → ビューの順に、ウィジェットの上限で評価して入れる', async () => {
    const log: string[] = [];
    const v = await buildPortableViews(DATA_BODY, fakeDataflow(() => 2, log));
    expect(log).toEqual(['売上:widget', '合計:widget']);
    expect(Object.keys(v!)).toEqual(['売上', '合計']);
    expect(v!['売上']).toMatchObject({ ok: true, kind: 'dataset', columnTypes: ['TEXT', 'INTEGER'] });
  });

  it('🔴 天井を超えるビューは黙って落とさず、理由つきの断りとして入れる', async () => {
    const v = await buildPortableViews(DATA_BODY, fakeDataflow((n) => (n === '売上' ? 1 : 500)), 4_000);
    expect(v!['売上']!.ok).toBe(true);
    expect(v!['合計']).toEqual({ ok: false, error: PORTABLE_VIEW_TOO_LARGE });
    // 🔑 焼いた全体は天井の内
    expect(new TextEncoder().encode(JSON.stringify(v)).length).toBeLessThanOrEqual(4_000);
    // 既定の天井は 1.5 MB
    expect(PORTABLE_VIEWS_MAX_BYTES).toBe(1_500_000);
    const big = await buildPortableViews(DATA_BODY, fakeDataflow(() => 500));
    expect(big!['合計']!.ok).toBe(true);
  });
});

describe('bakeFigures(本文の指紋)', () => {
  const PLACE =
    '<div class="pkc-gpu-chart-placeholder" data-pkc-gpu-chart-src="{&quot;source&quot;:&quot;view:v&quot;}" data-pkc-md-block-kind="chart"><pre><code>x</code></pre></div>';
  it('🔴 同じキャッシュを共有しても、GPU のグラフは本文ごとに焼く(ノートをまたいで混ざらない)', async () => {
    const seen: Array<string | undefined> = [];
    const bakers: FigureBakers = {
      vector: async () => null,
      raster: async (_k, _s, _p, _sz, body) => {
        seen.push(body);
        return { blob: new Blob([body ?? 'none']), cssWidth: 10 };
      },
    };
    const cache = new Map<string, string | null>();
    const a = await bakeFigures(PLACE, bakers, cache, 'ノート A');
    const b = await bakeFigures(PLACE, bakers, cache, 'ノート B');
    const a2 = await bakeFigures(PLACE, bakers, cache, 'ノート A');
    expect(seen).toEqual(['ノート A', 'ノート B']);
    expect(a).not.toBe(b);
    expect(a2).toBe(a);
    const bin = atob(/base64,([^"]+)/.exec(b)![1]!);
    expect(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))).toBe('ノート B');
  });
  it('🔑 他の産出器の呼び方は変えない(本文を添えない)', async () => {
    const calls: unknown[][] = [];
    const bakers: FigureBakers = {
      vector: async () => null,
      raster: async (...args) => {
        calls.push(args);
        return { blob: new Blob(['p']), cssWidth: 10 };
      },
    };
    const chart =
      '<div class="pkc-chart-placeholder" data-pkc-chart-src="{}" data-pkc-md-block-kind="chart"><pre><code>x</code></pre></div>';
    await bakeFigures(chart, bakers, new Map(), 'BODY');
    expect(calls).toEqual([['chart', '{}']]);
  });
});

describe('writePortableHtml(データフローの無いノート)', () => {
  function source(body: string): ArchiveSource {
    const meta = { lid: 'n1', title: 'n1', archetype: 'text', created_at: null, updated_at: null, entry_order: 1, status: null, date: null, archived: 0 };
    return {
      cid: 'c1',
      title: 'テスト',
      listEntryMetas: async () => [meta],
      listBodies: async () => ({ rows: [{ lid: 'n1', body }], done: true }),
      listRelations: async () => [],
      listAssetMetas: async () => [],
      getAssetBlob: async () => null,
    } as unknown as ArchiveSource;
  }
  it('🔴 評価器を渡しても出力は 1 バイトも変わらず、評価器は呼ばれない', async () => {
    const body = `# 本文\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${F}sql\nSELECT 1\n${F}\n\n${F}html\n<p>w</p>\n${F}\n`;
    const log: string[] = [];
    const go = async (df?: PortableDataflow) =>
      (await writePortableHtml(source(body), '2026-11-29T00:00:00.000Z', (t, o) => renderMarkdown(t, o), false, undefined, undefined, undefined, undefined, df)).blob.text();
    const plain = await go();
    const withDf = await go(fakeDataflow(() => 1, log));
    expect(withDf).toBe(plain);
    expect(log).toEqual([]);
    // ウィジェットの箱が在る(ctx は焼かれる)ことを確かめておく ── 空振りにしない
    expect(plain).toContain('"ctx":{');
    expect(plain).not.toContain('"views"');
  });
});
