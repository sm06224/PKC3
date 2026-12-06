/**
 * 🔴 **左の列の 3 本の帯を、どの幅でも 1 段に収める**(#1621。🟣 Gemini 裁定 = 推薦 A)。
 *
 * ## 何が起きていたか(実測。本物の build、高さ 800)
 *
 * 画面の幅が 1080px 以下になると、左の列が 180〜238px に細くなり、上のタブの帯・作る帯・
 * 下の帯(取り込む…ヘルプ)の 3 本が **それぞれ別の割れ方で 2 段**になっていた
 * (800px で 4+2 / 5+2 / 3+4。下の段に 1〜2 枚だけ残り、タブの下の段は横いっぱいに伸びる)。
 *
 * ## 直し方
 *
 * 入りきらない物を**後ろから**「⋯」の下へ畳み、押すと残りが名前つきで出る。
 * 本文の幅は変えない(左の列を太らせる案は採らなかった)。
 * - 畳むのは**見た目だけ**(`data-pkc-overflow` で `display: none`)。DOM から外さないので、
 *   帯を読む側(長押しのメニュー・縁・押せない理由)は何も変わらない。
 * - タブは**いま開いている物を畳まない**(どこに居るか分からなくなるため)。
 * - 「⋯」の中身は、長押しメニューと同じ口(`openContextMenu`)で出す。実体は `binder.ts` の
 *   `open-bar-more`。
 *
 * ⚠ 測るのは幅が変わったときだけ(`ResizeObserver`)。畳むと帯の高さが変わるので、
 *   高さの変化では測り直さない(自分の変更で輪を作らない)。
 */

import { iconSpan, markIconOnly } from './icons';

/** 畳んだ物に付ける印。⚠ `app.css` の同名の規則と、`binder.ts` の「⋯」の中身が読む。 */
export const OVERFLOW_ATTR = 'data-pkc-overflow';
/** 「⋯」を押したときの action 名。⚠ `binder.ts` の handler 表と同じ綴り。 */
export const BAR_MORE_ACTION = 'open-bar-more';
/** 「⋯」の `data-pkc-field`。 */
export const BAR_MORE_FIELD = 'bar-more';

export interface BarOverflowOptions {
  /** 畳む候補(後ろから畳む)。 */
  readonly candidates: (bar: HTMLElement) => HTMLElement[];
  /** 畳んではいけない物(いま開いているタブ)。 */
  readonly protect?: (el: HTMLElement) => boolean;
  /**
   * 幅に関係なく「⋯」の下へ回す物(#475 項目 5。空の連絡先のタブ)。
   * ⚠ 消すのではなく回す ── 「⋯」から開ける。`protect` の物(いま開いている)は回さない。
   */
  readonly forced?: (el: HTMLElement) => boolean;
  /** 「その他」の顔(既定は {@link DEFAULT_MORE})。 */
  readonly more?: BarMoreFace;
  /**
   * 🔴 「その他」を**いつも出す**(#2177 段 2。組み込みアプリのバー)── バーに常設しない物(`bar-more-source`)を
   *   一覧に持つので、引っ込めた物が無い幅でも「その他」は在る(同じものが常に同じ場所)。
   */
  readonly always?: boolean;
  /**
   * 🔴 **帯が既に持っている「その他」を使う**(#2177 段 2。情報ペインのコレクションの操作)── 自前の「その他」(`open-collection-more`)が
   *   一覧の口を持つので、2 つ目の ⋯ を作らない。⚠ 帯の直下の子であること(置き直さない)。`always` と一緒に使う。
   */
  readonly moreButton?: HTMLButtonElement;
}

/**
 * 🔴 **作るボタンの行で、いつも「その他 ▾」の下へ回す道具**(#1982 ③-b)の印。`shell.ts` が添付・録音・画面録画・時間に付ける。
 */
export const CREATE_TOOL_ATTR = 'data-pkc-create-tool';

/**
 * 「その他」の顔(帯ごとに変えられる)。
 * 🔴 **#2177 段 2 から、顔はアイコン(⋯ の絵)だけ**(標準書 §5「字の記号(▾・←・⋯)をボタンに書かない」)。
 *   `text` は**見えない名前**(器の中に残す ── 一覧の項目名・`textContent` を読む検査・読み上げはここを読む)。
 *   `label` は `aria-label`、`title` は説明(「名前: 起きること」)。
 */
export interface BarMoreFace {
  readonly text: string;
  readonly label: string;
  readonly title: string;
}
const DEFAULT_MORE: BarMoreFace = { text: 'その他', label: '入りきらない操作を開く', title: 'その他: 入りきらない操作を開きます' };
/** 作るボタンの行の「その他」(#1982 ③-b)。 */
export const CREATE_MORE: BarMoreFace = {
  text: 'その他',
  label: 'その他の作る操作を開く',
  title: 'その他: 添付・録音・画面録画・時間を計る などを開きます',
};
/** 組み込みアプリのバーの「その他」(#2177 段 2)── 入りきらない物と、バーに常設しない物(設定・低頻度)を並べる。 */
export const APP_MORE: BarMoreFace = {
  text: 'その他',
  label: 'その他の操作を開く',
  title: 'その他: 入りきらない操作と、表示の切り替え・書き出しなどを開きます',
};

/**
 * 🔴 **バーに常設しない物を置く隠した元**(#2177 段 2。標準書 §3 の Tier 4 と低頻度の操作)の `data-pkc-field`。
 * ⚠ バーの中に `hidden` で置く ── 「その他」の一覧(`binder.ts` の `open-bar-more`)が、引っ込めた物のあとに並べる。
 *   押すと**元のボタンを押す**(`click-bar-item`)ので、受け手・押せない状態・押した状態(`aria-pressed`)は元のボタンのまま。
 */
export const BAR_MORE_SOURCE_FIELD = 'bar-more-source';
/**
 * 一覧の中での名前(バーの見える名前と違うときだけ)。⚠ 次の一覧が開くボタンは「書き出す…」のように「…」を添える(標準書 §4)──
 *   バーでは ▾ の絵で示し、字には ▾ を書かない。読み手は `binder.ts` の `menuItemFromButton` と `barMoreProxyItems`。
 */
export const MENU_LABEL_ATTR = 'data-pkc-menu-label';
/** 一覧の項目から元のボタンを押す action(`binder.ts`)。 */
export const BAR_ITEM_CLICK_ACTION = 'click-bar-item';
/** 元のボタンの身元(一覧を開くたびに振る)。 */
export const BAR_ITEM_KEY_ATTR = 'data-pkc-bar-item-key';
/**
 * 🔴 **標準のバーの印**(#2177 段 2)── 一覧・情報ペイン・組み込みアプリのバー。CSS(`app.css` の `[data-pkc-bar-std]`)が
 *   アイコンだけのボタンの寸法・見えない名前・スマホの 36px を当てる。値はバーの名前(検査が読む)。
 */
/** 引っ込めた選択欄の項目が持つ、選ぶ値(#2177 段 2)。 */
export const BAR_ITEM_OPTION_ATTR = 'data-pkc-bar-option';
export const BAR_STD_ATTR = 'data-pkc-bar-std';

/**
 * 「その他」のボタンを組む。⚠ `bar-tile` ではない(自分を長押しメニューに載せない)。
 * 🔑 アイコン(⋯)だけのボタン ── 名前は器の中に残し(`markIconOnly`)、`aria-label` と `title` を必ず持つ。
 */
export function makeBarMore(face: BarMoreFace = DEFAULT_MORE): HTMLButtonElement {
  const btn = markIconOnly(document.createElement('button'));
  btn.type = 'button';
  btn.setAttribute('data-pkc-action', BAR_MORE_ACTION);
  btn.setAttribute('data-pkc-field', BAR_MORE_FIELD);
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-label', face.label);
  btn.title = face.title;
  const label = document.createElement('span');
  label.setAttribute('data-pkc-field', 'label');
  label.textContent = face.text;
  btn.append(iconSpan('more'), label);
  return btn;
}

const visible = (el: HTMLElement): boolean => el.getBoundingClientRect().width > 0;

/**
 * 見えている物の段の数。
 * 🔴 **上端ではなく縦の重なりで数える**(#2177 段 2)── 高さの違う物(36px のボタンと 18px の字、44px の「その他」)を
 *   中央で揃えた 1 段は上端がずれる。上端の種類を数えると 1 段を 3 段と読み、要らない物まで引っ込めていた(予定表のスマホ幅)。
 *   前の段の下端より下から始まる物だけを新しい段にする。
 */
export function rowCount(items: readonly HTMLElement[]): number {
  const boxes = items
    .filter(visible)
    .map((el) => el.getBoundingClientRect())
    .sort((a, b) => a.top - b.top);
  let rows = 0;
  let bottom = -Infinity;
  for (const r of boxes) {
    if (r.top >= bottom - 1) {
      rows += 1;
      bottom = r.bottom;
    } else bottom = Math.max(bottom, r.bottom);
  }
  return rows;
}

/**
 * 帯を測り直して、1 段に収まるまで後ろから畳む。
 * ⚠ 帯が表示されていない(幅 0)間は何もしない ── 畳んだ列で測ると全部畳んでしまう。
 */
export function fitBar(bar: HTMLElement, more: HTMLButtonElement, opts: BarOverflowOptions): void {
  const cands = opts.candidates(bar);
  for (const el of cands) el.removeAttribute(OVERFLOW_ATTR);
  for (const g of bar.querySelectorAll<HTMLElement>('[data-pkc-field="collection-app-group"]'))
    g.removeAttribute(OVERFLOW_ATTR);
  // 🔑 「⋯」は畳んだ物が在る間だけ **DOM にも在る**(帯のボタンの顔ぶれを、畳まない幅では変えない)
  //   ⚠ `always` の帯(組み込みアプリ)は常に末尾に在る(常設しない物の一覧を持つ)
  if (opts.always === true) {
    if (more.parentElement !== bar) bar.append(more);
  } else more.remove();
  // 🔴 左端の縦のバーの中では畳まない(#1982 ③-a-1)── 縦に並ぶので「1 段」の考えが無く、
  //   入りきらない高さは群の中で縦に送る(`app.css` の `[data-pkc-region='rail']`)
  if (bar.closest('[data-pkc-region="rail"]') !== null) return;
  if (bar.getBoundingClientRect().width === 0) return;
  /**
   * 🔴 **標準のバーは子を全部数える**(#2177 段 2。smoke の `expectStdBar` で見つけた)── 候補だけを数えると、
   *   引っ込めない物(関係グラフの範囲・ボードの選択と手書き・3D の情報)が 2 段目へ落ちても「1 段」と読んで止まっていた。
   *   ⚠ 浮いた物(バーの中に置く整列のメニュー等。`position: absolute`)は数えない。
   *   ⚠ 左の列の帯(標準のバーの印が無い)は従来どおり候補だけ(帯の外側の飾りで段を数えない)。
   */
  const std = bar.hasAttribute(BAR_STD_ATTR);
  const track = (): HTMLElement[] =>
    std
      ? [
          ...[...bar.children].filter(
            (c): c is HTMLElement =>
              c instanceof HTMLElement &&
              c !== more &&
              !c.hasAttribute(OVERFLOW_ATTR) &&
              getComputedStyle(c).position !== 'absolute',
          ),
          more,
        ]
      : [...cands.filter((c) => !c.hasAttribute(OVERFLOW_ATTR)), more];
  // 🔴 先に「回す物」を回す(幅が余っていても)── 「⋯」はその間 DOM に居る
  let forcedAny = false;
  for (const el of cands) {
    if (opts.forced?.(el) !== true || opts.protect?.(el) === true) continue;
    el.setAttribute(OVERFLOW_ATTR, '');
    forcedAny = true;
  }
  if (forcedAny) bar.append(more);
  if (rowCount(track()) <= 1) return;
  if (more.parentElement !== bar) bar.append(more);
  for (let i = cands.length - 1; i >= 0; i--) {
    const el = cands[i]!;
    if (!visible(el)) continue;
    if (opts.protect?.(el) === true) continue;
    el.setAttribute(OVERFLOW_ATTR, '');
    // 塊の中身が全部畳まれたら、塊の区切りの線も一緒に畳む
    for (const g of bar.querySelectorAll<HTMLElement>('[data-pkc-field="collection-app-group"]')) {
      const left = [...g.children].some((c) => visible(c as HTMLElement));
      if (!left) g.setAttribute(OVERFLOW_ATTR, '');
    }
    if (rowCount(track()) <= 1) return;
  }
}

/** 帯ごとの「測り直し」。⚠ `fitSidebarBars` が boot の直前に同期で呼ぶ。 */
const refits = new WeakMap<HTMLElement, () => void>();

/**
 * 帯を 1 段に保つ。幅が変わるたびに測り直す。返り値は止める関数。
 * ⚠ `ResizeObserver` が無い環境(古い test 環境)では何もしない。
 */
export function installBarOverflow(bar: HTMLElement, opts: BarOverflowOptions): () => void {
  const more = opts.moreButton ?? makeBarMore(opts.more);
  refits.set(bar, () => fitBar(bar, more, opts));
  if (typeof ResizeObserver === 'undefined') return () => {};
  let lastWidth = -1;
  const ro = new ResizeObserver((entries) => {
    const w = Math.round(entries[0]?.contentRect.width ?? 0);
    if (w === lastWidth) return;
    lastWidth = w;
    fitBar(bar, more, opts);
  });
  ro.observe(bar);
  /**
   * いま開いている物が変わったら測り直す(畳んだ物が「いま開いている物」になったとき、
   * 畳んだままだとどこに居るか分からない)。⚠ 畳みの印(`data-pkc-overflow`)は
   * 見ない ── 自分の書き込みで輪を作らない。
   */
  const mo =
    opts.protect === undefined || typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(() => fitBar(bar, more, opts));
  mo?.observe(bar, {
    attributes: true,
    attributeFilter: ['data-pkc-active', 'data-pkc-tab-empty'],
    subtree: true,
  });
  /**
   * 🔴 **字体が届くと語の幅が変わる**(帯の幅は変わらないので `ResizeObserver` は鳴らない)。
   * 届いた後にも 1 度測り直す。⚠ 無い環境(test)では何もしない。
   */
  const fonts = (bar.ownerDocument as Document & { fonts?: FontFaceSet }).fonts;
  const onFonts = (): void => fitBar(bar, more, opts);
  fonts?.addEventListener?.('loadingdone', onFonts);
  return () => {
    ro.disconnect();
    mo?.disconnect();
    fonts?.removeEventListener?.('loadingdone', onFonts);
  };
}

/**
 * 🔴 **中身を組み直した帯を、いま測り直す**(#2177 段 2)。帯の幅が変わらないと `ResizeObserver` は鳴らないので、
 *   中身を差し替える描画器(関係グラフのバー・ボードのバー・予定表)は組み直した直後にこれを呼ぶ。
 * ⚠ `installBarOverflow` していない帯では何もしない。
 */
export function refitBar(bar: HTMLElement): void {
  refits.get(bar)?.();
}

/** 3 本の帯の畳み方。⚠ `shell.ts` が建てた直後に呼ぶ。 */
export function installSidebarBarOverflow(sidebar: HTMLElement): void {
  const bar = (r: string): HTMLElement | null =>
    sidebar.querySelector<HTMLElement>(`[data-pkc-region="${r}"]`);
  const tabs = bar('browse-tabs');
  if (tabs !== null)
    installBarOverflow(tabs, {
      candidates: (b) => [...b.querySelectorAll<HTMLElement>(':scope > button[data-pkc-browse]')],
      protect: (el) => el.hasAttribute('data-pkc-active'),
      // 🔴 連絡先が 0 件と分かっている間は「⋯」の下へ(#475 項目 5。`markContactsTabEmpty`)
      forced: (el) => el.hasAttribute('data-pkc-tab-empty'),
    });
  const create = bar('create-bar');
  if (create !== null)
    installBarOverflow(create, {
      candidates: (b) => [...b.querySelectorAll<HTMLElement>('button[data-pkc-bar-tile]')],
      // 🔴 添付・録音・画面録画・時間は幅に関係なく「その他 ▾」の下へ(#1982 ③-b ── 行は「+ ノート ▼」「今日」「その他 ▾」の 3 点)
      forced: (el) => el.hasAttribute(CREATE_TOOL_ATTR),
      // 🔴 スマホ幅の一覧のページでは、メッセージの入口がこの行の末尾に居る(`rail.ts` の `placeMessageEntry`)── 畳まない
      protect: (el) => el.getAttribute('data-pkc-field') === 'message-entry',
      more: CREATE_MORE,
    });
  const collection = bar('collection-bar');
  if (collection !== null)
    installBarOverflow(collection, {
      candidates: (b) => [...b.querySelectorAll<HTMLElement>('button[data-pkc-bar-tile]')],
      // 🔴 メッセージの入口は「⋯」の下へ畳まない(どの画面からも届く常設の入口。バッジ・状態の説明を持つ。2026-11-23)
      protect: (el) => el.getAttribute('data-pkc-field') === 'message-entry',
    });
}

/**
 * 左の列の 3 本の帯を、**いま同期で**測り直す。
 * 🔴 `ResizeObserver` は次の描画まで鳴らないので、boot の印(`data-pkc-boot="ready"`)を
 *   立てる前に 1 度呼ぶ ── 呼ばないと「印が立った直後は割れたまま」の瞬間ができる。
 */
export function fitSidebarBars(root: ParentNode): void {
  for (const r of ['browse-tabs', 'create-bar', 'collection-bar']) {
    const el = root.querySelector<HTMLElement>(`[data-pkc-region="sidebar"] [data-pkc-region="${r}"]`);
    if (el !== null) refits.get(el)?.();
  }
}
