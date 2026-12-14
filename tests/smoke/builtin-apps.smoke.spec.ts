import { test, expect } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, openTile, transitionsSettled, openBrowse, pressCreateTool, openMessagePopover, writesLanded, openBarMenu, expectStdBar, clickStdBarMoreItem } from './helpers';

/**
 * 🔴 **組み込みアプリ 3 つを、実ブラウザで押す**(#281 ① 関係グラフ / #277 カンバン / #683 ① 計った時間)。
 *
 * unit(happy-dom)では届かない層:
 * ① 節点・列・行が**本当に見えて、押せる所に在る**(`elementFromPoint` / 実座標)
 * ② HTML5 の drag(`dragstart` → `dragover` → `drop`)が実ブラウザで列に届き、**保存された本文**が変わる
 * ③ タイマーを止める → 本文の行 → worker の走査 → 面 の全段(配線)
 */

/**
 * 左のタブを開く。⚠ 8 枚になって、1440px では「グラフ」「時間」が「⋯」の下へ畳まれる(#1621)── 畳まれていれば
 * user と同じに「⋯」を開いて名前つきの項目を押す(畳んだ物が押せることの確認も兼ねる)。
 */
async function openBrowseTab(page: import('@playwright/test').Page, mode: string): Promise<void> {
  const tab = page.locator(`[data-pkc-region="browse-tabs"] [data-pkc-browse="${mode}"]`);
  if (await tab.evaluate((el) => el.hasAttribute('data-pkc-overflow'))) {
    await clickReal(page, '[data-pkc-region="browse-tabs"] [data-pkc-field="bar-more"]');
    await clickReal(
      page,
      `[data-pkc-region="context-menu"] [data-pkc-action="set-browse"][data-pkc-browse="${mode}"]`,
    );
  } else {
    await clickReal(page, tab);
  }
}

/** 本文を書いて保存する(連絡先の smoke と同じ手順)。 */
async function writeBody(page: import('@playwright/test').Page, body: string): Promise<void> {
  const live = page.locator('[data-pkc-region="editor-live"]');
  await clickReal(page, '[data-pkc-region="editor-live"]');
  await live.locator('[data-pkc-field="row-source"]').fill(body);
  await page.keyboard.press('Tab');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
}

test('🔴 関係グラフ: 本文のリンクが図になり、節点を押すとそのノートへ移る (#281 ①)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  // B を作り、その lid を読む。A は B へのリンクを持つ
  await createEntry(page, 'text');
  await writeBody(page, '# 行き先B');
  const row = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first();
  const lidB = await row.getAttribute('data-pkc-entry');
  expect(lidB, 'B の lid が読めない').toBeTruthy();
  await createEntry(page, 'text');
  await writeBody(page, `# 起点A\n\n[行き先B](entry:${lidB})`);

  await openBrowseTab(page, 'graph');
  const pane = page.locator('[data-pkc-browse-pane="graph"]');
  await expect(pane, 'グラフのタブが開かない').toBeVisible();
  const nodes = pane.locator('[data-pkc-action="select-entry"]');
  await expect(nodes, '本文のリンクが図になっていない(節点が 2 つ出ない)').toHaveCount(2);
  await expect(pane.locator('[data-pkc-field="graph-edge"]'), '辺が出ていない').toHaveCount(1);

  // ① 🔴 節点が本当に押せる所に在る(別の要素に覆われていない)
  const hits = await nodes.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { w: Math.round(r.width), hit: at === el || el.contains(at) };
    }),
  );
  for (const h of hits) {
    expect(h.w, '節点が潰れている').toBeGreaterThan(8);
    expect(h.hit, '節点が別の要素に覆われていて押せない').toBe(true);
  }

  // ② 段階の選択 / 全体 の切替が画面に効く
  await expect(pane.locator('select[data-pkc-action="graph-depth"]')).toHaveValue('2');
  await clickReal(page, pane.locator('[data-pkc-graph-scope="all"]'));
  await expect(pane.locator('[data-pkc-graph-scope="all"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(pane.locator('[data-pkc-action="graph-depth"]'), '全体なのに段階の選択が残っている').toHaveCount(0);
  // 全体は関係(relations)だけ ── 本文のリンクだけの組は出ず、その旨の案内が出る
  await expect(pane.locator('[data-pkc-field="graph-note"]')).toContainText('つながり');
  await clickReal(page, pane.locator('[data-pkc-graph-scope="selected"]'));
  await expect(nodes).toHaveCount(2);

  // ③ 🔴 節点を押すと、そのノートへ移る(選択が替わり、印も移る)
  const current = pane.locator('[aria-current="true"]');
  const before = await current.getAttribute('data-pkc-entry');
  const other = pane.locator('[data-pkc-field="graph-node"]'); // 選んでいない側の節点
  await expect(other, '選んでいない側の節点が 1 つ').toHaveCount(1);
  await clickReal(page, other);
  await expect
    .poll(async () => await pane.locator('[aria-current="true"]').getAttribute('data-pkc-entry'), {
      message: '節点を押しても選択が移らない',
    })
    .not.toBe(before);
  // ④ 🔴 バーは標準形(#2177 段 2)── 5 つの幅で 1 段・44px 以下・はみ出し / 重なり 0・アイコンだけのボタンは名前と説明を持つ
  //   ⚠ 左のタブ(狭い列)では図の道具が「⋯」へ回る ── 「⋯ → 広い画面で開く」(user と同じ動線)で中央の面も測る
  const leftBar = '[data-pkc-browse-pane="graph"] [data-pkc-field="graph-bar"]';
  await expectStdBar(page, leftBar, '関係グラフのバー(左のタブ)');
  await clickStdBarMoreItem(page, leftBar, '広い画面で開く');
  const wideBar = '[data-pkc-view-pane="graph"] [data-pkc-field="graph-bar"]';
  await expect(page.locator(wideBar), '「⋯ → 広い画面で開く」で中央の関係グラフが開かない').toBeVisible();
  await expectStdBar(page, wideBar, '関係グラフのバー(中央)', { minIconOnly: 3 });
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 カンバン: 別ウィンドウの予定表で、カードを完了の列へ動かすと本文が [x] になる (#277)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  await createEntry(page, 'text');
  await writeBody(page, '# やること\n\n- [ ] 見積を送る @2026-10-30\n- [x] 済んだ件 @2026-10-29\n- [ ] 体裁のチェック');

  // 別ウィンドウの予定表と同じ面(中央の器)を開く
  await page.evaluate(() => {
    location.hash = '#pkc?view=schedule';
  });
  const face = page.locator('[data-pkc-view-pane="schedule"]');
  await expect(face, '予定表の面が開かない').toBeVisible();
  await clickReal(page, face.locator('[data-pkc-mode="board"]'));

  // ⚠ #1457: 信号機の 3 列も落とし先は `open` ── 状態の「未完了」だけを名指す
  const open = face.locator('[data-pkc-drop-status="open"]:not([data-pkc-signal])');
  const done = face.locator('[data-pkc-drop-status="done"]');
  await expect(open.locator('[data-pkc-entry]'), '未完了の列に日付付きのカードが 1 枚').toHaveCount(1);
  await expect(done.locator('[data-pkc-entry]'), '完了の列に済んだカードが 1 枚').toHaveCount(1);
  await expect(face.locator('[data-pkc-region="schedule-board"]'), '日付なしがカードになっている').not.toContainText('体裁のチェック');
  // 列が横に並び、どちらも見えて高さがある(押せる・落とせる)
  const [ob, db] = await Promise.all([open.boundingBox(), done.boundingBox()]);
  expect(ob && db && ob.x < db.x && ob.height > 40 && db.height > 40, '2 列が並んで見えていない').toBe(true);

  // 🔴 実ブラウザの drag & drop(dragstart → dragover → drop)
  await open.locator('[data-pkc-entry]').first().dragTo(done);
  await expect(done.locator('[data-pkc-entry]'), '完了の列へ動いていない(本文に書かれていない)').toHaveCount(2, {
    timeout: 10_000,
  });
  await expect(open.locator('[data-pkc-entry]')).toHaveCount(0);
  // 戻す方向(片道にしない)
  await done.locator('[data-pkc-entry]', { hasText: '見積を送る' }).dragTo(open);
  await expect(open.locator('[data-pkc-entry]'), '未完了へ戻せない').toHaveCount(1, { timeout: 10_000 });
  await expect(open.locator('[data-pkc-entry]')).toContainText('見積を送る');

  /**
   * 🔴 **信号機の列**(#1457)── 新しい起動は足さない(この道中の続き)。実ブラウザでしか見えないもの:
   *   ① 見出しの丸が本当に色を持ち、赤・黄・緑で互いに違う(CSS 変数 `--danger` / `--warn` / `--ok` が解決される)
   *   ② 4 つの列が横に並んで見え、高さがある(落とせる) ③ 完了の列へ実際にドラッグして動く
   *   ④ 「状態」で元の 2 列へ戻せる(片道にしない)
   * ⚠ 札の日付は時計しだい(期限切れ / 3 日以内 / 先)── 「信号の 3 列のどれか 1 つに居る」ことだけ見る(日付の判定は unit)。
   */
  await clickReal(page, face.locator('[data-pkc-board-layout="signal"]'));
  const sig = (c: string) => face.locator(`[data-pkc-signal="${c}"]`);
  await expect(sig('red'), '信号機の列が出ない').toBeVisible();
  const dots = await Promise.all(
    ['red', 'yellow', 'green'].map((c) =>
      sig(c).locator('[data-pkc-field="schedule-board-head"]').evaluate((el) => getComputedStyle(el, '::before').backgroundColor),
    ),
  );
  for (const d of dots) expect(d, '見出しの丸に色が無い').not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  expect(new Set(dots).size, '赤・黄・緑の丸が同じ色').toBe(3);
  const boxes = await Promise.all([sig('red'), sig('yellow'), sig('green'), done].map((l) => l.boundingBox()));
  expect(
    boxes.every((b, i) => b !== null && b.height > 40 && (i === 0 || b.x > boxes[i - 1]!.x)),
    '4 列が左から順に横に並んで見えていない',
  ).toBe(true);
  const inSignal = await face
    .locator('[data-pkc-signal] [data-pkc-region="schedule-cards"] > [data-pkc-entry]')
    .count();
  expect(inSignal, '未完了の札が信号の列のどれにも居ない').toBe(1);
  await expect(done.locator('[data-pkc-entry]'), '完了の札が完了の列に居ない').toHaveCount(1);
  // ③ 実ブラウザの drag & drop: 信号の列の札を完了の列へ
  await face
    .locator('[data-pkc-signal] [data-pkc-region="schedule-cards"] > [data-pkc-entry]')
    .first()
    .dragTo(done);
  await expect(done.locator('[data-pkc-entry]'), '完了の列へ動いていない').toHaveCount(2, { timeout: 10_000 });
  // ④ 状態に戻す
  await clickReal(page, face.locator('[data-pkc-board-layout="status"]'));
  await expect(sig('red')).toBeHidden();
  await expect(face.locator('[data-pkc-drop-status="open"]:not([data-pkc-signal])'), '状態の未完了の列が戻らない').toBeVisible();
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 計った時間: 止めた行が一覧に並び、名前を付けて、消せる (#683 ①)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  await createEntry(page, 'text');
  await writeBody(page, '# 設計メモ');
  await pressCreateTool(page, 'start-timer');
  await expect(page.locator('[data-pkc-region="timer-bar"]')).toBeVisible();
  await clickReal(page, '[data-pkc-action="stop-timer"]');
  await expect(page.locator('[data-pkc-region="timer-bar"]')).toBeHidden();

  // タブを開いたときに集める(本文 → worker の走査 → 面 の全段)
  await openBrowseTab(page, 'timers');
  const pane = page.locator('[data-pkc-browse-pane="timers"]');
  await expect(pane, '時間のタブが開かない').toBeVisible();
  const row = pane.locator('[data-pkc-work-run]');
  await expect(row, '止めた行が一覧に並ばない').toHaveCount(1, { timeout: 15_000 });
  await expect(row.locator('[data-pkc-field="timers-when"]')).toHaveText(/^\d\d:\d\d–\d\d:\d\d\(\d+:\d\d\)$/);
  await expect(pane.locator('[data-pkc-field="timers-day-head"]')).toContainText('合計');

  // 名前を付ける(小窓で打つ)
  await clickReal(page, row.locator('[data-pkc-action="timer-run-rename"]').first());
  await page.locator('[data-pkc-field="prompt-input"]').fill('設計の見直し');
  await clickReal(page, '[data-pkc-field="dialog-ok"]');
  await expect(row.locator('[data-pkc-field="timers-name"]'), '名前が一覧に出ない').toHaveText('設計の見直し', {
    timeout: 10_000,
  });
  // 本文にも入っている(正本は本文)
  await clickReal(page, row.locator('[data-pkc-field="timers-note-open"]'));
  await expect(page.locator('[data-pkc-view-pane="detail"]')).toContainText('設計の見直し');

  // 外す → 付け直す前に消す
  await clickReal(page, row.locator('[data-pkc-timer-clear]'));
  await expect(row.locator('[data-pkc-field="timers-name"]'), '名前が外れない').toHaveCount(0, { timeout: 10_000 });
  await clickReal(page, row.locator('[data-pkc-action="timer-run-delete"]'));
  await expect(row, '消しても一覧に残る').toHaveCount(0, { timeout: 10_000 });
  await expect(pane.locator('[data-pkc-field="timers-note"]')).toContainText('まだありません');
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('元に戻す');
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 テキスト整形: 貼る → 整え方を押す → 右に結果 → 新しいノートにすると本物の一覧に載る (#1233)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  // 別ウィンドウのアプリと同じ面(中央の器)を、ショートカットキー(Ctrl+Alt+8)で開く(レビュー ⚠2)
  await page.keyboard.press('Control+Alt+8');
  const pane = page.locator('[data-pkc-view-pane="textlab"]');
  await expect(pane, 'テキスト整形の面が開かない').toBeVisible({ timeout: 15_000 });

  // 実ブラウザで打つ(input イベントが本物の経路で届く)
  const input = pane.locator('[data-pkc-field="textlab-input"]');
  await clickReal(page, input);
  await page.keyboard.type('- ＡＢＣ\n- １２３');
  const output = pane.locator('[data-pkc-field="textlab-output"]');
  await expect(output, '何も選ばないうちは入力のまま').toHaveValue('- ＡＢＣ\n- １２３');

  // 押された整え方は見分けられる(aria-pressed と、地の色が実際に変わる)
  const strip = pane.locator('[data-pkc-lab-op="strip-bullets"]');
  const bgBefore = await strip.evaluate((el) => getComputedStyle(el).backgroundColor);
  await clickReal(page, strip);
  await expect(strip).toHaveAttribute('aria-pressed', 'true');
  // ⚠ 押した直後はポインタが上に居る ── hover の地(と、それが薄れる途中の色。`--dur-fast`)だけで
  //   「前と違う」が成り立つので、外して遷移が走り切ってから読む
  await page.mouse.move(0, 0);
  await transitionsSettled(strip);
  const bgAfter = await strip.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bgAfter, '押した整え方が見た目で区別できない').not.toBe(bgBefore);
  await clickReal(page, pane.locator('[data-pkc-lab-op="to-halfwidth"]'));
  await expect(output, '重ねた整えが結果に出ない').toHaveValue('ABC\n123');

  // 置換(正規表現)も打つそばから効く
  await clickReal(page, pane.locator('[data-pkc-field="textlab-pattern"]'));
  await page.keyboard.type('\\d+');
  await clickReal(page, pane.locator('[data-pkc-field="textlab-replacement"]'));
  await page.keyboard.type('#');
  await expect(output).toHaveValue('ABC\n#');

  // 左右が並んで見え、どちらも押せる所に在る(縦に潰れていない)
  const [ib, ob] = await Promise.all([input.boundingBox(), output.boundingBox()]);
  expect(ib && ob && ib.x < ob.x && ib.height > 80 && ob.height > 80, '左右の欄が並んで見えていない').toBe(true);

  // 新しいノートにする ── 本物の一覧(保存された側)に載る
  await openBarMenu(page, 'textlab-out');
  await clickReal(page, pane.locator('[data-pkc-action="textlab-to-note"]'));
  await expect(pane.locator('[data-pkc-field="textlab-summary"]')).toContainText('新しいノート「ABC」を作りました');
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: 'ABC' }),
    '作ったノートが一覧に載らない',
  ).toHaveCount(1, { timeout: 10_000 });

  /**
   * 🔴 **重い正規表現でも画面が固まらない**(レビュー ⚠1)。`a` を 34 個 + `b` に `(a+)+$` を当てると、メインスレッドで回すと何秒も止まる。
   * ⚠ 戻りの数は `a` 1 個ごとにおよそ倍になる。以前の 26 個(約 2 の 26 乗)は手元で 1.9 秒前後と時間切れ(1.5 秒)のすぐ上で、
   *   速い CI の runner では時間切れの前に終わって「一致はありませんでした」になり落ちた(#2201 の smoke 1 本目)。
   *   34 個(その 256 倍)なら、速い runner でも時間切れより確実に重い(止めたワーカーは terminate するので CPU は残らない)。
   * ⚠ 本物のワーカーと `terminate()` を通す(unit は偽のワーカー / Node のスレッド)。
   *   見るのは ①式を入れた直後にページが応答する(往復が一瞬) ②やがて「重すぎるので止めました」と出る ③そのあと軽い式がまた動く(ワーカーが作り直される)。
   */
  const heavy = `${'a'.repeat(34)}b`;
  await input.fill(heavy);
  await pane.locator('[data-pkc-field="textlab-pattern"]').fill('(a+)+$');
  await pane.locator('[data-pkc-field="textlab-replacement"]').fill('x');
  const t0 = Date.now();
  await page.evaluate(() => 1);
  expect(Date.now() - t0, '重い置換の最中にページが固まった').toBeLessThan(1000);
  await expect(pane.locator('[data-pkc-field="textlab-summary"]'), '重い置換を止めたと言わない').toContainText(
    'この置換は重すぎるので止めました',
    { timeout: 15_000 },
  );
  await expect(output, '止めたのに結果が変わっている').toHaveValue(heavy);
  await pane.locator('[data-pkc-field="textlab-pattern"]').fill('a+');
  await expect(output, '止めたあと、軽い置換が動かない').toHaveValue('xb', { timeout: 15_000 });
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 計算スクラッチパッド: 書くと各行の右に結果が同じ高さで並び、値を直すと下も変わり、読み込み直しても式が戻る (#1230)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  // ショートカットキー(Ctrl+Alt+9)で開く(レビュー ⚠2)。もう一度押すと本文へ戻る
  await page.keyboard.press('Control+Alt+9');
  const pane = page.locator('[data-pkc-view-pane="calc"]');
  await expect(pane, '計算スクラッチパッドの面が開かない').toBeVisible({ timeout: 15_000 });
  const input = pane.locator('[data-pkc-field="calc-input"]');
  const results = pane.locator('[data-pkc-field="calc-results"] > div');

  await clickReal(page, input);
  await page.keyboard.type('基本単価 = 3200 円\n作業時間 = 40 時間\n小計 = 基本単価 * 作業時間\n\n電車 1200円\nバス 300円\n合計');
  await expect(results, '結果の行数が左の行数と違う').toHaveCount(7);
  await expect(results.nth(2)).toHaveText('128,000');
  await expect(results.nth(6)).toHaveText('1,500');

  // 🔴 右の結果が、左の同じ行と同じ高さに並ぶ(長い式でも 1 行ぶんずれない)
  const ys = await page.evaluate(() => {
    const ta = document.querySelector('[data-pkc-field="calc-input"]') as HTMLTextAreaElement;
    const rows = [...document.querySelectorAll('[data-pkc-field="calc-results"] > div')] as HTMLElement[];
    const cs = getComputedStyle(ta);
    const lh = parseFloat(cs.lineHeight);
    const top = ta.getBoundingClientRect().top + parseFloat(cs.paddingTop) + parseFloat(cs.borderTopWidth);
    return rows.map((r, i) => ({ row: r.getBoundingClientRect().top, line: top + i * lh }));
  });
  for (const [i, y] of ys.entries()) {
    expect(Math.abs(y.row - y.line), `${i + 1} 行目の結果が左の行とずれている`).toBeLessThan(2);
  }

  // 値を直すと、下の結果も変わる(追従)
  await input.evaluate((el) => {
    const t = el as HTMLTextAreaElement;
    t.setSelectionRange(0, 0);
    t.focus();
  });
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('End');
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('Backspace'); // 「3200 円」を消す
  await page.keyboard.type('4000 円');
  await expect(results.nth(2), '上の値を直しても下の結果が変わらない').toHaveText('160,000');

  // 🔴 窓を閉じる・隠れる直前に、待たずに保存される(レビュー ⚠7)。打鍵の 400ms 後を待たずに、保存先を直に読む
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect(
    await page.evaluate(() => localStorage.getItem('pkc3.calc-draft')),
    'pagehide で待たずに保存されていない(最後の数文字が落ちる)',
  ).toContain('4000 円');

  // 読み込み直しても式が戻る(自動で覚える)
  await page.reload();
  await page.evaluate(() => {
    location.hash = '#pkc?view=calc';
  });
  await expect(pane).toBeVisible({ timeout: 15_000 });
  await expect(input, '読み込み直したら式が消えた').toHaveValue(/4000 円/);
  await expect(results.nth(2)).toHaveText('160,000');

  // ノートにする(表)── 本物の一覧に載る
  await openBarMenu(page, 'calc-out');
  await clickReal(page, pane.locator('[data-pkc-action="calc-to-table"]'));
  await expect(pane.locator('[data-pkc-field="calc-status"]')).toContainText('新しいノート「計算メモ');
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]', { hasText: '計算メモ' }),
    '作ったノートが一覧に載らない',
  ).toHaveCount(1, { timeout: 10_000 });
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 差分マージ: 2 つのノートのちがいを 1 か所ずつ取り込み、保存すると本物の保存先が変わる (#1231)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  const rowLids = async (): Promise<string[]> =>
    page
      .locator('[data-pkc-region="filer-table"] [data-pkc-entry]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-pkc-entry') ?? ''));
  await createEntry(page, 'text');
  await writeBody(page, '# 甲\n\nりんご\nみかん\nぶどう');
  const first = await rowLids();
  await createEntry(page, 'text');
  await writeBody(page, '# 甲\n\nバナナ\nみかん\nぶどう\nもも');
  const both = await rowLids();
  const lidA = first[0]!;
  const lidB = both.find((l) => !first.includes(l))!;
  expect(lidA && lidB && lidA !== lidB, '2 つのノートの lid が読めない').toBe(true);

  // ショートカットキー(Ctrl+Alt+0)で開く(レビュー ⚠2)
  await page.keyboard.press('Control+Alt+0');
  const pane = page.locator('[data-pkc-view-pane="diff"]');
  await expect(pane, '差分マージの面が開かない').toBeVisible({ timeout: 15_000 });
  const pickNote = (side: 'left' | 'right'): ReturnType<typeof page.locator> =>
    pane.locator(`[data-pkc-field="diff-side"][data-pkc-side="${side}"] [data-pkc-pick="note"]`);
  await pickNote('left').selectOption(lidA);
  await pickNote('right').selectOption(lidB);
  const summary = pane.locator('[data-pkc-field="diff-summary"]');
  await expect(summary, '左右のちがいが出ない').toHaveText('ちがい 2 か所', { timeout: 10_000 });

  // 左右の欄が並んで見え、塊の中の行は同じ高さで並ぶ
  const hunk = pane.locator('[data-pkc-field="diff-hunk"]').first();
  const cells = hunk.locator('li');
  const [l, r] = await Promise.all([cells.nth(0).boundingBox(), cells.nth(1).boundingBox()]);
  expect(l && r && l.x < r.x && Math.abs(l.y - r.y) < 2, '左右の升が同じ行に並んでいない').toBe(true);

  // 何も取り込んでいないうちは保存を押せない。押せる所に在る → を押す
  const save = pane.locator('[data-pkc-action="diff-save"]');
  await expect(save).toBeDisabled();
  await clickReal(page, hunk.locator('[data-pkc-action="diff-take"][data-pkc-from="b"]'));
  await expect(summary).toHaveText('ちがい 1 か所');
  await expect(save, '取り込んだのに保存が押せない').toBeEnabled();
  // 取り消せる
  await clickReal(page, pane.locator('[data-pkc-action="diff-undo"]'));
  await expect(summary).toHaveText('ちがい 2 か所');
  await clickReal(page, hunk.locator('[data-pkc-action="diff-take"][data-pkc-from="b"]'));

  // 保存 → 本物の保存先が変わる(別の相手に選び直して読み直すと、取り込んだ分のちがいが消えている)
  await clickReal(page, save);
  await expect(summary).toContainText('保存しました', { timeout: 15_000 });
  await pickNote('left').selectOption('');
  await pickNote('left').selectOption(lidA);
  await expect(summary, '保存したのに、読み直すと元のまま').toHaveText('ちがい 1 か所', { timeout: 10_000 });

  /**
   * 🔴 **塊の中の 1 行だけを取り込む**(レビュー ⚠5)。保存の後に残ったちがいは「ぶどう」(改行の有無)と「もも」(右にだけ)の
   * 2 対 ── 最後の対(右にだけある「もも」)を、行ごとのボタンで除く。本物の CSS で、ボタンが升の中で押せる所に在ることも見る。
   */
  const pairs = pane.locator('[data-pkc-action="diff-take-pair"][data-pkc-from="a"]');
  await expect(pairs, '行ごとの取り込みボタンが対の数だけ無い').toHaveCount(2);
  await expect(pairs.last()).toBeVisible();
  await clickReal(page, pairs.last());
  await expect(pairs, '行ごとに取り込んだ対が残っている').toHaveCount(1);
  await clickReal(page, pane.locator('[data-pkc-action="diff-undo"]'));
  await expect(pairs, '取り消しても対が戻らない').toHaveCount(2);

  /**
   * 🔴 **取り込みがあるのに相手を選び直すと、確認が出る**(レビュー ⚠6)。「やめる」で選び所も取り込みも元のまま。
   */
  await clickReal(page, pairs.last());
  await pickNote('right').selectOption('');
  await expect(page.getByText('取り込んだ変更は、まだ保存していません'), '確認が出ない').toBeVisible({ timeout: 10_000 });
  await clickReal(page, page.getByRole('button', { name: 'やめる' }));
  await expect(pairs, 'やめたのに取り込みが消えた').toHaveCount(1);
  await expect(pickNote('right'), 'やめたのに選び所が戻っていない').toHaveValue(lidB);
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 集計と PC: アプリの一覧のタイルから別ウィンドウで開き、本物の面が描かれる (#300)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await openBrowse(page, 'launcher');

  for (const [tile, view] of [
    ['builtin:query', 'query'],
    ['builtin:pc', 'pc'],
  ] as const) {
    // ⚠ 押した瞬間に別ウィンドウが開く(確認の画面は挟まない)。開いた窓は同じアプリで、画面はアドレスの `view=` で決まる
    const opened = page.context().waitForEvent('page', { timeout: 20_000 });
    // ⚠ 2 回押す(1 回目は印が付くだけ ── #857 段①b)
    await openTile(page, `[data-pkc-action="open-tile"][data-pkc-tile="${tile}"]`);
    const popup = await opened;
    await popup.waitForLoadState('domcontentloaded');
    expect(popup.url(), `${tile} の窓が ${view} の画面を指していない`).toContain(`view=${view}`);
    const pane = popup.locator(`[data-pkc-view-pane="${view}"]`);
    await expect(pane, `${view} の画面が別ウィンドウに出ない`).toBeVisible({ timeout: 30_000 });
    if (view === 'pc') {
      // 題と中身(フォルダを選ぶボタン、または使えない理由)が描かれている ── 空の器で終わらない
      await expect(pane.locator('[data-pkc-field="pane-title"]')).toContainText('PC');
      await expect(
        pane.locator('[data-pkc-action="pc-pick-folder"], [data-pkc-field="pc-note"]').first(),
        'PC の中身が描かれていない',
      ).toBeVisible();
    } else {
      await expect(pane, '集計の画面が空').not.toBeEmpty();
    }
    await popup.close();
  }
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

test('🔴 コマンドシェル: 打って Enter で結果が出て、移す・作るが本物の保存先へ届き、↑ で履歴が戻り、左のタブでも同じ履歴で使える (#274)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  // ショートカットキー(Ctrl+Alt+;)で開く
  await page.keyboard.press('Control+Alt+Semicolon');
  const pane = page.locator('[data-pkc-view-pane="shell"]');
  await expect(pane, 'コマンドシェルの面が開かない').toBeVisible({ timeout: 15_000 });
  const input = pane.locator('[data-pkc-field="shell-input"]');
  const log = pane.locator('[data-pkc-field="shell-log"]');

  await clickReal(page, input);
  await page.keyboard.type('mkdir 資料');
  await page.keyboard.press('Enter');
  await expect(log).toContainText('1 件を実行しました', { timeout: 10_000 });
  await page.keyboard.type('new 買い物メモ 牛乳');
  await page.keyboard.press('Enter');
  await expect(log).toContainText('を作りました', { timeout: 10_000 });
  await page.keyboard.type('find 買い物');
  await page.keyboard.press('Enter');
  await expect(log, '題名で探した結果の表に出ない').toContainText('買い物メモ');
  await page.keyboard.type('mv #1 資料');
  await page.keyboard.press('Enter');
  await expect(log).toContainText('移しました', { timeout: 10_000 });
  await page.keyboard.type('ls 資料');
  await page.keyboard.press('Enter');
  const rows = log.locator('[data-pkc-field="shell-block"]').last().locator('tbody tr');
  await expect(rows, '移したノートが資料の中に居ない').toHaveCount(1);

  // 新しく作る
  await page.keyboard.type('new 資料/シェルから作った 本文です');
  await page.keyboard.press('Enter');
  await expect(log.locator('[data-pkc-field="shell-block"]').last()).toContainText('を作りました', { timeout: 10_000 });

  // 🔴 ↑ で履歴が戻る(本文は履歴に残さないので、題名までが戻る)・Tab で補完される
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('new 資料/シェルから作った');
  await page.keyboard.press('ArrowDown');
  await expect(input).toHaveValue('');
  await page.keyboard.type('mk');
  await page.keyboard.press('Tab');
  await expect(input).toHaveValue('mkdir ');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // 🔴 マウスだけでも: 履歴ボタン → 行を押すと入力欄に入る
  await clickReal(page, pane.locator('[data-pkc-action="shell-history-menu"]'));
  await clickReal(page, pane.locator('[data-pkc-region="shell-complete"] [data-pkc-action="shell-recall"]').first());
  await expect(input).toHaveValue('new 資料/シェルから作った');

  // 履歴は端末に保存されている
  expect(await page.evaluate(() => localStorage.getItem('pkc3.shell-history'))).toContain('mkdir 資料');

  // 左のペインの「シェル」タブ(別ウィンドウが塞がれたときの退避先)で、同じ履歴を使える
  await openBrowseTab(page, 'shell');
  const tab = page.locator('[data-pkc-browse-pane="shell"]');
  await expect(tab, '左のシェルのタブが開かない').toBeVisible();
  const tabInput = tab.locator('[data-pkc-field="shell-input"]');
  await clickReal(page, tabInput);
  await page.keyboard.press('ArrowUp');
  await expect(tabInput, '左のタブで履歴が戻らない').not.toHaveValue('');
  await page.keyboard.press('Escape');
  await page.keyboard.type('cd 資料');
  await page.keyboard.press('Enter');
  // 🔴 cd すると「現在地:」の行も変わる(state が動かなくても塗り直す)
  await expect(tab.locator('[data-pkc-field="shell-cwd"]')).toHaveText('現在地: /資料');
  await page.keyboard.type('pwd');
  await page.keyboard.press('Enter');
  await expect(tab.locator('[data-pkc-field="shell-block"]').last()).toContainText('/資料');

  // 🔴 F: 履歴の一覧を開いて Esc を押すと、一覧だけが閉じる(開いているノートは閉じず、選択も変わらない)
  await page.keyboard.type('ls');
  await page.keyboard.press('Enter');
  await clickReal(page, tab.locator('[data-pkc-field="shell-block"]').last().locator('tbody tr[data-pkc-entry]').first());
  const selected = page.locator('[data-pkc-region="filer-table"] [data-pkc-selected]');
  await expect(selected, '表の行を押してもノートが選ばれない').toHaveCount(1);
  const selectedLid = await selected.first().getAttribute('data-pkc-entry');
  await clickReal(page, tab.locator('[data-pkc-action="shell-history-menu"]'));
  const menu = tab.locator('[data-pkc-region="shell-complete"]');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu, 'Esc で履歴の一覧が閉じない').toBeHidden();
  await expect(tabInput, '閉じたあと入力欄にフォーカスが戻らない').toBeFocused();
  await expect(selected, 'Esc でノートの選択が変わった').toHaveCount(1);
  expect(await selected.first().getAttribute('data-pkc-entry')).toBe(selectedLid);
  // 🔴 B: 入力が残っている Esc は入力を空にし、空の Esc はフォーカスを外すだけ ── どちらもノートの選択を変えない
  await page.keyboard.type('mv 資');
  await page.keyboard.press('Escape');
  await expect(tabInput, '一覧を閉じる Esc で入力が消えた').toHaveValue('mv 資');
  await page.keyboard.press('Escape');
  await expect(tabInput, '入力が残っている Esc で空にならない').toHaveValue('');
  await expect(selected, '入力を空にする Esc でノートの選択が変わった').toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(tabInput, '空の Esc でフォーカスが外れない').not.toBeFocused();
  await expect(selected, 'フォーカスを外す Esc でノートの選択が変わった').toHaveCount(1);
  expect(await selected.first().getAttribute('data-pkc-entry')).toBe(selectedLid);

  // 🔴 2 ペインのコマンドライン(#241)── 同じ起動の続きで確かめる(起動を増やさない)。同じコマンド表の help が読め、2 ペインに無いコマンドは断る
  await page.keyboard.press('Control+Alt+6');
  const dual = page.locator('[data-pkc-view-pane="dual"]');
  await expect(dual).toBeVisible({ timeout: 15_000 });
  const cmd = dual.locator('[data-pkc-region="dual-cmdline"]');
  await expect(cmd, '2 ペインにコマンドラインが無い').toBeVisible();
  const cmdInput = cmd.locator('[data-pkc-field="shell-input"]');
  const out = cmd.locator('[data-pkc-region="dual-cmd-out"]');

  await clickReal(page, cmdInput);
  await page.keyboard.type('ls');
  await page.keyboard.press('Enter');
  await expect(out, '結果がコマンドラインの上に出ない').toContainText('件');
  await page.keyboard.type('help');
  await page.keyboard.press('Enter');
  await expect(out).toContainText('コマンドは英語でも日本語でも打てます');
  await page.keyboard.type('sql SELECT 1');
  await page.keyboard.press('Enter');
  await expect(out, '2 ペインでは sql は使えない').toContainText('コマンドはありません');
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **別ウィンドウの面は、左の一覧・右の情報・左端のバーを畳んで窓いっぱいに始まる**(#1442 段①)。
 *
 * - 既定の開き方が「別のウィンドウ」(設定を触らずにタイルを押す ── `popup` + 大きさで開く)
 * - 窓の中: 一覧 / 情報 / バーが畳まれ、面が窓の幅をほぼ使い切る(対照群: 本体の窓は 3 つとも出ている)
 * - 窓の中で戻せる(列の帯・バーの帯)
 * - 本体と窓は同じ origin の `localStorage` を共有する ── **窓で畳んでも戻しても `pkc3.panes` は動かない**
 * - 窓が塞がれたら、本体の左のペインのタブに落ち、何も畳まれない
 */
test('🔴 別ウィンドウの予定表は一覧・情報・バーを畳んで始まり、窓の中で戻せて、本体の記録(pkc3.panes)は動かない (#1442)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.evaluate(() => localStorage.setItem('pkc3.panes', 'append'));
  await openBrowse(page, 'launcher');
  const shellOf = (p: import('@playwright/test').Page) => p.locator('[data-pkc-region="shell"]');
  // 対照群: 本体の窓は 3 つとも出ている
  await expect(shellOf(page)).not.toHaveAttribute('data-pkc-hidden-panes', /sidebar|inspector|rail/);

  const opened = page.context().waitForEvent('page', { timeout: 20_000 });
  await openTile(page, '[data-pkc-action="open-tile"][data-pkc-tile="builtin:schedule"]');
  const popup = await opened;
  await popup.setViewportSize({ width: 1100, height: 800 });
  await popup.waitForLoadState('domcontentloaded');
  const pane = popup.locator('[data-pkc-view-pane="schedule"]');
  await expect(pane, '予定表が別ウィンドウに出ない').toBeVisible({ timeout: 30_000 });

  const hidden = async (): Promise<string[]> =>
    ((await shellOf(popup).getAttribute('data-pkc-hidden-panes')) ?? '').split(/\s+/).filter((t) => t !== '');
  await expect.poll(hidden, '窓で一覧・情報・バーが畳まれていない').toEqual(expect.arrayContaining(['sidebar', 'inspector', 'rail']));
  await expect(popup.locator('[data-pkc-region="sidebar"]')).toBeHidden();
  await expect(popup.locator('[data-pkc-region="inspector"]')).toBeHidden();
  const railBox = await popup.locator('[data-pkc-region="rail"]').boundingBox();
  expect(railBox!.width, '畳んだバーが広すぎる(40px 以下のはず)').toBeLessThanOrEqual(40);
  // 面が窓の幅をほぼ使い切る(畳んだバー 40px + 4px の掴む帯 2 本 + 余白)
  const paneBox = await pane.boundingBox();
  expect(paneBox!.width, `面が窓いっぱいに広がっていない(${String(paneBox!.width)}px)`).toBeGreaterThan(1100 - 80);

  /**
   * 🔴 **畳んだバーにも、メッセージの入口が残り、押すと履歴が開く**(#1442 段① レビュー ⚠2。CLAUDE.md §2-3)。
   * ⚠ 他のタイルは隠れている(入口だけが残る)/ 入口は実クリックで押せる / 状態(注意)がバッジに出る。
   */
  const entry = popup.locator('[data-pkc-region="rail"] [data-pkc-field="message-entry"]');
  await expect(entry, '畳んだバーにメッセージの入口が無い').toBeVisible();
  await expect(popup.locator('[data-pkc-region="rail"] [data-pkc-action="show-trash"]'), '他のタイルまで出ている').toBeHidden();
  // 注意を 1 件起こす: 日付を消して時刻だけ入れて「予定を追加」(理由がメッセージに出る)
  await popup.locator('[data-pkc-field="schedule-quick-date"]').fill('');
  await popup.locator('[data-pkc-field="schedule-quick-time"]').fill('09:00');
  await clickReal(popup, popup.locator('[data-pkc-action="schedule-quick-add"]'));
  await expect
    .poll(async () => (await popup.locator('[data-pkc-field="message-badge"]').first().textContent())?.trim(), {
      message: '注意を起こしたのに、畳んだバーの入口のバッジに出ない',
    })
    .not.toBe('');
  const pop = await openMessagePopover(popup);
  await expect(pop, '畳んだバーの入口からポップオーバーが開かない').toBeVisible();
  await popup.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  await expect.poll(hidden, 'ポップオーバーを開閉しただけで畳みが変わった').toEqual(expect.arrayContaining(['rail']));

  // 窓の中で戻せる(列の帯 → 一覧、バーの帯 → バー)。⚠ 戻しても本体の記録は動かない
  await clickReal(popup, popup.locator('[data-pkc-action="toggle-pane"][data-pkc-pane="sidebar"]'));
  await expect(popup.locator('[data-pkc-region="sidebar"]'), '一覧を戻せない').toBeVisible();
  await clickReal(popup, popup.locator('[data-pkc-region="rail-toggle"]'));
  await expect.poll(hidden, 'バーを戻せない').not.toContain('rail');
  expect((await popup.locator('[data-pkc-region="rail"]').boundingBox())!.width).toBeGreaterThan(30);
  await clickReal(popup, popup.locator('[data-pkc-region="rail-toggle"]'));
  await expect.poll(hidden, 'バーを畳み直せない').toContain('rail');
  expect(
    await popup.evaluate(() => localStorage.getItem('pkc3.panes')),
    '窓の畳みが本体と共有の記録(pkc3.panes)へ書かれた',
  ).toBe('append');

  /**
   * 🔴 **面を離れたら戻す / 面から面へ移っても畳み直さない**(#1442 段① レビュー ⚠1)。
   * 一覧は上で user が戻した ── 別の面(集計)へ移っても畳み直されない。本文へ戻ると、窓のために畳んだ物(情報・バー)が戻る。
   */
  await popup.evaluate(() => {
    location.hash = '#pkc?view=query';
  });
  await expect(popup.locator('[data-pkc-view-pane="query"]'), '別の面へ移れない').toBeVisible({ timeout: 15_000 });
  await expect(popup.locator('[data-pkc-region="sidebar"]'), '面から面へ移ったら、戻した一覧が畳み直された').toBeVisible();
  await popup.keyboard.press('Alt+1'); // 本文へ戻る(面を離れる)
  await expect(popup.locator('[data-pkc-view-pane="query"]'), '本文へ戻れない').toBeHidden({ timeout: 15_000 });
  await expect.poll(hidden, '面を離れたのに、窓のために畳んだ物が戻らない').not.toEqual(expect.arrayContaining(['rail']));
  expect(await hidden()).not.toContain('inspector');
  await popup.close();

  // 🔴 写した `#pkc?view=` の URL で開いたふつうのタブ(PKC が開いた窓ではない)は畳まない
  const copied = await page.context().newPage();
  await copied.goto('/#pkc?view=schedule');
  await expect(copied.locator('[data-pkc-view-pane="schedule"]'), '写した URL で面が開かない').toBeVisible({ timeout: 30_000 });
  await expect(shellOf(copied), '写した URL のタブまで畳まれた').not.toHaveAttribute('data-pkc-hidden-panes', /sidebar|inspector|rail/);
  await copied.close();
  await expect(shellOf(page), '本体の窓の版面が変わった').not.toHaveAttribute('data-pkc-hidden-panes', /sidebar|inspector|rail/);

  // 窓が塞がれたら、本体の左のペインのタブに落ち、何も畳まれない(中央は奪わない)
  await page.evaluate(() => {
    (window as unknown as { __pkcRealOpen?: typeof window.open }).__pkcRealOpen = window.open.bind(window);
    window.open = (() => null) as typeof window.open;
  });
  await openTile(page, '[data-pkc-action="open-tile"][data-pkc-tile="builtin:schedule"]');
  await expect(page.locator('[data-pkc-browse-pane="schedule"]'), '塞がれたのに左のタブへ落ちない').toBeVisible({ timeout: 15_000 });
  await expect(shellOf(page), '退避したのに畳まれた').not.toHaveAttribute('data-pkc-hidden-panes', /sidebar|inspector|rail/);
  await page.evaluate(() => {
    const w = window as unknown as { __pkcRealOpen?: typeof window.open };
    if (w.__pkcRealOpen) window.open = w.__pkcRealOpen;
  });
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **広い別ウィンドウ(1100×800)で、連絡先・時間・録ったもの・予定表が幅と高さを使う**(#1442 S3-1。Stage 3 PR-1)。
 *
 * ⚠ 直す前は、どの面も左の列(242px)の縦 1 列をそのまま広げただけだった ── 連絡先は左 1/3 だけに積まれて右が空く /
 *   時間は 1 件 4 行 / 録ったものは行いっぱいのボタン / 予定表は操作が上の 4 割を占めて一覧が下へ押し下げられていた。
 * 🔑 観測点は**実座標**(`boundingBox`)。unit(happy-dom)は寸法を持たないので、横に並ぶ・高さを使うはここでしか見えない。
 *   対照群 = **左の列(狭い面)では従来どおり縦 1 列**(退行防止。同じ描画器・同じ規則の別の幅)。
 *   窓の幅(1100)・スマホ幅(390)・明暗の 3 通りで見る。
 */
async function seedWideWindowData(page: import('@playwright/test').Page): Promise<void> {
  const iso = (d: number): string => {
    const t = new Date();
    t.setDate(t.getDate() + d);
    return `${String(t.getFullYear())}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  };
  const people = [
    ['090-1234-5678', 'taro@example.com', '例の会社'],
    ['03-1111-2222', 'hanako@example.com', '北の商店'],
    ['080-9999-0000', 'ichiro@example.com', '南の工房'],
  ];
  for (const [t, m, o] of people) {
    await createEntry(page, 'text');
    await writeBody(page, `---\ntel: ${t}\nemail: ${m}\norg: ${o}\n---\n\n# 連絡先メモ`);
  }
  const work = [0, -1].flatMap((k) => [
    `- 作業 ${iso(k)} 09:00–09:45(0:45) 見積の作成`,
    `- 作業 ${iso(k)} 14:00–15:30(1:30) 資料づくり`,
  ]);
  await createEntry(page, 'text');
  await writeBody(page, `---\ndate: ${iso(0)} 10:00\n---\n\n# 朝会\n\n${work.join('\n')}\n\n- [ ] 資料を送る @${iso(1)}`);
  // 音の添付 2 本(最小の WAV)── 録ったものの面に並ぶ
  const wav = (ms: number): Buffer => {
    const rate = 8000;
    const n = Math.floor((rate * ms) / 1000);
    const b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0);
    b.writeUInt32LE(36 + n * 2, 4);
    b.write('WAVEfmt ', 8);
    b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20);
    b.writeUInt16LE(1, 22);
    b.writeUInt32LE(rate, 24);
    b.writeUInt32LE(rate * 2, 28);
    b.writeUInt16LE(2, 32);
    b.writeUInt16LE(16, 34);
    b.write('data', 36);
    b.writeUInt32LE(n * 2, 40);
    return b;
  };
  for (const [i, ms] of [1200, 2200, 900].entries()) {
    await page.setInputFiles('[data-pkc-field="attach-input"]', { name: `録音${String(i + 1)}.wav`, mimeType: 'audio/wav', buffer: wav(ms) });
    // ⚠ 入るのを待ってから次を渡す(続けて渡すと、取り込みの途中で渡した分が落ちる ── 実測: 5 回に 1 回、2 件目が並ばなかった)
    await expect(page.locator('[data-pkc-region="detail"]'), `録音${String(i + 1)}.wav が本文に入らない`).toContainText(`録音${String(i + 1)}.wav`, { timeout: 15_000 });
    await writesLanded(page);
  }
}

/** 面の窓をタイルから開く(user と同じ手 ── 2 回押す)。 */
async function openAppWindow(
  page: import('@playwright/test').Page,
  tile: string,
  pane: string,
  size: { width: number; height: number },
): Promise<import('@playwright/test').Page> {
  await openBrowse(page, 'launcher');
  const opened = page.context().waitForEvent('page', { timeout: 20_000 });
  await openTile(page, `[data-pkc-action="open-tile"][data-pkc-tile="builtin:${tile}"]`);
  const win = await opened;
  await win.setViewportSize(size);
  await expect(win.locator(`[data-pkc-view-pane="${pane}"]`), `${tile} の窓が出ない`).toBeVisible({ timeout: 30_000 });
  return win;
}

type Box = { x: number; y: number; width: number; height: number };
/**
 * 寸法を読む。⚠ 配色を替えた直後は面が描き直されて一瞬 null になる(実測: 1 回だけ落ちた)── 見えるまで待ってから読む。
 * 待つのは「見えること」であって時間ではない(`toBeVisible` が再描画を跨いで待つ)。
 */
const boxOf = async (l: import('@playwright/test').Locator): Promise<Box> => {
  let b: Box | null = null;
  await expect
    .poll(async () => {
      b = await l.first().boundingBox();
      return b !== null;
    }, { message: 'boundingBox が取れない(見えていない)' })
    .toBe(true);
  return b as unknown as Box;
};
/** 文書が横にはみ出していない(窓の横スクロールが無い)。 */
async function expectNoHorizontalScroll(win: import('@playwright/test').Page, label: string): Promise<void> {
  const over = await win.evaluate(() => {
    const e = document.scrollingElement;
    return e === null ? 0 : e.scrollWidth - e.clientWidth;
  });
  expect(over, `${label}: 文書が横にはみ出している(${String(over)}px)`).toBeLessThanOrEqual(0);
}

test('🔴 広い別ウィンドウ: 連絡先・時間・録ったもの・予定表が幅と高さを使い、左の列は縦 1 列のまま、スマホ幅でも崩れない (#1442 S3-1)', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await seedWideWindowData(page);

  /**
   * ① 対照群: 左の列(狭い面)は従来どおり縦 1 列。⚠ 広い面の規則(`[data-pkc-view-pane]`)が左の列へ漏れていないこと。
   */
  await openBrowseTab(page, 'contacts');
  const leftCards = page.locator('[data-pkc-browse-pane="contacts"] [data-pkc-field="contacts-list"] > li');
  await expect(leftCards, '連絡先が左の列に並ばない').toHaveCount(3, { timeout: 15_000 });
  const l0 = await boxOf(leftCards.nth(0));
  const l1 = await boxOf(leftCards.nth(1));
  expect(Math.abs(l0.x - l1.x), '左の列の連絡先が複数列になった(縦 1 列のはず)').toBeLessThan(2);
  expect(l1.y, '左の列の連絡先が縦に積まれていない').toBeGreaterThan(l0.y + l0.height - 2);
  await openBrowseTab(page, 'schedule');
  await expect(page.locator('[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-rail"]'), '左の列の予定に、広い面だけの箱ができた').toHaveCount(0);
  await openBrowseTab(page, 'timers');
  const tRow = page.locator('[data-pkc-browse-pane="timers"] [data-pkc-field="timers-list"] > li').first();
  await expect(tRow, '時間が左の列に並ばない').toBeVisible({ timeout: 15_000 });
  const tWhen = await boxOf(tRow.locator('[data-pkc-field="timers-when"]'));
  const tNote = await boxOf(tRow.locator('[data-pkc-field="timers-note-open"]'));
  expect(tNote.y, '左の列の時間が表になった(縦に積むはず)').toBeGreaterThan(tWhen.y + tWhen.height - 2);
  await openBrowseTab(page, 'captures');
  const leftCaps = page.locator('[data-pkc-browse-pane="captures"] [data-pkc-field="captures-list"] > li');
  await expect(leftCaps.first(), '録ったものが左の列に並ばない').toBeVisible({ timeout: 15_000 });
  const lc0 = await boxOf(leftCaps.nth(0));
  const lc1 = await boxOf(leftCaps.nth(1));
  expect(Math.abs(lc0.x - lc1.x), '左の列の録ったものが複数列になった').toBeLessThan(2);

  const wide = { width: 1100, height: 800 };
  const phone = { width: 390, height: 844 };

  /** ② 連絡先: カードが 2 列以上に並び(同じ行は top が揃う)、右の余白を使う。 */
  {
    const win = await openAppWindow(page, 'contacts', 'contacts', wide);
    const cards = win.locator('[data-pkc-view-pane="contacts"] [data-pkc-field="contacts-list"] > li');
    await expect(cards, '窓に連絡先が並ばない').toHaveCount(3, { timeout: 15_000 });
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      const a = await boxOf(cards.nth(0));
      const b = await boxOf(cards.nth(1));
      expect(b.x, `[${scheme}] 連絡先が横に並んでいない(縦 1 列のまま)`).toBeGreaterThan(a.x + a.width - 2);
      expect(Math.abs(a.y - b.y), `[${scheme}] 同じ行のカードの top が揃っていない`).toBeLessThan(2);
      const right = Math.max(...(await Promise.all([0, 1, 2].map(async (i) => { const c = await boxOf(cards.nth(i)); return c.x + c.width; }))));
      expect(right, `[${scheme}] 連絡先が窓の幅を使い切っていない(右が空く)`).toBeGreaterThan(wide.width - 80);
      await expectNoHorizontalScroll(win, `[${scheme}] 連絡先`);
    }
    await win.setViewportSize(phone);
    // 🔴 幅を変えた直後の 1 回読みにしない(PR #2117 のフル smoke で負荷下に 1 回揺れた)── 並びが落ち着くまで待って読む
    await expect
      .poll(async () => {
        const a = await boxOf(cards.nth(0));
        const b = await boxOf(cards.nth(1));
        return Math.abs(a.x - b.x) < 2 && a.x + a.width <= phone.width + 1;
      }, { message: '[スマホ幅] 連絡先が 1 列に戻らない / 画面の右へはみ出す', timeout: 10_000 })
      .toBe(true);
    await expectNoHorizontalScroll(win, '[スマホ幅] 連絡先');
    await win.close();
  }

  /** ③ 時間: 1 件が 1 行の表(時間帯 | 名前 | ノート | 操作 が同じ行に並ぶ)。 */
  {
    const win = await openAppWindow(page, 'timers', 'timers', wide);
    const row = win.locator('[data-pkc-view-pane="timers"] [data-pkc-field="timers-list"] > li').first();
    await expect(row, '窓に計った時間が並ばない').toBeVisible({ timeout: 15_000 });
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      const when = await boxOf(row.locator('[data-pkc-field="timers-when"]'));
      const name = await boxOf(row.locator('[data-pkc-field="timers-name"]'));
      const note = await boxOf(row.locator('[data-pkc-field="timers-note-open"]'));
      const tools = await boxOf(row.locator('[data-pkc-field="timers-tools"]'));
      expect(name.x, `[${scheme}] 名前が時間帯の右に並んでいない`).toBeGreaterThan(when.x + when.width - 2);
      expect(note.x, `[${scheme}] ノートが名前の右に並んでいない`).toBeGreaterThan(name.x + name.width - 2);
      expect(tools.x, `[${scheme}] 操作がノートの右に並んでいない`).toBeGreaterThan(note.x + note.width - 2);
      // 1 行に収まる(4 つの top が揃う ── 縦に積まれていない)
      expect(Math.max(when.y, name.y, note.y, tools.y) - Math.min(when.y, name.y, note.y, tools.y), `[${scheme}] 時間の行が縦に積まれている`).toBeLessThan(24);
      expect(tools.x + tools.width, `[${scheme}] 操作が窓の右端まで使われていない`).toBeGreaterThan(wide.width - 60);
      await expectNoHorizontalScroll(win, `[${scheme}] 時間`);
    }
    await win.setViewportSize(phone);
    // 🔴 並びが落ち着くまで待って読む(連絡先と同じ理由)
    await expect
      .poll(async () => {
        const when = await boxOf(row.locator('[data-pkc-field="timers-when"]'));
        const note = await boxOf(row.locator('[data-pkc-field="timers-note-open"]'));
        return note.y > when.y + when.height - 2;
      }, { message: '[スマホ幅] 時間が縦に積まれない', timeout: 10_000 })
      .toBe(true);
    await expectNoHorizontalScroll(win, '[スマホ幅] 時間');
    await win.close();
  }

  /** ④ 録ったもの: カードが 2 列以上、ボタンは行いっぱいに伸びず横に並ぶ。 */
  {
    const win = await openAppWindow(page, 'captures', 'captures', wide);
    const cards = win.locator('[data-pkc-view-pane="captures"] [data-pkc-field="captures-list"] > li');
    await expect(cards.nth(1), '窓に録ったものが 2 件並ばない').toBeVisible({ timeout: 15_000 });
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      const a = await boxOf(cards.nth(0));
      const b = await boxOf(cards.nth(1));
      expect(b.x, `[${scheme}] 録ったものが横に並んでいない`).toBeGreaterThan(a.x + a.width - 2);
      expect(Math.abs(a.y - b.y), `[${scheme}] 同じ行のカードの top が揃っていない`).toBeLessThan(2);
      const play = await boxOf(cards.nth(0).locator('[data-pkc-field="capture-play"]'));
      const text = await boxOf(cards.nth(0).locator('[data-pkc-field="capture-transcribe"]'));
      expect(text.x, `[${scheme}] ボタンが横に並んでいない(縦に積まれている)`).toBeGreaterThan(play.x + play.width - 2);
      expect(text.width, `[${scheme}] ボタンが行いっぱいに伸びている`).toBeLessThan(a.width / 2);
      await expectNoHorizontalScroll(win, `[${scheme}] 録ったもの`);
    }
    // 聞くと、その 1 枚だけ行いっぱいに広がる(波形・再生機が窮屈にならない)
    await clickReal(win, cards.nth(0).locator('[data-pkc-field="capture-play"]'));
    await expect(cards.nth(0), '聞いている 1 枚の印が付かない').toHaveAttribute('data-pkc-capture-open', '');
    const open = await boxOf(cards.nth(0));
    expect(open.width, '聞いている 1 枚が行いっぱいに広がらない').toBeGreaterThan(wide.width - 120);
    await clickReal(win, cards.nth(0).locator('[data-pkc-action="capture-stop"]'));
    await win.setViewportSize(phone);
    // 🔴 並びが落ち着くまで待って読む(連絡先と同じ理由)
    await expect
      .poll(async () => {
        const a = await boxOf(cards.nth(0));
        const b = await boxOf(cards.nth(1));
        return Math.abs(a.x - b.x) < 2;
      }, { message: '[スマホ幅] 録ったものが 1 列に戻らない', timeout: 10_000 })
      .toBe(true);
    await expectNoHorizontalScroll(win, '[スマホ幅] 録ったもの');
    await win.close();
  }

  /**
   * ⑤ 予定表: 左に操作の列・右に見る所(一覧 / 月 / 週)が同じ top で横に並び、見る所が窓の高さを使う。
   *   「+」は日の見出しのすぐ隣(右端へ孤立しない)。月は高さいっぱいに伸びる。スマホ幅は操作 → 見る所の縦積み。
   */
  {
    const win = await openAppWindow(page, 'schedule', 'schedule', wide);
    const rail = win.locator('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-rail"]');
    const main = win.locator('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-main"]');
    await expect(win.locator('[data-pkc-region="schedule-group"]').first(), '窓に予定の束が出ない').toBeVisible({ timeout: 15_000 });
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      const r = await boxOf(rail);
      const m = await boxOf(main);
      expect(m.x, `[${scheme}] 見る所が操作の列の右に並んでいない`).toBeGreaterThan(r.x + r.width - 2);
      expect(Math.abs(r.y - m.y), `[${scheme}] 操作の列と見る所の top が揃っていない`).toBeLessThan(2);
      expect(m.height, `[${scheme}] 見る所が窓の高さを使っていない(${String(m.height)}px)`).toBeGreaterThan(wide.height * 0.6);
      expect(m.x + m.width, `[${scheme}] 見る所が窓の幅を使い切っていない`).toBeGreaterThan(wide.width - 40);
      // 「+」は見出しの字のすぐ隣(右端に孤立しない)
      const head = win.locator('[data-pkc-field="schedule-group-label"]').first();
      const text = await boxOf(head.locator('[data-pkc-field="schedule-group-text"]'));
      const plus = await boxOf(head.locator('[data-pkc-field="schedule-quick-here"]'));
      expect(plus.x - (text.x + text.width), `[${scheme}] 「+」が見出しから離れて孤立している`).toBeLessThan(40);
      await expectNoHorizontalScroll(win, `[${scheme}] 予定表`);
    }
    // 月: 見る所の高さいっぱいに伸びる(下に空白が残らない)
    await clickReal(win, win.locator('[data-pkc-view-pane="schedule"] [data-pkc-action="schedule-mode"][data-pkc-mode="month"]'));
    const monthBody = win.locator('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-monthview-body"]');
    await expect(monthBody, '月が出ない').toBeVisible();
    const mb = await boxOf(monthBody);
    expect(mb.y + mb.height, '月の升目が窓の高さまで伸びていない').toBeGreaterThan(wide.height - 60);
    // 🔑 伸びるのは**最後の週の段**まで(箱だけ伸びて段が元のままだと、下に地の色の帯が残る)
    const lastWeek = await boxOf(win.locator('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-monthview-week"]').last());
    expect(lastWeek.y + lastWeek.height, '月の最後の週の段が窓の高さまで伸びていない(箱だけ伸びている)').toBeGreaterThan(wide.height - 60);
    // 🔴 見る所(大きな月)の ‹ › で月が送れる ── 行き先の年月は paintMonth が面ぜんたいに焼く(箱を分けても見る所の ‹ › に届く)
    const label = win.locator('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-rail"] [data-pkc-month]').first();
    const before = await label.getAttribute('data-pkc-month');
    expect(before, '月の印が読めない').toMatch(/^\d{4}-\d{2}$/);
    const [by, bm] = before!.split('-').map(Number) as [number, number];
    const want = bm === 12 ? `${String(by + 1)}-01` : `${String(by)}-${String(bm + 1).padStart(2, '0')}`;
    await clickReal(win, win.locator('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-main"] [data-pkc-action="schedule-nav"][data-pkc-nav-step="1"]'));
    await expect(label, '見る所の › で次の月へ送れない').toHaveAttribute('data-pkc-month', want);
    // 週: 時間の目盛りが見る所に出る(横 1 列の操作に押し下げられない)
    await clickReal(win, win.locator('[data-pkc-view-pane="schedule"] [data-pkc-action="schedule-mode"][data-pkc-mode="week"]'));
    const weekTop = await boxOf(win.locator('[data-pkc-view-pane="schedule"] [data-pkc-region="schedule-weekview"]'));
    expect(weekTop.y, '週が操作の下へ押し下げられている').toBeLessThan(120);
    // 🔴 閾値(60rem)未満 = 本体の中央ペインほどの幅(900px)では横に並べない(カンバン 4 列が折れない幅を残す)
    await win.setViewportSize({ width: 900, height: 800 });
    {
      const r = await boxOf(rail);
      const m = await boxOf(main);
      expect(Math.abs(r.x - m.x), '[900px] 予定表が横に並んだ(閾値 60rem 未満は縦積みのはず)').toBeLessThan(2);
      expect(m.y, '[900px] 見る所が操作の下に来ない').toBeGreaterThan(r.y + r.height - 2);
    }
    // スマホ幅: 操作 → 見る所の縦積み(積む順は元のまま)
    await win.setViewportSize(phone);
    // 🔴 並びが落ち着くまで待って読む(連絡先と同じ理由)
    await expect
      .poll(async () => {
        const r = await boxOf(rail);
        const m = await boxOf(main);
        return Math.abs(r.x - m.x) < 2 && m.y > r.y + r.height - 2;
      }, { message: '[スマホ幅] 予定表が縦に積まれない / 見る所が操作の下に来ない', timeout: 10_000 })
      .toBe(true);
    await expectNoHorizontalScroll(win, '[スマホ幅] 予定表');
    await win.close();
  }

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **グラフ・PC・シェルの広い窓**(#1442 S3-1 の点検の結果 ── 直した 2 つと、直さなくてよかった 1 つ)。
 * - グラフ: 地図が窓の高さに収まる(幅いっぱい × 縦横比で窓より高く、下へ送らないと全体が見えなかった)
 * - PC: 「Office のファイルを開く…」が行いっぱいに伸びない(「フォルダを選ぶ…」と同じ左寄せ)
 * - シェル: 出力欄が窓の高さを使う(縦 1 列の崩れ・余白過多は無い ── 変えていない。退行防止)
 */
test('🔴 広い別ウィンドウ: グラフの地図は窓の高さに収まり、PC のボタンは伸びず、シェルは高さを使う (#1442 S3-1)', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  const wide = { width: 1100, height: 800 };
  // つながりのあるノートを 2 つ(地図は節点があるときだけ出る)
  await createEntry(page, 'text');
  await writeBody(page, '# 行き先B');
  const lidB = await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().getAttribute('data-pkc-entry');
  expect(lidB, 'B の lid が読めない').toBeTruthy();
  await createEntry(page, 'text');
  await writeBody(page, `# 起点A\n\n[行き先B](entry:${String(lidB)})`);
  const lidA = await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().getAttribute('data-pkc-entry');
  expect(lidA, 'A の lid が読めない').toBeTruthy();
  // 3 つ目(C → A)── 3 節点 + 凡例の行まで出る形で測る(2 節点だと、地図が自分で縮んで窓に収まり、この直しが効いているか分からない)
  await createEntry(page, 'text');
  await writeBody(page, `# 手前C\n\n[起点A](entry:${String(lidA)})`);
  await writesLanded(page);

  {
    const win = await openAppWindow(page, 'graph', 'graph', wide);
    const map = win.locator('[data-pkc-view-pane="graph"] [data-pkc-field="graph-map"]');
    await expect(map, 'グラフの地図が出ない').toBeVisible({ timeout: 15_000 });
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      const b = await boxOf(map);
      expect(b.y + b.height, `[${scheme}] 地図が窓の高さを越えている(下へ送らないと全体が見えない)`).toBeLessThanOrEqual(wide.height);
      // 🔑 高さは「窓の高さ − 7.5rem」(下限 20rem)で決まる ── 地図が自分で縮んで偶然収まった回(節点が少ないと縮む)と見分ける
      const want = await win.evaluate(() => {
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return Math.max(innerHeight - 7.5 * rem, 20 * rem);
      });
      expect(Math.abs(b.height - want), `[${scheme}] 地図の高さが「窓の高さ − 7.5rem」になっていない(${String(b.height)} / 期待 ${String(want)})`).toBeLessThan(1);
      expect(b.height, `[${scheme}] 地図が小さすぎる(窓の高さを使っていない)`).toBeGreaterThan(wide.height * 0.5);
      expect(b.width, `[${scheme}] 地図が窓の幅を使っていない`).toBeGreaterThan(wide.width - 120);
      await expectNoHorizontalScroll(win, `[${scheme}] グラフ`);
    }
    await win.close();
  }
  {
    const win = await openAppWindow(page, 'pc', 'pc', wide);
    const pick = await boxOf(win.locator('[data-pkc-view-pane="pc"] [data-pkc-field="pc-pick"]'));
    const office = await boxOf(win.locator('[data-pkc-view-pane="pc"] [data-pkc-field="pc-office"]'));
    expect(Math.abs(office.x - pick.x), 'PC: 2 つのボタンの左が揃っていない').toBeLessThan(2);
    expect(office.width, 'PC: 「Office のファイルを開く…」が行いっぱいに伸びている').toBeLessThan(wide.width / 3);
    await expectNoHorizontalScroll(win, 'PC');
    await win.close();
  }
  {
    const win = await openAppWindow(page, 'shell', 'shell', wide);
    const pane = await boxOf(win.locator('[data-pkc-view-pane="shell"]'));
    expect(pane.height, 'シェルが窓の高さを使っていない').toBeGreaterThan(wide.height * 0.85);
    expect(pane.width, 'シェルが窓の幅を使っていない').toBeGreaterThan(wide.width - 80);
    await expectNoHorizontalScroll(win, 'シェル');
    await win.close();
  }
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
