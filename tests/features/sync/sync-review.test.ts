import { describe, expect, it } from 'vitest';
import { buildSyncReview, reviewConfirmText, reviewCountsLine, reviewPendingText, reviewTitlesLine, reviewTrashLine, REVIEW_FIRST_CONTACT_LINE, REVIEW_TITLE_LIMIT, REVIEW_TRASH_LIMIT } from '../../../src/features/sync/sync-review';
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
    expect(r.titles).toEqual(['両方で直した', '新しいメモ', '直したメモ', '動かしたメモ']);
    // 🔴 ゴミ箱へ移す物は別の行(#2370)
    expect(r.trashTitles).toEqual(['消えるメモ']);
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
    expect(reviewPendingText(ai)).toBe('AI ピア「Claude CLI」(自己申告・端末 01234567)から変更が届いています(追加 1・更新 0・削除 0・競合 0・添付 0)。「今すぐ同期」を押すと、内容を確認してから取り込みます');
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

/**
 * 🔴 **#2370(Q-074・Q-069)**: ゴミ箱へ移すノートが「他 N 件」に隠れない・ピン留めと色ラベルが分かる・確認待ちの知らせに削除の件数が出る。
 * ⚠ 直す前は、直した物が 8 件以上あると消える物の題名が出ず、印も出ず、知らせは「追加 0・更新 0・競合 0」だった。
 */
describe('#2370 ゴミ箱へ移すノートを隠さない', () => {
  const edits = (n: number) => Array.from({ length: n }, (_, i) => ({ lid: `e${i}`, existed: true, content: content(`直したメモ ${i}`), reason: 'take' as const }));

  it('🔴 直した物が 19 件あっても、消える物の題名とピン留めが出る(件数の行のすぐ後)', () => {
    const plan: P = { upserts: edits(19), trash: ['p'], conflicts: [], summary: summary({ updated: 19, trashed: 1 }) };
    const r = buildSyncReview({ plan, localTitles: new Map([['p', 'ピンのメモ']]), peer: { device: D, kind: 'ai', label: 'AI' }, pinnedLids: new Set(['p']) });
    expect(r.more, '前提: ほかの題名は丸めている').toBe(19 - REVIEW_TITLE_LIMIT);
    expect(r.titles.join(''), 'ほかの題名に消える物が混ざった').not.toContain('ピンのメモ');
    expect(reviewTrashLine(r)).toBe('ゴミ箱へ移すノート: 「ピンのメモ(ピン留め)」(ゴミ箱から戻せます)');
    const lines = reviewConfirmText(r, 'x').split('\n');
    const at = lines.findIndex((l) => l.startsWith('追加 '));
    expect(lines[at + 1], '件数の行のすぐ後に出ない').toBe(reviewTrashLine(r));
  });

  it('🔴 印の付いた物を先に並べ、上限(20 件)を超えた分は「他 N 件」', () => {
    const trash = Array.from({ length: REVIEW_TRASH_LIMIT + 3 }, (_, i) => `t${i}`);
    const titles = new Map(trash.map((l) => [l, `消すメモ ${l}`] as const));
    const plan: P = { upserts: [], trash, conflicts: [], summary: summary({ trashed: trash.length }) };
    const r = buildSyncReview({ plan, localTitles: titles, peer: { device: D }, pinnedLids: new Set(['t22']), labeledLids: new Set(['t21', 't22']) });
    expect(r.trashTitles[0]).toBe('消すメモ t22(ピン留め・色ラベル)');
    expect(r.trashTitles[1]).toBe('消すメモ t21(色ラベル)');
    expect(r.trashTitles).toHaveLength(REVIEW_TRASH_LIMIT);
    expect(r.trashMore).toBe(3);
    expect(reviewTrashLine(r)).toContain(' 他 3 件(ゴミ箱から戻せます)');
  });

  /**
   * 🔴 **#2404(Q-082 の足し)**: ピン留めを色ラベルより先に並べ、「他 N 件」に沈んだ物の印を書く。
   * ⚠ 直す前は印の数だけで並べたので、色ラベルの 20 件が先に来ると、後ろのピン留めの 5 件が全部「他 5 件」に沈み、字にも出なかった。
   */
  it('🔴 色ラベル 20 件の後のピン留め 5 件は、ピン留めが先に出る(#2404)', () => {
    const labels = Array.from({ length: 20 }, (_, i) => `c${i}`);
    const pins = Array.from({ length: 5 }, (_, i) => `p${i}`);
    const trash = [...labels, ...pins];
    const titles = new Map(trash.map((l) => [l, `メモ ${l}`] as const));
    const plan: P = { upserts: [], trash, conflicts: [], summary: summary({ trashed: trash.length }) };
    const r = buildSyncReview({ plan, localTitles: titles, peer: { device: D }, pinnedLids: new Set(pins), labeledLids: new Set(labels) });
    expect(r.trashTitles.slice(0, 5), 'ピン留めが「他 N 件」に沈んだ').toEqual(pins.map((l) => `メモ ${l}(ピン留め)`));
    expect(r.trashMore).toBe(5);
    expect(r.trashMorePinned).toBe(0);
    expect(r.trashMoreLabeled).toBe(5);
    expect(reviewTrashLine(r)).toContain(' 他 5 件(うち色ラベル 5 件)(ゴミ箱から戻せます)');
  });

  it('🔴 沈んだ物にピン留めと色ラベルがあれば、ピン留めを先に内訳を書く(#2404)', () => {
    const trash = Array.from({ length: 25 }, (_, i) => `t${i}`);
    const titles = new Map(trash.map((l) => [l, `メモ ${l}`] as const));
    const plan: P = { upserts: [], trash, conflicts: [], summary: summary({ trashed: trash.length }) };
    const r = buildSyncReview({ plan, localTitles: titles, peer: { device: D }, pinnedLids: new Set(trash), labeledLids: new Set(['t3', 't24']) });
    // 両方付いた 2 件が先、残りはピン留めだけ
    expect(r.trashTitles[0]).toBe('メモ t3(ピン留め・色ラベル)');
    expect(r.trashTitles[1]).toBe('メモ t24(ピン留め・色ラベル)');
    expect(r.trashMorePinned).toBe(5);
    expect(r.trashMoreLabeled).toBe(0);
    expect(reviewTrashLine(r, true)).toBe(
      `ゴミ箱へ移すノート 25 件: ${r.trashTitles.map((t) => `「${t}」`).join('')} 他 5 件(うちピン留め 5 件)(ゴミ箱から戻せます)`,
    );
    const both = buildSyncReview({ plan, localTitles: titles, peer: { device: D }, pinnedLids: new Set(['t21', 't22']), labeledLids: new Set(['t23']) });
    // 印の付いた 3 件は前に出るので沈まない ── 沈む印付きを作るには上限を超える印付きが要る
    expect(both.trashMorePinned + both.trashMoreLabeled).toBe(0);
    const many = buildSyncReview({
      plan,
      localTitles: titles,
      peer: { device: D },
      pinnedLids: new Set(trash.slice(0, 22)),
      labeledLids: new Set(trash.slice(20)),
    });
    expect(reviewTrashLine(many)).toContain(' 他 5 件(うちピン留め 2 件・色ラベル 3 件)(ゴミ箱から戻せます)');
  });

  it('対照: 沈んだ物に印が無ければ「他 N 件」だけ(#2404)', () => {
    const trash = Array.from({ length: 23 }, (_, i) => `t${i}`);
    const plan: P = { upserts: [], trash, conflicts: [], summary: summary({ trashed: trash.length }) };
    const r = buildSyncReview({ plan, localTitles: new Map(), peer: { device: D }, pinnedLids: new Set(['t22']) });
    expect(r.trashTitles[0]).toBe('t22(ピン留め)');
    expect(reviewTrashLine(r)).toContain(' 他 3 件(ゴミ箱から戻せます)');
  });

  it('🔴 確認待ちの知らせにも削除の件数が出る(削除だけが届いた回)', () => {
    const plan: P = { upserts: [], trash: ['a', 'b'], conflicts: [], summary: summary({ trashed: 2 }) };
    const r = buildSyncReview({ plan, localTitles: new Map(), peer: { device: D } });
    expect(reviewPendingText(r)).toContain('削除 2');
  });

  it('対照: 消す物が無ければ、その行は出ない', () => {
    const plan: P = { upserts: edits(2), trash: [], conflicts: [], summary: summary({ updated: 2 }) };
    const r = buildSyncReview({ plan, localTitles: new Map(), peer: { device: D } });
    expect(reviewTrashLine(r)).toBeNull();
    expect(reviewConfirmText(r, 'x')).not.toContain('ゴミ箱へ移すノート');
  });
});
