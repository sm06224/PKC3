import { test, expect, type Page } from '@playwright/test';
import { clickReal, collectPageErrors, createEntry, gotoApp, openBrowse, openViewPane } from './helpers';

const PANE = (side: string): string => `[data-pkc-region="dual-pane"][data-pkc-side="${side}"]`;
const ROWS = (side: string): string => `${PANE(side)} [data-pkc-region="dual-table"] tbody tr`;
async function makeNote(page: Page, archetype: string, title: string): Promise<void> {
  await createEntry(page, archetype);
  await page.locator('[data-pkc-field="editor-title"]').fill(title);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
}
const fail = (page: Page, ops: string[]): Promise<void> =>
  page.evaluate((o) => {
    (globalThis as { __pkcProbeFail?: Set<string> }).__pkcProbeFail = new Set(o);
  }, ops);
const snap = async (page: Page, tag: string, label: string): Promise<void> => {
  const s = await page.evaluate(() => {
    const st = document.querySelector('[data-pkc-region="status"]');
    const undo = document.querySelector<HTMLElement>('[data-pkc-field="status-undo"]');
    const rows = (side: string): string[] =>
      [...document.querySelectorAll(`[data-pkc-region="dual-pane"][data-pkc-side="${side}"] [data-pkc-region="dual-table"] tbody tr`)].map(
        (r) => (r.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 30),
      );
    return {
      text: (st?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 260),
      undoVisible: undo !== null && undo.offsetParent !== null,
      left: rows('left'),
      right: rows('right'),
    };
  });
  console.log('P2319', tag, label, JSON.stringify(s));
};
const afterReload = async (page: Page, tag: string): Promise<void> => {
  await fail(page, []);
  await page.reload();
  await page.waitForTimeout(2500);
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');
  await page.waitForTimeout(800);
  await snap(page, tag, 'reloaded');
};

test('probe 2319 ゴミ箱へ移す が断られる', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeNote(page, 'text', 'けすノート');
  await makeNote(page, 'text', 'となりノート');
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');
  await page.locator(ROWS('left')).filter({ hasText: 'けすノート' }).click();
  await fail(page, ['deleteEntry']);
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('ゴミ箱へ移せませんでした', { timeout: 10_000 });
  await snap(page, 'trash', 'refused');
  await fail(page, []);
  const undo = page.locator('[data-pkc-field="status-undo"]');
  if (await undo.isVisible()) {
    await clickReal(page, undo);
    await page.waitForTimeout(1500);
    await snap(page, 'trash', 'after-undo');
  } else console.log('P2319 trash no-undo');
  await page.waitForTimeout(11_000);
  await snap(page, 'trash', '12s');
  await afterReload(page, 'trash');
  console.log('P2319 trash errors', JSON.stringify(errors));
});

test('probe 2319 名前を変える が断られる', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeNote(page, 'text', 'もとの名前');
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');
  await page.locator(ROWS('left')).filter({ hasText: 'もとの名前' }).click();
  await fail(page, ['renameEntry']);
  await page.keyboard.press('F2');
  await page.keyboard.type('あたらしい名前');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('名前を保存できませんでした', { timeout: 10_000 });
  await snap(page, 'rename', 'refused');
  await fail(page, []);
  const undo = page.locator('[data-pkc-field="status-undo"]');
  if (await undo.isVisible()) {
    await clickReal(page, undo);
    await page.waitForTimeout(1500);
    await snap(page, 'rename', 'after-undo');
  } else console.log('P2319 rename no-undo');
  await page.waitForTimeout(11_000);
  await snap(page, 'rename', '12s');
  await afterReload(page, 'rename');
  console.log('P2319 rename errors', JSON.stringify(errors));
});

test('probe 2319 2 ペインのコピー が断られる', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeNote(page, 'folder', 'はこ');
  await makeNote(page, 'text', 'うつすノート');
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');
  await page.locator(ROWS('right')).filter({ hasText: 'はこ' }).dblclick();
  await page.locator(ROWS('left')).filter({ hasText: 'うつすノート' }).click();
  await fail(page, ['persistEntry']);
  await clickReal(page, '[data-pkc-field="dual-copy"]');
  await page.waitForTimeout(2500);
  await snap(page, 'copy', 'refused');
  await fail(page, []);
  const undo = page.locator('[data-pkc-field="status-undo"]');
  if (await undo.isVisible()) {
    await clickReal(page, undo);
    await page.waitForTimeout(1500);
    await snap(page, 'copy', 'after-undo');
  } else console.log('P2319 copy no-undo');
  await page.waitForTimeout(11_000);
  await snap(page, 'copy', '12s');
  await afterReload(page, 'copy');
  console.log('P2319 copy errors', JSON.stringify(errors));
});
