/** @vitest-environment happy-dom */
/**
 * 🔴 右のペインのコレクションの件数(#2308、外部レビュー Q-023)。
 *
 * 守るもの:
 * - スマートフォルダを「ノート」に数えない(別に出す)── 左の一覧の種類の札(`kindCounts`)と同じ分け方
 * - 対照: スマートフォルダが無いコレクションの字は今までどおり
 * - フォルダの数にも混ぜない(左の札は「フォルダ」と「スマートフォルダ」を分けている)
 */
import { describe, expect, it } from 'vitest';
import { collectionCountText } from '../../src/adapter/ui/render/inspector';
import { kindCounts } from '../../src/features/filter/kind-filter';
import { SMART_ARCHETYPE } from '../../src/features/smart/smart-spec';

let seq = 0;
const m = (archetype: string) => ({ lid: `n${String(++seq)}`, title: '', archetype });

describe('#2308 右のペインのコレクションの件数(Q-023)', () => {
  it('🔴 スマートフォルダはノートに数えず、別に出す(ミュゼの画面の形: ノート 118・スマートフォルダ 1 で、右がノート 119 だった)', () => {
    const metas = [...Array.from({ length: 118 }, () => m('text')), m(SMART_ARCHETYPE), m('folder'), m('attachment')];
    expect(collectionCountText(metas)).toBe('ノート 118 件 / 添付 1 件 / フォルダ 1 件 / スマートフォルダ 1 件');
  });

  it('🔴 左の種類の札と数が合う(ノート = フォルダ・スマートフォルダ・添付のほかの合計)', () => {
    const metas = [m('text'), m('text'), m('todo'), m(SMART_ARCHETYPE), m(SMART_ARCHETYPE), m('folder'), m('attachment')];
    const left = new Map(kindCounts(metas).map((k) => [k.archetype, k.count]));
    const notesLeft = [...left].filter(([a]) => !['folder', SMART_ARCHETYPE, 'attachment'].includes(a)).reduce((n, [, c]) => n + c, 0);
    expect(collectionCountText(metas)).toBe(
      `ノート ${String(notesLeft)} 件 / 添付 ${String(left.get('attachment'))} 件 / フォルダ ${String(left.get('folder'))} 件 / スマートフォルダ ${String(left.get(SMART_ARCHETYPE))} 件`,
    );
  });

  it('対照: スマートフォルダが無ければ、字は今までどおり(足さない)', () => {
    expect(collectionCountText([m('text'), m('folder'), m('attachment')])).toBe('ノート 1 件 / 添付 1 件 / フォルダ 1 件');
    expect(collectionCountText([])).toBe('ノート 0 件 / 添付 0 件 / フォルダ 0 件');
  });
});
