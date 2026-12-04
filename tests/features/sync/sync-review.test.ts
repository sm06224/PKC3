import { describe, expect, it } from 'vitest';
import { buildSyncReview, reviewConfirmText, reviewCountsLine, reviewPendingText, reviewTitlesLine, REVIEW_FIRST_CONTACT_LINE, REVIEW_TITLE_LIMIT } from '../../../src/features/sync/sync-review';
import type { SyncPlan, SyncSummary } from '../../../src/features/sync/sync-plan';

const D = '0123456789abcdef';
const summary = (over: Partial<SyncSummary> = {}): SyncSummary => ({
  created: 0, updated: 0, restored: 0, merged: 0, trashed: 0, keptLocal: 0, conflicts: 0, firstSync: 0,
  relationsAdded: 0, relationsRemoved: 0, orphans: 0, danglingRelations: 0, labelsChanged: 0, pinsChanged: 0, attrConflicts: 0, skippedUnselected: 0,
  ...over,
});
const content = (title: string) => ({ title, archetype: 'text', body: 'b' });
type P = Pick<SyncPlan, 'upserts' | 'trash' | 'conflicts' | 'summary'>;
const empty: P = { upserts: [], trash: [], conflicts: [], summary: summary() };

describe('変更サマリ(#2119 C)', () => {
  it('件数: 追加(新規 + 戻す)・更新(取り込み + 合わせ)・削除・競合(初回の同期は内数)・添付・つながりと印', () => {
    const plan: P = {
      upserts: [
        { lid: 'a', existed: false, content: content('新しいメモ'), reason: 'take' },
        { lid: 'b', existed: true, content: content('直したメモ'), reason: 'take' },
        { lid: 'c', existed: true, place: { parentLid: null }, reason: 'merge' },
      ],
      trash: ['d'],
      conflicts: [{ kind: 'first-sync', lid: 'e', title: '両方で直した' }],
      summary: summary({ created: 1, restored: 1, updated: 1, merged: 1, trashed: 1, conflicts: 1, firstSync: 1, relationsAdded: 2, labelsChanged: 1 }),
    };
    const r = buildSyncReview({ plan, localTitles: new Map([['c', '動かしたメモ'], ['d', '消えるメモ']]), peer: { device: D }, newAssets: 3 });
    expect([r.added, r.updated, r.deleted, r.conflicts, r.assets, r.others]).toEqual([2, 2, 1, 1, 3, 3]);
    expect(reviewCountsLine(r)).toBe('追加 2・更新 2・削除 1・競合 1・添付 3・つながり・色ラベル・ピン留め 3');
    expect(r.titles).toEqual(['両方で直した', '新しいメモ', '直したメモ', '動かしたメモ', '消えるメモ']);
    expect(r.hasChanges).toBe(true);
  });

  it('何も変わらない計画は hasChanges が偽(確認を出さない)', () => {
    const r = buildSyncReview({ plan: empty, localTitles: new Map(), peer: { device: D } });
    expect(r.hasChanges).toBe(false);
    expect(reviewTitlesLine(r)).toBeNull();
  });

  it('題名は上限件数で丸めて「他 N 件」、同じノートは 1 度だけ', () => {
    const upserts = Array.from({ length: REVIEW_TITLE_LIMIT + 5 }, (_, i) => ({ lid: `n${i}`, existed: false, content: content(`メモ ${i}`), reason: 'take' as const }));
    const r = buildSyncReview({ plan: { ...empty, upserts, conflicts: [{ kind: 'both-edited', lid: 'n0', title: 'メモ 0' }], summary: summary({ created: upserts.length }) }, localTitles: new Map(), peer: { device: D } });
    expect(r.titles.length).toBe(REVIEW_TITLE_LIMIT);
    expect(r.more).toBe(5);
    expect(reviewTitlesLine(r)).toMatch(/ 他 5 件$/u);
  });

  it('題名の制御文字・方向制御文字・改行を除き、長い題名は切る。空は(無題)', () => {
    const long = 'あ'.repeat(60);
    const upserts = [
      { lid: 'x', existed: false, content: content('危\u0000険\u202eな\n題名'), reason: 'take' as const },
      { lid: 'y', existed: false, content: content(long), reason: 'take' as const },
      { lid: 'z', existed: false, content: content('\u0007'), reason: 'take' as const },
    ];
    const r = buildSyncReview({ plan: { ...empty, upserts, summary: summary({ created: 3 }) }, localTitles: new Map(), peer: { device: D } });
    expect(r.titles[0]).toBe('危険な 題名');
    expect(r.titles[1]).toBe(`${'あ'.repeat(40)}…`);
    expect(r.titles[2]).toBe('(無題)');
    // eslint-disable-next-line no-control-regex
    expect(reviewConfirmText(r, 'x')).not.toMatch(/[\u0000\u202e]/u);
  });

  it('相手の表示: AI ピアは名乗り、user の表示名が先、一般の端末は「相手の端末」', () => {
    const p = { ...empty, summary: summary({ created: 1 }), upserts: [{ lid: 'a', existed: false, content: content('a'), reason: 'take' as const }] };
    const ai = buildSyncReview({ plan: p, localTitles: new Map(), peer: { device: D, kind: 'ai', label: 'Claude CLI' } });
    expect(ai.isAi).toBe(true);
    // 🔴 user の表示名が無いときは、名前が相手の自己申告であることと端末の短い ID を添える(#2160 段 2)
    expect(ai.peer).toBe('AI ピア「Claude CLI」(自己申告・端末 01234567)');
    const named = buildSyncReview({ plan: p, localTitles: new Map(), peer: { device: D, kind: 'ai', label: 'Claude CLI', pref: { name: '作業用' } } });
    // user が付けた名前には「自己申告」を付けない
    expect(named.peer).toBe('AI ピア「作業用」(01234567)');
    expect(named.peer).not.toContain('自己申告');
    const human = buildSyncReview({ plan: p, localTitles: new Map(), peer: { device: D } });
    expect(human.isAi).toBe(false);
    expect(human.peer).toBe('相手の端末(01234567)');
    expect(reviewConfirmText(ai, '書き出し 12/02')).toContain('AI ピア「Claude CLI」(自己申告・端末 01234567)から届いた変更を取り込みますか?');
    expect(reviewConfirmText(ai, 'x')).toContain('両方残し');
    expect(reviewPendingText(ai)).toBe('AI ピア「Claude CLI」(自己申告・端末 01234567)から変更が届いています(追加 1・更新 0・競合 0)。「今すぐ同期」を押すと、内容を確認してから取り込みます');
  });

  it('🔴 初めて接続する相手(#2160 段 2)── 確認の文の 2 行目と、確認待ちの 1 行に出る / 既知の相手には出ない', () => {
    const p = { ...empty, summary: summary({ created: 1 }), upserts: [{ lid: 'a', existed: false, content: content('a'), reason: 'take' as const }] };
    const first = buildSyncReview({ plan: p, localTitles: new Map(), peer: { device: D, kind: 'ai', label: 'Claude CLI' }, firstContact: true });
    expect(first.firstContact).toBe(true);
    const lines = reviewConfirmText(first, 'x').split('\n');
    expect(lines[0]).toContain('AI ピア「Claude CLI」(自己申告・端末 01234567)から届いた変更を取り込みますか?');
    expect(lines[1]).toBe(REVIEW_FIRST_CONTACT_LINE);
    expect(reviewPendingText(first)).toContain('・初めて接続する相手');
    const known = buildSyncReview({ plan: p, localTitles: new Map(), peer: { device: D, kind: 'ai', label: 'Claude CLI' }, firstContact: false });
    expect(known.firstContact).toBe(false);
    expect(reviewConfirmText(known, 'x')).not.toContain('初めて接続する相手');
    expect(reviewPendingText(known)).not.toContain('初めて接続する相手');
    // 省略 = 既知として扱う(従来の呼び手は変わらない)
    expect(buildSyncReview({ plan: p, localTitles: new Map(), peer: { device: D } }).firstContact).toBe(false);
  });
});
