/** @vitest-environment happy-dom */
/**
 * 🔴 **@ の小窓: 同じ題名の行は 2 段、切った時は下に「N 件のうち M 件」**(#2423 / #2424 / 外部レビュー Q-094・Q-095)。
 *
 * 直す前: 同じ題名の見分けの字(#2416)を足した行は 1 段のままで、題名が「…」で切れた。候補は 8 件で切り、残りがあることを
 * どこにも出さなかった。見る物:
 * - 候補の材料: 同じ題名の行にだけ `sameTitle` が立つ / 切った時だけ「N 件のうち M 件」の字(ノートだけを数える)
 * - 小窓: `stacked` の行にだけ 2 段の印 / 下の 1 行は選べない(`↓` で止まらない、押しても入らない)/ 切っていなければ出ない
 * - CSS: 2 段の行は折り返す(`white-space: normal`)、下の 1 行は小窓の下に残る(送りの箱の外。#2429)
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { bindInlineComplete, withCompleteNote, type CompleteItem } from '../../src/adapter/ui/render/inline-complete';
import { atChoices, COMPLETE_LIMIT, completeCutNote, assetTotal, slashTotal } from '../../src/features/markdown/inline-complete';
import { entryPickTotal } from '../../src/features/entry-ref/entry-pick';

const REGION = '[data-pkc-region="inline-complete"]';
const meta = (lid: string, title: string, entryOrder: number): EntryMeta => ({
  lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder,
  status: null, date: null, archived: false, bodyChars: null,
});

function setup(list: readonly CompleteItem[]) {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.innerHTML = '<div data-pkc-region="detail"><textarea data-pkc-field="editor-body"></textarea></div>';
  document.body.append(root);
  const ta = root.querySelector('textarea')!;
  const got: string[] = [];
  const unbind = bindInlineComplete(root, { items: () => list });
  const type = (v: string): void => {
    ta.focus();
    ta.value = v;
    ta.setSelectionRange(v.length, v.length);
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
  };
  const item = (t: string, stacked = false): CompleteItem => ({ title: t, sub: '添え書き', stacked, accept: () => got.push(t) });
  return { root, ta, type, got, item, unbind, menu: () => root.querySelector<HTMLElement>(REGION) };
}

describe('#2423 / #2424 候補の材料', () => {
  const metas = new Map<string, EntryMeta>();
  for (let i = 1; i <= 12; i++) metas.set(`n${String(i)}`, meta(`n${String(i)}`, `報告${String(i)}`, i));
  metas.set('a', meta('a', '議事録', 20));
  metas.set('b', meta('b', '議事録', 21));
  const order = [...metas.keys()];

  it('🔴 同じ題名の行にだけ sameTitle が立つ', () => {
    const c = atChoices('議事録', new Date('2026-12-28T00:00:00Z'), metas, order, null);
    const notes = c.filter((x) => x.kind === 'note');
    expect(notes.length).toBe(2);
    for (const n of notes) expect(n.kind === 'note' && n.sameTitle).toBe(true);
    const one = atChoices('報告1', new Date('2026-12-28T00:00:00Z'), metas, order, null).filter((x) => x.kind === 'note');
    expect(one.every((n) => n.kind === 'note' && !n.sameTitle), '題名が 1 件の行は 1 段のまま').toBe(true);
  });

  it('🔴 切った時だけ「N 件のうち M 件」(ノートだけを数える)', () => {
    const c = atChoices('報告', new Date('2026-12-28T00:00:00Z'), metas, order, null);
    const shown = c.filter((x) => x.kind === 'note').length;
    expect(shown, '前提: 8 件で切っている').toBe(COMPLETE_LIMIT);
    const total = entryPickTotal(metas, order, '報告', null);
    expect(total).toBe(12);
    expect(completeCutNote(shown, total)).toBe('候補 12 件のうち 8 件が入っています。続けて打つと絞れます');
    expect(completeCutNote(2, 2), '切っていなければ出さない').toBe('');
  });

  it('対照: / と (asset: も、切る前の数を数えられる', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ lid: 'x', name: `図${String(i)}.png`, mime: 'image/png', size: 1, key: `k${String(i)}` }));
    expect(assetTotal(rows, '図')).toBe(10);
    expect(assetTotal(rows, '図3')).toBe(1);
    expect(slashTotal([], '')).toBeGreaterThan(COMPLETE_LIMIT);
  });
});

describe('#2423 / #2424 小窓', () => {
  it('🔴 stacked の行にだけ 2 段の印が付く', () => {
    const s0 = setup([]);
    const list = [s0.item('議事録', true), s0.item('報告')];
    s0.unbind();
    const s = setup(list);
    s.type('@議');
    const rows = [...s.root.querySelectorAll<HTMLElement>(`${REGION} [data-pkc-field="inline-complete-item"]`)];
    expect(rows.map((r) => r.hasAttribute('data-pkc-stacked'))).toEqual([true, false]);
    s.unbind();
  });

  it('🔴 下の 1 行は選べない(↓ で止まらない、押しても入らない)/ 切っていなければ出ない', () => {
    const s0 = setup([]);
    const items = [s0.item('一'), s0.item('二')];
    s0.unbind();
    const s = setup(withCompleteNote(items, '12 件のうち 2 件を出しています。続けて打つと絞れます'));
    s.type('@報');
    const menu = s.menu()!;
    const note = menu.querySelector<HTMLElement>('[data-pkc-field="inline-complete-note"]');
    expect(note?.textContent).toBe('12 件のうち 2 件を出しています。続けて打つと絞れます');
    expect(note!.getAttribute('role'), '選べる行(option)にしない').toBeNull();
    expect(menu.getAttribute('aria-describedby')).toBe(note!.id);
    expect(menu.lastElementChild, '下に置く(出た時に候補の行をずらさない)').toBe(note);
    for (let i = 0; i < 3; i++) s.ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(menu.querySelector('[aria-selected="true"]')?.textContent, '↓ を 3 回で 2 件を回る(下の 1 行に止まらない)').toContain('二');
    note!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(s.got, '下の 1 行を押しても何も入らない').toEqual([]);
    expect(s.menu(), '下の 1 行を押しても小窓は閉じない').not.toBeNull();
    s.unbind();
    const t = setup(withCompleteNote(items, ''));
    t.type('@報');
    expect(t.menu()!.querySelector('[data-pkc-field="inline-complete-note"]'), '切っていなければ出さない').toBeNull();
    t.unbind();
  });

  it('CSS: 2 段の行は折り返し、下の 1 行は小窓の下に残る', () => {
    const css = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (sel: string): string => {
      const i = css.indexOf(`${sel} {`);
      expect(i, `${sel} の規則が無い(空振り)`).toBeGreaterThanOrEqual(0);
      return css.slice(i, css.indexOf('}', i));
    };
    const stacked = rule("[data-pkc-field='inline-complete-item'][data-pkc-stacked]");
    expect(stacked).toContain('flex-direction: column');
    expect(stacked).toContain('white-space: normal');
    expect(rule("[data-pkc-field='inline-complete-item'][data-pkc-stacked] > span:first-child")).toContain('overflow-wrap: anywhere');
    // 下の 1 行は送りの箱の外に置く(#2429)── sticky で候補の行に重ねない
    const note = rule("[data-pkc-field='inline-complete-note']");
    expect(note).toContain('flex: none');
    expect(note).not.toContain('sticky');
  });
});
