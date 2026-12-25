/**
 * 調べるための spec(merge しない)── Q-037: 答えていない控えが残るノートで新しく打った字が控えられるか、知らされるか。
 */
import { test, expect, type Page } from '@playwright/test';
import { clickReal, createEntry, gotoApp, useSplitEditor, writesLanded } from './helpers';

type Stored = { cid: string; lid: string; at: number; body: string; title: string };
async function storedDrafts(page: Page): Promise<Stored[]> {
  const all = await page.evaluate(
    () =>
      new Promise<Stored[]>((resolve) => {
        const req = indexedDB.open('pkc3-drafts', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('drafts')) req.result.createObjectStore('drafts');
        };
        req.onerror = () => resolve([]);
        req.onsuccess = () => {
          const db = req.result;
          const q = db.transaction('drafts').objectStore('drafts').getAll();
          q.onsuccess = () => {
            db.close();
            resolve(q.result as Stored[]);
          };
          q.onerror = () => resolve([]);
        };
      }),
  );
  return all.filter((d) => d.cid !== 'seed');
}

test('Q-037: 答えていない控えのあるノートで新しく打つと', async ({ page, context }) => {
  test.setTimeout(120_000);
  await useSplitEditor(page);
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('Q037控え');
  await page.locator('[data-pkc-field="editor-body"]').fill('もとの字\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await writesLanded(page);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await page.locator('[data-pkc-field="editor-body"]').fill('古い字\n');
  await expect.poll(async () => (await storedDrafts(page)).map((d) => d.body), { timeout: 10_000 }).toEqual(['古い字\n']);
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await useSplitEditor(next);
  await gotoApp(next);
  const offer = next.locator('[data-pkc-region="draft-offer"]');
  await expect(offer).toBeVisible({ timeout: 15_000 });
  // 答えずに、ノートを開いてふつうに編集へ入って打つ
  await next.locator('[data-pkc-action="select-entry"][data-pkc-entry]', { hasText: 'Q037控え' }).first().click();
  await expect(next.locator('[data-pkc-field="detail-body"]')).toContainText('もとの字');
  await clickReal(next, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  const ta = next.locator('[data-pkc-field="editor-body"]');
  await expect(ta).toBeVisible();
  await ta.fill('新しい字\n');
  await next.waitForTimeout(4000);
  const drafts = (await storedDrafts(next)).map((d) => d.body);
  const status = (await next.locator('[data-pkc-region="status"]').textContent().catch(() => '')) ?? '';
  const toasts = await next.locator('[data-pkc-region="toast"], .pkc-toast').allTextContents().catch(() => []);
  const offerVisible = await offer.isVisible();
  console.log('Q037', JSON.stringify({ drafts, offerVisible, status: status.slice(0, 120), toasts }));
  expect(drafts, 'Q-037: 新しく打った字が控えられていない').toContain('新しい字\n');
});
