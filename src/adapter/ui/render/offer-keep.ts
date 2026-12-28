/**
 * 🔴 **時間で消える「元に戻す」を、消える前に「メッセージ」の「直前の操作」へ控える口**(#2384・#2388 / Q-078・Q-079)。
 *
 * 画面の下の知らせの隣に数秒だけ出す押し口(ゴミ箱へ移した・題名を変えた・スタックを降ろした・目次で飛んだ・線で畳んだ)は、
 * それぞれの部品の時計(7 秒)で知らせを直接降ろす。「直前の操作」へ控えるのは浮き札の寿命の口(`main.ts` の `expire`)だけ
 * だったので、時計で消えた押し口は残らず、マニュアル(「消えた知らせにあった 元に戻す などのボタンが残ります」)と違った。
 *
 * - `setOfferKeeper` … `main.ts` が 1 度だけ、控え方(画面の下の押し口を `snapshotKeptActions` で写す)を渡す
 * - `keepOfferActions` … 各部品の時計が、知らせを降ろす**前**に呼ぶ
 * - `isKeptPress` … 押されたのが「直前の操作」の押し口か(各部品は、時間切れの後はこの時だけ控えた中身で戻す)
 *
 * ⚠ 時間切れの後に押されても、戻す前の確かめ(題名がまだ変えた字のままか・ゴミ箱にまだ在るか …)は今までと同じに通る ──
 *   その間に直した字を古い字で上書きしない。
 */
let keeper: (() => void) | null = null;

/** 控え方を渡す(`null` で外す。test は自分の控えを渡す)。 */
export function setOfferKeeper(fn: (() => void) | null): void {
  keeper = fn;
}

/** 降ろす前に控える。⚠ 控えに失敗しても、呼び側は知らせを時間で降ろす(ここで投げない)。 */
export function keepOfferActions(): void {
  try {
    keeper?.();
  } catch {
    /* 控えられなくても降ろす */
  }
}

/** 押されたのが「メッセージ」の「直前の操作」の押し口か。 */
export function isKeptPress(target: Element | null | undefined): boolean {
  return (target?.closest?.('[data-pkc-field="popover-kept-actions"]') ?? null) !== null;
}
