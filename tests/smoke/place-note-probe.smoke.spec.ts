/**
 * 調べるための spec(merge しない)── Q-041: 2 MB 超 / 控えの保存先に書けない時に、控えていないと知らされるか。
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


async function unreadLabel(p: Page): Promise<string> {
  return (await p.locator('[data-pkc-region="rail"] [data-pkc-field="message-entry"]').getAttribute('aria-label')) ?? '';
}

for (const mode of ['small', 'big', 'fail'] as const) {
  test(`Q-041: ${mode}`, async ({ page, context }) => {
    test.setTimeout(150_000);
    if (mode === 'fail') {
      await context.addInitScript(() => {
        const orig = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore['put']>) {
          if (this.name === 'drafts' && (this.transaction.db.name === 'pkc3-drafts')) throw new DOMException('probe', 'QuotaExceededError');
          return orig.apply(this, a);
        } as IDBObjectStore['put'];
      });
    }
    await useSplitEditor(page);
    await gotoApp(page);
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-title"]').fill('Q041' + mode);
    const big = mode === 'big' ? 'あ'.repeat(750_000) + '\n' : 'もとの字\n';
    await page.locator('[data-pkc-field="editor-body"]').fill(big);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
    await writesLanded(page);
    await clickReal(page, '[data-pkc-action="start-edit"]');
    const ta = page.locator('[data-pkc-field="editor-body"]');
    const label0 = await unreadLabel(page);
    await ta.fill(big + '打った字\n');
    await page.waitForTimeout(6000);
    const status = (await page.locator('[data-pkc-region="status"]').textContent()) ?? '';
    const label1 = await unreadLabel(page);
    const drafts = (await storedDrafts(page)).length;
    await page.close({ runBeforeUnload: false });
    const next = await context.newPage();
    await useSplitEditor(next);
    await gotoApp(next);
    await next.waitForTimeout(4000);
    const offer = await next.locator('[data-pkc-region="draft-offer"]').isVisible();
    console.log('Q041', mode, JSON.stringify({ label0, label1, drafts, offer, status: status.slice(0, 80) }));
  });
}
