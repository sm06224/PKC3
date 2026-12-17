import { test, expect } from '@playwright/test';
import { BROWSE_TABS } from '../../src/adapter/ui/render/browse';
import {
  answerAppDialog,
  clickReal,
  collectPageErrors,
  createEntry,
  dismissAnnounce,
  expectNoSafeAreaShift,
  expectReachable,
  gotoApp,
  useSplitEditor,
  writesLanded,
  openBrowse,
} from './helpers';

// 2026-08-14(#104 第 2 弾): 既定は live ── この file は全文 textarea
// (editor-body)を入力の道具に使うので、設定で split を明示する。
// 既定(live)の顔は live-editor.smoke.spec.ts が守る。
test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

/**
 * P7b 段⑨: **枠が組めている**(設計 doc §1-4)。
 *
 * 🔴 「CSS が読み込まれた」で止めない ── 読み込まれていてもレイアウトが崩れて
 * いれば同じことである。ここが見るのは**位置関係**:
 * サイドバーと本文が横に並ぶ / かんばんの列が横に並ぶ / 面が重なっていない。
 *
 * ⚠ 段⑨ 以前の実際の姿は「サイドバーが本文の**上に**縦に流れ、かんばんの列が
 * **縦に積まれる**」だった ── どちらもこの spec が落とす形である。
 */
test('🔴 枠が組めている(3 列 / 重なりなし)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  // ① サイドバーと本文が**横に並ぶ**(縦に流れていない)
  const sidebar = await page.locator('[data-pkc-region="sidebar"]').boundingBox();
  const detail = await page.locator('[data-pkc-region="detail"]').boundingBox();
  expect(sidebar, 'サイドバーが画面に無い').not.toBeNull();
  expect(detail, '本文が画面に無い').not.toBeNull();
  expect(sidebar!.width).toBeGreaterThan(0);
  expect(sidebar!.height).toBeGreaterThan(0);
  // 右端が本文の左端を越えない = 重なっていない
  expect(sidebar!.x + sidebar!.width).toBeLessThanOrEqual(detail!.x + 1);

  // ② 🔴 **画面いちばん下の常設の帯は無い**(2026-11-23、user 指示「最下段のステータスメッセージが表示されると非常に見にくい上に
  //    消すことも叶わないため邪魔」)。知らせは**消せる浮き札**(一覧のマスの左下に重ねる)で、出ても**配置が 1px も動かない**。
  //    ⚠ 知らせ・エラーの唯一の出口は残っている(浮き札 + システムのメッセージ + 入口のバッジ)── 出たときの契約をここで見る
  const statusRegion = page.locator('[data-pkc-region="status"]');
  expect(await statusRegion.isVisible(), '言うことが無いのに浮き札が出ている').toBe(false);
  // 🔴 shell の行に status の行が無い(grid の行トラックの数 = 区画の行の数で、status の行は入っていない)
  const rowsInfo = await page.evaluate(() => {
    const shell = document.querySelector('[data-pkc-region="shell"]') as HTMLElement;
    const cs = getComputedStyle(shell);
    return {
      tracks: cs.gridTemplateRows.split(' ').length,
      stackArea: getComputedStyle(document.querySelector('[data-pkc-region="status-stack"]')!).gridArea,
    };
  });
  expect(rowsInfo.stackArea, '知らせの入れ物が本文のマスに重なっていない(専用の行を取っている)').toContain('detail');
  expect(rowsInfo.tracks, 'grid に status の行が残っている(区画 8 行 = 本文 1 + 帯 7)').toBeLessThanOrEqual(8);
  /**
   * ⚠ **器ではなく字の所に書く**(#671、2026-09-04)── 浮き札は `status-text` の span と、狭すぎる端末への断り書き(押す口つき)を
   *   子に持つ。器へ `textContent` を書くと**その子が丸ごと消える**。
   */
  const statusText = page.locator('[data-pkc-field="status-text"]');
  const detailBefore = await page.locator('[data-pkc-region="detail"]').boundingBox();
  const docBefore = await page.evaluate(() => ({ sh: document.documentElement.scrollHeight, ih: window.innerHeight }));
  expect(docBefore.sh, '浮き札が無いのに文書が画面より高い').toBeLessThanOrEqual(docBefore.ih);
  await statusRegion.evaluate((el) => ((el as HTMLElement).hidden = false));
  await statusText.evaluate((el) => (el.textContent = '検査用'));
  const status = await statusRegion.boundingBox();
  expect(status, '出しても場所を持たない').not.toBeNull();
  // 🔴 **出ても配置が動かない**(旧い帯は出ると grid が組み替わって本文が縮んだ)
  const detailNow = await page.locator('[data-pkc-region="detail"]').boundingBox();
  expect(detailNow, '浮き札が出て本文の配置が動いた').toEqual(detailBefore);
  const docNow = await page.evaluate(() => ({ sh: document.documentElement.scrollHeight, ih: window.innerHeight, iw: window.innerWidth }));
  expect(docNow.sh, '浮き札が出て文書が画面より高くなった(下に空白 / スクロール)').toBeLessThanOrEqual(docNow.ih);
  // 本文のマスの右下(左の一覧・縦のバーの上には置かない)・画面の下端の内側
  const sideBox = (await page.locator('[data-pkc-region="sidebar"]').boundingBox())!;
  expect(status!.x, '浮き札が左の一覧に重なる').toBeGreaterThanOrEqual(sideBox.x + sideBox.width - 1);
  expect(status!.y + status!.height, '浮き札が画面の外へ出ている').toBeLessThanOrEqual(docNow.ih);
  expect(status!.x, '浮き札が左の縦のバーに重なっている').toBeGreaterThanOrEqual(40);
  // 🔴 × が在り、押すと閉じる(消せない知らせを作らない)
  await clickReal(page, '[data-pkc-region="status"] [data-pkc-field="status-close"]');
  await expect(statusRegion, '× を押しても浮き札が残っている').toBeHidden();
  await statusRegion.evaluate((el) => ((el as HTMLElement).hidden = true));
  await statusText.evaluate((el) => (el.textContent = ''));

  // ③ 面(更新の案内 / 注意)は**既定で場所を取らない**
  //    ⚠ `hidden` が grid item に効かないと、空の箱が行を占めて本文が縮む
  expect(await page.locator('[data-pkc-region="update"]').isVisible()).toBe(false);
  expect(await page.locator('[data-pkc-region="notices"]').isVisible()).toBe(false);

  // ③' 🔴 面が**2 つ同時に出ても重ならない**。
  //    ⚠ ③ は「既定で出ない」しか見ておらず、**両方に同じ grid area を割り当てる
  //    変異が生き残った**(実際に一度そう書いた)── 重なりは「両方出たとき」に
  //    しか観測できない。自然に両方出す(取込の注意 + 待機中の SW)のは高くつくので、
  //    ここでは**強制的に出して位置関係だけ**を見る
  //    ⚠ **お知らせ(P11)も同じ表に足す** ── 帯を 1 つ足すたびに「重なっていない」
  //    の検査対象を増やさないと、新しい帯だけが誰にも見られない
  await page.evaluate(() => {
    for (const name of ['announce', 'update', 'notices']) {
      const el = document.querySelector<HTMLElement>(`[data-pkc-region="${name}"]`);
      if (!el) continue;
      el.hidden = false;
      el.textContent = 'x';
    }
  });
  const ann = (await page.locator('[data-pkc-region="announce"]').boundingBox())!;
  const upd = (await page.locator('[data-pkc-region="update"]').boundingBox())!;
  const noti = (await page.locator('[data-pkc-region="notices"]').boundingBox())!;
  expect(ann.height).toBeGreaterThan(0);
  expect(upd.height).toBeGreaterThan(0);
  expect(noti.height).toBeGreaterThan(0);
  expect(ann.y + ann.height, 'お知らせと更新の案内が重なっている').toBeLessThanOrEqual(upd.y + 1);
  expect(upd.y + upd.height, '更新の案内と注意の面が重なっている').toBeLessThanOrEqual(
    noti.y + 1,
  );
  await page.reload();
  await expect(page.locator('[data-pkc-slot="root"][data-pkc-boot="ready"]')).toBeAttached();

  // ④ サイドバーの行が**覆われていない**(実際にその点に居るのが自分の子孫か)
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const row = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first();
  const box = await row.boundingBox();
  expect(box, '一覧の行が画面に無い').not.toBeNull();
  const covered = await page.evaluate(
    ({ x, y }) => {
      const at = document.elementFromPoint(x, y);
      const row2 = document.querySelector('[data-pkc-region="filer-table"] [data-pkc-entry]');
      return !(at && row2 && (row2 === at || row2.contains(at)));
    },
    { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 },
  );
  expect(covered, '一覧の行が何かに覆われている').toBe(false);

  // ⑤ 🔴 **右の情報ペインが本文の隣に居る**(P8 ── 1 画面で完結)
  const inspector = (await page.locator('[data-pkc-region="inspector"]').boundingBox())!;
  expect(inspector.width, '情報ペインが出ていない').toBeGreaterThan(0);
  expect(detail!.x + detail!.width, '本文と情報ペインが重なっている').toBeLessThanOrEqual(
    inspector.x + 1,
  );

  // ⑥ 🔴 **編集に入っても列が動かない**(以前は本文以外が全部消えていた)
  await clickReal(page, '[data-pkc-action="start-edit"]');
  const inspector2 = (await page.locator('[data-pkc-region="inspector"]').boundingBox())!;
  expect(inspector2.x, '編集に入ると情報ペインが動く').toBe(inspector.x);
  const sidebar2 = (await page.locator('[data-pkc-region="sidebar"]').boundingBox())!;
  expect(sidebar2.width, '編集に入ると一覧が動く').toBe(sidebar!.width);

  // ⑦ 🔴 **編集欄が下まで伸びる**(以前は固定高で下に 280px の死に領域があった)
  const ta = (await page.locator('[data-pkc-field="editor-body"]').boundingBox())!;
  const pane = (await page.locator('[data-pkc-view-pane="detail"]').boundingBox())!;
  const dead = pane.y + pane.height - (ta.y + ta.height);
  expect(dead, `編集欄の下に ${Math.round(dead)}px の死に領域`).toBeLessThan(40);
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  // ⑧ ファイラの表が**列ズレしていない**(単漢字マークの ::before が匿名セルを
  //    作って全ヘッダを 1 列ずらしていた ── 実測で見つけた本物のバグ)
  await openBrowse(page, 'filer');
  const cells = await page
    .locator('[data-pkc-region="filer-table"] tbody tr')
    .first()
    .evaluate((tr) => tr.children.length);
  const heads = await page
    .locator('[data-pkc-region="filer-table"] thead tr')
    .first()
    .evaluate((tr) => tr.children.length);
  expect(cells, '表の列数がヘッダと合っていない').toBe(heads);
});

/**
 * 🔴 **2026-09-02 に主張を書き換えた**(#632 段①)。
 *
 * 直す前の主張は「狭い画面では 3 面を**縦に積む**」だったが、実測(#588)では
 * 480×800 でお知らせを開くと**本文が 18px** になっていた ── 一覧 30vh + 情報 30vh +
 * お知らせ 30vh が先に取るからで、「積む」こと自体が原因だった。
 *
 * 🔑 新しい主張:**1 枚ずつ出す**(一覧 / 本文 / 情報)。
 *   ⚠ 観測点は**同じ**(`boundingBox` と「見えているか」)── 主張だけ変えて、
 *   検出力は落とさない(「直っていない物を直ったことにする」を避ける)。
 * ⚠ そして**行き止まりを作らない**ことまで見る ── 3 ページのどこからでも
 *   帯の ← で戻れる(#609 の型を作らない)。
 */
test('🔴 スマホの幅では 1 枚ずつ出る(一覧 → 本文 → 情報 → 戻る)', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await gotoApp(page);
  // ⚠ スマホの幅ではお知らせが画面いっぱいに出る(user 裁定 2026-09-02)── 先に畳む
  await dismissAnnounce(page);
  const sidebar = page.locator('[data-pkc-region="sidebar"]');
  const center = page.locator('[data-pkc-region="center"]');
  const inspector = page.locator('[data-pkc-region="inspector"]');

  // ① 何も選んでいなければ一覧が全幅の 1 枚
  await expect(sidebar, '一覧が出ていない').toBeVisible();
  await expect(center, '本文が同時に出ている(1 枚ずつではない)').not.toBeVisible();
  await expect(inspector, '情報が同時に出ている').not.toBeVisible();
  expect((await sidebar.boundingBox())!.width, '一覧が全幅を使っていない').toBeGreaterThan(440);

  // ② ノートを作ると本文ページへ進む(進む配線は state から導かれる)
  await createEntry(page, 'text');
  await expect(center, '本文ページへ進んでいない').toBeVisible();
  // ⚠ 作った直後は**編集中** ── そのままでは ← も 情報 も断られる(それが正しい)
  await clickReal(page, '[data-pkc-region="phone-bar"] [data-pkc-action="commit-edit"]');
  await expect(sidebar, '一覧が残っている(本文が狭くなる)').not.toBeVisible();
  const body = (await center.boundingBox())!;
  expect(body.width, '本文が全幅を使っていない').toBeGreaterThan(440);
  // 🔑 #588 の実害の逆側 ── 本文に画面の半分以上が残る
  expect(body.height, '本文の丈が半分も無い(#588 の潰れが戻っている)').toBeGreaterThan(400);

  // ③ 情報は消していない ── 全幅の 1 枚として出す(操作に手が届く)
  await clickReal(page, '[data-pkc-field="phone-info"]');
  await expect(inspector, '情報ページが出ない(書き出す / 履歴 / 削除に届かない)').toBeVisible();
  await expect(center, '本文と情報が重なって出ている').not.toBeVisible();
  // 🔴 帯は情報ページでも残る(残らないと戻る口が無い = 行き止まり)
  await expect(page.locator('[data-pkc-region="phone-bar"]')).toBeVisible();

  // ④ ← で 2 段戻れる
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(center, '情報から本文へ戻れない').toBeVisible();
  await clickReal(page, '[data-pkc-field="phone-back"]');
  await expect(sidebar, '本文から一覧へ戻れない').toBeVisible();
});

/**
 * P10: 🔴 **設定への入口が左の列に在り、押せる大きさがある**。
 *
 * 🔴 上の帯は**撤去した**(user 指示 2026-08-05「UI の上下の帯は不要だと思う。
 * 大して働いていない。設定への導線だけどこかに残す必要がある」)── 載っていたのは
 * 「PKC3」の文字と設定ボタンだけで、現在地を出すはずの区画は**書き手が 1 つも
 * 無かった**(ずっと空)。
 *
 * ⚠ だからここが見るのは 2 つ:**帯が無いこと**と、**設定へ行けること**。
 * 片方だけだと「導線ごと消した」も「帯が残っている」も通ってしまう。
 */
test('🔴 上の帯は無く、設定は左端の縦のバーから押せる', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);
  const m = await page.evaluate(() => {
    // 🔴 2026-11-22(#1982 ③-a-1)から、アプリ全体の操作は左端の縦のバーに居る(左のペインから移った)
    const btn = document.querySelector('[data-pkc-region="rail"] [data-pkc-view="settings"]');
    const r = btn?.getBoundingClientRect();
    // ⚠ 「⋯」(畳んだ物の出口。#1621)はタイルではない ── 広い幅では出ない(幅 0)
    // ⚠ AI ピア連携の LED(#2160 段 2)は使い始めるまで隠れている(`hidden`)── 出ていない物は数えない
    const tiles = [
      ...document.querySelectorAll(
        '[data-pkc-region="collection-bar"] button:not([data-pkc-field="bar-more"]):not([hidden])',
      ),
    ];
    const others = tiles.map((b) => Math.round(b.getBoundingClientRect().height));
    const widths = tiles.map((b) => Math.round(b.getBoundingClientRect().width));
    // 🔴 #1982 ③-a-1 ── 7 個は縦のバーの 1 列に並ぶ(左端が揃う)
    const tops = tiles.map((b) => Math.round(b.getBoundingClientRect().left));
    return {
      hasBrand: document.querySelector('[data-pkc-region="brand"]') !== null,
      inSidebar: btn !== null,
      h: r ? Math.round(r.height) : -1,
      w: r ? Math.round(r.width) : -1,
      heights: [...new Set(others)],
      widths: [...new Set(widths)],
      tileCount: tiles.length,
      tops,
    };
  });
  // ① 帯が無い(撤去の pin ── 戻ってきたら落ちる)
  expect(m.hasBrand, '上の帯が戻っている').toBe(false);
  // ② 設定へ行ける(導線ごと消す変異を落とす)
  expect(m.inSidebar, '設定への導線が左端の縦のバーに無い').toBe(true);
  /**
   * ③ 🔴 **均一な正方形タイル(32px)である**(#1054 段②。上の「40px 以上」を上書き)。
   * ⚠ 直す前は「帯にいた頃の寸法(20px / 11px)を引きずって 1 つだけ細くならない」を
   *   見ていたが、いまは**全部が同じ 32px の正方形**という、より強い形になった。
   */
  expect(m.h, `設定ボタンが 32px でない(${m.h}px)`).toBe(32);
  expect(m.w, `設定ボタンが 32px でない(${m.w}px)`).toBe(32);
  // ④ 隣と**同じ大きさ**(揃っていない 1 個を作らない)
  expect(m.heights, `高さがばらついている: ${JSON.stringify(m.heights)}`).toHaveLength(1);
  expect(m.widths, `幅がばらついている: ${JSON.stringify(m.widths)}`).toHaveLength(1);
  /**
   * ⑤ 🔴 **7 個は「詰め込まれて」同じ行に収まる**(#1054 段②-2、F9。
   *   user 裁定「詰め込みなさい」)。
   * ⚠ 直す前は `collection-app-group` が `flex: 1 0 100%` で**必ず次の行**へ
   *   落ちていたので、7 個は**必ず 2 行**(3 個 + 4 個)になっていた。
   *   250px 前後の列に 32px の正方形タイル 7 個(+ gap 6px = 230px)は
   *   1 行に入る幅がある。
   */
  expect(m.tileCount, '前提が崩れている(10 個そろっていない ── #1982 ③-d でゴミ箱、2026-11-23 でメッセージ、#2160 段 1 で同期の LED が加わった)').toBe(10);
  expect(m.tops, `縦のバーの 1 列に揃っていない(左端): ${JSON.stringify(m.tops)}`).toEqual(
    new Array(10).fill(m.tops[0]),
  );

  /**
   * ⑥ 🔴 **狭い幅でも「1 個だけ」ずれない**(#1054 段②-3。着地前レビューの指摘)。
   * ⚠ ⑤は 1 幅しか見ていない ── #1029 段 B で「集計」だけ 8px ぶら下がったのは
   *   **境目が行の途中に来る幅**だった。🔑 入りきらない幅では**塊ごと**次の行へ
   *   移るはずなので、見るのは「塊の中は同じ段」(3 個 / 4 個それぞれ)である。
   * ⚠ 列の幅は 1100px を境に式が変わる(`app.css` の `@media (max-width: 1100px)`)
   *   ので、その前後と、もっと狭い所を当てる。
   */
  for (const width of [1180, 1100, 1000, 900]) {
    await page.setViewportSize({ width, height: 800 });
    const rects = await page.evaluate(() =>
      // ⚠ 「⋯」(畳んだ物の出口。#1621)はタイルではない
      [
        ...document.querySelectorAll(
          '[data-pkc-region="collection-bar"] button:not([data-pkc-field="bar-more"]):not([hidden])',
        ),
      ].map((b) => {
        const r = b.getBoundingClientRect();
        // ⚠ #1982 ③-a-1 から縦のバーの 1 列 ── 「段」は左端で見る
        return { top: Math.round(r.left), w: Math.round(r.width), folded: b.hasAttribute('data-pkc-overflow') };
      }),
    );
    expect(rects, `${width}px: 前提が崩れている(10 個そろっていない ── #2160 段 1 で同期の LED が加わった。隠れている AI ピア連携の LED は数えない)`).toHaveLength(10);
    /**
     * 🔴 **#1621 で「塊ごと次の行へ」から「入りきらない分は畳む」へ変わった**。
     *   見えているタイルは**全部同じ段**(1 個だけずれない)で、残りは畳んだ印を持つ
     *   (消えていない)。⚠ 畳んだ物は幅 0 なので、見えている物だけで段を見る。
     */
    const shown = rects.filter((r) => !r.folded);
    expect(
      rects.filter((r) => r.folded).length + shown.length,
      `${width}px: 畳んだ物でも見えている物でもないタイルがある: ${JSON.stringify(rects)}`,
    ).toBe(10);
    // ⚠ 空振り防止 ── 列が畳まれて全部 0 だと「同じ段」が必ず成り立つ
    expect(
      shown.length > 0 && shown.every((r) => r.w > 0),
      `${width}px: 前提が崩れている(見えていないタイルがある): ${JSON.stringify(rects)}`,
    ).toBe(true);
    expect(
      new Set(shown.map((r) => r.top)).size,
      `${width}px: 見えているタイルが列をまたいでいる: ${JSON.stringify(rects)}`,
    ).toBe(1);
    // 🔴 縦のバーでは畳まない(高さが足りなければ上の群が送る ── 下の群は全部見えて押せる)
    expect(shown.length, `${width}px: 縦のバーで畳まれたタイルがある`).toBe(10);
  }

  /**
   * ⑦ 🔴 **高さが足りないときは、上の群(タブ)だけが縦に送り、下の群(操作)は全部押せる**
   *   (#1982 ③-a-1。user 指示 2026-11-22)。同じ起動に載せる(起動は増やさない)。
   * ⚠ 見るのは**実物の当たり**(`elementFromPoint`)── 見えていても隣の群に覆われていれば押せない。
   * ⚠ 対照群: 高い窓では上の群は送らない(scrollHeight = clientHeight)。
   */
  await page.setViewportSize({ width: 1366, height: 900 });
  const railAt = async () =>
    page.evaluate(() => {
      const rail = document.querySelector('[data-pkc-region="rail"]')!;
      const tabs = rail.querySelector<HTMLElement>('[data-pkc-region="browse-tabs"]')!;
      // ⚠ 隠れている AI ピア連携の LED(#2160 段 2。使い始めるまで出ない)は数えない
      const tiles = [...rail.querySelectorAll<HTMLElement>('[data-pkc-region="collection-bar"] button:not([hidden])')];
      const hit = tiles.filter((b) => {
        const r = b.getBoundingClientRect();
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.bottom <= innerHeight && (at === b || b.contains(at));
      }).length;
      return { scrolls: tabs.scrollHeight > tabs.clientHeight + 1, tiles: tiles.length, hit };
    });
  const tall = await railAt();
  expect(tall.scrolls, '対照群: 高い窓で上の群が送っている').toBe(false);
  expect(tall.hit, '高い窓で下の群が押せない').toBe(tall.tiles);
  await page.setViewportSize({ width: 1366, height: 500 });
  const low = await railAt();
  expect(low.scrolls, '低い窓で上の群が送っていない(はみ出しを切っている / 下の群を押し出している)').toBe(true);
  expect(low.tiles, '下の群のタイルが 10 個でない(#1982 ③-d でゴミ箱、2026-11-23 でメッセージ、#2160 段 1 で同期の LED が加わった)').toBe(10);
  expect(low.hit, `低い窓で下の群のうち ${low.tiles - low.hit} 個が押せない`).toBe(low.tiles);

  /**
   * ⑧ 🔴 **いま開いているタブをもう一度押すと左のペインを畳み、もう一度押すと開く**(user 裁定 2026-11-22)。
   *   実マウスで押す(`clickReal`)。⚠ 同じ状態(`data-pkc-hidden-panes`)を通っていることを見る。
   */
  await page.setViewportSize({ width: 1366, height: 900 });
  const shell = page.locator('[data-pkc-region="shell"]');
  const activeTab = '[data-pkc-region="rail"] [data-pkc-browse][data-pkc-active]';
  const mode = await page.locator(activeTab).getAttribute('data-pkc-browse');
  await clickReal(page, activeTab);
  await expect(shell, 'いまのタブを押しても左のペインが畳まれない').toHaveAttribute('data-pkc-hidden-panes', /sidebar/);
  await expect(page.locator('[data-pkc-region="sidebar"]')).toBeHidden();
  await expect(page.locator('[data-pkc-region="rail"]'), '畳んだら縦のバーが消えた').toBeVisible();
  await clickReal(page, `[data-pkc-region="rail"] [data-pkc-browse="${mode}"]`);
  await expect(shell, 'もう一度押しても開かない(片道)').not.toHaveAttribute('data-pkc-hidden-panes', /sidebar/);
  await expect(page.locator('[data-pkc-region="sidebar"]')).toBeVisible();

  /**
   * ⑨ 🔴 **近接発光**(B2。旧 #1982 ③-a-2 の灰色の光(G1)を、輪郭のネオンに置き換えた)── バーのボタンの輪郭が、
   *   ポインタの近くのボタンだけ光り(`data-pkc-glow-near`)、離れると消える。動きを減らす設定に変えると付かない
   *   (リスナーごと外す)。実マウスで動かす。ネオンそのもの(画素・ログ・情報ペイン)は `neon-glow.smoke.spec.ts`。
   */
  const rail = page.locator('[data-pkc-region="rail"]');
  const lit = page.locator('[data-pkc-region="rail"] button[data-pkc-glow-near]');
  const rb = (await rail.boundingBox())!;
  await page.mouse.move(700, 450);
  await expect(lit, '入る前から光っている').toHaveCount(0);
  await page.mouse.move(rb.x + 20, rb.y + 200);
  await page.mouse.move(rb.x + 20, rb.y + 220);
  await expect.poll(() => lit.count(), { message: 'バーに入っても光らない' }).toBeGreaterThan(0);
  // 光はポインタの近くのボタンだけ(バーの下端のボタンまでは届かない)
  expect(await lit.count(), '全部のボタンが光っている').toBeLessThan(await page.locator('[data-pkc-region="rail"] button').count());
  // 光は押し所を奪わない(疑似要素は当たり判定を持たない)
  expect(
    await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('button') !== null, [rb.x + 20, rb.y + 20]),
    '光がボタンの押し所を奪っている',
  ).toBe(true);
  await page.mouse.move(700, 450);
  await expect(lit, '出ても光が残る').toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(rb.x + 20, rb.y + 200);
  await page.mouse.move(rb.x + 20, rb.y + 240);
  await page.waitForTimeout(100);
  await expect(lit, '動きを減らす設定なのに光った').toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  /**
   * ⑩ 🔴 **作るボタンの行は 3 点**(#1982 ③-b)──「+ ノート ▼」「今日」「その他 ▾」が 1 行に並び、
   *   添付・録音・画面録画・時間は「その他 ▾」から名前つきで押せる(畳んでも DOM に在る)。
   */
  await page.mouse.move(700, 450);
  const createRow = await page.evaluate(() => {
    const bar = document.querySelector('[data-pkc-region="create-bar"]')!;
    const shown = [...bar.querySelectorAll<HTMLElement>('button')].filter((b) => b.getBoundingClientRect().width > 0);
    return {
      names: shown.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim() ?? ''),
      rows: new Set(shown.map((b) => Math.round(b.getBoundingClientRect().top))).size,
    };
  });
  expect(createRow.rows, `作るボタンの行が 1 行でない: ${JSON.stringify(createRow)}`).toBe(1);
  expect(createRow.names.length, `作るボタンの行が 3 点(+ ノート・▼・今日・その他)でない: ${JSON.stringify(createRow.names)}`).toBe(4);
  // 2026-11-22: 名前を「今日を開く」へそろえた(帯・長押し・操作を探す・Alt+T で 1 つの名前)
  expect(createRow.names, '「今日」が 1 クリックで押せない').toContain('今日を開く');
  await clickReal(page, '[data-pkc-region="create-bar"] [data-pkc-field="bar-more"]');
  const tools = await page
    .locator('[data-pkc-region="context-menu"] button')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-pkc-action')));
  expect(tools.sort(), '「その他 ▾」の中身が添付・録音・画面録画・時間でない').toEqual(
    ['attach-file', 'start-audio-capture', 'start-screen-capture', 'start-timer'].sort(),
  );
  await page.keyboard.press('Escape');
});


/**
 * P8 段⑱ →(2026-08-27 全面改稿)🔴 **どの幅でも、タブの語が隣に重ならない**。
 *
 * ## 🔴 旧稿は「安全な側の 1 幅」だけを見ていた
 *
 * 旧稿は **900px の 1 点**で測っていた。⚠ ところが当時の CSS は
 * `@media (max-width: 900px)` で**図案を落としていた**ので、900px は
 * **はみ出しが起こりえない唯一の幅**だった ── 901px 以上は誰も見ていない。
 *
 * タブが 5 枚になった日(#278 段①)に幅を掃いたら、**901〜1920px の全部**で
 * 語が隣へはみ出していた:1366px で「フォルダ」が左右へ **12px ずつ**、
 * 1920px でも **2px**。⚠ **この spec は緑のまま**だった。
 *
 * 🔑 だから **①幅を掃く** ②**掃いた範囲が両方の姿をまたいだか**を test 自身に
 *   確かめさせる ── またいでいなければ、また片側しか見ていない。
 *   (CLAUDE.md §2「分岐を書いたら、分岐の数だけ実際に走らせた記録を持つ」)
 *
 * ## ⚠ 見るのは「箱」ではなく「語」、しかも**左右とも**
 *
 * タブは折り返すので**箱どうしは重ならない**。溢れるのは中身のほうで、
 * `overflow: visible` なので**隠れずに隣へ出る**(だから「見えなくなる」ではなく
 * 「**重なって読めなくなる**」)。⚠ 語は中央寄せなので**左右どちらへも出る** ──
 * 旧稿は右端しか見ておらず、左へ出るぶんは原理的に見えなかった。
 *
 * ## 実測(2026-08-27、両方のバイナリで一致)
 *
 * 5 枚を 1 段に並べるのに要るのは **209px**。左の列はその幅を
 * **950px 以上の画面**で確保できるので、そこまでは 1 段のままである。
 */
/*
 * ⚠ **1248 と 1101 を足した**(C16 / #1045、2026-09-25)── 窓を 1100px から広げた
 *   **1101〜1248px の全域**で「作る」帯が 3 段に折れていたのに、どの幅も
 *   その帯域に入っていなかったので、下の「2 段まで」は一度も鳴らなかった
 *   (左の列の下限が 200px で、境目の下側の 242px より狭かった)。
 */
const TAB_SWEEP = [1920, 1440, 1366, 1280, 1248, 1101, 1024, 950, 901, 860, 720] as const;

/**
 * 🔴 「システム」のボタンの列(#1038 段J)のうち、選択肢 4 つ以下でボタンの列の
 * まま残った 7 項目。⚠ **`tests/adapter/settings-choice-rows.test.ts` の
 * `CHOICE_ROWS` と対**(field 名だけの写し)── あちらが増減したら、ここも直す。
 * 本文のタグの見せ方 / 編集の仕方 / アプリの開き方 は §9 の覆る条件で
 * プルダウンへ戻したのでここに含めない(`<select>` は折り返しを気にしない)。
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

/**
 * 🔴 **左の列のボタンは、どの幅でも名前が器に収まっている**(2026-08-27)。
 *
 * ## なぜ「タブだけ」では足りなかったか
 *
 * 直前にタブ(`browse-tabs`)の同じ欠陥を直したが、⚠ **その 1 つ下の帯で
 * 同じことが起きていた** ── cowork の実機レポート #16 が見つけた:
 *
 * > 🔴 user がいちばん使う「ノートを作る」ボタンの名前が、1366px で既に読めません。
 * > タブは直りましたが、その 1 つ下の帯で同じことが起きています。
 *
 * 実測すると「+ ノート」は **55px 要るのに器は 1920px でも 43px**、
 * 1024px では **28px** ── **8 幅すべてで切れていた**。
 * ⚠ しかも**中央の案内文が「左上の『+ ノート』で作るか」とその名前を指していた**。
 *
 * 🔑 だからこの検査は**帯を名指ししない** ── 左の列の**ボタン全部**を見る。
 *   ⚠ 帯ごとに検査を書くと、**次に足した帯だけ誰も見ない**
 *   (CLAUDE.md「A を直した瞬間に B はどうかを grep する」の、機械化である)。
 */
test('🔴 左の列のボタンは、どの幅でも名前が器からはみ出さない', async ({ page }) => {
  const seen: { w: number; n: number }[] = [];
  const foldSeen: { w: number; folded: number; byWidth: number }[] = [];
  let moreOpened = false;
  for (const w of TAB_SWEEP) {
    await page.setViewportSize({ width: w, height: 800 });
    await gotoApp(page);
    // 🔴 #2136 の対照群 ── 縁の無い端末(PC 1920 / 1280・タブレット 950・狭い 720)では版面が 1px も動かない。
    //   ⚠ 新しい起動は足さない(この幅の掃き出しの道中で見る。`scripts/smoke-budget.mjs`)
    await expectNoSafeAreaShift(page, `${w}px`);
    const m = await page.evaluate(() => {
      const side = document.querySelector('[data-pkc-region="sidebar"]')!;
      const named: { where: string; label: string; outside: number; clip: number }[] = [];
      /**
       * 🔴 **均一な正方形タイル(#1054 段②)は、名前を見た目だけ隠す** ──
       *   `[data-pkc-field='label']` の箱は 1px 四方(視覚を隠す定番の形)なので、
       *   その箱で「はみ出し」を測ると**意味の無い値**になる(CLAUDE.md §1
       *   「読み取れる値が変わると分かったら、まず変えずに済む置き方を探す」の
       *   逆側 ── ここは**観測点そのものを変える**)。
       *   代わりに**タイル自身が、その帯の外へ出ていないか**を見る。
       */
      const tiles: { where: string; action: string; overflow: number }[] = [];
      let folded = 0;
      let foldedTiles = 0;
      // 🔴 #1982 ③-a-1 から、タブと下の操作は左端の縦のバーに居る ── 左の列と一緒に見る(帯を名指ししない)
      const all = [...side.querySelectorAll('button'), ...document.querySelectorAll('[data-pkc-region="rail"] button')];
      for (const btn of all) {
        // 🔴 帯に入りきらず「⋯」の下へ畳んだ物(#1621)は、測らないが**在る**と数える
        if (btn.hasAttribute('data-pkc-overflow') && !btn.hasAttribute('data-pkc-bar-tile')) {
          folded++;
          continue;
        }
        // ⚠ 「⋯」自身は名前つきの物に数えない(畳んだ数だけ現れ、幅で数が変わるため)
        if (btn.getAttribute('data-pkc-field') === 'bar-more') continue;
        // ⚠ 一覧の下の閉じたゴミ箱の入口は、縦のバーにゴミ箱が在る幅では出さない(2026-11-22。スマホの幅でだけ出る)── 幅で数が変わるので数えない
        if (btn.closest('[data-pkc-region="filer-trash"]') !== null && btn.getAttribute('data-pkc-action') === 'show-trash') continue;
        // ⚠ 検索の帯の「‹ ›」(戻る・進む)は、PC の幅のブラウザのタブでだけ隠す(A1。マウスとブラウザの戻る・進むがあるため。
        //   タブレット・スマホの幅とアプリとして開いたときは出す)── 幅で数が変わるので数えない
        if (/^nav-(back|forward)$/.test(btn.getAttribute('data-pkc-action') ?? '')) continue;
        // ⚠ 畳まれている物は測らない(器が 0 なので必ず「はみ出し」に見える)
        const box = btn.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) {
          // 🔴 「⋯」の下へ畳んだタイル(#1621)は、測らないが**在る**と数える
          if (btn.hasAttribute('data-pkc-overflow') && btn.hasAttribute('data-pkc-bar-tile'))
            foldedTiles++;
          continue;
        }
        if (btn.hasAttribute('data-pkc-bar-tile')) {
          const bar = btn.closest('[data-pkc-region]');
          const barBox = bar?.getBoundingClientRect() ?? null;
          const overflow =
            barBox === null
              ? 0
              : Math.max(
                  barBox.left - box.left,
                  box.right - barBox.right,
                  barBox.top - box.top,
                  box.bottom - barBox.bottom,
                );
          tiles.push({
            where: bar?.getAttribute('data-pkc-region') ?? '?',
            action: btn.getAttribute('data-pkc-action') ?? '?',
            overflow: Math.round(overflow),
          });
          continue;
        }
        const lab = btn.querySelector('[data-pkc-field="label"]') ?? btn;
        const text = (lab.textContent ?? '').trim();
        // 🔑 **図案だけのボタンは対象外**(名前を持たないので「収まる」が言えない)
        if (text === '') continue;
        const lr = lab.getBoundingClientRect();
        named.push({
          where: btn.closest('[data-pkc-region]')?.getAttribute('data-pkc-region') ?? '?',
          label: text,
          // ⚠ **左右の大きいほう** ── 語は中央寄せなので両側へ出る
          outside: Math.round(Math.max(lr.right - box.right, box.left - lr.left)),
          clip: btn.scrollWidth - btn.clientWidth,
        });
      }
      return { named, tiles, folded, foldedTiles };
    });

    // ⚠ 空振り防止 ── ボタンを 1 つも拾えていないのに「はみ出し 0」を作らない
    expect(
      m.named.length + m.folded,
      `w=${w}: 左の列で名前つきのボタンを 1 つも拾えていない`,
    ).toBeGreaterThanOrEqual(8);
    for (const b of m.named) {
      expect(
        b.outside,
        `w=${w}: [${b.where}] 「${b.label}」が器から ${b.outside}px 出ている`,
      ).toBeLessThanOrEqual(0);
      expect(
        b.clip,
        `w=${w}: [${b.where}] 「${b.label}」が ${b.clip}px 切れている(読めない)`,
      ).toBeLessThanOrEqual(0);
    }
    // ⚠ 空振り防止 ── タイルを 1 つも拾えていないのに「はみ出し 0」を作らない
    expect(m.tiles.length + m.foldedTiles, `w=${w}: 均一タイルを 1 つも拾えていない`).toBeGreaterThanOrEqual(10);
    for (const t of m.tiles) {
      expect(
        t.overflow,
        `w=${w}: [${t.where}] 「${t.action}」タイルが帯から ${t.overflow}px 出ている`,
      ).toBeLessThanOrEqual(0);
    }
    /**
     * ⚠ **段を増やして解決していないこと**も見る(2026-08-27、変異試験 C2)。
     *
     * 上の「はみ出さない」だけだと、**詰めを元(左右 8px)へ戻す変異が生き延びる**
     * ── 潰れはしないが**段が増える**からで、それは user の
     * 「画面が混み合っている」と正面から逆である。
     * ⚠ 実測(2026-08-27):詰めが 2px か 8px かで **950px が 2 段か 3 段か**が分かれた。
     * ⚠ 1024px 以上でだけ見る ── それ未満は実測していない幅が混じる。
     */
    if (w >= 1024) {
      const rows = await page.evaluate(() => {
        const h = document.querySelector('[data-pkc-region="create-bar"]')!;
        return new Set(
          [...h.querySelectorAll('button')]
            .filter((b) => b.getBoundingClientRect().width > 0)
            .map((b) => Math.round(b.getBoundingClientRect().top)),
        ).size;
      });
      expect(rows, `w=${w}: 「作る」帯が ${rows} 段になっている(2 段までにする)`).toBeLessThanOrEqual(2);
    }
    /**
     * 🔴 **左の列の 3 本の帯(タブ / 作る / 下)は、どの幅でも 1 段**(#1621。🟣 Gemini 裁定 A)。
     *
     * 直す前は 1080px 以下で 3 本がそれぞれ別の割れ方で 2 段になり(800px で 4+2 / 5+2 /
     * 3+4)、下の段に 1〜2 枚だけ残った。入りきらない物は後ろから「⋯」の下へ畳む。
     * ⚠ 「1 段」だけだと**全部消して 1 段にする**変更が通るので、①畳んだ物は DOM に残る
     *   ②「⋯」は畳んだ物が在る間だけ出る ③「⋯」を押すと畳んだ物が名前で出る、を一緒に見る。
     */
    const bands = await page.evaluate(() => {
      // 🔴 #1982 ③-a-1: タブと下の操作は縦のバーの 1 列(左端で「段」を数える)、作る帯は左の列の 1 段
      return ['browse-tabs', 'create-bar', 'collection-bar'].map((r) => {
        const bar = document.querySelector(`[data-pkc-region="${r}"]`)!;
        const vertical = bar.closest('[data-pkc-region="rail"]') !== null;
        const on = (el: Element): boolean => el.getBoundingClientRect().width > 0;
        const more = bar.querySelector('[data-pkc-field="bar-more"]');
        const shown = [...bar.querySelectorAll('button')].filter(
          (b) => on(b) && b.getAttribute('data-pkc-field') !== 'bar-more',
        );
        const moreShown = more !== null && on(more);
        return {
          r,
          rows: new Set(
            [...shown, ...(moreShown ? [more!] : [])].map((b) =>
              Math.round(vertical ? b.getBoundingClientRect().left : b.getBoundingClientRect().top),
            ),
          ).size,
          vertical,
          shown: shown.length,
          folded: bar.querySelectorAll('button[data-pkc-overflow]').length,
          // 🔴 作るボタンの行の道具(#1982 ③-b)は幅に関係なく「その他 ▾」の下 ── 幅で畳んだ数からは除く
          forced: bar.querySelectorAll('button[data-pkc-overflow][data-pkc-create-tool]').length,
          moreShown,
        };
      });
    });
    for (const b of bands) {
      expect(b.shown, `w=${w}: [${b.r}] 見えているボタンが 0 個`).toBeGreaterThan(0);
      expect(b.rows, `w=${w}: [${b.r}] が ${b.rows} 段になっている(1 段 / 縦のバーでは 1 列に収める)`).toBe(1);
      // 🔴 縦のバーでは畳まない(高さが足りなければ上の群が縦に送る)
      if (b.vertical) expect(b.folded, `w=${w}: [${b.r}] 縦のバーで ${b.folded} 個畳んでいる`).toBe(0);
      expect(
        b.moreShown,
        `w=${w}: [${b.r}] 畳んだ物が ${b.folded} 個なのに「⋯」が ${b.moreShown ? '在る' : '無い'}`,
      ).toBe(b.folded > 0);
    }
    const foldedAny = bands.find((b) => b.folded > 0);
    foldSeen.push({ w, folded: bands.reduce((n, b) => n + b.folded, 0), byWidth: bands.reduce((n, b) => n + b.folded - b.forced, 0) });
    if (foldedAny !== undefined && !moreOpened) {
      moreOpened = true;
      await clickReal(
        page,
        `[data-pkc-region="${foldedAny.r}"] [data-pkc-field="bar-more"]`,
      );
      const listed = await page.evaluate(
        () =>
          [...document.querySelectorAll('[data-pkc-region="context-menu"] button')].filter(
            (b) => (b.textContent ?? '').trim() !== '',
          ).length,
      );
      expect(listed, `w=${w}: 「⋯」の下に畳んだ ${foldedAny.folded} 個が名前つきで出ない`).toBe(
        foldedAny.folded,
      );
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-pkc-region="context-menu"]')).toHaveCount(0);
    }
    /**
     * 🔴 **設定のボタンの列は、どの幅でも 1 行のまま**(#1038 段J-2、着地前レビュー
     * ── 実測(`TAB_SWEEP` 全幅 + スマホ幅 360/390px)して行が 2 行以上に折れた
     * 項目はプルダウンへ戻した。ここは残った 7 項目が**その後も折れないまま**
     * であることを、既に開いている道中(この test の `gotoApp` の続き)で見る
     * ── 新しく起動を足さない(`scripts/smoke-budget.mjs`)。
     * ⚠ お知らせの帯は初回の 1 幅だけ畳む ── 一度畳めば以後の幅では localStorage に
     *   既読が残るので再度出ない。
     */
    if (w === TAB_SWEEP[0]) await dismissAnnounce(page);
    // 🔴 狭い幅では「システム」が「⋯」の下へ畳まれる(#1621)── その道で開く(畳んだ物が押せることの確認も兼ねる)
    const settingsFolded = await page
      .locator('[data-pkc-action="set-view"][data-pkc-view="settings"][data-pkc-bar-tile]')
      .first()
      .evaluate((el) => el.hasAttribute('data-pkc-overflow'));
    if (settingsFolded) {
      await clickReal(page, '[data-pkc-region="collection-bar"] [data-pkc-field="bar-more"]');
      await clickReal(
        page,
        '[data-pkc-region="context-menu"] [data-pkc-action="set-view"][data-pkc-view="settings"]',
      );
    } else {
      await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
    }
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
    // ⚠ 戻す口は押さない ── 次の幅の頭で `gotoApp` が読み直すので不要
    //   (押すと幅によって帯の畳み方が変わり、`clickReal` の reachability が
    //   狭い幅で崩れることがある)
    seen.push({ w, n: m.named.length + m.folded });
  }
  // ⚠ どの幅でも同じ数を見ていること(畳んだ物も数える ── 消えていないこと。#1621)
  expect(new Set(seen.map((s) => s.n)).size, `幅で拾えた数が違う: ${JSON.stringify(seen)}`).toBe(1);
  // 🔴 空振り防止 ── 掃いた幅が「畳んだ姿」と「全部見える姿」の両方をまたいでいること
  expect(
    foldSeen.some((f) => f.folded > 0),
    `畳んだ幅を 1 つも見ていない: ${JSON.stringify(foldSeen)}`,
  ).toBe(true);
  // ⚠ 「全部見える」は幅で畳んだ物が 0(いつも「その他 ▾」の下に居る道具は数えない ── #1982 ③-b)
  expect(
    foldSeen.some((f) => f.byWidth === 0),
    `全部見える幅を 1 つも見ていない: ${JSON.stringify(foldSeen)}`,
  ).toBe(true);
  expect(moreOpened, '「⋯」を 1 度も押していない').toBe(true);
});

/** 🔑 1 段に要る幅(実測 209px)に **21px 以上の余り**が出る画面の幅。 */
/**
 * 🔴 **まとめ操作の帯は 2 段に収まり、一覧へ高さを譲る**(#475、2026-08-27)。
 *
 * ## なぜ実ブラウザで見るのか
 *
 * 段数は**折り返しの結果**なので、happy-dom では 1 文字も測れない。
 *
 * ## 何が起きていた
 *
 * 7 個のボタンの合計が **544px** で、器は 230px(1280px の窓)── **3 段**になり、
 * 帯が **81px** を取っていた。図案を消して余白を詰めると合計 **362px** で **2 段**、
 * 一覧が **704 → 731px**(+27)。
 *
 * ## 🔴 いちばん大事なのは「**ボタンを消していない**」ほう
 *
 * ⚠ cowork の実機レポートは、同じ 81px を空ける手として
 * 「**6 つをパレットへ寄せる**」を挙げていた ── だが数えると
 * **集計 / 設定 / フラグ / ヘルプ の 4 つは既にパレットに在る**ので、
 * それは「寄せる」ではなく「**1 クリックの口を 6 つ消す**」ことだった。
 * 🔑 だからこの検査は**段数と一緒に「7 個が在ること」を見る** ──
 *   段数だけ見ると、**消して 2 段にする**変更が緑で通る。
 */
test('🔴 まとめ操作は縦のバーの 1 列に収まり、ボタンは 1 つも消えていない (#475 / #1621 → #1982 ③-a-1)', async ({
  page,
}) => {
  /** 帯に在るはずの 7 つ。⚠ **等値で pin する** ── 「7 個ある」だけだと、
   *  1 つ消して 1 つ足す変更が素通りする。 */
  // 🔴 #2160 段 1 で同期の LED(字は状態の説明)が加わった。AI ピア連携の LED(段 2)は使い始めるまで出ない(幅 0 = 数えない)
  const WANT = ['取り込む', 'バックアップ', 'ゴミ箱', '操作を探す', '集計', 'システム', 'フラグ', 'ヘルプ', '端末間の同期', 'メッセージ'];
  const seen: { w: number; rows: number }[] = [];
  for (const w of [1440, 1280, 1024, 950]) {
    await page.setViewportSize({ width: w, height: 800 });
    await gotoApp(page);
    const m = await page.evaluate(() => {
      const bar = document.querySelector('[data-pkc-region="collection-bar"]');
      if (!bar) return null;
      // 🔴 「⋯」の下へ畳んだ物(#1621)も**在る**と数える(消えていない)。見える物だけで段を数える
      const all = [...bar.querySelectorAll('button')].filter(
        (b) => b.getAttribute('data-pkc-field') !== 'bar-more' &&
          (b.getBoundingClientRect().width > 0 || b.hasAttribute('data-pkc-overflow')),
      );
      const btns = [...bar.querySelectorAll('button')].filter(
        (b) => b.getBoundingClientRect().width > 0,
      );
      // 🔴 #1982 ③-a-1: 帯は左端の縦のバーに居る ── 「段」は左端の種類で数える(1 列)
      const vertical = bar.closest('[data-pkc-region="rail"]') !== null;
      return {
        labels: all.map((b) => (b.textContent ?? '').trim()),
        vertical,
        folded: all.filter((b) => b.hasAttribute('data-pkc-overflow')).length,
        rows: new Set(
          btns.map((b) => Math.round(vertical ? b.getBoundingClientRect().left : b.getBoundingClientRect().top)),
        ).size,
        barH: Math.round(bar.getBoundingClientRect().height),
        listH: Math.round(
          document.querySelector('[data-pkc-region="browse-host"]')?.getBoundingClientRect()
            .height ?? 0,
        ),
      };
    });
    expect(m, `w=${w}: まとめ操作の帯が無い`).not.toBeNull();

    // 🔴 **消えていない**(段数より先に見る ── 消して 2 段にする変更をここで殺す)
    expect(
      m!.labels,
      `w=${w}: まとめ操作のボタンが変わっている(消した / 足した)`,
    ).toEqual(WANT);

    // 🔴 PC の版面では縦のバーに居て、1 つも畳まない(#1982 ③-a-1)
    expect(m!.vertical, `w=${w}: まとめ操作が縦のバーに居ない`).toBe(true);
    expect(m!.folded, `w=${w}: 縦のバーで畳んでいる`).toBe(0);
    // 🔴 1 列(旧: 1 段。#1621 で 2 段までから締めた)
    expect(
      m!.rows,
      `w=${w}: まとめ操作の帯が ${m!.rows} 段ある(帯 ${m!.barH}px / 一覧 ${m!.listH}px)`,
    ).toBe(1);
    seen.push({ w, rows: m!.rows });
  }
  // ⚠ 空振り防止 ── 幅を 1 つも回していない形で「全部 2 段以下」と言わない
  expect(seen.length, '幅を 1 つも測っていない').toBe(4);
});

/**
 * 🔴 **ここから上は 1 段**。
 * ⚠ **1366 → 1280 へ戻した**(2026-10-01、#813 段③ で「一覧」を外してタブが 5 枚になった)。
 *   1280 → 1366 に上げたのは 2026-09-09 の #683 段①(6 枚目「音/動画」)で、その行の
 *   「🔑 これが分かったら覆る:タブが 5 枚以下に戻ったら 1280 へ下げてよい」の条件が成立した。
 *   実測(手元・`chromium`・左の列 = `minmax(200px, 18vw)`、下限 242px。5 枚):
 *
 *   | 幅 | 左の列 | 5 枚の段数 |
 *   |---|---|---|
 *   | 1440 | 259px | 1 |
 *   | 1366 | 246px | 1 |
 *   | 1280 〜 1101 | 242px | 1 |
 *
 *   (6 枚のときは 1366 で 1 段・1280 で 2 段だった)
 * ⚠ **上げ続けない** ── 6 枚目を足すときは、上げるのではなく
 *   **タブの並べ方そのもの**を見直す(語を縮めるか、置き場を変えるか)。
 *
 * 🔴 **6 枚目「PC」を足したあとの下限は 1101**(main の 1280 から下げた。2026-10-02、#215 段①。🟣 Gemini 裁定 2026-10-01 で 6 枚目を足し、
 *   2026-10-02 の裁定 A でタブの字を「パソコン」→「PC」にした)。
 *   実測(手元・`chromium`・左の列 = `minmax(200px, 18vw)`。6 枚 = フォルダ / アプリ / 予定 / 連絡先 / 音/動画 / PC):
 *
 *   | 幅 | 「パソコン」(4 文字) | 「PC」 |
 *   |---|---|---|
 *   | 1600 〜 1521 | 1 段 | 1 段 |
 *   | 1501 〜 1101(1440 / 1366 / 1280 も) | **2 段** | **1 段** |
 *
 *   (「PC」なら 1101px まで 1 段 ── **測った範囲の下限**(`TAB_SWEEP` の最小幅でもある)。5 枚だった直前の 1280 より低い。
 *   「パソコン」のままだと 1 段に収まる最小幅は 1280 → 約 1510px に動いていた。)
 * 🔑 これが分かったら覆る:タブをもう 1 枚足す / 字を長くする日は、実測し直して上げるのではなく、
 *   **並べ方そのもの**を見直す(上の戒め)。
 *
 * 🔴 **7・8 枚目「グラフ」「時間」を足したあとも、従来の 6 枚は 1101 まで畳まれない**(2026-10-25、#281 ① / #683 ①。
 *   組み込みアプリの左のタブ = 別ウィンドウが塞がれたときの退避先)。8 枚は 1 列に入りきらないので、
 *   新しい 2 枚は後ろから「⋯」へ畳まれうる(畳んでも DOM に在り、「⋯」から名前つきで押せる)。
 *   ⚠ 「⋯」が出ると 6 枚が入らなくなる退行を、**タブの左右の余白と隙間を 0 にして**(`browse-tabs` の `padding` / `gap`)
 *   打ち消した。実測(手元・`chromium`。畳まれたタブ):
 *
 *   | 幅 | 6 枚のとき | 8 枚(余白 0) |
 *   |---|---|---|
 *   | 1920 | なし | なし |
 *   | 1440 〜 950 | なし | グラフ・時間 |
 *   | 901 / 860 | 音/動画・PC | PC・グラフ・時間(従来より 1 枚多く見える) |
 */
const TAB_ONE_ROW_FROM = 1101;
/** 🔴 8 枚になっても、`TAB_ONE_ROW_FROM` 以上の幅では畳まれない従来の 6 枚。 */
const TAB_ALWAYS_SHOWN = ['フォルダ', 'アプリ', '予定', '連絡先', '音/動画', 'PC'] as const;
/** 🔴 この幅以上なら、8 枚とも畳まれない(実測 1920px で 346px)。 */
const TAB_ALL_SHOWN_FROM = 1920;

test('🔴 どの幅でも探し方のタブの語が隣に重ならない', async ({ page }) => {
  const seen: { w: number; rows: number; worst: number }[] = [];
  let shellFolded = 0;
  for (const w of TAB_SWEEP) {
    await page.setViewportSize({ width: w, height: 800 });
    await gotoApp(page);
    const m = await page.evaluate(() => {
      const host = document.querySelector('[data-pkc-region="browse-tabs"]')!;
      // 🔴 #1982 ③-a-1: PC の版面ではタブは左端の縦のバーに居る(図案だけ。名前は見えない字と `title`)
      const vertical = host.closest('[data-pkc-region="rail"]') !== null;
      const tabs = [...host.querySelectorAll('[data-pkc-browse]')].map((b) => {
        const box = b.getBoundingClientRect();
        const label = b.querySelector('[data-pkc-field="label"]')!;
        const lab = label.getBoundingClientRect();
        return {
          label: (label.textContent ?? '').trim(),
          // ⚠ **左右の大きいほう** ── 語は中央寄せなので両側へ出る
          outside: Math.round(Math.max(lab.right - box.right, box.left - lab.left)),
          top: Math.round(vertical ? box.left : box.top),
          named: (b.getAttribute('aria-label') ?? '') !== '' && (b as HTMLElement).title !== '',
          // 🔴 「⋯」の下へ畳んだ(#1621)。畳んだ物は箱が無いので段・はみ出しの数に入れない
          // 🔴 描いている間だけ出る「手書き」(#1448)は、隠れている間は箱が無い ⇒ 段・はみ出しの数に入れない
          folded: b.hasAttribute('data-pkc-overflow'),
          hidden: (b as HTMLElement).hidden,
        };
      });
      return {
        tabs,
        vertical,
        hostW: host.clientWidth,
        scrollW: host.scrollWidth,
        // 段数 = 上端の種類の数(折り返すと増える)。畳んだ物は数えない
        rows: new Set(tabs.filter((t) => !t.folded && !t.hidden).map((t) => t.top)).size,
      };
    });

    // ① 全部在る(DOM から消していない。細い幅で入りきらない分は「⋯」の下へ畳む ── #1621 裁定 A)
    expect(m.tabs.length, `w=${w}: タブが減っている(消えている)`).toBe(
      BROWSE_TABS.length,
    );
    expect(
      m.tabs.every((t) => t.label !== ''),
      `w=${w}: 語が消えている(図案だけでは何のタブか分からない)`,
    ).toBe(true);

    // ② 🔴 語が自分の箱から出ていない(**左右とも**)。⚠ 縦のバーでは語は見えない字(1px)なので、名前を持つことを見る
    if (m.vertical) {
      expect(m.tabs.filter((t) => !t.named).map((t) => t.label), `w=${w}: 縦のバーのタブに名前(aria-label / title)が無い`).toEqual([]);
      expect(m.tabs.filter((t) => t.folded).map((t) => t.label), `w=${w}: 縦のバーでタブを畳んでいる`).toEqual([]);
    }
    for (const t of m.vertical ? [] : m.tabs) {
      expect(
        t.outside,
        `w=${w}: 「${t.label}」が箱から ${t.outside}px 出て隣のタブに重なっている`,
      ).toBeLessThanOrEqual(0);
    }

    // ③ 列から横へ溢れていない(溢れると端のタブが見えない)
    expect(m.scrollW, `w=${w}: タブが列から溢れている(${m.scrollW} / 列 ${m.hostW})`).toBeLessThanOrEqual(m.hostW + 1);

    // ④ 🔴 **どの幅でも 1 段**(#1621 で「2 段まで」から締めた)。細い幅では折り返さず、
    //    入りきらない分を後ろから「⋯」の下へ畳む(いま開いているタブは畳まない)。
    //    ⚠ 直す前は 1080px 以下で 2 段に割れ、下の段の 1〜2 枚だけ横いっぱいに伸びていた
    expect(m.rows, `w=${w}: タブが ${m.rows} 段 / 列になっている(1 段 / 縦のバーでは 1 列にする)`).toBe(1);
    if (w >= TAB_ONE_ROW_FROM) {
      // ⚠ ここが落ちたら、**図案を戻したか、タブを 1 枚足した**かである ── 先頭の 5 枚は広い画面では畳まない
      expect(
        m.tabs.filter((t) => t.folded && (TAB_ALWAYS_SHOWN as readonly string[]).includes(t.label)).map((t) => t.label),
        `w=${w}: 広い画面なのに先頭のタブが畳まれている`,
      ).toEqual([]);
    }
    if (w >= TAB_ALL_SHOWN_FROM) {
      expect(
        m.tabs.filter((t) => t.folded).map((t) => t.label),
        `w=${w}: 十分に広い画面なのにタブが畳まれている`,
      ).toEqual([]);
    }

    seen.push({
      w,
      rows: m.tabs.filter((t) => t.folded).length > 0 ? 2 : 1,
      worst: Math.max(...m.tabs.map((t) => t.outside)),
    });

    // ⚠ スマホ幅(720px)は 1 枚ずつ出す配置で、タブの帯が別の形になる(`layout` の別の test が見る)── ここは 860px 以上
    if (w >= 860) {
      // ⑦ 🔴 **最後尾の「シェル」(別ウィンドウが塞がれたときの退避先)は、畳まれていても「⋯」から名前つきで開ける**(#274)。
      //    畳まれていない幅ではそのまま押せる。⚠ 状態を変えるので、他の検査のあとに置く(同じ起動に載せる ── 起動を増やさない)
      const shellTab = page.locator('[data-pkc-region="browse-tabs"] [data-pkc-browse="shell"]');
      if (m.tabs.some((t) => t.label === 'シェル' && t.folded)) {
        shellFolded += 1;
        await clickReal(page, '[data-pkc-region="browse-tabs"] [data-pkc-field="bar-more"]');
        await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="set-browse"][data-pkc-browse="shell"]');
      } else {
        await clickReal(page, shellTab);
      }
      await expect(page.locator('[data-pkc-browse-pane="shell"]'), `w=${w}: シェルのタブが開かない`).toBeVisible();
      // 探し方は端末に覚えられる(次の幅の起動で「いま開いているタブ」は畳まれないので、シェルのままだと別のタブが畳まれる)── フォルダへ戻しておく
      await openBrowse(page, 'filer');
    }
    /**
     * ⑧ 🔴 **左のペインの組み込みアプリが、ペインの外へはみ出さない**(#1442)。同じ起動に載せる(起動を増やさない)。
     * ⚠ 直す前の実測:「予定」の「週の始まり」の選択欄が 1440px で 3px、1024px で 37px ペインの右端を越えて切れていた。
     * 🔑 全部のタブを開いて数える(タブを追加した日もここが見る)。畳まれたタブは「⋯」を介さず押し所を直に押す
     *   (見るのは開いた後の版面で、「⋯」から開けることは上の⑦が見ている)。
     */
    if (w === 1440 || w === 1024) {
      const modes = await page
        .locator('[data-pkc-region="browse-tabs"] [data-pkc-browse]')
        .evaluateAll((els) => els.filter((e) => !(e as HTMLElement).hidden).map((e) => e.getAttribute('data-pkc-browse') ?? ''));
      expect(modes.length, `w=${w}: 左のタブを読めていない(空振り)`).toBeGreaterThan(5);
      for (const mode of modes) {
        // ⚠ いま開いているタブをもう一度押すと左のペインを畳む(#1982 ③-a-1)── 開いていなければ押す
        await openBrowse(page, mode);
        const pane = page.locator(`[data-pkc-browse-pane="${mode}"]`);
        await expect(pane, `w=${w}: 「${mode}」のペインが開かない`).toBeVisible();
        // ⚠ 中身が描かれる前に測らない(空のペインは「はみ出し 0」で緑になる)── 予定表は直す前にはみ出していた欄そのものを待つ
        // 🔴 #2177 段 2: 左のタブの予定表は標準のバー(1 段)── 週の始まりの欄は狭い幅では「⋯」へ回る(DOM には在り、印が付く)。
        //   バーが描かれたのを待ち、欄が「出ている」か「⋯ へ回っている」かのどちらかであることを見る(描かれていないを通さない)
        if (mode === 'schedule') {
          await expect(pane.locator('[data-pkc-field="schedule-toolbar"]'), `w=${w}: 予定表のバーが描かれていない`).toBeVisible();
          const ws = pane.locator('[data-pkc-field="schedule-week-start"]');
          await expect(ws, `w=${w}: 週の始まりの欄が描かれていない`).toHaveCount(1);
          const state = await ws.evaluate((e) => (e.getBoundingClientRect().width > 0 ? 'shown' : e.closest('[data-pkc-overflow]') !== null ? 'tucked' : 'lost'));
          expect(state, `w=${w}: 週の始まりの欄が出てもいないし「⋯」にも無い`).not.toBe('lost');
        }
        const m8 = await pane.evaluate((el) => {
          const box = (el.closest('[data-pkc-region="browse-host"]') ?? el).getBoundingClientRect();
          const out: string[] = [];
          let seen = 0;
          for (const child of el.querySelectorAll<HTMLElement>('*')) {
            const r = child.getBoundingClientRect();
            if (r.width === 0 || r.height === 0 || getComputedStyle(child).visibility === 'hidden') continue;
            seen += 1;
            if (r.right > box.right + 0.5 || r.left < box.left - 0.5)
              out.push(child.getAttribute('data-pkc-field') ?? child.getAttribute('data-pkc-action') ?? child.tagName);
          }
          return { over: [...new Set(out)], seen };
        });
        // ⚠ 見た要素が 0 個なら「はみ出し 0」は空振り(着地前レビュー ⚠1)
        expect(m8.seen, `w=${w}: 「${mode}」の中身を 1 つも測れていない(空振り)`).toBeGreaterThan(0);
        expect(m8.over, `w=${w}: 「${mode}」でペインの外へはみ出している`).toEqual([]);
        // 🔴 予定表の見せ方のボタンの角は、関係グラフの選ぶボタンと同じ段(直す前はここだけ丸い札)
        if (mode === 'schedule') {
          const r = await pane.locator('[data-pkc-field="schedule-modes"] button').first().evaluate((b) => getComputedStyle(b).borderTopLeftRadius);
          expect(r, `w=${w}: 予定表の見せ方のボタンが丸い札のまま`).toBe('3px');
        }
      }
      /**
       * ⑨ 🔴 **ランチャーの端が揃う**(#1442)。⚠ 1440px で見る ── 1024px ではペインが狭く、欄の既定の幅がたまたま一覧の
       *   右端の近くに来る(直す前でも揃って見える)。
       */
      if (w === 1440) {
        await page.evaluate(() => {
          (document.querySelector('[data-pkc-region="browse-tabs"] [data-pkc-browse="launcher"]') as HTMLElement).click();
        });
        const lp = page.locator('[data-pkc-browse-pane="launcher"]');
        const g = await lp.locator('[data-pkc-field="launcher-group"] button').first().evaluate((b) => {
          const r = b.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(b);
          return { left: r.left, textLeft: range.getBoundingClientRect().left };
        });
        expect(g.textLeft - g.left, '群の見出しが左に寄っていない(中央に浮いている)').toBeLessThan(16);
        // 🔴 欄は「+ リンクを追加」で畳んでいる(#1442 S3-2)── 開いてから寸法を見る
        await lp.locator('[data-pkc-field="launcher-add-open"]').click();
        const urlRight = await lp.locator('[data-pkc-field="launcher-add-url"]').evaluate((e) => e.getBoundingClientRect().right);
        const rowRight = await lp.locator('[data-pkc-action="open-tile"]').first().evaluate((e) => e.getBoundingClientRect().right);
        expect(Math.abs(urlRight - rowRight), `リンクを追加する欄の右端(${urlRight})が一覧の右端(${rowRight})と揃っていない`).toBeLessThan(6);
        // 「リンクを追加」は欄の右端に寄る / 説明の上下の間は余白の段(直す前は p の既定 ≒ 13px)
        const goRight = await lp.locator('[data-pkc-field="launcher-add-go"]').evaluate((e) => e.getBoundingClientRect().right);
        expect(Math.abs(goRight - urlRight), `「リンクを追加」が右端に寄っていない(${goRight} / ${urlRight})`).toBeLessThan(2);
        const leadTop = await lp.locator('[data-pkc-field="launcher-lead"]').evaluate((e) => parseFloat(getComputedStyle(e).marginTop));
        expect(leadTop, `説明の上の間が余白の段でない(${leadTop}px)`).toBeLessThanOrEqual(8);
      }
      // 次の幅の起動で覚えたタブが残らないように、フォルダへ戻しておく(上の⑦と同じ理由)。
      // ⚠ いま開いているタブを押すと左のペインを畳む(#1982 ③-a-1)── 開いていなければ押す
      await openBrowse(page, 'filer');
    }
  }
  // 🔴 #1982 ③-a-1: PC の版面(この掃く範囲はすべて PC)ではタブは縦のバーに居て、1 枚も畳まない
  //    (旧: 「シェル」が「⋯」の下へ畳まれる幅を見ていた ── 横に並ぶ版面はスマホの test が見る)
  expect(shellFolded, '縦のバーで「シェル」が畳まれた').toBe(0);

  // ⑤ 🔴 **空振り防止 ── これが旧稿に無かったもの。**
  //    掃いた範囲が「1 段の姿」と「折り返した姿」の**両方**をまたいでいること。
  //    ⚠ またいでいなければ、幅を並べても**同じ 1 つの姿**を何度も見ているだけで、
  //      旧稿(900px 1 点)と強さが変わらない。
  // ⚠ ここでの `rows` は「畳んだか」(1 = 全部見える / 2 = 畳んだ)── 段は上の④で全幅 1 に固定した
  const oneRow = seen.filter((s) => s.rows === 1);
  const wrapped = seen.filter((s) => s.rows > 1);
  expect(
    oneRow.length,
    `1 段の幅を 1 つも見ていない: ${JSON.stringify(seen)}`,
  ).toBeGreaterThan(0);
  // 🔴 縦のバーでは畳まない ── 掃いた全幅で「全部見える」(旧: 畳んだ幅も在ることを見ていた)
  expect(wrapped.length, `縦のバーでタブを畳んだ幅がある: ${JSON.stringify(seen)}`).toBe(0);

  // ⑥ 表ごと空にする変異を素通りさせない(2026-10-29 時点で 10 枚 ── 手書きは描いている間だけ出る)
  expect(BROWSE_TABS.length, 'タブの表が縮んでいる').toBeGreaterThanOrEqual(10);
});


/**
 * P8: **畳まない**(user 指示 2026-08-03「シンプルかつ高機能さ」)。
 *
 * ⚠ 以前は `取り込む▾ 書き出す▾ 整理▾ 表示▾` と `<details>` に畳んでいた。
 * 業務画面の作法では主要な導線は**全部見えている**ので、畳んだ形に戻ったら落とす。
 */
test('🔴 主要な導線が畳まれず、その場で押せる', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  expect(await page.locator('details').count(), '導線が畳まれている').toBe(0);
  /**
   * 左の列に残るもの ── よく押す / 押せないと詰まるもの。
   *
   * 🔴 **見る先を「いちばん下の帯」へ絞る**(2026-09-05、#722 P2-13)。
   * ⚠ 直す前は `[data-pkc-action="import-file"]` を器ごと探していたので、
   *   **空の一覧に出る「取り込む」が 2 つ目の押し口**になった瞬間に
   *   strict mode で落ちた ── 製品は正しく、**観測点が広すぎた**だけである
   *   (CLAUDE.md §1「面へスコープする」)。
   * 🔑 この test の主張は「**帯から畳まれていない**」なので、帯の中で見る。
   */
  for (const action of ['import-file', 'export-archive']) {
    await expect(
      page.locator(`[data-pkc-region="collection-bar"] [data-pkc-action="${action}"]`),
      `${action} が左の列の帯から消えている`,
    ).toBeVisible();
  }
  /**
   * 🔴 **書き出し 4 つは、右の列(何も選んでいないとき)で「畳んでいない」**
   * (#1017 段④a、2026-09-21)。⚠ 2026-09-20 まではここで設定の面を見ていたが、
   * `docs/development/ui-total-design-2026-09.md` §4.3 の裁定で移った ──
   * 「コレクションの操作は右の列に出す」。起動直後は何も選んでいないので、
   * 遷移せずにそのまま見える。
   */
  // 🔴 2026-11-03(#1029 / #501): 書き出し系は「書き出す ▾」1 つに畳んだ。ボタンが見え、押すと 4 つとも一覧に並ぶ
  await expect(
    page.locator('[data-pkc-field="collection-pane"] [data-pkc-action="open-collection-export-menu"]'),
    '「書き出す ▾」が右の列で見えていない',
  ).toBeVisible();
  await clickReal(page, '[data-pkc-field="collection-pane"] [data-pkc-action="open-collection-export-menu"]');
  for (const action of [
    'export-html',
    'export-portable',
    'export-markdown',
  ]) {
    await expect(
      page.locator(`[data-pkc-region="context-menu"] [data-pkc-action="${action}"]`),
      `${action} が「書き出す ▾」の一覧に無い`,
    ).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="context-menu"]')).toHaveCount(0);
  /**
   * 🔴 **移した先でも「畳んでいない」**(#239、user 指示 2026-08-17)。
   *
   * ⚠ 逃がすことと畳むことは違う ── 設定は面(region)なので、開けば
   * **見えて押せる**。ここを見ないと「設定へ移した」と称して**実は消えていた**を
   * 素通りさせる(押す口が消えて受け手だけ残る形は、こちらの検査に 1 つも鳴らない)。
   */
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  for (const action of ['purge-orphan-assets']) {
    await expect(
      page.locator(`[data-pkc-action="${action}"]`),
      `${action} が設定の面でも見えていない`,
    ).toBeVisible();
  }
  /**
   * ⚠ **書き出し 4 つは設定の面にはもう無い**(空振り防止 ── 移し忘れで
   * 「両方に在る」を見逃さない)。
   * 🔑 **設定の面(region)の中だけ**を見る ── 右の列(コレクション面)は
   * `viewMode` に関わらず DOM に常駐しているので、page 全体で数えると
   * そちらの分まで拾って「消えていない」と誤検知する(CLAUDE.md §1「面へ
   * スコープする」)。
   */
  // 🔴 **2026-09-21(#1017 段③-1)に「保存領域」へ改名した**(旧「書き出しと片づけ」)。
  const settingsRegion = page.locator('[data-pkc-region="settings-storage"]');
  for (const action of ['export-html', 'export-portable', 'export-markdown', 'export-structure']) {
    await expect(
      settingsRegion.locator(`[data-pkc-action="${action}"]`),
      `${action} が設定の面にまだ残っている`,
    ).toHaveCount(0);
  }
  // 押せること(覆われていない)まで見る ── 見えていても押せない配置がある
  await clickReal(page, '[data-pkc-action="purge-orphan-assets"]');
  /**
   * ⚠ ここは「押せること」だけを見る面。未参照が 0 件なら**知らせるだけ**の形で
   *   開くので、閉じる口は `dialog-ok` 1 つである(#299 段③ ── 1 稿目は
   *   `cancel` を押そうとして「隠れている」で落ちた)。
   * 🔴 **どの形が出たかを必ず見る**(#299 段⑤。着地前レビュー R12)── 文面を
   *   見ずに `ok` を押すだけだと、この spec の前段が変わって未参照が 1 件でも
   *   出た瞬間、**黙って本当に削除を実行する**(しかも緑のまま)。
   *   他の 3 面(`attach` / `import` / `multi-tab`)は文面を pin しており、
   *   ここだけ非対称だった。
   */
  expect(await answerAppDialog(page, 'ok'), '知らせるだけの形で開いていない').toContain(
    'どのノートからも使われていない添付はありません',
  );
});

/**
 * P7b 段⑨c: **導線の再考**(user 指示 2026-08-03
 * 「PKC2 の導線設計も再考する形で実装してください」)。
 *
 * 🔴 PKC3 には**検索・絞り込みの導線が 1 つも無かった** ── ノートが増えたときに
 * 真っ先に要るのは「作る」ではなく「探す」である。サイドバーの先頭をそこに充てた。
 */
test('🔴 一覧を絞り込める(探す導線)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);
  for (const name of ['りんご', 'みかん', 'りんごジャム']) {
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-title"]').fill(name);
    await clickReal(page, '[data-pkc-action="commit-edit"]');
  }
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(3);

  // 絞り込むと**行が減る**(隠すのではなく外す)
  const box = page.locator('[data-pkc-field="entry-filter"]');
  await expect(box).toBeVisible();
  await box.fill('りんご');
  await expect(rows).toHaveCount(2);
  await box.fill('みかん');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('みかん');

  // ⚠ **大文字小文字を問わない**(題名は日本語だけではない)
  await box.fill('');
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('Apple Pie');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await box.fill('apple');
  await expect(rows).toHaveCount(1);

  // 消せば全部戻る(絞り込みは**捨てていない**)
  await box.fill('');
  await expect(rows).toHaveCount(4);
});

/**
 * P8: 種別は**チップ**で出す(裸の単漢字を地の文の前に置かない)。
 * ⚠ 旧実装は CSS の `::before` で「文 」を生やしており、`<tr>` に当たると
 * **匿名セルができてファイラの表が 1 列ずれ、全ヘッダが嘘になっていた**。
 */
test('🔴 種別はチップで出る(地の文に裸の記号を混ぜない)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('印の確認');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const row = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first();
  // ① チップが**要素として**在る(CSS の生成文字ではない)
  await expect(row.locator('[data-pkc-chip]')).toBeVisible();
  // ② 題名は題名だけ ── 記号が混ざっていない
  await expect(row.locator('[data-pkc-field="title"]')).toHaveText('印の確認');
  // ③ 🔴 `::before` の生成文字が**どこにも生えていない**
  const generated = await page.evaluate(() =>
    [...document.querySelectorAll('[data-pkc-archetype]')]
      .map((el) => getComputedStyle(el, '::before').content)
      .filter((c) => c && c !== 'none' && c !== 'normal' && c !== '""'),
  );
  expect(generated, 'archetype に生成文字が残っている').toEqual([]);
});

/**
 * P8: 配色は 9 つ(user 指示 2026-08-03「github と solarized と Dracula と Nord は欲しい」)。
 *
 * 🔴 「属性が付いた」で止めない ── **実際に色が変わる**ところまで見る。
 * ⚠ この test が無かったせいで、`main.ts` に `light | dark` だけを通す古いガードが
 * 残っていることに**スクリーンショットを見るまで気づかなかった**(選んでも何も
 * 起きない = 9 つ中 7 つが死んでいた)。
 */
test('🔴 配色を選ぶと実際に色が変わる(全テーマ)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);
  // ⚠ 配色は**設定の画面**にある(user 指示 2026-08-03「普段から必要ではない」)
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  const select = page.locator('[data-pkc-field="theme-select"]');
  // ⚠ 'auto'(OS に合わせる)は配色ではない ── 選ぶと OS の明暗の配色になるので、
  //    色の重複検査の外に置く(専用の検査は theme-boot.smoke.spec.ts)
  const ids = (
    await select.evaluate((el) => [...(el as HTMLSelectElement).options].map((o) => o.value))
  ).filter((id) => id !== 'auto');
  expect(ids.length, '配色が少なすぎる').toBeGreaterThanOrEqual(9);

  const seen = new Map<string, string>();
  for (const id of ids) {
    await select.selectOption(id);
    await expect(page.locator(`html[data-pkc-theme="${id}"]`)).toBeAttached();
    const bg = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    // 🔴 **どれかと同じ色**なら、その配色は効いていない(既定に落ちている)
    const dup = [...seen.entries()].find(([, v]) => v === bg);
    expect(dup, `配色 ${id} が ${dup?.[0]} と同じ色 ── 効いていない`).toBeUndefined();
    seen.set(id, bg);
  }

  // 覚えていること(再読込しても選んだ配色のまま)
  await select.selectOption('nord');
  await page.reload();
  await expect(page.locator('[data-pkc-slot="root"][data-pkc-boot="ready"]')).toBeAttached();
  await expect(page.locator('html[data-pkc-theme="nord"]')).toBeAttached();
  // 設定を開き直すと、覚えている配色が選ばれている
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(page.locator('[data-pkc-field="theme-select"]')).toHaveValue('nord');
});

/**
 * P8 段④: 図案を入れても**ボタンの大きさが変わらない**。
 *
 * > user 指示 2026-08-03「**絵文字を使うとボタンの高さが合わないから、
 * > UI デザインとしてボタンサイズ揃えはしてください**」
 *
 * ⚠ 「絵文字が出ている」で止めない ── 出ていても**高さがばらつく**のが指摘の中身。
 */
test('🔴 図案つきボタンの高さが揃っている', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);
  const sizes = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '[data-pkc-region="collection-bar"] button:not([data-pkc-field="bar-more"]):not([hidden])',
      ),
    ].map((b) => ({
      h: Math.round(b.getBoundingClientRect().height),
      // ⚠ 同期の LED(#2160)は図案でなく状態の点(`sync-led`)を出す ── 図案の規則の検査からは外し、高さは揃えて見る
      led: (b.getAttribute('data-pkc-field') ?? '').startsWith('sync-indicator'),
      /**
       * ⚠ 図案は **書体の 1 文字**になった(#770 段①)── 器の `textContent` は**空**で、
       *   絵を出しているのは CSS の `::before` である。だから**規則が焼かれているか**を
       *   `::before` の中身で見る(属性が在るだけでは、焼き忘れた日に空振りする)。
       * 🔴 **「描かれている」とは書かない**(2026-09-11、着地前レビュー 7)── この帯の
       *   器は `app.css` の `[data-pkc-region='collection-bar'] [data-pkc-icon]` で
       *   **`display: none`** である(狭い帯なので図案を出さない)。⚠ `::before` の
       *   `content` は `display: none` でも計算されるので値は返るが、
       *   **画面には 1 ドットも出ていない**。
       * 🔑 ここが守るのは「**この帯のボタンが全部同じ高さか**」であって、
       *   絵が見えることではない ── 見えることは `icon-font.smoke.spec.ts` が見る。
       */
      icon: ((): boolean => {
        const span = b.querySelector('[data-pkc-icon]');
        if (span === null) return false;
        const content = getComputedStyle(span, '::before').content;
        return content !== '' && content !== 'none' && content !== 'normal';
      })(),
    })),
  );
  expect(sizes.length).toBeGreaterThanOrEqual(5);
  // ① 図案の**規則が焼かれている**(空振り防止 ── 器ごと無ければ高さは当然揃う)
  expect(sizes.filter((s) => !s.led).every((s) => s.icon), '図案の規則が当たっていないボタンがある').toBe(true);
  expect(sizes.filter((s) => s.led).length, '前提: 同期の LED が帯に無い').toBe(1);
  // ② 高さが**全部同じ**
  expect(new Set(sizes.map((s) => s.h)).size, `高さがばらついている: ${JSON.stringify(sizes.map((s) => s.h))}`).toBe(1);
});

/**
 * P8 段④: **境界線は共有し、余白は置かない**(user 指示 2026-08-03)。
 * ⚠ 面ごとに border を持たせると、隣り合わせで **2px の線**になる。
 */
test('🔴 面の境界は線でなく地の段差(隙間 0・帯 4px・面は枠を持たず、机と紙の色が違う)(#1982 段 2)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);
  const gap = await page.evaluate(() => {
    const s = document.querySelector('[data-pkc-region="sidebar"]')!.getBoundingClientRect();
    const d = document.querySelector('[data-pkc-region="detail"]')!.getBoundingClientRect();
    const g = document
      .querySelector('[data-pkc-region="pane-grip"][data-pkc-pane="sidebar"]')!
      .getBoundingClientRect();
    const cs = getComputedStyle(document.querySelector('[data-pkc-region="sidebar"]')!);
    return {
      toGrip: Math.round(g.left - s.right),
      grip: Math.round(g.width),
      fromGrip: Math.round(d.left - g.right),
      border: cs.borderRightWidth,
      desk: cs.backgroundColor,
      paper: getComputedStyle(document.querySelector('[data-pkc-region="detail"]')!).backgroundColor,
    };
  });
  /**
   * 🔴 **線は 1 本ずつ**(user 指示 2026-08-03「境界線は全て共有」)。
   * ⚠ 2026-08-15 に**掴む帯**が面と面のあいだへ入った(user 指示「センターペインの
   * 上を潰しすぎ」)ので、見る場所は「面と面」から「**面と帯**」×2 に変わった ──
   * 守る中身は同じである(隣り合う要素のあいだが 1px を超えない = 2 重線を作らない)。
   * ⚠ 帯の幅も pin する ── 黙って太る帯にしない。
   */
  // 🔴 #1982 段 2: 1px の線の隙間はやめた。面と帯は隙間なく接し、区切りは地の段差(机 ≠ 紙)
  expect(gap.toGrip, `左の面と帯の間が ${gap.toGrip}px`).toBe(0);
  expect(gap.fromGrip, `帯と本文の間が ${gap.fromGrip}px`).toBe(0);
  expect(gap.desk, '机と紙が同じ色(段差が無い)').not.toBe(gap.paper);
  // 🔴 2026-11-22(実機の崩れ。user 指示「目立ちすぎ・幅取りすぎ」): 見た目の帯は 8px → 4px(掴む当たりは `::before` で 10px)
  expect(gap.grip, `掴む帯が ${gap.grip}px(太りすぎ)`).toBe(4);
  // 面そのものは border を持たない(持つと 1px + 1px = 2px になる)
  expect(gap.border, 'サイドバーが自前の境界線を持っている').toBe('0px');
});

/**
 * P8 段⑫: 🔴 **一覧のスクロールも殺さない**。
 *
 * > user 指示 2026-08-03「**サイドバーも同じ、スクロールが発生するすべての画面が
 * > 対象だよ**」
 *
 * 🔴 直す前に測った実測(`✗` が飛んでいたもの):
 * ```
 * 一覧: 追記で再描画      ✓ 保つ      ← 行を再利用しているので元から平気
 * 一覧: 絞り込み → 戻す   ✗ 飛ぶ (250 → 0)
 * フォルダ: 絞り込み      ✗ 飛ぶ (250 → 0)
 * ```
 * 絞り込むと中身が縮んで `scrollTop` が 0 に丸められ、戻しても 0 のままだった。
 *
 * ⚠ 面の中を playwright でクリックしない ── `scrollIntoViewIfNeeded` が走って
 * **計器が自分でスクロールを潰す**(この罠で 1 度誤診した)。操作は面の外から。
 */
test('🔴 左の列のスクロール: 絞り込みを戻しても、タブを往復しても位置が残る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 700 });
  await gotoApp(page);

  // 一覧が溢れるだけ作る。
  // ⚠ **件数を増やした**(P10)── 上下の帯を撤去して左の列が 46px 高くなったので、
  //    24 件では溢れが 89px しか無く、`scrollTop = 200` が届かなくなった(実測)。
  //    ⚠ 絶対値で park するのをやめ、**溢れ量に対する相対**で置く(下記)
  for (let i = 0; i < 32; i++) {
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-title"]').fill(`ノート ${i}`);
    await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  }

  const host = page.locator('[data-pkc-region="browse-host"]');
  // ⚠ フォルダの面も同じ器の中に居る(隠れているだけ)── 行は一覧に絞って数える
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  const shape = await host.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(shape.sh, '一覧が溢れていない(観測の前提が崩れている)').toBeGreaterThan(shape.ch + 50);

  // 🔴 最後のノートを作った直後は、左の列が「開いたノートへ付いていく」送り(最下端へ)をまだ続けている。
  //    その途中で park すると、後から送りが勝って最下端へ引き戻され、前提が崩れる(間欠で落ちた)。
  //    ⚠ 固定 sleep ではなく、scrollTop / scrollHeight が 4 フレーム続けて動かなくなるまで待つ。
  await host.evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        let last = '';
        let still = 0;
        const tick = (): void => {
          const now = `${el.scrollTop}/${el.scrollHeight}`;
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 4) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );

  /**
   * 溢れの真ん中あたりへ置く(端だと「戻った」と「動いていない」が区別できない)。
   * ⚠ **置いた位置の `scroll` が届くまで待つ** ── 一覧は位置を `scroll` イベントで覚える(`scroll-memory.ts`。
   *   描き直しの中で `scrollTop` を読まない作り)。`scroll` は次の描画で届くので、置いた直後に絞り込むと、
   *   負荷で描画が遅れた回は**覚える前**に面が替わり、戻したときに古い位置へ飛ぶ(全量・並列で実際に落ちた: 308px)。
   *   user の手の送りは `scroll` を出し続けるので、この順番にはならない ── 観測の順番の問題である。
   */
  const parkMiddle = (): Promise<number> =>
    host.evaluate(
      (el) =>
        new Promise<number>((resolve) => {
          const to = Math.floor((el.scrollHeight - el.clientHeight) / 2);
          if (el.scrollTop === to) {
            resolve(el.scrollTop);
            return;
          }
          el.addEventListener('scroll', () => resolve(el.scrollTop), { once: true });
          el.scrollTop = to;
        }),
    );
  const parked = await parkMiddle();
  // ⚠ 端に張り付いていないこと(0 でも最下端でもない = 記憶する意味がある位置)
  expect(parked, 'park した位置が先頭のまま(観測の前提が崩れている)').toBeGreaterThan(20);
  expect(
    await host.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
    'park した位置が最下端(戻り先と区別できない)',
  ).toBeGreaterThan(20);

  // ① 🔴 絞り込んで戻す(入力欄は面の外なので、計器はスクロールしない)
  await page.locator('[data-pkc-field="entry-filter"]').fill('ノート 1');
  await expect(rows.first()).toBeVisible();
  await page.locator('[data-pkc-field="entry-filter"]').fill('');
  await expect(rows).toHaveCount(32);
  expect(
    Math.abs((await host.evaluate((el) => el.scrollTop)) - parked),
    '絞り込みを戻したら先頭へ飛んだ',
  ).toBeLessThan(30);

  // ② 🔴 タブを往復する(面が**同じ器**を使い回している)── 予定へ出て、フォルダへ戻る
  await openBrowse(page, 'schedule');
  // ⚠ **予定側を別の位置にしてから**戻る ── 同じ位置のままだと、
  //    面ごとに覚えていない実装(器の位置を持ち回すだけ)でも通ってしまう
  //    (変異試験で実際に素通りした)
  await host.evaluate((el) => (el.scrollTop = 0));
  await openBrowse(page, 'filer');
  await expect(rows).toHaveCount(32);
  expect(
    Math.abs((await host.evaluate((el) => el.scrollTop)) - parked),
    'タブを往復したら位置が混ざった(面ごとに覚えていない)',
  ).toBeLessThan(30);

  // ③ ⚠ **絞り込んだ結果は先頭から**(探しているのだから、そこは動いて正しい)
  await page.locator('[data-pkc-field="entry-filter"]').fill('ノート 2');
  await expect(rows.first()).toBeVisible();
  expect(
    await host.evaluate((el) => el.scrollTop),
    '絞り込んだ結果を途中から見せている',
  ).toBeLessThan(30);

  // ④ 🔴 1 件足しても、既存の行は作り直されず、位置も動かない(#1087)
  //    ── 直す前は全行を作り直していた(5,700 件で 2.7 秒・約 +185〜190 MB)。起動を増やさず、同じ道中に足す。
  await page.locator('[data-pkc-field="entry-filter"]').fill('');
  await expect(rows).toHaveCount(32);
  const parked2 = await parkMiddle();
  expect(parked2, 'park した位置が先頭のまま(観測の前提が崩れている)').toBeGreaterThan(20);
  // 行の node に目印を付けて、足した後も同じ node かを見る(作り直されると目印が消える)
  await rows.nth(10).evaluate((el) => el.setAttribute('data-probe-kept', '1'));
  await createEntry(page, 'text');
  // 🔴 既定の題名は「日付 ノート 番号」(#1657)── 直す前は今日 1 件目でも大きな数が付いた
  await expect(
    page.locator('[data-pkc-field="editor-title"]'),
    '既定の題名が「YYYY-MM-DD ノート N」の形でない',
  ).toHaveValue(/^\d{4}-\d{2}-\d{2} ノート \d+$/);
  await page.locator('[data-pkc-field="editor-title"]').fill('足した 1 件');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await expect(rows).toHaveCount(33);
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: '足した 1 件' }),
  ).toBeVisible();
  expect(
    await page.locator('[data-pkc-region="filer-table"] [data-probe-kept="1"]').count(),
    '1 件足しただけで既存の行を作り直した',
  ).toBe(1);
  /**
   * 🔴 旧い期待(1 件足しても位置が動かない)は、台帳 #1852 束 C2 で**意図して変わった**:
   * 足した 1 件は開いて(選んで)いるノートで、行が画面の外(一覧の下)にあるので、見える所まで送る(依頼 277)。
   * 観測点は①足した行が一覧の画面の中に見えている ②既存の行は作り直されていない(上の目印)。
   * ⚠ 位置が「動かない」ことそのものを守りたかったのではなく、**全行の作り直し**を止めたかった(#1087)。
   */
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: '足した 1 件' }),
    '足した行(開いているノート)が一覧の画面の中に見えていない',
  ).toBeInViewport();

  // ⑤ 🔴 題名を変えた直後の「元に戻す」(#1657)と、検索欄の Esc(#1650)── 起動を増やさず同じ道中で
  const added = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: '足した 1 件' });
  await clickReal(page, added);
  await page.keyboard.press('F2');
  const renameInput = page.locator('[data-pkc-field="row-rename"]');
  await expect(renameInput, '名前を変える欄が出ない').toBeVisible();
  await renameInput.fill('改名した 1 件');
  await renameInput.press('Enter');
  const undo = page.locator('[data-pkc-field="status-undo"]');
  await expect(undo, '題名を変えたのに「元に戻す」が出ない').toBeVisible();
  await expect(undo).toHaveText('元に戻す');
  await clickReal(page, undo);
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: '足した 1 件' }),
    '「元に戻す」を押しても元の題名に戻らない',
  ).toHaveCount(1);
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: '改名した 1 件' }),
  ).toHaveCount(0);

  const filter = page.locator('[data-pkc-field="entry-filter"]');
  await filter.fill('足した');
  await filter.press('Escape');
  await expect(filter, '検索欄で Esc を押しても打った字が消えない').toHaveValue('');
  await expect(rows, 'Esc で字を消したのに一覧が絞られたまま').toHaveCount(33);

  /**
   * ⑥ 🔴 **数十件の一覧の途中で 2 件に印を付けると、選択のバーが一覧の下端に貼り付いて見えている**
   * (台帳 #1852 束 C2 / 依頼 82-1)。直す前は、バーは最後の行の下にあるので、途中で選ぶと画面の外だった。
   * ⚠ 起動を増やさず、33 件ある この道中に足す。観測点は①バーの下端が一覧の画面の下端に接している
   * ②**その位置は一番下まで送った位置ではない**(前提 ── 最後の行の下に居るだけなら貼り付いていなくても通る)
   * ③ 2 件の間は上下ボタンが出ず、1 件に戻すと出る(依頼 82-2)。
   * ⚠ 面の中を押すと計器が自分でスクロールするので、画面に見えている上寄りの行を選んで押す。
   */
  await host.evaluate((el) => (el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2)));
  const pick = await host.evaluate((el) => {
    const hb = el.getBoundingClientRect();
    const all = [
      ...el.querySelectorAll<HTMLElement>('[data-pkc-region="filer-table"] [data-pkc-entry]'),
    ];
    // 上から 1/3 以内に全体が見えている行(下のバーの下に隠れない行)
    return all
      .map((r, i) => ({ i, b: r.getBoundingClientRect() }))
      .filter(({ b }) => b.top > hb.top + 4 && b.bottom < hb.top + hb.height / 3)
      .map(({ i }) => i);
  });
  expect(pick.length, '上寄りに見えている行が 2 つ無い(観測の前提が崩れている)').toBeGreaterThanOrEqual(2);
  await rows.nth(pick[0]!).click();
  await rows.nth(pick[1]!).click({ modifiers: ['ControlOrMeta'] });
  const bar = page.locator('[data-pkc-region="filer-move"]');
  await expect(bar, '選んだのにバーが貼り付く印を持たない').toHaveAttribute('data-pkc-bulk', '');
  await expect(page.locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-marked]')).toHaveCount(2);
  // 🔴 #1038 A1 の退行の pin: 選んだノートの書き出しをボタン 2 つ並べると、狭い左の列で帯が 7 行 205px に伸び、
  //    高さ 700 の窓で貼り付かなくなった。「書き出す ▾」1 つにして 5 行(A1 前と同じ)に保つ。
  const barRows = await bar.evaluate((b) => new Set([...b.querySelectorAll('button')].map((x) => Math.round(x.getBoundingClientRect().top))).size);
  expect(barRows, `選択のバーが ${barRows} 行に伸びている(A1 前は 5 行)`).toBeLessThanOrEqual(5);
  const stick = await page.evaluate(() => {
    const h = document.querySelector<HTMLElement>('[data-pkc-region="browse-host"]')!;
    const b = document.querySelector<HTMLElement>('[data-pkc-region="filer-move"]')!;
    return {
      gap: Math.round((h.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom) * 10) / 10,
      barH: b.getBoundingClientRect().height,
      toEnd: h.scrollHeight - h.clientHeight - h.scrollTop,
    };
  });
  expect(stick.toEnd, '一番下まで送った位置にいる(貼り付いていなくても見える ── 観測の前提が崩れている)').toBeGreaterThan(
    stick.barH + 20,
  );
  expect(Math.abs(stick.gap), `バーが一覧の下端に貼り付いていない(下端との差 ${stick.gap}px)`).toBeLessThanOrEqual(2);
  await expect(bar, 'バーが画面の中に見えていない').toBeInViewport();
  await expect(
    page.locator('[data-pkc-field="order-nudge"]'),
    '2 件選んでいるのに上下ボタンが出ている',
  ).toHaveCount(0);
  await rows.nth(pick[1]!).click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-marked]')).toHaveCount(1);
  await expect(
    page.locator('[data-pkc-field="order-nudge"]'),
    '1 件に戻したのに上下ボタンが出ない(対照群)',
  ).toHaveCount(1);

  /**
   * ⑦ 🔴 **一覧で Home / End / PageDown / PageUp を押すと、見えている順で選ぶ行が動く**(依頼 337)。
   * 観測点は印の付いた行の**並びの番号**(上から何番目か)── 印の付く行が変わったことで見る。
   * PageDown は 1 画面ぶん(行の数ぶん ─ 1)なので、2 行目以降・最後の行の手前で、端では止まる。
   */
  const markedIndex = (): Promise<number> =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-pkc-region="filer-table"] tbody tr')].findIndex((r) =>
        r.hasAttribute('data-pkc-marked'),
      ),
    );
  await rows.nth(pick[0]!).click();
  await page.keyboard.press('Home');
  await expect.poll(markedIndex, 'Home で先頭の行を選べていない').toBe(0);
  await page.keyboard.press('PageDown');
  await expect.poll(markedIndex, 'PageDown で 1 画面ぶん進んでいない').toBeGreaterThanOrEqual(3);
  const afterPage = await markedIndex();
  expect(afterPage, 'PageDown が最後の行まで飛んでいる(1 画面ぶんではない)').toBeLessThan(32);
  await page.keyboard.press('End');
  await expect.poll(markedIndex, 'End で最後の行を選べていない').toBe(32);
  await page.keyboard.press('PageDown');
  await expect.poll(markedIndex, '最後の行で PageDown を押すと巻き戻る(端で止まらない)').toBe(32);
  await page.keyboard.press('PageUp');
  await expect.poll(markedIndex, 'PageUp で 1 画面ぶん戻っていない').toBeLessThanOrEqual(29);

  expect(errors).toEqual([]);
});

/**
 * P8 段⑱: 🔴 **幅が足りなくても操作は消さない**(レビュー H)。
 *
 * 🔴 直す前: 1100px 以下で付随情報を `display:none` にしていたので、
 * その面が持つ **書き出す / 履歴 / 削除**に到達する導線が画面から消えていた
 * (キーボードでも届かない)。幅が足りないなら**場所を変える**のであって、
 * 操作を無くしてよい理由にはならない。
 *
 * ⚠ 観測点は「要素が在るか」ではなく「**押せるか**」── `display:none` の
 * 要素は DOM に在るので、存在だけ見ると直す前でも緑になる。
 */
test('🔴 狭い画面でも「書き出す / 履歴 / 削除」に手が届く', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 800 });
  await gotoApp(page);
  /**
   * ⚠ **先に畳む** ── この test は途中で 700px まで狭めるが、そこでは
   *   お知らせが画面いっぱいに出る(user 裁定 2026-09-02)ので、残したままだと
   *   「情報」を押す口ごと覆われる。
   */
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('狭い画面');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  // 🔴 右の列は常用 4 つ + 「その他 ▾」(#1982 段 1)── 手が届く対象はその 4 つ
  const ACTIONS = ['start-edit', 'copy-entry-link', 'open-note-window', 'open-inspector-more'];
  for (const width of [1440, 1024, 900, 700]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(120);
    /**
     * 🔴 **700px は「情報」を押してから見る**(#632 段①)。
     * ⚠ スマホ用画面では 1 枚ずつ出すので、情報の面は**押すまで出ない** ──
     *   だが主張は 1 文字も変わっていない:**その 3 つに手が届くこと**である。
     *   届き方が「同じ画面に見えている」から「1 回押せば出る」に変わっただけで、
     *   ⚠ 押しても出ないなら**ここで落ちる**(押す口も観測点に入っている)。
     */
    /**
     * 🔴 **1100px 以下は「情報」を押してから見る**(#703。2026-09-05)── タブレットの幅でも
     *   情報は畳んだ状態で開き、本文の上の「情報」で本文に重ねて出す。主張は変わらない:
     *   **その 3 つに手が届くこと**。⚠ 既に出ている回(スマホへ狭めたときに `open` が
     *   引き継がれる)は押さない ── 押すとタブレットでは閉じる(トグル)。
     */
    if (width <= 1100 && !(await page.locator('[data-pkc-region="inspector"]').isVisible()))
      await clickReal(page, '[data-pkc-field="phone-info"]');
    for (const a of ACTIONS) {
      const el = page.locator(`[data-pkc-region="inspector"] [data-pkc-action="${a}"]`).first();
      await expect(el, `${width}px で ${a} が画面から消えた`).toBeVisible();
      // ⚠ **押せる場所に居る**ことまで見る(0 幅・画面外だと押せない)
      const box = await el.boundingBox();
      expect(box, `${width}px で ${a} に大きさが無い`).not.toBeNull();
      expect(box!.width, `${width}px で ${a} が潰れている`).toBeGreaterThan(8);
      expect(box!.height).toBeGreaterThan(8);
    }
  }

  expect(errors).toEqual([]);
});

/**
 * 🔴 **タブレットの幅(721〜1100px)では、情報は畳んだ状態で開き、押すと本文に重なる**
 * (#703。user 裁定 2026-09-04 案 A)。
 *
 * ## 直す前(2026-09-05 実測)
 *
 * 情報ペインが本文の下に寝て 30vh を常に取り、768×1024 で本文 592px(58%)/ 1024×768 で
 * 424px(55%)。1024×768 では「探す」欄が並び順の選択に押されて **56px**(「:」1 字ぶん)。
 *
 * ## ここで見るもの(2 つの窓で同じ主張)
 *
 * ① 開いた直後、本文の器が窓の高さの 60% 以上・情報は出ていない
 * ② 「情報」を押すと情報が**本文のマスに重なって**出る(x が本文の列、幅が本文と同じ)
 * ③ もう一度押すと閉じる(片道にしない)
 * ④ 「探す」欄に 8 字打って全部見える(`scrollWidth <= clientWidth`)
 */
for (const [w, h] of [
  [768, 1024],
  [1024, 768],
] as const) {
  test(`🔴 タブレット ${w}×${h}: 情報は畳んで開き、「情報」で本文に重なり、もう一度で閉じる (#703)`, async ({
    page,
  }) => {
    const errors = collectPageErrors(page);
    await page.setViewportSize({ width: w, height: h });
    await gotoApp(page);
    await dismissAnnounce(page);
    await createEntry(page, 'text');
    await clickReal(page, '[data-pkc-region="phone-bar"] [data-pkc-action="commit-edit"]');

    await expect(page.locator('[data-pkc-region="shell"]'), 'タブレットの版面になっていない').toHaveAttribute(
      'data-pkc-layout',
      'tablet',
    );
    const inspector = page.locator('[data-pkc-region="inspector"]');
    await expect(inspector, '開いた直後から情報が出ている(本文の下に寝ている)').toBeHidden();
    const body = (await page.locator('[data-pkc-region="detail"]').boundingBox())!;
    expect(
      body.height / h,
      `本文の器が窓の 6 割に届かない(${Math.round(body.height)}px / ${h}px)`,
    ).toBeGreaterThanOrEqual(0.6);

    // ② 押すと本文のマスに重なる
    await clickReal(page, '[data-pkc-field="phone-info"]');
    await expect(inspector, '「情報」を押しても出ない').toBeVisible();
    const center = (await page.locator('[data-pkc-region="center"]').boundingBox())!;
    const info = (await inspector.boundingBox())!;
    expect(Math.abs(info.x - center.x), `情報が本文の列に重なっていない(x ${info.x} / 本文 ${center.x})`).toBeLessThan(2);
    expect(Math.abs(info.width - center.width), '情報の幅が本文と違う').toBeLessThan(2);
    expect(info.height / h, '情報が画面の半分も無い(30vh の帯のまま)').toBeGreaterThan(0.5);
    // 情報の中の操作に手が届く(押せる場所に居る)
    await expect(page.locator('[data-pkc-region="inspector"] [data-pkc-action="open-inspector-more"]')).toBeVisible();

    // ③ もう一度で閉じる ── 「情報」は出したまま(居る場所へ行くボタンではなく、閉じる口)
    await clickReal(page, '[data-pkc-field="phone-info"]');
    await expect(inspector, 'もう一度押しても閉じない(片道)').toBeHidden();

    // ④ 探す欄に 8 字
    const filter = page.locator('[data-pkc-field="entry-filter"]');
    await filter.fill('12345678');
    const fits = await filter.evaluate((el) => ({
      fits: el.scrollWidth <= el.clientWidth,
      w: Math.round(el.getBoundingClientRect().width),
    }));
    expect(fits.fits, `探す欄に 8 字が入らない(幅 ${fits.w}px)`).toBe(true);

    expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
  });
}

/**
 * ⚠ **対照群(#703)── 1440×900 は 3 列のまま**:情報は右の列に出ていて、帯は出ない。
 * 🔑 これが無いと「いつでも畳んで開く」実装が上を満たして通る。
 */
test('⚠ 1440×900 では情報は右の列に出たままで、帯は出ない (#703 対照群)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  expect(
    await page.locator('[data-pkc-region="shell"]').getAttribute('data-pkc-layout'),
    '広い窓に版面の印が付いた',
  ).toBeNull();
  const info = (await page.locator('[data-pkc-region="inspector"]').boundingBox())!;
  const center = (await page.locator('[data-pkc-region="center"]').boundingBox())!;
  expect(info.width, '情報が出ていない').toBeGreaterThan(100);
  expect(info.x, '情報が本文の右に居ない').toBeGreaterThanOrEqual(center.x + center.width);
  await expect(page.locator('[data-pkc-region="phone-bar"]'), '広い窓に帯が出ている').toBeHidden();
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * P8 段⑱: 🔴 **図を器いっぱいに引き伸ばさない**(レビュー H)。
 * 直す前は 2 節点の図が 875×1286px を占めていた。
 */
test('🔴 小さい図は小さいまま置かれる(器いっぱいに広げない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('小さい図');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill('```mermaid\ngraph TD\n  A-->B\n```\n');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  const host = page.locator('[data-pkc-field="detail-body"] [data-pkc-mermaid-src]');
  await expect(host).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });
  const size = await host.evaluate((h) => {
    const img = h.querySelector('img')!;
    // ⚠ **器は本文欄**(親)── `[data-pkc-mermaid-src]` 自身は `display: table` で
    //    中身に合わせて縮むので、そこを測ると「図と同じ幅」しか返らず、
    //    **どんな実装でも比が 1 未満にならない = 何も守らない**(実際に踏んだ)
    const box = h.parentElement!;
    return { w: img.clientWidth, hostW: box.clientWidth, natural: img.naturalWidth };
  });
  expect(size.hostW, '器が狭すぎて観測にならない').toBeGreaterThan(400);
  // 🔴 2 節点の図が器の幅いっぱいを占めない
  expect(size.w, `図が器いっぱいに広がっている(${size.w} / 器 ${size.hostW})`).toBeLessThan(
    size.hostW * 0.9,
  );
  expect(size.w, '図が消えた').toBeGreaterThan(10);

  // 🔴 **焼いた実寸で置く** ── 焼いた大きさと置く大きさがずれると、
  //    ぼやける(引き伸ばし)か切れる。dpr=1 なので natural と一致するのが正
  expect(size.w, `焼いた実寸で置いていない(置 ${size.w} / 焼 ${size.natural})`).toBe(size.natural);

  // 🔴 **開き直しても小さいまま**(キャッシュから返す道も同じ大きさを覚えている)。
  //    ⚠ 焼き直しに救われないよう、鍵が同じであること(同じ幅・同じテーマ)を保つ
  const rows = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const req = indexedDB.open('pkc3-diagram-cache', 1);
        req.onsuccess = () => {
          const c = req.result.transaction('png', 'readonly').objectStore('png').count();
          c.onsuccess = () => resolve(c.result);
          c.onerror = () => resolve(-1);
        };
        req.onerror = () => resolve(-1);
      }),
  );
  expect(rows, 'キャッシュに 1 件も入っていない(開き直しの道を測れない)').toBeGreaterThan(0);

  await page.reload();
  // ⚠ 開き直すと選択は空 ── 同じノートを開き直す(幅もテーマも同じ = 同じ鍵)
  await clickReal(page, '[data-pkc-region="sidebar"] [data-pkc-action="select-entry"]');
  const host2 = page.locator('[data-pkc-field="detail-body"] [data-pkc-mermaid-src]');
  await expect(host2).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });
  const again = await host2.evaluate((h) => {
    const img = h.querySelector('img')!;
    return { w: img.clientWidth, hostW: h.parentElement!.clientWidth };
  });
  expect(again.w, `開き直したら器いっぱいに広がった(${again.w} / 器 ${again.hostW})`).toBeLessThan(
    again.hostW * 0.9,
  );

  expect(errors).toEqual([]);
});

/**
 * P8 段⑲: 🔴 **押しても何も起きないボタンを出さない**。
 *
 * 直す前は編集中も「書き出す / 履歴 / 削除」が押せる見た目のまま出ていたが、
 * `DELETE_ENTRY` / `SHOW_HISTORY` は `phase !== 'ready'` で**黙って何もしない**
 * ── 押しても画面が 1 ドットも変わらず、user には壊れているとしか見えない。
 * ⚠ **消さずに、押せなくする**(業務画面「同じものが常に同じ場所にある」)。
 */
test('🔴 編集中は「書き出す / 履歴 / 削除」が押せない(見た目だけ生きていない)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 800 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('編集中の面');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  // 🔴 右の列は常用 4 つ + 「その他 ▾」(#1982 段 1)── 押せなくなる対象はその 4 つ(一覧の中身は元のボタンが同じ門を通る)
  const ACTIONS = ['start-edit', 'copy-entry-link', 'open-note-window', 'open-inspector-more'];
  // ① 確定済みなら押せる(空振り防止 ── 常時 disabled でも通る形にしない)
  for (const a of ACTIONS) {
    await expect(
      page.locator(`[data-pkc-region="inspector"] [data-pkc-action="${a}"]`),
      `${a} が確定後も押せない`,
    ).toBeEnabled();
  }

  // ② 編集に入ると押せなくなる。⚠ **消えない**(場所は動かさない)
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="start-edit"]');
  await expect(page.locator('[data-pkc-field="editor-body"]')).toBeVisible();
  for (const a of ACTIONS) {
    const el = page.locator(`[data-pkc-region="inspector"] [data-pkc-action="${a}"]`);
    await expect(el, `編集中に ${a} が消えた(場所が動いている)`).toBeVisible();
    await expect(el, `編集中に ${a} が押せてしまう(押しても何も起きない)`).toBeDisabled();
    // 理由が読める(押せない理由が分からないほうが困る)
    await expect(el).toHaveAttribute('title', /編集中は使えません/);
  }
  /**
   * 🔴 **見た目でも押せないと分かる**(#715)。`disabled` 属性は user には見えない ──
   *   直す前は `:disabled` の見た目の規則が名指しの 4 か所にしか無く、この 12 個は
   *   編集中でも押せるボタンと同じ顔だった。unit は CSS を構文で読むだけ
   *   (`button-disabled-css.test.ts`)── **実際に薄いか**はここでしか見えない。
   * ⚠ 観測点は computed style(`opacity` / `cursor`)と、帯の直上の 1 行の可視。
   */
  const del = page.locator('[data-pkc-region="inspector"] [data-pkc-action="open-inspector-more"]');
  const look = () =>
    del.evaluate((el) => {
      const s = getComputedStyle(el);
      return { opacity: Number(s.opacity), cursor: s.cursor };
    });
  const dim = await look();
  expect(dim.opacity, `編集中の「その他 ▾」が薄くなっていない(opacity ${dim.opacity})`).toBeLessThan(1);
  expect(dim.cursor, '編集中の「その他 ▾」の cursor が not-allowed でない').toBe('not-allowed');
  const note = page.locator('[data-pkc-field="inspector-editing-note"]');
  await expect(note, '押せない理由の 1 行が出ていない').toBeVisible();
  await expect(note).toHaveText(/「保存」か「編集をやめる」を押すと戻ります/);

  // ③ 取り消すと戻る
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="cancel-edit"]');
  for (const a of ACTIONS) {
    await expect(
      page.locator(`[data-pkc-region="inspector"] [data-pkc-action="${a}"]`),
      `編集をやめても ${a} が押せないまま`,
    ).toBeEnabled();
  }
  // ⚠ 見た目も戻る(片道にしない)── 薄いまま残ると「押せるのに押せなさそう」になる
  const back = await look();
  expect(back.opacity, `編集をやめても「その他 ▾」が薄いまま(opacity ${back.opacity})`).toBe(1);
  expect(back.cursor).not.toBe('not-allowed');
  await expect(note, '編集をやめても理由の 1 行が残っている').toBeHidden();

  expect(errors).toEqual([]);
});

/**
 * P8 段⑱: 🔴 **高精細画面でも図の大きさは変わらない**。
 *
 * ⚠ dpr=1 だけで測ると、**dpr の次元を一度も測っていない**ことになる
 * (CLAUDE.md「fixture のゼロ件の次元は測っていない次元」)。焼く倍率と置く
 * 大きさを取り違えると、Retina でだけ図が 2 倍になる ── 実際に
 * `img.style.width` を `100%` にする変異は dpr=1 では素通りした。
 */
test.describe('高精細画面', () => {
  test.use({ deviceScaleFactor: 2 });

  test('🔴 dpr=2 でも図は 2 倍にならない(焼くのは 2 倍、置くのは等倍)', async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoApp(page);
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-title"]').fill('高精細の図');
    await page
      .locator('[data-pkc-field="editor-body"]')
      .fill('```mermaid\ngraph TD\n  A-->B\n```\n');
    await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

    const host = page.locator('[data-pkc-field="detail-body"] [data-pkc-mermaid-src]');
    await expect(host).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });
    const m = await host.evaluate((h) => {
      const img = h.querySelector('img')!;
      return { dpr: devicePixelRatio, w: img.clientWidth, natural: img.naturalWidth };
    });
    expect(m.dpr, 'dpr が 2 になっていない(この次元を測れていない)').toBe(2);
    // ① **2 倍で焼けている**(空振り防止 ── 等倍で焼いていたら以下は自明に通る)
    expect(m.natural, `2 倍で焼いていない(焼 ${m.natural} / 置 ${m.w})`).toBe(m.w * 2);
    // ② **置く大きさは等倍のまま**(dpr=1 のときと同じ 2 節点の図)
    expect(m.w, `高精細画面で図が大きくなった(${m.w}px)`).toBeLessThan(200);

    expect(errors).toEqual([]);
  });
});

/**
 * P8 段⑲: 🔴 **設定から出られる**。
 *
 * 直す前の 設定 は行きっぱなしだった ── 閉じるボタンが無く、`SELECT_ENTRY` は
 * `viewMode` を戻さないので、一覧のノートを押しても**右の情報ペインだけ**
 * 切り替わって中央は設定のまま(追記欄も消えたまま)。ノートが開かない理由が
 * 画面のどこにも無い。マニュアル「右クリックメニューの項目」の「中央は常にいま開いているノート」の当の破れ。
 */
test('🔴 設定を開いても、ノートを押せば戻る / もう一度押しても戻る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 800 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('設定から戻る');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  const settings = page.locator('[data-pkc-view-pane="settings"]');
  const detail = page.locator('[data-pkc-view-pane="detail"]');

  // ① 一覧のノートを押すと戻る
  await clickReal(page, '[data-pkc-view="settings"]');
  await expect(settings, '設定が開かない').toBeVisible();
  await clickReal(page, '[data-pkc-region="sidebar"] [data-pkc-action="select-entry"]');
  await expect(detail, 'ノートを押しても中央が設定のまま').toBeVisible();
  await expect(settings).toBeHidden();
  // 追記欄も戻る(中央が本文の面に戻った証拠)
  await expect(page.locator('[data-pkc-field="append-input"]')).toBeVisible();

  // ② もう一度 設定 を押しても戻る(閉じる導線)
  await clickReal(page, '[data-pkc-view="settings"]');
  await expect(settings).toBeVisible();
  await clickReal(page, '[data-pkc-view="settings"]');
  await expect(detail, '設定をもう一度押しても閉じない').toBeVisible();
  await expect(settings).toBeHidden();

  expect(errors).toEqual([]);
});

/**
 * P9 段②: **区画が仕事をしている**。
 *
 * 🔴 直したのは「要らない所が広く、要る所が空いている」状態である。実測(Full HD):
 * 右列 384px に 4 行(うち 2 行は空欄)/ 一覧の行は題名だけ / 本文の 1 行が 1172px。
 *
 * ⚠ ここは**実ブラウザでしか見えない**(happy-dom は CSS の折り返しも
 * `max-width` の実効値も計算しない ── 生成 ≠ 描画)。
 */
test('🔴 本文に読み幅の上限が効き、表と図は対象外である', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await gotoApp(page);
  await createEntry(page, 'text');

  // 長い段落 + 表 + 図を 1 件に入れる(3 つの振る舞いを 1 回で見る)
  const long = 'あ'.repeat(400);
  const body = [
    long,
    '',
    '| a | b |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```mermaid',
    'graph TD',
    '  A["始め"] --> B["終わり"]',
    '```',
    '',
    // 🔴 書き方を間違えた図(構文エラー)も同じ本文に置く ── mermaid が失敗のたびに
    //    body 直下へ残す作業用要素(`div#dpkc3-mmd-…`、約 190px)を見る。
    //    ⚠ 正しい図の「後ろ」に置く(下の ③ は最初の `[data-pkc-mermaid-src]` を読む)
    '```mermaid',
    'graph TD',
    '  A --> (',
    '```',
    '',
  ].join('\n');
  await page.fill('[data-pkc-field="editor-body"]', body);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toBeVisible();

  // 🔴 構文エラーの図: 作業用要素が body 直下に残らない / こちらの日本語の断りが出る
  const okHost = page.locator('[data-pkc-field="detail-body"] [data-pkc-mermaid-src]').first();
  const badHost = page.locator('[data-pkc-field="detail-body"] [data-pkc-mermaid-src]').nth(1);
  await expect(okHost).toHaveAttribute('data-pkc-mermaid-state', 'ready', { timeout: 30000 });
  await expect(badHost).toHaveAttribute('data-pkc-mermaid-state', 'failed', { timeout: 30000 });
  const strays = (): Promise<number> =>
    page.evaluate(
      () =>
        document.querySelectorAll('body > [id^="dpkc3-mmd-"], body > [id^="pkc3-mmd-"]').length,
    );
  expect(await strays(), 'mermaid の作業用要素(構文エラー表示)が body 直下に残っている').toBe(0);
  const failedText = await badHost.evaluate((h) => getComputedStyle(h, '::before').content);
  expect(failedText, '失敗した図に、日本語の断りが出ていない').toContain('図を描けません');
  expect(failedText, 'mermaid の英語の断り文が画面に出ている').not.toContain('Syntax error');

  // 🔴 配色を替えるたびに焼き直される ── 作業用要素が増えない(直す前は替えるたびに 1 つ増えた)
  for (const theme of ['dark', 'nord']) {
    const before = await okHost.locator('img').getAttribute('src');
    await page.evaluate((t) => document.documentElement.setAttribute('data-pkc-theme', t), theme);
    await expect
      .poll(() => okHost.locator('img').getAttribute('src'), {
        message: `配色 ${theme} で図が焼き直されていない(観測にならない)`,
        timeout: 30000,
      })
      .not.toBe(before);
    await expect(badHost).toHaveAttribute('data-pkc-mermaid-state', 'failed', { timeout: 30000 });
    expect(await strays(), `配色 ${theme} の後に作業用要素が残っている`).toBe(0);
  }

  const m = await page.evaluate(() => {
    const host = document.querySelector('[data-pkc-field="detail-body"]');
    const p = host?.querySelector('p');
    const table = host?.querySelector('table');
    const w = (e: Element | null | undefined): number =>
      e ? Math.round(e.getBoundingClientRect().width) : -1;
    const left =
      host && p ? Math.round(p.getBoundingClientRect().left - host.getBoundingClientRect().left) : -1;
    return { body: w(host), p: w(p), table: w(table), pLeft: left };
  });

  // ① 段落は器より**明確に狭い**(上限が効いている)
  expect(m.body, '本文の器が細すぎる(前提が崩れている)').toBeGreaterThan(900);
  expect(m.p, `段落が器と同じ幅(${m.p}px)── 上限が効いていない`).toBeLessThan(m.body - 200);
  expect(m.p, '段落が狭すぎる(読める幅を割っている)').toBeGreaterThan(400);

  // ② 表は上限の**対象外**(横に広いほど読める)。⚠ ここが無いと
  //    「器ごと狭める」実装との区別がつかない ── 図の焼き直しを招く形である
  expect(m.table, '表が読み幅の上限に巻き込まれている').toBeGreaterThan(-1);

  /**
   * ③ 🔴 **図の焼き幅は、読み幅の cap ではなく「器 − 左の余白」で決まる**
   *    (`mermaid-hydrate` が親の clientWidth を読む)。
   *
   * ⚠ **等値で見る**(#722 P2-11。着地前レビューの指摘で直した)── かつては
   *   `> 900` だったが、P2-11 で塊に左の余白が付いてからは
   *   `(器 + 読み幅) / 2` になるので、**「半分まで狭められた」も合格にしていた**。
   *   本当に守りたいのは「**読み幅の cap が図に掛かっていない**」ことなので、
   *   期待値を幾何で書く。
   */
  const geo = await page.evaluate(() => {
    const h = document.querySelector('[data-pkc-mermaid-src]');
    const slot = h?.parentElement;
    const card = h?.closest('.pkc-md-block');
    const a = slot?.getBoundingClientRect();
    const c = card?.getBoundingClientRect();
    return { w: slot?.clientWidth ?? -1, top: a && c ? a.top - c.top : -1, bottom: a && c ? c.bottom - a.bottom : -1 };
  });
  const parentWidth = geo.w;
  // 上の帯(ラベルと保存ボタンの行)28px + 枠 1px / 下の余白 8px(`--s3`)+ 枠 1px(固定値。余白を変えると赤)
  expect(Math.abs(geo.top - 29), `図のカードの上の余白が 28 + 枠 1 でない(${geo.top})`).toBeLessThanOrEqual(1);
  expect(Math.abs(geo.bottom - 9), `図のカードの下の余白が 8 + 枠 1 でない(${geo.bottom})`).toBeLessThanOrEqual(1);
  // 🔑 左の余白は段落の実際の左端で測る ── 置き場所の既定は左(2026-12-17。余白 0)、中央を選ぶと (器 − 読み幅) / 2
  expect(m.pLeft, '段落の左端を測れていない').toBeGreaterThanOrEqual(0);
  const indent = m.pLeft;
  /**
   * 図は 1 枚のカード(`.pkc-md-block`。Stage 2 PR-2)に収まる ── 親(`.pkc-render-slot`)の幅は、カードの左右の余白 8px(`--s3`)× 2 と枠 1px × 2 のぶん狭い。
   * ⚠ **固定値で pin する**(実装の computed style から期待値を作ると、余白を変えても緑のまま ── 変異: カードの padding を 100px にすると赤になる)。
   */
  const CARD_CHROME = 8 * 2 + 1 * 2;
  expect(
    Math.abs(parentWidth - (m.body - indent - CARD_CHROME)),
    `図の親の幅が幾何と合わない(実測 ${parentWidth} / 期待 ${m.body - indent - CARD_CHROME} = 器 ${m.body} − 余白 ${indent} − カードの左右の余白と枠 ${CARD_CHROME})`,
  ).toBeLessThanOrEqual(2);
  expect(
    parentWidth,
    `図が読み幅まで狭められている(図の親 ${parentWidth} / 読み幅 ${m.p})`,
  ).toBeGreaterThan(m.p + 100);

  expect(errors).toEqual([]);
});

test('🔴 左の列の行に更新日が出て、行の高さは増えていない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.fill('[data-pkc-field="editor-title"]', '日付の出る行');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  const row = page.locator('[data-pkc-region="filer-table"] tbody [data-pkc-entry]', {
    hasText: '日付の出る行',
  });
  const when = row.locator('[data-pkc-field="updated"]');
  // ⚠ 「要素が在る」で止めない ── **日付として読める**ことまで見る
  // ⚠ 今日更新したノートは日付ではなく「今日」と出る(#1635)。title には完全な日付が残る
  await expect(when).toHaveText(/^今日$|^\d{2}\/\d{2}$|^\d{4}\/\d{2}\/\d{2}$/);
  await expect(when, 'hover の title に日付が無い').toHaveAttribute('title', /^更新 \d{4}\/\d{2}\/\d{2}/);
  const box = await row.boundingBox();
  expect(box, '行が画面に無い').not.toBeNull();
  // 業務画面の密度を落とさない(--row-h は 26px)
  expect(box!.height, `行が高くなっている(${box!.height}px)`).toBeLessThanOrEqual(30);
  expect(errors).toEqual([]);
});

/**
 * P9 段③: **区画が約束を守る**。
 *
 * 🔴 直した 3 つ:
 *  ① フォルダ面は「名前 / 種別 / 更新日」の見出しを出しておいて、
 *     **後ろ 2 列を `display: none` で畳んでいた**(実測: 幅 0px)。
 *     見出しが約束したものが 1 つも出ていない = 画面が嘘をついている状態で、
 *     しかも種別が見えないので**一覧タブと同じ題名の並びに見えていた**(かぶりの実体)
 *  ② 何も選んでいないときの中央が**完全な白紙**(1190x1000px)
 *  ③ 設定が「配色 1 つ + ワーカーの計器」で地続き ── ほとんどが計器だった
 */
test('🔴 フォルダ面は行の頭に種別、右端に更新日を出す', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.fill('[data-pkc-field="editor-title"]', 'フォルダ面で見る');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  await openBrowse(page, 'filer');
  // ⚠ **「最初の行」で掴まない** ── この spec は文脈を共有するので、先行 test が
  //    作った行が先頭に来る。その行は時刻の ack がまだ届いていないことがあり、
  //    日付の assert が**たまに落ちる**(実際に full run で 1 度落ちた)。
  //    いま作った行を**題名で**指す
  const row = page.locator('[data-pkc-region="filer-table"] tbody tr', {
    hasText: 'フォルダ面で見る',
  });
  await expect(row).toBeVisible();
  /**
   * ⚠ 更新日は保存の応答(ack)で入る ── 作った直後は空のことがある。負荷で応答が遅れた回に、空の欄を 1 回だけ読んで
   *   落ちた(全量・並列)。入るまで待ってから測る(字の形は下の ③ が見る)。
   */
  await expect(row.locator('td').last(), '作ったノートの更新日が入らない(保存の応答が届かない)').not.toHaveText('');

  const m = await row.evaluate((tr) => {
    const cells = [...tr.querySelectorAll('td')];
    const w = (e: Element | undefined): number =>
      e ? Math.round(e.getBoundingClientRect().width) : -1;
    return {
      cellWidths: cells.map((c) => w(c)),
      /**
       * ⚠ 図案は**書体の 1 文字**になった(#770 段①)ので `svg path` はもう無い。
       * 🔑 「絵が出ている」は **`::before` の中身**で見る(規則が焼かれている証拠)。
       */
      chip: ((): boolean => {
        const c = tr.querySelector('[data-pkc-chip]');
        if (c === null) return false;
        const v = getComputedStyle(c, '::before').content;
        return v !== '' && v !== 'none' && v !== 'normal';
      })(),
      last: cells[cells.length - 1]?.textContent ?? '',
    };
  });

  // ① 列が**全部見えている**(0 幅の列が無い ── 畳んだ列を出しておく形を落とす)
  expect(m.cellWidths.length, '列が足りない').toBe(2);
  for (const w of m.cellWidths) expect(w, `幅 0 の列がある: ${JSON.stringify(m.cellWidths)}`).toBeGreaterThan(10);
  // ② 種別が図案で分かる(一覧と同じ規則)
  expect(m.chip, '行の頭に種別の図案が無い').toBe(true);
  // ③ 更新日が**日付として読める**(要素が在るだけでは足りない)。
  //    ⚠ 今年は MM/DD、他の年は YYYY/MM/DD ── 一覧の行と同じ規則
  // ⚠ 今日更新したノートは「今日」(#1635)
  expect(m.last).toMatch(/^今日$|^\d{2}\/\d{2}$|^\d{4}\/\d{2}\/\d{2}$/);
  // ④ 切れていない(列幅が足りずに `2026/08/` になる形を落とす)
  expect(m.last.endsWith('/'), `更新日が切れている: ${m.last}`).toBe(false);

  expect(errors).toEqual([]);
});

test('🔴 何も選んでいない中央に案内が出る(白紙にしない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await gotoApp(page);

  const guide = page.locator('[data-pkc-field="detail-empty"]');
  await expect(guide).toBeVisible();
  // ⚠ 「何か出た」で止めない ── **次にどこを押すか**が書いてあること
  // ⚠ **実際のボタン**を、画面に見えている字で指していること(#2216 の 6。以前は字の無いバーのボタンを
  //   「左上の作るボタン」「左下の取り込むボタン」と場所と絵で言っていた)── 空の一覧に出る字のボタンの字と同じであること
  const createLabel = (await page.locator('[data-pkc-field="empty-start-create"] [data-pkc-field="label"]').textContent())!.trim();
  const importLabel = (await page.locator('[data-pkc-field="empty-start-import"] [data-pkc-field="label"]').textContent())!.trim();
  expect(createLabel.length, '空の一覧に作るボタンが無い').toBeGreaterThan(0);
  await expect(guide).toContainText(`「${createLabel}」`);
  await expect(guide).toContainText(`「${importLabel}」`);
  // 1 文目は 1 行目に、地の字で(補足と見分けられる)
  await expect(page.locator('[data-pkc-field="detail-empty-lead"]')).toHaveText('左の一覧からノートを選ぶと、ここに本文が出ます。');
  const box = await guide.boundingBox();
  expect(box!.height, '案内が高さを持っていない').toBeGreaterThan(10);

  // ⚠ **ボタンを増やしていない**(同じものは 1 か所 ── 新規/取り込むは左の列)
  expect(
    await page.locator('[data-pkc-region="detail"] [data-pkc-action="create-entry"]').count(),
    '中央に「新規」ボタンが増えている',
  ).toBe(0);
  expect(
    await page.locator('[data-pkc-region="detail"] [data-pkc-action="import-file"]').count(),
    '中央に「取り込む」ボタンが増えている',
  ).toBe(0);

  expect(errors).toEqual([]);
});

/**
 * 🔴 **設計 doc §7、段②b**:「処理(ワーカー)── 開発者向け」という
 * **読むだけの計器区画**は無くなった(`buildJobs()` ごと削除)。
 * ⚠ 以前のこの test は「計器の区画には操作できる物が無い」ことを見ていたが、
 *   その区画自体が無い以上、主張を裏返す ── **区画が無いこと**と、
 *   代わりの入口である「メッセージ」・修復の並ぶ「保存領域」には
 *   **実際に押せる物がある**(ここも読むだけの区画に化けていないこと)を見る。
 */
test('🔴 「処理(ワーカー)」の計器区画は無く、メッセージ / 保存領域には押せる物がある', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await gotoApp(page);
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');

  // ① user が変えるものの区画に、変えられる物が**実際に入っている**(従来どおり)
  const userArea = page.locator('[data-pkc-region="settings-user"]');
  await expect(userArea).toBeVisible();
  await expect(userArea.locator('[data-pkc-field="theme-select"]')).toBeVisible();

  // ② 🔴 「処理(ワーカー)── 開発者向け」の区画そのものが無い
  await expect(page.locator('[data-pkc-region="jobs"]')).toHaveCount(0);

  // ③ 🔴 代わりの入口「メッセージ」に押せる物がある(開く / 処理の記録を開く / 保管件数 / 書き出す)
  const messages = page.locator('[data-pkc-region="settings-messages"]');
  await expect(messages).toBeVisible();
  expect(
    await messages.locator('select, input, [data-pkc-action]').count(),
    'メッセージの節に押せる物が無い(読むだけの計器のまま残っている)',
  ).toBeGreaterThan(0);

  /**
   * ④ 🔴 「保存領域」(壊れの修復・容量など)にも押せる物がある。
   * ⚠ **2026-09-21(#1017 段③-1)に「書き出しと片づけ」の h3 を廃止した** ──
   *   `buildSettingsCommands()` はいま「保存領域」の中の h4 断片を返すだけで、
   *   自身の region を持たない(`docs/development/ui-total-design-2026-09.md` §3.2)。
   */
  const repair = page.locator('[data-pkc-region="settings-storage"]');
  await expect(repair).toBeVisible();
  expect(
    await repair.locator('select, input, [data-pkc-action]').count(),
    '保存領域の節に押せる物が無い',
  ).toBeGreaterThan(0);

  /**
   * ⑤ 🔴 **保存領域の大きさ / 縮める**(#999)── 新しい起動は足さず、④と同じ道中で見る。
   *   見出しと押し口が在り、字が「調べています…」のまま残らず(見込みか押せない理由に
   *   変わり)、押せないなら**理由が読める**。押せるなら押して、処理のメッセージに
   *   結果が積まれる(空の DB は「縮める分がありません」で押せない側のはず)。
   */
  const vacuum = repair.locator('[data-pkc-region="storage-vacuum"]');
  await expect(vacuum, '「保存領域の大きさ」の区画が保存領域の節に無い').toBeVisible();
  await expect(vacuum.locator('h4')).toHaveText('保存領域の大きさ');
  const vacuumRun = vacuum.locator('[data-pkc-action="storage-vacuum"]');
  await expect(vacuumRun, '「縮める」ボタンが無い').toBeVisible();
  await expect(vacuumRun.locator('[data-pkc-field="label"]')).toHaveText('縮める');
  const vacuumNote = vacuum.locator('[data-pkc-field="vacuum-note"]');
  // 測り終わると「調べています…」から別の字へ変わる(測れなかった字も「変わった」側)
  await expect(vacuumNote, '字が「調べています…」のまま残っている').not.toContainText(
    '調べています',
    { timeout: 10_000 },
  );
  const vacuumText = ((await vacuumNote.textContent()) ?? '').trim();
  expect(vacuumText.length, '押す前の字(見込み / 押せない理由)が空').toBeGreaterThan(0);
  if (await vacuumRun.isDisabled()) {
    // 押せないときは、理由が読める(押せないのに字が無い = 行き止まり)
    expect(vacuumText, `押せないのに理由が読めない(${vacuumText})`).toMatch(
      /縮める分がありません|空きが足りない|測れませんでした|縮められません|縮めています/,
    );
  } else {
    expect(vacuumText, `押せるのに見込みが読めない(${vacuumText})`).toContain('見込み');
    await clickReal(page, vacuumRun);
    // 結果は処理のメッセージへ積まれる(「処理の記録」のノートを開いて読む)。
    // ⚠ 処理(job)の記録は 5 秒(または 50 件)ごとにまとめて書く(`message-post.ts`)ので、
    //   押した直後に開くと**まだ無い**(実測)。開いたノートは自動では読み直さないので、
    //   束ねの間隔を越えてから開く。
    await page.waitForTimeout(6_000);
    await clickReal(
      page,
      page.locator('[data-pkc-view-pane="settings"] [data-pkc-action="open-messages"]', {
        hasText: '処理の記録を開く',
      }),
    );
    await expect(
      page.locator('[data-pkc-view-pane="detail"]'),
      '縮めた結果が処理のメッセージに積まれない',
    ).toContainText('保存領域を縮めました', { timeout: 20_000 });
  }

  expect(errors).toEqual([]);
});

/**
 * P10 → #1054 段②: 🔴 **▼ は「作る」の合成メニュー**(user 指示 2026-08-05
 * 「プルダウン式の新規作成ボタンは使いにくいからマルチメニューに畳んでください。
 *  ▼ を押下した際に種別を選択して、追加ボタンと ctrl+n の対象を更新、
 *  +〇〇みたいにボタンを変更すればいい、これもアイコン欲しいよね」/
 * #1054 コメント 5837587559「選ぶと、その場で作る」)。
 *
 * ⚠ 見るのは 4 つ。**どれか 1 つでは足りない**:
 *  ① 選ぶと**ボタンの見た目**が変わる(user が「いま何ができるか」を読める)
 *  ② 選んだ**その場でその種類が出来る**(選ぶ = 作る、の 2026-09-25 の裁定)
 *  ③ 本体をもう一度押すと、覚えた種類で**もう 1 件**出来る
 *  ④ **Ctrl+N も同じ対象**になる(近道が別のものを作らない)
 */
test('🔴 ▼ の合成メニュー: 種類を選ぶとその場で作り、次に開いたときの既定にもなる', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  const run = page.locator('[data-pkc-field="create-run"]');
  const menu = page.locator('[data-pkc-region="create-menu"]');
  // 起動直後は先頭の種類。⚠ 一覧は畳んである(選ぶまで場所を取らない)
  await expect(run.locator('[data-pkc-field="label"]')).toHaveText('+ ノート');
  expect(await menu.isVisible(), '一覧が最初から開いている').toBe(false);

  /**
   * ① ▼ で開いて「表」を選ぶ → 文言と図案が変わり、一覧は畳まれる。
   *
   * ⚠ 図案は **書体の 1 文字**になった(#770 段①)ので、`svg path` の `d` はもう無い。
   * 🔑 見るのは **`::before` が出している字** ── user が実際に見ている絵そのものである
   *   (器の属性だけ見ると、規則が焼かれていない日に「変わった」と読めてしまう)。
   */
  const glyph = async (): Promise<string> =>
    run.locator('[data-pkc-icon]').first().evaluate((el) => getComputedStyle(el, '::before').content);
  const iconBefore = await glyph();
  await clickReal(page, '[data-pkc-field="create-pick"]');
  expect(await menu.isVisible(), '▼ を押しても一覧が出ない').toBe(true);

  /**
   * ② 押すと**表**が出来る(文言と結果が食い違わない)。
   *
   * 🔴 **観測点を原文の欄から「押せる升」へ移した**(#753、2026-09-08)──
   *   表は**読む面**で出来るようになったので、`editor-body` はもう出ない。
   * 🔑 むしろこちらのほうが強い ── user が見るのは原文ではなく**表そのもの**である。
   * 🔴 **#1054 段②で「選ぶ = 作る」になった** ── 種類を選んだ、その 1 手で出来る
   *   (以前は選んだあと本体をもう一度押す必要があった)。
   */
  const cells = page.locator('[data-pkc-field="detail-body"] [data-pkc-action="edit-cell"]');
  const title = page.locator('[data-pkc-field="detail-title"]').first();
  await clickReal(page, '[data-pkc-region="create-menu"] [data-pkc-archetype="spreadsheet"]');
  await expect(run.locator('[data-pkc-field="label"]')).toHaveText('+ 表');
  expect(await menu.isVisible(), '選んだのに一覧が閉じない').toBe(false);
  const iconAfter = await glyph();
  // ⚠ 空振り防止 ── 絵が出ていること(両方 `none` なら「違わない」で緑になる)
  expect(iconBefore, '図案が 1 つも出ていない(台の空振り)').not.toBe('none');
  expect(iconAfter, '図案が種類に追従していない').not.toBe(iconBefore);
  /**
   * 🔑 種は 5 列 × 3 行 ── 別の種類が出来ていたら 0 になる(見た目と結果の食い違い)。
   * ⚠ **`await cells.count()` で数えない** ── あれは**その瞬間の枚数**なので、
   *   描き上がる前に数えて 0 を掴む(フル走行で実際に落ちた)。
   *   `toHaveCount` は届くまで待つ。
   */
  await expect(cells, '選んだだけで表が出来ていない').toHaveCount(15, { timeout: 10_000 });
  // ⚠ **編集の面に落ちていない**(#753 ── ここが原文の欄だと、升を押しても打てない)
  await expect(page.locator('[data-pkc-field="editor-body"]')).toHaveCount(0);
  await expect(title, '既定の題名が「表」でない').toHaveText(/表 1$/);

  /**
   * ③ 🔴 本体をもう一度押すと、**覚えた種類**でもう 1 件出来る。
   * 🔑 観測点は**題名の連番**(`… 表 2`)── 「新しく 1 件出来た」と「それが表である」を
   *   1 つで見られる。
   */
  await clickReal(page, '[data-pkc-field="create-run"]');
  await expect(title, '本体が覚えた種類を無視している').toHaveText(/表 2$/, { timeout: 10_000 });
  await expect(cells, '本体を押して出来たものが表でない').toHaveCount(15, { timeout: 10_000 });

  /**
   * ④ 🔴 **Ctrl+N も同じ対象** ── 近道が別のものを作ったら、それは別の機能である。
   */
  await page.keyboard.press('Alt+n');
  await expect(title, 'Alt+N が選んだ種類を無視している').toHaveText(/表 3$/, { timeout: 10_000 });
  /**
   * ⚠ **題名が先に変わる** ── `CREATE_ENTRY` は題名を楽観更新するので、
   *   本文(升)はその後に描かれる。フル走行では実際にここで **0** を掴んだ
   *   (単独では通っていた ── CLAUDE.md「flake に見えるものは、たいてい観測点の側」)。
   */
  await expect(cells, 'Alt+N で出来たものが表でない').toHaveCount(15, { timeout: 10_000 });

  /**
   * ⑤ 🔴 **鍵盤操作**(#1054 段②-2、F3b)── 実ブラウザでも `ArrowDown` で
   *   隣の項目へ焦点が移り、`Escape` で閉じて `▼` へ焦点が戻る。
   * ⚠ unit(`create-kind.test.ts`)は happy-dom で同じ形を見ているが、
   *   `document.activeElement` の追従・実 focus の可視化は実ブラウザでしか
   *   確かめられない。⚠ 開いた直後は焦点が `▼` に在る(`onCreateMenuKey` は
   *   焦点が項目の中に在るときだけ動く ── unit と同じ理屈で、先頭項目へ
   *   `focus()` してから矢印を撃つ)。
   */
  await clickReal(page, '[data-pkc-field="create-pick"]');
  expect(await menu.isVisible(), '▼ を押しても一覧が出ない').toBe(true);
  const items = menu.locator('button');
  await items.first().focus();
  await expect(items.first(), '前提が崩れている: 先頭へ焦点が当たらない').toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1), 'ArrowDown で隣へ焦点が移らない').toBeFocused();
  await page.keyboard.press('Escape');
  expect(await menu.isVisible(), 'Escape でメニューが閉じない').toBe(false);
  await expect(
    page.locator('[data-pkc-field="create-pick"]'),
    'Escape 後に ▼ へ焦点が戻らない',
  ).toBeFocused();

  /**
   * ⑥ 🔴 **左下の「集計」「フラグ」も、押すとその面が開く**(#1054 段②-2、F3c)。
   * ⚠ #1029 で `collection-app-group` の中へ入って以来、この 2 つを**押す**
   *   journey が smoke に 1 本も無かった(在ることは見ていても、押して効くかは
   *   誰も見ていなかった ── CLAUDE.md §「押して効く」まで見る)。
   */
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="query"]');
  await expect(
    page.locator('[data-pkc-region="query-bar"]'),
    '「集計」を押しても面が開かない',
  ).toBeVisible();
  /**
   * 🔴 **先頭 80 字が同じ長い値 2 つは、別の組として出る**(#1087。起動は増やさない)。
   * 直す前: 80 字で丸めた名前を鍵にしていたので、2 つの組が 1 つに併合され、片方が消えて見えた。
   */
  const LONG = 'あ'.repeat(85);
  for (const tail of ['ア', 'イ']) {
    await createEntry(page, 'text');
    await page.locator('[data-pkc-field="editor-body"]').fill(`---\nkind: ${LONG}${tail}\n---\n本文\n`);
    await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  }
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="query"]');
  await clickReal(page, '[data-pkc-action="refresh-query"]');
  await page.locator('[data-pkc-field="query-key"]').selectOption('kind');
  await expect(
    // ⚠ 未設定の組も出る ── 長い値の組(先頭が `あ`)だけを数える
    page.locator(`[data-pkc-region="query-group"][data-pkc-group^="${'あ'.repeat(40)}"]`),
    '長い値 2 つが 1 つの組に併合された(組が 2 つ出ない)',
  ).toHaveCount(2, { timeout: 15_000 });
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="flags"]');
  await expect(
    page.locator('[data-pkc-region="flags-body"]'),
    '「フラグ」を押しても面が開かない',
  ).toBeVisible();

  /**
   * 🔴 **フラグ画面の右の説明が潰れない・横スクロールが出ない**(#2120。起動は増やさない)。
   * ⚠ 直す前は設定と同じ 2 列(`dt` が `nowrap` で長い日本語の説明 1 行分の幅)を共用していて、
   *   `dd`(名前・廃止する条件)が 85〜95px、950px 幅では 20px に潰れ、横スクロールが出ていた。
   * 🔑 幅 1920 / 950 の両方で実測する(950 は 2 列の版面に切り替わる幅)。
   */
  for (const width of [1920, 950]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const body = document.querySelector<HTMLElement>('[data-pkc-region="flags-body"]');
            const dds = [...document.querySelectorAll<HTMLElement>('[data-pkc-region="flags-body"] dd[data-pkc-field="flag-detail"]')];
            if (body === null || dds.length === 0) return 'no-flags';
            const minDd = Math.min(...dds.map((d) => d.getBoundingClientRect().width));
            const overflow = body.scrollWidth - body.clientWidth;
            return minDd >= 400 && overflow <= 0 ? 'ok' : `dd=${Math.round(minDd)} overflow=${overflow}`;
          }),
        { message: `フラグ画面(幅 ${width}px)の説明が潰れている / 横スクロールが出ている (#2120)`, timeout: 10_000 },
      )
      .toBe('ok');
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  /**
   * ⑦ 🔴 **編集中に「読み込み直しが要るフラグ」を切り替える**(#1087。起動は増やさない)。
   * 確認が出て(「再読み込みしてフラグを反映する」)、やめると**ページはそのまま**で、
   * 設定は保存済みであることを 1 行で伝える。
   */
  await createEntry(page, 'text');
  await expect(
    page.locator('[data-pkc-field="editor-body"]'),
    '前提が崩れている: 編集に入っていない',
  ).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __noReload?: number }).__noReload = 1;
  });
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="flags"]');
  await page
    .locator('[data-pkc-action="set-flag"][data-pkc-flag="render.markdownInline"]')
    .evaluate((el) => (el as HTMLInputElement).click());
  const flagAsk = await answerAppDialog(page, 'cancel');
  expect(flagAsk, '編集中の確認の文言が違う').toContain('フラグの変更を反映するためにページを再読み込みしますか');
  await expect(
    page.locator('body'),
    'やめたのに「保存しました」の案内が出ない',
  ).toContainText('フラグの変更は保存しました。ページを再読み込みすると反映されます');
  expect(
    await page.evaluate(() => (window as unknown as { __noReload?: number }).__noReload),
    'やめたのにページが再読み込みされた',
  ).toBe(1);

  expect(errors).toEqual([]);
});

/**
 * 🔴 **PKC-Markdown の装飾が「実際に効いている」か**(user 報告 2026-08-05
 * 「レンダリングができていない」)。
 *
 * ⚠ ここが唯一の観測点である。生成 HTML は健全で、欠けていたのは CSS だった
 * ── つまり **class や属性が出ているかを見る test では絶対に見つからない**。
 * `tests/features/markdown-css-parity.test.ts` は「規則が在るか」までしか言えず、
 * 「**素の値から動いたか**」は実ブラウザの computed style でしか測れない。
 * ⚠ 対照は「何もしない」ではなく **同じ本文の中の素の段落**(= 装飾以外を揃えたもの)。
 */
test('🔴 markdown の装飾が実際に効く(素の段落から動いている)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await gotoApp(page);
  await createEntry(page, 'text');

  const body = [
    'ふつうの段落',
    '',
    ':::note',
    '注意書き',
    ':::',
    '',
    ':::danger',
    '危険',
    ':::',
    '',
    '- [ ] やること',
    '',
    '||中央寄せ',
    '',
    '__ 字下げ',
    '',
    '前',
    '',
    '_3',
    '',
    'これは ==印== です',
    '',
  ].join('\n');
  await page.fill('[data-pkc-field="editor-body"]', body);
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toBeVisible();

  const m = await page.evaluate(() => {
    const host = document.querySelector('[data-pkc-field="detail-body"]')!;
    const cs = (sel: string) => {
      const el = host.querySelector(sel);
      if (!el) return null;
      const c = getComputedStyle(el);
      return {
        bg: c.backgroundColor,
        borderLeft: c.borderLeftWidth,
        borderColor: c.borderLeftColor,
        align: c.textAlign,
        indent: c.textIndent,
        marker: c.listStyleType,
        h: Math.round(el.getBoundingClientRect().height),
        w: Math.round(el.getBoundingClientRect().width),
      };
    };
    // 対照 = 装飾の付かない素の段落(同じ本文・同じ器の中)
    const plainEl = [...host.querySelectorAll('p')].find(
      (p) => p.textContent === 'ふつうの段落',
    );
    const plain = plainEl ? getComputedStyle(plainEl) : null;
    return {
      plain: plain
        ? { bg: plain.backgroundColor, borderLeft: plain.borderLeftWidth, align: plain.textAlign,
            indent: plain.textIndent,
            w: Math.round(plainEl!.getBoundingClientRect().width),
            h: Math.round(plainEl!.getBoundingClientRect().height) }
        : null,
      note: cs('.pkc-section-note'),
      danger: cs('.pkc-section-danger'),
      task: cs('li.pkc-task-item'),
      center: cs('[data-pkc-align="center"]'),
      indent: cs('p[data-pkc-indent="1"]'),
      blank: cs('.pkc-blank-line'),
      mark: cs('mark'),
    };
  });

  expect(m.plain, '対照の素の段落が見つからない').not.toBeNull();
  // 🔴 注意書き ── 地と左の罫が**素の段落から動いている**
  expect(m.note, ':::note が描かれていない').not.toBeNull();
  expect(m.note!.bg, ':::note に地が付いていない').not.toBe(m.plain!.bg);
  expect(m.note!.borderLeft, ':::note に左の罫が無い').not.toBe(m.plain!.borderLeft);
  // 🔴 種別ごとに**見分けが付く**(note と danger が同じ見た目なら意味が無い)
  expect(m.danger!.bg, 'note と danger が同じ地').not.toBe(m.note!.bg);
  expect(m.danger!.borderColor, 'note と danger が同じ罫の色').not.toBe(m.note!.borderColor);
  // 🔴 タスク行 ── 丸ポチとチェック欄の二重を止めた
  expect(m.task!.marker, 'タスク行に丸ポチが残っている').toBe('none');
  // 🔴 行頭アライン / 字下げ
  expect(m.center!.align, '中央寄せが効いていない').toBe('center');
  expect(m.indent!.indent, '字下げが効いていない').not.toBe(m.plain!.indent);
  // 🔴 空行 `_3` は **素の 1 行の 2 倍より高い**(規則は在るのに変数が届いて
  //    いなかった型 ── 直す前は `_3` も `_1` も 1 行ぶんだった)。
  //    ⚠ 対照は固定の px ではなく**同じ本文の素の段落の高さ**にする
  expect(m.blank!.h, `_3 の高さが 1 行ぶんのまま(素の段落 ${m.plain!.h}px)`).toBeGreaterThan(
    m.plain!.h * 2,
  );
  // 🔴 `==印==` は class を持たない `<mark>`(class を数える検査の外)
  expect(m.mark, 'mark が出ていない').not.toBeNull();
  expect(m.mark!.bg, '==印== に地が付いていない').not.toBe(m.plain!.bg);
  // 🔴 注意書きも読み幅の上限に従う(箱だけ全幅に伸びない)
  expect(m.note!.w, '注意書きだけ全幅に伸びている').toBeLessThanOrEqual(m.plain!.w + 4);

  expect(errors).toEqual([]);
});

/**
 * 🔴 **フォルダ整理が実機で回る**(2026-08-05、user 報告
 * 「フォルダ整理のための導線がない」)。
 *
 * ここは **unit では届かない 2 点**を見る:
 *  ① 帯の `<select>` が**本当に押せる場所に在る**(happy-dom は見た目を持たない)
 *  ② 入れた居場所が **実 sqlite に残る** ── 読み込み直しても中に居る
 *     (楽観更新だけで動いて見える実装を落とす)
 *
 * ⚠ **題名で行を掴まない**(full run で実際に落ちた)。`editor-title` は
 * **確定のときに DOM から読む**欄なので、打った後に editor が作り直されると
 * 打鍵が失われる ── 単独実行では緑、全量実行では既定題名のままになった。
 * 本文欄(`editor-body`)は 1 打鍵ごとに state へ写るので、**新規の掃除を避ける
 * 変更は本文で行い、行は lid で掴む**。⚠ 何も変えずに確定すると、新規未編集の
 * 掃除で entry ごと消える(それが「作ったのに無い」の正体になる)。
 */
test('🔴 フォルダに入れる → 読み込み直しても中に居る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  /**
   * 🔴 **worker へ出した命令を記録する**(#258 の観測点)。
   *
   * ⚠ 「読み直したら中に居る」は**証拠にならない** ── 実測で、作成を 2 手に戻す
   * 変異を当てても**この test は緑のまま**だった(reload まで数百 ms あるので、
   * 2 手目も間に合ってしまう)。⚠ 元の不具合は**負荷が高いときだけ**出る形なので、
   * 時間に依存する観測点では捕まらない。
   * 🔑 だから**配線そのもの**を見る ── 作成が `upsertEntry` 1 本(`parent` つき)で
   * 済んでいるか。2 手に割れていれば `setEntryParent` が続けて出る(2026-08-17 の
   * 「読みが書きを追い越す」を配線の記録で確定させたのと同じ手)。
   */
  await page.addInitScript(() => {
    const w = window as unknown as { __ops?: string[] };
    w.__ops = [];
    const orig = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, data: unknown, ...rest: unknown[]) {
      const op = (data as { req?: { op?: string; parent?: unknown } } | null)?.req;
      if (op?.op) w.__ops!.push(op.op === 'upsertEntry' && op.parent ? 'upsertEntry+parent' : op.op);
      return (orig as (d: unknown, ...r: unknown[]) => void).call(this, data, ...rest);
    } as typeof Worker.prototype.postMessage;
  });
  await gotoApp(page);
  await openBrowse(page, 'filer');

  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  const titles = rows.locator('[data-pkc-field="title"]');
  /**
   * 作った直後の lid。
   * ⚠ **帯の `<select>` からは読めなくなった**(#813、2026-09-09 で外した)──
   *   いまは**並べ替えの押し口**が同じ役目を持つ(帯はいつも選択を指している)。
   */
  const selectedLid = async (): Promise<string> => {
    const lid = await page
      .locator('[data-pkc-field="order-nudge"] [data-pkc-entry]')
      .first()
      .getAttribute('data-pkc-entry');
    expect(lid, '帯が選んでいるものを指していない').toBeTruthy();
    return lid!;
  };
  const make = async (archetype: string, body: string): Promise<string> => {
    await createEntry(page, archetype);
    await page.fill('[data-pkc-field="editor-body"]', body);
    await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
    return selectedLid();
  };
  const lidsOf = () => rows.evaluateAll((trs) => trs.map((t) => t.getAttribute('data-pkc-entry')));

  // ⚠ ノートを**先に**作る(いま見ているフォルダの中に作られる ──
  //    それは後半で別に確かめる)
  const noteLid = await make('text', '# 移すノート\n');
  const folderLid = await make('folder', '# 整理先フォルダ\n');

  /**
   * ⚠ **フォルダを作っても中には入らない**(#240 段①)── 現在地は state が持つように
   * なったので、作った直後もルートのままである(直す前は現在地が選択の純関数で、
   * 作ると勝手に中へ入っていた)。入るのは**2 クリック**。
   */
  expect(await lidsOf(), '作っただけで中に入っている').toEqual([noteLid, folderLid]);

  /**
   * ── 選ぶ → 移す
   * 🔴 **口は「行を右クリック →『移す…』→ 探して選ぶ」**(#813、2026-09-09)。
   * ⚠ 直す前はここで帯の `<select data-pkc-field="move-target">` を回していたが、
   *   user 指示「**移動先指定プルダウン邪魔、利便性悪いし整理アプリに移行しよう**」で
   *   その口は外した。⚠ 主張(入る / 画面は動かない / 行き先を名乗る)は変えていない。
   */
  await clickReal(page, `[data-pkc-region="filer-table"] [data-pkc-entry="${noteLid}"]`);
  const rowTitle = await titles.nth((await lidsOf()).indexOf(noteLid)).textContent();
  await page
    .locator(`[data-pkc-region="filer-table"] [data-pkc-entry="${noteLid}"]`)
    .click({ button: 'right' });
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '行の右クリックでメニューが出ない').toBeVisible();
  // ⚠ 押す口は**メニューの中**から取る(パンくずの「移す…」に当たらない)
  // ① 実際に届く(座標の最前面である)ことを確かめてから押す
  await expectReachable(page, '[data-pkc-region="context-menu"] [data-pkc-action="move-to-folder"]');
  await menu.locator('[data-pkc-action="move-to-folder"]').click();
  // 窓は「探して選ぶ」── 題名で絞ってから 1 行押す(実ブラウザでも同じ手)
  const pick = page.locator('[data-pkc-field="entry-pick-list"]');
  await expect(pick, '入れ先の窓が開かない').toBeVisible();
  await pick.locator(`[data-pkc-lid="${folderLid}"]`).click();
  void rowTitle;

  /**
   * 🔴 **画面は動かない**(user 裁定 2026-08-18「OS のファイラ動作に似せる」)──
   * 入れたものが**この場から消える**のが標準の見え方。行き先は状態の行が名乗る。
   */
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('へ移しました');
  expect(await lidsOf(), '入れた先へ勝手に移動した').toEqual([folderLid]);

  // 中に入る(2 クリック)── ここから「いま見ているフォルダの中に作る」を見る
  await page.locator(`[data-pkc-region="filer-table"] [data-pkc-entry="${folderLid}"]`).dblclick();
  await expect(
    // ⚠ 道の**段**だけを見る(#813 で「移す…」も `data-pkc-entry` を持つようになった)
    page.locator('[data-pkc-region="filer-breadcrumb"] [data-pkc-action="enter-folder"][data-pkc-entry]'),
    '入れた先のフォルダが道に出ていない',
  ).toHaveAttribute('data-pkc-entry', folderLid);
  expect(await lidsOf()).toEqual([noteLid]);

  // ── いま見ているフォルダの中に作る
  // ⚠ #1982 ③-c から、ふつうのフォルダの作る先はパンくずの現在地の title で言う(行の中は見えない字)
  await expect(page.locator(`[data-pkc-region="filer-breadcrumb"] [data-pkc-action="enter-folder"][data-pkc-entry="${folderLid}"]`)).toHaveAttribute('title', /に入ります/);
  /**
   * 🔴 **窓を「時間」ではなく「因果」で切る**(2026-08-26。CI で赤くなって判明)。
   *
   * ⚠ 直す前は、ここで `__ops` を空にしてすぐ作成へ進んでいた ── ところが
   *   **さっきの「移す」の書込(`setEntryParent`)は、画面が更新された後も
   *   まだ飛んでいる**(楽観更新なので UI は先に進む)。遅い runner では
   *   それが**空にした後**に届き、「作成が 2 手に割れている」と誤って読む。
   *   実測(CI): `["upsertEntry","getBody","setEntryParent",…,"upsertEntry+parent",…]`
   *   ── 🔑 **`upsertEntry+parent` は在った**ので、製品は正しく 1 本で書いている。
   * 🔑 だから**その 1 本が出たのを見てから**空にする ── 以後に現れる
   *   `setEntryParent` は、**作成のものだけ**だと言い切れる。
   * ⚠ これは test を緩めていない ── 窓が狭くなるので**強くなっている**
   *   (⚠ 併せて「移すが 1 本の書込を出した」ことの空振り防止にもなる)。
   */
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as unknown as { __ops: string[] }).__ops.filter(
              (o) => o === 'setEntryParent',
            ).length,
        ),
      { message: '「移す」の書込が記録されていない(この窓は何も見ていない)' },
    )
    .toBeGreaterThan(0);
  await page.evaluate(() => ((window as unknown as { __ops: string[] }).__ops.length = 0));
  const createdLid = await make('text', '# フォルダの中で作った\n');

  /**
   * 🔴 **作成は 1 本の書込で済んでいる**(#258)。⚠ ここが 2 本(`upsertEntry` に
   * 続いて `setEntryParent`)なら、その隙にタブを閉じると**居場所だけ飛ぶ**。
   */
  const ops = await page.evaluate(() => (window as unknown as { __ops: string[] }).__ops.slice());
  expect(ops, '作成の書込が記録されていない(この test は空振り)').toContain('upsertEntry+parent');
  expect(ops, '作成が 2 手に割れている(行を書いてから辺を書いている)').not.toContain(
    'setEntryParent',
  );

  /**
   * ── ② 読み込み直す(実 sqlite から読み戻る)
   *
   * ⚠ **#258 の回帰を捕まえているのは上の `__ops` の assert** であって、ここではない
   *   (着地前レビュー ⚠-1 の指摘。1 稿目は逆に書いていた ── 実測では、2 手に戻す
   *   変異を当てても**この読み直しは緑のまま**だった:reload まで数百 ms あるので
   *   2 手目が間に合う)。ここが見るのは **居場所が disk から読み戻る**ことである。
   * ⚠ だから **ack は待つ** ── 待たないと「worker が処理を終える前に document ごと
   *   破棄される」窓が残り、落ちたときに **#258 の再発に見える別原因**になる。
   */
  await expect(
    page.locator(`[data-pkc-region="filer-table"] [data-pkc-entry="${createdLid}"] td:nth-child(2)`),
    '作ったノートの ack が返っていない',
  ).not.toHaveText('');
  /**
   * 🔴 **飛んでいる書込が disk へ届いてから読み直す**(全量・並列の smoke で「中に居ない」と落ちた回の直し)。
   * ⚠ 作ったノートの ack(上)は**作成の 1 本**の到着でしかない ── 題名は本文の見出しから**後で**書き換わる
   *   (`RENAME_ENTRY_TITLE` は画面が先・disk が後。`writesLanded` の注記)。届く前に読み直すと題名だけ既定へ戻り、
   *   題名順の一覧で**並びが入れ替わって**「居場所が失われた」に見える。「保存直後に読み直しても消えない」は
   *   #828 の主張であって、この test の主張(居場所が disk から読み戻る)ではない。
   */
  await writesLanded(page);
  await gotoApp(page);
  await openBrowse(page, 'filer');
  /**
   * 🔴 **読み込み直しても、開いていたフォルダの中から始まる**(台帳 #1852 束 C2 / 依頼 277)。
   * 直す前は読み込み直すとルートから始まり、ここで「ルートに入れたノートが居ない → 2 クリックで入る」を見ていた。
   * 開いていたフォルダを覚えるようにしたので、観測点は「最初から中に居て、居場所が disk から読み戻っている」。
   * ⚠ 旧い期待(ルートから始まる)は成り立たない ── ルートへ出て、入れたノートが居ないこと(対照群)と、
   *   2 クリックで入り直せること(入り口の動線)は残す。
   */
  // ⚠ 一覧は読み直した後に組み上がる ── その瞬間の 1 回だけ読まず、届くまで待つ(`expect.poll`)
  await expect
    .poll(lidsOf, { message: '読み込み直したら、開いていたフォルダの中に居ない(居場所が失われた)' })
    .toEqual([noteLid, createdLid]);
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] button');
  // ルートには**入れたノートが居ない**(⚠ 押した後の描き直しを待つ ── 先に「フォルダが在る」ルートの姿を待つ)
  await expect.poll(lidsOf, { message: 'パンくずで出たのにルートの一覧にならない' }).toContain(folderLid);
  expect(await lidsOf(), 'ルートに残っている').not.toContain(noteLid);
  // ⚠ 入るのは**2 クリック**(#240 段①)。`locator.dblclick()` は安定するまで待つ ──
  //    座標を先に採ると、採ってから押すまでの再描画で 2 回が別ノードに落ちる
  await page.locator(`[data-pkc-region="filer-table"] [data-pkc-entry="${folderLid}"]`).dblclick();
  await expect.poll(lidsOf, { message: '入り直したら居場所が失われた' }).toEqual([noteLid, createdLid]);

  expect(errors).toEqual([]);
});

/**
 * 🔴 **長いノートを送っても「編集 / 履歴 / 削除」が消えない**(2026-08-08)。
 *
 * P8 段⑪ で操作の帯を `position: sticky` にしたのは「長いノートで編集を押すために
 * 毎回先頭まで戻る」を無くすためだった。ところが**面の箱がスクロール箱の高さ
 * 止まり**だったので、⚠ **その高さを越えて送ると貼り付きが外れて帯が消えていた**
 * (sticky は自分の親の箱の中でしか貼り付かない)。
 *
 * ⚠ **既存の smoke は 700px しか送っておらず、素通りしていた** ── 当時の版面
 * (829px)より浅かったからである。P11 のお知らせの帯でスクロール箱が 196px
 * 低くなって初めて落ちた:**元から壊れていて、閾値が下がって見えただけ**。
 * 🔑 だからここは**版面より深く**送る(浅い数字は「測っていない」に等しい)。
 */
test('🔴 長いノートを深く送っても、操作の帯が画面に残る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoApp(page);

  const long = Array.from({ length: 120 }, (_, i) => `## 節 ${i}\n\n段落 ${i}。\n`).join('\n');
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill(long);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toBeVisible();

  const detail = page.locator('[data-pkc-region="detail"]');
  const client = await detail.evaluate((el) => el.clientHeight);
  const max = await detail.evaluate((el) => el.scrollHeight - el.clientHeight);
  // ⚠ 前提: **版面より深く送れる**(送れないなら何も見ていない)
  expect(max, '深く送れる本文になっていない(fixture の空振り)').toBeGreaterThan(client * 2);

  for (const top of [client + 50, client * 2, max]) {
    await detail.evaluate((el, v) => (el.scrollTop = v), top);
    const box = await page.locator('[data-pkc-region="detail"] [data-pkc-action="start-edit"]').boundingBox();
    expect(box, `scrollTop=${top} で「編集」が消えた`).not.toBeNull();
    /**
     * 🔑 観測点は **`y >= 0`**(= 画面の上に隠れていない)。
     * ⚠ 「要素が在る」で止めない ── 貼り付きが外れた形はまさに
     *   「DOM には在るが上へ流れて見えない」である(実測 y = -109)。
     */
    expect(box!.y, `scrollTop=${top} で帯が上へ流れた(貼り付きが外れた)`).toBeGreaterThanOrEqual(
      -1,
    );
  }
  expect(errors).toEqual([]);
});

/**
 * 🔴 **対照群 ── マウスの端末には「押すと打てます」を出さない**(#750 I2、2026-09-08)。
 *
 * ⚠ これが無いと、規則を `@media` の**外**へ出す変異(= 全部の端末に出す)が
 *   **生き延びる** ── 触る端末の spec だけでは「出ること」しか見ていない
 *   (実測:変異 S4 が SURVIVED だった)。
 * 🔑 マウスの端末には**上の `:hover` の合図が既に在る**ので、字は要らない。
 */
test('🔴 マウスの端末には、表の「押すと打てます」を出さない (#750 I2)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoApp(page);
  await dismissAnnounce(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('表');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill('| 品 | 数 |\n|---|---|\n| りんご | 3 |\n');
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');

  // 🔑 空振り防止 ── 押せる升が焼かれている面である(器そのものは在る)
  await expect(
    page.locator('[data-pkc-field="detail-body"] [data-pkc-action="edit-cell"]').first(),
    '押せる升が 1 つも無い(この検査は空振り)',
  ).toBeAttached();
  await expect(
    page.locator('[data-pkc-field="detail-body"] [data-pkc-field="cell-tap-hint"]').first(),
    '器が焼かれていない(この検査は空振り)',
  ).toBeAttached();

  // 🔴 器は在るが、**マウスの端末では見えない**(規則が `@media` の中に在る)
  await expect(
    page.locator('[data-pkc-field="detail-body"] [data-pkc-field="cell-tap-hint"]').first(),
    'マウスの端末なのに合図が出ている',
  ).toBeHidden();

  expect(errors, `console/pageerror: ${errors.join(' | ')}`).toEqual([]);
});
