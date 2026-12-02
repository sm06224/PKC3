/**
 * 🔴 **同期の相手(ピア)の設定の保存**(#2119 セクション C-1)── localStorage の `pkc3.sync-peers`(端末ごと・設定ファイルでは運ばない)。
 *
 * - 判断(確認が要るか・呼び名・名前の掃除)は `features/sync/sync-peers.ts`。ここは読み書きと知らせだけ。
 * - ⚠ **読むたびに保存を見る**(別のタブ・窓が書く)。保存が無い・書けない環境は控え(この session だけ効く)を読む。
 */
import { notePeerSeen, parsePeerPrefs, serializePeerPrefs, updatePeerPref, SYNC_PEERS_KEY, type PeerKind, type PeerPref, type PeerPrefs } from '@features/sync/sync-peers';

function readStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export class SyncPeerStore {
  private fallback: PeerPrefs = Object.create(null) as PeerPrefs;
  private saveFailed = false;

  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null = readStorage()) {}

  all(): PeerPrefs {
    // 🔴 保存が無い環境では控えを読む(`?.` は null で例外を出さず catch の控えに入らない)
    if (this.storage === null || this.saveFailed) return this.fallback;
    try {
      return parsePeerPrefs(this.storage.getItem(SYNC_PEERS_KEY));
    } catch {
      return this.fallback;
    }
  }

  get(device: string): PeerPref | undefined {
    return this.all()[device];
  }

  noteSeen(device: string, seen: { kind?: PeerKind; label?: string; at?: string }): void {
    this.write(notePeerSeen(this.all(), device, seen));
  }

  update(device: string, change: { name?: string; review?: boolean | null }): void {
    this.write(updatePeerPref(this.all(), device, change));
  }

  private write(next: PeerPrefs): void {
    this.fallback = next;
    this.saveFailed = false;
    if (this.storage !== null) {
      try {
        this.storage.setItem(SYNC_PEERS_KEY, serializePeerPrefs(next));
      } catch {
        this.saveFailed = true;
      }
    }
  }
}

/** アプリ共有の 1 個。 */
export const appSyncPeers = new SyncPeerStore();
