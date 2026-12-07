/**
 * 🔴 **本文に埋め込んだ SQL(` ```sql embed `)の答えを、見えたときに引いて表にする**(#1223)。
 *
 * `renderMarkdown` は**コード枠 + 空の器**(`sqlEmbedHostHtml`)しか出さない(features 層は
 * 引かない)。ここがその器を見つけて、引いて、表を入れる ── mermaid / chart / 数式と同じ骨組み
 * である(`mermaid-hydrate.ts` / `math-hydrate.ts`)。
 *
 * ## 決まっていること(Gemini 裁定 2026-10-01、issue #1223)
 *
 * - **鮮度 = 本文を開いたとき 1 回引き、同じ本文のうちは同じ答え。編集して保存すると引き直す**
 *   (Q2 = B)。⚠ だから**答えの鮮度を決める鍵は「本文」**(`sync` の `epoch`)で、
 *   同じ本文の中で何度描き直しても(別のブロックを編集しても)再び引かない。
 * - **相手はこの PKC のノート(sqlite)だけ・読むだけ**。字の門(`checkReadOnlySql`)と
 *   `PRAGMA query_only`(worker)の両方を通る ── SQL を打つ面と**同じ口**。
 * - **閲覧用の上限は別建てで小さく**(`SQL_EMBED_*`)。
 *
 * ## ⚠ 保存を待たせない
 *
 * `runReadOnlySql` は**保存と同じ worker・同じ接続**で走る。①**直列**(同時に走るのは全体で
 * 1 件 ── 本文が何枚あっても、枠が何個並んでいても)②**見えたときだけ**引く ③**時間と歩数は
 * 小さく**(2 秒 / 2 万歩)④**走らせる前に、書込の後ろへ並ぶ**(`main.ts` が `settled()` を
 * 挟む。保存した直後に引いて古い表を出さないため)。
 *
 * ## ⚠ 寿命
 *
 * 答えは**本文を描いている間だけ**持つ(不可侵指示 2026-07-27「ライフサイクル終端での即破棄」)。
 * `release()` で観測器・答えの控え・待ちを全部手放す(別のノートへ移る / 編集を抜けるとき)。
 */
import { checkReadOnlySql, sqlRunFailureText } from '@features/query/sql-guard';
import {
  EMBED_VIEW_REFRESH_FIELD,
  embedViewHeadHtml,
  isEmbedViewSource,
  SQL_EMBED_ATTR,
  SQL_EMBED_FETCH_ROWS,
  SQL_EMBED_MAX_MS,
  SQL_EMBED_MAX_STEPS,
  SQL_EMBED_MORE_FIELD,
  SQL_EMBED_PAGE_ROWS,
  SQL_EMBED_SAVED_FIELD,
  SQL_EMBED_SAVED_TEXT,
  SQL_EMBED_SRC_ATTR,
  sqlEmbedAnswerHtml,
  sqlEmbedFailureHtml,
  sqlEmbedPendingHtml,
  escapeSqlEmbedHtml,
  SQL_VIEW_ATTR,
  SQL_VIEW_ERROR_FIELD,
  SQL_VIEW_OPEN_ATTR,
  SQL_VIEW_STATUS_FIELD,
  SQL_VIEW_TABLE_FIELD,
  SQL_VIEW_TOGGLE_FIELD,
  sqlViewStatusText,
  type SqlEmbedAnswer,
} from '@features/markdown/sql-embed';
import { DataflowEngine, type DataflowTargetResult } from './dataflow-engine';
import { copyButtonHtml } from '@features/markdown/markdown-render';
import { embedViewTextOf, embedViewTitle, parseEmbedView } from '@features/markdown/embed-view';
import { watchVisible, type VisibleWatch } from './visible-watch';
import { enqueueEmbedJob } from './embed-queue';
import { knownAssetByteSize } from '@adapter/platform/storage/asset-byte-sizes';
import { chordHint } from './shortcut-hint';
import {
  DUCKDB_FORECAST_REASON_TEXT,
  forecastDataflowEngine,
} from '@features/dataflow/engine-select';
import type { NoteDataflowGraph } from '@features/dataflow/types';

/** 🔑 ビュー枠の DuckDB 事前予告の印の欄(#2162 §3)。 */
export const SQL_VIEW_ENGINE_FIELD = 'sql-view-engine';

/**
 * 🔴 **ビュー枠の「DuckDB 予定」の印**(#2162 §3)── 評価の前(答えを待つ間)に、DuckDB で評価される見込みを言う。
 * ⚠ 本文から読める形(形式・本文の表の升の数)と手元に控えた添付の大きさ(#2186 ③)だけで決める純関数の答え(`forecastDataflowEngine`)── DuckDB を
 *   起動しない・添付を読まない。SQLite の見込みなら空の字(通常のビュー枠には何も足さない)。
 */
export function duckDbForecastHtml(graph: NoteDataflowGraph, name: string): string {
  const c = forecastDataflowEngine(graph, name, knownAssetByteSize);
  if (c.engine !== 'duckdb') return '';
  const tip = `初回は DuckDB の読み込みに数秒と通信が必要です(${DUCKDB_FORECAST_REASON_TEXT[c.reason]})`;
  return `<span data-pkc-field="${SQL_VIEW_ENGINE_FIELD}" title="${escapeSqlEmbedHtml(tip)}">DuckDB 予定</span>`;
}

/** 打っている途中の面で、SQL が止まってから引くまでの待ち(ms)。 */
export const SQL_EMBED_TYPING_MS = 300;

/** 引く口(`runReadOnlySql` と同じ形)。⚠ `guest` は無い ── 相手はこの PKC だけ。 */
export type SqlEmbedRunner = (
  sql: string,
  limits: { maxRows: number; maxSteps: number; maxMs: number },
) => Promise<{
  columns: string[];
  rows: Array<Array<string | number | null>>;
  truncated: boolean;
  ms: number;
}>;

let runner: SqlEmbedRunner | null = null;

/**
 * 引く口を差す(`main.ts` が 1 度、test が自分の物を)。
 * ⚠ 差さなければ「この版では引けません」の 1 行が出る(黙って空にしない)。
 */
export function setSqlEmbedRunner(fn: SqlEmbedRunner | null): void {
  runner = fn;
}

/**
 * 🔴 **既製の表(` ```embed `)を作る口**(#1966 4-2)。受け取るのは見出しの `embed` の後ろの字。
 * ⚠ 断り(表の名前の打ち間違い・スマートフォルダが無い等)は `Error` の字をそのまま画面に出す。
 */
export type EmbedViewRunner = (text: string) => Promise<SqlEmbedAnswer>;
let viewRunner: EmbedViewRunner | null = null;

/** 既製の表を作る口を差す(`main.ts` が 1 度、test が自分の物を)。 */
export function setEmbedViewRunner(fn: EmbedViewRunner | null): void {
  viewRunner = fn;
}

/** 走る前に止められた(別のノートへ移った等)。⚠ 画面には出さない。 */
export class SqlEmbedCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

/**
 * 🔴 **直列の列**は `embed-queue.ts` の 1 本(ノート内の仮想ビューと共有する ── 全体で 1 本)。
 */

/**
 * 答えを 1 件引く。⚠ **ここが閲覧用の唯一の入口**(画面の埋め込みも、書き出しの焼き込みも)。
 *
 * @param alive 走らせる**直前**に問う。`false` なら引かずに {@link SqlEmbedCancelled}
 * @throws Error 画面に出せる字(字の門の断り / engine の失敗)
 */
export function askSqlEmbed(src: string, alive: () => boolean = () => true): Promise<SqlEmbedAnswer> {
  const job = async (): Promise<SqlEmbedAnswer> => {
    if (!alive()) throw new SqlEmbedCancelled();
    /**
     * 🔴 **既製の表**(#1966 4-2)── 器は同じ・列も同じ(直列 1 本)で、作るのは SQL ではなく既製の表。
     * ⚠ 字の門(`checkReadOnlySql`)へは通さない(SQL ではない ── `@` で始まる字は門が断る)。
     */
    const viewText = embedViewTextOf(src);
    if (viewText !== null) {
      const parsed = parseEmbedView(viewText);
      if (!parsed.ok) throw new Error(parsed.why);
      const make = viewRunner;
      if (make === null) throw new Error('このタブの PKC3 が古いままのため、表を作れません。再読み込みしてください');
      return { ...(await make(viewText)), title: embedViewTitle(parsed.spec) };
    }
    // ⚠ 断り文は SQL を打つ面と同じ(`checkReadOnlySql` の `why`)
    const check = checkReadOnlySql(src);
    if (!check.ok) throw new Error(check.why);
    const run = runner;
    if (run === null) throw new Error('このタブの PKC3 が古いままのため、SQL を実行できません。再読み込みしてください');
    try {
      // ⚠ 打つのは**全角を直した後の字**(`check.sql`)── 元の字を渡さない
      const r = await run(check.sql, {
        maxRows: SQL_EMBED_FETCH_ROWS,
        maxSteps: SQL_EMBED_MAX_STEPS,
        maxMs: SQL_EMBED_MAX_MS,
      });
      return { columns: r.columns, rows: r.rows, truncated: r.truncated };
    } catch (e) {
      throw new Error(sqlRunFailureText(e instanceof Error ? e.message : String(e)), { cause: e });
    }
  };
  return enqueueEmbedJob(job);
}

/**
 * 🔴 **ほかのノートを保存したら、既製の表を作り直す**(#1966 4-2。user 裁定「更新ボタン + 他のノートを保存したときの
 *   自動再取得(デバウンス付き)」)。
 *
 * ⚠ 保存のたびに走らせない ── 書き終わってから {@link EMBED_VIEW_STALE_MS} 何も書かれなかったら 1 回だけ
 *   (続けて打っている間に何度も集めない。集めるのは保存と同じ worker の列の後ろ)。
 * ⚠ 作り直すのは**既製の表だけ**(` ```sql embed ` は今までどおり、本文を開いた / 保存したときの答え ── #1223 Q2 = B)。
 * ⚠ 前の表は新しい答えが来るまで見せたまま(下の本文を上下に揺らさない)。
 */
export const EMBED_VIEW_STALE_MS = 1000;
const liveHydrators = new Set<SqlEmbedHydrator>();
let staleTimer: ReturnType<typeof setTimeout> | null = null;

/** 書き終わった合図(`main.ts` の `onWriting(false)`)。⚠ 何度呼んでも、止まってから 1 回。 */
export function markEmbedViewsStale(): void {
  if (staleTimer !== null) clearTimeout(staleTimer);
  staleTimer = setTimeout(() => {
    staleTimer = null;
    for (const h of liveHydrators) h.refreshViews();
  }, EMBED_VIEW_STALE_MS);
}

/** test 用 ── 生きている係の数(手放した係は数えない)。 */
export function liveEmbedHydratorCountForTest(): number {
  return liveHydrators.size;
}

/**
 * 🔴 **「ほかのノートを保存した」を、ノートの一覧(`entryMetas`)が差し替わったことで知る**(着地前レビュー)。
 *
 * ⚠ 1 稿目は store の列の「書いている」合図(`onWriting`)で知っていた ── ところがその合図は**読むだけの依頼**
 *   (本文を開く・履歴の一覧など)でも鳴るので、**ノートを 1 つ開くたびに表を 2 回作っていた**。
 * 🔑 一覧が新しい Map になるのは、書いた刻みが届いたとき(`ENTRY_STAMPED`)・作る・消す・名前を変える…
 *   **書いたときだけ**である(選ぶ・開くでは差し替わらない)。
 * @returns 見張りを外す関数
 */
export function connectEmbedViewStale(d: {
  getState(): { readonly entryMetas: unknown };
  onState(listener: (s: { readonly entryMetas: unknown }) => void): () => void;
}): () => void {
  let last = d.getState().entryMetas;
  return d.onState((s) => {
    if (s.entryMetas === last) return;
    last = s.entryMetas;
    markEmbedViewsStale();
  });
}

/** test 用 ── 待っている作り直しを捨てる。 */
export function resetEmbedViewStaleForTest(): void {
  if (staleTimer !== null) clearTimeout(staleTimer);
  staleTimer = null;
  liveHydrators.clear();
}

/** 既製の表の名前(読めなければ汎用の名前 ── 断りの 1 行の上にも「更新」を置くため)。 */
function viewTitleOf(src: string): string {
  const text = embedViewTextOf(src);
  const parsed = text === null ? null : parseEmbedView(text);
  return parsed?.ok === true ? embedViewTitle(parsed.spec) : '表';
}

/**
 * 1 つの面(本文の器)が持つ、埋め込みの面倒を見る係。
 *
 * ⚠ **面ごとに 1 つ**(`DetailRenderer` が 1 つ持つ)。観測器もその中で 1 つ ──
 * `sync` のたびに作らない(`mermaid-hydrate.ts` が 121 個作った失敗の再演を避ける)。
 */
export class SqlEmbedHydrator {
  /**
   * @param opts.copyButton 答えの表に ⧉(コピー)を付けるか(既定 true)。⚠ 別ウィンドウ(章の窓)は
   *   押した先の受け手が無いので付けない。
   * @param opts.eager 見えるのを待たずに引くか(既定 false)。⚠ 別ウィンドウの要素は本体の観測器で
   *   「見えた」を取れる保証が無いので、そこでは直ちに引く(直列の列は共通なので保存は待たせない)。
   */
  constructor(private readonly opts: { readonly copyButton?: boolean; readonly eager?: boolean } = {}) {}

  /** いまの鍵(本文)。⚠ `null` = まだ何も描いていない / 手放した後。 */
  private epoch: string | null = null;
  /** 鍵が変わる / 手放すたびに進む。⚠ 古い世代の答えは画面に当てない。 */
  private gen = 0;
  /** SQL の字 → 答え。⚠ **鍵が変わったら捨てる**(同じ本文のうちだけ再利用する)。 */
  private readonly cache = new Map<string, Promise<SqlEmbedAnswer>>();
  private watch: VisibleWatch | null = null;
  private readonly watching = new Set<HTMLElement>();
  /** 器 → どの鍵で予約したか。⚠ 同じ鍵で予約済みの器は触らない。 */
  private readonly scheduled = new WeakMap<HTMLElement, string>();
  private readonly answers = new WeakMap<HTMLElement, SqlEmbedAnswer>();
  private readonly shown = new WeakMap<HTMLElement, number>();
  private readonly bound = new WeakSet<HTMLElement>();
  /** 🔴 答えに「保存したときの結果」を添える器(2 列の下見。#1254 §1)。⚠ `sync` のたびに根ごと決まる。 */
  private readonly savedNote = new WeakSet<HTMLElement>();
  /** 🔴 打っている最中の面の器(引く前に {@link SQL_EMBED_TYPING_MS} 待つ)。 */
  private readonly typing = new WeakSet<HTMLElement>();
  /** 器 → 「引いています」の 1 行を書いた世代。⚠ 手放した後も居座らせないための印。 */
  private readonly pendingLine = new WeakMap<HTMLElement, number>();
  /** 🔴 既製の表の器のうち、一度でも引いた物(作り直しの対象 ── まだ見えていない器は見えたときに引く)。 */
  private readonly viewHosts = new Set<HTMLElement>();
  /** 🔴 作り直しのとき、「さらに N 行」で広げた行数を保つ器(着地前レビュー ── 読んでいる最中に縮めない)。 */
  private readonly keepShown = new WeakSet<HTMLElement>();
  /** 🔴 ノート内の仮想ビューの評価器(#2115 PR-3)。⚠ 枠が見えた本文でだけ作る ── 無いノートでは `null` のまま。 */
  private dataflow: DataflowEngine | null = null;
  /** 仮想ビューの枠 → 結果の表を開いているか(押して切り替えた値。無ければ見出しの `embed` の有無)。 */
  private readonly viewOpen = new WeakMap<HTMLElement, boolean>();
  /** 仮想ビューの枠 → いま出している評価の結果。 */
  private readonly viewResults = new WeakMap<HTMLElement, DataflowTargetResult>();

  /** test 用 ── 仮想ビューの評価器を作ったか / キャッシュの件数(作っていなければ `null`)。 */
  get dataflowCacheSizeForTest(): number | null {
    return this.dataflow?.cacheSizeForTest ?? null;
  }

  /**
   * `root` の中の器を面倒みる。**描くたびに呼んでよい**(冪等)。
   *
   * @param epoch 答えの鮮度を決める鍵。⚠ **本文そのもの**を渡す(同じ本文のうちは同じ答え、
   *   変われば引き直す)。別の本文と衝突させない。
   * @param savedNote 🔴 答えに「保存したときの結果」を添える(2 列の下見だけが立てる。#1254 §1)。
   *   ⚠ 下見の鍵は**編集に入った時点の保存済みの本文**なので、打っている最中の SQL の答えではない。
   */
  sync(root: Element, epoch: string, savedNote = false, typing = savedNote): void {
    liveHydrators.add(this);
    if (epoch !== this.epoch) {
      this.epoch = epoch;
      this.gen += 1;
      this.cache.clear();
    }
    // ⚠ 差し替えで根の外へ出た器の観測は外す(観測器に死んだ節点を持たせ続けない)
    for (const h of [...this.watching]) {
      if (root.contains(h)) continue;
      this.watch?.unobserve(h);
      this.watching.delete(h);
    }
    for (const host of root.querySelectorAll<HTMLElement>(`[${SQL_EMBED_ATTR}]`)) {
      // ⚠ 予約済みでも毎回決める(器はどちらか 1 つの根にしか居ない ── 面ごとに答えが変わる)
      if (savedNote) this.savedNote.add(host);
      else this.savedNote.delete(host);
      if (typing) this.typing.add(host);
      else this.typing.delete(host);
      if (this.scheduled.get(host) === epoch) continue;
      this.scheduled.set(host, epoch);
      this.observe(host);
    }
    /**
     * 🔴 **ノート内の仮想ビューの枠**(#2115 PR-3)。⚠ 枠の無い本文では評価器を作らない(定常コスト 0)。
     * 🔑 鍵は本文そのもの(`epoch`)── 評価器は本文から DAG を組み、入力の指紋でキャッシュを引くので、
     *   無関係な段落の編集で描き直しても再び走らない。
     */
    for (const host of root.querySelectorAll<HTMLElement>(`[${SQL_VIEW_ATTR}]`)) {
      if (this.scheduled.get(host) === epoch) continue;
      this.scheduled.set(host, epoch);
      this.observe(host);
    }
  }

  /**
   * 🔴 **ノート内データフローの評価器を貸す**(v4.2 PR-4)── グラフの `"source": "view:…"` も、` ```sql view= ` の下見と
   * 同じキャッシュを引く(2 つ目のキャッシュを作らない)。⚠ 借りた側は呼ぶたびにこれを引く(`release()` で入れ替わる)。
   */
  dataflowEngine(): DataflowEngine {
    this.dataflow ??= new DataflowEngine();
    return this.dataflow;
  }

  /** いま面倒を見ている本文(`sync` に渡した最後の本文。手放した後は `null`)。 */
  currentBody(): string | null {
    return this.epoch;
  }

  /** 全部手放す(観測・答え・待ち)。⚠ 手放した後も `sync` で再び使える。 */
  release(): void {
    this.watch?.disconnect();
    this.watch = null;
    this.watching.clear();
    this.cache.clear();
    this.viewHosts.clear();
    // 🔴 ノート内の仮想ビューの答えも即座に捨てる(別のノートのデータを溜め込まない)
    this.dataflow?.release();
    this.dataflow = null;
    liveHydrators.delete(this);
    this.epoch = null;
    this.gen += 1;
  }

  /**
   * 🔴 **既製の表を作り直す**(「更新」ボタン / ほかのノートの保存)。⚠ 引いたことのある器だけ ──
   *   見えていない器は、見えたときに(控えを捨てたので)新しく作る。
   */
  refreshViews(): void {
    if (this.epoch === null) return;
    for (const src of [...this.cache.keys()]) if (isEmbedViewSource(src)) this.cache.delete(src);
    for (const host of [...this.viewHosts]) {
      if (!host.isConnected) {
        this.viewHosts.delete(host);
        continue;
      }
      this.keepShown.add(host);
      /**
       * ⚠ **いま画面に出ていない器は引かない**(着地前レビュー)── 本文が畳まれた面(`display: none`)で保存のたびに
       *   走査しない。見えたときに引くよう観測へ戻す(控えは捨ててあるので、見えたら新しい答えを作る)。
       */
      if (host.getClientRects().length === 0) this.observe(host);
      else this.run(host);
    }
  }

  /** 1 つの器だけ作り直す(その器の「更新」)。 */
  private refreshOne(host: HTMLElement): void {
    this.cache.delete(host.getAttribute(SQL_EMBED_SRC_ATTR) ?? '');
    this.keepShown.add(host);
    this.run(host);
  }

  /** test 用 ── いま作り直しの対象として生きている器の数(手放したら 0)。 */
  get viewHostCountForTest(): number {
    return this.viewHosts.size;
  }

  private observe(host: HTMLElement): void {
    // ⚠ 観測器の無い環境(古い端末)では**見えるのを待たず**引く(出ないよりよい)
    if (this.opts.eager === true || typeof IntersectionObserver !== 'function') {
      this.go(host);
      return;
    }
    this.watch ??= watchVisible((h) => {
      this.watching.delete(h);
      this.go(h);
    });
    this.watching.add(host);
    this.watch.observe(host);
  }

  private go(host: HTMLElement): void {
    if (this.epoch === null) return;
    if (host.hasAttribute(SQL_VIEW_ATTR)) {
      this.runView(host);
      return;
    }
    /**
     * 🔴 **打っている途中の SQL は、300 ms 止まってから引く**(#1223 の残り。2 列の下見・1 画面編集)。
     * ⚠ 直す前は打鍵のたびに「別の SQL」として引いていたので、`SELECT * FR` のような途中の字で
     *   エラーの 1 行がちらついた。控え(同じ SQL の答え)が在るときは待たずに出す。
     * ⚠ 読む面(保存済みの本文)は打たれないので待たない。待っている間に器が外れた / 世代が替わったら引かない。
     */
    const sql = host.getAttribute(SQL_EMBED_SRC_ATTR) ?? '';
    if (this.typing.has(host) && !this.cache.has(sql)) {
      const waitGen = this.gen;
      // 待っている間も「引いています」は出す(空の器のときだけ。前の表は見せたまま)
      this.showPending(host, waitGen);
      setTimeout(() => {
        if (waitGen !== this.gen || !host.isConnected) return;
        this.run(host);
      }, SQL_EMBED_TYPING_MS);
      return;
    }
    this.run(host);
  }

  /**
   * 🔴 **引いている間は 1 行出す**(#1254 §1)。⚠ **器が空のときだけ** ── 前の答えの表が
   * 残っている器(同じ器を引き直すとき)は、新しい答えが来るまでその表を見せたままにする
   * (一瞬 1 行に縮めると、下の本文が上下に揺れる)。
   */
  private showPending(host: HTMLElement, at: number): void {
    host.setAttribute('data-pkc-sql-embed-state', 'pending');
    if (this.pendingLine.has(host) || !host.hasChildNodes()) {
      host.innerHTML = sqlEmbedPendingHtml(isEmbedViewSource(host.getAttribute(SQL_EMBED_SRC_ATTR) ?? ''));
      this.pendingLine.set(host, at);
    }
  }

  private run(host: HTMLElement): void {
    if (this.epoch === null) return;
    const at = this.gen;
    const stale = (): boolean => at !== this.gen;
    const sql = host.getAttribute(SQL_EMBED_SRC_ATTR) ?? '';
    const view = isEmbedViewSource(sql);
    if (view) {
      this.viewHosts.add(host);
      this.bind(host);
    }
    let answer = this.cache.get(sql);
    if (answer === undefined) {
      answer = askSqlEmbed(sql, () => !stale());
      this.cache.set(sql, answer);
    }
    this.showPending(host, at);
    /** 手放した / 世代が変わったとき、**自分が書いた**「引いています」だけを消す(嘘にしない)。 */
    const dropPending = (): void => {
      if (this.pendingLine.get(host) !== at) return;
      this.pendingLine.delete(host);
      host.textContent = '';
    };
    answer.then(
      (a) => {
        if (stale()) {
          dropPending();
          return;
        }
        this.answers.set(host, a);
        const kept = this.keepShown.has(host) ? this.shown.get(host) : undefined;
        this.keepShown.delete(host);
        this.shown.set(host, kept ?? SQL_EMBED_PAGE_ROWS);
        this.bind(host);
        this.draw(host);
      },
      (e: unknown) => {
        if (stale() || e instanceof SqlEmbedCancelled) {
          dropPending();
          return;
        }
        this.pendingLine.delete(host);
        const why = e instanceof Error ? e.message : String(e);
        // ⚠ 既製の表は断りの上にも名前と「更新」を置く(直したら押して作り直せる)
        host.innerHTML = view
          ? embedViewHeadHtml(viewTitleOf(sql), true) + sqlEmbedFailureHtml(why, true, null, true)
          : sqlEmbedFailureHtml(why, true, chordHint('view-sql'));
        host.setAttribute('data-pkc-sql-embed-state', 'failed');
      },
    );
  }

  private draw(host: HTMLElement): void {
    const a = this.answers.get(host);
    if (a === undefined) return;
    this.pendingLine.delete(host);
    host.innerHTML = sqlEmbedAnswerHtml(a, this.shown.get(host) ?? SQL_EMBED_PAGE_ROWS, true);
    // ⚠ 既製の表は作るたびに最新なので「保存したときの結果」とは言わない(着地前レビュー)
    if (this.savedNote.has(host) && !isEmbedViewSource(host.getAttribute(SQL_EMBED_SRC_ATTR) ?? '')) {
      const note = host.ownerDocument.createElement('p');
      note.setAttribute('data-pkc-field', SQL_EMBED_SAVED_FIELD);
      note.textContent = SQL_EMBED_SAVED_TEXT;
      host.append(note);
    }
    host.setAttribute('data-pkc-sql-embed-state', 'ready');
    /**
     * ⚠ **列の並べ替えは付けない** ── `applyTableSort` は描くたびに本文の表へ付けるが、
     *   ここは「さらに N 行」で行を追加するので、並べ替えると**足した行の位置が食い違う**。
     *   付与済みの印を先に置いておけば、あちらは触らない(冪等の門が読む印)。
     */
    this.decorateTable(host);
  }

  /** 答えの表の後始末(並べ替えを付けない印 + ⧉)── `sql embed` と仮想ビューの共通の 1 本。 */
  private decorateTable(host: HTMLElement): void {
    const table = host.querySelector('table');
    table?.setAttribute('data-pkc-table-sort-ready', 'true');
    /**
     * 🔴 **答えの表にも、本文の表と同じ ⧉(コピー)を付ける**(#1254 §3 改善 E。Gemini 裁定 = a)。
     *
     * > user の物語:本文の表は右上の ⧉ で表計算に貼れる。**SQL の答えの表だけ**は ⧉ が無く、
     * > 選択して貼るしかなかった。
     *
     * ⚠ **別の実装を作らない** ── 器は本文の表と同じ(`.pkc-md-block` + `kind="table"` + 同じ
     *   `copyButtonHtml`)で、押した結果は `copy-md-block` の 1 本(読むのは `readTableRows`、
     *   並べ替えの矢印を字に混ぜない #1150 の直しもそこに在る)。
     * ⚠ **コピーされるのは、いま画面に出ている行**(`shown` ぶんだけ描いた表をそのまま読む。
     *   「さらに N 行」を押す前は 200 行まで)。**表だけを包む** ── 「さらに N 行」・注記・
     *   「保存したときの結果」・「答えを引いています…」は器の外なので、コピーに混ざらない。
     * ⚠ **▾(形を選ぶ口)は付けない** ── あれは本文の表を書き換える口を含み、答えの表には
     *   書き換える本文が無い。⚠ 並べ替えも付けない(上の註記)。
     * ⚠ 書き出し(`bakeSqlEmbeds`)は ⧉ を持たない(閲覧側に受け手が居ない)── 画面の器だけ。
     */
    if (table !== null && this.opts.copyButton !== false) {
      const block = host.ownerDocument.createElement('div');
      block.className = 'pkc-md-block';
      block.setAttribute('data-pkc-md-block-kind', 'table');
      block.insertAdjacentHTML('beforeend', copyButtonHtml('table'));
      table.replaceWith(block);
      block.append(table);
    }
  }

  /**
   * 🔴 **ノート内の仮想ビューを評価して枠に出す**(#2115 PR-3)。
   * ⚠ 前の答えがある枠は、新しい答えが来るまでそれを見せたまま(下の本文を揺らさない)。
   */
  private runView(host: HTMLElement): void {
    const body = this.epoch;
    if (body === null) return;
    const at = this.gen;
    const name = host.getAttribute(SQL_VIEW_ATTR) ?? '';
    this.dataflow ??= new DataflowEngine();
    const engine = this.dataflow;
    this.bindView(host);
    if (!this.viewResults.has(host)) {
      const graph = engine.graph(body);
      const deps = graph.views.get(name)?.deps ?? [];
      host.innerHTML =
        `<div data-pkc-field="${SQL_VIEW_STATUS_FIELD}"><span>${escapeSqlEmbedHtml(sqlViewStatusText(name, deps, null))}</span>${duckDbForecastHtml(graph, name)}</div>` +
        sqlEmbedPendingHtml();
      host.setAttribute('data-pkc-sql-view-state', 'pending');
    }
    engine.evaluate(body, name, { alive: () => at === this.gen }).then(
      (r) => {
        if (at !== this.gen || !host.isConnected) return;
        this.viewResults.set(host, r);
        this.drawView(host);
      },
      () => {
        // 止められた(別のノートへ移った等)── 画面には出さない
      },
    );
  }

  private drawView(host: HTMLElement): void {
    const r = this.viewResults.get(host);
    if (r === undefined) return;
    const name = host.getAttribute(SQL_VIEW_ATTR) ?? '';
    const status = (text: string, toggle: string): string =>
      `<div data-pkc-field="${SQL_VIEW_STATUS_FIELD}"><span>${escapeSqlEmbedHtml(text)}</span>${toggle}</div>`;
    if (!r.ok) {
      // 🔑 評価できなかったときも DuckDB の見込みを残す(オフラインで DuckDB を読めなかった理由が分かるように。#2162 §3)
      const forecast = this.epoch === null || this.dataflow === null ? '' : duckDbForecastHtml(this.dataflow.graph(this.epoch), name);
      host.innerHTML =
        status(sqlViewStatusText(name, r.deps, null), forecast) +
        `<p data-pkc-field="${SQL_VIEW_ERROR_FIELD}" role="alert">${escapeSqlEmbedHtml(`ビューを評価できませんでした: ${r.error}`)}</p>`;
      host.setAttribute('data-pkc-sql-view-state', 'failed');
      return;
    }
    const open = this.viewOpen.get(host) ?? host.hasAttribute(SQL_VIEW_OPEN_ATTR);
    const toggle = `<button type="button" data-pkc-field="${SQL_VIEW_TOGGLE_FIELD}" aria-expanded="${String(open)}">${open ? '閉じる' : '結果表を見る'}</button>`;
    const answer: SqlEmbedAnswer = { columns: r.answer.columns, rows: r.answer.rows, truncated: r.answer.truncated };
    host.innerHTML =
      status(sqlViewStatusText(name, r.deps, { ...answer, engine: r.answer.engine }), toggle) +
      (open
        ? `<div data-pkc-field="${SQL_VIEW_TABLE_FIELD}">${sqlEmbedAnswerHtml(answer, this.shown.get(host) ?? SQL_EMBED_PAGE_ROWS, true)}</div>`
        : '');
    host.setAttribute('data-pkc-sql-view-state', 'ready');
    if (open) this.decorateTable(host);
  }

  /** 仮想ビューの「結果表を見る / 閉じる」と「さらに N 行」(枠ごとに 1 回だけ付ける)。 */
  private bindView(host: HTMLElement): void {
    if (this.bound.has(host)) return;
    this.bound.add(host);
    host.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!(t instanceof Element)) return;
      if (t.closest(`[data-pkc-field="${SQL_VIEW_TOGGLE_FIELD}"]`) !== null) {
        this.viewOpen.set(host, !(this.viewOpen.get(host) ?? host.hasAttribute(SQL_VIEW_OPEN_ATTR)));
        this.drawView(host);
        return;
      }
      if (t.closest(`[data-pkc-field="${SQL_EMBED_MORE_FIELD}"]`) === null) return;
      this.shown.set(host, (this.shown.get(host) ?? SQL_EMBED_PAGE_ROWS) + SQL_EMBED_PAGE_ROWS);
      this.drawView(host);
    });
  }

  /** 「さらに N 行」を受ける(器ごとに 1 回だけ付ける ── 描き直しても積まない)。 */
  private bind(host: HTMLElement): void {
    if (this.bound.has(host)) return;
    this.bound.add(host);
    host.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!(t instanceof Element)) return;
      if (t.closest(`[data-pkc-field="${EMBED_VIEW_REFRESH_FIELD}"]`) !== null) {
        this.refreshOne(host);
        return;
      }
      if (t.closest(`[data-pkc-field="${SQL_EMBED_MORE_FIELD}"]`) === null) {
        return;
      }
      this.shown.set(host, (this.shown.get(host) ?? SQL_EMBED_PAGE_ROWS) + SQL_EMBED_PAGE_ROWS);
      this.draw(host);
    });
  }
}
