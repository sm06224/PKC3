/**
 * 🔴 **ノート内データフローを評価する共通の窓口**(#2115 Phase 1 / PR-3)。
 *
 * 本文の下見(PR-3 の ` ```sql view= `)・グラフの `source: "view:…"`(PR-4)・Widget Bridge(PR-5)・
 * 書き出しの焼き込み(PR-6)が**同じ 1 本**を呼ぶ:
 *
 * 1. `buildNoteDataflow(body)` → `planViewEvaluation(graph, target)`。断られたら **SQLite を起動せず**そのまま返す
 * 2. 計画に添付が在れば、その bytes を読んで指紋(SHA-256)を作る(無ければ断る)
 * 3. `computeDataflowHash(plan, 指紋)` + 上限 を鍵にキャッシュを引く(無関係な段落の編集では走らせない)
 * 4. 外れたときだけ、直列の列(`embed-queue.ts`)から worker の `runNoteDataflow`(使い捨ての `:memory:`)へ
 *    ── 🔴 ただし Parquet / JSON / NDJSON の添付や大きいデータは DuckDB(`setDataflowDuckDbRunner`)へ振り分ける
 *    (`selectDataflowEngine`。v4.2 PR-7)。ふつうの規模のノートでは DuckDB を 1 バイトも読まない
 *
 * ## ⚠ 寿命
 *
 * キャッシュは {@link DataflowEngine} が持ち、`release()` で即座に捨てる(ノートを離れるとき)。
 * 器は**ビューの在るノートでだけ**作る(`sql-embed-hydrate.ts` が遅延で作る)── 無いノートでは何も起動しない。
 */
import {
  buildDataflowEvalRequest,
  dataflowFailureText,
  DATAFLOW_VIEW_LIMITS,
  extensionRefHint,
  extensionRefOf,
  missingAssetText,
  type DataflowEvalLimits,
  type DataflowEvalRequest,
  type DataflowEvalResult,
} from '@features/dataflow/eval-request';
import {
  buildNoteDataflow,
  computeDataflowHash,
  formatMissingSourceError,
  planViewEvaluation,
} from '@features/dataflow/dataflow-dag';
import { selectDataflowEngine } from '@features/dataflow/engine-select';
import { duckRunFailureText } from '@features/query/sql-guard';
import { sha256HexOfBytes } from '@features/sync/sha256';
import type { NoteDataflowGraph } from '@features/dataflow/types';
import type { LineageRuntimeStatus } from '@features/dataflow/lineage';

/** 評価し終えた答え 1 つ(図の札に出す物だけ)。 */
export type LineageStatusEntry = LineageRuntimeStatus extends ReadonlyMap<string, infer V> ? V : never;
import { enqueueEmbedJob } from './embed-queue';
import { rememberAssetByteSize } from '@adapter/platform/storage/asset-byte-sizes';

/** worker の `runNoteDataflow` を呼ぶ口。 */
export type DataflowRunner = (input: DataflowEvalRequest) => Promise<DataflowEvalResult>;
/** 添付の bytes を読む口(無ければ `null`)。 */
export type DataflowAssetReader = (assetKey: string) => Promise<Uint8Array | null>;

let globalRunner: DataflowRunner | null = null;
let globalAssetReader: DataflowAssetReader | null = null;
let globalDuckRunner: DataflowRunner | null = null;
let globalDuckRelease: (() => void) | null = null;

/**
 * 🔴 **DuckDB で評価する口を差す**(v4.2 PR-7。`main.ts` が 1 度、test が自分の物を)。
 * ⚠ 差しても DuckDB は起きない ── 起きるのは Parquet / JSON / 大きいデータの依頼が来たときだけ(`selectDataflowEngine`)。
 * @param release 面を離れるとき(`DataflowEngine.release`)に器を畳む口(飛んでいる間は何もしない)
 */
export function setDataflowDuckDbRunner(fn: DataflowRunner | null, release: (() => void) | null = null): void {
  globalDuckRunner = fn;
  globalDuckRelease = release;
}

/** 🔴 DuckDB の口が無い版の断り(Parquet / JSON / 大きいデータ)。 */
export const DATAFLOW_DUCKDB_MISSING =
  'このデータ(Parquet / JSON / 大容量データ)を評価するには DuckDB が必要です。このタブの PKC3 では DuckDB を使えません。再読み込みしてください';

/**
 * DuckDB の断りを画面の字へ直す。⚠ 見つからない表は SQLite と同じ案内(このノートで使える名前)にそろえる。
 */
export function duckFailureText(raw: string, graph: NoteDataflowGraph): string {
  // 🔴 拡張子付き(`FROM weather.parquet`)は、外した名前で引く案内を添える(v4.2 PR-9 ⑥-1)
  const ext = extensionRefOf(raw);
  const missing = /Table with name "?([^"\s]+)"? does not exist/i.exec(raw);
  if (missing !== null) {
    const text = dataflowFailureText(`no such table: ${missing[1] ?? ''}`, graph);
    // ⚠ `Table with name 売上.parquet` は上の 1 本が自分で案内を添える(二重に足さない)
    return ext === null || text.includes(extensionRefHint(ext.base)) ? text : `${text}。${extensionRefHint(ext.base)}`;
  }
  const base = duckRunFailureText(raw.replace(/^Error:\s*/, ''));
  return ext === null ? base : `${base} ${extensionRefHint(ext.base)}`;
}

/** 評価の口を差す(`main.ts` が 1 度、test が自分の物を)。⚠ 差さなければ「この版では評価できません」。 */
export function setDataflowRunner(fn: DataflowRunner | null): void {
  globalRunner = fn;
}
/** 添付を読む口を差す(`main.ts` が 1 度)。 */
export function setDataflowAssetReader(fn: DataflowAssetReader | null): void {
  globalAssetReader = fn;
}

/** 走る前に止められた(別のノートへ移った等)。⚠ 画面には出さない。 */
export class DataflowCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

/** キャッシュの鍵 → 答え。 */
export type DataflowCache = Map<string, Promise<DataflowEvalResult>>;

export interface DataflowEngineDeps {
  /** 省略 = `setDataflowRunner` で差した口。 */
  readonly run?: DataflowRunner | null;
  /** 省略 = `setDataflowAssetReader` で差した口。 */
  readonly readAsset?: DataflowAssetReader | null;
  /** 省略 = `setDataflowDuckDbRunner` で差した口(v4.2 PR-7)。 */
  readonly runDuck?: DataflowRunner | null;
  /** 省略 = キャッシュしない(毎回走る)。 */
  readonly cache?: DataflowCache;
}

export interface DataflowEvalOptions {
  readonly limits?: DataflowEvalLimits;
  /** 走らせる**直前**に問う。`false` なら走らずに {@link DataflowCancelled}。 */
  readonly alive?: () => boolean;
  /** すでに組んだ DAG(同じ本文で何度も呼ぶとき)。 */
  readonly graph?: NoteDataflowGraph;
}

export type DataflowTargetResult =
  | {
      readonly ok: true;
      readonly target: string;
      readonly targetKind: 'dataset' | 'view';
      /** 対象の直の依存元(ビューなら SQL が引く名前。データセットなら空)。 */
      readonly deps: readonly string[];
      readonly answer: DataflowEvalResult;
      readonly hash: string;
      /** キャッシュから返したか(test と計測のため)。 */
      readonly cached: boolean;
    }
  | { readonly ok: false; readonly error: string; readonly deps: readonly string[] };

/** キャッシュに持つ件数の天井(同じノートを編集し続けても積み上がらない)。 */
export const DATAFLOW_CACHE_MAX = 32;

/** bytes の指紋(SHA-256 の hex)。⚠ 使えれば `crypto.subtle`(主スレッドを塞がない)。 */
async function fingerprint(bytes: Uint8Array): Promise<string> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle !== undefined) {
    try {
      const d = new Uint8Array(await subtle.digest('SHA-256', bytes as unknown as BufferSource));
      return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // 下の同期の 1 本へ
    }
  }
  return sha256HexOfBytes(bytes);
}

/**
 * 🔴 **本文の 1 つの名前(ビュー / データセット)を評価する**(全消費者の唯一の入口)。
 * ⚠ 投げない(`DataflowCancelled` だけは投げる ── 画面に出さない印)。断りは `{ ok: false, error }`。
 */
export async function evaluateNoteDataflowTarget(
  body: string,
  targetName: string,
  deps: DataflowEngineDeps = {},
  opts: DataflowEvalOptions = {},
): Promise<DataflowTargetResult> {
  const graph = opts.graph ?? buildNoteDataflow(body);
  const plan = planViewEvaluation(graph, targetName);
  const view = graph.views.get(plan.ok ? plan.target : targetName);
  const direct = view?.deps ?? [];
  if (!plan.ok) {
    // ⚠ ビューの定義が断られていれば(名前・門・重複)、その理由を先に言う(「見つかりません」より正直)
    const own = graph.diagnostics.find((d) => d.name === targetName && d.kind !== 'missing-ref');
    return { ok: false, error: own?.why ?? plan.error, deps: direct };
  }
  // ⚠ 上流のビューが、このノートに無い名前を引いていれば、走らせる前に断る(SQLite を起動しない)
  for (const v of plan.views) {
    const m = v.missingRefs[0];
    if (m !== undefined) {
      return { ok: false, error: `ビュー「${v.name}」: ${formatMissingSourceError(m, graph)}`, deps: direct };
    }
  }
  // 添付の bytes と指紋
  const assets = new Map<string, Uint8Array>();
  const prints = new Map<string, string>();
  const readAsset = deps.readAsset === undefined ? globalAssetReader : deps.readAsset;
  for (const d of plan.datasets) {
    if (d.kind !== 'asset' || assets.has(d.assetKey)) continue;
    if (readAsset === null) {
      return { ok: false, error: 'このタブの PKC3 では添付のデータセットを読めません。再読み込みしてください', deps: direct };
    }
    const bytes = await readAsset(d.assetKey);
    if (bytes === null) return { ok: false, error: missingAssetText(d.name, d.assetKey), deps: direct };
    // 🔑 読んだ大きさを控える(次の描画から DuckDB の事前予告に使う ── #2186 ③)
    rememberAssetByteSize(d.assetKey, bytes.byteLength);
    assets.set(d.assetKey, bytes);
    prints.set(d.assetKey, await fingerprint(bytes));
  }
  const limits = opts.limits ?? DATAFLOW_VIEW_LIMITS;
  const hash = computeDataflowHash(plan, prints);
  const key = `${hash}:${String(limits.maxRows)}:${String(limits.maxSteps)}:${String(limits.maxMs)}`;
  const cache = deps.cache;
  const hit = cache?.get(key);
  let cached = true;
  let pending = hit;
  /** この回を DuckDB へ振り分けたか(断り文の直し方が違う)。⚠ キャッシュに当たった回は答えの印で分かる。 */
  let duck = false;
  if (pending === undefined) {
    cached = false;
    const request = buildDataflowEvalRequest(plan, assets, limits);
    if (typeof request === 'string') return { ok: false, error: request, deps: direct };
    // 🔴 器を選ぶのはここ 1 か所(本文の下見・グラフ・Widget Bridge・書き出しの焼き込みが全部通る)
    const choice = selectDataflowEngine(request.tables);
    duck = choice.engine === 'duckdb';
    const run = duck
      ? deps.runDuck === undefined
        ? globalDuckRunner
        : deps.runDuck
      : deps.run === undefined
        ? globalRunner
        : deps.run;
    pending = enqueueEmbedJob(async () => {
      if (opts.alive !== undefined && !opts.alive()) throw new DataflowCancelled();
      if (run === null) {
        throw new Error(
          duck ? DATAFLOW_DUCKDB_MISSING : 'このタブの PKC3 が古いままのため、ビューを評価できません。再読み込みしてください',
        );
      }
      const answer = await run(request);
      // ⚠ DuckDB の答えには必ず印を付ける(画面の「· DuckDB」)── SQLite の答えは触らない(字を 1 文字も変えない)
      return duck && answer.engine !== 'duckdb' ? { ...answer, engine: 'duckdb' as const } : answer;
    });
    if (cache !== undefined) {
      cache.set(key, pending);
      // 古い物から捨てる(Map は入れた順)
      while (cache.size > DATAFLOW_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      // ⚠ 失敗はキャッシュに残さない(直して保存したら、同じ鍵でも引き直せるように ── 止めた回も)
      const mine = pending;
      mine.catch(() => {
        if (cache.get(key) === mine) cache.delete(key);
      });
    }
  }
  try {
    const answer = await pending;
    return { ok: true, target: plan.target, targetKind: plan.targetKind, deps: direct, answer, hash, cached };
  } catch (e) {
    if (e instanceof DataflowCancelled) throw e;
    const raw = e instanceof Error ? e.message : String(e);
    return { ok: false, error: duck ? duckFailureText(raw, graph) : dataflowFailureText(raw, graph), deps: direct };
  }
}

/**
 * 🔴 **1 つの面(1 つのノートを描いている間)の評価器**。キャッシュを持ち、`release()` で即座に捨てる。
 * ⚠ 本文が変わっても(同じノートの編集)捨てない ── 鍵は入力の指紋なので、無関係な段落の編集は当たる。
 */
export class DataflowEngine {
  private readonly cache: DataflowCache = new Map();
  /** 本文 → DAG(直近の 1 つだけ。枠が何個あっても DAG は 1 回組む)。 */
  private graphFor: { body: string; graph: NoteDataflowGraph } | null = null;
  /**
   * 🔴 **いまの本文で評価し終えた答えの控え**(名前 → 行数・器 / 断り。v4.3 #2130 のデータフロー図が読む)。
   * ⚠ 図を開いても評価は**起こさない** ── ここに在る物(本文の下見・グラフ・ツールが既に評価した物)だけを反映する。
   * ⚠ 本文が変わったら捨てる(古い本文の行数を新しい図に出さない)。
   */
  private readonly settled = new Map<string, LineageStatusEntry>();
  private readonly settledListeners = new Set<() => void>();

  constructor(private readonly deps: Omit<DataflowEngineDeps, 'cache'> = {}) {}

  evaluate(body: string, targetName: string, opts: Omit<DataflowEvalOptions, 'graph'> = {}): Promise<DataflowTargetResult> {
    const graph = this.graph(body);
    const pending = evaluateNoteDataflowTarget(body, targetName, { ...this.deps, cache: this.cache }, {
      ...opts,
      graph,
    });
    pending.then(
      (r) => {
        // ⚠ 評価している間に本文が変わったら控えない(古い答え)
        if (this.graphFor?.graph !== graph) return;
        const name = r.ok ? r.target : targetName;
        this.settled.set(
          name,
          r.ok
            ? {
                ok: true,
                rows: r.answer.rows.length,
                truncated: r.answer.truncated,
                engine: r.answer.engine === 'duckdb' ? 'duckdb' : 'sqlite',
              }
            : { ok: false, error: r.error },
        );
        for (const fn of [...this.settledListeners]) fn();
      },
      () => undefined,
    );
    return pending;
  }

  /** 本文の DAG(直近の本文なら組み直さない)。 */
  graph(body: string): NoteDataflowGraph {
    if (this.graphFor?.body !== body) {
      this.graphFor = { body, graph: buildNoteDataflow(body) };
      this.settled.clear();
    }
    return this.graphFor.graph;
  }

  /** いまの本文で評価し終えた答え(名前 → 状態)。⚠ 写しを返す(呼び手が持ち続けても控えは動かない)。 */
  settledStatus(): ReadonlyMap<string, LineageStatusEntry> {
    return new Map(this.settled);
  }

  /** 評価が 1 つ終わるたびに呼ぶ。戻り値で外す。 */
  onSettled(fn: () => void): () => void {
    this.settledListeners.add(fn);
    return () => {
      this.settledListeners.delete(fn);
    };
  }

  /** 全部手放す(キャッシュ・DAG・DuckDB の器)。⚠ DuckDB は飛んでいる間は畳まない(`DuckDbLease.release`)。 */
  release(): void {
    this.cache.clear();
    this.graphFor = null;
    this.settled.clear();
    this.settledListeners.clear();
    globalDuckRelease?.();
  }

  /** test 用 ── いまキャッシュに持っている件数。 */
  get cacheSizeForTest(): number {
    return this.cache.size;
  }
}
