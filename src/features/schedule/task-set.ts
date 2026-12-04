/**
 * 🔴 **タスクセット**(#2153 段 3)── 繰り返し使うチェックリストの束を、日付ノートや任意のノートへ 1 操作で展開する。
 *
 * ## テンプレート(スニペット)との違い
 * テンプレートは任意の字を挿すだけ。タスクセットは「チェックリストの束」に絞り、展開のときに
 * ①当日の日付・時刻を埋める ②セットの名前の太字の行でまとめる ③閲覧画面でセットごとの進捗を数える
 * ④未完了を翌日へ引き継ぐとき、セットのまとまりを保つ(段 1 の太字の区切りの読み方にそのまま乗る)。
 *
 * ## 定義の置き場(DB の形は変えない)
 * タグ `#taskset`(または frontmatter の `tags` に `taskset`)が付いた**ふつうのノート**が定義である。
 * 書き方はふつうの Markdown のチェックリスト(親子の字下げ・時刻の書き方つき)。同期・履歴・検索・書き出しはそのまま効く。
 * 定義が 0 件でも試せるように、組み込みのサンプル(`SAMPLE_TASK_SETS`)を持つ。
 *
 * ## 時刻の書き方(展開のときに埋める)
 * | 書き方 | 展開後 |
 * |---|---|
 * | `@09:00` / `@09:00..09:30` | `@<基準日> 09:00` / `@<基準日> 09:00..09:30` |
 * | `@+0m` / `@+30m` / `@+1h` / `@+1h30m` | 開始時刻からの時刻(`@<基準日> HH:mm`) |
 * | `@+0m..+30m` | 開始時刻からの幅(`@<基準日> HH:mm..HH:mm`) |
 * - 基準日は開いているノートの題名が日付ならその日、それ以外は端末の今日(`carryOverBaseDate` の 1 本)
 * - 23:59 を超える時刻は 23:59 で打ち止め。終わりが始まり以下なら終わりを書かない(段 2 の `endTimeAfter` と同じ規律)
 * - 開始時刻なしで展開したときは、相対の書き方を**外す**(時刻の無い項目として展開する)
 * - `@2026-12-04 …` のように日付まで書いた行・時刻の無い行はそのまま
 *
 * 🔑 pure module。`now` は呼ぶ側が渡す。字の組み立ては `formatLineDate` の 1 本。
 */
import { collectEntryTags } from '../flavor/entry-tags';
import { sameTag } from '../flavor/tags';
import { appendBlock } from '../markdown/text-ops';
import { stripCarryOverMarker } from './carry-over';
import { formatLineDate } from './line-date';
import { outlineTasks } from './task-outline';

/** 定義のノートに付けるタグ。 */
export const TASK_SET_TAG = 'taskset';
/** 展開した塊の頭の太字の字(`**タスクセット: <名前>**`)。 */
export const TASK_SET_LEAD = 'タスクセット: ';
/** 開始時刻を「いま」から決めるときの丸めの刻み(分)。 */
export const TASK_SET_START_STEP_MINUTES = 5;

export interface TaskSetItem {
  /** 親子の深さ(0 始まり)。 */
  readonly depth: number;
  /** 印を除いた中身(時刻の書き方はそのまま)。 */
  readonly text: string;
}

export interface TaskSetDef {
  /** サンプルなら id、自分のタスクセットなら lid。 */
  readonly key: string;
  readonly name: string;
  readonly sample: boolean;
  readonly items: readonly TaskSetItem[];
}

/** 本文のタグ(文書タグ + 本文中タグ)に `taskset` があるか。⚠ 判定はタグの集約の 1 本(`collectEntryTags`)。 */
export function isTaskSetNote(body: string): boolean {
  return collectEntryTags(body).all.some((t) => sameTag(t, TASK_SET_TAG));
}

/** 太字の行の中へ持ち込めない字を落とした名前(空なら `タスクセット`)。 */
export function taskSetName(title: string): string {
  const s = title.replace(/\*+/g, '').replace(/\s+/g, ' ').trim();
  return s === '' ? 'タスクセット' : s;
}

/**
 * 定義の本文からチェック項目を読む。読み方はチェック項目の骨組みの 1 本(`outlineTasks`)── 隠しメモ・コードの中は読まない。
 * ⚠ 完了の印 `- [x]` は読まない(展開するときはすべて未完了)。引き継ぎの印・文脈の行・中身が空の項目は入れない。
 */
export function taskSetItems(body: string): TaskSetItem[] {
  const tasks = outlineTasks(body);
  const keep = new Set<number>();
  tasks.forEach((t, i) => {
    if (!t.carried && !t.context && stripCarryOverMarker(t.text).trim() !== '') keep.add(i);
  });
  const out: TaskSetItem[] = [];
  for (const i of [...keep].sort((a, b) => a - b)) {
    let depth = 0;
    let p = tasks[i]!.parent;
    while (p !== null) {
      if (keep.has(p)) depth += 1;
      p = tasks[p]!.parent;
    }
    out.push({ depth, text: stripCarryOverMarker(tasks[i]!.text).trim() });
  }
  return out;
}

/** 自分のノートからタスクセットを作る(項目が 0 件なら `null`)。 */
export function taskSetFromNote(lid: string, title: string, body: string): TaskSetDef | null {
  const items = taskSetItems(body);
  if (items.length === 0) return null;
  return { key: lid, name: taskSetName(title), sample: false, items };
}

/** 🔴 組み込みのサンプル(定義のノートが無くても試せる)。⚠ 本文はふつうの Markdown(定義のノートと同じ読み方を通す)。 */
export const SAMPLE_TASK_SETS: readonly { readonly id: string; readonly name: string; readonly body: string }[] = [
  {
    id: 'sample-morning',
    name: '朝の立ち上げ',
    body: [
      '- [ ] メールとメッセージを確認する @+0m..+15m',
      '- [ ] 今日の予定を見直す @+15m..+25m',
      '- [ ] 優先する 3 件を決める @+25m..+30m',
    ].join('\n'),
  },
  {
    id: 'sample-meeting',
    name: '会議の準備',
    body: [
      '- [ ] 議題と目的を確かめる @+0m..+10m',
      '- [ ] 資料に目を通す @+10m..+30m',
      '- [ ] 決めたいことを 1 行で書く',
      '  - [ ] 担当と期限の案を用意する',
    ].join('\n'),
  },
  {
    id: 'sample-release',
    name: '公開前チェック',
    body: [
      '- [ ] テストがすべて通る',
      '- [ ] 変更点の説明を書いた',
      '- [ ] 狭い画面と広い画面で表示を確かめた',
      '- [ ] 元に戻す手順を確かめた',
    ].join('\n'),
  },
];

export function sampleTaskSets(): TaskSetDef[] {
  return SAMPLE_TASK_SETS.map((s) => ({ key: s.id, name: s.name, sample: true, items: taskSetItems(s.body) }));
}

/** 「新しいタスクセットを作る」で作るノートの題名と本文。 */
export const NEW_TASK_SET_TITLE = '新しいタスクセット';
export function newTaskSetBody(): string {
  return [
    `#${TASK_SET_TAG}`,
    '',
    '- [ ] 最初にやること @+0m..+15m',
    '- [ ] 決まった時刻にやること @09:00',
    '- [ ] 親の項目',
    '  - [ ] 子の項目',
    '',
  ].join('\n');
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
/** 時計の字(経過の字ではない)。 */
const clock = (minutes: number): string => [Math.floor(minutes / 60), minutes % 60].map(pad2).join(':');
const LAST_MINUTE = 23 * 60 + 59;

/** `HH:MM` を分にする(読めなければ `null`)。 */
function minutesOf(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m === null) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/** `+1h30m` を分にする(読めなければ `null`)。 */
function offsetOf(s: string): number | null {
  const m = /^\+(?:(\d{1,2})h)?(?:(\d{1,4})m)?$/.exec(s);
  if (m === null || (m[1] === undefined && m[2] === undefined)) return null;
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
}

/** 🔴 「いま」の開始時刻 ── `now` を 5 分単位で切り上げる(日をまたぐなら 23:55 で止める)。 */
export function taskSetStartNow(now: Date): string {
  const at = now.getHours() * 60 + now.getMinutes() + (now.getSeconds() > 0 || now.getMilliseconds() > 0 ? 1 : 0);
  const step = TASK_SET_START_STEP_MINUTES;
  return clock(Math.min(Math.ceil(at / step) * step, LAST_MINUTE - (LAST_MINUTE % step)));
}

/** 時刻の書き方 1 つ(`@` の後ろ)。始まりの字(`+…` か `HH:MM`)と、任意の終わり。 */
const TOKEN = /(^|\s)@((?:\+[0-9hm]+|\d{1,2}:\d{2})(?:\.\.(?:\+[0-9hm]+|\d{1,2}:\d{2}))?)(?=\s|$)/g;

/**
 * 🔴 **1 行の時刻の書き方を展開する**。⚠ インラインコード(`` `…` ``)の中は触らない。
 * @param startTime 相対の書き方の起点(`HH:MM`)。`null` = 開始時刻なし(相対の書き方を外す)
 */
export function expandTaskSetTimes(text: string, baseDate: string, startTime: string | null): string {
  const start = startTime === null ? null : minutesOf(startTime);
  const resolve = (part: string): { min: number; relative: boolean } | null => {
    if (part.startsWith('+')) {
      const off = offsetOf(part);
      if (off === null) return null;
      return { min: start === null ? -1 : Math.min(start + off, LAST_MINUTE), relative: true };
    }
    const m = minutesOf(part);
    return m === null ? null : { min: m, relative: false };
  };
  return text
    .split(/(`[^`]*`)/)
    .map((seg, i) =>
      i % 2 === 1
        ? seg
        : seg.replace(TOKEN, (all, lead: string, body: string) => {
            const [a, b] = body.split('..') as [string, string | undefined];
            const from = resolve(a);
            const to = b === undefined ? null : resolve(b);
            if (from === null || (b !== undefined && to === null)) return all;
            // 開始時刻なしの相対の書き方は外す(前の空白ごと)
            if (from.relative && start === null) return '';
            const time = clock(from.min);
            let end: string | null = null;
            if (to !== null && !(to.relative && start === null)) {
              // ⚠ 終わりは始まりより後に限る(夜をまたぐ幅は作らない ── 段 2 の `endTimeAfter` と同じ規律)
              end = to.min > from.min ? clock(to.min) : null;
            }
            return `${lead}${formatLineDate(baseDate, time, null, null, null, end)}`;
          }),
    )
    .join('')
    .replace(/[ \t]+$/, '');
}

export interface ExpandTaskSetInput {
  readonly name: string;
  readonly items: readonly TaskSetItem[];
  /** 基準日(`YYYY-MM-DD`)。 */
  readonly baseDate: string;
  /** 開始時刻(`HH:MM`)。`null` = 開始時刻なし。 */
  readonly startTime: string | null;
}

/**
 * 🔴 **展開する塊**(`**タスクセット: <名前>**` + 未完了のチェック項目)。字下げは 2 字ずつ。
 * ⚠ 太字の行は段 1 の区切りの読み方(`sectionOf` の太字)に当たる ── 翌日へ引き継ぐときもこの名前でまとまる。
 */
export function expandTaskSet(input: ExpandTaskSetInput): string {
  const out = [`**${TASK_SET_LEAD}${taskSetName(input.name)}**`];
  for (const it of input.items) {
    const text = expandTaskSetTimes(it.text, input.baseDate, input.startTime);
    if (text.trim() === '') continue;
    out.push(`${'  '.repeat(it.depth)}- [ ] ${text}`);
  }
  return out.join('\n');
}

/** 本文の末尾へ塊を足した結果(空行を挟む。空の本文なら先頭から)。⚠ 画面の追記(`APPEND_TO_ENTRY`)と同じ `appendBlock`。 */
export function appendTaskSet(body: string, block: string): string {
  return appendBlock(body, null, block);
}

export interface TaskSetProgress {
  /** 太字の行の行番号(0 始まり)。 */
  readonly line: number;
  readonly name: string;
  readonly done: number;
  readonly total: number;
}

/**
 * 🔴 **セットごとの進捗**。区切りの読み方は骨組みの 1 本(`outlineTasks` の太字の区切り)── 引き継ぎと同じ。
 * ⚠ 数えるのはチェック項目だけ(引き継いだ印・文脈の行は数えない)。項目が 0 件のセットは返さない。
 */
export function taskSetProgress(body: string): TaskSetProgress[] {
  if (!body.includes(TASK_SET_LEAD)) return [];
  const map = new Map<number, { name: string; done: number; total: number }>();
  for (const t of outlineTasks(body)) {
    const s = t.section;
    if (s === null || s.kind !== 'label' || !s.text.startsWith(TASK_SET_LEAD)) continue;
    if (t.carried || t.context) continue;
    const g = map.get(s.line) ?? { name: s.text.slice(TASK_SET_LEAD.length).trim(), done: 0, total: 0 };
    g.total += 1;
    if (t.done) g.done += 1;
    map.set(s.line, g);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([line, g]) => ({ line, ...g }));
}

/** 進捗の字(`2 / 5`、全部済めば `5 / 5 完了`)。 */
export function taskSetProgressText(p: { readonly done: number; readonly total: number }): string {
  const base = `${String(p.done)} / ${String(p.total)}`;
  return p.total > 0 && p.done >= p.total ? `${base} 完了` : base;
}
