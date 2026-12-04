/**
 * 🔴 **「今日 / 明日 / 今週末 / 来週」を日付にする**(user 指示 2026-08-23)。
 *
 * > 「**日付の記法としては入力がめんどくさいから、日付と時刻を簡単に入力できるし、
 * > ついてくるツールとか用意されてもいいかも**」
 *
 * 予定に付ける日付は**ほとんどが数日以内**なので、格子から選ばせる前に
 * **名前で選ばせる**。⚠ 「めんどくさい」の中身は「数字を打つこと」なので、
 * ここが効かないと道具を足した意味が無い。
 *
 * ## ⚠ 語の意味を、ここで**決めて書き残す**
 *
 * 「今週末」「来週」は人によって指す日が違う。⚠ **決めずに実装すると、
 * 実装した本人しか知らない規則が画面に出る**ので、ここに明記して test で pin する。
 *
 * | 語 | 決めた意味 | 迷いどころ |
 * |---|---|---|
 * | 今日 | その日 | ── |
 * | 明日 | 翌日 | ── |
 * | **今週末** | **次に来る土曜**(土曜なら当日) | ⚠ 日曜に押すと **6 日後**(次の土曜)。過去は返さない |
 * | **来週** | **次に来る月曜**(月曜なら 7 日後) | ⚠ 「来週」は必ず**今週より後** ── 月曜に押して当日を返すと「来週」ではない |
 *
 * 🔑 **どれも今日より前を返さない。** 予定を過去に置く近道は要らない
 * (過去に置きたい人は日付欄に打つ)。
 *
 * 🔑 **pure module**。⚠ `new Date()` を内部で読まない ── 呼び側が渡す
 * (読むと test が「実行した日」で変わる。CLAUDE.md「『今年』は引数で渡す」)。
 */
import { dateKey } from './month-grid';

/** 近道の並び。⚠ **画面の並び順そのもの**(近い順)。 */
export const DATE_SHORTCUTS = [
  { id: 'today', label: '今日' },
  { id: 'tomorrow', label: '明日' },
  { id: 'weekend', label: '今週末' },
  { id: 'next-week', label: '来週' },
] as const;

export type DateShortcut = (typeof DATE_SHORTCUTS)[number]['id'];

export function isDateShortcut(v: string): v is DateShortcut {
  return DATE_SHORTCUTS.some((s) => s.id === v);
}

/** 何日先か。⚠ 規則はここ 1 か所(表と実装を別々に書かない)。 */
function daysAhead(id: DateShortcut, dow: number): number {
  switch (id) {
    case 'today':
      return 0;
    case 'tomorrow':
      return 1;
    /**
     * 次に来る土曜(`dow === 6`)。⚠ 土曜なら **0**(当日)。
     *
     * ⚠ **`% 7` は書かない**(2026-08-23 の変異試験 T9 が教えた)── 1 稿目は
     *   `(6 - dow + 7) % 7` と書き、「日曜で 6 になるから要る」と**注釈まで付けた**が、
     *   `dow` は 0〜6 なので `6 - dow` は**もともと 0〜6** ── 剰余は 1 度も効かない。
     * 🔑 CLAUDE.md「**『これが無いと壊れる』と書く前に、外して壊れるのを見る**」
     *   ── 見ないなら書かない(no-op は必ず SURVIVED になる)。
     */
    case 'weekend':
      return 6 - dow;
    /**
     * 次に来る月曜(`dow === 1`)。🔴 **月曜なら 7**(当日ではない)──
     * 「来週」は必ず今週より後である。
     * ⚠ `(1 - dow + 7) % 7` は月曜で 0 になるので、そこだけ 7 へ持ち上げる。
     */
    case 'next-week': {
      const d = (1 - dow + 7) % 7;
      return d === 0 ? 7 : d;
    }
  }
}

/**
 * 近道を `YYYY-MM-DD` にする。
 *
 * ⚠ **`Date` の日付だけを動かす**(時・分・秒には触らない)── 触ると
 *   夏時間の切り替わり日に 1 日ずれる箱がある。
 * 🔑 組み立ては `dateKey` 1 本(カレンダーの升目と**同じ関数**)── 別々に
 *   桁を詰めると、月末や 1 桁の月で**同じ日が別の字**になる(CLAUDE.md §7)。
 */
export function shortcutDate(id: DateShortcut, now: Date): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() + daysAhead(id, now.getDay()));
  return dateKey(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/**
 * 🔴 **時刻の近道**(#2153 段 2)── 朝 / 昼 / 夕方 / +1時間 / 時刻なし。
 *
 * | id | 決めた意味 | 迷いどころ |
 * |---|---|---|
 * | 朝 | `09:00` | ── |
 * | 昼 | `13:00` | ⚠ 正午ちょうどではなく昼休み明け(打ち合わせを置きやすい時刻) |
 * | 夕方 | `17:00` | ── |
 * | **+1時間** | `now` の 60 分後を **5 分単位で切り上げ** | ⚠ 切り上げ(1 時間より前にしない)。**日をまたげば翌日の日付も返す** |
 * | 時刻なし | 時刻を空にする | ── |
 *
 * 🔑 pure。`now` は呼ぶ側が渡す(`shortcutDate` と同じ)。
 */
export const TIME_SHORTCUTS = [
  { id: 'morning', label: '朝 09:00' },
  { id: 'noon', label: '昼 13:00' },
  { id: 'evening', label: '夕方 17:00' },
  { id: 'plus-1h', label: '+1時間' },
  { id: 'clear', label: '時刻なし' },
] as const;

export type TimeShortcut = (typeof TIME_SHORTCUTS)[number]['id'];

export function isTimeShortcut(v: string): v is TimeShortcut {
  return TIME_SHORTCUTS.some((s) => s.id === v);
}

/** `+1時間` の丸めの刻み(分)。 */
export const PLUS_HOUR_STEP_MINUTES = 5;

/** 時計の字 `HH:MM`(経過の字ではない ── 経過は `elapsed-text.ts`)。 */
const hhmm = (h: number, m: number): string => [h, m].map((n) => String(n).padStart(2, '0')).join(':');

/**
 * 時刻の近道を値にする。`time` は `HH:MM`(時刻なしは `null`)。
 * `date` は**日付も動かすときだけ** `YYYY-MM-DD`(`+1時間` だけ。ほかは `null` = 日付欄はそのまま)。
 *
 * ⚠ `+1時間` の日付は**日をまたいだときも必ず返す**(今日の日付も返す)── 日付欄が明日のまま
 *   `+1時間` を押したとき、「1 時間後」は今日なので、日付欄を今日へ合わせる。
 */
export function shortcutTime(id: TimeShortcut, now: Date): { readonly time: string | null; readonly date: string | null } {
  switch (id) {
    case 'morning':
      return { time: '09:00', date: null };
    case 'noon':
      return { time: '13:00', date: null };
    case 'evening':
      return { time: '17:00', date: null };
    case 'clear':
      return { time: null, date: null };
    case 'plus-1h': {
      const step = PLUS_HOUR_STEP_MINUTES * 60_000;
      // ⚠ 秒・ミリ秒も切り上げの対象(10:00:30 の 1 時間後は 11:05)
      const at = new Date(Math.ceil((now.getTime() + 60 * 60_000) / step) * step);
      return { time: hhmm(at.getHours(), at.getMinutes()), date: dateKey(at.getFullYear(), at.getMonth() + 1, at.getDate()) };
    }
  }
}

/**
 * 🔴 **所要時間の近道**(#2153 段 2)── 開始時刻から終了時刻を 1 押しで決める。`minutes: null` = 終了なし。
 * ⚠ 書く形は `@YYYY-MM-DD HH:mm..HH:mm`(組み立ては `formatLineDate` 1 本)。
 */
export const DURATION_SHORTCUTS = [
  { id: 'plus-30m', label: '+30分', minutes: 30 },
  { id: 'plus-1h', label: '+1時間', minutes: 60 },
  { id: 'plus-2h', label: '+2時間', minutes: 120 },
  { id: 'none', label: '終了なし', minutes: null },
] as const;

export type DurationShortcut = (typeof DURATION_SHORTCUTS)[number]['id'];

/** 1 日の最後の時刻。終了時刻はここで打ち止め(日をまたぐ幅は書かない ── 読む側が逆順として捨てる)。 */
export const LAST_TIME_OF_DAY = '23:59';

/**
 * 開始 `start`(`HH:MM`)の `minutes` 分後を終了時刻にする。
 * ⚠ 23:59 を超えるなら **23:59 で打ち止め**。打ち止めても開始より後にならない(開始が 23:59)なら `null`(終了なし)。
 * ⚠ 開始が読めない字なら `null`(不正な時刻を作らない)。
 */
export function endTimeAfter(start: string, minutes: number): string | null {
  const m = /^(\d{2}):(\d{2})$/.exec(start);
  if (m === null) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59 || !Number.isInteger(minutes) || minutes <= 0) return null;
  const from = h * 60 + mi;
  const to = Math.min(from + minutes, 23 * 60 + 59);
  if (to <= from) return null;
  return hhmm(Math.floor(to / 60), to % 60);
}
