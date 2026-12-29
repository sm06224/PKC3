/**
 * 🔴 **打ちながら出る候補の件数の行の言い方**(#2437 / 外部レビュー Q-097)。
 *
 * 直す前は「12 件のうち 8 件を出しています」── 何を数えたかが無く、「出しています」が「画面に見えている数」とも読めた。
 * 「候補 12 件のうち 8 件が入っています」にする。替えるのは @ ・ / ・ (asset: の候補(`completeCutNote`)だけで、
 * ノートリンクを挿入(`entryPickNote`)の字はそのまま(対照)。
 */
import { describe, expect, it } from 'vitest';
import { completeCutNote } from '../../src/features/markdown/inline-complete';
import { entryPickNote } from '../../src/features/entry-ref/entry-pick';

describe('#2437 候補の件数の行の言い方', () => {
  it('🔴 「候補 N 件のうち M 件が入っています」', () => {
    const s = completeCutNote(8, 40);
    expect(s).toBe('候補 40 件のうち 8 件が入っています。続けて打つと絞れます');
    expect(s, '「出しています」は使わない').not.toContain('出しています');
  });
  it('切っていなければ出さない', () => {
    expect(completeCutNote(8, 8)).toBe('');
    expect(completeCutNote(3, 3)).toBe('');
  });
  it('対照: ノートリンクを挿入の字は替えない', () => {
    expect(entryPickNote(50, 60)).toBe('60 件のうち 50 件を出しています。題名を打つと絞れます');
  });
});
