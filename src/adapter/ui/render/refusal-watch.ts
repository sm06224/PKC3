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

/** 🔴 いまの断りに入っている `lids` の物(純関数。`refusedSince` が真の時に呼ぶ)。 */
export function refusedLidsOf(st: RefusalView, lids: readonly string[]): string[] {
  const about = st.errorAbout?.lids ?? [];
  return lids.filter((l) => about.includes(l));
}

/**
 * `lids` の書込が断られたら 1 度だけ `onRefused` を呼ぶ。返り値で見張りを外す。
 * 🔴 `onRefused` には**断られた物だけ**を渡す(#2325、外部レビュー Q-047)── まとめて操作して一部だけ断られた時、
 *   呼び側が断られていない分の「元に戻す」を出し直せるように。
 */
export function watchRefusedWrite(
  dispatcher: Dispatcher,
  lids: readonly string[],
  onRefused: (refused: readonly string[]) => void,
): () => void {
  const seq0 = dispatcher.getState().errorSeq;
  let off: (() => void) | null = null;
  off = dispatcher.onState((st) => {
    if (off === null || !refusedSince(st, seq0, lids)) return;
    off();
    off = null;
    onRefused(refusedLidsOf(st, lids));
  });
  return () => {
    off?.();
    off = null;
  };
}

/** 書けた時だけ残す知らせの控え(`noticeUnlessRefused`)。⚠ 見張りの購読は張らない ── 照らし合わせは `settleRefusedNotices` が 1 か所で。 */
interface HeldNotice {
  readonly lids: readonly string[];
  readonly message: string;
  readonly seq0: number;
  readonly until: number;
}
let held: HeldNotice[] = [];

/**
 * 🔴 **書けた時だけ残る知らせ**: `say` で知らせを出し、`lids` の書込が断られたら札から取り下げる(状態の知らせも降ろす)。
 * 「元に戻す」を持たない知らせ(並べ替え・元に戻した後の知らせ・作った / 足した 等)の口。控えは `keepMs` で捨てる(札の寿命より長く)。
 * ⚠ 知らせごとに状態の購読を張らない(1 つの知らせのために 35 秒、全部の状態変化を聞くことになる)── 照らし合わせは
 *   `main.ts` の状態の購読が `settleRefusedNotices` を呼ぶ 1 か所で行う。
 * @param message `say` が出す字(取り下げは札がいまその字を出している時だけ)
 */
export function noticeUnlessRefused(
  dispatcher: Dispatcher,
  lids: readonly string[],
  message: string,
  say: () => void,
  keepMs = 35_000,
  now: number = Date.now(),
): void {
  if (lids.length > 0) held.push({ lids, message, seq0: dispatcher.getState().errorSeq, until: now + keepMs });
  say();
}

/**
 * 🔴 **状態が動いたたびに呼ぶ 1 か所**(`main.ts` の状態の購読)── 控えた知らせのうち、書いたノートが断られた物を取り下げる。
 * 控えが無ければ何もしない(ふだんは空)。⚠ 控えの期限が過ぎた物は捨てる。
 */
export function settleRefusedNotices(
  st: RefusalView & { readonly notice: string | null },
  dispatch: (action: { type: 'NOTICE_EXPIRED'; message: string }) => void,
  now: number = Date.now(),
): void {
  if (held.length === 0) return;
  const keep: HeldNotice[] = [];
  const refused: HeldNotice[] = [];
  for (const h of held) {
    if (h.until < now) continue;
    (refusedSince(st, h.seq0, h.lids) ? refused : keep).push(h);
  }
  held = keep;
  for (const h of refused) {
    if (st.notice === h.message) dispatch({ type: 'NOTICE_EXPIRED', message: h.message });
    withdrawShownNotice(h.message);
  }
}

/** 控えている知らせの数(test の観測点)。 */
export function heldNoticeCount(): number {
  return held.length;
}

/** 控えを全部捨てる(test の後始末)。 */
export function clearHeldNotices(): void {
  held = [];
}
