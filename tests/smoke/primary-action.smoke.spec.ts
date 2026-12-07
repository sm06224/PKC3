import { test, expect } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, useSplitEditor, transitionsSettled } from './helpers';

// ⚠ 既定は live ── この test は**読む面**の主(「編集」)を見るので、
//    保存して読む面へ戻れる split で組む(live の顔は unit と別の spec が守る)。
test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

/**
 * 🔴 **その面の「主の操作」だけ、地と字が反転して見える**(#722 P2-10。
 * user 裁定 2026-09-06 = 案 A)。
 *
 * ⚠ **unit では原理的に届かない** ── happy-dom は CSS を組まないので、印
 * (`data-pkc-variant=primary`)が付いているかしか見られない。**本当に濃く見えるか**は
 * ここでしか分からない。⚠ しかも規則は**詳細度で外れやすい**
 * (`button:hover:not(:disabled)` は `button[data-pkc-variant=primary]` より強い)ので、
 * **乗せたときも濃いまま**を見る。
 *
 * 観測点は 3 つ:
 * ① 主のボタンの地が、**普通のボタンの字の色**と同じ(= 対を入れ替えている)
 * ② 主のボタンの字が、**普通のボタンの地の色**と同じ
 * ③ 🔴 **乗せても濃いまま**(詳細度の罠を落とす)
 * ⚠ 空振り防止:同じ面の普通のボタンの地と**違う**ことを見る(同じなら反転していない)。
 */
test('🔴 主の操作だけテーマのアクセント色で見える (#722 P2-10 → #1982 段 1)', async ({ page }) => {
  const errors = collectPageErrors(page);
  // 🔴 動きを 0 にして測る(#1982 段 1)── 標準のボタンは地を 120ms かけて変える(`--dur-fast`)ので、
  //   乗せた直後の computed が途中の値になる。reduced-motion では `--dur-fast` が 0 になる(`tokens.css`)。
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  // 🔴 日付つきのノートにする(情報ペインの「日付を外す」を出すため)。前書きの `date:` が日付になる
  await page.locator('[data-pkc-field="editor-body"]').fill('---\ndate: 2026-11-21\n---\n本文です。\n');
  /**
   * 🔴 **編集中の書式バーのボタンも、字のあるボタンは地と枠を持つ**(#1982 ①の見直し)── 帯の規則が上書きしていない。
   * ⚠ 鼠を退かしてから測る(hover の地を読まない)。
   */
  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const restOf = async (sel: string): Promise<{ bg: string; w: string; bc: string }> =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      if (el === null) throw new Error(`前提が崩れている: ${s} が無い`);
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, w: cs.borderTopWidth, bc: cs.borderTopColor };
    }, sel);
  const clear = /, 0\)$|^transparent$/;
  // 🔴 #2177 段 1: 書式バーのボタンはアイコンだけ(Tier 2)── 静止では地も枠も持たない(主の「保存」だけが目立つ。標準書 §5)
  const fmt = await restOf('[data-pkc-region="format-bar"] button[data-pkc-icon-only][data-pkc-format="bold"]');
  expect(fmt.bg, `書式バーのアイコンのボタンに静止の地がある(${fmt.bg})`).toMatch(clear);
  expect(fmt.bc, `書式バーのアイコンのボタンに静止の枠がある(${fmt.bc})`).toMatch(clear);
  const save = await restOf('[data-pkc-bar="edit"] [data-pkc-action="commit-edit"]');
  expect(save.bg, `編集の主の「保存」に塗りが無い(${save.bg})`).not.toMatch(clear);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  /**
   * 🔴 **鼠を退かしてから測る**(変異試験 M5 が SURVIVED で教えた)。
   * ⚠ `clickReal` の直後は**押した場所に鼠が残る**ので、帯が描き直されると
   *   新しい「編集」が**乗せられた状態**で出る ── そこで測ると、
   *   `:hover` の規則が当たった値を「素の見え方」として読んでしまう。
   *   実際、素の規則から `color` を消す変異が**smoke を素通りした**
   *   (hover 側の `color` に救われていた ── CLAUDE.md §1「救い手が変わっただけ」)。
   */
  await page.mouse.move(0, 0);
  /**
   * ⚠ **2 フレーム待ってから測る**(#1982 段 1、フル smoke で 2 回に 1 回赤)── reduced-motion でも遷移は
   *   0.01ms 残る(`app.css` 末尾)ので、鼠を退かした同じフレームで読むと、乗せた色から戻る**途中の色**
   *   (Chromium は遷移の途中を `oklab(…)` で返す)が出る。フレームが進めば遷移は終わっている。
   */
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

  const paint = async (sel: string): Promise<{ bg: string; fg: string }> =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      if (el === null) throw new Error(`前提が崩れている: ${s} が無い`);
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, fg: cs.color };
    }, sel);

  // 読む面の主 =「編集」
  const primary = await paint('[data-pkc-region="detail"] button[data-pkc-variant=primary]');
  // 同じ面の普通のボタン(閲覧のバーの「コピー ▾」。アイコンだけのボタン)
  const plain = await paint('[data-pkc-bar="read"] > button[data-pkc-action="open-copy-menu"]');

  // ⚠ 空振り防止 ── 普通のボタンと同じ地なら、主として区別されていない
  expect(primary.bg, `主のボタンの地が普通のボタンと同じ(${primary.bg})── 区別されていない`).not.toBe(
    plain.bg,
  );
  /**
   * 🔴 **閲覧のバーで塗られているのは主の「編集」だけ**(#2177 段 0。標準書 `docs/development/ui-toolbar-menu-standard-2026-12.md` §5 ── Tier 2・3 のアイコンは地も枠も持たない)。
   *   アイコンだけのボタンは静止では透明(`data-pkc-icon-only` の型)で、乗せたときだけ薄い地が出る(下の ④ で測る)。
   * ⚠ 字のあるボタン(標準の型)が地と枠を持つこと(#1982 ①「字と見分けがつく」)は、上の書式バーと、すぐ下の「日付を外す」で測っている。
   *   閲覧のバーには、主の「編集」のほかに字を見せる標準のボタンが無くなった(「Markdown をコピー」は「コピー ▾」の一覧の中)。
   */
  const edge = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('[data-pkc-bar="read"] > button[data-pkc-action="open-copy-menu"]')!);
    return { w: cs.borderTopWidth, color: cs.borderTopColor };
  });
  expect(plain.bg, `アイコンだけのボタンが静止で地を持っている(${plain.bg})── 主の「編集」が埋もれる`).toMatch(clear);
  expect(edge.color, `アイコンだけのボタンが静止で枠を見せている(${edge.color})`).toMatch(clear);
  // 枠の太さは標準と同じ(乗せても大きさが変わらない)
  expect(edge.w, 'アイコンだけのボタンの枠の太さが標準と違う(乗せたときに大きさが動く)').toBe('1px');
  // 🔴 情報ペインの「日付を外す」は操作なので標準のボタン(地と枠を持つ)。⚠ 値の札(日付そのもの)とは別
  const clearDate = await restOf('[data-pkc-region="inspector"] [data-pkc-action="clear-entry-date"]');
  expect(clearDate.bg, `「日付を外す」の地が透明(${clearDate.bg})`).not.toMatch(clear);
  expect(clearDate.w, '「日付を外す」に枠が無い').toBe('1px');
  expect(clearDate.bc, `「日付を外す」の枠が透明(${clearDate.bc})`).not.toMatch(clear);
  /**
   * ① 🔴 **主の地 = テーマの `--accent`、字 = `--accent-fg`**(#1982 段 1。旧い「`--fg` 反転」から改めた)。
   * ⚠ 期待値は**値を書かず、同じ変数を実ブラウザで解決させて**取る(テーマを変えても追従する)。
   *   空の `div` に `background: var(--accent)` を当てて computed を読む ── 解決後の表記が揃う。
   */
  const resolved = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--accent)';
    probe.style.color = 'var(--accent-fg)';
    document.body.append(probe);
    const cs = getComputedStyle(probe);
    const out = { bg: cs.backgroundColor, fg: cs.color };
    probe.remove();
    return out;
  });
  expect(primary.bg, `主の地が --accent でない(主 ${primary.bg} / --accent ${resolved.bg})`).toBe(resolved.bg);
  expect(primary.fg, `主の字が --accent-fg でない(主 ${primary.fg} / --accent-fg ${resolved.fg})`).toBe(resolved.fg);

  /**
   * ① 🔴 **右の列に見えているボタンは、ちょうど 4 つ**(#1982 段 1。user 裁定 = 決定 3)。
   * ⚠ 隠した元のボタン(`inspector-more-source` / `inspector-export-source`)は数えない ── 画面で見えるものだけ。
   */
  const visibleActions = await page
    .locator('[data-pkc-region="inspector"] [data-pkc-field="inspector-actions"] button[data-pkc-action]')
    .evaluateAll((els) =>
      els
        .filter((el) => (el as HTMLElement).getClientRects().length > 0)
        .map((el) => el.getAttribute('data-pkc-action')),
    );
  expect(visibleActions, '右の列に見えているボタンが「編集 / リンクをコピー / 別のウィンドウ / その他」の 4 つでない').toEqual([
    'start-edit',
    'copy-entry-link',
    'open-note-window',
    'open-inspector-more',
  ]);
  // 🔴 中央の主は残る。右の「編集」は標準の型(主は 1 画面に 1 つ)
  expect(
    await page
      .locator('[data-pkc-region="inspector"] [data-pkc-action="start-edit"]')
      .getAttribute('data-pkc-variant'),
    '右の列の「編集」が主になっている(主は中央の 1 つだけ)',
  ).toBeNull();

  /**
   * ③ 🔴 **一覧の主も濃い**(着地前レビュー・実装 3)。
   * ⚠ 印の**個数**だけ数えていると、規則を `[data-pkc-field='detail-toolbar']` で
   *   包む変異(詳細度の喧嘩に確実に勝つ、ありそうな直し方)で
   *   **「+ ノート」だけ黙って死ぬ**のに全部緑になる ── 面ごとに**色を測る**。
   */
  const sideP = await paint('[data-pkc-region="sidebar"] button[data-pkc-variant=primary]');
  const sidePlain = await paint('[data-pkc-field="open-today"]');
  expect(sideP.bg, `一覧の主が --accent でない(${sideP.bg} / --accent ${resolved.bg})`).toBe(resolved.bg);
  expect(sideP.fg, `一覧の主の字が --accent-fg でない(${sideP.fg} / --accent-fg ${resolved.fg})`).toBe(resolved.fg);
  expect(sideP.bg, `一覧の主が普通のボタンと同じ地(${sideP.bg} / ${sidePlain.bg})`).not.toBe(sidePlain.bg);

  // ④ 🔴 乗せても濃いまま(`button:hover` のほうが詳細度が高い ── 書き足さないと外れる)
  const primDetail = page.locator('[data-pkc-region="detail"] button[data-pkc-variant=primary]');
  const plainDetail = page.locator('[data-pkc-bar="read"] > button[data-pkc-action="open-copy-menu"]');
  // ⚠ 地は `--dur-fast` で遷移する(#1982 段 1)── 乗せた直後の途中の色を読まない
  await primDetail.hover();
  await transitionsSettled(primDetail);
  const hovered = await paint('[data-pkc-region="detail"] button[data-pkc-variant=primary]');
  // 🔴 乗せると少し暗くなる(85% の --accent + 15% の --fg)。⚠ **普通のボタンの乗せた色へ戻っていない**ことを見る
  await plainDetail.hover();
  await transitionsSettled(plainDetail);
  const plainHover = await paint('[data-pkc-bar="read"] > button[data-pkc-action="open-copy-menu"]');
  // 🔴 アイコンだけのボタンも、乗せれば薄い地が出る(押せる物だと分かる手応え)
  expect(plainHover.bg, `アイコンだけのボタンに乗せても地が出ない(${plainHover.bg})`).not.toMatch(clear);
  await page.locator('[data-pkc-region="detail"] button[data-pkc-variant=primary]').hover();
  expect(hovered.bg, `乗せたら地が普通のボタンの乗せた色へ戻った(${hovered.bg})`).not.toBe(plainHover.bg);
  expect(hovered.bg, `乗せても主の地が変わらない(${hovered.bg})── 乗せた手応えが無い`).not.toBe(primary.bg);
  // ⚠ **字も見る**(着地前レビュー・実装 2)── 地だけ見ていると、帯の hover が当てる
  //    `--accent-dim-fg` が残って**濃い地に濃い字**になる変異が生き延びる
  expect(hovered.fg, `乗せたら字の色が変わった(${hovered.fg})── 濃い地に濃い字になる`).toBe(
    primary.fg,
  );

  /**
   * ⑤ 🔴 **マウスで押したら、乗せているときと違う濃さになる**(着地前レビュー・動線 6)。
   * ⚠ 押している間は `:hover` も同時に当たるので、`:active` の詳細度が低いと
   *   **`:hover` の値が出続ける** ── 主のボタンだけ「押した手応え」が返らない
   *   (普通のボタンは `--accent-dim` に変わるのに)。
   * 🔑 観測点は `opacity`(この 2 状態はそこだけが違う)。
   */
  const opacityNow = async (): Promise<string> =>
    page.evaluate(() => {
      const el = document.querySelector('[data-pkc-region="detail"] button[data-pkc-variant=primary]');
      if (el === null) throw new Error('前提が崩れている: 主のボタンが無い');
      // 🔴 #1982 段 1: 手応えは不透明度ではなく**地の混ぜ具合**(--accent に --fg を 15% / 30%)で出す
      return getComputedStyle(el).backgroundColor;
    });
  const primBox = (await page
    .locator('[data-pkc-region="detail"] button[data-pkc-variant=primary]')
    .boundingBox())!;
  const primBtn = page.locator('[data-pkc-region="detail"] button[data-pkc-variant=primary]');
  await page.mouse.move(primBox.x + primBox.width / 2, primBox.y + primBox.height / 2);
  // ⚠ 地は `--dur-fast` で遷移する(#1982 段 1)── 乗せた・押した直後の途中の色を読まない
  await transitionsSettled(primBtn);
  const onHover = await opacityNow();
  await page.mouse.down();
  await transitionsSettled(primBtn);
  const onPress = await opacityNow();
  // ⚠ **押した場所から離してから放す** ── 同じ所で放すと「押した」ことになり、
  //    編集へ入ってしまう(1 稿目でそう外して、次の段の前提が崩れた)
  await page.mouse.move(0, 0);
  await page.mouse.up();
  // ⚠ 空振り防止 ── 乗せた状態が素(1)のままなら、この比較は何も見ていない
  expect(onHover, `乗せても何も変わっていない(地 ${onHover})`).not.toBe(primary.bg);
  expect(onPress, `押しても乗せているときと同じ(地 ${onPress})── 手応えが返らない`).not.toBe(
    onHover,
  );

  /**
   * ⑥ 🔴 **焦点を当てても濃いまま**(着地前レビュー・実装 7)。
   * ⚠ 帯の `:focus-visible` は(0,3,1)なので、印つきの規則を書かないと
   *   **`Tab` で触った瞬間に段が消える** ── 鍵で操作する人が主の操作を見失う。
   */
  await page.mouse.move(0, 0);
  /**
   * ⚠ **鍵で移る**(変異試験 N3 が SURVIVED で教えた)── `.focus()` を呼んだだけでは
   *   `:focus-visible` に当たらない(ブラウザは「鍵で移ったか」で決める)。
   *   🔑 隣のボタンへ焦点を置いて **`Shift+Tab`** で戻る = 本物の鍵の移動にする。
   */
  await page.locator('[data-pkc-bar="read"] > button[data-pkc-action="find-in-note"]').focus();
  await page.keyboard.press('Shift+Tab');
  /**
   * ⚠ **空振り防止**(変異試験 N3 が SURVIVED で教えた)── `.focus()` を呼んだだけでは
   *   `:focus-visible` に**当たらないことがある**(ブラウザは「鍵で移ったか」で決める)。
   *   当たっていなければ、この段は**素の見え方をもう一度測っているだけ**である。
   */
  const focusVisible = await page.evaluate(() => {
    const el = document.querySelector('[data-pkc-region="detail"] button[data-pkc-variant=primary]');
    return el !== null && el.matches(':focus-visible');
  });
  expect(focusVisible, '焦点の輪が出ていない ── :focus-visible を 1 度も見ていない').toBe(true);
  // ⚠ 直前の「押した」地は `--dur-fast` で戻る途中のことがある(3 回に 1 回、混ぜた色を読んで落ちた)── 遷移が終わってから読む
  await transitionsSettled(primBtn);
  const focused = await paint('[data-pkc-region="detail"] button[data-pkc-variant=primary]');
  expect(focused.bg, `焦点を当てたら地が変わった(${focused.bg})`).toBe(primary.bg);
  expect(focused.fg, `焦点を当てたら字の色が変わった(${focused.fg})`).toBe(primary.fg);

  /**
   * 🔴 **1 面に 1 つだけ**。⚠ 左の列の「+ ノート」と中央で **2 つ**が上限
   * (面が別なら別々に 1 つずつ)。
   */
  const counts = await page.evaluate(() =>
    ['sidebar', 'detail', 'append', 'inspector'].map((r) => ({
      r,
      n: document.querySelectorAll(`[data-pkc-region="${r}"] button[data-pkc-variant=primary]`).length,
    })),
  );
  for (const { r, n } of counts) {
    expect(n, `面 ${r} に主の操作が ${n} 個ある(1 つを超えると段が消える)`).toBeLessThanOrEqual(1);
  }
  // 🔑 #2170 段 1: 追記欄のカードは独立した面で、主は円形の送信 1 つ(`append-entry`)── 3 面に 1 つずつ
  expect(
    counts.filter((c) => c.n === 1).map((c) => c.r).sort(),
    '主の操作が出ている面が想定と違う',
  ).toEqual(['append', 'detail', 'sidebar']);
  expect(
    await page.locator('[data-pkc-region="append"] button[data-pkc-variant=primary]').getAttribute('data-pkc-action'),
    '追記欄の主が円形の送信でない',
  ).toBe('append-entry');

  /**
   * ⑦ 🔴 **編集中は「+ ノート」が濃くなくなる**(着地前レビュー・動線 1)。
   * ⚠ `CREATE_ENTRY` は編集中を**黙って捨てる**ので、押しても 1 ドットも動かない
   *   ── そこを画面でいちばん濃くすると、「濃い = 次に押す物」が嘘になる。
   */
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="start-edit"]');
  await expect(
    page.locator('[data-pkc-region="detail"] [data-pkc-action="commit-edit"]'),
    '編集の帯が出ていない(前提が崩れている)',
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        page.locator('[data-pkc-region="sidebar"] button[data-pkc-variant=primary]').count(),
      { timeout: 5000 },
    )
    .toBe(0);
  // ⚠ 対照群 ── 中央の「保存」は濃い(そちらまで消えていたら判定になっていない)
  expect(
    await page.locator('[data-pkc-region="detail"] button[data-pkc-variant=primary]').count(),
    '編集中に中央の主まで消えた',
  ).toBe(1);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **編集中の「+ ノート」は薄くなり、鍵で撃つと理由が出る**(#761)。
 *
 * ⚠ **unit では届かない 2 つ**をここで見る:
 * ① **`disabled` に CSS が本当に効くか** ── happy-dom は CSS を組まないので、
 *    属性が付いていることしか見られない。薄さの出どころは `app.css` の
 *    `button:disabled { opacity: .45 }` **1 本だけ**である。
 *    ⚠ 🔴 **註記を直した**(2026-09-08、着地前レビュー)── 直す前ここには
 *    「主の印(`button[data-pkc-variant=primary]`)を外し忘れると濃いままになる /
 *    その対が効いているかはここでしか分からない」と書いてあったが、**嘘だった**:
 *    `[data-pkc-variant=primary]` は `background` / `color` / `border-color` しか書かず、
 *    `opacity` を書く 2 本は `:hover:not(:disabled)` と `:active:not(:disabled)` で
 *    **`:disabled` には当たらない**。つまり `setPrimary` を落としても薄さは 0.45 の
 *    まま = この検査は通る。**対が効いていることは unit が見ている**
 *    (`primary-action.test.ts`「編集中は、左の列の『+ ノート』が濃くなくなる」)。
 *    🔑 CLAUDE.md「『これが無いと壊れる』と書く前に、外して壊れるのを見る」。
 *    ⚠ そのうえで**印そのものも 1 行見る**(下)── 薄さとは別の主張である
 * ② **本物の鍵**で撃ったときに、画面へ理由の 1 行が出るか
 *
 * ⚠ 空振り防止:**読んでいる間は薄くない**ことを先に測る(いつも薄いなら何も見ていない)。
 */
test('🔴 編集中は「+ ノート」が薄くなり、鍵で撃つと理由が出る (#761)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  // 🔴 日付つきのノートにする(情報ペインの「日付を外す」を出すため)。前書きの `date:` が日付になる
  await page.locator('[data-pkc-field="editor-body"]').fill('---\ndate: 2026-11-21\n---\n本文です。\n');
  /**
   * 🔴 **編集中の書式バーのボタンも、字のあるボタンは地と枠を持つ**(#1982 ①の見直し)── 帯の規則が上書きしていない。
   * ⚠ 鼠を退かしてから測る(hover の地を読まない)。
   */
  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const restOf = async (sel: string): Promise<{ bg: string; w: string; bc: string }> =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      if (el === null) throw new Error(`前提が崩れている: ${s} が無い`);
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, w: cs.borderTopWidth, bc: cs.borderTopColor };
    }, sel);
  const clear = /, 0\)$|^transparent$/;
  // 🔴 #2177 段 1: 書式バーのボタンはアイコンだけ(Tier 2)── 静止では地も枠も持たない(主の「保存」だけが目立つ。標準書 §5)
  const fmt = await restOf('[data-pkc-region="format-bar"] button[data-pkc-icon-only][data-pkc-format="bold"]');
  expect(fmt.bg, `書式バーのアイコンのボタンに静止の地がある(${fmt.bg})`).toMatch(clear);
  expect(fmt.bc, `書式バーのアイコンのボタンに静止の枠がある(${fmt.bc})`).toMatch(clear);
  const save = await restOf('[data-pkc-bar="edit"] [data-pkc-action="commit-edit"]');
  expect(save.bg, `編集の主の「保存」に塗りが無い(${save.bg})`).not.toMatch(clear);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await page.mouse.move(0, 0);

  const create = page.locator('[data-pkc-field="create-run"]');
  const look = async (): Promise<{ opacity: number; disabled: boolean }> =>
    create.evaluate((el) => ({
      opacity: Number(getComputedStyle(el).opacity),
      disabled: (el as HTMLButtonElement).disabled,
    }));

  // ── ⚠ 前提(空振り防止)── 読んでいる間は押せて、薄くない
  const before = await look();
  expect(before.disabled, '読んでいるのに押せない').toBe(false);
  expect(before.opacity, '読んでいるのに薄い(いつも薄いなら何も見ていない)').toBeGreaterThan(0.9);

  // ── ① 編集に入ると薄くなる
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="start-edit"]');
  await page.mouse.move(0, 0);
  await expect
    .poll(async () => (await look()).disabled, { timeout: 10_000 })
    .toBe(true);
  const editing = await look();
  expect(editing.opacity, '編集中なのに薄くなっていない(disabled に CSS が効いていない)').toBeLessThan(
    0.6,
  );
  // ⚠ 薄さとは**別の主張** ── 印を外し忘れても薄さは変わらないので、ここで直に見る
  expect(
    await create.getAttribute('data-pkc-variant'),
    '編集中なのに主の印が残っている(地が反転したままになる)',
  ).toBeNull();

  /*
   * 🔴 **隣の「今日」も薄い**(#791 ①。user 裁定 2026-09-08)。
   * ⚠ ここでしか見えない ── happy-dom は CSS を組まないので `disabled` しか分からない。
   * 🔑 **対照群を同じ息で見る**:同じ帯の「添付」は**編集中でも使える**ので薄くない
   *   ── これが無いと「帯ごと薄くする」実装でも通る。
   */
  // ⚠ **「添付」は `data-pkc-field` を持たない**(`data-pkc-action` のみ)── 1 稿目は
  //    field で引いて **30 秒待って落ちた**。引き方は面ごとに確かめる
  const opacityOf = async (sel: string): Promise<number> =>
    page.locator(sel).evaluate((el) => Number(getComputedStyle(el).opacity));
  expect(
    await opacityOf('[data-pkc-field="open-today"]'),
    '編集中なのに「今日」が薄くなっていない',
  ).toBeLessThan(0.6);
  /**
   * 🔴 **帯のタイルへ絞る**(#1054 段②-2)。⚠ ▼ の合成メニューにも
   *   同じ `data-pkc-action="attach-file"` の複製が在るので(隠れていても
   *   `page.locator` は拾う)、絞らないと strict mode で落ちる。
   */
  expect(
    await opacityOf('[data-pkc-bar-tile][data-pkc-action="attach-file"]'),
    '編集中でも使える「添付」まで薄くなった(帯ごと薄くしている?)',
  ).toBeGreaterThan(0.9);

  /**
   * ── ② 🔴 **本物の鍵**で撃つと、画面の下に理由が 1 行出る。
   *
   * ⚠ **先に焦点を打つ欄から外す** ── 本文を打っている最中は、**その手前に
   *   もっと古い門が在る**(`typing` の判定:文字を打つ欄に焦点があるときは
   *   全域の鍵を通さない)。⚠ そこは「打っている途中に別のノートへ飛ばない」
   *   ための意図的な門で、#761 が直す所ではない。
   * 🔑 だからこの検査が見るのは「**鍵がボタンまで届いたとき**、黙って無反応に
   *   ならないこと」である ── 焦点が欄の外(左の列を触った後など)なら届く。
   */
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.keyboard.press('Alt+n');
  const status = page.locator('[data-pkc-region="status"]');
  await expect(status, '鍵で撃ったのに理由が出ない').toContainText('編集中は使えません', {
    timeout: 10_000,
  });
  // 🔑 出口も画面に出ている(「使えません」だけだと、どこを押せばよいか分からない)
  await expect(status, '出口(保存 / キャンセル)を言っていない').toContainText('保存');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
