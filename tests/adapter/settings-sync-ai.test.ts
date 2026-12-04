/** @vitest-environment happy-dom */
/**
 * 🔴 **設定「AI ピア連携」の節**(#2160 段 2)。
 * - 端末間の同期がオフでも見えて操作できる(置き場の欄は AI の「使う」だけで決まる。対照群: AI もオフなら止まる)
 * - 置き場の欄は通常の同期の欄と取り違えない(`settings-sync-ai-*` / `sync-ai-e2e`)。AI の暗号化は既定でオフ
 * - 共有範囲の既定は「選んだ物だけ・0 件」。選んだ物の題名は `textContent` だけで出す
 * - 設定の検索で「AI ピア」「AI 連携」と打つと、節がまるごと残る
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createSyncAiSection, SYNC_AI_REGION, SYNC_AI_OFF_TEXT } from '../../src/adapter/ui/render/settings/sync-ai';
import { SyncFolderViewSource } from '../../src/adapter/ui/render/sync-folder-view';
import { SyncEnabledStore } from '../../src/adapter/ui/render/sync-enabled';
import { SyncAiScopeStore } from '../../src/adapter/ui/render/sync-ai-scope-store';
import { SettingsRenderer } from '../../src/adapter/ui/render/settings';
import { SETTINGS_FILTERED_ATTR } from '../../src/adapter/ui/render/settings-filter';
import { JobMonitor } from '../../src/adapter/platform/job-monitor';
import type { SyncFolderView } from '../../src/adapter/platform/sync-folder';
import { initialState, type AppState } from '../../src/adapter/state/app-state';
import { SYNC_AI_ENABLED_KEY } from '../../src/features/sync/ai-channel';

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
});

const view = (over: Partial<SyncFolderView> = {}): SyncFolderView => ({
  version: 1,
  phase: 'none',
  folderName: null,
  kind: null,
  folderSupported: true,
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

function withEntries(list: Array<[string, string]>): AppState {
  const metas = new Map(initialState.entryMetas);
  for (const [lid, title] of list) metas.set(lid, { lid, title } as never);
  return { ...initialState, entryMetas: metas };
}

function setup(aiOn: boolean) {
  const region = document.createElement('div');
  document.body.replaceChildren(region);
  const source = new SyncFolderViewSource();
  source.attach(() => view());
  const enabled = new SyncEnabledStore(null, SYNC_AI_ENABLED_KEY);
  enabled.setEnabled(aiOn);
  const scope = new SyncAiScopeStore(null);
  const section = createSyncAiSection(region, source, enabled, scope, { origin: () => 'https://notes.example.org', hostname: () => 'notes.example.org' });
  const dl = document.createElement('dl');
  dl.append(...(section.build() as Node[]));
  region.append(dl);
  const sync = (s: AppState = initialState) => section.sync(s);
  sync();
  const dd = region.querySelector<HTMLElement>(`[data-pkc-region="${SYNC_AI_REGION}"]`)!;
  return { region, dd, enabled, scope, sync };
}

describe('設定: AI ピア連携', () => {
  it('🔴 置き場の 3 つの欄は AI 用の名前で、通常の同期の欄・暗号化の欄と重ならない', () => {
    const { region } = setup(true);
    for (const r of ['settings-sync-ai-folder', 'settings-sync-ai-webdav', 'settings-sync-ai-s3']) {
      expect(region.querySelector(`[data-pkc-region="${r}"]`), r).not.toBeNull();
    }
    for (const r of ['settings-sync-folder', 'settings-sync-webdav', 'settings-sync-s3', 'sync-e2e']) {
      expect(region.querySelector(`[data-pkc-region="${r}"]`), `通常の欄 ${r} が混ざった`).toBeNull();
    }
    // 引き継ぎ(渡す・受け取る)は通常の同期だけ
    expect(region.querySelector('[data-pkc-action="give-sync-setup"]')).toBeNull();
  });

  it('🔴 AI の暗号化は既定でオフ', () => {
    const { region } = setup(true);
    const boxes = [...region.querySelectorAll<HTMLInputElement>('[data-pkc-region="sync-ai-e2e"] input[type="checkbox"]')];
    expect(boxes.length, '暗号化のチェックが無い').toBeGreaterThan(0);
    for (const b of boxes) expect(b.checked).toBe(false);
  });

  it('🔴 AI を使うがオンなら、通常の同期の状態に依らず置き場の欄を使える(対照群: AI がオフなら止まり、AI のチェックを指す)', () => {
    const on = setup(true);
    const s3On = on.region.querySelector<HTMLInputElement>('[data-pkc-region="settings-sync-ai-s3"] [data-pkc-field="sync-s3-fields"] input')!;
    expect(s3On.disabled).toBe(false);
    expect(on.region.querySelector<HTMLInputElement>('[data-pkc-field="sync-ai-enabled"]')!.checked).toBe(true);
    const off = setup(false);
    const s3Off = off.region.querySelector<HTMLInputElement>('[data-pkc-region="settings-sync-ai-s3"] [data-pkc-field="sync-s3-fields"] input')!;
    expect(s3Off.disabled).toBe(true);
    expect(off.region.querySelector('[data-pkc-region="settings-sync-ai-s3"] [data-pkc-field="sync-s3-status"]')!.textContent).toBe(SYNC_AI_OFF_TEXT);
    expect(off.region.querySelector<HTMLElement>('[data-pkc-field="sync-ai-status"]')!.textContent).toContain('オフ');
  });

  it('🔴 共有範囲: 既定は選んだ物だけ・0 件(一覧は隠れ、要約が「まだ選んでいません」)', () => {
    const { dd } = setup(true);
    expect(dd.querySelector<HTMLSelectElement>('[data-pkc-field="sync-ai-scope-mode"]')!.value).toBe('selected');
    expect(dd.querySelector('[data-pkc-field="sync-ai-scope-summary"]')!.textContent).toContain('まだ選んでいません');
    expect(dd.querySelector<HTMLElement>('[data-pkc-field="sync-ai-scope-list"]')!.hidden).toBe(true);
    expect(dd.querySelector<HTMLButtonElement>('[data-pkc-action="clear-sync-ai-scope"]')!.disabled).toBe(true);
  });

  it('🔴 選んだ物の題名は textContent だけ(HTML として解釈しない)・外すボタンは lid を持つ / 消えたノートは数えない', () => {
    const { dd, scope, sync } = setup(true);
    scope.setShared('n1', true);
    scope.setShared('gone', true);
    sync(withEntries([['n1', '<img src=x onerror="alert(1)">メモ']]));
    const list = dd.querySelector<HTMLElement>('[data-pkc-field="sync-ai-scope-list"]')!;
    expect(list.hidden).toBe(false);
    const items = [...list.querySelectorAll('li')];
    expect(items).toHaveLength(1);
    expect(list.querySelector('img'), '題名が HTML として入った').toBeNull();
    expect(items[0]!.querySelector('span')!.textContent).toBe('<img src=x onerror="alert(1)">メモ');
    expect(items[0]!.querySelector('[data-pkc-action="sync-ai-unshare-entry"]')!.getAttribute('data-pkc-lid')).toBe('n1');
    expect(dd.querySelector('[data-pkc-field="sync-ai-scope-summary"]')!.textContent).toContain('1 件');
    // 「すべて」にすると一覧と「すべて外す」を隠す(選択は残る)
    scope.setMode('all');
    sync(withEntries([['n1', 'メモ']]));
    expect(list.hidden).toBe(true);
    expect(dd.querySelector<HTMLButtonElement>('[data-pkc-action="clear-sync-ai-scope"]')!.hidden).toBe(true);
    expect(scope.scope().lids).toEqual(['n1', 'gone']);
  });

  it('🔴 いまの状態の 1 行に WebDAV の URL(ホスト・パス)を出さない / S3 は保管先の名前を出す', async () => {
    const { syncAiStatusText } = await import('../../src/adapter/ui/render/settings/sync-ai');
    const dav = syncAiStatusText(true, view({ kind: 'webdav', folderName: 'dav.example.com/remote.php/notes', lastAt: '10:00' }));
    expect(dav).toBe('オン・WebDAV: 最終同期 10:00');
    expect(dav).not.toContain('example.com');
    expect(syncAiStatusText(true, view({ kind: 's3', folderName: 'my notes/pkc3-ai', pending: 2 }))).toBe('オン・S3 互換「my notes/pkc3-ai」: 同期を待っています・確認待ち 2 件');
  });

  it('「AI 連携をやめる」は、オンか接続しているときだけ出る', () => {
    expect(setup(true).dd.querySelector<HTMLButtonElement>('[data-pkc-action="stop-sync-ai"]')!.hidden).toBe(false);
    expect(setup(false).dd.querySelector<HTMLButtonElement>('[data-pkc-action="stop-sync-ai"]')!.hidden).toBe(true);
  });
});

describe('設定の検索で AI ピア連携へ届く', () => {
  function mount() {
    const root = document.createElement('div');
    document.body.append(root);
    const settings = new SettingsRenderer(root, new JobMonitor());
    settings.render(initialState);
    const input = root.querySelector<HTMLInputElement>('[data-pkc-field="settings-filter"]')!;
    const type = (q: string): void => {
      input.value = q;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const aiVisible = (): boolean => {
      const dd = root.querySelector<HTMLElement>(`[data-pkc-region="${SYNC_AI_REGION}"]`);
      return dd !== null && dd.closest(`[${SETTINGS_FILTERED_ATTR}]`) === null && !dd.hasAttribute(SETTINGS_FILTERED_ATTR);
    };
    return { type, aiVisible, root };
  }

  it('🔴 「AI ピア」「AI 連携」で節が残る(置き場の欄ごと)/ 対照群: 関係の無い語では隠れる', () => {
    const { type, aiVisible, root } = mount();
    expect(aiVisible(), '前提: 節が描かれていない').toBe(true);
    for (const q of ['AI ピア', 'AI 連携']) {
      type(q);
      expect(aiVisible(), q).toBe(true);
      const place = root.querySelector('[data-pkc-region="settings-sync-ai-s3"]')!;
      expect(place.closest(`[${SETTINGS_FILTERED_ATTR}]`), `${q}: 置き場の欄が隠れた`).toBeNull();
    }
    type('文字の大きさ');
    expect(aiVisible()).toBe(false);
  });

  it('🔴 端末間の同期がオフ(既定)でも、節は描かれ、AI のチェックは押せる', () => {
    const { root } = mount();
    const box = root.querySelector<HTMLInputElement>('[data-pkc-field="sync-ai-enabled"]')!;
    expect(box).not.toBeNull();
    expect(box.disabled).toBe(false);
  });
});
