import { describe, expect, it } from 'vitest';
import {
  AI_SHARE_MAX,
  aiChannelNeedsReview,
  aiChannelStorageKey,
  aiScopeEmpty,
  aiScopeOverride,
  aiShareMenuCtx,
  aiShareSummary,
  DEFAULT_AI_SHARE_SCOPE,
  isAiChannelStorageKey,
  parseAiShareScope,
  sameRemotePlace,
  serializeAiShareScope,
  updateAiShareScope,
} from '../../../src/features/sync/ai-channel';

describe('AI ピア連携の名前空間(#2160 段 2)', () => {
  it('🔴 通常の cid と決して重ならない(同じ cid から作っても別の字)', () => {
    const cid = 'c-1234';
    const ai = aiChannelStorageKey(cid);
    expect(ai).not.toBe(cid);
    expect(ai.startsWith(cid)).toBe(true);
    expect(isAiChannelStorageKey(ai)).toBe(true);
    expect(isAiChannelStorageKey(cid)).toBe(false);
  });
});

describe('同じ置き場の判定(sameRemotePlace)', () => {
  const s3 = (endpoint: string, bucket: string, prefix: string) => ({ kind: 's3' as const, endpoint, bucket, prefix });
  it('🔴 S3: エンドポイント・バケット・置き場が同じなら同じ(表記ゆれは揃える)', () => {
    expect(sameRemotePlace(s3('https://s3.example.com', 'b', 'pkc3/'), s3('https://S3.example.com/', 'b', 'pkc3'))).toBe(true);
    expect(sameRemotePlace(s3('https://s3.example.com', 'b', '/pkc3/'), s3('https://s3.example.com', ' b ', 'pkc3/'))).toBe(true);
    expect(sameRemotePlace(s3('https://s3.example.com', 'b', ''), s3('https://s3.example.com', 'b', ''))).toBe(true);
  });
  it('S3: 置き場・バケット・エンドポイントのどれかが違えば別', () => {
    expect(sameRemotePlace(s3('https://s3.example.com', 'b', 'pkc3/'), s3('https://s3.example.com', 'b', 'pkc3-ai/'))).toBe(false);
    expect(sameRemotePlace(s3('https://s3.example.com', 'b', 'pkc3/'), s3('https://s3.example.com', 'c', 'pkc3/'))).toBe(false);
    expect(sameRemotePlace(s3('https://s3.example.com', 'b', 'pkc3/'), s3('https://r2.example.com', 'b', 'pkc3/'))).toBe(false);
  });
  it('🔴 WebDAV: 同じ URL なら同じ(ホストの大小・末尾の / は問わない)、別のフォルダなら別', () => {
    expect(sameRemotePlace({ kind: 'webdav', url: 'https://DAV.example.com/notes' }, { kind: 'webdav', url: 'https://dav.example.com/notes/' })).toBe(true);
    expect(sameRemotePlace({ kind: 'webdav', url: 'https://dav.example.com/notes/' }, { kind: 'webdav', url: 'https://dav.example.com/ai/' })).toBe(false);
  });
  it('種類が違えば別', () => {
    expect(sameRemotePlace(s3('https://dav.example.com', 'notes', ''), { kind: 'webdav', url: 'https://dav.example.com/notes/' })).toBe(false);
  });
});

describe('AI 連携の確認方針(fail-safe)', () => {
  it('🔴 名乗りが無い・人と名乗っても既定で確認する。「確認を省く」を選んだ相手だけ省く', () => {
    expect(aiChannelNeedsReview(undefined)).toBe(true);
    expect(aiChannelNeedsReview({ kind: 'human' })).toBe(true);
    expect(aiChannelNeedsReview({ review: true })).toBe(true);
    expect(aiChannelNeedsReview({ review: false })).toBe(false);
  });
});

describe('共有範囲(AiShareScope)', () => {
  it('🔴 既定・壊れた字は「選んだ物だけ・0 件」(全件へ倒さない)', () => {
    expect(DEFAULT_AI_SHARE_SCOPE).toEqual({ mode: 'selected', lids: [] });
    for (const raw of [null, '', '{', '[]', '"all"', 'null', '{"mode":"everything"}']) {
      const s = parseAiShareScope(raw);
      expect(s.mode).toBe('selected');
      expect(s.lids).toEqual([]);
      expect(aiScopeEmpty(s)).toBe(true);
    }
  });
  it('読み書きが往復し、system 領域・重複・空は落とす', () => {
    const s = parseAiShareScope(JSON.stringify({ mode: 'selected', lids: ['a', 'a', '', 'sys-msg', 'b', 3] }));
    expect(s.lids).toEqual(['a', 'b']);
    expect(parseAiShareScope(serializeAiShareScope(s))).toEqual(s);
    expect(parseAiShareScope(serializeAiShareScope({ mode: 'all', lids: [] }))).toEqual({ mode: 'all', lids: [] });
  });
  it('件数の上限で切る', () => {
    const many = Array.from({ length: AI_SHARE_MAX + 5 }, (_, i) => `n${String(i)}`);
    expect(parseAiShareScope(JSON.stringify({ mode: 'selected', lids: many })).lids).toHaveLength(AI_SHARE_MAX);
  });
  it('付け外し・すべて外す・範囲の切替(元は変えない)', () => {
    const s0 = DEFAULT_AI_SHARE_SCOPE;
    const s1 = updateAiShareScope(s0, { add: ['a', 'b'] });
    expect(s1.lids).toEqual(['a', 'b']);
    expect(s0.lids).toEqual([]);
    expect(updateAiShareScope(s1, { remove: ['a'] }).lids).toEqual(['b']);
    expect(updateAiShareScope(s1, { clear: true }).lids).toEqual([]);
    const all = updateAiShareScope(s1, { mode: 'all' });
    expect(all.mode).toBe('all');
    expect(all.lids).toEqual(['a', 'b']); // 「すべて」から戻したとき選択を失わない
    expect(aiScopeEmpty(all)).toBe(false);
  });
  it('🔴 書き出しに渡す範囲: 選んだ物は関連を含めない選択同期、「すべて」は全体', () => {
    expect(aiScopeOverride({ mode: 'selected', lids: ['a'] })).toEqual({ mode: 'selective', directLids: ['a'], related: 'off' });
    expect(aiScopeOverride({ mode: 'all', lids: ['a'] })).toEqual({ mode: 'all' });
  });
  it('要約の字', () => {
    expect(aiShareSummary({ mode: 'all', lids: [] })).toBe('共有範囲: すべてのノート');
    expect(aiShareSummary(DEFAULT_AI_SHARE_SCOPE)).toContain('まだ選んでいません');
    expect(aiShareSummary({ mode: 'selected', lids: ['a', 'b', 'c'] }, 2)).toContain('2 件');
    expect(aiShareSummary({ mode: 'selected', lids: ['a', 'b', 'c'] })).toContain('3 件');
  });
  it('🔴 右クリックのメニューの材料: 切・「すべて」・system 領域では出さない', () => {
    const s = { mode: 'selected' as const, lids: ['a'] };
    expect(aiShareMenuCtx(false, s, 'a')).toEqual({});
    expect(aiShareMenuCtx(true, { mode: 'all', lids: [] }, 'a')).toEqual({});
    expect(aiShareMenuCtx(true, s, 'sys-x')).toEqual({});
    expect(aiShareMenuCtx(true, s, 'a')).toEqual({ aiShare: true });
    expect(aiShareMenuCtx(true, s, 'b')).toEqual({ aiShare: false });
  });
});

describe('AI ピア連携がオンのときの「端末間の同期」をオフにする確認(着地前レビュー should-fix 3)', () => {
  it('🔴 AI がオンなら「削除の記録が残り、あとで伝わる」と言う(「伝わらない」と嘘を言わない)/ 対照群: オフなら今までの字', async () => {
    const { syncOffConfirm, SYNC_OFF_CONFIRM, SYNC_OFF_CONFIRM_AI_ON } = await import('../../../src/features/sync/sync-setting');
    expect(syncOffConfirm(false)).toBe(SYNC_OFF_CONFIRM);
    expect(syncOffConfirm(false)).toContain('伝わらない');
    expect(syncOffConfirm(true)).toBe(SYNC_OFF_CONFIRM_AI_ON);
    expect(syncOffConfirm(true)).not.toContain('伝わらない');
    expect(syncOffConfirm(true)).toContain('相手の端末へも伝わります');
  });
});
