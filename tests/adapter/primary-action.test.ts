/** @vitest-environment happy-dom */
/**
 * 🔴 **その面の「主の操作」は 1 つだけ**(#722 P2-10。user 裁定 2026-09-06 = 案 A)。
 *
 * ## なぜ要るか
 *
 * cowork 実測 2026-09-05:「1440px の 1 画面に押せるボタンが **50 個**、うち
 * **23 個が完全に同じ見た目**。濃い地を持つのは『いま選んでいるタブ』の 1 個だけ」──
 * **どれを押せば話が進むのかが画面から読めない**、が実害だった。
 *
 * ## 守る主張
 *
 * 1. 🔴 **左の列(一覧)の主は「+ ノート」1 つ**
 * 2. 🔴 **読む面の主は「編集」1 つ** ── 編集に入ったら**「保存」へ移る**
 *    (⚠ 増えるのではなく**移る** ── 2 つになった瞬間に段が消える)
 * 3. 🔴 **同じ `commit-edit` でも、追記欄の側には印を付けない**
 *    (中央と追記欄の 2 か所に出る ── 両方濃くすると「1 面 1 つ」が崩れる)
 * 4. ⚠ **印を付ける口は 1 つだけ**(`icons.ts` の `markPrimary`)── 属性を直に
 *    書かれると、上の全数検査が数え落とす
 *
 * ⚠ **空振り防止**:同じ面に**普通のボタンが何個も在る**ことを見る ── 1 個しか
 *   出ていない面で「主は 1 つ」は自明に成り立つ。
 * ⚠ 見え方そのもの(地と字が反転しているか)は CSS なので**実ブラウザにしか無い**
 *   ── `tests/smoke/primary-action.smoke.spec.ts` が見る。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { AppendBoxRenderer } from '../../src/adapter/ui/render/append-box';
import { BrowseRouter } from '../../src/adapter/ui/render/browse';
import { InspectorRenderer } from '../../src/adapter/ui/render/inspector';
import { bindActions, runGlobalCommand } from '../../src/adapter/ui/actions/binder';
import { appKeymap } from '../../src/adapter/ui/render/keymap';
import { blocksFor, decl, mediaBlock, stripComments, withoutMedia } from '../helpers/css-blocks';
import { applyShortcutHints } from '../../src/adapter/ui/render/shortcut-hint';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

function meta(lid: string, title: string): EntryMeta {
  return {
    lid,
    title,
    archetype: 'text',
    createdAt: null,
    updatedAt: null,
    entryOrder: 1,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

beforeEach(() => {
  document.body.textContent = '';
});

/**
 * 面を組んで、状態を送れる口を返す。
 * ⚠ **左の列も本物で組む**(`BrowseRouter`)── 「+ ノート」の印は phase で
 *   付け外しするので、組まないと**その配線を 1 度も通らない**(CLAUDE.md §2)。
 */
function mount(metas: EntryMeta[] = [meta('n1', 'あ')]): { root: HTMLElement; d: Dispatcher } {
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  document.body.append(root);
  const d = new Dispatcher();
  const regions = buildShell(root);
  const detail = new DetailRenderer(regions.detail);
  const box = new AppendBoxRenderer(regions.append);
  const browse = new BrowseRouter(regions.sidebar, regions.browseHost);
  // 🔑 情報ペインも組む ── 「押せない理由」を言う面が 2 つあるので、
  //    同じ画面に並べないと食い違いが見えない(下の parity)
  const inspector = new InspectorRenderer(regions.inspector);
  d.onState((s) => {
    detail.render(s);
    box.render(s);
    browse.render(s, 'filer');
    inspector.render(s);
  });
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas, relations: [] });
  if (metas.length > 0) {
    d.dispatch({ type: 'SELECT_ENTRY', lid: metas[0]!.lid });
    d.dispatch({ type: 'BODY_LOADED', lid: metas[0]!.lid, body: '本文\n' });
  }
  return { root, d };
}

/**
 * その面の主の操作の action(`[hidden]` / `[inert]` の下は除く)。
 * ⚠ **`display: none` と画面外は見られない** ── happy-dom に版面が無いので、
 *   そこは smoke の担当である。⚠ `[inert]` を足したのは着地前レビューの指摘
 *   (スマホ版は `display:none` ではなく `visibility` + `inert` で切り替える)。
 */
function primariesIn(root: HTMLElement, region: string): string[] {
  const host = root.querySelector(`[data-pkc-region="${region}"]`);
  if (host === null) throw new Error(`前提が崩れている: 面 ${region} が無い`);
  return [...host.querySelectorAll<HTMLButtonElement>('button[data-pkc-variant=primary]')]
    .filter((b) => b.closest('[hidden],[inert]') === null)
    .map((b) => b.getAttribute('data-pkc-action') ?? '');
}

/** その面に見えている普通のボタンの数(空振り防止に使う)。 */
function plainCount(root: HTMLElement, region: string): number {
  const host = root.querySelector(`[data-pkc-region="${region}"]`);
  if (host === null) throw new Error(`前提が崩れている: 面 ${region} が無い`);
  return [...host.querySelectorAll<HTMLButtonElement>('button:not([data-pkc-variant=primary])')].filter(
    (b) => b.closest('[hidden],[inert]') === null,
  ).length;
}

describe('主の操作は面ごとに 1 つ(#722 P2-10)', () => {
  it('🔴 一覧の主は「+ ノート」1 つだけ', () => {
    const { root } = mount();
    // ⚠ 空振り防止 ── 同じ列に普通のボタンが何個も在ってこそ「1 つ」が意味を持つ
    expect(plainCount(root, 'sidebar'), '左の列にボタンが少なすぎる(何も判定していない)').toBeGreaterThan(3);
    expect(primariesIn(root, 'sidebar')).toEqual(['create-entry']);
  });

  it('🔴 読む面の主は「編集」1 つだけ', () => {
    const { root } = mount();
    expect(plainCount(root, 'detail'), '読む面にボタンが少なすぎる(何も判定していない)').toBeGreaterThan(2);
    expect(primariesIn(root, 'detail')).toEqual(['start-edit']);
  });

  it('🔴 編集に入ると、主は「保存」へ**移る**(増えない)', () => {
    const { root, d } = mount();
    d.dispatch({ type: 'START_EDIT' });
    // 前提:編集の帯が出ている(出ていなければ以下は空振り)
    expect(
      root.querySelector('[data-pkc-region="detail"] button[data-pkc-action="commit-edit"]'),
      '前提が崩れている: 編集の帯が出ていない',
    ).not.toBeNull();
    expect(primariesIn(root, 'detail')).toEqual(['commit-edit']);
  });

  it('🔴 追記欄には「保存」を置かない(主は 1 つ)', () => {
    const { root, d } = mount();
    d.dispatch({ type: 'START_EDIT' });
    // 前提:追記欄が編集中の出口を出している(#716 の約束)
    expect(
      root.querySelector<HTMLElement>('[data-pkc-field="append-lock"]')!.hidden,
      '前提が崩れている: 追記欄が編集中の帯を出していない',
    ).toBe(false);
    expect(primariesIn(root, 'append')).toEqual([]);
    // 🔴 #1982 段 3: 追記欄には保存そのものを置かない(主は中央の 1 つだけ)
    expect(root.querySelector('[data-pkc-region="append"] button[data-pkc-action="commit-edit"]')).toBeNull();
  });

  /**
   * 🔴 **編集中は「+ ノート」を濃くしない**(着地前レビュー・動線 1、2026-09-06)。
   *
   * ⚠ `CREATE_ENTRY` は `phase !== 'ready'` を**黙って捨てる**(`app-state.ts`)ので、
   *   編集中の「+ ノート」は**押しても 1 ドットも動かない**。そこを画面でいちばん
   *   濃くすると、「濃い = 次に押す物」と教えた直後に嘘をつく。
   * ⚠ **押した結果は変えていない** ── 黙って捨てる穴は別に起票した。
   */
  it('🔴 編集中は、左の列の「+ ノート」が濃くなくなる', () => {
    const { root, d } = mount();
    // 前提:読んでいるときは濃い(そうでなければ以下は自明)
    expect(primariesIn(root, 'sidebar'), '前提が崩れている: 読んでいるとき濃くない').toEqual([
      'create-entry',
    ]);
    d.dispatch({ type: 'START_EDIT' });
    expect(primariesIn(root, 'sidebar'), '編集中も「+ ノート」が濃い(押しても何も起きないのに)').toEqual(
      [],
    );
    // ⚠ 戻ること ── 片道の変化を作らない
    d.dispatch({ type: 'CANCEL_EDIT' });
    expect(primariesIn(root, 'sidebar'), '編集を終えても濃さが戻らない').toEqual(['create-entry']);
  });

  /**
   * 🔴 #2170 段 1: 追記欄はコンポーザーカード(本文の下の別の面)になり、その面の主は円形の「追記を送信」1 つ
   *   (Issue #2170 の仕様「円形の主送信ボタン(主塗り `--accent`)」)。面ごとに 1 つの規則はそのまま ── 数は面の数(左の列 + 中央 + 追記欄)。
   * ⚠ 画面に出ていない物は数えない(編集中は追記欄のカードが畳まれ、送信は見えない)。
   */
  it('🔴 画面ぜんぶで、主の操作は面の数(左の列 + 中央 + 追記欄)を超えない', () => {
    const { root, d } = mount();
    const count = (): number =>
      [...root.querySelectorAll('button[data-pkc-variant=primary]')].filter((b) => b.closest('[hidden],[inert]') === null).length;
    expect(primariesIn(root, 'append'), '追記欄の主は送信 1 つ').toEqual(['append-entry']);
    expect(count(), '読んでいるとき、主が多すぎる').toBe(3);
    d.dispatch({ type: 'START_EDIT' });
    // 編集中は中央の「保存」だけ(左の「+ ノート」は押せないので濃さを外す。追記欄のカードは畳まれる)
    expect(count(), '編集中、主が多すぎる').toBe(1);
  });

  /**
   * 🔴 **1 件も無い一覧でも、主は 1 つだけ**(着地前レビュー・実装 4)。
   * ⚠ `empty-start.ts` に **2 つ目の `create-entry`**(「+ ノートを作る」)が在る ──
   *   そこにも印を付けると**左の列に濃い物が 2 つ**並ぶ。付けない側に決めたので、
   *   決めたことをここで留める(留めないと、次に読む人が「改善」として入れる)。
   */
  it('🔴 1 件も無い一覧でも、主は「+ ノート」1 つだけ', () => {
    const { root } = mount([]);
    // 前提:空の案内が出ている(出ていなければ何も判定していない)
    // ⚠ **`[data-pkc-archetype]` で探さない** ── 帯の「+ ノート」も同じ属性を持つので、
    //    空の案内が 1 度も出なくても前提が通ってしまう(1 稿目でそう外した)
    expect(
      root.querySelector('[data-pkc-region="sidebar"] [data-pkc-field="empty-start-create"]'),
      '前提が崩れている: 空の一覧の「+ ノートを作る」が出ていない',
    ).not.toBeNull();
    expect(primariesIn(root, 'sidebar')).toEqual(['create-entry']);
  });

  it('🔴 印を付ける口は markPrimary だけ(属性を直に書かない)', () => {
    const bad: string[] = [];
    for (const file of walk('src')) {
      if (file.endsWith(join('ui', 'render', 'icons.ts'))) continue;
      const text = readFileSync(file, 'utf-8');
      // ⚠ コメントの中の言及は拾わない ── 実行する行だけを見る
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      if (/data-pkc-variant['"`]?\s*[,:=]\s*['"`]?primary/.test(code)) bad.push(file);
    }
    expect(bad, '印を直に書いている file がある(全数検査が数え落とす)').toEqual([]);
    // ⚠ 空振り防止 ── icons.ts の側には在ること
    expect(
      readFileSync('src/adapter/ui/render/icons.ts', 'utf-8'),
      '印の定義が icons.ts から消えた',
    ).toContain("'data-pkc-variant'");
  });
});

/**
 * 🔴 **ボタンの 4 型の見た目の定義**(#1982 段 1)。happy-dom は CSS を組まないので、原文を構文で読む
 * (実ブラウザで測る側は `tests/smoke/primary-action.smoke.spec.ts`)。
 */
describe('ボタンの 4 型(data-pkc-variant)の CSS', () => {
  const css = withoutMedia(stripComments(readFileSync('src/styles/app.css', 'utf-8')));
  const one = (sel: string): string => {
    const hit = blocksFor(css, sel);
    expect(hit.length, `${sel} の規則が無い`).toBe(1);
    return hit[0]!;
  };

  it('🔴 主は --accent 地 + --accent-fg 字(--fg 反転へ戻っていない)。図案の色相も --accent-fg と混ぜる', () => {
    const base = one("button[data-pkc-variant='primary']");
    expect(base).toMatch(decl('background', 'var\\(--accent\\)'));
    expect(base).toMatch(decl('color', 'var\\(--accent-fg\\)'));
    expect(one("button[data-pkc-variant='primary']:hover:not(:disabled)")).toMatch(decl('color', 'var\\(--accent-fg\\)'));
    const icon = one("button[data-pkc-variant='primary'] [data-pkc-icon]");
    // 🔴 図案の線・下地は --accent-fg そのもの(色相の混色で緑に溶けた退行を捕まえる)
    expect(icon).toMatch(decl('--pkc-icon-line', 'var\\(--accent-fg\\)'));
    expect(icon).toMatch(decl('--pkc-icon-underlay', 'var\\(--accent-fg\\)'));
    expect(icon).not.toContain('--pkc-icon-hue');
  });

  it('🔴 危険は --danger の字 + 薄い赤の地、乗せると --danger 地 + --surface 字。ゴースト = 透明', () => {
    expect(one("button[data-pkc-variant='danger']")).toMatch(decl('color', 'var\\(--danger\\)'));
    expect(one("button[data-pkc-variant='danger']")).toContain('color-mix(in srgb, var(--danger) 10%, transparent)');
    const hover = one("button[data-pkc-variant='danger']:hover:not(:disabled)");
    expect(hover).toMatch(decl('background', 'var\\(--danger\\)'));
    expect(hover).toMatch(decl('color', 'var\\(--surface\\)'));
    // 🔴 地を持たないのは**図案だけのボタン**(`data-pkc-icon-only`。型に依らない)に限る(#1982 ①)。字のあるゴースト(「この値を消す」「残さずにやめる」)は標準の地を受ける
    const iconOnly = one(':where(button)[data-pkc-icon-only]');
    expect(iconOnly).toMatch(decl('background', 'transparent'));
    expect(iconOnly).toMatch(decl('border-color', 'transparent'));
    expect(blocksFor(css, "button[data-pkc-variant='ghost']"), '字のあるゴーストの地を消す素の規則が戻っている').toEqual([]);
  });

  it('🔴 標準は枠の無い薄い地 + 地と字の遷移(--dur-fast)', () => {
    const b = blocksFor(css, 'button').find((x) => x.includes('--row-h'))!;
    expect(b, '標準の button の規則が見つからない').toBeDefined();
    expect(b).toContain('color-mix(in srgb, var(--fg) 6%, transparent)');
    expect(b).toMatch(/border:\s*1px solid var\(--hairline\)/); // 質の悪い液晶向けの薄い輪郭(枠を消す型は各規則が外す)
    expect(b).toContain('var(--dur-fast)');
  });
});
/**
 * 🔴 **編集中の「+ ノート」は、押せない見た目になり、理由を言う**(#761)。
 *
 * ## 直す前に起きていたこと
 *
 * `CREATE_ENTRY` は `phase !== 'ready'` を **`events: []` で黙って捨てる**。
 * だから編集中の「+ ノート」は **1 ドットも動かず、断り文も出なかった** ──
 * `Ctrl+N` も同じボタンを押しに行くので、鍵も**完全に無音**だった。
 *
 * ## 🔑 観測点を 3 つに分けた(1 つでは足りない)
 *
 * | 見るもの | 落ちないと何を見逃すか |
 * |---|---|
 * | `disabled` | 見た目で押せないと分からない(#715 の規律の外に落ちる) |
 * | 説明(`title`)の中の理由 | hover と「操作を名前で探す」に理由が届かない |
 * | **鍵で撃ったときの 1 行** | 🔴 **鍵は見た目を持たない** ── ここだけが無音のまま残る |
 *
 * ⚠ **「ノートが増えない」だけを見ても意味が無い** ── 直す前も増えなかった
 *   (issue #761 がそう書いている)。**理由の側**が、この検査の本体である。
 *
 * ## ⚠ ここが見ているのは「鍵がボタンまで届いたとき」だけである
 *
 * 実ブラウザで測って分かったこと(2026-09-08):**本文を打っている最中の
 * `Ctrl+N` は、もっと手前の門で止まる** ── 文字を打つ欄に焦点があるときは
 * 全域の鍵を通さない(`typing` の判定)。⚠ そこは「打っている途中に別のノートへ
 * 飛ばない」ための**意図的な門**で、#761 が直す所ではない(マニュアルにも
 * 前からそう書いてある)。
 * 🔑 だから下の検査は `runGlobalCommand` を**直に**呼ぶ ── 鍵の配線そのものは
 *   `tests/smoke/primary-action.smoke.spec.ts` が、焦点を欄の外へ出してから見る。
 */
describe('編集中の「+ ノート」は理由を言う(#761)', () => {
  /** 左の列の「+ ノート」。⚠ 無ければ前提が崩れている。 */
  function createBtn(root: HTMLElement): HTMLButtonElement {
    const b = root.querySelector<HTMLButtonElement>('[data-pkc-field="create-run"]');
    if (b === null) throw new Error('前提が崩れている: 「+ ノート」が無い');
    return b;
  }

  it('🔴 読んでいる間は押せる(空振り防止の対照群)', () => {
    const { root, d } = mount();
    const b = createBtn(root);
    expect(b.disabled, '読んでいるのに押せない').toBe(false);
    expect(b.getAttribute('data-pkc-blocked'), '押せるのに理由が付いている').toBeNull();
    expect(b.title, '押せるのに説明へ理由が混ざっている').not.toContain('編集中');
    // 🔑 **実際に増える**ことまで見る ── 増えないなら、下の「増えない」は自明になる
    const before = d.getState().entryMetas.size;
    d.dispatch({ type: 'CREATE_ENTRY', archetype: 'text', lid: 'n9', title: '新規' });
    expect(d.getState().entryMetas.size, '押せる状態なのに増えない(台が壊れている)').toBe(
      before + 1,
    );
  });

  /**
   * 🔴 **編集を終えたら、全部戻る**(2026-09-08、着地前レビューが 3 変異で突いた)。
   *
   * ⚠ 直す前、この describe の 5 件は**どれも editing で終わっていた** ── だから
   *   「外す側」を壊す変異が全部生き延びる:
   *   ① `setBlocked` の `removeAttribute` を落とす → **押せるボタンが永久に
   *      「押せません」と言い続ける**(#761 の逆)
   *   ② `disabled` を `true` にしかしない → **そのタブでは二度と作れない**
   *   ⚠ ②を殺していたのは `layout.smoke` の偶然だけで、
   *      「その変異が殺されるはずの 1 spec に絞る」規律で回すと SURVIVED になる。
   * 🔑 同じ機構の情報ペイン側は既に「編集を終えれば消える(片道にしない)」を
   *   持っている(`inspector-editing-locks.test.ts`)── 左の列だけ落ちていた。
   */
  it('🔴 編集を終えると、押せる形へ戻る(片道にしない)', () => {
    const { root, d } = mount();
    d.dispatch({ type: 'START_EDIT' });
    const b = createBtn(root);
    expect(b.disabled, '前提が崩れている: 編集中なのに押せる').toBe(true);
    d.dispatch({ type: 'CANCEL_EDIT' });
    expect(b.disabled, '編集を終えたのに押せない形のまま').toBe(false);
    expect(b.getAttribute('data-pkc-blocked'), '編集を終えたのに理由が残っている').toBeNull();
    expect(b.title, '説明に「編集中」が残っている').not.toContain('編集中');
    // 🔑 **実際に作れる**ところまで見る ── 見た目だけ戻って口が死んでいたら同じことである
    const before = d.getState().entryMetas.size;
    d.dispatch({ type: 'CREATE_ENTRY', archetype: 'text', lid: 'n8', title: '戻った' });
    expect(d.getState().entryMetas.size, '戻ったのに作れない').toBe(before + 1);
  });

  it('🔴 編集中は押せない見た目になり、説明に理由が入る', () => {
    const { root, d } = mount();
    d.dispatch({ type: 'START_EDIT' });
    const b = createBtn(root);
    expect(b.disabled, '編集中なのに押せる見た目のまま').toBe(true);
    const why = b.getAttribute('data-pkc-blocked');
    expect(why, '押せないのに理由を持っていない').not.toBeNull();
    expect(why, '理由が編集中の話になっていない').toContain('編集中');
    // ⚠ 出口も言う ── 「使えません」だけだと、user はどこを押せばよいか分からない
    expect(why, '出口(保存 / キャンセル)を言っていない').toContain('保存');
    expect(b.title, '説明に理由が出ていない(hover と「操作を探す」が読む所)').toContain(why!);
  });

  /**
   * 🔴 **割当を変えても理由が消えない**(#761)。
   *
   * ⚠ 説明は `applyShortcutHints` が**割当の変更のたびに組み直す** ── 理由を
   *   知らないまま土台だけ書き戻すと、`Ctrl+N` を割り当て直した瞬間に
   *   **理由だけが静かに消える**(画面は「押せない」のに、なぜかは読めない)。
   * 🔑 だから理由はボタンの属性に置き、組み立ての 1 本が毎回読む。
   */
  it('🔴 説明を組み直しても、理由は残る', () => {
    const { root, d } = mount();
    d.dispatch({ type: 'START_EDIT' });
    const b = createBtn(root);
    const why = b.getAttribute('data-pkc-blocked');
    expect(why, '前提が崩れている: 理由が付いていない').not.toBeNull();
    // ⚠ 空振り防止 ── 組み直しが 1 件も当たっていないなら、この検査は何も見ていない
    expect(applyShortcutHints(root), '説明を 1 つも組み直していない').toBeGreaterThan(0);
    expect(b.title, '組み直したら理由が消えた').toContain(why!);
  });

  it('🔴 編集中に鍵で撃つと、ノートは増えず、画面に理由が 1 行出る', () => {
    const { root, d } = mount();
    d.dispatch({ type: 'START_EDIT' });
    const before = d.getState().entryMetas.size;
    const said: string[] = [];
    let prevented = 0;
    const ran = runGlobalCommand(
      'create-entry',
      root,
      d,
      appKeymap,
      () => {
        prevented += 1;
      },
      (t) => said.push(t),
    );
    expect(ran, '鍵の受け手が拾っていない').toBe(true);
    expect(prevented, 'ブラウザの既定を止めていない').toBe(1);
    expect(d.getState().entryMetas.size, '編集中なのにノートが増えた').toBe(before);
    // 🔴 **ここが本体** ── 直す前はここが 0 行だった
    expect(said, '鍵で撃ったのに理由が 1 行も出ない').toHaveLength(1);
    expect(said[0], '出た字が理由になっていない').toContain('編集中');
  });

  /**
   * 🔴 **「押せない理由」を言う 2 つの面が、全 phase で同じ字を出す**
   *   (2026-09-08、着地前レビュー)。
   *
   * ⚠ #761 の commit は「使い分けを 1 か所へ寄せた」と書いたが、寄せたのは
   *   **定数だけ**で、`inspector.ts` に**同じ三項の 2 本目**が残っていた。
   *   直したので、二度と分かれないように門を置く。
   * 🔑 **両辺が同じ関数を呼ぶ形にしない**(CLAUDE.md §7 の警告)──
   *   左の列は `data-pkc-blocked`(属性)から、帯は DOM の字から読む。
   *   ⚠ どちらも `blockedActionNote` を呼び直すと、寄せ忘れを検出できない。
   * ⚠ **空振り防止**:`editing` 以外でも字が出ること自体は主張しない
   *   (`ready` は null が正しい)── 見るのは**両辺が一致すること**である。
   */
  it('🔴 左の列と情報ペインの帯は、どの phase でも同じ理由を言う', () => {
    // ⚠ phase は**その phase へ行く実際の道**で作る(直に代入する口は無い)
    const drive: readonly [string, (d: Dispatcher) => void][] = [
      ['ready', () => {}],
      ['editing', (d) => d.dispatch({ type: 'START_EDIT' })],
      [
        // ⚠ error phase は「守るべき未達 commit が在る」ときだけ立つ ── その順で作る
        'error',
        (d) => {
          d.dispatch({ type: 'START_EDIT' });
          d.dispatch({ type: 'UPDATE_OPEN_BODY', body: '本文 2\n' });
          d.dispatch({ type: 'COMMIT_EDIT' });
          d.dispatch({ type: 'SYS_ERROR', error: 'disk' });
        },
      ],
    ];
    let spoke = 0;
    for (const [phase, go] of drive) {
      const { root, d } = mount();
      go(d);
      expect(d.getState().phase, `台が ${phase} になっていない`).toBe(phase);
      const left = createBtn(root).getAttribute('data-pkc-blocked') ?? '';
      const band = root.querySelector('[data-pkc-field="inspector-editing-note"]');
      const said = band?.textContent ?? '';
      expect(said, `${phase} で左の列と帯の理由が食い違っている`).toBe(left);
      if (left !== '') spoke += 1;
      root.remove();
    }
    // 🔑 空振り防止 ── 1 つも理由が出ない台なら、上の一致は自明である
    expect(spoke, '全 phase で理由が空(台が何も言っていない)').toBeGreaterThan(0);
  });

  /**
   * 🔴 **同じ帯で黙って死んでいた「今日」も、同じ字で断る**(#791 ①。
   *   user 裁定 2026-09-08「『今日』も薄くする」)。
   *
   * ⚠ 直す前は「+ ノート」だけが薄くなり、その**1 つ右**の「今日」は濃いまま
   *   押せそうに見えて、押しても何も起きなかった ── #761 で「薄い = 押せない」を
   *   教えたぶん、隣がその規則を裏切ると**直す前より悪い**。
   */
  it('🔴 編集中は「今日」も薄くなり、同じ理由を言う', () => {
    const { root, d } = mount();
    const today = root.querySelector<HTMLButtonElement>('[data-pkc-field="open-today"]');
    if (today === null) throw new Error('前提が崩れている: 「今日」が無い');
    expect(today.disabled, '読んでいるのに押せない').toBe(false);

    d.dispatch({ type: 'START_EDIT' });
    expect(today.disabled, '編集中なのに押せる見た目のまま').toBe(true);
    expect(today.getAttribute('data-pkc-blocked'), '理由を持っていない').toBe(
      createBtn(root).getAttribute('data-pkc-blocked'),
    );

    d.dispatch({ type: 'CANCEL_EDIT' });
    expect(today.disabled, '編集を終えたのに押せない形のまま').toBe(false);
    expect(today.getAttribute('data-pkc-blocked'), '理由が残っている').toBeNull();
  });

  /**
   * 🔴 **指で触る端末にも、なぜ薄いのかを届ける**(#791 ③、2026-09-08)。
   *
   * ⚠ `setBlocked` が置く理由の受け取り口は **hover(`title`)と鍵**の 2 つで、
   *   触る端末には**どちらも無い** ── 薄いことは見えるのに、**なぜ薄いのかが
   *   一生分からない**(`disabled` は焦点も取れないので読み上げからも消える)。
   * 🔑 字は `blockedActionNote` の**同じ 1 か所**から採る ── 鍵・パレット・
   *   情報ペインと 1 文字も違わないことを、ここで**等値**で見る(§7)。
   * ⚠ **出し分けは CSS が持つ**(`@media (hover: none) and (pointer: coarse)`)ので、
   *   ここでは「字が入っているか / 畳まれているか」だけを見る。
   */
  it('🔴 編集中は、帯に押せない理由の 1 行が出る(#791 ③)', () => {
    const { root, d } = mount();
    const note = root.querySelector<HTMLElement>('[data-pkc-field="create-blocked-note"]');
    if (note === null) throw new Error('前提が崩れている: 理由の行が無い');
    expect(note.hidden, '読んでいるのに理由が出ている').toBe(true);
    expect(note.textContent, '読んでいるのに字が入っている').toBe('');

    d.dispatch({ type: 'START_EDIT' });
    expect(note.hidden, '編集中なのに理由が畳まれたまま').toBe(false);
    // 🔑 **ボタンが持つ理由と 1 文字も違わない**(字を 2 か所で持たない)
    expect(note.textContent, 'ボタンと違う字を出している').toBe(
      createBtn(root).getAttribute('data-pkc-blocked'),
    );

    d.dispatch({ type: 'CANCEL_EDIT' });
    expect(note.hidden, '編集を終えたのに理由が残っている').toBe(true);
    expect(note.textContent, '編集を終えたのに字が残っている').toBe('');
  });

  /**
   * 🔴 **名指しの一覧が広すぎないこと**(#791)。
   * ⚠ 同じ帯の 添付 / 録音 / 画面 / 計る は**編集中でも動く**(預かる)ので、
   *   薄くすると**嘘になる** ── 「帯のボタン全部」で実装したら、ここが落ちる。
   */
  it('🔴 編集中でも動くボタン(添付・録音・画面・計る)は薄くしない', () => {
    const { root, d } = mount();
    d.dispatch({ type: 'START_EDIT' });
    /*
     * ⚠ **「添付」だけ `data-pkc-field` を持たない**(`data-pkc-action` のみ)──
     *   1 稿目は 4 つとも field で引いて **3 つしか見つかっていなかった**のに、
     *   下限が `> 1` だったので**素通りした**(smoke が実ブラウザで拾った)。
     * 🔑 下限は**数え上げた数そのもの**にする ── 1 つ名前が変わったら落ちる
     *   (CLAUDE.md §1「空振り防止は、満たされない条件で書く」)。
     */
    const alive = [
      '[data-pkc-action="attach-file"]',
      '[data-pkc-field="start-audio-capture"]',
      '[data-pkc-field="start-screen-capture"]',
      '[data-pkc-field="start-timer"]',
    ];
    const found = alive
      .map((sel) => root.querySelector<HTMLButtonElement>(sel))
      .filter((el): el is HTMLButtonElement => el !== null);
    expect(found.length, '対照群のボタンが欠けている(名前が変わった?)').toBe(alive.length);
    for (const el of found) {
      const name = el.dataset['pkcField'] ?? el.dataset['pkcAction'] ?? '?';
      expect(el.disabled, `編集中でも動くはずの ${name} が薄くなった`).toBe(false);
      expect(el.getAttribute('data-pkc-blocked'), '理由が付いている').toBeNull();
    }
  });

  /**
   * 🔴 **▼ の合成メニューの複製も同じ字で断る**(#1054 段②-2)。
   *
   * ⚠ 直す前は帯のタイル(「今日」/ 種類を選ぶ本体)だけを薄くしており、
   *   **同じ action を持つメニューの複製**(`menuToday` / 種類の一覧)は
   *   濃いまま押せそうに見えて、押しても何も起きなかった(§7「同じ問いに
   *   答える口が 2 つあると、片方だけ壊しても届かない」の実例)。
   * 🔑 対照群は**道具の複製**(添付・録音・画面・計る)── あちらは編集中でも動くので、
   *   薄くなっていたら「帯ごと薄くする」実装に戻っている。
   */
  it('🔴 ▼ メニューの「種類」「今日」も薄くなり、道具の複製は動く(#1054 段②-2)', () => {
    const { root, d } = mount();
    bindActions(root, d);
    const pick = root.querySelector<HTMLButtonElement>(
      '[data-pkc-region="create-menu"] [data-pkc-action="pick-create-kind"]',
    );
    const today = root.querySelector<HTMLButtonElement>(
      '[data-pkc-region="create-menu"] [data-pkc-action="open-today-as"]',
    );
    const attach = root.querySelector<HTMLButtonElement>(
      '[data-pkc-region="create-menu"] [data-pkc-action="attach-file"]',
    );
    if (pick === null || today === null || attach === null)
      throw new Error('前提が崩れている: メニューの複製が無い');
    expect(pick.disabled, '読んでいるのに押せない').toBe(false);
    expect(today.disabled, '読んでいるのに押せない').toBe(false);

    const before = d.getState().entryMetas.size;
    d.dispatch({ type: 'START_EDIT' });
    expect(pick.disabled, '編集中なのに押せる見た目のまま(種類)').toBe(true);
    expect(today.disabled, '編集中なのに押せる見た目のまま(今日)').toBe(true);
    expect(pick.getAttribute('data-pkc-blocked'), '理由を持っていない(種類)').toBe(
      createBtn(root).getAttribute('data-pkc-blocked'),
    );
    expect(today.getAttribute('data-pkc-blocked'), '理由を持っていない(今日)').toBe(
      createBtn(root).getAttribute('data-pkc-blocked'),
    );
    /**
     * 🔴 **乗せたときの説明にも理由が出る**(#1054 段②-3。着地前レビュー)。
     * ⚠ 直す前は `data-pkc-blocked` だけ付いて `title` は素のまま ── 薄いのに、
     *   乗せても「なぜ押せないか」が出なかった(`setBlocked` は `HINT_BASE` の無い物に
     *   理由を書かない)。🔑 理由の字は `data-pkc-blocked` と同じ物を 1 か所から引く。
     */
    const why = createBtn(root).getAttribute('data-pkc-blocked');
    expect(why, '前提: 「+ ノート」に理由が付いていない').toBeTruthy();
    expect(pick.title, '乗せたときの説明に理由が出ない(種類)').toContain(why!);
    expect(today.title, '乗せたときの説明に理由が出ない(今日)').toContain(why!);
    // ⚠ 対照群 ── 道具の複製(添付)は編集中でも動く
    expect(attach.disabled, '編集中でも使える「添付」まで薄くなった').toBe(false);
    expect(attach.getAttribute('data-pkc-blocked'), '理由が付いている(添付)').toBeNull();

    // 🔑 押しても何も起きない(disabled は click を配送しない ── 実ブラウザと同じ)
    pick.click();
    today.click();
    expect(d.getState().entryMetas.size, '編集中なのに増えている').toBe(before);

    d.dispatch({ type: 'CANCEL_EDIT' });
    expect(pick.disabled, '編集を終えたのに押せない形のまま(種類)').toBe(false);
    expect(today.disabled, '編集を終えたのに押せない形のまま(今日)').toBe(false);
    // ⚠ 理由は編集を終えたら消える(残ると、押せるのに「押せない」と言い続ける)
    expect(pick.title, '編集を終えても理由が残っている(種類)').not.toContain(why!);
    expect(today.title, '編集を終えても理由が残っている(今日)').not.toContain(why!);
  });

  /**
   * 🔴 **`Home` は押せる先頭の項目まで飛ぶ**(#1054 段②-2)。
   *
   * ⚠ 直す前は `button` を全部拾っていたので、`Home` は**常に DOM の先頭**
   *   (種類の 1 つ目 = 編集中は disabled)へ焦点を送っていた ── そこで
   *   `Enter` を押しても無反応で、user は「壊れた」と読む。
   * 🔑 メニューの先頭は「種類」6 個 + 「今日」= 全部 disabled なので、
   *   直す前は**この検査が確実に踏む**(たまたま隣り合わせでは踏めない形にした)。
   */
  it('🔴 編集中、▼ メニューの `Home` は押せる項目まで飛ぶ(#1054 段②-2)', () => {
    const { root, d } = mount();
    bindActions(root, d);
    d.dispatch({ type: 'START_EDIT' });
    const menu = root.querySelector<HTMLElement>('[data-pkc-region="create-menu"]');
    if (menu === null) throw new Error('前提が崩れている: メニューが無い');
    menu.hidden = false;
    const timer = root.querySelector<HTMLButtonElement>(
      '[data-pkc-region="create-menu"] [data-pkc-action="start-timer"]',
    );
    if (timer === null) throw new Error('前提が崩れている: 計るの複製が無い');
    timer.focus();
    expect(root.ownerDocument.activeElement, '前提が崩れている: 焦点が当たっていない').toBe(
      timer,
    );
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    const focused = root.ownerDocument.activeElement as HTMLButtonElement | null;
    expect(focused?.disabled, '押せない項目(種類・今日)に焦点が止まった').toBe(false);
    expect(focused?.getAttribute('data-pkc-action'), '飛んだ先が違う').toBe('attach-file');
  });

  /**
   * 🔴 **1 件も無い一覧の「+ ノートを作る」も同じ**(#791 ②)。
   *
   * ⚠ **レビューが挙げた条件(`phase === 'error'`)は到達しなかった** ── 測って分かった:
   *   `error` も `editing` も**開いている本文が要る**ので、その本文のノートが
   *   `entryMetas` に居る = **一覧は空にならない**。
   * 🔑 実際に重なるのは **`initializing`**(起動して一覧が届くまで)だった ──
   *   実測:`box=true / disabled=true`(直す前は `disabled=false`)。
   *   ⚠ CLAUDE.md「到達しない条件は書かない」── 条件を測らずに写すと、
   *   **一度も通らない test** を足すことになる。
   * ⚠ これは描き直されるたびに**別の要素**なので、構築時に掴む形では守れない
   *   (1 稿目は理由を添える処理が **list の render より前**に在り、古い要素に付いていた)。
   */
  it('🔴 1 件も無い一覧の「作る」も、読み込み中は理由を言う', () => {
    const root = document.createElement('div');
    root.setAttribute('data-pkc-slot', 'root');
    document.body.append(root);
    const d = new Dispatcher();
    const regions = buildShell(root);
    const browse = new BrowseRouter(regions.sidebar, regions.browseHost);
    d.onState((s) => browse.render(s, 'filer'));
    // ⚠ **まだ SYS_BOOTED を撃たない** ── そこが `initializing` の唯一の窓である
    d.dispatch({ type: 'OP_FAILED', error: 'probe' }); // phase を動かさずに 1 度描かせる
    expect(d.getState().phase, '前提が崩れている').toBe('initializing');
    const box = root.querySelector<HTMLButtonElement>('[data-pkc-field="empty-start-create"]');
    if (box === null) throw new Error('前提が崩れている: 1 件も無い一覧の「作る」が無い');
    expect(box.disabled, '読み込み中なのに押せる見た目のまま').toBe(true);
    expect(box.getAttribute('data-pkc-blocked'), '理由を持っていない').toContain('読み込み中');

    // 🔑 対照群 ── 一覧が届いたら押せる形へ戻る(戻らなければ、上は「いつも薄い」)
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [], relations: [] });
    const after = root.querySelector<HTMLButtonElement>('[data-pkc-field="empty-start-create"]');
    expect(after?.disabled, '届いたのに押せない形のまま').toBe(false);
    expect(after?.getAttribute('data-pkc-blocked'), '理由が残っている').toBeNull();
    root.remove();
  });

  it('⚠ 戻る・進むは、押せないあいだ hover に理由を持つが、鍵で撃っても黙る(#761 の連打 / #1087 L4)', () => {
    /**
     * 🔑 #1087 L4 で、押せない理由(`keymap.ts` の `whyNot`)を hover に出すようにした。
     * ⚠ ただし鍵では黙る(#761):履歴が無いときの `Alt+←` まで喋ると、連打で字が出続ける。
     */
    const { root, d } = mount([meta('n1', 'あ'), meta('n2', 'い')]);
    const back = root.querySelector<HTMLButtonElement>('button[data-pkc-action="nav-back"]');
    expect(back, '前提が崩れている: 戻るボタンが無い').not.toBeNull();
    expect(back!.disabled, '前提が崩れている: 履歴が無いのに押せる').toBe(true);
    expect(back!.getAttribute('data-pkc-blocked')).toBe('戻る先がありません');
    const said: string[] = [];
    runGlobalCommand('nav-back', root, d, appKeymap, () => {}, (t) => said.push(t));
    expect(back!.title, 'hover に理由が無い').toContain('戻る先がありません');
    expect(said, '連打で字が出続ける形に戻った').toEqual([]);
    // 対照群: 履歴ができたら理由は消え、鍵で撃っても何も言わない
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'n2' });
    expect(back!.disabled).toBe(false);
    expect(back!.getAttribute('data-pkc-blocked'), '押せるのに理由が残っている').toBeNull();
    const said2: string[] = [];
    runGlobalCommand('nav-back', root, d, appKeymap, () => {}, (t) => said2.push(t));
    expect(said2).toEqual([]);
  });
});

/**
 * 🔴 **出し分けは CSS が持つ**(#791 ③、2026-09-08)。
 *
 * ⚠ 描く側(`browse.ts`)は端末を見ない ── 見ると判定が 2 か所になる(§7)。
 *   だから「マウスの端末では出ない / 指で触る端末では出る」は**ここでしか守れない**。
 * ⚠ **注釈を剥いでから見る** ── 自分の解説文が検査を満たす(CLAUDE.md §1 に 5 回の記録)。
 */
describe('押せない理由の 1 行は、指で触る端末にだけ出る(#791 ③)', () => {
  const bare = (): string => stripComments(readFileSync('src/styles/app.css', 'utf-8'));
  const SEL = '.pkc-create-blocked-note';

  it('🔴 既定は畳んであり、触る端末の中でだけ開く', () => {
    const text = bare();
    const base = blocksFor(text, SEL);
    // 空振り防止 ── 規則が 1 つも無ければ、この検査は何も見ていない
    expect(base, '既定の規則が無い(この検査は何も見ていない)').not.toHaveLength(0);
    expect(base.join('\n'), 'マウスの端末でも出てしまう').toMatch(decl('display', 'none'));

    const touch = mediaBlock(text, '(hover: none) and (pointer: coarse)').body;
    const inTouch = blocksFor(touch, SEL);
    expect(inTouch, '触る端末でも出ない(理由がどこにも届かない)').not.toHaveLength(0);
    expect(inTouch.join('\n'), '触る端末で開いていない').toMatch(decl('display', 'block'));
  });

  /**
   * ⚠ **対照群** ── 「触る端末の中に在る」だけでは、
   *   `@media` の外にも `display: block` を書いた実装と区別が付かない。
   * 🔑 だから**外側には `block` が無い**ことも見る。
   */
  it('⚠ 対照群 ── @media の外で開いていない', () => {
    const text = bare();
    const at = mediaBlock(text, '(hover: none) and (pointer: coarse)').at;
    const outside = text.slice(0, at) + text.slice(at + mediaBlock(text, '(hover: none) and (pointer: coarse)').body.length);
    for (const b of blocksFor(outside, SEL))
      expect(b, '@media の外で開いている').not.toMatch(decl('display', 'block'));
  });
});
