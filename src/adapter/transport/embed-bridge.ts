/**
 * 受け口を「張るかどうか」を決める(#189 / C-4 段①)。
 *
 * 🔑 **判断をここに置く理由**: `src/main.ts` は **原文を読む test しか無い**ので、
 * そこに条件を直書きすると「flag を無視して常に張る」型の取り違えが
 * **全 test 緑のまま**通る(CLAUDE.md §2)。取り出せば unit が届く。
 *
 * 段① で答える method は **読み取りだけ** ── `pkc.hello`(何ができるか)と
 * `pkc.ping`。⚠ **書き込み(`pkc.createEntry`)は段②**。外から書かせる口は、
 * 許可の管理(設定の面)が揃ってから開ける。
 */

import { METHODS, RPC } from './protocol';
import { attachMessageBridge, type BridgeOptions, type Via } from './message-bridge';
import { parseCreateEntryParams, type CreateEntryInput } from './create-entry-params';
import type { AgentEmbed } from './agent-embed';
import { AGENT_DENIED_TEXT, type AgentGate } from '@features/agent/agent-gate';

export interface EmbedDeps {
  /** flag が立っているか。 */
  enabled: boolean;
  /**
   * ノートを 1 件作る。⚠ **渡されないときは `pkc.createEntry` を申告しない**
   * ── 「あります」と言って何もしないのが、いちばん困る形である。
   * 🔑 呼び手(boot)は**帯に出す**ところまでやる ── 外から増えたことが
   * **黙って起きない**ようにするのは、この口の動線そのものである。
   * 🔴 **作れなかったら `null`**(いまの状態では作れない)── 相手へはエラーで返す
   * (「受け取りました」と言ったのに無い、を作らない)。
   */
  createEntry?: (
    input: CreateEntryInput,
    origin: string,
    via: Via,
  ) => Promise<string | null> | string | null;
  /**
   * 🔴 組み込み先の AI に道具を使わせる口(#1407 段⑥)。⚠ 渡されない / 設定「ブラウザの AI 連携を有効にする」(`pkc3.webmcp`。旧フラグ `agent.webmcp`)がオフのときは
   * `tools/list` / `tools/call` を申告せず、呼ばれても `METHOD_NOT_FOUND` で返す。
   */
  agent?: AgentEmbed & { enabled: () => boolean };
  /**
   * 🔴 **許可の門**(台帳 #1852 P1 / 依頼 364)。許可リストの相手の `pkc.createEntry` も、画面の「ノートを作る」の許可
   * (設定の「許可を取り消す」・確認の「この相手は断る」)を**同じ門で**見る ── AI の道具の `pkc_create_note` と同じ 1 本。
   * 取り消した相手は作れず、許可の無い相手は確認が出る。⚠ 合図の相手(`'capture'`)は user が自分で押した動線なので通さない。
   * ⚠ 必須 ── 渡し忘れると「許可を見ずに作れる」側へ倒れる。
   */
  gate: AgentGate;
  /** 許す origin(呼ぶたびに読む ── 設定を変えたら張り直さずに効く)。 */
  origins: () => readonly string[];
  onReject?: BridgeOptions['onReject'];
  /** 🔴 取り込みの合図(#194)。⚠ 渡さなければその門は**存在しない**。 */
  capture?: BridgeOptions['capture'];
  target?: Window;
}

/** 捌き手が無くても必ず答えられる method。 */
export const ALWAYS_SERVED: readonly string[] = ['pkc.hello', 'pkc.ping'];

/**
 * この版が答えられる method(`pkc.hello` が申告する)。
 *
 * 🔑 **申告は「いま本当に答えられるもの」** ── 約束の全部(`METHODS`)ではない。
 * ⚠ `createEntry` を渡されていない器で `pkc.createEntry` を申告すると、
 * 相手は送ってきて `METHOD_NOT_FOUND` を食う(**嘘の申告**)。
 */
export function served(deps: Pick<EmbedDeps, 'createEntry' | 'agent'>): string[] {
  return [
    ...ALWAYS_SERVED,
    ...(deps.createEntry ? ['pkc.createEntry'] : []),
    ...(deps.agent?.enabled() === true ? ['tools/list', 'tools/call'] : []),
  ];
}

/** ⚠ 後方互換のために残す名前(段① の test が読む)。 */
export const SERVED: readonly string[] = ALWAYS_SERVED;

/**
 * 道具の口を使ってよいか。🔴 flag オフ・合図の相手(身元を確かめていない)は**存在しない口**として断る。
 * ⚠ 合図の相手は `accepts` が `createEntry` 以外を先に撥ねるが、ここでも断る(門が 1 枚に頼らない)。
 */
function agentFor(deps: Pick<EmbedDeps, 'agent'>, via: Via): AgentEmbed {
  const agent = deps.agent;
  if (agent === undefined || !agent.enabled() || via !== 'origin') {
    throw Object.assign(new Error('このバージョンでは扱えません'), { rpcCode: RPC.METHOD_NOT_FOUND });
  }
  return agent;
}

/**
 * 張る。⚠ **flag が false のときは `null` を返し、listener を 1 つも足さない。**
 */
export function startEmbedBridge(deps: EmbedDeps): (() => void) | null {
  if (!deps.enabled) return null;
  return attachMessageBridge({
    allowedOrigins: deps.origins,
    handlers: {
      'pkc.hello': () => ({
        methods: served(deps),
        protocol: 'jsonrpc-2.0',
      }),
      'pkc.ping': () => ({ pong: true }),
      ...(deps.agent === undefined
        ? {}
        : {
            'tools/list': (_request: unknown, origin: string, via: Via) => {
              const agent = agentFor(deps, via);
              return { tools: agent.list(origin) };
            },
            'tools/call': async (
              request: { params?: Record<string, unknown> },
              origin: string,
              via: Via,
            ) => {
              const agent = agentFor(deps, via);
              return agent.call(origin, request.params?.name, request.params?.arguments);
            },
          }),
      ...(deps.createEntry === undefined
        ? {}
        : {
            'pkc.createEntry': async (
              request: { params?: Record<string, unknown> },
              origin: string,
              via: Via,
            ) => {
              const parsed = parseCreateEntryParams(request.params);
              if (!parsed.ok) {
                // ⚠ 引数の誤りは**内部の失敗ではない** ── 相手が直せるように
                //    `INVALID_PARAMS` で返す(`message-bridge` は投げた誤りを
                //    `INTERNAL_ERROR` に畳むので、符号を持たせて投げる)
                throw Object.assign(new Error(parsed.message), { rpcCode: RPC.INVALID_PARAMS });
              }
              // 🔴 許可リストの相手は「ノートを作る」の許可を門で見る(依頼 364)。⚠ 断る理由は相手へ返す(自分の画面のエラー欄には出さない)
              if (via === 'origin' && !(await deps.gate({ action: 'create', title: parsed.input.title, from: origin }))) {
                throw new Error(AGENT_DENIED_TEXT);
              }
              const lid = await deps.createEntry!(parsed.input, origin, via);
              if (lid === null) {
                // 🔴 作れなかったのに成功を返さない ── 相手が「入った」と思って先へ進む
                throw new Error('いまノートを作れませんでした(PKC3 の状態によっては、少し待てば作れます)');
              }
              /**
               * 🔴 **合図で通した相手には `lid` を返さない**(#194)。
               *
               * ⚠ 許可リストの相手(`'origin'`)は user が**名指しで許した**ので、
               * 作った物の id を返してよい(貼り戻す動線が作れる)。
               * ⚠ 合図で通した相手(`'capture'`)は**身元を確かめていない** ──
               * id を返すと、そこから**読み出しの口**が生える(いまは無くても、
               * 次に `pkc.getEntry` を足した人が「id は既に渡している」と考える)。
               * 🔑 **返すのは「受け取った」という事実だけ**にする。
               */
              return via === 'capture' ? { ok: true } : { lid, title: parsed.input.title };
            },
          }),
    },
    ...(deps.onReject === undefined ? {} : { onReject: deps.onReject }),
    ...(deps.capture === undefined ? {} : { capture: deps.capture }),
    ...(deps.target === undefined ? {} : { target: deps.target }),
  });
}

/** ⚠ 申告が約束の外へはみ出していないこと(test が使う)。 */
export function servedAreKnown(): boolean {
  const all = served({ createEntry: () => '' });
  return all.every((m) => (METHODS as readonly string[]).includes(m));
}
