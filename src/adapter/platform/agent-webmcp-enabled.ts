/**
 * 🔴 **ブラウザの AI 連携(WebMCP)を有効にするか**(#2119 セクション B ── 実験フラグ `agent.webmcp` からの昇格)。
 *
 * ## 守っていること
 *
 * 1. **既定はオフ**(許可制)── オンにしても、AI が実際に呼んだとき「この 1 回だけ / 常に許す / 許さない」を
 *    聞くまでは何も渡さない(門は `agent-gate.ts`。ここは「道具を見せるか」の切替だけ)。
 * 2. **取り消せる** ── 設定の「許可」の同じ節のチェックで、いつでもオフに戻せる(オフにすると、そのタブの登録を
 *    その場で消す。`main.ts` が `onChange` で `createWebMcpRegistration.sync` を呼ぶ)。
 * 3. 🔑 **旧フラグからの引き継ぎ** ── 昇格前にフラグ `agent.webmcp` をオンにしていた端末は、この鍵がまだ無い間だけ
 *    フラグの保存(`pkc3.flags`)を読んでオンと扱い、**その場でこの鍵へ書き移す**(1 度きり)。
 *    ⚠ フラグの側の残骸は消さない ── 登記所の `resolveFlags` が知らない名前として捨てる(退役の作法)。
 *    ⚠ URL の `?pkc-flag=agent.webmcp` は引き継がない(URL の切替はフラグの物で、設定の抜け穴にしない)。
 *
 * ⚠ **flag ではない**(正規設定 ── 予算 15 枠を使わない)。⚠ **container に入れない・設定ファイルで運ばない**
 *   (許可である ── 書き出して渡すと、相手の端末でも AI に道具が見える。`settings-file.ts` の SKIPPED)。
 */

export const AGENT_WEBMCP_KEY = 'pkc3.webmcp';
/** 旧フラグの保存先(`flag-store.ts` の鍵)と、そこでの名前。 */
export const LEGACY_FLAGS_KEY = 'pkc3.flags';
export const LEGACY_FLAG_NAME = 'agent.webmcp';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function readStorage(): Store | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 🔴 **旧フラグがオンだったか**(pure ── `pkc3.flags` の字だけを見る)。
 * ⚠ 壊れた JSON・真偽でない値は「オンではない」(既定オフへ倒す)。
 */
export function legacyFlagOn(raw: string | null): boolean {
  if (raw === null) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as Record<string, unknown>)[LEGACY_FLAG_NAME] === true
    );
  } catch {
    return false;
  }
}

export class AgentWebMcpEnabledStore {
  /** 保存が読めない環境の控え(この session では効いている)。 */
  private fallback = false;
  private saveFailed = false;
  private readonly listeners = new Set<(on: boolean) => void>();

  constructor(private readonly storage: Store | null = readStorage()) {}

  /** ⚠ 読むたびに保存を見る(別のタブが書き換えうる)。 */
  enabled(): boolean {
    if (this.storage === null || this.saveFailed) return this.fallback;
    try {
      const v = this.storage.getItem(AGENT_WEBMCP_KEY);
      if (v !== null) return v === '1';
      // 🔑 まだ設定の鍵が無い ── 旧フラグを 1 度だけ引き継ぐ
      if (legacyFlagOn(this.storage.getItem(LEGACY_FLAGS_KEY))) {
        this.write(true);
        return true;
      }
      return false;
    } catch {
      return this.fallback;
    }
  }

  setEnabled(on: boolean): void {
    const before = this.enabled();
    this.write(on);
    if (before !== on) this.notify();
  }

  /**
   * 🔴 **別のタブが書き換えた**ことを知らせる(`storage` イベント → {@link wireAgentWebMcpStorage})。
   * ⚠ 切り替えはメインのタブ以外でも押せる ── 知らせないと、2 枚目のタブで外しても、メインのタブの登録が
   *   残る(取り消したつもりで AI から見えたまま)。
   */
  notifyExternal(): void {
    this.notify();
  }

  private notify(): void {
    const on = this.enabled();
    for (const fn of [...this.listeners]) fn(on);
  }

  /** 切り替わったら呼ぶ(登録をその場で付け外しする)。戻り値で外す。 */
  onChange(fn: (on: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private write(on: boolean): void {
    this.fallback = on;
    this.saveFailed = false;
    try {
      this.storage?.setItem(AGENT_WEBMCP_KEY, on ? '1' : '0');
    } catch {
      this.saveFailed = true;
    }
  }
}

/** 他のタブの書き換え(`storage` イベント)を店へ知らせる。`main.ts` が 1 度呼ぶ。 */
export function wireAgentWebMcpStorage(
  store: Pick<AgentWebMcpEnabledStore, 'notifyExternal'>,
  win: Pick<Window, 'addEventListener'>,
): void {
  win.addEventListener('storage', (ev: StorageEvent) => {
    if (ev.key !== AGENT_WEBMCP_KEY && ev.key !== null) return;
    store.notifyExternal();
  });
}

/** アプリ共有の 1 個。⚠ test は自分で `new AgentWebMcpEnabledStore(storage)` を作る。 */
export const appAgentWebMcpEnabled = new AgentWebMcpEnabledStore();
