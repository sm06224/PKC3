/**
 * 🔴 **同期の相手**(#2119 セクション C-1)── 端末間の同期の節の下。同期したことのある相手(AI ピアを含む)の一覧。
 *
 * - 相手ごとに、分かりやすい表示名(例: 「自分の iPhone」「Claude 作業用」)と「取り込む前に毎回確認する」を切り替えられる。
 *   AI ピア(差分ファイルが `peerKind: "ai"` と名乗った端末)は既定で確認する。
 * - **同期がオンのときだけ出す**。保存は `SyncPeerStore`(この端末だけ。`DB_SCHEMA_VERSION` は変えない)。
 * - 一覧は「差分を読んだ相手・対応づけてある相手」を取り込みのたびに憶えた物(`applySyncDiff` が記録する)。
 * ⚠ 名前は `textContent` で出す(HTML にしない)。判断(確認が要るか・呼び名)は `features/sync/sync-peers.ts`。
 */
import { effectivePeerKind, peerDisplayName, peerNeedsReview, PEER_NAME_MAX, serializePeerPrefs } from '@features/sync/sync-peers';
import type { SyncEnabledStore } from '../sync-enabled';
import type { SyncPeerStore } from '../sync-peers-store';
import { formatSyncBytes, type SyncRemoteFileStat } from '@features/sync/sync-visibility';
import type { SyncFolderViewSource } from '../sync-folder-view';
import { buildSettingsNote } from './note';
import type { SettingsSection } from './section';

export const SYNC_PEERS_LABEL = '同期の相手';
export const SYNC_PEER_REVIEW_LABEL = '取り込む前に毎回確認する';
export const SYNC_PEERS_EMPTY = 'まだ同期した相手はありません(差分を取り込むと、ここに並びます)';
export const SYNC_PEERS_NOTE =
  '確認する相手から届いた変更は、自動では反映せず、件数と対象のノートを見てから「取り込む」を押したときに反映します。AI ピア(AI が書いた差分)は最初から確認する設定です。';

/** 🔴 保管先で見えている相手のファイルの添え字(#2151)。例: `880 KB` / `880 KB・確認待ち`。見えていなければ `null`。 */
export function peerFileText(f: SyncRemoteFileStat | undefined): string | null {
  if (f === undefined) return null;
  return [formatSyncBytes(f.bytes), ...(f.encrypted ? ['暗号化'] : []), ...(f.pending ? ['確認待ち'] : [])].join('・');
}

export function createSyncPeersSection(region: HTMLElement, enabled: SyncEnabledStore, store: SyncPeerStore, source: SyncFolderViewSource | null = null): SettingsSection {
  let shown: string | null = null;
  /** 保管先で見えている相手のファイル(端末 id → 大きさ等)。`sync` のたびに読む。 */
  const files = (): Map<string, SyncRemoteFileStat> => new Map((source?.view()?.remoteFiles ?? []).map((f) => [f.device, f] as const));
  /** 組み直す合図(設定だけ ── 大きさは `paintSizes` がその場で書く。入力中の欄を同期の回ごとに作り直さない)。 */
  const keyOf = (): string => serializePeerPrefs(store.all());
  const paintSizes = (ul: HTMLElement): void => {
    const seen = files();
    for (const span of ul.querySelectorAll<HTMLElement>('[data-pkc-field="sync-peer-size"]')) {
      const dev = span.closest('[data-pkc-sync-peer]')?.getAttribute('data-pkc-sync-peer') ?? '';
      const t = peerFileText(seen.get(dev));
      const text = t === null ? '' : `(${t})`;
      if (span.hidden !== (t === null)) span.hidden = t === null;
      if (span.textContent !== text) span.textContent = text;
    }
  };
  /** 変えたらすぐ映す(設定の画面の `sync` は state が変わったときにしか呼ばれない)。 */
  const change = (ul: HTMLElement, dev: string, c: { name?: string; review?: boolean }): void => {
    store.update(dev, c);
    shown = keyOf();
    render(ul);
    paintSizes(ul);
  };

  const render = (ul: HTMLElement): void => {
    const prefs = store.all();
    const devices = Object.keys(prefs).sort((a, b) => (prefs[b]?.seenAt ?? '').localeCompare(prefs[a]?.seenAt ?? '') || a.localeCompare(b));
    ul.textContent = '';
    if (devices.length === 0) {
      const li = document.createElement('li');
      li.setAttribute('data-pkc-field', 'sync-peer-empty');
      li.textContent = SYNC_PEERS_EMPTY;
      ul.append(li);
      return;
    }
    for (const dev of devices) {
      const pref = prefs[dev];
      const li = document.createElement('li');
      li.setAttribute('data-pkc-sync-peer', dev);
      const name = document.createElement('span');
      name.setAttribute('data-pkc-field', 'sync-peer-name');
      const ai = effectivePeerKind(pref) === 'ai';
      name.textContent = peerDisplayName(dev, pref);
      if (ai) name.setAttribute('data-pkc-peer-kind', 'ai');
      const input = document.createElement('input');
      input.type = 'text';
      input.size = 14;
      input.maxLength = PEER_NAME_MAX;
      input.value = pref?.name ?? '';
      input.placeholder = '表示名';
      input.setAttribute('aria-label', `${peerDisplayName(dev, pref)}の表示名`);
      input.setAttribute('data-pkc-field', 'sync-peer-name-input');
      const save = document.createElement('button');
      save.type = 'button';
      save.setAttribute('data-pkc-field', 'sync-peer-rename');
      save.textContent = '名前を保存';
      save.title = '空にして保存すると、表示名を外します';
      save.addEventListener('click', () => change(ul, dev, { name: input.value }));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          change(ul, dev, { name: input.value });
        }
      });
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('data-pkc-field', 'sync-peer-review');
      box.checked = peerNeedsReview(pref);
      box.addEventListener('change', () => change(ul, dev, { review: box.checked }));
      label.append(box, document.createTextNode(` ${SYNC_PEER_REVIEW_LABEL}`));
      label.title = ai ? 'AI ピアは既定で確認します' : '自分の端末は、確認せずに自動で取り込むのが既定です';
      // 🔴 保管先で見えている相手のファイルの大きさ(#2151)── 分かるときだけ、さりげなく添える(字は `paintSizes`)
      const size = document.createElement('span');
      size.setAttribute('data-pkc-field', 'sync-peer-size');
      size.title = '保管先に置かれている、この相手のファイルの大きさ';
      size.hidden = true;
      li.append(name, ' ', size, ' ', input, ' ', save, ' ', label);
      ul.append(li);
    }
  };

  return {
    id: 'sync-peers',
    group: 'persist',
    build(): Node[] {
      const dt = document.createElement('dt');
      dt.setAttribute('data-pkc-field', 'sync-peers-term');
      dt.textContent = SYNC_PEERS_LABEL;
      const dd = document.createElement('dd');
      dd.setAttribute('data-pkc-region', 'settings-sync-peers');
      const ul = document.createElement('ul');
      ul.setAttribute('data-pkc-field', 'sync-peer-list');
      dd.append(ul, buildSettingsNote(SYNC_PEERS_NOTE));
      shown = null;
      return [dt, dd];
    },
    sync(): void {
      const dd = region.querySelector<HTMLElement>('[data-pkc-region="settings-sync-peers"]');
      const dt = region.querySelector<HTMLElement>('[data-pkc-field="sync-peers-term"]');
      if (dd === null) return;
      const on = enabled.enabled();
      if (dd.hidden !== !on) dd.hidden = !on;
      if (dt !== null && dt.hidden !== !on) dt.hidden = !on;
      if (!on) return;
      // 別のタブが書いた変更も映す(保存の字が変わったときだけ組み直す = 入力中の欄を壊さない)
      const ul = dd.querySelector<HTMLElement>('[data-pkc-field="sync-peer-list"]');
      if (ul === null) return;
      const now = keyOf();
      if (now !== shown) {
        shown = now;
        render(ul);
      }
      paintSizes(ul);
    },
  };
}
