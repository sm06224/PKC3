/**
 * 🔴 **改名で書き換えなかった [[題名]] の知らせの字**(#2406 / 外部レビュー Q-086)。数と理由は保存の worker が返す
 *   (`rename-links-2406-2407.test.ts`)。ここは字だけ: 題名は「」で囲み(メッセージでは伏せる)、長い題名は切る。
 */
import { describe, expect, it } from 'vitest';
import { renameKeptLinksLine, renameTakeoverLine } from '../../src/adapter/state/store-effects';

describe('#2406 知らせの字', () => {
  it('知らせの字: 題名は「」で囲み(メッセージでは伏せる)、長い題名は切る', () => {
    expect(renameKeptLinksLine('旧題', { notes: 2, reason: 'same-title' })).toBe('2 件のノートの「[[旧題]]」は、リンク先が無くなりました(同じ題名のノートがほかにあるので、書き換えていません)');
    expect(renameKeptLinksLine('旧題', undefined)).toBe('');
    expect(renameKeptLinksLine('あ'.repeat(30), { notes: 1, reason: 'unwritable' })).toBe(
      `1 件のノートの「[[${'あ'.repeat(24)}…]]」は、リンク先が無くなりました(新しい題名は [[ ]] の中に書けない字を含むので、書き換えていません)`,
    );
  });

  it('🔴 #2410 前の題名のノートがほかにも在る時は、リンクがそちらを指すと言う(直す前は理由だけで、今どうなったかが無かった)', () => {
    expect(renameKeptLinksLine('双子', { notes: 1, reason: 'old-title-shared' })).toBe(
      '1 件のノートの「[[双子]]」は、同じ題名のほかのノートを指します(書き換えていません)',
    );
    expect(renameKeptLinksLine('旧題', { notes: 1, reason: 'same-title' })).toContain('リンク先が無くなりました');
  });

  it('🔴 #2414 改名で [[新題]] の行き先がこのノートに変わった数を言う。無ければ空', () => {
    expect(renameTakeoverLine('行き先', { notes: 2 })).toBe(
      '2 件のノートの「[[行き先]]」は、これからこのノートを開きます(前は同じ題名のほかのノートを開いていました)',
    );
    expect(renameTakeoverLine('行き先', undefined)).toBe('');
  });
});
