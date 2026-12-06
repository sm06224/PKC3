/**
 * 🔴 **編集中、選んでいる範囲の文字数と行数を、帯の右端の枠に出す**(#1215)。
 *
 * ## 何が起きるか
 *
 * 編集中に入力欄で字を選ぶと、編集の帯(`detail-toolbar`)の右端に「選択: 142 文字(3 行)」。
 * 選びが無く caret が表の行に在るときは「Tab で次のセル」、コード・数式・frontmatter の中なら
 * それぞれの案内(#1451。選びが勝つ。判定は `features/markdown/caret-hint.ts`)。
 * 選びを外すと枠は空になる(枠は残る ── 版面は動かない)。
 * 効く欄は `formatTarget` が引く 3 つ(2 列の `editor-body` / 1 画面の行の欄 `row-source` /
 * 「全文を編集」の欄)。追記欄・章の欄・別窓・読む面には出さない。
 *
 * ## 作り(`format-wrap-hint.ts` と同じ形)
 *
 * - 観測は `document` の `selectionchange` と `focusin` / `focusout`(別の入力欄へ焦点が移ったら空にする。
 *   書式ボタンへ移る間は残す ── #1264 §1)。⚠ **編集中だけ**購読し、`watch…` が返す
 *   unsubscribe を**編集を終えるとき必ず呼ぶ**(`detail.ts` の `disposeLends`)。
 * - **どの欄か**は `formatTarget`(押したときに効く欄)に聞く ── 別の欄を見ると、数えた欄と
 *   書式が効く欄が食い違う(§7)。
 * - 🔑 **字が変わったときだけ書く**(打鍵や caret の移動のたびに DOM を書かない)。
 * - 🔑 **選びが止まってから読む**(`SELECTION_STATS_DELAY_MS` の trailing debounce)。
 *   ⚠ 最初は「1 フレームに畳む(rAF)」で書いたが、**実測で外した**:`selectionStart` /
 *   `selectionEnd` を読むと、ブラウザは**その場で layout を確定**する(読むだけで効く)。
 *   選びが動いている最中(= layout が汚れている)に毎フレーム読むと、数 MB の本文の欄で
 *   **50ms 超の long task が積み増しになった**(同じ操作で、枠を外した対照群の 3〜4 倍)。
 *   動きが止まって layout が落ち着いてから 1 度だけ読めば、読むのは安い。
 * - 🔑 **本文を複製しない**。選んでいるときは `indexOf` で選んだ範囲だけを走る(`selectionLineCount`)。
 * - 🔑 **表の案内は「行が変わったときだけ」再計算する**(#1451)。caret の行 `[from, to]` と表かどうかを
 *   控え(`LineCache`)に持ち、caret がその行の中に居て入力(`input`)が無いかぎり、本文(`ta.value`)を
 *   **読みも走査もしない**。行を出たとき・入力があったとき(`input` で控えを捨てる)だけ 1 度引き直す。
 * - 🔑 **IME の変換中は書かない**(変換中の選びは確定前の字で、数えても意味が無い)。
 *   `compositionend` で 1 度合わせ直す。
 */
import { countGraphemes, formatBodyStatsFor, formatSelectionStats, selectionLineCount } from '@features/stats/body-stats';
import { createCaretBlockResolver, TABLE_HINT } from '@features/markdown/caret-hint';
import { formatTarget } from '../actions/format-target';
import { setTipTitle } from './tooltip';

/**
 * 最後の `selectionchange` からこれだけ静かなら読む(ms)。
 * ⚠ 短すぎると連打の最中に読んで上の積み増しが戻る / 長すぎると選んだのに字が遅れる。
 */
export const SELECTION_STATS_DELAY_MS = 120;

/** 枠の `data-pkc-field`(描くのは `detail.ts`、書くのはここ)。 */
export const SELECTION_STATS_FIELD = 'selection-stats';

/**
 * 🔴 **編集中の本文の全体の字数の枠**(#2001 段 4)。選択の枠のすぐ左に常設する。
 * ⚠ **数え方と桁区切りは右のペインの「全体の字数」と同じ**(`countGraphemes` + `formatBodyStatsFor` ── 見た目の字で数える)。
 *   違うのは**読了の目安を付けない**ことだけ(打っている最中に全文の読了時間を毎回見積もらない)。
 * ⚠ 出すのは**本文全体の欄**(`editor-body`)だけ。1 画面の行の欄(`row-source`)は 1 行ぶんなので出さない(「全体」と食い違う)。
 * 🔑 選びの枠と同じ trailing debounce で 1 度だけ数える(打鍵ごとに全文を数えない)。
 */
export const TOTAL_CHARS_FIELD = 'total-chars';
export const TOTAL_CHARS_LABEL = '全体の字数';

/**
 * 本文全体の字数の枠の字。欄が全体の本文でなければ空。
 * 🔑 `memo` を渡すと、**本文が前回と同じ字なら数え直さない**(selectionchange / focusin のたびに全文を歩かない)。
 */
export function totalCharsText(ta: HTMLTextAreaElement | null, memo?: { value: string; text: string } | null): string {
  if (ta === null || ta.getAttribute('data-pkc-field') !== 'editor-body') return '';
  const value = ta.value;
  if (memo !== undefined && memo !== null && memo.value === value) return memo.text;
  return `${TOTAL_CHARS_LABEL}: ${formatBodyStatsFor(countGraphemes(value), null)}`;
}

/**
 * 🔴 **caret が表の行に在るとき、同じ枠へ出す案内**(#1451)。選んでいる間は選択の数が勝つ。
 * Tab が実際にセルを移す欄(`editor-body` / `row-source` = `formatTarget`)と同じ欄でだけ出る。
 * 枠は同じ `<span>` を使い回す ── 帯の高さは動かない。
 */
export const TABLE_TAB_HINT = TABLE_HINT;

/**
 * 🔴 **caret の行の判定の控え**(#1451。「再計算は行が変わったときだけ」)。
 * caret が控えの行 `[from, to]` の中に居て、入力(`input`)が無いかぎり、本文(`ta.value`)を**読みもしない**。
 * ⚠ 入力は `watchSelectionStats` が invalidate する(`writeBack` も `input` を撃つ)。
 */
interface LineCache {
  ta: HTMLTextAreaElement;
  from: number;
  to: number;
  hint: string | null;
}
type CacheRef = {
  current: LineCache | null;
  resolver: ReturnType<typeof createCaretBlockResolver>;
  /** 全体の字数の控え(同じ本文なら数え直さない)。 */
  total?: { value: string; text: string } | null;
};

/** 控えを渡さない呼び方(test 用)の解決器。 */
const fallbackResolver = createCaretBlockResolver();

/** 字を打つ欄ではない `<input>`(ここへ焦点が在っても、選んだ字の数は残してよい)。 */
const NON_TEXT_INPUT = new Set([
  'button',
  'checkbox',
  'radio',
  'submit',
  'reset',
  'image',
  'file',
  'color',
  'range',
]);

/**
 * 🔴 **焦点が「別の入力欄」に移っているか**(#1264 §1)。
 *
 * ⚠ 直す前は本文の欄の選びだけを読み、焦点を見なかった ── 本文で字を選んでから題名の欄へ
 *   移っても「選択: N 文字」が残り、**いま選んでいない字の数**を言い続けた。
 * ⚠ **書式のボタン(`<button>`)へ移るときは残す**(意図どおり。`format-target.ts` の
 *   「押したときに効く欄」── 書式を押す間も選びは本文の欄に在る)。
 * ⚠ 本文の欄そのもの(`ta`)は別の欄ではない。
 */
function focusOnOtherField(region: HTMLElement, ta: HTMLTextAreaElement | null): boolean {
  // 🔴 global の `HTMLElement` / `HTMLInputElement` を **読まない**(2026-10-02)── `tagName` で見る。
  //    trailing debounce の読みは test の後始末(happy-dom の teardown)の**後**に走ることがあり、
  //    `instanceof HTMLElement` だと `ReferenceError: HTMLElement is not defined` が unhandled で出て、
  //    負荷しだいで全量 unit が赤くなっていた(#1268 で足した直後に 2 度観測)。
  //    ⚠ vitest の happy-dom では `document.defaultView === globalThis` なので「窓から引く」でも同じ ──
  //    型の名前に依らない判定にするのが唯一の形である。
  const active = region.ownerDocument.activeElement;
  if (active === null || active === ta) return false;
  if (active.tagName === 'TEXTAREA') return true;
  if (active.tagName === 'INPUT') return !NON_TEXT_INPUT.has((active as HTMLInputElement).type);
  const ce = active.getAttribute('contenteditable');
  return (active as HTMLElement).isContentEditable === true || (ce !== null && ce !== 'false');
}

/**
 * 枠へ**いまの選び**を合わせる。⚠ すでに同じ字なら書かない。
 * @returns 書いたら `true`(test の空振り防止 ── 書かなかったのか枠が無いのか区別する)
 */
export function syncSelectionStats(region: HTMLElement, cache?: CacheRef): boolean {
  const slot = region.querySelector<HTMLElement>(`[data-pkc-field="${SELECTION_STATS_FIELD}"]`);
  if (slot === null) return false;
  const ta = formatTarget(region);
  // 全体の字数は選びとは別の枠(焦点が別の欄へ移っても、編集中の本文の字数は残す)
  const total = region.querySelector<HTMLElement>(`[data-pkc-field="${TOTAL_CHARS_FIELD}"]`);
  if (total !== null) {
    const t = totalCharsText(ta, cache?.total);
    if (cache !== undefined) cache.total = ta === null ? null : { value: ta.value, text: t };
    if (total.textContent !== t) total.textContent = t;
  }
  let text = '';
  if (ta !== null && !focusOnOtherField(region, ta)) {
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (end > start) text = formatSelectionStats(end - start, selectionLineCount(ta.value, start, end));
    // 選びが無く、caret が表の行に在るときだけ案内(1 行ぶんだけ読む。debounce 後の 1 回)
    else {
      let c = cache?.current ?? null;
      if (c === null || c.ta !== ta || start < c.from || start > c.to) {
        // 🔑 索引は本文が変わるまで使い回す(`caret-hint.ts`)── 行が変わるたびに全文をなぞらない
        const r = (cache?.resolver ?? fallbackResolver).at(ta.value, start);
        c = { ta, from: r.from, to: r.to, hint: r.hint };
        if (cache !== undefined) cache.current = c;
      }
      // 🔴 行の欄(`row-source`)の `Tab` は行を確定するだけでセルは動かない / 欄は 1 行だけで柵や先頭の設定が見えない
      //    ── 案内は 2 列の欄と全文の欄だけ(#1087 B-1)
      if (c.hint !== null && ta.getAttribute('data-pkc-field') !== 'row-source') text = c.hint;
    }
  }
  if (slot.textContent === text) return false;
  slot.textContent = text;
  // 🔑 枠は縮む側(書式バーの右端。#2177 段 1)── 字が入り切らず「…」で切れたときも、マウスを載せれば全文が読める
  //    ⚠ マウスが載っている間に字が変わりうる ── ツールチップの退避を通す口で書く(`tooltip-title-survey`)
  setTipTitle(slot, text);
  return true;
}

/**
 * 編集中の間だけ `selectionchange` を購読する。
 * @returns **unsubscribe**。⚠ 編集を終えるとき必ず呼ぶ(待っている 1 回の読みも捨てる)。
 */
export function watchSelectionStats(region: HTMLElement): () => void {
  const doc = region.ownerDocument;
  let composing = false;
  const cache: CacheRef = { current: null, resolver: createCaretBlockResolver() };
  const invalidate = (): void => {
    cache.current = null;
  };
  let timer: ReturnType<typeof setTimeout> | null = null;

  const run = (): void => {
    timer = null;
    if (composing) return;
    syncSelectionStats(region, cache);
  };
  /** 🔑 trailing debounce ── 動いている間は何も読まず、止まって 1 度だけ読む。 */
  const schedule = (): void => {
    if (composing) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(run, SELECTION_STATS_DELAY_MS);
  };
  const onStart = (): void => {
    composing = true;
  };
  const onEnd = (): void => {
    composing = false;
    schedule();
  };

  // 入力があれば控えは古い(`input` は bubble する。`writeBack` / `insertText` も撃つ)
  region.addEventListener('input', invalidate, true);
  // 🔴 字数は打つたびに変わる(`selectionchange` が来ない環境でも追う)── 数えるのは止まってから 1 度
  region.addEventListener('input', schedule);
  doc.addEventListener('selectionchange', schedule);
  // 🔴 焦点が動いたときも合わせ直す(#1264 §1)── 本文の欄の選びは、焦点が移っても動かない
  //    (selectionchange が来ない)ので、題名の欄へ移ったときに数が残っていた
  doc.addEventListener('focusin', schedule);
  doc.addEventListener('focusout', schedule);
  // composition は bubble する ── 編集の面(region)で受ければ 3 つの欄を全部拾える
  region.addEventListener('compositionstart', onStart, true);
  region.addEventListener('compositionend', onEnd, true);
  return () => {
    doc.removeEventListener('selectionchange', schedule);
    doc.removeEventListener('focusin', schedule);
    doc.removeEventListener('focusout', schedule);
    region.removeEventListener('input', invalidate, true);
    region.removeEventListener('input', schedule);
    region.removeEventListener('compositionstart', onStart, true);
    region.removeEventListener('compositionend', onEnd, true);
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
}
