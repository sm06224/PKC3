import { test, expect } from '@playwright/test';
import { gotoApp, clickReal, createEntry, collectPageErrors, useSplitEditor, clickBarMoreItem, pressCreateTool } from './helpers';
import { CHART_DIAGRAM_CHOICE } from '../../src/features/dataflow/table-to-chart';
import { DIAGRAM_CHOICES } from '../../src/features/markdown/text-ops';

// 2026-08-14(#104 第 2 弾): 既定は live ── この file は全文 textarea
// (editor-body)を入力の道具に使うので、設定で split を明示する。
// 既定(live)の顔は live-editor.smoke.spec.ts が守る。
test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

/**
 * P8 段⑥: **書式パネル**と**追記**を実機で。
 *
 * > user 指摘 2026-08-03「**書式設定系のパネルも必要 / 何もかも足りない /
 * > ログの追記機構とテキストエントリの追記機構も無い**」
 *
 * 🔴 unit(`tests/adapter/format-append.test.ts`)は繋がりを見ている。
 * **ここが見るのは「実際に押せるか」と「並びが揃っているか」** ──
 * user 指摘の中身は寸法の話でもある(「ボタンサイズ揃えはしてください」)。
 * happy-dom には CSS が無いので、揃っているかは実機でしか分からない。
 */
test('🔴 書式パネルが押せて、寸法が揃っていて、プレビューに効く', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');

  const ta = page.locator('[data-pkc-field="editor-body"]');
  const preview = page.locator('[data-pkc-region="editor-preview"]');
  const bar = page.locator('[data-pkc-region="format-bar"]');
  await expect(bar).toBeVisible();

  // ① 🔴 **高さが 1 種類**(user 指示「ボタンサイズ揃えはしてください」)。
  // ⚠ 「同じ CSS 規則を当てた」ではなく**実測の高さ**を見る ── 文字数の違う
  // ボタンが 14 個並ぶので、揃っていなければここで露見する
  // ⚠ 見えているボタンだけを数える ── 入り切らずに「その他」へ回した物(`data-pkc-overflow`)は高さ 0 になる(#2177 段 1)
  const heights = await bar.locator('button').evaluateAll((els) =>
    els.filter((e) => e.checkVisibility()).map((e) => Math.round(e.getBoundingClientRect().height)),
  );
  // 🔴 #2177 段 1: 開くと帯が折り返す「…」はやめた(どの幅でも 1 段。入り切らない物は「その他」の一覧へ回す)
  await expect(bar.locator('[data-pkc-field="format-more"]'), '「…」が戻っている').toHaveCount(0);
  expect(heights.length).toBeGreaterThan(10);
  expect([...new Set(heights)], `ボタンの高さがばらついている: ${heights.join(',')}`).toHaveLength(1);

  /**
   * 🔴 #1982 段 3: 直接出すのは普段使いの 4 塊だけ(見出し | 太字・斜体・コード・リンク | 箇条書き・番号・チェック・引用 | 表・ノートリンク・添付)+「その他 ▾」。
   * ⚠ 塊の間は余白で切れている(塊の中より広い)/ 副次の操作は「その他 ▾」の一覧にある(1440px で 1 行に収まる、は PR-04 で 2 段までに改めた ── 下の注記)。
   */
  const shown = await bar.locator('button').evaluateAll((els) =>
    els
      .filter((e) => e.checkVisibility())
      .map((e) => {
        const r = e.getBoundingClientRect();
        return {
          label: e.querySelector('[data-pkc-field="label"]')?.textContent ?? '',
          top: Math.round(r.top),
          left: r.left,
          right: r.right,
        };
      }),
  );
  /**
   * 🔴 v4.0 Phase 1 / PR-04: 文字装飾(取り消し線・下線・ハイライト・文字色 ▾)・配置 ▾ を足した。
   * 🔴 #2177 段 1: ボタンはアイコンだけ(字は器の中に残して見た目だけ隠す)で、帯は **1 段**。「ページ設定」は「その他」の一覧へ移した。
   *   1440px(2 ペイン編集で帯は約 700px)では全部が帯に収まる(「その他」へ回す物は無い)。
   */
  expect(shown.map((b) => b.label)).toEqual([
    '見出し1', '見出し2', '見出し3',
    '太字', '斜体', '取り消し線', '下線', 'ハイライト', '文字色', 'コード', 'リンク',
    '箇条書き', '番号', 'チェック', '引用', '配置',
    '表', 'ノートリンクを挿入', '添付を挿入',
    'その他',
  ]);
  const rowsOf = new Set(shown.map((b) => b.top));
  expect(rowsOf.size, `1440px で帯が折り返している: ${shown.map((b) => b.top).join(',')}`).toBe(1);
  const groupSizes = [3, 8, 5, 3, 1]; // 見出し | 文字 | 段落・リスト | 挿入 | その他
  let at = 0;
  const groupTops: number[] = [];
  for (const n of groupSizes) {
    const g = shown.slice(at, at + n);
    expect(new Set(g.map((b) => b.top)).size, `塊(${g.map((b) => b.label).join('・')})の途中で折り返している`).toBe(1);
    groupTops.push(g[0]!.top);
    at += n;
  }
  // 塊の中の隙間より、同じ段で隣り合う塊の間の隙間が広い(区切り線ではなく余白で切る)
  const inner: number[] = [];
  const between: number[] = [];
  at = 0;
  for (const [gi, n] of groupSizes.entries()) {
    for (let i = at + 1; i < at + n; i += 1) inner.push(Math.round(shown[i]!.left - shown[i - 1]!.right));
    if (gi + 1 < groupSizes.length && groupTops[gi + 1] === groupTops[gi]) between.push(Math.round(shown[at + n]!.left - shown[at + n - 1]!.right));
    at += n;
  }
  expect(between.length, '同じ段に並ぶ塊が無い(空振り)').toBeGreaterThan(0);
  expect(Math.min(...between), `塊の間が塊の中より広くない(inner=${inner.join(',')} between=${between.join(',')})`).toBeGreaterThan(
    Math.max(...inner) + 4,
  );
  await clickReal(page, '[data-pkc-region="format-bar"] [data-pkc-action="open-format-more"]');
  const moreMenu = page.locator('[data-pkc-region="context-menu"]');
  await expect(moreMenu, '「その他 ▾」を押しても一覧が出ない').toBeVisible();
  const moreLabels = await moreMenu.locator('button').allTextContents();
  expect(moreLabels, '「その他 ▾」の一覧の顔ぶれと並び').toEqual([
    '図を挿入', '表をグラフにする', 'HTML ツール', 'コードブロック', '数式', '注意書き', '日付を挿入', 'テンプレートを挿入', 'アイコンを挿入', '改ページ',
    '番号を振り直す', '完了項目を末尾へ', 'この行を計算する',
    'ノート内を探す', '置換の欄を開く / 閉じる',
    'ページ設定…',
  ]);
  await page.keyboard.press('Escape');
  await expect(moreMenu, 'Esc で一覧が閉じない').toBeHidden();

  // ② 🔴 パネルが**編集欄の上に接している**(離れていると「何に効くか」が読めない)
  const barBox = (await bar.boundingBox())!;
  const taBox = (await ta.boundingBox())!;
  expect(Math.abs(barBox.y + barBox.height - taBox.y), 'パネルと編集欄が離れている').toBeLessThan(4);

  // ③ 🔴 **選んでから押すと、その範囲に効く**(実マウスで)
  await ta.fill('強調したい');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 2));
  await clickReal(page, '[data-pkc-format="bold"]');
  await expect(ta).toHaveValue('**強調**したい');
  await expect(preview.locator('strong')).toHaveText('強調');

  // ④ 押し直すと外れる(選択は残っているので、そのまま押せる)
  await clickReal(page, '[data-pkc-format="bold"]');
  await expect(ta).toHaveValue('強調したい');

  // ④-a 🔴 #1087 ── 太字の中の字を選んで太字を外すと、選びは外した字(「太字」)のまま
  //     (直す前は終わりが `**` ぶん後ろへずれ、字の外の空白まで選ばれていた)
  await ta.fill('**太字** あいうえお');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(2, 4));
  await clickReal(page, '[data-pkc-format="bold"]');
  await expect(ta, '太字が外れていない').toHaveValue('太字 あいうえお');
  expect(
    await ta.evaluate((el) => {
      const t = el as HTMLTextAreaElement;
      return t.value.slice(t.selectionStart, t.selectionEnd);
    }),
    '太字を外したあと、選びが外した字からずれた',
  ).toBe('太字');

  // ④-b 🔴 #1087 ── 行を選んで(終わりが次の行の頭)箇条書きを押しても、選んでいない次の行には付かない
  await ta.fill('一\n二\n三');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 4)); // 「一\n二\n」= 3 行目の頭まで
  await clickReal(page, '[data-pkc-format="ul"]');
  await expect(ta, '選んでいない 3 行目にも付いた').toHaveValue('- 一\n- 二\n三');

  // ④-c 🔴 #1087 ── 改行までを含めて選んで太字を押すと、`**` は字を囲む(次の行の頭へ落ちない)
  await ta.fill('一\n二\n三');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 2)); // 「一\n」
  await clickReal(page, '[data-pkc-format="bold"]');
  await expect(ta, '改行まで選んだ太字が、次の行の頭へ落ちた').toHaveValue('**一**\n二\n三');

  // ④-d 🔴 #1087 ── 見出しの行を丸ごと選んで太字を押しても、見出しのまま(記号の後ろから囲む)
  await ta.fill('## 見出し');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 6));
  await clickReal(page, '[data-pkc-format="bold"]');
  await expect(ta, '見出しの記号まで太字の中に入った').toHaveValue('## **見出し**');
  await expect(preview.locator('h2 strong')).toHaveText('見出し');

  // ④-e 🔴 #1087 ── 引用の中の箇条書きで「箇条書き」を押すと、記号を重ねずに外す
  await ta.fill('> - a');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(5, 5));
  await clickReal(page, '[data-pkc-format="ul"]');
  await expect(ta, '引用の中の箇条書きに記号が重なった').toHaveValue('> a');
  await ta.fill('強調したい');

  // ④' 🔴 #950 ① ── 選んでいるあいだだけ、表 / 図 / コードブロック / 数式の説明が
  //     「選んだ範囲を囲みます」になる(2 列の面。live の 1 面は live-editor.smoke が見る)。
  //     ⚠ 字と帯の高さは 1px も動かない
  const wraps = bar.locator('[data-pkc-wraps-selection]');
  const wrapTitles = (): Promise<string[]> => wraps.evaluateAll((els) => els.map((e) => (e as HTMLElement).title));
  await expect(wraps, '帯の「囲む 4 つ」が拾えていない').toHaveCount(4);
  const labelsBefore = await wraps.locator('[data-pkc-field="label"]').allTextContents();
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(1, 3));
  // 🔴 #2177 段 1: 帯に直接出すボタン(アイコンだけ)は説明の頭に名前を添える(「表: 選んだ範囲を囲みます」)。一覧の元は字のまま
  const wrapWant = await wraps.evaluateAll((els) =>
    els.map((e) => (e.hasAttribute('data-pkc-icon-only') ? `${e.getAttribute('aria-label') ?? ''}: ` : '') + '選んだ範囲を囲みます'),
  );
  expect(wrapWant.filter((t) => t.includes(': ')).length, '帯に直接出す「囲む」ボタンを見ていない(空振り)').toBeGreaterThan(0);
  await expect.poll(wrapTitles, '選んだのに説明が切り替わらない').toEqual(wrapWant);
  const barBoxOn = (await bar.boundingBox())!;
  expect(barBoxOn.height, '選んだら帯の高さが動いた').toBe(barBox.height);
  expect(await wraps.locator('[data-pkc-field="label"]').allTextContents(), '帯の字が変わった').toEqual(labelsBefore);
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(2, 2));
  await expect
    .poll(async () => (await wrapTitles()).some((t) => t.endsWith('選んだ範囲を囲みます')), '選びを外しても戻らない')
    .toBe(false);
  expect((await bar.boundingBox())!.height, '戻したあと帯の高さが動いた').toBe(barBox.height);

  // ④'' 🔴 #1215 ── 選んでいるあいだ、書式バーの右端の**常設の枠**に(#2177 段 1 で操作のバーから移した ── 操作のバーは
  //     スマホ・タブレットでは上部のバーへ入るので、本文の真上に残る書式バーに置く)
  //     「選択: N 文字(M 行)」。選びを外すと空(枠は残る)。⚠ 帯の高さは 1px も動かない。
  //     幅が足りないとき(1024)に**折り返して帯が 2 段にならない**ことまで実機で見る(#300)。
  const toolbar = bar;
  const stats = toolbar.locator('[data-pkc-field="selection-stats"]');
  await expect(stats, '枠が帯の中に常設されていない').toHaveCount(1);
  await expect(stats, '選んでいないのに字が出ている').toHaveText('');
  const toolbarH = (await toolbar.boundingBox())!.height;
  // 書式バーは枠線 + 内側の余白を持つ ── 「右端に寄る」は内側の余白の内端(content box の右端)で測る
  const inset = await toolbar.evaluate((e) => {
    const cs = getComputedStyle(e);
    return parseFloat(cs.borderRightWidth) + parseFloat(cs.paddingRight);
  });
  await ta.fill('あ\n'.repeat(1200)); // 2,400 字 = 1,200 行(プレビューを描き直すのは 1 回だけ)
  for (const width of [1440, 1280, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    // 🔑 比べる高さは同じ幅の「字が出ていない」とき(タブレット幅はボタンが指の大きさ 36px になるので、幅をまたいで比べない)
    await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(5, 5));
    await expect(stats).toHaveText('');
    const hAt = (await toolbar.boundingBox())!.height;
    await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 2400));
    await expect(stats, `${width}: 選んだ範囲の字が出ない`).toHaveText('選択: 2,400 文字(1,200 行)');
    const on = (await stats.boundingBox())!;
    const tb = (await toolbar.boundingBox())!;
    expect(tb.height, `${width}: 字が出たら帯の高さが動いた`).toBe(hAt);
    expect(on.y + on.height, `${width}: 枠が帯からはみ出した(折り返した)`).toBeLessThanOrEqual(tb.y + tb.height + 0.5);
    expect(tb.x + tb.width - inset - (on.x + on.width), `${width}: 枠が右端に寄っていない`).toBeLessThan(2);
    expect(tb.x + tb.width - inset - (on.x + on.width), `${width}: 枠が書式バーの右からはみ出した(切れて読めない)`).toBeGreaterThanOrEqual(-0.5);
    // 字は読める大きさと、地と区別できる色(色の規則が実際に当たっている)
    const look = await stats.evaluate((e) => {
      const cs = getComputedStyle(e);
      return { size: parseFloat(cs.fontSize), color: cs.color, bg: getComputedStyle(e.parentElement!).backgroundColor };
    });
    expect(look.size, `${width}: 字が小さすぎる`).toBeGreaterThanOrEqual(11);
    expect(look.color, `${width}: 字の色が地と同じ`).not.toBe(look.bg);
    await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(5, 5));
    await expect(stats, `${width}: 選びを外しても消えない`).toHaveText('');
    const off = (await stats.boundingBox())!;
    const tbOff = (await toolbar.boundingBox())!;
    expect(tbOff.x + tbOff.width - inset - (off.x + off.width), `${width}: 空の枠が右端にいない(出入りで動く)`).toBeLessThan(2);
    expect((await toolbar.boundingBox())!.height, `${width}: 外したら帯の高さが動いた`).toBe(hAt);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // ④'' の続き 🔴 #1451 ── 同じ枠に、caret が表の行に在るときだけ「Tab で次のセル」。
  //     選んでいれば選択の数が勝ち、表の外では空。⚠ どの場面でも帯の高さは動かない。
  await ta.fill('段落\n| a | b |\n|---|---|\n| 1 | 2 |\n');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(8, 8)); // 表の 1 行目
  await expect(stats, '表の行に caret があるのに案内が出ない').toHaveText('Tab で次のセル');
  expect((await toolbar.boundingBox())!.height, '案内が出たら帯の高さが動いた').toBe(toolbarH);
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(8, 11));
  await expect(stats, '選んでいるのに案内が勝った').toHaveText('選択: 3 文字(1 行)');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(1, 1)); // 「段落」の行
  await expect(stats, '表の外なのに案内が残った').toHaveText('');
  expect((await toolbar.boundingBox())!.height, '案内を外したら帯の高さが動いた').toBe(toolbarH);

  // ④''-b 🔴 #1451 の続き ── コード・数式・frontmatter の中でも同じ枠に案内が出る(閉じ方つき)。帯の高さは動かない
  const docText =
    '---\ntitle: x\n---\n本文\n```js\nlet a = 1;\n```\n$$\nx^2\n$$\n:::format{.pkc-place x=1 y=1}\n付箋の中\n:::\n~~~csv\na,b\n~~~\n終わり';
  await ta.fill(docText);
  for (const [needle, want] of [
    ['title', 'frontmatter 内: 閉じは ---'],
    ['let', 'コード内: 記法は働きません(閉じは ```)'],
    ['x^2', '数式内: TeX で書きます(閉じは $$)'],
    ['付箋の中', '板の付箋内: x= y= w= h=(閉じは :::)'],
    ['a,b', '表(csv)の中: 閉じは ~~~'],
    ['終わり', ''],
  ] as const) {
    await ta.evaluate((el, n) => {
      const t = el as HTMLTextAreaElement;
      const at = t.value.indexOf(n) + 1;
      t.setSelectionRange(at, at);
    }, needle);
    await expect(stats, `「${needle}」の位置の案内`).toHaveText(want);
    expect((await toolbar.boundingBox())!.height, `「${needle}」: 案内で帯の高さが動いた`).toBe(toolbarH);
  }

  // ④''' 🔴 行の入れ替え(#1213)── 2 列の欄で Alt+↓ / Alt+↑。caret が行に付いていき、
  //     端では動かず、Ctrl+Z で 1 回で戻る(⚠ `insertText` を通っていないと戻らない)
  await ta.fill('あ\nい\nう');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(3, 3));
  await ta.press('Alt+ArrowDown');
  await expect(ta, 'Alt+↓ で行が入れ替わらない').toHaveValue('あ\nう\nい');
  expect(await ta.evaluate((el) => (el as HTMLTextAreaElement).selectionStart), 'caret が行に付いていかない').toBe(5);
  await ta.press('Alt+ArrowDown');
  await expect(ta, '末尾の行で Alt+↓ が動いた').toHaveValue('あ\nう\nい');
  await ta.press('Control+z');
  await expect(ta, 'Ctrl+Z で 1 回で戻らない(取り消しの履歴が切れている)').toHaveValue('あ\nい\nう');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 0));
  await ta.press('Alt+ArrowUp');
  await expect(ta, '先頭の行で Alt+↑ が動いた').toHaveValue('あ\nい\nう');

  // ④'''' 🔴 #1852 束 I1 ── 子を持つ項目は子ごと動く(依頼 204)/ 全角「・」の行で箇条書きを押すと `- ` に置き換わる(依頼 205)
  await ta.fill('- 親A\n  - 子A\n- 親B');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 0));
  await ta.press('Alt+ArrowDown');
  await expect(ta, '子を持つ項目が子ごと動いていない').toHaveValue('- 親B\n- 親A\n  - 子A');
  await ta.fill('・牛乳');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(2, 2));
  await clickReal(page, '[data-pkc-format="ul"]');
  await expect(ta, '全角「・」の行が `- ` に置き換わらない').toHaveValue('- 牛乳');

  // ⑤ 雛形も入る(表 = 2 列。⚠ プレビューまで見る ── 記号だけ入って
  // markdown として壊れている、を落とす)
  await ta.fill('');
  await clickReal(page, '[data-pkc-format="table"]');
  await expect(preview.locator('table th')).toHaveCount(2);

  /**
   * ⑥ 🔴 束 I2(台帳 #1852)── 2 ペインの全文編集。⚠ 新しい起動は足さない(この道中の続き)。
   *   a. 下見のチェックを実マウスで押す → 左の欄の `[ ]` が `[x]`(ブラウザの click が下見の捕捉段に届くか)
   *   b. 全文の欄では「番号を振り直す」「完了項目を末尾へ」が灰色でない(対照群。灰色になるのは 1 面編集だけ)
   *   c. 完了の項目を選んで「箇条書き」を押しても `[x]` が消えない
   */
  await ta.fill('- [ ] 牛乳\n- [x] 卵\n');
  const boxes = preview.locator('input.pkc-task-checkbox');
  await expect(boxes, '下見にチェックが描かれていない').toHaveCount(2);
  await boxes.nth(0).click();
  await expect(ta, '下見のチェックを押しても左の欄の [ ] が [x] にならない').toHaveValue('- [x] 牛乳\n- [x] 卵\n');
  for (const a of ['renumber-lists', 'sort-tasks']) {
    const b = bar.locator(`[data-pkc-action="${a}"]`);
    await expect(b, `全文の欄で ${a} が灰色になっている`).not.toHaveAttribute('aria-disabled', 'true');
    expect(await b.evaluate((el) => Number(getComputedStyle(el).opacity)), `全文の欄で ${a} の opacity が下がっている`).toBe(1);
  }
  await ta.fill('- [x] 済');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).setSelectionRange(0, 8));
  await clickReal(page, '[data-pkc-format="ul"]');
  await expect(ta, '箇条書きのボタンで完了の印が消えた').toHaveValue('- [x] 済');

  expect(errors).toEqual([]);
});

/**
 * P8 段⑧: **追記型が実際に追記型として動く**。
 *
 * > user 指示 2026-08-03「**追記型は今すぐ実装して、今のままだと、なんの意味もない**」
 *
 * ⚠ 観測点は「本文が増えた」ではなく「**編集画面を開かずに**増えた」── 段⑥ の
 * 実装(編集に入って末尾へ飛ぶ)でも本文は増えるので、そこで止めると作り直しの
 * 意味が test に写らない。
 */
test('🔴 打って押すと、編集画面を開かずに末尾へ足される', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'textlog');
  await page.locator('[data-pkc-field="editor-body"]').fill('前の記録');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const box = page.locator('[data-pkc-field="append-input"]');
  await expect(box).toBeVisible();
  await box.fill('1 件目');
  await clickReal(page, '[data-pkc-action="append-entry"]');

  // ① 🔴 **編集画面が開いていない**(ここが段⑥ との違いの本体)
  await expect(page.locator('[data-pkc-field="editor-body"]')).toHaveCount(0);
  // ② 本文に日時の節ごと入った
  const body = page.locator('[data-pkc-field="detail-body"]');
  await expect(body).toContainText('1 件目');
  await expect(body.locator('h2')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  // ③ 欄が空になり、続けて打てる
  await expect(box).toHaveValue('');

  // ④ 2 件目(節が 2 つになる ── 上書きしていない)
  await box.fill('2 件目');
  await page.keyboard.press('Control+Enter');
  await expect(body).toContainText('2 件目');
  await expect(body).toContainText('1 件目');
  await expect(body.locator('h2')).toHaveCount(2);

  // ⑤ 🔴 **再読込しても残っている**(disk に着いている)
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15000 });
  await clickReal(page, '[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('2 件目');

  expect(errors).toEqual([]);
});

test('🔴 編集中は追記できず、理由と出口が画面に出る(競合ロック)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'textlog');
  await page.locator('[data-pkc-field="editor-body"]').fill('元');
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  await clickReal(page, '[data-pkc-action="start-edit"]');
  // 欄ではなくロックの帯が出る ── **押せないだけ**にしない
  await expect(page.locator('[data-pkc-field="append-form"]')).toBeHidden();
  await expect(page.locator('[data-pkc-field="append-lock-reason"]')).toContainText('編集中');
  // 🔴 #1982 段 3: 出口(保存 / やめる)は上の帯の 1 か所。下の帯は理由だけで、保存のボタンは持たない
  await expect(page.locator('[data-pkc-field="append-lock"] [data-pkc-action="commit-edit"]')).toHaveCount(0);
  const resolve = page.locator('[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await expect(resolve).toBeVisible();
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  // 解けて追記できる
  await expect(page.locator('[data-pkc-field="append-input"]')).toBeVisible();

  expect(errors).toEqual([]);
});

/**
 * P8 段⑪: 🔴 **描き直しても本文のスクロールがトップへ戻らない**。
 *
 * > user 指示 2026-08-03「**あとはレンダリングした後にスクロールがトップに戻る
 * > no-op も塞いでね**」
 *
 * 🔴 view の描画は毎回 `region.textContent = ''` から組み直していたので、
 * 本文が変わるたび(追記 / 保存 / トグルの ack)に**読んでいた位置が先頭へ飛んで**
 * いた。長いログでは、追記した先が見えなくなる。
 *
 * ⚠ 観測点は 2 つ:
 *  ① **追記しても先頭へ戻らない**(同じノートを見続けている)
 *  ② **保存して戻っても位置が戻る**(編集の面は別物なので、覚えて戻す)
 * ⚠ 逆に「**別のノートへ移ったら先頭から**」は正しい ── そこも一緒に見る
 * (「常に動かさない」実装だと、次のノートを途中から読まされる)。
 *
 * ## 🔴 ①の主張を書き直した(#782 B。user 裁定 2026-09-07)
 *
 * > 「**追記した見出しや末尾にジャンプ ただし、別窓で開いている場合の
 * > 再レンダリングは固定**」
 *
 * ⚠ ①はもともと `|scrollTop - parked| < 40` = 「**1 px も動かない**」で pin して
 *   いたが、それは題名(「**トップへ戻らない**」)より**強い主張**だった ──
 *   2026-08-03 の指示が塞ぎたかったのは「**先頭へ飛ぶ**」ことである。
 * 🔑 裁定で「足した所へ動く」が正になったので、主張を**目的の側**へ書き直した:
 *   **先頭へ戻っていない**(位置が 0 付近でない)+ **足した所へ動いた**
 *   (`parked` より下)。⚠ 2026-08-03 の指示は**捨てていない** ── 前者が守る。
 * ⚠ ②の基準も `parked` から**追記の後の位置**へ移した(追記で動くようになった
 *   以上、そこが「読んでいた場所」である)。
 */
test('🔴 追記すると足した所へ動き、保存しても先頭へ戻らない', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  // 長いログを 2 件(1 件目で位置を見る / 2 件目で「移ったら先頭」を見る)
  const long = Array.from({ length: 80 }, (_, i) => `## 節 ${i}\n\n段落 ${i}。\n`).join('\n');
  await createEntry(page, 'textlog');
  await page.locator('[data-pkc-field="editor-body"]').fill(long);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await createEntry(page, 'textlog');
  await page.locator('[data-pkc-field="editor-body"]').fill('2 件目\n\n' + long);
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  const detail = page.locator('[data-pkc-region="detail"]');
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await clickReal(page, '[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toBeVisible();

  await detail.evaluate((el) => (el.scrollTop = 700));
  const parked = await detail.evaluate((el) => el.scrollTop);
  expect(parked, 'スクロールできていない(観測の前提が崩れている)').toBeGreaterThan(100);

  // ⚠ **同じ実体が残るか**も見る ── scroll だけだと「同じ tick で入れ替える」
  // 実装が素通りする(層が崩れても scroll は clamp されない。変異試験で判明)
  await page.evaluate(() => {
    const b = document.querySelector('[data-pkc-field="detail-body"]');
    b!.firstElementChild!.setAttribute('data-mark', 'V');
  });

  // ① 🔴 追記すると足した所へ動く(先頭へは戻らない)
  await page.locator('[data-pkc-field="append-input"]').fill('追記した行');
  await clickReal(page, '[data-pkc-action="append-entry"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('追記した行');
  const afterAppend = await detail.evaluate((el) => el.scrollTop);
  // 🔴 2026-08-03 の指示が塞いだもの ── これは裁定が変わっても守り続ける
  expect(afterAppend, '追記でスクロールが先頭へ飛んだ').toBeGreaterThan(100);
  // 🔴 #782 B の裁定 ── 足した字は末尾なので、置いた所より**下**へ動く
  expect(afterAppend, '追記しても足した所へ動いていない').toBeGreaterThan(parked);
  expect(
    await page.evaluate(
      () =>
        document
          .querySelector('[data-pkc-field="detail-body"]')!
          .firstElementChild!.getAttribute('data-mark'),
    ),
    '触っていない所まで作り直した(図や画像が焼き直しになる)',
  ).toBe('V');

  // ② 🔴 編集 → 保存で戻っても位置が戻る
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"]')).toBeVisible();
  expect(
    Math.abs((await detail.evaluate((el) => el.scrollTop)) - afterAppend),
    '保存で戻ったらスクロールがトップへ飛んだ',
  ).toBeLessThan(40);

  // ③ ⚠ **別のノートへ移ったら先頭から**(ここは動いて正しい)
  await rows.nth(1).click();
  await expect(page.locator('[data-pkc-field="detail-body"]')).toContainText('2 件目');
  expect(
    await detail.evaluate((el) => el.scrollTop),
    '別のノートを途中から見せている',
  ).toBeLessThan(40);
  await expect(rows).toHaveCount(2);

  // ⚠ 「編集に入ったまま別のノートへ移る」経路は **unit** で見る
  //    (`tests/adapter/detail-scroll.test.ts`)── 実機では編集中に一覧を
  //    押しても切り替わらないので、smoke ではその窓を作れない
  expect(errors).toEqual([]);
});

/**
 * 🔴 **日付を挿入する道具**(user 指示 2026-08-23)。
 *
 * > 「**日付の記法としては入力がめんどくさいから、日付と時刻を簡単に入力できるし、
 * > ついてくるツールとか用意されてもいいかも**」
 *
 * 🔴 unit(`tests/adapter/format-append.test.ts`)は繋がりを見ている。
 * **ここが見るのは「実機の `<input type=date/time>` がそのまま使えるか」**である ──
 * 格子を自作せず native を使う判断は、**実ブラウザでしか裏が取れない**
 * (happy-dom の `<input type="date">` は文字列を入れているだけ)。
 */
test('🔴 日付の道具が実機で開き、選んだ日付が本文に入る', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  // 前提(後ろの「添付を挿入」用): 添付を 1 件足しておく ── 起動を増やさず、同じ道中の頭に置く
  await pressCreateTool(page, 'attach-file');
  await page.locator('[data-pkc-field="attach-input"]').setInputFiles({
    name: 'insert-me.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  });
  await expect(page.locator('[data-pkc-action="download-asset"]')).toBeVisible({ timeout: 15000 });
  await createEntry(page, 'text');

  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.fill('- [ ] 見積を送る');
  // ⚠ caret を末尾へ(実 UI と同じ ── 押す前に位置は決まっている)
  await ta.evaluate((el) => {
    const t = el as HTMLTextAreaElement;
    t.setSelectionRange(t.value.length, t.value.length);
  });

  await clickBarMoreItem(page, '[data-pkc-action="insert-date"]');
  const dialog = page.locator('[data-pkc-region="app-dialog"]');
  await expect(dialog, '日付の窓が開かない').toBeVisible();

  /**
   * 🔴 **端末のピッカーをそのまま使っている**ことを、型で確かめる。
   * ⚠ ここが `text` に落ちていたら、地域の書式もキーボード操作も自作になっている。
   */
  await expect(dialog.locator('[data-pkc-field="pick-date"]')).toHaveAttribute('type', 'date');
  await expect(dialog.locator('[data-pkc-field="pick-time"]')).toHaveAttribute('type', 'time');

  // 🔑 近道は**日付欄を埋めるだけ**(閉じない ── そのまま時刻も決められる)
  await clickReal(page, '[data-pkc-shortcut="tomorrow"]');
  await expect(dialog, '近道を押しただけで閉じた').toBeVisible();
  const picked = await dialog.locator('[data-pkc-field="pick-date"]').inputValue();
  expect(picked, '近道で日付が埋まっていない').toMatch(/^\d{4}-\d{2}-\d{2}$/);

  // 時刻も入れる(`fill` は実機の time 入力にも効く)
  await dialog.locator('[data-pkc-field="pick-time"]').fill('14:00');
  await clickReal(page, '[data-pkc-field="dialog-ok"]');
  await expect(dialog).toBeHidden();

  // 🔴 本文に入り、記法として読める形になっている
  await expect(ta, '本文に入っていない').toHaveValue(`- [ ] 見積を送る @${picked} 14:00`);

  /**
   * 🔴 **`Ctrl+Z` で戻せる**(user が打った字を捨てさせない)。
   * ⚠ これは**実機でしか通らない主張**である ── `execCommand('insertText')` が
   *   在るのは実ブラウザだけで、unit は必ず fallback を通る(CLAUDE.md §2)。
   */
  await ta.press('ControlOrMeta+z');
  await expect(ta, '入れた日付が Ctrl+Z で戻らない').toHaveValue('- [ ] 見積を送る');

  /**
   * 🔴 「添付を挿入」: 題名で探して選ぶと、カーソルの位置(caret)に画像の行が入る(#1640 ④)。
   * ⚠ 既存の道中の続き(新しく起動しない)。対照群: Esc で閉じても何も入らない。
   */
  await ta.evaluate((el) => {
    const t = el as HTMLTextAreaElement;
    t.setSelectionRange(t.value.length, t.value.length);
  });
  await clickReal(page, '[data-pkc-action="insert-attachment"]');
  const pickDlg = page.locator('[data-pkc-region="app-dialog"]');
  await expect(pickDlg, '「添付を挿入」を押しても選ぶ窓が出ない').toBeVisible();
  await pickDlg.locator('[data-pkc-field="entry-pick-filter"]').fill('insert-me');
  const pickRow = pickDlg.locator('[data-pkc-field="entry-pick-row"]');
  await expect(pickRow, '添付が候補に出ない(添付だけが並ぶはず)').toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(pickDlg).toBeHidden();
  await expect(ta, 'Esc で閉じたのに本文が変わった').toHaveValue('- [ ] 見積を送る');
  await clickReal(page, '[data-pkc-action="insert-attachment"]');
  await pickDlg.locator('[data-pkc-field="entry-pick-filter"]').fill('insert-me');
  await clickReal(page, '[data-pkc-field="entry-pick-row"]');
  await expect(
    ta,
    '選んだ添付が画像の行として入っていない',
  ).toHaveValue(/^- \[ \] 見積を送る!\[insert-me\.png\]\(asset:[^)]+\)$/);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **「図」を押すと `DIAGRAM_CHOICES` の全種から選べる**(#528 案 B。user 裁定 2026-09-04)。
 *
 * 🔴 unit(`tests/adapter/format-append.test.ts`)は繋がりを見ている。
 * **ここが見るのは実ブラウザでしか通らない 2 つ** ── ① `Enter` が焦点のあるボタンを
 * `click` にする(happy-dom は合成しない)= **鍵だけで選べる** ② `showModal()` が
 * 実際に焦点を奪ったあとでも **caret の位置**に入る(unit は手で再現しているだけ)。
 * ⚠ 先に `Escape` の側を通す ── 「閉じて何も入らない」が通ってから「選ぶと入る」を
 *   見ないと、後者が「何かの理由で常に入る」実装でも緑になる。
 */
test('🔴 「図」は Esc で入らず ↓ Enter で雛形が入り、「図案」は絵を選ぶと本文で絵になる', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await createEntry(page, 'text');

  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.fill('まえ\nうしろ');
  await ta.evaluate((el) => {
    (el as HTMLTextAreaElement).setSelectionRange(3, 3);
  });

  // ① 押すと一覧(正本 `DIAGRAM_CHOICES` の全行)。先頭がフローチャート、2 行目がクラス図(③ が ↓ 1 回で選ぶ)
  // 🔑 行数は正本から引く ── 図の種類を足すたびに数字を打ち直さない(v4.0 Polish PR-D #2103 の `/3d` で 5 → 6 行に増えて陳腐化した)
  await clickBarMoreItem(page, '[data-pkc-action="insert-diagram"]');
  const rows = page.locator('[data-pkc-field="pick-diagram"]');
  // 🔴 #2119 A-3: 2 行目は「グラフ」(先頭のフローチャートは変えない)── 行数は正本 + 1
  const [flowLabel, ...restLabels] = DIAGRAM_CHOICES.map((d) => d.label);
  await expect(rows, `図の一覧が ${DIAGRAM_CHOICES.length + 1} 行出ていない`).toHaveCount(DIAGRAM_CHOICES.length + 1);
  await expect(rows, '図の一覧の並びが正本と違う').toHaveText([flowLabel!, CHART_DIAGRAM_CHOICE.label, ...restLabels]);
  await expect(rows.first()).toHaveText('フローチャート');
  await expect(rows.nth(2), '3 行目がクラス図でない(③ の ↓↓ Enter の前提)').toHaveText('クラス図');
  await expect(rows.first(), '焦点が先頭の行に無い(鍵だけで選べない)').toBeFocused();

  // ② Esc で閉じて、何も入らない
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  await expect(ta, 'Esc で閉じたのに何か入った').toHaveValue('まえ\nうしろ');

  // ③ もう一度開き、↓ で 2 行目(クラス図)へ移って Enter ── 鍵だけで選ぶ
  await clickBarMoreItem(page, '[data-pkc-action="insert-diagram"]');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1), '↓ で焦点が 2 行目へ移らない').toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  // 🔴 caret の位置に、クラス図の雛形が入る。⚠ 後ろに字が続くので `insertBlock` が
  //    閉じの後に**改行を 1 つ足す**(段落の途中に fence が生えると壊れる)── だから
  //    閉じとうしろの間は空行 1 つ。⚠ 1 稿目はここを `\n` 1 つで書いて外していた
  //    (走らせずに書いた regex を node で検算して判明。2026-09-04)
  await expect(ta, 'クラス図の雛形が caret の位置に入っていない').toHaveValue(
    /^まえ\n```mermaid\nclassDiagram\n[\s\S]*```\n\nうしろ$/,
  );

  /**
   * ── ③b 同じ帯の「注意書きを入れる」(#425 の「囲い(`:::`)の挿入口」)。
   *
   * 🔴 **新しく起動しない** ── 既に開いている編集の道中に足す。見るのは実ブラウザでしか通らない 2 つ:
   *   ① 小窓(`showModal()`)が焦点を奪ったあとでも、**選んだ範囲**が囲まれる(unit は手で再現しているだけ)
   *   ② `↓` `Enter` の鍵だけで種類を選べる。
   */
  await ta.fill('まえ\nなかみ\nうしろ');
  await ta.evaluate((el) => {
    (el as HTMLTextAreaElement).setSelectionRange(3, 6); // 「なかみ」
  });
  await clickBarMoreItem(page, '[data-pkc-action="insert-callout"]');
  const calloutRows = page.locator('[data-pkc-field="pick-callout"]');
  await expect(calloutRows, '注意書きの種類が 8 行出ていない').toHaveCount(8);
  await expect(calloutRows.first(), '焦点が先頭の行に無い').toBeFocused();
  await page.keyboard.press('ArrowDown'); // 2 行目 = ヒント
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  await expect(ta, '選んだ範囲が :::tip で包まれていない').toHaveValue('まえ\n:::tip\nなかみ\n:::\nうしろ');
  await ta.fill('');

  /**
   * ── ③c #2119 A-3 / A-4 / A-1(同じ道中 ── 新しく起動しない)。
   *   ① 表の外で「表をグラフにする」→ 本文は変わらず、案内が出る(無言で失敗しない)
   *   ② 表の中で「図を挿入」→「グラフ」(↓ Enter の鍵だけ)→ 名前とグラフが入る
   *   ③ 見出しの行を全部選んで帯の「表」→ 見出しは残り、下に表が入る
   *   ④「テンプレートを挿入」に見出しで分かれたサンプルが概要つきで並び、押すと入る
   */
  await ta.fill('段落だけ');
  await clickBarMoreItem(page, '[data-pkc-action="table-to-chart"]');
  await expect(ta, '表の外で押したのに本文が変わった').toHaveValue('段落だけ');
  await expect(page.locator('[data-pkc-region="status"]'), '表の外で押したのに案内が出ない').toContainText(
    'カーソルを表の中に置いてから押してください',
  );
  const table = '# 売上\n\n| 月 | 金額 |\n|---|---|\n| 4月 | 120 |\n| 5月 | 140 |';
  await ta.fill(table);
  await ta.evaluate((el, at) => (el as HTMLTextAreaElement).setSelectionRange(at, at), table.indexOf('4月') + 1);
  await clickBarMoreItem(page, '[data-pkc-action="insert-diagram"]');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toHaveText(CHART_DIAGRAM_CHOICE.label);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  await expect(ta, '表の中で「グラフ」を選んでも名前とグラフが入らない').toHaveValue(
    '# 売上\n\n<!-- dataset: 売上 -->\n| 月 | 金額 |\n|---|---|\n| 4月 | 120 |\n| 5月 | 140 |\n\n```chart\n{"source": "dataset:売上"}\n```',
  );
  await ta.fill('# 見出し');
  await ta.evaluate((el) => (el as HTMLTextAreaElement).select());
  await clickReal(page, '[data-pkc-region="format-bar"] [data-pkc-format="table"]');
  await expect(ta, '見出しを選んで「表」を押すと見出しが消えた').toHaveValue('# 見出し\n\n| 項目 | 値 |\n|---|---|\n|  |  |\n');
  await ta.fill('');
  await clickBarMoreItem(page, '[data-pkc-action="insert-snippet"]');
  const groups = page.locator('[data-pkc-field="pick-row-group"]');
  await expect(groups, '一覧の区分の見出しが出ていない').toHaveText(['記法(表・図・コード・リンク)', 'サンプル(中身の入ったノートの例)']);
  const starter = page.locator('[data-pkc-field="pick-snippet"]', { hasText: '表とグラフのスターター' });
  await expect(starter.locator('[data-pkc-field="pick-row-hint"]'), 'サンプルに概要が無い').toHaveText('表を SQL で集計して自動でグラフ化');
  await clickReal(page, starter);
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  await expect(ta, 'サンプルを押しても入らない').toHaveValue(/^# 表とグラフのスターター\n[\s\S]*```chart\n\{ "source": "view:地域別" \}\n```/);
  await ta.fill('');

  /**
   * ── ④ 同じ帯の「図案」(#853 段①、2026-09-13)。
   *
   * 🔴 **新しく起動しない** ── 既に開いている編集の道中に足す(起動 1 つ = 以後すべての
   *   回に 1.63 秒。CLAUDE.md「増える向きを変える」)。
   * ⚠ 図の雛形は捨てる ── 残すと保存で mermaid の焼きが走り、**この動線と無関係な
   *   時間と揺れ**を抱き込む。
   */
  await ta.fill('きょうは ');
  await ta.evaluate((el) => {
    const t = el as HTMLTextAreaElement;
    t.setSelectionRange(t.value.length, t.value.length);
  });

  await clickBarMoreItem(page, '[data-pkc-action="insert-icon"]');
  const picks = page.locator('[data-pkc-field="pick-body-icon"] button');
  // ⚠ 数を名指しで pin しない(絵は増える)── **「なし」が無いこと**が主張である
  await expect(picks, '絵の表が出ていない').not.toHaveCount(0);
  await expect(
    page.locator('[data-pkc-field="pick-body-icon"] button[data-pkc-icon-name=""]'),
    '入れる表に「なし」が出ている(空の字を入れる押し所になる)',
  ).toHaveCount(0);
  await expect(picks.first(), '焦点が先頭の絵に無い(鍵だけで選べない)').toBeFocused();

  // Esc で閉じて、何も入らない ── 先にこちらを通す(後の「入る」が常に真でないこと)
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  await expect(ta, 'Esc で閉じたのに何か入った').toHaveValue('きょうは ');

  // もう一度開いて、家の絵を押す ── caret の位置に `:home:` が入る
  await clickBarMoreItem(page, '[data-pkc-action="insert-icon"]');
  await clickReal(page, '[data-pkc-field="pick-body-icon"] button[data-pkc-icon-name="home"]');
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  await expect(ta, '選んだ絵の字が caret の位置に入っていない').toHaveValue('きょうは :home:');
  // ⚠ **対照群を同じ本文に置く** ── 表に無い語は字のまま出ること(次の assert と対で読む)
  await page.keyboard.type(' と :smile:');

  /**
   * ── ⑤ 保存すると、閲覧の面でその場所が**絵になる**。
   *
   * 🔴 ここが実ブラウザでしか通らない所である ── 絵を出すのは CSS の `::before` なので、
   *   unit(happy-dom)では「器が在る」までしか言えない。
   */
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const body = page.locator('[data-pkc-field="detail-body"]');
  const glyph = body.locator('[data-pkc-symbol="home"]');
  await expect(glyph, '本文の図案が出ていない').toHaveCount(1);
  await expect(glyph, '読み上げの名前が無い(本文の図案は中身そのもの)').toHaveAttribute(
    'aria-label',
    '家',
  );
  await expect(body, '打った字がそのまま残っている(絵になっていない)').not.toContainText(':home:');
  // 🔴 対照群 ── 表に無い語は**字のまま**(何でも絵にする実装なら、ここで落ちる)
  await expect(body, '表に無い語まで絵にした').toContainText(':smile:');

  /**
   * 🔴 **周りの字に載っている**(`.pkc-md-rendered [data-pkc-icon]` の主張)。
   * ⚠ 器の既定は **16px 固定**(帯のボタン向けの値)なので、その規則を外すと比が 1.0 になる
   *   ── つまりこの 1 行が、規則を消す変異を殺す。
   */
  const ratio = await glyph.evaluate((el) => {
    const host = el.closest('p') ?? el.parentElement!;
    return parseFloat(getComputedStyle(el).fontSize) / parseFloat(getComputedStyle(host).fontSize);
  });
  expect(ratio, `図案が周りの字に載っていない(比 ${String(ratio)})`).toBeCloseTo(1.15, 2);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
