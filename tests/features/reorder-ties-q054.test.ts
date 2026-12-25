/**
 * 🔴 **並びの番号が同じ物があっても、「上へ / 下へ」1 回で 1 段だけ動く**(#2344、外部レビュー Q-054)。
 *
 * > ミュゼの関数の確認: B=3・D=3・C=4(作った順 C → B → D)で B を「下へ」1 回 → D・C・B(2 段動いた)。
 * > ゴミ箱から戻したノートが混ざると、1 つのタブのふつうの操作で同じ番号ができる。
 *
 * ⚠ ドラッグの並べ替え(`reorderDropped`)と 2 ペインも、同じ `MOVE_ENTRY_ORDER` → `reorderSibling` を着くまで撃つ ──
 *   1 段の規則が正しければ、そちらも行き過ぎない。
 */
import { describe, expect, it } from 'vitest';
import { listSiblings, reorderSibling } from '../../src/features/relation/tree';
import type { EntryMeta, Relation } from '../../src/core/model/entry-meta';

const meta = (lid: string, order: number, archetype = 'text'): EntryMeta => ({
  lid,
  title: lid,
  archetype,
  createdAt: null,
  updatedAt: null,
  entryOrder: order,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});
const rel = (from: string, to: string): Relation => ({
  id: `r-${from}-${to}`,
  fromLid: from,
  toLid: to,
  kind: 'structural',
  createdAt: null,
  updatedAt: null,
});

const apply = (metas: Map<string, EntryMeta>, lid: string, dir: 'up' | 'down', relations: Relation[] = []): Map<string, EntryMeta> => {
  const next = new Map(metas);
  for (const mv of reorderSibling(lid, dir, metas, relations)) next.set(mv.lid, { ...next.get(mv.lid)!, entryOrder: mv.entryOrder });
  return next;
};
const orderOf = (metas: Map<string, EntryMeta>, any: string, relations: Relation[] = []): string[] =>
  listSiblings(any, metas, relations).map((m) => m.lid);
const mapOf = (ms: EntryMeta[]): Map<string, EntryMeta> => new Map(ms.map((m) => [m.lid, m]));

describe('🔴 #2344(Q-054): 同じ番号があっても 1 段だけ動く', () => {
  // C=e1(4)・B=e2(3)・D=e3(3) ── 作った順 C → B → D(lid の順)
  const muse = (): Map<string, EntryMeta> => mapOf([meta('e1', 4), meta('e2', 3), meta('e3', 3)]);

  it('ミュゼの形: B を「下へ」1 回 → D・B・C(直す前は D・C・B)', () => {
    const m0 = muse();
    expect(orderOf(m0, 'e1'), '前提: B・D・C').toEqual(['e2', 'e3', 'e1']);
    const m1 = apply(m0, 'e2', 'down');
    expect(orderOf(m1, 'e1')).toEqual(['e3', 'e2', 'e1']);
  });

  it('「上へ」も 1 段だけ: C を「上へ」1 回 → B・C・D', () => {
    const m1 = apply(muse(), 'e1', 'up');
    expect(orderOf(m1, 'e1')).toEqual(['e2', 'e1', 'e3']);
  });

  it('交換した値が第三者と同じになる形でも 1 段だけ(M=3・C0=5・C1=5、C1 の lid が M より前)', () => {
    // 並び: M(3)・C0(5)・C1(5) ── M を「下へ」→ C0・M・C1。⚠ 交換だけだと M=5 が C1 と同じ番号になり、lid の順で C1 の後ろ(2 段)
    const m0 = mapOf([meta('m', 3), meta('c0', 5), meta('c1', 5)]);
    expect(orderOf(m0, 'm')).toEqual(['m', 'c0', 'c1']);
    expect(orderOf(apply(m0, 'm', 'down'), 'm')).toEqual(['c0', 'm', 'c1']);
  });

  it('対照群: 同じ番号が無ければ今までどおり 2 行の交換だけ', () => {
    const m0 = mapOf([meta('a', 1), meta('b', 2), meta('c', 3)]);
    expect(reorderSibling('a', 'down', m0, [])).toEqual([
      { lid: 'a', entryOrder: 2 },
      { lid: 'b', entryOrder: 1 },
    ]);
  });

  it('全部同じ番号でも、どこから押しても 1 段だけ動く(上へ・下へ、全部の位置)', () => {
    const lids = ['a', 'b', 'c', 'd', 'e'];
    for (const dir of ['up', 'down'] as const) {
      for (let i = 0; i < lids.length; i++) {
        const m0 = mapOf(lids.map((l) => meta(l, 7)));
        const before = orderOf(m0, 'a');
        const after = orderOf(apply(m0, before[i]!, dir), 'a');
        const want = [...before];
        const j = i + (dir === 'up' ? -1 : 1);
        if (j >= 0 && j < want.length) [want[i], want[j]] = [want[j]!, want[i]!];
        expect(after, `${dir} ${before[i]}`).toEqual(want);
      }
    }
  });

  it('同じ番号が混ざった並びで「下へ」を続けて押すと、1 段ずつ端まで行く(ドラッグの道と同じ撃ち方)', () => {
    let m = mapOf([meta('x', 2), meta('a', 2), meta('b', 4), meta('c', 4), meta('d', 4), meta('e', 9)]);
    const start = orderOf(m, 'x');
    for (let k = 1; k < start.length; k++) {
      m = apply(m, 'a', 'down');
      expect(orderOf(m, 'x').indexOf('a'), `${k} 回目`).toBe(start.indexOf('a') + k > start.length - 1 ? start.length - 1 : start.indexOf('a') + k);
    }
  });

  it('動かすのは同じフォルダの中だけ(別のフォルダの値に触らない)', () => {
    const m0 = mapOf([meta('F', 1, 'folder'), meta('G', 2, 'folder'), meta('a', 3), meta('b', 3), meta('c', 4), meta('y', 3), meta('z', 4)]);
    const rels = [rel('F', 'a'), rel('F', 'b'), rel('F', 'c'), rel('G', 'y'), rel('G', 'z')];
    expect(orderOf(m0, 'a', rels), '前提: F の中の 3 件だけが兄弟').toEqual(['a', 'b', 'c']);
    const moves = reorderSibling('a', 'down', m0, rels);
    for (const mv of moves) expect(['a', 'b', 'c'], `${mv.lid} は別のフォルダ`).toContain(mv.lid);
    expect(orderOf(apply(m0, 'a', 'down', rels), 'a', rels)).toEqual(['b', 'a', 'c']);
  });
});
