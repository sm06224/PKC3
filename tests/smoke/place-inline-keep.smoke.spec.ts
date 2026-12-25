/**
 * 🔴 **付箋の字の欄に打ちかけの字を、黙って消さない**(外部レビュー Q-031・Q-032)── 実ブラウザで見る。
 *
 * ① Q-032: 付箋 A の字の欄に打ちかけのまま、付箋 B をダブルクリックする
 * ② Q-031: 付箋 A の字の欄に打っている間に、別のウィンドウで本文の上に行が足される
 *
 * 観測点は**欄の中の字**(画面に残っているか)と、**保存された本文**(別の付箋を書き換えていないか)。
 */
import { test, expect, type Page } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, useSplitEditor } from './helpers';

test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

const BOARD =
  ':::format{#qa .pkc-place x=40 y=40 w=240 h=100}\nえーの字\n:::\n\n:::format{#qb .pkc-place x=320 y=40 w=240 h=100}\nびーの字\n:::\n';

async function makeBoard(page: Page, title: string, body: string): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.fill('[data-pkc-field="editor-title"]', title);
  await page.fill('[data-pkc-field="editor-body"]', body);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await page.waitForSelector('[data-pkc-action="start-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"][data-pkc-painted]').first()).toBeVisible();
  await expect(page.locator('[data-pkc-region="detail"] #qa'), '台の前提: 付箋が描かれていない').toHaveCount(1, {
    timeout: 15_000,
  });
}

test('🔴 Q-032: 打ちかけのまま別の付箋をダブルクリックしても、打った字は消えない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await makeBoard(page, '付箋の板 Q032', BOARD);
  const inline = page.locator('[data-pkc-region="detail"] [data-pkc-field="place-inline-input"]');
  await page.locator('[data-pkc-region="detail"] #qa').dblclick();
  await expect(inline, '付箋 A の字の欄が開かない').toHaveCount(1, { timeout: 5000 });
  await page.keyboard.press('Control+a');
  await page.keyboard.type('うちかけのじ');
  await expect(inline).toHaveValue('うちかけのじ');
  await page.locator('[data-pkc-region="detail"] #qb').dblclick();
  // 何が見えているかを残す(再現の記録)
  const seen = await inline.evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value));
  test.info().annotations.push({ type: 'q032-fields', description: JSON.stringify(seen) });
  expect(seen.some((v) => v.includes('うちかけのじ')), `打ちかけの字が消えた(いまの欄: ${JSON.stringify(seen)})`).toBe(true);
  expect(errors, 'pageerror が出た').toEqual([]);
});

test('🔴 Q-031: 打っている間に別のウィンドウで上に行が足されても、打った字は消えない', async ({ page, context }) => {
  const errors = collectPageErrors(page);
  // 別のウィンドウでも全文欄(`editor-body`)に打てるよう、2 ペインの編集を context ごとに仕込む(popup の窓にも効く)
  await context.addInitScript(() => {
    try {
      if (window === window.top) localStorage.setItem('pkc3.editor-mode', 'split');
    } catch {
      /* sandbox の frame ── 無関係 */
    }
  });
  await makeBoard(page, '付箋の板 Q031', BOARD);
  const popup = context.waitForEvent('page');
  await clickReal(page, '[data-pkc-action="open-note-window"]');
  const win = await popup;
  const winErrors = collectPageErrors(win);
  await expect(win.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(win.locator('[data-pkc-view-pane="detail"]')).toBeVisible({ timeout: 20_000 });
  await expect(win.locator('[data-pkc-region="detail"] #qa'), '別のウィンドウに付箋が描かれていない').toHaveCount(1, {
    timeout: 15_000,
  });

  const inline = page.locator('[data-pkc-region="detail"] [data-pkc-field="place-inline-input"]');
  await page.locator('[data-pkc-region="detail"] #qa').dblclick();
  await expect(inline, '付箋 A の字の欄が開かない').toHaveCount(1, { timeout: 5000 });
  await page.keyboard.press('Control+a');
  await page.keyboard.type('うっているじ');

  // 別のウィンドウで、本文の先頭に 2 行足して保存する
  await clickReal(win, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  await win.locator('[data-pkc-field="editor-body"]').fill(`上に足した行\n\n${BOARD}`);
  await clickReal(win, '[data-pkc-action="commit-edit"]');
  await expect(win.locator('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]')).toBeVisible({ timeout: 10_000 });

  // 🔑 足した行がこちらの窓へ届くまで待つ ── 届く前に見ると「消えていない」で必ず緑になる
  await expect(page.locator('[data-pkc-region="detail"]'), '足した行がこちらの窓へ届かない').toContainText('上に足した行', {
    timeout: 15_000,
  });
  await page.waitForTimeout(800);
  const seen = await inline.evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value));
  test.info().annotations.push({ type: 'q031-fields', description: JSON.stringify(seen) });
  expect(seen.some((v) => v.includes('うっているじ')), `打っていた字が消えた(いまの欄: ${JSON.stringify(seen)})`).toBe(true);

  // 続けて確定すると、付箋 A に書かれ、付箋 B は書き換わらない
  await inline.first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-region="detail"] #qa'), '確定した字が付箋 A に映っていない').toContainText('うっているじ', {
    timeout: 5000,
  });
  await expect(page.locator('[data-pkc-region="detail"] #qb'), '付箋 B が書き換わった').toContainText('びーの字');
  expect(errors, `主の窓の error: ${errors.join(' / ')}`).toEqual([]);
  expect(winErrors, `別窓の error: ${winErrors.join(' / ')}`).toEqual([]);
});
