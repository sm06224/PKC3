/**
 * 書式パネル(P8 段⑥)。
 *
 * > user 指摘 2026-08-03「**書式設定系のパネルも必要 / 何もかも足りない**」
 *
 * 🔑 中身は `FORMAT_OPS` が正本 ── ここは**並べるだけ**。表とボタンがずれると
 * 「押しても何も起きないボタン」が生まれるので、対応表をここに持たない。
 *
 * 🔴 **帯のボタンはアイコンだけ**(#2177 段 1。標準書 `docs/development/ui-toolbar-menu-standard-2026-12.md` §3・§5)。
 *   名前は器の中の字(`label` の span ── 見た目だけ CSS が隠す)と `aria-label`、説明は `title`(「名前: 起きること(ショートカットキー)」)。
 *   ⚠ 以前の「図案は付けない(14 個の絵文字が並ぶと読めない)」は、字の記号を並べていた頃の判断 ── いまは書体のアイコン(Phosphor)。
 * 🔴 **帯は 1 段・折り返さない**。幅が足りないときは `fitFormatBar` が `FORMAT_BAR_FOLD_ORDER` の順に「その他」の一覧の先頭へ回す。
 * ⚠ **押した瞬間に focus が飛ぶ**のを binder が `mousedown` で抑止している
 * (→ `binder.ts`)。抑止が無いと、押すたびに編集欄が focus を失って画面が
 * ちらつく ── 選択位置そのものは focus を失っても残るので、壊れはしない。
 */
import { BAR_FORMAT_OPS, WRAPS_SELECTION_OPS, type FormatOp } from '@features/markdown/text-ops';
import {
  FORMAT_BAR_FOLD_ORDER,
  FORMAT_BAR_GROUPS,
  FORMAT_BAR_MENUS,
  FORMAT_BAR_MORE_GROUPS,
  barItemId,
  type BarItem,
  type FormatMenuId,
} from '@features/markdown/format-bar-layout';
import { TEXT_COLORS, type TextColorId } from '@features/markdown/word-format';
import { findCommand } from '@features/keymap';
import type { IconName } from '@features/icon/symbols';
import { WRAPS_SELECTION_ATTR } from './format-wrap-hint';
import { HINT_BASE, HINT_COMMAND, hintTitle } from './shortcut-hint';
import { iconSpan, markIconOnly, menuCaret } from './icons';
import { OVERFLOW_ATTR } from './bar-overflow';

/**
 * 🔴 **選ぶと「囲む」側へ倒れるボタンに印を付ける**(#950 ①)。⚠ **どの op か**は
 *   `WRAPS_SELECTION_OPS`(押したときの振る舞いと同じ集合)が決める ── ここで手で並べない。
 *   説明の切替は `format-wrap-hint.ts` が印を読んで行う(字は変えない ── 帯の高さが動く)。
 */
function markWraps(btn: HTMLElement, op: FormatOp): void {
  if (WRAPS_SELECTION_OPS.has(op)) btn.setAttribute(WRAPS_SELECTION_ATTR, op);
}

/**
 * 🔴 **狭い画面でも最後まで帯に残す書式のボタン**(台帳 #1852、#1163 依頼 237 = A)。
 * 横向きや縦の短いスマホで帯が 2〜5 段になり、書く欄が 1 行ぶんしか残らなかった ── いまは帯を 1 段に固定し、
 * 入り切らない物は「その他」の一覧へ回す(#2177 段 1 の `fitFormatBar`)。回す順(`FORMAT_BAR_FOLD_ORDER`)の**最後**がこの 5 つ。
 * 🔑 選んだのは、スマホで続けて押す書式(太字 / 斜体 / 箇条書き / チェック / リンク)。
 */
export const COMPACT_BAR_OPS: ReadonlySet<string> = new Set(['bold', 'italic', 'ul', 'task', 'link']);
/** 帯に並ぶボタンの身元(`barItemId` の値。`op:bold` など)。⚠ 回す順(`FORMAT_BAR_FOLD_ORDER`)はこの値で引く。 */
export const BAR_ITEM_ATTR = 'data-pkc-bar-item';
/** 一覧に出すときの説明(帯の `title` は「名前: 」で始まるので、一覧では名前を繰り返さない)。 */
export const MENU_HINT_ATTR = 'data-pkc-menu-hint';
/** 編集の字数の枠の器(帯の右端。`detail.ts` が中に全体の字数と選んだ範囲の字数を入れる)。 */
export const EDIT_STATS_FIELD = 'edit-stats';

const RENUMBER_TITLE = '番号付きリストの番号を、上から順に振り直します';
const SORT_TASKS_TITLE =
  'カーソルのあるチェックリストで、完了した項目をリストの末尾へ移動して整理します。リストの外にカーソルがあるときは、すべてのリストを整理します';

/** 「ページ設定 ▾」の `data-pkc-action`(パネルの開閉。binder と `page-setup-panel.ts` が同じ綴りを引く)。 */
export const PAGE_SETUP_ACTION = 'open-page-setup';

/** 「文字色 ▾」「配置 ▾」の `data-pkc-action`。どの一覧かは `FORMAT_MENU_ATTR` が言う。 */
export const FORMAT_MENU_ACTION = 'open-format-menu';
export const FORMAT_MENU_ATTR = 'data-pkc-format-menu';
/** ▾ の一覧の隠した元(`hidden`)。⚠ 一覧の項目・並びはここが正本(`exportMenuItemsFrom` が読む)。 */
export const FORMAT_MENU_SOURCE_FIELD = 'format-menu-source';
/** 文字色の見本のボタンの `data-pkc-action` と、見本の id を持つ属性(`''` = 色を解除)。 */
export const TEXT_COLOR_ACTION = 'apply-text-color';
export const TEXT_COLOR_ATTR = 'data-pkc-color';

/** ▾ のボタンの字と説明。 */
const FORMAT_MENU_SPECS: Readonly<Record<FormatMenuId, { readonly label: string; readonly hint: string }>> = {
  color: {
    label: '文字色',
    hint: '選んだ範囲の文字の色を選びます(赤・橙・緑・青・紫・灰。「色を解除」で元の色に戻ります)',
  },
  align: {
    label: '配置',
    hint: 'カーソルのある段落の揃え(左・中央・右・解除)と字下げ(増やす・減らす)を選びます',
  },
};

/** ▾ のボタンの字(マニュアルの突合も読む)。 */
export function formatMenuLabel(id: FormatMenuId): string {
  return FORMAT_MENU_SPECS[id].label;
}

/** 文字色の見本の字(`null` = 色を解除)。⚠ 色の値は `TEXT_COLORS` が正本(ここに書き写さない)。 */
export function colorLabel(id: TextColorId | null): string {
  return id === null ? '色を解除' : TEXT_COLORS.find((c) => c.id === id)!.label;
}

/** 「その他 ▾」(帯の最後の直接ボタン)の `data-pkc-action`。押すと binder が隠した元(`FORMAT_MORE_SOURCE_FIELD`)を読んで一覧にする。 */
export const FORMAT_MORE_MENU_ACTION = 'open-format-more';
export const FORMAT_MORE_MENU_LABEL = 'その他';
const FORMAT_MORE_MENU_HINT =
  'その他: 図・コードブロック・数式・日付・テンプレート・ページ設定など、ふだん使わない書式や道具の一覧を開きます(書式バーに入り切らない書式もここに並びます)';
/** 隠した元のボタンを積む器(`hidden`)。⚠ 一覧の項目・並び・塊はここが正本(`exportMenuItemsFrom` が読む)。 */
export const FORMAT_MORE_SOURCE_FIELD = 'format-more-source';
/** 直接出すボタンの塊の器。 */
export const FORMAT_GROUP_FIELD = 'format-group';

/** 道具(書式の表に載らないボタン)の字・説明。⚠ 説明の鍵(`command`)を持つものは `hintTitle` で割当を併記する。 */
interface ToolSpec {
  readonly action: string;
  readonly label: string;
  readonly hint: string;
  /** 鍵の命令 id(`KEY_COMMANDS`)。無ければ素の説明。 */
  readonly command?: string;
  /** 押すと囲む側へ倒れるボタン(#950 ①)の op。 */
  readonly wraps?: FormatOp;
  /** 押す前から持つ `aria-expanded`。 */
  readonly expanded?: boolean;
}

const TOOL_SPECS: readonly ToolSpec[] = [
  /** ⚠ 「先に聞く」道具は `FORMAT_OPS` に入れない(あちらは**その場で字を変える**表)。 */
  {
    action: 'insert-entry-link',
    label: 'ノートリンクを挿入',
    hint: '別のノートを題名で探して、そこへのリンクをカーソルの位置に入れます',
    command: 'insert-entry-link',
  },
  {
    action: 'insert-attachment',
    label: '添付を挿入',
    hint: '添付を題名で探して、カーソルの位置に入れます。画像は画像として、ほかのファイルはリンクとして入ります',
  },
  /**
   * 🔴 **ページ設定 ▾**(v4.0 Phase 1 / PR-04)── 情報ペインの「ページ設定」と同じ部品の小さなパネルを開く
   *   (印刷レイアウト表示・用紙・余白・段組み・字体・すべてアプリの設定に戻す)。
   */
  {
    action: 'open-page-setup', // = PAGE_SETUP_ACTION(字のまま書く ── 出口の全数検査が綴りで追う)
    // 🔴 #2177 段 1: 「その他」の一覧の項目(「…」は次の画面が開く印 ── 標準書 §4)
    label: 'ページ設定…',
    hint: 'このノートの用紙・余白・段組み・字体と、印刷レイアウト表示を切り替えるポップオーバーを開きます(情報ペインの「ページ設定」と同じ設定です)',
    expanded: false,
  },
  {
    action: 'insert-diagram',
    label: '図を挿入',
    // 🔴 #950 着地前レビュー ④: 選んでいるときは一覧を出さず囲む ── 両方の場合を書く
    hint:
      '選んでいれば、選んだ範囲を ```mermaid で囲みます。' +
      '選んでいなければ、フローチャート / グラフ / クラス図 / シーケンス図 / 状態遷移図 / ER 図 / 3D シーン から選べます',
    // ⚠ 押すと囲む側は `mermaid`(op は別)
    wraps: 'mermaid',
  },
  /**
   * 🔴 **表をグラフにする**(#2119 A-3)── カーソルのある表に名前を付け(無ければ)、直下にグラフを入れる。
   *   表の外で押したときは本文を変えず、「図を挿入」の「グラフ」(サンプル)へ導く案内を出す。
   */
  {
    action: 'table-to-chart',
    label: '表をグラフにする',
    hint: 'カーソルのある表に名前を付けて、表のすぐ下にグラフを入れます(表の数字を書き換えるとグラフも変わります)',
  },
  /**
   * 🔴 **HTML ツール**(v4.0 Phase 2 / PR-08)── 押すとテンプレートの一覧(`WIDGET_TEMPLATES`)から選んで、カーソルの位置に入れる。
   *   作りは「図を挿入」と同じ 2 段(一覧を開く → 選んだ物を入れる)。
   */
  {
    action: 'insert-widget-template',
    label: 'HTML ツール',
    hint: 'HTML ツール(進捗カウンター / チェックリスト / 簡易電卓 / 表の集計 / 表の絞り込み / 作業タイマー)を選んで、カーソルの位置に入れます',
  },
  {
    action: 'insert-callout',
    label: '注意書き',
    hint: '注意書きの種類(メモ / ヒント / 警告など)を選んで、選んだ範囲(無ければ空)をそのブロックにします',
    command: 'insert-callout',
  },
  {
    action: 'insert-date',
    label: '日付を挿入',
    hint: '日付を選んで、カーソルの位置に入れます',
    command: 'insert-date',
  },
  {
    action: 'insert-snippet',
    label: 'テンプレートを挿入',
    hint: 'テンプレートを一覧から選んで、カーソルの位置に入れます',
    command: 'insert-snippet',
  },
  {
    action: 'insert-icon',
    label: 'アイコンを挿入',
    hint: 'アイコンを入れます。押すとアイコンの一覧が出て、選ぶとカーソルの位置に入ります',
  },
  /**
   * 🔴 字は「番号を振り直す」(#717)。⚠ 「番号」(番号付きリストにする)と同じ字を並べない。
   *   押したときだけ全文に効く(ライブエディタは行ごとに欄を出すので、打つたびに全文を書き換えない ── #396)。
   */
  { action: 'renumber-lists', label: '番号を振り直す', hint: RENUMBER_TITLE },
  { action: 'sort-tasks', label: '完了項目を末尾へ', hint: SORT_TASKS_TITLE },
  // 🔴 #766 D-3 ── 押すと本文の欄へ当てる命令(`inline-calc`)をそのまま呼ぶ
  { action: 'calc-line', label: 'この行を計算する', hint: 'カーソルのある行の式(2+3= など)を計算して、行の終わりに答えを入れます' },
  // 🔴 読む面の帯の「探す」と同じ口(`find-in-note`)。編集中は 2 ペインのプレビュー / ライブエディタの描かれた本文を探す
  {
    action: 'find-in-note',
    label: 'ノート内を探す',
    hint: 'このノートの本文の中だけを探す小さな欄を開きます',
    command: 'find-in-note',
  },
  // ⚠ 置換が効くのは編集中の本文なので、閲覧中の帯には置かない(押しても効かない導線を作らない)。欄そのものは shell 側
  {
    action: 'toggle-replace',
    label: '置換の欄を開く / 閉じる',
    hint: '編集中のノートの本文で、探す語を全部置き換える欄を開きます / 閉じます',
    command: 'toggle-replace',
    expanded: false,
  },
];

/** 道具の字(行頭の `/` の一覧も帯と同じ字を引く)。⚠ 登録の無い action は `undefined`。 */
export function formatToolLabel(action: string): string | undefined {
  return TOOL_SPECS.find((t) => t.action === action)?.label;
}

/**
 * 🔴 **帯と一覧の項目の絵**(#2177 段 1)。⚠ 鍵は `barItemId`(`op:bold` / `action:insert-date` / `menu:color`)。
 *   文字色の見本は絵を持たない(頭に色の四角を描く ── `--pkc-swatch`)。
 * ⚠ 帯に直接出す物は**必ず絵を持つ**(`tests/adapter/edit-toolbar-2177.test.ts` が全数で見る ── 絵の無いアイコンだけのボタンは空の枠になる)。
 */
const ITEM_ICONS: Readonly<Record<string, IconName>> = {
  'op:h1': 'fmt-h1',
  'op:h2': 'fmt-h2',
  'op:h3': 'fmt-h3',
  'op:bold': 'fmt-bold',
  'op:italic': 'fmt-italic',
  'op:strike': 'fmt-strike',
  'op:underline': 'fmt-underline',
  'op:highlight': 'fmt-highlight',
  'op:code': 'code',
  'op:link': 'link',
  'op:ul': 'fmt-ul',
  'op:ol': 'fmt-ol',
  'op:task': 'fmt-task',
  'op:quote': 'fmt-quote',
  'op:table': 'grid',
  'op:codeblock': 'code-block',
  'op:math': 'math',
  'op:pagebreak': 'page-break',
  'op:align-left': 'fmt-align-left',
  'op:align-center': 'fmt-align-center',
  'op:align-right': 'fmt-align-right',
  'op:align-clear': 'eraser',
  'op:indent-more': 'fmt-indent-more',
  'op:indent-less': 'fmt-indent-less',
  'menu:color': 'palette',
  'menu:align': 'fmt-align-left',
  'action:insert-entry-link': 'note-link',
  'action:insert-attachment': 'clip',
  'action:open-page-setup': 'page-setup',
  'action:insert-diagram': 'diagram',
  'action:table-to-chart': 'chart',
  'action:insert-widget-template': 'widget',
  'action:insert-callout': 'callout',
  'action:insert-date': 'calendar',
  'action:insert-snippet': 'snippet',
  'action:insert-icon': 'smiley',
  'action:renumber-lists': 'fmt-ol',
  'action:sort-tasks': 'sort-tasks',
  'action:calc-line': 'calculator',
  'action:find-in-note': 'search',
  'action:toggle-replace': 'replace',
};

/** 帯・一覧の項目の絵(無ければ `null`)。 */
export function formatItemIcon(id: string): IconName | null {
  return ITEM_ICONS[id] ?? null;
}

/**
 * 説明(`title`)と、割当の併記に要る属性を付ける。⚠ 鍵を持つものは `HINT_*` を名乗る(割当が変わったら `applyShortcutHints` が書き直す)。
 * 🔴 **帯に直接出すボタン**(`name` あり)は、説明を「名前: 起きること」にする(標準書 §5 ── アイコンだけなので、ツールチップで名前が読める)。
 *   一覧に出すときの説明は名前を繰り返さない字(`MENU_HINT_ATTR`)を読む。
 */
function applyHint(btn: HTMLElement, hint: string, command: string | undefined, name?: string): void {
  const base = name === undefined ? hint : `${name}: ${hint}`;
  if (name !== undefined) btn.setAttribute(MENU_HINT_ATTR, hint);
  if (command !== undefined && findCommand(command) !== null) {
    btn.setAttribute(HINT_BASE, base);
    btn.setAttribute(HINT_COMMAND, command);
    btn.title = hintTitle(base, command);
  } else {
    btn.title = base;
  }
}

function labelSpan(text: string): HTMLSpanElement {
  // ⚠ 文字は `label` span に入れる(段④ の規約 ── 文言の突合がここを読む)
  const span = document.createElement('span');
  span.setAttribute('data-pkc-field', 'label');
  span.textContent = text;
  return span;
}

/** ボタンの頭に絵を置く(表に無ければ置かない)。 */
function prependIcon(btn: HTMLButtonElement, id: string): void {
  const name = formatItemIcon(id);
  if (name !== null) btn.prepend(iconSpan(name));
}

/**
 * 🔴 **帯に直接出すボタンにする**(#2177 段 1)── アイコンだけ(名前は器の中の字に残す)・`aria-label` に名前・回す順の身元。
 * ⚠ 隠した元(一覧の項目の元)には付けない ── 一覧は「アイコン + 名前」で字を見せる。
 */
function onBar(btn: HTMLButtonElement, item: BarItem, name: string): HTMLButtonElement {
  markIconOnly(btn);
  btn.setAttribute('aria-label', name);
  btn.setAttribute(BAR_ITEM_ATTR, barItemId(item));
  return btn;
}

/** 書式(`FORMAT_OPS` の op)のボタン。説明は表の `hint`、鍵が割り当たる op は割当を併記(#717)。 */
function formatButton(op: FormatOp, bar: boolean): HTMLButtonElement {
  const entry = BAR_FORMAT_OPS.find((f) => f.op === op);
  if (entry === undefined) throw new Error(`format-bar: ${op} は書式バーに出す書式ではありません`);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-pkc-action', 'format-text');
  btn.setAttribute('data-pkc-format', op);
  markWraps(btn, op);
  applyHint(btn, entry.hint, `format-${op}`, bar ? entry.label : undefined);
  btn.append(labelSpan(entry.label));
  prependIcon(btn, `op:${op}`);
  return bar ? onBar(btn, { op }, entry.label) : btn;
}

/** 置換の帯の id(`shell.ts` が付ける)。⚠ 「置換の欄を開く / 閉じる」ボタンの `aria-controls` が指す先。 */
export const REPLACE_BAR_ID = 'pkc-replace-bar';

/**
 * 🔴 **「置換の欄を開く / 閉じる」ボタンの `aria-expanded` / `aria-controls` を、置換の帯の見え方に合わせる**(#1982 残り 4)。
 *
 * ⚠ 開閉する唯一の所(`binder.ts` の `toggle-replace`)と、帯を描き直したとき(`toolButton`)の**両方がここを通る** ──
 *   書式の「その他 ▾」・操作を探す・ショートカットキー(Ctrl+H)から開閉しても、帯のボタンの印が食い違わない。
 *   帯が無い(shell 前)ときは畳んでいる扱い。
 */
export function syncReplaceToggle(root: ParentNode): void {
  const bar = (root.ownerDocument ?? (root as Document)).getElementById(REPLACE_BAR_ID);
  const open = bar !== null && !bar.hidden;
  for (const b of root.querySelectorAll<HTMLElement>('[data-pkc-action="toggle-replace"]')) {
    b.setAttribute('aria-controls', REPLACE_BAR_ID);
    // 一覧(`role=menuitem`)の項目は開閉の状態を持たない ── 帯のボタンだけに付ける
    if (b.getAttribute('role') === null) b.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
}

/** 道具のボタン(先に聞く / 全文に効く / 探す)。 */
function toolButton(action: string, bar: boolean): HTMLButtonElement {
  const spec = TOOL_SPECS.find((t) => t.action === action);
  if (spec === undefined) throw new Error(`format-bar: ${action} の字と説明が登録されていません`);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-pkc-action', action);
  if (spec.wraps !== undefined) markWraps(btn, spec.wraps);
  if (spec.expanded !== undefined) btn.setAttribute('aria-expanded', spec.expanded ? 'true' : 'false');
  // 🔴 置換の欄のボタンは、帯のいまの見え方から印を付ける(描き直しても食い違わない。#1982 残り 4)
  if (action === 'toggle-replace') {
    const replaceBar = document.getElementById(REPLACE_BAR_ID);
    btn.setAttribute('aria-controls', REPLACE_BAR_ID);
    btn.setAttribute('aria-expanded', replaceBar !== null && !replaceBar.hidden ? 'true' : 'false');
  }
  applyHint(btn, spec.hint, spec.command, bar ? spec.label : undefined);
  btn.append(labelSpan(spec.label));
  prependIcon(btn, `action:${action}`);
  return bar ? onBar(btn, { action }, spec.label) : btn;
}

/** ▾ のボタン(押すと一覧が出る)。⚠ ▾ は字ではなくアイコン(`menuCaret` ── 標準書 §5)。 */
function menuButton(id: FormatMenuId): HTMLButtonElement {
  const spec = FORMAT_MENU_SPECS[id];
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-pkc-action', 'open-format-menu'); // = FORMAT_MENU_ACTION(字のまま書く ── 出口の全数検査が綴りで追う)
  btn.setAttribute(FORMAT_MENU_ATTR, id);
  btn.setAttribute('aria-haspopup', 'menu');
  btn.title = `${spec.label}: ${spec.hint}`;
  btn.setAttribute(MENU_HINT_ATTR, spec.hint);
  btn.append(labelSpan(spec.label), menuCaret());
  prependIcon(btn, `menu:${id}`);
  return onBar(btn, { menu: id }, spec.label);
}

/**
 * 文字色の見本のボタン(「文字色 ▾」の一覧の項目の元)。
 * 🔑 見本の色は `--pkc-swatch` で渡す(一覧の項目の頭に小さな四角で描く ── `app.css`)。字は色の名前のまま。
 */
function colorButton(id: TextColorId | null): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-pkc-action', 'apply-text-color'); // = TEXT_COLOR_ACTION(字のまま書く ── 出口の全数検査が綴りで追う)
  btn.setAttribute(TEXT_COLOR_ATTR, id ?? '');
  const value = id === null ? null : TEXT_COLORS.find((c) => c.id === id)!.value;
  if (value !== null) btn.style.setProperty('--pkc-swatch', value);
  btn.title =
    id === null
      ? '選んだ範囲(またはカーソルのある所)の文字色を外して、元の色に戻します'
      : `選んだ範囲の文字を${colorLabel(id)}にします(もう色が付いていれば、色だけ差し替えます)`;
  btn.append(labelSpan(colorLabel(id)));
  return btn;
}

/** @param bar 帯に直接出すか(偽 = 一覧の項目の元。字を見せる) */
function buttonFor(item: BarItem, bar: boolean): HTMLButtonElement {
  if ('op' in item) return formatButton(item.op, bar);
  if ('action' in item) return toolButton(item.action, bar);
  if ('menu' in item) return menuButton(item.menu);
  return colorButton(item.color);
}

/**
 * 書式パネルを組む。⚠ 押した所は `data-pkc-format` で分かる(binder が読む)。
 *
 * 🔴 **並びと「その他」の中身は `format-bar-layout.ts` が正本**(#1982 段 3)。直接出すのは普段使いの 4 塊だけで、
 *   残りは隠した元(`format-more-source`)に**同じボタン**(同じ action / 説明 / 押せない状態)のまま置き、
 *   「その他」を押すと binder がそれを読んで一覧にする(右の列の「その他 ▾」と同じ作法 ── 判定を 2 本に分けない)。
 * 🔴 **帯は 1 段**(#2177 段 1)。`role="toolbar"` と名前を持ち、右端に字数の枠(`EDIT_STATS_FIELD`)の器を置く。
 */
export function buildFormatBar(): HTMLElement {
  const bar = document.createElement('div');
  bar.setAttribute('data-pkc-region', 'format-bar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '書式');
  for (const items of FORMAT_BAR_GROUPS) {
    const group = document.createElement('div');
    group.setAttribute('data-pkc-field', FORMAT_GROUP_FIELD);
    for (const item of items) group.append(buttonFor(item, true));
    bar.append(group);
  }
  const more = markIconOnly(document.createElement('button'));
  more.type = 'button';
  more.setAttribute('data-pkc-action', 'open-format-more');
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-label', 'その他の書式と道具を開く');
  more.title = FORMAT_MORE_MENU_HINT;
  more.append(iconSpan('more'), labelSpan(FORMAT_MORE_MENU_LABEL), menuCaret());
  bar.append(more);
  const source = document.createElement('div');
  source.setAttribute('data-pkc-field', FORMAT_MORE_SOURCE_FIELD);
  source.hidden = true;
  for (const g of FORMAT_BAR_MORE_GROUPS) {
    const box = document.createElement('div');
    box.setAttribute('data-pkc-group', g.group);
    for (const item of g.items) box.append(buttonFor(item, false));
    source.append(box);
  }
  bar.append(source);
  // 🔴 ▾ の一覧の元(文字色 / 配置)── 「その他」と同じく、隠したボタンを binder が読んで一覧にする
  for (const id of Object.keys(FORMAT_BAR_MENUS) as FormatMenuId[]) {
    const box = document.createElement('div');
    box.setAttribute('data-pkc-field', FORMAT_MENU_SOURCE_FIELD);
    box.setAttribute(FORMAT_MENU_ATTR, id);
    box.hidden = true;
    for (const item of FORMAT_BAR_MENUS[id]) box.append(buttonFor(item, false));
    bar.append(box);
  }
  // 🔑 字数の枠の器(右端。中身は `detail.ts` が入れる ── 選んでいないときも器は残り、帯は動かない)
  const stats = document.createElement('div');
  stats.setAttribute('data-pkc-field', EDIT_STATS_FIELD);
  bar.append(stats);
  return bar;
}

/** 帯に直接出すボタンのうち、いま「その他」へ回している物(帯の並び順)。⚠ binder の「その他」の一覧の先頭に並ぶ。 */
export function tuckedFormatItems(bar: ParentNode): HTMLButtonElement[] {
  return [...bar.querySelectorAll<HTMLButtonElement>(`[data-pkc-field="${FORMAT_GROUP_FIELD}"] > button[${OVERFLOW_ATTR}]`)];
}

/**
 * 🔴 **書式の帯を 1 段に収める**(#2177 段 1。標準書 §2「折り返して段を増やさない」)。
 *
 * 幅が足りないとき、`FORMAT_BAR_FOLD_ORDER` の順に「その他」へ回す(印 `data-pkc-overflow` ── 見た目だけ消える。DOM には残るので、
 *   ショートカットキー・操作を探す・灰色の判定は今までどおり元のボタンを読む)。中身が全部回った塊も畳む(塊の間の空きを残さない)。
 * 🔑 測るのは「はみ出しているか」(`scrollWidth > clientWidth`)だけ。画面の幅の数字を持たない。
 * ⚠ 右端の字数の枠は**縮む側**(選んだ範囲の字数で帯の中身が出入りしない ── 打つたびに書式のボタンが消えたり戻ったりしない)。
 *   ただし空でも一定の取り分(CSS の `min-width`)を持つ ── 回す量はその取り分ごと測る。入り切らない字は「…」と title。
 *   全体の字数だけは縮めない(桁が増えたときだけ測り直しが要る ── `watchFormatBarFit`)。
 * ⚠ 幅 0(出ていない・単体の happy-dom)では何もしない ── 0 で測ると全部回してしまう。
 * @returns 回した物の数(幅 0 で測らなかったときは `-1`)
 */
export function fitFormatBar(bar: HTMLElement): number {
  if (bar.clientWidth === 0) return -1;
  const items = FORMAT_BAR_FOLD_ORDER.map((id) => bar.querySelector<HTMLElement>(`:scope > [data-pkc-field="${FORMAT_GROUP_FIELD}"] > [${BAR_ITEM_ATTR}="${id}"]`)).filter(
    (b): b is HTMLElement => b !== null,
  );
  const groups = [...bar.querySelectorAll<HTMLElement>(`:scope > [data-pkc-field="${FORMAT_GROUP_FIELD}"]`)];
  for (const el of [...items, ...groups]) el.removeAttribute(OVERFLOW_ATTR);
  const over = (): boolean => bar.scrollWidth > bar.clientWidth;
  let folded = 0;
  for (const el of items) {
    if (!over()) break;
    el.setAttribute(OVERFLOW_ATTR, '');
    folded += 1;
    for (const g of groups) {
      if (g.hasAttribute(OVERFLOW_ATTR)) continue;
      if ([...g.children].every((c) => c.hasAttribute(OVERFLOW_ATTR))) g.setAttribute(OVERFLOW_ATTR, '');
    }
  }
  return folded;
}

/**
 * 帯を 1 段に保つ見張り。幅・全体の字数の枠の幅・字体の到着で測り直す。返り値は止める関数。
 * ⚠ 測り直すのは条件(帯の幅・全体の字数の枠の幅)が変わったときだけ ── 自分が回した変更で鳴っても輪にならない。
 * ⚠ `ResizeObserver` が無い環境では 1 度だけ測る。
 */
export function watchFormatBarFit(bar: HTMLElement): () => void {
  let key = '';
  const refit = (force = false): void => {
    const total = bar.querySelector<HTMLElement>(`[data-pkc-field="${EDIT_STATS_FIELD}"] > [data-pkc-field="total-chars"]`);
    const next = `${String(bar.clientWidth)}|${String(total?.scrollWidth ?? 0)}`;
    if (!force && next === key) return;
    key = next;
    fitFormatBar(bar);
  };
  refit(true);
  if (typeof ResizeObserver === 'undefined') return () => {};
  const ro = new ResizeObserver(() => refit());
  ro.observe(bar);
  const stats = bar.querySelector<HTMLElement>(`[data-pkc-field="${EDIT_STATS_FIELD}"]`);
  if (stats !== null) ro.observe(stats);
  const fonts = (bar.ownerDocument as Document & { fonts?: FontFaceSet }).fonts;
  const onFonts = (): void => refit(true);
  fonts?.addEventListener?.('loadingdone', onFonts);
  return () => {
    ro.disconnect();
    fonts?.removeEventListener?.('loadingdone', onFonts);
  };
}

/**
 * 🔴 **1 行ずつ打つ編集のあいだ、本文全体に効くボタンを灰色にする**(台帳 #1852 I2 / 依頼 78-4。Gemini 回答 = 推薦 B)。
 *
 * - 対象は「番号を振り直す」(「完了項目を末尾へ」は 87-2 でカーソルのあるリストだけに効くようになり、対象から外した)。1 行ずつ打つ編集の欄は**押した 1 ブロックだけ**を持つので、
 *   本文全体には効かない(押すと「「全文を編集」に切り替えてください」と案内が出るだけだった)。
 * - 押す前に分かるよう、灰色にして、マウスを載せると理由を出す。**ボタンの場所は変えない**。
 * - ⚠ `disabled` にはしない ── 押したときの案内(binder の `RENUMBER_LIVE_NOTE` など)は残す。
 *   灰色は `aria-disabled` + CSS(`button[aria-disabled='true']`)で出す。
 * @param bar 書式の帯
 * @param live 1 行ずつ打つ編集のとき真。偽にすると元の説明と見た目に戻る
 */
export function syncWholeNoteTools(bar: ParentNode, live: boolean): void {
  for (const [action, rest] of WHOLE_NOTE_TOOLS) {
    const btn = bar.querySelector<HTMLElement>(`[data-pkc-action="${action}"]`);
    if (btn === null) continue;
    if (live) {
      btn.setAttribute('aria-disabled', 'true');
      btn.title = WHOLE_NOTE_REASON;
    } else {
      btn.removeAttribute('aria-disabled');
      btn.title = rest;
    }
  }
}

/** 灰色のときに出す理由。⚠ 「全文を編集」は画面のボタンの字(`detail.ts`)と同じ。 */
export const WHOLE_NOTE_REASON = '1 行ずつ打つ編集では使えません。「全文を編集」に切り替えると使えます';

/**
 * 灰色にするボタンと、元の説明。
 * 🔴 「完了項目を末尾へ」は入れない(台帳 #1852 / 依頼 87-2 の残り)── 効く範囲が「カーソルのあるリスト」になったので、
 *   1 ブロックだけの欄でも同じ範囲で効く。本文全体が要るのは「番号を振り直す」だけ。
 */
const WHOLE_NOTE_TOOLS: ReadonlyArray<readonly [string, string]> = [['renumber-lists', RENUMBER_TITLE]];
