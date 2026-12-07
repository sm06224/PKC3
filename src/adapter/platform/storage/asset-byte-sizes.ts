/**
 * 🔴 **添付の大きさの控え**(#2186 ③)── 添付の鍵 → bytes の数。主スレッドが**すでに手にした数だけ**を控える。
 *
 * - 控えるのは、添付を格納した(`AssetBlobStore.put` の `blob.size`)・取り出した(`get` の `blob.size`)・
 *   ノート内データフローが評価のために読んだ(`byteLength`)ときの数だけ。⚠ ここから IDB / Blob を取りに行かない
 *   (Blob の中身を 1 バイトも読まない・定常コスト 0)。
 * - 読むのは事前予告(`forecastDataflowEngine` / `forecastDuckDbViews` の `assetBytes`)だけ。分からない鍵は
 *   `undefined`(予告を出さない側 ── 評価の答えで分かる)。
 * - 🔑 鍵は内容の hash から作るので、同じ鍵なら同じ大きさ(コンテナをまたいでも取り違えない)。
 * - ⚠ 上限つき(古い順に捨てる)── 育ち続けない。
 */

/** 控える数の上限。 */
export const ASSET_BYTE_SIZES_MAX = 4096;

const sizes = new Map<string, number>();

/** 手にした大きさを控える。壊れた数は控えない。 */
export function rememberAssetByteSize(assetKey: string, bytes: number): void {
  if (assetKey === '' || !Number.isFinite(bytes) || bytes < 0) return;
  sizes.delete(assetKey);
  sizes.set(assetKey, bytes);
  while (sizes.size > ASSET_BYTE_SIZES_MAX) {
    const oldest = sizes.keys().next().value;
    if (oldest === undefined) break;
    sizes.delete(oldest);
  }
}

/** 消した添付の控えを捨てる。 */
export function forgetAssetByteSize(assetKey: string): void {
  sizes.delete(assetKey);
}

/** 控えた大きさ(分からなければ `undefined`)── `DataflowAssetBytes` の形。 */
export function knownAssetByteSize(assetKey: string): number | undefined {
  return sizes.get(assetKey);
}

/** test 用: 控えを空にする。 */
export function clearAssetByteSizes(): void {
  sizes.clear();
}
