/**
 * app の枠(P8)。初回に 1 度だけ構築する ── 以後どの region も作り直さない。
 * 機能セレクタは data-pkc-* のみ(PKC2 規約)。
 *
 * 🔑 **隠さない**(user 指示 2026-08-03。業務画面の作法)。
 * 以前は `取り込む▾ 書き出す▾ 整理▾ 表示▾` と畳んでいたが、主要な導線を畳むと
 * 「どこにあるか探す」手間が増える。役割ごとに**区切って全部並べる**。
 * ⚠ だから `<details>` のメニューはもう使わない(`menu.ts` も外した)。
 *
 * 🔑 **3 列**(一覧 / 本文 / 付随情報)。編集に入っても列は動かない。
 */
import { SEALED_ARCHETYPES } from '@features/sealed';
import { HINT_BASE, HINT_COMMAND, hintTitle } from './shortcut-hint';
import { collectionBarButton, collectionBarItems } from './collection-bar';
import { CREATE_TOOL_ATTR, installSidebarBarOverflow } from './bar-overflow';
// 🔴 前回選んだ「作る種類」を覚える(#1045)
import { appCreateKind, appTodayKind } from './create-kind';
import { appSearchHistory } from '@adapter/platform/search-history-store';
import { missedLabel } from '@features/schedule/schedule-notify';
import { BROWSE_ICONS, iconButton, iconSpan, markBarTile, markIconOnly, markPrimary, markVariant, menuCaret } from './icons';
import { COLUMN_PANES, PANE_LABELS } from '@features/pane-visibility';
import { PHONE_ACTIONS_FIELD, PHONE_BAR_REGION, PHONE_RETURN_REGION } from './phone-layout';
import { BROWSE_TABS } from './browse';
// 🔴 タブの名乗りは 2 ペインと同じ関数(#720)── 綴りを 2 か所に書かない
import { markTab, markTablist } from './tabs-a11y';
import {
  timerBarLabel,
  timerEntryText,
  type TimerRun,
} from '@features/timer/timer-run';
import {
  alarmBarLabel,
  alarmEntryText,
  type AlarmDue,
} from '@features/alarm/alarm-due';
// 🔑 lid の綴りは 1 か所から引く(設計 doc §7、段②a。CLAUDE.md §7)
import { SYSTEM_MESSAGE_LID } from '@features/message/message-log';
import { createStatusLive } from './status-line';
import { buildMessagePopover, decorateMessageEntry, messageEntryIcon } from './message-entry';
import { buildSyncPopover, decorateSyncIndicator } from './sync-indicator';
import { setTipTitle } from './tooltip';

export interface ShellRegions {
  /** 左の列の中身(探し方で切り替わる)。 */
  browseHost: HTMLElement;
  sidebar: HTMLElement;
  /** 中央の列そのもの(本文 + 追記欄)。grid の 1 マスはこちら。 */
  center: HTMLElement;
  detail: HTMLElement;
  /** ノートのタブ列(#1982 段 5-3)。出し入れは `note-tabs.ts`。 */
  noteTabs: HTMLElement;
  /** 追記欄(P8 段⑧)。⚠ **本文とは別の器** ── 本文の再描画で打鍵が消えない。 */
  append: HTMLElement;
  /** 右の付随情報。選んでいるものの素性と、それに対する操作。 */
  inspector: HTMLElement;
  status: HTMLElement;
  /**
   * 🔴 **状態の 1 行そのもの**(#671)。⚠ `status` は器で、字はこの子に書く ──
   *   器へ書くと、同じ器に置いた断り書きの押しボタンが消える。
   */
  statusText: HTMLElement;
  /**
   * 🔴 **知らせの隣の「開く」**(#668 A)。出し入れと身元は `status-open.ts` が書く。
   * ⚠ 押した先は `select-entry` の受け手(`binder.ts`)── 実行の口を新しく作らない。
   */
  statusOpen: HTMLElement;
  /**
   * 🔴 **知らせの隣の「元に戻す」**(#684 段①)── 本文の塊を動かした直後だけ出る。
   * ⚠ 押した先は `undo-move` の受け手(`binder.ts`)。出し入れは `status-open.ts`。
   */
  statusUndo: HTMLElement;
  /**
   * 🔴 **知らせの隣の「○○のノートを作る」**(#1169)── 本文の `@日付` を押したのに
   *   その日のノートが無かった直後だけ出る。⚠ 押した先は `create-date-note` の受け手
   *   (`binder.ts`)。出し入れと日付は `status-open.ts` が書く。
   */
  statusCreate: HTMLElement;
  /**
   * 🔴 **断り書きの隣の「保存領域の点検を開く」**(#1010 B)── 保存が止まったときだけ出る。
   * ⚠ 押した先は `open-storage-check` の受け手(`binder.ts`)。出し入れは `status-open.ts`。
   */
  statusRescue: HTMLElement;
  /**
   * 🔴 **保存領域が使えないときの警告の隣の「バックアップを書き出す」**(#1038 D1)。
   * ⚠ 押した先は `export-archive` の受け手 1 つ(`binder.ts`)。出し入れは `status-open.ts` の `paintStatusBackup`。
   */
  statusBackup: HTMLElement;
  /** 🔴 浮き札の中の「バックアップを書き出す」(実害のある保存先の警告を常設で出している間だけ。押し先は同じ `export-archive`)。 */
  statusBackupToast: HTMLElement;
  /** 🔴 常設の保存先の警告の**専用の行**(字 + バックアップ + 専用の ×。他の知らせの字と混ぜない)。 */
  statusSevere: HTMLElement;
  statusSevereText: HTMLElement;
  /**
   * 🔴 **見つからないノートの知らせの隣の「ゴミ箱を開く」**(#1648)。押した先は `show-trash`
   *   の受け手(`binder.ts`)。出し入れは `status-open.ts` の `paintStatusTrash`。
   */
  statusTrash: HTMLElement;
  /**
   * 🔴 **PDF を新しい添付にした知らせの隣の「参照をコピー」**(#1626)。押した先は `copy-entry-ref` の受け手
   *   (`binder.ts`)。出し入れは `status-open.ts` の `paintStatusCopyRef`。
   */
  statusCopyRef: HTMLElement;
  /**
   * 🔴 **浮き札の ×**(user 指示 2026-11-23「消すことも叶わない」)。押した先は `dismiss-toast` の受け手(`binder.ts`)。
   * ⚠ 出し入れは CSS(画面幅の断り書きが出ている間は、その `OK` が消す口なので隠す)。
   */
  statusClose: HTMLElement;
  /** 🔴 **常設の見えない読み上げ領域**(`aria-live`。`hidden` にしない ── 浮き札が畳まれていても知らせは読まれる)。 */
  statusLive: HTMLElement;
  /**
   * 🔴 **簡易メッセージ履歴のポップオーバー**(`popover="manual"`。出し入れは `message-entry.ts`)。
   * 中は 状態の欄 / 最近のメッセージ / ボタン。保存先の警告の隣の「バックアップを書き出す」と、
   * 途中で終わった録音・録画への入口はここ(状態の欄)に在る。
   */
  messagePopover: HTMLElement;
  /** 🔴 同期の LED の詳細のポップオーバー(#2160 段 1。出し入れは `sync-indicator.ts`)。 */
  syncPopover: HTMLElement;
  /** 途中で終わった録音・録画への入口(#1985。残っている間だけ出る。ポップオーバーの状態の欄)。 */
  statusCaptureRecovery: HTMLElement;
  /** 🔴 端末間の同期が「パスフレーズを入れる」で止まっているときの入口(#2000 段 4b-B。ポップオーバーの状態の欄。押すと設定の暗号化の欄へ)。 */
  statusSyncUnlock: HTMLElement;
  /** 🔴 端末間の同期の「今すぐ同期」(#2151。接続している間だけ。ポップオーバーの状態の欄)。 */
  statusSyncNow: HTMLButtonElement;
  /** 🔴 端末間の同期の「同期の詳細」(#2151。押すと設定の接続している同期の節へ)。 */
  statusSyncDetail: HTMLElement;
  /** 🔴 **狭すぎる端末への断り書き**(#671)。中身は `too-narrow.ts` が出し入れする。 */
  tooNarrow: HTMLElement;
  /** その断り書きの字を置く所。 */
  tooNarrowText: HTMLElement;
  /** その断り書きを消す口(「OK」)。 */
  tooNarrowOk: HTMLElement;
  /**
   * 取込などの **複数件の注意**を全部見せる面(P6c review H-2)。
   *
   * ⚠ status footer は `textContent` 上書きの 1 行なので、**注意が N 件あっても
   * 1 件目しか user に届かない**。
   */
  notices: HTMLElement;
  /**
   * 「新しい版があります」の面(P7 段⑤)。
   *
   * ⚠ notices とは**別の面**。notices は取込・書出しのたびに中身が作り替わるので、
   * そこへ載せると user が押す前に**次の取込で黙って消える**。
   */
  update: HTMLElement;
  /**
   * 🔴 **起動したときのお知らせ**(P11 段⑤)。
   *
   * ⚠ notices / update とは**別の行**。理由は上の 2 つと同じで、しかも両方効く ──
   * notices は取込のたびに中身が作り替わるので**読む前に消え**、update と同じ行に
   * すると**両方出たときに重なる**。
   */
  announce: HTMLElement;
  /**
   * 🔴 **保存していない編集が残っているときの 1 行**(#1376)。
   * ⚠ update / announce とは**別の行**(両方出たときに重ならないように)。既定は `hidden`。
   */
  draftOffer: HTMLElement;
}

/**
 * 作れるもの。⚠ 封印中のものは出さない。
 * generic / opaque は PKC2 の 2026-04-26 audit で作成導線が撤去済み ── その判断を継ぐ。
 */
/** 「作る」ボタンの説明。⚠ 種類の名前を言う(選び直すたび `pick-create-kind` も同じ関数で書き直す)。 */
export function createHintOf(kindLabel: string): string {
  return `${kindLabel}を新しく作ります`;
}

const CREATE_BUTTONS: readonly { archetype: string; label: string }[] = [
  { archetype: 'text', label: 'ノート' },
  { archetype: 'textlog', label: 'ログ' },
  { archetype: 'spreadsheet', label: '表' },
  { archetype: 'folder', label: 'フォルダ' },
  /**
   * 🔴 **条件に合うノートが自動で集まる入れ物**(#421 段①。user 要望 2026-08-26)。
   * ⚠ フォルダの**隣**に置く ── 探すときに 2 か所を見ないで済む。
   */
  { archetype: 'smart', label: 'スマートフォルダ' },
  // 🔴 **テンプレート**(#196 / B-2)── 作れないと user は自分のテンプレートを持てない
  { archetype: 'snippet', label: 'テンプレート' },
  { archetype: 'todo', label: 'チェックリスト' },
] as const;


/** 「本文ごと探す」欄の候補(`<datalist>`)の id。 */
export const SEARCH_HISTORY_LIST_ID = 'pkc-search-history';

function fillSearchHistory(list: HTMLElement): void {
  list.textContent = '';
  for (const t of appSearchHistory.list()) {
    const opt = document.createElement('option');
    opt.value = t;
    list.append(opt);
  }
}

/**
 * 🔴 **探した語の候補を入れ直す**(#1172)。積んだ直後と、消した直後に呼ぶ。
 * ⚠ 器が無ければ**何もしない**(`buildShell` より先に呼ばれても落ちない)。
 */
export function paintSearchHistory(root: HTMLElement): void {
  const list = root.querySelector<HTMLElement>(`#${SEARCH_HISTORY_LIST_ID}`);
  if (list !== null) fillSearchHistory(list);
}

/**
 * 🔴 **収録中の帯を出す / 畳む**(#413)。
 *
 * ⚠ **器は常設で、`hidden` と字だけ**を触る ── 1 秒ごとに組み直すと、
 *   押している最中の「止める」が指の下から消える。
 * ⚠ 器が無ければ**何もしない** ── `buildShell` より先に呼ばれても落ちない
 *   (器を作る側と描く側は別の file なので、順番はここでは保証できない)。
 */
export function paintCaptureBar(root: HTMLElement, line: string | null, detail?: string | null): void {
  const bar = root.querySelector<HTMLElement>('[data-pkc-region="capture-bar"]');
  if (bar === null) return;
  bar.hidden = line === null;
  const text = bar.querySelector<HTMLElement>('[data-pkc-field="capture-status"]');
  if (text !== null) {
    text.textContent = line ?? '';
    // 🔑 量・残り・途中保存の理由は title(1 行を静かに保つ。字は 1 つ ── 2 つ目の欄を作らない)
    // 🔑 ツールチップ表示中は title が退避されている ── 消す経路は専用の口へ(古い説明の復活を防ぐ)
    setTipTitle(text, detail === undefined || detail === null ? null : detail);
  }
}

/**
 * 🔴 **タイマーの帯を描き直す**(#279)。
 *
 * ⚠ **行は lid で使い回す** ── 1 秒ごとに作り直すと、押している最中の
 *   「止める」が**指の下から消える**(収録の帯が器を常設にしているのと同じ理由。
 *   あちらは 1 行なので `hidden` だけで足りたが、こちらは**本数が変わる**)。
 * ⚠ 器が無ければ**何もしない**(`buildShell` より先に呼ばれても落ちない)。
 */
export function paintTimerBar(
  root: HTMLElement,
  runs: readonly TimerRun[],
  nowMs: number,
): void {
  const bar = root.querySelector<HTMLElement>('[data-pkc-region="timer-bar"]');
  if (bar === null) return;
  bar.hidden = runs.length === 0;
  const label = bar.querySelector<HTMLElement>('[data-pkc-field="timer-label"]');
  if (label !== null) label.textContent = runs.length === 0 ? '' : timerBarLabel(runs.length);
  const list = bar.querySelector<HTMLElement>('[data-pkc-field="timer-list"]');
  if (list === null) return;

  const alive = new Set(runs.map((r) => r.lid));
  for (const li of [...list.children]) {
    if (!alive.has(li.getAttribute('data-pkc-timer') ?? '')) li.remove();
  }
  for (const run of runs) {
    let li = childByAttr(list, 'data-pkc-timer', run.lid);
    if (li === null) {
      li = document.createElement('li');
      li.setAttribute('data-pkc-timer', run.lid);
      const text = document.createElement('span');
      text.setAttribute('data-pkc-field', 'timer-entry');
      const stop = iconButton('stop-timer', '時間を計るのを止める');
      stop.setAttribute('data-pkc-timer', run.lid);
      stop.title = '計るのをやめて、そのノートの本文に作業時間を書きます';
      const drop = iconButton('discard-timer', '計った時間を書かずにやめる');
      drop.setAttribute('data-pkc-timer', run.lid);
      drop.title = '計るのをやめます(本文には書きません)';
      li.append(text, stop, drop);
      list.append(li);
    }
    const text = li.querySelector<HTMLElement>('[data-pkc-field="timer-entry"]');
    if (text !== null) text.textContent = timerEntryText(run, nowMs);
  }
}

/**
 * 🔴 **属性の値で行を引く**(選択子を組み立てない)。
 *
 * ⚠ 1 稿目は `[data-pkc-timer="…"]` という**選択子を文字列で組んで**いた。
 *   lid や鍵は普通は英数字だが、**取込で来た lid は何が入っているか分からない**
 *   ── 引用符が 1 文字混じると `querySelector` が例外を投げ、
 *   **帯ごと描けなくなる**(#280 の test が実際に落として教えた)。
 * ⚠ `CSS.escape` で逃がすのも解ではない ── あれは**識別子**用であって、
 *   引用符の中の文字列用ではない。**選択子を組まなければ、逃がす必要も無い**。
 */
function childByAttr(list: HTMLElement, attr: string, value: string): HTMLElement | null {
  for (const el of list.children) {
    if (el.getAttribute(attr) === value) return el as HTMLElement;
  }
  return null;
}

/**
 * 🔴 **鳴っている予定の帯を描き直す**(#280)。
 *
 * ⚠ **行は鍵で使い回す**(タイマーの帯と同じ理由)── 作り直すと、
 *   押している最中に「開く」が指の下から消える。
 * ⚠ **タイマーと同じ行にしない** ── 3 本計っていると、鳴った知らせが
 *   横へ押し出されて**見えなくなる**(知らせは押し出されてはいけない)。
 */
/** 「見逃した予定」の行が畳まれている(または無い)か。 */
function missedLineHidden(bar: HTMLElement): boolean {
  const line = bar.querySelector<HTMLElement>('[data-pkc-field="missed-line"]');
  return line === null || Boolean(line.hidden);
}

/**
 * 🔴 **次に開いたとき、見逃した予定を 1 行で言う**(#855 20-C)。鳴っている予定の帯と**同じ枠**に置く
 * (「いま起きていること」を探す場所を分けない)。`count` が 0 なら行を畳む。
 * ⚠ 鳴っている予定が出ているときは、その帯を畳まない(`paintAlarmBar` が両方を見る)。
 */
export function paintMissedLine(root: HTMLElement, count: number): void {
  const bar = root.querySelector<HTMLElement>('[data-pkc-region="alarm-bar"]');
  if (bar === null) return;
  const line = bar.querySelector<HTMLElement>('[data-pkc-field="missed-line"]');
  if (line === null) return;
  line.hidden = count <= 0;
  const text = line.querySelector<HTMLElement>('[data-pkc-field="missed-text"]');
  if (text !== null) text.textContent = count <= 0 ? '' : missedLabel(count);
  const list = bar.querySelector<HTMLElement>('[data-pkc-field="alarm-list"]');
  bar.hidden = Boolean(line.hidden) && (list === null || list.children.length === 0);
}

/** 帯の「閉じる」を押したあと、行を畳んで、鳴っている予定が無ければ帯ごと畳む。 */
export function dismissMissedLine(root: HTMLElement): void {
  paintMissedLine(root, 0);
}

export function paintAlarmBar(root: HTMLElement, due: readonly AlarmDue[]): void {
  const bar = root.querySelector<HTMLElement>('[data-pkc-region="alarm-bar"]');
  if (bar === null) return;
  bar.hidden = due.length === 0 && missedLineHidden(bar);
  const label = bar.querySelector<HTMLElement>('[data-pkc-field="alarm-label"]');
  if (label !== null) label.textContent = due.length === 0 ? '' : alarmBarLabel(due.length);
  const list = bar.querySelector<HTMLElement>('[data-pkc-field="alarm-list"]');
  if (list === null) return;

  const alive = new Set(due.map((d) => d.key));
  for (const li of [...list.children]) {
    if (!alive.has(li.getAttribute('data-pkc-alarm') ?? '')) li.remove();
  }
  for (const d of due) {
    let li = childByAttr(list, 'data-pkc-alarm', d.key);
    if (li === null) {
      li = document.createElement('li');
      li.setAttribute('data-pkc-alarm', d.key);
      const text = document.createElement('span');
      text.setAttribute('data-pkc-field', 'alarm-entry');
      const open = iconButton('open-alarm', '予定のノートを開く');
      open.setAttribute('data-pkc-alarm', d.key);
      open.setAttribute('data-pkc-entry', d.lid);
      open.title = 'その予定を書いたノートを開きます';
      const close = iconButton('dismiss-alarm', '知らせを閉じる');
      close.setAttribute('data-pkc-alarm', d.key);
      close.title = 'この知らせを閉じます(本文は変わりません)';
      li.append(text, open, close);
      list.append(li);
    }
    const text = li.querySelector<HTMLElement>('[data-pkc-field="alarm-entry"]');
    if (text !== null) text.textContent = alarmEntryText(d);
  }
}

/**
 * root を**素の字だけ**に戻す(別のタブ待ち / boot 失敗)。
 * ⚠ `buildShell` が立てた印 `data-pkc-shell` を外す ── 外さないと、余白 0 の規則が残って
 *   「起動に失敗しました…」の字が画面の端に貼り付く(`app.css` の root の余白は印で決まる。#1467 段 3-h)。
 */
export function showRootText(root: HTMLElement, text: string): void {
  root.removeAttribute('data-pkc-shell');
  root.ownerDocument.documentElement.removeAttribute('data-pkc-shell');
  root.textContent = text;
}

export function buildShell(root: HTMLElement): ShellRegions {
  root.textContent = '';
  const shell = document.createElement('div');
  shell.setAttribute('data-pkc-region', 'shell');

  // ── サイドバー(一覧)────────────────────────────
  const sidebar = document.createElement('nav');
  sidebar.setAttribute('data-pkc-region', 'sidebar');
  /**
   * 🔴 **面には名前を付ける**(#720)── `<nav>` / `<aside>` は読み上げの「地図」に
   *   並ぶが、名前が無いと「ナビゲーション」「補足」としか読まれない。
   * ⚠ 名前は**画面に出ている字**に寄せる ── 内部の名前(`sidebar` / `inspector`)を
   *   渡すと、user は聞いた言葉を画面上で探せない。
   */
  sidebar.setAttribute('aria-label', '一覧');
  /**
   * 🔑 **探し方のタブ**(P8 段⑤)。フォルダもアプリも「探し方」なので、
   * 中央のビューではなくここに置く ── 中央は常に「開いているノート」。
   */
  const tabs = document.createElement('div');
  tabs.setAttribute('data-pkc-region', 'browse-tabs');
  // 🔴 読み上げにも「タブの列」として届ける(#720)── 綴りは 2 ペインと同じ関数
  markTablist(tabs);
  for (const { mode, label } of BROWSE_TABS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-pkc-action', 'set-browse');
    btn.setAttribute('data-pkc-browse', mode);
    /**
     * ⚠ **ここでは全部「選んでいない」で建てる** ── いま選んでいるものは
     *   `markBrowseTabs` が書く(`main.ts` の `markBrowse` が boot 直後に 1 度、
     *   以後タブを押すたびに呼ぶ)。⚠ ここで当てずっぽうに `true` を書くと、
     *   既定の探し方を変えた日に**耳だけ古くなる**。
     */
    markTab(btn, false);
    // ⚠ 図案は `icons.ts` から取る(手組みの絵文字表を持たない ── P9 段③)
    const ic = iconSpan(BROWSE_ICONS[mode] ?? 'dot');
    const tx = document.createElement('span');
    tx.setAttribute('data-pkc-field', 'label');
    tx.textContent = label;
    btn.append(ic, tx);
    // 🔴 手書きのタブは描いている間だけ出す(#1448。`BrowseRouter.setDrawTab`)
    if (mode === 'draw') btn.hidden = true;
    tabs.append(btn);
  }

  // 🔑 **探す**が先、**作る**が後(増えたときに要るのは探すほう)。
  // ⚠ 1 行に詰めると絞り込み欄が潰れて「絞り」しか読めなくなる ── 段を分ける
  const findBar = document.createElement('div');
  findBar.setAttribute('data-pkc-region', 'find-bar');
  const createBar = document.createElement('div');
  createBar.setAttribute('data-pkc-region', 'create-bar');

  /**
   * 🔴 **選択の戻る・進む**(#190 / 台帳 #180 の B-4)。
   *
   * ⚠ user 指示「**マウスだけで完結し、キーボードは近道**」── 近道だけ足すと
   * **画面のどこにも無い機能**になるので、ボタンを先に置く(近道は `binder` の
   * `Alt+←` / `Alt+→`)。
   * ⚠ 置き場は**探す欄の左**(ブラウザと同じ並び ── 戻る・進む → 探す)。
   * ⚠ 押せないときは `disabled` にする ── 押しても何も起きない dead click を作らない。
   */
  /**
   * 🔴 **1 文字にする**(user 指示 2026-08-15「戻る進むアイコンがデカすぎる。
   * `<`, `>` 一文字でいい みたいなのばっかり」)。⚠ **読み上げは残す** ──
   * 見た目を削るのと、名前を消すのは別である(`aria-label` と `title` を持たせる)。
   */
  /**
    * ⚠ **鍵の綴りを直書きしない**(2026-08-19)── mac では既定のままでも
    * `Alt` ではなく `⌥` であり、user が割当を変えれば説明だけが嘘になる。
    * 説明の**土台**と**命令 id** だけ持たせ、`applyShortcutHints` が組み立てる。
    */
  /**
   * 🔴 **字の記号(‹ › ◷)ではなくアイコン**(#2177 段 2。標準書 §5「字の記号をボタンに書かない」)。名前は器の中に残して見た目だけ隠す
   *   (`markIconOnly` + `[data-pkc-glyph]` の地の無い見た目)。説明は「名前: 起きること(ショートカットキー)」。
   */
  for (const [action, label, title, cmd] of [
    ['nav-back', '前のノートへ戻る', '前に見ていたノートへ戻ります', 'nav-back'],
    ['nav-forward', '次のノートへ進む', '戻る前のノートへ進みます', 'nav-forward'],
    ['open-recent', '最近開いたノートへ移る', '最近開いたノートの一覧を出してジャンプします', 'open-recent'],
  ] as const) {
    const btn = markIconOnly(iconButton(action, label));
    btn.setAttribute('data-pkc-glyph', '');
    btn.setAttribute('aria-label', label);
    btn.setAttribute(HINT_BASE, `${label}: ${title}`);
    btn.setAttribute(HINT_COMMAND, cmd);
    btn.title = hintTitle(`${label}: ${title}`, cmd);
    if (action !== 'open-recent') {
      btn.disabled = true; // 履歴が無い間は押せない(renderer が起こす)
    }
    findBar.append(btn);
  }

  const filter = document.createElement('input');
  filter.type = 'search';
  filter.setAttribute('data-pkc-field', 'entry-filter');
  /**
   * 🔴 **欄そのものが「何を探すか」を名乗る**(#852、user 裁定 2026-09-13)。
   *
   * ⚠ 直す前は `探す` の 2 文字だけで、「**題名と本文から探します**」は
   *   すぐ下の `title`(吹き出し)にしか無かった ── 🔴 **指で触る端末には
   *   吹き出しが出ない**ので、この欄が本文まで探すことは**画面のどこにも
   *   書かれていなかった**。
   * 🔑 user から「**欲しいのは本文を含めたクイックサーチで、いまの左はそうではない**」
   *   と言われて調べたら、**機能はとうに在り、名乗っていないだけ**だった ──
   *   つまり直す所は機能ではなく**字**である。
   * ⚠ アプリの一覧の「探す」タイル(別窓で抜粋と関連度順)とは**別物**なので、
   *   同じ字にしない。
   */
  filter.placeholder = '本文ごと探す';
  /**
   * 🔴 **文言を実態に合わせる**(#181)。全文検索が入るまでは題名だけだったので
   * 「題名で絞り込みます」と書いてあった ── いまは**本文も探す**ので、そのままだと
   * 「本文は探せない」という嘘を user に見せ続ける(§1 の「文言と実装の食い違い」)。
   */
  /**
   * 🔴 **`>` を打つと操作を探せることを、hover で 1 行言う**(#274 段①。姿 = D)。
   * ⚠ placeholder は変えない(#852 で「本文ごと探す」と名乗った字 ── 見え方は user のもの)。
   * ⚠ 指だけの端末には吹き出しが出ない ── そこは既存の「操作を探す」(左下)が入口である。
   */
  filter.title =
    '題名と本文から探します(Esc で、入力した字を消します)。先頭に > を入力すると、操作を探せます';
  // ⚠ `placeholder` は名前ではない ── 値を入れると読み上げから消える
  filter.setAttribute('aria-label', '題名と本文から探す');
  /**
   * 🔴 **最近探した語を、ブラウザ標準の候補として出す**(#1172)。
   * ⚠ 自前の吹き出しは作らない ── `<datalist>` は打った字をそのまま通すので、
   *   候補は近道であって、打てる語を縛らない(情報ペインのタグ候補と同じ作り)。
   * ⚠ 候補は**端末ごと**の記録(`search-history-store.ts`)── 器は 1 度しか組まないので、
   *   積んだ後・消した後は `paintSearchHistory` で選択肢だけ入れ直す。
   */
  filter.setAttribute('list', SEARCH_HISTORY_LIST_ID);
  const historyList = document.createElement('datalist');
  historyList.id = SEARCH_HISTORY_LIST_ID;
  fillSearchHistory(historyList);
  findBar.append(filter, historyList);

  /**
   * 🔴 **並び順**(#183 / 台帳 #180 の A-3)。⚠ **手で並べ替える導線は既にある**
   * (`move-order-up/down`)── ここで足すのは「一覧全体をどう並べるか」であって、
   * 手動の順序を置き換えるものではない。既定は手動の順(`entry_order`)。
   * ⚠ 場所は**探す欄の隣**(同じ「一覧の見え方」の操作なので離さない)。
   */
  const sort = document.createElement('select');
  sort.setAttribute('data-pkc-field', 'entry-sort');
  sort.setAttribute('data-pkc-action', 'set-entry-sort');
  sort.setAttribute('aria-label', '一覧の並び順');
  sort.title = '一覧の並び順を変えます';
  for (const [value, label] of [
    ['manual', '自分で並べた順'],
    ['updated', '更新が新しい順'],
    // 🔴 作った日の順(#1635 項 4。Gemini 裁定 = #1163 の依頼 36「4-A」)。更新と違い、書き直しても動かない
    ['created', '作成が新しい順'],
    /**
     * 🔴 **最近開いた順**(#215 残り①)。⚠ **「更新が新しい順」とは別物である** ──
     *   更新は**書いた**ときに動くので、読み返しただけのノートは上がってこない。
     * ⚠ 記録は**この端末だけ**(書き出しにも別の端末にも持っていかない)。
     *   消す口は設定の「最近開いた記録を消す」。
     */
    ['opened', '最近開いた順'],
    ['title', '題名順'],
    ['archetype', '種類順'],
    // ⚠ 2 ペインの「大きさ」の列と**同じ 1 本**(§7)── 面ごとに別の並びを作らない
    ['size', '大きさ順'],
  ] as const) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    sort.append(opt);
  }
  findBar.append(sort);

  /**
   * 🔴 **並びの向きを逆にするボタン**(依頼 198。Gemini 回答 = 左のペインにも足す)。
   * 2 ペインは列見出しを押すと逆になる ── 左の列には見出しが無いので、並び順の欄の隣に置く。
   * ⚠ 「自分で並べた順」には向きが無い ── そのときは押せない(`browse.ts` が state に合わせる)。
   */
  // 🔴 字の記号(⇅)ではなくアイコン(#2177 段 2)── 名前は器の中に残す
  const reverse = markIconOnly(iconButton('toggle-entry-sort-desc', '並びの向きを逆にする'));
  reverse.setAttribute('data-pkc-glyph', '');
  reverse.setAttribute('data-pkc-field', 'entry-sort-reverse');
  reverse.setAttribute('aria-label', '並びの向きを逆にする');
  reverse.title = '並びの向きを逆にする: 新しい順と古い順などを入れ替えます。「自分で並べた順」では使えません';
  reverse.disabled = true;
  findBar.append(reverse);

  /**
   * 🔴 **種類で絞る札**(#411 / 台帳 #180)。中身は state から描く
   * (`SidebarPresenter`)── ここは**器だけ**置く。
   *
   * ⚠ **探す欄の下**に置く(同じ「一覧の絞り方」なので離さない)。⚠ そして
   *   **タブの外**に置く ── 中に入れると、面を変えたときに札が消えて
   *   「絞りが解けた」ように見える(実際は効いたままなので、いちばん混乱する形)。
   */
  const kindBar = document.createElement('div');
  kindBar.setAttribute('data-pkc-region', 'kind-bar');
  // ⚠ 何も出ていないときは畳む(空の帯が 1 行ぶん場所を取らないように)
  kindBar.hidden = true;

  /**
   * 🔴 **保存した検索の帯**(#1038 C1)。
   * 🔴 **作る帯の下に置く**(2026-12-29 実機評価)。⚠ 以前は種類の札のすぐ下(作る帯の上)で、探す欄に 1 字打つと
   *   「この検索を保存」が出て、**作る帯(「+ ノート」・「今日を開く」)が 1 段ぶん下へずれた** ── 打っている最中に
   *   常用のボタンが動く形(CLAUDE.md §2-10「同じものが常に同じ場所にある」)。作る帯の下なら、ずれるのは一覧だけ
   *   (絞った一覧の上に「絞り込み中」の行が出るのと同じ所)。順は `tests/adapter/left-pane-compress.test.ts` が見張る。
   * ⚠ 器だけ置く(`hidden`)── 中身は `saved-searches.ts` が state と端末の記憶から描く。
   *   タブの外に置く理由は種類の札と同じ(面を変えても消えない)。
   */
  const savedSearches = document.createElement('div');
  savedSearches.setAttribute('data-pkc-region', 'saved-searches');
  savedSearches.hidden = true;

  /**
   * 🔴 **ピン留めしたノートの固定エリア**(#1377)。一覧(`browse-host`)の**すぐ上**に置く ──
   * ⚠ タブの外に置く(面を替えても消えない。更新順・絞り込み・フォルダの移動に関わらず常に同じ場所)。
   * ⚠ 器だけ置く(`hidden`)── 中身は `note-pins.ts` が state と端末の記憶から描く。
   */
  const notePins = document.createElement('div');
  notePins.setAttribute('data-pkc-region', 'note-pins');
  notePins.hidden = true;

  /**
   * 🔴 **分割ボタンにする**(P10、user 指示 2026-08-05
   * 「プルダウン式の新規作成ボタンは使いにくいからマルチメニューに畳んでください。
   *  ▼ を押下した際に種別を選択して、追加ボタンと ctrl+n の対象を更新、
   *  +〇〇みたいにボタンを変更すればいい、これもアイコン欲しいよね」)。
   *
   * 形: **`+ ノート`(本体)+ `▼`(種類を選ぶ)**。選ぶと本体の文言と図案が
   * その種類に変わり、`Ctrl+N` の対象も一緒に変わる。
   *
   * ⚠ `<select>` は**残す**(`hidden`)── いま作る種類の**保持場所**であり、
   * `binder` も test helper もここを読む(1 か所に寄せる)。見せないだけ。
   * ⚠ **`<details>` は使わない** ── この repo は「主要な導線を畳まない」を規律に
   * 持ち、shell に `<details>` が 0 件であることを test で pin している。
   * ボタン + `hidden` の一覧で組めば、その規律を破らずに user の要望を満たせる。
   * ⚠ 封印中の種類は**一覧にも `<select>` にも出さない**(前と同じ)。
   */
  const kind = document.createElement('select');
  kind.setAttribute('data-pkc-field', 'create-kind');
  kind.setAttribute('aria-label', '作るものの種類');
  // ⚠ 見せない ── 種類は分割ボタンで選ぶ。ここは「いま何を作るか」の置き場
  kind.hidden = true;
  const kinds = CREATE_BUTTONS.filter(({ archetype }) => !SEALED_ARCHETYPES.includes(archetype));
  for (const { archetype, label } of kinds) {
    const opt = document.createElement('option');
    opt.value = archetype;
    opt.textContent = label;
    kind.append(opt);
  }

  /**
   * 🔴 **前回選んだ種類を、次の起動でも覚える**(C15 / #1045。#1038 段 0 の落差表 N1
   * ── ▼ で選んでも、次に開くとまた「+ ノート」に戻っていた。user の報告ではなく、
   * PKC2 と見比べてこちらが見つけた物である)。
   *
   * ⚠ **覚えていた種類が、いまの版では選べない**(封印された / 消えた)なら
   *   黙って既定(先頭)へ落とす ── 壊れた保存や版違いで作成そのものが
   *   止まるほうが害が大きい(`CreateKindStore` は有効性を見ないので、
   *   ここで `kinds` に対して照合する)。
   */
  const remembered = appCreateKind.get();
  const rememberedKind =
    remembered !== null ? kinds.find(({ archetype }) => archetype === remembered) : undefined;
  const first = rememberedKind ?? kinds[0];
  /**
   * ⚠ **select と本体を揃える**(`pick-create-kind` と同じ理屈 ── 保持場所は
   *   select 1 か所。食い違うと「押した種類と出来るものが別」になる)。
   *   既定(先頭)のときも明示しておく ── DOM の初期選択に頼らない。
   */
  if (first) kind.value = first.archetype;
  const create = iconButton(
    'create-entry',
    first ? `+ ${first.label}` : '新規',
    // ⚠ 図案は**種類のもの**を出す(user「これもアイコン欲しいよね」)
    first ? `archetype:${first.archetype}` : 'create-entry',
  );
  // 🔑 **一覧の主の操作**(#722 P2-10)── 何も無いところから話が始まる
  markPrimary(create);
  // 🔴 **均一な正方形タイルにする**(#1054 段②)── 名前は残す(見た目だけ隠す)
  markBarTile(create);
  create.setAttribute('data-pkc-field', 'create-run');
  // 🔴 説明は**種類の名前**を言う(選んだ種類が変わるたび `pick-create-kind` が書き直す)
  const createHint = first ? createHintOf(first.label) : 'この種類で新しく作ります';
  create.setAttribute(HINT_BASE, createHint);
  create.setAttribute(HINT_COMMAND, 'create-entry');
  create.title = hintTitle(createHint, 'create-entry');
  // ⚠ 種類は**ボタン自身**にも持たせる ── binder はこちらを先に見るので、
  //    `<select>` を読めない状況でも取り違えない
  if (first) create.setAttribute('data-pkc-archetype', first.archetype);

  /**
   * ▼(種類を選ぶ)。
   *
   * 🔴 **名前を持たせる**(#1054 段②)。⚠ 直す前は文言を空にしていた
   * (「図案だけのボタンを作らない」の例外を、`aria-label` だけで埋めていた)。
   * いまは**この帯そのものが図案だけのタイル**になったので、隣の本体に頼らず
   * 自分の名前を持つ(見た目は隠すが、長押しメニュー・読み上げ・鍵の説明が読む)。
   */
  /**
   * ⚠ 名前は「選ぶだけ」に読めない字にする(#1087 の見直し 2026-10-13)── 直す前は「作る種類を選ぶ」だったが、
   *   一覧で種類を押すと**その場で 1 件作って編集に入る**(`pick-create-kind`)。今日を開く・道具も並ぶ
   */
  const pick = iconButton('toggle-create-menu', '種類を選んで作る', 'create-menu');
  markBarTile(pick);
  pick.setAttribute('data-pkc-field', 'create-pick');
  pick.title = '種類を選んで作ります(押した種類で、その場で 1 件作ります)。今日を開く・添付・録音なども並びます';
  pick.setAttribute('aria-label', '種類を選んで作る');
  pick.setAttribute('aria-expanded', 'false');
  pick.setAttribute('aria-haspopup', 'menu');

  /**
   * 🔴 **▼ を「作る」の合成メニューにする**(#1054 段②。裁定 #1054 コメント
   * 5837587559)。⚠ 直す前は「種類を選ぶだけ」の一覧だったが、いまは
   * **見出し + 種類 + 区切り + 今日を開く + 区切り + 道具(添付・録音・画面録画・
   * 時間を計る)** という OS 風の 1 つの合成メニューにする ── 帯の 7 個の
   * タイルのうち ▼ 以外の**全部**を、名前つきでここからも選べるようにする。
   * ⚠ 見出し・区切りは `<button>` を持たない(ボタンの数を数える検査が拾わない)。
   */
  const menu = document.createElement('div');
  menu.setAttribute('data-pkc-region', 'create-menu');
  menu.setAttribute('role', 'menu');
  // 名前は開く側のボタンと同じ字(読み上げが「メニュー」だけにならない)
  menu.setAttribute('aria-label', '種類を選んで作る');
  menu.hidden = true;

  const menuHeading = document.createElement('div');
  menuHeading.setAttribute('data-pkc-field', 'create-menu-heading');
  menuHeading.setAttribute('role', 'presentation');
  menuHeading.textContent = '作る';
  menu.append(menuHeading);

  for (const { archetype, label } of kinds) {
    const item = iconButton('pick-create-kind', label, `archetype:${archetype}`);
    item.setAttribute('data-pkc-archetype', archetype);
    item.setAttribute('role', 'menuitem');
    /**
     * 🔴 **押せないときの理由を乗せたときの説明に出す**(#1054 段②-3。着地前レビュー)。
     * ⚠ 編集中は `browse.ts` の `BLOCKABLE_FIELDS` が薄くするが、`setBlocked` は
     *   `HINT_BASE` / `HINT_COMMAND` を持たない物には**理由を書かない**(早期 return)──
     *   薄いのに、乗せても「なぜ」が出なかった。⚠ 種類ごとの近道は無いので
     *   `HINT_COMMAND` は空(`chordHint` は何も足さない)。
     */
    const base = `${label}を作ります`;
    item.setAttribute(HINT_BASE, base);
    item.setAttribute(HINT_COMMAND, '');
    item.title = hintTitle(base, '');
    menu.append(item);
  }

  /**
   * 🔴 **テンプレートから作る**(#1645 項目 4。Gemini 裁定 = #1163 の依頼 39-4=A「推薦どおり」)。
   *
   * ⚠ 直す前は「新しいノートを作る → 編集に入る → `Ctrl`+`/` で挿す」の 2 手だった。
   *   押すと自分のテンプレートの一覧が出て、選ぶと中身の入ったノートが編集の状態で開く。
   * ⚠ 種類の項目(`pick-create-kind`)ではない ── 押しても種類は変わらず、一覧で選ぶまで作らない。
   */
  const fromTemplate = iconButton('create-from-template', 'テンプレートから作る…');
  fromTemplate.setAttribute('role', 'menuitem');
  const fromTemplateHint = '自分のテンプレートを一覧から選んで、中身の入った新しいノートを作ります';
  fromTemplate.setAttribute(HINT_BASE, fromTemplateHint);
  fromTemplate.setAttribute(HINT_COMMAND, '');
  fromTemplate.title = hintTitle(fromTemplateHint, '');
  menu.append(fromTemplate);

  const menuSeparator = (): HTMLElement => {
    const hr = document.createElement('div');
    hr.setAttribute('data-pkc-field', 'create-menu-separator');
    hr.setAttribute('role', 'separator');
    return hr;
  };
  menu.append(menuSeparator());

  /**
   * 🔴 **今日のノートを開く**(#348、user 裁定 2026-08-23)。
   *
   * ⚠ **「+ ノート」の隣**に置く ── 押す動機が同じ(いま何か書きたい)なので、
   *   探す場所も同じであるべき。⚠ 別の面(予定など)へ隠すと、
   *   「書きたい」から「予定を開く」への回り道になる。
   * 🔑 文言は**起きること**で書く(user 指示 2026-08-21)── 「日記」ではなく
   *   「今日」。開くと**今日の日付のノート**が出る(無ければ作る)。
   * ⚠ **帯のタイルの字は「今日」**(短い)だが、**合成メニューの項目は
   *   「今日のノートを開く」**(OS 風のメニューは短縮しない ── 裁定に明記)。
   */
  /**
   * ⚠ **説明は `HINT_BASE` で持つ**(#1054 段②-3)── 編集中に薄くなったとき、
   *   `setBlocked` が理由を末尾へ足せるようにする(素の `title` だと理由が書かれない)。
   *   タイルと一覧の項目で**同じ字**を使う(同じ操作に 2 通りの説明を作らない)。
   */
  const todayHint = '今日の日付のノートを開きます(無ければ作ります)';
  const today = iconButton('open-today', '今日を開く');
  markBarTile(today);
  today.setAttribute('data-pkc-field', 'open-today');
  today.setAttribute(HINT_BASE, todayHint);
  today.setAttribute(HINT_COMMAND, '');
  today.title = hintTitle(todayHint, '');
  /**
   * 🔴 **「今日」で作る種類を選ぶ**(#1640 項 1。推薦 B)。選んだ種類は端末に覚え、次からは「今日」だけでその種類になる。
   * ⚠ 戻す道(ノート)も並べる ── 片道にしない。既に在る日のノートは種類を問わず開く。
   * 🔴 **2 つに整理**(実機の文言の崩れ。user 指示 2026-11-22)── 「今日のノートを開く / 今日をログで開く / 今日をノートで開く」の
   *   3 つが重なり、助詞もちぐはぐだった。「今日のログ」「今日のノート」の 2 つにし、いまの既定(帯の「今日」が開く方)に
   *   選択の印(`aria-checked`)を付ける。押すとその種類で開き、既定もそちらへ移る(`open-today-as`)。
   */
  const todayDefault = appTodayKind.get() === 'textlog' ? 'textlog' : 'text';
  for (const [kindName, label, hint] of [
    ['textlog', '今日のログ', '今日の日付のログ(時刻つきで追記していく記録)を開きます。無ければログで作り、次からは左上の「今日」もログを開きます'],
    ['text', '今日のノート', '今日の日付のノートを開きます。無ければノートで作り、次からは左上の「今日」もノートを開きます'],
  ] as const) {
    const item = iconButton('open-today-as', label);
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', kindName === todayDefault ? 'true' : 'false');
    item.setAttribute('data-pkc-archetype', kindName);
    item.setAttribute(HINT_BASE, hint);
    item.setAttribute(HINT_COMMAND, '');
    item.title = hintTitle(hint, '');
    menu.append(item);
  }
  menu.append(menuSeparator());

  const attach = iconButton('attach-file', '添付');
  markBarTile(attach);
  // ⚠ **`ENTRY_ACTION_HINTS['attach-file']` と同じ意味にする**(#666)── 同じ操作に
  //    2 通りの説明を作らない(スマホの `⋯` から選んだときに出る字と揃える)
  attach.title = 'ファイルを選んで、添付として開いているノートの本文に入れます';
  // 🔴 下段は上段と同じ名詞の形にそろえる(実機の文言の崩れ。user 指示 2026-11-22)── 添付 / 録音 / 画面録画 / タイマー
  const menuAttach = iconButton('attach-file', '添付');
  menuAttach.setAttribute('role', 'menuitem');
  menu.append(menuAttach);
  /**
   * 🔴 **録音・画面録画**(#413。user 要望 2026-07-16
   * 「録音と画面収録を…これで、会議メモをうまく残せるはず」)。
   *
   * ⚠ **「添付」の隣に置く** ── 押す動機が同じ(いま何かを残したい)なので、
   *   探す場所も同じであるべき。
   * 🔴 **画面に出す**(鍵だけにしない)── PKC2 は**コマンドパレットだけ**に
   *   置いており、PKC3 にはそれが無い。⚠ 「画面のどこにも出ていない」は
   *   「届いていない」である(#180 の教訓 3)。
   */
  const rec = iconButton('start-audio-capture', '録音');
  markBarTile(rec);
  rec.setAttribute('data-pkc-field', 'start-audio-capture');
  rec.title = 'マイクで録音して、録り始めたノートに入れます';
  const menuRec = iconButton('start-audio-capture', '録音');
  menuRec.setAttribute('role', 'menuitem');
  menu.append(menuRec);
  const screen = iconButton('start-screen-capture', '画面録画');
  markBarTile(screen);
  screen.setAttribute('data-pkc-field', 'start-screen-capture');
  screen.title = '画面を録画して、録り始めたノートに入れます';
  const menuScreen = iconButton('start-screen-capture', '画面録画');
  menuScreen.setAttribute('role', 'menuitem');
  menu.append(menuScreen);
  /**
   * 🔴 **タイマー**(#279。user 指示 2026-08-19「…タイマー…は組み込みアプリで
   * リリースしたい」)。
   *
   * ⚠ **録音の隣に置く** ── 押す動機が同じ(いまやっていることを残したい)。
   * ⚠ **中央の面(アプリの一覧)にしない** ── 見るために本文を退かすことになる
   *   (#300 / #292 段⑤ の見分け方「閉じたとき user が失うものは何か」)。
   */
  const timer = iconButton('start-timer', '時間を計る');
  markBarTile(timer);
  timer.setAttribute('data-pkc-field', 'start-timer');
  timer.title = 'いま開いているノートの作業時間を計ります(止めると、計った時間を本文に書きます)';
  const menuTimer = iconButton('start-timer', 'タイマー');
  menuTimer.setAttribute('role', 'menuitem');
  menu.append(menuTimer);
  /**
   * 🔴 **作るボタンの行は 3 点**(#1982 ③-b。user 裁定 2026-11-22)──「+ ノート ▼」「今日」「その他 ▾」。
   *   添付・録音・画面録画・時間は**いつも**「その他 ▾」の下へ回す(DOM には残す ── ▼ の合成メニュー・長押し・
   *   押せない理由の付け外しは今までどおり同じボタンを読む)。回す判定は `bar-overflow.ts` の `forced`(印 `CREATE_TOOL_ATTR`)。
   *   ⚠ 「今日」は日常いちばん押すので、1 クリックのまま行に残す。
   */
  for (const tool of [attach, rec, screen, timer]) tool.setAttribute(CREATE_TOOL_ATTR, '');
  createBar.append(kind, create, pick, today, attach, rec, screen, timer);

  const attachInput = document.createElement('input');
  attachInput.type = 'file';
  attachInput.multiple = true;
  attachInput.hidden = true;
  attachInput.setAttribute('data-pkc-field', 'attach-input');
  createBar.append(attachInput);

  // 🔴 添付のファイルを差し替えるための、ファイル選択(1 件だけ。#1163 依頼 212)。⚠ 差し替え先のノートは押したボタンから
  //    `data-pkc-replace-lid` へ移して選ぶ(常設の 1 つ ── 動的に作らない。`attach-input` と同じ作法)
  const replaceInput = document.createElement('input');
  replaceInput.type = 'file';
  replaceInput.hidden = true;
  replaceInput.setAttribute('data-pkc-field', 'replace-input');
  createBar.append(replaceInput);

  // 🔴 アプリの目印にする画像を選ぶ欄(#856 段③。1 件だけ。効く先は押したボタンから `data-pkc-icon-lid` へ移す)
  const iconInput = document.createElement('input');
  iconInput.type = 'file';
  iconInput.accept = 'image/*';
  iconInput.hidden = true;
  iconInput.setAttribute('data-pkc-field', 'icon-file-input');
  createBar.append(iconInput);

  /**
   * 🔴 **指で触る端末に、押せない理由を届ける 1 行**(#791 ③。2026-09-08)。
   *
   * ⚠ `setBlocked` が置く理由の受け取り口は **hover(`title`)と鍵**の 2 つで、
   *   触る端末には**どちらも無い** ── 薄いことは見えるのに、**なぜ薄いのかが
   *   一生分からない**。⚠ `disabled` は焦点も取れないので読み上げからも消える。
   * 🔑 **新しい見せ方は作らない** ── 情報ペインが同じ問題を
   *   「**帯の直上に字を出す**」で既に解いており(`inspector.ts` の `editingNote`)、
   *   user はその形をもう見ている。
   * ⚠ **ボタンごとには出さない** ── 同じ帯で 2 つ薄くなると字が 2 行出る。
   *   帯に **1 行**だけ置き、字は `blockedActionNote` の**同じ 1 か所**から採る。
   * ⚠ 出し分けは **CSS の `@media (hover: none) and (pointer: coarse)`** に持たせる
   *   ── JS で端末を判定すると、判定が 2 か所になる(§7)。ここは常に組む。
   */
  const createBlockedNote = document.createElement('p');
  createBlockedNote.className = 'pkc-create-blocked-note';
  createBlockedNote.setAttribute('data-pkc-field', 'create-blocked-note');
  createBlockedNote.hidden = true;
  createBar.append(createBlockedNote);

  /** コレクションに対する操作(取り込む / 書き出す / 片づける)。 */
  const collectionBar = document.createElement('div');
  collectionBar.setAttribute('data-pkc-region', 'collection-bar');
  /**
   * 🔴 **並ぶ物は `collection-bar.ts` の一覧から組む**(#582)。
   *
   * ⚠ この帯は PC の版面では**左端の縦のバー**(`rail.ts`)へ移る(#1982 ③-a-1)──
   *   ボタンは 1 組だけ。ここで 1 つずつ手で組んだり別の場所で組み直すと**登記簿が 2 つ**になる。
   * ⚠ 一覧の並びは 取り込む / バックアップ → 操作を探す(#425。鍵 `Ctrl/⌘+Shift+P` の
   *   ボタン側)→ 集計 / システム / フラグ / ヘルプ。設定側の 4 つは**役割が違う**ので
   *   「間」で区切る塊(`collection-app-group`)に入れる ── 間は各ボタンではなく**器**が持つ
   *   (各ボタンの `margin-top` は行の途中に来る幅で 1 個だけ浮く。2026-09-21 の実測、
   *   #1029 段 B / #1054 段②-2)。⚠ 区切りの見た目は `app.css` の同じ器の規則。
   */
  const appGroup = document.createElement('div');
  appGroup.setAttribute('data-pkc-field', 'collection-app-group');
  for (const item of collectionBarItems()) {
    (item.group === 'app' ? appGroup : collectionBar).append(collectionBarButton(item));
  }
  collectionBar.append(appGroup);

  // ⚠ file picker は常設 hidden input(user-gesture 要件と smoke の setInputFiles の
  // 両方に効く)。⚠ **押すボタンと同じ場所**に置く
  const impInput = document.createElement('input');
  impInput.type = 'file';
  // 判別は中身(magic)でやるので accept は誤選択を減らす補助。
  // ⚠ ここに .zip が無いと、**受理器が動いてもファイルを選べない**
  impInput.accept =
    '.html,.htm,.zip,.md,.markdown,.txt,.vcf,.vcard,.ics,.pptx,text/html,application/zip,text/markdown,text/plain,text/vcard,text/calendar,application/vnd.openxmlformats-officedocument.presentationml.presentation';
  impInput.multiple = true;
  impInput.hidden = true;
  impInput.setAttribute('data-pkc-field', 'import-input');
  collectionBar.append(impInput);

  // 🔑 面(フォルダ / アプリ / 予定 / …)は `BrowseRouter` が**この器の中に**建てる
  //   (「一覧」の面は #813 段③ で外した ── 器に最初から入れておく面は無い)
  const browseHost = document.createElement('div');
  browseHost.setAttribute('data-pkc-region', 'browse-host');
  /**
   * 🔴 **一覧の上の「ノートへ →(題名)」**(user 裁定 2026-09-02)。
   *
   * ⚠ スマホで「← 一覧」を押しても**ノートは開いたまま**なので、戻る道が要る。
   *   ⚠ 一覧の行をもう一度押しても戻れる**はず**だが、同じノートを選び直すと
   *   state が動かず `dispatcher` は鳴らない ── 押した瞬間に `binder` が
   *   直に畳んでいる(設計 doc §2-6 が bit を一度棄却した理由がこれである)。
   * 🔑 **列のいちばん上に置く**(タブや探す欄より上)── 戻る口は探す前に見える
   *   場所に在るべきで、一覧を下へ流しても隠れない。
   * ⚠ 既定は `hidden`。中身と出し入れは `render/phone-layout.ts` の `paintReturn`
   *   **1 か所**が書く(帯と同じ作法 ── 器は 1 度だけ組む)。
   */
  const phoneReturn = document.createElement('button');
  phoneReturn.type = 'button';
  phoneReturn.setAttribute('data-pkc-region', PHONE_RETURN_REGION);
  phoneReturn.setAttribute('data-pkc-action', 'phone-page');
  phoneReturn.setAttribute('data-pkc-field', 'phone-return');
  phoneReturn.setAttribute('data-pkc-page', 'note');
  phoneReturn.hidden = true;
  phoneReturn.title = '読んでいたノートへ戻ります';
  const phoneReturnLead = document.createElement('span');
  phoneReturnLead.textContent = 'ノートへ戻る →';
  const phoneReturnTitle = document.createElement('span');
  phoneReturnTitle.setAttribute('data-pkc-field', 'phone-return-title');
  phoneReturn.append(phoneReturnLead, phoneReturnTitle);
  // ⚠ 一覧は createBar の**外**(下)── 中に入れると 1 行に混ざって折り返す
  /**
   * 🔴 **`>` を打ったとき、ノートの一覧の代わりに出す操作の一覧**(#274 段①)。
   * ⚠ 器だけ置く(`hidden`)── 行は `binder.ts` が描き、出し入れは `browse.ts` が
   *   `filterQuery` から決める。新しい入口ではなく、**同じ場所の中身が替わる**だけである。
   */
  const commandList = document.createElement('div');
  commandList.setAttribute('data-pkc-region', 'command-list');
  commandList.hidden = true;
  sidebar.append(
    phoneReturn,
    tabs,
    findBar,
    kindBar,
    createBar,
    menu,
    savedSearches,
    notePins,
    browseHost,
    commandList,
    collectionBar,
  );
  // 🔴 3 本の帯は、左の列が細いときも 1 段に収める(#1621)。入りきらない物は「⋯」の下へ
  installSidebarBarOverflow(sidebar);
  /**
   * 🔴 **左端の縦のバー**(#1982 ③-a-1)。⚠ 中身は**ここでは入れない** ── 上の `tabs` と
   *   `collectionBar` を `applyPaneVisibility` → `paintRail` が**同じ物のまま**移す
   *   (スマホ用画面では左のペインへ戻す)。器だけを shell の子として建てる。
   */
  const rail = document.createElement('div');
  rail.setAttribute('data-pkc-region', 'rail');
  /**
   * 🔴 **バーを畳む / 戻す帯**(#1442 段①)。別のウィンドウの面だけ出る(CSS が `data-pkc-rail-toggle` を読む)。
   * ⚠ 受け手は既存の `toggle-pane`(`data-pkc-pane="rail"`)── 新しい口を増やさない。
   *   畳むと、バーは 12px の細い帯になり、この物だけが残る(戻す口が画面から消えない)。
   */
  const railToggle = document.createElement('button');
  railToggle.type = 'button';
  railToggle.setAttribute('data-pkc-region', 'rail-toggle');
  railToggle.setAttribute('data-pkc-action', 'toggle-pane');
  railToggle.setAttribute('data-pkc-pane', 'rail');
  railToggle.setAttribute('aria-pressed', 'true');
  railToggle.setAttribute('aria-label', '左端のバーを折りたたむ / 戻す');
  railToggle.title = '左端のバーを折りたたむ・戻す';
  rail.append(railToggle);

  // ── 中央(いま開いているもの)────────────────────────
  // 🔑 本文と**追記欄は別の器**にする(P8 段⑧)。本文は書き換わるたびに作り直すので、
  // 同じ器に入れると**打ちかけの追記が消え、focus も飛ぶ**(追記のたびに起きる)。
  const center = document.createElement('main');
  center.setAttribute('data-pkc-region', 'center');
  /**
   * 🔴 **ペインの開閉は「列の境目」に置く**(#197 → 2026-08-15 に置き場を変更)。
   *
   * user 指示 2026-08-15: 「**サイドのペインを隠すボタンももっと他の選択肢があると
   * 思う。貴重なセンターペインの上を潰しすぎ**」── 中央の上に帯を 1 本置く形は、
   * **本文の面を毎回 34px 削る**。境目の 12px なら**縦の隙間**を使うので本文は削れない。
   *
   * ⚠ それでも #197 の制約は守る ── **畳んでも操作子が消えてはいけない**。
   *   境目は shell の列なので、隣の面を畳んでも**残る**(面の中に置くと消える)。
   * ⚠ user 指示「同じものが常に同じ場所にある」── 畳んだ状態は保存する。
   */
  const grips: Record<string, HTMLElement> = {};
  for (const id of COLUMN_PANES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-pkc-region', 'pane-grip');
    btn.setAttribute('data-pkc-action', 'toggle-pane');
    btn.setAttribute('data-pkc-pane', id);
    btn.setAttribute('aria-pressed', 'true');
    btn.setAttribute('aria-label', `${PANE_LABELS[id]}のペインを折りたたむ / 戻す`);
    // 🔴 **帯は 2 つの仕事をする**(#497)── 押すと畳み、掴むと幅が変わる。
    //    ⚠ 掴めることを字にも書く ── `cursor` だけだと、触りの端末には何も出ない。
    btn.title = `${PANE_LABELS[id]}のペインを折りたたむ・戻す(左右にドラッグすると幅が変わります。矢印キーでも動かせます)`;
    grips[id] = btn;
  }
  /**
   * 🔴 **本文の置換**(#191 / 台帳 #180 の B-3)。ログが伸びたときに要る。
   *
   * ⚠ **器は 1 度しか組まない場所に置く**(この帯)── 編集中の面は打鍵のたびに
   *   描き直すので、そちらに入れると**打ちかけの検索語が消える**
   *   (追記欄を別の器にしたのと同じ理由。P8 段⑧)。
   * ⚠ 既定は畳んでおく ── 常時 2 つの欄が居座るのは「業務画面」ではない。
   */
  const replaceBar = document.createElement('div');
  replaceBar.setAttribute('data-pkc-region', 'replace-bar');
  // 🔴 「置換の欄を開く / 閉じる」ボタンの `aria-controls` の指す先(`format-bar.ts` の `REPLACE_BAR_ID` と同じ字)
  replaceBar.id = 'pkc-replace-bar';
  replaceBar.hidden = true;
  for (const [field, label] of [
    ['replace-find', '探す語'],
    ['replace-with', '置き換える語'],
  ] as const) {
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pkc-field', field);
    input.setAttribute('aria-label', label);
    input.placeholder = label;
    replaceBar.append(input);
  }
  /**
   * 🔴 **大文字と小文字を区別する**(#397 ①)。
   *
   * ⚠ 純関数(`body-replace.ts`)も action の型も reducer も**最初から対応していた**
   *   のに、**画面から渡す口だけが無かった** ── `caseSensitive?` が optional
   *   だったので、渡し忘れても tsc が黙る(CLAUDE.md「待ちの口は optional に
   *   しない ── 配線を落としても tsc が黙る」の同型)。
   * ⚠ 既定は**区別しない**(いままでの挙動)── 既定を変えると、
   *   これまで当たっていた語が黙って当たらなくなる。
   */
  const caseLabel = document.createElement('label');
  caseLabel.setAttribute('data-pkc-field', 'replace-case-label');
  const caseBox = document.createElement('input');
  caseBox.type = 'checkbox';
  caseBox.setAttribute('data-pkc-field', 'replace-case');
  caseBox.title = 'チェックを入れると、大文字と小文字が違う語は置き換えません';
  caseLabel.append(caseBox, document.createTextNode('大文字と小文字を区別'));
  replaceBar.append(caseLabel);
  // 🔴 当たる件数(#1646 の 2)。字は binder の `paintReplaceCount` が入れる ── 空の間は何も出ない
  const replaceCount = document.createElement('span');
  replaceCount.setAttribute('data-pkc-field', 'replace-count');
  replaceCount.setAttribute('aria-live', 'polite');
  replaceBar.append(replaceCount);
  const runReplace = iconButton('replace-all', 'すべて置換');
  runReplace.title = '編集中のこのノートの本文で、探す語を全部置き換えます(ほかのノートには効きません)';
  replaceBar.append(runReplace);
  /**
   * 🔴 **置換の切替は「編集の帯」へ**(2026-08-15、user 指示「ボタンがボタンすぎる /
   * 中央の上を潰しすぎ」)。⚠ 置換が効くのは**編集中の本文**なので、閲覧中に
   * 出しておくのは「押しても効かない導線」である ── 編集の帯(`format-bar`)へ移した。
   * ⚠ **打ちかけの語を守る器はここのまま**(`replace-bar` は shell 側の兄弟)──
   *   編集の面は打鍵のたびに描き直すので、欄をそちらへ入れると消える。
   * ⚠ 近道(Ctrl+H)も**編集中だけ**効く ── 押すのは同じボタンで、閲覧中は
   *   そのボタンが画面に無いからである(`binder` は「無ければ何もしない」)。
   *   同じ操作が 2 通りの経路を持たないほうが正しい。
   */
  const detail = document.createElement('div');
  detail.setAttribute('data-pkc-region', 'detail');
  /**
   * ⚠ **焦点を受けられるようにする**(user 裁定 2026-08-18 の平仄)── フォルダの表で
   * `Enter` を押したときの行き先(OS の「開く」に当たる)。`-1` なので Tab の巡回には
   * 入らない ── 入れると、本文へ辿り着くまでの Tab が 1 つ増える。
   */
  detail.tabIndex = -1;
  const append = document.createElement('div');
  append.setAttribute('data-pkc-region', 'append');
  append.hidden = true;
  // 🔑 追記欄が隠れている印は MAIN に立てる(`app.css` の掴む帯の規則が読む。`:has()` を使わない ── #1467 段 3-h)
  center.setAttribute('data-pkc-append-hidden', '');
  /**
   * 🔴 **追記欄の掴む帯**(#497)。user 指示 2026-08-27:「**追記メインで使う場合は
   * わくを大きくしたいとか、閲覧メインで使う時は消したい**」。
   *
   * ⚠ **本文と追記欄の境目に置く** ── 追記欄の中に置くと、畳んだ瞬間に
   *   帯ごと消えて**戻す口が無くなる**(2026-08-23「片道の操作を作らない」)。
   * ⚠ 左右の帯と**同じ部品**(`pane-grip`)にする ── 別々に作ると、掴む所の
   *   見た目も鍵の効き方も 3 か所でばらける(CLAUDE.md §7)。違うのは向きだけ。
   */
  const appendGrip = document.createElement('button');
  appendGrip.type = 'button';
  appendGrip.setAttribute('data-pkc-region', 'pane-grip');
  appendGrip.setAttribute('data-pkc-axis', 'y');
  appendGrip.setAttribute('data-pkc-action', 'toggle-pane');
  appendGrip.setAttribute('data-pkc-pane', 'append');
  appendGrip.setAttribute('aria-pressed', 'true');
  appendGrip.setAttribute('aria-label', `${PANE_LABELS.append}を折りたたむ / 戻す`);
  appendGrip.title = `${PANE_LABELS.append}を折りたたむ・戻す(上下にドラッグすると高さが変わります。矢印キーでも動かせます)`;
  /**
   * 🔴 **スマホ用画面の「ページの帯」**(#632 段①)。
   *
   * ⚠ **中央のいちばん上**に置く ── ここが「いま開いているノート」の面であり、
   *   スマホでは一覧も情報も見えていないので、**戻る口はこの帯にしか置けない**。
   * ⚠ **器は 1 度だけ組む**(`replaceBar` と同じ理由)── 描き直すと、押している
   *   最中のボタンが指の下から消える。中身を書くのは
   *   `render/phone-layout.ts` の `paintBar` **1 か所**である。
   * ⚠ 既定は `hidden` ── PC の幅では 1px も場所を取らない。
   */
  const phoneBar = document.createElement('div');
  phoneBar.setAttribute('data-pkc-region', PHONE_BAR_REGION);
  phoneBar.hidden = true;
  /**
   * 🔴 **上部のバーのボタンはアイコン**(#2177 段 0。標準書 `docs/development/ui-toolbar-menu-standard-2026-12.md` §4)。
   * ⚠ 名前は器の中に残す(`iconButton` の第 2 引数。見た目だけ CSS が隠す)── 読み上げ・`textContent` を読む検査はそのまま読める。
   * ⚠ どのボタンにも `aria-label` と `title` を付ける(指の端末では `title` が読めないので、名前は `aria-label` が持つ)。
   */
  const phoneBack = markIconOnly(iconButton('phone-page', '一覧へ戻る', 'phone-back'));
  phoneBack.setAttribute('data-pkc-field', 'phone-back');
  // ⚠ 行き先(`data-pkc-page`)と名前は `paintBar` が page ごとに書き換える
  phoneBack.setAttribute('data-pkc-page', 'list');
  phoneBack.setAttribute('aria-label', '一覧へ戻る');
  phoneBack.title = '一覧へ戻る: ノートは開いたまま、一覧のページへ戻ります';
  const phoneTitle = document.createElement('span');
  phoneTitle.setAttribute('data-pkc-field', 'phone-title');
  const phoneInfo = markIconOnly(iconButton('phone-page', '情報', 'phone-info'));
  phoneInfo.setAttribute('data-pkc-field', 'phone-info');
  phoneInfo.setAttribute('data-pkc-page', 'info');
  phoneInfo.setAttribute('aria-label', 'ノートの情報を開く');
  phoneInfo.title = '情報: タグ・目次・つながり・書き出す(左上の「ノートへ戻る」で戻ります)';
  /**
   * 🔴 **閲覧画面の操作のバーの差し込み口**(#2177 段 0)。スマホ・タブレットでは、本文の上にあった操作のバー
   *   (編集・探す・コピー・表示・その他)がここへ入り、上部のバーの 1 段にまとまる。入れるのは `detail.ts` の `placeChrome`。
   * ⚠ 器は 1 度だけ組み、空のあいだは 1px も取らない(CSS の `display: contents`)。
   */
  const phoneActions = document.createElement('div');
  phoneActions.setAttribute('data-pkc-field', PHONE_ACTIONS_FIELD);
  /**
   * 🔴 **左の列にしか無い操作への入口**(設計 doc §2-7)。⚠ スマホでは
   *   一覧が見えていないので、**右クリックの項目も「操作を探す」もここからしか届かない**
   *   ── iOS Safari は長押しで `contextmenu` を撃たないので、行の右クリックも当てにできない。
   */
  const phoneMenu = markIconOnly(iconButton('phone-menu', 'その他', 'phone-menu'));
  phoneMenu.setAttribute('data-pkc-field', 'phone-menu');
  phoneMenu.setAttribute('aria-haspopup', 'menu');
  phoneMenu.setAttribute('aria-label', 'このノートの操作を開く');
  phoneMenu.title = 'その他: このノートにできること・探す・コピー・表示の切り替え・操作を探す';
  /**
   * 🔴 **開いているノート ▾**(#1982 段 5-5。スマホ幅ではタブ列を出さず、題名の横の 1 つのボタンに畳む。高さは増えない)。
   * 出し入れは `paintBar`(開いているタブが 2 枚以上のときだけ。タブレットは列が出るので出さない)。
   */
  const phoneTabs = markIconOnly(iconButton('phone-note-tabs', '開いているノート', 'phone-note-tabs'));
  phoneTabs.setAttribute('data-pkc-field', 'phone-note-tabs');
  phoneTabs.setAttribute('aria-haspopup', 'menu');
  phoneTabs.append(menuCaret());
  phoneTabs.setAttribute('aria-label', '開いているノートの一覧を開く');
  phoneTabs.hidden = true;
  phoneTabs.title = '開いているノート: 一覧から切り替える・閉じる';
  /**
   * 🔴 **メッセージの入口(スマホ幅)**。左の縦のバーが無い幅でも、どの画面からもメッセージの簡易履歴へ届く
   * (`message-entry.ts`。バッジ・説明は `paintMessageEntries` が書く)。「⋯」の隣。
   */
  const phoneMessages = document.createElement('button');
  phoneMessages.type = 'button';
  phoneMessages.setAttribute('data-pkc-action', 'toggle-message-popover');
  phoneMessages.setAttribute('data-pkc-field', 'phone-messages');
  phoneMessages.setAttribute('aria-label', 'メッセージ');
  // ⚠ 最初の描画(`paintMessageEntries`)が来る前でも名前が出るようにしておく(アイコンだけのボタンは `title` が見える名前)
  phoneMessages.title = 'メッセージ';
  phoneMessages.append(messageEntryIcon());
  decorateMessageEntry(phoneMessages);
  // 上部のバーのアイコンは同じ見た目に揃える(地と枠を持たない ── #2177 段 0。標準書 §5)
  markIconOnly(phoneMessages);
  /**
   * 🔴 **同期の LED(スマホ幅)**(#2160 段 1)。「メッセージ」の隣。状態・件数・説明は `paintSyncIndicators` が書く。
   */
  const phoneSync = document.createElement('button');
  phoneSync.type = 'button';
  phoneSync.setAttribute('data-pkc-action', 'toggle-sync-popover');
  decorateSyncIndicator(phoneSync);
  phoneSync.setAttribute('data-pkc-phone', 'sync');
  markIconOnly(phoneSync);
  // 🔴 AI ピア連携の LED(#2160 段 2)── 使っている間だけ、通常の LED の隣に出る
  const phoneSyncAi = document.createElement('button');
  phoneSyncAi.type = 'button';
  phoneSyncAi.setAttribute('data-pkc-action', 'toggle-sync-popover');
  decorateSyncIndicator(phoneSyncAi, 'ai');
  phoneSyncAi.setAttribute('data-pkc-phone', 'sync-ai');
  markIconOnly(phoneSyncAi);
  phoneBar.append(phoneBack, phoneTitle, phoneTabs, phoneActions, phoneInfo, phoneSync, phoneSyncAi, phoneMessages, phoneMenu);
  // 🔴 ノートのタブ列(#1982 段 5-3)。本文のすぐ上。2 枚以上のときだけ `note-tabs.ts` が中身を出す
  const noteTabs = document.createElement('div');
  noteTabs.setAttribute('data-pkc-region', 'note-tabs');
  noteTabs.hidden = true;
  center.append(noteTabs, replaceBar, detail, appendGrip, append);

  // ── 右(付随情報)────────────────────────────────
  const inspector = document.createElement('aside');
  inspector.setAttribute('data-pkc-region', 'inspector');
  // ⚠ 名前は画面の字と同じ(#720。上の `sidebar` と同じ理由)
  inspector.setAttribute('aria-label', '情報');
  /**
   * ⚠ **焦点を受けられるようにする**(#720)── 近道(下の `skip-links`)の行き先。
   * `-1` なので Tab の巡回には入らない(本文の `detail` と同じ作法)。
   */
  inspector.tabIndex = -1;

  /**
   * 🔴 **何か言うことがあるときだけ出る帯**(P10)。以前は常設で、99% の時間
   * 「pkc3 v3.0.0」を出していた ── それが「大して働いていない」の中身である。
   * ⚠ 消してはいない ── **エラーの唯一の出口**であり、保存先が意図と違うときの
   * 警告もここに出る(48 か所の `OP_FAILED` が state 経由でここへ来る)。
   * 既定は `hidden` = 場所を取らない(notices / update と同じ作法)。
   */
  const status = document.createElement('footer');
  status.setAttribute('data-pkc-region', 'status');
  /**
   * 🔴 **浮き札(トースト)の入れ物**(2026-11-23。旧「画面いちばん下の常設の帯」を廃止した)。
   * ⚠ grid の行を持たない(`position: fixed`。左下の縦のバーの右、画面の端)── 出ても消えても本文の領域は 1px も動かない。
   * 中は 下から 状態の知らせ(`status`。消せる)→ その上に貼付トースト(`paste-toast.ts`)。
   * 読み上げ(`status-live`)は**常設**で、浮き札が畳まれていても知らせを読み上げる。
   */
  const statusStack = document.createElement('div');
  statusStack.setAttribute('data-pkc-region', 'status-stack');
  statusStack.append(status);
  const statusLive = createStatusLive(document);
  statusStack.append(statusLive);
  /**
   * 🔴 **画面下の知らせを、読み上げにも届ける**(#1017 C5 段 a)。⚠ 直す前は何も付いておらず、
   *   「コピーしました」等は**目で見る人にしか届かなかった**(`aria-live` は検索・右クリック・
   *   リンクの先の 3 か所だけ)。
   * 🔴 **`aria-live` は footer 全体には付けない**(着地後レビュー ⚠1)── 1 稿目は footer に
   *   `role="status"` を付けたので、状態語・保存先の注意・`⏳ 保存中…` の出入りのたびに読み上げが
   *   起き、footer の暗黙の役割(contentinfo)も消えた。付けるのは**知らせとエラーを写す子 1 つ**
   *   (下の `status-live`。`status-line.ts` の `paintStatusText` が書く)だけ。
   * ⚠ `hidden` で畳んでいる間は読まれない(`main.ts` の `paint`)── 畳んだままの知らせは
   *   メッセージ(未読 / 結果)の側で読める。今回はこの限界を受け入れる。
   */
  status.hidden = true;
  /**
   * 🔴 **字は子の `<span>` に書く**(#671 の裁定 3)。
   *
   * ⚠ 直す前は `status.textContent = …` で**器ごと書き換えて**いたので、
   *   ここに押しボタンを置くと**次の知らせで消える**。裁定 3 は
   *   「**OK 押したら**消える」= 押せる物を要求するので、字と押し物を分ける。
   * 🔑 読み側は変わらない ── `textContent` も `toContainText` も**子孫を含む**。
   */
  const statusText = document.createElement('span');
  statusText.setAttribute('data-pkc-field', 'status-text');
  /**
   * 🔴 **知らせの隣の押し口「開く」**(#668 A)。
   *
   * 「添付にしました(…本文には入れていません)」の隣に置き、押すとその添付へ
   * 切り替わる ── 直す前は、作られた添付へ行く道が**画面のどこにも無かった**
   * (一覧は絞りで隠れていることがある)。
   * ⚠ **常設で置いて、要るときだけ出す**(`status-open.ts` が `hidden` と
   *   `data-pkc-entry` を書く)── 器を作り直さない理由は下の断り書きと同じ。
   * 🔴 **押すと「入れ替え」になる**(#809-4、2026-09-09。user 推薦 A)。
   *   ⚠ 直す前は素の `select-entry` だったので、行き先が**横に留めた枠**に居ると
   *   ①それまで読んでいた本文が中央から消え ②同じノートが中央と枠の 2 か所に並んだ。
   *   🔑 いまは `swap-open` ── 行き先が中央へ、中央に居たものがその枠へ入る
   *   (**どちらも画面に残る**)。⚠ 枠に居ない行き先(作った添付など)は、
   *   これまでどおり**ただ開く**(判定は reducer の `SWAP_OPEN_ENTRY`)。
   */
  const statusOpen = document.createElement('button');
  statusOpen.type = 'button';
  statusOpen.setAttribute('data-pkc-field', 'status-open');
  statusOpen.setAttribute('data-pkc-action', 'swap-open');
  statusOpen.textContent = 'そのノートを開く';
  statusOpen.hidden = true;
  /**
   * 🔴 **知らせの隣の「元に戻す」**(#684 段①。user 指示 2026-08-23「片道の操作を作らない」)。
   * 本文の塊を掴んで動かした直後、「本文の塊を動かしました」の隣に置く。
   * ⚠ 「開く」と同じ作法 ── 常設で置いて要るときだけ出す(`status-open.ts` が `hidden` を書く)。
   * 🔑 実行の口は `undo-move` の受け手 1 つ(`binder.ts`)── ここに listener を張らない。
   */
  const statusUndo = document.createElement('button');
  statusUndo.type = 'button';
  statusUndo.setAttribute('data-pkc-field', 'status-undo');
  statusUndo.setAttribute('data-pkc-action', 'undo-move');
  statusUndo.textContent = '移動を元に戻す';
  statusUndo.hidden = true;
  /**
   * 🔴 **知らせの隣の「○○のノートを作る」**(#1169)。⚠ 「開く」「元に戻す」と同じ作法 ──
   * 常設で置いて要るときだけ出す(`status-open.ts` が日付・字・`hidden` を書く)。
   * 🔑 実行の口は `create-date-note` の受け手 1 つ(`binder.ts`)── ここに listener を張らない。
   */
  const statusCreate = document.createElement('button');
  statusCreate.type = 'button';
  statusCreate.setAttribute('data-pkc-field', 'status-create-date');
  statusCreate.setAttribute('data-pkc-action', 'create-date-note');
  statusCreate.hidden = true;
  /**
   * 🔴 **保存が止まった断り書きの隣の「保存領域の点検を開く」**(#1010 B)。
   *
   * 断り書きは「システム → 保存領域 →「ノートの保存データの確認」を開き…」と道順を言うが、
   * **押しても設定へ飛ばなかった**(読んで、自分で開いて、探す必要があった)。
   * ⚠ 「開く」「元に戻す」と同じ作法 ── 常設で置いて要るときだけ出す(`status-open.ts` が
   *   `hidden` を書く)。実行の口は `open-storage-check` の受け手 1 つ(`binder.ts`)。
   */
  const statusRescue = document.createElement('button');
  statusRescue.type = 'button';
  statusRescue.setAttribute('data-pkc-field', 'status-rescue');
  statusRescue.setAttribute('data-pkc-action', 'open-storage-check');
  statusRescue.textContent = 'ノートの保存データの確認を開く';
  statusRescue.hidden = true;
  /**
   * 🔴 **保存領域が使えない警告の隣の「バックアップを書き出す」**(#1038 D1)。
   *   「閉じると消えます」と言われて、**消える前に出来る手**が行の隣に無かった。
   *   ⚠ 「開く」と同じ作法 ── 常設で置いて要るときだけ出す(`status-open.ts` が `hidden` を書く)。
   *   実行の口は `export-archive` の受け手 1 つ(ヘッダーのバックアップと同じ)。
   */
  const statusBackup = document.createElement('button');
  statusBackup.type = 'button';
  statusBackup.setAttribute('data-pkc-field', 'status-backup');
  statusBackup.setAttribute('data-pkc-action', 'export-archive');
  statusBackup.textContent = 'バックアップを書き出す';
  statusBackup.hidden = true;
  /**
   * 🔴 **見つからないノートの知らせの隣の「ゴミ箱を開く」**(#1648)。ゴミ箱は左のペインの「フォルダ」の
   *   いちばん下で、知らせの字だけでは辿りにくかった。⚠ 「開く」「元に戻す」と同じ作法 ── 常設で置いて、
   *   要るときだけ出す(`status-open.ts` が `hidden` を書く)。実行の口は `show-trash` の受け手 1 つ。
   */
  const statusTrash = document.createElement('button');
  statusTrash.type = 'button';
  statusTrash.setAttribute('data-pkc-field', 'status-trash');
  statusTrash.setAttribute('data-pkc-action', 'show-trash');
  statusTrash.textContent = 'ゴミ箱を開く';
  statusTrash.hidden = true;
  /**
   * 🔴 **PDF を新しい添付にした知らせの隣の「参照をコピー」**(#1626)。「そのノートを開く」と並べ、貼りたいノートで貼るだけにする。
   *   ⚠ 常設で置いて要るときだけ出す(`status-open.ts` が `hidden` と `data-pkc-entry` を書く)。実行の口は `copy-entry-ref` の受け手 1 つ。
   */
  const statusCopyRef = document.createElement('button');
  statusCopyRef.type = 'button';
  statusCopyRef.setAttribute('data-pkc-field', 'status-copy-ref');
  statusCopyRef.setAttribute('data-pkc-action', 'copy-entry-ref');
  statusCopyRef.textContent = '参照をコピー';
  statusCopyRef.hidden = true;
  /**
   * 🔴 **途中で終わった録音・録画への入口**(#1985 項目 2)。⚠ 「未読のメッセージ」と同じ作法 ── 常設で置いて、
   *   復元できる物が残っている間だけ出す(`paintStatusCaptureRecovery`)。押すと「復元する / 捨てる」を聞く。
   */
  const statusCaptureRecovery = document.createElement('button');
  statusCaptureRecovery.type = 'button';
  statusCaptureRecovery.setAttribute('data-pkc-field', 'status-capture-recovery');
  statusCaptureRecovery.setAttribute('data-pkc-action', 'open-capture-recovery');
  statusCaptureRecovery.hidden = true;
  /** 🔴 同期が「パスフレーズを入れる」で止まっている間だけ出す(#2000 段 4b-B。`paintStatusSyncUnlock`)。 */
  const statusSyncUnlock = document.createElement('button');
  statusSyncUnlock.type = 'button';
  statusSyncUnlock.setAttribute('data-pkc-field', 'status-sync-unlock');
  statusSyncUnlock.setAttribute('data-pkc-action', 'open-sync-e2e-settings');
  statusSyncUnlock.hidden = true;
  /**
   * 🔴 **端末間の同期の即応の入口**(#2151)── 接続している間だけ「いまの状態」に出す(`paintStatusSyncQuick`)。
   * 「今すぐ同期」は設定の同じボタンと同じ受け手(`sync-folder-now`)、「同期の詳細」は設定の接続している節(サイズ・内訳・直近の同期)へ。
   */
  const statusSyncNow = document.createElement('button');
  statusSyncNow.type = 'button';
  statusSyncNow.setAttribute('data-pkc-field', 'status-sync-now');
  statusSyncNow.setAttribute('data-pkc-action', 'sync-folder-now');
  statusSyncNow.title = '端末間の同期を、いますぐ行います';
  statusSyncNow.textContent = '今すぐ同期';
  statusSyncNow.hidden = true;
  const statusSyncDetail = document.createElement('button');
  statusSyncDetail.type = 'button';
  statusSyncDetail.setAttribute('data-pkc-field', 'status-sync-detail');
  statusSyncDetail.setAttribute('data-pkc-action', 'open-sync-settings');
  statusSyncDetail.title = '設定の端末間の同期を開きます(保管先のサイズ・内訳・直近の同期)';
  statusSyncDetail.textContent = '同期の詳細';
  statusSyncDetail.hidden = true;
  /**
   * 🔴 **狭すぎる端末への断り書き**(user 裁定 2026-09-04、#671)。
   * ⚠ **器は 1 度だけ組む**(`too-narrow.ts` は `hidden` の付け外しだけ)──
   *   作り直すと、押そうとした OK が指の下から消える(収録の帯と同じ理由)。
   */
  const tooNarrow = document.createElement('div');
  tooNarrow.setAttribute('data-pkc-region', 'too-narrow');
  tooNarrow.hidden = true;
  /**
   * ⚠ **字はここで入れない**(`too-narrow.ts` が出すときだけ書く)── `hidden` は
   *   `textContent` に効かないので、置きっぱなしにすると「状態の行に何が出て
   *   いるか」を見る検査が**隠れた字に満たされる**(CLAUDE.md §1)。
   */
  const tooNarrowText = document.createElement('span');
  tooNarrowText.setAttribute('data-pkc-field', 'too-narrow-text');
  const tooNarrowOk = document.createElement('button');
  tooNarrowOk.type = 'button';
  tooNarrowOk.setAttribute('data-pkc-field', 'too-narrow-ok');
  tooNarrow.append(tooNarrowText, tooNarrowOk);
  /**
   * 🔴 **浮き札の ×**(user 指示 2026-11-23)。押すといまの知らせを消す(`dismiss-toast`)。
   * ⚠ 字は `×` だが読み上げ名は「閉じる」(`textContent` は図案の字だけにする)。
   */
  const statusClose = document.createElement('button');
  statusClose.type = 'button';
  statusClose.setAttribute('data-pkc-field', 'status-close');
  statusClose.setAttribute('data-pkc-action', 'dismiss-toast');
  statusClose.setAttribute('aria-label', '知らせを閉じる');
  statusClose.title = '知らせを閉じる';
  statusClose.textContent = '×';
  /**
   * 🔴 **簡易メッセージ履歴のポップオーバー**。保存先の警告の隣の「バックアップを書き出す」と、途中で終わった録音・録画への入口は
   * ここの「いまの状態」に移した(帯が無くなったので)。出し入れは今までどおり `status-open.ts`。
   */
  const messagePopover = buildMessagePopover(
    document,
    { backup: statusBackup, captureRecovery: statusCaptureRecovery, syncUnlock: statusSyncUnlock, syncNow: statusSyncNow, syncDetail: statusSyncDetail },
    SYSTEM_MESSAGE_LID,
  );
  // 🔴 同期の LED の詳細(#2160 段 1)── 器は 1 度だけ組む(中身は `paintSyncPopover`)
  const syncPopover = buildSyncPopover(document);
  const statusBackupToast = document.createElement('button');
  statusBackupToast.type = 'button';
  statusBackupToast.setAttribute('data-pkc-field', 'status-backup-toast');
  statusBackupToast.setAttribute('data-pkc-action', 'export-archive');
  // ⚠ 字は簡易履歴の側と同じ 1 つ(字を 2 か所に書かない)
  statusBackupToast.textContent = statusBackup.textContent;
  statusBackupToast.hidden = true;
  /**
   * 🔴 **実害のある保存先の警告の専用の行**(2026-11-23 レビュー)。他の知らせと 1 つの字に連ねると、新しい知らせが 2 行で切れて読めなくなる。
   * 行は常設(`hidden` の出し入れ)。専用の ×(`dismiss-severe`)はこのセッションの間だけ隠す ── 普通の知らせの × では消えない。
   */
  const statusSevere = document.createElement('div');
  statusSevere.setAttribute('data-pkc-field', 'status-severe');
  statusSevere.hidden = true;
  const statusSevereText = document.createElement('span');
  statusSevereText.setAttribute('data-pkc-field', 'status-severe-text');
  const severeClose = document.createElement('button');
  severeClose.type = 'button';
  severeClose.setAttribute('data-pkc-field', 'status-severe-close');
  severeClose.setAttribute('data-pkc-action', 'dismiss-severe');
  severeClose.setAttribute('aria-label', '保存先の警告を閉じる(この起動の間だけ)');
  severeClose.title = '保存先の警告を閉じる(この起動の間だけ。次の起動でまた出ます)';
  severeClose.textContent = '×';
  statusSevere.append(statusSevereText, statusBackupToast, severeClose);
  status.append(statusSevere, statusText, statusOpen, statusCopyRef, statusUndo, statusCreate, statusRescue, statusTrash, tooNarrow, statusClose);

  /**
   * 🔴 **収録中の帯**(#413)── 経過 + 概算の大きさ + 止める / 捨てる。
   *
   * ⚠ **shell の行に置く**(サイドバーの中ではない)── 押す口は「添付」の隣に
   *   在るが、**止める口はサイドバーを畳んでも消えてはいけない**。畳んだ瞬間に
   *   止められなくなると、マイクが回り続ける(user 指示 2026-08-22
   *   「その場その場で user が動線をどう捉えるか」)。
   * ⚠ **常設で置いて、収録中だけ出す**(`hidden` の付け外し)── 器を作り直すと、
   *   1 秒ごとの更新で押している最中の「止める」が指の下から消える。
   * ⚠ 捨てる口を**必ず対で**置く(user 指示 2026-08-23「片道の操作を作らない」)。
   */
  const capture = document.createElement('section');
  capture.setAttribute('data-pkc-region', 'capture-bar');
  capture.hidden = true;
  /**
   * 🔴 **小さな 1 行**(#1985 項目 1。user 裁定 案 A)── `● 録音中 0:07  [止める] [残さずにやめる]`。
   * ⚠ 録っている間もほかのノートを見る・書くので、本文を奪わない低さにする(別ウィンドウにはしない)。
   *   赤い ● だけが色(状態色)。量・残り・途中保存の理由は字の title へ(`paintCaptureBar`)。
   * ⚠ 「残さずにやめる」はゴースト(片道にしない・押し間違えにくい)。全文は title が言う。
   */
  const captureDot = document.createElement('span');
  captureDot.setAttribute('data-pkc-field', 'capture-dot');
  captureDot.setAttribute('aria-hidden', 'true');
  captureDot.textContent = '●';
  const captureText = document.createElement('span');
  captureText.setAttribute('data-pkc-field', 'capture-status');
  const stopBtn = iconButton('stop-capture', '止める');
  stopBtn.setAttribute('data-pkc-field', 'stop-capture');
  stopBtn.title = '録音・画面録画を止めて、録り始めたノートに入れます';
  stopBtn.setAttribute('aria-label', '録音・録画を止める');
  const dropBtn = iconButton('discard-capture', '残さずにやめる');
  dropBtn.setAttribute('data-pkc-field', 'discard-capture');
  dropBtn.title = '録音・録画を残さずにやめます';
  dropBtn.setAttribute('aria-label', '録音・録画を残さずにやめる');
  markVariant(dropBtn, 'ghost');
  capture.append(captureDot, captureText, stopBtn, dropBtn);

  /**
   * 🔴 **タイマーの帯**(#279)。⚠ 収録の帯(上)と**同じ場所・同じ形**にする。
   * ⚠ **常設で置いて、走っている間だけ出す** ── 行そのものを作り直すと、
   *   1 秒ごとの更新で押している最中の「止める」が指の下から消える。
   * ⚠ 「捨てる」を**必ず対で**置く(user 指示 2026-08-23「片道の操作を作らない」)。
   */
  const timers = document.createElement('section');
  timers.setAttribute('data-pkc-region', 'timer-bar');
  timers.hidden = true;
  const timerLabel = document.createElement('span');
  timerLabel.setAttribute('data-pkc-field', 'timer-label');
  const timerList = document.createElement('ul');
  timerList.setAttribute('data-pkc-field', 'timer-list');
  timers.append(timerLabel, timerList);

  /**
   * 🔴 **鳴っている予定の帯**(#280)。⚠ タイマーの帯の**すぐ下**に置く ──
   *   どちらも「いま起きていること」なので、探す場所を分けない。
   * ⚠ 「開く」と「閉じる」を**対で**置く(片道の操作を作らない)。
   */
  const alarms = document.createElement('section');
  alarms.setAttribute('data-pkc-region', 'alarm-bar');
  alarms.hidden = true;
  const alarmLabel = document.createElement('span');
  alarmLabel.setAttribute('data-pkc-field', 'alarm-label');
  const alarmList = document.createElement('ul');
  alarmList.setAttribute('data-pkc-field', 'alarm-list');
  // 🔴 見逃した予定の 1 行(#855 20-C)。「開く」と「閉じる」は対(片道にしない)。字だけのボタン
  const missedLine = document.createElement('span');
  missedLine.setAttribute('data-pkc-field', 'missed-line');
  missedLine.hidden = true;
  const missedText = document.createElement('span');
  missedText.setAttribute('data-pkc-field', 'missed-text');
  // ⚠ 同じ帯の「予定のノートを開く」「知らせを閉じる」と絵を揃える(絵の有無が混ざらない ── bar-icon-parity)
  const missedOpen = iconButton('open-missed-schedule', '予定表を開く', 'open-alarm');
  missedOpen.setAttribute('data-pkc-field', 'missed-open');
  missedOpen.title = '左のペインの予定表を開きます';
  const missedClose = iconButton('dismiss-missed', '知らせを閉じる', 'dismiss-alarm');
  missedClose.setAttribute('data-pkc-field', 'missed-close');
  missedClose.title = 'この知らせを閉じます(予定は変わりません)';
  missedLine.append(missedText, missedOpen, missedClose);
  alarms.append(alarmLabel, alarmList, missedLine);

  // 既定は空(= 何も出さない)。注意が出たときだけ中身が入る
  const notices = document.createElement('section');
  notices.setAttribute('data-pkc-region', 'notices');
  notices.hidden = true;

  // 既定は空(= 新しい版に気づくまで何も出さない)
  const update = document.createElement('section');
  update.setAttribute('data-pkc-region', 'update');
  update.hidden = true;

  // 既定は空(= 未読が無ければ行の高さは 0)
  const announce = document.createElement('section');
  announce.setAttribute('data-pkc-region', 'announce');
  announce.hidden = true;

  // 既定は空(= 控えが無ければ行の高さは 0)
  const draftOffer = document.createElement('section');
  draftOffer.setAttribute('data-pkc-region', 'draft-offer');
  draftOffer.hidden = true;

  /**
   * ⚠ **並びは画面の左から右**(grid の area 名と揃える)── 掴む帯は
   * 面と面の**あいだ**に置く。畳んでも残るのはここが shell の列だからである。
   */
  shell.append(
    /**
     * 🔴 **ページの帯は shell の子**(#632 段①。2026-09-02 に center から移した)。
     *
     * ⚠ 1 稿目は center の先頭子にしたが、**情報ページで消えた** ── スマホは
     *   一覧 / 本文 / 情報を同じマスに重ねて 1 枚ずつ出すので、情報ページでは
     *   center ごと `visibility: hidden` になる。帯はその中に居たので、
     *   **「← ノート」が画面から消えて情報ページが行き止まりになった**
     *   (#609 と同じ型を、直しているその場で作っていた)。
     * 🔑 帯は「いま開いているノートの持ち物」ではなく **画面(ページ)の持ち物**
     *   である ── だから面の外、shell の子に置く。
     * ⚠ **並びの先頭**に置く(Tab がまず戻る口に当たる)。重なりは
     *   `z-index` で解く ── DOM の並びを描画順のために歪めない。
     */
    phoneBar,
    rail,
    sidebar,
    grips.sidebar!,
    center,
    grips.inspector!,
    inspector,
    capture,
    timers,
    alarms,
    announce,
    update,
    draftOffer,
    notices,
    statusStack,
    messagePopover,
    syncPopover,
  );
  /**
   * 🔴 **鍵だけで使う人が、列を飛ばして本題へ行ける近道**(#720)。
   *
   * ⚠ 左の列には タブ 5 枚 + 戻る / 進む + 絞り込み + 並び + 作る… と押し所が並ぶので、
   *   `Tab` だけで本文へ辿り着くには**十数回**押すことになる。読み上げで使う人は
   *   これをページを開くたびに繰り返す。
   * 🔑 **既定では見えない。焦点が来たときだけ出る**(規則は `app.css`)── 見た目を
   *   1 ドットも増やさずに、鍵の動線だけを短くする。
   *
   * 🔴 **`<a href="#…">` にしない**(重要)。PKC3 はアドレスの断片(hash)を
   *   **ディープリンク**に使っている(`deep-link.ts` が `#pkc?entry=…` を読む)ので、
   *   `<a>` を踏むと**いま開いているノートの住所が上書きされる** ── 読み込み直すと
   *   別のものが開く / 栞が壊れる、という「いちばん気づけない壊れ方」になる。
   * 🔑 だから押し所は `data-pkc-action` の `<button>` にする(受け手は `binder.ts`)。
   *
   * ⚠ **並びの先頭**に置く ── `Tab` の 1 回目でここに当たらなければ近道の意味が無い。
   *   ⚠ `phoneBar` は `shell` の子なので、この帯はさらに外(`root` の直下)である。
   */
  const skip = document.createElement('div');
  skip.setAttribute('data-pkc-region', 'skip-links');
  for (const [region, label] of [
    ['detail', '本文へ移る'],
    ['inspector', '情報へ移る'],
  ] as const) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-pkc-action', 'skip-to');
    btn.setAttribute('data-pkc-skip', region);
    btn.textContent = label;
    skip.append(btn);
  }
  root.append(skip);
  root.append(shell);
  // 🔑 shell が入った印(`app.css` の root の余白の規則が読む。`:has([data-pkc-region='shell'])` を使わない ── #1467 段 3-h)
  root.setAttribute('data-pkc-shell', '');
  // 🔑 同じ印を html にも立てる(`app.css` の「アプリの画面では文書ルートをスクロールさせない」と
  //   `root-scroll-guard.ts` が読む)。⚠ `html:has([data-pkc-region='shell'])` と書かない理由は上と同じ(#1467 段 3-h)
  root.ownerDocument.documentElement.setAttribute('data-pkc-shell', '');
  return {
    browseHost,
    sidebar,
    center,
    detail,
    noteTabs,
    append,
    inspector,
    status,
    statusText,
    statusOpen,
    statusUndo,
    statusCreate,
    statusRescue,
    statusBackup,
    statusBackupToast,
    statusSevere,
    statusSevereText,
    statusTrash,
    statusCopyRef,
    statusClose,
    statusLive,
    messagePopover,
    syncPopover,
    statusCaptureRecovery,
    statusSyncUnlock,
    statusSyncNow,
    statusSyncDetail,
    tooNarrow,
    tooNarrowText,
    tooNarrowOk,
    notices,
    update,
    announce,
    draftOffer,
  };
}
