import { test, expect, type Page } from '@playwright/test';
import { clickReal, createEntry, collectPageErrors, dismissAnnounce, expectEditChrome, expectReadChrome, gotoApp, useSplitEditor,
  gotoCollectionPane,
  openCollectionMore,
  openInspectorMore,
} from './helpers';

// 2026-08-14(#104 第 2 弾): 既定は live ── この file は全文 textarea
// (editor-body)を入力の道具に使うので、設定で split を明示する。
// 既定(live)の顔は live-editor.smoke.spec.ts が守る。
test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

/**
 * 🔴 **本文のコピー 3 系統**(2026-08-08。user 裁定「マークダウンのテキストとしての
 * コピーが欲しい場合と HTML 書式ありのコピーがしたい場合ととかもある」)。
 *
 * 🔴 **unit(happy-dom)では届かない層が 3 つある**。ここはその 3 つだけを見る:
 *  ① **本物のクリップボード** ── happy-dom の `navigator.clipboard` は差し替え物で、
 *     `ClipboardItem` に text/plain と text/html を**両方**載せられたかは分からない。
 *     Word へ貼れるかの実体は「text/html が実際に入っているか」である
 *  ② **本物の選択**(`window.getSelection` + `Range`)── 選択の端点から
 *     `[data-pkc-source-line]` を辿って原文へ逆引きする経路は、実 DOM の選択でしか通らない
 *  ③ **`selectionchange` による活性の同期** ── 選択は state に無いので render の
 *     指紋では動かない。実際にイベントが飛んで disabled が外れるか
 *
 * ⚠ 観測点は「ボタンが在るか」ではなく **押した結果クリップボードに何が入ったか**。
 *
 * 🔴 **押した直後に読まない**(2026-08-08 にこの spec 自身で踏んだ)。コピーは
 *   非同期なので、クリック直後に `readText()` すると**1 つ前の内容**が返り、
 *   「text/html が載っていない」という**アプリの濡れ衣**になる(実際に一度そう読んだ)。
 *   待つのは**アプリ自身の信号** ── 成功すると押したボタンに `data-pkc-flash` が
 *   700ms だけ付く。⚠ 短いので**押す前に**観測を仕掛ける(後から探すと取りこぼす)。
 */
async function copyAndWait(page: Page, action: string): Promise<void> {
  // 🔴 構成のコピーは根の「その他 ▾」の一覧の中(#2001 段 1。#1029 では「書き出す ▾」)── user と同じく実マウスで開いてから、一覧の項目を押す
  const viaExport = action === 'export-structure';
  // 🔴 ノートの参照のコピーは「その他 ▾」の一覧の中(#1982 段 1)
  const viaMore = action === 'copy-entry-ref';
  const viaMenu = viaExport || viaMore;
  if (viaExport) await openCollectionMore(page);
  if (viaMore) await openInspectorMore(page);
  const sel = viaMenu
    ? `[data-pkc-region="context-menu"] [data-pkc-action="${action}"]`
    : `[data-pkc-action="${action}"]`;
  // 🔴 一覧の項目は押すと閉じる ── 合図は一覧を開いたボタンに出る(項目に出ても誰にも見えない)
  const flashSel = viaExport
    ? '[data-pkc-action="open-collection-more"]'
    : viaMore
      ? '[data-pkc-action="open-inspector-more"]'
      : sel;
  /**
   * 🔴 **仕掛ける前に「押し所が在る」ことを確かめる**(#878 ②、2026-09-13)。
   *
   * ⚠ 直す前は次の行がいきなり `document.querySelector(sel)!` を読んでいたので、
   *   まだ無い回は **non-null の `!` に隠れて** `MutationObserver.observe` が
   *   `TypeError: parameter 1 is not of type 'Node'` で死んだ ── 画面に何が
   *   起きていたのかが、その字からは 1 つも読めない。
   *
   * 🔑 **これは閾値の緩和ではない**(#878 が戒めている「症状の隠蔽」ではない):
   *
   * | | |
   * |---|---|
   * | 面が**開かない**(製品の不具合) | 🔴 2 秒で落ちる ── **文言がそう言う** |
   * | 面が**開くのが 1 拍遅い**(台の都合) | 🟢 待って進む |
   *
   * ⚠ **原因はまだ確定していない。** 有力なのは「`page.evaluate` が、直前に投げた
   *   マウス入力を追い越す」── 入力は**ブラウザ処理**を経て描画側へ渡るのに対し、
   *   `evaluate` は描画側へ直に入るので、**順番が保証されない**(全量のときだけ
   *   出るのは、描画側が忙しいほど差が開くから、と読める)。
   * 🔑 ⚠ **これは仮説である** ── 確かめていないので、ここには**待ちしか置かない**
   *   (仮説を後条件に固めない。CLAUDE.md §1「後条件は確かめた事実の上にだけ書く」)。
   * ⚠ 待ちを**短く**切ってあるのは、「開くのが遅くなった」という別の壊れ方を
   *   この待ちで飲み込まないためである。
   */
  await expect(
    // ⚠ 隠れた状態の行にも同じ action の「参照をコピー」が在る(#1846)── 画面に出ている側を見る
    page.locator(sel).first(),
    `${action}: 押し所が画面に無い(面が開いていないか、出し分けが壊れている)`,
  ).toBeAttached({ timeout: 2_000 });
  // 押す前に仕掛ける ── 700ms で消える属性を後から探すと落ちる
  await page.evaluate(({ s, flashSel }) => {
    const el = document.querySelector(flashSel);
    if (el === null) {
      // 診断(#878 ②)── 隠さず、何が在ったかを文言に載せて次の失敗を読めるようにする
      const regions = [...document.querySelectorAll('[data-pkc-region]')]
        .map((r) => r.getAttribute('data-pkc-region'))
        .join(',');
      const actions = [...document.querySelectorAll('[data-pkc-action]')]
        .map((b) => b.getAttribute('data-pkc-action'))
        .slice(0, 40)
        .join(',');
      throw new Error(
        `押し所 ${s} が無い: regions=[${regions}] data-pkc-action 計${document.querySelectorAll('[data-pkc-action]').length}件 先頭40=[${actions}]`,
      );
    }
    const w = window as unknown as { __flashed: Record<string, boolean> };
    w.__flashed = w.__flashed ?? {};
    w.__flashed[s] = false;
    const mo = new MutationObserver(() => {
      if (el.getAttribute('data-pkc-flash') === 'true') {
        w.__flashed[s] = true;
        mo.disconnect();
      }
    });
    mo.observe(el, { attributes: true, attributeFilter: ['data-pkc-flash'] });
  }, { s: sel, flashSel });
  await clickReal(page, sel);
  await expect
    .poll(
      () =>
        page.evaluate(
          (s) => (window as unknown as { __flashed: Record<string, boolean> }).__flashed[s],
          sel,
        ),
      { message: `${action}: コピー成功の合図が出ない(黙って失敗している)`, timeout: 10_000 },
    )
    .toBe(true);
}

/** 閲覧のバーの「コピー ▾」(PC・タブレット)。スマホでは「その他」の一覧の「コピー…」から同じ一覧が開く。 */
const COPY_MENU = '[data-pkc-bar="read"] > [data-pkc-action="open-copy-menu"]';

/**
 * 🔴 **「コピー ▾」の一覧から選んでコピーする**(A2 → #2177 段 0)── Markdown・書式付き・HTML ソース・選択範囲はすべて ▾ の中。
 * ⚠ 押す前にクリップボードへ目印を書き、**目印から変わる**まで待つ(押した結果が入ったことの観測点)。
 * 🔴 成功の合図(`data-pkc-flash`)は、一覧を開いた**見えているボタン**に出る(一覧の項目は押すと消えるので、そこに出ても誰にも見えない)。
 *   700ms で消えるので、押す前に観測を仕掛ける。
 * @param phone スマホの幅 ── 上部のバーの「その他」→「コピー…」と 2 段で開く(合図は「その他」に出る)
 */
async function copyViaMenu(page: Page, label: string, phone = false): Promise<void> {
  await page.evaluate(() => navigator.clipboard.writeText('__before__'));
  const opener = phone ? '[data-pkc-region="phone-bar"] [data-pkc-field="phone-menu"]' : COPY_MENU;
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el === null) throw new Error(`一覧を開くボタン ${sel} が無い`);
    const w = window as unknown as { __menuFlashed: boolean };
    w.__menuFlashed = false;
    const mo = new MutationObserver(() => {
      if (el.getAttribute('data-pkc-flash') === 'true') {
        w.__menuFlashed = true;
        mo.disconnect();
      }
    });
    mo.observe(el, { attributes: true, attributeFilter: ['data-pkc-flash'] });
  }, opener);
  await clickReal(page, opener);
  const menu = page.locator('[data-pkc-region="context-menu"]');
  if (phone) {
    await expect(menu.locator('[data-pkc-action="open-copy-menu"]'), '「その他」の一覧に「コピー…」が無い').toBeVisible({ timeout: 5_000 });
    await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="open-copy-menu"]');
  }
  const row = menu.locator('button', { hasText: label });
  await expect(row, `▾ の一覧に「${label}」が無い`).toBeVisible({ timeout: 5_000 });
  await row.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()), {
      message: `${label}: クリップボードが変わらない(黙って失敗している)`,
      timeout: 10_000,
    })
    .not.toBe('__before__');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __menuFlashed: boolean }).__menuFlashed), {
      message: `${label}: コピー成功の合図が、一覧を開いたボタンに出ない`,
      timeout: 5_000,
    })
    .toBe(true);
}

test('🔴 本文を Markdown でも書式付きでもコピーでき、選択範囲は原文で入る', async ({
  page,
  context,
}) => {
  const errors = collectPageErrors(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await gotoApp(page);

  // frontmatter を持つ本文 ── 選択範囲の逆引きは fm.body 基準なので、
  // ⚠ **frontmatter が非ゼロでないとその補正を 1 度も通らない**(測っていない次元になる)
  const BODY = ['---', 'align: left', '---', '', '# 題', '', '**強い**段落', '', '次の段落'].join(
    '\n',
  );
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill(`${BODY}\n`);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"] h1')).toHaveText('題', {
    timeout: 15_000,
  });

  // ① Markdown をコピー = 原文がそのまま入る(描画されたテキストではない)。「コピー ▾」の一覧のいちばん上
  await copyViaMenu(page, 'Markdown をコピー');
  const plain = await page.evaluate(() => navigator.clipboard.readText());
  expect(plain, '原文ではなく描画後のテキストが入っている').toContain('**強い**段落');
  expect(plain, 'frontmatter ごと原文が入っていない').toContain('align: left');

  // 🔴 #2177 段 0: 閲覧のバーに出るコピーは「コピー ▾」の 1 つだけ(アイコン + ▾)。中身の 4 つは一覧の中で、バーには並ばない
  const copyBtn = page.locator(COPY_MENU);
  await expect(copyBtn, '「コピー ▾」がバーに無い').toBeVisible();
  await expect(copyBtn, '「コピー ▾」に名前(aria-label)が無い').toHaveAttribute('aria-label', 'コピーの仕方を選ぶ');
  await expect(copyBtn, '「コピー ▾」が一覧を開くボタンとして読まれない').toHaveAttribute('aria-haspopup', 'menu');
  await expect(copyBtn.locator('[data-pkc-icon]:not([data-pkc-field="menu-caret"])'), '「コピー ▾」にアイコンが無い').toHaveCount(1);
  await expect(copyBtn.locator('[data-pkc-field="menu-caret"]'), '「コピー ▾」に ▾ が無い').toHaveCount(1);
  for (const hiddenSource of ['copy-note-md', 'copy-note-rich', 'copy-note-html', 'copy-selection-md'])
    await expect(page.locator(`[data-pkc-region="detail"] [data-pkc-action="${hiddenSource}"]`), `${hiddenSource} がバーに並んでいる`).toBeHidden();

  // ② 書式付きでコピー = text/html が**実際に**載っている(Word へ貼れる形)
  await copyViaMenu(page, '書式付きでコピー');
  const rich = await page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    const types = items.flatMap((i) => i.types);
    const html = types.includes('text/html')
      ? await (await items[0]!.getType('text/html')).text()
      : '';
    return { types, html };
  });
  expect(rich.types, 'text/plain が載っていない(素のテキストで貼れない)').toContain('text/plain');
  expect(rich.types, 'text/html が載っていない(Word に貼っても素のテキストになる)').toContain(
    'text/html',
  );
  expect(rich.html, '書式が落ちている(強調が要素になっていない)').toMatch(/<(strong|b)\b/);

  // ②' 🔴 HTML ソースをコピー(A2)= 描いた HTML が**字のまま**入る(原文の記号ではなく、掃除済みのタグ)
  await copyViaMenu(page, 'HTML ソースをコピー');
  const src = await page.evaluate(() => navigator.clipboard.readText());
  expect(src, 'HTML ではなく原文が入っている').not.toContain('**強い**');
  expect(src, '強調がタグの字になっていない').toMatch(/<(strong|b)\b/);
  expect(src, '操作子(data-pkc-action)が掃除されていない').not.toContain('data-pkc-action');

  // ③ 選択が無い間は押せない(▾ の一覧の行も、元の状態どおり押せない)
  const sel = page.locator('[data-pkc-action="copy-selection-md"]');
  await expect(sel, '選択していないのに「選択範囲をコピー」が押せる').toBeDisabled();
  await clickReal(page, COPY_MENU);
  await expect(
    page.locator('[data-pkc-region="context-menu"] button', { hasText: '選択範囲をコピー' }),
    '選択していないのに一覧の「選択範囲をコピー」が押せる',
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="context-menu"]')).toHaveCount(0);

  // ④ 本物の選択を作ると活性になり、押すと**原文**が入る(描画テキストではない)
  await page.evaluate(() => {
    const p = document.querySelector('[data-pkc-field="detail-body"] p');
    const r = document.createRange();
    r.selectNodeContents(p!);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  });
  await expect(sel, 'selectionchange で活性にならない(選択しても押せない)').toBeEnabled({
    timeout: 10_000,
  });
  await copyViaMenu(page, '選択範囲をコピー');
  const picked = await page.evaluate(() => navigator.clipboard.readText());
  // ⚠ **原文**であること ── 描画テキストなら「強い段落」になる。記号が残るのが正しい
  expect(picked, '選択範囲が原文ではなく描画テキストで入っている').toContain('**強い**');
  // ⚠ frontmatter の行ずれが無いこと ── 補正を落とすと 3 行ずれて別の行が入る
  expect(picked, 'frontmatter の行数だけずれた別の行が入っている').not.toContain('align: left');
  expect(picked, '選択していない次の段落まで入っている').not.toContain('次の段落');

  /**
   * 🔴 **通常のノートの上部の操作は、5 つの幅すべてで 1 段(44px 以下)**(#2177 段 0。標準書 §4)。⚠ 既存の道中の続き(新しく起動しない)。
   *   どの幅でも、コピーは「コピー ▾」(スマホは「その他」→「コピー…」)から届き、原文が入る。
   *   PC・タブレットのバーは 編集 / ノート内を探す / コピー ▾ / 表示 ▾ / その他 の 5 つ、スマホは「編集」だけ(残りは「その他」の一覧)。
   * ⚠ 戻れるノートが無い(このノート 1 件だけ)ので、スマホ幅へ縮めても一覧のページへは移らない ── そのことを先に確かめる。
   */
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  // ⚠ 起動時のお知らせはスマホ幅で上の行に重なる ── user と同じに閉じてから幅を変える
  await dismissAnnounce(page);
  await expect(page.locator('[data-pkc-action="nav-back"]').first(), '戻れるノートが在る(スマホ幅で一覧へ移る前提になる)').toBeDisabled();
  for (const width of [1920, 1280, 950, 720, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const chrome = await expectReadChrome(page, width, 'note');
    expect(chrome.barActions, `${String(width)}px: 閲覧のバーの並びが違う`).toEqual(
      width > 720 ? ['start-edit', 'find-in-note', 'open-copy-menu', 'open-view-menu', 'open-note-menu'] : ['start-edit'],
    );
    await copyViaMenu(page, 'Markdown をコピー', width <= 720);
    expect(await page.evaluate(() => navigator.clipboard.readText()), `${String(width)}px: 原文が入らない`).toContain('**強い**段落');
  }
  // 🔴 スマホ(390px): 上部のバーの主のボタン(鉛筆のアイコン)で編集が始まり、取り消すと同じボタンへフォーカスが戻る
  const editBtn = page.locator('[data-pkc-region="phone-bar"] [data-pkc-action="start-edit"]');
  await expect(editBtn, 'スマホの主のボタンに名前が無い').toHaveAttribute('aria-label', 'ノートを編集する');
  await clickReal(page, editBtn);
  await expect(page.locator('[data-pkc-field="editor-body"]'), 'スマホの「編集」で編集が始まらない').toBeVisible();
  /**
   * 🔴 **編集画面の操作のバーと書式バーも、5 つの幅すべてで上限に収まる**(#2177 段 1。標準書 §4.1)。⚠ 既存の道中の続き(新しく起動しない)。
   *   編集のまま幅を変える ── 編集の操作のバーは版面に合わせて置き直され(上部のバー ⇄ 題名の下)、「保存」の 2 字はどの幅でも見え、
   *   書式バーは 1 段のまま、入り切らない物は「その他」へ回る(狭いほど多く回る)。
   */
  const tuckedAt: Record<number, number> = {};
  for (const width of [390, 720, 950, 1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    tuckedAt[width] = (await expectEditChrome(page, width)).tucked;
  }
  expect(tuckedAt[390]!, '390px で書式バーから「その他」へ何も回っていない(1 段に収める仕組みが動いていない)').toBeGreaterThan(0);
  expect(tuckedAt[1920], '1920px で書式バーの物を「その他」へ回している').toBe(0);
  expect(tuckedAt[390]!, '狭いほど多く回る').toBeGreaterThanOrEqual(tuckedAt[720]!);
  // 390px で「その他」を開くと、回した書式が一覧の先頭に並び、押すと効く(行き止まりにしない)
  await page.setViewportSize({ width: 390, height: 800 });
  await expectEditChrome(page, 390);
  await clickReal(page, '[data-pkc-split-main] [data-pkc-region="format-bar"] > [data-pkc-action="open-format-more"]');
  const firstTucked = page.locator('[data-pkc-region="context-menu"] [data-pkc-group="tucked"] [data-pkc-action]').first();
  await expect(firstTucked, '「その他」の一覧の先頭に回した書式が無い').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="context-menu"]')).toHaveCount(0);
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  await expect(page.locator('[data-pkc-field="editor-body"]')).toHaveCount(0);
  await expect(editBtn, '取り消したあと、フォーカスが「編集」へ戻らない').toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });

  expect(errors).toEqual([]);
});

/**
 * 🔴 **ノートの参照をコピーする**(#427 段①)。
 *
 * 🔴 **unit では届かない層**:`navigator.clipboard` は happy-dom では差し替え物なので、
 *   「**本当にクリップボードへ入ったか**」は実ブラウザでしか見えない。
 *   そして**貼って押すと本当にそのノートが開くか**は、記法の読み手まで通す必要がある。
 */
test('🔴 参照をコピーして別のノートに貼ると、押してそのノートへ移れる (#427)', async ({
  page,
  context,
}) => {
  const errors = collectPageErrors(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await gotoApp(page);

  // ① リンク先のノートを作る
  await createEntry(page, 'text');
  const title = page.locator('[data-pkc-field="editor-title"]');
  if (await title.count()) await title.fill('先週の議事録');
  await page.locator('[data-pkc-field="editor-body"]').fill('先週の中身\n');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  // ② その参照をコピー(#427 段① で足した口)
  await copyAndWait(page, 'copy-entry-ref');
  const ref = await page.evaluate(() => navigator.clipboard.readText());
  expect(ref, '貼れる 1 行になっていない').toMatch(/^\[先週の議事録\]\(entry:.+\)$/);

  // ②' 🔴 同じノートの「リンクをコピー」(2026-10-11)── ブラウザやメールに貼る形。参照とは別の物
  await copyAndWait(page, 'copy-entry-link');
  const permalink = await page.evaluate(() => navigator.clipboard.readText());
  expect(permalink, 'ブラウザに貼れるリンクになっていない').toMatch(/#pkc\?container=[^&]+&entry=[^&]+$/);
  expect(permalink, '参照(entry:)がコピーされている').not.toContain('](entry:');
  // 🔴 一言が「どこで開けるか / 別の人には渡せないこと」まで言う(依頼 の字の更新)
  await expect(
    page.locator('[data-pkc-region="status"]'),
    'リンクをコピーした一言が、開ける範囲を言っていない',
  ).toContainText('この PKC を使っている自分のブラウザで開けます', { timeout: 5000 });

  // ③ 別のノートに貼る
  await createEntry(page, 'text');
  const t2 = page.locator('[data-pkc-field="editor-title"]');
  if (await t2.count()) await t2.fill('今週の会議');
  await page.locator('[data-pkc-field="editor-body"]').fill(`続き: ${ref}\n`);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  /**
   * ④ 🔴 **押すとそのノートが開く** ── ここまで通して初めて
   *   「リンクを張れた」と言える(貼れる形になっただけでは足りない)。
   */
  const link = page.locator('[data-pkc-field="detail-body"] a', { hasText: '先週の議事録' });
  await expect(link, '貼ったものがリンクになっていない').toHaveCount(1);
  await link.click();
  await expect(
    page.locator('[data-pkc-field="detail-body"]'),
    '押しても相手のノートが開かない',
  ).toContainText('先週の中身', { timeout: 15_000 });

  /**
   * ⑤ 🔴 **コピーしたリンクを開くと、同じノートが開く**(2026-10-11)。いま居るのは「先週」なので、
   *   いったん別のノート(今週)へ移ってから、アドレスの断片にリンクを入れる(貼って開くのと同じ入口)。
   */
  await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: '今週の会議' }).first().click();
  await expect(page.locator('[data-pkc-field="detail-body"]'), '前提: 今週のノートに移れていない').toContainText(
    '続き:',
    { timeout: 15_000 },
  );
  await page.evaluate((u) => {
    window.location.hash = new URL(u).hash;
  }, permalink);
  await expect(
    page.locator('[data-pkc-field="detail-body"]'),
    'リンクを開いても同じノートが開かない',
  ).toContainText('先週の中身', { timeout: 15_000 });

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **構成をコピー**(#429 段①)。
 *
 * 🔴 **unit では届かない層**:`navigator.clipboard` は happy-dom では差し替え物
 *   なので、「**本当にクリップボードへ入ったか**」は実ブラウザでしか見えない。
 */
test('🔴 構成をコピーすると、貼れる 1 枚が本当に入る (#429)', async ({ page, context }) => {
  const errors = collectPageErrors(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await gotoApp(page);

  /**
   * 🔴 **押し口は「設定の面」ではなく「右の列」である**(2026-09-21 に直した)。
   *
   * ⚠ `export-structure` は **#1017 段④a(`b19e52f`)で右の列へ引っ越した**のに、
   *   この spec は**設定の面へ移って押す**古い動線のままだった ── つまり
   *   引っ越した日から **`export-structure: 押し所が画面に無い` で落ち続けていた**
   *   (CLAUDE.md「口を割ったら、その口の名前を書いている所を全部 grep する」)。
   *
   * 🔑 右の列は「**何も選んでいない = コレクションを選んでいる**」ときに出る。
   *   ⚠ ノートを作ると必ずそれが選ばれるので、**2 件作って両方に印を付け、
   *   「選択を解除」で外す**(それが画面に在る唯一の外し方である ── 印が
   *   2 件以上のときだけ出る帯)。
   */
  await page.setViewportSize({ width: 1280, height: 800 });
  // ① ノートを 2 件作る(空だと断られる ── それは別の検査)
  await createEntry(page, 'text');
  const title = page.locator('[data-pkc-field="editor-title"]');
  if (await title.count()) await title.fill('会議メモ');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  // ② 2 件に印を付けて「選択を解除」── これで右の列がコレクションの面になる
  await gotoCollectionPane(page);
  await copyAndWait(page, 'export-structure');

  // ③ 🔴 **貼れる 1 枚**が入っている ── 木 + コマンドの書き方の両方
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text, '題名が入っていない').toContain('会議メモ');
  expect(text, 'コマンドの書き方が入っていない').toContain('mv ');
  expect(text, 'mkdir の説明が入っていない').toContain('mkdir ');
  expect(text, 'rename の説明が入っていない').toContain('rename ');
  /**
   * ⚠ **lid の字種を決め打ちしない**(1 稿目はハイフンを許さず落ちた ──
   *   実物は `mta73ihn-0001` の形)。🔑 見たいのは
   *   「**題名の左に、空白 2 つで区切られた識別子が在る**」ことだけである。
   */
  expect(text, 'lid が入っていない(mv が書けない)').toMatch(/\n\S{6,}\s{2}会議メモ/);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
