/** @vitest-environment happy-dom */
/**
 * 設定の「WebDAV の保管先」の節(#2146 段 2)。
 * - 欄: 接続先 URL(URL の入力)・ユーザー名・パスワード(type=password)、どれも iPhone の自動補正を止める
 * - 「接続の確認」「接続する」「切断する」「他の端末へ設定を渡す…」「他の端末から引き継ぐ…」が在り、押すと受け手に届く(dead click でない)
 * - 🔴 パスワードの欄は接続できたら空にする / 接続できなければ残す / 接続中は URL(秘密でない物)だけを欄に戻す
 * - 🔴 S3 の節と取り違えない(押し所・結果の字はそれぞれの節に閉じる)
 * - 📌 `file://` では止まる / CORS の案内にいまの画面の場所が入る
 */
import { describe, expect, it, vi } from 'vitest';
import { createSyncWebDavSection, SYNC_WEBDAV_DISCONNECT_LABEL, SYNC_WEBDAV_LABEL } from '../../src/adapter/ui/render/settings/sync-webdav';
import { createSyncS3Section, SYNC_SETUP_GIVE_LABEL, SYNC_SETUP_TAKE_LABEL } from '../../src/adapter/ui/render/settings/sync-s3';
import { SyncFolderViewSource } from '../../src/adapter/ui/render/sync-folder-view';
import { SyncEnabledStore } from '../../src/adapter/ui/render/sync-enabled';
import { SYNC_REMOTE_HTTPS_ONLY, type SyncFolderView, type SyncWebDavForm } from '../../src/adapter/platform/sync-folder';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import type { Dispatcher } from '../../src/adapter/state/dispatcher';
import { initialState } from '../../src/adapter/state/app-state';

const URL_ = 'https://nas.example.com/webdav/pkc3/';
const view = (over: Partial<SyncFolderView>): SyncFolderView => ({
  version: 1,
  phase: 'none',
  folderName: null,
  kind: null,
  folderSupported: false,
  remoteUnavailable: null,
  remoteConfig: null,
  minutes: 5,
  lastAt: null,
  lastText: null,
  message: null,
  pending: 0,
  persist: true,
  ownStats: null,
  ownBytes: null,
  remoteFiles: [],
  totalBytes: null,
  history: [],
  e2e: { available: true, on: false, open: false, stored: false, ask: false, keyring: 'unknown', refused: [] },
  ...over,
});

function setup(opts: { v?: Partial<SyncFolderView>; on?: boolean; withS3?: boolean } = {}) {
  const region = document.createElement('div');
  document.body.replaceChildren(region);
  const source = new SyncFolderViewSource();
  let v = view(opts.v ?? {});
  source.attach(() => v);
  const store = new SyncEnabledStore(null);
  store.setEnabled(opts.on ?? true);
  const env = { origin: () => 'https://pkc.example.net', hostname: () => 'pkc.example.net' };
  const sections = [createSyncWebDavSection(region, source, store, env), ...(opts.withS3 === true ? [createSyncS3Section(region, source, store, env)] : [])];
  const dl = document.createElement('dl');
  for (const s of sections) dl.append(...(s.build() as Node[]));
  region.append(dl);
  for (const s of sections) s.sync(initialState);
  const dd = () => region.querySelector<HTMLElement>('[data-pkc-region="settings-sync-webdav"]')!;
  const q = <T extends HTMLElement>(sel: string) => dd().querySelector<T>(sel);
  const btn = (a: string) => q<HTMLButtonElement>(`[data-pkc-action="${a}"]`)!;
  const field = (f: string) => q<HTMLInputElement>(`[data-pkc-field="sync-webdav-${f}"]`)!;
  const status = () => q('[data-pkc-field="sync-webdav-status"]')!.textContent ?? '';
  const resync = (over: Partial<SyncFolderView>) => {
    v = view(over);
    for (const s of sections) s.sync(initialState);
  };
  return { region, btn, field, status, resync, q };
}

describe('設定: WebDAV の保管先(#2146 段 2)', () => {
  it('見出し・欄の種類・iPhone の自動補正を止める(URL は URL の入力 / パスワードは password)', () => {
    const s = setup();
    expect(s.region.querySelector('dt')!.textContent).toBe(SYNC_WEBDAV_LABEL);
    expect(s.field('url').inputMode).toBe('url');
    expect(s.field('url').autocomplete).toBe('url');
    expect(s.field('username').autocomplete).toBe('username');
    expect(s.field('password').autocomplete).toBe('current-password');
    expect(s.field('password').type).toBe('password');
    for (const f of ['url', 'username', 'password']) {
      expect(s.field(f).getAttribute('autocapitalize'), f).toBe('off');
      expect(s.field(f).getAttribute('autocorrect'), f).toBe('off');
      expect(s.field(f).getAttribute('spellcheck'), f).toBe('false');
    }
    // 暗号化の欄(既定オン)を同じ節に持つ
    const e2e = s.q<HTMLElement>('[data-pkc-region="sync-e2e"]')!;
    expect(e2e.getAttribute('data-pkc-e2e-kind')).toBe('webdav');
    expect(s.q<HTMLInputElement>('[data-pkc-field="sync-e2e-on"]')!.checked, '既定で暗号化').toBe(true);
    expect(s.q('[data-pkc-field="sync-e2e-status"]')!.textContent).toContain('接続すると、暗号化して同期します');
    expect(s.btn('give-sync-setup').textContent).toBe(SYNC_SETUP_GIVE_LABEL);
    expect(s.btn('take-sync-setup').textContent).toBe(SYNC_SETUP_TAKE_LABEL);
  });

  it('🔴 CORS の案内にいまの画面の場所・PROPFIND・ETag が入る', () => {
    const t = setup().q('[data-pkc-field="sync-webdav-cors"]')!.textContent ?? '';
    expect(t).toContain('Access-Control-Allow-Origin: https://pkc.example.net');
    expect(t).toContain('PROPFIND');
    expect(t).toContain('Access-Control-Expose-Headers: ETag');
  });

  it('接続していない / 接続している / 別の保管先を使っている で、出すボタンと字が変わる', () => {
    const s = setup();
    expect(s.status()).toBe('使っていません');
    expect(s.btn('disconnect-sync-webdav').hidden).toBe(true);
    expect(s.btn('sync-folder-now').hidden).toBe(true);
    expect(s.btn('give-sync-setup').hidden, '接続していない端末は渡せない').toBe(true);
    expect(s.btn('take-sync-setup').disabled).toBe(false);
    s.resync({ kind: 'webdav', phase: 'idle', folderName: 'nas.example.com/webdav/pkc3', lastAt: '09:30', lastText: '取り込み 2 件', remoteConfig: { kind: 'webdav', url: URL_ } });
    expect(s.status()).toBe('「nas.example.com/webdav/pkc3」: 最終同期 09:30(取り込み 2 件)');
    expect(s.btn('disconnect-sync-webdav').hidden).toBe(false);
    expect(s.btn('disconnect-sync-webdav').textContent).toBe(SYNC_WEBDAV_DISCONNECT_LABEL);
    expect(s.btn('sync-folder-now').hidden).toBe(false);
    expect(s.btn('connect-sync-webdav').textContent).toBe('接続し直す');
    expect(s.btn('give-sync-setup').hidden).toBe(false);
    expect(s.field('url').value, 'URL(秘密でない物)を欄に戻す').toBe(URL_);
    expect(s.field('password').value, 'パスワードは欄に戻さない').toBe('');
    s.resync({ kind: 's3', phase: 'idle', folderName: 'b/pkc3', remoteConfig: { kind: 's3', endpoint: 'https://r2.example', bucket: 'b', region: 'auto', prefix: 'pkc3/' } });
    expect(s.status()).toContain('S3 互換の保管先と同期しています');
    expect(s.btn('give-sync-setup').hidden, 'S3 に接続中は WebDAV の節からは渡さない').toBe(true);
    s.resync({ kind: 'folder', phase: 'idle', folderName: 'クラウド' });
    expect(s.status()).toContain('同期フォルダと同期しています');
  });

  it('📌 file:// では欄とボタンが止まり理由を言う / 設定がオフでも止まる(引き継ぐは押せる)', () => {
    const s = setup({ v: { remoteUnavailable: SYNC_REMOTE_HTTPS_ONLY } });
    expect(s.status()).toBe(SYNC_REMOTE_HTTPS_ONLY);
    for (const f of ['url', 'username', 'password']) expect(s.field(f).disabled, f).toBe(true);
    expect(s.btn('connect-sync-webdav').disabled).toBe(true);
    expect(s.btn('take-sync-setup').disabled).toBe(true);
    s.resync({});
    expect(s.field('url').disabled, '対照群: 使えるときは入れられる').toBe(false);
    const off = setup({ on: false });
    expect(off.btn('connect-sync-webdav').disabled).toBe(true);
    expect(off.btn('take-sync-setup').disabled).toBe(false);
  });

  it('🔴 押すと受け手に届く(欄の字を渡す)/ 接続できたらパスワードの欄を空にし、できなければ残す / S3 の節の結果の欄を触らない', async () => {
    const s = setup({ withS3: true });
    const testRemote = vi.fn(async () => ({ ok: true, text: '保管先に接続できました' }));
    let ok = false;
    const connectRemote = vi.fn(async () => ok);
    const stop = vi.fn();
    const copyText = vi.fn();
    bindActions(s.region, { dispatch: vi.fn(), getState: () => initialState } as unknown as Dispatcher, {
      syncFolder: { pick: vi.fn(), syncNow: vi.fn(), reconnect: vi.fn(), stop, setMinutes: vi.fn(), allowPersist: vi.fn(), testRemote, connectRemote },
      copyText,
    });
    s.field('url').value = URL_;
    s.field('username').value = '山田';
    s.field('password').value = 'パス 1';
    s.btn('test-sync-webdav').click();
    const want: SyncWebDavForm = { kind: 'webdav', url: URL_, username: '山田', password: 'パス 1', encrypt: true };
    expect(testRemote).toHaveBeenCalledWith(want);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.q('[data-pkc-field="sync-webdav-result"]')!.textContent).toBe('保管先に接続できました');
    expect(s.region.querySelector('[data-pkc-field="sync-s3-result"]')!.textContent, 'S3 の節の結果は触らない').toBe('');
    s.btn('connect-sync-webdav').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(connectRemote).toHaveBeenCalledWith(want);
    expect(s.field('password').value, '接続できなければ残す').toBe('パス 1');
    ok = true;
    // 暗号化をオフにして接続(接続の前の選び方を運ぶ)
    s.q<HTMLInputElement>('[data-pkc-field="sync-e2e-on"]')!.checked = false;
    s.btn('connect-sync-webdav').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(connectRemote).toHaveBeenLastCalledWith({ ...want, encrypt: false });
    expect(s.field('password').value, '接続できたら空にする').toBe('');
    expect([s.field('url').value, s.field('username').value]).toEqual([URL_, '山田']);
    s.resync({ kind: 'webdav', phase: 'idle', folderName: 'nas', remoteConfig: { kind: 'webdav', url: URL_ } });
    s.btn('disconnect-sync-webdav').click();
    expect(stop).toHaveBeenCalledTimes(1);
    s.btn('copy-sync-webdav-cors').click();
    expect(copyText).toHaveBeenCalledWith(expect.stringContaining('PROPFIND'), 'CORS の設定をコピーしました');
  });
});
