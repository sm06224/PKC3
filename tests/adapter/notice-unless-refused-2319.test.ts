/** @vitest-environment happy-dom */
/**
 * 🔴 #2319 ── 「元に戻す」を持たない「…しました」(並べ替え・元に戻した後・作った・足した・取り込みの取り消し 等)も、
 *   保存側に断られたら札から取り下げる(`noticeUnlessRefused`)。札は `main.ts` と同じ配線でつなぐ。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { createStatusNotices, type StatusNotices } from '../../src/adapter/ui/render/status-lifetime';
import { setNoticeWithdrawer } from '../../src/adapter/ui/render/notice-withdraw';
import { clearHeldNotices, heldNoticeCount, noticeUnlessRefused, settleRefusedNotices } from '../../src/adapter/ui/render/refusal-watch';
import { createImportUndo } from '../../src/adapter/ui/actions/import-undo';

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

function rig(): { d: Dispatcher; toast: StatusNotices; show: (m: string) => void; off: () => void } {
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
    // `main.ts` と同じ 1 か所で照らし合わせる
    settleRefusedNotices(st, (a) => d.dispatch(a));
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
    show: (m) => toast.show(m),
    off: () => {
      offState();
      setNoticeWithdrawer(null);
    },
  };
}
let offs: Array<() => void> = [];
afterEach(() => {
  for (const f of offs) f();
  offs = [];
  clearHeldNotices();
  vi.useRealTimers();
});
const track = <T extends { off: () => void }>(r: T): T => (offs.push(r.off), r);

describe('noticeUnlessRefused (#2319)', () => {
  it('🔴 状態の知らせ(OP_NOTICE)でも、札へ直に出した字(showStatus)でも、断られたら取り下げる', () => {
    const { d, toast } = track(rig());
    noticeUnlessRefused(d, ['a'], '1 件を元の場所に戻しました', () => d.dispatch({ type: 'OP_NOTICE', message: '1 件を元の場所に戻しました' }));
    expect(toast.noticeLine()).toBe('1 件を元の場所に戻しました');
    d.dispatch({ type: 'OP_FAILED', error: 'フォルダへの所属を変えられませんでした: x', lids: ['a'] });
    expect(toast.noticeLine()).toBe('');
    expect(d.getState().notice, '状態の知らせが残っている(同じ字が次に来ても出ない)').toBeNull();
    const r2 = track(rig());
    noticeUnlessRefused(r2.d, ['b'], '2 件を並べ替えました', () => r2.show('2 件を並べ替えました'));
    r2.d.dispatch({ type: 'OP_FAILED', error: '並べ替えを保存できませんでした: x', lids: ['b', 'a'] });
    expect(r2.toast.noticeLine()).toBe('');
  });
  it('⚠ 対照: 書けた時 / 別のノートの断り / 断られる前に替わった別の新しい知らせ は今までどおり', () => {
    const { d, toast } = track(rig());
    noticeUnlessRefused(d, ['a'], '「あ」を足しました', () => d.dispatch({ type: 'OP_NOTICE', message: '「あ」を足しました' }));
    d.dispatch({ type: 'OP_FAILED', error: '別のノートの断り', lids: ['b'] });
    expect(toast.noticeLine()).toBe('「あ」を足しました');
    d.dispatch({ type: 'OP_NOTICE', message: '参照をコピーしました' });
    d.dispatch({ type: 'OP_FAILED', error: '断り', lids: ['a'] });
    expect(toast.noticeLine(), '後から出た別の知らせまで消した').toBe('参照をコピーしました');
  });
  it('⚠ 見張りは札の寿命より後で外れる(後から来た同じノートの別の断りでは取り下げない)', () => {
    vi.useFakeTimers();
    const { d, toast } = track(rig());
    noticeUnlessRefused(d, ['a'], 'X のノートを作りました', () => d.dispatch({ type: 'OP_NOTICE', message: 'X のノートを作りました' }), 1000);
    vi.advanceTimersByTime(1001);
    d.dispatch({ type: 'OP_FAILED', error: '後の断り', lids: ['a'] });
    expect(toast.noticeLine()).toBe('X のノートを作りました');
  });
  it('⚠ 知らせごとに状態の購読を張らない(控えるだけ。照らし合わせは状態の購読 1 か所)', () => {
    const d = new Dispatcher();
    let subs = 0;
    const orig = d.onState.bind(d);
    d.onState = ((fn: Parameters<typeof d.onState>[0]) => {
      subs += 1;
      return orig(fn);
    }) as typeof d.onState;
    noticeUnlessRefused(d, ['a'], 'X', () => {});
    expect(subs).toBe(0);
    expect(heldNoticeCount()).toBe(1);
  });

  it('書いたノートが無い時(戻せる物が無い等)は、ただ言う', () => {
    const { d, toast } = track(rig());
    noticeUnlessRefused(d, [], '戻せるものがありません', () => d.dispatch({ type: 'OP_NOTICE', message: '戻せるものがありません' }));
    d.dispatch({ type: 'OP_FAILED', error: '断り', lids: ['a'] });
    expect(toast.noticeLine()).toBe('戻せるものがありません');
  });
});

describe('取り込みを取り消す(#2319)', () => {
  it('🔴 ゴミ箱へ入れた取り込みの分を、書けた時だけ「ゴミ箱へ入れました」と言う口へ渡す(断られたら取り下げられる)', () => {
    const said: Array<{ lids: readonly string[]; message: string }> = [];
    const plain: string[] = [];
    const u = createImportUndo({
      dispatch: () => {},
      notify: (m) => plain.push(m),
      notifyUnlessRefused: (lids, message) => said.push({ lids, message }),
      clear: () => {},
      phase: () => 'ready',
      fail: () => {},
    });
    u.remember(['a', 'b']);
    u.undo();
    expect(said).toHaveLength(1);
    expect(said[0]!.lids).toEqual(['a', 'b']);
    expect(said[0]!.message).toContain('取り込んだ分をゴミ箱へ入れました');
    expect(plain, '書けた時だけ残る口があるのに、ただの口で言った').toEqual([]);
  });
});
