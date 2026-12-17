import { test, expect, type Page } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, expectReadChrome, useSplitEditor, dismissAnnounce, EDIT_SAVE, EDIT_CANCEL } from './helpers';

/**
 * 🔴 ノート単位のページ設定と印刷レイアウト表示(v4.0 Phase 1 / PR-03。ビジョン 3-A)の実ブラウザ検証。
 *
 * 1. 情報ペインの「ページ設定」から用紙(A4 横)・余白(広い)・字体(明朝)を選ぶ → 前書きに書かれ、本文の器と `@page` に即反映
 * 2. 指定の無い別のノートへ移ると、上書きが漏れずアプリの既定へ戻る
 * 3. 印刷レイアウト表示を入れると、紙のシートの幅・余白・`+++` の改ページの区切りが出て、横に溢れない
 * 4. 「すべてアプリの設定に戻す」で前書きから 4 つのキーが消え、通常表示に戻せる(片道を作らない)
 *
 * ⚠ この file は全文 textarea(`editor-body`)で本文を書き・読むので、2 ペインの編集を明示する。
 */
test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

const PANE = '[data-pkc-region="detail"] > [data-pkc-view-pane="detail"]';
const LAYOUT = '[data-pkc-field="inspector-page-layout"]';
const LAYOUT_BOX = `${LAYOUT} [data-pkc-field="inspector-page-layout-box"]`;

/** 🔴 情報ペインの「ページ設定」は既定で閉じている(気づいた点 2 / 2026-12-17)── 閉じていれば「変える」で開く。 */
async function openLayout(page: Page): Promise<void> {
  if (await page.locator(LAYOUT_BOX).isVisible()) return;
  await clickReal(page, `${LAYOUT} [data-pkc-action="toggle-page-layout"]`);
  await expect(page.locator(LAYOUT_BOX)).toBeVisible();
}

/** ノートを 1 件作って本文を書き、保存する。@returns その lid */
async function makeNote(page: Page, body: string): Promise<string> {
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill(body);
  await clickReal(page, EDIT_SAVE);
  await page.waitForSelector('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  const lid = await page.evaluate(
    () => document.querySelector('[data-pkc-region="sidebar"] [data-pkc-action="select-entry"][data-pkc-entry][data-pkc-selected]')?.getAttribute('data-pkc-entry') ?? null,
  );
  expect(lid, '作ったノートが一覧で選ばれていない').not.toBeNull();
  return lid!;
}

/** いまのノートの原文(前書き込み)を、編集を開いて読む(読んだら編集をやめる)。 */
async function sourceOf(page: Page): Promise<string> {
  await clickReal(page, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await expect(ta).toBeVisible();
  const v = await ta.inputValue();
  await clickReal(page, EDIT_CANCEL);
  await page.waitForSelector('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  return v;
}

async function selectNote(page: Page, lid: string): Promise<void> {
  await clickReal(page, `[data-pkc-region="sidebar"] [data-pkc-action="select-entry"][data-pkc-entry="${lid}"]`);
  await expect(page.locator(`[data-pkc-region="sidebar"] [data-pkc-entry="${lid}"][data-pkc-selected]`)).toHaveCount(1);
}

const paperCss = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.querySelector('style[data-pkc-field="page-paper"]')?.textContent ?? null);

const paraFont = (page: Page): Promise<string> =>
  page.evaluate(() => getComputedStyle(document.querySelector('[data-pkc-field="detail-body"] p')!).fontFamily);

test('🔴 ノートごとのページ設定 → 他のノートへ漏れない → 印刷レイアウト表示 → すべて戻す', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  await gotoApp(page);
  await dismissAnnounce(page);

  const plain = await makeNote(page, '指定の無いノートの段落。\n');
  const target = await makeNote(page, '最初の段落。\n\n+++\n\n改ページの後の段落。\n');

  // 対照群: 既定(A4 縦)のままの器と紙
  await expect(page.locator(PANE)).not.toHaveAttribute('data-pkc-page-format', /.*/);
  expect(await paperCss(page)).toBe('@page{size:A4 portrait}');
  const fontBefore = await paraFont(page);

  // ① 情報ペインの「ページ設定」から選ぶ(1 つ選ぶたびに前書きへ書かれる)
  const layout = page.locator(LAYOUT);
  await expect(layout).toBeVisible();
  // 対照群: 閉じた状態では要約 1 行と「変える」だけ。選択欄は見えない
  await expect(page.locator(LAYOUT_BOX)).toBeHidden();
  await expect(layout.locator('[data-pkc-field="inspector-page-layout-summary"]')).toHaveText('アプリの設定に従う');
  await expect(layout.locator('[data-pkc-action="toggle-page-layout"]')).toHaveAttribute('aria-expanded', 'false');
  await openLayout(page);
  await expect(layout.locator('[data-pkc-action="toggle-page-layout"]')).toHaveAttribute('aria-expanded', 'true');
  await layout.locator('select[data-pkc-note-layout-field="pageFormat"]').selectOption('a4-landscape');
  await expect(page.locator(PANE)).toHaveAttribute('data-pkc-page-format', 'a4-landscape');
  await layout.locator('select[data-pkc-note-layout-field="pageMargin"]').selectOption('wide');
  await expect.poll(() => paperCss(page)).toBe('@page{size:A4 landscape;margin:30mm}');
  await layout.locator('select[data-pkc-note-layout-field="pageFont"]').selectOption('mincho');
  await expect(page.locator(PANE)).toHaveAttribute('data-pkc-note-font', 'mincho');
  await expect.poll(() => paraFont(page)).toContain('Mincho');
  expect(fontBefore).not.toContain('Mincho');
  // 読み幅は器の上でだけ広がる(:root は A4 縦のまま)
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-pkc-page-format'))).toBe('a4-portrait');
  expect(await page.locator(PANE).evaluate((el) => getComputedStyle(el).getPropertyValue('--read-w').trim())).toBe('62rem');
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--font'))).toBe('');
  // 前書きに書かれている
  const src = await sourceOf(page);
  expect(src).toContain('page_format: a4-landscape');
  expect(src).toContain('page_margin: wide');
  expect(src).toContain('page_font: mincho');
  expect(src).toContain('最初の段落。');
  await expect(layout.locator('[data-pkc-action="reset-note-layout"]')).toBeEnabled();
  await expect(layout.locator('[data-pkc-field="inspector-page-layout-summary"]')).toContainText('用紙 A4 横');

  // ② 指定の無いノートへ移ると、上書きが漏れずアプリの既定へ戻る
  await selectNote(page, plain);
  await expect(page.locator(PANE)).not.toHaveAttribute('data-pkc-page-format', /.*/);
  await expect(page.locator(PANE)).not.toHaveAttribute('data-pkc-note-font', /.*/);
  await expect.poll(() => paperCss(page)).toBe('@page{size:A4 portrait}');
  expect(await paraFont(page)).toBe(fontBefore);
  await expect(page.locator(LAYOUT).locator('[data-pkc-action="reset-note-layout"]')).toBeDisabled();

  // ③ 戻って、印刷レイアウト表示を入れる
  await selectNote(page, target);
  await expect(page.locator(PANE)).toHaveAttribute('data-pkc-page-format', 'a4-landscape');
  const toggle = page.locator(`${LAYOUT} [data-pkc-print-layout-choice="on"]`);
  const normal = page.locator(`${LAYOUT} [data-pkc-print-layout-choice="off"]`);
  // 2 択(通常 | 印刷レイアウト): 対照群は「通常」が押された状態
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(normal).toHaveAttribute('aria-pressed', 'true');
  await expect(normal).toHaveText('通常');
  await openLayout(page);
  await clickReal(page, `${LAYOUT} [data-pkc-print-layout-choice="on"]`);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(normal).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toHaveText('印刷レイアウト');
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-pkc-print-layout'))).toBe('1');
  const sheet = await page.evaluate((paneSel) => {
    const pane = document.querySelector<HTMLElement>(paneSel)!;
    const body = pane.querySelector<HTMLElement>('[data-pkc-field="detail-body"]')!;
    const cs = getComputedStyle(body);
    const mm = (n: number): number => (n * 96) / 25.4;
    const hr = body.querySelector('hr.pkc-section-break');
    return {
      width: body.getBoundingClientRect().width,
      paneWidth: pane.clientWidth,
      paperW: mm(297),
      padLeft: Number.parseFloat(cs.paddingLeft),
      pad30: mm(30),
      minHeight: Number.parseFloat(cs.minHeight),
      paperH: mm(210),
      bg: cs.backgroundColor,
      paneBg: getComputedStyle(pane).backgroundColor,
      hrHeight: hr === null ? 0 : hr.getBoundingClientRect().height,
      hrBg: hr === null ? null : getComputedStyle(hr).backgroundColor,
      hrLeft: hr === null ? 0 : hr.getBoundingClientRect().left,
      bodyLeft: body.getBoundingClientRect().left,
      hrLabel: hr === null ? null : getComputedStyle(hr, '::after').content,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      columnsOn: pane.hasAttribute('data-pkc-columns-on'),
    };
  }, PANE);
  expect(Math.abs(sheet.padLeft - sheet.pad30), `紙の内側の余白が 30mm でない(${sheet.padLeft}px)`).toBeLessThan(1);
  expect(Math.abs(sheet.minHeight - sheet.paperH), '紙の高さが A4 横でない').toBeLessThan(1);
  // 幅は min(器, 297mm) ── 器が狭ければ器いっぱい、広ければ紙の幅
  expect(sheet.width).toBeLessThanOrEqual(Math.min(sheet.paneWidth, sheet.paperW) + 1);
  expect(sheet.width, '紙のシートが細すぎる').toBeGreaterThan(Math.min(sheet.paneWidth, sheet.paperW) - 40);
  expect(sheet.bg, '紙の地と作業台の地が同じ').not.toBe(sheet.paneBg);
  // 紙が 2 枚に分かれて見える: 継ぎ目に高さがあり、紙の左端より外へ作業台の地色が広がり、「N ページ目」の字(CSS カウンタ。computed は式のまま返る)が出る
  expect(sheet.hrHeight, '継ぎ目に高さが無い').toBeGreaterThan(8);
  expect(sheet.hrBg, '継ぎ目が作業台の地色でない').toBe(sheet.paneBg);
  expect(sheet.hrLeft, '継ぎ目が紙の左端より外へ出ていない').toBeLessThan(sheet.bodyLeft);
  expect(sheet.hrLabel).toBe('counter(pkc-sheet) " ページ目"');
  expect(sheet.paneOverflow, '器が横に溢れている').toBeLessThanOrEqual(0);
  expect(sheet.docOverflow, 'ページが横に溢れている').toBeLessThanOrEqual(0);
  expect(sheet.columnsOn, '印刷レイアウト表示で横送りの段組みが掛かっている').toBe(false);

  // 印刷のときは紙枠も「改ページ」の字も出ない(改ページは従来どおり)
  await page.emulateMedia({ media: 'print' });
  const printed = await page.evaluate((paneSel) => {
    const body = document.querySelector<HTMLElement>(`${paneSel} [data-pkc-field="detail-body"]`)!;
    const hr = body.querySelector('hr.pkc-section-break')!;
    return {
      shadow: getComputedStyle(body).boxShadow,
      label: getComputedStyle(hr, '::after').content,
      breakAfter: getComputedStyle(hr).breakAfter,
    };
  }, PANE);
  await page.emulateMedia({ media: 'screen' });
  expect(printed.shadow).toBe('none');
  expect(printed.label === 'none' || printed.label === 'normal', `印刷に「ページ目」の字が出る(${printed.label})`).toBe(true);
  expect(printed.breakAfter).toBe('page');

  // 🔴 #2159 §3: 印刷レイアウト表示のまま、表と GPU 図表を含むノートを「編集」で開くと、本文ペインの上部が
  //   真っ白にならない。原因は編集中に裏へ退けておく読む面(`[data-pkc-held]`)へ、印刷レイアウトの
  //   紙の高さ(`min-height`)が掛かり、高さ 0 のはずの読む面が A4 1 枚分の白紙として編集面の上に残っていたこと。
  //   観測点: 読む面の高さ ≒ 0、編集面の先頭の見出し・表・図表が本文ペインの見えている範囲に入っている
  const rich = await makeNote(
    page,
    [
      '# 売上',
      '',
      '| 月 | 値 |',
      '|---|---:|',
      ...Array.from({ length: 6 }, (_, i) => `| ${i + 1}月 | ${i * 10} |`),
      '',
      '```chart live',
      '{"type":"bar","title":"月次","datasets":[{"label":"値","data":[1,2,3,4,5,6]}]}',
      '```',
      '',
      ...Array.from({ length: 20 }, (_, i) => `段落 ${i} の本文です。\n`),
    ].join('\n'),
  );
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-pkc-print-layout'))).toBe('1');
  await expect(page.locator('[data-pkc-field="detail-body"] [data-pkc-gpu-chart-src]').first()).toHaveAttribute('data-pkc-gpu-chart-state', 'ready', { timeout: 15_000 });
  await page.evaluate(() => localStorage.setItem('pkc3.editor-mode', 'rich'));
  await clickReal(page, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  const LIVE = '[data-pkc-region="detail"] [data-pkc-region="editor-live"]';
  await expect(page.locator(LIVE)).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.locator(`${LIVE} table`).count(), { timeout: 15_000 }).toBeGreaterThan(0);
  const top = await page.evaluate((liveSel) => {
    const region = document.querySelector<HTMLElement>('[data-pkc-region="detail"]')!.getBoundingClientRect();
    const live = document.querySelector<HTMLElement>(liveSel)!;
    const held = document.querySelector<HTMLElement>('[data-pkc-region="detail"] [data-pkc-held]');
    const at = (sel: string): number | null => {
      const el = live.querySelector<HTMLElement>(sel);
      return el === null ? null : el.getBoundingClientRect().top;
    };
    return {
      regionTop: region.top,
      regionBottom: region.bottom,
      heldH: held === null ? 0 : held.getBoundingClientRect().height,
      h1: at('h1'),
      table: at('table'),
      chart: at('[data-pkc-gpu-chart-src]'),
    };
  }, LIVE);
  expect(top.heldH, `編集中に退けた読む面が高さを持って白紙として残っている(${top.heldH}px)`).toBeLessThanOrEqual(1);
  for (const [name, y] of [['見出し', top.h1], ['表', top.table], ['図表', top.chart]] as const) {
    expect(y, `編集面に${name}が無い`).not.toBeNull();
    expect(y!, `編集面の${name}が本文ペインの見えている範囲より下にある(${y} / ${top.regionBottom})`).toBeLessThan(top.regionBottom);
    expect(y!, `編集面の${name}が本文ペインより上へ外れている`).toBeGreaterThanOrEqual(top.regionTop - 1);
  }
  await clickReal(page, EDIT_CANCEL);
  await page.waitForSelector('[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  await page.evaluate(() => localStorage.setItem('pkc3.editor-mode', 'split'));
  expect(rich).not.toBe(target);
  await selectNote(page, target);

  // ④ すべてアプリの設定に戻す → 前書きから 4 つのキーが消える。印刷レイアウト表示も切れる(双方向)
  await openLayout(page);
  await clickReal(page, `${LAYOUT} [data-pkc-action="reset-note-layout"]`);
  await expect(page.locator(PANE)).not.toHaveAttribute('data-pkc-page-format', /.*/);
  await expect.poll(() => paperCss(page)).toBe('@page{size:A4 portrait}');
  await expect(page.locator(`${LAYOUT} [data-pkc-action="reset-note-layout"]`)).toBeDisabled();
  await openLayout(page);
  await clickReal(page, `${LAYOUT} [data-pkc-print-layout-choice="off"]`);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(normal).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.hasAttribute('data-pkc-print-layout'))).toBe(false);
  const after = await sourceOf(page);
  expect(after).not.toMatch(/page_(format|margin|columns|font)/);
  expect(after.startsWith('---'), '空の前書きの囲みが残っている').toBe(false);
  expect(after).toBe('最初の段落。\n\n+++\n\n改ページの後の段落。\n');

  /**
   * ⑤ 🔴 閲覧のバーの「表示 ▾」から印刷レイアウト表示を切り替える(#2177 段 0。標準書 §3 ── 常設の 2 択は撤去した)。
   *   オンの間だけ、バーに「印刷レイアウト表示」の表示が出る(押すと通常の表示へ戻る ── 置いた所から外せる)。
   *   PC(1600px)・タブレット(1100px)は「表示 ▾」、スマホ(390px)は「その他」→「表示…」から同じ一覧が開く。
   *   オンの間も上部の操作は 1 段のまま(`expectReadChrome`)。
   */
  await expect(page.locator('[data-pkc-field="bar-print-layout"]'), '常設の 2 択がバーに残っている').toHaveCount(0);
  const chip = page.locator('[data-pkc-bar="read"] > [data-pkc-field="print-layout-chip"]');
  const menu = page.locator('[data-pkc-region="context-menu"]');
  const openViewMenu = async (width: number): Promise<void> => {
    if (width > 720) {
      await clickReal(page, '[data-pkc-bar="read"] > [data-pkc-action="open-view-menu"]');
    } else {
      await clickReal(page, '[data-pkc-region="phone-bar"] [data-pkc-field="phone-menu"]');
      await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="open-view-menu"]');
    }
    await expect(menu.locator('[data-pkc-print-layout-choice="on"]'), `${String(width)}px: 表示の一覧が開かない`).toBeVisible();
  };
  for (const width of [1600, 1100, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(chip, `${String(width)}px: オフなのに印刷レイアウトの表示が出ている`).toBeHidden();
    await openViewMenu(width);
    // いまの状態は一覧の印で読める(通常の表示 = 選ばれている)
    await expect(menu.locator('[data-pkc-print-layout-choice="off"]')).toHaveAttribute('aria-checked', 'true');
    await expect(menu.locator('[data-pkc-print-layout-choice="on"]')).toHaveAttribute('aria-checked', 'false');
    await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-print-layout-choice="on"]');
    await expect(menu, `${String(width)}px: 選んだのに一覧が閉じない`).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-pkc-print-layout'))).toBe('1');
    await expect(chip, `${String(width)}px: オンなのに印刷レイアウトの表示が出ない`).toBeVisible();
    await expect(chip).toHaveAttribute('aria-label', /印刷レイアウト表示/);
    // オンの間も 1 段のまま・横に溢れない・押す所が重ならない
    const chrome = await expectReadChrome(page, width, 'note');
    expect(chrome.barActions, `${String(width)}px: 印刷レイアウトの表示がバーの押し所に数えられていない`).toContain('toggle-print-layout');
    // 一覧の印もオンへ動く(片方だけ古いままにならない)
    await openViewMenu(width);
    await expect(menu.locator('[data-pkc-print-layout-choice="on"]')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    // 表示そのものを押すと通常の表示へ戻り、表示は消える
    await clickReal(page, chip);
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-pkc-print-layout'))).toBe(false);
    await expect(chip, `${String(width)}px: 戻したのに表示が残る`).toBeHidden();
  }

  expect(errors, `console エラー: ${errors.join(' / ')}`).toEqual([]);
});

test('印刷レイアウト表示: スマホの幅では紙の幅に固定せず、横に溢れない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.addInitScript(() => localStorage.setItem('pkc3.print-layout', '1'));
  await gotoApp(page);
  await dismissAnnounce(page);
  await makeNote(page, '段落。\n\n+++\n\n次の段落。\n');
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-pkc-print-layout'))).toBe('1');
  const m = await page.evaluate((paneSel) => {
    const pane = document.querySelector<HTMLElement>(paneSel)!;
    const body = pane.querySelector<HTMLElement>('[data-pkc-field="detail-body"]')!;
    return {
      bodyW: body.getBoundingClientRect().width,
      paneW: pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  }, PANE);
  expect(m.bodyW).toBeLessThanOrEqual(m.paneW + 1);
  expect(m.docOverflow, 'スマホの幅で横に溢れている').toBeLessThanOrEqual(0);
  expect(errors, `console エラー: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 ノートの段組み(page_columns)は通常表示では段組みに、印刷レイアウト表示では紙の中の縦流しになる(設定の画面からも切り替えられる)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 2200, height: 900 });
  await gotoApp(page);
  await dismissAnnounce(page);
  // アプリの段組みは 1 段のまま(既定)── 段組みになるのはノートの指定による
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-pkc-read-columns'))).toBe('1');
  await makeNote(page, `---\npage_columns: 2\n---\n${'段組みで読む段落です。'.repeat(80)}\n`);
  await expect(page.locator(PANE)).toHaveAttribute('data-pkc-note-columns', '2');
  await expect(page.locator(PANE), 'ノートの段組みの指定が効いていない').toHaveAttribute('data-pkc-columns-on', '');

  // 設定の画面の「印刷レイアウト表示」で入れる
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  const box = page.locator('[data-pkc-field="print-layout"]');
  await expect(box).not.toBeChecked();
  await box.check();
  expect(await page.evaluate(() => localStorage.getItem('pkc3.print-layout'))).toBe('1');
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(page.locator(PANE)).toHaveAttribute('data-pkc-sheet-cols', '2');
  await expect(page.locator(PANE), '印刷レイアウト表示で横送りの段組みが残っている').not.toHaveAttribute('data-pkc-columns-on', /.*/);
  const cols = await page.evaluate((paneSel) => {
    const body = document.querySelector<HTMLElement>(`${paneSel} [data-pkc-field="detail-body"]`)!;
    return { count: getComputedStyle(body).columnCount, overflow: body.scrollWidth - body.clientWidth };
  }, PANE);
  expect(cols.count).toBe('2');
  expect(cols.overflow, '紙の中で横に溢れている').toBeLessThanOrEqual(1);
  await expect(page.locator(`${LAYOUT} [data-pkc-print-layout-choice="on"]`)).toHaveAttribute('aria-pressed', 'true');

  // 設定の画面で切る → 横送りの段組みに戻る(双方向)
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(box).toBeChecked();
  await box.uncheck();
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(page.locator(PANE)).toHaveAttribute('data-pkc-columns-on', '');
  await expect(page.locator(PANE)).not.toHaveAttribute('data-pkc-sheet-cols', /.*/);
  expect(errors, `console エラー: ${errors.join(' / ')}`).toEqual([]);
});
