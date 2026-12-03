/**
 * 🔴 **同期に含める添付の上限と、大型添付の直送**(#2152 段 1 + 段 3-案 A)── 端末間の同期の範囲の節のすぐ下。
 *
 * - **同期がオンのときだけ出す**(オフの間は見出しごと隠す)。
 * - 上限(プルダウン): 制限なし(既定)/ 10 MB / 5 MB / 1 MB / 添付を入れない。上限を超える添付は、差分に実体を入れず目録だけ運ぶ
 *   (ノートの参照は残る)。保存は端末ごと(`SyncAssetLimitStore`)。
 * - 「大型添付をまとめて渡す」: 上限を超える添付(上限が制限なしなら 5 MB 超)を 1 つのファイルにまとめ、共有シート / ダウンロードで渡す。
 *   保管先(R2 など)を通さない。受け取る端末は「取り込む」からそのファイルを選ぶ。
 * ⚠ 字は `textContent`。判断(選択肢・形)は `features/sync/asset-limit.ts`。
 */
import { ASSET_PACK_ACTION_LABEL, serializeSyncAssetLimit, SYNC_ASSET_LIMIT_LABEL, SYNC_ASSET_LIMIT_PRESETS } from '@features/sync/asset-limit';
import type { SyncEnabledStore } from '../sync-enabled';
import type { SyncAssetLimitStore } from '../sync-asset-limit';
import { buildSettingsNote } from './note';
import type { SettingsSection } from './section';

export const SYNC_ASSET_LIMIT_NOTE =
  '上限を超える添付は、同期のファイルに中身を入れず、名前と大きさだけを運びます(ノートの中の添付への参照はそのまま)。保管先の容量とスマホのメモリを節約できます。省いた添付は「' +
  ASSET_PACK_ACTION_LABEL +
  '」で 1 つのファイルにまとめ、AirDrop・共有・USB などで別の端末へ直接渡せます(保管先は使いません)。受け取った端末では「取り込む」からそのファイルを選ぶと、手元に無い添付だけが入ります。';

export function createSyncAssetLimitSection(region: HTMLElement, enabled: SyncEnabledStore, store: SyncAssetLimitStore): SettingsSection {
  return {
    id: 'sync-asset-limit',
    group: 'persist',
    build(): Node[] {
      const dt = document.createElement('dt');
      dt.setAttribute('data-pkc-field', 'sync-asset-limit-term');
      dt.textContent = SYNC_ASSET_LIMIT_LABEL;
      const dd = document.createElement('dd');
      dd.setAttribute('data-pkc-region', 'settings-sync-asset-limit');
      const select = document.createElement('select');
      select.setAttribute('data-pkc-action', 'set-sync-asset-limit');
      select.setAttribute('data-pkc-field', 'sync-asset-limit-select');
      select.setAttribute('aria-label', SYNC_ASSET_LIMIT_LABEL);
      select.title = '端末間の同期のファイルに、添付の中身をどの大きさまで入れるかです(この端末の設定)';
      for (const p of SYNC_ASSET_LIMIT_PRESETS) {
        const opt = document.createElement('option');
        opt.value = serializeSyncAssetLimit(p.value);
        opt.textContent = p.label;
        select.append(opt);
      }
      const pack = document.createElement('button');
      pack.type = 'button';
      pack.setAttribute('data-pkc-action', 'export-asset-pack');
      pack.textContent = ASSET_PACK_ACTION_LABEL;
      pack.title = 'ノートが参照している添付のうち、上限を超える物(上限が「制限なし」なら 5 MB を超える物)を 1 つのファイルにまとめて渡します';
      dd.append(select, pack, buildSettingsNote(SYNC_ASSET_LIMIT_NOTE));
      return [dt, dd];
    },
    sync(): void {
      const dd = region.querySelector<HTMLElement>('[data-pkc-region="settings-sync-asset-limit"]');
      const dt = region.querySelector<HTMLElement>('[data-pkc-field="sync-asset-limit-term"]');
      if (dd === null) return;
      // 🔴 同期がオフの間は見出しごと隠す
      const on = enabled.enabled();
      if (dd.hidden !== !on) dd.hidden = !on;
      if (dt !== null && dt.hidden !== !on) dt.hidden = !on;
      if (!on) return;
      const select = dd.querySelector<HTMLSelectElement>('[data-pkc-field="sync-asset-limit-select"]');
      const cur = serializeSyncAssetLimit(store.limit());
      if (select !== null && select.value !== cur) select.value = cur;
    },
  };
}
