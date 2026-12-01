/**
 * ブラウザの AI(WebMCP)に渡す**道具 7 本**の定義(#1407 段① / 段④ / #2119 セクション B)。
 *
 * | 道具 | 範囲 | できること |
 * |---|---|---|
 * | `pkc_search_notes` | read | 全文検索して、見つかったノートを**本文つき**で返す |
 * | `pkc_read_note` | read | ID で 1 件読む |
 * | `pkc_list_tags` | read | タグの一覧(件数つき) |
 * | `pkc_create_note` | write | ノートを 1 件作る |
 * | `pkc_append_note` | write | ノートの末尾に字を書き足す(#1407 段④) |
 * | `pkc_inspect_note` | read | ノートの構造(見出し木・ブロック構成・データフロー)を返す(#2119) |
 * | `pkc_read_note_data` | read | ノートの中のデータセット / ビュー / グラフの元データを列と行で返す(#2119) |
 *
 * ## 守っていること
 *
 * 1. 🔴 **許可は `execute` の中で見る**(`gate`)── 道具の登録は flag がオンなら済んでいるが、
 *    **許可が無いまま中身が渡る経路を作らない**。断られたら例外ではなく
 *    `isError: true` の結果で返す(AI が理由を読める)。
 * 2. 🔴 **作る道は `pkc.createEntry`(C-4)と同じ関数を通る** ── 検査も(`parseCreateEntryParams`)、
 *    画面に出る形も(`deps.createEntry` は `main.ts` が bridge に渡す物と**同じ 1 本**)。
 *    2 つ目の作成経路を作らない。
 * 3. 🔴 **生の SQL は出さない。** 探すのは既存の全文検索の op、タグは既存のタグの集計である。
 * 4. 🔴 **system 領域のノート(メッセージ等)は読ませない** ── 読む道は `entryMetas`(user 領域だけ)
 *    を通った ID に限る(`getBody` は領域を見ないので、ID を直に渡すと漏れる)。
 * 5. 🔴 **呼び出しの回数に上限を置く**(1 分に `MAX_PER_MINUTE` ── `pkc.createEntry` の窓口と同じ数)。
 *    AI の道具は postMessage の窓口(`message-bridge`)を通らないので、あちらの上限が効かない。
 *    超えたら断る(許可を聞く前に ── 暴走した AI にダイアログを出し続けさせない)。
 * 6. 返す本文には上限を置く(`MAX_BODY`。作る側と同じ桁)。切ったら `bodyTruncated: true` と言う
 *    (黙って切ると、AI は「これが全文」と読む)。
 * 7. 🔴 **書き足す道は既存の追記(`APPEND_TO_ENTRY`)と同じ 1 本**(`appendAndSettle` ── PDF の
 *    「ノートへ引く」と同じ口)。「書き足しました」は **disk に着いてから**返す。編集中などで
 *    断られたら、その理由を返す(AI が「書いた」と user に言ってしまわない)。
 * 8. 🔴 **データを読む道(`pkc_read_note_data`)は、ノートに人が書いた名前だけを受ける**(#2119)。任意の SQL 文字列は
 *    受けない(`sql` / `query` を渡されたら断る)── ビューの評価は既存の `evaluateNoteDataflowTarget`(使い捨ての
 *    `:memory:`・行数 / 歩数 / 時間の上限・DuckDB への振り分け)と同じ 1 本を通る。返す行数と字数には上限を置き、
 *    切ったら `truncated: true` / `totalRows` / `returnedRows` で言う。
 *
 * ⚠ 画面に出る字(説明文・断り文)は `ui-terms` の門を通る。
 */

import { collectEntryTags } from '@features/flavor/entry-tags';
import { UNSET } from '@features/query/group-by';
import { AGENT_DENIED_TEXT, type AgentGate } from '@features/agent/agent-gate';
import type { ModelContextTool, ToolResult } from '@features/agent/webmcp-types';
import { MAX_BODY, parseCreateEntryParams, type CreateEntryInput } from './create-entry-params';
import { AGENT_ORIGIN_LABEL, agentOriginLabel, outsideAppendedText } from './outside-create';
import type { Via } from './message-bridge';
import { MAX_PER_MINUTE } from './protocol';
import type { AppendOutcome } from '@adapter/state/append-settle';
import { appendHeadingFor, appendableKindsLabel, isAppendable } from '@features/flavor/append-spec';
import {
  findNoteDataset,
  findNoteView,
  inspectNote,
  listChartFences,
  type ChartFence,
} from '@features/agent/note-inspect';
import { buildNoteDataflow } from '@features/dataflow/dataflow-dag';
import { DATAFLOW_VIEW_LIMITS, type DataflowEvalLimits } from '@features/dataflow/eval-request';
import type { NoteDataflowGraph } from '@features/dataflow/types';
import {
  DataflowCancelled,
  evaluateNoteDataflowTarget,
  type DataflowTargetResult,
} from '@adapter/ui/render/dataflow-engine';

/** `pkc_read_note_data` の行数の既定と上限(#2119)。 */
export const DATA_DEFAULT_ROWS = 200;
export const DATA_MAX_ROWS = 500;
/** `pkc_read_note_data` の 1 回に返す字数の上限(列と行の JSON の長さ)。 */
export const DATA_MAX_CHARS = 100_000;
/** `pkc_inspect_note` が返す見出しの上限(長いノートで答えが膨らみすぎない)。 */
export const INSPECT_MAX_HEADINGS = 500;
/** `pkc_inspect_note` が返すビューの SQL 1 本の字数の上限。 */
export const INSPECT_MAX_SQL = 4000;

/** ノート内のデータフローを評価する口(既定 = `evaluateNoteDataflowTarget`。キャッシュは持たない)。 */
export type AgentDataflowEvaluator = (
  body: string,
  name: string,
  limits: DataflowEvalLimits,
) => Promise<DataflowTargetResult>;

const defaultDataflow: AgentDataflowEvaluator = (body, name, limits) =>
  evaluateNoteDataflowTarget(body, name, {}, { limits });

/** 探す件数の既定と上限。 */
export const SEARCH_DEFAULT_LIMIT = 10;
export const SEARCH_MAX_LIMIT = 50;

/** 作ったノートを「どこから来たか」で言うときの名前(ステータスバーに出る)。実体は作成の 1 本の側。 */
export { AGENT_ORIGIN_LABEL };

/** ノート 1 件の見取り(`entryMetas` の 1 行)。 */
export interface AgentMeta {
  title: string;
  archetype: string;
  updatedAt: string | null;
}

export interface AgentToolDeps {
  /**
   * user 領域のノートの見取り。⚠ **無い ID は「読めない」**(system 領域は `entryMetas` に入らない)。
   */
  meta: (id: string) => AgentMeta | undefined;
  /** 全文検索(既存の `searchEntries`)。user 領域の ID の並びと、切ったか。 */
  search: (query: string, limit: number) => Promise<{ ids: string[]; truncated: boolean }>;
  /** 本文を取る(既存の `getBodies`)。無い ID は結果に出ない。 */
  bodies: (ids: string[]) => Promise<Map<string, string>>;
  /** タグの集計(既存の `queryScan('tags')`)。 */
  tags: () => Promise<{ groups: ReadonlyArray<{ value: string; total: number }>; omitted: number }>;
  /**
   * 🔴 `pkc.createEntry` と**同じ関数**(`main.ts` が bridge へ渡す物)。
   * 作れなかったとき(いまの状態では作れない)は `null`。
   */
  createEntry: (
    input: CreateEntryInput,
    origin: string,
    via: Via,
  ) => Promise<string | null> | string | null;
  /**
   * 🔴 ノートの末尾へ書き足し、disk に着くまで待つ(`appendAndSettle` ── PDF の引用と同じ 1 本)。
   * ⚠ ID は `meta` を通った物だけが来る(system 領域へは書かせない)。
   */
  append: (id: string, text: string, heading: string | null) => Promise<AppendOutcome>;
  /**
   * 🔴 書き足す前の確認(画面の state を読むだけ)。`'gone'` = ノートが無い / `'busy'` = ユーザーの編集中・書込中。
   * ⚠ AI への断りをここで言うための物 ── dispatch して reducer に断らせると、理由が user 向けの `state.error` に出る。
   */
  appendCheck: (id: string) => 'ok' | 'gone' | 'busy';
  /**
   * 🔴 **書き足したと画面に知らせる**(依頼 362)。「開く」と「元に戻す」(AI の分)を添えた知らせを出す。
   * ⚠ 必須 ── 渡し忘れると、知らないうちに中身が増える(作ったときは `createEntry` が知らせを出すのと対)。
   */
  notifyAppended: (message: string, lid: string) => void;
  /** 許可の門(`createAgentGate`)。`signal` は AI が依頼を取り消したとき abort される。 */
  gate: AgentGate;
  /** 時計(回数の窓を測る)。省略 = `Date.now`。 */
  now?: () => number;
  /**
   * 🔴 他のページに組み込まれた AI 用の道具として組むとき、そのページの origin(#1407 段⑥)。
   * 門へ渡す依頼に `from` として載り(許可の台帳もダイアログも origin ごと)、作ったノートの出どころの
   * 名前も変わる。⚠ 回数の上限は**この組ごと**に数える ── origin ごとに 1 組ずつ組むので、1 つの相手が
   * 他の相手の枠を食わない。
   */
  from?: string;
  /**
   * 🔴 ノート内のビュー / 添付のデータセットを評価する口(#2119 `pkc_read_note_data`)。
   * 省略 = `evaluateNoteDataflowTarget`(本文の下見・グラフ・HTML ツールと同じ 1 本)。⚠ test は偽物を渡す。
   */
  dataflow?: AgentDataflowEvaluator;
  /**
   * 🔴 設定「ブラウザの AI 連携を有効にする」がオンか(#2119。呼ぶたびに読む)。オフなら、どの道具も**何も読まず・
   * 書かず**断る ── 登録の取り外しが届く前(別のタブで外した直後など)に呼ばれても、取り消しを確実に効かせる。
   * 省略 = 常にオン(test)。
   */
  enabled?: () => boolean;
}

/** 設定がオフのときの断り。 */
export const AGENT_DISABLED_TEXT =
  'PKC3 でブラウザの AI 連携がオフになっています。同じ依頼を繰り返さず、そのことをユーザーに伝えてください。';

/** 回数の上限に当たったときの断り。 */
export const AGENT_RATE_LIMIT_TEXT = '呼び出しが多すぎます。1 分ほど待ってください';

/**
 * 書き足しの結末を待つ上限(ms)。PDF の引用(`QUOTE_SETTLE_TIMEOUT_MS`)と同じ桁 ──
 * ふつうは 1 秒かからない(待つのは保存の往復だけ)。
 */
export const AGENT_APPEND_SETTLE_TIMEOUT_MS = 8000;

/** 書き足しが着いたか分からないときの断り(`pkc_append_note`)。⚠「書けなかった」とは言い切らない。 */
export const AGENT_APPEND_TIMEOUT_TEXT =
  '書き足せたか確かめられませんでした。同じ字をもう一度送らず、ユーザーにノートを確かめてもらってください';

/** 書き足せなかったときの断り(reducer / 保存が理由を言わなかった回)。 */
export const AGENT_APPEND_FAILED_TEXT = 'いま書き足せませんでした。PKC3 で編集中の可能性があります';

/** ユーザーがそのノートを編集中などで、いまは書き足せないときの断り(AI 向け。しばらくしてからなら通る)。 */
export const AGENT_APPEND_BUSY_TEXT =
  'ユーザーがこのノートを編集中などで、いまは書き足せません。しばらくしてからもう一度試してください';

/** 作れなかったときの断り(`pkc_create_note`)。 */
export const AGENT_CREATE_FAILED_TEXT = 'いま作れませんでした。PKC3 で編集中の可能性があります';

function ok(value: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function fail(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** データを読む道の断り(AI が理由で分岐できるよう、印〔`code`〕と文〔`message`〕の JSON で返す)。 */
export type DataErrorCode =
  | 'bad-input'
  | 'sql-not-accepted'
  | 'not-found'
  | 'unknown-name'
  | 'not-dataset'
  | 'not-view'
  | 'cycle'
  | 'missing-ref'
  | 'asset-unreadable'
  | 'eval-failed'
  | 'chart-not-found'
  | 'chart-spec-invalid';

function dataFail(code: DataErrorCode, message: string): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }], isError: true };
}

/** 🔴 任意の SQL として読める物は受けない(名前の欄に SQL を書いて通す道も塞ぐ)。 */
const SQL_LIKE_RE = /\b(select|with|insert|update|delete|drop|create|alter|pragma|attach|replace|from)\b\s/i;

type Cell = string | number | null;

/**
 * 🔴 **行を上限で切る**(行数 → 字数の順)。切ったら必ず言う(黙って切ると、AI は「これで全部」と読む)。
 * @param more 評価の側でまだ続きが在った(`maxRows + 1` 行目が在った)
 * @param totalRows 全部の行数が分かっていればその数、分からなければ `null`
 */
export function clipDataRows(
  columns: readonly string[],
  rows: ReadonlyArray<readonly Cell[]>,
  maxRows: number,
  more: boolean,
  totalRows: number | null,
): Record<string, unknown> {
  let size = JSON.stringify(columns).length;
  const out: (readonly Cell[])[] = [];
  let byChars = false;
  for (const row of rows) {
    if (out.length >= maxRows) break;
    const n = JSON.stringify(row).length + 1;
    if (size + n > DATA_MAX_CHARS) {
      byChars = true;
      break;
    }
    size += n;
    out.push(row);
  }
  const truncated = more || out.length < rows.length;
  return {
    columns: [...columns],
    rows: out,
    truncated,
    returnedRows: out.length,
    totalRows,
    ...(truncated
      ? {
          truncatedReason: byChars
            ? `字数の上限(${String(DATA_MAX_CHARS)} 字)で切りました`
            : `行数の上限(${String(maxRows)} 行)で切りました`,
        }
      : {}),
  };
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

/**
 * AI へ返すノート 1 件。
 * 🔴 `offset` = 本文を読み始める位置(字数。依頼 365)。1 回に返すのは `MAX_BODY` 字まで(上限はそのまま)で、
 * 切ったときは `nextOffset`(続きを読む位置)を返す ── AI は `pkc_read_note` に `offset` を渡して続きを読める。
 */
function noteOf(id: string, meta: AgentMeta, body: string, offset = 0): Record<string, unknown> {
  let end = Math.min(body.length, offset + MAX_BODY);
  // ⚠ 対(サロゲートペア)の途中で切らない ── 切ると 1 字が壊れ、続きの先頭も壊れる
  if (end < body.length && end > offset) {
    const c = body.charCodeAt(end - 1);
    if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  }
  const cut = end < body.length;
  return {
    id,
    title: meta.title,
    kind: meta.archetype,
    updatedAt: meta.updatedAt,
    tags: collectEntryTags(body).all,
    body: offset === 0 && !cut ? body : body.slice(offset, end),
    // ⚠ 切ったことは言う(黙って切ると、AI は「これが全文」と読む)。続きの位置も添える(依頼 365)
    ...(cut ? { bodyTruncated: true, nextOffset: end } : {}),
    ...(offset > 0 || cut ? { offset, totalLength: body.length } : {}),
  };
}

export function buildAgentTools(deps: AgentToolDeps): ModelContextTool[] {
  const from = deps.from;
  /** 🔴 どの道具も門を通す前に、呼び手(origin)を依頼へ載せる(載せ忘れ = 台帳を取り違える)。 */
  const gate: AgentGate = (target, signal) =>
    deps.gate(from === undefined ? target : { ...target, from }, signal);
  const originLabel = agentOriginLabel(from);
  /** 1 分の窓で数える(5 本まとめて 1 つ ── 呼び手は AI 1 つなので origin ごとには分けない)。 */
  const clock = deps.now ?? Date.now;
  let windowStart = 0;
  let count = 0;
  const withinRate = (): boolean => {
    const t = clock();
    if (count === 0 || t - windowStart >= 60_000) {
      windowStart = t;
      count = 1;
      return true;
    }
    count += 1;
    return count <= MAX_PER_MINUTE;
  };

  const search: ModelContextTool = {
    name: 'pkc_search_notes',
    title: 'ノートを探す',
    description:
      'PKC3 のノートを全文検索して、見つかったノートを本文つきで返します。ユーザーのノートの内容を知る必要があるときに使います。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '探す語(題名と本文が対象)' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: SEARCH_MAX_LIMIT,
          description: `返す件数(既定 ${String(SEARCH_DEFAULT_LIMIT)}、上限 ${String(SEARCH_MAX_LIMIT)})`,
        },
      },
      required: ['query'],
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: async (raw, options) => {
      if (deps.enabled !== undefined && !deps.enabled()) return fail(AGENT_DISABLED_TEXT);
      if (!withinRate()) return fail(AGENT_RATE_LIMIT_TEXT);
      const input = asRecord(raw);
      const query = typeof input.query === 'string' ? input.query.trim() : '';
      if (query === '') return fail('query は空でない文字列である必要があります');
      const asked = input.limit;
      if (asked !== undefined && (typeof asked !== 'number' || !Number.isFinite(asked))) {
        return fail('limit は数である必要があります');
      }
      const limit = Math.min(
        SEARCH_MAX_LIMIT,
        Math.max(1, Math.floor(asked ?? SEARCH_DEFAULT_LIMIT)),
      );
      if (!(await gate({ action: 'search', query }, options.signal))) return fail(AGENT_DENIED_TEXT);
      const found = await deps.search(query, limit);
      const ids = found.ids.filter((id) => deps.meta(id) !== undefined).slice(0, limit);
      const bodies = await deps.bodies(ids);
      const notes: Array<Record<string, unknown>> = [];
      for (const id of ids) {
        const meta = deps.meta(id);
        const body = bodies.get(id);
        if (meta !== undefined && body !== undefined) notes.push(noteOf(id, meta, body));
      }
      // ⚠ 切ったことは言う(黙って切ると、AI は「これで全部」と読む)
      return ok({ notes, truncated: found.truncated });
    },
  };

  const read: ModelContextTool = {
    name: 'pkc_read_note',
    title: 'ノートを読む',
    description:
      `ID を指定して、PKC3 のノート 1 件を本文つきで返します。pkc_search_notes で見つけたノートの全文を読むときに使います。本文が ${String(MAX_BODY)} 字を超えるときは bodyTruncated: true と nextOffset を返すので、続きは offset に nextOffset を渡して読みます。`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ノートの ID' },
        offset: {
          type: 'integer',
          minimum: 0,
          description: '本文を読み始める位置(字数。省略 = 先頭)。前の結果の nextOffset を渡すと続きを読めます',
        },
      },
      required: ['id'],
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: async (raw, options) => {
      if (deps.enabled !== undefined && !deps.enabled()) return fail(AGENT_DISABLED_TEXT);
      if (!withinRate()) return fail(AGENT_RATE_LIMIT_TEXT);
      const input = asRecord(raw);
      const id = typeof input.id === 'string' ? input.id : '';
      if (id === '') return fail('id は空でない文字列である必要があります');
      const asked = input.offset;
      if (asked !== undefined && (typeof asked !== 'number' || !Number.isInteger(asked) || asked < 0)) {
        return fail('offset は 0 以上の整数である必要があります');
      }
      const offset = asked ?? 0;
      const meta = deps.meta(id);
      // ⚠ 見取りに無い ID は読ませない(system 領域のノートを、ID を直に渡して読む道を塞ぐ)。
      //   ⚠ 許可を聞く前に断る ── 読めないノートの題名をダイアログに出さない
      if (meta === undefined) return fail('そのノートは見つかりません');
      if (!(await gate({ action: 'read', title: meta.title }, options.signal))) {
        return fail(AGENT_DENIED_TEXT);
      }
      const body = (await deps.bodies([id])).get(id);
      if (body === undefined) return fail('そのノートは見つかりません');
      // ⚠ 位置が本文の長さを超えていたら、空の本文を返さず断る(続きを読み終えたのに読み続けさせない)
      if (offset > 0 && offset >= body.length) {
        return fail(`offset が本文の長さ(${String(body.length)} 字)以上です。本文はここまでで終わりです`);
      }
      return ok(noteOf(id, meta, body, offset));
    },
  };

  const tags: ModelContextTool = {
    name: 'pkc_list_tags',
    title: 'タグの一覧',
    description:
      'PKC3 で使われているタグを、使われている件数の多い順に返します。どんな話題のノートがあるかを知りたいときに使います。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    execute: async (_raw, options) => {
      if (deps.enabled !== undefined && !deps.enabled()) return fail(AGENT_DISABLED_TEXT);
      if (!withinRate()) return fail(AGENT_RATE_LIMIT_TEXT);
      if (!(await gate({ action: 'tags' }, options.signal))) return fail(AGENT_DENIED_TEXT);
      const scanned = await deps.tags();
      return ok({
        // ⚠ 「タグが無いノート」の組(UNSET)はタグではない
        tags: scanned.groups.filter((g) => g.value !== UNSET).map((g) => ({ name: g.value, count: g.total })),
        omitted: scanned.omitted,
      });
    },
  };

  const create: ModelContextTool = {
    name: 'pkc_create_note',
    title: 'ノートを作る',
    description:
      'PKC3 に新しいノートを 1 件作ります。ユーザーが頼んだ内容をノートに残すときに使います。題名を省くと本文の最初の行が題名になります。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'ノートの題名(省略可)' },
        body: { type: 'string', description: 'ノートの本文(Markdown)' },
      },
      required: ['body'],
    },
    annotations: { consequentialHint: true },
    execute: async (raw, options) => {
      if (deps.enabled !== undefined && !deps.enabled()) return fail(AGENT_DISABLED_TEXT);
      if (!withinRate()) return fail(AGENT_RATE_LIMIT_TEXT);
      const input = asRecord(raw);
      if (typeof input.body !== 'string') return fail('body は文字列である必要があります');
      // 🔴 検査は `pkc.createEntry` と同じ関数(題名の上限・本文の上限・題名の作り方)
      const parsed = parseCreateEntryParams({ title: input.title, body: input.body });
      if (!parsed.ok) return fail(parsed.message);
      if (!(await gate({ action: 'create', title: parsed.input.title }, options.signal))) {
        return fail(AGENT_DENIED_TEXT);
      }
      // 🔴 作るのも同じ関数(`main.ts` が bridge に渡す `createEntry`)── 画面に出る形も C-4 と同じ
      const id = await deps.createEntry(parsed.input, originLabel, 'origin');
      // 🔴 作れなかったときに成功を返さない(AI が「作った」と user に言ってしまう)
      if (id === null) return fail(AGENT_CREATE_FAILED_TEXT);
      return ok({ id, title: parsed.input.title });
    },
  };

  const append: ModelContextTool = {
    name: 'pkc_append_note',
    title: 'ノートに書き足す',
    description:
      `ID を指定して、PKC3 のノートの末尾に字(Markdown)を書き足します。既にあるノートに続きを残すときに使います。本文の途中や既存の字は変えません。書き足せるのは${appendableKindsLabel()}だけです(ログには日時の見出しが付きます)。`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ノートの ID(pkc_search_notes などで分かる)' },
        text: { type: 'string', description: '書き足す字(Markdown)' },
      },
      required: ['id', 'text'],
    },
    annotations: { consequentialHint: true },
    execute: async (raw, options) => {
      if (deps.enabled !== undefined && !deps.enabled()) return fail(AGENT_DISABLED_TEXT);
      if (!withinRate()) return fail(AGENT_RATE_LIMIT_TEXT);
      const input = asRecord(raw);
      const id = typeof input.id === 'string' ? input.id : '';
      if (id === '') return fail('id は空でない文字列である必要があります');
      if (typeof input.text !== 'string' || input.text.trim() === '') {
        return fail('text は空でない文字列である必要があります');
      }
      // ⚠ 上限は作る側と同じ桁(1 回に書き足せる量)
      if (input.text.length > MAX_BODY) {
        return fail(`text が長すぎます(上限 ${String(MAX_BODY)} 字)`);
      }
      const meta = deps.meta(id);
      // ⚠ 見取りに無い ID へは書かせない(system 領域のノートを、ID を直に渡して書き換える道を塞ぐ)。
      //   ⚠ 許可を聞く前に断る ── 書けないノートの題名をダイアログに出さない
      if (meta === undefined) return fail('そのノートは見つかりません');
      // 🔴 追記欄と同じ種類だけ(`isAppendable` 1 か所 ── 添付・フォルダの本文は「説明」で、記録の連なりではない)
      //   ⚠ 許可を聞く前に断る(書けない物のためにダイアログを出さない)
      if (!isAppendable(meta.archetype)) {
        return fail(`そのノートには書き足せません(書き足せるのは${appendableKindsLabel()}だけです)`);
      }
      if (!(await gate({ action: 'append', title: meta.title }, options.signal))) {
        return fail(AGENT_DENIED_TEXT);
      }
      // 🔴 AI へ返す断りは**ここで言う**。dispatch して reducer に断らせると、AI 宛ての失敗が user の画面の
      //   エラー(`state.error`)に出てしまい、user が頼んでいない操作の失敗を見せられる
      const writable = deps.appendCheck(id);
      if (writable === 'gone') return fail('そのノートは見つかりません(削除された可能性があります)');
      if (writable === 'busy') return fail(AGENT_APPEND_BUSY_TEXT);
      // ⚠ 改行は LF にそろえ、NUL は落とす(追記欄は入力欄が \r\n を直すが、AI の字はそのまま来る)
      const text = input.text.replace(/\r\n?/g, '\n').split('\u0000').join('');
      // 🔑 ログは日時の節を付ける(追記欄と同じ `appendHeadingFor`)── 付けないと前の節に溶け込む
      const r = await deps.append(id, text, appendHeadingFor(meta.archetype, new Date(clock())));
      // 🔴 書けなかったときに成功を返さない(AI が「書き足した」と user に言ってしまう)
      if (r.ok) {
        deps.notifyAppended(outsideAppendedText(originLabel, meta.title), id);
        return ok({ id, title: meta.title });
      }
      if (r.reason === 'timeout') return fail(AGENT_APPEND_TIMEOUT_TEXT);
      return fail(r.error ?? AGENT_APPEND_FAILED_TEXT);
    },
  };

  /** 名前と ID を確かめ、許可を聞いて、本文を返す(2 本の読む道で同じ順)。断りは `ToolResult`。 */
  const openForRead = async (
    id: string,
    signal: AbortSignal | undefined,
  ): Promise<{ meta: AgentMeta; body: string } | ToolResult> => {
    const meta = deps.meta(id);
    // ⚠ 見取りに無い ID は読ませない(system 領域)。⚠ 許可を聞く前に断る(読めないノートの題名をダイアログに出さない)
    if (meta === undefined) return dataFail('not-found', 'そのノートは見つかりません');
    // 🔴 範囲は「読む」(構造もデータも本文から作る物 ── 本文を渡すのと同じ重さで聞く)
    if (!(await gate({ action: 'read', title: meta.title }, signal))) return fail(AGENT_DENIED_TEXT);
    const body = (await deps.bodies([id])).get(id);
    if (body === undefined) return dataFail('not-found', 'そのノートは見つかりません');
    return { meta, body };
  };
  const isResult = (v: unknown): v is ToolResult =>
    typeof v === 'object' && v !== null && 'content' in v;

  const inspect: ModelContextTool = {
    name: 'pkc_inspect_note',
    title: 'ノートの構造を読む',
    description:
      'ID を指定して、PKC3 のノート 1 件の構造を返します。見出し木(level・text・line)、ブロック構成(段落・リスト・表・コード・図・グラフ・HTML ツールの件数と行番号)、ノート内のデータフロー(データセット・SQL ビュー・グラフの参照先・HTML ツール・診断)が分かります。行番号は 1 始まりです。本文の全文は pkc_read_note、表やビューの中身は pkc_read_note_data で読みます。',
    inputSchema: {
      type: 'object',
      properties: { lid: { type: 'string', description: 'ノートの ID(pkc_search_notes などで分かる)' } },
      required: ['lid'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: async (raw, options) => {
      if (deps.enabled !== undefined && !deps.enabled()) return fail(AGENT_DISABLED_TEXT);
      if (!withinRate()) return fail(AGENT_RATE_LIMIT_TEXT);
      const input = asRecord(raw);
      const lid = typeof input.lid === 'string' ? input.lid : typeof input.id === 'string' ? input.id : '';
      if (lid === '') return dataFail('bad-input', 'ノートの ID を空でない文字列で指定してください');
      const opened = await openForRead(lid, options.signal);
      if (isResult(opened)) return opened;
      const full = inspectNote(opened.body);
      // ⚠ ビューの SQL は 1 本 INSPECT_MAX_SQL 字まで(長いノートで答えが膨らみすぎない)。切ったら言う
      const inspected = {
        ...full,
        dataflow: {
          ...full.dataflow,
          views: full.dataflow.views.map((v) =>
            v.sql.length > INSPECT_MAX_SQL ? { ...v, sql: v.sql.slice(0, INSPECT_MAX_SQL), sqlTruncated: true } : v,
          ),
        },
      };
      const headingsTruncated = inspected.headings.length > INSPECT_MAX_HEADINGS;
      return ok({
        id: lid,
        title: opened.meta.title,
        kind: opened.meta.archetype,
        updatedAt: opened.meta.updatedAt,
        ...inspected,
        headings: headingsTruncated ? inspected.headings.slice(0, INSPECT_MAX_HEADINGS) : inspected.headings,
        // ⚠ 切ったことは言う
        ...(headingsTruncated ? { headingsTruncated: true, totalHeadings: inspected.headings.length } : {}),
      });
    },
  };

  /** ビュー / 添付のデータセットを評価して、列と行の JSON にする(断りは印つき)。 */
  const evaluateTo = async (
    body: string,
    graph: NoteDataflowGraph,
    name: string,
    maxRows: number,
  ): Promise<Record<string, unknown> | ToolResult> => {
    const view = findNoteView(graph, name);
    if (view !== null) {
      // 🔴 循環・見つからない名前は、評価の前に印つきで断る(SQLite を起動しない)
      if (graph.cycles.some((c) => c.includes(view.name))) {
        return dataFail('cycle', `ビュー「${view.name}」は循環して参照しているため評価できません`);
      }
      if (view.missingRefs.length > 0) {
        return dataFail(
          'missing-ref',
          `ビュー「${view.name}」が参照する「${view.missingRefs.join('」「')}」は、このノートにありません`,
        );
      }
    }
    const limits: DataflowEvalLimits = {
      maxRows,
      maxSteps: DATAFLOW_VIEW_LIMITS.maxSteps,
      maxMs: DATAFLOW_VIEW_LIMITS.maxMs,
    };
    let r: DataflowTargetResult;
    try {
      r = await (deps.dataflow ?? defaultDataflow)(body, name, limits);
    } catch (e) {
      if (e instanceof DataflowCancelled) return dataFail('eval-failed', '評価を取り消しました');
      return dataFail('eval-failed', e instanceof Error ? e.message : String(e));
    }
    if (!r.ok) {
      const ds = findNoteDataset(graph, name);
      const viaAsset =
        ds?.kind === 'asset' ||
        (view !== null && view.deps.some((d) => findNoteDataset(graph, d)?.kind === 'asset'));
      return dataFail(viaAsset && r.error.includes('添付') ? 'asset-unreadable' : 'eval-failed', r.error);
    }
    const a = r.answer;
    return {
      name: r.target,
      targetKind: r.targetKind,
      engine: a.engine ?? 'sqlite',
      ...clipDataRows(a.columns, a.rows, maxRows, a.truncated, a.truncated ? null : a.rows.length),
    };
  };

  /** グラフ 1 つ:仕様のメタと元データ。 */
  const chartData = async (
    body: string,
    graph: NoteDataflowGraph,
    chart: ChartFence,
    maxRows: number,
  ): Promise<ToolResult> => {
    if (chart.spec === null) return dataFail('chart-spec-invalid', chart.parseError ?? 'グラフの仕様を読めません');
    // 仕様のメタ(元データの本体 `data` は別に返す)
    const { data: inlineData, ...meta } = chart.spec;
    const head = { kind: 'chart', index: chart.index, line: chart.line, title: chart.title, type: chart.type, spec: meta };
    if (chart.source === null) {
      // インラインのデータ ── 仕様の `data` をそのまま返す(大きすぎたら切ったと言う)
      const text = JSON.stringify(inlineData ?? null);
      if (text.length > DATA_MAX_CHARS) {
        return ok({
          ...head,
          source: null,
          data: null,
          truncated: true,
          truncatedReason: `インラインのデータが字数の上限(${String(DATA_MAX_CHARS)} 字)を超えるため返しません。pkc_read_note で本文を読んでください`,
        });
      }
      return ok({ ...head, source: null, data: inlineData ?? null, truncated: false });
    }
    if (chart.source.kind === 'asset') {
      return dataFail(
        'asset-unreadable',
        `このグラフは添付(asset:${chart.source.key})を直に描いているため、元データを読めません。データセットとして名前を付けると pkc_read_note_data で読めます`,
      );
    }
    const got = await evaluateTo(body, graph, chart.source.name, maxRows);
    if (isResult(got)) return got;
    return ok({ ...head, source: [chart.source.kind, chart.source.name].join(':'), data: got });
  };

  const readData: ModelContextTool = {
    name: 'pkc_read_note_data',
    title: 'ノートのデータを読む',
    description:
      `ID を指定して、PKC3 のノートの中のデータを列と行の JSON で返します。kind は dataset(名前付きの表・CSV・添付のデータセット)/ view(ノートに定義済みの SQL ビュー。名前を指定すると評価して結果を返します)/ chart(グラフの仕様と、その元データ)のどれかです。名前は pkc_inspect_note で分かります。任意の SQL は受け付けません。行数は既定 ${String(DATA_DEFAULT_ROWS)} 行・上限 ${String(DATA_MAX_ROWS)} 行で、切ったときは truncated: true と totalRows・returnedRows を返します。`,
    inputSchema: {
      type: 'object',
      properties: {
        lid: { type: 'string', description: 'ノートの ID' },
        kind: { type: 'string', enum: ['dataset', 'view', 'chart'], description: '読む物の種類' },
        name: { type: 'string', description: 'データセット名かビュー名(kind が dataset / view のとき必須)' },
        chartIndex: {
          type: 'integer',
          minimum: 0,
          description: 'ノートの中のグラフの通し番号(0 始まり・本文の順。kind が chart のとき。省略 = 0)',
        },
        maxRows: {
          type: 'integer',
          minimum: 1,
          maximum: DATA_MAX_ROWS,
          description: `返す行数(既定 ${String(DATA_DEFAULT_ROWS)}、上限 ${String(DATA_MAX_ROWS)})`,
        },
      },
      required: ['lid', 'kind'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: async (raw, options) => {
      if (deps.enabled !== undefined && !deps.enabled()) return fail(AGENT_DISABLED_TEXT);
      if (!withinRate()) return fail(AGENT_RATE_LIMIT_TEXT);
      const input = asRecord(raw);
      // 🔴 任意の SQL は受けない(許可を聞く前に断る)
      if ('sql' in input || 'query' in input || 'statement' in input) {
        return dataFail(
          'sql-not-accepted',
          '任意の SQL は受け付けません。ノートに定義済みのビューの名前を name に指定してください',
        );
      }
      const lid = typeof input.lid === 'string' ? input.lid : '';
      if (lid === '') return dataFail('bad-input', 'ノートの ID を空でない文字列で指定してください');
      const kind = input.kind;
      if (kind !== 'dataset' && kind !== 'view' && kind !== 'chart') {
        return dataFail('bad-input', 'kind は dataset / view / chart のどれかである必要があります');
      }
      const askedRows = input.maxRows;
      if (
        askedRows !== undefined &&
        (typeof askedRows !== 'number' || !Number.isInteger(askedRows) || askedRows < 1)
      ) {
        return dataFail('bad-input', 'maxRows は 1 以上の整数である必要があります');
      }
      const maxRows = Math.min(DATA_MAX_ROWS, askedRows ?? DATA_DEFAULT_ROWS);
      let name = '';
      let chartIndex = 0;
      if (kind === 'chart') {
        const ci = input.chartIndex;
        if (ci !== undefined && (typeof ci !== 'number' || !Number.isInteger(ci) || ci < 0)) {
          return dataFail('bad-input', 'chartIndex は 0 以上の整数である必要があります');
        }
        chartIndex = ci ?? 0;
      } else {
        name = typeof input.name === 'string' ? input.name.trim() : '';
        if (name === '') return dataFail('bad-input', `kind が ${kind} のときは name が必要です`);
        if (SQL_LIKE_RE.test(`${name} `) && /\s/.test(name)) {
          return dataFail(
            'sql-not-accepted',
            '任意の SQL は受け付けません。ノートに定義済みのデータセットかビューの名前を指定してください',
          );
        }
      }
      const opened = await openForRead(lid, options.signal);
      if (isResult(opened)) return opened;
      const body = opened.body;
      const graph = buildNoteDataflow(body);
      if (kind === 'chart') {
        const charts = listChartFences(body);
        const chart = charts[chartIndex];
        if (chart === undefined) {
          return dataFail(
            'chart-not-found',
            charts.length === 0
              ? 'このノートにグラフはありません'
              : `chartIndex は 0〜${String(charts.length - 1)} のどれかです(このノートのグラフは ${String(charts.length)} 個)`,
          );
        }
        return chartData(body, graph, chart, maxRows);
      }
      const ds = findNoteDataset(graph, name);
      const view = findNoteView(graph, name);
      if (ds === null && view === null) {
        const names = [...graph.datasets.keys(), ...graph.views.keys()];
        return dataFail(
          'unknown-name',
          names.length === 0
            ? `「${name}」は見つかりません。このノートにデータセットもビューもありません`
            : `「${name}」は見つかりません。このノートで使える名前: ${names.join(', ')}`,
        );
      }
      if (kind === 'dataset' && ds === null) {
        return dataFail('not-dataset', `「${name}」はビューです。kind に view を指定してください`);
      }
      if (kind === 'view' && view === null) {
        return dataFail('not-view', `「${name}」はデータセットです。kind に dataset を指定してください`);
      }
      // 🔑 本文の中の表は SQLite を起動せずに返す(読むだけ ── 型が数の列は数にする)
      if (kind === 'dataset' && ds !== null && ds.kind !== 'asset') {
        const rows = ds.rows.map((r) =>
          r.map((cell, i): Cell => {
            if (ds.types[i] !== 'REAL') return cell;
            const t = cell.trim();
            if (t === '') return null;
            const n = Number(t);
            return Number.isFinite(n) ? n : cell;
          }),
        );
        return ok({
          kind,
          name: ds.name,
          line: ds.line + 1,
          sourceKind: ds.kind,
          types: [...ds.types],
          ...clipDataRows(ds.columns, rows, maxRows, false, rows.length),
        });
      }
      const got = await evaluateTo(body, graph, name, maxRows);
      if (isResult(got)) return got;
      return ok({ kind, ...got });
    },
  };

  return [search, read, tags, create, append, inspect, readData];
}
