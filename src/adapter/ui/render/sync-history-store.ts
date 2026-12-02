/**
 * 🔴 **直近の同期の記録の保存**(#2151)── localStorage の `pkc3.sync-history`(端末ごと・設定ファイルでは運ばない)。
 *
 * - 判断(形の確かめ・上限 20 件・制御文字と URL の掃除)は `features/sync/sync-visibility.ts`。ここは読み書きだけ。
 * - 🔴 秘密を入れない(記録は時刻・種類・件数・バイト数・決まった短い言葉だけ)。
 * - ⚠ **読むたびに保存を見る**(別のタブ・窓が書く)。保存が無い・書けない環境は控え(この session だけ効く)を読む。
 */
import { parseSyncHistory, serializeSyncHistory, SYNC_HISTORY_KEY, type SyncHistoryEntry } from '@features/sync/sync-visibility';

function readStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export class SyncHistoryStore {
  private fallback: SyncHistoryEntry[] = [];
  private saveFailed = false;

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = readStorage()) {}

  all(): SyncHistoryEntry[] {
    // 🔴 保存が無い環境では控えを読む(`?.` は null で例外を出さず catch の控えに入らない)
    if (this.storage === null || this.saveFailed) return this.fallback.map((e) => ({ ...e }));
    try {
      return parseSyncHistory(this.storage.getItem(SYNC_HISTORY_KEY));
    } catch {
      return this.fallback.map((e) => ({ ...e }));
    }
  }

  replace(list: readonly SyncHistoryEntry[]): void {
    const text = serializeSyncHistory(list);
    this.fallback = parseSyncHistory(text);
    this.saveFailed = false;
    if (this.storage !== null) {
      try {
        this.storage.setItem(SYNC_HISTORY_KEY, text);
      } catch {
        this.saveFailed = true;
      }
    }
  }
}

/** アプリ共有の 1 個。 */
export const appSyncHistory = new SyncHistoryStore();
