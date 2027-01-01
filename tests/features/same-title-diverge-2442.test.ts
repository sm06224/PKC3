/**
 * 🔴 同じ題名のノートの、本文が最初に分かれる所(#2442 / 外部レビュー Q-092)── 最初に作る 3 つの決まり。
 *   1 最初に分かれる所 / 2 無い側は無い / 5 塊は頭と尻尾と省いた行数。外した物は「何も足さない」。
 */
import { describe, expect, it } from 'vitest';
import {
  blockText,
  DIVERGE_LINE_MAX,
  divergeLines,
  firstDivergence,
  sameTitleDivergence,
} from '@features/entry-ref/same-title-diverge';

describe('決まり 1: 最初に分かれる所', () => {
  it('共通する行は畳み、分かれる行を両側の字で見せる', () => {
    expect(firstDivergence('議事\n日時: 1\n場所: X', '議事\n日時: 2\n場所: X')).toEqual({
      a: '違う行: 「日時: 1」',
      b: '違う行: 「日時: 2」',
    });
  });
  it('相手の別の場所に同じ字が在る行は数えない ── 順番だけの違いでは行を出さない', () => {
    expect(firstDivergence('a\nb\nc', 'c\na\nb')).toBeNull();
  });
  it('対照: 違う字が在れば、順番が入れ替わった行の後でも見つける', () => {
    expect(firstDivergence('a\nb\nx', 'b\na\ny')).toEqual({ a: '違う行: 「x」', b: '違う行: 「y」' });
  });
});

describe('決まり 2: 無い側は無いと書く', () => {
  it('片方にだけ行が在る時、無い側は「一致する行はありません」', () => {
    expect(firstDivergence('会議\n(仮)\n参加者: A', '会議\n参加者: A')).toEqual({
      a: '違う行: 「(仮)」',
      b: '「(仮)」と一致する行はありません',
    });
  });
  it('逆向きも同じ形(無い側が a)', () => {
    expect(firstDivergence('会議\n参加者: A', '会議\n(仮)\n参加者: A')).toEqual({
      a: '「(仮)」と一致する行はありません',
      b: '違う行: 「(仮)」',
    });
  });
  it('片方が途中で終わる時も、無い側は「無い」と書く(空欄にしない)', () => {
    expect(firstDivergence('議事\n続き', '議事')).toEqual({ a: '違う行: 「続き」', b: '「続き」と一致する行はありません' });
  });
});

describe('決まり 5: 塊は頭と尻尾と省いた行数', () => {
  it('行数が違う塊は、頭と尻尾と(ほか N 行)── 頭どうしを一致する行として並べない', () => {
    const d = firstDivergence('見出し\n決定事項:\n- A\n- B\n- C\n日時: 1\n終わり', '見出し\n日時: 2\n終わり');
    expect(d).toEqual({ a: '違う行: 「決定事項:」…「日時: 1」(ほか 3 行)', b: '違う行: 「日時: 2」' });
  });
  it('2 行の塊は省く行が無いので数を書かない', () => {
    expect(blockText(['x', 'y'])).toBe('「x」…「y」');
  });
  it('尻尾が頭と同じ字なら、頭と違う最初の行を見せる', () => {
    expect(blockText(['あ', 'あ', 'い', 'あ'])).toBe('「あ」…「い」(ほか 2 行)');
  });
  it('全部同じ字なら替える先が無いので同じ字のまま(行数が見分けになる)', () => {
    expect(blockText(['あ', 'あ', 'あ'])).toBe('「あ」…「あ」(ほか 1 行)');
  });
});

describe('外した物は何も足さない(嘘にしない)', () => {
  it('本文がそのまま同じなら何も出さない ──「同じです」とは書かない', () => {
    expect(firstDivergence('a\nb', 'a\nb')).toBeNull();
  });
  it('空白・空行だけの違いでは行を出さない', () => {
    expect(firstDivergence('a  b\n\n\nc', ' a b\nc ')).toBeNull();
    expect(divergeLines('a  b\n\n\nc')).toEqual(['a b', 'c']);
  });
  it('先頭の設定だけの違いでは行を出さない(設定は外して比べる)', () => {
    expect(firstDivergence('---\nx: 1\n---\n本文', '---\nx: 2\n---\n本文')).toBeNull();
  });
  it('長い行は字で「…」を付けて切る', () => {
    const long = 'あ'.repeat(DIVERGE_LINE_MAX + 5);
    const d = firstDivergence(`${long}1`, `${long}2`)!;
    expect(d.a).toBe(`違う行: 「${'あ'.repeat(DIVERGE_LINE_MAX - 1)}…」`);
    // 違う字が切れた先に在ると両側は同じ字になる(決まり 9 は作っていない)。「…」が省いたことを言うので嘘にはならない
    expect(d.b).toBe(d.a);
  });
});

describe('仲間ごとの字(決まった順で 1 回だけ比べる)', () => {
  const m = (lid: string, entryOrder: number, body: string | null) => ({ lid, entryOrder, body });
  it('3 件(ミュゼさんの場面): A は B と、B と C は A と比べ、B と C は同じ 1 行', () => {
    const got = sameTitleDivergence([
      m('C', 3, '日時: 2\n場所: Y'),
      m('A', 1, '日時: 1\n場所: X'),
      m('B', 2, '日時: 2\n場所: X'),
    ]);
    expect(Object.fromEntries(got)).toEqual({
      A: '違う行: 「日時: 1」',
      B: '違う行: 「日時: 2」',
      C: '違う行: 「日時: 2」',
    });
  });
  it('読めなかった本文の組は字を出さない(推し量らない)', () => {
    expect(sameTitleDivergence([m('A', 1, 'x'), m('B', 2, null)]).size).toBe(0);
  });
  it('仲間が 1 件なら空', () => {
    expect(sameTitleDivergence([m('A', 1, 'x')]).size).toBe(0);
  });
  it('分かれ所が無い組は字を出さない', () => {
    expect(sameTitleDivergence([m('A', 1, 'x'), m('B', 2, 'x')]).size).toBe(0);
  });
});
