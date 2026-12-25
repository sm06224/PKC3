/**
 * 調べるための spec(merge しない、#2267)── 現在行の線の 1 打鍵の仕事を、trace の名前ごとに分ける。
 */
import { test } from '@playwright/test';
import { gotoApp, createEntry, dismissAnnounce, useSplitEditor } from './helpers';

test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

test('#2267 内訳', async ({ page }) => {
  test.setTimeout(120_000);
  await gotoApp(page);
  await createEntry(page, 'text');
  await dismissAnnounce(page);
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.click();
  const big = Array.from({ length: 5000 }, (_, i) => `行 ${String(i)} ${'あいうえお'.repeat(3)}`).join('\n');
  await ta.evaluate((el: HTMLTextAreaElement, v: string) => {
    el.value = v;
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }, big);
  const KEYS = 30;
  const typing = (mark: string | null): Promise<number> =>
    ta.evaluate(
      async (el: HTMLTextAreaElement, [m, keys]: readonly [string | null, number]) => {
        const mid = Math.floor(el.value.length / 2);
        el.focus();
        el.setSelectionRange(mid, mid);
        const raf = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
        await raf();
        if (m !== null) performance.mark(`${m}:b`);
        const t0 = performance.now();
        for (let i = 0; i < keys; i += 1) {
          document.execCommand('insertText', false, 'x');
          await raf();
          await raf();
        }
        const wall = (performance.now() - t0) / keys;
        if (m !== null) performance.mark(`${m}:e`);
        return wall;
      },
      [mark, KEYS] as const,
    );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: {
      includedCategories: ['toplevel', 'blink.user_timing', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking', 'blink', 'cc', 'gpu'],
      excludedCategories: ['*'],
    },
  });
  const results: Record<string, number> = {};
  for (const round of [1, 2]) {
    await page.evaluate(() => localStorage.setItem('pkc3.current-line', '0'));
    await typing(null);
    results[`off${round}`] = await typing(`off${round}`);
    await page.evaluate(() => localStorage.removeItem('pkc3.current-line'));
    await typing(null);
    results[`on${round}`] = await typing(`on${round}`);
  }
  const complete = new Promise<{ stream?: string }>((res) => cdp.once('Tracing.tracingComplete', res));
  await cdp.send('Tracing.end');
  const { stream } = await complete;
  const parts: string[] = [];
  for (;;) {
    const chunk = await cdp.send('IO.read', { handle: stream!, size: 1 << 20 });
    parts.push(chunk.base64Encoded === true ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data);
    if (chunk.eof) break;
  }
  type Ev = { name?: string; ph?: string; ts?: number; dur?: number; tdur?: number; pid?: number; tid?: number; cat?: string; args?: Record<string, unknown> };
  const parsed = JSON.parse(parts.join('')) as Ev[] | { traceEvents?: Ev[] };
  const events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? []);
  const table: Record<string, Record<string, number>> = {};
  for (const w of ['off1', 'on1', 'off2', 'on2']) {
    const b = events.find((e) => e.name === `${w}:b`);
    const e2 = events.find((e) => e.name === `${w}:e`);
    if (!b || !e2) continue;
    const by: Record<string, number> = {};
    // 主のスレッド(印を打ったスレッド)の X / B-E の仕事を名前ごとに
    for (const e of events) {
      if (e.ph !== 'X' || e.pid !== b.pid || e.tid !== b.tid) continue;
      if ((e.ts ?? -1) < b.ts! || (e.ts ?? Infinity) > e2.ts!) continue;
      const v = typeof e.tdur === 'number' ? e.tdur : (e.dur ?? 0);
      by[e.name ?? '?'] = (by[e.name ?? '?'] ?? 0) + v / 1000 / KEYS;
    }
    // ほかのスレッド(合成・ラスタ)も合計だけ
    let other = 0;
    for (const e of events) {
      if (e.ph !== 'X' || (e.pid === b.pid && e.tid === b.tid)) continue;
      if ((e.ts ?? -1) < b.ts! || (e.ts ?? Infinity) > e2.ts!) continue;
      other += (typeof e.tdur === 'number' ? e.tdur : (e.dur ?? 0)) / 1000 / KEYS;
    }
    by['(ほかのスレッドの合計)'] = other;
    table[w] = by;
  }
  // 🔍 窓ごとに、長い仕事の上位と、見た目の再計算の理由(invalidationTracking)を数える
  for (const w of ['off1', 'on1', 'off2', 'on2']) {
    const b = events.find((e) => e.name === `${w}:b`);
    const e2 = events.find((e) => e.name === `${w}:e`);
    if (!b || !e2) continue;
    const inWin = events.filter((e) => (e.ts ?? -1) >= b.ts! && (e.ts ?? Infinity) <= e2.ts! && e.pid === b.pid);
    const recalcs = inWin
      .filter((e) => e.name === 'UpdateLayoutTree' && e.ph === 'X')
      .sort((x, y) => (y.dur ?? 0) - (x.dur ?? 0))
      .slice(0, 4)
      .map((e) => `${((e.dur ?? 0) / 1000).toFixed(1)}ms@${(((e.ts ?? 0) - b.ts!) / 1000).toFixed(0)} ${JSON.stringify(e.args ?? {}).slice(0, 160)}`);
    console.log(`CL-RECALC ${w} ${recalcs.join(' || ')}`);
    const reasons: Record<string, number> = {};
    for (const e of inWin) {
      if (!String(e.cat ?? '').includes('invalidationTracking')) continue;
      const d = (e.args?.data ?? {}) as Record<string, unknown>;
      const k = `${e.name}:${String(d.reason ?? d.invalidationSet ?? '')}:${String(d.nodeName ?? '').slice(0, 40)}`;
      reasons[k] = (reasons[k] ?? 0) + 1;
    }
    const top = Object.entries(reasons).sort((x, y) => y[1] - x[1]).slice(0, 12);
    console.log(`CL-INVAL ${w} ${JSON.stringify(top)}`);
  }
  const names = new Set<string>();
  for (const w of Object.values(table)) for (const [k, v] of Object.entries(w)) if (v > 0.05) names.add(k);
  const rows = [...names]
    .map((n) => [n, ...['off1', 'on1', 'off2', 'on2'].map((w) => (table[w]?.[n] ?? 0).toFixed(2))])
    .sort((a, b) => Number(b[2]) - Number(a[2]));
  console.log(`CL-BREAKDOWN wall ${JSON.stringify(results)}`);
  for (const r of rows) console.log(`CL-BREAKDOWN ${r.join(' | ')}`);
});
