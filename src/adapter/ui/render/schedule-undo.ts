/**
 * 🔴 **予定を動かした直後の「元に戻す」**(#855。Gemini 裁定 = #1163 のコメント 6104130726 の 6)。
 *
 * 札を日へドロップした / 目盛りで動かした / 縁を引いた、のあと、**画面の下の知らせの行**に
 * 「10/5(月) 16:00〜17:00 へ動かしました」と、その隣の **元に戻す** を出す
 * (塊を動かした直後の `status-undo` と同じ置き場 ── 予定の面の中に 1 行を追加すると、出入りで目盛りが動くか、
 *  札を覆うか、一覧が長いと画面の外になる。下の知らせの行は動かず・覆わず・いつも見える)。
 *
 * ## 出し入れ
 *
 * | 場面 | 起きること |
 * |---|---|
 * | 動かした | 🔴 **本文への書込が届いてから**出す(書込が断られた回に「動かしました」を出さない)。届く前に失敗が出たら出さない |
 * | 数秒経つ | 知らせごと降ろす(画面の下の知らせの寿命と揃える) |
 * | どこかを**クリック**した | 降ろす。⚠ スクロール・つまみのドラッグ・指でなぞる動きでは降ろさない(`click` は動かしたら出ない / 8px を超えたら数えない) |
 * | 次に動かした | 置き換わる(1 手だけ持つ) |
 *
 * ## 戻し方
 *
 * 新しい書込経路は作らない。**動かす前の姿へ向けた `SET_TASK_DATE` / `SET_ENTRY_DATE` を 1 手撃つ**
 * (`binder.ts` の `schedule-undo-move`)。⚠ 動かした後に本文が変わっていたら戻さず、理由を言う
 * (`undoVerdict` ── 行番号の違う別の行 / 別の予定を書き換えない)。
 *
 * ⚠ 繰り返しの回の移動(1 回だけ / 全部)は出さない: 「この回だけ」は行を 1 本増やすので、
 *   逆向きが日付の書き換え 1 手では書けない(別の戻し方が要る)。
 */
import { keepOfferActions } from './offer-keep';
import {
  MOVE_OFFER_MS,
  moveMessage,
  noteSlotOf,
  sameSlot,
  slotOfCard,
  undoVerdict,
  type Slot,
} from '@features/schedule/move-undo';
import type { RepeatUnit } from '@features/schedule/repeat';
import type { AppState, UserAction } from '@adapter/state/app-state';
import type { Dispatcher } from '@adapter/state/dispatcher';
import { SHOWN_LINE_LOST, shownCardLine } from '@adapter/state/shown-line';
import { errorMark, newErrorSince, type ErrorMark } from '@adapter/state/error-raise';

export type MoveTarget =
  | { readonly kind: 'task'; readonly lid: string; readonly line: number }
  | { readonly kind: 'entry'; readonly lid: string };

export interface MoveOffer {
  readonly target: MoveTarget;
  readonly before: Slot;
  readonly after: Slot;
  readonly verb: 'moved' | 'changed';
  /**
   * 🔴 繰り返しのノートを動かしたとき、刻みの言葉(`毎週` など)。あれば知らせに「毎週の規則ごと動かしました」と言う
   * (ノートには回ごとの行が無く、その回だけは動かせない)。
   */
  readonly ruleWord?: string;
  /**
   * 🔴 **戻し先が札の姿と違うとき**(#1632。繰り返しの予定の × ── 規則ごと外れる)。
   * 繰り返しの札の日は「その回の日」で、戻すのは**規則の行の書き方**(開始日・刻み)である。
   * ⚠ 渡さなければ `before` へ戻す(従来どおり)。
   */
  readonly restore?: {
    readonly date: string;
    readonly time: string | null;
    readonly timeEnd: string | null;
    readonly until: string | null;
    readonly repeat: RepeatUnit;
    /** 終日(台帳 #344 の残り)。 */
    readonly allDay?: boolean;
  };
}

/** 書込が届くのを待つ長さ(ms)。⚠ これを過ぎたら出さずに諦める(古い「動かしました」を後から出さない)。 */
export const MOVE_ACK_WAIT_MS = 5000;
/** クリックと数える動きの大きさ(px)。これを超えて動かした押し方は降ろす理由にしない。 */
export const DISMISS_SLOP_PX = 8;

/**
 * 🔴 **予定の ☐ を押して済みにした直後**の「元に戻す」(#1654 の 2。Gemini 裁定 = #1163 の依頼 44 の 2)。
 * 動かしたときと同じ置き場・同じ長さ・同じ口(`schedule-undo-move`)── 新しい口は作らない。
 * 戻し方は同じ行の `TOGGLE_TASK` を 1 手(印の 1 文字だけ戻る)。
 */
export interface DoneOffer {
  readonly lid: string;
  readonly line: number;
  /** 押した時点の行(`- [ ] …`)。⚠ 済みにした後の行はここから作る(一覧から消えるので走査からは引けない)。 */
  readonly openLine: string;
  /** 知らせに出す予定の字(印・記法を外した物)。 */
  readonly title: string;
}

interface Pending {
  readonly offer: MoveOffer | null;
  readonly done: DoneOffer | null;
  readonly message: string;
  readonly dispatcher: Dispatcher;
  readonly doc: Document;
  /** 本文への書込が届いて、知らせを出したか。 */
  armed: boolean;
  readonly errorAtStart: ErrorMark;
  unsub: (() => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
  stop: (() => void) | null;
}

let pending: Pending | null = null;
/**
 * 🔴 **時間で消えた / クリックで降ろした後の控え**(#2397 / Q-079 の続き)── 降ろす時に、押し口を「直前の操作」へ写し
 *   (`keepOfferActions`)、中身をここへ移す。「直前の操作」から押された時(`undoScheduleMove(state, true)`)だけ使う。
 *   ⚠ 戻す前の確かめ(`undoVerdict`・書換の行の一致)は今までどおり通る ── その間に直した予定は戻さない。
 */
let expired: Pending | null = null;

/** 出した後の知らせを、控えてから降ろす(時間切れ・クリック)。⚠ 書込が届く前(出していない)は控えない。 */
function retireMoveOffer(p: Pending): void {
  if (pending !== p) return;
  if (p.armed) keepOfferActions();
  clearMoveOffer();
  if (p.armed) expired = p;
}

/** いま走査(または一覧)に見えている、動かした行の姿。見つからなければ `undefined`。 */
function slotNow(
  state: Pick<AppState, 'taskScan' | 'entryMetas'>,
  target: MoveTarget,
): Slot | undefined {
  if (target.kind === 'entry') {
    const m = state.entryMetas.get(target.lid);
    // 🔴 前書きの時刻・期間・終日も姿の一部(動かした後の姿との比べ・戻す先)── 依頼 192 / 284、台帳 #344 の残り
    return m === undefined ? undefined : noteSlotOf(state.taskScan, m.lid, m.date ?? null);
  }
  const c = state.taskScan?.cards.find((x) => x.lid === target.lid && x.line === target.line);
  return c === undefined ? undefined : slotOfCard(c);
}

/** 知らせを降ろして、持っている物を捨てる。 */
export function clearMoveOffer(): void {
  const p = pending;
  pending = null;
  if (p === null) return;
  p.unsub?.();
  if (p.timer !== null) clearTimeout(p.timer);
  p.stop?.();
  // 自分の知らせがまだ載っているときだけ降ろす(後から来た別の知らせを消さない)
  if (p.armed && p.dispatcher.getState().notice === p.message)
    p.dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message: p.message });
}

/** 画面の下の「元に戻す」を出してよいか(いま出ている知らせがこの 1 手の知らせそのものか)。 */
export function scheduleUndoShown(shownLine: string): boolean {
  return pending !== null && pending.armed && pending.message === shownLine;
}

/** 持っている物(test の観測点)。 */
export function currentMoveOffer(): MoveOffer | null {
  return pending === null ? null : pending.offer;
}

/** 持っている「済みにした」の物(test の観測点)。 */
export function currentDoneOffer(): DoneOffer | null {
  return pending === null ? null : pending.done;
}

/** 書込が届いたのを見て、知らせを出す。 */
function arm(p: Pending): void {
  p.armed = true;
  p.unsub?.();
  p.unsub = null;
  if (p.timer !== null) clearTimeout(p.timer);
  p.timer = setTimeout(() => {
    retireMoveOffer(p);
  }, MOVE_OFFER_MS);
  p.dispatcher.dispatch({ type: 'OP_NOTICE', message: p.message });
  // クリックで降ろす。⚠ スクロール / つまみ / 指でなぞる動きは `click` にならない。押した位置から動かした
  // 押し方(`DISMISS_SLOP_PX` 超)も数えない。「元に戻す」自身は降ろす前に binder が使う。
  const doc = p.doc;
  let down: { x: number; y: number } | null = null;
  const onDown = (e: Event): void => {
    const pe = e as PointerEvent;
    down = { x: pe.clientX, y: pe.clientY };
  };
  const onClick = (e: Event): void => {
    const t = e.target as Element | null;
    // 「元に戻す」自身は降ろさない(binder が押された後に使う)。⚠ 字ではなく押し先で見る
    if (t?.closest('[data-pkc-action="schedule-undo-move"]') != null) return;
    const me = e as MouseEvent;
    if (down !== null && Math.hypot(me.clientX - down.x, me.clientY - down.y) > DISMISS_SLOP_PX) return;
    retireMoveOffer(p);
  };
  // 次の tick から聞く(動かした操作自身の pointerup / click で降ろさない)
  const armTimer = setTimeout(() => {
    doc.addEventListener('pointerdown', onDown, true);
    doc.addEventListener('click', onClick, true);
  }, 0);
  p.stop = () => {
    clearTimeout(armTimer);
    doc.removeEventListener('pointerdown', onDown, true);
    doc.removeEventListener('click', onClick, true);
  };
}

/**
 * 動かした直後に呼ぶ。⚠ 動かしても何も変わらなかった(前後が同じ)ときは出さない。
 * 🔴 出すのは**書込が届いてから**(走査がこの行の「動かした後の姿」を映したとき)。届く前に失敗が出たら捨てる。
 */
export function offerMoveUndo(root: HTMLElement, dispatcher: Dispatcher, offer: MoveOffer): void {
  if (sameSlot(offer.before, offer.after)) return;
  clearMoveOffer();
  const p: Pending = {
    offer,
    done: null,
    message: moveMessage(offer.after, offer.verb, offer.ruleWord),
    dispatcher,
    doc: root.ownerDocument,
    armed: false,
    errorAtStart: errorMark(dispatcher.getState()),
    unsub: null,
    timer: null,
    stop: null,
  };
  pending = p;
  expired = null;
  const evaluate = (): void => {
    if (pending !== p || p.armed) return;
    const st = dispatcher.getState();
    // 書込が断られた / 失敗した(新しい失敗が出た)── 動いていないので出さない
    if (newErrorSince(st, p.errorAtStart) !== null) {
      clearMoveOffer();
      return;
    }
    const now = slotNow(st, offer.target);
    if (now !== undefined && sameSlot(now, offer.after)) arm(p);
  };
  p.timer = setTimeout(() => {
    if (pending === p && !p.armed) clearMoveOffer();
  }, MOVE_ACK_WAIT_MS);
  p.unsub = dispatcher.onState(evaluate);
  evaluate();
}

/** 知らせの字に出す予定の名前の長さ(字)。 */
const DONE_TITLE_MAX = 30;

/** 済みにした直後の知らせ。 */
export function doneMessage(title: string): string {
  const t = [...title.trim()];
  const shown = t.length > DONE_TITLE_MAX ? `${t.slice(0, DONE_TITLE_MAX).join('')}…` : t.join('');
  return shown === '' ? '予定を済みにしました' : `「${shown}」を済みにしました`;
}

/**
 * ☐ を押した直後に呼ぶ(未完の行を済みにする 1 手だけ。⚠ 済みから戻す押し方・繰り返しの回では呼ばない)。
 * 🔴 出すのは**書込が届いてから** ── 札が一覧から消えた / 済みの姿になった回。届く前に失敗が出たら出さない。
 */
export function offerDoneUndo(root: HTMLElement, dispatcher: Dispatcher, done: DoneOffer): void {
  clearMoveOffer();
  const p: Pending = {
    offer: null,
    done,
    message: doneMessage(done.title),
    dispatcher,
    doc: root.ownerDocument,
    armed: false,
    errorAtStart: errorMark(dispatcher.getState()),
    unsub: null,
    timer: null,
    stop: null,
  };
  pending = p;
  expired = null;
  const evaluate = (): void => {
    if (pending !== p || p.armed) return;
    const st = dispatcher.getState();
    if (newErrorSince(st, p.errorAtStart) !== null) {
      clearMoveOffer();
      return;
    }
    if (st.taskScan === null) return;
    const c = st.taskScan.cards.find((x) => x.lid === done.lid && x.line === done.line);
    if (c === undefined || c.done) arm(p);
  };
  p.timer = setTimeout(() => {
    if (pending === p && !p.armed) clearMoveOffer();
  }, MOVE_ACK_WAIT_MS);
  p.unsub = dispatcher.onState(evaluate);
}

/** `schedule-undo-move` の本体。戻す 1 手を返す(撃つのは呼び側)。戻さないなら理由を返す。 */
export function undoScheduleMove(
  state: Pick<AppState, 'taskScan' | 'entryMetas'>,
  kept = false,
): { readonly action: UserAction } | { readonly refusal: string } | null {
  if (pending === null && kept && expired !== null) {
    pending = expired;
    expired = null;
  }
  const p = pending;
  if (p === null || !p.armed) return null;
  if (p.done !== null) {
    const d = p.done;
    clearMoveOffer();
    // 済みにした後の行 = 押した行の印だけ `x` にした物(書換が disk の行と byte 一致を見る。違えば書換が断る)
    const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[) (\].*)$/s.exec(d.openLine);
    if (m === null) return { refusal: SHOWN_LINE_LOST };
    return { action: { type: 'TOGGLE_TASK', lid: d.lid, line: d.line, openLine: `${m[1]!}x${m[2]!}` } };
  }
  const offer = p.offer;
  if (offer === null) return null;
  const scanned = offer.target.kind === 'entry' || state.taskScan !== null;
  const current = slotNow(state, offer.target);
  clearMoveOffer();
  if (undoVerdict(current, scanned, offer.before, offer.after) === 'changed')
    return { refusal: '動かした後に予定が変わったので、元に戻せませんでした' };
  const b = offer.restore ?? offer.before;
  if (offer.target.kind === 'entry')
  {
    /**
     * 🔴 動かしても時刻に触れていない回(日だけ動かした)は、戻すときも時刻に触れない ── 時刻として読めない字
     *   (時差つき `T10:00Z` 等)は走査に載らず `time` が `null` に見えるので、`time: null` を撃つと黙って消えてしまう。
     *   日付を外した回(after.date が null)は日付ごと消えているので、従来どおり時刻を添えて戻す。
     */
    const untouched = b === offer.before && offer.after.date !== null && offer.before.time === offer.after.time;
    return {
      action: {
        type: 'SET_ENTRY_DATE',
        lid: offer.target.lid,
        date: b.date,
        ...(untouched ? {} : { time: b.time }),
        // 🔴 期間・繰り返し・終日のある `date:` は、元の字をそのまま書き戻す(組み直さない)
        ...(b.date !== null && offer.before.raw !== undefined ? { raw: offer.before.raw } : {}),
      },
    };
  }
  // 🔴 戻す相手の行は「いま走査に見えている姿」── その原文を `openLine` に添える(#1087)。
  //    動かした後に行が替わっていれば、上の `undoVerdict` が先に断っている
  const openLine = shownCardLine(state, offer.target.lid, offer.target.line);
  if (openLine === null) return { refusal: SHOWN_LINE_LOST };
  return {
    action: {
      type: 'SET_TASK_DATE',
      lid: offer.target.lid,
      line: offer.target.line,
      openLine,
      date: b.date,
      time: b.time,
      timeEnd: b.timeEnd,
      until: b.until,
      // 🔴 終日の語も戻す(台帳 #344 の残り)。時刻を付けた動かしの後でも `終日` が戻る
      allDay: offer.restore?.allDay ?? b.allDay === true,
      // 🔴 繰り返しの規則ごと外した予定は、刻みも書き戻す(#1632)
      ...(offer.restore === undefined ? {} : { repeat: offer.restore.repeat }),
    },
  };
}
