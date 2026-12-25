/** @vitest-environment happy-dom */
/**
 * 🔴 **設定の同期の節に出す「保管先のサイズ・内訳」と「直近の同期」**(#2151)と、同期の相手の行のファイルの大きさ、
 * メッセージの「いまの状態」の「今すぐ同期」「同期の詳細」の出し入れ。
 * - 接続している節にだけ出る(対照群: 使っていない節・オフ)
 * - 記録は `<details>`(初期は閉じる)・新しい順・失敗の行は注意の印
 * - 開いた `<details>` は描画し直しても閉じない
 * - 字は `textContent`(HTML を混ぜても要素にならない)
 * - 相手の行に大きさ・確認待ち(入力中の欄を作り直さない)
 */
import { describe, expect, it } from 'vitest';
import { createSyncS3Section } from '../../src/adapter/ui/render/settings/sync-s3';
import { createSyncWebDavSection } from '../../src/adapter/ui/render/settings/sync-webdav';
import { createSyncFolderSection } from '../../src/adapter/ui/render/settings/sync-folder';
import { createSyncPeersSection, peerFileText } from '../../src/adapter/ui/render/settings/sync-peers';
import { SyncFolderViewSource } from '../../src/adapter/ui/render/sync-folder-view';
import { SyncEnabledStore } from '../../src/adapter/ui/render/sync-enabled';
import { SyncPeerStore } from '../../src/adapter/ui/render/sync-peers-store';
import { paintStatusSyncQuick } from '../../src/adapter/ui/render/status-open';
import type { SyncFolderView } from '../../src/adapter/platform/sync-folder';
import type { SettingsSection } from '../../src/adapter/ui/render/settings/section';
import { initialState } from '../../src/adapter/state/app-state';
import { SYNC_HISTORY_EMPTY } from '../../src/adapter/ui/render/settings/sync-visibility';

const view = (over: Partial<SyncFolderView>): SyncFolderView => ({
  version: 1,
  phase: 'idle',
  folderName: 'my-notes/pkc3',
  kind: 's3',
  folderSupported: true,
  remoteUnavailable: null,
  remoteConfig: null,
  minutes: 5,
  lastAt: '09:14',
  lastText: '取り込み 0 件',
  message: null,
  pending: 0,
  persist: true,
  ownStats: { bytes: 920 * 1024, notes: 42, assets: 3, assetBytes: 860 * 1024, complete: false, encrypted: true, selective: false },
  ownBytes: 920 * 1024,
  remoteFiles: [{ device: '0123456789abcdef', bytes: 880 * 1024, encrypted: true, pending: true }],
  totalBytes: 1.8 * 1024 * 1024,
  history: [
    { at: new Date(2026, 11, 2, 9, 14).toISOString(), kind: 's3', manual: true, ok: true, imported: 3, conflicts: 0, pending: 0, wroteBytes: 2048 },
    { at: new Date(2026, 11, 2, 9, 0).toISOString(), kind: 's3', manual: false, ok: false, imported: 0, conflicts: 0, pending: 0, wroteBytes: null, note: '<b>同期に失敗しました</b>' },
  ],
  e2e: { available: true, on: true, open: true, stored: true, ask: false, keyring: 'present', refused: [] },
  ...over,
});

function mount(make: (region: HTMLElement, source: SyncFolderViewSource, en: SyncEnabledStore) => SettingsSection, v0: SyncFolderView, on = true) {
  const region = document.createElement('div');
  document.body.replaceChildren(region);
  const source = new SyncFolderViewSource();
  let v = v0;
  source.attach(() => v);
  const en = new SyncEnabledStore(null);
  en.setEnabled(on);
  const section = make(region, source, en);
  const dl = document.createElement('dl');
  dl.append(...(section.build() as Node[]));
  region.append(dl);
  section.sync(initialState);
  return {
    region,
    panel: () => region.querySelector<HTMLElement>('[data-pkc-region="sync-visibility"]')!,
    resync: (next: SyncFolderView) => {
      v = next;
      section.sync(initialState);
    },
  };
}

describe('保管先のサイズ・内訳と直近の同期(#2151)', () => {
  it('🔴 接続している S3 の節に、内訳の 1 行と閉じた記録(新しい順・失敗は注意)を出す', () => {
    const m = mount((r, s, e) => createSyncS3Section(r, s, e, { origin: () => 'https://n.example.org', hostname: () => 'n.example.org' }), view({}));
    const p = m.panel();
    expect(p.hidden).toBe(false);
    expect(p.querySelector('[data-pkc-field="sync-breakdown"]')!.textContent).toBe(
      '保管先の合計 1.8 MB(この端末 920.0 KB: ノート 42 件・添付のファイル 3 件 860.0 KB(差分・暗号化) / 相手 1 台 880.0 KB(確認待ち 1 台))',
    );
    const details = p.querySelector<HTMLDetailsElement>('details[data-pkc-field="sync-history"]')!;
    expect(details.open, '初期は閉じる(縦幅を取らない)').toBe(false);
    expect(details.querySelector('summary')!.textContent).toBe('直近の同期(2 件)');
    const items = [...details.querySelectorAll('li')];
    expect(items.map((li) => li.textContent)).toEqual(['12-02 09:14 手動 S3 互換: 取り込み 3 件 / 書き出し 2.0 KB', '12-02 09:00 自動 S3 互換: 失敗(<b>同期に失敗しました</b>)']);
    expect(items[1]!.getAttribute('data-pkc-state')).toBe('caution');
    expect(details.querySelector('b'), '字は HTML にしない').toBeNull();
    // 状態の行のすぐ下に在る
    expect(p.previousElementSibling?.getAttribute('data-pkc-field')).toBe('sync-s3-status');
    // 開いた記録は描画し直しても閉じない / 増えたら組み直す
    details.open = true;
    m.resync(view({ history: [{ at: new Date(2026, 11, 2, 9, 20).toISOString(), kind: 's3', manual: false, ok: true, imported: 1, conflicts: 0, pending: 0, wroteBytes: null }, ...view({}).history] }));
    expect(p.querySelector<HTMLDetailsElement>('details')!.open).toBe(true);
    expect(p.querySelectorAll('li').length).toBe(3);
    // 記録が無いとき
    m.resync(view({ history: [], ownStats: null, ownBytes: null, remoteFiles: [], totalBytes: null }));
    expect(p.querySelector('li')!.textContent).toBe(SYNC_HISTORY_EMPTY);
    expect(p.querySelector('[data-pkc-field="sync-breakdown"]')!.textContent).toBe('保管先のサイズは、次の同期のあとに出ます');
  });

  it('対照群: 使っていない節・同期がオフのときは出さない / WebDAV・同期フォルダの節も同じ', () => {
    const s3 = (r: HTMLElement, s: SyncFolderViewSource, e: SyncEnabledStore) => createSyncS3Section(r, s, e, { origin: () => 'https://n', hostname: () => 'n' });
    expect(mount(s3, view({ kind: 'webdav' })).panel().hidden).toBe(true);
    expect(mount(s3, view({}), false).panel().hidden).toBe(true);
    const dav = (r: HTMLElement, s: SyncFolderViewSource, e: SyncEnabledStore) => createSyncWebDavSection(r, s, e, { origin: () => 'https://n', hostname: () => 'n' });
    expect(mount(dav, view({ kind: 'webdav' })).panel().hidden).toBe(false);
    expect(mount(dav, view({ kind: 's3' })).panel().hidden).toBe(true);
    const folder = createSyncFolderSection;
    expect(mount(folder, view({ kind: 'folder', folderName: 'クラウド' })).panel().hidden).toBe(false);
    expect(mount(folder, view({ kind: 's3' })).panel().hidden).toBe(true);
  });
});

describe('同期の相手の行のファイルの大きさ(#2151)', () => {
  it('🔴 見えている相手には大きさ・暗号化・確認待ちを添える / 見えていない相手には出さない / 入力中の欄を作り直さない', () => {
    const region = document.createElement('div');
    document.body.replaceChildren(region);
    const en = new SyncEnabledStore(null);
    en.setEnabled(true);
    const store = new SyncPeerStore(null);
    store.noteSeen('0123456789abcdef', { at: '2026-12-02T00:00:00.000Z' });
    store.noteSeen('fedcba9876543210', { at: '2026-12-01T00:00:00.000Z' });
    const source = new SyncFolderViewSource();
    let v = view({});
    source.attach(() => v);
    const section = createSyncPeersSection(region, en, store, source);
    const dl = document.createElement('dl');
    dl.append(...(section.build() as Node[]));
    region.append(dl);
    section.sync(initialState);
    const size = (dev: string) => region.querySelector<HTMLElement>(`[data-pkc-sync-peer="${dev}"] [data-pkc-field="sync-peer-size"]`)!;
    expect(size('0123456789abcdef').hidden).toBe(false);
    expect(size('0123456789abcdef').textContent).toBe('(880.0 KB・暗号化・確認待ち)');
    expect(size('fedcba9876543210').hidden, '見えていない相手').toBe(true);
    // 入力中の欄を、同期の回(大きさが変わった)で作り直さない
    const input = region.querySelector<HTMLInputElement>('[data-pkc-sync-peer="0123456789abcdef"] [data-pkc-field="sync-peer-name-input"]')!;
    input.value = '打ちかけ';
    v = view({ remoteFiles: [{ device: '0123456789abcdef', bytes: 2048, encrypted: false, pending: false }] });
    section.sync(initialState);
    expect(size('0123456789abcdef').textContent).toBe('(2.0 KB)');
    expect(region.querySelector('[data-pkc-sync-peer="0123456789abcdef"] [data-pkc-field="sync-peer-name-input"]')).toBe(input);
    expect(input.value).toBe('打ちかけ');
    expect(peerFileText(undefined)).toBeNull();
  });
});

describe('メッセージの「いまの状態」の即応の入口(#2151)', () => {
  it('接続している間だけ出す / 同期中は「今すぐ同期」を押せない', () => {
    const now = document.createElement('button');
    const detail = document.createElement('button');
    paintStatusSyncQuick(now, detail, { available: false, running: false });
    expect([now.hidden, detail.hidden]).toEqual([true, true]);
    paintStatusSyncQuick(now, detail, { available: true, running: false });
    expect([now.hidden, detail.hidden, now.disabled]).toEqual([false, false, false]);
    paintStatusSyncQuick(now, detail, { available: true, running: true });
    expect([now.hidden, now.disabled]).toEqual([false, true]);
  });
});
