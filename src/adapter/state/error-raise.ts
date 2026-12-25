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

/** 🔴 いま出ているエラーの控え(撃つ前に取る。#2259 段ウ)。 */
export interface ErrorMark {
  readonly error: string | null;
  readonly errorSeq: number;
}
export function errorMark(state: ErrorMark): ErrorMark {
  return { error: state.error, errorSeq: state.errorSeq };
}

/**
 * 🔴 **控えの後に新しいエラーが出たか**(#2259 段ウ、外部レビュー Q-027)。出ていればその字、無ければ `null`。
 * ⚠ 直す前は「字が控えと違うか」だけで見ていた ── **前と同じ字**の断りがもう一度出ても「失敗していない」と読み、
 *   汎用の字で上書きしたり、書けたものとして進んだりした。番号(`errorSeq`)が進んだかも見る。
 */
export function newErrorSince(state: ErrorMark, mark: ErrorMark): string | null {
  const e = state.error;
  if (e === null || e === '') return null;
  return state.errorSeq !== mark.errorSeq || e !== mark.error ? e : null;
}
