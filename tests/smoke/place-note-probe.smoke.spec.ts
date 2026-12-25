/**
 * 調べるための spec(merge しない)── Q-035: 確定した後に保存側で断られると、打った字が消えるか。
 * 別のウィンドウで付箋の字を変えて保存するのと、こちらの Enter を競わせる(遅らせ方を変えて何度か)。
 */
import { test, expect, type Page } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, useSplitEditor } from './helpers';

test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});
test.describe.configure({ timeout: 240_000 });

const BODY = (b: string): string =>
  `:::format{.pkc-place x=40 y=40 w=240 h=300}\nえー\n:::\n\n:::format{.pkc-place x=320 y=40 w=240 h=300}\n${b}\n:::\n`;

const field = (p: Page) => p.locator('[data-pkc-region="detail"] [data-pkc-field="place-inline-input"]');

test('Q-035: 確定と別のウィンドウの保存を競わせる', async ({ page, context }) => {
  collectPageErrors(page);
  await context.addInitScript(() => {
    try {
      if (window === window.top) localStorage.setItem('pkc3.editor-mode', 'split');
    } catch {
      /* noop */
    }
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.fill('[data-pkc-field="editor-title"]', 'Q035 板');
  await page.fill('[data-pkc-field="editor-body"]', BODY('びー0'));
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await page.waitForSelector('[data-pkc-action="start-edit"]');
  const popup = context.waitForEvent('page');
  await clickReal(page, '[data-pkc-action="open-note-window"]');
  const win = await popup;
  await expect(win.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(win.locator('[data-pkc-region="detail"] .pkc-place')).toHaveCount(2, { timeout: 15_000 });
  const results: string[] = [];
  let n = 0;
  for (const delay of [0, 0, 5, 10, 20, 40, 80, 0, 5, 10]) {
    n += 1;
    await expect(page.locator('[data-pkc-region="detail"] .pkc-place').nth(1)).toContainText(`びー${String(n - 1)}`, { timeout: 15_000 });
    await page.locator('[data-pkc-region="detail"] .pkc-place').nth(1).dblclick({ position: { x: 20, y: 270 } });
    await expect(field(page)).toHaveCount(1, { timeout: 5000 });
    await page.keyboard.press('Control+a');
    await page.keyboard.type(`うった${String(n)}`);
    // 別のウィンドウで本文を書き換える準備(保存の一歩手前まで)
    await clickReal(win, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
    await win.locator('[data-pkc-field="editor-body"]').fill(BODY(`びー${String(n)}`));
    // 競争: 向こうで保存 → delay ms 後にこちらで Enter
    await Promise.all([
      win.locator('[data-pkc-action="commit-edit"]').click(),
      (async () => {
        await page.waitForTimeout(delay);
        await field(page).press('Enter');
      })(),
    ]);
    await page.waitForTimeout(1500);
    const left = await field(page).count();
    const value = left > 0 ? await field(page).inputValue() : '';
    const err = await page.evaluate(() => document.querySelector('[data-pkc-field="message-entry"]')?.getAttribute('aria-label') ?? '');
    const bText = (await page.locator('[data-pkc-region="detail"] .pkc-place').nth(1).textContent()) ?? '';
    const lost = left === 0 && !bText.includes(`うった${String(n)}`);
    results.push(JSON.stringify({ n, delay, left, value, bText: bText.slice(0, 20), lost, err: err.slice(0, 80) }));
    console.log('Q035', results.at(-1));
    if (left > 0) await page.keyboard.press('Escape');
    await expect(win.locator('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]')).toBeVisible({ timeout: 10_000 });
    // 次の回のために、向こうの字(びーn)が来るのを待つ。こちらが書けていたら、向こうでその字を消して戻す
    if (bText.includes(`うった${String(n)}`)) {
      await clickReal(win, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
      await win.locator('[data-pkc-field="editor-body"]').fill(BODY(`びー${String(n)}`));
      await clickReal(win, '[data-pkc-action="commit-edit"]');
      await expect(win.locator('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]')).toBeVisible({ timeout: 10_000 });
    }
  }
  console.log('Q035 ALL', results.join(' / '));
  expect(results.some((r) => r.includes('"lost":true')), 'Q-035: 打った字が消えた回がある').toBe(false);
});
