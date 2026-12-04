/**
 * 🔴 **チェック項目の「骨組み」を読む**(#2153 段 1)── 親子(字下げ)と、項目が属する区切り(見出し)。
 *
 * 前の日の未完了を引き継ぐとき(`carry-over.ts`)と、閲覧画面の「関連するタスク」(`carry-context.ts`)が
 * **同じ 1 本**で読む(§7 ── 「何が親で、どこまでが同じ見出しか」を 2 か所で決めない)。
 *
 * ## 区切り(section)
 * - Markdown の見出し(`#`〜`######`)
 * - 行まるごとの太字(`**作業**`)── 引き継ぎが見出しの代わりに置く控えめな区切り
 * - 引き継ぎの見出しの行(`前の日から引き継ぎ: …`)── 引き継いだ塊の頭
 * ⚠ 隠しメモ・コード・数式の中の行は区切りにも項目にもしない(`hiddenTaskMask` ── チェック項目の正本と同じ)。
 *
 * ## 親子
 * 字下げが浅い直上のチェック項目が親。区切りを越えては親子にしない。
 * ふつうの箇条書き(チェックでない行)は、同じか深い字下げの項目との親子を切る(間に挟まった別の話題)。
 *
 * ## 引き継いだ印の行
 * 前の日の側の `- ~~中身~~ → [2026-11-16](entry:…)` は「引き継ぎ済み」として読む(関連するタスクに並べるため)。
 *
 * 🔑 pure module。行の割り方は `\n`(行番号はチェックの印 `data-pkc-task-line` と同じ物を指す)。
 */
import { hiddenTaskMask } from '../markdown/task-hidden';

/** 引き継ぎの見出しの行の頭(画面の字)。⚠ `carry-over.ts` の `CARRY_OVER_LEAD` と同じ字(循環 import を避けてここに置く)。 */
export const CARRY_OVER_LEAD_TEXT = '前の日から引き継ぎ: ';

const QUOTE = /^(\s*>)+\s?/;
const TASK = /^(\s*)(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s|$)/;
const LIST = /^(\s*)(?:[-*+]|\d+[.)])(?:\s|$)/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const BOLD_LABEL = /^\*\*([^*\s](?:.*[^*\s])?)\*\*\s*$/;
/** 前の日の側の「引き継いだ印」の行(中身・起点の添え・行き先)。 */
const CARRIED_OUT = /^\s*(?:[-*+]|\d+[.)])\s+~~(.*)~~(\s*\(起点: \[(?:\\.|[^\]\\])*\]\(entry:[^)\s]+\)・\d+回目\))? → \[(?:\\.|[^\]\\])*\]\(entry:([^)\s]+)\)\s*$/;

/**
 * 引き継ぎが文脈として添えた親の行(`- 親の中身 (完了済み)`)。⚠ チェック項目ではないが、次の日へもう一度
 * 引き継ぐときに親として読めないと、2 日目で文脈が切れる。
 */
const CONTEXT = /^(\s*)[-*+]\s+(?!\[[ xX]\])(.+?) \((完了済み|引き継ぎ済み)\)\s*$/;

export type TaskSectionKind = 'heading' | 'label' | 'lead';

export interface TaskSection {
  /** 区切りの行番号。 */
  readonly line: number;
  readonly kind: TaskSectionKind;
  /** 見出し・太字の字(引き継ぎの見出しは `前の日から引き継ぎ`)。 */
  readonly text: string;
}

export interface OutlineTask {
  /** 原文の行番号(0 始まり)。 */
  readonly line: number;
  /** 印を除いた中身(前後の空白を落とす。記法はそのまま)。引き継ぎ済みの行は取り消し線の中身。 */
  readonly text: string;
  readonly done: boolean;
  /** 前の日の側で「引き継いだ印」に変わった行(チェック項目ではない)。 */
  readonly carried: boolean;
  /** 引き継いだ先のノートの lid(引き継いだ印の行のときだけ)。 */
  readonly carriedTo: string | null;
  /** 引き継ぎが文脈として添えた親の行(`- 中身 (完了済み)`)。 */
  readonly context: boolean;
  /** 字下げの幅(引用の印を剥がした後。タブは 4)。 */
  readonly indent: number;
  /** 親(この配列の添字)。無ければ `null`。 */
  readonly parent: number | null;
  /** 属する区切り。無ければ `null`。 */
  readonly section: TaskSection | null;
}

const indentOf = (s: string): number => {
  let n = 0;
  for (const ch of s) n += ch === '\t' ? 4 : 1;
  return n;
};

/** 区切りの行なら区切りを返す(⚠ 隠れた行の判定は呼ぶ側)。 */
export function sectionOf(raw: string, line: number): TaskSection | null {
  const s = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  const h = HEADING.exec(s);
  if (h !== null) return { line, kind: 'heading', text: h[2]!.trim() };
  const b = BOLD_LABEL.exec(s.trim());
  if (b !== null && !s.startsWith(' ') && !s.startsWith('\t')) return { line, kind: 'label', text: b[1]!.trim() };
  if (s.startsWith(CARRY_OVER_LEAD_TEXT)) return { line, kind: 'lead', text: CARRY_OVER_LEAD_TEXT.replace(/:\s*$/, '') };
  return null;
}

/** 本文のチェック項目(と引き継ぎ済みの行)を、親子と区切りつきで読む。 */
export function outlineTasks(body: string): OutlineTask[] {
  const out: OutlineTask[] = [];
  if (body === '') return out;
  const lines = body.split('\n');
  const hidden = hiddenTaskMask(body.split(/\r?\n/));
  let section: TaskSection | null = null;
  /** 親の候補(字下げの浅い順)。添字は `out` の物。 */
  const stack: Array<{ indent: number; index: number | null }> = [];
  /** 直前の項目の引用の深さ ── 深さが変われば親子を切る(引用の内と外は別の箇条書き)。 */
  let lastQuote = 0;
  for (let i = 0; i < lines.length; i++) {
    if (hidden[i] === true) continue;
    const raw0 = lines[i]!;
    const raw = raw0.endsWith('\r') ? raw0.slice(0, -1) : raw0;
    if (raw.trim() === '') continue;
    const sec = sectionOf(raw, i);
    if (sec !== null) {
      section = sec;
      stack.length = 0;
      continue;
    }
    const line = raw.replace(QUOTE, '');
    const quote = (/^(?:\s*>)+/.exec(raw)?.[0].match(/>/g) ?? []).length;
    if (quote !== lastQuote) {
      stack.length = 0;
      lastQuote = quote;
    }
    const t = TASK.exec(line);
    const c = t === null ? CARRIED_OUT.exec(line) : null;
    const x = t === null && c === null ? CONTEXT.exec(line) : null;
    if (x !== null) {
      const indent = indentOf(x[1]!);
      while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop();
      const parent = stack.length > 0 ? stack[stack.length - 1]!.index : null;
      out.push({
        line: i,
        text: x[2]!.trim(),
        done: x[3] === '完了済み',
        carried: x[3] !== '完了済み',
        carriedTo: null,
        context: true,
        indent,
        parent,
        section,
      });
      stack.push({ indent, index: out.length - 1 });
      continue;
    }
    if (t !== null || c !== null) {
      const indent = indentOf((t ?? LIST.exec(line))?.[1] ?? '');
      while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop();
      const parent = stack.length > 0 ? stack[stack.length - 1]!.index : null;
      out.push({
        line: i,
        text: t !== null ? line.slice(t[0].length).trim() : c![1]!.trim(),
        done: t !== null && t[2] !== ' ',
        carried: t === null,
        carriedTo: c === null ? null : c[3]!,
        context: false,
        indent,
        parent,
        section,
      });
      stack.push({ indent, index: out.length - 1 });
      continue;
    }
    const l = LIST.exec(line);
    if (l !== null) {
      // ふつうの箇条書きは、同じか深い字下げの項目との親子を切る(親にはならない)
      const indent = indentOf(l[1]!);
      while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop();
      stack.push({ indent, index: null });
      continue;
    }
    // 字下げの無い地の文(段落)は親子を切る。字下げのある行は項目の続き
    if (!/^\s/.test(line)) stack.length = 0;
  }
  return out;
}

/** 親をたどった先頭(根)の添字。 */
export function rootOf(tasks: readonly OutlineTask[], index: number): number {
  let i = index;
  for (let guard = 0; guard < tasks.length; guard++) {
    const p = tasks[i]!.parent;
    if (p === null) return i;
    i = p;
  }
  return i;
}
