/**
 * 🔴 **同期の設定を別の端末へ渡す**(#2146 段 1。iPhone で保管先の欄を手で打たずに済ませる)── 純粋な形式と暗号。
 *
 * ⚠ `SubtleCrypto` と乱数は**引数で受ける**(`E2ECrypto`)── この file はブラウザの口を直に呼ばない(`e2e-crypto.ts` と同じ作法)。
 *
 * ## 形式(v1)
 * ```
 * { v: 1, kind: 'pkc3-sync-setup', alg: 'PBKDF2-SHA256+AES-GCM', iter, salt, iv, ct }
 * ```
 * - 鍵 = PBKDF2-HMAC-SHA256(転送の合言葉, 塩 16 bytes, 600,000 回)→ AES-256-GCM(取り出せない鍵)。IV 12 bytes は回ごとの乱数。
 * - AAD = `pkc3-sync-setup:v1:<iter>`(形式の名前と回数を書き換えると復号で落ちる)。
 * - `ct` = 中身(`SyncSetupPayload` の JSON)の暗号文 + 認証タグ。bytes は base64url(パディングなし)。
 * - 渡し方は 2 つ: ファイル(`.pkc3-sync-setup.json`、上の JSON そのもの)/ 字(`pkc3-setup:v1:` + JSON の base64url)。
 *
 * 🔴 **秘密を残さない**: 平文の中身・合言葉はこの関数の中にだけ在る。出力(ファイル・字)は暗号文だけで、
 *   失敗の字にも中身・合言葉を混ぜない。合言葉は呼び側も保存しない(画面に 1 度見せて、閉じたら捨てる)。
 */
import { b64urlDecode, b64urlEncode } from './b64url';
import type { E2ECrypto } from './e2e-crypto';
import { PBKDF2_ITERATIONS, PBKDF2_MAX_ITERATIONS, PBKDF2_MIN_ITERATIONS } from './keyring';

export const SYNC_SETUP_KIND = 'pkc3-sync-setup';
export const SYNC_SETUP_ALG = 'PBKDF2-SHA256+AES-GCM';
/** 字で渡すときの前置き(貼り付けた字の中から探す目印)。 */
export const SYNC_SETUP_TEXT_PREFIX = 'pkc3-setup:v1:';
/** ファイルの名前(二重拡張子で中身の型を示す)。 */
export const SYNC_SETUP_FILE_NAME = 'pkc3-sync.pkc3-sync-setup.json';
export const SYNC_SETUP_MIME = 'application/json';

const SALT_BYTES = 16;
const IV_BYTES = 12;
/** 貼り付けの上限(ふつうは 1 KB 前後。大きすぎる字を復号に回さない)。 */
const MAX_TEXT = 64 * 1024;

/** S3 互換の保管先の接続先と認証情報(段 1 の形のまま)。 */
export interface SyncSetupS3 {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** 中身を暗号化して置くか(省略 = オン。渡す側の設定をそのまま運ぶ)。 */
  readonly encrypt?: boolean;
}

/** 🔴 WebDAV の保管先の接続先と認証情報(#2146 段 2)。 */
export interface SyncSetupWebDav {
  readonly url: string;
  readonly username: string;
  readonly password: string;
  /** 中身を暗号化して置くか(省略 = オン)。 */
  readonly encrypt?: boolean;
}

/** 渡す保管先(どちらか 1 つ)。 */
export type SyncSetupTarget = { readonly s3: SyncSetupS3; readonly webdav?: undefined } | { readonly webdav: SyncSetupWebDav; readonly s3?: undefined };

/**
 * 渡す中身。⚠ 秘密を含む ── 画面・保存・メッセージに出さない。
 * 🔴 段 1 の包み(`s3` だけ)はそのまま開ける(後方互換)。`s3` と `webdav` の両方を持つ包みは断る。
 */
export type SyncSetupPayload = SyncSetupTarget & {
  /** 暗号化(E2E)のパスフレーズ(渡す側が選んだときだけ)。 */
  readonly e2ePassphrase?: string;
};

export interface SyncSetupPackage {
  readonly v: 1;
  readonly kind: typeof SYNC_SETUP_KIND;
  readonly alg: typeof SYNC_SETUP_ALG;
  readonly iter: number;
  readonly salt: string;
  readonly iv: string;
  readonly ct: string;
}

export type SyncTransferErrorCode = 'format' | 'wrong-passcode' | 'weak-passcode' | 'content';

/** 引き継ぎの失敗。⚠ 字に中身・合言葉を混ぜない。 */
export class SyncTransferError extends Error {
  constructor(
    readonly code: SyncTransferErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SyncTransferError';
  }
}

export const SYNC_SETUP_FORMAT_ERROR = '引き継ぎの字として読めません。渡す側の「暗号文をコピー」でコピーした字か、.pkc3-sync-setup.json のファイルを使ってください';
export const SYNC_SETUP_WRONG_PASSCODE = '合言葉が違うか、引き継ぎの字が途中で変わっています。渡す側の画面に出ている合言葉を確かめて、もう一度入れてください';
export const SYNC_SETUP_CONTENT_ERROR = '引き継ぎの中身が正しくありません。渡す側で、もう一度「他の端末へ設定を渡す」から作り直してください';

/**
 * 🔴 **合言葉の字**(読み間違えにくい 32 字: 英大文字から I・O を除いた 24 字 + 数字 2〜9)。
 * 256 は 32 で割り切れるので、乱数 1 byte の下位 5 bit をそのまま使って偏らない。
 */
export const PASSCODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PASSCODE_GROUPS = 5;
export const PASSCODE_GROUP_LEN = 4;
/** 自動生成の合言葉のエントロピー(bit)── 5 × 4 字 × 5 bit = 100 bit。 */
export const PASSCODE_BITS = PASSCODE_GROUPS * PASSCODE_GROUP_LEN * 5;
/** 手で決めた合言葉の最短(区切り・空白を除いた字数)。 */
export const PASSCODE_MIN_LEN = 8;

/** 合言葉を作る(`ABCD-EFGH-JKLM-NPQR-STUV` の形)。 */
export function generatePasscode(c: Pick<E2ECrypto, 'random'>): string {
  const bytes = c.random(PASSCODE_GROUPS * PASSCODE_GROUP_LEN);
  const chars = [...bytes].map((b) => PASSCODE_ALPHABET[b & 31] as string);
  const groups: string[] = [];
  for (let i = 0; i < chars.length; i += PASSCODE_GROUP_LEN) groups.push(chars.slice(i, i + PASSCODE_GROUP_LEN).join(''));
  bytes.fill(0);
  return groups.join('-');
}

/**
 * 🔴 **合言葉の正規形**(両端で同じ 1 本)── 空白・ハイフンを除き、英字は大文字にそろえる。
 * iPhone の先頭大文字化・コピーで混ざる空白・区切りの打ち方の違いで、合っているのに落ちることを防ぐ。
 */
export function canonicalPasscode(s: string): string {
  return s.normalize('NFKC').replace(/[\s\-‐‑‒–—―]/g, '').toUpperCase();
}

const UTF8 = new TextEncoder();
const UTF8_DEC = new TextDecoder('utf-8', { fatal: true });
const aadOf = (iter: number): Uint8Array<ArrayBuffer> => UTF8.encode(`${SYNC_SETUP_KIND}:v1:${String(iter)}`);

async function deriveKey(c: E2ECrypto, passcode: string, salt: Uint8Array<ArrayBuffer>, iter: number, usage: KeyUsage): Promise<CryptoKey> {
  const base = await c.subtle.importKey('raw', UTF8.encode(canonicalPasscode(passcode)), 'PBKDF2', false, ['deriveKey']);
  return c.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

const isText = (v: unknown, max = 2048): v is string => typeof v === 'string' && v.length <= max;

function parseS3(v: unknown): SyncSetupS3 | null {
  if (typeof v !== 'object' || v === null) return null;
  const q = v as Record<string, unknown>;
  const keys = ['endpoint', 'bucket', 'region', 'prefix', 'accessKeyId', 'secretAccessKey'] as const;
  for (const k of keys) if (!isText(q[k])) return null;
  if (q['encrypt'] !== undefined && typeof q['encrypt'] !== 'boolean') return null;
  const s3 = {
    endpoint: q['endpoint'] as string,
    bucket: q['bucket'] as string,
    region: q['region'] as string,
    prefix: q['prefix'] as string,
    accessKeyId: q['accessKeyId'] as string,
    secretAccessKey: q['secretAccessKey'] as string,
    ...(typeof q['encrypt'] === 'boolean' ? { encrypt: q['encrypt'] } : {}),
  };
  if (s3.accessKeyId.trim() === '' || s3.secretAccessKey.trim() === '' || s3.endpoint.trim() === '' || s3.bucket.trim() === '') return null;
  return s3;
}

function parseWebDav(v: unknown): SyncSetupWebDav | null {
  if (typeof v !== 'object' || v === null) return null;
  const q = v as Record<string, unknown>;
  for (const k of ['url', 'username', 'password'] as const) if (!isText(q[k])) return null;
  if (q['encrypt'] !== undefined && typeof q['encrypt'] !== 'boolean') return null;
  const w = {
    url: q['url'] as string,
    username: q['username'] as string,
    password: q['password'] as string,
    ...(typeof q['encrypt'] === 'boolean' ? { encrypt: q['encrypt'] } : {}),
  };
  if (w.url.trim() === '' || w.username === '' || w.password === '') return null;
  return w;
}

/** 中身の形を確かめる(余計な鍵は捨て、要る物だけ取り出す)。`s3` か `webdav` のどちらか 1 つだけを受ける。 */
export function parsePayload(v: unknown): SyncSetupPayload | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const hasS3 = o['s3'] !== undefined;
  const hasDav = o['webdav'] !== undefined;
  if (hasS3 === hasDav) return null;
  const pass = o['e2ePassphrase'];
  if (pass !== undefined && (!isText(pass, 4096) || pass === '')) return null;
  const extra = typeof pass === 'string' ? { e2ePassphrase: pass } : {};
  if (hasS3) {
    const s3 = parseS3(o['s3']);
    return s3 === null ? null : { s3, ...extra };
  }
  const webdav = parseWebDav(o['webdav']);
  return webdav === null ? null : { webdav, ...extra };
}

/** 渡す保管先の「中身を暗号化するか」(省略 = オン)。 */
export function setupEncrypts(t: SyncSetupTarget): boolean {
  return (t.s3 !== undefined ? t.s3.encrypt : t.webdav.encrypt) !== false;
}

/** 渡す中身を暗号化する。合言葉が短すぎれば `weak-passcode`。 */
export async function sealSyncSetup(c: E2ECrypto, payload: SyncSetupPayload, passcode: string): Promise<SyncSetupPackage> {
  if (canonicalPasscode(passcode).length < PASSCODE_MIN_LEN) throw new SyncTransferError('weak-passcode', `合言葉は ${String(PASSCODE_MIN_LEN)} 字以上にしてください`);
  const clean = parsePayload(payload);
  if (clean === null) throw new SyncTransferError('content', SYNC_SETUP_CONTENT_ERROR);
  const salt = c.random(SALT_BYTES);
  const iv = c.random(IV_BYTES);
  const key = await deriveKey(c, passcode, salt, PBKDF2_ITERATIONS, 'encrypt');
  const plain = UTF8.encode(JSON.stringify(clean));
  try {
    const ct = new Uint8Array(await c.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadOf(PBKDF2_ITERATIONS) }, key, plain));
    return { v: 1, kind: SYNC_SETUP_KIND, alg: SYNC_SETUP_ALG, iter: PBKDF2_ITERATIONS, salt: b64urlEncode(salt), iv: b64urlEncode(iv), ct: b64urlEncode(ct) };
  } finally {
    plain.fill(0);
  }
}

/** 包みを字にする(`pkc3-setup:v1:` + JSON の base64url)。 */
export function packageToText(p: SyncSetupPackage): string {
  return SYNC_SETUP_TEXT_PREFIX + b64urlEncode(UTF8.encode(JSON.stringify(p)));
}

/** 包みをファイルの中身(整えた JSON)にする。 */
export function packageToFileText(p: SyncSetupPackage): string {
  return `${JSON.stringify(p, null, 2)}\n`;
}

function asPackage(v: unknown): SyncSetupPackage | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o['v'] !== 1 || o['kind'] !== SYNC_SETUP_KIND || o['alg'] !== SYNC_SETUP_ALG) return null;
  const iter = o['iter'];
  if (typeof iter !== 'number' || !Number.isSafeInteger(iter) || iter < PBKDF2_MIN_ITERATIONS || iter > PBKDF2_MAX_ITERATIONS) return null;
  for (const k of ['salt', 'iv', 'ct'] as const) if (!isText(o[k], MAX_TEXT)) return null;
  const salt = b64urlDecode(o['salt'] as string);
  const iv = b64urlDecode(o['iv'] as string);
  const ct = b64urlDecode(o['ct'] as string);
  if (salt?.length !== SALT_BYTES || iv?.length !== IV_BYTES || ct === null || ct.length <= 16) return null;
  return { v: 1, kind: SYNC_SETUP_KIND, alg: SYNC_SETUP_ALG, iter, salt: o['salt'] as string, iv: o['iv'] as string, ct: o['ct'] as string };
}

/**
 * 🔴 **貼り付けた字・ファイルの中身を包みとして読む**。どちらの形でも受ける:
 * ① ファイルの JSON ② `pkc3-setup:v1:…` の字(前後の文や、メッセージの改行・空白が混ざっていてもよい)。
 * 読めなければ `format` を投げる。
 */
export function parseSyncSetupText(raw: string): SyncSetupPackage {
  const bad = (): SyncTransferError => new SyncTransferError('format', SYNC_SETUP_FORMAT_ERROR);
  if (typeof raw !== 'string' || raw.length > MAX_TEXT) throw bad();
  const t = raw.trim();
  if (t.startsWith('{')) {
    let v: unknown;
    try {
      v = JSON.parse(t);
    } catch {
      throw bad();
    }
    const p = asPackage(v);
    if (p === null) throw bad();
    return p;
  }
  const at = t.indexOf(SYNC_SETUP_TEXT_PREFIX);
  if (at < 0) throw bad();
  // メッセージの折り返し・空白を詰めて、base64url の字が続く所までを読む
  const body = /^[A-Za-z0-9_-]+/.exec(t.slice(at + SYNC_SETUP_TEXT_PREFIX.length).replace(/\s+/g, ''))?.[0] ?? '';
  const bytes = b64urlDecode(body);
  if (bytes === null || bytes.length === 0) throw bad();
  let v: unknown;
  try {
    v = JSON.parse(UTF8_DEC.decode(bytes));
  } catch {
    throw bad();
  }
  const p = asPackage(v);
  if (p === null) throw bad();
  return p;
}

/** 包みを開く。合言葉違い・改ざんは `wrong-passcode`、中身の形が違えば `content`。 */
export async function openSyncSetup(c: E2ECrypto, p: SyncSetupPackage, passcode: string): Promise<SyncSetupPayload> {
  if (canonicalPasscode(passcode) === '') throw new SyncTransferError('wrong-passcode', '合言葉を入れてください');
  const pkg = asPackage(p);
  if (pkg === null) throw new SyncTransferError('format', SYNC_SETUP_FORMAT_ERROR);
  const salt = b64urlDecode(pkg.salt) as Uint8Array<ArrayBuffer>;
  const iv = b64urlDecode(pkg.iv) as Uint8Array<ArrayBuffer>;
  const ct = b64urlDecode(pkg.ct) as Uint8Array<ArrayBuffer>;
  const key = await deriveKey(c, passcode, salt, pkg.iter, 'decrypt');
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(await c.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aadOf(pkg.iter) }, key, ct));
  } catch {
    throw new SyncTransferError('wrong-passcode', SYNC_SETUP_WRONG_PASSCODE);
  }
  try {
    const got = parsePayload(JSON.parse(UTF8_DEC.decode(plain)));
    if (got === null) throw new SyncTransferError('content', SYNC_SETUP_CONTENT_ERROR);
    return got;
  } catch (e) {
    if (e instanceof SyncTransferError) throw e;
    throw new SyncTransferError('content', SYNC_SETUP_CONTENT_ERROR);
  } finally {
    plain.fill(0);
  }
}

/** 字・ファイルの中身と合言葉から、一気に開く(読む → 開く)。 */
export async function openSyncSetupText(c: E2ECrypto, raw: string, passcode: string): Promise<SyncSetupPayload> {
  return openSyncSetup(c, parseSyncSetupText(raw), passcode);
}
