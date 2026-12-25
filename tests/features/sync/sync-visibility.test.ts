/**
 * 🔴 **同期の見え方の判断(#2151)** ── `formatSyncBytes` / `formatSyncStatusLine` / `formatSyncBreakdown` / 直近の同期の記録。
 * ⚠ 期待値は固定の字で書く(実装と同じ式で期待値を作らない)。
 */
import { describe, expect, it } from 'vitest';
import {
  cleanSyncHistoryNote,
  formatSyncBreakdown,
  formatSyncBytes,
  formatSyncHistoryLine,
  formatSyncStatusLine,
  parseSyncHistory,
  pushSyncHistory,
  serializeSyncHistory,
  SYNC_E2E_LOCKED_STATUS_TEXT,
  SYNC_E2E_SETUP_STATUS_TEXT,
  SYNC_HISTORY_MAX,
  SYNC_STATUS_RUNNING,
  SYNC_STATUS_STOPPED,
  SYNC_STATUS_WAITING,
  SYNC_INDICATOR_SUBJECT,
  syncIndicatorState,
  type SyncHistoryEntry,
  type SyncStatusInput,
  type SyncStatusPhase,
} from '../../../src/features/sync/sync-visibility';

describe('formatSyncBytes', () => {
  it.each([
    [0, '0 B'],
    [-5, '0 B'],
    [Number.NaN, '0 B'],
    [Number.POSITIVE_INFINITY, '0 B'],
    [1, '1 B'],
    [1023, '1023 B'],
    [1023.6, '1.0 KB'],
    [1024, '1.0 KB'],
    [12 * 1024, '12.0 KB'],
    [1048524, '1023.9 KB'],
    // 境目: 丸めてから単位を決める(`1024.0 KB` と書かない)
    [1048525, '1.0 MB'],
    [1.4 * 1024 * 1024, '1.4 MB'],
    [1.2 * 1024 * 1024 * 1024, '1.2 GB'],
    [10 * 1024 * 1024 * 1024, '10.0 GB'],
  ])('%s → %s', (n, want) => {
    expect(formatSyncBytes(n)).toBe(want);
  });
});

describe('formatSyncStatusLine', () => {
  const base: SyncStatusInput = { phase: 'idle', connected: true, needsPassphrase: false, keyringMissing: false, pending: 0, lastAt: null };
  const phases: SyncStatusPhase[] = ['unsupported', 'off', 'none', 'permission', 'idle', 'running', 'stopped'];

  it('全 phase × 確認待ち × 最終同期の時刻', () => {
    const table: Record<string, string> = {};
    for (const phase of phases)
      for (const pending of [0, 2])
        for (const lastAt of [null, '09:14'])
          table[`${phase}/${pending}/${lastAt ?? '-'}`] = formatSyncStatusLine({ ...base, phase, pending, lastAt });
    expect(table).toEqual({
      'unsupported/0/-': '',
      'unsupported/0/09:14': '',
      'unsupported/2/-': '',
      'unsupported/2/09:14': '',
      'off/0/-': '',
      'off/0/09:14': '',
      'off/2/-': '',
      'off/2/09:14': '',
      'none/0/-': '',
      'none/0/09:14': '',
      'none/2/-': '',
      'none/2/09:14': '',
      'permission/0/-': SYNC_STATUS_STOPPED,
      'permission/0/09:14': SYNC_STATUS_STOPPED,
      'permission/2/-': SYNC_STATUS_STOPPED,
      'permission/2/09:14': SYNC_STATUS_STOPPED,
      'idle/0/-': SYNC_STATUS_WAITING,
      'idle/0/09:14': '端末間の同期 09:14',
      // 🔴 確認待ちは時刻より先
      'idle/2/-': '端末間の同期: 確認待ち 2 件',
      'idle/2/09:14': '端末間の同期: 確認待ち 2 件',
      'running/0/-': SYNC_STATUS_RUNNING,
      'running/0/09:14': SYNC_STATUS_RUNNING,
      'running/2/-': SYNC_STATUS_RUNNING,
      'running/2/09:14': SYNC_STATUS_RUNNING,
      'stopped/0/-': SYNC_STATUS_STOPPED,
      'stopped/0/09:14': SYNC_STATUS_STOPPED,
      'stopped/2/-': SYNC_STATUS_STOPPED,
      'stopped/2/09:14': SYNC_STATUS_STOPPED,
    });
    expect(SYNC_STATUS_RUNNING).toBe('端末間の同期をしています…');
    expect(SYNC_STATUS_STOPPED).toBe('端末間の同期が止まっています');
    expect(SYNC_STATUS_WAITING).toBe('端末間の同期: 待機中');
  });

  it('パスフレーズ待ちは「止まっている」より先 / 決める・入れるを言い分ける', () => {
    expect(formatSyncStatusLine({ ...base, phase: 'stopped', needsPassphrase: true, keyringMissing: true })).toBe(SYNC_E2E_SETUP_STATUS_TEXT);
    expect(formatSyncStatusLine({ ...base, phase: 'stopped', needsPassphrase: true, keyringMissing: false })).toBe(SYNC_E2E_LOCKED_STATUS_TEXT);
    expect(SYNC_E2E_SETUP_STATUS_TEXT).toBe('パスフレーズを決めると同期を始めます');
    expect(SYNC_E2E_LOCKED_STATUS_TEXT).toBe('パスフレーズを入れると同期を再開します');
  });

  it('接続先が無い idle は出さない(片側の条件だけで出ない)', () => {
    expect(formatSyncStatusLine({ ...base, connected: false, lastAt: '09:14', pending: 1 })).toBe('');
  });
});

describe('formatSyncBreakdown', () => {
  const own = { bytes: 920 * 1024, notes: 42, assets: 3, assetBytes: 860 * 1024, complete: false, encrypted: false, selective: false };
  it('自分 + 相手 + 合計を 1 行で', () => {
    expect(formatSyncBreakdown(own, [{ device: 'd1', bytes: 880 * 1024, encrypted: false, pending: false }], 1.8 * 1024 * 1024)).toBe(
      '保管先の合計 1.8 MB(この端末 920.0 KB: ノート 42 件・添付のファイル 3 件 860.0 KB(差分) / 相手 1 台 880.0 KB)',
    );
  });
  it('全件・選択同期・暗号化・確認待ちを添える', () => {
    expect(
      formatSyncBreakdown({ ...own, complete: true, selective: true, encrypted: true, assets: 0, assetBytes: 0 }, [
        { device: 'd1', bytes: 1024, encrypted: true, pending: true },
        { device: 'd2', bytes: 1024, encrypted: true, pending: false },
      ], 3 * 1024),
    ).toBe('保管先の合計 3.0 KB(この端末 920.0 KB: ノート 42 件・添付のファイル 0 件(全件・選択同期・暗号化) / 相手 2 台 2.0 KB(確認待ち 1 台))');
  });
  it('分からない内訳は作らない(省く)', () => {
    expect(formatSyncBreakdown(null, [], null)).toBeNull();
    expect(formatSyncBreakdown(null, [], 2048)).toBe('保管先の合計 2.0 KB');
    expect(formatSyncBreakdown(null, [], 4096, 2048)).toBe('保管先の合計 4.0 KB(この端末 2.0 KB)');
    expect(formatSyncBreakdown(null, [{ device: 'd', bytes: 2048, encrypted: false, pending: false }], null)).toBe('相手 1 台 2.0 KB');
    expect(formatSyncBreakdown(null, [], Number.NaN)).toBeNull();
  });
});

const entry = (over: Partial<SyncHistoryEntry> = {}): SyncHistoryEntry => ({
  at: '2026-12-02T00:00:00.000Z',
  kind: 's3',
  manual: false,
  ok: true,
  imported: 1,
  conflicts: 0,
  pending: 0,
  wroteBytes: 2048,
  ...over,
});

describe('直近の同期の記録', () => {
  it(`🔴 ${SYNC_HISTORY_MAX} 件まで・新しい物が先頭`, () => {
    let list: SyncHistoryEntry[] = [];
    for (let i = 0; i < SYNC_HISTORY_MAX + 7; i++) list = pushSyncHistory(list, entry({ imported: i, at: new Date(Date.UTC(2026, 11, 2, 0, i)).toISOString() }));
    expect(SYNC_HISTORY_MAX).toBe(20);
    expect(list.length).toBe(20);
    expect(list[0]!.imported).toBe(26);
    expect(list.at(-1)!.imported).toBe(7);
    // 読み戻しても上限で切る(書き換えられた保存値)
    const big = JSON.stringify(Array.from({ length: 50 }, (_, i) => entry({ imported: i })));
    expect(parseSyncHistory(big).length).toBe(20);
    expect(JSON.parse(serializeSyncHistory(Array.from({ length: 30 }, () => entry()))).length).toBe(20);
  });

  it('🔴 壊れた保存値でも落ちない(壊れた行だけ捨てる)', () => {
    for (const raw of [null, undefined, '', '{', 'null', '42', '"x"', '{"a":1}']) expect(parseSyncHistory(raw)).toEqual([]);
    const mixed = JSON.stringify([entry(), null, 3, { at: 'きのう', kind: 's3' }, { ...entry(), kind: 'ftp' }, { ...entry(), imported: -3, wroteBytes: 'x', manual: 'yes' }]);
    const got = parseSyncHistory(mixed);
    expect(got.length).toBe(2);
    expect(got[1]).toMatchObject({ imported: 0, wroteBytes: null, manual: false });
  });

  it('🔴 制御文字・方向制御文字・URL を落とし、短く切る(秘密を残さない)', () => {
    const z = String.fromCharCode(0x200b);
    const rlo = String.fromCharCode(0x202e);
    const nul = String.fromCharCode(0);
    expect(cleanSyncHistoryNote(`失敗${nul}${z}${rlo}\nした`)).toBe('失敗 した');
    expect(cleanSyncHistoryNote('読めません https://x.r2.cloudflarestorage.com/b?X-Amz-Signature=SECRET 再試行')).toBe('読めません 再試行');
    expect(cleanSyncHistoryNote('a'.repeat(500))!.length).toBe(80);
    expect(cleanSyncHistoryNote('   ')).toBeUndefined();
    expect(cleanSyncHistoryNote(42)).toBeUndefined();
    const list = pushSyncHistory([], entry({ note: `x${nul} https://h/p?k=SECRET` }));
    expect(serializeSyncHistory(list)).not.toContain('SECRET');
    expect(serializeSyncHistory(list)).not.toContain(nul);
  });

  it('記録の 1 行', () => {
    const at = new Date(2026, 11, 2, 9, 14).toISOString();
    expect(formatSyncHistoryLine(entry({ at, imported: 3, wroteBytes: 920 * 1024 }))).toBe('12-02 09:14 自動 S3 互換: 取り込み 3 件 / 書き出し 920.0 KB');
    expect(formatSyncHistoryLine(entry({ at, kind: 'webdav', manual: true, imported: 0, conflicts: 1, pending: 2, wroteBytes: null }))).toBe(
      '12-02 09:14 手動 WebDAV: 取り込み 0 件 / 競合 1 件 / 確認待ち 2 台 / 書き出しなし',
    );
    expect(formatSyncHistoryLine(entry({ at, kind: 'folder', ok: false, imported: 0, wroteBytes: null, note: '同期に失敗しました' }))).toBe(
      '12-02 09:14 自動 同期フォルダ: 失敗(同期に失敗しました)',
    );
  });
});

describe('🔴 共有添付の内訳(#2152 段 2)', () => {
  const own = { bytes: 42 * 1024, notes: 3, assets: 0, assetBytes: 0, complete: false, encrypted: true, selective: false };
  it('共有添付があれば件数と合計を出す・相手の後ろ', () => {
    const t = formatSyncBreakdown(own, [{ device: 'd1', bytes: 38 * 1024, encrypted: true, pending: false }], 12.8 * 1024 * 1024, null, null, { count: 3, bytes: 12.7 * 1024 * 1024 });
    expect(t).toBe('保管先の合計 12.8 MB(この端末 42.0 KB: ノート 3 件・添付のファイル 0 件(差分・暗号化) / 相手 1 台 38.0 KB / 共有添付 3 件 12.7 MB)');
  });
  it('0 件・null は出さない(対照)', () => {
    const base = formatSyncBreakdown(own, [], 100 * 1024);
    expect(formatSyncBreakdown(own, [], 100 * 1024, null, null, { count: 0, bytes: 0 })).toBe(base);
    expect(formatSyncBreakdown(own, [], 100 * 1024, null, null, null)).toBe(base);
    expect(base).not.toContain('共有添付');
  });
  it('この端末が共有添付を参照している分を、この端末の内訳に出す', () => {
    const t = formatSyncBreakdown({ ...own, sharedAssets: 2, sharedAssetBytes: 3 * 1024 * 1024 }, [], null);
    expect(t).toBe('この端末 42.0 KB: ノート 3 件・添付のファイル 0 件・共有添付を参照 2 件 3.0 MB(差分・暗号化)');
  });
});

describe('syncIndicatorState(#2160 段 1 の LED)', () => {
  const base: SyncStatusInput = { phase: 'idle', connected: true, needsPassphrase: false, keyringMissing: false, pending: 0, lastAt: null };
  const st = (o: Partial<SyncStatusInput>) => syncIndicatorState({ ...base, ...o });

  it.each<[string, Partial<SyncStatusInput>, string, string, string]>([
    ['未接続', { connected: false, phase: 'none' }, 'off', '端末間の同期: オフ', ''],
    ['設定がオフ(接続先は保存済み)', { connected: true, phase: 'off' }, 'off', '端末間の同期: オフ', ''],
    ['接続先が無い(none)', { connected: true, phase: 'none' }, 'off', '端末間の同期: オフ', ''],
    ['非対応', { connected: false, phase: 'unsupported' }, 'off', '端末間の同期: オフ(このブラウザでは使えません)', ''],
    ['同期中', { phase: 'running' }, 'running', '端末間の同期: 同期中', ''],
    ['パスフレーズ待ち', { phase: 'stopped', needsPassphrase: true }, 'error', '端末間の同期: 停止中(パスフレーズ待ち)', ''],
    ['パスフレーズを決める待ち', { phase: 'stopped', needsPassphrase: true, keyringMissing: true }, 'error', '端末間の同期: 停止中(パスフレーズの設定待ち)', ''],
    ['許可切れ', { phase: 'permission' }, 'error', '端末間の同期: 停止中(フォルダの許可待ち)', ''],
    ['停止', { phase: 'stopped' }, 'error', '端末間の同期: 停止中', ''],
    ['確認待ち 1 件', { pending: 1 }, 'pending', '端末間の同期: 確認待ち 1 件', '1'],
    ['確認待ち 120 件', { pending: 120 }, 'pending', '端末間の同期: 確認待ち 120 件', '99+'],
    ['正常(最終同期あり)', { lastAt: '14:20' }, 'ok', '端末間の同期: 正常(最終同期 14:20)', ''],
    ['正常(まだ同期していない)', {}, 'ok', '端末間の同期: 正常(待機中)', ''],
  ])('%s', (_name, o, tone, sr, badge) => {
    const v = st(o);
    expect(v.tone).toBe(tone);
    expect(v.srText).toBe(sr);
    expect(v.badge).toBe(badge);
    // 🔴 どの状態でも言葉を持つ(色だけで伝えない)
    expect(v.label).not.toBe('');
    expect(v.srText.endsWith(v.label)).toBe(true);
  });

  it('優先順位: 未接続 > 同期中 > 止まっている > 確認待ち > 正常', () => {
    // 未接続なら、同期中・確認待ちの材料があってもオフ(接続先が無いのに状態を言わない)
    expect(st({ connected: false, phase: 'running', pending: 3 }).tone).toBe('off');
    // 同期中は、確認待ちがあっても同期中
    expect(st({ phase: 'running', pending: 2 }).tone).toBe('running');
    // パスフレーズ待ちは確認待ちより先
    expect(st({ phase: 'stopped', needsPassphrase: true, pending: 2 }).tone).toBe('error');
    // 確認待ちは最終同期の時刻より先
    expect(st({ pending: 2, lastAt: '09:00' }).tone).toBe('pending');
  });

  it('系統の名前を替えられる(段 2 で AI の系統を並べる)', () => {
    expect(syncIndicatorState({ ...base, pending: 1 }, 'AI ピアとの連携').srText).toBe('AI ピアとの連携: 確認待ち 1 件');
    expect(SYNC_INDICATOR_SUBJECT).toBe('端末間の同期');
  });
});
