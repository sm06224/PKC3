/**
 * 🔴 **行の入れ替え(row swap)**(2026-08-05。ライブエディタ S5 / S5b / S5c。
 * 設計 doc `docs/development/live-editor-design-2026-08.md`)。
 *
 * > user 指示「typora風の日本語対応の確定行の即時レンダリング差分反映」
 * > user 提案「行確定まで待てよ / auto pair と開放終端を検知したら、一旦
 * > レンダリングは生の文字のままにして、行を色変え、閉じ終端がついた時点でレンダリング」
 *
 * ## 作り
 * 画面は**常に描画済みの文書**。クリックした所を含む**最小の刻印要素**
 * (表の行 / 箇条書きの項目 / それ以外は塊)だけを原文の `<textarea>` に差し替え、
 * そこから出た瞬間(= 確定)に `commit(range, text)` を 1 回呼ぶ。
 * **打鍵ではレンダリングを 1 回も起こさない。**
 *
 * ## 🔴 日本語入力の契約(実測に基づく。設計 §5)
 * - `input` を `isComposing` で **return しない** ── 確定の瞬間の `input` も
 *   `isComposing === true` で、その後に `input` は来ない(実測)
 * - `compositionend` は「確定」ではない ── 変換の取り消しでも出る(実測)
 * - 封印中は textarea のノードを**動かさない / value に代入しない / focus を撃たない**
 *   (属性 ── `rows` / `data-pkc-open-end` ── は触ってよい。ノードが変わらない)
 * - `blur` が変換中に来たら**同期で確定しない**(`pendingCommit`)
 * - **安全弁**: 変換中なのに `activeElement` が外れたら封印を解く(永久固着の防止)
 *
 * ## 🔴 閉じないまま画面へ戻ったとき(S5b の残り)
 * いまは**確定して、理由を出す**。`` ``` `` が閉じていなければ描画は下を飲むが、
 * 原文は user の打ったとおりで、開き直して閉じれば直る。
 * ⚠ 「閉じるまで確定させない」にはしない ── **移動できない罠**になる。
 * 「閉じるまでその塊だけ生のまま見せ、他は描く」(= 仮の閉じを足して描く)は
 * S5b で入れる(設計 §6)。
 *
 * ⚠ ここは adapter 層。DOM を持つが **state は持たない** ── 本文の正本は
 * `AppState.openBody.body` で、こちらは「窓」に過ぎない。
 */
import { applyBlocks, EMPTY_VIEW, type BlockView } from './apply-blocks';
import { confirmInApp, isAppDialogOpen } from '@adapter/ui/render/app-dialog';
import { contextMenuOpen } from './context-menu';
import { splitTopLevelBlocks } from '@features/markdown/html-blocks';
import {
  buildBlockPartition,
  mapVisibleToSource,
  type SourceRange,
} from '@features/markdown/source-ranges';
import { findOpenEnds, scanContainers } from '@features/markdown/source-blocks';
import { pairedBackspaceRange } from '@features/markdown/text-ops';
import { closeCodeFence, CODE_LANG_CHOICES, codeFenceLang, setCodeFenceLang } from '@features/markdown/code-fence-lang';
import { fieldHas, typedPairFor } from '../editing-field';
import { tableOnTab } from '@features/markdown/table-assist';
import {
  NO_BOUNDARY_STEP,
  stepAtBoundary,
  type BoundaryStep,
} from '@features/boundary-step';
// ⚠ 継ぎ足しの規則は **1 本**(`detail.ts` の commit と同じ関数を使う)
import { spliceLines } from '@features/markdown/edit-journal';
import { appKeymap, type KeymapStore } from './keymap';
import { RichCell, type RichCellHooks, type RichSplit } from './rich-cell';
import { composeRichBlock, nextRichMeta, PARAGRAPH_META } from '@features/markdown/rich-block';
import { moveLinesWithInverse } from '@features/markdown/line-move';
import { swapLines } from '@features/markdown/line-swap';

/**
 * 🔴 **その場に自分の意味を持っている物**(2026-08-28。着地前レビュー E)。
 *
 * 押されたらこちらは降りる ── 奪うと、その動線が 1 つ死ぬ。
 * ⚠ **読む面(`binder.ts`)と同じ 1 本を使う** ── 直す前は 2 か所に別の綴りが
 *   生えており、`summary` / `label` が**読む面の側だけ抜けていた**。
 *   実害:畳んだ `:::details` の見出し(`<summary>`)を読む面で `Ctrl`+クリック
 *   すると**開閉が奪われて編集に入る**のに、1 面編集では開閉する ──
 *   **同じ字を押したのに面で結果が違う**(§7)。
 * ⚠ 安全側(広いほう)へ寄せる ── 迷ったら「奪わない」。
 */
export const OWN_MEANING = 'a,button,input,summary,label,[data-pkc-action]';

/** 活性塊の代わりに置く定数。⚠ **中身が固定**なので差分の対象から自然に外れる。 */
const SLOT_HTML = '<div data-pkc-row-slot="1"></div>';

/**
 * 🔴 **下位要素(表の行 / 箇条書きの項目)だけを差し替えた塊の HTML**
 * (#423。user 報告 2026-08-26「複数行のブロックが1行しか表示されない / 表とかで起きてる」)。
 *
 * ⚠ 直す前は**編集する範囲だけ**を行へ絞り、**差し替える相手は塊のまま**だった
 *   ── 3 行の表を押すと**表が丸ごと画面から消えて** 1 行の欄だけが残る
 *   (実測: 押した直後の `tr` は 0 個)。意図した動きの**半分だけ**が実装されていた。
 *
 * 🔑 **入れ物の文法に合う要素で差し替える** ── `<div>` を `<table>` の中へ入れると
 *   HTML の parser が外へ追い出す(表が崩れ、欄がどこにも居なくなる)。
 *   だから行は `<tr><td colspan=N>`、項目は `<li>` にする。
 * ⚠ **`colspan` は元の行の列数**にする ── 揃えないと欄がセル 1 つぶんに縮む。
 *
 * @returns 差し替えられなければ `null`(呼び側は塊ごとの差し替えへ落ちる ── 安全側)
 */
export function blockWithSubSlot(html: string, selector: string, k: number): string | null {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const el = tpl.content.querySelectorAll(selector)[k];
  if (el === undefined) return null;
  const doc = tpl.ownerDocument;
  let slot: Element;
  if (selector === 'tr') {
    const tr = doc.createElement('tr');
    const td = doc.createElement('td');
    // ⚠ 列数は**元の行**から採る(見出し行と本体行で違うことがある)
    td.setAttribute('colspan', String(Math.max(1, el.children.length)));
    td.setAttribute('data-pkc-row-slot', '1');
    tr.append(td);
    slot = tr;
  } else {
    const li = doc.createElement(selector);
    li.setAttribute('data-pkc-row-slot', '1');
    slot = li;
  }
  el.replaceWith(slot);
  return tpl.innerHTML;
}

/**
 * スロットに**読み幅の上限を掛ける**印(`app.css` と 1 対 1)。
 * ⚠ SLOT_HTML には焼き込まない ── 付けるかどうかは置き換える塊で決まる
 * (`proseSpan`)。定数側に入れると表・コードの編集欄まで散文の幅になる。
 */
const PROSE_ROW_ATTR = 'data-pkc-row-prose';
/** 本文の全部を 1 つの欄で開いているとき欄に付く印(台帳 #1852 I2)。binder と detail が読む。 */
export const ROW_WHOLE_ATTR = 'data-pkc-row-whole';

/**
 * 入力欄の高さの上限(行)。⚠ 全文差し替え(`Ctrl+A`)で 5000 行の箱を作らない。
 * 上限に当たったら箱の中で scroll する(= 今日の編集画面と同じ見え方)。
 */
const ROWS_CAP = 40;

/** 中身に合わせて伸ばすのをブラウザに任せた入力欄の印(`app.css` と 1 対 1)。 */
const AUTOSIZE_ATTR = 'data-pkc-autosize';

/**
 * `field-sizing: content` が効くか(Chromium 123 以降)。
 * ⚠ **ありえない値に偽を返すことも見る** ── 版面を持たない環境(happy-dom)の `CSS.supports` は
 *   何を聞いても真を返すので、それだけで信じると「伸ばすのを任せたのに、誰も伸ばさない」形になる。
 */
/**
 * 答えの控え(`CSS` の object ごと。#1087)。⚠ 打鍵のたびに `CSS.supports` を 2 回呼んでいた
 *   (実測で打鍵ごとの上位)── 同じ窓の答えは変わらない。object ごとなので、差し替えた `CSS`
 *   (別の窓・test の差し替え)には新しく聞く。
 */
/**
 * 🔴 **開いている行より上の本文を返す口**(台帳 #1852 I2 / 依頼 78-2・114-6)。
 *
 * ⚠ 1 面の編集の行の欄(`row-source`)は**押した 1 ブロックだけ**を持つので、上の行に書いた `基本単価 = 3200` や
 *   `合計=` の塊が見えず、Enter で何も起きなかった(全文を編集なら動く)。計算が上の行を読めるよう、
 *   欄ごとに「その行より上の本文(frontmatter を外した側。最後は改行)」を返す。無い欄は空。
 */
const ROW_ABOVE = new WeakMap<HTMLTextAreaElement, () => string>();
/**
 * 🔴 **開いている行の欄 → 「いま打っている字で確定したら、本文はどうなるか」**(#1163 依頼 248、案どおり)。
 * ⚠ 1 面の書き方は、行を確定するまで打った字が state に無い ── 控え(`draft-writer`)が読む本文に入らず、
 *   打ちかけのままタブを閉じると消えていた。継ぎ足しの規則は確定と同じ(`spliceLines` + `restoreEol`)。
 */
const ROW_BODY = new WeakMap<HTMLElement, () => string | null>();

/** 1 画面の書き方の行の欄の印(`data-pkc-field`)。⚠ 控える側(`main.ts`)と同じ字を使う(§7)。 */
export const ROW_SOURCE_FIELD = 'row-source';

/**
 * 開いている行の欄の字を継ぎ足した本文(欄が行の欄でない / まだ打っていなければ `null`)。
 * 🔴 リッチ編集のセル(`rich-cell`)も受ける(PR-05)── 控えはセルを包む要素に付けてある(種類が変わってセルが作り直されても引ける)。
 */
export function rowDraftBody(el: HTMLElement): string | null {
  const fn = ROW_BODY.get(el) ?? ROW_BODY.get(el.closest<HTMLElement>('[data-pkc-rich-wrap]') ?? el);
  return fn?.() ?? null;
}
export function rowTextAbove(ta: HTMLTextAreaElement): string {
  return ROW_ABOVE.get(ta)?.() ?? '';
}

const fieldSizingAnswers = new WeakMap<object, boolean>();

function fieldSizingSupported(ta: HTMLTextAreaElement): boolean {
  const css = ta.ownerDocument.defaultView?.CSS;
  if (typeof css?.supports !== 'function') return false;
  const known = fieldSizingAnswers.get(css);
  if (known !== undefined) return known;
  const ok = css.supports('field-sizing', 'content') && !css.supports('field-sizing', 'pkc-not-a-value');
  fieldSizingAnswers.set(css, ok);
  return ok;
}

/**
 * 🔴 **折り返しで増えた視覚の行を数える**(2026-08-15、user 報告)。
 *
 * `rows` を改行の数に合わせた**直後**に呼ぶ ── そのとき溢れている高さが、
 * そのまま「折り返しで足りない行数」である。
 *
 * ⚠ **版面を持たない環境では 0 を返す**(happy-dom は `scrollHeight` も
 * `line-height` も持たない)。⚠ そこを「折り返し無し」と読んではいけない ──
 * **測れなかった**だけである。だから unit は改行の側だけを守り、折り返しの側は
 * 値を差して**分岐を実際に走らせる** test と、実ブラウザの smoke で守る
 * (「分岐を書いたら、分岐の数だけ実際に走らせた記録を持つ」)。
 */
function wrappedExtraRows(ta: HTMLTextAreaElement): number {
  const view = ta.ownerDocument.defaultView;
  if (view === null) return 0;
  // 行の高さ。⚠ `normal` / 空(= 測れない)は NaN になるので、そこで降りる
  const lineHeight = Number.parseFloat(view.getComputedStyle(ta).lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) return 0;
  // どちらも padding を含むので、差は**中身の溢れ**そのものになる
  const overflow = ta.scrollHeight - ta.clientHeight;
  if (!Number.isFinite(overflow) || overflow <= 0) return 0;
  return Math.ceil(overflow / lineHeight);
}

/**
 * 🔴 **入力欄の高さを中身に合わせる**(#1044 段2、F-F)。
 *
 * ⚠ `syncActiveBox`(この module の本命)が本文差し替え(RowSwap)のために持っている
 *   計算と**同じ 1 本**にする(2 つ目の実装を作らない ── CLAUDE.md §7)。
 *   章の欄(`section-box.ts`)もこれを呼ぶ。
 *
 * @param cap 上限(行)。省略時は {@link ROWS_CAP}(全文差し替えと同じ 40 ──
 *   `Ctrl+A` の全文差し替えで 5000 行の箱ができるのを防ぐのと同じ理由)
 */
export function sizeTextareaToContent(ta: HTMLTextAreaElement, cap: number = ROWS_CAP): void {
  const logical = Math.max(1, ta.value.split('\n').length);
  /**
   * 🔴 **ブラウザが中身に合わせて伸ばせるなら、任せる**(#1467。`field-sizing: content`)。
   * ⚠ 下の経路は打鍵のたびに `rows` を書いて `scrollHeight` を読む ── 読んだ瞬間に配置が強制され、
   *   書いた `rows` がもう 1 度配置を汚す。配置は本文の行の数に比例するので、20,000 行の編集では
   *   1 打鍵に 3 回 × 約 40 ms 払っていた(trace)。任せると 1 回で済む(実験 123 → 45 ms)。
   * 🔑 見え方は同じ(中身の高さぴったり / 上限を超えたら箱の中で送る)。上限は CSS が
   *   `--pkc-autosize-cap` 行で引く(`app.css` の `[data-pkc-autosize]`)。
   * ⚠ 任せられないブラウザ(`CSS.supports` が偽)は、これまでどおり下で数える。
   */
  if (fieldSizingSupported(ta)) {
    if (!ta.hasAttribute(AUTOSIZE_ATTR)) {
      ta.setAttribute(AUTOSIZE_ATTR, '');
      ta.style.setProperty('--pkc-autosize-cap', String(cap));
    }
    // ⚠ 変わるときだけ書く(書くだけで配置が汚れる)
    const over = logical > cap;
    // ⚠ 値は下の経路と同じ '1'(読み手は値で見る)
    if (over !== ta.hasAttribute('data-pkc-scroll')) {
      if (over) ta.setAttribute('data-pkc-scroll', '1');
      else ta.removeAttribute('data-pkc-scroll');
    }
    return;
  }
  ta.rows = Math.min(logical, cap);
  // 🔑 測るのは上限に届いていないときだけ(打鍵ごとの reflow を増やさない)
  const wanted = logical < cap ? logical + wrappedExtraRows(ta) : logical;
  if (wanted !== logical) ta.rows = Math.min(wanted, cap);
  if (wanted > cap) ta.setAttribute('data-pkc-scroll', '1');
  else ta.removeAttribute('data-pkc-scroll');
}

/** 入れ子の要素で、行ごとの刻印を持つもの(先に書いた方を優先して探す)。 */
const SUB_UNITS: readonly { selector: string; type: string }[] = [
  { selector: 'tr', type: 'tr_open' },
  { selector: 'li', type: 'list_item_open' },
];

export interface RowSwapCallbacks {
  /**
   * 確定。原文の `[startLine, endLine]`(両端含む)を `text` で置き換える。
   * ⚠ **本文書込の唯一の口**(設計 §10 ── 4 本目の柱の書込契約もここへ畳む)。
   */
  commit(startLine: number, endLine: number, text: string): void;
  /** 可視のお知らせ(無言で断らない)。 */
  notify?(message: string): void;
  /**
   * 🔴 **ノートを保存して編集を終える**(#1632)── 行の中の `Ctrl+S` / `Ctrl+Enter` は、
   * 行を確定したうえでこれを呼ぶ(題名の欄・2 列の欄で押したときと同じ結果)。
   * ⚠ 受け口は「編集を保存する」ボタンを押すのと同じ 1 本(保存の規則を 2 か所に置かない)。
   */
  saveNote?(): void;
  /**
   * 🔴 **`update()` を経ずに DOM へ入った要素**(#250)。
   *
   * ⚠ `update()` の返り(`inserted`)は呼び側が面倒をみているが、**行を開く /
   * 閉じる**ときの当て直しはここで完結していたので、**誰も面倒をみていなかった** ──
   * 画像の塊を押して開き、閉じると `<img>` が原文の HTML から**作り直され**、
   * `src` の無い空の枠になる(実測。本文が変わらないので follower も来ない)。
   * 🔑 入った要素を外へ渡して、貸し出し(`asset:`)と図を差し直させる。
   *
   * ⚠ **optional にしない**(CLAUDE.md §7)── 配線を落としても tsc が黙ると、
   * 戻ってくる症状は「画像が消えたまま気づけない」といういちばん静かな形になる。
   */
  onInserted(els: readonly Element[]): void;
  /**
   * 🔴 **リッチ編集を使うか**(設定「編集の仕方」= リッチ編集。v4.0 Phase 1 / PR-05 → PR-06 で正規の設定へ昇格)。
   *   開くたびに読む ── 設定を切り替えたら、次に押したブロックから効く(再起動は要らない)。
   * ⚠ 渡さなければ使わない(= 今までの原文の `<textarea>` だけ)。
   */
  richEnabled?(): boolean;
}

/** `update()` の返り。⚠ `ok: false` は**行の差し替えを開かない**という意味。 */
export interface RowSwapUpdate {
  ok: boolean;
  reason?: string;
  /** 新しく DOM に入った要素(呼び側が図の面倒を見る対象)。 */
  inserted: Element[];
}

/**
 * 描き直しの着弾後に開く予約(2026-08-08)。行数が変わる確定の直後は
 * `body` / `starts` / `ends` が古い座標なので、そのまま開かずにここへ積む。
 */
type PendingOpen =
  | { kind: 'line'; line: number; caret: 'start' | 'end'; restore?: RowRestore; exact?: boolean }
  /** 行 `line` の前に、新しい空のブロックを開く(リッチ編集の Enter)。 */
  | { kind: 'insert'; line: number }
  | { kind: 'append' }
  | { kind: 'all' }
  | { kind: 'first' }
  /** 最初の描き直しの前に面を押された(#2138 ④)── 描けた本文が空なら書き足す行を開く。本文が在れば何もしない。 */
  | { kind: 'blank' };

/**
 * 🔴 **行を開き直して、打っていた場所へ caret を戻す依頼**(#582。左の探す欄の `>` から「カーソルの位置に入れる」操作を呼ぶ道)。
 * ⚠ 探す欄を押すと行は確定して消える。binder が控えた「どの行の・どの字で・どこに caret が居たか」を持ち込み、
 *   **開いた行の原文が控えと同じときだけ**戻す(違えば別の行を開いたことになるので、閉じて `done(false)`)。
 */
export interface RowRestore {
  /** 控えた行の原文(`row-source` の値)。 */
  source: string;
  start: number;
  end: number;
  /** 開けて戻せたか。⚠ 予約に回ったときは着弾後に呼ばれる(同期とは限らない)。 */
  done: (ok: boolean) => void;
}

/**
 * 🔴 **1 画面の編集で、本文の全部に効く書き換えを当てる依頼**(#2119 A-3「表をグラフにする」)。
 *
 * ⚠ 1 画面の行の欄(`row-source`)は**押した 1 ブロックだけ**(表なら押した 1 行だけ)を持つので、
 *   「カーソルのある表に名前を付けて、その下にグラフを入れる」のような、ブロックをまたぐ書き換えは欄の中だけでは書けない。
 * 🔑 binder が欄の上でこの事件を撃ち、面の持ち主(`detail.ts`)が ①開いている行を確定し ②本文の全部と
 *   カーソルの位置(本文の中の添字)を `run` に渡し ③返った本文を**取り消しの 1 手**として下書きへ書く(保存は「保存」)。
 * ⚠ 書く口は面の持ち主の 1 本(`setBody` + 取り消しの履歴)── ここに 2 本目の継ぎ足しを書かない。
 */
export const LIVE_BODY_TRANSFORM_EVENT = 'pkc-live-body-transform';
export interface LiveBodyTransformDetail {
  /**
   * 本文の全部(frontmatter を含む)とカーソルの位置 → 書き換えた本文(とカーソル)。書き換えないなら `null`。
   * ⚠ 呼ばれないこともある(行が変換中で確定できない・面が退避している)── そのときは `done(false)`。
   */
  run(body: string, caret: number): { text: string; caret: number } | null;
  /** 当てたか(`false` = 何も変えていない)。⚠ 同期で呼ばれる。 */
  done(applied: boolean): void;
  /**
   * 🔑 行の欄で何も打っていないなら、行を確定する前に `run` で確かめる(書き換えないなら行を閉じない ──
   *   表の外で押したとき、開いていた行がわけも無く閉じないように)。⚠ 打っていれば先に確定する(打った字も本文に入れる)。
   */
  dryRun?: boolean;
}

/**
 * 開いている行の欄のカーソル → 本文(frontmatter を外した側)の行と桁。
 * ⚠ 行の欄は `data-pkc-row-line`(開いた行)を運ぶ ── 描き直しで塊の添字が変わっても行番号は引ける。
 */
export function rowCaretLineCol(ta: HTMLTextAreaElement): { line: number; col: number } | null {
  const at = Number(ta.getAttribute('data-pkc-row-line'));
  if (!Number.isInteger(at) || at < 0) return null;
  const head = ta.value.slice(0, ta.selectionStart ?? 0);
  const lines = head.split('\n');
  return { line: at + lines.length - 1, col: (lines[lines.length - 1] ?? '').length };
}

/** 行を開き直す依頼(`RowSwap` が面の要素で聴く)。 */
export const ROW_REOPEN_EVENT = 'pkc-row-reopen';
export interface RowReopenDetail extends RowRestore {
  /** 控えた行の開始行(`row-source` の `data-pkc-row-line`。frontmatter を外した側)。 */
  line: number;
}

interface Active {
  /** 塊の添字(`view.blocks` の中)。⚠ 描き直しのたびに引き直す。 */
  blockIndex: number;
  /**
   * 差し替えている塊の数(S6 の範囲差し替え)。ふつうは 1、`Ctrl+A` では全部。
   * ⚠ **本文が同一のときしか描き直しを受けない**(上のガード)ので、開いた時の
   * 数がそのまま使える ── 塊数が変わる描き直しはここへ来ない。
   */
  blockCount: number;
  startLine: number;
  endLine: number;
  /**
   * 開いた時の原文。⚠ **変わったかの判定はここ 1 か所**(呼び側で二重に見ない)。
   * 🔴 **改行は LF にそろえてある**(#1087 A-2)── 欄の `value` はブラウザが CRLF / CR を LF にするので、
   *   行末に `\r` が残った原文と比べると、何も打たなくても「変わった」になっていた。
   */
  source: string;
  /** 開いた時の各行が `\r` で終わっていたか(CRLF の本文)。確定のとき、元の改行コードで戻す。 */
  crs: readonly boolean[];
  /** 差し替える前の塊の HTML。**閉じるときに必ず戻す**(穴を残さない)。
   *  末尾に足した行では `''`(戻すときは消す)。 */
  originalHtml: string;
  slot: HTMLElement;
  /** 置き換えた塊が**読み幅の上限を持っていたか**(`proseSpan`)。描き直しで
   *  スロットが作り直されたときに付け直す。 */
  prose: boolean;
  /**
   * 🔴 **塊の中の何番目を開いているか**(#423)。`null` なら塊ごと。
   * ⚠ 描き直しのたびに**同じ形へ組み直す**のに要る ── 覚えていないと、
   *   打鍵で描き直った瞬間に表が丸ごと消える(元の症状に戻る)。
   */
  sub: { selector: string; k: number } | null;
  textarea: HTMLTextAreaElement;
  /** 変換中(封印中)か。⚠ **boolean 1 個**(深さを数えない ── 設計 §5 契約 1)。 */
  composing: boolean;
  /** 変換中に確定を頼まれた(`compositionend` の後に実行する)。 */
  pendingCommit: boolean;
  /** 封印中に届いたパッチ(latest-wins で 1 件だけ持つ)。 */
  held: { body: string; html: string; ranges: readonly SourceRange[] } | null;
  /**
   * 🔴 **リッチ編集のセル**(PR-05)。`null` なら原文の `<textarea>`。
   * ⚠ リッチのあいだ `textarea` は DOM に入れない(値の器にもしない)── 「原文」に切り替えたときに初めて入る。
   */
  rich: RichCell | null;
  /** リッチ編集で開いた(途中で原文へ切り替えても立ったまま)。書き足しの前後に空行を補うかの判定に使う。 */
  richOpened: boolean;
  /**
   * 🔴 リッチ編集で開いてよい開き方だったか(1 つの塊 / 項目 / 書き足す行。PR-06)。
   * 原文の欄からリッチへ戻す(`Alt+M` / 「リッチ」ボタン)ときの門 ── 範囲・全文の編集では戻さない。
   */
  richAllowed: boolean;
}

/** 原文の欄の隣の「リッチ」ボタン(リッチ編集へ戻す。PR-06)の印。 */
export const RICH_BACK_BUTTON_ATTR = 'data-pkc-rich-back';
/** 🔴 コードブロックの原文の欄の上の小さな帯(言語の選択・「下に段落を追加」)の印。 */
export const CODE_BAR_ATTR = 'data-pkc-code-bar';
/** 帯の中の言語の選択・「下に段落を追加」の印。 */
export const CODE_LANG_ATTR = 'data-pkc-code-lang';
export const CODE_ADD_BELOW_ATTR = 'data-pkc-code-add-below';

/** 🔴 この字数を超える本文だけ、連続入力のときに開放終端の走査をまとめる(#1467) */
const OPEN_END_SYNC_MAX_CHARS = 20_000;
/** 直前の走査からこの時間(ms)以内の入力は、最後の 1 回にまとめる。通常の打鍵の間隔より短い。 */
const OPEN_END_BURST_MS = 50;

export class RowSwap {
  private view: BlockView = EMPTY_VIEW;
  private body = '';
  private ranges: readonly SourceRange[] = [];
  /** 塊 i の原文範囲。導出物は -1。 */
  private starts: readonly number[] = [];
  private ends: readonly number[] = [];
  private active: Active | null = null;
  /**
   * 🔴 **境界で同じ向きに 2 回**(#524)の数え(規則は
   * `features/boundary-step.ts`。ここは数えを持つだけ)。
   * ⚠ 別のことをしたら捨てる ── 向きが変わる / 端から離れる / 別のキー / 打鍵 /
   *   開き直し。⚠ **時間では切らない**(ゆっくり押す人が移動できなくなる)。
   */
  private boundaryStep: BoundaryStep = NO_BOUNDARY_STEP;
  /** 🔴 開放終端の走査(大きな本文のとき)を遅らせている最中の timer と、直前に走らせた時刻(#1467) */
  private openEndTimer: ReturnType<typeof setTimeout> | null = null;
  private openEndScannedAt = -Infinity;
  /**
   * 🔴 **確定を外へ渡して、その結果の描き直しをまだ受けていない**。
   *
   * ⚠ これが要るのは `mousedown → blur(= 確定) → click` の順序のため。余白の
   * クリックで「書き足す行」を開く導線が在るので、確定のための 1 クリックが
   * **そのまま新しい行を開いてしまう**(しかも `this.body` は古いので、直後に
   * 届く描き直しが「外から変わった」と見て閉じる = 開いて即閉じる)。
   * ⚠ 時間で判定しない ── 「変わったから描き直しが来る」ことが確実な場合だけ立てる。
   */
  private awaitingUpdate = false;
  /**
   * 🔴 **行数が変わる確定の直後**(2026-08-08)。確定が行数を `delta` 動かしたのに、
   * `this.body` / `starts` / `ends` は描き直しが着弾するまで**古い座標**のまま
   * (行数が変わらない確定だけを楽観反映する ── `commitActive` の注記)。
   * この窓で開く操作は、古い座標のまま開くと**閉じ際の確定が無関係な行を潰す**
   * (S3 型のデータ破壊。着弾が先なら `closeQuietly` が守るが、確定が先なら守れない)
   * ので、行番号を新座標へ写像して `pendingOpen` に**予約**し、着弾後に開く。
   * ⚠ `update()` の「外から本文が変わったら閉じる」ガードは**緩めない** ──
   * これは「ガードに当たる状況を内側から作らない」側の修理である。
   */
  private staleAfter: { end: number; delta: number } | null = null;
  /** 予約(上記)。**開く操作が 1 つでも通ったら捨てる**(`open()` が消す)。 */
  private pendingOpen: PendingOpen | null = null;
  /** `update()` を 1 度でも受けたか。⚠ 受ける前は塊の表が空なので「最初の行」が引けない
   *  (`openFirst` が予約に回す)。 */
  private painted = false;
  /**
   * 🔴 **最後に開いていた行**(本文の行番号。閉じたときに控える ── #2138 ①)。
   * ⚠ 1 画面の編集では、表の最後のセルの `Tab` や外のクリックで欄が閉じる。そのあと書式バーの「表をグラフにする」を押しても
   *   押し先の欄が無い ── 「いま触っていた表」をここから引く(`lastTouchedLine`)。
   */
  private lastLine: number | null = null;
  private readonly onClick: (ev: Event) => void;
  private readonly onDown: (ev: Event) => void;
  private readonly onReopen: (ev: Event) => void;

  constructor(
    private readonly host: HTMLElement,
    private readonly cb: RowSwapCallbacks,
    /**
     * 🔴 **キーの割当**(#256)。⚠ **判定はここに書かない** ── 割当の正本は
     * `features/keymap.ts` の表で、この面は「自分は `row` の文脈だ」と名乗るだけ。
     * ⚠ test は自分で `new KeymapStore(...)` を渡す(共有の 1 個を汚さない)。
     */
    private readonly keymap: KeymapStore = appKeymap,
  ) {
    this.onClick = (ev: Event) => this.handleClick(ev as MouseEvent);
    this.onDown = (ev: Event) => this.handleDown(ev as MouseEvent);
    this.onReopen = (ev: Event) => {
      const d = (ev as CustomEvent<RowReopenDetail>).detail;
      this.reopenAt(d.line, d);
    };
    this.host.addEventListener(ROW_REOPEN_EVENT, this.onReopen, false);
    // ⚠ バブリング段で聴く(アプリ内のリンク・トグルの既定を先に奪わない)
    this.host.addEventListener('click', this.onClick, false);
    /**
     * 🔴 **範囲を広げるのは `mousedown` で受ける**(2026-08-05、実機の smoke で判明)。
     *
     * `click` まで待つと**間に合わない** ── `mousedown` の既定動作が入力欄の焦点を
     * 外し、`blur` が確定を走らせて活性が消えるので、`click` の時点では
     * 「広げる元」が居ない(実際に Shift+クリックが**ただの単独クリック**になっていた)。
     * ⚠ happy-dom は dispatch で `blur` を飛ばさないので、**unit では緑のまま壊れる**。
     */
    this.host.addEventListener('mousedown', this.onDown, false);
  }

  dispose(): void {
    this.host.removeEventListener('click', this.onClick, false);
    this.host.removeEventListener('mousedown', this.onDown, false);
    this.host.removeEventListener(ROW_REOPEN_EVENT, this.onReopen, false);
    this.setPending(null);
    /**
     * 🔴 **打ちかけの字を先に確定してから、欄を外す**(#1219)。
     *
     * 直す前は `this.active?.textarea.remove(); this.active = null;` の順だった。
     * 焦点のある `<textarea>` を外すと Chromium は**外す直前に同期で `blur` を飛ばし**、
     * その handler(`commitActive` → `restoreActive`)が**先に欄を外して塊を作り直す**。
     * 戻ってきた外側の `remove()` は親が無いので `NotFoundError` ── 例外で描き直しが
     * 途中で止まり、書式の帯・保存ボタン群・`editor-live` が残った。
     * 実マウスは mousedown で焦点が動いて `blur` が先に確定するので、**mousedown の無い
     * 押し方**(`el.click()` / 近道)でだけ出る。
     * ⚠ 同じ罠は `restoreActive` / `closeQuietly` では手当て済み(活性を先に落とす)。
     *
     * 🔑 **「捨てる」形(活性を先に null にして確定しない)は採らない** ── その瞬間の
     *   打ちかけが消える。実マウスの経路(blur が確定する)と同じ結果に揃える。
     * ⚠ `force` ── 変換中・ダイアログ中でも確定する。ここで見送ると、その後は
     *   `compositionend` も `blur` も**もう誰も聴いていない**ので、打ちかけが永久に消える。
     * ⚠ 確定は `commitActive` の 1 本(高々 1 回 ── 活性は `restoreActive` が先に落とす)。
     */
    this.commitActive(true);
    const rest = this.active;
    // ⚠ 確定が活性を残したとき(= 想定外)も、外す前に落とす(blur の再入を防ぐ)
    this.active = null;
    if (rest !== null) detachField(rest);
  }

  get isActive(): boolean {
    return this.active !== null;
  }

  /**
   * 🔴 **確定の描き直しが届かなかった**(本文を描くワーカーの失敗 ── 呼び側の描き直しの失敗の口が呼ぶ。#2174)。
   * ⚠ 着弾待ち(`awaitingUpdate`)の間の「全文を編集」は予約に回るので、着弾しないと**永久に開かず、ボタンが「開いています…」で固まる**。
   * 🔑 待ちを解き、座標が古くなければ(行数の変わらない確定 = 本文の写しは進めてある)予約を果たす。
   *   座標が古い窓(`staleAfter`)では開くと古い行番号で継ぎ足して無関係な行を潰すので、**開かずに予約を捨てて理由を出す**。
   */
  renderFailed(): void {
    if (!this.awaitingUpdate && this.staleAfter === null) return;
    this.awaitingUpdate = false;
    if (this.pendingOpen === null) return;
    if (this.painted && this.staleAfter === null && this.active === null) {
      this.openPending();
      return;
    }
    if (this.staleAfter !== null) {
      this.setPending(null);
      this.cb.notify?.('描き直しに失敗したので、予約していた編集を開けませんでした。もう一度押してください');
    }
  }

  /** 🔴 「全文を編集」が予約に回って、まだ開いていないか(押した直後の処理中の表示 ── #2159 §2)。 */
  get pendingAll(): boolean {
    return this.pendingOpen?.kind === 'all';
  }

  get isComposing(): boolean {
    return this.active?.composing === true;
  }

  /**
   * 🔴 **打ちかけを継ぎ足した本文(`rowDraftBody`)を信じてよいか**(#2159 §6)── 確定の着弾待ち(`awaitingUpdate`)や、
   *   行数の変わる確定の後(`staleAfter`)は自前の写し(`this.body`)が古いので、継ぎ足すと古い本文になる。
   */
  get draftSettled(): boolean {
    return !this.awaitingUpdate && this.staleAfter === null && this.active?.composing !== true;
  }

  /** いま編集している原文の範囲(test / 計測の観測点)。 */
  get activeRange(): { start: number; end: number } | null {
    return this.active ? { start: this.active.startLine, end: this.active.endLine } : null;
  }

  /**
   * 描画結果を面へ当てる。**分割の検証もここで持つ**(規則を 2 か所に書かない)。
   *
   * ⚠ **封印中(変換中)は当てない** ── ノードが差し替わると composition が
   * 例外もイベントも出さずに死ぬ。1 件だけ保留して `compositionend` の後に流す。
   */
  update(body: string, html: string, ranges: readonly SourceRange[]): RowSwapUpdate {
    if (this.active?.composing === true) {
      this.active.held = { body, html, ranges };
      return { ok: true, inserted: [] };
    }
    this.awaitingUpdate = false;
    this.painted = true;
    // 描き直しが届いた = 座標は組み直される ── 古い座標の窓はここで閉じる
    this.staleAfter = null;
    const blocks = splitTopLevelBlocks(html);
    const part = buildBlockPartition(blocks, ranges, body.split('\n').length, scanContainers(body));
    if (!part.ok) {
      // 🔴 **壊れた分割の上で編集させない**(設計 §7-9)── 呼び側が原文編集へ退避
      this.setPending(null);
      return { ok: false, reason: part.reason, inserted: [] };
    }
    /**
     * 🔴 **外から本文が差し替わったら、編集中の行を閉じる**。
     *
     * 打っていた文字は**活性化した時点の行番号**を指している ── 行がずれた本文へ
     * 継ぎ足すと、無関係な行を潰す(= 静かなデータ破壊)。無言で閉じずに理由を出す。
     * ⚠ 通常の編集ではここへ来ない(確定は必ず活性を閉じてから本文を変える)。
     */
    if (this.active !== null && body !== this.body) {
      this.closeQuietly('外から本文が変わったので、編集していた行を閉じました');
    }
    this.body = body;
    this.ranges = ranges;
    this.starts = part.starts;
    this.ends = part.ends;

    const a = this.active;
    if (a === null) {
      const r = applyBlocks(this.host, html, this.view, []);
      this.view = r.view;
      this.markOpenEnds();
      // 🔴 予約(行数が変わる確定の直後の開き直し)は、分割を組み直した後に果たす
      this.openPending();
      return { ok: true, inserted: r.inserted };
    }
    /**
     * 🔑 **活性塊の添字は覚えた数字ではなく、編集している行から引き直す**
     * ── 塊の並びは描画のたびに組み直されるので、数字を信じると
     * **触っていない塊が入力欄に化ける**。
     * ⚠ ここへ来る時点で本文は活性化した時と同一(上のガード)なので、
     * 持ち主は必ず居る ── 引けなかった場合の分岐は置かない(死んだ判定になる)。
     */
    /**
     * 🔴 **挿入の行(範囲が空 = 書き足す行・Enter で作った行)は、塊を差し替えずに間へ挟む**(PR-05)。
     * ⚠ 行番号で持ち主を引くと**次の塊**が当たり、その塊がスロットに化けて画面から消える。
     */
    const insertion = a.endLine < a.startLine;
    const idx = insertion ? this.insertionIndex(a.startLine) : (this.blockIndexForLine(a.startLine) ?? a.blockIndex);
    a.blockIndex = idx;
    // ⚠ 範囲(S6)では**まとめて 1 つの文字列**で覚える ── 1 塊ぶんだけ覚えると
    //    閉じたときに残りの塊が戻らない(本文が画面から消える)
    if (!insertion) a.originalHtml = blocks.slice(idx, idx + a.blockCount).join('') || a.originalHtml;
    const withSlot = [...blocks];
    /**
     * 🔴 **開いた時と同じ形へ組み直す**(#423)── 下位要素を開いているなら、
     *   ここでも下位要素だけを差し替える。⚠ 忘れると、**打鍵で描き直った瞬間に
     *   表が丸ごと消える**(直す前の症状がそのまま戻る)。
     * ⚠ 本文が同一のときしかここへ来ない(上のガード)ので、`k` はそのまま効く。
     */
    const subHtml =
      a.sub === null ? null : blockWithSubSlot(blocks[idx] ?? '', a.sub.selector, a.sub.k);
    withSlot.splice(idx, insertion ? 0 : a.blockCount, subHtml ?? SLOT_HTML);
    /**
     * 🔴 **pin で守って当てる**(S4)。
     *
     * ⚠ **いまの配線ではここが仕事をしない**(2026-08-05 の変異試験で確認)──
     * 上のガードが「本文が同一のときだけここへ来る」を保証するので、届く HTML は
     * 前回と同じで、差分が空になる。つまり pin 無しでも textarea は生き残る。
     * それでも `[idx]` を渡すのは、**pin を落とすと S6(範囲の差し替え)と
     * 4 本目の柱(常時ライブな部品が N 個)で、生きた textarea が黙って消える**から。
     * 守り自体は `tests/adapter/apply-blocks.test.ts` が直接 pin している。
     */
    const r = applyBlocks(this.host, withSlot.join(''), this.view, [idx]);
    this.view = r.view;
    // SLOT が作り直されていたら textarea を入れ直す(pin が効いていれば起きない)
    const slot = this.host.querySelector<HTMLElement>('[data-pkc-row-slot]');
    if (slot !== null && slot !== a.slot) {
      a.slot = slot;
      // ⚠ 幅の印も**付け直す** ── 作り直したスロットは素の `<div>` なので、
      //   忘れると描き直しのたびに**段落を押した行だけ全幅へ跳ねる**
      //   (表は元から付かないので、失敗の向きはこちら)
      if (a.prose) slot.setAttribute(PROSE_ROW_ATTR, '');
      slot.append(a.rich?.wrap ?? a.textarea);
    }
    this.markOpenEnds();
    return { ok: true, inserted: r.inserted };
  }

  /**
   * 🔴 **開放終端の行に印を付ける**(S5b。user 提案)。
   *
   * ⚠ 属性を足すだけ ── ノードの数は変えないので `intact()` は崩れない。
   * ⚠ 行内とブロックで意味が違うので、種類ごとの値にする(色を分けられる)。
   */
  private markOpenEnds(): void {
    for (const el of this.host.querySelectorAll('[data-pkc-open-end]')) {
      el.removeAttribute('data-pkc-open-end');
    }
    for (const o of findOpenEnds(this.body)) {
      const i = this.blockIndexForLine(o.line);
      if (i === null) continue;
      const el = this.view.nodes[i]?.find((n): n is Element => n instanceof Element);
      if (el) el.setAttribute('data-pkc-open-end', o.kind);
    }
  }

  /**
   * 活性を畳む(描画は戻さない ── 呼び側がこの直後に全部当て直す)。
   * ⚠ **無言で閉じない**(user から見ると入力欄が消えるので、理由が要る)。
   */
  private closeQuietly(reason: string): void {
    const a = this.active;
    if (a === null) return;
    // ⚠ **先に活性を落とす**(理由は `restoreActive` と同じ ── 再入の防止)
    this.active = null;
    detachField(a);
    this.cb.notify?.(reason);
  }

  private blockIndexForLine(line: number): number | null {
    for (let i = 0; i < this.starts.length; i += 1) {
      if (this.starts[i]! < 0) continue;
      if (line >= this.starts[i]! && line <= this.ends[i]!) return i;
    }
    return null;
  }

  /**
   * その y 座標は「**本文の下の余白**」か。
   *
   * 🔑 判定を 1 か所に置く(呼び手は余白クリックの 1 か所だけ)。
   * ⚠ 塊が 1 つも無いとき(空のノート)は**必ず真** ── そこが唯一の入口なので、
   *   ここを塞ぐと 1 文字も打てなくなる(`live-editor.smoke.spec.ts` の入口が依存)。
   * ⚠ 最後の**非導出**塊の下端で切る ── 脚注の区切りのような導出物は原文の行を
   *   持たないので、そこを基準にすると「余白ではない所」を余白と読む。
   * ⚠ 座標が取れない環境(happy-dom は rect が全部 0)では**真**に倒す ── 空のノートの
   *   入口を落とすより、余白の判定が緩いほうが害が小さい(選択の事故は実機の話である)。
   */
  private belowLastBlock(clientY: number): boolean {
    let last: Element | null = null;
    for (let i = this.view.nodes.length - 1; i >= 0; i -= 1) {
      if (this.starts[i] !== undefined && this.starts[i]! < 0) continue;
      const el = this.unitElement(i);
      if (el !== null) {
        last = el;
        break;
      }
    }
    if (last === null) return true; // 塊が無い = 空のノート
    const bottom = last.getBoundingClientRect().bottom;
    if (bottom === 0) return true; // rect が取れない(unit 環境)
    return clientY > bottom;
  }

  /**
   * いま**字を選んでいる**か(= ドラッグの終わりの `click` か)。
   * 🔑 規則は `binder.ts` の表の升と**同じ 1 つ**(選択が潰れていて中身が空でない)。
   */
  private hasSelection(target: Node): boolean {
    const sel = target.ownerDocument?.getSelection() ?? null;
    return sel !== null && !sel.isCollapsed && sel.toString() !== '';
  }

  /** クリックされたノードから、それを含む塊の添字を引く。 */
  private blockIndexForNode(node: Node): number | null {
    let cur: Node | null = node;
    while (cur !== null && cur.parentNode !== this.host) cur = cur.parentNode;
    if (cur === null) return null;
    for (let i = 0; i < this.view.nodes.length; i += 1) {
      if (this.view.nodes[i]!.includes(cur)) return i;
    }
    return null;
  }

  /**
   * 🔴 **字を選んでいる最中は開かない**(#495。user 裁定 2026-08-27 の実害の側)。
   *
   * > (直前の指摘)「正直**見出し全体クリック判定はあまり良い挙動じゃない**と思う」
   *
   * ⚠ 直す前は**押し所が塊の幅いっぱい**で、しかも無条件に開いていた ──
   *   ドラッグの終わりにも `click` は飛ぶので、**字を選ぼうとしただけで
   *   選択がその瞬間に消えて編集に入る**。
   * 🔑 直し方は**この repo が既に持っている規則**を引く ── `binder.ts` の表の升は
   *   同じ罠を「**選択が潰れている(= ただ押した)ときだけ開く**」で解いており、
   *   ⚠ そのコメントは「**`row-swap.ts` が同じ罠を踏んでいる**」と**こちらを名指し
   *   していた**。規則を 2 本書かず、同じ形をここへ持ってくる(§7)。
   *
   * ## ⚠ **素のクリックを殺してはいけない**(2 稿目。user 目線レビュー A)
   *
   * 1 稿目は `if (!mod) return;` と書いて**素のクリックで一切開かない**ようにした。
   * ⚠ ところがこの面は**「編集」を押した後の面**であり、そこで塊を開く口を
   *   数え上げると **`Ctrl` を使わない道が 1 本も残らなかった**:
   *   塊の移動(いまは端で ↑↓ を 2 回。当時は `Alt+↓`)は
   *   **既に行が開いているときだけ**、
   *   「全文を編集」は**文書ごと生の markdown**、余白は**末尾に新しい行**。
   * 🔴 user 指示 2026-08-03「**マウスだけで完結し、キーボードは近道**」に対して、
   *   鍵が**近道ではなく唯一路**になっていた。
   * 🔑 #495 が直せと言っているのは「**押しただけで編集に化ける**」ことであって、
   *   「押しても開かないようにする」ことではない ── 選択ガードで実害だけが消える。
   *
   * ⚠ **`Alt` が一緒なら降りる** ── `Ctrl+Alt` は AltGr であり、`Alt` 単独は
   *   読む面の「追記の入り先」(`binder.ts`)である。
   * ⚠ **Ctrl(⌘)を押していれば選択があっても開く** ── そちらは「ここを編集する」
   *   という**はっきりした意思表示**なので、ガードで止めない。
   */
  private handleClick(ev: MouseEvent): void {
    if (ev.defaultPrevented || ev.button !== 0) return;
    /**
     * 🔴 **最初の描き直しが届く前のクリックでは、その場で開かない**(#2138 ④)。塊の表が空なので、どこを押しても「本文の下の余白」と読み、
     *   本文が在るのに**末尾に空の行を足して開いていた**(ワーカーが休んでいた後の編集の入り口で、実ブラウザで約 60〜110 ms の窓)。
     * 🔑 予約に回し、描けた本文が空のときだけ書き足す行を開く ── 空のノートを作ってすぐ押す入口(#1221)は今までどおり開く。
     */
    if (!this.painted) {
      if (this.pendingOpen === null) this.setPending({ kind: 'blank' });
      return;
    }
    // ⚠ Alt は読む面の「追記の入り先」── この面では受けない(二重に効かせない)
    if (ev.altKey) return;
    const mod = ev.metaKey || ev.ctrlKey;
    const target = ev.target;
    if (!(target instanceof Node)) return;
    // Shift は `mousedown` で処理済み(ここで二度やらない)
    if (ev.shiftKey) return;
    // 既に活性なら、その中のクリックは素通り(textarea 自身の操作)
    if (this.active?.slot.contains(target) === true) return;
    // ⚠ リンク・トグル・コピーボタンは奪わない(押せるものは押せたまま)
    if (target instanceof Element && target.closest(OWN_MEANING) !== null) return;
    const blockIndex = this.blockIndexForNode(target);
    if (blockIndex === null) {
      /**
       * 🔴 **本文の下の余白を押したら、末尾に書き足す**。
       *
       * ⚠ これが無いと**空のノートに 1 文字も打てない**(描画済み文書に押す所が
       * 無いので、行を開けない)── 実機の smoke を書いたときに気づいた。
       * ⚠ 確定の直後(`mousedown → blur → click`)には開かない ── その 1 クリックは
       * 「閉じるため」のものである。
       *
       * 🔴 **余白かどうかは「座標」で決める。DOM の同一性では決めない**
       * (2026-08-06。user 報告「編集しようとして選択すると勝手にスクロールして
       * フォーカスが外れる / スクロールが発生するくらい長くて複雑なものだけ」)。
       *
       * 直す前は `target === this.host` で判定していた。ところが **`click` の
       * target は mousedown と mouseup の共通祖先**なので、**塊を跨いでドラッグ選択
       * すると target が host 自身になる** ── 余白判定が真になり、`appendRow()` が
       * **文末**に空の入力欄を開いて `ta.focus()` が版面を文末まで引っぱっていた。
       * 実測(60 節・長文): `scrollTop` 1214 → **2457(+1243px)** / 開いた入力欄は
       * **空**(= 文末)/ **選択が消滅** / 焦点がその空欄へ移動。
       * ⚠ **文末が画面内に在る短い文書では 0px しか動かない** ── だから user の
       *   「長くて複雑なものだけ」と一致する。短い fixture では**永久に見えない**。
       * 🔑 座標で決めれば、跨ぐ選択は**何も起こさない**(選択が残る)。
       */
      if (this.belowLastBlock(ev.clientY) && !this.awaitingUpdate) this.appendRow();
      return;
    }
    /**
     * 🔴 **選んでいる最中は開かない**(#495。上の docstring)。
     * ⚠ 断り文は出さない ── 字を選んだ人は「断られた」つもりが無い。
     * ⚠ `toString()` まで見る ── 潰れていない選択でも**中身が空**のことがある。
     */
    if (!mod && this.hasSelection(target)) return;
    if (this.starts[blockIndex] === undefined || this.starts[blockIndex]! < 0) {
      // 導出物(脚注の区切りなど)── 原文の行が無いので開かない
      this.cb.notify?.('ここは自動で作られる部分なので、直接は編集できません');
      return;
    }
    this.activate(blockIndex, target, ev.clientX, ev.clientY);
  }

  /**
   * Shift+押下 = **範囲を広げる**(S6)。⚠ 既定を止めて焦点を入力欄に残す
   * ── 止めないと `blur` が走って「広げる元」が消える。
   */
  private handleDown(ev: MouseEvent): void {
    if (ev.button !== 0 || !ev.shiftKey) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (this.active === null) return; // 開いていないなら普通の範囲選択に任せる
    const target = ev.target;
    if (!(target instanceof Node)) return;
    if (this.active.slot.contains(target)) return; // 入力欄の中の Shift は選択
    const to = this.blockIndexForNode(target);
    if (to === null) return;
    ev.preventDefault();
    this.extendTo(to);
  }

  /**
   * 予約を果たす(描き直しの着弾後)。⚠ **先に読んでから消す** ── 中で呼ぶ
   * `activateLine` / `appendRow` は `open()` 経由でもう一度消しに来る(無害)。
   */
  /**
   * 🔴 **予約を置く / 捨てる唯一の口**(#582)。置き換えられる・捨てられる予約が開き直しの依頼(`restore`)を運んでいたら、
   * 依頼元が**永久に待たない**ように `done(false)` を返す(ここを通らない捨て方をすると、命令が黙って何も起きない)。
   * ⚠ 果たす側(`openPending`)は予約を**取り出す**のであって捨てないので、直に `null` を書く。
   */
  private setPending(next: PendingOpen | null): void {
    const old = this.pendingOpen;
    this.pendingOpen = next;
    if (old !== null && old.kind === 'line' && old.restore !== undefined) old.restore.done(false);
  }

  private openPending(): void {
    const p = this.pendingOpen;
    if (p === null) return;
    this.pendingOpen = null;
    if (p.kind === 'append') {
      this.appendRow();
      return;
    }
    if (p.kind === 'all') {
      this.activateAll();
      return;
    }
    if (p.kind === 'first') {
      this.openFirst();
      return;
    }
    if (p.kind === 'blank') {
      if (this.view.blocks.length === 0) this.appendRow();
      return;
    }
    if (p.kind === 'insert') {
      this.openInsert(p.line);
      return;
    }
    const idx = this.blockIndexForLine(p.line);
    if (p.exact === true && idx !== null) {
      // 🔴 Enter で作ったリスト項目 / 段落(PR-05)── 塊の中のその行の項目を狙う(塊ごと開かない)
      const el = this.subElementAtLine(idx, p.line);
      this.activate(idx, el ?? this.unitElement(idx) ?? this.host, 0, 0, p.caret);
      return;
    }
    // ⚠ 控えた caret へ戻す開き直し(#582)は原文の欄で開く(戻す先の位置は原文の字の位置)
    this.suppressRich = p.restore !== undefined;
    // 予約した行の持ち主が消えた(確定で塊が合体した等)── それ以上は追わない
    let opened = idx !== null && this.activateLine(idx, p.caret);
    if (p.restore !== undefined) {
      /**
       * 🔴 **控えた行が塊の一部(箇条書きの項目 / 表の行)だったとき**。塊ごと開いて原文が合わなければ、
       * 同じ行から始まる項目 / 行を探して開き直す(`resolveSubUnit` の逆引き ── 同じ型の範囲の中で何番目か)。
       */
      if (opened && idx !== null && this.active !== null && this.active.source !== p.restore.source) {
        // ⚠ 先に畳む ── 畳むと塊は作り直されるので、要素は畳んだ後に引く(前に引くと外れた要素を掴む)
        this.restoreActive();
        const el = this.subElementAtLine(idx, p.line);
        opened = el !== null && this.activate(idx, el, 0, 0, 'start');
      }
      this.finishRestore(opened, p.restore);
    }
    this.suppressRich = false;
  }

  /** その塊の中で、`line` から始まる表の行 / 箇条書きの項目の要素(無ければ null)。 */
  private subElementAtLine(blockIndex: number, line: number): Element | null {
    const root = this.unitElement(blockIndex);
    const bs = this.starts[blockIndex];
    const be = this.ends[blockIndex];
    if (root === null || bs === undefined || be === undefined) return null;
    for (const u of SUB_UNITS) {
      const within = this.ranges.filter((r) => r.type === u.type && r.start >= bs && r.end <= be);
      const k = within.findIndex((r) => r.start === line);
      if (k < 0) continue;
      const el = root.querySelectorAll(u.selector)[k];
      if (el !== undefined) return el;
    }
    return null;
  }

  /** 開き直した行が控えと同じ原文なら caret を戻す。違えば**書かずに閉じる**(別の行の先頭へ入れない)。 */
  private finishRestore(opened: boolean, r: RowRestore): void {
    const a = this.active;
    if (!opened || a === null || a.source !== r.source) {
      // ⚠ 確定ではなく畳むだけ(開いた行は触っていない)
      if (opened && a !== null) this.restoreActive();
      r.done(false);
      return;
    }
    a.textarea.setSelectionRange(r.start, r.end);
    r.done(true);
  }

  /**
   * 🔴 **控えた行を、caret ごと開き直す**(#582)。
   * ⚠ 行数が変わる確定の直後(座標が古い窓)は開かずに予約へ回す ── 着弾後に `openPending` が果たす(`openAt` と同じ仕組み)。
   */
  reopenAt(line: number, restore: RowRestore): void {
    this.setPending({ kind: 'line', line, caret: 'start', restore });
    if (this.painted && this.staleAfter === null && this.active === null) this.openPending();
  }

  /**
   * 🔴 **開いた瞬間に、その行の塊を活性にする**(#395 段③)。
   *
   * > user の物語: 読んでいる本文の「この行」を直したい。
   *
   * ⚠ **すぐには開かない** ── 呼ばれる時点ではまだ分割が組まれていない
   *   (`update` が来ていない)。既にある予約の仕組みに載せて、**最初の描き直しで
   *   果たす**(`openPending`)。⚠ 行の持ち主が居なければ何も起きない
   *   ── そこは正しい(当てずっぽうで別の塊を開かない)。
   * @param line 原文の行(0 始まり・**frontmatter を外した側**の座標)
   */
  openAt(line: number): void {
    this.setPending({ kind: 'line', line, caret: 'end' });
  }

  /**
   * 🔴 **本文の最初の行を開く**(#1221。題名で `Enter` を押したとき)。
   *
   * > user の物語: 新しいノートの題名を打ち終えた ── そのまま本文を書き始めたい。
   *
   * - 本文が在れば**最初の行の先頭**に caret を置いて開く(原文を持つ塊だけ数える ──
   *   脚注の区切りのような導出物は行を持たない)
   * - 本文が空なら**末尾に足す行**(`appendRow`)── 空のノートの唯一の入口と同じ口
   * ⚠ **最初の描き直しの前は開けない**(塊の表がまだ空で、本文が在るのに「空」と読む)
   *   ── 予約に回し、着弾後に果たす(`openAt` と同じ仕組み)。
   * @returns 開いた / 予約した なら true
   */
  openFirst(): boolean {
    if (!this.painted) {
      this.setPending({ kind: 'first' });
      return true;
    }
    for (let i = 0; i < this.starts.length; i += 1) {
      if (this.starts[i]! >= 0) return this.activateLine(i, 'start');
    }
    return this.appendRow();
  }

  /** 添字の塊を、caret を端に置いて開く(矢印キーと予約の共通口)。 */
  private activateLine(blockIndex: number, caretAt: 'start' | 'end'): boolean {
    return this.activate(blockIndex, this.unitElement(blockIndex) ?? this.host, 0, 0, caretAt);
  }

  /**
   * 活性化。**最小の刻印要素**(表の行 / 箇条書きの項目 / それ以外は塊)を狙う。
   * @param caretAt 座標の無い開き方(矢印キー / 予約)の caret。`'end'` だけが
   *   意味を持つ ── `'start'` は座標なしの `caretOffset` と同じ 0 に落ちる。
   */
  activate(
    blockIndex: number,
    target: Node,
    clientX = 0,
    clientY = 0,
    caretAt?: 'start' | 'end',
  ): boolean {
    if (this.active !== null && !this.commitActive()) return false;
    const blockStart = this.starts[blockIndex];
    const blockEnd = this.ends[blockIndex];
    if (blockStart === undefined || blockEnd === undefined || blockStart < 0) return false;
    if (this.staleAfter !== null) {
      /**
       * 🔴 座標が古い窓(行数が変わる確定の直後)── **開かずに予約する**。
       * 直す前は古い座標のまま開いていた: 着弾が先なら `closeQuietly` が閉じて
       * 「外から本文が変わった」という**嘘の理由**が出るだけだが、確定が先なら
       * **古い行番号の splice が無関係な行を潰す**。編集の後ろの塊は `delta` だけ
       * ずれている(前の塊はずれない)ので、写像してから積む。
       */
      const line =
        blockStart + (blockStart > this.staleAfter.end ? this.staleAfter.delta : 0);
      this.setPending({ kind: 'line', line, caret: caretAt ?? 'start' });
      return true;
    }

    const sub = this.resolveSubUnit(blockIndex, blockStart, blockEnd, target);
    const startLine = sub?.start ?? blockStart;
    /**
     * 🔑 **末尾の空行は編集範囲に入れない**(2026-08-05 に実測でつかんだ)。
     * 箇条書きや引用の token 範囲は**後ろの空行まで含む**(`bullet_list_open` の
     * map が [9, 12) など)ので、そのままだと入力欄に空行がぶら下がって見え、
     * user が消すと**塊の切れ目が消えて後続と合体する**。
     * ⚠ 縮めるのは**編集範囲だけ** ── 分割表(`ends`)は触らない(全域性の検証と
     * 開放終端の持ち主判定がそこに乗っている)。
     */
    const endLine = shrinkTrailingBlank(this.body, startLine, sub?.end ?? blockEnd);
    const { source, crs } = lineSlice(this.body, startLine, endLine);
    /**
     * 🔑 **列は差し替える前に測る**(2026-08-05 に外した)── `applyBlocks` を
     * 通した後の要素は DOM から外れていて、座標から caret が引けない。
     */
    const caret =
      caretAt === 'end'
        ? source.length
        : this.caretOffset(sub?.element ?? this.unitElement(blockIndex), source, clientX, clientY);

    const withSlot = [...this.view.blocks];
    /**
     * 🔴 **下位要素を絞ったなら、差し替えるのも下位要素だけ**(#423)。
     * ⚠ 塊ごと差し替えると、表 / 箇条書きの**残りが画面から消える** ──
     *   user 報告「複数行のブロックが1行しか表示されない / 表とかで起きてる」。
     * ⚠ 組めなかったときは塊ごとへ落ちる(安全側 ── 欄がどこにも居ない形を作らない)。
     */
    const subHtml =
      sub === null ? null : blockWithSubSlot(this.view.blocks[blockIndex] ?? '', sub.selector, sub.k);
    withSlot[blockIndex] = subHtml ?? SLOT_HTML;
    return this.open({
      blockIndex,
      blockCount: 1,
      startLine,
      endLine,
      source,
      crs,
      originalHtml: this.view.blocks[blockIndex] ?? '',
      withSlot,
      caret,
      prose: this.proseSpan(blockIndex, blockIndex),
      sub: subHtml === null || sub === null ? null : { selector: sub.selector, k: sub.k },
      rich: true,
    });
  }

  /**
   * 🔴 **末尾に新しい行を開く**(空のノート / 余白を押して書き足す)。
   *
   * ⚠ **差し替えではなく挿入**なので、範囲は `[行数, 行数 - 1]`(空区間)にする
   * ── `commit` の継ぎ足し規則(`slice(0,start) + text + slice(end+1)`)が
   * そのまま「末尾に足す」になる。規則を 2 つ書かない。
   * ⚠ ただし**本文が空白だけ**のときは範囲を全体にする(先頭に空行を作らない)。
   */
  appendRow(whole = false): boolean {
    if (this.active !== null && !this.commitActive()) return false;
    if (this.staleAfter !== null) {
      // 🔴 座標が古い窓 ── 古い body で末尾を数えない(着弾後に開く。`activate` と同じ)
      this.setPending({ kind: 'append' });
      return true;
    }
    const lines = this.body.split('\n');
    const blank = this.body.trim() === '';
    const startLine = blank ? 0 : lines.length;
    const endLine = lines.length - 1;
    // 末尾に SLOT を 1 つ足す(戻すときは `originalHtml: ''` = 消える)
    return this.open({
      blockIndex: this.view.blocks.length,
      blockCount: 1,
      startLine,
      endLine,
      source: '',
      crs: [],
      originalHtml: '',
      withSlot: [...this.view.blocks, SLOT_HTML],
      // ⚠ 「全文を編集」から来たときは原文の欄で開き、本文の全部の印を付ける(書式バーの全文の道具が効く)
      rich: !whole,
      whole: whole && this.view.blocks.length === 0,
      caret: 0,
      /**
       * 🔴 **末尾に足す行は「直前の塊」に揃える**(2026-08-08 の 2 巡目レビュー)。
       *
       * 置き換える塊が無いので、一度は「掛けない側へ倒す」と書いたが、それだと
       * **余白を押して書き始めた瞬間だけ全幅**になり、確定した途端に段落として
       * 42rem へ組み直される ── 打っている間と確定後で折り返しが変わる。
       * 余白クリックと最終行の ↓ は**散文の続きを書く一番普通の導線**なので、
       * 直前の塊に合わせるのが「同じ紙の上で 1 行だけ生になる」と釣り合う。
       * ⚠ 空のノート(塊 0 件)は散文として開く ── 最初に書くのはほぼ散文である。
       */
      prose:
        this.view.blocks.length === 0
          ? true
          : this.proseSpan(this.view.blocks.length - 1, this.view.blocks.length - 1),
    });
  }

  /**
   * 🔴 **全文を 1 つの入力欄にする**(S6。`Ctrl+A`)。
   *
   * これが入ると **今日の 2 列の編集画面が 1 面の縮退形になる** ── 「行ごとに
   * 編集する画面」と「全文を編集する画面」が別物ではなく、同じ機構の両端になる
   * (設計 §6 S6)。長い本文を丸ごと直したいときの逃げ道でもある。
   *
   * ⚠ 範囲は**本文の全部**(先頭の空行も含む)── 「全選択」の意味を曲げない。
   */
  /** 最後に開いていた行(本文の行番号。まだ 1 度も開いていなければ `null`)── 欄の無いときの「表をグラフにする」が引く。 */
  lastTouchedLine(): number | null {
    return this.active !== null ? this.active.startLine : this.lastLine;
  }

  activateAll(): boolean {
    /**
     * 🔴 **変換中に押されたら、確定を待ってから開く**(#2138 ③)── 直す前は `commitActive()` が変換中を理由に断り、
     *   `false` を返して**何も起きなかった**(押しても開かない)。予約に回し、変換が終わって確定したら開く(`endComposition`)。
     */
    if (this.active !== null && this.active.composing) {
      this.active.pendingCommit = true;
      this.setPending({ kind: 'all' });
      return true;
    }
    if (this.active !== null && !this.commitActive()) return false;
    /**
     * 🔴 座標が古い窓では**開かずに予約する**(`activate` / `appendRow` と同じ)。
     * ⚠ 2026-08-08 の 2 巡目レビューで見つけた **データ破壊**の口である ──
     * ここだけ守りが無く、`openSpan` が**進んでいない古い `this.body`** を読んでいた。
     * 実測(再現 test): `A\n\nB\n\nC` の `A` を `A1\nA2` に打ち替えて確定した直後に
     * これを撃つと、入力欄には**打つ前の姿**が出る。そこで 1 文字足して確定すると
     * `cb.commit(0, 4, …)` が新しい本文へ**古い行番号で**当たり、
     * `A\n\nB\n\nCX\nC` ── **打ち替えが消え、末尾行が複製される**。無言で起きる。
     * ⚠ 「片側を直したら対称の反対側を疑う」── 3 つの入口のうち 2 つだけ直っていた。
     */
    if (this.staleAfter !== null) {
      this.setPending({ kind: 'all' });
      return true;
    }
    /**
     * 🔴 **確定の着弾待ち(`awaitingUpdate`)の間も、開かずに予約する**(#2174「全文を編集」の再発)。
     * ⚠ 実マウスでは `mousedown → blur(= 編集中の塊を確定)→ click(ここ)` の順なので、押した瞬間はほぼ必ずこの窓にいる。
     *   行数の変わらない確定は `this.body` だけ先に進める(楽観反映)が、**塊の表(`starts` / `ends` / `view`)は古い分割のまま**。
     *   そこで開くと、確定で塊の数が変わったとき(段落の 1 行を空にして 2 つに割る・`---` にする等)に
     *   着弾の描き直しが新しい分割で組み直し、**全文の欄の下に最後の段落が二重に残った**(実ブラウザで再現 ── live-editor smoke)。
     *   本文の写しが外とずれる経路(state 側の書き戻し等)では、着弾の「外から本文が変わった」ガードが**開いたばかりの欄を閉じる**。
     * 🔑 予約に回し、着弾後の新しい本文・新しい分割で開く(`staleAfter` / `!painted` と同じ口)。押した直後からボタンは「開いています…」。
     * ⚠ 着弾しないまま止まる経路(描き直しの失敗)は `renderFailed()` が予約を外す ── ボタンが「開いています…」で固まらない。
     */
    if (this.awaitingUpdate) {
      this.setPending({ kind: 'all' });
      return true;
    }
    /**
     * 🔴 **最初の描き直しが届く前に押されたら、予約して着弾後に開く**(#2159 §2「2 回押しても開かず、3 回目で開いた」)。
     * ⚠ 直す前は、塊の表がまだ空(`painted` が偽)なのを「空のノート」と読んで**末尾に足す空の行**を開いていた ──
     *   その間の編集の面は隠れている(持ち越した読む面を見せている ── `detail.ts` の `peekHeld`)ので何も見えず、
     *   続いて届いた描き直しが「外から本文が変わった」としてその空の行を閉じた(= 押しても何も起きない)。
     *   本文を描くワーカーが冷えている最初の 1 回(起動直後・しばらく触らなかった後)ほど、この窓が長い。
     */
    if (!this.painted) {
      this.setPending({ kind: 'all' });
      return true;
    }
    /**
     * 🔴 **空のノートでも「全文を編集」の欄で開く**(#2138 ③)── 直す前は末尾に足す行(`appendRow`)を開いていたので、
     *   空のノートで押しても**見た目が 1 つも変わらず**(リッチ編集ではセルのまま)、「押しても開かない」に見えた。
     */
    if (this.view.blocks.length === 0) return this.appendRow(true);
    const lines = this.body.split('\n');
    return this.openSpan(0, this.view.blocks.length - 1, 0, shrinkTrailingBlank(this.body, 0, lines.length - 1));
  }

  /**
   * 🔴 **範囲差し替え**(S6。Shift+クリック)。クリックした塊まで広げる。
   *
   * ⚠ **打ち替えた後は広げない** ── 広げるには一度確定する必要があり、確定の
   * 結果の描き直しは**非同期で届く**ので、その前に広げると古い行番号で範囲を
   * 作ってしまう(S5 で `awaitingUpdate` を置いたのと同じ罠)。
   * 打ち替えてあるときは確定だけして、理由を出す。
   */
  extendTo(blockIndex: number): boolean {
    const a = this.active;
    if (a === null) return false;
    if (typedOf(a) !== a.source) {
      this.commitActive();
      this.cb.notify?.('確定しました。もう一度 Shift+クリックで範囲を選べます');
      return false;
    }
    const from = Math.min(a.blockIndex, blockIndex);
    const to = Math.max(a.blockIndex + a.blockCount - 1, blockIndex);
    // 打ち替えていないので、そのまま閉じて広げ直せる(本文は動いていない)
    this.restoreActive();
    return this.openSpan(from, to);
  }

  /**
   * 塊 `[from, to]` を 1 つの入力欄にする。
   * ⚠ 行の範囲は**範囲内の塊が持つ実際の行**から出す(導出物 = -1 は数えない)。
   */
  private openSpan(from: number, to: number, forceStart?: number, forceEnd?: number): boolean {
    // ⚠ 空の範囲は開かない ── 通すと `blockCount: 0` の活性ができ、次の描き直しで
    //    SLOT が 1 つずつ増える(2026-08-05 の変異試験で露見した抜け)
    if (to < from) return false;
    let startLine = forceStart ?? Number.POSITIVE_INFINITY;
    let endLine = forceEnd ?? -1;
    if (forceStart === undefined || forceEnd === undefined) {
      for (let i = from; i <= to; i += 1) {
        const s = this.starts[i];
        const e = this.ends[i];
        if (s === undefined || s < 0 || e === undefined) continue;
        if (forceStart === undefined && s < startLine) startLine = s;
        if (forceEnd === undefined && e > endLine) endLine = e;
      }
    }
    if (!Number.isFinite(startLine) || endLine < startLine) return false;
    const end = shrinkTrailingBlank(this.body, startLine, endLine);
    const { source, crs } = lineSlice(this.body, startLine, end);
    const withSlot = [...this.view.blocks];
    const replaced = withSlot.splice(from, to - from + 1, SLOT_HTML);
    return this.open({
      blockIndex: from,
      blockCount: to - from + 1,
      startLine,
      endLine: end,
      source,
      crs,
      // ⚠ 戻すときは**まとめて 1 つの文字列**で置く(`applyBlocks` が再分割する)
      originalHtml: replaced.join(''),
      withSlot,
      caret: 0,
      prose: this.proseSpan(from, to),
    });
  }

  /**
   * 🔴 **スロットの幅は「置き換えた塊が持っていた上限」に揃える**(2026-08-08)。
   *
   * 読み幅(紙面フォーマット)は**散文だけ**に掛かる allow-list である。
   * スロットを一律に散文の幅にすると、**表を押した瞬間に編集欄が縮む**
   * ── 実測(1600px の窓): 表 1036px → 編集欄 **672px**、`| 第 1 列 | …` の
   * 106 字が 2 行に折り返した。逆に一律で外すと、段落を押した行だけ全幅へ跳ねる。
   *
   * 🔑 **CSS の allow-list を JS に写さない** ── allow-list の規則が自分で立てる印
   *    (`--pkc-prose-block: 1`)を読む。判定の正本は `app.css` の 1 か所のまま。
   * 🔴 **`max-width` の有無で代用してはいけない**(2026-08-08 の 2 巡目レビューで
   *    実証)── 読み幅と無関係な `max-width` が在る(`[data-pkc-mermaid-src]` の
   *    `100%`)ので、「上限が在るか」で見ると**図を押した編集欄まで散文の幅に縮む**。
   *    表とコードでだけ直って図で残る、という取りこぼしを実際にやった。
   *    ⚠ **代替物で満たせる条件をガードにしない**(CLAUDE.md の反復する型)。
   * ⚠ 範囲(S6 の `Ctrl+A` / Shift+クリック)は**1 つでも全幅の塊が居れば外す**
   *    ── allow-list が「掛からない側へ倒れる」のと同じ安全な向き。
   * ⚠ **測るのは差し替える前**(`applyBlocks` を通した後の要素は DOM の外)。
   * ⚠ 印は**塊の要素そのもの**でだけ見る ── カスタムプロパティは下へ継承するので、
   *    子孫で読むと散文の中の表まで「散文」になる。
   */
  private proseSpan(from: number, to: number): boolean {
    let seen = false;
    for (let i = from; i <= to; i += 1) {
      const el = this.view.nodes[i]?.find((n): n is Element => n instanceof Element);
      if (el === undefined) continue;
      seen = true;
      if (getComputedStyle(el).getPropertyValue('--pkc-prose-block').trim() !== '1') return false;
    }
    /**
     * ⚠ **`seen === false`(要素を 1 つも持たない塊)には、どの test も到達しない**
     * ── 2026-08-08 に `throw` を置いて確かめた(全 2519 件で 1 度も発火せず)。
     * 塊は必ず要素から始まる HTML を parse して作るので、実際には起きない。
     * だから `return true` へ書き換える変異は**構造上殺せない**。
     * 🔑 それでも `seen` を残すのは、起きたときに**掛けない側へ倒れる**ため
     *   (allow-list と同じ安全な向き)。**守られていない枝だと自覚して使う**。
     */
    return seen;
  }

  /** 差し替え / 挿入の共通部分(入力欄を出して契約を張る)。 */
  private open(o: {
    blockIndex: number;
    blockCount: number;
    startLine: number;
    endLine: number;
    source: string;
    crs: readonly boolean[];
    originalHtml: string;
    withSlot: readonly string[];
    caret: number;
    /** 置き換えた塊に読み幅の上限が在ったか(`proseSpan`)。 */
    prose: boolean;
    /** 塊の中の何番目を開いているか(#423)。`null` = 塊ごと。 */
    sub?: { selector: string; k: number } | null;
    /**
     * 🔴 リッチ編集で開いてよい開き方か(1 つの塊 / 項目 / 書き足す行。PR-05)。
     * ⚠ 範囲(Shift+クリック)・全文の編集は原文を見たいので立てない。
     */
    rich?: boolean;
    /** 本文の全部を開いているか(空のノートの「全文を編集」── 塊の数では数えられない)。 */
    whole?: boolean;
  }): boolean {
    // 実際に開けたなら予約は用済み(古い予約が後から焦点を奪わないように)。⚠ 待たせている依頼が在れば断りを返す
    this.setPending(null);
    // 🔴 開く範囲が本文の全部か(「全文を編集」/ 1 塊だけの本文)。書式の帯の「番号を振り直す」などが効くかの判定に使う
    //   (台帳 #1852 I2)。⚠ applyBlocks が view を差し替える前に数える
    const wholeNote = o.whole === true || (o.sub == null && o.blockIndex === 0 && o.blockCount === this.view.blocks.length);
    const r = applyBlocks(this.host, o.withSlot.join(''), this.view, [o.blockIndex]);
    this.view = r.view;
    if (r.inserted.length > 0) this.cb.onInserted(r.inserted);
    const slot = this.host.querySelector<HTMLElement>('[data-pkc-row-slot]');
    if (slot === null) return false;
    if (o.prose) slot.setAttribute(PROSE_ROW_ATTR, '');

    const ta = document.createElement('textarea');
    ta.setAttribute('data-pkc-field', 'row-source'); // ⚠ 字は ROW_SOURCE_FIELD と同じ(読み上げの検査が字面で探す)
    // 🔑 開き直す先の行(#582)。⚠ 描き直しで塊の添字は変わるので、行番号を欄が運ぶ
    ta.setAttribute('data-pkc-row-line', String(o.startLine));
    if (wholeNote) ta.setAttribute(ROW_WHOLE_ATTR, '1');
    // ⚠ 読み上げから見て無名にしない(2026-08-19 の全数監査)── 1 面編集は
    //    「いま開いている行」を編むので、本文全体と**別の名前**にする
    ta.setAttribute('aria-label', 'この行の原文');
    ta.value = o.source;
    ROW_ABOVE.set(ta, () => {
      const above = this.body.split('\n').slice(0, o.startLine);
      return above.length === 0 ? '' : `${above.join('\n')}\n`;
    });
    ROW_BODY.set(ta, () => {
      // ⚠ 確定(`commitActive`)と同じ継ぎ足し ── 改行コードも元に戻す
      const typed = normalizeEol(ta.value);
      // ⚠ 打っていなければ `null`(着地前レビュー ⚠2)── 自前の写し(`this.body`)は state より古いことがあり、
      //   返すと他の経路(章の欄など)で変わった本文を控えから消してしまう。控える側は state の本文を使う
      if (typed === o.source) return null;
      const text = restoreEol(typed, o.crs, this.body.split('\n').length - 1 === o.endLine);
      return spliceLines(this.body, o.startLine, o.endLine, text);
    });

    this.active = {
      blockIndex: o.blockIndex,
      blockCount: o.blockCount,
      startLine: o.startLine,
      endLine: o.endLine,
      source: o.source,
      crs: o.crs,
      originalHtml: o.originalHtml,
      slot,
      prose: o.prose,
      sub: o.sub ?? null,
      textarea: ta,
      composing: false,
      pendingCommit: false,
      held: null,
      rich: null,
      richOpened: false,
      richAllowed: o.rich === true,
    };
    const active = this.active;
    /**
     * 🔴 **安全なブロックならリッチ編集のセルで開く**(設定「編集の仕方」= リッチ編集。PR-05 / PR-06)。
     * ⚠ 判定は `RichCell.create` の 1 本(形 + 本物の描き手での往復が原文と 1 バイトも違わない)。
     *   通らなければ今までどおり原文の `<textarea>`(意図しない記法の破壊を 0 にする)。
     */
    const rich =
      o.rich === true && !this.suppressRich && this.cb.richEnabled?.() === true
        ? RichCell.create(document, o.source, this.richHooks())
        : null;
    if (rich !== null) {
      slot.append(rich.wrap);
      this.mountRich(active, rich);
      rich.focus(o.caret);
      return true;
    }
    slot.append(ta);
    this.wire(ta);
    this.syncCodeBar(active);
    this.syncRichBack(active);
    // ⚠ 高さは `syncActiveBox` が 1 か所で決める(上限つき ── S6 の全文差し替えで
    //    5000 行の箱を作らない)。ここで別に代入しない
    this.syncActiveBox();
    ta.focus();
    ta.setSelectionRange(o.caret, o.caret);
    return true;
  }

  /** リッチのセルを活性に載せる(DOM へ入れるのは呼び側)。控え(`ROW_BODY`)も張る。 */
  private mountRich(active: Active, rich: RichCell): void {
    active.rich = rich;
    active.richOpened = true;
    ROW_BODY.set(rich.wrap, () => {
      // ⚠ 変換中は綴り直さない(DOM を読むだけでも、契約どおり封印の間は触らない)
      if (active.composing || active.rich === null) return null;
      const typed = active.rich.currentSource();
      if (typed === active.source) return null;
      const text = restoreEol(typed, active.crs, this.body.split('\n').length - 1 === active.endLine);
      return spliceLines(this.body, active.startLine, active.endLine, this.padInsertion(active, text));
    });
  }

  /**
   * 🔴 **原文の欄の隣に「リッチ」ボタンを出す / 外す**(PR-06。片道を作らない)。
   * 出すのは「リッチ編集を使う設定で、1 つのブロックを開いている」ときだけ。
   */
  private syncRichBack(a: Active): void {
    // 🔴 戻せないブロック(コード・表・数式 …)には出さない ── 押しても断られるボタンを置かない。
    //   ⚠ 空の欄は「字を入れたら戻せる」ので出す(判定は `RichCell.create` の 1 本)
    const text = normalizeEol(a.textarea.value);
    const convertible = text.trim() === '' || RichCell.create(document, text, this.richHooks()) !== null;
    const want = a.rich === null && a.richAllowed && this.cb.richEnabled?.() === true && convertible;
    const cur = a.slot.querySelector<HTMLElement>(`[${RICH_BACK_BUTTON_ATTR}]`);
    if (!want) {
      cur?.remove();
      return;
    }
    if (cur !== null) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute(RICH_BACK_BUTTON_ATTR, '');
    btn.textContent = 'リッチ';
    btn.title = 'このブロックを記号を隠したリッチ編集に戻す(Alt+M)';
    // ⚠ 押しても焦点を奪わない(奪うと欄の blur が確定して閉じ、戻す相手が消える)
    btn.addEventListener('mousedown', (ev) => ev.preventDefault());
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      this.sourceToRich();
    });
    a.slot.append(btn);
  }

  /**
   * 🔴 **コードブロックの原文の欄の上に、小さな帯を出す**(言語の選択・「下に段落を追加」)。
   * 出すのは開いた原文の 1 行目が囲みコードの開きのときだけ。字の組み替えは `code-fence-edit.ts` の 1 本。
   * ⚠ 帯を押しても欄の blur で確定して閉じない(`ta` の blur が帯への移りを見逃す。`blur` 側の門)。
   */
  private syncCodeBar(a: Active): void {
    a.slot.querySelector(`[${CODE_BAR_ATTR}]`)?.remove();
    const ta = a.textarea;
    if (a.rich !== null || codeFenceLang(normalizeEol(ta.value)) === null) return;
    const bar = document.createElement('div');
    bar.setAttribute(CODE_BAR_ATTR, '');
    const label = document.createElement('label');
    label.textContent = '言語';
    const sel = document.createElement('select');
    sel.setAttribute(CODE_LANG_ATTR, '');
    sel.setAttribute('aria-label', 'コードの言語');
    const fill = (): void => {
      const cur = codeFenceLang(normalizeEol(ta.value)) ?? '';
      const choices = CODE_LANG_CHOICES.includes(cur) ? CODE_LANG_CHOICES : [...CODE_LANG_CHOICES, cur];
      sel.textContent = '';
      for (const c of choices) {
        const o = document.createElement('option');
        o.value = c;
        o.textContent = c === '' ? 'なし' : c;
        sel.append(o);
      }
      sel.value = cur;
    };
    fill();
    sel.addEventListener('change', () => {
      const next = setCodeFenceLang(normalizeEol(ta.value), sel.value);
      if (next === null) return;
      const caret = ta.selectionStart;
      ta.value = next;
      ta.setSelectionRange(Math.min(caret, next.length), Math.min(caret, next.length));
      this.syncActiveBox();
      fill();
      ta.focus();
    });
    // 欄の中で開きの行を直したら、選択も追う
    ta.addEventListener('input', () => {
      if (sel.isConnected && codeFenceLang(normalizeEol(ta.value)) !== null) fill();
    });
    sel.addEventListener('blur', () => {
      // ⚠ 欄へ戻る・窓を離れただけのときは確定しない(欄の blur と同じ見方)
      if (this.active?.textarea !== ta || ta.ownerDocument.activeElement === ta) return;
      if (!ta.ownerDocument.hasFocus()) return;
      const to = ta.ownerDocument.activeElement;
      if (to instanceof Element && to.closest(`[${CODE_BAR_ATTR}]`) !== null) return;
      this.commitActive();
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.setAttribute(CODE_ADD_BELOW_ATTR, '');
    add.textContent = '下に段落を追加';
    add.title = 'コードブロックを出て、下に新しい段落を作ります(Ctrl+Enter)';
    // ⚠ 押しても焦点を奪わない(奪うと欄の blur が確定して閉じる)
    add.addEventListener('mousedown', (ev) => ev.preventDefault());
    add.addEventListener('click', (ev) => {
      ev.preventDefault();
      this.exitCodeBlockBelow();
    });
    bar.append(label, sel, add);
    a.slot.insertBefore(bar, ta);
  }

  /**
   * 🔴 **コードブロックを出て、直下に空の段落を開く**(「下に段落を追加」/ コードの欄の `Ctrl+Enter`)。
   * 閉じていない囲みは閉じてから確定する(次の段落が囲みの中に入らない)。最後のブロックでも `appendRow` に行く。
   */
  private exitCodeBlockBelow(): void {
    const a = this.active;
    if (a === null || a.rich !== null || a.composing) return;
    const typed = normalizeEol(a.textarea.value);
    if (codeFenceLang(typed) === null) return;
    const text = closeCodeFence(typed);
    const after = a.startLine + text.split('\n').length;
    this.boundaryStep = NO_BOUNDARY_STEP;
    if (this.commitActive(false, text)) this.queueOpen({ kind: 'insert', line: after });
  }

  /** 欄を差し替えている最中(外した欄の blur を確定に数えない)。 */
  private switchingField = false;
  /** 契約を張った欄(リッチ ⇔ 原文を往復しても二重に張らない)。 */
  private readonly wiredFields = new WeakSet<HTMLTextAreaElement>();

  /**
   * 🔴 **原文の `<textarea>` → リッチのセル**(`Alt+M` / 「リッチ」ボタン。PR-06)。
   * 打った内容と caret を持って行く。⚠ 表せない記法を含むなら理由を出して原文のまま(壊さない)。
   * ⚠ 変換中は切り替えない。
   */
  sourceToRich(): boolean {
    const a = this.active;
    if (a === null || a.rich !== null || a.composing) return false;
    if (this.cb.richEnabled?.() !== true) return false;
    if (!a.richAllowed) {
      this.cb.notify?.('リッチ編集は、1 つのブロックを開いているときだけ使えます');
      return false;
    }
    const ta = a.textarea;
    const text = normalizeEol(ta.value);
    const caret = ta.selectionStart;
    const rich = RichCell.create(document, text, this.richHooks());
    if (rich === null) {
      this.cb.notify?.(
        text.trim() === ''
          ? 'リッチ編集に戻すには、ブロックに字を入れてください'
          : 'このブロックは表・コード・HTML などリッチ編集で表せない記法を含むため、原文のまま編集します',
      );
      return false;
    }
    this.switchingField = true;
    try {
      a.slot.querySelector(`[${RICH_BACK_BUTTON_ATTR}]`)?.remove();
      a.slot.querySelector(`[${CODE_BAR_ATTR}]`)?.remove();
      ta.replaceWith(rich.wrap);
    } finally {
      this.switchingField = false;
    }
    this.mountRich(a, rich);
    rich.focus(Math.min(caret, text.length));
    return true;
  }

  /** リッチ編集のセルに渡す口(確定・封印・切替の規則はこの class の 1 か所)。 */
  private richHooks(): RichCellHooks {
    return {
      compositionStart: () => {
        if (this.active) this.active.composing = true;
      },
      compositionEnd: () => this.endComposition(),
      isComposing: () => this.active?.composing === true,
      commit: (save) => {
        this.boundaryStep = NO_BOUNDARY_STEP;
        if (this.commitActive() && save) this.cb.saveNote?.();
      },
      enter: (split) => this.richEnter(split),
      toSource: (text, start, end, paste) => this.richToSource(text, start, end, paste),
      boundary: (dir, atEdge) => {
        const r = stepAtBoundary(this.boundaryStep, dir, atEdge);
        this.boundaryStep = r.state;
        if (r.move) this.moveToAdjacentBlock(dir === 'down');
      },
      unseal: () => {
        if (this.active) this.active.composing = false;
      },
      notify: (m) => this.cb.notify?.(m),
      moveBlock: (dir) => this.richMoveBlock(dir),
      keymap: this.keymap,
    };
  }

  /**
   * 🔴 **リッチのセルのブロックを、上下のブロックと入れ替える**(`Alt+↑` / `Alt+↓`。PR-06)。
   *
   * - 段落・見出し・引用: 隣の**塊**と入れ替える(規則は読む面の掴みと同じ `moveLinesWithInverse` の 1 本 ──
   *   空行の補い方・囲みの中へ入れない門もそちら)。
   * - リストの項目: 隣の**項目**と入れ替える(子の項目ごと。規則は行の欄と同じ `swapLines` の 1 本)。リストの端では動かない。
   * 打っていた字は動かす前に書き戻す。確定は 1 回(`cb.commit`)なので、取り消し(`edit-journal`)も 1 手で戻る。
   * 動かしたあとは、動かした先のブロックをリッチのまま開き直す(続けて押せる)。
   */
  private richMoveBlock(dir: -1 | 1): void {
    const a = this.active;
    if (a === null || a.rich === null || a.composing) return;
    if (a.endLine < a.startLine) {
      this.cb.notify?.('まだ書き込んでいないブロックは動かせません');
      return;
    }
    const typed = a.rich.currentSource();
    const text = restoreEol(typed, a.crs, this.body.split('\n').length - 1 === a.endLine);
    const before = spliceLines(this.body, a.startLine, a.endLine, text);
    const end = a.startLine + text.split('\n').length - 1;
    const lines = before.split('\n');
    let after: string | null = null;
    let newStart = a.startLine;
    if (a.rich.meta.kind === 'list-item') {
      const neighbor = lines[dir < 0 ? a.startLine - 1 : end + 1];
      // ⚠ リストの端(隣が項目でない)では動かさない ── 項目がリストの外へ出ると別の塊になる
      if (neighbor !== undefined && /^\s*([-*+]|\d{1,9}[.)])(\s|$)/.test(neighbor)) {
        let off = 0;
        for (let i = 0; i < a.startLine; i += 1) off += lines[i]!.length + 1;
        const r = swapLines({ text: before, start: off, end: off }, dir);
        if (r !== null) {
          after = r.text;
          newStart = r.text.slice(0, r.start).split('\n').length - 1;
        }
      }
    } else if (a.sub === null) {
      const delta = end - a.endLine;
      let toBefore: number | null = null;
      if (dir < 0) {
        for (let i = a.blockIndex - 1; i >= 0; i -= 1) {
          if (this.starts[i]! >= 0) {
            toBefore = this.starts[i]!;
            break;
          }
        }
      } else {
        for (let i = a.blockIndex + a.blockCount; i < this.starts.length; i += 1) {
          if (this.starts[i]! >= 0 && this.ends[i]! >= 0) {
            toBefore = this.ends[i]! + 1 + delta;
            break;
          }
        }
      }
      if (toBefore !== null) {
        const moved = moveLinesWithInverse(before, {
          start: a.startLine,
          end,
          toBefore,
          lines: lines.slice(a.startLine, end + 1),
          toBeforeLine: lines[toBefore] ?? null,
        });
        if (moved !== null && moved.inverse !== null) {
          after = moved.body;
          newStart = moved.inverse.start;
        }
      }
    }
    if (after === null || after === before) {
      this.cb.notify?.(dir < 0 ? 'これより上へは動かせません' : 'これより下へは動かせません');
      return;
    }
    // 変わった行の範囲だけを書き戻す(前後の一致を剥ぐ)
    const old = this.body.split('\n');
    const next = after.split('\n');
    let p = 0;
    while (p < old.length && p < next.length && old[p] === next[p]) p += 1;
    let q = 0;
    while (q < old.length - p && q < next.length - p && old[old.length - 1 - q] === next[next.length - 1 - q]) q += 1;
    let from = p;
    let to = old.length - 1 - q;
    let repl = next.slice(p, next.length - q);
    if (to < from || repl.length === 0) {
      from = 0;
      to = old.length - 1;
      repl = next;
    }
    // ⚠ 活性を畳んでから書く(畳む前に書くと、着弾の描き直しが「外から変わった」と見て閉じる)
    this.restoreActive();
    if (next.length === old.length) this.body = spliceLines(this.body, from, to, repl.join('\n'));
    else this.staleAfter = { end: to, delta: next.length - old.length };
    this.awaitingUpdate = true;
    this.cb.commit(from, to, repl.join('\n'));
    this.queueOpen({ kind: 'line', line: newStart, caret: 'start', exact: true });
  }

  /**
   * 🔴 **封印が解けた**(`compositionend`)。原文の欄とリッチのセルの共通の 1 本。
   * ⚠ 意味は「封印が解けた」だけ ── 確定の引き金にしない(実測 2)。保留した描き直しと確定をここで流す。
   */
  private endComposition(): void {
    const a = this.active;
    if (!a) return;
    a.composing = false;
    const held = a.held;
    a.held = null;
    if (held) this.update(held.body, held.html, held.ranges);
    if (a.pendingCommit) {
      a.pendingCommit = false;
      this.commitActive();
      // 🔑 変換中に予約した開き方(「全文を編集」)── 描き直しを待たなくてよければすぐ開く(待つなら着弾の `update()` が開く)
      if (this.painted && this.staleAfter === null && !this.awaitingUpdate && this.active === null) this.openPending();
    }
  }

  /**
   * 🔴 **リッチのセル → 原文の `<textarea>`**(「原文」ボタン / `Alt+M` / 表せない書式)。
   * 打った内容(綴り直したブロックの原文)と選択を持って行く。⚠ 変換中は切り替えない。
   */
  private richToSource(text: string, start: number, end: number, paste?: string): void {
    const a = this.active;
    if (a === null || a.rich === null || a.composing) return;
    const rich = a.rich;
    // ⚠ 先にセルの聞き耳を止める ── 焦点のあるセルを外すと同期で blur が来て、確定して閉じてしまう
    rich.dispose();
    a.rich = null;
    const ta = a.textarea;
    ta.value = text;
    this.switchingField = true;
    try {
      rich.wrap.replaceWith(ta);
    } finally {
      this.switchingField = false;
    }
    this.wire(ta);
    // 🔴 戻り道(「リッチ」ボタン / Alt+M)を出す ── 片道を作らない(PR-06)
    this.syncCodeBar(a);
    this.syncRichBack(a);
    this.syncActiveBox();
    ta.focus();
    ta.setSelectionRange(start, end);
    /**
     * 🔴 **複数行の貼り付け**(#2119 A-1)── 切り替えた欄の選択の位置へ差す。
     * ⚠ 差すのは `insertBlockText`(取り消しの 1 段になる・見出しや箇条書きで始まる字は行頭から差す)。
     *   ライブの行の欄に貼ったときと同じ結果にする。
     */
    if (paste !== undefined && paste !== '') {
      insertBlockText(ta, paste);
      this.syncActiveBox();
    }
  }

  /**
   * 🔴 **リッチのセルで Enter**(PR-05)── いまのブロックを確定し、直後に新しいブロックを作ってそこへ移る。
   * - リスト項目: 次の同じ種類の項目(caret の後ろの字はそちらへ)。**空の項目で Enter ならリストを外して段落へ**。
   * - 段落・見出し・引用: 次の段落(caret の後ろの字はそちらへ。無ければ空の段落を間に開く)。
   * ⚠ 確定は `commitActive` の 1 本(継ぎ足しの規則・行数のずれの予約もそこが持つ)。
   */
  private richEnter(split: RichSplit): void {
    const a = this.active;
    if (a === null || a.rich === null || a.composing) return;
    const rich = a.rich;
    const meta = rich.meta;
    const start = a.startLine;
    const insertion = a.endLine < a.startLine;
    if (split.head === '' && split.tail === '') {
      if (meta.kind === 'list-item') {
        // 空の項目 → その行を空けて、そこに段落を開く(リストを外す)
        if (this.commitActive(false, '')) this.queueOpen({ kind: 'insert', line: start + 1 });
        return;
      }
      // 空の段落での Enter は何もしない(空のブロックを積み増さない)
      if (meta.kind === 'paragraph') return;
    }
    const headText = !rich.dirty && split.tail === '' ? a.source : composeRichBlock(meta, split.head);
    const before = insertion && headText !== '' && this.padsOf(a).before ? 1 : 0;
    const after = start + before + headText.split('\n').length;
    if (meta.kind === 'list-item') {
      const next = composeRichBlock(nextRichMeta(meta), split.tail);
      if (this.commitActive(false, `${headText}\n${next}`)) {
        this.queueOpen({ kind: 'line', line: after, caret: 'start', exact: true });
      }
      return;
    }
    if (split.tail === '') {
      if (this.commitActive(false, headText)) this.queueOpen({ kind: 'insert', line: after });
      return;
    }
    const next = composeRichBlock(PARAGRAPH_META, split.tail);
    if (this.commitActive(false, `${headText}\n\n${next}`)) {
      this.queueOpen({ kind: 'line', line: after + 1, caret: 'start', exact: true });
    }
  }

  /** 確定の後に開く。描き直しを待つ必要があれば予約し、要らなければすぐ開く。 */
  private queueOpen(p: PendingOpen): void {
    this.setPending(p);
    if (this.painted && this.staleAfter === null && !this.awaitingUpdate && this.active === null) this.openPending();
  }

  /** 行 `line` の前に入る位置(塊の並びの中で)。原文を持つ塊のうち、`line` 以降に始まる最初のもの。 */
  private insertionIndex(line: number): number {
    for (let i = 0; i < this.starts.length; i += 1) {
      if (this.starts[i]! >= 0 && this.starts[i]! >= line) return i;
    }
    // ⚠ 描き直しの最中は `view` がまだスロット込み(1 つ多い)── 数えるのは原文の塊の表のほう
    return this.starts.length;
  }

  /**
   * 🔴 **行 `line` の前に、新しい空のブロックを開く**(リッチ編集の Enter。PR-05)。
   * 範囲は空(`[line, line - 1]`)── 継ぎ足しの規則がそのまま「間に挟む」になる(`appendRow` の末尾版と同じ形)。
   */
  private openInsert(line: number): boolean {
    if (this.active !== null && !this.commitActive()) return false;
    if (this.staleAfter !== null) {
      this.setPending({ kind: 'insert', line });
      return true;
    }
    if (line >= this.body.split('\n').length) return this.appendRow();
    const pos = this.insertionIndex(line);
    const withSlot = [...this.view.blocks];
    withSlot.splice(pos, 0, SLOT_HTML);
    return this.open({
      blockIndex: pos,
      blockCount: 1,
      startLine: line,
      endLine: line - 1,
      source: '',
      crs: [],
      originalHtml: '',
      withSlot,
      caret: 0,
      prose: true,
      rich: true,
    });
  }

  /** 書き足す行の前後が空行でないか(段落が前後の塊に吸い込まれないよう、空行を補う)。 */
  private padsOf(a: Active): { before: boolean; after: boolean } {
    const lines = this.body.split('\n');
    return {
      before: a.startLine > 0 && (lines[a.startLine - 1] ?? '').trim() !== '',
      after: a.startLine < lines.length && (lines[a.startLine] ?? '').trim() !== '',
    };
  }

  /**
   * 🔴 **リッチ編集で書き足した段落の前後に空行を補う**(PR-05)。
   * ⚠ 補わないと、前の段落・リストの続きとして読まれる(怠惰な続きの行)。原文の欄で書き足す行は今までどおり補わない。
   */
  private padInsertion(a: Active, text: string): string {
    if (!a.richOpened || a.endLine >= a.startLine || text === '') return text;
    const pad = this.padsOf(a);
    return `${pad.before ? '\n' : ''}${text}${pad.after ? '\n' : ''}`;
  }

  /** 塊を作っている最初の要素。 */
  private unitElement(blockIndex: number): Element | null {
    return this.view.nodes[blockIndex]?.find((n): n is Element => n instanceof Element) ?? null;
  }

  /**
   * 表の行 / 箇条書きの項目まで降りる。⚠ **同じ塊の中で何番目か**で対応させる
   * (刻印を DOM に焼かないので、順番で結ぶ)。
   */
  private resolveSubUnit(
    blockIndex: number,
    blockStart: number,
    blockEnd: number,
    target: Node,
  ): { start: number; end: number; element: Element; selector: string; k: number } | null {
    const root = this.unitElement(blockIndex);
    if (root === null) return null;
    const el = target instanceof Element ? target : target.parentElement;
    if (el === null) return null;
    for (const u of SUB_UNITS) {
      const hit = el.closest(u.selector);
      if (hit === null || !root.contains(hit)) continue;
      const all = [...root.querySelectorAll(u.selector)];
      const k = all.indexOf(hit);
      if (k < 0) continue;
      // 同じ塊の範囲に入る、その型の範囲を**文書順**に並べる(DOM の順と揃う)
      const within = this.ranges.filter(
        (r) => r.type === u.type && r.start >= blockStart && r.end <= blockEnd,
      );
      const r = within[k];
      if (r === undefined) continue;
      return { start: r.start, end: r.end, element: hit, selector: u.selector, k };
    }
    return null;
  }

  /** クリック座標 → 原文の文字位置。求まらなければ 0(= その行の先頭)。 */
  private caretOffset(el: Element | null, source: string, x: number, y: number): number {
    if (el === null || (x === 0 && y === 0)) return 0;
    const doc = el.ownerDocument as Document & {
      caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (px: number, py: number) => Range | null;
    };
    let node: Node | null = null;
    let offset = 0;
    const cp = doc.caretPositionFromPoint?.(x, y);
    if (cp) {
      node = cp.offsetNode;
      offset = cp.offset;
    } else {
      const range = doc.caretRangeFromPoint?.(x, y);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    }
    if (node === null || !el.contains(node)) return 0;
    // 要素の描画テキストの中で何文字目か
    let seen = 0;
    const walker = doc.createTreeWalker(el, 4 /* SHOW_TEXT */);
    let n: Node | null = walker.nextNode();
    while (n !== null) {
      if (n === node) {
        seen += offset;
        break;
      }
      seen += (n.textContent ?? '').length;
      n = walker.nextNode();
    }
    return mapVisibleToSource(source, el.textContent ?? '', seen).offset;
  }

  /** textarea に契約を張る(IME / 確定の引き金 / auto pair)。 */
  private wire(ta: HTMLTextAreaElement): void {
    // ⚠ リッチ ⇔ 原文を往復しても契約を二重に張らない(同じ欄を使い回す)
    if (this.wiredFields.has(ta)) return;
    this.wiredFields.add(ta);
    ta.addEventListener('compositionstart', () => {
      const a = this.active;
      if (a) a.composing = true;
    });
    // ⚠ 意味は「**封印が解けた**」だけ ── 確定の引き金にしない(実測 2)。リッチのセルと同じ 1 本
    ta.addEventListener('compositionend', () => this.endComposition());
    /**
     * 🔴 **`isComposing` で return しない**(実測: 確定を運ぶ `input` 自身が
     * `isComposing === true` で、その後に `input` は来ない)。ここでやるのは
     * **属性だけ**(高さと色)なので、封印中に呼ばれても composition は壊れない。
     */
    ta.addEventListener('input', () => {
      // ⚠ 打ったら数え直す ── 字を入れてから ↑ 1 回で飛ぶのは事故である
      this.boundaryStep = NO_BOUNDARY_STEP;
      this.syncActiveBox();
    });
    ta.addEventListener('keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      // ⚠ 変換中のキーは**全部** IME のもの(実測: Enter / Tab / Escape すべて isComposing)
      // 🔴 Chrome は確定の直後の keydown を `isComposing: false` + `keyCode 229` で送る(binder と同じ見方。#1087)
      if (ke.isComposing || ke.keyCode === 229) return;
      const cmd = this.keymap.match(ke, 'row');
      /**
       * 🔴 **原文の欄からリッチ編集へ戻す**(`Alt+M`。PR-06)── リッチのセルの「原文で編集」と同じ鍵の往復。
       * ⚠ リッチ編集を使う設定でなければ何もしない(今までどおり)。
       */
      if (cmd === 'row-rich-source' && this.cb.richEnabled?.() === true) {
        ev.preventDefault();
        this.sourceToRich();
        return;
      }
      if (cmd === 'row-cancel') {
        /**
         * 🔴 **一覧(書式の「その他 ▾」など)が開いている間の Esc は、一覧を閉じるだけ**(#1982 段 3 の着地前レビュー)。
         * ⚠ 一覧は焦点を行の欄に残したまま開く(`keepFocus`)ので、この Esc はまず行の欄に届く ── ここで行の編集を
         *   やめると、閉じたかっただけの一覧と一緒に**書いていた行が元に戻る**(打っていれば「捨てますか」まで出る)。
         * 🔑 判定は 2 ペインの `cancel-edit` と同じ 1 本(`contextMenuOpen`)。閉じる側(`onMenuKey`)へ素通しする。
         */
        const appRoot = ta.closest<HTMLElement>('[data-pkc-slot="root"]');
        if (appRoot !== null && contextMenuOpen(appRoot)) return;
        ev.preventDefault();
        this.cancelActive();
        return;
      }
      /**
       * 🔴 **表のセルの中の `Tab` / `Shift`+`Tab` は、次の / 前のセルへ進む**(台帳 #1852 / 依頼 200。Gemini 回答 = 全文の編集と揃える)。
       *   ⚠ 表の最後のセルの `Tab`・最初のセルの `Shift`+`Tab`(行を追加する・戻る先が無い)と、表の外は今までどおり「行の確定」
       *   (確定で出る道を残す。行の追加は全文の編集だけ ── ここで足すと `Tab` で抜けられなくなる)。
       *   判定は `tableOnTab` の 1 本(全文の編集と同じ)。割り当てを替えて `Tab` が確定でなくなっていれば触らない。
       */
      if (cmd === 'row-commit' && ke.key === 'Tab' && !ke.ctrlKey && !ke.altKey && !ke.metaKey) {
        const act = tableOnTab(ta.value, ta.selectionStart, ke.shiftKey);
        if (act !== null && act.kind === 'navigate') {
          ev.preventDefault();
          ta.setSelectionRange(act.start, act.end);
          return;
        }
      }
      /**
       * 🔴 **コードブロックの欄の `Ctrl+Enter` は、コードを出て下に段落を作る**(帯の「下に段落を追加」と同じ 1 本)。
       * ⚠ 囲みコードの欄だけ。ほかの欄の `Ctrl+Enter`(確定 + ノートの保存)は今までどおり。
       */
      if (
        cmd === 'row-commit' &&
        ke.key === 'Enter' &&
        (ke.ctrlKey || ke.metaKey) &&
        !ke.altKey &&
        !ke.shiftKey &&
        hasCodeBar(ta)
      ) {
        ev.preventDefault();
        this.exitCodeBlockBelow();
        return;
      }
      if (cmd === 'row-commit') {
        ev.preventDefault();
        this.commitActive();
        /**
         * 🔴 **Ctrl+S / Ctrl+Enter は、行を確定したうえでノートも保存する**(#1632。Gemini 裁定 依頼 35 Q1 A)。
         * 題名の欄で押したときと同じ結果にする(同じキーが場所で意味を変えない)。
         * ⚠ Tab / Shift+Tab は行を渡り歩く普通の操作なので、保存しない。
         */
        if (ke.ctrlKey || ke.metaKey) this.cb.saveNote?.();
        return;
      }
      /**
       * 🔴 **`Ctrl/Cmd+S` も「行の確定」**(2026-08-08)── ここで受けないと
       * **ブラウザの保存ダイアログが開く**(binder の門は `editor-body` /
       * `editor-title` だけを見るので、行の入力欄には届かない)。
       * ⚠ 意味は Tab と同じ「行の確定」で、編集の面は続く。`COMMIT_EDIT` は
       * 撃たない(それは編集の面ごと閉じる別の操作である)。
       * 🔑 いまは `row-commit` の別名として **1 か所(keymap の表)**に在る。
       */
      /**
       * 🔴 **素の ↑ / ↓ を境界で 2 回**(#524。user 指示 2026-08-28)。
       *
       * ⚠ **押す前には端に居るか分からない**(折り返しが在るので、論理行では
       *   数えられない ── 長い 1 段落は視覚的に何行にもなる)。
       * 🔑 だから**既定に任せてから見る**:`↑` を押した後 caret がちょうど
       *   `0` に居れば「端の行から押した」、`↓` の後ちょうど末尾なら「最終行から
       *   押した」である ── どちらもブラウザ既定の振る舞いで、測らずに分かる。
       * ⚠ 既定を止めない(`preventDefault` しない)ので、1 回目は**ふつうに
       *   端へ動くだけ**である。移るのは 2 回目。
       */
      const dir = ke.key === 'ArrowUp' ? 'up' : ke.key === 'ArrowDown' ? 'down' : null;
      if (dir !== null && !ke.altKey && !ke.ctrlKey && !ke.metaKey && !ke.shiftKey) {
        this.scheduleBoundaryStep(dir);
        return;
      }
      // ⚠ ↑↓ 以外を打ったら数え直す(§「別のことをしたら捨てる」)
      this.boundaryStep = NO_BOUNDARY_STEP;
      /**
       * 🔴 **`Ctrl` / `Cmd` を押した打鍵は「字」ではないので補わない**(#1166)。
       *   字下げの `Ctrl+[` は `key` が `[` なので、補うと**字下げしたうえに `[]` が入った**
       *   (実ブラウザで実測)。⚠ `Ctrl`+`Alt`(= 一部の配列の AltGr で `[` を打つ形)は
       *   字なので除く ── 外すと、その配列で括弧が補われなくなる。
       */
      if ((ke.ctrlKey || ke.metaKey) && !ke.altKey) return;
      if (this.backspacePair(ke)) return;
      this.autoPair(ke);
    });
    /**
     * ⚠ 変換中の `blur` を**ここで判定しない** ── `commitActive()` が
     * 「変換中なら `pendingCommit` に回して確定しない」を持っている(実測の順序は
     * blur → compositionend)。2026-08-05 の変異試験で**同じ判定が 2 か所**に
     * 在ることが露見した(片方を壊しても誰も気づかない = どちらが効いているか
     * 分からない)ので、規則は `commitActive()` の 1 か所に寄せる。
     */
    ta.addEventListener('blur', (ev) => {
      // 🔴 コードブロックの帯(言語の選択)へ移っただけなら確定しない(選び終えたら欄へ戻る)
      const to = (ev as FocusEvent).relatedTarget;
      if (to instanceof Element && to.closest(`[${CODE_BAR_ATTR}]`) !== null) return;
      /**
       * 🔴 **ウィンドウを離れただけなら、行を閉じない**(#1163 依頼 305。Gemini 回答は案どおり)。
       *   別のアプリやブラウザの別のタブを見て戻ったら、行は確定されて閉じていた(続きを打つにはもう一度行を押す)。
       *   ウィンドウごと焦点を失うと、欄に `blur` が飛ぶが、**`activeElement` は欄のまま・`document.hasFocus()` は偽**になる
       *   (ページの中で別の所を押したときは `activeElement` が欄でなくなる ── ここが見分け目)。
       *   戻れば焦点は欄に返るので、続きをそのまま打てる。ほかの所を押したときは今までどおり確定して閉じる。
       * ⚠ 離れている間に画面が閉じられたときの取りこぼしは、`dispose`(`force`)が確定する。
       */
      const doc = ta.ownerDocument;
      if (doc.activeElement === ta && !doc.hasFocus()) return;
      // ⚠ リッチのセルへ差し替えている最中の blur は確定に数えない(PR-06)
      if (this.switchingField) return;
      this.commitActive();
    });
    /**
     * 🔴 **安全弁**(設計 §5 契約 7)。変換中なのに焦点が外れていたら封印を解く
     * ── DOM を触られると `compositionend` が来ないことがあり、待つ実装は永久に固まる。
     */
    ta.addEventListener('focusout', () => {
      const a = this.active;
      if (a && a.composing && a.textarea.ownerDocument.activeElement !== a.textarea) {
        a.composing = false;
      }
    });
  }

  /**
   * 🔴 **打っている最中の開放終端**(S5b。user 提案「行を色変え」)。
   *
   * ⚠ 描画は 1 回も起こさない ── 見ているのは**活性 textarea の中身だけ**で、
   * 付けるのも SLOT の属性 1 個である(封印中に呼ばれても安全)。
   */
  private syncActiveBox(): void {
    const a = this.active;
    // ⚠ リッチのセルは高さを自分で持つ(箱の高さ・開放終端の印は原文の欄のもの)
    if (!a || a.rich !== null) return;
    /**
     * 高さは中身に合わせる(属性だけ ── 封印中に呼ばれても composition は壊れない)。
     * ⚠ **上限を置く**(S6)── `Ctrl+A` の全文差し替えでは 5000 行の箱ができて
     * しまい、面の scroll が二重になる。上限に当たったら箱の中で scroll させる。
     * 🔑 計算そのものは {@link sizeTextareaToContent} の 1 本(#1044 段2、F-F ──
     *   章の欄と共有する。2 つ目の実装を作らない)。
     */
    sizeTextareaToContent(a.textarea, ROWS_CAP);
    /**
     * 🔴 **大きな本文への連続入力で、全文の走査を入力ごとに回さない**(#1467)。
     * ⚠ 印は見た目だけだが、走査は本文の長さに比例する ── 長い本文を行ごとに流し込む入力
     *   (500 行で 874 回の `input`)では、回数 × 長さで 2 乗になっていた。
     * 🔑 直前の走査から {@link OPEN_END_BURST_MS} 以内で、本文が {@link OPEN_END_SYNC_MAX_CHARS} 字を
     *   超えるときだけ、最後の入力の後に 1 回へまとめる。⚠ 小さな本文は今までどおりその場で印を付ける
     *   (普通の打鍵は 1 回の間隔が長いので、大きな本文でもその場で走る)。
     */
    const ta = a.textarea;
    const now = performance.now();
    if (ta.value.length > OPEN_END_SYNC_MAX_CHARS && now - this.openEndScannedAt < OPEN_END_BURST_MS) {
      if (this.openEndTimer === null) {
        this.openEndTimer = setTimeout(() => {
          this.openEndTimer = null;
          if (this.active === a) this.paintOpenEnd(a);
        }, OPEN_END_BURST_MS);
      }
      return;
    }
    if (this.openEndTimer !== null) {
      clearTimeout(this.openEndTimer);
      this.openEndTimer = null;
    }
    this.paintOpenEnd(a);
  }

  private paintOpenEnd(a: Active): void {
    this.openEndScannedAt = performance.now();
    const open = findOpenEnds(a.textarea.value);
    const block = open.find((o) => o.kind !== 'inline') ?? open[0];
    if (block === undefined) a.slot.removeAttribute('data-pkc-open-end');
    else a.slot.setAttribute('data-pkc-open-end', block.kind);
  }

  /**
   * 🔴 **隣の塊を開く**(#524。user 指示 2026-08-28「**Alt+上下でのテキストボックス
   * 移動を廃止、代わりに…境界では 2 回同じ方向の上下どちらかのカーソルを押すことで
   * 次のテキストボックスに移動する**」)。
   *
   * ## ⚠ この動線は 3 度書き直している ── 前 2 回の失敗が判定の形を決めた
   *
   * | 版 | 端の判定 | 何が起きたか |
   * |---|---|---|
   * | 2026-08-08 | **改行の有無** | 🔴 折り返した長い 1 段落は**箱のどこに居ても端**なので、素の ↓ が必ず隣へ飛んだ(user 報告の暴発) |
   * | 2026-08-15 | ─(`Alt` を要る形へ逃げた) | 暴発は止まったが、**鍵を覚えないと移れない** |
   * | 2026-08-28(いま) | **既定の後の caret 位置** | 折り返しでも正しく端が分かる。暴発は**2 回という数**で防ぐ |
   *
   * 🔑 **判定を変えたから、修飾キーが要らなくなった** ── ブラウザ既定は `↑` を
   * 端の行で押すと caret を `0` へ、`↓` を最終行で押すと末尾へ動かす。
   * だから**既定に任せてから caret を見れば**、折り返しがあっても端が分かる
   * (改行では分からなかった)。数え方は `features/boundary-step.ts`、
   * 見る所は `scheduleBoundaryStep`。
   *
   * ⚠ Shift / Ctrl / Meta / Alt との併せ押しは奪わない(選択の拡張・OS の割り当て)。
   * 確定してから隣の**編集できる塊**(導出物 = `starts < 0` は飛ばす)を開く:
   * ↓ は次の塊の先頭へ、↑ は前の塊の末尾へ。末尾の塊で ↓ は末尾に書き足す
   * (余白クリックと同じ意味論 = `appendRow`)。
   * ⚠ 行数が変わる確定の座標ずれは `activate` / `appendRow` の予約が持つ ──
   * ここに 2 本目の座標計算を書かない。
   */
  /**
   * 🔴 **既定が動いた後で「端に居たか」を見て数える**(#524)。
   *
   * ⚠ `keydown` の時点では分からない ── 折り返しが在るので、論理行では
   *   端かどうか判定できない(長い 1 段落は視覚的に何行にもなる)。
   * 🔑 ブラウザ既定は **`↑` を端の行で押すと caret を先頭(`0`)へ**、
   *   **`↓` を最終行で押すと末尾へ**動かす ── だから既定の後の caret 位置が
   *   そのまま「端の行から押したか」の答えになる。**測らずに分かる**。
   * ⚠ `keyup` では見ない ── **押しっぱなしの自動連打では `keyup` が来ない**。
   * ⚠ 読むときに**同じ入力欄がまだ活性か**を確かめる(この 1 tick の間に
   *   確定・開き直しが起きうる ── 別の欄で数えを進めない)。
   */
  private scheduleBoundaryStep(dir: 'up' | 'down'): void {
    const a = this.active;
    if (a === null) return;
    const ta = a.textarea;
    setTimeout(() => {
      if (this.active === null || this.active.textarea !== ta) return;
      // ⚠ 選んでいる最中は数えない(Shift 無しでも drag 中はありうる)
      if (ta.selectionStart !== ta.selectionEnd) {
        this.boundaryStep = NO_BOUNDARY_STEP;
        return;
      }
      const atBoundary =
        dir === 'up' ? ta.selectionStart === 0 : ta.selectionStart === ta.value.length;
      const r = stepAtBoundary(this.boundaryStep, dir, atBoundary);
      this.boundaryStep = r.state;
      if (r.move) this.moveToAdjacentBlock(dir === 'down');
    }, 0);
  }

  private moveToAdjacentBlock(down: boolean): void {
    const a = this.active;
    if (a === null) return;
    let next: number | null = null;
    // ⚠ 挿入の行(範囲が空)はスロットが塊の間に挟まっているだけ ── 次の塊はスロットの位置から数える
    const insertion = a.endLine < a.startLine;
    if (down) {
      for (let i = insertion ? a.blockIndex : a.blockIndex + a.blockCount; i < this.starts.length; i += 1) {
        if (this.starts[i]! >= 0) {
          next = i;
          break;
        }
      }
    } else {
      for (let i = Math.min(a.blockIndex, this.starts.length) - 1; i >= 0; i -= 1) {
        if (this.starts[i]! >= 0) {
          next = i;
          break;
        }
      }
    }
    // 先頭より上には行けない ── 既定(その行の先頭へ動くだけ)に任せる
    if (!down && next === null) return;
    // 何も打っていない書き足し行(範囲が空)で ↓ ── 開き直しても同じ行なので何もしない
    if (down && next === null && a.endLine < a.startLine && typedOf(a) === a.source) return;
    // ⚠ `preventDefault` は要らない ── 既定はもう走り終わっている(そして
    //    端に居たので何も動かしていない)
    if (next === null) this.appendRow();
    else this.activateLine(next, down ? 'start' : 'end');
  }

  /**
   * 🔴 **補った開きの直後の Backspace は、閉じも一緒に消す**(`()` の `(` を消すと `)` だけ残っていた)。
   *   カーソルの前が開き・後ろがその閉じのときだけ。消すのは `insertText` の道 ── undo に載る。
   * @returns 受け持ったら `true`
   */
  private backspacePair(ke: KeyboardEvent): boolean {
    if (ke.key !== 'Backspace' || ke.altKey || ke.shiftKey || !fieldHas(ROW_SOURCE_FIELD, 'autoPair')) return false;
    const a = this.active;
    if (!a) return false;
    const ta = a.textarea;
    const at = ta.selectionStart;
    if (at !== ta.selectionEnd) return false;
    const range = pairedBackspaceRange(ta.value, at);
    if (range === null) return false;
    ke.preventDefault();
    ta.setSelectionRange(range.from, range.to);
    insertText(ta, '');
    this.syncActiveBox();
    return true;
  }

  /**
   * 🔴 **auto pair**(S5c。user 提案「開放終端をそもそも作りにくくする機構」)。
   *
   * ⚠ **規則は持たない** ── 何を補うかは `features/markdown/text-ops.ts` の
   * `autoPairFor`(pure)が決める。ここは「挿して caret を置く」だけ
   * (規則を DOM 側に 2 本目書かない ── 設計 §5.6 ②)。
   * ⚠ **変換中は撃たない**。判定は**呼び側の `ke.isComposing` 1 か所**
   * (2026-08-05 の変異試験:ここに `a.composing` を重ねると、片方を壊しても
   * 誰も気づかない状態になっていた。実測が支えているのは `ke.isComposing`)。
   * ⚠ 挿入は `execCommand('insertText')` ── **undo に載る**
   * (`value` 直代入は Ctrl+Z で戻せない)。
   */
  private autoPair(ke: KeyboardEvent): void {
    const a = this.active;
    if (!a) return;
    const ta = a.textarea;
    // 🔴 選んでいれば囲む / いなければ補う ── 欄ごとの答えは `typedPairFor` 1 か所(#2001 段 3。表の真偽 `wrapSelection` / `autoPair` が効く)
    const pair = typedPairFor(ROW_SOURCE_FIELD, { text: ta.value, start: ta.selectionStart, end: ta.selectionEnd }, ke.key);
    if (pair === null) return;
    ke.preventDefault();
    /**
     * ⚠ **通り抜けは「挿さない」** ── caret を動かすだけ。
     *   空文字を `execCommand('insertText')` で撃つと **undo の粒度が変わる**
     *   ので、ここで分ける(規則は `text-ops.ts` 側が決める。ここは挿す係)。
     */
    if (pair.kind === 'insert') insertText(ta, pair.insert);
    ta.setSelectionRange(pair.start, pair.end);
    this.syncActiveBox();
  }

  /**
   * 確定して閉じる。⚠ 変換中は確定しない(`pendingCommit` に回す)。
   * `force` は `dispose` だけが立てる(後から確定する機会が無いとき ── 変換中・ダイアログ中の見送りをやめる)。
   */
  commitActive(force = false, override?: string): boolean {
    const a = this.active;
    if (a === null) return true;
    if (a.composing && !force) {
      a.pendingCommit = true;
      return false;
    }
    /**
     * 🔴 **アプリのダイアログが開いている間は確定しない**(user 報告 2026-08-28)。
     *
     * > 「インライン編集モードで雛形などの挿入ボタンを押しても何もおこらない /
     * >  …インライン編集位置からフォーカスが外れてしまっている?」
     *
     * ⚠ `showModal()` は焦点を**ダイアログの中へ移す**ので `blur` が飛び、ここが
     *   行を確定して **`row-source` を DOM から外していた**。すると雛形を選んだ後に
     *   `insert-snippet` が書き込む先を見つけられず、**無言で終わる**。
     * 🔑 **これは「押した本人が待っている」場面である** ── 確定して閉じるのではなく、
     *   **開けたまま待つ**のが正しい(ダイアログを閉じれば `app-dialog` が
     *   `focusedBefore` へ焦点を返す ── 行が残っていて初めてその経路が生きる)。
     * ⚠ `blur` を握り潰すのではなく**確定を遅らせるだけ** ── ダイアログを閉じた後に
     *   別の所を押せば、そのときの `blur` が普通に確定する。
     * ⚠ **変換中(`composing`)の扱いは上のまま** ── そちらが先に効く。
     */
    if (!force && isAppDialogOpen()) return false;
    /**
     * 🔴 リッチのセルは「変えていなければ開いた時の原文そのもの」を返す(綴り直さない ── 原本不変)。
     * `override` はリッチの Enter が渡す確定の字(いまのブロック + 次のブロック)。
     */
    const typed = override ?? typedOf(a);
    const start = a.startLine;
    const end = a.endLine;
    /**
     * 🔑 **変わったかの判定はここ 1 か所**(開いた時の原文と比べる)。
     * ⚠ 呼び側(`detail.ts`)にも同じ判定を置かない ── 同じ規則が 2 か所に
     * 生えると、片方を壊しても誰も気づかない(2026-08-05 の変異試験の教訓)。
     */
    const changed = typed !== a.source;
    /**
     * 🔴 **閉じていないまま戻ったら、理由を出す**(S5b の残り)。確定は止めない
     * ── 止めると移動できない罠になる。
     */
    const stillOpen = findOpenEnds(typed).find((o) => o.kind !== 'inline');
    this.restoreActive();
    if (stillOpen !== undefined) {
      this.cb.notify?.(
        `${stillOpen.what} が閉じていないので、ここから下がまとめて表示されます`,
      );
    }
    if (!changed) return true;
    /**
     * 🔴 **自分の確定は自分で反映する**(楽観更新。2026-08-06)。
     *
     * 直す前は `this.body` を古いまま置いて外へ投げていた。すると:
     *
     * ① **打った文字が黙って消える**(実測)── Tab を押さずに次の塊を直接押すと、
     *    `mousedown → blur(確定) → click(次を開く・focus)` の後に **worker の
     *    描き直しが着弾**し、`body !== this.body` を見て `closeQuietly()` が
     *    **開いたばかりの入力欄を remove** する。打ちかけは `commit` を通らないので
     *    消える(実測: 入力欄 0 件 / 焦点 `BODY` / 打った "ZZ" は行方不明)。
     *    IME なら**確定済みの日本語**が同じ枝で消える。
     * ② 🔴 **原文が静かに壊れる** ── `activate()` は `this.body` / `starts` を
     *    **古い座標**で読む。行数が変わる確定の直後に 2 回クリックすると、
     *    2 度目の `commit` が**古い座標**で新しい本文へ継ぎ足され、**無関係な行を潰す**。
     *    例外も notify も出ない。
     *
     * 🔑 だから `closeQuietly` のガードは**緩めない** ── 代わりに「通常の編集では
     * ここへ来ない」という上のコメントを**真にする**。自分の確定ぶんを先に反映すれば
     * 着弾時に `body === this.body` になり、ガードは「本当に外から変わった時」だけ鳴る。
     * ⚠ 継ぎ足しの規則は `edit-journal` の 1 本を使う(`detail.ts` と同じ関数)──
     *   ここに 2 本目の文字列操作を書かない。
     * ⚠ `follower` は latest-wins で途中の 1 件を捨てるので、**積み上げる形**
     *   (`this.body` を毎回進める)でなければ連続確定に合わない。
     */
    /**
     * 🔑 **行数が変わらない確定だけ**を自分で反映する。
     *
     * ⚠ 行数が変わると、後続の塊の原文座標が全部ずれる ── その窓の間の
     *   開く操作は `staleAfter` が予約に写像する(2026-08-08。かつてここに
     *   在った「open() が slot === null で false を返して次の塊が開けない」の
     *   記録は不正確だった ── 実際は**古い座標のまま開いて**、着弾の
     *   `closeQuietly` に嘘の理由(「外から本文が変わった」)で閉じられていた。
     *   着弾より先に確定されると古い行番号の splice が無関係な行を潰す)。
     * ⚠ delta ≠ 0 では `this.body` を**進めない** ── 平行移動の算術で user の
     *   原文を書き換えるより、着弾の組み直しに任せるほうが安全である。
     * 🔑 実際の編集はほとんど行数が変わらない(1 行の言い直し・語句の直し)。
     */
    /**
     * 🔴 **本文へ戻すときは元の改行コードで**(#1087 A-2)。開いた時に行末が `\r` だった行は `\r` を付け直し、
     *   増えた行は塊の改行コード(1 行でも `\r` があれば CRLF)に合わせる。本文の最後の行は元から `\r` が無い。
     */
    const text = this.padInsertion(a, restoreEol(typed, a.crs, this.body.split('\n').length - 1 === end));
    if (text.split('\n').length === end - start + 1) {
      this.body = spliceLines(this.body, start, end, text);
    } else {
      // 🔴 古い座標の窓が開いた ── 着弾(`update()`)まで、開く操作は予約になる
      this.staleAfter = { end, delta: text.split('\n').length - (end - start + 1) };
    }
    // 描き直しが必ず来る ── その 1 件を受けるまで、余白のクリックで行を開かない
    this.awaitingUpdate = true;
    this.cb.commit(start, end, text);
    return true;
  }


  /** 捨てて閉じる(原文は変えない)。 */
  cancelActive(): void {
    const a = this.active;
    if (a === null) return;
    if (a.composing) {
      // ⚠ 変換中の取り消しは IME のものなので、こちらは何もしない
      return;
    }
    /**
     * 🔴 **打った字があるときは、捨てる前に聞く**(2 列の編集の Esc と同じ問い・同じ字)。
     *   変えていなければ今までどおり聞かずに閉じる。聞いている間の Esc 連打は 1 回にまとめる。
     */
    if (typedOf(a) !== a.source) {
      if (this.cancelAsking) return;
      this.cancelAsking = true;
      void confirmInApp(this.host, '入力した内容を捨てますか', {
        okLabel: '編集をやめる',
        cancelLabel: '編集を続ける',
      }).then((answer) => {
        this.cancelAsking = false;
        // 待つ間に確定・差し替えなどで別の行になっていたら何もしない
        if (this.active !== a) return;
        if (answer === 'ok') this.restoreActive();
        else if (a.rich !== null) a.rich.focus();
        else a.textarea.focus();
      });
      return;
    }
    this.restoreActive();
  }

  /** 捨てる確認を出している間(Esc の連打を 1 回にする)。 */
  private cancelAsking = false;

  /** caret を控えた開き直し(#582)の間だけ立つ ── そのときは原文の欄で開く。 */
  private suppressRich = false;

  /**
   * 活性を畳んで、**差し替える前の描画へ戻す**。
   *
   * ⚠ SLOT を空のまま残さない ── 確定でも取り消しでも、まず画面を正しい形に
   * 戻してから外へ知らせる(`commit` が「変わっていない」で描き直さない場合が在る)。
   */
  private restoreActive(): void {
    const a = this.active;
    if (a === null) return;
    /**
     * 🔴 **DOM を触る前に活性を落とす**(2026-08-05、実機の smoke で捕まえた)。
     *
     * 焦点のある `<textarea>` を DOM から外すと、Chromium は **同期で `blur` を
     * 飛ばす**。`blur` の handler は `commitActive()` を呼ぶので、活性が残っていると
     * ① **二重に確定する**(同じ編集が 2 回 `commit` される)
     * ② 内側の `restoreActive` が view を組み直した後、外側が**古い添字**で
     *    もう一度当てて `NotFoundError` で落ちる(実際に pageerror が出た)
     * ⚠ happy-dom は `remove()` で `blur` を飛ばさないので、unit だけでは出ない。
     */
    this.active = null;
    this.lastLine = a.startLine;
    detachField(a);
    const blocks = [...this.view.blocks];
    blocks[a.blockIndex] = a.originalHtml;
    const r = applyBlocks(this.host, blocks.join(''), this.view, []);
    this.view = r.view;
    // 🔴 **閉じると塊は作り直される** ── 貸していた `<img>` の `src` はここで
    //    失われるので、入った要素を外へ渡して差し直させる(#250)
    if (r.inserted.length > 0) this.cb.onInserted(r.inserted);
    this.markOpenEnds();
  }
}

/** 改行を LF にそろえる(ブラウザが `textarea.value` にするのと同じ)。 */
function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * いま欄に在る字(ブロックの原文。LF)。🔴 **変わったかの判定はこれと開いた時の原文の比較 1 か所**。
 * リッチのセルは変えていなければ原文そのもの(`RichCell.currentSource`)。
 */
function typedOf(a: Active): string {
  return a.rich !== null ? a.rich.currentSource() : normalizeEol(a.textarea.value);
}

/** 欄(原文の `<textarea>` / リッチのセル)を DOM から外す。⚠ 呼ぶ前に活性を落としておく(blur の再入を防ぐ)。 */
/** この欄の上にコードブロックの帯があるか(= 囲みコードを開いている欄)。 */
function hasCodeBar(ta: HTMLTextAreaElement): boolean {
  return ta.parentElement?.querySelector(`[${CODE_BAR_ATTR}]`) != null;
}

function detachField(a: Active): void {
  if (a.rich !== null) {
    a.rich.dispose();
    a.rich.wrap.remove();
  }
  a.textarea.remove();
}

/**
 * 行 `[start, end]` を LF の原文として切り出す。各行が `\r` で終わっていたかも返す(CRLF の本文)。
 * 🔴 欄の `value` は改行を LF にして返すので、`\r` を残した原文とは比べられない(#1087 A-2)。
 */
function lineSlice(body: string, start: number, end: number): { source: string; crs: boolean[] } {
  const lines = body.split('\n').slice(start, end + 1);
  const crs = lines.map((l) => l.endsWith('\r'));
  return { source: lines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)).join('\n'), crs };
}

/**
 * `lineSlice` の逆。打った後の行に、元の改行コードを付け直す。
 * 元の行(添字が収まる間)は元のとおり、増えた行は塊が CRLF なら CRLF。
 * `atEnd` = 本文の最後の行まで含むとき、その行に `\r` は付けない(本文の末尾に改行が無い)。
 */
function restoreEol(typed: string, crs: readonly boolean[], atEnd: boolean): string {
  if (!crs.includes(true)) return typed;
  const lines = typed.split('\n');
  return lines
    .map((l, i) => {
      if (atEnd && i === lines.length - 1) return l;
      // 元の最後の行(本文の末尾)に `\r` は無いが、後ろへ行が増えたら行末になるので付ける
      return i < crs.length && !(atEnd && i === crs.length - 1) && !crs[i] ? l : `${l}\r`;
    })
    .join('\n');
}

/**
 * 末尾の空行を落とした終了行を返す(`start` より前には縮めない)。
 * ⚠ 空白だけの行も空行として扱う(markdown の段落の切れ目は空白行でも成立する)。
 */
function shrinkTrailingBlank(body: string, start: number, end: number): number {
  const lines = body.split('\n');
  let e = end;
  while (e > start && (lines[e] ?? '').trim() === '') e -= 1;
  return e;
}

/**
 * 🔴 **行として立つ物で始まる字か**(#1163 依頼 304。Gemini 回答は案どおり)。
 * 囲み(``` / ~~~)に加えて、**表**(`|` で始まり、もう 1 つ `|` を含む)・**見出し**(`# `)・**箇条書き / 番号**(`- ` / `1. `)・**引用**(`> `)。
 * ⚠ どれも行頭に無いと読まれない ── `メモ: ` の続きに貼ると `メモ: ## 見出し` / `メモ: | a | b |` という 1 つの段落になる。
 * ⚠ ここへ来るのは変換した字(HTML・表計算の貼り付け)だけで、普通の貼り付けは通らない ── 1 行の `- ` 付きの字を貼っても改行は足さない。
 */
function startsAsBlock(text: string): boolean {
  return (
    /^(?:`{3,}|~{3,})/.test(text) ||
    /^(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>)/.test(text) ||
    /^\|[^\n]*\|/.test(text)
  );
}

/** undo に載る形で挿す。⚠ `value` 直代入は取り消せない飾りになる。 */
/**
 * 🔴 **囲みは行頭から差す**(#708 段③、着地前レビュー ⚠8)。
 *
 * ⚠ 柵(``` / ~~~)は**行頭に無いと柵として読まれない** ── `メモ: ` の続きに
 *   貼ると、画面には `メモ: ```tsv` という 1 つの段落が出て、**閉じの柵が新しい
 *   囲みを開く**(実測:空のコードブロックが 1 つ増えた)。
 * 🔑 だから**差す側で 1 行空ける** ── 判定を呼び側(`binder.ts`)に書くと
 *   「経路ごとに挙動が違う」形になる(§7)。
 * ⚠ 直すのは**行として立つ物(柵・表・見出し・箇条書き・引用)で始まる字だけ** ── ふつうの貼付に改行を足さない。
 */
export function insertBlockText(ta: HTMLTextAreaElement, text: string): void {
  const isBlock = startsAsBlock(text);
  const at = ta.selectionStart ?? ta.value.length;
  const atLineStart = at === 0 || ta.value[at - 1] === '\n';
  closeTypingRun(ta);
  insertText(ta, isBlock && !atLineStart ? `\n${text}` : text);
}

/**
 * 🔴 **貼り付けを、直前の打鍵・削除とは別の「取り消しの 1 段」にする**(#1934、2026-11-08)。
 *
 * ⚠ Chromium は、続けて来た `insertText` / 削除を **1 つの打鍵の塊**にまとめる。欄を全部選んで消した直後に
 *   複数行を `insertText` で貼ると、Ctrl+Z は「消す前」まで一気に戻り、続く Ctrl+Y(やり直し)は
 *   **1 行目を落として**残りだけを戻す(実測: Chromium 153 / 1243。素の `<textarea>` でも同じ ── 欄の作りではなく
 *   ブラウザの塊のまとめ方)。user から見ると「貼って、取り消して、やり直したら見出しが消えた」になる。
 * 🔑 選択範囲を一度置き直すと、その塊は閉じる(同じ位置でもよい)── 貼り付けは自分だけの 1 段になり、
 *   Ctrl+Z は貼り付けだけを戻し、Ctrl+Y は全部を戻す(上と同じ手順で実測)。
 * ⚠ 置き直すのは**元と同じ範囲**(caret の位置も選択も変えない)。
 */
function closeTypingRun(ta: HTMLTextAreaElement): void {
  const { selectionStart: s, selectionEnd: e, selectionDirection: d } = ta;
  if (s === null || e === null) return;
  ta.setSelectionRange(s, s);
  ta.setSelectionRange(s, e, d ?? undefined);
}

export function insertText(ta: HTMLTextAreaElement, text: string): void {
  const doc = ta.ownerDocument as Document & {
    execCommand?: (cmd: string, ui?: boolean, value?: string) => boolean;
  };
  const ok = doc.execCommand?.('insertText', false, text) ?? false;
  if (ok) return;
  /**
   * fallback(happy-dom など `execCommand` が無い環境 / ブラウザが断った場合)。
   *
   * 🔴 **本物の意味論を真似る**(2026-08-18、着地前レビュー)── ここが
   * `execCommand` と違う振る舞いをすると、**unit はこちらしか通らない**ので
   * 差が test から見えなくなる(CLAUDE.md §3「stub は本物の意味論を真似る」)。
   * ⚠ 揃えるのは 2 つ:
   * ① **caret を進める** ── 進めないと 2 枚目が 1 枚目の**前**に入る(逆順になる)
   * ② **`input` を撃つ** ── 撃たないと `UPDATE_OPEN_BODY` が走らず、
   *   **画面には見えているのに保存された本文には無い**(2 列の保存は state を書く)
   */
  const { selectionStart: s, selectionEnd: e, value } = ta;
  const from = s ?? value.length;
  // ⚠ `value` 直代入をしない ── 履歴を捨てる
  ta.setRangeText(text, from, e ?? from, 'preserve');
  // ⚠ caret は自分で進める(happy-dom の `'end'` は 2 字ずれた ── 本物の意味論と揃える)
  ta.selectionStart = from + text.length;
  ta.selectionEnd = from + text.length;
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * 欄の本文を `nextText` に揃える。**前後で同じ字は触らず、違う真ん中だけ** `insertText` で置き換える
 * (Ctrl+Z の履歴に載る)。`insertText` が `input` を撃つので、ここでは撃たない。
 * 何も変わらないときだけ、以前と同じく `input` を 1 回撃つ(書き込み口の約束を保つ)。
 */
export function replaceChanged(ta: HTMLTextAreaElement, nextText: string): void {
  const cur = ta.value;
  if (cur === nextText) {
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  let head = 0;
  const max = Math.min(cur.length, nextText.length);
  while (head < max && cur[head] === nextText[head]) head += 1;
  let tail = 0;
  while (
    tail < max - head &&
    cur[cur.length - 1 - tail] === nextText[nextText.length - 1 - tail]
  )
    tail += 1;
  ta.setSelectionRange(head, cur.length - tail);
  insertText(ta, nextText.slice(head, nextText.length - tail));
}
