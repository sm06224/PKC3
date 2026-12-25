/**
 * YAML mini frontmatter parser (領域 10-6 ζ'' Phase 2a + reform-2026-05 Phase 1 PR-B 拡張).
 *
 * Pure TypeScript, dep-zero. Supports the subset that book / youtube /
 * album / paper / film entries actually need:
 *
 *   - Document fence: `---\n…\n---\n` at byte 0 of body
 *   - Flat key:value pairs, one per line
 *   - Values inferred as `string | number | boolean | null` plus
 *     scalar arrays (`[a, b, c]` / next-line `- a` block)
 *   - Quoted strings (single, double) keep their literal content
 *
 * Out of scope (returns the body untouched if encountered):
 *   - Nested mappings (key with `:\n  child:` indented children)
 *   - Anchors / aliases / merge keys
 *   - Complex multiline scalars (`|`, `>`)
 *   - Type tags (`!!str`)
 *
 * reform-2026-05 Phase 1 PR-B 追加:
 *   - **size cap**:`features/notation/caps.ts` の `resolveCap('frontmatter', 'bytes')`
 *     を使って input size 上限 enforcement(default 16 KB、HARD ceiling 1 MB)。
 *     超過時は warnings に push、parse 中止して body だけ返す。
 *   - **warnings field**:silent fail を避けるため、cap overflow 等を
 *     `result.warnings` に貯める(spec §07.3 silent fail 禁止)。
 *
 * Spec: PKC2: docs/development/filer-view-and-folder-display-profile-audit-2026-05.md §2.4
 *       PKC2: docs/development/notation-redesign-2026-05/02-frontmatter-and-globals.md §2.5
 */

import { resolveCap } from '../notation/caps';
import { hasMisreadableTagShape, isTagKey, looksHashTagged } from '../flavor/tag-words';
import { detectEol } from './line-eol';

export type FrontmatterValue =
  | string
  | number
  | boolean
  | null
  | Array<string | number | boolean | null>;

export interface FrontmatterWarning {
  /** 警告の分類。CSS / display 振り分け用、reform spec §07.3 と整合。 */
  kind: 'size_limit' | 'malformed' | 'forbidden_key' | 'duplicate_key';
  /** Human-readable Japanese reason、可視 warning に流す。 */
  detail: string;
}

export interface FrontmatterResult {
  /** Parsed key/value pairs. Empty object when no frontmatter detected. */
  meta: Record<string, FrontmatterValue>;
  /** Original body with the fenced frontmatter removed (if any). */
  body: string;
  /**
   * `true` when an opening `---` was found AND a matching closing `---`
   * was also found. `false` keeps `body` identical to the input.
   */
  found: boolean;
  /**
   * Soft warnings emitted during parse(reform-2026-05 PR-B 追加)。
   * cap 超過 / forbidden key / 重複 key 等。空配列 = clean parse。
   * caller は inspector / preview 先頭で `<div class="pkc-frontmatter-warning">`
   * として表示する想定(spec §07.3、silent fail 禁止)。
   */
  warnings: FrontmatterWarning[];
}

/**
 * ⚠ 先頭の U+FEFF(BOM)は**あってもよい**(#1087)。メモ帳などで保存した本文は BOM つきで来る ──
 *   受けないと「frontmatter が無い」と読んで、書く側が**2 つ目の囲みを前置**していた。
 *   BOM は `open[0]` の先頭に含まれるので、書き戻しでも位置が動かない。
 */
const OPEN_FENCE = /^\uFEFF?---\s*\r?\n/;
const CLOSE_FENCE_LINE = /^---\s*$/;

/** UTF-8 byte length。cap enforcement の size 計測に使う。 */
function byteLength(s: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(s).length;
  }
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return n;
}

/**
 * 🔴 **先頭の frontmatter が占める「行数」**(#284)。閉じの `---` の行まで含む。
 * frontmatter が読めないとき(開きだけ / そもそも無い)は **0**。
 *
 * ## なぜ `parseFrontmatter().body` の行数差で数えないか
 *
 * ⚠ `parseFrontmatter` が返す `body` は **CRLF を LF へ正規化**し、さらに
 *   閉じの直後の**空行を 1 行食べる**(`remainder.startsWith('\n')` の枝)──
 *   差分で数えると **1 行ずれる**ことがあり、そのずれは
 *   「行ごとの編集が 1 行上を書き換える」という**静かなデータ破壊**になる。
 * 🔑 だから**原文の物理行**をここで数え、切るのも呼び側で
 *   `locateFrontmatter`(物理行の切り方は `split('\n').slice(n)` と同じ)に統一する(規則を 2 つ作らない)。
 */
export function frontmatterLineCount(body: string): number {
  if (!body) return 0;
  const loc = locateFrontmatter(body);
  return loc === null ? 0 : loc.lineCount;
}

/**
 * 🔴 **`source` の先頭の frontmatter の行を、frontmatter を外した本文 `rest` の前へ付け直す**(#2252)。
 * ⚠ 1 面の編集の行の欄は「frontmatter を外した本文」に打ちかけを継ぎ足す ── それを控え(`draft-writer`)や
 *   グラフ(`detail.ts` の `chartBody`)へ渡すときは、ここで付け直す。**規則は 1 本**(付け直しを 2 か所で書かない)。
 * 切り方は `frontmatterLineCount` の物理行(`split('\n').slice(n)`)と同じ。frontmatter が無ければ `rest` をそのまま返す。
 */
export function withFrontmatterOf(source: string, rest: string): string {
  const n = frontmatterLineCount(source);
  return n === 0 ? rest : `${source.split('\n').slice(0, n).join('\n')}\n${rest}`;
}

/** `locateFrontmatter` の答え。位置は全部 `body` / `after`(開きの fence を落とした残り)の offset。 */
interface FrontmatterLocation {
  /** 開きの fence を落とした残り(`body.slice(開きの長さ)`)。 */
  after: string;
  /** 閉じの行が `after` の何番目の物理行か(0 始まり)。 */
  closeIdx: number;
  /** 閉じの行の頭の offset(`after` 内)。 */
  closeStart: number;
  /** 閉じの行の**次の行**の頭の offset(`after` 内)。閉じが最終行なら `after.length`。 */
  restStart: number;
  /** 閉じの行までの物理行数(開き・閉じを含む)。 */
  lineCount: number;
  /** 閉じの行の次の行の頭の offset(`body` 内)。 */
  bodyRestOffset: number;
}

/**
 * 🔑 **frontmatter の位置を決める唯一の規則**(#1381)。閉じの `---` の行までしか読まない。
 *
 * ⚠ かつては 4 か所(行数 / 描く本文 / parse / vars)がそれぞれ**本文全体を
 *   `split` して**から閉じを探していた ── 閉じは先頭の数行に在るのに 1MB で
 *   2.7〜4ms、5MB で 11〜33ms を毎回払っていた。**規則は 1 つのまま**(行の切り方は
 *   `split(/\r?\n/)` と同じ:`\n` で切り、直前の `\r` 1 つを落とす)、
 *   読む範囲だけを閉じの行までにした。閉じが無いときは最後まで読む(= 従来と同じ)。
 */
function locateFrontmatter(body: string): FrontmatterLocation | null {
  const open = OPEN_FENCE.exec(body);
  if (open === null) return null;
  const openText = open[0];
  // ⚠ 開きは `---\s*\r?\n` ── 直後が空行なら改行を 2 つ飲んでいる
  let openLines = 0;
  for (let p = openText.indexOf('\n'); p !== -1; p = openText.indexOf('\n', p + 1)) openLines++;
  const after = body.slice(openText.length);
  let start = 0;
  for (let idx = 0; ; idx++) {
    const nl = after.indexOf('\n', start);
    let end = nl === -1 ? after.length : nl;
    if (nl !== -1 && end > start && after.charCodeAt(end - 1) === 13) end--;
    if (CLOSE_FENCE_LINE.test(after.slice(start, end))) {
      const restStart = nl === -1 ? after.length : nl + 1;
      return {
        after,
        closeIdx: idx,
        closeStart: start,
        restStart,
        lineCount: openLines + idx + 1,
        bodyRestOffset: openText.length + restStart,
      };
    }
    if (nl === -1) return null;
    start = nl + 1;
  }
}

/** 閉じの行より前(= frontmatter の中身)の行。`split(/\r?\n/).slice(0, closeIdx)` と同じ。 */
function frontmatterInnerLines(loc: FrontmatterLocation): string[] {
  if (loc.closeIdx === 0) return [];
  let end = loc.closeStart - 1; // 直前の行の `\n`
  if (loc.after.charCodeAt(end - 1) === 13) end--;
  return loc.after.slice(0, end).split(/\r?\n/);
}

/**
 * 🔴 **描く本文** = 原文から frontmatter の**物理行だけ**を落としたもの(#495 の
 * 着地前レビューで判明。2026-08-28)。
 *
 * ## なぜ `parseFrontmatter().body` を描いてはいけないか
 *
 * ⚠ あちらは**閉じの直後の空行を 1 行余分に食べる**(すぐ上の注記)。描く側が
 *   それを使い、行を書き戻す側が `frontmatterLineCount` を使っていたので、
 *   🔴 **閉じの `---` の直後が空行のノートで、画面の刻印と原文の行が 1 つずれて
 *   いた**(実測: `count=3` / 実際に剥がれた行数 `4`)。
 *
 * 帰結は 3 つとも**無言**である:
 * - **チェックの印を押すと、1 行上の項目の印が動く**(`taskLineOffset`)
 * - `Ctrl`+クリックで編集に入っても、**どの行も開かない**(空行を指すため)
 * - `Alt`+クリックの追記の入り先が、**1 つ前の節**になる
 *
 * 🔑 `frontmatterLineCount` の注記が既に「**切るのも呼び側で
 *   `split('\n').slice(n)` に統一する**」と書いていた ── その 1 行をここに
 *   関数として置き、描く側が必ずこれを通るようにする(§7)。
 */
export function bodyBelowFrontmatter(body: string): string {
  if (!body) return body;
  const loc = locateFrontmatter(body);
  return loc === null ? body : body.slice(loc.bodyRestOffset);
}

/**
 * 🔴 **本文が「空」か**(#215 段③ / #1266 空の範囲)。**空白・改行だけ**を空と数える。
 *
 * ⚠ **先頭の設定行(frontmatter)だけの本文は空ではない**(#1266。Gemini 裁定 2026-10-02)。
 *   かつては設定行だけも空と数えていたが、タグ・日付だけを書いたノートは**書いた中身が在る**
 *   (元ファイルへ書き戻すと、その設定行がファイルへ戻る)。空と数えて断ると、
 *   user は「書いてあるのに断られる」と読む。⚠ 空の門が守るのは「**元のファイルが空で
 *   上書きされる**こと」で、設定行が在れば空のファイルにはならない。
 * ⚠ `trim()` は全角空白・NBSP・BOM も落とす(日本語入力の空白だけも空)。
 */
export function isBlankBody(body: string): boolean {
  return body.trim() === '';
}

/**
 * 閉じの `---` が無いとき、**frontmatter として読める行が先頭から何行続くか**を返す
 * (#284 / #318)。`0` なら「ただの水平線で始まる普通の文書」。
 *
 * ⚠ 見分けずに警告すると、`---` で始まる普通の文書が取込のたびに警告を出す
 *   ── 警告が常在すると、本物の警告がそこに紛れる(CLAUDE.md「stderr は 0 行を保つ」
 *   と同じ理屈)。
 * 🔴 **走の文法は `parseFlatYaml` に合わせる**(着地前レビュー B / C / D)。
 *
 * ⚠ 1 稿目はここに**独自の文法**(「`key:` の行 + それに続く**字下げ**の行」)を
 *   書いた。読み手と別の文法だったので、**user のデータが 4 通りに変質した**
 *   ── どれも実測で再現した:
 *
 * | 本文 | 1 稿目がやったこと |
 * |---|---|
 * | `---\ntags:\n- あ\n- い\n本文` | 字下げ**無し**の配列を続きと見ず、`tags: []` にして**中身を本文へ落とした** |
 * | `---\n# メモ\ntags: [あ]\n本文` | コメントで走が 0 になり、**二重 fence をそのまま作った**(#318 が直っていない) |
 * | `---\ntags: [あ]\n# メモ\npriority: high` | コメントで走が切れ、**`priority` を本文へ追い出した** |
 * | `---` + `tags: [あ]` + **全角空白で字下げした段落** | その段落を frontmatter へ飲み、本文から消した |
 *
 * ⚠ しかも「字下げの続き」を守っていたはずの `last === i - 1` は **到達時に常に真**
 *   ── 何も守っていない **no-op** だった(28,561 形の差分で 0 件。CLAUDE.md
 *   「これが無いと壊れると書いた規則が no-op だった」の 3 度目)。
 *
 * 🔑 だから **`parseFlatYaml` が実際に読む形だけ**を走に入れる:
 *   ① `key: …` の行(字下げの有無を問わない ── あちらは `slice(0, colon).trim()`)
 *   ② **値の無い key に続く `- item`**(字下げの有無を問わない ── あちらは `/^\s*-\s+/`)
 *   ③ `#` で始まるコメント行 ── ⚠ **後ろに key が来るときだけ**(`last` を進めない)。
 *      進めると `---\n# 見出し\n本文` という**水平線 + markdown 見出し**を
 *      frontmatter と読む。
 * ⚠ 空行では切る(保守的)── frontmatter の中の空行は `parseFlatYaml` が読み飛ばすが、
 *   ここで跨ぐと「水平線 + 散文」を飲み込む側の誤りが増える。
 *
 * 🔴 **答えを 1 か所にする**(CLAUDE.md §7)。この関数の答えは 2 か所で使う ──
 * ① `parseFrontmatter` が「読めていない」と**警告を出すか**
 * ② `spliceFrontmatterKeys` が「閉じを補って直すか、fence を前置するか」
 * ⚠ 別々に数えると、**警告は出さないのに書込は壊す**(あるいはその逆)という
 *   食い違いができる ── #318 はその食い違いそのものだった。
 *
 * ⚠ **key の見分けは `parseFlatYaml` と同じ規則にする**(`^[A-Za-z_][\w.-]*$`)。
 *   直す前はここだけ `^[A-Za-z0-9_.-]+$` で**数字始まりを許して**いたので、
 *   `12:30 に集合` という普通の 1 行が「壊れた frontmatter」に見えていた
 *   ── 読み手が読まない形を、検出器だけが frontmatter と呼んでいた。
 */
function frontmatterRunLength(lines: readonly string[]): number {
  /** 走に入っている最後の**実のある**行(コメントでは進めない)。 */
  let last = -1;
  /** 直前が「値の無い key」または「その続きの `- item`」か(ブロック配列の中)。 */
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    /**
     * 🔴 **コメントを剥いでから見る**(3 巡目レビュー 1-B)── `parseFlatYaml:441` は
     *   `stripTrailingComment` を通してから値の有無を判定する。剥がずに見ると
     *   `tags: # 買うもの` が「**値のある key**」に見え、続く `- 牛乳` で走が止まる
     *   ── user から見ると **`tags` が空になり、箇条書きが本文へ落ちる**。
     * ⚠ 剥いだ後は「字下げ + `#`」の行が空文字になるので、コメントの判定は
     *   `parseFlatYaml:442` と同じ `startsWith('#')` でよい(`trimStart()` は
     *   **no-op になる** ── 効かない防御を残さない)。
     */
    const line = stripTrailingComment(lines[i] ?? '', lines[i + 1]);
    /**
     * 🔴 **空行でも切らない。ただしブロック配列は閉じる**(2 巡目 A-1 + 3 巡目 1-A)。
     *
     * ⚠ 1 稿目・2 稿目はここで `break` していたが、`parseFlatYaml` は
     *   **空行を読み飛ばして先を読む** ── つまり
     *   `---\ntitle: メモ\n\ntags: [買い物]\n---\n本文` は**今日の正規の frontmatter**
     *   である。閉じを失ったこの本文を「修理」すると、閉じが `title:` の直後に入り、
     *   **`tags` が読めない側へ落ちた**。
     * ⚠ そのうえ落ちた後は `frontmatterProblem` が `null` を返すので、
     *   **警告まで消える** ── user から見ると「警告が出ていた → チェックを付けた →
     *   警告が消えた」なので **直ったと読む**。**アプリ自身の修理が嘘を作っていた**。
     * 🔑 空行はコメントと同じ扱いにする(`last` を進めない)── 後ろに key が
     *   来るときだけ跨ぐので、`---\nk: 1\n\n散文です\nk2: 2` は走 1 行のまま。
     *
     * 🔴 **ただし `inBlock` は落とす**(3 巡目レビュー 1-A)。`parseFlatYaml:454-460`
     *   のブロック配列の走査は **`- item` 以外の行で即 `break`** する ── 空行も
     *   コメントもそこに含まれる。落とさないと、**走だけが `- item` を飲み込み、
     *   `parseFlatYaml` は 1 件も読まない**という非対称ができる。
     * ⚠ 実測(直す前):`---\ntags:\n\n- 牛乳\n- 卵\n買い物メモ` に印を 1 つ付けると
     *   → `meta {"tags":[]}` / **本文は「買い物メモ」だけ** ── user が書いた
     *   買い物リストが画面から消え、しかも警告も消えるので**直ったと読む**。
     * 🔑 この PR 自身が宣言した境界(「迷ったら**見える側**へ倒す」)と逆向きだった
     *   ── **誰も読まない行を、閉じの内側へ隠してはいけない**。
     */
    if (line.trim() === '') {
      inBlock = false;
      continue;
    }
    // ③ コメント ── 後ろに key が来れば `last` が追い越すので、自然に含まれる
    if (line.startsWith('#')) {
      inBlock = false;
      continue;
    }
    const colon = findKeyColon(line);
    if (colon > 0 && /^[A-Za-z_][\w.-]*$/.test(line.slice(0, colon).trim())) {
      last = i;
      inBlock = line.slice(colon + 1).trim() === '';
      continue;
    }
    // ② ブロック配列の項目。⚠ 字下げの有無を問わない(`parseFlatYaml` と同じ)
    if (inBlock && isBlockItemLine(line)) {
      last = i;
      continue;
    }
    break;
  }
  return last + 1;
}

/**
 * 🔴 **書き換えてよい行か**(3 巡目レビュー 1-C。**この PR 自身が入れた穴の修正**)。
 *
 * 2 巡目 B-3 で書き換えの当たりを `^key\s*:` から **`^\s*key\s*:`** へ広げた。
 * 狙いは「frontmatter 全体が字下げされている本文」(`---\n  status: open\n---`)で
 * 同名 key が 2 本になるのを止めることだったが、⚠ **入れ子の子行にも当たった**:
 *
 * ```
 * ---
 * vars:
 *   status: open      ← todo の印を付けると、この行が書き換わる
 * ---
 * 進捗は {{vars.status}} です   ← 表示が黙って変わる。消す操作なら行ごと消える
 * ```
 *
 * 🔑 **1 本の行を 2 人が別々に読んでいる**のが根にある(CLAUDE.md §7)── 実測:
 *   `parseFlatYaml` はこの行を**トップレベルの `status`** として読み、
 *   `extractVars` は**`vars.status`** として読む。だから書き換えると両方動く。
 * 🔑 直す向きは §7 の「**どこを書き換えるかは誤爆しない側(狭く当てる)**」──
 *   子行は**外して**、無ければ末尾に足す。`parseFlatYaml` は last-wins なので
 *   **足すだけで meta は正しくなり、`vars` は 1 バイトも動かない**。
 * ⚠ 消す操作だけは「子行しか無い」ときに無言の no-op になる ── それでも
 *   **user の `vars` を壊すより良い**(取り消せない側へ倒さない)。
 *
 * 判定は `extractVars` の入れ子の読み方に合わせる ── 「**値の無い key**
 * より深く字下げされた行」が子で、**同じ深さ以下の行**で閉じる。
 * 🔴 **空行は閉じない**(#1371)── `extractVars` は `vars:` の途中の空行を跨いで
 *   後ろの子行も読む。書く側が空行で閉じると、空行の先の `  status: open` を
 *   「トップレベルの key」と見て**`vars.status` を書き換えてしまう**(読む側と
 *   書く側で空行の扱いが食い違う)。
 */
function topLevelKeyLines(lines: readonly string[]): boolean[] {
  const flags: boolean[] = [];
  /** 開いているブロックの key の字下げ幅(閉じていれば `null`)。 */
  let openIndent: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    // ⚠ 次の行も渡す ── 「井桁の並びか」の判定が箇条書きの有無を見るため(#637 D)
    const line = stripTrailingComment(raw.replace(/\r?\n$/, ''), lines[i + 1]);
    if (line.trim() === '') {
      // ⚠ `openIndent` はそのまま ── 空行はブロックを閉じない(上の注釈・#1371)
      flags.push(false);
      continue;
    }
    const indent = (/^[ \t]*/.exec(line)?.[0] ?? '').length;
    if (openIndent !== null && indent > openIndent) {
      flags.push(false);
      continue;
    }
    openIndent = null;
    const colon = findKeyColon(line);
    const isKey = colon > 0 && /^[A-Za-z_][\w.-]*$/.test(line.slice(0, colon).trim());
    if (isKey && line.slice(colon + 1).trim() === '') openIndent = indent;
    flags.push(true);
  }
  return flags;
}

/**
 * 🔴 **同じ鍵が 2 本以上書かれている行を探す**(#641 ①)。
 *
 * ⚠ `parseFlatYaml` は同じ鍵を**後勝ち**で上書きするので、user が `tags:` を
 *   2 行書くと**先に書いたタグが黙って消える** ── `duplicate_key` という警告の型は
 *   最初から在ったのに、**積む場所が repo 全体で 0 件**だった(型宣言だけ)。
 *
 * 🔑 数えるのは **`topLevelKeyLines` が `true` を付けた行だけ**(= 書き換えが
 *   当たる行と同じ集合)。⚠ `parseFlatYaml` の見方で数えると、
 *   `vars:` の子 `  status: open` が**トップレベルの `status`** としても読まれるので、
 *   `vars` を使った健全な文書で**必ず誤報が出る**(常在する警告は本物を隠す)。
 */
function duplicateTopLevelKeys(lines: readonly string[]): string[] {
  const flags = topLevelKeyLines(lines);
  const seen = new Set<string>();
  const dup: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (flags[i] !== true) continue;
    const line = stripTrailingComment(lines[i] ?? '', lines[i + 1]);
    const colon = findKeyColon(line);
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    if (!/^[A-Za-z_][\w.-]*$/.test(key)) continue;
    if (seen.has(key)) {
      if (!dup.includes(key)) dup.push(key);
    } else seen.add(key);
  }
  return dup;
}

/**
 * 🔴 **文書の情報にまつわる「言うべきこと」**(#284 / #318)。無ければ `null`。
 *
 * ## なぜ要るか
 *
 * `parseFrontmatter` は読めないとき `found: false` を返すが、それは
 * **「そもそも書いていない文書」と同じ答え**である ── 画面側はその 2 つを
 * 区別できないので、情報ペインは壊れた本文にも「タグ **無し**」と**断定して
 * 嘘をつく**(その数行上の「本文未読では嘘を書かない」は守られているのに、
 * **対称の反対側だけ空いていた**)。
 *
 * ## 🔴 **種別を持つ**(2 巡目レビュー A-2)
 *
 * ⚠ 1 稿目は 3 つの**別々の事実**を同じ `string` 1 本で返していた:
 *
 * | 事実 | 1 本目は読めるか |
 * |---|---|
 * | `malformed`(閉じが無い) | ❌ 読めない |
 * | `size_limit`(cap 超過) | ❌ 読めない(`meta` が空) |
 * | **2 組目らしきものが本文の先頭にある** | ✅ **完全に読める** |
 *
 * 呼び側は「`problem !== null` なら読めていない」と扱うので、**3 つ目でも
 * 1 つ目と同じ扱い**になっていた ── 健全なノート(`---` + `title:` + `---` の後に
 * 区切り線と `TODO:` が続くだけ)で、情報ペインが**実在するタグを隠し**、
 * 1 面編集の札が**唯一の編集の口を消して**いた(#284 の嘘の裏返しを、こちらで作っていた)。
 *
 * 🔑 だから `kind` を返す:`unreadable` だけが要約とタグを止め、`trailing` は
 *   **要約・編集・タグをそのまま出したうえで理由を添える**。
 *
 * ⚠ **`warnings` の消費者が皆無というわけではない** ── 取込(`plain-markdown.ts`)と
 *   書き出し(`pkc3-markdown-zip.ts`)は既に読んでいる。無いのは**画面側の出口**だった。
 * ⚠ その 2 つは `trailing` を見ない(データは byte 無傷で通るので実害が無く、
 *   「parse の警告」ではないものを警告欄へ混ぜない)── 意図した境界である。
 *
 * 🔑 判定を**ここ 1 か所**に置く(§7)── 画面ごとに `warnings.some(...)` を
 *   書くと、`kind` を足したとき片方だけ拾う。
 */
export interface FrontmatterProblem {
  /**
   * `unreadable` = 1 本目が読めない / `trailing` = 1 本目は読めるが、本文の先頭にもう 1 組ある /
   * `overridden` = 読めてはいるが、同じ鍵が 2 本あって片方が無視されている(#641 ①)。
   *
   * ⚠ **読めているかどうかで 2 つに割れる** ── `unreadable` だけが「読めていない」側で、
   *   残りは「読めているが、言うべきことが在る」側である。呼び側は
   *   **`kind === 'unreadable'` で判定する**(`!== 'trailing'` と書くと、
   *   種別を足したときに読めている物まで「読めなくなりました」と言う)。
   */
  kind: 'unreadable' | 'trailing' | 'overridden' | 'tags';
  /** 画面にそのまま出す 1 行。⚠ **user の言葉**で書く(内部語を出さない)。 */
  detail: string;
}

export function frontmatterProblem(body: string): FrontmatterProblem | null {
  const r = parseFrontmatter(body);
  /**
   * 🔴 **`meta` を空にする warning は 1 か所に列挙する**(1 巡目レビュー E)。
   * ⚠ 1 稿目は `malformed` しか見ていなかったので、**cap 超過のノートで
   *   #284 の嘘がそのまま残っていた**。
   * 🔑 書き出し側は既に正しく扱っている(`pkc3-markdown-zip.ts` の `blind`)──
   *   **同じ問いに 2 つ目の答えが既に在り、新しい関数がそれと食い違っていた**。
   */
  if (r.warnings.some((x) => x.kind === 'malformed')) {
    return {
      kind: 'unreadable',
      detail: '先頭の --- に対応する閉じの --- がありません(文書の情報として読めていません)',
    };
  }
  /**
   * ⚠ **画面へ出す字は、この面の言葉で書く**(2 巡目レビュー B-5)。
   *   `warnings` の `detail` は書き出しの log 用で「frontmatter サイズが 16384 bytes を
   *   超過(…)、parse 中止」── 製品はこの領域を一貫して「**この文書の情報**」と
   *   呼んでいるのに、ここだけ内部語だった(**画面へ出す口が増えたのに文面を
   *   見直していなかった**)。
   */
  if (r.warnings.some((x) => x.kind === 'size_limit')) {
    return {
      kind: 'unreadable',
      detail: 'この文書の情報が大きすぎて読み取れませんでした(減らすと読めるようになります)',
    };
  }
  /**
   * 🔴 **タグの書き方が読み違えられる形**(#1163 依頼 318)。⚠ `meta` は(一部)読めているので `unreadable` ではない ──
   *   出すのは「**読み違えているかもしれない**」という事実で、タグの足し引きだけを止める(本文の他の操作は止めない)。
   */
  if (r.found && hasMisreadableTagShape(body.split(/\r?\n/).slice(1, Math.max(1, frontmatterLineCount(body) - 1)))) {
    return {
      kind: 'tags',
      detail: 'この文書の情報に、タグを読み違えるかもしれない書き方があります(タグを追加・外す操作は、このノートでは止めています)',
    };
  }
  /**
   * 🔴 **後勝ちで消えた行を画面へ出す**(#641 ①)。⚠ `meta` は読めているので
   *   `unreadable` ではない ── 出すのは「**書いたのに効いていない行が在る**」という事実。
   */
  const dup = r.warnings.find((x) => x.kind === 'duplicate_key');
  if (dup !== undefined) return { kind: 'overridden', detail: dup.detail };
  /**
   * 🔴 **既に二重 fence になっている本文も拾う**(#318 の「対で塞ぐもの」)。
   * ⚠ 二重 fence は 1 本目が正しく読めてしまうため `warnings` が **0 件**になる。
   * 🔑 だから **読めた残り(`r.body`)をもう一度見る**。
   * ⚠ **1 段だけ見る**(3 組目は追わない)── 深追いしても言えることが増えない。
   * ⚠ **断定しない**(1 巡目レビュー F)── `---` + `Note: …` で始まる**普通の本文**でも
   *   同じ形になる。断定されると user は**存在しない 2 組目を探して本文を消しにいく**。
   */
  if (r.found) {
    const rest = parseFrontmatter(r.body);
    if (rest.warnings.some((x) => x.kind === 'malformed')) {
      return {
        kind: 'trailing',
        detail:
          '本文の先頭が --- で始まっていて、2 組目の文書の情報として読める形になっています(上の情報は読めています)',
      };
    }
  }
  return null;
}

/**
 * Split a body into its frontmatter block and the markdown remainder.
 * Always returns a defined result; on parse failure the meta is empty
 * and body is the original input.
 */
export function parseFrontmatter(body: string): FrontmatterResult {
  const warnings: FrontmatterWarning[] = [];
  const emptyMeta: Record<string, FrontmatterValue> = {};
  if (!body || !OPEN_FENCE.test(body)) {
    return { meta: emptyMeta, body, found: false, warnings };
  }
  const loc = locateFrontmatter(body);
  if (loc === null) {
    /**
     * 🔴 **黙って通さない**(#284)。⚠ ここは `found: false` を返すので、
     * 呼び側から見ると「frontmatter が無い文書」と**区別が付かない** ── 実測では
     * 閉じの `---` を 1 行消しただけで `meta` が `{}` になり、**警告も 0 件**だった
     * (タグを付けたノートで、タグが警告なしに全部消える経路)。
     *
     * ⚠ この file には silent fail 禁止の仕組み(`warnings`)が在るのに、
     *   **この経路だけ 1 件も積んでいなかった**。
     * ⚠ 先頭が水平線(`---`)の普通の文書もここへ来る ── だから**投げない**
     *   (soft warning のまま)。呼び側が「情報として読めていない」と言えればよい。
     */
    /**
     * 🔴 **「開きの直後が空行なら水平線」という除外を落とした**(#284、2026-08-22)。
     *
     * ⚠ その除外は**parse の規則と食い違っていた**。実測:
     *
     * | 本文 | `parseFrontmatter` の答え |
     * |---|---|
     * | `---\n\ntags: [あ]\n---\n本文` | `found: true` / `meta: {tags:['あ']}` ← **正規に読める** |
     * | `---\n\ntags: [あ]\n本文` | `warnings: []` ← **完全に無言** |
     *
     * つまり **読めると認めている形なのに、閉じを失ったときだけ黙って**いた。
     * ⚠ 除外の理由づけ(「`OPEN_FENCE` が空行まで飲むので水平線と区別できない」)は
     *   正しかったが、**同じ理屈が正規の経路にも効いている** ── `\s*` が空行を飲むから
     *   こそ、閉じさえ在れば `tags:` は frontmatter として読まれる。片側だけ除外すると
     *   「読めるのに、壊れたときは黙る」になる。
     * 🔑 水平線との切り分けは `frontmatterRunLength` に寄せた(`key:` の行が
     *   1 つも無ければ 0 = 警告しない)。
     */
    if (frontmatterRunLength(body.replace(OPEN_FENCE, '').split(/\r?\n/)) > 0) {
      warnings.push({
        kind: 'malformed',
        detail: '先頭の --- に対応する閉じの --- がありません(文書の情報として読めていません)',
      });
    }
    return { meta: emptyMeta, body, found: false, warnings };
  }

  const yamlLines = frontmatterInnerLines(loc);
  // 閉じの後ろ。CRLF は LF へ正規化する(従来の `split(/\r?\n/).join('\n')` と同じ)。
  const restOf = (): string => {
    const rest = loc.after.slice(loc.restStart);
    return rest.includes('\r') ? rest.replace(/\r?\n/g, '\n') : rest;
  };

  // reform-2026-05 PR-B:size cap 適用(SOFT_DEFAULTS 16 KB、HARD 1 MB)。
  // 超過時は parse 中止 + 可視 warning(spec §07.3 silent fail 禁止)。
  const fmText = yamlLines.join('\n');
  const fmBytes = byteLength(fmText);
  const sizeCap = resolveCap('frontmatter', 'bytes');
  if (fmBytes > sizeCap) {
    warnings.push({
      kind: 'size_limit',
      detail: `前書き(frontmatter)が上限(${sizeCap} バイト)を超えたため、解析を中断しました`,
    });
    const remainder = restOf();
    return {
      meta: emptyMeta,
      body: remainder.startsWith('\n') ? remainder.slice(1) : remainder,
      found: true,
      warnings,
    };
  }

  const meta = parseFlatYaml(yamlLines);
  /**
   * 🔴 **後勝ちで消えた行を、黙って通さない**(#641 ①、spec §07.3 silent fail 禁止)。
   * ⚠ user から見ると「タグを 2 行に分けて書いたら、上の行のタグが全部消えた」である。
   */
  const dup = duplicateTopLevelKeys(yamlLines);
  if (dup.length > 0) {
    warnings.push({
      kind: 'duplicate_key',
      detail: `同じキーが 2 回以上書かれています(${dup.join(' / ')})。後の行だけが読まれ、先に書いた行は無視されます`,
    });
  }
  const remainder = restOf();
  return {
    meta,
    body: remainder.startsWith('\n') ? remainder.slice(1) : remainder,
    found: true,
    warnings,
  };
}

/**
 * 行末 `# comment` を除去する(YAML 慣例: `#` の直前に空白があるときのみ)。
 * ⚠ PKC2 版は `/\s+#.*$/` の一括 replace で **quote 内の `#` まで切り落として
 * いた**(serializeFrontmatter が quote した値が parse で壊れる round-trip バグ)。
 *
 * PKC3 の意味論(parseVarValue / 実 YAML と同じ):**値の先頭が quote 文字の
 * ときだけ** quote を追跡する。plain scalar 中の `'`(例: `title: it's a pen`)
 * は quote 開始ではないので、素朴な行末コメント除去に落ちる(P3-4 review #4)。
 */
/**
 * 🔴 **`tags:` の値が「井桁の並び」なら、行末コメントとして刈らない**(#637)。
 *
 * > user:「**#tag1 #tag2 ってすればいいやん**」(2026-08-31)
 *
 * ⚠ 実測(直す前。`/tmp` の probe で 10 形を当てた):
 *
 * | 書いた字 | 読めたタグ |
 * |---|---|
 * | `tags: #買い物 #家事` | **0 個** |
 * | `tags: #買い物` | **0 個** |
 * | `tags: #買い物,#家事` | **0 個** |
 * | `tags: [#買い物, #家事]` | **1 個**「[#買い物」 |
 *
 * ── どれも YAML の行末コメント規則(空白 + `#` から先は注釈)に刈られていた。
 * ⚠ **本文のタグ行では `#買い物 #家事` が正しく 2 個になる**ので、user から見ると
 *   **同じ字が場所によって 2 個にも 0 個にもなる** ── これが「一つになってしまう」の
 *   片割れである(もう片割れは打つ欄。`splitTags` を見よ)。
 *
 * 🔑 **刈らない条件は 1 つ:語が全部 `#` で始まり、`#` の後ろに字がある。**
 * ⚠ だからコメントは**そのまま書ける** ── `tags: # 買うものは後で` は
 *   語が `#` と `買うものは後で` に割れ、後者が `#` で始まらないので**注釈のまま**。
 *   マニュアルの約束(「`---` の中は YAML のコメントとして書けます」)を壊さない。
 * ⚠ `[` で囲った形も同じに扱う ── `[#買い物, #家事]` は中身を見てから判定する
 *   (囲いだけ外して、`,` の分割は `parseInlineArray` に任せる)。
 *
 * ⚠ **`tags` 以外の key には効かせない。** `title: #TODO` を値に変えると、
 *   注釈のつもりで書いた字が題名として画面へ出る ── 直す理由が無い所は変えない。
 */
function isTagHashRun(key: string, value: string, next: string | undefined): boolean {
  // ⚠ タグを持つ key は 2 つある ── `smart-tags`(スマートフォルダの条件)を
  //    落とすと、同じ字が入れ物によって別の意味になる(§7)
  // 🔴 別名(`Tags` / `tag` / `keywords`)も同じ ── 取り込んだ `.md` の `Tags: #a #b` が 0 個にならないように(#1852 B1、依頼 175)
  if (!isTagKey(key) && key !== 'smart-tags') return false;
  /**
   * 🔴 **次の行が箇条書きなら、そちらが値である**(着地前レビュー D)。
   *
   * ⚠ 実測(この門が無いとき):
   *   `tags: #買い物メモ` の次に `- 牛乳` / `- 卵` と書いた本文で、
   *   **牛乳と卵が閉じの内側に取り残され、誰も読まなくなる**
   *   (直す前は `#買い物メモ` が注釈で、箇条書きのほうがタグだった)。
   * 🔑 「隠した行は必ず誰かが読んでいる」を守る側へ倒す ── 井桁の並びは
   *   注釈としても読めるが、**箇条書きは値としてしか読めない**。
   */
  if (next !== undefined && /^\s*-\s+/u.test(next)) return false;
  // 🔑 **判定は `tag-words.ts` 1 か所**(#637 の着地前レビュー B)── 欄と同じ規則
  return looksHashTagged(value);
}

function stripTrailingComment(line: string, next?: string): string {
  const colon = findKeyColon(line);
  if (colon >= 0 && isTagHashRun(line.slice(0, colon).trim(), line.slice(colon + 1), next)) {
    return line.trimEnd();
  }
  let i = colon >= 0 ? colon + 1 : 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  const q = line[i];
  if (q === '"' || q === "'") {
    // 閉じ quote を探す(double は `\` escape、single は `''` escape)
    let j = i + 1;
    while (j < line.length) {
      const ch = line[j];
      if (q === '"' && ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === q) {
        if (q === "'" && line[j + 1] === "'") {
          j += 2;
          continue;
        }
        break;
      }
      j += 1;
    }
    if (j >= line.length) return line.trimEnd(); // 非終端 quote は触らない
    const rest = line.slice(j + 1);
    const m = /\s#/u.exec(rest);
    if (m) return line.slice(0, j + 1 + m.index).trimEnd();
    return line.trimEnd();
  }
  if (q === '[') {
    // inline 配列: 要素が quote されうる(serializeScalar)ので quote 外の
    // 空白+`#` だけをコメントと見なす
    let inSingle = false;
    let inDouble = false;
    for (let j = i; j < line.length; j++) {
      const ch = line[j];
      if (ch === '\\' && inDouble) {
        j += 1;
        continue;
      }
      if (!inDouble && ch === "'") inSingle = !inSingle;
      else if (!inSingle && ch === '"') inDouble = !inDouble;
      else if (!inSingle && !inDouble && ch === '#' && /\s/u.test(line[j - 1]!)) {
        return line.slice(0, j).trimEnd();
      }
    }
    return line.trimEnd();
  }
  return line.replace(/\s+#.*$/u, '').trimEnd();
}

function parseFlatYaml(lines: readonly string[]): Record<string, FrontmatterValue> {
  const out: Record<string, FrontmatterValue> = {};
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i] ?? '';
    i += 1;
    const line = stripTrailingComment(raw, lines[i]);
    if (line.trim() === '') continue;
    if (line.startsWith('#')) continue;

    const colon = findKeyColon(line);
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    if (!key || !/^[A-Za-z_][\w.-]*$/.test(key)) continue;
    const valuePart = line.slice(colon + 1).trim();

    if (valuePart === '') {
      // Could be a block-style array on subsequent indented lines.
      const arr: Array<string | number | boolean | null> = [];
      // ⚠ 項目かどうかの判定は `isBlockItemLine` 1 つ(§7)── 走・書き換えと同じ規則
      while (i < lines.length && isBlockItemLine(lines[i] ?? '')) {
        const m = /^\s*-\s+(.*)$/u.exec((lines[i] ?? '').replace(/\r?\n$/, ''));
        arr.push(parseScalar((m?.[1] ?? '').trim()));
        i += 1;
      }
      out[key] = arr;
      continue;
    }

    if (isFlowSequence(valuePart)) {
      out[key] = parseInlineArray(valuePart.slice(1, -1));
      continue;
    }

    out[key] = parseScalar(valuePart);
  }
  return out;
}

/**
 * 🔴 **ブロック配列の項目行か**(#641 ②)。⚠ **判定はここ 1 か所**(§7)──
 * 同じ問いに 3 人が答えていた:`parseFlatYaml` の走査 /
 * `frontmatterRunLength` の走 / `spliceFrontmatterKeys` の子行の範囲。
 * 綴りが割れると「**走だけが飲み込んで、読み手は 1 件も読まない**」型の
 * 非対称ができる(3 巡目レビュー 1-A で実際に踏んだ)。
 *
 * ⚠ **行末記号を落としてから見る** ── `\s` は改行も食うので、剥がないと
 *   裸の `-`(項目ではない)が `-\s+` に当たる。
 */
function isBlockItemLine(line: string): boolean {
  return /^\s*-\s+/u.test(line.replace(/\r?\n$/, ''));
}

/**
 * `keyIdx` の行が「**値の無い key**」なら、その直後に続くブロック配列の
 * 項目行の本数を返す(それ以外は 0)。
 *
 * 🔑 `spliceFrontmatterKeys` が「この key の値はどこまでか」を訊く口である ──
 *   `parseFlatYaml` が同じ規則で読むので、**書き換えと読み取りの範囲が一致する**。
 */
function blockItemRun(lines: readonly string[], keyIdx: number): number {
  const head = stripTrailingComment(
    (lines[keyIdx] ?? '').replace(/\r?\n$/, ''),
    (lines[keyIdx + 1] ?? '').replace(/\r?\n$/, ''),
  );
  const colon = findKeyColon(head);
  if (colon <= 0) return 0;
  if (!/^[A-Za-z_][\w.-]*$/.test(head.slice(0, colon).trim())) return 0;
  if (head.slice(colon + 1).trim() !== '') return 0;
  let n = 0;
  while (isBlockItemLine(lines[keyIdx + 1 + n] ?? '')) n += 1;
  return n;
}

function findKeyColon(line: string): number {
  // Find the first `:` outside quotes.
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && (inSingle || inDouble)) {
      i += 1;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === ':') return i;
  }
  return -1;
}

/**
 * 🔴 **値の全体が 1 組の `[ … ]` か**(#1428)。
 *
 * ⚠ `tags: [a], [b]` は `[` で始まり `]` で終わるが、先頭の `[` は `a` の直後で閉じる ──
 *   1 組の配列ではない。配列として割ると `a]` と `[b` という片割れの名前ができ、
 *   タグを 1 つ付けた途端に本文が `tags: ["a]", "[b", c]` へ書き変わっていた。
 * 🔑 1 組でないなら**文字列**として返す ── タグなら `readTags` の文字列の枝(`splitTags`)が読み、
 *   打つ欄と同じ `a` / `b` になる(欄と `tags:` の行で規則を 2 本にしない。§7)。
 * ⚠ 引用の中の括弧は数えない ── writer は `]` を含む名前を `"a]"` と quote して書く。
 */
function isFlowSequence(v: string): boolean {
  if (!v.startsWith('[') || !v.endsWith(']')) return false;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < v.length; i++) {
    const ch = v[i];
    if (ch === '\\' && (inSingle || inDouble)) {
      i += 1;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    if (inSingle || inDouble) continue;
    if (ch === '[') depth += 1;
    else if (ch === ']' && --depth === 0) return i === v.length - 1;
  }
  return false;
}

function parseInlineArray(inner: string): Array<string | number | boolean | null> {
  if (inner.trim() === '') return [];
  // Naive split on commas outside quotes; sufficient for scalars.
  const parts: string[] = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && (inSingle || inDouble)) {
      buf += ch + (inner[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (!inDouble && ch === "'") inSingle = !inSingle;
    else if (!inSingle && ch === '"') inDouble = !inDouble;
    if (ch === ',' && !inSingle && !inDouble) {
      parts.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  parts.push(buf);
  return parts.map((p) => parseScalar(p.trim()));
}

function parseScalar(raw: string): string | number | boolean | null {
  if (raw === '' || raw === '~' || raw === 'null' || raw === 'Null' || raw === 'NULL') return null;
  if (raw === 'true' || raw === 'True' || raw === 'TRUE') return true;
  if (raw === 'false' || raw === 'False' || raw === 'FALSE') return false;

  // Quoted string — strip quotes, handle a couple of escapes.
  if (raw.length >= 2) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    if (first === '"' && last === '"') {
      return raw.slice(1, -1).replace(/\\(["\\nt])/gu, (_m, ch: string) =>
        ch === 'n' ? '\n' : ch === 't' ? '\t' : ch,
      );
    }
    if (first === "'" && last === "'") {
      return raw.slice(1, -1).replace(/''/gu, "'");
    }
  }

  // Numeric? Use JSON.parse for strict number validation.
  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }

  // Date-like (YYYY-MM-DD, ISO timestamp) — keep as string. Useful for
  // `read_at: 2024-03-15` etc. without converting to a Date object.
  return raw;
}

/**
 * 差し込みの名前の字の範囲(`vars:` の子 / `vars.名前:` / `{{vars.名前}}` の**全部がこの 1 本**)。
 * 先頭は文字(日本語を含む)・数字・`_`、続きはそれに結合記号と `-` を足したもの。
 * ⚠ 数字の先頭も通す ── 通さないと `1番: …` の行で `vars:` の読みが**黙って止まり**、
 *   下に書いた名前が全部「未定義」になる。
 * ⚠ 使うときは必ず `u` 付きの RegExp で組む(`\p{…}` が要る)。定義と展開で別の規則を持たない。
 */
export const VAR_NAME_SOURCE = '[\\p{L}\\p{N}_][\\p{L}\\p{M}\\p{N}_-]*';

/**
 * L-? M-7(2026-05-08、wave-10-2 Phase 2):frontmatter から `vars.*` を
 * 抽出して flat `Record<string, string>` に正規化する helper。本文の
 * `{{vars.name}}` 展開で使う(`renderMarkdown(text, { vars })` 経由)。
 *
 * 受理する 2 形式:
 *
 *   1. ネスト object 形式(spec §3.6 例):
 *        vars:
 *          project: ALPHA-7
 *          client: Acme Corp
 *
 *   2. flat dot-notation 形式(YAML 平 parse の延長):
 *        vars.project: ALPHA-7
 *        vars.client: Acme Corp
 *
 * 両形式を併用しても OK(後者が優先される、上書き)。
 *
 * 既存 `parseFrontmatter` は flat 1 階のみ対応で nested object を
 * 解釈しないため、本 helper は raw frontmatter 領域を独自に scan する。
 *
 * 値は string 化して返す(boolean / number は `String()`、null は除外)。
 *
 * frontmatter 不在 / vars 不在 / parse 失敗 → `{}` を返す(safe default)。
 */
export function extractVars(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!body) return out;
  const loc = locateFrontmatter(body);
  if (loc === null) return out;
  const frontLines = frontmatterInnerLines(loc);

  // 1. nested object 形式:`vars:` 単独行 + 後続の indented `<key>: <value>` 群
  for (let i = 0; i < frontLines.length; i++) {
    const line = frontLines[i] ?? '';
    if (!/^vars\s*:\s*$/.test(line)) continue;
    // 子行を読み込む。1 文字以上のインデント(SP / TAB)+ key: value 形式。
    let j = i + 1;
    while (j < frontLines.length) {
      const child = frontLines[j] ?? '';
      // 空行はスキップ(ブロック内空行を許容)
      if (child.trim() === '') {
        j++;
        continue;
      }
      // コメント行(`  # …`)も飛ばす(YAML)── ここで終わると後ろの変数が未定義になる(#1087 N9)
      if (/^\s+#/u.test(child)) {
        j++;
        continue;
      }
      const m = new RegExp(`^(\\s+)(${VAR_NAME_SOURCE})\\s*:\\s*(.*)$`, 'u').exec(child);
      if (!m) break;  // 非インデント or 不正形式 = nested 終了
      const key = m[2]!;
      const rawVal = m[3]!.trim();
      out[key] = parseVarValue(rawVal);
      j++;
    }
    break;  // vars: ブロックは 1 回だけ
  }

  // 2. flat dot-notation 形式:`vars.X: value`
  for (const line of frontLines) {
    const m = new RegExp(`^vars\\.(${VAR_NAME_SOURCE})\\s*:\\s*(.*)$`, 'u').exec(line);
    if (!m) continue;
    const key = m[1]!;
    const rawVal = m[2]!.trim();
    out[key] = parseVarValue(rawVal);
  }

  return out;
}

/** quoted string / scalar を string 化して返す。null は空文字。 */
function parseVarValue(raw: string): string {
  if (raw === '' || raw === '~' || /^null$/i.test(raw)) return '';
  const dq = /^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/u.exec(raw);
  // 🔑 閉じた引用の**後ろ**の ` # …` はコメント(YAML)── 引用ごと値に残さない(#1087 N9)
  if (dq) {
    return dq[1]!.replace(/\\(["\\nt])/gu, (_m, ch: string) =>
      ch === 'n' ? '\n' : ch === 't' ? '\t' : ch,
    );
  }
  const sq = /^'((?:[^']|'')*)'(?:\s+#.*)?$/u.exec(raw);
  if (sq) return sq[1]!.replace(/''/gu, "'");
  // 従来の取り方(閉じの後ろにコメントが無く、中に同じ引用符がある `"a"b"` など)は変えない
  if (raw.length >= 2) {
    const f = raw[0];
    const l = raw[raw.length - 1];
    if (f === '"' && l === '"') {
      return raw.slice(1, -1).replace(/\\(["\\nt])/gu, (_m, ch: string) =>
        ch === 'n' ? '\n' : ch === 't' ? '\t' : ch,
      );
    }
    if (f === "'" && l === "'") return raw.slice(1, -1).replace(/''/gu, "'");
  }
  // trailing # comment を strip(YAML 慣例)
  return raw.replace(/\s+#.*$/u, '').trim();
}

// ── serialize(parseFrontmatter の逆変換、Phase γ-B1)──
//
// graphical frontmatter editor が編集結果を entry.body に書き戻すための pure
// 関数。flat YAML のみ(spec §3.6、nested 非対応)。serialize → parseFrontmatter
// が round-trip するよう、scalar は parseScalar が別型に解釈し得る場合に quote。

// raw 文字列が parseScalar で string 以外 / 構造文字で壊れる場合に quote が要る。
function scalarNeedsQuote(s: string): boolean {
  if (s === '') return true;
  if (s !== s.trim()) return true;
  if (/^(~|null|Null|NULL|true|True|TRUE|false|False|FALSE)$/u.test(s)) return true;
  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(s)) return true;
  // `,` を含む値は quote 必須 ── inline 配列要素が parseInlineArray の
  // comma split で分裂する(P3-4 review #1: 無言のデータ破損)。scalar 値でも
  // quote は無害なので一律に含める
  if (/[:#"',[\]]/u.test(s)) return true;
  if (s.startsWith('-')) return true;
  if (/[\n\r]/u.test(s)) return true;
  return false;
}

function quoteScalar(s: string): string {
  const escaped = s
    .replace(/\\/gu, '\\\\')
    .replace(/"/gu, '\\"')
    .replace(/\n/gu, '\\n')
    .replace(/\t/gu, '\\t');
  return `"${escaped}"`;
}

function serializeScalar(v: string | number | boolean | null): string {
  // null は明示的に `null` と書く。空値 `key:` は parseFlatYaml が block-style
  // 空配列 [] に解釈してしまい round-trip が壊れるため。
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  return scalarNeedsQuote(v) ? quoteScalar(v) : v;
}

/**
 * key/value pairs を `---` で挟んだ frontmatter block 文字列に serialize する。
 * 空 meta でも `---\n---` を返す(空 block の判定は呼び出し側 `setFrontmatter`)。
 */
export function serializeFrontmatter(
  meta: Record<string, FrontmatterValue>,
): string {
  const lines: string[] = ['---'];
  for (const [key, value] of Object.entries(meta)) {
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map(serializeScalar).join(', ')}]`);
    } else {
      lines.push(`${key}: ${serializeScalar(value)}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}

/**
 * body の frontmatter block を `meta` で置き換える(無ければ prepend)。
 * meta が空なら frontmatter を除去した本文のみを返す。
 * ⚠ parse view 経由なので本文先頭の空行 1 個が落ちる既知の癖がある ──
 * **既存 body の部分書換には使わず `spliceFrontmatterKeys` を使う**
 * (P3-4 review #5 の規律: 書換は原文 splice で)。
 */
export function setFrontmatter(
  body: string,
  meta: Record<string, FrontmatterValue>,
): string {
  const { body: rest } = parseFrontmatter(body);
  if (Object.keys(meta).length === 0) return rest;
  const fm = serializeFrontmatter(meta);
  return rest === '' ? fm : `${fm}\n${rest}`;
}

const BOM = '\uFEFF';

/** 囲みを本文の前に置く。⚠ 本文が BOM で始まるなら **BOM は先頭のまま**(囲みの後ろへ押し出さない)。 */
function prependFence(body: string, fence: string): string {
  return body.startsWith(BOM) ? BOM + fence + body.slice(1) : fence + body;
}

/**
 * frontmatter の特定 key だけを**原文 splice**で書き換える(P3-6、かんばん
 * トグル等の構造化操作用)。本文・他 key・空行・コメントは byte 単位で無傷。
 *
 * - key が既存 → その行だけ差し替え(最初の一致。値 undefined なら行を除去)
 * - key が無い → 閉じ fence の直前に追加
 * - frontmatter 自体が無い → fence を前置(本文は無傷のまま後続)
 */
export function spliceFrontmatterKeys(
  body: string,
  updates: Record<string, FrontmatterValue | undefined>,
): string {
  const entries = Object.entries(updates);
  if (entries.length === 0) return body;
  const lineFor = ([key, value]: [string, FrontmatterValue | undefined]):
    | string
    | null =>
    value === undefined
      ? null
      : Array.isArray(value)
        ? `${key}: [${value.map(serializeScalar).join(', ')}]`
        : `${key}: ${serializeScalar(value)}`;

  const eol = detectEol(body); // 新規行のみに使う

  if (!OPEN_FENCE.test(body)) {
    const lines = entries.map(lineFor).filter((l): l is string => l !== null);
    if (lines.length === 0) return body;
    return prependFence(body, `---${eol}${lines.join(eol)}${eol}---${eol}`);
  }

  const open = body.match(OPEN_FENCE)![0];
  const afterOpen = body.slice(open.length);
  // 行末記号(LF / CRLF)を各行に残したまま分割 ── 本文を byte 無傷で戻すため
  const parts = afterOpen.split(/(?<=\n)/);
  let closeAt = -1;
  for (let i = 0; i < parts.length; i++) {
    if (CLOSE_FENCE_LINE.test((parts[i] ?? '').replace(/\r?\n$/, ''))) {
      closeAt = i;
      break;
    }
  }
  if (closeAt === -1) {
    /**
     * 🔴 **開きは在るが閉じが無い**(#318)。直す前はここも「frontmatter 不在」と
     * 見なして fence を**前置**していたが、それは user のデータを壊す:
     *
     * ```
     * 元:   ---\ntags: [あ]\n本文…
     * 直前: ---\nstatus: done\n---\n---\ntags: [あ]\n本文…   ← 二重 fence
     * ```
     *
     * ⚠ **そのあとが本当に悪い**(実測)── 二重になると再 parse は
     *   `found: true` / `meta: {status:'done'}` / `warnings: 0 件` を返す。つまり
     *   **user が書いた `tags` は読めない側へ落ちたのに、画面は「読めている」顔をする**。
     *   いちばん壊れた状態で、いちばん安心させる形である。
     * ⚠ 到達経路は**どちらも普通の操作**(カレンダーで日付を付ける / 印を切り替える)。
     *
     * 🔑 だから **閉じを補ってから書く** ── user が書いた key を残す。
     *   補う位置は `frontmatterRunLength`(= 警告を出すかの判定と**同じ 1 つ**)。
     * ⚠ `key:` の行が 1 つも無ければ **ただの水平線で始まる普通の文書**なので、
     *   これまでどおり前置する(本文は byte 無傷のまま後続する)。
     */
    const run = frontmatterRunLength(parts.map((p) => p.replace(/\r?\n$/, '')));
    if (run === 0) {
      const lines = entries.map(lineFor).filter((l): l is string => l !== null);
      if (lines.length === 0) return body;
      return prependFence(body, `---${eol}${lines.join(eol)}${eol}---${eol}`);
    }
    /**
     * 🔴 **書くものが何も無いなら、直さない**(着地前レビュー ②)。
     * ⚠ 「無い key を消す」だけの空操作(`{ status: undefined }`)でも修理が走ると、
     *   **user が何もしていないのに文書の見え方が変わる**(水平線に見えていた 2 行が
     *   以後は隠れた「文書の情報」になる)。`store-effects.ts` の
     *   `if (next === body) return fail()` も通り抜けてしまう。
     */
    const willWrite =
      entries.some(([, v]) => v !== undefined) ||
      entries.some(([key]) =>
        parts
          .slice(0, run)
          .some((p) => new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`).test(p)),
      );
    if (!willWrite) return body;
    /**
     * 🔴 **走の最後の行に改行が無いなら、足してから閉じを挿す**(着地前レビュー A)。
     *
     * ⚠ `parts` は `split(/(?<=\n)/)` なので**最終要素だけ改行を持たない**。
     *   そのまま閉じを挿すと、後続の `fmParts.push(line + eol)` が
     *   **user の行の続きに連結**する ── 実測:
     *   `---\ntags: [あ]`(末尾改行なし)→ `---\ntags: [あ]status: done\n---\n`
     *   → 再 parse は `{tags: "[あ]status: done"}`(**配列が文字列に化ける**)。
     * ⚠ これは**前置していた頃より悪い** ── あちらは行が原文にそのまま残って
     *   復旧できたが、こちらは**行そのものが書き換わる**。
     * 🔑 textarea は Enter を押さない限り末尾改行を持たないので、
     *   「末尾改行の無い本文」は**例外ではなく普通**である。
     */
    // ⚠ `split(/(?<=\n)/)` は末尾に空要素を作らないので、`run > 0` の下で
    //    `parts[run-1]` が空文字になることは無い(2 巡目レビュー B-6 で確認)
    const tail = parts[run - 1] ?? '';
    if (!/\r?\n$/.test(tail)) parts[run - 1] = tail + eol;
    // 閉じを 1 行だけ補って、通常の経路へ合流する(以降は原文 splice のまま)
    parts.splice(run, 0, `---${eol}`);
    closeAt = run;
  }

  const fmParts = parts.slice(0, closeAt);
  for (const [key, value] of entries) {
    /**
     * ⚠ **走ごとに採り直す**(#641 ②)── 下でブロック配列の子行ごと `splice` すると
     *   添字がずれる。⚠ 直す前は輪の外で 1 度だけ採っていたので、
     *   **2 つ目以降の key を書くとき `writable` が 1 行ずれた本文を指していた**
     *   (1 つ目が行を消す操作だったときに効く)。
     */
    const writable = topLevelKeyLines(fmParts);
    /**
     * ⚠ **字下げも見る**(2 巡目レビュー B-3)── 走は `line.slice(0, colon).trim()`
     *   なので字下げした key を frontmatter に入れるのに、書き換えは行頭固定だった。
     *   `---\n  status: open\n---` に `status` を書くと**同名 key が 2 本**になり、
     *   消すときは**無言の no-op** になっていた(片側だけ揃った状態)。
     */
    const keyRe = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
    // 重複 key は**最後の一致**を書く ── parseFlatYaml は last-wins なので、
    // 先頭行を書くと再抽出が変わらず永久 no-op になる(P3-6a review #5)
    let at = -1;
    for (let i = 0; i < fmParts.length; i++) {
      // ⚠ **入れ子の子行は書き換えない**(3 巡目レビュー 1-C)
      if (writable[i] === true && keyRe.test(fmParts[i]!)) at = i;
    }
    const line = lineFor([key, value]);
    if (at >= 0) {
      /**
       * 🔴 **その key の値がブロック配列なら、`- item` の行も一緒に差し替える**
       * (#641 ②)。
       *
       * ⚠ 直す前は key の行だけを差し替えたので、`tags:` +
       *   `  - 買い物` / `  - 家事` に 1 つ足すと
       *   `tags: [買い物, 家事, 掃除]` の**下に元の 2 行が残った** ──
       *   読むと結果は正しいので**誰も気づかない**。
       * 🔴 効いてくるのはその後である ── user が inline の `tags:` 行を消すと、
       *   残っていた 2 行が**復活する**(消したはずのタグが戻る)。
       *   `tests/features/frontmatter-malformed.test.ts` の不変量
       *   「**隠した行は、必ず誰かが読んでいる**」に照らして不合格だった。
       * 🔑 範囲は `blockItemRun`(= `parseFlatYaml` が読む範囲そのもの)で採る ──
       *   書き換えと読み取りが同じ規則で動く(§7)。
       * ⚠ **消す操作でも一緒に消す**(値の一部なので、片方だけ残さない)。
       */
      const kids = blockItemRun(fmParts, at);
      if (line === null) {
        fmParts.splice(at, 1 + kids);
      } else {
        // 既存行の行末記号を保持して差し替え
        const term = fmParts[at]!.match(/\r?\n$/)?.[0] ?? eol;
        /**
         * ⚠ **字下げも保つ**(2 巡目レビュー B-3)── この関数の契約は
         *   「本文・他 key・空行・コメントは byte 単位で無傷」である。
         *   字下げを落とすと、user が揃えた見た目が黙って崩れる。
         */
        const indent = /^\s*/.exec(fmParts[at]!)?.[0] ?? '';
        fmParts[at] = indent + line + term;
        if (kids > 0) fmParts.splice(at + 1, kids);
      }
    } else if (line !== null) {
      fmParts.push(line + eol);
    }
  }
  const rest = parts.slice(closeAt).join(''); // 閉じ fence 行から後ろは原文 byte のまま
  /**
   * 🔴 **最後の鍵を外したら、空の囲みごと畳む**(#343、2026-08-23)。
   *
   * ⚠ 直す前は `---\n---\n` が残った。それは「何も書いていない frontmatter」なので、
   *   画面には**「この文書の情報 (空)」の札**が常駐する(`detail.ts` は
   *   `frontmatterLineCount` が 0 のときだけ札を消すが、この形は **2** を返す)──
   *   user は**何も書いていないのに、書いた物の入れ物**を見せられる。
   * ⚠ しかも `docOf` がその 2 行を本文から隠すので、原文には**意味の無い 2 行**が
   *   溜まったまま見えない。
   *
   * 🔑 **畳むのは「実のある行が 1 行も無い」ときだけ**である ── コメントや空行を
   *   user が書いていたら、それは**書いた物**なので消さない
   *   (この関数の契約は「本文・他 key・空行・コメントは byte 単位で無傷」)。
   *
   * ⚠ **往復して 1 バイトも増えないこと**を確かめてある:返す `rest` は
   *   閉じ fence の**次の行から**なので `OPEN_FENCE`(`/^---\s*\r?\n/`)に当たらず、
   *   次に鍵を付けると前置の経路で `---\nkey: v\n---\n` + 元の本文へ戻る。
   */
  if (fmParts.length === 0 || fmParts.every((l) => l.trim() === '')) {
    return (open.startsWith(BOM) ? BOM : '') + parts.slice(closeAt + 1).join('');
  }
  return `${open}${fmParts.join('')}${rest}`;
}

/**
 * 🔴 **手書きの入れ子 `vars:` の中の 1 つの値の行を消す**(#1456)。
 *
 * 入力欄は `vars.名前:` の平らな行を書く(`extractVars` は平らな行を優先して読む)。ところが元から
 * `vars:` の下に字下げして書かれた値は、入力欄を空にして平らな行を消しても**読まれ続ける**
 * (消したのに戻る)。だから空にするときは入れ子の側の行も消す。
 * ⚠ 子が 1 つも残らなければ `vars:` の行ごと消す。⚠ 見つからなければ本文をそのまま返す。
 */
export function removeNestedVar(body: string, name: string): string {
  const count = frontmatterLineCount(body);
  if (count < 2) return body;
  const lines = body.split('\n');
  if (!/^---\s*$/u.test((lines[0] ?? '').replace(/\r$/u, ''))) return body;
  const end = count - 1; // 閉じの行(排他)
  let head = -1;
  for (let i = 1; i < end; i += 1) {
    if (/^vars\s*:\s*$/u.test((lines[i] ?? '').replace(/\r$/u, ''))) {
      head = i;
      break;
    }
  }
  if (head < 0) return body;
  const childRe = new RegExp(`^(\\s+)(${VAR_NAME_SOURCE})\\s*:`, 'u');
  let hit = -1;
  let remaining = 0;
  let j = head + 1;
  for (; j < end; j += 1) {
    const raw = (lines[j] ?? '').replace(/\r$/u, '');
    if (raw.trim() === '' || /^\s+#/u.test(raw)) continue;
    const m = childRe.exec(raw);
    if (m === null) break;
    if (m[2] === name) hit = j;
    else remaining += 1;
  }
  if (hit < 0) return body;
  lines.splice(hit, 1);
  if (remaining === 0) lines.splice(head, 1);
  return lines.join('\n');
}
