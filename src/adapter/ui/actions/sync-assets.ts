/**
 * 🔴 **大型添付の直送パック(`*.pkc3-assets.zip`)の書き出しと取り込みの実行部**(#2152 段 3-案 A)。
 *
 * - **渡す側**: 設定「端末間の同期」の「大型添付をまとめて渡す」。ノートが参照している添付のうち、
 *   同期に含める添付の上限を超える物(上限が「制限なし」なら 5 MB 超)を 1 つの zip にまとめ、共有シート / ダウンロードで渡す。
 *   R2 などの保管先は通さない(容量を使わない)。
 * - **受け取る側**: 既存の「取り込む」入口(`import-pkc2.ts` が manifest.format で見分ける)。手元に無い添付だけを
 *   SHA-256 で照合して置く。**ノートの本文は 1 文字も書き換えない**(競合は起きない)。
 *
 * 判断(形・照合・スキップ)は `features/sync/asset-pack.ts` と `asset-limit.ts`。ここは配線。
 */
import { errorText } from '@features/error-text';
import type { ShareOutcome } from '@adapter/platform/share-file';
import type { ResultMap, StorageRequest } from '@adapter/platform/storage/protocol';
import { applyAssetPack, readAssetPack, writeAssetPack, ASSET_PACK_SUFFIX } from '@features/sync/asset-pack';
import { assetPackThreshold, type SyncAssetLimit } from '@features/sync/asset-limit';
import { formatSyncBytes } from '@features/sync/sync-visibility';
import type { DiffAssetMeta } from '@features/sync/diff-file';
import { safeName } from '@features/export/file-name';
import { dayStamp } from '@features/datetime/date-math';

type AssetOp = 'listAssetMetas' | 'scanAssetRefs' | 'putAssetMeta';

export interface SyncAssetsDeps {
  cid: string;
  title(): string;
  request<O extends AssetOp>(req: Extract<StorageRequest, { op: O }>): Promise<ResultMap[O]>;
  /** 飛んでいる書込が着地してから読む。 */
  settle(): Promise<void>;
  assetLimit(): SyncAssetLimit;
  getAssetBlob(key: string): Promise<Blob | null>;
  listStoredBlobKeys(): Promise<ReadonlySet<string>>;
  putBlob(key: string, blob: Blob): Promise<void>;
  sha256Hex(blob: Blob): Promise<string>;
  /** 共有シート(対応端末)/ ダウンロード。 */
  deliver(name: string, blob: Blob): Promise<ShareOutcome>;
  notify(message: string): void;
  /** 結果の一覧(取り込み時の注意の面へ)。 */
  report(title: string, lines: readonly string[]): void;
  reportProblem(message: string): void;
  /** 置いた添付を画面へ映す(開いているノートの再描画)。 */
  refreshAssets(keys: readonly string[]): void | Promise<void>;
  now?(): Date;
}

export const ASSET_PACK_REPORT_TITLE = '大型添付のパック';
export const ASSET_PACK_NONE_TEXT = '渡す大型添付はありません(ノートが参照している添付に、上限を超える物がありません)';
export const ASSET_PACK_SHARE_CANCELLED = '共有をやめました(添付のパックは渡していません。もう一度押すと作り直します)';

/** 🔴 **渡す対象の添付**(ノートが参照している、上限を超える物)。大きい順。 */
export async function assetPackTargets(deps: Pick<SyncAssetsDeps, 'cid' | 'request' | 'assetLimit'>): Promise<DiffAssetMeta[]> {
  const threshold = assetPackThreshold(deps.assetLimit());
  const metas = await deps.request({ op: 'listAssetMetas', cid: deps.cid });
  const big = metas.filter((m) => typeof m.size === 'number' && Number.isFinite(m.size) && m.size > threshold);
  if (big.length === 0) return [];
  // 🔴 ノートから参照されている物だけ(参照の判定は整理と同じ worker の `scanAssetRefs`)
  const { referenced } = await deps.request({ op: 'scanAssetRefs', cid: deps.cid, candidates: big.map((m) => m.key) });
  const keep = new Set(referenced);
  return big
    .filter((m) => keep.has(m.key))
    .map((m) => ({ key: m.key, mime: m.mime ?? 'application/octet-stream', size: m.size ?? 0, hash: m.hash }))
    .sort((a, b) => b.size - a.size || (a.key < b.key ? -1 : 1));
}

/** 「大型添付をまとめて渡す」。 */
export async function exportAssetPack(deps: SyncAssetsDeps): Promise<void> {
  try {
    deps.notify('大型添付をまとめています…');
    await deps.settle();
    const targets = await assetPackTargets(deps);
    if (targets.length === 0) return deps.notify(ASSET_PACK_NONE_TEXT);
    const out = await writeAssetPack({ exportedAt: (deps.now?.() ?? new Date()).toISOString(), assets: targets, getAssetBlob: (k) => deps.getAssetBlob(k) });
    if (out.counts.assets === 0) {
      deps.notify('');
      return deps.reportProblem(`添付の実体が見つからず、パックを作れませんでした(${out.missing.length} 件)`);
    }
    const name = `${safeName(deps.title() || 'pkc3')}-${dayStamp(deps.now?.() ?? new Date(), '')}${ASSET_PACK_SUFFIX}`;
    const how = await deps.deliver(name, out.blob);
    if (how === 'cancelled') return deps.notify(ASSET_PACK_SHARE_CANCELLED);
    const head = `大型添付をまとめて${how === 'shared' ? '共有しました' : '書き出しました'}(${out.counts.assets} 件、合計 ${formatSyncBytes(out.counts.bytes)})`;
    deps.notify(head);
    const lines = [head, '受け取る端末で「取り込む」からこのファイルを選ぶと、手元に無い添付だけを取り込みます(ノートの本文は変わりません)'];
    if (out.missing.length > 0) lines.push(`添付の実体が見つからず、入れられなかった物: ${out.missing.length} 件`);
    deps.report(ASSET_PACK_REPORT_TITLE, lines);
  } catch (e) {
    deps.notify('');
    deps.reportProblem(`大型添付をまとめられませんでした: ${errorText(e)}`);
  }
}

/** 取り込みの結果を文にする。 */
export function assetPackResultLines(name: string, r: { added: number; addedBytes: number; existing: number; bad: number; missing: number }): string[] {
  const lines = [`添付のパック「${name}」を取り込みました(追加 ${r.added} 件 ${formatSyncBytes(r.addedBytes)} / すでにあり ${r.existing} 件 / ハッシュ不一致 ${r.bad} 件)`];
  if (r.bad > 0) lines.push(`内容が添付の一覧(ハッシュ・大きさ)と合わず、取り込まなかった添付: ${r.bad} 件(ファイルが途中で切れたか、書き換えられた可能性があります)`);
  if (r.missing > 0) lines.push(`一覧にあるのに中身が入っていない・読めなかった添付: ${r.missing} 件`);
  lines.push('ノートの本文は変えていません');
  return lines;
}

/** 直送パックの取り込み。⚠ 呼ぶのは `import-pkc2.ts`(manifest.format が `pkc3-assets` のとき)。 */
export async function importAssetPack(deps: SyncAssetsDeps, file: Blob, name: string): Promise<{ ok: boolean; count: number }> {
  let wrote = 0;
  try {
    deps.notify('取り込み中…(添付のパックを読んでいます)');
    const pack = await readAssetPack(file);
    const stored = await deps.listStoredBlobKeys();
    let addedBytes = 0;
    const r = await applyAssetPack(pack, {
      stored,
      sha256Hex: (b) => deps.sha256Hex(b),
      put: async (meta, blob) => {
        await deps.putBlob(meta.key, blob);
        await deps.request({ op: 'putAssetMeta', cid: deps.cid, meta: { key: meta.key, mime: meta.mime, size: meta.size, hash: meta.hash } });
        addedBytes += meta.size;
        wrote++;
      },
    });
    if (r.added.length > 0) await deps.refreshAssets(r.added);
    const lines = assetPackResultLines(name, { added: r.added.length, addedBytes, existing: r.existing.length, bad: r.bad.length, missing: r.missing.length });
    deps.notify(lines[0] as string);
    deps.report(ASSET_PACK_REPORT_TITLE, lines);
    return { ok: true, count: r.added.length };
  } catch (e) {
    deps.notify('');
    deps.reportProblem(
      wrote === 0
        ? `「${name}」を取り込めませんでした(何も書き込んでいません): ${errorText(e)}`
        : `「${name}」の取り込みが途中で止まりました(添付 ${wrote} 件は置きました。ノートの本文は変えていません): ${errorText(e)}`,
    );
    return { ok: false, count: 0 };
  }
}
