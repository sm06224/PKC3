/**
 * 🔴 **右クリックで、その行にできることを出す**(#426 段①)。
 *
 * ## なぜ要るか
 *
 * PKC3 の操作は**帯とボタン**に在り、**押す物の上には出ない** ── だから
 * 「この行に何ができるか」は**別の場所(情報ペイン)を見て探す**ことになる。
 * PKC2 は右クリックを**既定 ON** で持っており(559 行)、user に届いていた。
 *
 * ## 🔴 実行の口を新しく作らない(CLAUDE.md §7)
 *
 * ⚠ ここが組むのは **`data-pkc-action` を持つただのボタン**である。
 * 押されたら **root の委譲(`binder.ts`)がそのまま拾う** ── メニュー用の
 * 実行経路を別に書くと、**片方だけ直る**日が来る。
 * 🔑 だからこの file に「押されたら何をするか」は **1 行も無い**。
 *
 * ## ⚠ 置き換えの作法(CLAUDE.md §10)
 *
 * ブラウザ既定のメニューを奪うので、**奪ったぶんの代わり**が要る:
 * - **本文の選択範囲 / リンク / 図の上では奪わない**(コピー・画像を保存が消えると実害)
 * - **触った瞬間に閉じる**(`Escape` / 外を押す / スクロール)
 * - **閉じたら焦点を返す** ── `window.confirm` を自前に替えたときに落ちた性質と同じ型
 */

import { iconSpan, setActionIcon, type IconName } from './icons';

/** メニューの器。⚠ 1 枚だけ ── 2 枚目を作らない(重なると閉じ忘れる)。 */
const REGION = 'context-menu';

export interface MenuItem {
  readonly action: string;
  readonly label: string;
  /**
   * 🔴 **図案**(#1054 段②)。⚠ 空なら**付けない**(器そのものを出さない ──
   *   `iconButton` と同じ作法。空の枠を置かない)。
   */
  readonly icon?: IconName;
  /**
   * 🔴 **その操作の説明**(#587 改善 C-1)。⚠ 空なら**付けない**。
   *
   * ⚠ 直す前は情報ペインの 11 個だけが説明を持ち、**右クリックの 9 個は 9 個とも空**
   *   だった ── 同じ字・同じ操作なのに、片方だけ黙っていた。
   * 🔑 字も説明も出所は `features/entry-actions.ts` の 1 か所である(§7)。
   */
  readonly hint?: string;
  /**
   * 🔴 **近道の字**(#587 改善 C 案 2)。⚠ 空なら**付けない**。
   *
   * 項目の**右に薄く**出す(CSS の `::after` が `data-pkc-shortcut` を描く)──
   * `textContent` は項目の字のまま(字を読む検査・読み上げを汚さない)。
   * 🔑 字の組み立ては `features/entry-actions.ts` の `menuShortcutFor` 1 か所。
   */
  readonly shortcut?: string;
  /**
   * その項目だけに付ける属性(#701)。⚠ `carry` は**全項目**に写す物(押した物の身元)なので、
   *   受け手が項目ごとに読む値(`data-pkc-pane` など)はこちらに書く ── `carry` に混ぜると
   *   関係の無い項目まで同じ属性を持ち、読み手が取り違える。
   */
  readonly attrs?: Readonly<Record<string, string>>;
  /**
   * 🔴 **選択肢のうち、いま選ばれている物**(#530 矢じり)。⚠ 空(`undefined`)なら**付けない**
   *   (`role` も `menuitem` のまま ── 選択肢ではない項目の属性を数える検査を汚さない)。
   * 🔑 付けるときは `role="menuitemradio"` + `aria-checked`(true / false)。✓ の絵は CSS の
   *   `::before`(`textContent` を汚さない)。
   */
  readonly checked?: boolean;
  /**
   * 🔴 **押せない**(#1038 台帳③ C1)。⚠ 空(`undefined` / `false`)なら**付けない**
   *   (ネイティブの `disabled` が無ければ既定で押せる ── 属性の有無を数える検査を汚さない)。
   * 🔑 ネイティブの `<button disabled>` にする ── クリックも `Enter` も**ブラウザが
   *   受け付けない**ので、無言の dead click にならない(押せないこと自体が押せない)。
   */
  readonly disabled?: boolean;
  /**
   * 🔴 **塊(見出し)の綴り**(#1038 台帳③ C1)。⚠ 書いていないものは**塊を持たない**
   *   (直の子として並ぶ ── 直す前の見た目のまま)。
   *
   * ⚠ **属性名は右の列(`inspector.ts`)と同じ `data-pkc-group` を再利用する**
   *   (§7「同じ値を複数の描画経路へ渡すものは、経路ごとに pin する」の逆 ── ここは
   *   **綴りだけ**を共有し、値の出どころは両方とも `entry-actions.ts` の
   *   `EntryAction.group` である)。2 つ目の属性名は作らない。
   */
  readonly group?: string;
}

/** 近道の字を持つ属性(`data-pkc-shortcut`)。⚠ CSS と unit はこの名前で見る。 */
export const MENU_SHORTCUT_ATTR = 'data-pkc-shortcut';

export interface OpenMenu {
  /** 閉じる。⚠ **焦点を返す**(開く前に居た所へ)。 */
  readonly close: () => void;
  readonly el: HTMLElement;
}

/**
 * メニューを 1 枚出す。
 *
 * @param root 器(ここへ載せる ── `document.body` ではない。面の外へ出さない)
 * @param at 画面上の座標(右クリックした場所)
 * @param items 出す物。⚠ **空なら開かない**(空の箱を出さない)
 * @param restoreTo 閉じたときに焦点を返す先
 * @param carry 押した物の身元(全ボタンへ属性として写す)。{@link OpenMenu} の説明を読む
 * @param opts `keepFocus`: 開いても焦点を動かさない(本文の欄に居たまま項目を選ばせる)
 */
/** 説明の欄の印(`data-pkc-field`)。⚠ smoke / unit はこの印で見る。 */
export const MENU_HINT_FIELD = 'context-menu-hint';

/**
 * 🔴 **メニューを開いた時点の「巻き位置」**(#875、2026-09-13)。
 *
 * ## なぜ要るか(実測で分かった筋)
 *
 * 押した器が**スクロールする器の見える範囲からはみ出している**と、クリックで焦点を
 * 受けた瞬間に**ブラウザが真ん中へ寄せる** ── 実測:器の見える高さ 298px に対し
 * 押したボタンは上端から 303.7px、`scrollTop` は **0 → 168**
 * (`303.7 + 26/2 − 298/2 = 167.7` ≒ 168 で、**真ん中寄せ**の式と一致する)。
 *
 * 🔴 ところが `binder.ts` は `root` の `scroll` を capture で拾って**メニューを閉じる**。
 * ⚠ **スクロールはメニューを開く前に終わっている**(実測のタイムライン:
 *   `pointerdown` の時点で既に 168)が、**`scroll` のイベントだけが遅れて飛ぶ**ので、
 *   開いた直後のメニューがそれで閉じる ── **押す間が無い**。
 *
 * ## だから「時間」ではなく「位置」で見分ける
 *
 * 🔑 開いた時点の巻き位置を控えておき、**変わっていなければ閉じない**。
 * ⚠ 「開いた直後の N ミリ秒は無視する」形にはしない ── `scroll` が飛ぶ時期は
 *   環境で変わるので、**測れない物に賭ける**ことになる。
 * 🔑 user が本当に一覧を送れば位置は変わるので、**閉じる動きはそのまま残る**。
 *
 * ⚠ **スクロールしそうな器だけに絞らない** ── 器かどうかの判定
 *   (`scrollHeight > clientHeight`)は環境で答えが変わるので、
 *   **祖先を全部控える**(数は高々 20 で、費用は無視できる)。
 */
const scrollBase = new WeakMap<HTMLElement, ReadonlyArray<{ el: Element; top: number; left: number }>>();

function snapshotScroll(from: Element | null, stop: HTMLElement): Array<{ el: Element; top: number; left: number }> {
  const out: Array<{ el: Element; top: number; left: number }> = [];
  let el: Element | null = from;
  for (let i = 0; el !== null && i < 64; i += 1) {
    out.push({ el, top: el.scrollTop, left: el.scrollLeft });
    if (el === stop) break;
    el = el.parentElement;
  }
  return out;
}

/**
 * 🔑 **その `scroll` は、メニューを開いた「後に」動いたものか**(#875)。
 * @returns `true` = 開いた時点から**1px も動いていない**(= 閉じる理由が無い)
 */
const restoreBase = new WeakMap<HTMLElement, Element | null>();

export function scrollUnchangedSinceOpen(root: HTMLElement, target: EventTarget | null): boolean {
  const base = scrollBase.get(root);
  if (base === undefined) return false;
  const hit = base.find((b) => b.el === target);
  if (hit === undefined) return false;
  return hit.el.scrollTop === hit.top && hit.el.scrollLeft === hit.left;
}

/**
 * 🔴 **セーフエリアの 4 辺(px)**(#2136)。正本は `app.css` の `--pkc-safe-*` ── root(`[data-pkc-shell]`)が
 *   その値を余白として持つので、計算済みの余白を読む(2 本目の数字を JS に置かない)。
 * ⚠ 読めない環境(happy-dom・shell の無い root)では 0 = 従来どおり。
 */
export function safeInsetsOf(root: Element): { top: number; right: number; bottom: number; left: number } {
  const view = root.ownerDocument.defaultView;
  const cs = view?.getComputedStyle?.(root);
  const px = (v: string | undefined): number => {
    const n = Number.parseFloat(v ?? '');
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  if (cs === undefined || !root.hasAttribute('data-pkc-shell')) return { top: 0, right: 0, bottom: 0, left: 0 };
  return { top: px(cs.paddingTop), right: px(cs.paddingRight), bottom: px(cs.paddingBottom), left: px(cs.paddingLeft) };
}

export function openContextMenu(
  root: HTMLElement,
  at: { x: number; y: number },
  items: readonly MenuItem[],
  restoreTo: Element | null,
  carry: Readonly<Record<string, string>> = {},
  opts: { readonly keepFocus?: boolean } = {},
): OpenMenu | null {
  if (items.length === 0) return null;
  // ⚠ 置き換えるときは焦点を返さない(直後に新しいメニューが先頭へ取る)
  menuOf(root)?.remove();
  restoreBase.delete(root);

  const el = root.ownerDocument.createElement('div');
  el.setAttribute('data-pkc-region', REGION);
  el.setAttribute('role', 'menu');
  /**
   * 🔴 **塊は「間」で切る**(#1038 台帳③ C1。`inspector.ts` §7 の作法と同じ形)。
   *
   * ⚠ **並びは 1 つも変えていない** ── `group` が前の項目と同じなら同じ塊へ足すだけ。
   *   塊を持たない項目(`group` 未設定)はいまどおり `el` の直下へ置く。
   * 🔑 `data-pkc-with-groups` は「塊を 1 つでも組んだか」の印 ── CSS はこれで
   *   `el` 自身の間(塊どうしの間)を広げる(塊が無いメニューの間はいまのまま 1px)。
   */
  let bucket: HTMLElement | null = null;
  let bucketGroup: string | undefined;
  let anyGroup = false;
  for (const it of items) {
    const b = root.ownerDocument.createElement('button');
    b.setAttribute('data-pkc-action', it.action);
    if (it.checked === undefined) {
      b.setAttribute('role', 'menuitem');
    } else {
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', it.checked ? 'true' : 'false');
    }
    b.type = 'button';
    /**
     * ⚠ 押せない項目の理由は、下の説明欄が出す(`mouseover` / `focusin`)。
     *   `title` は付けない(#587 C-3「乗せて 1 秒待つ箱を残さない」)── 押せない
     *   ボタンにも Chromium は `mouseover` を配る(#1038 台帳③ C1 で実測:
     *   フル / headless_shell の両方で `pointerover` / `mouseover` / `pointerdown` が届いた)。
     */
    if (it.disabled === true) b.disabled = true;
    /**
     * 🔴 **図案は `append` で足す。`textContent =` を使わない**(#1054 段②)。
     * ⚠ `textContent =` は**丸ごと差し替える** ── 先に図案の span を足してから
     *   `b.textContent = it.label` と書くと、図案ごと消える。
     * 🔑 `b.textContent` 自体は**変わらない**(図案の span は文字を持たない ──
     *   `icons.ts` の「器に字を入れない」)ので、既存の受け手はそのまま動く。
     */
    if (it.icon !== undefined) {
      const span = iconSpan(it.icon);
      setActionIcon(span, it.action, it.icon);
      b.append(span);
    }
    b.append(root.ownerDocument.createTextNode(it.label));
    /**
     * 🔴 **説明は `title`(tooltip)ではなく、下の欄へ出す**(#587 C-1 → C-3。
     *   user 裁定 2026-08-30「一度推奨で入れて、使用感をテストしたい」)。
     * ⚠ C-1 の tooltip は「乗せて 1 秒待つと灰色の箱が**下の項目に重なる**」うえ、
     *   マウスを持たない人(キーだけ / 触る画面)には**1 文字も届かなかった**。
     * ⚠ 空なら属性を付けない ── 「説明が在る / 無い」を数える検査が全件在ると読まないように。
     * 🔑 戻すときは `data-pkc-hint` を `title` に戻し、下の `withHint` の塊と CSS を外す(1 組)。
     */
    if (it.hint !== undefined && it.hint !== '') b.setAttribute('data-pkc-hint', it.hint);
    // 🔴 近道は右に薄く(#587 C 案 2)。⚠ 空なら付けない ── 属性の有無を数える検査を汚さない
    if (it.shortcut !== undefined && it.shortcut !== '') b.setAttribute(MENU_SHORTCUT_ATTR, it.shortcut);
    /**
     * 🔴 **押した物の身元をボタンへ写す**(#426 段②)。
     *
     * ⚠ **メニューの器は root の直下に出る**ので、押したボタンは
     * **押した物の中に居ない** ── `target.closest(...)` で辿る受け手は
     * その時点で**必ず外す**。行の 6 つが無事だったのは、たまたま
     * 「無ければ選んでいるノート」という逃げ道を持っていたからで、
     * ⚠ **見出しにはその逃げ道が無い**(「選んでいる見出し」という状態は無い)。
     * 🔑 だから開くときに写す ── 受け手は**自分の属性**を読めばよい。
     */
    for (const [k, v] of Object.entries(carry)) b.setAttribute(k, v);
    for (const [k, v] of Object.entries(it.attrs ?? {})) b.setAttribute(k, v);
    if (it.group !== undefined) {
      if (bucket === null || it.group !== bucketGroup) {
        bucket = root.ownerDocument.createElement('div');
        bucket.setAttribute('data-pkc-field', 'context-menu-group');
        bucket.setAttribute('data-pkc-group', it.group);
        el.append(bucket);
        bucketGroup = it.group;
        anyGroup = true;
      }
      bucket.append(b);
    } else {
      bucket = null;
      bucketGroup = undefined;
      el.append(b);
    }
  }
  if (anyGroup) el.setAttribute('data-pkc-with-groups', '');
  root.append(el);

  /**
   * 🔴 **指している項目の説明を、メニューのいちばん下の欄に出す**(#587 C-3)。
   *
   * ⚠ 出るのは**説明を 1 つでも持つメニュー**だけ(見出し・本文のメニューは持たないので、
   *   いままでどおり何も足さない)。
   * 🔑 指す手は 3 つ ── **マウスを乗せる**(`mouseover`)、**キーで焦点を移す**
   *   (`focusin`)、**指で触れる**(`pointerdown`)。どれも同じ 1 本(`show`)へ落とす。
   *   乗せた手が外れたら(`mouseleave`)、焦点の項目へ戻す。
   * 🔴 **`pointerdown` は指の端末のためである**(#632 段②)── 指には `:hover` が無く、
   *   `mouseover` が来るかはブラウザ任せなので、**触れた瞬間に説明が出ない**ことがある
   *   (欄は空のまま = 押す前に読めない)。⚠ 「乗せたときだけ出る物は、触る端末では
   *   一度も出ない」という user 裁定 ⑤ と**同じ形の穴**である。
   * ⚠ 欄の高さは CSS が **2 行ぶん固定**で取る ── 指す項目で高さが変わると、メニューが
   *   上下に踊って次の項目を押し損ねる。
   */
  const withHint = items.some((it) => it.hint !== undefined && it.hint !== '');
  if (withHint) {
    el.setAttribute('data-pkc-with-hint', '');
    const hintBox = root.ownerDocument.createElement('div');
    hintBox.setAttribute('data-pkc-field', MENU_HINT_FIELD);
    hintBox.setAttribute('aria-live', 'polite');
    el.append(hintBox);
    const show = (btn: Element | null): void => {
      hintBox.textContent = btn?.getAttribute('data-pkc-hint') ?? '';
    };
    const buttonOf = (t: EventTarget | null): Element | null =>
      t instanceof Element ? t.closest('button[data-pkc-action]') : null;
    el.addEventListener('mouseover', (ev) => {
      const b = buttonOf(ev.target);
      if (b !== null) show(b);
    });
    el.addEventListener('focusin', (ev) => {
      const b = buttonOf(ev.target);
      if (b !== null) show(b);
    });
    // ⚠ **触れた瞬間に出す**(指の端末)── `mouseover` の合成は当てにしない
    el.addEventListener('pointerdown', (ev) => {
      const b = buttonOf(ev.target);
      if (b !== null) show(b);
    });
    el.addEventListener('mouseleave', () => {
      const active = root.ownerDocument.activeElement;
      show(active !== null && el.contains(active) ? buttonOf(active) : null);
    });
  }

  /**
   * ⚠ **画面からはみ出させない** ── はみ出すと下の項目に手が届かない。
   * 🔑 載せてから測る(`getBoundingClientRect`)── 中身の数で高さが変わるので、
   *   出す前には決められない。
   *
   * 🔴 **測るのは、器が最終の姿になってから**(#587 C-3 の着地後レビュー)。
   * ⚠ 直す前はこの採寸が**説明欄を足す前**に走っていたので、clamp が使った寸法が
   *   実際より **192px 狭く・約 44px 低かった** ── `data-pkc-with-hint` が
   *   `min-width` を 10rem(160px)から **22rem(352px)** へ広げ(`app.css:466-469`)、
   *   欄そのものが 44px 積むためである。
   * ⚠ 帰結は「**画面の右下で右クリックすると、足した説明欄が画面の外に出る**」──
   *   user から見ると「出るときと出ないときがある」機能になっていた。
   * 🔑 この注記(「載せてから測る」)は**そのとき既に在った** ── 破ったのは実装の側である。
   *   だから直しは「順番を戻す」1 つで、見え方は 1px も変えない。
   */
  const view = root.ownerDocument.defaultView;
  const vw = view?.innerWidth ?? 0;
  const vh = view?.innerHeight ?? 0;
  // 🔑 背の低い画面(横向きの電話など)では全項目が入らない ── 画面の高さまでに抑え、
  //   あふれた分はメニューの中で送る(CSS の `overflow-y: auto`)。採寸は抑えた後に行う。
  // 🔴 iPhone の上下の縁(セーフエリア)にも出さない(#2136)── 縁の無い端末では 4 辺とも 0 で従来どおり
  const safe = safeInsetsOf(root);
  if (vh > 0) el.style.maxHeight = `${Math.max(0, vh - 16 - safe.top - safe.bottom)}px`;
  const box = el.getBoundingClientRect();
  const x = vw > 0 ? Math.max(safe.left, Math.min(at.x, vw - safe.right - box.width)) : at.x;
  const y = vh > 0 ? Math.max(safe.top, Math.min(at.y, vh - safe.bottom - box.height)) : at.y;
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;

  // ⚠ 焦点を先頭へ ── 鍵だけで使う人が、開いた直後に何もできないのを防ぐ
  const first = el.querySelector('button');
  // 🔑 開いた直後の欄は、この `focus()` が同期で出す `focusin` が先頭の説明で埋める
  //    (明示の呼びは no-op だった ── 変異試験 H4 が SURVIVED で教えた。2 か所に書かない)
  // 🔴 `keepFocus` のときは焦点を動かさない(#1982 段 3 ── 書式の帯の「その他 ▾」。本文の欄から焦点が外れると、
  //   1 行ずつ打つ編集では行が確定して閉じ、項目を選んでも書き込む先が無くなる。項目は押しても焦点を奪わない作り)
  if (first instanceof HTMLElement && opts.keepFocus !== true) first.focus();

  /**
   * 🔴 **開いた時点の巻き位置を控える**(#875)── 上の docstring のとおり、
   *   焦点の送りは**ここへ来る前に済んでいる**ので、いま読めば「送った後」の値になる。
   */
  scrollBase.set(root, snapshotScroll(restoreTo, root));
  restoreBase.set(root, restoreTo);

  /**
   * 🔴 **焦点がメニューの外へ出たら閉じる**(#1087)。Tab で最後の項目の次へ進むと、
   * メニューが開いたまま焦点だけが背後へ抜け、**宙に浮いたメニュー**が残っていた。
   * ⚠ 焦点は**返さない**(出ていった先が user の行き先である ── `closeContextMenu` は返すので使わない)。
   * ⚠ 行き先が無い(`relatedTarget` が null: 空白を押した / 窓を離れた)ときは何もしない ──
   *   外を押して閉じる道は binder が持つ。
   */
  el.addEventListener('focusout', (ev) => {
    const to = (ev as FocusEvent).relatedTarget;
    if (!(to instanceof Node) || el.contains(to)) return;
    restoreBase.delete(root);
    el.remove();
  });

  const close = (): void => {
    el.remove();
    // 🔑 **焦点を返す**(開く前に居た所へ)── 返さないと、閉じた後に鍵が死ぬ
    if (restoreTo instanceof HTMLElement && restoreTo.isConnected) restoreTo.focus();
  };
  return { close, el };
}

/** 矢印・Home / End で項目を移すキー(一覧の中の焦点移動と、`keepFocus` の欄から動かす強調が同じ表を読む)。 */
export const MENU_NAV_KEYS: readonly string[] = ['ArrowDown', 'ArrowUp', 'Home', 'End'];

/**
 * 🔴 **次に指す項目の番号**(判定は 1 か所 ── 一覧に焦点を置く動かし方(`binder.ts` の `onMenuKey`)と、
 *   欄に焦点を残したまま強調だけ動かす動かし方(`attachKeepFocusNav`)が同じ規則を読む)。
 *   Home / End は両端、↓ ↑ は端で回る。`current === -1`(まだ指していない)は ↓ で先頭、↑ で末尾。
 * @returns 項目が無ければ -1
 */
export function nextMenuIndex(key: string, current: number, count: number): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return current === -1 ? 0 : (current + 1) % count;
  if (key === 'ArrowUp') return current === -1 ? count - 1 : (current - 1 + count) % count;
  return current;
}

/** 押せる項目(押せない項目は飛ばす)。 */
export function menuNavItems(menu: Element): HTMLButtonElement[] {
  return [...menu.querySelectorAll<HTMLButtonElement>('button[data-pkc-action]:not(:disabled)')];
}

/**
 * 🔴 **`keepFocus` の一覧を、欄に居たまま矢印で選べるようにする**(#1982 残り 3)。
 *
 * - ↑ ↓ Home End: 強調(`data-pkc-active`)を動かし、欄に `aria-activedescendant` を付ける。焦点は欄から動かさない。
 * - Enter: 強調している項目を押す(強調が無いときは素通し = 欄の改行)。押したあと一覧は閉じる。
 * - Esc: ここでは握らない(閉じるのは binder の `onMenuKey`。編集中の Esc の守りもあちら)。
 * ⚠ 一覧が開いている間だけ効く(閉じたら聞き耳ごと外す ── 閉じたあとの ↑↓ は欄のもの)。
 * ⚠ 欄の他の聞き手(行の編集の ↑↓ など)より先に受ける(capture)── 握ったキーは他へ渡さない。
 * @returns 聞き耳を外す関数
 */
export function attachKeepFocusNav(root: HTMLElement, menu: HTMLElement, field: HTMLElement): () => void {
  let idx = -1;
  const mark = (next: number): void => {
    const items = menuNavItems(menu);
    for (const b of menu.querySelectorAll('button[data-pkc-active]')) b.removeAttribute('data-pkc-active');
    idx = next;
    const cur = items[idx];
    if (cur === undefined) {
      field.removeAttribute('aria-activedescendant');
      return;
    }
    cur.setAttribute('data-pkc-active', '');
    if (cur.id === '') cur.id = `pkc-menu-item-${String(items.indexOf(cur))}`;
    field.setAttribute('aria-activedescendant', cur.id);
    cur.scrollIntoView?.({ block: 'nearest' });
    // 説明欄(`withHint`)は焦点の項目を出すので、強調にも合わせる
    const hint = menu.querySelector(`[data-pkc-field="${MENU_HINT_FIELD}"]`);
    if (hint !== null) hint.textContent = cur.getAttribute('data-pkc-hint') ?? '';
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.isComposing || ev.keyCode === 229 || ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return;
    if (!menu.isConnected) {
      detach();
      return;
    }
    if (MENU_NAV_KEYS.includes(ev.key)) {
      const items = menuNavItems(menu);
      if (items.length === 0) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      mark(nextMenuIndex(ev.key, idx, items.length));
      return;
    }
    if (ev.key === 'Enter' && idx !== -1) {
      const cur = menuNavItems(menu)[idx];
      if (cur === undefined) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      detach();
      cur.click();
      if (menu.isConnected) closeContextMenu(root);
    }
  };
  // 一覧が(Esc・外を押す・別の 1 打鍵・項目を選ぶ…どの道でも)消えたら、聞き耳と強調の印を外す
  const gone = new MutationObserver(() => {
    if (!menu.isConnected) detach();
  });
  const detach = (): void => {
    gone.disconnect();
    field.removeEventListener('keydown', onKey, true);
    field.removeAttribute('aria-activedescendant');
  };
  gone.observe(root, { childList: true });
  field.addEventListener('keydown', onKey, true);
  return detach;
}

/**
 * `el` がメニューの中なら、そのメニューを閉じたときに焦点を返す先(開く前に居た所)を返す。
 * 🔑 項目から確認ダイアログを開くと、ダイアログが借りる「元の焦点」は消えるメニュー項目になる。
 *   器(`app-dialog.ts`)は閉じたときこの先へ返す ── 返さないと閉じた後に矢印キーが死ぬ。
 */
export function contextMenuReturnTarget(el: Element): HTMLElement | null {
  const menu = el.closest(`[data-pkc-region="${REGION}"]`);
  const root = menu?.parentElement;
  if (menu === null || menu === undefined || root === null || root === undefined) return null;
  const back = restoreBase.get(root) ?? null;
  return back instanceof HTMLElement ? back : null;
}

/**
 * 出ているメニュー。
 * 🔴 **root の直下だけを見る**(#1467)── メニューは `root.append(el)` で置く(`openContextMenu`)。
 * ⚠ `root.querySelector` だと、押すたび・スクロールのたびに文書全体(長いノートで約 3 万要素)を探していた。
 */
function menuOf(root: HTMLElement): Element | null {
  for (const child of root.children) {
    if (child.getAttribute('data-pkc-region') === REGION) return child;
  }
  return null;
}

/** 出ているメニューを畳む(出ていなければ何もしない)。 */
export function closeContextMenu(root: HTMLElement): void {
  const menu = menuOf(root);
  if (menu === null) return;
  /**
   * 🔴 **閉じたら、開く前に居た所へ焦点を返す**(#1087)。⚠ `openContextMenu` が返す `close()` は
   *   これをやるが、binder は `closeContextMenu(root)` で閉じるので、Esc でも項目を選んでも
   *   焦点が <body> へ落ち、矢印キーが効かなくなっていた。
   * ⚠ **奪わない** ── 焦点がメニューの中か <body> のときだけ返す(別の所を押して閉じたなら、
   *   押した先が焦点を持っているのでそのまま)。
   */
  const doc = root.ownerDocument;
  const active = doc.activeElement;
  const mine = active === null || active === doc.body || menu.contains(active);
  const back = restoreBase.get(root) ?? null;
  restoreBase.delete(root);
  menu.remove();
  if (mine && back instanceof HTMLElement && back.isConnected) back.focus();
}

/**
 * 🔴 **開いてから user が「送る」入力をしたメニュー**(#1029 / #501)。
 *
 * ## なぜ要るか(実測で分かった筋)
 *
 * 保存の直後に右ペインの「書き出す ▾」を押すと、**一覧が勝手に消える**ことがあった。
 * 実ブラウザ(headless_shell・負荷あり)で、閉じた原因を捕まえた:
 * `ev=scroll` ── 押した器(右ペインの `aside`)の `scrollTop` が 168 → 148 に**ブラウザの都合で**動いた
 * (`scrollTop` を書いた者は居ない ── 保存のあとに行の高さが変わって、位置が丸められた / 寄せられた)。
 * 一覧を開く前に済んだ送り(#875)とは別で、**開いた後の、user が送っていない動き**である。
 *
 * 🔑 だから「位置が動いたか」(`scrollUnchangedSinceOpen`)に加えて、**user が送る入力をしたか**を見る:
 *   ホイール / 指の移動 / キーでの送り / 器の外でのポインタ押下(スクロールバーの掴みを含む)。
 *   ⚠ 描き直しやレイアウトの都合で動いたスクロールでは閉じない(閉じるのは user が送ったとき)。
 * ⚠ 一覧の**要素ごと**に覚える(一覧は開くたびに新しい要素 ── 前の一覧の入力が次へ持ち越されない)。
 */
const userInputSeen = new WeakSet<Element>();

/** user が送りうる入力を受けたら呼ぶ(binder が `wheel` / `touchmove` / `keydown` / `pointerdown` から)。 */
export function noteMenuUserInput(root: HTMLElement, ev: Event): void {
  const menu = menuOf(root);
  if (menu === null) return;
  const t = ev.target;
  // 一覧の中の操作(項目への ↑↓ や、一覧自身の送り)は「背面を送る」入力ではない
  if (t instanceof Node && menu.contains(t)) return;
  if (ev.type === 'keydown') {
    const k = (ev as KeyboardEvent).key;
    if (!['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(k)) return;
  }
  userInputSeen.add(menu);
}

/**
 * 🔑 **この `scroll` で一覧を閉じるか**(判定は 1 か所。右クリックの一覧もボタンで開く一覧も同じに効く)。
 * 閉じない: 一覧の中の送り / 開いた時点から動いていない(#875)/ 開いてから user が送る入力をしていない。
 */
export function scrollClosesMenu(root: HTMLElement, target: EventTarget | null): boolean {
  if (scrollInsideMenu(root, target)) return false;
  if (scrollUnchangedSinceOpen(root, target)) return false;
  const menu = menuOf(root);
  return menu !== null && userInputSeen.has(menu);
}

/** その `scroll` の発生源が、出ているメニューの中か(中で送っているだけなら閉じない)。 */
export function scrollInsideMenu(root: HTMLElement, target: EventTarget | null): boolean {
  const menu = menuOf(root);
  return menu !== null && target instanceof Node && menu.contains(target);
}

/** 出ているか。⚠ test と binder が同じ問いに 2 つの答えを持たないため。 */
export function contextMenuOpen(root: HTMLElement): boolean {
  return menuOf(root) !== null;
}
