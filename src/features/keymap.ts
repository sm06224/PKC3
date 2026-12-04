/**
 * ショートカットキーの正本(user 指示 2026-08-18)。
 *
 * > 「**PKC2 相当以上のショートカットキー機能とショートカットキーのカスタマイズ機能、
 * > デフォルトは PKC2 の操作感に寄せること**」
 *
 * ## なぜ「表」を作るのか(#7 型の予防)
 *
 * 直す前、キーの判定は **4 か所**に散っていた ──
 * `adapter/ui/actions/binder.ts`(全域 + 編集欄)/ `adapter/ui/render/row-swap.ts`(行の欄)/
 * `adapter/ui/render/detail.ts`(全文編集・取り消し)。同じ問いに答える口が複数あると
 * **片方だけ壊しても届かない**(CLAUDE.md §7)し、カスタマイズを載せる場所も定まらない。
 * 🔑 だから **「どのキーがどのコマンドか」だけをここへ寄せる**。実際の処理は
 * 今まで通りそれぞれの面が持つ ── 面の事情(焦点・封印・断り文)まで集めると別の泥沼になる。
 *
 * ⚠ ここは **features 層** = 純関数のみ。保存(localStorage)と `KeyboardEvent` の購読は
 * `adapter/ui/render/keymap.ts`(`editor-mode.ts` / `page-format.ts` と同じ分け方)。
 * ⚠ **flag ではない**(user 指示 2026-07-30「正規設定と分離」)。15 枠は 1 つも使わない。
 * ⚠ **URL パラメータも作らない**(user 指示 2026-08-07「クエリパラメータを抜け穴にしない」)。
 */

import { CALLOUT_CHOICES, calloutLabel } from './markdown/text-ops';

/** 修飾キーの状態 + 基本キー。⚠ `mod` は **Ctrl と ⌘ の両方**(下の注記)。 */
export interface Chord {
  /**
   * 🔴 **Ctrl と ⌘ を 1 つに畳む**。Windows の人は Ctrl、mac の人は ⌘ を押す ── **同じ操作の別名**である。
   * ⚠ 分けると「mac だけ効かない近道」が必ず生まれる(PKC2 が実際にそう作っていた)。
   * 🔴 **ただし mac の `Ctrl` は畳まない**(#1163 依頼 181)── mac の文字入力は `Ctrl+H`(1 字消す)・
   *   `Ctrl+K`(行末まで消す)・`Ctrl+B`(1 字戻る)を昔から使う。`Ctrl` も受けると「置換」「リンク」「太字」が
   *   先に効いて、文章が書けなくなる。mac では `⌘` だけを `mod` とし、`Ctrl` は OS 標準へ返す(`chordOf`)。
   */
  readonly mod: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** 正規化済みの基本キー(`B` / `1` / `[` / `ArrowLeft` / `F1` / `Space` …)。 */
  readonly key: string;
}

/** どの面で効くか。⚠ `global` は document で受けるので**他の全部と重なりうる**。 */
/**
 * ⚠ **`dual` を分けている理由**(2026-08-19)── 「反対のペインへ写す / 移す」は
 * **2 ペインの面にしか存在しない操作**である。`filer` に混ぜると、左の列の表に
 * 焦点があるときも設定画面に並び、押しても何も起きない鍵になる(dead key)。
 * 🔑 逆に**両方に在る操作**(開く / ゴミ箱 / 行送り)は `filer` 1 つのまま ──
 *   user に同じ操作を 2 回割り当て直させない(#273 で確立した規律)。
 */
/**
 * 🔴 **文脈 `list` は #813 段③ で消えた**(左の列の「一覧」タブを外したため)。
 * 行送り / 開く / 横の枠へ開く(`filer-row-down` / `filer-row-up` / `filer-open` /
 * `filer-open-stack`)は、**`filer`(フォルダの表と 2 ペイン)だけ**が名乗る。
 */
/**
 * 🔴 **`reading` / `window` を分けている理由**(#1042 C3。裁定 2026-09-25 Q3 = A)。
 *
 * ⚠ 最初の稿は `deselect-entry` の `Escape` を `global` にしたが、`global` は
 *   **どの文脈とも重なる**ので `row-cancel`(行の編集をやめる)/ `cancel-edit`
 *   (編集をやめる)と同じ鍵を名乗れず、`contextsOverlap` に断られた。
 * 🔑 `reading`(ノートを読んでいるとき)と `window`(別のウィンドウ)は
 *   **どちらとも重ならない**専用の文脈にして、緩めずに通す。
 * ⚠ `reading` を `window` より**先に試す**(`binder.ts` の `onShortcut`)──
 *   `close-pane` は押しボタンの `disabled` しか見ないので(`hidden` は見ない)、
 *   先に試すと**常に「効いた」ことになり**、ノートが開いていても閉じられなく
 *   なる。`deselect-entry` は「開いているノートが無ければ何もしない」を
 *   自分の中で判定するので、先に試しても安全である。
 */
export type KeyContext =
  | 'global'
  | 'editor'
  | 'append'
  | 'row'
  | 'live'
  | 'filer'
  | 'dual'
  | 'reading'
  | 'window';

/**
 * 🔴 **どこで効くかの見出し**(2026-08-26 に adapter からここへ移した)。
 *
 * ⚠ user は「文脈」とは呼ばない ── **どこで効くか**で書く。
 * 🔑 **features 層に置く理由**:設定画面(`keymap-panel.ts`)だけでなく、
 *   操作を名前で探す面(#425 段①)も「なぜ押せないか」をこの字で言う ──
 *   adapter に置いたままだと、純関数側が**同じ字を書き直す**ことになる
 *   (CLAUDE.md §7「同じ問いに答える口を 2 つ作らない」)。
 */
/** 文脈の見出し。⚠ test が「名乗った文脈の下に出ているか」を全数で突き合わせる。 */
export const CONTEXT_LABELS: Readonly<Record<KeyContext, string>> = {
  // 🔴 文字を打っている間は、`whileTyping` を名乗る一部の操作しか効かない(#1163 依頼 117-2 = A。
  //   マニュアルには書いてあったが、設定の画面の見出しには書いていなかった)
  global: '画面のどこでも(文字を打っている間は一部を除く)',
  editor: '2 ペインの編集(原文と題名の欄)',
  append: '追記の欄',
  row: '行の編集(開いている行の欄)',
  live: '1 画面での編集(画面ぜんたい)',
  /**
   * ⚠ **2 ペインでも効く**(2026-08-20)── 開く / ゴミ箱 / 行送りは両方の面で
   *   同じ意味なので `filer` 1 つのままにしてある(user に同じ操作を 2 回
   *   割り当て直させない)。見出しがどちらか一方だけを名乗ると**嘘になる**。
   */
  filer: 'フォルダの一覧と 2 ペイン(行を選んでいるとき)',
  /** ⚠ こちらは**2 ペインにしか存在しない操作**だけ(反対側へ写す / 移す など)。 */
  dual: '2 ペインだけの操作(そのペインにフォーカスがあるとき)',
  /** ⚠ 何も編集していないときだけ効く(#1042 C3)。 */
  reading: 'ノートを読んでいるとき',
  /** ⚠ 予定表・連絡先の別ウィンドウ、および中央の面(query/settings/help など)。 */
  window: '別のウィンドウ',
};

/**
 * 🔴 **その文脈で効くのは「どういうとき」か**(#1087 の見直し 2026-10-14)。
 *
 * ⚠ 上の `CONTEXT_LABELS` は**見出し**(名詞句)で、「…とき」で終わる物と終わらない物が混ざっている。
 *   「操作を探す」の灰色の理由が、見出しの末尾に `にいるときだけ効きます` を機械的に付けていたので、
 *   「ノートを読んでいるときにいるときだけ効きます」のような壊れた文が出た。
 * 🔑 **ここは「…とき」で終わる句だけ**を持つ ── 文は `onlyWhenSentence` 1 か所で組む。
 *   `Record<KeyContext, …>` なので、文脈を足して書き忘れると tsc が落とす。
 * ⚠ 見出しと食い違えないこと(同じ場所を指す。全数は test が見る)。
 */
export const CONTEXT_WHEN: Readonly<Record<KeyContext, string>> = {
  global: 'どの画面でも',
  editor: '2 ペインの編集で、原文か題名の欄にカーソルがあるとき',
  append: '追記の欄にカーソルがあるとき',
  row: '1 画面の編集で、開いている行の欄にカーソルがあるとき',
  live: '1 画面で編集していて、画面ぜんたいにフォーカスがあるとき',
  filer: 'フォルダの一覧か 2 ペインで、行を選んでいるとき',
  dual: '2 ペインで、そのペインにフォーカスがあるとき',
  reading: 'ノートを読んでいるとき',
  window: '集計・システム・ヘルプなどの画面を開いているとき',
};

/** 欄の中で押す文脈(カーソルが本文などの欄に在るときだけ効く物)。 */
export const IN_FIELD_CONTEXTS: ReadonlySet<KeyContext> = new Set<KeyContext>(['editor', 'append', 'row', 'live']);

/** 「操作を探す」が押せない理由の 1 文(文脈が複数なら「または」でつなぐ)。⚠ 文を組む口はここ 1 つ。 */
export function onlyWhenSentence(contexts: readonly KeyContext[]): string {
  return `${contexts.map((c) => CONTEXT_WHEN[c]).join('、または')}だけ効きます`;
}

/** 並びの順。⚠ `KEY_COMMANDS` の並びを尊重しつつ、文脈ごとに固める。 */
/**
 * ⚠ **`KeyContext` を 1 つ残らず並べる。** 抜けた文脈のコマンドは
 * `primaryContext` の既定で **`global`(「画面のどこでも」)へ落ちる** ──
 * 2026-08-18 に `filer` を足したとき実際に踏んだ:「行に焦点があるときだけ」が
 * 売りの 4 つの鍵が、設定画面で**「画面のどこでも Delete」**と名乗っていた
 * (= この面の中心的な安全主張の真逆)。全数は test が pin する。
 */
export const CONTEXT_ORDER: readonly KeyContext[] = [
  'global',
  // ⚠ `global` の隣に置く(#1042 C3)── `reading`(ノートを読んでいるとき)/
  //   `window`(別のウィンドウ)は `deselect-entry` / `close-pane` が**専用に**
  //   名乗る文脈で、足し忘れると「画面のどこでも」へ落ちる(同じ罠。上の注記)。
  'reading',
  'window',
  'filer',
  // ⚠ **`filer` の次に置く**(近い面どうしを離さない)。⚠ 足し忘れると、
  //   `dual` しか名乗らないコマンドが `primaryContext` の既定で
  //   **「画面のどこでも」の下へ落ちる**(嘘の見出し。test が全数で突き合わせる)。
  'dual',
  'editor',
  'append',
  'row',
  'live',
];

/** そのコマンドの代表文脈(並び順で一番手前にある文脈)。 */
export function primaryContext(cmd: KeyCommand): KeyContext {
  for (const c of CONTEXT_ORDER) if (cmd.contexts.includes(c)) return c;
  return 'global';
}

export interface KeyCommand {
  readonly id: string;
  /** 設定画面・ヘルプに出る名前。⚠ 変えたらマニュアルも直す。 */
  readonly label: string;
  /**
   * どの面で効くか(複数可)。
   * ⚠ **複数になる理由がある** ── 書式の近道(太字 / 斜体 / リンク)は
   * 2 列の編集欄でも 1 面の行の欄でも同じ意味で効く(`binder.ts` が既にそう書いていた)。
   * 1 つに縛ると「同じ操作が 2 つの id を持つ」ことになり、設定画面に**同じ行が 2 度**出る。
   */
  readonly contexts: readonly KeyContext[];
  /**
   * 既定の割当(複数可 = 別名)。
   *
   * ## ⚠ 「空にしない」は**無条件ではない**(2026-09-13 に読み直した。#582 段②-2)
   *
   * 🔑 この戒めの**目的**は「**user が割当を変えたとき、元へ戻せなくなる**」ことを
   *   防ぐことである(`isDefault` / 「既定に戻す」が指す先が無くなる)。
   * ⚠ だから**一度も鍵を持たない操作には、この理由が当たらない** ── 戻る先が
   *   「割当なし」なので、戻し道は失われない(設定画面は `list.length === 0` を
   *   既に「**割当なし**」として描く)。
   *
   * 🔴 **空にしてよいのは「名前で呼ぶだけの操作」である。**
   *   パレット(`palette-rows.ts`)はこの表を回して行を作るので、**鍵を要求すると
   *   「名前で呼べる」= 「鍵が割り当ててある」になり、鍵を付けられない操作
   *   (実測 151 件)が 1 つもパレットに出せない**。
   * ⚠ 空にした id は `tests/features/keymap.test.ts` の `KEYLESS` に
   *   **身元で**足すこと ── 数で縛ると、うっかり空にした物と区別が付かない。
   */
  readonly defaults: readonly string[];
  /**
   * 打っている最中(入力欄に焦点がある)でも効かせるか。既定は false。
   * ⚠ `contexts` が `editor` / `append` / `row` / `live` のものは**そもそも欄の中の話**なので
   * この項目を見ない ── 見るのは `global` だけである。
   */
  readonly whileTyping?: boolean;
  /** ヘルプに出す 1 行の説明(無ければ label だけ出す)。 */
  readonly note?: string;
  /**
   * 🔴 **押せないときの理由**(#1087 の見直し 2026-10-14)。⚠ `note` は「何をする操作か」の説明で、
   *   灰色の行に流用すると理由にならない(「前に見ていたノートへ戻ります」と言われて、なぜ押せないか分からない)。
   * 🔑 `note` 自身が「…ときだけ効きます」と条件を言っている操作には要らない。
   *   条件で押せなくなる操作のうち、`note` が条件を言っていない物だけが持つ(「操作を探す」の灰色の行が最初に引く)。
   */
  readonly whyNot?: string;
  /**
   * 🔑 **画面には出さない、探すためだけの呼び名の揺れ**(#690 I5)。
   * ⚠ 一覧の検索は `label` / `note` に加えてここも見るので、user がどの言葉で
   *   覚えていても当たる ── ただし `note` と違って**描画では読まない**ので、
   *   画面には出ない字をここへ置ける(§6.1 の名前の規則は「画面の字」が対象)。
   */
  readonly alias?: string;
  /**
   * 🔑 **この操作は「相手のノート」を選んでから実行する**という宣言(#274 段①)。
   *
   * ⚠ **字を割る解釈器の代わり**である ── 「名前 + 相手」を 1 行に打たせて割ると、
   *   名前に空白を含む操作(10 件)で成り立たない(2026-09-14 の判断)。だから
   *   **宣言のある操作だけ**、選んだ後に相手を選ぶ小窓(`pickEntryInApp`)を出す。
   *   宣言が無い操作は、今までどおり**押した瞬間に走る**。
   * ⚠ 宣言を足したら、実行する側の表(`binder.ts` の `COMMAND_WITH_ENTRY`)にも
   *   同じ id を足すこと ── 食い違いは `tests/adapter/command-list.test.ts` が全数で見る。
   * 🔴 2026-10-01 時点で**宣言のある操作は 0 件**(既存の「移す」系は、実行の中で
   *   行き先を自分で聞くので、宣言は要らなかった)。欄と配線だけ先に用意してある。
   */
  readonly needs?: 'entry';
}

/**
 * 🔴 **コマンド表**(= user に見える全部)。
 *
 * 既定は **PKC2 の操作感**に寄せる(user 指示)── PKC2 で `Ctrl+S` だったものは
 * PKC3 でも `Ctrl+S`。PKC2 に無かったもの(履歴の前後・ペインの開閉)は PKC3 の
 * 既存の割当をそのまま既定にする(2026-08 に着地済みで、マニュアルにも載っている)。
 *
 * ⚠ **並び順がそのまま設定画面とヘルプの並び**である(面ごとに固まるよう並べる)。
 */
/**
 * 集計の入口の説明(Gemini 依頼 65-4、#1163 のコメント 6145748723 の回答 A)。
 * ⚠ 「タグごとに何件あるか」を探す人が、集計(グループ化 = タグ)に辿り着けるようにする 1 文。
 *   「集計」ボタンの説明(`collection-bar.ts`)と、操作を探すの説明(ここの `note`)の両方が使う。
 */
export const QUERY_ENTRY_NOTE = 'タグの一覧(何件ずつ)もここで見られます';

export const KEY_COMMANDS: readonly KeyCommand[] = [
  // ── 全域(document で受ける)
  {
    id: 'create-entry',
    label: 'ノートを作る',
    alias: '新規 作成 新しいノート',
    contexts: ['global'],
    // 🔴 既定は `Alt+N`(台帳 #1852、#1163 依頼 182 = A)。`Ctrl+N`(⌘N)は Chrome / Edge がページへ渡さず、新しいウィンドウが開く
    //    (`REFUSED` の `Mod+N`)。⚠ 保存済みの `Ctrl+N` は読み込みで断らない(`LEGACY_KEPT`)
    defaults: ['Alt+N'],
    note: 'いま選んでいる種類で作ります(編集中は効きません)',
  },
  {
    id: 'edit-entry',
    label: 'ノートを編集する',
    contexts: ['global'],
    defaults: ['Mod+E'],
    // ⚠ 「編集」の押しボタンは**ノートを選んでいるときだけ**在る(着地前レビュー 8)
    note: '選んでいるノートを編集する(ノートを選んでいるときだけ効きます)',
  },
  /**
   * 🔴 **開いているノートを閉じて、コレクションへ戻る**(#1032。
   * 既定 `Escape` は #1042 C3、裁定 2026-09-25 Q3 = A)。
   *
   * ⚠ **戻る道が画面に 1 つも無かった** ── ノートを選ぶと中央はそのノートになり、
   *   コレクションの操作へは**読み込み直す以外に戻れなかった**(「選択を解除」が
   *   外すのは印だけで、開いているノートには触らない)。
   * 🔑 マウスの側は「一覧の何も無い所を押す」(`binder.ts` の `onClick`)── こちらは
   *   その**近道**である(思想③「マウスで完結し、キーボードは近道」)。
   * 🔴 **最初の稿は `Escape` を `global` の既定にしたが、この file 自身の検めが
   *   断った**(2026-08 当時)── `global` は**どの文脈とも重なる**ので、
   *   `row-cancel`(行の編集をやめる)と同じ鍵を名乗れない。
   * 🔑 **2026-09-25 に専用の文脈(`reading`)を作って解いた**(上の型の注記)。
   *   `contextsOverlap` は緩めていない ── `reading` は `row` / `editor` とは
   *   重ならない専用の文脈である。
   * ⚠ 何も編集していないときだけ効く(判定は `binder.ts` の `deselect-entry` 実装 ──
   *   `phase !== 'ready'` または `selectedLid === null` なら何もしない)。
   */
  {
    id: 'deselect-entry',
    label: 'ノートを閉じる',
    contexts: ['reading'],
    defaults: ['Escape'],
    note: '中央がコレクションの画面に戻ります(一覧の何も無い所を押しても同じです)',
  },
  /**
   * 🔴 **ノートの中だけを探す小さな欄**(#1163 依頼 163 = 採用案 ③。Gemini 裁定 = 推薦どおり)。
   * ⚠ 読む画面の `Ctrl+F` は、これまで左の「本文ごと探す」欄(全ノート)へ行った。開いているノートの中だけを探す方法が無かったので、
   *   ノートを開いているときの `Ctrl+F` は**この欄**に替え、全ノートから探す道は `focus-search`(`Ctrl+Shift+F`)に残す。
   * ⚠ ノートを開いていないとき(一覧・設定など)の `Ctrl+F` は、これまでどおり左の欄へ行く(実体は `binder.ts`)。
   * 🔑 打っている最中でも効く(編集中は 2 ペインのプレビュー / ライブエディタの描かれた本文を探す)。
   */
  {
    id: 'find-in-note',
    label: 'このノートの中を探す',
    contexts: ['global'],
    defaults: ['Mod+F'],
    whileTyping: true,
    note: 'いま見ているノートの本文の中だけを探す小さな欄を出します(Enter で次・Shift+Enter で前の一致へ、Esc で閉じます。ノートを開いていないときは左の「本文ごと探す」欄へ移ります。ヘルプを開いている間は、ブラウザの検索が出ます)',
    alias: '探す 検索 ページ内 本文 ノート内 一致',
  },
  {
    id: 'focus-search',
    label: '本文ごと探す欄へ移る',
    contexts: ['global'],
    defaults: ['Mod+Shift+F'],
    note: '左の一覧の「本文ごと探す」欄(すべてのノートから探す)にフォーカスを移します',
    alias: '探す 検索 本文ごと探す 絞り込み 全ノート',
  },
  /**
   * 🔴 **別のウィンドウ・面を閉じる**(#1042 C3。裁定 2026-09-25 Q3 = A)。
   *
   * ⚠ 実体は既存の `close-pane`(押しボタンは `center.ts` の「× 閉じる」)を
   *   そのまま呼ぶ ── 2 つ目の「閉じる作法」を作らない(CLAUDE.md §10)。
   *   予定表・連絡先の別ウィンドウでは `services.closeViewWindow` が
   *   窓ごと閉じ、中央の面(query / settings / help など)を出しているときは
   *   本文へ戻る(× と同じ)。
   * ⚠ **`reading`(上の `deselect-entry`)より後に試す**(`binder.ts`)── 実体は
   *   押しボタンを `SHORTCUT_BUTTON` 経由で撃つので、`hidden` なボタン
   *   (面を出していないとき)でも「押せた」ことになってしまう。先に試すと
   *   ノートが開いていても閉じられなくなる。
   */
  {
    id: 'close-pane',
    // ⚠ 押しボタン(center.ts の「× パネルを閉じる」)と同じ字にする(#1053 の
    //   「何を + どうする」規則。この鍵は 2 つ目の「閉じる」ボタンを作らない)。
    label: '画面を閉じる',
    contexts: ['window'],
    defaults: ['Escape'],
    note: '別のウィンドウ(予定表・連絡先)ではウィンドウごと閉じます',
  },
  /**
   * 🔴 **日付を挿入する道具**(user 指示 2026-08-23)。
   * ⚠ 近道であって**主の口ではない** ── 主は書式の帯のボタン(マウスだけで完結する)。
   * ⚠ `Mod+;` は表計算系の「今日を入れる」と同じ位置 ── 覚え直さなくてよい。
   */
  {
    id: 'insert-date',
    label: '日付を挿入',
    contexts: ['global'],
    defaults: ['Mod+Semicolon'],
    whileTyping: true,
    note: '編集中だけ効きます(本文のカーソルの位置に入ります)',
    alias: '日付を入れる 入れる',
  },
  /**
   * 🔴 **いまの日時を 1 打鍵で入れる 5 つ**(#1966 2-C。PKC2 の作業ログの近道を戻す)。
   * 字の形は `NOW_STAMP_COMMANDS`(`features/datetime/datetime-format.ts`)1 か所。鍵は PKC2 と同じ位置:
   * - 時刻 `Ctrl + :` ── 日本語配列の `:` のキー(位置は `Quote`。US 配列では `Ctrl + '`)
   * - 日時 `Ctrl + Shift + ;`(US 配列の `Ctrl + :` もこれになる ── PKC2 と同じ)
   * - 曜日つき `Ctrl + D` / `Ctrl + Shift + D` / ISO 8601 `Ctrl + Shift + Alt + D`
   * ⚠ 文脈は本文の欄・追記の欄・章の欄だけ(`editor` / `row` / `append`)── 編集していないときの `Ctrl + D`(ブラウザのブックマーク)は奪わない。
   * ⚠ 日本語配列の `Ctrl + Shift + ;` は `Ctrl + +`(拡大)と同じ打鍵なので、日時の別名は足さない(拡大を奪わない)。
   *   日本語配列で日時を入れるのは `Ctrl + Shift + D`(曜日つき)か、操作を探す。
   * ⚠ `Ctrl + ;`(日付を挿入)は予定に載る `@日付` を小さなウィンドウで選ぶ別の命令。こちらは選ばずにその場の時刻を入れる。
   */
  {
    id: 'insert-now-time',
    label: 'いまの時刻を挿入',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+Quote'],
    whileTyping: true,
    note: 'カーソルの位置に 14:05:30 の形で入れます',
    alias: 'じこく 時間 タイム time いまの時刻を入れる 入れる',
  },
  {
    id: 'insert-now-datetime',
    label: 'いまの日時を挿入',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+Shift+Semicolon'],
    whileTyping: true,
    note: 'カーソルの位置に 2026/11/15 14:05:30 の形で入れます',
    alias: 'にちじ 日付 時刻 datetime いまの日時を入れる 入れる',
  },
  {
    id: 'insert-now-date-weekday',
    label: '曜日つきの日付を挿入',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+D'],
    whileTyping: true,
    note: 'カーソルの位置に 26/11/15 日 の形で入れます(今日の日付と曜日)',
    alias: 'ようび 日付 date 曜日つきの日付を入れる 入れる',
  },
  {
    id: 'insert-now-datetime-weekday',
    label: '曜日つきの日時を挿入',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+Shift+D'],
    whileTyping: true,
    note: 'カーソルの位置に 26/11/15 日 14:05:30 の形で入れます',
    alias: 'ようび にちじ 日付 時刻 曜日つきの日時を入れる 入れる',
  },
  {
    id: 'insert-now-iso',
    label: 'いまの日時を ISO 8601 で挿入',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+Alt+Shift+D'],
    whileTyping: true,
    note: 'カーソルの位置に 2026-11-15T14:05:30+09:00 の形で入れます(時差つき)',
    alias: 'あいえすおー 日時 iso8601 timestamp いまの日時を ISO 8601 で入れる 入れる',
  },
  /**
   * 🔴 **その場で計算する**(#766 D-2、2026-09-08)。
   *
   * ⚠ 入口が**本文に打つことだけ**だった ── 「操作を探す」で「計算」と打っても
   *   **0 行**、書式パネルにも無い。マニュアル自身が「名前を忘れても**操作を探す**で
   *   引けます」と書いているのに、この機能だけそこに居なかった。
   * 🔑 **画面に物は 1 つも増えない**(探したときだけ出る)── 書式の帯は 14 個で
   *   横に長く、これ以上ボタンを増やせない(#766 D-3 を退けた理由)。
   * ⚠ 既定の鍵は**空にできない**(この表の規則)── `Alt+Shift+C`(Calc)は
   *   他のどの既定とも重ならず、ブラウザも取らない。
   * ⚠ `note` に**打ち方**を書き、`alias`(画面に出ない)に「けいさん」を置く ── 一覧は
   *   `label` / `note` / `alias` を見るので、「けいさん」でも「2+3=」でも当たる(かな・カナの揺れは一覧側で均す)。
   */
  {
    id: 'inline-calc',
    label: 'この行を計算する',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+C'],
    whileTyping: true,
    alias: 'けいさん',
    note: 'いまカーソルのある行を計算して、行の終わりに計算結果を入れます(本文では 2+3= のように = を最後に打って Enter でも計算します)',
  },
  /**
   * 🔴 **ノートへのリンクを入れる**(#427 段②)。
   * ⚠ 近道であって**主の口ではない** ── 主は書式の帯のボタン(マウスだけで完結する)。
   * ⚠ `Mod+Shift+K` は `Mod+K`(リンク)の**隣**に置いた ── 用が近いので覚えやすい。
   *   ⚠ `[[` で出す形は採らない(理由は `features/entry-ref/entry-pick.ts` の冒頭)。
   */
  {
    id: 'insert-entry-link',
    label: 'ノートリンクを挿入',
    contexts: ['global'],
    defaults: ['Mod+Shift+K'],
    whileTyping: true,
    note: '編集中だけ効きます(題名で探して、カーソルの位置にリンクが入ります)',
    alias: 'ノートリンクを入れる 入れる',
  },
  /**
   * 🔴 **雛形を入れる**(#196 / B-2 段②-b)。
   * ⚠ 近道であって**主の口ではない** ── 主は書式の帯のボタン。
   * ⚠ `Mod+/` は「`/` で雛形」という市井の記憶に乗せてある ── ただし
   *   **打鍵に追随して出る形は採らない**(理由は `features/snippet/snippet-menu.ts`)。
   */
  {
    id: 'insert-snippet',
    label: 'テンプレートを挿入',
    contexts: ['global'],
    defaults: ['Mod+Slash'],
    whileTyping: true,
    note: '編集中だけ効きます(本文のカーソルの位置に入ります)',
    alias: 'テンプレートを入れる 入れる',
  },
  {
    id: 'toggle-replace',
    label: '置換の欄を開く / 閉じる',
    contexts: ['global'],
    defaults: ['Mod+H'],
    whileTyping: true,
    // ⚠ 帯は**編集中しか画面に無い**(着地前レビュー 8)── 閲覧中に押しても何も起きない
    note: '編集中だけ効きます(置換は編集している本文に効くため)',
  },
  /**
   * 🔴 **整理の面の鍵**(user 裁定 2026-08-18「**OS のファイラ動作に似せる方向で
   * 平仄も合わせて**」)。⚠ 効くのは**フォルダの表に焦点があるとき**だけ ──
   * 面をまたいで効かせると、#240 の着地前レビューで踏んだ「見えない所で印が増える /
   * 現在地が動く」を繰り返す。
   */
  {
    id: 'filer-open',
    label: '行を開く(フォルダなら中へ)',
    contexts: ['filer', 'dual'],
    // ⚠ `F3` は古典 4 実装(TC / DC / FAR / Krusader)の「見る」と同じ位置
    defaults: ['Enter', 'F3'],
    note: 'OS のファイラと同じ。行を選んで Enter(F3 でも開きます)',
  },
  /**
   * 🔴 **選んだノートを横の枠(スタック)へ開く**(#1092)。
   *
   * ⚠ 中央のノートは開いたまま、横の枠にポンと追加して並べる(Alt+Enter / Option+Enter)。
   * 🔑 フォルダ・2 ペインで共通の鍵。
   */
  {
    id: 'filer-open-stack',
    label: 'スタックへ開く',
    contexts: ['filer', 'dual'],
    defaults: ['Alt+Enter'],
    note: '中央のノートはそのまま、選んだノートをスタックに並べます',
  },
  {
    id: 'filer-parent',
    label: '親フォルダへ移る',
    contexts: ['filer', 'dual'],
    defaults: ['Backspace', 'Alt+ArrowUp'],
  },
  {
    id: 'filer-trash',
    label: 'ゴミ箱へ移す',
    alias: '削除 消す',
    contexts: ['filer', 'dual'],
    // ⚠ `F8` は古典 4 実装が一致している鍵 ── 操作行にもそう書いてある
    defaults: ['Delete', 'F8'],
    note: '選んでいるものを移します。ゴミ箱を空にするまで戻せます(選択が無ければカーソルの行)',
  },
  {
    id: 'filer-select-all',
    label: 'いま出ている行をぜんぶ選ぶ',
    contexts: ['filer', 'dual'],
    defaults: ['Mod+A'],
  },
  /**
   * 🔴 **行送り**(user 裁定 2026-08-18「**行送りに上下キーを使うは提案通りで OK**」)。
   *
   * ⚠ これが無いと、**キーボードだけでは行に到達できない** ── 焦点はマウスで
   * 1 回押さないと作れず、`Enter` / `Delete` は「近道」ですらなかった。
   * 🔑 **送ると印も動く**(OS のファイラと同じ = 焦点と選択が一致する)。
   *   ⚠ ただし**中央のノートは開き直さない** ── 開くのは `Enter` の仕事である
   *   (裁定「Enter は閲覧を開始」)。送るたびに本文を読み直すと、
   *   1 行ごとに worker 往復が起きる。
   */
  {
    id: 'filer-row-down',
    label: '次の行へ移る',
    contexts: ['filer', 'dual'],
    defaults: ['ArrowDown'],
    note: '2 ペインではカーソルだけが動きます(選択は Space)',
  },
  {
    id: 'filer-row-up',
    label: '前の行へ移る',
    contexts: ['filer', 'dual'],
    defaults: ['ArrowUp'],
  },
  {
    id: 'filer-extend-down',
    label: '次の行まで選び足す',
    contexts: ['filer', 'dual'],
    defaults: ['Shift+ArrowDown'],
    note: '起点は最後に選んだ行',
  },
  {
    id: 'filer-extend-up',
    label: '前の行まで選び足す',
    contexts: ['filer', 'dual'],
    defaults: ['Shift+ArrowUp'],
  },
  /**
   * 🔴 **先頭・末尾・1 画面ぶん**(依頼 337。Gemini 回答 = A)。直す前は ↑↓ と Shift+↑↓ だけで、Home / End を
   * 押すと一覧は端まで動くのに、選んでいる行はそのままだった。パソコンのファイルの画面と同じ動き。
   * ⚠ 送り方は ↑↓ と同じ(左の列は印も動く / 2 ペインはカーソルだけ。中央のノートは開き直さない)。
   */
  {
    id: 'filer-row-first',
    label: '先頭の行へ移る',
    contexts: ['filer', 'dual'],
    defaults: ['Home'],
  },
  {
    id: 'filer-row-last',
    label: '最後の行へ移る',
    contexts: ['filer', 'dual'],
    defaults: ['End'],
  },
  {
    id: 'filer-row-page-up',
    label: '1 画面ぶん前の行へ移る',
    contexts: ['filer', 'dual'],
    defaults: ['PageUp'],
    note: '画面に見えている行の数だけ戻ります',
  },
  {
    id: 'filer-row-page-down',
    label: '1 画面ぶん次の行へ移る',
    contexts: ['filer', 'dual'],
    defaults: ['PageDown'],
    note: '画面に見えている行の数だけ進みます',
  },
  /**
   * 🔴 **左の列の行からの整理 3 つの鍵**(#215)。
   *
   * ⚠ 文脈は `filer` **だけ** ── 2 ペインには同じ操作の鍵が既に在る(`dual-rename` F2 /
   *   `dual-move-to-other` F6 / `dual-new-note` Shift+F4)。**同じ操作は同じ鍵**にする
   *   (押す面が違っても、指が覚えた鍵をそのまま使える)。文脈が重ならないので
   *   割当の衝突にはならない(`contextsOverlap`)。
   * 🔑 実体は右クリックの項目と**同じ受け手**(`binder.ts` の `FILER_KEY_ACTION`)。
   */
  {
    id: 'filer-rename',
    label: '名前を変える',
    alias: '名前変更 改名 リネーム 題名を変える',
    contexts: ['filer'],
    defaults: ['F2'],
    note: '行の題名の所で打ち替えます(Enter で確定、Esc でやめます)',
  },
  {
    id: 'filer-move',
    label: 'フォルダへ移す…',
    contexts: ['filer'],
    defaults: ['F6'],
    note: '移動先のフォルダを選びます(選択があれば、その全部を移します)',
  },
  {
    id: 'filer-new-in-folder',
    label: '中にノートを作る',
    contexts: ['filer'],
    defaults: ['Shift+F4'],
    note: 'フォルダの行で押します(作ってそのまま編集に入ります)',
  },
  /**
   * 🔴 **2 ペインだけの鍵**(2026-08-19 の作り直し。設計 doc §3-3)。
   *
   * ⚠ 割当は古典 4 実装(Total Commander / Double Commander / FAR / Krusader)で
   *   **一致しているもの**を採った ── `F5 写す / F6 移す / F7 作る / F8 消す`。
   * 🔑 **操作行のラベルはこの表から作る**(Krusader 方式)── user が鍵を変えたら
   *   画面の字も追従する。⚠ 直書きすると、変えた瞬間に**画面が嘘をつく**。
   */
  {
    id: 'dual-mark',
    label: '行の選択を切り替える(次の行へ移る)',
    contexts: ['dual'],
    defaults: ['Space', 'Insert'],
    note: 'カーソルは選択と別です。見て回るのは矢印、選ぶのは Space',
  },
  {
    id: 'dual-copy-to-other',
    // ⚠ 「写す」ではなく「コピー」(#587 D-1)── 同じ操作に 3 通りの字が在った
    label: '反対のペインへコピー',
    contexts: ['dual'],
    defaults: ['F5'],
    note: '元は残ります(選択が無ければカーソルの行)',
  },
  {
    id: 'dual-move-to-other',
    label: '反対のペインへ移す',
    contexts: ['dual'],
    defaults: ['F6'],
    note: '選択が無ければカーソルの行が動きます',
  },
  {
    id: 'dual-rename',
    label: '名前を変える',
    alias: '名前変更 改名 リネーム 題名を変える',
    contexts: ['dual'],
    defaults: ['F2'],
    note: 'その場で打ち替えます',
  },
  {
    id: 'dual-new-folder',
    label: 'フォルダを作る',
    contexts: ['dual'],
    defaults: ['F7'],
    note: 'いまの場所に作ります',
  },
  /**
   * 🔴 **整理の面で、入れ物だけでなく中身も作れるようにする**(#273)。
   *
   * ⚠ 直す前は `dual-new-folder` しか無く、**「フォルダは作れるがノートは作れない」**
   *   という非対称だった ── 整理の途中で「ここに 1 枚メモを置きたい」と思っても、
   *   左の列へ戻って作り、開き直して移す、という 3 手が要った。
   * 🔑 鍵は **`Shift+F4`** ── Total Commander / Krusader が「新しいテキスト file」に
   *   割り当てている手であり、`F7`(フォルダ)と隣り合わない
   *   (⚠ 隣り合わせると、押し間違いで**別の種類**ができる)。
   */
  {
    id: 'dual-new-note',
    label: 'ノートを作る',
    alias: '新規 作成 新しいノート',
    contexts: ['dual'],
    defaults: ['Shift+F4'],
    note: 'いまの場所に作ります(作っても本文へは移りません。整理を続けられます)',
  },
  {
    id: 'dual-other-pane',
    label: '反対のペインへ移る',
    contexts: ['dual'],
    defaults: ['Tab'],
  },
  /**
   * 🔴 **文字を打っている間にも面へ移れる別名を足す**(#721。cowork 評価レポート)。
   *
   * ⚠ mac で `⌥+1` / `⌥+2` / `⌥+6` が「打っている最中に効かない」と報告された。
   *   実装を読むと**壊れてはいない** ── `Alt+<数字>` は `typesCharacter` が真
   *   (mac では `⌥1` が `¡` を打つ)なので、打鍵中の門が**わざと**止めている。
   * 🔑 だから直すのは門ではなく**入口の数**である:`Mod` を足した和音は
   *   `typesCharacter` が偽になるので、同じ操作へ**打鍵中でも通る道**が 1 本増える。
   * ⚠ **既定は外さない** ── 体で覚えた `Alt+1` はそのまま効く(#241 段⑥-a と同じ
   *   理由。保存済みの割当もずらさない)。`open-settings` の
   *   `['Alt+3', 'Mod+Comma']` が先にこの形を取っている。
   * ⚠ **別名を足すだけでは効かない** ── 門は「コマンドが名乗る **かつ** その和音が
   *   文字を打たない」の 2 条件なので、`whileTyping` を併せて立てる。立てないと
   *   `note` が嘘になる(CLAUDE.md「『Alt+3 で開けます』と書いてはいけない」)。
   * 🔑 本文の面は**編集の面そのもの**なので、戻るのを止める理由が無い
   *   (`SET_VIEW_MODE` の「本文へ戻る道は塞がない」と同じ判断)。集計は編集中は
   *   引き続き**声に出して断る** ── 打鍵中でも「絞り込み欄に打っている」ような
   *   編集中でない場面では、そのまま開く。
   */
  {
    id: 'view-detail',
    label: '本文へ移る',
    contexts: ['global'],
    defaults: ['Alt+1', 'Mod+Alt+1'],
    whileTyping: true,
    note: '文字を打っている間に効くのは Ctrl+Alt+1(Mac は ⌘+Alt+1)のほうです(Alt+1 は文字が入るキーなので、打っている間は効きません)',
    whyNot: 'いま本文を開いています',
  },
  {
    id: 'view-query',
    label: '集計へ移る',
    contexts: ['global'],
    defaults: ['Alt+2', 'Mod+Alt+2'],
    whileTyping: true,
    note: `${QUERY_ENTRY_NOTE}。` + '文字を打っている間に効くのは Ctrl+Alt+2(Mac は ⌘+Alt+2)のほうです(本文を編集している間は、「編集を保存する」か「編集をやめる」を押すと開けます)',
  },
  {
    /**
     * 🔴 **段組みを順ぐりに変える**(#522。user 指示 2026-08-28
     * 「**段組表示を表示変更導線をセンターペインもしくはショートカット、
     * コンテキストメニューに用意したいくらいには気に入った**」)。
     *
     * 🔑 **常設の物を増やさない**(#501「増えすぎたボタンを整理する」と逆向きに
     *   しない)── 読みながら押せて、押した所で**いま何段になったか**を言う。
     * ⚠ 押すたび **1 → 2 → 3 → 4 → 1** と回る。設定画面の並びと同じ順である。
     */
    id: 'cycle-read-columns',
    label: '段組みを切り替える',
    contexts: ['global'],
    defaults: ['Alt+C'],
    note: '押すたび 1 段 → 2 段 → 3 段 → 4 段 と回ります',
  },
  /**
   * 🔴 **印刷レイアウト表示を切り替える**(v4.0 Phase 1 / PR-03)。本文を紙のシートとして出す / 戻す。
   * 鍵は付けない(既定の割り当ての衝突を作らない ── 割り当ては設定から足せる)。
   */
  {
    id: 'toggle-print-layout',
    label: '印刷レイアウト表示を切り替える',
    contexts: ['global'],
    defaults: [],
    note: '本文を、印刷する紙の大きさ・余白で、1 枚の紙のように表示します。もう一度押すと通常表示に戻ります',
    alias: 'ページ 紙 印刷 レイアウト 改ページ',
  },
  /**
   * 🔴 **開いているノートをピン留めする / 外す**(#1377)。鍵は付けない(`KEYLESS` ── 操作を探すから呼ぶ)。
   * ⚠ 相手は**いま開いているノート**。すでにピン留め済みなら「する」は、まだなら「外す」は押せない
   *   (行の右クリックと同じ対。末尾の「(…のときだけ効きます)」が押せない間の理由になる)。
   */
  {
    id: 'pin-note',
    label: 'ノートをピン留めする',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートを、左のペインの一覧の上に固定します(ピン留めしていないノートを開いているときだけ効きます)',
    alias: 'ピン 固定 お気に入り',
  },
  {
    id: 'unpin-note',
    label: 'ノートのピン留めを外す',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートのピン留めを外します(ノートは消えません。ピン留めしているノートを開いているときだけ効きます)',
    alias: 'ピン 固定 外す 解除',
  },
  /**
   * 🔴 **ノートのタブ**(#1982 段 5-4。裁定 6.1-7)。
   *
   * ⚠ 既定の鍵は **`Alt+PageDown` / `Alt+PageUp` の 2 つだけ**。`Ctrl+Tab` / `Ctrl+W` / `Ctrl+Shift+T` はブラウザが
   *   持っていく(`REFUSED`)、`Alt+1〜9` は既存の割当と衝突するので作らない。閉じる・開き直すは鍵なし(操作を探す・タブの右クリック)。
   * ⚠ 打っている最中は効かせない(`whileTyping` を付けない)── 編集中はタブが動かない(編集の保存・やめるが先)。
   * ⚠ 末尾の「(…のときだけ効きます)」が押せない間の理由になる。
   */
  {
    id: 'tab-next',
    label: '次のタブへ移る',
    alias: 'タブ 切り替え',
    contexts: ['global'],
    defaults: ['Alt+PageDown'],
    note: '開いているノートのタブを右へ動きます(端の次は反対の端。タブが 2 枚以上のときだけ効きます)',
  },
  {
    id: 'tab-prev',
    label: '前のタブへ移る',
    alias: 'タブ 切り替え',
    contexts: ['global'],
    defaults: ['Alt+PageUp'],
    note: '開いているノートのタブを左へ動きます(端の前は反対の端。タブが 2 枚以上のときだけ効きます)',
  },
  {
    id: 'tab-close',
    label: 'タブを閉じる',
    alias: 'タブ 閉じる',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートのタブを閉じます(ノートは消えません。閉じたタブは開き直せます。タブを開いているときだけ効きます)',
  },
  {
    id: 'tab-reopen',
    label: '閉じたタブを開き直す',
    alias: 'タブ 戻す 復元',
    contexts: ['global'],
    defaults: [],
    note: '最後に閉じたタブを開き直します(閉じたタブがあるときだけ効きます)',
  },
  {
    id: 'open-settings',
    label: 'システムへ移る',
    contexts: ['global'],
    defaults: ['Alt+3', 'Mod+Comma'],
    /**
     * 🔴 **わきの面は打鍵中でも開く**(user 目線レビュー U-8、2026-08-22)。
     *
     * ⚠ 直す前は**4 つのわきの面のうち 2 つ**(`open-flags` / `open-help`)しか
     *   名乗っていなかった ── マウスでは 4 つとも開くのに、鍵では 2 つだけ。
     *   user 裁定 2026-08-08「ノートを映さない面は編集中でも開ける」は
     *   **面の側では守られているのに、鍵の側で落ちていた**(§7 の非対称)。
     * ⚠ 名乗りは**通行証ではない** ── 門は「名乗る **かつ** 和音が文字を打たない」
     *   の 2 条件なので、`Alt+3` は名乗っても通らない(`typesCharacter` が真)。
     *   実際に効くのは `Mod+Comma` のほう。⚠ だから「Alt+3 で開けます」と
     *   書いてはいけない(マニュアルを併せて直した)。
     * 🔑 それでも名乗る意味は在る ── user が**割当を変えた**とき、
     *   文字を打たない鍵にすれば即座に効く。
     */
    whileTyping: true,
    note: '文字を打っている間に効くのは Ctrl+,(Mac は ⌘+,)のほうです(Alt+3 は文字が入るキーなので、打っている間は効きません)',
    // 🔴 画面の名前は「システム」だが、user は「設定」で探す(旧称。#1087 の見直し 2026-10-14)
    alias: '設定 環境設定 オプション',
  },
  {
    id: 'open-flags',
    label: 'フラグへ移る',
    contexts: ['global'],
    // 🔴 `F12` はブラウザの開発者ツールに返した(#1163 依頼 183)。⚠ 開発者ツールは `Ctrl+Shift+I` でも開ける
    defaults: ['Alt+4'],
    whileTyping: true,
    note: '開発中の切り替え(フラグ)の画面へ移ります',
  },
  /**
   * 🔴 **操作を名前で探して実行する**(#425 段①)。
   *
   * ⚠ **一覧を新しく作らない** ── 出るのは**この表そのもの**である。
   *   パレット専用の配列を別に持つと、鍵の一覧・ヘルプ・パレットで**別の答え**が
   *   出る(PKC2 がまさにそれで 2 件ズレた ── `keymap-panel.ts` 冒頭の記録)。
   * ⚠ 既定は **PKC2 と同じ `Ctrl+Shift+P`**(user 指示 2026-08-18
   *   「既定は PKC2 の操作感に寄せること」)。`Mod+P`(印刷)は `REFUSED` なので使わない。
   * ⚠ `whileTyping` にしてある ── **編集中こそ呼びたい**(書式や雛形を名前で入れる)。
   *   `Mod+Shift+P` は文字を打たないので `typesCharacter` が false になり、
   *   本文に記号が入る事故は起きない。
   */
  {
    id: 'open-palette',
    label: '操作を探す',
    contexts: ['global'],
    defaults: ['Mod+Shift+P'],
    whileTyping: true,
    note: 'できる操作を名前で絞り込んで、その場で実行します',
  },
  /**
   * 🔴 **コピーした物**(#678。user 要望 2026-09-03「コピーをアプリ内で履歴する機能」)。
   *
   * ⚠ 既定は `Mod+Shift+V` ── ブラウザの「書式なしで貼る」と同じ鍵に見えるが、
   *   これは `whileTyping: false` なので**欄の中では効かない**(打っている最中は
   *   今までどおりブラウザ側が受ける)。⚠ 空の既定は置けない
   *   (この表の規約:「既定が無い口は戻し道が無い」)。
   */
  {
    id: 'open-copy-history',
    label: 'コピーした物を開く',
    contexts: ['global'],
    defaults: ['Mod+Shift+V'],
    note: 'この端末で前にコピーした物を出します。押すともう一度コピーされるので、そのまま貼れます',
  },
  /**
   * 🔴 最近開いたノートの履歴一覧(#1107)。
   * 直近に閲覧・編集したノートへワンタッチで再訪できるようにする。
   */
  {
    id: 'open-recent',
    label: '最近開いたノートへ移る',
    contexts: ['global'],
    defaults: ['Alt+H'],
    alias: '最近開いたノート 閲覧履歴 履歴',
    note: '直近に閲覧・編集したノートを新しい順に一覧し、選んでジャンプします',
  },
  {
    id: 'open-help',
    label: 'ヘルプへ移る',
    contexts: ['global'],
    defaults: ['F1', 'Alt+5', 'Mod+Shift+Slash'],
    whileTyping: true,
    note: 'F1 は文字が入らないキーなので、文字を打っている間でも効きます',
    // 🔴 マニュアルはヘルプの中に在る(「マニュアルを別のウィンドウで開く」とは別に、ここへ移る行も出す)
    alias: 'マニュアル 使い方 説明書',
  },
  /**
   * 🔴 **メッセージを開く**(#1017 C5。🟣 Gemini 裁定 B、2026-10-03)。
   *
   * ⚠ 入口は「システム → メッセージ」の押しボタンと、未読のときに状態の行へ出る押し口の 2 つしか
   *   無く、**名前で探しても出てこなかった**(「操作を探す」と左の `>` の一覧は、この表から出る)。
   * 🔑 実体は既存の `open-messages` の受け手(`openMessagesNote` 1 本)── 新しい画面も実行の口も作らない。
   * ⚠ 鍵は付けない(`defaults: []`)── 名前で呼ぶだけの操作で、鍵が欲しい人は設定で割り当てる。
   *   `KEYLESS` に足すこと。
   * ⚠ `note` は**押せないときの理由**として読まれる(編集中は開けない ── 受け手の reducer が
   *   編集中の遷移を断るので、押せるふりをしない)。
   */
  {
    id: 'open-messages',
    label: 'メッセージを開く',
    contexts: ['global'],
    defaults: [],
    note: 'アプリの知らせが溜まる「メッセージ」のノートを中央に開きます',
  },
  /**
   * 🔴 **字幕ファイル(.srt)で書き出す**(#1447。🟣 Gemini 提案)。
   *
   * 🔑 開いているノートの「行頭に時刻のある行」(文字起こし。#1232 段 a の `0:15 こんにちは`)を
   *   SRT にして落とす ── 新しい保存の形は作らない(組むのは `features/asr/srt.ts`)。
   * ⚠ 入口は「操作を探す」と左の `>` の一覧、右クリック、
   *   時刻つきの行があるノートの右の列(`export-entry-srt`。実体は同じ字幕の組み立て)。鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   * ⚠ `note` は**押せないときの理由**としても読まれる ── 時刻つきの行が無いノートでは
   *   `runGlobalCommand` が `dry` で偽を返し、一覧は「いまは押せません ── <note>」と出す。
   */
  {
    id: 'export-transcript-srt',
    label: '字幕ファイル(.srt)で書き出す',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートの、行頭に時刻のある行(文字起こし)を字幕ファイルにして保存します。時刻のある行が無いノートでは押せません',
    whyNot: 'ノートを開いていて、行頭に時刻のある行があるときだけ効きます',
    alias: 'SRT 字幕 文字起こし 書き出し',
  },
  /**
   * 🔴 **字幕(SRT)を本文の末尾に埋め込む**(#1447 の残り ── 「Markdown 内に字幕ブロックとして埋め込む」)。
   *
   * 🔑 `export-transcript-srt` と同じ字幕を、`## 字幕(SRT)` の見出しと ```srt の囲みで本文の末尾へ足す
   *   (外の AI にノートごと渡すとき、時刻つきの字幕がそのまま付いていく)。足すのは追記(`APPEND_TO_ENTRY`)の 1 本で、
   *   **「追記を元に戻す」で戻せる**。囲みの中は字幕として読まれないので、足したあとも二重にならない。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   */
  {
    id: 'embed-transcript-srt',
    label: '字幕(SRT)を本文の末尾に埋め込む',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートの、行頭に時刻のある行(文字起こし)を、字幕(SRT)のコードブロックにして本文の末尾へ足します。「追記を元に戻す」で戻せます',
    whyNot: 'ノートを開いていて、行頭に時刻のある行があるときだけ効きます',
    alias: 'SRT 字幕 文字起こし 埋め込み 議事録 AI',
  },
  /**
   * 🔴 **このノートを Markdown で書き出す**(#1440)。
   *
   * 🔑 本文をそのまま 1 つの .md にして落とす。入口は右クリック・右の列(2026-10-11 から)・「操作を探す」。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   * ⚠ 実体は右クリックの `export-entry-markdown` と同じ(`services.exportEntryMarkdown`)── 口を 2 つ作らない。
   */
  {
    id: 'export-note-markdown',
    label: 'このノートを Markdown で書き出す',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートの本文を、そのまま .md ファイルで保存します。添付は入りません(バックアップなら入ります)',
    whyNot: 'ノートを開いているときだけ効きます',
    alias: 'マークダウン md 書き出し エクスポート 保存',
  },
  /**
   * 🔴 **このノートを PDF で書き出す**(#1660 依頼 47-1 = A)。
   *
   * 🔑 書き出しの仲間で PDF だけ「操作を探す」に無かった。入口は右クリック・右の列の「PDF で書き出す」と同じ実体
   *   (`services.printNote`)── 口を 2 つ作らない。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   */
  {
    id: 'export-note-pdf',
    label: 'このノートを PDF で書き出す',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートを、印刷の画面から PDF にして保存します',
    whyNot: 'ノートを開いているときだけ効きます',
    alias: 'PDF 印刷 プリント 書き出し エクスポート 保存',
  },
  /**
   * 🔴 **このノートを画像でコピー / PNG で書き出す**(#2132)。
   * 🔑 入口は右クリック・右の列の「画像としてコピー」「PNG 画像で書き出す」と同じ実体
   *   (`services.copyEntryImage` / `exportEntryPng`)── 口を 2 つ作らない。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   */
  {
    id: 'copy-note-image',
    label: 'このノートを画像としてコピー',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートを、印刷と同じ見た目の PNG にしてコピーします',
    whyNot: 'ノートを開いているときだけ効きます',
    alias: '画像 PNG スクリーンショット コピー 貼り付け',
  },
  {
    id: 'export-note-png',
    label: 'このノートを PNG 画像で書き出す',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートを、印刷と同じ見た目の PNG で保存します',
    whyNot: 'ノートを開いているときだけ効きます',
    alias: '画像 PNG スクリーンショット 書き出し エクスポート 保存',
  },
  /**
   * 🔴 **マニュアルを別のウィンドウで開く**(#1452 案 1。🟣 Gemini 提案「編集中にショートカットと記法を
   *   確かめたい」の核)。
   *
   * ⚠ `F1` のヘルプは**中央の面に出る**ので、書いている本文が画面から消える(#300 の形)。
   *   別のウィンドウなら本文は 1px も動かない ── 既に在る「マニュアル」の見出しの下のボタン
   *   (`help.ts`)と同じ実体(`services.openManualWindow` → `platform/manual-window.ts`)を、
   *   名前で呼べるようにするだけ。⚠ ヘルプの面は開くまで組まれないので、ボタンを撃つ形
   *   (`SHORTCUT_BUTTON`)では「ヘルプを 1 度開いた後」しか押せない ── `runGlobalCommand` の
   *   特例で、`bindActions` が root に結んだ services から直に呼ぶ。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)── 編集中だけ `F1` を別のウィンドウに
   *   するか(案 2)は user の裁定待ち。`whileTyping` を付ける ── 鍵を割り当てた人は編集中に
   *   押したいので(開いても下書きは割れない:別のウィンドウは本文に触らない)。
   */
  {
    id: 'open-manual-window',
    label: 'マニュアルを別のウィンドウで開く',
    contexts: ['global'],
    defaults: [],
    whileTyping: true,
    note: 'マニュアルだけのウィンドウを開きます。編集中に押しても、書いている本文はそのままです',
    alias: 'マニュアル ヘルプ 説明書 使い方 ウィンドウ',
  },
  /**
   * 🔴 **このノートのリンクをコピー**(2026-10-11、外から開けるリンク)。
   *
   * 🔑 右クリック・右の情報と**同じ字**(`entry-actions.ts` の `copy-entry-link`)── 受け手は情報ペインのボタン
   *   (`binder.ts` の `SHORTCUT_BUTTON`)。本文に貼る「参照をコピー」とは別の物(説明で言い分ける)。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)── 名前で呼ぶだけの操作。
   */
  /**
   * 🔴 **このノートを複製する**(#1163 依頼 169)。字は右クリック・右の列と同じ(`entry-actions.ts` の `duplicate-entry`)。
   * 受け手は情報ペインのボタン(`binder.ts` の `SHORTCUT_BUTTON`)。⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   */
  {
    id: 'duplicate-entry',
    label: 'ノートを複製する', // ⚠ 字の正本は `entry-actions.ts`
    contexts: ['global'],
    defaults: [],
    note: '選んでいるノートを、同じフォルダに「題名 (コピー)」として複製します(本文・タグ・添付を引き継ぎます)',
    whyNot: 'ノートを選んでいるときだけ効きます',
    alias: 'コピー 複写 duplicate 同じノート',
  },
  {
    id: 'copy-entry-link',
    label: 'リンクをコピー', // ⚠ 字の正本は `entry-actions.ts`(同じ字であることを test が見る)
    contexts: ['global'],
    defaults: [],
    note: 'ブラウザやメールに貼ると、この PKC のこのノートが開くリンクをコピーします(本文に貼る参照とは別です)',
    whyNot: 'ノートを選んでいるときだけ効きます',
    alias: 'パーマリンク URL アドレス 共有 permalink',
  },
  /**
   * 🔴 **名前で呼べなかった「高」の操作を、場面ごとに足す**(#582 段③。🟣 Gemini の回答 =
   *   #1163 の依頼 16「場面ごとに 1 群ずつ足す」。第 1 群 = ノートの整理 / コピー・書き出し / 予定)。
   *
   * 🔑 **命令 id は押しボタンの `data-pkc-action` と同じ綴り**にした(`tests/features/keymap-scene-batch.test.ts` が
   *   全数で突き合わせる)── 受け手は `binder.ts` の `SHORTCUT_BUTTON`(画面のボタンをそのまま押す。
   *   2 本目の実行経路を作らない)。字(`label`)は**ボタンの画面の字**と揃える。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)── 名前で呼ぶだけの操作。
   * ⚠ `note` の末尾の「(…のときだけ効きます)」は**押せないときの理由**として一覧に出る
   *   (そのボタンが画面に無い間は `note` がそのまま理由になる ── `palette-rows.ts` の `reasonOf`)。
   */
  {
    id: 'add-relation',
    label: 'つながりを追加',
    contexts: ['global'],
    defaults: [],
    note: 'つなぐ先の題名を入れて、選んでいるノートにつながりを付けます。欄が空なら、その欄へ移ります(ノートを選んでいるときだけ効きます)',
    alias: 'つながり リンク 関連 関係 つながりを足す 足す',
  },
  {
    id: 'add-tag',
    label: 'タグを追加',
    contexts: ['global'],
    defaults: [],
    note: 'このノートにタグを追加します。欄が空なら、その欄へ移ります(ノートを選んでいるときだけ効きます)',
    alias: 'タグ 付ける ラベル 分類 タグを足す 足す',
  },
  {
    id: 'append-entry',
    label: '追記',
    contexts: ['global'],
    defaults: [],
    note: '追記欄に書いた字を、開いているノートの本文に足します。欄が空なら、その欄へ移ります(追記欄が出ているノートでだけ効きます)',
    alias: '追記 追加 書き足す',
  },
  {
    id: 'attach-file',
    label: '添付',
    contexts: ['global'],
    defaults: [],
    note: 'ファイルを選んで、開いているノートの本文に取り込みます(ファイルの選択画面が開きます)',
    alias: '添付 ファイル 画像 取り込み アップロード',
  },
  {
    id: 'clear-entry-date',
    label: '日付を外す',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートの日付を外します。ノートは消えません(日付のあるノートを開いているときだけ効きます)',
    alias: '日付 予定 外す 消す',
  },
  {
    id: 'open-today',
    label: '今日を開く',
    contexts: ['global'],
    defaults: ['Alt+T'],
    note: '今日の日付のノート(▼ の一覧で「今日のログ」を選んでいればログ)を開きます。無ければ作ります',
    alias: '今日 日記 デイリー 日付ノート',
  },
  /**
   * 🔴 **前の日・次の日のノートを開く**(#1640 ②。🟣 Gemini 依頼 58 の答え「C」)。
   *
   * 🔑 画面にはボタンを足さない ── 日付が題名のノートを開いているとき、題名が日付の**ほかのノート**のうち
   *   いちばん近い日へ飛ぶ(ノートが無い日は飛ばす。ノートは増えない)。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   */
  {
    id: 'open-prev-day-note',
    label: '前の日のノートを開く',
    contexts: ['global'],
    defaults: [],
    note: '題名が日付のノートを開いているとき、それより前の日付のノートのうちいちばん近い日を開きます(ノートが無い日は飛ばします)',
    whyNot: '題名が日付(2026-10-15 の形)のノートを開いていて、それより前の日付のノートがあるときだけ効きます',
    alias: '前の日 昨日 日記 日付ノート デイリー',
  },
  {
    id: 'open-next-day-note',
    label: '次の日のノートを開く',
    contexts: ['global'],
    defaults: [],
    note: '題名が日付のノートを開いているとき、それより後の日付のノートのうちいちばん近い日を開きます(ノートが無い日は飛ばします)',
    whyNot: '題名が日付(2026-10-15 の形)のノートを開いていて、それより後の日付のノートがあるときだけ効きます',
    alias: '次の日 明日 日記 日付ノート デイリー',
  },
  /**
   * 🔴 **前の日の未完了を引き継ぐ**(#1966 4-4。user 裁定 2026-11-16「写して前の日から外す」)。
   * 🔑 日付ノートの上の「‹ 前の日 / 次の日 ›」の並びにも同じボタンがある。⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。
   */
  {
    id: 'carry-over-tasks',
    label: '前の日の未完了を引き継ぐ',
    contexts: ['global'],
    defaults: [],
    note: '題名が日付のノートを開いているとき、いちばん近い前の日付のノートの未完了のチェック項目をこのノートの末尾に加え、前の日の行は取り消し線と今日へのリンクに変えます',
    whyNot: '題名が日付(2026-10-15 の形)のノートを開いていて、それより前の日付のノートがあるときだけ効きます',
    alias: '引き継ぎ 未完了 繰り越し 持ち越し 前の日 昨日 日記 デイリー タスク',
  },
  /**
   * 🔴 **タスクセットを展開**(#2153 段 3)── タグ `#taskset` のノート(またはサンプル)のチェックリストを、開いているノートの末尾へ足す。
   * 🔑 日付ノートの上の並びにも同じボタンがある。⚠ 鍵は付けない(`defaults: []`)。
   */
  {
    id: 'expand-task-set',
    label: 'タスクセットを展開',
    contexts: ['global'],
    defaults: [],
    note: 'タグ #taskset を付けたノート(またはサンプル)のチェックリストを、開いているノートの末尾に加えます。@09:00 や @+30m の時刻はノートの日付と開始時刻で埋めます',
    whyNot: 'ノートかログを開いているときだけ効きます(編集中は保存かキャンセルの後に呼んでください)',
    alias: 'タスクセット ルーチン 定型 チェックリスト テンプレート 展開 日課 手順 taskset',
  },
  {
    id: 'refresh-query',
    label: '集計を数え直す',
    contexts: ['global'],
    defaults: [],
    note: '書き換えた後の中身で、集計を数え直します(集計の画面を開いているときだけ効きます)',
    alias: '集計 クエリ 更新 再計算',
  },
  {
    id: 'stack-save',
    label: 'スタックを保存…',
    contexts: ['global'],
    defaults: [],
    note: 'スタックに載せてある並びを、リンクの箇条書きのノートとして保存します(スタックにノートを載せているときだけ効きます)',
    alias: 'スタック 保存 並び 横に並べる',
  },
  {
    id: 'copy-note-md',
    label: 'Markdown をコピー',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートの本文を、Markdown の原文のままコピーします(ノートを読んでいるときだけ効きます)',
    alias: 'コピー マークダウン md 原文 クリップボード',
  },
  {
    id: 'copy-note-rich',
    label: '書式付きでコピー',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートを、見たままの書式つきでコピーします。Word やメールに貼れます(ノートを読んでいるときだけ効きます)',
    alias: 'コピー 書式 リッチ HTML Word メール 貼り付け',
  },
  {
    id: 'copy-note-html',
    label: 'HTML ソースをコピー',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートを見た目どおりに描いて掃除した HTML を、ソースの字のままコピーします(ブログやメールの HTML 欄に貼れます。ノートを読んでいるときだけ効きます)',
    alias: 'コピー HTML ソース html タグ 貼り付け ブログ',
  },
  {
    id: 'copy-selection-md',
    label: '選択範囲をコピー',
    contexts: ['global'],
    defaults: [],
    note: '読んでいる本文で選んだ範囲を、Markdown の原文のままコピーします(本文の中を選択してから「操作を探す」を開いたときだけ効きます)',
    alias: 'コピー 選択 範囲 マークダウン md 原文 クリップボード',
  },
  {
    id: 'export-messages',
    label: 'メッセージを書き出す',
    contexts: ['global'],
    defaults: [],
    note: 'メッセージのノートを .md ファイルで保存します。バグ報告に貼れます(どの画面からでも使えます)',
    alias: 'メッセージ 書き出し バグ報告 ログ 保存',
  },
  {
    id: 'export-settings',
    label: '設定を書き出す',
    contexts: ['global'],
    defaults: [],
    note: '見た目やショートカットキーの割り当てなどを 1 つのファイルにして保存します。ノートは入りません(システムの「設定」を開いているときだけ効きます)',
    alias: '設定 書き出し エクスポート 保存 移行',
  },
  {
    id: 'schedule-quick-add',
    label: '予定を追加',
    contexts: ['global'],
    defaults: [],
    note: '予定の画面で、書いた字と日付から予定を 1 件追加します。欄が空なら、その欄へ移ります(予定の画面を開いているときだけ効きます)',
    alias: '予定 追加 スケジュール カレンダー タスク 予定を足す 足す',
  },
  {
    id: 'schedule-today',
    label: '今月に戻る',
    contexts: ['global'],
    defaults: [],
    note: '予定の画面を、今月の表示に戻します(予定の画面を開いているときだけ効きます)',
    alias: '予定 今日 今月 カレンダー 戻る',
  },
  {
    id: 'export-schedule-ics',
    label: '予定を .ics で書き出す',
    contexts: ['global'],
    defaults: [],
    note: 'いま予定の画面に出している予定を .ics ファイルにして保存します。ほかのカレンダーのアプリに取り込めます(予定の画面を開いているときだけ効きます)',
    alias: '予定 ics iCalendar カレンダー 書き出し エクスポート',
  },
  {
    id: 'toggle-show-done',
    label: '済みの予定を出す・隠す',
    contexts: ['global'],
    defaults: [],
    note: '予定の画面で、済んだ予定を一覧に出すか隠すかを切り替えます(予定の画面を開いていて、済んだ予定があるときだけ効きます)',
    alias: '予定 済み 完了 表示 切り替え',
  },
  {
    id: 'toggle-show-archived',
    label: '片付けたものを出す・隠す',
    contexts: ['global'],
    defaults: [],
    note: '予定の画面で、片付けたノートの予定を一覧に出すか隠すかを切り替えます(予定の画面を開いていて、片付けたノートの予定があるときだけ効きます)',
    alias: '予定 片付け 表示 切り替え',
  },
  {
    id: 'toggle-show-undated',
    label: '日付のないものを出す・隠す',
    contexts: ['global'],
    defaults: [],
    note: '予定の画面で、日付のない項目を一覧に出すか隠すかを切り替えます(予定の画面を開いていて、日付のない項目があるときだけ効きます)',
    alias: '予定 日付なし 表示 切り替え',
  },
  /**
   * 🔴 **名前で呼べなかった「高」の操作 第 2 群**(#582 段③。第 1 群と同じ作法)── 場面は SQL / 本文の整形(番号・完了項目)/ 録音・録画・時間 /
   *   ゴミ箱・選択 / 検索・置換 / 2 ペイン / 表示の絞り / 保存領域 / 連絡先 / お知らせ / アプリ / 取り込み / 履歴。
   * 🔑 命令 id は押しボタンの `data-pkc-action` と同じ綴り(`お知らせを開く` だけは押しボタンがヘルプの中にしか無いので特例で直に開く)、
   *   字は画面のボタンの字と同じ、鍵は付けない(`KEYLESS` に足すこと)。末尾の「(…のときだけ効きます)」が押せない間の理由になる。
   */
  {
    id: 'renumber-lists',
    label: '番号を振り直す',
    contexts: ['global'],
    defaults: [],
    note: '番号付きリストの番号を、上から順に振り直します(ノートを編集していて、本文の書式バーが出ているときだけ効きます)',
    alias: '番号 リスト 連番 整える',
  },
  {
    id: 'sort-tasks',
    label: '完了項目を末尾へ',
    contexts: ['global'],
    defaults: [],
    note: '完了したチェック項目を、カーソルのあるリストの末尾へ移します(ノートを編集していて、本文の書式バーが出ているときだけ効きます)',
    alias: 'チェック タスク 完了 並べ替え 整える',
  },
  {
    id: 'run-sql',
    label: 'SQL を実行',
    contexts: ['global'],
    defaults: [],
    note: 'SQL の欄に書いた文を実行します(SQL の画面を開いているときだけ効きます。SQL の欄の中では Ctrl+Enter(Mac は ⌘+Enter)でも実行できます)',
    alias: 'SQL 実行 クエリ データベース',
  },
  {
    id: 'sql-er-toggle',
    label: 'ER 図を見る',
    contexts: ['global'],
    defaults: [],
    note: '表のつながりを図で出します。もう一度呼ぶと閉じます(SQL の画面を開いているときだけ効きます)',
    alias: 'SQL 構造 ER 図 テーブル スキーマ',
  },
  {
    id: 'sql-schema-to-note',
    label: '構造をノートへ書き出す',
    contexts: ['global'],
    defaults: [],
    note: 'いま調べている対象の表・列・型・つながりを、ノート 1 枚にします。中身は入りません(SQL の画面を開いているときだけ効きます)',
    alias: 'SQL 構造 スキーマ 書き出し AI',
  },
  {
    id: 'sql-to-note',
    label: 'ノートへ書き出す',
    contexts: ['global'],
    defaults: [],
    note: 'SQL の結果を、新しいノートに書き出します(SQL の画面を開いていて、結果が出ているときだけ効きます)',
    alias: 'SQL 結果 書き出し 保存',
  },
  {
    id: 'start-audio-capture',
    label: '録音',
    contexts: ['global'],
    defaults: [],
    note: 'マイクで録音して、録り始めたノートに入れます(ノートを開いていないときは、呼ぶとその理由が出ます)',
    alias: '録音 マイク 音声 収録',
  },
  {
    id: 'start-screen-capture',
    label: '画面録画',
    contexts: ['global'],
    defaults: [],
    note: '画面を録画して、録り始めたノートに入れます(ノートを開いていないときは、呼ぶとその理由が出ます)',
    alias: '録画 画面 収録 キャプチャ 動画',
  },
  {
    id: 'start-timer',
    label: '時間を計る',
    contexts: ['global'],
    defaults: [],
    note: 'いま開いているノートの作業時間を計ります。止めると、計った時間を本文に書きます(ノートを開いていないときは、呼ぶとその理由が出ます)',
    alias: 'タイマー 作業時間 計測 ストップウォッチ',
  },
  {
    id: 'stop-capture',
    label: '録音・録画を止める',
    contexts: ['global'],
    defaults: [],
    note: '録音・録画を止めて、録り始めたノートに入れます(録音・録画の最中だけ効きます)',
    alias: '録音 録画 収録 止める 停止 ストップ',
  },
  {
    id: 'capture-stop',
    label: '再生をやめる',
    contexts: ['global'],
    defaults: [],
    note: '左のペインの「音/動画」で鳴らしている音・動画を止めて、使っているメモリを返します(一覧で再生しているときだけ効きます)',
    alias: '再生 停止 やめる 音 動画 録音 録画',
  },
  {
    id: 'capture-trim-start',
    label: 'ここを始まりにする',
    contexts: ['global'],
    defaults: [],
    note: '再生中の録音・録画の、いま鳴っている所を、切り出しの始まりにします(左のペインの「音/動画」の一覧で再生しているときだけ効きます)',
    alias: '切り出し トリム 始まり 開始 録音 録画',
  },
  {
    id: 'capture-trim-end',
    label: 'ここを終わりにする',
    contexts: ['global'],
    defaults: [],
    note: '再生中の録音・録画の、いま鳴っている所を、切り出しの終わりにします(左のペインの「音/動画」の一覧で再生しているときだけ効きます)',
    alias: '切り出し トリム 終わり 終了 録音 録画',
  },
  {
    id: 'capture-trim-run',
    label: 'この範囲で切り出す',
    contexts: ['global'],
    defaults: [],
    note: '選んだ範囲だけを新しい録音・録画として保存します。元はそのまま残ります(始まりと終わりを選んであるときだけ効きます)',
    alias: '切り出し トリム 範囲 録音 録画 保存',
  },
  {
    id: 'capture-trim-clear',
    label: '選んだ範囲を消す',
    contexts: ['global'],
    defaults: [],
    note: '選んだ始まりと終わりを消します(始まりか終わりを選んであるときだけ効きます)',
    alias: '切り出し トリム 範囲 取り消し 録音 録画',
  },
  {
    id: 'clear-selection',
    label: '選択を解除',
    contexts: ['global'],
    defaults: [],
    note: 'フォルダの一覧でまとめて選んだ状態を、全部外します(フォルダの一覧で、2 件以上選んでいるときだけ効きます)',
    alias: '選択 解除 まとめて 外す',
  },
  {
    id: 'show-trash',
    label: 'ゴミ箱を開く',
    contexts: ['global'],
    defaults: [],
    note: 'フォルダの一覧の下に、ゴミ箱の中身を出します(フォルダの一覧を開いていて、ゴミ箱が閉じているときだけ効きます)',
    alias: 'ゴミ箱 削除 戻す',
  },
  {
    id: 'hide-trash',
    label: 'ゴミ箱を閉じる',
    contexts: ['global'],
    defaults: [],
    note: 'フォルダの一覧の下に出しているゴミ箱を閉じます(ゴミ箱を開いているときだけ効きます)',
    alias: 'ゴミ箱 閉じる',
  },
  /**
   * 🔴 **ゴミ箱へ移した直後の「元に戻す」を、鍵と「操作を探す」から呼べるようにする**(#1087)。
   *
   * ⚠ 直す前は、Delete で移した後に戻す口が**画面の下の「元に戻す」ボタン(数秒だけ)**しか無く、
   *   鍵だけで使う人には戻す道が無かった。
   * 🔑 受け手は押しボタンの `undo-trash` と同じ(`binder.ts` の `runGlobalCommand` の特例 ── ボタンは
   *   知らせの隣に出ている間しか無い)。字は画面のボタンの字(`元に戻す`)に揃える。
   * 🔴 **既定は、フォルダの一覧と 2 ペインの行に焦点があるときの `Ctrl+Z`**(#1163 依頼 132 = A)。押し間違えた直後に、
   *   多くのアプリと同じキーで戻せる。⚠ `global` にしない ── 本文の編集中の `Ctrl+Z`(文字の取り消し)・1 画面の `取り消す`
   *   (`undo`)と同じ鍵になる。表の行に焦点があるときだけなら、文字を打つ欄とは別の場面でぶつからない。
   *   ⚠ 「操作を探す」からは、どこからでも呼べる(実体は `runGlobalCommand`)。
   */
  {
    id: 'undo-trash',
    label: '元に戻す(ゴミ箱へ移した直後)',
    contexts: ['filer', 'dual'],
    defaults: ['Mod+Z'],
    note: 'ゴミ箱へ移した直後に画面の下に出る「元に戻す」と同じです(移した直後の数秒間だけ効きます)',
    whyNot: 'ゴミ箱へ移した直後だけ効きます',
    alias: 'ゴミ箱 削除 戻す 取り消し 復元 アンドゥ',
  },
  /**
   * 🔴 **2 ペインで移した直後の「元に戻す」を、「操作を探す」から呼べるようにする**(台帳 #1852 N1 / 依頼 324 A。Gemini 回答 = 推薦どおり)。
   *
   * ⚠ 直す前は、ゴミ箱へ移した直後の「元に戻す」(`undo-trash`)は「操作を探す」からも押せるのに、2 ペインの移動の「元に戻す」は
   *   画面の下のボタン(数秒)だけだった。ボタンが消えた後でも、キーボードだけで戻せるようにする。
   * 🔑 受け手は押しボタンの `undo-dual-move` と同じ(`binder.ts` の `runGlobalCommand` の特例 ── ボタンは知らせの隣に出ている間しか無い)。
   * ⚠ 鍵は付けない(`defaults: []`)── 2 ペインの `Ctrl+Z` は `undo-trash` が持っている。同じ鍵を 2 つの操作に割ると断られる。
   */
  {
    id: 'undo-dual-move',
    label: '元に戻す(2 ペインで移した直後)',
    contexts: ['global'],
    defaults: [],
    note: '2 ペインで移した(またはコピーした)直後に画面の下に出る「元に戻す」と同じです(直後の数秒間だけ効きます)',
    whyNot: '2 ペインで移した直後だけ効きます',
    alias: '2 ペイン 移動 コピー 戻す 取り消し アンドゥ',
  },
  /**
   * 🔴 **ノートの並べ替えを、鍵と「操作を探す」から呼べるようにする**(#1163 依頼 153 = ②)。
   *
   * ⚠ 直す前は、左のペインのフォルダの中でノートの順番を変えるのに「上へ動かす」「下へ動かす」のボタンかドラッグしか無かった。
   * 🔑 受け手は押しボタンそのもの(`SHORTCUT_BUTTON`。並べ替えの実体を 2 つ作らない)。端・並び順が「自分で並べた順」でないときは押せない。
   * ⚠ **鍵は付けない**(`defaults: []`。`KEYLESS` に足すこと)── `Alt+↑/↓` は本文の行の入れ替えで使っているので、ぶつからないよう
   *   既定は置かない。欲しい人は設定で割り当てる。⚠ 2 ペインの並べ替えは別の話(ここでは入れない)。
   */
  {
    id: 'move-order-up',
    label: 'ノートを上へ動かす',
    contexts: ['global'],
    defaults: [],
    note: '左のペインのフォルダの中で、選んでいるノートを 1 つ上へ動かします(並び順が「自分で並べた順」のときだけ効きます)',
    whyNot: '選んでいるノートが先頭にある、または並び順が「自分で並べた順」ではありません',
    alias: '並べ替え 順番 移動 上へ',
  },
  {
    id: 'move-order-down',
    label: 'ノートを下へ動かす',
    contexts: ['global'],
    defaults: [],
    note: '左のペインのフォルダの中で、選んでいるノートを 1 つ下へ動かします(並び順が「自分で並べた順」のときだけ効きます)',
    whyNot: '選んでいるノートが末尾にある、または並び順が「自分で並べた順」ではありません',
    alias: '並べ替え 順番 移動 下へ',
  },
  {
    id: 'replace-all',
    label: 'すべて置換',
    contexts: ['global'],
    defaults: [],
    note: '編集中の本文で、探す語を全部置き換えます。探す語が空なら、その欄へ移ります(編集中に、置換の欄を開いているときだけ効きます)',
    alias: '置換 置き換え 一括 検索',
  },
  {
    id: 'search-jump-next',
    label: '次の一致へ',
    contexts: ['global'],
    // 🔑 Ctrl+G / Ctrl+Shift+G は「次を検索 / 前を検索」の古典の位置(#1102 段③。Enter・F3 は行を開く鍵と取り合うので使わない)
    defaults: ['Mod+G'],
    note: '本文の検索で、次に一致した所へ移ります(Ctrl+G でも。検索で一致した所を巡っているときだけ効きます)',
    alias: '検索 一致 次 ジャンプ',
  },
  {
    id: 'search-jump-prev',
    label: '前の一致へ',
    contexts: ['global'],
    defaults: ['Mod+Shift+G'],
    note: '本文の検索で、前に一致した所へ戻ります(Ctrl+Shift+G でも。検索で一致した所を巡っているときだけ効きます)',
    alias: '検索 一致 前 ジャンプ',
  },
  {
    id: 'search-jump-end',
    label: '一致の表示を閉じる',
    contexts: ['global'],
    defaults: [],
    note: '検索で一致した所を巡る操作の表示を閉じます(検索で一致した所を巡っているときだけ効きます)',
    alias: '検索 一致 閉じる 終了 ジャンプ',
  },
  {
    id: 'dual-tab-add',
    label: 'タブを追加',
    contexts: ['global'],
    defaults: [],
    note: '2 ペインで、いま使っている側に、いまの場所をもう 1 枚のタブで開きます(2 ペインを開いていて、タブが上限に届いていないときだけ効きます)',
    alias: '2 ペイン ファイラ タブ 追加 新しいタブ タブを足す 足す',
  },
  {
    id: 'clear-kind-filter',
    label: '種類の絞りを外す',
    contexts: ['global'],
    defaults: [],
    note: '一覧に掛けている種類の絞りを外して、全部出します(種類で絞っているときだけ効きます)',
    alias: '絞り 種類 フィルタ 解除',
  },
  {
    id: 'toggle-filer-flatten',
    label: '中まで全部出す',
    contexts: ['global'],
    defaults: [],
    note: 'フォルダの一覧で、いまの場所の下の階層まで平らに並べます。呼ぶたびに入り切りします(フォルダの一覧を開いているときだけ効きます)',
    alias: 'フォルダ 階層 平ら 全部 展開',
  },
  {
    id: 'db-check',
    label: 'ノートの保存データを確認する',
    contexts: ['global'],
    defaults: [],
    note: 'ノートの保存データに問題が無いかを調べます。中身が多いと数分かかります(システムの「保存領域」を開いているときだけ効きます)',
    alias: '保存データ 点検 確認 チェック 修復',
  },
  {
    id: 'storage-profile',
    label: '容量を調べる',
    contexts: ['global'],
    defaults: [],
    note: '添付の重い順にノートを並べます(システムの「保存領域」を開いているときだけ効きます)',
    alias: '容量 サイズ 添付 重い 使用量',
  },
  {
    id: 'contacts-quick-add',
    label: '連絡先を追加',
    contexts: ['global'],
    defaults: [],
    note: '名前を題名にしたノートを作ります。名前の欄が空なら、その欄へ移ります(連絡先の画面を開いているときだけ効きます)',
    alias: '連絡先 追加 電話 メール vCard 連絡先を足す 足す',
  },
  {
    id: 'export-vcards',
    label: 'vCard で書き出す',
    contexts: ['global'],
    defaults: [],
    note: 'いま出ている連絡先を、1 つの .vcf ファイルにして保存します(連絡先の画面を開いていて、連絡先があるときだけ効きます)',
    alias: '連絡先 vCard vcf 書き出し エクスポート',
  },
  /**
   * 🔴 **ショートカットキーの一覧を、`?` 1 つで開く**(#1145。GitHub / Gmail / Slack と同じ作法)。
   * ⚠ 素の `?`(Shift+/)は文字なので、**文字を打っている間は効かない**(`typesCharacter`)。F1 のようにヘルプの先頭へ
   *   ではなく、**一覧の節まで送る**(ヘルプの上はマニュアルが 10 万字ある)。
   */
  {
    id: 'open-help-keys',
    label: 'ショートカットキーの一覧を開く',
    contexts: ['global'],
    defaults: ['Shift+Slash'],
    note: 'ヘルプの「ショートカットキー」の節まで送ります。文字を打っている間は効きません(「?」を入力できるように)',
    alias: 'ショートカット キー 一覧 チートシート キーボード ヘルプ 疑問符',
  },
  {
    id: 'open-system-notices',
    label: 'お知らせを開く',
    contexts: ['global'],
    defaults: [],
    note: 'これまでのお知らせを、システムの画面で開きます(「システム」のボタンが出ているときだけ効きます)',
    alias: 'お知らせ 通知 更新 変更点 バージョン',
  },
  {
    id: 'add-url-tile',
    label: 'リンクを追加',
    contexts: ['global'],
    defaults: [],
    note: 'アプリの一覧に、リンクを 1 つ追加します。足す欄を閉じていれば開き、アドレスの欄が空なら、その欄へ移ります(アプリの画面を開いているときだけ効きます)',
    alias: 'アプリ リンク 追加 URL ブックマーク リンクを足す 足す',
  },
  {
    id: 'pc-pick-folder',
    label: 'フォルダを選ぶ…',
    contexts: ['global'],
    defaults: [],
    note: 'パソコンのフォルダを選びます。選んだだけでは何も書き換えません。取り込んだ Markdown を書き戻すときは、そのつど確認が出ます(PC のフォルダの画面を開いているときだけ効きます)',
    alias: 'PC パソコン フォルダ 取り込み 外部',
  },
  {
    id: 'hide-history',
    label: '履歴を閉じる',
    contexts: ['global'],
    defaults: [],
    note: 'ノートの履歴の一覧を閉じます(ノートの履歴を開いているときだけ効きます)',
    alias: '履歴 版 閉じる',
  },
  /**
   * 🔴 **名前で呼べなかった「高」の操作 第 3 群**(#582 段③。第 1 群・第 2 群と同じ作法)── カーソルの位置に入れる 2 件。
   *   第 2 群では、一覧を閉じた直後に位置が先頭へ戻って本文の先頭に入るので見送った。いまは一覧を開いたときの範囲を戻してから押す。
   * 🔑 命令 id は押しボタンの `data-pkc-action` と同じ綴り、字は画面のボタンの字と同じ、鍵は付けない(`KEYLESS` に足すこと)。
   *   末尾の「(…のときだけ効きます)」が押せない間の理由になる。
   */
  {
    id: 'insert-diagram',
    label: '図を挿入',
    contexts: ['global'],
    defaults: [],
    note: '本文を選んでいれば選んだ範囲を図のブロックにし、選んでいなければ図の種類を選んで、カーソルの位置に入れます(ノートを編集していて、本文の書式バーが出ているときだけ効きます)',
    alias: '図 ダイアグラム フローチャート シーケンス mermaid 図を入れる 入れる',
  },
  {
    id: 'insert-widget-template',
    label: 'HTML ツール',
    contexts: ['global'],
    defaults: [],
    note: 'HTML ツールのテンプレート(カウンター・チェックリスト・試算・ノート内の表の集計)を選んで、カーソルの位置に入れます(ノートを編集していて、本文の書式バーが出ているときだけ効きます)',
    alias: 'HTML ツール ウィジェット テンプレート カウンター 進捗 チェックリスト 計算 試算 割り勘 集計 入れる',
  },
  {
    id: 'insert-callout',
    label: '注意書き',
    contexts: ['global'],
    defaults: [],
    note: '注意書きの種類(メモ / ヒント / 警告など)を選んで、選んだ範囲(無ければ空)をそのブロックにします(ノートを編集していて、本文の書式バーが出ているときだけ効きます)',
    alias: '注意書き コールアウト ブロック note warning tip 警告 メモ ヒント :::',
  },
  {
    id: 'insert-icon',
    label: 'アイコンを挿入',
    contexts: ['global'],
    defaults: [],
    note: 'アイコンの一覧から選んで、カーソルの位置に入れます(ノートを編集していて、本文の書式バーが出ているときだけ効きます)',
    alias: 'アイコン 絵 マーク 記号 アイコンを入れる 入れる',
  },
  /**
   * 🔴 **開いているノートを別のウィンドウで開く**(#690 I5、2026-09-04)。
   *
   * ⚠ 直す前は「操作を探す」で「窓」「付箋」「ウィンドウ」と打っても **0 行**だった ──
   *   一覧は `KEY_COMMANDS` から出るので、鍵の無い操作は**名前で探せない**。
   *   右クリック / ⋯ / 右の情報にしか無い物は、置き場を知らない人には無いのと同じである。
   * 🔑 受け手は情報ペインのボタン(`binder.ts` の `SHORTCUT_BUTTON`)── 押し方を
   *   増やさない。⚠ `alias` に**呼び名の揺れ**(旧称)を書く ── 一覧の検索は
   *   `label` / `note` / `alias` を見るので、user がどの言葉で覚えていても当たる
   *   (2026-09-21、#1017 段⑤-2:旧称は画面には出ない字なので `alias` へ移した)。
   * ⚠ 既定の鍵は**空にできない**(この表の規則)── `Alt+Shift+W`(Window)は
   *   他のどの既定とも重ならず、ブラウザも取らない。⚠ 文字を打っている間は止まる
   *   (`whileTyping` を付けない)── 編集中に窓が開くと下書きが割れる。
   */
  {
    id: 'open-note-window',
    label: '別のウィンドウで開く',
    contexts: ['global'],
    defaults: ['Alt+Shift+W'],
    note: '開いているノートだけを別のウィンドウで開きます。付箋のように何枚でも並べられます',
    whyNot: 'ノートを選んでいるときだけ効きます',
    alias: '小窓',
  },
  /**
   * 🔴 **スタックを鍵とパレットから呼ぶ**(#633 段②。user 裁定 2026-08-30
   * 「**スタックからすぐ呼び出せるようにしろ**」)。
   *
   * ⚠ 直す前、スタックを触る口は**本文の上の帯の札だけ**だった ── 帯は載せていないと
   *   出ないので、「いま読んでいるノートを載せる」は右クリックまで行くしか無かった。
   * 🔑 3 つとも `Alt+Shift+<字>` に揃える ── 隣の `Alt+Shift+W`(小窓)と**同じ族**である
   *   (読んでいるノートを別の所に出す手)。⚠ `Alt+数字` は使わない ── 打鍵中に止まるうえ、
   *   面の切替(`Alt+1`〜`6`)の並びに紛れる。
   * ⚠ 受け手は `binder.ts` の `runGlobalCommand`(押しボタンを持たないので直に投げる ──
   *   `view-dual` と同じ形)。
   */
  {
    id: 'stack-push',
    label: 'スタックに載せる',
    contexts: ['global'],
    // 🔑 S = Stack。小窓の W の隣
    defaults: ['Alt+Shift+S'],
    note: '一番上に載って本文のすぐ隣に出ます(ノートを開いているときだけ効きます)',
  },
  {
    id: 'stack-open',
    label: 'スタックから開く',
    contexts: ['global'],
    // 🔑 O = Open。載せてある物を題名で選んで一番上へ
    defaults: ['Alt+Shift+O'],
    note: '載せてあるノートを一覧から選び、一番上へ上げます(載せてあるときだけ効きます)',
  },
  {
    id: 'stack-clear',
    label: 'スタックを全部降ろす',
    contexts: ['global'],
    // 🔑 D = Drop(降ろす)。⚠ 確認は挟まない ── 降ろすだけでノートは消えない
    defaults: ['Alt+Shift+D'],
    note: '載せてある物を全部降ろします(ノートは消えません。載せてあるときだけ効きます)',
  },
  /**
   * ⚠ **番号は末尾に足す**(#241 段⑥-a)。集計と設定の間へ差し込むと、
   * 既に `Alt+3` を体で覚えた user と、**保存済みの割当**の両方がずれる。
   */
  {
    id: 'view-dual',
    label: '2 ペインへ移る',
    contexts: ['global'],
    /**
     * 🔴 **わきの面は打鍵中でも開く**(U-8。上の `open-settings` と同じ理由)。
     * ⚠ ただし既定の `Alt+6` は**文字を打つ鍵**なので、門で止まる。
     * 🔴 **2 つ目の既定を足した**(#721)── ここには長く「こちらで勝手に別の鍵を
     *   足さない(既に体で覚えた割当をずらさない)」と書いてあったが、⚠ その戒めが
     *   守っているのは**既に在る割当をずらさないこと**であって、**別名を増やさない
     *   こと**ではない(CLAUDE.md「戒めには何のための禁止かを書く」── 目的に照らすと
     *   `Alt+6` を残したまま足すのは禁止の対象外)。user は打鍵中に開けずに困っていた。
     */
    defaults: ['Alt+6', 'Mod+Alt+6'],
    whileTyping: true,
    note: '別の場所を左右に開いて、まとめて移す画面です。文字を打っている間に効くのは Ctrl+Alt+6(Mac は ⌘+Alt+6)のほうです',
  },
  /**
   * 🔴 **SQL の面にも戻り道を置く**(#681 段②、2026-09-09 の動線レビュー)。
   *
   * ⚠ この面は aside なので、**左の一覧でノートを 1 回押すと中央が本文へ戻る**
   *   (それ自体は正しい)。⚠ ところが SQL には**左のタブが無く**、鍵も
   *   操作パレットの行も無かったので、**戻る道が画面に 1 つも無かった**
   *   ── アドレスに手で `#pkc?view=sql` と打つ以外に戻れない。
   * 🔑 だから `view-dual` と同じ形で 1 行足す(**番号は末尾に足す** ── 既に
   *   `Alt+1`〜`Alt+6` を体で覚えた user と、保存済みの割当をずらさない)。
   * ⚠ これで**打ちかけの字が残っていることを user が確かめられる**ようになる
   *   (マニュアルはそう約束していたのに、確かめる道が無かった)。
   */
  {
    id: 'view-sql',
    label: 'SQL へ移る',
    contexts: ['global'],
    defaults: ['Alt+7', 'Mod+Alt+7'],
    whileTyping: true,
    note: 'SQL を打って結果を表で見る画面です。文字を打っている間に効くのは Ctrl+Alt+7(Mac は ⌘+Alt+7)のほうです',
  },
  /**
   * 🔴 **テキスト整形・計算スクラッチパッド・差分マージにも、開く鍵を置く**(#1233 / #1230 / #1231 のレビュー ⚠2)。
   *
   * ⚠ この 3 つも `view-sql` と同じく**左にタブが無く、押しボタンも無い**面で、入口はアプリの一覧のタイルだけだった。
   *   「ほかの面へ移って戻る」道が画面になく、**鍵と操作パレットの行が無い**と作業の途中から戻れない。
   * 🔑 番号は `Alt+7`(SQL)の**続き**に足す(既に `Alt+1`〜`Alt+7` を体で覚えた user と保存済みの割当をずらさない)。
   *   `Alt+8` / `Alt+9` / `Alt+0` は既定の鍵と重ならない。`Mod+Alt+<数字>` は文字を打たないので、打っている間も効く。
   */
  {
    id: 'view-textlab',
    label: 'テキスト整形へ移る',
    contexts: ['global'],
    defaults: ['Alt+8', 'Mod+Alt+8'],
    whileTyping: true,
    note: '貼った文章を整えて、結果を見てからノートにする画面です。文字を打っている間に効くのは Ctrl+Alt+8(Mac は ⌘+Alt+8)のほうです',
    alias: '整形 置換 正規表現 表 CSV',
  },
  {
    id: 'view-calc',
    label: '計算スクラッチパッドへ移る',
    contexts: ['global'],
    defaults: ['Alt+9', 'Mod+Alt+9'],
    whileTyping: true,
    note: '文章と式を混ぜて書くと、右に結果が並ぶ画面です。文字を打っている間に効くのは Ctrl+Alt+9(Mac は ⌘+Alt+9)のほうです',
    alias: '電卓 計算 メモ',
  },
  {
    id: 'view-diff',
    label: '差分マージへ移る',
    contexts: ['global'],
    defaults: ['Alt+0', 'Mod+Alt+0'],
    whileTyping: true,
    note: '2 つのノートや履歴の版を見比べ、ちがいを 1 か所ずつ取り込む画面です。文字を打っている間に効くのは Ctrl+Alt+0(Mac は ⌘+Alt+0)のほうです',
    alias: '比較 差分 マージ くらべる',
  },
  /**
   * 🔴 **開いているノートをアプリで開く**(#1966 3-3。🟣 Gemini の裁定 = 案 B)── 右の列の「アプリで開く ▾」と同じ 2 つ。
   * ⚠ 鍵は付けない(`defaults: []`。`KEYLESS` に足すこと)。字は `binder.ts` の `DIFF_WITH_HISTORY_LABEL` / `OPEN_IN_SQL_LABEL` と同じ。
   */
  {
    id: 'diff-with-history',
    label: '差分マージで履歴と比べる',
    contexts: ['global'],
    defaults: [],
    note: '開いているノートを、左に 1 つ前の版、右にいまのノートを入れて差分マージで開きます(取り込みの途中なら、捨ててよいか聞きます)',
    whyNot: 'ノートを開いているときだけ効きます',
    alias: '差分 比較 履歴 版 くらべる マージ',
  },
  {
    id: 'open-in-sql',
    label: 'SQL で開く',
    contexts: ['global'],
    defaults: [],
    note: '開いている表データの添付(.csv / .tsv / .xlsx / .sqlite など)を選んだ状態で、SQL の画面を開きます',
    whyNot: '表データの添付(.csv / .tsv / .xlsx / .sqlite / .parquet など)を開いているときだけ効きます',
    alias: 'SQL 表 CSV クエリ 調べる',
  },
  {
    id: 'view-shell',
    label: 'コマンドシェルへ移る',
    contexts: ['global'],
    // ⚠ `Alt+0` の次の数字は無い ── 日本語キーボードで IME の切り替えに使う `Backquote` を避け、`Semicolon` に置く
    defaults: ['Alt+Semicolon', 'Mod+Alt+Semicolon'],
    whileTyping: true,
    note: 'コマンドを打って、ノートの検索・移動・追記・SQL・操作の呼び出しをする画面です。文字を打っている間に効くのは Ctrl+Alt+;(Mac は ⌘+Alt+;)のほうです',
    alias: 'シェル コマンド 端末 ターミナル コマンド',
  },
  {
    id: 'toggle-sidebar',
    label: '一覧のペインを折りたたむ / 戻す',
    alias: '畳む 列',
    contexts: ['global'],
    defaults: ['Alt+BracketLeft', 'Mod+Backslash'],
    whileTyping: true,
    note: '左の一覧のペインを折りたたみます。もう一度押すと戻ります',
  },
  {
    id: 'toggle-inspector',
    label: '情報のペインを折りたたむ / 戻す',
    alias: '畳む 列',
    contexts: ['global'],
    defaults: ['Alt+BracketRight', 'Mod+Shift+Backslash'],
    whileTyping: true,
    note: '右の情報のペインを折りたたみます。もう一度押すと戻ります',
  },
  /**
   * 🔴 **追記欄にも鍵とパレットの口を置く**(#609。2026-08-30)。
   *
   * ⚠ 直す前、畳める面 3 つのうち**追記欄だけ**が
   * 「掴む帯は在るが、鍵もパレットも無い」状態だった:
   *
   * | 面 | 掴む帯 | 鍵 | パレット |
   * |---|---|---|---|
   * | 左 | 🟢 | 🟢 `Alt+[` | 🟢 |
   * | 右 | 🟢 | 🟢 `Alt+]` | 🟢 |
   * | 追記欄 | 🟢 | 🔴 **無い** | 🔴 **無い** |
   *
   * 🔑 **釣り合いの崩れを直して、落ちていた動線を戻す**だけである
   * (CLAUDE.md「買ってよいのは記法を 1 つも失わない整理だけ」の動線版)。
   * ⚠ パレットの行は `KEY_COMMANDS` **そのもの**から出るので、
   * ここに 1 件足すと**鍵とパレットの両方**が同時に生える(2 か所に書かない)。
   * ⚠ 鍵は `Backslash` の一族へ揃える ── 左 `Mod+\` / 右 `Mod+Shift+\` /
   * 集中 `Mod+Alt+\` と並ぶので、覚え直しが要らない。
   */
  {
    id: 'toggle-append',
    label: '追記欄を折りたたむ / 戻す',
    alias: '畳む',
    contexts: ['global'],
    defaults: ['Alt+Backslash'],
    whileTyping: true,
    note: '本文の下の追記欄を、折りたたんだり戻したりします。折りたたんでも分割線は残ります',
  },
  {
    id: 'toggle-focus-mode',
    label: '両側のペインを折りたたむ / 戻す(集中)',
    alias: '畳む 列',
    contexts: ['global'],
    defaults: ['Mod+Alt+Backslash'],
    whileTyping: true,
    note: '左右のペインを両方折りたたんで、本文だけにします。もう一度押すと戻ります',
  },
  /**
   * 🔴 **「戻る」は、居る場所で意味が変わる**(#273 残件)。
   *
   * ⚠ **鍵を 2 つに割らない** ── 2 ペインの面だけ別の鍵にすると、user は
   *   「ここでは Alt+← が効かない」を憶えることになる(PKC2 が `Ctrl+N` だけ
   *   別名にして踏んだ形と同じ ── CLAUDE.md「入口は多く、判定は 1 か所」)。
   * 🔑 だから **id は 1 つのまま、文脈を足す**:
   *   - ふつうの面 … **選んだノート**を 1 つ前へ(`selection-history`)
   *   - 2 ペインの面 … **そのタブが見ていた場所**を 1 つ前へ
   * ⚠ 古典 4 実装(Total Commander / Double Commander / FAR / Krusader)も
   *   ここは `Alt+←/→` で一致している。
   */
  {
    id: 'nav-back',
    label: '前のノートへ戻る',
    contexts: ['global', 'dual'],
    defaults: ['Alt+ArrowLeft'],
    // 🔴 文字を打っている間は効かない(#1163 依頼 180)── mac の `Option+←` は単語ごとのカーソル移動。画面の「戻る」ボタンは使える
    note: '2 ペインでは、そのタブが 1 つ前に見ていた場所へ戻ります(文字を打っている間は、カーソルの移動に使うため効きません)',
    whyNot: '戻る先がありません',
  },
  {
    id: 'nav-forward',
    label: '次のノートへ進む',
    contexts: ['global', 'dual'],
    defaults: ['Alt+ArrowRight'],
    note: '2 ペインでは、戻る前に見ていた場所へ進みます(文字を打っている間は、カーソルの移動に使うため効きません)',
    whyNot: '進む先がありません',
  },
  /**
   * 🔴 **下見(選んだ行の中身を、その場で見る)**(#273 残件)。
   *
   * ⚠ 古典は `Ctrl+Q`(Total Commander / Krusader の Quick View)だが、
   *   **`Mod+Q` はブラウザが持っていく**ので当てられない(`REFUSED`)。
   * 🔑 だから **`F9`** ── この面の他の操作(F5 写す / F6 移す / F7 フォルダ /
   *   F8 ゴミ箱)と同じ**機能鍵の並び**に載る。⚠ 文字は 1 つも打たない。
   */
  {
    id: 'dual-preview',
    label: 'プレビューを出す / しまう',
    contexts: ['dual'],
    defaults: ['F9'],
    note: '本文を読みに行くので、要るときだけ出してください',
  },
  // ── 2 列の編集(原文の欄 / 題名の欄)
  {
    id: 'commit-edit',
    label: '編集を保存する',
    alias: '保存',
    contexts: ['editor'],
    defaults: ['Mod+S', 'Mod+Enter'],
    note: 'ブラウザの保存ダイアログは開きません',
  },
  {
    id: 'cancel-edit',
    label: '編集をやめる',
    contexts: ['editor'],
    defaults: ['Escape'],
    note: '変換中の Escape は「変換の取り消し」なので、ここには来ません',
  },
  {
    id: 'format-bold',
    label: '太字',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+B'],
  },
  {
    id: 'format-italic',
    label: '斜体',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+I'],
  },
  /**
   * 🔴 **帯に出していない記法の入口**(#425 段②-a)。
   *
   * ⚠ 描き手は前から読めるのに、**押して入れる口が 1 つも無かった**
   *   ── 綴りを覚えている人しか使えない状態だった。
   * ⚠ **書式の帯には出さない**(既に 14 個で横に長い)。入口はこの鍵と、
   *   設定のショートカット画面での**付け替え**である。
   * 🔑 既定を **`Alt+Shift+…`** にしたのは、**いま 1 つも使っていない空き**だから
   *   ── ブラウザも取らない(`Mod+Shift+R` は再読込、`Mod+P` は印刷で `REFUSED`)。
   * ⚠ `contexts` は書式の近道と同じ 3 つ ── 2 列の編集でも 1 面の行の欄でも
   *   同じ意味で効く。
   */
  {
    id: 'format-highlight',
    label: 'ハイライト',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+H'],
    note: '選んだ文字を == で囲みます(色を付けたいときは ==[red]…== と書けます)',
  },
  {
    id: 'format-ruby',
    label: 'ルビ',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+R'],
    note: '選択した文字にふりがなを付けます([[ruby:漢字|かんじ]] の形)',
  },
  {
    id: 'format-emdot',
    label: '圏点',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+E'],
    note: '選択した文字の上に点を打ちます(^^ で囲みます)',
  },
  {
    id: 'format-strike',
    label: '取り消し線',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+X'],
    note: '選択した文字に取り消し線を引きます(~~ で囲みます)',
  },
  /**
   * 🔴 **注意書きのブロック 8 種**(#425 の「囲い(`:::`)の挿入口」)。鍵は付けない(`KEYLESS`)── 操作を探すで種類を名前で呼ぶ。
   * ⚠ 一覧は `CALLOUT_CHOICES` が正本(ここで打ち直さない)。
   */
  ...CALLOUT_CHOICES.map((c) => ({
    id: `format-callout-${c.role}`,
    label: calloutLabel(c.label),
    contexts: ['editor', 'row', 'append'] as const,
    defaults: [] as string[],
    note: `選んだ範囲(無ければ空)を、注意書きのブロック(:::${c.role})にします。もう一度押すと外れます`,
  })),
  {
    id: 'format-link',
    label: 'リンク',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+K'],
  },
  /**
   * 🔴 **#950 段②**: 「操作を探す」から呼べるようにする 3 つ。
   *
   * ⚠ 帯に既にボタンが在るので**鍵は付けない**(`defaults: []`)── 押し所を
   *   マウスだけで完結させたいのに、これ以上 `Alt+Shift+…` を消費する理由が無い。
   *   `defaults` を空にしてよい条件は「名前で呼ぶだけの操作」(この file の
   *   `defaults` の docstring)で、ここは**まさにそれ**(鍵は要らない・
   *   名前で探せればよい)。⚠ 空にした 3 つは
   *   `tests/features/keymap.test.ts` の `KEYLESS` に足すこと。
   * 🔑 選んでいれば囲む(#950)ことは、`note` にも書く ── パレットの一覧は
   *   `label` と `note` の両方を探し語に使うので、「囲む」でも当たる。
   */
  {
    id: 'format-table',
    label: '表',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んでいれば、選んだ行を表にします(選んでいなければ 2 列のテンプレート)',
  },
  {
    id: 'format-codeblock',
    label: 'コードブロック',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んでいれば、選んだ範囲を ``` で囲みます',
  },
  {
    id: 'format-math',
    label: '数式',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んでいれば、選んだ範囲を $$ で囲みます',
  },
  /**
   * 🔴 **字下げ / 字下げを戻す**(#1166)。
   *
   * ⚠ **`Tab` は登録しない**(`Tab` は焦点の出口 ── 1 面の行の欄では「その行を保存」でもある)。
   *   `Tab` でも字下げできるのは 2 列の本文の欄の**リスト行 / 複数行の選択のときだけ**で、
   *   それは `binder.ts` が直に見る(この表の外)。**この 2 つは `Tab` を使えない面でも、
   *   同じことをする鍵**である ── 1 面の行の欄(`row`)で字下げする入口はこれだけ。
   * ⚠ `Mod+BracketRight` / `Mod+BracketLeft` は `Alt+…` の 2 つ(一覧 / 情報の列)とは別。
   *   `editor` / `row` 文脈の中でぶつかる割当は無い(`tests/features/keymap.test.ts`)。
   * 🔑 リストの項目なら記号の幅(`- ` は 2、`1. ` は 3)、普通の行なら 2 つ分の空白。
   */
  {
    id: 'indent',
    label: '字下げする',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+BracketRight'],
    note: 'いまの行(選んでいれば選んだ行すべて)を内側へ入れます。リストなら入れ子になります',
  },
  {
    id: 'outdent',
    label: '字下げを戻す',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Mod+BracketLeft'],
    note: 'いまの行(選んでいれば選んだ行すべて)の字下げを 1 段戻します',
  },
  /**
   * 🔴 **行を前後の行と入れ替える**(#1213、Gemini 裁定 2026-10-01)。
   *
   * ⚠ `Alt+↑` / `Alt+↓` は #524(2026-08-28)で「欄から欄へ移る鍵」として**外した**鍵を、
   *   **別の意味で**使う(下の注記)。`filer-parent` の `Alt+ArrowUp` とは文脈が重ならない
   *   (`filer` / `dual` と `editor` / `row`)── 重複の検査は通る。
   * ⚠ 欄の中の行だけを動かす(塊はまたがない)。1 面の行の欄が 1 行だけの塊のときは何も起きない。
   *   欄の端でも何も起きない(キーは握る ── mac の `Option+↑↓` で段落の頭 / 末へ飛ばない)。
   */
  {
    id: 'move-line-up',
    label: '行を上へ動かす',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+ArrowUp'],
    note: 'いまの行(選んでいれば選んだ行すべて)を、ひとつ上の行と入れ替えます。欄の先頭では動きません',
  },
  {
    id: 'move-line-down',
    label: '行を下へ動かす',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+ArrowDown'],
    note: 'いまの行(選んでいれば選んだ行すべて)を、ひとつ下の行と入れ替えます。欄の末尾では動きません',
  },
  /**
   * 🔴 **行の複製・行の削除・見出しの段の巡回**(#2001 段 3、ギャップ #8 / #9 / #10)。
   *
   * 🔑 鍵の選び方(2026-11-21 に `keymap.ts` の全割当と突き合わせた):
   *   - 複製は `Alt+Shift+↑` / `Alt+Shift+↓` ── 空き。`Shift+↑↓`(一覧の範囲選択)とは文脈が重ならない。
   *   - 削除は `Alt+Shift+K` ── 市井の `Ctrl+Shift+K` は `insert-entry-link`(global)が使っているので避けた。
   *     `Ctrl+Shift+Backspace` はブラウザの「閲覧履歴の消去」に近いので採らない。
   *   - 見出しの段の巡回は鍵を付けない(`defaults: []`。`KEYLESS` ── 「操作を探す」から呼ぶ。
   *     `Alt+Shift+…` をこれ以上消費しない方針)。
   * ⚠ 規則は `features/markdown/line-edit.ts` の 1 か所。
   */
  {
    id: 'duplicate-line-up',
    label: '行を上へ複製する',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+ArrowUp'],
    note: 'いまの行(選んでいれば選んだ行すべて)を、すぐ上にコピーします',
  },
  {
    id: 'duplicate-line-down',
    label: '行を下へ複製する',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+ArrowDown'],
    note: 'いまの行(選んでいれば選んだ行すべて)を、すぐ下にコピーします。カーソルはコピーへ移ります',
  },
  {
    id: 'delete-line',
    label: '行を削除する',
    contexts: ['editor', 'row', 'append'],
    defaults: ['Alt+Shift+K'],
    note: 'いまの行(選んでいれば選んだ行すべて)を、改行ごと消します',
  },
  {
    id: 'cycle-heading',
    label: '見出しの段を変える',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: 'いまの行(選んでいれば選んだ行すべて)の見出しを、なし → # → ## → … → ###### → なし の順に 1 段ずつ変えます',
    alias: 'みだし 見出しレベル heading',
  },
  /**
   * 🔴 **表の列幅を揃える**(#1171)。
   * ⚠ 鍵は付けない(`defaults: []`)── 「操作を探す」から呼べ、鍵が欲しい人は
   *   設定で割り当てる(裁定: Gemini との合意 A)。空にしてよい条件は
   *   「名前で呼ぶだけの操作」で、ここはまさにそれ。`KEYLESS` に足すこと。
   * 🔑 `note` に**やること**を書く ── 一覧は `label` と `note` の両方を探し語に使うので、
   *   「桁」「整える」でも当たる。
   */
  {
    id: 'align-table',
    label: '表の列幅を揃える',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: 'カーソルのある表の、列の幅を空白で揃えます(中の字は変えません)。1 画面編集の行では「全文を編集」に切り替えてから',
  },
  /**
   * 🔴 **選択した文字を整える 5 つ**(#1233。Gemini 裁定 A ── 別アプリは作らず、本文で字を選んで
   * 「操作を探す」から呼ぶ)。
   * ⚠ 鍵は付けない(`defaults: []`)── 名前で呼ぶだけの操作で、鍵が欲しい人は設定で割り当てる。
   *   既定を置くと、user が割り当てた鍵と重なって検め(重複の断り)が鳴る。`KEYLESS` に足すこと。
   * 🔑 `note` に**やること**を書く ── 一覧は `label` と `note` の両方を探し語に使うので、
   *   「折り返し」「半角」「ｱｲｳ」でも当たる。
   * 🔑 規則は `features/markdown/text-tidy.ts` の 1 か所(`TIDY_COMMANDS` が id を持つ)。
   */
  {
    id: 'tidy-join-lines',
    label: '改行を詰める',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んだ行を 1 行にします(折り返しの改行を詰める)。日本語どうしは空白なし、英数字どうしは半角空白 1 つで結びます',
  },
  {
    id: 'tidy-to-halfwidth',
    label: '全角を半角にそろえる',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んだ範囲の全角の英数字・記号・空白を半角にします(カナと漢字は変えません)',
  },
  {
    id: 'tidy-kana-to-fullwidth',
    label: '半角カナを全角にそろえる',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んだ範囲の半角カナ(ｱｲｳ)を全角(アイウ)にします。濁点・半濁点もまとめます',
  },
  {
    id: 'tidy-squeeze-blank-lines',
    label: '空行を減らす',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んだ行の中で、続いている空行を 1 つにします',
  },
  {
    id: 'tidy-strip-bullets',
    label: '箇条書きの記号を外す',
    contexts: ['editor', 'row', 'append'],
    defaults: [],
    note: '選んだ行の頭の「- 」「* 」「+ 」を、付いている行すべてから外します(チェック項目は変えません)',
  },
  // ── 追記の欄
  {
    id: 'append-send',
    label: '追記',
    contexts: ['append'],
    defaults: ['Mod+Enter'],
    note: '追記の欄の中だけ',
  },
  // ── 1 面(ライブ)の行の欄
  {
    id: 'row-commit',
    label: 'その行の編集を確定する',
    contexts: ['row'],
    // ⚠ `Shift+Tab` を残す(着地前レビュー 9)── 直す前は `ke.key === 'Tab'` で
    //    **修飾を見ていなかった**ので `Shift+Tab` でも確定していた。和音一致に
    //    変えた時点で静かに落ちており、押すと焦点だけがブラウザ既定で飛んでいた
    defaults: ['Tab', 'Shift+Tab', 'Mod+Enter', 'Mod+S'],
    note: 'Ctrl を押した割り当て(初めは Ctrl+Enter と Ctrl+S)は、確定したうえでノートも保存して編集を終えます',
  },
  {
    id: 'row-cancel',
    label: 'その行の編集をやめる',
    contexts: ['row'],
    defaults: ['Escape'],
  },
  /**
   * 🔴 **リッチ編集のブロックと、Markdown の原文の編集を切り替える**(v4.0 Phase 1 / PR-05・PR-06。設定「編集の仕方」= リッチ編集)。
   * セルの端の「原文」ボタン・原文の欄の隣の「リッチ」ボタンと同じ 1 手(片道を作らない ── 記号を隠しても、
   * 実態の Markdown へいつでも 1 手で行き来できる)。
   * ⚠ リッチ編集を使う設定のときだけ効く(既定の live の行の欄では何もしない)。
   */
  {
    id: 'row-rich-source',
    label: 'リッチ編集と原文を切り替える',
    contexts: ['row'],
    defaults: ['Alt+M'],
    note: 'リッチ編集のブロックを Markdown の原文で編集します。原文の欄ではリッチ編集に戻します(表せない記法を含むときは原文のまま)',
  },
  /**
   * ⚠ **`row-next` / `row-prev`(`Alt+↓` / `Alt+↑`)は 2026-08-28 に外した**(#524)。
   *   🔑 **2026-10-01 に、同じ鍵を行の入れ替えとして再利用した**(#1213 `move-line-up` /
   *   `move-line-down`)── 「欄から欄へ移る」ではなく「欄の中の行を動かす」で、別の操作である
   *   (欄から欄へ移る道は下の素の `↑` / `↓` の 2 回押しのまま)。以下は外した当時の記録。
   *
   * > user 指示「**インライン編集のカーソル移動の Alt+上下でのテキストボックス移動を
   * > 廃止、代わりにテキストボックス上端または下端の境界では 2 回同じ方向の上下
   * > どちらかのカーソルを押すことで次のテキストボックスに移動するようにする**」
   *
   * 🔑 **動線は減っていない** ── 素の `↑` / `↓` を端で 2 回押せば移る
   * (規則は `features/boundary-step.ts`、配線は `adapter/ui/render/row-swap.ts`)。
   * ⚠ **表からも消す** ── 残すと**同じことをする道が 2 本**になり、
   *   鍵の一覧にも出続ける(CLAUDE.md §7)。
   */
  // ── 1 面(ライブ)の面そのもの
  {
    id: 'edit-all',
    label: '全文を編集',
    contexts: ['live'],
    defaults: ['Mod+A'],
    note: '1 つの欄で全文を編集します',
  },
  {
    id: 'undo',
    label: '取り消す',
    contexts: ['live'],
    defaults: ['Mod+Z'],
  },
  {
    id: 'redo',
    label: 'やり直す',
    alias: 'やり直し リドゥ',
    contexts: ['live'],
    defaults: ['Mod+Shift+Z', 'Mod+Y'],
  },
] as const;

/** id → コマンド。⚠ 引けない id は**存在しない**(呼び手の綴り間違いを黙って通さない)。 */
const BY_ID = new Map(KEY_COMMANDS.map((c) => [c.id, c]));

export function findCommand(id: string): KeyCommand | null {
  return BY_ID.get(id) ?? null;
}

/**
 * 🔴 **`code` から基本キーを採る**(`key` ではなく)。
 *
 * ⚠ `key` は**修飾で化ける**: mac の `Alt+[` は `“`、`Shift+1` は `!`。
 * `Alt+[` を `key` で見ていた実装(直す前の `binder.ts:1728`)は、
 * **mac で 1 度も効かない**近道だった。`code` は物理キーなので化けない。
 * ⚠ 代わりに**配列に依らない保証は無い**(AZERTY の `KeyA` は `Q` の位置)──
 * だから表示は「その配列で押す場所」であって「刻印」ではない、と割り切る。
 * 🔑 `code` が読めない環境(合成 event / 一部の IME)では `key` に落ちる。
 */
const NAMED_CODES: Readonly<Record<string, string>> = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Escape: 'Escape',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Slash: 'Slash',
  Backslash: 'Backslash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Comma: 'Comma',
  Period: 'Period',
  Minus: 'Minus',
  Equal: 'Equal',
  Backquote: 'Backquote',
  /**
   * 🔴 **US 配列に無い物理キー**(着地前レビュー 7)。`code` に賭けた以上、
   * JIS の `IntlYen` / `IntlRo`、ISO の `IntlBackslash` は**名前を持たない** ──
   * 既定の `Ctrl+\\`(左のペイン)が、その配列では**押せない鍵**になる。
   * ⚠ 同じ「バックスラッシュを打つ鍵」へ寄せる ── ISO では 1 つの名前に 2 つの
   * 物理キーが当たるが、「押せない」より良いと判断した。
   */
  IntlYen: 'Backslash',
  IntlRo: 'Backslash',
  IntlBackslash: 'Backslash',
};

/** 表示のときだけ使う「刻印」。⚠ 割当の同一性はあくまで `code` 側の名前で見る。 */
const CODE_GLYPH: Readonly<Record<string, string>> = {
  BracketLeft: '[',
  BracketRight: ']',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Space: 'Space',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

/**
 * 🔴 **刻印 → 物理キーの名前**(`code` が読めないときの橋)。
 *
 * ⚠ これが無いと、`code` を持たない打鍵(合成 event / 一部の IME・仮想キーボード)は
 * `[` のまま残り、`code` 由来の `BracketLeft` と**永久に一致しない** ──
 * 同じキーが 2 つの名前を持つと、割当は片方でしか効かない(実際 test が落ちた)。
 * ⚠ **Shift を押した形も同じ物理キーへ寄せる**(US 配列。`{` は `[` の位置)──
 * `Ctrl+?` のような「Shift 込みで語られる近道」を素直に書けるようにするため。
 */
const GLYPH_TO_CODE: Readonly<Record<string, string>> = {
  '[': 'BracketLeft',
  '{': 'BracketLeft',
  ']': 'BracketRight',
  '}': 'BracketRight',
  '\\': 'Backslash',
  '|': 'Backslash',
  ';': 'Semicolon',
  ':': 'Semicolon',
  "'": 'Quote',
  '"': 'Quote',
  ',': 'Comma',
  '<': 'Comma',
  '.': 'Period',
  '>': 'Period',
  '-': 'Minus',
  '_': 'Minus',
  '=': 'Equal',
  '+': 'Equal',
  '/': 'Slash',
  '?': 'Slash',
  '`': 'Backquote',
  '~': 'Backquote',
};

/**
 * 🔴 **記号のキーは、キーに印字された字で見る**(台帳 #1852、#1163 依頼 261 / 310 = A)。
 *
 * ⚠ 直す前は全部「キーの位置」(`code`)で見ていた。US 配列では位置と刻印が一致するが、日本語配列では
 *   `]` の刻印のキーが `Backslash`、`[` の刻印のキーが `BracketRight` の位置にあり、画面に「字下げ Ctrl+]」と出ていても
 *   `]` の刻印のキーでは動かなかった(`Ctrl+]` を押すと左のペインが畳まれた)。
 * 🔑 範囲は**記号のキーだけ**。英字と数字は今までどおり位置で見る(日本語入力のまま打っても効かせるため ── 上の注記)。
 *   mac の `Option+[` のように修飾で字が化けた打鍵は、印字を読めないので位置に落ちる(今までどおり)。
 * ⚠ 刻印が「Shift を押したときの字」(`{ } | : " < > _ + ? ~`)なのに Shift を押していない打鍵は、位置のまま見る
 *   (日本語配列の `:` のキーを `;` の割り当てへ寄せない ── 2 つのキーが同じ割り当てを起こさない)。
 */
const SYMBOL_CODES: ReadonlySet<string> = new Set([
  'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Minus', 'Equal', 'Slash', 'Backquote',
  'IntlYen', 'IntlRo', 'IntlBackslash',
]);
/** 刻印 → 割当の名前。⚠ 日本語配列にだけある `@` `^` `¥` を足す(`¥` は今までも `Backslash` の仲間)。 */
const PRINTED_KEY: Readonly<Record<string, string>> = {
  ...GLYPH_TO_CODE,
  '@': '@',
  '^': '^',
  '¥': 'Backslash',
  '￥': 'Backslash',
};
/** Shift を押したときの字(Shift 無しで出たら、刻印では見ない)。 */
const SHIFTED_ONLY: ReadonlySet<string> = new Set(['{', '}', '|', ':', '"', '<', '>', '_', '+', '?', '~']);

/** 修飾キーそのものの打鍵(= 割当にならない)。 */
const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift', 'CapsLock', 'Dead']);

/** 刻印で見る記号のキーなら、その割当の名前。そうでなければ `null`。 */
function printedSymbolOf(ev: Pick<KeyboardEvent, 'key' | 'code'> & { shiftKey?: boolean }): string | null {
  const code = typeof ev.code === 'string' ? ev.code : '';
  if (!SYMBOL_CODES.has(code)) return null;
  const k = ev.key;
  if (typeof k !== 'string' || PRINTED_KEY[k] === undefined) return null;
  if (ev.shiftKey !== true && SHIFTED_ONLY.has(k)) return null;
  return PRINTED_KEY[k]!;
}

/**
 * 修飾キーの打鍵か。⚠ `Dead`(mac の `Option+N` など)は、`Alt` を押した英字・数字のキーなら**打鍵として読む**
 * (台帳 #1852、依頼 182 = A ── 既定を `Alt+N` にしたので、mac の `Option+N`(`~` の予備入力)で動かないと割当が死ぬ)。
 */
function isModifierOnly(ev: Pick<KeyboardEvent, 'key' | 'code'> & { altKey?: boolean }): boolean {
  if (ev.key === 'Dead' && ev.altKey === true && /^(Key[A-Z]|Digit[0-9])$/.test(ev.code ?? '')) return false;
  return MODIFIER_KEYS.has(ev.key);
}

/** `KeyboardEvent` から基本キーを**キーの位置**で採る(記号も位置)。割り当て済みの人の意味を変えないための橋(`positionChordOf`)。 */
function positionKeyOf(ev: Pick<KeyboardEvent, 'key' | 'code'> & { altKey?: boolean }): string | null {
  if (isModifierOnly(ev)) return null;
  const code = typeof ev.code === 'string' ? ev.code : '';
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1]!;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1]!;
  const numpad = /^Numpad([0-9])$/.exec(code);
  if (numpad) return numpad[1]!;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (NAMED_CODES[code] !== undefined) return NAMED_CODES[code]!;
  // ⚠ `code` が無い / 知らない ── `key` に落ちる(合成 event の test もここを通る)
  const k = ev.key;
  if (typeof k !== 'string' || k.length === 0) return null;
  if (k === ' ') return 'Space';
  if (GLYPH_TO_CODE[k] !== undefined) return GLYPH_TO_CODE[k]!;
  if (k.length === 1) return k.toUpperCase();
  return k;
}

/** `KeyboardEvent` から基本キーを採る。修飾キー単独なら `null`。⚠ 記号のキーは刻印(`printedSymbolOf`)、ほかは位置。 */
export function baseKeyOf(
  ev: Pick<KeyboardEvent, 'key' | 'code'> & { shiftKey?: boolean; altKey?: boolean },
): string | null {
  if (isModifierOnly(ev)) return null;
  return printedSymbolOf(ev) ?? positionKeyOf(ev);
}

/** `KeyboardEvent` → 和音。修飾キー単独なら `null`。 */
export function chordOf(
  ev: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  mac: boolean = isMac(),
): Chord | null {
  const key = baseKeyOf(ev);
  if (key === null) return null;
  // 🔴 mac では `⌘` だけが `mod`(#1163 依頼 181)。`Ctrl` を押した打鍵は `mod` なしになり、素のキー扱いで OS 標準の文字入力へ流れる
  return { mod: mac ? ev.metaKey : ev.ctrlKey || ev.metaKey, alt: ev.altKey, shift: ev.shiftKey, key };
}

/**
 * 🔴 **記号のキーも「位置」で読んだ和音**(台帳 #1852、依頼 261 / 310 = A の互換)。
 * 記号のキーを刻印で読むようにした(`chordOf`)ので、**変える前に自分で割り当てた**記号のキー(位置で保存されている)は、
 * 日本語配列などでは別のキーを指すようになる。その人の割り当てが効かなくなるのを避けるため、
 * 刻印で読んで何にも当たらなかった打鍵だけ、これで読み直して**自分で割り当てた物**(既定でない物)に当てる(`matchPositionCommand`)。
 * 位置と刻印が同じ配列(US)では、`chordOf` と同じ値になる ── 読み直しは起きない。
 */
export function positionChordOf(
  ev: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  mac: boolean = isMac(),
): Chord | null {
  const key = positionKeyOf(ev);
  if (key === null) return null;
  return { mod: mac ? ev.metaKey : ev.ctrlKey || ev.metaKey, alt: ev.altKey, shift: ev.shiftKey, key };
}

/** 和音 → 正規化した文字列(保存と比較はこの形だけ)。 */
export function chordToString(c: Chord): string {
  const parts: string[] = [];
  if (c.mod) parts.push('Mod');
  if (c.alt) parts.push('Alt');
  if (c.shift) parts.push('Shift');
  parts.push(c.key);
  return parts.join('+');
}

/**
 * 文字列 → 和音。読めなければ `null`。
 * ⚠ 大文字小文字は**修飾語だけ**吸収する ── 基本キーは `KeyB` の `B` と
 * `Escape` のように**綴りが意味**なので、勝手に畳まない(`b` は `B` へ寄せる)。
 */
export function chordFromString(s: string): Chord | null {
  if (typeof s !== 'string' || s.trim() === '') return null;
  const parts = s.split('+').map((p) => p.trim()).filter((p) => p !== '');
  if (parts.length === 0) return null;
  let mod = false;
  let alt = false;
  let shift = false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const p = parts[i]!.toLowerCase();
    if (p === 'mod' || p === 'ctrl' || p === 'control' || p === 'cmd' || p === 'meta') mod = true;
    else if (p === 'alt' || p === 'option') alt = true;
    else if (p === 'shift') shift = true;
    else return null; // 知らない修飾語 ── 黙って落とさない
  }
  const raw = parts[parts.length - 1]!;
  // ⚠ 書く側も `Alt+[` と書けるようにする(表示の刻印と保存の名前を往復させる)
  const bridged = GLYPH_TO_CODE[raw];
  const key = bridged ?? (raw === ' ' ? 'Space' : raw.length === 1 ? raw.toUpperCase() : raw);
  return { mod, alt, shift, key };
}

/** 同じ割当か。⚠ 文字列の一致ではなく**正規化してから**比べる。 */
export function sameChord(a: string, b: string): boolean {
  const ca = chordFromString(a);
  const cb = chordFromString(b);
  if (ca === null || cb === null) return false;
  return chordToString(ca) === chordToString(cb);
}

/**
 * 画面に出す形。mac は `⌘⌥⇧`、それ以外は `Ctrl+Alt+Shift`。
 * ⚠ **記号を詰めない**(`⌘ N`)── 詰めると読み手が 1 つのキーだと思う。
 */
export function chordLabel(s: string, mac = isMac()): string {
  const c = chordFromString(s);
  if (c === null) return s;
  const parts: string[] = [];
  if (c.mod) parts.push(mac ? '⌘' : 'Ctrl');
  if (c.alt) parts.push(mac ? '⌥' : 'Alt');
  if (c.shift) parts.push(mac ? '⇧' : 'Shift');
  parts.push(CODE_GLYPH[c.key] ?? c.key);
  return parts.join(' + ');
}

/** mac かどうか(表示と、打鍵の `Ctrl` を `Mod` に畳むか(`chordOf`)だけ)。⚠ 割当の判定に使わない ── 割当は `Mod` で 1 つ。 */
export function isMac(): boolean {
  try {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    const p: string = nav?.platform ?? '';
    const ua: string = nav?.userAgent ?? '';
    return /Mac|iPhone|iPad/.test(p) || /Mac OS X/.test(ua);
  } catch {
    return false;
  }
}

/**
 * 🔴 **その和音は「文字を打つ手」とぶつかるか**(着地前レビュー 2)。
 *
 * ⚠ `whileTyping` を**コマンド単位**にしていたので、`F1` のための免除が
 * **同じコマンドの別名 `Alt+5` にもそのまま効いて**いた ── mac では
 * `Option+5` が `∞`、`Option+[` が `“` を打つ鍵なので、**本文を書いている最中に
 * 文字が入らずヘルプが開く / ペインが畳まれる**(実装を読んで判明。mac 実機は未確認)。
 * 🔑 判定は**和音**でやる: `Mod` を含む / F キー / 矢印・編集キーは文字を打たない。
 * それ以外(`Alt+<1 文字>` や素の 1 文字)は、打鍵中は効かせない。
 */
export function typesCharacter(chord: Chord): boolean {
  if (chord.mod) return false; // Ctrl / ⌘ の組み合わせは文字にならない
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(chord.key)) return false;
  // 矢印・移動・編集キーは「文字を打つ鍵」ではない(mac の Option+← は移動 ──
  // ⚠ そこを奪う是非は別の話で、直す前からの挙動をここでは変えない)
  if (NON_TEXT_KEYS.has(chord.key)) return false;
  return true;
}

/** 文字を打たないキー(移動・編集)。⚠ **記号は入れない** ── `Alt+[` は打てる。 */
const NON_TEXT_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Escape',
  'Delete',
  'Backspace',
  'Tab',
  'Enter',
]);

/**
 * 🔴 **修飾の無い割当は原則断る** ── 素の `B` を割り当てると、その面で **B が打てなくなる**。
 * 例外は「文字を打つ鍵ではない」もの(F1〜F24 / Escape / Tab)だけ。
 * ⚠ Tab を例外に入れるのは既定(`row-commit`)がそうだから ── 例外を作らないと
 * **自分の既定を自分の検査が落とす**(2026-08-14「成り立たない条件」の型)。
 */
const BARE_ALLOWED = new Set(['Escape', 'Tab']);

/**
 * 🔴 **素の `Tab` / `Shift+Tab` は、その命令の既定に持つ命令だけ**(#1087)。
 * 画面の「キーを割り当てる」は素の `Tab` を断っている(焦点の移動に使うため)のに、手書きの設定ファイルや保存値では
 * どの命令にも付けられた。`ownDefault`(自分の既定は断らない)と同じ形で、既定に持つ命令だけ通す。
 */
function isTabKey(chord: Chord): boolean {
  return chord.key === 'Tab' && !chord.mod && !chord.alt;
}

/**
 * 🔴 **文字を打たない面**(2026-08-18、整理の面の鍵)。ここでの素の鍵は**安全**である ──
 * 焦点が行(`<tr>`)に在るときは、そもそも字を打つ相手が居ない。
 * ⚠ 逆に `global` は「打っている最中でも飛んでくる」ので、素の鍵を許してはいけない。
 * 🔑 `Enter` / `Delete` / `Backspace` は **OS のファイラの標準**であり、
 * ここを許さないと「平仄を合わせる」(user 裁定 2026-08-18)が実行できない。
 */
const NON_TYPING_CONTEXTS: ReadonlySet<KeyContext> = new Set<KeyContext>(['filer', 'dual']);

function bareAllowed(key: string, commandId?: string): boolean {
  // 🔴 `?`(Shift+/)は `open-help-keys` の既定だけ(#1145)。⚠ 打鍵中は `typesCharacter` で効かない
  if (commandId === 'open-help-keys' && key === 'Slash') return true;
  if (BARE_ALLOWED.has(key) || /^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return true;
  const cmd = commandId === undefined ? null : findCommand(commandId);
  return cmd !== null && cmd !== undefined && cmd.contexts.every((c) => NON_TYPING_CONTEXTS.has(c));
}

/**
 * 🔴 **横取りしてはいけない割当**(OS / ブラウザ側の意味が強すぎるもの)。
 * ⚠ `Mod+S` / `Mod+A` / `Mod+Z` は **PKC3 が既に横取りしている**(既定)ので入れない ──
 * 「入れたら既定が違反になる」条件を書かない(§1「成り立たない主張」の予防)。
 * ⚠ export しているのは **マニュアル「ショートカットキー」 の一覧と突き合わせる**ため(#697、
 *   `tests/docs-parity.test.ts`)── 直す前は 6 つの字が手書きで、`Mod+R` / `Mod+P` を
 *   足したときマニュアルが追随していなかった。
 */
export const REFUSED: readonly string[] = [
  'Mod+C',
  'Mod+V',
  'Mod+X',
  'Mod+Q',
  'Mod+W',
  'Mod+T',
  // 🔴 `Mod+N`(新しいウィンドウ)も断る(台帳 #1852、#1163 依頼 313 = A / 182 = A)。「ノートを作る」の既定を `Alt+N` へ替えたので、
  //    自分の既定として通す必要が無くなった。⚠ 保存済みの `Ctrl+N` は読み込みでは断らない(`LEGACY_KEPT`)
  'Mod+N',
  // 🔴 **奪えてしまう鍵**(着地前レビュー 6)── ブラウザが守る `Mod+W` 等と違い、
  //    再読込と印刷は**ページが横取りできる**。奪うと user は戻し道を見失う
  //    (「再読込できないと直せない」と思う)
  'Mod+R',
  'Mod+P',
  // 🔴 **再読込の別の鍵も同じ**(#1087)── `Mod+R` だけ断っても、`Ctrl+Shift+R`(キャッシュを捨てる再読込)と
  //    `F5` / `Ctrl+F5` / `Shift+F5` を奪えた。ページが奪えるので、奪うと「再読込できない」と読まれる。
  // ⚠ `F11`(全画面)は入れない ── 奪われても戻し道(Esc / ブラウザのメニュー)が残り、
  //    「再読込できないと直せない」型の行き止まりにならない。F1〜F24 は素の鍵として割り当てられる(`bareAllowed`)ので、
  //    入れる理由があるのは「奪うと戻せなくなる」鍵だけである。
  'Mod+Shift+R',
  'F5',
  'Mod+F5',
  'Shift+F5',
  // 🔴 **ブラウザやパソコンが先に取って、ページへ届かないキー**(#1163 依頼 313)。割り当てても効かないので、受け付けない。
  //   ⚠ 範囲は「新しいウィンドウ・タブ / 閉じる / 閉じたタブを開き直す / タブの切り替え / ウィンドウを閉じる」に絞った。
  //   Chromium の「ページに渡さない操作」の一覧(新しいタブ・ウィンドウ・シークレットウィンドウ / タブ・ウィンドウを閉じる /
  //   閉じたタブを開き直す / 次・前のタブ / 終了)に当たる組み合わせ。`Ctrl+L`(アドレスバー)/ `Ctrl+D`(ブックマーク)は
  //   ページが `preventDefault` で止められるので入れない(断ると、割り当てられるキーを黙って減らす)。
  //   `Mod+N` / `Mod+T` / `Mod+W` は上の列、`Mod+Shift+N` / `Mod+Shift+T` はここ。
  'Mod+Shift+N',
  'Mod+Shift+T',
  'Mod+Shift+W',
  'Mod+Shift+Q',
  'Mod+Tab',
  'Mod+Shift+Tab',
  'Mod+PageUp',
  'Mod+PageDown',
  'Alt+F4',
];

/**
 * 🔴 **保存済みなら断らない、前の既定**(台帳 #1852、依頼 182 = A)。「ノートを作る」の既定は `Ctrl+N` だった。
 * 既定を `Alt+N` へ替えたあとも、**保存や設定ファイルに残っている `Ctrl+N` は読み込みで捨てない**
 * (アプリとして開いた窓などでは `Ctrl+N` が届く。割り当て済みの人の割り当てを後から「使えない」にしない)。
 * ⚠ 新しく割り当てるとき(`stored = false`)は断る ── 届かないキーを増やさない。
 */
const LEGACY_KEPT: ReadonlyArray<readonly [commandId: string, chord: string]> = [['create-entry', 'Mod+N']];

/** 文字を入力する欄の編集に使うキー(`Ctrl` / `Alt` と組むと、単語・行・文書の端への移動や削除になる)。 */
const FIELD_EDIT_KEYS: ReadonlySet<string> = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Backspace',
  'Delete',
  'Home',
  'End',
]);

/** 文字を打つ欄の中で効く操作か(欄の文脈を名乗る / 打っている間も効く)。 */
function actsInField(cmd: KeyCommand): boolean {
  return cmd.whileTyping === true || cmd.contexts.some((c) => IN_FIELD_CONTEXTS.has(c));
}

export interface BindingProblem {
  readonly kind: 'unreadable' | 'bare' | 'refused' | 'conflict' | 'duplicate' | 'unsaved';
  readonly message: string;
  /** `conflict` のとき、ぶつかった相手。 */
  readonly withCommandId?: string;
}

/**
 * 割当を検める。⚠ **衝突は「文脈が重なるとき」だけ**である ──
 * 行の欄の `Tab` と 2 列の編集の `Tab` は同時に効かないので、ぶつかっていない。
 */
export function validateBinding(
  commandId: string,
  chord: string,
  bindings: KeymapBindings,
  /** 保存や設定ファイルから来た割当の検査か。⚠ 欄の編集キーの断り(117-3)は新しく割り当てるときだけ ──
   *  割り当て済みの人の割り当てを、後から「使えない」にしない */
  stored = false,
): BindingProblem | null {
  const c = chordFromString(chord);
  if (c === null) return { kind: 'unreadable', message: 'このキーは割り当てられません' };
  const norm = chordToString(c);
  if (!c.mod && !c.alt && !bareAllowed(c.key, commandId)) {
    return {
      kind: 'bare',
      message: 'Ctrl(⌘)か Alt と組み合わせてください。そのままだと文字が打てなくなります',
    };
  }
  // 🔴 素の Tab / Shift+Tab は、既定に Tab を持つ命令だけ(`BARE_ALLOWED` は鍵の種類だけを見るので、ここで命令を見る。#1087)
  if (isTabKey(c)) {
    const hasTabDefault =
      findCommand(commandId)?.defaults.some((d) => {
        const dc = chordFromString(d);
        return dc !== null && isTabKey(dc);
      }) === true;
    if (!hasTabDefault) {
      return {
        kind: 'bare',
        message: 'Tab は入力欄の外での移動に使うため、この操作には割り当てられません。Ctrl(⌘)か Alt と組み合わせてください',
      };
    }
  }
  // ⚠ そのコマンド自身の既定は断らない ── 2 ペインの「反対側へコピー」の既定は `F5`(コマンダー式)で、
  //   「自分の既定を自分の検査が落とす」を作らない(消した既定を戻す口が無くなる)。他のコマンドへの割当は断る
  const ownDefault = findCommand(commandId)?.defaults.some((d) => sameChord(d, norm)) === true;
  const legacyKept = stored && LEGACY_KEPT.some(([id, k]) => id === commandId && sameChord(k, norm));
  if (!ownDefault && !legacyKept && REFUSED.some((r) => sameChord(r, norm))) {
    // ⚠ 文言は一覧と対(#697)── `Mod+R` / `Mod+P` はコピーでも貼り付けでもないので、
    //    「コピー・貼り付けなど」だけでは user が「なぜ R が駄目か」を読めない
    return {
      kind: 'refused',
      // ⚠ Ctrl+W / T / Q はタブ・ウィンドウの操作 ── 列挙から漏らすと「なぜ W が再読込なのか」と読まれる(#1087)
      message: 'これはブラウザやパソコンがコピー・貼り付け・タブやウィンドウの操作・再読込・印刷に使う組み合わせです',
    };
  }
  const me = findCommand(commandId);
  if (me === null) return { kind: 'unreadable', message: '知らないコマンドです' };
  // 🔴 **文字を入力する欄の編集キーは、打つ欄で効く操作へ割り当てない**(#1163 依頼 117-3 = A)。`Ctrl+Backspace`(単語ごと消す)・
  //   `Ctrl+←`(単語ごと動く)・`Ctrl+Home` などを奪うと、その欄で元の働きが効かなくなる。素の文字キーを断るのと同じ向き。
  //   ⚠ 自分の既定は断らない(`nav-back` の `Alt+←` など。上の `ownDefault`)。範囲は「欄の中で効く操作」(`typesInField`)だけ ──
  //   表やペインの中だけで効く操作は、欄が無いので奪う相手が居ない。
  if (!stored && !ownDefault && (c.mod || c.alt) && FIELD_EDIT_KEYS.has(c.key) && actsInField(me)) {
    return {
      kind: 'refused',
      message: '文字を入力する欄の編集に使うキーです。割り当てると、欄でこのキーの元の働き(単語ごとの移動や削除など)が効かなくなります',
    };
  }
  for (const other of KEY_COMMANDS) {
    if (other.id === commandId) continue;
    if (!contextsOverlap(me.contexts, other.contexts)) continue;
    const theirs = bindings[other.id] ?? other.defaults;
    if (theirs.some((t) => sameChord(t, norm))) {
      return {
        kind: 'conflict',
        // ⚠ どうすれば付くかまで言う(#1087 の見直し 2026-10-13)── 「同じ割当です」だけでは、先に向こうから外す、が分からない
        // ⚠ 同じ名前の操作が別の場所にも在る(「ノートを作る」は全域と 2 ペインの 2 つ)── どちらかを言う。字は `CONTEXT_LABELS` から(#1087 の見直し 2026-10-14)
        message: `「${other.label}」(効く場所: ${other.contexts.map((x) => CONTEXT_LABELS[x]).join(' / ')})に割り当て済みです。先にそちらの × で外してください`,
        withCommandId: other.id,
      };
    }
  }
  return null;
}

/**
 * 文脈が重なるか。`global` は document で受けるので**全部と重なる**。
 * ⚠ ここを「重ならない」に倒すと、全域の割当が面の割当を静かに食う組合せを作れてしまう。
 */
export function contextsOverlap(
  a: readonly KeyContext[],
  b: readonly KeyContext[],
): boolean {
  return a.some(
    (x) => x === 'global' || b.some((y) => y === 'global' || x === y || tableMeetsReading(x, y)),
  );
}

/**
 * 🔴 **フォルダの表(`filer` / `dual`)は、本文を読む面(`reading` / `window`)の上で同時に効く**(#1087)。
 * 表に焦点が在るときは表の割り当てが先に走るので、`Escape` を表の操作(名前の変更など)へ割り当てると、
 * 読む面の「ノートを閉じる」「ペインを閉じる」の `Escape` が**効かなくなる**。重ならない扱いにすると、
 * これを断れなかった。
 * ⚠ 範囲は文脈の組で決めた(`Escape` に限らない)── 既定の全組(139 命令)でこの組の重なりを数え、
 *   同じ鍵を持つ組が **0 件**のまま(`tests/features/keymap.test.ts`)。既定が変わって 1 件でも出たら、
 *   ここを `Escape` だけに絞る。
 */
function tableMeetsReading(x: KeyContext, y: KeyContext): boolean {
  const table = (c: KeyContext): boolean => c === 'filer' || c === 'dual';
  const reading = (c: KeyContext): boolean => c === 'reading' || c === 'window';
  return (table(x) && reading(y)) || (reading(x) && table(y));
}

/** コマンド id → 割当(複数可)。⚠ **無い id は既定**、空配列は「割当なし」。 */
export type KeymapBindings = Readonly<Record<string, readonly string[]>>;

/** 既定の割当だけの表。 */
export function defaultBindings(): KeymapBindings {
  const out: Record<string, readonly string[]> = {};
  for (const c of KEY_COMMANDS) out[c.id] = c.defaults;
  return out;
}

function parseChordList(raw: readonly unknown[]): string[] {
  const list: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const parsed = chordFromString(v);
    if (parsed === null) continue;
    const norm = chordToString(parsed);
    if (!list.includes(norm)) list.push(norm);
  }
  return list;
}

/** 上書きとして効く保存か(配列で、空か、1 件以上読める)。読めない物だけの配列は上書きではない。 */
export function isEffectiveOverride(raw: unknown): raw is readonly unknown[] {
  return Array.isArray(raw) && (raw.length === 0 || parseChordList(raw).length > 0);
}

/**
 * 上書きを既定へ重ねる。
 * ⚠ **知らない id は捨てる**(古い保存が残っていても壊れない)。
 * ⚠ 読めない割当も捨てる ── 壊れた 1 個で全部の近道が死ぬのがいちばん困る。
 */
export function resolveBindings(overrides: Readonly<Record<string, unknown>>): KeymapBindings {
  const out: Record<string, readonly string[]> = {};
  for (const c of KEY_COMMANDS) {
    const raw = overrides[c.id];
    if (raw === undefined) {
      out[c.id] = c.defaults;
      continue;
    }
    if (!Array.isArray(raw)) {
      out[c.id] = c.defaults;
      continue;
    }
    const list = parseChordList(raw);
    // 🔑 1 件以上在るのに**1 件も読めない**(将来の版の修飾名など)は「割当なし」の意思表示ではない ──
    //    既定へ落とす(保存の生の値は呼び手が残す)。空配列だけが「割当なし」
    if (raw.length > 0 && list.length === 0) {
      out[c.id] = c.defaults;
      continue;
    }
    // ⚠ **空配列は「割当なし」として尊重する**(既定へ戻さない)──
    //    「この近道は要らない」という意思表示を勝手に取り消さない
    out[c.id] = list;
  }
  return out;
}

/** 読み込んだ割当のうち、使えない 1 件。 */
export interface UnusableBinding {
  readonly commandId: string;
  readonly chord: string;
  readonly problem: BindingProblem;
}

/** 前の版の既定(いまの既定ではない)。`resolveUsableBindings` が読み替える。 */
const RETIRED_DEFAULTS: readonly (readonly [string, string])[] = [['focus-search', 'Mod+F']];

/**
 * 新しい版で足した既定(#1163 依頼 163)。**この既定だけ**が、前の版で user が別のコマンドへ割り当てていた同じ鍵に負ける。
 * ⚠ 全部の既定を譲らせない ── 「前のコマンドが後のコマンドの既定を先に取らない」(`keymap-sweep-1087`)の取り決めは今までどおり。
 */
const ADDED_DEFAULTS: readonly (readonly [string, string])[] = [
  ['focus-search', 'Mod+Shift+F'],
  ['find-in-note', 'Mod+F'],
];

/**
 * 🔴 **保存や設定ファイルから来た割当にも、割り当てるときと同じ検査を通す**(#1087)。
 * ⚠ 直す前は `resolveBindings` が書式だけを見ていたので、素の `B` で全域の操作が動く /
 *   `Ctrl+R` を奪う / 同じ鍵の 2 件目が黙って死ぬ、が通った(割り当てる口は `validateBinding` を通すが、
 *   保存と設定ファイルの口は通らなかった ── 片側にだけ門が在った形)。
 * 🔑 使えない物は**使わないだけ**で消さない(呼び手が保存に残す ── 後で直せる)。
 *   上書きを持たないコマンドの既定は検査しない。上書きの中にある**そのコマンド自身の既定**も信用する
 *   (「自分の既定を自分の検査が落とす」を作らない)。
 * 衝突は**先に処理した物が勝つ**(表の順)。まだ処理していない上書きの割当は、勝ち負けが決まるまで数えない。
 */

export function resolveUsableBindings(overrides: Readonly<Record<string, unknown>>): {
  readonly bindings: KeymapBindings;
  readonly unusable: readonly UnusableBinding[];
} {
  const resolved = resolveBindings(overrides);
  /**
   * 🔴 **前の版の既定は、いまの既定へ読み替える**(#1163 依頼 163)。`focus-search` の既定は `Mod+F` だったが、`Mod+F` は
   * 「このノートの中を探す」(`find-in-note`)の既定になった。前の版で `focus-search` に自分の割当(`Mod+F` + `Alt+9` など)を
   * 保存していた人の `Mod+F` は、「使えない割当」に落とさず、`focus-search` の新しい既定(`Mod+Shift+F`)に読み替える。
   */
  const all: Record<string, readonly string[]> = { ...resolved };
  for (const [id, old] of RETIRED_DEFAULTS) {
    const c = findCommand(id);
    if (c === null || !isEffectiveOverride(overrides[id])) continue;
    const list = resolved[id] ?? [];
    if (!list.some((x) => sameChord(x, old))) continue;
    const next: string[] = [];
    for (const x of list) {
      for (const y of sameChord(x, old) ? c.defaults : [x]) if (!next.some((n) => sameChord(n, y))) next.push(y);
    }
    all[id] = next;
  }
  /**
   * 🔴 **user が自分で割り当てた鍵は、新しい既定に勝つ**(#1163 依頼 163)。新しい版が既定を足したとき(`focus-search` = `Mod+Shift+F`)、
   * 前の版で別のコマンドへ同じ鍵を割り当てていた人の割当を「使えない」に落とさない ── 負けるのは**既定の側**。
   * (行き場は残る:`focus-search` は `Ctrl+F`〈ノートを開いていないとき〉・操作を探す・左の欄のクリックで届く)
   */
  const yielded = (y: KeyCommand, chord: string): boolean =>
    ADDED_DEFAULTS.some(([id, d]) => id === y.id && sameChord(d, chord)) &&
    KEY_COMMANDS.some(
      (x) =>
        x.id !== y.id &&
        isEffectiveOverride(overrides[x.id]) &&
        contextsOverlap(y.contexts, x.contexts) &&
        (all[x.id] ?? []).some((u) => sameChord(u, chord) && !x.defaults.some((d) => sameChord(d, u))),
    );
  const current: Record<string, readonly string[]> = {};
  for (const c of KEY_COMMANDS)
    current[c.id] = isEffectiveOverride(overrides[c.id]) ? [] : c.defaults.filter((d) => !yielded(c, d));
  const unusable: UnusableBinding[] = [];
  // 🔑 1 巡目:各コマンドの**自分の既定**を先に全部入れる。表の前のコマンドが、後ろのコマンドの既定を
  //    先に取ってしまう(= 後ろの既定が重複して黙って効かない)のを防ぐ
  for (const c of KEY_COMMANDS) {
    if (!isEffectiveOverride(overrides[c.id])) continue;
    current[c.id] = (all[c.id] ?? []).filter(
      (chord) => c.defaults.some((d) => sameChord(d, chord)) && !yielded(c, chord),
    );
  }
  // 2 巡目:残り(既定でない割当)を検査する。並びは保存の並びのまま
  for (const c of KEY_COMMANDS) {
    if (!isEffectiveOverride(overrides[c.id])) continue;
    const kept: string[] = [];
    for (const chord of all[c.id] ?? []) {
      const isOwnDefault = c.defaults.some((d) => sameChord(d, chord));
      // 譲った既定は、user が自分で外していない限り戻さない(2 巡目で入れ直さない)
      if (isOwnDefault && yielded(c, chord)) continue;
      const problem = isOwnDefault ? null : validateBinding(c.id, chord, current, true);
      if (problem === null) {
        kept.push(chord);
        // 通った割当は以降の検査から見えるようにする(自分の 2 件目どうしの重複も拾う)
        if (!(current[c.id] ?? []).includes(chord)) current[c.id] = [...(current[c.id] ?? []), chord];
      } else {
        unusable.push({ commandId: c.id, chord, problem });
      }
    }
    current[c.id] = kept;
  }
  return { bindings: current, unusable };
}

/**
 * 打鍵 → コマンド id。⚠ **文脈を必ず渡す**(呼び手の面が自分で名乗る)。
 * @returns 当たったコマンドの id。無ければ `null`。
 */
export function matchCommand(
  chord: Chord | null,
  context: KeyContext,
  bindings: KeymapBindings,
): string | null {
  if (chord === null) return null;
  return chordIndexOf(bindings, context).get(chordToString(chord)) ?? null;
}

/**
 * 🔴 **位置で保存された、自分で割り当てた記号のキーに当てる**(台帳 #1852、依頼 261 / 310 = A の互換)。
 * 呼ぶのは、刻印で読んだ和音(`chordOf`)が何にも当たらず、位置で読んだ和音(`positionChordOf`)が記号のキーで、
 * 刻印の和音と違うときだけ(= 日本語配列など)。**既定の割り当ては見ない**(既定は刻印で書いてある ──
 * 位置で当てると、刻印で読む前と同じ「画面の字と押すキーのずれ」が戻る)。
 * @returns 当たったコマンドの id。無ければ `null`。
 */
export function matchPositionCommand(
  position: Chord | null,
  printed: Chord | null,
  context: KeyContext,
  bindings: KeymapBindings,
): string | null {
  if (position === null || !SYMBOL_POSITION_KEYS.has(position.key)) return null;
  const want = chordToString(position);
  if (printed !== null && chordToString(printed) === want) return null;
  for (const c of KEY_COMMANDS) {
    if (!c.contexts.includes(context)) continue;
    for (const b of bindings[c.id] ?? c.defaults) {
      if (c.defaults.some((d) => sameChord(d, b))) continue;
      if (sameChord(b, want)) return c.id;
    }
  }
  return null;
}
/** 位置で保存されうる記号のキーの名前(`NAMED_CODES` のうち記号のもの)。 */
const SYMBOL_POSITION_KEYS: ReadonlySet<string> = new Set([
  'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Minus', 'Equal', 'Slash', 'Backquote',
]);

/**
 * 割当 × 面 → 「正規化した和音 → コマンド id」の索引(#1087)。
 * ⚠ 直す前は打鍵のたびに全コマンド(300 件超)の割当を `sameChord` で読み直していた(実測で
 *   打鍵ごとの JS の上位)。割当の object は変わるたびに作り直される(`KeymapStore` の `cache`)ので、
 *   **object ごとに**索引を憶える(WeakMap ── 古い割当と一緒に捨てられる)。
 * 🔑 同じ和音が 2 つに当たるときは、**表の先に在るほう**を返す(直す前の `for … return` と同じ)。
 */
const chordIndexes = new WeakMap<KeymapBindings, Map<KeyContext, Map<string, string>>>();

function chordIndexOf(bindings: KeymapBindings, context: KeyContext): Map<string, string> {
  let byContext = chordIndexes.get(bindings);
  if (byContext === undefined) {
    byContext = new Map();
    chordIndexes.set(bindings, byContext);
  }
  let index = byContext.get(context);
  if (index !== undefined) return index;
  index = new Map();
  for (const c of KEY_COMMANDS) {
    if (!c.contexts.includes(context)) continue;
    for (const b of bindings[c.id] ?? c.defaults) {
      const parsed = chordFromString(b);
      if (parsed === null) continue;
      const norm = chordToString(parsed);
      if (!index.has(norm)) index.set(norm, c.id);
    }
  }
  byContext.set(context, index);
  return index;
}
