/**
 * 🔴 **境目の線で畳んだ直後の「○○を戻す」**(#2380 / 外部レビュー Q-078)。
 *
 * 境目の線を押し間違えたり引きすぎたりして右の情報ペイン(または一覧・追記欄)を畳むと、何が起きたか、どこから戻すかが
 * 分からなかった ── 左右の境目は、畳んだ後も常に出る目印を持たない(user 指示 2026-11-22「目立ちすぎ」。`app.css` の
 * `pane-grip` の注記)。
 * 🔑 だから**常に出る目印は足さない**。線で畳んだ直後にだけ、画面の下の知らせの行へ「情報ペインを折りたたみました」と、
 *   その隣の **情報ペインを戻す** を数秒出す(置き場はゴミ箱へ移した直後と同じ `status-undo`。作りは `stack-undo.ts` と同じ)。
 * ⚠ 「…」の一覧・ショートカットキー・「操作を探す」から畳んだ時は出さない(畳むと決めて押した人に知らせを足さない)。
 *
 * ## 出し入れ
 *
 * | 場面 | 起きること |
 * |---|---|
 * | 境目の線を押して畳んだ / 線を引いて畳んだ | 知らせと「○○を戻す」を出す |
 * | 数秒経つ(`PANE_FOLD_OFFER_MS`) | 押し口を「メッセージ」の「直前の操作」へ控えてから、知らせごと降ろす(`setPaneFoldKeeper`) |
 * | 次の知らせが来た | 字が変わるので押し口だけ畳む(`status-open.ts` の作法) |
 * | 自分で戻した | 押し口は残っていても、押すと「もう出ています」で何もしない(畳み直さない) |
 */
import type { Dispatcher } from '@adapter/state/dispatcher';
import { PANE_LABELS, type PaneId } from '@features/pane-visibility';

/** 「○○を戻す」を出しておく長さ(ms)。⚠ ゴミ箱の `TRASH_OFFER_MS` と同じ。 */
export const PANE_FOLD_OFFER_MS = 7000;

interface Pending {
  readonly pane: PaneId;
  readonly message: string;
  readonly dispatcher: Dispatcher;
  timer: ReturnType<typeof setTimeout> | null;
}

let pending: Pending | null = null;

/**
 * 🔴 **時間で降ろす前に、押し口を「直前の操作」へ控える口**(#2384 / Q-078 の直し残し)。
 * ⚠ 直す前は、この部品の時計が知らせを直接降ろしていたので、浮き札の寿命の口(`main.ts` の `expire`。控えてから降ろす)を
 *   通らず、7 秒で消えた「○○を戻す」が「直前の操作」に残らなかった(お知らせの字と違った。開発版の画面で 1 回)。
 * 控える中身は `main.ts` が持つ(画面の下の押し口を `snapshotKeptActions` で写す)── ここは呼ぶ時だけを決める。
 */
let keeper: (() => void) | null = null;

/** `main.ts` が 1 度だけ渡す(test は自分の控えを渡す)。`null` で外す。 */
export function setPaneFoldKeeper(fn: (() => void) | null): void {
  keeper = fn;
}

/** ペインの呼び名(知らせ・押し口の字)。 */
export function paneFoldName(pane: PaneId): string {
  return pane === 'append' ? PANE_LABELS[pane] : `${PANE_LABELS[pane]}ペイン`;
}

/** 押し口の字。⚠ 「戻す」だけにしない(書きかけの知らせの「戻す」と区別が付かない)。 */
export function paneRestoreLabel(pane: PaneId): string {
  return `${paneFoldName(pane)}を戻す`;
}

/** 持っている物を捨て、知らせがまだ載っていれば降ろす。 */
export function clearPaneFoldOffer(): void {
  const p = pending;
  pending = null;
  if (p === null) return;
  if (p.timer !== null) clearTimeout(p.timer);
  if (p.dispatcher.getState().notice === p.message) p.dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message: p.message });
}

/** 画面の下の「○○を戻す」を出す物(いま出ている知らせがこの 1 手の知らせそのものの時だけ)。 */
export function paneFoldShown(shownLine: string): PaneId | null {
  return pending !== null && pending.message === shownLine ? pending.pane : null;
}

/** 持っている物(test の観測点)。 */
export function currentPaneFoldOffer(): { readonly pane: PaneId; readonly message: string } | null {
  return pending === null ? null : { pane: pending.pane, message: pending.message };
}

/** 境目の線で畳んだ直後に呼ぶ。知らせは `OP_NOTICE` で出す(メッセージ一覧にも積まれる)。 */
export function offerPaneRestore(dispatcher: Dispatcher, pane: PaneId): void {
  clearPaneFoldOffer();
  const message = `${paneFoldName(pane)}を折りたたみました(境目の線を押すと戻ります)`;
  const p: Pending = { pane, message, dispatcher, timer: null };
  pending = p;
  p.timer = setTimeout(() => {
    if (pending !== p) return;
    // 🔴 降ろす**前**に控える(降ろした後は押し口が畳まれて写せない)。控えに失敗しても降ろすのは止めない
    try {
      keeper?.();
    } catch {
      /* 控えられなくても、知らせは時間で降ろす */
    }
    clearPaneFoldOffer();
  }, PANE_FOLD_OFFER_MS);
  dispatcher.dispatch({ type: 'OP_NOTICE', message });
}

/** 「○○を戻す」の本体が呼ぶ。持っている物を忘れる(戻すのは呼び側)。 */
export function takePaneFoldOffer(): PaneId | null {
  const p = pending;
  if (p === null) return null;
  pending = null;
  if (p.timer !== null) clearTimeout(p.timer);
  return p.pane;
}
