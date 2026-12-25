/**
 * 🔴 **2 ペインで「移す」を押した直後の「元に戻す」**(Gemini 裁定 = #1163 への依頼 62 の 4)。
 *
 * 移した直後に、画面の下の知らせの行へ「3 件を「会議」へ移しました」と、その隣の **元に戻す** を数秒出す
 * (置き場はゴミ箱へ移した直後・予定を動かした直後と同じ `status-undo`。新しい器を作らない ── 作りは `trash-undo.ts` と同じ)。
 *
 * ## 出し入れ
 *
 * | 場面 | 起きること |
 * |---|---|
 * | 移した(1 件でも動いた回) | 知らせと「元に戻す」を出す |
 * | 数秒経つ(`DUAL_MOVE_OFFER_MS`) | 知らせごと降ろす |
 * | 次の知らせが来た | 字が変わるので「元に戻す」だけ畳む(`status-open.ts` の作法) |
 * | 次に移した | 置き換わる(戻せるのは直前の 1 回) |
 * | 移した物が保存側に断られ、画面で元へ戻された | 知らせごと降ろし、画面の札からも取り下げる(エラーの行は残る。#2260 / #2317) |
 *
 * ## 戻し方
 *
 * 新しい書込経路は作らない。動いた物 1 件ごとに、動かす前の場所へ向けた `SET_ENTRY_PARENT` を撃つ(`binder.ts` の `undo-dual-move`)。
 * ⚠ 移した後に別の場所へ動かした物は戻さない(いまの場所が「移した先」の物だけ)。
 */
import type { Dispatcher } from '@adapter/state/dispatcher';
import { withdrawShownNotice } from './notice-withdraw';
import { watchRefusedWrite } from './refusal-watch';

/** 「元に戻す」を出しておく長さ(ms)。⚠ ゴミ箱の `TRASH_OFFER_MS` と同じ。 */
export const DUAL_MOVE_OFFER_MS = 7000;

/** 動いた 1 件。`from` / `to` は親フォルダの ID(`null` = ルート)。 */
export interface DualMove {
  readonly lid: string;
  readonly from: string | null;
  readonly to: string | null;
  /**
   * 🔴 **移す前に入っていたフォルダ全部**(台帳 #1852 G1 / 依頼 227 A)。1 つのノートは 2 つ以上のフォルダに同時に入れられ、
   * 移すと元のフォルダからは全部外れる ── 戻すときも全部へ戻す(`from` だけだと片方にしか戻らず、もう片方は黙って消えていた)。
   * 省略 / 空 = `from` だけ(従来どおり)。
   */
  readonly fromAll?: readonly string[];
  /**
   * 🔴 **移す前の並びの値**(台帳 #1852 N1 / 依頼 154 ②)。移したノートは移し先の末尾へ行くので、戻すときは移す前の位置へ戻す。
   * 省略 = 並びは戻さない(従来どおり)。
   */
  readonly entryOrder?: number;
}

interface Pending {
  readonly moves: readonly DualMove[];
  /**
   * 🔴 **コピーで作った物**(台帳 #1852 N1 / 依頼 97-5 A)。空でなければ「移した」ではなく「コピーした」直後の「元に戻す」で、
   * 押すと**作った複製をゴミ箱へ入れる**。⚠ `moves` と同時には持たない(1 手は移すかコピーかのどちらか)。
   */
  readonly created: readonly string[];
  readonly message: string;
  readonly dispatcher: Dispatcher;
  timer: ReturnType<typeof setTimeout> | null;
  /** 移した物が保存側に断られて戻されたかを見張る購読(#2260)。外すのは `clearDualMoveOffer`。 */
  unwatch?: () => void;
}

let pending: Pending | null = null;

/**
 * 持っている物を捨て、知らせがまだ載っていれば降ろす。
 * @param withdraw 🔴 断られて取り消した時だけ真(#2317)── 画面の札からも「移しました」を取り下げる。
 *   ⚠ 時間で降ろす時(7 秒)は偽のまま ── 札の字は札の寿命に任せる(今までどおり)。
 */
export function clearDualMoveOffer(withdraw = false): void {
  const p = pending;
  pending = null;
  if (p === null) return;
  if (p.timer !== null) clearTimeout(p.timer);
  p.unwatch?.();
  if (p.dispatcher.getState().notice === p.message)
    p.dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message: p.message });
  if (withdraw) withdrawShownNotice(p.message);
}

/** 画面の下の「元に戻す」を出してよいか(いま出ている知らせがこの 1 手の知らせそのものか)。 */
export function dualMoveUndoShown(shownLine: string): boolean {
  return pending !== null && pending.message === shownLine;
}

/** 持っている物(test の観測点)。 */
export function currentDualMoveOffer(): {
  readonly moves: readonly DualMove[];
  readonly created: readonly string[];
  readonly message: string;
} | null {
  return pending === null
    ? null
    : { moves: pending.moves, created: pending.created, message: pending.message };
}

/**
 * 移した直後に呼ぶ。⚠ 動いた件が 0 のときは出さない。
 * 知らせは `OP_NOTICE` で出す(メッセージ一覧にも積まれる)。
 */
export function offerDualMoveUndo(
  dispatcher: Dispatcher,
  moves: readonly DualMove[],
  message: string,
): void {
  if (moves.length === 0) return;
  const p: Pending = { moves, created: [], message, dispatcher, timer: null };
  begin(p);
  /**
   * 🔴 **保存側に断られて戻された移動の「移しました」と「元に戻す」は引っ込める**(#2260、外部レビュー Q-024)。
   * ⚠ 直す前は、断られて画面が元へ戻った後も「1 件を「B」へ移しました」が残り(エラーの行より長く)、
   *   「元に戻す」を押すと違う理由で断られた。移す前の居場所へ戻された物が 1 つでも出たら、この 1 手の知らせごと降ろす
   *   (エラーの行は残る ── 断られた理由はそちらが言う)。
   */
  if (pending === p) {
    /**
     * 戻された = 居場所が**移す前とそっくり同じ**に戻った(保存側の戻しは移す前の居場所をそのまま置き直す)。
     * ⚠ 移した後に**別の場所へ**動かした物は、戻されたとは読まない(「元に戻す」はほかの物を戻す ── 従来どおり)。
     */
    const reverted = (st: { relations: readonly { kind: string; toLid: string; fromLid: string }[] }, m: DualMove): boolean => {
      const origin = m.fromAll !== undefined && m.fromAll.length > 0 ? m.fromAll : m.from === null ? [] : [m.from];
      const now = st.relations.filter((r) => r.kind === 'structural' && r.toLid === m.lid).map((r) => r.fromLid);
      return now.length === origin.length && origin.every((x) => now.includes(x));
    };
    // 🔑 保存側の戻しは、居場所を戻した直後にエラーを出す(`store-effects.ts` の `REQUEST_SET_PARENT`)。
    //   エラーが 1 つ出た後に、移す前の居場所へ戻っている物が居れば、断られて戻された物と読む
    //   (エラー無しに自分で元の場所へ動かし直した物は「戻された」と読まない ── ほかの物の「元に戻す」は残す)
    const seq0 = dispatcher.getState().errorSeq;
    p.unwatch = dispatcher.onState((st) => {
      if (pending !== p || st.errorSeq === seq0) return;
      // 🔴 画面の札からも取り下げる(#2317)── 状態の `notice` を降ろすだけでは、札が自分で持つ字が 30 秒まで残った
      if (moves.some((m) => reverted(st, m))) clearDualMoveOffer(true);
    });
  }
}

/**
 * 🔴 **コピーした直後に呼ぶ**(依頼 97-5 A)。⚠ 作った物が 0 件のときは出さない。
 * 「移す」と同じ器・同じ数秒で、押すと作った複製をゴミ箱へ入れる(押し間違えて、複製を自分で探して消す手間をなくす)。
 */
export function offerDualCopyUndo(
  dispatcher: Dispatcher,
  created: readonly string[],
  message: string,
): void {
  if (created.length === 0) return;
  const p: Pending = { moves: [], created, message, dispatcher, timer: null };
  begin(p);
  /**
   * 🔴 **保存側に断られたコピーの「コピーしました」と「元に戻す」は引っ込める**(#2319)。
   * ⚠ 直す前は断られた後も残り、「元に戻す」を押すと書けていない複製をゴミ箱へ入れようとして
   *   「コピーした 1 件をゴミ箱へ入れました(ゴミ箱から戻せます)」と言った(ゴミ箱には何も無い。開発版の形の実ブラウザで確認)。
   */
  if (pending === p)
    p.unwatch = watchRefusedWrite(dispatcher, created, () => {
      if (pending === p) clearDualMoveOffer(true);
    });
}

function begin(p: Pending): void {
  clearDualMoveOffer();
  pending = p;
  p.timer = setTimeout(() => {
    if (pending === p) clearDualMoveOffer();
  }, DUAL_MOVE_OFFER_MS);
  p.dispatcher.dispatch({ type: 'OP_NOTICE', message: p.message });
}

/**
 * 「元に戻す」の本体。戻す対象(移した物 / コピーで作った物)を返し、持っている物を忘れる(撃つのは呼び側)。無ければ `null`。
 */
export function takeDualUndo(): {
  readonly moves: readonly DualMove[];
  readonly created: readonly string[];
} | null {
  const p = pending;
  if (p === null) return null;
  pending = null;
  if (p.timer !== null) clearTimeout(p.timer);
  p.unwatch?.();
  return { moves: p.moves, created: p.created };
}

/** 移した物だけを返す(従来の口)。⚠ コピーの回は空の配列。 */
export function takeDualMoveUndo(): readonly DualMove[] | null {
  return takeDualUndo()?.moves ?? null;
}
