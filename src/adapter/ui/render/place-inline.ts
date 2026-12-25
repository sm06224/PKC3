/**
 * 🔴 **板の付箋の上で、開かずに書く 2 つの小さな欄**(#529 W5-a「追記」/ W5-b「題名を直す」)。
 * 設計 `docs/development/board-edit-in-place-design-2026-10.md`(§2.1 / §2.3 / §6)。
 *
 * ## 作り
 *
 * - **付箋の下端の「追記」**(`place-append`)── 付箋の子。描画のたびに冪等に置く(`ensureGrip` と同じ作法)。
 *   出すのは**追記できる型**(`isAppendable` ── ノート・ログ)だけ。出方は CSS(ポインターを合わせたとき /
 *   `@media (hover: none)` では最初から)。
 * - **欄 1 つ**(`place-inline`)── 板の器(host)の直下に**重ね物**(`OVERLAY_ATTR`)として置く。
 *   🔑 付箋の中に置かない理由:付箋(塊)は板の本文が変わると**作り直される**ので、中に居る欄は
 *   打ちかけの字ごと捨てられる(`cell-input.ts` の #745 と同じ)。重ね物なら差分描画が数えずに残す。
 *   位置は付箋から引き直す(`positionPlaceInline`)── 描画のたびに呼ぶので、付箋を動かしても追って来る。
 * - 欄は同時に **1 つだけ**(開いている間に別の付箋の「追記」を押すと、前の欄は閉じて移る)。
 *   🔴 ただし前の欄の字を**打ち変えていたら移らない**(#2274、外部レビュー Q-032)── 前の欄に理由を出して焦点を戻す。
 *   直す前は打ちかけの字が断り無しに消えた。
 *
 * ⚠ ここは**描くだけ**。書く(`APPEND_TO_ENTRY` / `RENAME_ENTRY_TITLE`)のは binder の受け手。
 */

import { placeRotateOf, rotatedBounds } from '@features/markdown/place-rotate';
import { OVERLAY_ATTR } from './apply-blocks';

export const PLACE_APPEND_FIELD = 'place-append';
export const PLACE_INLINE_FIELD = 'place-inline';
export const PLACE_INLINE_INPUT_FIELD = 'place-inline-input';
export const PLACE_INLINE_NOTE_FIELD = 'place-inline-note';

/**
 * - `append` … 付箋のノートの末尾へ足す
 * - `rename` … 付箋のノートの題名を直す
 * - `text` … 🔴 ふつうの付箋の中の字を直す(#1662 1。置いたノートは無いので `data-pkc-entry` は板のノートの lid)
 */
export type PlaceInlineMode = 'append' | 'rename' | 'text';

/** 欄の字(画面の字。正本は用語集 `ui-terms.ts`)。 */
export const PLACE_APPEND_LABEL = '追記';
export const PLACE_APPEND_HINT = '押すと、開かずにこのノートの末尾へ足せます';
export const PLACE_INLINE_SEND_LABEL = '追記する';
export const PLACE_INLINE_RENAME_LABEL = '題名を直す';
export const PLACE_INLINE_CANCEL_LABEL = 'やめる';
export const PLACE_INLINE_TEXT_LABEL = '付箋の字を直す';

/** 🔴 打ちかけの欄があるのに、ほかの付箋の欄を開こうとしたときの字(#2274)。 */
export function placeInlineDirtyNote(commitLabel: string): string {
  return `打ちかけの字があります。「${commitLabel}」か「${PLACE_INLINE_CANCEL_LABEL}」を押してから、ほかの付箋の欄を開いてください`;
}

/** 🔴 欄の相手の付箋が見つからなくなったときの字(#2275)。打った字は欄に残す。 */
export const PLACE_INLINE_LOST_NOTE =
  '本文が変わり、この欄の付箋が見つかりません(打った字は欄に残してあります。コピーしてから「やめる」を押してください)';

/**
 * 付箋の下端に「追記」を置く / 外す(冪等)。`appendable` が偽なら外す
 * (押しても書けないボタンを出さない ── 設計 §2.2)。
 * ⚠ `<button>` にする ── 掴む口と同じ理由(`row-swap` が button を編集の対象から外す)。
 */
export function syncPlaceAppendButton(block: HTMLElement, lid: string, appendable: boolean): void {
  let btn = block.querySelector<HTMLButtonElement>(`:scope > [data-pkc-field="${PLACE_APPEND_FIELD}"]`);
  if (!appendable) {
    btn?.remove();
    return;
  }
  if (btn === null) {
    btn = block.ownerDocument.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-pkc-field', PLACE_APPEND_FIELD);
    btn.setAttribute('data-pkc-action', 'place-append-open');
    btn.textContent = PLACE_APPEND_LABEL;
    btn.title = PLACE_APPEND_HINT;
    block.append(btn);
  }
  // ⚠ 押した付箋の相手は**ボタン自身が持つ**(`selectedLid` を読まない ── 板では「選んでいるノート」と
  //   「付箋のノート」が別物。設計 §5)
  btn.setAttribute('data-pkc-entry', lid);
}

/** 開いている欄(無ければ `null`)。⚠ 探すのは `host` の直下だけ。 */
export function placeInlineOf(host: Element): HTMLElement | null {
  return host.querySelector<HTMLElement>(`:scope > [data-pkc-field="${PLACE_INLINE_FIELD}"]`);
}

/** 欄を閉じる。 @returns 閉じたか */
export function closePlaceInline(host: Element): boolean {
  const el = placeInlineOf(host);
  if (el === null) return false;
  anchors.delete(el);
  noteFrom.delete(el);
  el.remove();
  return true;
}

/**
 * 🔴 **欄を開いたときの付箋の開き行と字**(`text` のときだけ。#2256、外部レビュー Q-030)。
 * ⚠ 確定のときに本文から「その行の付箋」を読み直すだけだと、上に行が足されて別の付箋がちょうどその行に来たとき、
 *   別の付箋の字を断りなく置き換えていた。書く直前に、開いたときの開き行と字に一致するかを検める
 *   (`place-notation.ts` の冒頭の約束「掴んだ時点の開き行を添えて、書く直前に一致を検める」どおり)。
 */
export interface PlaceInlineOpened {
  readonly openLine: string;
  readonly before: string;
}
const openedAt = new WeakMap<HTMLElement, PlaceInlineOpened>();
export function placeInlineOpened(el: HTMLElement): PlaceInlineOpened | null {
  return openedAt.get(el) ?? null;
}

/** 欄が付箋のどれに付いているか(付箋は作り直されるので、切れたら lid で引き直す)。 */
const anchors = new WeakMap<HTMLElement, HTMLElement>();

/** 開き行の `#名前`(`:::format{#名前 .pkc-place …}`)。無ければ `null`。 */
function placeNameOf(openLine: string): string | null {
  const m = /\{#([^\s}]+)/.exec(openLine);
  return m === null ? null : m[1]!;
}

/** 欄を開いたときに入れた字(打ち変えたかを見る。#2274)。 */
const initials = new WeakMap<HTMLElement, string>();

/** 🔴 欄の字を、開いたときから打ち変えたか(#2274)。 */
export function placeInlineDirty(el: HTMLElement): boolean {
  return placeInlineText(el) !== (initials.get(el) ?? '');
}

function commitLabelOf(el: HTMLElement): string {
  const mode = el.getAttribute('data-pkc-mode');
  return mode === 'append' ? PLACE_INLINE_SEND_LABEL : mode === 'text' ? PLACE_INLINE_TEXT_LABEL : PLACE_INLINE_RENAME_LABEL;
}

function blocksOf(host: Element, lid: string): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>('.pkc-place[data-pkc-place-entry]')].filter(
    (b) => b.getAttribute('data-pkc-place-entry') === lid,
  );
}

/**
 * 欄を開く(同時に 1 つ)。既に同じ付箋・同じ型の欄が開いていれば**作り直さず**焦点だけ戻す
 * (開き直すと打ちかけが消える)。
 * @param initial 欄に最初に入れる字(題名を直すときのいまの題名)
 */
export function openPlaceInline(
  host: HTMLElement,
  block: HTMLElement,
  mode: PlaceInlineMode,
  lid: string,
  initial: string,
  /** `text` のときだけ ── 付箋の開き行の行番号(`data-pkc-place-line`。書く先を欄が持つ)。 */
  placeLine?: string,
  /** `text` のときだけ ── 開いたときの付箋の開き行と字(#2256)。 */
  opened?: PlaceInlineOpened,
): HTMLElement {
  const doc = host.ownerDocument;
  const cur = placeInlineOf(host);
  if (cur !== null && cur.getAttribute('data-pkc-mode') === mode && cur.getAttribute('data-pkc-entry') === lid && anchors.get(cur) === block) {
    focusPlaceInline(cur);
    return cur;
  }
  // 🔴 打ちかけの欄は黙って閉じない(#2274、外部レビュー Q-032)── 理由を出して、前の欄へ焦点を戻す
  if (cur !== null && placeInlineDirty(cur)) {
    showPlaceInlineNote(cur, placeInlineDirtyNote(commitLabelOf(cur)));
    focusPlaceInline(cur);
    return cur;
  }
  closePlaceInline(host);
  const el = doc.createElement('div');
  el.setAttribute('data-pkc-field', PLACE_INLINE_FIELD);
  el.setAttribute(OVERLAY_ATTR, '');
  el.setAttribute('data-pkc-mode', mode);
  el.setAttribute('data-pkc-entry', lid);
  if (placeLine !== undefined) el.setAttribute('data-pkc-place-line', placeLine);
  if (opened !== undefined) openedAt.set(el, opened);
  // 🔑 付箋の中の押し・ドラッグ・ダブルクリックを奪わない ── 欄は付箋の外(host の子)に居る
  const input = doc.createElement('textarea');
  input.setAttribute('data-pkc-field', PLACE_INLINE_INPUT_FIELD);
  input.rows = mode === 'append' ? 2 : mode === 'text' ? 3 : 1;
  input.value = initial;
  initials.set(el, initial);
  // 🔴 字を打ち直したら、前の断りの字は消す(#2281)。⚠ 打ちかけを守る断り(移れない理由)は打ち直しても同じなので、
  //   次に押したときにまた出る
  input.addEventListener('input', () => showPlaceInlineNote(el, null));
  input.setAttribute(
    'aria-label',
    mode === 'append' ? 'このノートの末尾へ足す字' : mode === 'text' ? '付箋の字' : '新しい題名',
  );
  input.placeholder =
    mode === 'append'
      ? '足す字(Enter で追記・Shift+Enter で改行・Esc でやめる)'
      : mode === 'text'
        ? '付箋の字(Enter で確定・Shift+Enter で改行・Esc でやめる)'
        : '新しい題名(Enter で直す・Esc でやめる)';
  const note = doc.createElement('div');
  note.setAttribute('data-pkc-field', PLACE_INLINE_NOTE_FIELD);
  note.hidden = true;
  note.setAttribute('role', 'alert');
  const send = doc.createElement('button');
  send.type = 'button';
  send.setAttribute('data-pkc-action', 'place-inline-commit');
  send.textContent =
    mode === 'append'
      ? PLACE_INLINE_SEND_LABEL
      : mode === 'text'
        ? PLACE_INLINE_TEXT_LABEL
        : PLACE_INLINE_RENAME_LABEL;
  const cancel = doc.createElement('button');
  cancel.type = 'button';
  cancel.setAttribute('data-pkc-action', 'place-inline-cancel');
  cancel.textContent = PLACE_INLINE_CANCEL_LABEL;
  const row = doc.createElement('div');
  row.setAttribute('data-pkc-field', 'place-inline-row');
  row.append(send, cancel);
  el.append(input, note, row);
  host.append(el);
  anchors.set(el, block);
  positionPlaceInline(host);
  focusPlaceInline(el);
  return el;
}

function focusPlaceInline(el: HTMLElement): void {
  const input = el.querySelector<HTMLTextAreaElement>(`[data-pkc-field="${PLACE_INLINE_INPUT_FIELD}"]`);
  if (input === null) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/** 欄に理由を出す(字は残す)。 */
export function showPlaceInlineNote(el: HTMLElement, text: string | null): void {
  const note = el.querySelector<HTMLElement>(`[data-pkc-field="${PLACE_INLINE_NOTE_FIELD}"]`);
  if (note === null) return;
  note.textContent = text ?? '';
  note.hidden = text === null || text === '';
  noteFrom.delete(el);
}

/**
 * 🔴 **断りの理由は「出た時の事実」**(#2281、外部レビュー Q-033)── 理由が無くなったら字も消す。
 * ⚠ 直す前は、章の編集をやめた後も「章を編集中は使えません(…)」が欄の下に残り、字を信じると確定をためらった
 *   (実際にはもう書けた)。理由を出した時の画面の状態の鍵(`key`)を覚え、鍵が変わったら(binder.ts の見張り、`placeInlineNoteKey`)
 *   消す。字を打ち直したときも消す(下の `input` の聞き手)。
 */
const noteFrom = new WeakMap<HTMLElement, string>();
export function showPlaceInlineNoteUntil(el: HTMLElement, text: string, key: string): void {
  showPlaceInlineNote(el, text);
  noteFrom.set(el, key);
}
/**
 * 理由を出した時の鍵(出していなければ・消したら・欄を閉じたら `undefined`)。
 * 🔴 見張る側はこれで見張りを外す(#2287)── 欄が画面から外れているか(`isConnected`)では外さない:
 *   章の編集を始める・やめる時、欄はいったん画面から外され(同じノートなので預かる、#2258)、
 *   描き直しの後に戻る。外れている間に見張りを外すと、戻った後に理由を消す者がいなかった。
 */
/** 欄が開いているか(閉じた欄 = `false`。画面から外れて預かられているだけの欄は開いている)。 */
export function isPlaceInlineOpen(el: HTMLElement): boolean {
  return anchors.has(el);
}
export function placeInlineNoteKey(el: HTMLElement): string | undefined {
  return noteFrom.get(el);
}

/**
 * 🔴 **保存の結果を待つ間、欄を読むだけにする**(#2284、外部レビュー Q-035)。字は見せたまま、打つのと Enter を止める
 *   (Enter は `data-pkc-busy` で止まる)。`false` で戻す。「やめる」と Esc は効く(本人がやめるのは止めない)。
 */
export function setPlaceInlineSaving(el: HTMLElement, saving: boolean): void {
  const input = el.querySelector<HTMLTextAreaElement>(`[data-pkc-field="${PLACE_INLINE_INPUT_FIELD}"]`);
  if (saving) {
    el.setAttribute('data-pkc-busy', '');
    el.setAttribute('aria-busy', 'true');
    if (input !== null) input.readOnly = true;
  } else {
    el.removeAttribute('data-pkc-busy');
    el.removeAttribute('aria-busy');
    if (input !== null) input.readOnly = false;
  }
}

/** 欄の中の字。 */
export function placeInlineText(el: HTMLElement): string {
  return el.querySelector<HTMLTextAreaElement>(`[data-pkc-field="${PLACE_INLINE_INPUT_FIELD}"]`)?.value ?? '';
}

/**
 * 欄を付箋の位置へ置く(冪等。描画のたびに呼ぶ)。付箋が作り直されていたら lid で引き直し、
 * **付箋そのものが無くなっていれば欄を閉じる**(行き先の無い欄を残さない)。
 * 追記は付箋の**下**、題名は付箋の**上端(題名の帯の上)**に重ねる。
 */
export function positionPlaceInline(host: Element): void {
  const el = placeInlineOf(host);
  if (el === null) return;
  const lid = el.getAttribute('data-pkc-entry') ?? '';
  let block = anchors.get(el);
  const placeLine = el.getAttribute('data-pkc-place-line');
  if (block === undefined || !block.isConnected) {
    // 🔴 ふつうの付箋(`text`)は置いたノートが無いので、開き行の行番号で引き直す(#1662 1)
    // 🔴 ただし名前(`#名前`)のある付箋は**名前で**引き直す(#2275、外部レビュー Q-031)── 上に行が足されると
    //   行番号がずれ、同じ行番号の別の物(や何も無い行)を指す。名前は行がずれても変わらない
    const plain = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('.pkc-place:not([data-pkc-place-entry])')];
    const name = placeLine === null ? null : placeNameOf(openedAt.get(el)?.openLine ?? '');
    const byName = name === null ? [] : plain().filter((b) => b.id === name);
    block =
      placeLine === null
        ? blocksOf(host, lid)[0]
        : byName.length === 1
          ? byName[0]
          : plain().find((b) => b.getAttribute('data-pkc-place-line') === placeLine);
    if (block === undefined) {
      /**
       * 🔴 **打ちかけの字があるなら閉じない**(#2275、外部レビュー Q-031)── 直す前は、打っている間に別のウィンドウで
       *   本文が変わり付箋を引き直せないと、欄ごと字が消えた。理由を出して欄は残す(確定は開き行の検めが断る)。
       */
      if (placeInlineDirty(el)) {
        showPlaceInlineNote(el, PLACE_INLINE_LOST_NOTE);
        return;
      }
      closePlaceInline(host);
      return;
    }
    anchors.set(el, block);
  }
  // 🔴 書く先の行番号を、付箋のいまの行番号へ合わせる(#2275)── 上に行が足されても、同じ付箋の開き行を指す
  //   (書く直前に、開いたときの開き行と字に一致するかを検めるので、別の付箋へは書かない。#2256)
  const blockLine = block.getAttribute('data-pkc-place-line');
  if (placeLine !== null && blockLine !== null && blockLine !== placeLine) el.setAttribute('data-pkc-place-line', blockLine);
  const num = (v: string): number => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0);
  const left = num(block.style.left);
  const top = num(block.style.top);
  // 測れない所(happy-dom)では置いた高さ / 0 へ落ちる
  const h = block.offsetHeight > 0 ? block.offsetHeight : num(block.style.height);
  const w = block.offsetWidth > 0 ? block.offsetWidth : num(block.style.width);
  const mode = el.getAttribute('data-pkc-mode');
  /**
   * 🔴 回した付箋は**回した外接四角**に重ねる(#530 段⑤d)── `left` / `top` / 幅 / 高さは回す前の四角なので、
   * そのまま使うと追記欄が傾いた付箋の角に食い込む / 離れる。回していなければ今までと同じ式。
   */
  const rot = placeRotateOf(block.getAttribute('data-pkc-rotate'));
  const b = rot === 0 ? { x: left, y: top, w, h } : rotatedBounds({ x: left, y: top, w, h }, rot);
  el.style.left = `${b.x}px`;
  el.style.top = `${mode === 'append' ? b.y + b.h : b.y}px`;
  if (b.w > 0) el.style.width = `${b.w}px`;
}
