
/**
 * 🔴 **取り込めない種類のファイルを選んだときの断り**(#1087)。
 *
 * - ⚠ **1 か所に置く** ── かつては同じ字が受理器 5 つに複製され、「.pptx は取り込み対象ではありません」と
 *   言っていた(pptx は「取り込む」から取り込める)。直すたびに 5 か所を揃える形にしない(§7)。
 * - ⚠ **「失敗」と言わない** ── 対象外のファイルは壊れていない。取り込みの外側の `catch` は
 *   `isImportRefusal` で見分けて、「取り込みに失敗しました: 」を前に付けない。
 * - ⚠ **内部の部品名を出さない**(`#pkc-meta` / `manifest.json` / format 名)── user には読めない。
 */
export const OFFICE_DOC_REFUSAL =
  'これは Word や Excel などの Office 文書なので、取り込めません。ノートに入れたいときは、添付で入れてください(PowerPoint は、名前が .pptx のファイルなら「取り込む」から取り込めます)';

// 🔴 PKC3 で書き出した閲覧用 HTML を選んだときも、ここに来る ── PKC2 の話だけだと「PKC3 のファイルなのに」と迷うので、
//    使える方法(バックアップ)を 1 行足す(依頼 341。Gemini 裁定 = B)。⚠ 判定に印は足さない(すでに書き出した物も同じ字になる)
export const NOT_PKC2_HTML_REFUSAL =
  'PKC2 の書き出しではない HTML なので、取り込めません。PKC2 の書き出し(HTML)を選んでください。PKC3 のバックアップは .pkc3-full.zip です。ウェブページなどは、添付で入れてください';

// 🔑 フォルダごと固めた Markdown(.md / .txt 入り)の zip は取り込める(2026-12-17)── ここへ来るのは、それも入っていない zip
export const NOT_PKC_ZIP_REFUSAL =
  'PKC の書き出しではない zip で、Markdown(.md)や .txt も入っていないので、取り込めません。画像などは、添付で入れてください。取り込めるのは PKC2 の書き出し(zip)・PKC3 のバックアップ(.pkc3-full.zip など)・旧版 PKC のテンプレート(template.yaml 入りの zip)・.md の入った zip です';

const REFUSALS: ReadonlySet<string> = new Set([OFFICE_DOC_REFUSAL, NOT_PKC2_HTML_REFUSAL, NOT_PKC_ZIP_REFUSAL]);

/** 例外の字が「対象外の断り」か(= 「失敗しました」を前に付けない)。 */
export function isImportRefusal(message: string): boolean {
  return REFUSALS.has(message);
}

/**
 * 🔴 **読めない形の zip の断り**(#1087)── 新しい版が作った zip(更新で直る)。
 *
 * - ⚠ PKC3 の Markdown の zip(`.md.zip`)はここへ来ない ── 2026-12-17 から、フォルダの形のまま取り込める
 *   (`import-markdown-zip.ts`)。
 * - 形式名は末尾の括弧に残す(問い合わせの手がかり)。
 */
export function unreadableZipMessage(fileName: string, format: string): string {
  return `「${fileName}」: この zip の中身は、このバージョンの PKC3 では取り込めない形式です。PKC3 を新しくしてから、もう一度お試しください(形式: ${format})`;
}
