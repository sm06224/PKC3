/** @vitest-environment node */
/**
 * 🔴 #2259(外部レビュー Q-027): 同じ字のエラーが 2 回目からは画面にも記録にも出なかった。
 *   字だけで比べていた 3 か所(札を隠す記憶・記録を積む所・10 秒で降ろす時計)を「何回目の出来事か」で比べる。
 */
import { describe, expect, it } from 'vitest';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { initialState } from '../../src/adapter/state/app-state';
import {
  createErrorAutoHide,
  ERROR_REPEAT_GAP_MS,
  ErrorOccurrence,
} from '../../src/adapter/ui/render/status-lifetime';
import { ToastDismissal } from '../../src/adapter/ui/render/status-line';

describe('OP_FAILED は同じ字でも回を数える(#2259)', () => {
  it('🔴 同じ字の失敗が 2 回届くと errorSeq が 2 進む(字は同じ)', () => {
    const d = new Dispatcher({ ...initialState, phase: 'ready' });
    d.dispatch({ type: 'OP_FAILED', error: 'そこへは入れられません' });
    d.dispatch({ type: 'OP_FAILED', error: 'そこへは入れられません' });
    expect(d.getState().error).toBe('そこへは入れられません');
    expect(d.getState().errorSeq).toBe(2);
  });
});

describe('ErrorOccurrence(何回目の出来事か)', () => {
  it('🔴 札が降りた後(40 秒後)に同じ字で断られたら、新しい出来事として数える', () => {
    const o = new ErrorOccurrence();
    expect(o.observe('A', 1, 1_000)).toEqual({ no: 1, fresh: true });
    // 同じ state が何度流れて来ても数えない(state は操作のたびに流れる)
    expect(o.observe('A', 1, 5_000)).toEqual({ no: 1, fresh: false });
    expect(o.observe('A', 2, 41_000)).toEqual({ no: 2, fresh: true });
  });

  it('🔴 1 つの操作で続けて届いた同じ字(5 件まとめて移して 5 件とも断られた)は 1 回に畳む', () => {
    const o = new ErrorOccurrence();
    const fresh = [1, 2, 3, 4, 5].map((seq) => o.observe('A', seq, 10_000 + seq).fresh);
    expect(fresh).toEqual([true, false, false, false, false]);
    expect(o.observe('A', 6, 10_005 + ERROR_REPEAT_GAP_MS).fresh, '間を空けた次の操作を畳んだ').toBe(true);
  });

  it('字が変われば数える / 消えた後の同じ字も数える(メッセージの画面を開いた形)/ 消えている間は数えない', () => {
    const o = new ErrorOccurrence();
    expect(o.observe('A', 1, 0).fresh).toBe(true);
    expect(o.observe('B', 1, 1).fresh).toBe(true);
    expect(o.observe(null, 1, 2).fresh).toBe(false);
    expect(o.observe('B', 1, 3).fresh).toBe(true);
  });
});

describe('札を隠す記憶と 10 秒の時計も、回で比べる(#2259)', () => {
  it('🔴 降ろした字でも、新しい出来事なら出し直す', () => {
    const t = new ToastDismissal();
    const parts = { errorLine: 'エラー: A', progressLine: '' };
    expect(t.dismissError('エラー: A')).toBe(true);
    expect(t.apply(parts).errorLine, '降ろしたのに出ている').toBe('');
    t.revealError();
    expect(t.apply(parts).errorLine, '2 回目の出来事が出ない').toBe('エラー: A');
  });

  it('🔴 同じ字の 2 回目にも時計を掛け直す(掛けないと出たまま降りない)/ 同じ回は掛け直さない', () => {
    const timers: (() => void)[] = [];
    const expired: string[] = [];
    const h = createErrorAutoHide({
      isHeld: () => false,
      onExpire: (l) => void expired.push(l),
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => undefined,
    });
    h.track('エラー: A', 1);
    h.track('エラー: A', 1);
    expect(timers.length, '同じ回で時計を掛け直した').toBe(1);
    h.track('エラー: A', 2);
    expect(timers.length, '2 回目に時計を掛けていない').toBe(2);
    timers[0]!();
    expect(expired, '古い回の時計で降ろした').toEqual([]);
    timers[1]!();
    expect(expired).toEqual(['エラー: A']);
  });
});
