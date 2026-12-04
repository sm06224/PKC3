/**
 * 🔴 **前の日の未完了を引き継ぐ**(#1966 4-4。user 裁定 2026-11-16「写して前の日から外す」)の書換規則。
 */
import { describe, expect, it } from 'vitest';
import {
  CARRY_OVER_LEAD,
  carryOverAgeDays,
  carryOverBadge,
  carryOverBaseDate,
  carryOverLevel,
  carryOverTasks,
  parseCarryOverOrigin,
  splitCarryOverMarker,
} from '../../src/features/schedule/carry-over';
import {
  ORIGIN_MISSING_NOTE,
  buildCarryContext,
  relatedTasksAt,
  relatedTasksInOrigin,
} from '../../src/features/schedule/carry-context';
import { outlineTasks } from '../../src/features/schedule/task-outline';
import { listTaskItems } from '../../src/features/markdown/task-count';

const FENCE = '```';
/** 今日へ写した行の末尾の起点の添え(#2153 段 1)。 */
const M = (n = 1, date = '2026-11-15', lid = 'd15') => ` (起点: [${date}](entry:${lid})・${String(n)}回目)`;
const run = (fromBody: string, toBody = '') =>
  carryOverTasks({
    from: { lid: 'd15', title: '2026-11-15', body: fromBody },
    to: { lid: 'd16', title: '2026-11-16', body: toBody },
  });

describe('写して、前の日から外す', () => {
  it('🔴 未完了だけを今日の末尾へ写し、前の日の行は取り消し線 + 今日へのリンクに変える', () => {
    const r = run('# 作業\n- [ ] 見積を送る @2026-11-15\n- [x] 済んだこと\n- [ ] 電話する\n', '朝のメモ\n');
    expect(r.count).toBe(2);
    expect(r.fromBody).toBe(
      '# 作業\n- ~~見積を送る @2026-11-15~~ → [2026-11-16](entry:d16)\n- [x] 済んだこと\n- ~~電話する~~ → [2026-11-16](entry:d16)\n',
    );
    expect(r.toBody).toBe(
      `朝のメモ\n\n${CARRY_OVER_LEAD}[2026-11-15](entry:d15)\n\n**作業**\n- [ ] 見積を送る @2026-11-15${M()}\n- [ ] 電話する${M()}\n`,
    );
  });

  it('🔴 前の日の未完了は 0 件になり(同じ未完了が 2 日に残らない)、今日の未完了に数えられる', () => {
    const r = run('- [ ] a\n- [ ] b\n');
    expect(listTaskItems(r.fromBody).filter((t) => !t.done)).toEqual([]);
    expect(listTaskItems(r.toBody).filter((t) => !t.done).map((t) => t.text)).toEqual([`a${M()}`, `b${M()}`]);
  });

  it('⚠ 空の今日のノートには、空行を挟まずに書く', () => {
    expect(run('- [ ] a\n').toBody).toBe(`${CARRY_OVER_LEAD}[2026-11-15](entry:d15)\n- [ ] a${M()}\n`);
  });

  it('⚠ 未完了が無ければ何も変えない(0 件)', () => {
    const r = run('- [x] 済み\n- 普通の箇条書き\n', '今日\n');
    expect(r).toEqual({ fromBody: '- [x] 済み\n- 普通の箇条書き\n', toBody: '今日\n', count: 0 });
  });

  it('⚠ コードの中・中身が空のチェックは送らない', () => {
    const body = `${FENCE}\n- [ ] コードの例\n${FENCE}\n- [ ]\n- [ ] 本物\n`;
    const r = run(body);
    expect(r.count).toBe(1);
    expect(r.fromBody).toBe(`${FENCE}\n- [ ] コードの例\n${FENCE}\n- [ ]\n- ~~本物~~ → [2026-11-16](entry:d16)\n`);
  });

  it('⚠ 引用・字下げ・番号の前置きは、前の日では保ち、今日では素のチェック項目にする', () => {
    const r = run('> - [ ] 引用の中\n  1. [ ] 入れ子の番号\n');
    expect(r.fromBody).toBe('> - ~~引用の中~~ → [2026-11-16](entry:d16)\n  1. ~~入れ子の番号~~ → [2026-11-16](entry:d16)\n');
    expect(r.toBody).toBe(`${CARRY_OVER_LEAD}[2026-11-15](entry:d15)\n- [ ] 引用の中${M()}\n- [ ] 入れ子の番号${M()}\n`);
  });

  it('⚠ CRLF の本文は CRLF のまま', () => {
    const r = run('- [ ] a\r\n- [x] b\r\n', 'x\r\n');
    expect(r.fromBody).toBe('- ~~a~~ → [2026-11-16](entry:d16)\r\n- [x] b\r\n');
    expect(r.toBody).toBe(`x\r\n\r\n${CARRY_OVER_LEAD}[2026-11-15](entry:d15)\r\n- [ ] a${M()}\r\n`);
  });

  it('⚠ もう一度通しても、引き継いだ行は 2 度送らない(冪等)', () => {
    const once = run('- [ ] a\n', '');
    const twice = carryOverTasks({
      from: { lid: 'd15', title: '2026-11-15', body: once.fromBody },
      to: { lid: 'd16', title: '2026-11-16', body: once.toBody },
    });
    expect(twice.count).toBe(0);
  });
});

describe('着地前レビューの指摘', () => {
  it('⚠ 隠しメモ・数式の中のチェックは送らない', () => {
    const r = run('%%%\n- [ ] 隠しメモの中\n%%%\n$$\n- [ ] 数式の中\n$$\n- [ ] 本物\n');
    expect(r.count).toBe(1);
    expect(r.toBody).toBe(`${CARRY_OVER_LEAD}[2026-11-15](entry:d15)\n- [ ] 本物${M()}\n`);
    expect(r.fromBody).toContain('- [ ] 隠しメモの中');
    expect(r.fromBody).toContain('- [ ] 数式の中');
  });

  it('⚠ 今日のノートの末尾の空行が何行あっても、空行 1 つを挟んで足す(空行を積もらせない)', () => {
    expect(run('- [ ] a\n', '朝\n\n\n\n').toBody).toBe(`朝\n\n${CARRY_OVER_LEAD}[2026-11-15](entry:d15)\n- [ ] a${M()}\n`);
  });

  it('⚠ 中身の前後の空白は落とす(`~~x ~~` は取り消し線にならない)', () => {
    const r = run('- [ ]   a  \n');
    expect(r.fromBody).toBe('- ~~a~~ → [2026-11-16](entry:d16)\n');
    expect(r.toBody).toBe(`${CARRY_OVER_LEAD}[2026-11-15](entry:d15)\n- [ ] a${M()}\n`);
  });

  it('⚠ 引用の入れ子の中のチェックも前置きを保つ', () => {
    expect(run('> > - [ ] 深い\n').fromBody).toBe('> > - ~~深い~~ → [2026-11-16](entry:d16)\n');
  });
});


/** 日付のノート d<日> を 1 日ずつ引き継ぐ(`2026-11-<日>`)。 */
const hop = (fromDay: number, fromBody: string, toBody = '') =>
  carryOverTasks({
    from: { lid: `d${String(fromDay)}`, title: `2026-11-${String(fromDay)}`, body: fromBody },
    to: { lid: `d${String(fromDay + 1)}`, title: `2026-11-${String(fromDay + 1)}`, body: toBody },
  });

describe('🔴 起点と引き継ぎ回数(#2153 段 1)', () => {
  it('🔴 1 回目 → 2 回目 → 3 回目: 起点のリンクは初日のまま、回数だけ増える', () => {
    const d11 = hop(10, '- [ ] 見積を送る @2026-11-10\n');
    expect(d11.toBody).toBe(`${CARRY_OVER_LEAD}[2026-11-10](entry:d10)\n- [ ] 見積を送る @2026-11-10${M(1, '2026-11-10', 'd10')}\n`);
    const d12 = hop(11, d11.toBody);
    expect(d12.toBody).toContain(`- [ ] 見積を送る @2026-11-10${M(2, '2026-11-10', 'd10')}`);
    expect(d12.toBody).toContain(`${CARRY_OVER_LEAD}[2026-11-11](entry:d11)`);
    const d13 = hop(12, d12.toBody);
    expect(d13.toBody).toContain(`- [ ] 見積を送る @2026-11-10${M(3, '2026-11-10', 'd10')}`);
    // 直前の日(11 日・12 日)のリンクで起点を上書きしない
    expect(d13.toBody).not.toContain('(起点: [2026-11-11]');
    expect(d13.toBody).not.toContain('(起点: [2026-11-12]');
    expect(parseCarryOverOrigin(d13.toBody.split('\n')[1]!)).toEqual({ originDate: '2026-11-10', originLid: 'd10', count: 3 });
  });

  it('🔴 前の日の側は添えを取り消し線の外へ出し、字を 1 字も消さない(添えが二重にならない)', () => {
    const d12 = hop(11, `- [ ] 電話する @2026-11-12${M(2, '2026-11-10', 'd10')}\n`);
    expect(d12.fromBody).toBe(`- ~~電話する @2026-11-12~~${M(2, '2026-11-10', 'd10')} → [2026-11-12](entry:d12)\n`);
    expect(d12.fromBody.match(/起点/g)).toHaveLength(1);
    // 前の日の側はもうチェック項目ではない(未完了 0)
    expect(listTaskItems(d12.fromBody)).toEqual([]);
  });

  it('⚠ 添えの無い過去のノートからも引き継げる(後方互換)── 写す元の日を起点・1 回目にする', () => {
    const r = hop(14, '- [ ] 古い書き方\n- ~~前に送った~~ → [2026-11-14](entry:d14)\n');
    expect(r.count).toBe(1);
    expect(r.toBody).toBe(`${CARRY_OVER_LEAD}[2026-11-14](entry:d14)\n- [ ] 古い書き方${M(1, '2026-11-14', 'd14')}\n`);
  });

  it('⚠ 添えだけの行(中身が空)は送らない', () => {
    expect(hop(14, `- [ ]${M(2)}\n`).count).toBe(0);
  });

  it('splitCarryOverMarker は本体と添えに分け、添えの無い字はそのまま返す', () => {
    expect(splitCarryOverMarker(`a @2026-11-15${M(2)}`)).toEqual({ core: 'a @2026-11-15', marker: M(2).trim() });
    expect(splitCarryOverMarker('ただの字 (起点: 手書き)')).toEqual({ core: 'ただの字 (起点: 手書き)', marker: null });
  });
});

describe('🔴 見出しと親子を保って引き継ぐ(#2153 段 1)', () => {
  const FROM = [
    '- [ ] 見出しの無い項目',
    '# 案件 A',
    '- [ ] 親',
    '  - [ ] 子',
    '  - [x] 済んだ子',
    '- [x] 済んだ親',
    '  - [ ] 残った子',
    '      - [ ] 孫',
    '## 案件 B',
    '- [ ] b1',
    FENCE,
    '# コードの中の見出し',
    '- [ ] コードの中',
    FENCE,
    '',
  ].join('\n');

  it('🔴 見出しごとに太字の行でまとめ、親子の字下げを 2 字ずつの相対で保つ。完了した親は文脈の行として添える', () => {
    const r = hop(15, FROM, '朝\n');
    expect(r.count).toBe(6);
    expect(r.toBody).toBe(
      [
        '朝',
        '',
        `${CARRY_OVER_LEAD}[2026-11-15](entry:d15)`,
        `- [ ] 見出しの無い項目${M()}`,
        '',
        '**案件 A**',
        `- [ ] 親${M()}`,
        `  - [ ] 子${M()}`,
        '- 済んだ親 (完了済み)',
        `  - [ ] 残った子${M()}`,
        `    - [ ] 孫${M()}`,
        '',
        '**案件 B**',
        `- [ ] b1${M()}`,
        '',
      ].join('\n'),
    );
    // コードの中は送らない・前の日の完了済みは残る
    expect(r.fromBody).toContain('- [ ] コードの中');
    expect(r.fromBody).toContain('- [x] 済んだ親');
    expect(r.fromBody).toContain('  - [x] 済んだ子');
  });

  it('🔴 2 日目も見出し(太字の行)と親の文脈を保つ', () => {
    const d16 = hop(15, FROM);
    const d17 = hop(16, d16.toBody);
    expect(d17.count).toBe(6);
    const lines = d17.toBody.split('\n');
    expect(lines).toContain('**案件 A**');
    expect(lines).toContain('**案件 B**');
    expect(lines).toContain('- 済んだ親 (完了済み)');
    expect(lines).toContain(`  - [ ] 残った子${M(2)}`);
    expect(lines).toContain(`    - [ ] 孫${M(2)}`);
    // 文脈の行は 1 度だけ(重ねない)
    expect(lines.filter((l) => l.includes('済んだ親'))).toHaveLength(1);
  });

  it('⚠ 0 件なら 2 冊とも変えない(トランザクションの契約)', () => {
    const r = hop(15, '# 見出し\n- [x] 済み\n', '今日\n');
    expect(r).toEqual({ fromBody: '# 見出し\n- [x] 済み\n', toBody: '今日\n', count: 0 });
  });

  it('outlineTasks: 地の文・別の箇条書き・引用の出入りで親子を切る', () => {
    const t = outlineTasks('- [ ] a\n段落\n  - [ ] b\n- [ ] c\n- 普通\n  - [ ] d\n> - [ ] e\n>   - [ ] f\n');
    const by = (x: string) => t.find((v) => v.text === x)!;
    expect(by('b').parent).toBeNull();
    expect(by('d').parent).toBeNull();
    expect(by('e').parent).toBeNull();
    expect(t[by('f').parent!]!.text).toBe('e');
  });
});

describe('🔴 滞留日数と段(#2153 段 1)', () => {
  it.each([
    ['2026-11-15', '2026-11-15', 0, 'normal'],
    ['2026-11-13', '2026-11-15', 2, 'normal'],
    ['2026-11-12', '2026-11-15', 3, 'warn'],
    ['2026-11-09', '2026-11-15', 6, 'warn'],
    ['2026-11-08', '2026-11-15', 7, 'stale'],
    ['2028-02-28', '2028-03-01', 2, 'normal'], // うるう年(2/29 を挟む)
    ['2026-02-28', '2026-03-01', 1, 'normal'], // 平年の月またぎ
    ['2026-12-30', '2027-01-02', 3, 'warn'], // 年またぎ
  ] as const)('%s → %s は %i 日(%s)', (origin, base, days, level) => {
    expect(carryOverAgeDays(origin, base)).toBe(days);
    expect(carryOverLevel(days)).toBe(level);
  });

  it('⚠ 暦に無い日・基準が起点より前は null', () => {
    expect(carryOverAgeDays('2026-02-30', '2026-03-01')).toBeNull();
    expect(carryOverAgeDays('2026-11-15', 'あした')).toBeNull();
    expect(carryOverAgeDays('2026-11-16', '2026-11-15')).toBeNull();
    expect(parseCarryOverOrigin('- [ ] x (起点: [2026-02-30](entry:a)・1回目)')).toBeNull();
    expect(parseCarryOverOrigin('- [ ] x (起点: [2026-11-01](entry:a)・0回目)')).toBeNull();
    expect(parseCarryOverOrigin('- [ ] 添えなし')).toBeNull();
  });

  it('基準の日は日付の題名ならその日、それ以外は端末の今日', () => {
    expect(carryOverBaseDate('2026-11-20', new Date(2026, 0, 5))).toBe('2026-11-20');
    expect(carryOverBaseDate('メモ', new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('バッジの字は色に頼らず日数と回数を言い、完了した項目は警告にしない', () => {
    const o = { originDate: '2026-11-08', originLid: 'd8', count: 3 };
    const b = carryOverBadge(o, '2026-11-15', false);
    expect(b).toMatchObject({ text: '7日滞留 (3回目)', level: 'stale' });
    expect(b.label).toContain('2026-11-08 から 7 日滞留(引き継ぎ 3 回目)');
    expect(carryOverBadge({ ...o, count: 1 }, '2026-11-11', false)).toMatchObject({ text: '3日滞留', level: 'warn' });
    expect(carryOverBadge(o, '2026-11-15', true).level).toBe('done');
  });
});

describe('🔴 関連するタスク(#2153 段 1)', () => {
  const TODAY = [
    `${CARRY_OVER_LEAD}[2026-11-15](entry:d15)`,
    `- [ ] 単独${M()}`,
    '',
    '**案件 A**',
    `- [ ] 親${M()}`,
    `  - [ ] 子${M()}`,
    '  - [x] 今日済ませた子',
    '# 別の見出し',
    '- [ ] 関係ない',
    '',
  ].join('\n');

  it('このノートの中: 同じ見出しの完了済み・未完了を、親子の深さと進捗つきで返す', () => {
    const g = relatedTasksAt(TODAY, 5)!;
    expect(g.section).toBe('案件 A');
    expect(g.parent).toBe('親');
    expect(g.items.map((t) => [t.text, t.done, t.depth, t.self])).toEqual([
      ['親', false, 0, false],
      ['子', false, 1, true],
      ['今日済ませた子', true, 1, false],
    ]);
    expect([g.done, g.total]).toEqual([1, 3]);
    expect(relatedTasksAt(TODAY, 0)).toBeNull();
  });

  it('起点のノートの中: 引き継いだ印の行を探して、その見出しの項目(引き継ぎ済みを含む)を返す', () => {
    const origin = '# 案件 A\n- ~~親~~ → [2026-11-16](entry:d16)\n  - ~~子~~ → [2026-11-16](entry:d16)\n  - [x] 前に済んだ子\n# 別\n- [ ] 他\n';
    const g = relatedTasksInOrigin(origin, `子${M()}`);
    expect(g.matched).toBe(true);
    expect(g.section).toBe('案件 A');
    expect(g.items.map((t) => [t.text, t.done, t.carried, t.self])).toEqual([
      ['親', false, true, false],
      ['子', false, true, true],
      ['前に済んだ子', true, false, false],
    ]);
    expect([g.done, g.total, g.carried]).toEqual([1, 3, 2]);
    // 見つからなければノート全体
    const all = relatedTasksInOrigin(origin, '無い項目');
    expect(all.matched).toBe(false);
    expect(all.total).toBe(4);
  });

  it('⚠ 起点のノートが無いときは落ちずに missing を返す。添えの無い項目は起点の側を出さない', () => {
    const m = buildCarryContext({ title: '2026-11-16', lid: 'd16', body: TODAY, line: 5, now: new Date(2026, 10, 16), origin: null })!;
    expect(m.origin).toEqual({ status: 'missing', lid: 'd15', date: '2026-11-15' });
    expect(m.badge?.text).toBe('1日滞留');
    expect(ORIGIN_MISSING_NOTE).toContain('起点ノートが見つかりません');
    const plain = buildCarryContext({ title: '2026-11-16', lid: 'd16', body: TODAY, line: 8, now: new Date(), origin: null })!;
    expect(plain.origin.status).toBe('none');
    expect(plain.badge).toBeNull();
    const ok = buildCarryContext({
      title: '2026-11-16',
      lid: 'd16',
      body: TODAY,
      line: 5,
      now: new Date(),
      origin: { title: '2026-11-15', body: '- ~~子~~ → [2026-11-16](entry:d16)\n' },
    })!;
    expect(ok.origin.status).toBe('ok');
  });
});
