/** @vitest-environment happy-dom */
/**
 * 🔴 **編集画面の操作のバーと書式の帯**(#2177 段 1。標準書 `docs/development/ui-toolbar-menu-standard-2026-12.md` §3・§5・§6)。
 *
 * 見ること:
 * - 編集の操作のバー: 「✓ 保存」(主・字つき)/「×」編集をやめる(ゴースト・アイコンだけ)/「全文を編集」(1 画面編集だけ)の顔ぶれ・名前・説明
 * - 置き場所: PC は題名の欄のすぐ下、タブレット・スマホは上部のバーの中(node は 1 つ)。編集を抜けると上部のバーから消える
 * - 保存・やめるの後、閲覧の「編集」へ焦点が戻る(#1163)。上部のバーに入っていても同じ
 * - 書式の帯: すべてアイコンだけ(名前・説明つき)/ 回す順(`FORMAT_BAR_FOLD_ORDER`)が直接出す物と同じ顔ぶれ /
 *   幅が足りないと順に「その他」へ回り、「その他」の一覧の先頭に並ぶ(押すと同じ受け手)/ 広がれば戻る
 * - 「ページ設定」は帯に常設しない(「その他」の一覧から開ける)
 *
 * ⚠ 寸法(44px・40px・36px・折り返さない)は実ブラウザでしか分からない ── `tests/smoke/helpers.ts` の `expectEditChrome`(5 幅)が見る。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer, EDIT_ALL_LABEL } from '../../src/adapter/ui/render/detail';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { appPhone } from '../../src/adapter/ui/render/phone-layout';
import { appPanes, applyPaneVisibility } from '../../src/adapter/ui/render/pane-visibility';
import { OVERFLOW_ATTR } from '../../src/adapter/ui/render/bar-overflow';
import { RowSwap } from '../../src/adapter/ui/render/row-swap';
import {
  BAR_ITEM_ATTR,
  buildFormatBar,
  COMPACT_BAR_OPS,
  fitFormatBar,
  formatItemIcon,
  MENU_HINT_ATTR,
} from '../../src/adapter/ui/render/format-bar';
import { FORMAT_BAR_FOLD_ORDER, barItemId, moreBarItems, visibleBarItems } from '../../src/features/markdown/format-bar-layout';
import { PHONE_MIN_PX } from '../../src/features/phone-layout';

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
}

let offPhone: (() => void) | null = null;

afterEach(() => {
  offPhone?.();
  offPhone = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 画面を 1 つ組んで、ノート `n` の編集に入る。`layout` を渡すと幅の判定をその版面で張る(渡さなければ PC)。 */
function setup(opts: { layout?: 'phone' | 'tablet'; mode?: 'live' | 'split' } = {}) {
  document.body.textContent = '';
  window.localStorage?.clear();
  localStorage.setItem('pkc3.editor-mode', opts.mode ?? 'live');
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  document.body.append(root);
  const shell = buildShell(root);
  const d = new Dispatcher();
  bindActions(root, d, { showStatus: () => {} });
  const layout = opts.layout;
  if (layout !== undefined) {
    const phone = new FakeMedia(layout === 'phone');
    const tablet = new FakeMedia(layout === 'tablet');
    const narrow = new FakeMedia(false);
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
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('n', '買い物')], relations: [] });
  d.dispatch({ type: 'SELECT_ENTRY', lid: 'n' });
  d.dispatch({ type: 'BODY_LOADED', lid: 'n', body: '本文' });
  root.querySelector<HTMLButtonElement>('[data-pkc-bar="read"] [data-pkc-action="start-edit"]')!.click();
  expect(d.getState().phase, '編集に入れていない(前提が崩れた)').toBe('editing');
  const editBar = (): HTMLElement => root.querySelector<HTMLElement>('[data-pkc-field="detail-toolbar"][data-pkc-bar="edit"]')!;
  const formatBar = (): HTMLElement => root.querySelector<HTMLElement>('[data-pkc-region="format-bar"]')!;
  const menuRows = (): HTMLButtonElement[] => [
    ...root.querySelectorAll<HTMLButtonElement>('[data-pkc-region="context-menu"] button[data-pkc-action]'),
  ];
  return { root, shell, d, editBar, formatBar, menuRows };
}

/** 帯に直接出ているボタン(隠した元 `[hidden]` の中を除く)。 */
const barButtons = (bar: HTMLElement): HTMLButtonElement[] =>
  [...bar.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.closest('[hidden]') === null);

describe('編集の操作のバー(#2177 段 1)', () => {
  it('🔴 1 画面編集: 「✓ 保存」(主・字つき)/「×」/「全文を編集」が 1 列に並び、全部に名前と説明がある', () => {
    const s = setup();
    const bar = s.editBar();
    expect(bar.getAttribute('role')).toBe('toolbar');
    expect(bar.getAttribute('aria-label')).toBe('編集の操作');
    const shown = barButtons(bar);
    expect(shown.map((b) => b.getAttribute('data-pkc-action') ?? b.getAttribute('data-pkc-field'))).toEqual([
      'commit-edit',
      'cancel-edit',
      'edit-all',
    ]);
    const [save, cancel, all] = shown as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
    // 保存: 主の塗り・見える字は 2 字の「保存」・アイコンだけにしない(どの幅でも字を落とさない)
    expect(save.getAttribute('data-pkc-variant')).toBe('primary');
    expect(save.querySelector('[data-pkc-field="label"]')!.textContent).toBe('保存');
    expect(save.hasAttribute('data-pkc-icon-only'), '「保存」がアイコンだけになっている').toBe(false);
    expect(save.querySelector('[data-pkc-icon]')!.getAttribute('data-pkc-symbol')).toBe('check');
    expect(save.getAttribute('aria-label')).toBe('編集を保存する');
    expect(save.title).toBe('保存: 本文を保存して編集を終えます(Ctrl + S)');
    // やめる: ゴースト・アイコンだけ・名前は器の中の字と aria-label・説明にショートカットキー
    expect(cancel.getAttribute('data-pkc-variant')).toBe('ghost');
    expect(cancel.hasAttribute('data-pkc-icon-only')).toBe(true);
    expect(cancel.getAttribute('aria-label')).toBe('編集をやめる');
    expect(cancel.textContent).toBe('編集をやめる');
    expect(cancel.title).toBe('編集をやめる: 変更を捨てて編集を終えます(Escape)');
    // 全文を編集: アイコンだけ・名前と説明
    expect(all.hasAttribute('data-pkc-icon-only')).toBe(true);
    expect(all.getAttribute('aria-label')).toBe(EDIT_ALL_LABEL);
    expect(all.textContent).toBe(EDIT_ALL_LABEL);
    expect(all.title.startsWith(`${EDIT_ALL_LABEL}: `)).toBe(true);
    expect(all.querySelector('[data-pkc-icon]')!.getAttribute('data-pkc-symbol')).toBe('edit-all');
    // 主の操作は画面に 1 つ
    expect(s.root.querySelectorAll('[data-pkc-region="center"] [data-pkc-variant="primary"]')).toHaveLength(1);
  });

  it('2 ペイン編集: 「全文を編集」は出ない(保存・やめるの 2 つ)', () => {
    const s = setup({ mode: 'split' });
    expect(barButtons(s.editBar()).map((b) => b.getAttribute('data-pkc-action'))).toEqual(['commit-edit', 'cancel-edit']);
    expect(s.root.querySelector('[data-pkc-field="edit-all"]')).toBeNull();
  });

  it('🔴 字数の枠は書式の帯の右端に在る(編集の操作のバーには無い)', () => {
    const s = setup();
    const stats = s.formatBar().querySelector('[data-pkc-field="edit-stats"]')!;
    expect(stats, '書式の帯に字数の枠の器が無い').not.toBeNull();
    expect(s.formatBar().lastElementChild).toBe(stats);
    expect(stats.querySelector('[data-pkc-field="total-chars"]')).not.toBeNull();
    expect(stats.querySelector('[data-pkc-field="selection-stats"]')).not.toBeNull();
    expect(s.editBar().querySelector('[data-pkc-field="total-chars"], [data-pkc-field="selection-stats"]')).toBeNull();
  });

  it('🔴 PC: 編集の操作のバーは題名の欄のすぐ下、その下に書式の帯', () => {
    const s = setup();
    const title = s.root.querySelector('[data-pkc-field="editor-title"]')!;
    expect(title.nextElementSibling).toBe(s.editBar());
    expect(s.editBar().nextElementSibling).toBe(s.formatBar());
  });

  for (const layout of ['phone', 'tablet'] as const) {
    it(`🔴 ${layout}: 編集の操作のバーは上部のバーの中(閲覧の「編集」と同じ場所)。node は 1 つ`, () => {
      const s = setup({ layout });
      const band = s.root.querySelector<HTMLElement>('[data-pkc-region="phone-bar"]')!;
      expect(band.hidden, '上部のバーが出ていない(前提)').toBe(false);
      expect(band.contains(s.editBar()), '上部のバーに入っていない').toBe(true);
      expect(s.root.querySelectorAll('[data-pkc-action="commit-edit"]')).toHaveLength(1);
      expect(s.root.querySelectorAll('[data-pkc-action="cancel-edit"]')).toHaveLength(1);
      // 書式の帯は本文の器(上部のバーの外)に残る
      expect(band.contains(s.formatBar())).toBe(false);
    });

    it(`🔴 ${layout}: 保存すると上部のバーから消え、閲覧の「編集」に焦点が戻る(#1163)`, () => {
      const s = setup({ layout });
      const band = s.root.querySelector<HTMLElement>('[data-pkc-region="phone-bar"]')!;
      const save = band.querySelector<HTMLButtonElement>('[data-pkc-action="commit-edit"]')!;
      save.focus();
      save.click();
      expect(s.d.getState().phase).toBe('ready');
      expect(s.root.querySelector('[data-pkc-bar="edit"]'), '編集を抜けたのに編集の操作が残っている').toBeNull();
      expect(band.querySelector('[data-pkc-action="commit-edit"]')).toBeNull();
      const edit = s.root.querySelector<HTMLButtonElement>('[data-pkc-bar="read"] [data-pkc-action="start-edit"]')!;
      expect(document.activeElement, '保存したあと「編集」に焦点が戻らない').toBe(edit);
    });
  }

  it('🔴 やめると(変えていなければ聞かずに)閲覧へ戻り、「編集」に焦点が戻る', () => {
    const s = setup({ layout: 'phone' });
    s.root.querySelector<HTMLButtonElement>('[data-pkc-region="phone-bar"] [data-pkc-action="cancel-edit"]')!.click();
    expect(s.d.getState().phase).toBe('ready');
    expect(s.root.querySelector('[data-pkc-bar="edit"]')).toBeNull();
    const edit = s.root.querySelector<HTMLButtonElement>('[data-pkc-bar="read"] [data-pkc-action="start-edit"]')!;
    expect(document.activeElement).toBe(edit);
  });

  it('🔴 「全文を編集」が予約に回ったら名前が「開いています…」になり aria-busy が立つ。開いたら元へ戻る(#2159 §2)', () => {
    const s = setup();
    const all = s.root.querySelector<HTMLButtonElement>('[data-pkc-field="edit-all"]')!;
    // 予約に回った状態を作る(描き直しが届く前に押した場合 ── 実際の予約の段取りは live-editor の検査が見る)
    let pending = true;
    vi.spyOn(RowSwap.prototype, 'pendingAll', 'get').mockImplementation(() => pending);
    vi.spyOn(RowSwap.prototype, 'activateAll').mockImplementation(() => true);
    all.click();
    expect(all.getAttribute('aria-busy')).toBe('true');
    expect(all.getAttribute('aria-label')).toBe('開いています…');
    expect(all.textContent).toBe('開いています…');
    expect(all.querySelector('[data-pkc-icon]'), '処理中に絵が消えた').not.toBeNull();
    expect(all.hasAttribute('data-pkc-icon-only'), '処理中もアイコンだけのボタンのまま').toBe(true);
    // 描き直しが届いて開いた(予約が外れた)→ 本文の器が変わったのを見て元へ戻す
    pending = false;
    all.click();
    expect(all.hasAttribute('aria-busy')).toBe(false);
    expect(all.getAttribute('aria-label')).toBe(EDIT_ALL_LABEL);
    expect(all.textContent).toBe(EDIT_ALL_LABEL);
  });
});

describe('書式の帯(#2177 段 1)', () => {
  it('🔴 直接出すボタンは全部アイコンだけ・絵がある・名前(aria-label と器の中の字)と「名前: 」で始まる説明がある', () => {
    const bar = buildFormatBar();
    const shown = barButtons(bar);
    expect(shown.length, '帯のボタンが少なすぎる(空振り)').toBeGreaterThanOrEqual(visibleBarItems().length + 1);
    for (const b of shown) {
      const id = b.getAttribute(BAR_ITEM_ATTR) ?? b.getAttribute('data-pkc-action')!;
      const name = b.getAttribute('aria-label') ?? '';
      expect(b.hasAttribute('data-pkc-icon-only'), `${id}: アイコンだけになっていない`).toBe(true);
      expect(b.querySelector('[data-pkc-icon]'), `${id}: 絵が無い(空の枠になる)`).not.toBeNull();
      expect(name, `${id}: aria-label が無い`).not.toBe('');
      expect(b.querySelector('[data-pkc-field="label"]')?.textContent, `${id}: 器の中に名前の字が無い`).not.toBe('');
      expect(b.title, `${id}: 説明が無い`).not.toBe('');
      if (b.getAttribute('data-pkc-action') !== 'open-format-more')
        expect(b.title.startsWith(`${b.querySelector('[data-pkc-field="label"]')!.textContent}: `), `${id}: 説明「${b.title}」が名前で始まらない`).toBe(true);
    }
    // 太字の説明にはショートカットキーが併記される
    const bold = bar.querySelector<HTMLElement>(`[${BAR_ITEM_ATTR}="op:bold"]`)!;
    expect(bold.title).toBe('太字: 選んだ範囲を太字にします(もう一度押すと外れます)(Ctrl + B)');
    // 一覧で読む説明は名前を繰り返さない
    expect(bold.getAttribute(MENU_HINT_ATTR)).toBe('選んだ範囲を太字にします(もう一度押すと外れます)');
    // ▾ の印は字ではなくアイコン(textContent が名前のまま)
    const color = bar.querySelector<HTMLElement>(`[${BAR_ITEM_ATTR}="menu:color"]`)!;
    expect(color.textContent).toBe('文字色');
    expect(color.querySelector('[data-pkc-field="menu-caret"]')).not.toBeNull();
    const more = bar.querySelector<HTMLElement>(':scope > [data-pkc-action="open-format-more"]')!;
    expect(more.textContent).toBe('その他');
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
  });

  it('🔴 「ページ設定」は帯に常設しない ──「その他」の一覧の元に在る', () => {
    const bar = buildFormatBar();
    const page = [...bar.querySelectorAll<HTMLElement>('[data-pkc-action="open-page-setup"]')];
    expect(page).toHaveLength(1);
    expect(page[0]!.closest('[data-pkc-field="format-more-source"]'), '「ページ設定」が帯に直接出ている').not.toBeNull();
    expect(moreBarItems().map(barItemId)).toContain('action:open-page-setup');
    expect(visibleBarItems().map(barItemId)).not.toContain('action:open-page-setup');
  });

  it('🔴 回す順は直接出す物と同じ顔ぶれ(漏れも余分も無い)。最後の 5 つはスマホで続けて押す書式', () => {
    expect([...FORMAT_BAR_FOLD_ORDER].sort()).toEqual(visibleBarItems().map(barItemId).sort());
    expect(new Set(FORMAT_BAR_FOLD_ORDER).size).toBe(FORMAT_BAR_FOLD_ORDER.length);
    const last5 = FORMAT_BAR_FOLD_ORDER.slice(-5).map((id) => id.replace(/^op:/, ''));
    expect(last5.sort()).toEqual([...COMPACT_BAR_OPS].sort());
    // 一覧の項目の元も絵を持つ(一覧は「アイコン + 名前」── 標準書 §7)
    for (const id of moreBarItems().map(barItemId)) expect(formatItemIcon(id), `${id}: 一覧の絵が無い`).not.toBeNull();
  });

  /** 帯の幅を偽物にする: 見えているボタン 1 つ 40px・塊の間 0・「その他」40px・字数の枠は `stats` px。 */
  function narrowable(width: { v: number }, stats = 0) {
    const need = (bar: HTMLElement): number => {
      let sum = 0;
      for (const c of bar.children) {
        const el = c as HTMLElement;
        if (el.hidden || el.hasAttribute(OVERFLOW_ATTR)) continue;
        if (el.getAttribute('data-pkc-field') === 'format-group')
          sum += [...el.children].filter((b) => !b.hasAttribute(OVERFLOW_ATTR)).length * 40;
        else if (el.tagName === 'BUTTON') sum += 40;
        else if (el.getAttribute('data-pkc-field') === 'edit-stats') sum += stats;
      }
      return sum;
    };
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('data-pkc-region') === 'format-bar' ? width.v : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('data-pkc-region') === 'format-bar' ? Math.max(width.v, need(this)) : 0;
    });
  }
  const tuckedIds = (bar: HTMLElement): string[] =>
    [...bar.querySelectorAll<HTMLElement>(`[${BAR_ITEM_ATTR}][${OVERFLOW_ATTR}]`)].map((b) => b.getAttribute(BAR_ITEM_ATTR)!);

  it('🔴 幅が足りないと回す順に「その他」へ回し、塊が空になれば塊も畳む。広がれば全部戻る', () => {
    const width = { v: 2000 };
    narrowable(width);
    const bar = buildFormatBar();
    document.body.append(bar);
    expect(fitFormatBar(bar)).toBe(0);
    expect(tuckedIds(bar)).toEqual([]);
    // 19 個 + その他 = 800px。560px なら 6 個回す(先頭から 6 個)
    width.v = 560;
    expect(fitFormatBar(bar)).toBe(6);
    expect(tuckedIds(bar).sort()).toEqual(FORMAT_BAR_FOLD_ORDER.slice(0, 6).sort());
    // 表・ノートリンク・添付の塊は全部回ったので、塊ごと畳む
    const groups = [...bar.querySelectorAll<HTMLElement>(':scope > [data-pkc-field="format-group"]')];
    expect(groups.map((g) => g.hasAttribute(OVERFLOW_ATTR))).toEqual([false, false, false, true]);
    // スマホ幅相当(240px = 5 個 + その他): 最後まで残るのはスマホで続けて押す 5 つ
    width.v = 240;
    fitFormatBar(bar);
    const left = barButtons(bar)
      .filter((b) => !b.hasAttribute(OVERFLOW_ATTR) && b.closest(`[${OVERFLOW_ATTR}]`) === null)
      .map((b) => b.getAttribute('data-pkc-format') ?? b.getAttribute('data-pkc-action'));
    expect(left.sort()).toEqual([...COMPACT_BAR_OPS, 'open-format-more'].sort());
    // 広がれば戻る
    width.v = 2000;
    expect(fitFormatBar(bar)).toBe(0);
    expect(bar.querySelectorAll(`[${OVERFLOW_ATTR}]`)).toHaveLength(0);
  });

  it('🔴 字数の枠の幅も数える(全体の字数が長くなれば、もう 1 つ回す)', () => {
    const width = { v: 800 };
    narrowable(width, 0);
    const bar = buildFormatBar();
    document.body.append(bar);
    expect(fitFormatBar(bar)).toBe(0);
    vi.restoreAllMocks();
    narrowable(width, 90);
    expect(fitFormatBar(bar)).toBe(3);
  });

  it('幅 0(出ていない)では測らない ── 全部回してしまわない', () => {
    const bar = buildFormatBar();
    expect(fitFormatBar(bar)).toBe(-1);
    expect(bar.querySelectorAll(`[${OVERFLOW_ATTR}]`)).toHaveLength(0);
  });

  it('🔴 回した物は「その他」の一覧の先頭に「アイコン + 名前」で並び、押すと同じ受け手が動く。▾ を回したら中身を並べる', () => {
    const width = { v: 2000 };
    narrowable(width);
    const s = setup({ mode: 'split' });
    const bar = s.formatBar();
    width.v = 400; // 10 個 + その他 → 先頭から 10 個回す(添付…コード)
    fitFormatBar(bar);
    expect(tuckedIds(bar).length).toBe(10);
    bar.querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-format-more"]')!.click();
    const rows = s.menuRows();
    const labels = rows.map((r) => r.querySelector('[data-pkc-field="label"]')?.textContent ?? r.textContent);
    // 先頭は帯の並び順で回した物(配置 ▾ と文字色 ▾ は中身を並べる)
    expect(labels.slice(0, 3)).toEqual(['取り消し線', '下線', 'ハイライト']);
    expect(labels, '回した「文字色」の中身が並んでいない').toContain('赤');
    expect(labels, '回した「配置」の中身が並んでいない').toContain('中央揃え');
    expect(labels).toContain('添付を挿入');
    // 末尾の側に、いつもの一覧(ページ設定まで)が続く
    expect(labels.at(-1)).toBe('ページ設定…');
    // 項目は絵を持つ
    const strike = rows[0]!;
    expect(strike.querySelector('[data-pkc-icon]')?.getAttribute('data-pkc-symbol')).toBe('fmt-strike');
    // 説明は名前を繰り返さない
    expect(strike.getAttribute('data-pkc-hint') ?? '').not.toMatch(/^取り消し線: /);
    // 押すと帯のボタンと同じ受け手(本文の欄に取り消し線が入る)
    const ta = s.root.querySelector<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    ta.focus();
    ta.setSelectionRange(0, 2);
    strike.click();
    expect(ta.value).toBe('~~本文~~');
  });
});
