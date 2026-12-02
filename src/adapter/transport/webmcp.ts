/**
 * ブラウザの AI(WebMCP)へ、道具を**登録する**(#1407 段①)。
 *
 * ## 登録の条件は 2 つ
 *
 * 1. **設定「ブラウザの AI 連携を有効にする」がオン**(既定オフ。#2119 でフラグ `agent.webmcp` から昇格)
 * 2. **メインのタブ(holder)だけ** ── 2 枚目以降のタブ(follower)では登録しない。
 *    同じ ID・同じ道具が複数のタブに並ぶと、AI がどのタブへ呼ぶかを選べず、
 *    follower は保存領域を本体のタブ経由で触る(道具の中身が二重に回る)。
 *
 * ⚠ 入口(`document.modelContext`)が無いブラウザでは**何もしない**(登録しない・エラーも出さない)。
 *
 * ## 登録の寿命は `AbortController` 1 本
 *
 * 全部の道具を同じ `signal` で登録する ── abort すると全部まとめて消える。
 * 消すのは ①タブを閉じるとき ②メインのタブでなくなったとき(`sync(false)`)。
 * ⚠ メインのタブに**なった**ときは `sync(true)` でもう一度登録する(2 度呼んでも二重に登録しない)。
 *
 * 🔑 判断はここに在る(`main.ts` はどの test からも実行されない ── 条件を直に書くと、
 * 「follower でも登録する」型の取り違えが全 test 緑のまま通る)。`main.ts` は呼ぶだけ。
 */

import {
  resolveModelContext,
  type ModelContextLike,
  type ModelContextTool,
  type WebMcpTabStatus,
} from '@features/agent/webmcp-types';

export interface WebMcpDeps {
  /** 設定「ブラウザの AI 連携を有効にする」がオンか(呼ぶたびに読む)。 */
  enabled: () => boolean;
  /** 入口の置き場(`{ document, navigator }`)。⚠ test は偽物を渡す。 */
  host: { document?: unknown; navigator?: unknown };
  /** 登録する道具。⚠ 登録する瞬間に作る(許可の門・ストアは呼び手が束ねる)。 */
  tools: () => ModelContextTool[];
  /** 状態が変わりうる所(`sync` / `stop`)の後に、このタブの状態を渡す(設定の一覧が読む)。 */
  onStatus?: (status: WebMcpTabStatus) => void;
}

export interface WebMcpRegistration {
  /**
   * メインのタブかどうかを知らせる。
   * - `true` かつ設定オン かつ入口あり かつ未登録 → 登録する
   * - `false`、または設定がオフ → 全部消す(🔑 設定をオフにしたら、その場で道具を引っ込める ── 取り消し可能)
   */
  sync: (holder: boolean) => void;
  /** 全部消す(タブを閉じるとき)。 */
  stop: () => void;
  /** いま登録しているか。 */
  active: () => boolean;
  /**
   * このタブの状態(設定の一覧に 1 行で出す)。
   * 順は 設定 → メインのタブか → ブラウザが対応しているか。
   */
  status: () => WebMcpTabStatus;
}

export function createWebMcpRegistration(deps: WebMcpDeps): WebMcpRegistration {
  let controller: AbortController | null = null;
  /** 最後に `sync` で知らされた「メインのタブか」。⚠ 知らされる前は false(登録していない)。 */
  let lastHolder = false;

  const status = (): WebMcpTabStatus => {
    if (!deps.enabled()) return 'off';
    if (!lastHolder) return 'not-holder';
    return resolveModelContext(deps.host) === null ? 'unsupported' : 'ready';
  };
  const publish = (): void => deps.onStatus?.(status());

  const abort = (): void => {
    controller?.abort();
    controller = null;
  };

  const start = (): void => {
    if (controller !== null) return; // 二重に登録しない
    if (!deps.enabled()) return;
    const modelContext: ModelContextLike | null = resolveModelContext(deps.host);
    if (modelContext === null) return; // 対応していないブラウザ ── 何もしない
    const next = new AbortController();
    controller = next;
    for (const tool of deps.tools()) {
      try {
        // ⚠ 返り値は待たない(登録の成否で起動を止めない)。落ちても黙る ── 草案の入口は
        //    ブラウザごとに挙動が違い、登録できないことは user の困りごとではない
        void Promise.resolve(modelContext.registerTool(tool, { signal: next.signal })).catch(
          () => undefined,
        );
      } catch {
        // 同期で投げる実装もある(重複した名前など)── 同じく黙る
      }
    }
  };

  return {
    sync: (holder) => {
      lastHolder = holder;
      // 🔴 設定がオフなら、メインのタブでも消す(切り替えた瞬間に効かせる ── 再起動を求めない)
      if (holder && deps.enabled()) start();
      else abort();
      publish();
    },
    stop: () => {
      abort();
      publish();
    },
    active: () => controller !== null,
    status,
  };
}
