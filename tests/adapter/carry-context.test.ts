/** @vitest-environment happy-dom */
/**
 * 🔴 **引き継いだ項目の滞留バッジと「関連するタスク」**(#2153 段 1)── 閲覧画面の DOM と押し口。
 * 観測点: バッジの字・`data-pkc-carry-level`・`aria-label`、ポップオーバーの中身(字)・`hidden`・`aria-expanded`、
 * Esc / × / 外を押して閉じること、起点のノートが無いときの字。
 * ⚠ 期待値は固定の字で書く(実装と同じ式で作らない)。本文は実際の描画(`renderMarkdown`)で組む。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import {
  CARRY_POPOVER_REGION,
  carryContextController,
  syncCarryBadges,
} from '../../src/adapter/ui/render/carry-context';

function meta(lid: string, title: string, archived = false): EntryMeta {
  return {
    lid,
    title,
    archetype: 'text',
    createdAt: null,
    updatedAt: null,
    entryOrder: 1,
    status: null,
    date: null,
    archived,
    bodyChars: null,
  };
}

const TODAY = [
  '前の日から引き継ぎ: [2026-11-15](entry:d15)',
  '',
  '**案件 A**',
  '- [ ] 見積を送る (起点: [2026-11-08](entry:d08)・3回目)',
  '  - [x] 下書きを作る',
  '  - [ ] 金額を確かめる (起点: [2026-11-13](entry:d13)・1回目)',
  '- [x] 電話した (起点: [2026-11-01](entry:d01)・5回目)',
  '- [ ] 新しい項目',
  '',
].join('\n');
const ORIGIN_08 = '# 案件 A\n- ~~見積を送る~~ → [2026-11-09](entry:d09)\n- [x] 前に済ませた\n# 別\n- [ ] 関係ない\n';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0));
};

function paintBody(host: HTMLElement, body: string, title = '2026-11-15', lid = 'd16'): void {
  host.innerHTML = renderMarkdown(body, { interactiveTasks: true });
  syncCarryBadges(host, body, title, lid, new Date(2026, 10, 20));
}

afterEach(() => {
  document.body.textContent = '';
});

describe('🔴 滞留バッジ', () => {
  it('🔴 起点の添えを持つ未完了に日数の字と段を付け、完了した項目は警告にしない。添えの無い項目には付けない', () => {
    const host = document.createElement('div');
    document.body.append(host);
    paintBody(host, TODAY);
    const badges = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-pkc-carry-badge]'));
    expect(badges.map((b) => [b.textContent, b.getAttribute('data-pkc-carry-level')])).toEqual([
      ['7日滞留 (3回目)', 'stale'],
      ['2日滞留', 'normal'],
      ['済 (5回目)', 'done'],
    ]);
    expect(badges[0]!.getAttribute('aria-label')).toContain('2026-11-08 から 7 日滞留(引き継ぎ 3 回目)');
    expect(badges[0]!.title).toBe(badges[0]!.getAttribute('aria-label'));
    // 押し口は原文の行(本文の 3 行目 = 0 始まりで 3)を指す
    expect(badges[0]!.getAttribute('data-pkc-task-line')).toBe('3');
    // 項目の 1 行目(入れ子のリストの前)に置く
    const li = badges[0]!.closest('li')!;
    expect(badges[0]!.nextElementSibling?.tagName).toBe('UL');
    expect(li.textContent).toContain('見積を送る');
    // 添えの無い「新しい項目」にはバッジが無い
    const plainLi = Array.from(host.querySelectorAll('li')).find((l) => l.textContent?.includes('新しい項目'))!;
    expect(plainLi.querySelector('[data-pkc-carry-badge]')).toBeNull();
  });

  it('⚠ 3〜6 日は注意(warn)。基準は開いているノートの題名の日付', () => {
    const host = document.createElement('div');
    paintBody(host, '- [ ] a (起点: [2026-11-10](entry:x)・2回目)\n', '2026-11-14');
    const b = host.querySelector('[data-pkc-carry-badge]')!;
    expect(b.textContent).toBe('4日滞留 (2回目)');
    expect(b.getAttribute('data-pkc-carry-level')).toBe('warn');
  });

  it('⚠ 冪等: 同じ本文で当て直してもバッジは 1 つで、同じ節点のまま。チェックを付けると警告が外れる', () => {
    const host = document.createElement('div');
    const body = '- [ ] a (起点: [2026-11-01](entry:x)・2回目)\n';
    paintBody(host, body);
    const first = host.querySelector('[data-pkc-carry-badge]');
    syncCarryBadges(host, body, '2026-11-15', 'd16', new Date());
    expect(host.querySelectorAll('[data-pkc-carry-badge]')).toHaveLength(1);
    expect(host.querySelector('[data-pkc-carry-badge]')).toBe(first);
    paintBody(host, body.replace('[ ]', '[x]'));
    expect(host.querySelector('[data-pkc-carry-badge]')!.getAttribute('data-pkc-carry-level')).toBe('done');
    // 添えが消えればバッジも消える
    syncCarryBadges(host, '- [ ] a\n', '2026-11-15', 'd16', new Date());
    expect(host.querySelector('[data-pkc-carry-badge]')).toBeNull();
  });
});

function setup(metas: EntryMeta[], bodies: Record<string, string>) {
  const root = document.createElement('div');
  document.body.append(root);
  buildShell(root);
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas, relations: [] });
  bindActions(root, d, {
    readNoteBody: (lid: string) => Promise.resolve(bodies[lid] ?? null),
  } as never);
  const host = document.createElement('div');
  root.append(host);
  paintBody(host, TODAY);
  const pop = (): HTMLElement | null => root.querySelector<HTMLElement>(`[data-pkc-region="${CARRY_POPOVER_REGION}"]`);
  return { root, d, host, pop };
}

describe('🔴 関連するタスクのポップオーバー', () => {
  it('🔴 バッジを押すと、このノートの同じ見出しの項目と起点のノートの項目を進捗つきで出す。もう一度押すと閉じる', async () => {
    const { root, d, host, pop } = setup([meta('d16', '2026-11-15'), meta('d08', '2026-11-08')], { d16: TODAY, d08: ORIGIN_08 });
    let badge = host.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!;
    badge.click();
    await settle();
    const p = pop()!;
    expect(p.hidden).toBe(false);
    expect(badge.getAttribute('aria-expanded')).toBe('true');
    const q = (f: string) => p.querySelector(`[data-pkc-field="${f}"]`)?.textContent;
    expect(q('carry-context-task')).toBe('見積を送る');
    expect(q('carry-context-age')).toBe('2026-11-08 から 7 日滞留(引き継ぎ 3 回目)');
    const here = p.querySelector('[data-pkc-field="carry-context-here"]')!;
    expect(here.querySelector('[data-pkc-field="carry-context-where"]')!.textContent).toBe('見出し: 案件 A');
    expect(here.querySelector('[data-pkc-field="carry-context-progress"]')!.textContent).toBe('完了 2 / 合計 5');
    const hereItems = Array.from(here.querySelectorAll('[data-pkc-field="carry-context-item"]')).map((li) => [
      li.querySelector('[data-pkc-field="carry-context-text"]')!.textContent,
      li.getAttribute('data-pkc-carry-state'),
      li.hasAttribute('data-pkc-carry-self'),
    ]);
    expect(hereItems).toEqual([
      ['見積を送る', 'open', true],
      ['下書きを作る', 'done', false],
      ['金額を確かめる', 'open', false],
      ['電話した', 'done', false],
      ['新しい項目', 'open', false],
    ]);
    const origin = p.querySelector('[data-pkc-field="carry-context-origin"]')!;
    expect(origin.querySelector('h3')!.textContent).toBe('起点のノート(2026-11-08)');
    expect(origin.querySelector('[data-pkc-field="carry-context-progress"]')!.textContent).toBe('完了 1 / 合計 2・引き継ぎ済み 1');
    expect(Array.from(origin.querySelectorAll('[data-pkc-field="carry-context-text"]')).map((e) => e.textContent)).toEqual([
      '見積を送る',
      '前に済ませた',
    ]);
    const openOrigin = origin.querySelector<HTMLButtonElement>('[data-pkc-field="carry-context-open-origin"]')!;
    expect(openOrigin.getAttribute('data-pkc-action')).toBe('select-entry');
    expect(openOrigin.getAttribute('data-pkc-entry')).toBe('d08');
    // 「起点ノートを開く」で起点が選ばれ、ポップオーバーは役目を終える
    openOrigin.click();
    await settle();
    expect(pop()!.hidden).toBe(true);
    expect(d.getState().selectedLid).toBe('d08');
    paintBody(host, TODAY);
    // もう一度押すと閉じる
    badge = host.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!;
    badge.click();
    await settle();
    expect(pop()!.hidden).toBe(false);
    badge.click();
    await settle();
    expect(pop()!.hidden).toBe(true);
    expect(badge.getAttribute('aria-expanded')).toBe('false');
    carryContextController(root).dispose();
  });

  it('🔴 起点のノートが無い(ゴミ箱の中も)ときは落ちずに「起点ノートが見つかりません」と出し、Esc で閉じて焦点をバッジへ戻す', async () => {
    const { root, host, pop } = setup([meta('d16', '2026-11-15'), meta('d08', '2026-11-08', true)], { d16: TODAY, d08: ORIGIN_08 });
    const badge = host.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!;
    badge.click();
    await settle();
    const p = pop()!;
    expect(p.querySelector('[data-pkc-field="carry-context-origin-missing"]')!.textContent).toBe(
      '起点ノートが見つかりません(削除された可能性があります)',
    );
    expect(p.querySelector('[data-pkc-field="carry-context-open-origin"]')).toBeNull();
    // ⚠ Esc は背後(本文・ノートの選択解除など)へ伝えない
    let behind = 0;
    const spy = (): void => {
      behind += 1;
    };
    document.body.addEventListener('keydown', spy);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.body.dispatchEvent(esc);
    document.body.removeEventListener('keydown', spy);
    expect(p.hidden).toBe(true);
    expect(esc.defaultPrevented).toBe(true);
    expect(behind, 'Esc が背後へ伝わった').toBe(0);
    expect(document.activeElement).toBe(badge);
    carryContextController(root).dispose();
  });

  it('⚠ × で閉じる・外を押すと閉じる・他のポップオーバーが開くと閉じる', async () => {
    const { root, host, pop } = setup([meta('d16', '2026-11-15'), meta('d08', '2026-11-08')], { d16: TODAY, d08: ORIGIN_08 });
    const badge = host.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!;
    badge.click();
    await settle();
    pop()!.querySelector<HTMLButtonElement>('[data-pkc-action="close-carry-context"]')!.click();
    expect(pop()!.hidden).toBe(true);
    badge.click();
    await settle();
    expect(pop()!.hidden).toBe(false);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(pop()!.hidden).toBe(true);
    badge.click();
    await settle();
    expect(pop()!.hidden).toBe(false);
    root.dispatchEvent(new CustomEvent('pkc-popover-open', { detail: 'sync' }));
    expect(pop()!.hidden).toBe(true);
    carryContextController(root).dispose();
  });

  it('⚠ 読み込みの途中で閉じた(別の物を開いた)なら、後から届いた読み込みで開かない(世代)', async () => {
    const { root, host, pop } = setup([meta('d16', '2026-11-15'), meta('d08', '2026-11-08')], { d16: TODAY, d08: ORIGIN_08 });
    host.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!.click();
    // 読み込み(本文 2 冊)が届く前に閉じる
    carryContextController(root).close(false);
    await settle();
    expect(pop()?.hidden ?? true).toBe(true);
    carryContextController(root).dispose();
  });

  it('⚠ 字は textContent で置く(本文の字を HTML として読まない)', async () => {
    const body = '- [ ] <img src=x onerror=alert(1)> (起点: [2026-11-14](entry:d14)・1回目)\n';
    const { root, pop } = setup([meta('d16', '2026-11-15')], { d16: body });
    const host = document.createElement('div');
    root.append(host);
    paintBody(host, body);
    host.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!.click();
    await settle();
    const p = pop()!;
    expect(p.querySelector('img')).toBeNull();
    expect(p.querySelector('[data-pkc-field="carry-context-task"]')!.textContent).toBe('<img src=x onerror=alert(1)>');
    carryContextController(root).dispose();
  });
});
