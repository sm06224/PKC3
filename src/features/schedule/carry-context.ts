/**
 * 🔴 **関連するタスク**(#2153 段 1)── 引き継いだ項目を押したとき、同じ見出し・同じ親の下の
 * 完了済み・未完了のタスクを並べる(閲覧画面のポップオーバーの中身)。
 *
 * - **このノートの中**: 押した項目と同じ区切り(見出し・太字・引き継ぎの塊)の項目を、親子の深さつきで並べる
 * - **起点のノートの中**: 起点のノートで同じ中身の「引き継いだ印」の行を探し、その区切りの項目を並べる
 *   (引き継ぎ済みの行も含む)。見つからなければノート全体を並べる
 * - 起点のノートが無い(削除された)ときは、落ちずに「見つかりません」の形で返す
 *
 * 🔑 pure module。骨組みは `task-outline.ts`(引き継ぎと同じ 1 本)、起点の添えは `carry-over.ts`。
 */
import { carryOverBadge, carryOverBaseDate, parseCarryOverOrigin, stripCarryOverMarker, type CarryOverBadge } from './carry-over';
import { outlineTasks, type OutlineTask } from './task-outline';
import { taskLineSchedule } from './task-schedule';

export interface RelatedTask {
  readonly line: number;
  /** 中身(起点の添えは除く)。 */
  readonly text: string;
  readonly done: boolean;
  /** 前の日の側で引き継いだ印に変わった行。 */
  readonly carried: boolean;
  /** 区切りの中での親子の深さ(0 = いちばん上)。 */
  readonly depth: number;
  /** 押した項目そのもの(起点のノートでは、同じ中身の行)。 */
  readonly self: boolean;
}

export interface RelatedGroup {
  /** 区切りの字(見出し・太字・`前の日から引き継ぎ`)。区切りが無ければ `null`。 */
  readonly section: string | null;
  /** 押した項目の親の中身(無ければ `null`)。 */
  readonly parent: string | null;
  readonly items: readonly RelatedTask[];
  readonly done: number;
  readonly total: number;
  /** 引き継ぎ済みの数(`total` に含む)。 */
  readonly carried: number;
}

const depthIn = (tasks: readonly OutlineTask[], i: number, members: ReadonlySet<number>): number => {
  let d = 0;
  let p = tasks[i]!.parent;
  while (p !== null) {
    if (members.has(p)) d += 1;
    p = tasks[p]!.parent;
  }
  return d;
};

function groupOf(tasks: readonly OutlineTask[], selfIndex: number | null): RelatedGroup {
  const sec = selfIndex === null ? undefined : tasks[selfIndex]!.section;
  const idx: number[] = [];
  tasks.forEach((t, i) => {
    if (selfIndex === null || (t.section?.line ?? -1) === (sec?.line ?? -1)) idx.push(i);
  });
  const members = new Set(idx);
  const items = idx.map((i) => {
    const t = tasks[i]!;
    return {
      line: t.line,
      text: stripCarryOverMarker(t.text),
      done: t.done,
      carried: t.carried,
      depth: depthIn(tasks, i, members),
      self: i === selfIndex,
    };
  });
  const parentIndex = selfIndex === null ? null : tasks[selfIndex]!.parent;
  return {
    section: selfIndex === null ? null : (sec?.text ?? null),
    parent: parentIndex === null ? null : stripCarryOverMarker(tasks[parentIndex]!.text),
    items,
    done: items.filter((t) => t.done).length,
    total: items.length,
    carried: items.filter((t) => t.carried).length,
  };
}

/** このノートの中で、`line` 行の項目と同じ区切りの項目。`line` が項目でなければ `null`。 */
export function relatedTasksAt(body: string, line: number): RelatedGroup | null {
  const tasks = outlineTasks(body);
  const i = tasks.findIndex((t) => t.line === line);
  if (i < 0) return null;
  return groupOf(tasks, i);
}

/**
 * 起点のノートの中で、`text`(起点の添えを除いた中身)と同じ中身の行を探し、その区切りの項目を返す。
 * 🔑 引き継いだ印の行(`~~中身~~ → …`)を先に探し、無ければチェック項目を探す。どちらも無ければノート全体(`matched: false`)。
 */
export function relatedTasksInOrigin(originBody: string, text: string): RelatedGroup & { readonly matched: boolean } {
  const tasks = outlineTasks(originBody);
  const want = stripCarryOverMarker(text).trim();
  const same = (t: OutlineTask): boolean => stripCarryOverMarker(t.text).trim() === want;
  let i = tasks.findIndex((t) => t.carried && same(t));
  if (i < 0) i = tasks.findIndex(same);
  if (i < 0) return { ...groupOf(tasks, null), matched: false };
  return { ...groupOf(tasks, i), matched: true };
}

export type OriginContext =
  | { readonly status: 'ok'; readonly lid: string; readonly title: string; readonly group: RelatedGroup & { readonly matched: boolean } }
  | { readonly status: 'missing'; readonly lid: string; readonly date: string }
  | { readonly status: 'none' };

export interface CarryContextModel {
  /** 押した項目の中身(添えを除く)。 */
  readonly task: string;
  /** 押した項目の起点(無ければ `null`)。 */
  readonly badge: CarryOverBadge | null;
  readonly here: RelatedGroup;
  readonly origin: OriginContext;
  /** 開いているノート(「日時を決める」が書くノート。#2153 段 2)。 */
  readonly lid: string;
  /** 押した項目の原文の行番号(「日時を決める」が書く行。#2153 段 2)。 */
  readonly line: number;
  /** 押した項目に書かれている日時(無ければ `null`)。「日時を決める」/「日時を変更」と初期値に使う。 */
  readonly schedule: { readonly date: string; readonly time: string | null; readonly endTime: string | null } | null;
}

/** 起点のノートが見つからないときの字(画面と test が同じ字を引く)。 */
export const ORIGIN_MISSING_NOTE = '起点ノートが見つかりません(削除された可能性があります)';

/**
 * 🔴 **ポップオーバーの中身を組む**(描く側は字を置くだけ)。
 * `origin` は呼ぶ側が読んだ起点のノート(題名と本文。読めなかった・無いなら `null`)。
 * 押した項目に起点の添えが無い、または起点が開いているノート自身なら、起点の側は `none`。
 */
export function buildCarryContext(input: {
  readonly title: string;
  readonly lid: string;
  readonly body: string;
  readonly line: number;
  readonly now: Date;
  readonly origin: { readonly title: string; readonly body: string } | null;
}): CarryContextModel | null {
  const here = relatedTasksAt(input.body, input.line);
  if (here === null) return null;
  const rawLine = input.body.split('\n')[input.line] ?? '';
  const self = here.items.find((t) => t.self)!;
  const parsed = parseCarryOverOrigin(rawLine);
  const badge = parsed === null ? null : carryOverBadge(parsed, carryOverBaseDate(input.title, input.now), self.done);
  let origin: OriginContext = { status: 'none' };
  if (parsed !== null && parsed.originLid !== input.lid) {
    origin =
      input.origin === null
        ? { status: 'missing', lid: parsed.originLid, date: parsed.originDate }
        : { status: 'ok', lid: parsed.originLid, title: input.origin.title, group: relatedTasksInOrigin(input.origin.body, self.text) };
  }
  return { task: self.text, badge, here, origin, lid: input.lid, line: input.line, schedule: taskLineSchedule(rawLine) };
}
