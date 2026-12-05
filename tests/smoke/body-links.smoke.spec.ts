import { test, expect } from '@playwright/test';
import { clickInspectorMoreItem, gotoApp, clickReal, createEntry, collectPageErrors, dismissAnnounce, expectReachable, useSplitEditor, openBrowse, pressCreateTool } from './helpers';
import { peek, withStateOnFail } from './state-dump';

// 2026-08-14(#104 第 2 弾): 既定は live ── この file は全文 textarea
// (editor-body)を入力の道具に使うので、設定で split を明示する。
// 既定(live)の顔は live-editor.smoke.spec.ts が守る。
test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

/**
 * 🔴 **本文のリンクが実機で押せる**(2026-08-08)。
 *
 * ## なぜ実ブラウザで見るのか
 *
 * unit(happy-dom)は生成の正しさしか示さない。ここで見るのは unit では
 * 観測できないことだけ:
 *
 * - 🔴 **未知スキームへ遷移しない** ── `<a href="entry:…">` の既定動作は
 *   実ブラウザにしか無い。`preventDefault` を忘れると **URL が変わる /
 *   ページが飛ぶ**。happy-dom は `entry:` のナビゲーションを再現しない
 * - 🔴 **キーボードで押せる** ── Tab でフォーカスが乗るか(`tabindex` が
 *   実際に効いているか)は実ブラウザの話
 * - **本当に markdown が焼いているか** ── unit は手で属性を置いているので、
 *   焼く側が変わっても気づかない
 */
test('🔴 本文の entry: リンクを押すと、そのノートが開く(遷移しない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  // ① リンク先のノートを作る(lid は一覧の行から採る ── 手で作らない)
  await createEntry(page, 'text');
  // 🔑 題名は日付にする ── 下の #1169 で、本文の `@2026-10-15` が**この既存のノート**を開くかを見る
  await page.locator('[data-pkc-field="editor-title"]').fill('2026-10-15');
  await page.locator('[data-pkc-field="editor-body"]').fill('着いた先の本文。\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const targetLid = await page
    .locator('[data-pkc-region="filer-table"] [data-pkc-entry]')
    .first()
    .getAttribute('data-pkc-entry');
  expect(targetLid, 'リンク先の lid を採れていない(fixture の空振り)').toBeTruthy();

  // ② そこへリンクするノートを作る
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('リンク元');
  await page
    .locator('[data-pkc-field="editor-body"]')
    // 🔴 3 行目は色コード(#1224)── 起動を増やさず、同じ「リンク元」で見本を見る
    .fill(
      `[あちらへ](entry:${targetLid ?? ''})\n\n@2026-10-15 と @2026-10-16 の件\n\n色は \`#3b82f6\` と \`#FFF\` と \`#3b82f6\` です\n\n題名で指す [[未作成の題名]] です\n`,
    );
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  // 🔴 焼く側が本当に action を付けている(unit の手組みが嘘でないこと)
  const link = page.locator('[data-pkc-field="detail-body"] [data-pkc-action="navigate-entry-ref"]');
  await expect(link, '本文にアプリ内リンクが出ていない').toHaveCount(1);

  const urlBefore = page.url();
  await clickReal(page, '[data-pkc-field="detail-body"] [data-pkc-action="navigate-entry-ref"]');

  // 🔴 **開く**
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('着いた先の本文');
  // 🔴 **遷移していない**(`entry:` へ飛ぼうとしていない)
  expect(page.url(), 'ブラウザが未知スキームへ遷移した').toBe(urlBefore);

  /**
   * 🔴 **本文の `@2026-10-15` を押すと、その日(題名が日付)のノートが開く**(#1169)。
   *
   * 起動を増やさない ── 上のノート 2 つ(題名 `2026-10-15` のノートと、本文に日付を 2 つ
   * 書いたノート)をそのまま使う。unit(happy-dom)では届かない 3 つを見る:
   *   ① **見た目** ── 点線の下線がつき、**字の色は本文のまま**(`getComputedStyle`。
   *      属性の有無だけでは「押せる字に見えるか」は言えない)
   *   ② 実ブラウザのクリックで開く。無い日は**作らずに聞き**、押したときだけ作る
   *   ③ 描いた字が `@2026-10-15` のまま(勝手に書き換えていない)
   */
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  const backToSource = async (): Promise<void> => {
    await rows.filter({ hasText: 'リンク元' }).first().click();
    await expect(
      page.locator('[data-pkc-field="detail-body"] [data-pkc-action="open-date-note"]'),
      '本文の @日付が押せる字になっていない(前提が崩れた)',
    ).toHaveCount(2);
  };
  await backToSource();
  const day15 = page.locator('[data-pkc-action="open-date-note"][data-pkc-date="2026-10-15"]');
  const look = await day15.evaluate((el) => {
    const cs = getComputedStyle(el);
    const parent = getComputedStyle(el.parentElement!);
    return {
      line: cs.textDecorationLine,
      style: cs.textDecorationStyle,
      color: cs.color,
      parentColor: parent.color,
      cursor: cs.cursor,
      text: el.textContent,
    };
  });
  expect(look.text, '字が書き換わっている').toBe('@2026-10-15');
  expect(look.line, '下線が無い(押せる字に見えない)').toContain('underline');
  expect(look.style, '点線でない').toBe('dotted');
  expect(look.color, '字の色が本文と違う(色で割らない決め)').toBe(look.parentColor);
  expect(look.cursor, 'ポインタが変わらない').toBe('pointer');

  /**
   * 🔴 **日付の右の「あと3日」「5日前」**(#1225)。起動を増やさず、同じ日付の字で見る。
   * 属性の有無だけでは「画面に薄く出ているか」は言えない ── 計算後の `::after` で見る:
   *   ① 字が出ている(`content` に日数)。**期待は page の今日から別に数える**(実装と同じ式にしない)
   *   ② 色は本文の字より薄い(`--muted`)・`inline-block`(日付の点線の下線が添え字まで伸びない。
   *      ⚠ 装飾は子へ伝わるので `text-decoration` の計算値は `none` のままで、**伸びたかは
   *      値からは読めない** ── 伸びない作り(`inline-block`)のほうを見る)
   *   ③ 本文の字(`textContent`)には入らない = 選んでもコピーしても入らない
   */
  const rel = await day15.evaluate((el) => {
    const after = getComputedStyle(el, '::after');
    const d = new Date();
    const diff = Math.round(
      (Date.UTC(2026, 9, 15) - Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000,
    );
    return {
      attr: el.getAttribute('data-pkc-rel'),
      content: after.content,
      color: after.color,
      parentColor: getComputedStyle(el).color,
      display: after.display,
      text: el.textContent,
      expected:
        diff === 0 ? '今日' : diff === 1 ? '明日' : diff > 1 ? `あと${diff}日` : `${-diff}日前`,
    };
  });
  expect(rel.attr, '日付の右に日数が添わっていない').toBe(rel.expected);
  expect(rel.content, '画面に字が出ていない(::after の受け皿が無い)').toContain(rel.expected);
  expect(rel.color, '添え字が本文の字と同じ濃さ(薄くない)').not.toBe(rel.parentColor);
  expect(rel.display, '添え字が inline-block でない(日付の点線の下線が添え字へ伸びる)').toBe('inline-block');
  expect(rel.text, '添え字が本文の字に入っている(選ぶと・コピーすると入る)').toBe('@2026-10-15');

  /**
   * 🔴 **色コードの左の見本**(#1224)。属性の有無だけでは「画面に色が出ているか」は言えない ──
   * 計算後の見た目で見る:
   *   ① 3 つ出ている(`#3b82f6` / `#FFF` / `#3b82f6`)。色は **page の `<code>` の字から**採る
   *      (期待を実装の式と同じにしない)
   *   ② 塗りは字の指定の色(`#3b82f6` = rgb(59, 130, 246)、`#FFF` = rgb(255, 255, 255))で、
   *      文字の高さに合わせた四角(幅 ≒ 高さ ≒ 0.9em)・`inline-block`
   *   ③ **字を持たない**(段落の `textContent` は見本を足す前と同じ ── 選んでもコピーしても入らない)
   */
  const swatchLook = await page.evaluate(() => {
    const p = [...document.querySelectorAll('[data-pkc-field="detail-body"] p')].find((x) =>
      (x.textContent ?? '').startsWith('色は'),
    );
    if (!p) return null;
    const sws = [...p.querySelectorAll<HTMLElement>('[data-pkc-color-swatch]')];
    return {
      text: p.textContent,
      codes: [...p.querySelectorAll('code')].map((c) => c.textContent),
      sws: sws.map((e) => {
        const cs = getComputedStyle(e);
        return {
          bg: cs.backgroundColor,
          w: parseFloat(cs.width),
          h: parseFloat(cs.height),
          fs: parseFloat(getComputedStyle(e.parentElement!).fontSize),
          display: cs.display,
          own: e.textContent,
          next: e.nextElementSibling?.tagName ?? '',
        };
      }),
    };
  });
  expect(swatchLook, '色コードの段落が出ていない(fixture の空振り)').not.toBeNull();
  expect(swatchLook!.codes, '<code> の字が想定と違う').toEqual(['#3b82f6', '#FFF', '#3b82f6']);
  expect(swatchLook!.text, '見本が段落の字に入っている').toBe('色は #3b82f6 と #FFF と #3b82f6 です');
  expect(swatchLook!.sws.map((e) => e.bg)).toEqual([
    'rgb(59, 130, 246)',
    'rgb(255, 255, 255)',
    'rgb(59, 130, 246)',
  ]);
  for (const e of swatchLook!.sws) {
    expect(e.display, '見本が inline-block でない').toBe('inline-block');
    expect(Math.abs(e.w - e.fs * 0.9), '幅が 0.9em でない').toBeLessThan(1);
    expect(Math.abs(e.h - e.fs * 0.9), '高さが 0.9em でない').toBeLessThan(1);
    expect(e.own, '見本が字を持っている').toBe('');
    expect(e.next, '見本の右がコードでない(左に置けていない)').toBe('CODE');
  }

  /**
   * 🔴 **見本を押して色を選び直すと、本文のその 1 つのコードだけが変わる**(#1224 段②)。
   *
   * ⚠ 選ぶ窓(`<input type="color">`)は headless では**開いて選ぶ操作ができない**ので、押して出来た
   *   窓の入力へ `input` → `change` を**合成して撃つ**(本物の窓を閉じたときと同じ 2 つの出来事)。
   *   見ているのは「押す → 窓が出る → `change` 1 回 → 本文が書き換わり、見本が新しい色で描き直される」の配線。
   *   ① 押せない綴り(`#FFF`)は押しても窓が出ない ② 3 つ目(同じ `#3b82f6` の 2 つ目)を押すと、
   *   **3 つ目だけ**が変わる(1 つ目はそのまま)③ `input` だけでは書かない(色を探す間は何も変わらない)
   */
  const codesOf = (): Promise<string[]> =>
    page.evaluate(() => {
      const p = [...document.querySelectorAll('[data-pkc-field="detail-body"] p')].find((x) =>
        (x.textContent ?? '').startsWith('色は'),
      );
      return [...(p?.querySelectorAll('code') ?? [])].map((c) => c.textContent ?? '');
    });
  const swatchAt = (i: number) =>
    page.locator('[data-pkc-field="detail-body"] [data-pkc-color-swatch]').nth(i);
  await expect(swatchAt(1), '押せない綴りが button になっている').not.toHaveAttribute('role', 'button');
  await clickReal(page, swatchAt(1));
  await expect(page.locator('input[data-pkc-field="color-pick"]'), '押せない綴りで窓が開いた').toHaveCount(0);
  await clickReal(page, swatchAt(2));
  await expect(page.locator('input[data-pkc-field="color-pick"]'), '押しても色を選ぶ窓が出ない').toHaveCount(1);
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('input[data-pkc-field="color-pick"]')!;
    input.value = '#aa0000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // ③ `input` だけでは書かない
  expect(await codesOf(), '色を探している最中(input)に書いている').toEqual(['#3b82f6', '#FFF', '#3b82f6']);
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('input[data-pkc-field="color-pick"]')!;
    input.value = '#10b981';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // ② 3 つ目だけが変わり、見本も新しい色で描き直される
  await expect
    .poll(codesOf, { message: '押した見本のコードが書き換わらない' })
    .toEqual(['#3b82f6', '#FFF', '#10b981']);
  await expect(swatchAt(2)).toHaveCSS('background-color', 'rgb(16, 185, 129)');
  await expect(swatchAt(0), '押していない 1 つ目まで変わった').toHaveCSS('background-color', 'rgb(59, 130, 246)');
  await expect(page.locator('input[data-pkc-field="color-pick"]'), '使い終わった窓が残っている').toHaveCount(0);

  // ① 在る日 ── そのノートが開く(押した日付の「ノートを開く」に見える)
  await clickReal(page, day15);
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('着いた先の本文');
  expect(page.url(), '日付を押してブラウザが遷移した').toBe(urlBefore);

  // ② 無い日 ── 押しただけでは作らず、画面の下で聞く
  await backToSource();
  const before = await rows.count();
  await clickReal(page, '[data-pkc-action="open-date-note"][data-pkc-date="2026-10-16"]');
  const status = page.locator('[data-pkc-region="status"]');
  await expect(status, 'ノートが無いのに何も言わない(無言の dead click)').toContainText(
    '2026-10-16 のノートはまだありません',
  );
  const create = page.locator('[data-pkc-field="status-create-date"]');
  await expect(create, '「作る」が出ていない').toBeVisible();
  await expect(create).toHaveText('2026-10-16 のノートを作る');
  expect(await rows.count(), '押しただけでノートが増えた').toBe(before);

  // ③ 「作る」を押したときだけ作り、開く(編集には入らない)
  await clickReal(page, create);
  await expect(rows.filter({ hasText: '2026-10-16' }), '作っていない').toHaveCount(1);
  await expect(status).toContainText('2026-10-16 のノートを作りました');
  await expect(create, '作った後も「作る」が残っている').toBeHidden();
  await expect(
    page.locator('[data-pkc-field="editor-body"]'),
    '作ったら編集に入ってしまった(読んでいた物の続きで開くだけのはず)',
  ).toBeHidden();

  /**
   * 🔴 **本文の `[[題名]]`**(#1174 段②)── 起動を増やさず、同じ「リンク元」で見る。
   *   ① まだ無い題名は点線 + 薄い字(計算後の見た目。受け皿の CSS は unit に無い)
   *   ② 押しただけでは作らず画面の下で聞く / 「作る」を押したときだけ作る
   *   ③ 作った後、開き直さなくても点線が消えて実線(リンクの色)になる
   */
  await backToSource();
  const titleLink = page.locator('[data-pkc-field="detail-body"] .pkc-title-link');
  await expect(titleLink, '[[題名]] が押せる字になっていない').toHaveCount(1);
  await expect(titleLink).toHaveText('未作成の題名');
  const lookTitle = async (): Promise<{ style: string; line: string; color: string; muted: string; cursor: string }> =>
    titleLink.evaluate((el) => {
      const cs = getComputedStyle(el);
      const probe = document.createElement('span');
      probe.style.color = 'var(--muted)';
      el.after(probe);
      const muted = getComputedStyle(probe).color;
      probe.remove();
      return { style: cs.textDecorationStyle, line: cs.textDecorationLine, color: cs.color, muted, cursor: cs.cursor };
    });
  const lookNone = await lookTitle();
  expect(lookNone.style, '無い題名が点線でない').toBe('dotted');
  expect(lookNone.color, '無い題名が薄い字でない').toBe(lookNone.muted);
  expect(lookNone.cursor).toBe('pointer');
  const beforeTitle = await rows.count();
  await clickReal(page, titleLink);
  await expect(status, '無い題名を押したのに何も言わない(無言の dead click)').toContainText(
    '未作成の題名 のノートはまだありません',
  );
  await expect(create).toHaveText('未作成の題名 のノートを作る');
  expect(await rows.count(), '押しただけでノートが増えた').toBe(beforeTitle);
  await clickReal(page, create);
  await expect(rows.filter({ hasText: '未作成の題名' }), '作っていない').toHaveCount(1);
  await backToSource();
  await expect(titleLink).not.toHaveAttribute('data-pkc-link-missing', /.*/);
  const lookHave = await lookTitle();
  expect(lookHave.style, '作ったのに点線のまま').toBe('solid');
  expect(lookHave.color, '在る題名がリンクの色でない(薄いまま)').not.toBe(lookHave.muted);

  /**
   * 🔴 **日付の右クリック →「予定でこの日を見る」**(#1169 段②)── 左のペインが予定のタブに替わり、その日が出る。
   *   中央の本文(リンク元)は動かない。見終わったらフォルダのタブへ戻して続ける。
   */
  await day15.click({ button: 'right' });
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="show-schedule-day"]');
  await expect(page.locator('[data-pkc-browse-pane="schedule"]'), '予定のタブにならない').toBeVisible();
  await expect(page.locator('[data-pkc-field="schedule-day-label"]'), '見ている日が 10/15 でない').toContainText(
    /10月15日/,
  );
  await expect(page.locator('[data-pkc-field="detail-title"]'), '本文が動いた').toContainText('リンク元');
  await openBrowse(page, 'filer');
  await expect(page.locator('[data-pkc-browse-pane="filer"]')).toBeVisible();

  // 🔑 橋 ── 下の #1174 は「リンク先(題名 2026-10-15)のノートが開いている」所から始まる。
  //   上の #1169 ③ で作った 2026-10-16 のノートが開いているので、リンク先を開き直す。
  await rows.filter({ hasText: '2026-10-15' }).first().click();
  await expect(page.locator('[data-pkc-field="detail-title"]')).toContainText('2026-10-15');
  // 🔴 #1640 項 2: 日付のノートの本文の上に「前の日 / 次の日」。前は無いので薄く、次(2026-10-16)は押せる
  const dayPrev = page.locator('[data-pkc-field="detail-day-nav"] [data-pkc-action="open-adjacent-day"][data-pkc-dir="prev"]');
  const dayNext = page.locator('[data-pkc-field="detail-day-nav"] [data-pkc-action="open-adjacent-day"][data-pkc-dir="next"]');
  await expect(dayNext, '次の日のボタンが無い').toBeVisible();
  await expect(dayPrev, '前の日が無いのに押せる').toBeDisabled();
  await expect(dayNext, '次の日があるのに押せない').toBeEnabled();
  // 🔴 #1966 4-4: 「前の日の未完了を引き継ぐ」── 前の日付のノートが無い日は押せない
  const carry = page.locator('[data-pkc-field="detail-day-nav"] [data-pkc-action="carry-over-tasks"]');
  await expect(carry, '前の日が無いのに引き継ぐボタンが押せる').toBeDisabled();
  await clickReal(page, '[data-pkc-field="detail-day-nav"] [data-pkc-action="open-adjacent-day"][data-pkc-dir="next"]');
  await expect(page.locator('[data-pkc-field="detail-title"]'), '次の日へ移らない').toContainText('2026-10-16');
  // 前の日(2026-10-15)に未完了は無い ── 押すと worker を通って「ありません」と言う(黙らない。本文は変えない)
  await expect(carry, '前の日があるのに引き継ぐボタンが押せない').toBeEnabled();
  await clickReal(page, '[data-pkc-field="detail-day-nav"] [data-pkc-action="carry-over-tasks"]');
  await expect(page.locator('[data-pkc-region="status"]'), '未完了が無いのに何も言わない').toContainText(
    '2026-10-15 に引き継ぐ未完了はありません',
  );
  await clickReal(page, '[data-pkc-field="detail-day-nav"] [data-pkc-action="open-adjacent-day"][data-pkc-dir="prev"]');
  await expect(page.locator('[data-pkc-field="detail-title"]'), '前の日へ戻れない').toContainText('2026-10-15');
  // ⚠ 右の列は開いた直後に「参照元」(worker から届く)で後から伸びる ── 実測で
  //   「ゴミ箱へ移す」が y=582 → 653 → 815 と動き、途中の瞬間に押すとお知らせのカードに
  //   覆われて落ちた(9 回中 3 回)。伸びる元が届くのを待ってから押す(実時間では待たない)。
  await expect(
    page.locator('[data-pkc-field="inspector-backlinks"] [data-pkc-field="inspector-backlink"]'),
    '参照元(リンク元)が右の列に届いていない',
  ).toHaveCount(1);

  /**
   * 🔴 **無いノートへのリンクは点線になり、ゴミ箱から戻すと開き直さずに消える**(#1174 段①)。
   *
   * ⚠ 上の道中の続きに載せる(新しく起動しない)── 開いているのはリンク先のノートなので、
   *   それをゴミ箱へ入れ、リンク元を選び直すと「先が無いリンク」が描かれる。
   * 🔑 見るのは**実ブラウザの計算後の見た目**(属性ではなく下線の種類と色。unit は
   *   CSS を持たないので、受け皿の規則が在るかは実ブラウザでしか見えない)。
   */
  await clickInspectorMoreItem(page, 'delete-entry');
  await clickReal(page, '[data-pkc-region="filer-table"] [data-pkc-entry]:has-text("リンク元")');
  const missing = page.locator('[data-pkc-field="detail-body"] a[data-pkc-link-missing]');
  await expect(missing, '先のノートを捨てたのに、リンクに印が付いていない').toHaveCount(1);
  await expect(missing).toHaveAttribute('title', /このノートは見つかりません/);
  const lookMissing = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-pkc-field="detail-body"] a[data-pkc-link-missing]',
    )!;
    // 対照群: 先が在る普通のリンクと**字の色が同じ**(色は変えず、下線の種類だけ変える)
    const plain = document.createElement('a');
    plain.setAttribute('href', 'https://example.invalid/');
    el.after(plain);
    const cs = getComputedStyle(el);
    const ps = getComputedStyle(plain);
    // 🔴 薄い字(`--muted`)の実際の色 ── 変数を解く対照物を 1 つ置いて読む(属性・変数名では見ない)
    const muteProbe = document.createElement('span');
    muteProbe.style.color = 'var(--muted)';
    el.after(muteProbe);
    const mutedColor = getComputedStyle(muteProbe).color;
    muteProbe.remove();
    const out = {
      muted: mutedColor,
      style: cs.textDecorationStyle,
      line: cs.textDecorationLine,
      color: cs.color,
      plainColor: ps.color,
      plainStyle: ps.textDecorationStyle,
    };
    plain.remove();
    return out;
  });
  expect(lookMissing.style, '点線になっていない(CSS の受け皿が無い)').toBe('dotted');
  expect(lookMissing.line).toContain('underline');
  expect(lookMissing.plainStyle, '対照群が最初から点線(比べる意味が無い)').not.toBe('dotted');
  /**
   * 🔴 **消えたリンクは薄い字**(#1207 I2)。押せる @日付(上。字の色は本文のまま + 点線)と
   *   同じ点線なので、**押しても見つからない側だけ**を薄くして意味を分ける。
   *   計算後の色で見る(属性や CSS の字面では「薄く見える」は言えない)。
   */
  expect(lookMissing.color, '消えたリンクが薄い字(--muted)でない').toBe(lookMissing.muted);
  expect(lookMissing.color, '消えたリンクが普通のリンクと同じ色(押せない印にならない)').not.toBe(
    lookMissing.plainColor,
  );

  /**
   * 🔴 **戻すと、リンク元を開き直さなくても点線が消える**(再描画なしの当て直し)。
   *
   * ⚠ 主の枠では確かめられない ── ゴミ箱から戻すと**戻したノートが主の枠に開く**ので、
   *   リンク元はどのみち開き直される。だから**リンク元を横に留めた枠**に置いて、
   *   主の枠で出し入れする(留めた枠は選択に追随しない = 本文は描き直されない)。
   * ⚠ 留めた枠の本文は `split-body`(主の `detail-body` とは別の欄)。
   */
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.locator('[data-pkc-field="detail-body"] p').first().click({ button: 'right' });
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '本文で右クリックしてもメニューが出ない').toBeVisible();
  await menu.locator('button[data-pkc-action="pin-split"]').click();
  const pinned = page.locator('[data-pkc-field="split-body"]');
  await expect(
    pinned.locator('a[data-pkc-link-missing]'),
    '留めた枠でも、先の無いリンクに点線が付いている',
  ).toHaveCount(1);

  await openBrowse(page, 'filer');
  await clickReal(page, '[data-pkc-region="rail"] [data-pkc-action="show-trash"]');
  await clickReal(page, '[data-pkc-action="restore-trash"]');
  // 前提: 戻したノートが主の枠に開いた(= 留めた枠の本文は選択の変化で描き直されていない)
  await expect(page.locator('[data-pkc-split-main] [data-pkc-field="detail-title"]')).toContainText(
    '2026-10-15',
  );
  await expect(
    pinned.locator('a[data-pkc-action="navigate-entry-ref"]'),
    '前提: 留めた枠のリンクが見えていない',
  ).toHaveCount(1);
  await expect(
    pinned.locator('a[data-pkc-link-missing]'),
    '戻したのに、留めた枠の点線が残っている',
  ).toHaveCount(0);

  // 対照群 ── また捨てれば付く(「一度外れたら二度と付かない」ではない)
  await clickInspectorMoreItem(page, 'delete-entry');
  await expect(
    pinned.locator('a[data-pkc-link-missing]'),
    '捨て直したのに、留めた枠の点線が付かない',
  ).toHaveCount(1);

  /**
   * 🔴 **「戻す」を押した直後(結果が着く前)に別のノートを選ぶと、着いた後もその選択のまま**(#1087)。
   *
   * ⚠ 既存の道中の続きに載せる(新しく起動しない)。窓は 1 回の同期処理の中で「戻す」→「別のノートの行」を
   *   続けて押して作る(結果は保存の worker から非同期に着くので、その前に選択が動く)。
   * 🔑 直す前は、着いた時点で戻したノートへ選択が引き戻された(押したノートが開かない)。
   */
  await openBrowse(page, 'filer');
  await clickReal(page, '[data-pkc-region="rail"] [data-pkc-action="show-trash"]');
  await expect(page.locator('[data-pkc-region="filer-trash"] li'), '前提: ゴミ箱に 1 件').toHaveCount(1);
  /**
   * ⚠ 押す相手は「いま開いているノート**以外**」にする(台帳 #1852 G2 / 依頼 106 A)。戻したノートが元の並びに戻るようになり、
   *   捨てた直後に開くノートが変わった ── 直す前は 2026-10-16、いまは「リンク元」。開いているノートを押しても選択は
   *   動かないので、競合の窓にならない。観測は「押したノートの題名のまま」。
   */
  const openedNow = (await page.locator('[data-pkc-split-main] [data-pkc-field="detail-title"]').textContent()) ?? '';
  const raceTitle = openedNow.includes('リンク元') ? '2026-10-16' : 'リンク元';
  const raced = await page.evaluate((want) => {
    const restore = document.querySelector<HTMLElement>('[data-pkc-action="restore-trash"]');
    const row =
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-pkc-region="filer-table"] [data-pkc-entry]'),
      ).find((r) => (r.textContent ?? '').includes(want)) ?? null;
    if (restore === null || row === null) return null;
    restore.click();
    row.click();
    return row.textContent;
  }, raceTitle);
  expect(raced, '前提: 戻すボタンか別のノートの行が見つからない').not.toBeNull();
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '戻した知らせが出ない(結果が着いていない)',
  ).toContainText('戻しました');
  await expect(
    page.locator('[data-pkc-split-main] [data-pkc-field="detail-title"]'),
    '戻し終わった後、押す前に選び直したノートの選択が戻したノートに奪われた',
  ).toContainText(raceTitle);

  /**
   * 🔴 **2 日続けて引き継ぐと、起点は最初の日のまま・回数だけ増え、滞留バッジと関連するタスクが出る**(#2153 段 1)。
   * ⚠ 既存の道中の続きに載せる(新しく起動しない)。日付は上の 2026-10-* より後・今日より前の 11 月に置く
   *   (前の日 = いちばん近い前の日付のノート)。2026-11-01 → 2026-11-02 → 2026-11-09 と引き継ぐ。
   */
  const mainPane = page.locator('[data-pkc-split-main]');
  const makeDay = async (title: string, body: string): Promise<void> => {
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-title"]').fill(title);
    await page.locator('[data-pkc-field="editor-body"]').fill(body);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
    await expect(mainPane.locator('[data-pkc-field="detail-title"]'), `${title} が開かない`).toContainText(title);
  };
  const carryNow = async (from: string): Promise<void> => {
    await clickReal(page, '[data-pkc-split-main] [data-pkc-field="detail-day-nav"] [data-pkc-action="carry-over-tasks"]');
    await expect(page.locator('[data-pkc-region="status"]'), `${from} から引き継いだ知らせが出ない`).toContainText(from);
  };
  await makeDay('2026-11-01', '# 案件 A\n- [ ] 見積を送る\n  - [x] 下書きを作る\n- [x] 済んだ件\n');
  await makeDay('2026-11-02', '朝のメモ\n');
  await carryNow('2026-11-01');
  const carriedLi = mainPane.locator('[data-pkc-field="detail-body"] li.pkc-task-item', { hasText: '見積を送る' });
  await expect(carriedLi, '1 回目: 起点の添えが付かない').toContainText('(起点: 2026-11-01・1回目)');
  await expect(carriedLi.locator('[data-pkc-carry-badge]'), '1 回目: 滞留バッジが出ない').toHaveText('1日滞留');
  await makeDay('2026-11-09', '');
  await carryNow('2026-11-02');
  await expect(carriedLi, '2 回目: 起点が最初の日のまま回数だけ増えていない').toContainText('(起点: 2026-11-01・2回目)');
  await expect(carriedLi, '2 回目: 直前の日で起点を上書きした').not.toContainText('起点: 2026-11-02');
  await expect(mainPane.locator('[data-pkc-field="detail-body"]'), '見出しのまとまりが無い').toContainText('案件 A');
  const badge = carriedLi.locator('[data-pkc-carry-badge]');
  await expect(badge, '2 回目: 滞留バッジの字').toHaveText('8日滞留 (2回目)');
  await expect(badge, '7 日以上が強い注意にならない').toHaveAttribute('data-pkc-carry-level', 'stale');
  await expect(badge).toHaveAttribute('aria-label', /2026-11-01 から 8 日滞留/);
  // 🔑 色は実ブラウザの計算後の値で見る(対照群: 段の無い普通の字の色と違う)
  const tone = await badge.evaluate((el) => {
    const plain = el.closest('li')!;
    return { badge: getComputedStyle(el).color, text: getComputedStyle(plain).color };
  });
  expect(tone.badge, '強い注意の色になっていない(地の字と同じ)').not.toBe(tone.text);

  // 関連するタスク ── 押すと開き、起点のノートの完了済み・引き継ぎ済みが並ぶ
  const pop = page.locator('[data-pkc-region="carry-context"]');
  await clickReal(page, '[data-pkc-split-main] [data-pkc-carry-badge]');
  await expect(pop, '関連するタスクが開かない').toBeVisible();
  await expect(pop.locator('[data-pkc-field="carry-context-here-list"]')).toContainText('見積を送る');
  const originSec = pop.locator('[data-pkc-field="carry-context-origin"]');
  await expect(originSec).toContainText('起点のノート(2026-11-01)');
  await expect(originSec.locator('[data-pkc-field="carry-context-progress"]')).toHaveText('完了 2 / 合計 3・引き継ぎ済み 1');
  await expect(originSec.locator('[data-pkc-field="carry-context-origin-list"]')).toContainText('下書きを作る');
  await page.keyboard.press('Escape');
  await expect(pop, 'Esc で閉じない').toBeHidden();
  await expect(mainPane.locator('[data-pkc-field="detail-title"]'), 'Esc が背後の選択まで解いた').toContainText('2026-11-09');

  /**
   * 🔴 5 幅で、バッジもポップオーバーも画面からはみ出さない(横のスクロールを生まない)。
   * ⚠ 起動時のお知らせはスマホ幅で上の行に重なる ── user と同じに閉じてから幅を変える。
   */
  await dismissAnnounce(page);
  for (const width of [1920, 1280, 950, 720, 390]) {
    await page.setViewportSize({ width, height: 800 });
    // スマホ幅では一覧のページが前に出る ──「ノートへ戻る」で本文へ(user と同じ手順)。⚠ 切り替わりを待ってから押す
    if (width < 600) {
      const back = page.locator('[data-pkc-field="phone-return"]');
      await expect(back, 'スマホ幅で「ノートへ戻る」が出ない').toBeVisible();
      await clickReal(page, '[data-pkc-field="phone-return"]');
    }
    const b = page.locator('[data-pkc-carry-badge]:visible').first();
    await expect(b, `${String(width)}px: バッジが見えない`).toBeVisible();
    await clickReal(page, b);
    await expect(pop, `${String(width)}px: 開かない`).toBeVisible();
    const fit = await page.evaluate(() => {
      const p = document.querySelector<HTMLElement>('[data-pkc-region="carry-context"]')!.getBoundingClientRect();
      const bd = document.querySelector<HTMLElement>('[data-pkc-carry-badge]')!.getBoundingClientRect();
      // 🔴 #2153 段 2: タスク行の「日時」ボタンも画面の中に収まる(見えている本文の中のもの)
      const sb = Array.from(document.querySelectorAll<HTMLElement>('[data-pkc-split-main] [data-pkc-task-schedule]'))
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.width > 0);
      return {
        pl: p.left,
        pr: p.right,
        br: bd.right,
        sbr: Math.max(0, ...sb.map((r) => r.right)),
        sbn: sb.length,
        vw: innerWidth,
        sw: document.documentElement.scrollWidth,
      };
    });
    expect(fit.sbn, `${String(width)}px: タスク行の日時ボタンが無い`).toBeGreaterThan(0);
    expect(fit.sbr, `${String(width)}px: 日時ボタンが右へはみ出す`).toBeLessThanOrEqual(fit.vw);
    expect(fit.pl, `${String(width)}px: ポップオーバーが左へはみ出す`).toBeGreaterThanOrEqual(0);
    expect(fit.pr, `${String(width)}px: ポップオーバーが右へはみ出す`).toBeLessThanOrEqual(fit.vw);
    expect(fit.br, `${String(width)}px: バッジが右へはみ出す`).toBeLessThanOrEqual(fit.vw);
    expect(fit.sw, `${String(width)}px: 横のスクロールが生まれた`).toBeLessThanOrEqual(fit.vw);
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  /**
   * 🔴 **関連するタスクから日時を決める**(#2153 段 2)── 時刻のショートカット + 所要時間で確定すると、
   * 本文へ `@2026-11-10 13:00..14:00` が起点の添えの手前に入り、起点・滞留バッジが壊れず、予定の読み手(日付の字)が拾う。
   */
  await clickReal(page, '[data-pkc-split-main] [data-pkc-carry-badge]');
  await expect(pop.locator('[data-pkc-field="carry-context-schedule-text"]'), '日時の行が出ない').toHaveText('日時: なし');
  await clickReal(page, '[data-pkc-region="carry-context"] [data-pkc-field="carry-context-set-schedule"]');
  const dlg = page.locator('dialog[open]');
  await expect(dlg, '日時を決める画面が開かない').toBeVisible();
  await expect(pop, '画面を開いてもポップオーバーが残った').toBeHidden();
  await expect(dlg.locator('[data-pkc-field="dialog-title"]')).toHaveText('日時を決める');
  await dlg.locator('[data-pkc-field="pick-date"]').fill('2026-11-10');
  await clickReal(page, 'dialog[open] [data-pkc-field="pick-time-shortcut"][data-pkc-shortcut="noon"]');
  await expect(dlg.locator('[data-pkc-field="pick-time"]')).toHaveValue('13:00');
  await clickReal(page, 'dialog[open] [data-pkc-field="pick-duration"][data-pkc-shortcut="plus-1h"]');
  await expect(dlg.locator('[data-pkc-field="pick-end-time"]')).toHaveValue('14:00');
  await clickReal(page, 'dialog[open] [data-pkc-field="dialog-ok"]');
  await expect(dlg).toBeHidden();
  await expect(carriedLi, '時間枠が本文に入らない').toContainText('13:00..14:00');
  await expect(carriedLi, '起点の添えが壊れた').toContainText('(起点: 2026-11-01・2回目)');
  await expect(carriedLi.locator('[data-pkc-carry-badge]'), '日時を入れたら滞留バッジが消えた').toHaveText('8日滞留 (2回目)');
  await expect(
    carriedLi.locator('.pkc-date-link[data-pkc-date="2026-11-10"]'),
    '書いた日時を予定の読み手が拾わない',
  ).toHaveCount(1);
  // 閲覧画面の行のボタンからも、同じ値で開いて変更できる(日時を変更 = 現在値で開く)
  await clickReal(page, carriedLi.locator('[data-pkc-task-schedule]').first());
  await expect(dlg.locator('[data-pkc-field="dialog-title"]')).toHaveText('日時を変更');
  await expect(dlg.locator('[data-pkc-field="pick-time"]')).toHaveValue('13:00');
  await expect(dlg.locator('[data-pkc-field="pick-end-time"]')).toHaveValue('14:00');
  await clickReal(page, 'dialog[open] [data-pkc-field="dialog-cancel"]');
  await expect(dlg).toBeHidden();

  /**
   * 🔴 **タスクセットを展開する**(#2153 段 3)── 日付ノートの上の「タスクセット」→ 開始時刻 09:00 → サンプル「朝の立ち上げ」。
   * 末尾に太字のセットと、この日の日付・開始時刻から数えた時刻つきの項目が入り、太字の横に進捗が出る。
   * 1 件チェックすると進捗が数え直される。⚠ 既存の道中の続き(新しく起動しない)。
   */
  await clickReal(page, '[data-pkc-split-main] [data-pkc-field="detail-day-nav"] [data-pkc-action="expand-task-set"]');
  await expect(dlg, 'タスクセットを選ぶ画面が開かない').toBeVisible();
  await expect(dlg.locator('[data-pkc-field="dialog-title"]')).toHaveText('タスクセットを展開');
  await dlg.locator('[data-pkc-field="task-set-start"]').fill('09:00');
  await clickReal(page, dlg.locator('[data-pkc-field="pick-task-set"]', { hasText: '朝の立ち上げ' }));
  await expect(dlg).toBeHidden();
  const setLabel = mainPane.locator('[data-pkc-field="detail-body"] p', { hasText: 'タスクセット: 朝の立ち上げ' });
  await expect(setLabel, 'セットの太字が本文に入らない').toHaveCount(1);
  const setLi = mainPane.locator('[data-pkc-field="detail-body"] li.pkc-task-item', { hasText: 'メールとメッセージを確認する' });
  await expect(setLi, '開始時刻から数えた時間枠が入らない').toContainText('09:00..09:15');
  await expect(setLi.locator('.pkc-date-link[data-pkc-date="2026-11-09"]'), 'この日の日付が付かない').toHaveCount(1);
  const chip = setLabel.locator('[data-pkc-task-set-progress]');
  await expect(chip, '進捗が出ない').toHaveText('0 / 3');
  await clickReal(page, setLi.locator('input.pkc-task-checkbox'));
  await expect(chip, 'チェックしても進捗が数え直されない').toHaveText('1 / 3');
  /**
   * 🔴 **本文の上の操作のバーは、5 つの幅すべてで 1 段(スマホの日付ノートだけ 2 段)に収まる**(#2177 段 0。
   *   正本 `docs/development/ui-toolbar-menu-standard-2026-12.md` §4)。⚠ 既存の道中の続き(新しく起動しない)。
   *   - PC(1920 / 1280): 本文の上のバー 1 段(44px 以下)。日付ノートの操作も同じ段の中
   *   - タブレット(950): 上部のバー 1 段(44px 以下)。本文の上には何も足さない
   *   - スマホ(720 / 390): 上部のバー(44px 以下)+ そのすぐ下の日付の段(36px 以下)。合計 80px 以下
   *   押す所は重ならず、画面の外へ出ない。アイコンだけのボタンは名前(`aria-label`)と説明(`title`)を持つ。
   *   「引き継ぐ」「タスクセット」は、アイコンと「その他」の一覧の両方から届く。
   * ⚠ スマホ幅へ縮めると一覧のページが前に出る(上の幅の繰り返しと同じ)──「ノートへ戻る」が出るのを待ってから押す。
   *   直す前は出ているかを 1 度だけ見ていたので、切り替わりより先に見ると一覧のページのまま測っていた。
   */
  const NAMES = ['前の日', '次の日', '前の日の未完了を引き継ぐ', 'タスクセットを展開'];
  for (const width of [1920, 1280, 950, 720, 390]) {
    await page.setViewportSize({ width, height: 800 });
    if (width < 600) {
      const back = page.locator('[data-pkc-field="phone-return"]');
      await expect(back, `${String(width)}px: スマホ幅で「ノートへ戻る」が出ない`).toBeVisible();
      await clickReal(page, '[data-pkc-field="phone-return"]');
    }
    await expect(page.locator('[data-pkc-task-set-progress]:visible'), `${String(width)}px: 進捗が見えない`).toHaveCount(1);
    const fit = await page.evaluate(() => {
      const shown = (e: Element | null): e is HTMLElement => {
        if (!(e instanceof HTMLElement)) return false;
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
      };
      const band = document.querySelector<HTMLElement>('[data-pkc-region="phone-bar"]');
      const slot = document.querySelector<HTMLElement>('[data-pkc-split-main] [data-pkc-field="detail-bar-slot"]');
      const bar = document.querySelector<HTMLElement>('[data-pkc-field="detail-toolbar"][data-pkc-bar="read"]');
      const nav = document.querySelector<HTMLElement>('[data-pkc-field="detail-day-nav"]');
      const bandR = shown(band) ? band.getBoundingClientRect() : null;
      const slotR = shown(slot) ? slot.getBoundingClientRect() : null;
      const buttons = [band, slot]
        .filter(shown)
        .flatMap((box) => Array.from(box.querySelectorAll<HTMLElement>('button')))
        .filter(shown);
      const rects = buttons.map((b) => b.getBoundingClientRect());
      const overlap = rects.some((a, i) =>
        rects.some((b, j) => j > i && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5),
      );
      const navButtons = nav === null ? [] : Array.from(nav.querySelectorAll<HTMLElement>('button')).filter(shown);
      const c = document.querySelector<HTMLElement>('[data-pkc-split-main] [data-pkc-task-set-progress]')!.getBoundingClientRect();
      // ⚠ ポインタが乗っている 1 つは、説明を自前のツールチップへ渡している(`title` を `data-pkc-tip-title` へ退避する)── 両方を読む
      const tip = (b: HTMLElement): string => b.getAttribute('data-pkc-tip-title') ?? b.getAttribute('title') ?? '';
      const name = (b: HTMLElement): string => b.getAttribute('data-pkc-action') ?? b.getAttribute('data-pkc-field') ?? '?';
      return {
        layout: document.querySelector('[data-pkc-region="shell"]')?.getAttribute('data-pkc-layout') ?? 'pc',
        bandH: bandR?.height ?? 0,
        slotH: slotR?.height ?? 0,
        gap: bandR !== null && slotR !== null ? Math.abs(slotR.top - bandR.bottom) : 0,
        total: bandR !== null && slotR !== null ? slotR.bottom - bandR.top : 0,
        barIn: bar === null ? '' : bar.closest('[data-pkc-region="phone-bar"]') !== null ? 'band' : 'slot',
        navIn: nav === null ? '' : bar !== null && bar.contains(nav) ? 'bar' : 'strip',
        navNames: navButtons.map((b) => b.getAttribute('aria-label') ?? ''),
        navTitles: navButtons.filter((b) => tip(b) !== '').length,
        right: Math.max(0, ...rects.map((r) => r.right)),
        overlap,
        small: buttons
          .map((b, i) => `${name(b)} ${String(Math.round(rects[i]!.width))}x${String(Math.round(rects[i]!.height))}`)
          .filter((_, i) => rects[i]!.width < 36 || rects[i]!.height < 36),
        unnamed: buttons
          .filter((b) => b.hasAttribute('data-pkc-icon-only'))
          .filter((b) => (b.getAttribute('aria-label') ?? '') === '' || tip(b) === '')
          .map(name),
        iconOnly: buttons.filter((b) => b.hasAttribute('data-pkc-icon-only')).length,
        chipR: c.right,
        vw: innerWidth,
        sw: document.documentElement.scrollWidth,
      };
    });
    const at = `${String(width)}px`;
    expect(fit.navNames, `${at}: 日付ノートの操作 4 つがアイコンで出ていない(名前を持たない)`).toEqual(NAMES);
    expect(fit.navTitles, `${at}: 日付ノートの操作に説明(title)が無い`).toBe(4);
    expect(fit.unnamed, `${at}: アイコンだけのボタンに名前か説明が無い`).toEqual([]);
    expect(fit.iconOnly, `${at}: アイコンだけのボタンを 1 つも見ていない`).toBeGreaterThanOrEqual(4);
    expect(fit.right, `${at}: 押す所が右へはみ出す`).toBeLessThanOrEqual(fit.vw);
    expect(fit.overlap, `${at}: 押す所が重なる`).toBe(false);
    expect(fit.chipR, `${at}: 進捗が右へはみ出す`).toBeLessThanOrEqual(fit.vw);
    expect(fit.sw, `${at}: 横のスクロールが生まれた`).toBeLessThanOrEqual(fit.vw);
    if (width > 1100) {
      expect([fit.layout, fit.barIn, fit.navIn], `${at}: 本文の上の 1 段に並んでいない`).toEqual(['pc', 'slot', 'bar']);
      expect(fit.bandH, `${at}: PC の幅で上部のバーが出ている`).toBe(0);
      expect(fit.slotH, `${at}: 本文の上のバーが出ていない`).toBeGreaterThan(20);
      expect(fit.slotH, `${at}: 本文の上のバーが 44px を超えた(2 段になった)`).toBeLessThanOrEqual(44);
    } else if (width > 720) {
      expect([fit.layout, fit.barIn, fit.navIn], `${at}: 上部のバーの 1 段に並んでいない`).toEqual(['tablet', 'band', 'bar']);
      expect(fit.bandH, `${at}: 上部のバーが出ていない`).toBeGreaterThan(20);
      expect(fit.bandH, `${at}: 上部のバーが 44px を超えた`).toBeLessThanOrEqual(44);
      expect(fit.slotH, `${at}: 本文の上に 2 段目が出た`).toBe(0);
    } else {
      expect([fit.layout, fit.barIn, fit.navIn], `${at}: 上部のバー + 日付の段になっていない`).toEqual(['phone', 'band', 'strip']);
      expect(fit.bandH, `${at}: 上部のバーが出ていない`).toBeGreaterThan(20);
      expect(fit.bandH, `${at}: 上部のバーが 44px を超えた`).toBeLessThanOrEqual(44);
      expect(fit.slotH, `${at}: 日付の段が出ていない`).toBeGreaterThan(20);
      expect(fit.slotH, `${at}: 日付の段が 36px を超えた`).toBeLessThanOrEqual(36);
      expect(fit.gap, `${at}: 日付の段が上部のバーのすぐ下に付いていない`).toBeLessThanOrEqual(1);
      expect(fit.total, `${at}: 上部の操作が合計 80px を超えた`).toBeLessThanOrEqual(80);
      expect(fit.small, `${at}: 指で押す所が 36px に足りない`).toEqual([]);
    }
    // 「その他」の一覧にも同じ 2 つが在る(アイコンと説明つき)。スマホは上部のバーの右端、ほかは本文の上のバーの右端
    const more =
      width > 720 ? '[data-pkc-bar="read"] > [data-pkc-action="open-note-menu"]' : '[data-pkc-region="phone-bar"] [data-pkc-field="phone-menu"]';
    await clickReal(page, more);
    const menu = page.locator('[data-pkc-region="context-menu"]');
    await expect(menu, `${at}: 「その他」の一覧が開かない`).toBeVisible();
    for (const action of ['carry-over-tasks', 'expand-task-set']) {
      const row = menu.locator(`[data-pkc-action="${action}"]`);
      await expect(row, `${at}: 「その他」に ${action} が無い`).toHaveCount(1);
      await expect(row.locator('[data-pkc-icon]'), `${at}: ${action} の行にアイコンが無い`).toHaveCount(1);
      expect((await row.getAttribute('data-pkc-hint')) ?? '', `${at}: ${action} の行に説明が無い`).not.toBe('');
    }
    if (width === 390) {
      // スマホ: 「その他」→「タスクセットを展開」で、アイコンと同じ選ぶ画面が開く
      await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="expand-task-set"]');
      await expect(dlg, '「その他」から、タスクセットを選ぶ画面が開かない').toBeVisible();
      await expect(dlg.locator('[data-pkc-field="dialog-title"]')).toHaveText('タスクセットを展開');
      await clickReal(page, 'dialog[open] [data-pkc-field="dialog-cancel"]');
      await expect(dlg).toBeHidden();
    } else if (width === 1280) {
      // PC: 「その他」→「前の日の未完了を引き継ぐ」は、アイコンと同じ引き継ぎを走らせる(前の日の未完了はもう無い ── そう言う)
      await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="carry-over-tasks"]');
      await expect(page.locator('[data-pkc-region="status"]'), '「その他」から引き継ぎが走らない').toContainText(
        '2026-11-02 に引き継ぐ未完了はありません',
      );
    } else {
      await page.keyboard.press('Escape');
    }
    await expect(menu, `${at}: 一覧が閉じない`).toBeHidden();
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // 「起点ノートを開く」で起点へ移り、ポップオーバーは閉じる
  await clickReal(page, '[data-pkc-split-main] [data-pkc-carry-badge]');
  await clickReal(page, '[data-pkc-region="carry-context"] [data-pkc-field="carry-context-open-origin"]');
  await expect(pop, '起点を開いても閉じない').toBeHidden();
  await expect(mainPane.locator('[data-pkc-field="detail-title"]'), '起点ノートへ移らない').toContainText('2026-11-01');
  await expect(mainPane.locator('[data-pkc-field="detail-body"]'), '起点の側が引き継いだ印になっていない').toContainText(
    '見積を送る → 2026-11-02',
  );

  expect(errors).toEqual([]);
});

/**
 * 🔴 **携帯参照(`pkc://`)が、実機の cid で焼き分けられる**(2026-08-08。Issue #100 段①)。
 *
 * ## unit では届かないもの
 *
 * unit は cid を**自分で作って渡す**ので、「アプリが実際に何を渡しているか」は
 * 1 度も通らない。ここで見るのは:
 *
 * - 🔴 **本物の boot が渡す cid** が描画まで届くこと
 * - 🔴 **本物のワーカー**を通しても焼き分けが同じであること(unit の同期経路と違う)
 * - **対照群** ── 同じ本文の別コンテナあては placeholder のままであること
 *   (これが無いと「全部リンクにする」実装でも通る)
 *
 * ## 🔴 2026-08-19(#260)に書き換えた ── 自分の cid を**手で書かない**
 *
 * 直す前はここに `pkc://default/...` と**直書き**してあった。`main.ts` が
 * 全インストール共通の `'default'` を渡していたからで、
 * **他人の PKC3 が書いた参照が「自分のもの」と判定される**という不具合の
 * 裏返しでもあった(#260)。いまは端末ごとに採番するので、
 * 🔑 **cid はアプリから受け取る**(`data-pkc-container` ──
 * `data-pkc-boot` と同じ「検査のための契約」)。
 * ⚠ 手で書いた `default` は**対照群として残す** ── これが placeholder のままで
 *   あることが、「他人の器と衝突していない」の観測点である。
 */
test('🔴 pkc:// の自分あては押せて、別コンテナあては押せない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('携帯参照の先');
  await page.locator('[data-pkc-field="editor-body"]').fill('携帯参照で着いた本文。\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const targetLid = await page
    .locator('[data-pkc-region="filer-table"] [data-pkc-entry]')
    .first()
    .getAttribute('data-pkc-entry');
  expect(targetLid, 'リンク先の lid を採れていない(fixture の空振り)').toBeTruthy();

  /**
   * 🔴 **この端末の cid をアプリから受け取る**(#260)。
   * ⚠ 手で書くと、採番が壊れても test だけが辻褄を合わせてしまう。
   */
  const selfCid = await page
    .locator('[data-pkc-slot="root"]')
    .getAttribute('data-pkc-container');
  expect(selfCid, 'アプリが cid を出していない(#100 段① の観測点が消えた)').toBeTruthy();
  expect(selfCid, '全インストール共通の既定値を名乗っている(#260)').not.toBe('default');

  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('携帯参照の元');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill(
      `[こちらへ](pkc://${selfCid ?? ''}/entry/${targetLid ?? ''})\n\n` +
        `[よそへ](pkc://not-mine/entry/${targetLid ?? ''})\n\n` +
        `[昔の既定へ](pkc://default/entry/${targetLid ?? ''})\n`,
    );
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const body = '[data-pkc-field="detail-body"]';
  // ⚠ 別の PKC あても押すと断り文が出る形(#1087)なので、自分あてだけを札の無い物で絞る
  const selfLink = `${body} [data-pkc-action="navigate-entry-ref"]:not(.pkc-portable-reference-placeholder)`;
  const link = page.locator(selfLink);
  await expect(link, '自分あての pkc:// が焼かれていない(cid が届いていない)').toHaveCount(1);
  await expect(
    page.locator(`${body} .pkc-portable-reference-placeholder`),
    '別コンテナあてまでリンクにしている',
  ).toHaveCount(2);
  /**
   * 🔴 **他人の `default` を自分のものと読んでいない**(#260 の実害そのもの)。
   * ⚠ 面へスコープして数える ── 本文の面の外(お知らせ等)の文字に満たされない。
   */
  await expect(
    page.locator(`${body} [data-pkc-portable-container="default"]`),
    '他人の PKC3 の参照を自分のものと判定した(#260)',
  ).toHaveCount(1);

  const urlBefore = page.url();
  /**
   * 🔴 **別の PKC あてを押すと、理由が画面に出る**(#1087)── 以前は押しても無言だった。
   * ⚠ 押した後もノートは動かない(同じ lid の別ノートを開いていない)ことも見る。
   */
  await clickReal(page, `${body} a.pkc-portable-reference-placeholder[data-pkc-portable-container="not-mine"]`);
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '別の PKC あてを押しても何も言わない',
  ).toContainText('別の PKC3 のノートを指しています');
  await expect(page.locator(body), '別の PKC あてで同じ lid のノートを開いた').not.toContainText(
    '携帯参照で着いた本文',
  );
  await clickReal(page, selfLink);
  await expect(page.locator(body)).toContainText('携帯参照で着いた本文');
  expect(page.url(), 'ブラウザが未知スキームへ遷移した').toBe(urlBefore);

  expect(errors).toEqual([]);
});

/**
 * 🔴 **`@card` はキーボードでも押せる**(user 指示「マウスだけで完結し、
 * キーボードは近道」)。⚠ 直す前は**フォーカスできるのに Enter が効かない**
 * 要素が 1 種類だけ存在していた。
 */
test('🔴 @card の札にフォーカスが乗り、Enter で開く', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('カードの先');
  await page.locator('[data-pkc-field="editor-body"]').fill('カードで着いた本文。\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const targetLid = await page
    .locator('[data-pkc-region="filer-table"] [data-pkc-entry]')
    .first()
    .getAttribute('data-pkc-entry');

  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('カード元');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill(`@[card](entry:${targetLid ?? ''})\n`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const card = page.locator('[data-pkc-field="detail-body"] [data-pkc-action="navigate-card-ref"]');
  await expect(card, 'カードの札が出ていない').toHaveCount(1);

  /**
   * 🔑 **フォーカスできること自体が観測点**(`tabindex` が効いているか)。
   * ⚠ `focus()` を呼んで確かめる ── Tab の回数はページの構造で変わるので、
   *   ここで数えると構造を変えるたびに壊れる(挙動ではなく形を pin してしまう)。
   */
  await card.focus();
  await expect(card, 'フォーカスが乗らない(キーボードで届かない)').toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('カードで着いた本文');
  expect(errors).toEqual([]);
});

/**
 * 🔴 **編集中に一覧の行を押しても、無言では断らない**(2026-08-08)。
 *
 * ⚠ 直す前は reducer が `SELECT_ENTRY` を**黙って捨てて**いた ── 押しても
 * 1 ドットも動かず、理由もどこにも出ない。user から見ると「クリックが効かない」。
 * 🔑 **実機で見る意味**: 理由の出口(画面下の帯)は既定で `hidden` なので、
 * 「出た」を実際の可視性で確かめられるのはここだけである。
 */
test('🔴 編集中に一覧の行を押すと、理由が画面に出る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill('1 件目\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill('2 件目\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  // 編集に入る
  await clickReal(page, '[data-pkc-action="start-edit"]');
  /**
   * 🔴 **編集に入ったことを待つ**(#419、2026-08-29)。
   *
   * ⚠ `clickReal` は**押すだけ**で、面の入れ替えは**非同期**である。待たずに次へ進むと、
   *   **まだ編集中でない**ので一覧の行は**ふつうに開けてしまい**、断り文が出ない ──
   *   落ちるのは製品ではなく、この test が**前提を確かめていない**からである。
   * ⚠ 直下の `status.isVisible()` は**待たない一読**なので、前提の代わりにならない
   *   (編集に入っていても入っていなくても false で通る)。
   * 🔑 双子の `context-menu.smoke.spec.ts:166-169` は**同じ検算を既に持っている** ──
   *   こちらだけ落ちていたのは、その 1 行が無かったからである。
   */
  await expect(
    page.locator('[data-pkc-field="editor-body"]'),
    '編集に入っていない(前提が崩れた)',
  ).toBeVisible();
  const status = page.locator('[data-pkc-region="status"]');
  /**
   * 🔴 **編集中の状態の 1 語「編集中」は、2026-11-23 から浮き札(知らせ)ではなく入口(メッセージのボタン)に出る**
   *   (画面下の常設の行を廃止した)。浮き札の字は知らせ・エラーだけなので、前提は「**浮き札は空で、理由はまだ無い**」。
   * ⚠ 「帯が見えているか」でも「『編集』の字を含むか」でも**理由が出たかは言えない**(別の字に満たされる。CLAUDE.md §1)── 見るのは「**断り文そのもの**」。
   */
  const statusText = page.locator('[data-pkc-field="status-text"]');
  await expect(statusText, '編集に入った時点で既に理由が出ている').toHaveText('');

  /**
   * ⚠ **`clickReal` は使わない** ── 断られる操作なので「押した結果」を待たない。
   *
   * 🔴 **ただし occlusion の検出だけは借りる**(2026-08-27、#419)。
   *   ⚠ 「押した結果を待つ」ことと「その座標に本当に届くか」は**別のことである**
   *   のに、旧稿は `clickReal` ごと避けたので**両方を捨てていた**。
   *   ⚠ #419 の本文は「**検出を外している唯一の押し方**」と書いているが、
   *   **これは誤り**である ── 生の `.click()` は smoke 全体に **88 か所**ある
   *   (2026-08-27 に数えた)。⚠ 多くは textarea に焦点を置くためのもので
   *   occlusion が問題になる形ではないが、**「唯一」ではない**。
   * ⚠ #419 は**フル走行で 2 回**落ちており(2026-08-25 / 2026-08-27)、
   *   2 回とも残ったのは「無言で断った」だけ ── **押せていないのか / 断り文が
   *   別の字なのか**が割れていない。`expectReachable` を通しておけば、
   *   次に落ちたとき**どちらなのかが文言で分かる**。
   * 🔑 **押した結果は待たない**(そこは旧稿のまま)── 足したのは
   *   「その座標に届くか」の 1 点だけである。
   * ⚠ 「待ちが増えていない」とは書かない ── `.click()` 自身も
   *   actionability を待つので、**測らずに比べられない**。
   */
  const row = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').last();
  const { x, y } = await expectReachable(page, row);
  await page.mouse.click(x, y);

  /**
   * 🔴 理由が**見える**。
   *
   * ⚠ フル走行で **1 回だけ**ここが落ちている(#419)── そのとき残るのは
   *   「見えなかった」だけで、**押せていないのか / 断り文が別の字なのか /
   *   そもそも編集に入っていないのか**が分からない。
   * ⚠ **待ちは伸ばさない**。落ちたときに残る情報だけを増やす。
   */
  await withStateOnFail(
    page,
    '無言で断った(押しても何も起きない)',
    async () => ({
      rows: await peek(page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]')),
      statusText: await peek(status, 1),
      pageErrors: errors,
    }),
    async () => {
      await expect(statusText).not.toHaveText('');
    },
  );
  // 🔑 断り文そのものを見る(「編集中」の 1 語では満たされない字)
  await expect(statusText).toContainText('ノートを開いてください');
  // ⚠ 押した場所に合った呼び名(行を押したのに「リンク先」と言わない)
  await expect(statusText).not.toContainText('リンク先');
  // ⚠ 編集は続いている(勝手に移っていない)
  await expect(page.locator('[data-pkc-field="editor-body"]')).toBeVisible();

  expect(errors).toEqual([]);
});

/**
 * 🔴 #100 段②: 本文の `pkc://<自分>/asset/<key>` を押すと**所有ノートへ飛ぶ**。
 *
 * unit は「焼く」(container-id-render)と「逆引き」(storage-worker)を別々に
 * 見る ── **焼いた属性 → binder → worker の逆引き → SELECT_ENTRY** が 1 本に
 * つながるかは実物でしか確かめられない。
 */
test('🔴 pkc:// の asset あては押すと所有ノート(添付)へ飛ぶ', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // ① 添付を作る(所有ノート)── key は画面の実属性から採る(でっち上げない)
  await pressCreateTool(page, 'attach-file');
  await page.locator('[data-pkc-field="attach-input"]').setInputFiles({
    name: 'owner.png',
    mimeType: 'image/png',
    // 読める画像にする(#1702 以降、読めない画像は attachment-media ごと理由の 1 行に差し替わる。
    // 署名 8 バイトだけの偽 PNG だと、着いても添付の面が出ず、飛べていないように見える)
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  });
  const dl = page.locator('[data-pkc-action="download-asset"]');
  await expect(dl).toBeVisible({ timeout: 15000 });
  const key = await dl.getAttribute('data-pkc-asset-key');
  expect(key, '添付の key を画面から採れていない(fixture の空振り)').toBeTruthy();

  // ② 参照を本文に書いたノートを作る
  //    ⚠ cid は**アプリから受け取る**（#260 で端末ごとの採番になった ──
  //    手で `default` と書くと、採番が壊れても test だけが辻褄を合わせる）
  const selfCid = await page
    .locator('[data-pkc-slot="root"]')
    .getAttribute('data-pkc-container');
  expect(selfCid, 'アプリが cid を出していない').toBeTruthy();
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('参照の元');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill(`[図へ](pkc://${selfCid ?? ''}/asset/${key})\n\n![図](asset:${key})\n`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  // ③ 焼けていること(action + 受け手が読む key 属性)
  const link = page.locator('[data-pkc-field="detail-body"] [data-pkc-action="navigate-asset-ref"]');
  await expect(link, '自分あての asset 参照が焼かれていない').toHaveCount(1);
  expect(await link.getAttribute('data-pkc-asset-ref')).toBe(key);

  // ③' 🔴 画像を右クリック →「画像の大きさ: 50%」で、本文の画像の直後に {w=50%} が書かれ、画像が半分の幅で描かれる(#1640 ③)
  //     ⚠ 既存の道中の続き(新しく起動しない)。対照群: 書く前は data-pkc-img-w が無い
  const bodyImg = page.locator('[data-pkc-field="detail-body"] img[src^="blob:"]').first();
  await expect(bodyImg, '本文の画像が描かれていない(前提)').toBeVisible({ timeout: 15000 });
  expect(await bodyImg.getAttribute('data-pkc-img-w'), '前提: 書く前は大きさの印が無い').toBeNull();
  await bodyImg.click({ button: 'right' });
  const imgMenu = page.locator('[data-pkc-region="context-menu"]');
  await expect(imgMenu.locator('button[data-pkc-action="image-width"]').first(), '画像の右クリックに大きさの項目が出ない').toBeVisible();
  await imgMenu.locator('button[data-pkc-action="image-width"]', { hasText: '画像の大きさ: 50%' }).click();
  await expect(
    page.locator('[data-pkc-field="detail-body"] img[data-pkc-img-w="50"]'),
    '「画像の大きさ: 50%」を押しても画像が半分の幅にならない',
  ).toHaveCount(1);
  expect(
    await page.locator('[data-pkc-field="detail-body"] img[data-pkc-img-w="50"]').getAttribute('style'),
    '画像の style に width:50% が無い',
  ).toMatch(/width:\s*50%/);

  // ④ 押すと所有ノート(添付)へ飛ぶ ── 添付の面が出る
  const urlBefore = page.url();
  await clickReal(page, '[data-pkc-field="detail-body"] [data-pkc-action="navigate-asset-ref"]');
  await expect(
    page.locator('[data-pkc-field="attachment-media"]'),
    '所有ノートに着いていない(添付の面が出ない)',
  ).toBeVisible();
  expect(page.url(), 'ブラウザが未知スキームへ遷移した').toBe(urlBefore);

  expect(errors).toEqual([]);
});
