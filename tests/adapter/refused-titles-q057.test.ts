/**
 * 🔴 断られた時の赤い字に、断られた物の題名を置く(#2351、外部レビュー Q-057)。
 *
 * 守るもの:
 * - まとめてゴミ箱へ移して 2 件断られると、直す前は同じ字が 2 回並ぶだけだった → 字ごとに題名が違う
 * - 名前の変更・種類の変更・並べ替えの断りにも題名が入る(画面からもう消えた物は、発火時に運んだ題名を使う)
 * - 詳細メッセージ画面の記録: 題名は「…」に伏せ、2 つの題名を置く字(つながり)も間の字が消えない
 * - 対照: 題名の間がつなぎの語でない字は、今までどおり 1 つに潰す(題名の中の字を出さない規則は外さない)
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import {
  fixedHeadOfOpError,
  fixedTailOfOpError,
  kindRefusedText,
  quotedTitle,
  relationRefusedText,
  renameRefusedText,
  reorderMissingText,
  reorderRefusedText,
  trashRefusedText,
} from '../../src/features/message/caution-events';
import { sanitizeMessageText } from '../../src/features/message/message-log';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));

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

/** `main.ts` の OP_FAILED の積み口と同じ組み立て。 */
const stored = (error: string): string => sanitizeMessageText(error, fixedHeadOfOpError(error), fixedTailOfOpError(error) ?? '');

function rig(over: Record<string, unknown>): { d: Dispatcher; errors: string[] } {
  const d = new Dispatcher();
  connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async () => '本文\n',
    deleteEntry: async () => {},
    setEntryParent: async () => {},
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () => Promise.reject(new Error('使わない')),
    reorderEntry: async () => stubStamps(),
    persistEntry: async () => stubStamps(),
    ...over,
  } as never);
  const errors: string[] = [];
  let last: string | null = null;
  d.onState((s) => {
    if (s.error !== null && s.error !== last) errors.push(s.error);
    last = s.error;
  });
  d.dispatch({
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta('a', '買い物', 1), meta('b', '旅行の計画', 2), meta('c', 'メモ', 3)],
    relations: [],
  });
  return { d, errors };
}

describe('#2351 断りの字の題名(Q-057)', () => {
  it('🔴 まとめてゴミ箱へ移して 2 件断られると、字ごとに断られた物の題名が入る(同じ字が 2 回並ばない)', async () => {
    const t = rig({
      deleteEntry: async () => {
        throw new Error('断った');
      },
    });
    t.d.dispatch({ type: 'DELETE_ENTRIES', lids: ['a', 'b'] });
    await tick();
    // 🔴 断られたので一覧へ戻っている(#2382)
    expect(t.d.getState().entryMetas.has('a'), '断られたのに一覧へ戻っていない').toBe(true);
    expect(t.errors).toEqual([
      '「買い物」をゴミ箱へ移せませんでした(一覧に戻しました): 断った',
      '「旅行の計画」をゴミ箱へ移せませんでした(一覧に戻しました): 断った',
    ]);
  });

  it('🔴 名前の変更の断りには、画面に出ている新しい名前が入る', async () => {
    const t = rig({
      renameEntry: async () => {
        throw new Error('断った');
      },
    });
    t.d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: '買い物リスト' });
    await tick();
    expect(t.d.getState().error).toBe('「買い物リスト」に名前を変えられませんでした(画面の名前も元に戻しました): 断った');
  });

  it('🔴 並べ替えの断りには、動かした物の題名が頭に入る(押し出された隣は「ほか N 件」)', async () => {
    const t = rig({
      reorderEntries: async () => {
        throw new Error('断った');
      },
    });
    t.d.dispatch({ type: 'MOVE_ENTRY_ORDER', lid: 'a', direction: 'down' });
    await tick();
    expect(t.d.getState().error).toBe('「買い物」ほか 1 件の並べ替えを保存できませんでした(画面の並びも元に戻しました): 断った');
  });

  it('字の形: 題名が空なら題名を置かない / 長い題名は切る', () => {
    expect(trashRefusedText('', 'x')).toBe('ゴミ箱へ移せませんでした(再読み込みすると元に戻ります): x');
    expect(renameRefusedText('  ', 'x')).toBe('名前を変えられませんでした(再読み込みで元の名前に戻ります): x');
    expect(kindRefusedText('', 'x')).toBe('種類を変えられませんでした: x');
    expect(kindRefusedText('表', 'x')).toBe('「表」の種類を変えられませんでした: x');
    expect(relationRefusedText('', 'B', false, 'x')).toBe('つながりを保存できません: x');
    expect(reorderRefusedText([], 'x')).toBe('並べ替えを保存できませんでした: x');
    expect(reorderRefusedText(['A'], 'x')).toBe('「A」の並べ替えを保存できませんでした: x');
    expect(reorderMissingText('')).toBe('並べ替え: ノートが見つかりません');
    expect(quotedTitle('あいうえおかきくけこさしすせそたちつてとなにぬねの')).toBe('「あいうえおかきくけこさしすせそたちつてとなにぬね…」');
  });

  it('🔴 記録では題名を「…」に伏せ、題名を 2 つ置く字(つながり)も間の字を残す', () => {
    expect(stored(trashRefusedText('秘密の計画', '断った'))).toBe('「…」をゴミ箱へ移せませんでした(再読み込みすると元に戻ります): 断った');
    expect(stored(renameRefusedText('秘密の計画', '断った'))).toBe('「…」に名前を変えられませんでした(再読み込みで元の名前に戻ります): 断った');
    expect(stored(relationRefusedText('秘密A', '秘密B', false, '断った'))).toBe('「…」から「…」へのつながりを保存できません: 断った');
    expect(stored(relationRefusedText('秘密A', '秘密B', true, '断った'))).toBe('「…」から「…」へのつながりを消せません: 断った');
    expect(stored(reorderRefusedText(['秘密A', '秘密B'], '断った'))).toBe('「…」ほか 1 件の並べ替えを保存できませんでした: 断った');
  });

  it('⚠ 対照: 題名の間がつなぎの語でない字は 1 つに潰す(題名に 」「 を含む形で中身を出さない規則は外さない)', () => {
    expect(stored('「A」の中の「B」を移せません: x')).toBe('「…」を移せません: x');
    const leaky = relationRefusedText('a」秘密の字「b', 'c', false, 'x');
    expect(stored(leaky)).not.toContain('秘密');
  });
});
