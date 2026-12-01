/**
 * 🔴 **アプリとして入れて開いているか(PWA)を、文書の印にする**(A1。user 裁定 2026-11-22)。
 *
 * ブラウザのタブで開いている間は、ブラウザ自身の戻る・進むが在るので、左上のアプリの中の `‹ ›` は出さない(パソコンの幅)。
 * アプリとして入れて開いたときはブラウザの戻るが無いので、`‹ ›` を標準のボタンの大きさで出す(見え方は `app.css` の `[data-pkc-standalone]`)。
 * 🔴 「アプリとして開いているか」の判定は `installed-app.ts` の `isInstalledApp` の 1 本(着地前レビュー ⚠6 ── 2 か所に規則を持たない)。
 * ⚠ 印は `<html>` に付ける(どの面からも読める)。表示の形が変わったら付け直す(各 `display-mode` の `change`)。
 */
import { INSTALLED_MODES, isInstalledApp, isIosStandalone } from '@adapter/platform/installed-app';

export const STANDALONE_ATTR = 'data-pkc-standalone';

/** @returns 外す関数 */
export function installStandalone(
  doc: Document = document,
  win: Pick<Window, 'matchMedia'> = window,
  installed: () => boolean = isInstalledApp,
): () => void {
  const apply = (): void => {
    doc.documentElement.toggleAttribute(STANDALONE_ATTR, installed());
  };
  apply();
  if (typeof win.matchMedia !== 'function') return () => undefined;
  const mqs = INSTALLED_MODES.map((m) => win.matchMedia(`(display-mode: ${m})`));
  for (const mq of mqs) mq.addEventListener?.('change', apply);
  return () => {
    for (const mq of mqs) mq.removeEventListener?.('change', apply);
  };
}

/**
 * 🔴 **iOS のホーム画面の PWA の上端のぼかしの帯から、版面を逃がす**(#2141)。
 *
 * 実機(iPhone・ホーム画面の PWA・縦向き)では、OS の縁のぼかしがステータスバーの下端(`safe-area-inset-top` ≒ 59pt)から
 * さらに約 34〜38pt 下まで伸び、最上段のタブ行が丸ごと浸かる。Safari の通常のタブと横向きでは出ない。
 * 🔑 OS の挙動(`theme-color`・上端の板)に頼らず、**版面の上の余白を逃げ幅の分だけ広げる**。広げるのは `app.css` の
 *   `[data-pkc-ios-pwa-top-pad]` の 1 か所で、`--pkc-safe-top` を読む規則(版面・上端の板・メニューの高さ・ライトボックス)が一斉に揃う。
 *
 * 印は 2 つ(どちらも `<html>`):
 * | 印 | 立つとき |
 * |---|---|
 * | `data-pkc-ios-standalone` | `navigator.standalone === true`(iOS のホーム画面の PWA)。`index.html` の先頭の script も同じ印を先に立てる |
 * | `data-pkc-ios-pwa-top-pad` | 上 かつ 縦向き かつ スマホ用画面(shell の `data-pkc-layout='phone'`) |
 *
 * ⚠ **幅は見ない** ── スマホ用画面かは `PhoneLayout` が立てた shell の印を読む(幅を見るのは `PhoneLayout` 1 か所)。
 *   向きは `(orientation: portrait)`。どちらかが変わったら付け直す(向きの `change` と、shell の印の書き換え)。
 */
export const IOS_STANDALONE_ATTR = 'data-pkc-ios-standalone';
export const IOS_PWA_TOP_PAD_ATTR = 'data-pkc-ios-pwa-top-pad';
const PORTRAIT_QUERY = '(orientation: portrait)';

/** 上端を広げるか。⚠ 3 つがすべて真のときだけ(iOS のホーム画面の PWA・縦向き・スマホ用画面)。 */
export function iosPwaTopPadOn(s: { readonly ios: boolean; readonly portrait: boolean; readonly phone: boolean }): boolean {
  return s.ios && s.portrait && s.phone;
}

/** shell がスマホ用画面か(`PhoneLayout` が立てた印を読む)。 */
function shellIsPhone(doc: Document): boolean {
  return doc.querySelector('[data-pkc-region="shell"]')?.getAttribute('data-pkc-layout') === 'phone';
}

/** @returns 外す関数 */
export function installIosPwaTopPad(
  doc: Document = document,
  win: Pick<Window, 'matchMedia'> = window,
  ios: () => boolean = isIosStandalone,
): () => void {
  const mq = typeof win.matchMedia === 'function' ? win.matchMedia(PORTRAIT_QUERY) : null;
  const apply = (): void => {
    const html = doc.documentElement;
    const isIos = ios();
    if (html.hasAttribute(IOS_STANDALONE_ATTR) !== isIos) html.toggleAttribute(IOS_STANDALONE_ATTR, isIos);
    const on = iosPwaTopPadOn({ ios: isIos, portrait: mq?.matches === true, phone: shellIsPhone(doc) });
    if (html.hasAttribute(IOS_PWA_TOP_PAD_ATTR) !== on) html.toggleAttribute(IOS_PWA_TOP_PAD_ATTR, on);
  };
  apply();
  mq?.addEventListener?.('change', apply);
  // 🔑 スマホ用画面の出入り(`PhoneLayout` が shell の印を書き換える)を拾う。⚠ 見るのはこの 1 属性だけ
  const MO = (doc.defaultView as (Window & typeof globalThis) | null)?.MutationObserver;
  const mo = MO ? new MO(apply) : null;
  mo?.observe(doc.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-pkc-layout'] });
  return () => {
    mq?.removeEventListener?.('change', apply);
    mo?.disconnect();
  };
}
