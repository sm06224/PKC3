/**
 * 🔴 **前の日の未完了を引き継ぐ**(#1966 4-4。user 裁定 2026-11-16「写して前の日から外す」)。
 *
 * 日付が題名のノート(`2026-11-16`)を開いているとき、いちばん近い前の日付のノートの**未完了のチェック項目**を
 * 今日のノートの末尾へ写し、前の日のノートの側は**引き継いだ印**に変える(同じ未完了が 2 日に残らない)。
 *
 * ## 前の日の行をどう変えるか
 * `- [ ] 見積を送る @2026-11-15` → `- ~~見積を送る @2026-11-15~~ → [2026-11-16](entry:<今日の lid>)`
 * - チェック項目ではなくなる(未完了の数・予定表の札から外れる ── 札はチェック項目の行からだけ作る)
 * - 取り消し線で「済ませたのではなく、送った」と読め、行き先へのリンクで辿れる(片道にしない)
 * - ⚠ 字(日付 `@…` を含む)は 1 字も消さない。消すのではなく包む
 * - 起点の添え(下)が付いた行は、添えを取り消し線の外へ出す(`~~中身~~ (起点: …・2回目) → [今日]`)── 添えの字も消さない
 *
 * ## 🔴 起点の添え(#2153 段 1)── いつから引き継ぎ続けているか
 * 今日へ写した行の末尾に `(起点: [2026-12-01](entry:<起点の lid>)・1回目)` を添える。
 * - 2 回目以降は**起点のリンクをそのまま保ち**、回数だけ 1 つ増やす(直前の日で起点を上書きしない)
 * - 添えの無い行(この仕組みより前のノート)は、写す元の日を起点・1 回目として読む(後方互換)
 * - ふつうの Markdown のリンクなので、他のアプリで開いても字のまま読める
 *
 * ## 🔴 見出しと親子(#2153 段 1)
 * 骨組みの読み方は `task-outline.ts`(関連するタスクの表示と同じ 1 本)。
 * - 親も子も未完了 → 親子のまま写す(字下げは 2 字ずつに揃えた相対の深さ)
 * - 親が完了・子だけ未完了 → 子を写し、親は `- 親の中身 (完了済み)` の**チェックでない行**として添える(文脈を残す)
 * - 直上に見出しがある項目 → 写した塊の中で `**見出し**` の太字の行ごとにまとめる。見出しの無い項目は先頭に並べる
 * ⚠ 前置き(引用 `>`・番号)は落として素のチェック項目にする(前の日の引用の深さを今日へ持ち込まない)。
 *
 * ## 拾う行
 * 読み方は `listTaskItems` と同じ規則(隠しメモ・コード・数式の中は読まない)。中身が空の行は送らない。
 *
 * 🔑 pure module。書込は worker の `carryOverTasks`(2 冊の書換を 1 tx に閉じ込める)が持つ。
 */
import { formatMarkdownLink } from '../markdown/link-format';
import { TASK_LINE } from '../markdown/task-line';
import { isRealCalendarDate } from './schedule-date';
import { CARRY_OVER_LEAD_TEXT, outlineTasks, type OutlineTask } from './task-outline';

/** 今日のノートへ足す見出しの行の頭(画面の字)。 */
export const CARRY_OVER_LEAD = CARRY_OVER_LEAD_TEXT;

export interface CarryOverInput {
  /** 前の日のノート。 */
  readonly from: { readonly lid: string; readonly title: string; readonly body: string };
  /** 今日(開いている日付)のノート。 */
  readonly to: { readonly lid: string; readonly title: string; readonly body: string };
}

export interface CarryOverResult {
  readonly fromBody: string;
  readonly toBody: string;
  /** 写した項目の数(0 なら 2 冊とも入力のまま)。 */
  readonly count: number;
}

/** 行末の起点の添え。`m[1]` = リンクの字(escape のまま)、`m[2]` = 起点の lid、`m[3]` = 回数。 */
const MARKER = /\s*\(起点: \[((?:\\.|[^\]\\])*)\]\(entry:([^)\s]+)\)・(\d+)回目\)\s*$/;

export interface CarryOverOrigin {
  /** 起点の日(`YYYY-MM-DD`)。 */
  readonly originDate: string;
  readonly originLid: string;
  /** 引き継いだ回数(1 以上)。 */
  readonly count: number;
}

/** 中身を「本体」と「起点の添え(書かれたままの字)」に分ける。 */
export function splitCarryOverMarker(text: string): { core: string; marker: string | null } {
  const t = text.endsWith('\r') ? text.slice(0, -1) : text;
  const m = MARKER.exec(t);
  if (m === null) return { core: t, marker: null };
  return { core: t.slice(0, m.index).trimEnd(), marker: m[0].trim() };
}

/**
 * 🔴 **行に日時を書き足す位置**(#2153 段 2)── 起点の添えがあれば**その手前**(添えの前の空白も含めて手前)、
 * 無ければ行末(行末の `\r` の手前)。⚠ 添えは行末に在る形でしか読まれない(`MARKER` は `$` で終わる)ので、
 * 添えの後ろへ `@…` を足すと起点・滞留が読めなくなる。
 */
export function scheduleInsertAt(line: string): number {
  const t = line.endsWith('\r') ? line.slice(0, -1) : line;
  const m = MARKER.exec(t);
  return m === null ? t.length : m.index;
}

/** 起点の添えを除いた中身。 */
export function stripCarryOverMarker(text: string): string {
  return splitCarryOverMarker(text).core;
}

/**
 * 🔴 **行(または中身)から起点を読む**。添えが無い・起点の字が暦に無い日・回数が 0 なら `null`。
 */
export function parseCarryOverOrigin(line: string): CarryOverOrigin | null {
  const t = line.endsWith('\r') ? line.slice(0, -1) : line;
  const m = MARKER.exec(t);
  if (m === null) return null;
  const date = m[1]!.replace(/\\(.)/g, '$1');
  const count = Number(m[3]);
  if (!isRealCalendarDate(date) || !Number.isInteger(count) || count < 1) return null;
  return { originDate: date, originLid: m[2]!, count };
}

const dayNumber = (d: string): number =>
  Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;

/**
 * 🔴 **滞留日数**(起点の日から基準の日までの暦の日数)。どちらかが暦に無い日・基準が起点より前なら `null`。
 */
export function carryOverAgeDays(originDate: string, baseDate: string): number | null {
  if (!isRealCalendarDate(originDate) || !isRealCalendarDate(baseDate)) return null;
  const days = Math.round(dayNumber(baseDate) - dayNumber(originDate));
  return days < 0 ? null : days;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 基準の日 ── 開いているノートの題名が日付ならその日、それ以外は端末の今日。 */
export function carryOverBaseDate(title: string, now: Date): string {
  if (isRealCalendarDate(title)) return title;
  return `${String(now.getFullYear())}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export type CarryOverLevel = 'normal' | 'warn' | 'stale';

/** 滞留の段(0〜2 日 = ふつう / 3〜6 日 = 注意 / 7 日以上 = 強い注意)。 */
export function carryOverLevel(days: number): CarryOverLevel {
  if (days >= 7) return 'stale';
  if (days >= 3) return 'warn';
  return 'normal';
}

export interface CarryOverBadge {
  readonly text: string;
  /** `title` と読み上げの名前(色に頼らず伝える)。 */
  readonly label: string;
  /** 完了した項目は `done`(警告の色を付けない)。 */
  readonly level: CarryOverLevel | 'done';
}

/** 閲覧画面の滞留バッジの字と段(描く側は字を置くだけ)。 */
export function carryOverBadge(origin: CarryOverOrigin, baseDate: string, done: boolean): CarryOverBadge {
  const days = carryOverAgeDays(origin.originDate, baseDate);
  const times = `引き継ぎ ${String(origin.count)} 回目`;
  const tail = '。押すと関連するタスクを表示します';
  if (done) {
    return { text: `済 (${String(origin.count)}回目)`, label: `${origin.originDate} から引き継いだ項目(${times}・完了済み)${tail}`, level: 'done' };
  }
  if (days === null) {
    return { text: `${String(origin.count)}回目`, label: `${origin.originDate} から引き継いでいます(${times})${tail}`, level: 'normal' };
  }
  const text = origin.count >= 2 ? `${String(days)}日滞留 (${String(origin.count)}回目)` : `${String(days)}日滞留`;
  return { text, label: `${origin.originDate} から ${String(days)} 日滞留(${times})${tail}`, level: carryOverLevel(days) };
}

/** 今日へ写す行の末尾の添え。添えがあれば起点を保って回数を増やし、無ければ写す元を起点・1 回目にする。 */
function nextMarker(marker: string | null, from: { lid: string; title: string }): string {
  if (marker !== null) {
    const m = MARKER.exec(marker);
    if (m !== null) return `(起点: [${m[1]!}](entry:${m[2]!})・${String(Number(m[3]) + 1)}回目)`;
  }
  return `(起点: ${formatMarkdownLink(from.title, `entry:${from.lid}`)}・1回目)`;
}

/** 太字の区切りの字(`**` を中に持ち込まない)。 */
const labelText = (s: string): string => s.replace(/\*+/g, '').trim();

export function carryOverTasks(input: CarryOverInput): CarryOverResult {
  const { from, to } = input;
  const tasks = outlineTasks(from.body);
  const lines = from.body.split('\n');
  const toLink = formatMarkdownLink(to.title, `entry:${to.lid}`);
  /** 写す項目(添字 → 今日の行の中身)。 */
  const moved = new Map<number, string>();
  tasks.forEach((t, i) => {
    if (t.done || t.carried) return;
    const raw = lines[t.line];
    if (raw === undefined) return;
    const cr = raw.endsWith('\r') ? '\r' : '';
    const line = cr === '' ? raw : raw.slice(0, -1);
    const m = TASK_LINE.exec(line);
    if (m === null) return;
    const rest = line.slice(m[0].length).trim();
    const { core, marker } = splitCarryOverMarker(rest);
    // 中身が空のチェック(`- [ ]` だけ)は送らない
    if (core.trim() === '') return;
    lines[t.line] = `${m[1]}~~${core.trim()}~~${marker === null ? '' : ` ${marker}`} → ${toLink}${cr}`;
    moved.set(i, `- [ ] ${core.trim()} ${nextMarker(marker, from)}`);
  });
  if (moved.size === 0) return { fromBody: from.body, toBody: to.body, count: 0 };

  // 🔴 写す行と、文脈として添える親(完了済み・引き継ぎ済み)を決める
  const included = new Map<number, string>(moved);
  for (const i of moved.keys()) {
    let p = tasks[i]!.parent;
    while (p !== null) {
      const a: OutlineTask = tasks[p]!;
      if (!included.has(p) && (a.done || a.carried)) {
        included.set(p, `- ${stripCarryOverMarker(a.text)} (${a.done ? '完了済み' : '引き継ぎ済み'})`);
      }
      p = a.parent;
    }
  }
  const depthOf = (i: number): number => {
    let d = 0;
    let p = tasks[i]!.parent;
    while (p !== null) {
      if (included.has(p)) d += 1;
      p = tasks[p]!.parent;
    }
    return d;
  };
  /** 区切り(見出し・太字)ごとにまとめる。見出しの無い項目は先頭。 */
  const groupOf = (i: number): number => {
    const s = tasks[i]!.section;
    return s === null || s.kind === 'lead' ? -1 : s.line;
  };
  const order = [...included.keys()].sort((a, b) => a - b);
  const groups: number[] = [];
  for (const i of order) {
    const g = groupOf(i);
    if (g !== -1 && !groups.includes(g)) groups.push(g);
  }
  const out: string[] = [`${CARRY_OVER_LEAD}${formatMarkdownLink(from.title, `entry:${from.lid}`)}`];
  const emit = (g: number): void => {
    for (const i of order) if (groupOf(i) === g) out.push(`${'  '.repeat(depthOf(i))}${included.get(i)!}`);
  };
  emit(-1);
  for (const g of groups) {
    const sec = tasks.find((t) => t.section?.line === g)!.section!;
    const label = labelText(sec.text);
    // ⚠ 太字の行の前は空行 ── 無いと前の項目の続きの行として読まれる
    out.push('');
    if (label !== '') out.push(`**${label}**`);
    emit(g);
  }

  const eol = to.body.includes('\r\n') ? '\r\n' : '\n';
  const base = to.body.replace(/(?:\r?\n)+$/, '');
  const block = out.join(eol);
  const toBody = base === '' ? `${block}${eol}` : `${base}${eol}${eol}${block}${eol}`;
  return { fromBody: lines.join('\n'), toBody, count: moved.size };
}
