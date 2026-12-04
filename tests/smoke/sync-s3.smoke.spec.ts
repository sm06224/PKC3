import { test, expect, type Browser, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { crc32 as zlibCrc32, deflateSync } from 'node:zlib';
import { gotoApp, clickReal, collectPageErrors, createEntry, dismissAnnounce, openMessagePopover } from './helpers';
import { SECRET, PASS, startMockS3 } from './mock-s3';
import { DAV_ORIGIN, DAV_PATH, fakeWebDav } from '../helpers/fake-webdav';
import { ZipWriter } from '../../src/features/export/zip-writer';
import { readZipDirectory, readZipText } from '../../src/features/import/zip-reader';

/**
 * 🔴 **S3 互換の保管先(#2000 段 4a-4。user 必須ガード)── COOP/COEP で分離した実ブラウザの 2 台から、作り物の S3 サーバを読み書きする**。
 *
 * - 作り物の S3 = この test が立てる Node の HTTP サーバ(`127.0.0.1` の別のポート = 別の origin)。中身は
 *   `tests/helpers/fake-s3.ts`(**SigV4 を node:crypto で独立に検算** ── 署名が合わなければ 403)。CORS の見出しを付ける / 付けないを切り替える。
 * - 見る物: ①分離(`crossOriginIsolated`)の下で読み書きでき、ファイルを運ばずに B へノートが届く ②認証情報の欄は接続したら空になり、
 *   localStorage・同期の記録(IndexedDB)・鍵の保管(暗号化)のどこにも平文が無い ③書く間に別の端末が書いた(412)ら上書きせずに止まる
 *   ④CORS を外すと、理由(CORS)を言って失敗する ⑤「接続を外す」で認証情報が消える(保管先のファイルは残る)。
 * - 🔴 段 4b-B(暗号化は S3 の既定オン): ⑥接続しても、パスフレーズを決めて回復キーを打ち直すまで置き場に何も書かない
 *   ⑦置き場には `.enc` と `keyring.json` だけ(平文の zip も、ノートの字も、パスフレーズ・回復キーも無い)⑧ B は回復キーで開いて受け取る
 *   ⑨画面を開き直しても、端末に置いた暗号化キーで自動で再開する / 「開くたびにパスフレーズを入れる」は、入れるまで待ち、メッセージの「いまの状態」から入れに行ける。
 */
const NOTE_TITLE = 'S3 で運ぶメモ';
const BIG_NOTE = '大きな絵のメモ';

/** 🔴 #2152: 1 MB を超える本物の PNG(無圧縮の deflate で 620×620 の乱数 RGB)── 上限 1 MB で省かれる大きさ。 */
function bigPng(w = 620, h = 620): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let x = 12345;
  for (let i = 0; i < raw.length; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    raw[i] = i % (w * 3 + 1) === 0 ? 0 : x >>> 24;
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlibCrc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
const BIG_PNG = bigPng();
/** 🔴 #2152 段 2: 64 KiB 以上・上限 1 MB 以下の本物の PNG(300×300 ≒ 264 KB)── 共有添付(`pkc3-blob-*`)へ外れる大きさ。 */
const MID_PNG = bigPng(300, 300);
const SHARED_NOTE = '共有添付のメモ';

async function device(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem('pkc3.sync', '1'));
  const page = await ctx.newPage();
  await gotoApp(page);
  return page;
}

async function openS3(page: Page): Promise<void> {
  // ⚠ 設定がもう開いているときは押さない(押すと設定を閉じて元の画面へ戻る)
  if (!(await page.locator('[data-pkc-region="settings-sync-s3"]').isVisible())) await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await expect(page.locator('[data-pkc-region="settings-sync-s3"]')).toBeAttached();
}

async function fill(page: Page, endpoint: string): Promise<void> {
  const f = (k: string) => page.locator(`[data-pkc-region="settings-sync-s3"] [data-pkc-field="sync-s3-${k}"]`);
  await f('endpoint').fill(endpoint);
  await f('bucket').fill('my notes');
  await f('region').fill('auto');
  await f('prefix').fill('pkc3/');
  await f('access-key-id').fill(SECRET.accessKeyId);
  await f('secret').fill(SECRET.secretAccessKey);
}

const status = (page: Page) => page.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-field="sync-s3-status"]');
const result = (page: Page) => page.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-field="sync-s3-result"]');

/** この端末の保存領域(localStorage・同期の記録・鍵の保管)を字にする(バイト列は latin1)。 */
async function storageText(page: Page): Promise<{ local: string; folder: string; keys: string; keyCount: number; keyNames: string[] }> {
  return page.evaluate(async () => {
    const flat = (v: unknown): string => {
      if (v instanceof ArrayBuffer) return String.fromCharCode(...new Uint8Array(v));
      if (ArrayBuffer.isView(v)) return String.fromCharCode(...new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      if (typeof v === 'object' && v !== null) return Object.values(v).map(flat).join('|');
      return String(v);
    };
    const dump = (db: string, store: string): Promise<unknown[]> =>
      new Promise((resolve) => {
        const req = indexedDB.open(db);
        // ⚠ 覗くだけ ── 無い DB を作らない(版 1 の空の DB を先に作ると、アプリの口が棚の無い DB を開く)
        req.onupgradeneeded = () => req.transaction?.abort();
        req.onsuccess = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains(store)) {
            d.close();
            resolve([]);
            return;
          }
          const g = d.transaction(store, 'readonly').objectStore(store).getAll();
          g.onsuccess = () => {
            d.close();
            resolve(g.result as unknown[]);
          };
          g.onerror = () => resolve([]);
        };
        req.onerror = () => resolve([]);
      });
    const local = Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k) ?? ''}`).join('\n');
    const boxes = await dump('pkc3-sync-keys', 'boxes');
    // 🔴 暗号化キー(段 4b)は鍵の棚に `data:<cid>` で置く(取り出せない CryptoKey)── 名前だけ控える
    const keyNames = await new Promise<string[]>((resolve) => {
      const req = indexedDB.open('pkc3-sync-keys');
      req.onupgradeneeded = () => req.transaction?.abort();
      req.onsuccess = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('keys')) {
          d.close();
          resolve([]);
          return;
        }
        const g = d.transaction('keys', 'readonly').objectStore('keys').getAllKeys();
        g.onsuccess = () => {
          d.close();
          resolve((g.result as unknown[]).map(String));
        };
        g.onerror = () => resolve([]);
      };
      req.onerror = () => resolve([]);
    });
    return { local, folder: (await dump('pkc3-sync-folder', 'folders')).map(flat).join('||'), keys: boxes.map(flat).join('||'), keyCount: boxes.length, keyNames };
  });
}


/** 人が目で見るスクリーンショット(`PKC3_SHOT_DIR` があるときだけ)。 */
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.PKC3_SHOT_DIR;
  if (dir !== undefined && dir !== '') await page.screenshot({ path: `${dir}/${name}.png` });
}

/**
 * 「今すぐ同期」を押し、**その回が終わるまで**待つ(実クリック)。
 * ⚠ 状態の字を押す前から見張り、「同期しています…」を一度見てから、終わりの字(`done`)になるのを待つ
 *   ── 前の回と同じ「最終同期 …」の字で素通りしない。
 */
async function syncAndSettle(page: Page, done: RegExp = /最終同期/): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __pkcS3Seen?: string[]; __pkcS3Obs?: MutationObserver };
    w.__pkcS3Obs?.disconnect();
    const seen: string[] = [];
    const root = document.querySelector('[data-pkc-region="settings-sync-s3"]') ?? document.body;
    const obs = new MutationObserver(() => {
      const t = document.querySelector('[data-pkc-field="sync-s3-status"]')?.textContent ?? '';
      if (seen[seen.length - 1] !== t) seen.push(t);
    });
    obs.observe(root, { subtree: true, childList: true, characterData: true });
    w.__pkcS3Seen = seen;
    w.__pkcS3Obs = obs;
  });
  await clickReal(page, '[data-pkc-region="settings-sync-s3"] [data-pkc-action="sync-folder-now"]');
  await expect
    .poll(
      () =>
        page.evaluate((src) => {
          const seen = (window as unknown as { __pkcS3Seen?: string[] }).__pkcS3Seen ?? [];
          const i = seen.findIndex((t) => t.includes('同期しています'));
          const now = document.querySelector('[data-pkc-field="sync-s3-status"]')?.textContent ?? '';
          return i >= 0 && !now.includes('同期しています') && new RegExp(src).test(now);
        }, done.source),
      { timeout: 20_000, message: `手の同期が終わらない(${done.source})` },
    )
    .toBe(true);
  await page.evaluate(() => (window as unknown as { __pkcS3Obs?: MutationObserver }).__pkcS3Obs?.disconnect());
}

const e2eField = (page: Page, name: string, kind: 's3' | 'webdav' = 's3') => page.locator(`[data-pkc-region="settings-sync-${kind}"] [data-pkc-field="${name}"]`);

/**
 * 設定 → 回復キーの窓 → 保存 → 打ち直し → 完了(実クリック)。回復キーを返す。
 * 🔴 打ち直しが合うまで「完了」が押せないこと・保存のファイルに回復キーが入ることもここで見る。
 */
async function setupEncryption(page: Page, opts: { ask?: boolean; kind?: 's3' | 'webdav' } = {}): Promise<string> {
  const kind = opts.kind ?? 's3';
  const e2eField = (p: Page, name: string) => p.locator(`[data-pkc-region="settings-sync-${kind}"] [data-pkc-field="${name}"]`);
  await expect(e2eField(page, 'sync-e2e-setup'), '設定の欄が出ない').toBeVisible({ timeout: 20_000 });
  await e2eField(page, 'sync-e2e-pass').fill(PASS);
  await e2eField(page, 'sync-e2e-pass2').fill(PASS);
  if (opts.ask === true) await e2eField(page, 'sync-e2e-ask-setup').check();
  await e2eField(page, 'sync-e2e-setup').scrollIntoViewIfNeeded();
  await shot(page, 'e2e-1-setup');
  await clickReal(page, `[data-pkc-region="settings-sync-${kind}"] [data-pkc-action="start-sync-e2e-setup"]`);
  const keyEl = page.locator('[data-pkc-region="app-dialog"] [data-pkc-field="recovery-key"]');
  await expect(keyEl, '回復キーの窓が出ない').toBeVisible({ timeout: 20_000 });
  await shot(page, 'e2e-2-recovery-dialog');
  // 🔴 本物の Escape で閉じる = 設定をやめる(何も作らない)。入力は空に戻っているので入れ直す
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pkc-region="app-dialog"]'), 'Esc で閉じない').toBeHidden();
  await expect(e2eField(page, 'sync-e2e-result')).toContainText('何も書いていません');
  await e2eField(page, 'sync-e2e-pass').fill(PASS);
  await e2eField(page, 'sync-e2e-pass2').fill(PASS);
  if (opts.ask === true) await e2eField(page, 'sync-e2e-ask-setup').check();
  await clickReal(page, `[data-pkc-region="settings-sync-${kind}"] [data-pkc-action="start-sync-e2e-setup"]`);
  await expect(keyEl, '2 回目の回復キーの窓が出ない').toBeVisible({ timeout: 20_000 });
  const key = ((await keyEl.textContent()) ?? '').trim();
  expect(key).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
  // 保存(テキストファイル)
  const download = page.waitForEvent('download');
  await clickReal(page, '[data-pkc-field="recovery-save"]');
  const dl = await download;
  expect(dl.suggestedFilename()).toBe('pkc3-recovery-key.txt');
  expect(await readFile(await dl.path(), 'utf8'), '保存したファイルに回復キーが入る').toContain(key);
  // 打ち直し: 合うまで「完了」は押せない
  const ok = page.locator('[data-pkc-region="app-dialog"] [data-pkc-field="dialog-ok"]');
  await expect(ok).toBeDisabled();
  const retype = page.locator('[data-pkc-field="recovery-retype"]');
  await retype.fill(key.slice(0, 10));
  await expect(ok, '途中では押せない').toBeDisabled();
  await retype.fill(key.replace(/.$/, (c) => (c === '0' ? '1' : '0')));
  await expect(ok, '1 字違いでは押せない').toBeDisabled();
  await retype.fill(key.toLowerCase().replace(/-/g, ' '));
  await expect(ok, '合えば押せる(小文字・空白でも)').toBeEnabled();
  await clickReal(page, ok);
  await expect(page.locator('[data-pkc-region="app-dialog"]')).toBeHidden();
  return key;
}

test('🔴 S3 互換の保管先: 分離した実ブラウザから読み書きし、412 は上書きせずに止まり、CORS が無ければ理由を言う (#2000 段 4a-4)', async ({ browser }) => {
  test.setTimeout(120_000);
  const mock = await startMockS3();
  const A = await device(browser);
  const B = await device(browser);
  const errorsA = collectPageErrors(A);
  const errorsB = collectPageErrors(B);
  try {
    expect(await A.evaluate(() => window.crossOriginIsolated), 'COOP/COEP の分離の下で確かめる').toBe(true);

    // ── A: ノートを書いて、保管先に接続する(先に「接続の確認」── 保存しない)
    await createEntry(A, 'text');
    await A.locator('[data-pkc-field="editor-title"]').fill(NOTE_TITLE);
    await clickReal(A, '[data-pkc-action="commit-edit"]');
    await openS3(A);
    await expect(status(A)).toHaveText('使っていません');
    // 🔴 CORS の設定の例に、本当の画面の場所が入っている(unit は場所を差し替えるので、本番の読み口はここで見る)
    const origin = await A.evaluate(() => location.origin);
    const tpl = JSON.parse((await A.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-field="sync-s3-cors"]').textContent()) ?? '') as { AllowedOrigins: string[] }[];
    expect(tpl[0]!.AllowedOrigins).toEqual([origin]);
    await fill(A, mock.url);
    await clickReal(A, '[data-pkc-action="test-sync-s3"]');
    await expect(result(A)).toContainText('接続できました', { timeout: 20_000 });
    expect((await storageText(A)).keyCount, '確認だけでは保存しない').toBe(0);
    await expect(e2eField(A, 'sync-e2e-on'), '暗号化は既定でオン').toBeChecked();
    await clickReal(A, '[data-pkc-action="connect-sync-s3"]');
    // 🔴 暗号化の設定が済むまで(平文を書かずに)止まる
    await expect(status(A)).toContainText('止まっています', { timeout: 20_000 });
    await expect(e2eField(A, 'sync-e2e-status')).toContainText('パスフレーズを決めてください');
    expect(await A.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-field="sync-s3-secret"]').inputValue(), '認証情報の欄は空にする').toBe('');
    expect(await A.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-field="sync-s3-access-key-id"]').inputValue()).toBe('');
    expect([...mock.s3.objects.keys()], '🔴 設定の前: 置き場には何も無い(平文も)').toEqual([]);
    const recovery = await setupEncryption(A);
    await expect(status(A), 'A が同期しない').toContainText('最終同期', { timeout: 20_000 });
    expect([...mock.s3.objects.keys()].map((k) => k.replace(/[0-9a-f]{16}/, 'ID')).sort(), '置き場には暗号化したファイルと keyring.json だけ').toEqual(['pkc3/keyring.json', 'pkc3/pkc3-ID.pkc3-diff.zip.enc']);
    expect(mock.s3.seen.some((x) => x.method === 'PUT' && x.headers['if-none-match'] === '*'), '初めての書き込みは If-None-Match').toBe(true);
    expect(mock.s3.seen.some((x) => x.method === 'PUT' && x.url.endsWith('/keyring.json') && x.headers['if-none-match'] === '*'), 'keyring.json の初回作成は If-None-Match: *').toBe(true);
    // 🔴 置き場の中身に、ノートの字・パスフレーズ・回復キー・zip の印(PK)が無い
    const enc = [...mock.s3.objects.entries()].find(([k]) => k.endsWith('.enc'))!;
    /** A のファイルのキー(この時点で `.enc` は A の 1 つだけ)── 412 はこのキーにだけ起こす。 */
    const aEncKey = enc[0];
    expect(Buffer.from(enc[1].body).subarray(0, 8).toString(), '暗号化したファイルの印').toBe('PKC3E2E1');
    for (const [k, o] of mock.s3.objects) {
      const raw = Buffer.from(o.body);
      for (const needle of [NOTE_TITLE, PASS, recovery, recovery.replace(/-/g, '')]) expect(raw.includes(Buffer.from(needle)), `置き場 ${k} に ${needle.slice(0, 6)}…`).toBe(false);
      expect(raw.subarray(0, 4).toString('latin1'), `置き場 ${k} が平文の zip`).not.toBe('PK\x03\x04');
    }

    // ── 🔴 保存領域に認証情報の平文が無い(鍵の保管には暗号文だけ)
    const st = await storageText(A);
    expect(st.keyCount, '鍵の保管に 1 件').toBe(1);
    expect(st.keys, '空振り防止: 接続先は平文で在る').toContain('127.0.0.1');
    expect(st.keyNames.some((n) => n.startsWith('data:')), '端末に暗号化キー(取り出せない形)を置いた').toBe(true);
    for (const c of [SECRET.accessKeyId, SECRET.secretAccessKey, 'SMOKE-KEY', 'SECRET+key', PASS, recovery, recovery.replace(/-/g, '')])
      for (const [where, text] of Object.entries({ localStorage: st.local, 同期の記録: st.folder, 鍵の保管: st.keys })) expect(text, `${where} に ${c}`).not.toContain(c);

    // ── B: 同じ保管先に接続する(初めての相手なので確認が出る)── ファイルを運ばずに届く
    await expect(B.locator('[data-pkc-region="sidebar"]'), '対照群: B にはまだ無い').not.toContainText('S3 で運ぶメモ');
    // 🔴 棚の無い同じ名前の DB が先に在っても、認証情報を保存できる(段 4a-4 の smoke で踏んだ ── 版を上げて棚を足す)
    await B.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const r = indexedDB.open('pkc3-sync-keys', 1);
          r.onsuccess = () => {
            r.result.close();
            resolve();
          };
        }),
    );
    await openS3(B);
    await fill(B, mock.url);
    await clickReal(B, '[data-pkc-action="connect-sync-s3"]');
    // 🔴 置き場に暗号化キーが在る ── 設定ではなく「開く」が出る。間違いは理由を言って開かない
    await expect(e2eField(B, 'sync-e2e-unlock'), 'B に「開く」が出ない').toBeVisible({ timeout: 20_000 });
    await expect(e2eField(B, 'sync-e2e-setup')).toBeHidden();
    await e2eField(B, 'sync-e2e-unlock-secret').fill(`${PASS}-ちがう`);
    await clickReal(B, '[data-pkc-region="settings-sync-s3"] [data-pkc-action="unlock-sync-e2e"]');
    await expect(e2eField(B, 'sync-e2e-result'), '違うパスフレーズの理由を言わない').toContainText('違います', { timeout: 20_000 });
    expect(await e2eField(B, 'sync-e2e-unlock-secret').inputValue(), '読んだら空').toBe('');
    // 回復キー(小文字・ハイフン無し)で開く
    await e2eField(B, 'sync-e2e-unlock-via').selectOption('recovery');
    await e2eField(B, 'sync-e2e-unlock-secret').fill(recovery.toLowerCase().replace(/-/g, ''));
    await clickReal(B, '[data-pkc-region="settings-sync-s3"] [data-pkc-action="unlock-sync-e2e"]');
    await expect(B.locator('[data-pkc-region="app-dialog"]'), '初めての相手の確認が出ない').toBeVisible({ timeout: 20_000 });
    // ── 🔴 #2160 段 1: 初めての相手の確認に「やめる」と答える → 確認待ち 1 件 → 縦のバーの同期の LED が黄色と件数で言う。
    //   LED から開いた詳細の「今すぐ同期(確認待ち 1 件)」で確認へ直行できる(起動は増やさない ── B をそのまま使う)
    await clickReal(B, '[data-pkc-field="dialog-cancel"]');
    const led = B.locator('[data-pkc-region="rail"] [data-pkc-field="sync-indicator"]');
    await expect(led, '確認待ちで LED が黄色(pending)にならない').toHaveAttribute('data-pkc-sync-tone', 'pending', { timeout: 20_000 });
    await expect(led, 'LED の説明に確認待ちの件数が無い(色だけで伝えている)').toHaveAttribute('aria-label', '端末間の同期: 確認待ち 1 件');
    await expect(led.locator('[data-pkc-field="sync-badge"]'), 'LED に件数のバッジが出ない').toHaveText('1');
    await clickReal(B, led);
    const syncPop = B.locator('[data-pkc-region="sync-popover"]');
    await expect(syncPop, 'LED を押しても詳細が開かない(dead click)').toBeVisible();
    const popNow = syncPop.locator('[data-pkc-field="sync-popover-now"]');
    await expect(popNow).toHaveText('今すぐ同期(確認待ち 1 件)');
    await clickReal(B, popNow);
    await expect(B.locator('[data-pkc-region="app-dialog"]'), 'LED の「今すぐ同期」で確認へ進まない').toBeVisible({ timeout: 20_000 });
    await expect(syncPop, '確認のダイアログを詳細が覆う').toBeHidden();
    await clickReal(B, '[data-pkc-field="dialog-ok"]');
    await expect(status(B)).toContainText('最終同期', { timeout: 20_000 });
    await expect(led, '取り込んだあとも LED が正常(ok)へ戻らない').toHaveAttribute('data-pkc-sync-tone', 'ok', { timeout: 20_000 });
    await expect(led).toHaveAttribute('aria-label', /^端末間の同期: 正常\(最終同期 \d\d:\d\d\)$/);
    await expect(B.locator('[data-pkc-region="sidebar"]'), 'A のノートが B に届かない').toContainText(NOTE_TITLE, { timeout: 20_000 });
    expect([...mock.s3.objects.keys()].filter((k) => k.endsWith('.enc')).length, '端末ごとに 1 つ(暗号化したファイル)').toBe(2);
    expect(mock.s3.objects.size, '2 台ぶん + keyring.json').toBe(3);

    // ── 🔴 #2151: 同期の見え方 ── 通常画面(メッセージの「いまの状態」)に最終同期・確認待ちが出て、そこから「今すぐ同期」「同期の詳細」へ届く。
    //   設定の節の下に保管先のサイズ・内訳と「直近の同期」(<details>)が出る。5 幅で横はみ出し 0(起動は増やさない ── B をそのまま使う)
    const vis = B.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-region="sync-visibility"]');
    await expect(vis.locator('[data-pkc-field="sync-breakdown"]'), '保管先のサイズ・内訳が出ない').toContainText(/保管先の合計 [\d.]+ (B|KB|MB)/);
    await expect(vis.locator('[data-pkc-field="sync-breakdown"]'), '相手(A)のファイルの大きさが内訳に入らない').toContainText('相手 1 台');
    const histSummary = vis.locator('[data-pkc-field="sync-history-summary"]');
    const histCount = async (): Promise<number> => Number(/\((\d+) 件\)/.exec((await histSummary.textContent()) ?? '')?.[1] ?? '-1');
    const before2151 = await histCount();
    expect(before2151, '接続した回の記録が無い').toBeGreaterThan(0);
    expect(await vis.locator('details[data-pkc-field="sync-history"]').evaluate((d) => (d as HTMLDetailsElement).open), '記録は初期で閉じる').toBe(false);
    const pop2151 = await openMessagePopover(B);
    await expect(pop2151.locator('[data-pkc-state="folder-sync"]'), '正常時も「いまの状態」に同期の状態が出ない').toHaveText(/^端末間の同期( \d\d:\d\d|: 確認待ち \d+ 件)$/);
    const quickNow = pop2151.locator('[data-pkc-field="status-sync-now"]');
    await expect(quickNow, '「今すぐ同期」が出ない').toBeVisible();
    await expect(pop2151.locator('[data-pkc-field="status-sync-detail"]'), '「同期の詳細」が出ない').toBeVisible();
    await clickReal(B, quickNow);
    await expect.poll(histCount, { timeout: 20_000, message: '「いまの状態」の「今すぐ同期」で同期の記録が増えない(dead click)' }).toBeGreaterThan(before2151);
    if (!(await pop2151.isVisible())) await openMessagePopover(B);
    await clickReal(B, pop2151.locator('[data-pkc-field="status-sync-detail"]'));
    await expect(vis.locator('details[data-pkc-field="sync-history"]'), '「同期の詳細」で記録が開かない').toHaveJSProperty('open', true);
    await expect(vis.locator('[data-pkc-field="sync-history-list"] li').first(), '記録の行が出ない').toContainText(/手動 S3 互換: 取り込み \d+ 件/);
    await shot(B, 'sync-visibility');
    if (await pop2151.isVisible()) await B.keyboard.press('Escape');
    const WIDTHS_2151 = [390, 720, 950, 1280, 1920];
    // ⚠ スマホ幅ではお知らせが画面いっぱいに出る(`dismissAnnounce` の注記)── 幅を変える前に畳む
    if (await B.locator('[data-pkc-region="announce"]').isVisible()) await dismissAnnounce(B);
    const overflow2151 = (): Promise<number> => B.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    // 1 段目: 設定の同期の欄(内訳・開いた記録)を 5 幅で
    for (const width of WIDTHS_2151) {
      await B.setViewportSize({ width, height: 900 });
      await expect(vis, `${width}px: 設定の同期の欄が見えない`).toBeVisible();
      await vis.scrollIntoViewIfNeeded();
      expect(await overflow2151(), `${width}px: 設定の同期の欄で横にはみ出す`).toBeLessThanOrEqual(0);
      const vb = await vis.boundingBox();
      expect(vb !== null && vb.x >= 0 && vb.x + vb.width <= width + 0.5, `${width}px: 内訳・記録の欄が画面の外へはみ出す`).toBe(true);
    }
    // 2 段目: 通常画面(本文へ戻る)のメッセージの窓の「今すぐ同期」「同期の詳細」を 5 幅で
    //   ⚠ スマホ幅の設定は画面いっぱいで上のバーを隠す ── 本文へ戻ってから見る
    await clickReal(B, '[data-pkc-action="close-pane"]');
    await expect(vis).toBeHidden();
    for (const width of WIDTHS_2151) {
      await B.setViewportSize({ width, height: 900 });
      const p = await openMessagePopover(B);
      await expect(p.locator('[data-pkc-state="folder-sync"]'), `${width}px: 同期の状態が出ない`).toBeVisible();
      await expect(p.locator('[data-pkc-field="status-sync-now"]'), `${width}px: 「今すぐ同期」が出ない`).toBeVisible();
      await expect(p.locator('[data-pkc-field="status-sync-detail"]'), `${width}px: 「同期の詳細」が出ない`).toBeVisible();
      const box = await p.boundingBox();
      expect(box !== null && box.x >= 0 && box.x + box.width <= width + 0.5, `${width}px: メッセージの窓が画面の外へはみ出す`).toBe(true);
      expect(await overflow2151(), `${width}px: 横にはみ出す`).toBeLessThanOrEqual(0);
      await B.keyboard.press('Escape');
      await expect(p).toBeHidden();
    }
    // ── 🔴 #2160 段 1: 常時見える同期の LED ── 5 幅で、見えている LED を押すと詳細が開き、画面の内に収まる(横はみ出し 0)。
    //   「今すぐ同期」で同期の記録が増える(dead click でない)
    const histLen = (): Promise<number> => B.evaluate(() => (JSON.parse(localStorage.getItem('pkc3.sync-history') ?? '[]') as unknown[]).length);
    for (const width of WIDTHS_2151) {
      await B.setViewportSize({ width, height: 900 });
      const visibleLed = B.locator('[data-pkc-field="sync-indicator"]:visible');
      await expect(visibleLed, `${width}px: 見えている同期の LED が 1 つでない`).toHaveCount(1);
      await expect(visibleLed, `${width}px: LED が正常(ok)でない`).toHaveAttribute('data-pkc-sync-tone', 'ok');
      const lb = await visibleLed.boundingBox();
      expect(lb !== null && lb.x >= 0 && lb.x + lb.width <= width + 0.5 && lb.width >= 24, `${width}px: LED が画面の外・押せない大きさ`).toBe(true);
      await clickReal(B, visibleLed);
      const sp = B.locator('[data-pkc-region="sync-popover"]');
      await expect(sp, `${width}px: LED を押しても詳細が開かない`).toBeVisible();
      await expect(sp.locator('[data-pkc-field="sync-popover-state-text"]'), `${width}px: 最終同期が出ない`).toHaveText(/^端末間の同期 \d\d:\d\d$/);
      await expect(sp.locator('[data-pkc-field="sync-popover-target"]')).toContainText('接続先: S3 互換');
      await expect(sp.locator('[data-pkc-field="sync-popover-breakdown"]'), `${width}px: 内訳が出ない`).toContainText(/保管先の合計/);
      await expect(sp.locator('[data-pkc-field="sync-popover-history-list"] li').first(), `${width}px: 直近の同期が出ない`).toContainText(/S3 互換/);
      const box = await sp.boundingBox();
      expect(box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 0.5 && box.y + box.height <= 900.5, `${width}px: 同期の詳細が画面の外へはみ出す`).toBe(true);
      expect(await overflow2151(), `${width}px: 横にはみ出す`).toBeLessThanOrEqual(0);
      if (width === 1280) {
        const h0 = await histLen();
        await clickReal(B, sp.locator('[data-pkc-field="sync-popover-now"]'));
        await expect.poll(histLen, { timeout: 20_000, message: 'LED の詳細の「今すぐ同期」で同期の記録が増えない(dead click)' }).toBeGreaterThan(h0);
        await expect(sp, '確認待ちの無い「今すぐ同期」で詳細が閉じた').toBeVisible();
        await shot(B, 'sync-indicator');
      }
      await B.keyboard.press('Escape');
      await expect(sp, `${width}px: Esc で詳細が閉じない`).toBeHidden();
    }
    // スマホ幅でも「同期の詳細」から設定の記録へ届く(実クリック)
    await B.setViewportSize({ width: 390, height: 900 });
    await clickReal(B, (await openMessagePopover(B)).locator('[data-pkc-field="status-sync-detail"]'));
    await expect(vis, '390px: 「同期の詳細」で設定の同期の欄へ届かない').toBeVisible();
    await expect(vis.locator('details[data-pkc-field="sync-history"]')).toHaveJSProperty('open', true);
    await B.setViewportSize({ width: 1440, height: 900 });

    // ── 🔴 #2152: 同期に含める添付の上限 → 大型添付は目録だけ運ぶ(内訳に出る)→ 「大型添付をまとめて渡す」→ B が取り込むと絵が出る
    //   (起動は増やさない ── A・B をそのまま使う)
    await createEntry(A, 'text');
    await A.locator('[data-pkc-field="editor-title"]').fill(BIG_NOTE);
    await clickReal(A, '[data-pkc-action="commit-edit"]');
    await expect(A.locator('[data-pkc-field="detail-title"]').first(), '前提: 大型添付のノートが開いていない').toHaveText(BIG_NOTE);
    // 読む画面で添付する(本文の末尾に絵の参照が入って保存される)
    await A.setInputFiles('[data-pkc-field="attach-input"]', { name: '大きな絵.png', mimeType: 'image/png', buffer: BIG_PNG });
    const aImg = A.locator('[data-pkc-region="detail"] img[data-pkc-asset-key]').first();
    await expect(aImg, 'A の本文に添付の絵が出ない').toBeAttached({ timeout: 20_000 });
    const bigKey = await aImg.getAttribute('data-pkc-asset-key');
    expect(bigKey, 'A の本文に添付の絵が出ない').toBeTruthy();
    await openS3(A);
    const limitSel = A.locator('[data-pkc-field="sync-asset-limit-select"]');
    await expect(limitSel, '「同期に含める添付の上限」が出ない').toBeVisible();
    await expect(limitSel, '既定は制限なし').toHaveValue('none');
    await limitSel.selectOption(String(1024 * 1024));
    expect(await A.evaluate(() => localStorage.getItem('pkc3.sync-asset-limit')), '上限が端末の設定に入らない').toBe(String(1024 * 1024));
    await syncAndSettle(A);
    const visA = A.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-region="sync-visibility"] [data-pkc-field="sync-breakdown"]');
    await expect(visA, 'A の内訳に上限で省いた添付が出ない').toContainText(/上限超え省略 1 件 1\.\d MB/);
    // 設定の欄(上限・ボタン)を 5 幅で(横はみ出し 0)
    if (await A.locator('[data-pkc-region="announce"]').isVisible()) await dismissAnnounce(A);
    const limitSec = A.locator('[data-pkc-region="settings-sync-asset-limit"]');
    for (const width of [390, 720, 950, 1280, 1920]) {
      await A.setViewportSize({ width, height: 900 });
      await limitSec.scrollIntoViewIfNeeded();
      await expect(limitSec, `${width}px: 添付の上限の欄が見えない`).toBeVisible();
      expect(await A.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px: 添付の上限の欄で横にはみ出す`).toBeLessThanOrEqual(0);
      const lb = await limitSec.boundingBox();
      expect(lb !== null && lb.x >= 0 && lb.x + lb.width <= width + 0.5, `${width}px: 添付の上限の欄が画面の外へはみ出す`).toBe(true);
    }
    await A.setViewportSize({ width: 1440, height: 900 });
    // B: 同期するとノートは届くが、絵の中身は届かない(内訳に「未取得の大型添付」)
    await openS3(B);
    await syncAndSettle(B);
    await expect(B.locator('[data-pkc-region="sidebar"]'), '大型添付のノートが B に届かない').toContainText(BIG_NOTE, { timeout: 20_000 });
    await expect(vis.locator('[data-pkc-field="sync-breakdown"]'), 'B の内訳に未取得の大型添付が出ない').toContainText(/未取得の大型添付 1 件 1\.\d MB/);
    // A: 「大型添付をまとめて渡す」(この幅のパソコンの Chrome はダウンロード)
    const packDl = A.waitForEvent('download');
    await clickReal(A, '[data-pkc-action="export-asset-pack"]');
    const pack = await packDl;
    expect(pack.suggestedFilename(), 'パックの名前').toMatch(/\.pkc3-assets\.zip$/);
    const packBuf = await readFile(await pack.path());
    // B: ノートを開く(絵はまだ描けない)→ 取り込む → 開いたまま絵が出る
    await clickReal(B, `[data-pkc-region="sidebar"] :text("${BIG_NOTE}")`);
    const bImg = B.locator(`[data-pkc-region="detail"] img[data-pkc-asset-key="${bigKey}"]`).first();
    await expect(bImg, 'B で本文の絵の場所が無い').toBeAttached();
    expect(await bImg.evaluate((el) => (el as HTMLImageElement).naturalWidth), '対照: 取り込む前に絵が描けている').toBe(0);
    await B.setInputFiles('[data-pkc-field="import-input"]', { name: pack.suggestedFilename(), mimeType: 'application/zip', buffer: packBuf });
    await expect(B.locator('[data-pkc-region="notices"]'), '取り込みの結果が出ない').toContainText('追加 1 件', { timeout: 20_000 });
    await expect
      .poll(() => B.locator(`[data-pkc-region="detail"] img[data-pkc-asset-key="${bigKey}"]`).first().evaluate((el) => (el as HTMLImageElement).naturalWidth).catch(() => 0), { timeout: 20_000, message: 'パックを取り込んでも絵が描けない' })
      .toBeGreaterThan(0);
    await openS3(B);
    await expect(vis.locator('[data-pkc-field="sync-breakdown"]'), '取り込んだのに未取得の大型添付が残る').not.toContainText('未取得の大型添付');

    // ── 🔴 #2152 段 2: 共有添付 ── 64 KiB 以上・上限(1 MB)以下の添付は差分ファイルから外れ、`pkc3-blob-<sha256>.enc` に 1 度だけ置く。
    //   同じノートを直した 2 回目の同期で送り直さない / B は共有添付から受け取って絵が出る / 内訳に「共有添付」(起動は増やさない ── A・B をそのまま使う)
    await createEntry(A, 'text');
    await A.locator('[data-pkc-field="editor-title"]').fill(SHARED_NOTE);
    await clickReal(A, '[data-pkc-action="commit-edit"]');
    await expect(A.locator('[data-pkc-field="detail-title"]').first(), '前提: 共有添付のノートが開いていない').toHaveText(SHARED_NOTE);
    await A.setInputFiles('[data-pkc-field="attach-input"]', { name: '中くらいの絵.png', mimeType: 'image/png', buffer: MID_PNG });
    const midImg = A.locator('[data-pkc-region="detail"] img[data-pkc-asset-key]').first();
    await expect(midImg, 'A の本文に添付の絵が出ない').toBeAttached({ timeout: 20_000 });
    const midKey = await midImg.getAttribute('data-pkc-asset-key');
    expect(midKey).toBeTruthy();
    await openS3(A);
    await syncAndSettle(A);
    const blobKeys = (): string[] => [...mock.s3.objects.keys()].filter((k) => k.includes('pkc3-blob-'));
    expect(blobKeys().length, '共有添付が置かれない').toBe(1);
    const blobKey = blobKeys()[0]!;
    expect(blobKey, '暗号化した共有添付の名前でない(平文の共有添付を置いた)').toMatch(/^pkc3\/pkc3-blob-[0-9a-f]{64}\.enc$/);
    expect(Buffer.from(mock.s3.objects.get(blobKey)!.body).subarray(0, 8).toString(), '共有添付が暗号化されていない').toBe('PKC3E2E1');
    const reqs = (method: string, key: string): number => mock.s3.seen.filter((x) => x.method === method && decodeURIComponent(new URL(x.url).pathname) === `/my notes/${key}`).length;
    expect(reqs('PUT', blobKey)).toBe(1);
    expect(mock.s3.objects.get(aEncKey)!.body.byteLength, '差分ファイルに添付の実体が入った').toBeLessThan(MID_PNG.length);
    await expect(visA, 'A の内訳に共有添付が出ない').toContainText(/共有添付 1 件 [\d.]+ KB/);
    // A: 同じノートの題名を直して同期 ── 差分ファイルは書き直すが、共有添付は送り直さない
    const aWrites = reqs('PUT', aEncKey);
    await clickReal(A, `[data-pkc-region="sidebar"] :text("${SHARED_NOTE}")`);
    await clickReal(A, '[data-pkc-action="start-edit"]');
    await A.locator('[data-pkc-field="editor-title"]').fill(`${SHARED_NOTE}(直した)`);
    await clickReal(A, '[data-pkc-action="commit-edit"]');
    await openS3(A);
    await syncAndSettle(A);
    expect(reqs('PUT', aEncKey), '空振り防止: 直したのに差分ファイルを書いていない').toBeGreaterThan(aWrites);
    expect(reqs('PUT', blobKey), 'ノートの編集で共有添付を送り直した').toBe(1);
    // B: 同期すると共有添付から受け取り、絵が出る(⚠ 取り込みの知らせの字がボタンの上に浮くので、押す物を中央へ寄せる)
    await openS3(B);
    await B.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-action="sync-folder-now"]').evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await syncAndSettle(B);
    await expect(B.locator('[data-pkc-region="sidebar"]'), '共有添付のノートが B に届かない').toContainText(`${SHARED_NOTE}(直した)`, { timeout: 20_000 });
    expect(reqs('GET', blobKey), 'B が共有添付を 1 度だけ読まない').toBe(1);
    await expect(vis.locator('[data-pkc-field="sync-breakdown"]'), 'B の内訳に共有添付が出ない').toContainText(/共有添付 1 件 [\d.]+ KB/);
    await clickReal(B, `[data-pkc-region="sidebar"] :text("${SHARED_NOTE}(直した)")`);
    await expect
      .poll(() => B.locator(`[data-pkc-region="detail"] img[data-pkc-asset-key="${midKey}"]`).first().evaluate((el) => (el as HTMLImageElement).naturalWidth).catch(() => 0), { timeout: 20_000, message: '共有添付から受け取った絵が B で描けない' })
      .toBe(300);

    // ── 🔴 412: A が書く間に、別の端末が A のファイルを書き換えた ── 上書きせずに止まる
    //   ⚠ まず A の手の同期を**本当に終わるまで**待つ(前と同じ「最終同期 …」の字で素通りすると、その回が後で確定したノートを書いてしまい、
    //     次に押した同期には書く物が無く PUT が起きない ── フル smoke の負荷で踏んだ)
    await syncAndSettle(A);
    // 🔴 race は A のファイルのキーに限り、ノートを確定する**前**に立てる ── 無人の同期・手の同期のどちらが先に書いても 412 を踏む
    mock.race = aEncKey;
    await createEntry(A, 'text');
    await A.locator('[data-pkc-field="editor-title"]').fill('412 の間に書いたメモ');
    await clickReal(A, '[data-pkc-action="commit-edit"]');
    await openS3(A);
    await clickReal(A, '[data-pkc-region="settings-sync-s3"] [data-pkc-action="sync-folder-now"]');
    await expect(status(A), '412 で止まらない').toContainText('上書きしませんでした', { timeout: 20_000 });
    expect(mock.raced, '空振り防止: 別の端末の書き込み(412)が 1 回だけ起きた').toBe(1);
    const racer = (): { body: string; etag: string } | null => {
      const o = mock.s3.objects.get(aEncKey);
      return o === undefined ? null : { body: new TextDecoder().decode(o.body), etag: o.etag };
    };
    expect(racer(), '別の端末が書いた物が残っていない(上書きされた)').toEqual({ body: '別の端末が書いた', etag: '"racer"' });
    // 🔴 次の回(手で押す)も、相手が書いたファイルを上書きしない(読めない自分の名前のファイルは取り込めず、書く条件 If-Match が合わずに止まる)
    await syncAndSettle(A, /上書きしませんでした|止まっています/);
    expect(racer(), '次の回で別の端末の物を上書きした').toEqual({ body: '別の端末が書いた', etag: '"racer"' });
    expect(mock.raced, '2 回目の 412 は作り物が起こした物ではない').toBe(1);

    // ── CORS を外す ── 理由(CORS)を言って失敗する
    mock.cors = false;
    await fill(A, mock.url);
    await clickReal(A, '[data-pkc-action="test-sync-s3"]');
    await expect(result(A), 'CORS の理由を言わない').toContainText('CORS', { timeout: 20_000 });
    mock.cors = true;

    // ── 接続を外す ── 認証情報が消え、保管先のファイルは残る(片道にしない)
    const before = mock.s3.objects.size;
    await clickReal(A, '[data-pkc-action="disconnect-sync-s3"]');
    await expect(status(A)).toHaveText('使っていません');
    expect((await storageText(A)).keyCount, '認証情報が残っている').toBe(0);
    expect((await storageText(A)).keyNames.some((n) => n.startsWith('data:')), '暗号化キーも消えている').toBe(false);
    expect(mock.s3.objects.size, '保管先のファイルは消さない').toBe(before);

    // ── 🔴 #2160 段 2: AI ピア連携 ── 端末間の同期(暗号化)とは別の置き場で、平文で AI と差分をやり取りする(起動は増やさない ── B をそのまま使う)。
    //   ①LED は使い始めるまで出ない ②同じ置き場(pkc3/)は保存の前に断る ③別の置き場(pkc3-ai/)は暗号化なしで繋がり、範囲 0 件の間は何も書かない
    //   ④「すべてのノート」にすると平文の zip を置く(通常の置き場の暗号化したファイル・keyring.json は 1 バイトも変わらない)
    //   ⑤名乗りの無い AI の差分も確認する(自己申告・初めての相手)→ 黄色と件数 → AI の LED の「AI と今すぐ同期」で確認 → 取り込む → 緑
    //   ⑥5 幅で AI の LED と詳細が画面の内 ⑦「AI 連携をやめる」で AI の LED が消え、通常の同期はそのまま
    await B.setViewportSize({ width: 1440, height: 900 });
    const aiLed = B.locator('[data-pkc-region="rail"] [data-pkc-field="sync-indicator-ai"]');
    await expect(aiLed, '①使っていないのに AI の LED が出た').toBeHidden();
    const normalBefore = new Map([...mock.s3.objects].filter(([k]) => k.startsWith('pkc3/')).map(([k, o]) => [k, Buffer.from(o.body).toString('base64')]));
    expect(normalBefore.has('pkc3/keyring.json'), '前提: 通常の置き場が暗号化されている').toBe(true);
    await openS3(B);
    const aiSec = B.locator('[data-pkc-region="settings-sync-ai"]');
    await aiSec.locator('[data-pkc-field="sync-ai-enabled"]').scrollIntoViewIfNeeded();
    await clickReal(B, aiSec.locator('[data-pkc-field="sync-ai-enabled"]'));
    await expect(aiLed, '①AI ピア連携をオンにしても AI の LED が出ない').toBeVisible();
    await expect(aiLed).toHaveAttribute('aria-label', /^AI 連携: /);
    const aiS3 = B.locator('[data-pkc-region="settings-sync-ai-s3"]');
    const aiF = (k: string) => aiS3.locator(`[data-pkc-field="sync-s3-${k}"]`);
    const aiFill = async (prefix: string): Promise<void> => {
      await aiF('endpoint').fill(mock.url);
      await aiF('bucket').fill('my notes');
      await aiF('region').fill('auto');
      await aiF('prefix').fill(prefix);
      await aiF('access-key-id').fill(SECRET.accessKeyId);
      await aiF('secret').fill(SECRET.secretAccessKey);
    };
    await expect(aiS3.locator('[data-pkc-region="sync-ai-e2e"] [data-pkc-field="sync-e2e-on"]'), 'AI の暗号化は既定でオフ').not.toBeChecked();
    // ② 同じ置き場は断る(何も書かない)
    await aiFill('pkc3/');
    await clickReal(B, aiS3.locator('[data-pkc-action="connect-sync-s3"]'));
    await expect(aiF('result'), '②同じ置き場を断らない').toContainText('端末間の同期と同じ場所にはできません', { timeout: 20_000 });
    await expect(aiF('result'), '断りの字に接続先・秘密を出した').not.toContainText(SECRET.secretAccessKey);
    expect([...mock.s3.objects.keys()].filter((k) => !k.startsWith('pkc3/')), '②断ったのに書いた').toEqual([]);
    // ③ 別の置き場は繋がる ── 範囲が 0 件の間は何も書かない
    await aiFill('pkc3-ai/');
    await clickReal(B, aiS3.locator('[data-pkc-action="connect-sync-s3"]'));
    await expect(aiF('status'), '③AI の置き場に繋がらない').toContainText(/最終同期|同期を待っています/, { timeout: 20_000 });
    const aiKeys = (): string[] => [...mock.s3.objects.keys()].filter((k) => k.startsWith('pkc3-ai/'));
    expect(aiKeys(), '③範囲 0 件なのに AI の置き場へ書いた').toEqual([]);
    await expect(aiSec.locator('[data-pkc-field="sync-ai-scope-summary"]')).toContainText('まだ選んでいません');
    // ④ 「すべてのノート」→ 平文の zip を置く。通常の置き場は 1 バイトも変わらない
    await aiSec.locator('[data-pkc-field="sync-ai-scope-mode"]').selectOption('all');
    await clickReal(B, aiS3.locator('[data-pkc-action="sync-folder-now"]'));
    const aiDiffKeys = (): string[] => aiKeys().filter((k) => k.endsWith('.pkc3-diff.zip'));
    await expect.poll(() => aiDiffKeys().length, { timeout: 20_000, message: '④「すべて」にしても AI の置き場に書かない' }).toBe(1);
    const bAiKey = aiDiffKeys()[0]!;
    // ⚠ その回が終わるまで待つ(ファイルは先に置かれ、共有添付を置く間はまだ「同期しています…」── 次の「今すぐ同期」が押せない)
    await expect(aiF('status'), '④AI の同期の回が終わらない').toContainText('最終同期', { timeout: 20_000 });
    await expect(aiF('status')).not.toContainText('同期しています', { timeout: 20_000 });
    // 共有添付(この端末は添付つきのノートを持つ)も AI の置き場へ平文で置く(暗号化の印 `.enc` を付けない・通常の置き場の物を使い回さない)
    for (const k of aiKeys().filter((x) => x !== bAiKey)) expect(k, 'AI の置き場に知らない物').toMatch(/^pkc3-ai\/pkc3-blob-[0-9a-f]{64}$/);
    expect(bAiKey, 'AI の置き場のファイル名').toMatch(/^pkc3-ai\/pkc3-[0-9a-f]{16}\.pkc3-diff\.zip$/);
    expect(Buffer.from(mock.s3.objects.get(bAiKey)!.body).subarray(0, 4).toString('latin1'), '④AI の置き場が平文の zip でない').toBe('PK\x03\x04');
    const normalAfter = new Map([...mock.s3.objects].filter(([k]) => k.startsWith('pkc3/')).map(([k, o]) => [k, Buffer.from(o.body).toString('base64')]));
    expect(normalAfter, '④AI 連携が通常の置き場(暗号化)を書き換えた').toEqual(normalBefore);
    // ⑤ 名乗り(peerKind)の無い AI の差分を置く ── それでも確認する
    const bAiZip = new Blob([Buffer.from(mock.s3.objects.get(bAiKey)!.body)]);
    const dirZ = await readZipDirectory(bAiZip);
    const bm = JSON.parse(await readZipText(bAiZip, dirZ.find((e) => e.name === 'manifest.json')!)) as { device: string; cid: string; title: string };
    const AI_DEV = 'a2a2a2a2a2a2a2a2';
    const zw = new ZipWriter();
    await zw.add('manifest.json', [
      JSON.stringify({
        format: 'pkc3-diff', version: 3, scope: 'selective', exported_at: '2026-12-04T10:00:00.000Z', device: AI_DEV, seq: 1,
        cid: bm.cid, title: bm.title, complete: false, pairs: { [bm.device]: bm.cid }, peerLabel: 'Claude CLI',
        counts: { notes: 1, relations: 0, deletions: 0, assets: 0, total: 0 },
      }),
    ]);
    await zw.add('container.json', [
      JSON.stringify({ notes: [{ lid: 'ai-smoke-1', title: 'AI の要約メモ', archetype: 'text', parentLid: null, body: '# 要約\n\nAI が書いた本文' }], relations: [], tombstones: [], fingerprints: [], peerBase: [], assets: [], labels: [], pins: [] }),
    ]);
    mock.s3.objects.set(`pkc3-ai/pkc3-${AI_DEV}.pkc3-diff.zip`, { body: new Uint8Array(await zw.finish().arrayBuffer()), etag: '"ai-1"', mtime: new Date().toISOString() });
    await clickReal(B, aiS3.locator('[data-pkc-action="sync-folder-now"]'));
    const dlg = B.locator('[data-pkc-region="app-dialog"]');
    await expect(dlg, '⑤名乗りの無い AI の差分を確認なしで取り込もうとした').toBeVisible({ timeout: 20_000 });
    await expect(dlg, '⑤名乗りに「自己申告」と端末 ID を添えない').toContainText(`「Claude CLI」(自己申告・端末 ${AI_DEV.slice(0, 8)})`);
    await expect(dlg, '⑤初めての相手と言わない').toContainText('初めて接続する相手です');
    await clickReal(B, '[data-pkc-field="dialog-cancel"]');
    await expect(B.locator('[data-pkc-region="sidebar"]'), '⑤やめたのに取り込んだ').not.toContainText('AI の要約メモ');
    await expect(aiLed, '⑤確認待ちで AI の LED が黄色にならない').toHaveAttribute('data-pkc-sync-tone', 'pending', { timeout: 20_000 });
    await expect(aiLed).toHaveAttribute('aria-label', 'AI 連携: 確認待ち 1 件');
    await expect(aiLed.locator('[data-pkc-field="sync-badge"]')).toHaveText('1');
    await expect(led, '⑤通常の LED まで確認待ちになった').toHaveAttribute('data-pkc-sync-tone', 'ok');
    // 通常の画面から AI の LED を押す → AI の詳細 → 「AI と今すぐ同期」で確認 → 取り込む
    await clickReal(B, '[data-pkc-action="close-pane"]');
    await clickReal(B, aiLed);
    const aiPop = B.locator('[data-pkc-region="sync-popover"]');
    await expect(aiPop, 'AI の LED を押しても詳細が開かない').toBeVisible();
    await expect(aiPop).toHaveAttribute('data-pkc-sync-channel', 'ai');
    await expect(aiPop.locator('[data-pkc-field="sync-popover-scope"]')).toContainText('すべてのノート');
    await expect(aiPop.locator('[data-pkc-field="sync-popover-now"]')).toHaveText('AI と今すぐ同期(確認待ち 1 件)');
    await clickReal(B, aiPop.locator('[data-pkc-field="sync-popover-now"]'));
    await expect(dlg, 'AI の詳細の「今すぐ同期」で確認へ進まない').toBeVisible({ timeout: 20_000 });
    await clickReal(B, '[data-pkc-field="dialog-ok"]');
    await expect(B.locator('[data-pkc-region="sidebar"]'), '⑤取り込んでも AI のノートが出ない').toContainText('AI の要約メモ', { timeout: 20_000 });
    await expect(aiLed, '⑤取り込んだあとも AI の LED が緑に戻らない').toHaveAttribute('data-pkc-sync-tone', 'ok', { timeout: 20_000 });
    expect(new Map([...mock.s3.objects].filter(([k]) => k.startsWith('pkc3/')).map(([k, o]) => [k, Buffer.from(o.body).toString('base64')])).has('pkc3/keyring.json')).toBe(true);
    // ⑥ 5 幅: 見えている AI の LED が 1 つ・押すと AI の詳細が画面の内に開く / メッセージの窓とは同時に開かない
    for (const width of WIDTHS_2151) {
      await B.setViewportSize({ width, height: 900 });
      const visAi = B.locator('[data-pkc-field="sync-indicator-ai"]:visible');
      await expect(visAi, `${width}px: 見えている AI の LED が 1 つでない`).toHaveCount(1);
      // ⚠ 幅を変えた直後は並びが落ち着くまで待つ(1 回だけ測ると、移る途中の箱を拾うことがある)
      await expect.poll(async () => { const ab = await visAi.boundingBox(); return ab !== null && ab.x >= 0 && ab.x + ab.width <= width + 0.5 && ab.width >= 24 ? 'ok' : JSON.stringify(ab); }, { message: `${width}px: AI の LED が画面の外・押せない大きさ` }).toBe('ok');
      if (width === 1280) await openMessagePopover(B);
      await clickReal(B, visAi);
      await expect(aiPop, `${width}px: AI の LED を押しても詳細が開かない`).toBeVisible();
      await expect(aiPop).toHaveAttribute('data-pkc-sync-channel', 'ai');
      if (width === 1280) await expect(B.locator('[data-pkc-region="message-popover"]'), 'メッセージの窓と AI の詳細が同時に開いている').toBeHidden();
      await expect(aiPop.locator('[data-pkc-field="sync-popover-target"]')).toContainText('S3 互換');
      const pb = await aiPop.boundingBox();
      expect(pb !== null && pb.x >= 0 && pb.y >= 0 && pb.x + pb.width <= width + 0.5 && pb.y + pb.height <= 900.5, `${width}px: AI の詳細が画面の外へはみ出す`).toBe(true);
      expect(await overflow2151(), `${width}px: 横にはみ出す`).toBeLessThanOrEqual(0);
      await B.keyboard.press('Escape');
      await expect(aiPop, `${width}px: Esc で AI の詳細が閉じない`).toBeHidden();
    }
    await B.setViewportSize({ width: 1440, height: 900 });
    // ⑦ AI の詳細の「AI 連携の設定を開く」→ 「AI 連携をやめる」
    await clickReal(B, aiLed);
    await clickReal(B, aiPop.locator('[data-pkc-field="sync-popover-settings"]'));
    await expect(aiSec, '「AI 連携の設定を開く」で AI ピア連携の節へ届かない').toBeVisible();
    await aiSec.locator('[data-pkc-action="stop-sync-ai"]').scrollIntoViewIfNeeded();
    await clickReal(B, aiSec.locator('[data-pkc-action="stop-sync-ai"]'));
    await expect(aiLed, '⑦やめても AI の LED が消えない').toBeHidden({ timeout: 20_000 });
    await expect(aiSec.locator('[data-pkc-field="sync-ai-enabled"]')).not.toBeChecked();
    await expect(led, '⑦通常の同期の LED まで変わった').toHaveAttribute('data-pkc-sync-tone', 'ok');
    await expect(status(B), '⑦通常の同期の接続が外れた').toContainText(/最終同期|同期を待っています/);
    expect((await storageText(B)).keyNames.some((n) => n.startsWith('data:')), '⑦通常の同期の暗号化キーが消えた').toBe(true);
    expect(aiDiffKeys().length, '⑦やめても置き場のファイルは消さない').toBe(2);
    await shot(B, 'sync-ai-stopped');

    // ⚠ わざと起こした 412・CORS の拒否は、ブラウザが console に出す(作り物の S3 の URL への物だけ除く ── ほかの失敗は拾う)
    const mine = (e: string): boolean =>
      e.includes('/my%20notes') && /412 \(Precondition Failed\)|blocked by CORS policy|net::ERR_FAILED/.test(e);
    expect(errorsA.filter(mine).length, '対照群: わざと起こした失敗が console に出ている(除く物が実在する)').toBeGreaterThan(0);
    expect(errorsA.filter((e) => !mine(e)), `page error A: ${errorsA.join(' / ')}`).toEqual([]);
    expect(errorsB, `page error B: ${errorsB.join(' / ')}`).toEqual([]);
  } finally {
    await A.context().close();
    await B.context().close();
    await new Promise<void>((r) => mock.server.close(() => r()));
  }
});

test('🔴 暗号化キーの置き方: 端末に置けば開き直しても自動で再開 / 「開くたびにパスフレーズを入れる」は入れるまで待ち、メッセージの「いまの状態」から入れに行ける (#2000 段 4b-B)', async ({ browser }) => {
  test.setTimeout(240_000);
  const mock = await startMockS3();
  const A = await device(browser);
  const errorsA = collectPageErrors(A);
  const reopen = async (): Promise<void> => {
    await A.reload();
    await expect(A.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 20_000 });
  };
  try {
    await createEntry(A, 'text');
    await A.locator('[data-pkc-field="editor-title"]').fill(NOTE_TITLE);
    await clickReal(A, '[data-pkc-action="commit-edit"]');
    await openS3(A);
    await fill(A, mock.url);
    await clickReal(A, '[data-pkc-action="connect-sync-s3"]');
    const recovery = await setupEncryption(A);
    await expect(status(A)).toContainText('最終同期', { timeout: 20_000 });
    expect((await storageText(A)).keyNames.some((n) => n.startsWith('data:')), '既定: 暗号化キーを端末に置く').toBe(true);

    // ── 開き直し(既定)── 入れ直さずに自動で再開する
    await reopen();
    await openS3(A);
    await expect(status(A), '開き直しても自動で再開しない').toContainText('最終同期', { timeout: 30_000 });
    await expect(e2eField(A, 'sync-e2e-status')).toContainText('暗号化しています');
    await e2eField(A, 'sync-e2e-open').scrollIntoViewIfNeeded();
    await shot(A, 'e2e-3-open');

    // ── 「開くたびにパスフレーズを入れる」をオン ── 端末の暗号化キーが消える
    await e2eField(A, 'sync-e2e-ask').check();
    await expect.poll(async () => (await storageText(A)).keyNames.some((n) => n.startsWith('data:')), { timeout: 20_000, message: '置いたキーが消えない' }).toBe(false);
    await expect(status(A), 'このセッションは開いたまま').not.toContainText('止まっています');

    // ── 開き直し ── 入れるまで待つ(平文では書かない)
    const before = new Set(mock.s3.objects.keys());
    await reopen();
    const pop = await openMessagePopover(A);
    await expect(pop.locator('[data-pkc-field="popover-state-list"]'), 'いまの状態に待っている理由が出ない').toContainText('パスフレーズを入れると同期を再開します', { timeout: 30_000 });
    const go = pop.locator('[data-pkc-field="status-sync-unlock"]');
    await expect(go, '「パスフレーズを入れる」のボタンが出ない').toBeVisible();
    await shot(A, 'e2e-5-popover');
    await expect(go).toHaveText('パスフレーズを入れる');
    expect([...mock.s3.objects.keys()].sort(), '待っている間、平文も書かず増えもしない').toEqual([...before].sort());
    await clickReal(A, go);
    if (await pop.isVisible()) await A.keyboard.press('Escape');
    await expect(e2eField(A, 'sync-e2e-unlock'), '設定の「開く」へ移らない').toBeVisible({ timeout: 20_000 });
    await shot(A, 'e2e-4-unlock');
    expect(await e2eField(A, 'sync-e2e-ask-unlock').isChecked(), '「開くたびに入れる」の選び方は開き直しても残る').toBe(true);
    await e2eField(A, 'sync-e2e-unlock-secret').fill(PASS);
    await clickReal(A, '[data-pkc-region="settings-sync-s3"] [data-pkc-action="unlock-sync-e2e"]');
    await expect(status(A), '入れても再開しない').toContainText('最終同期', { timeout: 30_000 });
    expect((await storageText(A)).keyNames.some((n) => n.startsWith('data:')), '開くたびに入れる設定のままなら、置かない').toBe(false);
    const st = await storageText(A);
    for (const c of [PASS, recovery, recovery.replace(/-/g, '')]) for (const [where, text] of Object.entries({ localStorage: st.local, 同期の記録: st.folder, 鍵の保管: st.keys })) expect(text, `${where} に秘密`).not.toContain(c);
    expect(await e2eField(A, 'sync-e2e-unlock-secret').inputValue(), '欄は空').toBe('');

    // ── 🔴 #2146 段 1: 別の端末へ設定を渡す → 接続を外す → 渡したファイルと合言葉で引き継ぐ(同じ端末を受け取る側に見立てる。起動を増やさない)
    const dlg = A.locator('[data-pkc-region="app-dialog"]');
    const setupField = (f: string) => dlg.locator(`[data-pkc-field="${f}"]`);
    await A.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-action="give-sync-setup"]').evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await clickReal(A, '[data-pkc-region="settings-sync-s3"] [data-pkc-action="give-sync-setup"]');
    await expect(setupField('sync-setup-passcode'), '渡す窓が出ない').toBeVisible({ timeout: 20_000 });
    const code = ((await setupField('sync-setup-passcode').textContent()) ?? '').trim();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){4}$/);
    await expect(setupField('sync-setup-status')).toHaveText('準備ができました', { timeout: 20_000 });
    await setupField('sync-setup-e2e').check();
    await setupField('sync-setup-e2e-passphrase').fill(PASS);
    await expect(setupField('sync-setup-status')).toHaveText('準備ができました(パスフレーズも入っています)', { timeout: 20_000 });
    await shot(A, 'transfer-1-give');
    // PC の Chromium(共有を先にしない端末)はダウンロードへ倒れる
    await expect(setupField('sync-setup-file')).toHaveText('ファイルを保存');
    const pkgDl = A.waitForEvent('download');
    await clickReal(A, setupField('sync-setup-file'));
    const dlSetup = await pkgDl;
    expect(dlSetup.suggestedFilename()).toBe('pkc3-sync.pkc3-sync-setup.json');
    const pkgPath = await dlSetup.path();
    const pkgText = await readFile(pkgPath, 'utf8');
    expect(JSON.parse(pkgText)).toMatchObject({ v: 1, kind: 'pkc3-sync-setup', alg: 'PBKDF2-SHA256+AES-GCM' });
    for (const c of [SECRET.accessKeyId, SECRET.secretAccessKey, PASS, code, code.replace(/-/g, ''), 'my notes', '127.0.0.1']) expect(pkgText, `暗号文に ${c.slice(0, 6)}…`).not.toContain(c);
    await clickReal(A, setupField('dialog-ok'));
    await expect(dlg).toBeHidden();
    expect(await A.evaluate((c) => document.body.textContent?.includes(c) === true || document.querySelector('[data-pkc-field="sync-setup-passcode"]') !== null, code), '閉じたら合言葉を DOM に残さない').toBe(false);
    await A.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-action="disconnect-sync-s3"]').evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await clickReal(A, '[data-pkc-action="disconnect-sync-s3"]');
    await expect(status(A)).toHaveText('使っていません');
    expect((await storageText(A)).keyCount, '対照群: 外したので認証情報は無い').toBe(0);

    // 🔴 iPhone の幅(390px)で受け取る ── ファイルを選び、合言葉を小文字で打っても通る
    await A.setViewportSize({ width: 390, height: 844 });
    // ⚠ スマホの幅ではお知らせの帯が画面いっぱいに出ることがある(helpers の dismissAnnounce と同じ)── 出ていれば畳む
    if (await A.locator('[data-pkc-region="announce"]').isVisible()) {
      await clickReal(A, '[data-pkc-action="dismiss-announce"]');
      await expect(A.locator('[data-pkc-region="announce"]')).toBeHidden();
    }
    await expect(A.locator('[data-pkc-region="settings-sync-s3"]')).toBeAttached();
    await A.locator('[data-pkc-region="settings-sync-s3"] [data-pkc-action="take-sync-setup"]').evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await clickReal(A, '[data-pkc-region="settings-sync-s3"] [data-pkc-action="take-sync-setup"]');
    await expect(setupField('sync-setup-text'), '受け取る窓が出ない').toBeVisible({ timeout: 20_000 });
    for (const f of ['sync-setup-text', 'sync-setup-passcode-input']) {
      expect(await setupField(f).getAttribute('autocapitalize'), f).toBe('off');
      expect(await setupField(f).getAttribute('autocorrect'), f).toBe('off');
    }
    await setupField('sync-setup-file-input').setInputFiles(pkgPath);
    await expect(setupField('sync-setup-text'), 'ファイルを読まない').toHaveValue(pkgText);
    await setupField('sync-setup-passcode-input').fill(code.toLowerCase());
    // 🔴 390px で窓が横にはみ出さない・ボタンが潰れない
    const fit = await dlg.evaluate((d) => {
      const r = d.getBoundingClientRect();
      const btn = d.querySelector<HTMLElement>('[data-pkc-field="sync-setup-adopt"]')!.getBoundingClientRect();
      return { right: r.right, vw: window.innerWidth, over: d.scrollWidth - d.clientWidth, bw: btn.width, bh: btn.height, doc: document.documentElement.scrollWidth - window.innerWidth };
    });
    expect(fit.right, '窓が画面の右へはみ出す').toBeLessThanOrEqual(fit.vw + 1);
    expect(fit.over, '窓の中が横にはみ出す').toBeLessThanOrEqual(1);
    expect(fit.doc, 'ページが横にはみ出す').toBeLessThanOrEqual(1);
    expect(fit.bw, '「引き継ぐ」が潰れている').toBeGreaterThan(40);
    expect(fit.bh).toBeGreaterThan(20);
    await shot(A, 'transfer-2-take-390');
    await clickReal(A, setupField('sync-setup-adopt'));
    await expect(dlg, '引き継いでも窓が閉じない').toBeHidden({ timeout: 30_000 });
    await expect(status(A), '引き継いだあと同期しない').toContainText('最終同期', { timeout: 30_000 });
    await expect(e2eField(A, 'sync-e2e-status'), '同梱したパスフレーズで暗号化キーを開いていない').toContainText('暗号化しています');
    const st2 = await storageText(A);
    expect(st2.keyCount, '認証情報を鍵の保管へ置いた').toBe(1);
    for (const c of [SECRET.accessKeyId, SECRET.secretAccessKey, PASS, code, code.replace(/-/g, '')])
      for (const [where, text] of Object.entries({ localStorage: st2.local, 同期の記録: st2.folder, 鍵の保管: st2.keys })) expect(text, `${where} に秘密`).not.toContain(c);

    // ── 🔴 #2146 段 2: WebDAV の保管先(page.route の作り物の WebDAV サーバー。起動を増やさない)
    //    S3 から切り替える → 既定の暗号化を設定 → 置き場は .enc と keyring.json だけ → 渡す → 切断 → 390px で引き継ぐ → 切断
    const davSecret = { username: 'smoke-山田', password: 'smoke-dav-パス-2146' };
    const dav = fakeWebDav(davSecret);
    const davUrl = `${DAV_ORIGIN}${DAV_PATH.split('/').map((x) => encodeURIComponent(x)).join('/')}`;
    const appOrigin = await A.evaluate(() => location.origin);
    const davMethods: string[] = [];
    await A.context().route(`${DAV_ORIGIN}/**`, async (route) => {
      const req = route.request();
      const cors = {
        'access-control-allow-origin': appOrigin,
        'access-control-allow-methods': 'PROPFIND, GET, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'Authorization, Content-Type, Depth, If-Match, If-None-Match',
        'access-control-expose-headers': 'ETag',
        'cross-origin-resource-policy': 'cross-origin',
        vary: 'Origin',
      };
      davMethods.push(req.method());
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = req.postDataBuffer();
      const res = await dav.fetch(req.url(), { method: req.method(), headers: req.headers(), ...(body === null ? {} : { body: new Uint8Array(body) }) });
      await route.fulfill({ status: res.status, headers: { ...cors, ...Object.fromEntries(res.headers.entries()) }, body: Buffer.from(await res.arrayBuffer()) });
    });
    const davStatus = A.locator('[data-pkc-region="settings-sync-webdav"] [data-pkc-field="sync-webdav-status"]');
    const davBtn = (a: string): string => `[data-pkc-region="settings-sync-webdav"] [data-pkc-action="${a}"]`;
    const davField = (k: string) => A.locator(`[data-pkc-region="settings-sync-webdav"] [data-pkc-field="sync-webdav-${k}"]`);
    await A.setViewportSize({ width: 1440, height: 900 });
    await A.locator(davBtn('connect-sync-webdav')).evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await davField('url').fill(davUrl);
    await davField('username').fill(davSecret.username);
    await davField('password').fill('wrong-password');
    await clickReal(A, davBtn('test-sync-webdav'));
    await expect(A.locator('[data-pkc-region="settings-sync-webdav"] [data-pkc-field="sync-webdav-result"]'), '違うパスワードの理由を言わない').toContainText('ユーザー名かパスワードが違います', { timeout: 20_000 });
    await davField('password').fill(davSecret.password);
    await clickReal(A, davBtn('test-sync-webdav'));
    await expect(A.locator('[data-pkc-region="settings-sync-webdav"] [data-pkc-field="sync-webdav-result"]')).toContainText('接続できました', { timeout: 20_000 });
    expect(dav.files.size, '確認だけでは何も書かない').toBe(0);
    await clickReal(A, davBtn('connect-sync-webdav'));
    await expect(davField('password'), '接続したらパスワードの欄を空にする').toHaveValue('', { timeout: 20_000 });
    await expect(status(A), 'S3 の節に「WebDAV と同期しています」が出ない').toContainText('WebDAV の保管先と同期しています');
    expect([...dav.files.keys()], '暗号化キーを決めるまで平文で何も書かない').toEqual([]);
    await setupEncryption(A, { kind: 'webdav' });
    await expect(davStatus, 'WebDAV と同期しない').toContainText('最終同期', { timeout: 30_000 });
    const davNames = [...dav.files.keys()].sort();
    expect(davNames.length).toBe(2);
    expect(davNames.every((n) => n === 'keyring.json' || n.endsWith('.pkc3-diff.zip.enc')), `置き場に平文: ${davNames.join(', ')}`).toBe(true);
    for (const f of dav.files.values()) expect(Buffer.from(f.body).includes(Buffer.from(NOTE_TITLE)), '置き場にノートの字').toBe(false);
    expect(davMethods).toEqual(expect.arrayContaining(['PROPFIND', 'PUT']));
    const st3 = await storageText(A);
    expect(st3.keyCount, 'S3 の認証情報を上書きして 1 つだけ').toBe(1);
    for (const c of [davSecret.password, SECRET.secretAccessKey, PASS])
      for (const [where, text] of Object.entries({ localStorage: st3.local, 同期の記録: st3.folder, 鍵の保管: st3.keys })) expect(text, `${where} に秘密`).not.toContain(c);
    await shot(A, 'webdav-1-connected');
    // 渡す(ファイル)→ 切断 → 390px で引き継ぐ
    await A.locator(davBtn('give-sync-setup')).evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await clickReal(A, davBtn('give-sync-setup'));
    await expect(setupField('sync-setup-passcode')).toBeVisible({ timeout: 20_000 });
    const davCode = ((await setupField('sync-setup-passcode').textContent()) ?? '').trim();
    await setupField('sync-setup-e2e').check();
    await setupField('sync-setup-e2e-passphrase').fill(PASS);
    await expect(setupField('sync-setup-status')).toHaveText('準備ができました(パスフレーズも入っています)', { timeout: 20_000 });
    const davDl = A.waitForEvent('download');
    await clickReal(A, setupField('sync-setup-file'));
    const davPkgPath = await (await davDl).path();
    const davPkg = await readFile(davPkgPath, 'utf8');
    for (const c of [davSecret.password, davSecret.username, PASS, 'dav.example.test']) expect(davPkg, `暗号文に ${c.slice(0, 6)}…`).not.toContain(c);
    await clickReal(A, setupField('dialog-ok'));
    await expect(dlg).toBeHidden();
    await clickReal(A, davBtn('disconnect-sync-webdav'));
    await expect(davStatus).toHaveText('使っていません');
    expect((await storageText(A)).keyCount, '切断したので認証情報は無い').toBe(0);
    expect(dav.files.size, 'サーバーのファイルは残す').toBe(2);
    await A.setViewportSize({ width: 390, height: 844 });
    await A.locator(davBtn('take-sync-setup')).evaluate((b) => b.scrollIntoView({ block: 'center' }));
    await clickReal(A, davBtn('take-sync-setup'));
    await expect(setupField('sync-setup-text')).toBeVisible({ timeout: 20_000 });
    await setupField('sync-setup-file-input').setInputFiles(davPkgPath);
    await setupField('sync-setup-passcode-input').fill(davCode.toLowerCase());
    await clickReal(A, setupField('sync-setup-adopt'));
    await expect(dlg, '引き継いでも窓が閉じない').toBeHidden({ timeout: 30_000 });
    await expect(davStatus, 'WebDAV の引き継ぎのあと同期しない').toContainText('最終同期', { timeout: 30_000 });
    await expect(e2eField(A, 'sync-e2e-status', 'webdav'), '同梱したパスフレーズで開いていない').toContainText('暗号化しています');
    await expect(davField('url'), '接続先 URL を欄に戻す').toHaveValue(davUrl);
    await shot(A, 'webdav-2-adopted-390');

    // 🔴 同期の節(S3 / 暗号化 / フォルダ / 選択同期)は 5 つの幅で横にはみ出さず、ボタンが潰れない
    for (const width of [390, 720, 950, 1280, 1920]) {
      await A.setViewportSize({ width, height: 900 });
      const bad = await A.evaluate(() => {
        const out: string[] = [];
        const vw = window.innerWidth;
        if (document.documentElement.scrollWidth > vw + 1) out.push(`page ${String(document.documentElement.scrollWidth)} > ${String(vw)}`);
        const regions = ['settings-sync-s3', 'settings-sync-webdav', 'settings-sync-folder', 'settings-sync-selective', 'sync-e2e'];
        let seen = 0;
        for (const name of regions) {
          for (const el of document.querySelectorAll<HTMLElement>(`[data-pkc-region="${name}"]`)) {
            if (el.getClientRects().length === 0) continue;
            seen += 1;
            const r = el.getBoundingClientRect();
            if (r.right > vw + 1) out.push(`${name} right ${String(Math.round(r.right))}`);
            if (el.scrollWidth > el.clientWidth + 1) out.push(`${name} scroll ${String(el.scrollWidth)} > ${String(el.clientWidth)}`);
            for (const b of el.querySelectorAll<HTMLElement>('button')) {
              if (b.getClientRects().length === 0) continue;
              const br = b.getBoundingClientRect();
              if (br.width < 24 || br.height < 16 || br.right > vw + 1) out.push(`${name} button「${b.textContent ?? ''}」 ${String(Math.round(br.width))}x${String(Math.round(br.height))}`);
            }
          }
        }
        if (seen < 3) out.push(`見えている同期の節が ${String(seen)} 個(空振り)`);
        return out;
      });
      expect(bad, `幅 ${String(width)}px`).toEqual([]);
    }
    // ⚠ わざと違うパスワードで確かめた 1 回の 401 は、ブラウザが console に出す(想定した失敗。それ以外は 0 件)
    const davExpected = (e: string): boolean => e.includes('/dav/files/') && e.includes('401 (Unauthorized)');
    expect(errorsA.filter(davExpected).length, '想定した 401 が出ていない(空振り)').toBe(1);
    expect(errorsA.filter((e) => !davExpected(e)), `page error A: ${errorsA.join(' / ')}`).toEqual([]);
  } finally {
    await A.context().close();
    await new Promise<void>((r) => mock.server.close(() => r()));
  }
});
