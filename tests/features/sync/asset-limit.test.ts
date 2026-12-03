/**
 * 🔴 同期に含める添付の上限(#2152 段 1)── 選択肢・保存値の読み書き・省くかの判定の境目。
 */
import { describe, expect, it } from 'vitest';
import {
  ASSET_PACK_DEFAULT_THRESHOLD,
  assetPackThreshold,
  parseSyncAssetLimit,
  serializeSyncAssetLimit,
  shouldSkipAssetByLimit,
  SYNC_ASSET_LIMIT_KEY,
  SYNC_ASSET_LIMIT_PRESETS,
  syncAssetLimitLabel,
} from '../../../src/features/sync/asset-limit';

const MB = 1024 * 1024;

describe('選択肢', () => {
  it('制限なし(既定・先頭)/ 10 MB / 5 MB / 1 MB / 入れない の 5 つ', () => {
    expect(SYNC_ASSET_LIMIT_PRESETS.map((p) => p.value)).toEqual([null, 10 * MB, 5 * MB, 1 * MB, 0]);
    expect(SYNC_ASSET_LIMIT_KEY).toBe('pkc3.sync-asset-limit');
  });
});

describe('shouldSkipAssetByLimit(境目)', () => {
  it('null = 制限なし: どんな大きさも省かない', () => {
    expect(shouldSkipAssetByLimit(0, null)).toBe(false);
    expect(shouldSkipAssetByLimit(10 * 1024 * MB, null)).toBe(false);
  });
  it('0 = 入れない: 大きさ 0 でも省く', () => {
    expect(shouldSkipAssetByLimit(0, 0)).toBe(true);
    expect(shouldSkipAssetByLimit(1, 0)).toBe(true);
  });
  it('ちょうど上限は入れる / 上限 + 1 バイトは省く', () => {
    for (const lim of [MB, 5 * MB, 10 * MB]) {
      expect(shouldSkipAssetByLimit(lim, lim)).toBe(false);
      expect(shouldSkipAssetByLimit(lim + 1, lim)).toBe(true);
      expect(shouldSkipAssetByLimit(lim - 1, lim)).toBe(false);
    }
  });
});

describe('保存値', () => {
  it('往復する(全選択肢)', () => {
    for (const p of SYNC_ASSET_LIMIT_PRESETS) expect(parseSyncAssetLimit(serializeSyncAssetLimit(p.value))).toBe(p.value);
    expect(serializeSyncAssetLimit(null)).toBe('none');
    expect(serializeSyncAssetLimit(5 * MB)).toBe(String(5 * MB));
    expect(serializeSyncAssetLimit(0)).toBe('0');
  });
  it('壊れた・知らない値は制限なし(黙って添付を落とす側へ倒さない)', () => {
    for (const raw of [null, undefined, '', 'abc', '-1', '1.5', '12345', '1e7', ' 0', '99999999999999999999']) {
      expect(parseSyncAssetLimit(raw as string | null | undefined), String(raw)).toBeNull();
    }
    // 知らない値は保存側でも書かない
    expect(serializeSyncAssetLimit(12345)).toBe('none');
  });
});

describe('直送パックの対象・言い方', () => {
  it('制限なしなら 5 MB 超、それ以外は上限そのもの', () => {
    expect(assetPackThreshold(null)).toBe(ASSET_PACK_DEFAULT_THRESHOLD);
    expect(ASSET_PACK_DEFAULT_THRESHOLD).toBe(5 * MB);
    expect(assetPackThreshold(MB)).toBe(MB);
    expect(assetPackThreshold(0)).toBe(0);
  });
  it('言い方', () => {
    expect(syncAssetLimitLabel(null)).toBe('制限なし');
    expect(syncAssetLimitLabel(0)).toBe('添付を入れない');
    expect(syncAssetLimitLabel(10 * MB)).toBe('10.0 MB まで');
  });
});
