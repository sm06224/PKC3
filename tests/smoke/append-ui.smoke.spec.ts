import { test, expect, type Page } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, expectStdBar } from './helpers';

/**
 * 🔴 **追記欄の「入り先」は、見出しの長さで押す物を動かさない**(#496。
 * user 報告 2026-08-27)。
 *
 * > センターペイン下部の追記I/Fは**選択リストが見出しサイズに合わせて横幅を変える**
 * > ため使えない。**見出し選択リストはテキストボックスの上に置いて**欲しい。
 *
 * ## ⚠ 直す前に測った(issue の指示「思い込みで直さない」)
 *
 * `app.css` に `[data-pkc-field='append-target']` の規則は **1 つも無かった**ので、
 * `<select>` は UA 既定の内容依存幅(いちばん長い option の幅)になる。しかも
 * `append-form` は `display: flex` の**横 1 列**で `<select>` が**先頭**に居るため:
 *
 * - 見出しが長いノートを開くと `<select>` が広がる
 * - 隣の `append-input`(`flex: 1`)が縮み、「追記」「元に戻す」が**右へ動く**
 *
 * = **ノートを変えるたびに押す物の位置が変わる**(user の「使えない」)。
 *
 * ## 🔴 unit では原理的に届かない
 *
 * 幅も上下も `boundingBox()` の話で、CSS を持たない happy-dom では**全部 0** である。
 * ここが唯一の門になる。
 */

/** 追記欄が出るまで(= ノートを作って本文を入れて、読む面へ戻る)。 */
async function makeNote(page: Page, body: string): Promise<void> {
  await createEntry(page, 'text');
  const live = page.locator('[data-pkc-region="editor-live"]');
  await expect(live).toBeVisible();
  await clickReal(page, '[data-pkc-region="editor-live"]');
  await live.locator('[data-pkc-field="row-source"]').fill(body);
  await page.keyboard.press('Tab');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="append-target"]')).toBeVisible();
}

/** 短い見出しの本文 / 長い見出しの本文。⚠ **段の数と件数は揃える**(差を字の長さだけにする)。 */
const SHORT = '# 一\n\n本文です。\n\n## 二\n\n本文です。';
const LONG =
  '# ' +
  'とても長い見出しの字がここに延々と並びます'.repeat(2) +
  '\n\n本文です。\n\n## ' +
  'こちらも同じくらい長い見出しの字がここに延々と並びます'.repeat(2) +
  '\n\n本文です。';

test('🔴 入り先のリストは、見出しが長くなっても幅を変えない (#496)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  const target = page.locator('[data-pkc-field="append-target"]');
  const input = page.locator('[data-pkc-field="append-input"]');
  const send = page.locator('[data-pkc-action="append-entry"]');

  await makeNote(page, SHORT);
  const shortSel = (await target.boundingBox())!;
  const shortInput = (await input.boundingBox())!;
  const shortSend = (await send.boundingBox())!;

  await makeNote(page, LONG);
  /**
   * ⚠ **空振り防止** ── 長いほうの一覧に**本当に長い字が載っている**こと。
   * 載っていなければ(見出しを拾えていない等)、以下は「同じ幅の空 2 つ」を
   * 比べているだけになる。
   */
  await expect(target.locator('option').nth(1)).toHaveText(/とても長い見出し/);
  const longSel = (await target.boundingBox())!;
  const longInput = (await input.boundingBox())!;
  const longSend = (await send.boundingBox())!;

  // ① 🔴 リストの幅が変わらない(器に固定されている)
  expect(
    Math.abs(longSel.width - shortSel.width),
    `入り先のリストが見出しの長さで伸びた(${shortSel.width} → ${longSel.width})`,
  ).toBeLessThan(2);

  // ② 🔴 打つ欄と「追記」ボタンが動かない(押す物の位置が変わらない)
  expect(
    Math.abs(longInput.x - shortInput.x),
    `打つ欄が横へ動いた(${shortInput.x} → ${longInput.x})`,
  ).toBeLessThan(2);
  expect(
    Math.abs(longSend.x - shortSend.x),
    `「追記」が横へ動いた(${shortSend.x} → ${longSend.x})`,
  ).toBeLessThan(2);

  // 🔴 #1443: 入り先のリストは丸いピル。見出しを選ぶと「選んだ」と分かる印が付き、戻すと外れる
  const look = (): Promise<{ radius: number; chosen: string | null }> =>
    target.evaluate((el) => ({
      radius: parseFloat(getComputedStyle(el).borderTopLeftRadius),
      chosen: el.getAttribute('data-pkc-target-chosen'),
    }));
  const first = await look();
  expect(first.radius, '入り先のリストが丸くない(ピルの規則が届いていない)').toBeGreaterThan(10);
  expect(first.chosen, '何も選んでいないのに「選んだ」印が付いている').toBeNull();
  await target.selectOption({ index: 1 });
  await expect.poll(async () => (await look()).chosen, { message: '見出しを選んだのに印が付かない' }).not.toBeNull();
  await target.selectOption({ index: 0 });
  await expect.poll(async () => (await look()).chosen, { message: '末尾へ戻しても印が残る' }).toBeNull();

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **コンポーザーカード**(#2170 段 1。#1890 の「枠 1 つの中」を受け継ぎ、#496 の元の希望「リストは打つ欄の上」へ)。
 *   上段: 追記先のチップ / 中段: 打つ欄 / 下段: 1 段のバー(左 `＋`・右 円形の送信)。
 *
 * ⚠ 「DOM で前に在る」ではなく**画面で打つ欄の上・カードの内側**に在ることを見る。
 * ⚠ 新しい起動はしない(起動の予算)── 下段の 5 幅の寸法・`＋` の一覧・円形の送信までこの 1 本で通す。
 */
test('🔴 追記欄はカード: 追記先は上段・打つ欄・1 段の下段(`＋` と円形の送信)が 5 幅で収まる (#1890 / #2170)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeNote(page, SHORT);

  const sel = (await page.locator('[data-pkc-field="append-target"]').boundingBox())!;
  const input = (await page.locator('[data-pkc-field="append-input"]').boundingBox())!;
  expect(
    sel.y + sel.height,
    `追記先が打つ欄の上に無い(list.bottom=${sel.y + sel.height} / input.top=${input.y})`,
  ).toBeLessThanOrEqual(input.y + 1);
  // カードの内側に部品が収まっている(「元に戻す」は追記が通るまで出ないので、ここでは見ない)
  const frame = (await page.locator('[data-pkc-field="append-form"]').boundingBox())!;
  const sendBox = (await page.locator('[data-pkc-action="append-entry"]').boundingBox())!;
  const plusBox = (await page.locator('[data-pkc-action="open-append-menu"]').boundingBox())!;
  for (const [name, b] of [
    ['追記先', sel],
    ['追記', sendBox],
    ['＋', plusBox],
  ] as const) {
    expect(b.x, `${name}がカードの左にはみ出た`).toBeGreaterThanOrEqual(frame.x - 1);
    expect(b.x + b.width, `${name}がカードの右にはみ出た`).toBeLessThanOrEqual(frame.x + frame.width + 1);
    expect(b.y, `${name}がカードの上にはみ出た`).toBeGreaterThanOrEqual(frame.y - 1);
    expect(b.y + b.height, `${name}がカードの下にはみ出た`).toBeLessThanOrEqual(frame.y + frame.height + 1);
  }
  expect(sendBox.y, '送信が打つ欄の下(下段)に無い').toBeGreaterThanOrEqual(input.y + input.height - 1);
  expect(sendBox.x, '送信が下段の右(`＋` より右)に無い').toBeGreaterThan(plusBox.x + plusBox.width);
  // 🔴 カードの見た目(角丸・ヘアライン・`position: relative` の 1 枚の境界)と円形の送信
  const look = await page.evaluate(() => {
    const f = getComputedStyle(document.querySelector('[data-pkc-field="append-form"]')!);
    const s = document.querySelector<HTMLElement>('[data-pkc-action="append-entry"]')!;
    const sc = getComputedStyle(s);
    return {
      radius: parseFloat(f.borderTopLeftRadius),
      border: parseFloat(f.borderTopWidth),
      position: f.position,
      sendRadius: parseFloat(sc.borderTopLeftRadius),
      sendW: s.getBoundingClientRect().width,
      sendH: s.getBoundingClientRect().height,
      sendBg: sc.backgroundColor,
      sendOpacity: parseFloat(sc.opacity),
    };
  });
  expect(look.radius, 'カードが丸くない').toBeGreaterThanOrEqual(8);
  expect(look.border, 'カードにヘアラインが無い').toBeGreaterThan(0);
  expect(look.position, '段 2 の飾りの土台(position: relative)が無い').toBe('relative');
  expect(Math.abs(look.sendW - look.sendH), '送信が円形でない(幅と高さが違う)').toBeLessThan(1);
  expect(look.sendRadius, '送信が円形でない').toBeGreaterThanOrEqual(look.sendW / 2 - 1);
  expect(look.sendBg, '送信に主の塗りが無い').not.toBe('rgba(0, 0, 0, 0)');
  expect(look.sendOpacity, '空なのに送信が淡くない').toBeLessThan(0.9);

  /**
   * 🔴 **手で高さを決めていなければ、打った行数に合わせて伸びる**(#1443)。
   * 上限で止まり、押す物(追記ボタン)の左右の位置と、追記先の位置は動かない。
   */
  const field = page.locator('[data-pkc-field="append-input"]');
  const send = page.locator('[data-pkc-action="append-entry"]');
  const sendBefore = (await send.boundingBox())!;
  await field.fill('一行');
  await expect
    .poll(async () => send.evaluate((el) => parseFloat(getComputedStyle(el).opacity)), {
      message: '字を打っても送信が鮮やかにならない',
    })
    .toBeGreaterThan(0.9);
  const h1 = (await field.boundingBox())!.height;
  await field.fill(Array.from({ length: 6 }, (_, i) => `行${i}`).join('\n'));
  const h6 = (await field.boundingBox())!.height;
  expect(h6, `6 行打っても伸びない(${h1} → ${h6})`).toBeGreaterThan(h1 + 40);
  await field.fill(Array.from({ length: 12 }, (_, i) => `行${i}`).join('\n'));
  const h12 = (await field.boundingBox())!.height;
  expect(h12, `12 行で 6 行より伸びていない(${h6} → ${h12})`).toBeGreaterThan(h6 + 40);
  await field.fill(Array.from({ length: 80 }, (_, i) => `行${i}`).join('\n'));
  const h80 = (await field.boundingBox())!.height;
  expect(Math.abs(h80 - h12), `12 行の上限で止まらない(${h12} → ${h80})`).toBeLessThanOrEqual(2);
  const selAfter = (await page.locator('[data-pkc-field="append-target"]').boundingBox())!;
  const fieldAfter = (await field.boundingBox())!;
  expect(selAfter.y + selAfter.height, '伸びた欄が追記先に被った').toBeLessThanOrEqual(fieldAfter.y + 1);
  expect((await send.boundingBox())!.y, '伸びた欄が下段に被った').toBeGreaterThanOrEqual(
    fieldAfter.y + fieldAfter.height - 1,
  );
  expect(
    Math.abs((await send.boundingBox())!.x - sendBefore.x),
    '伸びたら追記ボタンが左右に動いた',
  ).toBeLessThan(2);
  await field.fill('');
  const hEnd = (await field.boundingBox())!.height;
  expect(Math.abs(hEnd - h1), `空にしても元の高さへ戻らない(${h1} → ${hEnd})`).toBeLessThan(2);

  /**
   * 🔴 **季節の演出(#2170 段 2)を出したまま**、5 幅を測る ── 既定は「自動」なので季節を固定して確かめる(暦に依らない)。
   *   `演出を隠す ×` も下段に並ぶ(1 段・重なり無し・36px は `expectStdBar` が測る)。
   */
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await page.locator('[data-pkc-append-season-value="spring"]').click();
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="detail"]');
  const season = page.locator('[data-pkc-field="append-season"]');
  const hide = page.locator('[data-pkc-action="hide-append-season"]');
  await expect(season, '季節の演出が出ない').toBeVisible();
  await expect(season).toHaveAttribute('data-pkc-season', 'spring');
  await expect(season).toHaveAttribute('data-pkc-season-running', '');
  await expect(hide).toBeVisible();
  // 🔴 粒を本当に描いている(帯の画素が 0 でない)
  await expect
    .poll(
      async () =>
        season.evaluate((c: HTMLCanvasElement) => {
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) n += 1;
          return n;
        }),
      { message: '季節の演出の帯に何も描かれていない' },
    )
    .toBeGreaterThan(0);
  // 🔴 押す所を塞がない ── 帯の上(追記先のチップ・打つ欄の頭)を指すと、帯ではなく下の物に当たる
  const hits = await page.evaluate(() => {
    const at = (sel: string, dy: number): string => {
      const r = document.querySelector(sel)!.getBoundingClientRect();
      const e = document.elementFromPoint(r.left + r.width / 2, r.top + dy);
      return e?.closest('[data-pkc-field]')?.getAttribute('data-pkc-field') ?? String(e?.tagName);
    };
    const c = getComputedStyle(document.querySelector('[data-pkc-field="append-season"]')!);
    return { target: at('[data-pkc-field="append-target"]', 6), input: at('[data-pkc-field="append-input"]', 4), pe: c.pointerEvents, aria: document.querySelector('[data-pkc-field="append-season"]')!.getAttribute('aria-hidden') };
  });
  expect(hits, '季節の演出が押す所を塞いでいる').toEqual({ target: 'append-target', input: 'append-input', pe: 'none', aria: 'true' });
  // 🔴 5 幅とも、演出を出したまま画面が横にはみ出さず、帯はカードの幅に収まる
  for (const w of [1920, 1280, 950, 720, 390]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const fit = await page.evaluate(() => {
      const f = document.querySelector<HTMLElement>('[data-pkc-field="append-form"]')!.getBoundingClientRect();
      const c = document.querySelector<HTMLElement>('[data-pkc-field="append-season"]')!.getBoundingClientRect();
      return {
        overX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        left: c.left - f.left,
        right: f.right - c.right,
        shown: c.width > 0,
      };
    });
    expect(fit.overX, `${w}px: 季節の演出を出すと画面が横にはみ出す`).toBeLessThanOrEqual(0);
    expect(fit.shown, `${w}px: 演出が出ていない`).toBe(true);
    expect(fit.left, `${w}px: 帯がカードの左へはみ出す`).toBeGreaterThanOrEqual(0);
    expect(fit.right, `${w}px: 帯がカードの右へはみ出す`).toBeGreaterThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // 🔴 下段は 5 幅とも 1 段・44px 以下・はみ出し / 重なり無し・スマホは 36px 以上(標準書 #2177 §2・§5)
  await expectStdBar(page, '[data-pkc-field="append-bar"]', '追記欄の下段', { minIconOnly: 2 });
  // カードそのものも横にはみ出さない(5 幅を回した後の元の幅で)
  const over = await page.evaluate(() => {
    const f = document.querySelector<HTMLElement>('[data-pkc-field="append-form"]')!;
    return f.scrollWidth - f.clientWidth;
  });
  expect(over, 'カードが横にはみ出す').toBeLessThanOrEqual(0);

  // 🔴 `＋` → 一覧(アイコン + 名前)→ チェック項目 / 今日の日付が打つ欄に入る → 円形の送信で本文へ追記される
  await field.fill('牛乳');
  await clickReal(page, '[data-pkc-action="open-append-menu"]');
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '`＋` を押しても一覧が出ない').toBeVisible();
  // 🔴 追記欄は画面の下端 ── 一覧は `＋` の上へ開く(下へ開くと端で折り返され、`＋` と打つ欄を覆う)
  const menuBox = (await menu.boundingBox())!;
  const plusNow = (await page.locator('[data-pkc-action="open-append-menu"]').boundingBox())!;
  expect(menuBox.y + menuBox.height, '一覧が `＋` の上に開かず、`＋` に被った').toBeLessThanOrEqual(plusNow.y + 1);
  await expect(menu.getByRole('menuitem')).toHaveCount(7);
  await expect(menu.getByRole('menuitem').first().locator('[data-pkc-icon]')).toHaveCount(1);
  await menu.getByRole('menuitem', { name: 'チェック項目(タスク)を挿入' }).click();
  await expect(menu).toBeHidden();
  await expect(field).toHaveValue('- [ ] 牛乳');
  await field.press('End');
  await field.press('Enter');
  await clickReal(page, '[data-pkc-action="open-append-menu"]');
  await menu.getByRole('menuitem', { name: '今日の日付を挿入' }).click();
  await expect(field).toHaveValue(/^- \[ \] 牛乳\n(- \[ \] )?\d{2,4}[-/]\d{2}[-/]\d{2}/);
  await clickReal(page, '[data-pkc-action="append-entry"]');
  await expect(field, '円形の送信で追記が通らない(欄が空にならない)').toHaveValue('');
  await expect(
    page.locator('[data-pkc-region="center"]').getByText('牛乳').first(),
    '追記した字が本文に出ない',
  ).toBeVisible();
  // ⚠ ここまでの追記・`＋` の上開き・送信は、季節の演出を出したまま通った(演出は何も妨げない)
  await expect(season).toBeVisible();

  /** いまのページで 0.5 秒の間に頼まれたコマ(`requestAnimationFrame`)の数。 */
  const framesIn = (): Promise<number> =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const w = window as unknown as { __rafN?: number; __rafWrapped?: boolean };
          if (w.__rafWrapped !== true) {
            const orig = window.requestAnimationFrame.bind(window);
            window.requestAnimationFrame = (cb) => {
              w.__rafN = (w.__rafN ?? 0) + 1;
              return orig(cb);
            };
            w.__rafWrapped = true;
          }
          const start = w.__rafN ?? 0;
          setTimeout(() => resolve((w.__rafN ?? 0) - start), 500);
        }),
    );
  expect(await framesIn(), '演出を出しているのにコマが回っていない').toBeGreaterThan(5);

  // 🔴 動きを減らす設定では止める(rAF 0)/ 外すと戻る
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(season, '動きを減らす設定でも演出が出ている').toBeHidden();
  await expect(season).not.toHaveAttribute('data-pkc-season-running', '');
  expect(await framesIn(), '動きを減らす設定でもコマが回っている').toBeLessThanOrEqual(1);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(season).toBeVisible();

  // 🔴 `演出を隠す ×` で消える(設定は「オフ」・案内に戻し方)→ コマ 0
  await clickReal(page, '[data-pkc-action="hide-append-season"]');
  await expect(season, '`演出を隠す ×` で消えない').toBeHidden();
  await expect(hide).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('pkc3.append-season'))).toBe('off');
  await expect(page.getByText('季節の演出をオフにしました').first(), '戻し方の案内が出ない').toBeVisible();
  expect(await framesIn(), 'オフにしたのにコマが回っている').toBeLessThanOrEqual(1);
  // 🔴 設定の「表示」で別の季節(夏・ほたる)を選ぶと戻る(双方向)
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(page.locator('[data-pkc-append-season-value="off"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-pkc-append-season-value="summer"]').click();
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="detail"]');
  await expect(season, '設定で選び直しても演出が戻らない').toBeVisible();
  await expect(season).toHaveAttribute('data-pkc-season', 'summer');
  await expect(season).toHaveAttribute('data-pkc-season-running', '');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * ⚠ **見出しが 1 つも無いノートでは、リストごと畳む**(既存の作法を壊さない)。
 * 🔑 上の 2 本で「リストを別の段へ出す」ので、**その行が空のまま残らない**ことを見る
 *   ── 残ると、押す物が無い帯が 1 本増える(業務画面の作法に反する)。
 */
test('⚠ 見出しが無いノートでは、リストの行ごと畳む (#496)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  /**
   * 🔴 **何も選んでいない間は、追記欄の掴む帯が出ない**(#1467 段 3-h ── 以前は `app.css` の
   *   `:has([data-pkc-region='append'][hidden])` が決めていた。いまは `shell.ts` / `append-box.ts` が MAIN に
   *   `data-pkc-append-hidden` を立て、規則はそれを読む)。印と帯の両方を見る ── 印だけだと規則が
   *   読んでいなくても緑、帯だけだと印の名前が食い違っても(規則が当たらず)赤にならない形が在る。
   */
  const center = page.locator('[data-pkc-region="center"]');
  const grip = page.locator('[data-pkc-region="pane-grip"][data-pkc-axis="y"]');
  await expect(center, '何も選んでいないのに MAIN に「追記欄が隠れている」印が無い').toHaveAttribute('data-pkc-append-hidden', '');
  await expect(grip, '何も選んでいないのに追記欄の掴む帯が出ている').toBeHidden();

  await createEntry(page, 'text');
  // ノートを選んだ(作った)ので追記欄が出る → 印が消え、帯が出る
  await expect(center, 'ノートを選んだのに MAIN の印が残る(帯が消えたまま)').not.toHaveAttribute('data-pkc-append-hidden', '');
  await expect(grip, 'ノートを選んだのに追記欄の掴む帯が出ない').toBeVisible();
  const live = page.locator('[data-pkc-region="editor-live"]');
  await clickReal(page, '[data-pkc-region="editor-live"]');
  await live.locator('[data-pkc-field="row-source"]').fill('見出しの無い本文です。');
  await page.keyboard.press('Tab');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const input = page.locator('[data-pkc-field="append-input"]');
  await expect(input, '追記欄が出ていない').toBeVisible();
  await expect(
    page.locator('[data-pkc-field="append-target"]'),
    '選ぶ物が無いのにリストが出ている',
  ).toBeHidden();

  // 🔴 空の行が残っていない ── 打つ欄が追記欄の上端の近くに居る
  const region = (await page.locator('[data-pkc-region="append"]').boundingBox())!;
  const box = (await input.boundingBox())!;
  expect(
    box.y - region.y,
    `リストを畳んだのに、その行のぶんの隙間が残っている(${box.y - region.y}px)`,
  ).toBeLessThan(24);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **こちらが開いた追記欄は、送ったら元どおり畳む ── user の畳みの記録には書かない**
 * (#655 ①。user 裁定 2026-09-04 案 B)。
 *
 * ⚠ unit(`append-peek.test.ts`)は属性と localStorage を見る。ここで見るのは
 *   **欄が実際に見えなくなる / 見えるようになること**(`[data-pkc-hidden-panes~='append']`
 *   の `display: none` が実ブラウザで効くか)と、実ブラウザの localStorage に
 *   畳んだ記録がそのまま残ること。
 */
test('🔴 畳んだ追記欄を Alt+クリックで開いて送ると、元どおり畳まれる (#655 ①)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeNote(page, SHORT);

  const input = page.locator('[data-pkc-field="append-input"]');
  await clickReal(page, '[data-pkc-action="toggle-pane"][data-pkc-pane="append"]');
  await expect(input, '前提: 帯で畳めていない').toBeHidden();
  const folded = await page.evaluate(() => localStorage.getItem('pkc3.panes'));
  expect(folded, '前提: 畳みが記録に無い').toContain('append');

  await page.locator('[data-pkc-field="detail-body"] p').first().click({ modifiers: ['Alt'] });
  await expect(input, 'Alt+クリックで開いていない').toBeVisible();
  await input.fill('足した 1 行');
  await clickReal(page, '[data-pkc-action="append-entry"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('足した 1 行');

  // 🔴 送ったら畳み直す ── そして user の記録は 1 byte も変わっていない
  await expect(input, '送ったのに畳み直していない').toBeHidden();
  expect(
    await page.evaluate(() => localStorage.getItem('pkc3.panes')),
    '開いた / 畳み直したときに記録を書き換えた',
  ).toBe(folded);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **畳んでいても、編集中の出口(追記欄側の保存 / キャンセル)は消えない**(#655 ④)。
 * ⚠ 字は #716 で中央と揃えた(直す前は「保存して解放 / 編集を破棄」)。
 *
 * ⚠ unit は CSS を構文で読むだけ(`pane-visibility.test.ts`)。`:has()` が実ブラウザで
 *   効いて、**畳んだ器の中の出口が本当に見える / 打つ欄は出ない**のはここでしか見えない。
 */
test('🔴 追記欄を畳んでいても、編集中は追記欄側の「保存 / キャンセル」だけが見える (#655 ④)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeNote(page, SHORT);

  const input = page.locator('[data-pkc-field="append-input"]');
  const region = page.locator('[data-pkc-region="append"]');
  await clickReal(page, '[data-pkc-action="toggle-pane"][data-pkc-pane="append"]');
  await expect(region, '前提: 帯で畳めていない').toBeHidden();

  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(page.locator('[data-pkc-region="editor-live"]')).toBeVisible();
  // 🔴 畳んでいても理由の 1 行は見える ── 打つ欄は出ない。⚠ #1982 段 3: 保存 / やめるは上の帯の 1 か所(下には置かない)
  await expect(region.locator('[data-pkc-field="append-lock-reason"]'), '畳んだせいで下の理由が消えた').toBeVisible();
  await expect(region.locator('[data-pkc-action="commit-edit"]'), '下に保存が戻っている').toHaveCount(0);
  await expect(input, '編集中に打つ欄まで出た').toBeHidden();

  // 🔑 上の帯の出口で編集を終えられる ── 終えたら畳んだ状態に戻る(器ごと消える)
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-region="editor-live"]')).toBeHidden();
  await expect(region, '編集を終えたのに畳みに戻らない').toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('pkc3.panes')), '記録が動いた').toContain(
    'append',
  );

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 追記欄の Tab は、リストの行でだけ字下げし、ふつうの行では次へ出ていける (#2001 段 2)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await makeNote(page, SHORT);

  const input = page.locator('[data-pkc-field="append-input"]');
  await clickReal(page, '[data-pkc-field="append-input"]');

  // ふつうの行: Tab は握らない ── 実ブラウザで焦点が欄の外へ出る(キーボードだけの人が欄から出られる)
  await input.fill('ふつうの行');
  await page.keyboard.press('Tab');
  await expect(input, 'ふつうの行の Tab で焦点が欄に居残った(出られない)').not.toBeFocused();
  expect(await input.inputValue(), 'ふつうの行が字下げされた').toBe('ふつうの行');

  // リストの行: Tab は字下げ ── 焦点は欄に残る
  await input.focus();
  await input.fill('- りんご');
  await page.keyboard.press('End');
  await page.keyboard.press('Tab');
  await expect(input, 'リストの行の Tab で焦点が出た').toBeFocused();
  expect(await input.inputValue()).toMatch(/^\s+- りんご$/);

  // 🔴 Ctrl+Z で字下げが戻る(取り消しの履歴を切らない書き方 = insertText)
  await page.keyboard.press('Control+z');
  expect(await input.inputValue(), '字下げが Ctrl+Z で戻らない').toBe('- りんご');
  await page.keyboard.press('Tab');
  await page.keyboard.press('End');

  // Enter でリストが続く。Ctrl+Z で継ぎ足しだけが戻る
  const before = await input.inputValue();
  await page.keyboard.press('Enter');
  expect(await input.inputValue()).toMatch(/\n\s*- $/);
  await page.keyboard.press('Control+z');
  expect(await input.inputValue(), '継ぎ足しが Ctrl+Z で戻らない').toBe(before);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
