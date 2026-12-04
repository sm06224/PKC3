import { describe, expect, it } from 'vitest';
import {
  appendTaskSet,
  expandTaskSet,
  expandTaskSetTimes,
  isTaskSetNote,
  newTaskSetBody,
  sampleTaskSets,
  taskSetFromNote,
  taskSetItems,
  taskSetName,
  taskSetProgress,
  taskSetProgressText,
  taskSetStartNow,
} from '@features/schedule/task-set';
import { carryOverTasks } from '@features/schedule/carry-over';

describe('タスクセットの定義(#2153 段 3)', () => {
  it('本文中タグ #taskset と frontmatter の tags の両方で定義のノートと読む', () => {
    expect(isTaskSetNote('#taskset\n\n- [ ] a')).toBe(true);
    expect(isTaskSetNote('---\ntags: [taskset, 朝]\n---\n- [ ] a')).toBe(true);
    expect(isTaskSetNote('#TaskSet\n- [ ] a')).toBe(true);
    expect(isTaskSetNote('- [ ] a #tasksets')).toBe(false);
    expect(isTaskSetNote('taskset の説明だけ')).toBe(false);
    expect(isTaskSetNote('```\n#taskset\n```')).toBe(false);
  });

  it('チェック項目を親子つきで読み、完了の印は未完了へ戻し、コード・隠しメモは除く', () => {
    const body = [
      '#taskset',
      '',
      '- [x] 終わった印の項目',
      '- [ ] 親',
      '  - [ ] 子',
      '    - [X] 孫',
      '- ふつうの箇条書き',
      '```',
      '- [ ] コードの中',
      '```',
      '%%%',
      '- [ ] 隠しメモの中',
      '%%%',
      '- [ ] ',
    ].join('\n');
    expect(taskSetItems(body)).toEqual([
      { depth: 0, text: '終わった印の項目' },
      { depth: 0, text: '親' },
      { depth: 1, text: '子' },
      { depth: 2, text: '孫' },
    ]);
    const def = taskSetFromNote('L1', '朝の **準備**', body)!;
    expect(def).toMatchObject({ key: 'L1', name: '朝の 準備', sample: false });
    expect(taskSetFromNote('L2', '空', '#taskset\n本文だけ')).toBeNull();
    expect(taskSetName('  ')).toBe('タスクセット');
  });

  it('組み込みのサンプルは 3 件で、どれも項目を持つ', () => {
    const s = sampleTaskSets();
    expect(s.map((d) => d.name)).toEqual(['朝の立ち上げ', '会議の準備', '公開前チェック']);
    for (const d of s) {
      expect(d.sample).toBe(true);
      expect(d.items.length).toBeGreaterThan(2);
    }
    expect(s[1]!.items.at(-1)).toEqual({ depth: 1, text: '担当と期限の案を用意する' });
  });

  it('雛形の本文は定義のノートとして読め、項目を持つ', () => {
    const body = newTaskSetBody();
    expect(isTaskSetNote(body)).toBe(true);
    expect(taskSetItems(body).length).toBe(4);
  });
});

describe('日時の書き方の展開', () => {
  const D = '2026-12-04';
  it('固定の時刻に基準日を補う', () => {
    expect(expandTaskSetTimes('確認 @09:00', D, null)).toBe('確認 @2026-12-04 09:00');
    expect(expandTaskSetTimes('確認 @9:05..09:30', D, '10:00')).toBe('確認 @2026-12-04 09:05..09:30');
    // 逆順の終わりは書かない
    expect(expandTaskSetTimes('確認 @10:00..09:00', D, null)).toBe('確認 @2026-12-04 10:00');
  });

  it('相対の時刻を開始時刻から数える', () => {
    expect(expandTaskSetTimes('a @+0m', D, '08:50')).toBe('a @2026-12-04 08:50');
    expect(expandTaskSetTimes('a @+30m', D, '08:50')).toBe('a @2026-12-04 09:20');
    expect(expandTaskSetTimes('a @+1h', D, '08:50')).toBe('a @2026-12-04 09:50');
    expect(expandTaskSetTimes('a @+1h30m', D, '08:50')).toBe('a @2026-12-04 10:20');
    expect(expandTaskSetTimes('a @+0m..+30m', D, '08:50')).toBe('a @2026-12-04 08:50..09:20');
  });

  it('23:59 で打ち止め、終わりが始まり以下なら終わりを書かない', () => {
    expect(expandTaskSetTimes('a @+2h', D, '23:00')).toBe('a @2026-12-04 23:59');
    expect(expandTaskSetTimes('a @+0m..+30m', D, '23:40')).toBe('a @2026-12-04 23:40..23:59');
    expect(expandTaskSetTimes('a @+1h..+2h', D, '23:30')).toBe('a @2026-12-04 23:59');
  });

  it('開始時刻なしなら相対の書き方を外し、固定の時刻は残す', () => {
    expect(expandTaskSetTimes('a @+0m..+30m', D, null)).toBe('a');
    expect(expandTaskSetTimes('a @+30m 続き', D, null)).toBe('a 続き');
    expect(expandTaskSetTimes('a @09:00..+30m', D, null)).toBe('a @2026-12-04 09:00');
  });

  it('日付まで書いた行・時刻の無い行・コードの中・読めない字は触らない', () => {
    expect(expandTaskSetTimes('a @2026-12-01 09:00', D, '10:00')).toBe('a @2026-12-01 09:00');
    expect(expandTaskSetTimes('メール mail@09:00', D, '10:00')).toBe('メール mail@09:00');
    expect(expandTaskSetTimes('`@09:00` は例', D, '10:00')).toBe('`@09:00` は例');
    expect(expandTaskSetTimes('a @25:00', D, '10:00')).toBe('a @25:00');
    expect(expandTaskSetTimes('a @+x', D, '10:00')).toBe('a @+x');
  });

  it('「いま」は 5 分単位で切り上げる', () => {
    expect(taskSetStartNow(new Date(2026, 11, 4, 8, 50, 0))).toBe('08:50');
    expect(taskSetStartNow(new Date(2026, 11, 4, 8, 50, 1))).toBe('08:55');
    expect(taskSetStartNow(new Date(2026, 11, 4, 8, 51))).toBe('08:55');
    expect(taskSetStartNow(new Date(2026, 11, 4, 23, 58))).toBe('23:55');
  });
});

describe('展開する塊と追記', () => {
  const items = taskSetItems('- [ ] 予定を見る @+0m..+15m\n- [ ] 会議 @10:00\n  - [x] 資料');
  it('太字の名前の下に未完了で並べる', () => {
    expect(expandTaskSet({ name: '朝 **の**', items, baseDate: '2026-12-04', startTime: '09:00' })).toBe(
      ['**タスクセット: 朝 の**', '- [ ] 予定を見る @2026-12-04 09:00..09:15', '- [ ] 会議 @2026-12-04 10:00', '  - [ ] 資料'].join('\n'),
    );
  });

  it('末尾へ空行を挟んで足し、空の本文なら先頭から', () => {
    const block = expandTaskSet({ name: '朝', items, baseDate: '2026-12-04', startTime: null });
    expect(appendTaskSet('', block)).toBe(`${block}\n`);
    expect(appendTaskSet('- [ ] 既存\n\n', block)).toBe(`- [ ] 既存\n\n${block}\n`);
  });

  it('🔴 段 1 連携: 未完了を翌日へ引き継ぐとセットの太字のまとまりを保つ', () => {
    const block = expandTaskSet({ name: '朝の立ち上げ', items, baseDate: '2026-12-04', startTime: '09:00' });
    const day1 = appendTaskSet('# 2026-12-04\n\n- [ ] ばらの項目', block).replace('- [ ] 会議', '- [x] 会議');
    const r = carryOverTasks({
      from: { lid: 'D1', title: '2026-12-04', body: day1 },
      to: { lid: 'D2', title: '2026-12-05', body: '' },
    });
    expect(r.count).toBe(3);
    const lines = r.toBody.split('\n');
    const label = lines.indexOf('**タスクセット: 朝の立ち上げ**');
    expect(label).toBeGreaterThan(0);
    expect(lines[label + 1]).toMatch(/^- \[ \] 予定を見る @2026-12-04 09:00\.\.09:15 \(起点: /);
    expect(lines[label + 2]).toBe('- 会議 @2026-12-04 10:00 (完了済み)');
    expect(lines[label + 3]).toMatch(/^ {2}- \[ \] 資料 \(起点: /);
    // 見出しの無い項目はセットの太字より前
    expect(lines.findIndex((l) => l.includes('ばらの項目'))).toBeLessThan(label);
    // 翌日の側でもセットの進捗が読める(引き継いだ子 1 件が未完了)
    expect(taskSetProgress(r.toBody)).toEqual([{ line: label, name: '朝の立ち上げ', done: 0, total: 2 }]);
  });
});

describe('セットごとの進捗', () => {
  it('完了 / 合計を太字の行ごとに数える', () => {
    const body = [
      '- [x] セットの外',
      '',
      '**タスクセット: A**',
      '- [x] a1',
      '- [ ] a2',
      '  - [x] a3',
      '',
      '**ふつうの太字**',
      '- [ ] b1',
      '',
      '**タスクセット: B**',
      '- [x] c1',
    ].join('\n');
    expect(taskSetProgress(body)).toEqual([
      { line: 2, name: 'A', done: 2, total: 3 },
      { line: 10, name: 'B', done: 1, total: 1 },
    ]);
    expect(taskSetProgressText({ done: 2, total: 3 })).toBe('2 / 3');
    expect(taskSetProgressText({ done: 3, total: 3 })).toBe('3 / 3 完了');
    expect(taskSetProgress('**タスクセット: 空**\n本文')).toEqual([]);
    expect(taskSetProgress('- [ ] a')).toEqual([]);
  });
});
