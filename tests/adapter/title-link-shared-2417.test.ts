/** @vitest-environment happy-dom */
/**
 * 🔴 **同じ題名のノートがほかにも在る `[[題名]]` の印**(#2417 / 外部レビュー Q-090 の残り)。
 *
 * 直す前は、改名・フォルダへの移動・並べ替え・ゴミ箱で `[[題名]]` の開く先が入れ替わっても、字も見た目も同じで気づけな
 * かった。見る物: 同じ題名が 2 件以上ある時だけ「(+N)」の印と押す前の案内が付き、1 件に戻ると外れる / 開く先の規則は
 * 今までと同じ(`titleNoteIndex` と同じ 1 件)/ 対照: 片付けたノートは数えない、題名が 1 件なら付けない。
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { applyTitleLinks, titleLinkSharedHint } from '../../src/adapter/ui/render/title-links';
import { titleNoteIndex, titleNoteStats } from '../../src/features/schedule/today-note';

function meta(lid: string, title: string, order: number, over: Partial<EntryMeta> = {}): EntryMeta {
  return { lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: order, status: null, date: null, archived: false, bodyChars: null, ...over };
}

function host(title: string): { root: HTMLElement; link: HTMLElement } {
  const root = document.createElement('div');
  const link = document.createElement('span');
  link.className = 'pkc-title-link';
  link.setAttribute('data-pkc-title', title);
  link.textContent = title;
  root.append(link);
  return { root, link };
}

describe('#2417 同じ題名がほかにも在る [[題名]] の印', () => {
  it('🔴 同じ題名が 2 件あれば「(+1)」の数と案内が付く(直す前は何も付かなかった)', () => {
    const { root, link } = host('双子');
    applyTitleLinks(root, [meta('a', '双子', 1), meta('b', '双子', 2)]);
    expect(link.getAttribute('data-pkc-link-others')).toBe('1');
    expect(link.getAttribute('title')).toBe(titleLinkSharedHint(1));
    // ⚠ 開く方の居場所を言う字は #2421(title-link-hint-where-2421.test.ts)。居場所を渡さない時は、どちらとも言わない
    expect(titleLinkSharedHint(1)).toBe('同じ題名のノートがほかに 1 件あります(押すとそのうちの 1 件を開きます)');
  });

  it('🔴 1 件に戻れば印も案内も外れる(描き直さずに当て直す)', () => {
    const { root, link } = host('双子');
    applyTitleLinks(root, [meta('a', '双子', 1), meta('b', '双子', 2)]);
    applyTitleLinks(root, [meta('a', '双子', 1)]);
    expect(link.hasAttribute('data-pkc-link-others')).toBe(false);
    expect(link.hasAttribute('title')).toBe(false);
  });

  it('対照: 片付けたノートは数えない(開く先にならない)、題名が 1 件なら付けない', () => {
    const { root, link } = host('双子');
    applyTitleLinks(root, [meta('a', '双子', 1), meta('b', '双子', 2, { archived: true })]);
    expect(link.hasAttribute('data-pkc-link-others')).toBe(false);
  });

  it('対照: 人が付けた案内(title)は潰さない', () => {
    const { root, link } = host('双子');
    link.setAttribute('title', '自分で書いた説明');
    applyTitleLinks(root, [meta('a', '双子', 1), meta('b', '双子', 2)]);
    expect(link.getAttribute('title')).toBe('自分で書いた説明');
    expect(link.getAttribute('data-pkc-link-others')).toBe('1');
  });

  it('開く先の規則は今までと同じ(titleNoteIndex と同じ 1 件を選ぶ)', () => {
    const metas = [meta('a', 'X', 5), meta('b', 'X', 2), meta('c', 'X', 2), meta('d', 'Y', 1, { archived: true }), meta('e', 'Y', 3)];
    const idx = titleNoteIndex(metas);
    const st = titleNoteStats(metas);
    for (const [t, m] of idx) expect(st.get(t)?.note.lid, t).toBe(m.lid);
    expect(st.get('X')?.count).toBe(3);
    expect(st.get('Y')?.count).toBe(1);
  });
});
