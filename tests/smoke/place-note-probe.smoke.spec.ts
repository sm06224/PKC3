/**
 * 調べるための spec(merge しない)── Q-042 / Q-043: 追記欄の「控えていません」の印が、ノートを移る / 答えると、ずれるか。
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


const MARK = '[data-pkc-field="draft-not-kept"]';
type Stored2 = Stored & { append?: boolean };

async function makeNote(p: Page, title: string): Promise<void> {
  await createEntry(p, 'text');
  await p.locator('[data-pkc-field="editor-title"]').fill(title);
  await p.locator('[data-pkc-field="editor-body"]').fill('本文\n');
  await clickReal(p, '[data-pkc-action="commit-edit"]');
  await writesLanded(p);
}
async function openNote(p: Page, title: string): Promise<void> {
  await p.locator('[data-pkc-action="select-entry"][data-pkc-entry]', { hasText: title }).first().click();
  await expect(p.locator('[data-pkc-field="append-input"]')).toBeVisible({ timeout: 10_000 });
}

test('Q-042 / Q-043', async ({ page, context }) => {
  test.setTimeout(150_000);
  await useSplitEditor(page);
  await gotoApp(page);
  await makeNote(page, 'Q042甲');
  await makeNote(page, 'Q042乙');
  await openNote(page, 'Q042甲');
  await page.locator('[data-pkc-field="append-input"]').fill('古い追記');
  await expect.poll(async () => (await storedDrafts(page)).length, { timeout: 10_000 }).toBe(1);
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await useSplitEditor(next);
  await gotoApp(next);
  await expect(next.locator('[data-pkc-region="draft-offer"]')).toBeVisible({ timeout: 15_000 });
  await openNote(next, 'Q042甲');
  const box = next.locator('[data-pkc-field="append-input"]');
  await box.fill('甲の新しい字');
  await next.waitForTimeout(2500);
  const r: Record<string, unknown> = { a_mark: await next.locator(MARK).count() };
  await openNote(next, 'Q042乙');
  await next.waitForTimeout(2500);
  r.b_empty_mark = await next.locator(MARK).count();
  r.b_box = await box.inputValue();
  await box.fill('乙の字');
  await next.waitForTimeout(2500);
  r.b_typed_mark = await next.locator(MARK).count();
  await openNote(next, 'Q042甲');
  await next.waitForTimeout(2500);
  r.a_back_box = await box.inputValue();
  r.a_back_mark = await next.locator(MARK).count();
  r.drafts_before = ((await storedDrafts(next)) as Stored2[]).map((d) => d.body);
  // Q-043: 「消す」で答える
  await clickReal(next, '[data-pkc-region="draft-offer"] [data-pkc-action="discard-draft"]');
  await next.waitForTimeout(10_000);
  r.after_discard_mark = await next.locator(MARK).count();
  r.drafts_after = ((await storedDrafts(next)) as Stored2[]).map((d) => d.body);
  console.log('Q042', JSON.stringify(r));
});
