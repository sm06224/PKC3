/**
 * 🔴 **板の塊を掴んで動かす・大きさを変える**(#283 P4-b / #676)── 入力の配線だけ。
 * どこへ書くかは `MOVE_PLACE` / `RESIZE_PLACE`(reducer)→ `place-notation.ts`(pure)が持つ。
 *
 * ## ⚠ 掴んでいる最中は見た目だけ動かす
 *
 * 書くのは**離したとき 1 回**(user 指示 2026-08-27「掴んで動かしている最中に
 * 焼き直さない」の向き ── 動かしている間は dispatch も再描画も走らせない)。
 *
 * ## 掴む所は 2 つ、配線は 1 本(#676)
 *
 * 右上の ⠿ は**位置**、右下の角は**大きさ**を掴む。押す / 掴む / 取りやめ / 離した後の
 * click を飲む ── 作法は全部同じなので、`Drag.mode` で分けて listener は増やさない。
 *
 * ## ⚠ 押すと掴むを取り違えない(`pane-resize` と同じ作法)
 *
 * `DRAG_SLOP` を越えるまでは「押した」扱い。動かした後の `click` は 1 回捨てる
 * (捨てないと、離した指の `click` が塊の中の押し物に落ちる)。
 *
 * ## 🔴 グループは全員が一緒に動く(#530 段⑤b。Gemini 裁定 2026-10-11 依頼 19 Q3)
 *
 * 付箋の `group=`(描画が `data-pkc-group` に焼く)が同じ付箋を**どれか 1 枚の ⠿ で掴むと全員**が同じだけ動く。
 * 書くのは離したとき**1 回**(`MOVE_PLACES` ── 途中で一部だけ動いた状態にならない)。取りやめ・断られたときは全員を戻す。
 * ⚠ 動く向きの下限(左上が 0 を下回らない)は**全員で同じだけ**手前で止める(`clampGroupDelta`。形を崩さない)。
 *
 * ## 🔴 無限キャンバス(v4.0 Phase 2 / PR-09)
 *
 * 器が拡大・縮小されていても、カーソルに 1px もずれずに付いてくる ── 画面の移動量を**倍率で割る**
 * (`canvasZoomOf`。掴んだ瞬間の倍率を使う)。キャンバスでは下限 0 で止めず、負の所へも動かせる
 * (`clampGroupDelta` の `infinite`)。通常表示では今までどおり 0 で止める。
 * ⚠ グループが動かすのは**位置だけ**(大きさの角を掴んだときは掴んだ 1 枚だけ)。
 *
 * ## 矢印キーでも動く(#676 段②。「マウスだけで完結し、キーボードは近道」の逆側)
 *
 * ⠿ に焦点を当てて ← → ↑ ↓(Shift で 10px)。⚠ 1 押し = 1 書込にしない ── 書くと再描画で
 * 口が作り直されて**焦点が落ちる**(2 押し目が効かない)。掴みと同じく**見た目だけ動かし、
 * 手が止まって `NUDGE_SETTLE_MS` 経ったら 1 回だけ書く**。焦点は `applyPlaceLayout` が
 * 器の印(`PLACE_FOCUS_ATTR`)を見て同じ開き行の口へ返す。`Esc` で取りやめ(見た目を戻す)。
 */
import type { Dispatcher } from '@adapter/state/dispatcher';
import { screenBodyOf } from '@adapter/state/app-state';
import { editedElsewhereReason, elsewhereCheckNotNeeded, type EditLockPort } from '@adapter/state/edited-elsewhere';
import { lidOfNode } from '@adapter/ui/actions/lid-of-node';
import { clampGroupDelta, parsePlaceGroup } from '@features/markdown/place-notation';
import { placeRotateOf, resizeRotated, rotatedBounds } from '@features/markdown/place-rotate';
import { boundsOf, computeSnapGuides, snapThresholdFor } from '@features/canvas/snap-guides';
import type { CanvasRect } from '@features/canvas/viewport';
import { clearConnectLayer, PLACE_FOCUS_ATTR, rectOf, syncPlaceLinesLive } from './place-board';
import {
  canvasZoomOf,
  clearCanvasGuides,
  createEdgePanner,
  isCanvasHost,
  SELECTED_ATTR,
  showCanvasGuides,
  syncCanvasMinimapLive,
  type EdgePanner,
} from './canvas-viewport';
import { errorMark, newErrorSince } from '@adapter/state/error-raise';

/** 押すと掴むの境目(px)。 */
const DRAG_SLOP = 4;

/**
 * 大きさの下限(px)。⚠ CSS の `min-width` / `min-height`(`app.css` の `.pkc-place`)と
 * 同じ値 ── 見た目がそれ以上縮まないのに、本文にはもっと小さい数を書く形を作らない。
 */
const MIN_W = 120;
const MIN_H = 40;

/** 掴む所。⚠ 綴りは `place-board.ts` が焼く `data-pkc-field` と同じ。 */
const HANDLE_SELECTOR = '[data-pkc-field="place-grip"], [data-pkc-field="place-size"]';

/** 矢印キーの 1 押し(px)。Shift で大きく。 */
const NUDGE_STEP = 1;
const NUDGE_STEP_SHIFT = 10;
/** 矢印の手が止まってから本文に書くまで(ms)。⚠ 押し続けている間は書かない。 */
export const NUDGE_SETTLE_MS = 300;

/** 矢印キーで動かしている最中の見た目(本文はまだ書いていない)。 */
interface Nudge {
  readonly block: HTMLElement;
  /** 🔴 同じグループの仲間(#530 段⑤b)。⚠ 無ければ空。 */
  readonly others: readonly Member[];
  readonly startX: number;
  readonly startY: number;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/** 🔴 グループで一緒に動く仲間 1 枚(掴んだ時点の位置つき)。 */
interface Member {
  block: HTMLElement;
  readonly startX: number;
  readonly startY: number;
}

interface Drag {
  /**
   * 掴んでいる板。⚠ `readonly` ではない ── 掴んでいる最中に描き直しが届くと要素が作り直されるので、
   * 同じ板の新しい要素へ掴みを移す(`follow`。#1499)。
   */
  block: HTMLElement;
  /** 掴んだ板が居た器(描き直しの後、同じ板を探す範囲)。 */
  readonly host: HTMLElement | null;
  readonly pointerId: number;
  /** 掴んだのは位置(右上の ⠿)か大きさ(右下の角)か。 */
  readonly mode: 'move' | 'size';
  readonly startClientX: number;
  readonly startClientY: number;
  /** 掴んだ時点の位置(data-pkc-x / y ── 描画が当てた値)。 */
  readonly startX: number;
  readonly startY: number;
  /**
   * 掴んだ時点の大きさ。`data-pkc-w` / `-h` が無い塊は実寸(`offsetWidth` / `Height`)を
   * 基点にする ── そのとき戻すのは「style を外す」(元の値が無いので数を書き戻せない)。
   */
  readonly startW: number;
  readonly startH: number;
  readonly attrW: boolean;
  readonly attrH: boolean;
  /**
   * 🔴 掴んだ付箋の回転(度。#530 段⑤d)。回していれば(≠ 0)、角の伸縮は**付箋の向き**で効かせ、
   * 反対側の角が動かないよう `x` `y` も一緒に書く(`resizeRotated`)。0 は今までと同じ道。
   */
  readonly rot: number;
  /** 🔴 同じグループの仲間(#530 段⑤b)。位置を掴んだときだけ入る ── 無ければ空(今までと同じ)。 */
  readonly others: Member[];
  /** 🔴 掴んだ瞬間の器の倍率(無限キャンバス。通常表示は 1)── 画面の移動量をこれで割る。 */
  readonly zoom: number;
  /** 🔴 無限キャンバスか(負の所へ動かせる)。 */
  readonly infinite: boolean;
  moved: boolean;
  /** 🔴 最後の手の位置(Polish PR-C ── オートパンのコマ・Alt の切替で、手が止まっていても置き直す)。 */
  lastClientX: number;
  lastClientY: number;
  /** 🔴 Alt を押しているか(押している間はスナップしない)。 */
  alt: boolean;
  /** 🔴 オートパンで送った分(ワールド px)── 手の下に付箋を留めるため、動かした量に足す。 */
  panX: number;
  panY: number;
  /** 🔴 いま当てている動かした量(ワールド px。吸い付きと下限を済ませた値)── 離したときはこれを書く(見た目と書く値を食い違わせない)。 */
  appliedDx: number;
  appliedDy: number;
  /** 🔴 吸い付く相手(動かしていない付箋の四角)と、動かす全員の起点の外接四角。初めて動いたときに 1 回だけ測る。 */
  snap: { readonly targets: readonly CanvasRect[]; readonly start: CanvasRect | null } | null;
  /** 🔴 オートパン(無限キャンバスで位置を掴んだときだけ)。 */
  panner: EdgePanner | null;
}

/** 回した付箋は回した外接四角で見る(線・ミニマップ・カリングと同じ)。 */
function worldRect(r: { x: number; y: number; w: number; h: number; rot?: number }): CanvasRect {
  return r.rot !== undefined && r.rot !== 0 ? rotatedBounds(r, r.rot) : { x: r.x, y: r.y, w: r.w, h: r.h };
}

/**
 * 🔴 **同じグループの仲間**(#530 段⑤b)── 掴んだ塊と同じ `data-pkc-group` を持つ、同じ器の中の板の塊。
 * 🔑 名前の読みは `parsePlaceGroup` の 1 本(書き込み側と同じ)。⚠ 属性値を CSS セレクタへ入れない
 *   (名前に何が入っていてもエスケープ事故を起こさない)── 全部の塊を舐めて文字列で比べる。
 * @param pending 離した直後(まだ描き直されていない)の掴み直しなら `true` ── 仲間の起点は属性(古い本文の値)ではなく
 *   見えている位置(`style`)にする(主の塊を `pendingTo` から採るのと同じ向き)。
 */
function groupMates(block: HTMLElement, pending: boolean): Member[] {
  const name = parsePlaceGroup(block.getAttribute('data-pkc-group'));
  const host = block.parentElement;
  // 🔴 無限キャンバスで選んでいる付箋(v4.0 Phase 2 / PR-10)── 掴んだ 1 枚が選択の中なら、選んだ全員も一緒に動く
  const selected = block.getAttribute(SELECTED_ATTR) === '1';
  if ((name === null && !selected) || host === null) return [];
  const out: Member[] = [];
  for (const el of host.querySelectorAll<HTMLElement>('.pkc-format-block.pkc-place')) {
    if (el === block) continue;
    const mate =
      (name !== null && parsePlaceGroup(el.getAttribute('data-pkc-group')) === name) ||
      (selected && el.getAttribute(SELECTED_ATTR) === '1');
    if (!mate) continue;
    const seen = (v: string, attr: string): number =>
      (pending ? Number.parseFloat(v) : Number.NaN) || Number(el.getAttribute(attr)) || 0;
    out.push({
      block: el,
      startX: seen(el.style.left, 'data-pkc-x'),
      startY: seen(el.style.top, 'data-pkc-y'),
    });
  }
  return out;
}

/**
 * 掴んだ塊が指す「どのノートの何行目か」。読めなければ null(書かない)。
 *
 * 🔴 **どの枠の板か**(#281 検算 2026-08-30)── 1 稿目は `openBody` だけを
 * 見ていたので、**横に留めた枠**の付箋を動かすと主の枠のノートを相手にしていた。
 * 引き方は `lid-of-node.ts` の 1 か所(`data-pkc-entry` / `data-pkc-split-lid`)。
 * 🔑 掴んで繋ぐ(`place-connect.ts`)も**この 1 本**で引く ── 写しを持つと、動かす手と
 *   繋ぐ手で別のノートを指す形が生まれる(§7)。
 */
export function placeTargetOf(
  block: HTMLElement,
  dispatcher: Dispatcher,
): { lid: string; line: number } | null {
  const lineRaw = block.getAttribute('data-pkc-place-line');
  const line = Number(lineRaw);
  const lid = lidOfNode(block, dispatcher.getState().openBody?.lid ?? null);
  if (lineRaw === null || !Number.isInteger(line) || lid === null) return null;
  return { lid, line };
}

/**
 * root へ 1 度だけ配線する(`installPaneResize` と同じ作法)。
 * @returns 外す関数。アプリ本体では外さない(同寿命)が、test は外せる必要がある。
 */
export function installPlaceDrag(
  root: HTMLElement,
  dispatcher: Dispatcher,
  /**
   * 🔴 **別のタブ・ウィンドウが編集中のノートの付箋は動かさない**(依頼 118-4。Gemini の回答「推薦どおり」= A)。
   * ⚠ 省略 = 確かめない(口の無い環境 ── unit)。通すと編集側の保存で上書きされる(`edited-elsewhere.ts`)。
   */
  locks?: EditLockPort,
): () => void {
  const doc = root.ownerDocument;
  let drag: Drag | null = null;
  let swallowClick = false;

  let nudge: Nudge | null = null;
  let pendingBlock: HTMLElement | null = null;
  /**
   * 保留中の板の「離した先」。🔴 `data-pkc-x/y/w/h` には書かない ── 属性は**本文から描いた値**であり、
   * 「本文に書けた」の印として読む側が居る(smoke の観測点も同じ)。離した時点で書くと、
   * 書込が飛んでいる間に「もう書けた」と読まれ、続けて頼んだ書換(形を変える等)が断られる(#1481)。
   */
  let pendingTo:
    | { x: number; y: number }
    | { w: number; h: number }
    | { x: number; y: number; w: number; h: number }
    | null = null;
  let pendingCleanup: (() => void) | null = null;

  /**
   * 🔴 **線とミニマップの追従は 1 コマ 1 回**(v4.0 仕上げ Polish PR-C)── 手が動くたびに要求を貯め、次のコマでまとめて引き直す。
   * ⚠ 動かしていない間は要求しない(定常コスト 0)。外すときは必ず取り消す。
   */
  const win = doc.defaultView;
  let syncRaf: number | null = null;
  const syncHosts = new Set<HTMLElement>();
  const flushLiveSync = (): void => {
    syncRaf = null;
    const hosts = [...syncHosts];
    syncHosts.clear();
    for (const h of hosts) {
      if (!h.isConnected) continue;
      syncPlaceLinesLive(h);
      syncCanvasMinimapLive(h);
    }
  };
  const requestLiveSync = (host: HTMLElement | null): void => {
    if (host === null) return;
    syncHosts.add(host);
    if (syncRaf !== null) return;
    if (win !== null && typeof win.requestAnimationFrame === 'function') syncRaf = win.requestAnimationFrame(flushLiveSync);
    else flushLiveSync();
  };
  const cancelLiveSync = (): void => {
    if (syncRaf !== null && win !== null) win.cancelAnimationFrame(syncRaf);
    syncRaf = null;
    syncHosts.clear();
  };

  /** 掴みの後始末(オートパンを止め、補助線を消す)。⚠ 離した / 取りやめ / 外した、のどれでも必ず通す。 */
  const endDragExtras = (d: Drag): void => {
    d.panner?.stop();
    d.panner = null;
    clearCanvasGuides(d.host);
    clearCanvasGuides(d.block.parentElement);
  };

  const onPointerDown = (e: PointerEvent): void => {
    swallowClick = false;
    if (e.button !== 0) return;
    // ⚠ 矢印で動かしかけた物が在れば、掴む前に書いておく(見た目と本文を食い違わせない)
    if (nudge !== null) commitNudge();
    // ⚠ 2 本目の指では掴み直さない ── 前の掴みを restore せず捨てると、
    //   1 枚目が動かした見た目のまま置き去りになる(レビュー 2026-08-28)
    if (drag !== null) return;
    const grip = (e.target as Element | null)?.closest<HTMLElement>(HANDLE_SELECTOR);
    const block = grip?.closest<HTMLElement>('.pkc-format-block.pkc-place') ?? null;
    if (!grip || block === null) return;
    // ⚠ 前のドロップの保留(タイマー / 購読)が残っていれば、掴んだ板と同じときだけ解除する(#1481 2)
    // 画面の他所や別の板を押したときは保留を解除しない(別所クリックでロールバックが効かなくなるのを防ぐ)
    // 🔑 描き直し前に同じ板を掴み直したら、起点は属性(まだ古い本文の値)ではなく離した先にする(#1481 1)
    const to = pendingCleanup !== null && block === pendingBlock ? pendingTo : null;
    if (pendingCleanup !== null && block === pendingBlock) {
      pendingCleanup();
      pendingCleanup = null;
    }
    const wAttr =
      to !== null && 'w' in to ? String(to.w) : block.getAttribute('data-pkc-w');
    const hAttr =
      to !== null && 'h' in to ? String(to.h) : block.getAttribute('data-pkc-h');
    const xAttr = to !== null && 'x' in to ? String(to.x) : block.getAttribute('data-pkc-x');
    const yAttr = to !== null && 'y' in to ? String(to.y) : block.getAttribute('data-pkc-y');
    drag = {
      block,
      host: block.parentElement,
      pointerId: e.pointerId,
      mode: grip.getAttribute('data-pkc-field') === 'place-size' ? 'size' : 'move',
      startClientX: e.clientX,
      startClientY: e.clientY,
      startX: Number(xAttr) || 0,
      startY: Number(yAttr) || 0,
      startW: wAttr === null ? block.offsetWidth : Number(wAttr) || 0,
      startH: hAttr === null ? block.offsetHeight : Number(hAttr) || 0,
      attrW: wAttr !== null,
      attrH: hAttr !== null,
      rot: placeRotateOf(block.getAttribute('data-pkc-rotate')),
      others:
        grip.getAttribute('data-pkc-field') === 'place-size'
          ? []
          : groupMates(block, to !== null),
      zoom: canvasZoomOf(block.parentElement),
      infinite: isCanvasHost(block.parentElement),
      moved: false,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      alt: e.altKey,
      panX: 0,
      panY: 0,
      appliedDx: 0,
      appliedDy: 0,
      snap: null,
      panner: null,
    };
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      // 捕まえられない環境でも、下の pointermove は document から届く
    }
    e.preventDefault();
  };

  /**
   * 🔴 **掴んでいる最中に要素が作り直されたら、同じ板の新しい要素へ掴みを移す**(#1499)。
   * ⚠ 移さないと、外れた古い要素を動かし続けるので画面の板は元の位置のまま動かず、
   *   離しても古い要素の行番号で書くか(本文がずれていれば別の行)、何も起きない。
   * 🔑 同じ板かは **id** で見る(本文の `#…`。線も id で板を指す)。id が無い板は**開き行**で見る
   *   (描き直しの理由が別の塊の変更なら、この板の開き行は変わらない)。見つからなければ移さない。
   * 起点(掴んだ時点の位置・大きさ)は掴んだときの値のまま ── 動かした量は手の動きで決まる。
   */
  const refind = (host: HTMLElement, old: HTMLElement): HTMLElement | null => {
    const id = old.id;
    const line = old.getAttribute('data-pkc-source-line');
    const blocks = host.querySelectorAll<HTMLElement>('.pkc-format-block.pkc-place');
    for (const el of blocks) {
      const same =
        id !== '' ? el.id === id : line !== null && el.getAttribute('data-pkc-source-line') === line;
      if (!same) continue;
      // 見えている大きさ・位置を新しい要素へ写す(次の pointermove を待たずに、手の下へ戻す)
      for (const prop of ['left', 'top', 'width', 'height'] as const) {
        const v = old.style.getPropertyValue(prop);
        if (v !== '') el.style.setProperty(prop, v);
      }
      return el;
    }
    return null;
  };
  const follow = (d: Drag): void => {
    if (d.host === null || !d.host.isConnected) return;
    // 🔴 仲間も同じ(#530 段⑤b)── 掴んだ塊が無事でも、仲間だけ作り直されていることがある
    for (const m of d.others) {
      if (m.block.isConnected) continue;
      const el = refind(d.host, m.block);
      if (el !== null) m.block = el;
    }
    if (d.block.isConnected) return;
    const el = refind(d.host, d.block);
    if (el !== null) d.block = el;
  };

  /**
   * 🔴 **吸い付く相手を測る**(初めて動いたときに 1 回)── 動かしていない付箋の四角と、動かす全員の起点の外接四角。
   * ⚠ 起点は属性ではなく掴んだ時点の値(`startX` / `startY` ── 描き直し前の掴み直しでも離した先から測る)。
   */
  const measureSnap = (d: Drag): NonNullable<Drag['snap']> => {
    const host = d.block.parentElement;
    const moving = new Set<HTMLElement>([d.block, ...d.others.map((m) => m.block)]);
    const targets: CanvasRect[] = [];
    if (host !== null) {
      for (const el of host.querySelectorAll<HTMLElement>(':scope > .pkc-format-block.pkc-place')) {
        if (!moving.has(el)) targets.push(worldRect(rectOf(el)));
      }
    }
    const start = boundsOf(
      [d as { block: HTMLElement; startX: number; startY: number }, ...d.others].map((m) =>
        worldRect({ ...rectOf(m.block), x: m.startX, y: m.startY }),
      ),
    );
    return { targets, start };
  };

  /**
   * 🔴 **位置を掴んでいるときの 1 コマ**(Polish PR-C)── 手の位置 + オートパンで送った分から動かした量を出し、
   * 下限(`clampGroupDelta`)→ スナップ(Alt を押していなければ)→ もう一度下限、の順で当てる。
   * 🔑 当てた量は `appliedDx` / `appliedDy` に残す ── 離したときはこれを書く(見た目と書く値を食い違わせない)。
   */
  const applyMove = (d: Drag): void => {
    const dx = (d.lastClientX - d.startClientX) / d.zoom + d.panX;
    const dy = (d.lastClientY - d.startClientY) / d.zoom + d.panY;
    const starts = [d, ...d.others].map((m) => ({ x: m.startX, y: m.startY }));
    // 🔑 グループは全員で同じだけ動く(形を崩さない)。1 枚だけなら今までと同じ `max(0, start + d)`
    let c = clampGroupDelta(starts, dx, dy, { infinite: d.infinite });
    const host = d.block.parentElement;
    if (!d.alt) {
      d.snap ??= measureSnap(d);
      const start = d.snap.start;
      if (start !== null && d.snap.targets.length > 0) {
        const box = { x: start.x + c.dx, y: start.y + c.dy, w: start.w, h: start.h };
        const s = computeSnapGuides(box, d.snap.targets, snapThresholdFor(d.zoom));
        const want = { dx: c.dx + s.snapDx, dy: c.dy + s.snapDy };
        const c2 = clampGroupDelta(starts, want.dx, want.dy, { infinite: d.infinite });
        // ⚠ 下限で止まった軸の補助線は出さない(揃っていない線を見せない)
        const guides = s.guides.filter((g) => (g.axis === 'x' ? c2.dx === want.dx : c2.dy === want.dy));
        c = c2;
        if (host !== null) showCanvasGuides(host, guides);
      } else if (host !== null) {
        clearCanvasGuides(host);
      }
    } else {
      clearCanvasGuides(host);
    }
    d.appliedDx = c.dx;
    d.appliedDy = c.dy;
    d.block.style.left = `${d.startX + c.dx}px`;
    d.block.style.top = `${d.startY + c.dy}px`;
    for (const m of d.others) {
      m.block.style.left = `${m.startX + c.dx}px`;
      m.block.style.top = `${m.startY + c.dy}px`;
    }
    requestLiveSync(host);
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (drag === null || e.pointerId !== drag.pointerId) return;
    follow(drag);
    const sx = e.clientX - drag.startClientX;
    const sy = e.clientY - drag.startClientY;
    // ⚠ 押すと掴むの境目は**画面の px** で見る(倍率で割ると、縮小した板では掴みにくくなる)
    if (!drag.moved && Math.abs(sx) < DRAG_SLOP && Math.abs(sy) < DRAG_SLOP) return;
    drag.moved = true;
    drag.lastClientX = e.clientX;
    drag.lastClientY = e.clientY;
    drag.alt = e.altKey;
    const dx = sx / drag.zoom;
    const dy = sy / drag.zoom;
    if (drag.mode === 'size') {
      if (drag.rot !== 0) {
        // 🔴 回した付箋(#530 段⑤d)── 付箋の向きで伸ばし、掴んだ角の反対側(左上)を画面で動かさない
        const r = resizeRotated(sizeStart(drag), drag.rot, dx, dy, { w: MIN_W, h: MIN_H });
        drag.block.style.width = `${r.w}px`;
        drag.block.style.height = `${r.h}px`;
        drag.block.style.left = `${r.x}px`;
        drag.block.style.top = `${r.y}px`;
      } else {
        drag.block.style.width = `${Math.max(MIN_W, drag.startW + dx)}px`;
        drag.block.style.height = `${Math.max(MIN_H, drag.startH + dy)}px`;
      }
      requestLiveSync(drag.block.parentElement);
      return;
    }
    applyMove(drag);
    // 🔴 無限キャンバスでは、枠の端へ寄せたら画面を送る(付箋は手の下に留める)
    if (drag.infinite) {
      const d = drag;
      d.panner ??= createEdgePanner(d.host ?? d.block.parentElement!, (vx, vy) => {
        if (drag !== d) return;
        d.panX += vx / d.zoom;
        d.panY += vy / d.zoom;
        applyMove(d);
      });
      d.panner?.update(e.clientX, e.clientY);
    }
  };

  const sizeStart = (d: Drag): { x: number; y: number; w: number; h: number } => ({
    x: d.startX,
    y: d.startY,
    w: d.startW,
    h: d.startH,
  });

  const restore = (d: Drag): void => {
    // 🔴 線とミニマップも元の位置へ戻す(次のコマで 1 回)
    requestLiveSync(d.block.parentElement);
    if (d.mode === 'size') {
      if (d.rot !== 0) {
        d.block.style.left = `${d.startX}px`;
        d.block.style.top = `${d.startY}px`;
      }
      if (d.attrW) d.block.style.width = `${d.startW}px`;
      else d.block.style.removeProperty('width');
      if (d.attrH) d.block.style.height = `${d.startH}px`;
      else d.block.style.removeProperty('height');
      return;
    }
    d.block.style.left = `${d.startX}px`;
    d.block.style.top = `${d.startY}px`;
    for (const m of d.others) {
      m.block.style.left = `${m.startX}px`;
      m.block.style.top = `${m.startY}px`;
    }
  };

  /**
   * 🔴 離した位置・大きさを楽観的に維持し、断られたときだけ戻す(#1464 案 3)。
   * worker 往復を待つ約 190ms の間、板が元の位置へ戻って見える体験を解消する。
   * 異常系(エラー発生 / 上限時間経過)では元の位置・大きさへロールバックする。
   */
  const commitPendingDrop = (
    d: Drag,
    action:
      | { type: 'MOVE_PLACE'; lid: string; line: number; x: number; y: number }
      | { type: 'MOVE_PLACES'; lid: string; moves: ReadonlyArray<{ line: number; x: number; y: number }> }
      | { type: 'RESIZE_PLACE'; lid: string; line: number; w: number; h: number }
      // 🔴 回した付箋の伸縮は位置も一緒に書く(#530 段⑤d。`SET_PLACE_RECT` ── 新しい書換の口は要らない)
      | { type: 'SET_PLACE_RECT'; lid: string; line: number; rect: { x: number; y: number; w: number; h: number } },
  ): void => {
    if (pendingCleanup !== null) {
      pendingCleanup();
      pendingCleanup = null;
    }
    const block = d.block;
    pendingBlock = block;
    pendingTo =
      action.type === 'MOVE_PLACE'
        ? { x: action.x, y: action.y }
        : action.type === 'MOVE_PLACES'
          ? { x: action.moves[0]!.x, y: action.moves[0]!.y } // 先頭は掴んだ塊
          : action.type === 'SET_PLACE_RECT'
            ? action.rect
            : { w: action.w, h: action.h };
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubs: (() => void)[] = [];

    const cleanup = (): void => {
      if (pendingCleanup === cleanup) {
        pendingCleanup = null;
        pendingBlock = null;
        pendingTo = null;
      }
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      for (const u of unsubs) u();
      unsubs = [];
    };
    pendingCleanup = cleanup;

    const rollback = (): void => {
      cleanup();
      restore(d);
    };

    // 1. 本文書換の要求が通ったかをイベントで捕える(同文の再発・既存エラーでも確実に同期判定)
    let requested = false;
    const unbindEvent = dispatcher.onEvent((ev) => {
      if (ev.type === 'REQUEST_BODY_REWRITE') {
        requested = true;
      }
    });
    unsubs.push(unbindEvent);

    // 2. 状態の監視: 非同期エラー発生で戻す / 描画完了で成功終了
    // ⚠ 同期の門(bodyWriteBlockReason / 編集開始中など)で断られた場合は下の !requested で即時戻す。
    //   非同期(worker 競合など)で断られた場合は state.error の変化で戻す。
    //   🔴 断り文が直前と同じ字でも、エラーの番号(`errorSeq`)が進めば拾う(#2259 段ウ。直す前は 2000ms の期限まで待った)。
    const startError = errorMark(dispatcher.getState());
    // 🔴 書込が着いた印 ── 画面の本文が書く前から変わったら、書込は着いている(`BODY_REWRITTEN` が本文を差し替える)。
    //   着いた後は戻さない: 遅れて立った別の理由のエラーや 2000ms の期限で、書けた位置から跳び戻らせない。
    const startBody = screenBodyOf(dispatcher.getState(), action.lid);
    const unbindState = dispatcher.onState((state) => {
      if (startBody !== null) {
        const shown = screenBodyOf(state, action.lid);
        if (shown !== null && shown !== startBody) {
          cleanup();
          return;
        }
      }
      if (newErrorSince(state, startError) !== null) {
        rollback();
        return;
      }
      // 再描画で新しい要素に差し替えられた(正常完了: 古い要素が外れた)
      if (!block.isConnected) {
        cleanup();
        return;
      }
    });
    unsubs.push(unbindState);

    // 3. タイムアウト上限(2000ms: 1秒以上。書込の着いた印も描き直しも来ないときだけ戻す ── 上の印が来れば監視ごと外れる)
    // 期限が来たとき、すでに要素が外れていれば(再描画済み)何もしない(#1481 6)
    timer = setTimeout(() => {
      if (!block.isConnected) {
        cleanup();
        return;
      }
      rollback();
    }, 2000);

    // 4. 本文書換の dispatch
    dispatcher.dispatch(action);

    // 5. 同期判定: bodyRewriteGate で断られた場合(REQUEST_BODY_REWRITE が出ない)はその場で戻す(#1481 c')
    if (!requested) {
      rollback();
    }
  };

  /**
   * 🔴 **別のタブが編集中なら、離した付箋を元へ戻して理由を出す**(依頼 118-4)。
   * 確かめが要らない回(口が無い / このタブが自分で編集中)は**同期のまま**書く ── 離した直後の手応えを変えない。
   */
  type PendingAction = Parameters<typeof commitPendingDrop>[1];
  const registerPendingDrop = (d: Drag, action: PendingAction): void => {
    if (locks === undefined || elsewhereCheckNotNeeded(dispatcher, locks, action.lid)) {
      commitPendingDrop(d, action);
      return;
    }
    void editedElsewhereReason(dispatcher, locks, action.lid).then((why) => {
      if (why !== null) {
        restore(d);
        dispatcher.dispatch({ type: 'OP_FAILED', error: `${why}(付箋は元の位置に戻しました)` });
        return;
      }
      commitPendingDrop(d, action);
    });
  };

  /** 矢印で動かした先を書く前に、別のタブの編集を確かめる(見た目は既に戻してある ── 断ったら理由だけ出す)。 */
  const fireUnlessElsewhere = (lid: string, fire: () => void): void => {
    if (locks === undefined || elsewhereCheckNotNeeded(dispatcher, locks, lid)) {
      fire();
      return;
    }
    void editedElsewhereReason(dispatcher, locks, lid).then((why) => {
      if (why !== null) dispatcher.dispatch({ type: 'OP_FAILED', error: why });
      else fire();
    });
  };

  const targetOf = (block: HTMLElement): { lid: string; line: number } | null =>
    placeTargetOf(block, dispatcher);

  const onPointerUp = (e: PointerEvent): void => {
    if (drag === null || e.pointerId !== drag.pointerId) return;
    const d = drag;
    drag = null;
    endDragExtras(d);
    if (!d.moved) return;
    swallowClick = true;
    // 🔴 書く前に、作り直された板へ掴みを移す(古い要素の行番号で書かない ── #1499)
    follow(d);
    // 🔴 離した手の位置で最後の 1 コマを当てる(吸い付き・オートパンの分も込みで、書く値を見た目と揃える)
    if (d.mode === 'move') {
      d.lastClientX = e.clientX;
      d.lastClientY = e.clientY;
      d.alt = e.altKey;
      applyMove(d);
      clearCanvasGuides(d.block.parentElement);
    }
    /**
     * 🔴 離した瞬間に ● ⊕ の層を消す(#1464 段 2)── 掴んでいる間もマウスは板の上に在るので
     *   層は必ず在り、残したまま書くと直後の描き直しが**全塊の作り直し**へ倒れる
     *   (`clearConnectLayer` の注釈)。⚠ 書く前に消す ── 書いた後の描き直し(BODY_REWRITTEN)が
     *   この層を host の子として数える。
     */
    clearConnectLayer(d.block.parentElement);
    const dx = (e.clientX - d.startClientX) / d.zoom;
    const dy = (e.clientY - d.startClientY) / d.zoom;
    if (d.mode === 'size') {
      if (d.rot !== 0) {
        const r = resizeRotated(sizeStart(d), d.rot, dx, dy, { w: MIN_W, h: MIN_H });
        const rect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
        // 🔑 取りやめ(元の大きさへ戻して離す)は書かない
        if (rect.x === d.startX && rect.y === d.startY && rect.w === d.startW && rect.h === d.startH) {
          restore(d);
          return;
        }
        const t = targetOf(d.block);
        if (t === null) {
          restore(d);
          return;
        }
        registerPendingDrop(d, { type: 'SET_PLACE_RECT', lid: t.lid, line: t.line, rect });
        return;
      }
      const w = Math.max(MIN_W, Math.round(d.startW + dx));
      const h = Math.max(MIN_H, Math.round(d.startH + dy));
      // 🔑 取りやめ(元の大きさへ戻して離す)は書かない ── 位置と同じ理由(下)
      if (w === d.startW && h === d.startH) {
        restore(d);
        return;
      }
      const t = targetOf(d.block);
      if (t === null) {
        restore(d);
        return;
      }
      registerPendingDrop(d, { type: 'RESIZE_PLACE', lid: t.lid, line: t.line, w, h });
      return;
    }
    // 🔑 グループは全員で同じだけ ── 当てた量(`applyMove` の下限・吸い付き・オートパン込み)をそのまま書く(見た目と書く値を食い違わせない)
    const c = { dx: d.appliedDx, dy: d.appliedDy };
    // ⚠ 下限は `clampGroupDelta` が決める(通常表示は 0、キャンバスは負の端)── ここで 0 に丸め直さない
    const x = Math.round(d.startX + c.dx);
    const y = Math.round(d.startY + c.dy);
    // 🔑 取りやめ(元の位置へ戻して離す)は**何も書かず、何も言わない** ──
    //   dispatch すると「値が変わらない」が下流で競合の顔をする(UX レビュー所見 2)
    if (x === d.startX && y === d.startY) {
      restore(d);
      return;
    }
    const t = targetOf(d.block);
    if (t === null) {
      restore(d);
      return;
    }
    if (d.others.length === 0) {
      registerPendingDrop(d, { type: 'MOVE_PLACE', lid: t.lid, line: t.line, x, y });
      return;
    }
    // 🔴 グループ: 全員の行を同じ引き方(`targetOf`)で引く ── 1 枚でも引けなければ 1 枚も書かない
    const moves = [{ line: t.line, x, y }];
    for (const m of d.others) {
      const mt = targetOf(m.block);
      if (mt === null || mt.lid !== t.lid) {
        restore(d);
        return;
      }
      moves.push({
        line: mt.line,
        x: Math.round(m.startX + c.dx),
        y: Math.round(m.startY + c.dy),
      });
    }
    registerPendingDrop(d, { type: 'MOVE_PLACES', lid: t.lid, moves });
  };

  const onPointerCancel = (): void => {
    if (drag === null) return;
    endDragExtras(drag);
    follow(drag); // 作り直されていれば、見えている方を戻す
    restore(drag); // 途中で切れたら戻す(本文はまだ書いていない)
    drag = null;
  };

  const onClick = (e: MouseEvent): void => {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  };

  /** 矢印で動かした見た目を捨てて戻す(何も書かない)。 */
  const cancelNudge = (): void => {
    if (nudge === null) return;
    const n = nudge;
    nudge = null;
    if (n.timer !== null) clearTimeout(n.timer);
    n.block.style.left = `${n.startX}px`;
    n.block.style.top = `${n.startY}px`;
    for (const m of n.others) {
      m.block.style.left = `${m.startX}px`;
      m.block.style.top = `${m.startY}px`;
    }
    requestLiveSync(n.block.parentElement);
  };

  /**
   * 矢印で動かした先を **1 回だけ**書く(手が止まってから / 掴む直前)。
   * ⚠ 矢印キー操作では見た目をいったん戻し、書けた位置へは再描画で置き直す
   * (マウスで離したときと異なり、キー操作は焦点を返す印を器に置く都合上この作法を維持する)。
   * 🔑 焦点を返す印を器へ置く ── 再描画で口が作り直されるので、返すのは `applyPlaceLayout`。
   */
  function commitNudge(): void {
    if (nudge === null) return;
    const n = nudge;
    cancelNudge();
    if (n.x === n.startX && n.y === n.startY) return;
    const t = targetOf(n.block);
    if (t === null) return;
    const lineRaw = n.block.getAttribute('data-pkc-place-line');
    const host = n.block.closest<HTMLElement>('.pkc-board-host');
    if (host !== null && lineRaw !== null) host.setAttribute(PLACE_FOCUS_ATTR, lineRaw);
    if (n.others.length === 0) {
      fireUnlessElsewhere(t.lid, () =>
        dispatcher.dispatch({ type: 'MOVE_PLACE', lid: t.lid, line: t.line, x: n.x, y: n.y }),
      );
      return;
    }
    // 🔴 グループ(#530 段⑤b)── 仲間も同じだけ動かして 1 回で書く。1 枚でも引けなければ 1 枚も書かない
    const moves = [{ line: t.line, x: n.x, y: n.y }];
    for (const m of n.others) {
      const mt = targetOf(m.block);
      if (mt === null || mt.lid !== t.lid) return;
      moves.push({ line: mt.line, x: m.startX + (n.x - n.startX), y: m.startY + (n.y - n.startY) });
    }
    fireUnlessElsewhere(t.lid, () => dispatcher.dispatch({ type: 'MOVE_PLACES', lid: t.lid, moves }));
  }

  /**
   * 🔴 **マウスで掴んでいる最中のキー**(Polish PR-C)── `Esc` で取りやめ(見た目・線・ミニマップを元へ)、
   * `Alt` の押し離しでスナップを外す / 戻す(手が止まっていても、その場で置き直す)。
   * @returns 受けた
   */
  const onDragKey = (e: KeyboardEvent): boolean => {
    const d = drag;
    if (d === null) return false;
    if (e.key === 'Escape' && e.type === 'keydown') {
      e.preventDefault();
      e.stopImmediatePropagation(); // 🔴 開いているノートまで閉じない
      endDragExtras(d);
      follow(d);
      restore(d);
      drag = null;
      // ⚠ 取りやめた後の離す指の click を、塊の中の押し物へ落とさない
      swallowClick = d.moved;
      return true;
    }
    if (e.key === 'Alt') {
      e.preventDefault(); // ⚠ Alt を離したときにブラウザのメニューへ焦点を取られない
      const alt = e.type === 'keydown';
      if (d.alt !== alt && d.moved && d.mode === 'move') {
        d.alt = alt;
        applyMove(d);
      } else {
        d.alt = alt;
      }
      return true;
    }
    return false;
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    onDragKey(e);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (onDragKey(e)) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const grip = (e.target as Element | null)?.closest<HTMLElement>('[data-pkc-field="place-grip"]');
    const block = grip?.closest<HTMLElement>('.pkc-format-block.pkc-place') ?? null;
    if (!grip || block === null) return;
    if (e.key === 'Escape') {
      if (nudge === null) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // 🔴 動かしている最中だけ止める(開いているノートまで閉じない)
      cancelNudge();
      return;
    }
    const step = e.shiftKey ? NUDGE_STEP_SHIFT : NUDGE_STEP;
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
    if (dx === 0 && dy === 0) return;
    if (drag !== null) return; // 掴んでいる最中の矢印は無視(2 つの手で同じ塊を動かさない)
    e.preventDefault(); // ⚠ 画面が一緒に流れないように(`pane-resize` と同じ)
    if (nudge !== null && nudge.block !== block) commitNudge(); // 別の塊へ移った ── 前の塊は書く
    if (nudge === null) {
      nudge = {
        block,
        others: groupMates(block, false),
        startX: Number(block.getAttribute('data-pkc-x')) || 0,
        startY: Number(block.getAttribute('data-pkc-y')) || 0,
        x: 0,
        y: 0,
        timer: null,
      };
      nudge.x = nudge.startX;
      nudge.y = nudge.startY;
    }
    // 🔑 グループは全員で同じだけ(左上が 0 を下回らない ── 1 枚だけなら今までと同じ `max(0, …)`)
    const c = clampGroupDelta(
      [nudge, ...nudge.others].map((m) => ({ x: m.startX, y: m.startY })),
      nudge.x + dx - nudge.startX,
      nudge.y + dy - nudge.startY,
      { infinite: isCanvasHost(block.parentElement) },
    );
    nudge.x = nudge.startX + c.dx;
    nudge.y = nudge.startY + c.dy;
    block.style.left = `${nudge.x}px`;
    block.style.top = `${nudge.y}px`;
    for (const m of nudge.others) {
      m.block.style.left = `${m.startX + c.dx}px`;
      m.block.style.top = `${m.startY + c.dy}px`;
    }
    requestLiveSync(block.parentElement);
    if (nudge.timer !== null) clearTimeout(nudge.timer);
    nudge.timer = setTimeout(commitNudge, NUDGE_SETTLE_MS);
  };

  doc.addEventListener('pointerdown', onPointerDown);
  doc.addEventListener('pointermove', onPointerMove);
  doc.addEventListener('pointerup', onPointerUp);
  doc.addEventListener('pointercancel', onPointerCancel);
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('keyup', onKeyUp, true);
  return () => {
    cancelNudge(); // ⚠ 外した後に timer が dispatch しない
    if (drag !== null) {
      endDragExtras(drag);
      drag = null;
    }
    cancelLiveSync(); // ⚠ 外した後に rAF が線を引き直さない
    if (pendingCleanup !== null) {
      pendingCleanup();
      pendingCleanup = null;
    }
    doc.removeEventListener('pointerdown', onPointerDown);
    doc.removeEventListener('pointermove', onPointerMove);
    doc.removeEventListener('pointerup', onPointerUp);
    doc.removeEventListener('pointercancel', onPointerCancel);
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('keyup', onKeyUp, true);
  };
}
