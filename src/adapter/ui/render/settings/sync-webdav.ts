/**
 * 🔴 **WebDAV の保管先**(#2146 段 2)── 同期フォルダの節と S3 互換の保管先の節の間。
 *
 * Nextcloud・自宅の NAS など、WebDAV のフォルダを同期の保管先にする(S3 / R2 の契約が要らない)。回の中身は S3 と同じ
 * (暗号化は既定オン・選んで同期・競合の保持・iPhone の復帰時の同期)。
 * - 🔴 パスワードの欄は押したときに読み、接続できたら空にする(画面にも設定にも残さない)。欄の字は設定の保存(`settings`)に入れない。
 * - 🔴 URL は https:// だけ(`webdavConfigProblem`)。URL にユーザー名・パスワードを入れさせない。
 * - いまの画面の場所を埋めた CORS の設定の案内と、「他の端末へ設定を渡す…」「他の端末から引き継ぐ…」(S3 と同じ押し所)。
 * - 📌 `file://` では選べない / 設定「端末間の同期」がオフの間は押せない(S3 と同じ)。
 */
import { sharedOriginHost } from '@features/sync/s3-cors';
import { webdavCorsGuide } from '@features/sync/webdav';
import type { SyncFolderViewSource } from '../sync-folder-view';
import type { SyncEnabledStore } from '../sync-enabled';
import type { SettingsSection } from './section';
import { buildSettingsNote } from './note';
import { buildSyncVisibilityPanel, syncVisibilityPanel, SYNC_VISIBILITY_REGION } from './sync-visibility';
import { applyNoAutoFix, buildE2EPanel, syncE2EPanel } from './sync-e2e';
import { SYNC_S3_SHARED_ORIGIN_NOTE, SYNC_SETUP_GIVE_LABEL, SYNC_SETUP_TAKE_LABEL, type SyncS3Env } from './sync-s3';
import { SYNC_CHANNEL_ATTR, SYNC_NORMAL_OFF_TEXT, syncRegionName, type SyncChannelUi } from './sync-channel';

export const SYNC_WEBDAV_LABEL = 'WebDAV の保管先(Nextcloud・NAS など)';
export const SYNC_WEBDAV_DISCONNECT_LABEL = '切断する';

function button(action: string, label: string, title: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('data-pkc-action', action);
  b.textContent = label;
  b.title = title;
  return b;
}

const windowEnv: SyncS3Env = {
  origin: () => globalThis.location?.origin ?? '',
  hostname: () => globalThis.location?.hostname ?? '',
};

/** 欄 1 行(ラベル + 入力)。 */
function row(key: string, label: string, opts: { type: string; autocomplete: string; placeholder: string; title: string; inputMode?: string }): HTMLLabelElement {
  const el = document.createElement('label');
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('input');
  input.type = opts.type;
  input.setAttribute('data-pkc-field', `sync-webdav-${key}`);
  input.placeholder = opts.placeholder;
  input.title = opts.title;
  // 🔴 iPhone の先頭大文字化・自動修正を止める(綴りどおりに読む値)
  applyNoAutoFix(input, opts.autocomplete);
  if (opts.inputMode !== undefined) input.inputMode = opts.inputMode;
  el.append(span, input);
  return el;
}

export function createSyncWebDavSection(
  region: HTMLElement,
  source: SyncFolderViewSource,
  enabled: SyncEnabledStore,
  env: SyncS3Env = windowEnv,
  /** 🔴 系統(#2160 段 2)── AI ピア連携の節は欄の名前を分け、引き継ぎを出さず、暗号化を既定でオフにする。 */
  ui: SyncChannelUi = {},
): SettingsSection {
  const ch = ui.channel ?? 'normal';
  const ddRegion = syncRegionName('settings-sync-webdav', ch);
  const e2eRegion = syncRegionName('sync-e2e', ch);
  const visRegion = syncRegionName(SYNC_VISIBILITY_REGION, ch);
  return {
    id: ch === 'ai' ? 'sync-ai-webdav' : 'sync-webdav',
    group: 'persist',
    build(): Node[] {
      const dt = document.createElement('dt');
      dt.textContent = SYNC_WEBDAV_LABEL;
      const dd = document.createElement('dd');
      dd.setAttribute('data-pkc-region', ddRegion);
      if (ch === 'ai') dd.setAttribute(SYNC_CHANNEL_ATTR, 'ai');
      const status = document.createElement('p');
      status.setAttribute('data-pkc-field', 'sync-webdav-status');
      dd.append(status, buildSyncVisibilityPanel(visRegion));
      if (sharedOriginHost(env.hostname())) {
        const warn = document.createElement('p');
        warn.setAttribute('data-pkc-field', 'sync-webdav-shared-origin');
        warn.setAttribute('data-pkc-state', 'caution');
        warn.textContent = SYNC_S3_SHARED_ORIGIN_NOTE;
        dd.append(warn);
      }
      const grid = document.createElement('div');
      grid.setAttribute('data-pkc-field', 'sync-webdav-fields');
      grid.append(
        row('url', '接続先 URL', {
          type: 'url',
          autocomplete: 'url',
          inputMode: 'url',
          placeholder: 'https://nas.example.com/webdav/pkc3/',
          title: '同期に使う WebDAV のフォルダの URL(https:// で始まる)。先にサーバーでフォルダを作っておきます',
        }),
        row('username', 'ユーザー名', { type: 'text', autocomplete: 'username', placeholder: '', title: 'WebDAV のユーザー名' }),
        row('password', 'パスワード', {
          type: 'password',
          autocomplete: 'current-password',
          placeholder: '',
          title: 'この端末にだけ、暗号化して保存します(画面・バックアップ・設定ファイルには残りません)。Nextcloud ではアプリ用のパスワードをおすすめします',
        }),
      );
      const bar = document.createElement('div');
      bar.append(
        button('test-sync-webdav', '接続の確認', '保存せずに、フォルダの一覧を読んでみます(書き込めるかは、接続したあとの最初の同期で確かめます)'),
        button('connect-sync-webdav', '接続する', '確かめてから、認証情報をこの端末に暗号化して保存し、WebDAV のフォルダと同期し始めます。同期フォルダや S3 互換の保管先を使っていたら、そちらはやめます'),
        button('sync-folder-now', '今すぐ同期', 'WebDAV のフォルダと、いますぐ同期します。初めての端末があれば、ここで確認します'),
        button('disconnect-sync-webdav', SYNC_WEBDAV_DISCONNECT_LABEL, 'この端末で WebDAV のフォルダを使うのをやめ、保存した認証情報を消します(フォルダの中のファイルは消しません)'),
      );
      const transfer = document.createElement('div');
      transfer.setAttribute('data-pkc-field', 'sync-webdav-transfer');
      transfer.append(
        button('give-sync-setup', SYNC_SETUP_GIVE_LABEL, '接続先と認証情報を合言葉で暗号化して、ファイルか字で別の端末(iPhone など)へ渡します。受け取る端末では欄を打たずに接続できます'),
        button('take-sync-setup', SYNC_SETUP_TAKE_LABEL, '別の端末の「他の端末へ設定を渡す」で作った暗号文と合言葉で、欄を打たずに接続します'),
      );
      const result = document.createElement('p');
      result.setAttribute('data-pkc-field', 'sync-webdav-result');
      result.setAttribute('aria-live', 'polite');
      const corsHead = document.createElement('p');
      corsHead.setAttribute('data-pkc-field', 'sync-webdav-cors-head');
      corsHead.textContent = 'サーバーの CORS の設定(この画面の場所を入れてあります):';
      const cors = document.createElement('pre');
      cors.setAttribute('data-pkc-field', 'sync-webdav-cors');
      cors.textContent = webdavCorsGuide(env.origin());
      const copy = button('copy-sync-webdav-cors', 'CORS の設定をコピー', '上の CORS の設定をコピーします。WebDAV のサーバー(Apache・nginx・NAS の設定)に入れてください');
      const notes: Node[] = [];
      for (const t of ui.notes ?? [
        'S3 や R2 の契約なしで、Nextcloud や自宅の NAS の WebDAV フォルダを通して、iPhone とパソコンを直接同期します(同期フォルダと同じ仕組み)。',
        '認証情報は、この端末にだけ暗号化して保存します。バックアップや設定ファイルには入りません。',
        '中身は、この端末で暗号化してから置きます(初期でオン)。同じフォルダを使う全部の端末でオンにしてください。',
        'サーバーが条件付きの書き込み(If-Match)と ETag に対応している必要があります(Nextcloud・Apache・nginx の WebDAV など)。',
      ]) notes.push(buildSettingsNote(t));
      const e2ePanel = buildE2EPanel('webdav', { region: e2eRegion, ...(ch === 'ai' ? { defaultOn: false } : {}) });
      // ⚠ 別の端末への引き継ぎは通常の同期だけ(AI ピア連携の置き場は、AI の側で設定する)
      if (ch === 'ai') dd.append(grid, e2ePanel, bar, result, corsHead, cors, copy, ...notes);
      else dd.append(transfer, grid, e2ePanel, bar, result, corsHead, cors, copy, ...notes);
      return [dt, dd];
    },
    sync(): void {
      const dd = region.querySelector<HTMLElement>(`[data-pkc-region="${ddRegion}"]`);
      if (dd === null) return;
      const v = source.view();
      const on = enabled.enabled();
      const unavailable = v?.remoteUnavailable ?? null;
      const connected = v?.kind === 'webdav';
      const usable = on && unavailable === null && v !== null;
      let text: string;
      if (unavailable !== null) text = unavailable;
      else if (!on) text = ui.offText ?? SYNC_NORMAL_OFF_TEXT;
      else if (!connected)
        text = v?.kind === 'folder' ? '使っていません(いまは同期フォルダと同期しています)' : v?.kind === 's3' ? '使っていません(いまは S3 互換の保管先と同期しています)' : '使っていません';
      else {
        const phase = v?.phase;
        const state =
          phase === 'running' ? '同期しています…' : phase === 'stopped' ? '止まっています' : v?.lastAt != null ? `最終同期 ${v.lastAt}(${v.lastText ?? ''})` : '同期を待っています';
        text = `「${v?.folderName ?? ''}」: ${state}${v?.message != null ? `。${v.message}` : ''}`;
      }
      const status = dd.querySelector<HTMLElement>('[data-pkc-field="sync-webdav-status"]');
      if (status !== null && status.textContent !== text) status.textContent = text;
      for (const input of dd.querySelectorAll<HTMLInputElement>('[data-pkc-field="sync-webdav-fields"] input')) input.disabled = !usable;
      // 接続しているときは URL(秘密でない物)を欄に戻す ── 入れ直しはユーザー名・パスワードだけで済む
      const rc = v?.remoteConfig ?? null;
      if (rc !== null && rc.kind === 'webdav' && dd.getAttribute('data-pkc-webdav-filled') !== rc.url) {
        const el = dd.querySelector<HTMLInputElement>('[data-pkc-field="sync-webdav-url"]');
        if (el !== null) el.value = rc.url;
        dd.setAttribute('data-pkc-webdav-filled', rc.url);
      }
      const q = (a: string): HTMLButtonElement | null => dd.querySelector<HTMLButtonElement>(`[data-pkc-action="${a}"]`);
      const test = q('test-sync-webdav');
      const connect = q('connect-sync-webdav');
      const now = q('sync-folder-now');
      const disconnect = q('disconnect-sync-webdav');
      if (test !== null) test.disabled = !usable;
      if (connect !== null) {
        connect.disabled = !usable;
        connect.textContent = connected ? '接続し直す' : '接続する';
      }
      if (now !== null) {
        now.hidden = !connected;
        now.disabled = !usable || v?.phase === 'running';
      }
      if (disconnect !== null) disconnect.hidden = !connected;
      const give = q('give-sync-setup');
      const take = q('take-sync-setup');
      if (give !== null) {
        give.hidden = !connected;
        give.disabled = !usable;
      }
      if (take !== null) take.disabled = unavailable !== null || v === null;
      const copy = q('copy-sync-webdav-cors');
      if (copy !== null) copy.disabled = unavailable !== null;
      const e2e = dd.querySelector<HTMLElement>(`[data-pkc-region="${e2eRegion}"]`);
      if (e2e !== null) syncE2EPanel(e2e, v, { connected, enabled: usable });
      const vis = dd.querySelector<HTMLElement>(`[data-pkc-region="${visRegion}"]`);
      if (vis !== null) syncVisibilityPanel(vis, v, on && connected);
    },
  };
}
