import { test, expect, type Page } from '@playwright/test';
import {
  clickReal,
  collectPageErrors,
  createEntry,
  expectMainGapUnderBudget,
  gotoApp,
  markCpu,
  traceMainCpu,
  openViewPane,
  useSplitEditor,
  transitionsSettled,
  openBrowse,
  openBarMenu,
} from './helpers';

/**
 * 2 ペインタブファイラ(#241 段⑥-a)。
 *
 * 🔴 **unit では原理的に届かない層だけ**をここで見る:
 * 1. **実マウスの 2 クリック** ── 合成 `click` を 2 回撃つのと、実機で 2 回押すのは別
 * 2. **面が本当に見えているか** ── `hidden` の付け替えと CSS の噛み合いは
 *    happy-dom では読めない(`toBeVisible` は実レイアウトを見る)
 * 3. **左右が本当に横に並んでいるか** ── `grid-template-columns: 1fr auto 1fr` が
 *    効いていなければ、片方が画面の外へ落ちる(unit は幅を持たない)
 */

const PANE = (side: string): string =>
  `[data-pkc-region="dual-pane"][data-pkc-side="${side}"]`;
const ROWS = (side: string): string => `${PANE(side)} [data-pkc-region="dual-table"] tbody tr`;

/**
 * 🔴 **本物の導線で開く**(user 指摘 2026-08-19「2 ペインファイラは**アプリとして**
 * Office のように組み込みの導線を用意しろ」)。
 * ⚠ 1 稿目は左の列の帯のボタンを押していたが、**そのボタンはもう無い** ──
 *   ここを直さないと、導線を消した瞬間に smoke ごと嘘になる。
 * ⚠ タイルは**アプリのタブを開かないと描かれない**(左の列は探し方で切り替わる)。
 */
async function openDual(page: Page): Promise<void> {
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');
}

async function makeFolder(page: Page, title: string): Promise<void> {
  await createEntry(page, 'folder');
  const t = page.locator('[data-pkc-field="editor-title"]');
  if (await t.count()) await t.fill(title);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
}

test('🔴 2 ペインを開いて、左で選んだものを右の場所へ移す', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  // ① 面を開く(左の列のボタン)
  await openDual(page);
  await expect(page.locator('[data-pkc-view-pane="dual"]')).toBeVisible();
  await expect(page.locator('[data-pkc-view-pane="detail"]'), '本文の面が出たまま').toBeHidden();

  /**
   * ② 🔴 **左右が横に並んでいる**(縦積みや、片方が画面外に落ちていない)。
   * ⚠ 「要素が在る」だけでは足りない ── **座標**で見る(CSS が効いていなければ
   *   `x` が同じになる / 片方の幅が 0 になる)。
   */
  const left = await page.locator(PANE('left')).boundingBox();
  const right = await page.locator(PANE('right')).boundingBox();
  expect(left, '左のペインが描かれていない').not.toBeNull();
  expect(right, '右のペインが描かれていない').not.toBeNull();
  expect(right!.x, '左右が横に並んでいない').toBeGreaterThan(left!.x + left!.width - 1);
  expect(Math.abs(left!.width - right!.width), '左右の幅が違う(元と先が対等に見えない)')
    .toBeLessThan(2);

  await expect(page.locator(ROWS('left'))).toHaveCount(2);
  await expect(page.locator(ROWS('right'))).toHaveCount(2);

  // ③ 🔴 実マウスの 2 クリックで、**右だけ**がフォルダの中へ入る
  await page.locator(ROWS('right')).first().dblclick();
  /**
   * ⚠ **パンくずだけを見る**(着地前レビュー R7)。ペイン全体で探すと、
   * ルートに居るときは**表の行そのものが「はこ」**なので、ダブルクリックが
   * 1 ミリも効かなくても真になる(CLAUDE.md §1「面へスコープする」)。
   */
  await expect(page.locator(`${PANE('right')} [data-pkc-region="dual-crumbs"]`)).toContainText(
    'はこ',
  );
  await expect(page.locator(ROWS('right')), '右がフォルダに入れていない').toHaveCount(0);
  await expect(page.locator(ROWS('left')), '押していない左まで動いた').toHaveCount(2);

  /**
   * ④ 左のノートを選ぶ ── 焦点が左へ移り、**そちらが「元」だと情報行が言う**。
   * ⚠ 2026-08-19 の作り直しで、向きは**操作の文言から情報行へ移った**
   *   (操作行は `F6 移す` で固定 ── 焦点で字が入れ替わると端が揃わない)。
   */
  await page.locator(ROWS('left')).nth(1).click();
  await expect(page.locator(PANE('left'))).toHaveAttribute('data-pkc-focused', '');
  await expect(
    page.locator(`${PANE('left')} [data-pkc-field="dual-count"]`),
    '焦点の側が「元」だと出ていない',
  ).toContainText('(ここから移す・コピーします)');
  await expect(page.locator('[data-pkc-field="dual-move"]')).toContainText('移す');

  // ⑤ 移す ── 右(= はこの中)に現れ、左からは消える
  await clickReal(page, '[data-pkc-field="dual-move"]');
  await expect(page.locator(ROWS('right')), '右へ移っていない').toHaveCount(1);
  await expect(page.locator(ROWS('left')), '左から消えていない').toHaveCount(1);
  // 🔴 移した先で、動いてきた行が選ばれたまま(印が付いている)── どの行が来たか分かる(#1626)。
  //    ⚠ 焦点は動かさない(元の側のまま)。既存の道中の続き(新しく起動しない)
  await expect(
    page.locator(`${PANE('right')} [data-pkc-entry][data-pkc-marked]`),
    '移した先で、動いてきた行が選ばれていない',
  ).toHaveCount(1);
  await expect(page.locator(PANE('left')), '移したら焦点が先の側へ動いた').toHaveAttribute('data-pkc-focused', '');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 何も選ばずに押したら、理由が画面に出る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openDual(page);

  await clickReal(page, '[data-pkc-field="dual-move"]');
  /**
   * ⚠ **観測点は状態の行だけ**(CLAUDE.md §1 の 7 度目)── root 全体の
   * `textContent` で探すと、お知らせのカードや本文に満たされて常に真になる。
   */
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('移すものを選んでください');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 タブを追加して、別の場所を 1 つのペインに持てる', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await openDual(page);

  const tabs = page.locator(`${PANE('left')} [data-pkc-region="dual-tab"]`);
  await expect(tabs).toHaveCount(1);
  // ⚠ 最後の 1 枚には閉じる口を出さない(押しても何も起きないボタンを作らない)
  await expect(page.locator(`${PANE('left')} [data-pkc-action="dual-tab-close"]`)).toHaveCount(0);

  await clickReal(page, `[data-pkc-action="dual-tab-add"][data-pkc-side="left"]`);
  await expect(tabs).toHaveCount(2);
  await page.locator(ROWS('left')).first().dblclick();
  await expect(tabs.nth(1), '2 枚目のタブが行き先を名乗っていない').toContainText('はこ');
  await expect(tabs.nth(0), '足す前のタブまで動いた').toContainText('ルート');

  // 1 枚目へ戻ると、ルートの中身が出る
  await tabs.nth(0).locator('[data-pkc-action="dual-tab-activate"]').click();
  await expect(page.locator(ROWS('left'))).toHaveCount(1);

  await page.locator(`${PANE('left')} [data-pkc-action="dual-tab-close"]`).first().click();
  await expect(tabs).toHaveCount(1);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **キーボードだけで動かせる**(#273。user 指摘 2026-08-19
 * 「OS のファイラと同じことができないといけません / 往年の FD などを見習って」)。
 *
 * ⚠ unit は合成 event と happy-dom の `activeElement` を見ている ── 実機で
 * **本当に焦点が乗り、本当のキーが届くか**はここでしか分からない
 * (焦点の移動は実ブラウザと happy-dom で最も食い違う所である)。
 */
test('🔴 2 ペインをキーボードだけで動かす (#273)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openDual(page);

  // ① 行を押して焦点を作る(ここから先は**キーだけ**)
  await page.locator(ROWS('left')).first().click();
  await expect(page.locator(PANE('left'))).toHaveAttribute('data-pkc-focused', '');

  /**
   * ② ↓ で**カーソルだけ**が送られる(2026-08-19 の作り直し)。
   *
   * ⚠ 直す前のこの行は「印が 1 件ある」を見ていたが、①のクリックが既に 1 件
   *   印を付けているので、**↓ が何もしなくても緑**だった(CLAUDE.md §1 の空振り)。
   * 🔑 いまは「**カーソルが 2 行目に在り、印は 1 行目のまま**」を等値で見る ──
   *   カーソルと印を分けたことが、この 2 行でしか言えない。
   */
  await page.keyboard.press('ArrowDown');
  const rowKey = (loc: ReturnType<Page['locator']>) => loc.getAttribute('data-pkc-entry');
  const first = await rowKey(page.locator(ROWS('left')).nth(0));
  const second = await rowKey(page.locator(ROWS('left')).nth(1));
  await expect(
    page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-cursor]`),
    '↓ でカーソルが送られていない',
  ).toHaveAttribute('data-pkc-entry', second ?? '');
  await expect(
    page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`),
    '↓ で印まで動いた(カーソルと分けた意味が消える)',
  ).toHaveAttribute('data-pkc-entry', first ?? '');

  // ③ Tab で反対のペインへ(FD の基本操作)
  await page.keyboard.press('Tab');
  await expect(page.locator(PANE('right')), 'Tab で反対側へ移っていない').toHaveAttribute(
    'data-pkc-focused',
    '',
  );

  // ④ Enter でフォルダの中へ ── 押した側だけが入る
  await page.keyboard.press('Enter');
  await expect(page.locator(`${PANE('right')} [data-pkc-region="dual-crumbs"]`)).toContainText(
    'はこ',
  );
  await expect(page.locator(ROWS('left')), '押していない側まで入った').toHaveCount(2);

  // ⑤ Backspace で戻れる
  await page.keyboard.press('Backspace');
  await expect(page.locator(ROWS('right')), 'Backspace で親へ戻れない').toHaveCount(2);

  /**
   * 🔴 **F5 を押しっぱなしにしても、写しは 1 件だけ**(keydown の repeat は無視する)。
   * 右(焦点は右)から Tab で左へ戻り、印の付いた行を右へ写す。押しっぱなし = down を 4 回
   * (2 回目以降は repeat:true の keydown になる)。
   */
  await page.keyboard.press('Tab');
  await expect(page.locator(PANE('left')), 'Tab で左へ戻れていない').toHaveAttribute(
    'data-pkc-focused',
    '',
  );
  for (let i = 0; i < 4; i++) await page.keyboard.down('F5');
  await page.keyboard.up('F5');
  await expect(
    page.locator(ROWS('right')),
    'F5 の押しっぱなしで写しが 1 件でない(repeat を無視していない)',
  ).toHaveCount(3);
  await page.waitForTimeout(300);
  await expect(page.locator(ROWS('right')), '押しっぱなしの後から写しが増えた').toHaveCount(3);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **その場で名前を打ち替える**(#273 段④)。
 * ⚠ 焦点と `select()`、そして「打っている最中に面の鍵へ化けない」ことは
 * 実ブラウザでしか確かめられない(合成 event では焦点の意味論が違う)。
 */
test('🔴 F2 で名前を打ち替えられる (#273)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await makeFolder(page, 'ふた');
  await openDual(page);

  await page.locator(ROWS('left')).first().click();
  await page.keyboard.press('F2');
  const input = page.locator(`${PANE('left')} [data-pkc-field="dual-rename"]`);
  await expect(input, 'F2 で入力欄が出ていない').toBeVisible();
  // ⚠ 出た時点で**打てる**(全選択されている)── 打ち直すだけで置き換わる
  await page.keyboard.type('あたらしい名前');
  await page.keyboard.press('Enter');
  await expect(input, '確定したのに入力欄が残っている').toHaveCount(0);
  await expect(page.locator(ROWS('left')).first()).toContainText('あたらしい名前');

  // 確定のあとも**キーボードが生きている**(マウスを挟まず ↓ でカーソルが動く)
  const cursorRow = page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-cursor]`);
  const cursorBefore = await cursorRow.first().getAttribute('data-pkc-entry');
  await page.keyboard.press('ArrowDown');
  await expect
    .poll(() => cursorRow.first().getAttribute('data-pkc-entry'), '名前の確定のあと ↓ でカーソルが動かない')
    .not.toBe(cursorBefore);

  /**
   * 🔴 #1087 D7 / D2: 印が 2 件のとき、F2 は名前を打たせず「1 件だけ」と断る。
   *   右クリックしても印は崩れない(押した行が印の中なら印を保つ)。
   */
  const marks = page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`);
  /**
   * ⚠ **同じ行を素で 2 回続けて押さない** ── 500ms 以内の 2 回は「2 クリック」で、フォルダなら中へ入る
   *   (`binder.ts` の `maybeDoubleOpen`。製品の約束どおり)。直す前はここで 1 行目(フォルダ)を素で 2 回押しており、
   *   2 回の間隔が 500ms を切った回に左のペインがフォルダの中(0 件)へ入って、2 行目が無くなっていた
   *   (全量・並列の smoke で実際に落ちた。落ちた画面は「› あたらしい名前 / ここには何もありません」)。
   * 🔑 行は 2 行(はこ・ふた)在るので作り足さない。素で押すのは 2 行目、印を足すのは 1 行目(Ctrl)。
   */
  await expect(page.locator(ROWS('left')), '前提が崩れている(2 行ない)').toHaveCount(2);
  await page.locator(ROWS('left')).nth(1).click();
  await page.locator(ROWS('left')).first().click({ modifiers: ['Control'] });
  await expect(marks, '前提が崩れている(印が 2 件にならない)').toHaveCount(2);
  await page.keyboard.press('F2');
  await expect(input, '印が複数なのに名前の入力欄が出た').toHaveCount(0);
  await expect(page.locator('[data-pkc-region="status"]'), '断りの字が出ていない').toContainText(
    '1 件だけ',
  );
  await page.locator(ROWS('left')).nth(1).click({ button: 'right' });
  await expect(
    page.locator('[data-pkc-region="context-menu"]'),
    '空振り防止(右クリックのメニューが出ていない)',
  ).toBeVisible();
  await expect(marks, '右クリックで印が 1 件に崩れた').toHaveCount(2);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **整理の面で、その場にノートを作れる**(#273)。
 *
 * 🔴 unit(`tests/adapter/dual-filer.test.ts`)は「種類」と「入れ先」を見ている。
 * **ここが見るのは実機でしか捕まらない 2 つ**である ──
 * ① **`Shift + F4` が本当に届くか**(合成 `keydown` は修飾の組み合わせを素通りする)
 * ② **作っても面から放り出されないか**(`hidden` の付け替えと CSS の噛み合いは
 *    happy-dom では読めない ── 本文の面へ飛ぶと 2 ペインは消える)
 */
test('🔴 Shift + F4 で、いまの場所にノートを作る(面から出ない) (#273)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await openDual(page);

  // ⚠ 「はこ」の中へ入ってから作る ── 入れ先が**そのペインの場所**であることを見る
  await page.locator(ROWS('left')).first().dblclick();
  // 🔑 **前提を assert する** ── 入った直後に焦点がペインに残っていなければ、
  //    以降の鍵は 1 つも当たらない(「鍵が効かない」と「焦点が無い」を混ぜない)
  /**
   * 🔴 **前提を assert する ── ただし「DOM の焦点」で**(2026-08-24)。
   *
   * ⚠ 1 稿目は `data-pkc-focused` を見ていたが、あれは **state の印**であって
   *   `document.activeElement` ではない ── 印は立っているのに焦点は `body` に
   *   落ちている、という食い違いを**測れなかった**(実際そうなっていた)。
   * 🔑 鍵が当たるかを決めるのは **keydown の的**なので、そちらを見る。
   */
  const focusedSide = await page.evaluate(
    () =>
      document.activeElement
        ?.closest('[data-pkc-region="dual-pane"]')
        ?.getAttribute('data-pkc-side') ?? null,
  );
  expect(
    focusedSide,
    'マウスで入った直後、焦点がペインの外(body)に落ちている ── 以降の鍵が 1 つも当たらない',
  ).toBe('left');
  const before = await page.locator(ROWS('left')).count();

  await page.keyboard.press('Shift+F4');
  await expect(
    page.locator(ROWS('left')),
    'Shift + F4 でノートが増えていない(鍵が届いていない)',
  ).toHaveCount(before + 1);
  await expect(page.locator(ROWS('left'))).toContainText(['新しいノート']);

  // 🔴 **面から出ていない** ── 作ったらその場に出るのが FD の作法
  await expect(page.locator(PANE('left')), '作ったら 2 ペインが消えた').toBeVisible();

  // ⚠ 対照群 ── **F7 はフォルダ**を作る(同じ口を通すので、種類を取り違えていないこと)
  await page.keyboard.press('F7');
  await expect(page.locator(ROWS('left'))).toHaveCount(before + 2);
  await expect(page.locator(ROWS('left'))).toContainText(['新しいフォルダ']);

  /**
   * 🔴 束 G1(台帳 #1852 / 依頼 228): 右のペインが開いているフォルダを、左から「ゴミ箱へ」入れると、
   * 右はいちばん上ではなく**親のフォルダ**を見せ、そう言う。起動は増やさない(上で作った「はこ」の中の「新しいフォルダ」を使う)。
   */
  await page.locator(ROWS('right')).first().dblclick(); // 右も「はこ」の中へ
  await expect(page.locator(`${PANE('right')} [data-pkc-region="dual-crumbs"]`)).toContainText('はこ');
  await page.locator(ROWS('right')).filter({ hasText: '新しいフォルダ' }).dblclick(); // 右は「新しいフォルダ」の中
  await expect(
    page.locator(`${PANE('right')} [data-pkc-region="dual-crumbs"]`),
    '前提: 右が「新しいフォルダ」の中に入っていない',
  ).toContainText('新しいフォルダ');
  await page.locator(ROWS('left')).filter({ hasText: '新しいフォルダ' }).click();
  // ⚠ 左の行に印が付いたのを見てから押す ── 「ゴミ箱へ」は印の付いた行に効く。直前まで右のペインを押していたので、
  //   負荷で左の印が付く前に押すと何も移らない(全量の smoke で実際に落ちた)
  await expect(
    page.locator(`${ROWS('left')}[data-pkc-marked]`).filter({ hasText: '新しいフォルダ' }),
    '前提: 左の「新しいフォルダ」に印が付いていない',
  ).toHaveCount(1);
  await clickReal(page, '[data-pkc-field="dual-delete"]');
  await expect(
    page.locator(ROWS('left')).filter({ hasText: '新しいフォルダ' }),
    '前提: 左の「新しいフォルダ」がゴミ箱へ移っていない',
  ).toHaveCount(0);
  const rightCrumbs = page.locator(`${PANE('right')} [data-pkc-region="dual-crumbs"]`);
  await expect(rightCrumbs, '右が親のフォルダ「はこ」へ移っていない').toContainText('はこ');
  await expect(rightCrumbs, '右がまだ消えたフォルダを指している').not.toContainText('新しいフォルダ');
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '移ったことを親の名前つきで言っていない',
  ).toContainText('開いていたフォルダがゴミ箱へ移ったので、親のフォルダ「はこ」を見せています');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **マウスで動かしたあとも、鍵が効き続ける**(#273、2026-08-24 に実測して見つけた)。
 *
 * ⚠ この面は帯も表も**指紋が変われば丸ごと組み直す**ので、押したボタンが
 *   押した結果 消える ── `document.activeElement` が `body` へ落ちると、
 *   `dual` 文脈の鍵が **1 つも当たらなくなる**(`Backspace` で戻ることすらできない)。
 * 🔑 観測点は **`document.activeElement` がペインの中に在るか** ──
 *   `data-pkc-focused` は **state の印**であって焦点ではない(1 稿目はそれを見て
 *   「前提は満たされている」と読み違えた)。
 */
test('🔴 パンくず・タブをマウスで押しても、焦点がペインの外へ落ちない (#273)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await openDual(page);

  const focusedSide = (): Promise<string | null> =>
    page.evaluate(
      () =>
        document.activeElement
          ?.closest('[data-pkc-region="dual-pane"]')
          ?.getAttribute('data-pkc-side') ?? null,
    );

  // ① フォルダへ入る(マウス)→ ② パンくずでルートへ戻る(マウス)
  await page.locator(ROWS('left')).first().dblclick();
  expect(await focusedSide(), 'フォルダへ入った直後に焦点が外れた').toBe('left');
  await page.locator(`${PANE('left')} [data-pkc-action="dual-crumb"]`).first().click();
  expect(await focusedSide(), 'パンくずを押した直後に焦点が外れた').toBe('left');

  // ③ タブを追加して切り替える(マウス)── 帯は指紋が変わるたび組み直される
  await clickReal(page, `${PANE('left')} [data-pkc-action="dual-tab-add"]`);
  expect(await focusedSide(), 'タブを追加した直後に焦点が外れた').toBe('left');
  await page.locator(`${PANE('left')} [data-pkc-action="dual-tab-activate"]`).first().click();
  expect(await focusedSide(), 'タブを切り替えた直後に焦点が外れた').toBe('left');

  // 🔑 **鍵が本当に効く**(焦点の位置だけでなく、結果で見る)
  await page.keyboard.press('F7');
  await expect(
    page.locator(ROWS('left')),
    'マウスで動かしたあと、F7 が効いていない',
  ).toContainText(['新しいフォルダ']);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **面を一巡して、押しても何も起きない口が無いことを見る**(#273)。
 *
 * user 指示 2026-08-14「**自前の headless で拾える不具合を cowork に拾わせたら、
 * それはこちらのテスト不足**」── 実機へ渡す前に、**この面の押せる口を全部押す**。
 * ⚠ 観測点は「何かが起きたか」= **状態の行に何か出るか / 画面が変わるか** ──
 *   dead click は「押しても状態の行が空のまま、画面も同じ」で現れる。
 */
test('🔴 2 ペインの押せる口に、無反応が 1 つも無い (#273)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openDual(page);

  /**
   * 何も選ばずに押す ── **全部が理由を出す**(無言で終わらない)。
   *
   * ⚠ **見るのは器ではなく字の所**(`status-text`。2026-09-04、#671)── 状態の行は
   *   同じ器に**狭すぎる端末への断り書き**も持つようになったので、器を丸ごと
   *   空にすると**その断り書きごと壊す**(実際に踏んだ:器の `textContent` を
   *   空にした瞬間、字の span も押す口も DOM から消えた)。
   */
  const statusText = page.locator('[data-pkc-field="status-text"]');
  // 🔴 下のボタンの字は「ゴミ箱へ」(動詞を言う。移す / コピーと並ぶ)
  await expect(page.locator('[data-pkc-field="dual-delete"]'), 'ゴミ箱へ入れるボタンの字').toContainText('ゴミ箱へ');
  for (const field of ['dual-move', 'dual-copy', 'dual-rename-begin', 'dual-delete']) {
    await statusText.evaluate((el) => (el.textContent = ''));
    // 🔴 名前の変更は「その他 ▾」の奥(#1442 S3-2)
    if (field === 'dual-rename-begin') await openBarMenu(page, 'dual-more');
    await clickReal(page, `[data-pkc-field="${field}"]`);
    await expect(
      statusText,
      `${field}: 何も選ばずに押したのに無言(dead click)`,
    ).not.toHaveText('');
  }

  /** 選んだ状態で、壊さない口(名前を変える)が本当に開く。 */
  await page.locator(ROWS('left')).first().click();
  await openBarMenu(page, 'dual-more');
  await clickReal(page, '[data-pkc-field="dual-rename-begin"]');
  await expect(
    page.locator(`${PANE('left')} [data-pkc-field="dual-rename"]`),
    '選んでいるのに入力欄が出ない',
  ).toBeVisible();
  await page.keyboard.press('Escape');

  /** 新しいフォルダ ── 押したら**行が増える**(押しても何も起きない、にしない)。 */
  const before = await page.locator(ROWS('left')).count();
  await openBarMenu(page, 'dual-more');
  await clickReal(page, '[data-pkc-field="dual-mkdir"]');
  await expect(page.locator(ROWS('left')), 'フォルダが増えていない').toHaveCount(before + 1);

  /**
   * 写す ── 反対側が空のルートなので、押したら右の件数が増える。
   * ⚠ **さっき押したのと別の行**を押す ── 同じ座標を短い間に 2 回押すと、
   *   ブラウザが**ダブルクリック**と数えてフォルダの中へ入ってしまう
   *   (この test を書いたとき実際に踏んだ。製品ではなく叩き方の問題)。
   */
  await page.locator(ROWS('left')).last().click();
  // ⚠ 空振り防止 ── 押した行が本当に印になっているか(なっていなければ以降は無意味)
  await expect(
    page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`),
    '行を押したのに印が付いていない',
  ).toHaveCount(1);
  await clickReal(page, '[data-pkc-field="dual-copy"]');
  /**
   * 🔴 **行き先を名乗る**(#671 の着地前の動線レビュー A、2026-09-04)。
   *
   * ⚠ 直す前は「1 件を写しました」だけで、**どこへ行ったか 1 文字も出ていなかった** ──
   *   隣の「移す」は「N 件を『◯◯』へ移しました」と名乗っている。
   * 🔴 スマホでは相手のペインが**画面に居ない**ので、ここが唯一の手がかりである。
   * 🔑 右のペインは触っていないのでルートに居る ── だから「ルート」と名乗るのが正しい。
   */
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '写した先の名前が出ていない(見えない場所へ物が飛ぶ)',
  ).toContainText('「ルート」へコピーしました');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **左右のあいだで掴んで落とす**(#273 段⑤)。
 *
 * 🔴 **unit では原理的に届かない層**をここで見る:
 * ① **実 HTML5 D&D** ── `DataTransfer` は happy-dom に無いので、unit が見ているのは
 *    「stub を渡したときの分岐」であって、**ブラウザが本当に drag を始めるか**ではない
 *    (`draggable` 属性の綴り違い・CSS の `user-select` による掴み損ねは unit を素通りする)
 * ② **ペインの地に本当に面積が在るか** ── 落とし先として使うのは行の無い所なので、
 *    高さが 0 だと**狙えない**(unit は幅も高さも持たない)
 */
test('🔴 左のペインから掴んで、右のペインへ落とす (#273 段⑤)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openDual(page);

  await expect(page.locator(ROWS('left'))).toHaveCount(2);
  await expect(page.locator(ROWS('right'))).toHaveCount(2);

  // ① 右だけを「はこ」の中へ入れる(左右が別の場所を見ている状態を作る)
  await page.locator(ROWS('right')).first().dblclick();
  await expect(page.locator(`${PANE('right')} [data-pkc-region="dual-crumbs"]`)).toContainText(
    'はこ',
  );
  await expect(page.locator(ROWS('right')), '右が空のフォルダに入れていない').toHaveCount(0);

  /**
   * ② 🔴 **左の平のノートを掴んで、右のペインの地へ落とす。**
   * ⚠ 落とし先はペインそのもの(行が 0 件なので、狙えるのは地しかない)──
   *   ここに面積が無ければ Playwright は落とす座標を作れず、この test は落ちる。
   */
  const note = `${ROWS('left')}[data-pkc-archetype="text"]`;
  await page.dragAndDrop(note, PANE('right'));

  /**
   * ⚠ **アプリ自身の信号を先に待つ**(#240 の smoke と同じ理由)── 行数を先に
   *   見ると、合成 D&D の掴み損ねを「移動が壊れた」と読み違える。
   */
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '掴んで落とせていない(または行き先を名乗っていない)',
  ).toContainText('「はこ」へ移しました');
  await expect(page.locator(ROWS('right')), '右(はこ の中)へ入っていない').toHaveCount(1);
  await expect(page.locator(ROWS('left')), '左から消えていない').toHaveCount(1);

  /**
   * ③ 🔴 **逆向きも通る** ── 右から掴んで、ルートを見ている左のペインへ落とす。
   * ⚠ 片方向だけ確かめて「D&D が効く」と書かない(§7「対称の反対側を疑う」)。
   */
  await page.dragAndDrop(`${ROWS('right')}[data-pkc-archetype="text"]`, PANE('left'));
  await expect(page.locator(ROWS('left')), '左(ルート)へ戻せていない').toHaveCount(2);
  await expect(page.locator(ROWS('right')), '右から出ていない').toHaveCount(0);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **作り直した見た目を、実レイアウトで確かめる**(2026-08-19。
 * user 指示「ボタン配置やペインの見せ方、列全てがイライラさせる醜いデザイン」)。
 *
 * ⚠ ここは **unit では原理的に届かない層**だけを見る ── どれも
 *   「DOM に在るか」ではなく「**実際に何 px どこに置かれたか**」である:
 * 1. 操作行が**左右ペインより下**に、**器の幅いっぱい**で在る
 * 2. 5 つのボタンの**幅が揃っている**(等分割 ── 直す前は文字数なりで端が揃わなかった)
 * 3. **名前の列がいちばん広い**(直す前は種類の列と同じ幅だった)
 */
test('🔴 操作行は下端の全幅・等分割で、名前の列がいちばん広い', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openDual(page);

  const box = async (sel: string) => {
    const b = await page.locator(sel).first().boundingBox();
    expect(b, `${sel} が画面に無い`).not.toBeNull();
    return b!;
  };
  const body = await box('[data-pkc-region="dual-body"]');
  const cmds = await box('[data-pkc-region="dual-commands"]');
  expect(cmds.y, '操作行がペインより上に在る(左右の間へ戻っている)').toBeGreaterThan(body.y);
  // ⚠ 幅は**器いっぱい**(1px の丸めは許す)
  expect(Math.abs(cmds.width - body.width), '操作行が全幅でない').toBeLessThanOrEqual(1);

  const widths = await page
    .locator('[data-pkc-region="dual-commands"] > button')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  /**
   * ⚠ **実数で pin する**(下限にしない)── 1 本足すたびに**ここを見に来る**のが
   *   狙いである。操作行は等分割なので、増やせば 1 つあたりが狭くなる:
   *   足すときは「この幅で字が読めるか」を必ず測り直すこと。
   * 🔑 6 本目は「ノート」(#273、2026-08-24)。
   */
  // 🔑 7 本目は「下見」(#273 残件、2026-08-25)
  // 🔴 #1442 S3-2: 帯に出すのは 4 つ(コピー・移す・ゴミ箱へ・プレビュー)。名前・フォルダ・ノートは「その他 ▾」の奥(字の見える行)── 合計 7 は変わらない
  expect(widths.length, 'タイルが 4 つ出ていない').toBe(4);
  expect(
    await page.locator('[data-pkc-region="dual-commands"] button').count(),
    '奥へ回した 3 つを含めて 7 つの操作が揃っていない(消した物がある)',
  ).toBe(7);
  expect(
    Math.max(...widths) - Math.min(...widths),
    `ボタンの幅が揃っていない(等分割になっていない): ${widths.join(' / ')}`,
  ).toBeLessThanOrEqual(1);

  const cols = await page
    .locator(`${PANE('left')} [data-pkc-region="dual-table"] thead th`)
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  expect(cols.length, '列見出しが 3 つ出ていない').toBe(3);
  expect(
    cols[0],
    `名前の列がいちばん広くない(${cols.join(' / ')})`,
  ).toBeGreaterThan(Math.max(cols[1] ?? 0, cols[2] ?? 0) * 2);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **Space で飛び飛びに選べる**(2026-08-19。設計 doc §3-3)。
 * ⚠ 実ブラウザで見るのは **`Space` がページを送らない**ことも含む ── 既定を
 *   止め忘れると、押すたびに一覧がスクロールして「押した行が見えなくなる」。
 */
test('🔴 Space は印を付けて 1 行下へ(ページは動かない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  for (const t of ['あ', 'い', 'う']) {
    await createEntry(page, 'text');
    const title = page.locator('[data-pkc-field="editor-title"]');
    if (await title.count()) await title.fill(t);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  await openDual(page);

  await page.locator(ROWS('left')).first().click();
  const marked = page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`);
  // ⚠ 押した行に印が 1 つ(前提)
  await expect(marked).toHaveCount(1);
  // Space で外れて 1 行下へ → もう一度 Space で 2 行目に印
  await page.keyboard.press('Space');
  await expect(marked, 'Space で印が外れていない').toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(marked, 'Space で印が付いていない').toHaveCount(1);
  // 1 つ飛ばして印 ── カーソルと印が別だからできる
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(marked, '飛び飛びに選べていない').toHaveCount(2);

  /**
   * ⑥ 🔴 **行の「PDF で書き出す」は、押した行のノートを刷り、刷った後は見ていたノートへ戻る**
   *   (#1087、`print-note.ts` の `restore`)。
   * ⚠ 2 ペインの右クリックは**選択を動かさない**(`rowLidOrSelected` が行の lid を運ぶ)── だから
   *   「A を選んだまま B の行から刷る」が成り立つ。一覧(`filer-table`)の右クリックは行を選んでしまい、
   *   戻す相手が無い(= `context-menu.smoke` の #500 では戻しを見られない)。
   * 🔑 観測点は本文の題名:刷る瞬間は押した行(あ)・面は本文へ(`hidden`)、刷った後は
   *   選んでいたノート(う)・面は 2 ペインへ。⚠ 刷る瞬間は `beforeprint` で控える
   *   (戻した後は見えない)。ノートの題名は上で `あ / い / う` と付けた。
   */
  const titleEl = page.locator('[data-pkc-field="detail-title"]');
  const dualPane = page.locator('[data-pkc-view-pane="dual"]');
  await expect(titleEl, '前提: 選んでいるノートが「う」ではない').toHaveText('う');
  await expect(dualPane, '前提: 2 ペインが見えていない').toBeVisible();
  await page.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__printSeen = [];
    g.__afterSeen = false;
    window.addEventListener('afterprint', () => (g.__afterSeen = true));
    window.addEventListener('beforeprint', () => {
      (g.__printSeen as string[]).push(
        `${document.querySelector('[data-pkc-field="detail-title"]')?.textContent ?? ''}|${
          (document.querySelector('[data-pkc-view-pane="dual"]') as HTMLElement | null)?.hidden
        }`,
      );
    });
  });
  await page.locator(ROWS('left')).first().click({ button: 'right' });
  await page.locator('[data-pkc-region="context-menu"] [data-pkc-action="export-entry-pdf"]').click();
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as Record<string, string[]>).__printSeen!.length), {
      message: '印刷が始まらない',
    })
    .toBe(1);
  expect(
    await page.evaluate(() => (globalThis as unknown as Record<string, string[]>).__printSeen![0]),
    '刷った瞬間が「押した行(あ)を本文で」になっていない',
  ).toBe('あ|true');
  /**
   * 🔴 **戻すのは印刷の画面が閉じてから**(#2131。`afterprint` 起点)。フル chromium の `window.print()` は
   *   `afterprint` を撃たずに返る ── スマホのブラウザ(開いた直後に返る)と同じ形なので、その間は戻さないことを見て、
   *   閉じた合図を合成してから戻りを見る。headless_shell は返る前に `afterprint` を撃つので、その場で戻る。
   */
  if (!(await page.evaluate(() => (globalThis as unknown as Record<string, boolean>).__afterSeen))) {
    await page.waitForTimeout(300);
    await expect(titleEl, '🔴 印刷の画面が閉じる前(afterprint の前)に、選んでいたノートへ戻した').toHaveText('あ');
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  }
  await expect(titleEl, '刷った後に、選んでいたノート(う)へ戻っていない').toHaveText('う');
  await expect(dualPane, '刷った後に、2 ペインの面へ戻っていない').toBeVisible();

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **`Delete` は確認を開き、答えたら消える**(2026-08-21、#299)。
 *
 * ⚠ **この面の `Delete` は、実ブラウザで一度も押されていなかった** ── この file に
 *   `Delete` / `F8` / `dialog` の一致は **0 件**で、`dual-delete` ボタンは
 *   「何も選ばずに押して理由が出るか」しか見ていなかった(= 早期 return に当たり、
 *   確認へ到達しない)。その空白のまま実機検証へ渡し、**存在しない P0 を 1 件追わせた**。
 *
 * 🔴 **unit ではこの枝に原理的に届かない。** happy-dom には `window.confirm` が
 *   **無い**ので、当時の「confirm が無い環境」枝に落ち、
 *   `whenAbsent = true` で**確認を素通りして削除まで走る** ── CLAUDE.md §2
 *   「環境が持たないから代わりに動く道を書いたら、そちらが本物と同じ意味論かを
 *   必ず確かめる」。だから**ここでしか見られない**。
 *
 * ⚠ 観測点を 3 つ置く:①**確認が本当に開く** ②文言に**件数**が出る
 *   (押した対象を user が数え直せる)③**却下したら 1 行も減らない**。
 *   ③ が無いと「開いてさえいれば緑」になり、**却下を無視して消す**変異が生き延びる。
 */
test('🔴 2 ペインの Delete は確認なしで移り、元に戻せる (#299 / #1087)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  // ⚠ 4 件(最後に Delete で消した後も ↓ で動ける 2 件が残るように ── 下の ④)
  for (const t of ['け', 'こ', 'さ', 'し']) {
    await createEntry(page, 'text');
    const title = page.locator('[data-pkc-field="editor-title"]');
    if (await title.count()) await title.fill(t);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  await openDual(page);

  const rows = page.locator(ROWS('left'));
  const before = await rows.count();
  expect(before, '前提が崩れている(行が無い)').toBeGreaterThan(1);
  /** 状態の行の「元に戻す」を、位置が 250ms 続けて動かなくなってから押す(上の ① の注記)。 */
  const undoWhenStill = async (): Promise<void> => {
    const undo = page.locator('[data-pkc-field="status-undo"]');
    await expect(undo, '「元に戻す」が出ていない').toBeVisible();
    let last = '';
    await expect
      .poll(
        async () => {
          const b = await undo.boundingBox();
          const now = b === null ? '' : `${Math.round(b.x)},${Math.round(b.y)}`;
          const still = now !== '' && now === last;
          last = now;
          return still;
        },
        { message: '「元に戻す」の位置が落ち着かない', intervals: [250] },
      )
      .toBe(true);
    await clickReal(page, undo);
  };
  await rows.first().click();

  /**
   * ── ① 確認なしで移る ── 画面の下に知らせと「元に戻す」が出て、押すと戻る。
   * 🔴 **確認は出さない**(#1087 流れ 29。Gemini 裁定 = #1163 への依頼 29 の Q3)。
   */
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-pkc-region="app-dialog"][open]'), '確認が出ている').toHaveCount(0);
  await expect(rows, '押したのに消えていない').toHaveCount(before - 1);
  await expect(page.locator('[data-pkc-region="status"]'), '移したことを言っていない').toContainText(
    'ゴミ箱へ移しました',
  );
  const cursorRow = page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-cursor]`);
  // 🔴 消した直後からカーソルが在る(#1087。入れ替わりに来た行)
  await expect(cursorRow, '消した直後にカーソルが無い(↓ が先頭付近から始まる)').toHaveCount(1);
  /**
   * ⚠ **「元に戻す」は 7 秒で消える**(`trash-undo.ts` の `TRASH_OFFER_MS`)── 直す前はここで ↓ の確認を挟んでから押しており、
   *   負荷で 7 秒を越えた回に、期限が切れる瞬間の「元に戻す」を押して何も起きなかった(全量・並列で実際に落ちた)。
   *   🔑 消したらすぐ戻す。「消したあとも ↓ が効く」は最後(④)に、同じ Delete の道で見る。
   * ⚠ それでも押しが届かない回が残った(押した後も「元に戻す」が出たまま)── ゴミ箱の知らせは字が後から伸びる
   *   (「ほかのノートからリンクされているかもしれません」)ので、状態の行の「元に戻す」が押す直前に動く。位置が落ち着いてから押す。
   */
  await undoWhenStill();
  await expect(rows, '元に戻しても行が戻らない').toHaveCount(before);

  // ── ② もう一度消す ── 戻したあとも、行を選べば同じ鍵で消える(戻した行は選ばれていない)
  await rows.first().click();
  await page.keyboard.press('Delete');
  await expect(rows, 'もう一度消えていない').toHaveCount(before - 1);

  /**
   * ── ③ 右クリックの「ゴミ箱へ移す」でも、消した後にカーソルが立ち、焦点が行にある(#1087 D1)。
   * 行が 2 件以上残る形に戻してから押す(↓ で動けるように)。
   */
  await undoWhenStill();
  await expect(rows, '前提が崩れている(戻していない)').toHaveCount(before);
  await rows.first().click({ button: 'right' });
  await page
    .locator('[data-pkc-region="context-menu"] [data-pkc-action="delete-entry"]')
    .click();
  await expect(rows, '右クリックの「ゴミ箱へ移す」で消えていない').toHaveCount(before - 1);
  await expect(cursorRow, '右クリックで消した後にカーソルが無い').toHaveCount(1);
  const rcBefore = await cursorRow.first().getAttribute('data-pkc-entry');
  await page.keyboard.press('ArrowDown');
  await expect
    .poll(
      () => cursorRow.first().getAttribute('data-pkc-entry'),
      '右クリックで消した後、焦点が行に無く ↓ が効かない',
    )
    .not.toBe(rcBefore);

  // ── ④ Delete で消したあともキーボードが生きている(マウスを挟まず ↓ でカーソルが動く)
  const left = await rows.count();
  await rows.first().click();
  await page.keyboard.press('Delete');
  await expect(rows, 'Delete で消えていない').toHaveCount(left - 1);
  await expect(cursorRow, '消した直後にカーソルが無い').toHaveCount(1);
  const cursorBefore = await cursorRow.first().getAttribute('data-pkc-entry');
  await page.keyboard.press('ArrowDown');
  await expect
    .poll(() => cursorRow.first().getAttribute('data-pkc-entry'), '消したあと ↓ でカーソルが動かない')
    .not.toBe(cursorBefore);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **フォルダの「行」へ落とす**(2026-08-21、cowork 実機レポート #15)。
 *
 * 報告:「**空いている所へ: 5/5 成功 / フォルダの行の上へ: 0/5**(帯も出ず、
 * 件数も動かず = 無言)」。⚠ 手元の実ブラウザ **16 試行では 16 回とも通った**ので
 * 症状そのものは再現していない ── だが調べる過程で**面の取りこぼし**が見つかった:
 * **行への実 D&D を見る smoke が 1 件も無かった**(この file に `dragAndDrop` は
 * 在るが、落とし先は**どちらもペインの地**である)。
 *
 * 🔑 報告の真偽と無関係に、ここは今すぐ塞ぐ価値がある
 * (CLAUDE.md「自前の headless で拾える不具合を cowork に拾わせたら、
 * それはこちらのテスト不足」)。
 *
 * ⚠ 観測点は**アプリ自身の信号を先に**(合成 D&D の掴み損ねを「移動が壊れた」と
 *   読み違えないため)── 帯の文言 → そのあと件数。
 */
test('🔴 フォルダの「行」へ落とすと、その中へ入る (#273 / cowork #15)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openDual(page);

  await expect(page.locator(ROWS('left'))).toHaveCount(2);
  const folderRow = `${ROWS('right')}[data-pkc-archetype="folder"]`;
  await expect(
    page.locator(folderRow),
    '前提が崩れている(フォルダの行が右に無い)',
  ).toHaveCount(1);
  // ⚠ 受け口が付いていること自体も見る(付いていなければ drop は原理的に飛ばない)
  await expect(
    page.locator(folderRow),
    'フォルダの行が落とし先として名乗っていない',
  ).toHaveAttribute('data-pkc-drop', 'folder');

  // 🔴 **ペインの地ではなく「行」へ落とす**
  await page.dragAndDrop(`${ROWS('left')}[data-pkc-archetype="text"]`, folderRow);

  await expect(
    page.locator('[data-pkc-region="status"]'),
    '行へ落としたのに無言(帯が出ていない)',
  ).toContainText('「はこ」へ移しました');
  await expect(page.locator(ROWS('left')), '左から消えていない').toHaveCount(1);

  /**
   * 🔴 **落とした後、掴んだ側で `↓` が効く**(#299 の調査で見つかった抜け)。
   * ⚠ 直す前は drop の経路だけ焦点の引き継ぎが無く、**無言で死んでいた**。
   */
  await page.keyboard.press('ArrowDown');
  await expect(
    page.locator(`${PANE('left')} [data-pkc-cursor]`),
    '落とした直後に ↓ が効かない(焦点が引き継がれていない)',
  ).toHaveCount(1);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **乗せただけの行と、印を付けた行が別の色**(#312 の最初の仕事①)。
 *
 * ⚠ 2026-08-19 の作り直しで hover の側だけ直り損ね、実ブラウザではどちらも
 *   同じ地色(`--surface-2`)だった ── unit(happy-dom)は描画しないので、
 *   「実マウスを乗せたとき何色に見えるか」はここでしか見えない。
 * ⚠ 色の値そのものは pin しない(テーマの色替えで smoke が割れないように)──
 *   見るのは ①乗せると色が付く(対照群: 乗せる前と変わる)②その色が印と違う
 *   ③印の行は乗せても印の色のまま、の 3 つである。
 */
test('🔴 乗せただけの行が、印を付けた行と同じ色に見えない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  for (const t of ['あ', 'い']) {
    await createEntry(page, 'text');
    const title = page.locator('[data-pkc-field="editor-title"]');
    if (await title.count()) await title.fill(t);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  await openDual(page);
  const rows = page.locator(ROWS('left'));
  await expect(rows).toHaveCount(2);

  // 1 行目に印(クリックで marked が 1 つ付く ── Space の spec と同じ前提)
  await rows.first().click();
  await expect(page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`)).toHaveCount(1);

  const bgOf = (row: ReturnType<typeof rows.nth>): Promise<string> =>
    row.evaluate((el) => getComputedStyle(el.querySelector('td')!).backgroundColor);

  // ⚠ 対照群 ── 乗せる前の 2 行目(素の行)の色。これが変わらないなら
  //   「hover の規則が 1 本も効いていない」なので、以降の比較は無意味である
  const plain = await bgOf(rows.nth(1));
  await rows.nth(1).hover();
  const hovered = await bgOf(rows.nth(1));
  const marked = await bgOf(rows.first());

  expect(hovered, '乗せても色が付かない(hover の規則が効いていない)').not.toBe(plain);
  expect(hovered, '乗せただけの行が、印を付けた行と同じ色に見える(2026-08-19 の直り損ね)')
    .not.toBe(marked);

  // ③ 印の行は、乗せても印の色のまま(hover が印の地を塗り直さない)
  await rows.first().hover();
  expect(await bgOf(rows.first()), '乗せている間だけ印が薄く見える').toBe(marked);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **道具の帯が実際に働く**(#273 残件)── 絞る / 戻る / 留める / 下見。
 *
 * ⚠ **unit では届かない層だけ**を見る:
 * 1. **帯が 1 行に収まっている**(折り返すと表の頭が上下に動く ── CSS は
 *    happy-dom では読めない)
 * 2. **下見が本当に storage を読んで、画面に出る**(worker 往復は実ブラウザだけ)
 * 3. **留めが読み込み直しても残る**(localStorage の往復)
 */
test('🔴 ペインごとに絞れて、絞った欄から行へ降りられる (#273)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  for (const t of ['あいうえ', 'かきくけ']) {
    await createEntry(page, 'text');
    const title = page.locator('[data-pkc-field="editor-title"]');
    if (await title.count()) await title.fill(t);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  await openDual(page);
  await expect(page.locator(ROWS('left'))).toHaveCount(2);

  const box = page.locator(`${PANE('left')} [data-pkc-field="dual-filter"]`);
  await expect(box, '絞りの欄が出ていない').toBeVisible();
  /**
   * ⚠ **帯が 1 行に収まっている** ── 折り返すと、場所によって表の頭の高さが
   *   変わる(不可侵指示「同じものが常に同じ場所にある」)。
   */
  const head = await page.locator(`${PANE('left')} [data-pkc-region="dual-head"]`).boundingBox();
  expect(head!.height, '道具の帯が折り返している').toBeLessThan(48);

  await box.fill('あいう');
  await expect(page.locator(ROWS('left')), '絞りが効いていない').toHaveCount(1);
  await expect(page.locator(ROWS('right')), '反対のペインまで絞られた').toHaveCount(2);

  /**
   * 🔴 **欄から行へ降りられる** ── これが無いと「打って絞る → マウスで押す」に
   *   なり、キーボードだけで完結しない。
   */
  await box.press('ArrowDown');
  await expect(
    page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-cursor]`),
    '欄から行へ降りられない',
  ).toHaveCount(1);

  // Escape で絞りが解ける(欄の字も消える)
  await box.click();
  await box.press('Escape');
  await expect(box).toHaveValue('');
  await expect(page.locator(ROWS('left'))).toHaveCount(2);

  /**
   * 🔴 **絞りを入れたまま「新しいフォルダ」を作ると、作ったフォルダがそのペインに出る**
   * (絞りが「新しいフォルダ」を隠していないこと)。
   */
  await box.fill('あいう');
  await expect(page.locator(ROWS('left'))).toHaveCount(1);
  await openBarMenu(page, 'dual-more');
  await clickReal(page, '[data-pkc-field="dual-mkdir"]');
  await expect(
    page.locator(ROWS('left')),
    '絞りを入れたまま作ったフォルダが、そのペインに出ない',
  ).toContainText(['新しいフォルダ']);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 下見に本文が出て、留めた場所は読み込み直しても残る (#273)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  /**
   * ⚠ **2 列の編集で本文を入れる** ── 既定は 1 面のライブエディタで、
   *   `editor-body` の欄は出ない(ここで見たいのは下見であって編集の仕方ではない)。
   */
  await useSplitEditor(page);
  await gotoApp(page);
  await makeFolder(page, 'とめる場所');
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill('したみの ほんぶん');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openDual(page);

  /**
   * ① 🔴 **下見** ── 押して、行を指して、**本文が出る**まで見る。
   * ⚠ 「器が出た」で止めない ── 本文は worker を往復して届くので、
   *   そこまで見ないと「読みに行っていない」と見分けが付かない。
   */
  const preview = page.locator(`${PANE('left')} [data-pkc-region="dual-preview"]`);
  await expect(preview, '押す前から出ている').toBeHidden();
  /**
   * 🔴 **押している見た目**(#1054 段②-2、F5)── `aria-pressed` は前から付いて
   *   いたが、見た目の規則が無く、点いているのに他のタイルと同じ地のままだった。
   */
  const previewTile = page.locator('[data-pkc-action="dual-preview-toggle"]');
  const bgOf = (sel: string): Promise<string> =>
    page.locator(sel).evaluate((el) => getComputedStyle(el).backgroundColor);
  const bgBefore = await bgOf('[data-pkc-action="dual-preview-toggle"]');
  await clickReal(page, '[data-pkc-action="dual-preview-toggle"]');
  await expect(preview).toBeVisible();
  await expect(previewTile, '押しても押している状態にならない').toHaveAttribute(
    'aria-pressed',
    'true',
  );
  /**
   * 🔴 **マウスを外してから測る**(#1054 段②-3。変異試験が SURVIVED で教えた)。
   * ⚠ 押した直後はマウスがタイルの上に残る ── `button:hover` の地だけで
   *   「押す前と違う」が成り立ち、押している見た目の規則を**丸ごと消しても緑**だった
   *   (観測点が「放っておいても変わる」、CLAUDE.md §4)。
   * 🔑 対照群も置く:**押していない隣のタイル**(コピー)と違う地であること。
   */
  await page.mouse.move(0, 0);
  const sibling = '[data-pkc-region="dual-commands"] [data-pkc-action="dual-copy"]';
  // ⚠ hover の地が薄れる途中(`--dur-fast`。#1982 段 1)は、印の規則が無くても「押す前と違う」に読める ──
  //   `expect.poll(...).not.toBe` はその途中の 1 読みで通るので、遷移が走り切るのを待ってから 1 度だけ読む
  await transitionsSettled(previewTile, page.locator(sibling));
  expect(
    await bgOf('[data-pkc-action="dual-preview-toggle"]'),
    '押しても地の色が変わらない(押している見た目が付いていない)',
  ).not.toBe(bgBefore);
  expect(
    await bgOf('[data-pkc-action="dual-preview-toggle"]'),
    '押しているタイルが、押していない隣のタイルと同じ地のまま',
  ).not.toBe(await bgOf(sibling));
  // ノートの行(フォルダではないほう)を指す
  await page.locator(`${ROWS('left')}`).filter({ hasNotText: 'とめる場所' }).first().click();
  await expect(preview, '本文が届いていない').toContainText('したみの ほんぶん');

  /**
   * ② 🔴 **留める** ── フォルダへ入って留め、読み込み直しても帯に残る。
   * ⚠ ルートでは留められない(1 押しで戻れる所を帯に並べない)。
   */
  const pin = page.locator(`${PANE('left')} [data-pkc-action="dual-bookmark"]`);
  await expect(pin, 'ルートで留められてしまう').toBeDisabled();
  await page.locator(ROWS('left')).filter({ hasText: 'とめる場所' }).first().dblclick();
  await expect(pin, 'フォルダへ入っても留められない').toBeEnabled();
  await pin.click();
  const bar = page.locator(`${PANE('left')} [data-pkc-region="dual-bookmarks"]`);
  await expect(bar).toContainText('とめる場所');

  // ③ 🔴 戻るが効く(入った先から 1 つ前へ)
  await clickReal(page, `${PANE('left')} [data-pkc-action="dual-back"]`);
  await expect(bar, '留めが消えた').toContainText('とめる場所');

  // ④ 読み込み直しても、留めと下見の出し入れが残っている
  await page.reload();
  await openDual(page);
  await expect(
    page.locator(`${PANE('left')} [data-pkc-region="dual-bookmarks"]`),
    '留めが端末に残っていない',
  ).toContainText('とめる場所');
  await expect(
    page.locator(`${PANE('left')} [data-pkc-region="dual-preview"]`),
    '下見の出し入れが憶えられていない',
  ).toBeVisible();

  /**
   * ⑤ 🔴 **ノートもブックマークに入れられる**(#1377)── 右クリックで入れる → 同じバーに並ぶ →
   *   **別のフォルダを見ていても**、押すとそのノートのある場所へ戻って行が選ばれる →
   *   同じ右クリックの「外す」で外れる(置けるなら外せる)。
   * ⚠ 読み込み直した直後は左がルート(ノートの行が見えている)。
   */
  const noteRow = page.locator(ROWS('left')).filter({ hasNotText: 'とめる場所' }).first();
  await noteRow.click({ button: 'right' });
  await expect(
    page.locator('[data-pkc-region="context-menu"] [data-pkc-action="bookmark-note-remove"]'),
    '入っていないのに「外す」が出ている',
  ).toHaveCount(0);
  await page.locator('[data-pkc-region="context-menu"] [data-pkc-action="bookmark-note-add"]').click();
  const noteMark = page.locator(
    `${PANE('left')} [data-pkc-region="dual-bookmark"][data-pkc-bookmark-kind="note"]`,
  );
  await expect(noteMark, 'ノートがバーに並ばない').toHaveCount(1);
  // 別のフォルダの中へ入ると、ノートの行は表に無い(押して戻れるかを見る前提)
  await page.locator(ROWS('left')).filter({ hasText: 'とめる場所' }).first().dblclick();
  await expect(noteRow, '前提が崩れている: フォルダの中でもノートの行が見えている').toHaveCount(0);
  await noteMark.locator('[data-pkc-action="dual-bookmark-open"]').click();
  await expect(
    page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`),
    '押してもノートの行が選ばれない',
  ).toHaveCount(1);
  await expect(
    page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`),
    '選ばれたのがノートではない',
  ).not.toContainText('とめる場所');
  // 置けるなら外せる ── 同じ右クリックに「外す」が出て、押すとバーから消える
  await page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`).click({ button: 'right' });
  await expect(
    page.locator('[data-pkc-region="context-menu"] [data-pkc-action="bookmark-note-add"]'),
    '入っているのに「入れる」が出ている',
  ).toHaveCount(0);
  await page.locator('[data-pkc-region="context-menu"] [data-pkc-action="bookmark-note-remove"]').click();
  await expect(noteMark, '外してもバーに残っている').toHaveCount(0);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **多数(30 件)を 2 ペインで一度に移して、元に戻す**(#1884 `Dispatcher.batch`)。
 *
 * 動線: 左で全部選ぶ → 移す → 右(フォルダの中)に全件が並び選びが付く → 元に戻す → 全件戻る。
 * ⚠ 観測点は 2 つ ── ①結果(全件・選び・戻し)②その間メインスレッドが長く止まらない
 *   (件数ぶん通知して描き直すと止まる)。心拍の道具は attach.smoke.spec.ts と同じ形。
 */
async function startHeartbeat(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __g: { gap: number }[]; __hb: number };
    w.__g = [];
    let last = performance.now();
    w.__hb = window.setInterval(() => {
      const now = performance.now();
      w.__g.push({ gap: now - last });
      last = now;
    }, 4);
  });
}
async function stopHeartbeat(page: Page): Promise<{ max: number; ticks: number; top: number[] }> {
  return page.evaluate(() => {
    const w = window as unknown as { __g: { gap: number }[]; __hb: number };
    clearInterval(w.__hb);
    const g = [...w.__g].sort((a, b) => b.gap - a.gap);
    return { max: Math.round(g[0]?.gap ?? 0), ticks: g.length, top: g.slice(0, 5).map((n) => Math.round(n.gap)) };
  });
}

test('🔴 30 件を一度に移して全件が先に並び、元に戻すで全件戻る(メインスレッドを長く止めない) (#1884)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  const N = 30;
  await page.setInputFiles(
    '[data-pkc-field="import-input"]',
    Array.from({ length: N }, (_, i) => ({
      name: `n${String(i).padStart(2, '0')}.md`,
      mimeType: 'text/markdown',
      buffer: Buffer.from(`# n${i}\n\n本文 ${i}\n`),
    })),
  );
  await expect(page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]')).toHaveCount(N, {
    timeout: 30_000,
  });
  await makeFolder(page, 'はこ');
  await openDual(page);
  await expect(page.locator(ROWS('left')), '前提: 30 件 + フォルダ').toHaveCount(N + 1);

  // 右だけフォルダの中へ入る
  await page.locator(`${ROWS('right')}[data-pkc-archetype="folder"]`).dblclick();
  await expect(page.locator(ROWS('right')), '右がフォルダに入れていない').toHaveCount(0);

  // 左で全部選び、フォルダ自身だけ印を外す(Ctrl+クリック)→ 30 件
  await clickReal(page, `${PANE('left')} [data-pkc-field="dual-select-all"]`);
  await page.locator(`${ROWS('left')}[data-pkc-archetype="folder"]`).click({ modifiers: ['Control'] });
  await expect(
    page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`),
    '前提: 30 件が選ばれている',
  ).toHaveCount(N);

  // 🔑 門は CPU 時間で見る(`traceMainCpu` の注記)── 3 つの窓を印で切って、同じ trace で採る
  const stopCpuTrace = await traceMainCpu(page);

  // 対照群(何もしていない 600ms)── ⚠ 窓の長さを決める待ちであって、状態を待つ待ちではない
  await markCpu(page, 'base', 'begin');
  await startHeartbeat(page);
  await page.waitForTimeout(600);
  const base = await stopHeartbeat(page);
  await markCpu(page, 'base', 'end');

  // ① 移す
  await markCpu(page, 'move', 'begin');
  await startHeartbeat(page);
  await clickReal(page, '[data-pkc-field="dual-move"]');
  await expect(page.locator(ROWS('right')), '右に全件が並んでいない').toHaveCount(N);
  await expect(
    page.locator(`${PANE('right')} [data-pkc-entry][data-pkc-marked]`),
    '移した先で全件に選びが付いていない',
  ).toHaveCount(N);
  await expect(page.locator(ROWS('left')), '左に残っている').toHaveCount(1);
  const moved = await stopHeartbeat(page);
  await markCpu(page, 'move', 'end');

  // ② 元に戻す
  await markCpu(page, 'undo', 'begin');
  await startHeartbeat(page);
  await clickReal(page, '[data-pkc-field="status-undo"]');
  await expect(page.locator(ROWS('left')), '元に戻しても全件が戻らない').toHaveCount(N + 1);
  await expect(page.locator(ROWS('right')), '元に戻しても先に残っている').toHaveCount(0);
  const undone = await stopHeartbeat(page);
  await markCpu(page, 'undo', 'end');

  const cpuTrace = await stopCpuTrace();
  const baseCpu = cpuTrace.window('base');
  expectMainGapUnderBudget('30 件を移す', {
    maxGap: moved.max, base: base.max, ticks: moved.ticks, baseTicks: base.ticks, top: moved.top, baseTop: base.top,
    cpu: cpuTrace.window('move'), baseCpu,
  });
  expectMainGapUnderBudget('30 件を元に戻す', {
    maxGap: undone.max, base: base.max, ticks: undone.ticks, baseTicks: base.ticks, top: undone.top, baseTop: base.top,
    cpu: cpuTrace.window('undo'), baseCpu,
  });

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **保存側に断られた移動の「移しました」は、画面の札に残らない**(#2317、外部レビュー Q-024 の直し残し)。
 *
 * そと＞なか＞おく を作り、なか をゴミ箱へ入れる(おく はルートに出る)。画面の上では無関係に見える そと を おく へ移すと、
 * ゴミ箱の なか を通る輪になるので保存側が断り、画面は元へ戻る(#2264 の断り文)。
 * ⚠ 直す前は、断られた直後は「1 件を「おく」へ移しました — エラー: …」とつながって出て、赤い字が 10 秒で降りた後も
 *   「1 件を「おく」へ移しました」だけの札が 30 秒まで残った(開発版の形で実測: 11.5〜25 秒)。#2260 の直しは状態の知らせと
 *   「元に戻す」だけを降ろし、札が自分で持つ字に伝える所が無かった。その unit test も札を見ていなかった。
 * 🔑 観測点は札の字そのもの(断られた直後と、赤い字が降りた後の両方)。対照: 書けた移動では「移しました」と「元に戻す」が出る。
 */
test('🔴 保存側に断られた移動の「移しました」は、赤い字が降りた後も札に残らない (#2317) / 一部だけ断られても書けた分の「元に戻す」は残る (#2325)', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'そと');
  await makeFolder(page, 'なか');
  await makeFolder(page, 'おく');
  await makeFolder(page, 'ほか');
  await openDual(page);
  const status = page.locator('[data-pkc-region="status"]');
  const row = (side: string, title: string) => page.locator(ROWS(side)).filter({ hasText: title });
  const toRoot = async (side: string): Promise<void> => {
    await clickReal(page, page.locator(`${PANE(side)} [data-pkc-region="dual-crumbs"] :is(button, a)`).first());
  };
  await expect(page.locator(ROWS('left'))).toHaveCount(4);
  // そと＞なか＞おく ── ⚠ 対照: 書けた移動では「移しました」と「元に戻す」が出る
  await row('right', 'そと').dblclick();
  await page.dragAndDrop(`${ROWS('left')}:has-text("なか")`, PANE('right'));
  await expect(status).toContainText('「そと」へ移しました');
  await expect(page.locator('[data-pkc-field="status-undo"]'), '書けた移動の「元に戻す」が出ていない').toBeVisible();
  await row('right', 'なか').dblclick();
  await page.dragAndDrop(`${ROWS('left')}:has-text("おく")`, PANE('right'));
  await expect(status).toContainText('「なか」へ移しました');
  // なか をゴミ箱へ(おく はルートに出る)
  await row('left', 'そと').dblclick();
  await row('left', 'なか').click();
  await page.keyboard.press('Delete');
  await expect(status).toContainText('ゴミ箱へ移しました');
  await toRoot('left');
  await toRoot('right');
  await expect(row('right', 'おく'), '前提: おく がルートに出ていない').toHaveCount(1);
  await row('right', 'おく').dblclick();
  // そと を おく へ ── 保存側が断る
  await page.dragAndDrop(`${ROWS('left')}:has-text("そと")`, PANE('right'));
  await expect(status, '前提: 保存側が断っていない').toContainText('フォルダへの所属を変えられませんでした', { timeout: 10_000 });
  await expect(status, '断られた直後に「移しました」が札に残っている').not.toContainText('「おく」へ移しました');
  await expect(row('left', 'そと'), '画面が元へ戻っていない').toHaveCount(1);
  // 赤い字は 10 秒で降りる ── 降りた後も「移しました」だけの札にならない
  await expect(status, '前提: 赤い字が降りない').not.toContainText('フォルダへの所属を変えられませんでした', { timeout: 20_000 });
  await expect(status, '赤い字が降りた後、「移しました」だけの札が残っている').not.toContainText('「おく」へ移しました');
  await expect(page.locator('[data-pkc-field="status-undo"]'), '断られた移動の「元に戻す」が出ている').toBeHidden();
  /**
   * 🔴 #2325(外部レビュー Q-047): そと と ほか をまとめて おく へ ── そと だけ断られる。
   * ⚠ 直す前は 1 件でも断られると知らせと「元に戻す」をまとめて降ろし、移った ほか を戻す手が消えた。
   */
  await row('left', 'そと').click();
  await row('left', 'ほか').click({ modifiers: ['Control'] });
  await expect(page.locator(`${PANE('left')} [data-pkc-entry][data-pkc-marked]`), '前提: 2 件が選ばれていない').toHaveCount(2);
  await clickReal(page, '[data-pkc-field="dual-move"]');
  await expect(status, '書けた分だけの字になっていない').toContainText('1 件を「おく」へ移しました(1 件は移せず、元の場所に戻しました)', {
    timeout: 10_000,
  });
  await expect(row('left', 'そと'), '断られた物が元へ戻っていない').toHaveCount(1);
  await expect(row('right', 'ほか'), '書けた物が移った先に居ない').toHaveCount(1);
  const undo = page.locator('[data-pkc-field="status-undo"]');
  await expect(undo, '書けた分の「元に戻す」まで消えた').toBeVisible();
  await clickReal(page, undo);
  await expect(row('left', 'ほか'), '「元に戻す」で書けた物が戻っていない').toHaveCount(1);
  await expect(page.locator(ROWS('right')), '「元に戻す」の後も おく に残っている').toHaveCount(0);
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

