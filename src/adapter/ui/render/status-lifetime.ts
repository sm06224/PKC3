/**
 * 🔴 **画面下の知らせの寿命と、進行中の置き場**(#1017 C5。裁定 2026-10-02 22:29Z の Q1 / Q2 / Q3)。
 *
 * ## 何が画面で変わるか
 *
 * 直す前は、画面下の 1 行の知らせ(「コピーしました」等)が**次の知らせが来るまで居座った**。
 * 同じ字はメッセージの一覧へ既に積まれている(`status-notice.ts`)ので、居座らせる理由が無い。
 * いまは種類で寿命を分ける:
 *
 * | 知らせ | 画面下での寿命 | 理由 |
 * |---|---|---|
 * | **結果**(コピーしました / 取り込みました …) | **数秒で消える** | 読み返したければメッセージにある |
 * | **注意・問題**(`caution` / `problem`) | 次の知らせまで残る | 失敗は user が**読むべき字**で、読む前に消えると何も知らないまま進む |
 * | **操作のボタンを持つ知らせ**(そのノートを開く / 移動・追記を元に戻す / ○○のノートを作る) | 次の知らせまで残る | 消すとボタンごと消え、**押す前に機会が無くなる** |
 * | **待たされた処理の結果**(進行中を {@link LONG_PROGRESS_MS} 以上出した後の結果。画像の書き出し等) | 30 秒 | 待つ間 user は別の所を見ていることがあり、6 秒では**成否を見ないまま消える**(#2138 ⑦) |
 *
 * 🔴 **全体の処理の進行中**(書き出し・取り込み・切り出し・文字起こし …)は、結果の知らせとは
 * **別の欄**(`progressLine`)に出し、終わりの合図(`notify('')`)**か、結果 / 注意 / 問題の知らせ**で空にする
 * (処理の終わりは結果で告げられる。出す側が空を撃ち忘れても居座らない)。
 * 直す前は結果と同じ欄に出ていたので、①次の知らせに上書きされ ②失敗すると居座った。
 * ⚠ 逆に、進行中が始まっても**知らせは消えない**(別の欄)。
 *
 * ## ⚠ なぜ main.ts に書かないか
 * `main.ts` は**どの test からも実行されない**(CLAUDE.md §2)。出す / 消すの判断は
 * ここへ置き、`main.ts` は配線(描く関数と時計)を渡すだけにする。
 *
 * ## 🔑 設計の要点(覆る条件つき)
 * - **消す時計は 1 本だけ**持つ。新しい知らせが来たら前の時計は捨てる ── 古い時計が
 *   新しい字を消さない(`arrive` が必ず `cancel` を通る)。
 * - **時計は「画面が見えているか」「マウスが乗っているか」に依存しない**。
 *   ⚠ 依存させると、別タブで起きた結果の知らせが**戻ってきた時にまとめて居座る** / hover の
 *   有無で寿命が変わる(test からも時間を進めるだけで見られなくなる)。
 *   覆る条件:「読み終える前に消えた」という報告が実機で出たら、長さを調整する(形は変えない)。
 * - **押す口が引っ込んだ知らせは、そこから数え始める**(`settle`)── 「開く」の知らせは、
 *   そのノートを開いた瞬間に押す口が畳まれる。畳まれた後も居座らせる理由が無い。
 */
import { isCorruptRefusalLine } from '@features/storage/db-corruption';
import { isProgressNotice, type StatusKind, type StatusOptions } from './status-notice';

/**
 * 結果の知らせを画面下に出しておく時間(ミリ秒)。
 *
 * 🔑 **6 秒**:「コピーしました」「3 件取り込みました(うち 1 件に注意)」のような 1〜2 行を
 * **読み終える前に消えない**長さで、次の操作の結果と**混ざらない**(10 秒を超えると、
 * 連続して操作した user の目に前の結果が残る)。実測した値ではなく、読む量から決めた既定である。
 */
export const STATUS_RESULT_VISIBLE_MS = 6000;

/**
 * 🔴 **注意・問題・エラーの浮き札を出しておく時間**(2026-11-23 レビュー)。⚠ 浮き札は作業中の画面に重なるので、
 * **どの知らせも自分で消える**(消えても同じ字はメッセージに残り、バッジに未読として数えられる)。
 * 結果(6 秒)より長い ── 読む量が多く、読み返しの場所が入口の簡易履歴になるため 10 秒。
 * 消えないのは「押す口を持つ知らせ」(元に戻す等)と、保存データの確認へ送る断り書き・実害のある保存先の警告だけ。
 * ⚠ マウスを載せている間・焦点が中にある間は消さない(`hold`)。
 */
export const STATUS_PROBLEM_VISIBLE_MS = 10_000;

/**
 * 🔴 **押す口を持つ知らせ(「元に戻す」等)の寿命**。⚠ 作業中の画面に重なるので居座らせない(30 秒)。消えても操作は片道にならない ──
 * 入口の簡易履歴の「直前の操作」に同じボタンが残る(`message-entry.ts`)。
 */
export const STATUS_ACTION_VISIBLE_MS = 30_000;

/**
 * 🔴 **待たされた処理とみなす長さ**(#2138 ⑦)── 進行中の欄に字を出してから、この時間以上たって届いた結果は
 * {@link STATUS_ACTION_VISIBLE_MS} の寿命にする(× で消せる・メッセージにも残るのは同じ)。
 * ⚠ 一瞬で終わる処理(コピー・取り込み 1 件)の結果は今までどおり 6 秒 ── 長い処理の後だけ。
 */
export const LONG_PROGRESS_MS = 3000;

/** 進行中の字を、結果として扱うか・進行中として扱うか・進行中の終わりとして扱うか。 */
export type StatusRoute = 'progress' | 'progress-end' | 'notice';

/**
 * 🔴 **`showStatus` に来た字の行き先を決める**。
 *
 * - `…` で終わる字(`isProgressNotice`)= **進行中**(`progressLine` へ)
 * - 空の字 = **進行中の終わり**(`notify('')`。この repo の約束 ── 進行中を消す合図にしか使わない)
 * - それ以外 = 結果 / 注意 / 問題の知らせ
 *
 * ⚠ 判定は `status-notice.ts` の `isProgressNotice` **1 本**(積む / 積まないと同じ関数)。
 */
export function routeStatusText(text: string): StatusRoute {
  if (text === '') return 'progress-end';
  return isProgressNotice(text) ? 'progress' : 'notice';
}

export interface StatusNoticesDeps {
  /** メッセージ一覧へ積む(`createStatusPoster`)。 */
  readonly post: (text: string, opts?: StatusOptions) => void;
  /** 画面下の 1 行を描き直す。 */
  readonly paint: () => void;
  /**
   * 知らせの隣の押す口(開く / 元に戻す / ノートを作る)を描き直し、**いま 1 つでも出ているか**を返す。
   * ⚠ 出す条件は `status-open.ts` の描く関数が持つ ── ここで字を見て判定しない。
   */
  readonly paintActions: () => boolean;
  /** 消えた知らせが state にも載っているなら降ろす(同じ字がもう一度来ても出せるように)。 */
  readonly expire: (text: string) => void;
  /** 既定は `setTimeout`。test が差し替える。 */
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly visibleMs?: number;
  /** 注意・問題の知らせの寿命(省略 = `STATUS_PROBLEM_VISIBLE_MS`)。 */
  readonly problemVisibleMs?: number;
  /** 押す口を持つ知らせの寿命(省略 = `STATUS_ACTION_VISIBLE_MS`)。 */
  readonly actionVisibleMs?: number;
  /** 🔴 **読んでいる間か**(時間が来た瞬間に引く。`isToastHeld`)。真の間は消さない。 */
  readonly isHeld?: () => boolean;
  /** 今の時刻(ms)。既定は `Date.now`。test が差し替える(待たされた処理の見分け)。 */
  readonly now?: () => number;
  /**
   * 🔴 **新しい知らせが出た**(進行中の字は数えない)── 前の「直前の操作」は役目を終える(#2393 / Q-079)。
   * ⚠ 直す前は `main.ts` の描画が「画面下に字が出ている間は毎回」消していた。時計で降ろす押し口(ゴミ箱・情報ペイン …)は、
   *   控えた直後も札に同じ字が残る(札の寿命は 30 秒)ので、控えたそばから消され、「直前の操作」に何も残らなかった(開発版の画面)。
   * 🔑 描いた**後**に呼ぶ(#2397)── 受け手は、新しい知らせが押し口を持つかを描いた画面で見て、持つ時だけ空にする。
   */
  readonly onNewNotice?: () => void;
}

export interface StatusNotices {
  /** 画面下へ出す(進行中 / 進行中の終わり / 知らせの 3 通りを内側で振り分ける)。 */
  show(text: string, opts?: StatusOptions): void;
  /** 状態が動いた後に呼ぶ ── 押す口が引っ込んだ知らせは、そこから数え始める。 */
  settle(): void;
  /**
   * 🔴 **浮き札の × で、いまの知らせを消す**(user 指示 2026-11-23「消すことも叶わない」)。
   * ⚠ 注意・問題・操作のボタンを持つ知らせも消せる(消すのは画面の札だけ ── 同じ字はメッセージに残っている)。
   * 進行中の欄は触らない(終わりの合図で空になる)。
   */
  dismiss(): void;
  /**
   * 🔴 **断られて取り消した操作の知らせを取り下げる**(#2317)。札が**いまその字を出している時だけ**消す
   *   (別の知らせに替わっていたら触らない)。⚠ `dismiss` と違い、状態へ降ろす合図(`expire`)も押し口の控えも撃たない
   *   ── 取り消した操作の「元に戻す」を簡易履歴の「直前の操作」へ残さない。
   */
  withdraw(text: string): void;
  /** いま画面下に出している知らせの字(空 = 無し)。 */
  noticeLine(): string;
  /** いま画面下に出している進行中の字(空 = 無し)。 */
  progressLine(): string;
}

export function createStatusNotices(deps: StatusNoticesDeps): StatusNotices {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const resultMs = deps.visibleMs ?? STATUS_RESULT_VISIBLE_MS;
  const problemMs = deps.problemVisibleMs ?? STATUS_PROBLEM_VISIBLE_MS;
  const actionMs = deps.actionVisibleMs ?? STATUS_ACTION_VISIBLE_MS;
  /** いま押す口が出ているか(寿命の長さを決める)。 */
  let withAction = false;
  const isHeld = deps.isHeld ?? ((): boolean => false);
  const now = deps.now ?? ((): number => Date.now());
  /** 進行中の欄に字が出始めた時刻(`null` = 出ていない)。⚠ 字が変わっても(何枚目か)数え直さない。 */
  let progressSince: number | null = null;
  /** いまの知らせが「待たされた処理の結果」か(寿命を長くする)。 */
  let waited = false;

  let notice = '';
  let progress = '';
  /** いまの知らせの種類。`null` = 知らせが無い。 */
  let kind: StatusKind | null = null;
  /** 時計は**1 本だけ**。`null` = 動いていない。 */
  let timer: unknown = null;

  const cancel = (): void => {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  };

  /** 画面に出ている知らせが「操作のボタンを持つ」か。 */
  // 🔴 消えないのは保存データの確認へ送る断り書きだけ(押す口を持つ知らせも 30 秒で消える)
  const sticky = (): boolean => isCorruptRefusalLine(notice);

  const arm = (): void => {
    const text = notice;
    // ⚠ 古い時計が新しい字を消さない ── 守っているのは `show` が新しい知らせの前に必ず通す `cancel` だけ
    //   (字の一致で二重に守らない ── 同じ字がもう一度来た回に、古い時計が新しい寿命を縮める)
    timer = setTimer(() => {
      timer = null;
      // 🔴 読んでいる間(マウスが載っている / 焦点が中)は消さない ── 離れたら、もう一度同じ寿命で数え直す
      if (isHeld()) {
        arm();
        return;
      }
      notice = '';
      kind = null;
      waited = false;
      deps.expire(text);
      deps.paint();
      deps.paintActions();
    }, withAction || waited ? actionMs : kind === 'result' ? resultMs : problemMs);
  };

  /** 消す側に回すか(結果で、押す口が無い)を見て、時計を動かす / 止める。 */
  const apply = (actionShown: boolean): void => {
    withAction = actionShown;
    const expiring = notice !== '' && !sticky();
    if (expiring && timer === null) arm();
    else if (!expiring) cancel();
  };

  return {
    show(text, opts) {
      const route = routeStatusText(text);
      if (route === 'progress') {
        // 🔴 進行中の欄に出すだけで、**知らせは触らない**(別の欄なので消す理由が無い)。
        //   ⚠ 直す前は `notice = ''` で消していたので、残るはずの知らせ・「元に戻す」等のボタン・
        //   注意・問題が、**別の処理の進行中が始まっただけで黙って消えた**。⚠ 時計も止めない
        //   (結果の知らせは自分の寿命で消える)。⚠ 積まない(結果ではない)
        progress = text;
        progressSince ??= now();
        deps.paint();
        deps.paintActions();
        return;
      }
      if (route === 'progress-end') {
        // ⚠ 知らせは**触らない**(直す前は同じ欄を空にしていた ── 別の欄になったので結果を巻き込まない)
        progress = '';
        progressSince = null;
        deps.paint();
        deps.paintActions();
        return;
      }
      deps.post(text, opts);
      // 🔴 待たされた処理の結果か(#2138 ⑦)── 進行中を長く出した後に届いた結果だけ長く残す
      waited = progressSince !== null && now() - progressSince >= LONG_PROGRESS_MS;
      progressSince = null;
      // 🔴 **結果 / 注意 / 問題の知らせは、進行中の終わりでもある** ── 1 つの処理の終わりは結果で告げられる
      //   (旧仕様では結果が進行中を置き換えていた。別の欄に分けたとき、この「置き換え」を落としていた)。
      //   出す側が成功の枝で `notify('')` を撃ち忘れても、「…しています…」が結果の隣に居座らない。
      progress = '';
      // 🔑 新しい知らせが来たら、前の時計は必ず捨てる
      cancel();
      notice = text;
      kind = opts?.kind ?? 'result';
      deps.paint();
      apply(deps.paintActions());
      // 🔴 描いた**後**に呼ぶ(#2397)── 新しい知らせが押し口を持つかを、受け手が描いた画面で見られるように
      deps.onNewNotice?.();
    },
    dismiss() {
      cancel();
      const text = notice;
      notice = '';
      kind = null;
      waited = false;
      if (text !== '') deps.expire(text);
      deps.paint();
      deps.paintActions();
    },
    withdraw(text) {
      if (text === '' || notice !== text) return;
      cancel();
      notice = '';
      kind = null;
      waited = false;
      deps.paint();
      deps.paintActions();
    },
    settle() {
      // 押す口の出入りは `paintActions` が描く ── ここは時計だけ
      apply(deps.paintActions());
    },
    noticeLine: () => notice,
    progressLine: () => progress,
  };
}

/**
 * 🔴 **エラーの浮き札の自動で消える時計**(`state.error` は次の成功まで残る ── 浮き札だけを 10 秒で降ろす。同じ字はメッセージに積まれている)。
 * 判断は持ち主(`ToastDismissal`)へ渡す: `onExpire(errorLine)` が「消してよい物か」を決めて隠す(保存データの確認へ送る断り書きは隠さない)。
 * ⚠ 同じ字は 1 度だけ数える / 字が変わったら数え直す / 消えたら止める。読んでいる間(`isHeld`)は消さない。
 */
export function createErrorAutoHide(deps: {
  readonly onExpire: (errorLine: string) => void;
  readonly isHeld: () => boolean;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (h: unknown) => void;
  readonly ms?: number;
}): { track(errorLine: string, occurrence?: number): void } {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const ms = deps.ms ?? STATUS_PROBLEM_VISIBLE_MS;
  let key = '';
  let timer: unknown = null;
  const stop = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const arm = (k: string, line: string): void => {
    timer = setTimer(() => {
      timer = null;
      if (key !== k) return;
      if (deps.isHeld()) {
        arm(k, line);
        return;
      }
      deps.onExpire(line);
    }, ms);
  };
  return {
    /**
     * @param occurrence 何回目の出来事か({@link ErrorOccurrence})。🔴 同じ字でも回が進めば時計を掛け直す(#2259)──
     *   字だけで比べると、2 回目のエラーは降りずに出たままになっていた(10 秒の時計が掛からない)。
     */
    track(errorLine, occurrence = 0) {
      const k = `${String(occurrence)}\u0000${errorLine}`;
      if (k === key) return;
      stop();
      key = k;
      if (errorLine !== '') arm(k, errorLine);
    },
  };
}

/** 同じ字の失敗を、別の操作として数え直すまでの間(ms)。1 つの操作の中で続けて届いた知らせは 1 回に畳む。 */
export const ERROR_REPEAT_GAP_MS = 1000;

/**
 * 🔴 **エラーを「何回目の出来事か」で数える**(#2259、外部レビュー Q-027)。
 * ⚠ 字だけで比べると、前と同じ理由で 2 回目に断られたとき、札・記録・時計のどれも「前と同じ」と読んで
 *   何も出さなかった。`state.errorSeq`(`OP_FAILED` のたびに進む)が進めば、同じ字でも新しい出来事とする。
 * 🔑 **操作 1 回に 1 つ**: 5 件まとめて移して 5 件とも断られると知らせは 5 回届く ── 続けて届いた分
 *   (前の進みから {@link ERROR_REPEAT_GAP_MS} 未満)は同じ出来事に畳む(1 行の記録を 5 行にしない)。
 * ⚠ `OP_FAILED` を通らず、reducer が直に `error` を置く断りは、まだ字で比べる(次の段で同じ数え方に寄せる)。
 */
export class ErrorOccurrence {
  private text: string | null = null;
  private seq = 0;
  private at = Number.NEGATIVE_INFINITY;
  private no = 0;

  /** いまの `error` と `errorSeq` を見る。`fresh` = 新しい出来事(記録に積み、札を出し直す)。`no` = 何回目か。 */
  observe(error: string | null, seq: number, now: number): { readonly no: number; readonly fresh: boolean } {
    const advanced = seq !== this.seq;
    const gapOk = now - this.at >= ERROR_REPEAT_GAP_MS;
    if (advanced) {
      this.seq = seq;
      this.at = now;
    }
    if (error === null) {
      this.text = null;
      return { no: this.no, fresh: false };
    }
    const fresh = error !== this.text || (advanced && gapOk);
    if (fresh) {
      this.no += 1;
      this.text = error;
    }
    return { no: this.no, fresh };
  }
}
