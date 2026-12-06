/** @vitest-environment happy-dom */
/**
 * 🔴 **右の列の操作は、塊に分かれている**(#1029 段 B)。
 *
 * ## なぜ要るか
 *
 * user 指摘 2026-09-21:「**ボタンの横のサイズが一定ではない / 名前にもリズムがない /
 * 視覚的にもでこぼこで統一感がなく、ストレス**」。
 * 実測すると、この面は **17 個のボタンが 17 通りの幅**(名前の幅 3〜28 桁)で 1 本の帯に
 * 流れていた ── 右端がどこも揃わないので、押す物を探すたびに全部読み直すことになる。
 *
 * 🔑 段 B で入れたのは **「間」だけ**である(並びも名前も 1 つも変えていない)。
 *   だから守るのは 2 つ:**塊が在ること**と、**塊の外にボタンが漏れていないこと**。
 *
 * ⚠ **「塊が 1 つ以上在る」では足りない** ── 塊を 1 つにまとめても真になるので、
 *   直す前(1 本の帯)と見分けが付かない。**塊の名前を等値で pin する**。
 * ⚠ CSS 側も見る ── DOM に塊が在っても、間が 1px のままなら**画面では何も変わらない**
 *   (CLAUDE.md §1「検査が別の理由で成立している」)。
 *
 * ## 🔴 段 C で塊が 8 つに増えた(2026-09-21)
 *
 * ⚠ `export-entry`(バックアップ)は `when` を持たないので、**フォルダを選んでいても
 *   常に出る** ── つまりフォルダでは `export-entry` と `export-folder` が
 *   **同じ字「バックアップ」で同時に**出る(名前を短くした段 C で顕在化した衝突)。
 *   見出しで区別するには**別の塊**にするしかないが、**並び順は変えられない**
 *   (`export-folder` の位置は動かさない)ので、`export` の塊が
 *   `export-folder` を挟んで**2 つに分かれる**(`copy/open/take-in/export/
 *   this-folder/export/this-one/remove` の 8 つ)。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { initialState, reduce } from '../../src/adapter/state/app-state';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { InspectorRenderer } from '../../src/adapter/ui/render/inspector';
import { blocksFor, stripComments, withoutMedia } from '../helpers/css-blocks';
import {
  ENTRY_ACTION_WIDTH_ATTR,
  ENTRY_MENU_ACTIONS,
  entryActionWidthTier,
  INSPECTOR_EXPORT_MENU_ACTIONS,
} from '../../src/features/entry-actions';

const meta = (lid: string, title: string, archetype: EntryMeta['archetype']): EntryMeta => ({
  lid,
  title,
  archetype,
  createdAt: null,
  updatedAt: null,
  entryOrder: 1,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});

beforeEach(() => {
  document.body.textContent = '';
});

/** ⚠ 台は**フォルダ**にする ── `export-folder` はノートでは畳まれ、経路を 1 度も通らない。 */
function renderInspector(): HTMLElement {
  const root = document.createElement('div');
  document.body.append(root);
  const inspector = new InspectorRenderer(buildShell(root).inspector);
  const s = reduce(initialState, {
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta('n1', '議事録', 'folder')],
    relations: [],
  }).state;
  inspector.render(reduce(s, { type: 'SELECT_ENTRY', lid: 'n1' }).state);
  return root;
}

/** フォルダ + 元ファイル在りで組む ── `export-folder` / `write-back-file` の両方を描く。 */
function renderFolderWithLink(): HTMLElement {
  const root = document.createElement('div');
  document.body.append(root);
  const inspector = new InspectorRenderer(buildShell(root).inspector);
  let s = reduce(initialState, {
    type: 'SYS_BOOTED',
    cid: 'c1',
    metas: [meta('n1', '議事録', 'folder')],
    relations: [],
  }).state;
  s = reduce(s, { type: 'SELECT_ENTRY', lid: 'n1' }).state;
  s = reduce(s, { type: 'FILE_LINKED', lid: 'n1', name: 'memo.md' }).state;
  inspector.render(s);
  return root;
}

describe('右の列の操作は塊に分かれている(#1029 段 B / 段 C)', () => {
  it('🔴 塊の名前は等値 ── 1 つにまとめ直したら落ちる(段 C で 8 つに増えた)', () => {
    const root = renderInspector();
    const groups = [
      ...root.querySelectorAll<HTMLElement>('[data-pkc-field="inspector-action-group"]'),
    ].map((g) => g.getAttribute('data-pkc-group'));
    /**
     * 🔴 **`export` が 2 回出る**(段 C、上の docstring)。⚠ 等値 pin なので、
     *   `export-folder` の塊を `export` へ戻したら(= 衝突が再発したら)ここが
     *   6 要素に縮んで落ちる。逆に塊をもっと割ったら 8 要素を超えて落ちる。
     */
    /**
     * 🔴 **2026-11-03(#1029 / #501)に 6 つへ縮んだ** ── 書き出し系 10 件は「書き出す ▾」1 つ(`export` の塊)に畳み、
     *   元のボタンは隠した器(`inspector-export-source`)へ移した。`this-folder` の塊と 2 つ目の `export` は
     *   一覧(`context-menu`)の側の見出しになった。
     */
    /**
     * 🔴 **2026-11-19(#1982 段 1)に先頭へ `primary` が増えた** ── 常用 4 つ(編集 / リンク / 別のウィンドウ / その他 ▾)の塊。
     *   残りは隠した元(`inspector-more-source`)の中で、今までの塊のまま並ぶ。
     */
    expect(groups).toEqual(['primary', 'copy', 'open', 'take-in', 'export', 'this-one', 'remove']);
  });

  it('🔴 操作のボタンは 1 つ残らず塊の中に在る(帯へ直に足したら落ちる)', () => {
    const root = renderInspector();
    const bar = root.querySelector<HTMLElement>('[data-pkc-field="inspector-actions"]');
    expect(bar, '操作の帯が描けていない(空振り)').not.toBeNull();
    const all = [...bar!.querySelectorAll<HTMLButtonElement>('button[data-pkc-action]')];
    // ⚠ 空振り防止 ── 0 個だと「全部が塊の中」は 0 対 0 で成立する
    expect(all.length, '操作のボタンを 1 つも描けていない(空振り)').toBeGreaterThan(5);
    const loose = all
      .filter((b) => b.closest('[data-pkc-field="inspector-action-group"]') === null)
      // 🔴 書き出し系は隠した器(一覧の項目の元)── 平置きではない(`inspector-export-menu.test.ts` が見る)
      .filter((b) => b.closest('[data-pkc-field="inspector-export-source"]') === null)
      .map((b) => b.getAttribute('data-pkc-action'));
    expect(loose, '塊の外に出ているボタンが在る ── 足すときは group() の後に置く').toEqual([]);
  });

  it('🔴 塊の間は、塊の中より広い(CSS。DOM だけ分けても画面は変わらない)', () => {
    const css = withoutMedia(stripComments(readFileSync('src/styles/app.css', 'utf-8')));
    const bar = blocksFor(
      css,
      "[data-pkc-region='inspector'] [data-pkc-field='inspector-actions']",
    );
    expect(bar.length, '操作の帯の規則が読めていない(空振り)').toBe(1);
    const gap = /gap:\s*([^;]+);/.exec(bar[0]!)?.[1]?.trim();
    // ⚠ 2 つ書いてあること自体を見る(縦は隙間 / 横は塊の間)── 1 つだと塊の間が詰まる
    //   (#1982 段 2: 縦も 1px ではなく隙間のトークン)
    expect(gap, '帯の gap が「縦 横」の 2 値でない ── 塊の間が空かない').toMatch(
      /^var\(--s[2-6]\)\s+var\(--s[3-6]\)$/,
    );

    const group = blocksFor(
      css,
      "[data-pkc-region='inspector'] [data-pkc-field='inspector-action-group']",
    );
    expect(group.length, '塊の規則が読めていない(空振り)').toBe(1);
    expect(group[0], '塊が折り返せない ── 狭い列で塊ごと溢れる').toContain('flex-wrap: wrap');
    expect(group[0], '塊の中の間がトークンの隙間でない(1px の透かしへ戻っている)').toMatch(/gap:\s*var\(--s[1-3]\);/);
  });

  /**
   * 🔴 **間は「器」に持たせる。ボタン 1 個ずつに持たせない**(2026-09-21、実ブラウザが捕まえた)。
   *
   * ⚠ 1 稿目は 4 つのボタン**それぞれ**に `margin-top` を付けた ── `margin-top` は
   *   **行の境目ではなく、その要素 1 個**を押し下げるので、境目が行の途中に来る幅
   *   (実測 1440px 以上)で**「集計」だけが 8px 下へぶら下がった**。
   *   左の列の高さを数える既存の検査(#475)が、その浮きを **3 段目**として数えて落ちた。
   * 🔑 守るのは「間が在る」ではなく「**器 1 つだけに間が在り、個々のボタンには無い**」
   *   である(ボタン個体に付けると、行の途中で 1 個だけ浮く形が戻る)。
   *
   * 🔴 **⚠ 訂正(#1054 段②-2、F9)**:「行いっぱいにする(`flex: 1 0 100%`)」は
   *   **こちら側の都合**(境目のずれを避ける安全策)だったが、その代償として
   *   **7 個のタイルが常に 2 行になる**(user 指摘「詰め込みなさい」── 250px の列に
   *   7×32px は 1 行で入る幅がある)。⚠ これは「間違いの修正」であって「動線を
   *   こちらの都合と交換した」ではない ── 個々のボタンへの `margin-top` を
   *   戻すのではなく、**器 1 つに付ける間の種類**を「強制改行の間」から
   *   「1 行に収まれば同じ行内の区切り、収まらなければ改行後の区切り」
   *   (`border-inline-start` + `padding-inline-start`)へ変えた。どちらも
   *   **器 1 つにしか付いていない**ので、元の壊れ方(個体ごとの浮き)は再発しない。
   */
  it('🔴 左の列の切れ目は器 1 つが持つ(ボタン個体に間を付けない・強制改行はしない)', () => {
    const css = withoutMedia(stripComments(readFileSync('src/styles/app.css', 'utf-8')));
    const group = blocksFor(
      css,
      "[data-pkc-region='collection-bar'] [data-pkc-field='collection-app-group']",
    );
    expect(group.length, 'アプリ全体の操作の器が読めていない(空振り)').toBe(1);
    // 🔑 #1982 段 2: 塊の中の間は `--s1`(2px)── 器の外側の余白は**それに足される**ので、切れ目は塊の中の倍の間になる。
    //   ⚠ `--s2` 以上にすると、左の列の下限 242px に 7 枚の 32px タイルが 1 段で入らなくなる(上の注記「詰め込みなさい」)
    expect(group[0], '切れ目の間(器の外側の余白)を出していない').toMatch(
      /margin-inline-start:\s*var\(--s[1-6]\)/,
    );
    // 🔴 #1982 段 2: 切れ目は縦線ではなく**間**で出す(線を戻さない)
    expect(group[0], '切れ目の線が戻っている ── 区切りは間と背景の段差').not.toContain('border-inline-start');
    // 🔑 F9(#1054 段②-2)── 強制改行(`flex: 1 0 100%`)は撤去した(7 個を 1 行に詰める)
    expect(group[0], '強制改行が戻っている ── 7 個が入る幅でも必ず 2 行になる').not.toContain(
      'flex: 1 0 100%',
    );

    const btn = blocksFor(css, "[data-pkc-field='app-settings']").join('\n');
    expect(btn, '線が戻っている ── 切れ目は間で出す(地は無彩色)').not.toContain('border-top');
    expect(btn, 'ボタン個体に間が付いている ── 行の途中で 1 個だけ浮く').not.toContain(
      'margin-top',
    );
  });
});

/**
 * 🔴 **右の列(情報ペイン)が描いた塊は、`ENTRY_MENU_ACTIONS` の `group` と等値**
 * (#1029 段 C 門②)。
 *
 * ## なぜ要るか
 *
 * 直す前は `inspector.ts` の中に `group('copy')` のように**塊の名前が直書き**
 * されていた。右クリック(`context-menu.ts`)は同じ塊を `ENTRY_MENU_ACTIONS` の
 * `group` フィールドから引くので、**2 つの面が別々の場所から塊を読む形**のままだと、
 * 片方だけ塊を変えた日に右の列と右クリックの見出しが食い違う(CLAUDE.md §7)。
 *
 * 🔑 だからここでは**実物の DOM**(`InspectorRenderer` が描いた
 * `[data-pkc-group]`)と、**実装の `group` フィールド**を直接突き合わせる ──
 * どちらも「同じ表を読んでいる」という同語反復ではなく、**独立した 2 つの観測**
 * (描かれた木構造 / 元の配列)を比べる。
 */
describe('情報ペインの塊は正本(entry-actions.ts)から来る(#1029 段 C)', () => {
  it('🔴 塊を持つ 1 件残らず、描かれた data-pkc-group が ENTRY_MENU_ACTIONS の group と一致する', () => {
    const root = renderFolderWithLink();
    /**
     * 🔴 **`menuOnly` は数えない**(#1038 台帳③ C1、`start-edit`)。
     * ⚠ そういう項目は右の列に描かれない(本文の上のボタンが持つ ── 同じ操作を
     *   2 か所に置かない)。ここは**描かれている物**を見る検査なので、描かれない
     *   ことが分かっている物を見ても「無い」以外の結果が出ない(§1 の空振り)。
     */
    // 🔴 常用の 2 つ(`copy-entry-link` / `open-note-window`)は `primary` の塊に出る(#1982 段 1)── 下で別に見る
    const VISIBLE = ['copy-entry-link', 'open-note-window'];
    const withGroup = ENTRY_MENU_ACTIONS.filter(
      (a) =>
        a.group !== undefined &&
        a.menuOnly !== true &&
        !INSPECTOR_EXPORT_MENU_ACTIONS.includes(a.action) &&
        !VISIBLE.includes(a.action),
    );
    for (const action of VISIBLE) {
      expect(
        root.querySelector(`[data-pkc-action="${action}"]`)?.closest('[data-pkc-group]')?.getAttribute('data-pkc-group'),
        `${action} は常用の塊(primary)に居る`,
      ).toBe('primary');
    }
    // ⚠ 空振り防止 ── 塊を持つ物が 0 件なら、下のループは何も見ない
    expect(withGroup.length, '塊を持つ操作が 0 件(空振り)').toBeGreaterThan(10);
    for (const a of withGroup) {
      const btn = root.querySelector(`[data-pkc-action="${a.action}"]`);
      expect(btn, `${a.action} のボタンが描かれていない`).not.toBeNull();
      const groupEl = btn!.closest('[data-pkc-group]');
      expect(groupEl, `${a.action} を包む塊(data-pkc-group)が無い`).not.toBeNull();
      expect(
        groupEl!.getAttribute('data-pkc-group'),
        `${a.action} の塊が正本(entry-actions.ts の group)と食い違っている`,
      ).toBe(a.group);
    }
  });

  it('🔴 書き出し系は隠した器に在り、「書き出す ▾」は export の塊の中に在る', () => {
    const root = renderFolderWithLink();
    const src = root.querySelector<HTMLElement>('[data-pkc-field="inspector-export-source"]');
    expect(src, '一覧の項目の元の器が無い(空振り)').not.toBeNull();
    expect(src!.hidden).toBe(true);
    for (const a of INSPECTOR_EXPORT_MENU_ACTIONS) {
      expect(src!.querySelector(`[data-pkc-action="${a}"]`), `${a} が元の器に無い`).not.toBeNull();
    }
    expect(
      root
        .querySelector('[data-pkc-action="open-export-menu"]')
        ?.closest('[data-pkc-group]')
        ?.getAttribute('data-pkc-group'),
    ).toBe('export');
  });

  it('🔴 フォルダを選んでも、元の器は隠れたまま(export-folder を出す処理が器ごと出さない)', () => {
    const root = renderFolderWithLink();
    const folderBtn = root.querySelector<HTMLButtonElement>('[data-pkc-action="export-folder"]');
    expect(folderBtn, 'export-folder のボタンが描かれていない(空振り)').not.toBeNull();
    expect(folderBtn!.hidden, 'フォルダなのに export-folder が畳まれている').toBe(false);
    expect(
      root.querySelector<HTMLElement>('[data-pkc-field="inspector-export-source"]')!.hidden,
      '元の器が出てしまった(書き出し系が平置きに戻る)',
    ).toBe(true);
  });

  it('🔴 ノートでは export-folder が畳まれる(一覧に出ない)', () => {
    const root = document.createElement('div');
    document.body.append(root);
    const inspector = new InspectorRenderer(buildShell(root).inspector);
    const s = reduce(initialState, {
      type: 'SYS_BOOTED',
      cid: 'c1',
      metas: [meta('n1', '議事録', 'text')],
      relations: [],
    }).state;
    inspector.render(reduce(s, { type: 'SELECT_ENTRY', lid: 'n1' }).state);
    const folderBtn = root.querySelector('[data-pkc-action="export-folder"]');
    expect(folderBtn, 'export-folder のボタンが描かれていない(空振り)').not.toBeNull();
    expect((folderBtn as HTMLButtonElement).hidden, 'ノートなのに export-folder が出ている').toBe(true);
  });

  it('🔴 描かれたボタンの幅の段が、正本(entryActionWidthTier)と一致する', () => {
    const root = renderFolderWithLink();
    // ⚠ `menuOnly` は右の列に描かれない(上のテストと同じ理由)
    for (const a of ENTRY_MENU_ACTIONS.filter((a) => a.menuOnly !== true)) {
      const btn = root.querySelector(`[data-pkc-action="${a.action}"]`);
      expect(btn, `${a.action} のボタンが描かれていない`).not.toBeNull();
      /**
       * 🔴 #2177 段 2: 画面に出す常用(1 段のバー。`data-pkc-group="primary"`)は幅の段を持たない ──
       *   「編集」は 2 字、ほかはアイコンだけ(名前の長さで幅を揃える必要が無い)。段は一覧の元のボタンだけが持つ。
       */
      if (btn!.closest('[data-pkc-group="primary"]') !== null) {
        expect(btn!.getAttribute(ENTRY_ACTION_WIDTH_ATTR), `${a.action}(常用のバー)に幅の段が残っている`).toBeNull();
        continue;
      }
      expect(
        btn!.getAttribute(ENTRY_ACTION_WIDTH_ATTR),
        `${a.action} の幅の段が正本と食い違っている`,
      ).toBe(entryActionWidthTier(a.label));
    }
  });

  it('🔑 ENTRY_MENU_ACTIONS が使う塊は 6 つ(copy/export/open/remove/this-folder/this-one)', () => {
    // ⚠ `take-in` は `ENTRY_MENU_ACTIONS` の外(`adopt-external-images`)専用なので含まれない
    const groups = new Set(
      ENTRY_MENU_ACTIONS.map((a) => a.group).filter((g): g is string => g !== undefined),
    );
    expect([...groups].sort()).toEqual(
      ['copy', 'export', 'open', 'remove', 'this-folder', 'this-one'].sort(),
    );
  });
});
