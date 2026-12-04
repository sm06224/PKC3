/**
 * 🔴 **表 → グラフの 1 クリック変換**(#2119 A-3)。
 *
 * 守ること:
 * - 名前の無い表に `<!-- dataset: 名前 -->` を付け、直下に最小指定のグラフを入れる(結果は既存の読み手で診断 0 件)
 * - 既に名前があれば、それを使って名前を 2 つ目付けない
 * - 名前はノートの中で重ならない(直前の見出し → `表1` / `表2`)
 * - 断るときは本文を変えずに理由を返す(表の外・データの行が無い・同じ名前が 2 つ・グラフが既に在る)
 */
import { describe, expect, it } from 'vitest';
import { buildNoteDataflow } from '../../../src/features/dataflow';
import {
  chartSampleBlock,
  soleTableLine,
  tableToChart,
  tableToChartNear,
  TABLE_TO_CHART_NO_TABLE,
  TABLE_TO_CHART_BROKEN,
  brokenTableNear,
} from '../../../src/features/dataflow/table-to-chart';
import { parseGpuChartSpec } from '../../../src/features/chart/gpu-chart-spec';

const caretIn = (body: string, needle: string): number => {
  const at = body.indexOf(needle);
  if (at < 0) throw new Error(`${needle} が無い`);
  return at + 1;
};

describe('🔴 表をグラフにする(#2119 A-3)', () => {
  it('名前の無い表: 見出しから名前を付けて、直下にグラフを入れる(既存の読み手で診断 0 件)', () => {
    const body = '# 売上の推移\n\n| 月 | 金額 |\n|---|---|\n| 4月 | 120 |\n| 5月 | 140 |\n\n後ろの段落';
    const r = tableToChart(body, caretIn(body, '4月'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.name).toBe('売上の推移');
    expect(r.named).toBe(true);
    expect(r.text).toBe(
      '# 売上の推移\n\n<!-- dataset: 売上の推移 -->\n| 月 | 金額 |\n|---|---|\n| 4月 | 120 |\n| 5月 | 140 |\n\n' +
        '```chart\n{"source": "dataset:売上の推移"}\n```\n\n後ろの段落',
    );
    // カーソルは閉じの柵の行末
    expect(r.text.slice(0, r.caret).endsWith('"}\n```')).toBe(true);
    // 既存の読み手(データフローの抽出)が名前付きの表として拾い、診断 0 件
    const g = buildNoteDataflow(r.text);
    expect([...g.datasets.keys()]).toEqual(['売上の推移']);
    expect(g.diagnostics).toEqual([]);
  });

  it('グラフの囲みの中身は、グラフの読み手がそのまま受ける形', () => {
    const body = '| a | b |\n|---|---|\n| x | 1 |';
    const r = tableToChart(body, 2);
    if (!r.ok) throw new Error(r.message);
    const json = r.text.split('```chart\n')[1]!.split('\n```')[0]!;
    const spec = parseGpuChartSpec(json);
    expect(spec.ok).toBe(true);
    expect(JSON.parse(json)).toEqual({ source: 'dataset:表1' });
  });

  it('既に名前のコメントがある表は、その名前を使い、2 つ目を付けない', () => {
    const body = '<!-- dataset: 目標 -->\n| 地域 | 目標 |\n|---|---|\n| 東 | 400 |';
    const r = tableToChart(body, caretIn(body, '東'));
    if (!r.ok) throw new Error(r.message);
    expect(r.name).toBe('目標');
    expect(r.named).toBe(false);
    expect(r.text.match(/dataset:/g)?.length).toBe(2); // コメント 1 + グラフ 1
    expect(r.text.match(/<!-- dataset/g)?.length).toBe(1);
  });

  it('隠しメモの名前(`%% dataset: … %%`)や空行 1 行をはさんだ名前も使う', () => {
    const body = '%% dataset: 予算 %%\n\n| 項目 | 円 |\n|---|---|\n| 紙 | 300 |';
    const r = tableToChart(body, caretIn(body, '紙'));
    if (!r.ok) throw new Error(r.message);
    expect(r.name).toBe('予算');
    expect(r.named).toBe(false);
  });

  it('名前が重ならない: 同じ見出しの名前・`表1` が使われていれば次の番号', () => {
    const body = [
      '<!-- dataset: 表1 -->',
      '| a | b |',
      '|---|---|',
      '| x | 1 |',
      '',
      '| c | d |',
      '|---|---|',
      '| y | 2 |',
    ].join('\n');
    const r = tableToChart(body, caretIn(body, 'y'));
    if (!r.ok) throw new Error(r.message);
    expect(r.name).toBe('表2');
    expect(buildNoteDataflow(r.text).diagnostics).toEqual([]);
  });

  it('見出しの字に記号・空白があれば `_` にまとめ、全角英数字の見出しは `表1` へ逃がす', () => {
    const a = '## 売上 (2026年)\n\n| a | b |\n|---|---|\n| x | 1 |';
    const ra = tableToChart(a, caretIn(a, 'x'));
    expect(ra.ok && ra.name).toBe('売上_2026年');
    const b = '## ＡＢＣ\n\n| a | b |\n|---|---|\n| x | 1 |';
    const rb = tableToChart(b, caretIn(b, 'x'));
    expect(rb.ok && rb.name).toBe('表1');
  });

  it('段落の直後の表は、名前のコメントの前に空行を挟む(段落に飲まれない)', () => {
    const body = '説明の段落\n| a | b |\n|---|---|\n| x | 1 |';
    const r = tableToChart(body, caretIn(body, 'x'));
    if (!r.ok) throw new Error(r.message);
    expect(r.text.startsWith('説明の段落\n\n<!-- dataset: 表1 -->\n| a | b |')).toBe(true);
  });

  it('csv の囲み: 名前が無ければ `name=` を付け、あればそれを使う', () => {
    const a = '```csv\n月,金額\n4月,120\n```';
    const ra = tableToChart(a, caretIn(a, '4月'));
    if (!ra.ok) throw new Error(ra.message);
    expect(ra.text.startsWith('```csv name=表1\n')).toBe(true);
    expect(ra.text.endsWith('```\n\n```chart\n{"source": "dataset:表1"}\n```')).toBe(true);
    expect([...buildNoteDataflow(ra.text).datasets.keys()]).toEqual(['表1']);
    const b = '```csv name=売上\n月,金額\n4月,120\n```';
    const rb = tableToChart(b, caretIn(b, '4月'));
    expect(rb.ok && rb.name).toBe('売上');
    expect(rb.ok && rb.named).toBe(false);
  });

  describe('断る(本文は変えない)', () => {
    it('カーソルが表の外: 案内(「図を挿入」の「グラフ」へ導く)', () => {
      const body = '段落\n\n| a | b |\n|---|---|\n| x | 1 |';
      const r = tableToChart(body, 1);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.reason).toBe('no-table');
      expect(!r.ok && r.message).toContain('「図を挿入」の「グラフ」');
    });

    it('データの行が無い表(見出しだけ・空の升だけ)', () => {
      const a = '| a | b |\n|---|---|';
      expect(tableToChart(a, 2)).toMatchObject({ ok: false, reason: 'no-rows' });
      const b = '| a | b |\n|---|---|\n|  |  |';
      expect(tableToChart(b, 2)).toMatchObject({ ok: false, reason: 'no-rows' });
    });

    it('同じ名前の表が 2 つあれば、どちらを指すか読めないので断る', () => {
      const body = [
        '<!-- dataset: 売上 -->',
        '| a | b |',
        '|---|---|',
        '| x | 1 |',
        '',
        '<!-- dataset: 売上 -->',
        '| a | b |',
        '|---|---|',
        '| y | 2 |',
      ].join('\n');
      expect(tableToChart(body, caretIn(body, 'y'))).toMatchObject({ ok: false, reason: 'bad-name' });
    });

    it('使えない名前(全角英数字)が付いていれば理由を言う', () => {
      const body = '<!-- dataset: ＡＢ -->\n| a | b |\n|---|---|\n| x | 1 |';
      const r = tableToChart(body, caretIn(body, 'x'));
      expect(r).toMatchObject({ ok: false, reason: 'bad-name' });
      expect(!r.ok && r.message).toContain('全角');
    });

    it('同じ表で 2 回押しても、グラフを 2 つ目は入れない', () => {
      const body = '| a | b |\n|---|---|\n| x | 1 |';
      const once = tableToChart(body, 2);
      if (!once.ok) throw new Error(once.message);
      const twice = tableToChart(once.text, caretIn(once.text, 'x'));
      expect(twice).toMatchObject({ ok: false, reason: 'already' });
    });

    it('引用の中の表は断る', () => {
      const body = '> | a | b |\n> |---|---|\n> | x | 1 |';
      expect(tableToChart(body, caretIn(body, 'x'))).toMatchObject({ ok: false, reason: 'nested' });
    });
  });
});

describe('🔴 グラフのサンプル(「図を挿入」の「グラフ」)', () => {
  it('名前付きの表と、それを指すグラフ。ノートの中で名前が重ならない', () => {
    const first = chartSampleBlock('');
    expect(first).toContain('<!-- dataset: グラフの例 -->');
    expect(first).toContain('{"source": "dataset:グラフの例"}');
    expect(buildNoteDataflow(first).diagnostics).toEqual([]);
    const second = chartSampleBlock(first);
    expect(second).toContain('dataset:グラフの例2');
    expect(buildNoteDataflow(`${first}\n${second}`).diagnostics).toEqual([]);
  });
});

/**
 * 🔴 #2138 ① ── **カーソルの無い所から押された「表をグラフにする」**。1 画面の編集では表の最後のセルの `Tab`・外のクリックで
 *   行の欄が閉じる。そこで押されても、最後に開いていた行の表(無ければ本文のただ 1 つの表)を使う。
 */
describe('🔴 欄が閉じた後の「表をグラフにする」(#2138 ①)', () => {
  const ONE = '# 売上\n\n| 月 | 値 |\n|---|---|\n| 1月 | 100 |\n\n後ろの段落';
  const TWO = '| a | b |\n|---|---|\n| 1 | 2 |\n\n段落\n\n| c | d |\n|---|---|\n| 3 | 4 |';

  it('本文の表がちょうど 1 つ: 行の手がかりが無くてもその表をグラフにする(カーソルで押したときと同じ結果)', () => {
    expect(soleTableLine(ONE)).toBe(2);
    const r = tableToChartNear(ONE, null);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const viaCaret = tableToChart(ONE, ONE.indexOf('1月'));
    expect(viaCaret.ok && viaCaret.text).toBe(r.text);
    expect(r.name).toBe('売上');
  });

  it('表が 2 つ: 最後に開いていた行の表を選ぶ。手がかりが無ければ断る(どちらか当て推量で選ばない)', () => {
    expect(soleTableLine(TWO)).toBeNull();
    const second = tableToChartNear(TWO, 8);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.text.indexOf('<!-- dataset:')).toBeGreaterThan(TWO.indexOf('段落'));
    const first = tableToChartNear(TWO, 1);
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.text.startsWith('<!-- dataset:')).toBe(true);
    const none = tableToChartNear(TWO, null);
    expect(none).toEqual({ ok: false, reason: 'no-table', message: TABLE_TO_CHART_NO_TABLE });
    // 手がかりの行が表の外(段落)でも、表が 2 つなら断る
    expect(tableToChartNear(TWO, 4).ok).toBe(false);
  });

  it('最後に開いていた行が表の外でも、本文の表が 1 つならその表を使う / 表が無ければ断る', () => {
    expect(tableToChartNear(ONE, 0).ok).toBe(true);
    expect(soleTableLine('段落だけ\n\n- 箇条')).toBeNull();
    expect(tableToChartNear('段落だけ', null).ok).toBe(false);
  });

  it('囲みの csv の表も 1 つとして数える(表の読み方は tableAt の 1 本)', () => {
    const csv = '```csv\n月,値\n1月,100\n```';
    expect(soleTableLine(csv)).toBe(0);
    expect(soleTableLine(`${csv}\n\n${ONE}`)).toBeNull();
    const r = tableToChartNear(csv, null);
    expect(r.ok).toBe(true);
  });
});


describe('🔴 崩れた表の上で押したとき: 理由と直し方を言う(#2159 §4)', () => {
  const collapsed = '# 売上\n\n| 月 | 売上 | | --- | --- | | 1月 | 100 | | 2月 | 120 |\n\n後ろ';
  it('1 行に潰れた表: 「崩れている」と直し方を返し、本文は変えない', () => {
    const r = tableToChart(collapsed, caretIn(collapsed, '1月'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe('broken-table');
    expect(r.message).toBe(TABLE_TO_CHART_BROKEN);
    expect(r.message).toContain('| --- | --- |');
    expect(r.message).toContain('改行');
  });
  it('区切りの行が無い表も崩れた表として案内する', () => {
    const body = '| 月 | 売上 |\n| 1月 | 100 |\n| 2月 | 120 |';
    const r = tableToChart(body, caretIn(body, '1月'));
    expect(r.ok ? 'ok' : r.reason).toBe('broken-table');
  });
  it('対照群: 表の無い段落・ふつうの文の中の | は今までの案内のまま', () => {
    const body = 'ただの段落です\n\nA と B | C の話';
    expect(tableToChart(body, 2)).toMatchObject({ ok: false, reason: 'no-table', message: TABLE_TO_CHART_NO_TABLE });
    expect(tableToChart(body, caretIn(body, 'B |'))).toMatchObject({ ok: false, reason: 'no-table' });
  });
  it('対照群: 正しい表は今までどおりグラフになる', () => {
    const body = '| 月 | 売上 |\n| --- | --- |\n| 1月 | 100 |';
    expect(tableToChart(body, caretIn(body, '1月')).ok).toBe(true);
  });
  it('囲み(コード)の中の | の行は崩れた表と見なさない', () => {
    const body = '```text\n| a | b |\n| c | d |\n```';
    expect(brokenTableNear(body, null)).toBe(false);
    expect(brokenTableNear(body, 1)).toBe(false);
  });
  it('欄の閉じた 1 画面の編集(手がかり無し): 正しい表が無く崩れた表があれば崩れた表の案内', () => {
    expect(tableToChartNear(collapsed, null)).toMatchObject({ ok: false, reason: 'broken-table' });
    expect(tableToChartNear('段落だけ', null)).toMatchObject({ ok: false, reason: 'no-table' });
  });
  it('表が 2 つあって決まらないときは今までの案内(崩れた表の案内にしない)', () => {
    const t = '| a | b |\n|---|---|\n| 1 | 2 |';
    expect(tableToChartNear(`${t}\n\n${t}\n\n${collapsed}`, null)).toMatchObject({ ok: false, reason: 'no-table' });
  });
});
