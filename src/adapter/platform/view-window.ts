/**
 * 🔴 **組み込みアプリを別窓で開く**(#300 段③、2026-08-22)。
 *
 * > 「**組み込みのアプリに関しては全て別窓で作業したい Office みたいに!**」
 * > 「**メインの PKC の機能を阻害する方向で PKC のセンターペインを占有するなって話**」
 * > (user 要望 2026-08-21 / 指摘 2026-08-22)
 *
 * ## なぜ「中央の面」ではいけないのか
 *
 * カレンダー / やることの板 / 2 ペインは `ViewMode` = **中央の面**なので、開くと
 * **本文が消える**。user は「アプリを見たかった」だけで「本文を閉じたかった」わけでは
 * ない。⚠ しかも帰り道は「同じタイルをもう一度押す」だけで、それを知っているのは
 * 実装した本人だけだった。
 *
 * ## 🔴 開き方は `noopener`(段① と段③ の実測で決めた)
 *
 * | | `noopener` | 後から `opener` を切る |
 * |---|---|---|
 * | follower になる / 昇格する | ✅ / ✅ | ✅ / ✅ |
 * | 2 枚目の増分 | +31.7 MB / **プロセス +1** | +17.2 MB / プロセス +0 |
 * | 閉じたときに還る量 | **−32.2 MB** | **−4.6 MB** |
 *
 * 🔑 後者は同じ browsing context group に残る = **同じ renderer プロセスを共有**する。
 * 増分は小さく見えるが ①**閉じても還らない**(開け閉めするほど積む)
 * ②**メインスレッドを共有する**(カレンダーの描画が本文の打鍵と取り合う)。
 * ⚠ user 不可侵指示は「**効くのは定常 / もっさりだと嫌**」なので、こちらを取らない。
 *
 * ## 🔴 だから「開けたか」が分からない ── 合図を持たせて返させる
 *
 * ⚠ `noopener` は戻り値が**常に `null`** なので、ポップアップが塞がれても分からない
 * (`launch-tile.ts` が URL タイルで既に測って諦めている ── 見分ける形にすると
 * referrer が漏れる)。
 * 🔑 だがこの窓は**同一 origin の PKC 自身**である。だから**こちらが渡した
 * 1 回限りの合図**(URL の `w=`)を、開いた窓に**起動の最初で放送させる**。
 *
 * ⚠ **初稿は「PKC が起動時に撒く名乗り(`hello` / `holder-here`)を待つ」だった。
 *   着地前レビューが誤爆経路を 4 つ数え上げて否定した** ── docstring に書いてあったのは
 *   1 つだけだった:⑴ 別のタブが起動した ⑵ その返答(`holder-here`)
 *   ⑶ **自タブの昇格**(待っている間に本体タブが閉じる)
 *   ⑷ **「別のタブで開いています…」の待機画面が 2 秒ごとに再接続する**。
 *   ⚠ 誤爆すると「開いた」と読むので**退避も理由も出ない = 完全に無言の dead click**
 *   になる(この repo がいちばん嫌う形)。🔑 合図なら**自分の窓しか答えられない**。
 *
 * 🔑 **待つのは失敗したときだけ痛い形にする**:
 * - 開く → **中央の面は触らない**(成功すれば本文はそのまま = user が望んだ形)
 * - 合図が返らなかったら → **そのとき初めて**中央の面で開き、理由を出す(段⑤ の退避先)
 *
 * ⚠ 逆(先に面を開いて、合図が返ったら閉じる)にすると、**成功した回に面が一瞬ちらつく**。
 */
import { formatViewDeepLink } from '../../features/link/permalink';
import type { Broadcaster } from './storage/store-proxy';
import type { ViewMode } from '../state/app-state';
import { appWindowFeatures, type AppOpenTarget } from '../../features/launcher/open-target';

/**
 * 合図が返るのを待つ猶予。⚠ **失敗した回だけ**この時間がかかる。
 *
 * 🔑 **実測で決めた値である**(2026-08-22、`tests/probe/run-view-window-probe.mjs`)──
 * 合図は `main.ts` の**いちばん最初**(storage の初期化より前)で放送するので、
 * かかるのは「窓が出て bundle が動き出すまで」だけである。
 * ⚠ 数字は probe の docstring に置く(ここへ書き写すと二重帳簿になる)。
 */
export const VIEW_WINDOW_ANNOUNCE_MS = 4500;
/*
 * 🔴 2500 → 4500(依頼 220、Gemini 回答「4〜5 秒程度」)。動きの遅い端末では 2.5 秒を過ぎてから窓が出ることがあり、
 *   そのとき「止められた」と言い切ると、あとから窓が開いて同じノートの窓が 2 枚になる。待つのは失敗した回だけ。
 */

/** 合図をやり取りする放送路。⚠ store の protocol とは**別にする**(混ぜない)。 */
export const VIEW_WINDOW_CHANNEL = 'pkc3-view-window';

/** 合図の便りの種別。⚠ 名前を付ける ── 将来この路に別の便りが乗っても取り違えない。 */
export const VIEW_WINDOW_OPEN = 'view-window-open';

/**
 * 🔴 **窓の開き方は 1 か所に持つ**(#685 着地前レビュー M2、2026-09-04)。
 *
 * ⚠ 直す前は `main.ts` の **2 か所**が別々に `'noopener'` と書いており、
 *   **`tests/` に `noopener` は 1 件も無かった**(probe だけ ── あれは CI で走らない)。
 *   つまり片方から落としても**全 test 緑のまま出荷される**。
 * 🔴 落ちたときに戻ってくるのは、いちばん気づけない形である ── 窓は開くので
 *   画面は正しく見え、変わるのは**閉じても常駐が還らない**ことだけ
 *   (上の実測表:−32.2 MB → −4.6 MB)。マニュアルの
 *   「閉じたぶんのメモリも戻ります」が**静かに嘘になる**。
 * 🔑 だから**値と、それを使う口の両方**をここに置き、`main.ts` は呼ぶだけにする。
 */
export const VIEW_WINDOW_FEATURES = 'noopener';

/**
 * 🔴 **別窓を開く(既定の実装)。** ⚠ `main.ts` の呼び側はこれを渡す ──
 * 手で `window.open` を書かない(上の理由)。
 * ⚠ 戻り値は捨てる ── `noopener` は**常に `null`** なので、開けたかは合図で見る。
 */
export function openViewWindowUrl(url: string, target: AppOpenTarget = 'tab'): void {
  // 🔴 `target` は右クリックで選んだ「その 1 回だけ」の開き方(依頼 69-B4)。⚠ `noopener` は必ず残す
  window.open(url, '_blank', appWindowFeatures(target, VIEW_WINDOW_FEATURES));
}

/**
 * 🔴 **付箋は細い窓で出す**(#685、user 裁定 2026-09-04)。
 *
 * > 「**細い窓で出す**(幅 420 / 高さ 720 くらい)── 題名・本文・追記欄が
 * > 縦に 1 枚で並び、そのまま追記欄に書ける」
 *
 * ⚠ 直す前は**大きさを 1 つも渡していなかった**ので、押すと
 *   「もう 1 個の PKC」(一覧・本文・情報の 3 列)が既定の大きさで出ていた ──
 *   付箋にするには「窓の端を掴んで 720px より細くする」という
 *   **教わらないと絶対に分からない一手**が要った。
 * 🔑 **`noopener` は失われない**(2026-09-04 実測)── 寸法を渡しても戻り値は
 *   `null` のままで、別プロセス化と「閉じたら還る」は保たれる。
 *   ⚠ 一方で**名前で使い回すことはできない**(同じ実測:`noopener` を付けると
 *   名前が無視され、2 度目も新しい窓が開く)。
 */
export const NOTE_WINDOW_SIZE = { width: 420, height: 720 } as const;

/** ずらす幅と、ずらしを一巡させる枚数。⚠ 3 枚目が 1 枚目に重ならないために要る。 */
export const NOTE_WINDOW_STEP = 32;
export const NOTE_WINDOW_RING = 8;

/**
 * 🔴 **n 枚目の付箋を、どこにどの大きさで出すか**。
 *
 * ⚠ **画面より大きくしない / 画面の外へ出さない** ── 小さな画面では
 *   「開いたのに端が見えない」になる(掴んで動かす手が要る)。
 * 🔑 純粋な関数にして unit で見る ── `main.ts` はどの test からも実行されない。
 */
export function noteWindowFeatures(
  nth: number,
  avail: { readonly width: number; readonly height: number },
): string {
  const width = Math.min(NOTE_WINDOW_SIZE.width, Math.max(1, avail.width));
  const height = Math.min(NOTE_WINDOW_SIZE.height, Math.max(1, avail.height));
  const step = (((nth % NOTE_WINDOW_RING) + NOTE_WINDOW_RING) % NOTE_WINDOW_RING) * NOTE_WINDOW_STEP;
  const left = Math.max(0, Math.min(40 + step, avail.width - width));
  const top = Math.max(0, Math.min(40 + step, avail.height - height));
  return `${VIEW_WINDOW_FEATURES},width=${width},height=${height},left=${left},top=${top}`;
}

/** この窓がこれまでに開いた付箋の枚数。⚠ ずらす位置を決めるためだけに数える。 */
let notesOpened = 0;

/**
 * 🔴 **付箋を開く(既定の実装)。** ⚠ `main.ts` はこれを渡す。
 * ⚠ 画面の大きさが読めない箱では、`window.screen` を持たない前提へ落とす。
 */
export function openNoteWindowUrl(url: string): void {
  const avail =
    typeof screen === 'object' && screen !== null
      ? { width: screen.availWidth, height: screen.availHeight }
      : { width: NOTE_WINDOW_SIZE.width, height: NOTE_WINDOW_SIZE.height };
  window.open(url, '_blank', noteWindowFeatures(notesOpened++, avail));
}

/** ⚠ 差し替えられるようにしておく(test は本物の放送を持たずに通す)。 */
export type MakeChannel = (name: string) => Broadcaster;

function openChannel(make: MakeChannel | undefined): Broadcaster | null {
  if (make !== undefined) return make(VIEW_WINDOW_CHANNEL);
  if (typeof BroadcastChannel !== 'function') return null;
  return new BroadcastChannel(VIEW_WINDOW_CHANNEL) as unknown as Broadcaster;
}

export interface ViewWindowDeps {
  /** 窓を開く。⚠ `noopener` で開くこと(戻り値は見ない ── 常に `null`)。 */
  readonly open: (url: string, target?: AppOpenTarget) => void;
  /** 右クリックで選んだ「その 1 回だけ」の開き方(依頼 69-B4)。無ければ今までどおり。 */
  readonly openTarget?: AppOpenTarget;
  /** 断片を除いたいまのアドレス。 */
  readonly baseUrl: () => string;
  /**
   * 🔴 **いま見ていたノート**(#300 段③ の直し、2026-08-22)。⚠ **連れて行く** ──
   * 渡さないと、別窓のカレンダーは「日を押す前に、左の一覧からノートを選んで
   * ください」で立ち上がる(= **その窓では日付を付けられない**)。動線レビューが
   * 「さっきまで読んでいたノートを探し直させている」として拾った当の穴である。
   * ⚠ `null` を返してよい(何も選んでいないときは連れて行くものが無い)。
   */
  readonly selected: () => { containerId: string; lid: string } | null;
  /** 1 回限りの合図を作る。⚠ test は固定値を返す。 */
  readonly newToken: () => string;
  /**
   * 合図 `token` が返るのを `ms` まで待つ。返ったら `true`。
   * ⚠ **`open` より前に呼ぶ**(購読を張ってから開く ── 取りこぼさない)。
   */
  readonly waitForOpen: (token: string, ms: number) => Promise<boolean>;
  /**
   * 退避:中央の面で開く(段⑤)。
   * 🔴 **開けたかを返す** ── 編集中は `SET_VIEW_MODE` が断られる
   * (`app-state.ts` の「編集中は…を開けません」)ので、返り値を見ずに
   * 「この画面で開きました」と言うと**嘘になる**(着地前レビュー 6)。
   */
  readonly openInPane: (view: ViewMode) => boolean;
  /**
   * 🔴 **その面に、中央を奪わない退避先(左の列のタブ / 左の欄)が在るか**(#1087)。
   * ⚠ 無いなら**中央の面へ退避しない**(`fallback`)── 本文が消える。理由だけ出す。
   *   判定は `browse-mode.ts` の `hasPaneHome` の 1 か所(ここは呼ぶだけ)。
   * ⚠ 省略できない ── 省略できるようにすると、渡し忘れた配線だけ「塞がれたら中央を奪う」に戻る。
   */
  readonly hasPaneHome: (view: ViewMode) => boolean;
  /**
   * 🔴 **左に居場所が無い面(2 ペイン / SQL / Office …)を、中央で開いてよいかを 1 回だけ聞く**(依頼 147。Gemini の回答「推薦どおり」= ③)。
   * 別のウィンドウが開けなかったとき、黙って中央へ落とすと読んでいた本文が隠れる。**聞いて「開く」を選んだ人だけ**中央で開く
   * (どうしても使いたい人が使え、本文が黙って隠れることも無い)。「やめる」は理由だけ出す(今までどおり)。
   * ⚠ 省略 = 聞かずに理由だけ出す(今までどおり ── 渡さない配線の動きを変えない)。`openCentered` と対で渡す。
   */
  readonly askOpenCentered?: (message: string) => Promise<boolean>;
  /** 中央の面で開く(聞いて「開く」と答えた後だけ撃つ)。開けたかを返す(編集中は断られる)。 */
  readonly openCentered?: (view: ViewMode) => boolean;
  /** 理由を画面へ出す。 */
  readonly fail: (message: string) => void;
  /**
   * 🔴 **押した瞬間に「開いています…」と出す口**(#685 動線レビュー 欠陥 7、2026-09-04)。
   *
   * ⚠ 直す前は、**押してから 2.5 秒**(`VIEW_WINDOW_ANNOUNCE_MS`)画面が
   *   1 ドットも動かなかった ── ポップアップを止めている人には
   *   「効いていない」に見えるので、**その間にもう一度押す**。許可を出した後で
   *   **2 枚開く**(付箋には退避先が無いので、無反応 2.5 秒だけが残る)。
   * 🔑 開けたら**その場で消す**(実測 90〜154ms なので、成功した回は一瞬だけ出る)。
   * ⚠ 省略可 ── 渡さない配線(古い test)では今までどおり黙る。
   */
  readonly notify?: (message: string) => void;
  /**
   * 🔴 **「探す」で当たった語**(#1102 段①)。付箋(ノートを開く窓)では、
   * 開いた窓が、本文の中の当たった所へ送って塗る。**使ったら窓がアドレスから外す**。
   * 🔴 探す面(`view === 'search'`)では、開いた窓が欄にこの語を入れる(#2216 の 5)。
   * ⚠ 省略可 ── 渡さなければ、これまでどおり(語を運ばない)。
   */
  readonly find?: string;
  /**
   * 🔴 **予定の面を「週」で開く**(#855 段 A-2)。⚠ 面が `schedule` のときだけ使う。
   * 窓が出なかったときの退避は**しない**(左の列は狭くて 7 日を並べられない ── 理由だけ出す)。
   */
  readonly schedule?: { readonly mode: 'week' | 'month'; readonly day: string | null };
}

/**
 * 🔴 **ポップアップを止められたとき、許可の出し方**(#1087)。外部リンクの案内(`popup-hint.ts` の
 * `POPUP_HINT_TEXT`)と**同じ字**にする ── 場面ごとに言い方が違うと、同じ操作の案内に見えない。
 * 画面の字なので、`popup-hint.ts` はここから組む(1 か所)。
 */
export const POPUP_ALLOW_STEP = 'アドレスバーの右端でポップアップを許可してください';

/**
 * 押した瞬間に出す字。⚠ **理由(`fail`)とは別の行**である(消える側)。
 *
 * 🔴 **「開いています」と言わない**(#685 動線レビュー 欠陥 4、2026-09-04)。
 * ⚠ 2 枚目を止めたときの字(「このノートは、すでに別のウィンドウで開いています」)と
 *   **同じ行に出る**ので、「で開いています」だと**もう在る**としか読めない ──
 *   まだ何も開いていないのに、user は在りもしない窓を探しに行く。
 * 🔑 こちらは**これから開く**側なので「**を開いています**」にする。
 */
export const VIEW_WINDOW_OPENING = '別のウィンドウを開いています…';

/**
 * 合図が返らなかったときの理由(依頼 220)。🔴 **「ブロックされた」と言い切らない** ── 動きの遅い端末では
 * 案内のあとに窓が開くことがある。言い切ると、開いた窓を見て「嘘だった」と読まれ、もう一度押して 2 枚になる。
 * ⚠ 続く許可の手順(`POPUP_ALLOW_STEP`)は各退避の文が足す ── 「開かないとき」の話であることは、ここで言う。
 */
export const VIEW_WINDOW_SLOW = '開くのに時間がかかっています。開かないときはポップアップの設定を確かめてください';

/** どこで開いたか。⚠ 呼び側が数えるためではなく、**test の観測点**として返す。 */
export type ViewWindowResult = 'window' | 'pane';

/**
 * 面を別窓で開く。開けなければ中央の面へ退避して理由を出す。
 *
 * ⚠ **窓の使い回しはしない**(#300 段③ の裁定)── 同じタイルを 2 回押したら
 * 2 枚開く。PKC3 の面は 2 枚あってよい(Office の heartbeat は 1 窓 750MB を
 * 2 枚立てないための仕掛けで、こちらには要らない)。
 *
 * 🔴 **退避は「開く」であって「トグル」ではない**(着地前レビュー 1)。
 * ⚠ 初稿は退避を `nextViewMode` に通していたので、**塞がれて反応が無いから
 * もう一度押した**回に 2 本目の退避が走り、**開いたばかりの面を閉じて**
 * 「この画面で開きました」と言っていた。⚠ `Alt+6` で 2 ペインを開いてから
 * タイルを押しても同じ(既にその面に居ると閉じる)。
 */
export async function openViewInWindow(
  view: ViewMode | null,
  deps: ViewWindowDeps,
): Promise<ViewWindowResult> {
  const token = deps.newToken();
  const here = deps.selected();
  const url = formatViewDeepLink(deps.baseUrl(), view, {
    ...(here === null ? {} : { containerId: here.containerId, entry: here.lid }),
    token,
    ...(deps.find === undefined ? {} : { find: deps.find }),
    ...(deps.schedule === undefined ? {} : { schedule: deps.schedule }),
  });
  if (url === null) {
    /**
     * ⚠ 組めないのは base に `#` が残っているとき ── **黙って本文で開かない**。
     * 🔴 **付箋(`view === null`)のときは、ノートが渡っていない場合も来る**
     *   (#685 段②)── そのときも同じで、理由を出して終わる。
     */
    fallback(view, deps, '別のウィンドウを開けませんでした');
    return 'pane';
  }
  // 🔑 **聞く耳を先に張ってから開く** ── 逆にすると、速い窓の合図を取りこぼす
  const answered = deps.waitForOpen(token, VIEW_WINDOW_ANNOUNCE_MS);
  deps.open(url, deps.openTarget);
  // 🔴 **押したことを画面に返す**(上の `notify`)── 待つのは失敗した回だけだが、
  //    その回は 2.5 秒まるごと無反応になる
  deps.notify?.(VIEW_WINDOW_OPENING);
  if (await answered) {
    // ⚠ 開けたら消す ── 出しっぱなしにすると「まだ開いていない」と読まれる
    deps.notify?.('');
    return 'window';
  }
  deps.notify?.('');
  // 🔑 合図が返らなかった = 窓が出ていない。**ここで初めて**中央の面を使う
  fallback(view, deps, VIEW_WINDOW_SLOW);
  return 'pane';
}

/**
 * 退避して理由を出す。
 * ⚠ **文言は「実際に起きたこと」で分ける** ── 面が開かなかった回に
 * 「この画面で開きました」と言うと、user は**開いていない面を探す**。
 */
function fallback(view: ViewMode | null, deps: ViewWindowDeps, why: string): void {
  /**
   * 🔴 **「週」には退避先が無い**(#855 段 A-2)。⚠ 左の列の予定は狭くて 7 日を並べられないので、
   *   開いたと言わない(「この画面で開きました」は嘘になる)── 見せ方も変えない。理由だけ出す。
   */
  if (deps.schedule !== undefined) {
    // ⚠ 月も同じ入口を通る ── 押した見方の名前で言う(#1087)
    deps.fail(`${why}。${deps.schedule.mode === 'month' ? '月' : '週'}で見るには、${POPUP_ALLOW_STEP}`);
    return;
  }
  /**
   * 🔴 **付箋には退避先が無い**(#685 段②、2026-09-04)。
   *
   * ⚠ 面(カレンダー等)は「窓が開かなかったら中央の面で開く」が退避になるが、
   *   付箋が開こうとしているのは**いま読んでいるそのノート**である ──
   *   **もう画面に出ている**ので、退避先が存在しない。
   * 🔑 だから**理由だけ出す**。⚠ 「この画面で開きました」と言うと**嘘**になる
   *   (何も開いていない)。
   */
  if (view === null) {
    deps.fail(`${why}。別のウィンドウで開くには、${POPUP_ALLOW_STEP}`);
    return;
  }
  /**
   * 🔴 **左に居場所が無い面(2 ペイン / SQL …)は、中央へ落とさない**(#1087。CLAUDE.md の裁定
   *   「別窓が塞がれたときの退避先を、中央にしない」)。⚠ 中央に開くと、読んでいた本文が消える。
   *   「ポップアップを止めている user だけ本文が消える」という、いちばん再現しない形の実害になる。
   * 🔑 理由と許可の出し方だけ出す(付箋・週と同じ形)。「この画面で開きました」とは言わない(開いていない)。
   */
  if (!deps.hasPaneHome(view)) {
    const reason = `${why}。別のウィンドウで使うには、${POPUP_ALLOW_STEP}`;
    const { askOpenCentered, openCentered } = deps;
    if (askOpenCentered === undefined || openCentered === undefined) {
      deps.fail(reason);
      return;
    }
    // 🔴 聞く(依頼 147)── 本文が隠れることと、やめたときの許可の出し方を、押す前に言う
    void askOpenCentered(
      `${reason}。いま読んでいる本文の代わりに、この画面の中央で開きますか?(開いている間、本文は隠れます)`,
    ).then((yes) => {
      if (!yes) {
        deps.fail(reason);
        return;
      }
      if (!openCentered(view))
        deps.fail(
          `${why}。この画面で開くなら、編集を保存するか、編集をやめてから、もう一度お試しください(別のウィンドウで使うには、${POPUP_ALLOW_STEP})`,
        );
    });
    return;
  }
  const landed = deps.openInPane(view);
  deps.fail(
    landed
      ? `${why}(この画面で開きました)。別のウィンドウで使うには、${POPUP_ALLOW_STEP}`
      : // 🔴 編集中で中央にも開けなかった回も、許可の話を先に言う(#1087 の見直し 2026-10-13)── 直す前は
        //    「編集を終えてから」だけで、言われたとおり押し直すとまた塞がれ、許可の話は 2 回目に初めて出た
        `${why}。別のウィンドウで使うには、${POPUP_ALLOW_STEP}(この画面で開くなら、編集を保存するか、編集をやめてから、もう一度お試しください)`,
  );
}

/**
 * 🔴 **自分が渡した合図が返るのを待つ**(既定の実装)。
 *
 * ⚠ 見るのは**種別と合図の一致**だけ ── 「何か放送が来た」で真にすると、
 * 背面のタブの保存や別のタブの起動で「開いた」と誤読する(冒頭の誤爆経路)。
 */
export function waitForViewWindow(
  token: string,
  ms: number,
  makeChannel?: MakeChannel,
): Promise<boolean> {
  const ch = openChannel(makeChannel);
  // ⚠ 放送路が無い環境では**見分けられない** ── 退避すると「開いているのに
  //    面まで奪う」ことになるので、開いた側に倒す
  if (ch === null) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const done = (answer: boolean): void => {
      clearTimeout(timer);
      ch.close();
      resolve(answer);
    };
    const timer = setTimeout(() => done(false), ms);
    ch.onmessage = (ev: MessageEvent) => {
      const wire = ev.data as { kind?: unknown; token?: unknown } | null;
      if (wire?.kind === VIEW_WINDOW_OPEN && wire.token === token) done(true);
    };
  });
}

/**
 * 🔴 **開いた窓が「出ましたよ」と返す**(#300 段③ の直し)。
 *
 * ⚠ **起動のいちばん最初に呼ぶ** ── storage の初期化を待ってから放送すると、
 * 開けているのに待ち時間を使い切って**退避してしまう**(そして本文が消える =
 * user の苦情そのものの再現)。
 */
export function announceViewWindow(token: string, makeChannel?: MakeChannel): void {
  const ch = openChannel(makeChannel);
  if (ch === null) return;
  ch.postMessage({ kind: VIEW_WINDOW_OPEN, token });
  ch.close();
}

/**
 * 🔴 **アプリの窓で `× 閉じる` を押したら、窓ごと閉じる**(#300 段③ の直し、2026-08-22)。
 *
 * ⚠ 直す前は、別窓のカレンダーで `× 閉じる` を押すと **`SET_VIEW_MODE 'detail'`**
 * が飛ぶだけだった ── **窓は残り、そこに「本文」が出る**。user から見ると
 * 「アプリを閉じたら、なぜか PKC がもう 1 つ増えた」である
 * (しかもその窓の左列からタイルを押せば 3 枚目が開く)。動線レビュー §7。
 *
 * ## 🔴 「閉じられる窓」かは**実測で決めた**
 *
 * `window.close()` は**script で開いた窓**にしか効かない(HTML 仕様
 * script-closable)。⚠ `noopener` で開いた窓もその仲間かは仕様の読みが割れるので、
 * **両方の Chromium で測った**(2026-08-22):
 *
 * | 開き方 | `close()` で閉じたか |
 * |---|---|
 * | `window.open(url, '_blank', 'noopener')` | ✅ 閉じた |
 * | `window.open(url, '_blank')` | ✅ 閉じた |
 * | **user が開いた窓(対照群)** | ❌ 閉じない |
 *
 * 🔑 対照群が閉じなかったので、この計器は**空振りしていない**。
 * ⚠ ただし **user がブックマークから開いた窓は閉じられない** ── そのときは
 * 黙って何もしないのではなく、**理由を出して本文へ畳む**(下の `'refused'`)。
 *
 * ## ⚠ 「アプリの窓か」は**断片を握っている間だけ**
 *
 * 🔑 断片(`#pkc?view=…`)から離れた窓は、もう**ふつうの PKC** である
 * (段② の裁定「見ている間は残す。離れたら消す」がそのまま使える)──
 * そこで `× 閉じる` が窓を閉じたら、user は本文の作業ごと失う。
 */
export interface CloseViewWindowDeps {
  /** いま断片が面を指しているか(= この窓はアプリの窓か)。 */
  readonly holding: () => boolean;
  readonly close: () => void;
  /** 閉じたか。⚠ **試した後に読む** ── 「呼べた」は「閉じた」ではない。 */
  readonly isClosed: () => boolean;
}

export type CloseViewWindowResult =
  /** 窓ごと閉じた ── 呼び側は面を畳まない(もう画面が無い)。 */
  | 'closed'
  /** アプリの窓だが閉じられなかった ── 理由を出して本文へ畳む。 */
  | 'refused'
  /** ふつうの窓 ── 今までどおり面を畳むだけ。 */
  | 'not-a-window';

export function closeViewWindow(deps: CloseViewWindowDeps): CloseViewWindowResult {
  if (!deps.holding()) return 'not-a-window';
  deps.close();
  return deps.isClosed() ? 'closed' : 'refused';
}

/** `'refused'` のときに出す理由。⚠ **次に何をすればよいか**まで書く。 */
export const CLOSE_VIEW_WINDOW_REFUSED =
  'このウィンドウはブラウザの制限で閉じられません(ブラウザのウィンドウ枠にある × で閉じてください)。本文に戻りました';

/**
 * ノートの窓で Esc が効かなかったときの理由(#1087)。ノートの窓には「本文に戻る」先が無い
 * (窓そのものが本文)ので、戻ったとは言わず、閉じ方だけを言う。
 */
export const CLOSE_NOTE_WINDOW_REFUSED =
  'このウィンドウはブラウザの制限で閉じられません(ブラウザのウィンドウ枠にある × で閉じてください)';

/**
 * 🔴 **この窓が、どの面のために開いた窓か**を、文書の印にする(#855。Gemini 裁定 = #1163 の
 * コメント 6104130726 の 4)。
 *
 * 予定の窓の左の列には「一覧 / 日 / 週」が出るが、左の「週」は**別のウィンドウを開く**ボタン ──
 * 週の窓の中では、いま見ているこの窓そのものと重なるので隠す(`app.css` が `data-pkc-held-view`
 * を読む)。⚠ 判断は CSS の 1 規則(印を見るだけ)── ここは印を付け外しするだけ。
 * `view === null`(アプリの窓ではない)なら印を外す。
 */
/**
 * 🔴 **メインが入れ替わったときの 1 行**(#1163 の依頼 76 案 A)。
 * ⚠ 予定表などの別のウィンドウは「タブ」ではない ── 開いているのが別のウィンドウなら、そのウィンドウの言葉で言う。
 * 判断はここ(`main.ts` は渡すだけ)。
 */
export function promotedLine(inOwnWindow: boolean): string {
  return inOwnWindow
    ? 'このウィンドウがメインになりました(保存はここから行います)'
    : 'このタブがメインのタブになりました';
}

export const HELD_VIEW_ATTR = 'data-pkc-held-view';
export function markHeldView(el: Element, view: string | null): void {
  if (view === null) el.removeAttribute(HELD_VIEW_ATTR);
  else el.setAttribute(HELD_VIEW_ATTR, view);
}
