/** @vitest-environment happy-dom */
/**
 * 🔴 **行の入れ替え**(2026-08-05。ライブエディタ S5。設計 doc §4 / §5)。
 *
 * ここで守るのは「緑のまま壊れる」形が実在するものだけ:
 *
 * ① **差し替えても他の塊が同じ実体のまま残る** ── 丸ごと作り直しでも
 *    「中身は正しい」ので、実体で見ないと素通りする
 * ② **閉じたら描画が必ず戻る**(確定でも取り消しでも)── 穴が残ると、
 *    本文の 1 塊が**画面から消える**。`commit` が「変わっていない」で
 *    描き直さない経路が在るので、戻すのは `RowSwap` の責務である
 * ③ **日本語入力の契約** ── 封印中はノードを動かさない / `compositionend` は
 *    確定ではない / `blur` が変換中に来たら同期で確定しない / 安全弁
 * ④ **活性の塊の添字は引き直す** ── 前に塊が増えると添字がずれ、
 *    **触っていない塊が入力欄に化ける**
 * ⑤ **導出物は開かない** ── 原文の行が無いので、差し替えると本文が壊れる
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * 🔴 アプリのダイアログが開いているか(`dispose` が確定を見送らないことの検査用)。
 * ⚠ `vi.mock` は file 単位 ── 既定は `false` なので、他の test は本物と同じ振る舞いのまま。
 */
const dialogState = vi.hoisted(() => ({ open: false }));
vi.mock('../../src/adapter/ui/render/app-dialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/adapter/ui/render/app-dialog')>();
  return { ...actual, isAppDialogOpen: () => dialogState.open || actual.isAppDialogOpen() };
});
/** 🔴 #1467: `findOpenEnds` が何回走ったか(本物を呼び抜ける。他の test の振る舞いは変えない) */
const openEndScans = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../src/features/markdown/source-blocks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/features/markdown/source-blocks')>();
  return {
    ...actual,
    findOpenEnds: (text: string) => {
      openEndScans.n += 1;
      return actual.findOpenEnds(text);
    },
  };
});
import { ROW_SOURCE_FIELD, rowDraftBody,
  RowSwap,
  ROW_REOPEN_EVENT,
  blockWithSubSlot,
  type RowReopenDetail,
} from '../../src/adapter/ui/render/row-swap';
import { confirmInApp, isAppDialogOpen, resetAppDialogForTest } from '../../src/adapter/ui/render/app-dialog';
import { renderMarkdownWithRanges } from '../../src/features/markdown/source-ranges';
import { KEY_COMMANDS } from '../../src/features/keymap';

const DOC = [
  '# 題', //                       0
  '', //                           1
  '最初の段落。', //                2
  '', //                           3
  '| a | b |', //                  4
  '|---|---|', //                  5
  '| 1 | 2 |', //                  6
  '| 3 | 4 |', //                  7
  '', //                           8
  '- 一つめ', //                    9
  '- 二つめ', //                   10
  '', //                          11
  '最後の段落。', //               12
].join('\n');

interface Rig {
  host: HTMLElement;
  swap: RowSwap;
  commits: { start: number; end: number; text: string }[];
  notes: string[];
  /** 🔴 開閉で DOM へ入り直した要素(#250)── 呼び側が面倒をみる対象。 */
  inserted: Element[][];
  /** 本文を差し替えて描き直す(`detail.ts` の `commit` と同じ継ぎ足し規則)。 */
  render(body: string): void;
  /** 溜めた描き直しを流す(`defer` のとき)。 */
  flush(): void;
  body(): string;
}

/**
 * 🔴 **実機の `remove()` を真似る**(stub は本物の意味論に合わせる ── CLAUDE.md)。
 *
 * Chromium は**焦点のある `<textarea>` を外す直前に、同期で `blur` を飛ばす**。その handler が
 * 先に欄を外していたら、外側の `remove()` は親が無いので `NotFoundError` を投げる。
 * happy-dom は `blur` を飛ばさず、親の無い `remove()` も黙って済ませる ── 両方をここで足す。
 * ⚠ `blur` の handler の中での入れ子の `remove()` は、素直に外すだけ(再び `blur` は飛ばない)。
 */
function chromiumRemove(ta: HTMLTextAreaElement): void {
  const origRemove = ta.remove.bind(ta);
  let removing = false;
  ta.remove = (): void => {
    if (removing) {
      origRemove();
      return;
    }
    removing = true;
    ta.dispatchEvent(new Event('blur'));
    removing = false;
    if (ta.parentNode === null) {
      throw new DOMException('The node to be removed is no longer a child of this node.', 'NotFoundError');
    }
    origRemove();
  };
}

/**
 * @param defer 🔴 **描き直しを溜める**。実機の描画は worker 経由で**非同期**なので、
 *   確定してから画面が組み直るまでに `click` が届く(`mousedown → blur → click`)。
 *   同期で描き直す rig はこの窓を潰してしまい、**順序の不具合を見逃す**。
 */
function rig(initial = DOC, defer = false): Rig {
  const host = document.createElement('div');
  document.body.append(host);
  const commits: Rig['commits'] = [];
  const notes: string[] = [];
  /** 🔴 開閉で DOM へ入り直した要素(#250)── 呼び側が面倒をみる対象。 */
  const inserted: Element[][] = [];
  let body = initial;
  let queued: string | null = null;
  const swap = new RowSwap(host, {
    commit: (start, end, text) => {
      commits.push({ start, end, text });
      const lines = body.split('\n');
      body = [...lines.slice(0, start), ...text.split('\n'), ...lines.slice(end + 1)].join('\n');
      if (defer) queued = body;
      else render(body);
    },
    notify: (m) => notes.push(m),
    onInserted: (els) => inserted.push([...els]),
  });
  const render = (text: string): void => {
    const { html, ranges } = renderMarkdownWithRanges(text);
    const r = swap.update(text, html, ranges);
    expect(r.ok).toBe(true);
  };
  render(body);
  return {
    host,
    swap,
    commits,
    notes,
    inserted,
    render,
    flush: () => {
      if (queued !== null) {
        const t = queued;
        queued = null;
        render(t);
      }
    },
    body: () => body,
  };
}

/** 描画された文書の中の要素を、文字で探す(test が selector に縛られないように)。 */
function findByText(host: HTMLElement, selector: string, text: string): Element {
  const hit = [...host.querySelectorAll(selector)].find((e) => e.textContent?.includes(text));
  if (!hit) throw new Error(`見つからない: ${selector} / ${text}`);
  return hit;
}

/**
 * 🔴 **素のクリック**(#495 以後は「読む・選ぶ・畳む」であって、開く操作ではない)。
 * ⚠ 塊を開きたい test は `openClick` を使う ── 名前で見分かるようにしてある。
 */
function click(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
}

/**
 * 🔴 **塊を開くクリック = Ctrl(⌘)+クリック**(#495。user 裁定 2026-08-27)。
 * ⚠ `ctrlKey` で書く ── 実装は `ctrlKey || metaKey` を畳んでいる(`Chord.mod` と
 *   同じ規則)ので、⌘ 側は別の test が受け持つ。
 */
function openClick(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ctrlKey: true }));
}

/**
 * 🔴 **「字を選んでいる」状態を作って、その中で走らせる**(#495 の選択ガード)。
 *
 * ⚠ **本物の意味論を真似る**(CLAUDE.md §3)── 実装が見るのは
 *   `isCollapsed === false` と `toString() !== ''` の 2 つなので、両方を持たせる。
 * ⚠ happy-dom の `Selection` は範囲を張っても `toString()` が空のことがあるので、
 *   **`getSelection` を差し替える**。⚠ グローバルを丸ごと壊さない ── 
 *   `document.getSelection` **1 つだけ**を差し、`finally` で必ず戻す
 *   (戻さないと、以後の test が全部「選択中」になって**素通りする**)。
 */
function withSelection(text: string, run: () => void): void {
  const orig = document.getSelection.bind(document);
  document.getSelection = (): Selection =>
    ({ isCollapsed: false, toString: () => text }) as unknown as Selection;
  try {
    run();
  } finally {
    document.getSelection = orig;
  }
}

/** Shift+押下(範囲を広げる実際の引き金)。⚠ `click` ではない。 */
function shiftDown(el: Element): boolean {
  const ev = new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    shiftKey: true,
  });
  el.dispatchEvent(ev);
  return ev.defaultPrevented;
}

afterEach(() => {
  resetAppDialogForTest();
});

const dialogEl = (): HTMLElement | null => document.querySelector('[data-pkc-region="app-dialog"][open]');
/** 確認の窓に答える(窓が出るのは microtask の後なので 1 拍待つ)。 */
async function answerDialog(field: 'dialog-ok' | 'dialog-cancel'): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  document.querySelector<HTMLElement>(`[data-pkc-field="${field}"]`)!.click();
  await new Promise((r) => setTimeout(r, 0));
}

function box(host: HTMLElement): HTMLTextAreaElement | null {
  return host.querySelector<HTMLTextAreaElement>('[data-pkc-field="row-source"]');
}

describe('RowSwap — 行を原文の入力欄に差し替える', () => {
  it('段落をクリックすると、その塊だけが原文の入力欄になる', () => {
    const r = rig();
    const p = findByText(r.host, 'p', '最初の段落。');
    openClick(p);
    const ta = box(r.host);
    expect(ta).not.toBeNull();
    expect(ta!.value).toBe('最初の段落。');
    expect(r.swap.activeRange).toEqual({ start: 2, end: 2 });
    // ⚠ **他の塊は同じ実体のまま**(丸ごと作り直しなら別物になる)
    expect(findByText(r.host, 'h1', '題').isConnected).toBe(true);
  });

  /**
   * 🔴 **字を選んでいる最中は開かない**(#495。user 指摘「見出し全体クリック判定は
   * あまり良い挙動じゃない」の実害の側)。
   *
   * ⚠ ドラッグの終わりにも `click` は飛ぶので、無条件に開くと**選んだ字が
   *   その瞬間に消えて編集に入る**。🔑 規則は `binder.ts` の表の升と同じ 1 つ。
   * ⚠ **対照群を同じ it に置く** ── 置かないと「別の理由で開かなかった」を
   *   次に見抜けない(選択の仕込みが効いていなくても緑になる)。
   */
  it('🔴 字を選んでいる最中の素のクリックでは開かない', () => {
    const r = rig();
    withSelection('最初の', () => {
      click(findByText(r.host, 'p', '最初の段落。'));
      expect(box(r.host), '選んでいる最中に開いた(選んだ字が消える)').toBeNull();
      expect(r.notes, '断り文を出した(選んだ人は断られたつもりが無い)').toEqual([]);
    });
    // 対照群 ── 選択が無ければ**素のクリックで開く**(マウスだけの道は残す)
    click(findByText(r.host, 'p', '最初の段落。'));
    expect(box(r.host), '素のクリックで開かない(マウスだけの道が消えている)').not.toBeNull();
  });

  /**
   * ⚠ **中身が空の選択では止めない** ── 焦点が動いただけで `isCollapsed` が
   * false になる環境があり、そこで止めると**押しても開かない**に戻る。
   */
  it('🔴 中身が空の選択では、素のクリックで開く', () => {
    const r = rig();
    withSelection('', () => {
      click(findByText(r.host, 'p', '最初の段落。'));
      expect(box(r.host), '空の選択で止めた(押しても開かないに戻る)').not.toBeNull();
    });
  });

  /**
   * 🔑 **Ctrl(⌘)を押していれば、選んでいても開く** ── そちらは「ここを編集する」
   * というはっきりした意思表示なので、ガードで止めない。
   * ⚠ **選んでいる状態で見る** ── 選んでいなければ素のクリックでも開くので、
   *   選択が無い場面で試しても**修飾キーが効いた証拠にならない**(空振り)。
   */
  it('🔑 選んでいても Ctrl / ⌘ + クリックなら開く', () => {
    for (const mods of [{ ctrlKey: true }, { metaKey: true }]) {
      const r = rig();
      withSelection('最初の', () => {
        findByText(r.host, 'p', '最初の段落。').dispatchEvent(
          new MouseEvent('click', { bubbles: true, button: 0, ...mods }),
        );
        expect(box(r.host)?.value, `ガードで止めた: ${JSON.stringify(mods)}`).toBe('最初の段落。');
      });
    }
  });

  it('🔴 Alt が一緒のときは開かない(AltGr と、読む面の追記の入り先)', () => {
    const r = rig();
    const p = findByText(r.host, 'p', '最初の段落。');
    for (const mods of [{ ctrlKey: true, altKey: true }, { altKey: true }]) {
      p.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, ...mods }));
      expect(box(r.host), `開いてしまった: ${JSON.stringify(mods)}`).toBeNull();
    }
    // 対照群 ── Ctrl だけなら開く
    openClick(p);
    expect(box(r.host), '対照群: Ctrl+クリックで開かない').not.toBeNull();
  });

  it('🔑 触っていない塊は同じ実体のまま残る(丸ごと作り直していない)', () => {
    const r = rig();
    const h1 = findByText(r.host, 'h1', '題');
    const last = findByText(r.host, 'p', '最後の段落。');
    openClick(findByText(r.host, 'p', '最初の段落。'));
    expect(findByText(r.host, 'h1', '題')).toBe(h1);
    expect(findByText(r.host, 'p', '最後の段落。')).toBe(last);
  });

  it('表の行をクリックすると、その 1 行だけが入力欄になる(表ごとではない)', () => {
    const r = rig();
    const tr = findByText(r.host, 'tr', '3');
    openClick(tr);
    expect(box(r.host)!.value).toBe('| 3 | 4 |');
    expect(r.swap.activeRange).toEqual({ start: 7, end: 7 });
  });

  it('箇条書きの項目をクリックすると、その 1 項目だけが入力欄になる', () => {
    const r = rig();
    openClick(findByText(r.host, 'li', '二つめ'));
    expect(box(r.host)!.value).toBe('- 二つめ');
    expect(r.swap.activeRange).toEqual({ start: 10, end: 10 });
  });

  /**
   * 🔴 **開いている間、表 / 箇条書きの残りは画面に居る**
   * (#423。user 報告 2026-08-26「複数行のブロックが1行しか表示されない / 表とかで起きてる」)。
   *
   * ⚠ 直す前は**編集する範囲だけ**を行へ絞り、**差し替える相手は塊のまま**だった
   *   ── 押した瞬間に `tr` が 0 個・`table` が 0 個になり、
   *   3 行の表が**1 行の欄だけ**に化けていた。
   * 🔑 上の 2 つの test は `value` と `activeRange` を見ている(= **範囲**は正しかった)。
   *   ここが見るのは**周りが残っているか**である ── 観測点が塊の外にしか無かったので、
   *   12 日ぶん緑のまま出荷されていた(CLAUDE.md §1 の「狭すぎる観測点」)。
   */
  it('🔴 表の行を開いても、表の残りは画面に居る(塊ごと消さない) (#423)', () => {
    const r = rig();
    const before = r.host.querySelectorAll('tr').length;
    expect(before, '前提: 表に複数の行が在る').toBeGreaterThan(1);
    openClick(findByText(r.host, 'tr', '3'));
    expect(r.host.querySelectorAll('table'), '表ごと消えた').toHaveLength(1);
    expect(r.host.querySelectorAll('tr'), '表の行が消えた').toHaveLength(before);
    // 🔑 欄は**表の中**に居る(外へ飛び出していない)
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    expect(slot.tagName.toLowerCase(), '表の中に div を入れると parser が外へ出す').toBe('td');
    expect(slot.closest('table'), '欄が表の外に出ている').not.toBeNull();
    expect(slot.getAttribute('colspan'), '列数に合わせていない').toBe('2');
    // ⚠ 触っていない行の字は残っている(押した行だけが欄になった)
    expect(r.host.textContent).toContain('1');
    expect(box(r.host)!.value).toBe('| 3 | 4 |');
  });

  it('🔴 箇条書きの項目を開いても、他の項目は画面に居る (#423)', () => {
    const r = rig();
    const before = r.host.querySelectorAll('li').length;
    expect(before, '前提: 項目が複数ある').toBeGreaterThan(1);
    openClick(findByText(r.host, 'li', '二つめ'));
    expect(r.host.querySelectorAll('li'), '項目が消えた').toHaveLength(before);
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    expect(slot.tagName.toLowerCase()).toBe('li');
    expect(r.host.textContent, '触っていない項目が消えた').toContain('一つめ');
  });

  /**
   * ⚠ **対照群** ── 下位要素を持たない塊(段落 / コード)は、いまどおり**塊ごと**
   * 入力欄になる。⚠ これが無いと「常に下位要素だけ差し替える」変異を見分けられない。
   */
  it('⚠ 下位要素を持たない塊は、いまどおり塊ごと入力欄になる (#423 の対照群)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    expect(slot.tagName.toLowerCase(), '塊ごとの器が div でない').toBe('div');
  });

  /**
   * 🔴 **打鍵で描き直っても、表は消えない**(#423 の 2 つ目の口)。
   *
   * ⚠ `update()` は**別に**スロットを組み直すので、そちらを直し忘れると
   *   「押した瞬間は正しいが、次の描き直しで表が消える」という**もっと気づけない**
   *   形になる(CLAUDE.md §7「同じ判定が複数の場所にある」)。
   */
  it('🔴 開いたまま描き直しても、表の残りは消えない (#423)', () => {
    const r = rig();
    const before = r.host.querySelectorAll('tr').length;
    openClick(findByText(r.host, 'tr', '3'));
    const rowOf = (): number => {
      const slot = r.host.querySelector('[data-pkc-row-slot]')!;
      return [...r.host.querySelectorAll('tr')].indexOf(slot.closest('tr')!);
    };
    // 前提: 押したのは 3 行目(見出し + 1 行目 + **2 行目**)
    expect(rowOf(), '前提: 押した行に欄が出ていない').toBe(2);
    r.render(r.body()); // ⚠ 本文は同一(打鍵前の描き直し)
    expect(r.host.querySelectorAll('table'), '描き直しで表が消えた').toHaveLength(1);
    expect(r.host.querySelectorAll('tr')).toHaveLength(before);
    expect(box(r.host), '入力欄が居なくなった').not.toBeNull();
    /**
     * 🔑 **欄は押した行に居続ける** ── 数だけ見ると、欄が**別の行へ移っても**
     *   同じ数になる(見出し行が欄に化けても `tr` は 3 個のまま)。
     */
    expect(rowOf(), '描き直しで欄が別の行へ移った').toBe(2);
  });

  it('🔴 箇条書きも、描き直しで欄が別の項目へ移らない (#423)', () => {
    const r = rig();
    openClick(findByText(r.host, 'li', '二つめ'));
    const itemOf = (): number => {
      const slot = r.host.querySelector('[data-pkc-row-slot]')!;
      return [...r.host.querySelectorAll('li')].findIndex((li) => li === slot);
    };
    expect(itemOf(), '前提: 押した項目に欄が出ていない').toBe(1);
    r.render(r.body());
    expect(itemOf(), '描き直しで欄が別の項目へ移った').toBe(1);
    expect(box(r.host)!.value).toBe('- 二つめ');
  });

  it('🔑 閉じたら表は元どおりに戻る(穴を残さない) (#423)', () => {
    const r = rig();
    const before = r.host.querySelectorAll('tr').length;
    openClick(findByText(r.host, 'tr', '3'));
    box(r.host)!.blur();
    expect(r.host.querySelector('[data-pkc-row-slot]'), '器が残っている').toBeNull();
    expect(r.host.querySelectorAll('tr')).toHaveLength(before);
    expect(r.host.textContent).toContain('3');
  });

  it('🔑 末尾の空行は編集範囲に入れない(消すと塊の切れ目が消えるので)', () => {
    // `- 二つめ` は list_item の範囲が後ろの空行(11)まで伸びている
    const r = rig();
    openClick(findByText(r.host, 'li', '二つめ'));
    expect(r.swap.activeRange).toEqual({ start: 10, end: 10 });
    expect(box(r.host)!.value).toBe('- 二つめ');
    // 確定しても、後ろの空行はそのまま残っている(合体していない)
    box(r.host)!.blur();
    expect(r.body().split('\n')[11]).toBe('');
    expect(r.host.querySelectorAll('li')).toHaveLength(2);
  });

  /**
   * 🔴 **器を組む所を直接見る**(#423)。
   *
   * ⚠ 「見つからなければ塊ごとへ落ちる」枝は、面から押す経路では**一度も通らない**
   *   (`resolveSubUnit` が実際に見つけた要素の添字を渡すので、必ず解決する)。
   *   変異試験 U5 が SURVIVED で教えたので、**関数を直接呼んで**通す ──
   *   通らない枝に判断を書いたまま置かない(CLAUDE.md §2)。
   */
  describe('器を組む(#423)', () => {
    const TABLE = '<table><tbody><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></tbody></table>';
    it('表の行は tr/td の器になり、列数に合わせる', () => {
      const html = blockWithSubSlot(TABLE, 'tr', 1)!;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const slot = tpl.content.querySelector('[data-pkc-row-slot]')!;
      expect(slot.tagName.toLowerCase()).toBe('td');
      expect(slot.getAttribute('colspan')).toBe('2');
      // ⚠ 触っていない行は残っている
      expect(tpl.content.querySelectorAll('tr')).toHaveLength(2);
      expect(tpl.content.textContent).toContain('1');
      expect(tpl.content.textContent, '押した行の字が残っている').not.toContain('3');
    });

    it('箇条書きの項目は li の器になる', () => {
      const html = blockWithSubSlot('<ul><li>あ</li><li>い</li></ul>', 'li', 0)!;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const slot = tpl.content.querySelector('[data-pkc-row-slot]')!;
      expect(slot.tagName.toLowerCase()).toBe('li');
      expect(tpl.content.querySelectorAll('li')).toHaveLength(2);
      expect(tpl.content.textContent).toContain('い');
    });

    /**
     * 🔴 **見つからなければ `null`** ── 呼び側が「塊ごと」へ落ちる合図である。
     * ⚠ ここで元の HTML を返すと、**器がどこにも無い**まま差し替えたことになり、
     *   `open()` が欄を置けずに `false` を返す = **押しても何も起きない**。
     */
    it('🔴 その添字の下位要素が無ければ null(塊ごとへ落ちる合図)', () => {
      expect(blockWithSubSlot(TABLE, 'tr', 9), '無い行で器を組んでいる').toBeNull();
      expect(blockWithSubSlot('<p>ただの段落</p>', 'li', 0)).toBeNull();
    });
  });

  it('リンクや押せるものは奪わない(押せるものは押せたまま)', () => {
    const r = rig('本文に [リンク](#anchor) が在る。');
    openClick(findByText(r.host, 'a', 'リンク'));
    expect(box(r.host)).toBeNull();
    expect(r.swap.isActive).toBe(false);
  });

  it('⑤ 自動で作られる部分(脚注の区切り)は開かず、理由を出す', () => {
    const r = rig(['本文[^a]', '', '[^a]: 注', ''].join('\n'));
    const hr = r.host.querySelector('hr');
    expect(hr).not.toBeNull();
    openClick(hr!);
    expect(box(r.host)).toBeNull();
    expect(r.notes.join('/')).toContain('自動で作られる');
  });
});

describe('RowSwap — 末尾に書き足す(空のノートの入口)', () => {
  it('🔴 空の本文でも、面を押せば行が開く(1 文字も打てない状態にしない)', () => {
    const r = rig('');
    // 描画は空 ── 押す所が無いので、面そのものを押す
    expect(r.host.querySelectorAll('p')).toHaveLength(0);
    click(r.host);
    const ta = box(r.host);
    expect(ta).not.toBeNull();
    expect(ta!.value).toBe('');
    ta!.value = '# はじめての見出し';
    ta!.blur();
    expect(r.body()).toBe('# はじめての見出し');
    expect(findByText(r.host, 'h1', 'はじめての見出し')).toBeTruthy();
  });

  it('本文が在るときは**末尾に足す**(最後の塊を潰さない)', () => {
    const r = rig();
    click(r.host);
    const ta = box(r.host)!;
    ta.value = '書き足した段落。';
    ta.blur();
    const lines = r.body().split('\n');
    expect(lines[12]).toBe('最後の段落。'); // 元の末尾は残っている
    expect(lines[lines.length - 1]).toBe('書き足した段落。');
    expect(findByText(r.host, 'p', '書き足した段落。')).toBeTruthy();
  });

  it('何も打たずに閉じたら、本文も画面も変わらない', () => {
    const r = rig();
    click(r.host);
    box(r.host)!.blur();
    expect(r.body()).toBe(DOC);
    expect(r.commits).toEqual([]);
    expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
  });

  /**
   * 🔴 **`Alt` は余白でも受けない**(着地前レビュー M9)。
   * ⚠ `Alt` は読む面の「追記の入り先」なので、指したつもりで**末尾に空の行が
   *   開く**と、user は「入り先を選んだら本文が変わった」と読む。
   * ⚠ この門を余白の枝の**後ろ**へ移す変異が、これが無いと素通りする。
   */
  it('🔴 Alt を押しながら余白を押しても、行は開かない', () => {
    const r = rig();
    r.host.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, altKey: true }));
    expect(box(r.host), 'Alt+余白で行が開いた').toBeNull();
    // 対照群 ── Alt を離せば開く(空のノートの入口は塞いでいない)
    click(r.host);
    expect(box(r.host)).not.toBeNull();
  });

  it('🔴 確定のためのクリック(余白)で、新しい行が開いてしまわない', () => {
    // ⚠ 描き直しを**溜める** rig ── 実機の窓(確定 → 描き直しが届く前)を作る
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '書き換えた。';
    /**
     * 実機の順序は `mousedown → blur(= 確定)→ click`。blur で確定した直後に
     * 余白の click が届くので、そこで開くと「開いて即閉じる」がちらつく
     * (しかも `this.body` が古いので、届いた描き直しが「外から変わった」と読む)。
     */
    ta.dispatchEvent(new Event('blur'));
    click(r.host);
    expect(box(r.host), '確定のクリックで新しい行を開いた').toBeNull();
    r.flush();
    expect(r.commits).toHaveLength(1);
    expect(r.notes.join('/')).not.toContain('外から本文が変わった');
    expect(findByText(r.host, 'p', '書き換えた。')).toBeTruthy();
  });

  it('描き直しが届いた**後**の余白クリックでは、ちゃんと行が開く', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '書き換えた。';
    ta.dispatchEvent(new Event('blur'));
    r.flush();
    click(r.host);
    expect(box(r.host), '書き足す行が開かない(封じすぎている)').not.toBeNull();
  });
});

describe('RowSwap — 確定と取り消し', () => {
  it('焦点が外れたら 1 回だけ確定し、本文の該当行だけが変わる', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '書き換えた段落。';
    ta.blur();
    expect(r.commits).toEqual([{ start: 2, end: 2, text: '書き換えた段落。' }]);
    expect(r.body().split('\n')[2]).toBe('書き換えた段落。');
    // 描き直しが済んで、入力欄は残っていない
    expect(box(r.host)).toBeNull();
    expect(findByText(r.host, 'p', '書き換えた段落。')).toBeTruthy();
  });

  /**
   * 🔴 **ウィンドウを離れても行を閉じない**(#1163 依頼 305)。実機の順序は、別のアプリやタブへ移ると欄に `blur` が飛び、
   *   `document.activeElement` は欄のまま `document.hasFocus()` が偽になる。ページの中で別の所を押したときは
   *   `activeElement` が欄でなくなる ── 対照群を同じ表に置く(ページ内のクリックは今までどおり確定して閉じる)。
   *   ⚠ happy-dom は `blur` の中の `hasFocus` を実機のようには動かさないので、`hasFocus` だけ差し替える
   *   (`activeElement` は本物の `focus()` で欄に置く)。
   */
  describe('ウィンドウを離れたとき', () => {
    function typeAndLeave(windowFocused: boolean): { r: Rig; ta: HTMLTextAreaElement } {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.focus();
      ta.value = '打ちかけ。日本語の字・全角のＡＢＣ';
      vi.spyOn(document, 'hasFocus').mockReturnValue(windowFocused);
      ta.dispatchEvent(new Event('blur'));
      return { r, ta };
    }
    afterEach(() => vi.restoreAllMocks());

    it('🔴 ウィンドウごと焦点を失ったときは確定せず、行は開いたまま(打った字も残る)', () => {
      const { r, ta } = typeAndLeave(false);
      expect(r.commits, 'ウィンドウを離れただけで確定した').toEqual([]);
      expect(box(r.host), '行が閉じた').toBe(ta);
      expect(ta.value).toBe('打ちかけ。日本語の字・全角のＡＢＣ');
    });

    it('戻ってから別の所を押したときは、今までどおり確定して閉じる', () => {
      const { r, ta } = typeAndLeave(false);
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      ta.blur();
      expect(r.commits).toEqual([{ start: 2, end: 2, text: '打ちかけ。日本語の字・全角のＡＢＣ' }]);
      expect(box(r.host)).toBeNull();
    });

    it('⚠ 対照群 ── ページの中で別の所を押した(ウィンドウは焦点を持っている)ときは確定する', () => {
      const { r } = typeAndLeave(true);
      expect(r.commits).toHaveLength(1);
      expect(box(r.host)).toBeNull();
    });

    it('⚠ 対照群 ── 欄が `activeElement` でない blur は、ウィンドウの焦点が偽でも確定する', () => {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.value = 'かえた';
      ta.blur();
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      ta.dispatchEvent(new Event('blur'));
      expect(r.commits.length).toBeGreaterThanOrEqual(1);
    });
  });

  it('② Escape は確定せず、**描画が戻る**(穴が残らない。打っていたら聞いて、捨てる答えのとき)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '捨てられる文字';
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await answerDialog('dialog-ok');
    expect(r.commits).toEqual([]);
    expect(box(r.host)).toBeNull();
    expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
    expect(findByText(r.host, 'p', '最初の段落。')).toBeTruthy();
  });

  it('② 変えずに確定しても描画が戻る(`commit` が描き直さない経路)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    box(r.host)!.blur();
    // 本文は変わらないので `commit` は描き直しを起こさない ── それでも穴は無い
    expect(r.body()).toBe(DOC);
    expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
    expect(findByText(r.host, 'p', '最初の段落。')).toBeTruthy();
  });

  it('Tab と Ctrl+Enter でも確定する', () => {
    for (const ev of [
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
    ]) {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.value = 'かえた';
      ta.dispatchEvent(ev);
      expect(r.commits).toHaveLength(1);
    }
  });

  /**
   * 🔴 **表のセルの中の Tab は、次のセルへ進む**(台帳 #1852 / 依頼 200。Gemini 回答 = 全文の編集と揃える)。
   * 対照群: 最後のセルの Tab・最初のセルの Shift+Tab・表の外は、今までどおり行の確定。
   */
  describe('表のセルの中の Tab(依頼 200)', () => {
    const tab = (ta: HTMLTextAreaElement, shiftKey = false): KeyboardEvent => {
      const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
      ta.dispatchEvent(e);
      return e;
    };
    const openRow = (r: Rig): HTMLTextAreaElement => {
      openClick(findByText(r.host, 'tr', '3'));
      const ta = box(r.host)!;
      expect(ta.value, '前提: 表の行が開いている').toBe('| 3 | 4 |');
      return ta;
    };

    it('最初のセルの Tab は次のセルへ進み、行は確定しない。Shift+Tab で戻る', () => {
      const r = rig();
      const ta = openRow(r);
      ta.value = '| 3x | 4 |';
      ta.setSelectionRange(3, 3);
      const e = tab(ta);
      expect(e.defaultPrevented).toBe(true);
      expect(r.commits, '確定した ── セルへ進んでいない').toEqual([]);
      expect(ta.value.slice(ta.selectionStart, ta.selectionEnd)).toBe('4');
      tab(ta, true);
      expect(r.commits).toEqual([]);
      expect(ta.value.slice(ta.selectionStart, ta.selectionEnd)).toBe('3x');
    });

    it('対照群: 最後のセルの Tab と、最初のセルの Shift+Tab は行の確定', () => {
      const r = rig();
      const ta = openRow(r);
      ta.value = '| 3 | 44 |';
      ta.setSelectionRange(8, 8);
      tab(ta);
      expect(r.commits).toHaveLength(1);
      const r2 = rig();
      const ta2 = openRow(r2);
      ta2.value = '| 33 | 4 |';
      ta2.setSelectionRange(3, 3);
      tab(ta2, true);
      expect(r2.commits).toHaveLength(1);
    });

    it('対照群: 表でない行の Tab は行の確定', () => {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.value = 'かえた';
      tab(ta);
      expect(r.commits).toHaveLength(1);
    });
  });

  it('🔴 確定で入力欄を外した瞬間の `blur` で、二重に確定しない(再入)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = 'かえた';
    chromiumRemove(ta);
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(r.commits, '同じ編集が 2 回確定した').toHaveLength(1);
    r.flush();
    expect(findByText(r.host, 'p', 'かえた')).toBeTruthy();
    expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
  });

  /**
   * 🔴 **`dispose` が、欄を外す最中の `blur` に先を越される**(#1219)。
   *
   * 直す前は `active?.textarea.remove(); active = null;` の順で、`blur`(→ 確定 →
   * 欄を外して塊を作り直す)が先に走り、戻ってきた外側の `remove()` が
   * `NotFoundError` を投げた。⚠ 上の再入の test の stub は `remove → blur` の順で
   * **実機と逆**だったので、この順序は 1 度も通っていなかった(`chromiumRemove` が実機の順)。
   */
  describe('dispose(#1219)', () => {
    it('🔴 打ちかけの字は 1 回だけ確定され、例外を投げず、活性が残らない', () => {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.value = '打ちかけ';
      chromiumRemove(ta);
      expect(() => r.swap.dispose()).not.toThrow();
      expect(r.commits, '打ちかけが消えた / 二重に確定した').toEqual([
        { start: 2, end: 2, text: '打ちかけ' },
      ]);
      expect(r.swap.isActive).toBe(false);
      expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
      expect(r.host.querySelector('textarea')).toBeNull();
    });

    it('何も打っていなければ確定は 0 回(対照群)── それでも例外は出ない', () => {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      chromiumRemove(box(r.host)!);
      expect(() => r.swap.dispose()).not.toThrow();
      expect(r.commits).toEqual([]);
      expect(r.swap.isActive).toBe(false);
      // 塊は描画へ戻っている(穴が残らない)
      expect(findByText(r.host, 'p', '最初の段落。')).toBeTruthy();
    });

    it('🔴 変換中でも打ちかけを確定する(後から `compositionend` を聴く者が居ない)', () => {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.dispatchEvent(new Event('compositionstart'));
      ta.value = 'にほんご';
      expect(r.swap.isComposing).toBe(true);
      chromiumRemove(ta);
      expect(() => r.swap.dispose()).not.toThrow();
      expect(r.commits, '変換中の字が消えた').toEqual([{ start: 2, end: 2, text: 'にほんご' }]);
      expect(r.swap.isActive).toBe(false);
    });

    it('🔴 ダイアログが開いていても打ちかけを確定する(見送ると blur も聴く者も居ない)', () => {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.value = '打ちかけ';
      chromiumRemove(ta);
      dialogState.open = true;
      try {
        // 対照群: 普通の確定(blur)はダイアログ中は見送る ── 規則が生きていること
        expect(r.swap.commitActive()).toBe(false);
        expect(r.commits).toEqual([]);
        expect(() => r.swap.dispose()).not.toThrow();
      } finally {
        dialogState.open = false;
      }
      expect(r.commits, 'ダイアログ中の打ちかけが消えた').toEqual([
        { start: 2, end: 2, text: '打ちかけ' },
      ]);
      expect(r.swap.isActive).toBe(false);
    });

    it('🔴 2 回呼んでも確定は増えない(活性が残らない)', () => {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.value = '打ちかけ';
      chromiumRemove(ta);
      r.swap.dispose();
      r.swap.dispose();
      expect(r.commits).toHaveLength(1);
    });
  });

  it('別の行をクリックすると、前の行が確定してから開く', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = 'ひとつめを書き換え';
    openClick(findByText(r.host, 'p', '最後の段落。'));
    expect(r.commits).toEqual([{ start: 2, end: 2, text: 'ひとつめを書き換え' }]);
    expect(box(r.host)!.value).toBe('最後の段落。');
  });
});

describe('RowSwap — 範囲差し替え(S6)', () => {
  it('🔴 全文を 1 つの入力欄にできる(今日の編集画面が縮退形になる)', () => {
    const r = rig();
    expect(r.swap.activateAll()).toBe(true);
    const ta = box(r.host)!;
    // 🔴 本文が**丸ごと**入っている(先頭も末尾も落ちていない)
    expect(ta.value).toBe(DOC);
    expect(r.swap.activeRange).toEqual({ start: 0, end: 12 });
    // 描画済みの塊は全部 SLOT に置き換わっている(2 つの画面が同居しない)
    expect(r.host.querySelectorAll('p')).toHaveLength(0);
    expect(r.host.querySelectorAll('table')).toHaveLength(0);
    expect(r.host.querySelectorAll('[data-pkc-row-slot]')).toHaveLength(1);
  });

  /**
   * 🔴 #2159 §2 ── **最初の描き直し(`update`)が届く前に「全文を編集」を押す**(本文を描くワーカーが冷えている最初の 1 回)。
   *   ⚠ 直す前は塊の表が空なのを「空のノート」と読み、末尾に足す空の行を開いていた ── 届いた描き直しが「外から本文が変わった」と
   *   してそれを閉じ、押しても何も起きなかった(実ブラウザで再現)。🔑 予約に回し、着弾後に本文の全部を開く。
   */
  it('🔴 最初の描き直しの前に押した「全文を編集」は予約され、着弾後に本文の全部で開く(空の行を開いて閉じない)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const notes: string[] = [];
    const swap = new RowSwap(host, { commit: vi.fn(), notify: (m) => notes.push(m), onInserted: () => {} });
    expect(swap.activateAll()).toBe(true);
    expect(swap.pendingAll, '予約に回っていない(押した直後の処理中が出せない)').toBe(true);
    expect(swap.isActive, '描き直しの前に空の行を開いた').toBe(false);
    expect(host.querySelector('[data-pkc-field="row-source"]')).toBeNull();
    const { html, ranges } = renderMarkdownWithRanges(DOC);
    swap.update(DOC, html, ranges);
    const ta = box(host)!;
    expect(ta, '着弾後に開かない').not.toBeNull();
    expect(ta.value).toBe(DOC);
    expect(ta.hasAttribute('data-pkc-row-whole')).toBe(true);
    expect(swap.pendingAll).toBe(false);
    expect(notes, '開いた欄を「外から本文が変わった」で閉じた').toEqual([]);
    swap.dispose();
    host.remove();
  });

  it('🔴 全文を書き換えて確定すると、本文が丸ごと入れ替わる', () => {
    const r = rig();
    r.swap.activateAll();
    const ta = box(r.host)!;
    ta.value = '# 新しい題\n\n作り直した本文。';
    ta.blur();
    expect(r.body()).toBe('# 新しい題\n\n作り直した本文。');
    expect(findByText(r.host, 'h1', '新しい題')).toBeTruthy();
    expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
  });

  it('全文を開いて何も変えずに閉じたら、描画がそのまま戻る', () => {
    const r = rig();
    r.swap.activateAll();
    box(r.host)!.blur();
    expect(r.body()).toBe(DOC);
    expect(r.commits).toEqual([]);
    expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
    // 🔴 全部の塊が戻っている(まとめて置いた HTML が再分割されている)
    expect(findByText(r.host, 'h1', '題')).toBeTruthy();
    expect(r.host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(r.host.querySelectorAll('li')).toHaveLength(2);
    expect(findByText(r.host, 'p', '最後の段落。')).toBeTruthy();
  });

  /**
   * 🔴 **折り返した先も数える**(2026-08-15、user 報告「1 行の選択をすると表示が
   * 適切なサイズのテキストブロックにならないため編集しにくい」)。
   *
   * ⚠ happy-dom は版面を持たない(`scrollHeight` も `line-height` も出ない)ので、
   * **値を差して分岐を実際に走らせる** ── 走らせないと「測れないから 0」と
   * 「折り返しが無いから 0」が見分けられず、この分岐は 1 度も通らないまま緑になる。
   */
  it('🔴 折り返して溢れたぶんだけ箱を伸ばす(改行の数で決めない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    expect(ta.value.includes('\n'), '前提: 改行を持たない塊で見ていない').toBe(false);
    expect(Number(ta.rows), '版面が測れない環境では改行の数のまま').toBe(1);

    /**
     * 版面を差す: 1 行 20px の箱(20px)に 55px の中身 ── 溢れは 35px。
     * ⚠ **端数を残す**(35 / 20 = 1.75)── 割り切れる値にすると、切り上げを
     * 切り捨てに変える誤りが**同じ答えを出して**生き延びる。
     */
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === ta
        ? ({ lineHeight: '20px' } as unknown as CSSStyleDeclaration)
        : real(el as Element, pseudo),
    );
    Object.defineProperty(ta, 'clientHeight', { value: 20, configurable: true });
    Object.defineProperty(ta, 'scrollHeight', { value: 55, configurable: true });
    try {
      ta.dispatchEvent(new Event('input'));
      expect(Number(ta.rows), '折り返した 2 行ぶんを足していない').toBe(3);
      expect(ta.hasAttribute('data-pkc-scroll'), '上限に届いていないのに箱の中で scroll させている').toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('🔴 折り返しても上限は超えない(超えたら箱の中で scroll)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === ta
        ? ({ lineHeight: '20px' } as unknown as CSSStyleDeclaration)
        : real(el as Element, pseudo),
    );
    // 1 行の箱に 200 行ぶん(4000px)── 上限 40 を超える
    Object.defineProperty(ta, 'clientHeight', { value: 20, configurable: true });
    Object.defineProperty(ta, 'scrollHeight', { value: 4000, configurable: true });
    try {
      ta.dispatchEvent(new Event('input'));
      expect(Number(ta.rows)).toBe(40);
      expect(ta.getAttribute('data-pkc-scroll'), '上限に当たったのに箱の中で scroll しない').toBe('1');
    } finally {
      vi.restoreAllMocks();
    }
  });

  /**
   * ⚠ **これは「見え方」ではなく「測りに行かないこと」を守る test** である
   * (変異試験で `logical < ROWS_CAP` の門を外しても DOM は 1 ミリも変わらなかった
   * ── 上限に当たっている以上 `rows` も印も同じになるので、**出力では殺せない**)。
   * 🔑 門の目的は打鍵ごとの reflow を増やさないことなので、**測ったかどうか**を見る。
   */
  it('🔴 上限に届いている塊では、折り返しを測りに行かない(打鍵ごとの reflow を増やさない)', () => {
    const r = rig(Array.from({ length: 200 }, (_, i) => `段落 ${i}。`).join('\n\n'));
    const real = window.getComputedStyle.bind(window);
    let measured = 0;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      if (el instanceof HTMLTextAreaElement) measured += 1;
      return real(el as Element, pseudo);
    });
    try {
      r.swap.activateAll();
      const ta = box(r.host)!;
      expect(Number(ta.rows)).toBe(40);
      measured = 0;
      ta.dispatchEvent(new Event('input'));
      expect(measured, '上限に届いているのに版面を測っている').toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  /**
   * 🔴 **行の高さが読めない版面で数を作らない**。`line-height: normal` は
   * `parseFloat` で NaN になる ── そのまま割ると `rows` に NaN を代入することになり、
   * **箱の高さごと壊れる**。⚠ happy-dom では溢れが常に 0 なのでこの門は素通りする
   * (= 出力では殺せない)。だから**溢れを差してから**読めない高さを渡す。
   */
  /**
   * 🔴 **伸ばすのをブラウザに任せられるときは、行数を書かず、高さも測らない**(#1467)。
   * ⚠ 測ると配置が強制され、行数を書くともう 1 度汚れる ── 20,000 行の編集で 1 打鍵に 3 回の配置
   *   (trace)。happy-dom は `field-sizing` を持たないので、`CSS.supports` を差して分岐を通す。
   */
  it('🔴 field-sizing が効くなら、打鍵で rows を書かず scrollHeight も読まない', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    // ⚠ 本物のブラウザと同じく、ありえない値には偽を返す(happy-dom の本物は何でも真)
    vi.stubGlobal('CSS', {
      supports: (p: string, v?: string) => p === 'field-sizing' && v === 'content',
    });
    let read = 0;
    Object.defineProperty(ta, 'scrollHeight', {
      get: () => {
        read += 1;
        return 55;
      },
      configurable: true,
    });
    const before = ta.getAttribute('rows');
    try {
      ta.value = 'いち\nに\nさん';
      ta.dispatchEvent(new Event('input'));
      expect(read, '任せられるのに高さを測っている(配置を強制する)').toBe(0);
      expect(ta.getAttribute('rows'), '任せられるのに rows を書いている(配置を汚す)').toBe(before);
      expect(ta.hasAttribute('data-pkc-autosize'), 'CSS に任せる印が無い').toBe(true);
      expect(ta.style.getPropertyValue('--pkc-autosize-cap'), '上限の行数を CSS へ渡していない').toBe('40');
      expect(ta.hasAttribute('data-pkc-scroll')).toBe(false);
      // 上限を超えたら箱の中で送る印(変わるときだけ書く)
      ta.value = Array.from({ length: 45 }, (_, i) => `行 ${i}`).join('\n');
      ta.dispatchEvent(new Event('input'));
      expect(ta.getAttribute('data-pkc-scroll'), '上限を超えたのに箱の中で送る印が無い(値は 1)').toBe('1');
      ta.value = '短い';
      ta.dispatchEvent(new Event('input'));
      expect(ta.hasAttribute('data-pkc-scroll'), '上限を下回ったのに印が残る').toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /** 🔑 対応しているかは窓ごとに 1 回だけ聞く(#1087。打鍵のたびに 2 回聞いていた)。 */
  it('🔑 打鍵を重ねても、CSS.supports は最初の 1 回ぶん(2 回)しか呼ばない', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    let asked = 0;
    vi.stubGlobal('CSS', {
      supports: (p: string, v?: string) => {
        asked += 1;
        return p === 'field-sizing' && v === 'content';
      },
    });
    try {
      for (const v of ['い', 'いち', 'いち\nに', 'いち\nに\nさん']) {
        ta.value = v;
        ta.dispatchEvent(new Event('input'));
      }
      expect(ta.hasAttribute('data-pkc-autosize'), '前提: 任せる経路を通っていない').toBe(true);
      expect(asked, '打鍵のたびに聞き直している').toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('field-sizing が効かないなら、これまでどおり rows を数える(対照群)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    vi.stubGlobal('CSS', { supports: () => false });
    try {
      ta.value = 'いち\nに\nさん';
      ta.dispatchEvent(new Event('input'));
      expect(Number(ta.rows)).toBe(3);
      expect(ta.hasAttribute('data-pkc-autosize')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('🔴 行の高さが読めない版面では、折り返しを数えない', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el === ta
        ? ({ lineHeight: 'normal' } as unknown as CSSStyleDeclaration)
        : real(el as Element, pseudo),
    );
    Object.defineProperty(ta, 'clientHeight', { value: 20, configurable: true });
    Object.defineProperty(ta, 'scrollHeight', { value: 55, configurable: true });
    try {
      ta.dispatchEvent(new Event('input'));
      expect(Number(ta.rows), '高さが読めないのに数を作っている(rows が壊れる)').toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('高さには上限を置く(5000 行の箱を作らない)', () => {
    const long = Array.from({ length: 200 }, (_, i) => `段落 ${i}。`).join('\n\n');
    const r = rig(long);
    r.swap.activateAll();
    const ta = box(r.host)!;
    expect(ta.value.split('\n').length).toBeGreaterThan(100);
    expect(Number(ta.rows), '中身の行数ぶんの箱を作っている').toBeLessThanOrEqual(40);
    expect(ta.getAttribute('data-pkc-scroll'), '箱の中で scroll させていない').toBe('1');
  });

  it('Shift+クリックで範囲を広げる(2 つの塊が 1 つの入力欄になる)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    expect(r.swap.activeRange).toEqual({ start: 2, end: 2 });
    // 表まで広げる
    const tr = findByText(r.host, 'tr', '3');
    // ⚠ **`mousedown`** で受ける(実機は `click` まで待つと blur が先に走って
    //    「広げる元」が消える ── 2026-08-05 に smoke が拾った)
    // 🔴 **既定を止めている**ことまで見る ── 止めないと直後の焦点移動で
    //    blur → 確定が走り、開いた範囲がその場で閉じる(実機だけで起きる)
    expect(shiftDown(tr), '既定を止めていない(焦点が外れて範囲が閉じる)').toBe(true);
    expect(r.swap.activeRange).toEqual({ start: 2, end: 7 });
    expect(box(r.host)!.value).toBe(DOC.split('\n').slice(2, 8).join('\n'));
    // 広げた範囲を書き換えて確定 ── その範囲だけが変わる
    box(r.host)!.value = 'まとめて 1 行に。';
    box(r.host)!.blur();
    expect(r.body()).toBe(['# 題', '', 'まとめて 1 行に。', '', '- 一つめ', '- 二つめ', '', '最後の段落。'].join('\n'));
  });

  it('🔴 打ち替えた後は広げない(古い行番号で範囲を作らない)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '打ち替えた。';
    const tr = findByText(r.host, 'tr', '3');
    shiftDown(tr);
    // 確定はした / 範囲は広げていない / 理由が出ている
    expect(r.commits).toEqual([{ start: 2, end: 2, text: '打ち替えた。' }]);
    expect(r.swap.isActive).toBe(false);
    expect(r.notes.join('/')).toContain('もう一度 Shift+クリック');
    r.flush();
    expect(findByText(r.host, 'p', '打ち替えた。')).toBeTruthy();
  });

  it('🔴 範囲を開いたまま描き直しを受けても、閉じれば全部戻る', () => {
    const r = rig();
    r.swap.activateAll();
    const ta = box(r.host)!;
    // 同じ本文の描き直しが届く(封印明け・外からの再描画)
    r.render(DOC);
    // 入力欄は生きていて、描画の塊は 1 つも復活していない
    expect(box(r.host)).toBe(ta);
    expect(r.host.querySelectorAll('p')).toHaveLength(0);
    expect(r.host.querySelectorAll('[data-pkc-row-slot]')).toHaveLength(1);
    // 閉じると**全部**戻る(1 塊ぶんしか覚えていないと、ここで本文が消える)
    ta.blur();
    expect(r.host.querySelector('[data-pkc-row-slot]')).toBeNull();
    expect(findByText(r.host, 'h1', '題')).toBeTruthy();
    expect(r.host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(r.host.querySelectorAll('li')).toHaveLength(2);
    expect(findByText(r.host, 'p', '最後の段落。')).toBeTruthy();
  });

  it('🔴 先頭に空行が在る本文でも、全文選択は本当に全部入る', () => {
    // ⚠ 塊の持つ行から範囲を出すと、**先頭の空行が落ちる**(fixture の非ゼロ次元)
    const body = ['', '', '# 題', '', '本文。', ''].join('\n');
    const r = rig(body);
    expect(r.swap.activateAll()).toBe(true);
    expect(box(r.host)!.value).toBe(['', '', '# 題', '', '本文。'].join('\n'));
    expect(r.swap.activeRange).toEqual({ start: 0, end: 4 });
  });

  it('🔴 範囲を後ろへ広げてから手前へ広げても、後ろ端が落ちない', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    shiftDown(findByText(r.host, 'tr', '3')); // 2..7 へ広げた
    expect(r.swap.activeRange).toEqual({ start: 2, end: 7 });
    // 手前(見出し)へ広げる ── 後ろ端 7 は保たれるべき
    shiftDown(findByText(r.host, 'h1', '題'));
    expect(r.swap.activeRange, '広げた後ろ端が落ちた').toEqual({ start: 0, end: 7 });
    expect(box(r.host)!.value).toBe(DOC.split('\n').slice(0, 8).join('\n'));
  });

  it('空の本文で全文を開くと、末尾に書き足す形になる(空の箱を出さない)', () => {
    const r = rig('');
    expect(r.swap.activateAll()).toBe(true);
    const ta = box(r.host)!;
    expect(ta.value).toBe('');
    ta.value = '書き始めた。';
    ta.blur();
    expect(r.body()).toBe('書き始めた。');
  });
});

describe('RowSwap — 日本語入力の契約', () => {
  it('③ 封印中は描画を当てない(ノードを動かさない)。解けたら保留の 1 件が流れる', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.dispatchEvent(new Event('compositionstart'));
    expect(r.swap.isComposing).toBe(true);
    const h1 = findByText(r.host, 'h1', '題');
    // 封印中に描画が届く(同じ本文の描き直し ── 続けて編集できる側)
    const { html, ranges } = renderMarkdownWithRanges(DOC);
    expect(r.swap.update(DOC, html, ranges).ok).toBe(true);
    // ⚠ **当てていない**(同じ実体・入力欄も生きている)
    expect(findByText(r.host, 'h1', '題')).toBe(h1);
    expect(box(r.host)).toBe(ta);
    // 封印が解けたら保留していた 1 件が流れる ── それでも入力欄は同じ実体
    ta.dispatchEvent(new Event('compositionend'));
    expect(box(r.host)).toBe(ta);
    expect(r.swap.isActive).toBe(true);
  });

  it('③ 封印中に**外から本文が変わった**ら、解けた時点で閉じる(継ぎ足さない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.dispatchEvent(new Event('compositionstart'));
    const other = DOC.replace('# 題', '# 題(外から変えた)');
    const { html, ranges } = renderMarkdownWithRanges(other);
    expect(r.swap.update(other, html, ranges).ok).toBe(true);
    // 封印中は当てない(見出しは古いまま)
    expect(r.host.querySelector('h1')!.textContent).not.toContain('外から変えた');
    ta.dispatchEvent(new Event('compositionend'));
    // 保留が流れて、行は閉じる
    expect(r.host.querySelector('h1')!.textContent).toContain('外から変えた');
    expect(r.swap.isActive).toBe(false);
    expect(r.commits).toEqual([]);
    expect(r.notes.join('/')).toContain('外から本文が変わった');
  });

  it('③ `compositionend` は確定ではない(変換の取り消しでも出る)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.dispatchEvent(new Event('compositionstart'));
    ta.dispatchEvent(new Event('compositionend'));
    expect(r.commits).toEqual([]);
    expect(r.swap.isActive).toBe(true);
  });

  it('③ 変換中の `blur` は同期で確定せず、`compositionend` の後に 1 回だけ確定する', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.dispatchEvent(new Event('compositionstart'));
    ta.value = 'にほんご';
    ta.dispatchEvent(new Event('blur'));
    expect(r.commits).toEqual([]); // ⚠ ここで確定すると変換中の文字が落ちる
    ta.dispatchEvent(new Event('compositionend'));
    expect(r.commits).toEqual([{ start: 2, end: 2, text: 'にほんご' }]);
  });

  it('③ 変換中のキーは全部 IME のもの ── **奪わない**(既定を止めない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.dispatchEvent(new Event('compositionstart'));
    for (const key of ['Escape', 'Tab', 'Enter']) {
      const ev = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      ta.dispatchEvent(ev);
      /**
       * 🔴 ここが観測点。「確定しなかった」だけを見ると素通りする
       * ── `preventDefault` を撃つと、**IME の変換確定・取り消しが効かなくなる**
       * (確定も取り消しも起こらないので、下流の assert では見えない)。
       */
      expect(ev.defaultPrevented, `${key} を奪っている`).toBe(false);
    }
    expect(r.commits).toEqual([]);
    expect(r.swap.isActive).toBe(true);
    expect(r.swap.isComposing).toBe(true);
  });

  it('③ keyCode 229(isComposing が false の確定直後の keydown)でも奪わない(#1087)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '';
    for (const key of ['Escape', 'Tab', '(']) {
      const ev = new KeyboardEvent('keydown', {
        key,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
        isComposing: false,
      });
      ta.dispatchEvent(ev);
      expect(ev.defaultPrevented, `${key} を奪っている`).toBe(false);
    }
    expect(ta.value, '括弧が補われている').toBe('');
    expect(r.swap.isActive, 'Escape で行が閉じている').toBe(true);
    // 対照群: keyCode 229 でなければ Escape は行を閉じる(上の assert が空振りでないこと)
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    ta.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    // 打った字(ここでは原文を空にした)があるので、捨てる答えをして初めて閉じる(E5)
    await answerDialog('dialog-ok');
    expect(r.swap.isActive).toBe(false);
  });

  it('③ 変換中に auto pair の記号を打っても、IME から奪わない', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '';
    ta.dispatchEvent(new Event('compositionstart'));
    const ev = new KeyboardEvent('keydown', {
      key: '「',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    ta.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(ta.value).toBe('');
  });

  it('③ 安全弁: 変換中なのに焦点が外れていたら封印を解く(永久固着の防止)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.dispatchEvent(new Event('compositionstart'));
    expect(r.swap.isComposing).toBe(true);
    // `compositionend` が来ないまま焦点が外れた(DOM を触られたときに起きる)
    const other = document.createElement('input');
    document.body.append(other);
    other.focus();
    ta.dispatchEvent(new Event('focusout'));
    expect(r.swap.isComposing).toBe(false);
  });
});

describe('RowSwap — 外から描画が届いたとき', () => {
  it('④ 同じ本文の描き直しでは、活性の入力欄が同じ実体で残る(pin が効いている)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const h1 = findByText(r.host, 'h1', '題');
    const last = findByText(r.host, 'p', '最後の段落。');
    const { html, ranges } = renderMarkdownWithRanges(DOC);
    expect(r.swap.update(DOC, html, ranges).ok).toBe(true);
    expect(box(r.host)).toBe(ta); // 🔴 作り直されていない = 打っている途中が消えない
    expect(ta.value).toBe('最初の段落。');
    expect(findByText(r.host, 'h1', '題')).toBe(h1);
    expect(findByText(r.host, 'p', '最後の段落。')).toBe(last);
    expect(r.swap.activeRange).toEqual({ start: 2, end: 2 });
  });

  it('④ 🔴 外から本文が差し替わったら、編集していた行を閉じて理由を出す', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最後の段落。'));
    const ta = box(r.host)!;
    ta.value = '打ちかけの文字';
    // 行がずれる本文が外から届く(取り込み・別タブの保存など)
    const next = ['# 題', '', '上に足した段落。', '', ...DOC.split('\n').slice(2)].join('\n');
    const { html, ranges } = renderMarkdownWithRanges(next);
    expect(r.swap.update(next, html, ranges).ok).toBe(true);
    // 🔴 継ぎ足していない(古い行番号で splice すると無関係な行を潰す)
    expect(r.commits).toEqual([]);
    expect(r.swap.isActive).toBe(false);
    expect(box(r.host)).toBeNull();
    expect(r.notes.join('/')).toContain('外から本文が変わった');
    expect(findByText(r.host, 'p', '最後の段落。')).toBeTruthy();
  });

  it('新しく入った塊だけを `inserted` で返す(図の焼き直しを起こさない)', () => {
    const r = rig();
    const next = DOC.replace('最後の段落。', '書き換えた最後。');
    const { html, ranges } = renderMarkdownWithRanges(next);
    const out = r.swap.update(next, html, ranges);
    expect(out.ok).toBe(true);
    expect(out.inserted).toHaveLength(1);
    expect(out.inserted[0]!.textContent).toContain('書き換えた最後。');
  });
});

describe('RowSwap — 開放終端 と auto pair', () => {
  it('打っている最中に閉じていない ``` を見つけて印を付ける', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    expect(slot.hasAttribute('data-pkc-open-end')).toBe(false);
    ta.value = '```js';
    ta.dispatchEvent(new Event('input'));
    expect(slot.getAttribute('data-pkc-open-end')).toBe('fence');
    // 閉じたら印が消える
    ta.value = '```js\nconst a = 1;\n```';
    ta.dispatchEvent(new Event('input'));
    expect(slot.hasAttribute('data-pkc-open-end')).toBe(false);
  });

  it('閉じないまま確定したら**確定はする**が、理由を出す(移動できない罠にしない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '```js';
    ta.blur();
    expect(r.commits).toEqual([{ start: 2, end: 2, text: '```js' }]);
    expect(r.notes.join('/')).toContain('閉じていない');
  });

  it('行内の閉じ待ち(`**`)にも印を付ける ── ただしブロックとは別の値', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    ta.value = '**太字を打ちかけ';
    ta.dispatchEvent(new Event('input'));
    expect(slot.getAttribute('data-pkc-open-end')).toBe('inline');
  });

  it('🔴 auto pair: 行頭で ``` を打ち切ると閉じが次の行に入り、開放終端が消える', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    // 行頭に 2 つ在る状態(1・2 つ目は補わないのでブラウザが打った形)
    ta.value = '``';
    ta.setSelectionRange(2, 2);
    ta.dispatchEvent(new Event('input'));
    // 前提: この時点では閉じ待ちに見えていない(偶数個なので行内の対として釣り合う)
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: '`', bubbles: true, cancelable: true }));
    expect(ta.value).toBe('```\n```');
    expect(ta.selectionStart, 'caret が言語を打てる位置に無い').toBe(3);
    expect(Number(ta.rows), '高さが中身に追いついていない').toBe(2);
    // 🔴 閉じが入ったので開放終端の印は付かない(そもそも作らせないのが趣旨)
    expect(slot.hasAttribute('data-pkc-open-end')).toBe(false);
    // 確定しても「閉じていない」とは言われない
    ta.blur();
    expect(r.notes.join('/')).not.toContain('閉じていない');
  });

  it('🔴 auto pair が無ければ ``` は閉じ待ちになる(上の test が空振りでない証拠)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    // 補完を通さずに `` ``` `` だけを置く(= 昔の挙動)
    ta.value = '```';
    ta.dispatchEvent(new Event('input'));
    expect(slot.getAttribute('data-pkc-open-end')).toBe('fence');
  });

  it('auto pair: 対の記号を打つと閉じが入り、caret は中に置かれる', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '';
    ta.setSelectionRange(0, 0);
    const ev = new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true });
    ta.dispatchEvent(ev);
    expect(ta.value).toBe('[]');
    expect(ta.selectionStart).toBe(1);
    expect(ev.defaultPrevented).toBe(true);
  });

  /**
   * 🔴 **閉じを打っても増えない**(2026-08-21、cowork 実機レポート #15)。
   *
   * ⚠ 直す前の test は「`[` を打って `[]` になる」で**そこで終わっていた** ──
   *   **次の打鍵を 1 つも進めていない**ので、`]` を打つと `[]]` になることを
   *   誰も見ていなかった(CLAUDE.md §2「経路が一度も通っていない」)。
   * ⚠ ここは DOM 側の主張である ── **通り抜けでは `insertText` を呼ばない**
   *   (空文字を `execCommand` で撃つと undo の粒度が変わる)。
   *   `input` event の回数で「挿していない」を観測する。
   */
  it('🔴 auto pair: 閉じを打つと通り抜ける(挿さない・本文が増えない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '';
    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }));
    expect(ta.value, '前提が崩れている').toBe('[]');
    expect(ta.selectionStart).toBe(1);

    let inputs = 0;
    ta.addEventListener('input', () => (inputs += 1));
    const ev = new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true });
    ta.dispatchEvent(ev);
    expect(ta.value, '閉じが二重になった').toBe('[]');
    expect(ta.selectionStart, 'caret が閉じの右へ進んでいない').toBe(2);
    expect(ev.defaultPrevented, 'ブラウザにそのまま打たせてしまっている').toBe(true);
    expect(inputs, '通り抜けなのに挿している(undo の粒度が変わる)').toBe(0);
  });

  it('auto pair: 選択があるときは**囲む**(選択が消えない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = 'ここ';
    ta.setSelectionRange(0, 2);
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: '「', bubbles: true, cancelable: true }));
    expect(ta.value).toBe('「ここ」');
    expect(ta.selectionStart).toBe(1);
    expect(ta.selectionEnd).toBe(3);
  });

  /**
   * 🔴 **Ctrl / Cmd を押した `[` は字ではない**(#1166)── 字下げを戻す `Ctrl+[` で
   * `[]` が入った(実ブラウザで実測)。対照群:同じ `[` を素で打てば入る(上)/
   * `Ctrl`+`Alt`(一部の配列の AltGr)で打った `[` は字なので補う。
   */
  it('🔴 auto pair: Ctrl / Cmd を押した `[` では補わない', () => {
    for (const mod of [{ ctrlKey: true }, { metaKey: true }]) {
      const r = rig();
      openClick(findByText(r.host, 'p', '最初の段落。'));
      const ta = box(r.host)!;
      ta.value = '';
      ta.setSelectionRange(0, 0);
      const ev = new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true, ...mod });
      ta.dispatchEvent(ev);
      expect(ta.value, `${Object.keys(mod)[0]} で括弧が入った`).toBe('');
    }
  });

  it('対照群:Ctrl+Alt(AltGr)で打った `[` は字なので補う', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '';
    ta.setSelectionRange(0, 0);
    ta.dispatchEvent(
      new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true, ctrlKey: true, altKey: true }),
    );
    expect(ta.value).toBe('[]');
  });

});

describe('RowSwap — 端で同じ向きに 2 回押すと隣の塊へ(#524。user 指示 2026-08-28)', () => {
  /**
   * 🔴 **2026-08-28 に主張を裏返した。**
   *
   * 以前は `Alt+↑ / Alt+↓` だった(2026-08-15、user 指示「操作の暴発を防ぐ動線が
   * 欲しい」)。⚠ その前の素のキー版は **改行の有無**で端を判定していたので、
   * 改行を持たない長い段落では**箱のどこに居ても隣へ飛んだ**(user 報告の暴発)。
   *
   * 🔑 いまは判定が違う ── **既定に任せてから caret の着地点を見る**。
   * ブラウザは `↑` を端の行で押すと caret を `0` へ、`↓` を最終行で押すと末尾へ
   * 動かすので、**折り返しが在っても正しく端が分かる**(改行では分からなかった)。
   * ⚠ そして**暴発は 2 回という数で防ぐ** ── Alt を覚えなくてよくなった。
   *
   * ⚠ **happy-dom は ↑↓ で caret を動かさない。** だからこの file が測れるのは
   *   「**端に居るとき**の数え方」だけである ── 🔴 **折り返しの途中で飛ばないこと**は
   *   実ブラウザでしか測れないので `tests/smoke/row-edit.smoke.spec.ts` が見る
   *   (CLAUDE.md §2「本命の分岐を unit は 1 度も通らないことがある」)。
   */
  const press = async (
    ta: HTMLTextAreaElement,
    key: 'ArrowDown' | 'ArrowUp',
    init: KeyboardEventInit = {},
  ): Promise<KeyboardEvent> => {
    const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    ta.dispatchEvent(ev);
    // ⚠ 判定は**既定の後**なので 1 tick 待つ(実装が `setTimeout(0)` で見る)
    await new Promise((r) => setTimeout(r, 0));
    return ev;
  };

  it('🔴 最終行で ↓ を 2 回 ── 1 回目は移らず、2 回目で次の塊が開く(caret は先頭)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '書き換えた。'; // 行数は変わらない
    ta.setSelectionRange(ta.value.length, ta.value.length);

    // 🔴 **対照群 ── 1 回では移らない**(これが無いと「常に飛ぶ」実装でも通る)
    await press(ta, 'ArrowDown');
    expect(box(r.host), '1 回目で隣の塊へ飛んでいる').toBe(ta);
    expect(r.commits, '1 回目で確定している').toEqual([]);

    await press(ta, 'ArrowDown');
    // 確定は 1 回・次の塊(表)が開いている
    expect(r.commits).toEqual([{ start: 2, end: 2, text: '書き換えた。' }]);
    const next = box(r.host)!;
    expect(next.value).toBe(DOC.split('\n').slice(4, 8).join('\n'));
    expect(r.swap.activeRange).toEqual({ start: 4, end: 7 });
    expect(next.selectionStart, 'caret が先頭に無い').toBe(0);
  });

  it('🔴 先頭行で ↑ を 2 回 ── 前の塊が開く(caret は末尾)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最後の段落。'));
    const ta = box(r.host)!;
    ta.setSelectionRange(0, 0);
    await press(ta, 'ArrowUp');
    expect(box(r.host), '1 回目で飛んでいる').toBe(ta);
    await press(ta, 'ArrowUp');
    const prev = box(r.host)!;
    expect(prev.value).toBe('- 一つめ\n- 二つめ');
    expect(r.swap.activeRange).toEqual({ start: 9, end: 10 });
    expect(prev.selectionStart, 'caret が末尾に無い').toBe(prev.value.length);
    expect(r.commits).toEqual([]); // 変えていないので確定は出ない
  });

  it('🔴 端に居ないうちは数えない(caret が端から離れていれば何回押しても移らない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    // ⚠ 前提: この塊は 1 文字以上あり、**端でない位置**が存在する
    expect(ta.value.length, '端でない位置が無い fixture').toBeGreaterThan(2);
    return (async () => {
      for (let i = 0; i < 4; i += 1) {
        ta.setSelectionRange(1, 1); // 先頭でも末尾でもない
        await press(ta, 'ArrowDown');
        await press(ta, 'ArrowUp');
      }
      expect(box(r.host), '端に居ないのに飛んだ').toBe(ta);
      expect(r.commits).toEqual([]);
    })();
  });

  it('🔴 向きが変わると数え直す(↓ のあと ↑ 1 回では移らない)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    await press(ta, 'ArrowDown'); // 下向きに 1
    ta.setSelectionRange(0, 0);
    await press(ta, 'ArrowUp'); // 向きが変わる → 上向きに 1(2 ではない)
    expect(box(r.host), '向きが変わったのに数えを引き継いだ').toBe(ta);
    // もう 1 回 ↑ でようやく移る
    await press(ta, 'ArrowUp');
    expect(box(r.host)!.value, '2 回目で移っていない').not.toBe('最初の段落。');
  });

  it('🔴 間に別のキーや打鍵が入ると数え直す(字を入れてから 1 回で飛ばない)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.setSelectionRange(ta.value.length, ta.value.length);

    await press(ta, 'ArrowDown'); // 1
    // 別のキー(→)を打つ
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await press(ta, 'ArrowDown'); // 数え直しなので 1
    expect(box(r.host), '別のキーを挟んだのに数えが残った').toBe(ta);

    // 打鍵でも数え直す
    await press(ta, 'ArrowDown'); // 2 → 移りそう…ではなく、下で input を挟む
    const ta2 = box(r.host);
    expect(ta2, 'ここでは移っていてよい').not.toBe(ta);
  });

  it('🔴 打鍵(input)は数えを捨てる ── 字を入れた直後の 1 回で飛ばない', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    await press(ta, 'ArrowDown'); // 1
    ta.value += 'あ';
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await press(ta, 'ArrowDown'); // 数え直しなので 1
    expect(box(r.host), '打鍵のあと 1 回で飛んだ').toBe(ta);
    expect(r.commits, '飛んでいないのに確定した').toEqual([]);
  });

  it('🔴 Shift / Ctrl / Meta / Alt の併せ押しは数えない(選択の拡張・OS の割り当て)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    for (const init of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      await press(ta, 'ArrowDown', init);
      await press(ta, 'ArrowDown', init);
    }
    expect(box(r.host), '併せ押しで隣の塊へ飛んでいる').toBe(ta);
    expect(r.commits).toEqual([]);
  });

  /**
   * 🔴 **`Alt+↑↓` は効かなくなった**(#524。user 指示「廃止」)。
   * ⚠ **鍵の表からも消す** ── 残すと同じことをする道が 2 本になる(§7)。
   * 🔑 ここは実装ではなく**表**を見る ── 実装だけ消して表に残ると、
   *   鍵の一覧に「効かない鍵」が出続ける。
   */
  it('🔴 塊の移動の鍵(row-next / row-prev)は表から消えている', () => {
    const ids = KEY_COMMANDS.map((c) => c.id);
    expect(ids, 'row-next が残っている(Alt+↓ の 2 系統目)').not.toContain('row-next');
    expect(ids, 'row-prev が残っている(Alt+↑ の 2 系統目)').not.toContain('row-prev');
    // 空振り防止 ── 表そのものは生きている
    expect(ids, '鍵の表が空(この検査は何も見ていない)').toContain('row-commit');
  });

  it('末尾の塊で ↓ を 2 回 ── 末尾に書き足す(余白クリックと同じ意味論)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最後の段落。'));
    const ta = box(r.host)!;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    await press(ta, 'ArrowDown');
    await press(ta, 'ArrowDown');
    const appended = box(r.host)!;
    expect(appended.value).toBe('');
    expect(r.swap.activeRange).toEqual({ start: 13, end: 12 }); // 挿入の空区間
    // 空の書き足し行でさらに ↓ ── 増殖しない(何も起きない)
    await press(appended, 'ArrowDown');
    await press(appended, 'ArrowDown');
    expect(box(r.host)).toBe(appended);
  });

  it('導出物(脚注の区切り)は飛ばして、その先の塊を開く', async () => {
    const r = rig(['本文[^a]', '', 'おわり', '', '[^a]: 注', ''].join('\n'));
    openClick(findByText(r.host, 'p', 'おわり'));
    const ta = box(r.host)!;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    await press(ta, 'ArrowDown');
    await press(ta, 'ArrowDown');
    // 区切りの <hr>(原文の行が無い)は飛ばし、定義行を持つ脚注の塊が開く
    expect(box(r.host)!.value).toBe('[^a]: 注');
    expect(r.swap.activeRange).toEqual({ start: 4, end: 4 });
  });

  it('🔴 行数が変わる確定でも移れる(予約 → 着弾後に・正しい行で開く)', async () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '1 行目。\n2 行目を足した。'; // +1 行
    ta.setSelectionRange(ta.value.length, ta.value.length);
    await press(ta, 'ArrowDown');
    await press(ta, 'ArrowDown');
    // 座標が古い窓では開かない(古い行番号で開くと閉じ際の確定が他の行を潰す)
    expect(box(r.host)).toBeNull();
    r.flush();
    // 着弾後に、+1 ずれた**正しい行**で次の塊(表)が開いている
    const next = box(r.host)!;
    expect(next.value).toBe(['| a | b |', '|---|---|', '| 1 | 2 |', '| 3 | 4 |'].join('\n'));
    expect(r.swap.activeRange).toEqual({ start: 5, end: 8 });
    expect(next.selectionStart).toBe(0);
    // 嘘の理由(「外から本文が変わった」)は出ていない
    expect(r.notes.join('/')).not.toContain('外から本文が変わった');
    expect(r.body().split('\n').slice(2, 4)).toEqual(['1 行目。', '2 行目を足した。']);
  });

  it('🔴 行数が変わる確定の直後のクリックが dead click にならない(既知欠陥の修理)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '1 行目。\n2 行目を足した。'; // +1 行
    ta.dispatchEvent(new Event('blur'));
    // 着弾前に別の塊をクリック ── 直す前は古い座標のまま開き、着弾の
    // `closeQuietly` に「外から本文が変わった」という嘘の理由で閉じられていた
    openClick(findByText(r.host, 'p', '最後の段落。'));
    expect(box(r.host), '古い座標のまま開いている').toBeNull();
    r.flush();
    const opened = box(r.host)!;
    expect(opened.value).toBe('最後の段落。');
    expect(r.swap.activeRange).toEqual({ start: 13, end: 13 }); // +1 ずれた正しい行
    expect(r.notes.join('/')).not.toContain('外から本文が変わった');
  });

  it('予約は「次に実際に開いた操作」で消える(古い予約が後から焦点を奪わない)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    box(r.host)!.value = '1 行目。\n2 行目を足した。';
    box(r.host)!.dispatchEvent(new Event('blur'));
    openClick(findByText(r.host, 'p', '最後の段落。')); // 予約になる
    r.flush(); // 予約が果たされて「最後の段落。」が開く
    const opened = box(r.host)!;
    expect(opened.value).toBe('最後の段落。');
    // 変えずに閉じて、もう一度描き直しが来ても、二度と勝手に開かない
    opened.dispatchEvent(new Event('blur'));
    r.render(r.body());
    expect(box(r.host), '消えたはずの予約が開き直した').toBeNull();
  });

  it('予約より後に**別の開く操作が通ったら**、予約は上書きされる(奪い合いにしない)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    box(r.host)!.value = '1 行目。\n2 行目を足した。';
    box(r.host)!.dispatchEvent(new Event('blur'));
    openClick(findByText(r.host, 'p', '最後の段落。')); // 予約になる
    // その後に Ctrl+A ── これが user の最新の意思なので、こちらが勝つ
    expect(r.swap.activateAll()).toBe(true);
    /**
     * ⚠ **窓の中では開かない**(2026-08-08 の 2 巡目レビューで直した)。
     * 直す前はここで古い原文の全文入力欄が開いており、そこで確定すると
     * **打ち替えが消えて末尾行が複製された**(下の回帰 test が現物を見る)。
     */
    expect(box(r.host), '古い座標のまま全文入力欄が開いている').toBeNull();
    r.flush();
    // 着弾後、**新しい原文**で全文が開く。⚠ 先に積まれていた「最後の段落。」の
    // 予約は上書きされている(1 つの箱しか開かないことで見る)
    const all = box(r.host)!;
    expect(all.value, '古い原文で開いている(打ち替えが消えている)').toContain('2 行目を足した。');
    expect(all.value, '全文になっていない').toContain('最後の段落。');
    expect(r.notes.join('/'), '嘘の理由が出ている').not.toContain('外から本文が変わった');
  });

  /**
   * 🔴 **回帰: 窓の中の `activateAll` で本文が壊れないこと**(2026-08-08)。
   * 直す前の実測: `A\n\nB\n\nC` の `A` を `A1\nA2` に打ち替えて確定した直後に
   * `activateAll()` を撃つと、入力欄に**打つ前の姿**が出る。そこで 1 文字足して
   * 確定すると `A\n\nB\n\nCX\nC` ── **打ち替えが消え、末尾行が複製された**。無言。
   * ⚠ 既存の pin は「理由付きで閉じられること」しか見ておらず、**破壊の側は
   *   誰も守っていなかった**(だから緑のまま出荷されかけた)。
   */
  it('🔴 行数が変わる確定の直後に全文を開いて確定しても、本文が壊れない', () => {
    const r = rig('A\n\nB\n\nC', true);
    openClick(findByText(r.host, 'p', 'A'));
    box(r.host)!.value = 'A1\nA2';
    box(r.host)!.dispatchEvent(new Event('blur'));
    expect(r.body(), '前提: 確定が本文に届いている').toBe('A1\nA2\n\nB\n\nC');

    r.swap.activateAll(); // 窓の中 ── 予約になるだけで開かない
    expect(box(r.host), '窓の中で古い原文の入力欄が開いた').toBeNull();

    r.flush(); // 着弾 → 予約が果たされて**新しい原文**で開く
    const all = box(r.host)!;
    expect(all.value, '古い原文で開いている').toBe('A1\nA2\n\nB\n\nC');

    all.value = `${all.value}X`;
    all.dispatchEvent(new Event('blur'));
    expect(r.body(), '打ち替えが消えた / 行が複製された').toBe('A1\nA2\n\nB\n\nCX');
  });
});

describe('RowSwap — Ctrl+S(2026-08-08)', () => {
  it('🔴 Ctrl+S は行を確定し、ブラウザの保存ダイアログを止める', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '保存した。';
    const ev = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(ev);
    expect(ev.defaultPrevented, 'ブラウザの保存ダイアログが開く').toBe(true);
    expect(r.commits).toEqual([{ start: 2, end: 2, text: '保存した。' }]);
    expect(box(r.host)).toBeNull(); // 確定 = 行は閉じる(Tab と同じ)
  });

  it('Cmd+S(mac)でも同じ', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = 'かえた';
    const ev = new KeyboardEvent('keydown', {
      key: 's',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    ta.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(r.commits).toHaveLength(1);
  });
});

/**
 * 🔴 **開閉で作り直した塊を、外へ渡す**(#250)。
 *
 * ⚠ `update()` の返り(`inserted`)は呼び側が面倒をみているが、**行を開く /
 * 閉じる**ときの当て直しはこのクラスの中で完結しており、**誰も面倒をみていなかった**
 * ── 画像(`![…](asset:…)`)の塊を押して開き、**何も打たずに閉じる**と `<img>` は
 * 原文の HTML から作り直され、`src` の無い空の枠になる(実測)。本文は変わらないので
 * 描き直しも来ない = **画面から画像が消えたまま**。
 *
 * ⚠ 発火点は **2 か所**(開く / 閉じる)なので、test も 2 本要る。
 */
describe('RowSwap — 開閉で入り直した要素を外へ渡す(#250)', () => {
  const IMG = ['上の段落。', '', '![絵](asset:k1)', '', '下の段落。', ''].join('\n');

  it('🔴 行を**開いた**ときに渡る', () => {
    const r = rig(IMG);
    const before = r.inserted.length;
    openClick(findByText(r.host, 'p', '上の段落'));
    expect(r.host.querySelector('[data-pkc-field="row-source"]'), '前提: 行が開いていない')
      .not.toBeNull();
    expect(r.inserted.length, '開いたのに何も渡っていない').toBeGreaterThan(before);
    // 空振り防止 ── 空の配列を渡して「呼んだ」で終えていない
    expect(r.inserted.at(-1)!.length).toBeGreaterThan(0);
  });

  it('🔴 行を**閉じた**ときに渡る(そこに画像が居る)', () => {
    const r = rig(IMG);
    // 画像の塊そのものを押して開く ── 閉じるとこの塊が作り直される
    const img = r.host.querySelector('img[data-pkc-asset-key]');
    expect(img, '前提: 画像が描かれていない').not.toBeNull();
    openClick(img!);
    const ta = r.host.querySelector<HTMLTextAreaElement>('[data-pkc-field="row-source"]');
    expect(ta, '前提: 画像の行が開かない').not.toBeNull();
    const before = r.inserted.length;
    // 何も打たずに閉じる(⚠ **本文が変わらない** = 描き直しは来ない)
    ta!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(r.commits, '前提: 本文が変わってしまった(この次元を測れていない)').toHaveLength(0);
    expect(r.inserted.length, '閉じたのに何も渡っていない').toBeGreaterThan(before);
    // 🔑 渡った中に**画像そのもの**が居る(渡す口が在るだけでは足りない)
    const els = r.inserted.at(-1)!;
    const has = els.some(
      (e) =>
        (e instanceof Element && e.matches('img[data-pkc-asset-key]')) ||
        e.querySelector?.('img[data-pkc-asset-key]') != null,
    );
    expect(has, '作り直された画像が渡っていない(src が空のまま残る)').toBe(true);
  });
});

describe('RowSwap — 組めない本文', () => {
  it('分割が組めなければ `ok: false` を返して差し替えを開かない', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const swap = new RowSwap(host, { commit: vi.fn(), onInserted: () => {} });
    /**
     * ⚠ **直った形を使い続けない**(2026-08-06 に 2 度取り替えた)。入れ子の `:::` も
     * id 無しの `:::figure` も直ったので、いまの実物は「**renderer が知らない名前**」
     * である ── 走査器は `:::name` を一律に囲いと見なすが、renderer は知っている
     * 名前だけを畳むので食い違い、開かない側に倒れる。
     */
    // ⚠ **2026-08-07 に fixture を替えた。** 走査器が `directive-open.ts` の判定を
    //    引くようになり、知らない名前(`:::unknown-thing`)は**開くようになった**。
    //    いま組めないのは「名前は知っているが属性が不正で畳めない」形である
    const body = [':::figure{id="あ い"}', '', '本文', '', ':::', '', 'あと', ''].join('\n');
    const { html, ranges } = renderMarkdownWithRanges(body);
    const out = swap.update(body, html, ranges);
    expect(out.ok).toBe(false);
    expect(out.reason).toBeTruthy();
    // ⚠ 差し替えを開かない = クリックしても入力欄が出ない
    expect(host.querySelector('[data-pkc-field="row-source"]')).toBeNull();
  });
});

/**
 * 🔴 **確定の直後に別の塊を押しても、打った文字が消えない**(2026-08-06。
 * user 報告「編集しようとして選択すると勝手にスクロールしてフォーカスが外れる」の
 * 隣で実測して見つけた)。
 *
 * 実機の順序は `mousedown → blur(= 確定) → openClick(次を開く)` で、**描き直しは
 * worker 越しに後から届く**。直す前はその着弾で `closeQuietly` が
 * **開いたばかりの入力欄を remove** していた(実機実測: 入力欄 0 件 / 焦点が本文へ /
 * 打った文字は行方不明)。IME なら**確定済みの日本語**が同じ枝で消える。
 *
 * 🔑 観測点は **入力欄が生きているか**。下流の「本文が正しいか」では素通りする
 * ── 打ちかけは `commit` を通らないので、本文はどちらでも正しい。
 *
 * ⚠ **行数が変わる確定の直後は、まだ別の塊を開けない**(未修理。2026-08-06 に実測)。
 *   `activate` は成功するのに `open()` が `slot === null` で false を返す経路が在り、
 *   **クリックが黙って無視される**(データは壊れないが無言の操作拒否)。原因は
 *   `applyBlocks` の pin の扱いまで追う必要があり、この test では**同じ行数の確定**
 *   だけを守る ── ここに「行数が変わる場合」を書いて緑にすると、壊れたまま固定される。
 */
describe('確定 → 着弾の窓(非同期の描き直し)', () => {
  /** 実機と同じ順序を作る。⚠ happy-dom は dispatch で blur を飛ばさないので手で撃つ。 */
  const commitByBlur = (r: Rig): void => {
    box(r.host)!.dispatchEvent(new Event('blur'));
  };

  it('🔴 確定の直後に別の塊を開いても、着弾で入力欄が閉じられない', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落'));
    box(r.host)!.value = '打ち替えた段落。';
    commitByBlur(r);
    // 着弾前に別の塊を開く(実機の `mousedown → blur → click` と同じ順序)
    openClick(findByText(r.host, 'p', '最後の段落'));
    expect(box(r.host), '別の塊が開けない(前提が崩れている = 何も検査していない)').not.toBeNull();
    box(r.host)!.value = '打ちかけの文字';
    // ここで worker の結果が着弾する
    r.flush();
    expect(box(r.host), '着弾で入力欄が閉じられた(打っていた文字が消える)').not.toBeNull();
    expect(box(r.host)!.value, '打ちかけの文字が失われた').toBe('打ちかけの文字');
    expect(r.notes.join('/'), '「外から本文が変わった」が鳴っている').not.toContain(
      '外から本文が変わった',
    );
  });

  /**
   * 🔴 **行数が変わる確定は、保護側に委ねる**(= 着弾で閉じるが**理由を出す**)。
   *
   * ⚠ ここを「入力欄が生き残る」に書き換えてはいけない ── 行数が変わると後続の
   *   塊の原文座標が全部ずれるので、その状態で 2 度目の確定を通すと**無関係な行を
   *   潰す**(静かなデータ破壊)。**閉じるのが正しい**。
   * 🔑 観測点は 2 つ:① 本文が 1 文字も壊れていないこと ② **無言で閉じないこと**。
   */
  it('🔴 行数が変わる確定は理由を出して閉じる(黙って壊さない)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落'));
    box(r.host)!.value = '1 行目。\n2 行目を足した。'; // +1 行
    commitByBlur(r);
    r.flush();
    // 本文は正しく継ぎ足されている(触っていない行は 1 文字も動かない)
    expect(r.body().split('\n')).toEqual([
      '# 題',
      '',
      '1 行目。',
      '2 行目を足した。',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '| 3 | 4 |',
      '',
      '- 一つめ',
      '- 二つめ',
      '',
      '最後の段落。',
    ]);
  });

  /**
   * ⚠ **保護が鳴る枝も pin する** ── 行数が変わった直後に別の塊を開いていた場合、
   * 着弾は入力欄を閉じる。**そのとき理由を出す**(無言の操作拒否を作らない)。
   */
  it('⚠ 開いている最中に外から本文が変わったら、理由を出して閉じられる', () => {
    const r = rig(DOC);
    openClick(findByText(r.host, 'p', '最初の段落'));
    expect(box(r.host), '前提: 入力欄が開いている').not.toBeNull();
    /**
     * 外から本文が差し替わる(取り込み / 別タブ)。⚠ **この test は 2026-08-08 に
     * 書き換えた** ── 以前は `activateAll()` を「窓の中で箱を開ける道具」として
     * 使っていたが、その窓では予約になって開かなくなった(データ破壊の口を塞いだ)。
     * 🔑 守りの**本来の場面**は「外から変わった」であり、そちらで pin し直した
     * ── 道具が無くなったからといって、守り自体を無検査にしない。
     */
    r.render('まるごと別の本文。\n\n二つめの段落。');
    expect(box(r.host), '閉じられていない(座標がずれた状態で編集が続く)').toBeNull();
    expect(r.notes.join('/'), '無言で閉じた').toContain('外から本文が変わった');
  });
});

/**
 * 🔴 **探す欄へ焦点を渡して消えた行を、caret ごと開き直す**(#582。左の `>` から「カーソルの位置に入れる」操作を呼ぶ道)。
 *
 * 守るもの:① 開いた行が `data-pkc-row-line` を運ぶ(binder が行番号を控える材料)② 控えた行を開き直して選択を戻す
 * (event 経由 = binder が使う口)③ **控えの原文と違う行が開くなら、書かずに閉じて `done(false)`**(別の行の先頭へ入れない)
 * ④ 行数が変わる確定の直後は予約に回り、着弾後に果たす(古い座標で開かない)。
 */
describe('RowSwap — 控えた行の開き直し(#582)', () => {
  const reopen = (r: Rig, d: Partial<RowReopenDetail> & { done: (ok: boolean) => void }): void => {
    const detail: RowReopenDetail = { line: 2, source: '最初の段落。', start: 3, end: 3, ...d };
    r.host.dispatchEvent(new CustomEvent(ROW_REOPEN_EVENT, { detail }));
  };

  it('開いた行が、原文の行番号を欄に刻む', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落'));
    expect(box(r.host)!.getAttribute('data-pkc-row-line')).toBe('2');
  });

  it('控えた行を開き直し、caret を戻してから done(true)(event 経由)', () => {
    const r = rig();
    const done = vi.fn();
    reopen(r, { done });
    const ta = box(r.host);
    expect(ta, '行が開いていない').not.toBeNull();
    expect(ta!.value).toBe('最初の段落。');
    expect([ta!.selectionStart, ta!.selectionEnd], 'caret が途中に戻っていない(端に置いたまま)').toEqual([3, 3]);
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(true);
    // 対照群: 選んだ範囲も戻る
    const r2 = rig();
    reopen(r2, { start: 1, end: 4, done: vi.fn() });
    expect([box(r2.host)!.selectionStart, box(r2.host)!.selectionEnd]).toEqual([1, 4]);
  });

  it('🔴 控えの原文と違う行が開くなら、書かずに閉じて done(false)', () => {
    const r = rig();
    const done = vi.fn();
    reopen(r, { source: '別の字になった行', done });
    expect(box(r.host), '違う行を開いたまま残した').toBeNull();
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(false);
    expect(r.commits, '閉じるだけで書いてはいけない').toEqual([]);
    expect(r.body()).toBe(DOC);
    // 行の持ち主が居ない(範囲外)もそっと断る
    const done2 = vi.fn();
    reopen(r, { line: 999, done: done2 });
    expect(done2).toHaveBeenCalledTimes(1);
    expect(done2).toHaveBeenCalledWith(false);
  });

  it('🔴 行数が変わる確定の直後は、開かずに予約し、着弾後に果たす', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落'));
    const ta = box(r.host)!;
    ta.value = '最初の段落。\n二行目を足した';
    ta.dispatchEvent(new Event('blur')); // 探す欄へ移った = 確定(行数が 1 増える。描き直しはまだ来ない)
    expect(r.commits).toHaveLength(1);
    const done = vi.fn();
    reopen(r, { source: '最初の段落。\n二行目を足した', start: 3, end: 3, done });
    expect(box(r.host), '古い座標のまま開いた').toBeNull();
    expect(done).not.toHaveBeenCalled();
    r.flush();
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(true);
    expect(box(r.host)!.selectionStart).toBe(3);
  });

  it('dispose の後は聴かない', () => {
    const r = rig();
    r.swap.dispose();
    const done = vi.fn();
    reopen(r, { done });
    expect(box(r.host)).toBeNull();
    expect(done).not.toHaveBeenCalled();
  });
});

/**
 * 🔴 **開き直しの依頼は、どの捨て方でも `done(false)` で断りが返る**(#582 着地前レビュー F1)。
 * ⚠ 予約が黙って捨てられると、命令は「何も起きない」まま終わる(押したのに無反応)。捨て方は 7 通り ──
 *   置き換え(別の開き直し / 別の予約 3 種)・`open()` が用済みにする・分割が組めなくなる・`dispose`。
 * 🔑 全部 `setPending` 1 本を通る。1 つずつ「`done` がちょうど 1 回 false で呼ばれる」を見る。
 */
describe('RowSwap — 捨てられた予約は断りを返す(#582)', () => {
  const ask = (host: HTMLElement, done: (ok: boolean) => void, line = 2): void => {
    const detail: RowReopenDetail = { line, source: '最初の段落。', start: 0, end: 0, done };
    host.dispatchEvent(new CustomEvent(ROW_REOPEN_EVENT, { detail }));
  };
  const once = (fn: ReturnType<typeof vi.fn>, why: string): void => {
    expect(fn, why).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(false);
  };
  /** 描き直しがまだ 1 度も来ていない RowSwap(予約が必ず溜まる)。 */
  function unpainted(): { host: HTMLElement; swap: RowSwap } {
    const host = document.createElement('div');
    document.body.append(host);
    return { host, swap: new RowSwap(host, { commit: vi.fn(), onInserted: () => {} }) };
  }
  /** 行数が変わる確定の直後(座標が古い窓)。 */
  function stale(): Rig {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落'));
    box(r.host)!.value = '最初の段落。\n二行目を足した';
    box(r.host)!.dispatchEvent(new Event('blur'));
    return r;
  }

  it('別の開き直しに置き換えられた', () => {
    const { host } = unpainted();
    const first = vi.fn();
    ask(host, first);
    expect(first, '予約に回っていない(前提)').not.toHaveBeenCalled();
    ask(host, vi.fn());
    once(first, '置き換えられたのに断りが返らない');
  });

  it('openAt / openFirst / 古い窓での activate・appendRow・activateAll に置き換えられた', () => {
    const a = unpainted();
    const d1 = vi.fn();
    ask(a.host, d1);
    a.swap.openAt(0);
    once(d1, 'openAt');
    const b = unpainted();
    const d2 = vi.fn();
    ask(b.host, d2);
    b.swap.openFirst();
    once(d2, 'openFirst');
    for (const [name, act] of [
      ['activate', (r: Rig) => openClick(findByText(r.host, 'p', '最後の段落'))],
      ['appendRow', (r: Rig) => void r.swap.appendRow()],
      ['activateAll', (r: Rig) => void r.swap.activateAll()],
    ] as const) {
      const r = stale();
      const d = vi.fn();
      ask(r.host, d);
      expect(d, `${name}: 古い窓で予約に回っていない(前提)`).not.toHaveBeenCalled();
      act(r);
      once(d, name);
    }
  });

  it('別の行が開いて(open)用済みになった', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落')); // 行が開いている間の依頼は予約のまま残る
    const d = vi.fn();
    ask(r.host, d);
    expect(d, '開いている間に即答した(前提)').not.toHaveBeenCalled();
    openClick(findByText(r.host, 'p', '最後の段落'));
    once(d, 'open() が予約を捨てたのに断りが返らない');
  });

  it('分割が組めなくなった(update が ok:false)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落'));
    const d = vi.fn();
    ask(r.host, d);
    r.swap.commitActive();
    const bad = [':::figure{id="あ い"}', '', '本文', '', ':::', '', 'あと', ''].join('\n');
    const { html, ranges } = renderMarkdownWithRanges(bad);
    const stalePending = stale(); // 古い窓の予約を作って、組めない本文を流す
    const d2 = vi.fn();
    ask(stalePending.host, d2);
    expect(stalePending.swap.update(bad, html, ranges).ok).toBe(false);
    once(d2, '組めない本文で予約が捨てられたのに断りが返らない');
    void d;
  });

  it('dispose された', () => {
    const { host, swap } = unpainted();
    const d = vi.fn();
    ask(host, d);
    swap.dispose();
    once(d, 'dispose');
  });

  it('対照群: 果たされた予約には断りを返さない(done は true の 1 回だけ)', () => {
    const r = rig();
    const d = vi.fn();
    ask(r.host, d);
    expect(d).toHaveBeenCalledTimes(1);
    expect(d).toHaveBeenCalledWith(true);
  });
});

/**
 * 🔴 **塊の一部(箇条書きの項目 / 表の行)を開いていた行も、同じ項目 / 行を開き直す**(#582 着地前レビュー F3)。
 * ⚠ 塊の根を開くと原文が合わず、必ず断られていた ── 項目・行そのものを探して開く(`resolveSubUnit` の逆引き)。
 */
describe('RowSwap — 項目・表の行の開き直し(#582)', () => {
  const reopen = (r: Rig, d: RowReopenDetail): void => {
    r.host.dispatchEvent(new CustomEvent(ROW_REOPEN_EVENT, { detail: d }));
  };
  const TASKS = ['- [ ] 一つめ', '- [ ] 二つめ', '- [ ] 三つめ'].join('\n');

  it('3 項目のタスクリストの 2 つ目を、同じ項目のまま開く(1 つ目・3 つ目でも)', () => {
    for (const [line, src] of [
      [1, '- [ ] 二つめ'],
      [0, '- [ ] 一つめ'],
      [2, '- [ ] 三つめ'],
    ] as const) {
      const r = rig(TASKS);
      const done = vi.fn();
      reopen(r, { line, source: src, start: 8, end: 8, done });
      expect(done, `${line} 行目: 断られた`).toHaveBeenCalledWith(true);
      expect(box(r.host)!.value).toBe(src);
      expect(box(r.host)!.selectionStart).toBe(8);
      expect(r.swap.activeRange).toEqual({ start: line, end: line });
    }
  });

  it('表の行(見出し行でない行)を同じ行のまま開く', () => {
    const r = rig();
    const done = vi.fn();
    reopen(r, { line: 7, source: '| 3 | 4 |', start: 4, end: 4, done });
    expect(done).toHaveBeenCalledWith(true);
    expect(box(r.host)!.value).toBe('| 3 | 4 |');
    expect(r.swap.activeRange).toEqual({ start: 7, end: 7 });
  });

  it('塊ごと開いていた行(1 項目目から全部)は、塊ごと開く(項目へ降りない)', () => {
    const r = rig(TASKS);
    const done = vi.fn();
    reopen(r, { line: 0, source: TASKS, start: 3, end: 3, done });
    expect(done).toHaveBeenCalledWith(true);
    expect(box(r.host)!.value).toBe(TASKS);
  });

  it('項目の原文が控えと違えば、降りても断る(書かない)', () => {
    const r = rig(TASKS);
    const done = vi.fn();
    reopen(r, { line: 1, source: '- [ ] 書き換わった', start: 0, end: 0, done });
    expect(done).toHaveBeenCalledWith(false);
    expect(box(r.host)).toBeNull();
    expect(r.commits).toEqual([]);
  });
});

describe('ライブの行で Esc ── 打った字があれば聞く(E5)', () => {
  const press = (ta: HTMLTextAreaElement): void => {
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  };

  it('対照群: 打っていなければ聞かずに閉じる', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    press(box(r.host)!);
    expect(dialogEl(), '打っていないのに聞いた').toBeNull();
    expect(box(r.host)).toBeNull();
  });

  it('🔴 打っていたら「入力した内容を捨てますか」と聞き、答えるまで開いたまま', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '打った字';
    press(ta);
    await new Promise((res) => setTimeout(res, 0));
    expect(dialogEl(), '聞いていない').not.toBeNull();
    expect(document.querySelector('[data-pkc-field="dialog-body"]')?.textContent).toBe('入力した内容を捨てますか');
    expect(box(r.host), '答える前に閉じた').toBe(ta);
    expect(ta.value, '打った字が消えた').toBe('打った字');
    await answerDialog('dialog-cancel');
  });

  it('🔴 「編集を続ける」なら打った字が残ったまま開いている', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '打った字';
    press(ta);
    await answerDialog('dialog-cancel');
    expect(box(r.host)).toBe(ta);
    expect(ta.value).toBe('打った字');
    expect(r.commits).toEqual([]);
  });

  it('「編集をやめる」なら原文は変えずに閉じる', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '打った字';
    press(ta);
    await answerDialog('dialog-ok');
    expect(box(r.host)).toBeNull();
    expect(r.commits).toEqual([]);
    expect(findByText(r.host, 'p', '最初の段落。')).toBeTruthy();
  });
});

describe('捨てる確認の最中に窓が組み直されても、確認は宙に浮かない(F1)', () => {
  it('🔴 確認は窓の外(root)に置かれ、窓を空にしても開いたまま。答えれば列も Esc の連打止めも元に戻る', async () => {
    const r = rig();
    const root = document.createElement('div');
    root.setAttribute('data-pkc-slot', 'root');
    document.body.append(root);
    root.append(r.host);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '打った字';
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((res) => setTimeout(res, 0));
    expect(dialogEl(), '聞いていない').not.toBeNull();
    expect(r.host.contains(dialogEl()), '確認が窓の中に置かれている').toBe(false);
    // 窓の組み直し(中身を丸ごと差し替える)
    r.host.innerHTML = '';
    expect(dialogEl(), '窓を組み直したら確認が消えた').not.toBeNull();
    await answerDialog('dialog-cancel');
    expect(isAppDialogOpen(), '答えたのに開いたままと数えられている').toBe(false);
    // 次の確認が出せる(列が詰まっていない)
    const next = confirmInApp(root, '次');
    await new Promise((res) => setTimeout(res, 0));
    expect(dialogEl()).not.toBeNull();
    await answerDialog('dialog-ok');
    expect(await next).toBe('ok');
  });
});

describe('補った開きの直後の Backspace ── 閉じも一緒に消える(E8)', () => {
  const backspace = (ta: HTMLTextAreaElement): KeyboardEvent => {
    const ev = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    ta.dispatchEvent(ev);
    return ev;
  };
  const open = () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    return box(r.host)!;
  };

  it('🔴 `(|)` で Backspace すると `()` ごと消える', () => {
    const ta = open();
    ta.value = 'あ()い';
    ta.setSelectionRange(2, 2);
    const ev = backspace(ta);
    expect(ev.defaultPrevented).toBe(true);
    expect(ta.value).toBe('あい');
    expect(ta.selectionStart).toBe(1);
  });

  it('`「|」` のような全角の対も消える', () => {
    const ta = open();
    ta.value = '「」';
    ta.setSelectionRange(1, 1);
    backspace(ta);
    expect(ta.value).toBe('');
  });

  it('対照群: 後ろが閉じでなければ普通の Backspace(奪わない)', () => {
    const ta = open();
    ta.value = '(あ)';
    ta.setSelectionRange(1, 1);
    const ev = backspace(ta);
    expect(ev.defaultPrevented, '奪った').toBe(false);
    expect(ta.value).toBe('(あ)');
  });

  it('対照群: 範囲を選んでいるときは奪わない', () => {
    const ta = open();
    ta.value = '()';
    ta.setSelectionRange(0, 2);
    expect(backspace(ta).defaultPrevented).toBe(false);
  });
});

describe('CRLF の本文の行(#1087 A-2)', () => {
  const CRLF_DOC = DOC.replace(/\n/g, '\r\n');
  const eolOf = (s: string): string[] => s.split('\n').map((l) => (l.endsWith('\r') ? 'CRLF' : 'LF'));

  /**
   * 🔴 **ブラウザの `textarea.value` は CRLF / CR を LF にする**(HTML 仕様の API value)。happy-dom は
   * しないので、同じ意味論をここで足す ── 足さないと、直す前の実装でも「何も打たなければ変わらない」が成り立ってしまう。
   */
  const proto = HTMLTextAreaElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value')!;
  afterEach(() => {
    Object.defineProperty(proto, 'value', desc);
  });
  const browserValue = (): void => {
    Object.defineProperty(proto, 'value', {
      configurable: true,
      get(this: HTMLTextAreaElement): string {
        return (desc.get!.call(this) as string).replace(/\r\n?/g, '\n');
      },
      set(this: HTMLTextAreaElement, v: string) {
        desc.set!.call(this, v.replace(/\r\n?/g, '\n'));
      },
    });
  };
  const press = (ta: HTMLTextAreaElement, key: string): void => {
    ta.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  };

  it('前提: 本文は CRLF で、欄の value は LF になる(ブラウザと同じ)', () => {
    browserValue();
    const r = rig(CRLF_DOC);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    expect(r.body().includes('\r\n'), '本文が CRLF でない').toBe(true);
    expect(box(r.host)!.value).toBe('最初の段落。');
  });

  it('🔴 何も打たずに Tab で離れても、確定は 0 件', () => {
    browserValue();
    const r = rig(CRLF_DOC);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    press(box(r.host)!, 'Tab');
    expect(r.commits, '何も打っていないのに確定した').toEqual([]);
    expect(r.body()).toBe(CRLF_DOC);
  });

  it('🔴 何も打たずに blur で離れても、確定は 0 件(複数行の塊でも)', () => {
    browserValue();
    const r = rig(CRLF_DOC);
    expect(r.swap.activateAll()).toBe(true);
    expect(box(r.host)!.value).toBe(DOC);
    box(r.host)!.dispatchEvent(new FocusEvent('blur'));
    expect(r.commits).toEqual([]);
    expect(r.body()).toBe(CRLF_DOC);
  });

  it('🔴 何も打たずに Esc しても、確認を出さずに閉じる', () => {
    browserValue();
    const r = rig(CRLF_DOC);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    press(box(r.host)!, 'Escape');
    expect(dialogEl(), '何も打っていないのに聞いた').toBeNull();
    expect(box(r.host)).toBeNull();
    // 複数行の塊(行の区切りも LF にそろう)
    expect(r.swap.activateAll()).toBe(true);
    press(box(r.host)!, 'Escape');
    expect(dialogEl(), '複数行で、何も打っていないのに聞いた').toBeNull();
    expect(box(r.host), '複数行で閉じない').toBeNull();
  });

  it('🔴 1 字打つと、その行だけ変わり、他の行の CRLF は保たれ、行数は増えない', () => {
    browserValue();
    const r = rig(CRLF_DOC);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '最初の段落。X';
    ta.dispatchEvent(new FocusEvent('blur'));
    expect(r.commits).toHaveLength(1);
    expect(r.body()).toBe(CRLF_DOC.replace('最初の段落。', '最初の段落。X'));
    expect(r.body().split('\n').length, '行数が増えた').toBe(CRLF_DOC.split('\n').length);
    const e = eolOf(r.body());
    expect(e.slice(0, -1).every((x) => x === 'CRLF'), `CRLF でない行が在る: ${e.join(',')}`).toBe(true);
    expect(e.at(-1)).toBe('LF');
  });

  it('🔴 複数行の塊で 1 字打っても、塊の中の行が CRLF のまま', () => {
    browserValue();
    const r = rig(CRLF_DOC);
    expect(r.swap.activateAll()).toBe(true);
    const ta = box(r.host)!;
    ta.value = DOC.replace('- 二つめ', '- 二つめX');
    ta.dispatchEvent(new FocusEvent('blur'));
    expect(r.body()).toBe(CRLF_DOC.replace('- 二つめ', '- 二つめX'));
  });

  it('🔴 打って行が増えても、増えた行は CRLF', () => {
    browserValue();
    const r = rig(CRLF_DOC);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '最初の段落。\nもう一行';
    ta.dispatchEvent(new FocusEvent('blur'));
    expect(r.commits).toHaveLength(1);
    expect(r.commits[0]!.text).toBe('最初の段落。\r\nもう一行\r');
  });

  it('対照群(LF の本文): 何も打たなければ 0 件・1 字打てば LF のまま', () => {
    browserValue();
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    press(box(r.host)!, 'Tab');
    expect(r.commits).toEqual([]);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '最初の段落。X';
    ta.dispatchEvent(new FocusEvent('blur'));
    expect(r.body()).toBe(DOC.replace('最初の段落。', '最初の段落。X'));
    expect(r.body().includes('\r')).toBe(false);
  });
});

describe('RowSwap — 大きな本文への連続入力で、開放終端の走査が 2 乗にならない(#1467)', () => {
  it('🔴 500 回続けて input しても、全文の走査は数回だけ(1 回ごとに全文をなめない)', async () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    openEndScans.n = 0;
    // ⚠ 時計は固定する ── 実時間だと、負荷のかかった箱では 1 回の入力が 50ms を超えて走査が増える(CI で揺れる)。
    //   ここで見たいのは「連続入力(間隔 < 50ms)のたびに全文をなめない」ことなので、入力の間隔を 1ms に決める。
    let clock = 0;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    // 最初から大きな本文(2 万字超)にしておく ── 小さい間はその場で走る(対照群が見る)
    let v = 'あ'.repeat(25_000) + '\n';
    for (let i = 0; i < 500; i += 1) {
      clock += 1;
      v += `行 ${String(i)} の本文です。りんご みかん ぶどう 0123456789 0123456789 0123456789\n`;
      ta.value = v;
      ta.dispatchEvent(new Event('input'));
    }
    nowSpy.mockRestore();
    // ⚠ 値は 2 万字を超えている(= 大きな本文の枝を通った)
    expect(ta.value.length).toBeGreaterThan(20_000);
    expect(openEndScans.n, '連続入力のたびに全文を走査している').toBeLessThanOrEqual(5);
    // 後ろの 1 回(遅らせた分)で、最後の値に対する答えが出る ── 閉じていない囲いを入れて確かめる
    ta.value = v + '```js\n';
    ta.dispatchEvent(new Event('input'));
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    await new Promise((res) => setTimeout(res, 200));
    expect(slot.getAttribute('data-pkc-open-end'), '遅らせた走査が最後の値を見ていない').toBe('fence');
  });

  it('⚠ 対照群: 小さな本文は、打つたびにその場で印が付く(遅らせない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    const slot = r.host.querySelector('[data-pkc-row-slot]')!;
    openEndScans.n = 0;
    for (let i = 0; i < 20; i += 1) {
      ta.value = `x${String(i)}`;
      ta.dispatchEvent(new Event('input'));
    }
    expect(openEndScans.n).toBe(20);
    ta.value = '```js';
    ta.dispatchEvent(new Event('input'));
    expect(slot.getAttribute('data-pkc-open-end')).toBe('fence');
  });
});

/** 🔴 #1163 依頼 248: 開いている行の打ちかけを継ぎ足した本文(控えが読む)。確定と同じ継ぎ足し。 */
describe('rowDraftBody ── 打ちかけの行を継ぎ足した本文(依頼 248)', () => {
  it('印の定数は、行の欄を作る所の字と同じ(控える側の配線がこの定数で欄を探す)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落'));
    expect(r.host.querySelector(`textarea[data-pkc-field="${ROW_SOURCE_FIELD}"]`), '定数と作る所の字が食い違う').not.toBeNull();
  });
  it('🔴 開いた行に打った字が、確定前でも本文の形で読める(確定と同じ結果)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落'));
    const ta = r.host.querySelector<HTMLTextAreaElement>(`[data-pkc-field="${ROW_SOURCE_FIELD}"]`)!;
    expect(ta, '前提: 行の欄が開いていない(印の字が変わった)').not.toBeNull();
    expect(rowDraftBody(ta), '打つ前は null(state の本文を使わせる)').toBeNull();
    ta.value = '書きかけの段落。';
    const draft = rowDraftBody(ta);
    expect(draft).toBe(DOC.replace('最初の段落。', '書きかけの段落。'));
    // 🔑 確定した結果と同じ(控えから戻した本文が、確定していた場合と食い違わない)
    r.swap.commitActive(true);
    expect(r.body()).toBe(draft);
  });

  it('⚠ 行の欄でなければ null', () => {
    expect(rowDraftBody(document.createElement('textarea'))).toBeNull();
  });
});

/**
 * 🔴 **#2138(実機検証の破綻系)── 行の欄まわりの 4 件**。どれも実ブラウザで再現してから直した。
 * ① 欄が閉じた後でも「いま触っていた表」を引ける(`lastTouchedLine`)
 * ③ 空のノートの「全文を編集」が**全文の欄**で開く / 変換中に押されても確定後に開く(押しても開かない、を無くす)
 * ④ 最初の描き直しが届く前のクリックで、末尾に空の行を足して開かない
 */
describe('RowSwap — #2138 の破綻系', () => {
  it('① 行の欄を閉じても、最後に開いていた行を覚えている(一度も開いていなければ null)', () => {
    const r = rig();
    expect(r.swap.lastTouchedLine()).toBeNull();
    openClick(findByText(r.host, 'td', '3'));
    expect(box(r.host)!.value).toBe('| 3 | 4 |');
    // 開いている間はその行
    expect(r.swap.lastTouchedLine()).toBe(7);
    r.swap.commitActive();
    expect(box(r.host)).toBeNull();
    // 🔑 閉じた後も残る(表の最後のセルで Tab を押して閉じた後の「表をグラフにする」が引く)
    expect(r.swap.lastTouchedLine()).toBe(7);
  });

  it('③ 空のノートの「全文を編集」は、本文の全部の印を持つ原文の欄で開く(リッチ編集の設定でもセルにしない)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const swap = new RowSwap(host, {
      commit: () => undefined,
      onInserted: () => undefined,
      richEnabled: () => true,
    });
    const { html, ranges } = renderMarkdownWithRanges('');
    swap.update('', html, ranges);
    // 対照: 余白を押して開く行(書き足す行)は、リッチ編集ならセルで開く ── 全文の印は無い
    expect(swap.appendRow()).toBe(true);
    expect(host.querySelector('[data-pkc-field="rich-cell"]')).not.toBeNull();
    expect(host.querySelector('[data-pkc-row-whole]')).toBeNull();
    // 「全文を編集」── セルを閉じて、全文の欄で開き直す(見た目が変わる = 押した結果が見える)
    expect(swap.activateAll()).toBe(true);
    expect(host.querySelector('[data-pkc-field="rich-cell"]')).toBeNull();
    const ta = box(host);
    expect(ta).not.toBeNull();
    expect(ta!.getAttribute('data-pkc-row-whole')).toBe('1');
    swap.dispose();
    host.remove();
  });

  it('③ 変換中に「全文を編集」を押すと、変換の確定を待ってから全文で開く(断って何も起きない、にしない)', () => {
    const r = rig();
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.dispatchEvent(new Event('compositionstart'));
    // 変換中に押す ── 直す前はここで false が返り、何も起きなかった
    expect(r.swap.activateAll()).toBe(true);
    // まだ開かない(変換中の欄は動かさない)
    expect(box(r.host)).toBe(ta);
    expect(ta.hasAttribute('data-pkc-row-whole')).toBe(false);
    // 変換が終わる → 確定 → 全文の欄で開く
    ta.dispatchEvent(new Event('compositionend'));
    const all = box(r.host);
    expect(all).not.toBeNull();
    expect(all!.getAttribute('data-pkc-row-whole')).toBe('1');
    expect(all!.value).toBe(DOC);
  });

  it('④ 最初の描き直しが届く前のクリックでは開かない ── 描けた本文が在れば何もしない(末尾に空の行を足して開かない)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const swap = new RowSwap(host, { commit: () => undefined, onInserted: () => undefined });
    // まだ `update()` を受けていない(ワーカーを起こし直している間)── 面を押す
    click(host);
    expect(box(host), '描かれる前のクリックで行が開いた').toBeNull();
    // 本文の在るノートが描けた ── 押した所と関係の無い末尾の行は開かない
    const { html, ranges } = renderMarkdownWithRanges(DOC);
    swap.update(DOC, html, ranges);
    expect(box(host), '描けた後に末尾の空の行が開いた').toBeNull();
    // 描けた後の余白のクリックは今までどおり書き足す行を開く
    click(host);
    expect(box(host)).not.toBeNull();
    swap.dispose();
    host.remove();
  });

  it('④ 空のノートを作ってすぐ押した(描かれる前)── 描けたら書き足す行が開く(空のノートの入口は塞がない)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const swap = new RowSwap(host, { commit: () => undefined, onInserted: () => undefined });
    click(host);
    expect(box(host)).toBeNull();
    const { html, ranges } = renderMarkdownWithRanges('');
    swap.update('', html, ranges);
    expect(box(host), '空のノートで押したのに行が開かない').not.toBeNull();
    swap.dispose();
    host.remove();
  });
});

/**
 * 🔴 **#2174「全文を編集」が開かない/一瞬開いて閉じる(再発)** ── 確定の着弾待ち(`awaitingUpdate`)の窓。
 *
 * 実マウスでは `mousedown → blur(編集中の塊を確定)→ click → activateAll()` の順なので、押した瞬間はほぼ必ずこの窓にいる。
 * 直す前は行数の変わらない確定のとき(`staleAfter === null`)は予約せず**古い分割のまま**開いていた:
 * - 確定で塊の数が変わる(段落の 1 行を空にして 2 つに割る)と、着弾の描き直しで**全文の欄の下に最後の段落が二重に残った**(実ブラウザで再現)
 * - 本文の写しが外とずれていると、着弾の「外から本文が変わった」ガードが**開いたばかりの全文の欄を閉じた**
 * 🔑 着弾待ちの間は予約に回し、着弾後の新しい本文・分割で開く。描き直しが失敗したら `renderFailed()` が待ちを解く。
 */
describe('RowSwap — #2174 着弾待ちの「全文を編集」', () => {
  const SPLIT_DOC = '# 題\n\nP1行1\nP1行2\nP1行3\n\n次の段落。\n\n三つ目。';
  /** 全文の欄の外に残っている塊(二重に描かれた本文)。 */
  const leftovers = (host: HTMLElement): string[] =>
    [...host.children].filter((c) => !c.hasAttribute('data-pkc-row-slot')).map((c) => c.textContent ?? '');

  it('🔴 行数を変えずに塊を割る確定の直後でも、着弾後の分割で全文が開き、全文の欄の外に段落が残らない', () => {
    const r = rig(SPLIT_DOC, true);
    openClick(findByText(r.host, 'p', 'P1行1'));
    const ta = box(r.host)!;
    ta.value = 'P1行1\n\nP1行3'; // 行数は同じ(3 行)── 段落が 2 つに割れる
    ta.dispatchEvent(new Event('blur')); // mousedown で走る確定
    expect(r.commits.length, '前提: 確定が外へ出ている').toBe(1);

    expect(r.swap.activateAll(), '押したのに断った').toBe(true);
    expect(box(r.host), '着弾前に古い分割のまま開いた').toBeNull();
    expect(r.swap.pendingAll, '予約に回っていない(ボタンが「開いています…」にならない)').toBe(true);

    r.flush(); // 確定の描き直しが着弾
    const all = box(r.host);
    expect(all, '着弾後に全文が開かない').not.toBeNull();
    expect(all!.getAttribute('data-pkc-row-whole')).toBe('1');
    expect(all!.value, '打った字が失われた').toBe('# 題\n\nP1行1\n\nP1行3\n\n次の段落。\n\n三つ目。');
    expect(r.swap.pendingAll).toBe(false);
    expect(leftovers(r.host), '全文の欄の外に段落が二重に残っている').toEqual([]);
    expect(r.notes.join('/'), '開いた欄が閉じられた').not.toContain('外から本文が変わった');

    // 確定しても本文が壊れない(1 文字足す)
    all!.value = `${all!.value}X`;
    all!.dispatchEvent(new Event('blur'));
    expect(r.body()).toBe('# 題\n\nP1行1\n\nP1行3\n\n次の段落。\n\n三つ目。X');
  });

  it('🔴 1 文字だけの編集(行数・塊の数とも不変)の直後でも、着弾を待って開き、後から閉じられない', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    const ta = box(r.host)!;
    ta.value = '最初の段落。X';
    ta.dispatchEvent(new Event('blur'));
    expect(r.swap.activateAll()).toBe(true);
    expect(box(r.host)).toBeNull();
    r.flush();
    const all = box(r.host)!;
    expect(all.value).toBe(DOC.replace('最初の段落。', '最初の段落。X'));
    // もう 1 度同じ本文の描き直しが来ても閉じない
    r.render(r.body());
    expect(box(r.host), '後から来た描き直しで全文の欄が閉じた').toBe(all);
    expect(r.notes).toEqual([]);
  });

  it('🔴 着弾待ちの間に本文が外で書き換わっても、新しい本文で開く(開いた直後に「外から変わった」で閉じない)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    box(r.host)!.value = '最初の段落。X';
    box(r.host)!.dispatchEvent(new Event('blur'));
    expect(r.swap.activateAll()).toBe(true);
    // 外の書き戻し(state 側の整形など)が先に着弾する ── 自前の写しとずれた本文
    const outside = `${r.body()}\n\n外で足した段落。`;
    r.render(outside);
    const all = box(r.host);
    expect(all, '外の本文が着弾したのに全文が開かない').not.toBeNull();
    expect(all!.value).toBe(outside);
    expect(r.notes.join('/')).not.toContain('外から本文が変わった');
  });

  it('🔴 編集中の欄が開いたまま押されても(blur の無い押し方)、確定 → 着弾を待って開く', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最後の段落。'));
    box(r.host)!.value = '最後の段落。Y';
    expect(r.swap.activateAll()).toBe(true);
    expect(r.commits).toEqual([{ start: 12, end: 12, text: '最後の段落。Y' }]);
    expect(box(r.host)).toBeNull();
    r.flush();
    expect(box(r.host)!.value).toBe(DOC.replace('最後の段落。', '最後の段落。Y'));
  });

  it('🔴 1 つの塊だけのノートでも、着弾後に本文の全部の印を持つ欄で開き、焦点が入る', () => {
    const r = rig('ひとつだけの段落。', true);
    openClick(findByText(r.host, 'p', 'ひとつだけ'));
    box(r.host)!.value = 'ひとつだけの段落。Z';
    box(r.host)!.dispatchEvent(new Event('blur'));
    expect(r.swap.activateAll()).toBe(true);
    r.flush();
    const all = box(r.host)!;
    expect(all.getAttribute('data-pkc-row-whole')).toBe('1');
    expect(all.value).toBe('ひとつだけの段落。Z');
    expect(document.activeElement).toBe(all);
  });

  it('🔴 対照: 変えずに閉じた(確定が外へ出ない)ときは待たずにすぐ開く(予約に回さない)', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    box(r.host)!.dispatchEvent(new Event('blur'));
    expect(r.commits).toEqual([]);
    expect(r.swap.activateAll()).toBe(true);
    expect(r.swap.pendingAll).toBe(false);
    expect(box(r.host)!.getAttribute('data-pkc-row-whole')).toBe('1');
  });

  it('🔴 リッチ編集のセルを打ち替えたまま押しても、確定 → 着弾を待って全文(原文の欄)で開く', () => {
    const host = document.createElement('div');
    document.body.append(host);
    let body = DOC;
    let queued: string | null = null;
    const swap = new RowSwap(host, {
      commit: (start, end, text) => {
        const lines = body.split('\n');
        body = [...lines.slice(0, start), ...text.split('\n'), ...lines.slice(end + 1)].join('\n');
        queued = body;
      },
      onInserted: () => undefined,
      richEnabled: () => true,
    });
    const paint = (t: string): void => {
      const { html, ranges } = renderMarkdownWithRanges(t);
      expect(swap.update(t, html, ranges).ok).toBe(true);
    };
    paint(body);
    openClick(findByText(host, 'p', '最初の段落。'));
    const cell = host.querySelector<HTMLElement>('[data-pkc-field="rich-cell"]');
    expect(cell, '前提: リッチのセルで開いていない').not.toBeNull();
    cell!.textContent = '最初の段落。R';
    cell!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(swap.activateAll()).toBe(true);
    expect(body, '前提: セルの打ち替えが確定していない').toContain('最初の段落。R');
    expect(box(host), '着弾前に開いた').toBeNull();
    expect(swap.pendingAll).toBe(true);
    paint(queued!);
    const all = box(host)!;
    expect(all.getAttribute('data-pkc-row-whole')).toBe('1');
    expect(all.value).toBe(body);
    expect(host.querySelector('[data-pkc-field="rich-cell"]')).toBeNull();
    swap.dispose();
    host.remove();
  });

  it('🔴 描き直しが失敗したら(着弾が来ない)、待ちを解いて開く ── 「開いています…」で固まらない', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    box(r.host)!.value = '最初の段落。W';
    box(r.host)!.dispatchEvent(new Event('blur'));
    expect(r.swap.activateAll()).toBe(true);
    expect(r.swap.pendingAll).toBe(true);
    r.swap.renderFailed(); // ワーカーが描けなかった
    expect(r.swap.pendingAll, '予約が残ったまま(ボタンが固まる)').toBe(false);
    const all = box(r.host);
    expect(all, '描き直しの失敗で全文が開かない').not.toBeNull();
    expect(all!.value, '自前の写し(打った字を含む本文)で開いていない').toBe(DOC.replace('最初の段落。', '最初の段落。W'));
  });

  it('🔴 行数の変わる確定の後で描き直しが失敗したら、古い座標では開かず、予約を外して理由を出す', () => {
    const r = rig(DOC, true);
    openClick(findByText(r.host, 'p', '最初の段落。'));
    box(r.host)!.value = '1 行目。\n2 行目。';
    box(r.host)!.dispatchEvent(new Event('blur'));
    expect(r.swap.activateAll()).toBe(true);
    r.swap.renderFailed();
    expect(r.swap.pendingAll).toBe(false);
    expect(box(r.host), '古い座標のまま全文を開いた(継ぎ足しが無関係な行を潰す)').toBeNull();
    expect(r.notes.join('/')).toContain('もう一度押してください');
  });

  it('対照: 待っていないときの renderFailed は何もしない', () => {
    const r = rig(DOC, true);
    r.swap.renderFailed();
    expect(box(r.host)).toBeNull();
    expect(r.notes).toEqual([]);
  });
});
