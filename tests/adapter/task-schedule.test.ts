/** @vitest-environment happy-dom */
/**
 * 🔴 **タスク行の日時を決める**(#2153 段 2)── 日時の窓(時刻の近道・所要時間・初期値)と、
 * 「関連するタスク」/ 閲覧画面のタスク行のボタンから本文の書き換えまで。
 * 観測点: 窓の欄の値と返り値、撃たれた本文の書き換え(`REQUEST_BODY_REWRITE`)を `applyBodyRewrite` に通した本文、
 * その本文を予定表・時刻の通知が読む `readLineDate` と、引き継ぎが読む `parseCarryOverOrigin`。
 * ⚠ 期待値は固定の字で書く。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import { applyBodyRewrite } from '../../src/features/markdown/body-rewrite';
import { readLineDate } from '../../src/features/schedule/line-date';
import { parseCarryOverOrigin } from '../../src/features/schedule/carry-over';
import { DATE_SHORTCUTS } from '../../src/features/schedule/date-shortcuts';
import {
  CARRY_POPOVER_REGION,
  carryContextController,
  syncCarryBadges,
  syncTaskScheduleButtons,
} from '../../src/adapter/ui/render/carry-context';
import { pickDateInApp, resetAppDialogForTest } from '../../src/adapter/ui/render/app-dialog';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0));
};
const field = <T extends HTMLElement = HTMLInputElement>(name: string): T =>
  document.querySelector<T>(`[data-pkc-field="${name}"]`)!;
const fields = (name: string): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(`[data-pkc-field="${name}"]`));
const okBtn = (): HTMLButtonElement => field<HTMLButtonElement>('dialog-ok');
const cancelBtn = (): HTMLButtonElement => field<HTMLButtonElement>('dialog-cancel');
const shortcut = (name: string, id: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`[data-pkc-field="${name}"][data-pkc-shortcut="${id}"]`)!;

afterEach(() => {
  resetAppDialogForTest();
  document.body.textContent = '';
});

function host(): HTMLElement {
  const h = document.createElement('div');
  document.body.append(h);
  return h;
}

describe('🔴 日時の窓(pickDateInApp の拡張)', () => {
  const NOW = new Date(2026, 11, 4, 10, 2); // 2026-12-04(金)10:02
  const open = (opts: Parameters<typeof pickDateInApp>[4] = {}) =>
    pickDateInApp(host(), NOW, [{ id: 'today', label: '今日' }], () => '2026-12-04', opts);

  it('時刻の近道を押すと時刻欄が埋まり、窓は閉じない。選んだ印が付く', async () => {
    const p = open();
    await Promise.resolve();
    expect(fields('pick-time-shortcut').map((b) => b.textContent)).toEqual(['朝 09:00', '昼 13:00', '夕方 17:00', '+1時間', '時刻なし']);
    shortcut('pick-time-shortcut', 'evening').click();
    expect(field('pick-time').value).toBe('17:00');
    expect(shortcut('pick-time-shortcut', 'evening').hasAttribute('data-pkc-selected')).toBe(true);
    expect(document.querySelector('dialog')!.open).toBe(true);
    shortcut('pick-time-shortcut', 'noon').click();
    expect(shortcut('pick-time-shortcut', 'evening').hasAttribute('data-pkc-selected')).toBe(false);
    okBtn().click();
    // ⚠ 終了時刻の欄を出していない口は、従来どおり date / time だけ
    expect(await p).toEqual({ date: '2026-12-04', time: '13:00' });
  });

  it('時刻なし で時刻を空にする', async () => {
    const p = open({ initialTime: '14:00' });
    await Promise.resolve();
    expect(field('pick-time').value).toBe('14:00');
    shortcut('pick-time-shortcut', 'clear').click();
    expect(field('pick-time').value).toBe('');
    okBtn().click();
    expect(await p).toEqual({ date: '2026-12-04', time: null });
  });

  it('🔴 +1時間 は 5 分単位で切り上げ、日をまたげば日付欄も翌日へ', async () => {
    const p = pickDateInApp(host(), new Date(2026, 11, 31, 23, 30), DATE_SHORTCUTS, () => '2026-12-31', { initialDate: '2027-01-10' });
    await Promise.resolve();
    shortcut('pick-time-shortcut', 'plus-1h').click();
    expect(field('pick-time').value).toBe('00:30');
    expect(field('pick-date').value).toBe('2027-01-01');
    okBtn().click();
    expect(await p).toEqual({ date: '2027-01-01', time: '00:30' });
  });

  it('+1時間 は日をまたがなくても日付欄を今日に合わせる', async () => {
    const p = open({ initialDate: '2026-12-10' });
    await Promise.resolve();
    shortcut('pick-time-shortcut', 'plus-1h').click();
    expect([field('pick-date').value, field('pick-time').value]).toEqual(['2026-12-04', '11:05']);
    cancelBtn().click();
    expect(await p).toBeNull();
  });

  it('🔴 所要時間の近道: 開始が空の間は押せず、開始を決めると終了時刻が埋まる。開始を変えると引き直す', async () => {
    const p = open({ withEndTime: true, title: '日時を決める', okLabel: '設定する' });
    await Promise.resolve();
    expect(field('dialog-title').textContent).toBe('日時を決める');
    expect(okBtn().textContent).toBe('設定する');
    expect(fields('pick-duration').map((b) => [b.textContent, b.disabled])).toEqual([
      ['+30分', true],
      ['+1時間', true],
      ['+2時間', true],
      ['終了なし', true],
    ]);
    expect(field('pick-end-time').disabled).toBe(true);
    shortcut('pick-time-shortcut', 'morning').click();
    expect(fields('pick-duration').every((b) => !b.disabled)).toBe(true);
    shortcut('pick-duration', 'plus-30m').click();
    expect(field('pick-end-time').value).toBe('09:30');
    shortcut('pick-time-shortcut', 'evening').click();
    expect(field('pick-end-time').value).toBe('17:30');
    shortcut('pick-duration', 'plus-2h').click();
    expect(field('pick-end-time').value).toBe('19:00');
    okBtn().click();
    expect(await p).toEqual({ date: '2026-12-04', time: '17:00', endTime: '19:00' });
  });

  it('⚠ 所要時間が 23:59 を超えるなら 23:59 で打ち止め。終了なし で外す', async () => {
    const p = open({ withEndTime: true, initialTime: '23:00' });
    await Promise.resolve();
    shortcut('pick-duration', 'plus-2h').click();
    expect(field('pick-end-time').value).toBe('23:59');
    shortcut('pick-duration', 'none').click();
    expect(field('pick-end-time').value).toBe('');
    okBtn().click();
    expect(await p).toEqual({ date: '2026-12-04', time: '23:00', endTime: null });
  });

  it('🔴 初期値(日付・時刻・終了時刻)で開き、そのまま確定すると同じ値が返る。時刻を消すと終了も消える', async () => {
    const p = open({ withEndTime: true, initialDate: '2026-12-08', initialTime: '14:00', initialEndTime: '15:30' });
    await Promise.resolve();
    expect([field('pick-date').value, field('pick-time').value, field('pick-end-time').value]).toEqual(['2026-12-08', '14:00', '15:30']);
    okBtn().click();
    expect(await p).toEqual({ date: '2026-12-08', time: '14:00', endTime: '15:30' });
    const q = open({ withEndTime: true, initialDate: '2026-12-08', initialTime: '14:00', initialEndTime: '15:30' });
    await Promise.resolve();
    shortcut('pick-time-shortcut', 'clear').click();
    expect(field('pick-end-time').value).toBe('');
    okBtn().click();
    expect(await q).toEqual({ date: '2026-12-08', time: null, endTime: null });
  });

  it('やめたら null', async () => {
    const p = open({ withEndTime: true, initialTime: '09:00' });
    await Promise.resolve();
    shortcut('pick-duration', 'plus-1h').click();
    cancelBtn().click();
    expect(await p).toBeNull();
  });
});

function meta(lid: string, title: string): EntryMeta {
  return { lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: 1, status: null, date: null, archived: false, bodyChars: null };
}

const BODY = ['**案件 A**', '- [ ] 見積を送る (起点: [2026-11-08](entry:d08)・3回目)', '- [ ] 会議 @2026-11-20 10:00', '- [x] 済んだ', ''].join('\n');

function setup(body: string) {
  const root = document.createElement('div');
  document.body.append(root);
  buildShell(root);
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('d16', '2026-11-15'), meta('d08', '2026-11-08')], relations: [] });
  d.dispatch({ type: 'SELECT_ENTRY', lid: 'd16' });
  d.dispatch({ type: 'BODY_LOADED', lid: 'd16', body });
  const written: string[] = [];
  d.onEvent((e) => {
    if (e.type !== 'REQUEST_BODY_REWRITE') return;
    const next = applyBodyRewrite(body, e.rewrite);
    if (next !== null) written.push(next);
  });
  bindActions(root, d, { readNoteBody: (lid: string) => Promise.resolve(lid === 'd16' ? body : '- [ ] 見積を送る\n') } as never);
  const view = document.createElement('div');
  root.append(view);
  view.innerHTML = renderMarkdown(body, { interactiveTasks: true });
  syncCarryBadges(view, body, '2026-11-15', 'd16', new Date(2026, 10, 15));
  syncTaskScheduleButtons(view, body, 'd16');
  return { root, d, view, written };
}

describe('🔴 関連するタスクの「日時を決める」', () => {
  it('🔴 ポップオーバー → 日時を決める → 時刻の近道 + 所要時間 → 起点の添えの手前に `@日付 時刻..終了` が入り、予定表・引き継ぎの読みと両立する', async () => {
    const { root, d, view, written } = setup(BODY);
    expect(d.getState().openBody?.lid).toBe('d16');
    view.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!.click();
    await settle();
    const pop = root.querySelector<HTMLElement>(`[data-pkc-region="${CARRY_POPOVER_REGION}"]`)!;
    expect(pop.querySelector('[data-pkc-field="carry-context-schedule-text"]')!.textContent).toBe('日時: なし');
    const set = pop.querySelector<HTMLButtonElement>('[data-pkc-field="carry-context-set-schedule"]')!;
    expect(set.textContent).toBe('日時を決める');
    set.click();
    await settle();
    // 窓が開き、ポップオーバーは閉じる
    expect(pop.hidden).toBe(true);
    expect(field('dialog-title').textContent).toBe('日時を決める');
    field('pick-date').value = '2026-11-16';
    shortcut('pick-time-shortcut', 'noon').click();
    shortcut('pick-duration', 'plus-1h').click();
    okBtn().click();
    await settle();
    expect(written).toHaveLength(1);
    const line = written[0]!.split('\n')[1]!;
    expect(line).toBe('- [ ] 見積を送る @2026-11-16 13:00..14:00 (起点: [2026-11-08](entry:d08)・3回目)');
    const ld = readLineDate(line)!;
    expect([ld.date, ld.time, ld.timeEnd]).toEqual(['2026-11-16', '13:00', '14:00']);
    expect(parseCarryOverOrigin(line)).toEqual({ originDate: '2026-11-08', originLid: 'd08', count: 3 });
    // 書き換えた本文でも滞留バッジは出る
    const v2 = document.createElement('div');
    v2.innerHTML = renderMarkdown(written[0]!, { interactiveTasks: true });
    syncCarryBadges(v2, written[0]!, '2026-11-15', 'd16', new Date());
    expect(v2.querySelector('[data-pkc-carry-badge]')!.textContent).toBe('7日滞留 (3回目)');
    carryContextController(root).dispose();
  });

  it('やめたら 1 バイトも書かない', async () => {
    const { root, view, written } = setup(BODY);
    view.querySelector<HTMLButtonElement>('[data-pkc-carry-badge]')!.click();
    await settle();
    root.querySelector<HTMLButtonElement>('[data-pkc-field="carry-context-set-schedule"]')!.click();
    await settle();
    cancelBtn().click();
    await settle();
    expect(written).toEqual([]);
    carryContextController(root).dispose();
  });
});

describe('🔴 閲覧画面のタスク行の「日時」ボタン', () => {
  it('未完了の行にだけ付き、日時の有無で名前が変わる。冪等', () => {
    const { view } = setup(BODY);
    const btns = Array.from(view.querySelectorAll<HTMLButtonElement>('[data-pkc-task-schedule]'));
    expect(btns.map((b) => [b.getAttribute('data-pkc-task-line'), b.getAttribute('aria-label')])).toEqual([
      ['1', '日時を決める'],
      ['2', '日時を変更'],
    ]);
    // 絵だけで字は持たない(読み上げは aria-label)
    expect(btns[0]!.textContent).toBe('');
    expect(btns[0]!.querySelector('[data-pkc-icon]')!.getAttribute('aria-hidden')).toBe('true');
    const first = btns[0];
    syncTaskScheduleButtons(view, BODY, 'd16');
    expect(view.querySelectorAll('[data-pkc-task-schedule]')).toHaveLength(2);
    expect(view.querySelector('[data-pkc-task-schedule]')).toBe(first);
  });

  it('🔴 日時のある行は現在値で開き、変えて確定すると差し替える。日付を空にすると外す', async () => {
    const { view, written } = setup(BODY);
    view.querySelector<HTMLButtonElement>('[data-pkc-task-schedule][data-pkc-task-line="2"]')!.click();
    await settle();
    expect(field('dialog-title').textContent).toBe('日時を変更');
    expect([field('pick-date').value, field('pick-time').value]).toEqual(['2026-11-20', '10:00']);
    shortcut('pick-duration', 'plus-30m').click();
    okBtn().click();
    await settle();
    expect(written.at(-1)!.split('\n')[2]).toBe('- [ ] 会議 @2026-11-20 10:00..10:30');
    view.querySelector<HTMLButtonElement>('[data-pkc-task-schedule][data-pkc-task-line="2"]')!.click();
    await settle();
    field('pick-date').value = '';
    okBtn().click();
    await settle();
    expect(written.at(-1)!.split('\n')[2]).toBe('- [ ] 会議');
  });

  it('⚠ 編集中のノートには書かず、理由を言う', async () => {
    const { d, view, written } = setup(BODY);
    d.dispatch({ type: 'START_EDIT' });
    expect(d.getState().phase).toBe('editing');
    view.querySelector<HTMLButtonElement>('[data-pkc-task-schedule]')!.click();
    await settle();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(d.getState().error ?? '').toContain('日時を決めてください');
    expect(written).toEqual([]);
  });
});
