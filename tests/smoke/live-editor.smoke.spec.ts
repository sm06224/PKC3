import { test, expect, type Page } from '@playwright/test';
import {
  clickReal,
  modClickReal,
  createEntry,
  collectPageErrors,
  dismissAnnounce,
  expectEditChrome,
  gotoApp,
  clickBarMoreItem,
} from './helpers';

/**
 * 🔴 **1 面のライブエディタ**(2026-08-05。ライブエディタ S5。
 * 設計 doc `docs/development/live-editor-design-2026-08.md`)。
 *
 * > user 指示「typora風の日本語対応の確定行の即時レンダリング差分反映を実装してください /
 * > コレがストレージと2本柱となるPKC3の最大改良点にしたい」
 *
 * 🔴 **unit(happy-dom)では届かない層が 2 つある**。ここはその 2 つだけを見る:
 *  ① **座標 → caret**(`caretPositionFromPoint`)── happy-dom に無い。
 *     行の途中をクリックしたとき、原文の**その位置**に caret が入るか
 *  ② **本物の日本語入力**(CDP の IME)── `compositionstart/end` を手で
 *     dispatch しても、確定の `input` が `isComposing === true` で来ることや
 *     `compositionend` の後に `input` が来ないことは**再現できない**
 *
 * 🔴 **既定が live になった**(#104 第 2 弾、user 裁定 2026-08-08「既定でON」)
 * ── この file は**素で開く**。⚠ 旧い `?pkc-flag=editor.live` を残してはいけない:
 * flag は退役して**未知名は黙殺**されるので、綴りを残すと「flag で開けている」
 * ように見えて実は**新既定に救われているだけ**の空振りになる(§1 の型)。
 */

async function gotoLive(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });
}

/**
 * 編集に入って、本文を 1 面のライブエディタで書き込む。
 *
 * 🔑 **user と同じ手順**で入れる ── 空のノートは描画が空なので押す所が無い。
 * 本文の下の余白を押すと末尾に行が開く(それが空のノートの入口である)。
 * ⚠ test 用の裏口(`window.__setBody` の類)は置かない ── 入口自体が
 * 検査対象だからである。
 */
async function openLive(
  page: Page,
  body: string,
  /** 🔴 #1221 ── 題名で `Enter` を押して本文へ入る(既定は余白を押す入口)。 */
  viaEnter = false,
): Promise<void> {
  await createEntry(page, 'text');
  // ⚠ 作った直後は 2 列ではなく 1 面が出ている(**既定が live** ── #104 第 2 弾)
  const live = page.locator('[data-pkc-region="editor-live"]');
  await expect(live).toBeVisible();
  /**
   * 🔴 **作った直後は題名に焦点が在り、既定の題名が全選択されている**(#1221)。
   * ⚠ 見るのは**実際の焦点と選択**(`activeElement` / `selectionStart..End`)── 属性や
   *   `autofocus` の有無ではない。`createEntry` は user と同じ手順(メニューから選ぶ)
   *   なので、その後に別の処理が焦点を奪えば**ここで落ちる**。
   */
  const title = page.locator('[data-pkc-field="editor-title"]');
  await expect(title, '作った直後に題名へ焦点が当たっていない').toBeFocused();
  const sel = await title.evaluate((el) => {
    const i = el as HTMLInputElement;
    return { value: i.value, start: i.selectionStart, end: i.selectionEnd };
  });
  expect(sel.value, '既定の題名が入っていない(全選択の前提が崩れている)').not.toBe('');
  expect([sel.start, sel.end], '既定の題名が全選択されていない').toEqual([0, sel.value.length]);
  /**
   * 🔴 **本文が空のとき、紙の上に案内が出る**(#1221)── 疑似要素なので**計算後の値**で見る。
   * ⚠ 字は「クリック」(この箱は触る端末ではない)。
   */
  const hint = (): Promise<string> =>
    live.evaluate((el) => getComputedStyle(el, '::before').content);
  expect(await hint(), '空の本文に案内の字が出ていない').toBe('"ここをクリックして書き始めます"');
  if (viaEnter) {
    await title.press('Enter');
  } else {
    await clickReal(page, '[data-pkc-region="editor-live"]');
  }
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row, '空のノートで行が開かない(1 文字も打てない)').toBeVisible();
  // 🔴 行を開いたら案内は消える(「打つと消える」。`:empty` が外れる)
  expect(await hint(), '行を開いても案内が残っている').toBe('none');
  if (viaEnter) await expect(row, '題名で Enter を押しても本文へ焦点が移らない').toBeFocused();
  await row.fill(body.replace(/\n$/, ''));
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await expect(live.locator('h1')).toBeVisible({ timeout: 8000 });
}

test('🔴 1 面で、クリックした行だけが原文になる(周りは描画のまま)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  // 🔴 #1221: この入り口だけ「題名で Enter」で本文へ入る(ほかは余白を押す入口のまま)
  await openLive(page, '# 題\n\n最初の段落です。\n\n次の段落です。\n', true);

  const live = page.locator('[data-pkc-region="editor-live"]');
  // ① 2 列の原文欄は出ていない(1 面に畳んだ)
  await expect(page.locator('[data-pkc-region="editor-split"]')).toHaveCount(0);
  await expect(page.locator('[data-pkc-field="editor-body"]')).toHaveCount(0);

  // ② 段落をクリックすると、その塊だけが原文の入力欄になる
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toHaveValue('最初の段落です。');
  // 周りは描画のまま
  await expect(live.locator('h1')).toHaveText('題');
  await expect(live.locator('p')).toContainText(['次の段落です。']);

  // ②' 🔴 字下げの鍵(#1166)── ライブの行の欄でも効く。⚠ `Tab` はここでは行の確定
  //    (下の ③)なので、字下げは Ctrl+] / Ctrl+[ だけが受ける
  await row.press('Control+]');
  await expect(row, 'ライブの行の欄で Ctrl+] が字下げしない').toHaveValue('  最初の段落です。');
  await row.press('Control+[');
  await expect(row, 'Ctrl+[ で戻らない').toHaveValue('最初の段落です。');

  // ②'-b 🔴 行の入れ替え(#1213)── 1 行だけの塊の欄では何も起きない(隣の塊とは入れ替えない)。
  //    ⚠ 行の欄は開いたまま・値も変わらない(上下の段落の描画も動かない)
  await row.press('Alt+ArrowDown');
  await expect(row, '1 行の塊で Alt+↓ が効いた').toHaveValue('最初の段落です。');
  await row.press('Alt+ArrowUp');
  await expect(row, '1 行の塊で Alt+↑ が効いた').toHaveValue('最初の段落です。');
  await expect(live.locator('p'), 'Alt+↓ で隣の塊が動いた').toContainText(['次の段落です。']);

  // ②'' 🔴 #950 ① ── 行の欄で字を選ぶと、帯の 4 つ(表 / 図 / コードブロック / 数式)の
  //    説明が「選んだ範囲を囲みます」になり、選びを外すと戻る。⚠ 字と帯の高さは動かない
  const bar = page.locator('[data-pkc-region="format-bar"]');
  const wraps = bar.locator('[data-pkc-wraps-selection]');
  const wrapTitles = (): Promise<string[]> => wraps.evaluateAll((els) => els.map((e) => (e as HTMLElement).title));
  await expect(wraps, '帯の「囲む 4 つ」が拾えていない').toHaveCount(4);
  const barHeight = await bar.evaluate((e) => (e as HTMLElement).offsetHeight);
  const labelsBefore = await wraps.locator('[data-pkc-field="label"]').allTextContents();
  await row.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 3));
  // 🔴 #2177 段 1: 帯に直接出すボタン(アイコンだけ)は説明の頭に名前を添える(「表: 選んだ範囲を囲みます」)。一覧の元は字のまま
  const wrapWant = await wraps.evaluateAll((els) =>
    els.map((e) => (e.hasAttribute('data-pkc-icon-only') ? `${e.getAttribute('aria-label') ?? ''}: ` : '') + '選んだ範囲を囲みます'),
  );
  expect(wrapWant.filter((t) => t.includes(': ')).length, '帯に直接出す「囲む」ボタンを見ていない(空振り)').toBeGreaterThan(0);
  await expect.poll(wrapTitles, '選んだのに説明が切り替わらない').toEqual(wrapWant);
  expect(await bar.evaluate((e) => (e as HTMLElement).offsetHeight), '帯の高さが動いた').toBe(barHeight);
  expect(await wraps.locator('[data-pkc-field="label"]').allTextContents(), '帯の字が変わった').toEqual(labelsBefore);
  // 🔴 #1215 ── 同じ選びで、編集の帯の右端の枠に「選択: 3 文字(1 行)」(1 画面の行の欄でも出る)
  const stats = page.locator('[data-pkc-region="format-bar"] [data-pkc-field="selection-stats"]');
  await expect(stats, '行の欄で選んだのに字が出ない').toHaveText('選択: 3 文字(1 行)');
  await row.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(2, 2));
  await expect(stats, '選びを外しても消えない').toHaveText('');
  await expect
    .poll(async () => (await wrapTitles()).some((t) => t.endsWith('選んだ範囲を囲みます')), '選びを外しても戻らない')
    .toBe(false);
  expect(await bar.evaluate((e) => (e as HTMLElement).offsetHeight), '戻したあと帯の高さが動いた').toBe(barHeight);

  // ③ 書き換えて確定すると、その行だけが描画に戻る
  await row.fill('書き換えました。');
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await expect(live).toContainText('書き換えました。');
  await expect(live).toContainText('次の段落です。');
  await expect(live.locator('h1')).toHaveText('題');

  /**
   * ④ 🔴 **行の欄を開いたまま、mousedown 無しで「保存」「やめる」を押す**(#1219)。
   *
   * ⚠ 実マウスは mousedown で焦点が動いて `blur` が先に確定するので、この経路を通らない。
   *   `el.click()` は焦点を動かさない ── 欄が**開いたまま**描き直しへ入り、`dispose` が
   *   焦点のある `<textarea>` を外す(= `blur` が**外す最中に**走る)。直す前は
   *   `NotFoundError` で描き直しが途中で止まり、書式の帯・保存ボタン群・`editor-live` が残った。
   * ⚠ 新しい `gotoApp` は足さない(既にある道中の続きで見る)。
   */
  const pressBare = (action: string): Promise<void> =>
    page.locator(`[data-pkc-action="${action}"]`).first().evaluate((el) => (el as HTMLElement).click());
  const leftOvers = async (): Promise<Record<string, number>> => ({
    live: await page.locator('[data-pkc-region="editor-live"]').count(),
    bar: await page.locator('[data-pkc-region="format-bar"]').count(),
    commit: await page.locator('[data-pkc-action="commit-edit"]:visible').count(),
    cancel: await page.locator('[data-pkc-action="cancel-edit"]:visible').count(),
  });
  const GONE = { live: 0, bar: 0, commit: 0, cancel: 0 };

  // ④-1 保存: 打ちかけの字が保存される
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(row).toBeFocused();
  await row.fill('打ちかけのまま保存。');
  await pressBare('commit-edit');
  await expect.poll(leftOvers, '保存で編集の道具が残った(描き直しが途中で止まった)').toEqual(GONE);
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('打ちかけのまま保存。');
  expect(errors, '保存で pageerror').toEqual([]);

  // ④-2 やめる: 打ちかけの字は捨てられ、道具が残らない
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(live).toBeVisible();
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(row).toBeFocused();
  await row.fill('打ちかけのままやめる。');
  await pressBare('cancel-edit');
  await expect.poll(leftOvers, 'やめるで編集の道具が残った').toEqual(GONE);
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('打ちかけのまま保存。');
  await expect(page.locator('[data-pkc-field="detail-body"]')).not.toContainText('打ちかけのままやめる。');
  expect(errors, 'やめるで pageerror').toEqual([]);

  // ④-3 🔴 行の欄を開いて打ちかけのまま Ctrl+S ── 行を確定したうえでノートも保存され、編集が終わる(#1632)。
  //      ⚠ 直す前は行が閉じるだけで、もう一度 Ctrl+S を押すまで保存されなかった。既存の道中の続き。
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(live).toBeVisible();
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(row).toBeFocused();
  await row.fill('Ctrl+S で保存。');
  await row.press('Control+s');
  await expect.poll(leftOvers, '行の欄で Ctrl+S を押しても保存して編集が終わらない').toEqual(GONE);
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('Ctrl+S で保存。');
  expect(errors, 'Ctrl+S で pageerror').toEqual([]);

  /**
   * ④-4 🔴 **束 I2(台帳 #1852)── 1 画面編集の道中で、編集中のチェック押下 / 灰色の 2 つ / その場の計算(上の段落の語)**。
   *   ⚠ 新しい起動は足さない(この道中の続き)。見るのは **実マウスで押した結果** と **computed の opacity**(happy-dom に CSS が無い)。
   *   ① 編集中の本文のチェックを押す → 下書きの `[ ]` が `[x]`(行を開いて原文で読む)→ 保存 → 読む面でも済み
   *   ② 書式バーの「番号を振り直す」「完了項目を末尾へ」が灰色(aria-disabled + opacity ≈ 0.45)→ 「全文を編集」で外れる
   *   ③ 上の段落の `基本単価 = 3200` を読んで `基本単価*8=` → 25600 / `300×3=` → 900
   */
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(live).toBeVisible();
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(row).toBeFocused();
  await row.fill('基本単価 = 3200\n\n- [ ] 牛乳\n- [ ] 卵');
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  const liveBoxes = live.locator('input.pkc-task-checkbox');
  await expect(liveBoxes, '編集中の本文にチェックが描かれていない').toHaveCount(2);

  // ② 灰色は「番号を振り直す」だけ(1 行ずつ打つ編集)。🔴 #1852 依頼 87-2 の残り ── 「完了項目を末尾へ」は
  //   カーソルのあるリストだけに効くので、1 ブロックの欄でも灰色にしない(対照群として並べて見る)
  const greyed = ['renumber-lists'].map((a) => bar.locator(`[data-pkc-action="${a}"]`));
  for (const b of greyed) {
    await expect(b, '1 画面編集で aria-disabled が付いていない').toHaveAttribute('aria-disabled', 'true');
    const op = await b.evaluate((el) => Number(getComputedStyle(el).opacity));
    expect(op, `灰色に見えない(opacity=${op})`).toBeGreaterThan(0.4);
    expect(op, `灰色に見えない(opacity=${op})`).toBeLessThan(0.5);
  }
  const sortBtn = bar.locator('[data-pkc-action="sort-tasks"]');
  await expect(sortBtn, '🔴 「完了項目を末尾へ」が 1 画面編集でまだ灰色').not.toHaveAttribute('aria-disabled', 'true');
  expect(await sortBtn.evaluate((el) => Number(getComputedStyle(el).opacity)), '完了項目を末尾へが薄い').toBe(1);
  expect(
    await bar.locator('[data-pkc-format="bold"]').first().evaluate((el) => Number(getComputedStyle(el).opacity)),
    '対照群: ほかのボタンまで灰色',
  ).toBe(1);

  // ① 編集中のチェックを実マウスで押す → 押した 1 件だけ済み。行を開くと原文が `[x]`
  await liveBoxes.nth(0).click();
  await expect(liveBoxes.nth(0), '編集中にチェックを押しても済みにならない(クリックがハンドラに届いていない)').toBeChecked();
  await expect(liveBoxes.nth(1), '押していない方まで変わった').not.toBeChecked();
  await expect(live.locator('[data-pkc-field="row-source"]'), 'チェックを押したら行が入力欄に化けた').toHaveCount(0);
  await modClickReal(page, '[data-pkc-region="editor-live"] li:nth-of-type(1)');
  await expect(row, '下書きの原文が [x] になっていない').toHaveValue('- [x] 牛乳');
  // 🔴 #1852 依頼 87-2 ── 開いた行(1 ブロック)の中で「完了項目を末尾へ」を押すと、その欄のリストが並べ替わる
  //   (直す前は「全文を編集に切り替えてください」と断るだけで欄は動かなかった)。確かめたら Escape で捨てる
  await row.fill('- [x] 牛乳\n- [ ] 卵');
  await clickBarMoreItem(page, '[data-pkc-action="sort-tasks"]');
  await expect(row, '🔴 1 ブロックの欄で「完了項目を末尾へ」が効かない').toHaveValue('- [ ] 卵\n- [x] 牛乳');
  await row.fill('- [x] 牛乳'); // 検証用に足した行を戻してから閉じる(下の全文の中身を変えない)
  await row.press('Escape');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);

  // ③ 上の段落の語を読む計算
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(2)');
  await expect(row).toHaveValue('次の段落です。');
  await row.fill('');
  await page.keyboard.type('基本単価*8=');
  await page.keyboard.press('Enter');
  await expect(row, '上の段落の「基本単価 = 3200」を読んで 25600 が入っていない').toHaveValue(/基本単価\*8=25600/);
  await row.fill('');
  await page.keyboard.insertText('300×3=');
  await page.keyboard.press('Enter');
  await expect(row, '`300×3=` が 900 にならない').toHaveValue(/300×3=900/);
  await row.fill('次の段落です。');
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);

  // ② 続き: 「全文を編集」に切り替えると灰色が外れ、下書きの [x] がそのまま全文に出る
  await clickReal(page, '[data-pkc-field="edit-all"]');
  const whole = page.locator('[data-pkc-region="editor-live"] textarea').first();
  await expect(whole, '全文を編集に切り替わらない').toBeVisible();
  for (const b of greyed) {
    await expect(b, '全文を編集に切り替えても灰色が外れない').not.toHaveAttribute('aria-disabled', 'true');
    expect(await b.evaluate((el) => Number(getComputedStyle(el).opacity)), '全文編集で opacity が戻らない').toBe(1);
  }
  await expect(whole).toHaveValue(/- \[x\] 牛乳\n- \[ \] 卵/);
  // 🔴 灰色が外れるだけでなく、**押すと本当に効く**(直す前は外れず、押すと「全文を編集に切り替えて」と案内するだけだった)
  await clickBarMoreItem(page, '[data-pkc-action="sort-tasks"]');
  await expect(whole, '全文を編集のまま「完了項目を末尾へ」を押しても効かない').toHaveValue(/- \[ \] 卵\n- \[x\] 牛乳/);

  // 🔴 #1852 依頼 114-3 ── 完了の行に「番号」を押すと `1. [x] 牛乳`(完了の印が残る)。もう一度押すと `- [x] 牛乳` へ戻る
  //   (`[x] 牛乳` という字にしない)。caret を完了の行に置いて、帯の「番号」を実マウスで押す
  await whole.evaluate((el: HTMLTextAreaElement) => {
    const at = el.value.indexOf('- [x] 牛乳') + 3;
    el.focus();
    el.setSelectionRange(at, at);
  });
  const olBtn = bar.locator('[data-pkc-action="format-text"][data-pkc-format="ol"]');
  await clickReal(page, olBtn);
  await expect(whole, '🔴 完了の行に番号を押したら完了の印が消えた').toHaveValue(/\n1\. \[x\] 牛乳\n/);
  await clickReal(page, olBtn);
  await expect(whole, '🔴 番号を外したら `- [x]` に戻らない').toHaveValue(/\n- \[x\] 牛乳\n/);

  // 🔴 #1852 束 I3(依頼 201)── 括弧の自動補完は全文の欄(editor-body 相当)でも効く。補った直後の Backspace で対で消える
  await whole.press('Control+End');
  await page.keyboard.type('(');
  await expect(whole, '🔴 全文の欄で `(` の閉じが補われない').toHaveValue(/次の段落です。\(\)$/);
  await page.keyboard.press('Backspace');
  await expect(whole, '全文の欄で補った直後の Backspace が対で消えない').toHaveValue(/次の段落です。$/);

  // ① 続き: 保存 → 読む面でも済み
  await pressBare('commit-edit');
  await expect.poll(leftOvers, '保存で編集の道具が残った').toEqual(GONE);
  const readBoxes = page.locator('[data-pkc-view-pane="detail"] [data-pkc-action="toggle-task"]');
  await expect(readBoxes.nth(0), '末尾へ移した後の 1 件目(卵)は未完了').not.toBeChecked();
  await expect(readBoxes.nth(1), '保存したのに読む面で済みになっていない').toBeChecked();
  expect(errors, 'I2 の道中で pageerror').toEqual([]);

  /**
   * ⑤ 🔴 #1087 ── **CRLF の本文**の段落を行の欄で開き、何も打たずに閉じても「変えた」にならない。
   *   欄の `value` は改行を LF にして返すので、直す前は原文(CRLF)と比べて必ず食い違い、
   *   何も打たなくても確定(→ 本文が LF 化)・Esc で「捨てますか」の確認が出ていた。
   * ⚠ 新しい起動は足さない(この道中の続き)。CRLF の本文は **取り込み**(`.md` の file)で作る
   *   ── `textarea.fill` は改行を LF にするので打って作れない。
   */
  const CRLF_MD = '# 題\r\n\r\nCRLFの段落です。\r\n\r\n次の段落。\r\n';
  await page.locator('[data-pkc-field="import-input"]').setInputFiles([
    { name: 'crlf.md', mimeType: '', buffer: Buffer.from(CRLF_MD, 'utf-8') },
  ]);
  await expect(page.locator('[data-pkc-field="detail-body"]'), '取り込んだ本文が出ない').toContainText(
    'CRLFの段落です。',
  );
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(live).toBeVisible();
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(row).toHaveValue('CRLFの段落です。');
  // 何も打たずに Esc ── 確認が出ず、欄だけが閉じる
  await row.press('Escape');
  await expect(live.locator('[data-pkc-field="row-source"]'), 'Esc で欄が閉じない').toHaveCount(0);
  await expect(
    page.locator('[data-pkc-field="dialog-body"]'),
    '何も打っていないのに「捨てますか」の確認が出た(CRLF を変更扱いにしている)',
  ).toBeHidden();
  // 何も打たずに別の段落を押して離れても、確認なしで開き直せる(確定=変更扱いにしていない)
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(row).toHaveValue('CRLFの段落です。');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(row).toHaveValue('次の段落。');
  await pressBare('cancel-edit');
  await expect.poll(leftOvers, 'CRLF のノートでやめるで編集の道具が残った').toEqual(GONE);
  expect(errors, 'CRLF の行で pageerror').toEqual([]);
});

test('🔴 1 面でも、本文に埋め込んだ SQL(sql embed)の答えが表で出る (#1223 の残り)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  /**
   * ⚠ 答えは**保存済みのノート**を相手に引く(打っている最中の下書きではない)── だから下書きの表を引かず、
   *   下書きに依らない SQL で 2 行返す。出ることだけでなく「保存したときの結果」の添え書きも見る。
   */
  await openLive(
    page,
    '# 題\n\n```sql embed\nSELECT 1 AS n UNION SELECT 2 ORDER BY n\n```\n',
  );
  const embed = page.locator('[data-pkc-region="editor-live"] [data-pkc-sql-embed]');
  await expect(embed.locator('tbody tr'), '1 面の本文に SQL の答えが出ない').toHaveCount(2, { timeout: 15_000 });
  await expect(embed.locator('[data-pkc-field="sql-embed-saved"]'), '保存したときの結果の添え書きが無い').toHaveText(
    '保存したときの結果',
  );
  expect(errors).toEqual([]);
});

test('🔴 ① 行の途中をクリックすると、原文の**その位置**に caret が入る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  // 装飾を含む行 ── 描画の文字位置と原文の文字位置がずれる(そこが本題)
  await openLive(page, '# 題\n\nあいうえお**かきくけこ**さしすせそ\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  const p = live.locator('p').first();
  const box = (await p.boundingBox())!;
  /**
   * 行の**右寄り**(「さしすせそ」の辺り)を突く。
   * ⚠ 開くのは **Ctrl(⌘)+クリック**(#495)── `mouse.click` は `modifiers` を
   *   受け取らないので、キーを自分で押す(下の Shift の注記と同じ理由)。
   */
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(box.x + box.width * 0.85, box.y + box.height / 2);
  await page.keyboard.up('ControlOrMeta');

  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toHaveValue('あいうえお**かきくけこ**さしすせそ');
  const caret = await row.evaluate((el) => (el as HTMLTextAreaElement).selectionStart);

  /**
   * 🔴 観測点は「**行の先頭に落ちていない**」+「**飛び越していない**」。
   *
   * 誤差の向きは 2 ポインタで**後ろに固定**されている(設計 §5.5)ので、
   * 上限だけでなく**下限も置く**(CLAUDE.md「tripwire は上限だけでなく下限も」)
   * ── `return 0` にする実装は「行頭に落ちる」ので下限で捕まる。
   */
  expect(caret, 'caret が行頭に落ちている(座標 → 位置が効いていない)').toBeGreaterThan(10);
  expect(caret, 'caret が原文の長さを超えている').toBeLessThanOrEqual(
    'あいうえお**かきくけこ**さしすせそ'.length,
  );
  // 装飾記号を数えない実装(= 描画の文字位置をそのまま使う)は 15 前後で止まる。
  // 原文では「さ」は 15 + 4(`**` × 2)= 19 文字目以降に在る
  expect(caret, '装飾記号ぶんを数えていない(描画の位置をそのまま使っている)').toBeGreaterThan(15);
  expect(errors).toEqual([]);
});

test('🔴 ② 本物の日本語入力で確定できる(1 回だけ・文字が落ちない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\nもとの段落。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();
  await row.fill('');

  // 起きた出来事を数える(契約が実機で成り立っているかを見る)
  await page.evaluate(() => {
    const ta = document.querySelector('[data-pkc-field="row-source"]')!;
    const log: string[] = [];
    (window as unknown as { __ime: string[] }).__ime = log;
    for (const type of ['compositionstart', 'compositionupdate', 'compositionend']) {
      ta.addEventListener(type, () => log.push(type));
    }
    ta.addEventListener('input', (e) => {
      log.push(`input:${(e as InputEvent).inputType}:${(e as InputEvent).isComposing}`);
    });
  });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', {
    text: 'にほんご',
    selectionStart: 4,
    selectionEnd: 4,
  });
  await cdp.send('Input.insertText', { text: '日本語' });

  const ime = await page.evaluate(() => (window as unknown as { __ime: string[] }).__ime);
  // 前提: **本当に変換が起きた**(ここが空なら以降は何も見ていない)
  expect(ime, `IME が動いていない(${JSON.stringify(ime)})`).toContain('compositionstart');
  await expect(row).toHaveValue('日本語');

  // 🔴 確定して抜ける ── 変換した文字が本文に入る(落ちない)
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await expect(live.locator('p').first()).toHaveText('日本語');

  // 🔴 保存して閲覧に戻っても同じ(state に届いている = 画面だけの嘘ではない)
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('日本語');
  await expect(page.locator('[data-pkc-field="detail-body"]')).not.toContainText('もとの段落');
  expect(errors).toEqual([]);
});

test('🔴 打鍵ではレンダリングが 1 回も走らない(確定のときだけ描く)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\nもとの段落。\n\nもう 1 つ。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();
  // ⚠ caret は**クリックした所**に入る(= 塊の中央 → 行末)。打った文字が
  //    どこに入るかは別の test の主題なので、ここでは空にしてから打つ
  await row.fill('');

  // 見出しの要素に印を付ける ── 描き直されたら消える
  await page.evaluate(() => {
    const h = document.querySelector('[data-pkc-region="editor-live"] h1')!;
    (h as HTMLElement & { __mark?: string }).__mark = 'same';
  });

  // 1 文字ずつ実際に打つ(20 打鍵)
  await page.keyboard.type('あいうえおかきくけこさしすせそたちつてと', { delay: 5 });
  // ⚠ 静穏(500ms)を**跨いで**待つ ── ここで描いてしまう実装を落とす
  await page.waitForTimeout(1200);

  // 🔴 打っている間、原文はまだ入力欄の中(描画になっていない)
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(1);
  const stillSame = await page.evaluate(
    () =>
      (
        document.querySelector('[data-pkc-region="editor-live"] h1') as
          | (HTMLElement & { __mark?: string })
          | null
      )?.__mark ?? null,
  );
  expect(stillSame, '打鍵の途中で描き直している(1 面が丸ごと作り直された)').toBe('same');

  // 確定したら**そのときだけ**描く
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await expect(live.locator('p').first()).toHaveText('あいうえおかきくけこさしすせそたちつてと');
  // 触っていない見出しは同じ実体のまま(塊ごとのパッチが効いている)
  const afterCommit = await page.evaluate(
    () =>
      (
        document.querySelector('[data-pkc-region="editor-live"] h1') as
          | (HTMLElement & { __mark?: string })
          | null
      )?.__mark ?? null,
  );
  expect(afterCommit, '確定で触っていない塊まで作り直した').toBe('same');
  expect(errors).toEqual([]);
});

test('🔴 表の 1 行だけを差し替えられる(表ごとにならない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\n| 品 | 数 |\n|---|---|\n| りんご | 1 |\n| みかん | 2 |\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await expect(live.locator('tbody tr')).toHaveCount(2);
  await modClickReal(page, '[data-pkc-region="editor-live"] tbody tr:nth-of-type(2)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toHaveValue('| みかん | 2 |');

  await row.fill('| ぶどう | 3 |');
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await expect(live.locator('tbody tr')).toHaveCount(2);
  await expect(live.locator('tbody tr').nth(0)).toContainText('りんご');
  await expect(live.locator('tbody tr').nth(1)).toContainText('ぶどう');
  expect(errors).toEqual([]);
});

test('🔴 行頭で ``` を打ち切ると閉じが入る + それが Ctrl+Z で戻る(S5c)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\nもとの段落。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();
  await row.fill('');

  // ① 🔴 3 打鍵で**閉じが次の行に**入る(開放終端をそもそも作らせない)
  await page.keyboard.type('```');
  await expect(row).toHaveValue('```\n```');
  // caret は言語を打てる位置 = 開き記号の直後
  expect(await row.evaluate((el) => (el as HTMLTextAreaElement).selectionStart)).toBe(3);
  await page.keyboard.type('js');
  await expect(row).toHaveValue('```js\n```');
  // 閉じ待ちの印は付かない
  await expect(live.locator('[data-pkc-row-slot]')).not.toHaveAttribute('data-pkc-open-end', 'fence');

  /**
   * ② 🔴 **補った閉じが Ctrl+Z で戻る**。実機でしか分からない ──
   * `execCommand('insertText')` で挿さないと**取り消せない飾り**になる
   * (`value` 直代入は undo スタックに載らない)。
   */
  await page.keyboard.press('Control+z'); // 'js' を戻す
  await page.keyboard.press('Control+z'); // 補った '`\n```' を戻す
  const afterUndo = await row.inputValue();
  expect(afterUndo, `補完が undo に載っていない(いま "${afterUndo}")`).not.toBe('```js\n```');
  expect(afterUndo.length, '取り消しで縮んでいない').toBeLessThan('```js\n```'.length);
  expect(errors).toEqual([]);
});

test('🔴 閉じていない ``` は色が変わり、確定すると理由が出る(user 提案)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\nもとの段落。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();
  // ⚠ **貼り付け相当**(`fill`)で入れる ── 打鍵だと auto pair が閉じてしまうので、
  //    「閉じていない状態」は貼り付け・取り込み経由でしか作れない
  await row.fill('```js');

  // ① 開放終端の印が付く(色が変わる = 左端の帯が出る)
  const slot = live.locator('[data-pkc-row-slot]');
  await expect(slot).toHaveAttribute('data-pkc-open-end', 'fence');
  const border = await slot.evaluate((el) => getComputedStyle(el).borderLeftWidth);
  expect(border, '色変えの帯が出ていない(CSS が届いていない)').not.toBe('0px');

  // ② 閉じたら印が消える
  await row.fill('```js\nconst a = 1;\n```');
  await expect(slot).not.toHaveAttribute('data-pkc-open-end', 'fence');

  // ③ 閉じないまま確定したら、確定はするが理由が出る
  await row.fill('```js');
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-pkc-field="row-note"]')).toContainText('閉じていない');
  expect(errors).toEqual([]);
});

test('🔴 塊を跨ぐ Ctrl+Z が実機で効く(行の中は OS の取り消しに任せる)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\n最初の段落。\n\n次の段落。\n\n[docs](https://example.com/docs/api) と docs\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  const row = live.locator('[data-pkc-field="row-source"]');

  // ① 1 か所目を書き換えて確定
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await row.fill('1 回目。');
  await page.keyboard.press('Tab');
  await expect(live).toContainText('1 回目。');

  // ② 2 か所目を書き換えて確定(= 塊を跨いだ)
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(2)');
  await row.fill('2 回目。');
  await page.keyboard.press('Tab');
  await expect(live).toContainText('2 回目。');
  await expect(row).toHaveCount(0);

  /**
   * 🔴 **行の外で Ctrl+Z**。実機でしか確かめられないのは「焦点がどこに在るか」
   * ── 確定で入力欄が消えた後、焦点は `<body>` に戻っている(その状態で
   * 履歴の取り消しが効く、というのがこの段の契約)。
   */
  await page.keyboard.press('Control+z');
  await expect(live).toContainText('次の段落。');
  await expect(live).toContainText('1 回目。');
  await page.keyboard.press('Control+z');
  await expect(live).toContainText('最初の段落。');
  await expect(page.locator('[data-pkc-field="row-note"]')).toContainText('取り消しました');

  /**
   * 🔴 **「すべて置換」の結果が編集欄に映る**(#1579)。新しく起動せず、この道中に足す。
   * 置換 → 見えている文書が置き換わる → 焦点は置換のボタンのまま Ctrl+Z で置換の前へ戻る
   * → もう一度置換 → 行を開いて打つ → 保存。**置換が消えない**こと。
   */
  const replaceAll = async (find: string, to: string): Promise<void> => {
    await page.locator('[data-pkc-field="replace-find"]').fill(find);
    await page.locator('[data-pkc-field="replace-with"]').fill(to);
    await clickReal(page, '[data-pkc-action="replace-all"]');
  };
  await clickBarMoreItem(page, '[data-pkc-action="toggle-replace"]');
  /**
   * 🔴 **探す語を打つと、置換の帯に「N 件」が出る**(#1646 の 2。新しく起動せず、この道中に足す)。
   * 当たる語は 1 件以上、当たらない語は「0 件」、空に戻すと何も出ない(まだ何も探していない)。
   */
  const replaceCount = page.locator('[data-pkc-field="replace-count"]');
  await page.locator('[data-pkc-field="replace-find"]').fill('段落');
  await expect(replaceCount, '探す語が本文に在るのに件数が出ない').toHaveText(/^[1-9]\d* 件$/);
  await page.locator('[data-pkc-field="replace-find"]').fill('本文に無い語ゆうれい');
  await expect(replaceCount, '当たらない語が「0 件」にならない').toHaveText('0 件');
  await page.locator('[data-pkc-field="replace-find"]').fill('');
  await expect(replaceCount, '探す語が空なのに件数が残っている').toHaveText('');
  await replaceAll('段落', '節');
  await expect(live).toContainText('最初の節。');
  await expect(live).not.toContainText('最初の段落。');
  await page.keyboard.press('Control+z');
  await expect(live, '置換の直後の Ctrl+Z で置換の前へ戻らない').toContainText('最初の段落。');
  await replaceAll('段落', '節');
  await expect(live).toContainText('最初の節。');
  /**
   * 🔴 **「すべて置換」はリンクの宛先を書き換えない**(#1087)。見える字(`docs` 2 か所)だけが
   * `manual` になり、宛先 `https://example.com/docs/api` はそのまま。件数も見える字の数と一致する。
   * ⚠ 新しく起動せず、この道中に足す。
   */
  await replaceAll('docs', 'manual');
  const docLink = live.locator('a', { hasText: 'manual' });
  await expect(docLink, '見える字が manual になっていない').toHaveCount(1);
  await expect(docLink, 'リンクの宛先が書き換わった').toHaveAttribute('href', 'https://example.com/docs/api');
  await expect(live).toContainText('と manual');
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '件数が見える字の数(2)と一致しない',
  ).toContainText('2 件を置き換えました');
  await live.getByText('最初の節。').click();
  await expect(row).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  await page.keyboard.press('Tab');
  await expect(row).toHaveCount(0);

  // ③ 保存して閲覧に戻っても、置換と打った字が残っている(画面だけの嘘ではない)
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const shown = page.locator('[data-pkc-field="detail-body"]');
  await expect(shown).toContainText('最初の節。X');
  await expect(shown).not.toContainText('段落');
  await expect(shown).not.toContainText('1 回目。');
  expect(errors).toEqual([]);
});

test('🔴 行の中の Ctrl+Z は打鍵単位で戻る(履歴の取り消しが割り込まない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\nもとの段落。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();
  await row.fill('');
  await page.keyboard.type('あいうえお');
  await expect(row).toHaveValue('あいうえお');

  // 🔴 入力欄の中なので、ブラウザ自前の取り消しが働く(= 入力欄が消えたりしない)
  await page.keyboard.press('Control+z');
  await expect(row, '行の中の Ctrl+Z で入力欄が閉じた(履歴の取り消しが奪っている)').toHaveCount(1);
  await expect(row).not.toHaveValue('あいうえお');
  expect(errors).toEqual([]);
});

test('🔴 Ctrl+A で全文が 1 つの入力欄になる(S6。今日の編集画面の縮退形)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\n最初の段落。\n\n次の段落。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await expect(live.locator('p')).toHaveCount(2);

  // 🔴 行の外で Ctrl+A(確定の直後は焦点が body に戻っている)
  await page.keyboard.press('Control+a');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toHaveValue('# 題\n\n最初の段落。\n\n次の段落。');
  // 描画の塊は 1 つも残っていない(2 つの画面が同居しない)
  await expect(live.locator('p')).toHaveCount(0);
  await expect(live.locator('h1')).toHaveCount(0);

  // 🔴 #1215 ── 「全文を編集」の欄でも、選んだ範囲の字数と行数が帯の右端に出る
  //    (全文 = 18 字・5 行。最後の行は改行で終わらない)
  await row.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, (el as HTMLTextAreaElement).value.length));
  await expect(
    page.locator('[data-pkc-region="format-bar"] [data-pkc-field="selection-stats"]'),
    '全文の欄で選んだのに字が出ない',
  ).toHaveText('選択: 18 文字(5 行)');

  // 丸ごと書き換えて確定 ── 今日の編集画面と同じことができる
  await row.fill('# 作り直した\n\n本文も入れ替えた。');
  await page.keyboard.press('Tab');
  await expect(live.locator('h1')).toHaveText('作り直した');
  await expect(live).toContainText('本文も入れ替えた。');
  await expect(live).not.toContainText('最初の段落。');

  // 保存して閲覧に戻っても同じ
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('本文も入れ替えた。');
  expect(errors).toEqual([]);
});

test('🔴 Shift+クリックで 2 つの塊を 1 つの入力欄にできる(S6)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\n1 つめ。\n\n2 つめ。\n\n3 つめ。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toHaveValue('1 つめ。');

  /**
   * Shift+クリックで 2 つめまで広げる。
   * ⚠ **`mouse.click` は `modifiers` を受け取らない**(`locator.click` の option)
   * ── 渡しても黙って無視され、ただの単独クリックになる。キーを自分で押す。
   * ⚠ 塊が入力欄に化けているので `nth()` の番号がずれる ── **文字で探す**。
   */
  const target = live.getByText('2 つめ。', { exact: true });
  const box = (await target.boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.up('Shift');
  await expect(row).toHaveValue('1 つめ。\n\n2 つめ。');

  // まとめて書き換えて確定 ── その範囲だけが変わる
  await row.fill('まとめた。');
  await page.keyboard.press('Tab');
  await expect(live).toContainText('まとめた。');
  await expect(live).toContainText('3 つめ。');
  await expect(live).not.toContainText('1 つめ。');
  expect(errors).toEqual([]);
});

/**
 * 🔴 **塊を跨いでドラッグ選択しても、版面が飛ばない**(2026-08-06。user 報告
 * 「編集しようとして選択すると勝手にスクロールしてフォーカスが外れる /
 * スクロールが発生するくらい長くて複雑なものだけです」)。
 *
 * `click` の target は **mousedown と mouseup の共通祖先**なので、塊を跨ぐ選択では
 * target が pane 自身になる。直す前は余白判定が `target === this.host` だったので
 * ここが真になり、`appendRow()` が**文末**に空の入力欄を開き `focus()` が版面を
 * 文末まで引っぱっていた。実測(60 節): `scrollTop` 1214 → **2457(+1243px)**、
 * 開いた入力欄は**空**、**選択が消滅**、焦点がその空欄へ。
 *
 * ⚠ **短い本文では 1px も動かない**(文末が画面内に在るから)── だから既存の
 *   11 本は全部緑のまま出荷された。この spec は**長い本文を要求する**。
 * ⚠ `clickReal` を使わない ── あれは毎回 `scrollIntoViewIfNeeded()` を撃つので
 *   「勝手にスクロールした」が観測できなくなる。
 */
test('🔴 塊を跨ぐドラッグ選択で、版面が文末へ飛ばない(長い本文)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 800 });
  await gotoLive(page);
  const long = ['# 長い文書', ''];
  for (let i = 1; i <= 30; i++) {
    long.push(`## 節 ${i}`, '', `これは節 ${i} の段落です。${'あ'.repeat(50)}`, '');
    long.push(`節 ${i} の 2 つめの段落です。${'い'.repeat(50)}`, '');
  }
  await openLive(page, long.join('\n'));

  const live = page.locator('[data-pkc-region="editor-live"]');
  // ⚠ **空振り防止** ── スクロールが実際に発生していること(発生しなければ何も測れない)
  const geom = await live.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(geom.sh, 'スクロールが発生していない(この fixture では事故が起きない)').toBeGreaterThan(
    geom.ch + 600,
  );
  await live.evaluate((el) => {
    el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2);
  });
  const before = await page.evaluate(() => {
    const el = document.querySelector('[data-pkc-region="editor-live"]') as HTMLElement;
    const ps = [...el.querySelectorAll('p')].filter((p) => {
      const r = p.getBoundingClientRect();
      return r.top > 150 && r.bottom < window.innerHeight - 150;
    });
    /**
     * 🔴 **狙うのは「箱の真ん中」ではなく「1 行目の真ん中」**(2026-08-08)。
     *
     * 箱の高さの半分は、**折り返した段落では行と行の境目**に当たる ── そこから
     * 押し下げると chromium は選択を 1 文字も作らない。⚠ これは**アプリの不具合では
     * ない**:PKC を一切通さない素の HTML(段落 2 つ・`max-width:672px`)で
     * 対照群を取ったところ**同じ 0 文字**で、`y` を **1px** ずらすと 73 文字選べた。
     * つまり `height/2` は「段落が 1 行である」を暗黙に前提した座標であり、
     * 読み幅(紙面フォーマット)が入って 2 行になった瞬間に**アプリと無関係に**落ちる。
     * 🔑 **行の矩形から取れば折返し数に依らない**(`Range.getClientRects()[0]`)。
     */
    const firstLine = (p: HTMLElement): DOMRect => {
      const r = document.createRange();
      r.selectNodeContents(p);
      return r.getClientRects()[0] ?? p.getBoundingClientRect();
    };
    const a = firstLine(ps[0]!);
    const b = firstLine(ps[1]!);
    const ax = a.x + 40;
    const ay = a.y + a.height / 2;
    const bx = b.x + 80;
    const by = b.y + b.height / 2;
    return {
      scrollTop: el.scrollTop,
      ax,
      ay,
      bx,
      by,
      // ⚠ **空振り防止** ── 2 つの点が**狙った別々の塊**に当たっていること
      //   (外れていれば「跨ぐドラッグ」が 1 度も起きず、事故も起きない)
      onTarget:
        document.elementFromPoint(ax, ay)?.closest('p') === ps[0] &&
        document.elementFromPoint(bx, by)?.closest('p') === ps[1],
    };
  });
  expect(before.onTarget, '狙った点が段落に当たっていない(塊を跨いでいない)').toBe(true);
  // ⚠ 器の真ん中に居ること(端だと clamp されて動けない = 測っていない)
  expect(before.scrollTop, 'スクロール位置が 0(focus は 1px も動かせない)').toBeGreaterThan(100);

  // 🔴 塊 A の途中から塊 B の途中へ**ドラッグ選択**する
  await page.mouse.move(before.ax, before.ay);
  await page.mouse.down();
  await page.mouse.move(before.bx, before.by, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(350);

  const after = await page.evaluate(() => {
    const el = document.querySelector('[data-pkc-region="editor-live"]') as HTMLElement;
    return {
      scrollTop: el.scrollTop,
      rows: el.querySelectorAll('[data-pkc-field="row-source"]').length,
      selection: (window.getSelection()?.toString() ?? '').length,
    };
  });
  expect(after.scrollTop, '版面が動いた(文末へ飛んでいる)').toBe(before.scrollTop);
  expect(after.rows, '選択したのに入力欄が開いた(文末の空行)').toBe(0);
  expect(after.selection, '選択が消えた').toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

/**
 * 🔴 **素のカーソルは箱の中の移動のまま ── 端に着くまでは奪わない**
 * (2026-08-08 の user 裁定「カーソルキーで下に行く」から、#524 で書き直し)。
 *
 * ⚠ **2026-08-28 に主張を裏返した。** 以前は「`Alt+↓` で移る / 素の ↓ は
 * 1 回でも移らない」だったが、user 指示で **`Alt+上下` は廃止**され、
 * **素の ↑↓ を端で 2 回**に替わった。だからこの test の役目も変わる ──
 * いま守るのは「**端に着くまでは 1 回も奪わない**」である
 * (移る側は下の 2 本と `tests/adapter/row-swap.test.ts` が見る)。
 *
 * unit(happy-dom)では届かない層: 実ブラウザの textarea は ↓ の**既定動作**で
 * caret を動かす ── `preventDefault` の掛け漏れ・掛けすぎは実機でしか見えない。
 */
test('🔴 複数行の箱の中では、素の ↑↓ が行の移動のまま(奪っていない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\n最初の段落です。\n\n次の段落です。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toHaveValue('最初の段落です。');

  // 複数行にして先頭に caret ── 素の ↓ は**箱の中の移動**のまま(奪っていない)
  await row.fill('1 行目です。\n2 行目です。');
  await row.evaluate((el) => {
    (el as HTMLTextAreaElement).setSelectionRange(0, 0);
  });
  await page.keyboard.press('ArrowDown');
  await expect(row, '素の ↓ で確定してしまった(箱の中を移動できない)').toHaveValue(
    '1 行目です。\n2 行目です。',
  );
  const caret = await row.evaluate((el) => (el as HTMLTextAreaElement).selectionStart);
  expect(caret, '↓ の既定動作(次の行へ)が死んでいる').toBeGreaterThan(0);

  /**
   * 🔴 **1 行目に戻ってから ↑ 1 回では移らない**(#524 の対照群)。
   * ⚠ ここが「端に着いた押下も数える」規則の要 ── 1 回目は**端へ着くだけ**である。
   */
  await page.keyboard.press('ArrowUp');
  await expect(row, '↑ 1 回で前の塊へ飛んだ').toHaveValue('1 行目です。\n2 行目です。');
  expect(errors).toEqual([]);
});

/**
 * 🔴 **長い 1 段落を開いたら、折り返した高さの箱になる**(2026-08-15、user 報告
 * 「1 行の選択をすると表示が適切なサイズのテキストブロックにならないため編集しにくい」)。
 *
 * ⚠ **unit では原理的に届かない** ── happy-dom は版面を持たないので折り返しが
 * 起きない(unit 側は値を差して分岐を走らせるだけ)。ここが**折り返しを本当に
 * 起こせる唯一の場所**である。
 * 🔑 観測点は `rows` ではなく **「先頭が見えていること」**(`scrollTop === 0` かつ
 * 溢れていない)── user が困ったのは箱が文の**途中から**始まって見えたことだった。
 */
test('🔴 長い 1 段落は折り返したぶんだけ箱が伸びる(先頭が隠れない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 900, height: 900 });
  await gotoLive(page);
  const long = `あ${'長い段落の本文です。'.repeat(30)}ん`; // 改行を 1 つも持たない
  await openLive(page, `# 題\n\n${long}\n`);

  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = page.locator('[data-pkc-region="editor-live"] [data-pkc-field="row-source"]');
  await expect(row).toHaveValue(long);

  const m = await row.evaluate((el) => {
    const ta = el as HTMLTextAreaElement;
    return {
      clientHeight: ta.clientHeight,
      scrollHeight: ta.scrollHeight,
      scrollTop: ta.scrollTop,
      lineHeight: Number.parseFloat(getComputedStyle(ta).lineHeight),
    };
  });
  // 前提: この幅で本当に折り返している(折り返していなければ以下は空振りになる)
  expect(m.clientHeight, '折り返していない ── 本文が短すぎて何も測っていない').toBeGreaterThan(
    m.lineHeight * 2,
  );
  // ⚠ `rows` は見ない ── `field-sizing: content` が効くブラウザでは、高さは CSS が決めて `rows` は書かない
  //   (#1467。打鍵のたびの配置を減らすため)。伸びたことは上の高さ(2 行より高い)と下の「溢れていない」で言える
  expect(m.scrollHeight, '箱の中に押し込まれている(溢れている)').toBeLessThanOrEqual(
    m.clientHeight + 1,
  );
  expect(m.scrollTop, '先頭が隠れている(文の途中から見えている)').toBe(0);
  expect(errors).toEqual([]);
});

/**
 * 🔴 **生になった行の幅は、置き換えた塊の幅に揃う**(2026-08-08。紙面フォーマット
 * #102 段 1 のレビューで空いた穴)。
 *
 * 読み幅は**散文だけ**に掛かる allow-list なので、スロット(`[data-pkc-row-slot]`)を
 * 一律に散文の幅へ入れると**表・コードを押した瞬間に編集欄が縮む**。実測(1600px):
 * 表は 1036px で描かれているのに編集欄が 672px になり、106 字の原文が 2 行に
 * 折り返していた。逆に一律で外すと、段落を押した行だけ全幅へ跳ねる。
 *
 * ⚠ **unit では届かない。** 判定は `getComputedStyle(el).maxWidth`(= CSS の
 *   allow-list の結果)を読むので、CSS を持たない happy-dom では常に「上限なし」に
 *   なる ── ここが唯一の門である。
 *
 * 🔴 **左端も見る**(#722 P2-11。着地前レビューの実測で足した)── 幅だけ見ていると、
 *   **押した行が 126px 左へ飛ぶ**変異が生き延びる。実測(直す前):塊 L=127 /
 *   段落の行 L=127 / **表の行 L=0**。原因は、行スロットの余白を
 *   `[data-pkc-row-prose]` の付く行にだけ当てていたこと(印は散文にしか付かない)。
 */
test('🔴 表・コードの行を押しても編集欄が縮まず、左端も塊と揃う', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  await gotoLive(page);
  // 🔑 本文の置き場所の既定は左(2026-12-17)── 左に余白がある状態でだけ「左端の揃い」は判定になるので、中央へ切り替えて見る
  await page.evaluate(() => document.documentElement.setAttribute('data-pkc-prose-align', 'center'));
  const WIDE =
    '| ' + Array.from({ length: 7 }, (_, i) => `第 ${i + 1} 列の見出しがここ`).join(' | ') + ' |';
  // ⚠ `openLive` は描画の完了を `h1` で待つ ── 見出しの無い本文では止まる
  await openLive(
    page,
    `# 題\n\nふつうの段落です。\n\n${WIDE}\n${'|---'.repeat(7)}|\n${WIDE}\n\n\`\`\`\nconst x = 1;\n\`\`\`\n`,
  );

  const live = page.locator('[data-pkc-region="editor-live"]');
  const w = async (sel: string): Promise<number> =>
    Math.round((await live.locator(sel).first().boundingBox())!.width);
  const box = async (): Promise<number> => w('[data-pkc-field="row-source"]');

  /** 生になった行の左端(器の左からの相対)。⚠ 器の padding を含めない。 */
  const slotLeft = async (): Promise<number> =>
    page.evaluate(() => {
      const src = document.querySelector('[data-pkc-field="row-source"]');
      const slot = src?.closest('[data-pkc-row-slot]');
      const host = slot?.closest('.pkc-md-rendered');
      if (slot === null || slot === undefined || host === null || host === undefined)
        throw new Error('前提が崩れている: 生になった行が無い');
      return Math.round(slot.getBoundingClientRect().left - host.getBoundingClientRect().left);
    });
  /** 描かれた塊の左端(同じ基準)。 */
  const blockLeft = async (sel: string): Promise<number> =>
    page.evaluate((q) => {
      // ⚠ 器**そのもの**が `.pkc-md-rendered` である(子孫ではない ── 1 度外した)
      const host = document.querySelector('[data-pkc-region="editor-live"].pkc-md-rendered');
      const el = host?.querySelector(q);
      if (host === null || host === undefined || el === null || el === undefined)
        throw new Error(`前提が崩れている: ${q} が描かれていない`);
      return Math.round(el.getBoundingClientRect().left - host.getBoundingClientRect().left);
    }, sel);

  const proseW = await w('p');
  const tableW = await w('table');
  const codeW = await w('pre');
  const pLeft = await blockLeft('p');
  // ⚠ 表の**見える左端**(中の `table`)で見る ── 塊の器は、近接発光の枠(透明な 2px)のぶん 2px 外へ出ている(Stage 2 PR-2)
  const tLeft = await blockLeft('.pkc-md-block[data-pkc-md-block-kind="table"] table');
  // ⚠ 空振り防止 ── 左に余白が入っている状態でだけ、左端の揃いは判定になる
  expect(pLeft, '器と読み幅が同じで、左端の揃いを見ていない').toBeGreaterThan(20);
  expect(Math.abs(tLeft - pLeft), `表の塊が段落と違う左端に在る(表 ${tLeft} / 段落 ${pLeft})`).toBeLessThanOrEqual(2);
  // ⚠ **空振り防止** ── 散文と表で幅が違うこと(同じなら以下は何も判定していない)
  expect(tableW, '表が散文より広くない(この窓では違いが出ない)').toBeGreaterThan(proseW + 100);

  // 表を押す → 編集欄は表の幅(縮まない)
  await live.locator('table td, table th').first().click({ modifiers: ['ControlOrMeta'] });
  await expect(live.locator('[data-pkc-field="row-source"]')).toBeVisible();
  expect(await box(), '表の編集欄が散文の幅へ縮んだ').toBeGreaterThan(proseW + 100);
  expect(
    Math.abs((await slotLeft()) - tLeft),
    `表を押した行が塊と違う左端へ飛んだ(行 ${await slotLeft()} / 塊 ${tLeft})`,
  ).toBeLessThanOrEqual(2);

  // コード fence も同じ
  // 🔴 打っていない行の Esc は、確認を出さずに閉じる(#1087 E5 の対照群)
  const escDialog = page.locator('[data-pkc-region="app-dialog"]');
  await page.keyboard.press('Escape');
  await expect(live.locator('[data-pkc-field="row-source"]'), '打っていない行の Esc で行が閉じていない').toBeHidden();
  expect(await escDialog.isVisible(), '打っていない行の Esc で確認が出た').toBe(false);
  await live.locator('pre').first().click({ modifiers: ['ControlOrMeta'] });
  await expect(live.locator('[data-pkc-field="row-source"]')).toBeVisible();
  expect(await box(), 'コードの編集欄が散文の幅へ縮んだ').toBeGreaterThan(proseW + 100);
  expect(
    Math.abs((await slotLeft()) - pLeft),
    `コードを押した行が段落と違う左端へ飛んだ(行 ${await slotLeft()} / 段落 ${pLeft})`,
  ).toBeLessThanOrEqual(2);
  expect(codeW, 'コードが散文より広くない').toBeGreaterThan(proseW + 100);

  // 🔴 打った後の Esc は「入力した内容を捨てますか」と聞く(2 列の編集と同じ)。「編集をやめる」で捨てる
  await live.locator('[data-pkc-field="row-source"]').press('End');
  await page.keyboard.type('x');
  await page.keyboard.press('Escape');
  await expect(escDialog, '打った後の Esc で確認が出ない').toBeVisible();
  await expect(escDialog, '確認に「入力した内容を捨てますか」が無い').toContainText('入力した内容を捨てますか');
  await expect(escDialog.getByRole('button', { name: '編集を続ける' })).toBeVisible();
  await escDialog.getByRole('button', { name: '編集をやめる' }).click();
  await expect(escDialog, '「編集をやめる」で確認が閉じていない').toBeHidden();

  // 段落は散文の幅のまま(= 押した行だけ全幅へ跳ねない)
  await live.locator('p').first().click({ modifiers: ['ControlOrMeta'] });
  await expect(live.locator('[data-pkc-field="row-source"]')).toBeVisible();
  expect(await box(), '段落の編集欄が全幅へ跳ねた').toBeLessThan(proseW + 20);
  expect(
    Math.abs((await slotLeft()) - pLeft),
    `段落を押した行が塊と違う左端へ飛んだ(行 ${await slotLeft()} / 段落 ${pLeft})`,
  ).toBeLessThanOrEqual(2);

  expect(errors).toEqual([]);
});

/**
 * 🔴 **設定昇格の visual parity**(#104 第 2 弾)── 設定の「編集の仕方」を
 * split にすると、次の編集から 2 列に戻る。⚠ 「選択欄が在る」で止めない ──
 * 押して、編集の面が実際に切り替わるまで見る(dead control を出さない)。
 */
test('🔴 設定「編集の仕方」= 2 ペインで、次の編集から 2 列に戻る', async ({ page }) => {
  await gotoLive(page);

  // 設定を開いて、本物の選択欄を split にする
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  const select = page.locator('[data-pkc-field="editor-mode-select"]');
  await expect(select).toBeVisible();
  await select.selectOption('split');

  // ノートを作って編集に入る ── 2 列(split)が出て、live は出ない
  await createEntry(page, 'text');
  await expect(page.locator('[data-pkc-region="editor-split"]')).toBeVisible();
  await expect(page.locator('[data-pkc-region="editor-live"]')).toHaveCount(0);
  await expect(page.locator('[data-pkc-field="editor-body"]')).toBeVisible();
  // 🔴 #1221: 2 列でも作った直後は題名に焦点 + 全選択 / 空の欄に案内 / Enter で本文の欄へ
  const title = page.locator('[data-pkc-field="editor-title"]');
  await expect(title, '2 列: 作った直後に題名へ焦点が当たっていない').toBeFocused();
  const len = await title.evaluate((el) => (el as HTMLInputElement).value.length);
  expect(len, '2 列: 既定の題名が入っていない').toBeGreaterThan(0);
  expect(
    await title.evaluate((el) => {
      const i = el as HTMLInputElement;
      return [i.selectionStart, i.selectionEnd];
    }),
    '2 列: 既定の題名が全選択されていない',
  ).toEqual([0, len]);
  await expect(page.locator('[data-pkc-field="editor-body"]')).toHaveAttribute(
    'placeholder',
    'ここをクリックして書き始めます',
  );
  await title.press('Enter');
  await expect(
    page.locator('[data-pkc-field="editor-body"]'),
    '2 列: 題名で Enter を押しても本文の欄へ焦点が移らない',
  ).toBeFocused();

  // 🔴 #1087: 見出しだけの表で、見出しの最後のマスから Tab ── 新しい行は区切りの**下**に入る
  //   (区切りは 2 行目のまま。区切りの上へ入ると表が表でなくなる)
  const body = page.locator('[data-pkc-field="editor-body"]');
  await body.fill('| a | b |\n| --- | --- |');
  await body.evaluate((el) => {
    const t = el as HTMLTextAreaElement;
    t.focus();
    t.setSelectionRange(6, 6); // 見出しの 2 つ目のマス(b)の中
  });
  await page.keyboard.press('Tab');
  const lines = (await body.inputValue()).split('\n');
  expect(lines, '見出し / 区切り / 新しい行 の 3 行になっていない').toHaveLength(3);
  expect(lines[0], '見出しが動いた').toBe('| a | b |');
  expect(lines[1], '区切りが 2 行目のままでない(新しい行が区切りの上に入った)').toBe('| --- | --- |');
  expect(lines[2], '3 行目が新しい空の行でない').toMatch(/^\|\s+\|\s+\|$/);
});

/**
 * 🔴 **文書の情報(frontmatter)を、普通の編集で失わない**(#284)。
 *
 * 🔴 **unit では届かない層**:
 * ① **札が本当に見えているか** ── `display:none` / `[data-pkc-has-frontmatter]` の
 *    噛み合いは happy-dom では読めない(`toBeVisible` は実レイアウトを見る)
 * ② **実マウスで行を押したときに開く原文が、原文のその行か** ── 行の対応は
 *    座標から引くので、1 行ずれていても unit の合成クリックでは同じ答えになる
 */
test('🔴 文書の情報は札に出て、本文の編集で消えない (#284)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '---\ntags: [あ, い]\n---\n# 題\n\n最初の段落です。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  const card = page.locator('[data-pkc-region="live-frontmatter"]');

  // ① 🔴 **札が見えている**(器が潰れていない・display が噛み合っている)
  await expect(card, '情報の札が見えていない').toBeVisible();
  await expect(card.locator('[data-pkc-field="fm-summary"]')).toContainText('tags: あ, い');

  // ② 🔴 **本文には出ていない**(謎の水平線・謎の見出しが無い)
  await expect(live.locator('hr'), '情報が水平線として本文に出ている').toHaveCount(0);
  await expect(live.locator('h1')).toHaveText('題');
  await expect(live.locator('h2'), '情報が見出しとして本文に出ている').toHaveCount(0);

  /**
   * ③ 🔴 **実マウスで段落を押して書き換えても、情報の行を潰さない。**
   * ⚠ ここが 1 行ずれていると、`---` の行が段落として開く。
   */
  await live.locator('p', { hasText: '最初の段落です。' }).click({ modifiers: ['ControlOrMeta'] });
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row, '押した行が原文とずれている').toHaveValue('最初の段落です。');
  await row.fill('書き換えました。');
  await page.keyboard.press('Tab');
  await expect(live.locator('p', { hasText: '書き換えました。' })).toBeVisible();
  // 🔴 札は残っている(= 情報が失われていない)
  await expect(card.locator('[data-pkc-field="fm-summary"]'), '情報が消えた').toContainText(
    'tags: あ, い',
  );

  // ④ 🔴 **札から情報を編集できる**(触れなくしただけにしない)
  await clickReal(page, '[data-pkc-field="fm-edit"]');
  const src = card.locator('[data-pkc-field="fm-source"]');
  await expect(src, '情報の原文が開かない').toBeVisible();
  await expect(src).toHaveValue('---\ntags: [あ, い]\n---');
  await src.fill('---\ntags: [う]\n---');
  await clickReal(page, '[data-pkc-field="fm-commit"]');
  await expect(card.locator('[data-pkc-field="fm-summary"]')).toContainText('tags: う');
  // ⚠ 本文は巻き添えになっていない
  await expect(live.locator('p', { hasText: '書き換えました。' })).toBeVisible();

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **閉じ記号を打っても二重にならない**(2026-08-21、cowork 実機レポート #15)。
 *
 * ⚠ **unit だけでは守れない。** `insertText` は `execCommand('insertText')` を
 *   使い、**happy-dom にはそれが無い**ので unit は必ず fallback 側を通る
 *   (CLAUDE.md §2「環境が持たないから代わりに動く道を書いたら、そちらが本物と
 *   同じ意味論かを必ず確かめる」)。**実打鍵で通るのはここだけ**である。
 *
 * ⚠ そして**この面は打鍵そのものを避けていた** ── この file の別の spec に
 *   「打鍵だと auto pair が閉じてしまうので `fill` で入れる」と注記が在り、
 *   `[` を含む本文を打つ他の smoke は **split の `editor-body`**(auto pair の
 *   無い面)を入力の道具に使っていた。つまり**実打鍵で閉じを打つ経路は、
 *   unit にも smoke にも存在しなかった**。
 *
 * 🔑 観測点は**保存される原文**(行の `value`)── 画面の見た目ではない。
 *   直す前は `tags: [あ, い]]` になり、frontmatter が**警告 0 件で**
 *   `{tags:["あ","い]"]}` と読んでいた(= タグが無言で別物になる)。
 */
test('🔴 実打鍵で括弧を閉じても二重にならない (#299 / cowork #15)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\nもとの段落。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();

  /**
   * ⚠ **空にしてから打つ。** 全選択したまま開き記号を打つと、それは
   *   **囲む**という別の正しい挙動になる(1 稿目はここを取り違えて、
   *   `["あ"]` を「壊れた」と読みかけた ── test の期待の側が誤りだった)。
   */
  const clear = async (): Promise<void> => {
    await row.press('Control+a');
    await row.press('Backspace');
    await expect(row).toHaveValue('');
  };

  // ⚠ **打鍵で入れる**(`fill` にすると auto pair を 1 度も通らない = 空振り)
  await clear();
  await page.keyboard.type('tags: [あ, い]');
  await expect(row, '閉じが二重になった(タグが無言で別物になる形)').toHaveValue(
    'tags: [あ, い]',
  );

  // ⚠ 同字対も見る ── 直す前はこちらのほうが被害が 1 文字多かった
  await clear();
  await page.keyboard.type('"あ"');
  await expect(row, '同字対で新しい対を開いてしまっている').toHaveValue('"あ"');

  // ⚠ 開いたまま閉じないときは、これまでどおり閉じが補われる(壊していない)
  await clear();
  await page.keyboard.type('[');
  await expect(row, '開きの補完まで消してしまった').toHaveValue('[]');

  /**
   * ⚠ **選択があるときは囲む**(通り抜けに巻き込まれていない)。
   * ⚠ **ASCII の対で見る。** Playwright の `type` は全角文字を
   *   `Input.insertText` で入れるので **keydown が飛ばず**、auto pair の経路を
   *   1 度も通らない(2 稿目でここを踏んだ ── `「ここ」` を期待して `「` が返った)。
   *   🔑 全角 4 対の網羅は unit の全数表が持っている。ここは
   *   **実打鍵でしか通らない層**(`execCommand('insertText')`)だけを見る。
   */
  await clear();
  await page.keyboard.type('ここ');
  await row.press('Control+a');
  await page.keyboard.type('[');
  await expect(row, '選んだ文字を囲めていない').toHaveValue('[ここ]');

  /**
   * 🔴 #1852 束 I1(依頼 202)── `(` は普通の文では補い(補った直後の Backspace で両方消える)、
   *   表の行・数式ブロックの中では補わない。⚠ 打鍵で入れる(`fill` は auto pair を通らない)。
   */
  await clear();
  await page.keyboard.type('(');
  await expect(row, '普通の文で `(` の閉じが補われない').toHaveValue('()');
  await page.keyboard.press('Backspace');
  await expect(row, '補った直後の Backspace で両方消えない').toHaveValue('');
  await row.fill('| a | b |');
  await page.keyboard.type('(');
  await expect(row, '表の行で `)` が補われた').toHaveValue('| a | b |(');
  await row.fill('$$\n');
  await page.keyboard.type('(');
  await expect(row, '数式ブロックの中で `)` が補われた').toHaveValue('$$\n(');

  // 🔴 #1852 束 I1(依頼 199)── 1 画面でも箇条書きの空の項目で Enter → 抜けて直前に空行が入る
  await clear();
  await page.keyboard.type('- 牛乳');
  await page.keyboard.press('Enter');
  await expect(row, '1 画面で箇条書きが続かない').toHaveValue('- 牛乳\n- ');
  await page.keyboard.press('Enter');
  await expect(row, '1 画面で空の項目から抜けて空行が入らない').toHaveValue('- 牛乳\n\n');

  /**
   * 🔴 #1852 束 I3(依頼 200)── 表のセルの中の Tab は次のセルへ(行は確定しない)。最後のセルの Tab は今までどおり確定。
   *   観測点は選ばれた字(`selectionStart..End` の切り出し)と、行の欄が開いたままかどうか。
   */
  await row.fill('| a | b |\n| - | - |\n| c | d |');
  await row.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.indexOf('a'), el.value.indexOf('a')));
  await page.keyboard.press('Tab');
  await expect(row, '🔴 表のセルの Tab で行が確定した(次のセルへ進まない)').toBeVisible();
  expect(
    await row.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd)),
    '表のセルの Tab で次のセル(b)が選ばれない',
  ).toBe('b');
  await row.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length - 3, el.value.length - 3));
  await page.keyboard.press('Tab');
  await expect(row, '最後のセルの Tab は今までどおり行の確定').toHaveCount(0);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **読む面を Ctrl(⌘)クリックすると、その塊が開いた状態で編集に入る**
 * (#395 段③。⚠ 割当は #495 で `Alt` → `Ctrl` へ移した)。
 *
 * ⚠ **unit では 1 度も走らない層である** ── 予約(`RowSwap.openAt`)を果たすのは
 *   ワーカーの描き直しが着いた後(`update` → `openPending`)で、happy-dom には
 *   その往復が無い。unit が見ているのは `editOpenAt` が state に載るところまでで、
 *   **押した塊が本当に開くか**はここでしか確かめられない
 *   (CLAUDE.md §2「本命の分岐を、unit は 1 度も通らないことがある」)。
 */
test('🔴 読む面を Ctrl クリックすると、押した段落が開いて編集に入る (#395 段③)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\n最初の段落です。\n\n2 つめの段落です。\n');
  // 読む面へ戻す(ここからが本題)
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const read = page.locator('[data-pkc-field="detail-body"]');
  await expect(read.locator('p').nth(1)).toContainText('2 つめの段落です。');

  // 🔴 2 つめの段落を Ctrl(⌘)クリック(#495 で割当が移った)
  const box = await read.locator('p').nth(1).boundingBox();
  expect(box, '押す所が見えていない').not.toBeNull();
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.keyboard.up('ControlOrMeta');

  // ① 編集に入っている
  const live = page.locator('[data-pkc-region="editor-live"]');
  await expect(live, '編集に入っていない').toBeVisible();
  // ② 🔴 **押した段落が開いている**(先頭の段落ではない ── ここが本題)
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row, '押した塊が開いていない').toHaveValue('2 つめの段落です。', {
    timeout: 8000,
  });
  // ③ 周りは描画のまま(1 面の性質は保たれている)
  await expect(live.locator('h1')).toHaveText('題');
  expect(errors).toEqual([]);
});

/**
 * ⚠ **素のクリックでは入らない**(browse-first の裁定 2026-08-18 を変えない)。
 * 🔑 上の test と**対で置く** ── 片方だけだと「Alt が効いた」のか
 *   「何を押しても編集に入る」のかが区別できない(対照群)。
 */
test('🔴 素のクリックでは編集に入らない (#395 段③ の対照群)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\n最初の段落です。\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const read = page.locator('[data-pkc-field="detail-body"]');
  await expect(read.locator('p').first()).toContainText('最初の段落です。');
  await clickReal(page, '[data-pkc-field="detail-body"] p');
  await expect(
    page.locator('[data-pkc-region="editor-live"]'),
    '素のクリックで編集に入った',
  ).toHaveCount(0);
});

/**
 * 🔴 **表の 1 行を開いても、表は画面に残る**(#423。user 報告 2026-08-26
 * 「インライン編集で複数行のブロックが1行しか表示されないバグあり / 表とかで起きてる」)。
 *
 * 🔴 **unit では届かない層**:器を `<table>` の中へ入れるのは**HTML の parser の
 *   話**である ── `<div>` を入れると実ブラウザは表の外へ追い出すので、
 *   欄がどこにも居なくなる。happy-dom はそこまで真似ない。
 *   そして「表の中の `<textarea>` に本当に打てて、確定がその行だけを変える」かは
 *   実機でしか分からない。
 */
test('🔴 表の行を開いても表は残り、その行だけを直せる (#423)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoLive(page);
  await openLive(page, '# 表\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await expect(live.locator('table'), '表が描かれていない').toHaveCount(1);
  const rowsBefore = await live.locator('tr').count();
  expect(rowsBefore, '前提: 表に複数の行が在る').toBeGreaterThan(1);

  // 2 行目(`| 3 | 4 |`)のセルを押す
  await live
    .locator('tbody tr', { hasText: '3' })
    .first()
    .locator('td')
    .first()
    .click({ modifiers: ['ControlOrMeta'] });
  const box = live.locator('[data-pkc-field="row-source"]');
  await expect(box, '行が開かない').toBeVisible();
  await expect(box).toHaveValue('| 3 | 4 |');

  /**
   * 🔴 **ここが本題** ── 直す前は、押した瞬間に表が丸ごと消えて
   *   1 行の欄だけになっていた。
   */
  await expect(live.locator('table'), '表ごと消えた').toHaveCount(1);
  await expect(live.locator('tr'), '表の行が消えた').toHaveCount(rowsBefore);
  // 🔑 欄は**表の中**に居る(実ブラウザの parser が外へ出していない)
  await expect(
    live.locator('table [data-pkc-row-slot]'),
    '欄が表の外へ出ている(器が表の文法に合っていない)',
  ).toHaveCount(1);
  // ⚠ 触っていない行の字は見えたまま
  await expect(live.locator('table')).toContainText('1');

  // 打てて、確定するとその行だけが変わる
  await box.fill('| 30 | 40 |');
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await expect(live.locator('table')).toContainText('30');
  await expect(live.locator('table'), '触っていない行まで変わった').toContainText('1');
  await expect(live.locator('tr')).toHaveCount(rowsBefore);

  /**
   * ── #2119(同じ道中 ── 新しく起動しない)。1 画面の行の欄は**押した 1 行**しか持たないので、
   *   本文の全部への書き換えは面の持ち主へ頼む(`LIVE_BODY_TRANSFORM_EVENT`)── その配線は実ブラウザでしか通らない。
   */
  const status = page.locator('[data-pkc-region="status"]');
  const wholeBody = async (): Promise<string> => {
    await page.keyboard.press('Escape');
    await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await page.keyboard.press('Control+a');
    const v = await live.locator('[data-pkc-field="row-source"]').inputValue();
    await page.keyboard.press('Escape');
    await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
    return v;
  };
  // ① A-3 表の外(見出しの行の欄)で「表をグラフにする」── 本文は変わらず案内が出て、開いている行は閉じない
  await live.locator('h1').click({ modifiers: ['ControlOrMeta'] });
  await expect(box).toHaveValue('# 表');
  await clickBarMoreItem(page, '[data-pkc-action="table-to-chart"]');
  await expect(status, '表の外で押したのに案内が出ない').toContainText('カーソルを表の中に置いてから押してください');
  await expect(box, '表の外で押したら開いていた行が閉じた').toHaveValue('# 表');
  // ② A-3 表の行の欄(押した 1 行だけ)で押す ── 表に名前が付き、表の下にグラフが入る(打ちかけの字も本文に入る)
  // ⚠ 行を開いたまま別の塊を修飾クリックすると範囲が広がる(S6)── 一度閉じてから 1 行だけを開く
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await live.locator('tbody tr', { hasText: '30' }).first().locator('td').first().click({ modifiers: ['ControlOrMeta'] });
  await expect(box).toHaveValue('| 30 | 40 |');
  await box.fill('| 31 | 40 |');
  await clickBarMoreItem(page, '[data-pkc-action="table-to-chart"]');
  await expect(status).toContainText('表に「表」という名前を付けて、下にグラフを入れました');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  expect(await wholeBody()).toBe(
    '# 表\n\n<!-- dataset: 表 -->\n| a | b |\n|---|---|\n| 1 | 2 |\n| 31 | 40 |\n\n```chart\n{"source": "dataset:表"}\n```',
  );
  // ⚠ 名前のコメントは本文に出ない(描画が隠す)
  await expect(live, '名前のコメントが字のまま出ている').not.toContainText('<!-- dataset');
  // ③ A-1 見出しのブロックを開いて全部選び、帯の「表」── 見出しは残り、その下に表が入る
  await live.locator('h1').click({ modifiers: ['ControlOrMeta'] });
  await expect(box).toHaveValue('# 表');
  await box.evaluate((el) => (el as HTMLTextAreaElement).select());
  await clickReal(page, '[data-pkc-region="format-bar"] [data-pkc-format="table"]');
  await expect(box, '見出しを選んで「表」を押すと見出しが消えた').toHaveValue('# 表\n\n| 項目 | 値 |\n|---|---|\n|  |  |\n');
  // ⚠ caret は入れた表の最初のセル ── そこでの Tab は次のセルへ進む(#1852)ので、外を押して確定する
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await expect(live.locator('h1'), '見出しが消えた').toHaveText('表');
  await expect(live.locator('table')).toHaveCount(2);

  /**
   * ── #2138 ①〜③(実機検証の破綻系。同じ道中 ── 新しく起動しない)。どれも実ブラウザで再現してから直した。
   */
  test.setTimeout(120_000);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(live).toHaveCount(0);
  await createEntry(page, 'text');
  await expect(live).toBeVisible();
  // ③ 空のノートで「全文を編集」── 全文の欄が開く(直す前は空の 1 行の欄のままで、見た目が何も変わらなかった)
  await clickReal(page, '[data-pkc-field="edit-all"]');
  await expect(live.locator('[data-pkc-field="row-source"][data-pkc-row-whole]'), '空のノートで「全文を編集」が開かない').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  // ① GUI だけで: 本文を押す → 帯の「表」→ セルに打つ → 最後のセルで Tab(行の欄が閉じる)→「その他 ▾」→「表をグラフにする」
  await clickReal(page, '[data-pkc-region="editor-live"]');
  await expect(box).toBeVisible();
  await clickReal(page, '[data-pkc-region="format-bar"] [data-pkc-format="table"]');
  await page.keyboard.type('1月');
  await page.keyboard.press('Tab');
  await page.keyboard.type('100');
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]'), '前提: 最後のセルの Tab で行の欄が閉じていない').toHaveCount(0);
  await clickBarMoreItem(page, '[data-pkc-action="table-to-chart"]');
  await expect(status, '行の欄が閉じた後の「表をグラフにする」が断られた').toContainText('表に「表1」という名前を付けて、下にグラフを入れました');
  // 🔴 入れたグラフは編集中にそのまま描かれる(直す前は「データセット『表1』が見つかりません」)
  const chartHost = live.locator('[data-pkc-gpu-chart-src]');
  await expect(chartHost).toHaveCount(1);
  await expect(chartHost, '編集中に入れたグラフが描かれない').toHaveAttribute('data-pkc-gpu-chart-state', 'ready', { timeout: 30_000 });
  await expect(chartHost).not.toHaveAttribute('data-pkc-gpu-chart-error', /.*/);
  expect(await wholeBody()).toBe('<!-- dataset: 表1 -->\n| 項目 | 値 |\n|---|---|\n| 1月 | 100 |\n\n```chart\n{"source": "dataset:表1"}\n```');
  /**
   * 🔴 #2159 §6「行編集で値を変えた直後、プレビューのグラフに旧値が残って見える」── 行を開いて数値を書き換えると、
   *   **確定する前(行を開いたまま)**にグラフが新しい値で引き直される(観測点: 描いている入力の指紋)。
   *   ⚠ 直す前は行を確定するまで打った字が本文に無く、グラフは旧い値のまま描かれていた。
   */
  const hashOf = (): Promise<string | null> => chartHost.getAttribute('data-pkc-gpu-chart-data-hash');
  // ⚠ 直前の `wholeBody()` が全文の欄を開いて閉じるので、グラフの器は描き直されている ── 指紋は評価が返ってから付く
  //   (待たずに読むと、付く前を読んで落ちる。#2177 段 0 のフル smoke で 3 回続けて踏んだ)
  await expect(chartHost, '前提: グラフに入力の指紋が付いていない').toHaveAttribute('data-pkc-gpu-chart-data-hash', /./, { timeout: 30_000 });
  const h100 = await hashOf();
  await live.locator('tbody tr', { hasText: '1月' }).first().locator('td').first().click({ modifiers: ['ControlOrMeta'] });
  await expect(box).toHaveValue('| 1月 | 100 |');
  // 対照群: 開いただけ(値は同じ)ではグラフは変わらない
  await page.waitForTimeout(400);
  expect(await hashOf(), '値を変えていないのにグラフが引き直された').toBe(h100);
  await box.fill('| 1月 | 900 |');
  await expect.poll(hashOf, { message: '行を開いたまま数値を変えても、グラフが旧い値のまま', timeout: 5000 }).not.toBe(h100);
  await expect(box, '前提: 行は開いたまま(確定していない)').toHaveValue('| 1月 | 900 |');
  const h900 = await hashOf();
  // 確定しても同じ値の絵のまま(確定で旧い値へ戻らない)/ 引き直しの印は消えている
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await page.waitForTimeout(400);
  expect(await hashOf(), '確定したらグラフが別の値になった').toBe(h900);
  await expect(chartHost).not.toHaveAttribute('data-pkc-gpu-chart-updating', /.*/);
  // ② リッチ編集: 行頭に | を打つと原文の欄へ切り替わり、Enter で行を足しても表が壊れない /
  //    段落の末尾の Shift+Enter で、続きが前の行にくっつかない(`| 2月 | 150 || 3月 | 180 |` / `一行目二行目` の形にしない)
  await page.evaluate(() => localStorage.setItem('pkc3.editor-mode', 'rich'));
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(live).toHaveCount(0);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-region="editor-live"]');
  const cell = live.locator('[data-pkc-field="rich-cell"]');
  await expect(cell, '前提: リッチ編集のセルで開いていない').toBeVisible();
  await page.keyboard.type('一行目');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('二行目');
  await page.keyboard.press('Escape');
  await expect(cell).toHaveCount(0);
  await expect(live.locator('p').first(), 'Shift+Enter の後の字が前の行にくっついた').toHaveText('一行目\n二行目', { useInnerText: true });
  await live.locator('p').first().click();
  await expect(cell).toBeVisible();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  // ⚠ Enter の後の段落は描き直しの後に開く ── 開いて焦点が来てから打つ
  await expect(cell, 'Enter で次の段落が開かない').toHaveText('');
  await expect(cell).toBeFocused();
  await page.keyboard.type('| 月 | 値 |');
  await expect(box, '行頭の | で原文の欄へ切り替わらない').toHaveValue('| 月 | 値 |');
  for (const line of ['|---|---|', '| 2月 | 150 |', '| 3月 | 180 |']) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
  await page.keyboard.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  const rows = live.locator('table tbody tr');
  await expect(rows, '表の行が 2 行にならない(行が 1 行に潰れた)').toHaveCount(2);
  await expect(rows.nth(0)).toContainText('2月');
  await expect(rows.nth(1)).toContainText('3月');
  await page.evaluate(() => localStorage.removeItem('pkc3.editor-mode'));

  /**
   * ── #2138 ④「編集直後に本文ペインが真っ白になることがある」── 本文を描くワーカーが休んで畳まれた後(`MARKDOWN_WORKER_IDLE_MS`
   *   = 30 秒)に「ノートを編集する」を押すと、起こし直す間、編集の面が空のまま出ていた(実ブラウザで 0 塊が約 60〜290 ms)。
   *   🔑 押した直後から毎フレーム「本文が見えているか」(編集の面に塊が在る、または持ち越した読む面が出ている)を記録する。
   */
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(live).toHaveCount(0);
  await page.waitForTimeout(31_000);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="start-edit"]');
  const blankFrames = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let blank = 0;
        let n = 0;
        const tick = (): void => {
          const pane = document.querySelector<HTMLElement>('[data-pkc-region="editor-live"]');
          const held = document.querySelector<HTMLElement>('[data-pkc-held]');
          const paneShown = pane !== null && pane.style.display !== 'none' && pane.childElementCount > 0;
          const heldShown = held !== null && !(held.getAttribute('style') ?? '').includes('content-visibility') && held.childElementCount > 0;
          if (!paneShown && !heldShown) blank += 1;
          n += 1;
          if (n < 40) requestAnimationFrame(tick);
          else resolve(blank);
        };
        requestAnimationFrame(tick);
      }),
  );
  expect(blankFrames, '編集に入った直後、本文の何も見えないフレームがあった(真っ白)').toBe(0);
  await expect(live.locator('table'), '編集の面が描かれない').toHaveCount(1);
  await expect(page.locator('[data-pkc-held]'), '持ち越した読む面が出たまま').toHaveAttribute('style', /content-visibility:hidden/);

  /**
   * ── #2159 §2「全文を編集」が 2 回無反応で 3 回目に開いた ── 本文を描くワーカーが冷えている(畳まれた後の)最初の描き直しが届く前に
   *   押すと、塊の表がまだ空なのを「空のノート」と読んで隠れた面に空の行を開き、届いた描き直しがそれを閉じていた(押しても何も起きない)。
   *   🔑 最初の描き直しの前に押されたら予約し、着弾後に開く。押した直後からボタンは「開いています…」(`aria-busy`)。
   */
  test.setTimeout(180_000);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(live).toHaveCount(0);
  await page.waitForTimeout(31_000);
  const early = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('[data-pkc-region="detail"] [data-pkc-action="start-edit"]')!.click();
    let pane: HTMLElement | null = null;
    for (let i = 0; i < 30 && pane === null; i += 1) {
      pane = document.querySelector<HTMLElement>('[data-pkc-region="editor-live"]');
      if (pane === null) await new Promise((r) => requestAnimationFrame(r));
    }
    const btn = document.querySelector<HTMLButtonElement>('[data-pkc-region="detail"] [data-pkc-field="edit-all"]');
    const peeking = pane !== null && pane.style.display === 'none' && pane.childElementCount === 0;
    btn?.click();
    return { peeking, busy: btn?.getAttribute('aria-busy') ?? null, label: btn?.textContent ?? '' };
  });
  expect(early.peeking, '最初の描き直しの前に押せていない(対照にならない)').toBe(true);
  expect(early.busy, '押した直後に処理中が分からない').toBe('true');
  expect(early.label).toBe('開いています…');
  const wholeRow = live.locator('[data-pkc-field="row-source"][data-pkc-row-whole]');
  await expect(wholeRow, '最初の描き直しの前に押した「全文を編集」が開かない(空振り)').toBeVisible();
  await expect(wholeRow).toHaveValue(/\|/);
  await expect(wholeRow).toBeFocused();
  const editAllBtn = page.locator('[data-pkc-region="detail"] [data-pkc-field="edit-all"]');
  await expect(editAllBtn).not.toHaveAttribute('aria-busy', 'true');
  await expect(editAllBtn).toHaveText('全文を編集');
  await page.waitForTimeout(800);
  await expect(wholeRow, '開いた全文の欄が後から閉じられた').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);

  /**
   * ── #2174「全文を編集」が開かない/一瞬開いて閉じる(再発)── ブロックを編集したまま**実マウスで 1 回**押す。
   *   実マウスは `mousedown → blur(編集中の塊を確定)→ click` の順なので、押した瞬間は確定の描き直しの着弾待ちの窓にいる。
   *   直す前は行数の変わらない確定のとき古い分割のまま開き、確定で塊の数が変わると**全文の欄の下に最後の段落が二重に残った**
   *   (この箱の Chromium で再現)。本文の写しが外とずれる経路では、着弾が開いたばかりの欄を「外から変わった」で閉じた。
   *   🔑 着弾待ちの間は予約し、着弾後の新しい本文・分割で開く。⚠ `el.click()` ではなく `page.mouse`(blur の順序が本題)。
   */
  const editAllAt = async (): Promise<void> => {
    const b = (await editAllBtn.boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  };
  /** 全文の欄の外に残っている塊(二重に描かれた本文)の字。 */
  const leftovers = (): Promise<string[]> =>
    live.evaluate((el) =>
      [...el.children].filter((c) => !c.hasAttribute('data-pkc-row-slot')).map((c) => (c.textContent ?? '').trim()),
    );
  await editAllAt();
  await expect(wholeRow).toBeVisible();
  await wholeRow.fill('P1行1\nP1行2\nP1行3\n\n次の段落です。\n\n三つ目の段落です。');
  await page.keyboard.press('Tab');
  await expect(live.locator('p', { hasText: '三つ目の段落です。' })).toBeVisible();
  for (const c of [
    // ① 通常ブロックを 1 文字編集(行数・塊の数とも不変)
    { from: '次の段落です。', to: '次の段落です。X', want: 'P1行1\nP1行2\nP1行3\n\n次の段落です。X\n\n三つ目の段落です。' },
    // ② 行数は変えずに段落を 2 つに割る(真ん中の行を空にする)── 直す前は全文の欄の下に「三つ目の段落です。」が残った
    { from: 'P1行1', to: 'P1行1\n\nP1行3', want: 'P1行1\n\nP1行3\n\n次の段落です。X\n\n三つ目の段落です。' },
  ]) {
    await modClickReal(page, live.locator('p', { hasText: c.from }));
    const row = live.locator('[data-pkc-field="row-source"]');
    await expect(row).toBeVisible();
    await row.fill(c.to);
    await editAllAt();
    await expect(wholeRow, `ブロックを編集したまま押した「全文を編集」が開かない(${c.to})`).toBeVisible();
    await expect(wholeRow, '打った字が失われた').toHaveValue(c.want);
    await expect(wholeRow).toBeFocused();
    await page.waitForTimeout(800);
    await expect(wholeRow, `開いた全文の欄が後から閉じられた(${c.to})`).toBeVisible();
    await expect(wholeRow).toHaveValue(c.want);
    expect(await leftovers(), '全文の欄の外に本文の段落が二重に残っている').toEqual([]);
    await expect(editAllBtn, 'ボタンが「開いています…」のまま').toHaveText('全文を編集');
    await page.keyboard.press('Tab');
    await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  }
  // ③ リッチ編集のセルで 1 文字編集したまま押す(セル → 確定 → 全文の原文の欄)
  await page.evaluate(() => localStorage.setItem('pkc3.editor-mode', 'rich'));
  await live.locator('p', { hasText: '三つ目の段落です。' }).click();
  const richCell = live.locator('[data-pkc-field="rich-cell"]');
  await expect(richCell, '前提: リッチ編集のセルで開いていない').toBeVisible();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('R');
  await editAllAt();
  await expect(wholeRow, 'リッチ編集のセルを編集したまま押した「全文を編集」が開かない').toBeVisible();
  await expect(wholeRow).toHaveValue(/三つ目の段落です。R$/);
  await page.waitForTimeout(800);
  await expect(wholeRow, 'リッチ編集から開いた全文の欄が後から閉じられた').toBeVisible();
  expect(await leftovers()).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('pkc3.editor-mode'));

  /**
   * 🔴 **1 画面編集の操作のバー(保存 / やめる / 全文を編集)も、5 つの幅で上限に収まる**(#2177 段 1。標準書 §4.1)。
   *   ⚠ 既存の道中の続き(新しく起動しない)。2 ペインの編集は `copy-body` の道中が見る ── こちらは「全文を編集」が並ぶ側。
   *   スマホの上部のバーに 3 つが並んでも「保存」の 2 字は消えず、戻る・情報とも重ならない。
   */
  // ⚠ 起動時のお知らせはスマホ幅で上の行に重なる ── user と同じに閉じてから幅を変える
  await dismissAnnounce(page);
  for (const width of [1920, 1280, 950, 720, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const chrome = await expectEditChrome(page, width);
    expect(chrome.barActions, `${String(width)}px: 1 画面編集の操作のバーの並びが違う`).toEqual(['commit-edit', 'cancel-edit', 'edit-all']);
  }
  // 版面をまたいでも同じボタンで「全文を編集」が開く(上部のバーへ移した後も受け手は同じ)
  await clickReal(page, '[data-pkc-region="phone-bar"] [data-pkc-field="edit-all"]');
  await expect(wholeRow, 'スマホの上部のバーの「全文を編集」で開かない').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **端で同じ向きに 2 回押すと、隣の塊へ移る**(#524。user 指示 2026-08-28)。
 *
 * > 「**Alt+上下でのテキストボックス移動を廃止、代わりにテキストボックス上端または
 * > 下端の境界では 2 回同じ方向の上下どちらかのカーソルを押すことで次のテキスト
 * > ボックスに移動するようにする**」
 *
 * ⚠ **この test でしか測れない次元が 1 つある** ── **折り返し**である。
 *
 * 🔴 2026-08-15 に一度、素のカーソルで同じことをやって**壊した**:
 *   端の判定を**改行の有無**で書いたので、改行を持たない長い段落では
 *   **箱のどこに居ても隣へ飛んだ**(user 報告の暴発)。原文は折り返して表示される
 *   ので、視覚の途中でも「改行の端」でありうる。
 * ⚠ happy-dom は `↑↓` で caret を動かさないため、unit
 *   (`tests/adapter/row-swap.test.ts`)は**端に居るときの数え方しか見られない**。
 *   折り返しの途中で飛ばないことは、**実ブラウザでしか測れない**
 *   (CLAUDE.md §2「本命の分岐を unit は 1 度も通らないことがある」)。
 */
test('🔴 折り返した長い段落の途中では、↓ を何回押しても隣へ飛ばない (#524)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  // ⚠ 狭くして**確実に折り返させる**(広い窓だと 1 行に収まって次元が消える)
  await page.setViewportSize({ width: 900, height: 900 });
  await gotoLive(page);
  const LONG = `あいうえおかきくけこ${'さしすせそたちつてと'.repeat(24)}`;
  await openLive(page, `# 題\n\n${LONG}\n\nつぎの段落。\n`);

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();

  // 🔴 空振り防止 ── この段落が **改行を持たず、視覚的には何行にも折り返している**
  const shape = await row.evaluate((el) => {
    const ta = el as HTMLTextAreaElement;
    const cs = getComputedStyle(ta);
    return {
      newlines: (ta.value.match(/\n/g) ?? []).length,
      rows: ta.rows,
      lineH: parseFloat(cs.lineHeight) || 0,
      height: ta.clientHeight,
    };
  });
  expect(shape.newlines, '前提: 改行を持つ塊で見ている(この次元を測れていない)').toBe(0);
  expect(
    Math.round(shape.height / Math.max(1, shape.lineH)),
    '前提: 折り返していない(窓が広すぎる ── この次元を測れていない)',
  ).toBeGreaterThan(2);

  // 先頭に caret を置いて ↓ を 4 回 ── **折り返しの中を降りるだけ**で飛ばない
  await row.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 0));
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowDown');
  await expect(
    live.locator('[data-pkc-field="row-source"]'),
    '折り返しの途中で隣の塊へ飛んだ(2026-08-15 の暴発の再来)',
  ).toHaveCount(1);
  await expect(row, '開いている塊が変わった').toHaveValue(LONG);

  // ⚠ ここまで来ても caret は**まだ末尾ではない**(= 端に着いていない)
  const midway = await row.evaluate((el) => {
    const ta = el as HTMLTextAreaElement;
    return { at: ta.selectionStart, len: ta.value.length };
  });
  expect(midway.at, '4 回で末尾まで着いてしまった(折り返しが足りない)').toBeLessThan(midway.len);

  expect(errors).toEqual([]);
});

test('🔴 末尾まで降りてから ↓ をもう 2 回 ── そこで初めて次の塊が開く (#524)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  await openLive(page, '# 題\n\nみじかい段落。\n\nつぎの段落。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeFocused();
  await row.evaluate((el) => {
    const ta = el as HTMLTextAreaElement;
    ta.setSelectionRange(ta.value.length, ta.value.length);
  });

  // 🔴 **対照群 ── 1 回では移らない**(これが無いと「端で必ず飛ぶ」実装でも通る)
  await page.keyboard.press('ArrowDown');
  await expect(row, '1 回目で隣の塊へ飛んだ').toHaveValue('みじかい段落。');

  // 2 回目で移る
  await page.keyboard.press('ArrowDown');
  await expect(
    live.locator('[data-pkc-field="row-source"]'),
    '2 回目でも移らない',
  ).toHaveValue('つぎの段落。', { timeout: 4000 });
  // 移った先の caret は**先頭**(下へ移ったのだから素直な向き)
  expect(
    await live
      .locator('[data-pkc-field="row-source"]')
      .evaluate((el) => (el as HTMLTextAreaElement).selectionStart),
    'caret が先頭に無い',
  ).toBe(0);

  // 🔴 **`Alt+↓` はもう効かない**(2 系統目を残さない)
  await page.keyboard.press('Alt+ArrowDown');
  await expect(
    live.locator('[data-pkc-field="row-source"]'),
    'Alt+↓ がまだ効いている(道が 2 本ある)',
  ).toHaveValue('つぎの段落。');

  expect(errors).toEqual([]);
});

/**
 * 🔴 **1 面では、図を押すと「その図の原文」が開く**(#527 案 A の反対側、2026-08-28)。
 *
 * ⚠ **これは実ブラウザに教わった穴である。** #527 案 A で「図を押すと別窓で実寸」を
 *   入れたとき、印を**全部の面に**付けてしまい、測ったら
 *   **窓が開いて行は開かなかった** ── つまり **1 面で図の原文を直す道を丸ごと奪って**いた。
 * 🔑 読む面は「大きく見る」、1 面は「原文を直す」── **同じ絵でも面によって用が違う**。
 * ⚠ 対照群として**窓が 1 枚も増えないこと**も見る ── 行が開いた上に窓も開く、
 *   という二重発火を見逃さないため。
 */
test('🔴 1 面では、図を押すと原文が開く(別窓は開かない) (#527 案 A)', async ({
  page,
  context,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  const live = page.locator('[data-pkc-region="editor-live"]');
  await clickReal(page, '[data-pkc-region="editor-live"]');
  await live
    .locator('[data-pkc-field="row-source"]')
    .fill('# 図\n\n```mermaid\ngraph TD\n  A["始め"]-->B["終わり"]\n```\n');
  await page.keyboard.press('Tab');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  // 読む面で焼き上がるのを待ってから、編集へ入る
  await expect(
    page.locator('[data-pkc-field="detail-body"] [data-pkc-mermaid-src]'),
  ).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });

  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(
    page.locator('[data-pkc-region="editor-live"] [data-pkc-mermaid-src]'),
  ).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });

  const img = page.locator('[data-pkc-region="editor-live"] [data-pkc-mermaid-src] img');
  expect(
    await img.getAttribute('data-pkc-action'),
    '1 面でも図が別窓の押し所になっている(原文を直す道が消える)',
  ).toBeNull();
  await img.click();

  const row = page.locator('[data-pkc-field="row-source"]');
  await expect(row, '1 面で図を押しても原文が開かない').toBeVisible();
  expect(await row.inputValue(), '開いたのが図の原文ではない').toContain('mermaid');
  expect(context.pages().length, '行が開いたうえに別窓まで開いた').toBe(1);

  expect(errors, errors.join('\n')).toEqual([]);
});

/**
 * 🔴 **インライン編集で「雛形を入れる」を押しても何も起きない**(user 報告 2026-08-28)。
 *
 * > 「インライン編集モードで雛形などの挿入ボタンを押しても何もおこらない /
 * >  no-op 系動作か雛形のモーダルかなんかを描画しようとして
 * >  インライン編集位置からフォーカスが外れてしまっている?」
 *
 * 🔑 **見立てのとおりだった。** `mousedown` の既定が入力欄の焦点を外す →
 * `blur` が行を確定する → **`row-source` が DOM から消える** → `click` の時点で
 * `formatTarget` が書き込む先を見つけられず、**無言で return**。
 *
 * ⚠ **この spec は実ブラウザでしか意味が無い** ── happy-dom は dispatch で `blur` を
 *   飛ばさないので(`row-swap.ts` の注記)、unit では**直す前も緑**になる。
 * ⚠ **2 列の面では再現しない**(`editor-body` は行と違って消えない)ので、
 *   live のまま測る = **この file が正しい置き場**である。
 */
test('🔴 インライン編集中に「雛形を入れる」を押すと、行が閉じずに一覧が出る (user 報告)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);
  await openLive(page, '# 題\n\nさいしょの段落です。\n');

  const live = page.locator('[data-pkc-region="editor-live"]');
  // 行を開く(ここが「インライン編集位置」)
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row, '前提: 行が開いていない(この検査は何も見ていない)').toBeVisible();

  // 🔴 #1982 段 3: 「テンプレートを挿入」は帯の「その他 ▾」の一覧 ── 本文の行に居たまま開き、項目を選んでも行は閉じない
  await clickBarMoreItem(page, '[data-pkc-action="insert-snippet"]');

  /**
   * 🔴 **行が生きたままであること**が肝 ── 直す前はここで `row-source` が
   *   消えており、その結果 handler が書き込む先を失って無言で終わっていた。
   */
  await expect(
    row,
    '🔴 押した瞬間に行が閉じた ── 焦点が外れて書き込む先が消えている(user 報告の形)',
  ).toBeVisible();

  // 🔑 **押した結果が画面に出る**(no-op ではない)。⚠ 選択子は実装から引いた
  //    (`app-dialog.ts` の `DIALOG_REGION` / `pick-snippet`)── 推測で書かない
  await expect(
    page.locator('[data-pkc-region="app-dialog"] [data-pkc-field="pick-snippet"]').first(),
    '雛形の一覧が出ない(押しても何も起きない ── user 報告の形)',
  ).toBeVisible({ timeout: 5000 });

  /**
   * 🔴 **1 面の行の欄で、短縮語 + `Tab` → 雛形が入り、もう 1 回の `Tab` で `${…}` が選ばれる**(#1087)。
   * 新しく起動せず、この道中に足す(binder の `onRowSnippetTab` は `capture` 段で行の確定より先に見る)。
   * 対照群:当たらない字の後の `Tab` は今までどおり行の確定。
   */
  await page.keyboard.press('Escape');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  // 雛形そのものは 2 列で作る(snippet.smoke と同じ手順)。作ったら既定の 1 面へ戻す
  await page.evaluate(() => localStorage.setItem('pkc3.editor-mode', 'split'));
  await createEntry(page, 'snippet');
  const snipBody = page.locator('[data-pkc-field="editor-body"]');
  await expect(snipBody, '雛形が編集の形で開いていない').toBeVisible();
  await snipBody.fill('---\nabbr: addr\n---\n〒100-0000 ${宛名} 様 ${電話}');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await page.evaluate(() => localStorage.removeItem('pkc3.editor-mode'));
  await createEntry(page, 'text');
  // 行を開いてから(行が無いと「雛形を入れる」は一覧を出さない)、雛形が索引に載るまで待つ
  // (一覧は開いた時点の索引を握るので毎回開き直す)
  await clickReal(page, '[data-pkc-region="editor-live"]');
  await expect(live.locator('[data-pkc-field="row-source"]'), '前提: 本文の行が開いていない').toBeVisible();
  const pickRows = page.locator('[data-pkc-field="pick-snippet"]');
  await expect(async () => {
    await clickBarMoreItem(page, '[data-pkc-action="insert-snippet"]');
    await expect(pickRows.first()).toBeVisible();
    const hit = await pickRows.filter({ hasText: 'addr' }).count();
    await page.keyboard.press('Escape');
    await expect(pickRows.first()).toBeHidden();
    expect(hit, '雛形(addr)がまだ索引に載っていない').toBeGreaterThan(0);
  }).toPass({ timeout: 15_000 });
  const row2 = live.locator('[data-pkc-field="row-source"]');
  await expect(row2, '前提: 一覧を閉じた後も行が開いている').toBeVisible();
  // ① 短縮語 + Tab → 行の欄に雛形が入り、行は開いたまま
  await row2.fill('addr');
  await row2.press('End');
  await row2.press('Tab');
  await expect(row2, '短縮語 + Tab で行の欄に雛形が入っていない').toHaveValue('〒100-0000 ${宛名} 様 ${電話}');
  await expect(row2, '雛形を入れたのに行が確定して閉じた').toBeVisible();
  const picked = (): Promise<string> =>
    row2.evaluate((el) => {
      const t = el as HTMLTextAreaElement;
      return t.value.slice(t.selectionStart, t.selectionEnd);
    });
  expect(await picked(), '最初の ${…} が選ばれていない').toBe('${宛名}');
  // ② もう 1 回 Tab → 次の ${…} が選ばれ、行は開いたまま
  await row2.press('Tab');
  await expect(row2, '${…} 送りの Tab で行が閉じた').toBeVisible();
  expect(await picked(), '2 回目の Tab で次の ${…} が選ばれていない').toBe('${電話}');
  // ③ 対照群:当たらない字の後の Tab は、今までどおり行の確定(行が閉じる)
  await row2.fill('zzz');
  await row2.press('End');
  await row2.press('Tab');
  await expect(live.locator('[data-pkc-field="row-source"]'), '当たらない Tab で行が確定しない').toHaveCount(0);

  expect(errors, 'ページ例外が出ている').toEqual([]);
});

/**
 * 🔴 **ノートの中を探す欄**(依頼 163 ③。`Ctrl+F` = 中央ペイン右上の欄)。
 *
 * ⚠ unit(happy-dom)は版面も `CSS.highlights` も持たない ── ここで初めて見える 4 つ:
 *  ① 実キーの `Ctrl+F` が欄を出す(ライブエディタでも読む面でも)
 *  ② 一致が **CSS Highlight に載り**、件数が「n / m」になる
 *  ③ `Enter` で現在の一致が**見える位置**へスクロールされる(`getBoundingClientRect`)
 *  ④ `Esc` で欄が消えて焦点が戻る / `Ctrl+Shift+F` は左の欄 / 狭い幅でも欄が中央ペインより広くならない
 * 🔑 起動は足さず、この file の「ライブ編集 → 保存 → 読む面」の道中に載せる(1 本)。
 */
test('🔴 Ctrl+F でノートの中を探す欄が出る(ライブエディタ・読む面・狭い幅)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLive(page);
  const filler = (n: number): string =>
    Array.from({ length: n }, (_, i) => `詰め物の段落 ${i + 1} です。`).join('\n\n');
  await openLive(page, `# 題\n\nねこが一匹。\n\n${filler(40)}\n\nまたねこ。\n\n${filler(30)}\n\n最後のねこ。\n`);

  const bar = page.locator('[data-pkc-region="note-find"]');
  const input = page.locator('[data-pkc-field="note-find-input"]');
  const count = page.locator('[data-pkc-field="note-find-count"]');
  const hits = (): Promise<number | null> =>
    page.evaluate(
      () =>
        (CSS as unknown as { highlights?: Map<string, { size: number }> }).highlights?.get('pkc-note-find')?.size ??
        null,
    );
  const currentBox = (): Promise<{ top: number; bottom: number; vh: number } | null> =>
    page.evaluate(() => {
      const cur = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('pkc-note-find-current');
      const r = cur ? [...cur][0] : undefined;
      if (!r) return null;
      const b = r.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, vh: window.innerHeight };
    });

  const exercise = async (surface: string): Promise<void> => {
    await expect(bar, `${surface}: 欄が最初から出ている`).toHaveCount(0);
    await page.keyboard.press('Control+f');
    await expect(bar, `${surface}: Ctrl+F で欄が出ない`).toBeVisible();
    await expect(input, `${surface}: 欄に焦点が入らない`).toBeFocused();
    await page.keyboard.type('ねこ');
    await expect(count, `${surface}: 件数が n / m にならない`).toHaveText('1 / 3');
    expect(await hits(), `${surface}: 一致が CSS Highlight に載っていない`).toBe(3);
    // 🔴 Enter で 2 つめ → 3 つめ(末尾)。見える位置にいる
    await page.keyboard.press('Enter');
    await expect(count).toHaveText('2 / 3');
    await page.keyboard.press('Enter');
    await expect(count).toHaveText('3 / 3');
    await expect
      .poll(
        async () => {
          const p = await currentBox();
          return p !== null && p.top >= 0 && p.bottom <= p.vh;
        },
        { message: `${surface}: 現在の一致がスクロールで見える位置に来ない` },
      )
      .toBe(true);
    await page.keyboard.press('Shift+Enter');
    await expect(count, `${surface}: Shift+Enter で前へ戻らない`).toHaveText('2 / 3');
    // 🔴 日本語入力の確定(keyCode 229 の Enter)では送らない
    await input.evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
    });
    await expect(count, `${surface}: 変換確定の Enter で送ってしまった`).toHaveText('2 / 3');
    await page.keyboard.press('Escape');
    await expect(bar, `${surface}: Esc で欄が消えない`).toHaveCount(0);
    expect(await hits(), `${surface}: 閉じたのに塗りが残る`).toBeNull();
    expect(
      await page.evaluate(() => document.activeElement?.closest('[data-pkc-region="note-find"]') ?? null),
      `${surface}: 焦点が欄に残っている`,
    ).toBeNull();
  };

  await exercise('ライブエディタ');
  // 左の欄は Ctrl+Shift+F
  await page.keyboard.press('Control+Shift+F');
  await expect(page.locator('[data-pkc-field="entry-filter"]'), 'Ctrl+Shift+F で左の欄に入らない').toBeFocused();
  await expect(bar).toHaveCount(0);

  // 読む面へ
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"] h1')).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await exercise('読む面');

  // 狭い幅でも欄は中央ペインを覆いきらない
  await page.setViewportSize({ width: 390, height: 800 });
  await page.keyboard.press('Control+f');
  await expect(bar).toBeVisible();
  const w = await page.evaluate(() => ({
    bar: document.querySelector('[data-pkc-region="note-find"]')!.getBoundingClientRect().width,
    center: document.querySelector('[data-pkc-region="center"]')!.getBoundingClientRect().width,
  }));
  expect(w.bar, `狭い幅で欄(${w.bar})が中央ペイン(${w.center})より広い`).toBeLessThanOrEqual(w.center);
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});
