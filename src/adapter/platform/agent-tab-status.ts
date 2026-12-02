/**
 * このタブで AI のツールが使えるか ── 設定の「ブラウザの AI に許したこと」が 1 行で言うための控え(#1407)。
 *
 * 書くのは起動の配線(`main.ts` が `createWebMcpRegistration` の状態をここへ渡す)、読むのは設定の画面だけ。
 * ⚠ 保存はしない(タブごとの事実で、端末の判断ではない)。
 */

import type { WebMcpTabStatus } from '@features/agent/webmcp-types';

export class AgentTabStatus {
  /** 起動の配線が知らせるまでは「オフ」(登録していないので、嘘ではない)。 */
  private value: WebMcpTabStatus = 'off';
  private readonly listeners = new Set<(status: WebMcpTabStatus) => void>();

  get(): WebMcpTabStatus {
    return this.value;
  }

  set(next: WebMcpTabStatus): void {
    if (this.value === next) return;
    this.value = next;
    for (const fn of [...this.listeners]) fn(next);
  }

  /** 状態が変わったら呼ぶ(設定の 1 行を、切り替えた直後に追いつかせる)。戻り値で外す。 */
  onChange(fn: (status: WebMcpTabStatus) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
}

/** アプリ共有の 1 個。⚠ test は自分で `new AgentTabStatus()` を渡す。 */
export const appAgentTabStatus = new AgentTabStatus();
