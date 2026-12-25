/**
 * 🔴 **reducer が直に置くエラーも、置くたびに番号を進める**(#2259 段イ、外部レビュー Q-027)。
 *
 * ⚠ 直す前は `OP_FAILED` だけが `errorSeq` を進め、reducer が `error` に直に置く断り(約 100 か所)は
 *   同じ字の 2 回目で番号が変わらず、出す側(`ErrorOccurrence`)が「もう出した」と読んで畳んでいた。
 */
import { describe, expect, it } from 'vitest';
import { initialState, reduce, type AppState } from '../../src/adapter/state/app-state';
import { errorMark, newErrorSince, raised } from '../../src/adapter/state/error-raise';
import { ErrorOccurrence } from '../../src/adapter/ui/render/status-lifetime';

describe('raised(#2259 段イ)', () => {
  it('字を置くと番号が 1 つ進む / null(消す)は進めない', () => {
    expect(raised({ errorSeq: 4 }, 'だめ')).toEqual({ error: 'だめ', errorSeq: 5 });
    expect(raised({ errorSeq: 4 }, null)).toEqual({ error: null, errorSeq: 4 });
  });
});

describe('reducer が直に置く断り(#2259 段イ)', () => {
  const ready = { ...initialState, phase: 'ready' } as AppState;

  it('🔴 編集していないのに「保存」を 2 回押すと、同じ字の断りでも番号が 2 回進み、2 回とも新しい出来事として出る', () => {
    const once = reduce(ready, { type: 'COMMIT_EDIT' }).state;
    const twice = reduce(once, { type: 'COMMIT_EDIT' }).state;
    expect(once.error, '前提: 断りの字が出ていない').not.toBeNull();
    expect(twice.error, '前提: 2 回目の字が違う(同じ字の形になっていない)').toBe(once.error);
    expect(once.errorSeq).toBe(ready.errorSeq + 1);
    expect(twice.errorSeq, '同じ字の 2 回目で番号が進まない(畳まれる)').toBe(ready.errorSeq + 2);
    // 出す側の見え方: 10 秒空けて 2 回目 ── 2 回とも新しい出来事
    const occ = new ErrorOccurrence();
    expect(occ.observe(once.error, once.errorSeq, 0).fresh).toBe(true);
    expect(occ.observe(twice.error, twice.errorSeq, 10_000).fresh, '2 回目が畳まれた').toBe(true);
  });

  it('🔴 保存に失敗した知らせ(SYS_ERROR)も、同じ字の 2 回目で番号が進む(#2259 段イ 2 本目)', () => {
    const once = reduce(ready, { type: 'SYS_ERROR', error: '書けませんでした' }).state;
    const twice = reduce(once, { type: 'SYS_ERROR', error: '書けませんでした' }).state;
    expect(twice.error).toBe(once.error);
    expect(twice.errorSeq, '同じ字の 2 回目で番号が進まない').toBe(ready.errorSeq + 2);
  });

  it('対照: 断りの無い action は番号を進めない', () => {
    const next = reduce(ready, { type: 'NOTICE_EXPIRED', message: 'x' }).state;
    expect(next.errorSeq).toBe(ready.errorSeq);
  });
});

/**
 * 🔴 **「失敗したか」を字の一致だけで読まない**(#2259 段ウ)。
 * ⚠ 直す前の 9 か所(取り出し・加工・切り出し・描き込みの保存、ゴミ箱、付箋の移動、予定の移動 2、ウィジェットの消去)は
 *   「字が控えと違うか」で見ていたので、前と同じ字の断りがもう一度出ても「失敗していない」と読んだ。
 */
describe('newErrorSince(#2259 段ウ)', () => {
  const ready = { ...initialState, phase: 'ready' } as AppState;

  it('🔴 前と同じ字の断りがもう一度出たら、新しいエラーとして拾う', () => {
    const first = reduce(ready, { type: 'OP_FAILED', error: 'だめ' }).state;
    const mark = errorMark(first);
    const again = reduce(first, { type: 'OP_FAILED', error: 'だめ' }).state;
    expect(again.error, '前提: 同じ字').toBe(first.error);
    expect(newErrorSince(again, mark), '同じ字の 2 回目を「失敗していない」と読んだ').toBe('だめ');
  });

  it('対照: 何も起きていなければ null / 別の字なら拾う / 消えた(null・空)は拾わない', () => {
    const first = reduce(ready, { type: 'OP_FAILED', error: 'だめ' }).state;
    const mark = errorMark(first);
    expect(newErrorSince(first, mark)).toBeNull();
    expect(newErrorSince({ error: 'ちがう', errorSeq: first.errorSeq }, mark)).toBe('ちがう');
    expect(newErrorSince({ error: null, errorSeq: first.errorSeq + 1 }, mark)).toBeNull();
    expect(newErrorSince({ error: '', errorSeq: first.errorSeq + 1 }, mark)).toBeNull();
  });
});
