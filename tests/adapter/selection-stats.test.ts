/** @vitest-environment happy-dom */
/**
 * 🔴 **編集中、選んだ範囲の文字数と行数が帯の右端の枠に出る**(#1215)。
 *
 * ## 守る主張
 *
 * 1. 選ぶと「選択: N 文字(M 行)」/ 外すと空(枠は残る)
 * 2. 効く欄は `formatTarget` が引く 3 つ(`editor-body` / `row-source` / 全文編集の欄)。
 *    **追記欄・章の欄は対象外**(そこで選んでも枠は動かない)
 * 3. 🔑 字が同じなら書かない(setter を数える)/ caret だけのとき本文(`value`)を読むのは 1 回の読みにつき 1 度まで(表の行かを引く #1451)
 * 4. 🔑 選びが止まってから 1 度だけ読む(trailing debounce。連打の最中は何も読まない ──
 *    数 MB の欄で読むたびに layout が確定して long task が積み増しになった実測の裏)
 * 5. IME の変換中は書かない / 確定したら合わせる
 * 6. 編集を終えると購読が外れる(待っている 1 回の読みも捨てる)
 *
 * ⚠ 帯の**幅・折り返し**は happy-dom が測れないので、実ブラウザの smoke
 *   (`format-bar.smoke.spec.ts` / `live-editor.smoke.spec.ts`)が見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubStamps } from '../helpers/store-stamps';
import { stubRevisionOps } from '../helpers/revision-stub';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import {
  TABLE_TAB_HINT,
  SELECTION_STATS_DELAY_MS,
  SELECTION_STATS_FIELD,
  TOTAL_CHARS_FIELD,
  totalCharsText,
  syncSelectionStats,
  watchSelectionStats,
} from '../../src/adapter/ui/render/selection-stats';

/** 時間は手で進める(止まるまで読まないことを見るため、勝手には走らせない)。 */
const flush = (): void => {
  vi.advanceTimersByTime(SELECTION_STATS_DELAY_MS);
};
/** 待っている読みの数(0 なら何も待っていない)。 */
const pending = (): number => vi.getTimerCount();

beforeEach(() => {
  document.body.textContent = '';
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Field = 'editor-body' | 'row-source' | 'append-input';

/** 手で組んだ編集の面(帯の枠と、`formatTarget` が探す欄)。 */
function surface(field: Field = 'editor-body', value = 'abc\ndef\nghi') {
  const region = document.createElement('div');
  region.setAttribute('data-pkc-region', 'detail');
  const bar = document.createElement('div');
  bar.setAttribute('data-pkc-field', 'detail-toolbar');
  const slot = document.createElement('span');
  slot.setAttribute('data-pkc-field', SELECTION_STATS_FIELD);
  bar.append(slot);
  const ta = document.createElement('textarea');
  ta.setAttribute('data-pkc-field', field);
  ta.value = value;
  region.append(bar, ta);
  document.body.append(region);
  return { region, slot, ta };
}
const selectionChanged = (): void => {
  document.dispatchEvent(new Event('selectionchange'));
};
/** 選びを動かして、selectionchange → 止まるまで時間を進める。 */
function select(ta: HTMLTextAreaElement, s: number, e: number): void {
  ta.setSelectionRange(s, e);
  selectionChanged();
  flush();
}

describe('出る / 消える(#1215)', () => {
  it('🔴 選ぶと「選択: N 文字(M 行)」、外すと空(枠は残る)', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    select(ta, 1, 6); // 'bc\nde' = 5 字 2 行
    expect(slot.textContent).toBe('選択: 5 文字(2 行)');
    select(ta, 2, 2);
    expect(slot.textContent, '選びを外したのに残っている').toBe('');
    expect(slot.isConnected, '枠そのものが消えた(版面が動く)').toBe(true);
    // 対照群: 選び直すとまた出る(「常に空」で通る空振りを防ぐ)
    select(ta, 0, 3);
    expect(slot.textContent).toBe('選択: 3 文字(1 行)');
    un();
  });

  it('🔴 枠の字は title にも写す(書式バーの右端で「…」に切れても全文が読める ── #2177 段 1)/ 空にしたら title も外す', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    expect(slot.hasAttribute('title'), '選ぶ前から title がある').toBe(false);
    select(ta, 1, 6);
    expect(slot.title).toBe('選択: 5 文字(2 行)');
    select(ta, 2, 2);
    expect(slot.hasAttribute('title'), '空にしたのに title が残った(古い数がマウスで出る)').toBe(false);
    un();
  });

  it('🔴 数は UTF-16 の長さ(selectionEnd - selectionStart)── 絵文字 1 つは 2', () => {
    const { region, slot, ta } = surface('editor-body', 'a😀b');
    const un = watchSelectionStats(region);
    select(ta, 0, 3); // 'a' + 😀(2 単位)
    expect(slot.textContent).toBe('選択: 3 文字(1 行)');
    un();
  });

  it('🔴 末尾の改行で選択が終わるときは次の行を数えない(行の頭まで選んだ場合)', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    select(ta, 0, 8); // 'abc\ndef\n'
    expect(slot.textContent).toBe('選択: 8 文字(2 行)');
    select(ta, 0, 9); // 次の行の 1 字まで入った
    expect(slot.textContent).toBe('選択: 9 文字(3 行)');
    un();
  });

  it('🔴 効く欄は editor-body / row-source の 2 つ(全文編集の欄は editor-body)。追記欄は対象外', () => {
    for (const field of ['row-source', 'editor-body'] as const) {
      document.body.textContent = '';
      const { region, slot, ta } = surface(field);
      const un = watchSelectionStats(region);
      select(ta, 0, 3);
      expect(slot.textContent, field).toBe('選択: 3 文字(1 行)');
      un();
    }
    // 対象外の欄(追記欄)で選んでも枠は動かない
    document.body.textContent = '';
    const { region, slot, ta } = surface('append-input');
    const un = watchSelectionStats(region);
    select(ta, 0, 3);
    expect(slot.textContent, '追記欄の選びを数えた').toBe('');
    un();
  });

  it('枠が無い面(読む面の帯など)では何もしない', () => {
    const region = document.createElement('div');
    region.setAttribute('data-pkc-region', 'detail');
    expect(syncSelectionStats(region)).toBe(false);
  });
});

describe('🔴 焦点が別の入力欄へ移ったら空にする(#1264 §1)', () => {
  // 途中で落ちても購読が document に残らないよう、積んで必ず外す(残ると後続の it が連鎖して落ちる)
  const live: Array<() => void> = [];
  const watch = (region: HTMLElement): (() => void) => {
    const un = watchSelectionStats(region);
    live.push(un);
    return un;
  };
  afterEach(() => {
    for (const un of live.splice(0)) un();
  });
  /** 題名の欄(別の入力欄)と書式のボタンを足した面。 */
  function withNeighbors() {
    const s = surface();
    const title = document.createElement('input');
    title.setAttribute('data-pkc-field', 'editor-title');
    const bold = document.createElement('button');
    bold.setAttribute('data-pkc-action', 'format-bold');
    s.region.append(title, bold);
    return { ...s, title, bold };
  }
  /** 焦点を動かして focusin を撃ち、止まるまで時間を進める(happy-dom は focus() で撃つ)。 */
  const focusTo = (el: HTMLElement): void => {
    el.focus();
    flush();
  };

  it('本文で選ぶ → 題名の欄へ移る → 空 / 本文へ戻る → また出る / 書式ボタンへ移る間は残る(対照群)', () => {
    const { region, slot, ta, title, bold } = withNeighbors();
    const un = watch(region);
    focusTo(ta);
    select(ta, 0, 3);
    expect(slot.textContent, '前提:選んだら出ている').toBe('選択: 3 文字(1 行)');
    focusTo(title);
    expect(slot.textContent, '題名の欄へ移ったのに、選んでいない字の数が残っている').toBe('');
    focusTo(ta);
    expect(slot.textContent, '本文へ戻ったのに出ない(選びは残っている)').toBe('選択: 3 文字(1 行)');
    focusTo(bold);
    expect(slot.textContent, '書式ボタンへ移ったら消えた(意図は「残す」)').toBe('選択: 3 文字(1 行)');
    un();
  });

  it('別の textarea(追記欄)・contenteditable へ移っても空になる', () => {
    const { region, slot, ta } = withNeighbors();
    const un = watch(region);
    select(ta, 0, 3);
    const other = document.createElement('textarea');
    region.append(other);
    focusTo(other);
    expect(slot.textContent, '別の textarea').toBe('');
    focusTo(ta);
    expect(slot.textContent).toBe('選択: 3 文字(1 行)');
    const ce = document.createElement('div');
    ce.setAttribute('contenteditable', 'true');
    ce.tabIndex = 0;
    region.append(ce);
    focusTo(ce);
    expect(slot.textContent, 'contenteditable').toBe('');
    un();
  });

  it('字を打たない <input>(checkbox / range)へ移っても数は残る ── テキストの input だけが別の欄', () => {
    const { region, slot, ta, title } = withNeighbors();
    const un = watch(region);
    focusTo(ta);
    select(ta, 0, 3);
    for (const type of ['checkbox', 'range', 'radio']) {
      const el = document.createElement('input');
      el.type = type;
      region.append(el);
      focusTo(el);
      expect(slot.textContent, `${type} へ移ったら消えた`).toBe('選択: 3 文字(1 行)');
    }
    // 対照群:テキストの input(type=text / 既定)へ移れば空になる(分岐が両方通っている)
    focusTo(title);
    expect(slot.textContent, '前提:テキストの欄へ移ったら空').toBe('');
    const search = document.createElement('input');
    search.type = 'search';
    region.append(search);
    focusTo(ta);
    focusTo(search);
    expect(slot.textContent, 'type=search も字を打つ欄').toBe('');
    un();
  });

  it('どこにも焦点が無くなったとき(題名の欄から外れて何も掴まない)も合わせ直す ── 書式ボタンへ移るのと同じ向きで、また出る', () => {
    const { region, slot, ta, title } = withNeighbors();
    const un = watch(region);
    focusTo(ta);
    select(ta, 0, 3);
    focusTo(title);
    expect(slot.textContent, '前提:題名の欄の間は空').toBe('');
    title.blur();
    flush();
    expect(slot.textContent, '焦点が外れたのに空のまま(focusout を見ていない)').toBe('選択: 3 文字(1 行)');
    un();
  });

  it('編集を終えたら焦点の購読も外れる(外した後に焦点が動いても枠を書かない)', () => {
    const { region, slot, ta, title } = withNeighbors();
    const un = watch(region);
    focusTo(ta);
    select(ta, 0, 3);
    focusTo(title);
    expect(slot.textContent, '前提:題名の欄の間は空').toBe('');
    un();
    title.blur();
    flush();
    expect(slot.textContent, 'focusout の購読が残っている').toBe('');
    focusTo(ta);
    expect(slot.textContent, 'focusin の購読が残っている').toBe('');
    expect(pending(), '待っている読みが残っている').toBe(0);
  });
});

describe('🔴 後始末の後に走っても落ちない ── global の型の名前を読まない(2026-10-02)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('global の HTMLElement が無くても、読みは例外を投げずに数を出す(対照: 判定は同じ)', () => {
    const { region, slot, ta } = surface();
    ta.focus();
    ta.setSelectionRange(0, 3);
    // 🔴 happy-dom の teardown を模す ── vitest は環境を畳むとき global を外す(`document.defaultView` も
    //    globalThis なので、窓から引いても同じく消える)。型の名前を読む書き方だと、ここで落ちる
    vi.stubGlobal('HTMLElement', undefined);
    vi.stubGlobal('HTMLTextAreaElement', undefined);
    vi.stubGlobal('HTMLInputElement', undefined);
    expect(() => syncSelectionStats(region)).not.toThrow();
    expect(slot.textContent, '前提: 本文の選びが数に出る').not.toBe('');
  });
  it('対照: 題名の欄に焦点が在れば、global が無くても空にする(判定そのものが生きている)', () => {
    const { region, slot, ta } = surface();
    const title = document.createElement('input');
    title.setAttribute('data-pkc-field', 'editor-title');
    region.append(title);
    ta.setSelectionRange(0, 3);
    syncSelectionStats(region);
    expect(slot.textContent, '前提').not.toBe('');
    title.focus();
    vi.stubGlobal('HTMLElement', undefined);
    vi.stubGlobal('HTMLInputElement', undefined);
    expect(() => syncSelectionStats(region)).not.toThrow();
    expect(slot.textContent).toBe('');
  });
});

describe('書き込みを減らす(#1215)', () => {
  it('🔑 字が同じなら書かない(setter を数える)', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    const writes: string[] = [];
    let proto = Object.getPrototypeOf(slot) as object;
    while (proto !== null && Object.getOwnPropertyDescriptor(proto, 'textContent') === undefined)
      proto = Object.getPrototypeOf(proto) as object;
    const desc = Object.getOwnPropertyDescriptor(proto, 'textContent');
    // 空振り防止 ── setter が拾えなければ「書いていない」は自明に通る
    expect(desc?.set, 'textContent の setter が拾えない').toBeTypeOf('function');
    Object.defineProperty(proto, 'textContent', {
      configurable: true,
      get() {
        return desc!.get!.call(this);
      },
      set(v: string) {
        if (this === slot) writes.push(v);
        desc!.set!.call(this, v);
      },
    });
    try {
      select(ta, 2, 2); // 選んでいない → 選んでいない
      select(ta, 3, 3);
      expect(writes, '何も変わっていないのに書いた').toEqual([]);
      select(ta, 0, 3);
      expect(writes).toEqual(['選択: 3 文字(1 行)']);
      select(ta, 4, 7); // 別の範囲だが字は同じ(3 文字 1 行)
      select(ta, 0, 3);
      expect(writes.length, '字が同じなのに書き直した').toBe(1);
      select(ta, 0, 5); // 字が変わる
      expect(writes.length).toBe(2);
      select(ta, 1, 1); // 外す
      expect(writes.length).toBe(3);
      expect(writes[2]).toBe('');
    } finally {
      Object.defineProperty(proto, 'textContent', desc!);
      un();
    }
  });

  it('🔑 caret が同じ行にいるあいだ本文を読まない / 行が変わったときだけ 1 度読む(#1451)/ 選んだときも読む', () => {
    const { region, ta } = surface();
    const un = watchSelectionStats(region);
    let reads = 0;
    const proto = Object.getPrototypeOf(ta) as object;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')!;
    // 空振り防止 ── getter が拾えなければ「読んでいない」は自明に通る
    expect(desc.get, 'value の getter が拾えない').toBeTypeOf('function');
    // ⚠ 数えるのは**こちらの処理が走る間だけ**(happy-dom の `setSelectionRange` も値を読む)
    let counting = false;
    Object.defineProperty(ta, 'value', {
      configurable: true,
      get() {
        if (counting) reads += 1;
        return desc.get!.call(this);
      },
      set(v: string) {
        desc.set!.call(this, v);
      },
    });
    const moveAndCount = (s: number, e: number): void => {
      ta.setSelectionRange(s, e);
      counting = true;
      selectionChanged();
      flush();
      counting = false;
    };
    moveAndCount(4, 4); // 2 行目に入る(控えが無いので引く)
    expect(reads, '最初の caret で本文を 1 度も読んでいない(空振り防止)').toBeGreaterThan(0);
    expect(reads, '1 回の読みで 2 度以上読んだ').toBeLessThanOrEqual(1);
    const first = reads;
    moveAndCount(5, 5); // 同じ行の中(#1451: 行が変わらないかぎり読まない)
    moveAndCount(7, 7); // 同じ行の行末
    moveAndCount(4, 4);
    expect(reads, '同じ行の中の caret 移動で本文を読んだ').toBe(first);
    moveAndCount(9, 9); // 別の行へ
    expect(reads - first, '別の行へ移ったのに引き直していない').toBe(1);
    moveAndCount(0, 3);
    expect(reads, '選んだのに本文を読んでいない(行数が数えられない)').toBeGreaterThan(0);
    un();
  });

  it('🔑 連打の最中は読まない(動くたびに待ちを延ばす)/ 止まって 1 度だけ読んで最後の選びが出る', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    // 数える ── 連打の最中に `selectionStart` を読むと、数 MB の欄で layout が確定して long task が積み増しになる
    let reads = 0;
    const proto = Object.getPrototypeOf(ta) as object;
    const desc = Object.getOwnPropertyDescriptor(proto, 'selectionStart')!;
    expect(desc.get, 'selectionStart の getter が拾えない').toBeTypeOf('function');
    let counting = false;
    Object.defineProperty(ta, 'selectionStart', {
      configurable: true,
      get() {
        if (counting) reads += 1;
        return desc.get!.call(this);
      },
    });
    ta.setSelectionRange(0, 1);
    counting = true;
    selectionChanged();
    // 待ちが終わる直前にまた動く ── 待ちは延びる
    vi.advanceTimersByTime(SELECTION_STATS_DELAY_MS - 1);
    counting = false;
    ta.setSelectionRange(0, 2);
    counting = true;
    selectionChanged();
    vi.advanceTimersByTime(SELECTION_STATS_DELAY_MS - 1);
    counting = false;
    ta.setSelectionRange(0, 3);
    counting = true;
    selectionChanged();
    vi.advanceTimersByTime(SELECTION_STATS_DELAY_MS - 1);
    expect(reads, '選びが動いている最中に読んだ').toBe(0);
    expect(slot.textContent, '止まる前に書いた').toBe('');
    expect(pending(), '待ちが 1 つに畳まれていない').toBe(1);
    vi.advanceTimersByTime(1);
    counting = false;
    expect(reads, '止まったのに読んでいない').toBeGreaterThan(0);
    expect(slot.textContent).toBe('選択: 3 文字(1 行)');
    expect(pending(), '読んだ後も待ちが残っている').toBe(0);
    un();
  });
});

describe('IME の変換中(#1215)', () => {
  it('🔴 変換中は書かない / 確定したら合わせる', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    ta.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    select(ta, 0, 3);
    expect(slot.textContent, '変換中に書いた').toBe('');
    expect(pending(), '変換中に読みを待たせた').toBe(0);
    ta.dispatchEvent(new Event('compositionend', { bubbles: true }));
    flush();
    expect(slot.textContent, '確定したのに合わせていない').toBe('選択: 3 文字(1 行)');
    // 対照群: 確定後は通常どおり動く
    select(ta, 0, 5);
    expect(slot.textContent).toBe('選択: 5 文字(2 行)');
    un();
  });

  it('待っている読みが変換の開始をまたいでも書かない', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    ta.setSelectionRange(0, 3);
    selectionChanged(); // 読みを待たせる
    expect(pending()).toBe(1);
    ta.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    flush();
    expect(slot.textContent).toBe('');
    un();
  });
});

describe('編集セッションの寿命(#1215)', () => {
  it('🔴 unsubscribe の後は、selectionchange が来ても書かない / 待っている読みも捨てる', () => {
    const { region, slot, ta } = surface();
    const un = watchSelectionStats(region);
    ta.setSelectionRange(0, 3);
    selectionChanged();
    expect(pending(), '前提: 読みが待たされている').toBe(1);
    un();
    expect(pending(), '待っている読みを捨てていない').toBe(0);
    ta.setSelectionRange(0, 5);
    selectionChanged();
    flush();
    expect(slot.textContent).toBe('');
    expect(pending(), '外した後に読みを待たせた').toBe(0);
  });

  it('🔴 編集を始めると購読が 1 つ増え、保存して抜けると外れる / 本物の帯の右端の枠に出る(実際の編集の流れ)', async () => {
    // 非同期の配線(store-effects)を待つので、この 1 本だけ実時間で回す
    vi.useRealTimers();
    localStorage.setItem('pkc3.editor-mode', 'split');
    const added: Array<EventListenerOrEventListenerObject> = [];
    const removed: Array<EventListenerOrEventListenerObject> = [];
    const realAdd = document.addEventListener.bind(document);
    const realRemove = document.removeEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation(((t: string, h: never, o?: never) => {
      if (t === 'selectionchange') added.push(h);
      return realAdd(t, h, o);
    }) as typeof document.addEventListener);
    vi.spyOn(document, 'removeEventListener').mockImplementation(((t: string, h: never, o?: never) => {
      if (t === 'selectionchange') removed.push(h);
      return realRemove(t, h, o);
    }) as typeof document.removeEventListener);

    const root = document.createElement('div');
    document.body.append(root);
    const d = new Dispatcher();
    const regions = buildShell(root);
    const detail = new DetailRenderer(regions.detail);
    d.onState((s) => detail.render(s));
    bindActions(root, d);
    connectStoreEffects(d, {
      ...stubRevisionOps(),
      getBody: async () => 'abc\ndef\nghi',
      deleteEntry: async () => {},
      setEntryParent: async () => {},
      renameEntry: async () => stubStamps(),
      replaceAssetRefs: () => Promise.reject(new Error('使わない')),
      reorderEntry: async () => stubStamps(),
      persistEntry: async () => stubStamps(),
    });
    const meta: EntryMeta = {
      lid: 'a',
      title: 't',
      archetype: 'text',
      createdAt: null,
      updatedAt: null,
      entryOrder: 1,
      status: null,
      date: null,
      archived: false,
      bodyChars: null,
    };
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta], relations: [] });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await new Promise((r) => setTimeout(r, 10));

    const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s);
    // 読む面の帯には枠を出さない(編集中だけ)
    expect(q('[data-pkc-field="selection-stats"]'), '読む面に枠が出ている').toBeNull();
    const addedBefore = added.length;
    q('[data-pkc-action="start-edit"]')!.click();
    const ta = q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    // 帯(wrap-hint と本件)で 2 つ
    expect(added.length - addedBefore, '編集を始めても購読が 2 つ増えていない').toBe(2);

    // 枠は書式の帯の右端の字数の器の中の最後の要素(#2177 段 1 で編集の操作のバーから書式の帯の右端へ移した)
    const slot = q('[data-pkc-region="format-bar"] > [data-pkc-field="edit-stats"] > [data-pkc-field="selection-stats"]')!;
    expect(slot, '帯の中に枠が無い').not.toBeNull();
    expect(slot.parentElement!.lastElementChild, '枠が字数の器の右端(最後)にいない').toBe(slot);
    expect(slot.parentElement!.parentElement!.lastElementChild, '字数の器が書式の帯の右端(最後)にいない').toBe(slot.parentElement);

    ta.setSelectionRange(1, 6);
    selectionChanged();
    await new Promise((r) => setTimeout(r, SELECTION_STATS_DELAY_MS + 60));
    expect(slot.textContent).toBe('選択: 5 文字(2 行)');

    q('[data-pkc-action="commit-edit"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(q('[data-pkc-field="editor-body"]')).toBeNull();
    // 追加した 2 つが両方外れている
    const mine = added.slice(addedBefore);
    for (const h of mine) expect(removed, '編集を抜けたのに購読を外していない').toContain(h);
    expect(q('[data-pkc-field="selection-stats"]'), '抜けた後に枠が残っている').toBeNull();
  });
});

describe('🔴 caret が表の行に在るとき「Tab で次のセル」(#1451)', () => {
  const TABLE = '前置き\n| a | b |\n|---|---|\n| 1 | 2 |\n後ろ';
  it('表の行に caret → 案内 / 表の外 → 空 / 戻ると出る(対照群つき)', () => {
    const { region, slot, ta } = surface('editor-body', TABLE);
    const un = watchSelectionStats(region);
    select(ta, 8, 8); // 表の 1 行目の中
    expect(slot.textContent).toBe(TABLE_TAB_HINT);
    expect(TABLE_TAB_HINT).toBe('Tab で次のセル');
    select(ta, 2, 2); // 「前置き」の行
    expect(slot.textContent, '表の外なのに出ている').toBe('');
    select(ta, TABLE.length, TABLE.length); // 「後ろ」の行
    expect(slot.textContent).toBe('');
    select(ta, 20, 20); // 区切り行(Tab が実際に移す行)
    expect(slot.textContent).toBe(TABLE_TAB_HINT);
    expect(slot.parentElement === region.firstElementChild, '枠が使い回されていない').toBe(true);
    un();
  });

  it('🔴 選んでいるときは選択の数が勝つ(表の中でも)', () => {
    const { region, slot, ta } = surface('editor-body', TABLE);
    const un = watchSelectionStats(region);
    select(ta, 8, 8);
    expect(slot.textContent).toBe(TABLE_TAB_HINT);
    select(ta, 8, 11);
    expect(slot.textContent).toBe('選択: 3 文字(1 行)');
    select(ta, 11, 11); // 外すとまた案内
    expect(slot.textContent).toBe(TABLE_TAB_HINT);
    un();
  });

  it('行頭の空白つきの表は出る / 🔴 ライブの行の欄(row-source)・全角｜・追記欄では出ない(#1087 B-1)', () => {
    {
      document.body.textContent = '';
      const { region, slot, ta } = surface('editor-body', '  | x | y |');
      const un = watchSelectionStats(region);
      select(ta, 5, 5);
      expect(slot.textContent, '2 列の欄では出る').toBe(TABLE_TAB_HINT);
      un();
    }
    {
      // 行の欄の Tab は行の確定で、セルは動かない ── 案内を出すと嘘になる。同じ本文・同じ位置の対照が上
      document.body.textContent = '';
      const { region, slot, ta } = surface('row-source', '  | x | y |');
      const un = watchSelectionStats(region);
      select(ta, 5, 5);
      expect(slot.textContent, '行の欄では Tab はセルを移さない').toBe('');
      // 選んだときの数は行の欄でも出る(案内だけを外している)
      select(ta, 4, 7);
      expect(slot.textContent).toBe('選択: 3 文字(1 行)');
      un();
    }
    document.body.textContent = '';
    let t = surface('editor-body', '｜ x ｜ y ｜');
    let un = watchSelectionStats(t.region);
    select(t.ta, 3, 3);
    expect(t.slot.textContent, '全角の｜は表の行ではない').toBe('');
    un();
    document.body.textContent = '';
    t = surface('append-input', '| x | y |');
    un = watchSelectionStats(t.region);
    select(t.ta, 3, 3);
    expect(t.slot.textContent, '追記欄では Tab はセルを移さない').toBe('');
    un();
  });

  it('🔴 同じ行のまま打って表になる(行頭に | を足す)と、控えが捨てられて案内が出る / 外すと消える', () => {
    const { region, slot, ta } = surface('editor-body', 'x | y |');
    const un = watchSelectionStats(region);
    select(ta, 3, 3);
    expect(slot.textContent, '表でない行').toBe('');
    // 同じ行のまま行頭に | を打つ(input が来る。caret は行の中のまま)
    ta.value = '| x | y |';
    ta.setSelectionRange(4, 4);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    selectionChanged();
    flush();
    expect(slot.textContent, '打った後も古い控えのまま').toBe(TABLE_TAB_HINT);
    // 逆向き: 表の行から | を消して表でなくなる
    ta.value = ' x | y |';
    ta.setSelectionRange(4, 4);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    selectionChanged();
    flush();
    expect(slot.textContent, '表でなくなったのに案内が残った').toBe('');
    un();
  });
});

describe('🔴 caret がコード・数式・frontmatter の中に在るとき案内が出る(#1451 の続き)', () => {
  const DOC = '---\ntitle: x\n---\n本文\n```js\nlet a = 1;\n```\n$$\nx^2\n$$\n終わり';
  const at = (s: string): number => DOC.indexOf(s);
  it('4 つの場所で出る / 外では空(対照群)/ 行の欄では出ない', () => {
    const { region, slot, ta } = surface('editor-body', DOC);
    const un = watchSelectionStats(region);
    select(ta, at('title') + 2, at('title') + 2);
    expect(slot.textContent).toBe('frontmatter 内: 閉じは ---');
    select(ta, at('本文') + 1, at('本文') + 1);
    expect(slot.textContent, 'frontmatter の外').toBe('');
    select(ta, at('let') + 2, at('let') + 2);
    expect(slot.textContent).toBe('コード内: 記法は働きません(閉じは ```)');
    select(ta, at('x^2') + 1, at('x^2') + 1);
    expect(slot.textContent).toBe('数式内: TeX で書きます(閉じは $$)');
    select(ta, DOC.length, DOC.length);
    expect(slot.textContent, '数式を閉じた後').toBe('');
    select(ta, at('let'), at('let') + 3);
    expect(slot.textContent).toBe('選択: 3 文字(1 行)');
    un();
    document.body.textContent = '';
    const row = surface('row-source', 'let a = 1;');
    const un2 = watchSelectionStats(row.region);
    select(row.ta, 2, 2);
    expect(row.slot.textContent, '行の欄は柵が見えない').toBe('');
    un2();
  });
});

describe('編集中の本文の全体の字数(#2001 段 4)', () => {
  function withTotal(field: Field, value: string) {
    const s = surface(field, value);
    const total = document.createElement('span');
    total.setAttribute('data-pkc-field', TOTAL_CHARS_FIELD);
    s.region.querySelector('[data-pkc-field="detail-toolbar"]')!.prepend(total);
    return { ...s, total };
  }
  const typeIn = (ta: HTMLTextAreaElement, v: string): void => {
    ta.value = v;
    ta.setSelectionRange(v.length, v.length);
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
    flush();
  };

  it('🔴 本文の欄(editor-body)で「全体の字数: N 文字」(右の列と同じ桁区切り)。打つたびに追う', () => {
    const { region, total, ta } = withTotal('editor-body', 'abc');
    const un = watchSelectionStats(region);
    selectionChanged();
    flush();
    expect(total.textContent).toBe('全体の字数: 3 文字');
    typeIn(ta, 'あ'.repeat(1234));
    expect(total.textContent).toBe('全体の字数: 1,234 文字');
    typeIn(ta, '');
    expect(total.textContent, '空の本文').toBe('全体の字数: 0 文字');
    un();
  });

  it('🔴 見た目の字で数える(絵文字 1 つは 1 字。選びの枠は UTF-16 のまま)', () => {
    const { region, total } = withTotal('editor-body', 'a😀b');
    const un = watchSelectionStats(region);
    selectionChanged();
    flush();
    expect(total.textContent).toBe('全体の字数: 3 文字');
    un();
  });

  it('入力の合間は数えず、止まってから 1 度だけ数える(debounce)', () => {
    const { region, total, ta } = withTotal('editor-body', 'a');
    const un = watchSelectionStats(region);
    selectionChanged();
    flush();
    ta.value = 'abcd';
    ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
    expect(total.textContent, '待たずに書いた').toBe('全体の字数: 1 文字');
    flush();
    expect(total.textContent).toBe('全体の字数: 4 文字');
    un();
  });

  it('🔴 本文が前回と同じ字なら数え直さない(控えをそのまま返す)/ 変わったら数え直す', () => {
    const { ta } = withTotal('editor-body', 'abc');
    // 控えの字をわざと偽物にして、「数え直していない」ことを見る(同じ値なら偽物が返る)
    expect(totalCharsText(ta, { value: 'abc', text: '控え' })).toBe('控え');
    expect(totalCharsText(ta, { value: 'abcd', text: '控え' }), '本文が変わったのに古い控えを返した').toBe('全体の字数: 3 文字');
    expect(totalCharsText(ta, null)).toBe('全体の字数: 3 文字');
  });

  it('行の欄・追記の欄では出さない(1 行ぶん・全体ではない)', () => {
    for (const field of ['row-source', 'append-input'] as const) {
      document.body.textContent = '';
      const { region, total } = withTotal(field, 'abc');
      const un = watchSelectionStats(region);
      selectionChanged();
      flush();
      expect(total.textContent, field).toBe('');
      un();
    }
  });
});
