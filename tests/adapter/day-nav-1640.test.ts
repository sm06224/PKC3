/** @vitest-environment happy-dom */
/**
 * 🔴 **日付ノートの「前の日 / 次の日」**(#1640 項 2 → #2177 段 0 でアイコンの並びへ)。
 * 出る条件(題名が日付のときだけ)・押せる条件(その向きに日付ノートがある)・押した先(ノートがある日だけ飛ぶ)を見る。
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { initialState, reduce, type AppState } from '../../src/adapter/state/app-state';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { bindActions } from '../../src/adapter/ui/actions/binder';

function meta(lid: string, title: string, order = 1): EntryMeta {
  return {
    lid,
    title,
    archetype: 'text',
    createdAt: null,
    updatedAt: null,
    entryOrder: order,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function stateOn(metas: EntryMeta[], lid: string): AppState {
  let s = reduce(initialState, { type: 'SYS_BOOTED', cid: 'c1', metas, relations: [] }).state;
  s = reduce(s, { type: 'SELECT_ENTRY', lid }).state;
  s = reduce(s, { type: 'BODY_LOADED', lid, body: '本文' }).state;
  return s;
}

const METAS = [meta('a', '2026-10-10'), meta('b', '2026-10-12'), meta('c', '2026-10-20'), meta('x', '買い物')];

async function paint(lid: string): Promise<HTMLElement> {
  const root = document.createElement('div');
  const detail = new DetailRenderer(buildShell(root).detail);
  detail.render(stateOn(METAS, lid));
  await settle();
  return root.querySelector<HTMLElement>('[data-pkc-field="detail-day-nav"]')!;
}

describe('日付ノートの前後へ飛ぶ (#1640 項 2)', () => {
  it('題名が日付のノートでは、前の日・次の日が出る(間の日が無くても、ある日へ飛ぶ)', async () => {
    const nav = await paint('b');
    expect(nav.hidden).toBe(false);
    const [prev, next] = [...nav.querySelectorAll<HTMLButtonElement>('button')] as [HTMLButtonElement, HTMLButtonElement];
    // 🔴 アイコンだけのボタン(#2177 段 0)── 名前は器の中の字・`aria-label`・`title` の先頭の 3 か所に在る
    expect(prev.textContent).toBe('前の日');
    expect(next.textContent).toBe('次の日');
    expect(prev.getAttribute('aria-label')).toBe('前の日');
    expect(next.getAttribute('aria-label')).toBe('次の日');
    expect(prev.hasAttribute('data-pkc-icon-only')).toBe(true);
    expect(prev.querySelector('[data-pkc-icon]')?.getAttribute('data-pkc-symbol'), '前の日の図案が違う').toBe('chevron-left');
    expect(next.querySelector('[data-pkc-icon]')?.getAttribute('data-pkc-symbol'), '次の日の図案が違う').toBe('chevron-right');
    expect(prev.disabled).toBe(false);
    // 押した先の日が `title` で分かる(名前が先、起きることが後)
    expect(prev.title).toBe('前の日: 2026-10-10 のノートを開きます(ノートがある日だけ飛びます)');
    expect(next.title).toBe('次の日: 2026-10-20 のノートを開きます(ノートがある日だけ飛びます)');
    // 受け手は今までと同じ(向きは押したボタンが運ぶ)
    expect([prev, next].map((b) => [b.getAttribute('data-pkc-action'), b.getAttribute('data-pkc-dir')])).toEqual([
      ['open-adjacent-day', 'prev'],
      ['open-adjacent-day', 'next'],
    ]);
    // いまの日付(スマホの 2 段目で真ん中に出す字)は「前の日」と「次の日」のあいだに在る
    const date = nav.querySelector('[data-pkc-field="day-nav-date"]')!;
    expect(date.textContent).toBe('2026-10-12');
    expect(date.previousElementSibling).toBe(prev);
    expect(date.nextElementSibling).toBe(next);
    expect(nav.getAttribute('role')).toBe('group');
    expect(nav.getAttribute('aria-label')).toBe('2026-10-12 の日付ノートの操作');
  });

  it('🔴 PC の幅では操作のバーの中に入る(同じ 1 段)── 印刷レイアウトの表示のすぐ後ろ', async () => {
    const nav = await paint('b');
    const bar = nav.closest('[data-pkc-field="detail-toolbar"][data-pkc-bar="read"]');
    expect(bar, '日付ノートの操作が操作のバーの外に在る(段が増える)').not.toBeNull();
    expect(nav.parentElement).toBe(bar);
    expect(nav.previousElementSibling?.getAttribute('data-pkc-field')).toBe('print-layout-chip');
    // バーに見えている押し所は 1 列: 編集 / 探す / コピー / 表示 / その他 + 前の日 / 次の日 / 引き継ぎ / タスクセット(印刷レイアウトの表示は隠れている)
    const shown = [...bar!.querySelectorAll<HTMLElement>('button')].filter((b) => b.closest('[hidden]') === null);
    expect(shown.map((b) => b.getAttribute('data-pkc-action'))).toEqual([
      'start-edit',
      'find-in-note',
      'open-copy-menu',
      'open-view-menu',
      'open-note-menu',
      'open-adjacent-day',
      'open-adjacent-day',
      'carry-over-tasks',
      'expand-task-set',
    ]);
  });

  it('いちばん古い日の「前の日」は押せない(次の日は押せる)。理由は title に出る', async () => {
    const nav = await paint('a');
    const [prev, next] = [...nav.querySelectorAll<HTMLButtonElement>('button')] as [HTMLButtonElement, HTMLButtonElement];
    expect(prev.disabled).toBe(true);
    expect(prev.title).toBe('前の日: これより前の日付のノートはありません');
    expect(next.disabled).toBe(false);
    // 引き継ぐ元も無いので、引き継ぎも押せない(同じ理由)
    const carry = nav.querySelector<HTMLButtonElement>('[data-pkc-action="carry-over-tasks"]')!;
    expect(carry.disabled).toBe(true);
    expect(carry.title).toBe('前の日の未完了を引き継ぐ: これより前の日付のノートはありません');
  });

  it('題名が日付でないノートでは何も出ない', async () => {
    const nav = await paint('x');
    expect(nav.hidden).toBe(true);
    expect(nav.querySelector('button')).toBeNull();
  });

  it('押すと、ノートがある隣の日が選ばれる', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const shell = buildShell(root);
    const d = new Dispatcher();
    bindActions(root, d);
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: METAS, relations: [] });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'b' });
    const detail = new DetailRenderer(shell.detail);
    d.dispatch({ type: 'BODY_LOADED', lid: 'b', body: '本文' });
    detail.render(d.getState());
    shell.detail.querySelector<HTMLElement>('[data-pkc-dir="next"]')!.click();
    expect(d.getState().selectedLid).toBe('c');
    detail.render(d.getState());
    shell.detail.querySelector<HTMLElement>('[data-pkc-dir="prev"]')!.click();
    expect(d.getState().selectedLid).toBe('b');
  });

  it('🔴 編集中に押されたら、黙って返さず理由を言い、選択は動かさない(blockedActionNote)', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const d = new Dispatcher();
    bindActions(root, d);
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: METAS, relations: [] });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'b' });
    d.dispatch({ type: 'BODY_LOADED', lid: 'b', body: '本文' });
    d.dispatch({ type: 'START_EDIT' });
    expect(d.getState().phase, '前提: 編集中').toBe('editing');
    const btn = document.createElement('button');
    btn.setAttribute('data-pkc-action', 'open-adjacent-day');
    btn.setAttribute('data-pkc-dir', 'next');
    root.append(btn);
    btn.click();
    expect(d.getState().selectedLid).toBe('b');
    expect(d.getState().error ?? '').toContain('いまは前後の日へ移れません');
    expect(d.getState().error ?? '').toContain('編集中は使えません');
  });
});
