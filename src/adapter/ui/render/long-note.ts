/**
 * 🔴 **長大なノートの「画面の外を描かない」印と、飛んだ後の合わせ直し**(#1467、裁定 21 = A)。
 *
 * 印 `data-pkc-long-note` を**読む面の本文の器**(`detail-body`)と**ライブエディタの器**(`editor-live`)に付けると、
 * CSS(`app.css`)が直下の塊に `content-visibility: auto` を掛ける。判定は
 * `features/markdown/long-note.ts` の 1 本 ── **5,000 行以下のノートには印を付けない**。
 * ⚠ ライブエディタ(`editor-live`)にも付ける(依頼 28 = B を測り直して覆した。根拠は `detail.ts` の注記)。
 *
 * ⚠ 画面の外の塊は**見積もりの高さ**(`contain-intrinsic-block-size: auto …`)で並ぶ。描かれて初めて実寸になる
 *   (`auto` で憶える)ので、**離れた塊へ飛ぶと、飛び先の周りが描かれた瞬間に位置がずれる**。
 *   飛ぶ口(目次・探す・追記・添付の使用箇所)は {@link settleJump} で 1 度だけ合わせ直す。
 */
import { isLongNote } from '@features/markdown/long-note';

export const LONG_NOTE_ATTR = 'data-pkc-long-note';

/** 本文の長さに合わせて印を付ける / 外す(冪等)。 */
export function syncLongNote(host: HTMLElement, body: string): void {
  if (isLongNote(body)) {
    if (!host.hasAttribute(LONG_NOTE_ATTR)) host.setAttribute(LONG_NOTE_ATTR, '');
  } else if (host.hasAttribute(LONG_NOTE_ATTR)) {
    host.removeAttribute(LONG_NOTE_ATTR);
  }
}

const STOP_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * 飛んだ後、**次の描画の後に 1 度だけ**同じ飛び方をやり直す。
 *
 * @param el 飛び先(印の付いた器の中にいるときだけ働く ── それ以外は何もしない)
 * @param go 飛ぶ処理。⚠ **冪等であること**(`scrollIntoView` / 「目的の位置へ寄せる」)。
 *   合っていれば動かさないので、ずれていなければ無害。
 * ⚠ user が自分で動かしたら手を離す(wheel / touch / key / pointer)。⚠ 期限つき。
 */
export function settleJump(el: Element, go: () => void): void {
  if (el.closest(`[${LONG_NOTE_ATTR}]`) === null) return;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  if (win === null || typeof win.requestAnimationFrame !== 'function') return;
  let done = false;
  let frame = 0;
  const stop = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    for (const t of STOP_EVENTS) doc.removeEventListener(t, stop, true);
  };
  const timer = setTimeout(stop, 1500);
  for (const t of STOP_EVENTS) doc.addEventListener(t, stop, true);
  // 1 フレーム目: 飛び先の周りが描かれて実寸になる。2 フレーム目: 配置が落ち着いた後で 1 度だけ合わせる
  const tick = (): void => {
    if (done) return;
    if (++frame < 2) {
      win.requestAnimationFrame(tick);
      return;
    }
    if (el.isConnected) go();
    stop();
  };
  win.requestAnimationFrame(tick);
}

/**
 * 🔴 **画像の読み込みで位置がずれても、飛び先に居続ける**(#1170。#2138 ⑥ でデータフロー図のノードと共有)。
 *
 * ⚠ 本文の画像は `loading="lazy"` で、読み込むまで高さが無い。**送った後に上の画像が
 *   育つと、飛び先が画面の外へ押し流される**(「飛んだのに見えない」)。段組み(横送り)では
 *   育った画像が段の配置を動かし、飛び先が**隣の段へ押し出される**(#2138 ⑥ で実測)。
 * 🔑 送った後の短い間だけ、器の中の画像の `load`(捕まえる側で拾う)のたびに、飛び先が画面の外へ
 *   押し出されていれば送り直す(見えている間は動かさない ── 本文の中のツールの枠の `load` も拾うので、
 *   無条件に送ると user が次に押そうとした物が手元で動く。#2138 ⑥)。
 * ⚠ **user が自分で動かしたら手を離す**(wheel / touch / key)── 勝手に引き戻さない。
 * ⚠ 期限つき(永久に聞かない)。
 *
 * @param go 送る処理(省けば塊を画面の中央へ。段組みでは横も中央へ)。⚠ 冪等であること。
 *   最初の 1 回だけ `first` を渡す(滑らかに送るなど)── 送り直しは即時にする。
 */
export function scrollSettled(
  host: HTMLElement,
  el: HTMLElement,
  go: (first: boolean) => void = (first) => {
    void first;
    el.scrollIntoView(
      el.closest('[data-pkc-columns-on]') !== null ? { block: 'center', inline: 'center' } : { block: 'center' },
    );
  },
): void {
  const again = (): void => go(false);
  go(true);
  /** 画面の外へ押し出されていれば送り直す(`load` と大きさの変化の口)。 */
  const follow = (): void => {
    if (pushedOut()) again();
  };
  // 🔴 長大なノートは、飛び先の周りが描かれて実寸になった後に 1 度だけ合わせ直す(#1467)
  settleJump(el, again);
  let done = false;
  /**
   * 🔴 飛び先そのものの大きさが変わったときも送り直す(#2138 ⑥)── グラフは PNG の `<img>` だけでなく
   *   描画の器(canvas)で育つことがあり、`load` が来ない。段組みでは育った塊が段の配置ごと動かす。
   * ⚠ 最初の通知(observe した直後の今の大きさ)は送り直さない(送ったばかりの滑らかな送りを止めない)。
   * ⚠ **画面の外へ押し出されたときだけ**送り直す ── 見えている間に動かすと、user が次に押そうとした物
   *   (図の「閉じる」等)が手元で動く(#2138 ⑥ の smoke で実際に押し損ねた)。
   */
  const win = host.ownerDocument.defaultView;
  const pushedOut = (): boolean => {
    const r = el.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const vw = win?.innerWidth ?? 0;
    const vh = win?.innerHeight ?? 0;
    // 見えている範囲 = 画面 ∩ 器(段組みでは器が横に送る箱で、その外は見えない)
    const left = Math.max(0, h.width > 0 ? h.left : 0);
    const right = Math.min(vw, h.width > 0 ? h.right : vw);
    const top = Math.max(0, h.height > 0 ? h.top : 0);
    const bottom = Math.min(vh, h.height > 0 ? h.bottom : vh);
    return !(r.right > left && r.left < right && r.bottom > top && r.top < bottom);
  };
  let seen = false;
  const ro =
    win !== null && typeof win.ResizeObserver === 'function'
      ? new win.ResizeObserver(() => {
          if (!seen) {
            seen = true;
            return;
          }
          if (!done) follow();
        })
      : null;
  ro?.observe(el);
  const stop = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    ro?.disconnect();
    host.removeEventListener('load', follow, true);
    for (const t of STOP_EVENTS) host.ownerDocument.removeEventListener(t, stop, true);
  };
  const timer = setTimeout(stop, 1500);
  host.addEventListener('load', follow, true);
  for (const t of STOP_EVENTS) host.ownerDocument.addEventListener(t, stop, true);
}
