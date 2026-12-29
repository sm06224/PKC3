import { test, expect, devices, type Page } from '@playwright/test';
import { inflateSync } from 'node:zlib';
import {
  gotoApp,
  clickReal,
  createEntry,
  collectPageErrors,
  dismissAnnounce,
  expectInsideSafeArea,
  expectNoSafeAreaShift,
  expectReadChrome,
  expectTopPlate,
  setSafeArea,
  openViewPane,
  useSplitEditor,
  openBrowse,
} from './helpers';

/**
 * 🔴 **スマホ用画面**(#632 段①)。設計 doc:
 * `docs/development/mobile-screen-design-2026-09.md`
 *
 * > user 裁定 2026-08-30:「**スマホの幅なら、スマホ用画面に切り替える。
 * > それ以下なら対応外とする。スマホ用画面がないなら、作る**」
 *
 * ## ⚠ ここでしか見られないもの
 *
 * happy-dom は CSS を組まないので、「重ねた 3 面のうち 1 枚だけが見える」も
 * 「本文が画面の何割を取るか」も **unit では原理的に測れない**。
 * 🔑 だからここで見るのは**寸法と押せるか**だけにする ── 属性の付け替えや
 * 情報 bit の閉じ方は `tests/adapter/phone-layout.test.ts` が持つ(重複させない)。
 *
 * ⚠ **触る端末として開く**(`hasTouch`)── `playwright.config.ts` に
 * `devices` の指定は無いので、この spec の中で `test.use` する。
 */
test.use({ ...devices['Pixel 5'], hasTouch: true });

const REGION = (name: string): string => `[data-pkc-region="${name}"]`;

/**
 * 🔴 「システム」のボタンの列(#1038 段J)のうち、選択肢 4 つ以下でボタンの列の
 * まま残った 7 項目。⚠ **`tests/adapter/settings-choice-rows.test.ts` の
 * `CHOICE_ROWS` / `layout.smoke.spec.ts` の同名の定数と対**(field 名だけの写し)
 * ── あちらが増減したら、ここも直す。
 */
const SETTINGS_CHOICE_ROW_FIELDS = [
  'prose-align-select',
  'text-scale-select',
  'read-columns-select',
  'column-rule-select',
  'open-place-select',
  'messages-cap-select',
  'external-images-select',
] as const;

/** 設定を開いて、`SETTINGS_CHOICE_ROW_FIELDS` の列が 1 行も 2 段以上に折れていないことを見る。 */
async function expectSettingsChoiceRowsDoNotWrap(page: Page, w: number): Promise<void> {
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  const rowWrap = await page.evaluate((fields: readonly string[]) => {
    const out: Record<string, number> = {};
    for (const f of fields) {
      const row = document.querySelector(`[data-pkc-field="${f}"]`);
      if (!row) {
        out[f] = -1;
        continue;
      }
      out[f] = new Set(
        [...row.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().top)),
      ).size;
    }
    return out;
  }, SETTINGS_CHOICE_ROW_FIELDS);
  for (const f of SETTINGS_CHOICE_ROW_FIELDS) {
    expect(rowWrap[f], `w=${w}: 設定の「${f}」の列が描かれていない`).toBeGreaterThan(0);
    expect(rowWrap[f], `w=${w}: 設定の「${f}」の列が ${rowWrap[f]} 行に折れている`).toBe(1);
  }

  /**
   * 🔴 **設定画面が画面右端の外へはみ出さない**(#1068)。
   * 390px / 360px 等のスマホ幅で、説明文やショートカットキー割当が画面外へ
   * 突き破らないこと(scrollWidth <= clientWidth)を pin する。
   */
  const overflow = await page.evaluate(() => {
    const root = document.querySelector('[data-pkc-region="settings-body"]') as HTMLElement | null;
    if (!root) return null;
    return {
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
    };
  });
  if (overflow) {
    expect(
      overflow.scrollWidth,
      `w=${w}: 設定画面が横にはみ出している(scrollWidth=${overflow.scrollWidth}, clientWidth=${overflow.clientWidth})`,
    ).toBeLessThanOrEqual(overflow.clientWidth);
  }
}

/**
 * 🔴 **#588 の実害そのもの**(実測: 480×800・お知らせ開・編集中で本文 18px)。
 *
 * ⚠ 観測点は **`elementFromPoint`** ── `toBeVisible()` は「他の物に覆われて
 * 押せない」を通してしまう(#588 はまさにその形だった:保存が追記欄に覆われていた)。
 */
test('🔴 スマホの縦で、編集中の「保存」が本当に押せる (#588)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');

  /**
   * ⚠ **お知らせは先に畳む**(2026-09-02 に条件を書き直した)。
   *
   * 直す前のここは「**畳まない**(起動直後のカードが縦を 3 割取った状態で、なお
   * 保存が押せる)」だった ── #588 の 3 つの縦潰れ要因の 1 つがカードだったからである。
   * ⚠ ところが user 裁定でカードは**スマホでは画面いっぱい**になった:
   *   もう本文から縦を削る物ではなく、**読んで畳む 1 枚の画面**である。
   *   だから「カードを出したまま編集する」は**そもそも到達できない状態**になった
   *   (畳まないと編集を始める口に触れない)。
   * 🔑 縦潰れの主張はカード抜きで測り、**カードが画面いっぱいに出ること・
   *   そこから出られること**は下の専用 test が見る(条件を実装に寄せて緩めたのでは
   *   なく、**画面が変わったので測る所が移った**)。
   */
  /**
   * 🔴 **`commit-edit` を全数走査する**(#588 が書いた「直ったと言える条件」そのもの)。
   *
   * ⚠ この画面には「保存」が **2 個**在る(中央の帯と追記欄の場所 ── マニュアルが
   *   「どちらを押しても結果は同じ」と約束している)。#588 の発見が遅れた理由は
   *   **1 個目だけを測った**ことなので、ここで `.first()` を使ってはいけない。
   * 🔑 条件は「**どれも自分に当たる**、または**押せない物は DOM に出ていない**」。
   *   ⚠ `toBeVisible()` では見えない ── 覆われていても通る。
   */
  const saves = await page.evaluate(() =>
    [...document.querySelectorAll('[data-pkc-action="commit-edit"]')].map((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {
        where: el.closest('[data-pkc-region]')?.getAttribute('data-pkc-region') ?? '?',
        hidden: (el as HTMLElement).offsetParent === null && r.width === 0 && r.height === 0,
        w: Math.round(r.width),
        h: Math.round(r.height),
        hit: at?.closest('[data-pkc-action]')?.getAttribute('data-pkc-action') ?? null,
      };
    }),
  );
  expect(saves.length, '「保存」が 1 つも無い(台の空振り)').toBeGreaterThan(0);
  // ⚠ 2 個在ることまで前提にしない(片方を畳む直し方でも条件は満たせる)が、
  //    出ている物は**全部**押せなければならない
  for (const s of saves) {
    if (s.hidden) continue;
    expect(s.w, `${s.where} の保存が潰れている`).toBeGreaterThan(8);
    expect(s.h, `${s.where} の保存が潰れている`).toBeGreaterThan(8);
    expect(s.hit, `${s.where} の保存が覆われている(押しても保存されない)`).toBe('commit-edit');
  }
  expect(errors, '例外が出た').toEqual([]);
});

/**
 * 🔴 **本文が画面の主役である**(#588 の逆側)。
 * ⚠ 直す前は一覧 30vh + 情報 30vh + お知らせ 30vh が先に取り、本文が 18〜74px だった。
 */
test('🔴 本文ページでは、本文が画面の 3 割以上を取る', async ({ page }) => {
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  const vh = page.viewportSize()!.height;
  const body = (await page.locator(REGION('detail')).boundingBox())!;
  expect(body, '本文の大きさが採れない').not.toBeNull();
  expect(
    body.height / vh,
    `本文が画面の 3 割も無い(${Math.round(body.height)}px / 窓 ${vh}px)`,
  ).toBeGreaterThan(0.3);
  // ⚠ 横にはみ出していない(#586 の型)
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over, '横にはみ出している').toBeLessThanOrEqual(0);
});

/**
 * 🔴 **どのページからも戻れる**(#609 の行き止まりを作らない)。
 * ⚠ 3 ページ全部で「戻る口が画面に在って、押せる」ことを見る。
 */
test('🔴 3 ページのどこからでも戻れる(行き止まりが無い)', async ({ page, context }) => {
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  // ⚠ 作った直後は**編集中**なので、そのままでは ← も 情報 も断られる(それは正しい)
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);
  const baseUrl = page.url();
  const histLen = (): Promise<number> => page.evaluate(() => history.length);
  const len0 = await histLen();

  const pressable = async (sel: string): Promise<string | null> =>
    page.locator(sel).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return at?.closest('[data-pkc-action]')?.getAttribute('data-pkc-action') ?? null;
    });

  // 本文ページ: ← 一覧 が押せる
  expect(await pressable('[data-pkc-field="phone-back"]'), '本文ページの戻る口が押せない').toBe(
    'phone-page',
  );
  /**
   * 🔴 **同期の LED(#2160 段 1)**── 本文ページの上のバーの「メッセージ」の隣に在り、指に当たり、画面の内に収まる。
   *   同期がオフ(既定)なので消灯(中抜きの輪)で、押すと「オンにすると何が使えるか」と「同期の設定を開く」が出る。
   */
  const vw = page.viewportSize()!.width;
  const phoneLed = page.locator(`${REGION('phone-bar')} [data-pkc-field="sync-indicator"]`);
  await expect(phoneLed, '上のバーに同期の LED が無い').toBeVisible();
  await expect(phoneLed, '既定(オフ)で LED が消灯でない').toHaveAttribute('data-pkc-sync-tone', 'off');
  await expect(phoneLed).toHaveAttribute('aria-label', '端末間の同期: オフ');
  expect(await pressable(`${REGION('phone-bar')} [data-pkc-field="sync-indicator"]`), '上のバーの LED が指に当たらない').toBe('toggle-sync-popover');
  const ledBox = (await phoneLed.boundingBox())!;
  expect(ledBox.x >= 0 && ledBox.x + ledBox.width <= vw + 0.5, 'LED が画面の外へはみ出す').toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'LED を足して横にはみ出す').toBeLessThanOrEqual(0);
  await clickReal(page, phoneLed);
  const syncPop = page.locator(REGION('sync-popover'));
  await expect(syncPop, 'LED を押しても詳細が開かない').toBeVisible();
  await expect(syncPop.locator('[data-pkc-field="sync-popover-state-text"]')).toContainText('端末間の同期はオフです');
  await expect(syncPop.locator('[data-pkc-field="sync-popover-settings"]')).toBeVisible();
  await expect(syncPop.locator('[data-pkc-field="sync-popover-now"]'), 'オフなのに「今すぐ同期」が出る').toBeHidden();
  const spBox = (await syncPop.boundingBox())!;
  expect(spBox.x >= 0 && spBox.x + spBox.width <= vw + 0.5, '同期の詳細が画面の外へはみ出す').toBe(true);
  await page.keyboard.press('Escape');
  await expect(syncPop).toBeHidden();
  // 情報ページ: 帯ごと消えていない(1 稿目はここで消していた)
  await clickReal(page, '[data-pkc-field="phone-info"]');
  await expect(page.locator(REGION('inspector'))).toBeVisible();
  await expect(page.locator(REGION('phone-bar')), '情報ページで帯が消えた').toBeVisible();
  /**
   * 🔴 **情報ページは画面いっぱいを使う**(着地前レビューの記録)。
   * ⚠ スマホの規則から `max-height: none` を落とすと、`@media (max-width: 1100px)` の
   *   `30vh` が当たって**画面の 3 割で切れ、残り 7 割が空白**になる ── そこを見る
   *   検査が 1 つも無かった(消しても全部緑だった)。
   */
  const info = (await page.locator(REGION('inspector')).boundingBox())!;
  /**
   * ⚠ **切られた姿(30vh)と、いまの姿を確実に分ける値にする**。実測は
   *   **69.0%**(502px / 727px。残りはお知らせと状態の行)で、切られると **30%** ──
   *   50% はその真ん中である。⚠ 実測ぎりぎりの 70% にすると、帯を 1 本足した日に
   *   **製品は正しいのにここが落ちる**(観測点ではなく閾値の問題になる)。
   */
  expect(
    info.height / page.viewportSize()!.height,
    `情報ページの丈が 30vh で切られている(${Math.round(info.height)}px)`,
  ).toBeGreaterThan(0.5);
  expect(await pressable('[data-pkc-field="phone-back"]'), '情報ページの戻る口が押せない').toBe(
    'phone-page',
  );
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(page.locator(REGION('center'))).toBeVisible();
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(page.locator(REGION('sidebar'))).toBeVisible();
  // 🔴 一覧のページでは、LED は「作る」の行の「メッセージ」の直前に移る(#2160 段 1)── 指に当たる
  expect(
    await pressable(`${REGION('create-bar')} [data-pkc-field="sync-indicator"]`),
    '一覧のページの LED が指に当たらない',
  ).toBe('toggle-sync-popover');

  /**
   * 🔴 **端末の「戻る」(#1659 ①)**。画面上の ← で一覧へ出入りしても履歴は積み上がらず、
   * 本文で「戻る」= 一覧(PKC3 の外へ出ない)、情報で「戻る」= 本文 → もう一度 = 一覧。
   */
  await clickReal(page, '[data-pkc-field="phone-return"]');
  await expect(page.locator(REGION('center'))).toBeVisible();
  await expect
    .poll(histLen, { message: '← 一覧へ戻る を往復したら履歴が積み上がった' })
    .toBeLessThanOrEqual(len0);
  await page.goBack();
  await expect(page.locator(REGION('sidebar')), '本文で端末の「戻る」を押しても一覧に出ない').toBeVisible();
  expect(page.url(), '端末の「戻る」で PKC3 の外へ出た').toBe(baseUrl);
  await clickReal(page, '[data-pkc-field="phone-return"]');
  await expect(page.locator(REGION('center'))).toBeVisible();
  await clickReal(page, '[data-pkc-field="phone-info"]');
  await expect(page.locator(REGION('inspector'))).toBeVisible();
  await page.goBack();
  await expect(page.locator(REGION('center')), '情報で端末の「戻る」を押しても本文に戻らない').toBeVisible();
  expect(page.url()).toBe(baseUrl);
  await page.goBack();
  await expect(page.locator(REGION('sidebar')), '2 回目の「戻る」で一覧に出ない').toBeVisible();
  expect(page.url()).toBe(baseUrl);

  /** 🔴 スマホでは「別のウィンドウで開く」を押したとき、何が起きるかを言う(#1659 ②) */
  await clickReal(page, '[data-pkc-field="phone-return"]');
  await clickReal(page, '[data-pkc-field="phone-info"]');
  const popup = context.waitForEvent('page');
  await clickReal(page, '[data-pkc-action="open-note-window"]');
  const win = await popup;
  await expect(
    page.locator(REGION('status')),
    'スマホで別のウィンドウで開くとき、何が起きるかの 1 行が出ない',
  ).toContainText('この端末では、新しいタブで PKC3 がもう 1 つ開きます');
  await win.close();
});

/**
 * 🔴 **畳んだ列を持ち込まない**(#609)。
 * ⚠ PC で一覧を畳んだまま窓を狭めると、`data-pkc-hidden-panes~='sidebar'` が
 *   残ったまま重ねた一覧が `display: none` になり、**一覧ページが真っ白**になる。
 * 🔑 保存を先に仕込んでから開く ── 「写し直し」が効いていることを見る。
 */
test('🔴 一覧を畳んだ状態で開いても、一覧ページは出る (#609)', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('pkc3.panes', 'sidebar inspector');
    } catch {
      /* 読めない環境でも落ちない */
    }
  });
  await gotoApp(page);
  await dismissAnnounce(page);
  await expect(page.locator(REGION('sidebar')), '畳んだ設定のせいで一覧が消えている').toBeVisible();
  const box = (await page.locator(REGION('sidebar')).boundingBox())!;
  expect(box.width, '一覧が全幅を使っていない').toBeGreaterThan(300);
  // 🔑 保存値は消していない(PC へ戻れば効く)
  const saved = await page.evaluate(() => localStorage.getItem('pkc3.panes'));
  expect(saved, '保存値を書き換えている(PC の畳みが失われる)').toContain('sidebar');
});

/**
 * 🔴 **左の列にしか無い道具が、本文ページから届く**(設計 doc §2-7)。
 * ⚠ 4 つとも `selectedLid` が要るのに押し口は一覧の中 ── 戻ると対象が消える。
 */
test('🔴 ⋯ から「時間を計る」が押せて、止める帯が出る', async ({ page }) => {
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  // 背の低い画面(横向きの電話相当)でも、メニューが画面に収まり、中で送れて、送っても閉じない
  await page.setViewportSize({ width: 393, height: 260 });
  await clickReal(page, '[data-pkc-field="phone-menu"]');
  const shortMenu = page.locator('[data-pkc-region="context-menu"]');
  await expect(shortMenu, '背の低い画面で ⋯ のメニューが開かない').toBeVisible();
  const shortInfo = await shortMenu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { bottom: r.bottom, scrollable: el.scrollHeight > el.clientHeight, vh: window.innerHeight };
  });
  expect(shortInfo.bottom, 'メニューが画面の下へはみ出している').toBeLessThanOrEqual(shortInfo.vh);
  expect(shortInfo.scrollable, '背の低い画面なのにメニューが送れる形になっていない(項目が切れる)').toBe(true);
  await shortMenu.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(150);
  await expect(shortMenu, 'メニューの中で送ったら閉じてしまった').toBeVisible();
  const lastInView = await shortMenu.evaluate((el) => {
    const items = el.querySelectorAll('[data-pkc-action]');
    const r = items[items.length - 1]!.getBoundingClientRect();
    return r.bottom <= window.innerHeight && r.top >= 0;
  });
  expect(lastInView, '送った後も最後の項目が画面に入らない').toBe(true);
  await page.setViewportSize({ width: 393, height: 727 });
  await page.keyboard.press('Escape');
  await expect(shortMenu).toBeHidden();
  await clickReal(page, '[data-pkc-field="phone-menu"]');
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="start-timer"]');
  const bar = page.locator(REGION('timer-bar'));
  await expect(bar, '⋯ から計り始められない').toBeVisible();
  await clickReal(page, '[data-pkc-action="stop-timer"]');
  await expect(bar, '止められない').toBeHidden();
});

/**
 * 🔴 **編集中に本文ページから出ようとしたら、理由を言う**(無言の dead click にしない)。
 * ⚠ `disabled` にしないのは、触る画面では `title` が読めないからである。
 */
test('🔴 編集中に ← を押すと理由が出る(黙って何も起きない、にしない)', async ({ page }) => {
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(
    page.locator(REGION('status')),
    '編集中に戻ろうとしても何も出ない(押せない理由が画面に無い)',
  ).toContainText('編集を保存するか、編集をやめてから');
  // 🔑 ページは動いていない(戻ったふりをしない)
  await expect(page.locator(REGION('center'))).toBeVisible();

  // 🔴 端末の「戻る」(#1659 ①)も編集中は一覧へ出ず、理由が出て、PKC3 に留まる(2 度押しても)
  const editUrl = page.url();
  await page.goBack();
  await expect(page.locator(REGION('status'))).toContainText('編集を保存するか、編集をやめてから');
  await expect(page.locator(REGION('center')), '編集中に端末の「戻る」で本文を離れた').toBeVisible();
  await page.goBack();
  await expect(page.locator(REGION('center'))).toBeVisible();
  expect(page.url(), '編集中の「戻る」で PKC3 の外へ出た').toBe(editUrl);
});

/**
 * 🔴 **隠した面は「場所を持ったまま」隠す**(`visibility` であって `display: none` ではない)。
 *
 * ⚠ **この 1 件は変異試験が要求して足した**(2026-09-02)── `visibility: hidden` を
 *   `display: none` へ変える変異が、下の「図を焼き直さない」だけでは **SURVIVED**
 *   だった。図の焼き直しは**描く順**(面の属性より先に本文を描く)に左右されるので、
 *   毎回は起きない ── つまり**あの test は、選んだ隠し方を守っていなかった**。
 * 🔑 だから**仕組みそのものを pin する**:隠れている面が**大きさを持ち続ける**こと。
 *   これが `display: none` との唯一の機械的な差であり、
 *   mermaid の `widthOf`(`parentElement.clientWidth || … || 640`)も
 *   スクロール位置の保存も、**全部ここに乗っている**。
 * ⚠ 観測点は `boundingBox()` ── `display: none` の要素では **null** が返る。
 */
test('🔴 隠れている面も大きさを持ち続ける(display:none で隠していない)', async ({ page }) => {
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);

  // いまは本文ページ ── 一覧と情報は隠れている
  await expect(page.locator(REGION('center'))).toBeVisible();
  for (const region of ['sidebar', 'inspector']) {
    const box = await page.locator(REGION(region)).boundingBox();
    expect(box, `${region}: 隠れた面が場所ごと消えている(display:none で隠している)`).not.toBeNull();
    expect(box!.width, `${region}: 隠れた面の幅が 0`).toBeGreaterThan(100);
    expect(box!.height, `${region}: 隠れた面の丈が 0`).toBeGreaterThan(100);
  }

  // 一覧ページへ移ると、こんどは本文が隠れる ── そちらも場所は残る
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(page.locator(REGION('sidebar'))).toBeVisible();
  const body = await page.locator(REGION('center')).boundingBox();
  expect(body, '隠れた本文が場所ごと消えている(図の焼き直しと読んでいた場所の消失を招く)').not.toBeNull();
  expect(body!.width, '隠れた本文の幅が 0(mermaid の widthOf が 640 に落ちる)').toBeGreaterThan(100);
});

/**
 * 🔴 **図の焼き直しを起こさない**(`display: none` にしていないことの実測)。
 *
 * ⚠ `visibility` を `display: none` に変えると、`mermaid-hydrate.ts` の `widthOf` が
 *   幅 0 で **640 に落ちて鍵が変わり、ページを往復するたびに焼き直す** ──
 *   画面は同じに見えるので、**これだけが観測点**である。
 * 🔑 観測点は **IDB の焼き置き場に積まれた鍵の数**である。
 * ⚠ **`<img>` の `src` を見てはいけない**(1 稿目で踏んだ)── ObjectURL は
 *   表示の寿命ごとに作り直されるので、**焼き直していなくても毎回変わる**
 *   (CLAUDE.md §4「観測点が放っておいても変わるなら、変化は証拠にならない」)。
 *
 * 🔴 **往復する先は「情報」である**(2 稿目。変異試験 M4 が SURVIVED で教えた)。
 * ⚠ 一覧へ戻る道では **`display: none` に変えても鍵が増えなかった** ── 一覧へ
 *   戻ると選択が外れて**本文の器ごと作り直される**ので、図は次に開いたとき
 *   **見えている幅で**焼かれる。つまりその往復は 2 つの実装を分けない。
 * 🔑 情報ページなら選択は変わらないので**器は生きたまま**で、中央だけが隠れる ──
 *   `display: none` だと親の箱が 0 になって `ResizeObserver` が鳴り、
 *   `widthOf` の逃げ道 640 で**別の鍵の 2 枚目が焼かれる**。
 */
test('🔴 本文⇄情報を往復しても、図を焼き直さない', async ({ page }) => {
  // ⚠ 全文の textarea を入力の道具に使うので、既定(live)ではなく split を明示する
  await useSplitEditor(page);
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  const host = page.locator('[data-pkc-field="detail-body"] [data-pkc-mermaid-src]');

  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill('```mermaid\ngraph TD\n  A-->B\n```\n');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);
  await expect(host).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });

  /** 焼き置き場の鍵を数える。⚠ 幅が鍵に入るので、幅が変われば必ず増える。 */
  const bakedKeys = async (): Promise<number> =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const req = indexedDB.open('pkc3-diagram-cache', 1);
          req.onerror = () => resolve(-1);
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('png')) {
              resolve(0);
              return;
            }
            const all = db.transaction('png', 'readonly').objectStore('png').getAllKeys();
            all.onsuccess = () => resolve(all.result.length);
            all.onerror = () => resolve(-1);
          };
        }),
    );

  const before = await bakedKeys();
  expect(before, '図が 1 枚も焼けていない(台の空振り)').toBeGreaterThan(0);

  for (let i = 0; i < 3; i += 1) {
    await clickReal(page, '[data-pkc-field="phone-info"]');
    await expect(page.locator(REGION('inspector'))).toBeVisible();
    // ⚠ 隠れている間に焼き直しが走る ── 戻る前に一拍置いて、走らせてから数える
    await page.waitForTimeout(400);
    await clickReal(page, '[data-pkc-field="phone-back"]');
    await expect(page.locator(REGION('center'))).toBeVisible();
    await expect(host).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });
  }
  await page.waitForTimeout(400);
  expect(
    await bakedKeys(),
    '往復のたびに図を焼き直している(面を display:none で隠して幅が 0 になっている)',
  ).toBe(before);
});

/**
 * 🔴 **お知らせはスマホでは画面いっぱい ── そして必ず出られる**
 * (user 裁定 2026-09-02「**全画面でだせばいいじゃん。不要ならみんな設定するでしょ？**」)。
 *
 * ## ⚠ ここが唯一の逃げ道である
 *
 * 全画面にした以上、**畳めなければアプリごと行き止まり**になる(起動のたびに
 * 同じカードが画面を覆う)。裁定の後半「不要ならみんな設定するでしょ」は
 * **「今後は出さない」が本当に効く**ことを前提にしているのに、
 * ⚠ **実ブラウザで端から端まで通す検査は無かった** ── `announce.test.ts` は
 * store の状態(恒久オフ + 既読)まで見ているが、**押して読み直す**所までは
 * 誰も通していない。
 *
 * 🔴 **「出ない」だけでは足りない**(2026-09-02 の着地前レビュー 8)。`mute()` は
 * `markSeen` と `setEnabled(false)` の**2 つ**をするので、⚠ 恒久オフを消す変異でも
 * **既読になったぶんだけ「出ない」は成り立つ** ── だから設定そのものも見る。
 *
 * 🔑 観測点は 4 つ:①**覆っている**(高さの割合)②**押せる**(`elementFromPoint` ──
 * `toBeVisible()` では覆われていても通る)③**読み直しても出ない**
 * ④**恒久オフの設定が残っている**。
 */
test('🔴 お知らせは画面いっぱいに出て、「今後は出さない」で二度と出ない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  /**
   * ⚠ **ノートが 1 件在る状態でカードを出し直す** ── 後半で「帯より上に居るか」を
   *   測るのに、選べるノートが要る。⚠ 起動直後は 0 件なので、
   *   一度畳んで作り、**既読の印を消して読み直す**(印の綴りは実測した ──
   *   畳んだ後に `localStorage` へ増えた鍵がこれ 1 つだった)。
   */
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);
  await page.evaluate(() => localStorage.setItem('pkc3.notices.seen', '[]'));
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });

  const band = page.locator(REGION('announce'));
  await expect(band, '既読を消しても出直さない(台の前提が崩れた)').toBeVisible({
    timeout: 10_000,
  });

  /**
   * 🔴 **既定は畳んだバー**(#2159 §7。実機の報告「起動直後、お知らせが本文上に大きく表示され本文確認を遮る」)。
   *   畳んでいる間は本文の上端だけを覆い、真ん中は本文のまま。「詳しく見る」を押したときだけ、
   *   下の裁定(2026-09-02「全画面でだせばいいじゃん」)どおり画面いっぱいに出す。
   */
  const small = (await band.boundingBox())!;
  expect(small.height / page.viewportSize()!.height, `畳んだバーが大きい(${Math.round(small.height)}px)`).toBeLessThan(0.3);
  const underSmall = await page.evaluate(() => {
    const c = document.querySelector('[data-pkc-region="center"]')!.getBoundingClientRect();
    const at = document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2);
    return at?.closest('[data-pkc-region="announce"]') === null;
  });
  expect(underSmall, '畳んだバーなのに本文の真ん中まで覆っている').toBe(true);
  await clickReal(page, `${REGION('announce')} [data-pkc-action="toggle-announce"]`);
  await expect(band.locator('[data-pkc-field="announce-body"]'), '「詳しく見る」で開かない').toBeVisible();

  /**
   * ⚠ **切られた姿と確実に分ける値にする**(情報ページの丈と同じ考え方)。
   *   直す前は `max-height: 30vh` = **3 割**、裁定後は主面いっぱい。
   *   5 割はその真ん中で、帯を 1 本足しても揺れない。
   */
  const box = (await band.boundingBox())!;
  expect(
    box.height / page.viewportSize()!.height,
    `お知らせが 30vh で切られている(${Math.round(box.height)}px)`,
  ).toBeGreaterThan(0.5);

  /**
   * 🔴 **本文の面を実際に覆っている** ── 「大きい」だけでは重なりを主張できない
   *   (`z-index` を落とすと、同じ大きさのまま**後ろへ回る**)。
   * ⚠ 中央の面の真ん中を突いて、お知らせ側に当たることを見る。
   */
  const over = await page.evaluate(() => {
    const c = document.querySelector('[data-pkc-region="center"]')!.getBoundingClientRect();
    const at = document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2);
    return at?.closest('[data-pkc-region]')?.getAttribute('data-pkc-region') ?? null;
  });
  expect(over, 'お知らせが本文の後ろに回っている(全画面になっていない)').toBe('announce');

  /**
   * 🔴 **ページの帯より上に居る**(変異試験 S1 が SURVIVED で要求した)。
   *
   * ⚠ 上の観測点(本文の真ん中)だけでは **`z-index: 2` を落としても緑**だった ──
   *   お知らせは shell の**後ろのほうの子**なので、重ね順を指定しなくても
   *   面 3 枚より上に来る。⚠ 上に来ないのは**ページの帯だけ**である
   *   (帯は `position: relative; z-index: 1` を持つ)。
   * 🔑 だから帯が出ている状態を作って測る。⚠ 起動直後は一覧ページなので帯は出ない
   *   ── ノートを選ぶ必要があるが、**カードに覆われていて指では押せない**
   *   (それが「全画面」の意味である)。狭い窓 + キーボードでは辿り着けるので、
   *   **状態の用意だけ** JS の click で済ませ、**測るのは実際の重なり**にする。
   */
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('[data-pkc-action="select-entry"]')?.click();
  });
  const bar = page.locator(REGION('phone-bar'));
  await expect(bar, '台の前提が崩れた ── 帯が出ていない(ノートを選べていない)').toBeVisible();
  const overBar = await bar.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return at?.closest('[data-pkc-region]')?.getAttribute('data-pkc-region') ?? null;
  });
  expect(overBar, 'ページの帯がお知らせを突き抜けて出ている').toBe('announce');

  // 🔴 逃げ道が**押せる**(覆われた全画面の中で、手だけは最前面に居る)
  const hit = await page
    .locator('[data-pkc-action="mute-announce"]')
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return at?.closest('[data-pkc-action]')?.getAttribute('data-pkc-action') ?? null;
    });
  expect(hit, '「今後は出さない」が押せない ── 全画面の行き止まり').toBe('mute-announce');

  await clickReal(page, '[data-pkc-action="mute-announce"]');
  await expect(band, '押しても消えない').toBeHidden();

  // 🔴 **読み直しても出ない**(ここが裁定の前提そのもの)
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });
  await expect(band, '「今後は出さない」が次の起動で効いていない').toBeHidden();
  // ⚠ 空振り防止 ── アプリ自体は起動しており、一覧が出ている
  await expect(page.locator(REGION('sidebar')), '起動していない(何も測っていない)').toBeVisible();
  /**
   * 🔴 **恒久オフそのものを見る**(上の docstring の④)。⚠ 綴りは実測した
   *   (`notice-store.ts` の `OFF_KEY`)。これが無いと、`setEnabled(false)` を
   *   落とす変異が**既読に救われて**生き延びる。
   */
  const off = await page.evaluate(() => localStorage.getItem('pkc3.notices.off'));
  expect(off, '恒久オフが保存されていない(既読になっただけ)').toBe('1');

  expect(errors).toEqual([]);
});

/**
 * 🔴 **一覧へ戻っても、読んでいたノートは開いたまま**(user 裁定 2026-09-02
 * 「**開いたままにし、一覧の上に「ノートへ →」を出す**」)。
 *
 * ## user の物語
 *
 * 買い物メモを読んでいる → 別のメモを探そうと **← 一覧** → 一覧が出る →
 * やっぱり戻りたい → 🔴 いままでは**戻り道が無かった**(選択ごと消えていた)。
 *
 * ## ⚠ ここでしか見られないもの
 *
 * 「行が**押せる**」= 一覧の面がいま最前面に居ること。`elementFromPoint` は
 * happy-dom では答えられない(CSS を組まない)。
 */
test('🔴 ← 一覧 で戻っても、「ノートへ →」で読んでいた所へ帰れる', async ({ page }) => {
  await useSplitEditor(page);
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);

  const back = page.locator('[data-pkc-field="phone-return"]');
  await expect(back, '本文を読んでいる間から「ノートへ →」が出ている').toBeHidden();

  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(page.locator(REGION('sidebar')), '一覧に出られない').toBeVisible();
  await expect(back, '一覧に戻る口が出ていない').toBeVisible();

  // 🔴 **押せる**(一覧の面の中で、実際に最前面に居る)
  await clickReal(page, '[data-pkc-field="phone-return"]');
  await expect(page.locator(REGION('center')), '「ノートへ →」で本文へ帰れない').toBeVisible();
  await expect(back, '本文に帰ったのに行が残っている').toBeHidden();

  /**
   * 🔴 **一覧の「実物の行」でも帰れる**(2026-09-02 の着地前レビュー 9)。
   *
   * ⚠ この裁定でいちばん難しい主張(**同じ行をもう一度押しても本文へ戻る** ──
   *   設計 doc §2-6 が bit を一度棄却した当の理由)を守っていたのは、
   *   unit が **手で組んだ `<button>`** を押す 1 本だけだった。
   * 🔴 行の markup が内側の `<span>` へ移った日、`select-entry` の受け手は
   *   `closest` せずに `data-pkc-entry` を読むので **lid が null になって無反応**
   *   ── 実機の dead tap が戻るのに unit は緑である。だから**実物を押す**。
   */
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(page.locator(REGION('sidebar'))).toBeVisible();
  const row = page.locator(`${REGION('sidebar')} [data-pkc-action="select-entry"][data-pkc-entry]`).first();
  await expect(row, '一覧に行が 1 つも出ていない(台の前提が崩れた)').toBeVisible();
  await clickReal(page, row);
  await expect(
    page.locator(REGION('center')),
    '一覧の行を押しても本文へ戻らない(dead tap)',
  ).toBeVisible();

  /**
   * 🔴 **本文の日付を右クリック →「予定でこの日を見る」は、スマホでは一覧のページを出す**(#1169 段②)。
   * ⚠ 起動を増やさず、同じ道中の続きで見る。スマホは一覧と本文が同時に出ない ── 予定のタブは一覧のページにあるので、
   *   一覧まで出さないと、押したのに何も見えない(dead tap)。
   */
  await clickReal(page, '[data-pkc-region="phone-bar"] [data-pkc-action="start-edit"]');
  await page.locator('[data-pkc-field="editor-body"]').fill('@2026-10-15 の件\n');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);
  await page.locator('.pkc-date-link').first().click({ button: 'right' });
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="show-schedule-day"]');
  await expect(page.locator(REGION('sidebar')), '一覧のページが出ていない').toBeVisible();
  await expect(page.locator('[data-pkc-browse-pane="schedule"]'), '予定のタブにならない').toBeVisible();
  await expect(page.locator('[data-pkc-field="schedule-day-label"]')).toContainText(/10月15日/);
});

/**
 * 🔴 **360px 未満は断り書きを出し、画面は止めない**(#632 段③ の裁定 ⑥ →
 * **字と消し方は #671 で user が決め直した**、2026-09-04)。
 *
 * > 「**この画面の幅では表示が崩れることがあります。横向きにすると直ります**」
 * > 「**OK 押したらで**」
 *
 * ⚠ 前の字(「この幅には対応していません ── 360px 以上でお使いください」)は、
 *   **スマホに窓が無い**ので「別の端末を使え」としか読めなかった ── 読んだ
 *   user にできることが 0 件だった。🔑 新しい字は**いまできる一手**を名指しする。
 *
 * ## ⚠ ここで測るもの / 測らないもの
 *
 * 「変わったときだけ伝える」は替え玉で数える側が持つ
 * (`tests/adapter/too-narrow.test.ts`)。ここが持つのは実ブラウザにしか無い 3 つ:
 * ① 実際に `matchMedia` が真になって**帯へ届くか** ② **止まっていないか**
 * ③ 🔴 **「OK」が本当に押せる所に在るか**(いちばん狭い画面で、帯からも
 *    画面からもはみ出していないか ── 押せない消し口は無いのと同じである)。
 */
test('🔴 340px では断り書きが出て、OK で消せて、それでも書ける (#671)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 340, height: 700 });
  await gotoApp(page);
  await dismissAnnounce(page);

  /**
   * ⚠ **状態の行へスコープする**(CLAUDE.md §1 の 7 度目 / 8 度目)── root 全体で
   *   探すと、マニュアルやお知らせの散文に満たされて**常に真**になりうる。
   */
  const status = page.locator(REGION('status'));
  await expect(status, '対応外の幅なのに何も言わない').toContainText('表示が崩れることがあります');
  /**
   * 🔴 **いまできる一手を名指しする**(user 裁定 2026-09-04、#671 の裁定 2)。
   * ⚠ 前の字「360px 以上でお使いください」は、**スマホに窓が無い**ので
   *   「別の端末を使え」としか読めなかった ── 読んだ user にできることが 0 件だった。
   */
  await expect(status, 'いまできる一手(横向き)を書いていない').toContainText('横向き');

  /**
   * 🔴 **止めない**(裁定の後半。ここが本題である)── 断り書きを出したあとも
   *   **ふつうに書けて、書いたものが残る**。
   * ⚠ 「行が増えた」ではなく**題名で**見る ── 数だけ見ると、別の理由で増えた行に
   *   満たされる。
   */
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('細い端末のメモ');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(
    page.locator(REGION('sidebar')),
    '対応外の幅だと書けない(画面が止まっている)',
  ).toContainText('細い端末のメモ');

  // ⚠ 断り書きは消えていない(書いたら流れる、では「1 度だけ」の意味が無い)
  await expect(status, '書いたら断り書きが消えた').toContainText('表示が崩れることがあります');

  /**
   * 🔴 **その字が、その幅の帯に収まっている**(着地前の動線レビューが突いた盲点)。
   *
   * ⚠ `toContainText` は**画面の外へ落ちた字でも真になる**(実測:43 字の版で
   *   `scrollHeight 25 / clientHeight 20`)。
   * 🔴 **いまは押す口(OK)が横に並ぶので、字だけのときより厳しい** ──
   *   帯は `min-height` に変えて伸びるようにしたが、**伸びた結果が画面の外へ
   *   出ていないか**は実ブラウザでしか読めない。
   * 🔑 いちばん狭い画面へ向けた字は、**その画面で測る**。
   */
  const fit = await status.evaluate((el) => ({
    clientH: el.clientHeight,
    scrollH: el.scrollHeight,
    bottom: Math.round(el.getBoundingClientRect().bottom),
    innerH: window.innerHeight,
  }));
  /**
   * 🔴 **主張を「はみ出していない」から「食う丈の上限」へ書き換えた**
   * (着地前レビュー A-2、2026-09-04)。
   *
   * ⚠ 帯を `height: 20px` 固定から `min-height` + `flex-wrap` に変えた時点で、
   *   **`scrollHeight <= clientHeight` は常に真**になった(内容に合わせて伸びるので)。
   *   `bottom <= innerH` も、status の grid 行が `auto`・本文が `minmax(0,1fr)` なので
   *   **帯が伸びると本文が縮むだけ**で常に真である ── 2 本とも鳴らなくなっていた。
   * 🔑 いま守るべきは「**いちばん狭い画面で、帯が本文を食い過ぎない**」である。
   *   ⚠ 上限は**実測で置く** ── 340px では **72px**(字が 2 行 + 押す口 32px が
   *   その下に回り込む)。窓の丈 700px に対して約 10% で、しかも押せば消える。
   *   🔑 **80 は「これ以上は増やさない」の線**であって、72 が理想という意味ではない
   *   (増やすなら測り直して、なぜ増えたかを書く)。
   */
  /**
   * 🔴 **2026-11-23: 80 → 96 へ測り直した**。⚠ 理由: 画面下の常設の帯が、**消せる浮き札(カード)**になった ── 余白(上下 8px)と枠(1px)が
   *   付いて約 14px 高い(85px)。⚠ そのうえ浮き札は grid の行を持たず本文に重なるだけなので、**本文を食わない**(以前の 80 は「本文を食い過ぎない」ための線)。
   *   96 は「これ以上は増やさない」線のまま(実測 85px + 余裕)。
   */
  expect(fit.clientH, `断り書きの帯が ${fit.clientH}px も食っている`).toBeLessThanOrEqual(96);
  // ⚠ 空振り防止 ── 帯そのものが画面の中に在る(0 高さで「収まった」ではない)
  expect(fit.clientH, '帯に高さが無い(何も測っていない)').toBeGreaterThan(0);
  expect(fit.bottom, '帯が画面の外に在る').toBeLessThanOrEqual(fit.innerH);

  /**
   * 🔴 **押す口が本当に押せる**(user 裁定 2026-09-04、#671 の裁定 3「OK 押したらで」)。
   *
   * ⚠ 直す前は**押す口が 1 つも無かった** ── 読んだ user は消し方を持たない。
   * ⚠ `toBeVisible()` では足りない(覆われていても真になる)ので、
   *   `clickReal` で**実際に指が当たる**ことごと見る。
   */
  const ok = page.locator('[data-pkc-field="too-narrow-ok"]');
  await expect(ok, '断り書きに押す口が無い(消し方が画面に無い)').toBeVisible();
  const okBox = await ok.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      h: Math.round(r.height),
      bottom: Math.round(r.bottom),
      innerH: window.innerHeight,
      hit: at?.getAttribute('data-pkc-field') ?? null,
    };
  });
  expect(okBox.hit, 'OK が覆われていて押せない').toBe('too-narrow-ok');
  expect(okBox.h, `OK の押し所が ${okBox.h}px(32px 未満)`).toBeGreaterThanOrEqual(32);
  expect(okBox.bottom, 'OK が画面の外に在る').toBeLessThanOrEqual(okBox.innerH);

  /**
   * 🔴 **状態の字が出入りしても OK は動かない**(2026-11-21、フル smoke の負荷下で OK の押しが 1 度失われた)。
   * ⚠ 直す前は帯が状態の字と同じ行に並んでいて、書き込みが 400ms を超えると遅れて入る「保存中…」で
   *   OK が 42px 横へずれた(押そうとした所が状態の字の上になる)。負荷しだいで指を下ろす瞬間に起きる。
   * 🔑 状態の字の器に**一時的に字を足して**位置を測り、すぐ外す ── 出入りの時期は負荷任せで狙えないので、
   *   配置だけを決定的に測る。⚠ 器の中身(読み上げの子)は触らず、足した 1 個だけを外す。
   */
  const okShift = await page.evaluate(() => {
    const okEl = document.querySelector('[data-pkc-field="too-narrow-ok"]')!;
    const text = document.querySelector('[data-pkc-field="status-text"]')!;
    const at = (): [number, number] => {
      const r = okEl.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y)];
    };
    const before = at();
    const probe = document.createElement('span');
    probe.textContent = '保存中… 状態の字が長く出て折り返すときも OK の位置は変わらない';
    text.append(probe);
    const during = at();
    probe.remove();
    return { before, during };
  });
  expect(okShift.during, '状態の字が出入りすると OK が動く(押しが外れる)').toEqual(okShift.before);

  await clickReal(page, '[data-pkc-field="too-narrow-ok"]');
  await expect(status, 'OK を押しても断り書きが消えない').not.toContainText(
    '表示が崩れることがあります',
  );

  /**
   * 🔴 **押した後は、狭め直しても出てこない。**
   * ⚠ 出るなら「押しても消えない」のと体験が同じである ── 窓を掴んでいる間じゅう
   *   同じ字を消し続けることになる。
   */
  await page.setViewportSize({ width: 800, height: 700 });
  await page.setViewportSize({ width: 340, height: 700 });
  await expect(status, 'OK を押したのにまた出てきた').not.toContainText(
    '表示が崩れることがあります',
  );

  /**
   * 🔴 **押した後は、次に開いても出ない**(#687 E-1、user 裁定 2026-09-04)。
   * ⚠ 直す前は閉包変数だったので、読み込み直すたびに同じ字が出て同じ OK を
   *   押させていた。🔑 unit は store を渡し直して再現するが、**本物の `localStorage`
   *   を跨いで残るか**は実ブラウザでしか読めない ── ここで `reload` する。
   * ⚠ 空振り防止 ── 同じ test の冒頭で「押す前は出る」を見ている(= 憶えていなければ
   *   この幅では必ず出る)ので、ここが hidden なら憶えたからである。
   */
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });
  await expect(page.locator(REGION('shell')), '読み込み直しても版面が出ない').toBeAttached();
  await expect(status, 'OK を押したのに、読み込み直したらまた出た').not.toContainText(
    '表示が崩れることがあります',
  );

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **押さずに広げたら畳む**(#671。上の test の**対照群**)。
 *
 * ⚠ 上だけだと「一度出たら二度と出ない」実装が素通りする ── そちらは
 *   OK を押していない人にも二度と出ないので、別の欠陥である。
 * 🔴 そして**広げたら畳む**のがここの主張である:1440px の画面で
 *   「この画面の幅では表示が崩れる」と出したままにしない(画面に嘘を出さない)。
 */
test('🔴 押さずに広げたら畳み、狭め直せばまた出る (#671)', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 700 });
  await gotoApp(page);
  await dismissAnnounce(page);
  const status = page.locator(REGION('status'));
  await expect(status, '前提が崩れた(狭くしても出ていない)').toContainText(
    '表示が崩れることがあります',
  );

  await page.setViewportSize({ width: 800, height: 700 });
  await expect(status, '広げても出したまま(対応している幅で嘘をついている)').not.toContainText(
    '表示が崩れることがあります',
  );

  // 🔑 押していないので、狭め直せばまた出る
  await page.setViewportSize({ width: 340, height: 700 });
  await expect(status, '押していないのに二度と出ない').toContainText(
    '表示が崩れることがあります',
  );
});

/**
 * 🔴 **対照群 ── 対応している幅では 1 文字も出さない**(#632 段③)。
 *
 * ⚠ これが無いと、「いつでも言う」実装が上の test を満たして**そのまま通る**
 *   (境目を `PHONE_MIN_PX` 未満から `PHONE_MAX_PX` 以下へ広げる変異がまさにそれ)。
 * 🔑 幅は **`PHONE_MIN_PX` ちょうど**にする ── 境目の外側 1px で見る。
 */
test('🔴 360px ちょうどでは断り書きを出さない', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await gotoApp(page);
  await dismissAnnounce(page);
  // ⚠ 空振り防止 ── スマホ用画面には**なっている**(幅が届いていない、ではない)
  await expect(page.locator(REGION('shell'))).toHaveAttribute('data-pkc-layout', 'phone');
  await expect(
    page.locator(REGION('status')),
    '対応している幅なのに断り書きが出ている',
  ).not.toContainText('表示が崩れることがあります');

  /**
   * 🔴 **「システム」のボタンの列は 360px でも折れない**(#1038 段J-2)。
   * ⚠ 新しい起動は足さない ── この test が既に開いている道中で見る
   * (`scripts/smoke-budget.mjs`)。
   */
  await expectSettingsChoiceRowsDoNotWrap(page, 360);
});

/**
 * 🔴 **横に倒したスマホ(844×390)もスマホ用画面にする**(#663、推薦 ①)。
 *
 * ## なぜ要るか(`scripts/phone-probe.mjs` の実測、2026-09-04)
 *
 * 直す前は幅だけで切っていたので 844×390 は **2 列版面**に落ち、一覧 186px に
 * 帯 4 本(タブ / 探す / 作る / まとめ)が折り返して一覧の丈を超え、はみ出した
 * **「操作を探す」が、下に寝た情報ペインに覆われて押せなかった**
 * (カード開 = announce に、閉 = inspector に覆われる ── 4 行とも)。
 *
 * ## ここで測るもの
 *
 * ① 高さ 390 で **スマホ用画面になっている**こと(unit は替え玉なので寸法を測れない)
 * ② 一覧ページの **「操作を探す」が指に当たる**こと ── 判定は probe と同じ
 *    `elementFromPoint`(`toBeVisible()` は覆われていても真になる)。
 */
test('🔴 横に倒したスマホ(844×390)でもスマホ用画面になり、「操作を探す」が押せる (#663)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await gotoApp(page);
  await dismissAnnounce(page);

  await expect(
    page.locator(REGION('shell')),
    '高さ 390px なのに 2 列版面のまま(幅だけで切っている)',
  ).toHaveAttribute('data-pkc-layout', 'phone');

  // 🔴 一覧ページ(ノートを開いていない)の「操作を探す」が、自分に当たる
  const hit = await page.locator('[data-pkc-action="open-palette"]').first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      bottom: Math.round(r.bottom),
      innerH: window.innerHeight,
      own: at === el || el.contains(at),
      cover: at?.closest('[data-pkc-region]')?.getAttribute('data-pkc-region') ?? null,
    };
  });
  // ⚠ 空振り防止 ── 面積を持って画面の中に在る(0×0 で「当たった」ではない)
  expect(hit.w, '「操作を探す」に幅が無い(台の空振り)').toBeGreaterThan(0);
  expect(hit.h, '「操作を探す」に高さが無い(台の空振り)').toBeGreaterThan(0);
  expect(hit.bottom, '「操作を探す」が画面の外に在る').toBeLessThanOrEqual(hit.innerH);
  expect(hit.own, `「操作を探す」が覆われている(覆っているのは ${hit.cover ?? '(なし)'})`).toBe(true);

  /**
   * 🔴 **横向きの iPhone の縁(左右のノッチ・Dynamic Island と下のホームインジケータ)に被らない**(#2136)。
   * ⚠ 新しい起動は足さない(この test の道中。`scripts/smoke-budget.mjs`)。
   */
  const LAND = { top: 0, right: 59, bottom: 21, left: 59 };
  await setSafeArea(page, LAND);
  await expectInsideSafeArea(page, LAND, ['browse-tabs', 'collection-bar', 'sidebar'], '844×390 一覧ページ');
  await expectTopPlate(page, LAND, [], '844×390 一覧ページ'); // 横向きは上の縁が 0 ── 板も高さ 0(#2141)
  await setSafeArea(page, null);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **低い窓では、追記欄を最初から畳んで本文を 300px 以上に**(#701。user 裁定 2026-09-04 案 A)。
 *
 * ## 直す前(2026-09-05 実測、844×390・ノート 1 件開いた直後)
 *
 * 本文の器 **230px** / 追記欄 107px / ページの帯 36px ── 7〜8 行しか読めず、
 * 畳む取っ手は 8px で、⋯ にも「追記欄を畳む」が無かった。
 *
 * ## ここで見るもの
 *
 * ① 開いた直後に本文の器が 300px 以上 ② 畳んだ所に「ここに追記する」の帯(1 行、押せる)
 * ③ 帯を押すと欄が出て、送ると元どおり畳む(`peek` の作法)④ 記録(`pkc3.panes`)は動かない
 */
test('🔴 横に倒したスマホ(844×390)では追記欄が畳まれて本文が 300px 以上、帯から追記して戻る (#701)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 844, height: 390 });
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);

  const detail = page.locator(REGION('detail'));
  const append = page.locator(REGION('append'));
  const grip = page.locator('[data-pkc-region="pane-grip"][data-pkc-axis="y"]');
  await expect(append, '低い窓なのに追記欄が開いている').toBeHidden();
  const body = (await detail.boundingBox())!;
  expect(body.height, `本文の器が 300px に届かない(${Math.round(body.height)}px)`).toBeGreaterThanOrEqual(300);

  // ② 帯 ── 字は `::after`(button の字に入れると aria-label と二重になる)
  const band = await grip.evaluate((el) => ({
    text: getComputedStyle(el, '::after').content,
    h: Math.round(el.getBoundingClientRect().height),
  }));
  expect(band.text, '帯の字が「ここに追記する」でない').toContain('ここに追記する');
  expect(band.h, `帯が 1 行の丈を持たない(${band.h}px)`).toBeGreaterThanOrEqual(24);

  // ③ 押すと欄が出る → 打って送る → 元どおり畳む
  await clickReal(page, grip);
  await expect(append, '帯を押しても欄が出ない').toBeVisible();
  await page.locator('[data-pkc-field="append-input"]').fill('横向きで 1 行');
  await clickReal(page, '[data-pkc-action="append-entry"]');
  await expect(detail, '追記が本文に入っていない').toContainText('横向きで 1 行');
  await expect(append, '送った後に畳み直されていない').toBeHidden();

  // ④ 記録は 1 byte も動いていない
  const saved = await page.evaluate(() => localStorage.getItem('pkc3.panes'));
  expect(saved ?? '', 'こちらの畳みが記録に書かれた(PC の見え方まで変わる)').not.toContain('append');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * ⚠ **対照群 ── 縦のスマホ(360×640)では追記欄は出たまま**(本文は 480px 取れる)。
 * 🔑 そして取っ手は見た目 8px のまま、**指の押し所は 24px 以上**(#701 C)──
 *   `boundingBox` には出ないので `elementFromPoint` で上下 ±10px を突く。
 */
test('⚠ 縦のスマホ(360×640)では追記欄は畳まず、取っ手は 8px のまま 24px 以上で押せる (#701)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);

  await expect(page.locator(REGION('append')), '縦の窓なのに追記欄が畳まれた').toBeVisible();
  const hit = await page
    .locator('[data-pkc-region="pane-grip"][data-pkc-axis="y"]')
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const own = (dy: number): boolean => {
        const at = document.elementFromPoint(cx, r.y + r.height / 2 + dy);
        return at === el || el.contains(at);
      };
      return { h: Math.round(r.height), above: own(-10), on: own(0), below: own(10) };
    });
  expect(hit.h, '取っ手の見た目が 8px でない').toBe(8);
  expect(hit.on, '取っ手そのものが押せない').toBe(true);
  expect(hit.above && hit.below, '取っ手の押し所が 24px に広がっていない(上下 ±10px で当たらない)').toBe(
    true,
  );
  // ⚠ 記録が無いのだから、帯の字は出ない(user が畳んだ回と同じ 8px の取っ手)
  const text = await page
    .locator('[data-pkc-region="pane-grip"][data-pkc-axis="y"]')
    .evaluate((el) => getComputedStyle(el, '::after').content);
  expect(text, '畳んでいないのに「ここに追記する」が出ている').not.toContain('ここに追記する');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * ⚠ **対照群 ── 幅も高さも足りている窓(1280×720)はスマホ用画面にならない**(#663)。
 * 🔑 これが無いと、「いつでもスマホ用画面」にする実装が上を満たして通る。
 *   ⚠ そして「操作を探す」はここでも押せる ── 押せないなら計器の話である
 *   (`phone-probe.mjs` が対照群でやっているのと同じ検算)。
 */
test('⚠ 1280×720 はスマホ用画面にならず、「操作を探す」も押せる(対照群) (#663)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await gotoApp(page);
  await dismissAnnounce(page);
  await expect(page.locator(REGION('shell')), '広い窓なのにスマホ用画面').not.toHaveAttribute(
    'data-pkc-layout',
    'phone',
  );
  const own = await page.locator('[data-pkc-action="open-palette"]').first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return at === el || el.contains(at);
  });
  expect(own, '対照群で「操作を探す」が押せない(計器の話)').toBe(true);
});

/**
 * 🔴 **スマホでは 2 ペインを「1 枚ずつ」出す**(user 裁定 2026-09-04、#671)。
 *
 * > 「**左ペイン表示と右ペイン表示に分けて、どちらかを開いている際は、
 * > もう片方の行き先だけ示す。みたいな簡易 UI にすればよいのでは?**」
 *
 * ## user の物語
 *
 * 電車で写真をフォルダへ片づけたい → 2 ペインを開く → **1 枚が版面を丸ごと使う**
 * ので、どの箱に居るか(パンくず)も、何が在るか(行)も同時に読める。
 * 移したくなったら「**右へ移す**」を押す ── 相手は画面に居ないが、字が行き先を言う。
 *
 * ## ⚠ ここでしか測れないもの
 *
 * `display: none` が実際に効いて**箱が 1 つになる**ことは happy-dom では読めない
 * (unit が持つのは**規則が在ること**まで ── `tests/adapter/phone-layout.test.ts`)。
 * 🔑 ここが持つのは**解けた寸法**と、**押せるか**と、**切り替わるか**である。
 */
for (const [name, w, h] of [
  ['縦', 375, 667],
  ['横', 667, 375],
] as const) {
  /**
   * 🔑 **向きの 2 本を同じ主張で回す** ── 撤回した「積む」案は向きで得失が
   *   反転していた(縦は得・横は損)ので、向きごとに違う形を要求していた。
   *   1 枚ずつなら**どちらでも同じ**になる ── それをここで確かめる。
   */
  test(`🔴 スマホ(${name})の 2 ペインは 1 枚だけ出し、行き先の字で移せる`, async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.setViewportSize({ width: w, height: h });
    await gotoApp(page);
    await dismissAnnounce(page);

    await createEntry(page, 'folder');
    await page.locator('[data-pkc-field="editor-title"]').fill('はこ');
    await clickReal(page, '[data-pkc-action="commit-edit"]');
    await clickReal(page, '[data-pkc-field="phone-back"]');
    await createEntry(page, 'text');
    await clickReal(page, '[data-pkc-action="commit-edit"]');
    await clickReal(page, '[data-pkc-field="phone-back"]');

    await openBrowse(page, 'launcher');
    await openViewPane(page, 'dual');

    // ⚠ 空振り防止 ── この幅でもスマホ用画面には**なっている**
    await expect(page.locator(REGION('shell'))).toHaveAttribute('data-pkc-layout', 'phone');

    const shape = () =>
      page.evaluate(() => {
        const panes = [
          ...document.querySelectorAll('[data-pkc-region="dual-pane"]'),
        ] as HTMLElement[];
        const box = (p: HTMLElement) => {
          const r = p.getBoundingClientRect();
          const crumbs = p.querySelector(
            '[data-pkc-region="dual-crumbs"]',
          ) as HTMLElement | null;
          const head = p.querySelector('[data-pkc-region="dual-head"]') as HTMLElement | null;
          return {
            side: p.getAttribute('data-pkc-side'),
            /**
             * 🔴 **`visibility` で見る**(着地前の動線レビュー C の直しに合わせた)。
             * ⚠ 隠す側は `display: none` ではなく `visibility: hidden` なので、
             *   **箱は在る**(`width > 0`)── 大きさで見ると「2 枚出ている」と読む。
             */
            shown: getComputedStyle(p).visibility !== 'hidden',
            inert: p.hasAttribute('inert'),
            w: Math.round(r.width),
            h: Math.round(r.height),
            label: p.getAttribute('aria-label'),
            crumbW: crumbs ? Math.round(crumbs.clientWidth) : -1,
            headOver: head ? Math.round(head.scrollWidth) - Math.round(head.clientWidth) : -1,
          };
        };
        const sw = document.querySelector(
          '[data-pkc-region="dual-switch"]',
        ) as HTMLElement | null;
        return {
          panes: panes.map(box),
          innerW: window.innerWidth,
          /**
           * 🔴 **丈は器(`dual-body`)との比で見る**(2026-09-05、#706 で踏んだ)。
           * ⚠ 直す前は `> 200px` の実数だった ── 指の端末で行を 34px にした日に、
           *   横向き(667×375)の 2 ペインは器ごと縮んで **189px** になり、
           *   **積んでもいないのに落ちた**(主張は「1 枚が版面を丸ごと使う」であって
           *   「200px 以上ある」ではない)。積むと 1 枚は器の**半分**(136/272)になるので、
           *   比で見れば 2 つの状態は離れたまま分かれる。
           */
          bodyH: Math.round(
            document.querySelector('[data-pkc-region="dual-body"]')?.getBoundingClientRect()
              .height ?? 0,
          ),
          switcher:
            sw === null
              ? null
              : {
                  text: (sw.textContent ?? '').trim(),
                  to: sw.getAttribute('data-pkc-side'),
                  h: Math.round(sw.getBoundingClientRect().height),
                  shown: sw.getBoundingClientRect().height > 0,
                },
          moveLabel: (
            document.querySelector('[data-pkc-field="dual-move"]')?.textContent ?? ''
          ).trim(),
          /**
           * 🔴 **門を N 個置いたら、N 個目だけが鳴る場面を N 通り作る**
           * (着地前レビュー M1、2026-09-04)。⚠ `dual-move` だけを見ていたので、
           *   `it.directed` を落として**全部に行き先を付ける**変異が生き延びた
           *   (「右へ名前」「右へゴミ箱」と出るのに緑)。
           */
          copyLabel: (
            document.querySelector('[data-pkc-field="dual-copy"]')?.textContent ?? ''
          ).trim(),
          renameLabel: (
            document.querySelector('[data-pkc-field="dual-rename-begin"]')?.textContent ?? ''
          ).trim(),
          /**
           * 🔴 **図案だけの均一なタイルになったので、字の切れではなく寸法を見る**
           * (#1054 段②。旧「`cmd-label` が `scrollWidth > clientWidth` で切れて
           *   いないか」は、名前を見た目だけ隠す形にした時点で意味を失った ──
           *   `clientWidth` が常に 1px なので、常に「切れている」と出てしまう)。
           * ⚠ **どれも同じ大きさ**(44px 四方)で、帯の外へ出ていないことを見る。
           */
          tiles: [
            ...document.querySelectorAll('[data-pkc-region="dual-commands"] [data-pkc-bar-tile]'),
          ].map((el) => {
            const r = el.getBoundingClientRect();
            const bar = el.closest('[data-pkc-region="dual-commands"]')!.getBoundingClientRect();
            return {
              action: el.getAttribute('data-pkc-action'),
              w: Math.round(r.width),
              h: Math.round(r.height),
              overflow: Math.round(
                Math.max(bar.left - r.left, r.right - bar.right, bar.top - r.top, r.bottom - bar.bottom),
              ),
            };
          }),
        };
      });

    const first = await shape();
    expect(first.panes, '2 ペインが揃っていない(台の前提が崩れた)').toHaveLength(2);

    // ① 🔴 **出ているのは 1 枚だけ**(積んだのでも、横に割ったのでもない)
    const shown = first.panes.filter((p) => p.shown);
    expect(shown.map((p) => p.side), '1 枚だけ出ていない').toEqual(['left']);

    const only = shown[0]!;
    // ⚠ 隠した側は**焦点も受けない**(`visibility` だけでは Tab で入れる)
    const hiddenSide = first.panes.find((p) => !p.shown)!;
    expect(hiddenSide.inert, '隠した側に焦点が入る(Tab で見えないペインへ行ける)').toBe(true);
    // ② 🔴 **その 1 枚が版面を丸ごと使う**(直す前は 184px / 積むと丈 136px)
    expect(only.w, `ペインが窓より狭い(${only.w}px / 窓 ${first.innerW}px)`).toBeGreaterThan(
      first.innerW - 20,
    );
    // ⚠ 空振り防止 ── 器そのものが潰れているなら、比で見ても何も言っていない
    expect(first.bodyH, `2 ペインの器が潰れている(${first.bodyH}px)`).toBeGreaterThan(100);
    expect(
      only.h,
      `ペインが器を丸ごと使っていない(${only.h}px / 器 ${first.bodyH}px ── 積んでいる形)`,
    ).toBeGreaterThan(first.bodyH * 0.9);
    /**
     * ③ 🔴 **実害そのもの ── パンくずに幅が在る**。
     * ⚠ 直す前の実測は `scrollWidth 41 / clientWidth 0` ── 字は在るのに 1px も見えない。
     */
    expect(only.crumbW, 'パンくずの幅が 0(どの箱に居るか読めない)').toBeGreaterThan(20);
    expect(only.headOver, `見出し帯が横に ${only.headOver}px はみ出している`).toBeLessThanOrEqual(0);
    // ④ ⚠ 呼び名は「左 / 右」のまま(積まないので「上 / 下」には戻らない)
    expect(only.label, '呼び名が左右になっていない').toBe('左のペイン');

    /**
     * ⑤ 🔴 **行き先のボタンが出ていて、押し所が 32px 以上**(user 裁定)。
     * ⚠ 相手が画面に居ないので、**これが唯一の帰り道**である ── 出ていなければ
     *   右のペインへ二度と行けない(片道の操作を作らない、user 指示 2026-08-23)。
     */
    expect(first.switcher, '行き先のボタンが組まれていない').not.toBeNull();
    expect(first.switcher!.shown, 'スマホなのに行き先のボタンが出ていない').toBe(true);
    expect(first.switcher!.text, '行き先が字に出ていない').toContain('右のペイン');
    expect(first.switcher!.h, `押し所が ${first.switcher!.h}px(32px 未満)`).toBeGreaterThanOrEqual(32);

    /**
     * ⑥ 🔴 **操作の字に行き先が入る**(user 裁定)── 相手が画面に居ないので、
     *    「移す」だけではどこへ行くか読めない。
     */
    expect(first.moveLabel, '操作の字に行き先が入っていない').toContain('右へ移す');
    /**
     * 🔴 **7 つとも同じ寸法(44px)で、帯からはみ出していない**(#1054 段②)。
     *
     * ⚠ 直す前の実測(375×667、1 行 7 等分):**7 つ全部**が字として切れていた ──
     *   「右へ写す」は **53px 必要 / 15px しか無い**(全角 1 字)。図案だけの
     *   均一なタイルにしたので、字の長さで幅が変わる問題そのものが無くなった。
     */
    // 🔴 #1442 S3-2: 帯のタイルは 4 つ(名前・フォルダ・ノートは「その他 ▾」の奥 ── 字の見える行なので 44px のタイルではない)
    expect(first.tiles.length, '2 ペインの操作タイルが 4 つ拾えていない').toBe(4);
    for (const t of first.tiles) {
      expect(t.w, `${t.action} の幅が 44px でない(${t.w}px)`).toBe(44);
      expect(t.h, `${t.action} の高さが 44px でない(${t.h}px)`).toBe(44);
      expect(t.overflow, `${t.action} が帯から ${t.overflow}px はみ出している`).toBeLessThanOrEqual(0);
    }
    // 🔑 **行き先が入るのは「コピー」「移す」だけ**(2 件とも見る。#587 D-1 で「写す」→「コピー」)
    expect(first.copyLabel, '「コピー」に行き先が入っていない').toContain('右へコピー');
    /**
     * 🔴 **対照群 ── 行き先を入れない側**。⚠ これが無いと、`it.directed` を
     *   無視して**全部に行き先を付ける**変異が素通りする(「右へ名前」と出る)。
     */
    expect(first.renameLabel, '行き先の要らない操作にまで行き先を付けている').not.toContain('右へ');

    /**
     * ⑦ 🔴 **押したら本当に切り替わる**(押せるだけ、では帰り道にならない)。
     * ⚠ `toBeVisible()` では足りない ── 覆われていても真になるので、
     *   `clickReal` で**実際に指が当たる**ことごと見る。
     */
    await clickReal(page, '[data-pkc-region="dual-switch"]');
    const after = await shape();
    expect(
      after.panes.filter((p) => p.shown).map((p) => p.side),
      '押しても右のペインに切り替わらない',
    ).toEqual(['right']);
    // ⚠ **行き先も裏返る**(裏返らないと、左へ戻る道がその場で消える)
    expect(after.switcher!.text, '行き先が左に裏返っていない').toContain('左のペイン');
    expect(after.moveLabel, '操作の字が左向きに裏返っていない').toContain('左へ移す');

    /**
     * ⑧ 🔴 **どちらの側でも「移す」が押せる**(片道の操作を作らない)。
     * ⚠ `elementFromPoint` で見る ── 覆われていると `toBeVisible` は素通りする。
     */
    const hitMove = () =>
      page.locator('[data-pkc-field="dual-move"]').evaluate((el) => {
        const r = el.getBoundingClientRect();
        const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return {
          field: at?.closest('[data-pkc-field]')?.getAttribute('data-pkc-field') ?? null,
          h: Math.round(r.height),
        };
      });
    const hit = await hitMove();
    expect(hit.field, '右を元にすると「移す」が押せない').toBe('dual-move');
    // 🔑 操作の 7 つも 32px(user 裁定)
    expect(hit.h, `操作の押し所が ${hit.h}px(32px 未満)`).toBeGreaterThanOrEqual(32);

    /**
     * ⑨ 🔴 **切り替えたら、新しい側へ焦点が移る**(着地前レビュー B-5)。
     *
     * ⚠ 2 ペインの鍵(F5 / F6 / Tab …)は**焦点がペインの中に在るとき**しか効かない。
     *   行き先のボタンはペインの外に在り、押した瞬間に元のペインは `inert` になるので、
     *   焦点を移さないと `<body>` へ落ちて**鍵が 1 つも効かなくなる**
     *   (720px 未満のノート PC で現実に届く)。
     */
    const focusIn = await page.evaluate(
      () =>
        document.activeElement?.closest('[data-pkc-region="dual-pane"]')?.getAttribute(
          'data-pkc-side',
        ) ?? null,
    );
    expect(focusIn, '切り替えた先へ焦点が移っていない(2 ペインの鍵が死ぬ)').toBe('right');

    // ⚠ 戻り道の対照群 ── もう一度押せば左へ帰る(往復できる)
    await clickReal(page, '[data-pkc-region="dual-switch"]');
    const back = await shape();
    expect(
      back.panes.filter((p) => p.shown).map((p) => p.side),
      '左のペインへ帰れない(片道になっている)',
    ).toEqual(['left']);

    /**
     * ⑩ 🔴 **窓の幅がパソコン側へ跨いだら、操作の字も戻る**(着地前レビュー B-1 / G。
     *    2026-09-04 に実測して**壊れていることを確かめた**)。
     *
     * ⚠ 窓の幅は `state` を 1 バイトも動かさないので、`render` に届く経路が
     *   `appPhone` の `onToggle` **1 本しか無い** ── 直す前はそこが
     *   `applyPaneVisibility` しか呼んでおらず、実測(375 → 1440)で
     *   **2 枚とも出ているのに字は「F6右へ移す」のまま**だった。
     */
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator(REGION('shell'))).not.toHaveAttribute(
      'data-pkc-layout',
      'phone',
    );
    const wide = await shape();
    expect(wide.moveLabel, 'パソコンの幅にしても、スマホ用の字が残っている').not.toContain(
      'へ移す',
    );
    expect(
      wide.panes.filter((p) => p.shown).map((p) => p.side),
      'パソコンの幅にしても 1 枚のまま',
    ).toEqual(['left', 'right']);

    expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
  });
}

/**
 * 🔴 **パソコンは 1px も変えない**(user 裁定 2026-09-04)── 上の 2 本の**対照群**。
 *
 * ⚠ これが無いと「いつも 1 枚だけ出す」実装が素通りする(スマホ側の主張は
 *   全部通ってしまう)── CLAUDE.md §1「代替物で満たせない条件にする」。
 */
test('🔴 パソコンの 2 ペインは 2 枚とも出たまま、行き先のボタンは出ない (#671)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');

  // ⚠ 空振り防止 ── この幅ではスマホ用画面に**なっていない**
  await expect(page.locator(REGION('shell'))).not.toHaveAttribute('data-pkc-layout', 'phone');

  const wide = await page.evaluate(() => {
    const panes = [
      ...document.querySelectorAll('[data-pkc-region="dual-pane"]'),
    ] as HTMLElement[];
    const sw = document.querySelector('[data-pkc-region="dual-switch"]') as HTMLElement | null;
    return {
      shown: panes.filter((p) => p.getBoundingClientRect().width > 0).length,
      labels: panes.map((p) => p.getAttribute('aria-label')),
      switcherShown: sw !== null && sw.getBoundingClientRect().height > 0,
      moveLabel: (
        document.querySelector('[data-pkc-field="dual-move"]')?.textContent ?? ''
      ).trim(),
    };
  });
  expect(wide.shown, 'パソコンでも 1 枚しか出ていない').toBe(2);
  expect(wide.labels, '呼び名が左右になっていない').toEqual(['左のペイン', '右のペイン']);
  expect(wide.switcherShown, 'パソコンに行き先のボタンが出ている').toBe(false);
  /**
   * 🔑 **字に行き先を入れない**(2026-08-19 の判断を守る)── 2 枚見えているので
   *   向きは焦点の地色が語っており、字を足すと焦点が移るたびに幅が変わって端が揃わない。
   */
  expect(wide.moveLabel, 'パソコンの操作にも行き先を入れている').not.toContain('へ移す');
});

/**
 * 🔴 **集中モードの鍵を押しても、見えない畳みが残らない**(#632 段④)。
 *
 * ## なぜ実ブラウザで見るか
 *
 * ⚠ 害の本体は **`localStorage` に残る**こと ── unit も台の `appPanes` は見られるが、
 *   **本物の `localStorage` へ書かれるか**と**画面が本当に動かないか**は
 *   実ブラウザにしか無い。
 * 🔴 実測(直す前、375×667):`pkc3.panes` が `null` → **`'sidebar inspector'`**
 *   に変わるのに、状態の行は**空のまま**で画面も 1px も動かなかった。
 *   ⚠ PC の幅へ戻すと**身に覚えのない畳み**が残る。
 */
test('🔴 スマホで集中モードの鍵を押すと理由が出て、畳みの記録は残らない', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const before = await page.evaluate(() => localStorage.getItem('pkc3.panes'));
  await page.keyboard.press('Control+Alt+Backslash');

  await expect(
    page.locator(REGION('status')),
    '黙って受けている(理由が出ていない)',
  ).toContainText('ペインは折りたためません');
  const after = await page.evaluate(() => localStorage.getItem('pkc3.panes'));
  expect(after, `畳みの記録が動いた(${String(before)} → ${String(after)})`).toBe(before);

  /**
   * 🔑 **対照群 ── 追記欄の鍵は効く**(まとめて断っていない)。
   * ⚠ 置かないと「スマホでは畳む鍵を全部殺す」実装がこの test を素通りする
   *   ── それは user 指示 2026-08-27 の道を 1 本殺すことになる。
   */
  const box = page.locator(REGION('append'));
  const shown = await box.isVisible();
  await page.keyboard.press('Alt+Backslash');
  await expect(box, '追記欄の鍵まで殺している').toBeVisible({ visible: !shown });
});

/**
 * 🔴 **指で行を押し続けると印が足される**(#687 D-1。user 裁定 2026-09-04)。
 *
 * ⚠ unit(`tests/adapter/long-press.test.ts`)は `PointerEvent` を**手で撃つ**ので、
 *   「実ブラウザが指の押下を `pointerType: 'touch'` の pointerdown として届け、
 *   500ms の間 `pointerup` も `click` も撃たず、離した後の `click` が捨てられる」
 *   という**ブラウザ側の順番**は見ていない。ここはそれだけを見る。
 * ⚠ **ブラウザの長押し(`contextmenu` / drag)との取り合い**は headless の合成 touch で
 *   は決まらない ── cowork の実機で確かめる(Android の drag が 500ms より先に
 *   始まると、印ではなく行が動く)。
 * 🔑 `page.touchscreen` は `tap` しか持たないので、CDP の `Input.dispatchTouchEvent`
 *   で `touchStart` → 600ms 待つ → `touchEnd` を撃つ(`live-editor.smoke.spec.ts` が
 *   CDP を使う型)。
 */
test('🔴 スマホで行を 600ms 押し続けると、印が 2 行になる (#687 D-1)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 375, height: 667 });
  await gotoApp(page);
  await dismissAnnounce(page);
  /**
   * 🔴 **スマホ幅でも、左下の 8 個は 1 行に詰め込まれる**(#1054 段②-2、F9。#1982 ③-d でゴミ箱が加わり 8 個)。
   * ⚠ 一覧のページ(この時点)は左の列そのものなので、`collection-bar` が
   *   画面いっぱいの幅で出ている ── 375px でも 44px タイル × 7 + gap 6px
   *   = 314px は 1 行に入る幅がある。
   */
  const rowTops = await page.evaluate(() =>
    [...document.querySelectorAll('[data-pkc-region="collection-bar"] button')].map((b) =>
      Math.round(b.getBoundingClientRect().top),
    ),
  );
  expect(rowTops, '前提が崩れている(8 個そろっていない)').toHaveLength(8);
  expect(rowTops, `スマホ幅で複数の段に分かれている: ${JSON.stringify(rowTops)}`).toEqual(
    new Array(8).fill(rowTops[0]),
  );
  // ノートを 2 件作る(印を 2 行にするのに 2 行要る)
  for (let i = 0; i < 2; i++) {
    await createEntry(page, 'text');
    await clickReal(page, '[data-pkc-action="commit-edit"]');
    await clickReal(page, '[data-pkc-field="phone-back"]');
  }
  await openBrowse(page, 'launcher');
  await openViewPane(page, 'dual');
  await expect(page.locator(REGION('shell'))).toHaveAttribute('data-pkc-layout', 'phone');

  const rows = page.locator(
    '[data-pkc-region="dual-pane"][data-pkc-side="left"] [data-pkc-region="dual-table"] tbody tr',
  );
  await expect(rows, '台の前提が崩れている(行が 2 つ無い)').toHaveCount(2);
  const marked = () =>
    page
      .locator(
        '[data-pkc-region="dual-pane"][data-pkc-side="left"] [data-pkc-region="dual-table"] tbody tr[data-pkc-marked]',
      )
      .count();

  // ① 素のタップで 1 行目に印(前提 ── 1 件)
  await rows.nth(0).tap();
  expect(await marked(), 'タップで印が 1 件になっていない').toBe(1);

  // ② 2 行目を 600ms 押し続ける
  const box = await rows.nth(1).boundingBox();
  expect(box, '2 行目の寸法が採れない').not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await page.waitForTimeout(600);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // ⚠ 離した後の `click` が捨てられていれば 2 件のまま(`set` が走ると 1 件に戻る)
  await page.waitForTimeout(100);
  expect(await marked(), '長押しで印が足されていない(または直後の click で 1 件に戻った)').toBe(2);

  /**
   * ③ 対照群 ── 短いタップ(100ms)は印を 1 件に付け替える(長押しが全タップを食っていない)。
   *
   * ⚠ ここは②の発火から **700ms 以内**(消費窓の内側)である ── 直す前はそこで
   *   この `click` まで捨てられ、**押したのに何も起きなかった**(2026-09-05 に赤で判明。
   *   CDP の `touchEnd` は `pointerup type=touch` を撃っており、時計は止まっていた)。
   *   ⚠ ここに待ちを足して緑にしない ── 待ちを足すと、その穴がまた開いても鳴らない。
   */
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await page.waitForTimeout(100);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(100);
  expect(
    await marked(),
    '長押しの直後の短いタップが捨てられた(消費窓が次の押下の click まで食った、または短いタップが長押しになった)',
  ).toBe(1);

  /**
   * ④ 🔴 **2 ペインの操作タイル(dual-commands)も同じ長押しで名前つきメニュー**
   *   (#1054 段②-2、F3a)。
   *
   * ⚠ 押すのは `dual-preview-toggle`(下見)── 押しても選択や本文を動かさないので、
   *   タイル自身の action が発火したかを `aria-pressed` の反転だけで見られる。
   * 🔑 いま `dual.focus` は 'left'(直前の②③で左を叩いた)、`solo`(phone 層)
   *   なので、`dual-copy` / `dual-move` の項目は「右へコピー」「右へ移す」の形で出る
   *   (`dual-filer.ts` の `renderCommands`)── これが 7 個の名前つき項目の実例。
   */
  const preview = page.locator(
    '[data-pkc-region="dual-commands"] [data-pkc-action="dual-preview-toggle"]',
  );
  const pressedBefore = await preview.getAttribute('aria-pressed');
  const pbox = await preview.boundingBox();
  expect(pbox, '前提が崩れている: 下見タイルの寸法が採れない').not.toBeNull();
  const px = pbox!.x + pbox!.width / 2;
  const py = pbox!.y + pbox!.height / 2;
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: px, y: py }],
  });
  await page.waitForTimeout(600);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '長押しで名前つきメニューが開かない').toBeVisible();
  const menuText = (await menu.textContent()) ?? '';
  // 🔴 #1442 S3-2: 帯のタイルは 4 つ(コピー・移す・ゴミ箱へ・プレビュー)。名前・フォルダ・ノートは「その他 ▾」の奥(下で開いて確かめる)
  for (const label of ['右へコピー', '右へ移す', 'ゴミ箱', 'プレビュー']) {
    expect(menuText, `${label} がメニューに無い(帯の 4 操作を数え上げていない)`).toContain(label);
  }
  // 🔑 タイル自身の action は発火していない(直後の click が飲み込まれている)
  await page.waitForTimeout(100);
  expect(
    await preview.getAttribute('aria-pressed'),
    'タイル自身の action が発火した(長押しの直後の click が飲み込まれていない)',
  ).toBe(pressedBefore);
  await page.keyboard.press('Escape');
  await expect(menu, 'Escape でメニューが閉じない').toBeHidden();

  // 残りの 3 操作(名前・フォルダ・ノート)は「その他 ▾」の奥 ── 指でも開けて、字の見える行で出る(7 操作が揃っている)
  await clickReal(page, '[data-pkc-region="dual-commands"] [data-pkc-field="dual-more"] > summary');
  for (const [action, label] of [
    ['dual-rename-begin', '名前を変える'],
    ['dual-mkdir', 'フォルダを作る'],
    ['dual-mknote', 'ノートを作る'],
  ] as const) {
    const item = page.locator(`[data-pkc-region="dual-commands"] [data-pkc-action="${action}"]`);
    await expect(item, `${label} が「その他 ▾」に出ない(7 操作が揃っていない)`).toBeVisible();
    expect(((await item.textContent()) ?? '').trim()).toBe(label);
  }

  expect(errors, `console/pageerror: ${errors.join(' | ')}`).toEqual([]);
});

/**
 * 🔴 **スマホでは本文の上の題名を出さない ── 帯の題名だけ**(#705 ①、user 裁定 案 A)。
 *
 * ⚠ 直す前は帯の題名と本文の `h2` が**2 段重ね**で、本文ページの縦を 27px 食っていた。
 * 🔑 観測点は 2 つで 1 組:①本文の題名が**場所ごと消えている**(`boundingBox()` が null)
 *   ②**同じ題名が帯に在る**(消しただけで読めなくなっていない ── 対照群)。
 */
test('🔴 本文ページで題名は帯にだけ出る(本文の上には出ない) (#705 ①)', async ({ page }) => {
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);
  await expect(page.locator(REGION('center'))).toBeVisible();

  // ⚠ 題名は情報ペイン(隠れているが DOM には在る)から読む ── 帯と別の口で同じ値を採る
  const title = (await page.locator('[data-pkc-field="inspector-title"]').textContent())?.trim() ?? '';
  expect(title, '題名が採れない(台の空振り)').not.toBe('');
  await expect(page.locator(REGION('phone-bar')), '帯に題名が無い(消しただけで読めなくなった)').toContainText(
    title,
  );
  const h2 = page.locator(`${REGION('center')} [data-pkc-field="detail-title"]`);
  expect(await h2.count(), '本文の題名の要素そのものが無い(DOM から消している ── CSS で消す設計と違う)').toBe(1);
  expect(await h2.boundingBox(), '本文の上に題名が出ている(帯と 2 段重ね)').toBeNull();
});

/**
 * 🔴 **書式バーの余りが、何段に折れても灰色にならない**(#705 ②、user 裁定 案 A)。
 *
 * ⚠ 直す前は `gap: 1px` + 下地 `--border` で線を作り、余りを `::after` で塗っていた ──
 *   `::after` は最後の段にしか居ないので、スマホで 2 段以上に折れると**上の段の余りが
 *   線色のベタ塗り**になった。
 * 🔑 観測点は**画素**である(`page.screenshot` を `scale: 'css'` で撮り、PNG を自前で読む)。
 *   CSS の字面は `tests/adapter/button-bars-css.test.ts` が持つ ── ここは user が見る色だけ。
 *   ⚠ 参照値は同じ画像から採る(ボタンの地 = 紙の地)── 色の綴りを test に貼らない(テーマで変わる)。
 * 🔴 #1982 段 2 で不変条件を替えた: 区切りは「1px の輪」ではなく**隙間**なので、ボタンの間も紙の色。
 */
test('🔴 スマホの書式バーは 1 段のまま、入り切らない物は「その他」へ ── ボタンの間も余りも紙の色で輪を引かない (#705 ② → #1982 段 2 → #2177 段 1)', async ({
  page,
}) => {
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text'); // 作った直後は編集中 ── 書式バーが出ている
  const bar = page.locator(REGION('format-bar'));
  await expect(bar).toBeVisible();

  // 🔴 #2177 段 1 ── スマホ用画面の編集中も書式バーは 1 段(開いて折り返す「…」は無い)。入り切らない物は「その他」の一覧へ回り、
  //   下の保存 / やめるは出ない(保存は上部のバー)
  await expect(bar.locator('[data-pkc-field="format-more"]'), '1 段に戻したのに「…」が残っている').toHaveCount(0);
  const more = bar.locator('[data-pkc-action="open-format-more"]');
  await expect(more, 'スマホ用画面に「その他」が出ていない').toBeVisible();
  const rowTops = async (): Promise<number> =>
    bar.evaluate((el) => new Set([...el.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => Math.round(b.getBoundingClientRect().top))).size);
  expect(await rowTops(), '書式のボタンが 2 段以上に折れている').toBe(1);
  expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth), '書式バーが横にはみ出している').toBeLessThanOrEqual(1);
  expect(await bar.evaluate((el) => el.querySelectorAll('[data-pkc-overflow]').length), '390px なのに「その他」へ何も回っていない(1 段に収める仕組みが動いていない)').toBeGreaterThan(0);
  await expect(page.locator('[data-pkc-region="append"][data-pkc-lock-editing]'), '編集中に下の保存 / やめるが出ている').toBeHidden();
  await expect(page.locator(`${REGION('phone-bar')} [data-pkc-action="commit-edit"]`), 'スマホの編集中に上部のバーに「保存」が無い').toBeVisible();

  const geo = await bar.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const btns = [...el.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => b.getBoundingClientRect());
    // 段ごとに分ける(top が同じ物が 1 段)
    const rows = new Map<number, DOMRect[]>();
    for (const r of btns) rows.set(Math.round(r.top), [...(rows.get(Math.round(r.top)) ?? []), r]);
    const ordered = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, rs]) => rs.sort((a, b) => a.left - b.left));
    return {
      box: { x: box.left, y: box.top, w: box.width, h: box.height },
      rows: ordered.map((rs) => ({
        mid: (rs[0]!.top + rs[0]!.bottom) / 2,
        firstLeft: rs[0]!.left,
        gapX: rs.length > 1 ? (rs[0]!.right + rs[1]!.left) / 2 : null,
        lastRight: rs[rs.length - 1]!.right,
      })),
    };
  });
  expect(geo.rows.length, `書式バーが ${geo.rows.length} 段になった`).toBe(1);
  expect(geo.box.h, `書式バーの高さ ${geo.box.h}px が 40px を超えた(標準書 §4)`).toBeLessThanOrEqual(40);
  const row = { ...geo.rows[0]!, rest: geo.box.x + geo.box.w - geo.rows[0]!.lastRight };
  expect(row.rest, `段の余りが ${row.rest.toFixed(1)}px しか無い(測れない)`).toBeGreaterThan(6);
  expect(row.gapX, '段に 2 つ目のボタンが無い(線の対照群が採れない)').not.toBeNull();

  const png = await page.screenshot({
    clip: { x: geo.box.x, y: geo.box.y, width: geo.box.w, height: geo.box.h },
    scale: 'css',
  });
  const at = (x: number, y: number): string => rgbAt(png, Math.floor(x - geo.box.x), Math.floor(y - geo.box.y)).join(',');
  // 🔴 #1982 段 2: 書式バーの区切りは線(輪)ではなく隙間 ──「ボタンの間 / 段の余り」は**同じ紙の色**でなければならない
  //   (間に線色が出る = 輪が戻った / 余りが違う = 線色のベタ塗りが戻った)
  // 🔴 #2177 段 1(標準書 §5): 書式バーはアイコンのボタン(ゴースト)── 休んでいるときはボタンの中も紙の色(地は hover で出る)。
  //   ⚠ #1982 ①(#2028)の「文字のボタンは薄い背景を持つ」は字のボタンの規則 ── アイコンだけのボタンには当てない
  //   (`primary-action.smoke` が太字のボタンの休みの地が透明であることを計算値で持つ)
  const paper = at(row.lastRight + 4, row.mid); // 段の余り(= 帯の紙)
  const between = at(row.gapX!, row.mid); // ボタンとボタンの間の隙間
  const inside = at(row.firstLeft + 3, row.mid); // ボタンの中(図案に当たらない左の余白)
  expect(between, `ボタンの間(${between})が紙の色(${paper})と違う ── 区切りの輪 / 線色の透かしが戻っている`).toBe(paper);
  expect(inside, `アイコンのボタンの中(${inside})が紙の色(${paper})と違う ── 休んでいるときに地や輪が出ている`).toBe(paper);
});

/**
 * PNG(8bit / 非インターレース / RGB か RGBA)の 1 画素を読む。
 * ⚠ 依存を足さない(pngjs は無い)── IDAT を inflate して行のフィルタ 5 種を戻すだけ。
 */
function rgbAt(png: Buffer, x: number, y: number): [number, number, number] {
  let off = 8;
  let w = 0;
  let h = 0;
  let bpp = 0;
  const idat: Buffer[] = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error(`読めない PNG(depth ${data[8]} / interlace ${data[12]})`);
      bpp = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (bpp === 0) throw new Error(`読めない PNG(colorType ${data[9]})`);
    } else if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  if (x < 0 || y < 0 || x >= w || y >= h) throw new Error(`画素 (${x},${y}) が画像 ${w}x${h} の外`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let r = 0; r < h; r++) {
    const f = raw[r * (stride + 1)]!;
    const src = r * (stride + 1) + 1;
    const dst = r * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[dst + i - bpp]! : 0;
      const b = r > 0 ? out[dst - stride + i]! : 0;
      const c = r > 0 && i >= bpp ? out[dst - stride + i - bpp]! : 0;
      const v = raw[src + i]!;
      let p: number;
      if (f === 0) p = v;
      else if (f === 1) p = v + a;
      else if (f === 2) p = v + b;
      else if (f === 3) p = v + ((a + b) >> 1);
      else {
        const q = a + b - c;
        const pa = Math.abs(q - a);
        const pb = Math.abs(q - b);
        const pc = Math.abs(q - c);
        p = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[dst + i] = p & 255;
    }
  }
  const o = y * stride + x * bpp;
  return [out[o]!, out[o + 1]!, out[o + 2]!];
}

/**
 * 🔴 **空の PKC に「次の一手」が出て、押すと本当にノートができる**(#722 P2-13)。
 *
 * ## ⚠ ここでしか見られないもの
 *
 * 案内は**本文の面**にも在るが、スマホ用画面では 3 面が重なっていて、
 * ノートを 1 件も持たない user が見ているのは**一覧ページ 1 枚**である
 * (`phonePageOf` は `selectedLid === null` で `'list'`)── つまり
 * 「案内が画面の外に在る」という #722 の実害は、
 * **重ねた面の前後関係が解けるここでしか測れない**。
 *
 * 🔑 押せるかの観測点は `elementFromPoint`(`toBeVisible()` は覆われていても真になる)。
 */
test('🔴 390px の空の PKC で、一覧に「作る」と「取り込む」が出て押せる (#722)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 390, height: 780 });
  await gotoApp(page);
  await dismissAnnounce(page);

  /**
   * ⚠ 空振り防止 ── ノートが 1 件も無い(在ったら「次の一手」は出なくて正しい)。
   * 🔴 **数えるのは表の行だけ**(`tbody` へ絞る)── ファイラの面には
   *   居場所を変える帯やゴミ箱の項目にも `data-pkc-entry` が付くので、
   *   面ごと数えると**ノート 1 件を作った直後に 4 件**と出る(1 稿目で実際に踏んだ。
   *   CLAUDE.md §1「範囲が広すぎて無関係なものに満たされる」)。
   */
  expect(
    await page.locator('[data-pkc-browse-pane="filer"] tbody [data-pkc-entry]').count(),
    '台の前提が崩れている(空の PKC ではない)',
  ).toBe(0);

  const start = page.locator('[data-pkc-field="empty-start"]');
  await expect(start, '空なのに次の一手が出ていない').toBeVisible();
  await expect(start, '口が 2 つ揃っていない').toContainText('取り込む');

  // 🔴 **指に当たる**(重なった別の面に覆われていない)
  const hit = await start.locator('[data-pkc-field="empty-start-create"]').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      own: at === el || el.contains(at),
      cover: at?.closest('[data-pkc-region]')?.getAttribute('data-pkc-region') ?? null,
    };
  });
  expect(hit.w, '「作る」に幅が無い(台の空振り)').toBeGreaterThan(0);
  expect(hit.h, '「作る」に高さが無い(台の空振り)').toBeGreaterThan(0);
  expect(hit.own, `「作る」が覆われている(覆っているのは ${hit.cover ?? '(なし)'})`).toBe(true);

  await clickReal(page, '[data-pkc-field="empty-start-create"]');
  // 🔑 押した結果は**ノートが 1 件できたこと**で見る(器が消えたことではない)
  await expect(
    page.locator('[data-pkc-browse-pane="filer"] tbody [data-pkc-entry]'),
    '押してもノートができない(dead click)',
  ).toHaveCount(1, { timeout: 10_000 });
  // 🔑 できたら「次の一手」は引っ込む(空でなくなったので勧める物が変わる)
  await expect(start, 'ノートができたのに「まだ何もありません」の口が残っている').toHaveCount(0);

  /**
   * 🔴 **「システム」のボタンの列は 390px でも折れない**(#1038 段J-2)。
   * ⚠ 新しくできたノートは**編集中のまま**開く ── `phonePageOf` は編集中を
   *   `open` より先に見るので、`phone-back` を押しても `'note'` から動かない
   *   (先に `commit-edit` で編集を終える必要がある)。編集を終えて初めて
   *   一覧ページへ戻せる(「システム」の押し口はそちらの帯に在る)。
   * ⚠ 新しい起動は足さない ── この test が既に開いている道中で見る
   *   (`scripts/smoke-budget.mjs`)。
   */
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  /**
   * 🔴 **iPhone の縁(セーフエリア)に被らない**(#2136)。縦の iPhone 相当(上 59px・下 34px)を差し込み、
   *   本文ページ → 一覧ページで、帯・本文・最上部のタブ行・最下部の操作列が縁の内側に収まることを見る。
   * ⚠ 先に縁の無いとき(差し込む前)に版面が画面ちょうどであることを見る(対照群)。
   * ⚠ 新しい起動は足さない(この test の道中。`scripts/smoke-budget.mjs`)。
   */
  await expectNoSafeAreaShift(page, '390px 縁なし');
  const IPHONE = { top: 59, right: 0, bottom: 34, left: 0 };
  await setSafeArea(page, IPHONE);
  await expectInsideSafeArea(page, IPHONE, ['phone-bar', 'center'], '390px 本文ページ');
  // 🔴 #2141 上端の固定の不透明な板(iOS 26 以降の PWA の縁のぼかしを止める)── 帯を邪魔しない・メニュー等を隠さない
  await expectTopPlate(page, IPHONE, ['phone-bar'], '390px 本文ページ');
  // 🔑 本文は帯の下から始まる(帯と本文の頭が重ならない)
  const head = await page.evaluate(() => {
    const bar = document.querySelector('[data-pkc-region="phone-bar"]')!.getBoundingClientRect();
    const c = document.querySelector('[data-pkc-region="center"]')!;
    return { barBottom: bar.bottom, bodyTop: c.getBoundingClientRect().top + parseFloat(getComputedStyle(c).paddingTop) };
  });
  expect(head.bodyTop, '本文の頭が帯の下へ潜っている').toBeGreaterThanOrEqual(head.barBottom - 0.5);
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expectInsideSafeArea(page, IPHONE, ['browse-tabs', 'collection-bar', 'sidebar'], '390px 一覧ページ');
  await expectTopPlate(page, IPHONE, ['browse-tabs'], '390px 一覧ページ');

  /**
   * 🔴 **iOS のホーム画面の PWA の縦向きでは、上端のぼかしの帯(縁 + 38px)の外から版面を始める**(#2141)。
   *   実機では OS の縁のぼかしがステータスバーの下からさらに約 38pt 伸び、最上段のタブ行が浸かっていた。
   *   ① 印の無いとき(上 = Safari のタブ)は縁ちょうど(59px)── 逃げ幅は足さない(対照群)
   *   ② `navigator.standalone = true` にして横 → 縦へ回す(向きの change で付け直す道を通す)
   *   ③ 横向きでは逃げ幅を足さない(上の縁は 0)/ 縦へ戻すと タブ行・帯の上端 ≥ 97px、上端の板の高さ = 97px、はみ出し 0
   * ⚠ 新しい起動は足さない(この test の道中。`scripts/smoke-budget.mjs`)。
   */
  const IOS_PWA = { ...IPHONE, top: IPHONE.top + 38 };
  const topPad = () => page.evaluate(() => document.documentElement.hasAttribute('data-pkc-ios-pwa-top-pad'));
  expect(await topPad(), 'Safari のタブ(印なし)で逃げ幅の印が付いた').toBe(false);
  const tabsTop0 = await page.evaluate(() => document.querySelector('[data-pkc-region="browse-tabs"]')!.getBoundingClientRect().top);
  expect(tabsTop0, '印なしでタブ行が縁(59px)より下へずれた').toBeLessThan(IOS_PWA.top - 0.5);
  await page.evaluate(() => Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }));
  const vp = page.viewportSize()!;
  await page.setViewportSize({ width: 844, height: 390 });
  await setSafeArea(page, { top: 0, right: 59, bottom: 21, left: 59 });
  await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-pkc-ios-standalone'))).toBe(true);
  expect(await topPad(), '横向きの iOS の PWA で逃げ幅の印が付いた').toBe(false);
  await expectTopPlate(page, { top: 0, right: 59, bottom: 21, left: 59 }, [], '844×390 iOS の PWA');
  await page.setViewportSize(vp);
  await setSafeArea(page, IPHONE);
  await expect.poll(topPad, '縦向きの iOS の PWA で逃げ幅の印が付かない').toBe(true);
  await setSafeArea(page, IPHONE); // 2 コマ待つ(印が付いた後の組み直し)
  await expectInsideSafeArea(page, IOS_PWA, ['browse-tabs', 'collection-bar', 'sidebar'], '390px iOS の PWA 一覧ページ');
  await expectTopPlate(page, IOS_PWA, ['browse-tabs'], '390px iOS の PWA 一覧ページ');
  const tabsTop1 = await page.evaluate(() => document.querySelector('[data-pkc-region="browse-tabs"]')!.getBoundingClientRect().top);
  expect(tabsTop1 - tabsTop0, 'タブ行が逃げ幅(38px)ちょうど下がっていない').toBeCloseTo(38, 0);
  // 本文ページの帯も逃げ幅の外から始まる
  await clickReal(page, '[data-pkc-browse-pane="filer"] tbody [data-pkc-entry]');
  await expect(page.locator('[data-pkc-region="phone-bar"]')).toBeVisible();
  await expectInsideSafeArea(page, IOS_PWA, ['phone-bar', 'center'], '390px iOS の PWA 本文ページ');
  await expectTopPlate(page, IOS_PWA, ['phone-bar'], '390px iOS の PWA 本文ページ');
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await page.evaluate(() => {
    delete (navigator as { standalone?: boolean }).standalone;
  });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.setViewportSize(vp);
  await expect.poll(topPad, 'iOS の PWA でなくなっても印が残った').toBe(false);
  await setSafeArea(page, null);

  await expectSettingsChoiceRowsDoNotWrap(page, 390);
  await clickReal(page, '[data-pkc-action="close-pane"]'); // 一覧へ戻す(次の assert のため)

  expect(errors, `console/pageerror: ${errors.join(' | ')}`).toEqual([]);
});

/**
 * 🔴 **指で触る端末に「升は押すと打てます」が出る**(#750 I2、2026-09-08)。
 *
 * ⚠ 直す前の合図は `app.css` の **`:hover` 1 つだけ**だった ── 指で触る端末に
 *   hover は無いので、スマホでは**押せることを知らせる物が画面に何も無かった**。
 * 🔑 ここでしか確かめられない ── 出す / 出さないの最後の 1 段は
 *   `@media (hover: none) and (pointer: coarse)` で、**端末の性質**は unit に無い。
 * ⚠ **対照群を同じ spec に置かない** ── マウスの端末で出ないことは
 *   `layout.smoke.spec.ts` の側(`test.use` が違う)で見る。ここは
 *   「触る端末では出る」だけを主張する。
 */
test('🔴 スマホでは、表の升が押せることが字で出る (#750 I2)', async ({ page }) => {
  const errors = collectPageErrors(page);
  // ⚠ 全文の textarea を入力の道具に使うので、既定(live)ではなく split を明示する
  await useSplitEditor(page);
  await gotoApp(page);
  // ⚠ **お知らせは先に畳む** ── 畳まないと、カードの見出しが「作る」を覆って
  //    `createEntry` が届かない(この spec の他の test と同じ作法)
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('表');
  await page
    .locator('[data-pkc-field="editor-body"]')
    // ⚠ 見出しは目次の押しを出すため(下の #1966 3-4 の検査)
    .fill('# 見出し\n\n| 品 | 数 |\n|---|---|\n| りんご | 3 |\n');
  await clickReal(page, '[data-pkc-region="phone-bar"] [data-pkc-action="commit-edit"]');

  const table = page.locator('[data-pkc-field="detail-body"] table').first();
  await expect(table, '読む面に表が出ていない').toBeVisible({ timeout: 15_000 });
  // 🔑 空振り防止 ── 押せる升が本当に焼かれている面である
  await expect(
    page.locator('[data-pkc-field="detail-body"] [data-pkc-action="edit-cell"]').first(),
    '押せる升が 1 つも無い(この検査は空振り)',
  ).toBeAttached();

  const hint = page.locator('[data-pkc-field="cell-tap-hint"]').first();
  await expect(hint, '触る端末なのに合図が出ていない').toBeVisible();
  await expect(hint).toHaveText('押すと打てます');
  /**
   * 🔴 **画面の中に収まっていて、升に重なっていない**。
   *
   * ⚠ `toBeVisible()` は**画面の外に出た合図を通す**(大きさは在るので)──
   *   1 稿目は `position: absolute; right: 44px` で浮かせており、**表の器が
   *   `width: fit-content`** なので細い表では **x = −26px**(画面外)に出ていた。
   *   実測して初めて分かった(検査が主張を守っていなかった)。
   * 🔑 だから見るのは 2 つ:①**器の中に収まっている** ②**升に重なっていない**。
   */
  const box = await hint.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cell = el.closest('.pkc-md-block')?.querySelector('[data-pkc-action="edit-cell"]');
    const c = cell?.getBoundingClientRect();
    return {
      x: Math.round(r.x),
      right: Math.round(r.right),
      w: Math.round(r.width),
      vw: document.documentElement.clientWidth,
      // 縦に重なっていなければ、升の押し所は 1px も削られない
      overlaps: c === undefined ? null : r.bottom > c.top && r.top < c.bottom,
    };
  });
  expect(box.w, '合図に幅が無い(台の空振り)').toBeGreaterThan(0);
  expect(box.x, `合図が画面の左へはみ出している(x=${box.x})`).toBeGreaterThanOrEqual(0);
  expect(
    box.right,
    `合図が画面の右へはみ出している(right=${box.right} / 窓 ${box.vw})`,
  ).toBeLessThanOrEqual(box.vw);
  expect(box.overlaps, '升と縦に重なっている(押し所を削る)').toBe(false);

  /**
   * 🔴 **目次のボタンが、上部のバーのほかのボタンに被さらない**(#1966 3-4 → #2177 段 0。起動は増やさない)。
   * ⚠ 直す前(#1966)は目次のボタンが決め打ちの位置に浮いていて「書式付きでコピー」に被さり、#2177 段 0 の途中では
   *   上部のバーの中で「情報」に 5px 被さった(題名と操作のバーが同じ割合で縮んでいた)。
   * 🔑 観測点は**矩形の重なり**(上部のバーの全ボタンの総当たり ── `expectReadChrome`)。⚠ `elementFromPoint` で中心だけを見ると、
   *   端が数 px 被さる形を通してしまう ── 端を押した指は隣のボタンに取られる。
   */
  const tocBtn = page.locator('[data-pkc-region="phone-bar"] .pkc-quick-toc-btn');
  await expect(tocBtn, '目次のボタンが上部のバーに出ていない(検査の空振り)').toBeVisible();
  await expectReadChrome(page, page.viewportSize()!.width, 'note');

  expect(errors, `console/pageerror: ${errors.join(' | ')}`).toEqual([]);
});

/**
 * 🔴 **日付のノートで目次を開いても、目次の頭(「目次」と「閉じる」)が 2 段目のバーに隠れない**(2026-12-29 の改善ループ)。
 *
 * ⚠ 直す前は、上部のバーから下へ開く目次の吹き出しの頭が、日付ノートの 2 段目のバー(「前の日 / 次の日」)の下に潜っていた
 *   ── 「閉じる」が押せず、「目次」の字も読めない(開発版を幅 500px で触って見つけた)。
 * 🔑 観測点は `elementFromPoint` ── `toBeVisible()` は覆われていても通る。⚠ 2 段目のバーが出ていることを先に見る
 *   (日付のノートでなければ 2 段目は無く、直す前でも緑になる)。
 */
test('🔴 日付のノートで目次を開いても、「閉じる」が 2 段目のバーに隠れない', async ({ page }) => {
  const errors = collectPageErrors(page);
  // ⚠ 全文の textarea を入力の道具に使うので、既定(live)ではなく split を明示する
  await useSplitEditor(page);
  await gotoApp(page);
  await dismissAnnounce(page);
  await clickReal(page, page.locator(`${REGION('sidebar')} [data-pkc-action="open-today"]`).first());
  await page.locator('[data-pkc-field="editor-body"]').fill('## やること\n- [ ] 一つ目\n## メモ\n試しの段落\n');
  await clickReal(page, `${REGION('phone-bar')} [data-pkc-action="commit-edit"]`);
  await expect(
    page.locator('[data-pkc-field="detail-day-nav"]').first(),
    '日付ノートの 2 段目のバーが出ていない(台の前提が崩れた ── 直す前でも緑になる)',
  ).toBeVisible();

  await clickReal(page, `${REGION('phone-bar')} .pkc-quick-toc-btn`);
  const close = page.locator(`${REGION('phone-bar')} .pkc-quick-toc-close`);
  await expect(close, '目次が開かない').toBeVisible();
  const hit = await close.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return at !== null && (at === el || el.contains(at))
      ? 'close'
      : (at?.closest('[data-pkc-field]')?.getAttribute('data-pkc-field') ?? String(at?.tagName));
  });
  expect(hit, '目次の「閉じる」が 2 段目のバーの下に隠れている').toBe('close');
  await clickReal(page, close);
  await expect(page.locator(`${REGION('phone-bar')} .pkc-quick-toc-popover`), '「閉じる」で閉じない').toBeHidden();

  expect(errors, `console/pageerror: ${errors.join(' | ')}`).toEqual([]);
});
