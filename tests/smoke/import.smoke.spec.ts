/**
 * smoke #5: PKC2 の取込 end-to-end(単一 HTML / .pkc2.zip / batch bundle の 3 経路)。
 *
 * unit では届かないものを見る:
 * - 実 file picker(常設 hidden input)→ binder 配線。**accept に .zip が無いと
 *   受理器が動いてもファイルを選べない**ので、accept 自体も assert する
 * - 実ブラウザの DecompressionStream / 自前 ZIP reader で bytes が復元される
 * - 書いた bytes が**実 IDB** に入り、preview が blob: で**実際に描画**される
 * - 取り込んだ entry と履歴が、実 sqlite 経由の再読込で画面に現れる
 */
import { test, expect, type Page } from '@playwright/test';
import { gzipSync, crc32 } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clickInspectorMoreItem, answerAppDialog, gotoApp, collectPageErrors, clickReal, createEntry, expectImageRendered, useSplitEditor,
  gotoCollectionPane, expectReachable, writesLanded, assetGateIdle, clickExportMenuItem,
} from './helpers';
import { withStateOnFail } from './state-dump';
import { chromiumLaunch } from './playwright.config';

/**
 * 🔴 ブラウザを UTF-8 のロケールで起動する(#1455 (b))。⚠ ロケールが C の箱(runner の既定)では、
 * Chromium の OPFS が**非 ASCII の file 名を `TypeMismatchError` で拒む**(実測。UTF-8 なら書ける)。
 * 「Markdown を PC のフォルダに書き出す」の日本語名の検査が runner の環境に依らないようにする。
 */
test.use({
  launchOptions: {
    ...chromiumLaunch,
    env: { ...(process.env as Record<string, string>), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' },
  },
});

// 2026-08-14(#104 第 2 弾): 既定は live ── この file は全文 textarea
// (editor-body)を入力の道具に使うので、設定で split を明示する。
// 既定(live)の顔は live-editor.smoke.spec.ts が守る。
test.beforeEach(async ({ page }) => {
  await useSplitEditor(page);
});

// 1x1 PNG(67 bytes)
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** PKC2 の単一 HTML export と同じ骨格(slot id + `<\/script` 退避)。 */
function pkc2Html(): string {
  const container = {
    meta: { container_id: 'c-old', title: '旧コンテナ', entry_order: ['n1', 'a1'] },
    entries: [
      {
        lid: 'n1',
        title: '旧ノート',
        archetype: 'text',
        body: '# 旧ノート\n本文\n',
        tags: ['社内'],
        created_at: '2025-03-04T05:06:07.000Z',
      },
      {
        lid: 'a1',
        title: 'dot.png',
        archetype: 'attachment',
        body: JSON.stringify({
          name: 'dot.png',
          mime: 'image/png',
          size: PNG_1X1.length,
          asset_key: 'old-asset-key',
        }),
      },
    ],
    relations: [],
    // PKC2 の既定 export は gzip+base64
    assets: { 'old-asset-key': gzipSync(PNG_1X1).toString('base64') },
  };
  const payload = {
    container,
    export_meta: { mode: 'full', mutability: 'editable', asset_encoding: 'gzip+base64' },
  };
  const data = JSON.stringify(payload).replace(/<\/script>/gi, '<\\/script>');
  return `<!doctype html><html><head><meta charset="utf-8">
    <script id="pkc-meta" type="application/json">{"app":"pkc2","schema":1}</script>
  </head><body>
    <script id="pkc-data" type="application/json">${data}</script>
  </body></html>`;
}

const FILE = () => ({
  name: 'container.html',
  mimeType: 'text/html',
  buffer: Buffer.from(pkc2Html(), 'utf-8'),
});

/** フォルダの行へ入る(#240 段① で 2 クリックになった)。 */
async function enterFolderRow(page: Page, selector: string): Promise<void> {
  /**
   * ⚠ **`locator.dblclick()` を使う**(`page.mouse.dblclick` ではなく)。
   * 座標を先に採る書き方は、**採ってから押すまでの間に表が組み直されると**
   * 2 回のクリックが別のノードに落ちて `dblclick` が出ない
   * (再描画で node が差し替わるのは正常 ── `helpers.ts` の `withRerenderRetry` と同じ話)。
   * locator 側は「安定するまで待ってから押す」ので、その窓が消える。
   *
   * 🔴 **送ってから、その送りが届くまで待ってから押す**(全量・並列の smoke で「フォルダを開き直してもノートが見えない」
   *   と落ちた回の直し。落ちた画面はルートのまま、一覧は途中まで送られていた)。
   * ⚠ 一覧の位置は `scroll` イベントで覚える(`scroll-memory.ts`)。`dblclick()` が行を見える所へ送った直後に、
   *   その前の操作(パンくずでルートへ戻る)の描き直しが来ると、届いていない送りを古い位置へ書き戻し、2 回のクリックが
   *   別の行へ落ちる。user の手の送りは `scroll` を出し続けるので、この順番にはならない ── 観測の順番の問題である。
   * 🔑 だから ①積まれた描画を済ませる → ②行を送る → ③その送りの `scroll` が届く(描画 2 回)→ 押す。
   *
   * 🔴 **押すのは user と同じ形 ── 同じ所を 2 回、間に描画が入る**(`locator.dblclick()` は 2 回を同じフレームに撃つので、
   *   1 回目の描画が 2 回目より前に入らない)。⚠ 直す前は、画面の下のほうの行を 2 回押すと、1 回目で選んだ瞬間に
   *   「N 件を選んでいます」の帯が一覧の下端に貼り付いてその行を覆い、2 回目が帯に落ちて入れなかった
   *   (`bar-stick.ts` の `barCoversMarked`。この file の P7 段②で、フォルダの行が一覧の最後の行だった回に落ちた)。
   *   座標は 1 回だけ採る(人は 2 回目の前に狙い直さない)。
   */
  const frames = (): Promise<void> =>
    page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const row = page.locator(selector).first();
  await frames();
  await row.scrollIntoViewIfNeeded();
  await frames();
  const at = await expectReachable(page, row);
  await page.mouse.click(at.x, at.y);
  // 1 回ぶんの描画を挟む(rAF の後の描画が済むまで)── ⚠ 2 回の間は 500ms の窓の内に収める(rAF 2 回は負荷で窓を越えうる)
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0))));
  await page.mouse.click(at.x, at.y);
}

test('PKC2 HTML 取込 → entry 出現 → gzip 添付が blob: で描画される', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // ⚠ **ボタンを実際に押す**経路を通す(review mutation M21): hidden input へ
  // 直接 setInputFiles すると、ボタン → picker の導線が壊れていても緑になる
  const chooser = page.waitForEvent('filechooser');
  await clickReal(page, '[data-pkc-region="collection-bar"] [data-pkc-action="import-file"]');
  await (await chooser).setFiles(FILE());

  // 再読込(sqlite から引き直し)を経て 2 件が sidebar に現れる
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('旧ノート'); // meta.entry_order の順

  // #1087: PKC2 のタグと作成日時が、取り込み後のノートに出る(情報ペインの中で見る)
  await clickReal(page, '[data-pkc-entry="n1"]');
  const inspector = page.locator('[data-pkc-region="inspector"]');
  await expect(
    inspector.locator('[data-pkc-field="inspector-tag-chips"]').getByRole('button', { name: '社内', exact: true }),
    'PKC2 のタグ「社内」が取り込み後に出ない',
  ).toBeVisible();
  await expect(
    inspector.locator('[data-pkc-field="inspector-created"]'),
    'PKC2 の作成日時が取り込み後に出ない',
  ).toContainText('2025');

  // 添付 entry を開くと、復号済み bytes が IDB から lend されて実描画される
  await clickReal(page, '[data-pkc-entry="a1"]'); // 衝突が無いので lid は保たれる
  await expectImageRendered(page, '[data-pkc-field="attachment-media"]');

  // 🔴 P8 段⑮: 添付の**展開とハッシュはワーカーがやった**
  //    (user 指示 2026-08-03 不可侵「基本的に重い処理はワーカーにしてください」)。
  //    ⚠ 観測点は「画像が出た」ではない ── 同期経路に落ちても画像は出るので、
  //    **どこで処理されたか**を見る。
  //    ⚠ 2026-09-21(#1017 段②b):「処理(ワーカー)」の計器区画は無くなり、
  //    ワーカーの動きは「処理の記録」(system のノート `sys-jobs`、種類「処理」)へ
  //    **束ねて**書かれる(50 件 / 5 秒、または画面が隠れた瞬間)。だから先に
  //    束ねを流し、そのノートを開いて `asset` の行を読む。
  await page.evaluate(() => {
    // 「画面が隠れた」を合成して束ねを流す(5 秒待つより決定的)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await clickReal(
    page,
    '[data-pkc-action="open-messages"][data-pkc-message-lid="sys-jobs"]',
  );
  const jobsPane = page.locator('[data-pkc-view-pane="detail"]');
  await expect(
    jobsPane.locator('[data-pkc-field="detail-title"]'),
    '「処理の記録」が中央に開かない',
  ).toHaveText('処理の記録');
  // ⚠ 「車線が在る」で止めない ── **実際に完了した**行まで見る
  //    (spawn しただけで 1 件も流れていない実装が通ってしまう)。
  //    行の形は message-log.ts の「出所: 字」で、字は job-monitor.ts の `PHASE_LABEL`、出所は lane 名(`asset`)
  await expect(
    jobsPane,
    '添付の展開がメインスレッドで走っている(ワーカーへ出ていない ── 処理の記録に asset の完了が無い)',
  ).toContainText(/添付: 完了/, { timeout: 10_000 });
  // ⚠ ここは detail(処理の記録)の面に居る ── 下の「先に開く」がシステムを開く

  // ── 取り込んだ asset は「参照されている」と実 sqlite 走査で判定される ──
  // (旧 key のまま body に残っていたら、ここで未参照として現れる)
  // ⚠ #239 でこの操作は設定の中(書き出しと片づけ)へ移った ── 先に開く
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await clickReal(page, '[data-pkc-action="purge-orphan-assets"]');
  expect(await answerAppDialog(page, 'ok')).toContain('どのノートからも使われていない添付はありません');

  // ── 同じファイルをもう一度取り込む(review mutation M23 / M24 / H-2)──
  // 既存 lid・既存 relation id・entryOrder のどれか 1 つでも見ていなければ、
  // ここで 1 部目が**上書きされて消える**(4 件にならない)
  /**
   * 🔑 **2 度目の前の状態を採っておく**(#382)。
   * ⚠ 画面の状態行は 1 度目の取込でも「取込完了: 2 件」と出るので、
   *   落ちた回に**同じ文言**を見ても「2 度目が走った」とは言えない
   *   ── 前後で比べて初めて「動いたか / 動いていないか」が読める。
   */
  const statusBefore = await page.evaluate(
    () => (document.querySelector('[data-pkc-region="status"]')?.textContent ?? '')
      .replace(/\s+/g, ' ')
      .slice(0, 200),
  );
  /**
   * 🔴 **2 度目は「整理」に断られることがある**(#382 の真因。2026-08-29 に判明)。
   *
   * ## 何が起きていたか
   *
   * CI の赤が診断つきで出て、状態行がこう言っていた:
   *
   * ```
   * 取込完了: 2 件 — ⚠ エラー: 添付の取込 / 整理が実行中です。完了してから、もう一度選び直してください
   * ```
   *
   * 🔑 **2 度目の取込は走っていなかった** ── `createAssetGate`
   * (`src/adapter/ui/actions/asset-gate.ts`)が**入口で断っていた**。
   * すぐ上の `purge-orphan-assets` は `void withAssetGate(...)` の**投げっぱなし**で、
   * ダイアログに答えても `outstanding` はまだ 1 のことがある ──
   * その窓に `setInputFiles` が入ると断られる。
   *
   * ⚠ **立てていた仮説 3 つは全部外れていた**(衝突検査の穴 #328 /
   *   隠し input の扱い / 掃除ダイアログが塞ぐ)。診断を足していなければ、
   *   在りもしない #328 の穴を追っていた。
   *
   * ## だから待ちを伸ばさない ── **断り文どおり「もう一度選び直す」**
   *
   * ⚠ 断られた回は**何秒待っても 2 件のまま**なので、timeout を伸ばしても直らない
   *   (実際 5 秒 → 20 秒に伸ばして同じ所で落ちた)。
   * 🔑 user が読む指示が「完了してから、もう一度選び直してください」なので、
   *   **test も同じことをする**。⚠ ただし**黙って繰り返さない** ──
   *   断られた事実を数え、最後まで断られたら**その旨で**落とす
   *   (「件数が増えない」ではなく「N 回とも断られた」と読めるようにする)。
   */
  // ⚠ 2026-10-13 に字を直した(`asset-gate.ts`)── その前から、ここの字は製品の字(「…削除の処理が実行中です」)と
  //   食い違っていて、断られた回を数えられていなかった。製品の字の頭と同じにする
  const GATE_BUSY = '取り込み・書き出し・使われていない添付の整理のどれかが動いています';
  /**
   * ⚠ **抜ける条件は「断られなくなった」ではなく「4 件になった」にする。**
   * 断り文は**次の描画まで状態行に残る**ので、直前の断りを見て
   * 「まだ断られている」と読むと、**成功した回まで輪の中に閉じ込める**。
   * 🔑 目的そのもの(件数)を条件にすれば、その取り違えは起きない。
   * ⚠ そして**断られていないのに増えない回は、輪を出て下の診断へ落とす** ──
   *   それは #382 とは別の赤(#328 の衝突検査の穴など)である。
   */
  const GATE_DEADLINE_MS = 25_000;
  const until = Date.now() + GATE_DEADLINE_MS;
  let refusals = 0;
  for (;;) {
    await page.setInputFiles('[data-pkc-field="import-input"]', FILE());
    const grew = await expect(rows)
      .toHaveCount(4, { timeout: 2_000 })
      .then(() => true, () => false);
    if (grew) break;
    const status = await page.evaluate(
      () => document.querySelector('[data-pkc-region="status"]')?.textContent ?? '',
    );
    if (!status.includes(GATE_BUSY)) break; // 断られていない = 本物の赤。下の診断に任せる
    refusals += 1;
    if (Date.now() > until) {
      throw new Error(
        `2 度目の取り込みが ${refusals} 回とも「${GATE_BUSY}」で断られた（${GATE_DEADLINE_MS}ms）`,
      );
    }
    await page.waitForTimeout(400);
  }
  // ⚠ 空振り防止ではなく**記録**である ── 0 でも赤にしない(断られない回もある)
  if (refusals > 0) console.log(`[#382] 2 度目の取り込みが ${refusals} 回断られ、選び直した`);
  /**
   * 🔴 **落ちたとき、理由が分かる形にする**(2026-08-25)。
   *
   * ## ⚠ 私はここで 1 度間違えた ── その記録
   *
   * CI で落ちたとき「**2 度目の取り込みが 5 秒で終わっていない**」と読んで
   * **待ちを 20 秒へ伸ばした**。⚠ しかし**次の走りも同じ所で落ちた**:
   *
   * ```
   * Expected: 4  Received: 2  Timeout: 20000ms
   * 44 x locator resolved to 2 elements
   * ```
   *
   * 🔑 **20 秒・44 回 poll して、ずっと 2 のまま**である ── 増える途中ですらない。
   * ⚠ そして**最初の log も「14 回 poll して 2 件のまま」**だった。
   *   つまり**最初から「遅い」ではなかった**のに、待ちを伸ばした
   *   (CLAUDE.md「**flake に見える前にアプリを疑う**」を踏んだ)。
   *
   * ## だから、待ちではなく**診断**を足す
   *
   * 手元では **14 走**(素の 6 + CPU を 2 倍に張った 4 + 別ブラウザ 4)**全部通る**。
   * ⚠ **再現しない原因を書いてはいけない**(CLAUDE.md §4)ので、機構は書かない。
   * 🔑 代わりに、落ちた回が**自分で理由を持ってくる**ようにする ──
   *   出ている lid / 画面の状態 / ジョブ表 / ページのエラーを添えて落ちる。
   *   ⚠ 次の赤が「2 だった」で終わらないことが、この形の目的である。
   */
  // 🔑 **状態の採り方は `state-dump.ts` の 1 本**(2026-08-27 に寄せた)──
  //    ここに手で書いていたので、#410 / #419 が 3 本目・4 本目を生やすところだった
  await withStateOnFail(
    page,
    '2 度目の取込で件数が増えていない',
    async () => ({
      statusBefore,
      pageErrors: errors,
    }),
    async () => {
      await expect(rows).toHaveCount(4);
    },
  );
  const orders = await page.locator('[data-pkc-entry]').evaluateAll((els) =>
    els.map((e) => e.getAttribute('data-pkc-entry')),
  );
  expect(new Set(orders).size).toBe(4); // lid が再採番されている(重複なし)

  expect(errors).toEqual([]);
});

/**
 * ZIP の中央ディレクトリからファイル名を読む(**アプリの reader を使わない**)。
 * 自前 writer の出力を自前 reader で読んで「一致した」と言うだけでは、
 * 両方が同じように間違っている場合を捕まえられない ── 外から読む目を 1 つ持つ。
 */
function zipNames(buf: Buffer): string[] {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('EOCD が見つかりません');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('中央ディレクトリの署名が不正');
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.subarray(p + 46, p + 46 + nameLen).toString('utf-8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

/** PKC2 の writer と同じ ZIP を組む(store 固定 / UTF-8 flag / 本物の CRC)。 */
function zipOf(files: ReadonlyArray<{ name: string; data: Buffer }>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf-8');
    const crc = crc32(f.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(f.data.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, f.data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(f.data.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + f.data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cdBuf, eocd]);
}

/**
 * ノート本文(1 行だけ差し替わる長文)。**長さが要る** ── 短いと
 * `encodeReverse` が「パッチ > 全文」と判断して全行が `kind: 'full'` になり、
 * 逆向きパッチの経路が 1 度も走らない。
 */
const NOTE_BODY = (marker: string): string =>
  [
    '# ZIP',
    marker,
    'HTML のコメントは <!-- で始まり、<script src="x"> も書ける',
    // ⚠ **描画 / 原文の切替を持つ fence を必ず 1 つ入れる**(F-1 で判明)。
    //    無いと「原文が二重に出ていないか」を測る術が無く、可搬 HTML の
    //    当該検査が丸ごと空振りする(fixture のゼロ件次元は測っていない次元)
    '',
    '```csv',
    '列A,列B',
    '1,2',
    '```',
    '',
    ...Array.from({ length: 40 }, (_, i) => `共通の行 ${i}: 変わらない内容がここに続く`),
  ].join('\n') + '\n';

/** PKC2 の package writer と同じ形の ZIP を node 側で組む(store / 本物の CRC)。 */
function pkc2Zip(): Buffer {
  const container = {
    meta: { container_id: 'c-zip', title: 'バックアップ' },
    entries: [
      {
        lid: 'z1',
        title: 'ZIP のノート',
        archetype: 'text',
        // 🔴 `<!--` → `<script` の並びは script data トークナイザを double escaped
        // 状態へ入れる ── 退避が `</script` だけだと**書き出した HTML が丸ごと真っ白**
        // になる(実 Chromium でしか観測できない。happy-dom は破綻を再現しない)
        //
        // ⚠ **本文を長くしてある**(P6e)。短いと逆向きパッチが全文より大きくなり、
        // 鎖の全行が `kind: 'full'` で保存される ── つまり**パッチ経路を 1 度も
        // 通らない fixture** になり、復元の decode が検証されない
        // (「fixture のゼロ件の次元は測っていない次元」)
        body: NOTE_BODY('本文'),
      },
      {
        lid: 'z2',
        title: 'dot.png',
        archetype: 'attachment',
        body: JSON.stringify({
          name: 'dot.png',
          mime: 'image/png',
          size: PNG_1X1.length,
          asset_key: 'ast-zip',
        }),
      },
    ],
    relations: [],
    // 2 世代ぶん ── 鎖が 2 段になり、decode が「tip → 版 2 → 版 1」と回る
    revisions: [
      { id: 'rv1', entry_lid: 'z1', created_at: '2026-07-01T00:00:00Z', snapshot: NOTE_BODY('古い本文') },
      { id: 'rv2', entry_lid: 'z1', created_at: '2026-07-02T00:00:00Z', snapshot: NOTE_BODY('中くらいの本文') },
    ],
    assets: {}, // PKC2 の writer は assets を空にして container.json を書く
  };
  const files: Array<{ name: string; data: Buffer }> = [
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          format: 'pkc2-package',
          version: 1,
          exported_at: '2026-07-31T00:00:00.000Z',
          source_cid: 'c-zip',
          entry_count: 2,
          relation_count: 0,
          revision_count: 1,
          asset_count: 1,
        }),
      ),
    },
    { name: 'container.json', data: Buffer.from(JSON.stringify(container)) },
    { name: 'assets/ast-zip.bin', data: PNG_1X1 }, // 生バイナリ
  ];

  return zipOf(files);
}

test('.pkc2.zip 取込 → entry 出現 → 生バイナリ添付が blob: で描画される', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // ⚠ accept に .zip が無いと、受理器が動いてもここでファイルを選べない
  const accept = await page
    .locator('[data-pkc-field="import-input"]')
    .getAttribute('accept');
  expect(accept).toContain('.zip');

  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'backup.pkc2.zip',
    mimeType: 'application/zip',
    buffer: pkc2Zip(),
  });

  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(2);

  // ZIP から直接流した bytes が実 IDB に入り、実描画される(base64 を経由しない)
  await clickReal(page, '[data-pkc-entry="z2"]');
  await expectImageRendered(page, '[data-pkc-field="attachment-media"]');

  // 履歴も HTML 経路と同じ鎖へ入っている(実 sqlite の逆パッチ経路を通る)
  await clickReal(page, '[data-pkc-entry="z1"]');
  await clickInspectorMoreItem(page, 'show-history');
  await expect(page.locator('[data-pkc-rev-order]')).toHaveCount(2);

  expect(errors).toEqual([]);
});

/** 内側の `.text.zip` を 1 個組む(PKC2 の単体 export と同じ構造)。 */
function textBundle(lid: string, title: string, body: string, withAsset: boolean): Buffer {
  const assets = withAsset ? { 'ast-shared': { name: 'dot.png', mime: 'image/png' } } : {};
  const files = [
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          format: 'pkc2-text-bundle',
          version: 1,
          source_lid: lid,
          source_title: title,
          body_length: body.length,
          asset_count: withAsset ? 1 : 0,
          missing_asset_count: 0,
          missing_asset_keys: [],
          assets,
          compacted: false,
        }),
      ),
    },
    { name: 'body.md', data: Buffer.from(body, 'utf-8') },
    ...(withAsset ? [{ name: 'assets/ast-shared.png', data: PNG_1X1 }] : []),
  ];
  return zipOf(files);
}

/**
 * `pkc2-mixed-container-bundle`(ZIP-in-ZIP)。
 * 🔑 **同じ添付を 2 ノートが参照している**形を作る ── PKC2 は内側 ZIP それぞれに
 * 同じバイナリを丸ごと複製するので、取込側で畳まないと添付が 2 本になる。
 */
function batchZip(): Buffer {
  const a = textBundle('n1', 'ノート A', '# A\n![図](asset:ast-shared)\n', true);
  const b = textBundle('n2', 'ノート B', '# B\nこちらも ![図](asset:ast-shared)\n', true);
  return zipOf([
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          format: 'pkc2-mixed-container-bundle',
          version: 1,
          exported_at: '2026-07-31T00:00:00.000Z',
          source_cid: 'c-batch',
          source_title: '旧コンテナ',
          text_count: 2,
          textlog_count: 0,
          compact: false,
          entries: [
            { lid: 'n1', title: 'ノート A', archetype: 'text', filename: 'a-20260731.text.zip', body_length: 3, asset_count: 1, missing_asset_count: 0 },
            { lid: 'n2', title: 'ノート B', archetype: 'text', filename: 'b-20260731.text.zip', body_length: 3, asset_count: 1, missing_asset_count: 0 },
          ],
        }),
      ),
    },
    { name: 'a-20260731.text.zip', data: a },
    { name: 'b-20260731.text.zip', data: b },
  ]);
}

test('batch bundle 取込 → 内側 ZIP が再入され、共有添付が 1 本に畳まれる', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'container-20260731.zip',
    mimeType: 'application/zip',
    buffer: batchZip(),
  });

  // 本体 2 件 + attachment 1 件 = 3(attachment が 2 件なら畳めていない)
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(3);

  // 🔑 内側 ZIP の view から流した bytes が実 IDB に入り、実描画される。
  // 内側 entry を**外側の Blob から**読んでいたらここで壊れる(段④の中核)
  await clickReal(page, '[data-pkc-entry="n1"]');
  await expectImageRendered(page, '[data-pkc-field="detail-body"] img');
  await clickReal(page, '[data-pkc-entry="n2"]');
  await expectImageRendered(page, '[data-pkc-field="detail-body"] img');

  expect(errors).toEqual([]);
});

test('注意が複数あるとき **全件**が画面に出る(1 行の status に埋もれない)', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // 3 つの内側 bundle がそれぞれ「実体の無い添付」を宣言している状態を作る
  const inner = (lid: string): Buffer =>
    zipOf([
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            format: 'pkc2-text-bundle',
            version: 1,
            source_lid: lid,
            source_title: lid,
            assets: { [`ast-gone-${lid}`]: { name: 'x.png', mime: 'image/png' } },
            compacted: false,
          }),
        ),
      },
      { name: 'body.md', data: Buffer.from(`# ${lid}\n`, 'utf-8') },
    ]);
  const lids = ['n1', 'n2', 'n3'];
  const zip = zipOf([
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          format: 'pkc2-texts-container-bundle',
          version: 1,
          entry_count: 3,
          entries: lids.map((lid) => ({ lid, title: lid, filename: `${lid}.text.zip` })),
        }),
      ),
    },
    ...lids.map((lid) => ({ name: `${lid}.text.zip`, data: inner(lid) })),
  ]);

  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'notes.zip',
    mimeType: 'application/zip',
    buffer: zip,
  });

  await expect(page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]')).toHaveCount(3);

  // 🔑 3 件とも出る。**1 件目だけ**なら段④ の「どのファイルか冠する」設計が空振り
  const notices = page.locator('[data-pkc-region="notices"] [data-pkc-notice]');
  await expect(notices).toHaveCount(3);
  for (const lid of lids) {
    await expect(notices.filter({ hasText: `${lid}.text.zip` })).toHaveCount(1);
  }
  // 🔴 3 件以上は一覧を畳んだ 1 行のバーで出し、「詳しく見る」で開く(#2216 の 8)
  await expect(notices.first(), '件数が多いのに一覧が開いたまま').toBeHidden();
  await clickReal(page, '[data-pkc-action="toggle-notices"]');
  await expect(notices.first()).toBeVisible();
  await expect(page.locator('[data-pkc-action="toggle-notices"]')).toHaveAttribute('aria-expanded', 'true');

  // 閉じられる(画面を占有し続けない)
  await clickReal(page, '[data-pkc-action="dismiss-notices"]');
  await expect(notices).toHaveCount(0);

  expect(errors).toEqual([]);
});

/** 内側の `.text.zip`(PKC2 の単体 export と同じ構造)。 */
function innerText(lid: string, title: string): Buffer {
  return zipOf([
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          format: 'pkc2-text-bundle',
          version: 1,
          source_lid: lid,
          source_title: title,
          assets: {},
          compacted: false,
        }),
      ),
    },
    { name: 'body.md', data: Buffer.from(`# ${title}\n`, 'utf-8') },
  ]);
}

/**
 * `pkc2-folder-export-bundle`。**親が先に来ない**並びで、循環も 1 つ入れる
 * (PKC2 の writer は循環を防いでいない ── 実際に来る形)。
 */
function folderExportZip(): Buffer {
  return zipOf([
    {
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify({
          format: 'pkc2-folder-export-bundle',
          version: 1,
          source_folder_lid: 'root',
          source_folder_title: '仕事',
          scope: 'recursive',
          text_count: 2,
          textlog_count: 0,
          compact: false,
          entries: [
            { lid: 'n1', title: '議事録', archetype: 'text', filename: 'n1.text.zip', parent_folder_lid: 'sub' },
            { lid: 'n2', title: '直下メモ', archetype: 'text', filename: 'n2.text.zip', parent_folder_lid: 'root' },
          ],
          folders: [
            { lid: 'sub', title: '2026', parent_lid: 'root' }, // ⚠ 子が先
            { lid: 'root', title: '仕事', parent_lid: null },
            { lid: 'empty', title: '空フォルダ', parent_lid: 'sub' }, // 空でも作る
            // 🔴 **本物の循環**(cyc1 ⇄ cyc2)。PKC2 の writer は防いでいないので
            // 実際に来る。切れていないと循環上の 2 件が root に出ず配下ごと消える
            { lid: 'cyc1', title: '循環1', parent_lid: 'cyc2' },
            { lid: 'cyc2', title: '循環2', parent_lid: 'cyc1' },
          ],
        }),
      ),
    },
    { name: 'n1.text.zip', data: innerText('n1', '議事録') },
    { name: 'n2.text.zip', data: innerText('n2', '直下メモ') },
  ]);
}

test('folder-export 取込 → filer で階層が実際にたどれる', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'folder-shigoto-20260731.folder-export.zip',
    mimeType: 'application/zip',
    buffer: folderExportZip(),
  });

  const rows = page.locator('[data-pkc-region="filer-table"] tbody tr');
  // 最上位は 2 件(階層が効いている)。folder 5 件 + 本体 2 件の 7 件が全部取り込まれていることは、
  // 「中まで全部出す」で平らに数える(かつては「一覧」タブが全件を出していた ── #813 段③)
  await expect(rows).toHaveCount(2);
  await clickReal(page, '[data-pkc-field="filer-flatten"]');
  await expect(rows, '7 件(folder 5 + 本体 2)が全部取り込まれていない').toHaveCount(7);
  await clickReal(page, '[data-pkc-field="filer-flatten"]');
  await expect(rows).toHaveCount(2);

  // 🔑 最上位は **root + 循環から救出された 1 件**(階層が効いていれば 7 件並ばない)。
  // 🔴 循環が切れていないと循環上の 2 件は root にも配下にも出ず**完全に消える**
  // ⚠ P9 段③ で **図案が題名の文字列から出た**(以前は '📁 仕事' と連結していたので、
  //    題名そのものが figure を含んでいた ── 絞り込みも読み上げもそれを題名として扱う)。
  //    ここは**題名だけ**を見て、フォルダの印は下で別に見る
  await expect(rows.locator('[data-pkc-field="title"]')).toHaveText(['仕事', '循環2']);
  // 種別は行の頭の図案が示す(P9 段③ で全種別に出すようにした)。
  // ⚠ **フォルダの印**を名指しで数える ── 「図案が 2 つ」だと、この fixture が
  //    たまたま 2 行ともフォルダなので、種別を取り違える変異が素通りする
  // ⚠ 図案は**書体の 1 文字**になった(#770 段①)ので `svg` はもう無い ──
  //    見るのは器が持つ**名前**(`data-pkc-symbol`)である。
  //    🔑 種別の印(`data-pkc-chip`)と絵の名前が**両方 folder** であることを見る
  //    ── 片方だけだと「色は folder なのに絵は text」が素通りする
  expect(
    await rows
      .locator('[data-pkc-field="title"] [data-pkc-chip="folder"][data-pkc-symbol="folder"]')
      .count(),
    'フォルダの印が消えている',
  ).toBe(2);

  // root へ入る → 「2026」フォルダと「直下メモ」
  // ⚠ フォルダへ入るのは**2 クリック**(#240 段①)
  await enterFolderRow(page, '[data-pkc-region="filer-table"] tbody tr:first-child');
  await expect(rows).toHaveCount(2);
  await expect(rows.locator('[data-pkc-field="title"]')).toHaveText(['2026', '直下メモ']);

  // 「2026」へ入る → 空フォルダと議事録。
  // ⚠ lid は取込時に採番し直されるので **DOM から引く**(`:has-text` は
  // Playwright 専用セレクタで、実クリックの querySelector では使えない)
  // ⚠ タイトルで絞ると更新日の「2026-08-01」にも当たる ── archetype で引く
  const subLid = await page
    .locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]')
    .getAttribute('data-pkc-entry');
  // ⚠ 入るのは 2 クリック(#240 段①)
  await enterFolderRow(page, `[data-pkc-region="filer-table"] [data-pkc-entry="${subLid}"]`);
  await expect(rows.locator('[data-pkc-field="title"]')).toHaveText(['空フォルダ', '議事録']);

  /**
   * 🔴 束 N2(台帳 #1852 / 依頼 85-6): 概要の末尾「ほか N 件を左のペインで開く」を押すと、左の一覧がそのフォルダの中へ移る。
   * ⚠ 新しい起動は足さない ── 同じ起動で 2 本目の取込を重ねる(100 件を超える中身は、画面からは作れない)。
   *   概要は先頭 100 件までなので、101 件で「ほか 1 件」が出る最小の形。
   */
  const bigNotes = Array.from({ length: 101 }, (_, i) => ({
    lid: `b${i}`,
    title: `大量${i}`,
    archetype: 'text',
    filename: `b${i}.text.zip`,
    parent_folder_lid: 'big',
  }));
  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'folder-taryo-20261018.folder-export.zip',
    mimeType: 'application/zip',
    buffer: zipOf([
      {
        name: 'manifest.json',
        data: Buffer.from(
          JSON.stringify({
            format: 'pkc2-folder-export-bundle',
            version: 1,
            source_folder_lid: 'big',
            source_folder_title: '大量フォルダ',
            scope: 'recursive',
            text_count: 101,
            textlog_count: 0,
            compact: false,
            entries: bigNotes,
            folders: [{ lid: 'big', title: '大量フォルダ', parent_lid: null }],
          }),
        ),
      },
      ...bigNotes.map((n) => ({ name: n.filename, data: innerText(n.lid, n.title) })),
    ]),
  });
  // 取り込んだ後は、いまの階層(「2026」の中)のまま ── 束 F1 以降、開いているフォルダへ入るので、ルートへ戻さず
  // その場で大量のフォルダの行を押す(以前は取り込み先がルートだった)
  /**
   * 🔴 **書き終わりを先に待つ**(混んだ機械で 24 回中 21 回落ちた ── `--repeat-each 24 --workers 8`)。
   * ⚠ 101 件の書込は、並列で混むと既定の 5 秒を超える。書いている間は「取り込み中」の帯が出ていて、
   *   終わると「取り込み時の注意」の帯とステータスバーが**差し込まれ**、中央のペインが縮む。
   *   待たずに「ほか 1 件」を押しに行くと、①行がまだ無い ②押す直前に帯が出て、ボタンがペインの下へはみ出す、のどちらかで落ちる。
   * 🔑 帯は製品の正しい動き(取り込みの結果を言う)。**待つ相手はアプリ自身の完了の合図**(固定の待ちではない)。
   */
  await expect(
    page.locator('[data-pkc-region="status"]'),
    '2 本目の取り込み(102 件)が書き終わらない',
  ).toContainText('取り込み完了: 102 件', { timeout: 30_000 });
  const bigRow = page
    .locator('[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]')
    .filter({ hasText: '大量フォルダ' });
  await expect(bigRow, '取り込んだ大量のフォルダが、開いているフォルダ(「2026」)の中に出ない').toHaveCount(1);
  await clickReal(page, bigRow);
  const more = page.locator('[data-pkc-region="folder-overview"] [data-pkc-field="overview-more"]');
  await expect(more, '100 件を超えるフォルダの概要に「ほか N 件」の押し口が出ない').toHaveText(
    'ほか 1 件を左のペインで開く',
  );
  await expect(page.locator('[data-pkc-region="filer-breadcrumb"]'), '前提:押す前は左の一覧はルート').not.toContainText(
    '大量フォルダ',
  );
  /**
   * ⚠ **取り込みの書き込みが済み、押し口の位置が落ち着いてから押す**(全量・並列の smoke で 2 通りに落ちた:
   *   「H3 に覆われた」/ 押せたのに中へ移らない)。取り込みの後に「取り込み時の注意」の帯が遅れて出ると、面が縮んで
   *   押し口が動く ── 押す直前に動けば、クリックは別の物に落ちる。user から見ても押す前に動く物は押さない。
   */
  await writesLanded(page);
  let lastY = Number.NaN;
  await expect
    .poll(
      async () => {
        const y = (await more.boundingBox())?.y ?? Number.NaN;
        const still = y === lastY;
        lastY = y;
        return still;
      },
      { message: '「ほか N 件」の位置が落ち着かない', intervals: [250] },
    )
    .toBe(true);
  /**
   * 🔴 **送って見せた「ほか N 件」が、描いた後に跳ねない**(#1929 から切り出し。全量の負荷で 10 回中 9〜10 回落ちた原因)。
   *
   * ⚠ 概要の行は `content-visibility: auto` で、まだ描いていない行の高さを**見積もり**で置く。見積もりは
   *   長らく `24px` だったが、行(= ボタン)の実寸は `--row-h`(26px)── 送った先で行が描かれるたびに 2px ずつ伸び、
   *   ボタンが**本文ペインの下端の外**へ落ちた。静かな箱では押すほうがフレームより先に済むので通っていた
   *   (= 負荷でだけ見える**製品の跳ね**)。キーボードで焦点を移した人にも同じことが起きる。
   * 🔑 見るのは「送った直後」と「3 フレーム描いた後」の位置が同じこと。⚠ 送るのも読むのも**同じ evaluate の中**で
   *   続けてやる(送ってから読むまでに 1 フレーム挟まると、直す前でも跳ねた後の位置どうしを比べて通ってしまう)。
   */
  const jump = await more.evaluate(async (el) => {
    const top = (): number => Math.round(el.getBoundingClientRect().top);
    el.scrollIntoView({ block: 'nearest' });
    const at0 = top();
    for (let f = 0; f < 3; f++) await new Promise((r) => requestAnimationFrame(r));
    return { at0, at3: top() };
  });
  expect(jump.at3, `送って見せた「ほか N 件」が、行を描いたら動いた(${jump.at0} → ${jump.at3})`).toBe(jump.at0);
  await clickReal(page, more);
  await expect(
    page.locator('[data-pkc-region="filer-breadcrumb"]'),
    '「ほか N 件」を押しても、左の一覧がそのフォルダの中へ移らない',
  ).toContainText('大量フォルダ');
  await expect(rows, '左の一覧に 101 件が並んでいない').toHaveCount(101);

  expect(errors).toEqual([]);
});

test('段⑥: `.entry.zip` の base64 添付が実 IDB で画像として描画される', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // 🔴 PKC2 の writer が実際に吐いたファイル。`assets/<key>` は **base64 テキスト**で、
  // 復号せずに保存すると「開けないのに壊れて見えない」添付になる
  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'attachment.entry.zip',
    mimeType: 'application/zip',
    buffer: readFileSync(`${process.cwd()}/tests/fixtures/pkc2/attachment.entry.zip`),
  });

  await expect(page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]')).toHaveCount(1);
  await clickReal(page, '[data-pkc-region="filer-table"] [data-pkc-entry]');
  // 実ブラウザが画像として decode できる = base64 が正しく復号されている
  await expectImageRendered(page, '[data-pkc-field="attachment-media"]');

  expect(errors).toEqual([]);
});

test('🔴 P7 段②: 素の md を取り込む ── 宣言(file_handlers)と導線が一致する', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // ⚠ **manifest が宣言する拡張子をピッカーでも選べる**こと。ここが欠けると
  // `file_handlers` で `.md` を宣言しているのに、アプリからは選べない
  const accept = await page
    .locator('[data-pkc-field="import-input"]')
    .getAttribute('accept');
  expect(accept).toContain('.md');
  expect(accept).toContain('.markdown');
  // md は複数選択できる(1 件ずつ entry になる)
  expect(
    await page.locator('[data-pkc-field="import-input"]').getAttribute('multiple'),
  ).not.toBeNull();

  // ⚠ **ボタンを実際に押す**経路を通す(hidden input へ直接入れると導線の断線を見逃す)
  const chooser = page.waitForEvent('filechooser');
  await clickReal(page, '[data-pkc-region="collection-bar"] [data-pkc-action="import-file"]');
  // ⚠ MIME は **空**で渡す ── OS のピッカーは `.md` に MIME を付けないことが多い。
  // ここを text/markdown で埋めると「MIME で振り分ける」実装でも緑になる
  await (await chooser).setFiles([
    { name: '会議メモ.md', mimeType: '', buffer: Buffer.from('# 会議メモ\n\n決めたこと\n', 'utf-8') },
    {
      name: 'frontmatter.markdown',
      mimeType: '',
      buffer: Buffer.from('---\ntitle: 正本\nnested:\n  a: 1\n---\n本文\n', 'utf-8'),
    },
  ]);

  // 実 sqlite からの再読込を経て 2 件が sidebar に現れる
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(2);
  await expect(rows.locator('[data-pkc-field="title"]')).toHaveText(['会議メモ', '正本']);

  // 🔴 **取り込んだノートが画面に出る**(2026-08-05、user 報告
  //    「開いたら何も起きずに終わる」)。直す前は一覧の末尾に足すだけで、
  //    中央は「左の一覧から選ぶと…」のまま、反応は左下 12px の「取込完了」だけだった。
  //    ⚠ 複数選んだら**最後の 1 件**を開く(user が最後に指した物)
  await expect(
    page.locator('[data-pkc-field="detail-body"]'),
    '取り込んだのに本文が出ない',
  ).toBeVisible();
  await expect(page.locator('[data-pkc-field="detail-title"]')).toHaveText('正本');
  await expect(rows.nth(1)).toHaveAttribute('data-pkc-selected', /.*/);

  // 🔴 **本文が原文のまま**入っている(frontmatter を再構築していない)。
  // editor を開いて textarea の値そのものを見る ── rendered だけ見ると
  // frontmatter は表示されないので、消えていても気づけない
  const secondLid = await rows.nth(1).getAttribute('data-pkc-entry');
  await clickReal(page, `[data-pkc-entry="${secondLid}"]`);
  await clickReal(page, '[data-pkc-action="start-edit"]');
  await expect(page.locator('[data-pkc-field="editor-body"]')).toHaveValue(
    '---\ntitle: 正本\nnested:\n  a: 1\n---\n本文\n',
  );

  // 🔴 #1087 行が多いフォルダの表は、画面の外の行を組まない(格子 + `content-visibility`)。
  // ⚠ 起動を足さず、この道中へ載せた(smoke の起動の予算)── 同じ画面で md を 320 件足す。
  // 見るのは「届いている(計算後の値)」と「行が user の操作に応える」の 2 つ。画素の一致は
  // 手元の撮影で見た(変更前後の画像の差)── ここは**壊れたら鳴る**側だけを持つ。
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="cancel-edit"]');

  // 🔴 #1087 Shift_JIS の file も、画面から取り込んで読める字になる(文字コードを見分けて読む)。
  // ⚠ 起動を足さず、この道中へ載せた。直す前は UTF-8 固定で読み、題名が `�` だらけだった
  await page.locator('[data-pkc-field="import-input"]').setInputFiles([
    {
      name: 'sjis.md',
      mimeType: '',
      // 「# 山田 太郎」の Shift_JIS
      buffer: Buffer.from([0x23, 0x20, 0x8e, 0x52, 0x93, 0x63, 0x20, 0x91, 0xbe, 0x98, 0x59, 0x0a]),
    },
  ]);
  await expect(page.locator('[data-pkc-field="detail-title"]'), 'Shift_JIS の題名が化けた').toHaveText('山田 太郎');

  const bulk = Array.from({ length: 320 }, (_, i) => ({
    name: `bulk-${String(i).padStart(3, '0')}.md`,
    mimeType: '',
    buffer: Buffer.from(`# bulk ${i}\n`, 'utf-8'),
  }));
  await page.locator('[data-pkc-field="import-input"]').setInputFiles(bulk);
  const table = page.locator('[data-pkc-region="filer-table"]');
  // 🔴 #1087 台帳④: 格子では見えている塊だけ行を組むので、行の総数は DOM では数えない。格子の印(行が 300 件を超えた)が付き、
  //   塊が 7 つ(323 行 ÷ 50)になるのを待つ ── 3 件 + 320 件が全部一覧に入ったことの証拠
  await expect(table, '320 件足した行が出ない(3 件 + 320 件)').toHaveAttribute('data-pkc-grid', '', { timeout: 60000 });
  await expect(table.locator('tbody'), '323 行が 50 行ずつの塊に分かれていない').toHaveCount(7, { timeout: 60000 });
  const look = await page.evaluate(() => {
    const t = document.querySelector<HTMLElement>('[data-pkc-region="filer-table"]')!;
    const trs = [...t.querySelectorAll<HTMLElement>('tbody tr[data-pkc-entry]')];
    const body = trs[3]!;
    const th2 = t.querySelector<HTMLElement>('thead th:last-child')!.getBoundingClientRect();
    const td2 = body.querySelector<HTMLElement>('td:last-child')!.getBoundingClientRect();
    const cs = getComputedStyle(body);
    const chunk = getComputedStyle(body.parentElement!);
    return {
      display: cs.display,
      cv: cs.contentVisibility,
      contain: cs.contain,
      chunkCv: chunk.contentVisibility,
      chunks: t.querySelectorAll('tbody').length,
      height: body.getBoundingClientRect().height,
      // 見出しの列と行の列が揃っている(格子の列が表の列と同じ幅・同じ位置)
      thX: th2.x,
      tdX: td2.x,
      thW: th2.width,
      tdW: td2.width,
      all: trs.length,
    };
  });
  expect(look.display, '行が格子になっていない').toBe('grid');
  // 🔑 画面外を組まない指定は 50 行の塊(tbody)に付く ── 行ごとだと行の数だけ見張りが張られる(#1087)
  expect(look.chunkCv, '塊に content-visibility: auto が効いていない').toBe('auto');
  expect(look.cv, '行にも content-visibility が残っている(行の数だけ見張りが張られる)').toBe('visible');
  // ⚠ ブラウザは `layout paint style` を同じ意味の `content` と返す
  expect(look.contain, '行の閉じ込めが無い(文字が 1px ずれる)').toMatch(/^content$|layout/);
  expect(look.chunks, '323 行が 50 行ずつの塊に分かれていない').toBe(7);
  expect(Math.abs(look.height - 26), `行の高さが 26px から動いている(${look.height})`).toBeLessThan(0.6);
  expect(Math.abs(look.thX - look.tdX), '見出しと行の「更新日」の列の位置が揃っていない').toBeLessThan(0.6);
  expect(Math.abs(look.thW - look.tdW), '見出しと行の「更新日」の列の幅が揃っていない').toBeLessThan(0.6);
  // 見えている塊(と前後)だけ行を組む ── 全部は組まない(組んだ行は 1 つ以上・323 未満)
  expect(look.all, '行が 1 つも組まれていない').toBeGreaterThan(0);
  expect(look.all, '全件を組んでいる(見えている行だけにならない)').toBeLessThan(323);
  // 画面の外の行へも、押して届く(スクロールして押す)── 最後の行を選べる
  await page.evaluate(() => {
    const h = document.querySelector<HTMLElement>('[data-pkc-region="browse-host"]')!;
    h.scrollTop = h.scrollHeight;
  });
  const last = rows.filter({ hasText: 'bulk 319' });
  await expect(last, '末尾の行が、スクロールしても組まれない').toHaveCount(1);
  await last.scrollIntoViewIfNeeded();
  await last.click();
  await expect(last, '遠くの行を押しても選べない').toHaveAttribute('data-pkc-selected', /.*/);
  // ↑ で 1 つ上の行へ焦点が動く(キーボードの近道が格子でも効く)
  const lastLid = await last.getAttribute('data-pkc-entry');
  await page.keyboard.press('ArrowUp');
  const focusedLid = await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.getAttribute('data-pkc-entry') ?? null,
  );
  expect(focusedLid, '↑ を押しても別の行へ焦点が動かない').not.toBe(lastLid);
  expect(focusedLid, '↑ の先が行ではない').not.toBeNull();

  /**
   * 🔴 #1852 束 B1: 他のアプリが書く `Tags:`(大文字始まり)で書いたタグも、取り込むとタグとして読める。
   * ⚠ 起動を足さず、この道中へ載せた。
   */
  await page.locator('[data-pkc-field="import-input"]').setInputFiles([
    {
      name: 'tags-upper.md',
      mimeType: '',
      buffer: Buffer.from('---\nTags: [取込タグ]\n---\n# 取込タグの本\n', 'utf-8'),
    },
  ]);
  await expect(page.locator('[data-pkc-field="detail-title"]'), '台の前提:取り込んだノートが開かない').toHaveText(
    '取込タグの本',
    { timeout: 10_000 },
  );
  await expect(
    page.locator('[data-pkc-region="inspector"] [data-pkc-field="inspector-tag"]'),
    '`Tags:` で書いたタグがタグとして読まれていない',
  ).toHaveText(/取込タグ/);

  /**
   * 🔴 #1852 束 F1(依頼 171): 「取り込む」で `.txt` を選ぶと、拡張子の無い題名のノートが 1 件できる。
   * ⚠ 起動を足さず、この道中へ載せた。ボタン → ピッカーの経路で選ぶ(accept に `.txt` が在ることも見る)。
   */
  expect(
    await page.locator('[data-pkc-field="import-input"]').getAttribute('accept'),
    '取り込みの選択に .txt が無い',
  ).toContain('.txt');
  const titlesNow = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry] [data-pkc-field="title"]');
  const txtBefore = await titlesNow.filter({ hasText: /^テキストメモ/ }).count();
  const txtChooser = page.waitForEvent('filechooser');
  await clickReal(page, '[data-pkc-region="collection-bar"] [data-pkc-action="import-file"]');
  await (await txtChooser).setFiles([
    { name: 'テキストメモ.txt', mimeType: '', buffer: Buffer.from('ただの文字\n', 'utf-8') },
  ]);
  await expect(page.locator('[data-pkc-field="detail-title"]'), '.txt を取り込んでも開かない / 題名に拡張子が残る').toHaveText(
    'テキストメモ',
    { timeout: 10_000 },
  );
  expect(txtBefore, '台の前提:同じ題名が先に居る').toBe(0);
  await expect(titlesNow.filter({ hasText: /^テキストメモ$/ }), '.txt のノートが 1 件できない').toHaveCount(1);
  await expect(titlesNow.filter({ hasText: /テキストメモ\.txt/ }), '題名に .txt が残っている').toHaveCount(0);

  /**
   * 🔴 #1852 束 F1(依頼 340): フォルダを開いた状態で `.md` を取り込むと、そのノートはフォルダの子として出る。
   *   ルートへ戻すと見えず、フォルダを開き直すと見える。
   */
  const lidsBeforeFolder = new Set(
    await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').evaluateAll((els) =>
      els.map((e) => e.getAttribute('data-pkc-entry') ?? ''),
    ),
  );
  await createEntry(page, 'folder');
  const folderRowSel = '[data-pkc-region="filer-table"] tbody tr[data-pkc-archetype="folder"]';
  await expect(page.locator(folderRowSel), '台の前提:フォルダが作れない').toHaveCount(1);
  const homeLid = (await page.locator(folderRowSel).getAttribute('data-pkc-entry'))!;
  expect(lidsBeforeFolder.has(homeLid)).toBe(false);
  // 作った直後は編集中 ── 保存して閉じてから入る(編集中は取り込みもフォルダへ入るのも断られる)
  await clickReal(page, '[data-pkc-region="detail"] [data-pkc-action="commit-edit"]');
  await expect(page.locator('[data-pkc-region="detail"] [data-pkc-action="commit-edit"]')).toHaveCount(0);
  await enterFolderRow(page, `[data-pkc-region="filer-table"] [data-pkc-entry="${homeLid}"]`);
  await expect(page.locator('[data-pkc-field="filer-create-target"]'), '台の前提:フォルダの中に入れていない').toContainText(
    '新しく作るものは',
  );
  await page.locator('[data-pkc-field="import-input"]').setInputFiles([
    { name: 'フォルダ行き.md', mimeType: '', buffer: Buffer.from('# フォルダ行き\n', 'utf-8') },
  ]);
  await expect(page.locator('[data-pkc-field="detail-title"]'), '台の前提:取り込んだノートが開かない').toHaveText(
    'フォルダ行き',
    { timeout: 10_000 },
  );
  const inFolder = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry] [data-pkc-field="title"]');
  await expect(inFolder.filter({ hasText: /^フォルダ行き$/ }), '開いているフォルダの中に入っていない').toHaveCount(1);
  // ルートへ戻る(パンくずの先頭)── 子なのでルートの一覧には居ない
  await clickReal(page, '[data-pkc-region="filer-breadcrumb"] [data-pkc-action="enter-folder"]:not([data-pkc-entry])');
  await expect(page.locator('[data-pkc-field="filer-create-target"]')).toHaveCount(0);
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry] [data-pkc-field="title"]').filter({ hasText: /^フォルダ行き$/ }),
    '取り込んだノートがルートに居る(フォルダの子になっていない)',
  ).toHaveCount(0);
  await enterFolderRow(page, `[data-pkc-region="filer-table"] [data-pkc-entry="${homeLid}"]`);
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry] [data-pkc-field="title"]').filter({ hasText: /^フォルダ行き$/ }),
    'フォルダを開き直してもノートが見えない',
  ).toHaveCount(1);

  /**
   * 🔴 #1852 束 F1(依頼 172): 窓へフォルダを落とすと「フォルダのままでは取り込めません」と出る。
   * ⚠ 本物の OS ドラッグは起こせない ── 本物のフォルダは `webkitGetAsEntry().isDirectory === true` の item として来る。
   *   その形の dataTransfer を `drop` に載せる(ブラウザが作る形そのものではなく、binder が読む口だけの再現)。
   */
  const before = await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').count();
  await page.evaluate(() => {
    const ev = new DragEvent('drop', { bubbles: true, cancelable: true });
    // ブラウザはフォルダを「大きさ 0 の名前だけの file」としても渡す(files にも getAsFile にも居る)
    const dirFile = new File([], '資料フォルダ');
    const real = new DataTransfer();
    real.items.add(dirFile);
    const fake = {
      types: ['Files'],
      files: real.files,
      items: [
        { kind: 'file', getAsFile: () => dirFile, webkitGetAsEntry: () => ({ isDirectory: true, name: '資料フォルダ' }) },
      ],
      getData: () => '',
    };
    Object.defineProperty(ev, 'dataTransfer', { value: fake });
    document.querySelector('[data-pkc-region="filer-table"]')!.dispatchEvent(ev);
  });
  // 断りはシステムのメッセージへ積まれる(状態の行には出ない)── 設定の「メッセージ」を開いて読む
  expect(await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').count(), 'フォルダの落としでノートが増えた').toBe(before);

  /**
   * 🔴 #1852 束 F1(依頼 170 / 171): `.txt` を窓へ落とすと、添付ではなくノートとして取り込む。
   * 本物の OS ドラッグは起こせない ── 実 File を載せた DataTransfer の drop で、binder が読む口を通す。
   */
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['落とした文字\n'], '落としたメモ.txt', { type: 'text/plain' }));
    document
      .querySelector('[data-pkc-region="filer-table"]')!
      .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await expect(
    page.locator('[data-pkc-region="filer-table"] [data-pkc-entry] [data-pkc-field="title"]').filter({ hasText: '落としたメモ' }),
    '.txt を落としてもノートにならない',
  ).toHaveCount(1);
  expect(await page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]').count()).toBe(before + 1);
  await page.evaluate(() => {
    // 「画面が隠れた」を合成して、積み待ちのメッセージを流す(5 秒待つより決定的)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  await clickReal(page, '[data-pkc-action="set-view"][data-pkc-view="settings"]');
  await clickReal(page, '[data-pkc-view-pane="settings"] [data-pkc-action="open-messages"][data-pkc-message-lid="sys-messages"]');
  await expect(
    page.locator('[data-pkc-view-pane="detail"]'),
    'フォルダを落としても断りがメッセージに出ない',
  ).toContainText('フォルダのままでは取り込めません', { timeout: 10_000 });
  await expect(page.locator('[data-pkc-view-pane="detail"]')).toContainText('(フォルダ)は、フォルダのままでは取り込めません(中のファイルを選んでください)');
  // ⚠ メッセージの記録は user の入力(フォルダ名)を「…」に伏せる ── 名前そのものは出ない

  expect(errors).toEqual([]);
});

test('🔴 バックアップ: 書き出して → 取り込み直すと中身が戻る(round-trip)', async ({ page }) => {
  // 往復 + ゴミ箱 + ノート 4000 件を CPU 6 分の 1 で取り込んで「やめる」まで 1 本に通すので、素の箱でも 25 秒前後かかる。
  // 既定の 30 秒だと、負荷のある箱では「その時点で待っていた assert」(やめた知らせ / ボタンが消える)が落ちる(落ちる場所は原因ではない)
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // まず PKC2 から取り込んで中身を作る(添付つき = bytes まで往復させる)
  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'backup.pkc2.zip',
    mimeType: 'application/zip',
    buffer: pkc2Zip(),
  });
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(2);

  /**
   * 🔴 #1852 束 F2(依頼 105-2・297 A): ゴミ箱のノートも書き出しに入り、取り込むとゴミ箱へ戻る(生きた一覧には出ない)。
   * 既存の往復の道中に足す ── 書き出す前にノートを 1 件作ってゴミ箱へ入れる(生きた 2 件は変わらない)。
   */
  await createEntry(page, 'text');
  await page.locator('[data-pkc-field="editor-title"]').fill('ゴミ箱のメモ');
  await page.locator('[data-pkc-field="editor-body"]').fill('捨てたノートの本文\n');
  await clickReal(page, '[data-pkc-action="commit-edit"]');
  await expect(rows).toHaveCount(3);
  await clickReal(page, rows.filter({ hasText: 'ゴミ箱のメモ' }));
  await page.keyboard.press('Delete');
  await expect(rows, 'ゴミ箱へ入っていない').toHaveCount(2);

  // 📤 書き出す(実ブラウザの Blob → <a download> 経路を通す)
  const dl = page.waitForEvent('download');
  await clickReal(page, '[data-pkc-action="export-archive"]');
  const download = await dl;
  // 🔴 コレクション全体のバックアップの末尾は `.pkc3-full.zip`(#1017 段④b)
  expect(download.suggestedFilename()).toMatch(/\.pkc3-full\.zip$/);
  // 🔴 #1643: 書き出した結果の知らせに、保存したファイルの名前が入る(ダウンロード欄から探す手掛かり)
  await expect(page.locator('[data-pkc-region="status"]')).toContainText(/書き出しました: 「.+\.pkc3-full\.zip」/);
  const path = await download.path();
  expect(path).not.toBeNull();

  /**
   * 🔴 バックアップを画面へ**落とす**と、添付にならず取り込みの確認が出る(#1632)。
   * ⚠ 直す前は落とすと添付に倒れ、「元に戻したつもりが zip が増えただけ」になった。既存の道中の続き。
   * 対照群: 確認で「やめる」と、ノートも添付も増えない(落としただけでは入れ替わらない)。
   */
  const zipBytes = readFileSync(path!).toString('base64');
  await page.evaluate((b64) => {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([u8], 'dropped.pkc3-full.zip', { type: 'application/zip' }));
    const target = document.querySelector('[data-pkc-region="detail"]') ?? document.body;
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, zipBytes);
  const droppedConfirm = await answerAppDialog(page, 'cancel', { timeout: 15_000 });
  expect(droppedConfirm, '落としたバックアップに取り込みの確認が出ない').toMatch(/ノート \d+ 件/);
  await expect(rows, '「やめる」を押したのに件数が増えた').toHaveCount(2);
  // ⚠ やめた取り込みの後始末が済むまで待つ ── 済む前に渡すと、門が「どれかが動いています」と断る(作りどおり。全量・並列で落ちた)
  await assetGateIdle(page);

  // 🔴 取り込み直す ── **自分の書出しを自分で読み戻せる**ことがバックアップの条件
  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'restored.pkc3.zip',
    mimeType: 'application/zip',
    buffer: readFileSync(path!),
  });
  // 🔴 #1017 段④b 追補: PKC3 のバックアップは取込前に中身を確認する ──
  // ノート・添付・つながり・履歴の表が出て、「取り込む」を押すまで進まない
  // ⚠ 表は zip の中身を読んでから出す ── 負荷で 5 秒を越えて落ちた(全量・並列)。速さはこの test の主張ではないので 15 秒待つ
  const confirmText = await answerAppDialog(page, 'ok', { timeout: 15_000 });
  expect(confirmText).toMatch(/ノート \d+ 件/);
  // 🔴 #1852 束 F2: 確認の表に、ゴミ箱のノートが「ゴミ箱に入った状態で戻ります」と出る(`archive-preview.ts`)
  expect(confirmText, '確認にゴミ箱のノートが出ない').toContain('ゴミ箱のノート 1 件(ゴミ箱に入った状態で戻ります)');
  // 🔴 #1643: 窓の頭に「ファイル名(いつ取ったか)」、末尾に「残る・追加・取り消せる」の安心の 1 行
  expect(confirmText.split('\n')[0]).toMatch(/^restored\.pkc3\.zip\(.+ に取りました\)$/);
  expect(confirmText.trimEnd().endsWith('いまのノートはそのまま残り、これが追加されます。取り込んだ後でも取り消せます。')).toBe(true);

  // 同じ内容がもう 1 組入る(取込は常に追加 ── 上書きしない)
  await expect(rows).toHaveCount(4);
  // 添付も戻っている(content addressing なので blob は 1 本のまま)
  const restored = rows.filter({ hasText: 'dot.png' });
  await expect(restored).toHaveCount(2);
  await clickReal(page, '[data-pkc-region="filer-table"] [data-pkc-entry]:last-child');
  await expectImageRendered(page, '[data-pkc-field="attachment-media"]');

  // 🔴 **履歴も戻る**(P6e)。ここは実 sqlite の逆向きパッチを通る唯一の検証 ──
  // 鎖の decode は worker の中にしかないので、unit では届かない。
  // ⚠ 見るのは件数ではなく**本文**。件数だけだと「別の状態列が入った」を見逃す
  const restoredNote = rows.filter({ hasText: 'ZIP のノート' }).last();
  await clickReal(page, '[data-pkc-region="filer-table"] [data-pkc-entry]:nth-child(3)');
  await expect(restoredNote).toBeVisible();
  await clickInspectorMoreItem(page, 'show-history');
  await expect(page.locator('[data-pkc-rev-order]')).toHaveCount(2);
  // ⚠ 件数だけでは「別の状態列が入った」を見逃す ── **本文**まで見る。
  // 一番古い版を開いて、元の一番古い本文が戻ることを確かめる
  await clickReal(page, '[data-pkc-rev-order]:last-child [data-pkc-rev-id]');
  await expect(page.locator('[data-pkc-region="detail"]')).toContainText('古い本文');

  // 🔴 **バックアップの取り込みも取り消せる**(#535 ② の漏れ)── 結果の欄に「取り込みを取り消す」が出て、
  //   押すと**いま取り込んだ 2 件だけ**がゴミ箱へ入る(元の 2 件は残る)
  const undo = page.locator('[data-pkc-action="undo-import"]');
  await expect(undo, 'バックアップを取り込んだのに取り消しが出ない').toBeVisible();
  await expect(undo).toHaveAttribute('title', /いま取り込んだ 2 件/);
  // 🔴 #1852 束 F2: 取り込んだゴミ箱のノートは、生きた一覧(4 件)に出ず、ゴミ箱の一覧に出る
  await expect(rows.filter({ hasText: 'ゴミ箱のメモ' }), 'ゴミ箱のノートが生きた一覧に出た').toHaveCount(0);
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('ゴミ箱のノート 1 件');
  await clickReal(page, '[data-pkc-region="rail"] [data-pkc-action="show-trash"]');
  await expect(
    page.locator('[data-pkc-region="filer-trash"] li').filter({ hasText: 'ゴミ箱のメモ' }),
    '取り込んだゴミ箱のノートがゴミ箱の一覧に出ない',
  ).toHaveCount(2); // 書き出す前から居る 1 件 + 取り込みで戻った 1 件(同じ題が 2 つ。1 つなら戻っていない)
  await clickReal(page, '[data-pkc-action="hide-trash"]');
  await expect(rows, 'ゴミ箱を閉じたら生きた一覧(4 件)へ戻る').toHaveCount(4);
  await clickReal(page, '[data-pkc-action="undo-import"]');
  await expect(rows, '取り消しても取り込んだ分が残っている').toHaveCount(2);

  /**
   * 🔴 #1852 束 F2(依頼 253): 長い取り込みは、0.8 秒たっても終わらないと「取り込みをやめる」が出て、押すとノートが増えない。
   * 時間を伸ばす道具 = 大きな取り込み(ノート 4000 件)+ CDP で CPU を絞る(`delayMs` は 800 ms 固定の既定のまま)。
   * ⚠ 終わってしまっては押せない ── 出るまで待てなければ落ちる(「出ないこと」を通さない)。
   */
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const bigEntries = Array.from({ length: 4000 }, (_, i) => ({
    lid: `big${i}`,
    title: `大量${i}`,
    archetype: 'text',
    body: `# 大量${i}\n${'本文 '.repeat(200)}\n`,
    created_at: '2025-03-04T05:06:07.000Z',
  }));
  const bigHtml = pkc2Html().replace(
    '"entries":[',
    `"entries":[${bigEntries.map((e) => JSON.stringify(e)).join(',')},`,
  );
  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'big.html',
    mimeType: 'text/html',
    buffer: Buffer.from(bigHtml, 'utf-8'),
  });
  const cancelJob = page.locator('[data-pkc-action="cancel-job"]');
  await expect(cancelJob, '長い取り込みに「取り込みをやめる」が出ない').toBeVisible({ timeout: 20_000 });
  await expect(cancelJob).toHaveText('取り込みをやめる');
  await cancelJob.click();
  await expect(page.locator('[data-pkc-region="status"]'), 'やめた知らせが出ない').toContainText('取り込みをやめました', {
    timeout: 60_000,
  });
  await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await expect(cancelJob, 'やめた後もボタンが残る').toHaveCount(0);
  await expect(rows, 'やめたのにノートが増えた(ゴミ箱へ移っていない)').toHaveCount(2);

  expect(errors).toEqual([]);
});

test('🔴 このノートを書き出す ── 消す前の導線が実際に働く', async ({ page }) => {
  // user 指示 2026-08-02:「そういうのは削除じゃなくて**アーカイブエクスポートの
  // 導線**を用意すればいいのでは?」── 削除の隣にあり、押すと 1 件ぶんの
  // `.pkc3.zip` が落ち、**そのまま取り込み直せる**ところまでを見る
  const errors = collectPageErrors(page);
  await gotoApp(page);
  await page.evaluate(() => {
    const orig = HTMLAnchorElement.prototype.click;
    (window as unknown as { __n: string[] }).__n = [];
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      (window as unknown as { __n: string[] }).__n.push(`${this.download}|${this.isConnected}`);
      return orig.call(this);
    };
  });

  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'backup.pkc2.zip',
    mimeType: 'application/zip',
    buffer: pkc2Zip(),
  });
  const rows = page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]');
  await expect(rows).toHaveCount(2);

  // 履歴を持つノートを開く ── 書き出しは履歴ごと出る
  await clickReal(page, '[data-pkc-entry="z1"]');
  const dl = page.waitForEvent('download');
  await clickExportMenuItem(page, 'export-entry');
  const download = await dl;
  // ファイル名は**ノートの題名**(コンテナ名ではない)
  // ⚠ ファイル名は `download.suggestedFilename()` では見ない ── **この headless
  // Chromium は非 ASCII の download 名を丸ごと捨てて "download" にする**
  // (実測: ASCII は通り、日本語は全部 "download")。実データの題名はほぼ日本語なので、
  // ここで assert すると「環境の性質」を「アプリの不具合」と読み違える。
  // アプリが制御しているのは `<a download>` の値なので、そこを直接見る
  const anchorNames = await page.evaluate(
    () => (window as unknown as { __n?: string[] }).__n ?? [],
  );
  expect(anchorNames).toHaveLength(1);
  // 題名は**ノートのもの**(コンテナ名 "PKC3" ではない)。
  // 🔴 1 ノートの書出しの末尾は `.pkc3-notes.zip`(#1017 段④b)
  expect(anchorNames[0]).toMatch(/^ZIP-のノート-\d{8}\.pkc3-notes\.zip\|true$/);

  const path = await download.path();
  const names = zipNames(readFileSync(path!));
  expect(names).toContain('container.json');

  // 🔴 取り込み直すと **1 件だけ**増える(他のノートが混ざっていない)
  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'one.pkc3.zip',
    mimeType: 'application/zip',
    buffer: readFileSync(path!),
  });
  // 🔴 #1017 段④b 追補: 1 ノートのバックアップ(`.pkc3-notes.zip` 相当)でも
  // 同じ確認が出る(判定は manifest.format だけ ── file 名は見ない)
  expect(await answerAppDialog(page, 'ok')).toMatch(/ノート \d+ 件/);
  await expect(rows).toHaveCount(3);

  // 履歴も一緒に戻っている
  await clickReal(page, '[data-pkc-region="filer-table"] [data-pkc-entry]:last-child');
  await clickInspectorMoreItem(page, 'show-history');
  await expect(page.locator('[data-pkc-rev-order]')).toHaveCount(2);

  expect(errors).toEqual([]);
});

test('🔴 可搬 HTML: 書き出したファイルが**単体で開いて読める**', async ({ page }) => {
  const errors = collectPageErrors(page);
  await gotoApp(page);

  // 添付つきの中身を作る(base64 の流し込みまで往復させる)
  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'backup.pkc2.zip',
    mimeType: 'application/zip',
    buffer: pkc2Zip(),
  });
  await expect(page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]')).toHaveCount(2);

  const dl = page.waitForEvent('download');
  // ⚠ #1017 段④a でこの操作は右の列(何も選んでいないとき)へ移った ── 先に出す
  await gotoCollectionPane(page);
  await clickExportMenuItem(page, 'export-html');
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/\.html$/);
  // ⚠ `download.path()` は**拡張子の無い**一時ファイルを指す ── `file://` で開くと
  // Chromium が HTML と判定せず、素のテキストとして表示される(= script が動かない)。
  // 実際に user が受け取るのは `.html` なので、`.html` として保存してから開く
  const file = join(tmpdir(), `pkc3-portable-${process.pid}.html`);
  await download.saveAs(file);

  // 🔴 **アプリではなく書き出したファイルそのものを開く** ── 単体で成立するか
  const viewer = await page.context().newPage();
  const viewerErrors = collectPageErrors(viewer);
  await viewer.goto(`file://${file}`);

  // 一覧が出て、最初の entry が自動で開く
  const items = viewer.locator('#pkc-list button');
  await expect(items).toHaveCount(2);
  await expect(viewer.locator('#pkc-title')).toHaveText('ZIP のノート');
  // 🔴 本文の `<!--` + `<script` を**素通りで**読めている = トークナイザが
  // 壊れていない。退避が足りないとページごと真っ白になり、ここへ到達しない
  await expect(viewer.locator('#pkc-body')).toContainText('本文');
  // ⚠ 1 文字一致では見ない ── 本文は markdown として描かれるので、typographer が
  //    `"x"` を丸引用符に変える(それは正しい)。危険なのは **`<` が飲み込まれる**ほうで、
  //    こちらは 1 個でも欠けたら本文が静かに消えている
  await expect(viewer.locator('#pkc-body')).toContainText('<script src=');
  expect(
    await viewer.locator('#pkc-body').evaluate((el) => (el.textContent ?? '').split('<').length - 1),
    '`<` が飲み込まれている(本文が静かに欠けている)',
  ).toBe(2);
  await expect(viewer.locator('script')).toHaveCount(2); // データ用 + 閲覧 UI

  // 🔴 **描かれている**(P8 段⑲)── かつては本文を丸ごと `<pre>` に入れていたので、
  //    見出しも箇条書きも記号のままだった
  expect(
    await viewer.locator('#pkc-body p, #pkc-body h1, #pkc-body h2, #pkc-body ul, #pkc-body ol').count(),
    '本文が markdown として描かれていない',
  ).toBeGreaterThan(0);

  // 添付を持つ entry へ切り替えると、base64 から復元した画像が**実際に描画**される
  await items.nth(1).click();
  const img = viewer.locator('#pkc-body img');
  await expect(img).toHaveCount(1);
  await expect(img).toHaveAttribute('src', /^blob:/);
  await expect
    .poll(async () => viewer.locator('#pkc-body img').evaluate((el) =>
      (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0))
    .toBe(true);

  // ── 🔴 fence の「描画 / 原文」切替が閲覧側でも成立しているか。
  //    閲覧用 HTML には CSS-only トグルの規則が 1 行も無く、**両方出て**いた
  //    (表の下に原文、押しても効かないチェックボックス、紙では二重に刷る)。
  //    ⚠ CSS の効きは happy-dom では測れない ── ここが唯一の観測点
  await items.nth(0).click();
  const fenceSrc = viewer.locator('#pkc-body .pkc-render-source');
  expect(
    await fenceSrc.count(),
    'この fixture に描画/原文の fence が無い(切替を測っていない)',
  ).toBeGreaterThan(0);
  await expect(fenceSrc.first(), '描画の下に原文が出ている').toBeHidden();
  await expect(viewer.locator('#pkc-body .pkc-render-slot').first()).toBeVisible();
  // ⚠ **dead click にしない** ── 属性が変わるだけで見た目が変わらない状態を潰す
  await viewer.locator('#pkc-body .pkc-render-toggle').first().click({ force: true });
  await expect(fenceSrc.first(), '切替が効いていない(押しても原文が出ない)').toBeVisible();
  await expect(viewer.locator('#pkc-body .pkc-render-slot').first()).toBeHidden();
  await viewer.locator('#pkc-body .pkc-render-toggle').first().click({ force: true });
  await expect(fenceSrc.first()).toBeHidden();

  // ── F-1: 折りたたみ目次と印刷。⚠ `@media print` が**実際に効く**かは
  //    happy-dom では測れない ── ここが唯一の観測点なので実ブラウザで見る
  const headings = await viewer.locator('#pkc-body h1, #pkc-body h2, #pkc-body h3').count();
  expect(headings, 'この fixture に見出しが 1 個も無い(目次を測っていない)').toBeGreaterThan(0);
  await expect(viewer.locator('#pkc-toc li')).toHaveCount(headings);
  // 畳める(details であること自体が要件 ── JS を足さずに畳める)
  expect(
    await viewer.locator('#pkc-dtoc').evaluate((el) => el.tagName.toLowerCase()),
  ).toBe('details');
  // 目次の行を押すと本文の見出しへ移る(#pkc-body はスクロール箱の中)
  const before = await viewer.locator('main').evaluate((el) => el.scrollTop);
  await viewer.locator('#pkc-toc li').last().locator('button').click();
  expect(
    await viewer.locator('main').evaluate((el) => el.scrollTop),
    '目次から移動していない',
  ).not.toBe(before);

  await viewer.emulateMedia({ media: 'print' });
  const styleOf = async (sel: string, prop: string): Promise<string> =>
    viewer.locator(sel).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
  // 🔴 **画面用の grid と 100vh をほどく**のが印刷の本題 ── ほどかないと
  //    main がスクロール箱のままで、1 ページ目だけ出て残りが切れる
  expect(await styleOf('body', 'display'), '印刷でも grid のまま').toBe('block');
  expect(await styleOf('main', 'overflow'), 'main がスクロール箱のまま').toBe('visible');
  expect(await styleOf('nav', 'display'), '紙に一覧が出てしまう').toBe('none');
  expect(await styleOf('#pkc-ptoc', 'display'), '紙に目次が出ない').not.toBe('none');
  // 🔴 紙に原文を二重に刷らない / 操作子を刷らない
  expect(await styleOf('#pkc-body .pkc-render-source', 'display'), '紙に原文が二重に出る').toBe('none');
  expect(await styleOf('#pkc-body .pkc-render-toggle', 'display'), '紙に操作子が刷られる').toBe('none');
  // 紙の目次は畳まれない(印刷の直前に open を立てる)
  await viewer.locator('#pkc-dtoc').evaluate((el) => {
    (el as HTMLDetailsElement).open = false;
  });
  await viewer.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  expect(await viewer.locator('#pkc-dtoc').evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);

  // ── 全体を印刷。
  // 🔴 **観測点は「印刷が始まる瞬間」**(`beforeprint`)であって、押した直後ではない。
  //    `window.print()` の振る舞いは **Chromium のビルドで違う**(2026-08-05 実測):
  //      `chrome`(手元の /opt/pw-browsers/chromium)  … `beforeprint` のみ発火
  //      `headless_shell`(**CI の playwright 既定**)  … `beforeprint` + `afterprint` を同期発火
  //    後者では**押して戻った時点で既に片付いている**(= 正しい動作)。
  //    「押した直後に組み上がっている」を assert した版は、手元だけ通って CI で落ちた。
  await viewer.emulateMedia({ media: 'screen' });
  await expect(viewer.locator('#pkc-all')).toBeHidden(); // 画面には出ていない
  await viewer.evaluate(() => {
    // ⚠ 閲覧側の listener は boot 時に付いているので、あとから足すこちらが後に走る
    //    = buildAll() の結果を見ることになる
    (window as unknown as { __snap?: unknown }).__snap = null;
    window.addEventListener('beforeprint', () => {
      (window as unknown as { __snap?: unknown }).__snap = {
        sections: document.querySelectorAll('#pkc-all section').length,
        dataPrint: document.body.getAttribute('data-print'),
        imgs: document.querySelectorAll('#pkc-all img').length,
      };
    });
  });
  await viewer.locator('#pkc-printall').click(); // 本物のクリック
  // ⚠ 印刷は**画像が載ってから**始まる(組んだ直後ではない)── poll で待つ
  await expect
    .poll(async () => viewer.evaluate(() => (window as unknown as { __snap?: unknown }).__snap !== null))
    .toBe(true);
  const snap = (await viewer.evaluate(
    () => (window as unknown as { __snap?: unknown }).__snap,
  )) as { sections: number; dataPrint: string | null; imgs: number } | null;
  expect(snap, '印刷が始まらなかった(beforeprint が来ていない)').not.toBeNull();
  // 🔴 空振り防止 ── この fixture には添付画像が在る。**画像が組まれている**ことを
  //    確かめないと、「画像が載るまで待つ」の検査そのものが何も測っていない
  expect(snap!.imgs, 'この fixture の全件に画像が 1 枚も無い').toBeGreaterThan(0);
  expect(snap!.sections, '印刷が始まる時点で全件が組み上がっていない').toBe(3); // 目次 + 2 件
  expect(snap!.dataPrint).toBe('all');

  // CSS は「その状態のときにどう出るか」。⚠ 紙では nav が消えてボタンを押せないので、
  //    状態は evaluate で作り直す(作るのは同じ buildAll ── ここで見たいのは CSS のほう)。
  //    ⚠ `window.print` は**呼ばれたことを数えるだけ**に差し替える ── 上のビルド差を
  //      持ち込まないため。呼ばれない実装に退化したらここで落ちる
  await viewer.evaluate(() => {
    const w = window as unknown as { __printed: number };
    w.__printed = 0;
    window.print = () => {
      w.__printed += 1;
    };
    document.getElementById('pkc-printall')!.click();
  });
  await expect
    .poll(async () => viewer.evaluate(() => (window as unknown as { __printed: number }).__printed))
    .toBe(1);
  await expect(viewer.locator('#pkc-all section')).toHaveCount(3);
  await expect(viewer.locator('#pkc-all'), '画面に紙用の全件が出てしまう').toBeHidden();
  await viewer.emulateMedia({ media: 'print' });
  expect(await styleOf('main', 'display'), '全体印刷で main が残っている').toBe('none');
  expect(await styleOf('#pkc-all', 'display'), '全体が紙に出ない').toBe('block');
  // 🔴 組んだものは**捨てる**(印刷後に常駐させない)
  await viewer.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(viewer.locator('#pkc-all section')).toHaveCount(0);
  await viewer.emulateMedia({ media: 'screen' });

  expect(viewerErrors).toEqual([]);
  expect(errors).toEqual([]);
  await rm(file, { force: true });
});

test('🔴 md ZIP: 落ちるものを言い、添付が**相対パス**で入る(+ PC のフォルダへも同じ中身)', async ({ page }) => {
  const errors = collectPageErrors(page);
  /**
   * 🔴 #1455 (b): `showDirectoryPicker` を **OPFS の本物の `FileSystemDirectoryHandle`** で差し替える
   * (選択窓は自動化できない。handle は本物なので、書き込みの経路は実ブラウザのまま通る)。
   * 🔑 **新しい起動は足さない** ── 下の zip の道中に、同じ書き出しを 1 回足す(smoke-budget)。
   */
  await page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle('pkc-md-out', { create: true });
    };
  });
  await gotoApp(page);

  await page.setInputFiles('[data-pkc-field="import-input"]', {
    name: 'backup.pkc2.zip',
    mimeType: 'application/zip',
    buffer: pkc2Zip(),
  });
  await expect(page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]')).toHaveCount(2);

  const dl = page.waitForEvent('download');
  // ⚠ #1017 段④a でこの操作は右の列(何も選んでいないとき)へ移った ── 先に出す
  await gotoCollectionPane(page);
  await clickExportMenuItem(page, 'export-markdown');
  const download = await dl;
  expect(download.suggestedFilename()).toMatch(/\.md\.zip$/);

  // 🔴 **片道であること**が画面に出る(manifest を開かないと分からない形にしない)。
  // 取り込んだ container は履歴を 1 件持つので、その件数まで言えているか
  await expect(page.locator('[data-pkc-region="status"]')).toContainText('取り込み直せません');
  await expect(page.locator('[data-pkc-region="notices"]')).toContainText(
    '履歴を持つノート 1 件の履歴は落ちます',
  );

  // 実ブラウザが書いた ZIP を node 側で開く(自前 writer の出力を外から検品する)
  const file = join(tmpdir(), `pkc3-md-${process.pid}.zip`);
  await download.saveAs(file);
  const names = zipNames(readFileSync(file));
  expect(names).toContain('manifest.json');
  expect(names).toContain('ZIP のノート.md');
  // 添付は拡張子つきの相対パス ── これが無いと外の markdown ビューアで開けない
  expect(names.some((n) => /^assets\/.+\.png$/.test(n))).toBe(true);

  /**
   * 🔴 **PC のフォルダへ**(#1455 (b))── zip と**同じ名前の並び**が、選んだフォルダの中の
   * 新しいサブフォルダに実際に書かれる。⚠ 名前だけでなく**添付の大きさ**も見る
   * (中身が空の file を書いても名前は揃う)。
   */
  // ⚠ 右の列(コレクションの面)は上の zip を押した所から開いたまま ── 読み込み直さない
  // 🔴 「書き出す ▾」を開いて、一覧に項目が見える(`toBeVisible`)ことを確かめてから押す(#1029 / #501。`clickExportMenuItem` がやる)
  await clickExportMenuItem(page, 'export-markdown-folder');
  await expect(page.locator('[data-pkc-region="status"]')).toContainText(/ノート \d+ 件.*を『/);
  const written = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const out = await root.getDirectoryHandle('pkc-md-out');
    const subs: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const [name] of (out as any).entries()) subs.push(name as string);
    const files: Array<{ path: string; size: number }> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const walk = async (dir: any, prefix: string): Promise<void> => {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') await walk(h, `${prefix}${name}/`);
        else files.push({ path: `${prefix}${name}`, size: (await h.getFile()).size });
      }
    };
    for (const sub of subs) await walk(await out.getDirectoryHandle(sub), '');
    await root.removeEntry('pkc-md-out', { recursive: true });
    return { subs, files };
  });
  expect(written.subs, '選んだフォルダの中に新しいフォルダが 1 つ').toHaveLength(1);
  expect(written.subs[0]).toMatch(/-\d{8}$/);
  expect(written.files.map((f) => f.path).sort(), 'zip と同じ並びで書かれている').toEqual(
    [...names].filter((n) => !n.endsWith('/')).sort(),
  );
  for (const f of written.files.filter((x) => /^assets\//.test(x.path))) {
    expect(f.size, `${f.path} が空`).toBeGreaterThan(0);
  }

  expect(errors).toEqual([]);
  await rm(file, { force: true });
});
