/**
 * smoke: つながり図に「本文の名前つき csv」が出て、線が 0 本の理由を言う
 * (#918 段⑤d-2 / 段⑤d-3)。
 *
 * ⚠ 依頼された動線を通す spec が既存に無かったので新設した(pkc3-smoker の判断)。
 *   `attach.smoke.spec.ts` の巨大な 1 test は「添付の csv/xlsx を調べる」道中に
 *   段⑤d-1(繋ぐ)までは通すが、**本文だけに書いた名前つき csv**(添付を経由しない)
 *   と、**繋ぐ前の「線 0 本」の理由文**は 1 度も通っていない。
 *
 * 動線①:「ノートを 1 枚作り、本文に名前つきの csv の囲みを書く →
 *   SQL で調べる を開く → 構造を見る を押す →
 *   『棚卸(本文の表・2 行)』の四角が出る → 名前を押すと下の欄に
 *   `select * from 棚卸` が入る → 列(品名)を押すと `select 品名 from 棚卸` になる →
 *   走らせると中身が表に出る」。
 *
 * 動線②:「線が 0 本のとき、理由(外部キーを宣言していない)と次の一手
 *   (「列をつなぐ」を押して列を 2 つ)が出る → 「列をつなぐ」を押して入にすると、理由は残ったまま
 *   次の一手の誘いだけ消える(すぐ下の案内が代わりに言うので、二重に言わない)」。
 *
 * ⚠ **新しい起動は増やさない**(#820 の規律)── ②は①が開いたままの
 *   同じ SQL の面・同じ図の道中で確かめる(`gotoApp` を 2 度呼ばない)。
 */
import { test, expect } from '@playwright/test';
import { SQL_EMBED_SAVED_TEXT } from '../../src/features/markdown/sql-embed';
import { gotoApp, clickReal, createEntry, collectPageErrors, useSplitEditor, openBrowse } from './helpers';

test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

test('🔴 本文の名前つき csv が図の四角として出て引ける。線 0 本の理由も出て、つなぐと誘いだけ消える (#918 段⑤d-2/d-3)', async ({
  page,
}) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await expect(ta).toBeVisible();
  await ta.click();
  // ⚠ 見出しの行数は「見出しを除いた行(データ行)」を数える(csv-tables.ts の
  //   `rows: grid.length - 1`)── だから「2 行」を確かめるにはデータ行を 2 つ書く。
  await page.keyboard.type('```csv name=棚卸\n品名,数\nりんご,3\nみかん,5\n```\n');
  /**
   * 🔴 **受けられない名前の囲みも 1 つ書く**(#980)。
   *
   * ⚠ 名前が受けられないと**表になりません**。そのとき user に見えるのは
   *   「表が出てこない」だけなので、#681 段③ で**理由**(`csv_tables.why`)を
   *   出せるようにしてある ── 🔴 **ところが画面に届いているかを
   *   実ブラウザで 1 度も見ていなかった**。
   * 🔑 **起動を増やさない** ── 新しい spec を足すと 1 起動 = 以後すべての回に
   *   約 1.6 秒。だから**この道中に足す**(#980 の設計)。
   * 🔴 **1 稿目の名前は空振りだった**(2026-09-16。実ブラウザで 0 行が返って分かった)。
   *   囲みの属性は `info.trim().split(/\s+/)` で割るので、
   *   `name=だめ な 名前` は **`name=だめ` としか読まれない** ──
   *   ⚠ そして `だめ` は**通ってしまう名前**である(`why` が空)。
   *   だから目録は 0 行を返し、**assert が何も守っていなかった**。
   * 🔑 だから**本当に断られる字を、実装に当てて選んだ**:
   *
   *   | 書いた名前 | 読まれる名前 | why |
   *   |---|---|---|
   *   | `name=だめ な 名前` | `だめ` | 🔴 **空(通る)** |
   *   | `name=だめ!` | `だめ!` | 🟢「名前に使えるのは文字・数字・_ だけです」 |
   *
   * ⚠ **空白を入れない** ── 入れた時点で、そこから先は名前ではなくなる。
   */
  await page.keyboard.type('```csv name=だめ!\na,b\n1,2\n```\n');
  /**
   * 🔴 **本文に SQL の答えを埋め込む**(#1223)。⚠ 新しい起動を増やさない ── この道中に足す
   * (同じノート・同じ csv の表を引く)。`sql embed` は答えの表が出て、素の `sql` は色づけだけ。
   */
  await page.keyboard.type('```sql embed\nSELECT 品名, 数 FROM 棚卸 ORDER BY 品名\n```\n');
  await page.keyboard.type('```sql\nSELECT 1\n```\n');
  // 🔴 名前を付けない囲みも書く(#681 の残り ── 既定の表名 `csv` で引ける)。⚠ 新しい起動を増やさない(この道中に足す)。
  //   ⚠ 答えの器より**後ろ**に置く ── 前に置くと 2 列の下見で答えの器が画面の外へ出て、見えるまで引かない(仕様)ので表が出ない
  await page.keyboard.type('```csv\n品名,数\nぶどう,9\n```\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  /**
   * ⚠ 空振り防止 ── 本文の囲みが、そもそも表として読めていること
   *   (読めていなければ、以降の「図に四角が出ない」が別の理由で起きてしまう)。
   *
   * 🔴 **囲みは 2 つとも表になる**(2026-09-16 に実ブラウザで測って分かった)。
   * ⚠ 直す前のこの行は `toBeVisible()` で、囲みを 1 つ足したら
   *   **strict mode 違反**(2 要素に解決)で落ちた。
   * 🔑 そして**それが教えてくれたことのほうが大きい** ── 本文を描く側
   *   (`features/markdown/csv-table.ts`)は **`name=` を 1 度も検めていない**
   *   (`csvTableNameWhy` / `validCsvTableName` の呼び口が 0 件)。
   *   つまり「名前が受けられない」で失うのは**本文の見た目ではなく、
   *   SQL から名前で引けること**である ── だから理由は
   *   `csv_tables.why`(= SQL の目録)に出る。
   */
  // ⚠ csv の囲みだけを数える(下の埋め込みの答えも `<table>` で、描くのは見えたあと ──
  //   「本文の table」全部を数えると、答えが出たかどうかで数が変わる)
  const bodyTable = page.locator('[data-pkc-field="detail-body"] [data-pkc-render-lang="csv"] table');
  // ⚠ 3 つ = 名前つき(棚卸)+ 受けられない名前(だめ!)+ 名前なし(既定の表 csv で引ける。#681 の残り)
  await expect(bodyTable, '本文の csv が 3 つとも表になっていない(前提が崩れている)').toHaveCount(
    3,
    { timeout: 10_000 },
  );
  await expect(bodyTable.first()).toContainText('りんご');
  // 🔴 受けられない名前の囲みも、**本文には出る**(上の docstring)
  /**
   * 🔴 見出しのセルは**1 つずつ**読む。並べ替えの印(`.pkc-table-sort-icon`。#1151)は
   *   CSS の `::after` が出すので `textContent` には混ざらない ── 混ざったら落ちる。
   */
  const badNameTable = bodyTable.nth(1);
  await expect(badNameTable.locator('th'), '受けられない名前の囲みが本文に出ていない').toHaveCount(2);
  const headerTexts = await badNameTable.locator('th').evaluateAll((ths) =>
    ths.map((th) => (th.textContent ?? '').trim()),
  );
  expect(headerTexts, '見出しが a / b になっていない').toEqual(['a', 'b']);
  await expect(badNameTable.locator('tbody td')).toHaveText(['1', '2']);

  /**
   * 🔴 **` ```sql embed ` の答えが、コード枠の下に表で出る**(#1223)。
   * ⚠ 引くのは**見えたとき**・保存と同じ worker なので、出るまで待つ(15 秒)。
   * 🔑 見るのは**画面の値**(`tbody td` の字)── 「器が在る」ではなく「答えが出ている」。
   */
  const embedHost = page.locator('[data-pkc-field="detail-body"] [data-pkc-sql-embed]');
  await expect(embedHost, '` ```sql embed ` の器が 1 つだけ在る').toHaveCount(1);
  await expect(embedHost.locator('tbody tr'), '答えの表が出ない').toHaveCount(2, { timeout: 15_000 });
  await expect(embedHost.locator('tbody td')).toHaveText(['みかん', '5', 'りんご', '3']);
  await expect(embedHost.locator('thead th')).toHaveText(['品名', '数']);
  /**
   * 🔴 **答えの表にも ⧉(コピー)が付く。並べ替えは付かない**(#1254 §3 改善 E)。
   * ⚠ 新しい起動は足さない ── この道中で見る。実ブラウザで見るのは unit が持てない 3 つ:
   * ① 触れたときに ⧉ が**見えて**、表の右上に在る(隠れたまま・離れた所に浮かない)
   * ② **本物の clipboard** に、いま画面に出ている行が表計算に貼れる形(TSV)で入る
   *    (⧉ の字・「引いています」・並べ替えの印は混ざらない)
   * ③ 対照群: 本文の csv の表には並べ替えの押し所が在り、答えの表には無い
   */
  const answerTable = embedHost.locator('table');
  const answerCopy = embedHost.locator('[data-pkc-action="copy-md-block"][data-pkc-copy-kind="table"]');
  await expect(answerCopy, '答えの表に ⧉ が無い').toHaveCount(1);
  await expect(embedHost.locator('th[role="button"]'), '答えの表に並べ替えの押し所が付いた').toHaveCount(0);
  await expect(embedHost.locator('[data-pkc-copy-menu]'), '答えの表に ▾ が付いた').toHaveCount(0);
  expect(
    await bodyTable.first().locator('th[role="button"]').count(),
    '対照群:本文の csv の表に並べ替えの押し所が無い(前提が崩れている)',
  ).toBeGreaterThan(0);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await answerTable.hover();
  await expect(answerCopy, '触れても ⧉ が見えない').toHaveCSS('opacity', '1');
  /**
   * ⧉ の位置は**本文の表(csv の表)の ⧉ と同じ作法**(表の右上の隅に重なる)。⚠ 絶対値でなく
   * **表の右上の隅からの差**を、本文の表と比べる(表の余白は面で違うが、器の規則は同じ 1 組)。
   */
  const copyPos = await page.evaluate(() => {
    const off = (table: Element | null, btn: Element | null) => {
      const t = table!.getBoundingClientRect();
      const b = btn!.getBoundingClientRect();
      return { dx: Math.round(t.right - b.right), dy: Math.round(b.top - t.top) };
    };
    return {
      answer: off(
        document.querySelector('[data-pkc-sql-embed] table'),
        document.querySelector('[data-pkc-sql-embed] [data-pkc-action="copy-md-block"]'),
      ),
      body: off(
        document.querySelector('[data-pkc-render-lang="csv"] table'),
        document.querySelector('[data-pkc-render-lang="csv"] [data-pkc-action="copy-md-block"]'),
      ),
    };
  });
  expect(
    Math.abs(copyPos.answer.dx - copyPos.body.dx) <= 3 && Math.abs(copyPos.answer.dy - copyPos.body.dy) <= 6,
    `⧉ が答えの表の隅に無い(本文の表と違う: ${JSON.stringify(copyPos)})`,
  ).toBe(true);
  await answerCopy.click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()), { message: '答えの表が clipboard に入らない' })
    .toBe('品名\t数\nみかん\t5\nりんご\t3');
  // 🔴 コード枠の**下**にあり、見えている(0px の箱は「出ている」と言えない)
  const frame = embedHost.locator('xpath=..');
  const codeBox = (await frame.locator('pre').boundingBox())!;
  const tableBox = (await embedHost.locator('table').boundingBox())!;
  expect(tableBox.width, '答えの表に幅が無い').toBeGreaterThan(40);
  expect(tableBox.y, '答えの表がコード枠の下に出ていない').toBeGreaterThanOrEqual(
    codeBox.y + codeBox.height - 1,
  );
  // 原文の SQL もコード枠として残る
  await expect(frame.locator('pre code.language-sql')).toContainText('SELECT 品名, 数 FROM 棚卸');
  // 🔴 対照群: 素の ` ```sql ` は器が無く、色づけだけ
  const plainSql = page
    .locator('[data-pkc-field="detail-body"] pre code.language-sql')
    .filter({ hasText: 'SELECT 1' });
  await expect(plainSql, '素の sql の枠が無い').toHaveCount(1);
  await expect(plainSql.locator('.pkc-tok-keyword').first()).toBeVisible();
  await expect(
    page.locator('[data-pkc-field="detail-body"] pre:has(code.language-sql)').filter({ hasText: 'SELECT 1' }).locator('xpath=..').locator('[data-pkc-sql-embed]'),
    '素の sql にまで答えの器が付いた',
  ).toHaveCount(0);

  /**
   * 🔴 **答えを引き終えた後は「引いています」が残らず、読む面に「保存したときの結果」は出ない**
   * (#1254 §1)。⚠ 引いている最中の 1 行は一瞬で消えるので実ブラウザでは**消えたこと**を見る
   * (在るときの検査は unit の `sql-embed-hydrate.test.ts`)。
   * 🔴 そして**編集に入り直すと、2 列の下見の答えの下にだけ「保存したときの結果」が出る**
   * (小さく・薄い字で、表の下)。⚠ 新しい起動は足さない ── この道中で編集に入り直す。
   */
  await expect(embedHost.locator('[data-pkc-field="sql-embed-saved"]'), '読む面に添え書きが出た').toHaveCount(0);
  await expect(embedHost, '引き終えたのに「引いています」が残っている').not.toContainText('実行しています');
  await clickReal(page, '[data-pkc-action="start-edit"]');
  const previewHost = page.locator('[data-pkc-region="editor-preview"] [data-pkc-sql-embed]');
  await expect(previewHost.locator('tbody tr'), '下見に答えの表が出ない').toHaveCount(2, { timeout: 15_000 });
  const savedNote = previewHost.locator('[data-pkc-field="sql-embed-saved"]');
  await expect(savedNote, '下見の答えに「保存したときの結果」が無い').toHaveText(SQL_EMBED_SAVED_TEXT);
  const savedLook = await savedNote.evaluate((el) => {
    const probe = document.createElement('div');
    probe.style.color = 'var(--muted)';
    document.body.append(probe);
    const muted = getComputedStyle(probe).color;
    probe.remove();
    const tableBottom = el.parentElement!.querySelector('table')!.getBoundingClientRect().bottom;
    return {
      color: getComputedStyle(el).color,
      muted,
      fontSize: parseFloat(getComputedStyle(el).fontSize),
      bodySize: parseFloat(getComputedStyle(document.body).fontSize),
      top: el.getBoundingClientRect().top,
      tableBottom,
    };
  });
  expect(savedLook.top, '添え書きが答えの表の下に出ていない').toBeGreaterThanOrEqual(savedLook.tableBottom - 1);
  expect(savedLook.color, '添え書きが薄い字(--muted)でない').toBe(savedLook.muted);
  expect(savedLook.fontSize, '添え書きが本文より小さくない').toBeLessThan(savedLook.bodySize);
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  await expect(page.locator('[data-pkc-region="editor-preview"]'), '編集を抜けられていない').toHaveCount(0);

  /**
   * ── ① SQL で調べる を開く(この PKC のノートが既定 ── 何も選ばない)。
   * ⚠ この面は押しボタンを持たない(binder.ts「SQL の面も押しボタンを持たない」)
   *   ので、`attach.smoke.spec.ts` と同じくアドレスで開く。
   */
  await page.evaluate(() => {
    location.hash = '#pkc?view=sql';
  });
  const sqlPane = page.locator('[data-pkc-view-pane="sql"]');
  await expect(sqlPane, 'SQL の面が開かない').toBeVisible({ timeout: 15_000 });

  // ── 構造を見る
  await clickReal(page, '[data-pkc-action="sql-er-toggle"]');
  const erBox = page.locator('[data-pkc-field="sql-er-box"]');
  const csvBox = erBox.filter({ hasText: '棚卸' });
  await expect(csvBox, '本文の表の四角が出ない').toHaveCount(1, { timeout: 15_000 });

  // 🔴 見出しの字がちょうど「棚卸(本文の表・2 行)」であること(種類と行数)
  const head = csvBox.locator('[data-pkc-field="sql-er-table"]');
  await expect(head, '見出しの字が違う').toHaveText('棚卸(本文の表・2 行)');

  // ⚠ 大きさを持っている(0px の箱は「出ている」と言えない)
  const rect = (await csvBox.first().boundingBox())!;
  expect(rect.width, '四角に幅が無い').toBeGreaterThan(80);
  expect(rect.height, '四角に高さが無い').toBeGreaterThan(30);

  // ── 名前を押す → `select * from 棚卸`
  const sqlInput = page.locator('[data-pkc-field="sql-input"]');
  // 🔑 #1442 段②: 欄は「クエリ」のタブ、図は「ER 図」のタブ ── 欄を空にしてから図へ戻る
  const queryTab = page.locator('[data-pkc-field="sql-query-tab"]');
  const erTab = page.locator('[data-pkc-field="sql-er-toggle"]');
  await clickReal(page, queryTab);
  await page.fill('[data-pkc-field="sql-input"]', '');
  await clickReal(page, erTab);
  await clickReal(page, head);
  // 図を見ている間も、書かれた SQL が読める(押した結果が隠れない)
  await expect(page.locator('[data-pkc-field="sql-er-sql"]'), '図の下に書かれた SQL が出ない').toHaveText('select * from 棚卸');
  await expect(sqlInput, '名前を押しても select * from 棚卸 にならない').toHaveValue(
    'select * from 棚卸',
  );

  // ── 列(品名)を押す → `select 品名 from 棚卸`
  const colOf = (name: string) =>
    csvBox.locator('[data-pkc-field="sql-er-column"]').filter({ hasText: name }).first();
  await clickReal(page, colOf('品名'));
  await expect(sqlInput, '列を押しても select 品名 from 棚卸 にならない').toHaveValue(
    'select 品名 from 棚卸',
  );

  // ── 走らせる → 中身が表に出る(クエリのタブへ戻って)
  await clickReal(page, queryTab);
  await clickReal(page, '[data-pkc-action="run-sql"]');
  const sqlTable = page.locator('[data-pkc-field="sql-table"]');
  await expect(sqlTable, '本文の表から行が返らない').toBeVisible({ timeout: 10_000 });
  await expect(sqlTable).toContainText('りんご');

  // 🔴 名前を付けない囲みは、既定の表 csv で引ける(#681 の残り)。⚠ 名前つき(棚卸)の行は混ざらない
  await sqlInput.fill('select 品名, 数 from csv');
  await clickReal(page, '[data-pkc-action="run-sql"]');
  await expect(sqlTable, '名前の無い csv が既定の表 csv で引けない').toContainText('ぶどう', { timeout: 10_000 });
  await expect(sqlTable, '名前つきの表の行が csv に混ざった').not.toContainText('りんご');
  // ER 図のタブへ戻る(以降は図の中の確認)
  await clickReal(page, erTab);

  /**
   * ── ② 線が 0 本のとき、理由が出る(#918 段⑤d-3)。
   *
   * ⚠ 前提として測る:この PKC 自身の表(entries / relations 等)は外部キーを
   *   1 本も宣言していない(`src` を全数 grep して 0 件)ので、
   *   `declared === 0 && mine === 0` の場合分けに落ちるはず。
   * ⚠ 対照群として「箱は 2 つ以上ある」ことを先に見る ── 1 つしか無い回は
   *   別の文言(「ほかの表が無いのでつなげません」)になるので、ここで前提を検算する。
   */
  await expect
    .poll(async () => erBox.count(), {
      message: '箱が 2 つ以上ない(前提が崩れている ── 別の文言になるはず)',
      timeout: 5_000,
    })
    .toBeGreaterThanOrEqual(2);
  const zero = page.locator('[data-pkc-field="sql-er-zero"]');
  await expect(zero, '線 0 本の理由が出ない').toContainText(
    'この DB は、表どうしのつながり(外部キー)を 1 つも宣言していません。',
  );
  await expect(zero, '次の一手(「つなぐ」への誘い)が出ていない').toContainText(
    '上の「列をつなぐ」を押して列を 2 つ押すと、自分でつなげます。',
  );

  // ── 「繋ぐ」を入にする → 理由は残ったまま、誘いだけ消える(二重に言わない)
  await clickReal(page, '[data-pkc-action="sql-er-connect-toggle"]');
  const connectBtn = page.locator('[data-pkc-field="sql-er-connect"]');
  await expect(connectBtn, '「つなぐ」が入にならない').toHaveAttribute('aria-pressed', 'true');

  await expect(zero, 'つなぐを入にしたら、理由まで消えた').toContainText(
    'この DB は、表どうしのつながり(外部キー)を 1 つも宣言していません。',
  );
  await expect(zero, 'つなぐを入にしたのに、次の一手の誘いが残っている(二重に言っている)').not.toContainText(
    '上の「列をつなぐ」を押して列を 2 つ押すと',
  );
  // 🔑 代わりに、すぐ下の案内がその役目を引き継ぐ
  const hint = page.locator('[data-pkc-field="sql-er-connect-hint"]');
  await expect(hint, 'すぐ下の案内が代わりに言っていない').toContainText(
    'つなぎたい列を 2 つ押してください',
  );

  // ⚠ 対照群 ── 「繋ぐ」を切に戻すと、誘いが元へ戻る(退行が無いこと)
  await clickReal(page, '[data-pkc-action="sql-er-connect-toggle"]');
  await expect(connectBtn, '「つなぐ」が切にならない').toHaveAttribute('aria-pressed', 'false');
  await expect(zero, '切に戻したのに誘いが戻らない').toContainText(
    '上の「列をつなぐ」を押して列を 2 つ押すと、自分でつなげます。',
  );

  /**
   * ── ②b 🔴 **鍵盤で辿れて、描き直されても位置が残る**(#918 段⑤d)。
   *
   * ⚠ 新しい起動は増やさない ── ②の続き(図が開いたまま・繋ぐは切)で見る。
   * 🔑 見るのは 4 つ:① 矢印キーで四角の中を辿れる(Tab だけだと奥の表に着かない)
   * ② 押して図が**実際に描き直された**後も焦点が残る(以前は `BODY` へ落ちた)
   * ③ 掴んで変えた高さ・転がした位置が描き直しで戻らない ④ 焦点の輪が四角に切られない
   * ⚠ ②③は描き直しが**起きる**押し所(「列をつなぐ」)で見る ── 起きない押し所では持ち越していなくても緑になる。
   */
  const focusedInfo = (): Promise<string> =>
    page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      return e === null
        ? 'null'
        : `${e.tagName}|${e.getAttribute('data-pkc-field') ?? ''}|${e.getAttribute('data-pkc-name') ?? ''}|${e.getAttribute('data-pkc-col') ?? ''}`;
    });
  await csvBox.locator('[data-pkc-field="sql-er-table"]').focus();
  await page.keyboard.press('ArrowDown');
  expect(await focusedInfo(), '矢印の下で、四角の最初の列へ行かない').toMatch(
    /^BUTTON\|sql-er-column\|棚卸\|/,
  );
  await page.keyboard.press('ArrowUp');
  expect(await focusedInfo(), '矢印の上で、表の名前へ戻らない').toBe('BUTTON|sql-er-table|棚卸|');
  await page.keyboard.press('ArrowLeft');
  expect(await focusedInfo(), '矢印の左で、隣の四角(本文の表は最後の四角)の表の名前へ行かない').toMatch(
    /^BUTTON\|sql-er-table\|(?!棚卸)/,
  );
  // ④ 輪:内側に引いている(四角は overflow:hidden なので、外側だと切れる)
  const ring = await page.evaluate(() => {
    const cs = getComputedStyle(document.activeElement as HTMLElement);
    return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), offset: parseFloat(cs.outlineOffset) };
  });
  expect(ring.style, '焦点の輪が出ていない').not.toBe('none');
  expect(ring.width, '焦点の輪に太さが無い').toBeGreaterThan(0);
  expect(ring.offset, '焦点の輪が四角の外側にあり、切られる').toBeLessThan(0);

  // ③ 掴んで高さを変える(実際に引く)+ 転がす
  const erScroll = page.locator('[data-pkc-field="sql-er-scroll"]');
  const sizeBefore = (await erScroll.boundingBox())!;
  await page.mouse.move(sizeBefore.x + sizeBefore.width - 4, sizeBefore.y + sizeBefore.height - 4);
  await page.mouse.down();
  await page.mouse.move(sizeBefore.x + sizeBefore.width - 4, sizeBefore.y + sizeBefore.height + 60, { steps: 5 });
  await page.mouse.up();
  const grownH = (await erScroll.boundingBox())!.height;
  expect(grownH, '前提:掴んで高さが変わっていない').toBeGreaterThan(sizeBefore.height + 20);
  // ⚠ 横にも転がせる幅にする(窓を狭める。引いた後 ── 角の掴み所は広い窓で測る)。転がせない図では位置の持ち越しを見られない
  const viewportBefore = page.viewportSize()!;
  await page.setViewportSize({ width: 520, height: viewportBefore.height });
  /**
   * 🔑 転がす位置は「転がせる量の半分」にする(固定値だと、量が足りない図で 0 に丸められる)。
   * ⚠ 前提として両方向とも転がせることを assert する ── 転がせない図では、
   *   持ち越しを外しても緑になる(0 のまま 0)。
   */
  const rolled = () => erScroll.evaluate((e) => ({ top: e.scrollTop, left: e.scrollLeft }));
  const room = await erScroll.evaluate((e) => ({
    v: e.scrollHeight - e.clientHeight,
    h: e.scrollWidth - e.clientWidth,
  }));
  expect(room.v, '前提:図が縦に転がせない').toBeGreaterThan(8);
  expect(room.h, '前提:図が横に転がせない').toBeGreaterThan(8);
  await erScroll.evaluate((e, r) => {
    e.scrollTop = Math.floor(r.v / 2);
    e.scrollLeft = Math.floor(r.h / 2);
  }, room);
  const rolled0 = await rolled();
  expect(rolled0.top, '前提:縦に転がっていない').toBeGreaterThan(2);
  expect(rolled0.left, '前提:横に転がっていない').toBeGreaterThan(2);

  // ② 描き直しが起きる押し(「列をつなぐ」)を鍵盤で → 焦点が残る
  await page.evaluate(() => {
    (window as unknown as { __erMarker?: Element }).__erMarker = document.querySelector('[data-pkc-field="sql-er-box"]')!;
  });
  await page.locator('[data-pkc-field="sql-er-connect"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-field="sql-er-connect"]'), '繋ぐが入にならない').toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(
    await page.evaluate(
      () => document.querySelector('[data-pkc-field="sql-er-box"]') !== (window as unknown as { __erMarker?: Element }).__erMarker,
    ),
    '前提:図が描き直されていない(持ち越しを見られない)',
  ).toBe(true);
  expect(await focusedInfo(), '描き直しで焦点が落ちた').toMatch(/^BUTTON\|sql-er-connect\|/);
  expect(await rolled(), '図の描き直しで転がした位置が戻った').toEqual(rolled0);
  // 列を鍵盤で押す(繋ぐ入 → 起点が選ばれて描き直される)→ その列に焦点が残る
  const firstCol = csvBox.locator('[data-pkc-field="sql-er-column"]').first();
  const firstColName = await firstCol.getAttribute('data-pkc-col');
  await firstCol.focus();
  const rolled1 = await rolled(); // 焦点が列に移って動いた分を含めた、押す直前の位置
  await page.keyboard.press('Enter');
  expect(await focusedInfo(), '列を押して描き直されたら焦点が落ちた').toBe(
    `BUTTON|sql-er-column|棚卸|${firstColName}`,
  );
  expect((await erScroll.boundingBox())!.height, '描き直しで掴んだ高さが戻った').toBeCloseTo(grownH, 0);
  expect(await rolled(), '描き直しで転がした位置が戻った(縦横とも同じ値のまま)').toEqual(rolled1);
  await page.setViewportSize(viewportBefore);
  // 後始末:繋ぐを切に戻す(次の ③ は「繋ぐ」に関わらない)
  await clickReal(page, '[data-pkc-action="sql-er-connect-toggle"]');
  await expect(connectBtn).toHaveAttribute('aria-pressed', 'false');

  /**
   * ── ③ 🔴 **受けられなかった理由が、画面に届いている**(#980)。
   *
   * ⚠ 単体(`storage-worker.test.ts`)は `why` に理由が入ることを見ているが、
   *   **画面まで来ているか**は実ブラウザで 1 度も見ていなかった。
   * 🔑 **同じ道中で見る**(`gotoApp` を増やさない)。
   */
  await clickReal(page, queryTab);
  await page.fill('[data-pkc-field="sql-input"]', '');
  await page.fill(
    '[data-pkc-field="sql-input"]',
    "SELECT name, why FROM csv_tables WHERE why <> ''",
  );
  await clickReal(page, '[data-pkc-action="run-sql"]');

  /**
   * ⚠ **空振り防止** ── 受けられない囲みは**この spec の中で作っている**
   *   (上の本文)。別の spec に頼ると、走る順で対照群が空になり、
   *   **空の集合は何を assert しても通る**。
   * 🔑 だから「行が在ること」と「字が合っていること」を**両方**見る。
   */
  await expect(sqlTable, '目録が引けない').toBeVisible({ timeout: 10_000 });
  /**
   * ⚠ **0 行で通らないようにする** ── 直す前の稿は目録が **0 行**を返し、
   *   見出し(`name` / `why`)しか無いのに `toContainText` が
   *   「まだ来ていないだけ」と 5 秒待って落ちた。
   * 🔑 **まず行が在ることを見る**(`sql-row` を数える)── 0 行なら
   *   「理由が出ていない」ではなく「**そもそも 1 件も載っていない**」と読める。
   */
  const whyRows = page.locator('[data-pkc-field="sql-table"] tbody tr');
  await expect(whyRows, '目録に 1 行も載っていない(囲みが断られていない = 空振り)').toHaveCount(
    1,
    { timeout: 10_000 },
  );
  await expect(sqlTable, '受けられなかった名前が目録に出ていない').toContainText('だめ!');
  await expect(sqlTable, '🔴 なぜ受けられなかったのかが画面に出ていない').toContainText(
    '名前に使えるのは文字・数字・_ だけです',
  );

  /**
   * ⚠ **対照群** ── 受けられた名前(`棚卸`)は、この目録に**出ない**
   *   (`WHERE why <> ''` なので)。🔑 これが無いと
   *   「全部の行を出しているだけ」でも通ってしまう。
   */
  await expect(sqlTable, '受けられた名前まで「理由あり」に混ざっている').not.toContainText('棚卸');

  /**
   * 🔴 **本文に既製の表を置く ── ` ```embed `**(#1966 4-2)。⚠ 新しい起動を増やさない ── `sql embed` と同じ器なので、
   *   この道中の続きで見る。実ブラウザで見るのは unit が持てない 4 つ:
   * ① 見えたときに本物の走査(予定表と同じ worker の `taskScan`・ノートの一覧)で表が出る(コード枠は出ない)
   * ② 打ち間違いは表の言葉で断り、名前の行と「更新」が出る / 「更新」を押しても表は消えない
   * ③ 項目を押すとそのノートが開き、項目の字が塗られて「1/1 件」の帯が出る
   * ④ ホームを開いたまま別のノートの項目にチェックを付けると、表が自動で作り直されて消える(書き終わりの合図)
   */
  await page.evaluate(() => {
    location.hash = '';
  });
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('仕事');
  await page.locator('[data-pkc-field="editor-body"]').fill(`- [ ] 見積を送る @${today}\n- [x] 済んだこと @${today}\n`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('ホーム');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill('```embed open-tasks range=today\n```\n\n```embed recent days=1\n```\n\n```embed todo\n```\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const views = page.locator('[data-pkc-field="detail-body"] .pkc-embed-view [data-pkc-sql-embed]');
  await expect(views, '既製の表の器が 3 つ無い').toHaveCount(3);
  await expect(page.locator('[data-pkc-field="detail-body"] .pkc-embed-view pre'), '既製の表にコード枠が出た').toHaveCount(0);
  const tasks = views.nth(0);
  await expect(tasks.locator('tbody tr'), '未完了の表が出ない(済んだ項目まで出た / 出ない)').toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(tasks.locator('tbody td').nth(1)).toHaveText('見積を送る');
  await expect(tasks.locator('tbody td').nth(2)).toHaveText('仕事');
  await expect(tasks.locator('[data-pkc-field="embed-view-head"]')).toContainText('今日までの未完了');
  // 最近の更新 = この道中で作った 3 冊(棚卸の csv のノート・仕事・ホーム)
  await expect(views.nth(1).locator('tbody tr'), '最近の更新の表が出ない').toHaveCount(3, { timeout: 15_000 });
  await expect(views.nth(2), '打ち間違いを表の言葉で断っていない').toContainText('「todo」という表はありません', {
    timeout: 15_000,
  });
  await expect(views.nth(2)).not.toContainText('SQL');
  await expect(views.nth(2).locator('[data-pkc-field="embed-view-refresh"]'), '断りの上に「更新」が無い').toBeVisible();
  await clickReal(page, tasks.locator('[data-pkc-field="embed-view-refresh"]'));
  await expect(tasks.locator('tbody td').nth(1), '「更新」で表が消えた').toHaveText('見積を送る', { timeout: 15_000 });

  // ③ 項目を押す → 仕事が開き、その字が塗られる
  await clickReal(page, tasks.locator('tbody td').nth(1).locator('a'));
  await expect(page.locator('[data-pkc-field="detail-title"]'), '項目を押してもノートが開かない').toHaveText('仕事');
  await expect(page.locator('[data-pkc-field="search-jump-count"]'), '項目の字が塗られていない').toHaveText('1/1 件', {
    timeout: 10_000,
  });

  // ④ ホームを開いたまま、左の「予定」タブから別のノート(仕事)の項目にチェックを付ける →
  //    ほかのノートの保存なので、ホームの表が少し待ってから作り直されて消える(`main.ts` の書き終わりの合図)
  // ⚠ 2026-11-22(A1): ブラウザのタブでは左上の ‹ › を出さない ── 同じ口のキー(Alt + ←)で戻る
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('[data-pkc-field="detail-title"]')).toHaveText('ホーム');
  await expect(tasks.locator('tbody td').nth(1)).toHaveText('見積を送る', { timeout: 15_000 });
  await openBrowse(page, 'schedule');
  const card = page
    .locator('[data-pkc-browse-pane="schedule"] [data-pkc-entry]')
    .filter({ hasText: '見積を送る' })
    .first();
  await clickReal(page, card.locator('input.pkc-task-checkbox'));
  await expect(page.locator('[data-pkc-field="detail-title"]'), 'ホームから離れた(この検査の前提が崩れた)').toHaveText('ホーム');
  await expect(views.nth(0), 'ほかのノートを保存しても表が作り直されない').toContainText('該当する行はありません', {
    timeout: 15_000,
  });

  /**
   * 🔴 **ノート内の SQL の仮想ビュー ── ` ```sql view= `**(#2115 PR-3)。⚠ 新しい起動を増やさない ── この道中の続きで見る。
   *   実ブラウザで見るのは unit が持てない 3 つ:
   * ① 本物の worker の使い捨て `:memory:` で、csv と名前つきの Markdown の表の JOIN が表になる(`embed` で最初から開く)
   * ② 畳んだビューは件数だけ出て、「結果表を見る」で開く
   * ③ 不正な参照は空白にせず理由が出る / 名前のコメント(`<!-- -->` と `%% %%`)は本文に出ない
   */
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('データフロー');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill(
      [
        '```csv name=売上',
        '地域,金額',
        '東,100',
        '西,250',
        '東,50',
        '```',
        '',
        '%% dataset: 目標 %%',
        '| 地域 | 目標 |',
        '|---|---|',
        '| 東 | 120 |',
        '| 西 | 300 |',
        '',
        '<!-- dataset: 予算 -->',
        '| 地域 | 予算 |',
        '|---|---|',
        '| 東 | 1 |',
        '',
        '```sql view=比較 embed',
        'SELECT s.地域, sum(s.金額) AS 実績, t.目標 FROM 売上 s JOIN 目標 t ON s.地域 = t.地域 GROUP BY s.地域 ORDER BY s.地域',
        '```',
        '',
        '```sql view=件数',
        'SELECT count(*) AS n FROM 比較',
        '```',
        '',
        '```sql embed view=壊れ',
        'SELECT * FROM 売り上げ',
        '```',
        '',
        // 🔴 v4.2 PR-4: グラフがビューを直に描く(type を省いた最小指定)/ 無い名前は理由と候補
        '```chart',
        '{ "source": "view:比較" }',
        '```',
        '',
        '```chart',
        '{ "source": "view:無い" }',
        '```',
        '',
      ].join('\n'),
    );
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const viewHosts = page.locator('[data-pkc-field="detail-body"] [data-pkc-sql-view]');
  await expect(viewHosts, 'ビューの枠が 3 つ無い').toHaveCount(3);
  // ⚠ ビューは主 DB の埋め込みの器にしない(`sql embed view=` の語順でも)
  await expect(page.locator('[data-pkc-field="detail-body"] [data-pkc-sql-embed]')).toHaveCount(0);
  const compare = viewHosts.nth(0);
  // ⚠ 評価は「見えたとき」(仕様)── 本文が長いので、枠を画面へ送ってから待つ
  await compare.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(compare.locator('tbody tr'), 'JOIN の結果の表が出ない').toHaveCount(2, { timeout: 15_000 });
  await expect(compare.locator('thead th')).toHaveText(['地域', '実績', '目標']);
  await expect(compare.locator('tbody td')).toHaveText(['東', '150', '120', '西', '250', '300']);
  await expect(compare.locator('[data-pkc-field="sql-view-status"]')).toContainText('2 行 × 3 列');
  const count = viewHosts.nth(1);
  await count.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(count.locator('[data-pkc-field="sql-view-status"]'), '畳んだビューの件数が出ない').toContainText('1 行 × 1 列', {
    timeout: 15_000,
  });
  await expect(count.locator('table'), '畳んだビューが最初から開いている').toHaveCount(0);
  await clickReal(page, count.locator('[data-pkc-field="sql-view-toggle"]'));
  await expect(count.locator('tbody td'), '「結果表を見る」で表が開かない').toHaveText(['2']);
  const broken = viewHosts.nth(2);
  await broken.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(broken.locator('[data-pkc-field="sql-view-error"]'), '不正な参照の理由が出ない').toContainText('売り上げ', {
    timeout: 15_000,
  });
  await expect(broken.locator('[data-pkc-field="sql-view-error"]')).toBeVisible();
  // 名前のコメントは本文に出ない(表は出る)
  const detailBody = page.locator('[data-pkc-field="detail-body"]');
  await expect(detailBody).not.toContainText('dataset:');
  await expect(detailBody).toContainText('予算');

  /**
   * 🔴 **グラフの `"source": "view:…"`**(v4.2 PR-4、#2115 提案 3・4)。⚠ 新しい起動を増やさない ── 同じノートの続きで見る。
   *   ① `type` を省いた最小指定が GPU の器になり、本物の worker の評価から自動表示のグラフが描ける(注記つき)
   *   ② 無い名前は空白にせず、理由と「このノートで使える名前」を出す
   */
  const charts = page.locator('[data-pkc-field="detail-body"] [data-pkc-gpu-chart-src]');
  await expect(charts, 'type を省いた view: のグラフが GPU の器にならない').toHaveCount(2);
  const auto = charts.nth(0);
  await auto.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(auto).toHaveAttribute('data-pkc-gpu-chart-state', 'ready', { timeout: 15_000 });
  await expect(auto.locator('[data-pkc-gpu-chart]')).toHaveAttribute('data-pkc-gpu-chart-backend', /^(webgpu|webgl2|2d)$/, {
    timeout: 30_000,
  });
  await expect(auto.locator('[data-pkc-gpu-chart-note]'), '自動表示の注記が出ない').toContainText(
    '自動表示(棒グラフ: 横軸=地域, 縦軸=実績・目標)',
  );
  await expect(auto.locator('[data-pkc-gpu-chart-info="points"]')).toContainText('4 点');
  const missing = charts.nth(1);
  await missing.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect(missing).toHaveAttribute('data-pkc-gpu-chart-state', 'failed', { timeout: 15_000 });
  const why = (await missing.getAttribute('data-pkc-gpu-chart-error')) ?? '';
  expect(why, '無い名前の理由が出ない').toContain('「無い」が見つかりません');
  expect(why, '使える名前の候補が出ない').toContain('比較');
  // 原文は残る(黙って空の枠にしない)
  await expect(missing).toContainText('view:無い');

  expect(errors, `想定外の console/pageerror が出た: ${JSON.stringify(errors)}`).toEqual([]);
});
