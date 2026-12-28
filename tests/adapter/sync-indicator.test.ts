/** @vitest-environment happy-dom */
/**
 * 🔴 **常時見える同期の LED と詳細のポップオーバー**(#2160 段 1)。
 * 観測点は DOM(`data-pkc-sync-tone` / 件数のバッジ / `aria-label` / `aria-expanded` / `hidden`)と、受け手へ届いた呼び出し。
 * ⚠ 期待値は固定の字で書く(実装と同じ式で期待値を作らない)。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { installMessagePopover } from '../../src/adapter/ui/render/message-entry';
import {
  buildSyncIndicatorModel,
  installSyncPopover,
  SYNC_AI_NONE_NOTE,
  SYNC_AI_OFF_NOTE,
  SYNC_NONE_NOTE,
  SYNC_OFF_NOTE,
  syncPopoverController,
} from '../../src/adapter/ui/render/sync-indicator';
import { collectionBarItems } from '../../src/adapter/ui/render/collection-bar';
import { paintRail } from '../../src/adapter/ui/render/rail';
import type { SyncFolderView } from '../../src/adapter/platform/sync-folder';
import type { SyncStatusInput } from '../../src/features/sync/sync-visibility';

const view = (over: Partial<SyncFolderView> = {}): SyncFolderView => ({
  version: 1,
  phase: 'idle',
  folderName: 'bucket/pkc',
  kind: 's3',
  folderSupported: true,
  remoteUnavailable: null,
  remoteConfig: null,
  minutes: 5,
  lastAt: '14:20',
  lastText: null,
  message: null,
  pending: 0,
  persist: true,
  ownStats: null,
  ownBytes: 2048,
  remoteFiles: [],
  totalBytes: 4096,
  history: [
    { at: '2026-12-04T05:20:00.000Z', kind: 's3', manual: true, ok: true, imported: 2, conflicts: 0, pending: 0, wroteBytes: 1024 },
    { at: '2026-12-04T05:10:00.000Z', kind: 's3', manual: false, ok: true, imported: 0, conflicts: 0, pending: 0, wroteBytes: null },
    { at: '2026-12-04T05:00:00.000Z', kind: 's3', manual: false, ok: true, imported: 1, conflicts: 0, pending: 0, wroteBytes: null },
    { at: '2026-12-04T04:50:00.000Z', kind: 's3', manual: false, ok: true, imported: 0, conflicts: 0, pending: 0, wroteBytes: null },
  ],
  e2e: { available: true, on: false, open: false, stored: false, ask: false, keyring: 'unknown', refused: [] },
  ...over,
});
const input = (over: Partial<SyncStatusInput> = {}): SyncStatusInput => ({
  phase: 'idle',
  connected: true,
  needsPassphrase: false,
  keyringMissing: false,
  pending: 0,
  lastAt: '14:20',
  ...over,
});

const made: Array<{ dispose(): void }> = [];
afterEach(() => {
  for (const m of made.splice(0)) m.dispose();
  document.body.textContent = '';
});

function setup(opts: { phone?: boolean } = {}) {
  document.body.textContent = '';
  const root = document.createElement('div');
  document.body.append(root);
  const regions = buildShell(root);
  const d = new Dispatcher();
  const syncNow = vi.fn();
  const syncAiNow = vi.fn();
  bindActions(root, d, {
    syncFolder: {
      pick: vi.fn(),
      syncNow,
      reconnect: vi.fn(),
      stop: vi.fn(),
      allowPersist: vi.fn(),
    } as never,
    // 🔴 AI ピア連携(#2160 段 2)── 押した LED の系統で振り分けられるかを見る
    syncAi: {
      pick: vi.fn(),
      syncNow: syncAiNow,
      reconnect: vi.fn(),
      stop: vi.fn(),
      allowPersist: vi.fn(),
    } as never,
  });
  const msg = installMessagePopover(root, { hoverCapable: () => false });
  const ctrl = installSyncPopover(root);
  made.push(msg, ctrl);
  const shell = root.querySelector<HTMLElement>('[data-pkc-region="shell"]')!;
  paintRail(shell, opts.phone === true);
  const leds = () => Array.from(root.querySelectorAll<HTMLElement>('[data-pkc-field="sync-indicator"]'));
  const railLed = shell.querySelector<HTMLElement>('[data-pkc-region="rail"] [data-pkc-field="sync-indicator"]')!;
  const phoneLed = shell.querySelector<HTMLElement>('[data-pkc-region="phone-bar"] [data-pkc-field="sync-indicator"]')!;
  const pop = regions.syncPopover;
  const q = (f: string) => pop.querySelector<HTMLElement>(`[data-pkc-field="${f}"]`)!;
  const aiLeds = () => Array.from(root.querySelectorAll<HTMLElement>('[data-pkc-field="sync-indicator-ai"]'));
  const aiRailLed = shell.querySelector<HTMLElement>('[data-pkc-region="rail"] [data-pkc-field="sync-indicator-ai"]')!;
  return { root, regions, d, syncNow, syncAiNow, msg, ctrl, shell, leds, railLed, phoneLed, aiLeds, aiRailLed, pop, q };
}

describe('同期の LED の置き場(#2160 段 1)', () => {
  it('縦のバーの「メッセージ」のすぐ上と、スマホ幅の上のバーの「メッセージ」の隣に在る', () => {
    const items = collectionBarItems();
    const i = items.findIndex((x) => x.action === 'toggle-sync-popover');
    expect(i).toBeGreaterThan(-1);
    // 🔴 並びは 通常の LED → AI ピア連携の LED(#2160 段 2。使っている間だけ見える)→ メッセージ
    expect(items[i]!.syncIndicator).toBe(true);
    expect(items[i + 1]!.syncIndicator).toBe('ai');
    expect(items[i + 2]!.action).toBe('toggle-message-popover');
    expect(items.filter((x) => x.action === 'toggle-sync-popover')).toHaveLength(2);
    const s = setup();
    expect(s.railLed, '縦のバーに LED が無い').not.toBeNull();
    expect(s.railLed.nextElementSibling?.getAttribute('data-pkc-field')).toBe('sync-indicator-ai');
    expect(s.railLed.nextElementSibling?.nextElementSibling?.getAttribute('data-pkc-field')).toBe('message-entry');
    expect(s.phoneLed, 'スマホの上のバーに LED が無い').not.toBeNull();
    expect(s.phoneLed.nextElementSibling?.getAttribute('data-pkc-field')).toBe('sync-indicator-ai');
    expect(s.phoneLed.nextElementSibling?.nextElementSibling?.getAttribute('data-pkc-field')).toBe('message-entry');
    for (const led of s.leds()) {
      expect(led.getAttribute('data-pkc-action')).toBe('toggle-sync-popover');
      expect(led.getAttribute('data-pkc-sync-tone'), '初めはオフ(消灯)').toBe('off');
      expect(led.querySelector('[data-pkc-field="sync-led"]')).not.toBeNull();
    }
  });

  it('スマホ幅では一覧のページの「作る」の行へ、メッセージの直前に移り、PC の幅で戻る', () => {
    const s = setup({ phone: true });
    const create = s.shell.querySelector<HTMLElement>('[data-pkc-region="create-bar"]')!;
    const led = create.querySelector<HTMLElement>('[data-pkc-field="sync-indicator"]');
    expect(led).not.toBeNull();
    expect(led!.nextElementSibling?.getAttribute('data-pkc-field')).toBe('sync-indicator-ai');
    expect(led!.nextElementSibling?.nextElementSibling?.getAttribute('data-pkc-field')).toBe('message-entry');
    paintRail(s.shell, false);
    expect(create.querySelector('[data-pkc-field="sync-indicator"]'), 'PC の幅で戻らない').toBeNull();
    expect(create.querySelector('[data-pkc-field="sync-indicator-ai"]'), 'AI の LED が PC の幅で戻らない').toBeNull();
    const group = s.shell.querySelector<HTMLElement>('[data-pkc-field="collection-app-group"]')!;
    expect(group.querySelector('[data-pkc-field="sync-indicator"]')!.nextElementSibling?.getAttribute('data-pkc-field')).toBe('sync-indicator-ai');
    expect(group.querySelector('[data-pkc-field="sync-indicator-ai"]')!.nextElementSibling?.getAttribute('data-pkc-field')).toBe('message-entry');
  });
});

describe('LED の即時の塗り分け', () => {
  it.each<[string, Partial<SyncStatusInput>, Partial<SyncFolderView>, string, string, string]>([
    ['正常', {}, {}, 'ok', '端末間の同期: 正常(最終同期 14:20)', ''],
    ['同期中', { phase: 'running' }, { phase: 'running' }, 'running', '端末間の同期: 同期中', ''],
    ['確認待ち', { pending: 2 }, { pending: 2 }, 'pending', '端末間の同期: 確認待ち 2 件', '2'],
    ['パスフレーズ待ち', { phase: 'stopped', needsPassphrase: true }, { phase: 'stopped' }, 'error', '端末間の同期: 停止中(パスフレーズ待ち)', ''],
    ['オフ', { phase: 'off', connected: false }, { phase: 'off', kind: null }, 'off', '端末間の同期: オフ', ''],
  ])('%s', (_n, i, v, tone, label, badge) => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(v), input(i), true));
    expect(s.leds().length).toBe(2);
    for (const led of s.leds()) {
      expect(led.getAttribute('data-pkc-sync-tone')).toBe(tone);
      expect(led.getAttribute('aria-label')).toBe(label);
      const b = led.querySelector<HTMLElement>('[data-pkc-field="sync-badge"]')!;
      expect(b.textContent).toBe(badge);
      expect(b.hidden).toBe(badge === '');
    }
  });

  it('状態が変わるとその場で塗り替わる(確認待ち → 正常)', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view({ pending: 1 }), input({ pending: 1 }), true));
    expect(s.railLed.getAttribute('data-pkc-sync-tone')).toBe('pending');
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    expect(s.railLed.getAttribute('data-pkc-sync-tone')).toBe('ok');
    expect(s.railLed.querySelector<HTMLElement>('[data-pkc-field="sync-badge"]')!.hidden).toBe(true);
  });
});

describe('詳細のポップオーバー', () => {
  it('LED を押すと開き、もう一度押すと閉じて焦点が LED へ戻る', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    expect(s.pop.hidden).toBe(true);
    s.railLed.click();
    expect(s.pop.hidden).toBe(false);
    expect(s.railLed.getAttribute('aria-expanded')).toBe('true');
    expect(syncPopoverController(s.root)?.isOpen()).toBe(true);
    s.railLed.click();
    expect(s.pop.hidden).toBe(true);
    expect(s.railLed.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(s.railLed);
  });

  it('中身: 状態の 1 行・接続先・内訳・直近の同期(3 件)・今すぐ同期', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    s.railLed.click();
    expect(s.q('sync-popover-state-text').textContent).toBe('端末間の同期 14:20');
    expect(s.q('sync-popover-target').textContent).toBe('接続先: S3 互換(bucket/pkc)');
    expect(s.q('sync-popover-breakdown').textContent).toContain('保管先の合計 4.0 KB');
    expect(s.q('sync-popover-history-list').children.length, '直近の同期は 3 件まで').toBe(3);
    expect(s.q('sync-popover-history').hidden).toBe(false);
    const now = s.q('sync-popover-now') as HTMLButtonElement;
    expect(now.hidden).toBe(false);
    expect(now.disabled).toBe(false);
    expect(s.q('sync-popover-message').hidden).toBe(true);
  });

  it('WebDAV は接続先の URL を出さない(種類の名前だけ)', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view({ kind: 'webdav', folderName: 'dav.example.com/remote.php/files' }), input(), true));
    s.railLed.click();
    expect(s.q('sync-popover-target').textContent).toBe('接続先: WebDAV');
    expect(s.pop.textContent).not.toContain('example.com');
  });

  it('同期中は「今すぐ同期」を押せない', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view({ phase: 'running' }), input({ phase: 'running' }), true));
    s.railLed.click();
    const now = s.q('sync-popover-now') as HTMLButtonElement;
    expect(now.disabled).toBe(true);
    expect(now.textContent).toBe('同期しています…');
  });

  it('「今すぐ同期」は既存の受け手へ届く。確認待ちがあれば確認へ進むので閉じ、無ければ開いたまま', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    s.railLed.click();
    s.q('sync-popover-now').click();
    expect(s.syncNow).toHaveBeenCalledTimes(1);
    expect(s.pop.hidden, '確認待ちが無ければ開いたまま(同期中 → 正常をその場で見せる)').toBe(false);
    s.ctrl.setModel(buildSyncIndicatorModel(view({ pending: 1, message: '相手の変更の確認待ちがあります' }), input({ pending: 1 }), true));
    expect(s.q('sync-popover-message').textContent).toBe('相手の変更の確認待ちがあります');
    expect(s.q('sync-popover-now').textContent).toBe('今すぐ同期(確認待ち 1 件)');
    s.q('sync-popover-now').click();
    expect(s.syncNow).toHaveBeenCalledTimes(2);
    expect(s.pop.hidden, '確認のダイアログを覆わない').toBe(true);
  });

  it('「同期の設定を開く」はシステムの面を開いて閉じる', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    s.railLed.click();
    s.q('sync-popover-settings').click();
    expect(s.d.getState().viewMode).toBe('settings');
    expect(s.pop.hidden).toBe(true);
  });

  it('オフのときは案内と「同期の設定を開く」だけ(今すぐ同期・内訳・記録は出さない)', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view({ phase: 'off' }), input({ phase: 'off' }), false));
    s.railLed.click();
    expect(s.q('sync-popover-state-text').textContent).toBe(SYNC_OFF_NOTE);
    expect(s.q('sync-popover-now').hidden).toBe(true);
    expect(s.q('sync-popover-breakdown').hidden).toBe(true);
    expect(s.q('sync-popover-history').hidden).toBe(true);
    expect(s.q('sync-popover-target').hidden).toBe(true);
    expect(s.q('sync-popover-settings').hidden).toBe(false);
  });

  it('オンで接続先が無いときは、選び方を案内する', () => {
    const model = buildSyncIndicatorModel(view({ phase: 'none', kind: null, folderName: null }), input({ phase: 'none', connected: false }), false);
    expect(model.offNote).toBe(SYNC_NONE_NOTE);
    expect(buildSyncIndicatorModel(null, null, false).offNote, '起動の途中はオフの案内').toBe(SYNC_OFF_NOTE);
  });

  /**
   * 🔴 **オンで接続先が無い時は「オフ」と言わない**(#2389 / 外部レビュー Q-080)。直す前は、設定が「オン」でも LED は
   * 「端末間の同期: オフ」と言った(開発版の画面、2 人・各 1 回)。⚠ 輪の形と色(`off`)は変えない。
   */
  it('🔴 オンで接続先が無い時は「手渡しのみ(差分ファイル)」/ 対照: オフはオフのまま', () => {
    const none = buildSyncIndicatorModel(view({ phase: 'none', kind: null, folderName: null }), input({ phase: 'none', connected: false }), false);
    expect(none.indicator.label, '「オフ」と言っている').toBe('手渡しのみ(差分ファイル)');
    expect(none.indicator.srText).toBe('端末間の同期: 手渡しのみ(差分ファイル)');
    expect(none.indicator.tone, '輪の形・色を変えた').toBe('off');
    expect(none.offNote).toBe('差分ファイルを手で渡す使い方です。自動で同期するには、接続先(同期フォルダ・S3 互換・WebDAV)を選びます');
    const off = buildSyncIndicatorModel(view({ phase: 'off' }), input({ phase: 'off' }), false);
    expect(off.indicator.label).toBe('オフ');
    expect(buildSyncIndicatorModel(null, null, false).indicator.label, '起動の途中').toBe('オフ');
  });

  it('Esc で閉じて焦点を LED へ戻し、Esc を背後へ伝えない', () => {
    const s = setup();
    s.railLed.click();
    const behind = vi.fn();
    document.addEventListener('keydown', behind);
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    s.pop.dispatchEvent(ev);
    document.removeEventListener('keydown', behind);
    expect(s.pop.hidden).toBe(true);
    expect(ev.defaultPrevented).toBe(true);
    expect(behind).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(s.railLed);
  });

  it('外を押すと閉じる(中を押しても閉じない)', () => {
    const s = setup();
    s.railLed.click();
    s.q('sync-popover-state').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(s.pop.hidden).toBe(false);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(s.pop.hidden).toBe(true);
  });

  it('× で閉じる', () => {
    const s = setup();
    s.railLed.click();
    s.q('sync-popover-close').click();
    expect(s.pop.hidden).toBe(true);
  });

  it('メッセージの簡易履歴とは同時に開かない(どちらから開いても、もう片方が閉じる)', () => {
    const s = setup();
    const entry = s.shell.querySelector<HTMLElement>('[data-pkc-region="rail"] [data-pkc-field="message-entry"]')!;
    s.railLed.click();
    expect(s.pop.hidden).toBe(false);
    entry.click();
    expect(s.msg.isOpen()).toBe(true);
    expect(s.pop.hidden, 'メッセージを開いたら同期の詳細は閉じる').toBe(true);
    s.railLed.click();
    expect(s.pop.hidden).toBe(false);
    expect(s.msg.isOpen(), '同期の詳細を開いたらメッセージは閉じる').toBe(false);
  });

  it('字は textContent で入る(HTML として解釈しない)', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view({ message: '<img src=x onerror=alert(1)>' }), input(), true));
    s.railLed.click();
    expect(s.q('sync-popover-message').textContent).toBe('<img src=x onerror=alert(1)>');
    expect(s.pop.querySelector('img')).toBeNull();
  });
});

/**
 * 🔴 **2 系統の LED(#2160 段 2)** ── AI ピア連携を使っていない間は通常の LED だけ。使い始めると 2 つ目(菱形・「AI 連携: …」)が
 *   隣に出て、押すと AI ピア連携の詳細が開く(中のボタンは AI の実体へ届く)。
 */
describe('AI ピア連携の LED(#2160 段 2)', () => {
  const ai = (v: Partial<SyncFolderView> | null, i: Partial<SyncStatusInput> | null, opts: { enabled?: boolean; scope?: string } = {}) =>
    buildSyncIndicatorModel(v === null ? null : view(v), i === null ? null : input(i), true, {
      channel: 'ai',
      enabled: opts.enabled ?? true,
      scopeSummary: opts.scope ?? '共有範囲: 選んだノート・フォルダ 2 件(フォルダは中のノートも含みます)',
    });

  it('使っていない(オフ・未接続)間は出ない ── 通常の LED だけ', () => {
    const s = setup();
    expect(s.aiLeds().length, 'AI の LED の器(縦のバー・スマホの上のバー)').toBe(2);
    for (const led of s.aiLeds()) expect(led.hidden, '初めは隠れている').toBe(true);
    s.ctrl.setModel(buildSyncIndicatorModel(null, null, false, { channel: 'ai', enabled: false }));
    for (const led of s.aiLeds()) expect(led.hidden).toBe(true);
    for (const led of s.leds()) expect(led.hidden, '通常の LED は出たまま').toBe(false);
  });

  it('オンにすると出る(未接続でも)── 菱形の系統の印と「AI 連携: …」の説明', () => {
    const s = setup();
    s.ctrl.setModel(ai({ phase: 'none', kind: null, folderName: null }, { phase: 'none', connected: false }));
    for (const led of s.aiLeds()) {
      expect(led.hidden).toBe(false);
      expect(led.getAttribute('data-pkc-sync-channel')).toBe('ai');
      expect(led.getAttribute('data-pkc-sync-tone')).toBe('off');
      // 🔴 オンで置き場が無い時は「オフ」と言わない(#2389 / Q-080)
      expect(led.getAttribute('aria-label')).toBe('AI 連携: 置き場なし');
    }
    // 通常の LED の説明は変わらない(系統を取り違えない)
    expect(s.railLed.getAttribute('aria-label')).toBe('端末間の同期: オフ');
  });

  it('確認待ちは黄 + 件数のバッジ → 確認して取り込むと緑(通常の LED は触らない)', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    s.ctrl.setModel(ai({ pending: 1 }, { pending: 1 }));
    expect(s.aiRailLed.getAttribute('data-pkc-sync-tone')).toBe('pending');
    expect(s.aiRailLed.getAttribute('aria-label')).toBe('AI 連携: 確認待ち 1 件');
    const badge = s.aiRailLed.querySelector<HTMLElement>('[data-pkc-field="sync-badge"]')!;
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('1');
    expect(s.railLed.getAttribute('data-pkc-sync-tone'), '通常の LED は正常のまま').toBe('ok');
    s.ctrl.setModel(ai({}, {}));
    expect(s.aiRailLed.getAttribute('data-pkc-sync-tone')).toBe('ok');
    expect(s.aiRailLed.getAttribute('aria-label')).toBe('AI 連携: 正常(最終同期 14:20)');
    expect(badge.hidden).toBe(true);
  });

  it('押すと AI ピア連携の詳細が開く ── 題名・共有範囲・「AI と今すぐ同期」は AI の実体へ届く', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    s.ctrl.setModel(ai({ kind: 'webdav', folderName: 'dav.example.com/ai' }, {}));
    s.aiRailLed.click();
    expect(s.pop.hidden).toBe(false);
    expect(s.pop.getAttribute('data-pkc-sync-channel')).toBe('ai');
    expect(s.pop.getAttribute('aria-label')).toBe('AI ピア連携');
    expect(s.q('sync-popover-title').textContent).toBe('AI ピア連携');
    expect(s.q('sync-popover-scope').textContent).toBe('共有範囲: 選んだノート・フォルダ 2 件(フォルダは中のノートも含みます)');
    expect(s.q('sync-popover-target').textContent).toBe('接続先: WebDAV');
    expect(s.pop.textContent, 'WebDAV の URL を出さない').not.toContain('example.com');
    expect(s.q('sync-popover-settings').textContent).toBe('AI 連携の設定を開く');
    expect(s.q('sync-popover-now').textContent).toBe('AI と今すぐ同期');
    s.q('sync-popover-now').click();
    expect(s.syncAiNow).toHaveBeenCalledTimes(1);
    expect(s.syncNow, '通常の同期へ届いていない').not.toHaveBeenCalled();
  });

  it('通常の LED に切り替えると、中身も通常の同期へ戻る(系統の印・題名・共有範囲)', () => {
    const s = setup();
    s.ctrl.setModel(buildSyncIndicatorModel(view(), input(), true));
    s.ctrl.setModel(ai({}, {}));
    s.aiRailLed.click();
    expect(s.pop.getAttribute('data-pkc-sync-channel')).toBe('ai');
    s.railLed.click();
    expect(s.pop.hidden).toBe(false);
    expect(s.pop.hasAttribute('data-pkc-sync-channel')).toBe(false);
    expect(s.q('sync-popover-title').textContent).toBe('端末間の同期');
    expect(s.q('sync-popover-scope').hidden).toBe(true);
    expect(s.q('sync-popover-settings').textContent).toBe('同期の設定を開く');
    s.q('sync-popover-now').click();
    expect(s.syncNow).toHaveBeenCalledTimes(1);
    expect(s.syncAiNow).not.toHaveBeenCalled();
  });

  it('やめて LED が消えたら、開いていた詳細も閉じる', () => {
    const s = setup();
    s.ctrl.setModel(ai({}, {}));
    s.aiRailLed.click();
    expect(s.pop.hidden).toBe(false);
    s.ctrl.setModel(buildSyncIndicatorModel(view({ phase: 'off', kind: null, folderName: null }), input({ phase: 'off', connected: false }), false, { channel: 'ai', enabled: false }));
    for (const led of s.aiLeds()) expect(led.hidden).toBe(true);
    expect(s.pop.hidden).toBe(true);
  });

  it('メッセージの簡易履歴とは同時に開かない(AI の LED からも)', () => {
    const s = setup();
    s.ctrl.setModel(ai({}, {}));
    const entry = s.shell.querySelector<HTMLElement>('[data-pkc-region="rail"] [data-pkc-field="message-entry"]')!;
    s.aiRailLed.click();
    entry.click();
    expect(s.msg.isOpen()).toBe(true);
    expect(s.pop.hidden).toBe(true);
    s.aiRailLed.click();
    expect(s.pop.hidden).toBe(false);
    expect(s.msg.isOpen()).toBe(false);
  });

  it('オフ・未接続の案内は AI ピア連携の字(通常の同期の案内と取り違えない)', () => {
    expect(buildSyncIndicatorModel(view({ phase: 'off', kind: null }), input({ phase: 'off', connected: false }), false, { channel: 'ai' }).offNote).toBe(SYNC_AI_OFF_NOTE);
    expect(buildSyncIndicatorModel(view({ phase: 'none', kind: null }), input({ phase: 'none', connected: false }), false, { channel: 'ai', enabled: true }).offNote).toBe(
      SYNC_AI_NONE_NOTE,
    );
    // 繋いだままオフにした(「やめる」を押していない)間は出したまま ── 置き場が残っていることを見せる
    expect(buildSyncIndicatorModel(view({ phase: 'off' }), input({ phase: 'off' }), false, { channel: 'ai', enabled: false }).visible).toBe(true);
    expect(buildSyncIndicatorModel(null, null, false, { channel: 'ai', enabled: false }).visible).toBe(false);
  });
});

/**
 * 🔴 **「同期の設定を開く」は、オンで接続先が無い時は接続先を選ぶ欄へ**(#2389 / Q-080)。直す前はオンの欄へ移り、接続先を選ぶ欄は
 * 画面の下に切れて見えなかった(開発版の画面、幅 1440・高さ 813、1 回)。対照: オフの時はオンの欄へ。
 */
describe('#2389 同期の設定を開く(Q-080)', () => {
  function mountSettings(on: boolean): { root: HTMLElement; toggle: HTMLInputElement; pick: HTMLButtonElement; open: HTMLButtonElement; stop: () => void } {
    const root = document.createElement('div');
    root.setAttribute('data-pkc-slot', 'root');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = on;
    toggle.setAttribute('data-pkc-field', 'sync-enabled');
    const dd = document.createElement('dd');
    dd.setAttribute('data-pkc-region', 'settings-sync-folder');
    const pick = document.createElement('button');
    pick.setAttribute('data-pkc-action', 'pick-sync-folder');
    dd.append(pick);
    const open = document.createElement('button');
    open.setAttribute('data-pkc-action', 'open-sync-settings');
    root.append(toggle, dd, open);
    document.body.append(root);
    const d = new Dispatcher();
    const stop = bindActions(root, d);
    return { root, toggle, pick, open, stop };
  }
  it('🔴 オンで接続先が無い → 「同期フォルダを選ぶ…」へ焦点', () => {
    const m = mountSettings(true);
    m.open.click();
    expect(document.activeElement, '接続先を選ぶ欄へ移っていない').toBe(m.pick);
    m.stop();
    m.root.remove();
  });
  it('対照: オフ → オンの欄へ焦点', () => {
    const m = mountSettings(false);
    m.open.click();
    expect(document.activeElement).toBe(m.toggle);
    m.stop();
    m.root.remove();
  });
});
