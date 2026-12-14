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
 * - 🔴 **起動・再読込の控え**(#2197 ①)── コンテナを開いたとき、登録の大きさ(`listAssetMetas` の `size`。
 *   SQLite の行だけで Blob は読まない)を別の控えに丸ごと入れ替えて置く。再読込のあとでも、まだ開いていない
 *   大きい CSV / TSV の予告が出る。⚠ 入れ替えなので、いま開いているコンテナの添付の数より育たない。
 *   手にした数(上の控え)のほうを先に見る。
 */

/** 控える数の上限。 */
export const ASSET_BYTE_SIZES_MAX = 4096;

const sizes = new Map<string, number>();
/** 起動・再読込のときに登録の大きさから入れ替えて置く控え(#2197 ①)。 */
let seeded = new Map<string, number>();

/** 登録の大きさを丸ごと入れ替えて控える(#2197 ①)。`size` が無い行・壊れた数は控えない。 */
export function seedAssetByteSizes(rows: Iterable<{ readonly key: string; readonly size: number | null }>): void {
  const next = new Map<string, number>();
  for (const r of rows) {
    if (r.key === '' || r.size === null || !Number.isFinite(r.size) || r.size < 0) continue;
    next.set(r.key, r.size);
  }
  seeded = next;
}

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
  seeded.delete(assetKey);
}

/** 控えた大きさ(分からなければ `undefined`)── `DataflowAssetBytes` の形。 */
export function knownAssetByteSize(assetKey: string): number | undefined {
  return sizes.get(assetKey) ?? seeded.get(assetKey);
}

/** test 用: 控えを空にする。 */
export function clearAssetByteSizes(): void {
  sizes.clear();
  seeded = new Map();
}
