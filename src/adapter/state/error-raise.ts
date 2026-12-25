/**
 * 🔴 **画面のエラーを置く 1 本**(#2259 段イ、外部レビュー Q-027)。
 *
 * エラーの字を置くたびに `errorSeq` を 1 つ進める ── 出す側(`main.ts` の `ErrorOccurrence`)は番号の進みで
 * 「新しい出来事」かを決めるので、**前と同じ字**の断りでも、もう一度押した回は出し直して記録に残せる。
 * ⚠ 直す前は `OP_FAILED` だけが番号を進め、reducer が `error` に直に字を置く所(約 100 か所)では
 *   同じ字の 2 回目が畳まれて、画面にもメッセージにも出なかった。
 * ⚠ `null`(エラーを消す)は番号を進めない。
 *
 * 使い方: `{ ...state, ...raised(state, '理由') }`
 */
export function raised(
  state: { readonly errorSeq: number },
  error: string | null,
): { error: string | null; errorSeq: number } {
  return { error, errorSeq: error === null ? state.errorSeq : state.errorSeq + 1 };
}
