/** @vitest-environment happy-dom */
/**
 * 🔴 **標準のバー**(#2177 段 2。正本 `docs/development/ui-toolbar-menu-standard-2026-12.md` §4.2〜§4.4 / §7)。
 *
 * 守る主張:
 *  1. 段の数は**縦の重なり**で数える(高さの違う物を中央で揃えた 1 段を 3 段と読まない)
 *  2. 標準のバーは**子を全部数える** ── 引っ込めない物(範囲・情報)が 2 段目へ落ちても「1 段」と読まない
 *  3. 「⋯」は ① 引っ込めた物を「アイコン + 名前」で並べ、説明は名前を繰り返さず、押した状態に印を付ける
 *     ② 項目を押すと**元のボタン**が押される ③ 引っ込めた選択欄は選択肢を 1 つずつ項目にし、選ぶと値を替えて `change` を送る
 *  4. 各アプリのバーは標準の形(印・アイコンだけのボタンの名前と説明・メニューの名前)
 *
 * ⚠ happy-dom は配置を計算しないので、1・2 は `getBoundingClientRect` を左から詰める小さな配置で与える。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  APP_MORE,
  BAR_STD_ATTR,
  fitBar,
  makeBarMore,
  MENU_LABEL_ATTR,
  OVERFLOW_ATTR,
  rowCount,
} from '../../src/adapter/ui/render/bar-overflow';
import { iconSpan, markIconOnly } from '../../src/adapter/ui/render/icons';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { GraphRenderer } from '../../src/adapter/ui/render/graph';
import { ScheduleRenderer } from '../../src/adapter/ui/render/schedule';
import { ContactsRenderer } from '../../src/adapter/ui/render/contacts';
import { initialState, type AppState } from '../../src/adapter/state/app-state';
import { applyPlaceLayout } from '../../src/adapter/ui/render/place-board';
import { BAR_FIELD, resetCanvasMemory, syncBoardView } from '../../src/adapter/ui/render/canvas-viewport';

beforeEach(() => {
  document.body.textContent = '';
});

/** 決まった矩形を返す。 */
function rectAt(el: HTMLElement, x: number, y: number, w: number, h: number): void {
  el.getBoundingClientRect = () =>
    ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y, toJSON: () => ({}) }) as DOMRect;
}

describe('段の数(rowCount)', () => {
  it('🔴 高さの違う物を中央で揃えた 1 段は 1 段(上端の種類で数えない)', () => {
    const a = document.createElement('button');
    const b = document.createElement('span');
    const c = document.createElement('button');
    rectAt(a, 0, 4, 36, 36); // 36px のボタン
    rectAt(b, 40, 13, 60, 18); // 18px の字
    rectAt(c, 104, 0, 44, 44); // 44px の「⋯」
    expect(rowCount([a, b, c])).toBe(1);
  });

  it('前の段の下端より下から始まる物は新しい段 / 幅 0(隠した物)は数えない', () => {
    const a = document.createElement('button');
    const b = document.createElement('button');
    const hidden = document.createElement('button');
    rectAt(a, 0, 0, 36, 36);
    rectAt(b, 0, 40, 36, 36);
    rectAt(hidden, 0, 90, 0, 0);
    expect(rowCount([a, b])).toBe(2);
    expect(rowCount([a, b, hidden])).toBe(2);
    expect(rowCount([a])).toBe(1);
  });
});

/**
 * 小さな配置: バーの子(引っ込めた物を除く)を DOM の順に左から詰め、幅 `W` を超えたら次の段へ。
 * 子の幅は `data-w`。バーに居ない物・引っ込めた物は幅 0。
 */
function layoutBar(bar: HTMLElement, W: number, els: HTMLElement[]): void {
  const place = (): Map<HTMLElement, [number, number, number]> => {
    const m = new Map<HTMLElement, [number, number, number]>();
    let x = 0;
    let y = 0;
    for (const c of bar.children) {
      const el = c as HTMLElement;
      if (el.hasAttribute(OVERFLOW_ATTR)) continue;
      const w = Number(el.getAttribute('data-w'));
      if (x + w > W && x > 0) {
        x = 0;
        y += 40;
      }
      m.set(el, [x, y, w]);
      x += w;
    }
    return m;
  };
  rectAt(bar, 0, 0, W, 36);
  for (const el of els) {
    el.getBoundingClientRect = () => {
      const p = place().get(el);
      const [x, y, w] = p ?? [0, 0, 0];
      return { left: x, top: y, right: x + w, bottom: y + (p ? 36 : 0), width: w, height: p ? 36 : 0, x, y, toJSON: () => ({}) } as DOMRect;
    };
  }
}

function barWith(std: boolean) {
  const bar = document.createElement('div');
  if (std) bar.setAttribute(BAR_STD_ATTR, '');
  document.body.append(bar);
  const mk = (name: string, w: number): HTMLElement => {
    const b = document.createElement('button');
    b.setAttribute('data-name', name);
    b.setAttribute('data-w', String(w));
    bar.append(b);
    return b;
  };
  const c1 = mk('c1', 80);
  const c2 = mk('c2', 80);
  const c3 = mk('c3', 80);
  // 引っ込めない物(3D の情報・グラフの範囲のような物)が**後ろ**に在る ── 2 段目へ落ちるのはこれ
  const keep = mk('keep', 100);
  const more = makeBarMore(APP_MORE);
  more.setAttribute('data-w', '30');
  layoutBar(bar, 300, [c1, c2, c3, keep, more]);
  return { bar, more, c1, c2, c3, keep };
}

describe('🔴 標準のバーは子を全部数える(fitBar)', () => {
  it('引っ込めない物が 2 段目へ落ちる幅では、候補を後ろから「⋯」へ回して 1 段に戻す', () => {
    const { bar, more, c1, c2, c3, keep } = barWith(true);
    fitBar(bar, more, { candidates: () => [c1, c2, c3], more: APP_MORE });
    expect(c3.hasAttribute(OVERFLOW_ATTR), '後ろの候補が引っ込まない').toBe(true);
    expect(c1.hasAttribute(OVERFLOW_ATTR)).toBe(false);
    expect(c2.hasAttribute(OVERFLOW_ATTR)).toBe(false);
    expect(keep.hasAttribute(OVERFLOW_ATTR), '引っ込めない物を引っ込めた').toBe(false);
    expect(more.parentElement, '「⋯」が無い').toBe(bar);
    expect(rowCount([...bar.children] as HTMLElement[])).toBe(1);
  });

  it('対照: 標準の印が無いバー(左の列の帯)は候補だけを数える ── 同じ配置で何も引っ込めない', () => {
    const { bar, more, c1, c2, c3 } = barWith(false);
    fitBar(bar, more, { candidates: () => [c1, c2, c3], more: APP_MORE });
    expect([c1, c2, c3].some((c) => c.hasAttribute(OVERFLOW_ATTR))).toBe(false);
    expect(rowCount([...bar.children] as HTMLElement[]), '対照が 2 段になっていない(配置の空振り)').toBe(2);
  });

  it('入り切る幅では何も引っ込めず、「⋯」も置かない(顔ぶれを変えない)', () => {
    const { bar, more, c1, c2, c3, keep } = barWith(true);
    layoutBar(bar, 1000, [c1, c2, c3, keep, more]);
    fitBar(bar, more, { candidates: () => [c1, c2, c3], more: APP_MORE });
    expect(bar.querySelectorAll(`[${OVERFLOW_ATTR}]`)).toHaveLength(0);
    expect(more.parentElement).toBeNull();
  });
});

describe('🔴 「⋯」の一覧(binder の click-bar-item)', () => {
  function setup() {
    const root = document.createElement('div');
    root.setAttribute('data-pkc-slot', 'root');
    document.body.append(root);
    const d = new Dispatcher();
    bindActions(root, d, {});
    const bar = document.createElement('div');
    bar.setAttribute(BAR_STD_ATTR, '');
    root.append(bar);
    // ① 引っ込めたアイコンのボタン(名前は器の中の字、説明は「名前: 起きること」)
    const wide = markIconOnly(document.createElement('button'));
    wide.type = 'button';
    const wideLabel = document.createElement('span');
    wideLabel.setAttribute('data-pkc-field', 'label');
    wideLabel.textContent = '広い画面で開く';
    wide.append(iconSpan('open-wide'), wideLabel);
    wide.setAttribute('aria-label', '広い画面で開く');
    wide.title = '広い画面で開く: 中央のペインで大きく開きます';
    wide.setAttribute(OVERFLOW_ATTR, '');
    let wideClicks = 0;
    wide.addEventListener('click', () => (wideClicks += 1));
    // ② 引っ込めた切り替え(メニューの名前は MENU_LABEL、押した状態)
    const mode = document.createElement('button');
    mode.type = 'button';
    mode.textContent = '円';
    mode.setAttribute(MENU_LABEL_ATTR, '表示モード: 円');
    mode.setAttribute('aria-pressed', 'true');
    mode.title = '表示モード: 円: 円に並べます';
    mode.setAttribute(OVERFLOW_ATTR, '');
    // ③ 引っ込めた選択欄
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', '週の始まり');
    for (const [v, t] of [['0', '日曜始まり'], ['1', '月曜始まり']]) {
      const o = document.createElement('option');
      o.value = v!;
      o.textContent = t!;
      sel.append(o);
    }
    sel.value = '0';
    sel.setAttribute(OVERFLOW_ATTR, '');
    const changes: string[] = [];
    sel.addEventListener('change', () => changes.push(sel.value));
    // ④ 出ている物(一覧に出ない)
    const shown = document.createElement('button');
    shown.type = 'button';
    shown.textContent = '出ている物';
    const more = makeBarMore(APP_MORE);
    bar.append(shown, wide, mode, sel, more);
    const menu = (): HTMLElement | null => root.querySelector('[data-pkc-region="context-menu"]');
    const items = (): HTMLElement[] => [...(menu()?.querySelectorAll<HTMLElement>('[data-pkc-action="click-bar-item"]') ?? [])];
    return { root, bar, more, wide, mode, sel, changes, menu, items, clicks: () => wideClicks };
  }

  afterEach(() => {
    document.body.textContent = '';
  });

  it('引っ込めた物だけが「アイコン + 名前」で並ぶ。説明は名前を繰り返さない。押した状態に印', () => {
    const { more, items } = setup();
    more.click();
    const list = items();
    expect(list.map((b) => b.textContent)).toEqual([
      '広い画面で開く',
      '表示モード: 円',
      '週の始まり: 日曜始まり',
      '週の始まり: 月曜始まり',
    ]);
    expect(list[0]!.querySelector('[data-pkc-icon]'), 'アイコンが無い').not.toBeNull();
    expect(list[0]!.getAttribute('data-pkc-hint')).toBe('中央のペインで大きく開きます');
    expect(list[1]!.getAttribute('aria-checked')).toBe('true');
    expect(list[2]!.getAttribute('aria-checked')).toBe('true');
    expect(list[3]!.getAttribute('aria-checked')).toBe('false');
  });

  it('🔴 項目を押すと元のボタンが押され、一覧は閉じる', () => {
    const { more, items, menu, clicks } = setup();
    more.click();
    items()[0]!.click();
    expect(clicks()).toBe(1);
    expect(menu(), '押しても一覧が閉じない').toBeNull();
  });

  it('🔴 選択欄の項目を選ぶと、元の欄の値が替わり change が届く', () => {
    const { more, items, sel, changes } = setup();
    more.click();
    items().find((b) => b.textContent === '週の始まり: 月曜始まり')!.click();
    expect(sel.value).toBe('1');
    expect(changes).toEqual(['1']);
  });

  it('押せない元のボタンは押せない項目になる / 隠した元は出ない', () => {
    const { more, items, wide, mode } = setup();
    wide.disabled = true;
    mode.hidden = true;
    more.click();
    const list = items();
    expect(list.map((b) => b.textContent)).not.toContain('表示モード: 円');
    const w = list.find((b) => b.textContent === '広い画面で開く')!;
    expect((w as HTMLButtonElement).disabled).toBe(true);
  });
});

/** アイコンだけのボタンは名前(aria-label)と、名前で始まる説明(title)を持つ。 */
function expectNamedIconButtons(bar: Element, min: number): HTMLButtonElement[] {
  const icons = [...bar.querySelectorAll<HTMLButtonElement>('button[data-pkc-icon-only]')];
  expect(icons.length, 'アイコンだけのボタンが足りない(空振り)').toBeGreaterThanOrEqual(min);
  for (const b of icons) {
    const name = b.getAttribute('aria-label') ?? '';
    expect(name, `名前の無いアイコン: ${b.outerHTML.slice(0, 80)}`).not.toBe('');
    expect(b.title.startsWith(`${name}: `), `説明が名前で始まらない: ${name} / ${b.title}`).toBe(true);
    expect(b.querySelector('[data-pkc-icon]'), `${name} にアイコンが無い`).not.toBeNull();
  }
  return icons;
}

describe('各アプリのバーの形', () => {
  it('関係グラフ: 標準の印・範囲は短い語・描き方はメニューの名前つき・道具はアイコン', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const meta = (lid: string) => ({ lid, title: `題${lid}`, archetype: 'text' }) as never;
    new GraphRenderer(host).render({
      ...initialState,
      entryMetas: new Map(['a', 'b'].map((l) => [l, meta(l)])),
      relations: [{ id: 'ab', fromLid: 'a', toLid: 'b', kind: 'semantic' } as never],
      selectedLid: 'a',
    } as AppState);
    const bar = host.querySelector('[data-pkc-field="graph-bar"]')!;
    expect(bar.hasAttribute(BAR_STD_ATTR)).toBe(true);
    const scopes = [...bar.querySelectorAll('[data-pkc-graph-scope]')];
    expect(scopes.map((b) => b.textContent)).toEqual(['選択から', '全体']);
    expect(scopes[0]!.getAttribute('aria-label')).toBe('選んだノートから');
    const modes = [...bar.querySelectorAll('[data-pkc-field="graph-modes"] button')];
    expect(modes.length).toBeGreaterThanOrEqual(2);
    for (const m of modes) expect(m.getAttribute(MENU_LABEL_ATTR)).toBe(`表示モード: ${m.textContent}`);
    const names = expectNamedIconButtons(bar, 2).map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(expect.arrayContaining(['縮小', '拡大']));
    // 倍率は字(いまの倍率)のボタン。「⋯」では押すと起きることが名前
    const reset = bar.querySelector('[data-pkc-graph-zoom="reset"]')!;
    expect(reset.textContent).toBe('100%');
    expect(reset.getAttribute(MENU_LABEL_ATTR)).toBe('倍率を 100% に戻す');
  });

  it('ボード: 標準の印・並び・アイコンの名前と説明・倍率は字', () => {
    resetCanvasMemory();
    const host = document.createElement('div');
    const place = (id: string, x: number) => {
      const el = document.createElement('div');
      el.className = 'pkc-format-block pkc-place';
      el.id = id;
      el.setAttribute('data-pkc-format-block', '');
      for (const [k, v] of Object.entries({ h: '100', w: '200', x: String(x), y: '40' })) el.setAttribute(`data-pkc-${k}`, v);
      return el;
    };
    host.append(place('p1', 120), place('p2', 600));
    document.body.append(host);
    applyPlaceLayout(host, () => null, 0);
    const body = [':::format{#p1 .pkc-place x=120 y=40 w=200 h=100}', ':::', '', ':::format{#p2 .pkc-place x=600 y=40 w=200 h=100}', ':::'].join('\n');
    syncBoardView(host, 'n1', body);
    const bar = document.querySelector(`[data-pkc-field="${BAR_FIELD}"]`)!;
    expect(bar.hasAttribute(BAR_STD_ATTR)).toBe(true);
    const cmds = [...bar.querySelectorAll('[data-pkc-canvas-cmd]')].map((b) => b.getAttribute('data-pkc-canvas-cmd'));
    // 切り替え → 選択・手書き → (整列・グループ) → 見え方 → 設定 の並び
    const order = ['mode', 'select', 'draw', 'zoom-out', 'zoom-reset', 'zoom-in', 'fit', 'minimap', 'default'];
    expect(cmds.filter((c) => order.includes(c!))).toEqual(order);
    const named = expectNamedIconButtons(bar, 6).map((b) => b.getAttribute('aria-label'));
    expect(named).toEqual(expect.arrayContaining(['範囲選択', '手書き', '縮小', '拡大', '全体を表示']));
    const reset = bar.querySelector<HTMLButtonElement>('[data-pkc-canvas-cmd="zoom-reset"]')!;
    expect(reset.hasAttribute('data-pkc-icon-only'), '倍率は字のボタン').toBe(false);
    expect(reset.textContent).toContain('100%');
    expect(reset.title.startsWith('倍率: ')).toBe(true);
    expect(reset.getAttribute(MENU_LABEL_ATTR)).toBe('倍率を 100% に戻す');
  });

  it('予定表: 標準の印・見せ方の切り替えはメニューの名前つき(「⋯」へ回っても何の切り替えか分かる)', () => {
    const region = document.createElement('div');
    document.body.append(region);
    new ScheduleRenderer(region, () => new Date(2026, 8, 10)).render({ ...initialState, calendarMonth: { year: 2026, month: 9 } });
    const bar = region.querySelector('[data-pkc-field="schedule-toolbar"]')!;
    expect(bar.hasAttribute(BAR_STD_ATTR)).toBe(true);
    const modes = [...bar.querySelectorAll('[data-pkc-action="schedule-mode"]')];
    expect(modes.length, '見せ方が無い(空振り)').toBeGreaterThanOrEqual(4);
    for (const m of modes) expect(m.getAttribute(MENU_LABEL_ATTR)).toBe(`予定の見せ方: ${m.textContent}`);
    const week = bar.querySelector('select[data-pkc-field="schedule-week-start"]')!;
    expect(week.getAttribute('aria-label')).toBe('週の始まり');
  });

  it('連絡先: 追加は 1 語の主のボタン・名前と説明は「連絡先を追加」', () => {
    const host = document.createElement('div');
    document.body.append(host);
    new ContactsRenderer(host).render({ ...initialState, contactScan: null } as AppState);
    const adds = host.querySelectorAll<HTMLButtonElement>('[data-pkc-action="contacts-quick-add"]');
    expect(adds).toHaveLength(1);
    const add = adds[0]!;
    expect(add.querySelector('[data-pkc-field="label"]')?.textContent).toBe('追加');
    expect(add.getAttribute('aria-label')).toBe('連絡先を追加');
    expect(add.title.startsWith('連絡先を追加: ')).toBe(true);
    expect(add.querySelector('[data-pkc-icon]'), 'アイコンが無い').not.toBeNull();
  });
});
