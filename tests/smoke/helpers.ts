/**
 * smoke 共通 helper(P3-8)。
 * - boot 待ちは DOM 契約 `[data-pkc-boot="ready"]`(main.ts が boot 完了で刻む)
 * - クリックは「その座標で実際に見えて・最前面にある」ことを elementFromPoint で
 *   確認してから実マウスで行う(happy-dom では検証できない層 ── visual parity 規約)
 * - pageerror / console.error は各 spec の最後に 0 件を assert する
 *   (⚠ 2026-09-05 に **`console.info` / `console.log`** も数えるようにした ──
 *    アプリの束から出たものだけ。理由は `collectPageErrors` の中に書いた)
 */
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { consoleOrigin, firstAppFrame, isAppOrigin, isBrowserInternalOrigin, rawFrame } from './page-errors';

export async function gotoApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({
    timeout: 15_000,
  });
}

/**
 * 🔴 **起動を、読み直しを跨いで待つ**(2026-09-09。フル smoke が実際に落ちた)。
 *
 * ⚠ `waitForSelector` の**後**に `page.evaluate` で状態を読む 2 段構えは、
 *   その間に**アプリ自身が読み直す**と `Execution context was destroyed` で落ちる ──
 *   ヘッダを返さない配信(GitHub Pages / セルフホスト)では、分離を得るために
 *   `coi-reload.ts` が 1 度読み直すので、**そこと競争する**。
 * 🔑 `waitForFunction` は **navigation を跨いで評価し直す**ので、誰が読み直しても成立する
 *   (`coi.smoke.spec.ts` の `reachIsolation` が同じ理由でこの形になっている)。
 *
 * ⚠ **狙って再現はできなかった**(正直に書く)── 読み直しを「60ms 後」「`ready` が出た
 *   瞬間」の 2 通りで故意に起こし、旧い形 × 12 回・新しい形 × 12 回を回したが、
 *   **24 回とも素通りした**。窓は「`waitForSelector` が解けてから `evaluate` が
 *   走るまで」の数ミリ秒しかなく、外から狙えない。
 * 🔑 だから根拠は**観測された 1 回の落ち方**(フル smoke、`Execution context was
 *   destroyed, most likely because of a navigation` が `evaluate` の行を名指し)と、
 *   **仕組み**(`evaluate` は 1 つの実行文脈に結びつく / `waitForFunction` は結びつかない)
 *   である。⚠ 「再現できたから直った」とは言えない ── 言えるのは
 *   **2 段構えそのものを無くした**ことである。
 * ⚠ **`error` は待たずに落とす** ── 待つと 40 秒後に「時間切れ」としか出ず、
 *   「起動に失敗した」という**本当の理由**が消える。
 *
 * @param hint 落ちたときに添える 1 行(prefix の外を叩いた等)。無ければ `null` を返す。
 */
export async function bootedHere(
  page: Page,
  hint: () => string | null = () => null,
): Promise<void> {
  try {
    await page.waitForFunction(
      () => {
        const v = document.querySelector('[data-pkc-boot]')?.getAttribute('data-pkc-boot');
        // ⚠ ここで投げると playwright が即座に失敗させる(時間切れを待たない)
        if (v === 'error') throw new Error('boot-error');
        return v === 'ready';
      },
      undefined,
      { timeout: 40_000 },
    );
  } catch (e) {
    const extra = hint();
    if (extra !== null) throw new Error(extra, { cause: e });
    const why = await page
      .evaluate(() => ({
        state: document.querySelector('[data-pkc-boot]')?.getAttribute('data-pkc-boot') ?? null,
        text: document.body.innerText.slice(0, 300),
      }))
      .catch(() => ({ state: null, text: '(読めませんでした)' }));
    throw new Error(`起動しない(data-pkc-boot=${String(why.state)}): ${why.text}`, { cause: e });
  }
}

/**
 * 🔴 **store の往復を数える**(2026-09-05)。
 *
 * ⚠ **待ちを伸ばすための道具ではない。** 面のための走査は 2026-09-05 から
 *   書込の列に載っている(`REQUEST_TASK_SCAN` ほか ── 保存を追い越して
 *   保存前の中身を集めるのを止めた)。だから「編集を開いた**直後**に
 *   雛形が届いている」は、もう成り立たない ── 届くのは
 *   **並んでいる書込が着地した後**である(実測で 36ms 後)。
 * 🔑 だから spec は**アプリ自身の合図**を待つ ── 「その走査が返ってきた」を
 *   worker への往復そのもので見る(CLAUDE.md §4「観測点は配線そのもの」)。
 * ⚠ **`gotoApp` の前に呼ぶ**(init script なので、後から仕掛けても間に合わない)。
 * ⚠ 空振り防止に「1 度でも往復を見たか」を併せて見る ── 綴りが変われば
 *   `waitFor` は**必ず時間切れになる**(黙って通らない)。
 */
export async function recordStoreOps(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    if (w.__pkcStoreOps !== undefined) return;
    /**
     * 🔴 **頼んだ順番も採る**(2026-09-05、#708 段②の担当がフル走行で拾った)。
     *
     * ⚠ 直す前は**返ってきた op の名前だけ**を並べていた ── ところが走査は
     *   書込の後ろで走るので、**前の場面で頼んだ走査が、いま捨てた記録の後に
     *   返ってくる**ことがある。すると「この後 1 回」の待ちが**古い 1 本**で
     *   満たされ、まだ届いていないのに先へ進む(CLAUDE.md §1 の「救い手が
     *   別に居る」の時間版)。
     * 🔑 だから**頼んだ時点の通し番号**を持たせ、`resetStoreOps` は
     *   「ここまでに頼んだ分」を印にする ── 待つのは**印より後に頼まれた**往復だけ。
     */
    let asked = 0;
    const seen: { op: string; seq: number }[] = [];
    w.__pkcStoreOps = seen;
    w.__pkcStoreOpsMark = 0;
    const orig = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, msg: unknown, ...rest: unknown[]) {
      const op = (msg as { req?: { op?: string } } | null)?.req?.op;
      const id = (msg as { id?: unknown } | null)?.id;
      if (typeof op === 'string') {
        asked += 1;
        w.__pkcStoreOpsAsked = asked;
        const seq = asked;
        // ⚠ 当たったら外す ── 外さないと応答 1 件ごとに全部走る(O(n²))
        const onMsg = (e: MessageEvent): void => {
          if ((e.data as { id?: unknown } | null)?.id !== id) return;
          seen.push({ op, seq });
          this.removeEventListener('message', onMsg);
        };
        this.addEventListener('message', onMsg);
      }
      return (orig as (...a: unknown[]) => unknown).call(this, msg, ...(rest as []));
    } as typeof Worker.prototype.postMessage;
  });
}

/**
 * 🔑 **ここまでを印にする**(着地前レビュー 2-E / 2026-09-05 の追い直し)。
 * ⚠ 「この後 1 回」を待つために使う ── **回数を当てない**。
 *   `2` のような当て番号は、間に 1 回増えた日に**理由の読めない赤**になる。
 * 🔴 ⚠ **記録を捨てるのではなく、頼んだ通し番号に印を付ける** ── 捨てるだけだと、
 *   **印より前に頼まれた走査が後から返って**きたときに「この後 1 回」を満たしてしまう
 *   (走査は書込の後ろで走るので、返りは遅れる)。
 */
export async function resetStoreOps(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __pkcStoreOpsAsked?: number; __pkcStoreOpsMark?: number };
    w.__pkcStoreOpsMark = w.__pkcStoreOpsAsked ?? 0;
  });
}

/**
 * `recordStoreOps` を仕掛けた頁で、その op が **n 回**返るまで待つ。
 * ⚠ 数えるのは **`resetStoreOps` の印より後に頼まれた**往復だけ(上の註記)。
 */
export async function waitForStoreOp(page: Page, op: string, n = 1): Promise<void> {
  await page.waitForFunction(
    ([name, want]) => {
      const w = window as unknown as {
        __pkcStoreOps?: { op: string; seq: number }[];
        __pkcStoreOpsMark?: number;
      };
      const seen = w.__pkcStoreOps;
      if (seen === undefined) return false;
      const mark = w.__pkcStoreOpsMark ?? 0;
      return seen.filter((o) => o.op === name && o.seq > mark).length >= (want as number);
    },
    [op, n] as [string, number],
    { timeout: 15_000 },
  );
}

/**
 * 🔑 2 ペイン(split)で開く仕込み(#104 第 2 弾で既定が live になった)。
 * 全文 textarea(`editor-body`)を**入力の道具**に使う spec は、最初の goto の
 * **前に**これを呼ぶ。⚠ ここで試すのは「設定として支持される構成」──
 * 既定(live)の顔は live-editor.smoke.spec.ts が守る。
 */
/**
 * 🔴 **アプリとして入れて開いた形(PWA)にする**(A1)── `display-mode: standalone` の問い合わせだけを「当たり」にする。
 * ⚠ Playwright は `display-mode` を真似られない(`emulateMedia` に無い)ので、`matchMedia` の答えだけを差し替える。
 */
export async function useStandalone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string): MediaQueryList => {
      if (!q.includes('display-mode')) return real(q);
      // ⚠ 本物の MediaQueryList を prototype にすると、method が別の this で呼ばれて落ちる ── 素の物で返す
      return {
        matches: true,
        media: q,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      } as unknown as MediaQueryList;
    };
  });
}

export async function useSplitEditor(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // ⚠ init script は**全 frame**で走る ── sandbox 化された html fence の
    //   iframe(allow-same-origin 無し)では localStorage を**読むだけで throw**
    //   し、pageerror として計上される(fence-render smoke で実際に踏んだ)
    // 🔴 **トップの frame だけで書く**(PR-07)── `id=` の在るウィジェットの箱は `localStorage` を差し替えて
    //   親へ保存を渡すので、ここで書くと**アプリの設定の鍵がウィジェットの保存に入る**(実測:
    //   `pkc3.widget.<lid>.counter.pkc3.editor-mode` が出来て「状態を初期化」が最初から押せた)
    if (window !== window.top) return;
    try {
      localStorage.setItem('pkc3.editor-mode', 'split');
    } catch {
      /* sandbox の frame ── アプリの設定とは無関係なので黙って流す */
    }
  });
}

/**
 * 🔴 **既知の常在ノイズ(名指しの等値リスト)。**
 *
 * cross-origin isolation(`COOP` + `COEP: credentialless`)を入れた 2026-08-10 から
 * 出るようになった 2 行。**PKC3 が使う VFS は `opfs-sahpool` だけ**なのに、
 * sqlite-wasm は **SharedArrayBuffer が在ると**別系統の「OPFS asyncer」VFS
 * (`opfs` / `opfs-wl`)も自動で登録しに行き、この環境では失敗して console.error を出す。
 * ⚠ **機能は壊れていない**(SAHPool で動く)。増えたのはノイズだけである。
 *
 * ## 握り潰しではなく「名指し」にした理由と、試して駄目だった道
 *
 * sqlite-wasm は worker の URL に `<vfs 名>-disable` が在れば登録を飛ばす
 * (`urlParams.has(vfsName + "-disable")`)。そこで worker URL に query を付けようとしたが:
 * - `new Worker(new URL('./storage-worker.ts?…', import.meta.url))` → **Vite が query を落とす**
 * - 関数へ切り出す → **Vite が worker を bundle しなくなり、アプリが起動しない**
 * - `?worker&url` + 変数渡し → query は残ったが、**SW の cache 照合が query 付き URL と
 *   合わず、オフラインで storage ごと死んだ**(entry 0 件)
 * 🔑 3 つ目で「直しに行くほうが壊れる」と分かったので、**発生源は上流に残し、
 * こちらは等値で名指しする**。⚠ 等値なので、**文言が 1 文字でも変われば落ちる** ──
 * 「いつの間にか別のエラーが混ざる」ことは防げている。
 * 🔑 消せる条件: sqlite-wasm 側で不要 VFS を登録しない手段が API として入るか、
 * Vite が worker URL の query を保つようになったとき。
 */
const KNOWN_CONSOLE_NOISE: readonly string[] = [
  'console.error: opfs: Error initializing OPFS asyncer: Event',
  'console.error: opfs-wl: Error initializing OPFS asyncer: Event',
];

/**
 * 🔴 **ブラウザ自身が出す `info`**(アプリの主張ではない)。等値で名指しする。
 *
 * Chromium は WebGPU がまだ「実験的」な台(Linux など)で `navigator.gpu.requestAdapter()` を呼ぶと、
 * 呼んだ側の束から `WebGPU is experimental on this platform. …` を `console.info` で出す。
 * 設定の「音声認識」を開くと PKC3 は WebGPU の可否を測る(`webgpu-probe.ts`。#1446 ②)ので、その副産物である。
 * ⚠ 等値なので、文言が変われば(または別の info が増えれば)落ちる。🔑 消せる条件: 台が WebGPU を実験扱いでなくなったとき。
 */
const KNOWN_CONSOLE_INFO_NOISE: readonly string[] = [
  'WebGPU is experimental on this platform. See https://github.com/gpuweb/gpuweb/wiki/Implementation-Status#implementation-status',
];

/**
 * 🔴 **スマホの幅ではお知らせが画面いっぱいに出る**(user 裁定 2026-09-02
 * 「**全画面でだせばいいじゃん。不要ならみんな設定するでしょ？**」)。
 *
 * ⚠ だから 720px 以下の spec は、**先に畳まないと他の面に 1 つも触れない**
 *   (押し口は在るが、カードの下である)。`gotoApp` の直後に呼ぶ。
 * 🔑 全画面そのものと「今後は出さない」で出なくなることは
 *   `phone.smoke.spec.ts` の専用 test が見る ── ここで畳むのは
 *   **それ以外の主張を測るため**であって、カードを試験から隠すためではない。
 * ⚠ **出ていることを先に確かめる** ── 出ていない回に黙って通すと、
 *   「畳んだから触れた」のか「最初から出ていない」のか読めなくなる。
 */
export async function dismissAnnounce(page: Page): Promise<void> {
  const band = page.locator('[data-pkc-region="announce"]');
  await expect(band, '起動時にお知らせが出ていない(台の前提が崩れた)').toBeVisible({
    timeout: 10_000,
  });
  await clickReal(page, '[data-pkc-action="dismiss-announce"]');
  await expect(band, '閉じても残っている').toBeHidden();
}

export function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  /**
   * 🔴 **例外に「どこから / いつ」を 1 行だけ添える**(#387)。
   *
   * ⚠ `toEqual([])` は「**何か例外が出た**」としか言わない ── #387 は
   *   **2 度観測しても原因に 1 歩も近づいていない**(2026-08-25 / 2026-08-27。
   *   どちらも同じ 1 行だけが残った)。
   * ⚠ 「流れの途中で出た」のと「最後の assert が済んだ後に出た」のは
   *   **別の話**なのに、いまの赤はどちらも同じに見える ── だから経過も添える。
   * 🔴 **console 側にも「どの面から出たか」を添える**(#561、2026-08-29)。
   *   ⚠ 1 稿目はここに「添えるのは `pageerror` だけ ── console は等値で名指しして
   *   いるので飾ると外れなくなる」と書いていたが、**外し方の順番を変えれば両立する**
   *   (等値の照合を**飾る前**にやる)。
   * ⚠ これが無いと**箱の中とアプリの区別が付かない** ── #561 は
   *   `<svg> attribute width: …` が **sandbox の `srcdoc` から**出ていたのに、
   *   赤の 1 行はアプリの例外とまったく同じ顔をしていた。
   */
  const t0 = Date.now();
  page.on('pageerror', (e) => {
    /**
     * 🔴 **名指しできなくても stack を捨てない**(#387、2026-08-29)。
     * ⚠ 4 度観測して 4 度とも `@ path:line` が付かなかった ── そのとき
     *   「stack が空」なのか「`<anonymous>` だけ」なのかが**区別できていない**。
     * 🔑 名指しできた回はこれまでどおり、できなかった回だけ**採れた 1 行**を添える。
     */
    const named = firstAppFrame(e.stack);
    const where = named !== '' ? named : rawFrame(e.stack);
    errors.push(`pageerror: ${e.message}${where} (+${Date.now() - t0}ms)`);
  });
  page.on('console', (msg) => {
    /**
     * 🔴 **`info` / `log` も数える(アプリの束から出たものだけ)**(#710、2026-09-05)。
     *
     * ⚠ 直す前はここが `msg.type() !== 'error'` で**全部捨てて**いたので、
     *   製品が `console.info` を**描画のたびに**出していても誰も気づけなかった ──
     *   実測(smoke 全量 1 回・全種を採った):`[PKC2009]` **9 行** /
     *   `[PKC2007]` **1 行**が `markdown-worker` の chunk から出ていた(#710 で出所を止めた)。
     * 🔑 **`info` / `log` に製品の使い道は 1 つも無い**(`src` を全数 grep して 0 件)
     *   ので、出たら赤にしてよい ── 「知らせる」なら画面の帯(`status`)が正しい出口である。
     * ⚠ **`warn` は数えない。** 残っている 1 本(`Scripts may close only the windows
     *   that were opened by them.`)は**ブラウザが出す**もので、`closeViewWindow` が
     *   「閉じられる窓か」を**実際に閉じてみて**確かめる設計の副産物である
     *   (`view-window.ts` に対照群つきの実測が在る)。⚠ ここで名指しの一覧へ足すと、
     *   後から来た本物の warn まで黙る ── だから**種類ごと外す**。
     * ⚠ 出所は **http(s) だけ**(`isAppOrigin`)── `about:srcdoc` の箱の中は
     *   fixture が描く相手であって、アプリの主張ではない(#561)。
     */
    const kind = msg.type();
    if (kind !== 'error') {
      if (kind !== 'info' && kind !== 'log') return;
      if (!isAppOrigin(msg.location())) return;
      if (kind === 'info' && KNOWN_CONSOLE_INFO_NOISE.includes(msg.text())) return;
      errors.push(
        `console.${kind}: ${msg.text()}${consoleOrigin(msg.location())} (+${Date.now() - t0}ms)`,
      );
      return;
    }
    // 🔴 ブラウザ内蔵の拡張・`chrome://` の資源が出す赤はアプリの主張ではない(#1935 ── 出所の scheme で絞る)
    if (isBrowserInternalOrigin(msg.location())) return;
    const line = `console.error: ${msg.text()}`;
    // ⚠ **等値**で外す(部分一致にしない)── 部分一致にすると、同じ前置きを持つ
    //    別のエラーまで黙って消える
    if (KNOWN_CONSOLE_NOISE.includes(line)) return;
    // 🔑 **外した後に飾る** ── 等値の名指し(上)は素の行に当てる
    errors.push(`${line}${consoleOrigin(msg.location())} (+${Date.now() - t0}ms)`);
  });
  return errors;
}

/**
 * 役割メニューの中の項目を押す(P7b 段⑨b)。
 *
 * ⚠ **メニューを開いてから押す**。畳んだ結果 `clickReal` が
 * 「閉じたメニューの中は見えない」で落ちるのは**正しい** ── 実際の user も
 * 開かなければ押せない。ここでその動線を再現する。
 * ⚠ 開けるかどうかも観測点である(`summary` が押せなければここで落ちる)。
 */
/**
 * 🔑 新規作成の**実際の導線**(P8)。種類は `<select>` で選び、`新規` を押す。
 * ⚠ 封印中の種類(`features/sealed.ts`)は選べない ── 選ぼうとすると
 * playwright が落ちるので、それ自体が「封印が効いている」の観測点になる。
 */
export async function createEntry(page: Page, archetype: string): Promise<void> {
  // 🔴 #1442 S3-2: 予定・アプリ・連絡先・グラフなどのタブでは作る帯を畳んでいる(音/動画・時間・フォルダでは出ている)。
  //   user と同じに、フォルダのタブへ移って作り、元のタブへ戻る(作った後に続く spec の前提 = 開いているタブを動かさない)
  let back: string | null = null;
  if ((await page.locator('[data-pkc-region="sidebar"][data-pkc-filer-fold~="create"]').count()) > 0) {
    back = await page.evaluate(
      () => document.querySelector('[data-pkc-region="browse-tabs"] [data-pkc-action="set-browse"][data-pkc-active]')?.getAttribute('data-pkc-browse') ?? null,
    );
    await openBrowse(page, 'filer');
  }
  // 🔴 **user と同じ手順**(P10 で分割ボタンへ → #1054 段②で「選ぶ」自体が
  //   「作る」を兼ねる合成メニューへ)── ▼ を押して種類を選ぶ。
  // ⚠ `selectOption` だけでは足りない ── 本体のボタンが `data-pkc-archetype` を持ち、
  //    binder はそちらを先に見るので、select だけ変えると別の種類が出来る
  // 🔴 **本体をもう一度押さない**(#1054 段②)── 選んだ時点でその場で作るので、
  //   直後に本体を押すと**編集中で押せない**(disabled)まま `clickReal` が詰まる
  //   (実際にフル smoke で 22 件が timeout した)。
  await clickReal(page, '[data-pkc-field="create-pick"]');
  await clickReal(page, `[data-pkc-region="create-menu"] [data-pkc-archetype="${archetype}"]`);
  if (back !== null && back !== 'filer') await openBrowse(page, back);
}

/**
 * 🔴 **飛んでいる書込が disk へ届くまで待つ**(#828)。
 *
 * ## なぜ「画面に出た」で足りないのか(実測 2026-09-09)
 *
 * 題名の書換えは **画面が先・disk が後**である(`RENAME_ENTRY_TITLE` が
 * `entryMetas` を楽観更新し、`REQUEST_RENAME` が effect の列へ後から積まれる)。
 * ⚠ だから「新しい題名が画面に出た」は **commit が届いた証拠にならない** ──
 *   そこで読み直すと**題名だけが既定へ戻る**。CPU に 4 本の負荷を掛けて
 *   `sub-path.smoke.spec.ts` を 6 回回すと **1 回**出た(負荷なしでは 0 / 多数)。
 *
 * 🔑 印は `data-pkc-saving`(`data-pkc-boot` と同じ**検査のための契約**)。
 * ⚠ **`data-pkc-writing` ではない**(2026-09-09 に改名した)── あちらは
 *   **縦書きかどうか**(`document-globals.ts` の `data-pkc-writing="vertical"`)で
 *   既に使われている綴りで、同じ名前に 2 つの意味を載せると次に読む人が取り違える。
 * ⚠ **空振りは別の場所で止めている** ── 印を出す判断は
 *   `tests/adapter/store-settle.test.ts` が(true / false の順まで)決定的に見て、
 *   `main.ts` が渡していることは `tests/adapter/bootstrap-wiring.test.ts` が
 *   原文で pin する。ここは**待つだけ**である。
 * ⚠ これは「保存直後に読み直しても消えない」を**検査から外す**ものではない ──
 *   その主張は #828 の残りとして別に持つ(ここは配り場所の spec である)。
 */
export async function writesLanded(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-pkc-boot]');
      // ⚠ 起動前に「書いていない」と読まない(起動を待つ)
      return el !== null && !el.hasAttribute('data-pkc-saving');
    },
    undefined,
    { timeout: 15_000 },
  );
}

/**
 * 🔑 **取り込み・書き出し・添付の整理の門が空くまで待つ**(`asset-gate.ts` の `onBusy` → `main.ts` が起動の印に
 *   `data-pkc-asset-busy`)。⚠ 門は塞がっている間の次の 1 本を理由つきで断る ── 前の回(やめた取り込み・書き出し)の
 *   後始末が負荷で遅れると、続けて渡したファイルが断られる(全量・並列の smoke で実際に落ちた)。
 */
export async function assetGateIdle(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-pkc-boot]');
      return el !== null && !el.hasAttribute('data-pkc-asset-busy');
    },
    undefined,
    { timeout: 15_000 },
  );
}

/**
 * 🔴 **再描画で node が差し替わるのは正常**(2026-08-05、CI と full run で実際に落ちた)。
 *
 * 情報ペインもファイラのパンくずも、値が変わると作り直される。保存の直後は worker から
 * 時刻が遅れて届くので、その瞬間に触ると `scrollIntoViewIfNeeded` が
 * `Element is not attached to the DOM` / `element is not stable` で落ち、
 * `boundingBox()` は **`toBeVisible()` を通った直後でも null** を返す
 * (= その間に外れた ── 面積 0 の要素はそもそも `toBeVisible()` で落ちる)。
 * 遅い機械ほど当たりやすい(手元 3/3 緑・CI 赤 / 単独緑・全量赤 を両方踏んだ)。
 */
function isRerenderRace(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return (
    msg.includes('not attached to the DOM') ||
    msg.includes('element is not stable') ||
    msg.includes('boundingBox が無い')
  );
}

/**
 * ⚠ **retry で誤魔化さない**。差し替わったら**やり直す**が、「見えている位置に
 * 本当に在るか」の検証は**毎回**やる ── dead click / occlusion の検出力は
 * 1 ミリも下げない。⚠ 回数を切る ── 永遠に作り直され続ける(= 本物の不具合)なら
 * 落ちるべき。
 */
async function withRerenderRetry<T>(page: Page, run: () => Promise<T>): Promise<T> {
  const ATTEMPTS = 3;
  for (let i = 1; ; i += 1) {
    try {
      return await run();
    } catch (e) {
      if (!isRerenderRace(e) || i >= ATTEMPTS) throw e;
      // 差し替わった直後は次の描画がまだ来ていることがある ── 1 フレーム待つ
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    }
  }
}

/**
 * 実クリック: 中心座標の最前面要素が target(またはその子孫)であることを
 * 確認してから page.mouse.click。dead click / occlusion / zero-height を検出する。
 */
export async function clickReal(page: Page, target: Target): Promise<void> {
  await withRerenderRetry(page, async () => {
    const { x, y } = await reachableOnce(page, target, { press: true });
    await page.mouse.click(x, y);
  });
}

/**
 * 🔴 **メッセージの簡易履歴(ポップオーバー)を開く**(2026-11-23。画面いちばん下の常設の帯を廃止し、状態・未読・録音の復元の入口は
 * 左のバーの「メッセージ」から開く窓へ移った)。実クリックで押し(`clickReal`)、開くまで待つ。開いていれば押さない(押すと閉じる)。
 * ⚠ 状態の字(`status-state` / `status-warning`)・「バックアップを書き出す」(`status-backup`)・録音の復元(`status-capture-recovery`)は
 *   この窓の中にある ── 開いてから読む。閉じているときに「出ていない」を assert すると、隠れているだけで緑になる(空振り)。
 */
export async function openMessagePopover(page: Page): Promise<Locator> {
  const pop = page.locator('[data-pkc-region="message-popover"]');
  if (!(await pop.isVisible())) {
    /**
     * 🔴 **窓の幅を変えた直後は、画面の組み替えを 1 描画待ってから入口を選ぶ**(フル smoke の `sync-s3` で
     *   390px へ縮めた直後に「縦のバーの入口」を選び、押す前に消えて落ちた)。
     * ⚠ スマホ用画面への切り替えは `matchMedia` の `change`(`phone-layout.ts`)で起き、その通知は**次の描画の更新**で届く ──
     *   `setViewportSize` の直後の `isVisible` は、まだ古い画面(縦のバーが在る)を見ることがある。
     * 🔑 2 回の `requestAnimationFrame` の後なら、`change` は配られ、入口は新しい場所へ移っている。
     */
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    // スマホ・タブレット幅では縦のバーが無い ── 本文のページは上のバー、一覧のページは「作る」の行の末尾の入口を押す
    //   (#2151: 一覧のページの入口を足した。上のバーは一覧のページでは出ない)
    const places = ['rail', 'phone-bar', 'create-bar'].map((r) => page.locator(`[data-pkc-region="${r}"] [data-pkc-field="message-entry"]`));
    let target = places[1]!;
    for (const p of places) {
      if (await p.isVisible()) {
        target = p;
        break;
      }
    }
    await clickReal(page, target);
  }
  await pop.waitFor({ state: 'visible' });
  return pop;
}

/**
 * 🔴 **探し方のタブを開く**(#1982 ③-a-1)。⚠ 左端の縦のバーでは、**いま開いているタブをもう一度押すと
 * 左のペインを畳む**(user 裁定 2026-11-22)── 「念のため押す」と一覧が消える。だから既に開いていて
 * 左のペインも出ていて、わきの面も開いていない(押すと畳むだけ)なら押さない。押すときは実クリック(`clickReal`)。
 */
export async function openBrowse(page: Page, mode: string): Promise<void> {
  const tab = `[data-pkc-region="browse-tabs"] [data-pkc-browse="${mode}"]`;
  const already = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const shell = document.querySelector('[data-pkc-region="shell"]');
    const folded = (shell?.getAttribute('data-pkc-hidden-panes') ?? '').split(' ').includes('sidebar');
    // ⚠ わきの面(`app-state.ts` の `ASIDE_PANES`)が開いている間は、いまのタブを押すと「閉じて本文へ戻る」(畳まない)
    const aside = ['settings', 'flags', 'help', 'dual', 'sql', 'textlab', 'calc', 'diff', 'shell', 'pc'].some((v) => {
      const pane = document.querySelector<HTMLElement>(`[data-pkc-view-pane="${v}"]`);
      return pane !== null && pane.getBoundingClientRect().width > 0;
    });
    return el !== null && el.hasAttribute('data-pkc-active') && !folded && !aside;
  }, tab);
  if (already) return;
  await clickReal(page, tab);
}

/**
 * 🔴 **作るボタンの行の道具(添付・録音・画面録画・時間を計る)を押す**(#1982 ③-b)。
 * ⚠ 行は「+ ノート ▼」「今日」「その他 ▾」の 3 点で、道具は**いつも**「その他 ▾」の下に回っている ──
 *   行のタイルを直に押すと「見えない」で落ちる。「その他 ▾」を開いて、名前つきの項目を実クリックで押す。
 * ⚠ 狭い画面などで行に出ている回(回していない版)では、そのまま行のタイルを押す。
 */
export async function pressCreateTool(page: Page, action: 'attach-file' | 'start-audio-capture' | 'start-screen-capture' | 'start-timer'): Promise<void> {
  const tile = page.locator(`[data-pkc-region="create-bar"] [data-pkc-bar-tile][data-pkc-action="${action}"]`).first();
  if (await tile.isVisible()) {
    await clickReal(page, tile);
    return;
  }
  await clickReal(page, '[data-pkc-region="create-bar"] [data-pkc-field="bar-more"]');
  await clickReal(page, `[data-pkc-region="context-menu"] [data-pkc-action="${action}"]`);
}

/**
 * 🔴 **見た目の遷移が走り切るのを待つ**(#1982 段 1 以降、ボタンの地と字は `--dur-fast` で遷移する)。
 *
 * ⚠ 押した・乗せた・外した直後の `getComputedStyle` は**遷移の途中の色**を返す ── 負荷が高いと
 *   その途中を読んで落ちる。逆に、hover の地が薄れていく途中の色は「押された印」の規則が
 *   **無くても**素の地と違って読めるので、印の検査が空振りで通る(pane-resize の縁のボタンで実測)。
 * ⚠ `expect.poll(...).not.toBe(...)` で待たない ── 変わり始めの 1 読みで通る。
 * 🔑 待つのは**時間ではなく遷移そのもの**(`getAnimations()` の `finished`)。読む前に呼ぶ。
 *   ポインタを外したいときは、呼ぶ前に `page.mouse.move(0, 0)` を置く(外す動きの遷移も待てる)。
 */
export async function transitionsSettled(...targets: Locator[]): Promise<void> {
  for (const target of targets) {
    const left = await target.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined)));
      return el.getAnimations().length;
    });
    expect(left, '遷移が走り切らないうちに読もうとしている').toBe(0);
  }
}

/**
 * 🔴 **押す相手の位置が落ち着くまで待つ**(2026-12-17。`organize.smoke` の「元に戻す」が、フル smoke で
 *   「元に戻しても 3 件に戻らない」と落ちた)。
 * ⚠ ゴミ箱へ移した直後は、ノートの表示が閉じて追記欄が消え、浮き札(トースト)の持ち上げ量
 *   (`--pkc-toast-lift`。`toast-lift.ts` の ResizeObserver)が**次の描画で**変わる ── 札が出た瞬間に測ると、
 *   `clickReal` が座標を採ってから押すまでの間に札が下へ動き、押した点に札が無いことがある。
 * 🔑 2 回の描画をまたいで箱が同じになるまで待つ(時間では待たない)。押すのはその後の `clickReal`。
 */
export async function boxSettled(target: Locator): Promise<void> {
  await expect
    .poll(
      () =>
        target.evaluate(
          (el) =>
            new Promise<boolean>((resolve) => {
              const a = el.getBoundingClientRect();
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  const b = el.getBoundingClientRect();
                  resolve(Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && a.width > 0);
                }),
              );
            }),
        ),
      { message: '押す相手の位置が落ち着かない' },
    )
    .toBe(true);
}

/**
 * 🔴 **アプリのタイルを開く = 2 回押す**(#857 段①b。user 裁定 2026-09-13)。
 *
 * ⚠ 1 回目は**印が付くだけ**(掴み損ねで窓が開くのを止めるため)── だから
 *   spec のあちこちで `clickReal` を 2 回書かない。**規則はここ 1 本**に置く
 *   (2 回で足りなくなった日に、直す所が 1 か所で済む)。
 * ⚠ 連続押しの窓は 500ms なので、**間に待ちを挟まない**。
 */
export async function openTile(page: Page, target: Target): Promise<void> {
  await clickReal(page, target);
  await clickReal(page, target);
}

/**
 * 🔴 **塊を開くクリック = Ctrl(⌘)+クリック**(#495。user 裁定 2026-08-27)。
 *
 * > 「見出しを押したら編集とかは、**Ctrl+クリックで、その地点から編集**にすれば
 * > 良いと思う。**見出しにこだわる必要はない**」
 *
 * ⚠ **`clickReal` と同じ検出力**(dead click / occlusion / 座標)を使う ──
 *   規則を 2 本書くと、片方だけ緩んで気づかない(`expectReachable` と同じ理由)。
 * 🔑 `ControlOrMeta` は Playwright が**走っている OS で畳んでくれる**修飾キー
 *   ── 実装側の `ctrlKey || metaKey`(`Chord.mod`)と同じ向きである。
 */
export async function modClickReal(page: Page, target: Target): Promise<void> {
  await withRerenderRetry(page, async () => {
    const { x, y } = await reachableOnce(page, target, { press: true });
    await page.keyboard.down('ControlOrMeta');
    try {
      await page.mouse.click(x, y);
    } finally {
      await page.keyboard.up('ControlOrMeta');
    }
  });
}

/** 🔴 **追記の入り先を指すクリック = Alt+クリック**(#495)。 */
export async function altClickReal(page: Page, target: Target): Promise<void> {
  await withRerenderRetry(page, async () => {
    const { x, y } = await reachableOnce(page, target, { press: true });
    await page.keyboard.down('Alt');
    try {
      await page.mouse.click(x, y);
    } finally {
      await page.keyboard.up('Alt');
    }
  });
}

/**
 * 「その座標で実際に見えていて、最前面である」ことだけを確かめる(押さない)。
 *
 * 🔑 `<select>` のように**押すと OS の一覧が開いてしまう**部品は、これで届くことを
 * 確かめてから `selectOption` で操作する ── 検出力(dead click / occlusion)は
 * `clickReal` と**同じ規則**を使う。⚠ 規則を 2 本書くと、片方だけ緩んで気づかない。
 *
 * @returns 中心座標
 */
export async function expectReachable(
  page: Page,
  target: Target,
): Promise<{ x: number; y: number }> {
  return withRerenderRetry(page, () => reachableOnce(page, target));
}

/**
 * 押したい相手 ── **選択子でも Locator でもよい**(2026-08-27、#419)。
 *
 * 🔴 **選択子を文字列で組み立てさせない**ため。行の相手は `data-pkc-entry="<lid>"` で
 *   識別するが、**lid には引用符が入りうる**(実際に `shell.ts` の選択子の組み立てが
 *   それで壊れた)── 組み立てた選択子は**壊れるか、別の行に当たる**。
 * 🔑 Locator を受ければ、**そもそも選択子を組み立てる必要が無い**
 *   (`.last()` や `.nth(i)` をそのまま渡せる)。
 */
export type Target = string | Locator;

const asLocator = (page: Page, t: Target): Locator =>
  typeof t === 'string' ? page.locator(t).first() : t;

const nameOf = (t: Target): string => (typeof t === 'string' ? t : String(t));

async function reachableOnce(
  page: Page,
  target: Target,
  opts: { readonly press?: boolean } = {},
): Promise<{ x: number; y: number }> {
  const el = asLocator(page, target);
  const name = nameOf(target);
  await expect(el).toBeVisible();
  /**
   * 🔴 **押す口は、ネイティブに `disabled` でなくなるまで待つ**(全量・並列の smoke で 2 本が同じ形で落ちた:
   *   `schedule` の札を押した後 / `keymap` で別のノートを選んだ後の「ノートを編集する」)。
   * ⚠ 本文を読み込んでいる間、帯の「編集」は `disabled`(理由は title。`detail.ts` の `renderBar` ── 製品の作りどおり)。
   *   Chromium は disabled のボタンにも pointer 系は届けるが **click を出さない** ので、押したのに何も起きず、
   *   次の assert が「編集に入っていない」と落ちる(実測: pointerdown / pointerup は届き click だけが出ない)。
   * ⚠ 見るのは `:disabled` だけ ── `aria-disabled` は「押せるが理由を出す」口に使っている(`format-bar.ts` 等)ので待たない
   *   (Playwright の `toBeEnabled` は aria-disabled も数えるので使わない)。⚠ わざと disabled を押す spec は 0 件(2026-11-03 に数えた)。
   */
  if (opts.press === true) {
    await expect
      .poll(() => el.evaluate((node) => (node as Element).matches(':disabled')), {
        message: `${name} が押せない(disabled)まま`,
      })
      .toBe(false);
  }
  /**
   * 🔴 **覆われていたら、1 回だけ送り直してから測り直す**(`--repeat-each 24 --workers 8` で `import:685` が落ちた)。
   * ⚠ 送った(`scrollIntoViewIfNeeded`)あとに、帯(取り込み時の注意・ステータスバー・お知らせ)が差し込まれて
   *   ペインが縮むと、ボタンは**ペインの下へはみ出す**。箱を測るのはその後なので `moved` は偽になり、
   *   「覆われている」と読んで落ちていた(実測: 送り直すと 86px 動いて届く)。
   * ⚠ **検出力は落とさない** ── 送り直しても当たらない物(本物の occlusion / dead click)は、これまでどおり落ちる。
   */
  for (let attempt = 1; ; attempt += 1) {
    await el.scrollIntoViewIfNeeded(); // fold 下の要素を「覆われている」と誤診しない
    const box = await el.boundingBox();
    expect(box, `${name} に boundingBox が無い(画面に出ていない)`).not.toBeNull();
    const x = box!.x + box!.width / 2;
    const y = box!.y + box!.height / 2;
    // 判定は「target 自身か、その子孫がヒット」のみ。祖先ヒットを許すと
    // pointer-events:none 等の dead click が素通りする(binder は ev.target から
    // closest するため、祖先ヒットでは target のハンドラに届かない ── review #2)
    /**
     * ⚠ **要素そのものを渡す**(`document.querySelector(sel)` で引き直さない)。
     *   引き直すと ①選択子の組み立てが壊れる相手を扱えない ②`.last()` を測ったのに
     *   **`querySelector` は先頭を返す**ので、**別の要素で当たり判定していた**
     *   (箱は最後の行・判定は最初の行、という食い違いが原理的に起こりうる)。
     */
    /**
     * 🔴 **箱を測った後に面が作り直されると、古い座標で当て判定してしまう**
     * (2026-08-28、#494 のフル smoke で実際に踏んだ)。
     *
     * ⚠ `boundingBox()` と `evaluate()` は**別々に locator を解決する** ── その間に
     *   情報ペインが作り直されると(保存の直後に worker から更新時刻が遅れて届く
     *   ── この file の `isRerenderRace` が書いているとおり)、`node` は**新しい要素**
     *   なのに `x, y` は**古い箱**のものになる。すると
     *   `elementFromPoint` は別の物を返し、**「覆われている」という嘘の診断**が出る。
     * 🔑 だから `evaluate` の中で**その node 自身の箱も一緒に採る**。ずれていたら
     *   「覆われている」ではなく**作り直された**と読み、`withRerenderRetry` に回す。
     * ⚠ **検出力は 1 ミリも下げない** ── 箱が動いていないのに当たらない場合は、
     *   これまでどおり落ちる(本物の occlusion / dead click はそちら)。
     * ⚠ `boundingBox()` のほうを捨てて `getBoundingClientRect` 一本にはしない ──
     *   あちらは iframe の中の要素でも**頁の座標**を返す(`evaluate` は frame の座標)。
     */
    const probe = await el.evaluate(
      (node, { px, py }) => {
        const at = document.elementFromPoint(px, py);
        const r = (node as Element).getBoundingClientRect();
        return {
          hit: !!(at && (at === node || node.contains(at))),
          box: { x: r.x, y: r.y, w: r.width, h: r.height },
          at: at === null ? '(無し)' : `${at.tagName}${at.getAttribute('data-pkc-field') ?? ''}`,
        };
      },
      { px: x, py: y },
    );
    /**
     * ⚠ **大きさだけでなく位置も見る** ── 作り直しでいちばん多いのは
     *   「同じ大きさの物が**隣へずれる**」形である(札が 1 枚増減しただけで起きる)。
     *   大きさだけ比べると、その回を**本物の occlusion として落としてしまう**。
     */
    const moved =
      Math.abs(probe.box.x - box!.x) > 1 ||
      Math.abs(probe.box.y - box!.y) > 1 ||
      Math.abs(probe.box.w - box!.width) > 1 ||
      Math.abs(probe.box.h - box!.height) > 1;
    if (!probe.hit && moved) {
      // ⚠ 文言は `isRerenderRace` が拾う形にする(retry の合図)
      throw new Error(
        `${name}: 測った後に element is not stable` +
          `(${box!.x},${box!.y} ${box!.width}x${box!.height} → ` +
          `${probe.box.x},${probe.box.y} ${probe.box.w}x${probe.box.h})`,
      );
    }
    if (!probe.hit && attempt === 1) continue;
    expect(
      probe.hit,
      `${name} の中心 (${x},${y}) が別要素に覆われている / 届かない(そこに在るのは ${probe.at})`,
    ).toBe(true);
    return { x, y };
  }
}

/**
 * 画像が **実際に読み込まれて描画されている**ことを確かめる。
 *
 * `src` 属性が blob: になった瞬間と、画像が decode されて面積を持つ瞬間は違う ──
 * `![alt](asset:…)` は decode 前に alt テキストでボックスを持つので、
 * 「toBeVisible → src を assert → boundingBox」は **src 設定直後にレイアウトが
 * 一度潰れる窓**を踏みうる(CI で実際に踏んだ)。`naturalWidth` は decode 完了で
 * しか立たないので、これを待ってから面積を見る(assert は弱めず強めている)。
 */
export async function expectImageRendered(page: Page, selector: string): Promise<void> {
  const img = page.locator(selector).first();
  await expect(img).toHaveAttribute('src', /^blob:/);
  await expect
    .poll(
      () =>
        img.evaluate(
          (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth,
        ),
      { message: `${selector} が decode されない(blob: を差したのに読めていない)` },
    )
    .toBeTruthy();
  const box = await img.boundingBox();
  expect(box, `${selector} が画面に出ていない`).not.toBeNull();
  expect(box!.height).toBeGreaterThan(0);
}

/**
 * 🔴 **アプリ自身の確認ダイアログに答える**(#299 段②)。
 *
 * ⚠ `page.on('dialog')` は**もう使えない** ── `window.confirm` を捨てたので
 *   ブラウザのダイアログは 1 度も開かない。**ページの中の要素**を押す。
 * 🔑 これが差し替えの取り分でもある ── native のモーダルはレンダラを止めるので、
 *   CDP から見ると「画面が固まった」と区別が付かなかった(#299)。
 *
 * @returns 確認に出ていた文言(件数などを突き合わせるため)
 */
export async function answerAppDialog(
  page: Page,
  answer: 'ok' | 'cancel',
  /**
   * 出るまで待つ長さ(既定は expect の 5 秒)。⚠ 中身を読んでから出す確認(バックアップの取り込み前の表など)は、
   *   負荷で読むのが遅れる ── そこだけ呼び手が名指しで延ばす(既定は変えない)。
   */
  opts: { readonly timeout?: number } = {},
): Promise<string> {
  const body = page.locator('[data-pkc-field="dialog-body"]');
  await expect(body, '確認のダイアログが出ていない').toBeVisible(opts.timeout === undefined ? {} : { timeout: opts.timeout });
  const message = (await body.textContent()) ?? '';
  await clickReal(page, `[data-pkc-field="dialog-${answer === 'ok' ? 'ok' : 'cancel'}"]`);
  await expect(body, 'ダイアログが閉じていない').toBeHidden();
  return message;
}

/**
 * 🔴 **中央の面を「アドレスから」開く**(#300 段③、2026-08-22)。
 *
 * ⚠ 直す前、smoke は**アプリの一覧のタイルを押して**面を開いていた。
 * 段③ で**タイルは別窓を開く**ようになった(user 要望「センターペインを占有するな」)
 * ので、その手は**この窓の面を変えない** ── 18 spec が一斉に落ちた。
 *
 * 🔑 面そのものの振る舞い(カレンダーのセル / 2 ペインの移動)を見る spec は、
 * **開き方を測っていない**。だからディープリンク(段②)で開く ──
 * ⚠ `location.hash` を書くだけで**読み直しは起きない**(`hashchange` を購読して
 * いるので効く)。読み直すと lease を取り直すぶん遅く、揺れも増える。
 *
 * ⚠ **タイルが窓を開くこと自体**は `launcher.smoke.spec.ts` が見る ──
 * こちらで兼ねると「面が出た = タイルが効いた」と誤読する。
 */
export async function openViewPane(page: Page, view: 'dual' | 'query'): Promise<void> {
  /**
   * ⚠ **空振り防止**(着地前レビュー 8、2026-08-22)── **既に開いていたら
   * この helper は何も検めていない**。同じ断片を書いても `hashchange` は飛ばない
   * ので、代入は no-op になり、`toBeVisible` は最初から真で通る。
   */
  await expect(
    page.locator(`[data-pkc-view-pane="${view}"]`),
    '既に開いている(この helper は何も検めていない)',
  ).toBeHidden();
  await page.evaluate((v) => {
    location.hash = `#pkc?view=${v}`;
  }, view);
  await expect(page.locator(`[data-pkc-view-pane="${view}"]`)).toBeVisible({ timeout: 15_000 });
}


/**
 * 🔴 **どの spec が、どの `src` を実際に動かしたか**を記録する(#820)。
 *
 * ## なぜ要るか ── `--only-changed` はこの repo で **0 本**を選ぶ
 *
 * smoke は `dist/` を配って動くので、**spec と `src` の間に import の辺が無い**。
 * ⚠ 実測(2026-09-09):`src` を 1 file 触って `--only-changed --list` すると
 * **0 tests**、spec を 1 本触ると 11 tests ── つまり
 * **製品を直したときだけ「何も走らない」**という、いちばん危ない外し方をする。
 *
 * 🔑 だから**欠けている辺を、実行の記録から作る** ── V8 の被覆を集め、
 * sourcemap で `src/**` へ引き戻す。⚠ これは「動かした」であって
 * 「動かしうる」ではないので、**着地の 1 回はフルのまま**にする(TIA の定石)。
 *
 * ⚠ **既定では何もしない**(`PKC3_SMOKE_COVERAGE=1` のときだけ)── 毎回集めると
 * 遅くなるうえ、集めること自体が観測を変える。記録は夜の検査で取り直す。
 */
/**
 * 🔴 **この hook は「worker が最初に読んだ spec」にしか掛からない**(2026-09-09 実測)。
 *
 * ⚠ playwright の hook は**読み込み中の spec file**に結び付くが、この module は
 *   2 本目以降の spec では **cache から返る = 本体が走らない**。
 *   実測: `--workers=4` の全量で 95 test 走った時点の記録は **11 件**だった。
 * 🔴 **落ちないので気づけない** ── 表が小さくなるだけで、その表は
 *   **引かなすぎ**の側へ効く(走らせるべき spec を引かない)。
 * 🔑 だから記録は `scripts/smoke-record.mjs` から **1 worker = 1 spec** で回し、
 *   **取れたことを spec ごとに確かめる**。ここを直接 `npm run test:smoke` で
 *   回してはいけない。
 */
if (process.env['PKC3_SMOKE_COVERAGE'] === '1') {
  const dir = process.env['PKC3_COVERAGE_DIR'] ?? 'coverage-smoke';
  test.beforeEach(async ({ page }) => {
    // ⚠ `resetOnNavigation: false` ── アプリは分離を得るために 1 度読み直す
    //    (`coi-reload.ts`)。既定のままだと、その前の実行が丸ごと消える
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
  });
  test.afterEach(async ({ page }, info) => {
    let entries: unknown[] = [];
    let ok = true;
    try {
      entries = await page.coverage.stopJSCoverage();
    } catch {
      // 窓を閉じた test など ── 取れなければ **取れなかったと書く**(嘘の 0 件にしない)
      ok = false;
    }
    // 🔴 **その場で畳む** ── 生の被覆は 1 test で 4 MB(実測)。499 本置くと 2 GB になる
    const { mapEntriesToSources } = (await import(
      // @ts-expect-error -- 畳む規則は素の .mjs(ビルド対象外の CI script 群)
      '../../scripts/smoke-cov-map.mjs'
    )) as { mapEntriesToSources: (e: readonly unknown[]) => string[] };
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { join, basename } = await import('node:path');
    const { createHash } = await import('node:crypto');
    mkdirSync(dir, { recursive: true });
    /**
     * 🔴 **名前は必ず一意にする**(2026-09-09、1 回目の記録で踏んだ)。
     *
     * ⚠ 題名は**ほぼ日本語**なので `[^\w]+` で潰すと `_` だけになり、
     *   **同じ spec の test が 1 つの file に上書きし合う** ── 実測で
     *   95 test 走ったのに記録は 7 件しか残っていなかった。
     * 🔴 これは**引きすぎ**ではなく**引かなすぎ**の側へ効くので、
     *   「表が小さい」という顔でしか見えない(いちばん質が悪い)。
     * 🔑 だから **`testId` を鍵にする**(題名の字に依存しない)。
     */
    const key = createHash('sha1').update(info.testId).digest('hex').slice(0, 12);
    const name = `${basename(info.file)}--${key}.json`;
    writeFileSync(
      join(dir, name),
      JSON.stringify({ spec: basename(info.file), ok, src: ok ? mapEntriesToSources(entries) : [] }),
    );
  });
}

/**
 * 🔴 **メインが止まっていないことを、対照群と比べて見る**(#878 ①)。
 *
 * ## なぜ 1 つの口にまとめてあるか
 *
 * 🔑 **測った値を、落ちた回だけでなく毎回 log へ残す。**
 * ⚠ 2026-09-13 までは値が `expect` の文言にしか無かったので、
 *   **閾値を跨いだ回しか記録が残らなかった** ── #878 ① は全量 smoke で
 *   2 度落ちているのに、手元にある観測点は **94ms と 109ms の 2 点だけ**である。
 *   (どちらも門が捕まえる壊れ方 = **500〜726ms** とは桁が違う。)
 * 🔑 記録は **1 行の `console.log`** なので、**起動も assert も増えない**
 *   (`scripts/smoke-budget.mjs` の予算に当たらない)── 全量を 1 回回せば、
 *   その log がそのまま分布になる。
 * ⚠ **記録は assert より前**でなければ意味が無い(欲しいのは落ちた回である)。
 *   順番を後から崩されないように、**記録と assert を 1 つの関数にしてある**。
 *
 * ## ⚠ 予算(80ms)の正本もここである
 *
 * ⚠ 2 か所に書くと**片方だけが腐る**(CLAUDE.md §7)。
 * ⚠ **この値を上げて緑にしない** ── #878 が名指しで戒めている
 *   (「flake を閾値上げで隠す」)。門が捕まえるのは桁違いの壊れ方なので、
 *   上げた瞬間に**何も守らなくなる**。
 */
export const MAIN_GAP_BUDGET_MS = 80;
/**
 * 壁時計の安全網の倍率(`expectMainGapUnderBudget`)。⚠ 4 = `--workers=4` で CPU の取り分が 1/4 まで落ちる分 ──
 *   予算を緩める数ではなく、**CPU の予算を壁時計へ換算する**数である(CPU の門は 80ms のまま)。
 */
export const MAIN_GAP_WALL_FACTOR = 4;

export interface MainGapSample {
  /** 測りたい操作の間の、いちばん長い欠測(ms) */
  readonly maxGap: number;
  /** **同じ計器**で採った「何もしていない間」の欠測(ms) */
  readonly base: number;
  /** 操作中に心拍が何回打ったか(0 なら計器が死んでいる) */
  readonly ticks: number;
  /** 対照群で心拍が何回打ったか */
  readonly baseTicks: number;
  /**
   * 🔴 **いちばん長い欠測の上位 5 件**(#878、2026-09-14)。
   *
   * ⚠ **`maxGap` 1 点では「外れ値が 1 個」と「裾ごと持ち上がった」が見分けられない。**
   *   そこがこの現象の分かれ目である ── 前者は**他の spec と場所を取り合った**
   *   (この箱の都合)、後者は**製品が本当に重くなった**を疑う所である。
   * 🔑 **足すのに追加の走りが要らない** ── collector は既に降順で並べており、
   *   先頭しか読んでいなかった(捨てていた物を拾うだけ)。
   * ⚠ **門はこれを見ない**(`maxGap` のままである)── これは**診断のための記録**で
   *   あって、判定を増やすものではない。
   */
  readonly top: readonly number[];
  /** 対照群の上位 5 件。⚠ **両方無いと「箱が忙しかった」が言えない**。 */
  readonly baseTop: readonly number[];
  /**
   * 🔴 **上位の欠測が、窓の何 ms 目に起きたか**(`top` と同じ並び。欠測が**始まった**時刻。#878 ①、2026-10-01)。
   *
   * ⚠ 大きさだけでは「ある瞬間に 1 回止まった(離散の事象)」と「窓の全体で床が上がった」が
   *   読めない。失敗した回は 83 / 98 / 109ms、通った回は 19〜35ms と**2 つの塊**に割れており、
   *   前者なら**時刻が窓の同じ辺りに寄る**はずである(= 診断のための記録。門は見ない)。
   */
  readonly topAt?: readonly number[];
  /**
   * 🔴 **同じ窓の long task**(開始の窓内オフセットと長さ。#878 ①)。
   *
   * ⚠ `undefined` / `null` は「この計器が採れていない」(API が無い / 採っていない)── **0 件(`[]`)と別物**で、
   *   0 件は「採れたが長い塊は無かった(= 欠測は別の理由)」を言う。
   */
  readonly longtasks?: readonly { at: number; dur: number }[] | null;
  /**
   * 🔴 **門はこちらを見る** ── 操作の窓の中で、このページのメインスレッドが**1 つの仕事に使った CPU 時間**の最大
   *   (`traceMainCpu` / `MainCpuTrace.window`)。理由は `traceMainCpu` の注記。
   */
  readonly cpu: MainCpuSample;
  /** 🔑 対照群の窓の同じ値(何もしていない間の床)。 */
  readonly baseCpu: MainCpuSample;
}

export function expectMainGapUnderBudget(label: string, m: MainGapSample): void {
  // ⚠ 機械で拾える 1 行にする(全量の log から `grep '\[#878\] gap'` で分布が出る)
  console.log(
    `[#878] gap ${label} maxGap=${m.maxGap} base=${m.base} over=${m.maxGap - m.base}` +
      ` budget=${MAIN_GAP_BUDGET_MS} ticks=${m.ticks}/${m.baseTicks}` +
      // 🔑 上位 5 件(#878)── 1 回の走りで**裾の形**が読める(走りを増やさずに済む)
      ` top=[${m.top.join(',')}] baseTop=[${m.baseTop.join(',')}]` +
      // 🔑 いつ起きたか / 長い塊だったか(#878 ①)── 1 行のまま(`grep '\[#878\]'` で拾える)
      ` topAt=[${(m.topAt ?? []).join(',')}]` +
      ` longtask=${m.longtasks == null ? 'n/a' : `[${m.longtasks.map((t) => `${t.at}+${t.dur}`).join(',')}]`}` +
      // 🔑 門が見る値(CPU)と、その仕事の壁時計(奪われた分だけ長い)を同じ行に並べる
      ` cpu=${m.cpu.longest} cpuWall=${m.cpu.longestWall} cpuTop=[${m.cpu.top.join(',')}] tasks=${m.cpu.tasks} untimed=${m.cpu.untimed}/${m.cpu.untimedMaxWall}ms` +
      ` baseCpu=${m.baseCpu.longest} baseTasks=${m.baseCpu.tasks}`,
  );
  // 🔑 通った回も落ちた回も、測った値を報告(annotations)に残す(#878 ①)。
  //    ⚠ 門ではない ── 分布を全量の報告から読むための記録で、判定は下の expect が正本
  test.info().annotations.push({
    type: 'main-thread-gap',
    description:
      `${label}: cpu=${m.cpu.longest}ms(wall ${m.cpu.longestWall}ms) control=${m.baseCpu.longest}ms` +
      ` heartbeat maxGap=${m.maxGap}ms control=${m.base}ms budget=${MAIN_GAP_BUDGET_MS}ms`,
  });
  // ⚠ 空振り防止 ── 心拍が回っていなければ最大欠測は 0 になり、門は常に通る
  expect(m.ticks, `${label}: 心拍が取れていない(計器が死んでいる)`).toBeGreaterThan(5);
  expect(m.baseTicks, `${label}: 対照群の心拍が取れていない(比べる相手が無い)`).toBeGreaterThan(5);
  // ⚠ 空振り防止 ── 仕事を 1 つも数えていなければ CPU の最大は 0 になり、門は常に通る
  //   (心拍の setInterval だけで窓の中に数百の仕事が在るはずである)
  expect(m.cpu.tasks, `${label}: メインスレッドの仕事を数えられていない(計器が死んでいる)`).toBeGreaterThan(5);
  expect(m.baseCpu.tasks, `${label}: 対照群の仕事を数えられていない(比べる相手が無い)`).toBeGreaterThan(5);
  /**
   * 🔴 **門は CPU 時間で見る**(壁時計の心拍は上の log と annotations に残す ── 診断)。
   * ⚠ 予算(80ms)も「対照群からの増分」という形も変えていない ── 変えたのは**何を測るか**だけである。
   *   箱が静かなら CPU ≒ 壁時計なので門の強さは同じで、`--workers=4` の奪い合いで壁時計だけが伸びた回
   *   (CPU 30ms の仕事が 110〜150ms に見える)を、製品の停止と取り違えない。
   */
  expect(
    m.cpu.longest,
    `${label}: メインスレッドの 1 つの仕事が CPU を ${m.cpu.longest}ms 使った` +
      `(壁時計 ${m.cpu.longestWall}ms / 心拍の最大欠測 ${m.maxGap}ms。何もしていない間は CPU ${m.baseCpu.longest}ms)`,
  ).toBeLessThan(m.baseCpu.longest + MAIN_GAP_BUDGET_MS);
  /**
   * 🔴 **壁時計の安全網**(#1932 の着地前レビュー)── CPU の門は「**CPU を使わずに**固まる」停止
   *   (同期の IPC 待ち・ロック待ち・同期 IO)を見ない。⚠ それを心拍で拾う。
   * 🔑 上限は「対照群 + 予算 × `MAIN_GAP_WALL_FACTOR`」── `--workers=4` の奪い合いでは CPU の取り分が 1/4 まで
   *   落ちる(CPU 30ms → 壁時計 110〜150ms を実測)ので、**予算 80ms の仕事が奪い合いで伸びうる上限**を
   *   壁時計の側の予算とする。⚠ 負荷下の実測の最大は 158ms(12 spec × 5 の 20 回)で、#878 が名指しした
   *   500〜726ms の停止はこの網でも落ちる。
   * 🔑 **変異で確かめた**(#1938、2026-11-08)── CPU を使わない同期の停止は「遅く応答する URL への**同期 XHR**」で
   *   作れる(`page.route` で 400ms 待たせてから返す。`Atomics.wait` はメインで使えないが、同期 XHR は使える)。
   *   `attach` の「大きい添付を貼る」の窓に 1 本撃つと、CPU の門は **cpu=24ms で通り**、この網が
   *   **maxGap=411ms で落とした**(KILLED)。変異なしの同じ回は maxGap=38ms / cpu=26ms で緑。
   *   ⚠ そのとき long task の計器は**空**だった(`longtask=[]`)── 同期 XHR の待ちは long task に数えられない。
   *   CPU の門と long task のどちらでも拾えない停止を、この網だけが拾う。
   */
  expect(
    m.maxGap,
    `${label}: 心拍が ${m.maxGap}ms 止まった(CPU は ${m.cpu.longest}ms ── CPU を使わずに固まった疑い。` +
      `何もしていない間は ${m.base}ms)`,
  ).toBeLessThan(m.base + MAIN_GAP_BUDGET_MS * MAIN_GAP_WALL_FACTOR);
}

/**
 * 🔴 **メインスレッドが「自分で」止まった長さを、CPU 時間で測る**(#878 ①、全量・並列の smoke で落ちた回の直し)。
 *
 * ## なぜ壁時計の心拍だけで門を張らないか
 *
 * 心拍(`setInterval(4ms)`)の欠測は**壁時計**である。全量を `--workers=4` で回すと 4 つのブラウザが 4 コアを
 * 奪い合い、**CPU で 30ms の仕事が壁時計では 110〜150ms に伸びる**(取り分が 1/4〜1/3 になる)。
 * ⚠ 対照群(何もしていない間)は CPU をほとんど使わないので**奪い合いに負けず**、床が上がらない ──
 *   落ちた回の対照群は 4〜35ms だった。つまり「同じ計器の対照群と比べる」では、この伸びを打ち消せない
 *   (`attach` 117ms / 予算 84ms、`dual-filer` 109ms / 予算 107ms はこの形)。
 *
 * 🔑 だから門は **このページのメインスレッドで走った 1 つの仕事(task)が使った CPU 時間** で見る ──
 *   trace の `RunTask` の `tdur`(スレッドの CPU 時間)。CPU を待っている間は `tdur` に入らないので、
 *   **製品が止めた分だけ**が残る。⚠ 箱が静かなら `tdur` ≒ 壁時計なので、門の強さは変わらない。
 * ⚠ 守る壊れ方(#878 が名指しした 500〜726ms の同期の仕事)は CPU を使う仕事なので、負荷と関係なく落ちる。
 *
 * どの窓・どのスレッドを見るか: 窓の両端に `performance.mark(cpuMark(名前, 'begin' | 'end'))` を打つ
 * (ページの中のコードからでも、`markCpu` からでもよい)。印が出た pid / tid(= このページの描画プロセスの
 * メインスレッド)の、印と印のあいだに始まった `RunTask` だけを数える(別窓・他のページの仕事を混ぜない)。
 * ⚠ 1 つのブラウザで同時に 2 本の trace は取れない ── 1 本止めてから次を始める。
 */
interface TraceEvent {
  readonly name?: string;
  readonly ph?: string;
  readonly pid?: number;
  readonly tid?: number;
  readonly ts?: number;
  readonly dur?: number;
  readonly tdur?: number;
}

export interface MainCpuSample {
  /** 窓の中で、このページのメインスレッドの 1 つの仕事が使った CPU 時間の最大(ms)── **門はこれを見る** */
  readonly longest: number;
  /** 窓の中の仕事が使った CPU 時間の合計(ms。丸めは合計の後で 1 回だけ)── 打鍵を繰り返す窓の 1 回あたりの重さを比べる */
  readonly total: number;
  /** その仕事の壁時計の長さ(ms)── CPU を奪われた分だけ `longest` より長い(診断) */
  readonly longestWall: number;
  /** 窓の中で数えた仕事の数(0 なら計器が死んでいる) */
  readonly tasks: number;
  /** CPU 時間の上位 5 件(ms) */
  readonly top: readonly number[];
  /** `tdur` を持たず、壁時計を上限として数えた仕事の数(診断) */
  readonly untimed: number;
  /** そのうち壁時計がいちばん長い仕事(ms) */
  readonly untimedMaxWall: number;
}

export interface MainCpuTrace {
  /** `cpuMark(name, 'begin')` と `cpuMark(name, 'end')` のあいだの仕事を数える。 */
  window(name: string): MainCpuSample;
}

/** 窓の端の印の名前(ページの中のコードは、この綴りで `performance.mark` を打つ)。 */
export const cpuMark = (name: string, edge: 'begin' | 'end'): string => `pkc-cpu:${name}:${edge}`;

/** 窓の端の印を打つ(ページの外から)。 */
export async function markCpu(page: Page, name: string, edge: 'begin' | 'end'): Promise<void> {
  await page.evaluate((m) => void performance.mark(m), cpuMark(name, edge));
}

/** Chromium の trace で、メッセージループの 1 周(= 1 つの仕事)を表す名前。版で綴りが違う。 */
const RUN_TASK_NAMES = new Set(['RunTask', 'ThreadControllerImpl::RunTask']);

/**
 * trace を取り始める。返る関数を呼ぶと止めて、印で切った窓を数えられる形で返す。
 * ⚠ 取る分類は `toplevel`(仕事)と `blink.user_timing`(印)だけ ── 取る物を増やすと、測る側が重くなる。
 */
export async function traceMainCpu(page: Page): Promise<() => Promise<MainCpuTrace>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Tracing.start', {
    transferMode: 'ReturnAsStream',
    traceConfig: { includedCategories: ['toplevel', 'blink.user_timing'], excludedCategories: ['*'] },
  });
  return async () => {
    const complete = new Promise<{ stream?: string }>((res) => cdp.once('Tracing.tracingComplete', res));
    await cdp.send('Tracing.end');
    const { stream } = await complete;
    expect(stream, 'trace の流れが返らない(計器が死んでいる)').toBeTruthy();
    const parts: string[] = [];
    for (;;) {
      const chunk = await cdp.send('IO.read', { handle: stream!, size: 1 << 20 });
      parts.push(chunk.base64Encoded === true ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data);
      if (chunk.eof) break;
    }
    await cdp.send('IO.close', { handle: stream! });
    await cdp.detach();
    const parsed = JSON.parse(parts.join('')) as TraceEvent[] | { traceEvents?: TraceEvent[] };
    const events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? []);
    return { window: (name) => mainCpuOf(events, name) };
  };
}

/** trace から「印を打ったスレッドの、印と印のあいだに始まった仕事」を数える。 */
function mainCpuOf(events: readonly TraceEvent[], name: string): MainCpuSample {
  const begin = events.find((e) => e.name === cpuMark(name, 'begin'));
  const end = events.find((e) => e.name === cpuMark(name, 'end'));
  expect(begin, `trace に「${name}」の始まりの印が無い(どのスレッドを見るか決められない)`).toBeTruthy();
  expect(end, `trace に「${name}」の終わりの印が無い`).toBeTruthy();
  expect(end!.pid === begin!.pid && end!.tid === begin!.tid, `「${name}」の両端の印が別のスレッドに出た`).toBe(true);
  const tasks = events.filter(
    (e) =>
      e.ph === 'X' &&
      RUN_TASK_NAMES.has(e.name ?? '') &&
      e.pid === begin!.pid &&
      e.tid === begin!.tid &&
      (e.ts ?? -1) >= begin!.ts! &&
      (e.ts ?? Infinity) <= end!.ts!,
  );
  /**
   * ⚠ CPU 時間(`tdur`)が 1 件も採れない環境では門が空振りする ── 落とす。
   * ⚠ 一部の仕事だけ `tdur` を持たない回がある(実測: 取り出しの窓で数件)── その仕事は**壁時計(`dur`)を
   *   CPU 時間の上限として使う**(`tdur ≤ dur` なので、門を緩める向きには倒れない)。
   */
  const timed = tasks.filter((e) => typeof e.tdur === 'number').length;
  expect(timed, `「${name}」の仕事に CPU 時間(tdur)が 1 件も無い(この計器では測れない)`).toBeGreaterThan(0);
  const cpuOf = (e: TraceEvent): number => (typeof e.tdur === 'number' ? e.tdur : (e.dur ?? 0));
  const byCpu = [...tasks].sort((a, b) => cpuOf(b) - cpuOf(a));
  const ms = (us: number | undefined): number => Math.round((us ?? 0) / 1000);
  return {
    longest: ms(byCpu[0] === undefined ? 0 : cpuOf(byCpu[0])),
    total: tasks.reduce((sum, e) => sum + cpuOf(e), 0) / 1000,
    longestWall: ms(byCpu[0]?.dur),
    tasks: tasks.length,
    top: byCpu.slice(0, 5).map((e) => ms(cpuOf(e))),
    untimed: tasks.length - timed,
    untimedMaxWall: ms(Math.max(0, ...tasks.filter((e) => typeof e.tdur !== 'number').map((e) => e.dur ?? 0))),
  };
}

/**
 * 🔴 **コレクションの面(何も選んでいないときの右の列)を出す**(#1017 段④a の引っ越し先)。
 *
 * ⚠ 2026-09-21 に `export-html` / `export-portable` / `export-markdown` /
 *   `export-structure` が**設定の面から右の列へ移った**が、押しに行く spec は
 *   **設定の面を開く古い動線**のままで、引っ越した日からフル smoke で落ち続けていた。
 * 🔑 直し方を**1 か所に置く** ── 各 spec が自前で「選択を外す道」を書くと、
 *   次に動線が変わった日に**また 7 か所直すことになる**(CLAUDE.md §7)。
 *
 * 🔴 **いまは読み込み直すしかない**(#1032)。⚠ ノートを 1 件でも選ぶと、
 *   その選択を**画面から外す口が 1 つも無い** ── 「選択を解除」が外すのは
 *   **印(まとめて操作する側)だけ**で、開いているノート(`selectedLid`)には触らない。
 *   実測(2026-09-21、捨て probe):作って保存した直後は `collection-pane` が
 *   **0 件**、`page.reload()` の後は **1 件**。
 * ⚠ **だからここに「印を 2 件付けて解除する」形は書かない** ── 画面に無い道を
 *   検査が肯定することになる。#1032 で戻り道が付いたら、その口を押す形へ書き換える。
 */
export async function gotoCollectionPane(page: Page): Promise<void> {
  // 🔴 ⚠ 読み直すだけでは足りない ── 開いているノートは**アドレスの `#…entry=` に
  //   書いてある**(`setHashEntry`)ので、そのまま読み直すと boot が選び直す
  //   (実測 2026-09-21: print の spec だけ `collection-pane` が hidden のままだった)。
  //   だから**住所から先に落とす**(`history.replaceState` は読み込みを起こさない)。
  // 🔴 **読み直す前に、書込が disk に着くのを待つ**(#1066、2026-10-11)。
  //   ⚠ 直前に題名を確定した spec では、改名の書込が飛んでいる最中に読み直していた ──
  //   負荷のある箱では書込より先に page が落ち、**題名だけが既定へ戻った DB** を
  //   次の画面(書き出し)が写していた(輪の記録:`renameEntry` の応答が
  //   次の `page-load` より後に来ていた)。`writesLanded` の注釈と同じ穴である。
  await writesLanded(page);
  await page.evaluate(() => {
    history.replaceState(null, '', location.pathname + location.search);
  });
  await page.reload();
  await expect(page.locator('[data-pkc-boot="ready"]')).toBeAttached({ timeout: 15_000 });
  // ⚠ 狭い窓では右の列そのものが出ない(`data-pkc-layout` が tablet / phone)──
  //   そのまま待つと「選択が残っている」としか出ず、原因が読めない(実測:
  //   print の spec が A4 幅 794px のままここへ来て 10 秒待った)。
  const layout = await page
    .locator('[data-pkc-region="shell"]')
    .getAttribute('data-pkc-layout')
    .catch(() => null);
  // ⚠ 広い窓では属性そのものが無い(= desktop)── `null` を落とさない
  expect(
    layout ?? 'desktop',
    `右の列が出ない幅で呼んでいる(layout=${layout ?? 'desktop'})── 先に窓を広げる`,
  ).not.toMatch(/^(phone|tablet)$/);
  await expect(
    page.locator('[data-pkc-field="collection-pane"]'),
    'コレクションの面が出ていない(読み直しても選択が残っている)',
  ).toBeVisible({ timeout: 10_000 });
}

/**
 * 🔴 **絵を押す → その場で拡大(lightbox)が開く → 「⧉」で別窓**(#1099 / #1183。mermaid / read-columns の smoke が使う)。
 *
 * ⚠ #1099 より前は「絵を押すと別窓」だった ── 押したまま別窓の event を待つ test は
 *   30 秒で落ちていた(製品は無傷。期待が古かった)。別窓は lightbox の「⧉」から開く。
 * ⚠ 「何も起きない」を許さない:拡大が開いたこと / 絵が同じ物であること / 別窓が
 *   まだ開いていないことを見る。`closeFirst` なら Esc で閉じて**絵が元の位置に戻る**ことも
 *   見てから開き直す(1 本だけに掛ける ── 起動は増えず、操作が数回増えるだけ)。
 */
export async function openBigWindowViaLightbox(
  page: Page,
  context: BrowserContext,
  img: Locator,
  closeFirst: boolean,
): Promise<Page> {
  const opened: string[] = [];
  const onPage = (p: Page): void => {
    opened.push(p.url());
  };
  context.on('page', onPage);
  const lightbox = page.locator('[data-pkc-region="lightbox"]');
  // ⚠ 押す前に見える所へ寄せる ── 寄せないと押すときのスクロールが「元の位置」の比較に混ざる
  await img.scrollIntoViewIfNeeded();
  const boxBefore = await img.boundingBox();
  expect(boxBefore, '前提: 絵の位置が取れない').not.toBeNull();
  const open = async (): Promise<void> => {
    const srcBody = await img.getAttribute('src');
    await img.click();
    await expect(lightbox, '絵を押しても拡大が開かない(何も起きない)').toHaveCount(1);
    await expect(
      lightbox.locator('img.pkc-lightbox-img'),
      '拡大の絵が本文の絵と違う',
    ).toHaveAttribute('src', srcBody!);
  };
  if (closeFirst) {
    await open();
    await page.keyboard.press('Escape');
    await expect(lightbox, 'Esc で拡大が閉じない').toHaveCount(0);
    expect(await img.boundingBox(), '閉じたら絵が元の位置に戻る').toEqual(boxBefore);
  }
  await open();
  expect(opened, '押しただけで別窓が開いている(その場で拡大のはず)').toEqual([]);
  const [win] = await Promise.all([
    context.waitForEvent('page'),
    lightbox.locator('.pkc-lightbox-open-win-btn').click(),
  ]);
  context.off('page', onPage);
  return win;
}

/**
 * 🔴 図の焼き直し(ResizeObserver → debounce 150ms → renderToPng)が落ち着くまで待つ(#1473)。
 * 段組み変更やリサイズ等で幅が変わった際の非同期差し替えによる DOM detach や blob URL 不一致を防ぐ。
 * 直前の src(prevSrc) が渡された場合は、新しい src へ差し替わった上で安定するのを待つ。
 */
export async function waitForDiagramSettled(
  page: Page,
  selector = '[data-pkc-field="detail-body"] [data-pkc-mermaid-src]',
  prevSrc: string | null = null,
  timeoutMs = 15_000,
): Promise<void> {
  const t0 = Date.now();
  let lastSrc = '';
  let stableCount = 0;
  while (Date.now() - t0 < timeoutMs) {
    const info = await page.evaluate((sel) => {
      const host = document.querySelector(sel);
      if (!host) return null;
      const state = host.getAttribute('data-pkc-mermaid-state');
      const img = host.querySelector('img');
      if (state !== 'ready' || !img || !img.complete || img.naturalHeight === 0) {
        return { ready: false, src: '' };
      }
      return { ready: true, src: img.src };
    }, selector);

    if (info && info.ready && info.src) {
      const isReplaced = prevSrc === null || info.src !== prevSrc;
      if (isReplaced) {
        if (info.src === lastSrc) {
          stableCount++;
          // 50ms 間隔で 4 回連続同じ src (計 200ms 以上安定 = debounce 150ms を確実に超過)
          if (stableCount >= 4) {
            return;
          }
        } else {
          lastSrc = info.src;
          stableCount = 1;
        }
      }
    } else {
      stableCount = 0;
      lastSrc = '';
    }
    await page.waitForTimeout(50);
  }
  throw new Error(`waitForDiagramSettled: 図の描画が ${timeoutMs}ms 以内に落ち着きませんでした`);
}

/**
 * 🔴 **「音/動画」の行の「仕上げ ▾」を押し、一覧から道具を選ぶ**(#952)。マウスだけで完結する動線そのもの。
 * ⚠ 一覧が出ること・選んだら閉じることを毎回見る(出ない / 閉じない が dead click の顔)。
 */
export async function pickCaptureTool(page: Page, row: Locator, tool: string): Promise<void> {
  await clickReal(page, row.locator('[data-pkc-action="open-capture-process"]'));
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '「仕上げ ▾」を押しても一覧が出ない').toBeVisible();
  await clickReal(page, menu.locator(`[data-pkc-action="capture-process"][data-pkc-part="${tool}"]`));
  await expect(menu, '選んだのに一覧が閉じない').toBeHidden();
}

/**
 * 🔴 **コレクション全体の書き出し(何も選んでいないときの「書き出す ▾」の一覧)の項目**(#1029 / #501)。
 * ⚠ ノート 1 件の書き出し(`export-entry-*` など)とは別の一覧 ── 名前で明示する(DOM を見て推測しない)。
 */
const COLLECTION_EXPORT_ACTIONS: ReadonlySet<string> = new Set([
  'export-html',
  // 🔴 配布パッケージ(#2098 後半)
  'export-site',
  'export-portable',
  'export-pkc2-html',
  'export-markdown',
  'export-markdown-folder',
]);

/**
 * 🔴 **書き出しを一覧から押す = user と同じ手順**(#1029 / #501)。「書き出す ▾」を実マウスで開き、一覧の項目を実マウスで押す。
 * ⚠ `clickReal` に黙って変換させない ── 書き出しを押す spec がこの関数を**名指しで**呼ぶ。
 */
export async function clickExportMenuItem(page: Page, action: string): Promise<void> {
  const menu = await openExportMenu(page, COLLECTION_EXPORT_ACTIONS.has(action) ? 'collection' : 'entry');
  await expect(menu.locator(`[data-pkc-action="${action}"]`), `${action} が「書き出す ▾」の一覧に無い`).toBeVisible();
  await clickReal(page, `[data-pkc-region="context-menu"] [data-pkc-action="${action}"]`);
}

/**
 * 🔴 **右の列の「その他 ▾」を実マウスで開き、一覧(右クリックと同じ器)を返す**(#1982 段 1)。
 * ⚠ 履歴・名前の変更・移動・複製・ゴミ箱 … はここから押す(画面に出ているのは常用 4 つだけ)。
 */
export async function openInspectorMore(page: Page): Promise<Locator> {
  await clickReal(page, '[data-pkc-region="inspector"] [data-pkc-action="open-inspector-more"]');
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '「その他 ▾」を押しても一覧が出ない').toBeVisible();
  return menu;
}

/** 「その他 ▾」の一覧の項目を、user と同じ手順(開く → 押す)で押す。⚠ spec が隠れた元のボタンを直に押さないための 1 本。 */
export async function clickInspectorMoreItem(page: Page, action: string): Promise<void> {
  const menu = await openInspectorMore(page);
  await expect(menu.locator(`[data-pkc-action="${action}"]`), `${action} が「その他 ▾」の一覧に無い`).toBeVisible();
  await clickReal(page, `[data-pkc-region="context-menu"] [data-pkc-action="${action}"]`);
}

/**
 * 🔴 **書式の帯の「その他 ▾」を開いて、一覧の項目を押す**(#1982 段 3)。
 * ⚠ 図・コードブロック・数式・日付・テンプレート・アイコン・注意書き・番号を振り直す・完了項目を末尾へ・探す・置換は、
 *   帯に直接は出ていない(隠した元のボタンを spec が直に押さないための 1 本)。
 * @param itemSelector 一覧の中の項目の選択子(例: `[data-pkc-action="insert-date"]` / `[data-pkc-action="format-text"][data-pkc-format="math"]`)
 */
export async function clickBarMoreItem(page: Page, itemSelector: string): Promise<void> {
  await clickReal(page, '[data-pkc-region="format-bar"] [data-pkc-action="open-format-more"]');
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '帯の「その他 ▾」を押しても一覧が出ない').toBeVisible();
  await expect(menu.locator(itemSelector), `${itemSelector} が「その他 ▾」の一覧に無い`).toBeVisible();
  await clickReal(page, `[data-pkc-region="context-menu"] ${itemSelector}`);
}

/**
 * 🔴 **帯の「書き出す ▾」「その他 ▾」(`bar-menu.ts` の `<details>`)を実マウスで開く**(#1442 S3-2)。
 * ⚠ 集計・差分マージ・計算・テキスト整形・2 ペイン・SQL の、たまにしか使わない操作は**このメニューの奥**にある ──
 *   中のボタンを直に押すと「見えない」で落ちる。開いていれば押さない(押すと閉じる)。押したあとメニューは閉じる。
 */
export async function openBarMenu(page: Page, field: string): Promise<void> {
  const d = page.locator(`details[data-pkc-field="${field}"]`).first();
  if ((await d.getAttribute('open')) !== null) return;
  await clickReal(page, d.locator('> summary'));
  await expect(d, `${field} のメニューが開かない`).toHaveAttribute('open', '');
}

/**
 * 🔴 **根(何も選んでいないとき)の「その他 ▾」を実マウスで開き、一覧を返す**(#2001 段 1)。
 * ⚠ 「構成をコピー」「整理案を適用」はここから押す(画面に出ているのは「書き出す ▾」「バックアップ」「その他 ▾」だけ)。
 */
export async function openCollectionMore(page: Page): Promise<Locator> {
  await clickReal(page, '[data-pkc-region="inspector"] [data-pkc-action="open-collection-more"]');
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '根の「その他 ▾」を押しても一覧が出ない').toBeVisible();
  return menu;
}

/** 「書き出す ▾」を実マウスで開き、一覧(右クリックと同じ器)を返す。 */
export async function openExportMenu(page: Page, kind: 'entry' | 'collection' = 'entry'): Promise<Locator> {
  // 🔴 ノート 1 件の「書き出す ▾」は「その他 ▾」の中(#1982 段 1)── 開いて項目を押すと 2 枚目の一覧が出る
  if (kind === 'entry') {
    await openInspectorMore(page);
    await clickReal(page, '[data-pkc-region="context-menu"] [data-pkc-action="open-export-menu"]');
  } else {
    await clickReal(page, '[data-pkc-region="inspector"] [data-pkc-action="open-collection-export-menu"]');
  }
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, '「書き出す ▾」を押しても一覧が出ない').toBeVisible();
  return menu;
}

/**
 * 🔴 **画面に出たままの音・動画の器が差している URL を返した回を数える**(2026-11-21)。
 *
 * ⚠ 全量 smoke で `console.error: Failed to load resource: net::ERR_FILE_NOT_FOUND @ blob:…` が
 *   約 400ms おきに出て 1 度落ちた ── `<audio>` が読み込みの途中で URL を返されると、死んだ URL を
 *   読み直し続ける。ただし**読み直しが出るかは読み込みの速さ次第**(負荷のある箱でだけ出る)なので、
 *   `collectPageErrors` だけでは 1 回の緑が何も言わない。
 * 🔑 だから**読み直しの症状ではなく、原因の順序を数える** ── `URL.revokeObjectURL` を呼んだ瞬間に、
 *   その URL を `src` に持つ `<audio>` / `<video>` が残っていれば 1 件(負荷に関わらず毎回出る)。
 * 🔴 **画面から外れた器も数える**(着地前レビュー)── 読み直すのは**外れたのに読み込み中の器**でもあるので、
 *   `document.querySelectorAll` だけだと画面から外れた後に返す道(`AssetLends.prune`)を見逃す。
 *   `document.createElement` で作られた器を弱い参照で憶えておき、外れていても数える(印 `detached`)。
 *   直す前の実測: この spec の 1 本目で 14 件(本文の再生機・添付の下見・録ったものの面)。
 * ⚠ `<img>` は数えない(読み直さない)。⚠ 数えるだけで、`revokeObjectURL` の振る舞いは変えない。
 * ⚠ 置き場は**node 側の配列**(読み直しを跨いでも消えない)── 合図は `console.warn`(`collectPageErrors` は warn を数えない)。
 */
export function watchRevokedMedia(page: Page): string[] {
  const hits: string[] = [];
  const MARK = 'PKC-SMOKE-REVOKE-LIVE-MEDIA ';
  page.on('console', (msg) => {
    if (msg.type() === 'warning' && msg.text().startsWith(MARK)) hits.push(msg.text().slice(MARK.length));
  });
  void page.addInitScript((mark: string) => {
    const made: WeakRef<HTMLMediaElement>[] = [];
    const create = Document.prototype.createElement;
    Document.prototype.createElement = function (this: Document, ...args: Parameters<Document['createElement']>) {
      const el = create.apply(this, args) as HTMLElement;
      if (el instanceof HTMLMediaElement) made.push(new WeakRef(el));
      return el;
    } as Document['createElement'];
    const orig = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (u: string): void => {
      const all = new Set<HTMLMediaElement>(document.querySelectorAll<HTMLMediaElement>('audio, video'));
      for (const r of made) {
        const el = r.deref();
        if (el !== undefined) all.add(el);
      }
      const holders = [...all]
        .filter((e) => e.getAttribute('src') === u)
        .map(
          (e) =>
            `${e.tagName.toLowerCase()}[data-pkc-field=${e.getAttribute('data-pkc-field') ?? ''}]${e.isConnected ? '' : ' detached'}`,
        );
      if (holders.length > 0) {
        const at = (new Error().stack ?? '').split('\n').slice(2, 5).map((l) => l.trim()).join(' < ');
        console.warn(`${mark}${holders.join(',')} ${at}`);
      }
      orig(u);
    };
  }, MARK);
  return hits;
}

/**
 * 🔴 **画素を読む**(neon-glow から共通化。2026-11-24)。clip の画素(RGB を 1 画素 3 要素で平らに並べた列)を、
 * 実ブラウザの canvas で読む(スクリーンショット → `Image.decode` → `getImageData`)。
 * ⚠ DPR 2 では clip の 1 CSS px = 2×2 画素 ── 画素の数を CSS px と取り違えない。
 * 観測点は「描いた結果」なので、`mask-composite` など描いて初めて分かる物の検査に使う。
 */
export async function pixels(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<number[]> {
  const png = await page.screenshot({ clip });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const cv = document.createElement('canvas');
    cv.width = img.width;
    cv.height = img.height;
    const g = cv.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    const out: number[] = [];
    for (let i = 0; i < d.length; i += 4) out.push(d[i]!, d[i + 1]!, d[i + 2]!);
    return out;
  }, png.toString('base64'));
}
/** 2 つの画素列(`pixels` の戻り)の「違う画素の数」(1 チャンネルでも 24 以上違えば違うと数える)。 */
export const changed = (a: number[], b: number[]): number => {
  let n = 0;
  for (let i = 0; i < a.length; i += 3) {
    if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) >= 24) n += 1;
  }
  return n;
};

/** iPhone の縁(セーフエリア)の 4 辺(px)。 */
export type SafeArea = { top: number; right: number; bottom: number; left: number };

/**
 * 🔴 **iPhone 相当のセーフエリアを差し込む**(#2136)。
 * ⚠ Chromium は `env(safe-area-inset-*)` を外から決められないので、`app.css` が値を受ける
 *   `--pkc-safe-*`(上は `--pkc-safe-top-edge`。正本は `:root` の 1 か所)を `html` の style で上書きする。`null` で外す(縁の無い端末)。
 */
export async function setSafeArea(page: Page, s: SafeArea | null): Promise<void> {
  await page.evaluate((v) => {
    const st = document.documentElement.style;
    for (const k of ['top', 'right', 'bottom', 'left'] as const) {
      // 🔑 上は縁の値 `--pkc-safe-top-edge` へ差し込む(#2141)── `--pkc-safe-top` はそこへ iOS の PWA の逃げ幅を足した値なので、
      //   直に上書きすると逃げ幅の規則(`:root[data-pkc-ios-pwa-top-pad]`)を測れない
      const name = k === 'top' ? '--pkc-safe-top-edge' : `--pkc-safe-${k}`;
      if (v === null) st.removeProperty(name);
      else st.setProperty(name, `${v[k]}px`);
    }
  }, s);
  // 2 コマ待つ(組み直しと、寸法を測る側の ResizeObserver の後)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/**
 * 🔴 **縁の内側に収まっているかを測って assert する**(#2136)。
 * `want` に挙げた区画は**画面に出ていること**まで見る(出ていない = 測っていない、の空振りを落とす)。
 * 見るもの: 各区画の 4 辺がセーフエリアの内側 / ページ全体の横・縦のはみ出し 0。
 */
export async function expectInsideSafeArea(page: Page, s: SafeArea, want: readonly string[], label: string): Promise<void> {
  const m = await page.evaluate((names: readonly string[]) => {
    const rects: Record<string, { top: number; right: number; bottom: number; left: number } | null> = {};
    for (const n of names) {
      // 🔑 同名の区画が隠れた面にも在る(スマホは 3 面を重ねる)── 見えている物だけを採る
      const el = [...document.querySelectorAll(`[data-pkc-region="${n}"]`)].find((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true });
      });
      const r = el?.getBoundingClientRect();
      rects[n] = r ? { top: r.top, right: r.right, bottom: r.bottom, left: r.left } : null;
    }
    const se = document.scrollingElement!;
    return {
      rects,
      vw: window.innerWidth,
      vh: window.innerHeight,
      sw: se.scrollWidth,
      sh: se.scrollHeight,
    };
  }, want);
  for (const n of want) {
    const r = m.rects[n];
    expect(r, `${label}: ${n} が画面に出ていない(測れない = 空振り)`).not.toBeNull();
    expect(r!.top, `${label}: ${n} の上端が上の縁(${s.top}px)に被っている`).toBeGreaterThanOrEqual(s.top - 0.5);
    expect(r!.bottom, `${label}: ${n} の下端が下の縁(${s.bottom}px)に被っている`).toBeLessThanOrEqual(m.vh - s.bottom + 0.5);
    expect(r!.left, `${label}: ${n} の左端が左の縁(${s.left}px)に被っている`).toBeGreaterThanOrEqual(s.left - 0.5);
    expect(r!.right, `${label}: ${n} の右端が右の縁(${s.right}px)に被っている`).toBeLessThanOrEqual(m.vw - s.right + 0.5);
  }
  expect(m.sw, `${label}: ページが横にはみ出した`).toBeLessThanOrEqual(m.vw);
  expect(m.sh, `${label}: ページが縦にはみ出した`).toBeLessThanOrEqual(m.vh);
}

/**
 * 🔴 **縁の無い端末では 1px も動かない**(#2136 の対照群)── shell が画面ちょうどに敷かれ、root の余白が 0。
 */
export async function expectNoSafeAreaShift(page: Page, label: string): Promise<void> {
  const m = await page.evaluate(() => {
    const shell = document.querySelector('[data-pkc-region="shell"]')!.getBoundingClientRect();
    const root = getComputedStyle(document.querySelector('[data-pkc-slot="root"]')!);
    return {
      shell: [shell.left, shell.top, shell.width, shell.height],
      view: [0, 0, window.innerWidth, window.innerHeight],
      pad: [root.paddingTop, root.paddingRight, root.paddingBottom, root.paddingLeft],
      iosPad: document.documentElement.hasAttribute('data-pkc-ios-pwa-top-pad'),
    };
  });
  expect(m.pad, `${label}: 縁の無い端末で root に余白が付いた`).toEqual(['0px', '0px', '0px', '0px']);
  // 🔴 #2141 の iOS の PWA の印も無い(Safari のタブ・PC・タブレット・Android では逃げ幅を足さない)
  expect(m.iosPad, `${label}: iOS の PWA でないのに上端の逃げ幅の印が付いた`).toBe(false);
  expect(m.shell, `${label}: 縁の無い端末で版面が画面からずれた`).toEqual(m.view);
  // 🔴 #2141 の上端の板も、縁の無い端末では高さ 0(何も描かない)
  await expectTopPlate(page, { top: 0, right: 0, bottom: 0, left: 0 }, [], label);
}

/**
 * 🔴 **上端のセーフエリアの固定の不透明な板**(#2141。`app.css` の `body::before`)を測って assert する。
 * iOS 26 以降のホーム画面の PWA は、上端 4px 以内・幅 80% 以上・高さ 6px 以上・不透明な `position: fixed` の要素が無いと
 * 最上段のタブ行に縁のぼかしを掛ける。ここでは:
 *   ① 板が `position: fixed` / `top: 0` / 高さ = 上の縁 / 幅 ≥ 画面の 80% / 地の色(`html` の `--bg`)と同じ不透明な色 / `pointer-events: none`
 *   ② `under` に挙げた区画の真ん中を押すと、板が当たり判定を持っても区画自身に当たる(板と重ならない)
 *   ③ ライトボックスとメニューは板より上に描かれる(板に当たり判定を一時的に持たせ、上端に置いた見本で確かめる)
 * ⚠ `s.top === 0`(縁の無い端末)では高さ 0 だけを見る。
 */
export async function expectTopPlate(page: Page, s: SafeArea, under: readonly string[], label: string): Promise<void> {
  const m = await page.evaluate(
    ({ names, top }) => {
      const cs = getComputedStyle(document.body, '::before');
      const bg = getComputedStyle(document.documentElement).backgroundColor;
      const plate = {
        content: cs.content,
        position: cs.position,
        top: cs.top,
        left: cs.left,
        height: parseFloat(cs.height),
        width: parseFloat(cs.width),
        bg: cs.backgroundColor,
        pe: cs.pointerEvents,
      };
      if (top === 0) return { plate, bg, vw: window.innerWidth, hits: {}, over: {} };
      // 板に当たり判定を一時的に持たせる(当たると `body` が返る)
      const probe = document.createElement('style');
      probe.textContent = 'body::before{pointer-events:auto !important}';
      document.head.append(probe);
      const hits: Record<string, string> = {};
      for (const n of names) {
        const el = [...document.querySelectorAll(`[data-pkc-region="${n}"]`)].find((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && e.checkVisibility({ visibilityProperty: true });
        });
        if (!el) {
          hits[n] = '(出ていない)';
          continue;
        }
        const r = el.getBoundingClientRect();
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 8));
        hits[n] = at === document.body ? 'body(板)' : el.contains(at) ? 'self' : (at?.tagName ?? 'null');
      }
      // 上端に置く見本: ライトボックス(body の直下)とメニュー(root の直下)
      const y = top / 2;
      const over: Record<string, boolean> = {};
      const lb = document.createElement('div');
      lb.className = 'pkc-lightbox-overlay';
      document.body.append(lb);
      over.lightbox = lb.contains(document.elementFromPoint(window.innerWidth / 2, y));
      lb.remove();
      const menu = document.createElement('div');
      menu.setAttribute('data-pkc-region', 'context-menu');
      // ⚠ 高さは上の縁以上(#2141 の iOS の PWA は 97px ── 40px 固定だと縁の真ん中が見本の外になり空振る)
      menu.style.cssText = `position:fixed;top:0;left:0;width:120px;height:${Math.max(40, top)}px;`;
      document.querySelector('[data-pkc-slot="root"]')!.append(menu);
      over.menu = document.elementFromPoint(20, y) === menu;
      menu.remove();
      probe.remove();
      return { plate, bg, vw: window.innerWidth, hits, over };
    },
    { names: under, top: s.top },
  );
  expect(m.plate.content, `${label}: 上端の板が無い`).not.toBe('none');
  expect(m.plate.height, `${label}: 上端の板の高さが上の縁と違う`).toBeCloseTo(s.top, 1);
  if (s.top === 0) return;
  expect(m.plate.position, `${label}: 上端の板が固定でない`).toBe('fixed');
  expect([m.plate.top, m.plate.left], `${label}: 上端の板が左上の角に無い`).toEqual(['0px', '0px']);
  expect(m.plate.width, `${label}: 上端の板の幅が画面の 80% に届かない`).toBeGreaterThanOrEqual(m.vw * 0.8);
  expect(m.plate.bg, `${label}: 上端の板の色が地の色と違う`).toBe(m.bg);
  expect(m.plate.bg, `${label}: 上端の板が透けている`).toMatch(/^rgb\(/);
  expect(m.plate.pe, `${label}: 上端の板がタップを奪う`).toBe('none');
  for (const n of under) expect(m.hits[n], `${label}: ${n} が上端の板と重なる`).toBe('self');
  expect(m.over, `${label}: ライトボックス・メニューが上端の板の下に隠れる`).toEqual({ lightbox: true, menu: true });
}

/** `expectReadChrome` が読んだ値(呼び側が追加で見るための返り値)。 */
export interface ReadChrome {
  readonly layout: string;
  /** 上部のバー(スマホ・タブレット)の高さ。出ていなければ 0。 */
  readonly bandH: number;
  /** 本文の上のバーの高さ(PC の 1 段 / スマホの日付の段)。出ていなければ 0。 */
  readonly slotH: number;
  readonly gap: number;
  readonly total: number;
  readonly barIn: string;
  readonly navIn: string;
  /** 閲覧のバーに見えている押し所(`data-pkc-action`。並び順)。 */
  readonly barActions: readonly string[];
  readonly navNames: readonly string[];
  readonly navTitles: number;
  readonly right: number;
  /** 重なっている押し所の組(名前と左右の位置)。 */
  readonly overlap: readonly string[];
  readonly small: readonly string[];
  readonly unnamed: readonly string[];
  readonly iconOnly: number;
  readonly vw: number;
  readonly sw: number;
  /** 見えている同期の入口(通常の LED)の数。 */
  readonly syncShown: number;
  /** 見えているメッセージの入口の数。 */
  readonly messagesShown: number;
}

/**
 * 🔴 **本文の上の操作のバー(上部クローム)が、その幅の上限に収まっていること**(#2177 段 0。
 *   正本 `docs/development/ui-toolbar-menu-standard-2026-12.md` §4)。5 つの幅(1920 / 1280 / 950 / 720 / 390)で呼ぶ。
 *
 * | 幅 | 通常のノート | 日付ノート |
 * |---|---|---|
 * | PC(1101px〜) | 本文の上のバー 1 段(44px 以下) | 同じ 1 段の中に日付の操作 |
 * | タブレット(721〜1100px) | 上部のバー 1 段(44px 以下)。本文の上は無し | 同じ 1 段の中に日付の操作 |
 * | スマホ(〜720px) | 上部のバー 1 段(44px 以下)。本文の上は無し | 上部のバー + すぐ下の日付の段(36px 以下)。合計 80px 以下 |
 *
 * 共通: 横のスクロールが生まれない / 押す所が重ならず画面の外へ出ない / アイコンだけのボタンは名前(`aria-label`)と
 *   説明(`title`)を持つ。スマホは押す所が 36px 以上。
 * ⚠ 上限だけでは「バーが消えた」を通す ── 下限(20px を超える)と、アイコンだけのボタンを 1 つ以上見たこともあわせて見る。
 * ⚠ 幅の境(720 / 1100)はここでは版面の印(`data-pkc-layout`)の期待値を決めるのにだけ使う。置き場所は実測で読む。
 */
export async function expectReadChrome(page: Page, width: number, kind: 'note' | 'day'): Promise<ReadChrome> {
  const fit = await page.evaluate((): ReadChrome => {
    const shown = (e: Element | null): e is HTMLElement => {
      if (!(e instanceof HTMLElement)) return false;
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
    };
    const band = document.querySelector<HTMLElement>('[data-pkc-region="phone-bar"]');
    const slot = document.querySelector<HTMLElement>('[data-pkc-split-main] [data-pkc-field="detail-bar-slot"]');
    const bar = document.querySelector<HTMLElement>('[data-pkc-field="detail-toolbar"][data-pkc-bar="read"]');
    const nav = document.querySelector<HTMLElement>('[data-pkc-field="detail-day-nav"]');
    const bandR = shown(band) ? band.getBoundingClientRect() : null;
    const slotR = shown(slot) ? slot.getBoundingClientRect() : null;
    const buttons = [band, slot]
      .filter(shown)
      .flatMap((box) => Array.from(box.querySelectorAll<HTMLElement>('button')))
      .filter(shown);
    const rects = buttons.map((b) => b.getBoundingClientRect());
    const navButtons = shown(nav) ? Array.from(nav.querySelectorAll<HTMLElement>('button')).filter(shown) : [];
    // ⚠ ポインタが乗っている 1 つは、説明を自前のツールチップへ渡している(`title` を `data-pkc-tip-title` へ退避する)── 両方を読む
    const tip = (b: HTMLElement): string => b.getAttribute('data-pkc-tip-title') ?? b.getAttribute('title') ?? '';
    const name = (b: HTMLElement): string =>
      b.getAttribute('data-pkc-action') ?? b.getAttribute('data-pkc-field') ?? (b.className === '' ? '?' : b.className);
    const box = (r: DOMRect): string => `${String(Math.round(r.left))}-${String(Math.round(r.right))}`;
    const overlap = rects.flatMap((a, i) =>
      rects
        .map((b, j) => ({ b, j }))
        .filter(({ b, j }) => j > i && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)
        .map(({ b, j }) => `${name(buttons[i]!)}(${box(a)}) × ${name(buttons[j]!)}(${box(b)})`),
    );
    return {
      layout: document.querySelector('[data-pkc-region="shell"]')?.getAttribute('data-pkc-layout') ?? 'pc',
      bandH: bandR?.height ?? 0,
      slotH: slotR?.height ?? 0,
      gap: bandR !== null && slotR !== null ? Math.abs(slotR.top - bandR.bottom) : 0,
      total: (bandR?.height ?? 0) + (slotR?.height ?? 0),
      barIn: !shown(bar) ? '' : bar.closest('[data-pkc-region="phone-bar"]') !== null ? 'band' : 'slot',
      navIn: !shown(nav) ? '' : bar !== null && bar.contains(nav) ? 'bar' : 'strip',
      barActions: !shown(bar)
        ? []
        : Array.from(bar.querySelectorAll<HTMLElement>(':scope > [data-pkc-action]'))
            .filter(shown)
            .map((b) => b.getAttribute('data-pkc-action') ?? ''),
      navNames: navButtons.map((b) => b.getAttribute('aria-label') ?? ''),
      navTitles: navButtons.filter((b) => tip(b) !== '').length,
      right: Math.max(0, ...rects.map((r) => r.right)),
      overlap,
      small: buttons
        .map((b, i) => `${name(b)} ${String(Math.round(rects[i]!.width))}x${String(Math.round(rects[i]!.height))}`)
        .filter((_, i) => rects[i]!.width < 36 || rects[i]!.height < 36),
      unnamed: buttons
        .filter((b) => b.hasAttribute('data-pkc-icon-only'))
        .filter((b) => (b.getAttribute('aria-label') ?? '') === '' || tip(b) === '')
        .map(name),
      iconOnly: buttons.filter((b) => b.hasAttribute('data-pkc-icon-only')).length,
      vw: innerWidth,
      sw: document.documentElement.scrollWidth,
      syncShown: Array.from(document.querySelectorAll('[data-pkc-field="sync-indicator"][data-pkc-action="toggle-sync-popover"]')).filter(shown).length,
      messagesShown: Array.from(document.querySelectorAll('[data-pkc-action="toggle-message-popover"]')).filter(shown).length,
    };
  });
  const at = `${String(width)}px`;
  const day = kind === 'day';
  expect(fit.unnamed, `${at}: アイコンだけのボタンに名前か説明が無い`).toEqual([]);
  expect(fit.iconOnly, `${at}: アイコンだけのボタンを 1 つも見ていない`).toBeGreaterThanOrEqual(1);
  expect(fit.right, `${at}: 押す所が右へはみ出す`).toBeLessThanOrEqual(fit.vw);
  expect(fit.overlap, `${at}: 押す所が重なる`).toEqual([]);
  expect(fit.sw, `${at}: 横のスクロールが生まれた`).toBeLessThanOrEqual(fit.vw);
  expect(fit.barActions[0], `${at}: 閲覧のバーの先頭が「編集」でない`).toBe('start-edit');
  // 🔴 同期・メッセージの入口は、どの幅でも見えているのが 1 つずつ(PC・タブレット = 左のバーの最下段 / スマホ = 上部のバー)。
  //   ⚠ タブレットは左のバーと上部のバーの両方に出ていた(同じ物が 1 画面に 2 つ。#2177 段 0 で上部のバー側を出さない形にした)
  expect(fit.syncShown, `${at}: 見えている同期の入口が 1 つでない`).toBe(1);
  expect(fit.messagesShown, `${at}: 見えているメッセージの入口が 1 つでない`).toBe(1);
  if (day) {
    expect(fit.navNames, `${at}: 日付ノートの操作 4 つがアイコンで出ていない`).toEqual([
      '前の日',
      '次の日',
      '前の日の未完了を引き継ぐ',
      'タスクセットを展開',
    ]);
    expect(fit.navTitles, `${at}: 日付ノートの操作に説明(title)が無い`).toBe(4);
  } else {
    expect(fit.navIn, `${at}: 日付でないノートに日付の操作が出ている`).toBe('');
  }
  if (width > 1100) {
    expect([fit.layout, fit.barIn, fit.navIn], `${at}: 本文の上の 1 段に並んでいない`).toEqual(['pc', 'slot', day ? 'bar' : '']);
    expect(fit.bandH, `${at}: PC の幅で上部のバーが出ている`).toBe(0);
    expect(fit.slotH, `${at}: 本文の上のバーが出ていない`).toBeGreaterThan(20);
    expect(fit.slotH, `${at}: 本文の上のバーが 44px を超えた(2 段になった)`).toBeLessThanOrEqual(44);
  } else if (width > 720) {
    expect([fit.layout, fit.barIn, fit.navIn], `${at}: 上部のバーの 1 段に並んでいない`).toEqual(['tablet', 'band', day ? 'bar' : '']);
    expect(fit.bandH, `${at}: 上部のバーが出ていない`).toBeGreaterThan(20);
    expect(fit.bandH, `${at}: 上部のバーが 44px を超えた`).toBeLessThanOrEqual(44);
    expect(fit.slotH, `${at}: 本文の上に 2 段目が出た`).toBe(0);
  } else {
    expect([fit.layout, fit.barIn, fit.navIn], `${at}: 上部のバー(+ 日付の段)になっていない`).toEqual(['phone', 'band', day ? 'strip' : '']);
    expect(fit.bandH, `${at}: 上部のバーが出ていない`).toBeGreaterThan(20);
    expect(fit.bandH, `${at}: 上部のバーが 44px を超えた`).toBeLessThanOrEqual(44);
    if (day) {
      expect(fit.slotH, `${at}: 日付の段が出ていない`).toBeGreaterThan(20);
      expect(fit.slotH, `${at}: 日付の段が 36px を超えた`).toBeLessThanOrEqual(36);
      expect(fit.gap, `${at}: 日付の段が上部のバーのすぐ下に付いていない`).toBeLessThanOrEqual(1);
    } else {
      expect(fit.slotH, `${at}: 通常のノートで本文の上に 2 段目が出た`).toBe(0);
    }
    expect(fit.total, `${at}: 上部の操作が合計 ${day ? '80' : '44'}px を超えた`).toBeLessThanOrEqual(day ? 80 : 44);
    expect(fit.small, `${at}: 指で押す所が 36px に足りない`).toEqual([]);
  }
  return fit;
}

/**
 * 🔴 **編集の「保存」/「×(編集をやめる)」を幅によらず指す**(#2177 段 1)。
 * パソコン幅では本文の上(`detail` の中)、タブレット・スマホ幅では上部のバー(`phone-bar`)に入る ── どちらか一方にだけ在る。
 */
export const EDIT_SAVE = '[data-pkc-region="detail"] [data-pkc-action="commit-edit"], [data-pkc-region="phone-bar"] [data-pkc-action="commit-edit"]';
export const EDIT_CANCEL = '[data-pkc-region="detail"] [data-pkc-action="cancel-edit"], [data-pkc-region="phone-bar"] [data-pkc-action="cancel-edit"]';

/** `expectEditChrome` が測った値(失敗の文言と、呼び側の追加の確かめに使う)。 */
export interface EditChrome {
  readonly layout: string;
  /** 編集の操作のバーの置き場所(`band` = 上部のバー / `detail` = 本文の器)。 */
  readonly editIn: string;
  readonly bandH: number;
  readonly barH: number;
  readonly fmtH: number;
  /** 書式バーの上端 − 編集の操作のバーの下端(PC で縦に重なっていないか)。 */
  readonly stackGap: number;
  /** 編集の操作のバーの、見えている押す所の並び。 */
  readonly barActions: readonly string[];
  /** 「保存」の見えている字(隠れていれば空)。 */
  readonly saveText: string;
  /** 書式バーのボタンの上端の種類の数(1 = 1 段)。 */
  readonly fmtRows: number;
  /** 「その他」へ回した書式バーの項目の数。 */
  readonly tucked: number;
  readonly right: number;
  readonly overlap: readonly string[];
  readonly small: readonly string[];
  readonly unnamed: readonly string[];
  readonly iconOnly: number;
  readonly vw: number;
  readonly sw: number;
}

/**
 * 🔴 **編集画面の操作のバーと書式バーが、その幅の上限に収まっていること**(#2177 段 1。
 *   正本 `docs/development/ui-toolbar-menu-standard-2026-12.md` §4.1)。`expectReadChrome` の対。5 つの幅で呼ぶ。
 *
 * | 幅 | 編集の操作のバー | 書式バー |
 * |---|---|---|
 * | PC(1101px〜) | 題名の欄の下に 1 段(44px 以下) | その下に 1 段(40px 以下)。合計 84px 以下 |
 * | タブレット・スマホ(〜1100px) | 上部のバーの中(上部のバー 44px 以下) | 本文の器の上に 1 段(40px 以下)。合計 84px 以下 |
 *
 * 共通: 「保存」の 2 字がどの幅でも見えている / 書式バーは 1 段(折り返さない)/ 横のスクロールが生まれない /
 *   押す所が重ならず画面の外へ出ない / アイコンだけのボタンは名前(`aria-label`)と説明(`title`)を持つ。スマホは押す所が 36px 以上。
 * ⚠ 上限だけでは「バーが消えた」を通す ── 下限(20px を超える)と、アイコンだけのボタンを 1 つ以上見たこともあわせて見る。
 */
export async function expectEditChrome(page: Page, width: number): Promise<EditChrome> {
  // ⚠ 書式バーの「その他」への回し込みは ResizeObserver の後(次のコマ)── 2 コマ待ってから測る
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const fit = await page.evaluate((): EditChrome => {
    const shown = (e: Element | null): e is HTMLElement => {
      if (!(e instanceof HTMLElement)) return false;
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
    };
    const band = document.querySelector<HTMLElement>('[data-pkc-region="phone-bar"]');
    const bar = document.querySelector<HTMLElement>('[data-pkc-field="detail-toolbar"][data-pkc-bar="edit"]');
    const fmt = document.querySelector<HTMLElement>('[data-pkc-split-main] [data-pkc-region="format-bar"]');
    const bandR = shown(band) ? band.getBoundingClientRect() : null;
    const barR = shown(bar) ? bar.getBoundingClientRect() : null;
    const fmtR = shown(fmt) ? fmt.getBoundingClientRect() : null;
    const barButtons = shown(bar) ? Array.from(bar.querySelectorAll<HTMLElement>('button')).filter(shown) : [];
    const fmtButtons = shown(fmt) ? Array.from(fmt.querySelectorAll<HTMLElement>('button')).filter(shown) : [];
    // ⚠ 上部のバーに入ったときは、同じバーの戻る・情報などとも重ならないこと(上部のバーのほかのボタンも数える)
    const bandButtons = shown(band)
      ? Array.from(band.querySelectorAll<HTMLElement>('button')).filter((b) => shown(b) && !(bar?.contains(b) ?? false))
      : [];
    const buttons = [...bandButtons, ...barButtons, ...fmtButtons];
    const rects = buttons.map((b) => b.getBoundingClientRect());
    const tip = (b: HTMLElement): string => b.getAttribute('data-pkc-tip-title') ?? b.getAttribute('title') ?? '';
    const name = (b: HTMLElement): string =>
      b.getAttribute('data-pkc-bar-item') ?? b.getAttribute('data-pkc-action') ?? b.getAttribute('data-pkc-field') ?? '?';
    const box = (r: DOMRect): string => `${String(Math.round(r.left))}-${String(Math.round(r.right))}`;
    const overlap = rects.flatMap((a, i) =>
      rects
        .map((b, j) => ({ b, j }))
        .filter(({ b, j }) => j > i && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)
        .map(({ b, j }) => `${name(buttons[i]!)}(${box(a)}) × ${name(buttons[j]!)}(${box(b)})`),
    );
    const save = barButtons.find((b) => b.getAttribute('data-pkc-action') === 'commit-edit') ?? null;
    const saveLabel = save?.querySelector<HTMLElement>('[data-pkc-field="label"]') ?? null;
    const saveText =
      saveLabel !== null && shown(saveLabel) && saveLabel.getBoundingClientRect().right <= save!.getBoundingClientRect().right + 0.5
        ? (saveLabel.textContent ?? '')
        : '';
    return {
      layout: document.querySelector('[data-pkc-region="shell"]')?.getAttribute('data-pkc-layout') ?? 'pc',
      editIn: !shown(bar) ? '' : bar.closest('[data-pkc-region="phone-bar"]') !== null ? 'band' : 'detail',
      bandH: bandR?.height ?? 0,
      barH: barR?.height ?? 0,
      fmtH: fmtR?.height ?? 0,
      stackGap: barR !== null && fmtR !== null ? fmtR.top - barR.bottom : 0,
      barActions: barButtons.map((b) => b.getAttribute('data-pkc-action') ?? b.getAttribute('data-pkc-field') ?? ''),
      saveText,
      fmtRows: new Set(fmtButtons.map((b) => Math.round(b.getBoundingClientRect().top / 4))).size,
      tucked: shown(fmt) ? fmt.querySelectorAll('[data-pkc-bar-item][data-pkc-overflow]').length : 0,
      right: Math.max(0, ...rects.map((r) => r.right)),
      overlap,
      small: buttons
        .map((b, i) => `${name(b)} ${String(Math.round(rects[i]!.width))}x${String(Math.round(rects[i]!.height))}`)
        .filter((_, i) => rects[i]!.width < 36 || rects[i]!.height < 36),
      unnamed: buttons
        .filter((b) => b.hasAttribute('data-pkc-icon-only'))
        .filter((b) => (b.getAttribute('aria-label') ?? '') === '' || tip(b) === '')
        .map(name),
      iconOnly: buttons.filter((b) => b.hasAttribute('data-pkc-icon-only')).length,
      vw: innerWidth,
      sw: document.documentElement.scrollWidth,
    };
  });
  const at = `${String(width)}px`;
  expect(fit.saveText, `${at}: 「保存」の字が見えていない(どの幅でも字を落とさない)`).toBe('保存');
  expect(fit.barActions.slice(0, 2), `${at}: 編集の操作のバーの先頭が 保存 / やめる でない`).toEqual(['commit-edit', 'cancel-edit']);
  expect(fit.unnamed, `${at}: アイコンだけのボタンに名前か説明が無い`).toEqual([]);
  expect(fit.iconOnly, `${at}: アイコンだけのボタンを見ていない(書式バーが空?)`).toBeGreaterThanOrEqual(6);
  expect(fit.right, `${at}: 押す所が右へはみ出す`).toBeLessThanOrEqual(fit.vw);
  expect(fit.overlap, `${at}: 押す所が重なる`).toEqual([]);
  expect(fit.sw, `${at}: 横のスクロールが生まれた`).toBeLessThanOrEqual(fit.vw);
  expect(fit.fmtRows, `${at}: 書式バーが折り返した(1 段でない)`).toBe(1);
  expect(fit.fmtH, `${at}: 書式バーが出ていない`).toBeGreaterThan(20);
  expect(fit.fmtH, `${at}: 書式バーが 40px を超えた`).toBeLessThanOrEqual(40);
  if (width > 1100) {
    expect([fit.layout, fit.editIn], `${at}: 編集の操作のバーが本文の器(題名の下)に無い`).toEqual(['pc', 'detail']);
    expect(fit.bandH, `${at}: PC の幅で上部のバーが出ている`).toBe(0);
    expect(fit.barH, `${at}: 編集の操作のバーが出ていない`).toBeGreaterThan(20);
    expect(fit.barH, `${at}: 編集の操作のバーが 44px を超えた(2 段になった)`).toBeLessThanOrEqual(44);
    expect(fit.stackGap, `${at}: 書式バーが編集の操作のバーに重なった`).toBeGreaterThanOrEqual(-0.5);
    expect(fit.barH + fit.fmtH, `${at}: 編集の操作のバーと書式バーが合計 84px を超えた`).toBeLessThanOrEqual(84);
  } else {
    expect([fit.layout, fit.editIn], `${at}: 編集の操作のバーが上部のバーに無い`).toEqual([width > 720 ? 'tablet' : 'phone', 'band']);
    expect(fit.bandH, `${at}: 上部のバーが出ていない`).toBeGreaterThan(20);
    expect(fit.bandH, `${at}: 上部のバーが 44px を超えた`).toBeLessThanOrEqual(44);
    expect(fit.bandH + fit.fmtH, `${at}: 上部のバーと書式バーが合計 84px を超えた`).toBeLessThanOrEqual(84);
    if (width <= 720) expect(fit.small, `${at}: 指で押す所が 36px に足りない`).toEqual([]);
  }
  return fit;
}

/**
 * 🔴 **標準のバーの「⋯」(その他)を実マウスで開き、名前の項目を押す**(#2177 段 2)。
 * ⚠ 入り切らずに引っ込めた物は、元のボタンを直に押さずにここを通す(user と同じ動線。一覧の項目 = 元のボタンを押す)。
 * @param bar バーの選択子
 * @param name 項目の名前(元のボタンの名前。`aria-label` か字)
 */
export async function clickStdBarMoreItem(page: Page, bar: string, name: string): Promise<void> {
  await clickReal(page, `${bar} [data-pkc-action="open-bar-more"]`);
  const menu = page.locator('[data-pkc-region="context-menu"]');
  await expect(menu, `${bar} の「⋯」を押しても一覧が出ない`).toBeVisible();
  const item = menu.locator('[data-pkc-action="click-bar-item"]').filter({ hasText: name }).first();
  await expect(item, `「${name}」が「⋯」の一覧に無い`).toBeVisible();
  await clickReal(page, item);
}

/**
 * 🔴 **標準のバーのボタンを、user と同じ道で押す**(#2177 段 2)── 出ていれば直に押し、「⋯」へ回っていれば
 *   「⋯」の一覧から同じ名前の項目を押す。⚠ どちらでも無い(描かれていない)は落とす。
 * @param bar バーの選択子(「⋯」を探す範囲)
 * @param target 押したいボタン
 * @param name 「⋯」の一覧での名前(`data-pkc-menu-label` / 字 / aria-label)
 */
export async function clickStdBarButton(page: Page, bar: string, target: Locator, name: string): Promise<void> {
  await expect(target, `${bar} に「${name}」が無い`).toHaveCount(1);
  const tucked = await target.evaluate((e) => e.closest('[data-pkc-overflow]') !== null);
  if (!tucked) {
    await clickReal(page, target);
    return;
  }
  await clickStdBarMoreItem(page, bar, name);
}

/**
 * 🔴 **標準のバーの選択欄で選ぶ**(#2177 段 2)── 出ていれば欄で直に選び、「⋯」へ回っていれば
 *   「⋯」の一覧から「欄の名前: 選択肢」の項目を押す(`barMoreProxyItems` の選択欄の項目)。
 */
export async function selectStdBarOption(page: Page, bar: string, select: Locator, label: string): Promise<void> {
  await expect(select, `${bar} に選択欄が無い`).toHaveCount(1);
  const tucked = await select.evaluate((e) => e.closest('[data-pkc-overflow]') !== null);
  if (!tucked) {
    await select.selectOption({ label });
    return;
  }
  const group = (await select.getAttribute('aria-label')) ?? '';
  await clickStdBarMoreItem(page, bar, `${group}: ${label}`);
}

/** 予定表の見せ方の名前(`schedule.ts` の切り替えの字)。 */
const SCHEDULE_MODE_LABEL: Readonly<Record<string, string>> = { list: '一覧', day: '日', week: '週', month: '月', board: 'カンバン' };

/**
 * 🔴 **予定表の見せ方(一覧 / 日 / 週 / 月)を、user と同じ道で押す**(#2177 段 2)。
 * ⚠ 左のタブ(狭い列)とスマホ幅では、見せ方の切り替えは「⋯」の一覧の中(「予定の見せ方: 日」)── 出ていれば直に押す。
 * @param pane 予定表の面の選択子(左のタブ / 中央の面)
 */
export async function clickScheduleMode(page: Page, mode: string, pane = '[data-pkc-browse-pane="schedule"]'): Promise<void> {
  const btn = page.locator(`${pane} [data-pkc-action="schedule-mode"][data-pkc-mode="${mode}"]`).first();
  await expect(btn, `予定表に「${mode}」の見せ方が無い`).toHaveCount(1);
  const tucked = await btn.evaluate((e) => e.closest('[data-pkc-overflow]') !== null);
  if (!tucked) {
    await clickReal(page, btn);
    return;
  }
  await clickStdBarMoreItem(page, `${pane} [data-pkc-field="schedule-toolbar"]`, `予定の見せ方: ${SCHEDULE_MODE_LABEL[mode] ?? mode}`);
}

/** 標準のバーを測る 5 つの幅(#2177 段 2。標準書 §8)── PC 広 / PC / タブレット / スマホの境 / スマホ。 */
export const STD_BAR_WIDTHS = [1920, 1280, 950, 720, 390] as const;

/** 標準のバー 1 本の実測(`expectStdBar` が幅ごとに返す)。 */
export interface StdBarFit {
  /** バーが見えていたか(スマホ幅で一覧の裏へ回る面は見えない) */
  shown: boolean;
  layout: string;
  height: number;
  rows: number;
  overflowX: number;
  outside: string[];
  overlap: string[];
  unnamed: string[];
  small: string[];
  iconOnly: number;
  tucked: number;
  /** 落ちたときの手がかり(子の名前と大きさ・バーの上下の余白) */
  boxes: string;
}

/**
 * 🔴 **標準のバー(`data-pkc-bar-std`)を 5 つの幅で測る**(#2177 段 2。標準書 §2・§5・§8)。
 *
 * 幅ごとに見ること:
 * - 1 段(押す所が縦に重ならない行は 1 つだけ)で、高さ 44px 以下。⚠ 下限(16px を超える)も見る ── 消えたバーを通さない
 * - 横にはみ出さない(バー自身の横スクロール 0・子がバーの右端を越えない)・押す所どうしが重ならない
 * - アイコンだけのボタンは名前(`aria-label`)と説明(`title`)を持つ
 * - スマホ(`data-pkc-layout="phone"`)は押す所が 36px 以上(アイコンだけのボタンは幅も)
 *
 * ⚠ 新しい起動はしない(呼ぶ側の spec が開いた画面の上で、幅だけを替えて測る)。最後に元の大きさへ戻す。
 * ⚠ スマホ幅で面ごと裏へ回るバーは「見えない」と記録して飛ばす ── 1 つの幅も測れなければ落とす(空振り防止)。
 * @param minIconOnly アイコンだけのボタンを、見えた幅のどこかで最低これだけ見る(空振り防止)
 */
export async function expectStdBar(
  page: Page,
  selector: string,
  label: string,
  opts: { widths?: readonly number[]; minIconOnly?: number; settle?: () => Promise<void> } = {},
): Promise<StdBarFit[]> {
  const original = page.viewportSize();
  const fits: StdBarFit[] = [];
  try {
    for (const w of opts.widths ?? STD_BAR_WIDTHS) {
      await page.setViewportSize({ width: w, height: original?.height ?? 820 });
      // 🔑 測り直し(ResizeObserver → 引っ込め)が済むまで 2 コマ待つ
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await opts.settle?.();
      const fit = await page.evaluate((sel): StdBarFit => {
        const shown = (e: Element): e is HTMLElement => {
          if (!(e instanceof HTMLElement)) return false;
          const r = e.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          for (let n: Element | null = e; n !== null; n = n.parentElement) {
            const cs = getComputedStyle(n);
            if (cs.visibility === 'hidden' || cs.display === 'none') return false;
          }
          return true;
        };
        const layout = document.querySelector('[data-pkc-region="shell"]')?.getAttribute('data-pkc-layout') ?? 'pc';
        const bar = [...document.querySelectorAll(sel)].find(shown);
        const empty: StdBarFit = { shown: false, layout, height: 0, rows: 0, overflowX: 0, outside: [], overlap: [], unnamed: [], small: [], iconOnly: 0, tucked: 0, boxes: '' };
        if (bar === undefined) return empty;
        const br = bar.getBoundingClientRect();
        const name = (e: Element): string =>
          e.getAttribute('aria-label') ?? e.getAttribute('data-pkc-action') ?? e.getAttribute('data-pkc-field') ?? (e.textContent ?? '').trim();
        // ⚠ 開いているメニューの中身(バーの中に置かれる浮いた一覧)は数えない
        const inMenu = (e: Element): boolean =>
          e.closest('[role="menu"], [data-pkc-bar-menu-list], [data-pkc-field="canvas-align-menu"]') !== null && e.closest('[role="menu"]') !== bar;
        // ⚠ 器だけの子(`display: contents`)は中身を並びの 1 つずつとして数える(一覧の選択操作の行)
        const flat = (els: Element[]): Element[] =>
          els.flatMap((c) => (getComputedStyle(c).display === 'contents' ? flat([...c.children]) : [c]));
        const kids = flat([...bar.children]).filter((c) => shown(c) && getComputedStyle(c).position !== 'absolute' && !inMenu(c));
        const rects = kids.map((c) => c.getBoundingClientRect());
        // 行 = 縦に重なる物の塊(高さの違う物が並んでも 1 行と数える)
        const spans = rects.map((r) => [r.top, r.bottom] as const).sort((a, b) => a[0] - b[0]);
        let rows = 0;
        let bottom = -Infinity;
        for (const [t, b] of spans) {
          if (t >= bottom - 1) rows += 1;
          bottom = t >= bottom - 1 ? b : Math.max(bottom, b);
        }
        const outside = kids.filter((_, i) => rects[i]!.right > br.right + 0.5 || rects[i]!.left < br.left - 0.5).map(name);
        const overlap: string[] = [];
        for (let i = 0; i < rects.length; i++)
          for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i]!;
            const b = rects[j]!;
            const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (x > 1 && y > 1) overlap.push(`${name(kids[i]!)} × ${name(kids[j]!)}`);
          }
        const hits = [...bar.querySelectorAll<HTMLElement>('button, summary, select, input')].filter((e) => shown(e) && !inMenu(e));
        const iconOnly = hits.filter((e) => e.hasAttribute('data-pkc-icon-only'));
        return {
          shown: true,
          layout,
          height: br.height,
          rows,
          overflowX: bar.scrollWidth - bar.clientWidth,
          outside,
          overlap,
          unnamed: iconOnly.filter((e) => (e.getAttribute('aria-label') ?? '') === '' || (e.getAttribute('data-pkc-tip-title') ?? e.getAttribute('title') ?? '') === '').map(name),
          small: layout !== 'phone'
            ? []
            : hits
                .filter((e) => {
                  const r = e.getBoundingClientRect();
                  return r.height < 35.5 || (e.hasAttribute('data-pkc-icon-only') && r.width < 35.5);
                })
                .map((e) => `${name(e)} ${String(Math.round(e.getBoundingClientRect().width))}x${String(Math.round(e.getBoundingClientRect().height))}`),
          iconOnly: iconOnly.length,
          tucked: bar.querySelectorAll('[data-pkc-overflow]').length,
          boxes: `pad ${getComputedStyle(bar).paddingTop}/${getComputedStyle(bar).paddingBottom} :: ${kids
            .map((c, i) => `${name(c)} ${String(Math.round(rects[i]!.width))}x${String(Math.round(rects[i]!.height))}@${String(Math.round(rects[i]!.top - br.top))}`)
            .join(' | ')}`,
        };
      }, selector);
      fits.push(fit);
      if (!fit.shown) continue;
      const at = `${label} ${String(w)}px`;
      expect(fit.rows, `${at}: 1 段でない(折り返した) ${fit.boxes}`).toBe(1);
      expect(fit.height, `${at}: バーが出ていない`).toBeGreaterThan(16);
      expect(fit.height, `${at}: 44px を超えた ${fit.boxes}`).toBeLessThanOrEqual(44);
      expect(fit.overflowX, `${at}: 横にはみ出す(バーの横スクロール)`).toBeLessThanOrEqual(1);
      expect(fit.outside, `${at}: 押す所がバーの外へ出る`).toEqual([]);
      expect(fit.overlap, `${at}: 押す所が重なる`).toEqual([]);
      expect(fit.unnamed, `${at}: アイコンだけのボタンに名前か説明が無い`).toEqual([]);
      expect(fit.small, `${at}: 指で押す所が 36px に足りない`).toEqual([]);
    }
  } finally {
    if (original !== null) await page.setViewportSize(original);
  }
  expect(fits.some((f) => f.shown), `${label}: どの幅でもバーが見えない(この検査は空振り)`).toBe(true);
  expect(Math.max(...fits.map((f) => f.iconOnly)), `${label}: アイコンだけのボタンを見ていない(空振り)`).toBeGreaterThanOrEqual(opts.minIconOnly ?? 1);
  return fits;
}
