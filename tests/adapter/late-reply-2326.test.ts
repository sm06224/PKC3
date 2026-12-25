/** @vitest-environment happy-dom */
/**
 * 🔴 #2326(外部レビュー Q-046)── 2 枚目のタブの書き込みで、メインのタブの返事が上限(10 秒)までに来ないと「断られた」と同じ扱いになり、
 * 画面は元の場所へ戻るのに、頼んだ移動は後から実際に通っていた(画面は元の場所、保存は移した先、と食い違う)。
 * 🔑 時間切れは「断り」と別の種類の失敗(`ReplyTimeoutError`)にし、遅れて来た返事を捨てずに渡す。呼び側は画面を戻さず
 *   「まだ確かめられていません」と言い、返事で決める(書けたらそのまま・断られたらその時に戻す)。
 * ⚠ 本物の ProxyStoreClient を fake の放送路で繋ぎ、メインのタブは手で演じる(返事を出す時を test が決める)。
 */
import { describe, expect, it, vi } from 'vitest';
import { clearDualMoveOffer, currentDualMoveOffer, DUAL_MOVE_OFFER_MS, offerDualMoveUndo } from '../../src/adapter/ui/render/dual-move-undo';
import { clearHeldNotices, heldNoticeCount, settleRefusedNotices } from '../../src/adapter/ui/render/refusal-watch';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import {
  ProxyStoreClient,
  ReplyTimeoutError,
  type Broadcaster,
  type LateReply,
  type ProxyWire,
} from '../../src/adapter/platform/storage/store-proxy';
import type { InitResult } from '../../src/adapter/platform/storage/protocol';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { notYetSavedText } from '../../src/features/message/caution-events';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

function makeHub() {
  const members = new Set<FakeChannel>();
  class FakeChannel implements Broadcaster {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    closed = false;
    constructor() {
      members.add(this);
    }
    postMessage(data: unknown): void {
      if (this.closed) return;
      for (const m of members) {
        if (m === this || m.closed) continue;
        queueMicrotask(() => {
          if (!m.closed) m.onmessage?.({ data } as MessageEvent);
        });
      }
    }
    close(): void {
      this.closed = true;
      members.delete(this);
    }
  }
  return { make: (): Broadcaster => new FakeChannel() };
}
const INIT: InitResult = {
  vfs: 'opfs-sahpool',
  libVersion: 'test',
  crossOriginIsolated: true,
  journalMode: 'wal',
  reservedLockPatched: true,
  reservedLockUpstreamFixed: false,
};
const drain = async (n = 12): Promise<void> => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));
function manualHolder(hub: ReturnType<typeof makeHub>) {
  const ch = hub.make();
  const seen: ProxyWire[] = [];
  ch.onmessage = (ev) => {
    const m = ev.data as ProxyWire;
    seen.push(m);
    if (m.kind === 'hello') ch.postMessage({ kind: 'holder-here', holder: 'h', init: INIT, to: m.from } satisfies ProxyWire);
  };
  return { seen, send: (m: ProxyWire) => ch.postMessage(m) };
}

describe('2 枚目のタブ: 書き込みの時間切れは「断り」と別の失敗(#2326)', () => {
  it('🔴 上限を過ぎた書き込みは ReplyTimeoutError で返り、遅れて来た返事が late で届く', async () => {
    const hub = makeHub();
    const h = manualHolder(hub);
    const f = (await ProxyStoreClient.connect({ makeChannel: hub.make, tabId: 'f1', requestTimeoutMs: 10 }))!;
    const err = await f
      .request({ op: 'setEntryParent', cid: 'c1', lid: 'a', parentLid: 'f', relationId: 'r1' })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err, '時間切れが「断り」と同じ失敗のまま').toBeInstanceOf(ReplyTimeoutError);
    const req = h.seen.find((m) => m.kind === 'req') as { id: number };
    let got: LateReply | null = null;
    void (err as ReplyTimeoutError).late.then((r) => {
      got = r;
    });
    h.send({ kind: 'res', to: 'f1', id: req.id, ok: true, result: null });
    await drain();
    expect(got, '遅れて来た返事を捨てた').toEqual({ ok: true, result: null });
  });
  it('🔴 遅れて来た断りも late で届く', async () => {
    const hub = makeHub();
    const h = manualHolder(hub);
    const f = (await ProxyStoreClient.connect({ makeChannel: hub.make, tabId: 'f1', requestTimeoutMs: 10 }))!;
    const err = (await f
      .request({ op: 'setEntryParent', cid: 'c1', lid: 'a', parentLid: 'f', relationId: 'r1' })
      .catch((e: unknown) => e)) as ReplyTimeoutError;
    const req = h.seen.find((m) => m.kind === 'req') as { id: number };
    h.send({ kind: 'res', to: 'f1', id: req.id, ok: false, error: '輪' });
    expect(await err.late).toEqual({ ok: false, error: '輪' });
  });
  it('⚠ 対照: 読みだけの要求の時間切れは今までどおりのただの失敗(後から何も起きない)', async () => {
    const hub = makeHub();
    manualHolder(hub);
    const f = (await ProxyStoreClient.connect({ makeChannel: hub.make, tabId: 'f1', requestTimeoutMs: 10 }))!;
    const err = await f.request({ op: 'getBody', cid: 'c1', lid: 'a' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ReplyTimeoutError);
  });
  it('⚠ 対照: 時間内の返事は今までどおり', async () => {
    const hub = makeHub();
    const h = manualHolder(hub);
    const f = (await ProxyStoreClient.connect({ makeChannel: hub.make, tabId: 'f1', requestTimeoutMs: 1000 }))!;
    const p = f.request({ op: 'setEntryParent', cid: 'c1', lid: 'a', parentLid: 'f', relationId: 'r1' });
    await drain();
    const req = h.seen.find((m) => m.kind === 'req') as { id: number };
    h.send({ kind: 'res', to: 'f1', id: req.id, ok: true, result: null });
    await expect(p).resolves.toBeNull();
  });
});

const meta = (lid: string, order: number, title: string, archetype = 'text'): EntryMeta => ({
  lid,
  title,
  archetype,
  createdAt: null,
  updatedAt: null,
  entryOrder: order,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});

describe('移動の返事が遅れた時の画面(store-effects、#2326)', () => {
  const rig = () => {
    let settle: (r: LateReply) => void = () => {};
    const late = new Promise<LateReply>((r) => {
      settle = r;
    });
    const reordered: string[] = [];
    const d = new Dispatcher();
    connectStoreEffects(d, {
      ...stubRevisionOps(),
      getBody: async () => null,
      deleteEntry: async () => {},
      setEntryParent: async () => {
        throw new ReplyTimeoutError('メインのタブから応答がありません', late, null);
      },
      renameEntry: async () => stubStamps(),
      replaceAssetRefs: () => Promise.reject(new Error('この test では使わない')),
      reorderEntry: async (lid) => {
        reordered.push(lid);
        return stubStamps();
      },
      persistEntry: async () => stubStamps(),
    });
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', 1, 'あ'), meta('f', 2, 'はこ', 'folder'), meta('b', 3, 'い')], relations: [] });
    d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f', relationId: 'ra', toEnd: true });
    const parents = (): string[] =>
      d.getState().relations.filter((r) => r.kind === 'structural' && r.toLid === 'a').map((r) => r.fromLid);
    return { d, settle, reordered, parents };
  };
  it('🔴 返事が来ないうちは画面を戻さず「まだ確かめられていません」と言う / 書けたらそのまま、並びも書く', async () => {
    const t = rig();
    await tick(20);
    expect(t.parents(), '返事が来ないうちに画面を元の場所へ戻した').toEqual(['f']);
    expect(t.d.getState().error).toBe(notYetSavedText('「あ」の移動', false));
    expect(t.d.getState().error ?? '').not.toContain('移せませんでした');
    expect(t.reordered).toEqual([]);
    t.settle({ ok: true, result: null });
    await tick(20);
    expect(t.parents()).toEqual(['f']);
    expect(t.d.getState().notice).toBe('「あ」の移動を保存しました(メインのタブから遅れて返事が来ました)');
    expect(t.reordered, '書けた後に並びを書いていない').toEqual(['a']);
  });
  it('🔴 遅れて断られたら、その時に画面を戻し、名前つきで断りを言う', async () => {
    const t = rig();
    await tick(20);
    t.settle({ ok: false, error: '輪' });
    await tick(20);
    expect(t.parents(), '断られたのに画面が移した先のまま').toEqual([]);
    expect(t.d.getState().error).toBe('「あ」をフォルダへ移せませんでした(画面は元の場所に戻しました): 輪');
    expect(t.d.getState().errorAbout?.lids).toEqual(['a']);
    expect(t.reordered).toEqual([]);
  });
});

describe('notYetSavedText(純関数)', () => {
  it('保存領域を縮めている最中なら「終わると保存されます」と言い切る', () => {
    expect(notYetSavedText('「あ」の移動', true)).toBe(
      '「あ」の移動は、まだ保存を確かめられていません(本体のタブで保存領域を縮めています。終わると保存されます)',
    );
    expect(notYetSavedText('「あ」の移動', false)).not.toContain('できませんでした');
  });
});

describe('「元に戻す」が 7 秒で消えた後に届いた断り(#2326、Q-024 の残り)', () => {
  it('🔴 7 秒で「元に戻す」を降ろした後も、断りが届けば「移しました」を取り下げる / 対照: 別のノートの断りでは取り下げない', () => {
    vi.useFakeTimers();
    try {
      clearHeldNotices();
      const d = new Dispatcher();
      d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('f', 1, 'はこ', 'folder'), meta('a', 2, 'あ'), meta('b', 3, 'い')], relations: [] });
      d.dispatch({ type: 'SET_ENTRY_PARENT', lid: 'a', parentLid: 'f', relationId: 'ra' });
      offerDualMoveUndo(d, [{ lid: 'a', from: null, to: 'f' }], '1 件を「はこ」へ移しました');
      vi.advanceTimersByTime(DUAL_MOVE_OFFER_MS + 1);
      expect(currentDualMoveOffer(), '前提: 7 秒で「元に戻す」が降りていない').toBeNull();
      expect(heldNoticeCount(), '「元に戻す」が降りた後、断りの見張りをやめた').toBe(1);
      const expired: string[] = [];
      d.dispatch({ type: 'OP_NOTICE', message: '1 件を「はこ」へ移しました' }); // 札にまだ出ている(30 秒)
      d.dispatch({ type: 'OP_FAILED', error: '別の断り', lids: ['b'] });
      settleRefusedNotices(d.getState(), (a) => expired.push(a.message));
      expect(expired, '別のノートの断りで取り下げた').toEqual([]);
      d.dispatch({ type: 'ROLLBACK_ENTRY_PARENT', lid: 'a', previous: [] });
      d.dispatch({ type: 'OP_FAILED', error: '「あ」をフォルダへ移せませんでした(画面は元の場所に戻しました): 輪', lids: ['a'] });
      settleRefusedNotices(d.getState(), (a) => expired.push(a.message));
      expect(expired, '遅れて届いた断りで「移しました」を取り下げていない').toEqual(['1 件を「はこ」へ移しました']);
      clearDualMoveOffer();
    } finally {
      clearHeldNotices();
      vi.useRealTimers();
    }
  });
});
