/** @vitest-environment happy-dom */
/**
 * v4.2 PR-9 ①: 🔴 **IndexedDB の接続切れから自分で立ち直る**。
 *
 * 直す前: ストアは `this.db` に開いた接続を握り続け、ブラウザが接続を閉じると
 * `InvalidStateError: The database connection is closing.` が**ページを読み込み直すまで**
 * 出続けた(実機総点検 2026-11-29。添付が「読み込めません」のまま戻らない)。
 *
 * ⚠ happy-dom に `indexedDB` は無いので、`transaction()` が閉じた接続で**同期に投げる**
 * という当の振る舞いだけを持つ最小の偽物を差す。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IdbConnection,
  isConnectionClosingError,
} from '../../src/adapter/platform/storage/idb-connection';
import { AssetBlobStore } from '../../src/adapter/platform/storage/asset-blob-store';
import { DbImageStore } from '../../src/adapter/platform/storage/db-image-store';

function closingError(): Error {
  const e = new Error('Failed to execute \'transaction\' on \'IDBDatabase\': The database connection is closing.');
  e.name = 'InvalidStateError';
  return e;
}

interface FakeDb {
  id: number;
  closed: boolean;
  onclose: (() => void) | null;
  onversionchange: (() => void) | null;
  close: () => void;
  objectStoreNames: { contains: () => boolean };
  transaction: (...a: unknown[]) => unknown;
}

/** `closedIds` に入った接続は `transaction()` で投げる。値は `store` に置く。 */
function installFakeIdb(): { opens: number; dbs: FakeDb[]; closeAll: () => void; store: Map<unknown, unknown> } {
  const state = { opens: 0, dbs: [] as FakeDb[], closeAll: () => {}, store: new Map<unknown, unknown>() };
  state.closeAll = () => {
    for (const d of state.dbs) d.closed = true;
  };
  const makeTx = (): Record<string, unknown> => {
    const t: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null, error: null };
    const req = (result: () => unknown): Record<string, unknown> => {
      const r: Record<string, unknown> = { onsuccess: null, onerror: null, result: undefined };
      queueMicrotask(() => {
        r['result'] = result();
        (r['onsuccess'] as (() => void) | null)?.();
        queueMicrotask(() => (t['oncomplete'] as (() => void) | null)?.());
      });
      return r;
    };
    t['objectStore'] = () => ({
      put: (v: unknown, k: unknown) => req(() => state.store.set(k, v) && k),
      get: (k: unknown) => req(() => state.store.get(k)),
      delete: (k: unknown) => req(() => state.store.delete(k) && undefined),
    });
    return t;
  };
  vi.stubGlobal('indexedDB', {
    open: () => {
      state.opens += 1;
      const db: FakeDb = {
        id: state.opens,
        closed: false,
        onclose: null,
        onversionchange: null,
        close() {
          this.closed = true;
        },
        objectStoreNames: { contains: () => true },
        transaction() {
          if (db.closed) throw closingError();
          return makeTx();
        },
      };
      state.dbs.push(db);
      const r: Record<string, unknown> = { onupgradeneeded: null, onsuccess: null, onerror: null, result: db };
      queueMicrotask(() => (r['onsuccess'] as (() => void) | null)?.());
      return r;
    },
  });
  return state;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('接続切れの判定', () => {
  it('InvalidStateError と closing / closed の文言を接続切れと読む', () => {
    expect(isConnectionClosingError(closingError())).toBe(true);
    expect(isConnectionClosingError(new Error('The database connection is closed'))).toBe(true);
    const named = new Error('x');
    named.name = 'InvalidStateError';
    expect(isConnectionClosingError(named)).toBe(true);
  });
  it('⚠ 空振り防止 ── ほかの失敗(quota 等)はやり直さない', () => {
    const q = new Error('quota exceeded');
    q.name = 'QuotaExceededError';
    expect(isConnectionClosingError(q)).toBe(false);
    expect(isConnectionClosingError(new Error('disclosed'))).toBe(false);
    expect(isConnectionClosingError(null)).toBe(false);
    expect(isConnectionClosingError('closing')).toBe(false);
  });
});

describe('IdbConnection', () => {
  function fakeDb(): IDBDatabase & { closed: boolean } {
    const d = {
      closed: false,
      onclose: null as (() => void) | null,
      onversionchange: null as (() => void) | null,
      close() {
        d.closed = true;
      },
    };
    return d as unknown as IDBDatabase & { closed: boolean };
  }

  it('🔴 キャッシュ済みの接続が「closing」を投げたら、開き直して 1 回で成功する', async () => {
    const dbs: Array<IDBDatabase & { closed: boolean }> = [];
    const conn = new IdbConnection(async () => {
      const d = fakeDb();
      dbs.push(d);
      return d;
    });
    await conn.run(async () => 1); // 1 本目を握らせる
    const seen: IDBDatabase[] = [];
    const out = await conn.run(async (db) => {
      seen.push(db);
      if (db === dbs[0]) throw closingError();
      return 'ok';
    });
    expect(out).toBe('ok');
    expect(dbs).toHaveLength(2);
    expect(seen).toEqual([dbs[0], dbs[1]]);
    expect(dbs[0]?.closed).toBe(true); // 閉じかけの物は手放す
  });

  it('🔴 2 回目も切れていたら、そのまま失敗を返す(無限に回さない)', async () => {
    let opens = 0;
    const conn = new IdbConnection(async () => {
      opens += 1;
      return fakeDb();
    });
    let calls = 0;
    await expect(
      conn.run(async () => {
        calls += 1;
        throw closingError();
      }),
    ).rejects.toThrow(/closing/);
    expect(calls).toBe(2);
    expect(opens).toBe(2);
  });

  it('⚠ 接続切れ以外の失敗はやり直さない', async () => {
    let opens = 0;
    const conn = new IdbConnection(async () => {
      opens += 1;
      return fakeDb();
    });
    let calls = 0;
    await expect(
      conn.run(async () => {
        calls += 1;
        throw new Error('quota');
      }),
    ).rejects.toThrow('quota');
    expect(calls).toBe(1);
    expect(opens).toBe(1);
  });

  it('🔴 onclose で握っている接続を手放す(次の呼び出しで開き直す)', async () => {
    const dbs: Array<IDBDatabase & { closed: boolean }> = [];
    const conn = new IdbConnection(async () => {
      const d = fakeDb();
      dbs.push(d);
      return d;
    });
    expect(await conn.get()).toBe(dbs[0]);
    expect(await conn.get()).toBe(dbs[0]); // 対照: 何もなければ同じ物を使い回す
    (dbs[0]?.onclose as unknown as () => void)();
    expect(await conn.get()).toBe(dbs[1]);
  });

  it('🔴 onversionchange で自分から閉じて手放す(他タブの版上げを塞がない)', async () => {
    const dbs: Array<IDBDatabase & { closed: boolean }> = [];
    const conn = new IdbConnection(async () => {
      const d = fakeDb();
      dbs.push(d);
      return d;
    });
    await conn.get();
    (dbs[0]?.onversionchange as unknown as () => void)();
    expect(dbs[0]?.closed).toBe(true);
    expect(await conn.get()).toBe(dbs[1]);
  });

  it('開くのに失敗しても覚えない(次はまた開く)・同時に呼ばれても開くのは 1 回', async () => {
    let n = 0;
    const conn = new IdbConnection(async () => {
      n += 1;
      if (n === 1) throw new Error('blocked');
      return fakeDb();
    });
    await expect(conn.get()).rejects.toThrow('blocked');
    const [a, b] = await Promise.all([conn.get(), conn.get()]);
    expect(a).toBe(b);
    expect(n).toBe(2);
  });
});

describe('ストアに効いている(配線)', () => {
  it('🔴 AssetBlobStore: ブラウザが接続を閉じても、次の読みは開き直して成功する', async () => {
    const idb = installFakeIdb();
    const store = new AssetBlobStore();
    const blob = new Blob(['x']);
    await store.put('c1', 'a', blob);
    expect(idb.opens).toBe(1);
    idb.closeAll(); // ⚠ close イベントが来ないまま閉じた(イベントより先に呼ばれた回)
    expect(await store.get('c1', 'a')).toBe(blob);
    expect(idb.opens).toBe(2);
  });

  it('🔴 DbImageStore: 閉じた接続でも読める', async () => {
    const idb = installFakeIdb();
    const store = new DbImageStore('pkcb-conn0001');
    await store.write({ exportedAt: 1, savedAt: 2, image: new Uint8Array([1, 2, 3]) });
    idb.closeAll();
    const got = await store.read();
    expect(got?.bundleId).toBe('pkcb-conn0001');
    expect(idb.opens).toBe(2);
  });
});
