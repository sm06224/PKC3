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
 * | まとめて移して一部だけ断られた | 断られていない分の知らせと「元に戻す」を、残りの時間だけ出し直す(#2325) |
 *
 * ## 戻し方
 *
 * 新しい書込経路は作らない。動いた物 1 件ごとに、動かす前の場所へ向けた `SET_ENTRY_PARENT` を撃つ(`binder.ts` の `undo-dual-move`)。
 * ⚠ 移した後に別の場所へ動かした物は戻さない(いまの場所が「移した先」の物だけ)。
 */
import type { Dispatcher } from '@adapter/state/dispatcher';
import { withdrawShownNotice } from './notice-withdraw';
import { noticeUnlessRefused, watchRefusedWrite } from './refusal-watch';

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
  /** 「元に戻す」を降ろす時刻(`Date.now()` の値)。一部だけ断られて出し直す時は、この時刻まで(#2325)。 */
  until: number;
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
  ms: number = DUAL_MOVE_OFFER_MS,
): void {
  if (moves.length === 0) return;
  const p: Pending = { moves, created: [], message, dispatcher, timer: null, until: 0 };
  begin(p, ms);
  /**
   * 🔴 **保存側に断られて戻された移動の「移しました」と「元に戻す」は引っ込める**(#2260、外部レビュー Q-024)。
   * ⚠ 直す前は、断られて画面が元へ戻った後も「1 件を「B」へ移しました」が残り(エラーの行より長く)、
   *   「元に戻す」を押すと違う理由で断られた。
   * 🔴 **まとめて移して一部だけ断られたら、断られていない分の「元に戻す」は残す**(#2325、外部レビュー Q-047)。
   * ⚠ 直す前は 1 つでも断られるとこの 1 手の知らせごと降ろしたので、移った分を戻す手が消え、1 件ずつ手で戻すしかなかった。
   *   断られていない分だけの知らせ(「2 件を「B」へ移しました(1 件は移せず、元の場所に戻しました)」)と「元に戻す」を、
   *   残りの時間だけ出し直す。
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
    // 🔑 保存側の戻しは、居場所を戻した直後にエラーを出し、どのノートの断りかを `errorAbout` に控える(`store-effects.ts` の
    //   `REQUEST_SET_PARENT`)。断りに入っていて、移す前の居場所へ戻っている物を「断られた物」と読む
    const lids = moves.map((m) => m.lid);
    const onRefused = (refusedLids: readonly string[]): void => {
      if (pending !== p) return;
      const st = dispatcher.getState();
      const refused = moves.filter((m) => refusedLids.includes(m.lid) && reverted(st, m));
      // 断りに入っていても居場所が戻っていなければ、この移動の断りではない(別の書込の断り)── 知らせはそのまま、見張りを張り直す
      if (refused.length === 0) {
        p.unwatch = watchRefusedWrite(dispatcher, lids, onRefused);
        return;
      }
      const rest = moves.filter((m) => !refused.includes(m));
      offerAgain(
        p,
        rest.length === 0
          ? null
          : () => offerDualMoveUndo(dispatcher, rest, partialMoveText(st, rest, refused.length), p.until - Date.now()),
      );
    };
    p.unwatch = watchRefusedWrite(dispatcher, lids, onRefused);
  }
}

/** 一部だけ断られた後の知らせ(#2325)。行き先が 1 つで名前が引ければ名前を言う。 */
function partialMoveText(
  st: { readonly entryMetas: ReadonlyMap<string, { readonly title: string }> },
  rest: readonly DualMove[],
  refused: number,
): string {
  const to = rest[0]?.to ?? null;
  const same = rest.every((m) => m.to === to);
  const name = !same ? '' : to === null ? 'ルート' : (st.entryMetas.get(to)?.title ?? '');
  const head = name === '' ? `${String(rest.length)} 件を移しました` : `${String(rest.length)} 件を「${name}」へ移しました`;
  return `${head}(${String(refused)} 件は移せず、元の場所に戻しました)`;
}

/**
 * 断られた後の後始末(#2325)。いまの知らせを札からも取り下げ、`again` があれば残りの時間で出し直す。
 * ⚠ 残りの時間が無ければ出し直さない(7 秒を延ばさない)。
 */
function offerAgain(p: Pending, again: (() => void) | null): void {
  clearDualMoveOffer(true);
  if (again !== null && p.until - Date.now() > 0) again();
}

/**
 * 🔴 **コピーした直後に呼ぶ**(依頼 97-5 A)。⚠ 作った物が 0 件のときは出さない。
 * 「移す」と同じ器・同じ数秒で、押すと作った複製をゴミ箱へ入れる(押し間違えて、複製を自分で探して消す手間をなくす)。
 */
export function offerDualCopyUndo(
  dispatcher: Dispatcher,
  created: readonly string[],
  message: string,
  ms: number = DUAL_MOVE_OFFER_MS,
): void {
  if (created.length === 0) return;
  const p: Pending = { moves: [], created, message, dispatcher, timer: null, until: 0 };
  begin(p, ms);
  /**
   * 🔴 **保存側に断られたコピーの「コピーしました」と「元に戻す」は引っ込める**(#2319)。
   * ⚠ 直す前は断られた後も残り、「元に戻す」を押すと書けていない複製をゴミ箱へ入れようとして
   *   「コピーした 1 件をゴミ箱へ入れました(ゴミ箱から戻せます)」と言った(ゴミ箱には何も無い。開発版の形の実ブラウザで確認)。
   * 🔴 一部だけ断られたら、書けた複製の「元に戻す」は残りの時間だけ出し直す(#2325)。
   */
  if (pending === p)
    p.unwatch = watchRefusedWrite(dispatcher, created, (refused) => {
      if (pending !== p) return;
      const rest = created.filter((l) => !refused.includes(l));
      offerAgain(
        p,
        rest.length === 0
          ? null
          : () =>
              offerDualCopyUndo(
                dispatcher,
                rest,
                `コピーした ${String(created.length)} 件のうち ${String(rest.length)} 件を保存しました(${String(created.length - rest.length)} 件は保存できませんでした)`,
                p.until - Date.now(),
              ),
      );
    });
}

function begin(p: Pending, ms: number): void {
  clearDualMoveOffer();
  pending = p;
  p.until = Date.now() + ms;
  p.timer = setTimeout(() => {
    if (pending !== p) return;
    // 🔴 7 秒で「元に戻す」は降ろすが、断りの見張りは札が消えるまで続ける(#2326、Q-024 の残り)── 断りが遅れて
    //    (2 枚目のタブで返事が 10 秒遅れた時など)届くと、直す前は「…しました」だけの札が残った
    const lids = p.moves.length > 0 ? p.moves.map((m) => m.lid) : p.created;
    noticeUnlessRefused(p.dispatcher, lids, p.message, () => {});
    clearDualMoveOffer();
  }, ms);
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
