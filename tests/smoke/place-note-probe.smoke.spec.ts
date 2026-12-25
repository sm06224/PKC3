/**
 * 調べるための spec(merge しない)── Q-040: 「控えていません」の知らせが消えた後に気づく手がかりが残るか。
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
  const entry = next.locator('[data-pkc-region="rail"] [data-pkc-field="message-entry"]');
  const label0 = (await entry.getAttribute('aria-label')) ?? '';
  await ta.fill('新しい字\n');
  const status = next.locator('[data-pkc-region="status"]');
  await expect(status).toContainText('控えていません', { timeout: 10_000 });
  const label1 = (await entry.getAttribute('aria-label')) ?? '';
  await next.waitForTimeout(12_000);
  const gone = !((await status.textContent()) ?? '').includes('控えていません');
  await ta.fill('新しい字\nさらに打つ\n');
  await next.waitForTimeout(3000);
  const again = ((await status.textContent()) ?? '').includes('控えていません');
  const label2 = (await entry.getAttribute('aria-label')) ?? '';
  console.log('Q040', JSON.stringify({ label0, label1, gone, again, label2 }));
  expect(label2, 'Q-040: 知らせが消えた後に、未読にも何も残らない').not.toBe(label0);
});
