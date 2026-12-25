/** @vitest-environment node */
/**
 * #2252(外部レビュー Q-015)── 1 面の編集の行の欄は「frontmatter を外した本文」に打ちかけを継ぎ足す。
 * 控えとグラフへ渡すときに frontmatter を付け直す規則(`withFrontmatterOf`)は 1 本。
 */
import { describe, expect, it } from 'vitest';
import { bodyBelowFrontmatter, withFrontmatterOf } from '@features/markdown/frontmatter';

describe('withFrontmatterOf(#2252)', () => {
  it('🔴 frontmatter のあるノート: 外した本文へ付け直すと元に戻る(往復で 1 バイトも変わらない)', () => {
    const src = '---\ntitle: 前書き\ntags: [a, b]\n---\n本文1\n本文2\n';
    const rest = src.split('\n').slice(4).join('\n');
    expect(withFrontmatterOf(src, rest)).toBe(src);
    expect(withFrontmatterOf(src, '書き換えた1\n本文2\n')).toBe('---\ntitle: 前書き\ntags: [a, b]\n---\n書き換えた1\n本文2\n');
  });

  it('frontmatter の直後の空行は本文の側に残る(行の欄の切り方と同じ物理行)', () => {
    const src = '---\ntitle: x\n---\n\n本文\n';
    const rest = src.split('\n').slice(3).join('\n');
    expect(rest.startsWith('\n')).toBe(true);
    expect(withFrontmatterOf(src, rest)).toBe(src);
  });

  it('CRLF の frontmatter も行の字のまま付け直す', () => {
    const src = '---\r\ntitle: x\r\n---\r\n本文\r\n';
    const rest = src.split('\n').slice(3).join('\n');
    expect(withFrontmatterOf(src, rest)).toBe(src);
  });

  it('対照: frontmatter が無ければ何も足さない(本文が --- の区切りで始まっても、閉じが無ければ足さない)', () => {
    expect(withFrontmatterOf('本文\n', '書き換え\n')).toBe('書き換え\n');
    expect(withFrontmatterOf('---\n閉じない\n', 'x\n')).toBe('x\n');
    expect(bodyBelowFrontmatter('本文\n')).toBe('本文\n');
  });
});
