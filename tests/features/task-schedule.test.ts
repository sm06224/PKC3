/** @vitest-environment node */
import { describe, expect, it } from 'vitest';
import {
  DURATION_SHORTCUTS,
  endTimeAfter,
  isTimeShortcut,
  shortcutTime,
  TIME_SHORTCUTS,
} from '../../src/features/schedule/date-shortcuts';
import { parseCarryOverOrigin, scheduleInsertAt } from '../../src/features/schedule/carry-over';
import { readLineDate } from '../../src/features/schedule/line-date';
import { setTaskLineSchedule, taskLineSchedule, taskScheduleFields } from '../../src/features/schedule/task-schedule';

const at = (y: number, mo: number, d: number, h: number, mi: number, s = 0): Date => new Date(y, mo - 1, d, h, mi, s);

describe('時刻の近道(#2153 段 2)', () => {
  it('並びと id', () => {
    expect(TIME_SHORTCUTS.map((s) => s.id)).toEqual(['morning', 'noon', 'evening', 'plus-1h', 'clear']);
    expect(isTimeShortcut('noon')).toBe(true);
    expect(isTimeShortcut('today')).toBe(false);
  });
  it('朝 / 昼 / 夕方 は固定の時刻で、日付は動かさない', () => {
    const now = at(2026, 12, 4, 22, 10);
    expect(shortcutTime('morning', now)).toEqual({ time: '09:00', date: null });
    expect(shortcutTime('noon', now)).toEqual({ time: '13:00', date: null });
    expect(shortcutTime('evening', now)).toEqual({ time: '17:00', date: null });
  });
  it('時刻なし は時刻を空にする', () => {
    expect(shortcutTime('clear', at(2026, 12, 4, 10, 0))).toEqual({ time: null, date: null });
  });
  it('+1時間 は 5 分単位で切り上げ、今日の日付も返す', () => {
    expect(shortcutTime('plus-1h', at(2026, 12, 4, 10, 0))).toEqual({ time: '11:00', date: '2026-12-04' });
    expect(shortcutTime('plus-1h', at(2026, 12, 4, 10, 2))).toEqual({ time: '11:05', date: '2026-12-04' });
    expect(shortcutTime('plus-1h', at(2026, 12, 4, 10, 5, 1))).toEqual({ time: '11:10', date: '2026-12-04' });
    expect(shortcutTime('plus-1h', at(2026, 12, 4, 10, 56))).toEqual({ time: '12:00', date: '2026-12-04' });
  });
  it('+1時間 は日をまたげば翌日(月末・年末も)', () => {
    expect(shortcutTime('plus-1h', at(2026, 12, 4, 23, 0))).toEqual({ time: '00:00', date: '2026-12-05' });
    expect(shortcutTime('plus-1h', at(2026, 11, 30, 23, 58))).toEqual({ time: '01:00', date: '2026-12-01' });
    expect(shortcutTime('plus-1h', at(2026, 12, 31, 23, 30))).toEqual({ time: '00:30', date: '2027-01-01' });
  });
});

describe('所要時間の近道と終了時刻', () => {
  it('+30分 / +1時間 / +2時間 / 終了なし', () => {
    expect(DURATION_SHORTCUTS.map((d) => d.minutes)).toEqual([30, 60, 120, null]);
    expect(endTimeAfter('14:00', 30)).toBe('14:30');
    expect(endTimeAfter('14:45', 60)).toBe('15:45');
    expect(endTimeAfter('09:00', 120)).toBe('11:00');
  });
  it('23:59 で打ち止め。打ち止めても開始より後にならなければ終了なし', () => {
    expect(endTimeAfter('23:00', 120)).toBe('23:59');
    expect(endTimeAfter('23:40', 30)).toBe('23:59');
    expect(endTimeAfter('23:59', 30)).toBeNull();
  });
  it('読めない開始時刻からは作らない', () => {
    expect(endTimeAfter('', 30)).toBeNull();
    expect(endTimeAfter('25:00', 30)).toBeNull();
    expect(endTimeAfter('9:00', 30)).toBeNull();
  });
  it('作った幅は読む側が幅として読む', () => {
    const end = endTimeAfter('23:00', 120)!;
    expect(readLineDate(`- [ ] x @2026-12-04 23:00..${end}`)?.timeEnd).toBe('23:59');
  });
});

const MARK = '(起点: [2026-12-01](entry:e-origin)・3回目)';

describe('setTaskLineSchedule', () => {
  it('日時の無い行へ足す(日付だけ / 時刻 / 時間枠)', () => {
    expect(setTaskLineSchedule('- [ ] 見積を送る', 0, { date: '2026-12-05' })).toBe('- [ ] 見積を送る @2026-12-05');
    expect(setTaskLineSchedule('- [ ] 見積を送る', 0, { date: '2026-12-05', time: '09:00' })).toBe('- [ ] 見積を送る @2026-12-05 09:00');
    expect(setTaskLineSchedule('a\n- [ ] 会議\nb', 1, { date: '2026-12-05', time: '14:00', endTime: '15:30' })).toBe(
      'a\n- [ ] 会議 @2026-12-05 14:00..15:30\nb',
    );
  });
  it('時刻が無ければ終了時刻は書かない', () => {
    expect(setTaskLineSchedule('- [ ] x', 0, { date: '2026-12-05', time: null, endTime: '15:00' })).toBe('- [ ] x @2026-12-05');
  });
  it('書かれた日時を差し替える(前後の字は動かさない)', () => {
    expect(setTaskLineSchedule('- [ ] 会議 @2026-12-01 10:00 です', 0, { date: '2026-12-08', time: '13:00', endTime: '14:00' })).toBe(
      '- [ ] 会議 @2026-12-08 13:00..14:00 です',
    );
    // 幅を外す(終了なし)
    expect(setTaskLineSchedule('- [ ] 会議 @2026-12-01 10:00..11:00', 0, { date: '2026-12-01', time: '10:00', endTime: null })).toBe(
      '- [ ] 会議 @2026-12-01 10:00',
    );
    // 期間は単日へ
    expect(setTaskLineSchedule('- [ ] 出張 @2026-12-01..2026-12-03', 0, { date: '2026-12-02' })).toBe('- [ ] 出張 @2026-12-02');
  });
  it('繰り返しは保つ', () => {
    expect(setTaskLineSchedule('- [ ] 定例 @2026-12-01 10:00 毎週', 0, { date: '2026-12-02', time: '09:00' })).toBe(
      '- [ ] 定例 @2026-12-02 09:00 毎週',
    );
  });
  it('日付を空にすると記法を外す', () => {
    expect(setTaskLineSchedule('- [ ] 会議 @2026-12-01 10:00..11:00', 0, { date: '' })).toBe('- [ ] 会議');
    expect(setTaskLineSchedule('- [ ] 会議 @2026-12-01 です', 0, { date: null })).toBe('- [ ] 会議 です');
    // 元から無ければ何も起きない
    expect(setTaskLineSchedule('- [ ] 会議', 0, { date: null })).toBeNull();
  });
  it('🔴 起点の添えの手前へ足し、添えは読めたまま', () => {
    const body = `- [ ] 見積を送る ${MARK}`;
    const next = setTaskLineSchedule(body, 0, { date: '2026-12-05', time: '14:00', endTime: '15:00' })!;
    expect(next).toBe(`- [ ] 見積を送る @2026-12-05 14:00..15:00 ${MARK}`);
    expect(parseCarryOverOrigin(next)).toEqual({ originDate: '2026-12-01', originLid: 'e-origin', count: 3 });
    const d = readLineDate(next)!;
    expect([d.date, d.time, d.timeEnd]).toEqual(['2026-12-05', '14:00', '15:00']);
    // 差し替え・外しでも添えは残る
    const moved = setTaskLineSchedule(next, 0, { date: '2026-12-06', time: '09:00' })!;
    expect(moved).toBe(`- [ ] 見積を送る @2026-12-06 09:00 ${MARK}`);
    expect(parseCarryOverOrigin(moved)?.count).toBe(3);
    const cleared = setTaskLineSchedule(moved, 0, { date: null })!;
    expect(cleared).toBe(`- [ ] 見積を送る ${MARK}`);
    expect(parseCarryOverOrigin(cleared)?.originLid).toBe('e-origin');
  });
  it('入れ子の行・CRLF でも添えの手前', () => {
    const body = `- [ ] 親\r\n  - [ ] 子 ${MARK}\r\n`;
    const next = setTaskLineSchedule(body, 1, { date: '2026-12-05' })!;
    expect(next).toBe(`- [ ] 親\r\n  - [ ] 子 @2026-12-05 ${MARK}\r\n`);
  });
  it('タスク行でない行・無い行は書かない', () => {
    expect(setTaskLineSchedule('ただの段落', 0, { date: '2026-12-05' })).toBeNull();
    expect(setTaskLineSchedule('- 箇条書き', 0, { date: '2026-12-05' })).toBeNull();
    expect(setTaskLineSchedule('- [ ] x', 3, { date: '2026-12-05' })).toBeNull();
  });
});

describe('scheduleInsertAt / taskLineSchedule / taskScheduleFields', () => {
  it('添えがあれば手前、無ければ行末', () => {
    expect(scheduleInsertAt('- [ ] x')).toBe(7);
    expect(scheduleInsertAt(`- [ ] x ${MARK}`)).toBe(7);
  });
  it('初期値を読む', () => {
    expect(taskLineSchedule('- [ ] x @2026-12-05 14:00..15:00')).toEqual({ date: '2026-12-05', time: '14:00', endTime: '15:00' });
    expect(taskLineSchedule('- [ ] x')).toBeNull();
  });
  it('欄の組み立て', () => {
    expect(taskScheduleFields({ date: '' })).toEqual({ date: null, until: null });
    expect(taskScheduleFields({ date: '2026-12-05', time: '', endTime: '10:00' })).toEqual({ date: '2026-12-05', time: null, timeEnd: null });
    expect(taskScheduleFields({ date: '2026-12-05', time: '09:00' })).toEqual({ date: '2026-12-05', time: '09:00', timeEnd: null });
  });
});
