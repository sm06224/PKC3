/**
 * 🔴 **データセットの名前のコメント**(#2115 Phase 1 / PR-3)── 表に名前を付ける 1 行の読み方の正本。
 *
 * - `<!-- dataset: 売上 -->` / `<!-- name=売上 -->`(HTML のコメント)
 * - `%% dataset: 売上 %%` / `%% name=売上 %%`(PKC-Markdown の隠しメモ)
 *
 * 読む側(`features/dataflow/note-datasets.ts`)と隠す側(`markdown-render.ts` の `stripComments`)が
 * **同じ 1 本**を使う ── 「名前として読むのに字が見えたまま」「隠したのに名前として読まない」を作らない。
 *
 * ⚠ 隠すのは**データセットの名前のコメント単独の行だけ**。描画は `html: false` のままで、ほかの HTML コメントや
 *   任意のタグは今までどおり字のまま出る(通さない)。
 * ⚠ pure module(markdown-render から import されるので、ここから markdown-render を import しない)。
 */

/** 名前のコメント 1 行(前後の空白は許す・語は大小を問わない)。⚠ 1 行で閉じる形だけ。 */
export const DATASET_LABEL_RE =
  /^\s*(?:<!--\s*(dataset\s*:|name\s*=)\s*(.*?)\s*-->|%%(?!%)\s*(dataset\s*:|name\s*=)\s*(.*?)\s*%%)\s*$/i;

/** HTML コメントの形の名前のコメント(引用の `>` の後ろでも)。 */
const HTML_LABEL_LINE_RE = /^((?:[ \t]*>)*)[ \t]*<!--\s*(?:dataset\s*:|name\s*=)[^\n]*?-->[ \t]*$/i;

/**
 * 🔴 **描画で隠す行か**(HTML コメントの形の名前のコメント単独の行)。
 * @returns 隠すなら、残す引用の前置き(`> ` 等。無ければ空文字)。隠さないなら `null`。
 * ⚠ 中身が `-->` を含む形(`<!-- name=a --> b -->`)は 1 行で閉じた後ろに字が在るので隠さない。
 */
export function hiddenDatasetLabelPrefix(line: string): string | null {
  const m = HTML_LABEL_LINE_RE.exec(line);
  if (m === null) return null;
  const rest = line.slice((m[1] ?? '').length);
  // 閉じが 2 つ以上 = 後ろに字が在る
  if (rest.indexOf('-->') !== rest.lastIndexOf('-->')) return null;
  return m[1] ?? '';
}
