/**
 * #111: **本番と同じ条件**で分離が成立するか。
 *
 * 🔴 これは 1 度そのまま出荷した穴の回帰 test である。Office は
 * `crossOriginIsolated` を要求するが、それは COOP/COEP のヘッダからしか生まれず、
 * **GitHub Pages はヘッダを返せない**。SW が被せる分を作らないまま着地させたので、
 * 手元(`vite preview` = ヘッダあり)では緑・**本番だけ動かない**状態になった。
 *
 * ⚠ **だから preview を見てはいけない。** この spec だけは
 * `plain-server.mjs`(ヘッダを何も足さない)を見る。⚠ それが本当に
 * 「足していない」ことを**先に確かめる** ── 確かめないと、うっかり preview を
 * 指したときに**通ってしまう**(救い手が変わっただけ、の形)。
 *
 * ## ⚠ 明示的な読み直しと**競争させない**
 *
 * 初稿は「SW が active になったら `page.reload()`」と書いて落ちた。原因は製品では
 * なく test で、**アプリ自身がちょうどその瞬間に読み直す**(`coi-reload.ts`)ので、
 * こちらの reload が相手の reload を踏み、まだ分離していない文書に対して assert
 * していた。🔑 **誰が読み直したかを問わず「分離した状態」を待つ**形にする。
 */
import { expect, test, type Page } from '@playwright/test';
import { bootedHere } from './helpers';

/** ⚠ 既定の baseURL(preview)ではなく **plain** を見る。 */
function plainBase(testInfo: { config: { metadata?: Record<string, unknown> } }): string {
  const url = testInfo.config.metadata?.plainBaseURL;
  if (typeof url !== 'string') throw new Error('plainBaseURL が config に無い');
  return url;
}

/**
 * 🔴 **`ready` だけを待つ。`error` を「起動した」と読まない**(2026-08-11 に踏んだ)。
 *
 * 初稿は `[data-pkc-boot="ready"], [data-pkc-boot="error"]` を待っていた。おかげで
 * **分離した途端に storage worker が読めなくなり、起動が全部失敗していた**のに、
 * この spec は 3 件とも緑だった ── 待っていたのは「起動が終わったこと」であって
 * 「起動したこと」ではなかった。
 *
 * 🔑 **実体は `helpers.ts` の `bootedHere` へ寄せた**(2026-09-09)── 同じ関数が
 *   2 つの spec に別々に在り、**どちらも `waitForSelector` の後に `evaluate` する**
 *   2 段構えだった。⚠ その間にアプリ自身が読み直すと context が消える
 *   (`sub-path` のフル smoke が実際にそれで落ちた)── ここは
 *   **まさに読み直しが起きる面**なので、同じ穴を持っていた。
 */
async function booted(page: Page): Promise<void> {
  await bootedHere(page);
}

/**
 * 分離した状態まで持っていく。
 *
 * ⚠ **ブラウザで道が 2 つある。** JSPI がある環境(= Office が動きうる)は
 * アプリが自分で 1 回読み直す。無い環境はわざと読み直さないので、
 * こちらが 1 回だけ読み直して **SW の被せそのもの**を見る。
 * 🔑 どちらの道でも**主張は同じ**(SW が被せれば分離する)。
 */
async function reachIsolation(page: Page): Promise<void> {
  const jspi = await page.evaluate(() => typeof (WebAssembly as { Suspending?: unknown }).Suspending === 'function');
  if (jspi) {
    // ⚠ `waitForFunction` は navigation を跨いで評価し直すので、
    //    アプリ側の読み直しと競合しない
    await page.waitForFunction(() => window.crossOriginIsolated === true, undefined, {
      timeout: 30_000,
    });
    return;
  }
  await page.waitForFunction(
    () => navigator.serviceWorker.getRegistration().then((r) => r?.active != null),
    undefined,
    { timeout: 25_000 },
  );
  await page.reload();
  await booted(page);
}

test('🔴 ヘッダを返さない配信でも、SW が分離を成立させる', async ({ page }, testInfo) => {
  const base = plainBase(testInfo);

  // ① **前提を先に固める。** この server が COOP/COEP を返していないこと。
  //    ⚠ ここが無いと、preview を指してしまった時にこの spec は
  //    「SW が働いた」と嘘の報告をする
  const bare = await page.request.get(`${base}/index.html`);
  expect(bare.headers()['cross-origin-opener-policy'], '配信側がヘッダを返している').toBeUndefined();
  expect(bare.headers()['cross-origin-embedder-policy']).toBeUndefined();

  // ② 初回訪問。SW はまだこの文書を制御していないので、分離していない
  await page.goto(`${base}/index.html`);
  await booted(page);
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

  // ③ SW が被せた文書では分離する
  await reachIsolation(page);
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

  // ④ 🔑 分離の**実利**まで見る。ヘッダが付いただけで SharedArrayBuffer が
  //    使えないなら、Office にとっては何も変わっていない
  expect(await page.evaluate(() => typeof SharedArrayBuffer === 'function')).toBe(true);

  /**
   * ⑤ 🔴 **分離した状態で、アプリが本当に起動しているか。**
   *
   * ここが今回いちばん重い教訓である。COEP は **worker script 自身の応答にも
   * COEP を要求する**ので、navigation にだけ被せた初稿では storage worker が
   * `net::ERR_BLOCKED_BY_RESPONSE` で読めず、**分離した瞬間にアプリが起動
   * しなくなっていた**(user 報告「起動に失敗しました: storage worker error」)。
   * ⚠ 分離の成立だけを見ていると、この形は素通りする ── **動くこと**まで見る。
   */
  await booted(page);
  expect(await page.locator('[data-pkc-boot="ready"]').count()).toBe(1);
});

test('🔴 分離した状態で worker が読める(COEP は worker script にも要る)', async ({
  page,
}, testInfo) => {
  // ⚠ 「起動できた」だけだと、worker を使わない経路で救われうる。
  //    **worker が実際に返事をした**ことまで見る
  const blocked: string[] = [];
  page.on('requestfailed', (r) => {
    if (r.failure()?.errorText.includes('BLOCKED_BY_RESPONSE')) blocked.push(r.url());
  });
  await page.goto(`${plainBase(testInfo)}/index.html`);
  await booted(page);
  await reachIsolation(page);
  await booted(page);

  expect(blocked, 'COEP が何かを弾いている').toEqual([]);
  // storage worker が生きている = ノートを 1 件作って左の列に出る
  // ⚠ 既定の面は**フォルダ**(#240 段⑤)── ここで見たいのは「worker が返事をした」
  //    ことなので、既定の面のまま数える(一覧タブへ切り替える必要は無い)
  // ⚠ **作る帯の口を名指しする**(2026-09-05、#722 P2-13)── 空の PKC では
  //    一覧にも「+ ノートを作る」が出るので、`.first()` は**そちら**を掴む。
  //    どちらを押しても 1 件できるが、この test が見たいのは作る帯の側である。
  await page.locator('[data-pkc-field="create-run"]').click();
  await expect(page.locator('[data-pkc-region="filer-table"] [data-pkc-entry]')).toHaveCount(1);
});

test('🔴 オフラインで cache から出した文書でも分離が外れない', async ({ page, context }, testInfo) => {
  // ⚠ ここが抜けると「入っているのに、オフラインの時だけ Office が動かない」
  //    という、user から原因を名指しできない壊れ方になる
  await page.goto(`${plainBase(testInfo)}/index.html`);
  await booted(page);
  await reachIsolation(page);

  await context.setOffline(true);
  try {
    await page.reload();
    await booted(page);
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
  } finally {
    await context.setOffline(false);
  }
});

/**
 * #115: 起動を壊す SW が active でも、**自分で新しい版へ乗り換えて回復する**。
 *
 * 🔴 これは 2026-08-11 に実際に作ってしまった**自己永続化する障害**の回帰である:
 * 起動を壊す SW が active になると、直した版を配っても waiting のままで、
 * 交代を促す案内は起動しないと出ない ── 誰も回復できない。
 *
 * ⚠ user は「タブを全部閉じて開き直す」で抜けられる(**再読込では抜けられない**)が、
 * それを知っている前提にはできない。
 */
test('🔴 起動を壊す SW が active でも、次の版で自動回復する', async ({ page }, testInfo) => {
  const base = plainBase(testInfo);

  // ① 壊れた SW(worker に COEP を被せない = #112 の穴)を配る
  expect(await (await page.request.get(`${base}/__control/stale-sw/on`)).text()).toBe('stale');
  try {
    await page.goto(`${base}/index.html`);
    // ⚠ ここは **error になるのが正**。`booted()` は使えない
    await page.waitForSelector('[data-pkc-boot="error"]', { timeout: 40_000 });
    // 🔴 失敗の画面に「読み込み直す」が出ている(依頼 73-2。ボタンの無い行き止まりにしない)
    await expect(
      page.locator('[data-pkc-boot-failure] [data-pkc-boot-reload]'),
      '起動に失敗した画面に「読み込み直す」が無い',
    ).toHaveText('読み込み直す');
    // 詳細の欄は「(詳細: …)」が付く失敗にだけ出る ── 出ているなら「詳細を表示」の見出しを持つ
    if ((await page.locator('[data-pkc-boot-failure-detail]').count()) > 0) {
      await expect(page.locator('[data-pkc-boot-failure] summary')).toHaveText('詳細を表示');
    }
    expect(
      await page.evaluate(() => window.crossOriginIsolated),
      '分離していない = この fixture が穴を再現できていない',
    ).toBe(true);
  } finally {
    // ② 直った版を配る(= deploy が届いた状態)
    expect(await (await page.request.get(`${base}/__control/stale-sw/off`)).text()).toBe('real');
  }

  // ③ 🔑 **user は読み直すだけ。** そこから先は勝手に回復してほしい
  await page.reload();
  await page.waitForFunction(
    () => document.querySelector('[data-pkc-boot]')?.getAttribute('data-pkc-boot') === 'ready',
    undefined,
    { timeout: 40_000 },
  );
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
  // 印が在る = 1 度だけ乗り換えた(輪になっていない)。🔴 印は失敗した版(本体の script の URL)── #2214
  expect(await page.evaluate(() => sessionStorage.getItem('pkc3:boot-recovery-tried'))).toMatch(/^https?:\/\/.+\.js$/);
});

test('🔴 読み直しの輪を作らない(印が残り、二度と読み直さない)', async ({ page }, testInfo) => {
  await page.goto(`${plainBase(testInfo)}/index.html`);
  await booted(page);

  const jspi = await page.evaluate(() => typeof (WebAssembly as { Suspending?: unknown }).Suspending === 'function');
  /**
   * 🔴 **`test.skip` をやめた**(#713、2026-09-05)。
   *
   * ⚠ 直す前は `test.skip(!jspi, …)` で、JSPI の無い箱ではこの spec が
   *   **1 つも assert せずに緑**になっていた ── 「走らなかった」は
   *   「確かめていない」であって、緑ではない(CLAUDE.md「回さなすぎのほうが害が大きい」)。
   *   ⚠ しかも `repo-hygiene` の件数はこの行を **1 件の test として数えていた**
   *   (同じ #713 で直した)ので、台帳の上では「2 件走っている」ように見えていた。
   * 🔑 環境で反転するのは**印が付くかどうか**だけなので、そこだけ分けて
   *   **両方向を assert する**。⚠ 輪の検査(下)は**どちらでも同じ主張**なので、
   *   分けずに必ず走らせる ── ここが「走らなかった」に落ちていた本体である。
   * ⚠ 実測(2026-09-05、同梱の chromium):この箱の `WebAssembly.Suspending` は
   *   `function` なので、下の `else` は**ここでは通らない** ── だから
   *   **JSPI を消した対照群の test を別に置いた**(この file の次の test)。
   */
  if (jspi) {
    await page.waitForFunction(() => window.crossOriginIsolated === true, undefined, {
      timeout: 30_000,
    });
    // 印が在る = 1 度試したことを覚えている
    expect(
      await page.evaluate(() => sessionStorage.getItem('pkc3:coi-reload-tried')),
      'JSPI が在るのに 1 度も読み直しを試みていない',
    ).toBe('1');
  } else {
    expect(
      await page.evaluate(() => sessionStorage.getItem('pkc3:coi-reload-tried')),
      'JSPI が無いのに読み直しを試みている(効かない環境で読み直している)',
    ).toBeNull();
  }

  /**
   * 🔴 **ここが輪の検査である。** 分離した後にもう一度読み直しても、
   * アプリが「まだ分離していない」と判断して読み直し続けることが無い。
   * ⚠ 判定は URL でも回数でもなく、**同じ文書のまま一定時間留まること**で見る
   * (読み直されれば実行文脈が捨てられ、この印が消える)。
   */
  await page.reload();
  await booted(page);
  await page.evaluate(() => {
    (window as unknown as { __stayed?: boolean }).__stayed = true;
  });
  await page.waitForTimeout(1500);
  expect(
    await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed === true),
    '読み直しの輪に入っている(文書が作り直された)',
  ).toBe(true);
});

/**
 * 🔴 **JSPI が無い環境では、1 度も読み直さない**(#713 の対照群、2026-09-05)。
 *
 * ⚠ `coi-reload.ts` の `if (!deps.jspi) return 'not-needed'` を守る検査は、
 *   smoke にも unit にも「**実際に読み直さないこと**」の形では 1 つも無かった ──
 *   上の test は `test.skip` でその枝を避けており、**この箱には JSPI が在る**
 *   ので、素直に走らせても枝には入らない(実測: `typeof
 *   WebAssembly.Suspending === 'function'`)。
 * 🔑 だから**環境を待たずに作る** ── ページの script より先に `Suspending` を
 *   外し、`'not-needed'` の枝を確実に通す。
 * ⚠ **空振り防止**:外せたことを先に assert する(外せていない箱では、下の
 *   「印が付かない」は JSPI が在る側の主張になってしまい、**何も守らない**)。
 * ⚠ 主張は 2 つで 1 組 ── ①**印を置かない**(= 読み直しを試みていない)
 *   ②**同じ文書に留まる**(= そもそも読み直していない)。①だけだと
 *   「印を書き忘れたまま読み直す」という**いちばん悪い形**(無限読み直し)を通す。
 */
test('🔴 JSPI が無い環境では、読み直しを 1 度も試みない (#713)', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(WebAssembly, 'Suspending', {
        value: undefined,
        configurable: true,
      });
    } catch {
      /* 外せない箱では下の空振り防止が落ちる ── 黙って通さない */
    }
  });
  await page.goto(`${plainBase(testInfo)}/index.html`);
  await booted(page);

  expect(
    await page.evaluate(() => typeof (WebAssembly as { Suspending?: unknown }).Suspending),
    '台の空振り ── JSPI を外せていないので、この test は何も守っていない',
  ).not.toBe('function');

  // ① 「試した」印を置いていない = `'not-needed'` で抜けた
  expect(
    await page.evaluate(() => sessionStorage.getItem('pkc3:coi-reload-tried')),
    'JSPI が無いのに読み直しを試みている',
  ).toBeNull();

  // ② 同じ文書のまま留まる(読み直していれば、この印は消える)
  await page.evaluate(() => {
    (window as unknown as { __stayed?: boolean }).__stayed = true;
  });
  await page.waitForTimeout(1500);
  expect(
    await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed === true),
    '効かない環境で読み直している(文書が作り直された)',
  ).toBe(true);
});
