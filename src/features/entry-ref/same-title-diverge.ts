/**
 * 🔴 **同じ題名のノートの、本文が最初に分かれる所**(#2442 / 外部レビュー Q-092)── `@` の候補と「ノートリンクを挿入」の行に添える字。
 *
 * ## なぜ要るか
 *
 * #2416 で同じ題名の行にフォルダ・更新日・「同じ題名の i/n 件目」を添えたが、フォルダも更新日も同じ 2 件は、違いが順番だけになる。
 * 選び間違えると、候補から入るリンクは番号で決まるので、違う方を指したまま残る。だから本文で見分ける字を足す。
 *
 * ## 決まり(ミュゼさんと決めた 9 つのうち、最初に作る 3 つ。「嘘を防ぐ物を先に」)
 *
 * 1. **最初に分かれる所を見せる**。共通する行は畳む。対応づけは履歴の「ちがい」と同じ `diffLines` を使う(新しく作らない)。
 *    ⚠ 片方だけに在るように見えても、同じ字が相手の別の場所に在る行は、分かれ所に数えない(順番だけの違いで行を出さない)。
 * 2. **無い側は無いと書く** ──「『○○』と一致する行はありません」。空欄にすると、空の行が在るようにも、違いが無いようにも読める。(ミュゼさんの字は「当たる行」。画面の字は標準の語「一致する」にそろえた)
 * 5. **行数が違う塊は頭と尻尾と省いた行数**で見せる ──「『決定事項:』…『- C』(ほか 3 行)」。頭だけだと、当たらない行どうしが
 *    当たる行に見える。尻尾が頭と同じ字の時は「頭と違う最初の行」を見せる(替える先が無ければ同じ字のまま。行数が見分けになる)。
 *
 * ## 作らなかった物の約束(外した 6 つを、足さない形で守る)
 *
 * - 分かれ所が無い時は**何も出さない**(`''`)。⚠ 「同じです」とは書かない ── 空白・空行・順番・先頭の設定の違いを
 *   「無い」と言うことになり、嘘になる(4 分けの字は作っていない)。
 * - 比べる前に先頭の設定(frontmatter)を外し、行の空白をそろえ、空行を捨てる(設定だけ・空白だけの違いでは行を出さない)。
 * - 長い行は**字で「…」を付けて**切る(切ったことを字で言う。黙って切ると、違う字が切れた先に在る時に嘘になる)。
 * - 3 件以上でも 1 件に見せるのは 1 か所だけ。
 *
 * ## 比べる相手(向きで結果が変わりうるので、決まった順で 1 回だけ比べる)
 *
 * 仲間をノートの番号の順(`entryOrder`、同じなら lid)に並べ、先頭は 2 番目と、ほかは先頭と比べる。
 * 先頭と 2 番目の組は 1 回だけ比べ、その結果を両方の行に使う。
 *
 * ⚠ **pure module**。本文を読むのは呼び手(`adapter`)。
 */
import { parseFrontmatter } from '@features/markdown/frontmatter';
import { diffLines } from '@features/revision/line-patch';

/** 1 行に見せる字の上限(これを超えたら「…」を付けて切る)。 */
export const DIVERGE_LINE_MAX = 30;

export interface DivergeMember {
  readonly lid: string;
  /** ノートの番号の順(`EntryMeta.entryOrder`)。 */
  readonly entryOrder: number;
  /** 本文。⚠ 読めなかった時は `null`(その組は字を出さない)。 */
  readonly body: string | null;
}

/** 比べる形の行(先頭の設定を外し、空白をそろえ、空行を捨てる)。 */
export function divergeLines(body: string): string[] {
  const fm = parseFrontmatter(body);
  const text = fm.found ? fm.body : body;
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/gu, ' ').trim();
    if (line !== '') out.push(line);
  }
  return out;
}

/** 1 行を「」に入れる形。長い行は字で「…」を付けて切る。 */
function quote(line: string): string {
  const chars = Array.from(line);
  const shown = chars.length > DIVERGE_LINE_MAX ? `${chars.slice(0, DIVERGE_LINE_MAX - 1).join('')}…` : line;
  return `「${shown}」`;
}

/**
 * 塊を見せる字(決まり 5)。1 行なら「X」、2 行以上は頭と尻尾(尻尾が頭と同じ字なら頭と違う最初の行)と省いた行数。
 * ⚠ 塊は空でないこと。
 */
export function blockText(lines: readonly string[]): string {
  const head = lines[0]!;
  if (lines.length === 1) return quote(head);
  let tailIndex = lines.length - 1;
  if (lines[tailIndex] === head) {
    const other = lines.findIndex((l, i) => i > 0 && l !== head);
    if (other !== -1) tailIndex = other;
  }
  const skipped = lines.length - 2;
  return `${quote(head)}…${quote(lines[tailIndex]!)}${skipped > 0 ? `(ほか ${String(skipped)} 行)` : ''}`;
}

/**
 * 2 件を比べて、最初に分かれる所を両側の字で返す。分かれ所が無ければ `null`(何も出さない)。
 * ⚠ 向きで結果が変わりうる ── 呼び手は決まった順で 1 回だけ呼ぶ。
 */
export function firstDivergence(a: string, b: string): { readonly a: string; readonly b: string } | null {
  const la = divergeLines(a);
  const lb = divergeLines(b);
  const inA = new Set(la);
  const inB = new Set(lb);
  const patch = diffLines(la.map((l) => `${l}\n`).join(''), lb.map((l) => `${l}\n`).join(''));
  let ia = 0;
  let delA: string[] = [];
  let insB: string[] = [];
  const flush = (): { a: string; b: string } | null => {
    // 決まり 1 の ⚠ ── 相手のどこかに同じ字が在る行は分かれ所に数えない
    const onlyA = delA.filter((l) => !inB.has(l));
    const onlyB = insB.filter((l) => !inA.has(l));
    delA = [];
    insB = [];
    if (onlyA.length === 0 && onlyB.length === 0) return null;
    // 決まり 2 ── 無い側は「無い」と書く
    if (onlyA.length === 0) return { a: `${blockText(onlyB)}と一致する行はありません`, b: `違う行: ${blockText(onlyB)}` };
    if (onlyB.length === 0) return { a: `違う行: ${blockText(onlyA)}`, b: `${blockText(onlyA)}と一致する行はありません` };
    // 行数が同じ塊は上から 1 対 1 に当たる ── 最初の 1 行どうしを見せる(頭と尻尾は行数が違う塊だけ。決まり 5)
    if (onlyA.length === onlyB.length) return { a: `違う行: ${quote(onlyA[0]!)}`, b: `違う行: ${quote(onlyB[0]!)}` };
    return { a: `違う行: ${blockText(onlyA)}`, b: `違う行: ${blockText(onlyB)}` };
  };
  for (const op of patch.ops) {
    if (typeof op === 'number' && op > 0) {
      const got = flush();
      if (got !== null) return got;
      ia += op;
    } else if (typeof op === 'number') {
      delA.push(...la.slice(ia, ia - op));
      ia -= op;
    } else {
      insB.push(...op.map((l) => l.replace(/\n$/u, '')));
    }
  }
  return flush();
}

/**
 * 同じ題名の仲間それぞれに添える字(lid → 字)。字が無い(分かれ所が無い・本文を読めなかった)lid は入らない。
 * ⚠ 仲間が 2 件未満なら空。
 */
export function sameTitleDivergence(members: readonly DivergeMember[]): Map<string, string> {
  const out = new Map<string, string>();
  if (members.length < 2) return out;
  const ranked = [...members].sort((x, y) => x.entryOrder - y.entryOrder || (x.lid < y.lid ? -1 : 1));
  const first = ranked[0]!;
  for (let i = 1; i < ranked.length; i++) {
    const m = ranked[i]!;
    if (first.body === null || m.body === null) continue;
    const d = firstDivergence(first.body, m.body);
    if (d === null) continue;
    // 先頭の字は 2 番目との組から(同じ組を 2 度比べない)
    if (i === 1) out.set(first.lid, d.a);
    out.set(m.lid, d.b);
  }
  return out;
}
