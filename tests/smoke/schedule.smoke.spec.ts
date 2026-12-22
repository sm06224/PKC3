import { test, expect, type CDPSession, type Locator, type Page } from '@playwright/test';
import {
  gotoApp,
  clickReal,
  createEntry,
  collectPageErrors,
  dismissAnnounce,
  useSplitEditor,
  writesLanded,
  transitionsSettled,
  openBrowse,
  expectStdBar,
  clickScheduleMode,
  clickStdBarMoreItem,
} from './helpers';
import { peek, withStateOnFail } from './state-dump';

test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

/**
 * 🔴 **予定の面 ── 本物の drag で本文が書き替わる**(#292 段③)。
 *
 * > user 指示 2026-08-23:「**なんで双方向にする発想がでねぇんだよ!**」
 *
 * 🔴 unit(`tests/adapter/schedule-view.test.ts`)は繋がりを見ている。
 * **ここが見るのは「実際に掴めるか」**である ── unit の drag は event を手で
 * 撃つので、`draggable` が false でも通る(ブラウザの門を通らない)。
 * ⚠ つまり「掴めない札」は**実機でしか捕まらない**(CLAUDE.md §2)。
 *
 * 🔑 そして**本文が 1 度も消えない**ことも、ここでしか見られない ──
 * これが user 指示①(「もう一つ PKC が開いて混乱する」)への答えである。
 */
/**
 * 🔴 **固定の日を書かない**(2026-09-02、月をまたいだ初日に CI が赤くなった ── main も同じ)。
 *
 * ⚠ 2026-08 の日付を直書きしていたので、9 月に入った瞬間に**小さな月の升目**
 *   (`[data-pkc-drop-date]` は表示中の月にしか無い)が見つからず、3 件が落ちた。
 *   この file の下の方(繰り返しの test)には既に「固定の日を書くと理由の分からない
 *   赤になる」と書いてあった ── 同じ file の中で守られていなかった。
 * 🔑 **今月または翌月の中の日**で組む(#1061)。
 *   月末(21日以降)に走ると BASE_DAY を 22 に制限した結果、D3(25日)などが過去日になり、
 *   繰り返しを設定した瞬間に翌週へ飛んで「毎週」が消える(#1061)。
 *   そのため月末(21日以降)は翌月の 1 日を起点にし、表示月も翌月へ送る。
 *   どちらの場合も `BASE + 6 ≤ 28` なので、どの月でも升目が在り、月をまたがない。
 */
const AT = new Date();
const USE_NEXT_MONTH = AT.getDate() > 20;
const TARGET_MONTH = USE_NEXT_MONTH ? new Date(AT.getFullYear(), AT.getMonth() + 1, 1) : AT;
const BASE_DAY = USE_NEXT_MONTH ? 1 : AT.getDate();
/** 対象月の `day` 日の鍵(`YYYY-MM-DD`)。 */
function inMonth(day: number): string {
  const d = new Date(TARGET_MONTH.getFullYear(), TARGET_MONTH.getMonth(), day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/**
 * 札の「いつまでか」の字。⚠ 画面と同じ規則(`formatListDate`): 今年なら `MM/DD`、ほかの年なら `YYYY/MM/DD`。
 * ⚠ 12 月 21 日以降は翌月(= 翌年の 1 月)で組むので年が付く ── `MM/DD` 決め打ちで 2026-12-22 に赤くなった。
 */
function mmdd(key: string): string {
  return Number(key.slice(0, 4)) === AT.getFullYear() ? key.slice(5).replace('-', '/') : key.replace(/-/g, '/');
}
const D0 = inMonth(BASE_DAY);
const D2 = inMonth(BASE_DAY + 2);
const D3 = inMonth(BASE_DAY + 3);
const D5 = inMonth(BASE_DAY + 5);
const D6 = inMonth(BASE_DAY + 6);

/**
 * 🔴 **指で掴んで動かす**(#855 決1。本物の touch)。
 *
 * ⚠ `page.touchscreen` は `tap` しか持たないので、CDP の `Input.dispatchTouchEvent`
 *   を使う(`phone.smoke.spec.ts` の長押し test と同じ道具)。
 * 🔑 `schedule-drag.ts` は**長押しで確定する**(スクロールと区別するため)ので、
 *   `touchStart` の後は**確定に要る時間より確実に長く**待ってから動かす。
 */
async function touchDragCard(
  page: Page,
  cdp: CDPSession,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: from.x, y: from.y, id: 0 }],
  });
  await page.waitForTimeout(600); // ⚠ `LONG_PRESS_MS`(500ms)を確実に越える
  // ⚠ **途中を経由する** ── 1 回の move では拾わないブラウザが在る(mouse の③と同じ配慮)
  const steps = 6;
  for (let i = 1; i <= steps; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, id: 0 },
      ],
    });
    await page.waitForTimeout(30);
  }
}

/**
 * 🔴 **マウスの本物の drag**(#855 決4)。`page.mouse` で掴んで離すところまで ──
 * `data-pkc-dropping` の点検は呼び側でやる(場面ごとに見たい所が違うため)。
 */
async function mouseDragTo(page: Page, source: Locator, target: Locator): Promise<void> {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  // ⚠ **途中を経由する** ── 1 回の move では `dragover` が出ないブラウザが在る
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
}

test('🔴 予定のタブで札を掴んで日へ落とすと、本文の日付が変わる', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 1100 }); // 束 E2: 同上(札が下の帯に隠れる)
  await gotoApp(page);

  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.fill(`- [ ] 見積を送る @${D0}\n- [ ] 体裁のチェック`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  // ① 予定のタブへ(⚠ アプリの一覧ではない ── 左の列のタブである)
  await openBrowse(page, 'schedule');
  const pane = page.locator('[data-pkc-browse-pane="schedule"]');
  await expect(pane, '予定の面が出ていない').toBeVisible();

  if (USE_NEXT_MONTH) {
    // 🔴 月末(21日以降)は翌月の升目を使う(#1061)。表示の月も翌月へ送る
    await clickReal(page, '[data-pkc-action="schedule-nav"][data-pkc-nav-step="1"]');
  }

  /**
   * 🔴 **本文は消えていない。** ①の実害はここだった ── 予定を見るために
   * 真ん中を明け渡す必要は無い。
   */
  await expect(
    page.locator('[data-pkc-view-pane="detail"]'),
    '予定を開いたら本文が消えた(①の実害そのもの)',
  ).toBeVisible();

  // ② 日付を書いた行だけが札になっている
  const card = pane.locator('[data-pkc-region="schedule-cards"] > [data-pkc-entry]');
  /**
   * 🔴 **落ちた回が理由を持ってくる形にする**(#410)。
   *
   * ⚠ フル走行で **1 回だけ**「札が 5 秒で 1 枚も出なかった」で落ちている ──
   *   そのとき `toHaveCount` が言うのは「**0 だった**」だけで、
   *   **本文が着いていないのか / 束が別の日に出ているのか / 面が違うのか**が
   *   1 つも残らない。⚠ **待ちは伸ばさない**(緩めずに、残る情報だけ増やす)。
   */
  await withStateOnFail(
    page,
    '札の枚数が違う(日付の無い行まで出ている / 1 枚も出ていない)',
    async () => ({
      cards: await peek(pane.locator('[data-pkc-region="schedule-cards"] > [data-pkc-entry]')),
      groups: await peek(pane.locator('[data-pkc-region="schedule-cards"]')),
      pane: await peek(pane),
    }),
    async () => {
      await expect(card).toHaveCount(1);
    },
  );
  await expect(card, '記法が札の字に残っている').toContainText('見積を送る');

  // ③ 🔴 **本物の drag** ── D0 の札を掴んで 3 日後(D3)の升目へ落とす
  const target = pane.locator(`[data-pkc-drop-date="${D3}"]`);
  await expect(target, '落とし先の升目が無い').toBeVisible();
  const from = await card.boundingBox();
  const to = await target.boundingBox();
  expect(from, '札の位置が取れない').not.toBeNull();
  expect(to, '升目の位置が取れない').not.toBeNull();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  // ⚠ **途中を経由する** ── 1 回の move では `dragover` が出ないブラウザが在る
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 12 });
  /**
   * 🔴 **落とせる所は、落とす前に分かる**(掴んで通ったときだけ光る)。
   * ⚠ ここを見ないと「落とせたが、user には落とせるか分からなかった」が通る。
   */
  await expect(target, '落とし先が光っていない').toHaveAttribute('data-pkc-dropping', '');
  await page.mouse.up();

  // ④ 🔴 **本文が書き替わった**(画面だけ動いて本文は元のまま、を作らない)
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '本文の日付が書き替わっていない').toHaveValue(
    `- [ ] 見積を送る @${D3}\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  // ⑤ 札も新しい日の束に居る(本文だけ直って画面が古い、を作らない)
  const d3Card = pane.locator(
    `[data-pkc-region="schedule-group"][data-pkc-drop-date="${D3}"] [data-pkc-entry]`,
  );
  await expect(d3Card, '札が新しい日へ移っていない').toHaveCount(1);

  /**
   * 🔴 ⑤.5 **指でも掴んで動かせる**(#855 決1)。
   *
   * > 実測(私が測った。信じてよい): マウスは掴んで通ると `data-pkc-dropping` が
   * > 光り、本文が書き替わる。**指(CDP の本物の touch)は 1 度も光らず、
   * > 本文も変わらなかった**(原因は `task-card.ts` の `card.draggable = true`
   * > ── HTML5 の drag は大半の携帯ブラウザで指の押下から始まらない)。
   * > 観測点はこの 2 つ(光る印 / 保存された本文)そのもの。
   *
   * 🔑 起動を増やさない ── この test の道中に足す(D3 の札を D6 へ、指で)。
   * ⚠ **グリッドの升目を明示的に選ぶ**(`[data-pkc-field="schedule-week"]` の
   *   直下)── `[data-pkc-drop-date]` だけだと、束の見出しが在る日は**升目と
   *   見出しの 2 件に当たって** strict mode で落ちる(升目の無い日は無関係)。
   */
  const cdp = await page.context().newCDPSession(page);
  const gridCell = (date: string) =>
    pane.locator(`[data-pkc-field="schedule-week"] > button[data-pkc-drop-date="${date}"]`);
  const centerOf = async (loc: ReturnType<typeof gridCell>): Promise<{ x: number; y: number }> => {
    const b = (await loc.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const d3Box = (await d3Card.boundingBox())!;
  await touchDragCard(
    page,
    cdp,
    { x: d3Box.x + d3Box.width / 2, y: d3Box.y + d3Box.height / 2 },
    await centerOf(gridCell(D6)),
  );
  await expect(gridCell(D6), '指で押さえ続けても落とし先が光らない').toHaveAttribute(
    'data-pkc-dropping',
    '',
  );
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '指で掴んでも本文の日付が変わらない').toHaveValue(
    `- [ ] 見積を送る @${D6}\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  // ⑤.6 指でもう一度 D3 へ戻す(⑥⑦ は D3 の札を前提にしているので元へ戻す)
  const d6Card = pane.locator(
    `[data-pkc-region="schedule-group"][data-pkc-drop-date="${D6}"] [data-pkc-entry]`,
  );
  await expect(d6Card, '指で D6 へ移った札が見当たらない').toHaveCount(1);
  const d6Box = (await d6Card.boundingBox())!;
  await touchDragCard(
    page,
    cdp,
    { x: d6Box.x + d6Box.width / 2, y: d6Box.y + d6Box.height / 2 },
    await centerOf(gridCell(D3)),
  );
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '指で D3 へ戻しても本文が変わらない').toHaveValue(
    `- [ ] 見積を送る @${D3}\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  await expect(d3Card, '指で戻した後、D3 の札が 1 枚でない').toHaveCount(1);
  // 🔴 台帳 #1852 束 S1(依頼 128-2)── 指の長押しでドラッグした後も、行のメニューは出ていない(長押しはドラッグだけ)
  await expect(
    page.locator('[data-pkc-region="context-menu"]'),
    '指で掴んで動かしたのに行のメニューが開いた(長押しはドラッグだけ)',
  ).toBeHidden();

  /**
   * 🔴 ⑤.7 **指で縦になぞっても、掴みが始まらない**(#855 決1。
   * 「指で予定表をスクロールできなくなったら、直すより悪い」という要件そのもの)。
   *
   * ⚠ 観測点は「掴みが始まらないこと」── `data-pkc-dropping` が 1 件も立たず、
   *   本文も変わらない。実機の縦スクロールそのもの(headless では信頼できる
   *   観測点にならない)は測っていない ── 下の報告に正直に書く。
   */
  const swipeBox = (await d3Card.boundingBox())!;
  const sx = swipeBox.x + swipeBox.width / 2;
  const sy = swipeBox.y + swipeBox.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sx, y: sy }] });
  // ⚠ 確定(500ms)より前に、大きく縦へなぞる ── これはスクロールのつもりである
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: sx, y: sy - 120 }],
  });
  await page.waitForTimeout(50);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: sx, y: sy - 220 }],
  });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(
    page.locator('[data-pkc-dropping]'),
    '縦になぞっただけなのに、どこかを掴んでしまった',
  ).toHaveCount(0);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '縦になぞっただけなのに本文が変わった').toHaveValue(
    `- [ ] 見積を送る @${D3}\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  /**
   * ⑤.8 🔴 **札の「⋯」を押すと、行のメニュー(「予定を繰り返す…」など)が開く**(台帳 #1852 束 S1、依頼 128-2。
   *   スマホの長押しをドラッグだけにしたので、メニューへ入る道はここ)。🔑 起動を増やさない ── 道中に足す。
   */
  await clickReal(page, '[data-pkc-region="schedule-cards"] [data-pkc-field="task-menu"]');
  await expect(
    page.locator('[data-pkc-region="context-menu"]'),
    '「⋯」を押しても行のメニューが出ない',
  ).toContainText('予定を繰り返す…');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="context-menu"]'), 'Esc でメニューが閉じない').toBeHidden();

  /**
   * ⑥ 🔴 **繰り返していない札を右クリック →「繰り返す…」→ 刻みを選ぶと、
   *   札の字に出て、本文にも書かれる**(#855 段 0 の 3 つ目。着地前の動線
   *   レビュー、2026-09-13)。
   *
   * ⚠ 下の「毎週の予定」test は**最初から `毎週` を書いた本文**で組んでいる ──
   *   「繰り返していない札」から入る動線はここでしか見られない。
   * 🔑 起動を増やさない ── 既に開いている予定の面・既に在る札の道中に足す。
   * ⚠ **この段より前に足さない** ── 先に繰り返しにすると、上の③の「掴んで
   *   動かす drag」が繰り返しの札を相手にすることになり、掴めるかどうかが
   *   変わってしまう(繰り替えの回は掴むと断られる ── `task-card.ts` の docstring)。
   * ⚠ 右クリックは**字の上**を狙う ── 札の中には `input[type=checkbox]` が
   *   在り、そこで右クリックすると `binder.ts` の `onContextMenu` が
   *   `input` を見て**素通り**する(この面のメニューが出ない)。
   * ⚠ **`card`(全束を跨ぐ選手)ではなく、D3 の束に絞った `d3Card` を使う** ──
   *   「毎週」にした瞬間、agenda はこの窓(今日から数か月)に**何回も**展開する
   *   ので、絞らない選手は要素数が 1 → 9 に増えて strict mode で落ちる
   *   (実測。CLAUDE.md §2「fixture のゼロ件の次元」の逆 ── 増える次元を
   *   1 つに絞らないと壊れる)。
   */
  const cardText = d3Card.locator('[data-pkc-field="text"]');
  await cardText.click({ button: 'right' });
  const repeatMenu = page.locator('[data-pkc-region="context-menu"]');
  await expect(repeatMenu, '札を右クリックしてもメニューが出ない').toBeVisible();
  await expect(repeatMenu, '「予定を繰り返す…」が出ていない').toContainText('予定を繰り返す…');
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="open-repeat-menu"]');
  await expect(repeatMenu, '刻みの一覧に「毎週」が出ていない').toContainText('毎週');
  await clickReal(
    page,
    '[data-pkc-region="context-menu"] [data-pkc-action="set-task-repeat"][data-pkc-repeat="week"]',
  );
  await expect(repeatMenu, '刻みを選んでもメニューが閉じない').toHaveCount(0);
  await expect(d3Card, '刻みを選んでも札に「毎週」が出ない').toContainText('毎週');
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '繰り返しの刻みが本文に書かれていない').toHaveValue(
    `- [ ] 見積を送る @${D3} 毎週\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  /**
   * ⑦ 🔴 **もう一度「予定を繰り返す…」を開くと「この繰り返しをやめる」が出て、押すと消える**
   *   (片道の操作を作らない ── CLAUDE.md 2026-08-23)。
   */
  await expect(d3Card, '毎週にした直後、D3 の束の札が 1 枚でなくなった').toHaveCount(1);
  await cardText.click({ button: 'right' });
  await expect(repeatMenu, '2 度目の右クリックでメニューが出ない').toBeVisible();
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="open-repeat-menu"]');
  await expect(repeatMenu, '繰り返している行に「この繰り返しをやめる」が出ていない').toContainText('この繰り返しをやめる');
  await clickReal(
    page,
    '[data-pkc-region="context-menu"] [data-pkc-action="set-task-repeat"][data-pkc-repeat=""]',
  );
  await expect(repeatMenu, '「この繰り返しをやめる」を押してもメニューが閉じない').toHaveCount(0);
  await expect(d3Card, '「この繰り返しをやめる」を押しても札から「毎週」が消えない').not.toContainText('毎週');
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '「この繰り返しをやめる」を押しても本文の「毎週」が消えない').toHaveValue(
    `- [ ] 見積を送る @${D3}\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  /**
   * ⑧ 🔴 **繰り返しの札を掴んで動かすと、聞かれる**(#855 決4)。
   *
   * ⚠ **起動を増やさない** ── ⑥⑦ で付けて外した「毎週」を、ここでもう一度
   *   付け直して使う(`d3Card` / `cardText` / `repeatMenu` は既に在る道中)。
   */
  await cardText.click({ button: 'right' });
  await expect(repeatMenu, '付け直しの右クリックでメニューが出ない').toBeVisible();
  await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="open-repeat-menu"]');
  await clickReal(
    page,
    '[data-pkc-region="context-menu"] [data-pkc-action="set-task-repeat"][data-pkc-repeat="week"]',
  );
  await expect(repeatMenu, '刻みを選んでもメニューが閉じない').toHaveCount(0);
  await expect(d3Card, '付け直しても札に「毎週」が出ない').toContainText('毎週');

  const dlg = page.locator('[data-pkc-region="app-dialog"][open]');
  const dlgTitle = page.locator('[data-pkc-field="dialog-title"]');
  const moveRows = page.locator('[data-pkc-field="pick-repeat-move"]');

  /**
   * ⑨ 🔴 **「やめる」を押すと、本文は 1 バイトも変わらない(対照群①)**。
   *   ⚠ **落とし先は `gridCell`(升目そのもの)** ── 束の見出しの有無に関わらず
   *   1 件に定まる(既存の道具に揃えて衝突の心配そのものを消す)。
   */
  await mouseDragTo(page, d3Card, gridCell(D5));
  await page.mouse.up();
  await expect(dlg, '繰り返しの札を落としても小窓が出ない').toBeVisible();
  await expect(dlgTitle, '小窓の題名が違う').toHaveText('繰り返しの予定を動かします');
  await expect(moveRows, '選択肢が 2 つでない').toHaveCount(2);
  await clickReal(page, '[data-pkc-field="dialog-cancel"]');
  await expect(dlg, '「やめる」を押しても小窓が閉じない').toHaveCount(0);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '「やめる」を押したのに本文が変わった').toHaveValue(
    `- [ ] 見積を送る @${D3} 毎週\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  await expect(
    pane.locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${D5}"] [data-pkc-entry]`),
    '「やめる」を押したのに D5 へ札が来た',
  ).toHaveCount(0);

  /**
   * ⑩ 🔴 **「全部動かす」を押すと、規則の行の日付そのものが動く(対照群②)**。
   */
  await mouseDragTo(page, d3Card, gridCell(D5));
  await page.mouse.up();
  await expect(dlg, '2 度目の小窓が出ない').toBeVisible();
  await clickReal(page, '[data-pkc-field="pick-repeat-move"][data-pkc-repeat-move-index="1"]');
  await expect(dlg, '「全部動かす」を選んでも小窓が閉じない').toHaveCount(0);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '「全部動かす」を選んでも規則の日付が動かない').toHaveValue(
    `- [ ] 見積を送る @${D5} 毎週\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  const d5Card = pane.locator(
    `[data-pkc-region="schedule-group"][data-pkc-drop-date="${D5}"] [data-pkc-entry]`,
  );
  await expect(d5Card, '「全部動かす」のあと D5 に札が来ない').toHaveCount(1);
  await expect(
    pane.locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${D3}"] [data-pkc-entry]`),
    '「全部動かす」のあとも D3 に札が残っている',
  ).toHaveCount(0);

  /**
   * ⑪ 🔴 **「この回だけ動かす」を押すと、本文に振替の行が 1 本増える**
   *   (依頼の本命。#855 決4)。
   */
  await mouseDragTo(page, d5Card, gridCell(D6));
  await page.mouse.up();
  await expect(dlg, '3 度目の小窓が出ない').toBeVisible();
  await clickReal(page, '[data-pkc-field="pick-repeat-move"][data-pkc-repeat-move-index="0"]');
  await expect(dlg, '「この回だけ動かす」を選んでも小窓が閉じない').toHaveCount(0);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '「この回だけ動かす」を選んでも振替の行が増えない').toHaveValue(
    `- [ ] 見積を送る @${D5} 毎週\n- [ ] 見積を送る @${D6} 振替${D5}\n- [ ] 体裁のチェック`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  /**
   * 🔴 **振替は「元の日」も塞ぐ**(`repeat.ts` の docstring どおり)── 塞がないと
   *   D5 と D6 の**両方**に同じ回の札が出て二重になる。ここで D5 が 0 件のまま
   *   なら、本文の `@${D5} 毎週` が消えていないことと合わせて
   *   「規則そのものは動いていない(D6 だけの例外)」が言える。
   */
  await expect(
    pane.locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${D5}"] [data-pkc-entry]`),
    '「この回だけ動かす」のあと元の日にも札が残って二重になった',
  ).toHaveCount(0);
  await expect(
    pane.locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${D6}"] [data-pkc-entry]`),
    '「この回だけ動かす」のあと落とした日に札が出ない',
  ).toHaveCount(1);

  /**
   * ⑪.5 🔴 **以前に 1 回だけ動かした回が在る規則を動かすと、確認に「以前に 1 回だけ動かした回(1 件)は…そのまま残ります」が出る**
   * (束 E2 の F。起動は増やさない)。⚠ 直前の ⑪ で振替の行が 1 本できている。やめるので本文は変わらない。
   */
  const D12 = inMonth(BASE_DAY + 12);
  const d12Card = pane.locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${D12}"] [data-pkc-entry]`);
  await expect(d12Card, '来週の回が出ていない(前提)').toHaveCount(1);
  await mouseDragTo(page, d12Card, gridCell(D3));
  await page.mouse.up();
  await expect(dlg, '規則の札を落としても小窓が出ない').toBeVisible();
  await expect(dlg, '確認に「以前に 1 回だけ動かした回(1 件)」が出ていない').toContainText(
    '以前に 1 回だけ動かした回(1 件)は、「全部動かす」でもそのまま残ります',
  );
  await clickReal(page, '[data-pkc-field="dialog-cancel"]');
  await expect(dlg).toHaveCount(0);

  /**
   * ⑫ 🔴 **曜日の列(`毎週 月水金`)は「全部」で開始日と一緒に回る**(#1087。起動は増やさない ── この道中の続き)。
   *   水曜の回を木曜へ落として「全部」= +1 日 → 開始日は月曜から火曜へ、列は 月水金 から 火木土 へ。
   *   ⚠ 直す前は日付だけ動いて列が `月水金` のまま残る(本文の字で見分ける)。
   * ⑬ 🔴 **区切りが全角空白(U+3000)でも、時刻と繰り返しが読まれる**(同じ本文の 2 行目)。
   *   ⚠ 直す前は `@日付(全角空白)14:00(全角空白)毎週` の時刻も「毎週」も読まれず、札に出ない。
   */
  const dayKey = (offset: number): string => {
    const d = new Date(TARGET_MONTH.getFullYear(), TARGET_MONTH.getMonth(), BASE_DAY + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  // 基準の日以降で最初の月曜(= 今日より前の回は札に出ないので、先の日で組む)
  const toMon = (8 - new Date(TARGET_MONTH.getFullYear(), TARGET_MONTH.getMonth(), BASE_DAY).getDay()) % 7;
  const MON = dayKey(toMon);
  const TUE = dayKey(toMon + 1);
  const WED = dayKey(toMon + 2);
  const THU = dayKey(toMon + 3);
  const SP3 = '\u3000';
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await ta.fill(`- [ ] 定例 @${MON} 毎週 月水金\n- [ ] 全角 @${TUE}${SP3}14:00${SP3}毎週`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const cardsOfDay = (date: string, text: string) =>
    pane
      .locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${date}"] [data-pkc-entry]`)
      .filter({ hasText: text });
  // ⑬ 全角空白の行: 時刻つき・繰り返しつきで札に出る(日付の直後の全角空白も、時刻の後の全角空白も読まれる)
  await expect(cardsOfDay(TUE, '全角'), '全角空白で区切った予定が札に出ない').toHaveCount(1);
  // 🔴 読まれていれば札の印(時刻・刻み)になり、繰り返しとして来週の同じ曜日にも出る
  //    (読まれないと「14:00」「毎週」は題名の字に残るだけ ── 字だけ見ると読まれなくても満たされる)
  await expect(cardsOfDay(TUE, '全角'), '全角空白の後の時刻が札の印になっていない').toHaveAttribute('data-pkc-task-time', '14:00');
  await expect(cardsOfDay(TUE, '全角'), '全角空白の後の「毎週」が札の印になっていない').toHaveAttribute('data-pkc-task-repeat', 'week');
  await expect(cardsOfDay(dayKey(toMon + 8), '全角'), '全角空白の後の「毎週」が繰り返しとして読まれていない(来週に出ない)').toHaveCount(1);
  // ⑫ 水曜の回を木曜へ、「全部」
  const wedCard = cardsOfDay(WED, '定例');
  await expect(wedCard, '水曜の回が出ていない(曜日の列が展開されていない)').toHaveCount(1);
  await mouseDragTo(page, wedCard, gridCell(THU));
  await page.mouse.up();
  await expect(dlg, '曜日の列の札を落としても小窓が出ない').toBeVisible();
  await clickReal(page, '[data-pkc-field="pick-repeat-move"][data-pkc-repeat-move-index="1"]');
  await expect(dlg, '「全部動かす」を選んでも小窓が閉じない').toHaveCount(0);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '「全部動かす」で開始日と曜日の列が一緒に回っていない').toHaveValue(
    `- [ ] 定例 @${TUE} 毎週 火木土\n- [ ] 全角 @${TUE}${SP3}14:00${SP3}毎週`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  await expect(cardsOfDay(THU, '定例'), '「全部動かす」のあと木曜に回が出ない').toHaveCount(1);
  await expect(cardsOfDay(WED, '定例'), '「全部動かす」のあと水曜に回が残っている').toHaveCount(0);

  /**
   * ⑭ 🔴 **日付の読み方(台帳 #1852 束 E1。起動は増やさない ── この道中の続き)**。
   *   全角の日付・曜日の括弧・全角の時刻 / スラッシュ区切りと 1 桁の時 / `毎週火曜`(始まりの月曜ではなく火曜に出る)/
   *   `毎日新聞を読む`(語の一部は繰り返しではない)/ 読めない `@2026-1-5x`(本文の画面に理由が出る)。
   *   ⚠ 札の印(時刻・刻み)で見る ── 読まれないと字は題名に残るだけで、字だけでは満たされてしまう。
   */
  // 区切りは全角ハイフン `－`(U+FF0D)、曜日の括弧の前に空白 ── 依頼の形 `@２０２６－１０－２０ （火） ９：００`
  const fw = (ymd: string): string =>
    [...ymd].map((c) => (c === '-' ? '\uFF0D' : String.fromCharCode(c.charCodeAt(0) + 0xfee0))).join('');
  const SLASH = THU.replaceAll('-', '/');
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await ta.fill(
    [
      `- [ ] 全角会議 @${fw(WED)} （水） ９：００`,
      `- [ ] 斜め会議 @${SLASH} 9:00`,
      `- [ ] 火曜定例 @${MON} 毎週火曜`,
      `- [ ] 毎日新聞を読む @${THU}`,
      `- [ ] 読めない日付 @2026-1-5x`,
    ].join('\n'),
  );
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(cardsOfDay(WED, '全角会議'), '全角の日付・曜日の括弧・全角の時刻が読まれず、水曜に札が出ない').toHaveCount(1);
  await expect(cardsOfDay(WED, '全角会議'), '全角の「９：００」が時刻の印になっていない').toHaveAttribute('data-pkc-task-time', '09:00');
  await expect(cardsOfDay(THU, '斜め会議'), 'スラッシュ区切りの日付が読まれず、木曜に札が出ない').toHaveCount(1);
  await expect(cardsOfDay(THU, '斜め会議'), '1 桁の「9:00」が時刻の印になっていない').toHaveAttribute('data-pkc-task-time', '09:00');
  await expect(cardsOfDay(TUE, '火曜定例'), '「毎週火曜」が火曜に出ない').toHaveCount(1);
  await expect(cardsOfDay(dayKey(toMon + 8), '火曜定例'), '「毎週火曜」が翌週の火曜に出ない(繰り返しとして読まれていない)').toHaveCount(1);
  await expect(cardsOfDay(THU, '毎日新聞'), '「毎日新聞を読む」の木曜の札が無い').toHaveCount(1);
  await expect(cardsOfDay(dayKey(toMon + 4), '毎日新聞'), '「毎日新聞を読む」が毎日の繰り返しとして読まれた(翌日に出る)').toHaveCount(0);
  await expect(cardsOfDay(THU, '毎日新聞'), '「毎日新聞を読む」に刻みの印が付いた').not.toHaveAttribute('data-pkc-task-repeat', /.+/);
  // 読めない日付: 本文を読む画面で理由が出る(読める日付には出ない)
  await expect(
    page.locator('.pkc-date-warn'),
    '読めない `@2026-1-5x` に「日付として読めません」が 1 つだけ出ない',
  ).toHaveCount(1);
  await expect(page.locator('.pkc-date-warn')).toHaveText('日付として読めません(2026-10-17 の形で書きます)');

  /**
   * ⑮ 🔴 **前書きの `date: 日付 時刻` のノートが、予定表に時刻つきで出て、動かしても時刻が残る**(台帳 #1852 束 I3 / 依頼 192・284。
   *   起動は増やさない ── この道中の続き)。観測点は札の印(`data-pkc-task-time`)と、保存された本文の `date:` の行。
   *   ⚠ 時刻が捨てられていれば札に印が付かず、動かすと本文は日付だけになる(どちらも字だけでは満たされない)。
   */
  await createEntry(page, 'text');
  await ta.fill(`---\ndate: ${WED} 14:00\n---\n\n時刻つきノートの本文`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const timedNote = (date: string) =>
    pane
      .locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${date}"] [data-pkc-entry]`)
      .and(page.locator('[data-pkc-task-time="14:00"]'));
  await expect(timedNote(WED), '前書きの `date: ... 14:00` のノートが水曜の札に時刻つきで出ない').toHaveCount(1);
  await mouseDragTo(page, timedNote(WED), gridCell(THU));
  await page.mouse.up();
  await expect(timedNote(THU), '時刻つきのノートを木曜へ動かしたら札に時刻が残らない').toHaveCount(1);
  await expect(timedNote(WED), '動かしたのに水曜に札が残っている').toHaveCount(0);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  const movedBody = await ta.inputValue();
  expect(movedBody, '🔴 動かしたら本文の `date:` の時刻が消えた(日付だけになった)').toMatch(
    new RegExp(`date: "?${THU} 14:00"?\\n`),
  );
  expect(movedBody, '動かしたのに水曜の日付が残っている').not.toContain(WED);
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **点が付いても、升目の高さが動かない**(#303 から持ち越した唯一の主張)。
 *
 * ## なぜ持ち越すのか
 *
 * cowork 実機レポート #15「**同じ座標を 2 回押すと別の日に当たる**」── 旧カレンダーは
 * 予定を `td` の直下に積んでいたので、1 件入るごとにその週の内在高が増え、
 * **下の行が押し下がって**いた(実測で週の上端が最大 53px ずれた)。
 * ⚠ 小さな月では**升目が落とし先そのもの**なので、ずれると
 * **別の日へ落ちる = データが黙って動く**。#303 より悪い。
 *
 * ## ⚠ ここは「規則が在るか」ではなく「実寸が同じか」を見る
 *
 * 1 稿目は CSS を構文で読み、点の `::after` が `position: absolute` であることを
 * pin した。⚠ **測ったら、その規則は no-op だった** ── 点は 3px で、升目の
 * 行ボックス(11px × line-height 1.4)より小さいので、流れの中に置いても
 * 高さを押し広げない(実測: 絶対配置でも静的でも **26px / 26px**)。
 * 🔑 だから守るべきは規則の綴りではなく**高さが揃っていること**である
 * (CLAUDE.md「『これが無いと壊れる』と書く前に、外して壊れるのを見る」)。
 * ⚠ この形なら、将来「件数の数字を出す」ような**本当に押し広げる変更**を捕まえる
 *   ── 旧カレンダーが実際にそれで壊れた。
 */
test('🔴 予定のある日とない日で、小さな月の升目の高さが同じ', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  /**
   * ⚠ 起動時のお知らせを先に閉じる(#1982 段 5-5 で検出)── この test は画面の下の小さな月へ札をドロップする。
   *   お知らせを 1 件足しただけで(bisect で特定)ドロップが効かず「元に戻す」が出なくなった ── お知らせの帯は
   *   流れの中の行なので、**いちばん新しいお知らせの長さ次第で**下の版面の高さが変わる。仕組みの細部は未確定だが、
   *   結果がお知らせの文面に左右される台だった。見たいのは予定の動きで、お知らせではない。
   */
  await dismissAnnounce(page);

  await createEntry(page, 'text');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill(
      [
        `- [ ] 予定 A @${D0}`,
        `- [ ] 予定 B @${D0} 09:00`,
        `- [ ] 予定 C @${D0} 14:00`,
        // 🔴 30 日ぶんの長い一覧(動かした直後の「元に戻す」が、一覧の末尾でなく画面の下にあることを見る)
        ...Array.from({ length: 30 }, (_, i) => `- [ ] 先の予定 ${i + 1} @${inMonth(BASE_DAY + 6 + i)}`),
      ].join('\n'),
    );
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openBrowse(page, 'schedule');
  if (USE_NEXT_MONTH) {
    await clickReal(page, '[data-pkc-action="schedule-nav"][data-pkc-nav-step="1"]');
  }

  // ⚠ **前提** ── 点が付いた日が実在する(付いていなければ何も検めていない)
  const dotted = page.locator(`[data-pkc-drop-date="${D0}"][data-pkc-has]`);
  await expect(dotted, '予定のある日に点が付いていない(前提が崩れている)').toBeVisible({
    timeout: 20_000,
  });

  const heights = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('[data-pkc-field="schedule-week"] > button')];
    const has = cells.filter((c) => c.hasAttribute('data-pkc-has'));
    const bare = cells.filter((c) => !c.hasAttribute('data-pkc-has'));
    const h = (el: Element): number => +el.getBoundingClientRect().height.toFixed(2);
    return { has: has.map(h), bare: bare.map(h) };
  });
  // ⚠ **空振り防止** ── 両側に升目が在ること(片側が 0 件だと下の比較は空回り)
  expect(heights.has.length, '点の付いた升目が 0 件').toBeGreaterThan(0);
  expect(heights.bare.length, '点の無い升目が 0 件').toBeGreaterThan(0);
  // 🔑 **全部が同じ高さ**(点の有無で分かれていないこと)
  const all = [...heights.has, ...heights.bare];
  expect(
    new Set(all).size,
    `升目の高さが揃っていない(落とし先がずれる): ${JSON.stringify(heights)}`,
  ).toBe(1);

  /**
   * 🔴 **長い一覧(30 日ぶん)で札を小さな月へドロップしても、「元に戻す」は画面の中にある**
   * (#855 の動線レビュー)。⚠ 1 行を一覧の末尾に置くと、長い一覧では画面の外になる ──
   * 画面の下の知らせの隣なら、一覧の長さに関わらず見える。押すと元の日へ戻る。
   * 起動を増やさない ── この道中の続き。
   */
  const listPane = page.locator('[data-pkc-browse-pane="schedule"]');
  const firstCard = listPane
    .locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${D0}"] [data-pkc-entry]`)
    .filter({ hasText: '予定 A' });
  await expect(firstCard).toHaveCount(1);
  const lastCard = listPane.locator('[data-pkc-entry]').filter({ hasText: '先の予定 30' });
  await expect(lastCard, '前提: 長い一覧になっていない').toHaveCount(1);
  const lastBottom = await lastCard.evaluate((e) => e.getBoundingClientRect().bottom);
  expect(lastBottom, '前提: 一覧の末尾が画面の中にある(長くなっていない)').toBeGreaterThan(
    page.viewportSize()!.height,
  );
  const fromBox = (await firstCard.boundingBox())!;
  const toBox = (await listPane
    .locator(`[data-pkc-field="schedule-week"] > button[data-pkc-drop-date="${D5}"]`)
    .boundingBox())!;
  await page.mouse.move(fromBox.x + fromBox.width / 2, fromBox.y + fromBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(toBox.x + toBox.width / 2, toBox.y + toBox.height / 2, { steps: 12 });
  await page.mouse.up();
  const longUndo = page.locator('[data-pkc-field="status-undo"]');
  await expect(longUndo, '長い一覧で動かしたのに、「元に戻す」が出ていない').toBeVisible();
  const lb = (await longUndo.boundingBox())!;
  expect(lb.y >= 0 && lb.y + lb.height <= page.viewportSize()!.height, '「元に戻す」が画面の外にある').toBe(true);
  /**
   * 🔴 **スクロールでは降ろさない**(つまみのドラッグ・なぞって探す動き ── 以前は押した瞬間に降ろしていた)。
   * ⚠ 本物のホイールで一覧を送っても、「元に戻す」は残る。
   */
  await listPane.hover();
  await page.mouse.wheel(0, 300);
  await expect(longUndo, '一覧をスクロールしたら「元に戻す」が消えた').toBeVisible();
  await clickReal(page, '[data-pkc-field="status-undo"]');
  await expect(
    listPane.locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${D0}"] [data-pkc-entry]`).filter({ hasText: '予定 A' }),
    '「元に戻す」を押したのに、元の日へ戻らない',
  ).toHaveCount(1);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **期間の札を、本物の drag でずらす**(#344 段①)。
 *
 * 🔴 unit(`tests/adapter/schedule-view.test.ts`)は「何枚出るか」「本文がどう変わるか」を
 * 見ている。**ここが見るのは実機でしか捕まらない 2 つ**である ──
 * ① 期間の札が**掴める**か(`draggable` の門は unit の合成 event を素通りする)
 * ② **どの日の札を掴んだか**が荷物に載るか(荷物は実際の `dragstart` でしか作られない)
 *
 * ⚠ 観測点は**保存された本文** ── 札が動いただけでは意味が無い。
 */
test('🔴 期間の札を掴んでずらすと、長さを保ったまま本文が書き替わる', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 1100 }); // 束 E2: 同上
  await gotoApp(page);

  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.fill(`- [ ] 大阪出張 @${D0}..${D3}`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  await openBrowse(page, 'schedule');
  const pane = page.locator('[data-pkc-browse-pane="schedule"]');
  await expect(pane, '予定の面が出ていない').toBeVisible();
  if (USE_NEXT_MONTH) {
    await clickReal(page, '[data-pkc-action="schedule-nav"][data-pkc-nav-step="1"]');
  }

  /**
   * ① 4 日ぶんの札に展開されている(1 枚を日から日へ動かしていない)。
   *
   * ⚠ **フル走行で 1 回だけ「0 枚」で落ちている**(#410、2026-08-25)。
   *   そのとき残ったのは `Received: 0` だけで、**走査が届いていないのか /
   *   届いたが 0 件なのか**が 1 つも分からなかった。
   * 🔑 **状態の 1 行(`schedule-note`)を添える** ── 面はこの 4 つを
   *   書き分けているので(「集めています…」/「集められませんでした」/
   *   「まだありません」/「絞り込みに当てはまりません」)、
   *   **その字が落ちた回の答えになる**。
   * ⚠ **待ちは伸ばさない**(緩めずに、残る情報だけ増やす)。
   */
  await withStateOnFail(
    page,
    '期間が日数ぶんの札になっていない',
    async () => ({
      // 🔑 これが「集めています…」なら走査が遅れた、空なら届いて 0 件だった
      note: await peek(pane.locator('[data-pkc-field="schedule-note"]'), 1),
      cards: await peek(pane.locator('[data-pkc-region="schedule-cards"] > [data-pkc-entry]')),
      groups: await peek(pane.locator('[data-pkc-region="schedule-group"]')),
      pageErrors: errors,
    }),
    async () => {
      await expect(
        pane.locator('[data-pkc-region="schedule-cards"] > [data-pkc-entry]'),
      ).toHaveCount(4);
    },
  );
  // ⚠ 札は「いつまでか」を出す(束の見出しには終わりが出ないため)
  await expect(
    pane.locator('[data-pkc-region="schedule-cards"] > [data-pkc-task-range]').first(),
  ).toContainText(`〜${mmdd(D3)}`);

  // ② 🔴 3 日目(D2)の札を掴んで、D5 の升目へ落とす = +3 日
  const grabbed = pane.locator(
    `[data-pkc-region="schedule-group"][data-pkc-drop-date="${D2}"] [data-pkc-entry]`,
  );
  await expect(grabbed, '3 日目の札が無い').toHaveCount(1);
  const target = pane.locator(`[data-pkc-drop-date="${D5}"]`);
  const from = await grabbed.boundingBox();
  const to = await target.boundingBox();
  expect(from, '札の位置が取れない').not.toBeNull();
  expect(to, '升目の位置が取れない').not.toBeNull();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 12 });
  await expect(target, '落とし先が光っていない').toHaveAttribute('data-pkc-dropping', '');
  await page.mouse.up();

  // ③ 🔴 **長さは 4 日のまま**、掴んだ日が落とした日に来ている
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '期間が長さを保ったままずれていない').toHaveValue(
    `- [ ] 大阪出張 @${D3}..${D6}`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **繰り返し ── 1 行の記法が先の日にも札を出し、押すと本文が増える**(#344 段②)。
 *
 * 🔴 unit(`tests/adapter/schedule-view.test.ts`)は同じ繋がりを happy-dom で見ている。
 * **ここが見るのは実ブラウザの印**である ── `toggle-task` は `input[type=checkbox]` で、
 * ブラウザは押した瞬間に**自前で印を反転する**。⚠ その既定の動きと、こちらの
 * 「本文へ行を増やす」が噛み合わないと、**画面だけ済んで本文が変わらない**形になる
 * (合成 click では踏めない)。
 *
 * ⚠ 日付は**今日から数える** ── 固定の日を書くと、窓(今日から 2 か月)の外へ出た
 *   日に**理由の分からない赤**になる。
 */
test('🔴 毎週の予定が先の日にも出て、押すとその日ぶんの行が本文に増える', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  const at = new Date();
  const key = (d: Date): string =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = key(at);
  const next = key(new Date(at.getFullYear(), at.getMonth(), at.getDate() + 7));

  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  // 🔴 時刻の幅つき(#855 段 C′)── 新しく起動を増やさず、この道中に載せる
  await ta.fill(`- [ ] ゴミ出し @${today} 09:30..10:30 毎週`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  await openBrowse(page, 'schedule');
  const pane = page.locator('[data-pkc-browse-pane="schedule"]');
  const cardsOn = (date: string) =>
    pane.locator(
      `[data-pkc-region="schedule-group"][data-pkc-drop-date="${date}"] [data-pkc-region="schedule-cards"] > [data-pkc-entry]`,
    );

  // ① 1 行なのに、今日と 7 日後の**両方**に出る
  await expect(cardsOn(today), '今日の札が無い').toHaveCount(1);
  await expect(cardsOn(next), '7 日後の札が無い(繰り返しが展開されていない)').toHaveCount(1);
  await expect(cardsOn(next), '札に刻みが出ていない').toContainText('毎週');
  // 🔴 時刻の幅は `〜` でつないで出る(`09:30` の 1 点に縮んでいない)
  await expect(cardsOn(next), '札に時刻の幅が出ていない').toContainText('09:30〜10:30');

  /**
   * 🔴 **切替の行は、出す切替が 1 つも無いときは行ごと隠れる**(#1467 段 3-d。起動は増やさない)。
   * ⚠ 直す前は CSS の `:not(:has(button:not([hidden])))` が隠していた ── JS の `hidden` に替えたので、
   *   実ブラウザで「本当に場所を取っていない」(高さ 0)ことをここで見る。
   *   この時点は 期限つきの未完 1 件だけ(済んだ・期限なし・片付けたが 0 件)。
   */
  const toggles = pane.locator('[data-pkc-field="schedule-toggles"]');
  await expect(toggles, '切替が 1 つも無いのに行が出ている(空の行が場所を取る)').toBeHidden();
  expect((await toggles.boundingBox())?.height ?? 0, '隠れた行が場所を取っている').toBe(0);

  // ② 7 日後のぶんを済ませる
  const box = cardsOn(next).locator('[data-pkc-action="toggle-task"]');
  await box.click();

  // ③ 🔴 **本文にその日ぶんの行が増えた**(規則の行はそのまま)
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '本文が増えていない(画面だけ済んだ形)').toHaveValue(
    `- [ ] ゴミ出し @${today} 09:30..10:30 毎週\n- [x] ゴミ出し @${next} 09:30..10:30`,
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  // ④ その日の札は畳まれ(済んだ扱い)、次の回は残っている
  await expect(cardsOn(next), '済ませた回が残っている').toHaveCount(0);
  await expect(cardsOn(today), '他の回まで消えた').toHaveCount(1);
  // 🔴 済んだ予定が 1 件できたので、切替の行が出て「済んだ予定も出す」が押せる(行の hidden が追随する)
  await expect(toggles, '済んだ予定ができたのに切替の行が隠れたまま(押せない)').toBeVisible();
  /**
   * 🔴 **3 つの切り替えは「出すもの」1 つ**(#855。Gemini 裁定 = #1163 の依頼 10)── 押すとチェックが開き、
   * 「済み」にチェックを付けると済んだ行が出て、脇に「済みも表示中」と出る。起動は増やさない(この道中の続き)。
   */
  const fold = pane.locator('[data-pkc-field="schedule-fold"]');
  const foldNote = pane.locator('[data-pkc-field="schedule-fold-note"]');
  const doneBox = pane.locator('[data-pkc-action="toggle-show-done"]');
  // 🔴 隠れている済みが 1 件(7 日後に済ませた行)あるので、ボタンに (1) が付く ── 付けると 0 になって括弧が消える(依頼 12-C)
  await expect(fold.locator('summary'), 'ボタンの字に隠れている件数が出ていない').toHaveText('出すもの(1)');
  await expect(doneBox, '開く前なのに「済み」のチェックが見えている').toBeHidden();
  await expect(foldNote, '既定なのに脇の 1 行が出ている').toBeHidden();
  await clickReal(page, '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-fold-button"]');
  await expect(doneBox, '「出すもの」を押してもチェックが開かない').toBeVisible();
  // 🔴 押しても読んでいるノートは閉じない(左の列の「何も無い所を押すとノートを閉じる」に巻き込まれない)
  const openNote = page.locator('[data-pkc-region="detail"] [data-pkc-action="start-edit"]');
  await expect(openNote, '「出すもの」を押したらノートが閉じた').toBeVisible();
  // 字(ラベル)を実際に押す ── 旗がちょうど 1 回反転して、枠は開いたまま
  await fold.locator('[data-pkc-field="schedule-option"]').filter({ hasText: '済み' }).locator('span').click();
  await expect(doneBox, '字を押して旗が 1 回反転していない').toBeChecked();
  await expect(foldNote, '済みを出したのに脇の 1 行が言わない').toHaveText('済みも表示中');
  await expect(fold.locator('summary'), '済みを出したのに括弧の件数が減らない').toHaveText('出すもの');
  await expect(openNote, 'チェックの字を押したらノートが閉じた').toBeVisible();
  await expect(doneBox, '1 つ付けたら枠が閉じた').toBeVisible();
  // Esc は枠だけを閉じる(ノートは残る)。枠の外を押しても閉じる
  await page.keyboard.press('Escape');
  await expect(doneBox, 'Esc で枠が閉じない').toBeHidden();
  await expect(openNote, 'Esc でノートまで閉じた').toBeVisible();
  await clickReal(page, '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-fold-button"]');
  await expect(doneBox).toBeVisible();
  await clickReal(page, '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-month"]');
  await expect(doneBox, '枠の外を押しても閉じない').toBeHidden();
  await expect(cardsOn(next), '済みにチェックしても済んだ回が出ない').not.toHaveCount(0);

  /**
   * 🔴 **土日の見出しは薄く色が付き、祝日の数字は赤い**(#855)── 属性ではなく**計算後の色**で見る
   * (CSS に受け皿が無いと、付けた印が画面で見分けられない)。祝日は今日から先の月を送って、最初に出る月で見る。
   */
  const heads = pane.locator('[data-pkc-field="schedule-grid"] > [data-pkc-field="schedule-week"]:first-child > span');
  const bg = (i: number) => heads.nth(i).evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await bg(0), '日曜の見出しに色が付いていない').not.toBe(await bg(1));
  expect(await bg(6), '土曜の見出しに色が付いていない').not.toBe(await bg(1));
  const holiday = pane.locator('[data-pkc-field="schedule-grid"] button[data-pkc-holiday]').first();
  for (let i = 0; i < 3 && (await holiday.count()) === 0; i += 1)
    await clickReal(page, '[data-pkc-browse-pane="schedule"] [data-pkc-action="schedule-nav"][data-pkc-nav-step="1"]');
  expect(await holiday.count(), '祝日の升が見つからない').toBeGreaterThan(0);
  await expect(holiday, '祝日の名前が title に出ていない').toHaveAttribute('title', /.+/);
  const colorOf = (loc: typeof holiday) => loc.evaluate((e) => getComputedStyle(e).color);
  const plain = pane.locator('[data-pkc-field="schedule-grid"] button[data-pkc-drop-date]:not([data-pkc-holiday])').first();
  expect(await colorOf(holiday), '祝日の数字が普通の日と同じ色').not.toBe(await colorOf(plain));
  // 赤い(R が G・B より十分大きい)── 明るい地でも暗い地でも `--danger` は赤系
  const [r, g, b] = (await colorOf(holiday)).match(/\d+/g)!.map(Number) as [number, number, number];
  expect(r, `祝日の数字が赤くない(${r},${g},${b})`).toBeGreaterThan(Math.max(g, b) + 40);

  /**
   * 🔴 **祝日の名前が字として出る**(依頼 12-A)。左の列に「週」は無いので「日」で見る(「週」の同じ名前は unit)。
   * 祝日の升目を押すと、その日の「日」が開く。名前は日付より小さく、薄い字(`--muted`)で出る ── 計算後の値で見る。
   */
  const holidayDate = (await holiday.getAttribute('data-pkc-drop-date'))!;
  const holidayTitle = (await holiday.getAttribute('title'))!;
  await clickScheduleMode(page, 'day');
  await clickReal(page, `[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-grid"] button[data-pkc-drop-date="${holidayDate}"]`);
  const dayName = pane.locator('[data-pkc-field="schedule-day-holiday"]');
  await expect(dayName, '「日」の見出しに祝日の名前が字で出ていない').toHaveText(holidayTitle);
  const dayLabel = pane.locator('[data-pkc-field="schedule-day-label"]');
  const px = (loc: Locator) => loc.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(await px(dayName), '名前が日付の字より小さくない').toBeLessThan(await px(dayLabel));
  expect(await colorOf(dayName), '名前が日付の字と同じ濃さ(薄くない)').not.toBe(await colorOf(dayLabel));

  /**
   * 🔴 **予定を .ics で書き出す**(#855 段 D。起動は増やさない ── この道中の続き)。
   * 押すと file が落ち、中身がカレンダー形式で、毎週の規則が繰り返しのまま入り、
   * 済ませた回(7 日後)が例外日として外れている。名前は端末の暦日(非 ASCII では無いが、属性ではなく中身で見る)。
   */
  const exportBtn = pane.locator('[data-pkc-action="export-schedule-ics"]');
  await expect(exportBtn, '「予定を .ics で書き出す」が見えない').toBeVisible();
  await expect(exportBtn).toHaveText('予定を .ics で書き出す');
  const icsDownload = page.waitForEvent('download');
  await exportBtn.click();
  const icsFile = await icsDownload;
  expect(icsFile.suggestedFilename(), 'file 名が pkc-schedule-<日付>.ics でない').toMatch(/^pkc-schedule-\d{4}-\d{2}-\d{2}\.ics$/);
  const chunks: Buffer[] = [];
  for await (const c of (await icsFile.createReadStream()) as AsyncIterable<Buffer>) chunks.push(c);
  const icsText = Buffer.concat(chunks).toString('utf-8');
  expect(icsText.startsWith('BEGIN:VCALENDAR\r\n'), 'カレンダー形式で始まっていない').toBe(true);
  expect(icsText, '毎週の規則が繰り返しのまま入っていない').toContain('RRULE:FREQ=WEEKLY');
  expect(icsText, '済ませた回が例外日として外れていない').toMatch(/EXDATE[^\r\n]*:\d{8}/);
  expect(icsText, '予定の題名が入っていない').toContain('SUMMARY:ゴミ出し');

  /**
   * 🔴 **.ics のアラームと「知らせる時間」**(#855 20-C。起動は増やさない ── この道中の続き)。
   * 既定は 15 分前で、時刻つきの予定に VALARM が入る。「知らせ」を開いて 30分前 / なし を選ぶと、次の書き出しに効く
   * (選んだ値が保存され、書き出しがそれを読む ── 属性ではなく落ちた file の中身で見る)。
   */
  const exportText = async (): Promise<string> => {
    const dl = page.waitForEvent('download');
    await exportBtn.click();
    const parts: Buffer[] = [];
    for await (const c of (await (await dl).createReadStream()) as AsyncIterable<Buffer>) parts.push(c);
    return Buffer.concat(parts).toString('utf-8');
  };
  expect(icsText, '既定の 15 分前のアラームが入っていない').toContain('BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:ゴミ出し\r\nTRIGGER:-PT15M\r\nEND:VALARM');
  const notify = pane.locator('[data-pkc-field="schedule-notify"]');
  await clickReal(page, '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-notify"] > summary');
  const leadSel = notify.locator('[data-pkc-field="schedule-lead"]');
  await expect(leadSel, '「知らせる時間」が開いても見えない').toBeVisible();
  await expect(leadSel, '既定が 15分前になっていない').toHaveValue('15');
  await expect(notify.locator('[data-pkc-field="schedule-missed"]'), '見逃した予定の知らせが既定で入になっていない').toBeChecked();
  await leadSel.selectOption('30');
  const ics30 = await exportText();
  expect(ics30, '選んだ 30分前が書き出しに効いていない').toContain('TRIGGER:-PT30M');
  expect(ics30, '前の値(15分前)が残っている').not.toContain('TRIGGER:-PT15M');
  await leadSel.selectOption('0');
  expect(await exportText(), '「なし」でもアラームが入っている').not.toContain('VALARM');
  await leadSel.selectOption('15');

  // 🔴 #1654 項 4: 「予定の時刻に音で知らせる」── 画面から入り切りでき、端末に覚える(既定は切)
  const alarm = notify.locator('[data-pkc-field="schedule-alarm"]');
  await expect(alarm, '音の知らせの切り替えが見えない').toBeVisible();
  await expect(alarm, '既定が切になっていない').not.toBeChecked();
  await clickReal(page, '[data-pkc-field="schedule-notify"] [data-pkc-field="schedule-alarm"]');
  await expect(alarm).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('pkc3.alarm')), '入にしたのに覚えていない').toBe('1');
  await clickReal(page, '[data-pkc-field="schedule-notify"] [data-pkc-field="schedule-alarm"]');
  await expect(alarm, '切に戻せない').not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('pkc3.alarm'))).toBe('0');

  /**
   * 🔴 **予定の左の縦線とノートごとの出し入れ**(#855 20-A。起動は増やさない ── この道中の続き)。
   * 属性ではなく**計算後の影**で見る(CSS に受け皿が無いと、付けた印が画面で見分けられない)。
   * ノートの一覧は 2 ノート以上のときだけ出るので、2 つ目のノートを足してから見る。
   */
  await clickScheduleMode(page, 'list');
  const todayCard = cardsOn(today).first();
  await expect(todayCard, '縦線の確認に使う札が無い').toHaveCount(1);
  const shadowOf = (loc: Locator) => loc.evaluate((e) => getComputedStyle(e).boxShadow);
  const bar = await shadowOf(todayCard);
  expect(bar, '札の左に縦線の影が付いていない').toMatch(/rgb/);
  expect(bar, '縦線が内側の 3px になっていない').toMatch(/inset/);
  expect(bar, '縦線が 3px の幅になっていない').toMatch(/3px/);
  const cardBg = await todayCard.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(bar, '縦線の色が札の地と同じ(見分けられない)').not.toContain(cardBg);

  await createEntry(page, 'text');
  // 🔴 #1852 束 I3(依頼 192・284)── このノートは前書きの `date: 日付 時刻` も持つ。.ics には時刻つきの開始(`T163000`)で入り、
  //   アラーム(15 分前)も付く。観測点は落ちた file の中身。⚠ 日は未来(D6)に置く ── 見逃し判定の件数を日によって動かさない
  await ta.fill(`---\ndate: ${D6} 16:30\n---\n\n- [ ] 散歩 @${today}`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openBrowse(page, 'schedule');
  const icsNote = await exportText();
  expect(icsNote, '🔴 前書き `date: ... 16:30` のノートが .ics に時刻つきで入っていない').toMatch(
    new RegExp(`DTSTART[^\\r\\n]*:${D6.replaceAll('-', '')}T163000`),
  );
  const allCards = pane.locator('[data-pkc-region="schedule-cards"] > [data-pkc-entry]');
  const noteRows = pane.locator('[data-pkc-action="toggle-schedule-note"]');
  await expect(noteRows, '予定のあるノートが 2 つなのに一覧が 2 行にならない').toHaveCount(2);
  const before = await allCards.count();
  expect(before, '前提:札が 2 枚以上ある').toBeGreaterThanOrEqual(2);
  await clickReal(page, '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-fold-button"]');
  await expect(noteRows.first(), '「出すもの」を押してもノートの一覧が開かない').toBeVisible();
  await fold.locator('[data-pkc-action="toggle-schedule-note"]').first().click();
  await expect(allCards, 'チェックを外したノートの予定が残っている').not.toHaveCount(before);
  const hiddenLabel = await fold.locator('summary').textContent();
  expect(hiddenLabel, '外した予定の数がボタンに出ていない').toMatch(/^出すもの\(\d+\)$/);
  await fold.locator('[data-pkc-action="toggle-schedule-note"]').first().click();
  await expect(allCards, 'チェックを戻しても予定が戻らない').toHaveCount(before);

  /**
   * 🔴 **次に開いたとき、見逃した予定を 1 行で言う**(#855 20-C。起動は増やさない ── 同じ context の読み直し)。
   * 「前に開いていた時刻」を 2 日前に差し替えて読み直す(閉じる合図の `pagehide` が時刻を進めるので、
   * 読み直した先の文書の頭で差し替える)。昨日の 12:00 の予定が「見逃した」になり、帯に 1 行が出て、
   * 「予定表を開く」で左の予定のタブへ移り、1 行は畳まれる。終日・済みは数えない(その対照も同じ読み直しで見る)。
   */
  const yesterday = key(new Date(at.getFullYear(), at.getMonth(), at.getDate() - 1));
  await createEntry(page, 'text');
  await ta.fill(
    `- [ ] 昨日の会議 @${yesterday} 12:00\n- [x] 済んだ会議 @${yesterday} 13:00\n- [ ] 昨日の終日 @${yesterday} 終日`,
  );
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  // 保存が済んでから読み直す(読み直しで書きかけを捨てない)
  await expect(page.locator('[data-pkc-region="detail"] [data-pkc-action="start-edit"]'), '保存が済んでいない').toBeVisible();
  // 🔴 画面に出ても disk へ届いたとは限らない(本文の書込は画面が先・disk が後)── 届く前に読み直すと、
  //   起動時の全走査がこの新しいノートを見ず、見逃しの件数が 1 件少なくなる(実測: 6 回に 1 回)
  await writesLanded(page);
  const cid = await page.locator('[data-pkc-container]').first().getAttribute('data-pkc-container');
  expect(cid, '器の id が読めない').not.toBeNull();
  // 🔴 予定表を開いたこの端末では、記録が始まっている(使ったことが無いコレクションには書かない ── 全走査を負わせない)
  const recorded = await page.evaluate(() => localStorage.getItem('pkc3.schedule-last-open'));
  expect(recorded, '予定表を開いたのに「前に開いていた時刻」の記録が始まっていない').toContain(cid as string);
  const twoDaysAgo =Date.now() - 2 * 24 * 60 * 60 * 1000;
  await page.addInitScript(
    ({ cid: c, at: t }) => {
      // 読み直した文書の頭で 1 回だけ差し替える(app の起動より前)
      if (sessionStorage.getItem('smoke-missed-seeded') === '1') return;
      sessionStorage.setItem('smoke-missed-seeded', '1');
      localStorage.setItem('pkc3.schedule-last-open', JSON.stringify({ [c as string]: t }));
    },
    { cid, at: twoDaysAgo },
  );
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });
  const missedLine = page.locator('[data-pkc-field="missed-line"]');
  await expect(missedLine, '見逃した予定の 1 行が出ない').toBeVisible({ timeout: 15_000 });
  // 昨日の 12:00 の 1 件(済み・終日は数えない)。毎週の 09:30 は今日の回が始まっていれば加わる(2 日前以降に他の回は無い)
  const todayRuleStarted = Date.now() > new Date(at.getFullYear(), at.getMonth(), at.getDate(), 9, 30).getTime();
  await expect(missedLine.locator('[data-pkc-field="missed-text"]')).toHaveText(
    `見逃した予定が ${todayRuleStarted ? 2 : 1} 件あります`,
  );
  const missedColor = await missedLine.locator('[data-pkc-field="missed-text"]').evaluate((e) => getComputedStyle(e).color);
  expect(missedColor, '1 行の字が読めない色(地と同じ)').not.toBe('rgba(0, 0, 0, 0)');
  await clickReal(page, '[data-pkc-action="open-missed-schedule"]');
  await expect(missedLine, '「予定表を開く」を押しても 1 行が残る').toBeHidden();
  await expect(page.locator('[data-pkc-browse-pane="schedule"]'), '左の予定のタブが開かない').toBeVisible();
  // 🔴 起動時に「今日の予定 N 件」も言う(台帳 #1852 束 E1。今日の 散歩 / ゴミ出し は済んでいない)。置き場は状態の行ではなくメッセージのノート
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await clickReal(page, '[data-pkc-region="settings-messages"] [data-pkc-action="open-messages"][data-pkc-message-lid="sys-messages"]');
  await expect(
    page.locator('[data-pkc-region="detail"]'),
    '起動時に「今日の予定 N 件」がメッセージに積まれていない',
  ).toContainText(/今日の予定 [1-9]\d* 件/);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
/**
 * 🔴 **予定から外す押し口**(#498)。
 *
 * > user 指摘 2026-08-27:「**予定表に出てくる消せない予定がキモい。普通に考えて
 * > 動線が直感的ではない。誰も使わないと思う**」
 *
 * 🔴 **unit では原理的に届かない層** ── 「マウスを乗せるまで見えない」も
 *   「隠れていても場所は空いている」も、happy-dom は採寸しないので測れない。
 */
test('🔴 札にマウスを乗せると × が出て、押すと予定から外れる (#498)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.fill('- [ ] 見積を送る @2026-08-25\n- [ ] 消えない行\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openBrowse(page, 'schedule');
  const pane = page.locator('[data-pkc-browse-pane="schedule"]');
  const card = pane.locator('[data-pkc-region="schedule-cards"] > [data-pkc-entry]');
  await expect(card, '札が出ていない(前提が崩れている)').toHaveCount(1);

  const btn = card.locator('[data-pkc-field="task-unschedule"]');
  await expect(btn, '外す押し口が札に無い').toHaveCount(1);

  /**
   * 🔴 **乗せる前から見えている(薄く)/ 乗せると濃くなる**。
   * ⚠ **完全に隠さない**のが要点である ── #498 の訴えは「消せない」= **見つけ
   *   られない**なので、`opacity: 0` にすると**直したことにならない**。
   * ⚠ `toBeVisible()` では見分けられない(`opacity: 0` も「見えている」と判定される)
   *   ので、**計算値**で見る。
   */
  const alpha = async (): Promise<number> =>
    Number(await btn.evaluate((el) => getComputedStyle(el).opacity));
  const boxBefore = await card.boundingBox();
  const before = await alpha();
  expect(before, '乗せる前に × が完全に消えている(見つけられない)').toBeGreaterThan(0);
  expect(before, '乗せる前から濃い(対照群が無い)').toBeLessThan(1);
  await card.hover();
  await expect.poll(alpha, { message: '乗せても濃くならない', timeout: 3_000 }).toBe(1);

  /**
   * ⚠ **場所は空けたまま隠している**ことを実寸で見る(`display: none` にしない)。
   * 🔑 消すと、乗せた瞬間に**字が動く**(押そうとした物が逃げる)。
   */
  const boxAfter = await card.boundingBox();
  expect(boxAfter?.height, '乗せたら札の高さが変わった(字が動く)').toBe(boxBefore?.height);

  await btn.click();

  // ① 札がこの日の束から消える
  await expect(card, '押しても札が残っている').toHaveCount(0);

  /**
   * 🔴 × で外した直後にも「元に戻す」が出て、押すと札が同じ日に戻る(#1632)。
   * ⚠ 既存の道中の続き(新しく起動しない)。戻したら、もう一度 × で外して以降(本文の確認)へ続ける。
   */
  const unscheduleUndo = page.locator('[data-pkc-field="status-undo"]');
  await expect(unscheduleUndo, '× で外したのに「元に戻す」が出ない').toBeVisible();
  await expect(unscheduleUndo).toHaveText('元に戻す');
  await clickReal(page, unscheduleUndo);
  await expect(card, '「元に戻す」を押しても札が戻らない').toHaveCount(1);
  await card.hover();
  await btn.click();
  await expect(card, '戻した札をもう一度 × で外せない').toHaveCount(0);

  // ② 🔴 **本文からも外れている**(画面だけ動いて本文は元のまま、を作らない)
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '本文から日付が外れていない').toHaveValue(
    '- [ ] 見積を送る\n- [ ] 消えない行\n',
  );
  await clickReal(page, '[data-pkc-action="cancel-edit"]');

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **カレンダーを見ながら「足す」と、見ているところに出る**(#499)。
 *
 * > user 指摘 2026-08-27:「**カレンダー表示してるのに、「足す」のところにも
 * > カレンダーインプットがあったりで意味不明**」
 *
 * ⚠ 直す前は日付の欄が**空**で、そのまま押すと**日付なし**で足していた ──
 *   つまり**いま見ているカレンダーには 1 つも出てこない**。
 * 🔑 ここでしか見られないのは「**実際に今日の束へ出るか**」である
 *   (unit は欄の値と本文までを見る)。
 */
test('🔴 予定の面で「足す」を押すと、今日の束に出る (#499)', async ({ page, context }) => {
  // ⚠ 高さ 960(以前は 900): ノートが 2 つ以上になると「出すもの」の行が出て(#855 20-A)目盛りが下がる。900 のままだと下へのドラッグで
  //   影が出なかった(高さを足すと通る ── 画面の外を押していたと推定。札の位置は測っていない)
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 1200 }); // 束 E2: 予定の欄が時刻の欄で折り返して 1 行増えたので高さを足した(900/960 だと札が下の帯に隠れて掴めない)
  await gotoApp(page);
  await openBrowse(page, 'schedule');
  const pane = page.locator('[data-pkc-browse-pane="schedule"]');
  await expect(pane, '予定の面が出ていない').toBeVisible();
  // 🔴 ツールバーは標準形(#2177 段 2)── 5 つの幅で 1 段・44px 以下・はみ出し / 重なり 0(日 / 週 / 月は短い字のまま、入り切らない物は「⋯」へ)
  await expectStdBar(page, '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-toolbar"]', '予定表のバー', { minIconOnly: 2 });

  const date = pane.locator('[data-pkc-field="schedule-quick-date"]');
  const value = await date.inputValue();
  // ⚠ 空振り防止 ── 空なら以下は「日付なしで足した」を見ているだけになる
  expect(value, '日付の欄が空のまま(押しても見ている所に出ない)').toMatch(
    /^\d{4}-\d{2}-\d{2}$/,
  );

  /**
   * 🔴 予定が 0 件でも、一覧に「今日(0)」の見出しが出る(#1626。昨日の札を掴んだときの落とし先)。
   * ⚠ 既存の道中の頭(ノートが 1 件も無い)に載せる ── 新しく起動しない。足した後は (1) になる(下)。
   */
  const todayGroup = pane.locator(`[data-pkc-region="schedule-group"][data-pkc-drop-date="${value}"]`);
  await expect(todayGroup, '予定が 0 件の朝に「今日」の見出しが出ない').toHaveCount(1);
  await expect(todayGroup.locator('[data-pkc-field="schedule-group-text"]')).toHaveText('今日(0)');

  /**
   * 🔴 日付の欄を押すと、本文の「日付を挿入」と同じ 今日 / 明日 / 今週末 / 来週 の選び方が開く(#1635 項 2)。
   * ⚠ ブラウザ標準のピッカーではなくアプリの窓であること(app-dialog が出る)を見る。
   *   選んだ日が欄に入り、押す前の値と違う(対照群: Esc では変わらない)。
   */
  await date.click();
  const pickDialog = page.locator('[data-pkc-region="app-dialog"]');
  await expect(pickDialog, '日付の欄を押しても近道つきの選び方が開かない').toBeVisible();
  await expect(pickDialog.locator('[data-pkc-shortcut="tomorrow"]'), '「明日」の近道が無い').toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pickDialog).toBeHidden();
  expect(await date.inputValue(), 'Esc で閉じたのに欄の日付が変わった').toBe(value);
  await date.click();
  await expect(pickDialog).toBeVisible();
  await clickReal(page, '[data-pkc-shortcut="tomorrow"]');
  await clickReal(page, '[data-pkc-field="dialog-ok"]');
  await expect(pickDialog).toBeHidden();
  /**
   * ⚠ 欄へ書くのは窓が閉じた**後**(`pickDateInApp(...).then(...)`)── 閉じた瞬間に 1 回だけ読むと、
   *   負荷で `then` が遅れた回に「今日のまま」を掴む(全量・並列で実際に落ちた)。変わるまで待ってから読む。
   */
  await expect(date, '「明日」を選んだのに今日のまま').not.toHaveValue(value);
  const tomorrow = await date.inputValue();
  expect(tomorrow, '「明日」を選んでも欄が変わらない').toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(tomorrow, '「明日」を選んだのに今日のまま').not.toBe(value);
  // 以降の道中は今日の束で見るので、欄を今日へ戻す
  await date.fill(value);

  const quickText = pane.locator('[data-pkc-field="schedule-quick-text"]');
  const quickTime = pane.locator('[data-pkc-field="schedule-quick-time"]');
  const statusLine = page.locator('[data-pkc-region="status"]');
  const quickUndo = page.locator('[data-pkc-field="status-undo"]');
  /**
   * 🔴 **予定を追加した直後の知らせと「元に戻す」**(台帳 #1852 束 E2、#1163 の依頼 57-4 / 57-5 / 100-4。起動は増やさない)。
   * ① 日付が空で時刻だけ → 断られ、打った字も時刻も欄に残る(黙って捨てない)
   * ② 日付を空にして足す → 「日付なしで足しました」+ 見えない理由 + 「元に戻す」
   * ③ 日付ありで足す → どのノートへ足したかを言い、「元に戻す」で本文から行が消える(今日の束が 0 に戻る)
   */
  await quickText.fill('日付なしの時刻');
  await quickTime.fill('09:30');
  await date.fill('');
  await clickReal(page, '[data-pkc-action="schedule-quick-add"]');
  await expect(statusLine, '日付が空で時刻だけなのに、断りが出ない').toContainText('時刻を付けるときは、日付も選んでください');
  await expect(quickText, '断られたのに打った字が消えた').toHaveValue('日付なしの時刻');
  await expect(quickTime, '断られたのに時刻が消えた').toHaveValue('09:30');
  await expect(quickUndo, '断られたのに「元に戻す」が出ている(何も足していない)').toBeHidden();
  await quickTime.fill('');
  await clickReal(page, '[data-pkc-action="schedule-quick-add"]');
  await expect(statusLine, '日付を空にして足したのに、知らせが出ない').toContainText('『日付なしの時刻』を今日のノート(');
  await expect(statusLine).toContainText('に日付なしで足しました');
  await expect(statusLine, '見えない理由が同じ 1 行に無い').toContainText('「出すもの」で「日付のないもの」を選ぶと見られます');
  await expect(quickUndo, '日付なしで足した直後に「元に戻す」が出ない').toBeVisible();
  await clickReal(page, quickUndo);
  await expect(quickUndo, '「元に戻す」を押しても残っている').toBeHidden();
  await date.fill(value);
  await quickText.fill('きょうの用事');
  await clickReal(page, '[data-pkc-action="schedule-quick-add"]');
  await expect(statusLine, '足した知らせにノートの名前が出ない').toContainText('『きょうの用事』を今日のノート(');
  await expect(statusLine).toContainText('足しました');
  await expect(statusLine, '日付ありなのに「日付なしで」と言っている').not.toContainText('日付なしで');
  await expect(todayGroup.locator('[data-pkc-field="schedule-group-text"]')).toHaveText('今日(1)');
  await expect(quickUndo, '足した直後に「元に戻す」が出ない').toBeVisible();
  await clickReal(page, quickUndo);
  await expect(
    todayGroup.locator('[data-pkc-field="schedule-group-text"]'),
    '「元に戻す」を押しても本文から行が消えない(今日の束が 0 に戻らない)',
  ).toHaveText('今日(0)');
  await quickText.fill('きょうの用事');
  await clickReal(page, '[data-pkc-action="schedule-quick-add"]');

  /**
   * 🔴 **その日の束に出る**こと ── 「日付なし」ではない。
   * 🔑 束は `data-pkc-drop-date` に日を持つので、**欄の値と同じ束**を名指しできる。
   */
  await expect(
    pane.locator(
      `[data-pkc-region="schedule-group"][data-pkc-drop-date="${value}"] [data-pkc-entry]`,
    ),
    '足したのに、その日の束へ出ていない',
  ).toHaveCount(1);
  await expect(todayGroup.locator('[data-pkc-field="schedule-group-text"]')).toHaveText('今日(1)');

  /**
   * 🔴 **☐ で済みにした札は「元に戻す」で戻る**(#1654。起動を増やさず、この道中の続き)。
   * 済みにした札は一覧から消えるので、間違えても戻す口が無かった。
   */
  const todayCards = pane.locator(
    `[data-pkc-region="schedule-group"][data-pkc-drop-date="${value}"] [data-pkc-entry]`,
  );
  await todayCards.first().locator('[data-pkc-action="toggle-task"]').click();
  await expect(todayCards, '☐ を押しても札が一覧から消えない(前提)').toHaveCount(0);
  const doneUndo = page.locator('[data-pkc-field="status-undo"]');
  await expect(doneUndo, '☐ で済みにしたのに「元に戻す」が出ない').toBeVisible();
  await expect(doneUndo).toHaveText('元に戻す');
  await clickReal(page, doneUndo);
  await expect(todayCards, '「元に戻す」を押しても札が戻らない').toHaveCount(1);

  /** 🔴 **絞りで 0 件になったら「絞りを外す」が出て、押すと戻る**(#1650)。 */
  const clearFilter = pane.locator('[data-pkc-field="schedule-clear-filter"]');
  await expect(clearFilter, '絞りが無いのに「絞りを外す」が出ている').toBeHidden();
  await page.locator('[data-pkc-field="entry-filter"]').fill('該当しない語ばかり');
  await expect(clearFilter, '0 件なのに「絞りを外す」が出ない').toBeVisible();
  await clickReal(page, clearFilter);
  await expect(page.locator('[data-pkc-field="entry-filter"]'), '「絞りを外す」で欄が空にならない').toHaveValue('');
  await expect(todayCards, '絞りを外しても札が戻らない').toHaveCount(1);

  /**
   * 🔴 **「日」の目盛りで、14:00..15:00 の札が 14:00 の高さに 1 時間ぶん**(#855 段 A-1)。
   *
   * ⚠ 起動を増やさない ── 既に予定の面に居るこの道中の続きで見る(`scripts/smoke-budget.mjs`)。
   * ⚠ unit(`tests/adapter/schedule-day.test.ts`)は位置を CSS の変数で見ている。**1 時間が実際に
   *   40px になるか / 押している側が見分けられるか**は、実ブラウザの計算後の値でしか言えない。
   * 🔑 位置は目盛り(`schedule-day-grid`)の上端からの差で見る ── 最初に見せる位置へ動いた後でも
   *   差は変わらない。
   */
  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  // 🔴 夜勤 = 日をまたぐ幅(束 E2 の C)/ 題名の無い札 = 「(題名なし)」(E)── 起動を増やさず同じ本文に載せる
  await ta.fill(`- [ ] 会議 @${value} 14:00..15:00\n- [ ] 夜勤 @${value} 22:00..02:00\n- [ ] @${value} 05:15`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await clickScheduleMode(page, 'day');
  const dayCard = pane
    .locator('[data-pkc-field="schedule-day-lane"] > [data-pkc-entry]')
    .filter({ hasText: '会議' });
  await expect(dayCard, '「日」に 14:00 の札が出ていない').toHaveCount(1);
  const gridBox = (await pane.locator('[data-pkc-field="schedule-day-grid"]').boundingBox())!;
  const cardBox = (await dayCard.boundingBox())!;
  expect(cardBox.height, '1 時間の札が 40px の高さではない').toBeGreaterThan(39);
  expect(cardBox.height).toBeLessThan(41);
  expect(cardBox.y - gridBox.y, '札が 14:00 の高さ(14 × 40px)にない').toBeGreaterThan(559);
  expect(cardBox.y - gridBox.y).toBeLessThan(561);
  // 時刻なしの札(足した用事)は目盛りではなく終日の枠
  await expect(
    pane.locator('[data-pkc-field="schedule-day-allday"] [data-pkc-entry]'),
    '時刻のない札が終日の枠に居ない',
  ).toContainText('きょうの用事');
  // 🔴 押している側が画面で見分けられる(属性だけでなく計算後の色が違う)
  // ⚠ 押した直後はポインタが「日」の上に居る ── hover の地(と、それが薄れる途中の色。`--dur-fast`)だけで
  //   「一覧と違う」が成り立ってしまうので、外して遷移が走り切ってから読む
  const modeBtn = (mode: string) => pane.locator(`[data-pkc-action="schedule-mode"][data-pkc-mode="${mode}"]`);
  const bg = (mode: string) => modeBtn(mode).evaluate((e) => getComputedStyle(e).backgroundColor);
  await page.mouse.move(0, 0);
  if (await modeBtn('day').evaluate((e) => e.closest('[data-pkc-overflow]') !== null)) {
    // 🔴 #2177 段 2: 左の列(狭い)では見せ方は「⋯」の一覧 ── いまの見せ方に印(✓)が付き、ほかには付かない
    await clickReal(page, '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-toolbar"] [data-pkc-action="open-bar-more"]');
    const item = (label: string) =>
      page.locator('[data-pkc-region="context-menu"] [data-pkc-action="click-bar-item"]').filter({ hasText: `予定の見せ方: ${label}` });
    await expect(item('日'), '「⋯」の一覧で、押している「日」に印が無い').toHaveAttribute('aria-checked', 'true');
    await expect(item('一覧'), '「⋯」の一覧で、押していない「一覧」に印が付いている').toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
  } else {
    await transitionsSettled(modeBtn('day'), modeBtn('list'));
    expect(await bg('day'), '押している「日」が「一覧」と同じ色').not.toBe(await bg('list'));
  }
  /**
   * 🔴 **小さな月で、いま「日」で見ている日の升目に印が付き、見た目の規則(縁取り)が実際に効く**
   * (#855。Gemini 裁定 = #1163 のコメント 6104130726 の 1)。⚠ 属性が付いただけでは「付けた」しか言えない ──
   * CSS に受け皿が無いと画面で見分けられないので、計算後の縁取りで見る(印の無い升目が対照群)。
   */
  const miniCell = (d: string) =>
    pane.locator(`[data-pkc-field="schedule-week"] > button[data-pkc-drop-date="${d}"]`);
  const ring = (loc: Locator) =>
    loc.evaluate((e) => {
      const c = getComputedStyle(e);
      return { style: c.outlineStyle, width: c.outlineWidth, color: c.outlineColor };
    });
  await expect(miniCell(value), '「日」で見ている日の升目に印が付いていない').toHaveAttribute(
    'data-pkc-viewed',
    '',
  );
  const viewedRing = await ring(miniCell(value));
  expect(viewedRing.style, '見ている日の升目に縁取りが効いていない').toBe('solid');
  expect(viewedRing.width).toBe('2px');
  const otherCell = pane
    .locator('[data-pkc-field="schedule-week"] > button[data-pkc-drop-date]:not([data-pkc-viewed])')
    .first();
  expect((await ring(otherCell)).style, '印の無い升目にも縁取りが付いている(対照群)').toBe('none');

  /**
   * 🔴 **目盛りの上で札を 2 時間下へドラッグすると 16:00..17:00 になり、下の縁を 30 分引くと 17:30 になる**
   * (#855 段 B-1)。
   *
   * ⚠ 起動を増やさない ── 既に「日」を見ているこの道中の続きで、`page.mouse` の本物の押す・動かす・離す
   *   を通す(`scripts/smoke-budget.mjs`)。unit(`tests/adapter/schedule-grid-drag.test.ts`)は列の
   *   高さを差し替えている ── **実際の 1 時間 40px で、本物の `elementFromPoint` を通って、本文が書き換わるか**は
   *   ここでしか言えない。
   * 🔑 観測点は札の字(`when` ── 本文を走査し直して出る字)と、目盛りの上端からの位置。
   */
  const whenOf = dayCard.locator('[data-pkc-field="when"]');
  await expect(whenOf, '前提: 札が 14:00〜15:00 と出ている').toHaveText('14:00〜15:00');
  const grab = (await dayCard.boundingBox())!;
  const gx = grab.x + grab.width * 0.6;
  /** 札を 2 時間下へ動かす(14:00 → 16:00)。「元に戻す」の前後で 2 度使う。 */
  const dragTwoHoursDown = async (): Promise<void> => {
    // 束 E2: 下の「お知らせ」の帯が札に被さらないよう、14:00 を上のほうへ送ってから掴む
    await pane.locator('[data-pkc-field="schedule-day-scroll"]').evaluate((el) => { el.scrollTop = 400; });
    await expect(dayCard).toBeVisible();
    const b = (await dayCard.boundingBox())!;
    await page.mouse.move(gx, b.y + 12);
    await page.mouse.down();
    await page.mouse.move(gx, b.y + 12 + 30, { steps: 5 });
    // 動かしている間: 動かす先に影が出て、時刻の字を言う
    await page.mouse.move(gx, b.y + 12 + 80, { steps: 8 });
    await expect(
      pane.locator('[data-pkc-field="schedule-drag-ghost"]'),
      '動かしている間、動かす先の影が出ていない',
    ).toHaveText('16:00〜17:00');
    await page.mouse.up();
    await expect(whenOf, '2 時間下へ動かしたのに、時刻が 16:00〜17:00 にならない').toHaveText('16:00〜17:00');
  };
  await dragTwoHoursDown();
  /**
   * 🔴 **動かした直後に「元に戻す」の 1 行が出て、押すと元の時刻へ戻る**(#855。Gemini 裁定 = #1163 の
   * コメント 6104130726 の 6)。⚠ 起動を増やさない ── 動かした道中の続きで、戻して、もう一度動かす。
   * 観測点は札の字(本文を走査し直して出る)と、1 行の出入り。
   */
  const undoBtn = page.locator('[data-pkc-field="status-undo"]');
  await expect(undoBtn, '動かした直後に画面の下の「元に戻す」が出ていない').toBeVisible();
  await expect(undoBtn).toHaveText('元に戻す');
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('16:00〜17:00 へ動かしました');
  // 見える所に出る(窓の外へ押し出されて、出ているのに読めない、を作らない)
  const undoBox = (await undoBtn.boundingBox())!;
  expect(undoBox.y + undoBox.height, '「元に戻す」が画面の外にある').toBeLessThanOrEqual(page.viewportSize()!.height);
  await clickReal(page, '[data-pkc-field="status-undo"]');
  await expect(whenOf, '「元に戻す」を押したのに、時刻が 14:00〜15:00 に戻らない').toHaveText('14:00〜15:00');
  await expect(undoBtn, '押した後も「元に戻す」が残っている').toBeHidden();
  await dragTwoHoursDown();
  await expect(pane.locator('[data-pkc-field="schedule-drag-ghost"]'), '離したのに影が残っている').toHaveCount(0);
  const movedBox = (await dayCard.boundingBox())!;
  const gridBox2 = (await pane.locator('[data-pkc-field="schedule-day-grid"]').boundingBox())!;
  expect(movedBox.y - gridBox2.y, '札が 16:00 の高さ(16 × 40px)にない').toBeGreaterThan(639);
  expect(movedBox.y - gridBox2.y).toBeLessThan(641);
  // 下の縁を 30 分(20px)引く ── 始まりは動かず、終わりだけが 17:30 になる
  await page.mouse.move(gx, movedBox.y + movedBox.height - 3);
  await page.mouse.down();
  await page.mouse.move(gx, movedBox.y + movedBox.height - 3 + 10, { steps: 4 });
  await page.mouse.move(gx, movedBox.y + movedBox.height - 3 + 20, { steps: 4 });
  await page.mouse.up();
  await expect(whenOf, '下の縁を 30 分引いたのに、終わりが 17:30 にならない').toHaveText('16:00〜17:30');

  /**
   * 🔴 **「日」の空いた所を 10:00 から 11:30 までドラッグして名前を打ち、Enter で札が出る**(#855 段 B-2)。
   *
   * ⚠ 起動を増やさない ── 札を動かした道中の続きで、本物のマウスとキーボードを通す。
   *   unit(`tests/adapter/schedule-grid-create.test.ts`)は列の高さを差し替え、焦点も happy-dom の物 ──
   *   **実際の 1 時間 40px で、離した後に入力欄へ本当に焦点が入り、打った字が本文へ書かれて札になるか**は
   *   ここでしか言えない。
   * 🔑 観測点は札の字(本文を走査し直して出る)と、枠の中の入力欄の焦点。
   */
  const dayScroll = pane.locator('[data-pkc-field="schedule-day-scroll"]');
  await dayScroll.evaluate((el) => {
    el.scrollTop = 340; // 10:00(400px)が上端から 60px の所に来る
  });
  const laneBox = (await pane.locator('[data-pkc-field="schedule-day-lane"]').boundingBox())!;
  const cx = laneBox.x + laneBox.width * 0.25;
  /**
   * 🔴 **空いた所に載せると十字のカーソル / 札の上は掴む手**(#855。Gemini 裁定 = #1163 のコメント
   * 6104130726 の 8)。⚠ 本物の当たり判定(`elementFromPoint`)の下の要素の、計算後の `cursor` で見る。
   */
  const cursorAt = (x: number, y: number) =>
    page.evaluate(
      ([px, py]) => {
        const el = document.elementFromPoint(px!, py!);
        return el === null ? null : getComputedStyle(el).cursor;
      },
      [x, y],
    );
  expect(await cursorAt(cx, laneBox.y + 400), '空いた所が十字のカーソルになっていない').toBe('crosshair');
  expect(
    await dayCard.evaluate((e) => getComputedStyle(e).cursor),
    '札の上まで十字になっている(掴めることが分からなくなる)',
  ).toBe('grab');
  await page.mouse.move(cx, laneBox.y + 400);
  await page.mouse.down();
  await page.mouse.move(cx, laneBox.y + 400 + 20, { steps: 4 });
  await page.mouse.move(cx, laneBox.y + 400 + 60, { steps: 6 });
  await expect(
    pane.locator('[data-pkc-field="schedule-drag-ghost"]'),
    '空いた所をドラッグしている間、作る枠(影)が出ていない',
  ).toHaveText('10:00〜11:30');
  await page.mouse.up();
  const createInput = pane.locator('[data-pkc-field="schedule-create-input"]');
  await expect(createInput, '離したのに入力欄が出ていない').toBeVisible();
  await expect(createInput, '入力欄に焦点が入っていない').toBeFocused();
  await expect(
    pane.locator('[data-pkc-field="schedule-create-box"]'),
    '枠が 10:00〜11:30 を言っていない',
  ).toContainText('10:00〜11:30');
  await page.keyboard.type('見積レビュー');
  await page.keyboard.press('Enter');
  const created = pane
    .locator('[data-pkc-field="schedule-day-lane"] > [data-pkc-entry]')
    .filter({ hasText: '見積レビュー' });
  await expect(created, '名前を打って Enter を押したのに、「日」に札が出ていない').toHaveCount(1);
  await expect(created.locator('[data-pkc-field="when"]')).toHaveText('10:00〜11:30');
  await expect(createInput, '書けたのに入力欄が残っている').toHaveCount(0);

  /**
   * 🔴 **短い枠(ダブルクリックの 30 分 = 20px / 15 分のドラッグ = 10px)でも、入力欄が全部見える**
   * (#855 段 B-2 の着地前レビュー)。⚠ 枠の高さは時間に比例するので、直す前は 10px の枠に入力欄が
   * 隠れて打てなかった。実ブラウザの計算後の大きさでしか言えない。
   */
  const laneEl = pane.locator('[data-pkc-field="schedule-day-lane"]');
  const insideLane = async (): Promise<void> => {
    const lb = (await laneEl.boundingBox())!;
    const ib = (await createInput.boundingBox())!;
    expect(ib.height, '入力欄が 16px 未満に潰れている').toBeGreaterThanOrEqual(16);
    expect(ib.y, '入力欄が列の上にはみ出している').toBeGreaterThanOrEqual(lb.y - 1);
    expect(ib.y + ib.height, '入力欄が列の下にはみ出している').toBeLessThanOrEqual(lb.y + lb.height + 1);
    const vp = page.viewportSize()!;
    expect(ib.y + ib.height, '入力欄が画面の外にある').toBeLessThanOrEqual(vp.height);
  };
  const lane2 = (await laneEl.boundingBox())!;
  await page.mouse.dblclick(lane2.x + lane2.width * 0.25, lane2.y + 480); // 12:00
  await expect(createInput, 'ダブルクリックの 30 分の枠に入力欄が見えていない').toBeVisible();
  await insideLane();
  /**
   * 🔴 **枠の右端の × で、マウスだけで作るのをやめられる**(#855。Gemini 裁定 = #1163 のコメント 6104130726 の 9)。
   * ⚠ × が入力欄に重なって打てなくならないこと(右端の外側にあること)も見る。
   */
  const cancelX = pane.locator('[data-pkc-field="schedule-create-cancel"]');
  await expect(cancelX, '作りかけの枠に × が無い').toBeVisible();
  const xBox = (await cancelX.boundingBox())!;
  const inBox = (await createInput.boundingBox())!;
  const frameBox = (await pane.locator('[data-pkc-field="schedule-create-box"]').boundingBox())!;
  expect(xBox.x, '× が入力欄に重なっている').toBeGreaterThanOrEqual(inBox.x + inBox.width - 1);
  expect(xBox.x + xBox.width, '× が枠の右端からはみ出している').toBeLessThanOrEqual(frameBox.x + frameBox.width + 1);
  await clickReal(page, '[data-pkc-field="schedule-create-cancel"]');
  await expect(createInput, '× を押したのに枠が残っている').toHaveCount(0);
  const lane3 = (await laneEl.boundingBox())!;
  await page.mouse.move(lane3.x + lane3.width * 0.25, lane3.y + 480);
  await page.mouse.down();
  await page.mouse.move(lane3.x + lane3.width * 0.25, lane3.y + 480 + 10, { steps: 4 });
  await expect(pane.locator('[data-pkc-field="schedule-drag-ghost"]')).toHaveText('12:00〜12:15');
  await page.mouse.up();
  await expect(createInput, '15 分の枠に入力欄が見えていない').toBeVisible();
  await insideLane();
  await page.keyboard.press('Escape');
  await expect(createInput).toHaveCount(0);

  /**
   * 🔴 **日をまたぐ幅(22:00..02:00)は、22:00 から下端まで出て「22:00〜翌02:00」と読め、1 時間動かすと終わりも動く**
   * (束 E2 の C。起動は増やさない)。⚠ 旧い版は 02:00 < 22:00 を幅と読まず、22:00 の 1 点の札だった。
   * 🔑 観測点は札の高さ(2 時間 = 80px)と「いつ」の字と、動かした後の本文。
   */
  await dayScroll.evaluate((el) => {
    el.scrollTop = 700; // 22:00 を上のほうへ(下の帯に被せない)
  });
  const nightCard = pane
    .locator('[data-pkc-field="schedule-day-lane"] > [data-pkc-entry]')
    .filter({ hasText: '夜勤' });
  await expect(nightCard, '夜勤の札が「日」に出ていない').toHaveCount(1);
  await expect(nightCard.locator('[data-pkc-field="when"]'), '日をまたぐ幅が「22:00〜翌02:00」と読めていない').toHaveText(
    '22:00〜翌02:00',
  );
  const nightBox = (await nightCard.boundingBox())!;
  expect(nightBox.height, '22:00 から下端までの 2 時間(80px)になっていない').toBeGreaterThan(78);
  expect(nightBox.height).toBeLessThan(82);
  const nightGrid = (await pane.locator('[data-pkc-field="schedule-day-grid"]').boundingBox())!;
  expect(nightBox.y - nightGrid.y, '札が 22:00 の高さ(22 × 40px)にない').toBeGreaterThan(879);
  expect(nightBox.y - nightGrid.y).toBeLessThan(881);
  await page.mouse.move(gx, nightBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(gx, nightBox.y + 12 + 15, { steps: 4 });
  await page.mouse.move(gx, nightBox.y + 12 + 40, { steps: 6 });
  await page.mouse.up();
  await expect(
    nightCard.locator('[data-pkc-field="when"]'),
    '1 時間動かしたのに、終わりも動いて 23:00〜翌03:00 にならない',
  ).toHaveText('23:00〜翌03:00');
  // 札を押して、そのノートを開いてから本文を見る(掴んだだけでは選ばれない)
  await nightCard.locator('[data-pkc-field="text"]').click();
  /**
   * ⚠ **「編集」が押せるようになってから押す**(全量・並列の smoke で「23:00..03:00 になっていない」と落ちた回の直し)。
   *   札を押すとそのノートが選ばれて本文を読み直し、読み終えるまで「ノートを編集する」は `disabled`(理由は title。
   *   `detail.ts` の `renderBar`)── 製品の作りどおりである。`clickReal` は「見えていて最前面か」しか見ないので、
   *   負荷で読み直しが遅れた回は disabled のボタンを押していた(実測: pointerdown / pointerup は届き、click が出ない)。
   */
  await expect(page.locator('[data-pkc-region="detail"] [data-pkc-action="start-edit"]'), '本文を読み終えても「編集」が押せるようにならない').toBeEnabled();
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(ta, '動かした本文が 23:00..03:00 になっていない').toHaveValue(/@\d{4}-\d{2}-\d{2} 23:00\.\.03:00/);
  await clickReal(page, '[data-pkc-action="cancel-edit"]');
  // 題名の無い札(E)
  await dayScroll.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(
    pane
      .locator('[data-pkc-field="schedule-day-lane"] > [data-pkc-entry]')
      .filter({ hasText: '(題名なし)' }),
    '題名の無い予定の札が「(題名なし)」になっていない',
  ).toHaveCount(1);

  /**
   * 🔴 **左の列の「週」は別のウィンドウで開く。開いた窓は 7 列で、その日の列に 14:00 の札**(#855 段 A-2)。
   *
   * ⚠ 起動を増やさない ── 既に予定の面に居るこの道中の続きで、押して出る窓(popup)を見る
   *   (`scripts/smoke-budget.mjs` は `gotoApp` を数える。窓は数に入らない)。
   * ⚠ unit(`tests/adapter/schedule-week.test.ts`)は窓を開く口を stub で受けている。
   *   **本物の窓が、合図(`sched=week`)を読んで「週」で立ち上がるか / 札が 14:00 の高さにあるか**は
   *   実ブラウザでしか言えない。
   * 🔑 位置は目盛り(`schedule-weekview-grid`)の上端からの差で見る(「日」と同じ)。
   */
  const weekPopup = context.waitForEvent('page');
  await clickScheduleMode(page, 'week');
  const week = await weekPopup;
  const weekErrors = collectPageErrors(week);
  await expect(week.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  // ⚠ 開いた窓にも左の列の予定の面が在る(隠れた「週」の器を持つ)── 数えるのは中央の面の中だけ
  const centre = week.locator('[data-pkc-view-pane="schedule"]');
  const weekLanes = centre.locator('[data-pkc-field="schedule-weekview-lane"]');
  await expect(weekLanes, '開いた窓に 7 列が出ていない(「週」で立ち上がっていない)').toHaveCount(7, {
    timeout: 20_000,
  });
  // 左の列は「日」のまま、7 列を詰めていない
  await expect(
    pane.locator('[data-pkc-action="schedule-mode"][data-pkc-mode="day"]'),
    '左の列の見せ方が変わった',
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(pane.locator('[data-pkc-region="schedule-weekview"]')).toBeHidden();
  const weekCard = centre
    .locator(`[data-pkc-field="schedule-weekview-lane"][data-pkc-drop-date="${value}"] > [data-pkc-entry]`)
    .filter({ hasText: '会議' });
  await expect(weekCard, '「週」のその日の列に 14:00 の札が出ていない').toHaveCount(1, { timeout: 20_000 });
  const weekGrid = (await centre.locator('[data-pkc-field="schedule-weekview-grid"]').boundingBox())!;
  const weekBox = (await weekCard.boundingBox())!;
  expect(weekBox.height, '1 時間半の札が 60px の高さではない').toBeGreaterThan(59);
  expect(weekBox.height).toBeLessThan(61);
  // 🔑 左の列で 16:00..17:30 に動かした後なので、開いた窓にもその時刻で出る(動かしたことが保存されている)
  expect(weekBox.y - weekGrid.y, '札が 16:00 の高さ(16 × 40px)にない').toBeGreaterThan(639);
  expect(weekBox.y - weekGrid.y).toBeLessThan(641);
  // 🔴 「週」の列の見出し:日曜(左端)は平日(2 番目)と背景色が違う(#855。計算後の色)
  const weekHeadBg = (i: number) =>
    centre
      .locator('[data-pkc-field="schedule-weekview-heads"] > button')
      .nth(i)
      .evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await weekHeadBg(0), '「週」の日曜の見出しに色が付いていない').not.toBe(await weekHeadBg(1));
  /**
   * 🔴 **小さな月で、いま見ている週の行に色が付き、他の行には付かない**(#855。Gemini 裁定 = #1163 の
   * コメント 6104130726 の 5)。⚠ 属性ではなく**計算後の背景色**で見る(CSS に受け皿が無いと、付けた印が
   * 画面で 1 つも見分けられない)。帯の升目は、窓が見せている 7 日のうちの日である(別の週に付いていない)。
   */
  const viewedRow = centre.locator('[data-pkc-field="schedule-week"][data-pkc-viewed-week]');
  await expect(viewedRow, '見ている週の行が 1 行になっていない').toHaveCount(1, { timeout: 20_000 });
  const plainRow = centre
    .locator('[data-pkc-field="schedule-week"]:not([data-pkc-viewed-week])')
    .filter({ has: week.locator('button') })
    .first();
  const bgOf = (loc: Locator) => loc.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await bgOf(plainRow), '印の無い行に地の色が付いている(対照群)').toBe('rgba(0, 0, 0, 0)');
  expect(await bgOf(viewedRow), '見ている週の行に色が付いていない').not.toBe('rgba(0, 0, 0, 0)');
  const shownDays = await centre
    .locator('[data-pkc-field="schedule-weekview-lane"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-pkc-drop-date')));
  const rowDays = await viewedRow
    .locator('button')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-pkc-drop-date')));
  expect(rowDays.length, '帯の行に日の升目が無い').toBeGreaterThan(0);
  expect(
    rowDays.every((d) => shownDays.includes(d)),
    '帯が、窓が見せている週と別の週に付いている',
  ).toBe(true);
  /**
   * 🔴 **窓の中では左の列の「週」が隠れ、中央の「週」は残る**(#855。Gemini 裁定 = #1163 のコメント
   * 6104130726 の 4)。⚠ 左の列が最初から見えない窓では `toBeHidden` が CSS と無関係に通ってしまうので、
   * **計算後の `display`** で見る(同じ行の「日」が対照群 ── 要素は在って、「週」だけが `none`)。
   */
  const leftModes = week.locator(
    '[data-pkc-browse-pane="schedule"] [data-pkc-field="schedule-modes"]',
  );
  await expect(leftModes, '窓の左の列に見せ方の行が無い(前提)').toHaveCount(1);
  const displayOf = (mode: string) =>
    leftModes
      .locator(`[data-pkc-mode="${mode}"]`)
      .evaluate((e) => getComputedStyle(e).display);
  expect(await displayOf('week'), '窓の左の列の「週」が隠れていない').toBe('none');
  expect(await displayOf('day'), '左の列の「日」まで隠れている(対照群)').not.toBe('none');
  await expect(
    centre.locator('[data-pkc-action="schedule-mode"][data-pkc-mode="week"]'),
    '窓の中央の「週」まで消えている',
  ).toBeVisible();
  // 7 列は横に並ぶ(縦に積まれていない)
  const laneBoxes = await weekLanes.evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, w: r.width };
    }),
  );
  expect(laneBoxes.every((b, i) => i === 0 || b.x > laneBoxes[i - 1]!.x), '列が横に並んでいない').toBe(true);
  expect(Math.min(...laneBoxes.map((b) => b.w)), '列の幅が 80px を割っている').toBeGreaterThanOrEqual(79);
  /**
   * 🔴 **「週」で、札を隣の日の列へドラッグすると、日と時刻が一緒に変わる**(#855 段 B-1)。
   * 🔑 開いた窓の中で本物のマウスを通す ── 列の判定(`elementFromPoint`)は実ブラウザでしか言えない。
   */
  const laneIdx = await weekLanes.evaluateAll(
    (els, d) => els.findIndex((e) => e.getAttribute('data-pkc-drop-date') === d),
    value,
  );
  // ⚠ 今日が土曜(最後の列)なら、ひとつ前の列へ動かす
  const nextLane = weekLanes.nth(laneIdx < 6 ? laneIdx + 1 : laneIdx - 1);
  // ⚠ 開いた窓は最初の予定の 1 時間前へ送って開く ── 「日」で 10:00 の札を作った後は 16:00 の札が窓の下に出ている
  await centre.locator('[data-pkc-field="schedule-weekview-scroll"]').evaluate((el) => {
    el.scrollTop = 600; // 15:00 を上端に(端の自動送りに掛からない所へ 16:00 の札を置く)
  });
  const wFrom = (await weekCard.boundingBox())!;
  const wTo = (await nextLane.boundingBox())!;
  const wx = wFrom.x + wFrom.width / 2;
  await week.mouse.move(wx, wFrom.y + 12);
  await week.mouse.down();
  await week.mouse.move(wTo.x + wTo.width / 2, wFrom.y + 12 + 20, { steps: 6 });
  await week.mouse.move(wTo.x + wTo.width / 2, wFrom.y + 12 + 40, { steps: 6 });
  await week.mouse.up();
  await expect(
    nextLane.locator('> [data-pkc-entry]').filter({ hasText: '会議' }).locator('[data-pkc-field="when"]'),
    '隣の日の列へ動かしたのに、隣の列に 17:00〜18:30 で出ていない',
  ).toHaveText('17:00〜18:30', { timeout: 20_000 });
  // 合図は使ったらアドレスから外れる(栞や F5 に焼き付かない)
  expect(week.url(), '見せ方の合図がアドレスに残っている').not.toContain('sched=');
  /**
   * 🔴 **同じ週のウィンドウが開いているときに、左の「週」をもう一度押すと、窓は増えず、理由が出る**
   * (#855。Gemini 裁定 = #1163 のコメント 6104130726 の 3)。⚠ 「前に出る」が実機で手前に来るかは
   * headless では測れない(`note-window-registry.ts`)── 見るのは**窓が増えないこと + 理由が出ること**の 2 つ
   * (片方だけだと「黙って何もしない」実装でも緑になる)。
   */
  const pagesBefore = context.pages().length;
  await page.bringToFront();
  await clickScheduleMode(page, 'week');
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '同じ週の窓を開き直そうとしたのに、理由が出ていない(押しても何も起きないに見える)',
  ).toContainText('すでに別のウィンドウ');
  expect(context.pages().length, '同じ週の窓が 2 枚開いた').toBe(pagesBefore);
  /**
   * 🔴 **見つからないとき、もう一度押すと新しく開く**(行き止まりを作らない。10 秒以内の 2 度目)。
   */
  const secondPopup = context.waitForEvent('page');
  await clickScheduleMode(page, 'week');
  const second = await secondPopup;
  await expect(second.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  expect(context.pages().length, '2 度目の押下で新しい窓が開いていない').toBe(pagesBefore + 1);
  await second.close();
  /**
   * 🔴 **週の始まりを「月曜始まり」にすると、小さな月の曜日の見出しが月から始まり、土日は薄いまま。読み直しても残る**
   * (束 E2 の A。起動は増やさない ── 開いた窓の続き)。⚠ 土日の薄さは並びの位置ではなく曜日で決まる。
   */
  const heads = (w: Page) => w.locator('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-week"]:not(:has(button))').first().locator('span');
  const weekStartSel = centre.locator('[data-pkc-field="schedule-week-start"]');
  await expect(weekStartSel, '週の始まりの選択が無い').toHaveCount(1);
  await expect(heads(week).first(), '既定は日曜始まりのはず(対照群)').toHaveText('日');
  // 🔴 #2177 段 2: 入り切らない幅では「⋯」の一覧に「週の始まり: 月曜始まり」として並ぶ(押すと元の欄が替わる)── user と同じ道で替える
  if (await weekStartSel.evaluate((e) => e.closest('[data-pkc-overflow]') !== null))
    await clickStdBarMoreItem(week, '[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-toolbar"]', '週の始まり: 月曜始まり');
  else await weekStartSel.selectOption('1');
  await expect(heads(week), '月曜始まりにしたのに、見出しが月から始まらない').toHaveText(['月', '火', '水', '木', '金', '土', '日']);
  const headColor = (w: Page, i: number) => heads(w).nth(i).evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await headColor(week, 5), '土の見出しが平日(月)と同じ濃さ(薄くない)').not.toBe(await headColor(week, 0));
  expect(await headColor(week, 6), '日の見出しが平日(月)と同じ濃さ(薄くない)').not.toBe(await headColor(week, 0));
  expect(await headColor(week, 1), '火は月と同じ濃さのはず(対照群)').toBe(await headColor(week, 0));
  await week.reload();
  await expect(week.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(heads(week), '読み直したら月曜始まりが戻った').toHaveText(['月', '火', '水', '木', '金', '土', '日'], { timeout: 20_000 });
  await expect(weekStartSel).toHaveValue('1');
  expect(weekErrors, `page error: ${weekErrors.join(' / ')}`).toEqual([]);
  await week.close();

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **ずっと前から「毎日」と書いた行が、今日の予定に出る**(#855 段 0 の欠陥①)。
 *
 * ## 何が壊れていたか
 *
 * 展開は開始日から 1 回ずつ数え上げる形で、上限(`max * 8` = 1600)に当たると
 * **1 件も出さずに止まっていた**。⚠ `truncated` も立たないので、画面は
 * 「その日は何も無い」と**静かに**言う ── 4 年前から書いてある人には、
 * **毎日の予定が丸ごと消えている**ように見える。
 *
 * ## ⚠ なぜ既に在る道中に載せられないのか(`scripts/smoke-budget.mjs`)
 *
 * この面の既存の道中(上の「毎週」の test)は **1 本の規則しか置いていない**前提で
 * 数を数えている(`toHaveCount(1)` / `toHaveCount(0)`)。⚠ `毎日` を同じ本文へ足すと
 * **窓の全部の日に札が増える**ので、あちらの数の assert が 4 か所とも意味を変える
 * ── 別の主張を同じ test に混ぜることになる(1 test = 1 主張)。
 * 🔑 だから起動を 1 つ使う(488 → 489。予算 500 の内側なので上限は動かさない)。
 *
 * 🔴 **unit では届かない層**:`tests/features/repeat.test.ts` は展開の関数を直に
 * 呼ぶが、⚠ そこから**画面の升目に札が出る**までには `agenda.ts` の窓の切り方と
 * 描画が挟まる ── 「関数は返しているのに画面には出ない」を見るのはここだけである。
 */
test('🔴 4 年前から「毎日」と書いた行が、今日の予定に出る (#855)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);

  const key = (d: Date): string =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date();
  const today = key(now);
  const tomorrow = key(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  /** ⚠ 4 年前の**同じ日**(2/29 を踏まないよう 1 日ずらす ── 日付の妥当性は別の test の主張)。 */
  const longAgo = key(new Date(now.getFullYear() - 4, now.getMonth(), Math.min(now.getDate(), 28)));

  await createEntry(page, 'text');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await ta.fill(`- [ ] 体操 @${longAgo} 毎日`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  /**
   * 🔴 **隔週と曜日の列**(#855)── 起動を増やさず、この道中に載せる。
   * 隔週は「今日 → 14 日後」(7 日後には出ない)/ `毎週 月水金` 型は書いた曜日の日にだけ出る。
   */
  const dayAt = (n: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  const wd = (n: number): string => '日月火水木金土'[dayAt(n).getDay()]!;
  await createEntry(page, 'text');
  await ta.fill(
    `- [ ] 定例 @${today} 隔週\n- [ ] ジム @${today} 毎週 ${wd(0)}、${wd(1)}、${wd(3)}`,
  );
  await clickReal(page, '[data-pkc-action="commit-edit"]');

  await openBrowse(page, 'schedule');
  const pane = page.locator('[data-pkc-browse-pane="schedule"]');
  const cardsOn = (date: string) =>
    pane.locator(
      `[data-pkc-region="schedule-group"][data-pkc-drop-date="${date}"] [data-pkc-region="schedule-cards"] > [data-pkc-entry]`,
    );

  // 🔴 直す前はここが **0** だった(開始日から数え上げて上限に当たり、1 件も出ない)
  const only = (date: string, text: string) => cardsOn(date).filter({ hasText: text });
  await expect(only(today, '体操'), '今日の札が無い(古い開始の毎日が展開されていない)').toHaveCount(1);
  await expect(only(today, '体操'), '札に刻みが出ていない').toContainText('毎日');
  /**
   * 🔑 **明日も出る**(対照群)── 「たまたま今日 1 枚だけ出た」と区別する。
   * ⚠ これが無いと、窓の起点だけ特別扱いする実装でも緑になる。
   */
  await expect(only(tomorrow, '体操'), '明日の札が無い(1 日ぶんしか展開していない)').toHaveCount(1);

  await expect(only(key(dayAt(14)), '定例'), '隔週: 14 日後の札が無い').toHaveCount(1);
  await expect(only(key(dayAt(7)), '定例'), '隔週: 7 日後に出ている(毎週になっている)').toHaveCount(0);
  await expect(only(today, 'ジム'), '曜日の列: 今日の札が無い').toHaveCount(1);
  await expect(only(key(dayAt(1)), 'ジム'), '曜日の列: 書いた曜日の札が無い').toHaveCount(1);
  await expect(only(key(dayAt(3)), 'ジム'), '曜日の列: 書いた曜日の札が無い').toHaveCount(1);
  await expect(only(key(dayAt(2)), 'ジム'), '曜日の列: 書いていない曜日に出ている').toHaveCount(0);
  await expect(only(key(dayAt(1)), 'ジム'), '札に曜日の列が出ていない').toContainText('毎週');

  /**
   * 🔴 **.ics の取り込み**(#855 段 D)── 起動を増やさず、この道中に載せる。
   * 「取り込む」を実際に押して .ics を選び、取り込んだ予定が**予定表の札として画面に出る**ところまで通す
   * (unit は取込の実行部と札の読み手を別々に見るので、間の配線 ── 取込 → 再読込 → 走査 → 描画 ── は見ない)。
   * 繰り返しは書いた曜日の 7 日後にも出る。読めない繰り返し(COUNT)は 1 回目だけで、取り消した予定は出ない。
   */
  const compact = (k: string): string => k.replace(/-/g, '');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${compact(today)}`,
    `DTEND;VALUE=DATE:${compact(tomorrow)}`,
    'RRULE:FREQ=WEEKLY',
    'SUMMARY:取込の定例',
    'END:VEVENT',
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${compact(today)}`,
    'RRULE:FREQ=DAILY;COUNT=3',
    'SUMMARY:取込の回数指定',
    'END:VEVENT',
    'BEGIN:VEVENT',
    `DTSTART;VALUE=DATE:${compact(today)}`,
    'STATUS:CANCELLED',
    'SUMMARY:取込の取り消し',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  expect(
    await page.locator('[data-pkc-field="import-input"]').getAttribute('accept'),
    'ピッカーが .ics を選ばせない',
  ).toContain('.ics');
  const chooser = page.waitForEvent('filechooser');
  await clickReal(page, '[data-pkc-region="collection-bar"] [data-pkc-action="import-file"]');
  await (await chooser).setFiles([{ name: '仕事.ics', mimeType: '', buffer: Buffer.from(ics, 'utf-8') }]);
  await expect(page.locator('[data-pkc-region="status"]'), '取り込みの結果が出ない').toContainText(
    '予定 2 件を取り込みました',
    { timeout: 10_000 },
  );
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('1 件は繰り返しを読めず 1 回目だけ入れました');
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('1 件は取り消された予定なので入れていません');
  await openBrowse(page, 'schedule');
  await expect(only(today, '取込の定例'), '取り込んだ予定が予定表に出ない').toHaveCount(1);
  await expect(only(today, '取込の定例'), '札に刻みが出ていない').toContainText('毎週');
  await expect(only(key(dayAt(7)), '取込の定例'), '取り込んだ繰り返しが 7 日後に出ない').toHaveCount(1);
  await expect(only(today, '取込の回数指定'), '読めない繰り返しの 1 回目が無い').toHaveCount(1);
  await expect(only(tomorrow, '取込の回数指定'), '読めない繰り返しが繰り返されている').toHaveCount(0);
  await expect(only(today, '取込の取り消し'), '取り消された予定が出ている').toHaveCount(0);

  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});

/**
 * 🔴 **予定の「月」と「印刷」**(#855。Gemini 裁定 = #1163 の依頼 30 の Q1 / Q2)。
 *
 * ## ⚠ なぜ新しく起動するのか(`scripts/smoke-budget.mjs`)
 *
 * 既存の「週」の道中は別のウィンドウで終わり、数の assert(`toHaveCount`)が並ぶ。同じ日へ 5 件置くと
 * あちらの数の意味が変わる(別の主張を混ぜる)ので、起動を 1 つ使う。
 *
 * ## unit では届かない層
 *
 * - 左の列の「月」が**本物の別ウィンドウ**で立ち上がり、合図(`sched=month`)を読んで「月」になるか
 * - 升に題名が 3 件まで・「ほか N 件」が実際の高さで収まり、押せて、その日の「日」へ移るか
 * - 「印刷」で `beforeprint` が飛ぶ瞬間に、範囲の印が付いているか
 * - 🔴 **紙の組み**(`@media print`)── 範囲の外が落ち、範囲が 1 枚の高さに収まるか。
 *   `page.emulateMedia({ media: 'print' })` の計算後の値で見る(印の属性を見るだけでは、CSS の受け皿が無くても緑になる)
 */
test('🔴 予定の「月」: 左の列から別ウィンドウで開き、題名は 3 件まで・ほか N 件で「日」へ。印刷は範囲だけ (#855)', async ({
  page,
  context,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1440, height: 960 });
  await gotoApp(page);
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  await createEntry(page, 'text');
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill(
      ['朝の確認', '昼の打合せ', '夕方の連絡', '夜の準備', '深夜の整理']
        .map((t) => `- [ ] ${t} @${today}`)
        .join('\n'),
    );
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await openBrowse(page, 'schedule');
  const pane = page.locator('[data-pkc-browse-pane="schedule"]');
  // ⚠ 左の列(狭い)では見せ方は「⋯」の中にもなる(#2177 段 2)── 在ることを見て、押すのは user と同じ道(`clickScheduleMode`)
  await expect(
    pane.locator('[data-pkc-action="schedule-mode"][data-pkc-mode="month"]'),
    '左の列に「月」が無い',
  ).toHaveCount(1);

  const popupP = context.waitForEvent('page');
  await clickScheduleMode(page, 'month');
  const win = await popupP;
  const winErrors = collectPageErrors(win);
  await expect(win.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  const centre = win.locator('[data-pkc-view-pane="schedule"]');
  const cells = centre.locator('[data-pkc-field="schedule-monthview-cell"]');
  await expect(
    centre.locator('[data-pkc-region="schedule-monthview"]'),
    '開いた窓が「月」で立ち上がっていない',
  ).toBeVisible({ timeout: 20_000 });
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  await expect(cells, '今月の日数ぶんの升が出ていない').toHaveCount(days);
  // 左の列の見せ方は変わらない(中央を奪っていない)
  expect(
    await pane.locator('[data-pkc-action="schedule-mode"][aria-pressed="true"]').getAttribute('data-pkc-mode'),
    '左の列の「月」が左の見せ方を変えた',
  ).toBe('list');

  const todayCell = centre.locator(`[data-pkc-field="schedule-monthview-cell"][data-pkc-drop-date="${today}"]`);
  await expect(todayCell.locator('[data-pkc-entry]'), '題名が 3 件ではない').toHaveCount(3, { timeout: 20_000 });
  const more = todayCell.locator('[data-pkc-field="schedule-monthview-more"]');
  await expect(more, '4 件目から「ほか 2 件」が出ていない').toHaveText('ほか 2 件');
  // 縦線の色(情報)と、升の外にはみ出していないこと(実際の高さ)
  expect(await todayCell.locator('[data-pkc-entry]').first().getAttribute('data-pkc-item-color')).toBe('note');
  const cellBox = (await todayCell.boundingBox())!;
  const moreBox = (await more.boundingBox())!;
  expect(moreBox.y + moreBox.height, '「ほか N 件」が升の外にはみ出している').toBeLessThanOrEqual(
    cellBox.y + cellBox.height + 1,
  );

  /**
   * 🔴 **印刷 ── 範囲の印は `beforeprint` の瞬間に付いている**(2 つのブラウザで成り立つ唯一の点:
   * headless_shell は before / after を同期に飛ばし、chrome は before だけ)。
   */
  await win.evaluate(() => {
    const snap = (): { attr: string | null; ranges: (string | null)[] } => ({
      attr: document.documentElement.getAttribute('data-pkc-print'),
      ranges: [...document.querySelectorAll('[data-pkc-print-range]')].map((e) => e.getAttribute('data-pkc-region')),
    });
    const g = globalThis as unknown as Record<string, unknown[]>;
    g.__seen = []; // beforeprint の瞬間(1 回目の印刷だけ ── 同じ窓の 2 回目以降の print() は、この headless では event を飛ばさない)
    g.__called = []; // window.print() が呼ばれた瞬間(押すたびに採れる)
    window.addEventListener('beforeprint', () => g.__seen!.push(snap()));
    const orig = window.print.bind(window);
    window.print = (): void => {
      g.__called!.push(snap());
      orig();
    };
  });
  type Snap = { attr: string | null; ranges: string[] };
  const seenOf = (): Promise<Snap[]> => win.evaluate(() => (globalThis as unknown as Record<string, Snap[]>).__seen!);
  const calledOf = (): Promise<Snap[]> => win.evaluate(() => (globalThis as unknown as Record<string, Snap[]>).__called!);
  await clickReal(win, '[data-pkc-view-pane="schedule"] [data-pkc-action="schedule-print"]');
  await expect.poll(async () => (await seenOf()).length, '「印刷」を押しても beforeprint が来ない').toBeGreaterThan(0);
  expect((await seenOf())[0], '月の範囲だけに印が付いていない').toEqual({
    attr: 'schedule',
    ranges: ['schedule-monthview'],
  });

  /**
   * 🔴 **紙の組み**: 印を付けて print 媒体で計算させる ── 範囲だけが見え、ほかの画面は落ち、1 枚の高さに収まる。
   * ⚠ 印は印刷が飛ばした `afterprint`(headless_shell)で外れているので、ここで付け直して測る。
   */
  const paper = async (rangeSel: string): Promise<Record<string, unknown>> => {
    await win.emulateMedia({ media: 'print' });
    try {
      return await win.evaluate((sel) => {
        const range = document.querySelector<HTMLElement>(sel)!;
        range.setAttribute('data-pkc-print-range', '');
        document.documentElement.setAttribute('data-pkc-print', 'schedule');
        const shown = (q: string): boolean => {
          const e = document.querySelector<HTMLElement>(q);
          return e !== null && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0;
        };
        const out = {
          rangeShown: shown(sel),
          pageHeight: Math.round(document.documentElement.scrollHeight),
          toolbar: shown('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-toolbar"]'),
          leftPane: shown('[data-pkc-browse-pane="schedule"]'),
          inspector: shown('[data-pkc-region="inspector"]'),
          groups: shown('[data-pkc-region="schedule-groups"]'),
          bg: getComputedStyle(document.body).backgroundColor,
          title: shown('[data-pkc-field="schedule-monthview-cell"] [data-pkc-entry]'),
        };
        range.removeAttribute('data-pkc-print-range');
        document.documentElement.removeAttribute('data-pkc-print');
        return out;
      }, rangeSel);
    } finally {
      await win.emulateMedia({ media: 'screen' });
    }
  };
  const m = await paper('[data-pkc-view-pane="schedule"] [data-pkc-region="schedule-monthview"]');
  expect(m.rangeShown, `紙に月の範囲が出ていない: ${JSON.stringify(m)}`).toBe(true);
  expect(m.title, '紙の月に題名が出ていない').toBe(true);
  expect(m.toolbar, '紙に予定表の上の帯が出ている').toBe(false);
  expect(m.leftPane, '紙に左のペインの予定表が出ている').toBe(false);
  expect(m.inspector, '紙に右の列が出ている').toBe(false);
  expect(m.groups, '紙に日ごとの一覧が出ている').toBe(false);
  expect(m.bg, '紙の地が白でない').toBe('rgb(255, 255, 255)');
  expect(m.pageHeight as number, `月が A4 縦(約 1120px)に収まらない: ${JSON.stringify(m)}`).toBeLessThanOrEqual(1120);

  // 🔴 「ほか 2 件」を押すと、その日の「日」へ移る(月は離れる)
  await clickReal(
    win,
    `[data-pkc-field="schedule-monthview-cell"][data-pkc-drop-date="${today}"] [data-pkc-field="schedule-monthview-more"]`,
  );
  await expect(centre.locator('[data-pkc-region="schedule-day"]'), '「ほか N 件」で「日」が開かない').toBeVisible();
  await expect(centre.locator('[data-pkc-region="schedule-monthview"]')).toBeHidden();
  await expect(
    centre.locator('[data-pkc-region="schedule-day"] [data-pkc-entry]'),
    '「日」に 5 件そろっていない',
  ).toHaveCount(5);

  // 日・週の範囲も、それぞれ自分の器だけに印が付く(月以外の対照群)
  await clickReal(win, '[data-pkc-view-pane="schedule"] [data-pkc-action="schedule-print"]');
  await expect.poll(async () => (await calledOf()).length).toBe(2);
  expect((await calledOf())[1]!.ranges, '「日」の範囲に印が付いていない').toEqual(['schedule-day']);
  await clickReal(win, '[data-pkc-view-pane="schedule"] [data-pkc-action="schedule-mode"][data-pkc-mode="week"]');
  await clickReal(win, '[data-pkc-view-pane="schedule"] [data-pkc-action="schedule-print"]');
  await expect.poll(async () => (await calledOf()).length).toBe(3);
  expect((await calledOf())[2]!.ranges, '「週」の範囲に印が付いていない').toEqual(['schedule-weekview']);
  const w = await paper('[data-pkc-view-pane="schedule"] [data-pkc-region="schedule-weekview"]');
  expect(w.rangeShown, `紙に週の範囲が出ていない: ${JSON.stringify(w)}`).toBe(true);
  expect(w.pageHeight as number, `週が A4 縦(約 1120px)に収まらない: ${JSON.stringify(w)}`).toBeLessThanOrEqual(1120);

  /**
   * 🔴 **細い別ウィンドウ(420px)の「週」で、終日の札の字が潰れない / 目盛りの字が縁で切れない**(#1966 3-4。起動は増やさない)。
   * ⚠ 直す前は 1 日の列(80px)に印・字・×・⋯ が 1 行に並び、字の列が 1 字ぶんまで潰れて「と / て / も」と
   *   1 字ずつ縦に折れていた。目盛りは 8:00 の線ちょうどへ送るので、「8:00」の上半分が縁で切れていた。
   */
  await win.setViewportSize({ width: 420, height: 720 });
  const narrow = await win.evaluate(() => {
    const cell = document.querySelector(
      '[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-weekview-allday-cell"] > [data-pkc-entry]',
    );
    const text = cell?.querySelector('[data-pkc-field="text"]');
    const menu = cell?.querySelector('[data-pkc-field="task-menu"]');
    const scroll = document.querySelector('[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-weekview-scroll"]');
    const top = scroll?.getBoundingClientRect().top ?? NaN;
    const labels = scroll
      ? [...scroll.querySelectorAll('[data-pkc-field="schedule-weekview-hour"] > span')].map((s) => s.getBoundingClientRect())
      : [];
    const firstShown = labels.find((r) => r.bottom > top);
    const line = cell?.querySelector('[data-pkc-field="line"]');
    const box = cell?.querySelector('input');
    return {
      clamp: text ? getComputedStyle(text).webkitLineClamp : null,
      // 列が細いときは字が 2 段目(印の下)
      lineBelowBox: line && box ? line.getBoundingClientRect().top >= box.getBoundingClientRect().bottom - 1 : null,
      cardW: Math.round(cell?.getBoundingClientRect().width ?? 0),
      textW: Math.round(text?.getBoundingClientRect().width ?? 0),
      menuShown: menu ? getComputedStyle(menu).display !== 'none' : null,
      scrolled: scroll?.scrollTop ?? 0,
      labelCut: firstShown ? Math.round(top - firstShown.top) : null,
    };
  });
  expect(narrow.cardW, `終日の札が採れない(検査の空振り): ${JSON.stringify(narrow)}`).toBeGreaterThan(0);
  expect(narrow.textW, `終日の札の字の幅が潰れている: ${JSON.stringify(narrow)}`).toBeGreaterThan(narrow.cardW * 0.6);
  expect(narrow.menuShown, '週の升に「⋯」が出ている(週・月の升には置かない)').toBe(false);
  expect(narrow.scrolled, `目盛りが送られていない(検査の空振り): ${JSON.stringify(narrow)}`).toBeGreaterThan(0);
  expect(narrow.labelCut, `最初に見える時刻の字が上の縁で切れている: ${JSON.stringify(narrow)}`).toBeLessThanOrEqual(0);
  expect(narrow.clamp, '終日の札の字を 3 行で切っていない(長い題名で札が伸び続ける)').toBe('3');
  expect(narrow.lineBelowBox, `細い列で字が 2 段目に下りていない: ${JSON.stringify(narrow)}`).toBe(true);
  await win.setViewportSize({ width: 1920, height: 800 });
  // ⚠ 対照群: 広い列(1 日 150px 以上)では今までどおり 1 行 ── 札の背を倍にしない(着地前レビュー)
  const wide = await win.evaluate(() => {
    const cell = document.querySelector(
      '[data-pkc-view-pane="schedule"] [data-pkc-field="schedule-weekview-allday-cell"] > [data-pkc-entry]',
    );
    const line = cell?.querySelector('[data-pkc-field="line"]');
    const box = cell?.querySelector('input');
    return {
      colW: Math.round(cell?.parentElement?.getBoundingClientRect().width ?? 0),
      sameRow: line && box ? line.getBoundingClientRect().top < box.getBoundingClientRect().bottom : null,
    };
  });
  expect(wide.colW, `広い列になっていない(対照群の空振り): ${JSON.stringify(wide)}`).toBeGreaterThan(140);
  expect(wide.sameRow, `広い列なのに字が 2 段目へ下りている: ${JSON.stringify(wide)}`).toBe(true);

  /**
   * 🔴 **本体で別のノートを保存しても、別ウィンドウの予定表は空表(「予定を集めています…」)へ戻らない**(#1087。起動は増やさない)。
   *   ⚠ 直す前は本体の保存のたびに窓の予定が一度捨てられる ── 最後に集め直されて元へ戻るので、
   *   終わりの姿では見分けられない。**途中の姿**を見張りで拾う(窓の中の MutationObserver)。
   */
  await win.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.__blank = 0;
    new MutationObserver(() => {
      if ((document.body.textContent ?? '').includes('予定を集めています')) g.__blank = (g.__blank as number) + 1;
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill(`- [ ] 別のノートの予定 @${today}`);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  // 窓へ届いたことを正の信号で待つ(届いていないと「戻らなかった」が空振りで通る)
  await expect(
    centre.locator('[data-pkc-entry]').filter({ hasText: '別のノートの予定' }),
    '本体で保存した別のノートの予定が、別ウィンドウに届いていない',
  ).toHaveCount(1, { timeout: 20_000 });
  expect(
    await win.evaluate(() => (globalThis as unknown as Record<string, number>).__blank),
    '本体で保存したら、別ウィンドウの予定表が「予定を集めています…」へ戻った',
  ).toBe(0);

  expect(winErrors, `page error: ${winErrors.join(' / ')}`).toEqual([]);
  await win.close();
  expect(errors, `page error: ${errors.join(' / ')}`).toEqual([]);
});
