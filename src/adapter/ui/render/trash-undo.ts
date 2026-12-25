/**
 * 🔴 **ゴミ箱へ移した直後の「元に戻す」**(#1087 流れ 29。Gemini 裁定 = #1163 への依頼 29 の回答 Q3)。
 *
 * 行を消す操作は、確認のダイアログを出さずに実行する。代わりに画面の下の知らせの行へ
 * 「『題名』をゴミ箱へ移しました」/「3 件をゴミ箱へ移しました」と、その隣の **元に戻す** を数秒出す
 * (置き場は予定の「元に戻す」・塊の移動と同じ `status-undo`。新しい器を作らない)。
 *
 * ## 出し入れ
 *
 * | 場面 | 起きること |
 * |---|---|
 * | 移した | 知らせと「元に戻す」を出す |
 * | 数秒経つ(`TRASH_OFFER_MS`) | 知らせごと降ろす |
 * | 次の知らせが来た | 字が変わるので「元に戻す」だけ畳む(`status-open.ts` の作法) |
 * | 次に移した | 置き換わる(戻せるのは直前の 1 回) |
 * | 保存側に 1 件でも断られた | 知らせごと降ろし、画面の札からも取り下げる(赤い字は残る。#2319)|
 *
 * ⚠ 断られた後に「元に戻す」を押すと「ゴミ箱から消えていたので、元に戻せませんでした」と断られていた(物は変わらない。
 *   開発版の形の実ブラウザで確認)── 断られた時点で引っ込める。まとめて移して一部だけ断られた時も全部引っ込める
 *   (「3 件をゴミ箱へ移しました」が事実でない。書けた分はゴミ箱の一覧から戻せる)。
 *
 * ## 戻し方
 *
 * 新しい復元の経路は作らない。ゴミ箱の一覧の「戻す」と同じ `RESTORE_TRASH` を、移した全部に撃つ
 * (`UNDO_TRASH` → 効果層がゴミ箱の一覧から該当の履歴を引く)。⚠ 戻せるのは「ゴミ箱に在る」ものだけ
 * ── 空にされた / もう戻した分は黙って落とす(居ない物を復元しない)。
 */
import type { Dispatcher } from '@adapter/state/dispatcher';
import { withdrawShownNotice } from './notice-withdraw';
import { watchRefusedWrite } from './refusal-watch';

/** 「元に戻す」を出しておく長さ(ms)。⚠ 予定の `MOVE_OFFER_MS` と同じ(画面下の知らせの寿命より少し長く)。 */
export const TRASH_OFFER_MS = 7000;

interface Pending {
  readonly lids: readonly string[];
  /**
   * 🔴 **移す前の並び**(#1087)── 戻すときにここへ挿す。⚠ ゴミ箱の履歴は並びを持たないので、
   *   直す前は「元に戻す」でも一覧の末尾へ飛んでいた(まとめて戻すと順番も lid 順になった)。
   */
  readonly orders: Readonly<Record<string, number>>;
  readonly message: string;
  readonly dispatcher: Dispatcher;
  timer: ReturnType<typeof setTimeout> | null;
  /** 保存側の断りの見張り(#2319)。 */
  unwatch?: () => void;
}

let pending: Pending | null = null;

/**
 * 画面に出す 1 行。1 件は題名つき、複数は件数。
 * 🔴 **フォルダを移したら、中のノートがどうなったかも言う**(#1087 の見直し 2026-10-13)── 中のノートは
 *   ゴミ箱へは入らず、親を失ってルートに出る。言わないと「中身ごと消えた」と読まれる。
 */
/**
 * 🔴 **まとめて移したときのリンクの注意**(#1087)。⚠ 参照元は選んでいる 1 件の分しか引けていない(`state.backlinks`)ので、
 * 複数件のときは件数を言えない ── 「あるかもしれない」の一般形を言う(言わないと、議事録のリンクが点線になって後から気づく)。
 * `trashMessage` の `linkedFrom` にこの字を渡すと、件数の形ではなくそのまま出す。
 */
export const LINKED_FROM_SOME = 'ほかのノートから張られたリンクは、戻すまで開けない場合があります';

/**
 * 🔴 **参照元をまだ調べ終えていないとき**(台帳 #1852 G1 / 依頼 231 A)。ノートを選んだ直後に移すと、参照元の読み込みが
 *   間に合わず一文が出なかった ── 待たせずに「かもしれません」と言う(戻すまで開けないリンクに後から気づく事故を防ぐ)。
 *   `trashMessage` の `linkedFrom` にこの字を渡すと、件数の形ではなくそのまま出す。
 */
export const LINKED_FROM_MAYBE = 'ほかのノートからリンクされているかもしれません';

/** ゴミ箱の場所(#1646)。⚠ 画面の字は「フォルダ」タブ・「ゴミ箱を開く」(`filer.ts` の口と同じ)。 */
export const TRASH_PLACE = 'ゴミ箱はフォルダの一覧のいちばん下にあります';

export function trashMessage(titles: readonly string[], toRoot = 0, linkedFrom = '', fellBack = ''): string {
  const head = titles.length === 1 ? `「${titles[0]}」をゴミ箱へ移しました` : `${String(titles.length)} 件をゴミ箱へ移しました`;
  /**
   * 🔴 **ほかのノートから張られたリンクが開けなくなることも言う**(#1087 の見直し 2026-10-13)── 確認を出さないので、
   *   議事録の側のリンクが点線になったことに後から気づいていた。⚠ 件数は呼び手が字で渡す(打ち切りのとき「N 件以上」)。
   */
  const notes = [
    ...(toRoot > 0 ? [`中のノート ${String(toRoot)} 件は消えずにルートに出ています`] : []),
    ...(linkedFrom === LINKED_FROM_SOME || linkedFrom === LINKED_FROM_MAYBE
      ? [linkedFrom]
      : linkedFrom !== ''
        ? [`${linkedFrom}のノートからのリンクは、戻すまで開けません`]
        : []),
    // 🔴 2 ペインのもう片方が見ていたフォルダを移したとき、行き先を言う(台帳 #1852 G1 / 依頼 228)── 知らせを上書きするので同じ一文をここへ載せる
    ...(fellBack !== '' ? [fellBack] : []),
    // 🔴 戻す場所(#1646 の 1 = A。Gemini 裁定 = #1163 の依頼 40 の推薦どおり)── 7 秒の「元に戻す」を過ぎたあと探せるように、毎回言う
    TRASH_PLACE,
  ];
  return `${head}(${notes.join(' / ')})`;
}

/** 持っている物を捨て、知らせがまだ載っていれば降ろす。 */
export function clearTrashOffer(withdraw = false): void {
  const p = pending;
  pending = null;
  if (p === null) return;
  if (p.timer !== null) clearTimeout(p.timer);
  p.unwatch?.();
  if (p.dispatcher.getState().notice === p.message)
    p.dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message: p.message });
  // 🔴 断られた時だけ札からも取り下げる(#2319)── 時間で降ろす時は札の寿命に任せる(戻す場所を言い続ける)
  if (withdraw) withdrawShownNotice(p.message);
}

/** 画面の下の「元に戻す」を出してよいか(いま出ている知らせがこの 1 手の知らせそのものか)。 */
export function trashUndoShown(shownLine: string): boolean {
  return pending !== null && pending.message === shownLine;
}

/** 持っている物(test の観測点)。 */
export function currentTrashOffer(): {
  readonly lids: readonly string[];
  readonly orders: Readonly<Record<string, number>>;
  readonly message: string;
} | null {
  return pending === null
    ? null
    : { lids: pending.lids, orders: pending.orders, message: pending.message };
}

/**
 * ゴミ箱へ移した直後に呼ぶ。⚠ 移した件が 0 のときは出さない。
 * 知らせは `OP_NOTICE` で出す(メッセージ一覧にも積まれる)。
 */
export function offerTrashUndo(
  dispatcher: Dispatcher,
  moved: readonly { readonly lid: string; readonly title: string; readonly order?: number }[],
  toRoot = 0,
  linkedFrom = '',
  fellBack = '',
): void {
  if (moved.length === 0) return;
  clearTrashOffer();
  const p: Pending = {
    lids: moved.map((m) => m.lid),
    orders: Object.fromEntries(
      moved.flatMap((m) => (m.order === undefined ? [] : [[m.lid, m.order] as const])),
    ),
    message: trashMessage(moved.map((m) => m.title), toRoot, linkedFrom, fellBack),
    dispatcher,
    timer: null,
  };
  pending = p;
  p.timer = setTimeout(() => {
    if (pending === p) clearTrashOffer();
  }, TRASH_OFFER_MS);
  p.unwatch = watchRefusedWrite(dispatcher, p.lids, () => {
    if (pending === p) clearTrashOffer(true);
  });
  dispatcher.dispatch({ type: 'OP_NOTICE', message: p.message });
}

/** 「元に戻す」の本体。戻す対象を返し、持っている物を忘れる(撃つのは呼び側)。無ければ `null`。 */
export function takeTrashUndo(): {
  readonly lids: readonly string[];
  readonly orders: Readonly<Record<string, number>>;
} | null {
  const p = pending;
  if (p === null) return null;
  pending = null;
  if (p.timer !== null) clearTimeout(p.timer);
  p.unwatch?.();
  return { lids: p.lids, orders: p.orders };
}
