/**
 * 🔴 **アプリ自身の確認ダイアログ**(#299。user 裁定 2026-08-21)。
 *
 * > 「**正直、ブラウザの方のアラートはマウスの動線が多くてウザいから、
 * > 自前の方が嬉しい**」(user 2026-08-21)
 *
 * ## なぜ差し替えるのか(3 つとも実測が支えている)
 *
 * 1. 🔴 **`window.confirm` はレンダラを止める。** JS ダイアログが開いている間、
 *    Chrome は**ネストしたメッセージループ**に入るので、CDP の
 *    `Input.dispatchKeyEvent` / `Page.captureScreenshot` / `Runtime.evaluate` が
 *    **どれも返らない**。2026-08-21 の実機検証はこれを「**画面全体が固まる**」と
 *    報告し、**存在しない P0 を 1 件追わせた**(自作の対照群で再現済み)
 * 2. 🔴 **Chromium の「このページにこれ以上ダイアログを表示させない」は解除できない。**
 *    選ばれると以後の `confirm` は**何も出さずに即 false** ── 確認つきの操作が
 *    全部「押しても 1 ドットも変わらないボタン」になる。いまは
 *    直す前は**時間で見抜いて理由を出す**だけの緩和しか持てなかった
 *    (`platform/ask-confirm.ts`。#299 段④ で役目を終えて畳んだ)
 * 3. 🔴 **確認の枝が test から見えない。** happy-dom に `window.confirm` は
 *    **無い**(実測)ので unit は「confirm が無い環境」枝へ落ち、smoke は
 *    Playwright が事前に応答するので**モーダルが開いたまま**にならない ──
 *    結果、確認つき操作 8 面が**一度も「開いた状態」で検査されていなかった**
 *
 * ## 作り
 *
 * **素の `<dialog>` を使う。** 自前で overlay を組まない ── ブラウザが
 * 焦点の閉じ込め・`Escape`・背景の不活性化を持っているものを捨てない。
 * ⚠ `showModal()` / `close(値)` / `returnValue` / `open` は **happy-dom にも在る**
 * (実測)ので、**unit と実ブラウザで同じ経路が通る** ── これが差し替えの
 * いちばん大きな取り分である(上の 3 番)。
 *
 * ⚠ **返すのは Promise**。呼び側は「開く → 答えが来たら続きを撃つ」に書き換える
 * (同期の `boolean` を返す形は、`window.confirm` を捨てた時点で作れない)。
 */

/** 押した結果。⚠ `Escape` と「やめる」は**同じ**(取り消し)。 */
import { noteImagePagesChoices, noteImagePagesNote, type NoteImagePagesChoice } from '@features/export/note-image';
import type { PaletteRow } from '@features/palette/palette-rows';
import { contextMenuReturnTarget } from './context-menu';
import { RECENT_COMMANDS_HEADING, splitRecentRows } from '@features/palette/recent-commands';
import { DURATION_SHORTCUTS, endTimeAfter, shortcutTime, TIME_SHORTCUTS } from '@features/schedule/date-shortcuts';
import { isScheduleTimeSpan } from '@features/schedule/schedule-date';
import { taskSetStartNow, TASK_SET_TAG, type TaskSetDef } from '@features/schedule/task-set';
import type { EntryPickRow } from '@features/entry-ref/entry-pick';
import { SNIPPET_GROUP_LABELS, snippetGroupOf, type SnippetChoice } from '@features/snippet/snippet-menu';
import { moveMark, toggleMark } from '@features/clipboard/scrap';
import {
  ARCHIVE_OK_TITLE,
  ARCHIVE_PICK_NOTE,
  EMPTY_FOLDER_NOTE,
  archiveFocusMove,
  archiveRowText,
  toggleArchiveMark,
} from '@features/archive/zip-browse';
import type { DiffRow } from '@features/revision/diff-view';
import {
  type OrphanShadowAnswer,
  SHADOW_DIALOG_TITLE,
  SHADOW_LIST_ERASE_LABEL,
  SHADOW_LIST_NOTE,
  SHADOW_LIST_SKIP_LABEL,
  SHADOW_LIST_TITLE,
  SHADOW_OPEN_SAVED_LABEL,
  SHADOW_OPEN_SHADOW_LABEL,
  shadowDialogNote,
  shadowListRowLabel,
} from '@features/office/office-shadow';
import {
  AGENT_ASK_LABELS,
  AGENT_ASK_NOTE_MORE,
  AGENT_ASK_TITLE,
  agentAskNote,
  type AgentAnswer,
  type AgentTarget,
} from '@features/agent/agent-gate';
import {
  parsePlaceRect,
  PLACE_RECT_KEYS,
  PLACE_RECT_LABELS,
  type PlaceRectInput,
  type PlaceRectKey,
  type PlaceRectValue,
} from '@features/markdown/place-rect';
import { PLACE_TEMPLATES, type PlaceTemplateId } from '@features/markdown/place-template';
import { buildIconPalette, isTableIcon } from './icon-palette';
import { diffLineEl } from './diff-line';
import { setTipTitle } from './tooltip';
import { applyNoAutoFix } from './settings/sync-e2e';
import { markPrimary } from './icons';

export type DialogAnswer = 'ok' | 'cancel';

/**
 * 🔴 **確認の本文の上に出す、行ごとのちがい**(#1231 段②。元ファイルへ書き戻す前)。
 *
 * ⚠ 字(`summary` / `more`)は**呼び側が組む** ── ここは並べるだけ(何と何を比べているかを
 *   知っているのは呼び側である)。行の描き方は履歴の面と同じ `diffLineEl`(新しい描画器を作らない)。
 * ⚠ `rows` が空でも**描く**(「違いはありません」という言い切りが `summary` に出る)。
 */
export interface ConfirmDiff {
  /** 1 行目 ── 何のちがいか / 違いが無いこと。 */
  readonly summary: string;
  /** 見せる行(畳み `gap` を含む)。 */
  readonly rows: readonly DiffRow[];
  /** 長くて切ったときの末尾の 1 行(「…ほか N 行」)。切っていなければ `null`。 */
  readonly more: string | null;
}

export interface ConfirmOptions {
  /** 受ける側のボタンの字。⚠ **何が起きるか**を書く(「はい」にしない)。 */
  okLabel?: string;
  /** 取り消す側の字。 */
  cancelLabel?: string;
  /**
   * 受ける側を**危険色**にするか(削除・掃除など戻しにくい操作)。
   * ⚠ 既定は `false` ── 色は情報にだけ使う(不可侵指示「地は無彩色」)。
   */
  danger?: boolean;
  /** 本文の上に行ごとのちがいを出す(#1231 段②)。 */
  diff?: ConfirmDiff | undefined;
}

/** この器が使う region 名。⚠ **test / smoke はここだけを見る**。 */
export const DIALOG_REGION = 'app-dialog';

/**
 * 題名の `id`(#720)。`aria-labelledby` は **`id` しか受けない**ので、
 * `data-pkc-field` とは別に 1 つ要る。
 * ⚠ **前置きを付ける** ── user の本文の見出しにも `id` が振られるので、
 *   素の字にすると同じ document で重複しうる(ヘルプの面が本文を描く)。
 */
export const DIALOG_TITLE_ID = 'pkc3-dialog-title';

interface Frame {
  dialog: HTMLDialogElement;
  title: HTMLElement;
  body: HTMLElement;
  ok: HTMLButtonElement;
  cancel: HTMLButtonElement;
}

/**
 * 器は **1 つだけ**作って使い回す。
 * ⚠ 開くたびに作り直すと、閉じるアニメーションの途中で参照が入れ替わり、
 *   `returnValue` を取り違える(器を捨てない規律)。
 */
let frame: Frame | null = null;

/**
 * 🔴 **順番に出す**(#299 段⑤。着地前レビュー R7)。
 *
 * ⚠ 段① は「既に開いていたら**待たずに取り消しを返す**」形にしていた ── 2 枚重ねると
 *   下の 1 枚が答えを失って永久に待つ、を避けるためである。**その心配は正しいが、
 *   出した答えが間違っていた** ── 実際に起きるのは「**頼んだ操作が黙って捨てられる**」
 *   ほうだった:
 *   ① 設定の「使っていない添付を消す」を押す(走査は worker で数秒かかる)
 *   ② 走査の間に一覧へ戻ってノートを削除 → 確認が開く
 *   ③ 走査が終わって整理の確認が呼ばれる → **開いているので即 `cancel`** →
 *      `runExplicitPurge` は無言で return ── 帯にも画面にも 1 行も出ない
 *   ④ 知らせるだけの `alert` はもっと悪く、**断りの理由が丸ごと消える**
 * 🔑 **native の `confirm` は直列だった**(レンダラごと止めるので、そもそも重ならない)。
 *   置き換えるなら**そこも真似る** ── 器は 1 つのまま、**出す順番を 1 本の鎖にする**。
 * ⚠ だから「2 枚目は捨てる」規則は要らなくなる(構造として重ならない)。
 */
let chain: Promise<unknown> = Promise.resolve();
let pending = 0;

/**
 * ⚠ **空いているときは同期で開く。** 待ち行列にすると 1 マイクロタスク遅れるが、
 *   それは**押した瞬間に開かない**ということである ── 素のまま起動は
 *   `window.open` を user の操作の続きで呼ぶ必要があり(transient activation)、
 *   間に微少な遅れが挟まると弾かれる実装系がある。**重なったときだけ**並ばせる。
 */
function enqueue<T>(run: () => Promise<T>): Promise<T> {
  // ⚠ 前が転んでも列は進める(`run, run`)── 1 つの例外で以後が永久に止まらないように
  const started = pending === 0 ? run() : chain.then(run, run);
  pending += 1;
  const settle = (): void => {
    pending -= 1;
  };
  chain = started.then(settle, settle);
  return started;
}

/**
 * いま自前のダイアログが開いているか。
 * 🔑 **近道キーの門がこれを読む**(`binder.ts` の `onShortcut`)── 判定を 2 か所に
 *   書くと、片方だけ直した日に片方だけ死ぬ(CLAUDE.md §7)。
 */
export function isAppDialogOpen(): boolean {
  return frame !== null && frame.dialog.open && frame.dialog.isConnected;
}

/**
 * 🔴 **ダイアログが閉じてから `run` を呼ぶ**(開いていなければすぐ呼ぶ)。
 *
 * ⚠ `close` の聞き手は、器が `showModal` するときに登録した「焦点を返す」ものが先に走る
 *   (`once` で後から足すので順番が決まっている)── 呼ばれた時点で焦点は元の欄に戻っている。
 * 🔑 行の入力欄はダイアログが開いている間は確定を見送る(`row-swap.ts`)ので、その確定を
 *   待ってから続きを撃ちたい呼び側が使う。
 */
export function whenAppDialogClosed(run: () => void): void {
  if (frame === null || !frame.dialog.open) {
    run();
    return;
  }
  frame.dialog.addEventListener('close', run, { once: true });
}

/**
 * 🔴 **ダイアログの外(暗い地)を押したか**。
 * ⚠ `target === dialog` だけでは、ダイアログ自身の余白・行間を押しても「外」と読んで取り消していた。
 *   暗い地を押すと target は `<dialog>` になるが、座標は枠の外である ──
 *   target が `<dialog>` で、かつ座標が枠の外のときだけ外と読む。
 */
export function clickedOutsideDialog(ev: MouseEvent, dialog: HTMLElement): boolean {
  if (ev.target !== dialog) return false;
  const r = dialog.getBoundingClientRect();
  return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
}

/**
 * 🔴 **器の置き場は最上位の root**(host が編集中の窓などの中にあっても、その中へ置かない)。
 * ⚠ 窓の中に置くと、窓が組み直されたとき開いたままの `<dialog>` が `close` されずに消え、
 *   待つ側が永久に解決されず、以後のダイアログ・近道キーが全部死ぬ。
 */
function mountOf(host: HTMLElement): HTMLElement {
  return host.closest<HTMLElement>('[data-pkc-slot="root"]') ?? host.ownerDocument.body;
}

function ensureFrame(host: HTMLElement): Frame {
  const mount = mountOf(host);
  if (frame !== null && mount.contains(frame.dialog)) return frame;
  const dialog = document.createElement('dialog');
  dialog.setAttribute('data-pkc-region', DIALOG_REGION);
  const title = document.createElement('h2');
  title.setAttribute('data-pkc-field', 'dialog-title');
  /**
   * 🔴 **開いた瞬間に「何のダイアログか」を読み上げる**(#720)。
   *
   * ⚠ `showModal()` は焦点を器の中(取り消しのボタン)へ移すので、読み上げは
   *   **「やめる、ボタン」から始まる** ── 題名を名乗らないと、user は
   *   *何を*やめるのか分からないまま押すことになる(削除の確認でこれは危ない)。
   * 🔑 器は**使い回す**(開くたびに作り直さない)ので、id もここで 1 度だけ振る。
   * ⚠ id は `data-pkc-*` ではなく本物の `id` が要る ── `aria-labelledby` は
   *   **id しか受けない**。⚠ 綴りは user の本文と衝突しない形にする
   *   (`pkc3-` 前置き。本文の見出しの slug は素の字である)。
   */
  title.id = DIALOG_TITLE_ID;
  dialog.setAttribute('aria-labelledby', DIALOG_TITLE_ID);
  const body = document.createElement('p');
  body.setAttribute('data-pkc-field', 'dialog-body');
  const row = document.createElement('div');
  row.setAttribute('data-pkc-region', 'dialog-buttons');
  /**
   * ⚠ **取り消しが先、受けるのが後**(macOS / GNOME の並び)。
   * ⚠ どちらも `type="button"` ── `<form method="dialog">` を使うと
   *   **Enter で先頭のボタンが暗黙に押される**ので、削除が Enter 1 つで通る。
   */
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.setAttribute('data-pkc-field', 'dialog-cancel');
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.setAttribute('data-pkc-field', 'dialog-ok');
  row.append(cancel, ok);
  dialog.append(title, body, row);
  mount.append(dialog);
  frame = { dialog, title, body, ok, cancel };
  return frame;
}

/** 差分の塊(`ConfirmDiff` の見た目)。⚠ 読むだけ ── 押せる物を置かない。 */
function diffBlock(diff: ConfirmDiff): HTMLElement {
  const box = document.createElement('div');
  box.setAttribute('data-pkc-field', 'dialog-diff');
  const summary = document.createElement('div');
  summary.setAttribute('data-pkc-field', 'dialog-diff-summary');
  summary.textContent = diff.summary;
  box.append(summary);
  if (diff.rows.length > 0) {
    const list = document.createElement('ul');
    list.setAttribute('data-pkc-field', 'dialog-diff-rows');
    for (const row of diff.rows) list.append(diffLineEl(row));
    box.append(list);
  }
  if (diff.more !== null) {
    const more = document.createElement('div');
    more.setAttribute('data-pkc-field', 'dialog-diff-more');
    more.textContent = diff.more;
    box.append(more);
  }
  return box;
}

/**
 * 確認を出して、答えを返す。
 *
 * ⚠ **重なったら順番に出す**(上の `enqueue` を見よ)── 捨てない。
 */
export function confirmInApp(
  host: HTMLElement,
  message: string,
  opts: ConfirmOptions = {},
): Promise<DialogAnswer> {
  // ⚠ 器は**自分の番が来てから**掴む ── 待っている間に面ごと作り直されうる
  return enqueue(() => {
    const f = ensureFrame(host);
    f.title.textContent = '確認';
    // ⚠ 差分が無いときは今までと**同じ 1 行**(`textContent` だけ)── 他の確認の描き方を変えない
    f.body.textContent = message;
    if (opts.diff !== undefined) {
      f.body.textContent = '';
      f.body.append(diffBlock(opts.diff), document.createTextNode(message));
    }
    f.ok.textContent = opts.okLabel ?? 'はい';
    f.cancel.textContent = opts.cancelLabel ?? 'やめる';
    if (opts.danger === true) f.ok.setAttribute('data-pkc-danger', '');
    else f.ok.removeAttribute('data-pkc-danger');
    f.cancel.hidden = false;
    return open(f, 'cancel');
  });
}

/**
 * 🔴 **確認に、見つかった物の一覧を添える**(#1966 4-5 ── 書き出す前の点検)。器・列・取り消しは `confirmInApp` と同じ。
 * ⚠ 一覧の行は `textContent` で出す(題名を HTML にしない)。
 */
export function confirmListInApp(
  host: HTMLElement,
  lead: string,
  items: readonly string[],
  opts: ConfirmOptions = {},
): Promise<DialogAnswer> {
  return enqueue(() => {
    const f = ensureFrame(host);
    f.title.textContent = '確認';
    f.body.textContent = '';
    const p = document.createElement('p');
    p.textContent = lead;
    const ul = document.createElement('ul');
    ul.setAttribute('data-pkc-field', 'dialog-list');
    for (const it of items) {
      const li = document.createElement('li');
      li.textContent = it;
      ul.append(li);
    }
    f.body.append(p, ul);
    f.ok.textContent = opts.okLabel ?? 'はい';
    f.cancel.textContent = opts.cancelLabel ?? 'やめる';
    if (opts.danger === true) f.ok.setAttribute('data-pkc-danger', '');
    else f.ok.removeAttribute('data-pkc-danger');
    f.cancel.hidden = false;
    return open(f, 'cancel');
  });
}

/**
 * 確認を出して、答えと**チェック欄の入れ具合**を返す(#1652 3 ── 「残りも同じにする」)。
 *
 * ⚠ 器・列・取り消しの扱いは `confirmInApp` と**同じ**(`Escape` / 「やめる」= `cancel`)。
 *   違うのは本文の下にチェック欄が 1 つ付くことだけ。
 */
export function confirmCheckInApp(
  host: HTMLElement,
  message: string,
  opts: ConfirmOptions & { readonly checkLabel: string },
): Promise<{ readonly answer: DialogAnswer; readonly checked: boolean }> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = '確認';
    f.body.textContent = '';
    f.body.append(document.createTextNode(message));
    const label = document.createElement('label');
    label.setAttribute('data-pkc-field', 'dialog-check-label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.setAttribute('data-pkc-field', 'dialog-check');
    label.append(box, document.createTextNode(opts.checkLabel));
    f.body.append(document.createElement('br'), label);
    f.ok.textContent = opts.okLabel ?? 'はい';
    f.cancel.textContent = opts.cancelLabel ?? 'やめる';
    if (opts.danger === true) f.ok.setAttribute('data-pkc-danger', '');
    else f.ok.removeAttribute('data-pkc-danger');
    f.cancel.hidden = false;
    const answer = await open(f, 'cancel');
    return { answer, checked: box.checked };
  });
}

/**
 * 🔴 **チェック欄をいくつか並べて聞く**(#2090 ② ── 添付 HTML ウィジェットの追加権限)。
 *
 * ⚠ 器・列・取り消しの扱いは `confirmInApp` と**同じ**(背面の操作の抑止・重なったら順番・`Escape` / 「やめる」= `cancel`・
 *   閉じた後のフォーカス復帰)── 違うのは本文の下にチェック欄が並ぶことだけ。
 * ⚠ 字はすべて `textContent`(HTML にしない)。
 * @returns 答えと、欄ごとの入れ具合(`items` と同じ並び)
 */
export function confirmChecksInApp(
  host: HTMLElement,
  opts: {
    readonly title: string;
    readonly lead: string;
    readonly items: readonly {
      readonly id: string;
      readonly label: string;
      readonly description?: string;
      readonly checked: boolean;
    }[];
    /** 欄の下に添える注記(1 行ずつ)。 */
    readonly notes?: readonly string[];
    readonly okLabel?: string;
    readonly cancelLabel?: string;
  },
): Promise<{ readonly answer: DialogAnswer; readonly checked: Readonly<Record<string, boolean>> }> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = opts.title;
    f.body.textContent = '';
    const lead = document.createElement('p');
    lead.textContent = opts.lead;
    f.body.append(lead);
    const boxes: [string, HTMLInputElement][] = [];
    for (const it of opts.items) {
      const label = document.createElement('label');
      label.setAttribute('data-pkc-field', 'dialog-check-label');
      label.setAttribute('data-pkc-check-id', it.id);
      label.style.display = 'block';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = it.checked;
      box.setAttribute('data-pkc-field', 'dialog-check');
      box.setAttribute('data-pkc-check-id', it.id);
      const name = document.createElement('strong');
      name.textContent = it.label;
      label.append(box, document.createTextNode(' '), name);
      if (it.description !== undefined && it.description !== '') {
        const d = document.createElement('small');
        d.style.display = 'block';
        d.textContent = it.description;
        label.append(d);
      }
      f.body.append(label);
      boxes.push([it.id, box]);
    }
    if (opts.notes !== undefined && opts.notes.length > 0) {
      const ul = document.createElement('ul');
      ul.setAttribute('data-pkc-field', 'dialog-notes');
      for (const n of opts.notes) {
        const li = document.createElement('li');
        li.textContent = n;
        ul.append(li);
      }
      f.body.append(ul);
    }
    f.ok.textContent = opts.okLabel ?? '保存';
    f.cancel.textContent = opts.cancelLabel ?? 'やめる';
    f.ok.removeAttribute('data-pkc-danger');
    f.cancel.hidden = false;
    const answer = await open(f, 'cancel');
    const checked: Record<string, boolean> = {};
    for (const [id, box] of boxes) checked[id] = box.checked;
    return { answer, checked };
  });
}

/**
 * 🔴 **1 行の字を聞く**(`window.prompt` の置き換え。#633 段③ ── スタックの題名)。
 *
 * ⚠ `confirmInApp` と同じ器・同じ列(重なったら順番に出す)。
 * ⚠ 空のまま受けたら **`initial` へ落とす**(空の題名のノートを作らない)── ただし
 *   `initial` も空なら空を返す(呼び手が決める)。
 * ⚠ `Enter` で受ける ── 1 行の欄なので、打ち終わって Enter は「決めた」の意味である
 *   (`isComposing` の間は拾わない ── 変換確定の Enter で決めてしまう)。
 *
 * @returns 打った字(前後の空白は落とす)。`Escape` / 「やめる」なら `null`
 */
export function promptInApp(
  host: HTMLElement,
  opts: {
    readonly title: string;
    /** 欄の上に出す 1 行(何を聞いているか)。 */
    readonly label: string;
    readonly initial?: string;
    readonly okLabel?: string;
    /**
     * 🔴 **戻しにくい操作の受けボタンを危険色にする**(#986 段③で足した)。
     *
     * ⚠ 直す前は `confirmInApp` にだけ在り、ここに無かった ── その結果
     *   **入れ物ごと捨てる「捨てる」**が、日付を挿入小窓の「入れる」と
     *   **見た目で 1 ドットも区別が付かなかった**(1 件消すより重い操作のほうが、
     *   警告が弱いという逆転)。
     * 🔑 「地は無彩色、色は情報にだけ使う」(不可侵指示)── いちばん情報として
     *   使うべき瞬間に使っていないのが誤りだった。
     */
    readonly danger?: boolean;
  },
): Promise<string | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = opts.title;
    f.body.textContent = '';
    const label = document.createElement('label');
    label.setAttribute('data-pkc-field', 'prompt-label');
    label.textContent = opts.label;
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pkc-field', 'prompt-input');
    input.value = opts.initial ?? '';
    label.append(input);
    f.body.append(label);
    input.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      f.ok.click();
    });
    f.ok.textContent = opts.okLabel ?? '決める';
    if (opts.danger === true) f.ok.setAttribute('data-pkc-danger', '');
    else f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = false;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;
    const answered = open(f, 'cancel');
    input.focus();
    input.select();
    const answer = await answered;
    if (answer !== 'ok') return null;
    const typed = input.value.trim();
    return typed === '' ? (opts.initial ?? '') : typed;
  });
}

/**
 * 知らせるだけ(`window.alert` の置き換え)。
 * ⚠ ボタンは 1 つ ── 取り消す先が無いのに「やめる」を出さない。
 * 🔴 **知らせるものは絶対に捨てない** ── 断りの理由(「他のタブで編集中です」等)は
 *   これでしか届かない。重なったら順番に出す。
 */
export function alertInApp(host: HTMLElement, message: string): Promise<DialogAnswer> {
  return enqueue(() => {
    const f = ensureFrame(host);
    f.title.textContent = 'お知らせ';
    f.body.textContent = message;
    f.ok.textContent = '閉じる';
    f.ok.removeAttribute('data-pkc-danger');
    // ⚠ **消さずに隠す**(器を捨てない)── 消すと次の確認で作り直しになる
    f.cancel.hidden = true;
    return open(f, 'ok');
  });
}

/** 回復キーを保存するファイルの名前 / 中身(`recoveryKeyFileText`)。 */
export const RECOVERY_KEY_FILE_NAME = 'pkc3-recovery-key.txt';
export function recoveryKeyFileText(recoveryKey: string): string {
  return [
    'PKC3 回復キー(端末間の同期の暗号化)',
    '',
    recoveryKey,
    '',
    'パスフレーズを忘れたときに、このキーで暗号化キーを開き直せます。',
    'このファイルは安全な場所に保管してください(パスワードマネージャーなど)。第三者に渡さないでください。',
    '',
  ].join('\n');
}

/**
 * 🔴 **回復キーを 1 度だけ見せて、打ち直してもらう**(#2000 段 4b-B。user 裁定: 画面に 1 度だけ表示 + テキストファイルで保存 + 打ち直して確認)。
 *
 * - 回復キー(等幅・選べる字)/ 「テキストファイルに保存」/ 打ち直しの欄。**打ち直しが合うまで「完了」を押せない**
 *   (大文字小文字・ハイフン・空白は問わない)。
 * - `Escape`・「やめる」= 設定をやめる(`'cancel'`)。⚠ 回復キーはこの窓の中にだけ在る ── 閉じたら DOM から消し、どこにも保存しない。
 * - 保存は Blob + `revokeObjectURL`(`downloadBlob`)。
 * @param same 打ち直しが合っているか(`sameRecoveryKey`。判断は features の 1 本)
 */
export function confirmRecoveryKeyInApp(
  host: HTMLElement,
  recoveryKey: string,
  same: (shown: string, typed: string) => boolean,
  save: (name: string, text: string) => void,
): Promise<DialogAnswer> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = '回復キーを保存してください';
    f.body.textContent = '';
    const note = document.createElement('span');
    note.setAttribute('data-pkc-field', 'recovery-note');
    note.textContent =
      'パスフレーズを忘れたときの回復キーです。この画面で見せるのは 1 度だけで、PKC3 は保存しません。テキストファイルに保存するか、別の安全な場所に記録してください。';
    const key = document.createElement('code');
    key.setAttribute('data-pkc-field', 'recovery-key');
    key.textContent = recoveryKey;
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.setAttribute('data-pkc-field', 'recovery-save');
    saveBtn.textContent = 'テキストファイルに保存';
    saveBtn.title = `${RECOVERY_KEY_FILE_NAME} として書き出します`;
    const onSave = (): void => save(RECOVERY_KEY_FILE_NAME, recoveryKeyFileText(recoveryKey));
    saveBtn.addEventListener('click', onSave);
    const label = document.createElement('label');
    label.setAttribute('data-pkc-field', 'recovery-retype-label');
    label.textContent = '確認のため、回復キーをもう一度入力してください(大文字小文字・ハイフンは問いません)';
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pkc-field', 'recovery-retype');
    input.autocomplete = 'off';
    input.spellcheck = false;
    label.append(input);
    const match = document.createElement('span');
    match.setAttribute('data-pkc-field', 'recovery-match');
    match.setAttribute('aria-live', 'polite');
    f.body.append(note, key, saveBtn, label, match);
    f.ok.textContent = '完了';
    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = false;
    f.ok.disabled = true;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;
    const update = (): void => {
      const typed = input.value;
      const good = typed.trim() !== '' && same(recoveryKey, typed);
      f.ok.disabled = !good;
      match.textContent = typed.trim() === '' ? '' : good ? '一致しました' : '一致しません';
      match.setAttribute('data-pkc-state', typed.trim() === '' ? 'none' : good ? 'ok' : 'caution');
    };
    input.addEventListener('input', update);
    input.addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      if (!f.ok.disabled) f.ok.click();
    });
    const answered = open(f, 'cancel');
    input.focus();
    try {
      return await answered;
    } finally {
      // ⚠ 回復キーをこの窓に残さない(閉じたら DOM から消す)/ 他のダイアログの「受ける」を殺さない
      saveBtn.removeEventListener('click', onSave);
      input.value = '';
      f.body.textContent = '';
      f.ok.disabled = false;
    }
  });
}

/** 引き継ぎの窓の部品(`data-pkc-field` を振った要素)。 */
function setupEl<K extends keyof HTMLElementTagNameMap>(tag: K, field: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.setAttribute('data-pkc-field', field);
  if (text !== undefined) el.textContent = text;
  return el;
}
function setupButton(field: string, text: string, title: string): HTMLButtonElement {
  const b = setupEl('button', field, text);
  b.type = 'button';
  b.title = title;
  return b;
}
export const SYNC_SETUP_E2E_LABEL = '暗号化(E2E)のパスフレーズも一緒に渡す';
export const SYNC_SETUP_E2E_CAUTION =
  'パスフレーズも暗号文に入ります。暗号文と合言葉の両方を手に入れた人は、同期の中身を読めます。暗号文と合言葉は別の道で渡し(たとえば暗号文は AirDrop、合言葉は画面を見て入力)、使い終わったら消してください。';

/** 「他の端末へ設定を渡す」の窓の口(包む・コピー・保存は呼び側が持つ)。 */
export interface GiveSyncSetupOptions {
  /** 自動で作った合言葉(この窓に 1 度だけ出す。閉じたら捨てる)。 */
  passcode: string;
  /** この接続は中身を暗号化するか(偽ならパスフレーズの欄を出さない)。 */
  e2e: boolean;
  /** 包む(同梱するパスフレーズ。無ければ `null`)。返すのは暗号文の字とファイルの中身。 */
  seal(e2ePassphrase: string | null): Promise<{ text: string; fileText: string }>;
  copy(text: string, done: string): void;
  /** ファイルを渡す(共有シート / ダウンロード)。返すのは結果の字。⚠ 押した操作の中で呼ぶ。 */
  saveFile(fileText: string): Promise<string>;
  /** ファイルのボタンの字(共有シートで渡せる端末なら「ファイルを共有」)。 */
  fileLabel: string;
}

/**
 * 🔴 **他の端末へ同期の設定を渡す窓**(#2146 段 1)── 合言葉(自動で作る)を見せ、暗号文を「ファイル」か「コピー」で渡す。
 *
 * - 暗号化は窓を開いたとき・パスフレーズの欄を変えたときに先に済ませる ── 押した瞬間に共有シート・コピーを撃てる
 *   (iPhone は押した操作の続きでしか共有シート・クリップボードを許さない。押してから暗号化を待つと断られる)。
 * - 🔴 合言葉・パスフレーズ・暗号文は**この窓の中にだけ**在る ── 閉じたら欄を空にし、DOM から消す。どこにも保存しない。
 */
export function giveSyncSetupInApp(host: HTMLElement, o: GiveSyncSetupOptions): Promise<DialogAnswer> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = '他の端末へ同期の設定を渡す';
    f.body.textContent = '';
    const note = setupEl(
      'span',
      'sync-setup-note',
      '保管先の接続先と認証情報を、この合言葉で暗号化して渡します。受け取る端末で「他の端末から引き継ぐ」を押し、暗号文(ファイルか字)と合言葉を入れてください。',
    );
    const code = setupEl('code', 'sync-setup-passcode', o.passcode);
    const copyCode = setupButton('sync-setup-copy-passcode', '合言葉をコピー', '合言葉をクリップボードにコピーします');
    const parts: HTMLElement[] = [note, code, copyCode];
    const e2eBox = setupEl('input', 'sync-setup-e2e');
    e2eBox.type = 'checkbox';
    const passInput = setupEl('input', 'sync-setup-e2e-passphrase');
    passInput.type = 'password';
    passInput.placeholder = '暗号化のパスフレーズ';
    applyNoAutoFix(passInput, 'off');
    const e2eWrap = setupEl('span', 'sync-setup-e2e-wrap');
    if (o.e2e) {
      const label = setupEl('label', 'sync-setup-e2e-label');
      label.append(e2eBox, document.createTextNode(SYNC_SETUP_E2E_LABEL));
      const caution = setupEl('span', 'sync-setup-e2e-caution', SYNC_SETUP_E2E_CAUTION);
      caution.setAttribute('data-pkc-state', 'caution');
      e2eWrap.append(passInput, caution);
      e2eWrap.hidden = true;
      parts.push(label, e2eWrap);
    }
    const status = setupEl('span', 'sync-setup-status');
    status.setAttribute('aria-live', 'polite');
    const fileBtn = setupButton('sync-setup-file', o.fileLabel, '暗号文を .pkc3-sync-setup.json として渡します(iPhone・Mac では AirDrop・iCloud Drive などの共有の画面)');
    const copyBtn = setupButton('sync-setup-copy', '暗号文をコピー', '暗号文の字をコピーします。メモやメッセージに貼って、受け取る端末で貼り付けてください');
    const row = setupEl('span', 'sync-setup-actions');
    row.append(fileBtn, copyBtn);
    parts.push(row, status);
    f.body.append(...parts);
    f.ok.textContent = '閉じる';
    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = false;
    f.ok.disabled = false;
    f.cancel.hidden = true;

    let ready: { text: string; fileText: string } | null = null;
    let gen = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const setReady = (on: boolean): void => {
      fileBtn.disabled = !on;
      copyBtn.disabled = !on;
    };
    const reseal = async (): Promise<void> => {
      const my = ++gen;
      ready = null;
      setReady(false);
      const withPass = o.e2e && e2eBox.checked;
      if (withPass && passInput.value === '') {
        status.textContent = 'パスフレーズを入れてください';
        return;
      }
      status.textContent = '暗号化しています…';
      try {
        const got = await o.seal(withPass ? passInput.value : null);
        if (my !== gen) return; // 古い回(欄が変わった)の結果は使わない
        ready = got;
        setReady(true);
        status.textContent = withPass ? '準備ができました(パスフレーズも入っています)' : '準備ができました';
      } catch (e) {
        if (my !== gen) return;
        status.textContent = `暗号化できませんでした: ${e instanceof Error ? e.message : String(e)}`;
      }
    };
    const later = (): void => {
      if (timer !== null) clearTimeout(timer);
      ready = null;
      setReady(false);
      timer = setTimeout(() => {
        timer = null;
        void reseal();
      }, 400);
    };
    const onCopyCode = (): void => o.copy(o.passcode, '合言葉をコピーしました');
    const onCopy = (): void => {
      if (ready !== null) o.copy(ready.text, '暗号文をコピーしました');
    };
    const onFile = (): void => {
      if (ready === null) return;
      void o.saveFile(ready.fileText).then((t) => {
        status.textContent = t;
      });
    };
    const onToggle = (): void => {
      e2eWrap.hidden = !e2eBox.checked;
      if (e2eBox.checked) passInput.focus();
      void reseal();
    };
    copyCode.addEventListener('click', onCopyCode);
    copyBtn.addEventListener('click', onCopy);
    fileBtn.addEventListener('click', onFile);
    e2eBox.addEventListener('change', onToggle);
    passInput.addEventListener('input', later);
    const answered = open(f, 'ok');
    void reseal();
    try {
      return await answered;
    } finally {
      gen += 1;
      if (timer !== null) clearTimeout(timer);
      ready = null;
      copyCode.removeEventListener('click', onCopyCode);
      copyBtn.removeEventListener('click', onCopy);
      fileBtn.removeEventListener('click', onFile);
      e2eBox.removeEventListener('change', onToggle);
      passInput.removeEventListener('input', later);
      // 🔴 合言葉・パスフレーズ・暗号文をこの窓に残さない
      passInput.value = '';
      f.body.textContent = '';
      f.cancel.hidden = false;
    }
  });
}

/** 「他の端末から引き継ぐ」の窓の口。 */
export interface TakeSyncSetupOptions {
  /** 暗号文(字・ファイルの中身)と合言葉で開き、接続まで進める。返すのは結果(`ok` が偽なら窓を閉じずに字を出す)。 */
  adopt(raw: string, passcode: string): Promise<{ ok: boolean; text: string }>;
}

/**
 * 🔴 **他の端末から同期の設定を引き継ぐ窓**(#2146 段 1)── ファイルを選ぶか暗号文を貼り、合言葉を入れて「引き継ぐ」。
 * - 開けなかった(合言葉違い・壊れた字)ときは窓を閉じずに理由を出す(打ち直せる)。
 * - 🔴 合言葉・暗号文は閉じたら欄から消す。
 */
export function takeSyncSetupInApp(host: HTMLElement, o: TakeSyncSetupOptions): Promise<DialogAnswer> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = '他の端末から同期の設定を引き継ぐ';
    f.body.textContent = '';
    const note = setupEl(
      'span',
      'sync-setup-note',
      '渡す側の端末の「他の端末へ設定を渡す」で作った暗号文(.pkc3-sync-setup.json のファイルか、コピーした字)と、その画面に出ている合言葉を入れてください。',
    );
    const fileLabel = setupEl('label', 'sync-setup-file-label', 'ファイルを選ぶ');
    const file = setupEl('input', 'sync-setup-file-input');
    file.type = 'file';
    file.accept = '.json,application/json,text/plain';
    fileLabel.append(file);
    const textLabel = setupEl('label', 'sync-setup-text-label', 'または暗号文を貼り付け');
    const text = setupEl('textarea', 'sync-setup-text');
    text.rows = 3;
    text.placeholder = 'pkc3-setup:v1:…';
    applyNoAutoFix(text, 'off');
    textLabel.append(text);
    const codeLabel = setupEl('label', 'sync-setup-passcode-label', '合言葉');
    const code = setupEl('input', 'sync-setup-passcode-input');
    code.type = 'text';
    code.placeholder = 'XXXX-XXXX-XXXX-XXXX-XXXX';
    applyNoAutoFix(code, 'off');
    code.inputMode = 'text';
    codeLabel.append(code);
    const go = setupButton('sync-setup-adopt', '引き継ぐ', '暗号文を合言葉で開き、保管先に接続して同期を始めます');
    markPrimary(go);
    const status = setupEl('span', 'sync-setup-status');
    status.setAttribute('aria-live', 'polite');
    f.body.append(note, fileLabel, textLabel, codeLabel, go, status);
    f.ok.textContent = '引き継ぐ';
    f.ok.hidden = true;
    f.ok.removeAttribute('data-pkc-danger');
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;
    let busy = false;
    const update = (): void => {
      go.disabled = busy || text.value.trim() === '' || code.value.trim() === '';
    };
    const onFile = (): void => {
      const picked = file.files?.[0];
      if (picked === undefined) return;
      void picked.text().then(
        (t) => {
          text.value = t;
          status.textContent = `「${picked.name}」を読みました`;
          update();
        },
        () => {
          status.textContent = 'ファイルを読めませんでした';
        },
      );
    };
    const onGo = (): void => {
      if (go.disabled) return;
      busy = true;
      update();
      status.textContent = '開いて、保管先に接続しています…';
      void o.adopt(text.value, code.value).then(
        (r) => {
          busy = false;
          status.textContent = r.text;
          status.setAttribute('data-pkc-state', r.ok ? 'ok' : 'caution');
          update();
          if (r.ok) f.ok.click(); // 閉じる(答え = ok)
        },
        (e: unknown) => {
          busy = false;
          status.textContent = e instanceof Error ? e.message : String(e);
          status.setAttribute('data-pkc-state', 'caution');
          update();
        },
      );
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      onGo();
    };
    file.addEventListener('change', onFile);
    text.addEventListener('input', update);
    code.addEventListener('input', update);
    code.addEventListener('keydown', onKey);
    go.addEventListener('click', onGo);
    update();
    const answered = open(f, 'cancel');
    try {
      return await answered;
    } finally {
      file.removeEventListener('change', onFile);
      text.removeEventListener('input', update);
      code.removeEventListener('input', update);
      code.removeEventListener('keydown', onKey);
      go.removeEventListener('click', onGo);
      // 🔴 合言葉・暗号文を窓に残さない
      text.value = '';
      code.value = '';
      f.body.textContent = '';
      f.ok.hidden = false;
    }
  });
}

/**
 * 開いて、閉じるまで待つ。
 *
 * ⚠ **`close` を 1 か所で受ける** ── ボタン・`Escape`・外からの `close()` の
 *   どれで閉じても、待っている側は必ず 1 回だけ解決される。
 * @param onDismiss `Escape` など「押さずに閉じた」ときの答え
 */
function open(f: Frame, onDismiss: DialogAnswer): Promise<DialogAnswer> {
  return new Promise<DialogAnswer>((resolve) => {
    /**
     * 🔴 **答えは `returnValue` に持たせない**(2026-08-21 の変異試験で判明)。
     *
     * ⚠ `<dialog>.returnValue` は **`close()` しても残る**のが仕様だが、
     *   **happy-dom は素の `close()` で空に戻す**(実測:
     *   `close('ok')` → `'ok'` / 開き直しても `'ok'` / 素の `close()` → `''`)。
     *   つまり「前回の答えを持ち越す」という**実ブラウザだけの壊れ方**が
     *   **unit からは永久に見えない** ── 変異試験で実際に生き延びた
     *   (CLAUDE.md §3「stub が実装より正しいとバグが隠れる」の、環境が
     *   **甘い**側の顔)。
     * 🔑 だから **1 回の呼び出しに閉じた局所変数**で持つ ── 持ち越しは
     *   **構造として起こりえなくなる**(規則を足すのではなく、場所を変える)。
     */
    let answer: DialogAnswer | null = null;
    /**
     * 🔴 **焦点を借りたら返す**(2026-08-21、段② で実際に踏んだ)。
     *
     * ⚠ `showModal()` は焦点を**ダイアログの中へ移す**。native の `confirm` は
     *   閉じたときに勝手に戻してくれるが、`<dialog>` は**戻さない**。
     * ⚠ 実害は「押した後に鍵が死ぬ」形で出た ── ファイラは**組み直す直前に
     *   「表の中に焦点があったか」を見て**戻す作りなので、焦点がダイアログに
     *   居ると `null` と判定され、削除後に焦点が `body` へ落ちて
     *   **Backspace も Delete も Ctrl+A も効かなくなる**。
     * 🔑 **器の側で戻す** ── 呼び出し 8 面それぞれに後始末を書くと、
     *   1 つ書き忘れた面だけが死ぬ(CLAUDE.md §7)。
     * ⚠ 戻すのは**続きを撃つ前** ── 後にすると、続きが起こす再描画のときに
     *   まだダイアログに焦点が在ることになり、同じ穴に落ちる。
     */
    const focusedBefore = f.dialog.ownerDocument.activeElement;
    /**
     * 🔴 **節点が消えても「どの面に居たか」は残す**(#299 段⑤。着地前レビュー R8)。
     *
     * ⚠ 上の戻しは**要素の同一性**で書いてある ── 待っている間に面ごと組み直されると
     *   `isConnected === false` になって**誰も戻さない**。
     * ⚠ そして面の側の持ち越しも働かない ── `filer.ts` は「組み直す**直前**に
     *   焦点が面の中にあったか」で判定するので、焦点がダイアログに居る間は
     *   `null` と読む(2 ペインはそもそも持ち越しを持たない)。
     * ⚠ native の `confirm` はレンダラごと止めるので**この窓は無かった**ものである。
     * 🔑 だから面(region)を控えて、消えていたらそこへ返す ── 「消えた行へ
     *   焦点を当てにいかない」は保ったまま、**鍵が死ぬ**のだけを防ぐ。
     */
    const regionBefore =
      focusedBefore instanceof HTMLElement ? focusedBefore.closest('[data-pkc-region]') : null;
    // 🔴 元の焦点が右クリックメニューの項目なら、メニューが畳む先(行など)を控える
    const menuBack =
      focusedBefore instanceof Element ? contextMenuReturnTarget(focusedBefore) : null;
    const done = (): void => {
      f.ok.removeEventListener('click', onOk);
      f.cancel.removeEventListener('click', onCancel);
      f.dialog.removeEventListener('close', onClose);
      // ⚠ 消えていたら**面へ**返す(消えた行そのものへ焦点を当てにはいかない)
      if (focusedBefore instanceof HTMLElement && focusedBefore.isConnected)
        focusedBefore.focus();
      else if (menuBack !== null && menuBack.isConnected) menuBack.focus();
      else if (regionBefore instanceof HTMLElement && regionBefore.isConnected)
        // ⚠ `tabindex="-1"` も**焦点は当てられる**(タブで辿れないだけ)── 除くと
        //    2 ペイン(器も行も -1)で 1 つも見つからず、`body` へ落ちたままになる
        (regionBefore.hasAttribute('tabindex')
          ? regionBefore
          : (regionBefore.querySelector<HTMLElement>('[tabindex]') ?? regionBefore)
        ).focus();
      resolve(answer ?? onDismiss);
    };
    const onOk = (): void => {
      answer = 'ok';
      f.dialog.close();
    };
    /**
     * ⚠ **`'cancel'` の記録は、いまは無くても同じ結果になる**(確認の `onDismiss` が
     *   `'cancel'` だから)── 2026-08-21 の変異試験で**等価変異**と分かった。
     * 🔑 それでも残すのは、**2 つのボタンを対称にして `onDismiss` から独立させる**
     *   ため。ここを消すと「取り消した」と「押さずに閉じた」が同じ経路になり、
     *   将来 `onDismiss` を変えた瞬間に**取り消しの意味が黙って変わる**。
     * ⚠ だからここを消す変異が生き延びても、test の穴ではない。
     */
    const onCancel = (): void => {
      answer = 'cancel';
      f.dialog.close();
    };
    // ⚠ ボタン・`Escape`・外からの `close()` の**どれで閉じても 1 回だけ**解決する
    const onClose = (): void => done();
    f.ok.addEventListener('click', onOk);
    f.cancel.addEventListener('click', onCancel);
    f.dialog.addEventListener('close', onClose);
    f.dialog.showModal();
    /**
     * 🔴 **開いたまま節点が外されたら、取り消しとして閉じる**。外された `<dialog>` には `close` が
     *   飛ばないので、待つ側が永久に解決されず列が詰まる。置き場を最上位にしても、root ごとの
     *   組み直しなど外される道が残るため、ここでも受ける。
     */
    const watch = new MutationObserver(() => {
      if (f.dialog.isConnected) return;
      watch.disconnect();
      if (f.dialog.open) f.dialog.close();
      else onClose();
    });
    watch.observe(f.dialog.ownerDocument, { childList: true, subtree: true });
    f.dialog.addEventListener('close', () => watch.disconnect(), { once: true });
    // 🔑 焦点は**取り消す側**へ ── 戻しにくい操作で Enter が事故にならない
    (f.cancel.hidden ? f.ok : f.cancel).focus();
  });
}

/**
 * 🔴 **日付を挿入する道具**(user 指示 2026-08-23)。
 *
 * > 「**日付の記法としては入力がめんどくさいから、日付と時刻を簡単に入力できるし、
 * > ついてくるツールとか用意されてもいいかも。アイデアはすごくいいと思うけど足りない**」
 *
 * ## なぜ格子を自作しないのか
 *
 * 中身は **`<input type="date">` / `<input type="time">`** である。⚠ 自作の格子に
 * すると、端末のピッカー・キーボード操作・地域ごとの書式・IME の扱いを**全部
 * 作り直す**ことになる ── CLAUDE.md §10 の裏返しで、**native が「ついでに」
 * 提供している性質**を捨てないほうが強い。
 *
 * ## なぜ近道は「押したら入る」ではなく「日付欄に入る」なのか
 *
 * ⚠ 押した瞬間に閉じる形にすると、**時刻を足したい人が必ず 1 回やり直す**
 * (「明日」を押した → 閉じた → 時刻が無い → もう一度開く)。
 * 🔑 近道は**日付欄を埋めるだけ**にして、確定の口を **「入れる」1 つ**に保つ ──
 *   マウスだけで 2 押し、鍵なら「近道 → Enter」で終わる。
 *
 * ## 返す形
 *
 * `{ date, time }`(時刻は空なら `null`)。⚠ **記法の字は組み立てない** ──
 * 組み立ては `formatLineDate` 1 本(`features/schedule/line-date.ts`)である。
 * ここが字を作ると、読む形と書く形が 2 か所で決まる(CLAUDE.md §7)。
 *
 * ## 🔴 時刻の欄は、**受け取る相手のときだけ**出す(#865、2026-09-13)
 *
 * ⚠ この小窓は口が 2 つある ── **本文の行に入れる**(`insert-date`。時刻を
 *   `@2026-08-25 14:00` として**本当に書く**)と、**ノート 1 件に付ける**
 *   (`set-entry-date`。frontmatter の `date:` で、**時刻を持てない**)。
 * 🔴 直す前は**どちらにも時刻の欄を出していた**ので、後者で `14:00` と打って
 *   「入れる」を押すと、受け手が `picked.time` を**黙って捨てていた** ──
 *   打った字が何も言わずに消える、この repo がいちばん嫌う形である。
 * 🔑 **捨てるのは正しい**(書く先が無い)── 間違っているのは、**捨てる物を
 *   user に打たせていること**のほうである。だから**出さない**。
 * ⚠ 既定は `true` ── 既存の呼び側(本文の行)の意味を 1 バイトも変えない。
 */
export interface PickedDate {
  /** `YYYY-MM-DD`。 */
  readonly date: string;
  /** `HH:MM`。空欄なら `null`。 */
  readonly time: string | null;
  /**
   * 🔴 **終了時刻**(`HH:MM`。#2153 段 2)。`withEndTime` で開いたときだけ値が入りうる。
   * ⚠ 時刻が空・終了が開始より後でないなら `null`(読む側が幅として読まない字を返さない)。
   * ⚠ 省略可 ── 既存の呼び側は `date` / `time` だけを読む。
   */
  readonly endTime?: string | null;
}

export function pickDateInApp(
  host: HTMLElement,
  now: Date,
  /** ⚠ 近道の表は features 側が持つ(画面の並びと規則を 2 か所に書かない)。 */
  shortcuts: readonly { id: string; label: string }[],
  toDate: (id: string, now: Date) => string,
  /**
   * 時刻の欄を出すか(#865)。⚠ **受け取る相手のときだけ `true`** ──
   * 出したのに捨てる形にしない(上の docstring)。
   */
  opts: {
    readonly withTime?: boolean;
    /**
     * 開いた時点で日付欄に入れておく値(#1635 項 2)。⚠ 省略 = 今日。**空文字は「空のまま開く」**
     *   (予定の欄が空のとき、開いただけで今日が入ると「日付なし」が選べなくなる)。
     */
    readonly initialDate?: string;
    /**
     * 開いた時点で時刻欄に入れておく値(`HH:MM`)。⚠ 省略 = 空。ノートの前書きに時刻が既にあるとき、
     *   空で開くと「日付だけ変えて OK」が時刻を黙って消すので、現在値を入れて開く(台帳 #1852 指摘 2)。
     */
    readonly initialTime?: string;
    /**
     * 日付を空にして「日付を挿入」を押したとき、`null`(やめた)ではなく**空の日付**を返すか。
     * ⚠ 予定の「日付なしで足す」道を、この小窓を通っても残すため(片道にしない)。既定 `false`。
     */
    readonly allowEmpty?: boolean;
    /**
     * 🔴 **終了時刻の欄と所要時間の近道(+30分 / +1時間 / +2時間 / 終了なし)を出す**(#2153 段 2)。
     * ⚠ `withTime` のときだけ効く。開始時刻が空の間は押せない(始まりの無い幅は書けない)。既定 `false`。
     */
    readonly withEndTime?: boolean;
    /** 開いた時点で終了時刻欄に入れておく値(`HH:MM`)。⚠ `withEndTime` のときだけ。 */
    readonly initialEndTime?: string;
    /** 窓の題名(既定「日付を挿入」)。 */
    readonly title?: string;
    /** 確定ボタンの字(既定「日付を挿入」)。 */
    readonly okLabel?: string;
  } = {},
): Promise<PickedDate | null> {
  const withTime = opts.withTime !== false;
  const withEnd = withTime && opts.withEndTime === true;
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = opts.title ?? '日付を挿入';
    // ⚠ 前の中身は捨てる(確認は `textContent` を上書きするので、逆向きも要る)
    f.body.textContent = '';

    const date = document.createElement('input');
    date.type = 'date';
    date.setAttribute('data-pkc-field', 'pick-date');
    // 🔑 開いた時点で**今日**が入っている ── いちばん多い答えを既に選んである
    date.value = opts.initialDate ?? toDate('today', now);
    const time = document.createElement('input');
    time.type = 'time';
    time.setAttribute('data-pkc-field', 'pick-time');
    if (withTime && opts.initialTime !== undefined) time.value = opts.initialTime;

    for (const s of shortcuts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-pkc-field', 'pick-shortcut');
      btn.setAttribute('data-pkc-shortcut', s.id);
      btn.textContent = s.label;
      /**
       * ⚠ **閉じない。日付欄を埋めるだけ**(上の docstring)。
       * ⚠ そして**押した手応えを出す** ── 埋まったことが画面で分からないと、
       *   user は「押しても何も起きない」と読む(欄の値は小さくて見落とす)。
       */
      btn.addEventListener('click', () => {
        date.value = toDate(s.id, now);
        for (const other of f.body.querySelectorAll('[data-pkc-field="pick-shortcut"]'))
          other.removeAttribute('data-pkc-selected');
        btn.setAttribute('data-pkc-selected', '');
      });
      f.body.append(btn);
    }
    const dateLabel = document.createElement('label');
    dateLabel.append(document.createTextNode('日付 '), date);
    f.body.append(dateLabel);
    const end = document.createElement('input');
    end.type = 'time';
    end.setAttribute('data-pkc-field', 'pick-end-time');
    if (withEnd && opts.initialEndTime !== undefined) end.value = opts.initialEndTime;
    /** 所要時間の近道で選んだ分(開始を変えたら終了を引き直す)。手で終了を打ったら外す。 */
    let duration: number | null = null;
    const durationButtons: HTMLButtonElement[] = [];
    const endNote = document.createElement('span');
    endNote.setAttribute('data-pkc-field', 'pick-end-note');
    endNote.setAttribute('role', 'status');
    const markSelected = (field: string, btn: HTMLButtonElement | null): void => {
      for (const other of f.body.querySelectorAll(`[data-pkc-field="${field}"]`)) other.removeAttribute('data-pkc-selected');
      if (btn !== null) btn.setAttribute('data-pkc-selected', '');
    };
    /** 開始時刻が変わった・終了を打ったあとの後始末(開始が空なら終了も空。終了は開始より後に限る)。 */
    const syncEnd = (): void => {
      if (!withEnd) return;
      const hasStart = time.value !== '';
      for (const b of durationButtons) b.disabled = !hasStart;
      end.disabled = !hasStart;
      endNote.textContent = '';
      if (!hasStart) {
        end.value = '';
        duration = null;
        markSelected('pick-duration', null);
        return;
      }
      if (duration !== null) end.value = endTimeAfter(time.value, duration) ?? '';
      else if (end.value !== '' && !isScheduleTimeSpan(time.value, end.value)) {
        // ⚠ 黙って捨てない ── 外したことを窓の中で言う
        end.value = '';
        endNote.textContent = '終了は開始より後の時刻にしてください';
      }
    };
    const row = (field: string): HTMLSpanElement => {
      const r = document.createElement('span');
      r.setAttribute('data-pkc-field', field);
      return r;
    };
    if (withTime) {
      // 🔴 時刻の近道(#2153 段 2)── 押すと時刻欄が埋まる。閉じない。`+1時間` は日をまたげば日付欄も動かす
      const times = row('pick-time-shortcuts');
      for (const s of TIME_SHORTCUTS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-pkc-field', 'pick-time-shortcut');
        btn.setAttribute('data-pkc-shortcut', s.id);
        btn.textContent = s.label;
        btn.addEventListener('click', () => {
          const v = shortcutTime(s.id, now);
          time.value = v.time ?? '';
          if (v.date !== null) date.value = v.date;
          markSelected('pick-time-shortcut', btn);
          syncEnd();
        });
        times.append(btn);
      }
      f.body.append(times);
      const timeLabel = document.createElement('label');
      // ⚠ 「任意」と書く ── 空欄で通ることが分からないと、user は何か入れようとする
      timeLabel.append(document.createTextNode('時刻(任意) '), time);
      f.body.append(timeLabel);
      time.addEventListener('input', () => {
        markSelected('pick-time-shortcut', null);
        syncEnd();
      });
    }
    if (withEnd) {
      // 🔴 所要時間の近道(#2153 段 2)── 開始時刻から終了時刻を 1 押しで決める
      const durs = row('pick-durations');
      for (const d of DURATION_SHORTCUTS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-pkc-field', 'pick-duration');
        btn.setAttribute('data-pkc-shortcut', d.id);
        btn.textContent = d.label;
        btn.addEventListener('click', () => {
          if (time.value === '') return;
          duration = d.minutes;
          if (d.minutes === null) end.value = '';
          markSelected('pick-duration', btn);
          syncEnd();
        });
        durationButtons.push(btn);
        durs.append(btn);
      }
      f.body.append(durs);
      const endLabel = document.createElement('label');
      endLabel.append(document.createTextNode('終了時刻(任意) '), end);
      f.body.append(endLabel, endNote);
      end.addEventListener('change', () => {
        duration = null;
        markSelected('pick-duration', null);
        syncEnd();
      });
      syncEnd();
    }

    f.ok.textContent = opts.okLabel ?? '日付を挿入';
    f.ok.removeAttribute('data-pkc-danger');
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;

    /**
     * ⚠ **`open()` の中は同期で `showModal()` まで走る**(`new Promise` の
     *   executor は同期)ので、返った直後に焦点を移せる。
     * 🔑 確認と違って焦点は**日付欄**へ ── ここは戻しにくい操作ではないし、
     *   開いた直後にやることは「日を決める」だからである。
     */
    const answered = open(f, 'cancel');
    date.focus();
    const answer = await answered;
    if (answer !== 'ok') return null;
    // ⚠ 日付が空なら**入れない**(空の記法を本文へ挿すと、読めない字が残る)
    // ⚠ 欄を出していないときは **`null` で返す**(器に残った値を拾わない)
    const picked = withTime && time.value !== '' ? time.value : null;
    if (date.value === '') return opts.allowEmpty === true ? { date: '', time: null } : null;
    if (!withEnd) return { date: date.value, time: picked };
    const endTime = picked !== null && end.value !== '' && isScheduleTimeSpan(picked, end.value) ? end.value : null;
    return { date: date.value, time: picked, endTime };
  });
}

/**
 * 🔴 **雛形を一覧から選ぶ**(#196 / B-2 段②-b)。
 *
 * ⚠ **押した行がそのまま答え**である ── 「選ぶ → 入れる」の 2 段にしない。
 *   選ぶ以外にこの器ですることが無いので、確定のボタンを置くと**必ず 2 回押させる**
 *   だけになる(`pickDateInApp` が 2 段なのは、日付を選んだ後に**時刻を足せる**からで、
 *   ここには足す物が無い)。だから受ける側のボタンは**隠す**。
 * ⚠ ただし閉じ方は器の 1 本を通す(`f.ok.click()`)── `Escape` / 「やめる」/ 行、
 *   どれで閉じても**焦点を返す後始末が 1 か所**で走る(CLAUDE.md §10 ③)。
 *
 * @param note 一覧の上に出す 1 行(切ったときの断り等)。空なら出さない
 * @returns 選んだ行。`Escape` / 「やめる」なら `null`
 */
export function pickSnippetInApp(
  host: HTMLElement,
  choices: readonly SnippetChoice[],
  note: string,
): Promise<SnippetChoice | null> {
  return pickRowInApp(host, {
    title: 'テンプレートを挿入',
    field: 'pick-snippet',
    indexAttr: 'data-pkc-snippet-index',
    note,
    /**
     * ⚠ 字は「**題名**(短縮語)」── 短縮語を書いてある雛形は、ここで
     *   **覚え直せる**(次からは `Tab` で呼べる)。組み込みには短縮語が無いので
     *   題名だけ。
     */
    rows: choices.map((choice, i) => {
      // 🔴 区分が変わる所に見出しを置く(#2119 A-4)── 自分のテンプレート / 記法 / サンプルを見分けられるように
      const group = snippetGroupOf(choice);
      const prev = i > 0 ? snippetGroupOf(choices[i - 1]!) : null;
      return {
        label:
          choice.kind === 'snippet' && choice.abbr !== ''
            ? `${choice.title}(${choice.abbr})`
            : choice.title,
        value: choice,
        // 🔴 サンプルは 1 行の構成概要を添える(選ぶ前に中身が分かる)
        ...(choice.kind === 'sample' ? { hint: choice.summary } : {}),
        ...(group !== prev ? { groupBefore: SNIPPET_GROUP_LABELS[group] } : {}),
      };
    }),
  });
}

/**
 * 🔴 **テンプレートを選んで、新しいノートを作る**(#1645 項目 4)。
 *
 * ⚠ 器は `pickSnippetInApp` と同じ 1 本(`pickRowInApp`)。違うのは題名と、
 *   **自分のテンプレートだけ**を並べること(組み込みの表・図は「本文に挿す物」で、
 *   ノートの中身にはならない)。
 * @returns 選んだテンプレートの lid。`Escape` / 「やめる」/ 外なら `null`
 */
export interface TemplatePick {
  /** 🔴 サンプルか自分のテンプレートか(#2002)。⚠ 文字の頭では見分けない ── 自分のノートの lid と名前がぶつかるので、別の欄で持つ。 */
  readonly sample: boolean;
  /** サンプルなら id、自分のテンプレートなら lid。 */
  readonly key: string;
}

export function pickTemplateNoteInApp(
  host: HTMLElement,
  items: readonly { readonly lid: string; readonly title: string; readonly abbr: string }[],
  note: string,
  /** 🔴 組み込みのサンプル(#2002)。自分のテンプレートの後ろに、区切りを挟んで並べる。 */
  samples: readonly { readonly label: string; readonly id: string }[] = [],
): Promise<TemplatePick | null> {
  return pickRowInApp(host, {
    title: 'テンプレートから作る',
    field: 'pick-template-note',
    indexAttr: 'data-pkc-template-note-index',
    note,
    rows: [
      ...items.map((s) => ({
        label: s.abbr !== '' ? `${s.title}(${s.abbr})` : s.title,
        value: { sample: false, key: s.lid },
      })),
      ...samples.map((s, i) => ({
        label: s.label,
        value: { sample: true, key: s.id },
        ...(i === 0 && items.length > 0 ? { separatorBefore: true as const } : {}),
      })),
    ],
  });
}

/**
 * 🔴 **図の種類を選ぶ**(#528 案 B。user 裁定 2026-09-04)。
 *
 * ⚠ 器は雛形の一覧と**同じ 1 本**(`pickRowInApp`)── 「押した行がそのまま答え」
 *   「`Escape` / やめる / 外を押すと `null`」「焦点を返す」が 2 つの一覧で
 *   食い違わないようにする(CLAUDE.md §7)。
 * ⚠ 何が並ぶかは `features/markdown/text-ops.ts` の `DIAGRAM_CHOICES` が正本 ──
 *   ここは字と id を受け取って並べるだけ。
 *
 * @returns 選んだ雛形の id。`Escape` / 「やめる」/ 外なら `null`
 */
export function pickDiagramInApp(
  host: HTMLElement,
  choices: readonly { readonly id: string; readonly label: string }[],
): Promise<string | null> {
  return pickRowInApp(host, {
    title: '図を挿入',
    field: 'pick-diagram',
    indexAttr: 'data-pkc-diagram-index',
    note: '',
    rows: choices.map((c) => ({ label: c.label, value: c.id })),
  });
}

/**
 * 🔴 **HTML ツールのテンプレートを選ぶ**(v4.0 Phase 2 / PR-08)。器は図の種類と同じ 1 本(`pickRowInApp`)。
 * ⚠ 何が並ぶかは `features/markdown/widget-templates.ts` の `WIDGET_TEMPLATES` が正本。
 *
 * @returns 選んだテンプレートの `baseId`。`Escape` / 「やめる」/ 外なら `null`
 */
export function pickWidgetTemplateInApp(
  host: HTMLElement,
  choices: readonly { readonly id: string; readonly label: string; readonly hint?: string }[],
): Promise<string | null> {
  return pickRowInApp(host, {
    title: 'HTML ツール',
    field: 'pick-widget-template',
    indexAttr: 'data-pkc-widget-template-index',
    note: '選んだツールをカーソルの位置に入れます。ツールの状態は「ノートへ保存」でノートに書き残せます',
    rows: choices.map((c) => ({ label: c.label, value: c.id, ...(c.hint !== undefined ? { hint: c.hint } : {}) })),
  });
}

/**
 * 🔴 **注意書きのブロックの種類を選ぶ**(#425)。器は図の種類と同じ 1 本(`pickRowInApp`)。
 * ⚠ 何が並ぶかは `features/markdown/text-ops.ts` の `CALLOUT_CHOICES` が正本。
 *
 * @returns 選んだ種類(`note` など)。`Escape` / 「やめる」/ 外なら `null`
 */
export function pickCalloutInApp(
  host: HTMLElement,
  choices: readonly { readonly id: string; readonly label: string }[],
): Promise<string | null> {
  return pickRowInApp(host, {
    title: '注意書き',
    field: 'pick-callout',
    indexAttr: 'data-pkc-callout-index',
    note: '',
    rows: choices.map((c) => ({ label: c.label, value: c.id })),
  });
}

/**
 * 🔴 **絵を並べた表から 1 つ選ぶ**(#857 段② = グループの目印 / #853 段① = 本文へ入れる)。
 *
 * ## ⚠ 器は 1 本。**違うのは題名と、先に言う字と、「なし」を出すかだけ**
 *
 * 🔑 2 つ目の小窓を書かない ── 矢印で移れること・外を押すとやめること・
 *   焦点を返すことが **2 か所に散る**と、次に絵の表を足した日に片方だけ古くなる
 *   (CLAUDE.md §7「同じ判定が複数の場所にある」)。
 * ⚠ 表そのものは `render/icon-palette.ts` の共有の 1 本(並び・「なし」・いま選んで
 *   いる物の示し方は、そちらが決める)。
 *
 * ## ⚠ 器の作法は「1 行選ぶ」と同じに揃える
 *
 * ⚠ 閉じ方は器の 1 本を通す(`f.ok.click()` / `f.cancel.click()`)── どこから閉じても
 *   **焦点を返す後始末が 1 か所**で走る(CLAUDE.md §10 ③)。
 * ⚠ **外(暗い地)を押したら「やめる」** ── 選ぶだけの器だからである。
 * ⚠ 受ける側のボタンは**隠す**(押した絵がそのまま答え)。消さずに隠す(器を捨てない)。
 */
interface IconPickSpec {
  /** 小窓の題名。 */
  readonly title: string;
  /** 表に書く `data-pkc-field`(探すための名前)。 */
  readonly field: string;
  /** 読み上げのための、この表の名前。 */
  readonly ariaLabel: string;
  /** いま付いている絵(本文へ入れるときは空)。 */
  readonly current: string;
  /** 先頭に「なし」を出すか。⚠ **入れる**ときは出さない(外す物が無い)。 */
  readonly withNone: boolean;
  /** 押す前に言う字。⚠ **後から知らせない**(やめる道が在るうちに書く)。 */
  readonly notes: readonly { readonly field: string; readonly text: string }[];
}

function pickIconFrom(host: HTMLElement, spec: IconPickSpec): Promise<string | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = spec.title;
    f.body.textContent = '';

    for (const n of spec.notes) {
      const line = document.createElement('p');
      line.setAttribute('data-pkc-field', n.field);
      line.textContent = n.text;
      f.body.append(line);
    }

    let chosen: string | null = null;
    const picks: HTMLButtonElement[] = [];
    const palette = buildIconPalette({
      current: spec.current,
      field: spec.field,
      ariaLabel: spec.ariaLabel,
      withNone: spec.withNone,
      each: (btn, name) => {
        picks.push(btn);
        btn.addEventListener('click', () => {
          chosen = name;
          // ⚠ 隠してあっても `click()` は届く(閉じ口を 1 本に保つための呼び方)
          f.ok.click();
        });
      },
    });
    f.body.append(palette);

    /**
     * 🔴 **矢印で絵を移れる**(2026-09-13。**置き換えで落としかけた**)。
     *
     * ⚠ ここは「1 行選ぶ」の器(`pickRowInApp`)から**表へ置き換えた**所である。
     *   あちらは `↑` `↓` で行を移れたが、**その性質は仕様書のどこにも無かった**ので、
     *   表に替えたときに**黙って落ちていた**(CLAUDE.md §10「置き換えられる側が
     *   "ついでに" 提供していた性質」)。
     * ⚠ 落ちると、鍵だけで使う人は **`Tab` を 49 回**押すことになる。
     * 🔑 表なので**横向きも受ける** ── `←` `↑` で前、`→` `↓` で次(並びは 1 本なので、
     *   折り返しは数えない ── 幅で変わる物を鍵の意味にしない)。
     * ⚠ `Enter` は書かない ── 焦点の在るボタンはブラウザが `click` にしてくれる
     *   (2 か所に書かない)。
     */
    const onArrow = (ev: KeyboardEvent): void => {
      const by =
        ev.key === 'ArrowDown' || ev.key === 'ArrowRight'
          ? 1
          : ev.key === 'ArrowUp' || ev.key === 'ArrowLeft'
            ? -1
            : 0;
      if (by === 0) return;
      const at = picks.findIndex((b) => b === f.dialog.ownerDocument.activeElement);
      if (at < 0) return;
      const next = picks[at + by];
      if (next === undefined) return;
      ev.preventDefault();
      next.focus();
    };
    const onOutside = (ev: MouseEvent): void => {
      // 🔑 暗い地を押すと `target` は `<dialog>` 自身になる(中身を押せば中身が target)
      if (clickedOutsideDialog(ev, f.dialog)) f.cancel.click();
    };
    f.dialog.addEventListener('keydown', onArrow);
    f.dialog.addEventListener('click', onOutside);

    f.ok.textContent = 'アイコンを挿入';
    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = true;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;

    const answered = open(f, 'cancel');
    /**
     * 🔑 焦点は**いま付いている絵**へ(無ければ先頭)── 開いた直後に
     *   「いま何が選ばれているか」が**焦点の位置でも分かる**。
     * ⚠ 字だけの行だった頃は先頭固定でよかったが、表では**どこに居るか**が要る。
     *
     * 🔴 **表に無い字が付いているときは、消しを 1 押しの所に置かない**
     *   (2026-09-13、着地前の動線レビュー)。
     *
     * ⚠ グループ用のノートは**普通のノート**なので、user は `appgroup.icon:` へ
     *   🧮 のような字を**直に書ける**(見出しにも出る)。
     * 🔴 その字は表の 49 種に無いので**どこにも枠が付かない** ── そこで焦点を
     *   先頭(=「なし」)へ置くと、**Enter を押しただけで 🧮 が消える**。
     *   ⚠ user は「何も選ばれていないから、このままでいい」と読んでいる。
     * 🔑 だから**やめる側へ焦点を置く** ── 何も起きないのが正しい既定である。
     * 🔑 そして**見えている物と食い違わないよう、字で言う**(呼び側が `notes` に足す)。
     */
    const at = picks.find((b) => b.getAttribute('aria-pressed') === 'true');
    if (at !== undefined) at.focus();
    else if (spec.current.trim() === '') picks[0]?.focus();
    else f.cancel.focus();
    const answer = await answered;
    // ⚠ 器に付けた物は**必ず外す** ── 器は使い回すので、外し忘れると
    //    次の確認でも矢印が絵を探しにいく
    f.dialog.removeEventListener('keydown', onArrow);
    f.dialog.removeEventListener('click', onOutside);
    // ⚠ 隠したままにしない ── 器は使い回すので、次の確認で受ける側が消える
    f.ok.hidden = false;
    return answer === 'ok' ? chosen : null;
  });
}

/**
 * 🔴 **グループの見出しの目印を選ぶ**(#857 段②、2026-09-13 に表へ差し替え)。
 *
 * ## user 裁定(2026-09-13)── **絵を並べた表にする**
 *
 * ⚠ 直す前は「1 行選ぶ」の汎用の器へ**字だけの行**を流していた ── タイル側は
 *   **絵の並んだ表**なので、**同じことをする 2 か所で見た目が違って**いた。
 *   ⚠ しかも**いま付いている絵に印が無く**、「何を選んでいるか」が画面から読めなかった。
 *
 * 🔑 いま付いている絵に枠(`aria-pressed`)は、表を共有したことで**そのまま付いてくる**。
 *
 * @returns 図案の名前。**空文字 = なし(外す)**。やめたら `null`
 */
export function pickAppGroupIconInApp(
  host: HTMLElement,
  groupName: string,
  current: string,
): Promise<string | null> {
  /**
   * 🔴 **副作用を、押す前に言う**(#857 段②。着地前の動線レビュー)。
   *
   * ⚠ 直す前は、選ぶと**グループ用のノートが 1 枚黙って増え**、「なし」にしても
   *   **黙って残った** ── 数日後にサイドバーで見覚えのない題名を見つけることになる。
   * ⚠ 「作ります」と言い切らない ── 既に在れば作らないので、**どちらでも嘘に
   *   ならない字**にする。
   */
  const notes = [
    {
      field: 'pick-group-icon-note',
      text: 'アイコンは、このグループ専用のノートに保存します(無ければ 1 枚作ります)。「なし」にしても、そのノートは残ります。',
    },
  ];
  /**
   * 🔴 **いま付いている字が、この表に無いことを言う**(同レビュー)。
   * ⚠ 言わないと、見出しには 🧮 が出ているのに小窓は「何も選ばれていない」顔をする
   *   ── **画面どうしが食い違う**。
   * ⚠ 出すのは**表に無いときだけ** ── いつも出すと、49 種から選んだ人にも
   *   読む必要のない 1 行が増える。
   */
  if (!isTableIcon(current)) {
    notes.push({
      field: 'pick-group-icon-odd',
      text: `いまは「${current.trim()}」が付いています。この表には無い字なので、どれにも枠が付いていません(選ぶと置き換わります)。`,
    });
  }
  return pickIconFrom(host, {
    title: `「${groupName}」のアイコンを選ぶ`,
    field: 'pick-group-icon',
    ariaLabel: `「${groupName}」のアイコンを選ぶ`,
    current,
    withNone: true,
    notes,
  });
}

/**
 * 🔴 **本文へ入れる図案を選ぶ**(#853 段①、2026-09-13)。
 *
 * > user 指示 2026-09-12:「**マテリアルデザインのアイコンはユーザーのメモ内でも
 * > 使用できるように動線を追加して欲しい**」
 *
 * ⚠ **「なし」を出さない** ── ここは**入れる**所なので、外す物が無い
 *   (要らなくなったら、入った字を消せばよい)。
 * 🔑 **入る字を先に言う**(user 裁定 2026-09-12 = A「書き方を案内する」)──
 *   押して入れた人が、次からは手でも打てる。
 *
 * @returns 図案の名前。やめたら `null`
 */
export function pickBodyIconInApp(host: HTMLElement): Promise<string | null> {
  return pickIconFrom(host, {
    title: 'アイコンを挿入',
    field: 'pick-body-icon',
    ariaLabel: '本文へ入れるアイコンを選ぶ',
    current: '',
    withNone: false,
    notes: [
      {
        field: 'pick-body-icon-note',
        text: '選ぶと、いまカーソルの位置に入ります。本文には :home: のような字で入るので、次からは手でも打てます。',
      },
    ],
  });
}

/**
 * 🔴 **表を持ち出す形を選ぶ**(#708 段①)。
 *
 * ⚠ 器は雛形・図の一覧と**同じ 1 本**(`pickRowInApp`)── 「押した行がそのまま答え」
 *   「`Escape` / やめる / 外を押すと `null`」「焦点を返す」を 3 つの一覧で
 *   食い違わせない(CLAUDE.md §7)。
 * ⚠ 何が並ぶかは `features/markdown/table-copy.ts` の `TABLE_COPY_CHOICES` が正本 ──
 *   ここは字と id を受け取って並べるだけ。
 *
 * @returns 選んだ形の id。`Escape` / 「やめる」/ 外なら `null`
 */
export function pickCopyFormatInApp(
  host: HTMLElement,
  choices: readonly {
    readonly id: string;
    readonly label: string;
    readonly separatorBefore?: boolean;
  }[],
): Promise<string | null> {
  return pickRowInApp(host, {
    /**
     * 🔴 **題名は「コピー」だけを名乗らない**(#708 裁定②、user 2026-09-06)。
     * ⚠ 指で触る端末には右クリックが無いので、この小窓が**表の形を変える唯一の入口**
     *   でもある ── 「この表をコピー」と書くと、そこに在る「書き換える」行が
     *   **題名と食い違って読めない**。
     * 🔴 **ただし、書き換える行が無い回は名乗らない**(着地前レビュー・動線 D5、
     *   2026-09-06)。⚠ その行は `:::` の囲みの中と**留めた枠**(実装 R1)では
     *   出ないので、題名だけが約束を残すと user は「壊れている」か
     *   「自分の押し方が悪い」と読む ── **在る物だけを名乗る**。
     * 🔑 判定は**並べる行そのもの**から採る(別の口に聞かない ── §7)。
     * ⚠ **「持ち出す」とは書かない**(user 裁定 2026-09-06)── マニュアルでの
     *   「持ち出す」は **PKC3 ごと / 設定を外へ出す**ことに 8 回使われていて、
     *   表 1 つには重すぎる(「書き出す」は 77 回)。しかも上の 5 つのうち 4 つは
     *   **クリップボードへのコピー**であって、持ち出しでも書き出しでもない。
     */
    title: choices.some((c) => c.separatorBefore === true)
      ? 'この表をコピー / 書き換える'
      : 'この表をコピー',
    field: 'pick-copy-format',
    indexAttr: 'data-pkc-copy-format-index',
    note: '',
    rows: choices.map((c) => ({
      label: c.label,
      value: c.id,
      ...(c.separatorBefore === true ? { separatorBefore: true } : {}),
    })),
  });
}

/**
 * 🔴 **`+++` で分かれたノートの PNG の保存の形を選ぶ**(#2132)。
 * ⚠ 器は `pickCopyFormatInApp` と同じ 1 本(`pickRowInApp`)── 押した行がそのまま答え、`Escape` / やめる / 外を押すと `null`。
 * ⚠ 並ぶ物と説明の字は `features/export/note-image.ts` が正本 ── ここは並べるだけ。
 */
export function pickNoteImagePagesInApp(host: HTMLElement, pages: number, joinable: boolean): Promise<NoteImagePagesChoice | null> {
  return pickRowInApp<NoteImagePagesChoice>(host, {
    title: 'PNG 画像で書き出す',
    field: 'pick-note-image-pages',
    indexAttr: 'data-pkc-note-image-pages-index',
    note: noteImagePagesNote(pages, joinable),
    rows: noteImagePagesChoices(pages, joinable).map((c) => ({ label: c.label, value: c.id })),
  });
}

/**
 * 🔴 **板のテンプレートを選ぶ**(#529 W4)。
 *
 * ⚠ 器は `pickCopyFormatInApp` と**同じ 1 本**(`pickRowInApp`)── 押した行がそのまま答え、
 *   `Escape` / やめる / 外を押すと `null`(何も置かない)。
 * ⚠ 何が並ぶかは `place-template.ts` の `PLACE_TEMPLATES` が正本 ── ここは並べるだけ。
 */
export function pickPlaceTemplateInApp(host: HTMLElement): Promise<PlaceTemplateId | null> {
  return pickRowInApp<PlaceTemplateId>(host, {
    title: 'テンプレートから付箋を置く',
    field: 'pick-place-template',
    indexAttr: 'data-pkc-place-template-index',
    note: '押した位置から置きます。置いた後は、1 枚ずつ動かせます。',
    rows: PLACE_TEMPLATES.map((t) => ({ label: `${t.label}(${t.note})`, value: t.id })),
  });
}

/**
 * 🔴 **枠の位置と大きさを数で入れる**(#529 W2「位置と大きさ…」)。
 *
 * 4 つの欄(x / y / 幅 / 高さ)に**いまの値**を入れて開く。「決める」で検め(`parsePlaceRect`)、
 * 通れば値を返し、通らなければ**窓を閉じずに**理由を出して、その欄へ焦点を戻す。
 * 「やめる」/ `Escape` / 外のクリックは `null`(何も書かない)。
 *
 * ⚠ 器は確認と同じ 1 つ(`promptInApp` と同じ作り)── 新しい部品を作らない。
 * ⚠ 欄は `type="text"`(`type="number"` にしない)── 全角数字(`１２０`)を打てなくなり、
 *   検めの理由(「整数で」)を出す前にブラウザが字を捨てる。
 * 🔑 検めは「決める」の click を**器の onOk より先に**受けて止める(`stopImmediatePropagation`)
 *   ── 閉じ口を 1 本に保ったまま、通らない間は閉じない。
 *
 * @param initial 欄に入れるいまの値(書かれていない札は空 = 空のまま決めれば変えない)
 */
export function pickPlaceRectInApp(
  host: HTMLElement,
  initial: PlaceRectInput,
): Promise<PlaceRectValue | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = '位置と大きさ';
    f.body.textContent = '';
    const inputs = new Map<PlaceRectKey, HTMLInputElement>();
    for (const key of PLACE_RECT_KEYS) {
      const label = document.createElement('label');
      label.textContent = PLACE_RECT_LABELS[key];
      const input = document.createElement('input');
      input.type = 'text';
      input.setAttribute('inputmode', 'numeric');
      input.setAttribute('data-pkc-field', 'place-rect-input');
      input.setAttribute('data-pkc-place-rect-key', key);
      input.value = initial[key];
      input.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
        ev.preventDefault();
        f.ok.click();
      });
      label.append(input);
      f.body.append(label);
      inputs.set(key, input);
    }
    const error = document.createElement('p');
    error.setAttribute('data-pkc-field', 'place-rect-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    f.body.append(error);

    let result: PlaceRectValue | null = null;
    const onValidate = (ev: Event): void => {
      const typed = {} as Record<PlaceRectKey, string>;
      for (const key of PLACE_RECT_KEYS) typed[key] = inputs.get(key)!.value;
      const parsed = parsePlaceRect(typed);
      if (parsed.ok) {
        result = parsed.rect;
        return;
      }
      // ⚠ 通らない間は閉じない(器の onOk に届かせない)
      ev.stopImmediatePropagation();
      error.textContent = parsed.error;
      error.hidden = false;
      inputs.get(parsed.key)!.focus();
    };
    f.ok.addEventListener('click', onValidate);
    f.ok.textContent = '決める';
    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = false;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;
    const answered = open(f, 'cancel');
    inputs.get('x')!.focus();
    inputs.get('x')!.select();
    const answer = await answered;
    f.ok.removeEventListener('click', onValidate);
    return answer === 'ok' ? result : null;
  });
}

/** グループにする窓に並べる 1 枚(`place-notation.ts` の `PlaceGroupItem` から窓が要る分だけ)。 */
export interface PlaceGroupChoice {
  /** 付箋の開き行の行番号(**生の body**)。窓はこの値をそのまま返す。 */
  readonly line: number;
  /** 付箋の最初の 1 行(空なら「(空の付箋)」と出す)。 */
  readonly label: string;
}

/**
 * 🔴 **付箋をグループにする窓**(#530 段⑤b。Gemini 裁定 2026-10-11 依頼 19 Q3)。
 *
 * 板の付箋が**最初の 1 行**と一緒にチェックつきで並ぶ。右クリックした付箋(`preLine`)には最初から ✓。
 * 「グループにする」で、チェックした付箋の行番号(並びは一覧の順)を返す。
 * 2 枚未満のときは**窓を閉じずに**理由を出す(1 枚だけのグループは作らない)。
 * 「やめる」/ `Escape` / 外のクリックは `null`(何も書かない)。
 *
 * ⚠ 器は確認と同じ 1 つ(`pickPlaceRectInApp` と同じ作り)── 新しい部品を作らない。
 * 🔑 検めは「決める」の click を**器の onOk より先に**受けて止める(`stopImmediatePropagation`)。
 * 🔑 Enter は焦点が欄(✓)にあるとき「決める」を押す ── ✓ は Space で切り替わる(ブラウザの既定)。
 */
export function pickPlaceGroupInApp(
  host: HTMLElement,
  items: readonly PlaceGroupChoice[],
  preLine: number,
): Promise<number[] | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = 'グループにする';
    f.body.textContent = '';
    const note = document.createElement('span');
    note.setAttribute('data-pkc-field', 'place-group-note');
    note.textContent = 'まとめる付箋を選びます。グループの付箋は、1 枚をドラッグすると全部が一緒に動きます。';
    f.body.append(note);
    const checks: Array<{ line: number; box: HTMLInputElement }> = [];
    for (const it of items) {
      const label = document.createElement('label');
      label.setAttribute('data-pkc-field', 'place-group-row');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('data-pkc-field', 'place-group-check');
      box.setAttribute('data-pkc-place-group-line', String(it.line));
      box.checked = it.line === preLine;
      box.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
        ev.preventDefault();
        f.ok.click();
      });
      const text = document.createElement('span');
      text.textContent = it.label === '' ? '(空の付箋)' : it.label;
      label.append(box, text);
      f.body.append(label);
      checks.push({ line: it.line, box });
    }
    const error = document.createElement('span');
    error.setAttribute('data-pkc-field', 'place-group-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    f.body.append(error);

    let result: number[] | null = null;
    const onValidate = (ev: Event): void => {
      const lines = checks.filter((c) => c.box.checked).map((c) => c.line);
      if (lines.length >= 2) {
        result = lines;
        return;
      }
      // ⚠ 通らない間は閉じない(器の onOk に届かせない)
      ev.stopImmediatePropagation();
      error.textContent = '2 枚以上の付箋にチェックを付けてください';
      error.hidden = false;
      (checks.find((c) => !c.box.checked) ?? checks[0])?.box.focus();
    };
    f.ok.addEventListener('click', onValidate);
    f.ok.textContent = 'グループにする';
    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = false;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;
    const answered = open(f, 'cancel');
    // 🔑 焦点は**最初のチェック**へ(キーボードだけで Space → Enter で決められる)
    (checks.find((c) => c.box.checked) ?? checks[0])?.box.focus();
    const answer = await answered;
    f.ok.removeEventListener('click', onValidate);
    return answer === 'ok' ? result : null;
  });
}

/**
 * 🔴 **繰り返しの回を動かすとき、1 回か全部かを聞く**(#855 決4。
 * user 裁定 2026-09-13「**1 回か全部か選択する(Outlook 模倣で OK)**」)。
 *
 * ## なぜ聞くのか
 *
 * ⚠ 動かす意味が **2 通り**あり、どちらかを勝手に選ぶと
 *   **もう片方を頼んだ user のデータが壊れる**。だから聞く。
 * 🔑 直す前は「**ドラッグでは動かせません**」と断っていた ──
 *   いちばん目につく予定が、いちばん動かせなかった。
 *
 * ## ⚠ 字は「画面で何が起きるか」で書く
 *
 * 「この回のみ」「シリーズ」のような内部の言い方をしない ──
 * **次の回がどうなるか**を行に書く(user 指示 2026-08-21)。
 *
 * @returns `'one'` = この回だけ / `'all'` = 全部 / `null` = やめる
 */
export function pickRepeatMoveInApp(
  host: HTMLElement,
  /** 何日ぶんずれるか(画面の字に出す)。 */
  days: number,
  /**
   * 🔴 **時間の目盛りで動かしたときの、動かした先の時刻の字**(`14:15〜15:15`。#855 段 B-1)。
   * ⚠ 日が同じ(`days === 0`)なら時刻だけを言う ── 「0 日あとへ」とは書かない。
   */
  clock: string | null = null,
  /**
   * 🔴 **以前に 1 回だけ動かした回の数**(#1163 の依頼 286 案 B)。1 件以上なら「全部動かす」でもそのまま残ることを先に言う。
   */
  movedBefore = 0,
): Promise<'one' | 'all' | null> {
  /**
   * ⚠ **向きを字にする**(「3 日後ろへ」)── 「3 日ずらす」だけだと
   *   前へか後ろへか読めない。0 日は呼び側が弾く(同じ日には落とせない)。
   */
  const dayWord = days > 0 ? `${days} 日あと` : `${-days} 日まえ`;
  const move = clock === null ? dayWord : days === 0 ? clock : `${dayWord}の ${clock}`;
  return pickRowInApp<'one' | 'all'>(host, {
    title: '繰り返しの予定を動かします',
    field: 'pick-repeat-move',
    indexAttr: 'data-pkc-repeat-move-index',
    note:
      `${move}へ動かします。次の回からはどうしますか。` +
      (movedBefore > 0
        ? ` 以前に 1 回だけ動かした回(${movedBefore} 件)は、「全部動かす」でもそのまま残ります。`
        : ''),
    rows: [
      { label: `この回だけ動かす(次の回からは元のまま)`, value: 'one' },
      { label: `全部動かす(以後ずっと ${move}へ)`, value: 'all' },
    ],
  });
}

/**
 * 🔴 **章 / コード枠の下書きが書きかけのまま、離れようとしたら聞く**
 * (#1044 段2、裁定 Q2 = A / 段3、§9 決定「章の欄とコード枠の欄は同じ 1 本の関数」)。
 *
 * ⚠ **「捨てて移る」は書けない**(user 裁定 2026-09-20。`ui-terms.ts` の
 *   `BANNED_TERMS` に「捨てる」が在る)── 「書きかけを消して移る」と、事実だけを言う。
 * ⚠ **`Escape` / 外を押す / 「移らない」は同じ意味**(= 移らない)── `pickRowInApp`
 *   の既定(外を押すと `null` = やめる)を活かすため、「移らない」も行の 1 つにする。
 * ⚠ **`field` / `indexAttr` は種類で分けない**(#1044 段3)── 章とコード枠の欄は
 *   同時に 1 つしか開かないので、器を 2 系統に増やす理由が無い(§7「判定を
 *   増やさない」)。字だけが `kind` で変わる。
 *
 * @param kind 既定 `'section'`(段2 の呼び手をそのまま通す ── 呼び方を変えない)。
 * @returns `'save'` / `'discard'` / `'stay'`(`Escape` / 外を押した回も `'stay'` に畳む
 *   ── 呼び手が `null` を別扱いする必要を無くす)
 */
export function pickSectionLeaveInApp(
  host: HTMLElement,
  kind: 'section' | 'code' = 'section',
): Promise<'save' | 'discard' | 'stay'> {
  const noun = kind === 'code' ? 'コード' : '章';
  return pickRowInApp<'save' | 'discard' | 'stay'>(host, {
    title: `書きかけの${noun}があります`,
    field: 'pick-section-leave',
    indexAttr: 'data-pkc-section-leave-index',
    note: '',
    rows: [
      { label: `${noun}を保存して移る`, value: 'save' },
      { label: '書きかけを消して移る', value: 'discard' },
      { label: '移らない', value: 'stay' },
    ],
  }).then((v) => v ?? 'stay');
}

/**
 * 🔴 **権限を許している添付 HTML ウィジェットを「HTML で保存」するとき、権限を持ち出すかを聞く**(#2162 §1)。
 *
 * 3 択:「権限なしで保存(推奨)」「付与中の権限を含めて保存」「やめる」。
 * 🔑 先頭(最初の焦点)は「権限なしで保存」── 押し損ねの `Enter` で権限を持ち出させない。
 * ⚠ `Escape` / 外を押す / 「やめる」は何も保存しない(`null`)。
 * @param grantedLabels 許している権限の表示名(`WIDGET_PERMISSION_LABELS[p].label`)
 * @returns `'strict'` = 権限なし / `'granted'` = 付与中の権限を含める / `null` = やめる
 */
export function pickWidgetExportPermissionsInApp(
  host: HTMLElement,
  grantedLabels: readonly string[],
): Promise<'strict' | 'granted' | null> {
  return pickRowInApp<'strict' | 'granted' | null>(host, {
    title: 'HTML で保存',
    field: 'pick-widget-export-permissions',
    indexAttr: 'data-pkc-widget-export-index',
    note: `このウィジェットには権限を許可しています: ${grantedLabels.join('・')}`,
    noteMore: '権限を含めて保存すると、ファイルを開いた人の環境でも外部の読み込み・通信が許可された状態で動きます。',
    rows: [
      { label: '権限なしで保存(推奨)', value: 'strict' },
      { label: '付与中の権限を含めて保存', value: 'granted' },
      { label: 'やめる', value: null, separatorBefore: true },
    ],
  }).then((v) => v ?? null);
}

/**
 * 🔴 **「Office で開く」を押したとき、保存していない編集の控えがあれば聞く**(#1228 段 2、裁定 Q1 = A)。
 *
 * ⚠ **既定の押し所は「保存していない編集を戻して開く」**(先頭の行に焦点が当たる)── 失う側を既定にしない。
 * ⚠ **`Escape` / 外を押す / 「やめる」は何も開かない**(`null`)── どちらの版で開くかを決めていない人に、
 *   片方を選ばせない(「保存済みの版で開く」は控えが消えるので、押し損ねの `Escape` で選ばれては困る)。
 * ⚠ 字は `features/office/office-shadow.ts`(裁定の字)── ここは並べるだけ。
 *
 * @returns `'shadow'` = 控えの版で開く / `'saved'` = 保存済みの版で開く(控えは消える)/ `null` = やめる
 */
export function pickOfficeShadowInApp(
  host: HTMLElement,
  at: number,
  now: number = Date.now(),
): Promise<'shadow' | 'saved' | null> {
  return pickRowInApp<'shadow' | 'saved'>(host, {
    title: SHADOW_DIALOG_TITLE,
    field: 'pick-office-shadow',
    indexAttr: 'data-pkc-office-shadow-index',
    note: shadowDialogNote(at, now),
    rows: [
      { label: SHADOW_OPEN_SHADOW_LABEL, value: 'shadow' },
      { label: SHADOW_OPEN_SAVED_LABEL, value: 'saved' },
    ],
  });
}

/**
 * 🔴 **Office を開くとき、保存していない文書(新しく作った文書など)の控えがあれば並べる**(依頼 367 A)。
 *
 * ⚠ **`Escape` / 外を押すは何も開かない**(`null`)── 「消す」を押し損ねの `Escape` で選ばせない。
 * ⚠ 消す行は最後に区切りを引いて離す(一覧の行と取り違えない)。字は `features/office/office-shadow.ts`。
 * @returns 開く文書の棚の名前 / スタート画面だけ開く / 全部消してスタート画面を開く / `null` = やめる
 */
export function pickOrphanShadowInApp(
  host: HTMLElement,
  orphans: readonly { readonly id: string; readonly at: number; readonly docName: string }[],
  now: number = Date.now(),
): Promise<OrphanShadowAnswer | null> {
  return pickRowInApp<OrphanShadowAnswer>(host, {
    title: SHADOW_LIST_TITLE,
    field: 'pick-office-shadow-list',
    indexAttr: 'data-pkc-office-shadow-list-index',
    note: SHADOW_LIST_NOTE,
    rows: [
      ...orphans.map((o) => ({
        label: shadowListRowLabel(o.docName, o.at, now),
        value: { kind: 'open', id: o.id } as OrphanShadowAnswer,
      })),
      { label: SHADOW_LIST_SKIP_LABEL, value: { kind: 'skip' }, separatorBefore: true },
      { label: SHADOW_LIST_ERASE_LABEL, value: { kind: 'erase' } },
    ],
  });
}

/**
 * 🔴 **ブラウザの AI がツールを呼んだとき、許すかを聞く**(#1407 段①。裁定「許可すれば渡す」)。
 *
 * 3 択:「この 1 回だけ」「常に許す」「許さない」。
 * ⚠ **`Escape` / 外を押す / 「許さない」は全部「許さない」**(`'deny'`)── 押し損ねで通さない。
 * 🔴 **最初の焦点は「許さない」**(取り消し側)── 打鍵の最中に出ると、続けて打った `Space` / `Enter` が
 *   先頭の行(通す側)を押してしまう。通す 2 つは、user が目で見て押す。
 * ⚠ 字は `features/agent/agent-gate.ts`。1 行目は**何を**しようとしているか(探す語 / 題名)と、
 *   読む側は「本文が AI の提供元へ送られます」。2 行目は「この 1 回だけ」の動き。
 * ⚠ 重なったら順番に出す(`pickRowInApp` の列)── 別のダイアログが開いていれば、閉じるのを待つ。
 * 🔴 `signal` が abort されたら(AI が依頼を取り消した)、待っている間は出さず、出ていれば閉じて
 *   「許さない」にする。
 */
export async function pickAgentGrantInApp(
  host: HTMLElement,
  target: AgentTarget,
  signal?: AbortSignal,
): Promise<AgentAnswer> {
  const chosen = await pickRowInApp<'once' | 'always' | 'block'>(host, {
    title: AGENT_ASK_TITLE,
    field: 'pick-agent-grant',
    indexAttr: 'data-pkc-agent-grant-index',
    note: agentAskNote(target),
    noteMore: AGENT_ASK_NOTE_MORE,
    cancelLabel: AGENT_ASK_LABELS.deny,
    focusCancel: true,
    ...(signal === undefined ? {} : { signal }),
    rows: [
      { label: AGENT_ASK_LABELS.once, value: 'once' },
      { label: AGENT_ASK_LABELS.always, value: 'always' },
      // 🔴 起動し直すまで、この相手の確認を出さずに断る(依頼 363)。台帳は変えない
      { label: AGENT_ASK_LABELS.block, value: 'block', separatorBefore: true },
    ],
  });
  return chosen ?? 'deny';
}

/** 「一覧から 1 行選ぶ」器の中身。⚠ `field` は行の `data-pkc-field`(test / smoke が見る)。 */
interface PickRowsSpec<T> {
  readonly title: string;
  readonly field: string;
  /** 行の何番目かを書く属性名(`data-pkc-…-index`)。 */
  readonly indexAttr: string;
  /** 一覧の上に出す 1 行。空なら出さない。 */
  readonly note: string;
  /** 取り消す側のボタンの字。既定は「やめる」。 */
  readonly cancelLabel?: string;
  /** `note` の下に出す 2 行目。省略 = 出さない。 */
  readonly noteMore?: string;
  /**
   * 🔴 最初の焦点を取り消し側へ置く。既定は先頭の行。
   * ⚠ 打鍵の最中に出るダイアログ(外から呼ばれるもの)は、先頭の行へ焦点を置くと
   *   続けて打った `Space` / `Enter` が通す側を押す。
   */
  readonly focusCancel?: boolean;
  /** abort されたら、待っている間は出さず、出ていれば閉じる(取り消した扱い)。 */
  readonly signal?: AbortSignal;
  readonly rows: readonly {
    readonly label: string;
    readonly value: T;
    /**
     * 🔴 **行の補足(短い 1 句)**(v4.2 PR-1)── 名前の右に控えめな字で出し、`title` にも載せる。
     *   省略 = 名前だけ(既存の一覧の見え方は変えない)。
     */
    readonly hint?: string;
    /**
     * 🔴 **この行の前に区切りを 1 本引く**(#708 裁定②)。既定は引かない。
     * ⚠ この器は**雛形 / 図 / 表の 3 つで使い回す**ので、既定で引くと
     *   区切りの要らない一覧にも線が出る。
     * 🔑 引くのは「**種類が変わる**」ところ ── 表の小窓では、持ち出す口の下に
     *   引いて、その下に**本文を書き換える口**を置く(やることが違う)。
     */
    readonly separatorBefore?: boolean;
    /**
     * 🔴 **この行の前に区分の見出しを置く**(#2119 A-4。テンプレートを挿入の一覧)。既定は置かない。
     * ⚠ 見出しは押せない字(焦点も `↑` `↓` も止まらない)── 行のボタンだけが選べる。
     */
    readonly groupBefore?: string;
  }[];
}

/**
 * 🔴 **一覧から 1 行選ぶ**(雛形 / 図 の共通の器)。
 *
 * ⚠ **押した行がそのまま答え** ── 確定のボタンは隠す(`pickSnippetInApp` の docstring)。
 * ⚠ 閉じ方は器の 1 本を通す(`f.ok.click()` / `f.cancel.click()`)── どこから閉じても
 *   **焦点を返す後始末が 1 か所**で走る(CLAUDE.md §10 ③)。
 *
 * 🔑 **`↑` `↓` で行を移れる**(#528 案 B)── 一覧は縦に読むものなので、
 *   `Tab` だけだと「やめる」まで回ってから戻ることになる。近道であって主の口ではない
 *   (マウスで押せば同じ)。⚠ `Enter` は書かない ── 焦点の在るボタンは
 *   ブラウザが `click` にしてくれる(2 か所に書かない)。
 * 🔑 **外(暗い地)を押したら「やめる」** ── 選ぶだけの器なので、外を押した人は
 *   「やめたい」のである。⚠ 確認(`confirmInApp`)には付けない ── あちらは
 *   **答えを要る**器で、押し損ねで削除の確認が消えると、頼んだ操作が黙って消える。
 */
function pickRowInApp<T>(host: HTMLElement, spec: PickRowsSpec<T>): Promise<T | null> {
  return enqueue(async () => {
    // 🔴 順番を待っている間に取り消されたなら、器を触らずに「選ばなかった」で返す
    if (spec.signal?.aborted === true) return null;
    const f = ensureFrame(host);
    f.title.textContent = spec.title;
    f.body.textContent = '';
    if (spec.note !== '') {
      const line = document.createElement('p');
      line.setAttribute('data-pkc-field', `${spec.field}-note`);
      line.textContent = spec.note;
      f.body.append(line);
    }
    if (spec.noteMore !== undefined) {
      const more = document.createElement('p');
      more.setAttribute('data-pkc-field', `${spec.field}-note-more`);
      more.textContent = spec.noteMore;
      f.body.append(more);
    }

    let chosen: T | null = null;
    const rows: HTMLButtonElement[] = [];
    for (const [index, row] of spec.rows.entries()) {
      if (row.separatorBefore === true) {
        const sep = document.createElement('hr');
        sep.setAttribute('data-pkc-field', `${spec.field}-sep`);
        f.body.append(sep);
      }
      if (row.groupBefore !== undefined && row.groupBefore !== '') {
        const head = document.createElement('p');
        head.setAttribute('data-pkc-field', 'pick-row-group');
        head.textContent = row.groupBefore;
        f.body.append(head);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-pkc-field', spec.field);
      btn.setAttribute(spec.indexAttr, String(index));
      btn.textContent = row.label;
      if (row.hint !== undefined && row.hint !== '') {
        // 🔑 名前と補足を括弧で 1 行に連結しない(長くて読めない)── 補足は別の span で控えめに出す
        const sub = document.createElement('span');
        sub.setAttribute('data-pkc-field', 'pick-row-hint');
        sub.textContent = row.hint;
        btn.append(sub);
        btn.title = `${row.label}: ${row.hint}`;
      }
      btn.addEventListener('click', () => {
        chosen = row.value;
        // ⚠ 隠してあっても `click()` は届く(閉じ口を 1 本に保つための呼び方)
        f.ok.click();
      });
      rows.push(btn);
      f.body.append(btn);
    }

    // ⚠ 器(`f.dialog`)に付けて、閉じたら外す ── 器は使い回すので、外し忘れると
    //   次の確認でも矢印が行を探しにいく
    const onArrow = (ev: KeyboardEvent): void => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      const at = rows.findIndex((b) => b === f.dialog.ownerDocument.activeElement);
      if (at < 0) return;
      const next = rows[ev.key === 'ArrowDown' ? at + 1 : at - 1];
      if (next === undefined) return;
      ev.preventDefault();
      next.focus();
    };
    const onOutside = (ev: MouseEvent): void => {
      // 🔑 暗い地を押すと `target` は `<dialog>` 自身になる(中身を押せば中身が target)
      if (clickedOutsideDialog(ev, f.dialog)) f.cancel.click();
    };
    f.dialog.addEventListener('keydown', onArrow);
    f.dialog.addEventListener('click', onOutside);

    f.ok.textContent = '選んだ物を挿入';
    f.ok.removeAttribute('data-pkc-danger');
    // 🔑 受ける側は**隠す**(`pickSnippetInApp` の docstring)── 消さずに隠す(器を捨てない)
    f.ok.hidden = true;
    f.cancel.textContent = spec.cancelLabel ?? 'やめる';
    f.cancel.hidden = false;

    const answered = open(f, 'cancel');
    // 🔴 取り消されたら、出ているダイアログごと閉じる(押された扱いにはしない ── 取り消し側を押したのと同じ)
    const onAbort = (): void => f.cancel.click();
    spec.signal?.addEventListener('abort', onAbort, { once: true });
    // 🔑 焦点は**先頭の行**へ ── 開いた直後にやることは「選ぶ」だからである
    // 🔴 ただし外から呼ばれるもの(`focusCancel`)は取り消し側 ── 打鍵の最中に出て押し間違えない
    if (spec.focusCancel === true) f.cancel.focus();
    else rows[0]?.focus();
    const answer = await answered;
    spec.signal?.removeEventListener('abort', onAbort);
    f.dialog.removeEventListener('keydown', onArrow);
    f.dialog.removeEventListener('click', onOutside);
    // ⚠ 隠したままにしない ── 器は使い回すので、次の確認で受ける側が消える
    f.ok.hidden = false;
    return answer === 'ok' ? chosen : null;
  });
}

/**
 * 🔴 **操作を名前で探して実行する**(#425 段①)。
 *
 * ⚠ **押した行がそのまま答え**(`pickSnippetInApp` と同じ)── 選ぶ以外に
 *   この器ですることが無いので、確定のボタンを置くと必ず 2 回押させるだけになる。
 * ⚠ **押せない行も出す。ただし `disabled` にして理由を並べる** ── 隠すと
 *   「無い」と読まれ、出したまま無反応にすると dead click になる(#425 の規律)。
 * ⚠ 閉じ方は器の 1 本を通す(`f.ok.click()`)── `Escape` / 「やめる」/ 行、
 *   どれで閉じても**焦点を返す後始末が 1 か所**で走る(CLAUDE.md §10 ③)。
 *
 * @param rows 探し語を受けて一覧を返す関数。⚠ **打つたびに呼ぶ**ので、
 *   「いま押せるか」も**そのときの画面**で決まる(開いた瞬間で固めない)
 * @param recentIds 🔴 **最近使った操作の id**(新しい順。#274 Q3 = A)。⚠ **打つたびに呼ぶ**
 *   (別のタブで使った物も出る)。探し語が空のときだけ、一覧の先頭に「最近使った操作」の節を出す
 *   (判定は `splitRecentRows` 1 か所 ── 左の列の `>` と同じ)。省けば節は出ない。
 * @returns 選んだコマンドの id。`Escape` / 「やめる」なら `null`
 */
export function pickCommandInApp(
  host: HTMLElement,
  rows: (query: string) => readonly PaletteRow[],
  recentIds: () => readonly string[] = () => [],
): Promise<string | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = '操作を探す';
    f.body.textContent = '';

    const input = document.createElement('input');
    /**
     * 🔴 **`search` にしない**(2026-08-26。実ブラウザの smoke が拾った)。
     *
     * ⚠ Chromium の `type="search"` は、字が入っているとき **`Escape` を食べて
     *   欄を空にする** ── その打鍵は `<dialog>` まで届かないので、
     *   **`Escape` を押しても器が閉じない**。⚠ しかも画面上は「一覧が元に戻る」
     *   だけなので、user には**押しても閉じない**としか見えない。
     * 🔑 一覧の絞り込み(`entry-filter`)は `search` のままでよい ── あちらは
     *   面に居座る欄なので「Esc で消す」が正しい。**ここは 1 回きりの器**で、
     *   `Escape` は「やめる」の意味である(CLAUDE.md §10 ── native の
     *   `<dialog>` が**ついでにやっていた性質**を、欄が黙って奪っていた)。
     */
    input.type = 'text';
    input.setAttribute('data-pkc-field', 'palette-filter');
    input.placeholder = '操作の名前';
    // ⚠ `placeholder` は名前ではない ── 値を入れると読み上げから消える
    input.setAttribute('aria-label', '操作の名前で絞り込む');
    const list = document.createElement('div');
    list.setAttribute('data-pkc-field', 'palette-list');
    f.body.append(input, list);

    let chosen: string | null = null;
    /** いま並んでいる**押せる**行(Enter が拾う先)。 */
    let firstReady: HTMLButtonElement | null = null;
    /** いま「最近使った操作」の節を出しているか(空欄の Enter が実行してよいかを決める)。 */
    let showingRecent = false;

    const draw = (): void => {
      list.textContent = '';
      firstReady = null;
      const found = rows(input.value);
      if (found.length === 0) {
        const none = document.createElement('p');
        none.setAttribute('data-pkc-field', 'palette-empty');
        // ⚠ 空を黙って出さない ── 「打ち間違いか、そもそも無いのか」が分かる字にする
        none.textContent = 'その名前の操作はありません。別の言い方で探してみてください。';
        list.append(none);
        return;
      }
      const { recent, rest } = splitRecentRows(input.value, found, recentIds());
      showingRecent = recent.length > 0;
      if (recent.length > 0) {
        const heading = document.createElement('p');
        heading.setAttribute('data-pkc-field', 'palette-recent-heading');
        heading.textContent = RECENT_COMMANDS_HEADING;
        list.append(heading);
      }
      for (const r of [...recent, ...rest]) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-pkc-field', 'palette-row');
        btn.setAttribute('data-pkc-command', r.id);
        const name = document.createElement('span');
        name.setAttribute('data-pkc-field', 'palette-label');
        name.textContent = r.label;
        btn.append(name);
        if (r.keys.length > 0) {
          const keys = document.createElement('span');
          keys.setAttribute('data-pkc-field', 'palette-keys');
          // 🔑 割当も出す ──「次はこれで呼べる」が伝わる(#425 段①)
          keys.textContent = r.keys.join(' / ');
          btn.append(keys);
        }
        if (r.scene !== undefined && r.scene !== '') {
          // 🔑 場面の名前は行の右端に薄く 1 語(見出しの節は作らない ── 絞り込みが探し方の主役)
          const scene = document.createElement('span');
          scene.setAttribute('data-pkc-field', 'palette-scene');
          scene.textContent = r.scene;
          btn.append(scene);
        }
        if (r.why !== '') {
          const why = document.createElement('span');
          why.setAttribute('data-pkc-field', 'palette-why');
          why.textContent = r.why;
          btn.append(why);
        }
        if (!r.ready) {
          // ⚠ 押せないことを**器に言わせる** ── 見た目だけ薄くすると押せてしまう
          btn.disabled = true;
        } else if (firstReady === null) {
          /**
           * ⚠ **`else if` を `if` にする変異は生き延びる**(2026-08-26 の M15)──
           *   `paletteRows` が**押せるものを先に並べる**ので、押せる行が 1 つでも
           *   あれば先頭が押せる行であり、無ければ `.click()` が `disabled` で
           *   不発になる。つまり**いまは等価**である。
           * 🔑 それでも `else` を残すのは、**並び替えを外した日に静かに壊れない**
           *   ようにするため ── ここは「先頭」ではなく「**押せる先頭**」を
           *   拾うと決めた場所である(依存を 1 つ減らす)。
           */
          firstReady = btn;
        }
        btn.addEventListener('click', () => {
          chosen = r.id;
          f.ok.click();
        });
        list.append(btn);
      }
    };

    input.addEventListener('input', draw);
    input.addEventListener('keydown', (ev: KeyboardEvent) => {
      /**
       * ⚠ **打っている最中の Enter は「1 番上の押せる行」** ── 一覧へ焦点を
       *   移してから押させると、絞り込んで即実行という本来の速さが消える。
       * ⚠ `isComposing` の間は拾わない ── 変換確定の Enter で実行してしまう。
       */
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      if (firstReady === null) {
        /**
         * 🔴 **並んでいる行が全部灰色のときも黙らない**(#1087 の見直し 2026-10-13)── Enter を押しても何も起きず、
         *   何も言わなかった。⚠ 行が 1 つも無いときは上の「その名前の操作はありません」が既に言っているので足さない。
         */
        if (list.querySelector('[data-pkc-field="palette-empty"]') === null && list.querySelector('[data-pkc-field="palette-none-ready"]') === null) {
          const note = document.createElement('p');
          note.setAttribute('data-pkc-field', 'palette-none-ready');
          note.textContent = 'いま押せる操作がありません。灰色の行に、押せない理由が出ています。';
          list.prepend(note);
        }
        ev.preventDefault();
        return;
      }
      ev.preventDefault();
      /**
       * 🔴 **空欄の Enter が実行するのは「最近使った操作」だけ**(#1966 3-2 の着地前レビュー 🔴1)。
       * ⚠ 一覧は空欄でも「いまの場面の操作」を上に寄せるので、最近使った操作が無いと先頭は「ノートを閉じる」
       *   「画面を閉じる」「いまの時刻を挿入」などになる ── 開いて Enter を押しただけで、選んでもいない操作が走る。
       * 🔑 最近使った操作が無い空欄では、先頭の行へ焦点を移すだけにする(左の `>` の一覧と同じ作法)。
       *   名前を 1 字でも打ったら今までどおり先頭を実行する(絞り込んで即実行の速さは残す)。
       */
      if (input.value.trim() === '' && !showingRecent) {
        firstReady.focus();
        return;
      }
      firstReady.click();
    });
    draw();

    f.ok.textContent = '操作を実行する';
    f.ok.removeAttribute('data-pkc-danger');
    // 🔑 受ける側は**隠す**(押した行がそのまま答え)── 消さずに隠す(器を捨てない)
    f.ok.hidden = true;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;

    const answered = open(f, 'cancel');
    // 🔑 焦点は**探す欄**へ ── 開いた直後にやることは「名前を打つ」だからである
    input.focus();
    const answer = await answered;
    // ⚠ 隠したままにしない ── 器は使い回すので、次の確認で受ける側が消える
    f.ok.hidden = false;
    return answer === 'ok' ? chosen : null;
  });
}

/**
 * 🔴 **貼りたいノートを題名で探して選ぶ**(#427 段②)。
 *
 * ⚠ 形は `pickCommandInApp` と**同じ**にしてある(探す欄 + 一覧、押した行が答え、
 *   `Enter` は先頭)── user に 2 通りの探し方を覚えさせない。
 * ⚠ `type="search"` にしない理由は `pickCommandInApp` の注記と同じ
 *   (Chromium が `Escape` を食べ、器が閉じなくなる)。
 *
 * @param rows 探し語を受けて「一覧」と「下に出す 1 行」を返す関数。
 *   ⚠ **打つたびに呼ぶ**(開いた瞬間で固めない)
 * @param opts.title 器の題名。⚠ 省けば「ノートリンクを挿入」── 同じ器を
 *   「移す…」(#215)が入れ先のフォルダを選ぶのに、スタック(#633 段②)が開く 1 枚を選ぶのに
 *   使うので、**何を選んでいるか**を題名で言う(題は押した物の名前でなければ user は別の操作を開いたと思う)
 * @returns 選んだノートの lid。`Escape` / 「やめる」なら `null`
 */
export function pickEntryInApp(
  host: HTMLElement,
  rows: (query: string) => { readonly items: readonly EntryPickRow[]; readonly note: string },
  opts: {
    readonly title?: string;
    /**
     * 🔴 行の下に添える字(lid → 字)。同じ題名のノートの、本文が最初に分かれる所(#2442 / 外部レビュー Q-092)。
     * ⚠ 本文を読むので `Promise` でもよい。返ってくる前に打ち直したら(描き直したら)捨てる。
     */
    readonly details?: (
      items: readonly EntryPickRow[],
    ) => ReadonlyMap<string, string> | Promise<ReadonlyMap<string, string>>;
  } = {},
): Promise<string | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = opts.title ?? 'ノートリンクを挿入';
    f.body.textContent = '';

    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pkc-field', 'entry-pick-filter');
    input.placeholder = 'ノートの題名';
    input.setAttribute('aria-label', 'ノートの題名で絞り込む');
    const list = document.createElement('div');
    list.setAttribute('data-pkc-field', 'entry-pick-list');
    const note = document.createElement('p');
    note.setAttribute('data-pkc-field', 'entry-pick-note');
    f.body.append(input, list, note);

    let chosen: string | null = null;
    let firstRow: HTMLButtonElement | null = null;
    /** 描いた回数(添える字を読み終わる前に描き直したら、古い字は捨てる)。 */
    let drawn = 0;

    /** 添える字を、描いてある行へ入れる(#2442)。 */
    const putDetails = (got: ReadonlyMap<string, string>): void => {
      for (const btn of list.querySelectorAll<HTMLElement>('[data-pkc-field="entry-pick-row"]')) {
        const text = got.get(btn.getAttribute('data-pkc-lid') ?? '');
        if (text === undefined || text === '') continue;
        const d = document.createElement('span');
        d.setAttribute('data-pkc-field', 'entry-pick-detail');
        d.textContent = text;
        btn.append(d);
      }
    };

    const draw = (): void => {
      list.textContent = '';
      firstRow = null;
      drawn += 1;
      const { items, note: line } = rows(input.value);
      // ⚠ 切ったこと・0 件であることを**必ず字で出す**(黙って空にしない)
      note.textContent = line;
      note.hidden = line === '';
      for (const r of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-pkc-field', 'entry-pick-row');
        btn.setAttribute('data-pkc-lid', r.lid);
        const name = document.createElement('span');
        name.setAttribute('data-pkc-field', 'entry-pick-title');
        /**
         * ⚠ **題名が空のノートも出す** ── 出さないと「作ったのに選べない」に
         *   なる。字が無いと押す所が消えるので、代わりの字を置く。
         */
        name.textContent = r.title === '' ? '(題名なし)' : r.title;
        const kind = document.createElement('span');
        kind.setAttribute('data-pkc-field', 'entry-pick-kind');
        // 🔑 種類も出す ── 同じ題名が並んだときに、どちらか見分けられる
        kind.textContent = r.kind;
        btn.append(name, kind);
        btn.addEventListener('click', () => {
          chosen = r.lid;
          f.ok.click();
        });
        if (firstRow === null) firstRow = btn;
        list.append(btn);
      }
      const got = opts.details?.(items);
      if (got === undefined) return;
      if (got instanceof Map) {
        putDetails(got);
        return;
      }
      const at = drawn;
      void (got as Promise<ReadonlyMap<string, string>>).then(
        (m) => {
          if (at === drawn && list.isConnected) putDetails(m);
        },
        () => undefined,
      );
    };

    input.addEventListener('input', draw);
    input.addEventListener('keydown', (ev: KeyboardEvent) => {
      // ⚠ `isComposing` の間は拾わない ── 変換確定の Enter で選んでしまう
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      if (firstRow === null) return;
      ev.preventDefault();
      firstRow.click();
    });
    draw();

    f.ok.textContent = '選んだノートを入れる';
    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = true;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;

    const answered = open(f, 'cancel');
    // 🔑 焦点は**探す欄**へ ── 開いた直後にやることは「題名を打つ」
    input.focus();
    const answer = await answered;
    f.ok.hidden = false;
    return answer === 'ok' ? chosen : null;
  });
}

/** 「溜めてから貼る」の 1 行(#679)。 */
export interface ScrapRow {
  /** 一覧に出す字(既に切ってある)。 */
  readonly label: string;
  /** 名指しの鍵(コピーした物の原文)。 */
  readonly key: string;
}

/**
 * 🔴 **溜めてから貼る ── 選んで、並べて、まとめて入れる**(#679)。
 *
 * > user の言葉 2026-09-03「**ペースト時の一括ペーストや並び替えしてからのペースト
 * > (スクラップのような)**」
 *
 * ⚠ ここだけは**「押した行がそのまま答え」にできない** ── 選ぶのが複数だからである。
 *   だから受ける側(`入れる`)を**出す**(ほかの一覧は隠している。理由は
 *   `pickSnippetInApp` の docstring)。
 *
 * 🔑 **並びは「押した順」** ── 押した行に番号が付く。押し直すと外れて、
 *   もう一度押すと**最後に回る**。⚠ さらに ▲▼ で 1 つずつ動かせる
 *   (押し直しだけだと、途中へ入れるのに全部押し直すことになる)。
 *
 * ⚠ **0 件のときは入れられない** ── 押せてしまうと「押したのに何も起きない」に
 *   なる(無言の dead click)。だから受ける側を `disabled` にし、**理由を字で出す**。
 *
 * @returns 選んだ鍵を**入れる順**で。`Escape` / 「やめる」/ 外なら `null`
 */
export function pickScrapInApp(
  host: HTMLElement,
  rows: readonly ScrapRow[],
): Promise<string[] | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = 'まとめて貼る';
    f.body.textContent = '';

    const note = document.createElement('p');
    note.setAttribute('data-pkc-field', 'pick-scrap-note');
    note.textContent = '押した順に、空行で区切って入ります(▲▼ で入れ替えられます)';
    f.body.append(note);

    const list = document.createElement('div');
    list.setAttribute('data-pkc-field', 'pick-scrap-list');
    f.body.append(list);

    let marks: string[] = [];
    /** ⚠ 描き直すと焦点が飛ぶので、**戻す先**を覚えておく。 */
    let focusKey: string | null = null;

    const paint = (): void => {
      list.textContent = '';
      for (const [index, row] of rows.entries()) {
        const at = marks.indexOf(row.key);
        const line = document.createElement('div');
        line.setAttribute('data-pkc-field', 'pick-scrap-row');

        const pick = document.createElement('button');
        pick.type = 'button';
        pick.setAttribute('data-pkc-field', 'pick-scrap');
        pick.setAttribute('data-pkc-scrap-index', String(index));
        pick.setAttribute('aria-pressed', at < 0 ? 'false' : 'true');
        pick.textContent = at < 0 ? row.label : `${at + 1}. ${row.label}`;
        pick.addEventListener('click', () => {
          marks = toggleMark(marks, row.key);
          focusKey = row.key;
          paint();
        });
        line.append(pick);

        // ⚠ 動かす口は**選んだ行にだけ**出す(選んでいない行に ▲▼ は意味が無い)
        if (at >= 0) {
          for (const [label, to] of [
            ['▲', at - 1],
            ['▼', at + 1],
          ] as const) {
            const move = document.createElement('button');
            move.type = 'button';
            move.setAttribute('data-pkc-field', label === '▲' ? 'pick-scrap-up' : 'pick-scrap-down');
            move.textContent = label;
            move.setAttribute(
              'aria-label',
              `${row.label} を${label === '▲' ? '前' : '後ろ'}へ動かす`,
            );
            // 🔑 端では**押せなくする**(押しても動かない口を残さない)
            move.disabled = to < 0 || to >= marks.length;
            move.addEventListener('click', () => {
              marks = moveMark(marks, at, to);
              focusKey = row.key;
              paint();
            });
            line.append(move);
          }
        }
        list.append(line);
      }

      f.ok.textContent = marks.length === 0 ? '選んだ物を挿入' : `選んだ ${marks.length} 件を挿入`;
      f.ok.disabled = marks.length === 0;

      if (focusKey !== null) {
        const back = rows.findIndex((r) => r.key === focusKey);
        list
          .querySelector<HTMLButtonElement>(`[data-pkc-scrap-index="${back}"]`)
          ?.focus();
      }
    };
    paint();

    const onOutside = (ev: MouseEvent): void => {
      if (clickedOutsideDialog(ev, f.dialog)) f.cancel.click();
    };
    f.dialog.addEventListener('click', onOutside);

    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = false;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;

    const answered = open(f, 'cancel');
    list.querySelector<HTMLButtonElement>('[data-pkc-scrap-index="0"]')?.focus();
    const answer = await answered;
    f.dialog.removeEventListener('click', onOutside);
    // ⚠ 器は使い回すので、押せなくしたまま返さない
    f.ok.disabled = false;
    return answer === 'ok' && marks.length > 0 ? [...marks] : null;
  });
}

/** 書庫の一覧の 1 行(#818)。⚠ 何が並ぶかは `features/archive/zip-browse.ts` が決める。 */
export interface ArchivePickRow {
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly isDirectory: boolean;
  /** 大きさの字(フォルダは空)。⚠ 綴りは `human-bytes` の 1 本から来る。 */
  readonly size: string;
}

/**
 * 🔴 **書庫の中を見て、階層をまたいで選ぶ**(#818 段②)。
 *
 * > user の言葉 2026-09-09:「**階層の異なる複数のファイルを指定して展開できる
 * > ようにしたい**」
 *
 * 🔴 **これは「この画面で開く」側である**(#826 で 2 つになった)。
 *
 * ⚠ ここには長く「別窓ではなく、その場の器である ── 選んだら消える一時的な選び手
 *   なので、別窓にすると閉じる操作が 1 つ余計になる」と書いてあったが、
 *   **user に否定された**(2026-09-09):
 *
 * > 「**zipの一覧をその場の器にするのはなんで？/ 別窓にはできないの？/
 * > 普通に別窓で開くとここで開くは共存で、デフォをどちらとするかはユーザー設定では？**」
 *
 * 🔴 実害は「閉じる操作の数」ではなかった ── **`showModal()` なので、開いている間は
 *   本文が 1 文字も見えない**。書庫を開く場面はまさに「**このノートに何が要るかを
 *   確かめながら選ぶ**」ときなので、いちばん見たい物が隠れていた。
 * 🔑 いまは**別の窓が既定**(`platform/archive-window.ts`)で、ここは
 *   ①user が「この画面」を選んだとき ②**別の窓が塞がれたとき**の 2 つで使う。
 *   ⚠ だから**消さない** ── ポップアップを止めている user の唯一の道である。
 *
 * 🔑 **フォルダも押せる** ── 押すと、その下の file が全部入る。⚠ 何件入るかは
 *   `countFiles` が数える(判定を 2 か所に書かない ── CLAUDE.md §7)。
 *
 * @param countFiles 印から「実際に取り出す file の数」を数える(呼び側の 1 本)
 * @returns 選んだ path。`Escape` / 「やめる」/ 0 件なら `null`
 */
export function pickArchiveInApp(
  host: HTMLElement,
  rows: readonly ArchivePickRow[],
  countFiles: (marks: readonly string[]) => number,
): Promise<string[] | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = 'zip ファイルの中';
    f.body.textContent = '';

    const note = document.createElement('p');
    note.setAttribute('data-pkc-field', 'pick-archive-note');
    note.textContent = ARCHIVE_PICK_NOTE;
    f.body.append(note);

    const list = document.createElement('div');
    list.setAttribute('data-pkc-field', 'pick-archive-list');
    f.body.append(list);

    let marks: string[] = [];

    /**
     * 🔴 **一覧は 1 度だけ組み、押したら印と字だけ直す**(#826 ①)。
     * ⚠ 直す前は押すたびに一覧を丸ごと作り直していたので、長い zip で下の行を押すと押した行が視野の端へ跳ねた
     *   (要素が消えて作り直され、スクロール位置と焦点が失われる)。要素を残せば位置は動かない。
     * 🔴 **Tab の止まりは一覧で 1 つ**(#826 ②)── 200 件の zip でも「取り出す」まで 200 回押させない。
     *   一覧の中は矢印キー(↑ ↓ Home End)で動く(`archiveFocusMove`)。さらに **Ctrl(⌘)+ Enter で取り出す**。
     * 🔴 **0 件のフォルダは、押せない理由を行に書き、印を付けない**(#826 ③)。
     */
    const emptyDir = (row: ArchivePickRow): boolean => row.isDirectory && countFiles([row.path]) === 0;
    const buttons: HTMLButtonElement[] = [];
    const setCurrent = (index: number): void => {
      for (const [i, b] of buttons.entries()) b.tabIndex = i === index ? 0 : -1;
    };
    const sync = (): void => {
      for (const [index, row] of rows.entries()) {
        buttons[index]?.setAttribute('aria-pressed', marks.includes(row.path) ? 'true' : 'false');
      }
      const n = countFiles(marks);
      f.ok.textContent = n === 0 ? '選んだ物を取り出す' : `選んだ ${n} 件を取り出す`;
      // ⚠ **0 件では押せない** ── 押しても何も起きない口を作らない
      f.ok.disabled = n === 0;
    };
    for (const [index, row] of rows.entries()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-pkc-field', 'pick-archive');
      btn.setAttribute('data-pkc-archive-index', String(index));
      btn.setAttribute('aria-pressed', 'false');
      // 🔑 階層は**字下げ**で出す(器の中なので、木の線は引かない)
      btn.style.paddingInlineStart = `${row.depth * 16}px`;
      /**
       * ⚠ **フォルダの印は末尾の `/`**(絵文字を UI に置かない ── `icons.test.ts`)。
       * 🔑 `/` は書庫の中の綴りそのものなので、説明が要らない。
       */
      const empty = emptyDir(row);
      btn.textContent = archiveRowText(row, empty);
      if (empty) {
        btn.setAttribute('aria-disabled', 'true');
        btn.title = EMPTY_FOLDER_NOTE;
      }
      btn.addEventListener('click', () => {
        setCurrent(index);
        if (empty) return;
        marks = toggleArchiveMark(marks, row.path);
        sync();
      });
      buttons.push(btn);
      list.append(btn);
    }
    setCurrent(0);
    sync();
    const onListKey = (ev: KeyboardEvent): void => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        // 🔴 **選んでいなくても必ず止める** ── 止めないと、焦点の行(ボタン)で Enter の既定の click が走り、
        //   「取り出す」つもりの Ctrl+Enter で行の選択が入れ替わる(0 件のとき 1 件選んでしまう)
        ev.preventDefault();
        if (!f.ok.disabled) f.ok.click();
        return;
      }
      const at = buttons.findIndex((b) => b === f.dialog.ownerDocument.activeElement);
      if (at < 0) return;
      const next = archiveFocusMove(ev.key, at, buttons.length);
      if (next === null) return;
      ev.preventDefault();
      setCurrent(next);
      buttons[next]?.focus();
    };
    f.dialog.addEventListener('keydown', onListKey);

    const onOutside = (ev: MouseEvent): void => {
      if (clickedOutsideDialog(ev, f.dialog)) f.cancel.click();
    };
    f.dialog.addEventListener('click', onOutside);

    f.ok.removeAttribute('data-pkc-danger');
    f.ok.title = ARCHIVE_OK_TITLE;
    f.ok.hidden = false;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;

    const answered = open(f, 'cancel');
    list.querySelector<HTMLButtonElement>('[data-pkc-archive-index="0"]')?.focus();
    const answer = await answered;
    f.dialog.removeEventListener('click', onOutside);
    f.dialog.removeEventListener('keydown', onListKey);
    setTipTitle(f.ok, null); // 器は使い回す ── 次の確認に「取り出す」の説明を残さない
    f.ok.disabled = false;
    return answer === 'ok' && countFiles(marks) > 0 ? [...marks] : null;
  });
}

/** 🔴 タスクセットの選び方の答え(#2153 段 3)。 */
export type TaskSetPick =
  | { readonly kind: 'expand'; readonly def: TaskSetDef; readonly startTime: string | null }
  | { readonly kind: 'create' };

/**
 * 🔴 **タスクセットを選んで展開する**(#2153 段 3)── 上に開始時刻、下に自分のタスクセットとサンプルの一覧。
 *
 * ⚠ **押した行がそのまま答え**(`pickRowInApp` と同じ ── 確定のボタンは隠す)。開始時刻は行を押す前に決めておく
 *   (既定は「いま」を 5 分単位で切り上げた時刻。空欄 = 相対の時刻を付けない)。
 * ⚠ 「新しいタスクセットを作る」は `create` で閉じる(作るのは呼ぶ側)。
 * ⚠ 閉じ方は器の 1 本(`f.ok.click()` / `f.cancel.click()`)── 焦点を返す後始末を 1 か所に保つ。外(暗い地)を押せば「やめる」。
 * @returns 選んだ物。`Escape` / 「やめる」/ 外なら `null`(何も書かない)
 */
export function pickTaskSetInApp(
  host: HTMLElement,
  own: readonly TaskSetDef[],
  samples: readonly TaskSetDef[],
  now: Date,
  /** 一覧の上に出す 1 行(探しきれなかったときの断り等)。空なら出さない。 */
  note = '',
): Promise<TaskSetPick | null> {
  return enqueue(async () => {
    const f = ensureFrame(host);
    f.title.textContent = 'タスクセットを展開';
    f.body.textContent = '';

    const start = document.createElement('input');
    start.type = 'time';
    start.setAttribute('data-pkc-field', 'task-set-start');
    start.value = taskSetStartNow(now);
    const startRow = document.createElement('span');
    startRow.setAttribute('data-pkc-field', 'task-set-start-row');
    const label = document.createElement('label');
    label.append(document.createTextNode('開始時刻(任意) '), start);
    const nowBtn = document.createElement('button');
    nowBtn.type = 'button';
    nowBtn.setAttribute('data-pkc-field', 'task-set-start-now');
    nowBtn.textContent = 'いま';
    nowBtn.title = '開始時刻をいまの時刻(5 分単位で切り上げ)にします';
    nowBtn.addEventListener('click', () => {
      start.value = taskSetStartNow(new Date());
    });
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.setAttribute('data-pkc-field', 'task-set-start-clear');
    clearBtn.textContent = '時刻なし';
    clearBtn.title = '相対の時刻(@+30m など)を付けずに展開します';
    clearBtn.addEventListener('click', () => {
      start.value = '';
    });
    startRow.append(label, nowBtn, clearBtn);
    const help = document.createElement('span');
    help.setAttribute('data-pkc-field', 'task-set-start-help');
    help.textContent = '@+30m などの相対の時刻はこの時刻から数えます。@09:00 などの決まった時刻にはノートの日付が付きます';
    f.body.append(startRow, help);
    if (note !== '') {
      const line = document.createElement('span');
      line.setAttribute('data-pkc-field', 'task-set-note');
      line.textContent = note;
      f.body.append(line);
    }

    let chosen: TaskSetPick | null = null;
    const rows: HTMLButtonElement[] = [];
    const group = (text: string): void => {
      const head = document.createElement('span');
      head.setAttribute('data-pkc-field', 'pick-row-group');
      head.textContent = text;
      f.body.append(head);
    };
    const addRow = (def: TaskSetDef): void => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-pkc-field', 'pick-task-set');
      btn.setAttribute('data-pkc-task-set-index', String(rows.length));
      btn.setAttribute('data-pkc-task-set-sample', def.sample ? 'true' : 'false');
      btn.textContent = def.name;
      const sub = document.createElement('span');
      sub.setAttribute('data-pkc-field', 'pick-row-hint');
      sub.textContent = `${String(def.items.length)} 項目`;
      btn.append(sub);
      btn.title = `${def.name}: ${String(def.items.length)} 項目をこのノートの末尾に加えます`;
      btn.addEventListener('click', () => {
        chosen = { kind: 'expand', def, startTime: start.value === '' ? null : start.value };
        f.ok.click();
      });
      rows.push(btn);
      f.body.append(btn);
    };
    group('自分のタスクセット');
    if (own.length === 0) {
      const empty = document.createElement('span');
      empty.setAttribute('data-pkc-field', 'task-set-empty');
      empty.textContent = `まだありません。タグ #${TASK_SET_TAG} を付けてチェックリストを書いたノートがタスクセットになります`;
      f.body.append(empty);
    }
    for (const d of own) addRow(d);
    group(`サンプル(${String(samples.length)} 件)`);
    for (const d of samples) addRow(d);
    const create = document.createElement('button');
    create.type = 'button';
    create.setAttribute('data-pkc-field', 'task-set-create');
    create.textContent = '新しいタスクセットを作る';
    create.title = `タグ #${TASK_SET_TAG} と書き方の例が入ったノートを作って、編集を始めます`;
    create.addEventListener('click', () => {
      chosen = { kind: 'create' };
      f.ok.click();
    });
    f.body.append(create);

    const onArrow = (ev: KeyboardEvent): void => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      const at = rows.findIndex((b) => b === f.dialog.ownerDocument.activeElement);
      if (at < 0) return;
      const next = rows[ev.key === 'ArrowDown' ? at + 1 : at - 1];
      if (next === undefined) return;
      ev.preventDefault();
      next.focus();
    };
    const onOutside = (ev: MouseEvent): void => {
      if (clickedOutsideDialog(ev, f.dialog)) f.cancel.click();
    };
    f.dialog.addEventListener('keydown', onArrow);
    f.dialog.addEventListener('click', onOutside);
    f.ok.textContent = '展開する';
    f.ok.removeAttribute('data-pkc-danger');
    f.ok.hidden = true;
    f.cancel.textContent = 'やめる';
    f.cancel.hidden = false;

    const answered = open(f, 'cancel');
    rows[0]?.focus();
    const answer = await answered;
    f.dialog.removeEventListener('keydown', onArrow);
    f.dialog.removeEventListener('click', onOutside);
    f.ok.hidden = false;
    return answer === 'ok' ? chosen : null;
  });
}

/** test の後始末(器を捨てる)。⚠ 製品からは呼ばない。 */
export function resetAppDialogForTest(): void {
  /**
   * 🔴 **開いたままの器を、DOM から片付ける**(2026-08-23 に踏んだ)。
   *
   * ⚠ 直す前は参照を捨てるだけだったので、**閉じずに終わった it の `<dialog>` が
   *   `open` のまま document に残っていた** ── 次の it の `openDialog()` は
   *   「開いているものを探す」ので**前の it の残骸に当たり**、押すと
   *   **前の it の Promise が解決される**(いまの it は永久に待つ)。
   * ⚠ 症状は「入れたのに本文が変わらない」で、**単独で走らせると通る** ──
   *   いちばん読み違えやすい形である(CLAUDE.md §5「環境差」の test 内版)。
   * 🔑 器は 1 つに寄せてあるので、**片付けもここ 1 か所**でよい。
   */
  if (frame !== null) {
    if (frame.dialog.open) frame.dialog.close();
    frame.dialog.remove();
  }
  frame = null;
  // ⚠ 列も戻す ── 閉じ損ねた it が 1 つあると、以後の it が全部その後ろで待つ
  chain = Promise.resolve();
  pending = 0;
}
