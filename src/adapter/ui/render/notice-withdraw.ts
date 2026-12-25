/**
 * 🔴 **言い終えた「…しました」を、画面の札から取り下げる口**(#2317、外部レビュー Q-024 の直し残し)。
 *
 * 画面の下の札(`status-lifetime.ts` の `createStatusNotices`)は、出した知らせの字を**自分で持つ**
 * (アプリの状態の `notice` を降ろしても、札の字は自分の寿命まで残る)。⚠ #2260 の直しは状態の `notice` と
 * 「元に戻す」だけを降ろしたので、保存側に断られた移動の「1 件を「B」へ移しました」が、赤い字(10 秒)より長く
 * 30 秒まで札に残り、後から目をやった人には移せたように見えた(開発版の実ブラウザで再現: 11.5〜25 秒で「移しました」だけの札)。
 *
 * 🔑 取り下げるのは**断られて取り消した時だけ**。時間で降ろす(`NOTICE_EXPIRED`)のは今までどおり札の寿命に任せる
 * (ゴミ箱の知らせは「元に戻す」が 7 秒で消えた後も、戻す場所を言うために字を残す ── `trash-undo.ts`)。
 * ⚠ 札がいま**その字を出している時だけ**消す(別の知らせに替わっていたら触らない)。持ち主の札は `main.ts` が 1 つだけ繋ぐ。
 */
let withdrawer: ((text: string) => void) | null = null;

/** 札の持ち主が繋ぐ(`main.ts`)。`null` で外す。 */
export function setNoticeWithdrawer(fn: ((text: string) => void) | null): void {
  withdrawer = fn;
}

/** 断られて取り消した操作の知らせを、札から取り下げる(繋がっていなければ何もしない)。 */
export function withdrawShownNotice(text: string): void {
  withdrawer?.(text);
}
