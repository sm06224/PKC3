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


const RACE = (b: string): string =>
  `:::format{.pkc-place x=40 y=40 w=240 h=300}\nえー\n:::\n\n:::format{.pkc-place x=320 y=40 w=240 h=300}\n${b}\n:::\n`;

test('Q-036: 保存を断られた後に別の窓の字が届くと、理由が消えるか', async ({ page, context }) => {
  test.setTimeout(180_000);
  collectPageErrors(page);
  await context.addInitScript(() => {
    try {
      if (window === window.top) localStorage.setItem('pkc3.editor-mode', 'split');
    } catch {
      /* noop */
    }
  });
  await makeNote(page, 'Q036 板', RACE('びー0'));
  const popup = context.waitForEvent('page');
  await clickReal(page, '[data-pkc-action="open-note-window"]');
  const win = await popup;
  await expect(win.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(win.locator('[data-pkc-region="detail"] .pkc-place')).toHaveCount(2, { timeout: 15_000 });
  const out: string[] = [];
  let n = 0;
  for (const delay of [40, 80, 40, 80]) {
    n += 1;
    const b = page.locator('[data-pkc-region="detail"] .pkc-place').nth(1);
    await expect(b).toContainText(`びー${String(n - 1)}`, { timeout: 15_000 });
    await b.dblclick({ position: { x: 20, y: 270 } });
    await expect(field(page)).toHaveCount(1, { timeout: 5000 });
    await page.keyboard.press('Control+a');
    await page.keyboard.type(`うった${String(n)}`);
    await clickReal(win, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
    await win.locator('[data-pkc-field="editor-body"]').fill(RACE(`びー${String(n)}`));
    await Promise.all([
      win.locator('[data-pkc-action="commit-edit"]').click(),
      (async () => {
        await page.waitForTimeout(delay);
        await field(page).press('Enter');
      })(),
    ]);
    await page.waitForTimeout(2000);
    const left = await field(page).count();
    const text = left > 0 && (await note(page).isVisible()) ? await note(page).textContent() : '(見えない)';
    const bText = ((await b.textContent()) ?? '').trim();
    out.push(JSON.stringify({ n, delay, left, text: String(text).slice(0, 60), bText }));
    console.log('Q036', out.at(-1));
    if (left > 0) await page.keyboard.press('Escape');
    await expect(win.locator('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]')).toBeVisible({ timeout: 10_000 });
    if (bText.includes('うった')) {
      await clickReal(win, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
      await win.locator('[data-pkc-field="editor-body"]').fill(RACE(`びー${String(n)}`));
      await clickReal(win, '[data-pkc-action="commit-edit"]');
      await expect(win.locator('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]')).toBeVisible({ timeout: 10_000 });
    }
  }
  console.log('Q036 ALL', out.join(' / '));
  // 欄が残った回(保存を断られた回)で、相手の字(びーn)が届いた後に理由が見えないものは無い
  expect(out.filter((r) => r.includes('"left":1') && r.includes('(見えない)')), 'Q-036: 相手の字が届いた後に理由が消えた').toEqual([]);
});
