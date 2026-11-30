/**
 * 🔴 **紙に出す(= PDF にする)**(#187 の PDF 側、2026-08-23)。
 *
 * ## なぜ「口が無い」と読んでいたか
 *
 * 台帳(#180)は「PDF は**閲覧のみ**(書き出し口が無い)」と書いていたが、
 * ⚠ **探し方が狭かった** ── `app.css` には `@media print` が在り(器をほどく /
 * 一覧と操作子を落とす / `+++` を改頁にする)、`Ctrl+P` を**わざと奪っていない**
 * (`features/keymap.ts`「再読込と印刷はページが横取りできる。奪うと user は
 * 戻し道を見失う」)。つまり**紙は最初から出せた**。
 *
 * 🔑 **無かったのは道ではなく、道しるべである。** 出す口の一覧(書き出す / Word)に
 * PDF が並んでいないので、user は「対応していない」と読んで探すのをやめる ──
 * これは動線の欠落であって、機能の欠落ではない(user 指示 2026-08-22
 * 「その場その場でユーザーが同線をどう捉えるのか…を考えて欲しい」)。
 *
 * ## だからここがやるのは 3 つだけ
 *
 * ① そのノートを**中央の面に開く**(別の面を見ていたら戻す)
 * ② 本文が**届くまで待つ**(届く前に刷ると白紙が出る)
 * ③ ブラウザの印刷を**呼ぶだけ**(PDF にするかは user が印刷画面で選ぶ)
 *
 * ⚠ **依存は 0、配る量の増分も 0** ── PKC2 が同じ判断をしている
 * (「開いて user 操作で印刷確定。0 KB のバンドル増、依存 0」)。
 *
 * ⚠ **`main.ts` に判断を置かない**(CLAUDE.md §2「どの test からも実行されない
 * file に、判断を書かない」)── だから待ちも分岐もここに在り、`main.ts` は
 * 1 行の配線しか持たない。
 */
import { FOLDER_EXPORT_NOTE } from '@features/entry-actions';
import { exportBlockedNote, type AppState, type Dispatchable } from '@adapter/state/app-state';

export interface PrintNoteDeps {
  getState(): AppState;
  dispatch(action: Dispatchable): void;
  /** state が動くたびに呼ぶ。解除の関数を返す(`Dispatcher.onState` と同じ形)。 */
  onState(cb: (s: AppState) => void): () => void;
  /**
   * ブラウザの印刷を開く。🔴 **印刷の画面が閉じるまで待つ Promise を返してよい**(#2131)──
   * 返したら、動かした画面を戻すのは**それが解けてから**(`printUntilClosed`)。`void` を返す形は
   * 「返った時点で閉じている」とみなす(test の差し替え)。
   */
  print(): void | Promise<void>;
  /**
   * 刷る直前の用意(画面の外の図を描き切る)。#1087 ── 図は見えたときにしか描かないので、
   * 待たずに刷ると下の図が原文のまま紙に出る。⚠ 失敗しても刷る(`PREPARE_TIMEOUT_MS` で打ち切る)。
   */
  prepare?(): Promise<void>;
  /**
   * 章の埋め込み(`![x](entry:<lid>#h/見出し)`)に、まだ読み込み中の物が在るか(#1087)。
   * 在るあいだは刷らない ── 刷ると「読み込んでいます」の 1 行が紙に出て、章の中身が出ない。
   * ⚠ 呼び側が見るのは DOM の読み込み中の印(`data-pkc-section-key` が `w` で始まる器)── 読み込みの状態
   *   (`SectionEmbeds.asked`)は描画器の private で、その外へ出す口が無い。DOM の印は「頼んだ」から
   *   「描き終えて差し替えた」までの両方(抜粋が届いた後の描き待ちを含む)で立つので、Promise より取りこぼしが無い。
   */
  embedsLoading?(): boolean;
  /**
   * 🔴 **押した直後に、印刷の画面で何をするかを言う**(#1163 依頼 53-3。推薦 A)。「PDF で書き出す」はファイルを
   *   落とさず印刷の画面を開くので、画面の下の 1 行で道を示す(ボタンの字は変えない)。
   */
  notify?(message: string): void;
  /** 待ちの上限(ms)。既定 5000。 */
  timeoutMs?: number;
  /** 待ちの時計(test から差せる)。 */
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

export type PrintNoteResult = 'printed' | 'not-ready' | 'timeout' | 'busy';

/** 印刷できる状態か ── ここが唯一の判定(2 か所で数えない。CLAUDE.md §7)。 */
function ready(s: AppState, lid: string): boolean {
  return (
    s.phase === 'ready' &&
    s.viewMode === 'detail' &&
    s.selectedLid === lid &&
    s.openBody !== null &&
    s.openBody.lid === lid
  );
}

/**
 * ノートを紙に出す。
 *
 * @returns `printed` = 印刷を呼んだ / `not-ready` = 編集中などで呼べない /
 *   `timeout` = 本文が来なかった(**黙って白紙を刷らない**)
 */
export async function printNote(deps: PrintNoteDeps, lid: string): Promise<PrintNoteResult> {
  return runOnNoteView(deps, lid, PRINT_TEXTS);
}

/**
 * 🔴 **ノートを中央に開いて描き切ってから、1 つの仕事をする口の字**(#2132)。
 * PDF(印刷の画面を開く)と画像(PNG にする)が同じ道(開く → 本文を待つ → 図を描き切る → 仕事 → 画面を戻す)を通る。
 * 違うのは画面に出す字だけ ── 道を 2 本にしない(片方だけ「待たずに白紙」「戻し忘れ」が起きる)。
 */
export interface NoteViewTexts {
  /** 断るときの動詞句(`exportBlockedNote` の 2 つ目)。 */
  readonly blockedVerb: string;
  /** 本文が届かなかったときの字。 */
  readonly failText: string;
  /** 仕事の直前に出す案内(`null` = 出さない)。 */
  readonly guide: string | null;
}

/** 印刷の画面を開く直前に出す案内(画面の字。印刷の画面の側の字は「PDF として保存」)。 */
export const PRINT_GUIDE = '印刷の画面で「PDF として保存」を選ぶと、PDF になります';

/** PDF の字。 */
export const PRINT_TEXTS: NoteViewTexts = {
  blockedVerb: 'PDF で書き出してください',
  // ⚠ 押したボタンの名前で言う(画面に「印刷」というボタンは無い。#1087)
  failText: 'PDF で書き出せませんでした(本文を読み込めませんでした)。ノートを開き直して、もう一度押してください',
  guide: PRINT_GUIDE,
};

/**
 * ノートを中央に開き、本文と図が揃ってから `deps.print`(= その回の仕事)を呼ぶ。終わったら動かした画面を戻す。
 * @returns `printed` = 仕事を呼んだ / `not-ready` = 編集中などで呼べない / `timeout` = 本文が来なかった / `busy` = 前の回の途中
 */
export async function runOnNoteView(deps: PrintNoteDeps, lid: string, texts: NoteViewTexts): Promise<PrintNoteResult> {
  /**
   * 🔴 **待っている間の 2 回目は受けない**(#1087)。2 回目は 1 回目が動かした後の画面を「元」として憶えるので、
   *   本文が届くと 1 回目が刷って元へ戻し、続く 2 回目は**戻した後の画面(押していないノート)**を刷っていた。
   * ⚠ PDF と画像で同じ印を使う(どちらも画面を動かして戻すので、重ねると戻し先が狂う)。
   */
  if (printing) return 'busy';
  printing = true;
  try {
    return await printNoteOnce(deps, lid, texts);
  } finally {
    printing = false;
  }
}

/** `afterprint` が来ない環境でも、動かした画面を戻す上限(ms)。⚠ 短くしない ── 印刷の画面を開いたまま戻すことになる。 */
export const PRINT_CLOSE_CAP_MS = 60_000;

/** `printUntilClosed` が触る窓の口(test から差せる)。 */
export type PrintWindow = Pick<Window, 'print' | 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'>;

/**
 * 🔴 **印刷の画面を開き、閉じたら解ける Promise を返す**(#2131)。
 *
 * - `window.print()` が閉じるまで返らない環境(PC の Chromium / Firefox)では、返る前に `afterprint` が来る ── その場で解ける。
 * - 開いた直後に返る環境(スマホ)では、`afterprint` を待つ。
 * - ⚠ 解けるのは `afterprint` の聞き手の途中でありうる(他の聞き手より先に折りたたみ・選択を戻す)。印刷の画面は
 *   もう閉じているので順は問わない(どちらも「開けた物だけ戻す」)。
 * - ⚠ `afterprint` を撃たない環境(画面の無い Chromium など)で永久に待たない ── ページに戻った印
 *   (`pointerdown` / `keydown`)か、上限 `capMs` で解ける。
 */
export function printUntilClosed(win: PrintWindow, capMs: number = PRINT_CLOSE_CAP_MS): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let returned = false;
    let afterSeen = false;
    const offs: Array<() => void> = [];
    const finish = (): void => {
      if (settled) return;
      settled = true;
      for (const off of offs) off();
      resolve();
    };
    const on = (type: string, fn: () => void): void => {
      win.addEventListener(type, fn, true);
      offs.push(() => win.removeEventListener(type, fn, true));
    };
    on('afterprint', () => {
      afterSeen = true;
      if (returned) finish();
    });
    try {
      win.print();
    } catch {
      finish();
      return;
    }
    returned = true;
    if (afterSeen) {
      finish();
      return;
    }
    on('pointerdown', finish);
    on('keydown', finish);
    const timer = win.setTimeout(finish, capMs);
    offs.push(() => win.clearTimeout(timer));
  });
}


/** 図を描き切るのを待つ上限(ms)。過ぎたら**刷る**(固まらない)。 */
const PREPARE_TIMEOUT_MS = 10000;

async function prepareForPrint(deps: PrintNoteDeps): Promise<void> {
  if (!deps.prepare) return;
  const setTimer = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  try {
    await Promise.race([
      deps.prepare().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimer(resolve, PREPARE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimer(timer);
  }
}

/** 章の埋め込みの読み込みを待つ上限(ms)。過ぎたら**刷る**(固まらない)。 */
const EMBED_TIMEOUT_MS = 5000;
/** 読み込み中かを見直す間隔(ms)。 */
const EMBED_POLL_MS = 50;

/**
 * 章の埋め込みが読み込み終わるまで待つ。@returns 1 度でも待ったか(待ったなら図の用意をやり直す)。
 * ⚠ 上限は経過時間で数える(`setTimer` の積み重ね ── test が時計を差せる)。
 */
async function waitForEmbeds(deps: PrintNoteDeps): Promise<boolean> {
  if (!deps.embedsLoading || !deps.embedsLoading()) return false;
  const setTimer = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  let waited = 0;
  while (waited < EMBED_TIMEOUT_MS && deps.embedsLoading()) {
    // 発火した時計は解除しない(1 回きりで、残らない)
    await new Promise<void>((resolve) => {
      setTimer(resolve, EMBED_POLL_MS);
    });
    waited += EMBED_POLL_MS;
  }
  return true;
}

/** 印刷の画面を開いている途中か(`printNote` の 2 回目を受けないため)。 */
let printing = false;

async function printNoteOnce(deps: PrintNoteDeps, lid: string, texts: NoteViewTexts): Promise<PrintNoteResult> {
  /**
   * 🔴 **編集中は刷らない。** 編集の面は textarea なので、刷ると
   * **見えている 1 画面ぶんの箱**しか紙に出ない(本文が切れる)。
   * ⚠ 情報ペインのボタンは編集中 `disabled` なので普通は届かないが、
   *   近道や別経路から来ることがある ── **判定はここに持つ**。
   */
  // 🔴 フォルダを刷っても中のノートは紙に出ない ── 情報ペインでは押せないが、右クリック・操作を探すから来ても断る(#1163 依頼 53-1)
  if (deps.getState().entryMetas.get(lid)?.archetype === 'folder') {
    deps.dispatch({ type: 'OP_FAILED', error: FOLDER_EXPORT_NOTE });
    return 'not-ready';
  }
  const blocked = exportBlockedNote(deps.getState(), texts.blockedVerb);
  if (blocked !== null) {
    // ⚠ **黙って何もしない口を作らない**(P8 段⑲ と同じ ── 押しても 1 ドットも
    //    変わらないと、user には「壊れている」としか見えない)
    // ⚠ 字は `phaseBlockReason` の 1 か所から(C11 / #1045)── 直す前は
    //   「確定するか取り消して」と、画面のどのボタンの字でもない出口を言っていた
    deps.dispatch({ type: 'OP_FAILED', error: blocked });
    return 'not-ready';
  }

  /**
   * 🔴 **刷るために動かした画面は、刷り終えたら元へ戻す**(依頼 71-3)。一覧の行の「PDF で書き出す」は
   * 別のノートを選び直し、別の面を見ていれば中央を本文へ変える ── 戻さないと「書き出した」だけで
   * 見ていたノートが外れる。⚠ 動かした物だけを戻す(動かしていない選択・面には触らない)。
   */
  const before0 = deps.getState();
  const prevMode = before0.viewMode;
  const prevLid = before0.selectedLid;
  const movedMode = prevMode !== 'detail';
  const movedLid = prevLid !== lid;
  if (movedMode) deps.dispatch({ type: 'SET_VIEW_MODE', mode: 'detail' });
  if (movedLid) deps.dispatch({ type: 'SELECT_ENTRY', lid });

  if (!ready(deps.getState(), lid)) {
    const setTimer = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
    const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    const waited = await new Promise<boolean>((resolve) => {
      /**
       * ⚠ **後片づけの手を、張る前に宣言しておく。**
       * 時計が**同期に**発火する形(test の差し替え)だと、`done` が
       * まだ代入されていない変数を掴んで落ちる ── 実装が「そう呼ばれない」
       * 前提に乗っていた(実際に test で落ちた)。
       */
      let settled = false;
      let off: (() => void) | null = null;
      let timer: unknown = null;
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        // ⚠ **どちらの出口でも外す** ── 残すと state が動くたびに刷りにいく
        off?.();
        if (timer !== null) clearTimer(timer);
        resolve(ok);
      };
      timer = setTimer(() => done(false), deps.timeoutMs ?? 5000);
      off = deps.onState((s) => {
        if (ready(s, lid)) done(true);
      });
      // ⚠ 張った**直後にもう一度見る** ── 張る前に届いていたら二度と来ない
      if (settled) off();
      else if (ready(deps.getState(), lid)) done(true);
    });
    // 🔴 **来なかったら刷らない**(白紙を配らない)
    if (!waited) {
      // 🔴 刷れなかったときも、動かした画面は元へ戻す(#1087)── 戻さないと、書き出せなかったうえに見ていたノートが外れる。
      //    ⚠ 戻すのは知らせの**前**(選び直しは知らせの 1 行を消す)
      restore();
      deps.dispatch({
        type: 'OP_FAILED',
        error: texts.failText,
      });
      return 'timeout';
    }
  }
  if (texts.guide !== null) deps.notify?.(texts.guide);
  await prepareForPrint(deps);
  // 🔴 章の埋め込みが読み込み中なら待ってから刷る(#1087)。図の用意の後に見る ── 本文が届いた直後は
  //    埋め込みの器がまだ DOM に無いことがあり、用意の 3 コマで器が出てから見る。待ったら図を描き直す
  if (await waitForEmbeds(deps)) await prepareForPrint(deps);
  // 🔴 **戻すのは印刷の画面が閉じてから**(#2131)。PC の Chromium の `window.print()` は閉じるまで返らないが、
  //    スマホの Safari / Chrome などは開いた直後に返る ── そこで選択や面を戻すと、印刷の画面の下で DOM が
  //    書き換わる。`print` が返す Promise(`afterprint` 起点)を待ってから戻す。⚠ 失敗しても必ず戻す
  try {
    await deps.print();
  } finally {
    restore();
  }
  return 'printed';

  /**
   * 動かした画面を元へ戻す。⚠ **刷れた道と刷れなかった道の 1 か所**(#1087 ── 刷れた道にしか無かった)。
   * ⚠ 戻すのは「まだ刷るために動かした画面のまま」のときだけ ── 待つ間に user が別の場所へ移っていたら動かさない。
   */
  function restore(): void {
    const now = deps.getState();
    if (now.phase !== 'ready') return;
    if (movedLid && prevLid !== null && now.selectedLid === lid && now.entryMetas.has(prevLid))
      deps.dispatch({ type: 'SELECT_ENTRY', lid: prevLid });
    if (movedMode && now.viewMode === 'detail') deps.dispatch({ type: 'SET_VIEW_MODE', mode: prevMode });
  }
}
