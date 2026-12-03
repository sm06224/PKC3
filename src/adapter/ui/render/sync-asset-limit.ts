/**
 * 🔴 **同期に含める添付の上限の保存**(#2152 段 1)── localStorage の `pkc3.sync-asset-limit`(端末ごと・設定ファイルでは運ばない)。
 *
 * - 判断(選択肢・読み書きの形・省くかの判定)は `features/sync/asset-limit.ts`。ここは読み書きだけ。
 * - 既定は制限なし(保存が無い・壊れた値も制限なし)。
 * - ⚠ **読むたびに保存を見る**(別のタブ・窓が書く)。保存が無い・書けない環境は控え(この session だけ効く)を読む。
 */
import { parseSyncAssetLimit, serializeSyncAssetLimit, SYNC_ASSET_LIMIT_KEY, type SyncAssetLimit } from '@features/sync/asset-limit';

function readStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export class SyncAssetLimitStore {
  private fallback: SyncAssetLimit = null;
  private saveFailed = false;

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = readStorage()) {}

  limit(): SyncAssetLimit {
    // 🔴 保存が無い環境では控えを読む(`?.` は null で例外を出さず catch の控えに入らない)
    if (this.storage === null || this.saveFailed) return this.fallback;
    try {
      return parseSyncAssetLimit(this.storage.getItem(SYNC_ASSET_LIMIT_KEY));
    } catch {
      return this.fallback;
    }
  }

  setLimit(limit: SyncAssetLimit): void {
    this.fallback = parseSyncAssetLimit(serializeSyncAssetLimit(limit));
    this.saveFailed = false;
    if (this.storage === null) return;
    try {
      this.storage.setItem(SYNC_ASSET_LIMIT_KEY, serializeSyncAssetLimit(limit));
    } catch {
      this.saveFailed = true;
    }
  }
}

/** アプリ共有の 1 個。⚠ 読む側は必ずこれを引く。 */
export const appSyncAssetLimit = new SyncAssetLimitStore();
