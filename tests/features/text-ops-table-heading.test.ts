/**
 * 🔴 #2119 A-1: 見出しの行を選んで(または見出しの上にカーソルを置いて)「表」を押しても、見出しは消えない。
 * 直す前は見出しの字が 1 列の表のセルに化けて見出しが消え、カーソルが見出しの途中なら見出しが 2 つに割れていた。
 */
import { describe, expect, it } from 'vitest';
import { applyFormat, tableOpMadeSingleColumn } from '../../src/features/markdown/text-ops';

const TABLE = '| 項目 | 値 |\n|---|---|\n|  |  |\n';

describe('🔴 見出しの上で「表」を押す(#2119 A-1)', () => {
  it('見出しの行を全選択して押すと、見出しを残して下に空行を挟んで空の表が入る', () => {
    const text = '# 見出し';
    const out = applyFormat({ text, start: 0, end: text.length }, 'table');
    expect(out.text).toBe(`# 見出し\n\n${TABLE}`);
    // カーソルは表の最初の空のセル
    expect(out.start).toBe(out.end);
    expect(out.text.slice(0, out.start)).toBe('# 見出し\n\n| 項目 | 値 |\n|---|---|\n| ');
    expect(tableOpMadeSingleColumn({ text, start: 0, end: text.length })).toBe(false);
  });

  it('見出しの途中にカーソルがあっても見出しは割れず、見出しの下に入る(後ろの段落も残る)', () => {
    const text = '## 第一章\n\n本文';
    const out = applyFormat({ text, start: 5, end: 5 }, 'table');
    expect(out.text).toBe(`## 第一章\n\n${TABLE}\n\n本文`);
    expect(out.text).toContain('## 第一章\n');
    expect(out.text.endsWith('本文')).toBe(true);
  });

  it('見出しの行の先頭(行頭)にカーソルがあっても見出しの上へは入れない', () => {
    const text = 'まえ\n\n# 題\nあと';
    const at = text.indexOf('# 題');
    const out = applyFormat({ text, start: at, end: at }, 'table');
    expect(out.text).toBe(`まえ\n\n# 題\n\n${TABLE}\nあと`);
  });

  it('末尾の改行まで含めて見出しを選んでも、次の行は巻き込まない', () => {
    const text = '# 題\n本文の行';
    const out = applyFormat({ text, start: 0, end: 4 }, 'table');
    expect(out.text).toBe(`# 題\n\n${TABLE}\n本文の行`);
  });

  it('見出し + 区切りのある行を選ぶと、見出しは残して残りの行だけを表にする', () => {
    const text = '# 売上\n月,金額\n1月,100';
    const out = applyFormat({ text, start: 0, end: text.length }, 'table');
    expect(out.text.startsWith('# 売上\n')).toBe(true);
    expect(out.text).toContain('| 月 | 金額 |');
    expect(out.text).toContain('| 1月 | 100 |');
    expect(out.text).not.toContain('| # 売上');
  });

  it('見出しに触れていない選択は今までどおり(区切りの無い文は 1 列の表)', () => {
    const text = 'ただの文';
    expect(tableOpMadeSingleColumn({ text, start: 0, end: 4 })).toBe(true);
    const out = applyFormat({ text, start: 0, end: 4 }, 'table');
    expect(out.text).toContain('ただの文');
    expect(out.text.startsWith('|')).toBe(true);
  });

  it('「#」だけの行や `#タグ` は見出しとして扱わない(今までどおり)', () => {
    const text = '#タグ';
    const out = applyFormat({ text, start: 0, end: text.length }, 'table');
    expect(out.text.startsWith('|')).toBe(true);
  });
});
