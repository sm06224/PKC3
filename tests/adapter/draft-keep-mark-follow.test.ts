/** @vitest-environment happy-dom */
/**
 * 🔴 追記欄の「控えていません」の印が、ノートを移っても今のノートの字に合う(#2303、外部レビュー Q-042)。
 *
 * 本物の追記欄(`AppendBoxRenderer`)・書き手・印の部品をつなぎ、仮の時計と仮の控え置き場で動かす。
 * 守るもの:
 * - (1) 控えられていない字があるノートから別のノートへ移ると、空の欄に印が残らない
 * - (2) 移った先で打った後、元のノートへ戻ると、欄に戻った字は控えられていないので印が出る(直す前は出なかった)
 * - 対照: 答えていない控えの無いノートどうしでは、どこでも印は出ない / 空の欄へ移っても控えを消さない
 * - 古い控えを答えなしに上書きしない(印は出すが、控えは書かない)
 * - #2304(Q-043): 打った後で前の控えに「消す」と答えると、もう 1 字打たなくても欄の字が控えられ、印が消える(対照: 空の欄では作らない)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { AppendBoxRenderer } from '../../src/adapter/ui/render/append-box';
import { APPEND_SWAPPED_EVENT, connectDraftWriter } from '../../src/adapter/platform/draft-writer';
import { MemoryDraftStore } from '../../src/adapter/platform/draft-store';
import { DRAFT_KEEP_MARK_FIELD, setDraftKeepMark } from '../../src/adapter/ui/render/draft-keep-mark';
import { createDraftOffer, rekeepAppendBox, type DraftOffer } from '../../src/adapter/ui/render/draft-offer';
import { draftKey, type DraftClock, type DraftRecord } from '../../src/features/draft/draft-recovery';

const CID = 'c1';
function meta(lid: string, title: string) {
  return {
    lid,
    title,
    archetype: 'text' as const,
    createdAt: null,
    updatedAt: null,
    entryOrder: 1,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

function fakeClock() {
  let now = 1_000_000;
  const timers: { id: number; at: number; fn: () => void }[] = [];
  let seq = 0;
  const clock: DraftClock = {
    now: () => now,
    set: (fn, ms) => {
      const id = ++seq;
      timers.push({ id, at: now + ms, fn });
      return id;
    },
    clear: (h) => {
      const i = timers.findIndex((t) => t.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  return {
    clock,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        now = next.at;
        next.fn();
      }
      now = end;
    },
  };
}


const OLD: DraftRecord = { cid: CID, lid: 'n1', body: '古い追記', title: '', base: '', at: 10, tab: 'OLD', append: true };

function setup(pending: ReadonlySet<string>) {
  const root = document.createElement('div');
  document.body.append(root);
  const d = new Dispatcher();
  const box = new AppendBoxRenderer(buildShell(root).append);
  d.onState((s) => box.render(s));
  const store = new MemoryDraftStore();
  const f = fakeClock();
  const input = (): HTMLTextAreaElement => root.querySelector<HTMLTextAreaElement>('[data-pkc-field="append-input"]')!;
  const w = track(connectDraftWriter({
    dispatcher: d,
    store,
    cid: CID,
    tab: 'A',
    clock: f.clock,
    readTitle: () => null,
    isPending: (lid, append) => append === true && pending.has(lid),
    readAppendText: () => root.querySelector<HTMLTextAreaElement>('[data-pkc-field="append-input"]')?.value ?? null,
    isAppendInput: (el) => el.getAttribute('data-pkc-field') === 'append-input',
    notifyNotKept: () => {},
    onKeepState: (slot, reason) => setDraftKeepMark(document, slot, reason),
  }));
  d.dispatch({ type: 'SYS_BOOTED', cid: CID, metas: [meta('n1', '甲'), meta('n2', '乙')], relations: [] });
  const open = (lid: string): void => {
    d.dispatch({ type: 'SELECT_ENTRY', lid });
    d.dispatch({ type: 'BODY_LOADED', lid, body: '本文\n' });
  };
  const type = async (text: string): Promise<void> => {
    input().value = text;
    input().dispatchEvent(new Event('input', { bubbles: true }));
    f.advance(1000);
    await w.settled();
  };
  const wait = async (): Promise<void> => {
    f.advance(5000);
    await w.settled();
  };
  const mark = (): Element | null => document.querySelector(`[data-pkc-field="${DRAFT_KEEP_MARK_FIELD}"]`);
  return { d, store, input, open, type, wait, mark, w };
}

/**
 * ⚠ 書き手は `document` の `input` と入れ替わりの合図を聞く ── 前の test の書き手を外さないと、この test の欄の合図で
 *   前の書き手が自分の控え置き場へ書き、その結果で(同じ `document` の)印を消す。test ごとに外す。
 */
const writers: { dispose(): void }[] = [];
const track = <T extends { dispose(): void }>(w: T): T => {
  writers.push(w);
  return w;
};

beforeEach(() => {
  document.body.textContent = '';
});
afterEach(() => {
  for (const w of writers.splice(0)) w.dispose();
});

describe('#2303 追記欄の印は、ノートを移っても今のノートの字に合う(Q-042)', () => {
  it('🔴 (1) 移った先の空の欄に印を残さない / (2) 戻って欄に字が戻ると印が出る ── 控えは上書きしない', async () => {
    const { store, input, open, type, wait, mark } = setup(new Set(['n1']));
    store.map.set(draftKey(CID, 'n1', true), OLD);
    open('n1');
    await type('甲の新しい字');
    expect(mark(), '答えていない控えのあるノートで印が出ない').not.toBeNull();
    open('n2');
    await wait();
    expect(input().value).toBe('');
    expect(mark(), '(1) 移った先の空の欄に前のノートの印が残る').toBeNull();
    await type('乙の字');
    expect(mark()).toBeNull();
    open('n1');
    await wait();
    expect(input().value, '元のノートの字が欄に戻らない(前提)').toBe('甲の新しい字');
    expect(mark(), '(2) 戻ったのに、控えられていない字に印が出ない').not.toBeNull();
    expect(store.map.get(draftKey(CID, 'n1', true))?.body, '答えていない控えを上書きした').toBe('古い追記');
    expect(store.map.get(draftKey(CID, 'n2', true))?.body, '移った先の字が控えられない').toBe('乙の字');
  });

  it('🔴 対照: 答えていない控えの無いノートどうしでは、移っても戻っても印は出ず、どちらの字も控えられる', async () => {
    const { store, open, type, wait, mark } = setup(new Set());
    open('n1');
    await type('甲の字');
    open('n2');
    await wait();
    await type('乙の字');
    open('n1');
    await wait();
    expect(mark()).toBeNull();
    expect(store.map.get(draftKey(CID, 'n1', true))?.body).toBe('甲の字');
    expect(store.map.get(draftKey(CID, 'n2', true))?.body).toBe('乙の字');
  });

  it('🔴 空の欄へ移っても、移った先の控えを消さない(打って消したのではない)', async () => {
    const { store, open, type, wait } = setup(new Set());
    store.map.set(draftKey(CID, 'n2', true), { ...OLD, lid: 'n2', tab: 'A', body: '乙の前の字' });
    open('n1');
    await type('甲の字');
    open('n2');
    await wait();
    expect(store.map.get(draftKey(CID, 'n2', true))?.body, '空の欄へ移っただけで控えが消えた').toBe('乙の前の字');
  });

  it('移った直後(1 秒待つ前)でも、前のノートの打ちかけは前のノートの字として控える', async () => {
    const { store, input, open, wait } = setup(new Set());
    open('n1');
    input().value = '甲の打ちかけ';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    open('n2'); // 時計を進める前に移る
    await wait();
    expect(store.map.get(draftKey(CID, 'n1', true))?.body).toBe('甲の打ちかけ');
    expect(store.map.has(draftKey(CID, 'n2', true)), '前のノートの字を移った先の控えにした').toBe(false);
  });

  it('入れ替わりの合図は、追記欄がノートを移ったときに撃たれる(名前は書き手と同じ)', () => {
    const { open } = setup(new Set());
    const got: unknown[] = [];
    document.addEventListener(APPEND_SWAPPED_EVENT, (e) => got.push((e as CustomEvent<{ lid: string }>).detail.lid));
    open('n1');
    open('n2');
    expect(got).toEqual(['n1', 'n2']);
  });
});

describe('#2304 追記の控えに「消す」で答えたら、欄の字を控え直す(Q-043)', () => {
  async function withOffer(boxText: string) {
    const root = document.createElement('div');
    document.body.append(root);
    const d = new Dispatcher();
    const box = new AppendBoxRenderer(buildShell(root).append);
    d.onState((s) => box.render(s));
    const store = new MemoryDraftStore();
    store.map.set(draftKey(CID, 'n1', true), OLD);
    const f = fakeClock();
    const region = document.createElement('section');
    region.hidden = true;
    document.body.append(region);
    const holder: { offer: DraftOffer | null } = { offer: null };
    const w = track(connectDraftWriter({
      dispatcher: d,
      store,
      cid: CID,
      tab: 'A',
      clock: f.clock,
      readTitle: () => null,
      isPending: (lid, append) => holder.offer?.has(lid, append === true) === true,
      readAppendText: () => root.querySelector<HTMLTextAreaElement>('[data-pkc-field="append-input"]')?.value ?? null,
      isAppendInput: (el) => el.getAttribute('data-pkc-field') === 'append-input',
      notifyNotKept: () => {},
      onKeepState: (slot, reason) => setDraftKeepMark(document, slot, reason),
    }));
    d.dispatch({ type: 'SYS_BOOTED', cid: CID, metas: [meta('n1', '甲'), meta('n2', '乙')], relations: [] });
    const offer = createDraftOffer({
      region,
      dispatcher: d,
      store,
      cid: CID,
      tab: 'A',
      now: () => 9_999_999,
      liveTabs: async () => new Set<string>(),
      readBody: async () => '本文\n',
      enterEdit: () => {},
      setTitle: () => {},
      enterPart: () => {},
      setPartText: async () => true,
      copyText: async () => true,
      rekeepAppend: (lid) => void rekeepAppendBox(document, d.getState().selectedLid, lid),
      say: () => {},
    });
    holder.offer = offer;
    await offer.present();
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
    d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '本文\n' });
    const input = root.querySelector<HTMLTextAreaElement>('[data-pkc-field="append-input"]')!;
    if (boxText !== '') {
      input.value = boxText;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      f.advance(1000);
      await w.settled();
    }
    const mark = (): Element | null => document.querySelector(`[data-pkc-field="${DRAFT_KEEP_MARK_FIELD}"]`);
    const wait = async (): Promise<void> => {
      f.advance(10_000);
      await w.settled();
    };
    // 前提: 古い控えは答えていない控えとして 1 行に出ている / 欄の字は打った字
    expect(offer.has('n1', true), `前提: 答えていない追記の控えになっていない(1 行: ${String(offer.text())})`).toBe(true);
    expect(input.value).toBe(boxText);
    return { store, offer, mark, wait };
  }

  it('🔴 打った後で「消す」と答えると、もう 1 字打たなくても欄の字が控えられ、印が消える', async () => {
    const { store, offer, mark, wait } = await withOffer('甲の新しい字');
    expect(mark(), '前提: 答えていない控えがあると印が出る').not.toBeNull();
    expect(store.map.get(draftKey(CID, 'n1', true))?.body).toBe('古い追記');
    offer.discard();
    await wait();
    expect(store.map.get(draftKey(CID, 'n1', true))?.body, '「消す」と答えたのに欄の字が控えられない').toBe('甲の新しい字');
    expect(mark(), '控えられたのに印が残る').toBeNull();
  });

  it('🔴 対照: 追記欄が空なら、「消す」で新しい控えを作らない', async () => {
    const { store, offer, mark, wait } = await withOffer('');
    offer.discard();
    await wait();
    expect(store.map.has(draftKey(CID, 'n1', true)), '空の欄で控えを作った / 古い控えが残った').toBe(false);
    expect(mark()).toBeNull();
  });

  it('別のノートを開いているときは撃たない(欄の字はそのノートの物)', () => {
    const ta = document.createElement('textarea');
    ta.setAttribute('data-pkc-field', 'append-input');
    ta.value = '乙の字';
    document.body.append(ta);
    let fired = 0;
    ta.addEventListener('input', () => fired++);
    expect(rekeepAppendBox(document, 'n2', 'n1')).toBe(false);
    expect(rekeepAppendBox(document, 'n1', 'n1')).toBe(true);
    expect(fired).toBe(1);
  });
});
