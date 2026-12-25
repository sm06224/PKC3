/**
 * 保存していない編集の復元(#1376)── 実ブラウザで「打つ → 保存せずに閉じる → 開き直す → 1 行 → 戻す / 消す」。
 *
 * 動線:ノートを書いて保存 → 編集に入って打ち足す(題名も変える)→ **保存せずにタブを閉じる** →
 *   同じプロファイルで開き直す → 画面の下に「保存していない編集が残っています(題名)」の 1 行 →
 *   「戻す」で編集に入り、打っていた字と題名が入っている(1 行は編集中は隠れる)→ 「編集をやめる」で元の本文に戻り、
 *   控えは残って 1 行がまた出る → 「消す」で控えが消える。
 *
 * ⚠ 2 つの page は**同じ context**(OPFS / IndexedDB / Web Locks は origin + profile 単位)。
 * ⚠ 控えの到着は「止まって 1 秒」の書込を待ってから見ている ── つまりここで通るのは**定時の書込**であって、
 *   `pagehide` / `visibilitychange` で待たずに書く経路ではない(そちらは unit の `draft-recovery.test.ts` が持つ)。
 */
import { test, expect, type Page } from '@playwright/test';
import { clickReal, collectPageErrors, createEntry, gotoApp, modClickReal, useSplitEditor, writesLanded } from './helpers';

const BASE = '# 買い物\n牛乳\n';
const TYPED = '# 買い物\n牛乳\nパンを足した\n';
const TITLE = '買い物リスト(直した)';

type Stored = { cid: string; lid: string; at: number; body: string; title: string };

/** 端末に控えられている物を読む。⚠ 無いときに空の DB を作って、アプリの open(v1)を壊さない。 */
async function storedDrafts(page: Page, withSeed = false): Promise<Stored[]> {
  const all = await page.evaluate(
    () =>
      new Promise<Stored[]>((resolve) => {
        const req = indexedDB.open('pkc3-drafts', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('drafts')) req.result.createObjectStore('drafts');
        };
        req.onerror = () => resolve([]);
        req.onsuccess = () => {
          const db = req.result;
          const q = db.transaction('drafts').objectStore('drafts').getAll();
          q.onsuccess = () => {
            db.close();
            resolve(q.result as Stored[]);
          };
          q.onerror = () => resolve([]);
        };
      }),
  );
  return withSeed ? all : all.filter((d) => d.cid !== 'seed');
}

/** 書いて保存し、編集に入って打ち足し、控えが端末に届くまで待つ。保存はしない。 */
async function typeWithoutSaving(page: Page, afterBoot?: () => Promise<void>): Promise<void> {
  await gotoApp(page);
  if (afterBoot) await afterBoot();
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill(BASE);
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await writesLanded(page);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  const ta = page.locator('[data-pkc-field="editor-body"]');
  await expect(ta).toBeVisible();
  await ta.fill(TYPED);
  const title = page.locator('[data-pkc-field="editor-title"]');
  await title.fill(TITLE);
  // 控えが端末に届くまで(止まって 1 秒)── 固定の待ちではなく届いたかを見る
  await expect
    .poll(async () => (await storedDrafts(page)).map((d) => [d.body, d.title]), { timeout: 10_000 })
    .toEqual([[TYPED, TITLE]]);
  // 🔴 対照(#2301): 控えられている間は「控えていません」の印を出さない
  expect(await page.locator(KEEP_MARK).count(), '控えられているのに「控えていません」の印が出た').toBe(0);
}

/** 「控えていません」の印(#2301)。 */
const KEEP_MARK = '[data-pkc-field="draft-not-kept"]';

test('保存せずにタブを閉じて開き直すと 1 行出る。戻す → 字と題名が入り、やめれば元のまま・1 行が戻る', async ({
  page,
  context,
}) => {
  await useSplitEditor(page);
  await typeWithoutSaving(page);

  await page.close({ runBeforeUnload: false }); // 保存せずに死ぬ

  const next = await context.newPage();
  const errors = collectPageErrors(next);
  await useSplitEditor(next);
  await gotoApp(next);

  const offer = next.locator('[data-pkc-region="draft-offer"]');
  await expect(offer, '保存していない編集の 1 行が出ていない').toBeVisible({ timeout: 15_000 });
  await expect(offer.locator('[data-pkc-field="draft-offer-text"]')).toHaveText(
    /^保存していない編集が残っています\(.+\)$/,
  );
  await expect(offer.locator('button')).toHaveText(['戻す', '消す']);
  // 乗せたときの字:「消す」がノートを消す操作に読まれない
  await expect(offer.locator('[data-pkc-action="discard-draft"]')).toHaveAttribute('title', /ノートは消えません/);
  // 🔴 見た目:1 行に高さがあり、画面の外にはみ出していない
  const box = await offer.boundingBox();
  expect(box!.height, '1 行の高さが無い').toBeGreaterThan(10);
  expect(box!.y + box!.height, '画面の外にはみ出している').toBeLessThanOrEqual(
    next.viewportSize()!.height,
  );

  await clickReal(next, '[data-pkc-action="restore-draft"]');
  const ta = next.locator('[data-pkc-field="editor-body"]');
  await expect(ta, '編集に入っていない').toBeVisible();
  await expect(ta).toHaveValue(TYPED);
  await expect(next.locator('[data-pkc-field="editor-title"]')).toHaveValue(TITLE);
  await expect(offer, '編集中も 1 行が残っている').toBeHidden();
  // 戻した直後に 1 度だけ言う
  await expect(next.locator('[data-pkc-region="status"]')).toContainText('保存していない編集を戻しました');

  // 🔴 戻しただけでは何も書いていない:やめれば元の本文に戻る
  await clickReal(next, '[data-pkc-action="cancel-edit"]');
  // 戻した字は「打った内容」なので、やめる前に聞かれる(2f068705、依頼 71-1)。聞かれたうえで「編集をやめる」を選ぶ
  await expect(next.locator('[data-pkc-region="app-dialog"]'), '打った内容を捨てるかが聞かれない').toContainText(
    '入力した内容を捨てますか',
  );
  await clickReal(next, '[data-pkc-field="dialog-ok"]');
  await expect(next.locator('[data-pkc-field="detail-body"]')).toContainText('牛乳');
  await expect(next.locator('[data-pkc-field="detail-body"]')).not.toContainText('パンを足した');
  // 🔴 やめても控えは残り、1 行がまた出る(戻した字を二度と戻せなくしない)
  await expect(offer, 'やめたら 1 行が戻らない').toBeVisible({ timeout: 10_000 });
  expect((await storedDrafts(next)).map((d) => [d.body, d.title])).toEqual([[TYPED, TITLE]]);

  /**
   * 🔴 答えずに編集へ入って打つと、古い控えは上書きしない(わざと)が、控えていないことを知らせる(#2289 Q-037)。
   * ⚠ 直す前は控えが古い字のまま、知らせも無かった(枝 `claude/probe-q037` の smoke で実測)。
   */
  await clickReal(next, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  await expect(ta).toBeVisible();
  // 🔴 #2297(Q-040): 知らせは「注意」── 札が消えた後も、メッセージのボタンの未読に残る(結果は数えない)
  const unread = async (): Promise<number> =>
    Number(
      /未読 (\d+) 件/.exec((await next.locator('[data-pkc-region="rail"] [data-pkc-field="message-entry"]').getAttribute('aria-label')) ?? '')?.[1] ?? 0,
    );
  const unread0 = await unread();
  await ta.fill(BASE + '答えずに打った字\n');
  await expect(next.locator('[data-pkc-region="status"]'), 'Q-037: 控えていないことが知らされない').toContainText(
    'いま打っている字は控えていません',
    { timeout: 10_000 },
  );
  await expect.poll(unread, { message: 'Q-040: 「控えていません」が未読に数えられない(結果のまま)', timeout: 5000 }).toBe(unread0 + 1);
  /**
   * 🔴 #2301(Q-040 の残り): 控えられない間は、「保存」のボタンの横に印が残る(知らせの札が消えた後も)。
   *   PC は題名の下のバー(字つき)、スマホの幅では上部のバー(アイコンだけ)── 保存のボタンを押しのけない、バーを 2 段にしない。
   */
  const mark = next.locator(`[data-pkc-bar="edit"] > ${KEEP_MARK}`);
  await expect(mark, 'Q-040 の残り: 控えられない間の印が出ない').toBeVisible();
  await expect(mark).toHaveText('控えていません');
  expect(await mark.getAttribute('title')).toContain('「戻す」か「消す」');
  const save = next.locator('[data-pkc-bar="edit"] > [data-pkc-action="commit-edit"]');
  const vp = next.viewportSize();
  for (const width of [390, vp?.width ?? 1280]) {
    await next.setViewportSize({ width, height: vp?.height ?? 800 });
    // ⚠ スマホの幅ではお知らせが画面いっぱいに出る(`dismissAnnounce` の注釈)── 出ていれば畳んでから印を押す
    if (await next.locator('[data-pkc-region="announce"]').isVisible()) await clickReal(next, '[data-pkc-action="dismiss-announce"]');
    await expect(mark, `幅 ${String(width)}: 印が消えた`).toBeAttached();
    await expect(save, `幅 ${String(width)}: 保存のボタンが見えない`).toBeVisible();
    const sb = await save.boundingBox();
    const mb = await mark.boundingBox();
    const bar = await next.locator('[data-pkc-bar="edit"]').boundingBox();
    expect(sb !== null && mb !== null && bar !== null, `幅 ${String(width)}: 測れない`).toBe(true);
    expect(mb!.x, `幅 ${String(width)}: 印が保存のボタンの前に割り込んだ`).toBeGreaterThanOrEqual(sb!.x + sb!.width - 1);
    expect(bar!.height, `幅 ${String(width)}: 印でバーが 2 段になった`).toBeLessThanOrEqual(44);
    expect(sb!.width, `幅 ${String(width)}: 保存のボタンが押しつぶされた`).toBeGreaterThanOrEqual(36);
    /**
     * 🔴 #2307(Q-044): 印を押すと、理由と次の一手(編集をやめると答えられる)が画面の知らせに出る ──
     *   スマホの幅ではアイコンだけで、ポインタを重ねた説明(title)は指では読めない。直す前は押しても何も出なかった。
     */
    await clickReal(next, `[data-pkc-bar="edit"] > ${KEEP_MARK}`);
    await expect(next.locator('[data-pkc-region="status"]'), `幅 ${String(width)}: 印を押しても次の一手が出ない`).toContainText(
      '編集をやめると、その 2 つのボタンが出て答えられます',
      { timeout: 5000 },
    );
    await clickReal(next, '[data-pkc-region="status"] [data-pkc-action="dismiss-toast"]');
  }
  expect((await storedDrafts(next)).map((d) => [d.body, d.title]), '答えていない控えが上書きされた').toEqual([[TYPED, TITLE]]);
  await clickReal(next, '[data-pkc-action="cancel-edit"]');
  await clickReal(next, '[data-pkc-field="dialog-ok"]');
  await expect(offer, 'やめたら 1 行が戻らない').toBeVisible({ timeout: 10_000 });
  await expect(next.locator(KEEP_MARK), '編集をやめたのに「控えていません」の印が残る').toHaveCount(0);

  /**
   * 🔴 付箋(こちらが開いた窓)には書きかけの 1 行を出さない(台帳 #1852 M1)。
   * 直す前は、起動の途中で「本体か」を旗で読んでいて常に本体と読まれ、付箋にも同じ 1 行が出ていた。
   * ⚠ 起動を足していない ── 上で 1 行が出ている本体から付箋を押して開く(window.open の窓は gotoApp の数に出ない)。
   * 対照群は本体の `offer`(同じ瞬間に出ている)。出ないことは起動が落ち着いてから見る。
   */
  const noteWinPromise = context.waitForEvent('page');
  await clickReal(next, '[data-pkc-action="open-note-window"]');
  const noteWin = await noteWinPromise;
  await expect(noteWin.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  await expect(noteWin.locator('[data-pkc-view-pane="detail"]')).toBeVisible({ timeout: 20_000 });
  await noteWin.waitForTimeout(1500);
  await expect(offer, '対照群:本体の 1 行は出たまま').toBeVisible();
  await expect(
    noteWin.locator('[data-pkc-region="draft-offer"]'),
    '付箋に書きかけの 1 行が出ている(本体の窓だけに出す)',
  ).toBeHidden();
  // 🔴 付箋が起動で控えを読んで「聞くことが無い」と片付けると、本体が聞くはずの控えが消える ── 控えが残っていること
  expect(
    (await storedDrafts(next)).map((d) => [d.body, d.title]),
    '付箋の起動が、本体の窓が聞くはずの控えを消した',
  ).toEqual([[TYPED, TITLE]]);
  await noteWin.close();
  expect(errors).toEqual([]);
});

test('消す:1 行も控えも消え、開き直しても出ない', async ({ page, context }) => {
  await useSplitEditor(page);
  await typeWithoutSaving(page);
  await page.close({ runBeforeUnload: false });

  const next = await context.newPage();
  const errors = collectPageErrors(next);
  await useSplitEditor(next);
  await gotoApp(next);
  const offer = next.locator('[data-pkc-region="draft-offer"]');
  await expect(offer).toBeVisible({ timeout: 15_000 });

  await clickReal(next, '[data-pkc-action="discard-draft"]');
  await expect(offer).toBeHidden();
  await expect.poll(async () => (await storedDrafts(next)).length, { timeout: 10_000 }).toBe(0);
  // 本文は動いていない(保存されていたのは BASE)。消しただけではノートは開かない ── 自分で開く
  await next.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().click();
  await expect(next.locator('[data-pkc-field="detail-body"]')).toContainText('牛乳');
  await expect(next.locator('[data-pkc-field="detail-body"]')).not.toContainText('パンを足した');

  await next.close({ runBeforeUnload: false });
  const again = await context.newPage();
  const errors2 = collectPageErrors(again);
  await useSplitEditor(again);
  await gotoApp(again);
  // 対照群:前の回は 1 行が出ていた。今回は(起動が落ち着いた後も)出ない
  await expect(again.locator('[data-pkc-boot="ready"]')).toBeAttached();
  await again.waitForTimeout(1500); // 起動後に非同期で出る物なので、出ないことは少し待ってから見る
  await expect(again.locator('[data-pkc-region="draft-offer"]')).toBeHidden();

  /**
   * 🔴 追記欄の書きかけ(台帳 #1852 M1 動線 2)── 打つ → 再読み込み → 「保存していない追記が残っています」→ 戻す →
   * 追記欄に字が戻る(ノートの本文は変わっていない)→ 追記を押すと 1 行が消える。
   * ⚠ 起動を足していない ── 上の `again` の道中に載せる(再読み込みは gotoApp の数に出ない)。
   */
  const APPENDED = '追記の書きかけ';
  await again.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().click();
  await expect(again.locator('[data-pkc-field="detail-body"]')).toContainText('牛乳');
  const box = again.locator('[data-pkc-field="append-input"]');
  await box.fill(APPENDED);
  await expect
    .poll(async () => (await storedDrafts(again)).map((d) => d.body), { timeout: 10_000 })
    .toEqual([APPENDED]);
  await again.reload();
  await expect(again.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  const appendOffer = again.locator('[data-pkc-region="draft-offer"]');
  await expect(appendOffer, '追記の 1 行が出ていない').toBeVisible({ timeout: 15_000 });
  await expect(appendOffer.locator('[data-pkc-field="draft-offer-text"]')).toHaveText(
    /^保存していない追記が残っています\(.+\)$/,
  );
  /**
   * 🔴 答えずに追記欄へ打つと「控えていない」と出る。追記を送った後の次の追記でも、また出る(#2293 Q-038)。
   * ⚠ 同じ字の知らせは出たままだと見分けられない ── 1 度目を × で閉じてから見る。
   *   直す前は 2 度目が出なかった(枝 `claude/probe-q037b-q038-q039` の smoke で実測)。
   */
  const statusQ = again.locator('[data-pkc-region="status"]');
  await again.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().click();
  await expect(again.locator('[data-pkc-field="detail-body"]')).toContainText('牛乳');
  await box.fill('答えずにひとつめ');
  await expect(statusQ, '答えずに追記欄へ打っても知らせない').toContainText('いま打っている字は控えていません', { timeout: 10_000 });
  await clickReal(again, '[data-pkc-region="status"] [data-pkc-action="dismiss-toast"]');
  await expect(statusQ).not.toContainText('控えていません');
  await clickReal(again, '[data-pkc-action="append-entry"]');
  await expect(again.locator('[data-pkc-field="detail-body"]')).toContainText('答えずにひとつめ', { timeout: 10_000 });
  await box.fill('答えずにふたつめ');
  await expect(statusQ, 'Q-038: 追記を送った後の次の追記で知らせない').toContainText('いま打っている字は控えていません', {
    timeout: 10_000,
  });
  // 答えていない控えは上書きされていない
  expect((await storedDrafts(again)).map((d) => d.body), '答えていない追記の控えが上書きされた').toEqual([APPENDED]);
  /**
   * 🔴 #2303(Q-042): 追記欄の「控えていません」は、ノートを移っても今のノートの字に合う。
   *   (1) 移った先の空の欄に残らない / (2) 移った先で打ってから戻ると、欄に戻った字(控えは無い)に印が出る。
   *   直す前は (1) 残り、(2) 出なかった(枝 `claude/probe-q042` の smoke で実測)。
   */
  const appendMark = again.locator(`[data-pkc-field="append-actions"] > ${KEEP_MARK}`);
  await expect(appendMark, '答えずに打った追記欄に印が出ない').toBeVisible();
  const firstLid = await again.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().getAttribute('data-pkc-entry');
  await createEntry(again, 'text');
  await again.locator('[data-pkc-field="editor-body"]').fill('べつのノート\n');
  await clickReal(again, '[data-pkc-action="commit-edit"]');
  await writesLanded(again);
  await expect(box).toHaveValue('');
  await expect(again.locator(KEEP_MARK), 'Q-042 (1): 移った先の空の追記欄に印が残る').toHaveCount(0);
  await box.fill('べつのノートの字');
  await expect
    .poll(async () => (await storedDrafts(again)).map((d) => d.body).sort(), { timeout: 10_000 })
    .toEqual([APPENDED, 'べつのノートの字'].sort());
  await expect(again.locator(KEEP_MARK), '対照: 答えていない控えの無いノートで印が出た').toHaveCount(0);
  await again.locator(`[data-pkc-region="filer-table"] [data-pkc-entry="${firstLid ?? ''}"]`).first().click();
  await expect(box, '元のノートの字が追記欄に戻らない(前提)').toHaveValue('答えずにふたつめ');
  await expect(appendMark, 'Q-042 (2): 戻った追記欄の字は控えられていないのに印が出ない').toBeVisible({ timeout: 5000 });
  expect((await storedDrafts(again)).map((d) => d.body).sort(), '答えていない追記の控えが上書きされた').toEqual(
    [APPENDED, 'べつのノートの字'].sort(),
  );
  await box.fill('');
  await clickReal(again, '[data-pkc-action="restore-draft"]');
  await expect(again.locator('[data-pkc-field="append-input"]'), '追記欄に字が戻っていない').toHaveValue(
    APPENDED,
    { timeout: 10_000 },
  );
  // 🔴 戻しただけでは何も書いていない:ノートの本文は元のまま
  await expect(again.locator('[data-pkc-field="detail-body"]')).not.toContainText(APPENDED);
  await clickReal(again, '[data-pkc-action="append-entry"]');
  await expect(again.locator('[data-pkc-field="detail-body"]'), '追記が本文に入っていない').toContainText(APPENDED, {
    timeout: 10_000,
  });
  await expect(appendOffer, '追記したのに 1 行が残っている').toBeHidden();
  expect(errors).toEqual([]);
  expect(errors2).toEqual([]);
});

test('🔴 既定のライブエディタでも、戻すと字と題名が入り、打つと控えが更新される', async ({ page, context }) => {
  // useSplitEditor を呼ばない ── 既定(1 面のライブエディタ)
  await gotoApp(page);
  await createEntry(page, 'text');
  const live = page.locator('[data-pkc-region="editor-live"]');
  await expect(live).toBeVisible();
  await clickReal(page, '[data-pkc-region="editor-live"]');
  const row = live.locator('[data-pkc-field="row-source"]');
  await expect(row).toBeVisible();
  await row.fill('# 買い物\n牛乳');
  await page.keyboard.press('Tab');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await writesLanded(page);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(live).toBeVisible();
  await modClickReal(page, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await expect(live.locator('[data-pkc-field="row-source"]')).toHaveValue('牛乳');
  await live.locator('[data-pkc-field="row-source"]').fill('牛乳 パンを足した');
  await page.keyboard.press('Tab');
  await page.locator('[data-pkc-field="editor-title"]').fill(TITLE);
  await expect
    .poll(async () => (await storedDrafts(page)).map((d) => [d.body.includes('パンを足した'), d.title]), {
      timeout: 10_000,
    })
    .toEqual([[true, TITLE]]);
  await page.close({ runBeforeUnload: false });

  const next = await context.newPage();
  const errors = collectPageErrors(next);
  await gotoApp(next);
  const offer = next.locator('[data-pkc-region="draft-offer"]');
  await expect(offer).toBeVisible({ timeout: 15_000 });
  /**
   * 🔴 答えずに 1 画面の編集で行の欄に打つと、打っている間に「控えていない」と出る(#2292 Q-037 の残り)。
   * ⚠ 行の欄の字は確定するまで本文に入らない。直す前は「打っていない」と読み、行が確定するまで出なかった
   *   (枝 `claude/probe-q037b-q038-q039` の smoke で実測)。⚠ 上の流れは 2 ペインの編集 ── ここは既定の 1 画面の編集を通す。
   */
  await next.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').first().click();
  await expect(next.locator('[data-pkc-field="detail-body"]')).toContainText('牛乳');
  await clickReal(next, '[data-pkc-bar="read"] > [data-pkc-action="start-edit"]');
  const liveQ = next.locator('[data-pkc-region="editor-live"]');
  await modClickReal(next, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await liveQ.locator('[data-pkc-field="row-source"]').fill('牛乳 答えずに打った字');
  await expect(next.locator('[data-pkc-region="status"]'), 'Q-037 の残り: 行の欄に打っている間に知らせない').toContainText(
    'いま打っている字は控えていません',
    { timeout: 10_000 },
  );
  expect(
    await next.evaluate(() => document.activeElement?.getAttribute('data-pkc-field')),
    '前提: 行の欄から離れて行が確定した(打っている間を見ていない)',
  ).toBe('row-source');
  await next.keyboard.press('Tab');
  await clickReal(next, '[data-pkc-action="cancel-edit"]');
  await clickReal(next, '[data-pkc-field="dialog-ok"]');
  await expect(offer, 'やめたら 1 行が戻らない').toBeVisible({ timeout: 10_000 });
  await clickReal(next, '[data-pkc-action="restore-draft"]');
  const liveNext = next.locator('[data-pkc-region="editor-live"]');
  await expect(liveNext, 'ライブエディタで編集に入っていない').toBeVisible();
  await expect(liveNext).toContainText('パンを足した');
  await expect(next.locator('[data-pkc-field="editor-title"]')).toHaveValue(TITLE);
  // 戻した後に打つと、控えが更新される
  await modClickReal(next, '[data-pkc-region="editor-live"] p:nth-of-type(1)');
  await liveNext.locator('[data-pkc-field="row-source"]').fill('牛乳 パンを足した さらに打った');
  await next.keyboard.press('Tab');
  await expect
    .poll(async () => (await storedDrafts(next)).map((d) => d.body.includes('さらに打った')), { timeout: 10_000 })
    .toEqual([true]);
  expect(errors).toEqual([]);
});

test('🔴 控えは 20 件まで:21 件目を書くと、いちばん古い 1 件が落ちる(本物の IndexedDB)', async ({ page }) => {
  await useSplitEditor(page);
  await typeWithoutSaving(page, async () => {
    // 別のコレクション('seed')の古い控えを 20 件、直に置く(アプリの書き手は 1 ノート 1 件しか書けない)
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('pkc3-drafts', 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains('drafts')) req.result.createObjectStore('drafts');
          };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const t = db.transaction('drafts', 'readwrite');
            const s = t.objectStore('drafts');
            for (let i = 1; i <= 20; i++) {
              s.put({ cid: 'seed', lid: `s${i}`, body: 'x', title: '', base: '', at: i, tab: 'SEED' }, `seed\u0000s${i}`);
            }
            t.oncomplete = () => {
              db.close();
              resolve();
            };
            t.onerror = () => reject(t.error);
          };
        }),
    );
  });
  // 21 件目(今打っている控え)が書かれた後は、全体で 20 件。いちばん古い(at=1)が落ちている
  const all = await storedDrafts(page, true);
  expect(all, '20 件を超えて残っている').toHaveLength(20);
  expect(all.map((d) => d.at), '古い控えが落ちていない').not.toContain(1);
  expect(all.some((d) => d.cid !== 'seed' && d.body === TYPED), '今の控えが落ちた').toBe(true);
});

test('🔴 章の欄に打って保存せずに閉じ、開き直して「戻す」→ 同じ章の欄が開き、打った字が入る (#1728)', async ({
  page,
  context,
}) => {
  await useSplitEditor(page);
  await gotoApp(page);
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill('## 買い物\n牛乳\n\n## 予定\n会議\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await writesLanded(page);
  // 見出し「予定」を右クリック →「この章を編集する」
  await page.locator('[data-pkc-field="detail-body"] h2', { hasText: '予定' }).click({ button: 'right' });
  await page.locator('[data-pkc-region="context-menu"] button[data-pkc-action="edit-section"]').click();
  const box = page.locator('[data-pkc-field="section-draft-input"]');
  await expect(box, '章の箱が出ていない').toBeVisible();
  const typed = '## 予定\n会議\nパンを足した\n';
  await box.fill(typed);
  // 控えが端末に届くまで(止まって 1 秒)── どの章か + 打った字
  await expect
    .poll(
      async () =>
        (await storedDrafts(page)).map((d) => {
          const part = (d as unknown as { part?: { kind: string; heading: string } }).part;
          return [d.body.trimEnd(), part?.kind, part?.heading];
        }),
      { timeout: 10_000 },
    )
    .toEqual([[typed.trimEnd(), 'section', '予定']]);
  await page.close({ runBeforeUnload: false }); // 保存せずに死ぬ

  const next = await context.newPage();
  const errors = collectPageErrors(next);
  await useSplitEditor(next);
  await gotoApp(next);
  const offer = next.locator('[data-pkc-region="draft-offer"]');
  await expect(offer, '章の控えの 1 行が出ていない').toBeVisible({ timeout: 15_000 });
  await expect(offer.locator('[data-pkc-field="draft-offer-text"]')).toHaveText(
    /^保存していない章の編集が残っています\(.+\)$/,
  );
  await clickReal(next, '[data-pkc-action="restore-draft"]');
  const boxNext = next.locator('[data-pkc-field="section-draft-input"]');
  await expect(boxNext, '章の欄が開き直されていない').toBeVisible();
  await expect(boxNext).toHaveValue(typed);
  await expect(next.locator('[data-pkc-region="status"]')).toContainText('保存していない編集を戻しました');
  // 🔴 戻しただけでは何も書いていない:読む面の「予定」の章は元のまま
  await expect(next.locator('[data-pkc-field="detail-body"]')).not.toContainText('パンを足した');
  expect(errors).toEqual([]);
});
