/**
 * 🔴 **知らせの隣の「開く」を出し入れする**(#668 A。PR #667 の着地前レビュー)。
 *
 * ## なぜ要るか
 *
 * 添付を取り込んだのに本文へ入れられなかった回(開いているのがフォルダ等)は、
 * 読んでいた物を開いたまま「「見積.pdf」を添付にしました(…本文には入れていません)」
 * と言う ── ⚠ そのとき**その添付へ行く道が画面のどこにも無かった**。一覧は絞りで
 * 隠れていることがあり(#668 D で添付の作成は絞りを外さなくなった)、user は
 * 作られた物を**探す**ことになる。🔑 だから知らせの隣に「開く」を置く。
 *
 * ## ⚠ なぜ `main.ts` に書かないか
 *
 * `main.ts` は**どの test からも実行されない**(CLAUDE.md §2「どの test からも
 * 実行されない file に、判断を書かない」)。出す / 畳むの判断はここに置き、
 * `main.ts` は配線だけにする。
 *
 * ## 🔴 畳む条件は 3 つ。どれか 1 つでも当たれば畳む
 *
 * | 条件 | なぜ |
 * |---|---|
 * | 身元が無い(`noticeOpen === null`) | 添えていない知らせに押す口を残さない |
 * | **もうそれを開いている** | 開いている物を「開く」と言わない(押しても何も起きない口を出さない) |
 * | **字が別の知らせに上書きされた** | 「コピーしました」の隣に前の添付の「開く」が残ると、user は**コピーした物が開く**と読む |
 *
 * 🔑 押した先は `select-entry` の受け手(`binder.ts`)── 実行の口を新しく作らない(§7)。
 *   だから書くのは `data-pkc-entry`(受け手が読む属性)と `hidden` の 2 つだけ。
 *
 * 🔴 **押す口を出したかを返す**(#1017 C5 Q2)。⚠ 操作のボタンを持つ知らせは**自動で消さない**
 *   (`status-lifetime.ts`)── 「持つか」の判定をこの 3 つ(開く / 元に戻す / ノートを作る)の
 *   **出す条件そのもの**から取る。字の一致を別の場所で書き直さない(判定が 2 か所に生えない)。
 */

import { recoveryLine } from '@features/capture/capture-journal';
import { isCorruptRefusalLine } from '@features/storage/db-corruption';
import { PDF_SAVED_NOTICE_TAIL } from '@features/pdf/pdf-attachments';

export interface StatusOpenState {
  /** 「開く」で出す物の lid(`OP_NOTICE` の `open`)。 */
  readonly noticeOpen: string | null;
  readonly selectedLid: string | null;
  /** state が持つ知らせの字(`shownLine` と比べて、上書きされたかを見る)。 */
  readonly notice: string | null;
}

/**
 * @param btn `shell.ts` が 1 度だけ組んだ押し口(`data-pkc-field="status-open"`)
 * @param shownLine いま状態の行に出ている知らせの字(`main.ts` の `noticeLine`)。
 *   ⚠ state の `notice` と食い違っていたら、字だけの知らせ(`showStatus`)が
 *   上書きした後である ── そのときは畳む
 */
export function paintStatusOpen(
  btn: HTMLElement,
  state: StatusOpenState,
  shownLine: string,
): boolean {
  const lid = state.noticeOpen;
  const show = lid !== null && state.selectedLid !== lid && state.notice === shownLine;
  if (show) btn.setAttribute('data-pkc-entry', lid);
  else btn.removeAttribute('data-pkc-entry');
  // ⚠ 同じ値を書き直さない(状態の行は打鍵ごとに描き直される)
  if (btn.hidden !== !show) btn.hidden = !show;
  return show;
}

/**
 * 🔴 **PDF を新しい添付にした知らせの隣の「参照をコピー」を出し入れする**(Gemini 裁定 = #1163 の依頼 34 の Q4、#1626)。
 *
 * 窓で抜き出した・並べ替えた PDF を保存すると、知らせには「そのノートを開く」しか無く、本文に貼るには
 * 「開く → 参照をコピー → 貼る先へ移る」と手順が多かった。知らせに「参照をコピー」を並べ、貼りたいノートで貼るだけにする。
 * 🔑 出す条件は 2 つ ── ①「開く」の身元(`noticeOpen`)がある ②いま画面に出ている 1 行が、その保存の知らせそのもの
 *   (`PDF_SAVED_NOTICE_TAIL` で終わる)。別の知らせが上書きしたら畳む(「開く」と同じ作法)。
 * 🔑 押した先は `copy-entry-ref` の受け手(`binder.ts`。右の列・右クリックの「参照をコピー」と同じ 1 本)── 書くのは
 *   `data-pkc-entry`(受け手が読む lid)と `hidden` だけ。押し先のノートが開いていても出す(貼るのは別のノートだから)。
 * @returns 出したか(⚠ 自動で消える時計の判定は「開く」が持つ ── 同じ条件で出るので重ねて数えない)
 */
export function paintStatusCopyRef(
  btn: HTMLElement,
  state: StatusOpenState,
  shownLine: string,
): boolean {
  const lid = state.noticeOpen;
  const show = lid !== null && state.notice === shownLine && shownLine.endsWith(PDF_SAVED_NOTICE_TAIL);
  if (show) btn.setAttribute('data-pkc-entry', lid);
  else btn.removeAttribute('data-pkc-entry');
  if (btn.hidden !== !show) btn.hidden = !show;
  return show;
}

/**
 * 🔴 **断り書きの隣の「保存領域の点検を開く」を出し入れする**(#1010 B)。
 *
 * 保存が止まったとき画面の下の 1 行に出る「保存されている中身の一部が読み込めません…」は
 * この物語の出発点なのに、**押しても設定へ飛ばなかった**(字を読んで、自分で「システム」を
 * 開き、「保存領域」まで探す必要があった)。
 *
 * 🔑 出す条件は 1 つ ── **いま画面に出ている 1 行が、その断り書きを含む**こと。
 *   別の知らせが上書きしたら(字が変わるので)その瞬間に畳む = 「コピーしました」の隣に
 *   点検の入口が残らない(「開く」と同じ作法)。
 * 🔑 押した先は `open-storage-check` の受け手(`binder.ts`)── 書くのは `hidden` だけ。
 *
 * @param text いま状態の行に出ている字の全部(`composeStatusModel` の `toast`)
 */
export function paintStatusRescue(btn: HTMLElement, text: string): void {
  const show = isCorruptRefusalLine(text);
  if (btn.hidden !== !show) btn.hidden = !show;
}

/**
 * 🔴 **保存領域が使えない警告の隣の「バックアップを書き出す」を出し入れする**(#1038 D1)。
 * 🔑 出す条件は 1 つ ── 警告が立っていること(`severe`。持ち主は `storage-notice.ts` の `isStorageFallback`)。
 * 🔑 押した先は `export-archive` の受け手(`binder.ts`)── 書くのは `hidden` だけ。
 */
export function paintStatusBackup(btn: HTMLElement, severe: boolean): void {
  if (btn.hidden !== !severe) btn.hidden = !severe;
}

/**
 * 🔴 **見つからないノートの知らせの隣の「ゴミ箱を開く」を出し入れする**(#1648)。
 *
 * リンクを押したら「リンク先のノートが見つかりません(ゴミ箱にあれば戻せます。…)」と出るが、
 * ゴミ箱は左のペインの「フォルダ」のいちばん下で、字だけでは辿りにくかった。
 * 🔑 出す条件は 1 つ ── **いま画面に出ている 1 行が、その手掛かり(「ゴミ箱にあれば戻せます」)を含む**こと。
 *   別の知らせが上書きしたら(字が変わるので)その瞬間に畳む(`paintStatusRescue` と同じ作法)。
 * 🔑 押した先は `show-trash` の受け手(`binder.ts`)── 書くのは `hidden` だけ。
 */
export const MISSING_NOTE_LINE_HINT = 'ゴミ箱にあれば戻せます';

export function paintStatusTrash(btn: HTMLElement, text: string): void {
  const show = text.includes(MISSING_NOTE_LINE_HINT);
  if (btn.hidden !== !show) btn.hidden = !show;
}

/**
 * 🔴 **途中で終わった録音・録画への入口を出し入れする**(#1985 項目 2。静かな 1 行)。
 * 復元できる区間が 1 件以上あるときだけ出す(0 件なら字も空にする ── 畳んだ物の字が状態の行を見る検査に拾われない)。
 * 🔑 押した先は `open-capture-recovery` の受け手(`binder.ts`)。ここが書くのは `hidden` と字だけ。
 */
export function paintStatusCaptureRecovery(btn: HTMLElement, count: number): void {
  const label = recoveryLine(count);
  const hide = count <= 0;
  if (btn.hidden !== hide) btn.hidden = hide;
  if (btn.textContent !== label) btn.textContent = label;
}

/**
 * 🔴 **端末間の同期が「パスフレーズを入れる」で止まっているときの入口を出し入れする**(#2000 段 4b-B)。
 * 止まっている間だけ出す(止まっていなければ字も空にする ── 畳んだ物の字が状態の行を見る検査に拾われない)。
 * 🔑 押した先は `open-sync-e2e-settings` の受け手(`binder.ts`)。ここが書くのは `hidden` と字だけ。
 * @param label `null` = 出さない / それ以外 = ボタンの字(暗号化キーが未作成なら「暗号化を設定する」、開くだけなら「パスフレーズを入れる」)
 */
export function paintStatusSyncUnlock(btn: HTMLElement, label: string | null): void {
  const hide = label === null;
  if (btn.hidden !== hide) btn.hidden = hide;
  const text = label ?? '';
  if (btn.textContent !== text) btn.textContent = text;
}

/**
 * 🔴 **端末間の同期の即応の入口を出し入れする**(#2151)。接続している間だけ「今すぐ同期」「同期の詳細」を出す。
 * 同期している最中は「今すぐ同期」を押せなくする(二重に押しても回は 1 つだが、押せた手応えが無いボタンを置かない)。
 */
export function paintStatusSyncQuick(now: HTMLButtonElement, detail: HTMLElement, state: { readonly available: boolean; readonly running: boolean }): void {
  const hide = !state.available;
  if (now.hidden !== hide) now.hidden = hide;
  if (detail.hidden !== hide) detail.hidden = hide;
  const disabled = hide || state.running;
  if (now.disabled !== disabled) now.disabled = disabled;
}

export interface StatusUndoState {
  /** 直前の塊の移動を戻す材料(`lastMove`)。`null` = 戻す物が無い。 */
  readonly lastMove: object | null;
  readonly notice: string | null;
  /**
   * 🔴 **直前に足した行を戻す材料**(#684 ㋑)。⚠ `lid` を持つのが肝で、
   *   **開いていないノートへ足した回**はここだけが戻し方を知っている。
   */
  readonly lastAppend: { readonly lid: string } | null;
  /**
   * 🔴 **直前の AI の書き足しを戻す材料**(台帳 #1852 P1 / 依頼 362)。`notice` = 並べる知らせの字(`OP_NOTICE.agentUndo` が置く)。
   * ⚠ 省略 = 無い。自分の追記(`lastAppend`)とは別の 1 手。
   */
  readonly lastAgentAppend?: { readonly lid: string; readonly notice?: string } | null;
  /** その知らせが指している行き先(`OP_NOTICE` の `open`)。 */
  readonly noticeOpen: string | null;
  /** 履歴から戻した直後の「元に戻す」の材料(依頼 68-1)。省略 = 無い。 */
  readonly restoreUndo?: {
    readonly lid: string;
    readonly revId: string;
    readonly notice: string;
    /** 題名だけが変わった復元の戻し先(戻す前の題名)。あると押し先は題名だけを戻す(依頼 229 B)。 */
    readonly title?: string;
  } | null;
  /** 🔴 まとめてタグを付けた直後の「元に戻す」の材料(依頼 109 A)。`notice` が出ている字と同じときだけ出す。 */
  readonly tagUndo?: { readonly notice: string } | null;
  /** いま開いているノート(`restoreUndo` が別のノートの版なら出さない)。 */
  readonly selectedLid?: string | null;
}

import { BLOCK_MOVED_NOTICE } from '@features/markdown/line-move';
import { scheduleUndoShown } from './schedule-undo';
import { trashUndoShown } from './trash-undo';
import { dualMoveUndoShown } from './dual-move-undo';
import { renameUndoShown } from './rename-undo';
import { stackUndoShown } from './stack-undo';
import { jumpBackShown } from './jump-back';
import { paneFoldShown, paneRestoreLabel } from './pane-fold-offer';
import { dateNoteCreateLabel, dateNoteMissingNotice } from '@features/schedule/today-note';

/**
 * 🔴 **知らせの隣の「元に戻す」を出し入れする**(#684 段①)。
 *
 * 本文の塊を掴んで動かした直後、「本文の塊を動かしました」の隣に出る。
 * 畳む条件は 2 つ(どちらか 1 つでも当たれば畳む)── 「開く」と同じ作法:
 *
 * | 条件 | なぜ |
 * |---|---|
 * | 戻す材料が無い(`lastMove === null`) | 押しても何も起きない口を残さない(編集に入る / 別の書換で材料は捨てられる) |
 * | **字が別の知らせに上書きされた** | 「コピーしました」の隣に「元に戻す」が残ると、user は**コピーが戻る**と読む |
 *
 * 🔑 押した先は `undo-move` の受け手(`binder.ts`)── 書くのは `hidden` だけ。
 */
export function paintStatusUndo(btn: HTMLElement, state: StatusUndoState, shownLine: string): boolean {
  /**
   * 🔴 **出ている字が「動かしました」そのものか**を見る(2026-09-09、UX レビューで直した)。
   *
   * ⚠ 直す前は `state.notice === shownLine` だった ── **呼び側はいまの知らせを渡す**ので
   *   これは常に真で、`lastMove` が残っている限り**どの知らせの隣にも**出ていた。
   * 🔴 実害:段③(塊を別のノートへ持っていく)の知らせの隣に出て、押すと
   *   **画面に出ていない別のノートの、前の並べ替え**が戻る(押した字と起きることが違う)。
   * ⚠ `lastMove` はノートを切り替えても捨てられない(捨てるのは編集開始と同じノートの
   *   別の書換だけ)ので、字で見分けるしかない。
   */
  const move = state.lastMove !== null && shownLine === BLOCK_MOVED_NOTICE;
  /**
   * 🔴 **開いていないノートへ足した回も、ここから 1 回で戻せる**(#684 ㋑、
   *   着地前の動線レビュー 欠陥 3・4・6)。
   *
   * ⚠ 追記欄の「元に戻す」は **`lastAppend.lid === selectedLid`** のときだけ出る
   *   (`append-box.ts`)。だから**横に留めた枠へ入れた行**は、そのノートを中央へ
   *   開くまで戻せない ── しかも開くと**読んでいた本文が中央から消える**ので、
   *   戻すために主の作業領域を明け渡すことになる(#300 と同じ形)。
   * 🔑 `UNDO_APPEND` は `lastAppend.lid` で動き、**開いているノートを見ない**
   *   (`app-state.ts`)ので、ここへ出すだけで**画面を 1px も動かさずに**戻せる。
   *
   * ⚠ 出す条件は**字ではなく身元**で見る ── 「入れました」を含むか、のような
   *   字の判定は別の知らせに満たされる(CLAUDE.md §1)。
   *   `noticeOpen` はこの経路(と断り)しか立てず、断りの `open` は**作った添付**なので
   *   `lastAppend.lid` と一致しえない(添付の本文へは足さない)。
   * ⚠ `notice === shownLine` も要る ── 字が別の知らせに上書きされた後に
   *   「元に戻す」だけ残ると、user は**その知らせが戻る**と読む(「開く」と同じ作法)。
   */
  /**
   * 🔴 **AI の書き足しの知らせの隣の「元に戻す」**(依頼 362)。出す条件は**字の一致**で見る(材料が持つ知らせの字が
   * いま出ている 1 行そのもの)── 自分の追記の「元に戻す」(下の `append`)とは**押し先が別**なので、先に決めて譲らせる。
   */
  const la = state.lastAgentAppend ?? null;
  const agent =
    !move && la !== null && la.notice !== undefined && la.notice === shownLine && la.lid === state.noticeOpen;
  const append =
    !move &&
    !agent &&
    state.lastAppend !== null &&
    state.noticeOpen !== null &&
    state.lastAppend.lid === state.noticeOpen &&
    state.notice === shownLine;
  /**
   * 🔴 **予定を動かした直後の「元に戻す」**(#855)。出す条件は 1 つ ── いま出ている 1 行が、その 1 手の
   * 知らせそのもの(`scheduleUndoShown`)。別の知らせが上書きしたら畳む(「開く」と同じ作法)。
   */
  const schedule = !move && !append && scheduleUndoShown(shownLine);
  /**
   * 🔴 **ゴミ箱へ移した直後の「元に戻す」**(#1087 流れ 29)。出す条件は 1 つ ── いま出ている 1 行が、
   * その 1 手の知らせそのもの(`trashUndoShown`)。別の知らせが上書きしたら畳む(「開く」と同じ作法)。
   */
  const trash = !move && !append && !schedule && trashUndoShown(shownLine);
  /**
   * 🔴 **履歴から「この版に戻す」を押した直後の「元に戻す」**(依頼 68-1)。出す条件は 2 つ ──
   * ①いま出ている 1 行が、その復元の知らせそのもの(`shownLine === ru.notice`。別の知らせが上書きしたら畳む)
   * ②その版が**いま開いているノート**のもの(他のノートの版を書かない)。
   * 押し先は新しい口を作らず、履歴の「この版に戻す」と同じ `restore-revision`(版 id を運ぶ)。
   */
  const ru = state.restoreUndo ?? null;
  const restore =
    !move && !append && !schedule && !trash && ru !== null && shownLine === ru.notice && state.selectedLid === ru.lid;
  /**
   * 🔴 **2 ペインで移した直後の「元に戻す」**(Gemini 裁定 = #1163 への依頼 62 の 4)。出す条件は 1 つ ── いま出ている 1 行が、
   * その 1 手の知らせそのもの(`dualMoveUndoShown`)。別の知らせが上書きしたら畳む(ゴミ箱と同じ作法)。
   */
  const dualMove = !move && !append && !schedule && !trash && !restore && dualMoveUndoShown(shownLine);
  /**
   * 🔴 **題名を変えた直後の「元に戻す」**(依頼 45 の 2、#1657)。出す条件は 1 つ ── いま出ている 1 行が、
   * その 1 手の知らせそのもの(`renameUndoShown`)。別の知らせが上書きしたら畳む(ゴミ箱と同じ作法)。
   */
  const rename =
    !move && !append && !schedule && !trash && !restore && !dualMove && renameUndoShown(shownLine);
  /**
   * 🔴 **まとめてタグを付けた直後の「元に戻す」**(台帳 #1852 G1 / 依頼 109 A)。出す条件は 1 つ ── いま出ている 1 行が、
   * その知らせの字そのもの(別の知らせが上書きしたら畳む。ほかの「元に戻す」と同じ作法)。
   */
  const tagU = state.tagUndo ?? null;
  const bulkTag =
    !move && !append && !schedule && !trash && !restore && !dualMove && !rename && tagU !== null && shownLine === tagU.notice;
  /**
   * 🔴 **スタックを全部降ろした直後の「元に戻す」**(依頼 98-2)。出す条件は 1 つ ── いま出ている 1 行が、
   * その 1 手の知らせそのもの(`stackUndoShown`)。別の知らせが上書きしたら畳む(ほかの「元に戻す」と同じ作法)。
   */
  const stack =
    !move && !append && !schedule && !trash && !restore && !dualMove && !rename && !bulkTag && stackUndoShown(shownLine);
  /**
   * 🔴 **目次で飛んだ直後の「元の位置へ戻る」**(台帳 #1852 束 R1、依頼 86-1 B)。出す条件は 1 つ ── いま出ている 1 行が、
   * その飛んだ知らせそのもの(`jumpBackShown`)。別の知らせが上書きしたら畳む(ほかの「元に戻す」と同じ作法)。
   */
  const jump =
    !move &&
    !append &&
    !schedule &&
    !trash &&
    !restore &&
    !dualMove &&
    !rename &&
    !bulkTag &&
    !stack &&
    jumpBackShown(shownLine);
  /**
   * 🔴 **境目の線で畳んだ直後の「○○を戻す」**(#2380 / Q-078)。出す条件は 1 つ ── いま出ている 1 行が、その 1 手の知らせ
   * そのもの(`paneFoldShown`)。別の知らせが上書きしたら畳む(ほかの押し口と同じ作法)。
   */
  const foldPane =
    !move && !append && !schedule && !trash && !restore && !dualMove && !rename && !bulkTag && !stack && !jump ? paneFoldShown(shownLine) : null;
  const pane = foldPane !== null;
  const show = move || agent || append || schedule || trash || restore || dualMove || rename || bulkTag || stack || jump || pane;
  // ⚠ **押し先も切り替える** ── 同じ器で 2 つの取り消しを出すので、
  //    字だけ出して受け手を替え忘れると「押すと別の物が戻る」になる
  // 🔴 **字も対象に合わせて切り替える**(#1046)── 器を 1 つで済ませているので、
  //    `data-pkc-action` だけ替えて字を「元に戻す」で固定すると、追記を戻す回に
  //    「移動を元に戻す」という**起きることと違う字**が出る。
  if (show) {
    btn.setAttribute(
      'data-pkc-action',
      agent
        ? 'undo-agent-append'
        : pane
          ? 'restore-pane'
        : jump
          ? 'undo-jump'
        : restore
        ? 'restore-revision'
        : bulkTag
          ? 'undo-bulk-tag'
        : stack
          ? 'undo-stack-clear'
        : rename
          ? 'undo-rename'
        : dualMove
          ? 'undo-dual-move'
        : trash
          ? 'undo-trash'
          : schedule
            ? 'schedule-undo-move'
            : move
              ? 'undo-move'
              : 'undo-append',
    );
    // ⚠ 版 id は復元の口だけが持つ(他の取り消しへ切り替えたら外す ── 古い id が残らない)
    if (restore && ru !== null) {
      btn.setAttribute('data-pkc-rev-id', ru.revId);
      // 🔴 題名だけが変わった復元は、版ではなく題名を戻す(依頼 229 B)── 押し先 `restore-revision` が見分ける
      if (ru.title !== undefined) btn.setAttribute('data-pkc-undo-title', ru.title);
      else btn.removeAttribute('data-pkc-undo-title');
      // 🔴 「元に戻す」から来た復元と、履歴の「この版に戻す」を区別する(知らせの字が変わる)
      btn.setAttribute('data-pkc-undo', '1');
    } else {
      btn.removeAttribute('data-pkc-rev-id');
      btn.removeAttribute('data-pkc-undo-title');
      btn.removeAttribute('data-pkc-undo');
    }
    // ⚠ 戻すペインは畳んだ口だけが持つ(他の押し口へ切り替えたら外す)
    if (foldPane !== null) btn.setAttribute('data-pkc-pane', foldPane);
    else btn.removeAttribute('data-pkc-pane');
    btn.textContent = agent
      ? '書き足しを元に戻す'
      : foldPane !== null
        ? paneRestoreLabel(foldPane)
      : jump
        ? '元の位置へ戻る'
      : trash || schedule || restore || dualMove || rename || bulkTag || stack
        ? '元に戻す'
        : move
          ? '移動を元に戻す'
          : '追記を元に戻す';
  }
  if (btn.hidden !== !show) btn.hidden = !show;
  return show;
}

export interface StatusCreateState {
  /** 「○○のノートを作る」で出す日付(`OP_NOTICE` の `createDate`)。 */
  readonly noticeCreate: string | null;
  readonly notice: string | null;
  readonly phase: string;
}

/**
 * 🔴 **知らせの隣の「○○のノートを作る」を出し入れする**(#1169)。
 *
 * 本文の `@2026-10-15` を押したのに、その日のノートが無かった直後だけ出る。
 * 畳む条件は「開く」と同じ作法 ── どれか 1 つでも当たれば畳む:
 *
 * | 条件 | なぜ |
 * |---|---|
 * | 日付が無い(`noticeCreate === null`) | 添えていない知らせに押す口を残さない |
 * | **出ている字が「…まだありません」そのものでない** | 別の知らせに上書きされた後に残ると、user は**その知らせの続き**と読む |
 * | **読む画面でない**(編集中など) | 押しても断られるだけの口を出さない(`CREATE_ENTRY` は編集中に通らない) |
 *
 * ⚠ 出す条件は**日付ごとの字の一致**で見る ── `noticeCreate` だけだと、
 *   別の知らせが上書きした後に前の日付の口が残る。
 * 🔑 押した先は `create-date-note` の受け手(`binder.ts`)── 書くのは日付と字と `hidden` だけ。
 */
export function paintStatusCreate(
  btn: HTMLElement,
  state: StatusCreateState,
  shownLine: string,
): boolean {
  const date = state.noticeCreate;
  const show =
    date !== null &&
    state.phase === 'ready' &&
    state.notice === dateNoteMissingNotice(date) &&
    shownLine === state.notice;
  if (date !== null && show) {
    btn.setAttribute('data-pkc-date', date);
    const label = dateNoteCreateLabel(date);
    // ⚠ 同じ字を書き直さない(状態の行は打鍵ごとに描き直される)
    if (btn.textContent !== label) btn.textContent = label;
  } else btn.removeAttribute('data-pkc-date');
  if (btn.hidden !== !show) btn.hidden = !show;
  return show;
}
