/** @vitest-environment happy-dom */
/**
 * P8 段⑥ の end-to-end: **書式パネル**。
 *
 * > user 指摘 2026-08-03「**書式設定系のパネルも必要 / 何もかも足りない /
 * > ログの追記機構とテキストエントリの追記機構も無い**」
 *
 * 🔴 規則そのもの(`applyFormat`)は `tests/features/text-ops.test.ts`
 * が見ている。**ここが見るのは繋がり**である ── 押した所から textarea を見つけ、
 * 書き戻し、state と画面(プレビュー)が追いつくか。
 *
 * ⚠ 観測点を textarea の `value` だけにしない ── それだと「書き戻したが state に
 * 届いていない」実装が緑で通り、**保存すると書式が消える**。
 */
import { readFileSync } from 'node:fs';
import { visibleBarItems, menuBarItems, moreBarItems } from '../../src/features/markdown/format-bar-layout';
import { stubStamps } from '../helpers/store-stamps';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import type { EntryUpsert } from '../../src/adapter/platform/storage/schema';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { applyFormatTo, bindActions, type BinderServices } from '../../src/adapter/ui/actions/binder';
import {
  BAR_FORMAT_OPS,
  DIAGRAM_CHOICES,
  DIAGRAM_TEMPLATES,
  FORMAT_OPS,
  MERMAID_BLOCK,
  applyFormat,
  insertBlock,
  CALLOUT_CHOICES,
} from '../../src/features/markdown/text-ops';
import { BUILTIN_SNIPPET_OPS } from '../../src/features/snippet/snippet-menu';
import { CHART_DIAGRAM_CHOICE } from '../../src/features/dataflow/table-to-chart';
import { stubRevisionOps } from '../helpers/revision-stub';
import { resetAppDialogForTest } from '../../src/adapter/ui/render/app-dialog';
import { answerDialog, openDialog } from './dialog-helper';
import { DATE_SHORTCUTS, shortcutDate } from '../../src/features/schedule/date-shortcuts';
import { TILE_ICON_CHOICES } from '../../src/features/icon/tile-icons';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';
import { readLineDate } from '../../src/features/schedule/line-date';

function meta(lid: string, archetype = 'text'): EntryMeta {
  return {
    lid,
    title: 't-' + lid,
    archetype,
    createdAt: null,
    updatedAt: null,
    entryOrder: 1,
    status: null,
    date: null,
    archived: false,
    bodyChars: null,
  };
}

async function tick(ms = 10): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/**
 * 🔴 **test ごとに結んだ物を外す**(負荷時に 5000ms の時間切れが出ていた原因)。
 *
 * かつて `setup()` は root を body に置き去り、`bindActions` / `DetailRenderer` の
 * document への購読(`selectionchange` 等)も外さなかった。test を重ねるほど、
 * 1 回の `setSelectionRange` / click が**それまでの全 test の画面**を起こし、
 * ファイル末尾の test は単独 59ms → 通しで 2.8s(負荷時は 5s の時間切れ)になっていた。
 */
const teardowns: (() => void)[] = [];
afterEach(() => {
  // 張った逆順に外す(root を外すのは購読をすべて解いた後)
  while (teardowns.length > 0) teardowns.pop()!();
});

function setup(
  metas: EntryMeta[],
  bodies: Record<string, string>,
  services: BinderServices = {},
) {
  const root = document.createElement('div');
  document.body.append(root);
  const d = new Dispatcher();
  const regions = buildShell(root);
  // ⚠ onBodyChange は main.ts と同じ配線(live の確定を state へ写す)
  const detail = new DetailRenderer(regions.detail, null, undefined, (body) =>
    d.dispatch({ type: 'UPDATE_OPEN_BODY', body }),
  );
  const offState = d.onState((s) => detail.render(s));
  const unbind = bindActions(root, d, services);
  const persisted: EntryUpsert[] = [];
  const effects = connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async (lid) => bodies[lid] ?? null,
    deleteEntry: async () => {},
    setEntryParent: async () => {},
    /**
     * ⚠ **題名だけの口**(#178)── 本物は本文に触らない。
     *   だから fake も本文を持たない(触らないものは持たない)。
     */
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () =>
      Promise.reject(new Error('この test では添付の差し替えを使わない')),
    reorderEntry: async () => stubStamps(),
    persistEntry: async (e) => {
      persisted.push(e);
      return stubStamps();
    },
  });
  teardowns.push(() => root.remove(), () => detail.dispose(), offState, unbind, effects);
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas, relations: [] });
  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s);
  return { root, d, persisted, q };
}

/** 選択して書式ボタンを押す(実 UI と同じ順序 ── 選択は押す前に決まっている)。 */
function press(
  q: <T extends HTMLElement>(s: string) => T | null,
  op: string,
  range?: [number, number],
): HTMLTextAreaElement {
  const ta = q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
  if (range) ta.setSelectionRange(range[0], range[1]);
  q(`[data-pkc-format="${op}"]`)!.click();
  return ta;
}

describe('書式パネル(P8 段⑥)', () => {
  // 2026-08-14(#104 第 2 弾): 既定は live ── この describe は split の面
  // (editor-body)で測るので、設定で split を明示する
  beforeEach(() => {
    localStorage.setItem('pkc3.editor-mode', 'split');
  });

  it('🔴 押すと本文・state・プレビューが**そろって**変わる', async () => {
    const { d, q } = setup([meta('a')], { a: '強調したい' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();

    const ta = press(q, 'bold', [0, 2]);
    // ① 本文
    expect(ta.value).toBe('**強調**したい');
    // ② 🔴 state ── ここが繋がっていないと**保存した瞬間に書式が消える**
    expect(d.getState().openBody?.body).toBe('**強調**したい');
    // ③ 選択は中身のまま(続けて斜体を押せる)
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([2, 4]);
    // ④ プレビュー(rAF 1 枚ぶん待つ)
    await tick(30);
    expect(q('[data-pkc-region="editor-preview"]')!.querySelector('strong')?.textContent).toBe(
      '強調',
    );
  });

  /**
   * 🔴 **区切りの無い文章を選んで「表」を押したら、1 列の表にして、そう言う**(#950 ③)。
   *
   * ⚠ 見るのは「押した場所と対」── 同じ「表」ボタンでも、**区切りの在る選択 / 選んでいない /
   *   既に表**では言わない(対照群)。字だけ `toContain` すると、毎回言う実装も通る。
   */
  describe('「表」を押したときの 1 列の知らせ(#950 ③)', () => {
    const NOTE = '1 列の表にしました(区切りが見つかりませんでした)';
    async function openAndPress(body: string, range: [number, number], op = 'table') {
      const said: string[] = [];
      const { d, q } = setup([meta('a')], { a: body }, { showStatus: (t) => said.push(t) });
      d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
      await tick();
      q('[data-pkc-action="start-edit"]')!.click();
      const ta = press(q, op, range);
      return { said, ta };
    }

    it('区切りの無い文章を選んで押すと、1 列の表になり、画面の下で言う(字は消えない)', async () => {
      const { said, ta } = await openAndPress('ただの文章です', [0, 7]);
      expect(ta.value).toContain('ただの文章です');
      expect(ta.value).toContain('|');
      expect(said).toEqual([NOTE]);
    });

    it('対照群: カンマで区切れる選択は 2 列の表になり、何も言わない', async () => {
      const { said, ta } = await openAndPress('A,B\n1,2', [0, 7]);
      expect(ta.value).toContain('| A');
      expect(said).toEqual([]);
    });

    it('対照群: 選んでいなければ空の雛形を入れるだけで、何も言わない', async () => {
      const { said } = await openAndPress('あいう', [1, 1]);
      expect(said).toEqual([]);
    });

    /** 🔴 鍵 / パレットの口(`applyFormatTo`)も同じ知らせを言う(ボタンだけ言うと「鍵では無言」になる)。 */
    it('鍵・パレットの口でも、同じ字で言う(対照群: 言う口を渡さなければ何も出ない)', () => {
      const ta = document.createElement('textarea');
      ta.value = 'ただの文章です';
      const said: string[] = [];
      expect(applyFormatTo(ta, 'format-table', { start: 0, end: 7 }, (t) => said.push(t))).toBe(true);
      expect(said).toEqual([NOTE]);
      expect(ta.value).toContain('ただの文章です');
      const quiet = document.createElement('textarea');
      quiet.value = 'ただの文章です';
      expect(applyFormatTo(quiet, 'format-table', { start: 0, end: 7 })).toBe(true);
    });

    it('対照群: 「表」以外のボタンでは言わない', async () => {
      const { said } = await openAndPress('ただの文章です', [0, 7], 'bold');
      expect(said).toEqual([]);
    });
  });

  it('🔴 パネルのボタンは**表と 1 対 1**(押しても何も起きないボタンが無い)', async () => {
    const { d, q, root } = setup([meta('a')], { a: 'あいう' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();
    const buttons = [...root.querySelectorAll('[data-pkc-action="format-text"]')];
    /**
     * ⚠ **帯に出す表**と突き合わせる(#425 段②-a で `onBar: false` を足した)──
     *   ハイライト / ルビ / 圏点 / 打ち消しは**帯に出さない**(既に横に長い)。
     * 🔑 出さない 4 つが**どこからも引けない**まま増えないことは、
     *   下の「鍵から必ず引ける」が守る。
     */
    // 🔴 #1982 段 3: 並びは `format-bar-layout.ts`(直接出す塊 → 「その他 ▾」の元)── 集合は表と同じ(1 つも落ちない・増えない)
    const placed = buttons.map((b) => b.getAttribute('data-pkc-format'));
    expect([...placed].sort()).toEqual(BAR_FORMAT_OPS.map((o) => o.op).sort());
    expect(placed).toEqual(
      [...visibleBarItems(), ...moreBarItems(), ...menuBarItems()].flatMap((i) => ('op' in i ? [i.op] : [])),
    );
    const labelOf = (op: string): string | undefined =>
      BAR_FORMAT_OPS.find((o) => o.op === op)?.label;
    expect(buttons.map((b) => b.querySelector('[data-pkc-field="label"]')?.textContent)).toEqual(
      placed.map((p) => labelOf(p!)),
    );
  });

  /**
   * 🔴 **帯に出さない記法は、鍵から必ず引ける**(#425 段②-a)。
   *
   * ⚠ これが無いと、`onBar: false` を付けるだけで
   *   **どこからも押せない記法**が静かに増える(「書けるのに入れる口が無い」を
   *   直すために足した仕掛けが、同じ穴を作る側に回る)。
   * 🔑 だから **`FORMAT_OPS` の全数**を、帯か `FORMAT_OF`(鍵)のどちらかで
   *   受けていることを見る。
   */
  it('🔴 帯に出さない記法は、鍵から引ける(届かない記法を作らない)', () => {
    const onBar = new Set(BAR_FORMAT_OPS.map((o) => o.op));
    const byKey = new Set(
      [...readFileSync('src/adapter/ui/actions/binder.ts', 'utf-8').matchAll(
        /'(format-[a-z-]+)': '([a-z-]+)',/g,
      )].map((m) => m[2]!),
    );
    expect(byKey.size, '鍵の表を読めていない(空振り)').toBeGreaterThan(2);
    /**
     * ⚠ 2026-09-04(#528 案 B): **図**(`mermaid`)は帯から外れた ── 帯の「図」は
     *   `format-text` ではなく一覧を開く。`applyFormat('mermaid')` へ届く口は
     *   **雛形の一覧の組み込み**(`BUILTIN_SNIPPET_OPS`)である。⚠ 3 つ目の集合として
     *   数える ── ここに無ければ「表に在るのに誰も呼ばない op」になる。
     */
    const bySnippet = new Set<string>(BUILTIN_SNIPPET_OPS);
    expect(bySnippet.has('mermaid'), '雛形の一覧から「図」が消えた(前提が崩れている)').toBe(true);
    const unreachable = FORMAT_OPS.map((o) => o.op).filter(
      (op) => !onBar.has(op) && !byKey.has(op) && !bySnippet.has(op),
    );
    expect(unreachable, 'どこからも押せない記法が在る').toEqual([]);
  });

  it('🔴 押しても編集欄から focus を奪わない', async () => {
    const { d, q } = setup([meta('a')], { a: 'あ' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();
    const ev = new Event('mousedown', { bubbles: true, cancelable: true });
    q('[data-pkc-format="bold"]')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('近道キー(Ctrl+B)がボタンと同じ結果になる', async () => {
    const { d, q } = setup([meta('a')], { a: '強調' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();
    const ta = q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    ta.setSelectionRange(0, 2);
    ta.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(ta.value).toBe('**強調**');
    expect(d.getState().openBody?.body).toBe('**強調**');
  });

  it('⚠ 変換中(IME)のキーは書式にしない', async () => {
    const { d, q } = setup([meta('a')], { a: '強調' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();
    const ta = q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    ta.setSelectionRange(0, 2);
    ta.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'b',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    );
    expect(ta.value).toBe('強調');
  });

  it('閲覧中は書式パネルを出さない(押す先が無い)', async () => {
    const { d, q } = setup([meta('a')], { a: 'あ' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    expect(q('[data-pkc-region="format-bar"]')).toBeNull();
  });
});

/**
 * 🔴 **「図」を押すと 5 種から選べる**(#528 案 B。user 裁定 2026-09-04)。
 *
 * ⚠ 直す前は「図」= `format-text`(`op: 'mermaid'`)で、**必ず `graph TD` の 2 行**が
 *   入った ── UML の雛形(`DIAGRAM_TEMPLATES`)は在るのに、「図」から辿れなかった。
 * 🔴 見るのは繋がりである ── 押した所から一覧が開き、選んだ雛形が **caret の位置**に
 *   入り、state まで届くか。何が並ぶか(表)は `tests/features/text-ops.test.ts`。
 * ⚠ 観測点を textarea の `value` だけにしない ── state に届いていないと
 *   **保存した瞬間に消える**(書式パネルと同じ罠)。
 */
describe('「図」を押すと 5 種から選ぶ(#528 案 B)', () => {
  beforeEach(() => {
    localStorage.setItem('pkc3.editor-mode', 'split');
  });
  afterEach(() => {
    resetAppDialogForTest();
  });

  const rows = (): HTMLButtonElement[] => [
    ...(openDialog()?.querySelectorAll<HTMLButtonElement>('[data-pkc-field="pick-diagram"]') ?? []),
  ];

  /** 編集に入って本文と caret を作り、帯の「図」を押して一覧を開く。 */
  async function openPicker(body = '', caret = body.length) {
    const s = setup([meta('a')], { a: body });
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    s.q('[data-pkc-action="start-edit"]')!.click();
    await tick();
    const ta = s.q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    ta.setSelectionRange(caret, caret);
    s.q('[data-pkc-action="insert-diagram"]')!.click();
    await tick();
    return { ...s, ta };
  }

  /**
   * 🔴 **帯の「図」は表の直後に居て、`format-text` ではない。**
   * ⚠ 位置ごと pin する ── 末尾へ足す実装だと、表とコードブロックの間に在った
   *   ボタンが右へ飛ぶ(「同じものが常に同じ場所にある」)。
   */
  it('🔴 「図を挿入」は「その他 ▾」の元に在り、一覧を開くボタンになっている(#1982 段 3)', async () => {
    const { d, q, root } = setup([meta('a')], { a: 'x' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();
    const btn = root.querySelector<HTMLElement>('[data-pkc-region="format-bar"] [data-pkc-action="insert-diagram"]');
    expect(btn, '帯に「図を挿入」が無い').not.toBeNull();
    expect(btn!.closest('[data-pkc-field="format-more-source"]'), '「その他 ▾」の元の中に居ない').not.toBeNull();
    expect(btn!.querySelector('[data-pkc-field="label"]')?.textContent).toBe('図を挿入');
    expect(btn!.hasAttribute('data-pkc-format'), 'まだ format-text の口が残っている').toBe(false);
    // ⚠ 対照群 ── `format-text` の側には `mermaid` のボタンが**居ない**
    expect(root.querySelector('[data-pkc-format="mermaid"]')).toBeNull();
  });

  it('🔴 押しても編集欄から focus を奪わない(live の 1 面で無言 no-op にならない)', async () => {
    const { d, q } = setup([meta('a')], { a: 'あ' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();
    const ev = new Event('mousedown', { bubbles: true, cancelable: true });
    q('[data-pkc-action="insert-diagram"]')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('🔴 押すと 5 種の一覧が出て、並びは表のとおり(先頭はフローチャート)', async () => {
    await openPicker();
    expect(openDialog(), '図の一覧が開いていない').not.toBeNull();
    const labels = rows().map((b) => b.textContent);
    // ⚠ 数を名指しで pin する ── 表と同じ物を写しただけでは、表が縮んでも通る
    // フローチャート + グラフ(#2119 A-3)+ UML の 4 種 + 3D シーン(v4.0 仕上げ PR-D)
    expect(labels).toHaveLength(7);
    const [flow, ...rest] = DIAGRAM_CHOICES.map((d) => d.label);
    expect(labels).toEqual([flow, CHART_DIAGRAM_CHOICE.label, ...rest]);
    expect(labels[0]).toBe('フローチャート');
    // 🔴 #2119 A-3: グラフは 2 番目(先頭のフローチャートの手触りは変えない)
    expect(labels[1]).toBe('グラフ(表データから自動描画 / 棒・折れ線・円)');
    expect(labels, 'UML の 4 種が並んでいない').toEqual(
      expect.arrayContaining(DIAGRAM_TEMPLATES.map((d) => d.label)),
    );
    // 🔑 焦点は先頭の行(鍵だけの人が、開いた直後に何もできないのを防ぐ)
    expect(document.activeElement).toBe(rows()[0]);
  });

  /**
   * 🔴 **対照群:フローチャートを選ぶと、今までの「図」と 1 バイト違わない。**
   * ⚠ `applyFormat(sel, 'mermaid')` が直す前の「図」そのものである ── これと
   *   等しくなければ、既存の user の手触りを変えている。
   */
  it('🔴 フローチャートを選ぶと、これまでの「図」と同じ 2 行が入る', async () => {
    const { d, ta } = await openPicker('まえ\n', 3);
    const before = applyFormat({ text: 'まえ\n', start: 3, end: 3 }, 'mermaid');
    rows()[0]!.click();
    await tick();
    expect(ta.value).toBe(before.text);
    expect(ta.value).toBe('まえ\n```mermaid\ngraph TD\n  A-->B\n```\n');
    expect(d.getState().openBody?.body, 'state に届いていない(保存すると消える)').toBe(before.text);
  });

  it('🔴 クラス図を選ぶと、その雛形が caret の位置に入り、state もそろって変わる', async () => {
    const { d, ta } = await openPicker('まえ\nうしろ', 3);
    const cls = DIAGRAM_TEMPLATES.find((t) => t.id === 'class')!;
    const want = insertBlock({ text: 'まえ\nうしろ', start: 3, end: 3 }, cls.block);
    rows().find((b) => b.textContent === 'クラス図')!.click();
    await tick();
    expect(ta.value).toBe(want.text);
    // ⚠ 0 行目は「まえ」、1 行目は fence の開き ── 種類の名前は 2 行目
    expect(ta.value.split('\n')[2], 'クラス図の 1 行目が入っていない').toBe('classDiagram');
    expect(ta.value.startsWith('まえ\n'), '先頭に入った(caret を控えていない)').toBe(true);
    expect(d.getState().openBody?.body).toBe(want.text);
    // ⚠ 対照群 ── フローチャートとは別の物が入った(同じ物なら一覧の意味が無い)
    expect(ta.value).not.toBe(MERMAID_BLOCK.text);
  });

  it('🔴 それぞれの行が、表のその雛形を入れる(5 行とも別の物)', async () => {
    const seen: string[] = [];
    for (const [i, choice] of DIAGRAM_CHOICES.entries()) {
      const { ta } = await openPicker();
      // ⚠ 2 番目は「グラフ」(#2119 A-3)── 表の雛形の i 番目は、先頭より後ろでは 1 つずれる
      rows()[i === 0 ? 0 : i + 1]!.click();
      await tick();
      expect(ta.value, `${choice.label} の雛形が入っていない`).toBe(choice.block.text);
      seen.push(ta.value);
      resetAppDialogForTest();
      document.body.textContent = '';
    }
    expect(new Set(seen).size, '同じ雛形を入れる行が 2 つある').toBe(DIAGRAM_CHOICES.length);
  });

  /**
   * 🔴 #2119 A-3: 「グラフ」── カーソルが表の外ならサンプル(名前付きの表 + それを指すグラフ)、表の中ならその表をグラフにする。
   */
  it('🔴 「グラフ」: 表の外ならサンプルが入り、state もそろって変わる', async () => {
    const { d, ta } = await openPicker('まえ\n', 3);
    rows()[1]!.click();
    await tick();
    expect(ta.value.startsWith('まえ\n<!-- dataset: グラフの例 -->\n| 月 | 件数 |')).toBe(true);
    expect(ta.value).toContain('```chart\n{"source": "dataset:グラフの例"}\n```');
    expect(d.getState().openBody?.body).toBe(ta.value);
  });

  it('🔴 「グラフ」: カーソルが表の中なら、その表に名前を付けて直下にグラフを入れる(サンプルは入れない)', async () => {
    const body = '| 月 | 金額 |\n|---|---|\n| 4月 | 120 |';
    const { d, ta } = await openPicker(body, body.indexOf('4月') + 1);
    rows()[1]!.click();
    await tick();
    expect(ta.value).toBe(`<!-- dataset: 表1 -->\n${body}\n\n\`\`\`chart\n{"source": "dataset:表1"}\n\`\`\``);
    expect(ta.value).not.toContain('グラフの例');
    expect(d.getState().openBody?.body).toBe(ta.value);
  });

  it('🔴 Esc(やめる)なら何も入らず、state も動かない', async () => {
    const { d, ta } = await openPicker('もと');
    const state = d.getState().openBody?.body;
    await answerDialog('cancel');
    await tick();
    expect(ta.value).toBe('もと');
    expect(d.getState().openBody?.body).toBe(state);
    expect(openDialog(), '一覧が閉じていない').toBeNull();
  });

  /**
   * 🔴 **外(暗い地)を押したら閉じて、何も入らない**(#528 案 B の裁定の字)。
   * ⚠ 暗い地を押すと `click` の `target` は `<dialog>` 自身になる ── 中身の行を
   *   押したときは行が target なので、この経路には入らない(対照群を同じ it に置く)。
   */
  it('🔴 外を押すと閉じて、何も入らない', async () => {
    const { ta } = await openPicker('もと');
    const dialog = openDialog()!;
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: -1, clientY: -1 }));
    await tick();
    expect(openDialog(), '外を押しても閉じない').toBeNull();
    expect(ta.value).toBe('もと');
    // ⚠ 対照群 ── 行を押す経路は生きている(閉じ方を 1 本に寄せた副作用で死んでいない)
    const again = await openPicker('もと');
    rows()[0]!.click();
    await tick();
    expect(again.ta.value).not.toBe('もと');
  });

  /**
   * 🔴 **caret の位置に入る**(`insert-date` が 2026-08-23 に実機で踏んだ罠)。
   * ⚠ `<dialog>` は焦点を借りて返すが、**選択位置までは返さない** ── 控えていないと
   *   本文の**先頭**に入る。実機の `showModal()` が起こすことを、ここで手で起こす。
   */
  it('🔴 一覧を開いている間に caret が 0 へ戻されても、元の位置に入る', async () => {
    const { ta } = await openPicker('まえ\nうしろ', 3);
    ta.setSelectionRange(0, 0);
    rows()[0]!.click();
    await tick();
    expect(ta.value.startsWith('まえ\n```mermaid'), '本文の先頭に入った(caret を控えていない)').toBe(true);
  });

  /**
   * 🔑 **↑↓ で行を移れる**(鍵は近道)。⚠ 端では止まる(回り込まない)。
   */
  it('↑↓ で行の焦点が動く(端では止まる)', async () => {
    await openPicker();
    const r = rows();
    const key = (k: string): boolean => {
      const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(document.activeElement).toBe(r[0]);
    expect(key('ArrowDown'), '矢印を握っていない(caret が動いて焦点が飛ぶ)').toBe(true);
    expect(document.activeElement).toBe(r[1]);
    key('ArrowUp');
    expect(document.activeElement).toBe(r[0]);
    // ⚠ 端では止まる ── 既定も止めない(握る理由が無い)
    expect(key('ArrowUp')).toBe(false);
    expect(document.activeElement).toBe(r[0]);
  });

  /**
   * 🔴 **画面から降りた欄に書き込まない**(日付 / 雛形と同じ門)。
   */
  it('🔴 編集をやめた後に選んでも、画面から降りた欄に書き込まない', async () => {
    const s = await openPicker('もと');
    s.d.dispatch({ type: 'CANCEL_EDIT' });
    await tick();
    expect(s.ta.isConnected, '前提が崩れている(欄がまだ画面に在る)').toBe(false);
    rows()[0]!.click();
    await tick();
    expect(s.ta.value, '画面に無い欄へ書き込んでいる').toBe('もと');
  });

  it('閲覧中は「図」のボタンが出ていない', async () => {
    const s = setup([meta('a')], { a: 'x' });
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    expect(s.q('[data-pkc-action="insert-diagram"]')).toBeNull();
  });

  /**
   * 🔴 **#950**: 選んでいるときは、5 種の一覧を出さずに ```mermaid で直接囲む。
   *
   * ⚠ 一覧は「空の枠から選んで始める」ための入口 ── 既に打った下書きを
   *   選んで押した人には無関係の問い(「どの種類?」)になり、しかも一覧を
   *   出したまま `insertBlock` を呼ぶと**選んだ字が消える**(#950 の穴そのもの)。
   * 🔑 ここが見るのは繋がり(押した所から一覧を出さずに直接書き戻すか)。
   *   囲む規則そのものは `tests/features/text-ops.test.ts`。
   */
  describe('🔴 選んでいるときは一覧を出さず、直接 ```mermaid で囲む(#950)', () => {
    it('一覧が開かない', async () => {
      const s = setup([meta('a')], { a: 'まえなかあと' });
      s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
      await tick();
      s.q('[data-pkc-action="start-edit"]')!.click();
      await tick();
      const ta = s.q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
      ta.setSelectionRange(2, 4); // 「なか」を選ぶ
      s.q('[data-pkc-action="insert-diagram"]')!.click();
      await tick();
      expect(openDialog(), '選んでいるのに一覧が開いた').toBeNull();
    });

    it('選んだ字を消さずに ```mermaid で囲み、state にも届く', async () => {
      const s = setup([meta('a')], { a: 'まえなかあと' });
      s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
      await tick();
      s.q('[data-pkc-action="start-edit"]')!.click();
      await tick();
      const ta = s.q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
      ta.setSelectionRange(2, 4);
      s.q('[data-pkc-action="insert-diagram"]')!.click();
      await tick();
      expect(ta.value, '選んだ字が消えた').toContain('なか');
      expect(ta.value).toContain('```mermaid');
      expect(ta.value.startsWith('まえ')).toBe(true);
      expect(ta.value.endsWith('あと')).toBe(true);
      expect(s.d.getState().openBody?.body, 'state に届いていない').toBe(ta.value);
    });

    /** ⚠ 対照群 ── 選んでいなければ、これまでどおり一覧が開く(壊していない)。 */
    it('⚠ 対照群:選んでいなければ、これまでどおり一覧が開く', async () => {
      const { ta } = await openPicker('まえ\n', 3);
      expect(openDialog(), '空選択なのに一覧が開かない(既存の挙動を壊した)').not.toBeNull();
      expect(ta.value).toBe('まえ\n');
    });
  });
});

/**
 * 🔴 **「注意書きを入れる」を押すと 8 種から選べる**(#425 の「囲い(`:::`)の挿入口」)。
 * 観測点は textarea の値と画面の状態の両方(後者に届かないと保存した瞬間に消える)。
 */
describe('「注意書きを入れる」(#425)', () => {
  beforeEach(() => {
    localStorage.setItem('pkc3.editor-mode', 'split');
  });
  afterEach(() => {
    resetAppDialogForTest();
  });
  const rows = (): HTMLButtonElement[] => [
    ...(openDialog()?.querySelectorAll<HTMLButtonElement>('[data-pkc-field="pick-callout"]') ?? []),
  ];
  async function openPicker(body: string, start: number, end: number) {
    const s = setup([meta('a')], { a: body });
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    s.q('[data-pkc-action="start-edit"]')!.click();
    await tick();
    const ta = s.q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    ta.setSelectionRange(start, end);
    s.q('[data-pkc-action="insert-callout"]')!.click();
    await tick();
    return { ...s, ta };
  }

  it('🔴 押すと 8 種の一覧が出る(表のとおり)', async () => {
    await openPicker('', 0, 0);
    expect(openDialog(), '一覧が開いていない').not.toBeNull();
    expect(rows()).toHaveLength(8);
    expect(rows().map((b) => b.textContent)).toEqual(
      CALLOUT_CHOICES.map((c) => `${c.label}(:::${c.role})`),
    );
  });

  it('🔴 選んでいなければ、選んだ種類の空のブロックが caret の位置に入り、画面の状態も変わる', async () => {
    const { d, ta } = await openPicker('まえ\n', 3, 3);
    rows().find((b) => b.textContent?.startsWith('警告'))!.click();
    await tick();
    expect(ta.value).toBe('まえ\n:::warning\n\n:::\n');
    expect(d.getState().openBody?.body, '状態に届いていない(保存すると消える)').toBe(ta.value);
  });

  it('🔴 選んでいれば、選んだ字を消さずにそのブロックで包む', async () => {
    const { d, ta } = await openPicker('まえなかあと', 2, 4);
    rows().find((b) => b.textContent?.startsWith('ヒント'))!.click();
    await tick();
    expect(ta.value).toContain(':::tip\nなか\n:::');
    expect(ta.value.startsWith('まえ')).toBe(true);
    expect(d.getState().openBody?.body).toBe(ta.value);
  });

  it('やめるなら本文は 1 バイトも変わらない', async () => {
    const { ta } = await openPicker('あ', 1, 1);
    openDialog()!.querySelector<HTMLButtonElement>('[data-pkc-field="dialog-cancel"]')!.click();
    await tick();
    expect(ta.value).toBe('あ');
  });
});

/**
 * 🔴 **live の 1 面でも書式が効く**(2026-08-08)。直す前は書式パネルも
 * Ctrl+B/I/K も `editor-body` を探して**無言 no-op** だった(flag `editor.live`
 * の面には `row-source` しか無い)。
 */
describe('書式パネル ── live の 1 面(2026-08-08)', () => {
  const setLive = (on: boolean): void => {
    // 2026-08-14: flag は設定 `pkc3.editor-mode` へ昇格(#104 第 2 弾。既定 live)
  localStorage.setItem('pkc3.editor-mode', on ? 'live' : 'split');
  };
  afterEach(() => setLive(false));

  /** 編集に入り、段落の行を開いて row-source を返す。 */
  async function openRow(
    q: <T extends HTMLElement>(s: string) => T | null,
    root: HTMLElement,
    text: string,
  ): Promise<HTMLTextAreaElement> {
    q<HTMLElement>('[data-pkc-action="start-edit"]')!.click();
    await tick(30); // 描画は follower(microtask)── 1 拍待つ
    const live = root.querySelector('[data-pkc-region="editor-live"]')!;
    const p = [...live.querySelectorAll('p')].find((e) => e.textContent === text)!;
    p.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ctrlKey: true }));
    return root.querySelector<HTMLTextAreaElement>('[data-pkc-field="row-source"]')!;
  }

  it('🔴 書式パネルが活性の行(row-source)に効き、確定で state まで届く', async () => {
    setLive(true);
    const { d, q, root } = setup([meta('a')], { a: '強調したい' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    const ta = await openRow(q, root, '強調したい');
    ta.setSelectionRange(0, 2);
    q<HTMLElement>('[data-pkc-format="bold"]')!.click();
    expect(ta.value, '書式が行の入力欄に届いていない(無言 no-op)').toBe('**強調**したい');
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([2, 4]);
    // 確定すると本文(state)に入る ── ここが切れていると保存で書式が消える
    ta.blur();
    expect(d.getState().openBody?.body).toBe('**強調**したい');
  });

  it('🔴 Ctrl+B も row-source に効く(近道キーの無言 no-op を塞ぐ)', async () => {
    setLive(true);
    const { d, q, root } = setup([meta('a')], { a: '強調したい' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    const ta = await openRow(q, root, '強調したい');
    ta.setSelectionRange(0, 2);
    const ev = new KeyboardEvent('keydown', {
      key: 'b',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(ta.value).toBe('**強調**したい');
  });

  /**
   * 🔴 #1632(#1163 依頼 35 Q1 = A): row-source の Ctrl+S は、行を確定したうえでノートも保存して編集を終える。
   *   ⚠ 直す前は「行の確定だけで、編集の面は閉じない」を pin していた ── 裁定で向きが変わった。
   */
  it('🔴 row-source の Ctrl+S は行を確定し、ノートも保存して編集を終える(#1632)', async () => {
    setLive(true);
    const { d, q, root, persisted } = setup([meta('a')], { a: 'もとの文。' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    const ta = await openRow(q, root, 'もとの文。');
    ta.value = '直した文。';
    const ev = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(ev);
    expect(ev.defaultPrevented, 'ブラウザの保存ダイアログが開く').toBe(true);
    await tick();
    // 行は確定し、編集の面は閉じて、直した本文が保存へ回る
    expect(d.getState().phase).not.toBe('editing');
    await tick();
    expect(persisted.at(-1)?.body, '直した本文が保存されていない').toBe('直した文。');
  });
});

/**
 * 🔴 **日付を挿入する道具**(user 指示 2026-08-23)。
 *
 * > 「**日付の記法としては入力がめんどくさいから、日付と時刻を簡単に入力できるし、
 * > ついてくるツールとか用意されてもいいかも。アイデアはすごくいいと思うけど足りない**」
 *
 * 🔴 規則そのもの(近道の日付 / 記法の組み立て)は
 * `tests/features/date-shortcuts.test.ts` / `tests/features/line-date.test.ts` が見る。
 * **ここが見るのは繋がり**である ── 押した所から欄を見つけ、ダイアログを開き、
 * 選んだものが **本文と state の両方**へ届くか。
 *
 * ⚠ 観測点を textarea の `value` だけにしない ── それだと「書き戻したが state に
 * 届いていない」実装が緑で通り、**保存すると日付が消える**。
 */
describe('日付を挿入する道具(user 指示 2026-08-23)', () => {
  beforeEach(() => {
    localStorage.setItem('pkc3.editor-mode', 'split');
    resetAppDialogForTest();
  });

  /** 編集に入って、日付のボタンを押す。 */
  async function openPicker(body = '見積を送る') {
    const s = setup([meta('a')], { a: body });
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    s.q('[data-pkc-action="start-edit"]')!.click();
    const ta = s.q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    s.q('[data-pkc-action="insert-date"]')!.click();
    await Promise.resolve();
    return { ...s, ta };
  }

  const dialog = (): HTMLDialogElement => {
    const d = openDialog();
    expect(d, '日付の窓が開いていない').not.toBeNull();
    return d!;
  };
  const shortcut = (id: string): HTMLButtonElement =>
    dialog().querySelector<HTMLButtonElement>(`[data-pkc-shortcut="${id}"]`)!;
  const field = (name: string): HTMLInputElement =>
    dialog().querySelector<HTMLInputElement>(`[data-pkc-field="${name}"]`)!;

  it('🔴 押すと窓が開き、近道と日付・時刻の欄が出る', async () => {
    await openPicker();
    for (const { id, label } of DATE_SHORTCUTS) {
      expect(shortcut(id), `近道「${label}」が無い`).not.toBeNull();
      expect(shortcut(id).textContent).toBe(label);
    }
    // 🔑 開いた時点で**今日**が入っている(いちばん多い答えを既に選んである)
    expect(field('pick-date').value, '日付の欄が空で開いた').toBe(
      shortcutDate('today', new Date()),
    );
    expect(field('pick-time').value, '時刻に既定を入れている(任意のはず)').toBe('');
  });

  /**
   * 🔴 **近道は日付欄を埋めるだけ。閉じない。**
   * ⚠ 押した瞬間に閉じる形にすると、時刻を足したい人が必ず 1 回やり直す。
   */
  it('🔴 近道を押しても閉じない(そのまま時刻も決められる)', async () => {
    await openPicker();
    shortcut('tomorrow').click();
    expect(field('pick-date').value).toBe(shortcutDate('tomorrow', new Date()));
    expect(openDialog(), '近道を押しただけで閉じた').not.toBeNull();
    // 🔑 押した手応え(どれを選んだか)が画面に出る
    expect(shortcut('tomorrow').hasAttribute('data-pkc-selected')).toBe(true);
    expect(shortcut('today').hasAttribute('data-pkc-selected'), '前の印が残っている').toBe(false);
  });

  /**
   * 🔴 **本文と state の両方**へ届く。
   * ⚠ どちらか片方だと「画面には出ているのに保存すると消える」形になる。
   */
  it('🔴 入れると、本文にも state にも記法が入る', async () => {
    const { d, ta } = await openPicker();
    shortcut('tomorrow').click();
    await answerDialog('ok');
    await tick();
    const want = `見積を送る @${shortcutDate('tomorrow', new Date())}`;
    expect(ta.value, '本文に入っていない').toBe(want);
    expect(d.getState().openBody?.body, 'state に届いていない').toBe(want);
  });

  it('時刻を入れると、記法にも入る', async () => {
    const { ta } = await openPicker();
    field('pick-date').value = '2026-08-25';
    field('pick-time').value = '14:00';
    await answerDialog('ok');
    await tick();
    expect(ta.value).toBe('見積を送る @2026-08-25 14:00');
  });

  /**
   * ⚠ **caret の直前が空白なら、区切りを足さない**(足すと 2 つ空く)。
   */
  it('直前が空白なら、空白を足さない', async () => {
    const { ta } = await openPicker('見積を送る ');
    field('pick-date').value = '2026-08-25';
    await answerDialog('ok');
    await tick();
    expect(ta.value).toBe('見積を送る @2026-08-25');
  });

  /** 🔴 **やめたら 1 バイトも変わらない**(空振り防止の対照群)。 */
  it('🔴 やめたら本文は変わらない', async () => {
    const { d, ta } = await openPicker();
    shortcut('tomorrow').click();
    await answerDialog('cancel');
    await tick();
    expect(ta.value, 'やめたのに入った').toBe('見積を送る');
    expect(d.getState().openBody?.body).toBe('見積を送る');
  });

  /**
   * 🔴 **入れた分は `Ctrl+Z` で戻せる**(書式パネルの他のボタンとは違う)。
   * ⚠ ここでは「`value` 直代入ではない」ことを見る ── happy-dom に
   *   `execCommand` は無いので `insertText` の fallback を通るが、
   *   その fallback も **`input` を撃つ**ことが本物との約束である
   *   (撃たないと state に届かない = 上の test が落ちる)。
   */
  it('🔴 挿した結果が、そのまま読み戻せる形になっている', async () => {
    const { ta } = await openPicker();
    field('pick-date').value = '2026-08-25';
    field('pick-time').value = '09:30';
    await answerDialog('ok');
    await tick();
    expect(readLineDate(ta.value)).toMatchObject({ date: '2026-08-25', time: '09:30' });
  });

  /**
   * 🔴 **窓を開いている間に caret が動いても、元の位置へ入る**
   * (2026-08-23、**実ブラウザの smoke が見つけた**不具合の回帰)。
   *
   * ⚠ 実機では `showModal()` のあと `selectionStart` が **0 に戻って**おり、
   *   日付が**本文の先頭**に入っていた(`@2026-08-24 14:00- [ ] 見積を送る`)。
   * ⚠ **happy-dom では起きない** ── 選択を保つので、直す前も緑だった。
   * 🔑 だからここでは**実機が起こすことを手で起こす** ── 環境差そのものを
   *   test の中に持ち込めば、どちらの箱でも同じ主張になる(CLAUDE.md §5)。
   */
  it('🔴 窓を開いている間に caret が 0 へ戻されても、元の位置に入る', async () => {
    const { ta } = await openPicker('- [ ] 見積を送る');
    // ⚠ 実機の `showModal()` が起こすことを、ここで手で起こす
    ta.setSelectionRange(0, 0);
    field('pick-date').value = '2026-08-25';
    await answerDialog('ok');
    await tick();
    expect(ta.value, '本文の先頭に入った(caret を控えていない)').toBe(
      '- [ ] 見積を送る @2026-08-25',
    );
  });

  /**
   * 🔴 **画面から降りた欄に書き込まない**(2026-08-25 に判明)。
   *
   * ⚠ この門(`formatTarget` を押された後に**引き直す**)は 2026-08-23 から
   *   在ったが、**どの test も通していなかった** ── 雛形の一覧(#196 段②-b)で
   *   同じ変異が生き延び、対称の反対側を疑って見つけた
   *   (CLAUDE.md「A を直したと書いた瞬間に B はどうかを grep する」)。
   * ⚠ 引き直さないと、**画面に無い節点へ字を書き `input` まで撃つ** ──
   *   本文は画面に出ないのに state だけ動く、いちばん気づけない食い違いになる。
   */
  it('🔴 編集をやめた後に「入れる」を押しても、画面から降りた欄に書き込まない', async () => {
    const s = await openPicker();
    const before = s.ta.value;
    s.d.dispatch({ type: 'CANCEL_EDIT' });
    await tick();
    expect(s.ta.isConnected, '前提が崩れている(欄がまだ画面に在る)').toBe(false);
    await answerDialog('ok');
    expect(s.ta.value, '画面に無い欄へ書き込んでいる').toBe(before);
  });

  /** ⚠ 閲覧中は帯そのものが無いので、押す口も無い(dead click を作らない)。 */
  it('閲覧中は日付のボタンが出ていない', async () => {
    const s = setup([meta('a')], { a: 'x' });
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    expect(s.q('[data-pkc-action="insert-date"]'), '閲覧中に押せる口が出ている').toBeNull();
  });
});

/**
 * 🔴 **図案を本文に入れる**(#853 段①、2026-09-13)。
 *
 * > user 指示 2026-09-12:「**マテリアルデザインのアイコンはユーザーのメモ内でも
 * > 使用できるように動線を追加して欲しい**」
 *
 * 🔴 見るのは**繋がり**である ── 押した所から絵の表が開き、選んだ字が **caret の
 *   位置**に入り、**state まで届くか**。何が並ぶか(表)は
 *   `tests/features/icon-shortcode.test.ts`。
 * ⚠ 観測点を textarea の `value` だけにしない ── state に届いていないと
 *   **保存した瞬間に消える**。
 */
describe('「図案」を押すと絵の表から選ぶ(#853 段①)', () => {
  beforeEach(() => {
    localStorage.setItem('pkc3.editor-mode', 'split');
  });
  afterEach(() => {
    resetAppDialogForTest();
  });

  const picks = (): HTMLButtonElement[] => [
    ...(openDialog()?.querySelectorAll<HTMLButtonElement>(
      '[data-pkc-field="pick-body-icon"] button',
    ) ?? []),
  ];

  /** 編集に入って本文と caret を作り、帯の「図案」を押して表を開く。 */
  async function openPicker(body = '', caret = body.length) {
    const s = setup([meta('a')], { a: body });
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    s.q('[data-pkc-action="start-edit"]')!.click();
    await tick();
    const ta = s.q<HTMLTextAreaElement>('[data-pkc-field="editor-body"]')!;
    ta.setSelectionRange(caret, caret);
    s.q('[data-pkc-action="insert-icon"]')!.click();
    await tick();
    return { ...s, ta };
  }

  it('🔴 帯に「図案」が在り、表を開くボタンになっている', async () => {
    const { q, root } = await openPicker();
    const buttons = [...root.querySelectorAll('[data-pkc-region="format-bar"] button')];
    const labels = buttons.map((b) => b.querySelector('[data-pkc-field="label"]')?.textContent);
    const at = labels.indexOf('アイコンを挿入');
    expect(at, '帯に「アイコンを挿入」が無い').toBeGreaterThan(0);
    // ⚠ **入れる道具の並びの末尾**(日付 / ノート / 雛形 の後)── 既に在る 3 つを動かさない
    expect(labels[at - 1], '「アイコンを挿入」がテンプレートの隣に居ない').toBe('テンプレートを挿入');
    expect(buttons[at]!.hasAttribute('data-pkc-format'), 'format-text の口が付いている').toBe(false);
    expect(q('[data-pkc-action="insert-icon"]')).not.toBeNull();
  });

  it('🔴 押しても編集欄から focus を奪わない(live の 1 面で無言 no-op にならない)', async () => {
    const { d, q } = setup([meta('a')], { a: 'あ' });
    d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    q('[data-pkc-action="start-edit"]')!.click();
    const ev = new Event('mousedown', { bubbles: true, cancelable: true });
    q('[data-pkc-action="insert-icon"]')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('🔴 押すと 49 種の表が出る ── 「なし」は出さない(入れる物しか無い)', async () => {
    await openPicker();
    expect(openDialog(), '絵の表が開いていない').not.toBeNull();
    expect(picks()).toHaveLength(TILE_ICON_CHOICES.length);
    const names = picks().map((b) => b.getAttribute('data-pkc-icon-name'));
    expect(names, '「なし」が混じっている(空の字を入れる押し所になる)').not.toContain('');
    expect(names[0]).toBe(TILE_ICON_CHOICES[0]!.name);
  });

  it('🔴 選ぶと `:name:` が caret の位置に入り、state もそろって変わる', async () => {
    const { d, ta } = await openPicker('まえうしろ', 2);
    picks().find((b) => b.getAttribute('data-pkc-icon-name') === 'home')!.click();
    await tick();
    expect(ta.value).toBe('まえ:home:うしろ');
    expect(d.getState().openBody?.body, 'state に届いていない(保存すると消える)').toBe(
      'まえ:home:うしろ',
    );
  });

  /**
   * 🔴 **開いている間に選択位置が動いても、控えた元の位置に入る**
   *   (変異試験 M20 が教えた ── 控えを使わず「いまの選択位置」を読む変異が生き延びた。
   *   **差が出る入力が 1 つも無かった**ため)。
   * ⚠ 実物では `<dialog>` が焦点を借りて返すが、**選択位置までは返さない** ──
   *   だから開く前に控える(`insert-date` が実ブラウザで踏んだのと同じ形)。
   */
  it('🔴 開いている間に選択位置が動いても、控えた元の位置に入る', async () => {
    const { ta } = await openPicker('まえうしろ', 2);
    // ⚠ 器が開いている間に選択位置が動く(実機では焦点の貸し借りで起きる)
    ta.setSelectionRange(0, 0);
    picks().find((b) => b.getAttribute('data-pkc-icon-name') === 'home')!.click();
    await tick();
    expect(ta.value, '控えた位置ではなく、動いた後の位置に入った').toBe('まえ:home:うしろ');
  });

  it('⚠ 入った字は、そのまま絵になる字である(挿す側と読む側が同じ綴り)', async () => {
    const { ta } = await openPicker();
    picks().find((b) => b.getAttribute('data-pkc-icon-name') === 'star')!.click();
    await tick();
    expect(renderMarkdown(ta.value)).toContain('data-pkc-symbol="star"');
  });

  it('🔴 やめたら何も入らず、state も動かない', async () => {
    const { d, ta } = await openPicker('もと');
    const state = d.getState().openBody?.body;
    await answerDialog('cancel');
    await tick();
    expect(ta.value).toBe('もと');
    expect(d.getState().openBody?.body).toBe(state);
    expect(openDialog(), '表が閉じていない').toBeNull();
  });

  /**
   * 🔴 **画面から降りた欄に書き込まない**(日付・図の一覧と同じ門)。
   * ⚠ 引き直さないと、**画面に無い節点へ字を書き `input` まで撃つ**。
   */
  it('🔴 編集をやめた後に選んでも、画面から降りた欄に書き込まない', async () => {
    const s = await openPicker('もと');
    s.d.dispatch({ type: 'CANCEL_EDIT' });
    await tick();
    expect(s.ta.isConnected, '前提が崩れている(欄がまだ画面に在る)').toBe(false);
    picks()[0]!.click();
    await tick();
    expect(s.ta.value, '画面に無い欄へ書き込んでいる').toBe('もと');
  });

  /** ⚠ 閲覧中は帯そのものが無いので、押す口も無い(dead click を作らない)。 */
  it('閲覧中は図案のボタンが出ていない', async () => {
    const s = setup([meta('a')], { a: 'x' });
    s.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    await tick();
    expect(s.q('[data-pkc-action="insert-icon"]'), '閲覧中に押せる口が出ている').toBeNull();
  });
});
