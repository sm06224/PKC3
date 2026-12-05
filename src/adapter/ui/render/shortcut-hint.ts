/**
 * 🔴 **説明に添えるショートカットを、いまの割当から作る**(2026-08-19)。
 *
 * ## なぜ要るか
 *
 * ボタンの `title` に **`(Ctrl+N)` と直書き**していた場所が 6 か所あった。これは
 * 2 つの向きで嘘になる:
 *
 * 1. 🔴 **mac では既定のままでも 6/6 が食い違う** ── 画面は `Ctrl` と言うが、
 *    実際に効くのは `⌘` である(`chordLabel` は mac で `⌘` を出す)
 * 2. **user が割当を変えると嘘になる** ── 設定で変えられるようにしたのに、
 *    説明だけが最初の値のまま残る
 *
 * 🔑 **綴りは `chordLabel` 1 か所**(設定画面・ヘルプの一覧と同じ関数)。
 * ここは「どの命令の、いまの第 1 割当か」を引くだけにする。
 *
 * ## 使い方(描く側)
 *
 * 説明の**土台**と**命令 id** を属性で持たせておく:
 *
 * ```ts
 * btn.setAttribute('data-pkc-hint-base', 'この種類で新しく作ります');
 * btn.setAttribute('data-pkc-hint-command', 'create-entry');
 * ```
 *
 * あとは `applyShortcutHints(root, keymap)` が `title` を組み立てる。
 * ⚠ **割当が変わったら呼び直す**(`main.ts` が `onChange` で呼ぶ)──
 * 呼ばないと、変えた直後だけ古い綴りが残る。
 */
import { chordLabel } from '@features/keymap';
import { appKeymap, type KeymapStore } from './keymap';

/** 属性の名前(描く側と読む側で 1 か所に持つ)。 */
export const HINT_BASE = 'data-pkc-hint-base';
export const HINT_COMMAND = 'data-pkc-hint-command';
/**
 * 🔴 **もう 1 つ、近道を添える**(#1207 I5)。主の命令(`HINT_COMMAND`)の綴りの後ろに
 * 「。<別の命令の鍵><この字>」を足す ── 「操作を探す」に、探す欄へ移る鍵を添えるのが最初の使い手。
 * ⚠ **2 つとも属性で持つ**(`applyShortcutHints` が割当の変更で組み直すので、
 *   `title` へ直に書くと、鍵を変えた直後だけ古い綴りが残る)。
 */
export const HINT_ALSO_COMMAND = 'data-pkc-hint-also-command';
export const HINT_ALSO_SUFFIX = 'data-pkc-hint-also-suffix';
/**
 * 🔴 **いま押せない理由**(#761)。押せるときは属性ごと外す。
 *
 * ⚠ **`disabled` と対で置く** ── `disabled` だけだと、鍵で撃った人にも
 *   指で触る人にも**理由が 1 文字も届かない**(hover が無い)。
 * 🔑 読む側は 2 つ:①{@link applyShortcutHints} が説明の末尾へ足す
 *   ②鍵の受け手(`runGlobalCommand`)が、押せないときこの字を画面へ出す。
 */
export const HINT_BLOCKED = 'data-pkc-blocked';
/**
 * 🔴 **いま「選んだ範囲を囲みます」と言っている**印(#950 ①。書式の帯の 4 つ)。
 *
 * ⚠ 説明の**土台そのものが切り替わる**ので、{@link applyShortcutHints} もこの印を読む ──
 *   読まないと、割当を変えた瞬間に土台が元の説明へ書き戻され、選んでいるのに
 *   「空の〜を差し込みます」と言う。切り替える側は `render/format-wrap-hint.ts`。
 */
export const HINT_WRAP_ON = 'data-pkc-wrap-on';
/** 選んでいるときの説明(帯の 4 つ共通。字は変えず、重ねたときの説明だけ)。 */
export const WRAP_HINT = '選んだ範囲を囲みます';

/**
 * 🔴 **選んでいる間の説明の土台**(#950 ① + #2177 段 1)。アイコンだけのボタン(書式の帯)は名前を字で見せないので、
 *   説明の頭に名前を残す(「表: 選んだ範囲を囲みます」)。字のあるボタンは今までどおり `WRAP_HINT` だけ。
 * ⚠ 切り替える側(`format-wrap-hint.ts`)と割当を書き直す側(`applyShortcutHints`)が**同じ 1 本**を通る。
 */
export function wrapHintFor(el: Element): string {
  const name = el.hasAttribute('data-pkc-icon-only') ? el.getAttribute('aria-label') : null;
  return name === null || name === '' ? WRAP_HINT : `${name}: ${WRAP_HINT}`;
}

/**
 * その命令の**いまの第 1 割当**を画面の綴りで返す。⚠ 割当が 1 つも無ければ `null`
 * ── 呼び側は括弧ごと出さない(空の `()` を画面に出さない)。
 */
export function chordHint(commandId: string, keymap: KeymapStore = appKeymap): string | null {
  const chords = keymap.getBindings()[commandId] ?? [];
  const first = chords[0];
  return first === undefined ? null : chordLabel(first);
}

/** 説明の 1 行。⚠ 割当が無いときは**土台だけ**(括弧を出さない)。 */
export function hintTitle(
  base: string,
  commandId: string,
  keymap: KeymapStore = appKeymap,
  /** 🔴 いま押せない理由(#761)。⚠ 在るときは末尾へ足す ── `#715` と同じ作法。 */
  blocked: string | null = null,
  /** 🔴 もう 1 つ添える近道(#1207 I5)。⚠ 割当が無ければ**丸ごと出さない**(嘘の鍵を書かない)。 */
  also: { readonly command: string; readonly suffix: string } | null = null,
): string {
  const hint = chordHint(commandId, keymap);
  const alsoChord = also === null ? null : chordHint(also.command, keymap);
  const withMain = hint === null ? base : `${base}(${hint})`;
  const head =
    also === null || alsoChord === null ? withMain : `${withMain}。${alsoChord}${also.suffix}`;
  return blocked === null || blocked === '' ? head : `${head}(${blocked})`;
}

/** 器が持つ「もう 1 つの近道」の属性を読む(無ければ `null`)。 */
function alsoOf(el: HTMLElement): { command: string; suffix: string } | null {
  const command = el.getAttribute(HINT_ALSO_COMMAND);
  const suffix = el.getAttribute(HINT_ALSO_SUFFIX);
  return command === null || suffix === null ? null : { command, suffix };
}

/**
 * 🔴 **その押しボタンを「いま押せない」形にする**(#761)。押せるなら `reason` は `null`。
 *
 * ⚠ **3 つを同時に動かす** ── ①`disabled`(見た目で押せないと分かる。#715 の規律)
 *   ②説明の末尾に理由(hover と「操作を名前で探す」が読む)③{@link HINT_BLOCKED}
 *   (鍵で撃った人へ画面に 1 行出すための置き場)。
 * ⚠ **どれか 1 つでも落とすと穴が残る**:`disabled` だけ → 鍵も指も理由が読めない /
 *   字だけ → 見た目は押せるボタンのまま / 属性だけ → 押せてしまう。
 * 🔑 説明は {@link hintTitle} の 1 本で組む ── {@link applyShortcutHints} が
 *   割当の変更で呼び直しても**理由が消えない**(直す前は上書きで消えた)。
 */
export function setBlocked(
  el: HTMLElement,
  reason: string | null,
  keymap: KeymapStore = appKeymap,
): void {
  const blocked = reason === null || reason === '' ? null : reason;
  // 🔑 変わるときだけ書く(#1087)── 左の列は状態が動くたびに全部のボタンへ当てるので、
  //    同じ値の書き込みでも属性の変更として毎回スタイルの見直しを起こしていた
  if (el.getAttribute(HINT_BLOCKED) !== blocked) {
    if (blocked === null) el.removeAttribute(HINT_BLOCKED);
    else el.setAttribute(HINT_BLOCKED, blocked);
  }
  if (el instanceof HTMLButtonElement && el.disabled !== (blocked !== null))
    el.disabled = blocked !== null;
  const base = el.getAttribute(HINT_BASE);
  const id = el.getAttribute(HINT_COMMAND);
  if (base === null || id === null) return;
  const next = hintTitle(base, id, keymap, blocked, alsoOf(el));
  if (el.title !== next) el.title = next;
}

/**
 * 器の中の説明を、いまの割当で組み立て直す。
 * @returns 書き換えた数(⚠ test の空振り防止に使う ── 0 件なら誰も名乗っていない)
 */
export function applyShortcutHints(root: ParentNode, keymap: KeymapStore = appKeymap): number {
  const targets = root.querySelectorAll<HTMLElement>(`[${HINT_COMMAND}]`);
  let applied = 0;
  for (const el of targets) {
    // ⚠ **選んでいる間は土台が違う**(#950 ①)── 元の土台へ戻すと切替が割当変更で消える
    const base = el.hasAttribute(HINT_WRAP_ON) ? wrapHintFor(el) : el.getAttribute(HINT_BASE);
    const id = el.getAttribute(HINT_COMMAND);
    if (base === null || id === null) continue;
    // ⚠ **理由を消さない**(#761)── 割当を変えるたびに呼ばれるので、
    //    ここで土台だけを書き戻すと「押せない理由」が静かに消える
    el.title = hintTitle(base, id, keymap, el.getAttribute(HINT_BLOCKED), alsoOf(el));
    applied += 1;
  }
  return applied;
}

/**
 * 🔴 **boot での配線**(`main.ts` から取り出した ── 2026-08-19)。
 *
 * ⚠ `main.ts` は**どの test からも実行されない**ので、ここへ書かないと
 * 「割当を変えても説明が古いまま」の変異が誰にも殺されない
 * (CLAUDE.md §2「どの test からも実行されない file に、判断を書かない」)。
 * ⚠ **1 回目もここで撃つ** ── `onChange` だけだと、割当を 1 度も変えない
 *   user には直書きの綴りしか届かない。
 * @returns 購読の解除(⚠ アプリと同寿命なので `main.ts` は捨てる)
 */
export function wireShortcutHints(
  root: ParentNode,
  keymap: KeymapStore = appKeymap,
): () => void {
  applyShortcutHints(root, keymap);
  return keymap.onChange(() => applyShortcutHints(root, keymap));
}
