/**
 * 🔴 **知らせの字の、切らない形**(#2403 / 外部レビュー Q-084)。
 *
 * 画面の下の知らせは 1 行に収めるため、題名を 24 字で切る(`rename-undo.ts` の `SHOW_MAX`)。直す前は、その切った字が
 * そのまま「メッセージ」の「直前の操作」にも写ったので、長い題名だと前の題名が読めず、打ち直す手がかりも無かった。
 *
 * - 知らせを出す側が、切った字と切らない字を対で置く(`rememberFullNoticeText`)。
 * - 「直前の操作」へ写す側(`snapshotKeptActions`)が、切った字を切らない字へ引き直す(`fullNoticeText`)。
 *
 * ⚠ 画面の下の知らせは今の短い字のまま(1 行が溢れない)。⚠ 詳細メッセージ画面と「最近のメッセージ」の伏せ字は
 *   ここでは変えない(題名を残さない作り。`message-log.ts` の `sanitizeMessageText`)。⚠ 器は小さく持つ(古い物から捨てる)。
 */

/** 持っておく対の数(古い物から捨てる)。 */
export const FULL_NOTICE_TEXT_LIMIT = 16;

const fulls = new Map<string, string>();

/** 切った字 `shown` の、切らない字 `full` を置く(同じなら何もしない)。 */
export function rememberFullNoticeText(shown: string, full: string): void {
  if (shown === full) return;
  fulls.delete(shown);
  fulls.set(shown, full);
  while (fulls.size > FULL_NOTICE_TEXT_LIMIT) {
    const oldest = fulls.keys().next().value;
    if (oldest === undefined) break;
    fulls.delete(oldest);
  }
}

/** 切った字の、切らない字(置いていなければ渡した字のまま)。 */
export function fullNoticeText(shown: string): string {
  return fulls.get(shown) ?? shown;
}

/** test の後始末。 */
export function resetFullNoticeTexts(): void {
  fulls.clear();
}
