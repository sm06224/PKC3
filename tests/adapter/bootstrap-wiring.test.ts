/** @vitest-environment node */
/**
 * `bootstrap()` の配線(P7)。
 *
 * ⚠ **原文の検査**である。`bootstrap()` は module 読込時に走り、実ブラウザの
 * PWA インストール / SW 登録を要求するので、node の unit からは呼べない ──
 * だからといって「誰も見ていない」で済ませると、**配線を消す変異が全緑で通る**
 * (実際に P7 段⑤ round-2 で 2 件がそうなっていた)。
 *
 * ⚠ 弱い検査だと自覚して使う。ここが守るのは「**呼んでいるか / 順序が正しいか**」
 * だけで、呼んだ結果は各 module の unit と smoke が見る。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { codeOnly } from '../helpers/code-only';

const MAIN = readFileSync('src/main.ts', 'utf-8');

/** `bootstrap()` の本体だけを切り出す(他所の一致に救われないように)。 */
function bootstrapBody(): string {
  const at = MAIN.indexOf('function bootstrap()');
  expect(at, 'bootstrap() が無い').toBeGreaterThan(-1);
  return MAIN.slice(at);
}

describe('bootstrap の配線', () => {
  /**
   * 🔴 **組み込みの窓は `noopener` で開く**(#300 段③、2026-08-22)。
   *
   * ⚠ 実測(段③):`noopener` は**別プロセス**になり、閉じれば常駐が還る
   *   (+31.7MB → −32.2MB)。外すと**同じ renderer プロセスを共有**し、
   *   ①**閉じても還らない**(−4.6MB)②**メインスレッドを取り合う**
   *   ── user 不可侵指示「効くのは定常 / もっさりだと嫌」と正面から逆になる。
   * 🔑 数字は test では見られないので、**書いてあること**を pin する。
   */
  /**
   * 🔴 **別窓の呼び側は、1 か所ずつ検める**(#685 着地前レビュー M2 / M3、2026-09-04)。
   *
   * ⚠ **直す前はこの検査が片方しか見ていなかった** ── `openViewInWindow(view, {` の
   *   400 字だけを見ていたので、**付箋の側(`openViewInWindow(null, {`)は
   *   誰も守っていなかった**。
   * ⚠ そして**数えるだけでは足りない**(1 稿目で踏んだ)── `fail:` の綴りは
   *   `main.ts` の他所にも 5 件あるので、file 全体で数えると**別の配線に救われる**
   *   (CLAUDE.md §1「範囲が広すぎて無関係な散文に満たされる」)。
   * 🔑 だから**呼び側ごとに切って**見る。
   */
  it('🔴 別窓の呼び側は、どれも共有の口で開き、理由の口を渡す', () => {
    const sites: string[] = [];
    for (let at = MAIN.indexOf('openViewInWindow('); at !== -1; at = MAIN.indexOf('openViewInWindow(', at + 1)) {
      sites.push(MAIN.slice(at, at + 1200));
    }
    expect(sites.length, '別窓の配線が無い ── この検査の前提が崩れている').toBeGreaterThanOrEqual(2);
    for (const [n, site] of sites.entries()) {
      /**
       * ⚠ 口は 2 つある ── 面の窓は `openViewWindowUrl`、付箋は
       *   **細い窓で出す** `openNoteWindowUrl`。
       * 🔴 **どちらでもよい形に書かない**(2026-09-04、変異試験が SURVIVED で教えた)
       *   ── `/open(View|Note)WindowUrl/` と書いたら、付箋を面の窓の口で開く変異が
       *   素通りした(= 既定の大きさで 3 列が出る)。**呼び側ごとに決める。**
       */
      const wants = site.startsWith('openViewInWindow(null')
        ? 'open: openNoteWindowUrl'
        : 'open: openViewWindowUrl';
      expect(site, `${n} 番目の呼び側が ${wants} を渡していない`).toContain(wants);
      expect(site, `${n} 番目の呼び側が理由を出さない(無言の dead click に戻る)`).toContain(
        "fail: (error) =>",
      );
    }
    /**
     * ⚠ 対称の反対側:**手書きの `noopener`** が戻っていないこと。
     * ⚠ `window.open` そのものは禁じない ── マニュアルと Office の窓は
     *   **それぞれの module が持つ寸法つきの features** を渡す正当な呼び側で、
     *   そちらは `office-window.test.ts` / `manual-window.test.ts` が見ている。
     *   🔑 ここが止めたいのは「**別窓の作法を、呼び側がもう一度書く**」ことである。
     */
    expect(
      codeOnly(MAIN),
      "`'_blank', 'noopener'` を直に書いている ── 作法は view-window.ts の 1 か所に持つ",
    ).not.toContain(`'_blank', 'noopener'`);
  });

  /**
   * 🔴 **アプリの窓では常設バッジを畳む**(#300 段④、2026-08-22)。
   *
   * ⚠ 実体の主張は smoke(`app-window-status.smoke.spec.ts`)が対照群つきで見る。
   *   ここで見るのは**配線が消えていないこと**だけ ── `main.ts` はどの test からも
   *   実行されないので、条件を落としても全 test 緑のまま出荷される(CLAUDE.md §2)。
   */
  it('🔴 状態の行は、アプリの窓かどうかを見てから組む', () => {
    const paint = MAIN.slice(MAIN.indexOf('const paint = ()'));
    const head = paint.slice(0, paint.indexOf('const text ='));
    expect(head.indexOf('heldViewWindow'), 'アプリの窓かを見ずに帯を組んでいる').toBeGreaterThan(
      -1,
    );
    // ⚠ **旗が変わった瞬間に塗り直すこと**も見る ── 倒すだけだと古い帯が残る
    expect(MAIN.indexOf('repaintStatus()'), '旗を倒しても塗り直していない').toBeGreaterThan(-1);
  });

  /**
   * 🔴 **他タブの書込は、編集中のタブにも届ける**(#178、2026-08-22)。
   *
   * ⚠ 直す前ここは `reloadSnapshot` を頼むだけで、**編集中はまるごと先送り**
   *   されていた ── だから編集中のタブは「自分が読んだ後に誰かが書いた」ことを
   *   最後まで知らず、保存すると**黙って上書き**していた。
   * 🔑 判断は `remote-change.ts` に在る(`main.ts` はどの test からも実行されない)
   *   ── ここは**配線が在ること**だけを原文で pin する(弱いと自覚して使う)。
   */
  it('🔴 他タブの書込を編集中のタブへ届ける配線が在る', () => {
    const body = MAIN.slice(MAIN.indexOf('const onRemoteChanged'));
    expect(body.indexOf('noteRemoteChange('), '編集中のタブへ届けていない').toBeGreaterThan(-1);
    // ⚠ **一覧の取り直しも残っていること** ── どちらか片方に寄せない
    //   (ready のタブは今までどおり `reloadSnapshot` が面倒を見る)
    expect(body.indexOf('reloadSnapshot('), '一覧の取り直しを落とした').toBeGreaterThan(-1);
  });

  /**
   * 🔴 **開いた窓の合図は、boot のいちばん最初に返す**(#300 段③ の直し、2026-08-22)。
   *
   * ⚠ 順序が**主張そのもの**である ── storage の初期化(`startApp`)を待ってから
   *   返すと、開けているのに開いた側が 2.5 秒を使い切って**中央の面へ退避する**。
   *   そのとき本文が消える = **user の苦情そのものの再現**である。
   * 🔑 `main.ts` はどの test からも実行されないので、**原文で位置を pin する**
   *   (弱いと自覚して使う ── 振る舞いは `deep-link.test.ts` が見ている)。
   */
  it('🔴 合図は startApp より前に返す(待ち時間を使い切らせない)', () => {
    const body = bootstrapBody();
    const announce = body.indexOf('announceOpenedWindow()');
    const boot = body.indexOf('startApp(root)');
    expect(announce, '合図を返していない(開いても塞がれたと読まれる)').toBeGreaterThan(-1);
    expect(boot, 'startApp が無い ── この検査の前提が崩れている').toBeGreaterThan(-1);
    expect(announce, '合図が boot の後ろに落ちている').toBeLessThan(boot);
  });

  /**
   * 🔴 **面を開く口は 1 つ**(#300 段②のレビュー、2026-08-22)。
   *
   * ⚠ 「集計を開いたら憶えている束ね方を思い出す」は `binder.ts` にべた書きされて
   *   おり、**アドレスから開いた集計だけ表が出ない**状態だった。`open-view.ts` へ
   *   寄せたが、⚠ **`main.ts` にはさらに 2 か所**(ランチャーのタイル / 添付起動)
   *   同じ直撃が残っていた ── CLAUDE.md「片側を直したら、対称の反対側を必ず疑う」。
   * 🔑 だから `bootstrap()` の中で **`SET_VIEW_MODE` を直に撃たない**ことを pin する。
   */
  it('🔴 面を開くのに SET_VIEW_MODE を直撃しない(open-view.ts を通す)', () => {
    // ⚠ **file 全体**で見る ── 直撃していたのは `bootstrap()` の中ではなく
    //   `startApp()` の中(ランチャーのタイル / 添付起動)だった。
    //   `bootstrapBody()` に絞ると**その 2 か所を 1 つも見ない**(初稿で踏んだ)
    const direct = [...MAIN.matchAll(/type: 'SET_VIEW_MODE'/g)].length;
    expect(direct, 'SET_VIEW_MODE を直に撃っている(開いた後の後始末が抜ける)').toBe(0);
    /**
     * ⚠ 空振り防止 ── 面を開く配線そのものは在ること(**3 か所**)。
     * 🔴 段③ で **2 か所減った** ── ランチャーのタイル 2 本は「中央の面を開く」を
     *   やめて**別窓を開く**(`openViewTile`)。中央の面はその**退避先**として
     *   `openViewTile` の中から 1 回だけ通る。
     *   残る 3 か所 = 退避 / わきの面を畳む / ディープリンク(+ 依頼 147 の「聞いて中央で開く」で 4)。
     * ⚠ 退避は #673 段②で `openViewHere`(予定表 / 連絡先は左のタブへ、他は中央の面へ)
     *   になった ── それも `open-view.ts` の口なので同じ数に数える。
     */
    /**
     * 🔴 依頼 147(2026-10-18)で 1 か所増えた ── 左に居場所が無い面(2 ペイン / SQL / Office)を、
     *   **聞いて「この画面で開く」と答えた人だけ**中央で開く口(`openCentered`)。黙って中央へ落とす口ではない
     *   (`view-window.ts` の `askOpenCentered` と対)。
     */
    expect(
      [...MAIN.matchAll(/openView(?:Here)?\([\w.]*[Dd]ispatcher/g)].length,
      '面を開く配線が足りない',
    ).toBe(4);
  });

  /**
   * 🔴 **ディープリンクは boot 完了の刻印より前に当てる**(#300 段②、2026-08-22)。
   *
   * ⚠ 後ろに置くと、`data-pkc-boot="ready"` を見て進む smoke / probe が
   *   **本文の面を見てから面が入れ替わる** ── 競走になり、`flake` の顔で出る。
   * ⚠ そして `main.ts` は**どの test からも実行されない**ので、配線を消す変異は
   *   全緑で通る(この file の冒頭の理由)。だから原文で pin する。
   * 🔑 判断・文言・断片の消し方は `deep-link.ts` の unit が見る ──
   *   ここが見るのは「**呼んでいるか / 順序が正しいか**」だけ。
   */
  it('🔴 ディープリンクを当ててから boot 完了を刻む', () => {
    const body = bootstrapBody();
    const applyAt = body.indexOf('connectViewDeepLink(');
    expect(applyAt, 'ディープリンクを当てていない').toBeGreaterThan(-1);
    const readyAt = body.indexOf(`setAttribute('data-pkc-boot', 'ready')`);
    expect(readyAt, 'boot 完了の刻印が無い').toBeGreaterThan(-1);
    expect(applyAt, '刻印の後に当てている(smoke と競走になる)').toBeLessThan(readyAt);
    const wiring = body.slice(applyAt, readyAt);
    /**
     * 🔴 **`openView` を渡している**(`SET_VIEW_MODE` 直撃ではない)。
     * ⚠ 直撃にすると、開いた後の後始末(集計の束ね方を思い出す)が抜けて
     *   **アドレスから開いた集計だけ表が出ない**(着地前レビューが拾った § 7 の実例)。
     */
    expect(wiring, 'openView を通していない(集計の束ね方が抜ける)').toContain(
      'openView: (mode) => openView(app.dispatcher, mode)',
    );
    // ⚠ 空振り防止 ── 断り文の出口と、2 つの購読が実際に繋がっていること
    expect(wiring, '理由を画面へ出す口が繋がっていない').toContain('OP_FAILED');
    expect(wiring, '面の購読が繋がっていない(断片が消えない)').toContain('onViewChange');
    expect(wiring, '断片の購読が繋がっていない(開いたまま足しても効かない)').toContain(
      'hashchange',
    );
    /**
     * 🔴 **住所を追随させる購読が繋がっている**(#689 案 B、2026-09-04)。
     *
     * ⚠ ここが落ちると症状は「**`F5` で 30 分前のノートへ戻る**」だけになり、
     *   `deep-link.ts` の unit は**全部緑のまま**である(配線が無いので
     *   `onSelectedEntry` が 1 度も呼ばれない)。
     * 🔑 見るのは**渡している値**まで ── `s.viewMode` を渡す取り違えを
     *   「購読が在る」だけの検査では殺せない。
     */
    expect(wiring, '住所を追随させる購読が繋がっていない(F5 で古いノートへ戻る)').toContain(
      'onSelectedEntry: (fn) => app.dispatcher.onState((s) => fn(s.cid, s.selectedLid))',
    );
  });

  it('🔴 SW の登録を boot の成功側・失敗側の**両方**から呼ぶ', () => {
    // round-2 review L-6: 当初は boot より**前**に登録していたが、`register` は
    // precache(実測 1.6MB)の取得を始めるので、**初回訪問で boot の wasm /
    // worker chunk と帯域を奪い合う**。かといって成功側だけに置くと、
    // 「boot が失敗しても次回オフラインで開ける」(段⑤ の意図)を失う。
    // ⚠ 変異試験で「失敗側の呼び出しを消す」が**生き残った**ので pin する
    const body = bootstrapBody();
    const calls = [...body.matchAll(/registerSw\(\)/g)].length;
    expect(calls, 'registerSw() の呼び出しが 2 か所ない').toBe(2);
    const thenAt = body.indexOf('.then((app)');
    const catchAt = body.indexOf('.catch((e: unknown)');
    expect(catchAt).toBeGreaterThan(thenAt);
    // 成功側は `.then` の中、失敗側は `.catch` の中
    expect(body.slice(thenAt, catchAt)).toContain('registerSw()');
    expect(body.slice(catchAt)).toContain('registerSw()');
  });

  it('🔴 登録は boot より**後**(帯域を奪い合わせない)', () => {
    const body = bootstrapBody();
    expect(body.indexOf('registerSw()')).toBeGreaterThan(body.indexOf('startApp(root)'));
  });

  /**
   * ⚠ **順序の検査は「両方が在ること」を先に見る**。`indexOf` は無いと `-1` を
   * 返すので、**片方を消すと `-1 < N` で素通りする** ── 実際に変異試験で
   * 「ready の印を消す」変異が生き残った(検査する側も変異の対象、CLAUDE.md)。
   */
  const orderedIn = (body: string, first: string, second: string): void => {
    const a = body.indexOf(first);
    const b = body.indexOf(second);
    expect(a, `${first} が無い`).toBeGreaterThan(-1);
    expect(b, `${second} が無い`).toBeGreaterThan(-1);
    expect(a, `${first} が ${second} より後ろにある`).toBeLessThan(b);
  };

  it('🔴 更新の見張りは boot が ready になってから張る', () => {
    // 案内の面は shell が無いと出せない ── 早く張ると `presentUpdate` が空を叩く
    orderedIn(bootstrapBody(), "'data-pkc-boot', 'ready'", 'watchForUpdate(');
  });

  it('🔴 `launchQueue` の受け口も boot が解決してから張る(段③)', () => {
    // 仕様上 LaunchParams は consume されるまで無期限にバッファされる ──
    // 早く張って自前バッファへ吸い出すと、取りこぼしの責任がアプリへ移る
    orderedIn(bootstrapBody(), '.then((app)', 'armLaunchQueue(');
  });

  it('🔴 boot 前の交代の見張りは **`startApp` より前**に張る(段⑧)', () => {
    // lease 待ちで止まっている窓こそが対象なので、boot の解決を待っては意味がない
    orderedIn(bootstrapBody(), 'reloadOnPrebootSwap(', 'startApp(root)');
  });

  it('🔴 boot が終わったら**成功側・失敗側の両方**で見張りを畳む(段⑧)', () => {
    // ⚠ 失敗側で畳まないと、更新のたびに **error 画面が勝手に読み直されて**
    // 理由が消える ── user は何が起きたか分からないまま同じ画面を見続ける
    const body = bootstrapBody();
    expect([...body.matchAll(/preboot\?\.booted\(\)/g)].length).toBe(2);
    const thenAt = body.indexOf('.then((app)');
    const catchAt = body.indexOf('.catch((e: unknown)');
    expect(body.slice(thenAt, catchAt)).toContain('preboot?.booted()');
    expect(body.slice(catchAt)).toContain('preboot?.booted()');
  });

  it('boot 失敗を白画面にしない(理由を出す)', () => {
    expect(bootstrapBody()).toContain("'data-pkc-boot', 'error'");
    // ⚠ 字は bootFailureText が組む(#1087)── ここは呼んでいることを見る
    expect(bootstrapBody()).toContain('bootFailureText(message)');
  });
});

/**
 * 🔴 **boot が失敗したときの後始末**(2026-08-06。user 報告 2-14)。
 *
 * ⚠ ここも原文の検査である ── `bootstrap()` は node から呼べない。だが
 * 「誰も見ていない」で済ませると、**この 2 行を消す変異が全緑で通る**
 * (実際、直す前は `release()` の呼び出しが src に **0 件**だった)。
 */
describe('boot 失敗の後始末', () => {
  it('🔴 握った書込 lease を返す(他のタブを永久に待たせない)', () => {
    const body = bootstrapBody();
    const catchAt = body.indexOf('.catch((e: unknown)');
    expect(catchAt).toBeGreaterThan(-1);
    expect(
      body.slice(catchAt),
      'boot 失敗で lease を返していない ── このタブが開いている間、他のタブは' +
        '「別のタブで開いています」から進めない',
    ).toContain('bootLease?.release()');
    // ⚠ 成功側では返さない(握り続けるのが正しい)
    const thenAt = body.indexOf('.then((app)');
    expect(body.slice(thenAt, catchAt)).not.toContain('release()');
  });

  it('🔴 `release()` の呼び出しが src に実在する(0 件に戻っていない)', () => {
    // 直す前はここが 0 件だった ── 型が通るので tsc も lint も黙る
    expect(
      [...MAIN.matchAll(/bootLease\?\.release\(\)/g)].length,
      'lease を返す呼び出しが消えている',
    ).toBeGreaterThan(0);
  });

  it('🔴 OS から渡されたファイルが消えていないことを伝える', () => {
    const body = bootstrapBody();
    const catchAt = body.indexOf('.catch((e: unknown)');
    const tail = body.slice(catchAt);
    // 受け口は成功側にしか張らない(= 消えていない)ので、**そう言う**
    expect(tail, 'ファイルの行方を伝えていない').toContain('launchQueue');
    expect(tail).toContain('再読み込みすると開きます');
  });

  /**
   * 🔴 **起動したときのお知らせを、boot の成功側で出す**(P11 段⑤)。
   *
   * ⚠ この file は原文しか見ていないが、それでも置く ── `presentAnnounce()` を
   * 呼ばなくしても、`main.ts` は**どの test からも実行されない**ので全 test が
   * 緑だった(2026-08-08 の変異試験で確認)。
   * ⚠ **boot 完了の刻印より後**であることも見る ── 先に出すと、まだ何も映って
   *   いない画面に帯だけが立つ。
   */
  it('🔴 お知らせを、boot 完了の刻印の後に出す', () => {
    const body = bootstrapBody();
    const ready = body.indexOf("root.setAttribute('data-pkc-boot', 'ready')");
    const present = body.indexOf('app.presentAnnounce()');
    expect(present, 'お知らせを出していない(起動しても永久に出ない)').toBeGreaterThan(-1);
    expect(ready, 'boot 完了の刻印が無い').toBeGreaterThan(-1);
    expect(present, '刻印より先に出している(空の画面に帯だけが立つ)').toBeGreaterThan(ready);
    // ⚠ 失敗側では出さない(起動できていないのにお知らせを出さない)
    const catchAt = body.indexOf('.catch((e: unknown)');
    expect(body.slice(catchAt), '失敗側でお知らせを出している').not.toContain('presentAnnounce');
  });

  it('⚠ 受け口(launchQueue)は失敗側では張らない(consume すると本当に消える)', () => {
    const body = bootstrapBody();
    const catchAt = body.indexOf('.catch((e: unknown)');
    expect(
      body.slice(catchAt),
      '失敗側で受け口を張っている ── consume した時点でファイルは戻らない',
    ).not.toContain('armLaunchQueue(');
  });
});

/**
 * 🔴 **Office の窓が固まったことに気づく配線**(#135)。
 *
 * ⚠ ここも原文の検査である。`watchOfficeHang(...)` の呼び出しごと消しても、
 * `main.ts` は**どの test からも実行されない**ので全 test が緑になる ──
 * 「どの test からも実行されない file に、判断を書かない」の裏側で、
 * **判断を置かなくても「呼ぶのをやめる」変異は誰も殺さない**。
 *
 * ⚠ 弱い検査だと自覚して使う。物差しも文言も `office-hang-watch.ts` の unit が見る。
 */
describe('#135 ハング検知の配線', () => {
  it('🔴 watchOfficeHang を、showStatus へつないで呼ぶ', () => {
    const at = MAIN.indexOf('watchOfficeHang({');
    expect(at, '呼んでいない(固まっても永久に何も出ない)').toBeGreaterThan(-1);
    // 呼び出しの引数だけを見る(他所の一致に救われない)
    const args = MAIN.slice(at, MAIN.indexOf('});', at));
    expect(args, '放送を購読していない').toContain('officeWindow.onEvent');
    // 🔴 固まった知らせは「注意」で積む(#1017 C5)── 画面下へ出す口は変わらず `showStatus`
    expect(args, '出口が status につながっていない').toContain(
      "notify: (text) => showStatus(text, { kind: 'caution' })",
    );
    expect(args, 'visibilitychange を張る先を渡していない').toContain('doc: document');
  });

  it('🔴 OfficeWindow は 1 個だけ(窓の状態を 2 か所で持たない)', () => {
    // ⚠ 2 個作っても**放送は両方に届く**ので動いてしまう ── 静かに壊れる型である。
    //    余計な BroadcastChannel が開きっぱなしになり、使い回し判定の控えが分かれる
    const made = [...MAIN.matchAll(/new OfficeWindow\(/g)].length;
    expect(made, 'OfficeWindow を 2 個以上作っている').toBe(1);
  });

  it('⚠ 購読は opener が使うのと**同じ** instance に付ける', () => {
    // 別の instance を渡すと、上の「1 個だけ」を満たしたまま配線だけ外せる
    const at = MAIN.indexOf('createOfficeOpener({');
    expect(at).toBeGreaterThan(-1);
    expect(MAIN.slice(at, MAIN.indexOf('});', at))).toContain('officeWindow');
  });
});

/**
 * 🔴 **配布元と版が違うことを知らせる配線**(user 裁定 2026-08-13「通知のみで OK」)。
 *
 * ⚠ ここも原文の検査である ── 呼び出しごと消しても `main.ts` は
 * **どの test からも実行されない**ので全 test が緑になる。
 * ⚠ 弱い検査だと自覚して使う(判定も文言も `office-pack-update.ts` の unit が見る)。
 */
describe('配布元との版ちがいの配線', () => {
  it('🔴 checkPackUpdate を、目録だけ読む口へつないで呼ぶ', () => {
    const at = MAIN.indexOf('checkPackUpdate({');
    expect(at, '呼んでいない(版が違っても永久に何も出ない)').toBeGreaterThan(-1);
    const args = MAIN.slice(at, MAIN.indexOf('})', at));
    expect(args, '手元の版を渡していない').toContain('installedVersion');
    // 🔴 **一式(77MB)ではなく目録だけを読む口**を渡していること
    expect(args, '目録だけを読む口を渡していない').toContain('readAvailableVersion');
    expect(args, '一式を取りに行く口を渡している').not.toContain('installFromUrl');
  });

  it('🔴 結果を、設定の面と起動時の知らせの**両方**へ渡す', () => {
    // ⚠ 片方だけだと「設定を開かないと分からない」か「開いても消えている」になる
    const at = MAIN.indexOf('checkPackUpdate({');
    const tail = MAIN.slice(at, at + 900);
    expect(tail, '設定の面へ映していない').toContain('setAvailableVersion');
    expect(tail, '起動時に知らせていない').toContain('packUpdateNotice');
    expect(tail, '知らせの出口が status につながっていない').toContain('showStatus');
  });
});

/**
 * 🔴 **書き出しの前に、飛んでいる書込を着地させる配線**(2026-08-17 実測)。
 *
 * `ExportDeps.settle` は必須なので「渡し忘れ」は tsc が止めるが、
 * **`async () => {}` を渡す**(= 待たない)ことは止められない ── そこだけを見る。
 * ⚠ 実体の振る舞いは `store-settle.test.ts` と `export-entry-guard.test.ts` が持つ。
 */
describe('書き出しの settle の配線', () => {
  /** 書き出しの deps リテラルだけを切り出す(他所の一致に救われないように)。 */
  function exportDeps(): string {
    const at = MAIN.indexOf('const deps: ExportDeps = {');
    expect(at, 'ExportDeps の組み立てが無い').toBeGreaterThan(-1);
    const end = MAIN.indexOf('await exportEntryDocx(', at);
    expect(end, 'deps を使う所が無い').toBeGreaterThan(at);
    return MAIN.slice(at, end);
  }

  it('🔴 effect 層の settled() を待つ(空の関数を渡していない)', () => {
    expect(exportDeps(), 'settle が effect 層に繋がっていない').toContain(
      'await storeEffects?.settled()',
    );
  });

  it('🔴 その settled() の出所は connectStoreEffects である', () => {
    expect(MAIN).toContain('storeEffects = connectStoreEffects(');
  });

  /**
   * 🔴 **「書いている間」の印が、実際に繋がっている**(#828)。
   *
   * ⚠ 判断は `store-effects.ts` が持ち(`tests/adapter/store-settle.test.ts` が
   *   決定的に見ている)、ここが守るのは**配線**である ── 落ちると
   *   **印が一度も付かない**まま全 unit が緑になる(`main.ts` は実行されない)。
   * ⚠ **呼びの形ごと留める** ── `onWriting` だけを探すと、
   *   `onWritingX` に改名する変異が部分一致で生き延びる(#811 で実際に踏んだ)。
   */
  it('🔴 書いている間の印(data-pkc-saving)が effect 層から来ている', () => {
    expect(MAIN, '知らせの口を渡していない').toContain(
      "root.toggleAttribute('data-pkc-saving', writing)",
    );
    /**
     * 🔴 **縦書きの印と綴りを分ける**(2026-09-09)。⚠ `data-pkc-writing` は
     *   `document-globals.ts` が**縦書きかどうか**に使っている ── 同じ名前に
     *   2 つの意味を載せると、次に読む人が取り違える(CLAUDE.md §9)。
     */
    expect(MAIN, '縦書きの印と同じ綴りへ戻っている').not.toContain(
      "toggleAttribute('data-pkc-writing'",
    );
    /**
     * 🔴 **帯へも繋がっている**(#828 ①)── 印だけ付いても、user には何も見えない。
     * ⚠ 判断は `saving-line.ts` が持つ(`tests/features/saving-line.test.ts`)。
     */
    expect(MAIN, '「保存中…」を帯へ繋いでいない').toContain('saving.setWriting(writing)');
    expect(MAIN, '帯の字に「保存中…」を載せていない').toContain('saving.line()');
  });

  /**
   * 🔴 **書込の出入りが「離れますか」の確認へ繋がっている**(#1056)。
   *
   * ⚠ 判断は `unload-guard.ts` が持つ(`tests/adapter/unload-guard.test.ts` が実際の
   *   `beforeunload` を撃って見ている)。ここが守るのは**配線** ── 落ちると確認が一度も出ないまま
   *   全 unit が緑になる(`main.ts` は実行されない)。⚠ 登録は `window` に 1 つ(重複を作らない)。
   */
  it('🔴 書込の出入りが beforeunload の確認(unload-guard)へ繋がっている', () => {
    expect(MAIN, '確認の持ち主を作っていない').toContain('createUnloadGuard(window)');
    expect(MAIN, '書込の出入りを確認へ渡していない').toContain('unloadGuard.setWriting(writing)');
  });

  /**
   * 🔴 **録っている間・預かっている間も同じ確認へ繋がっている**(#1087)。
   * ⚠ 収録の bytes はメモリ上にだけ在る ── 落ちると、タブを閉じても確認が出ないまま
   *   250MB の区切り以後が消える(`main.ts` は実行されないので全 unit が緑のまま)。
   *   ⚠ 持ち主の名前は他と別(`'capture'`)── 同じ名前にすると先に終わった側が相手の確認を消す。
   */
  it('🔴 収録中・預かり中が beforeunload の確認へ、別の持ち主として繋がっている', () => {
    const at = MAIN.indexOf('createCaptureService({');
    expect(at, 'createCaptureService の呼び出しが無い').toBeGreaterThan(-1);
    const end = MAIN.indexOf('\n  });', at);
    expect(end, '呼び出しの終わりの目印が無い').toBeGreaterThan(at);
    const body = codeOnly(MAIN.slice(at, end));
    expect(body, '収録の出入りを確認へ渡していない').toContain(
      "onActive: (active) => unloadGuard.setWriting(active, 'capture')",
    );
  });

  /**
   * 🔴 **可搬版の「器に着いていない」も同じ確認へ繋がっている**(#1589)。
   * ⚠ 保存領域への書込(`onWriting`)だけでは足りない ── 可搬版の保存は「1.2 秒待つ → 画像を書き出す →
   *   器へ書く」で、sqlite への書込は一瞬で終わる。落ちると、追加直後に読み直したノートが
   *   **確認も出ずに消える**(全 unit が緑のまま)。
   */
  it('🔴 可搬の未保存が beforeunload の確認へ繋がり、離れる瞬間に流し始める', () => {
    // ⚠ 「在る」ことの主張 ── 注釈に満たされないよう、armPersist の本体だけを注釈を落として見る
    const at = MAIN.indexOf('const armPersist = ');
    const end = MAIN.indexOf('const persistHook', at);
    expect(at, 'armPersist が無い').toBeGreaterThan(-1);
    expect(end, 'armPersist の終わりの目印が無い').toBeGreaterThan(at);
    const body = codeOnly(MAIN.slice(at, end));
    expect(body, '可搬の未保存を確認へ渡していない').toContain(
      "onUnsaved: (unsaved) => unloadGuard.setWriting(unsaved, 'portable')",
    );
    expect(body, '離れる瞬間に流し始めていない').toContain(
      'unloadGuard.onLeave(() => void persist?.flush()',
    );
    expect(body, '状態行の字を persistStatusText から引いていない').toContain(
      'persistState = persistStatusText(st)',
    );
  });

  /**
   * 🔴 **PowerPoint の口が実際に繋がっている**(#187 段⑤)。
   *
   * ⚠ `main.ts` は **test から 1 度も実行されない**(原文を読む test しか無い)ので、
   *   ここが落ちていても全 unit が緑のまま「押しても何も落ちてこない」になる。
   * ⚠ **押した先と、その先が呼ぶ実行部の 2 つ**を見る ── 片方だけだと
   *   「口は在るが `as` を渡していない」/「`as` は渡すが実行部へ届かない」を見逃す。
   */
  it('🔴 PowerPoint のボタンが exportEntryPptx まで繋がっている', () => {
    expect(MAIN, 'ボタンの口が無い').toContain(
      "exportEntryPptx: (lid) => void runExport({ entryLid: lid, as: 'pptx' })",
    );
    expect(MAIN, 'runExport が pptx を実行部へ渡していない').toContain(
      "kind.as === 'pptx') await exportEntryPptx(dispatcher, deps, kind.entryLid)",
    );
  });
});

/**
 * 🔴 **取込の衝突検査は DB に問う**(#328、2026-08-22)。
 *
 * ⚠ 判定そのものは `features/import/existing-lids.ts` に取り出してあり、
 *   `tests/features/existing-lids.test.ts` が決定的に見ている。
 *   **ここが守るのは配線**(その口に何を渡しているか)── 変異試験で
 *   「`main.ts` 側で entry の口を `[]` にする」が生き延びたので足した。
 *
 * ⚠ `main.ts` は原文 pin しか持てない層なので**弱いと自覚して使う**
 *   (CLAUDE.md「取り出せないものは原文 pin で妥協するが、弱いと自覚して使う」)。
 */
describe('添付の「もう在るか」は bytes の台帳から引く(#1087)', () => {
  it('🔴 添付の口は blob の key 一覧を渡している(meta 行ではない)', () => {
    const at = MAIN.indexOf('listStoredBlobKeys: () =>');
    expect(at, '添付の口の配線が無い').toBeGreaterThan(-1);
    const line = MAIN.slice(at, MAIN.indexOf('\n', at));
    expect(line, 'meta 行で判定している ── GC の途中失敗で開けない添付ができる').toContain(
      'blobs.listKeys(cid)',
    );
  });
});

describe('取込の relation id の配線(#1087)', () => {
  /** `existingRelationIds` の配線だけを切り出す。 */
  function wiring(): string {
    const at = MAIN.indexOf('existingRelationIds: () =>');
    expect(at, 'existingRelationIds の配線が無い').toBeGreaterThan(-1);
    const end = MAIN.indexOf('orderBase:', at);
    expect(end, '次の口が見つからない ── 切り出せていない').toBeGreaterThan(at);
    return MAIN.slice(at, end);
  }

  it('🔴 DB の relation id を渡している(state だけに戻っていない)', () => {
    const w = wiring();
    expect(w, '判定が main.ts へ戻っている').toContain('collectExistingRelationIds({');
    // ⚠ `.map((r) => r.id)` だけでは state 側の読みに満たされる ── DB の読みと続けて見る
    expect(w, 'DB の辺を読んでいない ── ゴミ箱のフォルダの辺を上書きする').toContain(
      "(await client.request({ op: 'listRelations', cid })).map((r) => r.id)",
    );
  });
});

describe('取込の衝突検査の配線(#328)', () => {
  /** `existingLids` の配線だけを切り出す(他所の一致に救われないように)。 */
  function existingLidsWiring(): string {
    const at = MAIN.indexOf('existingLids: () =>');
    expect(at, 'existingLids の配線が無い(state 直読みへ戻っていないか)').toBeGreaterThan(-1);
    const end = MAIN.indexOf('existingRelationIds', at);
    expect(end, '次の口が見つからない ── 切り出せていない').toBeGreaterThan(at);
    return MAIN.slice(at, end);
  }

  it('🔴 判定は取り出した純関数へ渡す(main.ts に直書きしない)', () => {
    expect(existingLidsWiring(), '判定が main.ts へ戻っている').toContain(
      'collectExistingLids({',
    );
  });

  it('🔴 DB の entry の lid を渡している(state だけに戻っていない)', () => {
    const w = existingLidsWiring();
    expect(w, 'DB の entry を読んでいない ── 他タブの取込を上書きする').toContain(
      "op: 'listEntryMetas'",
    );
    expect(w, '読んだ meta から lid を取り出していない').toContain('.map((m) => m.lid)');
  });

  it('🔴 DB の revision の lid も渡している(ゴミ箱の履歴を背負わない)', () => {
    expect(existingLidsWiring(), 'revision を読んでいない').toContain("op: 'listRevisionLids'");
  });

  it('⚠ state も渡している(書込 ack 待ちの lid を落とさない)', () => {
    expect(existingLidsWiring(), 'state を捨てている').toContain('entryMetas.keys()');
  });
});

/**
 * 🔴 **横に留めた並びは、復元の後から憶える**(2026-09-02 hotfix。#633 の調査で
 * 「一度も成立していなかった」と判明)。
 *
 * ⚠ 直す前は描画の購読の中で書いていた ── 購読は復元より**前**に張られるので、boot の
 *   最初の state(空)を '' として書き、そのあと `loadSplitLids()` が空を読んでいた。
 *   実ブラウザの観測点は `tests/smoke/split-frames.smoke.spec.ts`「開き直しても留まったまま」
 *   (直す前の dist で赤)。ここは原文 pin ── 弱いと自覚して使う。
 */
describe('横に留めた並びの憶え方(#505 段②)', () => {
  const code = MAIN.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  it('🔴 憶える購読(saveSplitLids)は、復元(loadSplitLids)の後に張る', () => {
    const load = code.indexOf('loadSplitLids(');
    const save = code.indexOf('saveSplitLids(');
    expect(load, '復元が無い').toBeGreaterThan(-1);
    expect(save, '憶える口が無い').toBeGreaterThan(-1);
    expect(save, '復元より前に憶え始めている(boot の空の並びで上書きしてから読む)').toBeGreaterThan(
      load,
    );
  });

  it('🔴 起点は復元した後の state(最初の state を「変わった」と読まない)', () => {
    expect(code).toMatch(/let lastSplit = dispatcher\.getState\(\)\.splitLids;/);
  });

  /**
   * 🔴 **付箋の台帳は、可搬単一 HTML ではバンドルごとに切る**
   *   (#685 着地前レビュー ⚠5、2026-09-04)。
   *
   * ⚠ 可搬単一 HTML は `file://` で開かれ **origin が全部 `file://` に潰れる**
   *   (`store-proxy.ts` に実測つきで書いてある)。台帳の鍵は `lid` なので、
   *   切らないと**別のバンドルの窓**が「すでに開いています」と断り、
   *   `raise` が**別の HTML の窓**を手前に出す。
   * ⚠ store proxy は既に `bundleChannelName` で切っている ── 片方だけ切らない。
   */
  it('🔴 付箋の台帳の放送路は、バンドルごとに切る', () => {
    const at = MAIN.indexOf('createNoteRegistry({');
    expect(at, '台帳の配線が無い').toBeGreaterThan(-1);
    const site = MAIN.slice(Math.max(0, at - 600), at + 400);
    expect(site, '放送路の名前をバンドルで切っていない(別の HTML の窓と混ざる)').toContain(
      'portable.bundle.id',
    );
  });

  /**
   * 🔴 **`pagehide` では放送路を閉じない**(#685 着地前レビュー ⚠2)。
   *
   * ⚠ `pagehide` は **bfcache へ入るときにも飛ぶ**(この repo の実測 ──
   *   `window-close.ts`。そこで不可逆な後始末をして**アプリが真っ白になった**事故が
   *   記録されている)。⚠ 閉じると、戻ってきた窓は名乗れず、`postMessage` が
   *   `InvalidStateError` を投げ、**state listener 経由で dispatch ごと落ちる**。
   */
  it('🔴 pagehide では名乗りを出すだけ(放送路は閉じない)', () => {
    const at = MAIN.indexOf("addEventListener('pagehide', () => noteRegistry");
    expect(at, '付箋の台帳の pagehide 配線が無い').toBeGreaterThan(-1);
    expect(
      MAIN.slice(at, at + 120),
      'pagehide で放送路を閉じている(bfcache から戻ると壊れる)',
    ).toContain('noteRegistry.leave()');
  });

  /**
   * 🔴 **付箋の配線 2 つ**(#685 着地前レビュー、2026-09-04)。
   * ⚠ **弱い pin だと自覚して使う** ── `main.ts` はどの unit からも実行されず、
   *   どちらも smoke では**時間に依る**(塞がれた回を作れない / 合図が返る速さで
   *   順番が入れ替わる)。振る舞いは `note-window-registry.test.ts` が見ている。
   */
  it('🔴 開けなかったら見込みを外す(塞がれたノートを二度と開けなくしない)', () => {
    const at = MAIN.indexOf('noteRegistry.reserve(');
    expect(at, '見込みを取る配線が無い').toBeGreaterThan(-1);
    expect(
      MAIN.slice(at, at + 1600),
      '開けなかったときに見込みを外していない(そのノートは 10 秒開けなくなる)',
    ).toContain('noteRegistry.release(');
  });

  it('🔴 消すのは自分が出した字のときだけ(2 度押しの理由を消さない)', () => {
    const at = MAIN.indexOf('notify: (message) => {');
    expect(at, '付箋の notify 配線が無い').toBeGreaterThan(-1);
    expect(
      MAIN.slice(at, at + 260),
      '誰の字でも消している(1 枚目の成功が、2 度押しの理由を読む前に消す)',
    ).toContain('VIEW_WINDOW_OPENING');
  });

  /**
   * 🔴 **「探す」から運ぶ語の配線 3 つ**(#1102 段①)。
   * ⚠ **弱い pin だと自覚して使う** ── `main.ts` は unit から実行されない。語が途中で落ちても
   *   窓は開くので、**画面は正しく見える**(塗られないだけ ── いちばん気づけない形)。
   *   継ぎ目ごとの振る舞いは `search-jump-wiring.test.ts` が本物どうしで見ている。
   */
  it('🔴 「探す」の語: 新しい窓の URL に載せる / 開いている窓へ頼む / 開いた窓が受ける', () => {
    const body = codeOnly(MAIN);
    // ① 新しい窓へ: `openViewInWindow` の deps に `find` を渡している
    const open = body.indexOf('noteRegistry.reserve(');
    expect(open, '付箋を開く配線が無い').toBeGreaterThan(-1);
    expect(body.slice(open, open + 1600), '新しい窓の URL に語を載せていない').toContain(
      '...(find === undefined ? {} : { find })',
    );
    // ② 開いている窓へ: 前に出す頼みに語を添える
    expect(body, '開いている窓への頼みに語を添えていない').toContain(
      'noteRegistry.raise(lid, find)',
    );
    // ③ 開いた窓が受ける: 住所の語を、選んだ後で SEARCH_JUMP_START にする
    const jump = body.indexOf('searchJump: (lid, find) =>');
    expect(jump, '開いた窓が語を受ける配線が無い').toBeGreaterThan(-1);
    expect(body.slice(jump, jump + 200), '受けた語で塗りを始めていない').toContain(
      "type: 'SEARCH_JUMP_START'",
    );
    // ④ 頼まれた窓も、前に出すだけで終わらず、塗って送る
    expect(body, '頼まれた窓が語を受けていない').toContain('jumpFromRaise?.(find)');
  });

  /**
   * 🔴 **PC タブの vCard の配線 3 つ**(#1264 §1)。
   * ⚠ **弱い pin だと自覚して使う** ── `main.ts` は unit から実行されない。3 つとも外しても
   *   画面は動いて見える(戻せない / 2 回目に別の枚を見る / 2 回目に面へ送らない)。
   *   実ブラウザの動きは `launched-md.smoke.spec.ts` が見る。
   * 🔑 **`importContact` の塊だけ**を切って見る(file 全体の `toContain` は別の配線に救われる)。
   */
  it('🔴 vCard の取込: 取り消しの記憶 / 最初の 1 枚の lid / 2 回目に連絡先へ送る', () => {
    const body = codeOnly(MAIN);
    const at = body.indexOf('importContact: async (file) => {');
    expect(at, 'importContact の配線が無い').toBeGreaterThan(-1);
    const end = body.indexOf('return got.first;', at);
    expect(end, 'importContact の塊を切り出せない').toBeGreaterThan(at);
    const block = body.slice(at, end);
    expect(block, '取り込んだ分を「取り込みを戻す」の対象に積んでいない').toContain('importUndo.remember(lids)');
    expect(block, '憶える lid が最初の 1 枚でない').toContain('lids[0]');
    expect(block, 'handle を渡すと vCard が書き戻しの相手になる').not.toContain('launched.remember');
    // 連絡先へ送る口は塊のすぐ後ろ(`wait:` の前)に在る
    const next = body.indexOf('wait:', end);
    expect(next, 'openContacts の続きを切り出せない').toBeGreaterThan(end);
    expect(body.slice(end, next), '2 回目に連絡先のタブへ送っていない').toContain(
      "openContacts: () => services.setBrowse?.('contacts')",
    );
  });

  it('🔴 端末間の同期(#2000 段 3): 取り込みの後に、一覧と一緒に色ラベル・ピン留めの写しも読み直す / 同期フォルダの配線', () => {
    const at = MAIN.indexOf('const syncDeps = async (): Promise<SyncDeps> => {');
    expect(at, 'syncDeps が見つからない').toBeGreaterThan(0);
    const body = codeOnly(MAIN.slice(at, MAIN.indexOf('\n  };', at)));
    const reload = body.slice(body.indexOf('reload:'), body.indexOf('confirmAction:'));
    expect(reload, '一覧を読み直していない').toContain('reloadSnapshot(dispatcher, cid, loadSnapshot)');
    expect(reload, '取り込みで変わったピン留めを画面に出さない').toContain('reloadNotePins()');
    expect(reload, '取り込みで変わった色ラベルを画面に出さない').toContain('reloadNoteLabels()');
    const code = codeOnly(MAIN);
    // 同期フォルダ: 入 / 切に合わせる・画面に戻ったら回す・設定の画面へ姿を渡す・記録を消したら自分の古いファイルを片付ける
    expect(code).toContain('void syncFolder.onEnabledChanged();');
    expect(code).toContain('syncFolder.onVisible()');
    // 🔴 復帰の合図は visibilitychange と pageshow の両方を張る 1 本の口から(#2146 段 1)
    // 🔴 AI ピア連携(#2160 段 2)の実体も同じ口で見る
    expect(code).toContain('watchSyncResume(window, document, () => {\n    syncFolder.onVisible();\n    syncAi.onVisible();\n  });');
    // 🔴 差分ファイルは共有シート(対応端末)→ ダウンロードの順で渡す(#2146 段 1)
    expect(code).toContain("deliver: (name, blob) => shareOrDownload(name, blob, { title: '差分ファイル' }),");
    expect(code).toContain('appSyncFolderView.attach(() => syncFolder.view())');
    expect(code).toContain('await syncFolder.forgetRecords()');
  });

  /**
   * 🔴 **AI ピア連携(#2160 段 2)の配線** ── 統合 test(`sync-ai-channel.test.ts`)は配線を写した rig を通すので、
   *   `main.ts` の配線を壊しても緑のまま(着地前レビュー should-fix 1)。保存の名前・確認の系統・同じ置き場の門(両向き)・範囲を原文で pin する。
   */
  it('🔴 AI ピア連携の実体は、保存の名前・確認の系統・範囲・同じ置き場の門(両向き)で通常の同期と分かれている', () => {
    const code = codeOnly(MAIN);
    const block = (head: string): string => {
      const at = code.indexOf(head);
      expect(at, `${head} が無い`).toBeGreaterThan(-1);
      return code.slice(at, code.indexOf('\n  });', at));
    };
    const normal = block('const syncFolder: SyncFolder = new SyncFolder({');
    const ai = block('const syncAi: SyncFolder = new SyncFolder({');
    const aiDeps = code.slice(code.indexOf('const syncAiDeps = async'), code.indexOf('const syncAi: SyncFolder'));
    // 保存の名前(認証情報・暗号化キー・記録・排他)── 通常の cid を使わない
    expect(ai).toContain('cid: () => aiChannelStorageKey(cid),');
    expect(normal).toContain('cid: () => cid,');
    // 確認の系統(名乗りに依らず毎回確認する)── 通常の同期には付けない
    expect(ai).toContain("channel: 'ai',");
    expect(normal).not.toContain("channel: 'ai'");
    // 設定・履歴・記録の名前の分離
    expect(ai).toContain('enabled: () => appSyncAiEnabled.enabled(),');
    expect(ai).toContain('history: appSyncAiHistory,');
    expect(ai).toContain("markScope: 'ai:',");
    expect(ai).toContain('build: async (target) => buildSyncDiff(await syncAiDeps(true), target),');
    expect(ai).toContain('applySyncDiff(await syncAiDeps(auto), diff, name');
    // 範囲は AI の範囲(通常の選択同期を読まない)
    expect(aiDeps).toContain('scope: () => aiScopeOverride(appSyncAiScope.scope()),');
    expect(aiDeps).toContain('appSyncAiScope.add(lids);');
    expect(aiDeps).toContain('enabled: () => appSyncAiEnabled.enabled(),');
    // 同じ置き場の門(両向き)
    expect(ai).toContain('const other = syncFolder.currentPlace();');
    expect(ai).toContain('SYNC_AI_SAME_PLACE_REFUSAL');
    expect(normal).toContain('const other = syncAi.currentPlace();');
    expect(normal).toContain('SYNC_NORMAL_SAME_PLACE_REFUSAL');
    // 端末間の同期をオフにする確認は、AI ピア連携の入 / 切で字を選ぶ(AI がオンの間は削除の記録が残る)
    expect(code).toContain("const ok = await ask(syncOffConfirm(appSyncAiEnabled.enabled()), { okLabel: 'オフにする', cancelLabel: 'やめる' });");
  });
});
