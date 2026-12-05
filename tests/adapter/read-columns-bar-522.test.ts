/** @vitest-environment happy-dom */
/**
 * 🔴 **段組みの切替を、読む面の帯(センターペイン)にも置く**(#522 の残り → #2177 段 0 で「表示」のメニューへ)。
 * 観測点: ① バーに「表示」のメニューが実際に出る ② 段を名指しで選ぶと、`Alt+C` と同じ言い方(`pickReadColumns`)で段数が出て、
 *   文書の属性まで変わる ③ 開き直すと選択の印が移っている ④ 編集中はバーが入れ替わり、出ない。
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { bindActions } from '../../src/adapter/ui/actions/binder';

const meta = (lid: string): EntryMeta => ({
  lid,
  title: 't',
  archetype: 'text',
  createdAt: null,
  updatedAt: null,
  entryOrder: 1,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});

describe('読む面の帯の「段組みを切り替える」(#522)', () => {
  it('🔴 「表示」のメニューから段を選べて、段数の知らせが出る(Alt+C と同じ言い方)', () => {
    document.body.textContent = '';
    const root = document.createElement('div');
    document.body.append(root);
    const shell = buildShell(root);
    const d = new Dispatcher();
    const said: string[] = [];
    bindActions(root, d, { showStatus: (m: string) => said.push(m) });
    const detail = new DetailRenderer(shell.detail);
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('n1')], relations: [] });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '本文' });
    detail.render(d.getState());
    // 🔴 #2177 段 0: 常設の「段組みを切り替える」は「表示」のメニューへ入った(1〜4 段を名指しで選ぶ)
    const bar = shell.detail.querySelector<HTMLElement>('[data-pkc-field="detail-toolbar"][data-pkc-bar="read"]')!;
    expect(bar.querySelector('[data-pkc-action="cycle-read-columns"]'), '常設の切替がバーに残っている').toBeNull();
    const btn = bar.querySelector<HTMLButtonElement>(':scope > [data-pkc-action="open-view-menu"]');
    expect(btn, 'バーに「表示」のメニューが出ていない').not.toBeNull();
    expect(btn!.textContent).toBe('表示');
    expect(btn!.getAttribute('aria-label')).toBe('表示を切り替える');
    expect(btn!.title.startsWith('表示: ')).toBe(true);
    expect(btn!.getAttribute('aria-haspopup')).toBe('menu');
    btn!.click();
    const rows = (): HTMLButtonElement[] => [
      ...root.querySelectorAll<HTMLButtonElement>('[data-pkc-region="context-menu"] button[data-pkc-action]'),
    ];
    expect(rows().map((b) => b.textContent)).toEqual([
      '段組み: 1 段(既定)',
      '段組み: 2 段',
      '段組み: 3 段',
      '段組み: 4 段',
      '通常の表示',
      '印刷レイアウト表示',
    ]);
    // いまの選択に印が付く(段組みは 1 段、表示は通常)
    expect(rows().map((b) => [b.getAttribute('role'), b.getAttribute('aria-checked')])).toEqual([
      ['menuitemradio', 'true'],
      ['menuitemradio', 'false'],
      ['menuitemradio', 'false'],
      ['menuitemradio', 'false'],
      ['menuitemradio', 'true'],
      ['menuitemradio', 'false'],
    ]);
    rows()[2]!.click();
    expect(said.join('\n'), '選んでも段数が出ない').toMatch(/本文の段組み: 3 段/);
    expect(document.documentElement.getAttribute('data-pkc-read-columns'), '選んだ段数が効いていない').toBe('3');
    // 開き直すと、印が選んだ段へ移っている(状態の反映)
    btn!.click();
    expect(rows().map((b) => b.getAttribute('aria-checked')).slice(0, 4)).toEqual(['false', 'false', 'true', 'false']);
    rows()[0]!.click();
    expect(said.at(-1)).toBe('本文の段組み: 1 段');
  });

  it('編集に入ると帯は入れ替わり、段組みの切替は出ない', () => {
    document.body.textContent = '';
    const root = document.createElement('div');
    document.body.append(root);
    const shell = buildShell(root);
    const d = new Dispatcher();
    const detail = new DetailRenderer(shell.detail);
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('n1')], relations: [] });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '本文' });
    d.dispatch({ type: 'START_EDIT' });
    detail.render(d.getState());
    expect(d.getState().phase, '前提: 編集中').toBe('editing');
    // ⚠ 対照: 編集に入る前は出ていた(上の test)。編集の面の帯は同じ field だが、閲覧の印(`data-pkc-bar="read"`)を持たない
    expect(shell.detail.querySelector('[data-pkc-field="detail-toolbar"][data-pkc-bar="read"]')).toBeNull();
    expect(shell.detail.querySelector('[data-pkc-action="open-view-menu"]')).toBeNull();
  });
});
