import { test, expect } from '@playwright/test';
import { clickInspectorMoreItem, clickReal, collectPageErrors, createEntry, gotoApp, openExportMenu, clickExportMenuItem, openCollectionMore, expectStdBar } from './helpers';

/**
 * 🔴 **何も選んでいない = コレクションを選んでいる**(#1017 段④a)。
 *
 * `docs/development/ui-total-design-2026-09.md` §3.1 / §4.3 の裁定
 * (user 裁定 2026-09-20 6 巡目「コレクションの操作は右の列に出す」)の実体。
 *
 * ## unit(happy-dom)では届かない層(ここで見る分だけ)
 *
 * - **実物の器の組み替え**(shape が `empty` ⇄ `entry` を跨ぐ)が、実 DOM で
 *   本当に押せる形のまま切り替わるか(`tests/adapter/collection-pane.test.ts` は
 *   同じ主張を happy-dom で見ているが、**実際に画面へ描かれて押せる**ことまでは
 *   保証しない)
 * - **押した結果が例外を出さずに終わる**(`export-structure` の 0 件時の枝)
 * - 🔴 **「整理案を適用」の `hidden` 付け外しが実ブラウザで本当に効くか**
 *   (#1017 段④b。「構成をコピー」の隣へ移した ── happy-dom は `hidden` の
 *   描画反映までは保証しない)
 *
 * 🔴 **戻り道が画面に無い**(#1032)── ノートを 1 件でも選ぶと、その選択を外す口が
 *   1 つも無い(「選択を解除」が外すのは選択した行だけで、開いているノートには
 *   触らない)。⑤ が「消す」で戻っているのはそのためで、**それ以外の道は
 *   読み込み直すことだけ**である(`tests/smoke/helpers.ts` の `gotoCollectionPane`)。
 *
 * ⚠ **やらなかったこと**: 「構成をコピー」の**成功**(clipboard に非 0 件の内容が
 *   入る)経路は、この spec では見ていない ── そのためには「ノートが 1 件以上
 *   在るのに、何も選んでいない」状態が要るが、実際の UI にはそこへ至る単純な
 *   動線が無い(作成は必ず選択する / 取り込みも最後の 1 件を開く / 削除は
 *   残りが 1 件でも見えていればそちらが後継として選ばれる)。無理に
 *   `toggle-kind-filter` で絞って作ると、この spec 本来の主張(コレクション面の
 *   出し入れ)から離れた前提を増やすので見送った。
 */
test('🔴 何も選んでいないときの右の列に、コレクションの件数と書き出しが出る', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  const pane = page.locator('[data-pkc-field="collection-pane"]');
  await expect(pane, '何も選んでいないときの面が無い').toBeVisible();
  // 🔴 「書き出す ▾」「バックアップ」「⋯」は 1 段のバー(#2177 段 2。直す前は縦に 3 段)── 狭いときはバックアップから「⋯」へ
  await expectStdBar(page, '[data-pkc-field="collection-commands"]', 'コレクションのバー');

  // ① 件数(0 件から始まる ── entryMetas を worker を叩かずに数えるだけ)
  const info = pane.locator('[data-pkc-field="collection-info"]');
  await expect(info).toContainText('ノート 0 件');
  await expect(info).toContainText('添付 0 件');
  await expect(info).toContainText('フォルダ 0 件');

  // ② 4 つの書き出しが、実際に見えて押せる形で在る(畳まれていない)
  //    ⚠ 見える説明(`title` の 1 行)まで見る ── 押した後どうなるか読めること
  // 🔴 2026-11-03(#1029 / #501): 書き出し系は「書き出す ▾」1 つに畳んだ ── 実マウスで開き、一覧の項目と説明を見る
  const actions = ['export-html', 'export-site', 'export-portable', 'export-pkc2-html', 'export-markdown'];
  await expect(
    pane.locator('[data-pkc-action="open-collection-export-menu"]'),
    '「書き出す ▾」が見えていない',
  ).toBeVisible();
  const menu = await openExportMenu(page, 'collection');
  for (const action of actions) {
    const item = menu.locator(`[data-pkc-action="${action}"]`);
    await expect(item, `${action} が一覧に無い`).toBeVisible();
    await expect(item, `${action} の説明が無い`).toHaveAttribute('data-pkc-hint', /.+/);
  }
  // 🔴 #2000 段 2: 端末間の同期は既定オフ ── 「差分を書き出す」は一覧に出ない(入口が無い)
  await expect(menu.locator('[data-pkc-action^="export-sync-diff"]'), '同期がオフなのに「差分を書き出す」が一覧に出ている').toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="context-menu"]'), 'Esc で一覧が閉じない').toHaveCount(0);
  await expect(
    page.locator('[data-pkc-action="open-collection-export-menu"]'),
    'Esc の後、焦点が「書き出す ▾」へ戻らない',
  ).toBeFocused();
  await expect(pane.locator('details'), '畳まれている').toHaveCount(0);

  /**
   * 🔴 **「整理案を適用」は貼り付け欄が押したときだけ出る**(#1017 段④b)。
   *
   * 🔑 **新しい起動は足さない** ── この spec が既に持っている「何も選んでいない」
   *   状態(起動直後)を使う(smoke-budget)。実データでの「当てると本当に移る」は
   *   `tests/adapter/plan-apply.test.ts`(unit)が見る ── ここでは
   *   **実ブラウザでしか確かめられない層**(`hidden` の付け外しが実際に効くか /
   *   `<details>` を使っていないか)だけを見る。
   */
  // 🔴 #2001 段 1: 根に見えるのは「書き出す ▾」「バックアップ」「その他」(⋯)。整理の 2 つは「その他」の一覧の中
  // 🔴 #2177 段 2: 3 つは 1 段のバー ── 右の列が狭い幅では「バックアップ」が「その他」の一覧の先頭へ回る(押すと元のボタン)。
  //   ⚠ どちらの形でも「根から 1 回で届く」ことを見る(見えていない + 一覧にも無い、は落ちる)
  const backup = pane.locator('[data-pkc-action="export-archive"]');
  const backupTucked = await backup.evaluate((e) => e.closest('[data-pkc-overflow]') !== null);
  if (!backupTucked) await expect(backup, '「バックアップ」が根に見えていない').toBeVisible();
  await expect(pane.locator('[data-pkc-action="open-collection-more"]'), '「その他」が見えていない').toBeVisible();
  await expect(pane.locator('[data-pkc-action="toggle-plan-apply"]'), '整理案を適用が一覧に入らず平置きのまま').toBeHidden();
  const moreMenu = await openCollectionMore(page);
  if (backupTucked)
    await expect(
      moreMenu.locator('[data-pkc-action="click-bar-item"]').filter({ hasText: 'バックアップ' }),
      '引っ込めた「バックアップ」が「その他」の一覧に無い',
    ).toBeVisible();
  await expect(moreMenu.locator('[data-pkc-action="toggle-plan-apply"]'), '「整理案を適用」が一覧に無い').toBeVisible();
  await expect(moreMenu.locator('[data-pkc-action="export-structure"]'), '「構成をコピー」が一覧に無い').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-action="open-collection-more"]'), 'Esc の後、焦点が「その他 ▾」へ戻らない').toBeFocused();
  const planBox = pane.locator('[data-pkc-field="plan-apply-box"]');
  await expect(planBox, '貼り付け欄が既定で隠れていない').toBeHidden();
  await openCollectionMore(page);
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="toggle-plan-apply"]');
  await expect(planBox, '押しても貼り付け欄が開かない').toBeVisible();
  const planInput = page.locator('[data-pkc-field="plan-input"]');
  await expect(planInput, '整理案の貼り付け欄が見えていない').toBeVisible();
  // 🔑 一覧が閉じて焦点がボタンへ戻る処理と競わず、焦点は貼り付け欄に入っている(実ブラウザで ── 着地前レビュー)
  await expect(planInput, '開いたのに焦点が貼り付け欄に無い').toBeFocused();
  const planApplyBtn = page.locator('[data-pkc-field="plan-apply"]');
  await expect(planApplyBtn, '貼る前から押せる(dead click)').toBeDisabled();

  // 🔴 #2000 段 2: 設定をオンにした端末(画面の設定は `pkc3.sync`)── 描き直しが起きると「書き出す ▾」に「差分を書き出す」が出る。
  //    新しい起動は足さない(この空の状態で実際の書き出し → ダウンロードまで通す)。⚠ 戻す(最後にオフへ)
  await page.evaluate(() => localStorage.setItem('pkc3.sync', '1'));

  // ③ 押した結果を観測する(0 件のときの断り)── 例外を出さずに終わる
  await openCollectionMore(page);
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="export-structure"]');

  const syncMenu = await openExportMenu(page, 'collection');
  await expect(syncMenu.locator('[data-pkc-action="export-sync-diff"]'), 'オンなのに「差分を書き出す」が一覧に無い').toBeVisible();
  await expect(syncMenu.locator('[data-pkc-action="export-sync-diff-all"]'), 'オンなのに「差分を書き出す(全件)」が一覧に無い').toBeVisible();
  const syncDl = page.waitForEvent('download');
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="export-sync-diff-all"]');
  const diffFile = await syncDl;
  expect(diffFile.suggestedFilename(), '差分ファイルの名前(二重拡張子)になっていない').toMatch(/\.pkc3-diff\.zip$/);
  const diffChunks: Buffer[] = [];
  for await (const c of await diffFile.createReadStream()) diffChunks.push(Buffer.from(c));
  const diffBytes = Buffer.concat(diffChunks);
  expect(diffBytes.subarray(0, 2).toString('latin1'), 'zip になっていない').toBe('PK');
  expect(diffBytes.toString('latin1'), '差分ファイルの概要(format)が入っていない').toContain('pkc3-diff');
  await page.evaluate(() => localStorage.setItem('pkc3.sync', '0'));

  /**
   * 🔴 #1416: 「PKC2 の HTML で書き出す」── 元にする PKC2 の HTML を選ぶと、データを入れ替えた HTML が落ちる。
   * 新しい起動は足さない(この空の状態で、実際のファイル選択 → ダウンロードまで通す)。
   */
  const shell =
    '<!doctype html><html data-pkc-schema="1"><head><title>PKC2</title></head><body>' +
    '<script id="pkc-meta" type="application/json">{}</script>' +
    '<script id="pkc-data" type="application/json">{"old":true}</script></body></html>';
  const chooser = page.waitForEvent('filechooser');
  await clickExportMenuItem(page, 'export-pkc2-html');
  const dl = page.waitForEvent('download');
  await (await chooser).setFiles([{ name: 'pkc2.html', mimeType: 'text/html', buffer: Buffer.from(shell, 'utf-8') }]);
  const got = await dl;
  expect(got.suggestedFilename(), 'PKC2 の HTML の名前になっていない').toMatch(/^pkc2-.*\.html$/);
  const stream = await got.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  const out = Buffer.concat(chunks).toString('utf-8');
  expect(out, 'データが入れ替わっていない').not.toContain('{"old":true}');
  expect(out, 'PKC2 のデータの形になっていない').toContain('"container"');

  // ④ ノートを 1 件選ぶと、右の列がそのノートの情報に変わる(双方向の片側)
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(pane, '選んだのにコレクション面が残っている').toHaveCount(0);
  await expect(page.locator('[data-pkc-field="inspector-title"]')).toBeVisible();

  /**
   * ⑤ 🔴 **一覧の「何も無い所」を押すと、コレクションへ戻る**(#1032)。
   *
   * ⚠ 直す前は、ノートを 1 件でも選ぶと**戻り道が画面に 1 つも無かった**
   *   (「選択を解除」が外すのは印だけで、開いているノートには触らない)。
   * 🔑 **新しい起動は足さない** ── ④ で作ったこのノートをそのまま使う。
   * ⚠ unit(`tests/adapter/deselect-entry.test.ts`)は happy-dom で同じ主張を
   *   見るが、**実際に器の余白が押せる**(行に覆われていない)ことは見ていない。
   */
  const host = page.locator('[data-pkc-region="browse-host"]');
  await expect(host, '左の列の器が出ていない').toBeVisible();
  const box = (await host.boundingBox())!;
  /**
   * ⚠ **押すのは器の下のほうの余白** ── 行も帯も上から積まれるので、そこは
   *   何も無い。🔴 1 稿目は `filer-table` の下端を押していたが、**表は中身の
   *   高さしか無い**(実測:表 53px / その下 126px)ので、押していたのは
   *   **最後の行の中**だった ── この spec が落ちて実装の器ごと直した
   *   (CLAUDE.md §2「経路が一度も通っていない」)。
   * ⚠ 何も無いことを**この場で確かめる**(押し所の上だと、この検査は
   *   「戻らない」ではなく「別の物が効いた」を見てしまう)。
   */
  const x = box.x + box.width / 2;
  const y = box.y + box.height - 8;
  const under = await page.evaluate(
    ([px, py]) => {
      const el = document.elementFromPoint(px as number, py as number);
      return el?.closest('[data-pkc-action]') === null ? 'blank' : 'action';
    },
    [x, y],
  );
  expect(under, '押そうとした所に押し所が在る(前提が崩れている)').toBe('blank');
  await page.mouse.click(x, y);
  await expect(
    page.locator('[data-pkc-field="collection-pane"]'),
    '一覧の何も無い所を押してもコレクションへ戻らない',
  ).toBeVisible();

  // ⑥ 消しても戻る(双方向のもう片側 ── 後継が無いときの経路)
  await clickReal(page, '[data-pkc-region="filer-table"] tbody tr');
  await expect(page.locator('[data-pkc-field="inspector-title"]')).toBeVisible();
  await clickInspectorMoreItem(page, 'delete-entry');
  await expect(
    page.locator('[data-pkc-field="collection-pane"]'),
    'コレクション面へ戻っていない',
  ).toBeVisible();

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
