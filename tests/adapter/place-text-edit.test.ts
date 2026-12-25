/** @vitest-environment happy-dom */
/**
 * 🔴 **ふつうの付箋に、板の上から字を入れる**(#1662 1。Gemini 裁定 = #1163 依頼 48 の 1 = A)。
 *
 * 直す前は、「ここに付箋を置く」で出るのは空の付箋で、字を入れるには「編集」へ入り、付箋が座標に置かれず
 * 上から並ぶ原文の中に打つしか無かった。いまは付箋をダブルクリックすると小さな欄が開く(Enter で確定・Esc でやめる)。
 *
 * 見るのは 4 つ: ①書換の記法(中身だけ・構造を壊す字は断る・別の窓が先に直していたら断る)
 * ②画面の入口(ダブルクリックで欄が開く / 置いたノートの付箋・付箋の中の押せる物では開かない)
 * ③確定すると本文の書換が頼まれる ④Esc は何も書かない。
 */
import { describe, expect, it } from 'vitest';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { initialState, type AppState, type DomainEvent } from '../../src/adapter/state/app-state';
import { bindActions, PLACE_INLINE_CHANGED_NOTE, PLACE_INLINE_MOVED_NOTE } from '../../src/adapter/ui/actions/binder';
import { applyPlaceLayout } from '../../src/adapter/ui/render/place-board';
import { placeInlineDirtyNote, PLACE_INLINE_LOST_NOTE, PLACE_INLINE_TEXT_LABEL } from '../../src/adapter/ui/render/place-inline';
import { applyBodyRewrite, type BodyRewrite } from '../../src/features/markdown/body-rewrite';
import { placeTextOf, setPlaceText } from '../../src/features/markdown/place-notation';

const BOARD = [
  ':::format{#p1 .pkc-place x=120 y=40 w=320 h=200}',
  '買い出し',
  '- 牛乳',
  ':::',
  '',
  ':::format{#p2 .pkc-place x=460 y=40 w=240 h=120}',
  '',
  ':::',
  '',
  ':::format{#p3 .pkc-place entry=n2 x=700 y=40}',
  ':::',
].join('\n');

describe('付箋の字の記法(#1662 1)', () => {
  it('中身は開き行と閉じの間 ── 空の付箋は空 / 別のノートを置いた付箋は字を持たない', () => {
    expect(placeTextOf(BOARD, 0)).toBe('買い出し\n- 牛乳');
    expect(placeTextOf(BOARD, 5)).toBe('');
    expect(placeTextOf(BOARD, 9), '置いたノートの付箋に字の口を出した').toBeNull();
    expect(placeTextOf(BOARD, 1), '開き行でない行を付箋と読んだ').toBeNull();
  });

  it('🔴 書き換えるのは中身だけ ── 開き行(位置・大きさ)も隣の付箋も 1 バイトも動かない', () => {
    const next = setPlaceText(BOARD, { line: 5, openLine: BOARD.split('\n')[5]! }, '', 'りんご\nみかん')!;
    expect(next).toBe(BOARD.replace(':::format{#p2 .pkc-place x=460 y=40 w=240 h=120}\n\n:::', ':::format{#p2 .pkc-place x=460 y=40 w=240 h=120}\nりんご\nみかん\n:::'));
    // 戻せる(双方向): 空にすると、置いたときと同じ空行 1 本に戻る
    const back = setPlaceText(next, { line: 5, openLine: next.split('\n')[5]! }, 'りんご\nみかん', '')!;
    expect(back).toBe(BOARD);
  });

  it('字が前と同じなら本文をそのまま返す(書く物が無い ≠ 競合)', () => {
    expect(setPlaceText(BOARD, { line: 0, openLine: BOARD.split('\n')[0]! }, '買い出し\n- 牛乳', '買い出し\n- 牛乳\n')).toBe(BOARD);
  });

  it('🔴 別の窓が先にこの付箋の字を直していたら、黙って上書きせず断る', () => {
    expect(setPlaceText(BOARD, { line: 0, openLine: BOARD.split('\n')[0]! }, '古い字', '新しい字')).toBeNull();
  });

  it('🔴 付箋の枠を壊す字は断る(行頭の ::: で早く閉じる / 閉じない ``` で下の本文を飲む)', () => {
    const t = { line: 5, openLine: BOARD.split('\n')[5]! };
    expect(setPlaceText(BOARD, t, '', 'あ\n:::\nい')).toBeNull();
    expect(setPlaceText(BOARD, t, '', '```\nコード')).toBeNull();
    // 対照群: 閉じた囲みなら入れられる(断る理由が「枠を壊すから」であって、記号が嫌なのではない)
    expect(setPlaceText(BOARD, t, '', '```\nコード\n```')).not.toBeNull();
  });

  it('開き行が掴んだ時点と違うときは書かない(別の窓が行を動かした形)', () => {
    expect(setPlaceText(BOARD, { line: 5, openLine: ':::format{#zz .pkc-place}' }, '', 'あ')).toBeNull();
  });
});

const RENDERED = [
  '<div class="pkc-format-block pkc-place" id="p1" data-pkc-format-block data-pkc-h="200" data-pkc-w="320" data-pkc-x="120" data-pkc-y="40" data-pkc-source-line="0" data-pkc-source-end="3"><p>買い出し</p></div>',
  '<div class="pkc-format-block pkc-place" id="p2" data-pkc-format-block data-pkc-h="120" data-pkc-w="240" data-pkc-x="460" data-pkc-y="40" data-pkc-source-line="5" data-pkc-source-end="7"></div>',
  '<div class="pkc-format-block pkc-place" id="p3" data-pkc-format-block data-pkc-entry="n2" data-pkc-x="700" data-pkc-y="40" data-pkc-source-line="9" data-pkc-source-end="10"></div>',
].join('\n');

function setup() {
  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  root.innerHTML = '<div data-pkc-region="detail"><div data-pkc-field="detail-body" class="pkc-md-rendered"></div></div>';
  document.body.append(root);
  const host = root.querySelector<HTMLElement>('[data-pkc-field="detail-body"]')!;
  host.innerHTML = RENDERED;
  applyPlaceLayout(host, () => null, 0);
  const metas = new Map(
    ['n1', 'n2'].map((lid, i) => [
      lid,
      { lid, title: lid, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: i + 1, status: null, date: null, archived: false },
    ]),
  ) as unknown as AppState['entryMetas'];
  const d = new Dispatcher({
    ...initialState,
    cid: 'c1',
    phase: 'ready',
    selectedLid: 'n1',
    entryMetas: metas,
    openBody: { lid: 'n1', body: BOARD, baseline: BOARD, persisted: BOARD, diskAhead: false },
  });
  const events: DomainEvent[] = [];
  d.onEvent((e) => void events.push(e));
  bindActions(root, d, {});
  const sticky = (id: string): HTMLElement => host.querySelector<HTMLElement>(`#${id}`)!;
  const dbl = (el: Element): void => void el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  const field = (): HTMLTextAreaElement | null =>
    host.querySelector<HTMLTextAreaElement>('[data-pkc-field="place-inline-input"]');
  return { d, events, host, sticky, dbl, field };
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 5));
};
/** 保存側が書けた知らせ(store-effects の BODY_REWRITTEN)を、頼まれた書換で返す(#2284)。 */
const saved = (s: ReturnType<typeof setup>, base = BOARD): void => {
  const ev = s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').at(-1) as { rewrite: BodyRewrite } | undefined;
  if (ev === undefined) throw new Error('書換が頼まれていない');
  const body = applyBodyRewrite(base, ev.rewrite);
  if (body === null) throw new Error('書換が当たらない');
  s.d.dispatch({ type: 'BODY_REWRITTEN', lid: 'n1', body, rewrite: ev.rewrite, status: null, date: null, archived: false } as never);
};
const key = (el: Element, k: string, shift = false): void =>
  void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true, cancelable: true }));

describe('付箋をダブルクリックして字を入れる(#1662 1)', () => {
  it('🔴 空の付箋をダブルクリックすると欄が開き、Enter で確定すると本文の書換が頼まれる', async () => {
    const s = setup();
    expect(s.sticky('p2').getAttribute('data-pkc-place-line'), '前提が崩れている: 付箋に行番号が焼かれていない').toBe('5');
    s.dbl(s.sticky('p2'));
    expect(s.field(), 'ダブルクリックしても欄が開かない').not.toBeNull();
    expect(s.field()!.value).toBe('');
    s.field()!.value = 'りんご';
    key(s.field()!, 'Enter');
    await tick();
    const ev = s.events.find((e) => e.type === 'REQUEST_BODY_REWRITE');
    expect(ev, '書換が頼まれていない').toBeDefined();
    const rw = (ev as { rewrite: BodyRewrite }).rewrite;
    expect(rw).toMatchObject({ kind: 'place-text', line: 5, text: 'りんご' });
    expect(applyBodyRewrite(BOARD, rw)).toContain(':::format{#p2 .pkc-place x=460 y=40 w=240 h=120}\nりんご\n:::');
    // 🔑 保存が済むまでは字を見せたまま待つ(#2284)── 済んだら閉じる
    expect(s.field()?.value, '保存を待たずに欄を閉じた').toBe('りんご');
    expect(s.field()!.readOnly, '待つ間に打てる').toBe(true);
    saved(s);
    expect(s.field(), '保存が済んだのに欄が残っている').toBeNull();
  });

  it('字の入った付箋は、いまの字が入った欄が開く / Shift+Enter は確定せず改行の口', async () => {
    const s = setup();
    s.dbl(s.sticky('p1'));
    expect(s.field()!.value).toBe('買い出し\n- 牛乳');
    key(s.field()!, 'Enter', true);
    await tick();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE'), 'Shift+Enter で確定した').toBe(false);
    expect(s.field(), 'Shift+Enter で欄が閉じた').not.toBeNull();
  });

  it('🔴 Esc は何も書かず欄を閉じる', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = '書きかけ';
    key(s.field()!, 'Escape');
    await tick();
    expect(s.field()).toBeNull();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE')).toBe(false);
  });

  it('字を変えずに確定したら、何も書かずに閉じる', async () => {
    const s = setup();
    s.dbl(s.sticky('p1'));
    key(s.field()!, 'Enter');
    await tick();
    expect(s.field()).toBeNull();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE')).toBe(false);
  });

  it('🔴 枠を壊す字は、書換を頼まずに理由を出して欄に字を残す', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'あ\n:::\nい';
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE')).toBe(false);
    expect(s.field()!.value, '字が消えた').toBe('あ\n:::\nい');
    expect(s.d.getState().error ?? '').toContain('付箋に入れられません');
  });

  it('⚠ 置いたノートの付箋・編集中は欄を開かない(編集中は理由を言う)', () => {
    const s = setup();
    s.dbl(s.sticky('p3'));
    expect(s.field(), '置いたノートの付箋に字の欄を出した').toBeNull();
    s.d.dispatch({ type: 'START_EDIT' });
    s.dbl(s.sticky('p2'));
    expect(s.field(), '編集中に欄を開いた').toBeNull();
    expect(s.d.getState().error ?? '').toContain('付箋の字を直してください');
  });
});

/**
 * 🔴 #2256(外部レビュー Q-030)/ #2257(Q-028): 欄を開いた後に本文が動いても、別の付箋へ書かない。
 *   断られたら、何度目でも欄と字を残す。
 */
describe('付箋の字の欄は、開いた付箋にだけ書く・断られても字を残す(#2256 / #2257)', () => {
  it('🔴 欄を開いた後に上へ行が足され、別の付箋がちょうどその行に来たら、その付箋へ書かずに断る(字は欄に残る)', async () => {
    const s = setup();
    s.dbl(s.sticky('p2')); // 開き行は 5 行目
    s.field()!.value = 'りんご';
    // 別の窓が上に 5 行足した ── p1 の開き行が、ちょうど 5 行目に来る
    const shifted = ['追記1', '追記2', '追記3', '追記4', '追記5', BOARD].join('\n');
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: shifted });
    expect(shifted.split('\n')[5], '前提が崩れている: p1 が 5 行目に来ていない').toContain('#p1');
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE'), '別の付箋(p1)の字を書き換えた').toBe(false);
    expect(s.field()!.value, '打った字が消えた').toBe('りんご');
    expect(s.host.querySelector('[data-pkc-field="place-inline-note"]')?.textContent).toBe(PLACE_INLINE_MOVED_NOTE);
  });

  it('対照: 本文が動いていなければ、今までどおり書けて閉じる', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'りんご';
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE')).toBe(true);
    saved(s);
    expect(s.field()).toBeNull();
  });

  it('🔴 同じ理由で 2 回断られても、欄も字も残る(前と同じ字のエラーを「書けた」と読まない)', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'りんご';
    s.d.dispatch({ type: 'START_EDIT' }); // 欄を開いた後に、ノートの編集が始まった
    for (const n of [1, 2]) {
      key(s.field()!, 'Enter');
      await tick();
      expect(s.field(), `${String(n)} 回目に欄が閉じた`).not.toBeNull();
      expect(s.field()!.value, `${String(n)} 回目に字が消えた`).toBe('りんご');
    }
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE')).toBe(false);
    expect(s.host.querySelector('[data-pkc-field="place-inline-note"]')?.textContent ?? '').toContain('付箋の字を直してください');
  });
});

/** 板を描き直す(付箋の塊を作り直す。欄は重ね物なので残る)。`shift` 行だけ下へずらして焼く。 */
function rerender(host: HTMLElement, shift: number, drop: readonly string[] = []): void {
  for (const b of [...host.querySelectorAll('.pkc-place')]) b.remove();
  const tpl = document.createElement('div');
  tpl.innerHTML = RENDERED.replace(/data-pkc-source-line="(\d+)" data-pkc-source-end="(\d+)"/g, (_m, a: string, b: string) =>
    `data-pkc-source-line="${String(Number(a) + shift)}" data-pkc-source-end="${String(Number(b) + shift)}"`,
  );
  for (const id of drop) tpl.querySelector(`#${id}`)?.remove();
  host.prepend(...tpl.children);
  applyPlaceLayout(host, () => null, 0);
}

describe('打ちかけの付箋の字を黙って消さない(#2274 Q-032 / #2275 Q-031)', () => {
  it('🔴 打ちかけのまま別の付箋をダブルクリックしても、前の欄は閉じず、理由を出して字を残す(#2274)', () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'うちかけ';
    s.dbl(s.sticky('p1'));
    const fields = s.host.querySelectorAll<HTMLTextAreaElement>('[data-pkc-field="place-inline-input"]');
    expect(fields.length).toBe(1);
    expect(fields[0]!.value, '打ちかけの字が消えた').toBe('うちかけ');
    expect(s.host.querySelector('[data-pkc-field="place-inline"]')!.getAttribute('data-pkc-place-line'), '別の付箋の欄へ移った').toBe('5');
    expect(s.host.querySelector('[data-pkc-field="place-inline-note"]')?.textContent).toBe(placeInlineDirtyNote(PLACE_INLINE_TEXT_LABEL));
  });

  it('対照: 字を打ち変えていなければ、今までどおり別の付箋の欄へ移る(#2274)', () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.dbl(s.sticky('p1'));
    expect(s.field()!.value).toBe('買い出し\n- 牛乳');
    expect(s.host.querySelector('[data-pkc-field="place-inline"]')!.getAttribute('data-pkc-place-line')).toBe('0');
  });

  it('🔴 打っている間に上へ行が足され、付箋が作り直されても、名前で同じ付箋を引き直し、その付箋へ書く(#2275)', async () => {
    const s = setup();
    s.dbl(s.sticky('p2')); // 開き行は 5 行目
    s.field()!.value = 'うっている';
    const shifted = ['上に足した行', '', BOARD].join('\n');
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: shifted });
    rerender(s.host, 2);
    expect(s.field(), '欄ごと消えた').not.toBeNull();
    expect(s.field()!.value, '打った字が消えた').toBe('うっている');
    expect(s.host.querySelector('[data-pkc-field="place-inline"]')!.getAttribute('data-pkc-place-line'), '書く先が同じ付箋の行へ移っていない').toBe('7');
    key(s.field()!, 'Enter');
    await tick();
    const ev = s.events.find((e) => e.type === 'REQUEST_BODY_REWRITE');
    expect(ev, '書換が頼まれていない').toBeDefined();
    const rw = (ev as { rewrite: BodyRewrite }).rewrite;
    expect(rw).toMatchObject({ kind: 'place-text', line: 7, text: 'うっている' });
    const after = applyBodyRewrite(shifted, rw);
    expect(after).toContain(':::format{#p2 .pkc-place x=460 y=40 w=240 h=120}\nうっている\n:::');
    expect(after, '別の付箋(p1)を書き換えた').toContain('買い出し\n- 牛乳');
    saved(s, shifted);
    expect(s.field(), '保存が済んだのに欄が残っている').toBeNull();
  });

  it('🔴 付箋そのものが無くなっても、打ちかけの字があれば欄を閉じず理由を出す / 打っていなければ閉じる(#2275)', () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'うっている';
    rerender(s.host, 0, ['p2']);
    expect(s.field(), '欄ごと消えた').not.toBeNull();
    expect(s.field()!.value).toBe('うっている');
    expect(s.host.querySelector('[data-pkc-field="place-inline-note"]')?.textContent).toBe(PLACE_INLINE_LOST_NOTE);
    // 対照: 打っていない欄は今までどおり閉じる
    const t = setup();
    t.dbl(t.sticky('p2'));
    rerender(t.host, 0, ['p2']);
    expect(t.field(), '打っていない欄が残った').toBeNull();
  });
});

describe('欄の下の断りは、理由が無くなったら消す(#2281 Q-033)/ 断り文は「やめる」を先に案内する(#2282 Q-034)', () => {
  const note = (host: HTMLElement): HTMLElement | null =>
    host.querySelector<HTMLElement>('[data-pkc-field="place-inline-note"]');

  it('🔴 編集中で断られた後に編集をやめると、断りの字が消える。字は欄に残り、Enter で書ける(#2281)', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'りんご';
    s.d.dispatch({ type: 'START_EDIT' });
    key(s.field()!, 'Enter');
    await tick();
    expect(note(s.host)!.hidden, '前提: 断りが出ていない').toBe(false);
    expect(note(s.host)!.textContent).toContain('付箋の字を直してください');
    s.d.dispatch({ type: 'CANCEL_EDIT' });
    expect(note(s.host)!.hidden, '理由が無くなった後も断りの字が残っている').toBe(true);
    expect(s.field()!.value).toBe('りんご');
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE'), '理由が無くなったのに書けない').toBe(true);
  });

  it('🔴 断りの後に字を打ち直すと、断りの字が消える(#2281)', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'りんご';
    s.d.dispatch({ type: 'START_EDIT' });
    key(s.field()!, 'Enter');
    await tick();
    expect(note(s.host)!.hidden).toBe(false);
    s.field()!.value = 'りんごと';
    s.field()!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(note(s.host)!.hidden).toBe(true);
  });

  it('対照: 理由が続いている間は、断りの字が残る(#2281)', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'りんご';
    s.d.dispatch({ type: 'START_EDIT' });
    key(s.field()!, 'Enter');
    await tick();
    s.d.dispatch({ type: 'OP_FAILED', error: '別の知らせ' }); // 理由に関係の無い状態の変化
    expect(note(s.host)!.hidden, '理由が続いているのに断りの字が消えた').toBe(false);
  });

  it('🔴 理由が無くなった時に欄が画面から外れていても(章の編集の描き直しで預かり中)、戻った後に断りの字は消えている(#2287)', async () => {
    const s = setup();
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'りんご';
    s.d.dispatch({ type: 'START_EDIT' });
    key(s.field()!, 'Enter');
    await tick();
    expect(note(s.host)!.hidden, '前提: 断りが出ていない').toBe(false);
    // 描き直しの間、欄は器から外されて預かられる(detail.ts の carriedPlaceInline、#2258)
    const box = s.host.querySelector<HTMLElement>('[data-pkc-field="place-inline"]')!;
    box.remove();
    s.d.dispatch({ type: 'CANCEL_EDIT' });
    s.host.append(box);
    expect(note(s.host)!.hidden, '欄が外れている間に理由が無くなると、戻った後も断りの字が残る').toBe(true);
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE'), '理由が無くなったのに書けない').toBe(true);
  });

  it('🔴 本文が動いて断られたときの字は、ダブルクリックより先に「やめる」を案内する(#2282)', () => {
    expect(PLACE_INLINE_MOVED_NOTE).toContain('「やめる」を押し、付箋をもう一度ダブルクリック');
  });
});

describe('付箋の字は、保存が済んでから欄を閉じる(#2284 Q-035)', () => {
  const enter = async (s: ReturnType<typeof setup>, text: string): Promise<void> => {
    s.dbl(s.sticky('p2'));
    s.field()!.value = text;
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.some((e) => e.type === 'REQUEST_BODY_REWRITE'), '前提が崩れている: 書換が頼まれていない').toBe(true);
  };
  const note = (s: ReturnType<typeof setup>): string | null | undefined =>
    s.host.querySelector('[data-pkc-field="place-inline-note"]')?.textContent;
  for (const [name, why] of [
    ['ノートの行が無い', 'このノートはもう見つかりません'],
    ['本文が画面と違う', '本文が変わっているため反映できませんでした(開き直してください)'],
    ['別のウィンドウが先に書いた', '別のタブまたはウィンドウがこのノートを書き換えたため、反映できませんでした(もう一度押してください)'],
    ['保存そのものの失敗', 'QuotaExceededError'],
  ] as const) {
    it(`🔴 頼んだ後に保存側で断られても(${name})、欄と打った字が残り、理由が欄の下に出て、また打てる`, async () => {
      const s = setup();
      await enter(s, 'りんご');
      expect(note(s), '待つ間の知らせが出ていない').toBe('保存しています…');
      s.d.dispatch({ type: 'OP_FAILED', error: why });
      expect(s.field(), '断られたのに欄が閉じた').not.toBeNull();
      expect(s.field()!.value, '打った字が消えた').toBe('りんご');
      expect(s.field()!.readOnly, '断られた後も打てない').toBe(false);
      expect(note(s)).toBe(why);
    });
  }
  it('🔴 同じ字のエラーが前から出ていても、2 回目の断りとして読む(エラーの数で見る)', async () => {
    const s = setup();
    s.d.dispatch({ type: 'OP_FAILED', error: 'QuotaExceededError' });
    await enter(s, 'りんご');
    s.d.dispatch({ type: 'OP_FAILED', error: 'QuotaExceededError' });
    expect(s.field()?.value, '打った字が消えた').toBe('りんご');
    expect(note(s)).toBe('QuotaExceededError');
  });
  it('🔴 待つ間に別のウィンドウの書き換え(別の字)が届いても閉じない ── こちらの結果を待つ', async () => {
    const s = setup();
    await enter(s, 'りんご');
    const other = BOARD.replace('買い出し', '買い物');
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: other });
    expect(s.field()?.value, '別の字が届いただけで閉じた').toBe('りんご');
    s.d.dispatch({ type: 'OP_FAILED', error: '別のタブまたはウィンドウがこのノートを書き換えたため、反映できませんでした(もう一度押してください)' });
    expect(s.field()?.value).toBe('りんご');
  });
  it('待つ間は Enter をもう一度押しても 2 回目を頼まない / 「やめる」相当の Esc は効く', async () => {
    const s = setup();
    await enter(s, 'りんご');
    const n = s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length;
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length, '待つ間に 2 回目を頼んだ').toBe(n);
    key(s.field()!, 'Escape');
    await tick();
    expect(s.field(), 'Esc で閉じない').toBeNull();
  });
  it('対照: 編集中に保存が済んでも(画面は下書きのまま)、保存済みの本文に字が入れば閉じる', async () => {
    const s = setup();
    await enter(s, 'りんご');
    s.d.dispatch({ type: 'START_EDIT' });
    saved(s);
    expect(s.field(), '保存が済んだのに欄が残っている').toBeNull();
  });
});

describe('保存を断られた後に別の窓の字が届いても、理由を消さない(#2288 Q-036)', () => {
  const note = (s: ReturnType<typeof setup>): HTMLElement | null =>
    s.host.querySelector<HTMLElement>('[data-pkc-field="place-inline-note"]');
  const CONFLICT = '別のタブまたはウィンドウがこのノートを書き換えたため、反映できませんでした(もう一度押してください)';
  const refused = async (s: ReturnType<typeof setup>): Promise<void> => {
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'りんご';
    key(s.field()!, 'Enter');
    await tick();
    s.d.dispatch({ type: 'OP_FAILED', error: CONFLICT });
    expect(note(s)!.textContent, '前提: 保存側の断りが出ていない').toBe(CONFLICT);
  };
  const other = (p2: string): string => BOARD.replace('h=120}\n\n:::', `h=120}\n${p2}\n:::`);
  it('🔴 同じ付箋の字が別の窓から届くと、理由は「別の窓で変わりました」に替わり、消えない。字は欄に残り、Enter でも上書きしない', async () => {
    const s = setup();
    await refused(s);
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: other('みかん') });
    expect(note(s)!.hidden, '相手の字が届いたら理由が消えた').toBe(false);
    expect(note(s)!.textContent).toBe(PLACE_INLINE_CHANGED_NOTE);
    expect(s.field()!.value).toBe('りんご');
    const n = s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length;
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length, '相手の字を上書きしに行った').toBe(n);
    expect(note(s)!.textContent).toBe(PLACE_INLINE_CHANGED_NOTE);
  });
  it('対照: 別の窓が別の付箋だけを変えたなら、理由は消え、Enter で書ける', async () => {
    const s = setup();
    await refused(s);
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: BOARD.replace('- 牛乳', '- 卵') });
    expect(note(s)!.hidden, 'もう書けるのに理由が残る').toBe(true);
    const n = s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length;
    key(s.field()!, 'Enter');
    await tick();
    expect(s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length).toBe(n + 1);
  });
  it('別の窓が同じ付箋を打った字と同じ字にしていたら、Enter で黙って閉じる(書く物が無い)', async () => {
    const s = setup();
    await refused(s);
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: other('りんご') });
    const n = s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length;
    key(s.field()!, 'Enter');
    await tick();
    expect(s.field(), '同じ字なのに閉じない').toBeNull();
    expect(s.events.filter((e) => e.type === 'REQUEST_BODY_REWRITE').length).toBe(n);
  });
});

describe('欄を開いている間に、同じ付箋の字が別の窓で変わったら Enter を待たずに言う(#2294 Q-039)', () => {
  const note = (s: ReturnType<typeof setup>): HTMLElement | null =>
    s.host.querySelector<HTMLElement>('[data-pkc-field="place-inline-note"]');
  const other = (p2: string): string => BOARD.replace('h=120}\n\n:::', `h=120}\n${p2}\n:::`);
  const open = (s: ReturnType<typeof setup>): void => {
    s.dbl(s.sticky('p2'));
    s.field()!.value = 'うちかけ';
    s.field()!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(note(s)!.hidden, '前提: 開いた直後に何か出ている').toBe(true);
  };
  it('🔴 同じ付箋の字が届いたら、打っている間に「別のタブまたはウィンドウで変わりました」と出る。字は欄に残る', () => {
    const s = setup();
    open(s);
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: other('みかん') });
    expect(note(s)!.hidden, 'Q-039: Enter を押すまで何も出ない').toBe(false);
    expect(note(s)!.textContent).toBe(PLACE_INLINE_CHANGED_NOTE);
    expect(s.field()!.value).toBe('うちかけ');
  });
  it('対照: 別の付箋だけが変わった時は何も出さない', () => {
    const s = setup();
    open(s);
    s.d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: BOARD.replace('- 牛乳', '- 卵') });
    expect(note(s)!.hidden, '別の付箋の変化で知らせた').toBe(true);
  });
  it('対照: すぐ終わる理由(編集を始めた)は、Enter を押すまで先に出さない', () => {
    const s = setup();
    open(s);
    s.d.dispatch({ type: 'START_EDIT' });
    expect(note(s)!.hidden, '編集を始めただけで断りを先に出した').toBe(true);
  });
  it('対照: 自分の字の保存が済んで本文が変わった時は「変わりました」と読まず、欄を閉じる', async () => {
    const s = setup();
    open(s);
    key(s.field()!, 'Enter');
    await tick();
    saved(s);
    expect(s.field(), '保存が済んだのに欄が残っている').toBeNull();
  });
});
