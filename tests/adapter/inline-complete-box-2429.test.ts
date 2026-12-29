/** @vitest-environment happy-dom */
/**
 * 🔴 **候補の小窓: 件数の行は送りの箱の外 / 背の低い画面では縮めて収める / 数は出ている行に合わせる**
 * (#2429 / #2430 / #2431 / 外部レビュー Q-096・Q-097・Q-098)。
 *
 * 直す前:
 * - 件数の行を、候補の行と同じ送りの箱の中に `sticky` で重ねていたので、選んでいない下の行がその下に隠れた。
 * - 小窓は「下に収まらなければ上、上にも収まらなければ下」で高さを縮めず、背の低い画面で下にはみ出した。
 *   高さは `innerHeight` で測っていて、スマホでキーボードが出ても縮まない時がある。
 * - `@` の件数はノートだけを数え、出ている日付の行が入っていなかった(8 行出ているのに「5 件のうち 4 件」)。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { bindInlineComplete, withCompleteNote, type CompleteItem } from '../../src/adapter/ui/render/inline-complete';
import { atChoices, atCutNote } from '../../src/features/markdown/inline-complete';
import type { EntryMeta } from '../../src/core/model/entry-meta';

const REGION = '[data-pkc-region="inline-complete"]';
const LIST = '[data-pkc-field="inline-complete-list"]';
const NOTE = '[data-pkc-field="inline-complete-note"]';

function setup(list: readonly CompleteItem[]) {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.innerHTML = '<div data-pkc-region="detail"><textarea data-pkc-field="editor-body"></textarea></div>';
  document.body.append(root);
  const ta = root.querySelector('textarea')!;
  const unbind = bindInlineComplete(root, { items: () => list });
  const type = (v: string): void => {
    ta.focus();
    ta.value = v;
    ta.setSelectionRange(v.length, v.length);
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  return { root, ta, type, unbind, menu: () => root.querySelector<HTMLElement>(REGION) };
}

const items = (n: number): CompleteItem[] =>
  Array.from({ length: n }, (_, i) => ({ title: `報告${String(i + 1)}`, sub: '添え書き', stacked: true, accept: () => undefined }));

describe('#2429 件数の行は送りの箱の外', () => {
  it('🔴 候補の行は送りの箱の中、件数の行はその外(小窓の下)', () => {
    const s = setup(withCompleteNote(items(8), '12 件のうち 8 件を出しています。続けて打つと絞れます'));
    s.type('@報');
    const menu = s.menu()!;
    const list = menu.querySelector(LIST);
    const note = menu.querySelector(NOTE);
    expect(list, '送りの箱がある').not.toBeNull();
    expect(note).not.toBeNull();
    expect(list!.contains(note), '件数の行は送りの箱の外').toBe(false);
    expect(list!.querySelectorAll('[data-pkc-field="inline-complete-item"]').length, '候補の行は全部送りの箱の中').toBe(8);
    expect(menu.querySelectorAll('[data-pkc-field="inline-complete-item"]').length, '箱の外に候補の行は無い').toBe(8);
    expect(menu.lastElementChild, '件数の行は小窓の下').toBe(note);
    s.unbind();
  });

  it('CSS: 送るのは候補の箱だけ、小窓そのものは送らない、件数の行は sticky でない', () => {
    const css = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (sel: string): string => {
      const i = css.indexOf(`${sel} {`);
      expect(i, `${sel} の規則が無い(空振り)`).toBeGreaterThanOrEqual(0);
      return css.slice(i, css.indexOf('}', i));
    };
    const box = rule("[data-pkc-field='inline-complete-list']");
    expect(box).toContain('overflow-y: auto');
    expect(box, '背の低い画面で縮むのはこの箱').toContain('min-height: 0');
    const region = rule("[data-pkc-region='inline-complete']");
    expect(region).toContain('overflow: hidden');
    expect(region).not.toContain('overflow-y: auto');
    expect(rule("[data-pkc-field='inline-complete-note']")).not.toContain('sticky');
  });
});

describe('#2430 背の低い画面では縮めて収める', () => {
  const win = window as unknown as { visualViewport?: unknown };
  const proto = HTMLElement.prototype;
  const savedVV = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const savedOH = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  afterEach(() => {
    if (savedVV !== undefined) Object.defineProperty(window, 'visualViewport', savedVV);
    else delete win.visualViewport;
    if (savedOH !== undefined) Object.defineProperty(proto, 'offsetHeight', savedOH);
  });
  const stub = (viewHeight: number, popupHeight: number): void => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: { offsetTop: 0, height: viewHeight } });
    Object.defineProperty(proto, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches(REGION) ? popupHeight : 0;
      },
    });
  };
  const openAt = (caretTop: number) => {
    const s = setup(withCompleteNote(items(8), '12 件のうち 8 件を出しています。続けて打つと絞れます'));
    const orig = s.ta.getBoundingClientRect.bind(s.ta);
    s.ta.getBoundingClientRect = () => ({ ...orig(), top: caretTop, left: 20 }) as DOMRect;
    s.type('@報');
    return s;
  };

  it('🔴 上にも下にも収まらない時は、広い方に入る高さまで縮める(見えている高さは visualViewport)', () => {
    // innerHeight は高いまま、キーボードが出て見えている高さだけ 300px になった形
    stub(300, 256);
    const s = openAt(150);
    const m = s.menu()!;
    const top = Number.parseFloat(m.style.top);
    const max = Number.parseFloat(m.style.maxHeight);
    expect(Number.isFinite(max), '高さを縮める').toBe(true);
    expect(max).toBeLessThan(256);
    expect(top, '上にはみ出さない').toBeGreaterThanOrEqual(4);
    expect(top + max, '見えている所の下にはみ出さない').toBeLessThanOrEqual(300 - 4);
    s.unbind();
  });

  it('対照: 収まる時は縮めない(CSS の上限のまま)', () => {
    stub(900, 256);
    const s = openAt(150);
    expect(s.menu()!.style.maxHeight).toBe('');
    s.unbind();
  });
});

describe('#2431 件数は出ている候補の行に合わせる', () => {
  const meta = (lid: string, title: string, entryOrder: number): EntryMeta => ({
    lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder,
    status: null, date: null, archived: false, bodyChars: null,
  });
  it('🔴 日付の行も数える(出している数 = 出ている行の数)', () => {
    const metas = new Map<string, EntryMeta>();
    for (let i = 1; i <= 12; i++) metas.set(`n${String(i)}`, meta(`n${String(i)}`, `報告${String(i)}`, i));
    const order = [...metas.keys()];
    const c = atChoices('', new Date('2026-12-28T00:00:00Z'), metas, order, null);
    const dates = c.filter((x) => x.kind === 'date').length;
    expect(dates, '日付の行が出ている(空振りでない)').toBeGreaterThan(0);
    const note = atCutNote(c, 12);
    expect(note).toBe(`候補 ${String(dates + 12)} 件のうち ${String(c.length)} 件が入っています。続けて打つと絞れます`);
    expect(atCutNote(c, c.length - dates), '切っていなければ出さない').toBe('');
  });
});
