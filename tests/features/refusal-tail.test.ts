/**
 * 🔴 前置きの後ろに付いたアプリの断りの理由は、詳細メッセージ画面でも切らない(#2309、外部レビュー Q-025)。
 *
 * 守るもの:
 * - 「フォルダへ移せませんでした(…): 」+ ゴミ箱を通る輪の断り(80 字超)が、全文のままメッセージに残る(直す前は 80 字で切れた)
 * - 対照: 上限と括弧の潰しは外さない ── 前置きの題名(user の字)は伏せる / 生の例外の字は今までどおり切る /
 *   理由の途中で終わる字・後ろに字が続く字は通さない
 * - 抜けの見張り: worker 側で投げる、差し込みの無い日本語の断りのうち 44 字以上は全部表に載っている
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_REFUSAL_REASONS, fixedHeadOfOpError, fixedTailOfOpError, moveRefusedText } from '../../src/features/message/caution-events';
import { MAX_MESSAGE_TEXT_LENGTH, sanitizeMessageText } from '../../src/features/message/message-log';
import { TRASH_CYCLE_REASON } from '../../src/features/relation/tree';

const MOVE_PREFIX = 'フォルダへ移せませんでした(画面は元の場所に戻しました): ';

/** `main.ts` の OP_FAILED の積み口と同じ組み立て(頭の表 → 終わりの表)。 */
const stored = (error: string): string => sanitizeMessageText(error, fixedHeadOfOpError(error), fixedTailOfOpError(error) ?? '');

describe('#2309 前置きの後ろの断りの理由(Q-025)', () => {
  it('🔴 ゴミ箱を通る輪の断り: 前置きと合わせて 80 字を超えても、次にすることまで残る', () => {
    const error = MOVE_PREFIX + TRASH_CYCLE_REASON;
    expect(Array.from(error).length, '前提: 80 字を超える').toBeGreaterThan(MAX_MESSAGE_TEXT_LENGTH);
    expect(stored(error)).toBe(error);
    expect(stored(error)).toContain('移せるようになります');
  });

  it('🔴 対照: 表が無ければ(直す前)80 字で切れて、次にすることが落ちる ── この test は直す前の形を見る', () => {
    const cut = sanitizeMessageText(MOVE_PREFIX + TRASH_CYCLE_REASON, fixedHeadOfOpError(MOVE_PREFIX + TRASH_CYCLE_REASON));
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toContain('移せるようになります');
  });

  it('🔴 対照: 前置きに入った user の字(「」の題名)は伏せる / 理由の後ろに字が続けば通さない', () => {
    const titled = `「秘密の計画」を移せませんでした: ${TRASH_CYCLE_REASON}`;
    expect(stored(titled)).toBe(`「…」を移せませんでした: ${TRASH_CYCLE_REASON}`);
    const after = `${MOVE_PREFIX}${TRASH_CYCLE_REASON}(生の例外 SQLITE_ERROR near "秘密の題名": syntax error)`;
    expect(fixedTailOfOpError(after)).toBeUndefined();
    expect(Array.from(stored(after)).length).toBeLessThanOrEqual(MAX_MESSAGE_TEXT_LENGTH + 1);
  });

  it('🔴 #2323(Q-048): 移動の断りの頭の題名は、記録では「…」に伏せ、次にすることは最後まで残す', () => {
    const error = moveRefusedText('とても長い題名のフォルダでして二十四字を超えてしまうもの', TRASH_CYCLE_REASON);
    expect(error.startsWith('「とても長い題名のフォルダでして二十四字を超えてし…」をフォルダへ移せませんでした')).toBe(true);
    const kept = stored(error);
    expect(kept.startsWith('「…」をフォルダへ移せませんでした'), '記録に題名が残っている').toBe(true);
    expect(kept).toContain('移せるようになります');
    expect(moveRefusedText('', 'x'), '題名が空なら題名を置かない').toBe('フォルダへ移せませんでした(画面は元の場所に戻しました): x');
  });

  it('🔴 対照: 生の例外の字は今までどおり切る(表に無い字)', () => {
    const raw = MOVE_PREFIX + 'NotReadableError: '.repeat(10);
    expect(fixedTailOfOpError(raw)).toBeUndefined();
    expect(stored(raw).endsWith('…')).toBe(true);
  });

  it('表の字は差し込みを持たず、どれも src に在る(古い字を残さない)', () => {
    const corpus = srcCorpus();
    for (const r of APP_REFUSAL_REASONS) {
      expect(r, r).not.toContain('${');
      expect(corpus.includes(r) || corpus.includes(r.slice(0, 20)), `src に無い: ${r}`).toBe(true);
    }
  });

  it('🔴 抜けの見張り: worker 側で投げる、差し込みの無い日本語の断りのうち 44 字以上は、全部表に載っている', () => {
    const missing = workerRefusals().filter((t) => Array.from(t).length >= 44 && !APP_REFUSAL_REASONS.includes(t));
    expect(missing).toEqual([]);
    // 検査の空振り防止: 数えた物が在る(ゴミ箱を通る輪の旧い断りの形も含めて 9 件ある)
    expect(workerRefusals().filter((t) => Array.from(t).length >= 44).length).toBeGreaterThanOrEqual(9);
  });
});

function walk(dir: string, out: string[]): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** src の .ts を、コメント行を剥がして `'…' + '…'` の継ぎを 1 つの字にして読む。 */
function srcCorpus(): string {
  return walk('src', [])
    .map((p) => readFileSync(p, 'utf8'))
    .join('\n')
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
    .join('\n')
    .replace(/'\s*\+\s*\n?\s*'/g, '');
}

/** worker 側(`src/adapter/platform`)の `throw new Error('…' + '…')` の、日本語を含む固定の字。 */
function workerRefusals(): string[] {
  const out: string[] = [];
  const pat = /throw new Error\(\s*((?:'(?:[^'\\\n]|\\.)*'\s*\+?\s*)+)\s*[,)]/g;
  for (const p of walk('src/adapter/platform', [])) {
    const s = readFileSync(p, 'utf8');
    for (const m of s.matchAll(pat)) {
      const t = [...m[1]!.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)].map((x) => x[1]!.replace(/\\'/g, "'").replace(/\\\\/g, '\\')).join('');
      if (/[ぁ-んァ-ン一-龥]/.test(t)) out.push(t);
    }
  }
  return out;
}
