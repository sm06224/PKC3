/**
 * 🔴 **本文の埋め込み(` ```sql embed ` / ` ```embed ` / ` ```sql view= `)の直列の列**(#1223 / #2115 PR-3)。
 *
 * ⚠ 全体で 1 本 ── 前の 1 件が終わってから次を走らせる(本文が何枚あっても、枠が何個並んでいても、
 *   保存と同じ worker へ同時に積むのは 1 件だけ)。列は**落ちない**(失敗は呼び側へ返し、列は次へ進む)。
 */
let chain: Promise<unknown> = Promise.resolve();

/** 1 件を列の後ろへ並べる。 */
export function enqueueEmbedJob<T>(job: () => Promise<T>): Promise<T> {
  const p = chain.then(job);
  chain = p.then(
    () => undefined,
    () => undefined,
  );
  return p;
}
