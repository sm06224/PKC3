/**
 * 🔴 **リンクを入れる時の候補で、同じ題名のノートを見分ける**(#2416 / 外部レビュー Q-092)。
 *
 * 直す前は、題名も種類も同じ 2 件が「議事録 ノート」と 2 行並び、どちらか見分けられなかった(部品 1 回)。候補から入る
 * リンクは番号で決まるので、選び間違えると違う方を指したままになる。
 * 見る物: 同じ題名が 2 件以上の時だけ、フォルダ・更新日・「同じ題名の i/n 件目」を添え、2 行の字が違う /
 * 対照: 題名が 1 件のノートは今までどおり種類だけ。
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta, Relation } from '../../src/core/model/entry-meta';
import { entryPickRows } from '../../src/features/entry-ref/entry-pick';
import { atChoices } from '../../src/features/markdown/inline-complete';

function meta(lid: string, title: string, over: Partial<EntryMeta> = {}): EntryMeta {
  return {
    lid,
    title,
    archetype: 'text',
    createdAt: null,
    updatedAt: '2026-12-28T10:00:00Z',
    entryOrder: 1,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
    ...over,
  };
}

const metas = new Map<string, EntryMeta>([
  ['f', meta('f', '週次', { archetype: 'folder', entryOrder: 1 })],
  ['a', meta('a', '議事録', { entryOrder: 2 })],
  ['b', meta('b', '議事録', { entryOrder: 3 })],
  ['c', meta('c', '索引', { entryOrder: 4 })],
  ['d', meta('d', '議事録の書き方', { entryOrder: 5 })],
]);
const order = ['f', 'a', 'b', 'c', 'd'];
const relations: Relation[] = [{ id: 'r1', fromLid: 'f', toLid: 'b', kind: 'structural', createdAt: null, updatedAt: null }];

describe('#2416 同じ題名の候補の見分け', () => {
  it('🔴 同じ題名の 2 件は、フォルダ・更新日・何件目かが添わり、字が違う', () => {
    const rows = entryPickRows(metas, order, '議事録', 'c', undefined, relations);
    const a = rows.find((r) => r.lid === 'a')!;
    const b = rows.find((r) => r.lid === 'b')!;
    expect(a.kind, '直す前は「ノート」だけで、2 行が同じだった').not.toBe(b.kind);
    expect(a.kind).toContain('同じ題名の 1/2 件目');
    expect(b.kind).toContain('同じ題名の 2/2 件目');
    expect(a.kind).toContain('フォルダなし');
    expect(b.kind).toContain('週次');
    expect(a.kind).toContain('2026/12/28 更新');
  });

  it('🔴 @ の候補(atChoices)でも同じ見分けが出る', () => {
    const notes = atChoices('議事録', new Date('2026-12-28T00:00:00Z'), metas, order, 'c', relations).filter((x) => x.kind === 'note');
    const subs = notes.filter((x) => x.title === '議事録').map((x) => (x as { sub: string }).sub);
    expect(subs).toHaveLength(2);
    expect(new Set(subs).size, '2 行の添え書きが同じ').toBe(2);
  });

  it('対照: 題名が 1 件のノートは今までどおり種類だけ', () => {
    const rows = entryPickRows(metas, order, '', 'c', undefined, relations);
    expect(rows.find((r) => r.lid === 'd')?.kind).toBe('ノート');
    expect(rows.find((r) => r.lid === 'f')?.kind).toBe('フォルダ');
  });

  it('対照: 関係を渡さない呼び手では、フォルダは添えない(誤った「フォルダなし」を出さない)', () => {
    const rows = entryPickRows(metas, order, '議事録', 'c');
    const b = rows.find((r) => r.lid === 'b')!;
    expect(b.kind).not.toContain('フォルダなし');
    expect(b.kind).toContain('同じ題名の 2/2 件目');
  });
});
