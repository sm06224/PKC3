/**
 * 🔴 **DuckDB を「使うときだけ」載せる貸し出し**(#682 段①b。user 裁定 2026-09-15)。
 *
 * ## なぜ要るか
 *
 * user 裁定(解釈):**DuckDB を常駐させない。使う瞬間だけ載り、使い終わったら返すこと。**
 * ⚠ 実測(2026-09-14)では、起こして問い合わせると**プロセス木の常駐が +182.5MB** 増える。
 * 置きっぱなしにできる量ではない。
 *
 * ## なぜ `WorkerLease` を使わないか
 *
 * ⚠ `worker-lease.ts` は「**こちらが組んだ封筒を `postMessage` で投げ、返事を待つ**」形の
 * ワーカー用である。DuckDB のワーカーは**上流が持つ独自の口**(`AsyncDuckDB`)で話すので、
 * 封筒の層が噛み合わない。
 * 🔑 だから**方針だけ写して、実体は分ける**(遅延起動 / 起動待ちを溜める / アイドルで畳む /
 * 飛んでいる間は畳まない / 畳むときは待ち手を必ず断る)。
 * ⚠ 既定の `idleMs` は `WorkerLease` と**同じ 30 秒**にしてある ── 揃えないと、
 * 「どちらの規律に従うのか」が読む人に分からなくなる。
 *
 * 🔴 **storage worker(sqlite)には相乗りさせない** ── あちらは DB の錠を握るので
 * 常駐が要る側で、相乗りさせるとこの規律の外に出る。
 */

/** 起こした DuckDB の取っ手。⚠ 実体は adapter が差す(この層は上流を import しない)。 */
export interface DuckDbHandle {
  /**
   * file を器へ差し込む。⚠ 同じ名前は入れ替える。
   * 🔑 **bytes を渡すのはここだけ** ── 打つ字(`query`)に中身を混ぜない
   *   (混ぜると、大きい csv が SQL の字として組み立てられる)。
   */
  put(name: string, bytes: Uint8Array): Promise<void>;
  /**
   * 🔴 **差し込んだ file を外す**(#682 段④d)。⚠ **表へ写し終えた file は残さない** ──
   *   `.sqlite` の NDJSON は表と**同じ中身**なので、残すと**同じ物を 2 回持つ**(常駐メモリ)。
   * ⚠ 無い名前を渡しても落ちない。
   */
  drop(name: string): Promise<void>;
  /**
   * @param maxRows 🔴 JS の行にするのはこの行数まで(#1087 の見直し)。省けば全部。
   */
  query(sql: string, maxRows?: number): Promise<DuckDbRaw>;
  /**
   * 🔴 **器の中で書かれた file の中身を取り出す**(#918 段⑥。`COPY … TO` が書いた Parquet)。
   * ⚠ 取り出した後、`runFile` が**すぐ `drop` する**(書かれた file と取り出した bytes で 2 回持たない)。
   * ⚠ **省ける**(古い取っ手には無い)── 無いときは `runFile` が理由を言って断る。
   *   🔑 実体を作る `openDuckDb` が持っていることは `tests/adapter/duckdb-open.test.ts` が見る。
   */
  readFile?(name: string): Promise<Uint8Array>;
  /** 畳む。⚠ 例外を投げても貸し出しは「畳んだ」ものとして進む(下の理由)。 */
  terminate(): Promise<void>;
}

import type { DuckDbRaw } from '@features/query/duckdb-rows';
import { DUCKDB_HOLD_IDLE_MIN } from '@features/query/duckdb-write';

/**
 * 🔴 **時間の門に掛かったときの断り**(#682 段②)。
 * ⚠ **字を 1 か所で持つ** ── 呼び側が「時間切れか」を字で見分けるので、
 *   2 か所に書くと、片方を直した日に見分けが静かに壊れる(§7)。
 */
export const DUCKDB_TOO_LONG = '時間がかかりすぎたので止めました(条件を絞ってください)';

/**
 * 🔴 **器へ写す所が時間の門に掛かったときの断り**(#682 段④d の着地後レビュー R5)。
 * ⚠ 字を 1 か所で持つ(`DUCKDB_TOO_LONG` と同じ理由)。
 */
export const DUCKDB_LOAD_TOO_LONG =
  '表を DuckDB に読み込むのに時間がかかりすぎたので止めました(もう一度押すと、最初から読み込み直します)';

/** 1 件の依頼。 */
export interface DuckDbJob {
  readonly sql: string;
  /**
   * 🔴 **時間の門(ms)**。⚠ 超えたら**ワーカーごと畳んで**止める ──
   *   sqlite と違い、上流には**問い合わせを中断する口が無い**。
   * ⚠ だから同時に飛んでいる別の問い合わせも道連れになる(面は 1 度に 1 本しか
   *   走らせないので、いまは起きない)。省くと**永久に待つ**形が作れてしまう。
   */
  readonly maxMs?: number;
  /**
   * 🔴 **答えの行を JS の物にする上限**(#1087 の見直し)。⚠ 呼び側が「超えたか」を言うなら **上限 + 1** を渡す。
   * 省けば全部(書き込みの返事など、小さい物)。
   */
  readonly maxRows?: number;
  /**
   * 🔴 **器へ写す所(`data.load`)の時間の門(ms)**(#682 段④d の着地後レビュー R5)。
   *
   * ⚠ 直す前は**写す所に時計が無かった**。呼び側が仕事を**直列の列**で通す(`DuckDbRunner.serial`)ので、
   *   写しの途中で止まると**後ろの仕事が全部永久に待つ**(下の `forget(stale)` は、次の仕事が走り出して初めて効く)。
   * ⚠ 超えたら**ワーカーごと畳んで**止める(`maxMs` と同じ ── 上流に中断の口が無い)。畳んだ器は控えから外すので、
   *   次の仕事は**最初から写し直す**。省くと**永久に待つ**形が作れてしまう。
   */
  readonly loadMaxMs?: number;
  /**
   * 打つ前に差し込む相手。⚠ **`key` が同じ間は差し直さない** ── 同じ csv を
   *   打鍵のたびに読み直すと、大きい file で毎回待たされる。
   * 🔑 畳んだら控えも捨てる(起こし直した器には何も入っていない)。
   */
  readonly data?: {
    readonly key: string;
    readonly load: (h: DuckDbHandle) => Promise<void>;
    /**
     * 🔴 **この回が表を読み込む(器を起こす / 起こし直す / 相手を差し直す)と決まった時に、1 度だけ呼ぶ**(#682)。
     * ⚠ 呼ぶのは**器を起こす前**(`ensure()` の前)── 起こす所(wasm の読み込み + 拡張の取得)がいちばん長い待ちで、
     *   その後で呼ぶと、画面の「時間がかかります」が**言いたい待ちを取りこぼす**。
     * ⚠ 器が起きていて同じ `key` が入っている回は呼ばない。落ちても回は続ける。
     */
    readonly onLoad?: () => void;
  };
  /**
   * 🔴 **この打ち込みが通ったら、器を畳まずに持ち続ける**(#918 段⑧)。
   *
   * ⚠ 書き込み(`CREATE TABLE` / `INSERT` …)で**作った表は器の中にしか無い** ──
   *   しばらく使わないからと畳むと、**user が作った表が黙って消える**
   *   (画面は「ウィンドウを閉じるか、10 分使わないと消えます」と言っているのに、30 秒で消える)。
   * 🔑 だから `hold` が立った回が通った後は**アイドルで畳まない**。畳まれるのは
   *   ①ウィンドウを閉じたとき(プロセスごと)②相手を替えたとき(器を作り直す)
   *   ③時間の門に掛かったとき ④明示の `release()` のどれかだけである。
   * ⚠ 読むだけの回は今までどおり 30 秒で畳む(常駐メモリを返す規律は変えない)。
   * 🔴 **ただし `hold` 中も、長く使わなければ畳む**(#1163 依頼 370、推薦 B)── 間隔は
   *   `DEFAULT_HOLD_IDLE_MIN` 分。畳んだことは `takeHeldExpired()` が次の 1 回だけ返し、画面が 1 行で言う
   *   (黙って消すと「作った表が無い」が理由なしに出る)。
   */
  readonly hold?: boolean;
}

export interface DuckDbLeaseOptions {
  /** 起こす。⚠ **呼ばれるまで走らない**(これが遅延起動の実体)。 */
  open(): Promise<DuckDbHandle>;
  /**
   * 何もしていない状態がこれだけ続いたら畳む(ms)。既定 30 秒。
   * ⚠ 短すぎると連続して打つたびに起こし直して**かえって重くなる**
   * (起こすのに実測 1.28 秒かかる)。
   */
  idleMs?: number;
  /**
   * 🔴 **書き込みで作った表を持っている間(`hold`)のアイドル間隔**(ms)。既定 `DEFAULT_HOLD_IDLE_MS`(10 分)。
   * ⚠ 普段どおり使い続けている間は表が残り、放っておけばメモリ(約 180MB)が返る(#1163 依頼 370)。
   */
  holdIdleMs?: number;
  /** タイマー(test が差し替える ── 実時間を待たないため)。 */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

/**
 * 🔴 export している理由:**進捗の字が秒数を言う**(`render/sql.ts` の `runningNote`。#682 Gemini 裁定 A、
 * 2026-10-03「30 秒使わなかったあとは…」)。⚠ 字に `30` を直書きすると、ここを変えた日に**字が嘘になる** ──
 * 字はこの定数から導く。⚠ **秒を正本にして、ミリ秒はそこから作る**(字の側で `/ 1000` を書かせない ──
 * `tests/features/elapsed-text.test.ts` が「ミリ秒を割って時刻を組む場所」を `elapsed-text.ts` だけに保っている)。
 */
export const DEFAULT_IDLE_SEC = 30;
export const DEFAULT_IDLE_MS = DEFAULT_IDLE_SEC * 1000;
/**
 * 🔴 **作った表を持っている器を畳むまでの間隔(分)**(#1163 依頼 370、推薦 B)。
 * ⚠ 画面の字(「N 分使わなかったので…」)はこの定数から導く(`DEFAULT_IDLE_SEC` と同じ理由)。
 *   **分を正本にして、ミリ秒はそこから作る**。
 */
export const DEFAULT_HOLD_IDLE_MIN = DUCKDB_HOLD_IDLE_MIN;
export const DEFAULT_HOLD_IDLE_MS = DEFAULT_HOLD_IDLE_MIN * 60 * 1000;

/** 🔴 落ちた回にも「作った表は時間で消えた」を運ぶ印(#1163 依頼 370)。⚠ 呼び側は `duckHeldExpiredOf` で読む。 */
export interface DuckHeldExpiredMark {
  duckHeldExpired?: boolean;
}
export function duckHeldExpiredOf(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as DuckHeldExpiredMark).duckHeldExpired === true;
}

/**
 * 🔴 **作った表が時間で消えたことを言う 1 行**(#1163 依頼 370)。⚠ 分は**引数**で受ける ── 呼び側は
 *   `DEFAULT_HOLD_IDLE_MIN` を渡す(test が別の分を渡して「字が間隔に従う」を見られる。`duckdbWarmupNote` と同じ作法)。
 */
export function duckHeldExpiredNote(min: number): string {
  return `作った表は、${String(min)} 分使わなかったので消えました(メモリを返すため。要るときは作り直してください)`;
}

export class DuckDbLease {
  private handle: DuckDbHandle | null = null;
  private opening: Promise<DuckDbHandle> | null = null;
  /** いま差し込んである相手(`null` = 何も入っていない)。 */
  private loadedKey: string | null = null;
  /** 🔴 書き込みが通った後は `true`(アイドルで畳まない。⚠ 畳んだら必ず `false` へ戻す)。 */
  private held = false;
  /** 🔴 `hold` 中にアイドルで畳んだ(作った表が消えた)。⚠ `takeHeldExpired()` が 1 度だけ返して下ろす。 */
  private heldExpired = false;
  /**
   * 🔴 **時間で畳んだときに入っていた相手**(着地前レビュー ⚠4)。⚠ 相手を替えた後の最初の回に、
   *   前の相手で作った表の話を出さない ── `takeHeldExpired(key)` が鍵を比べる。
   */
  private heldExpiredKey: string | null = null;
  private flying = 0;
  private timer: unknown = null;
  private readonly idleMs: number;
  private readonly holdIdleMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(private readonly opts: DuckDbLeaseOptions) {
    this.idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
    this.holdIdleMs = opts.holdIdleMs ?? DEFAULT_HOLD_IDLE_MS;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** いま起きているか。⚠ **test と計測のための観測点**(製品の分岐には使わない)。 */
  get awake(): boolean {
    return this.handle !== null;
  }

  /**
   * 🔴 **作った表を、時間がたったので畳んだか**(#1163 依頼 370)。⚠ **読むと下ろす**(次の 1 回だけ言う)。
   * 🔑 呼び側(`DuckDbRunner.run`)は打つ**前に**読む ── 器を起こし直した後では区別が付かない。
   */
  takeHeldExpired(key?: string): boolean {
    const v = this.heldExpired && (key === undefined || key === this.heldExpiredKey);
    this.heldExpired = false;
    this.heldExpiredKey = null;
    return v;
  }

  /**
   * 1 件打つ。起きていなければ起こし、**起こしている間に来た分は溜まる**
   * (`opening` を共有するので、`open` は 1 度しか走らない)。
   */
  async run(job: DuckDbJob): Promise<DuckDbRaw> {
    return this.exec(job, async (h) => {
      const answer =
        job.maxMs === undefined
          ? await h.query(job.sql, job.maxRows)
          : await this.raceQuery(h, job.sql, job.maxMs, job.maxRows);
      /**
       * ⚠ **通ってから立てる**(落ちた回は何も作っていない)。
       * ⚠ **取っ手が同じときだけ** ── 時間の門で畳まれた器は `forget` が `held` を下ろしている。
       */
      if (job.hold === true && this.handle === h) this.held = true;
      return answer;
    });
  }

  /**
   * 🔴 **打って、器の中で書かれた file を取り出して、すぐ捨てる**(#918 段⑥。Parquet の書き出し)。
   *
   * ⚠ 器を起こす / 相手を差し込む / 飛んでいる間は畳まない、は `run` と**同じ 1 本**(`exec`)を通る ──
   *   別の道を作らない(§7)。
   * 🔴 **`file` は成功しても失敗しても必ず外す**(`finally`)── 不可侵指示 2026-07-27「生成物は
   *   ライフサイクル終端で即破棄」。書いた file は器の中(worker のメモリ)にあり、外さないと
   *   取り出した bytes と**同じ中身を 2 回持つ**。
   * 🔑 時間の門(`maxMs`)は **statements 全体**に掛ける(足した文が時計の外に出ない)。
   * ⚠ `hold` は立てない(書き出しは器の中に何も残さない読み取り)。
   */
  async runFile(
    job: Omit<DuckDbJob, 'sql' | 'hold'>,
    spec: { readonly statements: readonly string[]; readonly file: string },
  ): Promise<Uint8Array> {
    return this.exec({ ...job, sql: '' }, async (h) => {
      const read = h.readFile?.bind(h);
      if (read === undefined) {
        throw new Error('このバージョンでは DuckDB の結果をファイルに書き出せません。再読み込みしてください');
      }
      const work = (async (): Promise<Uint8Array> => {
        try {
          for (const statement of spec.statements) await h.query(statement);
          return await read(spec.file);
        } finally {
          // ⚠ 無い名前を渡しても落ちない作り(`DuckDbHandle.drop`)── 書く前に落ちた回でも安全
          await h.drop(spec.file);
        }
      })();
      return job.maxMs === undefined ? await work : await this.race(h, work, job.maxMs, DUCKDB_TOO_LONG);
    });
  }

  /**
   * 🔴 **1 回の仕事の中で、取っ手に何文か打つ**(v4.2 PR-7。ノート内データフローの評価)。
   *
   * ⚠ 器を起こす / 相手を差し込む / 飛んでいる間は畳まない、は `run` と**同じ 1 本**(`exec`)を通る。
   * 🔑 時間の門(`maxMs`)は **body 全体**に掛ける(ビューを定める文・引く文・片づける文が時計の外に出ない)。
   * ⚠ `hold` は立てない(読むだけ ── 30 秒使わなければ畳む規律のまま)。
   */
  async runWith<T>(job: Omit<DuckDbJob, 'sql' | 'hold'>, body: (h: DuckDbHandle) => Promise<T>): Promise<T> {
    return this.exec({ ...job, sql: '' }, async (h) =>
      job.maxMs === undefined ? await body(h) : await this.race(h, body(h), job.maxMs, DUCKDB_TOO_LONG),
    );
  }

  private async exec<T>(job: DuckDbJob, body: (h: DuckDbHandle) => Promise<T>): Promise<T> {
    this.cancelIdle();
    this.flying += 1;
    try {
      /**
       * 🔴 **相手が変わったら器ごと作り直す**(#682 段②)。
       *
       * ⚠ 差し込んだ後に**外への口を engine ごと塞ぐ**設計なので(`duckdb-runner.ts`)、
       *   同じ器へ 2 件目を差し込むことは**できない**(塞いだ後は file を読めない)。
       * 🔑 実測(2026-09-15):一度塞ぐと同じ DB では二度と開けられない ──
       *   「Cannot enable external access while database is running」。
       *   つまり**作り直すのが唯一の道**である。
       * ⚠ ここは既に `flying` を 1 つ数えた後なので `release()` は早期 return する ──
       *   だから控えを直に捨てる `forget` を使う。
       */
      const stale = this.handle;
      if (job.data !== undefined && stale !== null && this.loadedKey !== null && this.loadedKey !== job.data.key) {
        this.forget(stale);
      }
      if (job.data?.onLoad !== undefined && (this.handle === null || this.loadedKey !== job.data.key)) {
        try {
          job.data.onLoad();
        } catch {
          // 合図の失敗で、引く回を落とさない
        }
      }
      const h = await this.ensure();
      /**
       * ⚠ **差し込みは打つ字の門(`maxMs`)の内側に置かない** ── 相手を読むのは呼び側の仕事で、
       *   重い写し(100k 行の表を NDJSON にして入れる)を 30 秒の門で切ると**正しく動いている写しを殺す**。
       * 🔴 ただし**時計はもう 1 つ**(`loadMaxMs`。#682 段④d の着地後レビュー)── 呼び側が仕事を**直列の列**で
       *   通すので、写す所に時計が無いと、止まった写しが**後ろの仕事を全部永久に塞ぐ**。
       */
      if (job.data !== undefined && this.loadedKey !== job.data.key) {
        const loading = job.data.load(h);
        // 🔴 写す所にも時計を置く(`loadMaxMs`)── 置かないと、止まった写しが呼び側の列を永久に塞ぐ
        if (job.loadMaxMs === undefined) await loading;
        else await this.race(h, loading, job.loadMaxMs, DUCKDB_LOAD_TOO_LONG);
        // ⚠ **入れ終わってから控える** ── 先に控えると、落ちた回に「入っている」と嘘をつく
        this.loadedKey = job.data.key;
      }
      return await body(h);
    } finally {
      this.flying -= 1;
      /**
       * ⚠ **飛んでいる間は畳まない** ── 0 になった回だけ時計を張り直す。
       * 🔴 **書き込みで作った物を持っている間は、長い時計を張る**(`hold`。#1163 依頼 370 ──
       *   以前は張らず、ページを読み込み直すまで約 180MB が残り続けた)。
       */
      if (this.flying === 0) this.armIdle(this.held ? this.holdIdleMs : this.idleMs);
    }
  }

  /**
   * 🔴 **時間で切る** ── 上流に中断の口が無いので、**畳むのが唯一の手**である。
   * ⚠ 畳んだ取っ手を**控えから外す**(外さないと、死んだ器へ次の問い合わせが飛ぶ)。
   */
  private raceQuery(h: DuckDbHandle, sql: string, maxMs: number, maxRows?: number): Promise<DuckDbRaw> {
    return this.race(h, h.query(sql, maxRows), maxMs, DUCKDB_TOO_LONG);
  }

  /**
   * 🔴 **どんな仕事でも、時計と競わせる**(問い合わせも、器へ写す所も同じ 1 本 ── §7)。
   * ⚠ 時計が先に鳴ったら**器を畳み**(`forget`)、遅れて届いた答えは**捨てる**(`settled`)。
   */
  private race<T>(h: DuckDbHandle, work: Promise<T>, maxMs: number, tooLong: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = this.setTimer(() => {
        if (settled) return;
        settled = true;
        this.forget(h);
        reject(new Error(tooLong));
      }, maxMs);
      work.then(
        (v) => {
          if (settled) return;
          settled = true;
          this.clearTimer(timer);
          resolve(v);
        },
        (e: unknown) => {
          if (settled) return;
          settled = true;
          this.clearTimer(timer);
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
    });
  }

  /**
   * その取っ手を捨てる。⚠ **いま持っている物と同じときだけ**控えを消す ──
   *   既に起こし直した後なら、新しいほうを巻き添えにしない。
   */
  private forget(h: DuckDbHandle): void {
    if (this.handle === h) {
      this.handle = null;
      this.opening = null;
      this.loadedKey = null;
      this.held = false;
    }
    void h.terminate().catch(() => undefined);
  }

  /**
   * いま畳む。⚠ **飛んでいる問い合わせがある間は畳まない**(黙って何もしない)。
   * 🔑 畳んだ後にまた `run` を呼べば**起こし直す** ── 片道にしない。
   */
  async release(): Promise<void> {
    this.cancelIdle();
    if (this.flying > 0) return;
    const h = this.handle;
    this.handle = null;
    this.opening = null;
    // ⚠ 畳んだら**差し込んだ物も消える** ── 起こし直した器は空である
    this.loadedKey = null;
    this.held = false;
    // ⚠ 明示に畳んだ回(面を閉じた)は「時間で消えた」ではない ── 前の印も下ろす
    this.heldExpired = false;
    if (h === null) return;
    /**
     * ⚠ 畳む側の例外は**飲む** ── ここで投げると、呼び側は「畳めなかった」と
     * 受け取るが、実際には**もう参照を捨てている**ので起こし直すしかない。
     * 🔑 状態と例外を食い違わせない(§「片道の操作を作らない」の裏面)。
     */
    await h.terminate().catch(() => undefined);
  }

  private ensure(): Promise<DuckDbHandle> {
    if (this.handle !== null) return Promise.resolve(this.handle);
    if (this.opening !== null) return this.opening;
    const p = this.opts
      .open()
      .then((h) => {
        this.handle = h;
        this.opening = null;
        return h;
      })
      .catch((e: unknown) => {
        /**
         * 🔴 **失敗を貼り付けない** ── `opening` を残すと、以後の `run` が
         * **永久に同じ失敗を返す**(電波が戻っても直らない)。捨てて、次で試し直させる。
         */
        this.opening = null;
        throw e;
      });
    this.opening = p;
    return p;
  }

  private armIdle(ms: number): void {
    this.cancelIdle();
    this.timer = this.setTimer(() => {
      this.timer = null;
      // 🔴 作った表を持ったまま時間で畳む回だけ、印を立てる(`release` が `held` を下ろす前に読む)
      const expired = this.held && this.handle !== null && this.flying === 0;
      // ⚠ `release` が `loadedKey` を捨てる前に控える
      const key = this.loadedKey;
      // ⚠ `release` は控えを**同期に**捨ててから畳む(`await` はその後)── 印はその直後に立てる
      //   (畳み終わりを待つと、その間に来た次の 1 回が印を読み損ねる)
      void this.release();
      if (expired) {
        this.heldExpired = true;
        this.heldExpiredKey = key;
      }
    }, ms);
  }

  private cancelIdle(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }
}
