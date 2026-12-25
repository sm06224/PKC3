/**
 * 調べるための spec(merge しない)── Q-037 の残り(1 画面の編集の行の欄)/ Q-038(追記欄)/ Q-039(欄を開いている間の相手の字)。
 */
import { test, expect, type Page } from '@playwright/test';
import { clickReal, collectPageErrors, createEntry, gotoApp, modClickReal, openMessagePopover, useSplitEditor, writesLanded } from './helpers';

type Stored = { cid: string; lid: string; body: string; title: string };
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
const status = async (p: Page): Promise<string> => ((await p.locator('[data-pkc-region="status"]').textContent().catch(() => '')) ?? '');

test.skip('Q-037 残り: 1 画面の編集で、行の欄に打っている間に「控えていない」が出るか', async ({ page, context }) => {
  test.setTimeout(120_000);
  await gotoApp(page);
  await createEntry(page, 'text');
  const live = page.locator('[data-pkc-region="editor-live"]');
  await clickReal(page, '[data-pkc-region="editor-live"]');
  await live.locator('[data-pkc-field="row-source"]').fill('# 買い物\n牛乳');
  await page.keyboard.press('Tab');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await writesLanded(page);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await live.locator('[data-pkc-field="row-source"]').fill('牛乳 古い字');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await storedDrafts(page)).map((d) => d.body.includes('古い字')), { timeout: 10_000 }).toEqual([true]);
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  await gotoApp(next);
  await expect(next.locator('[data-pkc-region="draft-offer"]')).toBeVisible({ timeout: 15_000 });
  await next.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().click();
  await expect(next.locator('[data-pkc-field="detail-body"]')).toContainText('牛乳');
  await clickReal(next, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  const liveN = next.locator('[data-pkc-region="editor-live"]');
  await modClickReal(next, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await liveN.locator('[data-pkc-field="row-source"]').fill('牛乳 答えずに打った字');
  await next.waitForTimeout(4000);
  const typing = await status(next);
  const focused = await next.evaluate(() => document.activeElement?.getAttribute('data-pkc-field'));
  console.log('Q037B', JSON.stringify({ typing: typing.includes('控えていません'), focused }));
  expect(typing, 'Q-037 残り: 行の欄に打っている間に知らせが出ない').toContain('控えていません');
});

test('Q-038: 追記欄で一度知らせた後、追記を送ってまた打つと知らせるか', async ({ page }) => {
  test.setTimeout(120_000);
  await useSplitEditor(page);
  collectPageErrors(page);
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill('# 本文\n牛乳\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await writesLanded(page);
  const box = page.locator('[data-pkc-field="append-input"]');
  await box.fill('古い追記');
  await expect.poll(async () => (await storedDrafts(page)).map((d) => d.body), { timeout: 10_000 }).toEqual(['古い追記']);
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(page.locator('[data-pkc-region="draft-offer"]')).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().click();
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('牛乳');
  await box.fill('ひとつめ');
  await page.waitForTimeout(3000);
  const first = await status(page);
  // 知らせを × で閉じる(同じ字の知らせは、閉じるまで出し直しても見分けられない)
  await clickReal(page, '[data-pkc-region="status"] [data-pkc-action="dismiss-toast"]');
  await expect(page.locator('[data-pkc-region="status"]')).not.toContainText('控えていません');
  await clickReal(page, '[data-pkc-action="append-entry"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('ひとつめ', { timeout: 10_000 });
  const afterAppend = await status(page);
  await box.fill('ふたつめ');
  await page.waitForTimeout(3000);
  const second = await status(page);
  console.log('Q038', JSON.stringify({ first: first.includes('控えていません'), afterAppend: afterAppend.includes('控えていません'), second: second.includes('控えていません') }));
  expect(second, 'Q-038: 2 つめの追記で知らせない').toContain('控えていません');
});

test.skip('Q-039: 欄を開いている間に別の窓で同じ付箋の字が変わると知らせるか', async ({ page, context }) => {
  test.setTimeout(120_000);
  await useSplitEditor(page);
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
  const BODY = (b: string): string =>
    `:::format{.pkc-place x=40 y=40 w=240 h=300}\nえー\n:::\n\n:::format{.pkc-place x=320 y=40 w=240 h=300}\n${b}\n:::\n`;
  await page.fill('[data-pkc-field="editor-body"]', BODY('びー'));
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await page.waitForSelector('[data-pkc-action="start-edit"]');
  const b = page.locator('[data-pkc-region="detail"] .pkc-place').nth(1);
  await b.dblclick({ position: { x: 20, y: 270 } });
  const field = page.locator('[data-pkc-region="detail"] [data-pkc-field="place-inline-input"]');
  await expect(field).toHaveCount(1, { timeout: 5000 });
  await page.keyboard.press('Control+a');
  await page.keyboard.type('うちかけ');
  const popup = context.waitForEvent('page');
  await clickReal(page, '[data-pkc-action="open-note-window"]');
  const win = await popup;
  await expect(win.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(win.locator('[data-pkc-region="detail"] .pkc-place')).toHaveCount(2, { timeout: 15_000 });
  await clickReal(win, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  await win.locator('[data-pkc-field="editor-body"]').fill(BODY('むこう'));
  await clickReal(win, '[data-pkc-action="commit-edit"]');
  await expect(b, '相手の字が届かない').toContainText('むこう', { timeout: 15_000 });
  await page.waitForTimeout(800);
  const note = page.locator('[data-pkc-region="detail"] [data-pkc-field="place-inline-note"]');
  const shown = (await note.isVisible()) ? await note.textContent() : '(見えない)';
  console.log('Q039', JSON.stringify({ shown, value: await field.inputValue() }));
  expect(shown, 'Q-039: 打っている間に相手の字が届いても何も出ない').toContain('別のタブまたはウィンドウで変わりました');
});
