/**
 * 🔴 **同期の保管先の鍵(資格情報)の保管**(#2000 段 4a-2。user 裁定 2026-11-22)。
 *
 * ## 何をどこに置くか
 * - 置き場は **IndexedDB の専用の DB(`pkc3-sync-keys`)** だけ。本体の DB(SQLite)・バックアップ(full / part / notes)・差分 zip・
 *   設定ファイル(localStorage の `pkc3.*` を運ぶ)・メッセージの集積地のどれにも入らない(どれもこの DB を読まない ──
 *   `tests/adapter/sync-keystore.test.ts` が import の経路と書き出しの中身で固定する)。
 * - 保管先の接続情報のうち、**秘密(アクセスキー ID・シークレット)だけを AES-GCM で暗号化**して置く。暗号の鍵は
 *   **取り出せない(`extractable: false`)`CryptoKey`** として同じ DB に置く(structured clone で保存できる)。
 * - 秘密でない部分(エンドポイント・バケット・リージョン・接頭辞)は平文で置く(画面に出す物)。
 *
 * ## この保管が守る物・守らない物(設計 doc §2.1 / user 裁定)
 * - 守る: ディスクやバックアップを丸ごと写されたときに、資格情報が平文で出ること。
 * - 守らない: **同じ origin で動く別のページ・XSS** は、この端末の `CryptoKey` で復号を呼べる(`<user>.github.io` は同じ user の他の
 *   repo のページと origin を共有する ── 段 4a-4 の設定画面で注意を出す)。任意のパスフレーズは段 4b(E2E)で足す。
 *
 * ## 片道にしない
 * - 「接続を外す」で鍵と接続情報を消す(`remove`)。暗号の鍵は全部の接続が無くなったら消す。
 */

import { webdavConfigProblem, type WebDavBoxConfig, type WebDavBoxSecret } from '@features/sync/webdav';

/** S3 互換の保管先の、秘密でない接続情報(画面に出す物)。 */
export interface S3BoxConfig {
  readonly kind: 's3';
  /** `https://<host>[:port]`(パスは付けない)。⚠ path-style で使う(`<endpoint>/<bucket>/<key>`)。 */
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  /** バケットの中の置き場(`pkc3/` など)。空ならバケットの直下。 */
  readonly prefix: string;
  /**
   * 🔴 端末間の同期の暗号化(#2000 段 4b)を使うか。**S3 互換は既定オン**(`undefined` = オン)/ 同期フォルダは既定オフ(`SyncFolderSaved.encrypt`)。
   * 秘密ではない(平文で置いてよい)。⚠ 暗号化キー(パスフレーズ・回復キー・データ鍵)はここに入れない。
   */
  readonly encrypt?: boolean;
}

/** 秘密(暗号化して置く)。 */
export interface S3BoxSecret {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export type { WebDavBoxConfig, WebDavBoxSecret } from '@features/sync/webdav';

/** 🔴 保管先の接続情報(#2146 段 2 で WebDAV を足した。⚠ S3 の保存済みの記録はそのまま読める)。 */
export type RemoteBoxConfig = S3BoxConfig | WebDavBoxConfig;
export type RemoteBoxSecret = S3BoxSecret | WebDavBoxSecret;
/** 開いた接続(種類と秘密の形が対になる)。 */
export type RemoteConnection = { config: S3BoxConfig; secret: S3BoxSecret } | { config: WebDavBoxConfig; secret: WebDavBoxSecret };

/** 保管先の種類ごとの確かめ(1 か所)。 */
export function remoteConfigProblem(c: RemoteBoxConfig): string | null {
  return c.kind === 'webdav' ? webdavConfigProblem(c) : s3ConfigProblem(c);
}

/**
 * 種類と秘密の形が対になっているかを確かめて、暗号化する中身(短い鍵の JSON)にする(取り違えて別の保管先へ秘密を送らない)。
 * ⚠ S3 の形(`a` / `s`)は段 4a のまま。
 */
function sealBodyOf(config: RemoteBoxConfig, secret: RemoteBoxSecret): Record<string, string> | null {
  const o = secret as unknown as Record<string, unknown>;
  if (config.kind === 'webdav') {
    if (typeof o['username'] !== 'string' || typeof o['password'] !== 'string') return null;
    return { u: o['username'], p: o['password'] };
  }
  if (typeof o['accessKeyId'] !== 'string' || typeof o['secretAccessKey'] !== 'string') return null;
  return { a: o['accessKeyId'], s: o['secretAccessKey'] };
}

/** 暗号化した秘密(置き場に置く形)。⚠ 平文の字は 1 つも持たない。 */
interface SealedSecret {
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly data: ArrayBuffer;
}

/** 置き場の 1 件(ワークスペースごと)。 */
interface SavedBox {
  readonly config: RemoteBoxConfig;
  readonly sealed: SealedSecret;
}

/** 置き場の口(IndexedDB の実装と、テストの作り物)。 */
export interface KeystoreBackend {
  getKey(): Promise<CryptoKey | null>;
  putKey(k: CryptoKey): Promise<void>;
  deleteKey(): Promise<void>;
  getBox(cid: string): Promise<SavedBox | null>;
  putBox(cid: string, v: SavedBox): Promise<void>;
  deleteBox(cid: string): Promise<void>;
  countBoxes(): Promise<number>;
  /** 🔴 開いた暗号化キー(データ鍵。取り出せない CryptoKey)を接続ごとに(段 4b)。 */
  getDataKey(cid: string): Promise<SavedDataKey | null>;
  putDataKey(cid: string, v: SavedDataKey): Promise<void>;
  deleteDataKey(cid: string): Promise<void>;
}

/** 置き場の暗号化キー。⚠ `key` は `extractable: false`(生の bytes はどこにも出ない)。 */
export interface SavedDataKey {
  readonly keyId: string;
  readonly key: CryptoKey;
}

/** 鍵の保管の DB 名。⚠ この名前は**この file にしか書かない**(書き出しの経路がこの DB を読まないことを、名前の所在で固定する)。 */
export const SYNC_KEYS_DB = 'pkc3-sync-keys';

/** タブをまたいで 1 つずつ動かす口(`navigator.locks`。無ければ `null` ── このタブの中だけ直列にする)。 */
export type KeystoreLock = <T>(fn: () => Promise<T>) => Promise<T>;

/** 窓の `navigator.locks` から作る(無ければ `null`)。 */
export function windowKeystoreLock(nav: object = globalThis.navigator ?? {}): KeystoreLock | null {
  const locks = (nav as { locks?: { request?: unknown } }).locks;
  if (typeof locks?.request !== 'function') return null;
  const request = locks.request as (name: string, fn: () => Promise<unknown>) => Promise<unknown>;
  return <T>(fn: () => Promise<T>): Promise<T> => request.call(locks, SYNC_KEYS_DB, fn) as Promise<T>;
}

/**
 * 🔴 **接続先の設定を確かめる**(着地前レビュー ⚠4)── 平文で置く物に認証情報を紛れ込ませない。
 * - エンドポイントは `https://<host>[:port]` だけ(利用者名・パスワード・クエリ・断片・パスを持たない)。
 *   ⚠ `http://` は手元の確かめ(`localhost` / `127.0.0.1`)だけ許す(作り物の S3 サーバの smoke と、手元の MinIO)。
 * - 接頭辞に `?` `#` を入れない。
 * @returns 断る理由(通れば `null`)。⚠ 理由の字にエンドポイントの字そのものは入れない(認証情報が紛れていても出さない)
 */
export function s3ConfigProblem(c: S3BoxConfig): string | null {
  let u: URL;
  try {
    u = new URL(c.endpoint);
  } catch {
    return 'エンドポイントの形が読めません(https://ホスト名 の形で入れてください)';
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return 'エンドポイントは https:// で始めてください';
  if (u.username !== '' || u.password !== '') return 'エンドポイントに利用者名やパスワードを入れないでください(アクセスキーの欄に入れます)';
  if (u.search !== '' || u.hash !== '' || (u.pathname !== '/' && u.pathname !== '')) return 'エンドポイントはホスト名までにしてください(パスや ? # を付けない)';
  if (c.bucket.trim() === '' || /[/?#]/.test(c.bucket)) return 'バケット名を入れてください(/ ? # は使えません)';
  if (/[?#]/.test(c.prefix)) return '置き場の接頭辞に ? や # は使えません';
  // ⚠ 先頭の `/` は鍵の名前に入ってしまう(`/bucket//pkc3/…`)── 断る(着地前レビュー 4a-3 で 4a-4 へ回した物)
  if (c.prefix.startsWith('/')) return '置き場の接頭辞の先頭に / は付けないでください';
  return null;
}

/**
 * 画面で入れた接続先を揃える(前後の空白を落とす・エンドポイントの末尾の `/` を落とす・リージョンが空なら `auto`・
 * 置き場の接頭辞は空でなければ末尾を `/` にする)。⚠ 確かめ(`s3ConfigProblem`)の前に通す ── 同じ問いの答えを 1 か所にする。
 */
export function normalizeS3Config(c: { endpoint: string; bucket: string; region: string; prefix: string }): S3BoxConfig {
  const prefix = c.prefix.trim();
  return {
    kind: 's3',
    endpoint: c.endpoint.trim().replace(/\/+$/, ''),
    bucket: c.bucket.trim(),
    region: c.region.trim() === '' ? 'auto' : c.region.trim(),
    prefix: prefix === '' || prefix.endsWith('/') ? prefix : `${prefix}/`,
  };
}

/**
 * 暗号文を、どのワークスペースのどの接続先の物かに結び付ける字(AES-GCM の追加の認証データ)。
 * ⚠ S3 の形は段 4a のまま(変えると保存済みの認証情報が開けなくなる)。WebDAV は種類と URL に結び付ける。
 */
function aadOf(cid: string, c: RemoteBoxConfig): Uint8Array<ArrayBuffer> {
  const parts = c.kind === 'webdav' ? ['pkc3-sync-box', cid, c.kind, c.url] : ['pkc3-sync-box', cid, c.kind, c.endpoint, c.bucket, c.region, c.prefix];
  return new TextEncoder().encode(JSON.stringify(parts));
}

export class SyncKeystore {
  /** このタブの中の直列(`lock` が無い環境でも、保存・外す・鍵を作るが重ならない)。 */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly backend: KeystoreBackend,
    private readonly subtle: SubtleCrypto = globalThis.crypto.subtle,
    private readonly random: (a: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> = (a) => globalThis.crypto.getRandomValues(a),
    private readonly lock: KeystoreLock | null = null,
  ) {}

  /**
   * 🔴 **書く操作は 1 つずつ**(着地前レビュー 🔴2)── 保存と外すが重なると、外した側が鍵を消した直後に保存側が古い鍵で
   *   書いて開けない秘密が残る / 2 つの保存が同時に鍵を作ると後勝ちで先の秘密が開けなくなる。タブの中は約束の鎖、
   *   タブをまたぐのは `navigator.locks`(在れば)で並べる。
   */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = (): Promise<T> => (this.lock === null ? fn() : this.lock(fn));
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** 暗号の鍵(無ければ作る。⚠ 取り出せない鍵 ── 平文の鍵の字はどこにも出ない)。⚠ `serial` の中からだけ呼ぶ。 */
  private async key(): Promise<CryptoKey> {
    const have = await this.backend.getKey();
    if (have !== null) return have;
    const k = await this.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await this.backend.putKey(k);
    return k;
  }

  /**
   * 保管先の接続情報と秘密を置く(上書き)。
   * ⚠ 鍵が消えていて(ブラウザが退避した等)他の接続が残っていると、その接続の秘密は開けなくなる(`open` が `null` ──
   *   画面は「接続し直してください」と言う)。黙って別の鍵で開けたことにはしない。
   * @throws 接続先の設定が通らない(`remoteConfigProblem`)・種類と秘密の形が対でない
   */
  save(cid: string, config: S3BoxConfig, secret: S3BoxSecret): Promise<void>;
  save(cid: string, config: WebDavBoxConfig, secret: WebDavBoxSecret): Promise<void>;
  save(cid: string, config: RemoteBoxConfig, secret: RemoteBoxSecret): Promise<void>;
  save(cid: string, config: RemoteBoxConfig, secret: RemoteBoxSecret): Promise<void> {
    const problem = remoteConfigProblem(config);
    if (problem !== null) return Promise.reject(new Error(problem));
    const body = sealBodyOf(config, secret);
    if (body === null) return Promise.reject(new Error('認証情報の形が保管先の種類と合いません'));
    return this.serial(async () => {
      const iv = this.random(new Uint8Array(12));
      const plain = new TextEncoder().encode(JSON.stringify(body));
      const data = await this.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadOf(cid, config) }, await this.key(), plain);
      await this.backend.putBox(cid, { config: { ...config }, sealed: { iv, data } });
    });
  }

  /** 接続情報だけ(秘密を開かない ── 画面に出すとき)。 */
  async config(cid: string): Promise<RemoteBoxConfig | null> {
    return (await this.backend.getBox(cid))?.config ?? null;
  }

  /**
   * 接続情報と秘密を開く。開けなければ `null`(⚠ 理由の字に秘密を混ぜない ── 呼び手は「認証情報を読めません」とだけ言う)。
   * 🔴 暗号文は、置いたワークスペース(`cid`)と接続先の設定に結び付いている(追加の認証データ)── 別のワークスペースの
   *   暗号文を差し込まれても、接続先だけ書き換えられても開かない(秘密を別の宛先へ送らない)。
   */
  async open(cid: string): Promise<RemoteConnection | null> {
    const saved = await this.backend.getBox(cid);
    if (saved === null) return null;
    const k = await this.backend.getKey();
    if (k === null) return null;
    try {
      const plain = await this.subtle.decrypt(
        { name: 'AES-GCM', iv: saved.sealed.iv, additionalData: aadOf(cid, saved.config) },
        k,
        saved.sealed.data,
      );
      const o = JSON.parse(new TextDecoder().decode(plain)) as { a?: unknown; s?: unknown; u?: unknown; p?: unknown };
      if (saved.config.kind === 'webdav') {
        if (typeof o.u !== 'string' || typeof o.p !== 'string') return null;
        return { config: saved.config, secret: { username: o.u, password: o.p } };
      }
      if (typeof o.a !== 'string' || typeof o.s !== 'string') return null;
      return { config: saved.config, secret: { accessKeyId: o.a, secretAccessKey: o.s } };
    } catch {
      return null;
    }
  }

  /**
   * 🔴 **開いた暗号化キーをこの端末に置く**(段 4b・user 裁定 A「既定」)── 取り出せない鍵のまま置く(自動で同期できる)。
   * 置かない(B「任意」)なら呼ばない ── 起動のたびにパスフレーズで開き直し、鍵はメモリにだけ置く。
   * @throws 取り出せる鍵(`extractable: true`)は置かない
   */
  saveDataKey(cid: string, v: SavedDataKey): Promise<void> {
    if (v.key.extractable) return Promise.reject(new Error('取り出せる暗号化キーは保存しません'));
    return this.serial(() => this.backend.putDataKey(cid, { keyId: v.keyId, key: v.key }));
  }

  /** 置いた暗号化キー(無ければ `null`)。 */
  async openDataKey(cid: string): Promise<SavedDataKey | null> {
    const v = await this.backend.getDataKey(cid);
    return v === null || v.key.extractable ? null : v;
  }

  /** 暗号化キーだけを消す(再び入力するまで同期は待つ)。 */
  removeDataKey(cid: string): Promise<void> {
    return this.serial(() => this.backend.deleteDataKey(cid));
  }

  /** 🔴 接続を外す(片道にしない)── 接続情報と秘密と暗号化キーを消す。全部の接続が無くなったら暗号の鍵も消す。 */
  remove(cid: string): Promise<void> {
    return this.serial(async () => {
      await this.backend.deleteDataKey(cid);
      await this.backend.deleteBox(cid);
      if ((await this.backend.countBoxes()) === 0) await this.backend.deleteKey();
    });
  }
}

/**
 * IndexedDB の置き場(`pkc3-sync-keys`)。⚠ 暗号の鍵(`CryptoKey`)は structured clone で保存する(取り出せない鍵のまま)。
 * ⚠ 本体の DB・バックアップ・差分 zip・設定ファイル・メッセージはこの DB を読まない(読む口はここだけ)。
 */
export function idbKeystoreBackend(dbName = SYNC_KEYS_DB): KeystoreBackend {
  const KEYS = 'keys';
  const BOXES = 'boxes';
  const DEVICE_KEY = 'device';
  const DATA_KEY_PREFIX = 'data:';
  const openAt = (version?: number): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const req = version === undefined ? indexedDB.open(dbName) : indexedDB.open(dbName, version);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(KEYS)) db.createObjectStore(KEYS);
        if (!db.objectStoreNames.contains(BOXES)) db.createObjectStore(BOXES);
      };
      req.onsuccess = () => {
        // 別のタブが版を上げようとしたら閉じる(こちらが握ったまま相手を待たせない)
        req.result.onversionchange = () => req.result.close();
        resolve(req.result);
      };
      req.onerror = () => reject(req.error ?? new Error('認証情報の置き場を開けません'));
      // ⚠ 版を上げるのを別のタブが止めている ── 待ち続けない(着地前レビュー ⚠5。直列の口が詰まって以後の保存・外すが全部止まる)
      req.onblocked = () => reject(new Error('認証情報の置き場を開けません(別のタブが使っています。ほかのタブを閉じてから、もう一度押してください)'));
    });
  /**
   * 🔴 **置き場の棚が欠けていたら足す**(段 4a-4 の smoke で踏んだ)── 同じ名前の DB が棚の無いまま先に作られていると
   *   (版 1 で開いた別の口・途中で止まった作成)、版 1 のままでは足す機会が無く、**認証情報を二度と保存できない**。
   *   開いて棚を確かめ、欠けていれば版を 1 つ上げて開き直す。⚠ 中身(鍵・接続)には触らない。
   */
  const open = async (): Promise<IDBDatabase> => {
    const db = await openAt();
    if (db.objectStoreNames.contains(KEYS) && db.objectStoreNames.contains(BOXES)) return db;
    const next = db.version + 1;
    db.close();
    return openAt(next);
  };
  const tx = async <T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        // 鍵の書き込みは書き終えるまで戻らない(直後に落ちて鍵だけ失うと、置いた秘密が全部開けなくなる)
        const t = store === KEYS && mode === 'readwrite' ? db.transaction(store, mode, { durability: 'strict' }) : db.transaction(store, mode);
        const r = fn(t.objectStore(store));
        t.oncomplete = () => resolve(r.result);
        t.onerror = () => reject(t.error ?? new Error('認証情報の置き場に書けません'));
        t.onabort = () => reject(t.error ?? new Error('認証情報の置き場への書き込みが中断されました'));
      });
    } finally {
      db.close();
    }
  };
  return {
    getKey: async () => ((await tx(KEYS, 'readonly', (s) => s.get(DEVICE_KEY))) as CryptoKey | undefined) ?? null,
    putKey: async (k) => void (await tx(KEYS, 'readwrite', (s) => s.put(k, DEVICE_KEY))),
    deleteKey: async () => void (await tx(KEYS, 'readwrite', (s) => s.delete(DEVICE_KEY))),
    getBox: async (cid) => ((await tx(BOXES, 'readonly', (s) => s.get(cid))) as SavedBox | undefined) ?? null,
    putBox: async (cid, v) => void (await tx(BOXES, 'readwrite', (s) => s.put(v, cid))),
    deleteBox: async (cid) => void (await tx(BOXES, 'readwrite', (s) => s.delete(cid))),
    countBoxes: async () => await tx(BOXES, 'readonly', (s) => s.count()),
    // 暗号化キーは鍵の棚(KEYS)に `data:<cid>` で置く(棚を増やさない ── 既存の棚の作り直しの手順がそのまま効く)
    getDataKey: async (cid) => ((await tx(KEYS, 'readonly', (s) => s.get(`${DATA_KEY_PREFIX}${cid}`))) as SavedDataKey | undefined) ?? null,
    putDataKey: async (cid, v) => void (await tx(KEYS, 'readwrite', (s) => s.put(v, `${DATA_KEY_PREFIX}${cid}`))),
    deleteDataKey: async (cid) => void (await tx(KEYS, 'readwrite', (s) => s.delete(`${DATA_KEY_PREFIX}${cid}`))),
  };
}
