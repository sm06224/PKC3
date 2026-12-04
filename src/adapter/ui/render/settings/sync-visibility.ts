/**
 * 🔴 **保管先のサイズと内訳・直近の同期の記録**(#2151)── 同期フォルダ / S3 互換 / WebDAV の各節の状態の行のすぐ下に置く。
 *
 * - 接続している節にだけ出す(使っていない節では畳む)。
 * - 記録は `<details>`(初期は閉じる ── 縦幅を取らない)。新しい順に最大 20 件。
 * - ⚠ 字は `textContent` で入れる(HTML にしない)。判断(整形・上限)は `features/sync/sync-visibility.ts`。
 * - ⚠ 開いている `<details>` を作り直さない(押して開いた物が描画のたびに閉じない)── 中の一覧だけを、変わったときに組み直す。
 */
import type { SyncFolderView } from '@adapter/platform/sync-folder';
import { formatSyncBreakdown, formatSyncHistoryLine } from '@features/sync/sync-visibility';

export const SYNC_VISIBILITY_REGION = 'sync-visibility';
export const SYNC_HISTORY_SUMMARY = '直近の同期';
export const SYNC_HISTORY_EMPTY = 'まだ記録はありません(同期すると、ここに並びます)';

/** `region` = 欄の名前(AI ピア連携は `sync-ai-visibility`。#2160 段 2)。 */
export function buildSyncVisibilityPanel(region: string = SYNC_VISIBILITY_REGION): HTMLElement {
  const box = document.createElement('div');
  box.setAttribute('data-pkc-region', region);
  box.hidden = true;
  const breakdown = document.createElement('p');
  breakdown.setAttribute('data-pkc-field', 'sync-breakdown');
  const details = document.createElement('details');
  details.setAttribute('data-pkc-field', 'sync-history');
  const summary = document.createElement('summary');
  summary.setAttribute('data-pkc-field', 'sync-history-summary');
  summary.textContent = SYNC_HISTORY_SUMMARY;
  const list = document.createElement('ol');
  list.setAttribute('data-pkc-field', 'sync-history-list');
  details.append(summary, list);
  box.append(breakdown, details);
  return box;
}

/** 接続している節のときだけ、サイズ・内訳と記録を書く。 */
export function syncVisibilityPanel(box: HTMLElement, v: SyncFolderView | null, connected: boolean): void {
  const show = connected && v !== null;
  if (box.hidden !== !show) box.hidden = !show;
  if (!show) return;
  const breakdown = box.querySelector<HTMLElement>('[data-pkc-field="sync-breakdown"]');
  if (breakdown !== null) {
    const text = formatSyncBreakdown(v.ownStats, v.remoteFiles, v.totalBytes, v.ownBytes, v.awaitingAssets ?? null, v.sharedBlobs ?? null) ?? '保管先のサイズは、次の同期のあとに出ます';
    if (breakdown.textContent !== text) breakdown.textContent = text;
  }
  const summary = box.querySelector<HTMLElement>('[data-pkc-field="sync-history-summary"]');
  const label = `${SYNC_HISTORY_SUMMARY}(${String(v.history.length)} 件)`;
  if (summary !== null && summary.textContent !== label) summary.textContent = label;
  const list = box.querySelector<HTMLElement>('[data-pkc-field="sync-history-list"]');
  if (list === null) return;
  const lines = v.history.length === 0 ? [SYNC_HISTORY_EMPTY] : v.history.map(formatSyncHistoryLine);
  const key = lines.join('\n');
  if (list.getAttribute('data-pkc-shown') === key) return;
  list.setAttribute('data-pkc-shown', key);
  list.replaceChildren(
    ...lines.map((t, i) => {
      const li = document.createElement('li');
      if (v.history.length === 0) li.setAttribute('data-pkc-field', 'sync-history-empty');
      else if (!v.history[i]!.ok) li.setAttribute('data-pkc-state', 'caution');
      li.textContent = t;
      return li;
    }),
  );
}
