/**
 * 🔴 **ブラウザの AI(WebMCP)に渡す道具 7 本**(#1407 段① / 段④ / #2119 セクション B)。
 *
 * ## なぜ実ブラウザで見るのか
 *
 * unit(happy-dom)は「許可の門」「道具の定義」「登録の条件」を別々に見ている。
 * ここで守るのは**それらが 1 本につながったときの user の動線**:
 *   AI が呼ぶ → PKC3 の中にダイアログが出る(フォーカスは「許さない」)→ 答える →
 *   結果が AI へ返る / 設定の一覧が(画面を描き直さずに)変わる /
 *   作った物が左の一覧に出て、読んでいたノートは動かない。
 *
 * ## 差し込み(⚠ 本物の WebMCP ではない)
 *
 * この箱の Chromium は 141 で、本物の `document.modelContext` は無い
 * (WebMCP は Chrome 149 の Origin Trial)。だから `addInitScript` で
 * **入口を模した最小の物**を置く:
 *  - `registerTool(tool, { signal })` … tools を Map に積み、`signal` の abort で消す
 *  - `getTools()` … いま積まれている物
 *  - `executeTool(tool, input)` … `tool.execute(input, { signal })` を呼ぶ
 * ⚠ 言えるのは「アプリの側の登録・許可・結果の返し方」まで。**本物のブラウザが
 * AI からこの入口を呼ぶ経路**は見ていない(実機の Chrome で確かめる物)。
 *
 * 🔑 起動は 3 つ(OFF の起動 → 旧フラグの引き継ぎを見る再読み込み → 2 枚目のタブ)。
 * #2119 で切替はフラグから設定(「許可」の「ブラウザの AI 連携を有効にする」)へ昇格し、**その場で効く**
 * ようになった ── OFF の起動の中で、チェックを入れる → 7 本 / 外す → 0 本(取り消し)まで見る。
 */
import { createServer } from 'node:http';
import { test, expect, type Page } from '@playwright/test';
import {
  gotoApp,
  bootedHere,
  clickReal,
  createEntry,
  dismissAnnounce,
  collectPageErrors,
  useSplitEditor,
  writesLanded,
} from './helpers';

const FLAGS_KEY = 'pkc3.flags';
const WEBMCP_KEY = 'pkc3.webmcp';
const ALL_TOOLS = [
  'pkc_append_note',
  'pkc_create_note',
  'pkc_inspect_note',
  'pkc_list_tags',
  'pkc_read_note',
  'pkc_read_note_data',
  'pkc_search_notes',
];
const GRANTS_KEY = 'pkc3.agent-grants';
const MARKER = 'zqmarker7391';

/** 入口を模した差し込み。⚠ 全 frame で走る(sandbox の frame には要らない ── top だけに置く)。 */
async function installModelContext(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    interface Tool {
      name: string;
      execute: (input: unknown, options: { signal: AbortSignal }) => Promise<unknown>;
    }
    const tools = new Map<string, Tool>();
    const modelContext = {
      registerTool(tool: Tool, options?: { signal?: AbortSignal }) {
        if (tools.has(tool.name)) throw new Error(`重複した道具: ${tool.name}`);
        tools.set(tool.name, tool);
        options?.signal?.addEventListener('abort', () => tools.delete(tool.name), { once: true });
        return Promise.resolve(undefined);
      },
      getTools() {
        return Promise.resolve([...tools.values()].map((t) => ({ name: t.name })));
      },
      executeTool(tool: Tool | string, input: unknown) {
        const name = typeof tool === 'string' ? tool : tool.name;
        const t = tools.get(name);
        if (t === undefined) return Promise.reject(new Error(`未登録: ${name}`));
        return t.execute(input, { signal: new AbortController().signal });
      },
    };
    Object.defineProperty(document, 'modelContext', { value: modelContext, configurable: true });
    const w = window as unknown as Record<string, unknown>;
    /** 待たずに投げる。結果は `__mcpResult` で取る。 */
    w.__mcpCall = (name: string, input: unknown) => {
      w.__mcpPending = modelContext.executeTool(name, input);
    };
    w.__mcpResult = () => w.__mcpPending;
  });
}

/** 登録されている道具の名前(昇順)。 */
async function toolNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const mc = (document as unknown as { modelContext: { getTools: () => Promise<{ name: string }[]> } })
      .modelContext;
    return (await mc.getTools()).map((t) => t.name).sort();
  });
}

/** 待たずに投げる(ダイアログが出てから答えるため)。 */
async function callNoWait(page: Page, name: string, input: unknown): Promise<void> {
  await page.evaluate(
    ([n, i]) => {
      (window as unknown as { __mcpCall: (a: string, b: unknown) => void }).__mcpCall(n as string, i);
    },
    [name, input] as const,
  );
}

interface McpResult {
  isError?: boolean;
  content: { type: string; text: string }[];
}

async function takeResult(page: Page): Promise<McpResult> {
  return page.evaluate(
    () => (window as unknown as { __mcpResult: () => Promise<McpResult> }).__mcpResult(),
  );
}

function textOf(r: McpResult): string {
  return r.content.map((c) => c.text).join('\n');
}

/** ダイアログの 4 択。⚠ 「許さない」は取り消し側(`dialog-cancel`)、あとの 3 つは行(#1852 P1 / 依頼 363 で「この相手は断る」が増えた)。 */
const ASK_NOTE = '[data-pkc-field="pick-agent-grant-note"]';
const ASK_ROW = '[data-pkc-field="pick-agent-grant"]';
const ASK_DENY = '[data-pkc-field="dialog-cancel"]';

async function expectAsk(page: Page, noteHas: string): Promise<void> {
  const note = page.locator(ASK_NOTE);
  await expect(note, '許可のダイアログが出ていない').toBeVisible();
  await expect(note, 'ダイアログの 1 行目に何をしようとしているかが出ていない').toContainText(noteHas);
  expect(
    await page.locator(ASK_ROW).allTextContents(),
    'ダイアログの選び口が「この 1 回だけ」「常に許す」「この相手は断る」ではない',
  ).toEqual(['この 1 回だけ', '常に許す', 'この相手は断る(次に起動するまで)']);
  await expect(page.locator(ASK_DENY)).toHaveText('許さない');
}

test('🔴 WebMCP: OFF では登録されず / 設定のチェックでその場で 7 本・外すと 0 本 / 旧フラグを引き継ぐ / 許可のダイアログ → 結果 / 作っても選択は動かず / 取り消すとまた聞く / 2 枚目のタブには無い', async ({
  page,
  context,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await useSplitEditor(page);
  await installModelContext(page);

  // ── 1. 既定はオフ: 入口は在るのに、登録されない ──
  await gotoApp(page);
  expect(await toolNames(page), '既定がオフなのに道具が登録された').toEqual([]);
  await dismissAnnounce(page);

  // ── 2. 設定 → 許可 の「ブラウザの AI(WebMCP)」: オフの 1 行 → チェックでその場で 7 本 → 外すと 0 本(#2119) ──
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  const agents = page.locator('[data-pkc-region="settings-agents"]');
  const status1 = agents.locator('[data-pkc-field="agent-tab-status"]');
  await expect(status1).toHaveText('このタブ: オフです(上のチェックを入れると使えます)');
  const enable = agents.locator('[data-pkc-field="agent-webmcp-enabled"]');
  await expect(enable).not.toBeChecked();
  // 🔴 許可の画面が 5 幅で崩れない・横にはみ出さない(カードの右端が画面の中、カードの中身がカードの中)
  for (const width of [390, 720, 950, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(agents, `${String(width)}px で許可の節が見えない`).toBeVisible();
    const over = await page.evaluate(() => {
      const out: string[] = [];
      const vw = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth > vw + 1) out.push(`文書 ${String(document.documentElement.scrollWidth)} > ${String(vw)}`);
      const cards = document.querySelectorAll<HTMLElement>('[data-pkc-region="settings-permissions"] > section');
      if (cards.length < 5) out.push(`カードが ${String(cards.length)} 枚`);
      for (const c of cards) {
        const r = c.getBoundingClientRect();
        const name = c.getAttribute('data-pkc-region') ?? '?';
        if (r.right > vw + 1) out.push(`${name} の右端 ${String(Math.round(r.right))} > ${String(vw)}`);
        if (c.scrollWidth > c.clientWidth + 1) out.push(`${name} の中身 ${String(c.scrollWidth)} > ${String(c.clientWidth)}`);
      }
      return out;
    });
    expect(over, `${String(width)}px で横にはみ出した`).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await clickReal(page, enable);
  await expect
    .poll(() => toolNames(page), { message: 'チェックを入れても、その場で 7 本が登録されない', timeout: 15_000 })
    .toEqual(ALL_TOOLS);
  await expect(status1).toHaveText('このタブ: 使えます');
  await clickReal(page, enable);
  await expect
    .poll(() => toolNames(page), { message: 'チェックを外しても道具が残っている(取り消せない)' })
    .toEqual([]);
  await expect(status1).toContainText('オフです');
  await clickReal(page, '[data-pkc-action="close-pane"]');

  // ── 2b. 旧フラグ agent.webmcp をオンにしていた端末: 設定の鍵が無ければ引き継いでオン(#2119) ──
  await page.evaluate(
    ([k, w]) => {
      localStorage.removeItem(w);
      localStorage.setItem(k, JSON.stringify({ 'agent.webmcp': true }));
    },
    [FLAGS_KEY, WEBMCP_KEY] as const,
  );
  await page.reload();
  await bootedHere(page);
  await expect
    .poll(() => toolNames(page), { message: '旧フラグを引き継いだメインのタブで 7 本が登録されない', timeout: 15_000 })
    .toEqual(ALL_TOOLS);
  expect(await page.evaluate((w) => localStorage.getItem(w), WEBMCP_KEY), '引き継いだ値を設定へ書き移していない').toBe('1');
  // ⚠ お知らせは 1. で既読にした(同じタブ)── 読み込み直しても出ない

  // 設定 → システム → 許可 の節:「このタブ: 使えます」。許したことはまだ無い。
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(agents.locator('[data-pkc-field="agent-webmcp-enabled"]')).toBeChecked();
  await expect(agents.locator('[data-pkc-field="agent-tab-status"]')).toHaveText('このタブ: 使えます');
  await expect(agents.locator('[data-pkc-field="agent-list"]')).toContainText('まだ許したことはありません');
  await clickReal(page, '[data-pkc-action="close-pane"]');

  // ── 3. ノートを 2 件作る。目印の語は 1 件目だけ。**最後に作った 2 件目を読んでいる**状態にする ──
  await createEntry(page, 'text');
  // 🔴 #2119: データセットとビューも置く(構造とデータを読む道具を、本物の SQLite の評価まで通す)
  await page
    .locator('[data-pkc-field="editor-body"]')
    .fill(
      [
        '# 探される側',
        '',
        `${MARKER} が入った本文`,
        '',
        '```csv name=売上',
        '月,金額',
        '1,10',
        '1,5',
        '2,20',
        '```',
        '',
        '```sql view=月別',
        'SELECT 月, sum(金額) AS 合計 FROM 売上 GROUP BY 月 ORDER BY 月',
        '```',
      ].join('\n'),
    );
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-field="detail-body"] h1')).toContainText('探される側');
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-body"]').fill('# 読んでいる側\n\n別の本文');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  const reading = page.locator('[data-pkc-field="detail-body"] h1');
  await expect(reading).toContainText('読んでいる側');
  await writesLanded(page);
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows, '前提: 一覧に 2 件').toHaveCount(2);

  // ── 4. search を**待たずに**投げる → 中にダイアログ。焦点は「許さない」 ──
  await callNoWait(page, 'pkc_search_notes', { query: MARKER });
  await expectAsk(page, `『${MARKER}』`);
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-pkc-field') ?? null),
    '最初の焦点が「許さない」に無い(打鍵の最中に出ても通す側を押さない)',
  ).toBe('dialog-cancel');

  // ── 5. 「許さない」→ isError・断りの字・台帳は空のまま ──
  await clickReal(page, ASK_DENY);
  await expect(page.locator(ASK_NOTE)).toBeHidden();
  const denied = await takeResult(page);
  expect(denied.isError, '断ったのに isError でない').toBe(true);
  expect(textOf(denied)).toContain('ユーザーが許可しませんでした');
  expect(
    await page.evaluate((k) => localStorage.getItem(k), GRANTS_KEY),
    '断ったのに許可が台帳に残った',
  ).toBeNull();

  // ── 6. もう一度 → 「常に許す」→ 目印のノートの body が返る。設定の一覧は**描き直さずに**変わる ──
  //    (設定の面を開いたまま呼ぶ ── 手で render を呼ばない)
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(agents.locator('[data-pkc-field="agent-list"]')).toContainText('まだ許したことはありません');
  await callNoWait(page, 'pkc_search_notes', { query: MARKER });
  await expectAsk(page, `『${MARKER}』`);
  await clickReal(page, `${ASK_ROW}[data-pkc-agent-grant-index="1"]`);
  await expect(page.locator(ASK_NOTE)).toBeHidden();
  const found = await takeResult(page);
  expect(found.isError, `検索が失敗した: ${textOf(found)}`).toBeFalsy();
  const foundJson = JSON.parse(textOf(found)) as {
    notes: { id: string; title: string; body: string }[];
  };
  expect(foundJson.notes, '目印のノートがちょうど 1 件見つかる').toHaveLength(1);
  expect(foundJson.notes[0]!.body, 'body に本文が入っていない').toContain(MARKER);
  const foundId = foundJson.notes[0]!.id;
  // ⚠ 題名は本文の見出しではなく作ったときの既定(「日付 ノート N」)── 期待値は検索の答えから引く
  const foundTitle = foundJson.notes[0]!.title;
  const readRow = agents.locator('li[data-pkc-agent-scope="read"]');
  await expect(readRow, '「探す・読む」の行が(描き直さずに)出ていない').toBeVisible();
  await expect(readRow.locator('[data-pkc-field="agent-scope-name"]')).toHaveText('ノートを探す・読む');
  await expect(readRow.locator('[data-pkc-action="revoke-agent"]')).toHaveText('許可を取り消す');
  await clickReal(page, '[data-pkc-action="close-pane"]');

  // ── 7. 常に許す済みの範囲 → ダイアログ無しで返る(read / list_tags) ──
  await callNoWait(page, 'pkc_read_note', { id: foundId });
  const readRes = await takeResult(page);
  expect(readRes.isError, `読めなかった: ${textOf(readRes)}`).toBeFalsy();
  expect(textOf(readRes)).toContain(MARKER);
  await expect(page.locator(ASK_NOTE), '常に許したのにダイアログが出た').toBeHidden();
  await callNoWait(page, 'pkc_list_tags', {});
  const tagsRes = await takeResult(page);
  expect(tagsRes.isError, `タグの一覧が失敗した: ${textOf(tagsRes)}`).toBeFalsy();
  expect(JSON.parse(textOf(tagsRes))).toHaveProperty('tags');
  await expect(page.locator(ASK_NOTE)).toBeHidden();

  // ── 7b. 構造とデータを読む(#2119)── 同じ「探す・読む」の許可で、ダイアログ無し。ビューは本物の SQLite で評価する ──
  await callNoWait(page, 'pkc_inspect_note', { lid: foundId });
  const inspected = await takeResult(page);
  expect(inspected.isError, `構造を読めなかった: ${textOf(inspected)}`).toBeFalsy();
  const ins = JSON.parse(textOf(inspected)) as {
    headings: { text: string; line: number }[];
    dataflow: { datasets: { name: string }[]; views: { name: string; deps: string[] }[] };
  };
  expect(ins.headings[0]).toMatchObject({ text: '探される側', line: 1 });
  expect(ins.dataflow.datasets.map((d) => d.name)).toEqual(['売上']);
  expect(ins.dataflow.views).toMatchObject([{ name: '月別', deps: ['売上'] }]);
  await callNoWait(page, 'pkc_read_note_data', { lid: foundId, kind: 'view', name: '月別' });
  const viewRes = await takeResult(page);
  expect(viewRes.isError, `ビューを読めなかった: ${textOf(viewRes)}`).toBeFalsy();
  expect(JSON.parse(textOf(viewRes))).toMatchObject({
    name: '月別',
    columns: ['月', '合計'],
    rows: [
      [1, 15],
      [2, 20],
    ],
    truncated: false,
    returnedRows: 2,
  });
  // 🔴 任意の SQL は受けない
  await callNoWait(page, 'pkc_read_note_data', { lid: foundId, kind: 'view', sql: 'SELECT 1' });
  const sqlRes = await takeResult(page);
  expect(sqlRes.isError).toBe(true);
  expect(JSON.parse(textOf(sqlRes))).toMatchObject({ error: { code: 'sql-not-accepted' } });
  await expect(page.locator(ASK_NOTE), '常に許したのにダイアログが出た').toBeHidden();

  // ── 8. create → 作る側のダイアログ(別の範囲なので聞く)。選択は動かず、一覧が 1 件増え、知らせに「開く」 ──
  await callNoWait(page, 'pkc_create_note', { title: 'AI が作った', body: 'AI の本文' });
  await expectAsk(page, '『AI が作った』というノートを作ろう');
  await clickReal(page, `${ASK_ROW}[data-pkc-agent-grant-index="0"]`); // この 1 回だけ
  await expect(page.locator(ASK_NOTE)).toBeHidden();
  const made = await takeResult(page);
  expect(made.isError, `作れなかった: ${textOf(made)}`).toBeFalsy();
  expect(JSON.parse(textOf(made)) as { id: string }).toHaveProperty('id');
  await expect(rows, '作ったノートが左の一覧に増えていない').toHaveCount(3);
  await expect(reading, '作ったら読んでいたノートが動いた(選択が奪われた)').toContainText('読んでいる側');
  const status = page.locator('[data-pkc-region="status"]');
  await expect(status).toContainText('ブラウザの AI がノートを作りました');
  await expect(page.locator('[data-pkc-field="status-open"]'), '知らせに「開く」が無い').toBeVisible();
  // 「この 1 回だけ」は憶えない ── もう一度作るとまた聞く
  await callNoWait(page, 'pkc_create_note', { title: 'AI が作った 2', body: '二つ目' });
  await expectAsk(page, '『AI が作った 2』');
  await clickReal(page, `${ASK_ROW}[data-pkc-agent-grant-index="0"]`);
  const made2 = await takeResult(page);
  expect(made2.isError, `2 回目が作れなかった: ${textOf(made2)}`).toBeFalsy();
  await expect(rows).toHaveCount(4);
  await expect(reading).toContainText('読んでいる側');
  const ledger = JSON.parse(
    (await page.evaluate((k) => localStorage.getItem(k), GRANTS_KEY)) ?? '{}',
  ) as { read?: { always?: boolean }; write?: { always?: boolean } };
  expect(ledger.read?.always, '「常に許す」が台帳に残っていない').toBe(true);
  expect(ledger.write?.always, '「この 1 回だけ」が write の許可として台帳に残った').not.toBe(true);

  // ── 8b. append(#1407 段④)→ 書き足す側のダイアログ(write)。末尾に足され、選択は動かない。
  //    disk に着いたかは read で読み直して見る(read は「常に許す」済み ── ダイアログ無し)
  await callNoWait(page, 'pkc_append_note', { id: foundId, text: 'AI が足した続き' });
  await expectAsk(page, `『${foundTitle}』の末尾に書き足そう`);
  await clickReal(page, `${ASK_ROW}[data-pkc-agent-grant-index="0"]`); // この 1 回だけ
  await expect(page.locator(ASK_NOTE)).toBeHidden();
  const appended = await takeResult(page);
  expect(appended.isError, `書き足せなかった: ${textOf(appended)}`).toBeFalsy();
  expect(JSON.parse(textOf(appended))).toEqual({ id: foundId, title: foundTitle });
  await expect(reading, '書き足したら読んでいたノートが動いた').toContainText('読んでいる側');
  await callNoWait(page, 'pkc_read_note', { id: foundId });
  const reread = JSON.parse(textOf(await takeResult(page))) as { body: string };
  expect(reread.body, '書き足した字が本文の末尾に無い').toMatch(/AI が足した続き\s*$/u);
  expect(reread.body, '書き足したら元の本文が消えた').toContain(MARKER);

  // ── 9. 許可を取り消す → 一覧から消え、search はまた聞く ──
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await clickReal(page, readRow.locator('[data-pkc-action="revoke-agent"]'));
  // 台帳からも消えている
  expect(
    JSON.parse((await page.evaluate((k) => localStorage.getItem(k), GRANTS_KEY)) ?? '{}') as {
      read?: { always?: boolean };
    },
    '取り消したのに台帳に read が残っている',
  ).not.toHaveProperty('read.always', true);
  await expect(readRow, '取り消したのに一覧に残っている').toHaveCount(0);
  await clickReal(page, '[data-pkc-action="close-pane"]');
  await callNoWait(page, 'pkc_search_notes', { query: MARKER });
  await expectAsk(page, `『${MARKER}』`);
  await clickReal(page, ASK_DENY);
  expect((await takeResult(page)).isError).toBe(true);

  // ── 10. 2 枚目のタブ(follower)では 0 本・設定は「メインのタブではありません」 ──
  const pageB = await context.newPage();
  const errorsB = collectPageErrors(pageB);
  await useSplitEditor(pageB);
  await installModelContext(pageB);
  await gotoApp(pageB);
  // 🔴 2026-11-23: 本体経由の印は「メッセージ」の入口の説明に出る(画面下の常設の行を廃止した)
  await expect(pageB.locator('[data-pkc-field="message-entry"]').first()).toHaveAttribute('aria-label', /保存はメインのタブ経由/);
  expect(await toolNames(pageB), '2 枚目のタブにも道具が登録された').toEqual([]);
  // ⚠ お知らせは 1 枚目で既読にした(同じ profile)── 2 枚目には出ない
  await clickReal(pageB, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(
    pageB.locator('[data-pkc-region="settings-agents"] [data-pkc-field="agent-tab-status"]'),
  ).toContainText('メインのタブではありません');
  // メインのタブの登録は 2 枚目のタブに左右されない
  expect(await toolNames(page)).toHaveLength(7);

  expect(errors, 'pageerror が出た(1 枚目)').toEqual([]);
  expect(errorsB, 'pageerror が出た(2 枚目)').toEqual([]);
});

/**
 * 🔴 **段⑥: 組み込み先のページの AI**(#1407)。
 *
 * 別の origin のページ(親)が PKC3 を iframe に入れ、AI の道具を使う物語を、実ブラウザで通す:
 *   許可リストに無い間は `tools/list` も `tools/call` も断られる → 許可リストに入れる →
 *   `tools/list` が 7 本返る → 作る(ダイアログに親の origin がそのまま出る)→ 探す・読む(「常に許す」)→
 *   題名が返る → 設定の一覧に「親の origin の行」→ 取り消す → 登録が畳まれ、次の依頼はまた聞かれる。
 *
 * ## 差し込み(⚠ 本物の WebMCP の `exposedTo` ではない)
 *
 * 親は同じ context の別 origin(`http://localhost:<port+7>`)で、**route で HTML を返す**(サーバ不要)。
 * iframe の中の PKC3 にだけ、`registerTool` の記録を取る模した入口を置く。言えるのは
 * 「アプリが `exposedTo: [親の origin]` で登録し、取り消しで signal を abort する」まで。
 * ⚠ Chromium 141 に本物の `getTools({ fromOrigins })` は無い ── **本物のブラウザが親の AI から
 * 呼ぶ経路**は見ていない(実機の Chrome で確かめる物)。JSON-RPC の道は本物どうしで通る。
 * ⚠ iframe の中の操作は `clickReal`(page の座標)ではなく frame の locator で押す。
 */
test('🔴 WebMCP 段⑥: 組み込み先の AI ── 許可リストの外は断る / 許すと 7 本 / origin 名指しのダイアログ / 取り消しで畳む', async ({
  page,
  baseURL,
}) => {
  const errors = collectPageErrors(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  const PKC = new URL(baseURL!).origin;
  const PARENT = `http://localhost:${String(Number(new URL(baseURL!).port) + 7)}`;
  const MARK = 'zqembed5528';

  // 親のページ: iframe と、postMessage で依頼する小さな窓口。
  // ⚠ `page.route` で返すと iframe の読み込みが `ERR_ABORTED` になった(実測)── 本物の server で返す
  const parentHtml = `<!doctype html><title>親</title><body style="margin:0">
<iframe id="f" src="${PKC}/" style="width:100vw;height:100vh;border:0"></iframe>
<script>
const PKC=${JSON.stringify(PKC)};let n=0;const pend=new Map();
// ⚠ 許可リストの外への断りは id が null(中身を見る前に断るので id を読んでいない)── 待っている 1 件の答えとして渡す
addEventListener('message',e=>{if(e.origin!==PKC)return;const d=e.data;if(!d)return;
  const k=d.id===null?pend.keys().next().value:d.id;
  if(k!==undefined&&pend.has(k)){const f=pend.get(k);pend.delete(k);f(d);}});
window.rpc=(method,params,ms)=>new Promise(res=>{const id=++n;
  const t=setTimeout(()=>{pend.delete(id);res(null);},ms||30000);
  pend.set(id,d=>{clearTimeout(t);res(d);});
  document.getElementById('f').contentWindow.postMessage({jsonrpc:'2.0',id,method,params},PKC);});
</script></body>`;
  const parentServer = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(parentHtml);
  });
  await new Promise<void>((ok) => parentServer.listen(Number(new URL(PARENT).port), ok));
  try {
    // iframe の中の PKC3 だけ: 設定「ブラウザの AI 連携を有効にする」と埋め込みのフラグを立て、WebMCP の登録を記録する入口を置く
    await page.addInitScript((pkc: string) => {
      if (location.origin !== pkc || window.top === window) return;
      try {
        localStorage.setItem('pkc3.webmcp', '1');
        localStorage.setItem('pkc3.flags', JSON.stringify({ 'transport.embed': true }));
      } catch {
        return;
      }
      const reg: Array<{ name: string; exposedTo: string[] | undefined; signal: AbortSignal | undefined }> = [];
      (window as unknown as Record<string, unknown>).__reg = reg;
      Object.defineProperty(document, 'modelContext', {
        configurable: true,
        value: {
          registerTool(tool: { name: string }, o?: { signal?: AbortSignal; exposedTo?: string[] }) {
            reg.push({ name: tool.name, exposedTo: o?.exposedTo, signal: o?.signal });
            return Promise.resolve(undefined);
          },
        },
      });
    }, PKC);

    await page.goto(`${PARENT}/p.html`, { waitUntil: 'commit' });
    await expect
      .poll(() => page.frames().some((f) => f.url().startsWith(PKC)), { timeout: 20_000 })
      .toBe(true);
    const frame = page.frames().find((f) => f.url().startsWith(PKC))!;
    await frame.waitForFunction(
      () => document.querySelector('[data-pkc-boot]')?.getAttribute('data-pkc-boot') === 'ready',
      undefined,
      { timeout: 40_000 },
    );
    // 🔴 #1569: 組み込み先の iframe は、初回訪問の「分離のための読み直し」で起動の 2〜3 秒後に
    //    丸ごと作り直されていた(開いた設定が閉じ、AI の許可のダイアログも消える)。
    //    作り直されたら window の印が消える ── 印を置いてから、読み直しが起きうる時間を待つ
    await frame.evaluate(() => {
      (window as unknown as Record<string, unknown>).__noReload = true;
    });
    await frame.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await frame.waitForTimeout(4000);
    const notReloaded = () =>
      frame.evaluate(() => (window as unknown as Record<string, unknown>).__noReload === true);
    expect(await notReloaded(), '組み込み先の iframe が起動の後に勝手に読み直された(#1569)').toBe(true);

    interface Rpc {
      id?: number;
      result?: { tools?: { name: string }[]; methods?: string[]; content?: { text: string }[]; isError?: boolean };
      error?: { code: number; message: string };
    }
    const rpc = (method: string, params?: unknown, ms?: number): Promise<Rpc | null> =>
      page.evaluate(
        ([m, p, t]) =>
          (window as unknown as { rpc: (a: string, b: unknown, c: number) => Promise<Rpc | null> }).rpc(
            m as string,
            p,
            t as number,
          ),
        [method, params, ms] as const,
      );
    const regOf = () =>
      frame.evaluate(() =>
        (
          window as unknown as { __reg: Array<{ name: string; exposedTo?: string[]; signal?: AbortSignal }> }
        ).__reg
          // ⚠ exposedTo の無い登録は、iframe 自身のページ向け(段①のもの)── 段⑥が見るのは exposedTo つきだけ
          .filter((r) => r.exposedTo !== undefined)
          .map((r) => ({ name: r.name, exposedTo: r.exposedTo ?? null, aborted: r.signal?.aborted ?? null })),
      );
    const ls = (k: string) => frame.evaluate((key) => localStorage.getItem(key), k);

    // ── 1. 許可リストが空 ── 窓口は生きているが、道具の道は断る ──
    await expect
      .poll(async () => (await rpc('pkc.ping', undefined, 500))?.error?.code, { timeout: 15_000 })
      .toBe(-32001);
    expect((await rpc('tools/list'))?.error?.code, '許可リストの外なのに tools/list が通った').toBe(-32001);
    expect(
      (await rpc('tools/call', { name: 'pkc_search_notes', arguments: { query: MARK } }))?.error?.code,
      '許可リストの外なのに tools/call が通った',
    ).toBe(-32001);
    expect(await regOf(), '許していないのに WebMCP へ登録された').toEqual([]);

    // ── 2. 許可リストに親を入れる ── 🔴 開発者ツールではなく、設定の画面から(#1407)。窓口は呼ぶたびに読む ──
    //    後ろ(パス)の付いたアドレスを入れても origin に落ちる。断る入力は保存を変えず、理由が 1 行出る
    await frame.locator('[data-pkc-action="set-view"][data-pkc-view="settings"]').click();
    const embedInput = frame.locator('[data-pkc-field="embed-origin-input"]');
    const embedResult = frame.locator('[data-pkc-field="embed-origin-result"]');
    await embedInput.fill('http://example.com');
    await frame.locator('[data-pkc-field="embed-origin-add"]').click();
    await expect(embedResult, 'http:// を断る理由が出ていない').toContainText('https:// で始まるアドレスだけ');
    expect(await ls('pkc3.embed-origins'), '断った入力が保存された').toBeNull();
    expect((await rpc('tools/list'))?.error?.code, '断った入力で窓口が開いた').toBe(-32001);
    await embedInput.fill(`${PARENT}/some/path?q=1`);
    await frame.locator('[data-pkc-field="embed-origin-add"]').click();
    await expect(embedResult).toHaveText(`${PARENT} として追加しました(アドレスの後ろは使いません)`);
    expect(JSON.parse((await ls('pkc3.embed-origins')) ?? 'null'), '保存は origin だけ').toEqual([PARENT]);
    await expect(frame.locator(`li[data-pkc-embed-origin="${PARENT}"]`)).toBeVisible();
    const hello = await rpc('pkc.hello');
    expect(hello?.result?.methods).toEqual(expect.arrayContaining(['tools/list', 'tools/call']));
    const list = await rpc('tools/list');
    expect(list?.result?.tools?.map((t) => t.name).sort()).toEqual(ALL_TOOLS);
    expect(await regOf(), '何も許していない origin に登録した(道具の一覧を黙って見せた)').toEqual([]);
    await frame.locator('[data-pkc-action="close-pane"]').click();

    // ── 2b. 先に設定を開いて閉じる(#1569 の再現手順: この往復の後で開いた設定が、勝手に閉じていた) ──
    await frame.locator('[data-pkc-action="set-view"][data-pkc-view="settings"]').click();
    await frame.locator('[data-pkc-action="close-pane"]').click();

    // ── 3. 作る(この 1 回だけ)── ダイアログに親の origin がそのまま出る ──
    const frameNote = frame.locator(ASK_NOTE);
    const created = rpc('tools/call', {
      name: 'pkc_create_note',
      arguments: { title: `組み込み先 ${MARK}`, body: `${MARK} の本文` },
    });
    await expect(frameNote, '許可のダイアログが出ていない').toBeVisible({ timeout: 15_000 });
    await expect(frameNote).toContainText(
      `${PARENT} のページに組み込まれた AI が、『組み込み先 ${MARK}』というノートを作ろう`,
    );
    await frame.locator(`${ASK_ROW}[data-pkc-agent-grant-index="0"]`).click();
    const madeRes = await created;
    expect(madeRes?.result?.isError, JSON.stringify(madeRes)).toBeFalsy();
    expect(await ls('pkc3.agent-origin-grants'), '「この 1 回だけ」が台帳に残った').not.toContain('"always":true');

    // ── 4. 探す・読む(常に許す)── 題名が返る。登録は親の origin だけへ。台帳は別 ──
    const found = rpc('tools/call', { name: 'pkc_search_notes', arguments: { query: MARK } });
    await expect(frameNote).toBeVisible({ timeout: 15_000 });
    await expect(frameNote).toContainText(
      `${PARENT} のページに組み込まれた AI が、『${MARK}』でノートを探して読もう`,
    );
    await frame.locator(`${ASK_ROW}[data-pkc-agent-grant-index="1"]`).click();
    const foundRes = await found;
    expect(foundRes?.result?.isError, JSON.stringify(foundRes)).toBeFalsy();
    const notes = (
      JSON.parse(foundRes!.result!.content![0]!.text) as { notes: { title: string; body: string }[] }
    ).notes;
    expect(notes.map((n) => n.title)).toEqual([`組み込み先 ${MARK}`]);
    expect(notes[0]!.body).toContain(MARK);
    expect(JSON.parse((await ls('pkc3.agent-origin-grants')) ?? '{}')).toHaveProperty([PARENT, 'read', 'always'], true);
    expect(await ls('pkc3.agent-grants'), 'このブラウザの AI の台帳に入った(台帳が混ざった)').toBeNull();
    await expect
      .poll(async () => (await regOf()).filter((r) => r.exposedTo?.[0] === PARENT && r.aborted === false).length, {
        message: '常に許した origin だけへ exposedTo で 7 本登録される',
      })
      .toBe(7);
    expect((await regOf()).every((r) => r.exposedTo?.length === 1 && r.exposedTo[0] === PARENT)).toBe(true);
    // 許可済みなので 2 回目はダイアログ無し
    const again = await rpc('tools/call', { name: 'pkc_search_notes', arguments: { query: MARK } });
    expect(again?.result?.isError).toBeFalsy();
    await expect(frameNote, '常に許したのにダイアログが出た').toBeHidden();

    // ── 5. 設定の一覧に親の origin の行 → 取り消す → 登録が畳まれる ──
    await frame.locator('[data-pkc-action="set-view"][data-pkc-view="settings"]').click();
    // 開いた設定が居座る(読み直しや別の面の割り込みで 300ms 後に閉じない)
    await frame.waitForTimeout(1500);
    expect(await notReloaded(), '設定を開いた後に iframe が読み直された(#1569)').toBe(true);
    await expect(frame.locator('[data-pkc-action="close-pane"]'), '開いた設定が勝手に閉じた(#1569)').toBeVisible();
    const row = frame.locator(`li[data-pkc-agent-origin="${PARENT}"][data-pkc-agent-scope="read"]`);
    await expect(row, '設定の一覧に親の origin の行が出ていない').toBeVisible();
    await expect(row.locator('[data-pkc-field="agent-origin"]')).toHaveText(`${PARENT} のページの AI`);
    await row.locator('[data-pkc-action="revoke-agent"]').click();
    await expect(row, '取り消したのに一覧に残っている').toHaveCount(0);
    // ⚠ 「この 1 回だけ」で作ったときの時刻だけは残る(常に許すではない記録)── 見るのは read が消えたこと
    expect(await ls('pkc3.agent-origin-grants'), '取り消したのに read の許可が台帳に残っている').not.toContain('"read"');
    expect(
      (await regOf()).every((r) => r.aborted === true),
      '取り消したのに登録(signal)が畳まれていない',
    ).toBe(true);
    await frame.locator('[data-pkc-action="close-pane"]').click();

    // ── 6. 取り消し後の依頼はまた聞かれる。断れば本文は返らない ──
    const after = rpc('tools/call', { name: 'pkc_search_notes', arguments: { query: MARK } });
    await expect(frameNote, '取り消した後はまた聞かれる').toBeVisible({ timeout: 15_000 });
    await frame.locator(ASK_DENY).click();
    const afterRes = await after;
    expect(afterRes?.result?.isError).toBe(true);
    expect(JSON.stringify(afterRes)).toContain('ユーザーが許可しませんでした');
    expect(JSON.stringify(afterRes)).not.toContain(`${MARK} の本文`);

    // ── 7. 許可リストから外せば、また窓口で断られる ── 🔴 設定の「一覧から外す」で(#1407)
    await frame.locator('[data-pkc-action="set-view"][data-pkc-view="settings"]').click();
    const embedRow = frame.locator(`li[data-pkc-embed-origin="${PARENT}"]`);
    await expect(embedRow.locator('button')).toHaveText('一覧から外す');
    await embedRow.locator('button').click();
    await expect(embedRow, '外したのに一覧に残っている').toHaveCount(0);
    expect(JSON.parse((await ls('pkc3.embed-origins')) ?? 'null')).toEqual([]);
    expect((await rpc('tools/list'))?.error?.code).toBe(-32001);
    await frame.locator('[data-pkc-action="close-pane"]').click();

    expect(errors, 'pageerror が出た').toEqual([]);
  } finally {
    await new Promise((ok) => parentServer.close(ok));
  }
});
