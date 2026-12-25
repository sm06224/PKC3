/**
 * 🔴 **先に「…しました」と言った書込が、保存側に断られたかを見張る 1 本**(#2319、#2317 と同じ形の残り)。
 *
 * 画面は保存側の返事を待たずに動き、「ゴミ箱へ移しました」「題名を…に変えました」「コピーしました」と言う(楽観)。
 * 保存側が断ると `store-effects.ts` が赤い字を出すが、⚠ 直す前は先に出した知らせと「元に戻す」が残り、赤い字(10 秒)が
 * 降りた後も「…しました」だけの札が 30 秒まで残った(開発版の形の実ブラウザで再現)。
 *
 * 🔑 断りは**どのノートの書込か**を `errorAbout` に控える(`OP_FAILED` / `SYS_ERROR` の `lids`)── ここは自分の書いたノートが
 *   入っている断りだけを拾う(字で比べない。別の操作の断り・前からあった断りでは取り下げない)。
 * ⚠ 呼ぶ側は知らせを出す**前に**番号の控えを取る(撃った後の断りだけを数える)── `watchRefusedWrite` が呼ばれた時点が控え。
 */
import type { Dispatcher } from '@adapter/state/dispatcher';
import { withdrawShownNotice } from './notice-withdraw';

/** 状態のうち、ここが読む所。 */
interface RefusalView {
  readonly errorSeq: number;
  readonly errorAbout: { readonly seq: number; readonly lids: readonly string[] } | null;
}

/** 🔴 控えの後に出た断りが、`lids` のどれかの書込のものか(純関数)。 */
export function refusedSince(st: RefusalView, seq0: number, lids: readonly string[]): boolean {
  const a = st.errorAbout;
  if (a === null || st.errorSeq === seq0 || a.seq !== st.errorSeq) return false;
  return a.lids.some((l) => lids.includes(l));
}

/** `lids` の書込が断られたら 1 度だけ `onRefused` を呼ぶ。返り値で見張りを外す。 */
export function watchRefusedWrite(dispatcher: Dispatcher, lids: readonly string[], onRefused: () => void): () => void {
  const seq0 = dispatcher.getState().errorSeq;
  let off: (() => void) | null = null;
  off = dispatcher.onState((st) => {
    if (off === null || !refusedSince(st, seq0, lids)) return;
    off();
    off = null;
    onRefused();
  });
  return () => {
    off?.();
    off = null;
  };
}

/**
 * 🔴 **書けた時だけ残る知らせ**: `say` で知らせを出し、`lids` の書込が断られたら札から取り下げる(状態の知らせも降ろす)。
 * 「元に戻す」を持たない知らせ(並べ替え・元に戻した後の知らせ等)の口。見張りは `keepMs` で外す(札の寿命より長く)。
 * @param message `say` が出す字(取り下げは札がいまその字を出している時だけ)
 */
export function noticeUnlessRefused(
  dispatcher: Dispatcher,
  lids: readonly string[],
  message: string,
  say: () => void,
  keepMs = 35_000,
): void {
  if (lids.length === 0) {
    say();
    return;
  }
  const off = watchRefusedWrite(dispatcher, lids, () => {
    clearTimeout(timer);
    if (dispatcher.getState().notice === message) dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message });
    withdrawShownNotice(message);
  });
  const timer = setTimeout(off, keepMs);
  say();
}
