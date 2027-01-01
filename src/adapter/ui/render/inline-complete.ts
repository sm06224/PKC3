/**
 * 🔴 **打ちながら出る補完の小窓**(#1449 `/` 記法パレット / #1450 `@` ノートリンクと日付)── 面の側。
 *
 * ## 作りの決まり
 *
 * - **root で 1 か所受ける**(`input` / `keydown` / `focusout` / `pointerdown`)── 編集欄ごとに書かない。
 *   対象は本文の 3 つの欄(2 列の `editor-body` / 1 面の行 `row-source` / 追記欄 `append-input`)。
 * - **何を出すか・挿すかは呼び手が決める**(`deps.items`)── この file は「出す・選ぶ・閉じる」だけ。
 *   一覧の元は `features/markdown/inline-complete.ts` の純関数、挿すのは帯・`Ctrl+/` と同じ関数。
 * - 小窓は `position: fixed` で caret の直下(下に収まらなければ上)。
 *
 * ## ⚠ 置き換えの作法(CLAUDE.md §10)── 欄の既定の動きを奪うのは、小窓が開いている間だけ
 *
 * - `↑` `↓` で選ぶ / `Tab` で入れる / `Esc` で閉じる(閉じた引き金は、その字を消すまで出し直さない)。
 * - `Enter` で入れるのは、`/` ではいつも、`@` では **`↑` `↓` で選んだあとだけ**
 *   (文の途中の `@` のあとで改行しようとして、意図しないリンクが入る事故を防ぐ)。
 * - 日本語入力の変換中(`isComposing` / `keyCode 229`)は何もしない。変換を始めたら閉じ、終わったときに見直す。
 * - 欄が画面から消えた(ノートを替えた)・ノート切替・編集の確定で閉じる。スクロール・サイズ変更では位置を追う。
 * - 欄の外を押す・欄を離れる・caret が動く(`←` `→` `Home` `End`)・字を選ぶと閉じる。
 * - `Esc` は小窓を閉じるだけで、編集そのものは終わらせない(`stopImmediatePropagation`)。
 */
import { detectTrigger, type CompleteTrigger } from '@features/markdown/inline-complete';
import { EDITING_FIELD_NAMES, EDITING_FIELD_KINDS, fieldHas } from '../editing-field';

export interface CompleteItem {
  readonly title: string;
  /** 右に薄く出す添え書き(種類 / 日付など)。 */
  readonly sub?: string;
  /**
   * 🔴 題名を上の段・添え書きを下の段に分けて、題名を切らずに折り返す(#2423 / 外部レビュー Q-094)── 同じ題名の見分けの字を
   *   足した行は、1 段だと題名が「…」で切れ、頭が同じ題名どうしの違いが見えなかった。⚠ 立てるのは見分けの字を足した行だけ。
   */
  readonly stacked?: boolean;
  /**
   * 🔴 2 段の行の、さらに下に出す 1 行(#2442 / 外部レビュー Q-092 ── 同じ題名のノートの、本文が最初に分かれる所)。
   *   ⚠ `stacked` の行だけに出す(1 段の行は題名と添え書きが横に並ぶので、3 つ目は置かない)。
   */
  readonly detail?: string;
  /**
   * 選ばれたときに呼ぶ。⚠ 呼ばれる時点で、欄の選択は「引き金の字〜caret」に合わせてある
   * (`insertText` で置き換えれば 1 手で戻せる)。
   */
  readonly accept: (ta: HTMLTextAreaElement, trigger: CompleteTrigger) => void;
}

/**
 * 候補の並びに、小窓の下へ出す 1 行(`note`)を添えた物(#2424 / 外部レビュー Q-095 ── 切った時の「N 件のうち M 件」)。
 * ⚠ 選べる行ではない(`↑` `↓` でも止まらない)。`withCompleteNote` で作る。
 */
export type CompleteList = readonly CompleteItem[] & { readonly note?: string };
export function withCompleteNote(items: readonly CompleteItem[], note: string): CompleteList {
  return note === '' ? items : Object.assign([...items], { note });
}

export interface InlineCompleteDeps {
  /**
   * ⚠ 添付の一覧のように読むのに時間がかかる元は `Promise` で返してよい。待つ間に引き金が変わった / 欄が消えたら捨てる。
   */
  items(trigger: CompleteTrigger, ta: HTMLTextAreaElement): readonly CompleteItem[] | Promise<readonly CompleteItem[]>;
  /**
   * 🔴 **画面の状態が変わったら閉じるための購読**(ノート切替・編集の確定など)。
   * 渡された `close` を、閉じたい変化のときに呼ぶ。外す関数を返す。
   * ⚠ 打鍵のたびに本文の状態は変わるので、**呼び側が「閉じたい変化」だけを選ぶ**。
   */
  subscribe?(close: () => void): () => void;
}

export const COMPLETE_REGION = 'inline-complete';
/** 4 つの欄すべて(どの引き金がどの欄で出るかは `fieldHas` の表 ── `inlineComplete` / `assetComplete`)。 */
const FIELDS = EDITING_FIELD_KINDS.map((k) => `textarea[data-pkc-field="${EDITING_FIELD_NAMES[k]}"]`).join(', ');

export const MIRROR_PROPS = [
  'boxSizing', 'width', 'overflowX', 'overflowY', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth',
  'borderLeftWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontStyle', 'fontVariant',
  'fontWeight', 'fontStretch', 'fontSize', 'fontFamily', 'lineHeight', 'letterSpacing', 'tabSize', 'textIndent',
  'textTransform', 'wordSpacing',
] as const;

/** textarea の `index` 文字目の画面上の位置(影の div に同じ字を流して測る)。 */
export function caretPoint(ta: HTMLTextAreaElement, index: number): { x: number; y: number; h: number } {
  const doc = ta.ownerDocument;
  const view = doc.defaultView;
  const cs = view?.getComputedStyle(ta);
  const mirror = doc.createElement('div');
  if (cs !== undefined) for (const p of MIRROR_PROPS) mirror.style[p as never] = (cs[p as never] ?? '') as never;
  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.top = '0';
  mirror.style.left = '-9999px';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  mirror.textContent = ta.value.slice(0, index);
  const mark = doc.createElement('span');
  mark.textContent = String.fromCharCode(0x200b);
  mirror.append(mark);
  doc.body.append(mirror);
  const rect = ta.getBoundingClientRect();
  const x = rect.left + mark.offsetLeft - ta.scrollLeft + (ta.clientLeft || 0);
  const y = rect.top + mark.offsetTop - ta.scrollTop + (ta.clientTop || 0);
  const h = mark.offsetHeight || Number.parseFloat(cs?.lineHeight ?? '') || 18;
  mirror.remove();
  return { x, y, h };
}

export function bindInlineComplete(root: HTMLElement, deps: InlineCompleteDeps): () => void {
  interface Open {
    ta: HTMLTextAreaElement;
    trigger: CompleteTrigger;
    items: readonly CompleteItem[];
    index: number;
    navigated: boolean;
    el: HTMLElement;
  }
  let open: Open | null = null;
  // 非同期の候補の世代(古い応答を捨てる)と、いま応答を待っている引き金(待つ間の Esc で閉じるため)
  let generation = 0;
  let waiting: { ta: HTMLTextAreaElement; start: number; query: string } | null = null;
  // Esc で閉じた引き金(欄 + 位置 + そのときの語)。同じ語のまま打ち進める間は出し直さない(語が変われば出る)
  let dismissed: { ta: HTMLTextAreaElement; start: number; query: string } | null = null;

  // 🔴 スクロール・サイズ変更の聞き手は、**小窓が開いている間だけ**張る(常時 window に張らない)
  let following = false;
  // 🔴 欄そのものの大きさの変化も聞く(#2427)── 窓の幅を変えた時や、ペインの境目を動かした時は、
  //    窓の resize が来ない・来ても欄がまだ動いていないことがあり、小窓が前の位置に残っていた
  let sizeWatch: { disconnect: () => void } | null = null;
  const detachFollow = (): void => {
    if (!following) return;
    following = false;
    root.ownerDocument.removeEventListener('scroll', onScroll, true);
    root.ownerDocument.defaultView?.removeEventListener('resize', follow);
    sizeWatch?.disconnect();
    sizeWatch = null;
  };
  const attachFollow = (ta: HTMLTextAreaElement): void => {
    if (following) return;
    following = true;
    root.ownerDocument.addEventListener('scroll', onScroll, true);
    root.ownerDocument.defaultView?.addEventListener('resize', follow);
    const RO = (root.ownerDocument.defaultView as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver;
    if (typeof RO === 'function') {
      const ro = new RO(() => {
        follow();
      });
      ro.observe(ta);
      sizeWatch = ro;
    }
  };

  const close = (): void => {
    generation += 1;
    waiting = null;
    if (open !== null) open.el.remove();
    open = null;
    detachFollow();
  };

  const paint = (o: Open): void => {
    o.el.replaceChildren();
    /**
     * 🔴 候補の行は**送りで動く箱**に入れ、件数の行はその外(小窓の下)に置く(#2429 / 外部レビュー Q-096)。
     * 件数の行を送りの箱の中に `sticky` で重ねていた(#2424)ので、選んでいない下の行がその下に隠れていた。
     * 外に出せば重ならないので、#2426 の「重なった分だけ送る」も要らない(`scrollIntoView` だけでよい)。
     */
    const list = root.ownerDocument.createElement('div');
    list.setAttribute('data-pkc-field', 'inline-complete-list');
    list.setAttribute('role', 'presentation');
    o.el.append(list);
    o.items.forEach((it, i) => {
      const row = root.ownerDocument.createElement('div');
      row.setAttribute('role', 'option');
      row.setAttribute('data-pkc-field', 'inline-complete-item');
      row.setAttribute('data-pkc-index', String(i));
      row.setAttribute('aria-selected', i === o.index ? 'true' : 'false');
      if (it.stacked === true) row.setAttribute('data-pkc-stacked', '');
      const t = root.ownerDocument.createElement('span');
      t.textContent = it.title;
      row.append(t);
      if (it.sub !== undefined && it.sub !== '') {
        const s = root.ownerDocument.createElement('span');
        s.setAttribute('data-pkc-field', 'inline-complete-sub');
        s.textContent = it.sub;
        row.append(s);
      }
      if (it.stacked === true && it.detail !== undefined && it.detail !== '') {
        const d = root.ownerDocument.createElement('span');
        d.setAttribute('data-pkc-field', 'inline-complete-detail');
        d.textContent = it.detail;
        row.append(d);
      }
      list.append(row);
    });
    // 🔴 切った時の 1 行(#2424)── 選べない。読み上げには小窓の説明としてつなぐ(`aria-describedby`)
    const note = (o.items as CompleteList).note ?? '';
    if (note !== '') {
      const n = root.ownerDocument.createElement('div');
      n.setAttribute('data-pkc-field', 'inline-complete-note');
      n.id = 'pkc-inline-complete-note';
      n.textContent = note;
      o.el.append(n);
      o.el.setAttribute('aria-describedby', n.id);
    } else o.el.removeAttribute('aria-describedby');
    const sel = list.querySelector('[aria-selected="true"]');
    (sel as { scrollIntoView?: (a?: unknown) => void } | null)?.scrollIntoView?.({ block: 'nearest' });
  };

  const place = (o: Open): void => {
    const view = root.ownerDocument.defaultView;
    const at = caretPoint(o.ta, o.trigger.start);
    const vw = view?.innerWidth ?? 1024;
    /**
     * 🔴 見えている高さは `visualViewport` で測る(#2430 / 外部レビュー Q-098)── スマホでキーボードが出ても
     * `innerHeight` は縮まないことがあり、小窓がキーボードの下に入る。
     */
    const vv = view?.visualViewport ?? null;
    const viewTop = vv !== null ? vv.offsetTop : 0;
    const viewBottom = vv !== null ? vv.offsetTop + vv.height : (view?.innerHeight ?? 768);
    o.el.style.maxHeight = ''; // CSS の上限に戻してから測る
    const w = o.el.offsetWidth || 220;
    const h = o.el.offsetHeight || 0;
    const left = Math.max(4, Math.min(at.x, vw - w - 4));
    // 下に収まらなければ caret の上へ。どちらにも収まらない背の低い画面では、広い方に入る高さまで縮める
    // (候補の行の箱だけが縮み、件数の行は残る ── 続きがあることを先に残す)
    const below = at.y + at.h + 2;
    const roomBelow = viewBottom - 4 - below;
    const roomAbove = at.y - 2 - (viewTop + 4);
    let top = below;
    if (h <= roomBelow) top = below;
    else if (h <= roomAbove) top = at.y - 2 - h;
    else if (roomBelow >= roomAbove) o.el.style.maxHeight = `${String(Math.max(0, Math.floor(roomBelow)))}px`;
    else {
      const fit = Math.max(0, Math.floor(roomAbove));
      o.el.style.maxHeight = `${String(fit)}px`;
      top = at.y - 2 - fit;
    }
    o.el.style.left = `${String(Math.round(left))}px`;
    o.el.style.top = `${String(Math.round(top))}px`;
  };

  const refresh = (ta: HTMLTextAreaElement): void => {
    if (!ta.isConnected || ta.selectionStart !== ta.selectionEnd || ta.selectionStart === null) {
      close();
      return;
    }
    const trigger = detectTrigger(ta.value, ta.selectionStart);
    if (trigger === null) {
      close();
      if (dismissed !== null && dismissed.ta === ta) dismissed = null;
      return;
    }
    if (dismissed !== null && dismissed.ta === ta && dismissed.start === trigger.start) {
      // 語を消して打ち直した(短くなった / 別の語になった)なら、閉じた記憶は捨てて出し直す
      if (trigger.query.startsWith(dismissed.query) && trigger.query.length >= dismissed.query.length) {
        close();
        return;
      }
      dismissed = null;
    }
    // 🔴 この欄でその引き金を出してよいか(`fieldHas` の表が答える)
    const name = ta.getAttribute('data-pkc-field');
    if (!fieldHas(name, trigger.kind === 'asset' ? 'assetComplete' : 'inlineComplete')) {
      close();
      return;
    }
    const got = deps.items(trigger, ta);
    if (Array.isArray(got)) {
      show(ta, trigger, got as readonly CompleteItem[]);
      return;
    }
    // 非同期の元 ── 世代を進め、返ってきたとき**世代が同じなら**出す。
    // 🔑 守りはこの世代 1 本(引き金が変わる・閉じる・欄が替わる道はすべて `refresh` / `close` を通り、そこで世代が進む)。
    //   応答が前後して返っても、古い応答は出ない。
    const gen = (generation += 1);
    waiting = { ta, start: trigger.start, query: trigger.query };
    void (got as Promise<readonly CompleteItem[]>).then(
      (list) => {
        if (gen !== generation || !ta.isConnected) return;
        waiting = null;
        show(ta, trigger, list);
      },
      () => undefined,
    );
  };

  const show = (ta: HTMLTextAreaElement, trigger: CompleteTrigger, items: readonly CompleteItem[]): void => {
    // 0 件なら出さない(`/usr/bin` や `@foo` を打つ手を邪魔しない)
    if (items.length === 0) {
      close();
      return;
    }
    const sameKey =
      open !== null && open.ta === ta && open.trigger.start === trigger.start && open.trigger.kind === trigger.kind;
    if (open === null || !sameKey) {
      close();
      const el = root.ownerDocument.createElement('div');
      el.setAttribute('data-pkc-region', COMPLETE_REGION);
      el.setAttribute('role', 'listbox');
      el.setAttribute(
        'aria-label',
        trigger.kind === 'slash' ? '記法の候補' : trigger.kind === 'asset' ? '添付の候補' : 'ノートと日付の候補',
      );
      root.append(el);
      attachFollow(ta);
      open = { ta, trigger, items, index: 0, navigated: false, el };
    } else {
      open.trigger = trigger;
      open.items = items;
      open.index = Math.min(open.index, items.length - 1);
    }
    paint(open);
    place(open);
  };

  const accept = (o: Open, index: number): void => {
    const it = o.items[index];
    if (it === undefined) return;
    const { ta, trigger } = o;
    const caret = ta.selectionStart ?? trigger.start;
    close();
    dismissed = null;
    ta.focus();
    ta.setSelectionRange(trigger.start, caret);
    it.accept(ta, trigger);
  };

  const fieldOf = (t: EventTarget | null): HTMLTextAreaElement | null =>
    t instanceof Element ? (t.closest(FIELDS) as HTMLTextAreaElement | null) : null;

  const onInput = (ev: Event): void => {
    const ta = fieldOf(ev.target);
    if (ta === null || (ev as InputEvent).isComposing) return;
    refresh(ta);
  };
  const onCompositionEnd = (ev: Event): void => {
    const ta = fieldOf(ev.target);
    if (ta !== null) refresh(ta);
  };
  const onKeyDown = (ev: KeyboardEvent): void => {
    // 🔴 変換中の Enter / Tab / Esc は変換のもの。`isComposing` が false で来る環境(確定の keydown)は keyCode 229 で見る
    // 🔴 応答を待っている間の Esc も「閉じる」── 閉じたあとに小窓が遅れて出ない(同じ語では出し直さない)
    if (open === null && waiting !== null && ev.key === 'Escape' && !ev.isComposing && ev.keyCode !== 229 && fieldOf(ev.target) === waiting.ta) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      dismissed = { ta: waiting.ta, start: waiting.start, query: waiting.query };
      waiting = null;
      generation += 1;
      return;
    }
    if (open === null || ev.isComposing || ev.keyCode === 229) return;
    const o = open;
    if (!o.ta.isConnected) {
      close();
      return;
    }
    if (fieldOf(ev.target) !== o.ta) return;
    const eat = (): void => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    };
    switch (ev.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
        eat();
        const n = o.items.length;
        o.index = (o.index + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n;
        o.navigated = true;
        paint(o);
        return;
      }
      case 'Tab':
        if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
        eat();
        accept(o, o.index);
        return;
      case 'Enter':
        if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
        // `@` は文の途中でも出る ── 選んでいない Enter は、ふつうの改行のまま通す
        if (o.trigger.kind === 'at' && !o.navigated) {
          close();
          return;
        }
        eat();
        accept(o, o.index);
        return;
      case 'Escape':
        eat();
        dismissed = { ta: o.ta, start: o.trigger.start, query: o.trigger.query };
        close();
        return;
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Home':
      case 'End':
      case 'PageUp':
      case 'PageDown':
        close();
        return;
      default:
    }
  };
  const onPointerDown = (ev: Event): void => {
    if (open === null) return;
    const t = ev.target instanceof Element ? ev.target : null;
    const row = t?.closest<HTMLElement>('[data-pkc-field="inline-complete-item"]') ?? null;
    if (row !== null && open.el.contains(row)) {
      // 欄の焦点を奪わない(奪うと caret の位置が分からなくなる)
      ev.preventDefault();
      accept(open, Number(row.getAttribute('data-pkc-index')));
      return;
    }
    // 🔴 小窓の中の選べない所(下の「N 件のうち M 件」── #2424)を押しても閉じない・焦点を奪わない
    if (t !== null && open.el.contains(t)) {
      ev.preventDefault();
      return;
    }
    if (fieldOf(ev.target) !== open.ta) close();
  };
  const onFocusOut = (ev: Event): void => {
    if (open !== null && fieldOf(ev.target) === open.ta) close();
  };

  // caret をマウスで動かしたとき ── 引き金から離れていれば閉じる
  const onClick = (ev: Event): void => {
    if (open !== null && !open.ta.isConnected) {
      close();
      return;
    }
    const ta = fieldOf(ev.target);
    if (ta !== null && open !== null) refresh(ta);
  };
  // 🔴 変換を始めたら閉じる(変換中の候補と二重に出さない)。終わったら `compositionend` が見直す
  const onCompositionStart = (): void => close();
  // 🔴 スクロール(欄の中も含む)・サイズ変更では位置を追う。欄が消えていたら閉じる
  const follow = (): void => {
    if (open === null) return;
    if (!open.ta.isConnected) {
      close();
      return;
    }
    place(open);
  };
  const onScroll = (ev: Event): void => {
    // 小窓自身の中のスクロール(候補が多いとき)では動かさない
    if (open !== null && ev.target instanceof Node && open.el.contains(ev.target)) return;
    follow();
  };
  const unsub = deps.subscribe?.(close);

  root.addEventListener('click', onClick);
  root.addEventListener('compositionstart', onCompositionStart);
  root.addEventListener('input', onInput);
  root.addEventListener('compositionend', onCompositionEnd);
  root.addEventListener('keydown', onKeyDown, true);
  root.addEventListener('pointerdown', onPointerDown, true);
  root.addEventListener('focusout', onFocusOut);
  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('compositionstart', onCompositionStart);
    unsub?.();
    root.removeEventListener('input', onInput);
    root.removeEventListener('compositionend', onCompositionEnd);
    root.removeEventListener('keydown', onKeyDown, true);
    root.removeEventListener('pointerdown', onPointerDown, true);
    root.removeEventListener('focusout', onFocusOut);
    close();
  };
}
