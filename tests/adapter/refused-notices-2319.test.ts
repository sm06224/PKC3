/** @vitest-environment happy-dom */
/**
 * 🔴 #2319 ── 先に「…しました」と言い、保存側に断られても知らせと「元に戻す」が残る形(#2317 と同じ形の残り)。
 * 重い 3 件(ゴミ箱へ移す・名前を変える・2 ペインのコピー)を、開発版の形の実ブラウザで再現した(断りは調査用の枝で作った):
 * 赤い字(10 秒)が降りた後も「…しました」だけの札が残り、断られた後の「元に戻す」は「ゴミ箱から消えていたので…」と断られる /
 * 書けていない複製を「ゴミ箱へ入れました」と言う。物は変わらなかった(再読み込みで元どおり)。
 * 🔑 断りは「どのノートの書込か」を `errorAbout` に控え、自分のノートが入った断りでだけ取り下げる(`refusal-watch.ts`)。
 * ⚠ 札は `main.ts` と同じ配線でつなぐ(#2260 の test は札を見ていなかったので Q-024 の残りを見逃した)。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { createStatusNotices, type StatusNotices } from '../../src/adapter/ui/render/status-lifetime';
import { setNoticeWithdrawer } from '../../src/adapter/ui/render/notice-withdraw';
import { refusedSince } from '../../src/adapter/ui/render/refusal-watch';
import { clearTrashOffer, currentTrashOffer, offerTrashUndo } from '../../src/adapter/ui/render/trash-undo';
import { clearRenameOffer, currentRenameOffer, renameOfferingUndo } from '../../src/adapter/ui/render/rename-undo';
import { clearDualMoveOffer, currentDualMoveOffer, offerDualCopyUndo } from '../../src/adapter/ui/render/dual-move-undo';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const meta = (lid: string, order: number, title: string): EntryMeta => ({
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
});

/** 状態の知らせを札へ出す(`main.ts` と同じ向き)+ 取り下げの口を札へ繋ぐ。 */
function rig(): { d: Dispatcher; toast: StatusNotices; off: () => void } {
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', 1, 'あ'), meta('b', 2, 'い')], relations: [] });
  const toast = createStatusNotices({
    post: () => {},
    paint: () => {},
    paintActions: () => false,
    expire: (text) => d.dispatch({ type: 'NOTICE_EXPIRED', message: text }),
    setTimer: () => 0,
    clearTimer: () => {},
  });
  let shown: string | null = null;
  const offState = d.onState((st) => {
    if (st.notice === null) shown = null;
    if (st.notice !== null && st.notice !== shown) {
      shown = st.notice;
      toast.show(st.notice);
    }
  });
  setNoticeWithdrawer((text) => toast.withdraw(text));
  return {
    d,
    toast,
    off: () => {
      offState();
      setNoticeWithdrawer(null);
    },
  };
}
let offs: Array<() => void> = [];
const track = <T extends { off: () => void }>(r: T): T => (offs.push(r.off), r);
afterEach(() => {
  for (const f of offs) f();
  offs = [];
  clearTrashOffer();
  clearRenameOffer();
  clearDualMoveOffer();
});

describe('refusedSince(純関数)', () => {
  it('控えの後に出た断りで、自分のノートが入っている時だけ真', () => {
    expect(refusedSince({ errorSeq: 3, errorAbout: { seq: 3, lids: ['a'] } }, 2, ['a'])).toBe(true);
    expect(refusedSince({ errorSeq: 3, errorAbout: { seq: 3, lids: ['b'] } }, 2, ['a']), '別のノートの断り').toBe(false);
    expect(refusedSince({ errorSeq: 3, errorAbout: { seq: 2, lids: ['a'] } }, 2, ['a']), '古い断りの控えで新しいエラーを読む').toBe(false);
    expect(refusedSince({ errorSeq: 2, errorAbout: { seq: 2, lids: ['a'] } }, 2, ['a']), '撃つ前からあった断り').toBe(false);
    expect(refusedSince({ errorSeq: 3, errorAbout: null }, 2, ['a']), 'どのノートか分からない断り').toBe(false);
  });
});

describe('ゴミ箱へ移す(#2319)', () => {
  it('🔴 断られたら「ゴミ箱へ移しました」と「元に戻す」を札からも引っ込める(赤い字は残る)', () => {
    const { d, toast } = track(rig());
    offerTrashUndo(d, [{ lid: 'a', title: 'あ' }]);
    expect(toast.noticeLine(), '前提').toContain('ゴミ箱へ移しました');
    d.dispatch({ type: 'OP_FAILED', error: 'ゴミ箱へ移せませんでした(再読み込みすると元に戻ります): x', lids: ['a'] });
    expect(currentTrashOffer(), '断られたのに「元に戻す」が残っている').toBeNull();
    expect(toast.noticeLine(), '断られたのに札に「ゴミ箱へ移しました」が残っている').toBe('');
    expect(d.getState().error ?? '').toContain('ゴミ箱へ移せませんでした');
  });
  it('⚠ 対照: 書けた時(時間で「元に戻す」が消えても字は残る)/ 別のノートの断り・どれか分からない断りでは引っ込めない', () => {
    const { d, toast } = track(rig());
    offerTrashUndo(d, [{ lid: 'a', title: 'あ' }]);
    const said = toast.noticeLine();
    d.dispatch({ type: 'OP_FAILED', error: '別の断り', lids: ['b'] });
    d.dispatch({ type: 'OP_FAILED', error: 'どれか分からない断り' });
    expect(currentTrashOffer()).not.toBeNull();
    expect(toast.noticeLine()).toBe(said);
    clearTrashOffer(); // 7 秒の時計と同じ呼び方
    expect(toast.noticeLine(), '時間で「元に戻す」が消えただけで札の字まで消した').toBe(said);
  });
  it('⚠ 対照: 断られる前に替わった別の新しい知らせは消さない', () => {
    const { d, toast } = track(rig());
    offerTrashUndo(d, [{ lid: 'a', title: 'あ' }]);
    d.dispatch({ type: 'OP_NOTICE', message: '参照をコピーしました' });
    d.dispatch({ type: 'OP_FAILED', error: 'ゴミ箱へ移せませんでした: x', lids: ['a'] });
    expect(toast.noticeLine()).toBe('参照をコピーしました');
    expect(currentTrashOffer()).toBeNull();
  });
});

describe('名前を変える(#2319)', () => {
  it('🔴 断られたら「題名を…に変えました」と「元に戻す」を札からも引っ込める', () => {
    const { d, toast } = track(rig());
    renameOfferingUndo(d, 'a', () => d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: 'あたらしい' }));
    expect(toast.noticeLine(), '前提').toContain('に変えました');
    d.dispatch({ type: 'OP_FAILED', error: '名前を保存できませんでした(再読み込みすると元の名前に戻ります): x', lids: ['a'] });
    expect(currentRenameOffer()).toBeNull();
    expect(toast.noticeLine()).toBe('');
  });
  it('⚠ 対照: 別のノートの断りでは引っ込めない / 時間で消えても字は残る', () => {
    const { d, toast } = track(rig());
    renameOfferingUndo(d, 'a', () => d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'a', title: 'あたらしい' }));
    const said = toast.noticeLine();
    d.dispatch({ type: 'OP_FAILED', error: '名前を保存できませんでした: x', lids: ['b'] });
    expect(currentRenameOffer()).not.toBeNull();
    clearRenameOffer();
    expect(toast.noticeLine()).toBe(said);
  });
});

describe('2 ペインのコピー(#2319)', () => {
  it('🔴 作った複製が書けなかったら「コピーしました」と「元に戻す」を札からも引っ込める', () => {
    const { d, toast } = track(rig());
    offerDualCopyUndo(d, ['c1'], '1 件を「はこ」へコピーしました');
    expect(toast.noticeLine()).toBe('1 件を「はこ」へコピーしました');
    d.dispatch({ type: 'SYS_ERROR', error: '保存できませんでした: x', lids: ['c1'] });
    expect(currentDualMoveOffer()).toBeNull();
    expect(toast.noticeLine()).toBe('');
  });
  it('⚠ 対照: 別のノートの保存の断りでは引っ込めない', () => {
    const { d, toast } = track(rig());
    offerDualCopyUndo(d, ['c1'], '1 件を「はこ」へコピーしました');
    d.dispatch({ type: 'SYS_ERROR', error: '保存できませんでした: x', lids: ['a'] });
    expect(currentDualMoveOffer()).not.toBeNull();
    expect(toast.noticeLine()).toBe('1 件を「はこ」へコピーしました');
  });
});

describe('保存側の断りが「どのノートか」を持つ(store-effects)', () => {
  const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const port = (over: Record<string, unknown>) => ({
    ...stubRevisionOps(),
    getBody: async () => null,
    deleteEntry: async () => {},
    setEntryParent: async () => {},
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () => Promise.reject(new Error('この test では使わない')),
    reorderEntry: async () => stubStamps(),
    persistEntry: async () => stubStamps(),
    ...over,
  });
  it('🔴 ゴミ箱へ移す・名前を変える・並べ替えの断りは、そのノートを控える', async () => {
    const d = new Dispatcher();
    connectStoreEffects(
      d,
      port({
        deleteEntry: async () => {
          throw new Error('断った');
        },
        renameEntry: async () => {
          throw new Error('断った');
        },
        reorderEntry: async () => {
          throw new Error('断った');
        },
      }) as never,
    );
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', 1, 'あ'), meta('b', 2, 'い')], relations: [] });
    d.dispatch({ type: 'DELETE_ENTRY', lid: 'a' });
    await tick(20);
    expect(d.getState().error ?? '').toContain('ゴミ箱へ移せませんでした');
    expect(d.getState().errorAbout).toEqual({ seq: d.getState().errorSeq, lids: ['a'] });
    d.dispatch({ type: 'RENAME_ENTRY_TITLE', lid: 'b', title: 'いい' });
    await tick(20);
    expect(d.getState().error ?? '').toContain('名前を保存できませんでした');
    expect(d.getState().errorAbout).toEqual({ seq: d.getState().errorSeq, lids: ['b'] });
  });
});
