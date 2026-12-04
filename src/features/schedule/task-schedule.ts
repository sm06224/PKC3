/**
 * 🔴 **タスク行に日時を付ける・差し替える・外す**(#2153 段 2)── 閲覧画面のタスク行と
 * 「関連するタスク」のポップオーバーから、編集モードへ入らずに `@YYYY-MM-DD [HH:mm[..HH:mm]]` を書く。
 *
 * - 日時が無い行: 本文の末尾へ足す。⚠ **起点の添え `(起点: …・N回目)` があればその手前**(`scheduleInsertAt`)
 * - 日時がある行: **記法の範囲だけ**差し替える(繰り返し `毎週` などは保つ。期間は単日へ置き換わる)
 * - 日付を空にした: 記法を取り除く(繰り返しの語も記法の一部なので一緒に外れる)
 *
 * 🔑 書き換えは**本文の書き換えの 1 本**(`applyBodyRewrite` の `kind: 'line-date'`)── 画面の保存経路
 *   (`SET_TASK_DATE` → `REQUEST_BODY_REWRITE`)と**同じ関数**を通るので、ここと画面で結果が食い違わない。
 *   読み書きの構文は `readLineDate` / `formatLineDate` の 1 本(この file は字を組み立てない)。
 * 🔑 pure module。
 */
import { applyBodyRewrite } from '../markdown/body-rewrite';
import { readLineDate } from './line-date';

/** ダイアログで選んだ日時。`date` が `null` / 空なら「日時を外す」。 */
export interface TaskSchedulePick {
  readonly date: string | null;
  readonly time?: string | null;
  readonly endTime?: string | null;
}

/** 書き換えに渡す欄(`SET_TASK_DATE` と `kind: 'line-date'` に共通)。 */
export interface TaskScheduleFields {
  readonly date: string | null;
  readonly time?: string | null;
  readonly timeEnd?: string | null;
  readonly until?: string | null;
}

/**
 * 選んだ日時を書き換えの欄にする。⚠ 判断はここ 1 か所(画面の口と pure の口で同じ欄を渡す)。
 * - 外す: `until: null` も渡す(記法まるごと消えるので、期間だけ残す指示にしない ── `unschedule-task` と同じ)
 * - 付ける: 時刻が無ければ終了時刻も無い。時刻があれば終了時刻(無ければ `null` = 幅を外す)を必ず渡す
 *   (渡さないと、書かれていた古い幅が残る場合がある)。期間(`until`)は渡さない = 単日にする。
 */
export function taskScheduleFields(pick: TaskSchedulePick): TaskScheduleFields {
  if (pick.date === null || pick.date === '') return { date: null, until: null };
  const time = pick.time === undefined || pick.time === '' ? null : pick.time;
  return { date: pick.date, time, timeEnd: time === null ? null : (pick.endTime === undefined || pick.endTime === '' ? null : pick.endTime) };
}

/**
 * `line` 行のタスクの日時を書き換えた本文。変わらない・タスク行でない・行が無いなら `null`。
 */
export function setTaskLineSchedule(body: string, line: number, pick: TaskSchedulePick): string | null {
  const openLine = body.split(/\r?\n/)[line];
  if (openLine === undefined) return null;
  return applyBodyRewrite(body, { kind: 'line-date', line, openLine, ...taskScheduleFields(pick) });
}

/** 行に書かれている日時(ダイアログの初期値)。無ければ `null`。期間なら開始の日。 */
export function taskLineSchedule(line: string): { readonly date: string; readonly time: string | null; readonly endTime: string | null } | null {
  const found = readLineDate(line);
  if (found === null) return null;
  return { date: found.date, time: found.time, endTime: found.timeEnd };
}
