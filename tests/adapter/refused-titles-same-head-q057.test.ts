/**
 * 🔴 頭の 24 字が同じ 2 件をまとめてゴミ箱へ移して断られても、断りの字が同じにならない(#2353、外部レビュー Q-057 の残り)。
 *
 * 守るもの(場面 1〜6 はミュゼの設計、7 は Claude の設計):
 * 1. 終わりだけ違う 2 件 → 頭 10 字＋…＋終わり 13 字(尻尾形)
 * 2. 14 字目が違う 2 件 → 今の形のまま(尻尾形にすると同じ字になる)
 * 3. 場面 1 の 2 件＋別の 1 件 → ぶつかった 2 件だけ替わる
 * 4. 25 字目だけ違う 38 字の 2 件 → 尻尾形でも同じなので今の形のまま(救えない)
 * 5. 「議事録」2 件 → そのまま
 * 6. 24 字ちょうどと、その続きがある 27 字 → 今の形のまま
 * 7. 頭の 10 字目が絵文字の 2 件 → 絵文字が半分に切れない
 * - 部品を通すのは場面 1 だけ(まとめて移して 2 件とも断られると、赤い字が 2 つ違う)
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { distinctRefusalTitles, quotedTitle } from '../../src/features/message/caution-events';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 24 字ちょうど(コードポイント)。 */
const P24 = 'あいうえおかきくけこさしすせそたちつてとなにぬね';
const S1A = `${P24}の点検の記録その1`;
const S1B = `${P24}の点検の記録その2`;
const tailOf = (t: string): string => {
  const p = Array.from(t);
  return `${p.slice(0, 10).join('')}…${p.slice(-13).join('')}`;
};

function meta(lid: string, title: string, order: number): EntryMeta {
  return {
    lid,
    title,
    archetype: 'text',
    createdAt: null,
    updatedAt: null,
    entryOrder: order,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

describe('#2353 頭の 24 字が同じ物の断りの字(Q-057 の残り)', () => {
  it('前提: 今の形では、場面 1 の 2 件は同じ字になる(直す前の姿)', () => {
    expect(Array.from(P24)).toHaveLength(24);
    expect(quotedTitle(S1A)).toBe(quotedTitle(S1B));
  });

  it('🔴 場面 1: 終わりだけ違う 2 件は尻尾形になり、字が分かれる', () => {
    const out = distinctRefusalTitles([S1A, S1B]);
    expect(out).toEqual([tailOf(S1A), tailOf(S1B)]);
    expect(out[0]).not.toBe(out[1]);
    expect(out[0]).toBe('あいうえおかきくけこ…なにぬねの点検の記録その1');
  });

  it('🔴 場面 2: 14 字目が違う 2 件は今の形のまま(尻尾形では同じ字になる)', () => {
    const a = 'ABCDEFGHIJKLM変電所の設備点検の結果をまとめた記録です';
    const b = 'ABCDEFGHIJKLM発電所の設備点検の結果をまとめた記録です';
    expect(tailOf(a), '前提: 尻尾形なら同じ字').toBe(tailOf(b));
    const out = distinctRefusalTitles([a, b]);
    expect(out).toEqual([`${Array.from(a).slice(0, 24).join('')}…`, `${Array.from(b).slice(0, 24).join('')}…`]);
    expect(out[0]).not.toBe(out[1]);
  });

  it('🔴 場面 3: ぶつかった 2 件だけ替わり、別の 1 件は今の形のまま', () => {
    const other = 'かきくけこさしすせそたちつてとなにぬねのはひふへほまみむめも';
    const out = distinctRefusalTitles([S1A, other, S1B]);
    expect(out).toEqual([tailOf(S1A), `${Array.from(other).slice(0, 24).join('')}…`, tailOf(S1B)]);
  });

  it('場面 4: 25 字目だけ違う 38 字の 2 件は尻尾形でも同じなので、今の形のまま(救えない)', () => {
    const rest = 'の点検の記録をまとめたもの';
    const a = `${P24}X${rest}`;
    const b = `${P24}Y${rest}`;
    expect(Array.from(a)).toHaveLength(38);
    expect(tailOf(a), '前提: 尻尾形でも同じ').toBe(tailOf(b));
    expect(distinctRefusalTitles([a, b])).toEqual([`${P24}…`, `${P24}…`]);
  });

  it('場面 5: 短い同じ題名 2 件はそのまま', () => {
    expect(distinctRefusalTitles(['議事録', '議事録'])).toEqual(['議事録', '議事録']);
  });

  it('場面 6: 24 字ちょうどと、その続きがある 27 字は今の形のまま', () => {
    expect(distinctRefusalTitles([P24, `${P24}の続き`])).toEqual([P24, `${P24}…`]);
  });

  it('🔴 場面 7: 頭の 10 字目が絵文字でも、絵文字が半分に切れない', () => {
    const head = 'あいうえおかきくけ😀';
    const a = `${head}さしすせそたちつてとなにぬねの記録その1`;
    const b = `${head}さしすせそたちつてとなにぬねの記録その2`;
    const out = distinctRefusalTitles([a, b]);
    expect(out[0]!.startsWith(`${head}…`)).toBe(true);
    expect(out[0]).not.toBe(out[1]);
    for (const t of out) expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t), t).toBe(false);
  });

  it('出来上がった字は、断りの字を作る所でもう一度切っても変わらない', () => {
    const out = distinctRefusalTitles([S1A, S1B, `${P24}の続き`, '議事録', '']);
    for (const t of out) expect(quotedTitle(t)).toBe(t === '' ? '' : `「${t}」`);
  });

  it('🔴 部品を通す(場面 1): まとめて移して 2 件とも断られると、赤い字が 2 つ違う', async () => {
    const d = new Dispatcher();
    connectStoreEffects(d, {
      ...stubRevisionOps(),
      getBody: async () => '本文\n',
      deleteEntry: async () => {
        throw new Error('断った');
      },
      setEntryParent: async () => {},
      renameEntry: async () => stubStamps(),
      replaceAssetRefs: () => Promise.reject(new Error('使わない')),
      reorderEntry: async () => stubStamps(),
      persistEntry: async () => stubStamps(),
    } as never);
    const errors: string[] = [];
    let last: string | null = null;
    d.onState((s) => {
      if (s.error !== null && s.error !== last) errors.push(s.error);
      last = s.error;
    });
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', S1A, 1), meta('b', S1B, 2)], relations: [] });
    d.dispatch({ type: 'DELETE_ENTRIES', lids: ['a', 'b'] });
    await tick();
    // ⚠ 同じ字が 2 回続くと、この数え方では 1 回になる ── 2 つ並ぶこと自体が「違う字」の確かめ
    expect(errors).toEqual([
      `「${tailOf(S1A)}」をゴミ箱へ移せませんでした(再読み込みすると元に戻ります): 断った`,
      `「${tailOf(S1B)}」をゴミ箱へ移せませんでした(再読み込みすると元に戻ります): 断った`,
    ]);
  });
});
