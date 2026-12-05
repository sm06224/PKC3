/**
 * 🔴 **本文に SQL の答えを埋め込む**(#1223。Gemini 裁定 2026-10-01)。
 *
 * ````
 * ```sql embed
 * SELECT 地域, sum(金額) FROM 売上 GROUP BY 地域
 * ```
 * ````
 *
 * と書くと、**そのコード枠の下に答えの表**が出る。
 *
 * ## 綴り(Q1 = B)
 *
 * 見出しの**後ろに語を足す**(`csv name=売上` と同じ形)。🔑 今の ` ```sql ` は
 * **1 バイトも変えない** ── だから `sql` を fence の登録(`RENDERABLE_FENCE_LANGS`)へ
 * 足さない(足すと `-render` / `-norender` の接尾辞や切替の ‹/› まで受けてしまい、
 * 今の色づけだけの囲みが別物になる)。
 *
 * ## 相手は**この PKC のノート(sqlite)だけ**で、**読むだけ**
 *
 * 引く口は SQL を打つ面と**同じ**(`runReadOnlySql`)で、字の門(`sql-guard.ts`)と
 * `PRAGMA query_only` の両方を通る。⚠ DuckDB は含めない(「使うときだけ載せる」裁定に
 * 当たる)。
 *
 * ## ⚠ ここは features 層 ── 引かない
 *
 * ここが持つのは**綴りの判定・上限の数・答えの表の組み立て**だけ。引くのは adapter
 * (`sql-embed-hydrate.ts`)で、書き出しの焼き込み(`bakeSqlEmbeds`)も同じ答えの形を使う。
 */

/** 器の印。⚠ 描く側(`markdown-render.ts`)・埋める側・書き出し・コピーが**同じ綴りを読む**。 */
export const SQL_EMBED_ATTR = 'data-pkc-sql-embed';
/** 原文の SQL(属性にエスケープして持つ)。⚠ 器だけを見て引けるように。 */
export const SQL_EMBED_SRC_ATTR = 'data-pkc-sql-embed-src';
/** 「さらに N 行」の押し所の `data-pkc-field`。 */
export const SQL_EMBED_MORE_FIELD = 'sql-embed-more';
/** 答えの下の注記(行が無い / 打ち切り / 引けなかった)の `data-pkc-field`。 */
export const SQL_EMBED_NOTE_FIELD = 'sql-embed-note';
/**
 * 🔴 **2 列の下見の答えに添える 1 行**(#1254 §1)。下見は**編集に入った時点の保存済みの本文**で
 * 引くので、打っている最中の SQL の答えではない ── 画面に在る SQL の字と食い違って見えるのを、
 * 「保存したときの結果」と言って先に断る。⚠ 読む面(保存済みを見ている)には添えない。
 * ⚠ 引けなかった 1 行(`sql-embed-note`)とは**別の field** ── 注記を数える検査に混ざらない。
 */
export const SQL_EMBED_SAVED_FIELD = 'sql-embed-saved';
export const SQL_EMBED_SAVED_TEXT = '保存したときの結果';

/**
 * 🔴 **閲覧用の上限は、SQL を打つ面と別に、小さく持つ**(Q4 = 200 行)。
 *
 * ⚠ **測って決める数ではなく、2026-10-02 の初期値**である(測ったら直す)。
 * ⚠ SQL を打つ面の上限(`store-effects.ts` の `SQL_MAX_*` = 20 万行 / 20 万歩 / 8 秒)は
 *   **調べる人が自分で押す**ための数で、**本文を開くたびに走る**この埋め込みには大きすぎる。
 *   本文を開いただけで 8 秒止まる / 20 万行を詰めると、**保存を待たせる**
 *   (同じ worker・同じ接続で走る)。
 */
/** 画面に出す行数(超えたら「さらに N 行」で次の 200)。 */
export const SQL_EMBED_PAGE_ROWS = 200;
/**
 * 1 回の問い合わせで受け取る行数の天井。⚠ 「さらに N 行」の**材料**であって、
 * 画面に出す数ではない(5 ページぶん)。これを超えたら打ち切り、そう言う。
 */
export const SQL_EMBED_FETCH_ROWS = 1000;

/** 打ち切ったときの案内(画面だけ。Gemini 依頼 63-3)。 */
export const SQL_EMBED_TRUNCATED_HINT = '。全部は SQL で調べる画面か、ノートへ書き出すと見られます';
/**
 * 引けなかったときの案内(画面だけ。Gemini 依頼 63-4)。
 * 🔴 キーの綴りは**呼び手が渡す**(#1087 K5)── 固定の `Alt + 7` は、割当を変えた人にも Mac(⌥)にも外れる。
 *   `view-sql` のいまの割当は描く側(`sql-embed-hydrate.ts`)が `chordHint` で引く。渡されなければキーは言わない。
 */
export function sqlEmbedFailedHint(keyHint: string | null = null): string {
  return keyHint === null ? '。SQL で調べる画面で試せます' : `。SQL で調べる画面(${keyHint})で試せます`;
}
/**
 * 時間の天井(ms)。⚠ 別窓(follower)は本体タブへの依頼を 10 秒で諦める
 * (`SQL_MAX_MS` の注記)── それより**ずっと手前**で止める。
 */
export const SQL_EMBED_MAX_MS = 2000;
/**
 * 歩数の天井。⚠ SQL を打つ面(`store-effects.ts` の `SQL_MAX_STEPS` = 20 万)の
 * **1/10**(門は `tests/adapter/sql-embed-hydrate.test.ts` が両方を読んで突き合わせる)。
 */
export const SQL_EMBED_MAX_STEPS = 20_000;

/**
 * 🔴 **升をノートへのリンクにする印**(#1966 4-2 ── 既製の表 ` ```embed ` の行から、そのノートへ行く)。
 * `col` 列目の字を `entry:<lid>` のリンクにする。`find` があれば、開いたノートでその字を塗って送る
 * (「探す」から来たときと同じ帯 ── 未完了の項目の行へ行ける)。
 */
export interface SqlEmbedRowLink {
  readonly col: number;
  readonly lid: string;
  readonly find?: string;
}

/** 答え。⚠ `runReadOnlySql` が返す形のうち、表に要る所だけ(`ms` は使わない)。 */
export interface SqlEmbedAnswer {
  readonly columns: readonly string[];
  readonly rows: ReadonlyArray<ReadonlyArray<string | number | null>>;
  /** 受け取る天井(`SQL_EMBED_FETCH_ROWS`)で切ったか。 */
  readonly truncated: boolean;
  /** 行ごとのリンク(既製の表だけ。SQL の答えには無い)。⚠ `rows` と同じ並び。 */
  readonly links?: ReadonlyArray<ReadonlyArray<SqlEmbedRowLink>>;
  /** 表の上に出す名前(既製の表だけ)。⚠ 在れば表の上に名前の行を置く(画面では「更新」も)。 */
  readonly title?: string;
}

/**
 * 🔴 **既製の表(` ```embed `)の器の字の頭**(#1966 4-2)。器は `sql embed` と同じ物で、中の字がこれで始まれば
 * SQL ではなく既製の表を作る。⚠ `@` で始まる字は SQL の字の門が通さない ── `sql embed` の枠と取り違えない。
 * 読み方は `embed-view.ts`。
 */
export const EMBED_VIEW_PREFIX = '@pkc-view ';

/**
 * 既製の表の名前(画面の案内・検査・SQL の字の門が読む ── #2173)。
 * ⚠ 正本はここ 1 か所。`embed-view.ts` は再輸出するだけ(字の門 `sql-guard.ts` が予定表の読み方を引き込まないよう、軽いこの module に置く)。
 */
export const EMBED_VIEW_NAMES = ['open-tasks', 'recent', 'smart'] as const;

/** 器の字が既製の表か。 */
export function isEmbedViewSource(src: string): boolean {
  return src.startsWith(EMBED_VIEW_PREFIX);
}

/**
 * ` ```embed ` の見出しか(先頭語が `embed`。大小は問わない)。
 * ⚠ `sql embed` とは**語順が逆**なので重ならない(あちらは先頭語が `sql`)。
 * ⚠ 描く側(`markdown-render.ts`)が読むので、予定表の読み方を持つ `embed-view.ts` ではなくここに置く
 *   (描画の束へ予定表の規則を持ち込まない)。
 */
export function isEmbedViewInfo(info: string | null | undefined): boolean {
  if (!info) return false;
  return info.trim().split(/\s+/)[0]?.toLowerCase() === 'embed';
}

/** 器に入れる字(見出しの `embed` の後ろをそのまま運ぶ ── 読むのは引く側の `parseEmbedView` 1 本)。 */
export function embedViewSource(infoAfterEmbed: string): string {
  return `${EMBED_VIEW_PREFIX}${infoAfterEmbed.trim()}`;
}

/** 既製の表の上の名前の行の `data-pkc-field`(#1966 4-2)。 */
export const EMBED_VIEW_HEAD_FIELD = 'embed-view-head';
/** 既製の表の「更新」ボタンの `data-pkc-field`(#1966 4-2)。 */
export const EMBED_VIEW_REFRESH_FIELD = 'embed-view-refresh';
/** 開いたノートで塗る字(行のリンクが運ぶ)。 */
export const EMBED_VIEW_FIND_ATTR = 'data-pkc-embed-find';

/**
 * ` ```sql embed ` の見出しか。
 *
 * - **先頭語が `sql`、2 語目が `embed`**(語の区切りは空白 1 つ以上、大小は問わない)
 * - ⚠ `sql:embed` / `sql-embed` / `embed sql` は**そうではない**(先頭語は言語名。
 *   `csv name=` の読み方と同じで、語順は動かさない)
 * - ⚠ 3 語目以降は見ない(将来 `limit=` 等を足せる余地。いまは無視する)
 */
export function isSqlEmbedInfo(info: string | null | undefined): boolean {
  if (!info) return false;
  const words = info.trim().split(/\s+/);
  // 🔴 `view=` の在る見出しはノート内の仮想ビュー(#2115 PR-3)── 主 DB への埋め込みにはしない
  if (parseSqlViewInfo(info) !== null) return false;
  return words[0]?.toLowerCase() === 'sql' && words[1]?.toLowerCase() === 'embed';
}

/** 見出しの `view=` の前置き。 */
const VIEW_PREFIX = 'view=';

/** ビューの見出しの読み(#2115)。 */
export interface SqlViewInfo {
  /** 書かれたままの名前(使えるかは見ない ── 断る理由を言うため)。 */
  readonly name: string;
  readonly embed: boolean;
}

/**
 * 囲みの見出しがノート内の SQL の仮想ビューの定義か(#2115)。
 * @returns 先頭語が `sql` で、2 語目以降に `view=` があれば読み。無ければ `null`(既存の ` ```sql ` には触れない)。
 * ⚠ `view=` が 2 つあれば先の方を読む。`embed` は語順を問わない(` ```sql view=x embed ` / ` ```sql embed view=x `)。
 */
export function parseSqlViewInfo(info: string | null | undefined): SqlViewInfo | null {
  if (typeof info !== 'string') return null;
  const words = info.trim().split(/\s+/);
  if (words[0]?.toLowerCase() !== 'sql') return null;
  const rest = words.slice(1);
  const view = rest.find((w) => w.toLowerCase().startsWith(VIEW_PREFIX));
  if (view === undefined) return null;
  return {
    name: view.slice(VIEW_PREFIX.length),
    embed: rest.some((w) => w.toLowerCase() === 'embed'),
  };
}

/** 🔴 ノート内の仮想ビューの枠の印(値 = ビューの名前。#2115 PR-3)。 */
export const SQL_VIEW_ATTR = 'data-pkc-sql-view';
/** 最初から結果の表を開いて出す枠(` ```sql view=x embed `)。 */
export const SQL_VIEW_OPEN_ATTR = 'data-pkc-sql-view-open';
/** 「結果表を見る / 閉じる」の押し所の `data-pkc-field`。 */
export const SQL_VIEW_TOGGLE_FIELD = 'sql-view-toggle';
/** 状態の 1 行(名前・依存元・件数)の `data-pkc-field`。 */
export const SQL_VIEW_STATUS_FIELD = 'sql-view-status';
/** 評価できなかった理由の 1 行の `data-pkc-field`。 */
export const SQL_VIEW_ERROR_FIELD = 'sql-view-error';
/** 結果の表の器の `data-pkc-field`。 */
export const SQL_VIEW_TABLE_FIELD = 'sql-view-table';

/**
 * 仮想ビューの枠(描くときに置く物)。⚠ **中身は空** ── 評価して埋めるのは adapter(`sql-embed-hydrate.ts`)。
 * 🔑 `markdown-render.ts` はこれを**コード枠の末尾**に足す(枠そのものは ` ```sql ` と同じ)。
 */
export function sqlViewHostHtml(name: string, open: boolean): string {
  return `<div ${SQL_VIEW_ATTR}="${escapeSqlEmbedHtml(name)}"${open ? ` ${SQL_VIEW_OPEN_ATTR}="1"` : ''}></div>`;
}

/** 仮想ビューの状態の 1 行の字(`売上比較 ← 売上, 目標 · 12 行 × 4 列`)。 */
export function sqlViewStatusText(
  name: string,
  deps: readonly string[],
  answer: {
    readonly columns: readonly string[];
    readonly rows: readonly unknown[];
    readonly truncated: boolean;
    /** 🔴 `'duckdb'` のときだけ末尾に「· DuckDB」(v4.2 PR-7)。SQLite の字は 1 文字も変えない。 */
    readonly engine?: 'sqlite' | 'duckdb';
  } | null,
): string {
  const from = deps.length === 0 ? '' : ` ← ${deps.join(', ')}`;
  if (answer === null) return `ビュー ${name}${from}`;
  const rows = `${String(answer.rows.length)}${answer.truncated ? ' 行以上' : ' 行'}`;
  const engine = answer.engine === 'duckdb' ? ' · DuckDB' : '';
  return `ビュー ${name}${from} · ${rows} × ${String(answer.columns.length)} 列${engine}`;
}

/** HTML の字を逃がす。⚠ `markdown-render.ts` の `md.utils.escapeHtml` と同じ 4 つ。 */
export function escapeSqlEmbedHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 上の逆。⚠ 器の属性から原文を戻すときだけ使う(この 4 つ以外は出てこない)。 */
export function unescapeSqlEmbedHtml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/**
 * 🔴 **既製の表の上の 1 行**(名前 + 画面では「更新」)。⚠ 書き出しには「更新」を出さない(受け手が無い)。
 */
export function embedViewHeadHtml(title: string, interactive: boolean): string {
  const btn = interactive
    ? `<button type="button" data-pkc-field="${EMBED_VIEW_REFRESH_FIELD}" title="この表をいまの内容で作り直します">更新</button>`
    : '';
  return `<div data-pkc-field="${EMBED_VIEW_HEAD_FIELD}"><span>${escapeSqlEmbedHtml(title)}</span>${btn}</div>`;
}

/** 表の値を字にする。⚠ `null` と空文字を**見分けられる**ようにする(SQL を打つ面と同じ)。 */
export function sqlCellText(v: string | number | null): string {
  return v === null ? '(なし)' : String(v);
}

/**
 * 器の HTML(描くときに置く物)。⚠ **中身は空** ── 答えは埋める側が入れる。
 * 🔑 `markdown-render.ts` はこれを**コード枠の末尾**に足す(枠そのものは ` ```sql ` と
 * 1 バイトも違わない ── 差はこの 1 要素だけ)。
 */
export function sqlEmbedHostHtml(sql: string): string {
  return `<div ${SQL_EMBED_ATTR} ${SQL_EMBED_SRC_ATTR}="${escapeSqlEmbedHtml(sql)}"></div>`;
}

/**
 * 答えを HTML にする。
 *
 * ⚠ **中身は全部エスケープする**(`textContent` と同じ安全 ── 呼び側は `innerHTML` に入れる)。
 * @param shown 出す行数(先頭から)
 * @param interactive 画面のとき `true`(「さらに N 行」を押し所にする)/
 *   書き出しは `false`(押せない字の注記にする ── 閲覧側に受け手が居ない)
 */
export function sqlEmbedAnswerHtml(
  answer: SqlEmbedAnswer,
  shown: number,
  interactive: boolean,
): string {
  const note = (text: string): string =>
    `<p data-pkc-field="${SQL_EMBED_NOTE_FIELD}">${escapeSqlEmbedHtml(text)}</p>`;
  const top = answer.title === undefined ? '' : embedViewHeadHtml(answer.title, interactive);
  if (answer.rows.length === 0) {
    return top + note('該当する行はありません');
  }
  const head = answer.columns.map((c) => `<th>${escapeSqlEmbedHtml(c)}</th>`).join('');
  /**
   * 🔑 リンクは本文の `[字](entry:<lid>)` と**同じ形**(`navigate-entry-ref` + `data-pkc-entry-ref`)──
   *   開く受け手・書き出しの書き換え(`entry:` のリンク)を 2 つ作らない。
   */
  const cell = (v: string | number | null, link: SqlEmbedRowLink | undefined): string => {
    const text = escapeSqlEmbedHtml(sqlCellText(v));
    if (link === undefined) return text;
    const ref = escapeSqlEmbedHtml(`entry:${link.lid}`);
    const find =
      interactive && link.find !== undefined && link.find !== ''
        ? ` ${EMBED_VIEW_FIND_ATTR}="${escapeSqlEmbedHtml(link.find)}"`
        : '';
    return `<a href="${ref}" data-pkc-action="navigate-entry-ref" data-pkc-entry-ref="${ref}"${find}>${text}</a>`;
  };
  const rows = answer.rows
    .slice(0, shown)
    .map((r, i) => {
      const links = answer.links?.[i] ?? [];
      return `<tr>${r.map((v, c) => `<td>${cell(v, links.find((l) => l.col === c))}</td>`).join('')}</tr>`;
    })
    .join('');
  let out = `${top}<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
  const remaining = answer.rows.length - shown;
  if (remaining > 0) {
    if (interactive) {
      const n = Math.min(remaining, SQL_EMBED_PAGE_ROWS);
      out +=
        `<button type="button" data-pkc-field="${SQL_EMBED_MORE_FIELD}">` +
        `さらに ${String(n)} 行</button>`;
    } else {
      out += note(`ほかに ${String(remaining)} 行あります(ここには ${String(shown)} 行まで出しています)`);
    }
  } else if (answer.truncated) {
    out += note(
      `先頭の ${String(answer.rows.length)} 行までです(これより先は出していません)` +
        // 🔴 Gemini 依頼 63-3:続きの見方を言う。⚠ 書き出した HTML には「SQL で調べる画面」が無いので画面だけ
        (interactive ? SQL_EMBED_TRUNCATED_HINT : ''),
    );
  }
  return out;
}

/**
 * 🔴 **答えを引いている間の 1 行**(#1254 §1)。引き終わると表が出て下の本文が押し下がるので、
 * 引いている間も「何かが来る」と分かるようにする。⚠ 器は**引けなかったときの 1 行と同じ**
 * (`sql-embed-note`)── 見た目の規則を 2 つ持たない。
 */
export const SQL_EMBED_PENDING_TEXT = 'SQL を実行しています…';
/** 既製の表(` ```embed `)を集めている間の 1 行(#1966 4-2)。 */
export const EMBED_VIEW_PENDING_TEXT = '表を作っています…';
export function sqlEmbedPendingHtml(view = false): string {
  return `<p data-pkc-field="${SQL_EMBED_NOTE_FIELD}">${escapeSqlEmbedHtml(view ? EMBED_VIEW_PENDING_TEXT : SQL_EMBED_PENDING_TEXT)}</p>`;
}

/**
 * 引けなかったときの 1 行(原文のコード枠はそのまま残る)。
 * @param interactive 画面のとき `true`(試せる場所を添える)。書き出しは `false`(その画面が無い)
 */
export function sqlEmbedFailureHtml(
  why: string,
  interactive = false,
  viewKeyHint: string | null = null,
  view = false,
): string {
  // ⚠ 既製の表(` ```embed `)は SQL ではない ── 「SQL を実行できませんでした」とも「SQL で調べる画面で試せます」とも言わない
  if (view)
    return `<p data-pkc-field="${SQL_EMBED_NOTE_FIELD}">${escapeSqlEmbedHtml(`表を作れませんでした: ${why}`)}</p>`;
  const hint = interactive ? sqlEmbedFailedHint(viewKeyHint) : '';
  return `<p data-pkc-field="${SQL_EMBED_NOTE_FIELD}">${escapeSqlEmbedHtml(`SQL を実行できませんでした: ${why}${hint}`)}</p>`;
}

/** 器の HTML を取り出す正規表現。⚠ `sqlEmbedHostHtml` が組む形と**同じ綴り**(門は test)。 */
const HOST_RE = new RegExp(
  `<div ${SQL_EMBED_ATTR} ${SQL_EMBED_SRC_ATTR}="([^"]*)"></div>`,
  'g',
);

/**
 * 🔴 **書き出す HTML へ、書き出した時点の答えを焼く**(Q3 = B)。
 *
 * 描いた**後の HTML** の器(`sqlEmbedHostHtml` の形)を見つけ、答えを引いて中へ入れる。
 * 原文のコード枠は**そのまま残る**(器の外にある)。
 *
 * 🔑 **描いた後の HTML から読む**(`collectFenceAssetKeys` のように本文を読み直さない)── 前処理
 *   (`{{vars}}` の展開など)の後の字が、**実際に描かれた SQL** だからである。本文を別の
 *   経路で読むと、描いた字と引く字がずれうる。
 * ⚠ **同じ SQL は 1 回しか引かない**。⚠ 引くのは**直列**(1 本ずつ待つ ── 保存を待たせない)。
 * ⚠ **引けなかったら 1 行の注記**(黙って空にしない)。他の SQL は続ける。
 * ⚠ 器が 0 個なら**何も呼ばない**(`ask` を 1 度も呼ばない = 本文に埋め込みの無いノートの
 *   書き出しは 1 バイトも変わらない)。
 */
export async function bakeSqlEmbeds(
  html: string,
  ask: (sql: string) => Promise<SqlEmbedAnswer>,
): Promise<string> {
  if (!html.includes(SQL_EMBED_ATTR)) return html;
  const answers = new Map<string, string>();
  const matches = [...html.matchAll(HOST_RE)];
  for (const m of matches) {
    const sql = unescapeSqlEmbedHtml(m[1] ?? '');
    if (answers.has(sql)) continue;
    try {
      const a = await ask(sql);
      answers.set(sql, sqlEmbedAnswerHtml(a, SQL_EMBED_PAGE_ROWS, false));
    } catch (e) {
      answers.set(sql, sqlEmbedFailureHtml(e instanceof Error ? e.message : String(e), false, null, isEmbedViewSource(sql)));
    }
  }
  return html.replace(HOST_RE, (whole, src: string) => {
    const inner = answers.get(unescapeSqlEmbedHtml(src));
    if (inner === undefined) return whole;
    return `<div ${SQL_EMBED_ATTR} ${SQL_EMBED_SRC_ATTR}="${src}" data-pkc-sql-embed-state="baked">${inner}</div>`;
  });
}

/** 仮想ビューの枠の HTML を取り出す正規表現。⚠ `sqlViewHostHtml` が組む形と**同じ綴り**(門は test)。 */
const VIEW_HOST_RE = new RegExp(`<div ${SQL_VIEW_ATTR}="([^"]*)"( ${SQL_VIEW_OPEN_ATTR}="1")?></div>`, 'g');

/** 書き出しの `<details>` の開き手の字(画面の「結果表を見る」と同じ字)。 */
export const SQL_VIEW_BAKED_SUMMARY = '結果表を見る';

/** 仮想ビューの評価の答え(`DataflowTargetResult` の一部 ── features 同士で adapter の型を結ばない)。 */
export type SqlViewEvalAnswer =
  | {
      readonly ok: true;
      readonly deps: readonly string[];
      readonly answer: {
        readonly columns: string[];
        readonly rows: Array<Array<string | number | null>>;
        readonly truncated: boolean;
        readonly engine?: 'sqlite' | 'duckdb';
      };
    }
  | { readonly ok: false; readonly error: string; readonly deps: readonly string[] };

/**
 * 🔴 **書き出す HTML へ、ノート内の仮想ビュー(` ```sql view=名前 `)の答えを焼く**(v4.2 PR-6、#2115)。
 *
 * - ` ```sql view=x embed ` ── 状態の 1 行 + 結果の表(押し所なし・残りの行数の注記)。
 * - ` ```sql view=x ` ── 状態の 1 行 + HTML 標準の `<details>`(閉じた形)の中に結果の表。配る側に JS が無くても開ける。
 * - 評価できなかった ── 状態の 1 行 + 理由の 1 行(`sql-view-error`)。黙って空にしない。
 *
 * ⚠ 枠が 0 個なら**何も呼ばない**(ビューの無いノートの書き出しは 1 バイトも変わらない)。
 * ⚠ 同じ名前は 1 回しか評価しない。評価は直列(1 本ずつ待つ)。
 * @param evaluateView 本文と名前を受けて答える(書き出しの評価器 ── 呼び側が `release()` まで持つ)
 */
export async function bakeSqlViews(
  html: string,
  body: string,
  evaluateView: (body: string, name: string) => Promise<SqlViewEvalAnswer>,
): Promise<string> {
  if (!html.includes(SQL_VIEW_ATTR)) return html;
  const hits = [...html.matchAll(VIEW_HOST_RE)];
  if (hits.length === 0) return html;
  const answers = new Map<string, SqlViewEvalAnswer>();
  for (const m of hits) {
    const name = unescapeSqlEmbedHtml(m[1] ?? '');
    if (answers.has(name)) continue;
    let r: SqlViewEvalAnswer;
    try {
      r = await evaluateView(body, name);
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : String(e), deps: [] };
    }
    answers.set(name, r);
  }
  const status = (text: string): string =>
    `<div data-pkc-field="${SQL_VIEW_STATUS_FIELD}"><span>${escapeSqlEmbedHtml(text)}</span></div>`;
  return html.replace(VIEW_HOST_RE, (whole, escaped: string, openAttr: string | undefined) => {
    const name = unescapeSqlEmbedHtml(escaped);
    const r = answers.get(name);
    if (r === undefined) return whole;
    const open = openAttr !== undefined && openAttr !== '';
    const head = `<div ${SQL_VIEW_ATTR}="${escaped}"${open ? ` ${SQL_VIEW_OPEN_ATTR}="1"` : ''}`;
    if (!r.ok) {
      return (
        `${head} data-pkc-sql-view-state="failed">` +
        status(sqlViewStatusText(name, r.deps, null)) +
        `<p data-pkc-field="${SQL_VIEW_ERROR_FIELD}" role="alert">${escapeSqlEmbedHtml(`ビューを評価できませんでした: ${r.error}`)}</p></div>`
      );
    }
    const answer: SqlEmbedAnswer = { columns: r.answer.columns, rows: r.answer.rows, truncated: r.answer.truncated };
    const table = `<div data-pkc-field="${SQL_VIEW_TABLE_FIELD}">${sqlEmbedAnswerHtml(answer, SQL_EMBED_PAGE_ROWS, false)}</div>`;
    return (
      `${head} data-pkc-sql-view-state="baked">` +
      status(sqlViewStatusText(name, r.deps, { ...answer, engine: r.answer.engine })) +
      (open ? table : `<details><summary>${SQL_VIEW_BAKED_SUMMARY}</summary>${table}</details>`) +
      '</div>'
    );
  });
}
