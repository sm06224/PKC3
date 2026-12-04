import { describe, expect, it } from 'vitest';
import { cleanPeerName, isValidPeerLabel, notePeerSeen, parsePeerPrefs, peerDisplayName, peerNeedsReview, PEER_SELF_DECLARED, serializePeerPrefs, updatePeerPref } from '../../../src/features/sync/sync-peers';

const D = 'fedcba9876543210';

describe('同期の相手の設定(#2119 C)', () => {
  it('確認の既定: AI は確認する・それ以外はしない。user の指定が先', () => {
    expect(peerNeedsReview(undefined)).toBe(false);
    expect(peerNeedsReview(undefined, 'human')).toBe(false);
    expect(peerNeedsReview(undefined, 'ai')).toBe(true);
    expect(peerNeedsReview({ kind: 'ai' })).toBe(true);
    expect(peerNeedsReview({ kind: 'ai', review: false }, 'ai')).toBe(false);
    expect(peerNeedsReview({ review: true }, 'human')).toBe(true);
  });

  it('一度 AI と名乗った端末は、後で human と名乗っても AI のまま', () => {
    let p = notePeerSeen({}, D, { kind: 'ai', label: 'Claude CLI' });
    p = notePeerSeen(p, D, { kind: 'human' });
    expect(p[D]?.kind).toBe('ai');
    expect(peerNeedsReview(p[D], 'human')).toBe(true);
    expect(p[D]?.label).toBe('Claude CLI');
  });

  it('保存の往復と壊れた値の除外(端末 id でない鍵・不正な種類・制御文字の名乗り)', () => {
    const p = updatePeerPref(notePeerSeen({}, D, { kind: 'ai', at: '2026-12-02T00:00:00Z' }), D, { name: ' 作業用\u0000 ', review: true });
    expect(parsePeerPrefs(serializePeerPrefs(p))[D]).toEqual({ kind: 'ai', seenAt: '2026-12-02T00:00:00Z', name: '作業用', review: true });
    const bad = parsePeerPrefs(JSON.stringify({ 'not-a-device': { name: 'x' }, [D]: { kind: 'robot', label: 'a\u202eb', review: 'yes' } }));
    expect(Object.keys(bad)).toEqual([D]);
    expect(bad[D]).toEqual({});
    expect(parsePeerPrefs('{壊れ')).toEqual({});
    expect(parsePeerPrefs(null)).toEqual({});
  });

  it('名前を外す・既定へ戻す', () => {
    let p = updatePeerPref({}, D, { name: '自分の iPhone', review: false });
    p = updatePeerPref(p, D, { name: '', review: null });
    expect(p[D]).toEqual({});
  });

  it('名乗りの検査と表示名の掃除', () => {
    expect(isValidPeerLabel('Claude CLI')).toBe(true);
    expect(isValidPeerLabel('')).toBe(false);
    expect(isValidPeerLabel('a'.repeat(41))).toBe(false);
    expect(isValidPeerLabel('a\nb')).toBe(false);
    expect(isValidPeerLabel('a\u202eb')).toBe(false);
    expect(isValidPeerLabel(3)).toBe(false);
    expect(cleanPeerName('a\u2066b\tc')).toBe('ab c');
    expect([...cleanPeerName('い'.repeat(50))].length).toBe(40);
    expect(peerDisplayName(D, { name: '自分の iPhone' })).toBe('「自分の iPhone」(fedcba98)');
  });

  it('🔴 自己申告の明示(#2160 段 2)── user の名前が無い AI ピアは「自己申告・端末 <短い ID>」、名前を付けたら外れる', () => {
    // 名乗り(今回の差分)
    expect(peerDisplayName(D, undefined, { kind: 'ai', label: 'Claude CLI' })).toBe(`AI ピア「Claude CLI」(${PEER_SELF_DECLARED}・端末 fedcba98)`);
    // 前に記録した名乗り(pref.label)
    expect(peerDisplayName(D, { kind: 'ai', label: 'Claude CLI' })).toBe('AI ピア「Claude CLI」(自己申告・端末 fedcba98)');
    // user が付けた名前が先(自己申告ではない)
    const named = peerDisplayName(D, { kind: 'ai', label: 'Claude CLI', name: '作業用' }, { kind: 'ai', label: 'Claude CLI' });
    expect(named).toBe('AI ピア「作業用」(fedcba98)');
    expect(named).not.toContain(PEER_SELF_DECLARED);
    // 名乗りの無い相手
    expect(peerDisplayName(D, undefined, { kind: 'ai' })).toBe('AI ピア(fedcba98)');
    expect(peerDisplayName(D, undefined)).toBe('相手の端末(fedcba98)');
  });
});
