/**
 * 🔴 **同期の共有添付(`pkc3-blob-*`)**(#2152 段 2)── 一定以上の大きさの添付を差分ファイルから外し、保管先の直下に
 * **中身の SHA-256 を名前にしたファイル**として 1 度だけ置く(コンテンツアドレス)。
 *
 * - 名前: 平文 `pkc3-blob-<64 桁の小文字 hex>` / 暗号化 `pkc3-blob-<hex>.enc`。⚠ サブフォルダは作らない(同期フォルダ・S3・WebDAV の
 *   一覧はどれも直下だけを見る)。
 * - 中身で名前が決まるので**不変**(追記だけ)。同じ名前が在れば同じ中身 ── 書き直さない・読み直さない。
 * - 通常の同期の回では**消さない**(他の端末・確認待ちの相手が参照しているかもしれない)。
 * - ⚠ 端末の差分ファイル(`pkc3-<端末 id>.pkc3-diff.zip`)とは名前で分かれる(`deviceOfFileName` は常に `null`。テストで固定)。
 *
 * ⚠ pure module。読み書きは adapter(`SyncFolder` の回・`EncryptedBox`)。
 */
import { shouldSkipAssetByLimit, type SyncAssetLimit } from './asset-limit';

export const SYNC_BLOB_PREFIX = 'pkc3-blob-';
/** 暗号化した共有添付の名前の末尾(差分ファイルの `.enc` と同じ字)。 */
export const SYNC_BLOB_ENC_SUFFIX = '.enc';
/**
 * 共有添付にする大きさの下限(バイト)。これ未満の小さな添付(アイコン等)は今までどおり差分ファイルに入れる
 * (保管先へのリクエストを増やさない・フォルダの一覧でファイルを開く回数を増やさない)。
 */
export const SYNC_BLOB_MIN_BYTES = 64 * 1024;
/** 暗号化した共有添付のヘッダの端末 ID 欄の固定値(端末に依らない中身 ── 連番の巻き戻しの判定にも使わない)。 */
export const SYNC_BLOB_ENC_DEVICE = 'blob';

const HEX64 = /^[0-9a-f]{64}$/u;

/** 64 桁の小文字 hex(SHA-256)か。⚠ 大文字・前後の空白・接頭辞付きは偽。 */
export function isSha256Hex(v: unknown): v is string {
  return typeof v === 'string' && HEX64.test(v);
}

/** 共有添付のファイル名。⚠ 正しい hash でなければ throw(不正な字を保管先の名前にしない)。 */
export function blobFileName(hash: string, encrypted: boolean): string {
  if (!isSha256Hex(hash)) throw new Error('共有添付の名前にできない hash です');
  return `${SYNC_BLOB_PREFIX}${hash}${encrypted ? SYNC_BLOB_ENC_SUFFIX : ''}`;
}

/** 共有添付のファイル名を読む(形を満たさなければ `null`)。⚠ 区切り・`..`・大文字・余計な末尾はすべて `null`。 */
export function parseBlobFileName(name: string): { hash: string; encrypted: boolean } | null {
  if (typeof name !== 'string' || !name.startsWith(SYNC_BLOB_PREFIX)) return null;
  const encrypted = name.endsWith(SYNC_BLOB_ENC_SUFFIX);
  const hash = name.slice(SYNC_BLOB_PREFIX.length, encrypted ? name.length - SYNC_BLOB_ENC_SUFFIX.length : name.length);
  return isSha256Hex(hash) ? { hash, encrypted } : null;
}

/** 暗号化した共有添付の名前か。 */
export function isEncBlobFileName(name: string): boolean {
  return parseBlobFileName(name)?.encrypted === true;
}

/** 平文の共有添付の名前か。 */
export function isPlainBlobFileName(name: string): boolean {
  return parseBlobFileName(name)?.encrypted === false;
}

/** 差分ファイルでの添付の運び方。`inline` = 実体を差分ファイルに入れる / `size-limit` = 上限で省く(段 1)/ `blob` = 共有添付へ外す。 */
export type SyncAssetCarry = 'inline' | 'size-limit' | 'blob';

/**
 * 🔴 **添付の運び方の判定**(ここ 1 か所)。
 * 1. 上限(段 1)を超える → `size-limit`(共有添付にも上げない。直送パックで渡す)
 * 2. 共有添付を使う回(`minBlobBytes !== null` = 同期フォルダ・保管先)で `size >= minBlobBytes` → `blob`
 * 3. それ以外 → `inline`(手で運ぶ差分ファイルは常にここ ── 受け手が保管先を持たない)
 */
export function syncAssetCarry(size: number, limit: SyncAssetLimit, minBlobBytes: number | null): SyncAssetCarry {
  if (shouldSkipAssetByLimit(size, limit)) return 'size-limit';
  if (minBlobBytes !== null && Number.isFinite(size) && size > 0 && size >= minBlobBytes) return 'blob';
  return 'inline';
}
