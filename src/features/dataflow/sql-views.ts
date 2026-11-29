/**
 * 🔴 **SQL の仮想ビューの定義を読む**(#2115 Phase 1 / PR-2)。
 *
 * ````
 * ```sql view=地域別
 * SELECT 地域, sum(金額) AS 合計 FROM 売上 GROUP BY 地域
 * ```
 * ````
 *
 * と書くと、同じノートの別の SQL から `SELECT * FROM 地域別` で引ける名前になる(評価は PR-3 の adapter 層)。
 *
 * ## 綴り(語は大小を問わない・語順は先頭の `sql` だけ固定)
 *
 * | 見出し | 読み |
 * |---|---|
 * | ` ```sql view=名前 ` | ビューの定義(本文には SQL の字だけ) |
 * | ` ```sql view=名前 embed ` / ` ```sql embed view=名前 ` | 定義 + 結果の表も本文に出す |
 * | ` ```sql ` / ` ```sql embed ` | ⚠ **ここは何もしない**(`null`)── 既存の色づけ / 埋め込みのまま |
 *
 * 🔑 本文の描き方(PR-3)── ` ```sql view=x ` はコード枠の下に**ビューの状態の枠**(既定は畳んで件数だけ)、
 *   ` ```sql view=x embed ` / ` ```sql embed view=x `(語順どちらでも)は同じ枠を**最初から開いて**結果の表を出す。
 *   ⚠ `view=` の在る見出しは、`embed` が 2 語目でも主 DB への埋め込み(`isSqlEmbedInfo`)には**しない**
 *   (ノートの中だけの隔離した `:memory:` で評価する)。
 *
 * ## 中身は読み取り専用の門を必ず通す
 *
 * `checkReadOnlySql`(SQL を打つ面・` ```sql embed ` と同じ 1 本)を通らない SQL(DDL / DML / 複数文)は
 * ビューにしない。理由は `why` のまま診断に出す。
 *
 * ⚠ pure module。
 */
import {
  csvTableNameWhy,
  fenceText,
} from '@features/query/csv-tables';
import { checkReadOnlySql, stripSqlNoise } from '@features/query/sql-guard';
import { fenceInfo, quoteLead, splitLines } from '@features/markdown/source-blocks';
import { fencesBelowFrontmatter } from '@features/markdown/table-convert';
import { parseSqlViewInfo } from '@features/markdown/sql-embed';
import { NameBook } from './names';
import type { DataflowDiagnostic, NoteSqlViewDef } from './types';

/**
 * 🔑 見出しの読み(`parseSqlViewInfo`)は描く側(`markdown-render.ts`)も読むので、features/markdown に置いた 1 本
 * (`@features/markdown/sql-embed`)をそのまま使う(読み方を 2 本にしない・描画の束から dataflow を import しない)。
 */
export { parseSqlViewInfo, type SqlViewInfo } from '@features/markdown/sql-embed';

/**
 * 末尾の `;` を落とす(注釈や文字列の中の `;` は触らない)。⚠ 門は末尾の `;` を許すが、
 * ビューは別の SQL の中に組み込まれるので、末尾の区切りは要らない。
 */
function dropTrailingSemicolon(sql: string): string {
  const mask = stripSqlNoise(sql).trimEnd();
  if (!mask.endsWith(';')) return sql;
  return (sql.slice(0, mask.length - 1) + sql.slice(mask.length)).trim();
}

export interface NoteSqlViewExtraction {
  /** 有効なビューの定義(定義順)。 */
  readonly views: readonly NoteSqlViewDef[];
  readonly diagnostics: readonly DataflowDiagnostic[];
}

/**
 * 🔴 **本文からビューの定義を全部拾う**。
 * @param taken 先に名乗った名前(このノートのデータセット)。⚠ 同じ名前のビューは断る(データセットが先)。
 */
export function extractNoteSqlViews(body: string, taken: Iterable<string> = []): NoteSqlViewExtraction {
  const lines = splitLines(body);
  const takenBook = new NameBook();
  for (const t of taken) takenBook.claim(t);
  const book = new NameBook();
  const views: NoteSqlViewDef[] = [];
  const diagnostics: DataflowDiagnostic[] = [];
  for (const span of fencesBelowFrontmatter(body)) {
    const openRaw = lines[span.start] ?? '';
    const openLead = quoteLead(openRaw, span.quote);
    const info = parseSqlViewInfo(fenceInfo(openLead === null ? openRaw : openRaw.slice(openLead)));
    if (info === null) continue;
    const { name, embed } = info;
    const line = span.start;
    const why = csvTableNameWhy(name);
    if (why !== '') {
      diagnostics.push({ kind: 'invalid-name', name, line, why });
      continue;
    }
    const dataset = takenBook.owner(name);
    if (dataset !== undefined) {
      diagnostics.push({
        kind: 'duplicate-name',
        name,
        line,
        why: `ビューの名前「${name}」は、このノートのデータセット「${dataset}」と同じです。別の名前にしてください`,
      });
      continue;
    }
    const earlier = book.owner(name);
    if (earlier !== undefined) {
      diagnostics.push({
        kind: 'duplicate-name',
        name,
        line,
        why: `ビューの名前「${name}」はこのノートで既に使われています(「${earlier}」)。後の方は使いません。別の名前にしてください`,
      });
      continue;
    }
    const check = checkReadOnlySql(fenceText(lines, span));
    if (!check.ok) {
      diagnostics.push({ kind: 'not-read-only', name, line, why: `ビュー「${name}」の SQL は使えません: ${check.why}` });
      continue;
    }
    book.claim(name);
    views.push({ name, line, sql: dropTrailingSemicolon(check.sql.trim()), embed });
  }
  return { views, diagnostics };
}
