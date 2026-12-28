/**
 * 🔴 **題名を変えた直後の「元に戻す」**(Gemini 裁定 = #1163 への依頼 45 の 2、#1657。推薦 A)。
 *
 * 変えた直後に、画面の下の知らせの行へ「題名を「旧」から「新」に変えました」と、その隣の **元に戻す** を数秒出す
 * (置き場はゴミ箱へ移した直後・2 ペインで移した直後と同じ `status-undo`。新しい器を作らない ── 作りは `dual-move-undo.ts` と同じ)。
 *
 * ## 出し入れ
 *
 * | 場面 | 起きること |
 * |---|---|
 * | 題名が実際に変わった | 知らせと「元に戻す」を出す |
 * | 数秒経つ(`RENAME_OFFER_MS`) | 知らせごと降ろす |
 * | 次の知らせが来た | 字が変わるので「元に戻す」だけ畳む(`status-open.ts` の作法) |
 * | 次に変えた | 置き換わる(戻せるのは直前の 1 回) |
 * | 保存側に断られた | 知らせごと降ろし、画面の札からも取り下げる(赤い字は残る。#2319)|
 *
 * ## 戻し方
 *
 * 新しい書込経路は作らない。変える前の題名へ向けた `RENAME_ENTRY_TITLE` を 1 手撃つ(`binder.ts` の `undo-rename`)。
 * ⚠ 変えた後にさらに題名を変えていたら戻さない(いまの題名が「変えた後」の物だけ戻す)。
 * ⚠ 「変わったか」は撃つ前後の題名で見る ── 空白だけ・同じ題名・取り込み中の断りは reducer が持つので、ここに判定を書かない。
 */
import { keepOfferActions } from './offer-keep';
import { rememberFullNoticeText } from './notice-full-text';
import type { Dispatcher } from '@adapter/state/dispatcher';
import { withdrawShownNotice } from './notice-withdraw';
import { noticeUnlessRefused, watchRefusedWrite } from './refusal-watch';

/** 「元に戻す」を出しておく長さ(ms)。⚠ ゴミ箱の `TRASH_OFFER_MS` と同じ。 */
export const RENAME_OFFER_MS = 7000;

interface Pending {
  readonly lid: string;
  readonly from: string;
  readonly to: string;
  /** 添付はファイル名も題名に揃えて変えたので、戻すときも揃える。 */
  readonly withFile: boolean;
  readonly message: string;
  readonly dispatcher: Dispatcher;
  timer: ReturnType<typeof setTimeout> | null;
  /** 保存側の断りの見張り(#2319)。 */
  unwatch?: () => void;
}

let pending: Pending | null = null;
/**
 * 🔴 **時間で消えた後の控え**(#2388 / Q-079)── 時計で降ろす時に、押し口を「直前の操作」へ写し(`keepOfferActions`)、中身をここへ移す。
 *   「直前の操作」から押された時(`take…(true)`)だけ使う。次に出したら捨てる。
 */
let expired: Pending | null = null;

/** 知らせの中の題名の長さの上限(長い題名で 1 行が溢れない)。 */
const SHOW_MAX = 24;
const shorten = (s: string): string => (s.length > SHOW_MAX ? `${s.slice(0, SHOW_MAX)}…` : s);

/** 持っている物を捨て、知らせがまだ載っていれば降ろす。 */
export function clearRenameOffer(withdraw = false): void {
  const p = pending;
  pending = null;
  if (p === null) return;
  if (p.timer !== null) clearTimeout(p.timer);
  p.unwatch?.();
  if (p.dispatcher.getState().notice === p.message)
    p.dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message: p.message });
  // 🔴 断られた時だけ札からも取り下げる(#2319)
  if (withdraw) withdrawShownNotice(p.message);
}

/** 画面の下の「元に戻す」を出してよいか(いま出ている知らせがこの 1 手の知らせそのものか)。 */
export function renameUndoShown(shownLine: string): boolean {
  return pending !== null && pending.message === shownLine;
}

/** 持っている物(test の観測点)。 */
export function currentRenameOffer(): {
  readonly lid: string;
  readonly from: string;
  readonly to: string;
  readonly message: string;
} | null {
  return pending === null
    ? null
    : { lid: pending.lid, from: pending.from, to: pending.to, message: pending.message };
}

/**
 * 題名を変える 1 手(`run`)を撃ち、**実際に変わった回だけ**「元に戻す」を出す。
 * `run` は `RENAME_ENTRY_TITLE`(添付は続けて `SET_ATTACHMENT_NAME`)を撃つ関数。
 */
export function renameOfferingUndo(
  dispatcher: Dispatcher,
  lid: string,
  run: () => void,
  withFile = false,
): void {
  const from = dispatcher.getState().entryMetas.get(lid)?.title;
  run();
  const to = dispatcher.getState().entryMetas.get(lid)?.title;
  if (from === undefined || to === undefined || from === to) return;
  clearRenameOffer();
  const message = `題名を「${shorten(from)}」から「${shorten(to)}」に変えました`;
  // 🔴 「直前の操作」には題名を切らずに写す(#2403 / Q-084)── 画面の下の知らせは 24 字のまま
  rememberFullNoticeText(message, `題名を「${from}」から「${to}」に変えました`);
  const p: Pending = { lid, from, to, withFile, message, dispatcher, timer: null };
  pending = p;
  expired = null;
  p.timer = setTimeout(() => {
    if (pending !== p) return;
    // 🔴 7 秒で「元に戻す」は降ろすが、断りの見張りは札が消えるまで続ける(#2326、Q-024 の残り)── 断りが遅れて
    //    (2 枚目のタブで返事が 10 秒遅れた時など)届くと、直す前は「…しました」だけの札が残った
    noticeUnlessRefused(dispatcher, [p.lid], p.message, () => {});
    keepOfferActions();
    clearRenameOffer();
    expired = p;
  }, RENAME_OFFER_MS);
  // 🔴 保存側に断られたら「変えました」と「元に戻す」を引っ込める(#2319)── 画面の題名は新しいまま(再読み込みで戻る)なので、
  //   赤い字(「「新しい名前」に名前を変えられませんでした(再読み込みで元の名前に戻ります)」)だけを残す
  p.unwatch = watchRefusedWrite(dispatcher, [lid], () => {
    if (pending === p) clearRenameOffer(true);
  });
  dispatcher.dispatch({ type: 'OP_NOTICE', message });
}

/** 「元に戻す」の本体。戻す対象を返し、持っている物を忘れる(撃つのは呼び側)。無ければ `null`。 */
export function takeRenameUndo(kept = false): {
  readonly lid: string;
  readonly from: string;
  readonly to: string;
  readonly withFile: boolean;
} | null {
  if (pending === null && kept && expired !== null) {
    const e = expired;
    expired = null;
    pending = e;
  }
  const p = pending;
  if (p === null) return null;
  pending = null;
  if (p.timer !== null) clearTimeout(p.timer);
  p.unwatch?.();
  return { lid: p.lid, from: p.from, to: p.to, withFile: p.withFile };
}
