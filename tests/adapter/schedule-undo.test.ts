/** @vitest-environment happy-dom */
/**
 * 🔴 **予定を動かした直後の「元に戻す」**(#855。Gemini 裁定 = #1163 のコメント 6104130726 の 6)。
 *
 * 場所は画面の下の知らせの行(`status-undo` ── 動かさず・覆わず・一覧が長くてもいつも見える)。
 *
 * 守る主張:
 * 1. 札を日へドロップすると、**本文への書込が届いてから**知らせ「10/5(月) 14:00〜15:00 へ動かしました」が出て、
 *    隣に「元に戻す」が出る(書込が届く前 / 失敗したときは出さない)
 * 2. 🔴 **押すと、本文が動かす前の字へ戻る**(本物の道:
 *    `dropTaskCard` → reducer → 本文の書換 → 走査し直し → `undoScheduleMove` → 逆向きの書換)
 * 3. 動かした後に本文が変わっていたら戻さない。🔴 別の窓が行を差し込んで「N 行目が別の予定になり、たまたま
 *    同じ日・同じ時刻」でも戻さない(中身の指紋)
 * 4. 断られた回・日が変わらない回は出さない / 数秒で降ろす / **クリック**で降ろす(スクロールや動かした押し方では降ろさない)/ 1 手だけ
 *
 * ⚠ 時刻の目盛りで動かす道(`schedule-grid-drag.ts`)は `schedule-grid-drag.test.ts` と実ブラウザの smoke が見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyBodyRewrite } from '../../src/features/markdown/body-rewrite';
import { taskCardsOf } from '../../src/features/schedule/task-cards';
import { MOVE_OFFER_MS } from '../../src/features/schedule/move-undo';
import { SHOWN_LINE_LOST } from '../../src/adapter/state/shown-line';
import { dropTaskCard } from '../../src/adapter/ui/render/schedule-drag';
import {
  MOVE_ACK_WAIT_MS,
  clearMoveOffer,
  currentDoneOffer,
  currentMoveOffer,
  doneMessage,
  offerDoneUndo,
  offerMoveUndo,
  scheduleUndoShown,
  undoScheduleMove,
} from '../../src/adapter/ui/render/schedule-undo';
import { paintStatusUndo } from '../../src/adapter/ui/render/status-open';
import { setOfferKeeper } from '../../src/adapter/ui/render/offer-keep';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { Dispatcher as RealDispatcher } from '../../src/adapter/state/dispatcher';
import { initialState, reduce, type AppState, type UserAction } from '../../src/adapter/state/app-state';
import type { Dispatcher } from '../../src/adapter/state/dispatcher';
import type { EntryMeta } from '../../src/core/model/entry-meta';

const meta = (over: Partial<EntryMeta> = {}): EntryMeta => ({
  lid: 'a',
  title: 't',
  archetype: 'text',
  createdAt: null,
  updatedAt: null,
  entryOrder: 1,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
  ...over,
});

interface Rig {
  readonly root: HTMLElement;
  readonly dispatcher: Dispatcher;
  readonly state: () => AppState;
  readonly body: () => string;
  /** 反映された書換の数(逆向きの 1 手が本当に撃たれたかを数える)。 */
  readonly writes: () => number;
  /** 本文を直に書き換えて走査し直す(「動かした後に別の窓 / 自分が直した」を作る)。 */
  readonly edit: (next: string) => void;
  /** state を直に書き換える。 */
  readonly patch: (p: Partial<AppState>) => void;
  /** `defer: true` のとき、溜めた書換を届ける(書込の ack が遅れる場面)。 */
  readonly flush: () => void;
}

/**
 * 本物の reducer + 本文の書換 + 走査し直し。
 * `defer` なら書換は `flush()` まで届かない ── 効果層の ack が遅れる(または失敗する)場面を作れる。
 */
function rig(initialBody: string, entryDate: string | null = null, defer = false): Rig {
  let body = initialBody;
  let writes = 0;
  const queue: Array<() => void> = [];
  const listeners: Array<() => void> = [];
  const scan = (): AppState['taskScan'] => ({
    cards: taskCardsOf('a', body),
    totalNotes: 1,
    scannedNotes: 1,
    truncated: false,
  });
  let state: AppState = reduce(initialState, {
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta({ date: entryDate })],
    relations: [],
  }).state;
  state = { ...state, taskScan: scan() };
  const notify = (): void => {
    for (const l of [...listeners]) l();
  };
  const apply = (rewrite: Parameters<typeof applyBodyRewrite>[1]): void => {
    writes += 1;
    body = applyBodyRewrite(body, rewrite) ?? body;
    const date = /^date:\s*(\S+)/m.exec(body)?.[1] ?? null;
    state = {
      ...state,
      taskScan: scan(),
      entryMetas: new Map(state.entryMetas).set('a', { ...meta({ date }) }),
    };
  };
  const dispatcher = {
    getState: () => state,
    onState: (l: () => void) => {
      listeners.push(l);
      return () => {
        const i = listeners.indexOf(l);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    dispatch: (action: UserAction) => {
      const r = reduce(state, action);
      state = r.state;
      for (const ev of r.events) {
        if (ev.type !== 'REQUEST_BODY_REWRITE') continue;
        if (defer) queue.push(() => apply(ev.rewrite));
        else apply(ev.rewrite);
      }
      notify();
    },
  } as unknown as Dispatcher;
  const root = document.createElement('div');
  document.body.append(root);
  return {
    root,
    dispatcher,
    state: () => state,
    body: () => body,
    writes: () => writes,
    edit: (next) => {
      body = next;
      state = { ...state, taskScan: scan() };
      notify();
    },
    patch: (p) => {
      state = { ...state, ...p };
      notify();
    },
    flush: () => {
      for (const f of queue.splice(0)) f();
      notify();
    },
  };
}

const press = (r: Rig): ReturnType<typeof undoScheduleMove> => undoScheduleMove(r.state());
const drop = (r: Rig, line: string, from: string, to: string): void =>
  dropTaskCard(r.dispatcher, { lid: 'a', line, from, repeat: '' }, to, r.root);
/** 画面の下の知らせに出ているはずの字(`OP_NOTICE` が載せる)。 */
const noticeOf = (r: Rig): string | null => r.state().notice;

beforeEach(() => {
  vi.useFakeTimers();
  clearMoveOffer();
});
afterEach(() => {
  clearMoveOffer();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('動かした直後の知らせ(書込が届いてから出る)', () => {
  it('🔴 日へドロップして書込が届くと、知らせが出て「元に戻す」が出せる状態になる', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00..15:00 の枠');
    drop(r, '0', '2026-08-25', '2026-08-27');
    expect(noticeOf(r)).toBe('8/27(木) 14:00〜15:00 へ動かしました');
    expect(scheduleUndoShown(noticeOf(r)!), '知らせが出たのに「元に戻す」を出せない').toBe(true);
  });

  it('🔴 書込が届く前は出さない / 届いたら出る(遅れた ack)', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00', null, true);
    drop(r, '0', '2026-08-25', '2026-08-27');
    expect(noticeOf(r), '書込が届く前に「動かしました」を出した').toBeNull();
    expect(currentMoveOffer(), '待っている間は持っている').not.toBeNull();
    r.flush();
    expect(noticeOf(r)).toBe('8/27(木) 14:00 へ動かしました');
  });

  it('🔴 書込が失敗した(新しい失敗が出た)なら、「動かしました」を出さず、持っている物も捨てる', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00', null, true);
    drop(r, '0', '2026-08-25', '2026-08-27');
    // 効果層が「本文が変わっているため反映できませんでした」と言う場面
    r.dispatcher.dispatch({ type: 'OP_FAILED', error: '本文が変わっているため反映できませんでした(開き直してください)' });
    r.flush(); // 後から書込が届いても(届かない設計だが)、もう出さない
    expect(noticeOf(r), '失敗したのに「動かしました」が出た').toBeNull();
    expect(currentMoveOffer()).toBeNull();
  });

  it('書込がいつまでも届かないなら、出さずに諦める(古い知らせを後から出さない)', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00', null, true);
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(MOVE_ACK_WAIT_MS + 1);
    expect(currentMoveOffer()).toBeNull();
    r.flush();
    expect(noticeOf(r)).toBeNull();
  });

  it('🔴 書込が断られた回(読み込み中など)は、動いていないので出さない', () => {
    const r = rig('- [ ] 会議 @2026-08-25');
    r.patch({ phase: 'initializing' });
    drop(r, '0', '2026-08-25', '2026-08-27');
    expect(r.writes(), '前提: 断られて書かれていない').toBe(0);
    expect(noticeOf(r) ?? '', '断られたのに「動かしました」が出た').not.toContain('動かしました');
    expect(currentMoveOffer()).toBeNull();
  });

  it('日が変わらない落とし方は出さない', () => {
    const r = rig('- [ ] 会議 @2026-08-25');
    drop(r, '0', '2026-08-25', '2026-08-25');
    expect(currentMoveOffer()).toBeNull();
    expect(noticeOf(r)).toBeNull();
    /**
     * 🔴 書換も撃たない(#1087)── 撃つと「変わらない」が断りとして返り、
     *   「本文が変わっているため反映できませんでした」と嘘の理由が赤く出ていた。
     */
    expect(r.writes(), '同じ日へ落としただけで書換を撃った').toBe(0);
  });

  it('🔴 期間の予定も、同じ日へ落としたら書換を撃たない / 対照群:別の日なら撃つ(#1087)', () => {
    const r = rig('- [ ] 出張 @2026-08-25..2026-08-27');
    drop(r, '0', '2026-08-26', '2026-08-26');
    expect(r.writes()).toBe(0);
    drop(r, '0', '2026-08-26', '2026-08-28');
    expect(r.writes(), '対照群:別の日へ落としたのに書かれていない').toBe(1);
  });
});

describe('「元に戻す」を押す', () => {
  it('🔴 時刻・幅・尻つきの行が、動かす前の字へ戻る', () => {
    const original = '- [ ] 会議 @2026-08-25 14:00..15:00 の枠\n- [ ] 別の行 @2026-08-26';
    const r = rig(original);
    drop(r, '0', '2026-08-25', '2026-08-27');
    expect(r.body(), '前提: 落としたら日付が動いている').toBe(
      '- [ ] 会議 @2026-08-27 14:00..15:00 の枠\n- [ ] 別の行 @2026-08-26',
    );
    const undo = press(r);
    expect(undo !== null && 'action' in undo, '戻す 1 手が返っていない').toBe(true);
    r.dispatcher.dispatch((undo as { action: UserAction }).action);
    expect(r.body()).toBe(original);
    expect(noticeOf(r), '押した後も知らせが残っている').toBeNull();
    expect(currentMoveOffer()).toBeNull();
  });

  it.each([
    ['日付だけ', '- [ ] 見積を送る @2026-08-25'],
    ['時刻 1 点', '- [ ] 朝会 @2026-08-25 09:30'],
    ['期間(長さを保ってずらした分も戻る)', '- [ ] 出張 @2026-08-25..2026-08-28'],
    ['日付が行の途中にある(差し替えなので位置も変わらない)', '- [ ] 朝会 @2026-08-25 の議題'],
  ])('🔴 %s も、ドロップして戻すと元の字', (_name, original) => {
    const r = rig(original);
    drop(r, '0', '2026-08-25', '2026-08-27');
    expect(r.body(), '前提: 動いている').not.toBe(original);
    r.dispatcher.dispatch((press(r) as { action: UserAction }).action);
    expect(r.body()).toBe(original);
  });

  /**
   * 🔴 **戻す相手の札が走査に居ないときは、撃たずに理由を言う**(#1087)。⚠ 札の行の中身(`rawLine`)が
   *   戻す書換の `openLine` になる。走査がまだ無い(`taskScan === null`)回は「変わったか分からない」ので
   *   従来は戻す手を返していたが、運ぶ物が無いまま撃つと、別の窓が足した行の番号違いを素通しする。
   *   対照群は直下までの「戻る」系(走査に居れば戻す手が返る)。
   */
  it('🔴 走査が無く札の行を運べないときは、戻す手を返さず理由を言う', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00');
    drop(r, '0', '2026-08-25', '2026-08-27');
    r.patch({ taskScan: null });
    expect(press(r)).toEqual({ refusal: SHOWN_LINE_LOST });
  });

  it('🔴 「日付なし」へ外した直後の「元に戻す」で、日付・時刻・幅が戻る', () => {
    const original = '- [ ] 朝会 @2026-08-25 09:30..10:00';
    const r = rig(original);
    drop(r, '0', '2026-08-25', '');
    expect(r.body(), '前提: 記法ごと外れている').toBe('- [ ] 朝会');
    expect(noticeOf(r)).toBe('予定から外しました');
    r.dispatcher.dispatch((press(r) as { action: UserAction }).action);
    expect(r.body()).toBe(original);
  });

  it('⚠ 限界を pin する: 行の途中に書いた日付を「日付なし」へ外して戻すと、日付は行の末尾に付く', () => {
    // 日付を外すときに位置の記憶は持たない(書き換えは「付ける」の規則 = 行末に足す)。日付・時刻は戻る
    const r = rig('- [ ] 朝会 @2026-08-25 の議題');
    drop(r, '0', '2026-08-25', '');
    expect(r.body()).toBe('- [ ] 朝会 の議題');
    r.dispatcher.dispatch((press(r) as { action: UserAction }).action);
    expect(r.body()).toBe('- [ ] 朝会 の議題 @2026-08-25');
  });

  it('🔴 ノート 1 件が丸ごと予定(frontmatter の date:)も戻る', () => {
    const original = '---\ndate: 2026-08-25\n---\n本文';
    const r = rig(original, '2026-08-25');
    drop(r, '', '2026-08-25', '2026-08-27');
    expect(r.body(), '前提: 動いている').toContain('date: 2026-08-27');
    expect(noticeOf(r)).toBe('8/27(木) へ動かしました');
    r.dispatcher.dispatch((press(r) as { action: UserAction }).action);
    expect(r.body()).toBe(original);
  });

  it('🔴 動かした後に同じ行の日付が直されていたら、戻さずに理由を言う', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00');
    drop(r, '0', '2026-08-25', '2026-08-27');
    r.edit('- [ ] 会議 @2026-09-03 14:00');
    const writesBefore = r.writes();
    expect(press(r)).toEqual({ refusal: '動かした後に予定が変わったので、元に戻せませんでした' });
    expect(r.writes(), '戻さないはずが書き込んだ').toBe(writesBefore);
    expect(r.body()).toBe('- [ ] 会議 @2026-09-03 14:00');
  });

  it('🔴 別の窓が行を差し込み、N 行目が「同じ日・同じ時刻の別の予定」になっても戻さない(中身の指紋)', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00');
    drop(r, '0', '2026-08-25', '2026-08-27');
    // 先頭に別の予定が差し込まれ、0 行目は「別件」(動かした後と同じ日・同じ時刻)になり、会議は 1 行目へずれた
    r.edit('- [ ] 別件 @2026-08-27 14:00\n- [ ] 会議 @2026-08-27 14:00');
    const writesBefore = r.writes();
    expect(press(r), '別の予定を書き換える手を返した').toEqual({
      refusal: '動かした後に予定が変わったので、元に戻せませんでした',
    });
    expect(r.writes()).toBe(writesBefore);
    expect(r.body()).toBe('- [ ] 別件 @2026-08-27 14:00\n- [ ] 会議 @2026-08-27 14:00');
  });

  it('対照群: 別の窓が末尾に行を追加しただけなら(行番号が動かない)、戻せる', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00');
    drop(r, '0', '2026-08-25', '2026-08-27');
    r.edit('- [ ] 会議 @2026-08-27 14:00\n- [ ] 追加 @2026-08-30');
    expect(press(r)).toHaveProperty('action');
  });

  it('書込と走査の間に押しても(走査はまだ動かす前の姿)戻す手は返る', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00');
    drop(r, '0', '2026-08-25', '2026-08-27');
    r.edit('- [ ] 会議 @2026-08-25 14:00');
    expect(press(r)).toHaveProperty('action');
  });

  it('1 手だけ持つ: 次に動かすと置き換わり、戻すのは新しいほう。2 度押しても何も起きない', () => {
    const r = rig('- [ ] 一 @2026-08-25\n- [ ] 二 @2026-08-26');
    drop(r, '0', '2026-08-25', '2026-08-27');
    drop(r, '1', '2026-08-26', '2026-08-28');
    expect(noticeOf(r)).toBe('8/28(金) へ動かしました');
    r.dispatcher.dispatch((press(r) as { action: UserAction }).action);
    expect(r.body(), '新しい 1 手だけ戻る').toBe('- [ ] 一 @2026-08-27\n- [ ] 二 @2026-08-26');
    expect(press(r)).toBeNull();
  });
});

describe('降ろす条件', () => {
  it('数秒で知らせごと降ろす。⚠ 押す前には降ろさない', () => {
    const r = rig('- [ ] 会議 @2026-08-25');
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(MOVE_OFFER_MS - 1);
    expect(noticeOf(r), '時間が来る前に降りた').not.toBeNull();
    vi.advanceTimersByTime(2);
    expect(noticeOf(r), '時間が来ても残っている').toBeNull();
    expect(currentMoveOffer()).toBeNull();
  });

  const down = (x: number, y: number): void => {
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
  };
  const click = (x: number, y: number, target: Element = document.body): void => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
  };

  it('🔴 どこかを(動かさず)クリックすると降ろす', () => {
    const r = rig('- [ ] 会議 @2026-08-25');
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(1); // 聞き始めるのは次の tick から
    down(10, 10);
    click(10, 10);
    expect(noticeOf(r)).toBeNull();
    expect(currentMoveOffer()).toBeNull();
  });

  it('🔴 スクロールでは降ろさない / 押した位置から大きく動かした押し方(つまみのドラッグ・なぞり)も降ろさない', () => {
    const r = rig('- [ ] 会議 @2026-08-25');
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(1);
    document.dispatchEvent(new Event('scroll'));
    document.body.dispatchEvent(new Event('wheel', { bubbles: true }));
    down(10, 10); // 押しただけ(つまみを掴んだ)では降ろさない ── 以前は pointerdown で降ろしていた
    expect(currentMoveOffer(), '押しただけで降りた').not.toBeNull();
    click(10, 200); // 大きく動かしてから離した
    expect(currentMoveOffer(), '大きく動かした押し方で降りた').not.toBeNull();
    expect(noticeOf(r)).not.toBeNull();
  });

  it('「元に戻す」自身のクリックでは、押す前に降ろさない', () => {
    const r = rig('- [ ] 会議 @2026-08-25');
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(1);
    const btn = document.createElement('button');
    btn.setAttribute('data-pkc-action', 'schedule-undo-move');
    document.body.append(btn);
    click(0, 0, btn);
    expect(currentMoveOffer()).not.toBeNull();
  });
});

describe('画面の下の「元に戻す」(status-undo)', () => {
  it('🔴 出ているのがこの 1 手の知らせのときだけ出て、押し先と字が「予定の元に戻す」に替わる', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00');
    drop(r, '0', '2026-08-25', '2026-08-27');
    const btn = document.createElement('button');
    btn.hidden = true;
    const st = { lastMove: null, lastAppend: null, noticeOpen: null, notice: noticeOf(r) };
    expect(paintStatusUndo(btn, st, noticeOf(r)!)).toBe(true);
    expect(btn.hidden).toBe(false);
    expect(btn.textContent).toBe('元に戻す');
    expect(btn.getAttribute('data-pkc-action')).toBe('schedule-undo-move');
    // 別の知らせが上書きしたら畳む(「コピーしました」の隣に残さない)
    expect(paintStatusUndo(btn, { ...st, notice: 'コピーしました' }, 'コピーしました')).toBe(false);
    expect(btn.hidden).toBe(true);
  });
});

describe('押し口(binder の `schedule-undo-move`)', () => {
  /** 本物の dispatcher + 本物の binder。持っている物は `offerMoveUndo` で置く(書込が届いた状態)。 */
  function wired(busy: boolean) {
    const root = document.createElement('div');
    document.body.append(root);
    const d = new RealDispatcher();
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta()], relations: [] });
    const body = '- [ ] x @2026-08-27';
    d.dispatch({
      type: 'SET_TASK_SCAN',
      scan: { cards: taskCardsOf('a', body), totalNotes: 1, scannedNotes: 1, truncated: false },
    });
    bindActions(root, d, { busy: () => busy });
    const events: string[] = [];
    d.onEvent((e) => events.push(e.type));
    const now = taskCardsOf('a', body)[0]!;
    const after = { date: now.date, time: now.time, timeEnd: now.timeEnd, until: now.until, text: 'x' };
    offerMoveUndo(root, d, {
      target: { kind: 'task', lid: 'a', line: 0 },
      before: { ...after, date: '2026-08-25' },
      after,
      verb: 'moved',
    });
    // 画面の下のボタン(`shell.ts` の `status-undo`)と同じ押し口
    const btn = document.createElement('button');
    btn.setAttribute('data-pkc-action', 'schedule-undo-move');
    root.append(btn);
    return { d, btn, events };
  }

  it('🔴 押すと逆向きの書換が 1 手撃たれ、知らせが降りる', () => {
    const w = wired(false);
    expect(w.d.getState().notice).toContain('動かしました');
    w.btn.click();
    expect(w.events, '押したのに書換が撃たれていない').toContain('REQUEST_BODY_REWRITE');
    expect(currentMoveOffer()).toBeNull();
  });

  it('🔴 取り込み・書き出しの最中は断る(本文を書く口と同じ門)── 持っている物は消さず、理由を言う', () => {
    const w = wired(true);
    w.btn.click();
    expect(w.events, '忙しい間に書いた').not.toContain('REQUEST_BODY_REWRITE');
    expect(w.d.getState().error ?? '').toContain('実行中');
    expect(currentMoveOffer(), '断ったのに持っている物が消えた').not.toBeNull();
  });
});

describe('☐ を押して済みにした直後の「元に戻す」(#1654 の 2。依頼 44 の 2 = 推薦 A)', () => {
  const OPEN = '- [ ] 歯医者 @2026-08-27 10:00';
  /** 札の ☐ を押したのと同じ 1 手(binder の `toggle-task`)。 */
  const check = (r: Rig, line: number, openLine: string, title = '歯医者'): void => {
    offerDoneUndo(r.root, r.dispatcher, { lid: 'a', line, openLine, title });
    r.dispatcher.dispatch({ type: 'TOGGLE_TASK', lid: 'a', line, openLine });
  };

  it('🔴 書込が届いて札が一覧から消えたら、「『歯医者』を済みにしました」と「元に戻す」が出る', () => {
    const r = rig(OPEN, null, true);
    check(r, 0, OPEN);
    expect(noticeOf(r), '書込が届く前に出した').toBeNull();
    r.flush();
    expect(noticeOf(r)).toBe('「歯医者」を済みにしました');
    expect(scheduleUndoShown(noticeOf(r)!), '知らせが出たのに「元に戻す」を出せない').toBe(true);
    expect(currentDoneOffer()).not.toBeNull();
  });

  it('🔴 押すと、印だけが元に戻る(本文が済む前の字に戻る)', () => {
    const r = rig(`${OPEN}\n- [ ] ほか`);
    check(r, 0, OPEN);
    expect(r.body()).toBe(`- [x] 歯医者 @2026-08-27 10:00\n- [ ] ほか`);
    const res = press(r);
    expect(res !== null && 'action' in res ? res.action.type : null).toBe('TOGGLE_TASK');
    r.dispatcher.dispatch((res as { action: UserAction }).action);
    expect(r.body(), '押しても元の字に戻らない').toBe(`${OPEN}\n- [ ] ほか`);
  });

  it('🔴 済みにした後に別の窓が行を直していたら、戻さない(別の行を書き換えない)', () => {
    const r = rig(OPEN);
    check(r, 0, OPEN);
    r.edit('- [x] 歯医者 @2026-08-28 10:00 変更');
    const res = press(r) as { action: UserAction };
    r.dispatcher.dispatch(res.action);
    expect(r.body(), '直されていた行を書き換えた').toBe('- [x] 歯医者 @2026-08-28 10:00 変更');
  });

  it('書込が失敗したなら出さず、持っている物も捨てる / いつまでも届かないなら諦める', () => {
    const r = rig(OPEN, null, true);
    check(r, 0, OPEN);
    r.patch({ error: '保存できませんでした' });
    expect(currentDoneOffer()).toBeNull();
    expect(noticeOf(r)).toBeNull();
    const q = rig(OPEN, null, true);
    check(q, 0, OPEN);
    vi.advanceTimersByTime(MOVE_ACK_WAIT_MS + 1);
    q.flush();
    expect(currentDoneOffer(), '届かないまま持ち続けた').toBeNull();
    expect(noticeOf(q)).toBeNull();
  });

  it('数秒で知らせごと降ろす / 長い名前は丸める / 名前が無い予定にも言える', () => {
    const r = rig(OPEN);
    check(r, 0, OPEN);
    expect(currentDoneOffer()).not.toBeNull();
    vi.advanceTimersByTime(MOVE_OFFER_MS + 1);
    expect(currentDoneOffer()).toBeNull();
    expect(doneMessage('あ'.repeat(40))).toBe(`「${'あ'.repeat(30)}…」を済みにしました`);
    expect(doneMessage('  ')).toBe('予定を済みにしました');
  });

  it('押し口(binder): 札の ☐ を押すと待ち受けが立つ。本文の面(札の外)の ☐ では立たない', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const d = new RealDispatcher();
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta()], relations: [] });
    d.dispatch({
      type: 'SET_TASK_SCAN',
      scan: { cards: taskCardsOf('a', OPEN), totalNotes: 1, scannedNotes: 1, truncated: false },
    });
    bindActions(root, d, { busy: () => false });
    const card = document.createElement('article');
    card.setAttribute('data-pkc-entry', 'a');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.setAttribute('data-pkc-action', 'toggle-task');
    box.setAttribute('data-pkc-task-line', '0');
    card.append(box);
    root.append(card);
    box.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(currentDoneOffer(), '札の ☐ を押したのに待ち受けていない').not.toBeNull();
    clearMoveOffer();
    const body = document.createElement('div');
    const box2 = box.cloneNode(true) as HTMLInputElement;
    body.append(box2);
    root.append(body);
    box2.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(currentDoneOffer(), '本文の面の ☐ にまで出した').toBeNull();
  });
});

describe('札の ×(予定から外す)にも「元に戻す」が出る(#1632。依頼 35 Q2-A)', () => {
  /** 本物の dispatcher + 本物の binder + 本文の書換と走査し直し(効果層の代わり)。 */
  function wiredReal(initialBody: string, entryDate: string | null = null) {
    const root = document.createElement('div');
    document.body.append(root);
    const d = new RealDispatcher();
    let body = initialBody;
    const boot = (date: string | null): void => {
      d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta({ date })], relations: [] });
      d.dispatch({
        type: 'SET_TASK_SCAN',
        scan: { cards: taskCardsOf('a', body), totalNotes: 1, scannedNotes: 1, truncated: false },
      });
    };
    boot(entryDate);
    d.onEvent((e) => {
      if (e.type !== 'REQUEST_BODY_REWRITE') return;
      body = applyBodyRewrite(body, e.rewrite) ?? body;
      boot(/^date:\s*(\S+)/m.exec(body)?.[1] ?? null);
    });
    bindActions(root, d, { busy: () => false });
    const card = document.createElement('article');
    card.setAttribute('data-pkc-entry', 'a');
    const off = document.createElement('button');
    off.setAttribute('data-pkc-action', 'unschedule-task');
    card.append(off);
    root.append(card);
    return { d, root, card, off, body: () => body, setBody: (b: string) => void (body = b) };
  }
  const withLine = (w: ReturnType<typeof wiredReal>, whole = false): void => {
    if (whole) {
      w.card.setAttribute('data-pkc-whole-note', '');
      return;
    }
    const mark = document.createElement('input');
    mark.setAttribute('data-pkc-task-line', '0');
    w.card.prepend(mark);
  };
  const undoBtn = (w: ReturnType<typeof wiredReal>): HTMLElement => {
    const b = document.createElement('button');
    b.setAttribute('data-pkc-action', 'schedule-undo-move');
    w.root.append(b);
    return b;
  };

  it.each([
    ['日付だけ', '- [ ] 見積を送る @2026-08-25'],
    ['時刻と幅', '- [ ] 会議 @2026-08-25 14:00..15:00'],
    ['期間', '- [ ] 出張 @2026-08-25..2026-08-28'],
  ])('🔴 行の予定 %s: × で外すと「予定から外しました」が出て、「元に戻す」で元の字', async (_n, original) => {
    const w = wiredReal(original);
    withLine(w);
    w.off.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body(), '前提: 外れている').not.toBe(original);
    expect(w.d.getState().notice).toBe('予定から外しました');
    expect(scheduleUndoShown('予定から外しました'), '「元に戻す」が出せない').toBe(true);
    undoBtn(w).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body()).toBe(original);
  });

  it('🔴 繰り返しの予定: × で規則ごと外れても、「元に戻す」で毎週のまま戻る(開始日は規則の行のもの)', async () => {
    const original = '- [ ] 定例 @2026-08-25 10:00 毎週';
    const w = wiredReal(original);
    withLine(w);
    w.card.setAttribute('data-pkc-task-repeat', 'week');
    w.off.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body(), '前提: 規則ごと外れている').toBe('- [ ] 定例');
    expect(w.d.getState().notice).toBe('予定から外しました');
    undoBtn(w).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body()).toBe(original);
  });

  it('🔴 ノート 1 件が丸ごと予定(frontmatter の date:)も戻る', async () => {
    const original = '---\ndate: 2026-08-25\n---\n本文';
    const w = wiredReal(original, '2026-08-25');
    withLine(w, true);
    w.off.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body(), '前提: 外れている').not.toContain('date:');
    expect(w.d.getState().notice).toBe('予定から外しました');
    undoBtn(w).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body()).toContain('date: 2026-08-25');
  });

  it('対照群: 外した後に別の窓が同じ行の日付を直していたら、戻さない', async () => {
    const original = '- [ ] 見積を送る @2026-08-25';
    const w = wiredReal(original);
    withLine(w);
    w.off.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(currentMoveOffer(), '前提: 持っている').not.toBeNull();
    w.setBody('- [ ] 見積を送る @2026-09-09');
    w.d.dispatch({
      type: 'SET_TASK_SCAN',
      scan: { cards: taskCardsOf('a', w.body()), totalNotes: 1, scannedNotes: 1, truncated: false },
    });
    undoBtn(w).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body()).toBe('- [ ] 見積を送る @2026-09-09');
    expect(w.d.getState().error ?? '').toContain('元に戻せませんでした');
  });

  it('🔴 繰り返しの札が「後の回」でも、戻すのは規則の開始日と刻み(札の日ではない)', async () => {
    const original = '- [ ] 定例 @2026-08-25 毎週';
    const w = wiredReal(original);
    withLine(w);
    w.card.setAttribute('data-pkc-task-repeat', 'week');
    // 札は 2 週後の回を映している(札の日 ≠ 規則の開始日)
    const scan = taskCardsOf('a', original);
    const first = scan[0]!;
    w.d.dispatch({
      type: 'SET_TASK_SCAN',
      scan: {
        cards: [{ ...first, date: '2026-09-08' }],
        totalNotes: 1,
        scannedNotes: 1,
        truncated: false,
      },
    });
    w.off.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body(), '前提: 規則ごと外れている').toBe('- [ ] 定例');
    undoBtn(w).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.body()).toBe(original);
  });
});

describe('🔴 #2397: 消えた後も「直前の操作」から押せる(Q-079 の続き)', () => {
  // 部品の口: 「直前の操作」に控えたか(`main.ts` では押し口を写す)
  let kept = 0;
  beforeEach(() => {
    kept = 0;
    setOfferKeeper(() => {
      kept += 1;
    });
  });
  afterEach(() => setOfferKeeper(null));
  const late = (r: Rig): ReturnType<typeof undoScheduleMove> => undoScheduleMove(r.state(), true);

  it('🔴 動かした後、7 秒で消えても控え、「直前の操作」から押すと動かす前の字に戻る', () => {
    const original = '- [ ] 会議 @2026-08-25 14:00';
    const r = rig(original);
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(MOVE_OFFER_MS + 50);
    expect(kept, '7 秒で消える時に「直前の操作」へ控えていない').toBe(1);
    expect(press(r), '対照: 画面の下の口(控えではない)からは、消えた後は押せない').toBeNull();
    const res = late(r);
    expect(res !== null && 'action' in res, '「直前の操作」から押しても戻す手が無い').toBe(true);
    r.dispatcher.dispatch((res as { action: UserAction }).action);
    expect(r.body()).toBe(original);
    expect(late(r), '1 回押したら控えは使い切る').toBeNull();
  });

  it('🔴 クリックで降ろした回も控える(「メッセージ」を開くクリックで消えるので)', () => {
    const r = rig('- [ ] 会議 @2026-08-25');
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(1);
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 }));
    expect(currentMoveOffer()).toBeNull();
    expect(kept).toBe(1);
    r.dispatcher.dispatch((late(r) as { action: UserAction }).action);
    expect(r.body()).toBe('- [ ] 会議 @2026-08-25');
  });

  it('🔴 消えた後に同じ行の日付を直していたら、後から押しても上書きしない', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00');
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(MOVE_OFFER_MS + 50);
    r.edit('- [ ] 会議 @2026-09-03 14:00');
    const res = late(r);
    expect(res !== null && 'refusal' in res, '直した後なのに戻す手を返した').toBe(true);
    expect(r.body()).toBe('- [ ] 会議 @2026-09-03 14:00');
  });

  it('🔴 消えた後に別の予定を動かしたら、古い控えは使わない(戻すのは新しいほうだけ)', () => {
    const r = rig('- [ ] 一 @2026-08-25\n- [ ] 二 @2026-08-26');
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(MOVE_OFFER_MS + 50);
    drop(r, '1', '2026-08-26', '2026-08-28');
    r.dispatcher.dispatch((late(r) as { action: UserAction }).action);
    expect(r.body(), '古い控えで 1 行目を戻した').toBe('- [ ] 一 @2026-08-27\n- [ ] 二 @2026-08-26');
    expect(late(r)).toBeNull();
  });

  it('🔴 済みにした後、7 秒で消えても控え、押すと印が戻る / 消えた後に行を直していたら書き換えない', () => {
    const OPEN = '- [ ] 歯医者 @2026-08-27 10:00';
    const r = rig(OPEN);
    offerDoneUndo(r.root, r.dispatcher, { lid: 'a', line: 0, openLine: OPEN, title: '歯医者' });
    r.dispatcher.dispatch({ type: 'TOGGLE_TASK', lid: 'a', line: 0, openLine: OPEN });
    vi.advanceTimersByTime(MOVE_OFFER_MS + 50);
    expect(kept).toBe(1);
    expect(currentDoneOffer()).toBeNull();
    r.dispatcher.dispatch((late(r) as { action: UserAction }).action);
    expect(r.body()).toBe(OPEN);

    const r2 = rig(OPEN);
    offerDoneUndo(r2.root, r2.dispatcher, { lid: 'a', line: 0, openLine: OPEN, title: '歯医者' });
    r2.dispatcher.dispatch({ type: 'TOGGLE_TASK', lid: 'a', line: 0, openLine: OPEN });
    vi.advanceTimersByTime(MOVE_OFFER_MS + 50);
    r2.edit('- [x] 歯医者 @2026-08-28 10:00 変更');
    const res = late(r2);
    if (res !== null && 'action' in res) r2.dispatcher.dispatch(res.action);
    expect(r2.body(), '直した行を古い字で上書きした').toBe('- [x] 歯医者 @2026-08-28 10:00 変更');
  });

  it('⚠ 書込が届く前に諦めた回(出していない)は控えない', () => {
    const r = rig('- [ ] 会議 @2026-08-25 14:00', null, true);
    drop(r, '0', '2026-08-25', '2026-08-27');
    vi.advanceTimersByTime(MOVE_ACK_WAIT_MS + MOVE_OFFER_MS + 50);
    expect(kept).toBe(0);
    expect(late(r)).toBeNull();
  });
});
