import { test, expect, type Page } from '@playwright/test';
import {
  gotoApp,
  clickReal,
  createEntry,
  collectPageErrors,
  useSplitEditor,
  recordStoreOps,
  resetStoreOps,
  waitForStoreOp,
  clickBarMoreItem,
} from './helpers';

/**
 * 🔴 **索引に「載った」ことを見る**(#759、2026-09-08)。
 *
 * ⚠ `waitForStoreOp(page, 'snippetScan', 1)` が言えるのは
 *   「**走査が 1 本返ってきた**」だけである ── その 1 本が
 *   **この雛形を保存する前の列**を読んでいた回があり、フル smoke が 2 度落ちた
 *   (短縮語が索引に無いまま `Tab` を押していた)。
 *   🔑 CLAUDE.md §4「観測点が『放っておいても変わる』なら、変化は届いた証拠にならない」。
 *
 * 🔑 だから**一覧を開いて、短縮語が出るまで**待つ ── これは user が見るのと
 *   同じ面である(`title(abbr)` の形で出る)。
 * ⚠ 一覧は**開いた時点の索引を握る**(`binder.ts` の `insert-snippet` に明記)ので、
 *   開きっぱなしで待っても更新されない ── **毎回開き直す**。
 * ⚠ 製品側の穴は別に直してある(`store-effects.ts` の `scanAfterWrites` ──
 *   待っている走査の後ろに書込が積まれたら、もう 1 本走らせる)。
 *   ここはその**上流に残る「まだ届いていない」窓**を閉じるための待ちである。
 */
async function waitForSnippetIndexed(page: Page, abbr: string): Promise<void> {
  const rows = page.locator('[data-pkc-field="pick-snippet"]');
  await expect(async () => {
    await clickBarMoreItem(page, '[data-pkc-action="insert-snippet"]');
    await expect(rows.first()).toBeVisible();
    const hit = await rows.filter({ hasText: abbr }).count();
    await page.keyboard.press('Escape');
    await expect(rows.first()).toBeHidden();
    expect(hit, `雛形(${abbr})がまだ索引に載っていない`).toBeGreaterThan(0);
  }).toPass({ timeout: 15_000 });
}

test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

/**
 * 🔴 **雛形を短縮語 + `Tab` で挿す**(#196 / B-2)。
 *
 * 🔴 **unit では原理的に届かない層が 2 つ**:
 * ① **本物の `Tab`** ── textarea の `Tab` は既定で焦点移動なので、こちらが握らない
 *    回に**本当に焦点が動く**かは実ブラウザでしか見られない。⚠ 常に握る実装は
 *    unit では緑のまま(`defaultPrevented` を見る test は書けるが、実際に焦点が
 *    どこへ行くかは happy-dom では決まらない)
 * ② **雛形が worker 越しに届くか** ── unit は fake の `snippetScan` を差すので、
 *    SQL と protocol の往復は 1 度も通らない(CLAUDE.md §2)
 */
test('🔴 雛形を作って、短縮語 + Tab で本文に挿せる (#196)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  // ⚠ 仕掛けは goto の**前**(init script)
  await recordStoreOps(page);
  await gotoApp(page);

  // ① 雛形を 1 件作る(⚠ user と同じ手順 ── 種類を選んでから本体を押す)
  await createEntry(page, 'snippet');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await expect(ta, '雛形が編集の形で開いていない').toBeVisible();
  await ta.fill('---\nabbr: addr\n---\n〒100-0000 ${宛名} 様');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  // ② 普通のノートを作って、短縮語を打つ
  /**
   * 🔴 **雛形が届くのを待つ**(2026-09-05)。⚠ **待ちを伸ばしたのではない** ──
   *   走査が書込の後ろで走るようになったので、届くのは「編集を開いた瞬間」ではなく
   *   **並んでいる書込が着地した後**になった(実測 36ms)。ここで待たないと、
   *   `Tab` を**一覧が空のうちに**押すことになり、以後は何も起きない
   *   (`Tab` は撃ち直しが無い ── 押した 1 回で決まる)。
   * 🔑 **回数を当てない** ── 直前で記録を捨てて「この後 1 回」を待つ
   *   (ここで走るのは、いま開いた編集ぶんの 1 本である)。
   */
  await resetStoreOps(page);
  await createEntry(page, 'text');
  await waitForStoreOp(page, 'snippetScan', 1);
  await waitForSnippetIndexed(page, 'addr');
  await ta.fill('addr');
  // ⚠ 末尾へカーソルを置く(短縮語は**カーソルの手前**で当たる)
  await ta.press('End');
  await ta.press('Tab');

  // ③ 🔴 本文に入り、埋める印が**選ばれている**
  await expect(ta, '雛形が挿さっていない').toHaveValue('〒100-0000 ${宛名} 様');
  const sel = await ta.evaluate((el) => {
    const t = el as HTMLTextAreaElement;
    return t.value.slice(t.selectionStart, t.selectionEnd);
  });
  expect(sel, '埋める印が選ばれていない(打っても置き換わらない)').toBe('${宛名}');

  // ④ 打てば置き換わる(印ごと)
  await page.keyboard.type('山田');
  await expect(ta).toHaveValue('〒100-0000 山田 様');

  // ⑤ 🔴 保存しても残る(画面だけ変わって本文が元のまま、を作らない)
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '保存した本文に雛形が残っていない').toHaveValue('〒100-0000 山田 様');

  /**
   * 🔴 **作成の ▼ の「テンプレートから作る…」で、中身の入ったノートが編集の状態で開く**(#1645 項目 4)。
   * ⚠ 新しく起動せず、この道中に足す。上で作った雛形(`addr`)をテンプレートとして選ぶ。
   */
  await clickReal(page, '[data-pkc-action="commit-edit"]'); // 編集中は作成の ▼ が使えない
  await clickReal(page, '[data-pkc-field="create-pick"]');
  await clickReal(page, '[data-pkc-region="create-menu"] [data-pkc-action="create-from-template"]');
  const tplRows = page.locator('[data-pkc-field="pick-template-note"]');
  await expect(tplRows.first(), 'テンプレートの一覧が出ない').toBeVisible();
  await expect(tplRows.filter({ hasText: 'addr' }), '雛形が一覧に出ていない').toHaveCount(1);
  await tplRows.filter({ hasText: 'addr' }).click();
  const taT = page.locator('[data-pkc-field="editor-body"]');
  await expect(taT, '選んでも編集の状態でノートが開かない').toBeVisible();
  await expect(taT, '選んだテンプレートの中身が入っていない').toHaveValue(/〒100-0000/);

  /**
   * 🔴 **v4.0 実践サンプル「アイデア整理ボード」を選ぶと、無限キャンバスで付箋 4 枚と線 3 本が出て、線のエラーが 0 件**(v4.0 仕上げ PR-D)。
   * ⚠ 線の from= / to= が付箋の名前を指しているかは、描いた画面でしか分からない(断りは `place-board.ts` が出す)。
   * ⚠ 新しく起動せず、この道中に足す(smoke の起動の予算)。
   */
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await clickReal(page, '[data-pkc-field="create-pick"]');
  await clickReal(page, '[data-pkc-region="create-menu"] [data-pkc-action="create-from-template"]');
  await expect(tplRows.first(), 'テンプレートの一覧が出ない').toBeVisible();
  // 自分のテンプレート(addr)1 件 + 記録 3 本 + 実践サンプル 6 種
  // ⚠ v4.2 PR-5(#2123)で「表とグラフのスターター」が増えて 6 種になった ── 件数だけでなく在籍も見る
  await expect(tplRows).toHaveCount(10);
  await expect(tplRows.filter({ hasText: '表とグラフのスターター' }), 'v4.2 のスターターが一覧に無い').toHaveCount(1);
  await tplRows.filter({ hasText: 'アイデア整理ボード' }).click();
  await expect(taT).toHaveValue(/^---\nlayout: canvas\n---\n/);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  const detail = page.locator('[data-pkc-region="detail"]');
  await expect(detail.locator('[data-pkc-field="canvas-viewport"]'), '無限キャンバスで開かない').toBeVisible({ timeout: 10000 });
  await expect(detail.locator('.pkc-format-block.pkc-place')).toHaveCount(4);
  await expect(detail.locator('[data-pkc-field="place-lines"] path[data-pkc-line-from]')).toHaveCount(3);
  await expect(detail.locator('[data-pkc-line-missing]'), '線が引けない断りが出ている').toHaveCount(0);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **当たらない `Tab` は焦点を移す**(#196 / B-2)。
 *
 * ⚠ これが**実ブラウザでしか見られない主張**である ── 「握らなかった」ことは
 *   unit でも見られるが、**その結果どこへ行くか**は既定動作なのでブラウザが決める。
 * ⚠ ここを壊すと、キーボードだけで使う人が**編集欄から出られなくなる**。
 */
test('🔴 短縮語が当たらない Tab は、これまでどおり次へ移る (#196)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.fill('ふつうの文');
  await ta.press('End');
  await ta.press('Tab');

  await expect(ta, '本文が書き替わっている').toHaveValue('ふつうの文');
  const stillHere = await ta.evaluate((el) => document.activeElement === el);
  expect(stillHere, 'Tab を握ったまま(編集欄から出られない)').toBe(false);

  /**
   * 🔴 **リストの行の `Tab` は字下げ**(#1166)── 同じ道中に足す(起動は増やさない)。
   * ⚠ 握るのは**リストの行 / 複数行の選択だけ**。握ったら**取り消し(Ctrl+Z)で 1 回で
   *   戻る**こと ── `ta.value =` の代入だと履歴が切れる(実ブラウザでしか見えない)。
   */
  await ta.focus();
  await ta.fill('- 牛乳\n- パン');
  await ta.press('Control+End');
  await ta.press('Tab');
  await expect(ta, 'リストの行の Tab で字下げされていない').toHaveValue('- 牛乳\n  - パン');
  expect(
    await ta.evaluate((el) => document.activeElement === el),
    'リストの行の Tab で焦点が出た(字下げしたのに既定の動作も走った)',
  ).toBe(true);
  await ta.press('Control+z');
  await expect(ta, '字下げが取り消し 1 回で戻らない(履歴が切れている)').toHaveValue(
    '- 牛乳\n- パン',
  );
  await ta.press('Control+End');
  await ta.press('Tab');
  await ta.press('Shift+Tab');
  await expect(ta, 'Shift+Tab で戻らない').toHaveValue('- 牛乳\n- パン');
  // 🔴 戻せる字下げが無いときの Shift+Tab は、焦点が出ていく(出口を塞がない)
  await ta.press('Shift+Tab');
  expect(
    await ta.evaluate((el) => document.activeElement === el),
    '字下げが無いのに Shift+Tab を握った(編集欄から出られない)',
  ).toBe(false);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **雛形を一覧から選んで入れる**(#196 / B-2 段②-b)。
 *
 * 🔴 **unit では原理的に届かない層**:`<dialog>.showModal()` は焦点をさらうが、
 * **happy-dom は選択位置を保ってしまう** ── つまり「caret を控えていない実装」でも
 * unit は緑になる。⚠ `insert-date` が 2026-08-23 に実機でこれを踏み、
 * **日付が本文の先頭に入った**。だから caret の復帰は**ここでしか見られない**。
 */
test('🔴 雛形を一覧から選ぶと、caret の位置に入る (#196)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  // ⚠ 仕掛けは goto の**前**(init script)
  await recordStoreOps(page);
  await gotoApp(page);

  // ① 雛形を 1 件作る
  await createEntry(page, 'snippet');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await expect(ta, '雛形が編集の形で開いていない').toBeVisible();
  await ta.fill('---\nabbr: addr\n---\n〒100-0000');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  // ② 普通のノートを作り、**行の途中**に caret を置く
  /**
   * 🔴 **雛形が届くのを待つ**(2026-09-05)。⚠ **待ちを伸ばしたのではない** ──
   *   走査が書込の後ろで走るようになったので、届くのは「編集を開いた瞬間」ではなく
   *   **並んでいる書込が着地した後**になった(実測 36ms)。ここで待たないと、
   *   `Tab` を**一覧が空のうちに**押すことになり、以後は何も起きない
   *   (`Tab` は撃ち直しが無い ── 押した 1 回で決まる)。
   * 🔑 **回数を当てない** ── 直前で記録を捨てて「この後 1 回」を待つ
   *   (ここで走るのは、いま開いた編集ぶんの 1 本である)。
   */
  await resetStoreOps(page);
  await createEntry(page, 'text');
  await waitForStoreOp(page, 'snippetScan', 1);
  await waitForSnippetIndexed(page, 'addr');
  await ta.fill('まえ\nうしろ');
  await ta.evaluate((el) => {
    (el as HTMLTextAreaElement).setSelectionRange(3, 3);
  });

  // ③ 帯の「雛形」を押す(マウスだけの道)
  await clickBarMoreItem(page, '[data-pkc-action="insert-snippet"]');
  const rows = page.locator('[data-pkc-field="pick-snippet"]');
  await expect(rows.first(), '雛形の一覧が出ていない').toBeVisible();
  // 🔑 短縮語も一緒に出る(ここで覚えれば、次からは Tab で呼べる)
  await expect(rows.first()).toContainText('addr');
  // 🔴 組み込みの雛形も並ぶ(自分の雛形が 0 件でも空にならない、の実体)
  // ⚠ 字は完全一致で探す ── #2119 A-4 で並んだサンプル(「表とグラフのスターター」など)にも「表」の字が入る
  await expect(page.locator('[data-pkc-field="pick-snippet"]', { hasText: /^表$/ })).toHaveCount(1);
  // 🔴 #2119 A-4: 自分のテンプレートが在っても、見出しで分かれて組み込みのサンプルが並ぶ
  await expect(page.locator('[data-pkc-field="pick-row-group"]')).toHaveText([
    '自分のテンプレート',
    '記法(表・図・コード・リンク)',
    'サンプル(中身の入ったノートの例)',
  ]);

  // ④ 🔴 押した行が **caret の位置**に入る(先頭に飛ばない)
  await rows.first().click();
  await expect(ta, 'caret の位置に入っていない(器が選択位置を返さない)').toHaveValue(
    'まえ\n〒100-0000うしろ',
  );

  // ⑤ 保存しても残る(画面だけ変わって本文が元のまま、を作らない)
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '保存した本文に残っていない').toHaveValue('まえ\n〒100-0000うしろ');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

