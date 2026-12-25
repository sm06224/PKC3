/**
 * 調べるための spec(merge しない)── Q-033 / Q-034 を実ブラウザで再現するか。
 */
import { test, expect, type Page } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, useSplitEditor } from './helpers';

test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

async function makeNote(page: Page, title: string, body: string): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.fill('[data-pkc-field="editor-title"]', title);
  await page.fill('[data-pkc-field="editor-body"]', body);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await page.waitForSelector('[data-pkc-action="start-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"][data-pkc-painted]').first()).toBeVisible();
}

const note = (page: Page) => page.locator('[data-pkc-region="detail"] [data-pkc-field="place-inline-note"]');
const field = (page: Page) => page.locator('[data-pkc-region="detail"] [data-pkc-field="place-inline-input"]');

test.describe.configure({ timeout: 90_000 });

test('Q-033: 章の編集で断られた理由が、章の編集をやめた後も欄の下に残るか', async ({ page }) => {
  collectPageErrors(page);
  await makeNote(
    page,
    'Q033 板',
    '## 章A\n\n本文A\n\n## 章B\n\n:::format{.pkc-place x=40 y=300 w=240 h=100}\nもとの字\n:::\n',
  );
  const sticky = page.locator('[data-pkc-region="detail"] .pkc-place').first();
  await sticky.dblclick();
  await expect(field(page)).toHaveCount(1, { timeout: 5000 });
  await page.keyboard.press('Control+a');
  await page.keyboard.type('うったじ');
  console.log('Q033 step: right-click heading');
  await page.locator('[data-pkc-region="detail"] h2', { hasText: '章A' }).click({ button: 'right' });
  console.log('Q033 step: menu');
  await page.locator('[data-pkc-region="context-menu"] button[data-pkc-action="edit-section"]').click();
  await expect(page.locator('[data-pkc-field="section-draft-input"]')).toBeVisible();
  await field(page).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const during = await note(page).textContent();
  await page.locator('[data-pkc-action="cancel-section-draft"]').click();
  await expect(page.locator('[data-pkc-field="section-draft-input"]')).toHaveCount(0);
  await page.waitForTimeout(500);
  const after = (await note(page).isVisible()) ? await note(page).textContent() : '(見えない)';
  test.info().annotations.push({ type: 'q033', description: JSON.stringify({ during, after }) });
  console.log('Q033', JSON.stringify({ during, after }));
  expect(after, `Q-033: 理由が無くなった後も断りの字が残っている: ${String(after)}`).toBe('(見えない)');
});

test('Q-034: 行がずれて断られた後、案内どおりに付箋をダブルクリックすると開き直せるか', async ({ page, context }) => {
  collectPageErrors(page);
  await context.addInitScript(() => {
    try {
      if (window === window.top) localStorage.setItem('pkc3.editor-mode', 'split');
    } catch {
      /* noop */
    }
  });
  const BODY = ':::format{.pkc-place x=40 y=40 w=240 h=300}\nえー\n:::\n\n:::format{.pkc-place x=320 y=40 w=240 h=300}\nびー\n:::\n';
  await makeNote(page, 'Q034 板', BODY);
  const b = page.locator('[data-pkc-region="detail"] .pkc-place').nth(1);
  await b.dblclick();
  await expect(field(page)).toHaveCount(1, { timeout: 5000 });
  await page.keyboard.press('Control+a');
  await page.keyboard.type('うったじ');
  console.log('Q034 step: open window');
  const popup = context.waitForEvent('page');
  await clickReal(page, '[data-pkc-action="open-note-window"]');
  const win = await popup;
  await expect(win.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(win.locator('[data-pkc-region="detail"] .pkc-place')).toHaveCount(2, { timeout: 15_000 });
  await clickReal(win, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  await win.locator('[data-pkc-field="editor-body"]').fill(`上の行\n\n${BODY}`);
  await clickReal(win, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-region="detail"]')).toContainText('上の行', { timeout: 15_000 });
  await page.waitForTimeout(800);
  console.log('Q034 step: enter', await field(page).count());
  await field(page).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const refusal = await note(page).textContent();
  // 案内どおりに付箋 b をダブルクリック
  console.log('Q034 step: dblclick b');
  await page.locator('[data-pkc-region="detail"] .pkc-place').nth(1).dblclick({ position: { x: 20, y: 270 } });
  await page.waitForTimeout(500);
  const afterDbl = await note(page).textContent();
  const value = await field(page).inputValue();
  console.log('Q034', JSON.stringify({ refusal, afterDbl, value }));
  test.info().annotations.push({ type: 'q034', description: JSON.stringify({ refusal, afterDbl, value }) });
  // 開き直せた = 欄の字がいまの付箋の字(びー)になり、断りが消える
  expect(value, `Q-034: 案内どおりにダブルクリックしても開き直せない(断り: ${String(refusal)} / その後: ${String(afterDbl)})`).toBe('びー');
});
