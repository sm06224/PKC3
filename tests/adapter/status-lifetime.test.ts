/** @vitest-environment happy-dom */
/**
 * 🔴 **画面下の知らせの寿命と、進行中の置き場**(#1017 C5。裁定 2026-10-02 の Q1 / Q2 / Q3)。
 *
 * 守るのは:
 * ① 結果の知らせは**数秒で消え**、注意・問題と**押す口を持つ知らせ**は消えない(Q1 / Q2)
 * ② 新しい知らせが来たら前の時計は捨てる(古い時計が新しい字を消さない / 寿命を縮めない)
 * ③ 進行中(`…`)は**別の欄**へ出て、知らせを消さず、終わりの合図か結果の知らせで空になる(Q3)
 * ④ 進行中は行の中で知らせより**先**に出て、読み上げの対象にならない
 * ⑤ 全体の処理を出す側の**全数**(下の表)が、終わりの合図を持っている
 *
 * ⚠ 守っていないもの:`main.ts` の配線(原文で pin する ── 弱い)と、実ブラウザでの見え方
 *   (`tests/smoke/copy-history.smoke.spec.ts` 等が道中で見る)。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialState, reduce } from '../../src/adapter/state/app-state';
import {
  composeStatusModel,
  stateSummary,
  type StatusLineParts,
} from '../../src/adapter/ui/render/status-line';
import {
  createStatusNotices,
  routeStatusText,
  LONG_PROGRESS_MS,
  STATUS_ACTION_VISIBLE_MS,
  STATUS_PROBLEM_VISIBLE_MS,
  STATUS_RESULT_VISIBLE_MS,
  createErrorAutoHide,
  type StatusNotices,
} from '../../src/adapter/ui/render/status-lifetime';
import { CORRUPT_REFUSAL } from '../../src/features/storage/db-corruption';
import type { StatusOptions } from '../../src/adapter/ui/render/status-notice';

/** 描いた回数・降ろした字・積んだ字を取る台。⚠ 描く側は `noticeLine()` を読む(本物の `paint` と同じ向き)。 */
function rig(over: { actionShown?: () => boolean; isHeld?: () => boolean } = {}) {
  const painted: Array<{ notice: string; progress: string }> = [];
  const expired: string[] = [];
  const posted: Array<{ text: string; opts: StatusOptions | undefined }> = [];
  const timers: number[] = [];
  let actionShown = false;
  const n: StatusNotices = createStatusNotices({
    post: (text, opts) => void posted.push({ text, opts }),
    paint: () => void painted.push({ notice: n.noticeLine(), progress: n.progressLine() }),
    paintActions: () => (over.actionShown ? over.actionShown() : actionShown),
    expire: (text) => void expired.push(text),
    isHeld: over.isHeld,
    // ⚠ 時計は vitest の偽物(`setTimeout`)をそのまま使う ── 渡された長さだけ控える
    setTimer: (fn, ms) => {
      timers.push(ms);
      return setTimeout(fn, ms);
    },
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });
  return {
    n,
    painted,
    expired,
    posted,
    timers,
    setAction: (v: boolean) => {
      actionShown = v;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Q1 結果の知らせは数秒で消える', () => {
  it('🔴 結果(既定)は MS 後に消え、消えるまでは出ている(対照群)', () => {
    const r = rig();
    r.n.show('コピーしました');
    expect(r.n.noticeLine()).toBe('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS - 1);
    expect(r.n.noticeLine(), '時間が来る前に消えた').toBe('コピーしました');
    vi.advanceTimersByTime(1);
    expect(r.n.noticeLine(), '時間が来たのに居座る').toBe('');
    expect(r.expired, 'state に載っている知らせを降ろす合図が出ていない').toEqual(['コピーしました']);
    // 消えた後の行は空の字で描き直される(他の欄に戻る)
    expect(r.painted.at(-1)).toEqual({ notice: '', progress: '' });
  });

  it('🔴 長さは 1 つの定数で、読み終える前に消えず、居座りもしない範囲', () => {
    const r = rig();
    r.n.show('コピーしました');
    expect(r.timers, '時計の長さが定数と違う').toEqual([STATUS_RESULT_VISIBLE_MS]);
    expect(STATUS_RESULT_VISIBLE_MS).toBeGreaterThanOrEqual(3000);
    expect(STATUS_RESULT_VISIBLE_MS).toBeLessThanOrEqual(10000);
  });

  it('🔴 積む口は結果にも通る(消えても一覧に在る)。⚠ 積むのは出す前', () => {
    const r = rig();
    r.n.show('コピーしました', { kind: 'result' });
    expect(r.posted).toEqual([{ text: 'コピーしました', opts: { kind: 'result' } }]);
  });

  it('🔴 注意・問題も自分で消える(2026-11-23。浮き札は作業中の画面に重なるので居座らない)── 結果(6 秒)より長い 10 秒。消えても state の知らせを降ろす合図が出る', () => {
    for (const kind of ['caution', 'problem'] as const) {
      const r = rig();
      r.n.show('保存できません', { kind });
      vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS + 1);
      expect(r.n.noticeLine(), `${kind} が結果と同じ 6 秒で消えた(読む時間が足りない)`).toBe('保存できません');
      vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS - STATUS_RESULT_VISIBLE_MS);
      expect(r.n.noticeLine(), `${kind} が時間で消えない(居座る)`).toBe('');
      expect(r.expired).toEqual(['保存できません']);
    }
    const ctl = rig();
    ctl.n.show('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS);
    expect(ctl.n.noticeLine(), '対照群が消えていない').toBe('');
  });

  it('🔴 保存データの確認へ送る断り書きは時間で消えない(押す口ごと無くなる)', () => {
    const r = rig();
    r.n.show(CORRUPT_REFUSAL, { kind: 'caution' });
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS * 10);
    expect(r.n.noticeLine()).toBe(CORRUPT_REFUSAL);
  });

  it('🔴 読んでいる間(isHeld が真)は時間が来ても消えず、離れたら(時間が来た瞬間の評価が偽になれば)消える', () => {
    let held = true;
    const r = rig({ isHeld: () => held });
    r.n.show('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS * 5);
    expect(r.n.noticeLine(), '載せている間に消えた').toBe('コピーしました');
    held = false;
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS);
    expect(r.n.noticeLine(), '離れても消えない').toBe('');
  });
});

describe('エラーの浮き札の自動で消える時計', () => {
  it('🔴 10 秒で降ろす / 字が変われば数え直す / 読んでいる間は降ろさない / 同じ字は 1 度だけ', () => {
    const expired: string[] = [];
    let held = false;
    const a = createErrorAutoHide({ onExpire: (l) => void expired.push(l), isHeld: () => held });
    a.track('エラー: A');
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS - 1);
    expect(expired).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(expired).toEqual(['エラー: A']);
    // 別のエラー: 数え直す(古い時計は止まる)
    a.track('エラー: B');
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS / 2);
    a.track('エラー: C');
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS - 1);
    expect(expired, 'B の古い時計が C を縮めた / B が降りた').toEqual(['エラー: A']);
    vi.advanceTimersByTime(2);
    expect(expired).toEqual(['エラー: A', 'エラー: C']);
    // 読んでいる間は降ろさない
    a.track('');
    a.track('エラー: D');
    held = true;
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS * 3);
    expect(expired).toEqual(['エラー: A', 'エラー: C']);
    held = false;
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS + 1);
    expect(expired.at(-1)).toBe('エラー: D');
    // 消えたら止まる
    a.track('エラー: E');
    a.track('');
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS * 2);
    expect(expired).not.toContain('エラー: E');
  });
});

describe('Q2 操作のボタンを持つ知らせは長め(30 秒)に残り、それでも消える(2026-11-23 ── 作業中の画面に居座らない)', () => {
  it('🔴 押す口が出ている結果は 30 秒は残り、30 秒で消える(結果の 6 秒では消えない)。⚠ 出す条件は status-open の描く関数の返り値', () => {
    const r = rig();
    r.setAction(true);
    r.n.show('「見積.pdf」を添付にしました');
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS - 1);
    expect(r.n.noticeLine(), '「開く」のある知らせが 30 秒の手前で消えた').toBe('「見積.pdf」を添付にしました');
    vi.advanceTimersByTime(1);
    expect(r.n.noticeLine(), '30 秒でも居座る').toBe('');
    expect(r.expired).toEqual(['「見積.pdf」を添付にしました']);
  });

  it('🔴 押す口が引っ込んでも、最初の 30 秒の時計はそのまま(状態の動きで寿命が延び縮みしない)', () => {
    const r = rig();
    r.setAction(true);
    r.n.show('「見積.pdf」を添付にしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS * 3);
    r.setAction(false);
    r.n.settle();
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS - STATUS_RESULT_VISIBLE_MS * 3 - 1);
    expect(r.n.noticeLine()).not.toBe('');
    vi.advanceTimersByTime(1);
    expect(r.n.noticeLine()).toBe('');
    expect(r.timers).toEqual([STATUS_ACTION_VISIBLE_MS]);
  });

  it('🔴 `settle` は時計を増やさない(1 本のまま)', () => {
    const r = rig();
    r.setAction(true);
    r.n.show('塊を動かしました');
    r.n.settle();
    r.n.settle();
    expect(r.timers, '時計が増えた').toEqual([STATUS_ACTION_VISIBLE_MS]);
  });

  it('🔴 `settle` を重ねても時計は 1 本のまま(寿命が延びない)', () => {
    const r = rig();
    r.n.show('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS - 10);
    r.n.settle();
    r.n.settle();
    vi.advanceTimersByTime(10);
    expect(r.n.noticeLine(), '状態が動くたびに寿命が延びた').toBe('');
    expect(r.timers).toHaveLength(1);
  });

  it('🔴 保存領域の点検への断り書きは、結果の種類で来ても消えない', () => {
    const r = rig();
    r.n.show(`${CORRUPT_REFUSAL}(open で検出: x)`);
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS * 100);
    expect(r.n.noticeLine(), '点検の入口がある断り書きが消えた').toContain(CORRUPT_REFUSAL);
  });
});

describe('新しい知らせが来たら、前の時計は捨てる', () => {
  it('🔴 古い時計が新しい字を消さない(字が違う)', () => {
    const r = rig();
    r.n.show('A');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS - 1000);
    r.n.show('B');
    vi.advanceTimersByTime(1000); // A の時計が鳴るはずだった時刻
    expect(r.n.noticeLine(), '古い時計が新しい字を消した').toBe('B');
    expect(r.expired, 'A が先に降ろされた').toEqual([]);
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS - 1000);
    expect(r.n.noticeLine()).toBe('');
    expect(r.expired).toEqual(['B']);
  });

  it('🔴 同じ字がもう一度来ても寿命は新しく数える(古い時計が縮めない)', () => {
    const r = rig();
    r.n.show('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS - 1000);
    r.n.show('コピーしました');
    vi.advanceTimersByTime(1000);
    expect(r.n.noticeLine(), '2 回目の寿命が最初の時計に縮められた').toBe('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS - 1000);
    expect(r.n.noticeLine()).toBe('');
  });

  it('🔴 消えない知らせ(注意)が来たら、前の結果の時計も止まる', () => {
    const r = rig();
    r.n.show('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS - 1);
    r.n.show('保存できません', { kind: 'problem' });
    vi.advanceTimersByTime(10);
    expect(r.n.noticeLine(), '前の結果の時計が注意を消した').toBe('保存できません');
  });

  it('🔴 押す口を持つ知らせの後に来た結果は、また消える側へ戻る', () => {
    const r = rig();
    r.setAction(true);
    r.n.show('塊を動かしました');
    r.setAction(false);
    r.n.show('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS);
    expect(r.n.noticeLine()).toBe('');
  });
});

describe('× で知らせを消す(2026-11-23。注意・問題・ボタン付きの知らせも消せる)', () => {
  it('🔴 注意の知らせ(次が来るまで残る)も dismiss で消え、state の知らせを降ろす合図が出て、描き直される', () => {
    const r = rig();
    r.n.show('保存先の空きが少なくなっています', { kind: 'caution' });
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS - 1);
    expect(r.n.noticeLine(), '前提: 注意は 10 秒の手前では出ている').toBe('保存先の空きが少なくなっています');
    const paints = r.painted.length;
    r.n.dismiss();
    expect(r.n.noticeLine()).toBe('');
    expect(r.expired).toEqual(['保存先の空きが少なくなっています']);
    expect(r.painted.length, '描き直されていない').toBeGreaterThan(paints);
  });

  it('🔴 操作のボタンを持つ知らせ(「元に戻す」等)も消せる ── 消すとボタンの出し入れ(paintActions)も走る', () => {
    let actions = 0;
    const r = rig({ actionShown: () => ((actions += 1), true) });
    r.n.show('本文の塊を動かしました');
    const before = actions;
    r.n.dismiss();
    expect(r.n.noticeLine()).toBe('');
    expect(actions, 'ボタンの出し入れが走っていない').toBeGreaterThan(before);
  });

  it('🔴 結果の時計は止まる(消した後に古い時計が走って二重に降ろさない)/ 進行中の欄は触らない', () => {
    const r = rig();
    r.n.show('書き出しています…');
    r.n.show('コピーしました');
    r.n.dismiss();
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS * 2);
    expect(r.expired, '時計が二重に降ろした').toEqual(['コピーしました']);
    expect(r.n.progressLine(), '進行中は結果の知らせが来た時点で終わる(別の話)').toBe('');
    const p = rig();
    p.n.show('書き出しています…');
    p.n.dismiss();
    expect(p.n.progressLine(), '× が進行中の欄を消した').toBe('書き出しています…');
  });

  it('知らせが無いときの dismiss は何も降ろさない', () => {
    const r = rig();
    r.n.dismiss();
    expect(r.expired).toEqual([]);
  });
});

describe('断られて取り消した操作の知らせを取り下げる(#2317、Q-024 の直し残し)', () => {
  it('🔴 札がその字を出していれば消し、時計も止める ── 状態へ降ろす合図(expire)は撃たない(押し口を簡易履歴へ残さない)', () => {
    let actions = 0;
    const r = rig({ actionShown: () => ((actions += 1), true) });
    r.n.show('1 件を「B」へ移しました');
    const before = actions;
    r.n.withdraw('1 件を「B」へ移しました');
    expect(r.n.noticeLine()).toBe('');
    expect(r.expired, '取り下げで expire を撃った(取り消した「元に戻す」が簡易履歴に残る)').toEqual([]);
    expect(actions, 'ボタンの出し入れが走っていない').toBeGreaterThan(before);
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS * 2);
    expect(r.expired, '止めたはずの時計が後から降ろした').toEqual([]);
  });

  it('⚠ 対照: 別の字に替わっていたら触らない / 空の字・知らせが無い時は何もしない', () => {
    const r = rig();
    r.n.show('1 件を「B」へ移しました');
    r.n.show('参照をコピーしました');
    r.n.withdraw('1 件を「B」へ移しました');
    expect(r.n.noticeLine()).toBe('参照をコピーしました');
    r.n.withdraw('');
    expect(r.n.noticeLine()).toBe('参照をコピーしました');
    const e = rig();
    e.n.withdraw('1 件を「B」へ移しました');
    expect(e.n.noticeLine()).toBe('');
  });
});

describe('Q3 全体の処理の進行中は別の欄', () => {
  it('🔴 進行中の字は進行中の欄に入り、知らせの欄には入らない。時間では消えない', () => {
    const r = rig();
    r.n.show('書き出しています…');
    expect(r.n.progressLine()).toBe('書き出しています…');
    expect(r.n.noticeLine(), '進行中が知らせの欄に入った').toBe('');
    expect(r.posted, '進行中を結果として積んだ').toEqual([]);
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS * 100);
    expect(r.n.progressLine(), '進行中が時間で消えた').toBe('書き出しています…');
  });

  it('🔴 終わりの合図(空の字)で進行中だけが空になる。知らせは巻き込まない', () => {
    const r = rig();
    r.n.show('コピーしました');
    r.n.show('書き出しています…');
    r.n.show('');
    expect(r.n.progressLine(), '終わりの合図で消えていない').toBe('');
    expect(r.n.noticeLine(), '終わりの合図が結果を巻き込んだ').toBe('コピーしました');
    expect(r.posted.map((p) => p.text), '空の字を積んだ').toEqual(['コピーしました']);
  });

  /**
   * 🔴 **結果 / 注意 / 問題の知らせは、進行中の終わりでもある**(#1305 の着地後レビュー)。
   * ⚠ 直す前は、成功の枝が `notify('')` を撃たない出す側(書き出し・取り込み・切り出し・文字起こし)で
   *   「…しています…」が「…しました」の隣に**居座った**。守るのは sink の側(出す側が撃ち忘れても)。
   */
  it.each([
    ['結果', undefined],
    ['注意', { kind: 'caution' as const }],
    ['問題', { kind: 'problem' as const }],
  ])('🔴 %s の知らせが来たら、進行中の欄も空になる(処理の終わりは結果で告げられる)', (_n, opts) => {
    const r = rig();
    r.n.show('PKC3 入り HTML を書き出しています…');
    expect(r.n.progressLine()).toBe('PKC3 入り HTML を書き出しています…'); // 前提(対照群)
    r.n.show('書き出しました', opts);
    expect(r.n.progressLine(), '終わりを告げる知らせが来ても進行中が居座った').toBe('');
    expect(r.n.noticeLine()).toBe('書き出しました');
  });

  /**
   * 🔴 **進行中が始まっても、残るはずの知らせは消えない**(別の欄)。
   * ⚠ 直す前は進行中の枝が `notice = ''` で消していた ── 「元に戻す」のボタンも注意も黙って消えた。
   */
  it('🔴 「移動を元に戻す」が出ている間に進行中が来ても、知らせもボタンも残る', () => {
    const r = rig();
    r.setAction(true);
    r.n.show('塊を動かしました');
    r.n.show('書き出しています…');
    expect(r.n.noticeLine(), '進行中が残るはずの知らせを消した').toBe('塊を動かしました');
    expect(r.n.progressLine()).toBe('書き出しています…');
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS - 1);
    expect(r.n.noticeLine(), '押す口を持つ知らせが 30 秒の手前で消えた').toBe('塊を動かしました');
  });

  it('🔴 注意の知らせも、進行中が始まっても消えない', () => {
    const r = rig();
    r.n.show('コピーできませんでした', { kind: 'caution' });
    r.n.show('取り込んでいます…');
    expect(r.n.noticeLine(), '進行中が注意を消した').toBe('コピーできませんでした');
  });

  it('🔴 進行中が始まっても、結果の知らせは自分の寿命で消え、進行中は残る', () => {
    const r = rig();
    r.n.show('コピーしました');
    r.n.show('取り込んでいます…');
    expect(r.n.noticeLine(), '進行中が前の知らせを置き換えた').toBe('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS);
    expect(r.n.noticeLine()).toBe('');
    expect(r.expired, '結果の時計が止められた').toEqual(['コピーしました']);
    expect(r.n.progressLine(), '結果の時計が進行中まで消した').toBe('取り込んでいます…');
  });

  it('🔴 終わりの合図は何も進行中でなくても害が無い', () => {
    const r = rig();
    r.n.show('コピーしました');
    r.n.show('');
    expect(r.n.noticeLine()).toBe('コピーしました');
    expect(r.n.progressLine()).toBe('');
  });

  it('🔴 行き先の判定 ── 進行中 / 終わり / 知らせ', () => {
    expect(routeStatusText('書き出しています…')).toBe('progress');
    expect(routeStatusText('取り込み中…(12 件を書き込んでいます)')).toBe('progress');
    expect(routeStatusText('')).toBe('progress-end');
    expect(routeStatusText('コピーしました')).toBe('notice');
    // 対照:途中に `…` があっても末尾でなければ結果(「…」を含む題名を結果に出す)
    expect(routeStatusText('「あ…い」を取り込みました')).toBe('notice');
  });
});

describe('行の組み立て ── 進行中は知らせより先に出て、読み上げの外', () => {
  const parts = (extra: Partial<StatusLineParts> = {}): StatusLineParts => ({
    phase: 'ready',
    statusBase: '',
    sync: '',
    portableAssetNote: '',
    persistState: '',
    savingLine: '',
    progressLine: '',
    noticeLine: '',
    errorLine: '',
    ...extra,
  });

  it('🔴 進行中が在れば知らせの前に出る(エラーの前でもある)', () => {
    const t = composeStatusModel(
      parts({ progressLine: '書き出しています…', noticeLine: 'コピーしました', errorLine: '⚠ エラー: x' }),
    ).toast;
    expect(t).toBe('書き出しています… — コピーしました — ⚠ エラー: x');
  });

  it('🔴 消えた後は他の欄(状態語 / 保存先)だけに戻る ── 状態は浮き札ではなく入口へ出る', () => {
    const m = composeStatusModel(parts({ phase: 'editing', statusBase: '保存先の注意' }));
    expect(m.toast).toBe('');
    expect(stateSummary(m.state)).toBe('編集中 / 保存先の注意');
  });

  it('🔴 進行中は読み上げに入らない(知らせとエラーだけ)', () => {
    const m = composeStatusModel(parts({ progressLine: '書き出しています…', noticeLine: 'コピーしました' }));
    expect(m.live, '読み上げが進行中を含んでいる').toBe('コピーしました');
    expect(m.toast).toBe('書き出しています… — コピーしました');
    // 進行中だけのとき、読み上げは空
    const only = composeStatusModel(parts({ progressLine: '書き出しています…' }));
    expect(only.live, '進行中だけで読み上げが起きる').toBe('');
    expect(only.toast).toBe('書き出しています…');
  });
});

describe('reducer: NOTICE_EXPIRED', () => {
  const withNotice = (message: string) =>
    reduce(initialState, { type: 'OP_NOTICE', message, open: 'x', createDate: '2026-10-15' }).state;

  it('🔴 載っている知らせと同じ字なら降ろす(身元の組も)', () => {
    const s = reduce(withNotice('見つかりませんでした'), {
      type: 'NOTICE_EXPIRED',
      message: '見つかりませんでした',
    }).state;
    expect(s.notice).toBeNull();
    expect(s.noticeOpen).toBeNull();
    expect(s.noticeCreate).toBeNull();
  });

  it('🔴 字が違うなら何もしない(古い時計が、後から来た別の知らせを降ろさない)', () => {
    const before = withNotice('B');
    const after = reduce(before, { type: 'NOTICE_EXPIRED', message: 'A' }).state;
    expect(after, '別の知らせを降ろした').toBe(before);
  });
});

describe('main.ts の配線(原文 pin ── 弱い。`main.ts` は走らないため)', () => {
  const code = readFileSync('src/main.ts', 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .join('\n');

  it('🔴 時間が切れた知らせは state からも降ろす(NOTICE_EXPIRED)', () => {
    expect(code).toContain("dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message: text })");
  });

  it('🔴 降ろされたら出した字の記憶も捨てる(同じ字の知らせがもう一度来ても出る)', () => {
    expect(code).toMatch(/if \(state\.notice === null\) noticeShown = null;/);
  });

  it('🔴 状態が動いたら寿命を見直す(押す口が引っ込んだ知らせは、そこから数える)', () => {
    expect(code).toContain('statusNotices?.settle();');
  });

  it('🔴 行へ進行中の欄を渡している', () => {
    expect(code).toContain('progressLine: progress,');
  });
});

/**
 * 🔴 **全体の処理の出す側の全数**(#1017 C5 Q3)。
 *
 * ⚠ 出す側は `…` で終わる字を `notify` / `showStatus` へ渡す形で書く ── その形が `progressLine` へ
 *   行く唯一の入口である(`routeStatusText`)。**足した人が「終わりの合図」を忘れる**と、失敗の回に
 *   「…」が居座る(#1017 C5 の直す前の症状)。だから**出す側を表で数え**、表に無い出す側が
 *   増えたら落ちる / 表の側が**終わりの合図(`notify('')` 系)**を持っていることを見る。
 *
 * 局所の進行中(設定の画面・本文・ボタンの字)は対象外 ── `textContent` に直に書く物で、
 * `notify` / `showStatus` を通らない(下の走査はその呼び出しだけを拾う)。
 */
/**
 * 🔴 **待たされた処理の結果は長く残す**(#2138 ⑦)── 「PNG 画像で書き出す」は実機で 15〜20 秒かかり、
 * その後の結果(書き出しました: …)が 6 秒で消えて「成功したのか分からない」と報告された。
 */
describe('待たされた処理の結果', () => {
  it('🔴 進行中を LONG_PROGRESS_MS 以上出した後の結果は 30 秒残り、6 秒では消えない', () => {
    const r = rig();
    r.n.show('画像にしています…');
    vi.advanceTimersByTime(LONG_PROGRESS_MS + 500);
    r.n.show('書き出しました: 「a.png」 画像 1 枚');
    expect(r.n.progressLine(), '結果で進行中が空にならない').toBe('');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS + 100);
    expect(r.n.noticeLine(), '待たされた処理の結果が 6 秒で消えた').toBe('書き出しました: 「a.png」 画像 1 枚');
    vi.advanceTimersByTime(STATUS_ACTION_VISIBLE_MS);
    expect(r.n.noticeLine()).toBe('');
  });

  it('🔴 進行中の字が変わっても(何枚目か)数え直さない', () => {
    const r = rig();
    r.n.show('画像にしています…');
    vi.advanceTimersByTime(LONG_PROGRESS_MS - 500);
    r.n.show('画像にしています…(2 / 3 枚)');
    vi.advanceTimersByTime(1000);
    r.n.show('書き出しました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS + 100);
    expect(r.n.noticeLine()).toBe('書き出しました');
  });

  it('対照群: すぐ終わった処理の結果・進行中の無い結果は今までどおり 6 秒で消える。次の結果へ持ち越さない', () => {
    const r = rig();
    r.n.show('画像にしています…');
    vi.advanceTimersByTime(500);
    r.n.show('画像でコピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS + 100);
    expect(r.n.noticeLine()).toBe('');
    // 長く待った処理の結果の後に来た、進行中の無い結果は 6 秒
    r.n.show('画像にしています…');
    vi.advanceTimersByTime(LONG_PROGRESS_MS + 500);
    r.n.show('書き出しました');
    r.n.show('コピーしました');
    vi.advanceTimersByTime(STATUS_RESULT_VISIBLE_MS + 100);
    expect(r.n.noticeLine(), '前の「待たされた」を持ち越した').toBe('');
  });

  it('🔴 待たされた後の失敗も 30 秒残る(理由を読む前に消えない)。× では消せる', () => {
    const r = rig();
    r.n.show('画像にしています…');
    vi.advanceTimersByTime(LONG_PROGRESS_MS + 500);
    r.n.show('画像にできませんでした: x', { kind: 'problem' });
    vi.advanceTimersByTime(STATUS_PROBLEM_VISIBLE_MS + 100);
    expect(r.n.noticeLine()).toBe('画像にできませんでした: x');
    r.n.dismiss();
    expect(r.n.noticeLine()).toBe('');
  });
});

describe('全体の処理の出す側の全数', () => {
  const strip = (f: string): string =>
    readFileSync(f, 'utf8')
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
      .join('\n');

  /** file → [始まりの字(原文にこの形で在る)の数, 終わりの合図の形] */
  const SITES: ReadonlyArray<{
    file: string;
    /** 進行中を出す呼び出し(原文の断片)。 */
    starts: readonly string[];
    /** 終わりの合図(原文の断片)。 */
    end: RegExp;
  }> = [
    {
      file: 'src/adapter/ui/actions/export-archive.ts',
      starts: [
        'deps.notify?.(EXPORT_STARTING[kind]);',
        'deps.notify?.(`${target.app} で書き出しています…`);',
        // 🔴 #1455 (b): PC のフォルダへ。終わりの合図は失敗の枝の `notify?.('')`(成功は結果の字で置き換わる)
        "deps.notify?.('Markdown をフォルダに書き出しています…');",
      ],
      end: /deps\.notify\?\.\(''\)/,
    },
    {
      file: 'src/adapter/ui/actions/export-portable.ts',
      starts: ["deps.notify('PKC3 入り HTML を書き出しています…');"],
      end: /deps\.notify\(''\)/,
    },
    {
      file: 'src/adapter/ui/actions/import-pkc2.ts',
      starts: ["deps.notify?.('取り込み中…(ファイルを読んでいます)');", 'deps.notify?.(`取り込み中…(${rows.length} 件を書き込んでいます)`);'],
      end: /deps\.notify\?\.\(''\)/,
    },
    {
      // #2000 段 2: 差分ファイルの書き出し・取り込み。終わりの合図は失敗の枝の `notify?.('')`(成功は結果の字で置き換わる)
      file: 'src/adapter/ui/actions/sync-diff.ts',
      starts: ["deps.notify?.('差分を書き出しています…');", "deps.notify?.('取り込み中…(差分ファイルを読んでいます)');"],
      end: /deps\.notify\?\.\(''\)/,
    },
    {
      // #2152 段 3-A: 大型添付のパックの書き出し・取り込み。終わりの合図は失敗の枝の `notify('')`(成功は結果の字で置き換わる)
      file: 'src/adapter/ui/actions/sync-assets.ts',
      starts: ["deps.notify('大型添付をまとめています…');", "deps.notify('取り込み中…(添付のパックを読んでいます)');"],
      end: /deps\.notify\(''\)/,
    },
    {
      file: 'src/adapter/ui/actions/capture-trim.ts',
      starts: ["deps.notify('切り出しています…');"],
      end: /deps\.notify\(''\)/,
    },
    {
      // ⚠ #952 A1: 動画から音だけ / 絵だけを取り出している間。失敗の枝は `finally` の `notify('')`、成功は結果の字で置き換わる
      file: 'src/adapter/ui/actions/capture-extract.ts',
      starts: ["deps.notify('取り出しています…');"],
      end: /deps\.notify\(''\)/,
    },
    {
      file: 'src/adapter/ui/actions/capture-transcribe.ts',
      // ⚠ 台帳 #1852 O1 / 依頼 149: 長い録音の「N / M」を同じ出す所から言う(`progress(more)` ── 出す側は 1 つのまま)
      starts: ['deps.notify(`「${item.name}」を文字にしています…(${ready.part.label}の一式${more})`);'],
      end: /deps\.notify\(''\)/,
    },
    {
      file: 'src/adapter/ui/actions/selfhost.ts',
      starts: ["deps.notify('自分のパソコンで動かす zip を作っています…');"],
      end: /finally \{[\s\S]*deps\.notify\(''\)/,
    },
    {
      // ⚠ #1652 4: 添付を入れている間の進み具合(1 枚目に 1 秒かかったときだけ)。最後の 1 枚の後に空へ戻す
      file: 'src/adapter/ui/actions/attach.ts',
      starts: ['notify(`『${name}』を入れています…(${n}/${total})`);'],
      end: /if \(showProgress && n === total\) notify\(''\)/,
    },
    {
      file: 'src/adapter/platform/view-window.ts',
      starts: ['deps.notify?.(VIEW_WINDOW_OPENING);'],
      end: /deps\.notify\?\.\(''\)/,
    },
    {
      file: 'src/adapter/ui/actions/binder.ts',
      starts: ['services.showStatus?.(`外部の画像 ${urls.length} 枚を取りに行っています…`);'],
      end: /services\.showStatus\?\.\(''\)/,
    },
  ];

  it('🔴 表の出す側は、始まりの字と終わりの合図を持つ', () => {
    for (const s of SITES) {
      const code = strip(s.file);
      for (const start of s.starts) {
        expect(code, `${s.file}: 表の始まりが原文に無い(直したなら表も直す): ${start}`).toContain(start);
      }
      expect(code, `${s.file}: 終わりの合図が無い(失敗の回に進行中が居座る)`).toMatch(s.end);
    }
  });

  it('🔴 `…` つきの字を notify / showStatus へ渡す呼び出しは、src のどこにも表の外に増えていない', () => {
    const files = readdirRecursive('src').filter((f) => f.endsWith('.ts'));
    // 字面(`…` を含む)か、進行中の字を持つ定数 2 つ(`EXPORT_STARTING` / `VIEW_WINDOW_OPENING`)を渡す呼び出し
    const call =
      /\b(?:notify|showStatus|say)\??\.?\(\s*(?:`[^`]*…[^`]*`|'[^']*…[^']*'|"[^"]*…[^"]*"|EXPORT_STARTING\[kind\]|VIEW_WINDOW_OPENING)\s*\)/g;
    const perFile = new Map<string, number>();
    for (const f of files) {
      const n = [...strip(f).matchAll(call)].length;
      if (n > 0) perFile.set(f, n);
    }
    const expected = new Map<string, number>();
    for (const s of SITES) expected.set(s.file, s.starts.length);
    expect(Object.fromEntries([...perFile].sort()), '表に無い出す側が増えた / 減った(表と終わりの合図を直す)').toEqual(
      Object.fromEntries([...expected].sort()),
    );
    // 空振り防止:合計が 15(表の始まりの数。#2000 段 2 の差分ファイルで +2、#1455 (b) で +1、#1652 4 で +1、#952 A1 で +1、#2152 の添付のパックで +2)。⚠ 0 件なら走査が何も見ていない
    expect([...perFile.values()].reduce((a, b) => a + b, 0)).toBe(17);
  });
});

function readdirRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...readdirRecursive(p));
    else out.push(p);
  }
  return out;
}
