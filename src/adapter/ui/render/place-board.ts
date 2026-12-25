/**
 * 🔴 **自由配置の板を器へ当てる**(#283 P4-a)。規則(どの行が板の塊か・
 * どう書き換えるか)は `features/markdown/place-notation.ts`(pure)──
 * ここは**描画済みの塊に位置を当てるだけ**。
 *
 * ## ⚠ 描画のたびに呼ぶ(冪等)
 *
 * `applyBlocks` は描画 HTML どうしを比べるので、ここで足す掴む口・題名の札は
 * 差分に影響しない。⚠ ただし塊が差し替わると消えるので、**描画のたびに呼び直す**
 * (`applyHeadingFold` と同じ作法)。
 *
 * ## 🔴 `entry=` の塊は「題名の帯 + 置いたノートの中身(読むだけ)」(#529 W3-①)
 *
 * かつては**題名の札だけ**で「展開(transclusion)はしない」(裁定 2026-08-19 Q1)だったが、
 * W3-① で覆した(Gemini 裁定 2026-10-01)。**帯はここ**(押すと本体が開く = `select-entry`)、
 * **中身の描画は `place-embed.ts`**。⚠ 正本は 1 つのまま ── 中身は**読み取り専用の写し**で、
 * 板からは 1 文字も書けない。
 * ⚠ 中身で板を伸ばさない ── `w=` / `h=` が無い `entry=` の塊は**既定の大きさで固定**し
 *   (`PLACE_ENTRY_DEFAULT_*`)、収まらない分は塊の中で送る(線が大きさから端点を決めるため)。
 *
 * ## ⚠ 節点の親子は動かさない
 *
 * 畳み(heading-fold)と同じ理由 ── ライブエディタ(`row-swap`)は塊が
 * host の直下であることを前提にしている。位置は style で当てるだけ。
 */

import { OVERLAY_ATTR } from './apply-blocks';
import {
  closePlaceInline,
  placeInlineDirty,
  placeInlineOf,
  PLACE_INLINE_LOST_NOTE,
  positionPlaceInline,
  showPlaceInlineNote,
} from './place-inline';
import {
  anchorSpell,
  ANCHOR_DEN_MAX,
  parseBendSpell,
  parseRouteSpell,
  placeLineAnchorOf,
  placeLineOf,
  placeArrowHeadsOf,
  placePathOf,
  placeLineTargetId,
  PLACE_ROUTES,
  type PlaceAnchor,
  type PlaceBend,
  type PlaceRect,
  type PlaceRoute,
} from '@features/markdown/place-line';
import {
  parseArrowSpell,
  parsePlaceColor,
  parsePlaceWidth,
  PLACE_ARROWS,
  placeFillOf,
  placeInkOf,
  placeStrokeOf,
  type PlaceArrow,
} from '@features/markdown/place-color';
// 🔑 名前に使える字は 1 か所から読む(#530、§7 ── 綴りを写して増やさない)
import { NAME_RE } from '@features/markdown/block-directive-attrs';
import { placeRotateOf, rotatedBounds } from '@features/markdown/place-rotate';
import { PLACE_ENTRY_DEFAULT_H, PLACE_ENTRY_DEFAULT_W } from '@features/markdown/place-embed';
import { isPlacePosition } from '@features/markdown/place-rect';

/**
 * 🔑 **測れない所で使う大きさ**(happy-dom / まだ画面に出ていない面)。
 * ⚠ CSS の `min-width` / `min-height` と**同じ数**にする ── 別の数を書くと、
 *   測れる所と測れない所で線の行き先が変わる(§7「同じ値が 2 か所」)。
 */
const PLACE_FALLBACK_W = 120;
const PLACE_FALLBACK_H = 40;
/** 枠がこの高さ(px)より低いとき、題名の帯の余白を詰める印(`app.css` の `[data-pkc-place-compact]`)。 */
export const PLACE_COMPACT_BELOW_H = 64;
const PLACE_COMPACT_ATTR = 'data-pkc-place-compact';
/** 地も枠も無い付箋の印(手書きを焼いた付箋。v4.0 Phase 2 / PR-10)。 */
const PLACE_BARE_ATTR = 'data-pkc-place-bare';

const PLACE_SELECTOR = '.pkc-format-block.pkc-place';

/** 線の宣言の塊。⚠ **中身を描かない**(座標を持たない「指すだけ」の塊である)。 */
const LINE_SELECTOR = '.pkc-format-block.pkc-line';

/** 引いた線を入れる 1 枚。⚠ **線ごとに `<svg>` を作らない**(重ねると当たり判定が塞がる)。 */
const LINE_LAYER = 'data-pkc-field="place-lines"';
/**
 * 🔴 **線を押さえる当たり**(#530 段③d)── 右クリックで「この線を消す」を出す相手。
 * ⚠ 見える線(`LINE_LAYER`)は **2px で押しにくい**ので、同じ道に**太い透明の線**を重ねた別の層を持つ。
 *   見える層に `pointer-events` を足すと、層の `none` が守っている「板の外の普通の本文」まで
 *   巻き込む(CSS 側の註記)── 別の層にすれば、**押せるのは線の道の上だけ**になる。
 * 🔑 器は見える線と同じ `<path>` だが、**層の名前が違う**ので既存の「線を数える」検査には混ざらない。
 */
const LINE_HIT_LAYER = 'data-pkc-field="place-line-hits"';
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 🔴 **矢印キーで動かした後、焦点を返す先**(#676 段②)── 器に焼く印(値 = 開き行の行番号)。
 *
 * ⚠ 本文へ書くと再描画で塊が差し替わり、掴む口も作り直されて**焦点が本文の外へ落ちる**
 *   (`place-board.ts` 冒頭の「描画のたびに呼ぶ」の帰結)。1 押し = 1 回落ちる形では
 *   矢印で動かし続けられない。
 * 🔑 書く側(`place-drag.ts`)は器にこの印を置くだけ、返すのは `applyPlaceLayout`(= 口を
 *   作り直す当の関数)── 「いつ口ができるか」を知っている側が返す。印は 1 度使ったら外す。
 */
export const PLACE_FOCUS_ATTR = 'data-pkc-place-focus';

/**
 * 🔴 **乗せた辺の ● ⊕ の層**(`place-connect.ts` が host の子として置く)の綴り。
 *
 * ⚠ 正本はここ ── 作る側(`place-connect.ts`)と、板を離した瞬間に消す側(`place-drag.ts`)が
 *   同じ字を引く。別々に書くと「消したつもりで残る」層が生まれる(§7)。
 */
export const CONNECT_LAYER_FIELD = 'place-connect-handles';

/**
 * 🔴 **板を離した瞬間に、● ⊕ の層を消す**(#1464 段 2。実ブラウザの実測 2026-10-08)。
 *
 * ⚠ 板を掴んで動かす間、マウスは板の上に在るので ● ⊕ の層は**離す瞬間に必ず在る**。
 *   その層には重ね物の印(`OVERLAY_ATTR`)を**付けていない**ので、離した直後の描き直しで
 *   `applyBlocks` が「外から子が増えた」と読み、板 1 枚を動かしただけで**全塊を作り直していた**
 *   (300 枚の板で 282 ms・long task 1 回。消してから書くと 187 ms・long task 0)。
 * ⚠ 印を付ける向きには直さない ── 描き直しの後も層が残ると、古い板(外れた節点)を指したまま
 *   ● が画面に残り、**押しても何も起きない ●**になる。消すほうが素直である。
 * 🔑 `place-connect.ts` は層が外から消えても困らない ── 次の pointermove で `layer.isConnected`
 *   を見て作り直す(`showHandles`)。
 * @returns 消した層の数(test が「在ったものを消した」と「元から無かった」を見分けるため)
 */
export function clearConnectLayer(host: Element | null): number {
  if (host === null) return 0;
  const layers = host.querySelectorAll(`[data-pkc-field="${CONNECT_LAYER_FIELD}"]`);
  for (const l of layers) l.remove();
  return layers.length;
}

/** 印が在れば、その開き行の塊の掴む口へ焦点を返して印を外す。 */
function restoreGripFocus(host: HTMLElement): void {
  const line = host.getAttribute(PLACE_FOCUS_ATTR);
  if (line === null) return;
  host.removeAttribute(PLACE_FOCUS_ATTR);
  host
    .querySelector<HTMLElement>(
      `${PLACE_SELECTOR}[data-pkc-place-line="${line}"] > [data-pkc-field="place-grip"]`,
    )
    ?.focus();
}

/**
 * 🔴 **色・太さは CSS 変数で要素に置く**(#530 段④。Gemini 裁定 A)。
 *
 * 🔑 inline の `background` / `border-color` を直に当てない理由は 2 つ:
 *   ① 形(`diamond` / `arrow` …)は **`::before` / `::after` の層**で描くので、要素の inline style では
 *     届かない ── 変数なら層の側が `var(--pkc-place-fill, …)` で読める(層は親の変数を継ぐ)。
 *   ② **無いときの既定は CSS 側の `var()` の第 2 引数**に在る ── 色を外す(= 変数を消す)だけで
 *     今までの見え方へ戻る。JS が既定の色を知らない。
 * ⚠ **入れるのは `parsePlaceColor` を通った `#rrggbb` だけ** ── 読めない綴り(`javascript:` / `url(…)` など)は
 *   **何も置かない**(= 札が無いのと同じ見た目)。CSS へ素通ししない。
 */
function setStyleVar(el: Element, name: string, value: string | null): void {
  const st = (el as HTMLElement | SVGElement).style;
  if (value === null) st.removeProperty(name);
  else st.setProperty(name, value);
}

/** 属性の整数(0 以上)。⚠ 読めない値は「無い」扱い(黙って 0 にしない)。 */
export function intAttr(el: Element, name: string): number | null {
  const raw = el.getAttribute(name);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * 🔴 **位置(`x=` / `y=`)の整数**(v4.0 Phase 2 / PR-09)── 無限キャンバスで左・上へ広げるので**負も読む**。
 * ⚠ 範囲の外・読めない値は「無い」扱い(`intAttr` と同じく黙って 0 にしない ── 呼び手が既定を決める)。
 * 判定は本文へ書く側と同じ `isPlacePosition` の 1 本(§7)。
 */
export function posAttr(el: Element, name: string): number | null {
  const raw = el.getAttribute(name);
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return isPlacePosition(n) ? n : null;
}

/**
 * 掴む口を 1 つだけ置く(冪等)。
 * ⚠ `<button>` にする ── `row-swap` が button を編集の対象から外しているので、
 *   掴もうとして編集に落ちない(heading-fold の口と同じ理由)。
 * ⚠ 字は `textContent` に入れない(見出しの畳みで実際に踏んだ)── 印は CSS で出す。
 */
function ensureGrip(el: HTMLElement): void {
  let grip = el.querySelector<HTMLButtonElement>(':scope > [data-pkc-field="place-grip"]');
  if (grip === null) {
    grip = el.ownerDocument.createElement('button');
    grip.type = 'button';
    grip.setAttribute('data-pkc-field', 'place-grip');
    grip.textContent = '';
    el.prepend(grip);
  }
  // ⚠ 文言は**起きること**で書く(user 指示 2026-08-21)
  /**
   * 🔴 **名前が付いているなら、そう言う**(#530 段③a の動線レビュー)。
   *
   * ⚠ 名前(`#…`)は**画面のどこにも出ていなかった** ── 線が引けないとき、user が
   *   「この付箋の名前は何だったか」を確かめる術が**本文を開くことだけ**だった。
   * 🔑 掴む口は**その付箋を名指しする唯一の押し所**なので、ここに置く。
   */
  const label =
    el.id === ''
      ? 'ドラッグして動かします(離した位置が本文に書かれます)'
      : `ドラッグして動かします(離した位置が本文に書かれます)。この付箋の名前は「${el.id}」です`;
  grip.title = label;
  grip.setAttribute('aria-label', label);
}

/**
 * 🔴 **大きさを変える持ち手**を右下に 1 つ置く(#676。冪等)。
 * 掴む口(`ensureGrip`)と同じ作法 ── `<button>` / 字は CSS / 文言は起きることで書く。
 * 掴んだときの振る舞いは `place-drag.ts` の `mode: 'size'`。
 */
function ensureSizeHandle(el: HTMLElement): void {
  let handle = el.querySelector<HTMLButtonElement>(':scope > [data-pkc-field="place-size"]');
  if (handle === null) {
    handle = el.ownerDocument.createElement('button');
    handle.type = 'button';
    handle.setAttribute('data-pkc-field', 'place-size');
    handle.textContent = '';
    el.append(handle);
  }
  const label = '角をドラッグして大きさを変えます(離した大きさが本文に書かれます)';
  handle.title = label;
  handle.setAttribute('aria-label', label);
}

/**
 * `entry=` の塊に**題名の札**を出す(冪等)。
 * ⚠ 相手が消えていても**黙って空にしない**(関係の行と同じ向き)。
 */
function ensureCard(
  el: HTMLElement,
  lid: string,
  resolveTitle: (lid: string) => string | null,
): void {
  let btn = el.querySelector<HTMLButtonElement>(':scope > [data-pkc-field="place-card"]');
  if (btn === null) {
    btn = el.ownerDocument.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-pkc-field', 'place-card');
    btn.setAttribute('data-pkc-action', 'select-entry');
    el.append(btn);
  }
  btn.setAttribute('data-pkc-entry', lid);
  const title = resolveTitle(lid);
  const shown = title ?? '(見つかりません)';
  if (btn.textContent !== shown) btn.textContent = shown;
  // ⚠ いちばん多い原因(ID の貼り間違い)を先に言う ── 「消えた」から言うと、
  //   user は消えていないノートを探しに行く(UX レビュー 2026-08-28)
  btn.title =
    title !== null
      ? '押すと、このノートを開きます'
      : 'ID が違うか、ノートが消されています。ID は entry: の後ろの英数字だけです(entry: や閉じ括弧は含めません)';
}

/**
 * 🔴 **板 1 枚の場所と大きさを採る**(#530 段③a)。
 *
 * 🔑 **測れるなら測る** ── `w=` / `h=` を省いた板は、大きさが**中身と CSS で決まる**
 *   (`min-width: 120px` / `min-height: 40px` + 中身)ので、札だけ読むと線が外れる。
 * ⚠ **測れない所では札へ落とす**(happy-dom は 0 を返す ── そこで 0 を信じると、
 *   線が全部左上の 1 点へ集まる)。CLAUDE.md §2 の「本命の分岐を unit は通らない」型なので、
 *   **落とし先まで含めて** unit で見る。
 */
export function rectOf(el: HTMLElement): PlaceRect {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const rect = {
    x: posAttr(el, 'data-pkc-x') ?? 0,
    y: posAttr(el, 'data-pkc-y') ?? 0,
    w: w > 0 ? w : (intAttr(el, 'data-pkc-w') ?? PLACE_FALLBACK_W),
    h: h > 0 ? h : (intAttr(el, 'data-pkc-h') ?? PLACE_FALLBACK_H),
  };
  /**
   * 🔴 回した付箋は `rot`(度)を添える(#530 段⑤d)── `offsetWidth` / `offsetHeight` は `transform` の影響を受けないので
   *   `w` `h` は**回す前の四角のまま**。線の端・辺の判定・離した先の当たりは、これを引く 1 本(`place-line.ts`)が回す。
   *   読む規則は `placeRotateOf` の 1 本(画面の `transform` と同じ)。回していなければ `rot` を足さない(今までと同じ形)。
   */
  const rot = placeRotateOf(el.getAttribute('data-pkc-rotate'));
  return rot === 0 ? rect : { ...rect, rot };
}

/** `style` に当てた px(`12.5px`)を数で読む。当てていなければ `null`。 */
function stylePx(v: string): number | null {
  if (v === '') return null;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 🔴 **いま見えている四角**(v4.0 仕上げ Polish PR-C)── 掴んで動かしている最中は、属性(本文から描いた値)ではなく
 * `style.left / top / width / height`(掴む手が書いた見た目)を先に読む。当てていない物は `rectOf` と同じ規則へ落とす。
 * 🔑 線(`syncPlaceLinesLive`)とミニマップ(`syncCanvasMinimapLive`)が**この 1 本**を引く(§7 ── 読み方を 2 つ持たない)。
 * ⚠ 大きさを style に持たない付箋だけ実寸(`offsetWidth` / `offsetHeight`)を読む ── 測れないときは札・既定値へ落とす。
 */
export function liveRectOf(el: HTMLElement): PlaceRect {
  const sw = stylePx(el.style.width);
  const sh = stylePx(el.style.height);
  const ow = sw === null ? el.offsetWidth : 0;
  const oh = sh === null ? el.offsetHeight : 0;
  const rect = {
    x: stylePx(el.style.left) ?? posAttr(el, 'data-pkc-x') ?? 0,
    y: stylePx(el.style.top) ?? posAttr(el, 'data-pkc-y') ?? 0,
    w: sw ?? (ow > 0 ? ow : (intAttr(el, 'data-pkc-w') ?? PLACE_FALLBACK_W)),
    h: sh ?? (oh > 0 ? oh : (intAttr(el, 'data-pkc-h') ?? PLACE_FALLBACK_H)),
  };
  const rot = placeRotateOf(el.getAttribute('data-pkc-rotate'));
  return rot === 0 ? rect : { ...rect, rot };
}

/**
 * 🔴 **引けない線は、その行を画面に出して理由を言う**(#530 段③a、動線レビュー)。
 *
 * ⚠ 1 稿目は「指す先が無い線は**黙って飛ばす**」だった ── **同じ file の 15 行上**で
 *   `ensureCard` が「相手が消えていても**黙って空にしない**」と決めているのに、
 *   **正反対の判断を理由も書かずにしていた**。user から見れば「名前で指す」という
 *   同じ操作なのに、板は教えてくれて線は黙る、という説明できない差になる。
 * 🔑 だから言い方も `ensureCard` に揃える ── **いちばん多い原因を先に言う**。
 * ⚠ 名前に**使えない字**(空白・`.`・`=`・`{`・`}`・引用符)を書くと、`#名前` は
 *   **綴りの検査で黙って落ちる**(`block-directive-attrs.ts`)ので、`from=`/`to=` から
 *   見ると「その名前の付箋が無い」と区別が付かない ── **その形だけは名指しで言う**。
 * 🔑 **日本語は使える**(#530、user 裁定 2026-09-15)── 判定は
 *   `block-directive-attrs.ts` の `NAME_RE` **1 か所**から読む(綴りを写さない。§7)。
 */
function lineTrouble(raw: string | null, byId: ReadonlyMap<string, HTMLElement>): string | null {
  const id = placeLineTargetId(raw);
  if (id === null) return '行き先が書かれていません(from= と to= の両方が要ります)';
  if (byId.has(id)) return null;
  if (!NAME_RE.test(id)) {
    return `名前に「${id}」は使えません。空白・記号(. = { } " ')・数で始まる名前は使えません。日本語は使えます`;
  }
  return `「${id}」という名前の付箋がありません`;
}

/**
 * 🔴 **接続点の綴りが読めないときは、黙って真ん中へ繋がない**(#530 段③b)。
 *
 * ⚠ `righ` と打った人に黙って真ん中へ繋ぐと、**線は出る**ので誤りに気づけない
 *   ── 「なんとなく違う所から出ている」としか見えない(いちばん気づけない外し方)。
 * 🔑 だから読めない字は**名指しで断る** ── 綴りは `place-line.ts` の 1 本から読む。
 */
/**
 * 🔴 **線の通り方 / 曲がる所の綴りも、読めなければ名指しで断る**(#530 段③c)。
 *
 * ⚠ `route=elbo` を黙って `straight` に倒すと、**線は出る**ので誤りに気づけない
 *   ── 接続点(`anchorTrouble`)とまったく同じ型の実害である。
 */
function routeTrouble(raw: string | null): string | null {
  const r = parseRouteSpell(raw);
  if (r.kind !== 'bad') return null;
  return `線の通り方に「${r.raw}」は使えません: ${PLACE_ROUTES.join(' / ')} のどれかです`;
}

/** ⚠ 同上。`arrow=` の矢じり(#530)── 読めなければ名指しで断る(黙って矢じりなしに倒さない)。 */
function arrowTrouble(raw: string | null): string | null {
  const r = parseArrowSpell(raw);
  if (r.kind !== 'bad') return null;
  return `矢じりに「${r.raw}」は使えません: ${PLACE_ARROWS.join(' / ')} のどれかです(書かなければ矢じりなし)`;
}

/** ⚠ 同上。`bend=` は **v:(縦線の x)** か **h:(横線の y)** だけを受ける。 */
function bendTrouble(raw: string | null): string | null {
  const b = parseBendSpell(raw);
  if (b.kind !== 'bad') return null;
  return `曲がる所に「${b.raw}」は使えません。縦線なら v:320、横線なら h:240 のように書きます`;
}

function anchorTrouble(raw: string | null): string | null {
  const a = placeLineAnchorOf(raw);
  if (a.kind !== 'bad') return null;
  return `つなぎ目に「${a.raw}」は使えません。top / right / bottom / left か、`
    + `辺のどこかなら right@1/4 のように書きます(分母は ${ANCHOR_DEN_MAX} まで)`;
}

/** 引けない理由を、その宣言の塊の中に 1 行置く(冪等)。⚠ 置いた塊は CSS が隠さない。 */
function ensureLineNote(el: HTMLElement, why: string): void {
  let note = el.querySelector<HTMLElement>(':scope > [data-pkc-field="place-line-note"]');
  if (note === null) {
    note = el.ownerDocument.createElement('span');
    note.setAttribute('data-pkc-field', 'place-line-note');
    el.prepend(note);
  }
  const shown = `線が引けません:${why}`;
  if (note.textContent !== shown) note.textContent = shown;
  note.title = 'from= と to= には、付箋の開き行に書いた #名前 を書きます(# は含めません)';
  el.setAttribute('data-pkc-line-missing', '');
}

/** 引けたら、前に置いた断りを外す(冪等)。 */
function clearLineNote(el: HTMLElement): void {
  el.querySelector(':scope > [data-pkc-field="place-line-note"]')?.remove();
  el.removeAttribute('data-pkc-line-missing');
}

/**
 * 🔴 **引いた線 1 本の控え**(v4.0 仕上げ Polish PR-C)── 掴んでいる最中に、本文を読み直さずに線の道だけを引き直すため。
 * ⚠ 綴りの読み・断り・2 巡の数え(`spread`)は描画のときに済ませてある ── ライブでは**四角だけ**が変わる。
 */
interface LiveLine {
  readonly from: HTMLElement;
  readonly to: HTMLElement;
  readonly pinFrom: PlaceAnchor | null;
  readonly pinTo: PlaceAnchor | null;
  readonly route: PlaceRoute;
  readonly bend: PlaceBend | null;
  readonly arrow: PlaceArrow;
  readonly width: number | null;
  readonly index: number;
  readonly count: number;
  readonly path: SVGPathElement;
  readonly heads: { readonly start: SVGPathElement | null; readonly end: SVGPathElement | null };
  readonly hit: SVGPathElement | null;
}

/** 線の層(`place-lines` の `<svg>`)→ その層に引いた線の控え。⚠ 層が作り直されれば控えも一緒に捨てられる。 */
const liveLines = new WeakMap<Element, LiveLine[]>();

/**
 * 🔴 **掴んでいる最中に、線をその場で引き直す**(v4.0 仕上げ Polish PR-C)── 付箋の見えている四角(`liveRectOf`)から、
 * つながっている線の `<path d>`・矢じり・当たりの線を書き直す。本文も属性も触らない(書くのは離したとき 1 回のまま)。
 * 🔑 道の計算は描画と**同じ 3 本**(`placeLineOf` / `placePathOf` / `placeArrowHeadsOf`)── 離した後の描き直しと 1px も食い違わない。
 * ⚠ 線が 1 本も無い器は何もしない(仕事 0)。
 * @returns 引き直した線の数
 */
export function syncPlaceLinesLive(host: HTMLElement): number {
  const layer = host.querySelector(`:scope > [${LINE_LAYER}]`);
  if (layer === null) return 0;
  const lines = liveLines.get(layer);
  if (lines === undefined || lines.length === 0) return 0;
  const rects = new Map<HTMLElement, PlaceRect>();
  const live = (el: HTMLElement): PlaceRect => {
    let r = rects.get(el);
    if (r === undefined) {
      r = liveRectOf(el);
      rects.set(el, r);
    }
    return r;
  };
  let n = 0;
  for (const l of lines) {
    const ln = placeLineOf(live(l.from), live(l.to), {
      from: l.pinFrom,
      to: l.pinTo,
      spread: { index: l.index, count: l.count },
    });
    const d = placePathOf(ln, l.route, l.bend);
    if (l.path.getAttribute('d') !== d) l.path.setAttribute('d', d);
    if (l.hit !== null && l.hit.getAttribute('d') !== d) l.hit.setAttribute('d', d);
    l.path.setAttribute('data-pkc-line-from', anchorSpell(ln.from));
    l.path.setAttribute('data-pkc-line-to', anchorSpell(ln.to));
    const heads = placeArrowHeadsOf(ln, l.route, l.bend, l.arrow, l.width);
    if (l.heads.start !== null && heads.start !== null) l.heads.start.setAttribute('d', heads.start);
    if (l.heads.end !== null && heads.end !== null) l.heads.end.setAttribute('d', heads.end);
    n += 1;
  }
  return n;
}

/**
 * 🔴 **`from=` / `to=` の線を 1 枚の `<svg>` に引く**(#530 段③a)。
 *
 * ⚠ 引けなかった線は**本文からは消さない**(user が書いた字を、こちらの都合で
 *   書き換えない)── 代わりに**その行を画面に出して理由を言う**(上の `lineTrouble`)。
 * ⚠ **`pointer-events: none`** を層に当てる ── 当てないと、線の層が板の上に載って
 *   **掴む口が押せなくなる**(無言の dead click)。規則は CSS 側が持つ。
 */
function applyPlaceLines(
  host: HTMLElement,
  boards: readonly HTMLElement[],
  lineOffset: number,
): number {
  const old = host.querySelector(`[${LINE_LAYER}]`);
  const oldHits = host.querySelector(`[${LINE_HIT_LAYER}]`);
  const decls = [...host.querySelectorAll<HTMLElement>(LINE_SELECTOR)];
  if (decls.length === 0) {
    old?.remove();
    oldHits?.remove();
    return 0;
  }
  // ⚠ 板が 1 枚も無いときも**断りは出す** ── 黙って消すと、user は
  //   「線の機能そのものが無い」と読む(それがこの節を書き直した理由である)
  if (boards.length === 0) {
    old?.remove();
    oldHits?.remove();
    for (const d of decls) ensureLineNote(d, '板(付箋)が 1 枚もありません');
    return 0;
  }
  const byId = new Map<string, HTMLElement>();
  for (const el of boards) if (el.id !== '') byId.set(el.id, el);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('data-pkc-field', 'place-lines');
  const hits = document.createElementNS(SVG_NS, 'svg');
  hits.setAttribute('data-pkc-field', 'place-line-hits');
  // 🔴 重ね物の印(#1464)── 付けないと `applyBlocks` が「外から子が増えた」と読み、線の在る板は
  //    描き直しのたびに**丸ごと作り直し**になる(差分描画・掴む口・焦点が毎回消える)
  svg.setAttribute(OVERLAY_ATTR, '');
  hits.setAttribute(OVERLAY_ATTR, '');
  /**
   * 🔴 **2 巡する**(#530 段③b)── 1 巡目で「同じ 2 枚の間に何本あるか」を数え、
   * 2 巡目でその数に応じて辺の上に散らす。
   * ⚠ 1 巡で書こうとすると**総数が最後まで分からない**ので、先に描いた線を
   *   後から動かすことになる(描くたびに位置が変わる = 冪等でない)。
   * 🔑 並び順は**本文の順**である ── 順番を決めないと、同じ本文が
   *   描くたびに違う並びになる。
   */
  const ready: Array<{
    readonly d: HTMLElement;
    readonly from: HTMLElement;
    readonly to: HTMLElement;
    readonly pinFrom: PlaceAnchor | null;
    readonly pinTo: PlaceAnchor | null;
    readonly route: PlaceRoute;
    readonly bend: PlaceBend | null;
    readonly stroke: string | null;
    readonly width: number | null;
    readonly arrow: PlaceArrow;
    readonly pair: string;
  }> = [];
  for (const d of decls) {
    const rawFrom = d.getAttribute('data-pkc-from');
    const rawTo = d.getAttribute('data-pkc-to');
    const rawRoute = d.getAttribute('data-pkc-route');
    const rawBend = d.getAttribute('data-pkc-bend');
    const rawArrow = d.getAttribute('data-pkc-arrow');
    const why =
      lineTrouble(rawFrom, byId)
      ?? lineTrouble(rawTo, byId)
      ?? anchorTrouble(rawFrom)
      ?? anchorTrouble(rawTo)
      ?? routeTrouble(rawRoute)
      ?? bendTrouble(rawBend)
      ?? arrowTrouble(rawArrow);
    if (why !== null) {
      ensureLineNote(d, why);
      continue;
    }
    const idFrom = placeLineTargetId(rawFrom)!;
    const idTo = placeLineTargetId(rawTo)!;
    const from = byId.get(idFrom)!;
    const to = byId.get(idTo)!;
    clearLineNote(d);
    // ⚠ 自分自身を指す線は、断りも出さない ── 引けないのではなく**引く物が無い**
    if (from === to) continue;
    const a = placeLineAnchorOf(rawFrom);
    const b = placeLineAnchorOf(rawTo);
    const r = parseRouteSpell(rawRoute);
    const bn = parseBendSpell(rawBend);
    ready.push({
      d,
      from,
      to,
      pinFrom: a.kind === 'ok' ? a.anchor : null,
      pinTo: b.kind === 'ok' ? b.anchor : null,
      // ⚠ 省いたときは **まっすぐ** ── 書かなくても必ず届く形である
      route: r.kind === 'ok' ? r.route : 'straight',
      bend: bn.kind === 'ok' ? bn.bend : null,
      // 🔴 色・太さ(#530 段④)── 読めない綴りは `null`(無視して既定で描く。本文は消さない)
      stroke: parsePlaceColor(d.getAttribute('data-pkc-stroke')),
      width: parsePlaceWidth(d.getAttribute('data-pkc-width')),
      // 🔴 矢じり(#530)── 札が無い = なし。読めない綴りは上で断ってあるので、ここへ来るのは読めた物だけ
      arrow: ((): PlaceArrow => {
        const a = parseArrowSpell(rawArrow);
        return a.kind === 'ok' ? a.arrow : 'none';
      })(),
      // 🔑 向きに依らず同じ組として数える ── a→b と b→a は「同じ 2 枚の間」である
      pair: idFrom < idTo ? `${idFrom}\u0000${idTo}` : `${idTo}\u0000${idFrom}`,
    });
  }
  const total = new Map<string, number>();
  for (const r of ready) total.set(r.pair, (total.get(r.pair) ?? 0) + 1);
  const seen = new Map<string, number>();
  let drawn = 0;
  const records: LiveLine[] = [];
  for (const r of ready) {
    const index = seen.get(r.pair) ?? 0;
    seen.set(r.pair, index + 1);
    const ln = placeLineOf(rectOf(r.from), rectOf(r.to), {
      from: r.pinFrom,
      to: r.pinTo,
      spread: { index, count: total.get(r.pair) ?? 1 },
    });
    /**
     * 🔴 **器は `<path>` 1 種類にする**(#530 段③c)。
     * ⚠ まっすぐだけ `<line>`、折れる線だけ `<path>` という分け方にすると、
     *   **`line` を数える検査が、折れる線を 1 本も見なくなる**(黙って穴が空く)。
     * 🔑 端点は `d` の中に在る ── 別の属性へ写さない(2 か所に持つと片方が腐る)。
     */
    const el = document.createElementNS(SVG_NS, 'path');
    el.setAttribute('d', placePathOf(ln, r.route, r.bend));
    // 🔑 どこから出たかを焼く ── 綴りは記法と**同じ字**(`right` / `right@1/4`)
    el.setAttribute('data-pkc-line-from', anchorSpell(ln.from));
    el.setAttribute('data-pkc-line-to', anchorSpell(ln.to));
    el.setAttribute('data-pkc-line-route', r.route);
    setStyleVar(el, '--pkc-line-stroke', r.stroke);
    setStyleVar(el, '--pkc-line-width', r.width === null ? null : String(r.width));
    el.setAttribute('data-pkc-line-arrow', r.arrow);
    svg.append(el);
    /**
     * 🔴 **矢じりは線の隣に置く三角の `<path>`**(#530。形の理由は `placeArrowHeadsOf`)。
     * ⚠ 線と**同じ色・太さの変数**を写す ── 写さないと、色を付けた線に灰色の矢じりが付く。
     * 🔑 印は `data-pkc-line-head`(`start` / `end`)── 線の数を数える検査は `data-pkc-line-from` を持つ物だけを読む。
     */
    const heads = placeArrowHeadsOf(ln, r.route, r.bend, r.arrow, r.width);
    const headEls: { start: SVGPathElement | null; end: SVGPathElement | null } = { start: null, end: null };
    for (const [side, dd] of [['start', heads.start], ['end', heads.end]] as const) {
      if (dd === null) continue;
      const head = document.createElementNS(SVG_NS, 'path');
      head.setAttribute('d', dd);
      head.setAttribute('data-pkc-line-head', side);
      setStyleVar(head, '--pkc-line-stroke', r.stroke);
      setStyleVar(head, '--pkc-line-width', r.width === null ? null : String(r.width));
      svg.append(head);
      headEls[side] = head;
    }
    /**
     * 🔑 **押さえる層には、その線の開き行の行番号を焼く**(生の body 基準。`data-pkc-place-line`
     *   と同じ座標系 ── 描画が焼いた `data-pkc-source-line` + frontmatter ぶん)。
     *   消す口はこの番号で本文の開き行を指す。⚠ 数え直しの第 2 の規則を持たない。
     */
    const src = intAttr(r.d, 'data-pkc-source-line');
    let hitEl: SVGPathElement | null = null;
    if (src !== null) {
      const hit = document.createElementNS(SVG_NS, 'path');
      hitEl = hit;
      hit.setAttribute('d', el.getAttribute('d')!);
      hit.setAttribute('data-pkc-line-decl', String(src + lineOffset));
      // 🔑 太い線は当たりも太くする(見える線より当たりが細いと、端が押せない)
      setStyleVar(hit, '--pkc-hit-width', r.width === null ? null : String(Math.max(12, r.width + 8)));
      hits.append(hit);
    }
    records.push({
      from: r.from,
      to: r.to,
      pinFrom: r.pinFrom,
      pinTo: r.pinTo,
      route: r.route,
      bend: r.bend,
      arrow: r.arrow,
      width: r.width,
      index,
      count: total.get(r.pair) ?? 1,
      path: el,
      heads: headEls,
      hit: hitEl,
    });
    drawn += 1;
  }
  liveLines.set(svg, records);
  old?.remove();
  oldHits?.remove();
  if (drawn === 0) return 0;
  // ⚠ **いちばん先頭へ置く** ── 板より後ろに敷く(線が板の上に乗ると字が読めない)
  host.prepend(hits);
  host.prepend(svg);
  return drawn;
}

/**
 * 🔴 板 1 枚の配置の控え(#1464 案 1)。
 * 変更のない板に対する DOM スタイル・属性・子要素操作をスキップし差分描画を高速化する。
 * ⚠ ふだんは差分描画が「中身の変わった塊を作り直す」ので、控えが当たる板の属性は前回と同じである ──
 *   それでも値を全部比べるのは、同じ要素の属性がその場で書き換わった回(本文が正本)にも古い位置を残さないため。
 */
interface BlockLayoutCache {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly useW: number | null;
  readonly useH: number | null;
  readonly z: number | null;
  readonly fill: string | null;
  readonly ink: string | null;
  readonly stroke: string | null;
  /** 🔴 回転(度。#530 段⑤d)── 無いと `rotate=` だけ変えた再描画が差分判定で飛ばされる */
  readonly rot: number;
  readonly placed: string;
  /** 掴んで離したときに書き戻す開き行(`data-pkc-place-line`)── ⚠ 古いまま残すと別の行に書く */
  readonly line: string | null;
}

/**
 * 🔴 全数フォールバック判定のためのホスト単位の控え(#1464 案 1)。
 */
interface HostLayoutCache {
  readonly lineOffset: number;
  readonly titles: Map<string, string | null>;
  readonly embedsMap: Map<string, boolean>;
}

const blockCaches = new WeakMap<HTMLElement, BlockLayoutCache>();
const hostLayouts = new WeakMap<HTMLElement, HostLayoutCache>();

/** `h=` を書いていない枠の、実寸が測れないときの高さの見積もり(px)。 */
const PLACE_UNSIZED_H = 160;

/**
 * 🔴 板 1 枚の下端(板の高さの見積もり。設計 §4.2 #6)。回した付箋は**回した外接四角**の下端で見積もる
 * (回す前の `y + h` だと、傾いた角が器の外へはみ出す)。`h` を書いていない付箋は今までどおり 160。
 */
function boxBottom(x: number, y: number, w: number | null, h: number | null, rot: number): number {
  const hh = h ?? PLACE_UNSIZED_H;
  if (rot === 0) return y + hh;
  // ⚠ 限界: `w=` を書いていない付箋の幅は実寸でなく最小幅(`PLACE_FALLBACK_W`)で見積もる ── 実際に広ければ、下端の見積もりは足りないことがある
  const b = rotatedBounds({ x, y, w: w ?? PLACE_FALLBACK_W, h: hh }, rot);
  return Math.max(y + hh, b.y + b.h);
}

/** `h=` を書いていない塊 1 枚(下端を実寸で見積もる材料)。 */
interface UnsizedBox {
  readonly el: HTMLElement;
  readonly x: number;
  readonly y: number;
  readonly w: number | null;
  readonly rot: number;
}

const unsizedObservers = new WeakMap<HTMLElement, ResizeObserver>();

/**
 * 🔴 **板の器の最小の高さを当てる**(#529)。`h=` のある塊は書いた高さ、無い塊は**実寸**(`offsetHeight`)。
 * ⚠ 実寸が測れない所(happy-dom は 0 を返す / 隠れた面)は今までの見積もり(160)へ落ちる ── 0 を信じると下端が潰れる。
 * 🔑 中身が後から伸びる塊は、伸びるたびに測り直す(`ResizeObserver`)── 描いた直後の高さは iframe がまだ 0 のことがある。
 */
function trackUnsized(host: HTMLElement, fixedBottom: number, unsized: readonly UnsizedBox[]): void {
  const apply = (): void => {
    let bottom = fixedBottom;
    for (const u of unsized) {
      const measured = u.el.offsetHeight;
      bottom = Math.max(bottom, boxBottom(u.x, u.y, u.w, measured > 0 ? measured : null, u.rot));
    }
    host.style.minHeight = `${bottom + 40}px`;
  };
  apply();
  unsizedObservers.get(host)?.disconnect();
  unsizedObservers.delete(host);
  if (unsized.length === 0 || typeof ResizeObserver === 'undefined') return;
  const ro = new ResizeObserver(apply);
  for (const u of unsized) ro.observe(u.el);
  unsizedObservers.set(host, ro);
}

/**
 * 描画済みの本文に、板の配置を当てる。⚠ **描画のたびに呼ぶ**(冪等)。
 *
 * @param lineOffset 描画の `data-pkc-source-line`(frontmatter を剥がした本文の
 *   行番号)を**生の body の行番号**へ写す足し込み(= `frontmatterLineCount`。
 *   `taskLineOffset` と同じ 1 つの値を detail が渡す)。
 * @returns 置いた塊の数(0 = 板ではない ── 器の印も外す)
 */
export function applyPlaceLayout(
  host: HTMLElement,
  resolveTitle: (lid: string) => string | null,
  lineOffset: number,
  /**
   * 🔴 その lid の中身を板に出すか(#529 W3-①)。**出すなら** `w=` / `h=` を省いた塊に
   * 既定の大きさを当てる。⚠ 省略 = 出さない(中身が無い塊は、今までどおり中身の大きさ)。
   */
  embeds: (lid: string) => boolean = () => false,
): number {
  const blocks = [...host.querySelectorAll<HTMLElement>(PLACE_SELECTOR)];
  if (blocks.length === 0) {
    hostLayouts.delete(host);
    unsizedObservers.get(host)?.disconnect();
    unsizedObservers.delete(host);
    host.classList.remove('pkc-board-host');
    host.style.removeProperty('min-height');
    host.removeAttribute(PLACE_FOCUS_ATTR); // 返す先が無い ── 印だけ残さない
    // 付箋が 1 枚も無い ── 欄の行き先が無い(#529 W5)。🔴 ただし打ちかけの字がある欄は閉じず理由を出す(#2275)
    const open = placeInlineOf(host);
    if (open !== null && placeInlineDirty(open)) showPlaceInlineNote(open, PLACE_INLINE_LOST_NOTE);
    else closePlaceInline(host);
    // ⚠ **前に引いた線を残さない** ── 板を全部消した本文で、線だけが宙に残る。
    //   🔑 ただし**線の宣言そのものには断りを出す** ── 板を全部消した user に
    //   「線の機能ごと無くなった」と読ませない(動線レビュー ①と同じ向き)。
    applyPlaceLines(host, [], lineOffset);
    return 0;
  }
  host.classList.add('pkc-board-host');

  const prevHost = hostLayouts.get(host);
  const forceLineOffset = prevHost !== undefined && prevHost.lineOffset !== lineOffset;

  let forceResolveTitle = false;
  if (prevHost !== undefined) {
    for (const el of blocks) {
      const placed = el.getAttribute('data-pkc-place-entry') ?? el.getAttribute('data-pkc-entry') ?? '';
      if (placed !== '') {
        const prevTitle = prevHost.titles.get(placed);
        const currentTitle = resolveTitle(placed);
        if (prevTitle !== currentTitle) {
          forceResolveTitle = true;
          break;
        }
      }
    }
  }

  let forceEmbeds = false;
  if (prevHost !== undefined) {
    for (const el of blocks) {
      const placed = el.getAttribute('data-pkc-place-entry') ?? el.getAttribute('data-pkc-entry') ?? '';
      if (placed !== '') {
        const prevEmbed = prevHost.embedsMap.get(placed);
        const currentEmbed = embeds(placed);
        if (prevEmbed !== currentEmbed) {
          forceEmbeds = true;
          break;
        }
      }
    }
  }

  const forceAll = prevHost === undefined || forceLineOffset || forceResolveTitle || forceEmbeds;

  const nextTitles = new Map<string, string | null>();
  const nextEmbedsMap = new Map<string, boolean>();
  let bottom = 0;
  const unsized: UnsizedBox[] = [];

  for (const el of blocks) {
    const x = posAttr(el, 'data-pkc-x') ?? 0;
    const y = posAttr(el, 'data-pkc-y') ?? 0;
    const w = intAttr(el, 'data-pkc-w');
    const h = intAttr(el, 'data-pkc-h');
    const z = intAttr(el, 'data-pkc-z');
    const rawEntry = el.getAttribute('data-pkc-entry');
    const placed = el.getAttribute('data-pkc-place-entry') ?? rawEntry ?? '';
    const sized = placed !== '' && embeds(placed);
    if (placed !== '') nextEmbedsMap.set(placed, sized);

    const useW = w ?? (sized ? PLACE_ENTRY_DEFAULT_W : null);
    const useH = h ?? (sized ? PLACE_ENTRY_DEFAULT_H : null);
    // 🔑 `fill=transparent` / `stroke=none` は「なし」(手書きを焼いた付箋。v4.0 Phase 2 / PR-10)
    const fill = placeFillOf(el.getAttribute('data-pkc-fill'));
    const ink = fill === null || fill === 'transparent' ? null : placeInkOf(fill);
    const stroke = placeStrokeOf(el.getAttribute('data-pkc-stroke'));
    const rot = placeRotateOf(el.getAttribute('data-pkc-rotate'));
    const src = intAttr(el, 'data-pkc-source-line');
    const line = src !== null ? String(src + lineOffset) : null;
    const title = placed !== '' ? resolveTitle(placed) : null;
    if (placed !== '') nextTitles.set(placed, title);

    const prev = forceAll ? undefined : blockCaches.get(el);
    if (
      prev !== undefined &&
      prev.id === el.id &&
      prev.x === x &&
      prev.y === y &&
      prev.useW === useW &&
      prev.useH === useH &&
      prev.z === z &&
      prev.fill === fill &&
      prev.ink === ink &&
      prev.stroke === stroke &&
      prev.rot === rot &&
      prev.placed === placed &&
      prev.line === line
    ) {
      if (useH === null) unsized.push({ el, x, y, w: useW, rot });
      else bottom = Math.max(bottom, boxBottom(x, y, useW, useH, rot));
      continue;
    }

    // 🔑 中身を出す塊は、書いていない辺に**既定の大きさ**を当てる(書いた辺はそのまま)
    if (sized) el.setAttribute('data-pkc-place-framed', '');
    else el.removeAttribute('data-pkc-place-framed');

    el.style.left = `${x}px`;
    // 🔑 `w=` 無しの塊が頭打ちになる幅(器の幅 − `left`)を CSS が引くための値(`app.css` の `--pkc-place-x`)
    el.style.setProperty('--pkc-place-x', `${x}px`);
    el.style.top = `${y}px`;
    if (useW !== null) el.style.width = `${useW}px`;
    else el.style.removeProperty('width');
    if (useH !== null) el.style.height = `${useH}px`;
    else el.style.removeProperty('height');
    // 🔴 低い枠は題名の帯の余白を詰める(#529)── 既定の余白(上 14 + 内側 8 + 字 + 罫)だけで 40px を食い、中身が高さ 0 になる
    if (useH !== null && useH < PLACE_COMPACT_BELOW_H) el.setAttribute(PLACE_COMPACT_ATTR, '');
    else el.removeAttribute(PLACE_COMPACT_ATTR);
    if (z !== null) el.style.zIndex = String(z);
    else el.style.removeProperty('z-index');

    // 🔴 色(#530 段④)── 塗りの上の字は、塗りの明るさに合わせて読める色にする(`placeInkOf`)
    setStyleVar(el, '--pkc-place-fill', fill);
    setStyleVar(el, '--pkc-place-ink', ink);
    setStyleVar(el, '--pkc-place-stroke', stroke);
    // 🔴 地も枠も無い付箋(焼いた絵)は余白も外し、絵を枠いっぱいに出す(`app.css`)
    el.toggleAttribute(PLACE_BARE_ATTR, fill === 'transparent' && stroke === 'transparent');
    // 🔴 回転(#530 段⑤d)── 中心の周りに回す(`transform-origin` は既定の中心)。`left` / `top` / `width` / `height` は変えない
    if (rot !== 0) el.style.transform = `rotate(${rot}deg)`;
    else el.style.removeProperty('transform');

    /**
     * 🔑 **開き行の行番号**(生の body 基準)を焼く ── 掴んで離したとき、
     * この行番号で本文の開き行を指す。描画が焼いた `data-pkc-source-line` に
     * frontmatter ぶんを足す(`data-pkc-task-line` と同じ座標系)。
     * ⚠ 数え直しの第 2 の規則を持たない ── 初版の「N 番目」方式は、描画と
     *   別に数えたせいで**掴んだ付箋と別の行に書いた**(レビュー実測 2026-08-28)。
     */
    if (line !== null) el.setAttribute('data-pkc-place-line', line);
    else el.removeAttribute('data-pkc-place-line');

    /**
     * 🔴 塊の `data-pkc-entry`(`entry=` の kv がそのまま焼かれた物)は
     * **名前を替えて外す** ── binder の `toggle-task` / `edit-cell` は lid を
     * `closest('[data-pkc-entry]')` で引くので、札の中にチェックリストを書くと
     * **押した印が別ノートの同じ行番号に書かれる**(レビュー実測 2026-08-28)。
     * 札のボタン自身の `data-pkc-entry` は残す(押す動線はそちらが受ける)。
     */
    if (rawEntry !== null) {
      el.setAttribute('data-pkc-place-entry', rawEntry);
      el.removeAttribute('data-pkc-entry');
    }

    ensureGrip(el);
    ensureSizeHandle(el);
    if (placed !== '') ensureCard(el, placed, resolveTitle);
    if (useH === null) unsized.push({ el, x, y, w: useW, rot });
    else bottom = Math.max(bottom, boxBottom(x, y, useW, useH, rot));

    blockCaches.set(el, {
      id: el.id,
      x,
      y,
      useW,
      useH,
      z,
      fill,
      ink,
      stroke,
      rot,
      placed,
      line,
    });
  }

  hostLayouts.set(host, {
    lineOffset,
    titles: nextTitles,
    embedsMap: nextEmbedsMap,
  });

  // 🔑 **線は板を置いた後に引く**(位置が当たっていないと行き先が決まらない)
  applyPlaceLines(host, blocks, lineOffset);
  // ⚠ いちばん下の塊まで scroll で届く高さを器に持たせる(絶対配置は流れに乗らない)
  //   🔑 `h=` を書いていない塊は**実寸**で見る(測れなければ見積もり)。中身が後から伸びる塊(html / SQL / グラフ)は
  //   `ResizeObserver` が追って測り直す(#529)。
  trackUnsized(host, bottom, unsized);
  // 🔑 口を作り直した**後**に返す(前に返すと、返した先が次の行で差し替わる)
  restoreGripFocus(host);
  // 🔴 付箋の上の欄(追記 / 題名)を付箋の今の位置へ(#529 W5。付箋の作り直し・移動を追う)
  positionPlaceInline(host);
  return blocks.length;
}
