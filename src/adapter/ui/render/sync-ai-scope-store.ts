/**
 * 🔴 **AI ピア連携に載せるノートの範囲の保存**(#2160 段 2)── localStorage の `pkc3.sync-ai-scope`(端末ごと・設定ファイルでは運ばない)。
 *
 * - 判断(形の確かめ・既定・上限)は `features/sync/ai-channel.ts`。ここは読み書きと、変わったことの知らせだけ。
 * - 🔴 既定は「選んだフォルダ・ノートだけ・0 件」── 読めない・壊れているときも全件へは倒さない(勝手に全ノートを平文で書き出さない)。
 * - ⚠ **読むたびに保存を見る**(別のタブ・窓が書く)。保存が無い・書けない環境は控え(この session だけ効く)を読む。
 */
import {
  DEFAULT_AI_SHARE_SCOPE,
  parseAiShareScope,
  serializeAiShareScope,
  SYNC_AI_SCOPE_KEY,
  updateAiShareScope,
  type AiShareMode,
  type AiShareScope,
} from '@features/sync/ai-channel';

function readStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export class SyncAiScopeStore {
  private fallback: AiShareScope = DEFAULT_AI_SHARE_SCOPE;
  private saveFailed = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = readStorage()) {}

  scope(): AiShareScope {
    // 🔴 保存が無い環境では控えを読む(`?.` は null で例外を出さず catch の控えに入らない)
    if (this.storage === null || this.saveFailed) return this.fallback;
    try {
      return parseAiShareScope(this.storage.getItem(SYNC_AI_SCOPE_KEY));
    } catch {
      return this.fallback;
    }
  }

  private write(next: AiShareScope): AiShareScope {
    const text = serializeAiShareScope(next);
    this.fallback = parseAiShareScope(text);
    this.saveFailed = false;
    if (this.storage !== null) {
      try {
        this.storage.setItem(SYNC_AI_SCOPE_KEY, text);
      } catch {
        this.saveFailed = true;
      }
    }
    for (const fn of this.listeners) fn();
    return this.fallback;
  }

  setMode(mode: AiShareMode): AiShareScope {
    return this.write(updateAiShareScope(this.scope(), { mode }));
  }

  setShared(lid: string, on: boolean): AiShareScope {
    return this.write(updateAiShareScope(this.scope(), on ? { add: [lid] } : { remove: [lid] }));
  }

  add(lids: readonly string[]): AiShareScope {
    if (lids.length === 0) return this.scope();
    return this.write(updateAiShareScope(this.scope(), { add: lids }));
  }

  clear(): AiShareScope {
    return this.write(updateAiShareScope(this.scope(), { clear: true }));
  }

  /** 変わったら呼ぶ(戻り = 外す口)。 */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/** アプリ共有の 1 個。 */
export const appSyncAiScope = new SyncAiScopeStore();
