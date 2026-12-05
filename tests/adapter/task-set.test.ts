/** @vitest-environment happy-dom */
/**
 * 🔴 **タスクセットを展開**(#2153 段 3)── 選ぶダイアログ・開始時刻・本文の末尾への追記・新しいタスクセットを作る道・
 * 閲覧画面の進捗・断る門。
 * 観測点: 撃たれた追記(`REQUEST_APPEND` の `text`)を画面の追記と同じ `appendBlock` に通した本文、作られたノート
 * (`CREATE_ENTRY`)、閲覧画面の進捗の字。⚠ 期待値は固定の字で書く。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import { appendBlock } from '../../src/features/markdown/text-ops';
import { pickTaskSetInApp, resetAppDialogForTest } from '../../src/adapter/ui/render/app-dialog';
import { syncTaskSetProgress } from '../../src/adapter/ui/render/task-set-progress';
import { paintDayNav } from '../../src/adapter/ui/render/day-nav';
import { sampleTaskSets, taskSetFromNote } from '../../src/features/schedule/task-set';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
};
const field = <T extends HTMLElement = HTMLInputElement>(name: string): T =>
  document.querySelector<T>(`[data-pkc-field="${name}"]`)!;
const rows = (): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('[data-pkc-field="pick-task-set"]'));
const cancelBtn = (): HTMLButtonElement => field<HTMLButtonElement>('dialog-cancel');

afterEach(() => {
  resetAppDialogForTest();
  document.body.textContent = '';
});

function meta(lid: string, title: string, archetype = 'text', archived = false): EntryMeta {
  return { lid, title, archetype, createdAt: null, updatedAt: null, entryOrder: 1, status: null, date: null, archived, bodyChars: null };
}

const SET_BODY = ['#taskset', '', '- [ ] 予定を見る @+0m..+15m', '- [x] 朝会 @09:30', '  - [ ] 議事録'].join('\n');

function setup(opts: { body?: string; services?: Record<string, unknown> } = {}) {
  const body = opts.body ?? '# 2026-12-04\n\n- [ ] 既存';
  const root = document.createElement('div');
  document.body.append(root);
  buildShell(root);
  const d = new Dispatcher();
  d.dispatch({
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta('day', '2026-12-04'), meta('set1', '朝の準備'), meta('set-old', '古いセット', 'text', true), meta('plain', 'ただのメモ')],
    relations: [],
  });
  d.dispatch({ type: 'SELECT_ENTRY', lid: 'day' });
  d.dispatch({ type: 'BODY_LOADED', lid: 'day', body });
  const appended: string[] = [];
  const created: Array<{ title?: string; body?: string }> = [];
  d.onEvent((e) => {
    if (e.type === 'REQUEST_APPEND') appended.push(appendBlock(body, e.heading, e.text));
  });
  const orig = d.dispatch.bind(d);
  d.dispatch = ((a: { type: string; title?: string; body?: string }) => {
    if (a.type === 'CREATE_ENTRY') created.push({ ...(a.title === undefined ? {} : { title: a.title }), ...(a.body === undefined ? {} : { body: a.body }) });
    return orig(a as never);
  }) as typeof d.dispatch;
  const bodies: Record<string, string> = { set1: SET_BODY, 'set-old': SET_BODY, plain: 'taskset という字だけ', day: body };
  bindActions(root, d, {
    searchDetail: () =>
      Promise.resolve({ rows: ['set1', 'set-old', 'plain', 'day'].map((lid) => ({ lid, title: lid, snippet: '', rank: 0 })), truncated: false }),
    readBodies: (lids: readonly string[]) => Promise.resolve(new Map(lids.map((l) => [l, bodies[l] ?? ''] as const))),
    ...opts.services,
  } as never);
  return { root, d, appended, created };
}

const clickExpand = (root: HTMLElement): void => {
  const b = document.createElement('button');
  b.setAttribute('data-pkc-action', 'expand-task-set');
  root.append(b);
  b.click();
};

describe('🔴 タスクセットを選ぶダイアログ', () => {
  it('開始時刻は「いま」を 5 分単位で切り上げた値で開き、時刻なし・いま で変えられる。行を押すとその場で答える', async () => {
    const own = [taskSetFromNote('set1', '朝の準備', SET_BODY)!];
    const host = document.createElement('div');
    document.body.append(host);
    const p = pickTaskSetInApp(host, own, sampleTaskSets(), new Date(2026, 11, 4, 8, 51));
    await Promise.resolve();
    expect(field('dialog-title').textContent).toBe('タスクセットを展開');
    expect(field('task-set-start').value).toBe('08:55');
    expect(rows().map((b) => b.textContent)).toEqual(['朝の準備3 項目', '朝の立ち上げ3 項目', '会議の準備4 項目', '公開前チェック4 項目']);
    expect(Array.from(document.querySelectorAll('[data-pkc-field="pick-row-group"]')).map((e) => e.textContent)).toEqual([
      '自分のタスクセット',
      'サンプル(3 件)',
    ]);
    field<HTMLButtonElement>('task-set-start-clear').click();
    expect(field('task-set-start').value).toBe('');
    field<HTMLButtonElement>('task-set-start-now').click();
    expect(field('task-set-start').value).toMatch(/^\d{2}:\d[05]$/);
    field('task-set-start').value = '13:00';
    rows()[0]!.click();
    expect(await p).toEqual({ kind: 'expand', def: own[0], startTime: '13:00' });
  });

  it('自分のタスクセットが 0 件なら作り方を言い、サンプルは並ぶ。やめたら null', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const p = pickTaskSetInApp(host, [], sampleTaskSets(), new Date(2026, 11, 4, 9, 0));
    await Promise.resolve();
    expect(field('task-set-empty').textContent).toContain('#taskset');
    expect(rows()).toHaveLength(3);
    cancelBtn().click();
    expect(await p).toBeNull();
  });
});

describe('🔴 展開して本文の末尾へ追記する', () => {
  it('🔴 自分の #taskset ノートを選ぶと、日付ノートの日付と開始時刻で埋めた塊を末尾へ足す(アーカイブ・タグの無いノート・自分自身は並ばない)', async () => {
    const { root, appended } = setup();
    clickExpand(root);
    await settle();
    expect(rows().map((b) => b.firstChild!.textContent)).toEqual(['朝の準備', '朝の立ち上げ', '会議の準備', '公開前チェック']);
    field('task-set-start').value = '08:50';
    rows()[0]!.click();
    await settle();
    expect(appended).toEqual([
      [
        '# 2026-12-04',
        '',
        '- [ ] 既存',
        '',
        '**タスクセット: 朝の準備**',
        '- [ ] 予定を見る @2026-12-04 08:50..09:05',
        '- [ ] 朝会 @2026-12-04 09:30',
        '  - [ ] 議事録',
        '',
      ].join('\n'),
    ]);
  });

  it('開始時刻なしなら相対の時刻を外す(サンプル)', async () => {
    const { root, appended } = setup({ body: '' });
    clickExpand(root);
    await settle();
    field<HTMLButtonElement>('task-set-start-clear').click();
    rows()[1]!.click();
    await settle();
    expect(appended).toEqual(['**タスクセット: 朝の立ち上げ**\n- [ ] メールとメッセージを確認する\n- [ ] 今日の予定を見直す\n- [ ] 優先する 3 件を決める\n']);
  });

  it('🔴 やめたら 0 バイト(追記を撃たない)', async () => {
    const { root, d, appended } = setup();
    clickExpand(root);
    await settle();
    cancelBtn().click();
    await settle();
    expect(appended).toEqual([]);
    expect(d.getState().writeLock).toBeNull();
  });

  it('🔴 「新しいタスクセットを作る」で #taskset と書き方の例が入ったノートを作る(追記はしない)', async () => {
    const { root, d, appended, created } = setup();
    clickExpand(root);
    await settle();
    field<HTMLButtonElement>('task-set-create').click();
    await settle();
    expect(appended).toEqual([]);
    expect(created).toHaveLength(1);
    expect(created[0]!.title).toBe('新しいタスクセット');
    expect(created[0]!.body!.startsWith('#taskset\n')).toBe(true);
    expect(d.getState().phase).toBe('editing');
  });

  it('⚠ 編集中は開かずに理由を言う', async () => {
    const { root, d, appended } = setup();
    d.dispatch({ type: 'START_EDIT' });
    clickExpand(root);
    await settle();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(d.getState().error ?? '').toContain('タスクセット');
    expect(appended).toEqual([]);
  });

  it('⚠ 別のタブで編集中のノートには書かず、理由を言う', async () => {
    const { root, d, appended } = setup({ services: { acquireEditLock: () => Promise.resolve('denied'), releaseEditLock: () => undefined } });
    clickExpand(root);
    await settle();
    rows()[1]!.click();
    await settle();
    expect(appended).toEqual([]);
    expect(d.getState().error ?? '').not.toBe('');
  });

  it('⚠ 選んでいる間に編集へ入ったら書かない', async () => {
    const { root, d, appended } = setup();
    clickExpand(root);
    await settle();
    d.dispatch({ type: 'START_EDIT' });
    rows()[1]!.click();
    await settle();
    expect(appended).toEqual([]);
    expect(d.getState().error ?? '').toContain('タスクセット');
  });

  it('検索の口が無い版でもサンプルで展開できる', async () => {
    const { root, appended } = setup({ services: { searchDetail: undefined } });
    clickExpand(root);
    await settle();
    expect(rows()).toHaveLength(3);
    rows()[2]!.click();
    await settle();
    expect(appended[0]).toContain('**タスクセット: 公開前チェック**');
  });
});

describe('🔴 日付ノートの上の「タスクセット」', () => {
  it('日付ノートでは引き継ぐボタンの隣に出て、日付でないノートでは並びごと隠れる', () => {
    const host = document.createElement('div');
    const metas = new Map([meta('day', '2026-12-04'), meta('prev', '2026-12-03'), meta('plain', 'メモ')].map((m) => [m.lid, m] as const));
    paintDayNav(host, metas, 'day');
    const actions = Array.from(host.querySelectorAll('button')).map((b) => b.getAttribute('data-pkc-action'));
    expect(actions.slice(-2)).toEqual(['carry-over-tasks', 'expand-task-set']);
    // 🔴 アイコンだけのボタン(#2177 段 0)── 名前は器の中の字・`aria-label`・`title` の先頭に在る
    const btn = host.querySelector<HTMLButtonElement>('[data-pkc-action="expand-task-set"]')!;
    expect(btn.textContent).toBe('タスクセットを展開');
    expect(btn.getAttribute('aria-label')).toBe('タスクセットを展開');
    expect(btn.title).toBe('タスクセットを展開: 定型のチェックリスト(タスクセット)を選んで、2026-12-04 のノートの末尾に加えます');
    expect(btn.hasAttribute('data-pkc-icon-only')).toBe(true);
    expect(btn.disabled).toBe(false);
    paintDayNav(host, metas, 'plain');
    expect(host.hidden).toBe(true);
  });
});

describe('🔴 閲覧画面のセットの進捗', () => {
  const paint = (body: string): HTMLElement => {
    const view = document.createElement('div');
    document.body.append(view);
    // ⚠ 閲覧画面と同じく行の印(`sourceLineAnchors`)つきで描く ── 進捗は太字の段落の行番号で引く
    view.innerHTML = renderMarkdown(body, { interactiveTasks: true, sourceLineAnchors: true });
    syncTaskSetProgress(view, body, 'day');
    return view;
  };
  const chips = (v: HTMLElement): string[] => Array.from(v.querySelectorAll('[data-pkc-task-set-progress]')).map((e) => e.textContent!);
  const set = (marks: string[]): string =>
    ['- [ ] 外', '', '**タスクセット: 朝**', `- [${marks[0]}] a`, `- [${marks[1]}] b`, `  - [${marks[2]}] c`, ''].join('\n');

  it('🔴 0 / 3 → チェック後 1 / 3 → 全完了 3 / 3 完了。太字の段落の中に置き、冪等', () => {
    const v0 = paint(set([' ', ' ', ' ']));
    expect(chips(v0)).toEqual(['0 / 3']);
    const chip = v0.querySelector('[data-pkc-task-set-progress]')!;
    expect(chip.closest('p')!.querySelector('strong')!.textContent).toBe('タスクセット: 朝');
    expect(chip.getAttribute('aria-label')).toBe('タスクセット「朝」: 完了 0 / 合計 3');
    syncTaskSetProgress(v0, set([' ', ' ', ' ']), 'day');
    expect(v0.querySelector('[data-pkc-task-set-progress]')).toBe(chip);
    // チェックで本文が変わる → 描き直しのたびに数え直す(同じ器でも字を差し替える)
    syncTaskSetProgress(v0, set(['x', ' ', ' ']), 'day');
    expect(chips(v0)).toEqual(['1 / 3']);
    const v3 = paint(set(['x', 'x', 'X']));
    expect(chips(v3)).toEqual(['3 / 3 完了']);
    expect(v3.querySelector('[data-pkc-task-set-progress]')!.hasAttribute('data-pkc-task-set-done')).toBe(true);
  });

  it('セットの見出しが無くなれば外す。ふつうの太字には付けない', () => {
    const v = paint(set([' ', ' ', ' ']));
    syncTaskSetProgress(v, '**ふつうの太字**\n- [ ] a', 'day');
    expect(chips(v)).toEqual([]);
    expect(chips(paint('**ふつうの太字**\n- [ ] a'))).toEqual([]);
  });
});
