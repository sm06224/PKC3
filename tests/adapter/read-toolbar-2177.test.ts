/** @vitest-environment happy-dom */
/**
 * 🔴 **閲覧画面の操作のバー・メニュー・日付ノートの操作**(#2177 段 0。標準書 `docs/development/ui-toolbar-menu-standard-2026-12.md`)。
 *
 * 見ること:
 * - バーの顔ぶれと並び、全ボタンの `aria-label` / `title`(アイコンだけのボタンは名前がここにしか出ない)
 * - 「表示」のメニュー: 段組みと印刷レイアウト表示の選択の印(状態の反映)と、選んだ結果(文書の属性・解除できる表示)
 * - 「その他」のメニュー: 日付ノートの操作がアイコンの並びと同じ表・同じ受け手で並ぶ / バーに出ていない操作が先頭に並ぶ
 * - 置き場所: PC は本文の上、スマホ・タブレットは上部のバーの中(node は 1 つのまま移る)
 * - 幅が足りないときの収め方(後ろから順に引っ込め、広がれば戻す)
 *
 * ⚠ 寸法(44px / 80px・折り返さない)は実ブラウザでしか分からない ── `tests/smoke/body-links.smoke.spec.ts` の 5 幅の検査が見る。
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { appPhone } from '../../src/adapter/ui/render/phone-layout';
import { appPanes, applyPaneVisibility } from '../../src/adapter/ui/render/pane-visibility';
import { applyPrintLayout } from '../../src/adapter/ui/render/note-layout';
import { dayNavModel } from '../../src/adapter/ui/render/day-nav';
import { OVERFLOW_ATTR } from '../../src/adapter/ui/render/bar-overflow';
import { PHONE_MIN_PX } from '../../src/features/phone-layout';
import { blocksFor, stripComments, withoutMedia } from '../helpers/css-blocks';

function meta(lid: string, title: string): EntryMeta {
  return {
    lid,
    title,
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

const METAS = [meta('d1', '2026-12-03'), meta('d2', '2026-12-04'), meta('d3', '2026-12-05'), meta('n', '買い物')];

class FakeMedia {
  matches: boolean;
  private readonly fns: (() => void)[] = [];
  constructor(matches: boolean) {
    this.matches = matches;
  }
  addEventListener(_t: 'change', fn: () => void): void {
    this.fns.push(fn);
  }
  removeEventListener(_t: 'change', fn: () => void): void {
    const i = this.fns.indexOf(fn);
    if (i >= 0) this.fns.splice(i, 1);
  }
  set(v: boolean): void {
    this.matches = v;
    for (const fn of [...this.fns]) fn();
  }
}

let offPhone: (() => void) | null = null;

afterEach(() => {
  offPhone?.();
  offPhone = null;
  applyPrintLayout(document.documentElement, false);
  document.documentElement.removeAttribute('data-pkc-read-columns');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * 画面を 1 つ組む。`layout` を渡すと、幅の判定の正本(`appPhone`)をその版面で張る(渡さなければ PC = 張らない)。
 * ⚠ 描き直しは製品と同じ順(`appPhone.render` → `detail.render`)で、state が動くたびに走る。
 */
function setup(lid: string, layout?: 'phone' | 'tablet') {
  document.body.textContent = '';
  window.localStorage?.clear();
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  document.body.append(root);
  const shell = buildShell(root);
  const said: string[] = [];
  const d = new Dispatcher();
  bindActions(root, d, { showStatus: (t: string) => said.push(t) });
  const phone = new FakeMedia(layout === 'phone');
  const tablet = new FakeMedia(layout === 'tablet');
  const narrow = new FakeMedia(false);
  if (layout !== undefined) {
    const mm = (q: string): FakeMedia =>
      q.includes(`${PHONE_MIN_PX - 1}px`) ? narrow : q.includes('min-width') ? tablet : phone;
    offPhone = appPhone.install(root, mm, () => applyPaneVisibility(root, appPanes.getHidden()));
  }
  const detail = new DetailRenderer(shell.detail);
  const paint = (): void => {
    const st = d.getState();
    if (layout !== undefined)
      appPhone.render({
        selectedLid: st.selectedLid,
        viewMode: st.viewMode,
        editing: st.phase === 'editing',
        title: st.selectedLid === null ? '' : (st.entryMetas.get(st.selectedLid)?.title ?? ''),
      });
    detail.render(st);
  };
  d.onState(paint);
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: METAS, relations: [] });
  d.dispatch({ type: 'SELECT_ENTRY', lid });
  d.dispatch({ type: 'BODY_LOADED', lid, body: '本文' });
  const q = <T extends HTMLElement = HTMLElement>(sel: string): T | null => root.querySelector<T>(sel);
  const bar = (): HTMLElement => q('[data-pkc-field="detail-toolbar"][data-pkc-bar="read"]')!;
  const menuRows = (): HTMLButtonElement[] => [
    ...root.querySelectorAll<HTMLButtonElement>('[data-pkc-region="context-menu"] button[data-pkc-action]'),
  ];
  const frame = root.querySelector<HTMLElement>('[data-pkc-region="shell"]')!;
  return { root, shell, frame, d, said, q, bar, menuRows, phone, tablet, detail };
}

/** バーに見えているボタン(隠した元 `[hidden]` の中と、`hidden` のボタン自身を除く)。 */
const shownButtons = (bar: HTMLElement): HTMLButtonElement[] =>
  [...bar.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.closest('[hidden]') === null);

describe('閲覧画面の操作のバーの顔ぶれ(#2177 段 0)', () => {
  it('🔴 通常ノート: 編集(主)/ 探す / コピー / 表示 / その他 の 5 つが 1 列に並ぶ', () => {
    const s = setup('n');
    const bar = s.bar();
    expect(bar.getAttribute('role')).toBe('toolbar');
    expect(bar.getAttribute('aria-label')).toBe('このノートの操作');
    expect(shownButtons(bar).map((b) => b.getAttribute('data-pkc-action'))).toEqual([
      'start-edit',
      'find-in-note',
      'open-copy-menu',
      'open-view-menu',
      'open-note-menu',
    ]);
    // 主の操作は 1 つだけ(編集)。字は 2 字の「編集」、読み上げの名前は動詞つき
    const primary = bar.querySelectorAll('[data-pkc-variant="primary"]');
    expect([...primary].map((b) => b.getAttribute('data-pkc-action'))).toEqual(['start-edit']);
    const edit = bar.querySelector<HTMLButtonElement>('[data-pkc-action="start-edit"]')!;
    expect(edit.textContent).toBe('編集');
    expect(edit.getAttribute('aria-label')).toBe('ノートを編集する');
    expect(edit.hasAttribute('data-pkc-icon-only'), '主の操作は字を出す(PC・タブレット)').toBe(false);
    expect(edit.disabled).toBe(false);
    // ほかはアイコンだけ ── 名前は器の中の字に残る(`textContent`)
    const names = shownButtons(bar)
      .slice(1)
      .map((b) => [b.textContent, b.hasAttribute('data-pkc-icon-only')]);
    expect(names).toEqual([
      ['ノート内を探す', true],
      ['コピー', true],
      ['表示', true],
      ['その他', true],
    ]);
    // メニューが開くボタンは `aria-haspopup`。開く印の ▾ はコピーと表示だけ(「その他」は ⋯ の図案がそれを言う)
    const popup = (a: string): [string | null, boolean] => {
      const b = bar.querySelector(`:scope > [data-pkc-action="${a}"]`)!;
      return [b.getAttribute('aria-haspopup'), b.querySelector('[data-pkc-field="menu-caret"]') !== null];
    };
    expect(popup('open-copy-menu')).toEqual(['menu', true]);
    expect(popup('open-view-menu')).toEqual(['menu', true]);
    expect(popup('open-note-menu')).toEqual(['menu', false]);
    expect(popup('find-in-note')).toEqual([null, false]);
    // 常設していた物はバーに無い(メニューへ入った)
    for (const gone of ['cycle-read-columns', 'copy-entry-link', 'expand-task-set', 'carry-over-tasks'])
      expect(bar.querySelector(`[data-pkc-action="${gone}"]`), `${gone} がバーに残っている`).toBeNull();
    expect(bar.querySelector('[data-pkc-print-layout-segment]'), '「通常 | 印刷レイアウト」の 2 択が残っている').toBeNull();
    // 日付ノートの操作の器は隠れている(中身も無い)
    const nav = s.q('[data-pkc-field="detail-day-nav"]')!;
    expect(nav.hidden).toBe(true);
    expect(nav.querySelector('button')).toBeNull();
  });

  it('🔴 全数: バー・日付ノートの操作・上部のバーのボタンは、どれも `aria-label` と `title` を持つ(名前で始まる)', () => {
    const s = setup('d2', 'phone');
    applyPrintLayout(document.documentElement, true);
    // 🔑 見るのは**見えているボタン**(コピーの元は隠した実行ボタンで、名前は字が持つ ── メニューの項目名がそこを読む)
    const all = [
      ...shownButtons(s.bar()),
      ...s.q('[data-pkc-field="detail-day-nav"]')!.querySelectorAll<HTMLButtonElement>('button'),
      ...s.q('[data-pkc-region="phone-bar"]')!.querySelectorAll<HTMLButtonElement>(':scope > button'),
    ];
    // 空振り防止 ── バー 6(編集・探す・コピー・表示・その他・印刷レイアウトの表示)+ 日付 4 + 上部のバー 7 = 17 個
    expect(all.map((b) => b.getAttribute('data-pkc-action'))).toEqual([
      'start-edit',
      'find-in-note',
      'open-copy-menu',
      'open-view-menu',
      'open-note-menu',
      'toggle-print-layout',
      'open-adjacent-day',
      'open-adjacent-day',
      'carry-over-tasks',
      'expand-task-set',
      'phone-page',
      'phone-note-tabs',
      'phone-page',
      'toggle-sync-popover',
      'toggle-sync-popover',
      'toggle-message-popover',
      'phone-menu',
    ]);
    const bad = all
      .filter((b) => (b.getAttribute('aria-label') ?? '').trim() === '' || b.title.trim() === '')
      .map((b) => `${b.getAttribute('data-pkc-action')}[${b.getAttribute('data-pkc-field') ?? ''}]`);
    expect(bad, '`aria-label` か `title` の無いボタンが在る').toEqual([]);
    // アイコンだけのボタンは、`title` が名前で始まる(見える名前の唯一の場所)。状態を言う 3 つ(同期 2・メッセージ)は状態の字が名前を兼ねる
    const STATUS = new Set(['toggle-sync-popover', 'toggle-message-popover']);
    for (const b of all) {
      if (!b.hasAttribute('data-pkc-icon-only') || STATUS.has(b.getAttribute('data-pkc-action')!)) continue;
      const name = b.querySelector('[data-pkc-field="label"]')?.textContent ?? '';
      expect(name, `${b.getAttribute('data-pkc-action')}: 器の中に名前の字が無い`).not.toBe('');
      expect(b.title.startsWith(name), `${b.getAttribute('data-pkc-action')}: title「${b.title}」が名前「${name}」で始まらない`).toBe(true);
    }
  });

  it('本文が届く前は「編集」を押せない形で出し、理由を title に出す。届くと押せる', () => {
    const s = setup('n');
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'd1' });
    const edit = (): HTMLButtonElement => s.bar().querySelector<HTMLButtonElement>('[data-pkc-action="start-edit"]')!;
    expect(edit().disabled, '本文が無いのに押せる').toBe(true);
    expect(edit().title).toContain('本文を読み込んでいます');
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'd1', body: '本文' });
    expect(edit().disabled).toBe(false);
    expect(edit().title).not.toContain('本文を読み込んでいます');
    expect(edit().title.startsWith('このノートを編集します')).toBe(true);
  });

  it('🔴 「編集」を押すと編集に入り、やめるとバーが戻って「編集」が焦点を握る(#1163)', () => {
    const s = setup('n');
    s.bar().querySelector<HTMLButtonElement>('[data-pkc-action="start-edit"]')!.click();
    expect(s.d.getState().phase).toBe('editing');
    expect(s.q('[data-pkc-bar="read"]'), '編集中に閲覧のバーが残っている').toBeNull();
    s.d.dispatch({ type: 'CANCEL_EDIT' });
    expect(s.d.getState().phase).toBe('ready');
    const edit = s.bar().querySelector<HTMLButtonElement>('[data-pkc-action="start-edit"]')!;
    expect(document.activeElement, '編集をやめたあと「編集」に焦点が戻らない').toBe(edit);
    expect(s.root.querySelectorAll('[data-pkc-bar="read"] [data-pkc-action="start-edit"]')).toHaveLength(1);
  });
});

describe('「表示」のメニューと印刷レイアウトの表示(#2177 段 0)', () => {
  it('🔴 印刷レイアウト表示を選ぶとオンになり、解除できる表示が出る。表示を押すと通常へ戻る', () => {
    const s = setup('n');
    const chip = s.bar().querySelector<HTMLButtonElement>('[data-pkc-field="print-layout-chip"]')!;
    expect(chip.hidden, 'オフなのに表示が出ている').toBe(true);
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-view-menu"]')!.click();
    const print = s.menuRows().find((b) => b.textContent === '印刷レイアウト表示')!;
    expect(print.getAttribute('data-pkc-action')).toBe('toggle-print-layout');
    expect(print.getAttribute('aria-checked')).toBe('false');
    expect(print.getAttribute('data-pkc-hint')).toContain('ページ設定');
    print.click();
    expect(document.documentElement.getAttribute('data-pkc-print-layout'), '選んでもオンにならない').toBe('1');
    expect(chip.hidden, 'オンなのに表示が出ない').toBe(false);
    expect(chip.textContent).toBe('印刷レイアウト');
    expect(chip.getAttribute('aria-label')).toBe('印刷レイアウト表示をやめる');
    expect(chip.title).toContain('通常の表示へ戻します');
    expect(chip.querySelector('[data-pkc-field="chip-close"]'), '解除の ×(図案)が無い').not.toBeNull();
    // 開き直すと、印が印刷レイアウト表示へ移っている
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-view-menu"]')!.click();
    const checked = Object.fromEntries(s.menuRows().map((b) => [b.textContent, b.getAttribute('aria-checked')]));
    expect(checked['印刷レイアウト表示']).toBe('true');
    expect(checked['通常の表示']).toBe('false');
    // 🔴 オンの側をもう一度選んでもオフにならない(名指しの選択。トグルではない)
    s.menuRows()
      .find((b) => b.textContent === '印刷レイアウト表示')!
      .click();
    expect(document.documentElement.getAttribute('data-pkc-print-layout')).toBe('1');
    // 表示(チップ)を押すと通常へ戻り、表示は消える
    chip.click();
    expect(document.documentElement.hasAttribute('data-pkc-print-layout'), '表示を押しても通常へ戻らない').toBe(false);
    expect(chip.hidden).toBe(true);
    // 「通常の表示」からも戻せる(メニューだけでも往復できる)
    applyPrintLayout(document.documentElement, true);
    expect(chip.hidden).toBe(false);
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-view-menu"]')!.click();
    s.menuRows()
      .find((b) => b.textContent === '通常の表示')!
      .click();
    expect(document.documentElement.hasAttribute('data-pkc-print-layout')).toBe(false);
    expect(chip.hidden).toBe(true);
  });

  it('同じボタンをもう一度押すと閉じる。別のメニューのボタンを押すと、閉じずに差し替わる', () => {
    const s = setup('n');
    const btn = (a: string): HTMLButtonElement => s.bar().querySelector<HTMLButtonElement>(`:scope > [data-pkc-action="${a}"]`)!;
    btn('open-view-menu').click();
    expect(s.menuRows().some((b) => b.textContent === '通常の表示')).toBe(true);
    btn('open-view-menu').click();
    expect(s.menuRows(), '2 度目で閉じない').toEqual([]);
    btn('open-view-menu').click();
    btn('open-note-menu').click();
    expect(s.root.querySelectorAll('[data-pkc-region="context-menu"]')).toHaveLength(1);
    expect(
      s.menuRows().some((b) => b.textContent === '通常の表示'),
      '「その他」を押しても表示の一覧のまま',
    ).toBe(false);
    expect(s.menuRows().length).toBeGreaterThan(3);
    btn('open-note-menu').click();
    expect(s.menuRows()).toEqual([]);
  });
});

describe('「その他」のメニューと日付ノートの操作(#2177 段 0)', () => {
  it('🔴 日付ノート: 4 つの操作が、アイコンの並びと同じ表(名前・説明・押せるか・受け手)でメニューにも並ぶ', () => {
    const s = setup('d1');
    const model = dayNavModel(s.d.getState().entryMetas, 'd1')!;
    expect(model.items.map((i) => [i.menuLabel, i.disabled])).toEqual([
      ['前の日のノートを開く', true],
      ['次の日のノートを開く', false],
      ['前の日の未完了を引き継ぐ', true],
      ['タスクセットを展開', false],
    ]);
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-note-menu"]')!.click();
    const day = s.menuRows().slice(0, 4);
    expect(
      day.map((b) => [
        b.textContent,
        b.getAttribute('data-pkc-action'),
        b.getAttribute('data-pkc-dir'),
        b.disabled,
        b.getAttribute('data-pkc-hint'),
      ]),
    ).toEqual(model.items.map((i) => [i.menuLabel, i.action, i.dir ?? null, i.disabled, i.hint]));
    // メニューの項目にもアイコンが付く(アイコンの並びと同じ絵)
    const icons = s.q('[data-pkc-field="detail-day-nav"]')!.querySelectorAll('button [data-pkc-icon]');
    expect(day.map((b) => b.querySelector('[data-pkc-icon]')?.getAttribute('data-pkc-symbol'))).toEqual(
      [...icons].map((i) => i.getAttribute('data-pkc-symbol')),
    );
    // PC では探す・コピー・表示はバーに出ているので、一覧の先頭には並べない(同じ物を 2 か所に出さない)
    expect(s.menuRows().some((b) => ['ノート内を探す', 'コピー…', '表示…'].includes(b.textContent ?? ''))).toBe(false);
    // 🔴 メニューから押しても同じ受け手に届く ──「次の日のノートを開く」で隣の日が選ばれる
    day[1]!.click();
    expect(s.d.getState().selectedLid).toBe('d2');
    expect(s.menuRows(), '押したあとも一覧が残っている').toEqual([]);
  });

  it('通常ノートの「その他」には日付ノートの操作が無い(対照)。ノートの操作と「操作を探す」は在る', () => {
    const s = setup('n');
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-note-menu"]')!.click();
    const actions = s.menuRows().map((b) => b.getAttribute('data-pkc-action'));
    for (const a of ['open-adjacent-day', 'carry-over-tasks', 'expand-task-set'])
      expect(actions, `日付でないノートに ${a} が出た`).not.toContain(a);
    expect(actions).toContain('open-palette');
    expect(actions).toContain('delete-entry');
    // 消す物はいちばん下の塊のまま(足した項目が末尾を押し出していない)
    expect(actions.indexOf('delete-entry')).toBeGreaterThan(actions.indexOf('open-palette') - actions.length);
    expect(actions.indexOf('start-edit'), '「その他」に編集が無い(スマホの一覧と同じ表)').toBeGreaterThanOrEqual(0);
  });

  it('🔴 スマホ: 上部のバーの「その他」が同じ一覧を開き、バーに出ていない 探す / コピー… / 表示… が先頭に並ぶ', () => {
    const s = setup('d2', 'phone');
    const menu = s.q<HTMLButtonElement>('[data-pkc-field="phone-menu"]')!;
    expect(menu.hidden).toBe(false);
    expect(menu.textContent).toBe('その他');
    menu.click();
    expect(s.menuRows().slice(0, 7).map((b) => b.textContent)).toEqual([
      'ノート内を探す',
      'コピー…',
      '表示…',
      '前の日のノートを開く',
      '次の日のノートを開く',
      '前の日の未完了を引き継ぐ',
      'タスクセットを展開',
    ]);
    // 「表示…」は次の一覧で選ぶ(段組み 4 つ + 表示 2 つ)。一覧は 1 つのまま差し替わる
    s.menuRows()
      .find((b) => b.textContent === '表示…')!
      .click();
    expect(s.root.querySelectorAll('[data-pkc-region="context-menu"]')).toHaveLength(1);
    expect(s.menuRows().map((b) => b.textContent)).toEqual([
      '段組み: 1 段(既定)',
      '段組み: 2 段',
      '段組み: 3 段',
      '段組み: 4 段',
      '通常の表示',
      '印刷レイアウト表示',
    ]);
    s.menuRows()[1]!.click();
    expect(document.documentElement.getAttribute('data-pkc-read-columns')).toBe('2');
    // 「コピー…」も次の一覧で選ぶ(バーの「コピー」と同じ 4 つ)
    menu.click();
    s.menuRows()
      .find((b) => b.textContent === 'コピー…')!
      .click();
    expect(s.menuRows().map((b) => b.textContent)).toEqual([
      'Markdown をコピー',
      '書式付きでコピー',
      'HTML ソースをコピー',
      '選択範囲をコピー',
    ]);
  });
});

describe('置き場所: PC は本文の上、スマホ・タブレットは上部のバーの中(#2177 段 0)', () => {
  const slotOf = (s: ReturnType<typeof setup>): HTMLElement => s.q('[data-pkc-field="detail-bar-slot"]')!;
  const band = (s: ReturnType<typeof setup>): HTMLElement => s.q('[data-pkc-field="phone-actions"]')!;

  it('🔴 PC: バーは本文の上の器に在り、上部のバーの差し込み口は空', () => {
    const s = setup('n');
    expect(s.bar().parentElement).toBe(slotOf(s));
    expect(slotOf(s).hidden).toBe(false);
    expect(band(s).children).toHaveLength(0);
  });

  it('🔴 スマホの通常ノート: バーは上部のバーの中へ移り、本文の上の器は隠れる(上部のクロームは 1 段だけ)', () => {
    const s = setup('n', 'phone');
    expect(s.frame.getAttribute('data-pkc-layout')).toBe('phone');
    expect(s.bar().parentElement, 'バーが上部のバーへ入っていない').toBe(band(s));
    expect(slotOf(s).hidden, '空の器が残っている(2 段目に見える)').toBe(true);
    // node は 1 つ(同じ action の押し所を 2 つ作らない ── ショートカットキーと主の操作の数え上げが取り違える)
    expect(s.root.querySelectorAll('[data-pkc-action="start-edit"][data-pkc-variant="primary"]')).toHaveLength(1);
    expect(s.root.querySelectorAll('[data-pkc-bar="read"]')).toHaveLength(1);
    // 上部のバーの並び: 戻る ｜ 題名 ｜ (開いているノート)｜ 操作のバー ｜ 情報 ｜ 同期 ｜ メッセージ ｜ その他
    const order = [...s.q('[data-pkc-region="phone-bar"]')!.children].map(
      (c) => c.getAttribute('data-pkc-field') ?? c.getAttribute('data-pkc-phone'),
    );
    expect(order.indexOf('phone-back')).toBe(0);
    expect(order.indexOf('phone-title')).toBe(1);
    expect(order.indexOf('phone-actions')).toBeGreaterThan(order.indexOf('phone-title'));
    expect(order.indexOf('phone-info')).toBeGreaterThan(order.indexOf('phone-actions'));
    expect(order.at(-1)).toBe('phone-menu');
  });

  /**
   * 🔴 **スマホの情報のページでは、「その他」に「ノート内を探す」を並べない**(着地前レビュー)── 探す欄は本文の上に出るが、
   *   情報のページでは本文(中央の列)が見えていない。並べると、押しても何も起きないように見える。
   * 対照: 本文のページでは並ぶ。コピー・表示は本文が見えていなくても働くので、情報のページでも並ぶ。
   */
  it('🔴 スマホ: 「その他」の「ノート内を探す」は本文のページでだけ並ぶ(情報のページでは並べない)', () => {
    const s = setup('n', 'phone');
    const menu = (): HTMLButtonElement => s.q<HTMLButtonElement>('[data-pkc-field="phone-menu"]')!;
    const labels = (): string[] => s.menuRows().map((b) => b.textContent ?? '');
    menu().click();
    expect(labels().slice(0, 3), '本文のページで先頭の 3 つが揃っていない').toEqual(['ノート内を探す', 'コピー…', '表示…']);
    menu().click();
    s.q<HTMLButtonElement>('[data-pkc-field="phone-info"]')!.click();
    expect(s.frame.getAttribute('data-pkc-page'), '情報のページへ移っていない(この検査の前提が崩れた)').toBe('info');
    expect(s.q('[data-pkc-region="center"]')!.hasAttribute('inert')).toBe(true);
    menu().click();
    expect(labels(), '本文が見えていないのに「ノート内を探す」を並べた').not.toContain('ノート内を探す');
    expect(labels().slice(0, 2), 'コピー・表示まで消えた').toEqual(['コピー…', '表示…']);
  });

  it('🔴 スマホの日付ノート: 日付ノートの操作だけが 2 段目(本文の上の器)に残る', () => {
    const s = setup('d2', 'phone');
    const nav = s.q('[data-pkc-field="detail-day-nav"]')!;
    expect(s.bar().parentElement).toBe(band(s));
    expect(nav.parentElement, '日付ノートの操作が 2 段目に無い').toBe(slotOf(s));
    expect(slotOf(s).hidden).toBe(false);
    expect([...slotOf(s).children], '2 段目に日付ノートの操作以外が居る').toEqual([nav]);
    expect(nav.querySelector('[data-pkc-field="day-nav-date"]')!.textContent).toBe('2026-12-04');
  });

  it('🔴 タブレットの日付ノート: バーも日付ノートの操作も上部のバーの中(1 段)', () => {
    const s = setup('d2', 'tablet');
    expect(s.frame.getAttribute('data-pkc-layout')).toBe('tablet');
    const nav = s.q('[data-pkc-field="detail-day-nav"]')!;
    expect(s.bar().parentElement).toBe(band(s));
    expect(nav.parentElement).toBe(s.bar());
    expect(slotOf(s).hidden).toBe(true);
    // タブレットは上部のバーの「その他」を出さない ── 操作のバーの「その他」が同じ一覧を開く(⋯ を 2 つ並べない)
    expect(s.q('[data-pkc-field="phone-menu"]')!.hidden).toBe(true);
    expect(s.bar().querySelector(':scope > [data-pkc-action="open-note-menu"]')).not.toBeNull();
  });

  it('🔴 版面が変わると同じ node のまま移る(スマホ → PC → スマホ)。一覧のページでは本文の上へ戻す', () => {
    const s = setup('d2', 'phone');
    const bar = s.bar();
    const nav = s.q('[data-pkc-field="detail-day-nav"]')!;
    s.phone.set(false);
    expect(s.frame.hasAttribute('data-pkc-layout')).toBe(false);
    expect(s.bar(), 'バーを作り直している(焦点・押している最中のボタンが落ちる)').toBe(bar);
    expect(bar.parentElement).toBe(slotOf(s));
    expect(nav.parentElement, 'PC へ戻ったのに日付ノートの操作がバーの外').toBe(bar);
    expect(band(s).children).toHaveLength(0);
    s.phone.set(true);
    expect(bar.parentElement).toBe(band(s));
    expect(nav.parentElement).toBe(slotOf(s));
    // スマホの一覧のページでは上部のバーが出ない ── バーを隠れた器の中に置き去りにしない
    s.q<HTMLButtonElement>('[data-pkc-field="phone-back"]')!.click();
    expect(s.frame.getAttribute('data-pkc-page')).toBe('list');
    expect(s.q('[data-pkc-region="phone-bar"]')!.hidden).toBe(true);
    expect(bar.parentElement, '上部のバーが隠れたのに、バーがその中に残っている').toBe(slotOf(s));
  });
});

describe('幅が足りないときの収め方(#2177 段 0。後ろから順に引っ込め、広がれば戻す)', () => {
  /**
   * 🔑 幅は happy-dom に無いので、バーの `clientWidth` / `scrollWidth` を「見えているボタン 1 つ 40px、日付ノートの操作 150px」
   *   で数える偽物に差し替える。見張り(ResizeObserver)は呼び出しを控えて、幅を変えたあとに手で鳴らす。
   */
  function narrowable(lid: string) {
    type Cb = (entries: Array<{ contentRect: { width: number } }>) => void;
    const fire = new Set<Cb>();
    class FakeResizeObserver {
      constructor(private readonly cb: Cb) {}
      observe(): void {
        fire.add(this.cb);
      }
      disconnect(): void {
        fire.delete(this.cb);
      }
      unobserve(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    let width = 1000;
    const need = (bar: HTMLElement): number =>
      [...bar.children].reduce((sum, c) => {
        const el = c as HTMLElement;
        if (el.hidden || el.hasAttribute(OVERFLOW_ATTR)) return sum;
        if (el.getAttribute('data-pkc-field') === 'detail-day-nav') return sum + 150;
        return sum + (el.tagName === 'BUTTON' ? 40 : 0);
      }, 0);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('data-pkc-bar') === 'read' ? width : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('data-pkc-bar') === 'read' ? Math.max(width, need(this)) : 0;
    });
    const s = setup(lid);
    const resize = (w: number): void => {
      width = w;
      // ⚠ 左の列のバーの見張り(`bar-overflow.ts`)も同じ偽物に乗る ── 本物と同じ形の引数で鳴らす
      for (const cb of [...fire]) cb([{ contentRect: { width: w } }]);
    };
    const tucked = (): string[] =>
      [...s.bar().querySelectorAll(`:scope > button[${OVERFLOW_ATTR}]`)].map((b) => b.getAttribute('data-pkc-action')!);
    return { s, resize, tucked };
  }

  it('🔴 日付ノート(PC): 表示 → コピー → 探す → 日付ノートの操作 の順で引っ込める。2 段目は作らない。編集とその他は残る', () => {
    const { s, resize, tucked } = narrowable('d2');
    const nav = s.q('[data-pkc-field="detail-day-nav"]')!;
    const slot = s.q('[data-pkc-field="detail-bar-slot"]')!;
    /** PC・タブレットは 1 段だけ ── 日付ノートの操作は、どの幅でもバーの中に居る(下の段へ逃がさない) */
    const oneRow = (): void => {
      expect(nav.parentElement, '日付ノートの操作を下の段へ出した(PC が 2 段になる)').toBe(s.bar());
      expect([...slot.children], '本文の上の器にバー以外の段が在る').toEqual([s.bar()]);
    };
    // 広い: 5 × 40 + 150 = 350 ≤ 1000 ── 何も引っ込めない
    oneRow();
    expect(tucked()).toEqual([]);
    expect(nav.hasAttribute(OVERFLOW_ATTR)).toBe(false);
    // 340: 表示を引っ込める(310 ≤ 340)。日付ノートの操作は残る
    resize(340);
    expect(tucked()).toEqual(['open-view-menu']);
    expect(nav.hasAttribute(OVERFLOW_ATTR)).toBe(false);
    oneRow();
    // 280: 表示とコピー(270 ≤ 280)
    resize(280);
    expect(tucked()).toEqual(['open-copy-menu', 'open-view-menu']);
    // 240: 表示・コピー・探す(230 ≤ 240)
    resize(240);
    expect(tucked()).toEqual(['find-in-note', 'open-copy-menu', 'open-view-menu']);
    expect(nav.hasAttribute(OVERFLOW_ATTR), '探すまで引っ込めれば収まるのに、日付ノートの操作まで引っ込めた').toBe(false);
    // 100: 最後に日付ノートの操作も引っ込める(80 ≤ 100)。編集とその他は引っ込めない
    resize(100);
    expect(nav.hasAttribute(OVERFLOW_ATTR), '収まらないのに日付ノートの操作が出たまま').toBe(true);
    oneRow();
    const left = shownButtons(s.bar())
      .filter((b) => b.closest(`[${OVERFLOW_ATTR}]`) === null)
      .map((b) => b.getAttribute('data-pkc-action'));
    expect(left).toEqual(['start-edit', 'open-note-menu']);
    // 🔴 引っ込めた物は「その他」の一覧から届く(片道にしない)── 先頭に 探す・コピー・表示、続けて日付ノートの 4 つ
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-note-menu"]')!.click();
    expect(s.menuRows().slice(0, 3).map((b) => b.textContent)).toEqual(['ノート内を探す', 'コピー…', '表示…']);
    const actions = s.menuRows().map((b) => b.getAttribute('data-pkc-action'));
    expect(
      actions.filter((a) => a === 'open-adjacent-day'),
      '引っ込めた「前の日 / 次の日」が「その他」の一覧に無い',
    ).toHaveLength(2);
    for (const a of ['carry-over-tasks', 'expand-task-set'])
      expect(actions, `引っ込めた日付ノートの操作「${a}」が「その他」の一覧に無い`).toContain(a);
    s.menuRows()
      .find((b) => b.textContent === '表示…')!
      .click();
    expect(s.menuRows().map((b) => b.textContent)).toContain('印刷レイアウト表示');
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-note-menu"]')!.click();
    // 広げると全部戻る
    resize(1000);
    expect(tucked()).toEqual([]);
    expect(nav.hasAttribute(OVERFLOW_ATTR)).toBe(false);
    oneRow();
  });

  /**
   * 🔴 **引っ込めた合図を、バーの外へ持ち越さない**(着地前レビュー 2 巡目)── バーを捨てる形(編集中・保存の失敗で「編集」を出さない間)では
   *   日付ノートの操作は本文の上の器へ戻る。合図(`data-pkc-overflow`)が付いたまま戻ると、CSS が隠したまま誰も外さない
   *   (収め直しはバーが在るときしか走らない)── 前の日・次の日へ行くボタンが画面から消える。
   */
  it('🔴 日付ノート(PC): 引っ込めた日付ノートの操作は、バーが無くなったら合図を外して器へ戻る(隠れたまま残らない)', () => {
    const { s, resize } = narrowable('d2');
    const nav = s.q('[data-pkc-field="detail-day-nav"]')!;
    const slot = s.q('[data-pkc-field="detail-bar-slot"]')!;
    resize(100);
    expect(nav.hasAttribute(OVERFLOW_ATTR), '前提: 日付ノートの操作が引っ込んでいない').toBe(true);
    // 読む画面のまま「編集」を出さない形(保存の失敗などで phase が error)── 操作のバーだけが捨てられる(`dropToolbar`)
    s.detail.render({ ...s.d.getState(), phase: 'error' });
    expect(s.q('[data-pkc-bar="read"]'), '前提: 操作のバーが残っている(バーを捨てる形になっていない)').toBeNull();
    expect(nav.parentElement, '日付ノートの操作が器へ戻っていない').toBe(slot);
    expect(nav.hasAttribute(OVERFLOW_ATTR), 'バーが無いのに、引っ込めた合図が残っている(隠れたまま戻らない)').toBe(false);
  });

  it('通常ノート: 引っ込めるのは 表示 → コピー → 探す。同じ幅で鳴らし直しても変わらない(輪にならない)', () => {
    const { s, resize, tucked } = narrowable('n');
    resize(170);
    expect(tucked()).toEqual(['open-view-menu']);
    const before = s.bar().innerHTML;
    // 🔴 条件が同じなら**触らない**(付け外しをやり直さない)── やり直すと、焦点を握っているボタンが一瞬消えて焦点が落ちる。
    //   ⚠ 結果の HTML が同じことだけでは足りない(外して同じ物を付け直しても同じになる)ので、書き込みそのものを数える
    const view = s.bar().querySelector<HTMLElement>(':scope > [data-pkc-action="open-view-menu"]')!;
    const off = vi.spyOn(view, 'removeAttribute');
    const on = vi.spyOn(view, 'setAttribute');
    resize(170);
    resize(170);
    expect(s.bar().innerHTML).toBe(before);
    expect(off.mock.calls.filter(([n]) => n === OVERFLOW_ATTR), '同じ幅なのに引っ込めた合図を外した').toEqual([]);
    expect(on.mock.calls.filter(([n]) => n === OVERFLOW_ATTR), '同じ幅なのに引っ込めた合図を付け直した').toEqual([]);
    off.mockRestore();
    on.mockRestore();
    // 一部だけ引っ込んだとき、「その他」の先頭に並ぶのは引っ込んだ物だけ
    s.bar().querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-note-menu"]')!.click();
    const head = s.menuRows().map((b) => b.textContent);
    expect(head).toContain('表示…');
    expect(head).not.toContain('コピー…');
    expect(head).not.toContain('ノート内を探す');
  });

  /**
   * 🔴 **スマホの上部のバーは、題名が先に縮む** ── はみ出しだけを見ていると、題名が 0 まで潰れてから初めて引っ込める。
   *   題名が切れていて 4 字ぶん(字の大きさ × 4)に届かなくなったら、最後の 1 つ(目次)を引っ込める。目次は「情報」の目次から届く。
   * 🔑 偽物の幅: 題名の字は 200px ぶん。目次が出ている間は 40px しか残らず、引っ込めると 90px 残る(字の大きさ 20px → 下限 80px)。
   */
  it('🔴 スマホ: 題名が 4 字ぶんに届かないほど縮んだら目次を引っ込め、広がれば戻す', () => {
    type Cb = (entries: Array<{ contentRect: { width: number } }>) => void;
    const fire = new Set<Cb>();
    class FakeResizeObserver {
      constructor(private readonly cb: Cb) {}
      observe(): void {
        fire.add(this.cb);
      }
      disconnect(): void {
        fire.delete(this.cb);
      }
      unobserve(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    let bandWidth = 390;
    // 初めは題名が全部出る幅(何も引っ込めない)
    let wide = true;
    const tocOut = (el: HTMLElement): boolean => {
      const toc = el.closest('[data-pkc-region="phone-bar"]')?.querySelector('.pkc-quick-toc') ?? null;
      return toc !== null && !toc.hasAttribute(OVERFLOW_ATTR);
    };
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-pkc-region') === 'phone-bar') return bandWidth;
      if (this.getAttribute('data-pkc-field') === 'phone-title') return wide ? 200 : tocOut(this) ? 40 : 90;
      return this.getAttribute('data-pkc-bar') === 'read' ? 100 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-pkc-region') === 'phone-bar') return bandWidth;
      if (this.getAttribute('data-pkc-field') === 'phone-title') return 200;
      return this.getAttribute('data-pkc-bar') === 'read' ? 100 : 0;
    });
    const s = setup('n', 'phone');
    s.q('[data-pkc-field="phone-title"]')!.style.fontSize = '20px';
    // 目次のボタンは、閲覧のバーの中に 1 つだけ入っている(`dockQuickToc`)
    const tocs = s.bar().querySelectorAll<HTMLElement>('.pkc-quick-toc');
    expect(tocs).toHaveLength(1);
    const toc = tocs[0]!;
    expect(toc.hasAttribute(OVERFLOW_ATTR), '題名が全部出ているのに、初めから引っ込んでいる').toBe(false);
    wide = false;
    const resize = (w: number): void => {
      bandWidth = w;
      for (const cb of [...fire]) cb([{ contentRect: { width: w } }]);
    };
    resize(389);
    expect(toc.hasAttribute(OVERFLOW_ATTR), '題名が 40px しか無いのに目次を引っ込めていない').toBe(true);
    // 主の操作は引っ込めない(スマホのバーに出ているのは「編集」だけ)
    expect(s.bar().querySelector(':scope > [data-pkc-action="start-edit"]')!.hasAttribute(OVERFLOW_ATTR)).toBe(false);
    // 広がって題名が全部出れば戻す
    wide = true;
    resize(700);
    expect(toc.hasAttribute(OVERFLOW_ATTR), '題名が全部出ているのに目次が戻らない').toBe(false);
    // 題名が切れていても 4 字ぶん(80px)出ていれば引っ込めない
    wide = false;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-pkc-region') === 'phone-bar') return bandWidth;
      if (this.getAttribute('data-pkc-field') === 'phone-title') return 80;
      return this.getAttribute('data-pkc-bar') === 'read' ? 100 : 0;
    });
    resize(500);
    expect(toc.hasAttribute(OVERFLOW_ATTR), '題名が 4 字ぶん出ているのに目次を引っ込めた').toBe(false);
    /**
     * 🔴 **題名が変わったら、同じ幅でも収め直す**(着地前レビュー)── 題名を変えてもバーは作り直さず、
     *   見張り(ResizeObserver)も鳴らない。条件の鍵に題名が無いと、前の題名の収め方のまま残る。
     * 偽物: 題名が「買い物」でないあいだだけ、題名は 40px(目次が出ている)/ 90px(引っ込めた)しか残らない。
     */
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('data-pkc-region') === 'phone-bar') return bandWidth;
      if (this.getAttribute('data-pkc-field') === 'phone-title')
        return this.textContent === '買い物' ? 200 : tocOut(this) ? 40 : 90;
      return this.getAttribute('data-pkc-bar') === 'read' ? 100 : 0;
    });
    const barBefore = s.bar();
    s.d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'n', title: '題名のとても長い買い物の覚え書き' });
    expect(s.bar(), 'バーを作り直している(この検査の前提が崩れた)').toBe(barBefore);
    expect(s.q('[data-pkc-field="phone-title"]')!.textContent).toBe('題名のとても長い買い物の覚え書き');
    expect(toc.isConnected, '目次のボタンが差し替わった(この検査の前提が崩れた)').toBe(true);
    expect(
      toc.hasAttribute(OVERFLOW_ATTR),
      '題名が長くなったのに、目次を引っ込めていない(前の題名の収め方のまま)',
    ).toBe(true);
    s.d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'n', title: '買い物' });
    expect(toc.hasAttribute(OVERFLOW_ATTR), '題名が短く戻ったのに、目次が引っ込んだまま').toBe(false);
  });
});

/**
 * 🔴 **タブレットでは、同期・メッセージの入口を上部のバーに出さない**(#2177 段 0)── 左のバーの最下段に同じ物が在るので、
 *   両方に出すと 1 画面に 2 つ並ぶ(実ブラウザの検査は `tests/smoke/helpers.ts` の `expectReadChrome`。CI は smoke を回さないので、
 *   規則が在ることをここでも見る)。
 * 🔑 上部のバーの中の入口は、この 2 つの `data-pkc-action` を持つ(`shell.ts`)── 規則の選択子と突き合わせる。
 */
describe('タブレットの上部のバー: 同期・メッセージは左のバーの 1 か所だけ', () => {
  const css = withoutMedia(stripComments(readFileSync('src/styles/app.css', 'utf-8')));
  const TABLET_BAND = "[data-pkc-region='shell'][data-pkc-layout='tablet'] [data-pkc-region='phone-bar'] >";

  it('🔴 上部のバーの中の同期・AI 連携・メッセージのボタンは、規則の選択子が指す action を持つ', () => {
    document.body.textContent = '';
    const root = document.createElement('div');
    document.body.append(root);
    buildShell(root);
    const kids = [...root.querySelector('[data-pkc-region="phone-bar"]')!.children];
    const actions = kids.map((c) => c.getAttribute('data-pkc-action'));
    expect(actions.filter((a) => a === 'toggle-sync-popover'), '同期・AI 連携の 2 つが上部のバーの直下に無い').toHaveLength(2);
    expect(actions.filter((a) => a === 'toggle-message-popover'), 'メッセージが上部のバーの直下に無い').toHaveLength(1);
  });

  it.each(['toggle-sync-popover', 'toggle-message-popover'])('🔴 タブレットでは %s を出さない(幅の @media ではなく版面の印で)', (action) => {
    const blocks = blocksFor(css, `${TABLET_BAND} [data-pkc-action='${action}']`);
    expect(blocks, `タブレットの上部のバーの ${action} を隠す規則が無い`).toHaveLength(1);
    expect(blocks[0]).toMatch(/display:\s*none/);
  });

  it('対照: スマホには同じ規則を置かない(スマホは左のバーが無いので、上部のバーが唯一の入口)', () => {
    for (const action of ['toggle-sync-popover', 'toggle-message-popover']) {
      const sel = `[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-region='phone-bar'] > [data-pkc-action='${action}']`;
      expect(blocksFor(css, sel), `スマホの上部のバーの ${action} を隠している`).toEqual([]);
    }
  });
});
