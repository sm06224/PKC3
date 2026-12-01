/** @vitest-environment happy-dom */
/**
 * 🔴 **データフロー図のボタンとパネル**(v4.3 Phase 3 / #2130)。
 *
 * 守る主張:
 * 1. データセット / ビューの在るノートにだけ「データフロー図」ボタン(件数つき)を出す。通常のノートでは
 *    置き場を空にし、評価器も作らない(定常コスト 0)
 * 2. ボタンでパネルを開閉でき、閉じるボタンでも閉じる。開くまで SVG を作らない
 * 3. ノードを押す / Enter で、本文の該当ブロックへ移動して一瞬強調する(前付けの行数をずらして引く)
 * 4. 開いても評価を起こさず、既に評価した答え(行数・器・評価エラー)を札に反映し、後から終わった評価でも描き直す
 * 5. 別のノートへ移ったら閉じる
 * 6. (#2138 ⑥)送っている最中の描き直しで焦点を戻しても送りを打ち消さない(`preventScroll`)/ 畳んだ章の中の塊へも届く
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DataflowLineageControl,
  LINEAGE_FLASH_ATTR,
  LINEAGE_FLASH_MS,
  findBlockForLine,
} from '../../src/adapter/ui/render/dataflow-lineage';
import { DataflowEngine } from '../../src/adapter/ui/render/dataflow-engine';
import { applyHeadingFold, toggleHeadingFold } from '../../src/adapter/ui/render/heading-fold';
import type { DataflowEvalRequest, DataflowEvalResult } from '../../src/features/dataflow/eval-request';
import { bodyBelowFrontmatter } from '../../src/features/markdown/frontmatter';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';

const F = '```';
const STARTER = [
  '---',
  'title: x',
  '---',
  '# 表とグラフ',
  '',
  `${F}csv name=売上`,
  '地域,金額',
  '東,1',
  '西,2',
  F,
  '',
  '段落',
  '',
  `${F}sql view=地域別`,
  'SELECT 地域, sum(金額) AS 計 FROM 売上 GROUP BY 地域',
  F,
  '',
  `${F}chart`,
  '{ "source": "view:地域別", "title": "地域別グラフ" }',
  F,
].join('\n');

const PLAIN = '# 普通のノート\n\n本文だけ。\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';

function setup(body: string, engine = new DataflowEngine({ run: null })) {
  document.body.innerHTML = '';
  const slot = document.createElement('div');
  const host = document.createElement('div');
  host.innerHTML = renderMarkdown(bodyBelowFrontmatter(body), { sourceLineAnchors: true });
  document.body.append(slot, host);
  let made = 0;
  const ctl = new DataflowLineageControl(() => {
    made += 1;
    return engine;
  });
  ctl.sync(slot, host, 'n1', body);
  return { slot, host, ctl, engine, made: () => made };
}

const click = (el: Element | null): void => {
  expect(el).not.toBeNull();
  el!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};

afterEach(() => {
  vi.useRealTimers();
});

describe('DataflowLineageControl', () => {
  it('通常のノートではボタンもパネルも出さず、評価器も作らない', () => {
    const { slot, made } = setup(PLAIN);
    expect(slot.hidden).toBe(true);
    expect(slot.childElementCount).toBe(0);
    expect(slot.querySelector('[data-pkc-lineage-toggle]')).toBeNull();
    expect(made()).toBe(0);
  });

  it('データセットとビューの在るノートにボタン(件数つき)を出し、開くまで SVG を作らない', () => {
    const { slot } = setup(STARTER);
    expect(slot.hidden).toBe(false);
    const btn = slot.querySelector('[data-pkc-lineage-toggle]')!;
    expect(btn.textContent).toContain('データフロー図');
    expect(slot.querySelector('[data-pkc-lineage-count]')!.textContent).toBe('2');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(slot.querySelector('svg')).toBeNull();
  });

  it('ボタンで開き、閉じるボタンと再押下で閉じる', () => {
    const { slot, ctl } = setup(STARTER);
    click(slot.querySelector('[data-pkc-lineage-toggle]'));
    expect(ctl.isOpen).toBe(true);
    const nodes = [...slot.querySelectorAll('[data-pkc-lineage-node]')].map((n) => n.getAttribute('data-pkc-lineage-node'));
    expect(nodes).toEqual(['ds:売上', 'view:地域別', expect.stringMatching(/^chart:\d+$/)]);
    expect(slot.querySelectorAll('[data-pkc-lineage-edge]').length).toBe(2);
    expect(slot.querySelector('[data-pkc-lineage-toggle]')!.getAttribute('aria-expanded')).toBe('true');
    click(slot.querySelector('[data-pkc-lineage-close]'));
    expect(ctl.isOpen).toBe(false);
    expect(slot.querySelector('svg')).toBeNull();
    click(slot.querySelector('[data-pkc-lineage-toggle]'));
    click(slot.querySelector('[data-pkc-lineage-toggle]'));
    expect(slot.querySelector('[data-pkc-lineage-panel]')).toBeNull();
  });

  it('ノードを押すと本文の該当ブロックへ移動して一瞬強調する(前付けをずらす)', () => {
    vi.useFakeTimers();
    const { slot, host, ctl } = setup(STARTER);
    ctl.setOpen(true);
    const scrolled: Element[] = [];
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this);
    };
    try {
      click(slot.querySelector('[data-pkc-lineage-node^="chart:"]'));
      const target = scrolled[0] as HTMLElement;
      expect(target).toBeDefined();
      // 押した先はグラフの囲み(view:地域別 を引く JSON を中に持つ塊)
      expect(target.textContent).toContain('view:地域別');
      expect(target.hasAttribute(LINEAGE_FLASH_ATTR)).toBe(true);
      vi.advanceTimersByTime(LINEAGE_FLASH_MS + 10);
      expect(target.hasAttribute(LINEAGE_FLASH_ATTR)).toBe(false);

      // Enter でも跳ぶ(ビュー → sql の囲み)
      const v = slot.querySelector<SVGGElement>('[data-pkc-lineage-node="view:地域別"]')!;
      v.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect((scrolled[1] as HTMLElement).textContent).toContain('GROUP BY');
      // データセット → csv の囲み
      click(slot.querySelector('[data-pkc-lineage-node="ds:売上"]'));
      expect((scrolled[2] as HTMLElement).textContent).toContain('西');
      expect(host.contains(scrolled[2]!)).toBe(true);
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
  });

  /**
   * 🔴 #2138 ⑥ ── ノードを押して本文へ滑らかに送っている最中に、評価が終わって図が描き直される(札の反映)。
   * 押したノードへ焦点を戻す `focus()` に `preventScroll` が無いと、Chromium は**送りを止めて図の位置へ引き戻す**
   * (印刷レイアウト表示・長いノートで「ノードを押しても本文へ移動しない」の実体)。
   */
  it('🔴 送っている最中の描き直しで焦点を戻すとき、送りを打ち消さない(preventScroll)', async () => {
    const run = (): Promise<DataflowEvalResult> =>
      Promise.resolve({ columns: ['地域', '計'], rows: [['東', 1]], columnTypes: ['TEXT', 'INTEGER'], truncated: false, ms: 1 });
    const engine = new DataflowEngine({ run, readAsset: null, runDuck: null });
    const { slot, ctl } = setup(STARTER, engine);
    ctl.setOpen(true);
    const node = slot.querySelector<SVGGElement>('[data-pkc-lineage-node^="chart:"]')!;
    const id = node.getAttribute('data-pkc-lineage-node');
    node.focus();
    const opts: Array<FocusOptions | undefined> = [];
    const orig = SVGElement.prototype.focus;
    SVGElement.prototype.focus = function (this: SVGElement, o?: FocusOptions) {
      opts.push(o);
      orig.call(this, o);
    };
    try {
      await engine.evaluate(STARTER, '地域別');
      await Promise.resolve();
      await Promise.resolve();
    } finally {
      SVGElement.prototype.focus = orig;
    }
    // 描き直された(札に行数が出た)うえで、同じノードへ焦点が戻っている
    expect(slot.querySelector('[data-pkc-lineage-node="view:地域別"]')!.textContent).toContain('1 行');
    expect(document.activeElement?.getAttribute('data-pkc-lineage-node')).toBe(id);
    expect(opts.length, '描き直しで焦点を戻していない(前提が崩れている)').toBeGreaterThan(0);
    for (const o of opts) expect(o?.preventScroll, '焦点の戻しが送りを打ち消す').toBe(true);
  });

  it('🔴 畳んだ章の中の塊へも届く(覆っている畳みを開いてから送る。目次と同じ道筋)', () => {
    const body = ['# 前の章', '', '段落', '', '# 表の章', '', `${F}csv name=売上`, '地域,金額', '東,1', F, ''].join('\n');
    const { slot, host, ctl } = setup(body);
    applyHeadingFold(host);
    toggleHeadingFold([...host.querySelectorAll('h1')][1]!);
    const csv = [...host.querySelectorAll<HTMLElement>('[data-pkc-source-line]')].find((e) => e.textContent?.includes('東'))!;
    let top: HTMLElement = csv;
    while (top.parentElement !== host) top = top.parentElement!;
    expect(top.hidden, '前提が崩れている(畳めていない)').toBe(true);
    ctl.setOpen(true);
    const scrolled: Element[] = [];
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this);
    };
    try {
      click(slot.querySelector('[data-pkc-lineage-node="ds:売上"]'));
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
    expect(scrolled.length).toBeGreaterThan(0);
    expect(top.hidden, '畳んだ章を開かずに送っている(display:none への送りは無言の no-op)').toBe(false);
  });

  it('findBlockForLine は前付けの行数を引いて探す(ずらさないと別の塊)', () => {
    const { host } = setup(STARTER);
    const lines = STARTER.split('\n');
    const csvLine = lines.indexOf(`${F}csv name=売上`);
    expect(findBlockForLine(host, STARTER, csvLine)!.textContent).toContain('東');
    const sqlLine = lines.indexOf(`${F}sql view=地域別`);
    expect(findBlockForLine(host, STARTER, sqlLine)!.textContent).toContain('GROUP BY');
    // 前付けの無い本文として引くと 3 行ずれ、sql の囲みには当たらない
    expect(findBlockForLine(host, bodyBelowFrontmatter(STARTER), sqlLine)?.textContent ?? '').not.toContain('GROUP BY');
  });

  it('開いても評価を起こさず、評価し終えた答え(行数・器・エラー)を反映する', async () => {
    const calls: DataflowEvalRequest[] = [];
    const run = (input: DataflowEvalRequest): Promise<DataflowEvalResult> => {
      calls.push(input);
      return Promise.resolve({ columns: ['地域', '計'], rows: [['東', 1], ['西', 2]], columnTypes: ['TEXT', 'INTEGER'], truncated: false, ms: 1 });
    };
    const engine = new DataflowEngine({ run, readAsset: null, runDuck: null });
    const { slot, ctl } = setup(STARTER, engine);
    ctl.setOpen(true);
    expect(calls.length).toBe(0);
    expect(slot.querySelector('[data-pkc-lineage-node="view:地域別"]')!.textContent).not.toContain('2 行');
    // 本文の下見が評価した(別の消費者)── 開いている図が描き直される
    await engine.evaluate(STARTER, '地域別');
    await Promise.resolve();
    await Promise.resolve();
    const v = slot.querySelector('[data-pkc-lineage-node="view:地域別"]')!;
    expect(v.textContent).toContain('2 行');
    expect(v.textContent).toContain('ビュー · SQLite');
  });

  it('評価エラーは赤く、問題の一覧は無い(静的には正しい)', async () => {
    const engine = new DataflowEngine({
      run: () => Promise.reject(new Error('no such column: 謎')),
      readAsset: null,
      runDuck: null,
    });
    const { slot, ctl } = setup(STARTER, engine);
    await engine.evaluate(STARTER, '地域別');
    ctl.setOpen(true);
    const v = slot.querySelector('[data-pkc-lineage-node="view:地域別"]')!;
    expect(v.getAttribute('data-pkc-lineage-error')).toBe('eval');
    expect(v.textContent).toContain('評価エラー');
  });

  it('循環・見つからない名前はエラーの要約に行の番号つきで出て、押すと跳ぶ', () => {
    const body = [
      `${F}csv name=t`,
      'a',
      '1',
      F,
      `${F}sql view=甲`,
      'SELECT * FROM 乙',
      F,
      `${F}sql view=乙`,
      'SELECT * FROM 甲',
      F,
      `${F}chart`,
      '{ "source": "view:無い" }',
      F,
    ].join('\n');
    const { slot, ctl } = setup(body);
    expect(slot.querySelector('[data-pkc-lineage-warn]')!.textContent).toMatch(/問題 \d+ 件/);
    ctl.setOpen(true);
    const items = [...slot.querySelectorAll('[data-pkc-lineage-problems] li')].map((li) => li.textContent);
    expect(items.some((t) => t?.includes('循環'))).toBe(true);
    expect(items.some((t) => t?.includes('無い'))).toBe(true);
    expect(slot.querySelectorAll('[data-pkc-lineage-error]').length).toBeGreaterThan(2);
  });

  it('別のノートへ移ったら閉じ、通常のノートなら置き場を空にする', () => {
    const { slot, host, ctl } = setup(STARTER);
    ctl.setOpen(true);
    ctl.sync(slot, host, 'n2', STARTER);
    expect(ctl.isOpen).toBe(false);
    expect(slot.querySelector('[data-pkc-lineage-panel]')).toBeNull();
    ctl.sync(slot, host, 'n3', PLAIN);
    expect(slot.hidden).toBe(true);
    expect(slot.childElementCount).toBe(0);
  });

  it('Enter でボタンを押しても焦点がボタンに残る(作り直しで本文へ落ちない)', () => {
    const { slot } = setup(STARTER);
    const btn = slot.querySelector<HTMLButtonElement>('[data-pkc-lineage-toggle]')!;
    btn.focus();
    click(btn);
    const now = document.activeElement;
    expect(now?.hasAttribute('data-pkc-lineage-toggle')).toBe(true);
    expect(now?.getAttribute('aria-expanded')).toBe('true');
  });

  it('印が消えたノートは閉じる(同じノートで印が戻っても勝手に開かない)', () => {
    const { slot, host, ctl } = setup(STARTER);
    ctl.setOpen(true);
    ctl.sync(slot, host, 'n1', PLAIN);
    ctl.sync(slot, host, 'n1', STARTER);
    expect(ctl.isOpen).toBe(false);
    expect(slot.querySelector('[data-pkc-lineage-panel]')).toBeNull();
  });

  it('評価器が作り直されたら(release の後)新しい評価器を聞き直す', async () => {
    const ok = (): Promise<DataflowEvalResult> =>
      Promise.resolve({ columns: ['a'], rows: [[1], [2], [3]], columnTypes: ['INTEGER'], truncated: false, ms: 1 });
    let engine = new DataflowEngine({ run: ok, readAsset: null, runDuck: null });
    document.body.innerHTML = '';
    const slot = document.createElement('div');
    const host = document.createElement('div');
    document.body.append(slot, host);
    const ctl = new DataflowLineageControl(() => engine);
    ctl.sync(slot, host, 'n1', STARTER);
    ctl.setOpen(true);
    engine.release();
    engine = new DataflowEngine({ run: ok, readAsset: null, runDuck: null });
    ctl.sync(slot, host, 'n1', STARTER);
    await engine.evaluate(STARTER, '地域別');
    await Promise.resolve();
    await Promise.resolve();
    expect(slot.querySelector('[data-pkc-lineage-node="view:地域別"]')!.textContent).toContain('3 行');
  });

  it('主の枠と留めた枠で図を並べても、矢じりの id が重ならない', () => {
    const a = setup(STARTER);
    a.ctl.setOpen(true);
    const slot2 = document.createElement('div');
    document.body.append(slot2);
    const ctl2 = new DataflowLineageControl(() => a.engine);
    ctl2.sync(slot2, a.host, 'n1', STARTER);
    ctl2.setOpen(true);
    const ids = [...document.querySelectorAll('marker')].map((m) => m.id);
    expect(ids.length).toBe(4);
    expect(new Set(ids).size).toBe(4);
    // 辺が引く矢じりは、同じ図の中の marker
    for (const svg of document.querySelectorAll('svg')) {
      const own = new Set([...svg.querySelectorAll('marker')].map((m) => m.id));
      for (const p of svg.querySelectorAll('[data-pkc-lineage-edge]')) {
        expect(own.has(/url\(#([^)]+)\)/.exec(p.getAttribute('marker-end') ?? '')?.[1] ?? '')).toBe(true);
      }
    }
  });

  it('findBlockForLine は入れ子で同じ始まりなら内側を採る', () => {
    const host = document.createElement('div');
    host.innerHTML =
      '<div data-pkc-source-line="2" data-pkc-source-end="6" id="outer"><div data-pkc-source-line="3" data-pkc-source-end="5" id="mid"><p data-pkc-source-line="3" data-pkc-source-end="5" id="inner">x</p></div></div>';
    expect(findBlockForLine(host, 'a', 4)!.id).toBe('inner');
    expect(findBlockForLine(host, 'a', 3)!.id).toBe('mid');
  });
});

describe('DataflowEngine の評価し終えた答えの控え', () => {
  const answer = (rows: number): DataflowEvalResult => ({
    columns: ['a'],
    rows: Array.from({ length: rows }, (_, i) => [i]),
    columnTypes: ['INTEGER'],
    truncated: false,
    ms: 1,
  });

  it('本文が変わったら控えを捨てる(古い本文の行数を出さない)', async () => {
    const engine = new DataflowEngine({ run: () => Promise.resolve(answer(2)), readAsset: null, runDuck: null });
    await engine.evaluate(STARTER, '地域別');
    expect(engine.settledStatus().get('地域別')).toMatchObject({ ok: true, rows: 2 });
    engine.graph(`${STARTER}\n\n追記`);
    expect(engine.settledStatus().size).toBe(0);
  });

  it('評価の途中で本文が変わったら、遅れて返った答えは控えず、通知もしない', async () => {
    let resolve: (r: DataflowEvalResult) => void = () => undefined;
    const engine = new DataflowEngine({
      run: () => new Promise<DataflowEvalResult>((r) => (resolve = r)),
      readAsset: null,
      runDuck: null,
    });
    let calls = 0;
    engine.onSettled(() => (calls += 1));
    const pending = engine.evaluate(STARTER, '地域別');
    await new Promise((r) => setTimeout(r, 0));
    engine.graph(`${STARTER}\n\n追記`);
    resolve(answer(5));
    await pending;
    await Promise.resolve();
    expect(engine.settledStatus().size).toBe(0);
    expect(calls).toBe(0);
  });

  it('release の後は通知しない', async () => {
    const engine = new DataflowEngine({ run: () => Promise.resolve(answer(1)), readAsset: null, runDuck: null });
    let calls = 0;
    engine.onSettled(() => (calls += 1));
    await engine.evaluate(STARTER, '地域別');
    expect(calls).toBe(1);
    engine.release();
    await engine.evaluate(STARTER, '地域別');
    expect(calls).toBe(1);
    // 外した購読は鳴らない
    const off = engine.onSettled(() => (calls += 10));
    off();
    await engine.evaluate(STARTER, '地域別');
    expect(calls).toBe(1);
  });
});
