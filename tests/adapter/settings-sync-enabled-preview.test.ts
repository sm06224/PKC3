/** @vitest-environment happy-dom */
/**
 * 🔴 **同期がオフのときの予告 1 行**(#2159 §5)。
 *
 * - オフの間だけ「端末間の同期」欄に「オンにすると何が使えるか」を 1 行出す(オンなら隠す。片道にしない)
 * - 設定の検索で「AI ピア」「保管先」「直近の同期」と打つと、同期オフの環境でも「端末間の同期」の行に当たる
 *   (対照群: 予告の字を外すと 0 件になることを、同じ検索で確かめる)
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SettingsRenderer } from '../../src/adapter/ui/render/settings';
import { SETTINGS_FILTERED_ATTR } from '../../src/adapter/ui/render/settings-filter';
import { SYNC_ENABLED_PREVIEW } from '../../src/adapter/ui/render/settings/sync-enabled';
import { SYNC_SETTING_LABEL } from '../../src/features/sync/sync-setting';
import { appSyncEnabled } from '../../src/adapter/ui/render/sync-enabled';
import { initialState } from '../../src/adapter/state/app-state';
import { JobMonitor } from '../../src/adapter/platform/job-monitor';

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  appSyncEnabled.setEnabled(false);
});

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
  const shownDt = (): string[] =>
    [...root.querySelectorAll<HTMLElement>('[data-pkc-region="settings-body"] dt')]
      .filter((dt) => !dt.hidden && dt.closest(`[${SETTINGS_FILTERED_ATTR}]`) === null)
      .map((dt) => (dt.textContent ?? '').trim());
  const preview = (): HTMLElement | null => root.querySelector<HTMLElement>('[data-pkc-field="sync-enabled-preview"]');
  return { root, settings, type, shownDt, preview };
}

describe('🔴 同期オフ時の発見可能性(#2159 §5)', () => {
  it('オフの間は予告の 1 行が見え、オンにすると隠れ、オフへ戻すとまた見える', () => {
    const { settings, preview } = mount();
    expect(preview(), '予告の行が無い').not.toBeNull();
    expect(preview()!.hidden).toBe(false);
    expect(preview()!.textContent).toBe(SYNC_ENABLED_PREVIEW);
    for (const w of ['同期の相手', 'AI ピア', '保管先', '直近の同期']) expect(SYNC_ENABLED_PREVIEW).toContain(w);
    appSyncEnabled.setEnabled(true);
    settings.render(initialState);
    expect(preview()!.hidden).toBe(true);
    appSyncEnabled.setEnabled(false);
    settings.render(initialState);
    expect(preview()!.hidden).toBe(false);
  });

  it('同期オフでも「AI ピア」「保管先」「直近の同期」の検索で「端末間の同期」に当たる', () => {
    const { type, shownDt } = mount();
    for (const q of ['AI ピア', 'ai ぴあ', '保管先', '直近の同期']) {
      type(q);
      expect(shownDt(), `「${q}」で端末間の同期に当たらない`).toContain(SYNC_SETTING_LABEL);
    }
  });

  it('対照群: 予告の字を消すと「AI ピア」の検索で端末間の同期に当たらない(検査が予告の字で成り立っている)', () => {
    const { type, shownDt, preview } = mount();
    preview()!.remove();
    type('AI ピア');
    expect(shownDt()).not.toContain(SYNC_SETTING_LABEL);
  });
});
