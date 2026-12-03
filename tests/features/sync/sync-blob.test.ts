/**
 * 🔴 **同期の共有添付(`pkc3-blob-*`。#2152 段 2)の名前と運び方の判定**。
 * - 名前は 64 桁の小文字 hex だけ ── 区切り・`..`・大文字・長さ違い・余計な末尾は読まない(保管先の別のファイルを指させない)
 * - 端末の差分ファイルの名前とは決して重ならない(`deviceOfFileName` は常に `null`)
 * - 判定の順: 上限(段 1)→ 共有添付 → 差分ファイルへ入れる。手で運ぶ差分ファイル(`minBlobBytes = null`)は共有添付にしない
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  blobFileName,
  isEncBlobFileName,
  isPlainBlobFileName,
  isSha256Hex,
  parseBlobFileName,
  SYNC_BLOB_ENC_DEVICE,
  SYNC_BLOB_MIN_BYTES,
  SYNC_BLOB_PREFIX,
  syncAssetCarry,
} from '../../../src/features/sync/sync-blob';
import { deviceOfFileName, encFileName, folderFileName, isEncFileName } from '../../../src/features/sync/sync-folder';

// 期待値は実装の正規表現ではなく node:crypto で作る(同じ盲点で作らない)
const H = createHash('sha256').update('添付の中身').digest('hex');
const H2 = createHash('sha256').update('別の中身').digest('hex');

describe('isSha256Hex', () => {
  it('64 桁の小文字 hex だけ', () => {
    expect(H).toHaveLength(64);
    expect(isSha256Hex(H)).toBe(true);
    expect(isSha256Hex(H.toUpperCase())).toBe(false);
    expect(isSha256Hex(H.slice(1))).toBe(false);
    expect(isSha256Hex(`${H}0`)).toBe(false);
    expect(isSha256Hex(` ${H}`)).toBe(false);
    expect(isSha256Hex(`${H.slice(0, 63)}g`)).toBe(false);
    expect(isSha256Hex(null)).toBe(false);
    expect(isSha256Hex(undefined)).toBe(false);
    expect(isSha256Hex(42)).toBe(false);
    expect(isSha256Hex('')).toBe(false);
  });
});

describe('blobFileName / parseBlobFileName', () => {
  it('往復する(平文・暗号化)', () => {
    expect(blobFileName(H, false)).toBe(`pkc3-blob-${H}`);
    expect(blobFileName(H, true)).toBe(`pkc3-blob-${H}.enc`);
    expect(parseBlobFileName(blobFileName(H, false))).toEqual({ hash: H, encrypted: false });
    expect(parseBlobFileName(blobFileName(H2, true))).toEqual({ hash: H2, encrypted: true });
    expect(SYNC_BLOB_PREFIX).toBe('pkc3-blob-');
  });
  it('不正な hash では名前を作らない(throw)', () => {
    for (const bad of ['', H.toUpperCase(), H.slice(2), `../${H.slice(3)}`, `${H}/x`, 'pkc3-blob-x']) expect(() => blobFileName(bad, false)).toThrow();
  });
  it('🔴 攻撃入力は読まない(区切り・..・大文字・長さ違い・二重拡張子・余計な末尾)', () => {
    const bad = [
      `pkc3-blob-${H.toUpperCase()}`,
      `pkc3-blob-${H.slice(1)}`,
      `pkc3-blob-${H}0`,
      `pkc3-blob-${H}.enc.enc`,
      `pkc3-blob-${H}.zip`,
      `pkc3-blob-${H}.ENC`,
      `pkc3-blob-../${H.slice(3)}`,
      `pkc3-blob-${H.slice(0, 32)}/${H.slice(33)}`,
      `blobs/pkc3-blob-${H}`,
      `PKC3-BLOB-${H}`,
      ` pkc3-blob-${H}`,
      `pkc3-blob-${H} `,
      'pkc3-blob-',
      'pkc3-blob-.enc',
      '',
    ];
    for (const n of bad) expect(parseBlobFileName(n), n).toBeNull();
  });
  it('isEncBlobFileName / isPlainBlobFileName', () => {
    expect(isEncBlobFileName(blobFileName(H, true))).toBe(true);
    expect(isEncBlobFileName(blobFileName(H, false))).toBe(false);
    expect(isPlainBlobFileName(blobFileName(H, false))).toBe(true);
    expect(isPlainBlobFileName(blobFileName(H, true))).toBe(false);
    expect(isEncBlobFileName('pkc3-0123456789abcdef.pkc3-diff.zip.enc')).toBe(false);
  });
  it('🔴 端末の差分ファイルと名前が重ならない(deviceOfFileName は常に null・逆も)', () => {
    for (const n of [blobFileName(H, false), blobFileName(H, true), `pkc3-blob-${H.slice(0, 16)}.pkc3-diff.zip`]) {
      expect(deviceOfFileName(n), n).toBeNull();
      expect(isEncFileName(n), n).toBe(false);
    }
    const dev = '0123456789abcdef';
    expect(parseBlobFileName(folderFileName(dev))).toBeNull();
    expect(parseBlobFileName(encFileName(dev))).toBeNull();
    // 端末 ID が `blob-` で始まる形でも重ならない(端末 ID は 16 桁 hex)
    expect(deviceOfFileName(`pkc3-blob-${dev}.pkc3-diff.zip`)).toBeNull();
  });
  it('暗号化のヘッダの端末 ID 欄は固定の blob(端末 ID の形ではない)', () => {
    expect(SYNC_BLOB_ENC_DEVICE).toBe('blob');
  });
});

describe('syncAssetCarry(運び方の判定の 1 か所)', () => {
  const MIN = SYNC_BLOB_MIN_BYTES;
  it('既定の下限は 64 KiB', () => {
    expect(MIN).toBe(65536);
  });
  it('保管先の回: 下限以上 = blob / 未満 = inline(境界ちょうどは blob)', () => {
    expect(syncAssetCarry(MIN, null, MIN)).toBe('blob');
    expect(syncAssetCarry(MIN - 1, null, MIN)).toBe('inline');
    expect(syncAssetCarry(10 * MIN, null, MIN)).toBe('blob');
  });
  it('🔴 上限(段 1)が先: 上限超えは blob にしない(size-limit のまま)', () => {
    expect(syncAssetCarry(2 * 1024 * 1024, 1024 * 1024, MIN)).toBe('size-limit');
    expect(syncAssetCarry(1024 * 1024, 1024 * 1024, MIN)).toBe('blob');
    expect(syncAssetCarry(1, 0, MIN)).toBe('size-limit');
  });
  it('手で運ぶ差分ファイル(minBlobBytes = null)は blob にしない(対照)', () => {
    expect(syncAssetCarry(10 * MIN, null, null)).toBe('inline');
    expect(syncAssetCarry(10 * MIN, 1, null)).toBe('size-limit');
  });
  it('大きさが分からない(0・非有限)は inline', () => {
    expect(syncAssetCarry(0, null, 0)).toBe('inline');
    expect(syncAssetCarry(Number.NaN, null, MIN)).toBe('inline');
  });
});
