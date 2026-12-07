/** @vitest-environment happy-dom */
/**
 * 🔴 **#2170 段 2 ── 追記欄の季節の演出**(描く・止める・隠す・戻す)。
 *
 * 観測点:
 * - 動いているか = **コマ(`requestAnimationFrame`)を頼んでいるか**(手で回す作り物のコマの列で数える)
 * - 描いたか = canvas の 2D に描く呼び出しの数(作り物の 2D が数える)
 * - 出ているか = 帯と `演出を隠す ×` の `hidden`
 * ⚠ happy-dom の canvas は 2D を返さない(描けない環境ではコマを回さない ── 製品の作法)ので、作り物の 2D を差し込む。
 * ⚠ 見た目(粒が上端に溜まる・5 幅で 1 段・押す所を塞がない)は実ブラウザの `tests/smoke/append-ui.smoke.spec.ts`。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { AppendBoxRenderer } from '../../src/adapter/ui/render/append-box';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { buildChoiceRow } from '../../src/adapter/ui/render/choice-buttons';
import {
  APPEND_SEASON_HIDDEN_NOTE,
  APPEND_SEASON_RUNNING_ATTR,
  AppendSeasonLayer,
  luminance,
} from '../../src/adapter/ui/render/append-season';
import { appAppendSeason, AppendSeasonStore, APPEND_SEASON_KEY } from '../../src/adapter/ui/render/append-season-setting';
import { APPEND_SEASON_SELECT_FIELD, APPEND_SEASON_VALUE_ATTR } from '../../src/adapter/ui/render/settings/append-season';
import { APPEND_SEASON_CHOICES } from '../../src/features/append-season';
import { SKIPPED_KEYS } from '../../src/features/settings/settings-file';

function meta(lid: string): EntryMeta {
  return {
    lid,
    title: 't-' + lid,
    archetype: 'text',
    createdAt: null,
    updatedAt: null,
    entryOrder: 1,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

/** 手で回すコマの列。`pending` = 頼まれていて、まだ回していない数。 */
const frames = {
  next: 1,
  queue: new Map<number, (t: number) => void>(),
  now: 0,
  get pending(): number {
    return this.queue.size;
  },
  /** 列を 1 周回す(回す間に頼まれた分は次の周)。 */
  flush(times = 1): void {
    for (let i = 0; i < times; i++) {
      const cbs = [...this.queue.values()];
      this.queue.clear();
      this.now += 40;
      for (const cb of cbs) cb(this.now);
    }
  },
};
let drawCalls = 0;

function fakeCtx(): CanvasRenderingContext2D {
  const grad = { addColorStop: () => undefined };
  return new Proxy({} as CanvasRenderingContext2D, {
    get(_t, k) {
      if (k === 'createRadialGradient' || k === 'createLinearGradient') return () => grad;
      if (typeof k === 'string' && /^(fill|stroke|arc|ellipse|moveTo|lineTo|bezierCurveTo|quadraticCurveTo|fillRect)$/.test(k))
        return () => {
          drawCalls += 1;
        };
      return () => undefined;
    },
    set: () => true,
  });
}

beforeEach(() => {
  localStorage.clear();
  frames.queue.clear();
  drawCalls = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = frames.next++;
    frames.queue.set(id, cb as (t: number) => void);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.queue.delete(id);
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(fakeCtx as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.textContent = '';
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  localStorage.clear();
});

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup(setting: string | null = 'summer') {
  if (setting !== null) localStorage.setItem(APPEND_SEASON_KEY, setting);
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  document.body.append(root);
  const d = new Dispatcher();
  const regions = buildShell(root);
  const box = new AppendBoxRenderer(regions.append);
  d.onState((s) => box.render(s));
  const showStatus = vi.fn();
  // 設定画面の列(同じ 1 つを読み書きする ── 双方向の観測点)
  const settings = buildChoiceRow({
    field: APPEND_SEASON_SELECT_FIELD,
    ariaLabel: '季節の演出',
    action: 'set-append-season',
    dataAttr: APPEND_SEASON_VALUE_ATTR,
    choices: APPEND_SEASON_CHOICES.map((c) => ({ id: c.id, label: c.label })),
    currentId: '',
  });
  root.append(settings);
  bindActions(root, d, { showStatus });
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('n1')], relations: [] });
  d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
  d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '本文\n' });
  const q = <T extends HTMLElement>(s: string): T => root.querySelector<T>(s)!;
  const canvas = q<HTMLCanvasElement>('[data-pkc-field="append-season"]');
  const chip = q<HTMLButtonElement>('[data-pkc-action="hide-append-season"]');
  const pressed = (): string | null =>
    settings.querySelector(`[${APPEND_SEASON_VALUE_ATTR}][aria-pressed="true"]`)?.getAttribute(APPEND_SEASON_VALUE_ATTR) ?? null;
  return { root, d, box, q, canvas, chip, settings, pressed, showStatus, shell: q<HTMLElement>('[data-pkc-region="shell"]') };
}

describe('出す・描く', () => {
  it('🔴 打てる追記欄で、選んだ季節の帯と `演出を隠す ×` が出て、コマが回って粒を描く', () => {
    const { canvas, chip } = setup('summer');
    expect(canvas.hidden).toBe(false);
    expect(chip.hidden).toBe(false);
    expect(canvas.getAttribute('data-pkc-season')).toBe('summer');
    expect(canvas.hasAttribute(APPEND_SEASON_RUNNING_ATTR)).toBe(true);
    expect(frames.pending, 'コマを頼んでいない').toBe(1);
    frames.flush(5);
    expect(drawCalls, '粒を 1 つも描いていない').toBeGreaterThan(0);
    expect(frames.pending, '回し続けていない').toBe(1);
  });

  it('🔴 5 季節すべてで描く(季節を替えると帯の季節も替わる)', () => {
    const { canvas, settings } = setup('spring');
    for (const s of ['spring', 'rainy', 'summer', 'autumn', 'winter'] as const) {
      settings.querySelector<HTMLElement>(`[${APPEND_SEASON_VALUE_ATTR}="${s}"]`)!.click();
      drawCalls = 0;
      frames.flush(3);
      expect(canvas.getAttribute('data-pkc-season'), s).toBe(s);
      expect(drawCalls, `${s} で何も描いていない`).toBeGreaterThan(0);
      expect(frames.pending, `${s} でコマが 2 本以上走っている`).toBe(1);
    }
  });

  it('🔴 演出の帯は押す所を持たず、読み上げにも出ない(aria-hidden + CSS の pointer-events: none)', () => {
    const { canvas, chip } = setup('summer');
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
    expect(chip.getAttribute('aria-label')).toBe('季節の演出を隠す');
    expect(chip.title).toContain('いつでも戻せます');
    const css = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /\[data-pkc-field='append-season'\]\s*\{([^}]*)\}/.exec(css);
    expect(rule, '帯の規則が無い(検査の空振り)').not.toBeNull();
    expect(rule![1]).toMatch(/pointer-events:\s*none/);
    expect(rule![1]).toMatch(/position:\s*absolute/);
  });
});

describe('隠す・戻す(双方向)', () => {
  it('🔴 `演出を隠す ×` で「オフ」を保存し、戻し方を案内し、その場で止まる / 設定画面の列も「オフ」になる', () => {
    const { canvas, chip, showStatus, pressed } = setup('summer');
    frames.flush(2);
    chip.click();
    expect(localStorage.getItem(APPEND_SEASON_KEY)).toBe('off');
    expect(appAppendSeason.setting()).toBe('off');
    expect(showStatus).toHaveBeenCalledWith(APPEND_SEASON_HIDDEN_NOTE);
    expect(APPEND_SEASON_HIDDEN_NOTE).toContain('設定の「表示」');
    expect(canvas.hidden).toBe(true);
    expect(chip.hidden).toBe(true);
    expect(canvas.hasAttribute(APPEND_SEASON_RUNNING_ATTR)).toBe(false);
    expect(frames.pending, 'オフにしたのにコマが残っている').toBe(0);
    frames.flush(3);
    expect(frames.pending, 'オフの後にコマを頼み直した').toBe(0);
    expect(pressed()).toBe('off');
  });

  it('🔴 オフの後、設定画面で別の季節(夏・ほたる)を選ぶと、その場で戻る', () => {
    const { canvas, chip, settings, pressed } = setup('off');
    expect(canvas.hidden).toBe(true);
    expect(frames.pending).toBe(0);
    settings.querySelector<HTMLElement>(`[${APPEND_SEASON_VALUE_ATTR}="summer"]`)!.click();
    expect(localStorage.getItem(APPEND_SEASON_KEY)).toBe('summer');
    expect(canvas.hidden).toBe(false);
    expect(chip.hidden).toBe(false);
    expect(canvas.getAttribute('data-pkc-season')).toBe('summer');
    expect(frames.pending).toBe(1);
    expect(pressed()).toBe('summer');
  });

  it('🔴 端末ごとの設定として運ばない(`SKIPPED_KEYS` に理由つきで載る)', () => {
    const e = SKIPPED_KEYS.find((k) => k.key === APPEND_SEASON_KEY);
    expect(e, 'SKIPPED_KEYS に無い').toBeDefined();
    expect(e!.why).toContain('#2170');
  });
});

describe('🔴 完全停止(rAF 0)', () => {
  it('動きを減らす設定では出さず、コマを 1 本も頼まない / 設定が外れたら動き出す', () => {
    const listeners = new Set<() => void>();
    const mql = {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: (_t: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_t: string, fn: () => void) => listeners.delete(fn),
    };
    vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) =>
      q.includes('reduced-motion') ? mql : { matches: false, addEventListener() {}, removeEventListener() {} }) as never);
    const { canvas, chip } = setup('winter');
    expect(canvas.hidden).toBe(true);
    expect(chip.hidden).toBe(true);
    expect(frames.pending).toBe(0);
    expect(listeners.size, '動きを減らす設定の変化を見張っていない').toBe(1);
    mql.matches = false;
    for (const fn of listeners) fn();
    expect(canvas.hidden).toBe(false);
    expect(frames.pending).toBe(1);
    mql.matches = true;
    for (const fn of listeners) fn();
    expect(frames.pending).toBe(0);
  });

  it('裏のタブでは即座に止め、戻ったら再開する', () => {
    const { canvas } = setup('spring');
    expect(frames.pending).toBe(1);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frames.pending, '裏のタブでコマが残っている').toBe(0);
    expect(canvas.hasAttribute(APPEND_SEASON_RUNNING_ATTR)).toBe(false);
    frames.flush(2);
    expect(frames.pending).toBe(0);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frames.pending).toBe(1);
  });

  it('編集中は隠して止め、編集を終えたら戻る', () => {
    const { d, canvas, chip } = setup('autumn');
    expect(frames.pending).toBe(1);
    d.dispatch({ type: 'START_EDIT' });
    expect(d.getState().phase).toBe('editing');
    expect(canvas.hidden).toBe(true);
    expect(chip.hidden).toBe(true);
    expect(frames.pending, '編集中にコマが残っている').toBe(0);
    d.dispatch({ type: 'CANCEL_EDIT' });
    expect(canvas.hidden).toBe(false);
    expect(frames.pending).toBe(1);
  });

  it('追記欄を畳んでいる間は止める(CSS と同じ印 `data-pkc-hidden-panes` を見張る)', async () => {
    const { shell, canvas } = setup('rainy');
    expect(frames.pending).toBe(1);
    shell.setAttribute('data-pkc-hidden-panes', 'append');
    await tick();
    expect(canvas.hidden).toBe(true);
    expect(frames.pending, '畳んだのにコマが残っている').toBe(0);
    shell.removeAttribute('data-pkc-hidden-panes');
    await tick();
    expect(frames.pending).toBe(1);
    // 対照群: 他のペインを畳んでも止めない
    shell.setAttribute('data-pkc-hidden-panes', 'sidebar inspector');
    await tick();
    expect(frames.pending).toBe(1);
  });

  it('スマホで別のページ(祖先が inert)にいる間は止める', async () => {
    const { root, canvas } = setup('spring');
    const center = root.querySelector<HTMLElement>('[data-pkc-region="center"]')!;
    center.setAttribute('inert', '');
    await tick();
    expect(canvas.hidden).toBe(true);
    expect(frames.pending).toBe(0);
    center.removeAttribute('inert');
    await tick();
    expect(frames.pending).toBe(1);
  });

  it('別ウィンドウでは出さない', () => {
    const { box, canvas } = setup('summer');
    box.setSeasonHeld(true);
    expect(canvas.hidden).toBe(true);
    expect(frames.pending).toBe(0);
    box.setSeasonHeld(false);
    expect(frames.pending).toBe(1);
  });

  it('ノートを選んでいない(追記欄が出ない)ときは止める', () => {
    const { d, canvas } = setup('summer');
    expect(frames.pending).toBe(1);
    d.dispatch({ type: 'DESELECT_ENTRY' });
    expect(d.getState().selectedLid).toBeNull();
    expect(canvas.hidden).toBe(true);
    expect(frames.pending).toBe(0);
  });
});

describe('見張りの後始末(漏れ 0)', () => {
  function bareForm(): HTMLElement {
    const shell = document.createElement('div');
    shell.setAttribute('data-pkc-region', 'shell');
    const form = document.createElement('div');
    shell.append(form);
    document.body.append(shell);
    return form;
  }

  it('🔴 オフにすると visibilitychange / matchMedia / MutationObserver を 1 本残らず外す / dispose も同じ', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const store = new AppendSeasonStore(null);
    store.setSetting('spring');
    const layer = new AppendSeasonLayer(bareForm(), { store, month: () => 4 });
    layer.setActive(true);
    expect(layer.watcherCount()).toBeGreaterThan(0);
    expect(add.mock.calls.filter((c) => c[0] === 'visibilitychange').length).toBe(1);
    expect(layer.isRunning()).toBe(true);
    store.setSetting('off');
    layer.refresh();
    expect(layer.watcherCount()).toBe(0);
    expect(remove.mock.calls.filter((c) => c[0] === 'visibilitychange').length).toBe(1);
    expect(layer.isRunning()).toBe(false);
    expect(layer.particleCount(), 'オフなのに粒を持っている').toBe(0);
    // 戻して dispose
    store.setSetting('winter');
    layer.refresh();
    expect(layer.isRunning()).toBe(true);
    layer.dispose();
    expect(layer.watcherCount()).toBe(0);
    expect(layer.isRunning()).toBe(false);
    expect(frames.pending).toBe(0);
    // dispose の後は何をしても動かない
    layer.setActive(false);
    layer.setActive(true);
    expect(frames.pending).toBe(0);
  });

  it('🔴 自動は月から季節を選ぶ(差し替えた時計で 6 月 = 雨 / 12 月 = 雪)', () => {
    const store = new AppendSeasonStore(null);
    let month = 6;
    const layer = new AppendSeasonLayer(bareForm(), { store, month: () => month });
    layer.setActive(true);
    expect(layer.shownSeason()).toBe('rainy');
    month = 12;
    layer.refresh();
    expect(layer.shownSeason()).toBe('winter');
    layer.dispose();
  });

  it('描けない環境(2D が無い)ではコマを回さない', () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(() => null);
    const store = new AppendSeasonStore(null);
    store.setSetting('summer');
    const layer = new AppendSeasonLayer(bareForm(), { store });
    layer.setActive(true);
    expect(layer.isRunning()).toBe(false);
    expect(frames.pending).toBe(0);
    layer.dispose();
  });
});

describe('配色', () => {
  it('地の明るさでライト / ダークを分ける', () => {
    expect(luminance('rgb(255, 255, 255)')).toBeGreaterThan(0.9);
    expect(luminance('rgb(30, 30, 34)')).toBeLessThan(0.2);
    expect(luminance('color(srgb 0.1 0.1 0.12)')).toBeLessThan(0.2);
    expect(luminance('transparent')).toBe(1);
  });
});
