/** @vitest-environment happy-dom */
/**
 * 🔴 「控えていません」の印と、2 MB 超 / 書けなかった時の知らせ(#2301、外部レビュー Q-040 の残り + Q-041)。
 *
 * 守るもの:
 * - 出す条件は 1 つ ──「打った字があり、控えが書けていない」。理由(答えていない控え / 2 MB 超 / 書けなかった)は字を選ぶだけ
 * - 控えられるようになったら印は消える(2 MB 未満へ戻す / 書けるようになる)
 * - 小さいノートで打っても印は出ない・知らせない(対照)
 * - 編集が終わったら印は消え、遅れて着いた失敗で、終わった編集に印を出さない
 * - 知らせは理由ごとに 1 度(Q-041 の 2 つは注意の口で出す)。控えの決まりと 2 MB の上限は変えない(書かない物は書かない)
 * - 印は「保存」のボタンの並びの端に置き、同じ値なら動かさない
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import {
  connectDraftWriter,
  DRAFT_NOT_KEPT_NOTICE,
  DRAFT_TOO_BIG_NOTICE,
  DRAFT_WRITE_FAILED_NOTICE,
  type KeepSlot,
  type NotKeptReason,
} from '../../src/adapter/platform/draft-writer';
import { MemoryDraftStore } from '../../src/adapter/platform/draft-store';
import {
  DRAFT_KEEP_MARK_FIELD,
  DRAFT_KEEP_MARK_NEXT,
  DRAFT_KEEP_MARK_TEXT,
  draftKeepMarkTitle,
  setDraftKeepMark,
} from '../../src/adapter/ui/render/draft-keep-mark';
import { DRAFT_BYTES_MAX, type DraftClock, type DraftRecord } from '../../src/features/draft/draft-recovery';

const CID = 'c1';
const DISK = '# 買い物\n牛乳\n';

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

function boot(): Dispatcher {
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: CID, metas: [meta('n1', '買い物'), meta('n2', '予定')], relations: [] });
  d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
  d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: DISK });
  return d;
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


/** 書けるかを切り替えられる置き場(書けない間は put が失敗する)。 */
class FlakyStore extends MemoryDraftStore {
  broken = false;
  override async put(rec: DraftRecord): Promise<void> {
    if (this.broken) throw new DOMException('full', 'QuotaExceededError');
    return super.put(rec);
  }
}

function setup(opts: { pending?: boolean } = {}) {
  const d = boot();
  const store = new FlakyStore();
  const f = fakeClock();
  const said: string[] = [];
  const states: [KeepSlot, NotKeptReason | null][] = [];
  const w = connectDraftWriter({
    dispatcher: d,
    store,
    cid: CID,
    tab: 'A',
    clock: f.clock,
    readTitle: () => null,
    ...(opts.pending === true ? { isPending: () => true } : {}),
    notifyNotKept: (t) => void said.push(t),
    onKeepState: (slot, reason) => void states.push([slot, reason]),
  });
  /** 最後に映した印(無ければ null)。 */
  const last = (slot: KeepSlot = 'edit'): NotKeptReason | null | undefined =>
    [...states].reverse().find(([s]) => s === slot)?.[1];
  return { d, store, f, w, said, states, last };
}

async function settle(f: ReturnType<typeof fakeClock>, w: { settled(): Promise<void> }, ms = 1000) {
  f.advance(ms);
  await w.settled();
}

const BIG = 'あ'.repeat(Math.ceil(DRAFT_BYTES_MAX / 3) + 10);

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('#2301 控えていない間の印(書き手の側)', () => {
  it('🔴 対照: 小さいノートで打つと、控えが書け、印は出ず、知らせもない', async () => {
    const { d, store, f, w, said, states } = setup();
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + 'パン\n' });
    await settle(f, w);
    expect((await store.list(CID)).length).toBe(1);
    expect(states.filter(([, r]) => r !== null), '小さいノートで印が出た').toEqual([]);
    expect(said).toEqual([]);
  });

  it('🔴 答えていない控えがあるノートで打つと印(pending)、打って消すと印が消える', async () => {
    const { d, f, w, said, last } = setup({ pending: true });
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + 'パン\n' });
    await settle(f, w);
    expect(last()).toBe('pending');
    expect(said).toEqual([DRAFT_NOT_KEPT_NOTICE]);
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK });
    await settle(f, w);
    expect(last(), '打った字が無くなっても印が残る').toBeNull();
  });

  it('🔴 Q-041: 2 MB を超えると印(too-big)と 1 度の知らせ ── 控えは書かない(上限は変えない)。2 MB 未満へ戻すと控え、印が消える', async () => {
    const { d, store, f, w, said, last } = setup();
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: BIG });
    await settle(f, w);
    expect(last()).toBe('too-big');
    expect((await store.list(CID)).length, '2 MB を超えた控えを書いた').toBe(0);
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: BIG + 'い' });
    await settle(f, w);
    expect(said, '打つたびに知らせた').toEqual([DRAFT_TOO_BIG_NOTICE]);
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + '小さく戻した\n' });
    await settle(f, w);
    expect((await store.list(CID)).map((r) => r.body)).toEqual([DISK + '小さく戻した\n']);
    expect(last(), '控えられるようになったのに印が残る').toBeNull();
  });

  it('🔴 Q-041: 控えの保存先に書けないと印(failed)と 1 度の知らせ ── 編集は続き、書けるようになったら印が消える', async () => {
    const { d, store, f, w, said, last } = setup();
    store.broken = true;
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + 'a' });
    await settle(f, w);
    expect(last()).toBe('failed');
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + 'ab' });
    await settle(f, w);
    expect(last(), '書けない間に印が消えた(点滅)').toBe('failed');
    expect(said).toEqual([DRAFT_WRITE_FAILED_NOTICE]);
    expect(d.getState().phase, '書けないと編集が止まった').toBe('editing');
    store.broken = false;
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + 'abc' });
    await settle(f, w);
    expect(last(), '書けるようになったのに印が残る').toBeNull();
    expect((await store.list(CID)).map((r) => r.body)).toEqual([DISK + 'abc']);
  });

  it('🔴 理由ごとに 1 度 ── 2 MB 超で知らせた後に書けなくなったら、それも知らせる', async () => {
    const { d, store, f, w, said } = setup();
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: BIG });
    await settle(f, w);
    store.broken = true;
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + 'x' });
    await settle(f, w);
    expect(said).toEqual([DRAFT_TOO_BIG_NOTICE, DRAFT_WRITE_FAILED_NOTICE]);
  });

  it('🔴 編集をやめたら印は消え、遅れて着いた失敗で、終わった編集に印を出さない', async () => {
    const { d, store, f, w, last } = setup();
    store.broken = true;
    d.dispatch({ type: 'START_EDIT' });
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body: DISK + 'a' });
    f.advance(1000); // 書込は列に載ったまま(まだ失敗が着いていない)
    d.dispatch({ type: 'CANCEL_EDIT' });
    await w.settled();
    expect(last(), '終わった編集に印が出た').toBeNull();
  });

  it('🔴 追記欄で書けないと、追記欄の印(append)── 全文の編集の印とは別', async () => {
    const d = boot();
    const store = new FlakyStore();
    store.broken = true;
    const f = fakeClock();
    const states: [KeepSlot, NotKeptReason | null][] = [];
    const ta = document.createElement('textarea');
    ta.setAttribute('data-pkc-field', 'append-input');
    document.body.append(ta);
    const w = connectDraftWriter({
      dispatcher: d,
      store,
      cid: CID,
      tab: 'A',
      clock: f.clock,
      readTitle: () => null,
      readAppendText: () => ta.value,
      isAppendInput: (el) => el === ta,
      notifyNotKept: () => {},
      onKeepState: (slot, reason) => void states.push([slot, reason]),
    });
    ta.value = '追記の字';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(f, w);
    expect(states.filter(([s]) => s === 'append').at(-1)?.[1]).toBe('failed');
    expect(states.some(([s, r]) => s === 'edit' && r !== null), '全文の編集の印も出た').toBe(false);
  });
});

describe('#2301 印の置き場(画面の側)', () => {
  function editBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.setAttribute('data-pkc-bar', 'edit');
    const save = document.createElement('button');
    save.setAttribute('data-pkc-action', 'commit-edit');
    bar.append(save);
    document.body.append(bar);
    return bar;
  }
  const marks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`[data-pkc-field="${DRAFT_KEEP_MARK_FIELD}"]`)];

  it('🔴 編集の操作のバーの末尾(保存のボタンの後)に 1 つだけ出し、理由の説明を名前に持つ。消すと無くなる', () => {
    const bar = editBar();
    setDraftKeepMark(document, 'edit', 'too-big');
    setDraftKeepMark(document, 'edit', 'too-big');
    expect(marks().length).toBe(1);
    const m = marks()[0]!;
    expect(m.parentElement).toBe(bar);
    expect(bar.firstElementChild?.getAttribute('data-pkc-action'), '保存のボタンを押しのけた').toBe('commit-edit');
    expect(m.textContent).toBe(DRAFT_KEEP_MARK_TEXT);
    // 🔴 #2307: 押すと説明を出すボタン(指の端末では title が読めない)
    expect(m.tagName).toBe('BUTTON');
    expect(m.getAttribute('data-pkc-action')).toBe('explain-draft-not-kept');
    expect(m.getAttribute('aria-label')).toBe(draftKeepMarkTitle('too-big'));
    expect(m.title).toContain('2 MB');
    setDraftKeepMark(document, 'edit', 'failed');
    expect(marks()[0]).toBe(m); // 同じ印を書き換える(並びを動かさない)
    expect(m.title).toContain('書けなかった');
    setDraftKeepMark(document, 'edit', null);
    expect(marks()).toEqual([]);
  });

  it('🔴 章の欄 / コード枠の欄はボタンの並び、追記欄は追記の操作の並びの先頭(送信のボタンを動かさない)', () => {
    const row = document.createElement('div');
    row.setAttribute('data-pkc-region', 'section-draft-buttons');
    document.body.append(row);
    setDraftKeepMark(document, 'edit', 'pending');
    expect(marks()[0]?.parentElement).toBe(row);
    const actions = document.createElement('span');
    actions.setAttribute('data-pkc-field', 'append-actions');
    const send = document.createElement('button');
    actions.append(send);
    document.body.append(actions);
    setDraftKeepMark(document, 'append', 'failed');
    const a = marks().find((m) => m.getAttribute('data-pkc-slot') === 'append');
    expect(a?.parentElement).toBe(actions);
    expect(actions.lastElementChild, '送信のボタンが右端でなくなった').toBe(send);
  });

  it('置く器が無ければ出さない(押し所の無い所に浮かせない)', () => {
    setDraftKeepMark(document, 'edit', 'failed');
    expect(marks()).toEqual([]);
  });

  it('🔴 #2307(Q-044): 答えていない控えが理由の編集の印だけ、次の一手(編集をやめると答えられる)を言う', () => {
    expect(draftKeepMarkTitle('pending', 'edit')).toContain(DRAFT_KEEP_MARK_NEXT);
    expect(draftKeepMarkTitle('pending'), '既定は編集の印').toContain(DRAFT_KEEP_MARK_NEXT);
    // 追記欄では「戻す」「消す」の 1 行が見えている / 2 MB 超・書けなかったは、その 2 つでは片づかない
    expect(draftKeepMarkTitle('pending', 'append')).not.toContain(DRAFT_KEEP_MARK_NEXT);
    expect(draftKeepMarkTitle('too-big', 'edit')).not.toContain(DRAFT_KEEP_MARK_NEXT);
    expect(draftKeepMarkTitle('failed', 'edit')).not.toContain(DRAFT_KEEP_MARK_NEXT);
    // 印に載る字も同じ(置き場ごと)
    const bar = editBar();
    setDraftKeepMark(document, 'edit', 'pending');
    expect(bar.querySelector(`[data-pkc-field="${DRAFT_KEEP_MARK_FIELD}"]`)?.getAttribute('title')).toContain(DRAFT_KEEP_MARK_NEXT);
    const actions = document.createElement('span');
    actions.setAttribute('data-pkc-field', 'append-actions');
    document.body.append(actions);
    setDraftKeepMark(document, 'append', 'pending');
    expect(actions.querySelector(`[data-pkc-field="${DRAFT_KEEP_MARK_FIELD}"]`)?.getAttribute('title')).not.toContain(
      DRAFT_KEEP_MARK_NEXT,
    );
  });

  it('説明の字: 答えていない控えだけが「戻す」「消す」を言う(2 MB 超・書けなかったは、その字では片づかない)', () => {
    expect(draftKeepMarkTitle('pending')).toContain('「戻す」か「消す」');
    expect(draftKeepMarkTitle('too-big')).not.toContain('「戻す」');
    expect(draftKeepMarkTitle('failed')).not.toContain('「戻す」');
    expect(DRAFT_TOO_BIG_NOTICE).not.toContain('「戻す」');
    expect(DRAFT_WRITE_FAILED_NOTICE).not.toContain('「戻す」');
  });
});

describe('#2307 印を押すと説明を出す(Q-044)', () => {
  it('🔴 押すと、理由と次の一手が画面の知らせに出る(積まない)── 指の端末では title が読めない', () => {
    const root = document.createElement('div');
    const bar = document.createElement('div');
    bar.setAttribute('data-pkc-bar', 'edit');
    root.append(bar);
    document.body.append(root);
    const showStatus = vi.fn();
    bindActions(root, new Dispatcher(), { showStatus });
    setDraftKeepMark(document, 'edit', 'pending');
    const mark = bar.querySelector<HTMLElement>(`[data-pkc-field="${DRAFT_KEEP_MARK_FIELD}"]`)!;
    // アイコンを押しても(子の要素)同じ
    (mark.firstElementChild as HTMLElement).click();
    expect(showStatus).toHaveBeenCalledWith(draftKeepMarkTitle('pending', 'edit'), { post: false });
    expect(String(showStatus.mock.calls[0]?.[0])).toContain(DRAFT_KEEP_MARK_NEXT);
  });
});
