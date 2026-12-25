import { test, expect, type Page } from '@playwright/test';
import { clickReal, collectPageErrors, createEntry, gotoApp, openBrowse, openViewPane } from './helpers';

const PANE = (side: string): string => `[data-pkc-region="dual-pane"][data-pkc-side="${side}"]`;
const ROWS = (side: string): string => `${PANE(side)} [data-pkc-region="dual-table"] tbody tr`;
const row = (page: Page, side: string, title: string) => page.locator(ROWS(side)).filter({ hasText: title });
async function makeFolder(page: Page, title: string): Promise<void> {
  await createEntry(page, 'folder');
  await page.locator('[data-pkc-field="editor-title"]').fill(title);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
}
const toRoot = async (page: Page, side: string): Promise<void> => {
  await clickReal(page, `${PANE(side)} [data-pkc-region="dual-crumbs"] :is(button, a) >> nth=0`);
};

test('probe Q-024 断られた移動の札', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeFolder(page, 'そと');
  await makeFolder(page, 'なか');
  await makeFolder(page, 'おく');
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');
  const status = page.locator('[data-pkc-region="status"]');
  await expect(page.locator(ROWS('left'))).toHaveCount(3);
  // そと > なか > おく
  await row(page, 'right', 'そと').dblclick();
  await page.dragAndDrop(`${ROWS('left')}:has-text("なか")`, PANE('right'));
  await expect(status).toContainText('「そと」へ移しました');
  await row(page, 'right', 'なか').dblclick();
  await page.dragAndDrop(`${ROWS('left')}:has-text("おく")`, PANE('right'));
  await expect(status).toContainText('「なか」へ移しました');
  // なか をゴミ箱へ(左で そと の中へ入って選ぶ)
  await row(page, 'left', 'そと').dblclick();
  await row(page, 'left', 'なか').click();
  await page.keyboard.press('Delete');
  await expect(status).toContainText('ゴミ箱へ移しました');
  await toRoot(page, 'left');
  await toRoot(page, 'right');
  await expect(row(page, 'right', 'おく')).toHaveCount(1);
  await row(page, 'right', 'おく').dblclick();
  await page.waitForTimeout(1500);
  const t0 = Date.now();
  await page.dragAndDrop(`${ROWS('left')}:has-text("そと")`, PANE('right'));
  const snap = async (label: string): Promise<void> => {
    const s = await page.evaluate(() => {
      const st = document.querySelector('[data-pkc-region="status"]');
      return {
        text: (st?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 300),
        undo: document.querySelectorAll('[data-pkc-field="status-undo"]').length,
      };
    });
    console.log('Q024PROBE', label, Date.now() - t0, JSON.stringify(s));
  };
  for (const ms of [300, 1500, 5000, 8000, 11_500, 16_000, 25_000, 32_000]) {
    await page.waitForTimeout(Math.max(0, ms - (Date.now() - t0)));
    await snap(String(ms));
  }
  console.log('Q024ERR', JSON.stringify(errors));
});
