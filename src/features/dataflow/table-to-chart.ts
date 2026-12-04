/**
 * 🔴 **表 → グラフの 1 クリック変換**(#2119 A-3)── カーソルのある表に名前を付け、直下に最小指定のグラフを入れる純関数。
 *
 * > #2119「表ブロックを選択して『グラフにする』を実行すると chart ブロック(最小指定の自動グラフ)が生成される導線」
 *
 * 作る形(新しい記法は足さない ── v4.2 のノート内データフロー #2115 の既存の形だけを書く):
 *
 * ```
 * <!-- dataset: 売上 -->      ← 名前が無ければ付ける(既に在ればその名前を使い、2 つ目は付けない)
 * | 月 | 金額 |
 * |---|---|
 * | 4月 | 120 |
 *
 * ```chart
 * {"source": "dataset:売上"}
 * ```
 * ```
 *
 * - csv / tsv の囲み(` ```csv `)の表は、名前を `name=` で付ける(囲みの名前の付け方。既に在ればそれを使う)
 * - 名前は直前の見出しから作り(SQL に打てる字だけ)、使えなければ `表1` / `表2` …(ノートの中で重ならない物)
 * - 表の直下(空行をはさんで)に同じデータセットを指すグラフが既に在れば、2 つ目は入れない(押し間違いの連打で増やさない)
 *
 * 断る形(本文は 1 バイトも変えない・理由を画面の言葉で返す):
 * - カーソルが表の中に無い / 表の形式が崩れている(1 行に潰れた・区切りの行が無い。#2159 §4 で理由と直し方を言う)/ データの行が無い / 引用・リストの中の表 / 既に付いている名前が使えない・重なっている
 *
 * ⚠ pure module ── DOM / `window` / Worker / adapter 層を import しない(`tests/features/dataflow/purity.test.ts`)。
 */
import { DATASET_LABEL_RE } from '@features/markdown/dataset-label';
import { tableAt } from '@features/markdown/table-convert';
import { splitLines } from '@features/markdown/source-blocks';
import { csvTableNameRaw, csvTableNameWhy, CSV_TABLE_NAME_MAX, validCsvTableName } from '@features/query/csv-tables';
import { extractNoteDatasets } from './note-datasets';
import { extractNoteSqlViews } from './sql-views';
import { foldName } from './names';

/** 変換できたとき。`text` は本文の全部(改行は元の本文のまま)。 */
export interface TableToChartDone {
  readonly ok: true;
  readonly text: string;
  /** グラフが指すデータセットの名前。 */
  readonly name: string;
  /** 名前を新しく付けたか(`false` = 既に付いていた名前を使った)。 */
  readonly named: boolean;
  /** 入れたグラフの閉じの柵の行末(カーソルの置き場)。 */
  readonly caret: number;
}

/** 断ったとき(本文は変えない)。 */
export interface TableToChartRefused {
  readonly ok: false;
  readonly reason: 'no-table' | 'broken-table' | 'no-rows' | 'nested' | 'bad-name' | 'already';
  /** 画面に出す 1 文。 */
  readonly message: string;
}

export type TableToChartResult = TableToChartDone | TableToChartRefused;

/** カーソルが表の外のときの案内。⚠ 「図を挿入」の「グラフ」(サンプル)へ導く。 */
export const TABLE_TO_CHART_NO_TABLE =
  'カーソルを表の中に置いてから押してください(表が無いときは「図を挿入」の「グラフ」でサンプルを入れられます)';

/**
 * 🔴 **表の形式が崩れているときの案内**(#2159 §4)── 1 行に潰れた表・区切りの行の無い表の上で押されたとき、
 *   「カーソルを表の中に」では原因が分からない。理由と直し方を 1 文で言う。
 */
export const TABLE_TO_CHART_BROKEN =
  '表の形式が崩れているためグラフにできません。見出しの行・区切りの行(| --- | --- |)・データの行を、それぞれ改行して並べてください';

/** 区切りの行(`| --- | :---: |`)だけでできた行か。 */
const SEPARATOR_ROW_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
/** 行の途中に区切りのセル(`| --- |`)が埋まっているか(改行が潰れて 1 行になった表)。 */
const INLINE_SEPARATOR_RE = /\|\s*:?-{3,}:?\s*\|/;

/** `|` を区切りに 2 つ以上持つ行(表の行らしい行)か。 */
function pipeRow(line: string): boolean {
  return (line.match(/\|/g)?.length ?? 0) >= 2;
}

/**
 * 字の塊(空行で区切った連続行)が**崩れた表**か。
 * - 1 行の中に区切りのセルと、その前後にほかのセルがある(`| 月 | 売上 | | --- | --- | | 1月 | 100 |`)
 * - `|` の行が並ぶのに区切りの行が無い
 */
function brokenTableBlock(block: readonly string[]): boolean {
  const rows = block.filter(pipeRow);
  if (rows.length === 0) return false;
  for (const r of rows) {
    if (SEPARATOR_ROW_RE.test(r)) continue;
    // 区切りのセルが行の途中に埋まり、前後に字のセルがある = 潰れた表
    if (INLINE_SEPARATOR_RE.test(r) && /[^\s|:-]/.test(r)) return true;
  }
  const hasSep = block.some((l) => SEPARATOR_ROW_RE.test(l) && l.includes('-'));
  // 区切りの行が無いまま `|` の行が 2 行以上 / 先頭が `|` の行がある
  return !hasSep && (rows.length >= 2 || rows.some((r) => /^\s*\|/.test(r)));
}

/** 囲み(```)の中の行を `true` にした表(崩れた表の候補から外す)。 */
function fencedMask(lines: readonly string[]): boolean[] {
  const mask: boolean[] = [];
  let fence: string | null = null;
  for (const l of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (fence === null) {
      if (m !== null) {
        fence = m[1] ?? '```';
        mask.push(true);
        continue;
      }
      mask.push(false);
    } else {
      mask.push(true);
      if (m !== null && (m[1] ?? '').startsWith(fence[0] ?? '`') && (m[1] ?? '').length >= fence.length && l.trim() === m[1]) fence = null;
    }
  }
  return mask;
}

/**
 * 🔴 **崩れた表を見つける**(#2159 §4)── 正しい表が読めなかったとき、`line` を含む字の塊(`line` が `null` なら本文の全部)に
 *   崩れた表らしい行があるか。⚠ 囲みの中(コード・csv)は見ない。
 * @param body 本文の全部
 * @param line 本文の行番号(0 始まり)。`null` = 本文の全部を見る
 */
export function brokenTableNear(body: string, line: number | null): boolean {
  const lines = splitLines(body);
  const fenced = fencedMask(lines);
  const blank = (i: number): boolean => fenced[i] === true || (lines[i] ?? '').trim() === '';
  if (line !== null) {
    if (line < 0 || line >= lines.length || blank(line)) return false;
    let a = line;
    let b = line;
    while (a > 0 && !blank(a - 1)) a -= 1;
    while (b < lines.length - 1 && !blank(b + 1)) b += 1;
    return brokenTableBlock(lines.slice(a, b + 1));
  }
  let block: string[] = [];
  for (let i = 0; i <= lines.length; i += 1) {
    if (i === lines.length || blank(i)) {
      if (block.length > 0 && brokenTableBlock(block)) return true;
      block = [];
    } else block.push(lines[i] ?? '');
  }
  return false;
}

/** 表が読めなかったときの断り(崩れた表なら理由と直し方、無ければ今までの案内)。 */
function noTable(body: string, line: number | null): TableToChartRefused {
  return brokenTableNear(body, line)
    ? { ok: false, reason: 'broken-table', message: TABLE_TO_CHART_BROKEN }
    : { ok: false, reason: 'no-table', message: TABLE_TO_CHART_NO_TABLE };
}

/**
 * 🔴 **「図を挿入」の一覧に出す「グラフ」**(#2119 A-3)── 書式バーから迷わずグラフへ届く入口。
 * ⚠ 図の雛形の表(`DIAGRAM_CHOICES`)には入れない ── 中身は固定の雛形ではなく、カーソルの位置(表の中か)と
 *   ノートの中の名前で決まる(表の中なら表をグラフにし、外ならサンプルを入れる)。
 */
export const CHART_DIAGRAM_CHOICE = { id: 'chart', label: 'グラフ(表データから自動描画 / 棒・折れ線・円)' } as const;

/** 最小指定のグラフの囲み(`source` だけ。形は列の型から推定される)。 */
export function chartBlockLines(name: string): string[] {
  return ['```chart', `{"source": ${JSON.stringify(`dataset:${name}`)}}`, '```'];
}

/** 名前に使えない字を `_` にまとめ、端の `_` を落とし、長さを詰める(SQL に打てる字だけにする)。 */
function sanitizeName(raw: string): string {
  const s = raw
    .replace(/[^\p{L}\p{N}_]+/gu, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return [...s].slice(0, CSV_TABLE_NAME_MAX).join('');
}

/** ATX 見出しの字(`## 売上の推移 ##` → `売上の推移`)。 */
function headingText(line: string): string | null {
  const m = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
  return m === null ? null : (m[1] ?? '');
}

/** 名前の候補を作る(直前の見出し → `表1` `表2` …)。`taken` は畳んだ名前の集合。 */
function pickName(lines: readonly string[], tableStart: number, taken: ReadonlySet<string>): string {
  for (let i = tableStart - 1; i >= 0; i -= 1) {
    const h = headingText(lines[i] ?? '');
    if (h === null) continue;
    const name = sanitizeName(h);
    if (name !== '' && validCsvTableName(name) && !taken.has(foldName(name))) return name;
    break;
  }
  for (let n = 1; ; n += 1) {
    const name = `表${String(n)}`;
    if (!taken.has(foldName(name))) return name;
  }
}

/** 直前(空行 0〜1 行)の名前のコメント。@returns 行と名前、無ければ `null`(添付の宣言は名前として数えない)。 */
function labelAbove(lines: readonly string[], start: number): { line: number; name: string } | null {
  const at = (j: number): { line: number; name: string } | null => {
    if (j < 0) return null;
    const m = DATASET_LABEL_RE.exec(lines[j] ?? '');
    if (m === null) return null;
    const content = (m[2] ?? m[4] ?? '').trim();
    if (/=\s*asset:/.test(content)) return null;
    return { line: j, name: content };
  };
  const direct = at(start - 1);
  if (direct !== null) return direct;
  if ((lines[start - 1] ?? 'x').trim() === '') return at(start - 2);
  return null;
}

/** 表の直下(空行は飛ばす)に、同じデータセットを指すグラフが既に在るか。 */
function chartAlreadyBelow(lines: readonly string[], end: number, name: string): boolean {
  let j = end + 1;
  while (j < lines.length && (lines[j] ?? '').trim() === '') j += 1;
  if (!/^ {0,3}(`{3,}|~{3,})[ \t]*chart\b/.test(lines[j] ?? '')) return false;
  const want = foldName(`dataset:${name}`);
  for (let k = j + 1; k < lines.length && k <= j + 40; k += 1) {
    const l = lines[k] ?? '';
    if (/^ {0,3}(`{3,}|~{3,})[ \t]*$/.test(l)) break;
    const m = /"source"\s*:\s*"([^"]*)"/.exec(l);
    if (m !== null) return foldName(m[1] ?? '') === want;
  }
  return false;
}

/**
 * 🔴 **カーソルのある表をグラフにする**。
 * @param body 本文の全部(frontmatter を含む ── 表の読み方 `tableAt` が frontmatter を外す)
 * @param caret 本文の中のカーソルの位置(字の添字)
 */
export function tableToChart(body: string, caret: number): TableToChartResult {
  const lines = splitLines(body);
  const caretLine = body.slice(0, Math.max(0, Math.min(caret, body.length))).split('\n').length - 1;
  const t = tableAt(body, caretLine);
  if (t === null) return noTable(body, caretLine);
  // ⚠ 引用・リストの中の表は、名前とグラフを同じ深さに書けないので断る(本文を壊さない)
  if (t.quoteLead !== '' || /^[ \t]/.test(lines[t.start] ?? '')) {
    return { ok: false, reason: 'nested', message: '引用やリストの中の表はグラフにできません。表を外へ出してから押してください' };
  }
  const head = t.rows[0]?.head === true;
  const dataRows = head ? t.rows.slice(1) : t.rows;
  if (dataRows.length === 0 || dataRows.every((r) => r.cells.every((c) => c.trim() === ''))) {
    return {
      ok: false,
      reason: 'no-rows',
      message: '表にデータの行がありません。見出しの下に 1 行以上書いてから押してください',
    };
  }

  const out = [...lines];
  let name: string;
  let named = false;
  /** 名前を書き足した行の数(表の位置が下へずれる)。 */
  let shift = 0;
  if (t.format === 'csv') {
    // ⚠ 名前は柵の後ろの字(`csv name=売上`)から引く ── 読み方は囲みの表と同じ 1 本(`csvTableNameRaw`)
    const raw = csvTableNameRaw((lines[t.start] ?? '').replace(/^ {0,3}(`{3,}|~{3,})/, ''));
    if (raw !== null) {
      const why = csvTableNameWhy(raw);
      if (why !== '') return { ok: false, reason: 'bad-name', message: `表の名前「${raw}」が使えません: ${why}` };
      name = raw;
    } else {
      name = pickName(lines, t.start, takenNames(body));
      out[t.start] = `${(lines[t.start] ?? '').replace(/[ \t]+$/, '')} name=${name}`;
      named = true;
    }
  } else {
    const label = labelAbove(lines, t.start);
    if (label !== null) {
      const why = csvTableNameWhy(label.name);
      if (why !== '') return { ok: false, reason: 'bad-name', message: `表の名前「${label.name}」が使えません: ${why}` };
      name = label.name;
    } else {
      name = pickName(lines, t.start, takenNames(body));
      // ⚠ 直前が字の行(段落の続き)なら空行を挟む ── 名前のコメントが段落に飲まれないように
      const prevBlank = t.start === 0 || (lines[t.start - 1] ?? '').trim() === '';
      const ins = prevBlank ? [`<!-- dataset: ${name} -->`] : ['', `<!-- dataset: ${name} -->`];
      out.splice(t.start, 0, ...ins);
      shift = ins.length;
      named = true;
    }
  }
  // ⚠ 同じ名前を 2 度名乗っていれば、グラフがどちらを指すか読めない ── 断る
  if (!named) {
    const dup = extractNoteDatasets(body).diagnostics.some(
      (d) => d.kind === 'duplicate-name' && foldName(d.name) === foldName(name),
    );
    if (dup) {
      return {
        ok: false,
        reason: 'bad-name',
        message: `「${name}」という名前の表が 2 つあります。どちらかの名前を変えてから押してください`,
      };
    }
    if (chartAlreadyBelow(lines, t.end, name)) {
      return { ok: false, reason: 'already', message: `この表のグラフ(「${name}」)は、もう表の下にあります` };
    }
  }

  const end = t.end + shift;
  const after = out.slice(end + 1);
  const needTailBlank = after.length > 0 && (after[0] ?? '').trim() !== '';
  const chart = ['', ...chartBlockLines(name), ...(needTailBlank ? [''] : [])];
  out.splice(end + 1, 0, ...chart);
  const text = out.join('\n');
  // カーソルは閉じの柵の行末
  const closeLine = end + chart.length - (needTailBlank ? 1 : 0);
  const caretAt = out.slice(0, closeLine + 1).join('\n').length;
  return { ok: true, text, name, named, caret: caretAt };
}

/**
 * 本文の中の表が**ちょうど 1 つ**ならその先頭の行(0 始まり)、0 個か 2 個以上なら `null`。
 * ⚠ 読み方は `tableAt` の 1 本(囲みの csv / 引用の中も同じ答え)── 2 つ目を見つけた時点でやめる。
 */
export function soleTableLine(body: string): number | null {
  const lines = splitLines(body);
  let found: number | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i] ?? '';
    // 🔑 表の始まりになりうる行だけ引く(`|` の行・囲みの柵)── 長いノートで行ごとに読み直さない
    if (!/^[ \t>]*\|/.test(l) && !/^[ \t>]*(`{3,}|~{3,})/.test(l)) continue;
    const t = tableAt(body, i);
    if (t === null) continue;
    if (found !== null && found !== t.start) return null;
    found = t.start;
    i = Math.max(i, t.end);
  }
  return found;
}

/** 本文の中の最初の正しい表の先頭の行。無ければ `null`。 */
function firstTableLine(body: string): number | null {
  const lines = splitLines(body);
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i] ?? '';
    if (!/^[ \t>]*\|/.test(l) && !/^[ \t>]*(`{3,}|~{3,})/.test(l)) continue;
    if (tableAt(body, i) !== null) return i;
  }
  return null;
}

/**
 * 🔴 **カーソルの無い所から押された「表をグラフにする」**(#2138 ①)。
 *
 * > 実機の報告:「新規ノートで GUI 操作のみで表を作り…『表をグラフにする』を実行すると、4 回とも『カーソルを表の中に置いてから
 * > 押してください』で失敗」
 *
 * ⚠ 1 画面の編集では、表の最後のセルで `Tab` を押す・外を押すと行の欄が閉じる ── 表の上に居るつもりでも**押し先の欄が無い**。
 * 🔑 だから欄が無いときは ① 最後に開いていた行(`hintLine`)が表の中ならその表 ② 本文の表がちょうど 1 つならその表 を選ぶ。
 *   どちらでも決まらないときだけ、今までどおり案内を出す(本文は変えない)。
 * @param hintLine 最後に開いていた行(本文の行番号。frontmatter を含む側)。無ければ `null`。
 */
export function tableToChartNear(body: string, hintLine: number | null): TableToChartResult {
  // ⚠ 添字は `tableToChart` と同じ数え方(`\n` で割る)── 行の数え方を 2 つにしない
  const offsetOf = (line: number): number => {
    const ls = body.split('\n');
    return ls.slice(0, Math.max(0, Math.min(line, ls.length))).join('\n').length + (line > 0 ? 1 : 0);
  };
  if (hintLine !== null && hintLine >= 0 && tableAt(body, hintLine) !== null) return tableToChart(body, offsetOf(hintLine));
  const only = soleTableLine(body);
  if (only === null) {
    // 🔑 正しい表が 1 つも無いときだけ崩れた表を探す(2 つ以上あって決まらないときは今までの案内)
    const hint = hintLine !== null && hintLine >= 0 ? hintLine : null;
    if (hint !== null && brokenTableNear(body, hint)) return noTable(body, hint);
    return firstTableLine(body) === null ? noTable(body, null) : noTable(body, -1);
  }
  return tableToChart(body, offsetOf(only));
}

/** このノートで既に使われている名前(データセット・ビュー・診断に出た名前)を畳んだ集合。 */
function takenNames(body: string): Set<string> {
  const ds = extractNoteDatasets(body);
  const views = extractNoteSqlViews(body, ds.datasets.map((d) => d.name));
  const names = [
    ...ds.datasets.map((d) => d.name),
    ...ds.diagnostics.map((d) => d.name),
    ...views.views.map((v) => v.name),
  ];
  return new Set(names.map(foldName));
}

/**
 * 🔴 **グラフのサンプル**(「図を挿入」の「グラフ」/ カーソルが表の外のとき)── 名前付きの小さな表と、それを指す最小指定のグラフ。
 * 名前はノートの中で重ならない物(`グラフの例` / `グラフの例2` …)。⚠ 表は月と数の 2 列(棒グラフに推定される形)。
 */
export function chartSampleBlock(body: string): string {
  const taken = takenNames(body);
  let name = 'グラフの例';
  for (let n = 2; taken.has(foldName(name)); n += 1) name = `グラフの例${String(n)}`;
  return [
    `<!-- dataset: ${name} -->`,
    '| 月 | 件数 |',
    '|---|---|',
    '| 4月 | 12 |',
    '| 5月 | 18 |',
    '| 6月 | 15 |',
    '',
    ...chartBlockLines(name),
    '',
  ].join('\n');
}
