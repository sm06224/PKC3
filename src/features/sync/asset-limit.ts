/**
 * 🔴 **同期に含める添付の上限**(#2152 段 1)── 端末間の同期の差分ファイルに、添付の実体をどの大きさまで入れるか。
 *
 * - 上限を超える添付は**実体を入れず目録(`DiffAssetMeta` の `omitted: 'size-limit'`)だけ運ぶ**。ノート本文の `asset:<key>` は
 *   そのまま(参照を壊さない)。受け手は「サイズ上限により省かれた添付」として案内し、実体は直送パック(`asset-pack.ts`)で渡す。
 * - 既定は **制限なし(`null`)** ── 既存の user・既存のテストの動きを変えない。
 * - ⚠ **端末ごとの設定**(`pkc3.sync-asset-limit`。設定ファイルでは移さない = `SKIPPED_KEYS`)── 端末ごとに回線・容量の事情が違う。
 * - ⚠ flag ではない(正規設定。flags の 15 枠は使わない)。
 *
 * ⚠ pure module。保存は adapter の `SyncAssetLimitStore`。
 */
import { formatSyncBytes } from './sync-visibility';

/** 端末ローカルの保存キー(localStorage)。 */
export const SYNC_ASSET_LIMIT_KEY = 'pkc3.sync-asset-limit';

const MB = 1024 * 1024;

/** 上限の値。`null` = 制限なし / `0` = 添付を入れない(本文のみ)/ 正の数 = その大きさ(バイト)まで。 */
export type SyncAssetLimit = number | null;

/** 選択肢(並びが画面の並び)。 */
export const SYNC_ASSET_LIMIT_PRESETS: ReadonlyArray<{ readonly value: SyncAssetLimit; readonly label: string }> = [
  { value: null, label: '制限なし(既定)' },
  { value: 10 * MB, label: '10 MB まで' },
  { value: 5 * MB, label: '5 MB まで' },
  { value: 1 * MB, label: '1 MB まで' },
  { value: 0, label: '添付を入れない(本文のみ)' },
];

/** 設定画面の項目の名前。 */
export const SYNC_ASSET_LIMIT_LABEL = '同期に含める添付の上限';

/** 直送パックを作るボタンの名前(設定画面と、案内の文が同じ字を使う)。 */
export const ASSET_PACK_ACTION_LABEL = '大型添付をまとめて渡す';

/** 「大型添付をまとめて渡す」の対象にする大きさ(上限が「制限なし」のとき)。 */
export const ASSET_PACK_DEFAULT_THRESHOLD = 5 * MB;

const isPreset = (v: SyncAssetLimit): boolean => SYNC_ASSET_LIMIT_PRESETS.some((p) => p.value === v);

/**
 * 保存値を読む。⚠ 壊れた・知らない値は **制限なし(`null`)** に倒す(黙って添付を落とす側へ倒さない)。
 * 保存は `'none'` = 制限なし / 整数の字 = バイト数。
 */
export function parseSyncAssetLimit(raw: string | null | undefined): SyncAssetLimit {
  if (typeof raw !== 'string' || raw === '' || raw === 'none') return null;
  if (!/^\d+$/u.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) return null;
  return isPreset(n) ? n : null;
}

export function serializeSyncAssetLimit(limit: SyncAssetLimit): string {
  return limit === null || !isPreset(limit) ? 'none' : String(limit);
}

/** 🔴 **この添付を上限で省くか**(判定はここ 1 か所)。`null` = 常に入れる / `0` = 常に省く / それ以外は `size > limit`。 */
export function shouldSkipAssetByLimit(size: number, limit: SyncAssetLimit): boolean {
  if (limit === null) return false;
  if (limit === 0) return true;
  return size > limit;
}

/** 「大型添付をまとめて渡す」の対象の大きさ(これを超える添付)。上限が「制限なし」なら 5 MB 超、「入れない」なら全部。 */
export function assetPackThreshold(limit: SyncAssetLimit): number {
  return limit === null ? ASSET_PACK_DEFAULT_THRESHOLD : limit;
}

/** 上限の言い方(結果の一覧・説明)。 */
export function syncAssetLimitLabel(limit: SyncAssetLimit): string {
  if (limit === null) return '制限なし';
  if (limit === 0) return '添付を入れない';
  return `${formatSyncBytes(limit)} まで`;
}
