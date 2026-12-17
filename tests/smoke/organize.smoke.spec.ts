import { test, expect, type Locator, type Page } from '@playwright/test';
import { openExportMenu, clickInspectorMoreItem, gotoApp, clickReal, createEntry, collectPageErrors, useSplitEditor, answerAppDialog, transitionsSettled, expectStdBar, boxSettled } from './helpers';

/**
 * 何も無い所を押して欄を離れる(blur / change を確定する)。
 * ⚠ 左上の隅(5, 5)は押さない ── 2026-11-22(#1982 ③-a-1)から左端の縦のバーの「いま開いているタブ」が居て、
 *   押すと左のペインを畳む。情報ペインの右下の隅(何も置いていない)を押す。
 */
async function clickBlank(page: import('@playwright/test').Page): Promise<void> {
  const b = await page.locator('[data-pkc-region="inspector"]').boundingBox();
  if (b === null) throw new Error('情報ペインが見えない(何も無い所を押せない)');
  await page.mouse.click(b.x + b.width - 6, b.y + b.height - 6);
}

/**
 * 整理の面(#240 段①〜⑤。user 指示 2026-08-17
 * 「フォルダ表示メインに / ダブルクリックで開く / 複数選択・範囲選択・D&D /
 * まとめて消せない」)。
 *
 * 🔴 **unit では原理的に届かない層だけ**をここで見る:
 * 1. **実マウスの 2 クリック** ── happy-dom の合成 `dblclick` は「本当に 2 回押した」
 *    ことを保証しない(1 クリック目の副作用と順序が実機と違いうる)
 * 2. **実 HTML5 ドラッグ&ドロップ** ── happy-dom に `DataTransfer` が無いので、
 *    unit は掴む・落とすを 1 度も通れない
 * 3. **最初に出る面**(既定がフォルダになったこと)を、実際の起動で見る
 */

/** 実マウスで 2 回押す(⚠ `dispatchEvent` ではなく本物の click 列)。 */
async function doubleClickReal(page: Page, selector: string): Promise<void> {
  /**
   * ⚠ **`locator.dblclick()` を使う**(`page.mouse.dblclick` ではなく)。
   * 座標を先に採る書き方は、**採ってから押すまでの間に表が組み直されると**
   * 2 回のクリックが別のノードに落ちて `dblclick` が出ない
   * (再描画で node が差し替わるのは正常 ── `helpers.ts` の `withRerenderRetry` と同じ話)。
   * locator 側は「安定するまで待ってから押す」ので、その窓が消える。
   */
  await page.locator(selector).first().dblclick();
}

async function makeFolder(page: Page, title: string): Promise<void> {
  await createEntry(page, 'folder');
  const t = page.locator('[data-pkc-field="editor-title"]');
  if (await t.count()) await t.fill(title);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
}

test('🔴 最初はフォルダの面で開き、2 クリックで中へ入る', async ({ page, context }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  // ① 既定はフォルダ(user 指示 2026-08-17)── タブと中身が一致していること
  await expect(page.locator('[data-pkc-browse="filer"][data-pkc-active]')).toHaveCount(1);
  await expect(page.locator('[data-pkc-region="filer-table"]')).toBeVisible();

  /**
   * 🔴 **選んでいるタブに、色以外の手がかりがある**(#720 ②。user 裁定 2026-09-06)。
   *
   * ⚠ 直す前の手がかりは「地の色」と「下線の色(`--accent`)」だけで、
   *   **色が見分けにくい人には何も残らなかった**。下線を**本文の字の色**にする。
   * 🔑 観測点は**実際に組まれた影**(`box-shadow`)── 字面ではなくブラウザが解決した値を
   *   見るので、トークンの張り替えで消えた日も落ちる。
   * ⚠ **対照群**:選んでいないタブには影が無い(在ったら「選んでいる印」ではない)。
   */
  const shadows = await page.evaluate(() => {
    const on = document.querySelector('[data-pkc-browse="filer"][data-pkc-active]');
    const off = document.querySelector('[data-pkc-browse="launcher"]:not([data-pkc-active])');
    if (on === null || off === null) throw new Error('前提が崩れている: タブが揃っていない');
    return {
      on: getComputedStyle(on).boxShadow,
      off: getComputedStyle(off).boxShadow,
      fg: getComputedStyle(document.documentElement).getPropertyValue('--fg').trim(),
      bodyFg: getComputedStyle(document.body).color,
    };
  });
  expect(shadows.on, `選んでいるタブに下線が無い(${shadows.on})`).toContain('inset');
  // ⚠ 2026-11-22(#1982 ③-a-1)から PC ではタブは左端の縦のバー ── 印は**左端の 2px の線**(形)。横に並ぶとき(スマホ)は下線
  expect(shadows.on, `線が 2px でない(${shadows.on})`).toMatch(/ 2px 0px 0px 0px inset| 0px -2px 0px 0px inset/);
  // 🔑 影の色 = 本文の字の色(トークンを張り替えても、色が一致していることで見る)
  expect(
    shadows.on.startsWith(shadows.bodyFg),
    `下線が字の色でない(影 ${shadows.on} / 字 ${shadows.bodyFg})`,
  ).toBe(true);
  // ⚠ 対照群 ── 選んでいないタブには影が無い
  expect(shadows.off, `選んでいないタブにも下線が出ている(${shadows.off})`).toBe('none');

  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(2);

  // ② 🔴 1 クリックでは**入らない**(選ぶだけ)── 逆向きだけ見ると、
  //    「1 クリックでも入る」実装が素通りする(doc §5 の注意)
  const folderRow = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]';
  const noteRow = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="text"]';
  await clickReal(page, folderRow);
  await expect(rows, '1 クリックで入ってしまった').toHaveCount(2);

  /**
   * 🔴 **フォルダを選ぶと「バックアップ」が 2 つ出る ── 別の塊に分かれている**
   *   (#1029 段 C)。
   *
   * ⚠ 「バックアップ(このノート)」は `when` を持たないので**フォルダでも出る** ──
   *   つまりこの画面には**似た字のボタンが 2 つ並ぶ**。塊を分けてあるので、
   *   その間だけ間が空いて「隣どうしだが別の物」が字を読まずに分かる。
   * 🔑 **新しい起動は足さない**(smoke-budget)── いまフォルダを選んだこの道中に
   *   assert を置く。⚠ unit(`tests/adapter/inspector-action-groups.test.ts`)は
   *   happy-dom で同じ主張を見るが、**実際に両方が見えて押せる**ことは見ていない。
   */
  // 🔴 情報ペインの常用は 1 段のバー(#2177 段 2)── 編集 / リンクをコピー / 別のウィンドウで開く / ⋯。5 つの幅で 1 段・44px 以下
  await expectStdBar(page, '[data-pkc-region="inspector"] [data-pkc-field="inspector-action-group"]', '情報ペインのバー', { minIconOnly: 3 });
  // 🔴 2026-11-03(#1029 / #501): 書き出し系は「書き出す ▾」1 つに畳んだ ── 実マウスで開き、一覧の項目で見る
  // 🔴 2026-11-19(#1982 段 1): 「書き出す ▾」は「その他 ▾」の中 ── `openExportMenu` が「その他 ▾」→「書き出す ▾」の順に実マウスで開く
  await openExportMenu(page);
  const menuItem = (action: string) => page.locator(`[data-pkc-region="context-menu"] [data-pkc-action="${action}"]`);
  const entryBackup = menuItem('export-entry');
  const folderBackup = menuItem('export-folder');
  await expect(entryBackup, 'ノートのバックアップが一覧に無い').toBeVisible();
  await expect(folderBackup, 'フォルダのバックアップが一覧に無い(畳まれている)').toBeVisible();
  const groupOf = async (l: typeof entryBackup): Promise<string | null> =>
    l.evaluate((el) => el.closest('[data-pkc-field="context-menu-group"]')?.getAttribute('data-pkc-group') ?? null);
  const [gEntry, gFolder] = [await groupOf(entryBackup), await groupOf(folderBackup)];
  // ⚠ 空振り防止 ── どちらも塊の外(null)なら「違う」は成り立ってしまう
  expect(gEntry, 'ノートのバックアップが塊の外に在る').not.toBeNull();
  expect(gFolder, 'フォルダのバックアップが塊の外に在る').not.toBeNull();
  expect(gFolder, `2 つのバックアップが同じ塊に在る(${String(gEntry)})`).not.toBe(gEntry);

  /**
   * 🔴 **フォルダを選ぶと、書き出し 5 つは押せず、理由が説明に出る。フォルダのバックアップだけ押せる**
   *   (束 K2 / #1163 依頼 53-1)。新しい起動は足さず、いまフォルダを選んだこの道中で見る。
   */
  const exportActions = [
    'export-entry-html',
    'export-entry-docx',
    'export-entry-pptx',
    'export-entry-pdf',
    'export-entry-markdown',
  ];
  for (const action of exportActions) {
    const item = menuItem(action);
    await expect(item, `前提:${action} がフォルダの一覧に出ている`).toHaveCount(1);
    await expect(item, `🔴 フォルダなのに ${action} が押せる`).toBeDisabled();
    await expect(item, `🔴 ${action} の理由が説明に出ていない`).toHaveAttribute(
      'data-pkc-hint',
      /フォルダの中のノートは入りません/,
    );
  }
  await expect(folderBackup, '🔴 「このフォルダをバックアップ」が押せない').toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="context-menu"]'), 'Esc で一覧が閉じない').toHaveCount(0);

  /**
   * ③ 2 クリックで入る。
   * ⚠ **間に別の行を押して「連続」を切る** ── 押さないと、②の 1 クリックと
   *   ③の 1 打目が**続けて押した 2 回**に数えられる(閾値 500ms)。実 user も
   *   同じで、それは仕様どおりだが、ここで見たいのは「2 打で入る」ことである。
   */
  await clickReal(page, noteRow);
  // ノートを選ぶと、書き出し 5 つは押せる(束 K2。フォルダでだけ塞がっている対照群)
  await openExportMenu(page);
  for (const action of exportActions) {
    await expect(menuItem(action), `🔴 ノートなのに ${action} が押せない`).toBeEnabled();
  }
  await page.keyboard.press('Escape');
  await doubleClickReal(page, folderRow);
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).toContainText('はこ');
  await expect(rows, 'フォルダに入れていない').toHaveCount(0);

  /**
   * 🔴 **フォルダの中で絞り込むと、探している範囲を言い、全体から探す道がある**(台帳 #1852 束 C2 / 依頼 336・115-3)。
   * 「ノート」は題名に在る語で、フォルダ「はこ」は空 ── 中では 0 件、全体では 1 件(ルートのノート)。
   * 観測点は①「すべてのフォルダから探す」が出る(「「はこ」の中を探しています」の行は 1 件以上当たったときの
   * 絞りの行なので、1 件入っている下の 最近開いたノートの道中で見る)
   * ③0 件の字が「このフォルダの中には見つかりません」(従来の「絞り込みに一致するものがありません」ではない)
   * ④ボタンを押すと語はそのままルートから探し直す(場所がルートへ戻り、行が 1 件出る)。
   * ⚠ 新しく起動せず、いまフォルダの中に居るこの道中に足す。
   */
  const filterBox = page.locator('[data-pkc-field="entry-filter"]');
  await filterBox.fill('ノート');
  await expect(
    page.locator('[data-pkc-field="filer-search-all"]'),
    '「すべてのフォルダから探す」が出ていない',
  ).toBeVisible();
  await expect(
    page.locator('[data-pkc-field="filer-empty"]'),
    '0 件の字が、フォルダの中だと言っていない',
  ).toHaveText('このフォルダの中には見つかりません');
  await expect(rows, 'フォルダの中は空なのに行が出ている').toHaveCount(0);
  await filterBox.fill('');
  await expect(page.locator('[data-pkc-field="filer-search-all"]'), '絞りを消したのにボタンが残る').toHaveCount(0);

  // 🔴 開いていたフォルダを読み込み直しても覚えていること(依頼 277)は、起動を増やさないよう
  //    既に読み込み直している smart-folder.smoke(スマートフォルダの中)と layout.smoke(ふつうのフォルダの中)で見る。

  // ④ パンくずのルートで戻る(⚠ 開いているノートは閉じない)
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] button');
  await expect(rows).toHaveCount(2);

  // 🔴 全体から探す ── もう一度フォルダへ入り直して(間に別の行を押して「連続」を切る)、押す
  await clickReal(page, noteRow);
  await doubleClickReal(page, folderRow);
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).toContainText('はこ');
  await filterBox.fill('ノート');
  await clickReal(page, '[data-pkc-field="filer-search-all"]');
  await expect(
    page.locator('[data-pkc-region="filer-breadcrumb"]'),
    '「すべてのフォルダから探す」を押したのに、場所がフォルダの中のまま',
  ).not.toContainText('はこ');
  await expect(rows, '全体から探したのに、ルートのノートが出ない').toHaveCount(1);
  await expect(filterBox, '全体から探すとき、語が消えた').toHaveValue('ノート');
  await filterBox.fill('');
  await expect(rows).toHaveCount(2);

  /**
   * ⑤ 🔴 **ノートの行を 2 回押すと、フォルダとは違って小窓(別ウィンドウ)で開く**
   * (#1042 C14。同じ「2 回押す」でも、押した行の種類で行き先が分かれることを
   * 実マウスで見る ── unit の `row-organize.test.ts` は選ぶ・入るまでしか見ない)。
   * ⚠ **間に別の行を押して「連続」を切る**(③と同じ理由)。
   */
  await clickReal(page, folderRow);
  const popup = context.waitForEvent('page');
  await doubleClickReal(page, noteRow);
  const win = await popup;
  await expect(win.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  // ⚠ 小窓に食われて中へ入っていない(まだフォルダの面のまま、行は 2 件)
  await expect(rows, 'ノートの 2 回押しでフォルダの中へ入ってしまった').toHaveCount(2);
  await win.close();

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 まとめて選んで、まとめてゴミ箱へ入る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  // ⚠ 2 列の編集にして本文を入れる(2 件目は閉じの `---` が無い前書き = 読めないノート。#1087)
  await useSplitEditor(page);
  await gotoApp(page);
  const BROKEN = '---\ntags: [買い物, 家事]\n本文';
  const bodies = ['普通の本文\n', BROKEN, '別の本文\n'];
  for (let i = 0; i < 3; i += 1) {
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-title"]').fill(`ノート${i + 1}`);
    await page.locator('[data-pkc-field="editor-body"]').fill(bodies[i]!);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(3);

  // ① 実キーの修飾つきクリックで印が増える
  await rows.nth(0).click();
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-marked]')).toHaveCount(
    2,
  );
  // ② 2 件以上で帯が出る
  const bulk = page.locator('[data-pkc-field="filer-bulk"]');
  await expect(bulk).toBeVisible();
  await expect(bulk).toContainText('2 件');
  /**
   * 🔴 **2 件以上のバーに「移す…」が出て、押すと右クリックの「移す…」と同じ小さな画面が開く**
   * (#1087 流れ 29 Q4。Gemini 裁定 = #1163 への依頼 29)。題名に件数が出る = 印の全部が相手。
   */
  const bulkMove = bulk.locator('[data-pkc-field="bulk-move"]');
  await expect(bulkMove, '2 件で「移す…」が出ない').toBeVisible();
  await expect(bulkMove).toHaveText('フォルダへ移す…'); // #2177 段 2: 右クリック・パンくずと同じ名前
  await clickReal(page, '[data-pkc-field="bulk-move"]');
  const moveDialog = page.locator('[data-pkc-region="app-dialog"][open]');
  await expect(moveDialog, '小さな画面が開かない').toBeVisible();
  await expect(moveDialog.locator('[data-pkc-field="dialog-title"]')).toHaveText('2 件を移す');
  await page.keyboard.press('Escape');
  await expect(moveDialog, '閉じない').toHaveCount(0);

  /**
   * 🔴 **前書きが読めないノートには、まとめてタグを付けない**(#1087)。3 件を選んで「タグを付ける」→
   * 閉じの `---` が無いノートは**本文が 1 字も変わらず**(買い物・家事が残る)、
   * 知らせに「前書きが読めない」と出る。⚠ 新しく起動せず、この道中に足す。
   */
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] });
  await expect(bulk).toContainText('3 件');
  // ⚠ #1982 ③-c からタグの欄は「タグ ▾」で行を入れ替えて出す
  // 🔴 対照群: 開く前は欄が見えず、ゴミ箱へ・書き出すが見える(CSS の入れ替えは実ブラウザでしか見えない)
  await expect(bulk.locator('[data-pkc-field="bulk-tag"]'), '開く前から欄が見えている').toBeHidden();
  await expect(bulk.locator('[data-pkc-action="delete-selected"]')).toBeVisible();
  await clickReal(page, '[data-pkc-field="bulk-tag-toggle"]');
  await expect(bulk.locator('[data-pkc-field="bulk-tag"]'), '「タグ ▾」で欄が出ない').toBeVisible();
  await expect(bulk.locator('[data-pkc-action="delete-selected"]'), 'タグの欄の間もゴミ箱へが見える').toBeHidden();
  await expect(bulk.locator('[data-pkc-field="bulk-export-menu"]'), 'タグの欄の間も書き出すが見える').toBeHidden();
  await expect(bulk.locator('[data-pkc-field="filer-bulk-count"]'), 'タグの欄の間に数が消えた').toBeVisible();
  // 戻る → 元の選択操作へ(片道にしない)
  await clickReal(page, '[data-pkc-field="bulk-tag-back"]');
  await expect(bulk.locator('[data-pkc-field="bulk-tag"]'), '戻るで欄が閉じない').toBeHidden();
  await expect(bulk.locator('[data-pkc-action="delete-selected"]'), '戻ってもゴミ箱へが出ない').toBeVisible();
  await clickReal(page, '[data-pkc-field="bulk-tag-toggle"]');
  await page.locator('[data-pkc-field="bulk-tag"]').fill('急ぎ');
  await clickReal(page, '[data-pkc-action="bulk-tag-add"]');
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '前書きが読めないノートを断った知らせが出ない',
  ).toContainText('前書きが読めない');
  await page.locator('[data-pkc-region="filer-table"] tbody tr', { hasText: 'ノート2' }).click();
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(
    page.locator('[data-pkc-field="editor-body"]'),
    '前書きの読めないノートの本文が書き換わった',
  ).toHaveValue(BROKEN);
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  // 後続(範囲選択)の前提 = 1 行目を押してから 3 行目を Ctrl で足した状態へ戻す
  await rows.nth(0).click();
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] });

  /**
   * ③ 範囲選択(Shift)は**見えている並び**で採る ── 起点は最後に押した行。
   * ⚠ **どの行に印が付いたか**で見る(件数だけ見ると、範囲選択が完全な no-op でも
   *   前後とも 2 件のまま通る ── 着地前レビューの指摘)。
   */
  await rows.nth(1).click({ modifiers: ['Shift'] });
  const marked = page.locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-marked]');
  await expect(marked).toHaveCount(2);
  // 起点 = 3 行目(直前に Ctrl で押した)→ 2 行目まで = 2 件目と 3 件目
  await expect(marked.first()).toHaveAttribute('data-pkc-archetype', 'text');
  await expect(
    rows.nth(0),
    '範囲の外(1 行目)にまで印が残っている',
  ).not.toHaveAttribute('data-pkc-marked', '');

  /**
   * ④ まとめてゴミ箱へ。
   * 🔴 **確認は出さない**(#1087 流れ 29。Gemini 裁定 = #1163 への依頼 29 の Q3)── 押したらそのまま移り、
   *   画面の下に「2 件をゴミ箱へ移しました」と **元に戻す** が出る。
   * ⚠ 件数を**知らせの文言で**見る(1 件ずつ n 回言う実装に戻ったら落ちる)。
   */
  await rows.nth(0).click();
  // 🔴 1 件だけ選んでいるときも、タグの欄は出る。ゴミ箱へ・移す…は 2 件以上のとき(#1087 流れ 29 Q5)
  // ⚠ #1982 ③-c から、タグの欄は「タグ ▾」で出す(行は 1 本)── 1 件でも「タグ ▾」が見えること
  await expect(bulk.locator('[data-pkc-field="bulk-tag-toggle"]'), '1 件で「タグ ▾」が見えない').toBeVisible();
  await expect(bulk.locator('[data-pkc-action="delete-selected"]')).toHaveCount(0);
  await expect(bulk.locator('[data-pkc-field="bulk-move"]')).toHaveCount(0);
  /**
   * 🔴 **選択操作は 1 行**(#1982 ③-c)── 1440px の既定の左のペインで、見えている物が全部同じ段に並ぶ(1 件 / 2 件)。
   * ⚠ 空振り防止: 見えている物が 3 つ以上あること(行が隠れて 0 件で「1 段」を言わない)。
   */
  const rowLines = async (): Promise<{ n: number; lines: number }> =>
    page.locator('[data-pkc-field="filer-action-row"]').evaluate((row) => {
      const shown = [...row.querySelectorAll<HTMLElement>('button, [data-pkc-field="filer-bulk-count"]')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 2 && r.height > 2;
      });
      return { n: shown.length, lines: new Set(shown.map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2))).size };
    });
  const one = await rowLines();
  expect(one.n, `1 件の行に見えている物が少ない: ${JSON.stringify(one)}`).toBeGreaterThanOrEqual(3);
  expect(one.lines, `1 件の選択操作が ${one.lines} 段になっている`).toBe(1);
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  const two = await rowLines();
  expect(two.n, `2 件の行に見えている物が少ない: ${JSON.stringify(two)}`).toBeGreaterThanOrEqual(5);
  expect(two.lines, `2 件の選択操作が ${two.lines} 段になっている`).toBe(1);
  // 🔴 #2177 段 2: 2 件を選んだ「いちばん混む」選択操作の行を、5 つの幅で 1 段・44px 以下・はみ出し / 重なり 0
  await expectStdBar(page, '[data-pkc-field="filer-action-row"]', '一覧の選択操作のバー');
  await clickReal(page, '[data-pkc-action="delete-selected"]');
  await expect(page.locator('[data-pkc-region="app-dialog"][open]'), '確認が出ている').toHaveCount(0);
  await expect(rows, 'まとめて消えていない').toHaveCount(1);
  await expect(page.locator('[data-pkc-region="status"]'), '件数を言っていない').toContainText(
    '2 件をゴミ箱へ移しました',
  );
  const undo = page.locator('[data-pkc-field="status-undo"]');
  await expect(undo, '「元に戻す」が出ていない').toBeVisible();
  await expect(undo).toHaveText('元に戻す');
  // ⚠ 札は追記欄が消えた次の描画で下へ動く ── 落ち着いてから押す(`boxSettled` の注記)
  await boxSettled(undo);
  await clickReal(page, '[data-pkc-field="status-undo"]');
  /**
   * ⚠ 落ちたときは、画面の下の知らせ(断りの字が出ていればそれ)と「元に戻す」が残っているかを添える
   *   (フル smoke の成果物は手元へ持ち出せないことがあるので、ログだけで原因が読めるようにする)。
   */
  await expect(rows, '元に戻しても 3 件に戻らない').toHaveCount(3).catch(async (e: unknown) => {
    const said = await page.locator('[data-pkc-region="status"]').textContent();
    const undoLeft = await undo.isVisible();
    throw new Error(`${String(e)}\n知らせ: ${said ?? '(無し)'} / 元に戻すが残っている: ${String(undoLeft)}`);
  });
  // ⚠ 戻した後にもう一度消す(以下は「消えた後」の続き)
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  await clickReal(page, '[data-pkc-action="delete-selected"]');
  await expect(rows, 'もう一度まとめて消えていない').toHaveCount(1);

  // ⑤ 🔴 **戻せる**(ゴミ箱へ入っただけ)
  await clickReal(page, '[data-pkc-region="rail"] [data-pkc-action="show-trash"]');
  await expect(page.locator('[data-pkc-region="filer-trash"]')).toContainText('件');

  /**
   * 🔴 束 G2(台帳 #1852 / 依頼 301・106・300・140): ゴミ箱の画面。**新しく起動せず、この道中に足す**。
   * ① 行ごとの「完全に消す」── 確認 → その行だけ消え、もう片方は「ゴミ箱から戻す」で元の並びに戻る
   * ② 「自分で並べた順」の 2 番目をゴミ箱の一覧から戻すと 2 番目へ戻り、更新日時は移す前のまま
   * ③ 「ゴミ箱を空にする」の後は件数と、添付の容量の空け方を言う
   * ④ 束 G1(依頼 109): まとめてタグを付けた直後の「元に戻す」は、今回付けた分だけ外す
   */
  const trashLis = page.locator('[data-pkc-region="filer-trash"] li');
  await expect(trashLis, '前提: ゴミ箱に 2 件').toHaveCount(2);
  await clickReal(page, trashLis.filter({ hasText: 'ノート1' }).locator('[data-pkc-action="purge-trash"]'));
  const purgeAsk = await answerAppDialog(page, 'ok');
  expect(purgeAsk, '確認が題名を言っていない').toContain('ノート1');
  expect(purgeAsk, '確認が不可逆だと言っていない').toContain('元に戻せません');
  await expect(trashLis, '押した行だけが消えていない').toHaveCount(1);
  await expect(trashLis.first(), '消えたのが別の行').toContainText('ノート2');
  const statusG2 = page.locator('[data-pkc-region="status"]');
  await expect(statusG2, '1 件消した知らせが無い').toContainText('「ノート1」を完全に消しました');
  await expect(statusG2, '添付の容量の空け方を言っていない').toContainText('使われていない添付を消す');
  await clickReal(page, trashLis.first().locator('[data-pkc-action="restore-trash"]'));
  await expect(rows, '戻していない').toHaveCount(2);
  await expect(rows.nth(0), '戻したノートが元の並び(先頭)に戻っていない').toContainText('ノート2');
  // 並びの検査用に 2 件足す(ノート4 は「確認済」を最初から持つ = 束 G1 の「同じタグが付いている 1 件」)
  for (const [t, b] of [
    ['ノート4', '---\ntags: [確認済]\n---\n本文4\n'],
    ['ノート5', '本文5\n'],
  ] as const) {
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-title"]').fill(t);
    await page.locator('[data-pkc-field="editor-body"]').fill(b);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  await expect(rows).toHaveCount(4); // ノート2・3・4・5
  // ② 2 番目(ノート3)をゴミ箱へ → 一覧から戻す
  await rows.nth(1).click();
  await expect(rows.nth(1)).toContainText('ノート3');
  const updatedBefore = await page.locator('[data-pkc-field="inspector-updated"]').textContent();
  expect(updatedBefore, '前提: 更新日時が読めない').toBeTruthy();
  // ⚠ 右の列は選んだ直後に「参照元」などで後から伸びる ── 押せる位置が落ち着くまで撃ち直す(届かない回は押す前に落ちるので二重には消えない)
  await expect(async () => {
    await clickInspectorMoreItem(page, 'delete-entry');
  }).toPass({ timeout: 10_000 });
  await expect(rows, '2 番目が消えていない').toHaveCount(3);
  if (await page.locator('[data-pkc-region="filer-trash"][data-pkc-trash-closed]').count())
    await clickReal(page, '[data-pkc-region="rail"] [data-pkc-action="show-trash"]');
  await clickReal(page, trashLis.filter({ hasText: 'ノート3' }).locator('[data-pkc-action="restore-trash"]'));
  await expect(rows, 'ゴミ箱の一覧から戻していない').toHaveCount(4);
  await expect(rows.nth(1), '戻したノートが 2 番目に戻っていない(末尾へ行った)').toContainText('ノート3');
  await expect(rows.nth(3), '末尾が入れ替わった').toContainText('ノート5');
  await expect(
    page.locator('[data-pkc-field="inspector-updated"]'),
    '戻したら「更新」が移す前のままでない(いまの時刻になった)',
  ).toHaveText(updatedBefore!);
  // ④ ノート3・4・5 を選んで「確認済」を付ける → 元に戻す → 今回付けた 2 件(3 と 5)だけ外れる
  const chip = page.locator('[data-pkc-region="inspector"] [data-pkc-field="inspector-tag-off"][data-pkc-tag="確認済"]');
  await rows.nth(2).click();
  await expect(chip, '前提: ノート4 に最初から付いているタグが情報ペインに出ていない(観測点が空振り)').toHaveCount(1);
  await rows.nth(1).click();
  await expect(chip, '前提: ノート3 にまだ付いていない').toHaveCount(0);
  await rows.nth(2).click({ modifiers: ['ControlOrMeta'] });
  await rows.nth(3).click({ modifiers: ['ControlOrMeta'] });
  await expect(bulk).toContainText('3 件');
  // ⚠ #1982 ③-c からタグの欄は「タグ ▾」で行を入れ替えて出す
  await clickReal(page, '[data-pkc-field="bulk-tag-toggle"]');
  await page.locator('[data-pkc-field="bulk-tag"]').fill('確認済');
  await clickReal(page, '[data-pkc-action="bulk-tag-add"]');
  await expect(statusG2, 'タグを付けた知らせが出ない(2 件に付き、1 件は既に付いていた)').toContainText('2 件に付けました / 1 件は既に付いていました');
  const tagUndo = page.locator('[data-pkc-field="status-undo"]');
  await expect(tagUndo, 'まとめてタグを付けた直後に「元に戻す」が出ない').toBeVisible();
  await expect(tagUndo).toHaveText('元に戻す');
  await clickReal(page, tagUndo);
  await rows.nth(1).click();
  await expect(chip, '元に戻したのに ノート3 のタグが残っている').toHaveCount(0);
  await rows.nth(3).click();
  await expect(chip, '元に戻したのに ノート5 のタグが残っている').toHaveCount(0);
  await rows.nth(2).click();
  await expect(chip, 'もとから付いていた ノート4 のタグまで外れた').toHaveCount(1);
  // ③ ゴミ箱を空にする → 件数と容量の空け方
  await rows.nth(3).click();
  await clickInspectorMoreItem(page, 'delete-entry');
  await expect(rows).toHaveCount(3);
  if (await page.locator('[data-pkc-region="filer-trash"][data-pkc-trash-closed]').count())
    await clickReal(page, '[data-pkc-region="rail"] [data-pkc-action="show-trash"]');
  await clickReal(page, '[data-pkc-region="filer-trash"] [data-pkc-action="purge-trash"]:not([data-pkc-trash-lid])');
  expect(await answerAppDialog(page, 'ok'), '空にする確認が不可逆だと言っていない').toContain('元に戻せません');
  await expect(statusG2, '空にした後に件数を言っていない').toContainText('1 件を消しました');
  await expect(statusG2, '空にした後に添付の容量の空け方を言っていない').toContainText('使われていない添付を消す');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 掴んでフォルダに落とすと入り、パンくずに落とすと出る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(2);
  const folderRow = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]';
  const noteRow = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="text"]';

  // ① 掴んでフォルダへ落とす ── **実 HTML5 D&D**(unit は DataTransfer を持てない)
  await page.dragAndDrop(noteRow, folderRow);
  /**
   * 🔴 **落とした先へは付いていかない**(user 裁定 2026-08-18「OS のファイラ動作に
   * 似せる」)── いまの場所から**消える**のが標準の見え方。⚠ ただし行き先は名乗る。
   */
  /**
   * ⚠ **アプリ自身の信号を先に待つ**(2026-08-18)。全量(負荷のかかった回)で
   * 1 度だけ「ルートから消えていない」で落ちた ── 実際に起きていたのは
   * **掴み損ね**(合成 D&D は負荷で落ちることがある)で、行数を先に見ると
   * 「移動が壊れた」と読み違える。行き先を名乗る 1 行は**移動が済んだ証拠**なので、
   * これを先に待つと、落ちたときの意味が「掴めなかった」に定まる。
   */
  await expect(page.locator('[data-pkc-region="status"]'), '掴んで落とせていない').toContainText(
    '「はこ」へ移しました',
  );
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).not.toContainText('はこ');
  await expect(rows, 'ルートから消えていない').toHaveCount(1);

  /**
   * 🔴 **「中まで全部出す」**(#813 段②。🟣 Gemini 裁定 2026-10-01 の C)。
   *
   * ⚠ **新しい起動は足さない**(smoke-budget)── いま「ノートがフォルダの中に居る」木が
   *   できたこの道中に載せる。直下だけ(1 行)と平ら(2 行)の**差が出る**形はここだけ。
   * ⚠ unit は属性と行数を見る。ここで見るのは **実ブラウザの計算後の色**
   *   (押された印に**見た目の規則が在るか** ── 属性を付けただけで色が動かない失敗を
   *   #1038 段 J で踏んだ)と、実際の `localStorage`。
   */
  const flatBtn = page.locator('[data-pkc-region="filer-breadcrumb"] [data-pkc-field="filer-flatten"]');
  await expect(flatBtn, '帯に「中まで全部出す」が無い').toBeVisible();
  await expect(flatBtn).toHaveAttribute('aria-pressed', 'false');
  const bgOf = (): Promise<string> =>
    flatBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
  /**
   * 🔴 **マウスを外してから測る**(`dual-filer.smoke.spec.ts` の同じ注記)。押した直後はマウスが
   * ボタンの上に残り、`button:hover:not(:disabled)`(詳細度が `[data-pkc-choice-btn]
   * [aria-pressed='true']` より高い)の地が勝つ ── 押された色を測ったつもりで**hover の色**を
   * 読む(実際にこの spec の 1 稿目が `--surface-2` を読んで落ちた)。
   */
  await page.mouse.move(0, 0);
  await transitionsSettled(flatBtn);
  const bgOff = await bgOf();
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] [data-pkc-field="filer-flatten"]');
  await expect(rows, '押したのにフォルダの中のノートが出ない').toHaveCount(2);
  await expect(flatBtn).toHaveAttribute('aria-pressed', 'true');
  /**
   * 🔴 **入れている間は「全部出しています(N 件)」**(#1207 I6)。⚠ 道中に載せる(新しい起動は足さない)。
   * 実ブラウザで見るのは unit が持てない 2 つ:**薄い字**(共通の `--muted`)と、**押し口の左隣・
   * 帯の右端寄せ**(`margin-inline-start: auto` が効いている)。N は上の `rows` の数(2)と同じ。
   */
  const flatNote = page.locator(
    '[data-pkc-region="filer-breadcrumb"] [data-pkc-field="filer-flatten-note"]',
  );
  await expect(flatNote, '入れたのに「全部出しています」が出ない').toHaveText('全部出しています(2 件)');
  const noteLook = await page.evaluate(() => {
    const n = document.querySelector<HTMLElement>('[data-pkc-field="filer-flatten-note"]')!;
    const bar = n.parentElement!;
    // ⚠ 押し口は**一言と同じ帯の中**から引く(document 全体で引くと別の面の同名の欄に当たる)
    const b = bar.querySelector<HTMLElement>('[data-pkc-field="filer-flatten"]')!;
    const probe = document.createElement('span');
    probe.style.color = 'var(--muted)';
    document.body.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    const nr = n.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    return {
      color: getComputedStyle(n).color,
      muted,
      gap: Math.round((br.left - nr.right) * 10) / 10,
      sameLine: Math.abs(nr.top - br.top) < br.height,
      rightGap: Math.round((bar.getBoundingClientRect().right - br.right) * 10) / 10,
    };
  });
  expect(noteLook.color, '一言が薄い字(--muted)でない').toBe(noteLook.muted);
  expect(noteLook.sameLine, '一言が押し口と別の行に落ちている').toBe(true);
  expect(noteLook.gap, `一言が押し口の左隣でない(間 ${noteLook.gap}px)`).toBeLessThanOrEqual(8);
  expect(noteLook.gap).toBeGreaterThanOrEqual(0);
  expect(noteLook.rightGap, `押し口が帯の右端でない(${noteLook.rightGap}px)`).toBeLessThanOrEqual(2);
  /**
   * 🔴 **親フォルダの名前を題名の右に添える**(#813 残り。🟣 Gemini 裁定 2026-10-01 = A)。
   * ⚠ 道中に載せる(新しい起動は足さない)。ここで見るのは unit が持てない **実ブラウザの計算後**:
   *   ① フォルダの中のノートの行だけに出る(ルート直下のフォルダ自身の行には出ない)
   *   ② **小さく薄い**(`--muted` の色・題名より小さい字)③ **行の高さを増やさない**(1 行のまま)
   */
  const hint = page.locator(`${noteRow} [data-pkc-field="parent-name"]`);
  await expect(hint, '孫の行に親フォルダの名前が出ていない').toHaveText('─ はこ');
  await expect(
    page.locator(`${folderRow} [data-pkc-field="parent-name"]`),
    'ルート直下の行(親が無い)に出ている',
  ).toHaveCount(0);
  const look = await page.evaluate((sel) => {
    const h = document.querySelector(`${sel} [data-pkc-field="parent-name"]`)!;
    const title = h.parentElement!;
    const row = h.closest('tr')!;
    // 🔴 束 N2(依頼 244): 選んでいる行の中は `--muted` を行の字の色へ差し替える ── 測る probe も**行の中**に置く
    //   (body に置くと、選んでいる行の差し替えが見えない)
    const probe = document.createElement('span');
    probe.style.color = 'var(--muted)';
    row.append(probe);
    const muted = getComputedStyle(probe).color;
    // 🔑 #1982 段 2: 選んでいる行の薄い字は「印の薄い字」(`--pkc-muted-on-mark` = `--fg` を 6 割寄せた色。4.5 以上を全テーマで検算)
    probe.style.color = 'var(--pkc-muted-on-mark)';
    const markMuted = getComputedStyle(probe).color;
    document.body.append(probe);
    probe.style.color = 'var(--muted)';
    const plainMuted = getComputedStyle(probe).color;
    probe.remove();
    const cs = getComputedStyle(h);
    return {
      selected: row.hasAttribute('data-pkc-selected'),
      color: cs.color,
      muted,
      markMuted,
      plainMuted,
      titleColor: getComputedStyle(title).color,
      size: parseFloat(cs.fontSize),
      titleSize: parseFloat(getComputedStyle(title).fontSize),
      ellipsis: cs.textOverflow,
      rowH: h.closest('tr')!.getBoundingClientRect().height,
      hintH: h.getBoundingClientRect().height,
    };
  }, noteRow);
  expect(look.color, '親の名前が共通の薄い色(--muted)でない').toBe(look.muted);
  if (look.selected) {
    // 🔴 束 N2(依頼 244): ターミナルの配色で、選んでいる行の薄い字(親の名前・更新日)は読める濃さ。
    //   #1982 段 2 で選んだ行の地が中立の透かしになり、薄い字は「印の薄い字」へ差し替える形になった
    //   (行の字と同じ色ではなく `--fg` へ 6 割寄せた色。対比 4.5 以上は muted-contrast-css.test.ts が全テーマで見る)
    expect(look.color, '選んでいる行の親の名前が、印の薄い字の色でない').toBe(look.markMuted);
    expect(look.muted, '選んでいる行の中で、薄い字の色(--muted)が差し替わっていない').toBe(look.markMuted);
    expect(look.muted, '対照群: 行の外の素の --muted と同じ(差し替えが効いていない)').not.toBe(look.plainMuted);
  } else {
    expect(look.color, '親の名前が題名と同じ濃さ').not.toBe(look.titleColor);
  }
  expect(look.size, '親の名前が題名より小さくない').toBeLessThan(look.titleSize);
  expect(look.ellipsis, '親の名前の側が … で切れない').toBe('ellipsis');
  expect(look.hintH, '親の名前が行からはみ出している').toBeLessThanOrEqual(look.rowH);
  const accent = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--accent)';
    document.body.append(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  });
  /**
   * 🔴 **一言の隣に最近開いたノートの近道**(#1254 §3 改善 B)。⚠ 道中に載せる(新しい起動は足さない)。
   * 実ブラウザで見るのは unit が持てない 2 つ:**薄い字**(一言と同じ `--muted`)と、**押し口が
   * 同じ塊の右に居る**(近道が増えても、押し口だけが左の行へ落ちない)。字は割当の表から出る
   * (既定の第 1 鍵)── 手で書かず、**画面の字が「最近開いたノートへは 」で始まる**ことだけ見る。
   */
  const recentHint = page.locator(
    '[data-pkc-region="filer-breadcrumb"] [data-pkc-field="filer-flatten-recent"]',
  );
  await expect(recentHint, '入れたのに最近開いたノートの近道が出ない').toHaveText(/^最近開いたノートへは .+/);
  const hintLook = await page.evaluate(() => {
    const h = document.querySelector<HTMLElement>('[data-pkc-field="filer-flatten-recent"]')!;
    const n = document.querySelector<HTMLElement>('[data-pkc-field="filer-flatten-note"]')!;
    const b = document.querySelector<HTMLElement>('[data-pkc-field="filer-flatten"]')!;
    const nb = n.getBoundingClientRect();
    const bb = b.getBoundingClientRect();
    return {
      hint: getComputedStyle(h).color,
      note: getComputedStyle(n).color,
      // 押し口は一言と同じ行(縦の中心が揃う)で、一言の右に居る
      sameRow: Math.abs(nb.top + nb.height / 2 - (bb.top + bb.height / 2)) < 6,
      right: bb.left >= nb.right - 1,
    };
  });
  expect(hintLook.hint, '近道が一言と同じ薄い字でない').toBe(hintLook.note);
  expect(hintLook.sameRow, '近道が増えて、押し口だけが別の行へ落ちた').toBe(true);
  expect(hintLook.right, '押し口が一言の左にある').toBe(true);
  await page.mouse.move(0, 0);
  // ⚠ 地は `--dur-fast` で遷移する(#1982 段 1)── hover が薄れる途中の色を読まない
  await transitionsSettled(flatBtn);
  const bgOn = await bgOf();
  expect(bgOn, `押された見た目の色が切のときと同じ(${bgOn})`).not.toBe(bgOff);
  expect(bgOn, `押された色が共通の「押している」色(--accent)でない(${bgOn} / ${accent})`).toBe(
    accent,
  );
  // 実ブラウザの `localStorage` へ憶えている(次に開いても入っている)
  expect(
    await page.evaluate(() => localStorage.getItem('pkc3.filer-flatten')),
    '端末へ憶えていない',
  ).toBe('1');
  // 切に戻すと直下だけ(対照群 ── 平らが「常に 2 行」ではないこと)
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] [data-pkc-field="filer-flatten"]');
  await expect(rows, '切に戻したのに平らなまま').toHaveCount(1);
  await expect(page.locator('[data-pkc-field="parent-name"]'), '切なのに親の名前が残っている').toHaveCount(0);
  await expect(flatNote, '切なのに「全部出しています」が残っている').toHaveCount(0);
  await expect(recentHint, '切なのに近道が残っている').toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('pkc3.filer-flatten'))).toBe('0');

  /**
   * 🔴 **フォルダを 1 回押すと、中央に概要が出る**(#1222。🟣 Gemini 裁定 2026-10-01 = A)。
   *
   * ⚠ **新しい起動は足さない**(smoke-budget)── いま「ノートがフォルダの中に居る」木がある
   *   この道中に載せる。unit は属性と並びを見る。ここで見るのは unit が持てない 3 つ:
   *   ① **実ブラウザで見える**(説明の下に出て、押せる大きさがある)② 件数の行が**薄い字
   *   (`--muted`)**③ **行を押すと、中央にそのノートが開き、左の列がそのフォルダの中へ移る**
   *   (押す前は左の列がルートで、フォルダの行だけが見えている ── 動いたことを見分けられる)。
   */
  await clickReal(page, folderRow);
  const overview = page.locator('[data-pkc-region="folder-overview"]');
  await expect(overview, 'フォルダを押しても概要が出ない').toBeVisible();
  const summary = overview.locator('[data-pkc-field="overview-summary"]');
  await expect(summary).toHaveText('この中: ノート 1 件 / フォルダ 0 件');
  // 🔴 1 件でも入っていれば「中にノートを作る」は出ない(空のフォルダだけ。#1254 §3 改善 A)
  await expect(
    overview.locator('[data-pkc-field="overview-create"]'),
    '1 件入っているフォルダに作る入口が出ている',
  ).toHaveCount(0);
  const overviewLook = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-pkc-field="overview-summary"]')!;
    const probe = document.createElement('div');
    probe.style.color = 'var(--muted)';
    document.body.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    return { color: getComputedStyle(el).color, muted, body: getComputedStyle(document.body).color };
  });
  expect(overviewLook.color, '件数の行が薄い字(--muted)でない').toBe(overviewLook.muted);
  expect(overviewLook.color, '件数の行が本文と同じ濃さ').not.toBe(overviewLook.body);
  await expect(rows, '前提:左の列はルートのまま(フォルダの行だけ)').toHaveCount(1);
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).not.toContainText('はこ');
  // 🔴 画面の外の行は組まない(直下が多いフォルダで long task を作らない ── app.css の注記)。
  //    ⚠ 規則が外れると、見た目は 1 ドットも変わらないまま応答だけが 50ms を超える
  await expect(
    overview.locator('[data-pkc-field="overview-list"] > li').first(),
    '概要の行が content-visibility: auto でない(応答が重くなる)',
  ).toHaveCSS('content-visibility', 'auto');
  const overviewNote = overview.locator('[data-pkc-action="select-entry"]');
  await expect(overviewNote, '概要に直下のノートの行が 1 つ出ていない').toHaveCount(1);
  await clickReal(page, '[data-pkc-region="folder-overview"] [data-pkc-action="select-entry"]');
  await expect(
    page.locator('[data-pkc-region="filer-breadcrumb"]'),
    '行を押しても左の列がそのフォルダの中へ移らない',
  ).toContainText('はこ');
  await expect(page.locator(`${noteRow}[data-pkc-selected]`), 'ノートが開いていない').toHaveCount(1);
  await expect(overview, 'ノートを開いたのに、フォルダの概要が残っている').toHaveCount(0);
  /**
   * 🔴 **いま居るフォルダ(パンくずの最後の段)を押すと、そのフォルダを選ぶ**(#1254 §1)。
   * 直す前は入る先がいまの場所で、押しても何も起きなかった。⚠ 行を押したときと同じ概要が出て、
   * 左の列の場所は動かない(パンくずは「はこ」のまま)。
   */
  await clickReal(
    page,
    '[data-pkc-region="filer-breadcrumb"] [data-pkc-action="enter-folder"][data-pkc-entry]',
  );
  await expect(overview, 'パンくずの現在地を押しても、フォルダが選ばれない').toBeVisible();
  await expect(summary).toHaveText('この中: ノート 1 件 / フォルダ 0 件');
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).toContainText('はこ');
  // 戻す(次の手は「ルートでフォルダの行を 2 回押す」)
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] button');
  await expect(rows).toHaveCount(1);

  /**
   * 🔴 **一覧に無い行のノートへ(最近開いたノートから)移ると、一覧がそのフォルダへ移り、行が見える**
   * (台帳 #1852 束 C2 / 依頼 277)。いまは一覧がルートで、選んでいるのはフォルダ「はこ」、
   * ノートは「はこ」の中 ── 行はこの一覧に無い。直す前は中央にノートが開くだけで、左の一覧は
   * ルートのまま(いま開いているノートの行がどこにも見えない)だった。
   * ⚠ 新しく起動せず、この道中に足す。戻りは下の「② 中に入れば居る」が前提とする状態(ルート)へ揃える。
   */
  await clickReal(page, '[data-pkc-action="open-recent"]');
  await clickReal(page, page.locator('[data-pkc-field="entry-pick-row"]').first());
  await expect(
    page.locator('[data-pkc-region="filer-breadcrumb"]'),
    '一覧に無い行のノートへ移ったのに、一覧がそのフォルダへ移っていない',
  ).toContainText('はこ');
  const followed = page.locator(`${noteRow}[data-pkc-selected]`);
  await expect(followed, '移った先のノートの行が一覧に出ていない').toHaveCount(1);
  await expect(followed, '移った先のノートの行が画面の中に見えていない').toBeInViewport();
  // 🔴 フォルダの中で探すと、絞りの行が探している範囲を言う(依頼 336)。ルートでは言わない(対照群は上の全体から探す)
  await page.locator('[data-pkc-field="entry-filter"]').fill('ノート');
  await expect(
    page.locator('[data-pkc-field="filer-filter-line"]'),
    '絞りの行が「○○の中を探しています」と言っていない',
  ).toContainText('「はこ」の中を探しています');
  await expect(page.locator('[data-pkc-field="filer-filter-line"] [data-pkc-field="filer-search-all"]')).toBeVisible();
  await page.locator('[data-pkc-field="entry-filter"]').fill('');
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] button');
  await expect(rows).toHaveCount(1);

  // ② 中に入れば居る(2 クリック)
  await page.locator(folderRow).dblclick();
  await expect(rows, 'フォルダへ入っていない').toHaveCount(1);
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).toContainText('はこ');

  // ③ パンくず(ルート)へ落として出す ── 出したものはこの場から消える
  await page.dragAndDrop(noteRow, '[data-pkc-region="filer-breadcrumb"] button');
  await expect(rows, 'ルートへ出せていない').toHaveCount(0);
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] button');
  await expect(rows, 'ルートに戻っていない').toHaveCount(2);

  /**
   * 🔴 **空のフォルダには「中にノートを作る」が出る**(#1254 §3 改善 A。Gemini 裁定 = a)。
   * ⚠ 道中に載せる(新しい起動は足さない)── 上でノートをルートへ出したので、フォルダはいま空。
   * 押すと、**行の右クリックの同じ名前の操作と同じ動き**(その中にノートができて編集に入る)で、
   * 概要は編集に入ると外れる(編集中は出さない)。
   */
  await clickReal(page, folderRow);
  await expect(overview, '空のフォルダを押しても概要が出ない').toBeVisible();
  await expect(summary).toHaveText('この中: ノート 0 件 / フォルダ 0 件');
  const createIn = overview.locator('[data-pkc-field="overview-create"]');
  await expect(createIn, '空のフォルダに作る入口が出ない').toBeVisible();
  await expect(createIn).toHaveText('中にノートを作る');
  await clickReal(page, '[data-pkc-region="folder-overview"] [data-pkc-field="overview-create"]');
  await expect(overview, '作る入口を押しても編集に入らない(概要が残っている)').toHaveCount(0);
  await expect(
    page.locator('[data-pkc-action="commit-edit"]').first(),
    '作る入口を押しても編集に入れない(保存の押し所が出ない)',
  ).toBeVisible();

  /**
   * 🔴 束 N2(台帳 #1852 / 依頼 85-8): 中身の入ったフォルダを別のフォルダへ掴んで入れると、知らせが中の件数を言い、
   * 「元に戻す」で戻る。⚠ 新しい起動は足さない(この道中に載せる)。上で「はこ」の中に作ったノートを 1 件、保存して使う。
   */
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const folderByName = (name: string): string =>
    `[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]:has([data-pkc-field="title"]:text-is("${name}"))`;
  const crumbRoot = page.locator('[data-pkc-region="filer-breadcrumb"] button').first();
  await clickReal(page, crumbRoot);
  await expect(page.locator(folderByName('はこ')), '前提:ルートに「はこ」が居る').toHaveCount(1);
  await makeFolder(page, 'つぎ');
  await clickReal(page, crumbRoot);
  await expect(page.locator(folderByName('つぎ')), '前提:ルートに「つぎ」が居る').toHaveCount(1);
  const statusLine = page.locator('[data-pkc-region="status"]');
  await page.dragAndDrop(folderByName('はこ'), folderByName('つぎ'));
  await expect(statusLine, 'フォルダごと入れた知らせが、中の件数を言っていない').toContainText(
    '「はこ」(中の 1 件ごと)を「つぎ」へ移しました',
  );
  await expect(page.locator(folderByName('はこ')), '「はこ」がルートから消えていない').toHaveCount(0);
  await clickReal(page, '[data-pkc-field="status-undo"]');
  await expect(page.locator(folderByName('はこ')), '「元に戻す」で「はこ」がルートに戻らない').toHaveCount(1);

  /**
   * 🔴 束 N2(依頼 85-5): いま居るフォルダの名前を F2 で変えると、確定・やめる・他所を押す、のどれでも元のフォルダの中へ戻る。
   *   (直す前は、名前の欄を出すために 1 つ上へ移ったまま、上の階層に居続けた)
   */
  await page.locator(folderByName('はこ')).dblclick();
  const crumb = page.locator('[data-pkc-region="filer-breadcrumb"]');
  await expect(crumb, '「はこ」へ入れていない').toContainText('はこ');
  const renameHere = async (end: (box: Locator) => Promise<void>, name: string): Promise<void> => {
    // パンくずの現在地を押すと、いま居るフォルダが選ばれる(F2 はその名前を変える)
    await clickReal(page, '[data-pkc-region="filer-breadcrumb"] [data-pkc-action="enter-folder"][data-pkc-entry]');
    // ⚠ F2 は表の中でしか効かない(`filer-table` の外では撃たない)。居るフォルダの中身の行(別のノート)に焦点を置くと
    //   その行の改名になってしまうので、表そのものへ鍵を届ける(行に焦点が無い = 選んでいるもの = 居るフォルダ自身)
    await page.locator('[data-pkc-region="filer-table"]').dispatchEvent('keydown', {
      key: 'F2',
      code: 'F2',
      bubbles: true,
      cancelable: true,
    });
    const box = page.locator('[data-pkc-field="row-rename"]');
    await expect(box, '名前を変える欄が出ない').toBeVisible();
    await box.fill(name);
    await end(box);
    await expect(box, '名前の欄が残っている').toHaveCount(0);
  };
  await renameHere((b) => b.press('Enter'), 'はこ改');
  await expect(crumb, '確定したのに元のフォルダの中へ戻っていない').toContainText('はこ改');
  await renameHere((b) => b.press('Escape'), 'はこ没');
  await expect(crumb, 'やめたのに元のフォルダの中へ戻っていない').toContainText('はこ改');
  await expect(crumb).not.toContainText('はこ没');
  await renameHere(async () => {
    await page.locator('[data-pkc-region="status"]').click({ force: true });
  }, 'はこ他');
  await expect(crumb, '他所を押したのに元のフォルダの中へ戻っていない(他所を押すと打った名前で確定する)').toContainText('はこ他');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **OS のファイラと同じ鍵**(user 裁定 2026-08-18「平仄も合わせて」)。
 *
 * 🔴 **unit では届かない層**をここで見る:
 * ① **実キーの既定動作**(`Backspace` はブラウザの「戻る」だった時代の名残を持つ /
 *    `Delete` は行によっては何も起きない)── 止め損ねると**画面ごと戻る**
 * ② **クリックで行に焦点が入るか**(happy-dom は焦点の移動を実装しきっていない)
 */
test('🔴 Enter で入り、Backspace で戻り、Delete でゴミ箱へ', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(2);
  const folderRow = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]';

  // ① 行を押すと**その行に焦点が入る**(鍵の効く場所が決まる)
  // ⚠ `closest(...) !== null` で書くと、`activeElement` が `null` の回に
  //   `undefined !== null` = true で**通ってしまう**。しかも表そのものでも
  //   満たされるので、**`TR` であること**まで見る(代替物で満たせる条件にしない)
  await clickReal(page, folderRow);
  expect(
    await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return 'なし';
      return el.closest('[data-pkc-region="filer-table"]') ? el.tagName : '表の外';
    }),
    '行を押しても焦点が行に入らない(鍵が効く場所が決まらない)',
  ).toBe('TR');

  // ② Enter で中へ
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).toContainText('はこ');
  await expect(rows, 'フォルダの中に入れていない').toHaveCount(0);

  // ③ Backspace で親へ ── ⚠ **画面ごと戻っていない**ことも見る
  const url = page.url();
  await page.keyboard.press('Backspace');
  await expect(rows, '親へ戻れない').toHaveCount(2);
  expect(page.url(), 'ブラウザの「戻る」が起きた').toBe(url);

  // ④ Delete でゴミ箱へ(確認は**アプリの中**の口を押す ── #299 段②)
  await clickReal(page, '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="text"]');
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-pkc-region="status"]'), '移したことを言っていない').toContainText(
    'ゴミ箱へ移しました',
  );
  await expect(rows, 'ゴミ箱へ入っていない').toHaveCount(1);

  /**
   * ⑤ 🔴 **消したあとも鍵が生きている**。表は `entryMetas` が変わると丸ごと
   * 組み直されるので、押した行と一緒に**焦点が body へ落ちる** ── 直す前は
   * 1 回消したらそこで `Backspace` も `Delete` も `Ctrl+A` も死んでいた。
   * ⚠ ここは**時間ではなく続きの操作**で見る(焦点の有無だけ見ると、次の鍵が
   *   本当に届くかは分からない)。
   */
  await expect(rows).toHaveCount(1);
  await page.keyboard.press('Backspace'); // ルートに居るので何も起きない = 安全な一手
  expect(
    await page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLElement &&
        el.closest('[data-pkc-region="filer-table"]') !== null
        ? 'ある'
        : 'ない';
    }),
    '消したら焦点が表の外へ落ちた(次の鍵が届かない)',
  ).toBe('ある');

  // ⑥ 🔴 Delete の後の「元に戻す」(#1087 流れ 29)── 押すと行が戻る
  await clickReal(page, '[data-pkc-field="status-undo"]');
  await expect(rows, '元に戻しても行が戻らない').toHaveCount(2);

  // ⑦ 🔴 D1(依頼 132): ゴミ箱へ移した直後、行に焦点がある状態の Ctrl+Z でも戻る
  await clickReal(page, '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="text"]');
  await page.keyboard.press('Delete');
  await expect(rows, '前提が崩れている(2 回目の Delete で移っていない)').toHaveCount(1);
  expect(
    await page.evaluate(() => document.activeElement?.closest('[data-pkc-region="filer-table"]') !== null),
    '前提が崩れている(移した後に焦点が表の外)',
  ).toBe(true);
  await page.keyboard.press('Control+z');
  await expect(rows, '行の上の Ctrl+Z で元に戻らない').toHaveCount(2);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **中身のあるフォルダ**でしか通らない枝を、実ブラウザで通す。
 *
 * ⚠ これまでの smoke はフォルダが**空**だったので、「入った先の 1 行目へ焦点を
 * 置く」という本命の枝は **unit でも smoke でも 1 度も実行されていなかった**
 * (CLAUDE.md §2「経路が一度も通っていない ── 弱いのではなく走っていない」)。
 * ⚠ あわせて **`Space` が鍵になっていないこと**も見る ── 行に `tabindex` を
 * 足した副作用で、登録も設定も説明も無い「印を 1 件へ潰す」鍵が開いていた。
 */
test('🔴 中へ入ると 1 行目に焦点が乗り、Space は印を潰さない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'はこ');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(3);
  const folderRow = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]';
  const noteSel = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="text"]';
  const marked = page.locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-marked]');

  // ① 1 件をフォルダへ入れる(= 入った先が空でなくなる)
  await page.dragAndDrop(noteSel, folderRow);
  await expect(rows, 'フォルダへ入っていない').toHaveCount(2);

  // ② 印を 2 件付けて、Space を押しても潰れないことを見る
  await clickReal(page, folderRow);
  await page.locator(noteSel).first().click({ modifiers: ['ControlOrMeta'] });
  await expect(marked, '印が 2 件になっていない(空振り)').toHaveCount(2);
  await page.keyboard.press('Space');
  await expect(marked, 'Space が印を潰した').toHaveCount(2);

  // ③ フォルダへ Enter ── 入った先の**行**に焦点が乗る(表そのものではない)
  /**
   * ⚠ **焦点の足跡を採る**。落ちたときに「行に乗らなかった」だけでは、
   * *置けなかった*のか *後から誰かに奪われた*のかが区別できない
   * (1 稿目で実際に 2 回読み違えた)。`focusin` を記録して**名前で**出す。
   */
  await page.evaluate(() => {
    const w = window as unknown as { __focusTrail__?: string[] };
    w.__focusTrail__ = [];
    const name = (t: unknown): string =>
      t instanceof HTMLElement
        ? `${t.tagName}${t.getAttribute('data-pkc-entry') ? '#' + t.getAttribute('data-pkc-entry') : ''}${t.getAttribute('data-pkc-region') ? '@' + t.getAttribute('data-pkc-region') : ''}`
        : String(t);
    document.addEventListener('focusin', (e) => w.__focusTrail__?.push('in:' + name(e.target)), true);
    document.addEventListener('keydown', (e) => w.__focusTrail__?.push('key:' + e.key), true);
  });
  /**
   * ⚠ **連打を切る** ── 直前に同じ行を押していると、この 1 打が「2 クリック」に
   * 数えられて**キーを押す前に入ってしまう**(1 稿目で実際に踏み、Enter が
   * 中のノートに当たって `detail` へ飛んだ)。既存 test と同じ作法。
   */
  await clickReal(page, noteSel);
  await clickReal(page, folderRow);
  // 空振り防止 ── **押す前はまだルートに居る**(入っていたら以降は別の主張になる)
  await expect(
    page.locator('[data-pkc-region="filer-breadcrumb"]'),
    'Enter を押す前に入ってしまっている',
  ).not.toContainText('はこ');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]')).toContainText('はこ');
  await expect(rows, 'フォルダの中身が 1 件でない(空振り)').toHaveCount(1);
  expect(
    await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return 'なし';
      if (!el.closest('[data-pkc-region="filer-table"]')) return '表の外';
      return el.tagName === 'TR' ? '行' : el.tagName;
    }),
    `入った先で焦点が行に乗らない。焦点の足跡: ${JSON.stringify(
      await page.evaluate(
        () => (window as unknown as { __focusTrail__?: string[] }).__focusTrail__ ?? [],
      ),
    )}`,
  ).toBe('行');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **上下キーの行送りと、Enter の「読む」**(user 裁定 2026-08-18)。
 *
 * 🔴 **unit では届かない層**をここで見る:
 * ① **実キーの ↑↓ が既定(画面のスクロール)を奪えているか** ── 奪い損ねると
 *    行は動かず版面だけ動く
 * ② **焦点が本当に行へ移るか**(happy-dom は焦点の移動を実装しきっていない)
 * ③ **設定 → 開く → 編集**が実ブラウザで繋がるか
 */
test('🔴 ↑↓ で行を送れて、Enter は読むところから始まる', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  for (let i = 0; i < 3; i += 1) {
    await createEntry(page, 'text');
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(3);
  const marked = page.locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-marked]');
  const focusedLid = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLElement
        ? (el.closest('[data-pkc-entry]')?.getAttribute('data-pkc-entry') ?? 'なし')
        : 'なし';
    });

  // ① 1 行目を押してから ↓ ── 焦点も印も動く
  await rows.nth(0).click();
  const first = await focusedLid();
  expect(first, 'クリックで行に焦点が入らない(空振り)').not.toBe('なし');
  await page.keyboard.press('ArrowDown');
  const second = await focusedLid();
  expect(second, '↓ で焦点が動かない').not.toBe(first);
  await expect(marked, '送った先が選ばれていない').toHaveCount(1);
  await expect(marked.first()).toHaveAttribute('data-pkc-entry', second);

  // ② Shift+↓ で積み上がる
  await page.keyboard.press('Shift+ArrowDown');
  await expect(marked, 'Shift+↓ で積み上がらない').toHaveCount(2);

  // ③ Enter は**読む**ところから(編集の欄は出ない)
  await page.keyboard.press('ArrowUp'); // 印を 1 件へ戻す
  await page.keyboard.press('Enter');
  /**
   * ⚠ 観測点は**本文の面の中の**保存の導線にする。2 度外した:
   * ① `editor-body` / `row-source` を数えた ── 既定の live 面では**編集中でも
   *    出ない**(原文の箱は押した行にだけ出る)ので否定側が**常に真**だった
   * ② 面へスコープせず `commit-edit` を数えた ── **追記欄にも同じ action の
   *    ボタンが在る**(`append-box.ts`)ので、編集していなくても 1 件あった
   * 🔑 CLAUDE.md §1「面(region)へスコープする」。
   */
  await expect(
    page.locator('[data-pkc-region="detail"] [data-pkc-action="commit-edit"]'),
    'Enter で編集に入ってしまった(既定は読む)',
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.activeElement?.closest('[data-pkc-region="detail"]') !== null,
    ),
    'Enter で本文の面へ焦点が移っていない',
  ).toBe(true);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **フォルダの表の ↑↓ / Enter / 探す欄からの ↓**(#1042 C2 → #813 段③)。
 * 「一覧」タブを外した(#813 段③)ので、かつて一覧タブの台だった話はここ(フォルダの表)で見る。
 * ついでに、Escape の 2 つの決着(段③ / 段①-③④)も同じ台で見る ──
 * 新しく起動すると 1.63 秒が積み上がる(`smoke-budget`)ので、**この台に乗る話は
 * 同じ起動に相乗りさせる**(残る予算は 2 起動ぶんしかない)。
 *
 * 🔴 **unit では届かない層**は上の「↑↓ で行を送れて…」と同じ ── 実キーが
 * 既定(スクロール)を奪えているか / 焦点が本当に行へ移るか。
 * ⚠ **段④⑤は、ここでしか実測できない**(Escape の判定は `contextMenuOpen` /
 * `viewMode` / `phase` の**実際の版面**を見て分岐するので、happy-dom の
 * 合成 event では「押した鍵が本当にブラウザの既定(検索・全画面解除)より
 * 先に消費されるか」までは確かめられない)。
 */
test('🔴 フォルダの表の ↑↓・Enter・探す欄からの ↓ と、Escape の 2 段決着 (#1042 / #813)', async ({ page, context }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  for (let i = 0; i < 3; i += 1) {
    await createEntry(page, 'text');
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(3);
  const focusedLid = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLElement
        ? (el.closest('[data-pkc-entry]')?.getAttribute('data-pkc-entry') ?? 'なし')
        : 'なし';
    });

  // ① 1 行目を押してから ↓ ── 焦点が隣の行へ動く
  await rows.nth(0).click();
  const first = await focusedLid();
  expect(first, 'クリックで行に焦点が入らない(空振り)').not.toBe('なし');
  await page.keyboard.press('ArrowDown');
  const second = await focusedLid();
  expect(second, 'フォルダの表で ↓ を押しても焦点が動かない').not.toBe(first);

  /**
   * ② Enter は**読む**ところから開く(編集には入らない)。
   *   ⚠ フォルダの表の Enter は本文へ焦点を移す(「開いて中を触る」場所なので)── かつて
   *   一覧タブは行に焦点を残していたが、一覧を外した(#813 段③)ので揃える必要は無い。
   */
  await page.keyboard.press('Enter');
  await expect(
    page.locator('[data-pkc-region="detail"] [data-pkc-action="commit-edit"]'),
    'Enter で編集に入ってしまった(既定は読む)',
  ).toHaveCount(0);
  await expect(
    page.locator(`[data-pkc-region="filer-table"] [data-pkc-entry="${second}"]`),
    'フォルダの表の Enter でそのノートが開いていない',
  ).toHaveAttribute('data-pkc-selected', '');

  /**
   * ③ 🔴 **絞り込みの欄で ↓ を押すと、先頭の行へ焦点が移る**(#1042 C2)。
   * ⚠ かつて一覧タブにしか無かった入口(#813 段③-a でフォルダへ移した)── 絞り込みながら
   * キーボードだけで行へ降りられることを見る。
   */
  const filter = page.locator('[data-pkc-field="entry-filter"]');
  await filter.focus();
  await page.keyboard.press('ArrowDown');
  const afterFilterDown = await focusedLid();
  await expect(rows.first()).toHaveAttribute('data-pkc-entry', afterFilterDown);

  /**
   * ④ 🔴 **何も編集していないとき、Escape はノートを閉じる**(#1042 段①③)。
   * ⚠ ②で開いたノート(`selectedLid`)がまだ開いたまま ── 面は無い
   *   (`viewMode === 'detail'`)ので `reading` が先に試される。
   * 🔑 観測点は**コレクションの面**(`collection-pane.smoke.spec.ts` と同じ)──
   *   何も選んでいないときだけ出る。
   */
  const collectionPane = page.locator('[data-pkc-field="collection-pane"]');
  await expect(collectionPane, '前提が崩れている(ノートが開いていない)').toBeHidden();
  await page.keyboard.press('Escape');
  await expect(collectionPane, 'Escape でノートが閉じていない').toBeVisible();

  /**
   * ⑤ 🔴 **面が在るときは、面が先に閉じてノートへ戻る**(#1042 followup 指摘 B)。
   * ノートを開き直し、面(システム)を出してから Escape を 2 回押す ──
   * 1 回目で面だけが閉じてノートが見え、2 回目でノートが閉じる。
   */
  await rows.first().click();
  await expect(collectionPane, '前提が崩れている(選び直せていない)').toBeHidden();
  await page.keyboard.press('Alt+3');
  const settingsPane = page.locator('[data-pkc-view-pane="settings"]');
  await expect(settingsPane, '前提が崩れている(システムの面が出ていない)').toBeVisible();

  await page.keyboard.press('Escape');
  await expect(settingsPane, '1 回目の Escape で面が閉じていない').toBeHidden();
  await expect(collectionPane, '1 回目の Escape でノートまで閉じた(1 段だけ閉じる、の破り)').toBeHidden();

  await page.keyboard.press('Escape');
  await expect(collectionPane, '2 回目の Escape でノートが閉じていない').toBeVisible();

  /**
   * ⑥ 🔴 **フォルダの表で Ctrl / Shift で選び足せる**(#1038 台帳③ 段 G、C13 /
   * Q6 裁定「A + 濃く」)。⚠ **unit では届かない層** ── `color-mix()` を実際に
   * 解決させた背景色を比べる(happy-dom は描画しないので `getComputedStyle` が
   * 何も言えない)。同じ起動に相乗りさせる(このファイル冒頭の注記どおり)。
   */
  await rows.first().click();
  const titleBefore = await page.locator('[data-pkc-field="detail-title"]').textContent();
  const bgOf = (loc: import('@playwright/test').Locator) =>
    loc.evaluate((el) => getComputedStyle(el).backgroundColor);
  const secondLid = await rows.nth(1).getAttribute('data-pkc-entry');
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  const secondRow = page.locator(`[data-pkc-region="filer-table"] [data-pkc-entry="${secondLid}"]`);
  await expect(secondRow, 'Ctrl クリックで印が付いていない').toHaveAttribute('data-pkc-marked', '');
  // ⚠ 選び足しただけでは中央が動かない(依頼文そのもの)
  await expect(
    page.locator('[data-pkc-field="detail-title"]'),
    '選び足しただけで中央のノートが切り替わった',
  ).toHaveText(titleBefore ?? '');
  const markedBg = await bgOf(secondRow);
  const unmarkedBg = await bgOf(rows.nth(2));
  expect(markedBg, '印の背景が印の無い行と同じ(見分けが付かない)').not.toBe(unmarkedBg);
  await rows.nth(2).hover();
  const hoverBg = await bgOf(rows.nth(2));
  expect(markedBg, '印の背景が hover の背景と同じ(見分けが付かない)').not.toBe(hoverBg);
  await page.mouse.move(0, 0); // hover を外す(以後の観測に残さない)

  // Shift クリックは表示順の範囲で採る(起点 = 直前に Ctrl で押した secondLid)
  await rows.nth(2).click({ modifiers: ['Shift'] });
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry][data-pkc-marked]'),
    'フォルダの表の範囲選択が正しい件数を選んでいない',
  ).toHaveCount(2);

  /**
   * ⑦ 🔴 **探した語が、探す欄の候補に残る**(#1172)── 同じ起動に相乗りさせる。
   * ⚠ 候補はブラウザ標準の `<datalist>`:**欄が `list` で本当に指しているか**は
   *   happy-dom では見えない(`el.list` を解決するのは実ブラウザだけ)。
   * 観測点は `el.list.options` ── 打っている途中では増えず、Enter で増え、
   * 読み直しても残り、設定の「検索した語の記録を消す」で空になる。
   */
  const listOptions = () =>
    page
      .locator('[data-pkc-field="entry-filter"]')
      .evaluate((el) => [...((el as HTMLInputElement).list?.options ?? [])].map((o) => o.value));
  const box = page.locator('[data-pkc-field="entry-filter"]');
  expect(await listOptions(), '前提が崩れている(記録が空でない)').toEqual([]);
  await box.fill('会議メモ');
  expect(await listOptions(), '打っている途中で候補に載った(確定前に憶えている)').toEqual([]);
  await box.press('Enter');
  expect(await listOptions(), 'Enter で確定したのに候補に載らない').toEqual(['会議メモ']);
  await box.fill('');
  await box.fill('議事');
  await clickBlank(page); // 欄を離れて確定する(blur)
  expect(await listOptions(), '欄を離れても憶えない / 新しい順でない').toEqual(['議事', '会議メモ']);

  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });
  expect(await listOptions(), '読み直したら候補が消えた(端末に残っていない)').toEqual([
    '議事',
    '会議メモ',
  ]);

  await page.keyboard.press('Alt+3');
  await expect(
    page.locator('[data-pkc-view-pane="settings"]'),
    '前提が崩れている(システムの面が出ていない)',
  ).toBeVisible();
  await clickReal(page, '[data-pkc-action="clear-search-history"]');
  expect(await listOptions(), '設定の「検索した語の記録を消す」を押しても候補が残っている').toEqual([]);

  /**
   * ⑧ 🔴 **探す欄に `>` を打つと、一覧が操作に替わり、押すと効く**(#274 段①。姿 = D)
   * ── 同じ起動に相乗りさせる(起動は増やさない)。
   * ⚠ unit は描画しないので、**行が実際に収まって見えるか**(横にはみ出さない)・
   *   **実マウスで押して効くか**・**欄を離れた(change)ときに記録へ積まれないか**は
   *   ここでしか見えない。
   * 🔑 ⑦ の直後なので記録は空 ── `>` の字が積まれれば `listOptions()` が動く。
   */
  const hostOfNotes = page.locator('[data-pkc-region="browse-host"]');
  const cmdList = page.locator('[data-pkc-region="command-list"]');
  await expect(cmdList, '前提が崩れている(打つ前から操作の一覧が出ている)').toBeHidden();
  await box.fill('>ノートを作る');
  await clickBlank(page); // 欄を離れて確定する(change)
  await expect(cmdList, '`>` を打っても操作の一覧が出ない').toBeVisible();
  await expect(hostOfNotes, '操作の一覧とノートの一覧が同時に出ている').toBeHidden();
  expect(await listOptions(), '`>` で始まる字が検索語として憶えられた').toEqual([]);
  /**
   * 🔴 **`>` の間は、タブ・並び順・作る帯が出ない**(#1206 D2)。⚠ 直す前は 3 つとも残り、
   * タブを押すと色だけ動いて一覧は操作のままだった(壊れたと読む)。**実ブラウザで見えているか**
   * を見る(`hidden` が CSS の `display` に負けていないこと)。
   */
  await expect(page.locator('[data-pkc-region="browse-tabs"]'), '`>` の間もタブが見えている').toBeHidden();
  await expect(page.locator('[data-pkc-field="entry-sort"]'), '`>` の間も並び順が見えている').toBeHidden();
  await expect(page.locator('[data-pkc-region="create-bar"]'), '`>` の間も作る帯が見えている').toBeHidden();
  await expect(box, '探す欄まで隠れた').toBeVisible();

  await box.fill('>集計');
  const queryRow = cmdList.locator('[data-pkc-command="view-query"]');
  await expect(queryRow, '絞った行が出ていない').toBeVisible();
  /**
   * 🔴 **行へ `↓` で降りて `Esc` ── 探す欄へ焦点が戻るだけ**(#1206 D4)。⚠ 直す前は
   * **閉じる操作へ落ちて、開いている面が閉じた**。観測点は開いている面(システム)が残ること
   * と、`>` の字が残ること。
   */
  const settingsStill = page.locator('[data-pkc-view-pane="settings"]');
  await expect(settingsStill, '前提が崩れている(システムの面が出ていない)').toBeVisible();
  await box.press('ArrowDown');
  await expect(
    page.locator('[data-pkc-region="command-list"] [data-pkc-field="command-row"]:focus'),
    '`↓` で行へ降りていない(前提)',
  ).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(box, '行の上の Esc で探す欄へ焦点が戻らない').toBeFocused();
  await expect(box, '`>` の字が消えた').toHaveValue('>集計');
  await expect(settingsStill, '行の上の Esc で開いている面が閉じた').toBeVisible();
  expect(
    await cmdList.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    '操作の一覧が横にはみ出している',
  ).toBe(true);
  await clickReal(page, '[data-pkc-region="command-list"] [data-pkc-command="view-query"]');
  await expect(
    page.locator('[data-pkc-view-pane="query"]'),
    '行を押したのに操作が効いていない',
  ).toBeVisible();
  await expect(box, '実行したのに `>` が欄に残っている').toHaveValue('');
  await expect(cmdList, '実行したのに操作の一覧が残っている').toBeHidden();
  await expect(hostOfNotes, 'ノートの一覧が戻っていない').toBeVisible();
  // 🔴 #1206 D2 の対照群: 実行して `>` が消えたら、タブ・並び順・作る帯も戻る
  await expect(page.locator('[data-pkc-region="browse-tabs"]'), '`>` が消えてもタブが戻らない').toBeVisible();
  await expect(page.locator('[data-pkc-field="entry-sort"]'), '`>` が消えても並び順が戻らない').toBeVisible();
  await expect(page.locator('[data-pkc-region="create-bar"]'), '`>` が消えても作る帯が戻らない').toBeVisible();

  /**
   * 🔴 **`>` だけを打つと、いま実行した操作が「最近使った操作」として先頭に出る**(#274)。
   * ⚠ 見るのは**画面の見え方**:見出しが**控えめな字の規則**(`--muted` / 11px)を実際に受けて
   * いること ── `data-pkc-field` を付けただけで CSS に受け皿が無いと、見出しは行と同じ字で
   * 並び、どこまでが節か読めない(属性の検査は「付けた」しか言わない)。
   * 同じ起動の続き(⑧ で `view-query` を実行した直後なので、記録は 1 件)。
   */
  const recentHeading = cmdList.locator('[data-pkc-field="command-recent-heading"]');
  await box.fill('>');
  await expect(cmdList).toBeVisible();
  await expect(recentHeading, '`>` だけなのに「最近使った操作」の見出しが出ない').toHaveCount(1);
  await expect(recentHeading).toHaveText('最近使った操作');
  await expect(
    cmdList.locator('[data-pkc-field="command-row"]').first(),
    '実行した操作が先頭に出ていない',
  ).toHaveAttribute('data-pkc-command', 'view-query');
  const styled = await recentHeading.evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--muted)';
    el.parentElement!.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    const cs = getComputedStyle(el);
    return { color: cs.color, muted, size: cs.fontSize };
  });
  expect(styled.color, '見出しが控えめな字(--muted)で描かれていない').toBe(styled.muted);
  expect(styled.size, '見出しの字の大きさが規則どおりでない').toBe('11px');
  expect(
    await cmdList.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    '節を足したら一覧が横にはみ出した',
  ).toBe(true);
  // 名前を 1 字でも打ったら、いつもの絞り込みだけ
  await box.fill('>集');
  await expect(recentHeading, '打ち始めたのに見出しが残っている').toHaveCount(0);

  /**
   * 🔴 **左の `>` の一覧からも「マニュアルを別のウィンドウで開く」が押せて、別のウィンドウが開く**(#1452 案 1)。
   * ⚠ ヘルプの面を開いていない起動の続き(ボタンを撃つ形では届かない)。
   */
  await box.fill('>マニュアル');
  const manualRow = cmdList.locator('[data-pkc-command="open-manual-window"]');
  await expect(manualRow, '左の `>` の一覧に「マニュアルを別のウィンドウで開く」が出ない').toBeVisible();
  const manualPopup = context.waitForEvent('page');
  await clickReal(page, '[data-pkc-region="command-list"] [data-pkc-command="open-manual-window"]');
  const manualWin = await manualPopup;
  await manualWin.waitForURL((u) => /\/manual\.html$/u.test(u.pathname));
  await expect(manualWin.locator('[data-pkc-field="manual-window-head"]')).toContainText('マニュアル — PKC3');
  await manualWin.close();
  await page.bringToFront();
  await box.fill('');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **行の上半分に落とすと、その行の前へ並べ替わる**(#215)。
 * ⚠ unit は行の**中の座標**(上半分 / 下半分)を持てない ── 実 HTML5 D&D の
 *   `clientY` と `getBoundingClientRect` が本物で一致するかは、ここでしか見えない。
 * ⚠ 題名ではなく **lid の並び**で見る(既定の編集の道具では題名を打てない回がある)。
 */
test('🔴 行を別の行の上半分に落とすと、その行の前へ並べ替わる (#215)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  for (let i = 0; i < 3; i += 1) {
    await createEntry(page, 'text');
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(3);
  const before = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-pkc-entry')));
  const box = await rows.nth(0).boundingBox();
  expect(box, '1 行目に大きさが無い').not.toBeNull();
  // 3 行目を掴んで、1 行目の**上端から 2px** へ落とす(= 上半分)
  await page.dragAndDrop(
    '[data-pkc-region="filer-table"] tbody tr:nth-child(3)',
    '[data-pkc-region="filer-table"] tbody tr:nth-child(1)',
    { targetPosition: { x: Math.round(box!.width / 2), y: 2 } },
  );
  // ① アプリ自身の合図を先に待つ(掴み損ねと並べ替えの不具合を見分ける)
  await expect(page.locator('[data-pkc-region="status"]'), '並べ替えの合図が出ない').toContainText(
    '1 件を並べ替えました',
  );
  // ② 並びが「3 行目 → 1 行目 → 2 行目」になっている
  const after = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-pkc-entry')));
  expect(after, '前へ動いていない').toEqual([before[2], before[0], before[1]]);
  // ③ 中へ入っていない(行数は 3 のまま)
  await expect(rows).toHaveCount(3);

  /**
   * 🔴 **左の列の並び順**(台帳 #1852 束 C1)── 同じ起動に相乗りさせる(起動は増やさない)。
   * ① 種類順は種類のボタンと同じ順(ノート → … → フォルダ)で、同じ種類の中は自分で並べた順
   * ② ⇅ で向きが逆になる(種類だけが逆。種類の中は自分で並べた順のまま)/ 「自分で並べた順」では押せない
   * ③ 最近開いた順は、行を開いてもその場では動かず、絞り込みを変えると並べ直す
   * ④ 再読み込みしても並び順と向きが残る
   */
  await createEntry(page, 'folder');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(rows).toHaveCount(4);
  const rowInfo = () =>
    rows.evaluateAll((els) =>
      els.map((e) => ({ lid: e.getAttribute('data-pkc-entry'), kind: e.getAttribute('data-pkc-archetype') })),
    );
  const manual = await rowInfo();
  const textsInManual = manual.filter((r) => r.kind === 'text').map((r) => r.lid);
  const sortSel = page.locator('[data-pkc-field="entry-sort"]');
  const reverseBtn = page.locator('[data-pkc-field="entry-sort-reverse"]');
  await expect(reverseBtn, '「自分で並べた順」なのに ⇅ が押せる').toBeDisabled();
  await sortSel.selectOption('archetype');
  await expect(reverseBtn, '種類順にしても ⇅ が押せない').toBeEnabled();
  const byKind = await rowInfo();
  expect(
    byKind.map((r) => r.kind),
    '種類順がノート → フォルダの順でない',
  ).toEqual(['text', 'text', 'text', 'folder']);
  expect(
    byKind.filter((r) => r.kind === 'text').map((r) => r.lid),
    '同じ種類の中が自分で並べた順でない',
  ).toEqual(textsInManual);
  await clickReal(page, '[data-pkc-field="entry-sort-reverse"]');
  await expect
    .poll(async () => (await rowInfo()).map((r) => r.kind), { message: '⇅ を押しても向きが逆にならない' })
    .toEqual(['folder', 'text', 'text', 'text']);
  expect(
    (await rowInfo()).filter((r) => r.kind === 'text').map((r) => r.lid),
    '向きを逆にしたら種類の中まで逆になった',
  ).toEqual(textsInManual);

  // ③ 最近開いた順
  await sortSel.selectOption('opened');
  const shown0 = (await rowInfo()).map((r) => r.lid);
  const target = shown0[shown0.length - 1]!;
  await rows.nth(shown0.length - 1).click();
  await expect(page.locator('[data-pkc-field="inspector-title"]'), '前提: 行を開いた').toBeVisible();
  expect((await rowInfo()).map((r) => r.lid), '開いたその場で行が動いた').toEqual(shown0);
  const filterBox = page.locator('[data-pkc-field="entry-filter"]');
  await filterBox.fill('zz-none');
  await clickBlank(page);
  await filterBox.fill('');
  await clickBlank(page);
  await expect
    .poll(async () => (await rowInfo())[0]?.lid, { message: '絞り込みを変えても最近開いたノートが先頭に来ない' })
    .toBe(target);

  // ④ 再読み込み
  await sortSel.selectOption('archetype');
  await clickReal(page, '[data-pkc-field="entry-sort-reverse"]');
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });
  await expect(sortSel, '再読み込みで並び順が戻った').toHaveValue('archetype');
  await expect
    .poll(async () => (await rowInfo())[0]?.kind, { message: '再読み込みで向きが戻った' })
    .toBe('folder');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 設定を入れると、Enter がそのまま編集に入る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  // ⚠ **goto の前に**仕込む(設定は面を組む前に読まれる)
  await page.addInitScript(() => {
    try {
      globalThis.localStorage.setItem('pkc3.open-in-edit', '1');
    } catch {
      /* sandbox の frame ── アプリの設定とは無関係 */
    }
  });
  await gotoApp(page);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  await expect(rows).toHaveCount(1);

  await rows.nth(0).click();
  await page.keyboard.press('Enter');
  // ⚠ **本文が届いてから**編集に入る(その場では入らない)ので、待って見る
  await expect(
    page.locator('[data-pkc-region="detail"] [data-pkc-action="commit-edit"]'),
    '設定を入れても編集に入らない',
  ).toHaveCount(1);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
