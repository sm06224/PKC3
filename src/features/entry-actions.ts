/**
 * 🔴 **ノート 1 件に対してできること**(#426 段①)── **字の正本**。
 *
 * ## なぜ表に抜き出したか
 *
 * これらの操作は**情報ペイン**に在り、字は `inspector.ts` の中に**直書き**されていた。
 * ⚠ 右クリックのメニューにも同じ操作を出すので、**そこでもう一度書くと
 * 字の出どころが 2 つ**になる ── 次に文言を直した人は**片方だけ**直し、
 * 「情報ペインでは『書き出す』、右クリックでは『エクスポート』」が生まれる
 * (CLAUDE.md §7。この repo が何度も踏んでいる形)。
 *
 * 🔑 だから**字はここ 1 か所**。情報ペインも右クリックも、ここから引く。
 *
 * ## ⚠ 条件つきの物も、ここに在る(2026-08-29、#500 案 C)
 *
 * 起票時は「条件つきで畳む物は抜き出さない ── 畳む判定まで持ち込むことになる」と
 * 書いてあったが、**畳む判定は結局 2 か所に生えた**(情報ペインが `hidden` を
 * 付け外しし、右クリックには出ないまま)。⚠ その形の実害は #500 で実測した ──
 * `フォルダを書き出す` / `外部の画像を取り込む` / `書き戻す` の 3 つは
 * **右ペインが唯一の入口**で、見出し 10 個のノートでは帯が画面外へ落ち、
 * 右ペインを畳んだ user からは**画面ごと消える**。
 * 🔑 だから判定は `when` として**この表 1 か所**に持ち、
 * 情報ペインも右クリックもここから引く(§7)。
 *
 * ⚠ **pure module**。browser API を持たない。
 */

import {
  PLACE_LINE_WIDTH_THICK,
  PLACE_LINE_WIDTH_THIN,
  PLACE_SIZES,
  type PlaceArrow,
  type PlaceSize,
} from './markdown/place-color';
import { stepPlaceRotate } from './markdown/place-rotate';
import { TEXT_SCALES } from './text-scale';
import {
  PLACE_SHAPES,
  PLACE_SHAPE_LABELS,
  type PlaceShape,
} from './markdown/place-shape';
import { STACK_ARCHETYPE } from './flavor/stack-flavor';
import { canChangeKind } from './flavor/kind-change';
import { REPEAT_UNITS, REPEAT_WORDS, type RepeatUnit } from './schedule/repeat';
import { APP_OPEN_TARGETS, type AppOpenTarget } from './launcher/open-target';

/** 操作 1 つ。`action` は `data-pkc-action` の値と**同じ綴り**である。 */
export interface EntryAction {
  readonly action: string;
  readonly label: string;
  /**
   * 🔴 **出す条件**(#500 案 C)。⚠ 書いていないものは**いつでも出す**。
   *
   * ⚠ 条件つきの物を「常に出して、押したら失敗する」形にしない ──
   *   #399 ① で確かめてある:フォルダでないノートで `フォルダを書き出す` を押すと
   *   `folderSource` が投げて「書き出しに失敗しました」と出る。
   *   **押せるのに必ず失敗する**のは、出ない(畳んである)より悪い。
   * 🔑 判定に使う材料は **`entryMetas` と `linkedFiles` だけ**にする ──
   *   本文を読まないと決まらない条件をここへ入れると、右クリックした瞬間に
   *   worker を叩く経路がもう 1 本増える(§7)。
   */
  readonly when?:
    | 'folder'
    | 'linked'
    | 'stack'
    | 'bookmarkable'
    | 'bookmarked'
    | 'pinnable'
    | 'pinned'
    | 'labelled'
    | 'sync-selectable'
    | 'sync-selected'
    | 'ai-shareable'
    | 'ai-shared'
    | 'attachment'
    | 'kind-changeable'
    | 'transcript';
  /**
   * 🔴 **塊(見出し)の綴り**(#1029 段 C)。⚠ 書いていないものは**塊を持たない**
   *   (見出しの前後に置かれない ── `TASK_REPEAT_MENU_ACTION` のような単発の項目)。
   *
   * ## なぜ表に持たせるか
   *
   * ⚠ 直す前は**右の列(`inspector.ts`)にだけ**塊があり、`group('copy')` の形で
   *   **描く側に直書き**されていた。右クリック(`context-menu.ts`)には塊が無いので、
   *   名前を短くすると(「参照をコピー」→「参照」)右クリックでは**意味が読めなくなる**
   *   (短い名詞だけが並ぶ)。🔑 塊を**字の正本**へ持たせ、両方の面が同じ塊を使う ──
   *   右の列は塊の**区切り**(間)に、右クリックは塊の**見出しの行**(押せない字)に使う
   *   (§7「同じ値を複数の描画経路へ渡すものは、経路ごとに pin する」)。
   * ⚠ **並びは変えていない** ── `export-folder` だけ隣の `export-entry` と別塊
   *   (`this-folder`)にした。理由は `export-folder` の項を見よ。
   */
  readonly group?: string;
  /**
   * 🔴 **右クリックにだけ出す(右の列には出さない)**(#1038 台帳③ C1)。
   *
   * ⚠ 「編集」は本文の上のボタン(`detail.ts` の `start-edit`)が既に持っているので、
   *   右の列にもう 1 つ置くと**同じ操作が 2 か所**になる(P8 段⑧「編集はここだけ」)。
   * 🔑 `inspector.ts` は `entryBtn(action)` を**名指しで**呼ぶ(§7 の docstring)ので、
   *   この綴りを渡さなければ自動的に描かれない ── この flag は**その事実を検査に
   *   伝える印**である(検査は「塊を持つ物は全部描かれる」を全数で見ているため)。
   */
  readonly menuOnly?: boolean;
  /**
   * 🔴 **その項目だけに付ける属性**(#530 段④)── 同じ受け手(`place-color`)を、
   *   「塗りの色」と「枠の色」で 2 項目に分けるときの**違い**を運ぶ。
   * ⚠ 右クリックの器(`context-menu.ts` の `attrs`)がそのまま写す。受け手が読む名前は
   *   `PLACE_STYLE_KEYS_ATTR` / `PLACE_STYLE_WIDTH_ATTR` の 1 本(綴りを写して増やさない)。
   */
  readonly attrs?: Readonly<Record<string, string>>;
  /**
   * 🔴 **いま選ばれている物**(#530 矢じり)── 「矢じりなし / 終わりに矢じりを付ける / 両端に矢じりを付ける」のように
   *   **同じ事柄の選択肢**を並べるとき、いまの物に ✓ を付ける(押しても何も変わらない口を、
   *   「出さない」のではなく「いまここ」と見せる ── 3 つ並んでいるから比べられる)。
   * ⚠ 空(`undefined`)なら**付けない**(選択肢ではない項目の属性を数える検査を汚さない)。
   */
  readonly checked?: boolean;
}

/**
 * 🔴 **色・太さの項目が運ぶ属性の名前**(#530 段④)。⚠ 項目を組む側(ここ)と読む側
 *   (`binder.ts`)が**同じ字**を使う ── 片方だけ変えると、押しても何も書かれない(無言の dead click)。
 * - `…keys` は書く札の名前(空白区切り。`fill` / `stroke`)
 * - `…width` は書く太さ(整数。空なら**標準へ戻す** = 札を消す)
 */
export const PLACE_STYLE_KEYS_ATTR = 'data-pkc-style-keys';
export const PLACE_STYLE_WIDTH_ATTR = 'data-pkc-style-width';
/** 🔴 矢じり(#530)── 項目が運ぶ値(`none` / `end` / `both`)。`none` は札を消す。 */
export const PLACE_STYLE_ARROW_ATTR = 'data-pkc-style-arrow';
/** 🔴 付箋の文字の大きさ(#530 段⑤a)── 項目が運ぶ値(`small` / `standard` / `large` / `xlarge`)。`standard` は札を消す。 */
export const PLACE_STYLE_SIZE_ATTR = 'data-pkc-style-size';
/** 🔴 付箋の回転(#530 段⑤d)── 項目が運ぶ値は**押した結果の角度**(度、0〜359。`0` は札を消す)。 */
export const PLACE_STYLE_ROTATE_ATTR = 'data-pkc-style-rotate';

/**
 * 付箋の文字の大きさの選択肢の字。⚠ 段の字(小 / 標準 / 大 / 特大)は**設定の「文字の大きさ」と同じ表**
 * (`text-scale.ts`)から引く(綴りを写して増やさない ── 設定の字を直したらここも動く)。
 */
export const PLACE_SIZE_LABELS: Readonly<Record<PlaceSize, string>> = Object.fromEntries(
  TEXT_SCALES.map((t) => [t.id, `文字の大きさ: ${t.label}`]),
) as Record<PlaceSize, string>;

/** 付箋の回転の字(右クリック)。⚠ 字の正本はここ 1 本 ── マニュアルもこの字で書く。 */
export const PLACE_ROTATE_RIGHT_LABEL = '右に回す';
export const PLACE_ROTATE_LEFT_LABEL = '左に回す';
export const PLACE_ROTATE_CLEAR_LABEL = '回転を解く';

/** 矢じりの選択肢の字(右クリックの並び)。⚠ 字の正本はここ 1 本 ── マニュアルもこの字で書く。 */
export const PLACE_ARROW_LABELS: Readonly<Record<PlaceArrow, string>> = {
  none: '矢じりなし',
  end: '終わりに矢じりを付ける',
  both: '両端に矢じりを付ける',
};


/**
 * 条件を見るのに要る材料。⚠ **本文は要らない**(上の `when` の docstring)。
 */
export interface EntryMenuContext {
  /** ノートの種類。⚠ 分からないときは `null`(条件つきの物は出さない側に倒す)。 */
  readonly archetype: string | null;
  /** 開いた元ファイルの名前。⚠ 開いていなければ `null`。 */
  readonly linkedFile: string | null;
  /**
   * 🔴 **ブックマークに入っているか**(#1377)。⚠ **省く = この面では出さない**
   *   (`undefined`)── ブックマークが見えるのは 2 ペインだけなので、帯の無い面で
   *   入れても「入れたのに見えない」になる。2 ペインの行のメニューだけが渡す。
   */
  readonly bookmarked?: boolean;
  /**
   * 🔴 **ピン留めしているか**(#1377)。⚠ **省く = 出さない**(`undefined`)── 固定エリアは左の列にあるので、
   *   左の列の行のメニューだけが渡す(2 ペインの行・編集中の行は渡さない)。
   */
  readonly pinned?: boolean;
  /** 🔴 **色ラベルが付いているか**(#1982 段 4)。`true` のときだけ「色ラベルを外す」を出す(`undefined` = 出さない)。 */
  readonly labelled?: boolean;
  /**
   * 🔴 **選択同期で直接指定しているか**(#2066 段 5-B)。⚠ **省く = 出さない**(`undefined`)── 同期が入 かつ
   *   「選んだエントリだけ同期」のとき、user 領域のノートの行のメニューだけが渡す(同期が切・コレクション全体・system 領域は渡さない)。
   */
  readonly syncDirect?: boolean;
  /**
   * 🔴 **AI ピア連携に含めているか**(#2160 段 2)。⚠ **省く = 出さない**(`undefined`)── AI ピア連携が入 かつ
   *   「選んだフォルダ・ノートだけ」のとき、user 領域のノートの行のメニューだけが渡す(判定は `aiShareMenuCtx`)。
   */
  readonly aiShare?: boolean;
  /**
   * 🔴 **時刻つきの行(文字起こし)が在るか**(#1447)。⚠ 本文を読むのは呼び側で、**開いているノートのときだけ**渡す
   *   (別の行の本文は右クリックのためだけに読まない)。省く = 出さない。
   */
  readonly transcript?: boolean;
}

/**
 * ⚠ **`when` の値ごとに 1 本ずつ書く**(三項演算子で 2 分しない)── 値が増えたとき、
 * `else` に落ちて**別の条件として静かに評価される**のを型で止めるため。
 */
const WHEN: Readonly<
  Record<NonNullable<EntryAction['when']>, (ctx: EntryMenuContext) => boolean>
> = {
  folder: (ctx) => ctx.archetype === 'folder',
  linked: (ctx) => ctx.linkedFile !== null,
  // 🔴 添付のノートだけ(添付のリンクは添付が無いと作れない ── 2026-10-11)
  attachment: (ctx) => ctx.archetype === 'attachment',
  // 🔴 保存したスタック(#633 段③)── 綴りは flavor の 1 か所から引く
  stack: (ctx) => ctx.archetype === STACK_ARCHETYPE,
  // 🔴 入れる / 外すは**対**(#1377)── どちらか一方だけが出る。`undefined` はどちらも出さない
  bookmarkable: (ctx) => ctx.bookmarked === false,
  bookmarked: (ctx) => ctx.bookmarked === true,
  // 🔴 ピン留めも**対**(#1377)── どちらか一方だけが出る。`undefined` はどちらも出さない
  pinnable: (ctx) => ctx.pinned === false,
  pinned: (ctx) => ctx.pinned === true,
  labelled: (ctx) => ctx.labelled === true,
  // 🔴 選択同期も**対**(#2066 段 5-B)── どちらか一方だけが出る。`undefined` はどちらも出さない
  'sync-selectable': (ctx) => ctx.syncDirect === false,
  'sync-selected': (ctx) => ctx.syncDirect === true,
  // 🔴 AI ピア連携の共有範囲も**対**(#2160 段 2)── どちらか一方だけが出る。`undefined` はどちらも出さない
  'ai-shareable': (ctx) => ctx.aiShare === false,
  'ai-shared': (ctx) => ctx.aiShare === true,
  // 🔴 種類を変えられるのはノートとログだけ(台帳 #1852 I2 / 依頼 157)── 判定は `canChangeKind` 1 本
  'kind-changeable': (ctx) => canChangeKind(ctx.archetype),
  // 🔴 字幕ファイル(#1447)── 時刻つきの行があるノートだけ。`undefined`(本文を知らない)は出さない
  transcript: (ctx) => ctx.transcript === true,
};

/**
 * 🔴 **この 1 件に、いま出せる物だけを返す**(#500 案 C)。
 *
 * ⚠ 並びは `ENTRY_MENU_ACTIONS` のまま ── 条件で消えるのは**行だけ**で、
 *   残った物の順番は動かない(業務画面の作法「同じものが常に同じ場所にある」)。
 */
export function entryMenuActions(
  ctx: EntryMenuContext,
): readonly (EntryAction & { readonly hint: string })[] {
  return ENTRY_MENU_ACTIONS.filter((a) => a.when === undefined || WHEN[a.when](ctx)).map((a) => ({
    ...a,
    /**
     * 🔴 **説明も一緒に配る**(#587 改善 C-1)── 呼び側に引かせない。
     *
     * ⚠ 引かせる形(`ENTRY_ACTION_HINTS[a.action]`)にすると、**引き忘れても
     *   何も落ちない**(説明が空のまま出るだけ)── まさにそれが直す前の姿である。
     */
    hint: entryActionHint(a.action, ctx),
  }));
}

/**
 * 🔴 **本文が届くまで「編集」を押せなくする**(#1038 台帳③ C1)。
 *
 * ⚠ 判定の材料(`openBody` が届いているか)は adapter 層(state)の値なので、
 *   ここでは**結果(`bodyReady`)だけ**を受け取る ── features 層は browser API も
 *   state も持たない(§0)。上のボタン(`detail.ts` の `disabled = !bodyReady`)と
 *   **同じ条件**にする ── 別の条件を作ると、片方だけ押せて片方は押せない日が来る。
 * ⚠ **押せないボタンを黙って出さない**(§7)── 説明欄の字も「読み込み中」に変える
 *   (乗せても Tab で選んでも、なぜ押せないかが読める)。
 */
export function withEditReady<T extends { readonly action: string; readonly hint: string }>(
  items: readonly T[],
  bodyReady: boolean,
): readonly (T & { readonly disabled?: boolean })[] {
  if (bodyReady) return items;
  return items.map((a) =>
    a.action === 'start-edit' ? { ...a, disabled: true, hint: '本文を読み込んでいます…' } : a,
  );
}

/**
 * 🔴 **書いている最中の行の右クリック ── いつもと同じ項目を並べ、使えない物は灰色にして理由を出す**
 * (#690 ④ A′、user 裁定 2026-09-04 / 台帳 #1852 束 U1 残り・依頼 79-2 B、Gemini 回答 = 推薦どおり)。
 *
 * ## 物語
 *
 * 本文を書いている途中で、一覧の別のノートを**参照したく**なる。ところが編集中は
 * 行を右クリックしても「編集を保存するか、編集をやめてからノートを開いてください」と断られ、
 * 右の情報のボタンも全部 `disabled` ── **下書きを閉じるか、諦めるか**しか無かった。
 * ⚠ 付箋(`open-note-window`)は**中央を動かさずに脇へ出す**ものなので、
 *   下書きを壊す理由が 1 つも無い。断る側の理屈が当たらない唯一の操作である。
 *
 * ## 🔴 79-2: 消えた理由が画面のどこにも出ていなかった
 *
 * 直す前は項目が「別のウィンドウで開く」の 1 つだけで、コピー・書き出し・ゴミ箱が消えた理由は
 * マニュアルにしか書いてなかった。「同じ物が常に同じ場所にある」(業務画面)ので、**いつもと同じ項目を並べ**、
 * 使えない物は灰色にして、説明に理由(「<前置き>使えます」)を出す。
 *
 * 🔑 押せるのは `open-note-window` だけ ── 他の項目(消す / 書き出す / 印を付ける)は
 *   `selectEntryOrExplain` が行を選ぶことを前提にしており、編集中は選べない。
 * ⚠ 字も説明も `ENTRY_MENU_ACTIONS` / `ENTRY_ACTION_HINTS` から**引く**
 *   (ここに書き写さない ── 片方だけ直る日を作らない。§7)。並びも `entryMenuActions` のまま。
 * @param ctx 押した行のノートの種類など(条件つきの項目の出し分け。省くと条件つきは出さない側)
 */
export function editingRowMenuActions(
  /**
   * 断りの前置き(「編集を保存するか、編集をやめてから」)。⚠ **呼ぶ側が `phaseBlockReason('editing')` から渡す** ──
   * 前置きの出どころは 1 か所(`app-state.ts`)で、features 層はそこを読めない(層の向き)。ここに書き写さない(§7)。
   */
  blockedReason: string,
  ctx: EntryMenuContext = { archetype: null, linkedFile: null },
): readonly (EntryAction & { readonly hint: string; readonly disabled?: boolean })[] {
  return entryMenuActions(ctx).map((a) =>
    a.action === 'open-note-window' ? a : { ...a, disabled: true, hint: `${blockedReason}使えます` },
  );
}

/**
 * 🔴 **右クリックで出す順**。
 *
 * ⚠ **消す物をいちばん下**に置く ── 上から順に押していく人が、
 *   勢いで `削除` に当たらないため(危ない物を端に置くのは業務画面の作法)。
 * ⚠ 情報ペインの並びとは**別である** ── あちらは書き出し系がまとまっており、
 *   ここは「よく使う順」。🔑 **並びが違ってよい**のは、字が同じだからである。
 */
export const ENTRY_MENU_ACTIONS: readonly EntryAction[] = [
  /**
   * 🔴 **名前は動詞つきのまま残す**(#1029 段 C。**1 稿目を実測で覆した**)。
   *
   * ⚠ 1 稿目は「参照をコピー」→「参照」のように**動詞を落として名詞 1 語**にし、
   *   動詞は**塊の見出し**(「写す」)に言わせる形だった。⚠ 設計 doc §4.0 は
   *   その条件を**実測で決める**と書いてある ──「見出しは横を食うので、
   *   **折り返しが 2 段以上増えるなら見出しをやめて名前を作り直す**」。
   * 🔴 **実測したら、増えた**(2026-09-21、実ブラウザ・8 幅・同じ頁で A/B):
   *   ノートは 1152〜1440px で **+2 段**、1600px で **+4 段**、1728px で **+3 段**。
   *   フォルダも 1600px で **+4 段**。右の列は `minmax(220px, 15vw)` で
   *   **画面を広げてもほとんど広がらない**ので、見出しのぶん塊が
   *   **他の塊と同じ行に相乗りできなくなる**のが原因である。
   * 🔑 だから**見出しを出さず、名前は動詞を持ったまま**にした ── 塊は
   *   {@link EntryAction.group} として残り、右の列では**間**(段 B)として効く。
   */
  { action: 'copy-entry-ref', label: '参照をコピー', group: 'copy' },
  /**
   * 🔴 **外から開けるリンク**(2026-10-11、利用者の報告「ノートやアセットに対するパーマネントリンク発行が
   *   移植忘れ」)。⚠ 上の「参照をコピー」とは**別の物** ── あちらは別のノートの本文に貼って飛ぶ(`entry:`)、
   *   こちらはブラウザやメールに貼ると、この PKC のこのノートが開く(`#pkc?container=…&entry=…`)。
   * 🔑 PKC2 は「Copy link」を主導線にしていた。字は「リンク」(用語集 `STANDARD_TERMS`)── 説明で参照との違いを言う。
   */
  { action: 'copy-entry-link', label: 'リンクをコピー', group: 'copy' },
  /**
   * 🔴 **添付そのもののリンク**(`…&asset=<key>`)── 添付のノートを右クリックしたときだけ。
   * ⚠ 右の列には置かない(`menuOnly`)── 添付の詳細に同じ字のボタンが在る(`detail.ts`)。
   *   開くと、その添付を持つノートが出る。
   */
  { action: 'copy-asset-link', label: '添付のリンクをコピー', group: 'copy', when: 'attachment', menuOnly: true },
  { action: 'copy-plain-markdown', label: '素の Markdown をコピー', group: 'copy' },
  /**
   * 🔴 **付箋のように何枚でも開ける**(#685 段②、user 裁定 2026-09-04)。
   *
   * > 「**スマホ用の幅狭画面はPCでも活躍してます!/ 画面の隅に表示したメモ追記を
   * > 使ってどんどんスクラップできてます / 付箋的に使えるのもいいですね /
   * > マルチで付箋開けるといいかもね**」(利用者の感想 2026-09-04)
   *
   * ⚠ **先頭ではなく、写す 2 つの後に置く**(user 裁定 2026-09-04、動線レビュー 案 D-2
   *   → #690 I2)── 1 稿目は先頭に入れたので、**毎日使っている全項目が 1 つ下へ
   *   ずれた**。2 稿目は 2 番目に入れたので、**「参照をコピー」と「素の Markdown」
   *   (どちらも clipboard へ写す)の間に割り込んでいた**。新しい操作のために
   *   既存の並びを動かさない ── 写す 2 つを隣に戻し、その次に置く。
   * 🔑 字は「別の**ウィンドウ**で開く」(#690 I1)── お知らせ・マニュアル・止めたときの
   *   字(「すでに別のウィンドウで開いています」)が全部「ウィンドウ」なので揃える。
   *
   */
  { action: 'open-note-window', label: '別のウィンドウで開く', group: 'open' },
  /**
   * 🔴 **新しいタブで開く**(#1982 段 5-4。裁定 6.1-2)── 通常のクリックは「いまのタブの差し替え」なので、
   *   タブを増やす道を右クリックにも置く(Ctrl+クリック・中クリックは `binder.ts`)。
   * ⚠ 右の列には置かない(`menuOnly`)── 行を押して開く操作で、開いているノートの操作ではない。
   * ⚠ 並びは「別のウィンドウで開く」の**後ろ**(既存の項目の位置を動かさない)。
   */
  { action: 'open-note-new-tab', label: '新しいタブで開く', group: 'open', menuOnly: true },
  /**
   * 🔴 **保存したスタックを、いまのスタックの上に積む**(#633 段③。user 裁定 2026-08-30)。
   * ⚠ スタックの入れ物にだけ出す(`when: 'stack'`)── 他のノートで押しても積む物が無い。
   * ⚠ 開いただけでは横の枠は変わらない(設計 doc §2-8)── 押した瞬間に積まれる。
   */
  { action: 'stack-load', label: 'スタックを追加する', group: 'open', when: 'stack' },
  /**
   * 🔴 **`バックアップ(このノート)`**(2026-09-21、#1017 段④b)。
   * ⚠ 直す前の字は「書き出す」で、説明を読まないと何が起きるか分からなかった
   *   (`ui-total-design-2026-09.md` §6.2「見出し = 型の名前、ボタン = 動詞だけ」
   *   ── ここは見出しから切り離して読める場所なので対象を付ける)。
   * 🔑 file 名は `.pkc3-notes.zip`(#1017 段④b の二重拡張子)。
   * ⚠ **`export-folder` とは同じ塊に置かない**(すぐ下を見よ)。
   */
  { action: 'export-entry', label: 'このノートをバックアップ', group: 'export' },
  /**
   * 🔴 **相手に渡せる 1 枚**(#491。user 報告 2026-08-27
   *   「右クリックで気づきましたが、**書き出しに閲覧配布用HTMLがないのは残念**ですね」)。
   *
   * ⚠ 隣の `バックアップ(このノート)` と**別の物**である ── あちらは取り込み直せる
   *   `.pkc3-notes.zip`(PKC3 を持っている人にしか開けない)、こちらは
   *   **ブラウザで開くだけで読める片道の HTML** である。
   * 🔑 **字は設定画面の同名ボタンと揃えた**(`commands.ts` の `export-html`)──
   *   あちらは全部、こちらは 1 件。**同じ形の物に 2 つの呼び名を作らない**。
   */
  { action: 'export-entry-html', label: '閲覧用 HTML で書き出す', group: 'export' },
  /**
   * 🔴 **フォルダのときだけ出す**(#399 ① / #500 案 C)。
   *
   * 🔴 **`バックアップ(このフォルダ)`**(2026-09-21、#1017 段④b。上と同じ理由)。
   * ⚠ 隣の `export-entry`(バックアップ(このノート))と**同じ形の物**(`.pkc3-notes.zip`)なので
   *   真横に置く ── 違うのは「中に入っているものごと」入る点だけである。
   * 🔑 **右クリックはフォルダにとって自然な手**である ── フォルダは
   *   サイドバーとファイラの**行**として現れるので、そこで押せるようになると
   *   右ペインまで目を移さずに済む。
   *
   * 🔴 **`export-entry` とは別の塊にする**(#1029 段 C、実装を読んで確かめた)。
   * ⚠ `export-entry` は `when` を持たない ── **フォルダを選んでいてもいつも出る**。
   *   つまりフォルダを選んだ画面には、**バックアップが 2 つ同時に**出る
   *   (いまは括弧の中「(このノート)」「(このフォルダ)」だけが違う)。
   * 🔑 塊を分けておくと、右の列では**この 2 つの間に間が空く** ── 「隣どうしだが
   *   別の物」が、字を読まなくても見える。⚠ 名前を短くする案(どちらも
   *   「バックアップ」)は **2026-09-21 の実測で取り下げた**(見出しが出せないため
   *   ── 上の {@link ENTRY_MENU_ACTIONS} 冒頭)。
   */
  { action: 'export-folder', label: 'このフォルダをバックアップ', group: 'this-folder', when: 'folder' },
  /**
   * 🔴 **このフォルダを配布パッケージで書き出す**(#2098 後半)── 中のノートと添付・HTML のツールを 1 つの zip にまとめる。
   * ⚠ バックアップの真横に置く(同じ「このフォルダごと」の塊)。違いは説明で言う(取り込み直せない・展開して開く)。
   */
  { action: 'export-folder-site', label: 'このフォルダを配布パッケージで書き出す', group: 'this-folder', when: 'folder' },
  /**
   * 🔴 **右ペインが唯一の入口だった 3 つ**(#500。2026-08-29 に**実測で確定**)。
   *
   * ⚠ この 3 つを画面に出す所は**右ペインの帯 1 か所だけ**だった。ところが実測すると:
   *
   *   | ノート | 右ペインをスクロールしないと見えない量 | PDF は押せるか |
   *   |---|---|---|
   *   | 空に近い(既存 smoke の fixture) | 0px | ✅ |
   *   | 見出し **10** | **100px** | 🔴 **押せない** |
   *   | 見出し **20** + タグ | **360px** | 🔴 **押せない** |
   *
   *   境目は**見出し 5〜10 の間** ── ごく普通のノートで届かなくなる。
   *   ⚠ さらに右ペインは**畳める**(#497)ので、畳んだ user からは**画面ごと消える**。
   * 🔑 **右ペインの見え方は 1px も変えずに直せる** ── ここに 3 行足せば
   *   **2 本目の道**ができる(帯を下端へ貼ると、帯の高さ 135px が
   *   ペイン 533px の 4 分の 1 を常に食う ── そちらは #501 の整理と一緒に判断する)。
   * ⚠ 並びは「よく使う順」なので、**渡す物の隣**に置く(履歴と削除より上)。
   */
  { action: 'export-entry-docx', label: 'Word で書き出す', group: 'export' },
  { action: 'export-entry-pptx', label: 'PowerPoint で書き出す', group: 'export' },
  { action: 'export-entry-pdf', label: 'PDF で書き出す', group: 'export' },
  /**
   * 🔴 **本文そのままの 1 つの .md**(#1440)。
   *
   * 🔴 **右の列にも並べる**(2026-10-11、利用者の報告「マークダウンで書き出す機能が右クリックにしかいない」)。
   *   1 稿目は「押す頻度が低い」と見て右クリックと「操作を探す」だけにしていたが、**測った値ではなかった**
   *   ── 見つけられない利用者が出た。`inspector.ts` の PDF の直後に置く。
   * ⚠ コレクションの `Markdown で書き出す`(zip・添付ごと)とは**別の物** ── あちらは全部、こちらは
   *   この 1 件の本文だけ(添付は入らない)。🔑 字は同じ形(`〜で書き出す`)に揃えた。
   * ⚠ 種類で絞らない(`when` なし)── 隣の閲覧用 HTML / Word と同じ。全部のノートの本文は Markdown である。
   */
  { action: 'export-entry-markdown', label: 'Markdown で書き出す', group: 'export' },
  /**
   * 🔴 **メールに貼れる下書き**(#1459 段②「コピペしてすぐ送れるメール下書き」)。
   *
   * 本文を、`##` や `**` や `|---|` の記号が混ざらない読める字にして、件名つきでクリップボードへ入れる。
   * 別のノートの章の参照(`![](entry:…#h/…)`)は中身に展開し、`{{vars.…}}` と入力欄の値は差し込んだ字で出る。
   * ⚠ 書き出し(file)ではなく**コピー**なので、同じ「書き出す」の群れに置くが字は「コピー」と言う
   *   (押しても file は落ちない ── 他の 6 つと取り違えない)。
   * ⚠ 種類で絞らない(`when` なし)── 全部のノートの本文は Markdown である。
   */
  { action: 'copy-entry-mail', label: 'メール下書きをコピー', group: 'export' },
  /**
   * 🔴 **印刷イメージを画像にする 2 つ**(#2132)。紙と同じ見た目(白い紙・明るい配色・紙の幅と余白)の PNG を作る。
   * ⚠ コピーは file を落とさずクリップボードへ入れる(入れられない環境だけ PNG を保存して、そう言う)。
   * ⚠ 種類で絞らない(`when` なし)── 全部のノートの本文は Markdown である。フォルダは押せない(下の `FOLDER_EXPORT_BLOCKED_ACTIONS`)。
   * 🔑 PDF の隣の「渡す形」の群れに置く ── PDF と同じ用意(折りたたみを開く・図を明るい配色で描く)を通る。
   */
  { action: 'copy-entry-image', label: '画像としてコピー', group: 'export' },
  { action: 'export-entry-png', label: 'PNG 画像で書き出す', group: 'export' },
  /**
   * 🔴 **文字起こしを字幕ファイル(.srt)で書き出す**(#1447 の残り「常設のボタンにするか」)。
   *
   * 「文字にする」が足した `0:15 こんにちは` の行を、時刻つきの字幕にして保存する(動画の字幕・AI への議事録の入力)。
   * ⚠ **時刻つきの行があるノートのときだけ**出す(`when: 'transcript'`)。右の列は `inspector.ts` の `render` が `hidden` を付け外し、
   *   右クリックは**開いているノート**の行だけ(別の行の本文は右クリックのために読まない)。押しても必ず断られる物を常設しない。
   * 🔑 「操作を探す」の `export-transcript-srt` と同じ字幕の組み立て(`srtFromTranscript`)── 口だけが違う。
   */
  { action: 'export-entry-srt', label: '字幕ファイル(.srt)で書き出す', group: 'export', when: 'transcript' },
  /**
   * 🔴 **開いた元ファイルが在るときだけ出す**(#500 案 C)。
   *
   * ⚠ これは**上書き**である ── 上の書き出し 5 つと違って新しい file を作らない。
   *   だから渡す物の群れの**外**、履歴のすぐ上に置く。
   * 🔑 **行き先(ファイル名)はメニューの説明にも入る**({@link entryActionHint})──
   *   押す前に「どのファイルを上書きするか」が読める。
   *   ⚠ 2026-08-29 まではここに「読めるのは右ペインだけ」と書いてあったが、
   *   説明を配るようにした時点で嘘になった(#587 C-1)。
   *   🔑 それでよい:この口が要るのは「file を開いて直して戻す」最中の user で、
   *   その人は**自分が何を開いたか知っている**。
   */
  /**
   * 🔴 **塊は `export`(#1029 段 C。実装を読んで確かめた)**。
   * ⚠ 設計 doc の全数調査(§4.1)は「取り込む」に分類していたが、`adopt-external-images`
   *   (取り込む唯一のもう 1 件)は**本文の右クリックにしか無く**、隣に並ぶ機会が無い ──
   *   分けると **1 件だけの塊**が右の列に新設され、それだけが `hidden` で消える瞬間、
   *   周りの間だけが余る(空の塊は「何も無い所に間が空く」を作る ── §1 の no-op と同型)。
   *   🔑 いまの並び(書き出す 5 つのすぐ下)のまま `export` に残し、
   *   **見た目を 1px も変えない**ほうを選ぶ。
   */
  { action: 'write-back-file', label: '元ファイルへ書き戻す', group: 'export', when: 'linked' },
  /**
   * 🔴 **「このノート」のまとまりの先頭に「編集」**(#1038 台帳③ C1、
   *   user 裁定 2026-09-25 設問 1 = C)。
   *
   * ⚠ **字と受け手は本文の上のボタンと同じ**(`start-edit`。`detail.ts:1101`)──
   *   右クリックだけの別の名前を作らない(§7)。⚠ 右の列には出さない
   *   ({@link EntryAction.menuOnly})── 本文の上のボタンが既に持っている。
   * 🔑 位置は 2026-09-04 の裁定(毎日使う項目 = 写す・開く・書き出す を下へ
   *   ずらさない)を守れる場所 ── その裁定より後ろの、この塊の先頭。
   */
  { action: 'start-edit', label: 'ノートを編集する', group: 'this-one', menuOnly: true },
  { action: 'show-history', label: '履歴を開く', group: 'this-one' },
  /**
   * 🔴 **左の列の行から、整理ができる 3 つ**(#215。user 裁定 2026-09-04「全部推薦で」)。
   *
   * ## 直す前に無かったもの
   *
   * フォルダの整理は**帯**(居場所の `<select>` / 上へ・下へ)と D&D に在ったが、
   * **行を右クリックしても**フォルダにできることは「フォルダを書き出す」の 1 件だけだった。
   * 改名は 2 ペインの `F2` にしか無く、**左の列には口が 1 つも無かった**。
   *
   * ⚠ **既存の並びは動かさない**(user 裁定 2026-09-04、#690 I2 ── 新しい操作のために
   *   毎日使う項目を 1 つ下へずらさない)。だから**履歴の下・削除の上**に足す。
   *   削除は `TRAILING_ACTIONS` が常に末尾へ回す。
   * 🔑 受け手は既存の実体を呼ぶ ── 改名は `RENAME_ENTRY_TITLE`、移すは D&D と同じ
   *   `moveEntries`、作るは `create-entry` と同じ経路(規則を 2 本にしない。§7)。
   * ⚠ 「移す…」は**印が複数あれば印の全部**を動かす(D&D と同じ)── 題名にその件数が出る。
   */
  /**
   */
  { action: 'rename-entry-begin', label: '名前を変える', group: 'this-one' },
  { action: 'move-to-folder', label: 'フォルダへ移す…', group: 'this-one' },
  /**
   * 🔴 **複製する**(#1163 依頼 169。user 回答 = 要る)── 同じフォルダに「元の題名 (コピー)」を作る。
   * ⚠ 置き場は「フォルダへ移す…」の下・削除の上(既存の並びを動かさない)。受け手は 2 ペインのコピーと同じ実体。
   */
  { action: 'duplicate-entry', label: 'ノートを複製する', group: 'this-one' },
  /**
   * 🔴 **種類を変える**(台帳 #1852 I2 / 依頼 157。Gemini 回答 = 推薦 ②)。ノート ⇄ ログだけ(`when: 'kind-changeable'`)。
   * 本文は変わらず、見せ方と追記のしかただけが変わる ── 戻すにはもう一度押す。
   * ⚠ 置き場は「フォルダへ移す…」の下・削除の上(既存の並びを動かさない)。
   */
  { action: 'change-entry-kind', label: '種類を変える…', group: 'this-one', when: 'kind-changeable' },
  { action: 'create-in-folder', label: '中にノートを作る', group: 'this-one', when: 'folder' },
  /**
   * 🔴 **ノートをブックマークに入れる / 外す**(#1377。Gemini 裁定を user 委任で採用 =
   *   #1163 のコメント。「ピン留め」という新機能は作らず、既に在るブックマークへノートを入れる)。
   *
   * ⚠ **対で置く**(置けるなら外せる)── 入っていれば「外す」だけ、入っていなければ「入れる」だけが出る。
   * ⚠ **右クリックだけ・2 ペインの行だけ**(`menuOnly` + ctx の `bookmarked` を渡した面) ──
   *   帯は 2 ペインにしか無いので、帯の無い面に出すと入れたのに見えない。右の列にも置かない。
   * 🔑 置き場は削除の上(`TRAILING_ACTIONS` が削除を常に末尾へ回す)── 既存の並びを動かさない。
   */
  { action: 'bookmark-note-add', label: 'ブックマークに入れる', group: 'this-one', when: 'bookmarkable', menuOnly: true },
  { action: 'bookmark-note-remove', label: 'ブックマークから外す', group: 'this-one', when: 'bookmarked', menuOnly: true },
  /**
   * 🔴 **ノートをピン留めする / 外す**(#1377。「既存のブックマークとは別に、一覧の最上段に常時固定する専用エリア」)。
   *
   * ⚠ **対で置く**(置けるなら外せる)── ピン留め済みなら「外す」だけ、まだなら「ピン留めする」だけが出る。
   *   エリアの各行の「外す」も同じ受け手(`unpin-note`)。
   * ⚠ **右クリックだけ・左の列の行だけ**(`menuOnly` + ctx の `pinned` を渡した面)。
   */
  { action: 'pin-note', label: 'ピン留めする', group: 'this-one', when: 'pinnable', menuOnly: true },
  { action: 'unpin-note', label: 'ピン留めを外す', group: 'this-one', when: 'pinned', menuOnly: true },
  /**
   * 🔴 **ノートに色ラベルを付ける / 外す**(#1982 段 4)。8 色から 1 つ ── 左の列の行の左端に線が出て、一覧を色で絞れる。
   *
   * ⚠ **対で置く**(置けるなら外せる)── 「付ける…」は常に出し(右の列の「その他 ▾」にも出る)、押すと色の一覧が開く。
   *   一覧の最後の「色ラベルを外す」と、付いているときだけ右クリックに出る「色ラベルを外す」が外す口。
   */
  { action: 'note-label-set', label: '色ラベルを付ける…', group: 'this-one' },
  { action: 'note-label-clear', label: '色ラベルを外す', group: 'this-one', when: 'labelled', menuOnly: true },
  /**
   * 🔴 **同期対象にする / 外す**(#2066 段 5-B)── 選択同期の直接指定。⚠ **対で置く**(置けるなら外せる)。
   * ⚠ 右クリックだけ(`menuOnly`)。同期が入 かつ「選んだエントリだけ同期」の間だけ、左の列の行のメニューが ctx の `syncDirect` を渡す。
   *   右の列(情報ペイン)には専用の「同期対象」の欄がある。
   */
  { action: 'sync-select-entry', label: '同期対象にする', group: 'this-one', when: 'sync-selectable', menuOnly: true },
  { action: 'sync-unselect-entry', label: '同期対象から外す', group: 'this-one', when: 'sync-selected', menuOnly: true },
  /**
   * 🔴 **AI ピア連携に含める / 外す**(#2160 段 2)── AI へ渡す範囲(端末間の同期の範囲とは別)。⚠ **対で置く**(置けるなら外せる)。
   * ⚠ 右クリックだけ(`menuOnly`)。AI ピア連携が入 かつ「選んだフォルダ・ノートだけ」の間だけ、行のメニューが ctx の `aiShare` を渡す。
   *   設定の「AI ピア連携」の一覧からも外せる。
   */
  { action: 'sync-ai-share-entry', label: 'AI ピア連携に含める', group: 'this-one', when: 'ai-shareable', menuOnly: true },
  { action: 'sync-ai-unshare-entry', label: 'AI ピア連携から外す', group: 'this-one', when: 'ai-shared', menuOnly: true },
  /**
   * 🔴 **ゴミ箱を開く**(#1646 の 1 = B。Gemini 裁定 = #1163 の依頼 40 の推薦どおり C = A + B)。
   *
   * ⚠ ゴミ箱の口は、左の列の「フォルダ」の一覧のいちばん下にしか無かった(ノートが多いとスクロールが要る)。
   *   消した直後の知らせ(`trashMessage`)が場所を言い、何日か後に探すときはここから開く。
   * 🔑 押すと左の列が「フォルダ」へ移り、ゴミ箱が開く(受け手は `open-trash`)。⚠ 削除の**上**に置く
   *   (`TRAILING_ACTIONS` が削除を常に末尾へ回す ── 隣り合う 2 つが「移す」と「開く」で並ぶ)。
   */
  { action: 'open-trash', label: 'ゴミ箱を開く', group: 'remove' },
  /**
   * 🔴 **危険の型で出す**(#1982 段 1 の着地前レビュー)── 右クリック・`⋯`・2 ペインの行の一覧は、どれもこの表から
   *   項目を作るので、ここに型を載せれば全部の一覧で赤くなる(右ペインの「その他 ▾」と同じ見え方)。
   * ⚠ 直す前は CSS が action 名で赤くしていた ── 段 1 で型へ畳んだとき、一覧の項目だけ型が付かず無彩色に戻っていた。
   */
  { action: 'delete-entry', label: 'ゴミ箱へ移す', group: 'remove', attrs: { 'data-pkc-variant': 'danger' } },
];

/**
 * 🔴 **本文の上で右クリックしたときに出す物**(#426 段② / #522)。
 *
 * ## なぜ行の一覧と分けるか
 *
 * 押した物が違えば、できることも違う ── 行を押したのは「**このノートに何かする**」、
 * 本文を押したのは「**いま読んでいる見え方を変える**」である。
 * ⚠ 行の一覧をそのまま出すと、**押した物と効く先が食い違う**
 * (本文を押したのに「削除」が出て、消えるのは選んでいるノート)。
 *
 * ## 🔴 足すなら理由を 1 つずつ書く
 *
 * #426 自身が「**入口を増やすのは安いが、中身が育つと畳めなくなる**」と書いている。
 * ⚠ だから**黙って増やさない** ── 1 行ごとに、なぜここでなければならないかを書く。
 * いま在るのは 3 つで、理由はそれぞれ下に書いてある(段組み = user の依頼 #522 /
 * スタックに載せる = 行から載せると同じ物が 2 枚並ぶ / 取り込み = **本文が開いている
 * ときにしか数えられない**)。
 *
 * ⚠ **既定を奪う場面は増やさない** ── リンク・図・入力欄・選択範囲の上では
 *   これまでどおりブラウザのメニューが出る(段① が置いた門がそのまま効く)。
 *
 */
export const BODY_MENU_ACTIONS: readonly EntryAction[] = [
  { action: 'cycle-read-columns', label: '段組みを切り替える' },
  /**
   * 🔴 **いま読んでいるノートを横へ留める**(#505 段②)。
   *
   * ## ⚠ なぜ「行の右クリック」ではなく「本文の右クリック」なのか
   *
   * 行を右クリックすると、その行が**選ばれる**(`selectEntryOrExplain`)──
   * つまり主の枠にも同じノートが来るので、留めた直後の画面は
   * **同じ物が 2 枚並ぶ**。user から見れば「壊れた」である。
   * 🔑 本文から留めれば、いま読んでいる物が右にも並び(左にも同じノートが残る)、**左は一覧から選び直すだけ**で
   * 「資料を横に並べて突き合わせる」(#505 の user の物語)がその場で完成する。
   *
   * ⚠ 外す口は**枠の中の `× 外す`** に在る ── 置けるなら外せる
   * (user 指示 2026-08-23)。
   */
  { action: 'pin-split', label: 'スタックに載せる' },
  /**
   * 🔴 **読んでいるノートを、そのまま隅へ出す**(#685、user 裁定 2026-09-04。
   *   動線レビュー 欠陥 6 / 案 E)。
   *
   * ## ⚠ なぜ本文の右クリックにも要るのか
   *
   * 一覧の行から開く道は在るが、本文を読みながら「これを隅に出したい」と思った人の
   * 手は**まず本文の上へ行く**。そこには既に「スタックに載せる」が在るので、
   * 「似た機能はここに集まっている」と読む ── なのに付箋だけ無かった。
   * 🔑 ここから開けば、**探し直しが 1 度も要らない**(行から開く道は
   *   `MENU_PREV_LID_ATTR` で現在地を戻しているが、こちらはそもそも動かない)。
   */
  { action: 'open-note-window', label: '別のウィンドウで開く' },
];

/**
 * 🔴 **アプリのタイルを右クリックしたときに出す物**(#857 段①)。
 *
 * ## なぜ「掴んで落とす」だけにしないのか
 *
 * ⚠ 掴んで落とすは**掴める端末・掴める人**にしか効かない ── 指だけの端末、
 *   手が震える人、トラックパッドの押しっぱなしが苦手な人には道が 1 本も無くなる。
 * 🔑 フォルダの面と**同じ作法**(あちらも帯に「上へ / 下へ」を持っている)。
 *
 * ⚠ **2 つだけにする** ── 「先頭へ」「末尾へ」は押し所を増やすわりに、
 *   掴んで落とすで足りる(増やすなら理由を 1 つずつ書く、という #426 の規律)。
 * ⚠ 出すのは**動かせるタイル**の上だけ(組み込みには出さない)── 判定は
 *   `isMovableTile` 1 本で、ここには条件を書かない(`when` は entry の種類を見る
 *   仕組みで、タイルはノートの種類では分かれない)。
 */
export const TILE_MENU_ACTIONS: readonly EntryAction[] = [
  { action: 'move-tile-up', label: '上へ動かす' },
  { action: 'move-tile-down', label: '下へ動かす' },
];

/**
 * 🔴 **その 1 回だけ、開き方を選ぶ**(#884 段②。user 要望 2026-09-13
 * 「デフォルト選択の他に右クリックからの起動が選べるとなお良い」)。
 *
 * ⚠ **設定画面の札をそのまま出さない** ── `APP_OPEN_TARGETS[].label`
 *   (「ブラウザのタブ(既定)」)は**選ぶための札**であって、メニューは
 *   「押すと何が起きるか」で読む場所である(CLAUDE.md「設問は画面で
 *   何が起きるかの言葉で書く」のメニュー版)。だから**動詞**で書く。
 * 🔑 いまの既定には印を付ける ── 押した後の挙動は 2 つとも同じ「1 回だけ効いて
 *   設定は変わらない」だが、片方は**ふだんタイルを押したときと同じ**である
 *   ことが分かるようにする。
 */
export const TILE_OPEN_TARGET_ATTR = 'data-pkc-open-target';

const TILE_OPEN_TARGET_VERB: Readonly<Record<AppOpenTarget, string>> = {
  tab: 'ブラウザのタブで開く',
  window: '別のウィンドウで開く',
};

export function tileOpenTargetMenuActions(
  current: AppOpenTarget,
  /** 🔴 #884 段③ ── 出す選択肢の id(アプリとして入れていないと効かない物は呼び側が除く)。省略 = 全部。 */
  ids: readonly string[] = APP_OPEN_TARGETS.map((t) => t.id),
): readonly (EntryAction & { readonly attrs: Readonly<Record<string, string>> })[] {
  return APP_OPEN_TARGETS.filter((t) => ids.includes(t.id)).map((t) => ({
    action: 'open-tile-as',
    label: t.id === current ? `${TILE_OPEN_TARGET_VERB[t.id]}(既定)` : TILE_OPEN_TARGET_VERB[t.id],
    attrs: { [TILE_OPEN_TARGET_ATTR]: t.id },
  }));
}

/**
 * 🔴 **予定の札の上のメニューに出す「繰り返す…」**(#855 段 0 の 3 つ目。
 * user 裁定 2026-09-13「札を右クリック →『繰り返す』」)。
 *
 * ## なぜ要るか
 *
 * ⚠ 札の `×` は `毎週` を**記法ごと剥がせる**のに、**面から戻す口が 1 つも無かった**
 *   ── 本文を開いて手で打ち直すしかない。🔑 不可侵「**置けるなら外せる**」の
 *   逆向きの破れである(2026-08-23)。外す所と置く所を**同じ札の上**に揃える。
 *
 * ⚠ **1 段目は 1 行だけ**にする ── 刻み 4 つ + やめるを行のメニューへ直に並べると、
 *   ノートの操作(削除 / 書き出す …)に**毎回 5 行**が割り込む。
 */
/**
 * 刻みを項目へ焼く属性。⚠ **名前は 1 か所**(`binder.ts` が同じ名前で読む)──
 * 綴りが 2 か所に散ると、片方を直した日に**押しても無言**になる(§7)。
 * ⚠ 空文字は「やめる」である(`null` を属性に書けないため)。
 */
/**
 * 🔴 **グループの見出しを右クリックしたときのメニュー**(#857 段②)。
 * ⚠ **タイルのメニューと混ぜない** ── 押した物(見出し)と効く先(そのグループ)が
 *   違うので、同じ一覧に「上へ / 下へ」が出ると**押した物と効く先が食い違う**。
 */
export const APP_GROUP_MENU_ACTIONS: readonly EntryAction[] = [
  { action: 'pick-app-group-icon', label: 'アイコンを選ぶ…' },
  /**
   * 🔴 **グループ自体を動かす**(#857 段③)。
   * ⚠ 字は**タイルの「上へ / 下へ」と同じ**にする ── 同じことをする 2 つの押し所で
   *   呼び名が違うと、user は別の操作だと思う(段①b-2 の動線レビュー)。
   * ⚠ **掴んで落とす道は作っていない** ── 見出しの掴みは受け口をゼロから作るうえ、
   *   **長押し(= このメニュー)と取り合い**になる。まずここから。
   */
  { action: 'move-app-group-up', label: '上へ動かす' },
  { action: 'move-app-group-down', label: '下へ動かす' },
];

/**
 * グループの並び順を初めて動かすときの確認の、決定ボタンの字。
 * ⚠ 右クリックのメニューの「タイルを並べ替える」(`start-tile-reorder`)とは**別の操作**なので、
 *   同じ字にしない(同じ字だと、押したら並べ替えのモードに入ると読める)。
 */
export const APP_GROUP_REORDER_OK_LABEL = 'グループを並べ替える';

/**
 * 🔴 **並べ替えをやめて名前順へ戻す**(#857 段③。着地前の動線レビューが出した)。
 *
 * ⚠ **片道の操作を作らない**(CLAUDE.md 不可侵)── 「上へ / 下へ」を逆に同じ回数
 *   押せば**見た目**は戻るが、**番号そのものはノートに残り続ける**ので
 *   「番号の付いていない状態」には二度と帰れなかった。
 * ⚠ 何回押せば戻るかを user に数えさせるのも、目印の「なし」(1 回で外せる)と
 *   釣り合わない。
 * 🔑 **番号が 1 つも付いていないときは出さない** ── 出すと、押しても何も起きない
 *   (この repo がいちばん嫌う無言の dead click)。
 */
export const APP_GROUP_RESET_ACTION: EntryAction = {
  action: 'reset-app-group-order',
  /**
   * 🔴 **効く範囲を字に出す**(2026-09-13、着地前の動線レビュー)。
   *
   * ⚠ 直す前は「**名前順に戻す**」だった ── 同じメニューの「上へ / 下へ」は
   *   **押した見出しだけ**に効くので、user はこれも「この群だけ」と読む。
   * 🔴 **実際は番号を持つ群を全部戻す** ── 「資料」の見出しから押したのに、
   *   見てもいない「作業」の並びが消える(押した物と効く先が食い違う。#677 の型)。
   * 🔑 群ごとに戻す形にはしない ── 1 群だけ番号を外すと**その群だけ末尾へ飛ぶ**
   *   (番号のある群が先に来る規則なので)── user の求めは「元の並びへ」であって
   *   「この群を末尾へ」ではない。⚠ だから**全部戻すのが正しい**が、
   *   **そう書いていなかった**のが欠陥である。
   */
  label: 'すべて名前順に戻す',
};

/**
 * 🔴 **グループの名前を変える**(依頼 83-2。Gemini の回答「推薦どおり」)── そのグループの自分のアプリ全部が一緒に変わる。
 * ⚠ 出すのは**自分のアプリが入っているグループだけ**(組み込みだけのグループは変えられない ── `appGroupRenamable`)。
 */
export const APP_GROUP_RENAME_ACTION: EntryAction = {
  action: 'rename-app-group',
  label: '名前を変える…',
};

/**
 * グループの見出しのメニュー。⚠ **並べ替えをやめる行は、番号が在るときだけ**。
 * 🔑 組み立てをここ 1 か所に置く ── 呼び側(右クリックと長押しの 2 か所)で
 *   別々に組むと、片方だけ行が欠ける(§7「同じ判定が 2 か所」)。
 */
export function appGroupMenuActions(hasOrder: boolean, renamable = false): readonly EntryAction[] {
  const base = renamable
    ? [APP_GROUP_RENAME_ACTION, ...APP_GROUP_MENU_ACTIONS]
    : APP_GROUP_MENU_ACTIONS;
  return hasOrder ? [...base, APP_GROUP_RESET_ACTION] : base;
}

/**
 * 🔴 **ノートのタブを右クリックしたときのメニュー**(#1982 段 5-4)。
 *
 * - 開く(一覧の「新しいタブで開く」)と対になる**閉じる・開き直す**をここに置く(片道にしない)。
 * - 押せない物は**出さない**ではなく灰色 + 理由(`hint`)── 位置を変えない(業務画面)。
 * 🔑 組み立てはここ 1 か所(`binder.ts` は材料を渡すだけ)。
 */
export function noteTabMenuActions(ctx: {
  readonly hasOthers: boolean;
  readonly canReopen: boolean;
}): readonly (EntryAction & { readonly hint: string; readonly disabled?: boolean })[] {
  return [
    { action: 'close-note-tab', label: 'タブを閉じる', hint: 'このタブを閉じます(ノートは消えません。閉じたタブは開き直せます)' },
    {
      action: 'close-other-note-tabs',
      label: '他のタブを閉じる',
      hint: ctx.hasOthers ? 'このタブ以外を閉じます(ノートは消えません)' : '他に開いているタブがありません',
      ...(ctx.hasOthers ? {} : { disabled: true }),
    },
    {
      action: 'reopen-note-tab',
      label: '閉じたタブを開き直す',
      hint: ctx.canReopen ? '最後に閉じたタブを開き直します' : '閉じたタブがありません',
      ...(ctx.canReopen ? {} : { disabled: true }),
    },
  ];
}

export const REPEAT_ATTR = 'data-pkc-repeat';

export const TASK_REPEAT_MENU_ACTION: EntryAction & { readonly hint: string } = {
  action: 'open-repeat-menu',
  label: '予定を繰り返す…',
  hint: 'この行を毎日・毎週・隔週・毎月・毎年にします(やめることもできます)',
};

/**
 * 2 段目 ── 刻みの一覧。
 *
 * ⚠ **いまの刻みは出さない** ── 押しても何も起きない項目を並べない
 *   (この repo がいちばん嫌う無言の dead click)。札には `毎週` と出ているので、
 *   いま何なのかは**一覧に無いこと**ではなく**札**が言う。
 * ⚠ **「やめる」は繰り返しているときだけ** ── 繰り返していない行に出すと、
 *   押しても何も起きない。
 */
export type RepeatMenuItem = EntryAction & {
  readonly hint: string;
  readonly attrs: Readonly<Record<string, string>>;
};

export function repeatMenuActions(current: RepeatUnit | null): RepeatMenuItem[] {
  const out: RepeatMenuItem[] = [];
  for (const u of REPEAT_UNITS) {
    if (u === current) continue;
    out.push({
      action: 'set-task-repeat',
      label: REPEAT_WORDS[u],
      hint: `この行を${REPEAT_WORDS[u]}繰り返します(本文に「${REPEAT_WORDS[u]}」と書かれます)`,
      attrs: { [REPEAT_ATTR]: u },
    });
  }
  if (current !== null)
    out.push({
      action: 'set-task-repeat',
      label: 'この繰り返しをやめる',
      hint: '繰り返しをやめます(日付は残ります。ノートも本文も消えません)',
      attrs: { [REPEAT_ATTR]: '' },
    });
  return out;
}

/**
 * 🔴 **タイルの上のメニュー**(#857 段①b-2)── 上の 2 つ + **モードの出入り**。
 *
 * ## なぜ「並べ替える」が要るのか
 *
 * ⚠ 長押し(指・ペン)で並べ替えモードに入れるようにしたが、**マウスは長押しを
 *   受けない**(`long-press.ts` の既定 ── 押しっぱなしは drag の始まりである)。
 *   🔑 だからマウスの入口を右クリックに置く ── **同じモードへ、器だけ 2 つ**。
 * ⚠ **出口も同じ場所に置く**(`片道の操作を作らない`、CLAUDE.md 2026-08-23)──
 *   一覧の出口だけだと、マウスの人が一覧の頭まで戻ることになる。
 * ⚠ 字は**起きること**で書く:「並べ替える」で入り、「並べ替えを終える」で出る
 *   ── 同じ字で切り替える(トグル)にすると、いまどちらなのか読めない。
 * ⚠ **一覧のボタンと同じ字にする**(2026-09-13 の動線レビュー 改善)── 同じことを
 *   する 2 つの押し所で呼び名が違うと、user は別の操作だと思う。
 * ⚠ 「やめる」にしない ── **直した並びが元へ戻る**と読める(戻らない ── 動かした
 *   ぶんは既に保存されている)。「終える」はモードの出口だけを言う。
 *
 * ⚠ **開き方の 2 項目を頭に足す**(#884 段②)── 「上へ / 下へ」「並べ替える」は
 *   タイルの**並び**を変える操作、開き方の 2 項目は**このタイルを起動する**
 *   操作である。押した対象(このタイル)は同じなので**同じメニューへ**置く
 *   (別に出すと、同じ右クリックで 2 枚メニューが出せることになり、
 *   閉じ方も 2 通り要る ── §7 と同じ向きの重複)。
 */
export function tileMenuActions(
  reordering: boolean,
  currentOpenTarget: AppOpenTarget,
  openTargetIds?: readonly string[],
): EntryAction[] {
  return [
    ...tileOpenTargetMenuActions(currentOpenTarget, openTargetIds),
    ...TILE_MENU_ACTIONS,
    reordering
      ? { action: 'end-tile-reorder', label: '並べ替えを終える' }
      : { action: 'start-tile-reorder', label: 'タイルを並べ替える' },
  ];
}

/**
 * 🔴 **外部の画像を取り込むの字**(#264 段① / #500 案 C)── **枚数まで含めて 1 か所**。
 *
 * ⚠ 押すと**その枚数ぶん外へ通信する**ので、押す前に規模が読める形にする
 *   (#264 の棄却理由②)。⚠ 数えるのは**宛先の数**である(同じ URL が 2 回出ても 1)。
 * 🔑 情報ペインと右クリックで**別の字にしない** ── 組み立てをここに持つ。
 */
export const ADOPT_IMAGES_LABEL = '外部の画像を取り込む';

/** 枚数つきの字。⚠ 0 枚では呼ばない(0 枚なら出さないので、書く字が無い)。 */
export function adoptImagesLabel(count: number): string {
  return `${ADOPT_IMAGES_LABEL}(${count} 枚)`;
}

/**
 * 🔴 **本文の上で、いま出せる物だけを返す**(#500 案 C)。
 *
 * ## ⚠ なぜ「取り込み」だけ本文の側なのか
 *
 * 条件つきの 3 つのうち、`フォルダを書き出す` と `書き戻す` は
 * **`entryMetas` / `linkedFiles` だけで決まる**ので行のメニューに置ける。
 * ⚠ ところが「外部の画像が何枚あるか」は**本文を読まないと決まらない** ──
 *   行を右クリックした瞬間、その本文はまだ届いていないことがある
 *   (選ばれてから読みに行くので)。
 * 🔴 そのまま行のメニューへ置くと、**同じ行を押しても出るときと出ないときがある**
 *   という、いちばん分かりにくい形になる。
 * 🔑 本文の上なら**開いていることが前提**なので、枚数は必ず数えられる。
 *   そして user から見ても筋が通る ── 画像は**いま見えている**。
 */
export function bodyMenuActions(
  ctx: { readonly externalImages: number },
): readonly (EntryAction & { readonly hint: string })[] {
  /**
   * 🔴 **説明も配る**(2026-08-29 の動線レビュー 欠陥 2)。
   *
   * ⚠ #587 C-1 の 1 稿目は**行のメニューだけ**に説明を付けた。ところが
   *   `adopt-external-images` は**本文の右クリックにしか無い**(マニュアル「ペインの表示と幅」 が
   *   「1 つだけ違います」と明記)── つまり **押すと外へ通信して本文を書き換える、
   *   いちばん重い 1 個だけが黙ったまま**残っていた。
   * 🔑 説明の量が操作の重さと**逆**になる ── 取り消せる「削除」には出て、
   *   取り消しにくい「取り込む」には出ない、という形だった。
   *
   * ⚠ 字は新しく書かない。`ENTRY_ACTION_HINTS` に**既に在る**(情報ペインで出ている)
   *   ものを、同じ操作の別の面へ配るだけである。
   * ⚠ 説明を持たない 1 つ(段組み)は `''` のまま ── `openContextMenu` が空を落とすので、
   *   **空の `title` は生えない**(「スタックに載せる」は #633 段① で説明を持った)。
   */
  const withHint = (a: EntryAction): EntryAction & { readonly hint: string } => ({
    ...a,
    hint: ENTRY_ACTION_HINTS[a.action] ?? '',
  });
  const base = BODY_MENU_ACTIONS.map(withHint);
  if (ctx.externalImages <= 0) return base;
  return [
    ...base,
    withHint({ action: 'adopt-external-images', label: adoptImagesLabel(ctx.externalImages) }),
  ];
}

/**
 * 🔴 **取り消しにくい操作**(#632 段① の着地前レビュー 欠陥 7)。
 *
 * ⚠ `ENTRY_MENU_ACTIONS` は「**消す物をいちばん下**に置く ── 上から順に押していく人が、
 *   勢いで `削除` に当たらないため」と決めてある。ところが**後ろに項目を足すと、
 *   その規則は黙って壊れる** ── スマホの `⋯` は道具 4 つ + 操作を探すを足したので、
 *   削除が**真ん中**(行の丈 26px・隙間 1px)へ来ていた。
 * 🔑 だから「末尾に置く物」を**表で名指し**して、並べ替えても末尾を保てるようにする。
 *   ⚠ 増やすときは「取り消せるか」で決める ── `削除` はごみ箱へ入るので戻せるが、
 *   **勢いで押すと作業が止まる**(確認の窓が出て、戻す手順を踏むことになる)。
 */
export const TRAILING_ACTIONS: ReadonlySet<string> = new Set(['delete-entry']);

/**
 * 危ない物を末尾へ回して並べ直す。⚠ **並びは変えない** ── 抜いて末尾へ付けるだけ
 * (残った物の順番が動くと「同じものが常に同じ場所にある」に反する)。
 */
export function withTrailingLast<T extends { readonly action: string }>(
  items: readonly T[],
  extra: readonly T[],
): readonly T[] {
  const tail = items.filter((a) => TRAILING_ACTIONS.has(a.action));
  const head = items.filter((a) => !TRAILING_ACTIONS.has(a.action));
  return [...head, ...extra, ...tail];
}

/**
 * 🔴 **「いま開いているノート」に効く、左の列の道具 4 つ**(#632 段①)。
 *
 * ## なぜ表が要るか
 *
 * この 4 つの押し口は**左の列(`create-bar`)にしか無い**。ところがスマホ用画面では
 * 一覧と本文が**同時に出ない**ので、本文を開いている間はどれも押せない ──
 * しかも 4 つとも `selectedLid` を必要とするので、**一覧へ戻ると今度は対象が居ない**
 * (円環の dead click)。🔑 だから本文ページの **⋯** から同じ受け手を呼ぶ。
 *
 * ⚠ **新しい受け手は 1 つも作らない** ── 綴りは `create-bar` のボタンと同じで、
 *   `binder` の同じ ACTIONS が受ける。ここに在るのは**字と並び**だけである。
 * ⚠ **手で並べた表なので、`create-bar` に 5 つ目を足した人はここを忘れる** ──
 *   `tests/features/entry-actions.test.ts` が create-bar の受け手と等値で pin する
 *   (足したら落ちる形。`KNOWN_DEAD` と同じ作法)。
 */
export const NOTE_TOOL_ACTIONS: readonly EntryAction[] = [
  { action: 'attach-file', label: '添付' },
  { action: 'start-audio-capture', label: '録音' },
  { action: 'start-screen-capture', label: '画面録画' },
  { action: 'start-timer', label: '時間を計る' },
];

/**
 * ⚠ 説明は `ENTRY_ACTION_HINTS` から引く(字の出どころは 1 か所)。
 */
export function noteToolActions(): readonly (EntryAction & { readonly hint: string })[] {
  return NOTE_TOOL_ACTIONS.map((a) => ({ ...a, hint: ENTRY_ACTION_HINTS[a.action] ?? '' }));
}

/**
 * 🔴 **見出しを右クリックしたときに増える 3 つ**(#426 段② の残り)。
 *
 * ## ⚠ なぜ「増える」であって「差し替える」ではないか
 *
 * 見出しは**本文の中**に在るので、いまも右クリックすれば本文のメニューが出る
 * (段組みを切り替える / スタックに載せる / 取り込む)。🔴 見出し用に**差し替える**と、
 * 見出しの上でだけ段組みが切り替えられなくなる ── **いま在る動線を 1 つ失う**
 * (user 裁定 2026-08-07「記法を減らすことは、user の動線を減らすことである」の向き)。
 * 🔑 だから**頭へ足す**。押した物に近い順に並ぶので、読む順も素直である。
 *
 * ## 🔴 3 つとも「入口が 1 つしか無かった」物である
 *
 * | 出す物 | いままでの入口 | ⚠ |
 * |---|---|---|
 * | ここから編集する | `Ctrl`(`⌘`)+ クリック | **知らないと辿り着けない** |
 * | ここに追記する | `Alt` + クリック | 同上 |
 * | 中身を畳む / 出す | 見出しの頭の小さなボタン | 押し所が狭い |
 *
 * 🔑 近道は**残す**(増やすだけ。#426「既存の操作を移さない」)。
 *
 * ⚠ #426 の時点では「章の参照をコピー」を入れていなかった(見出しを指す断片の形が
 * 無かった)。#579(user 裁定 2026-09-04)で `entry:<lid>#h/<見出しの id>` の形が
 * 入ったので、ここにも出す(下の注記)。
 */
/** ログの行の見出しでの「参照をコピー」の字(「章」を「行」に替える ── 他は同じ項目)。 */
export const SECTION_REF_LABEL_ROW = 'この行の参照をコピー';
export const SECTION_LINK_LABEL_ROW = 'この行のリンクをコピー';

/**
 * 見出しの上で出す物。
 *
 * ⚠ **畳みの字は状態で変わる** ── 「畳む」と書いてあるのに開くのでは、
 * 押す前に起きることが読めない(user 指示 2026-08-21「設問は画面で何が起きるかで書く」
 * と同じ向き ── メニューの字も**起きること**で書く)。
 *
 * 🔴 **押しても何も起きない口は 1 つずつ畳む**(#426「押せない項目を黙って出さない」)。
 * ⚠ 1 稿目は「入れ子の見出しでは 3 つとも出さない」だったが、**理由は畳みにしか
 * 当たっていなかった** ── 引用の中の見出しでも `Ctrl`+クリックは編集に入れるので、
 * メニューだけ出さないのは「近道では入れるのにメニューからは入れない」を
 * **自分で作る**ことになる(着地前レビュー ⚠7)。
 *
 * @param folded いま畳んでいるか(字が変わる)
 * @param foldable 畳めるか ── 畳みの計算は**本文の直下の塊**しか数えないので、
 *   引用や `:::` の中の見出しでは押しても何も起きない
 * @param appendable 追記先にできるか ── 追記は `text` / `textlog` だけで、
 *   追記先の一覧が数える段は `#`〜`######`(`append-target.ts`。#2018 で 3 段から広げた)
 * @param linkable 章の参照を作れるか(#579)── その見出しが **id を持つ**とき
 *   (描画は `#`〜`######` に id を刻む。#2018)。無い見出しに出すと、押しても指す先が無い
 * @param sectionEditable 🔴 **その章だけを編集できるか**(#1044 段2)。⚠ `foldable` と
 *   **同じ「host の直下」の条件 + 見出しが `#`〜`###` であること**(章として扱う深さは目次と同じ 3 段まで。
 *   ⚠ #2018 で追記先の一覧(append-target.ts の `scanHeadings`)は `######` まで数えるようになったが、
 *   章の欄・章の窓は広げていない ── 押しても「章の範囲を読めません」になる口を出さない作法は
 *   #426 段②の「押しても何も起きない口は畳む」と同じ)。
 *   `appendable` は使えない(append-mode の可否は archetype に依存するが、章だけ編集は
 *   `edit-from-heading` と同じくどの archetype でも成り立つ)。
 * @param chapterWindow 🔴 **その章を別のウィンドウで開けるか**(#1044 段4)。⚠ 章の範囲は
 *   章の欄と同じ関数で決めるので、`sectionEditable` と**同じ形の条件**を渡す。
 */
export function headingMenuActions(ctx: {
  readonly folded: boolean;
  readonly foldable: boolean;
  readonly appendable: boolean;
  readonly linkable: boolean;
  readonly sectionEditable: boolean;
  readonly chapterWindow: boolean;
  /**
   * 🔴 **ログの 1 行の見出しか**(#1559)。⚠ 字だけが変わる(「章」→「行」)── ログの日時の見出しを
   *   user は「章」と呼ばない。判定は `isLogRowHeading` 1 本。省略可(古い呼び側は「章」のまま)。
   */
  readonly logRow?: boolean;
  /** 🔴 この章に添付(`asset:`)の参照が在るか(#677)。真のときだけ「添付ごとコピー」を出す。省略 = 無い。 */
  readonly assets?: boolean;
  /**
   * 🔴 **すべての見出しをまとめて畳む / 出す**(#1441 (a))。`null` / 省略 = 出さない
   *   (畳める見出しが 2 つに満たない)。`'fold'` = 1 つでも開いている(押すと全部畳む)、
   *   `'unfold'` = 全部畳んである(押すと全部出す)── 字は起きることで書く。
   */
  readonly foldAll?: 'fold' | 'unfold' | null;
  /**
   * 🔴 **この章を新しいノートに切り出せるか**(#1439)。章の範囲を引けて(本文の直下の見出し)、
   *   下が「切り出した章へのリンク」だけではないとき。#2018 からログの行の見出しにも出す(字は「行」)。
   */
  readonly splitChapter?: boolean;
  /** 🔴 **切り出した章を元に戻せるか**(#1439)── 見出しの下が、実在するノートへのリンク 1 行だけのとき。 */
  readonly restoreChapter?: boolean;
}): readonly EntryAction[] {
  const out: EntryAction[] = [];
  if (ctx.sectionEditable) out.push({ action: 'edit-section', label: 'この章を編集する' });
  out.push({ action: 'edit-from-heading', label: 'ここから編集する' });
  if (ctx.appendable) out.push({ action: 'append-at-heading', label: 'ここに追記する' });
  if (ctx.foldable) {
    out.push({
      action: 'toggle-heading-fold',
      label: ctx.folded ? 'この見出しの中身を出す' : 'この見出しの中身を折りたたむ',
    });
    /**
     * 🔴 **章の範囲は畳みと同じ計算**(#677)── 「次の同段以上の見出しの手前まで」を
     *   **本文の直下の塊の並び**で数える(`heading-fold.ts` の `sectionEnd` 1 本)。
     *   だから畳めない見出し(引用や `:::` の中)では章も切り出せず、**同じ条件で畳む**
     *   (出しても押して何も起きない口になる)。
     */
    out.push({ action: 'copy-chapter-md', label: 'この章をコピー' });
    // 🔴 添付(画像)つきの章は、別の PKC へ貼っても絵が出る形でもコピーできる(#677 の残り)
    if (ctx.assets === true) out.push({ action: 'copy-chapter-md-assets', label: 'この章を添付ごとコピー' });
  }
  // 🔴 章の参照(#579)── 畳めるかとは無関係(引用や `:::` の中の見出しにも id は刻まれる)
  if (ctx.linkable) {
    out.push({ action: 'copy-section-ref', label: ctx.logRow === true ? SECTION_REF_LABEL_ROW : '章の参照をコピー' });
    // 🔴 外へ貼るリンク(#1559)── 参照と同じ条件(id を持つ見出しだけ)で隣に並べる
    out.push({ action: 'copy-section-link', label: ctx.logRow === true ? SECTION_LINK_LABEL_ROW : '章のリンクをコピー' });
  }
  // 🔴 章の別ウィンドウ(#1044 段4)── 章の欄と同じ形の条件(書けるかどうかには依らない)
  if (ctx.chapterWindow)
    out.push({ action: 'open-chapter-window', label: 'この章を別のウィンドウで読む' });
  // 🔴 章の切り出し / 元に戻す(#1439)── 双方向。どちらか片方だけが出る(下がリンク 1 行だけなら戻す側)
  // 🔑 ログの行(#2018 3 で切り出せるようになった)は「行」と呼ぶ(参照・リンクと同じ #1559 の呼び分け)
  if (ctx.splitChapter === true)
    out.push({ action: 'split-chapter', label: ctx.logRow === true ? 'この行を新しいノートに切り出す' : 'この章を新しいノートに切り出す' });
  if (ctx.restoreChapter === true)
    out.push({ action: 'restore-chapter', label: ctx.logRow === true ? '切り出した行を元に戻す' : '切り出した章を元に戻す' });
  // 🔴 すべての見出しをまとめて(#1441 (a))── 見出しの物の最後。畳める見出しが 2 つ以上のときだけ
  if (ctx.foldable && ctx.foldAll === 'fold') out.push({ action: 'toggle-all-heading-fold', label: 'すべての見出しの中身を折りたたむ' });
  else if (ctx.foldable && ctx.foldAll === 'unfold') out.push({ action: 'toggle-all-heading-fold', label: 'すべての見出しの中身を出す' });
  return out;
}

/**
 * 🔴 **本文の `@2026-10-15` の上で右クリックしたときに増える 1 つ**(#1169 段②)。
 *
 * 左クリックは「その日付のノートを開く」(`open-date-note`)。右クリックでは同じ日を
 * **左の列の予定のタブ(日の表示)で見る** ── 日付は日々のノートと予定表の両方の入り口なので、
 * 2 つの行き先を 1 つの字から選べるようにする。頭へ足す(本文のメニューは残す)。
 */
export function dateMenuActions(): readonly EntryAction[] {
  return [{ action: 'show-schedule-day', label: '予定でこの日を見る' }];
}

/**
 * 🔴 **`:::` の塊の上で出す物**(#677)。
 *
 * ⚠ 板(`.pkc-place` の format 塊)は user の目には「付箋」なので、字を分ける ──
 *   同じ操作(開き行から閉じの `:::` までを原文で写す)だが、「塊」では
 *   自分が右クリックした物だと分からない。
 * ⚠ 綴り(`copy-block-md`)は 1 つ ── 受け手は同じである。
 *
 * @param board 板の塊か(`place-notation.ts` の `isPlaceOpen` が決める)
 * @param shape いま付いている形(#530。板でなければ `null`)
 */
/**
 * 🔴 **形の項目**(#530 案 A)。⚠ **綴りを字で書く** ── `` `place-shape-${sh}` `` と
 *   組み立てると、**出口の全数走査**(`scripts/action-outlets.mjs` は
 *   `action: '…'` の字を読む)から見えなくなり、「静的に追えない出口をまた足した」
 *   として `tests/action-outlets.test.ts` が落ちる(受け手側も同じ理由で字で書いてある)。
 * 🔑 呼び名は `PLACE_SHAPE_LABELS` の 1 本から採る(§7)。
 * 🔑 `Record<PlaceShape, …>` なので、**形を足して書き忘れたら tsc が落ちる**。
 */
const SHAPE_ACTION: Record<PlaceShape, EntryAction> = {
  rect: { action: 'place-shape-rect', label: `${PLACE_SHAPE_LABELS.rect}にする` },
  round: { action: 'place-shape-round', label: `${PLACE_SHAPE_LABELS.round}にする` },
  ellipse: { action: 'place-shape-ellipse', label: `${PLACE_SHAPE_LABELS.ellipse}にする` },
  diamond: { action: 'place-shape-diamond', label: `${PLACE_SHAPE_LABELS.diamond}にする` },
  arrow: { action: 'place-shape-arrow', label: `${PLACE_SHAPE_LABELS.arrow}にする` },
};

export function blockMenuActions(ctx: {
  readonly board: boolean;
  readonly shape?: PlaceShape | null;
  /** 🔴 色の札(`fill=` / `stroke=`)が書かれているか(#530 段④。読めない値も数える)。 */
  readonly styled?: boolean;
  /** 🔴 いまの文字の大きさ(#530 段⑤a。札が無い / 読めない = `standard`)。省略 = 標準。 */
  readonly size?: PlaceSize;
  /** 🔴 入っているグループの名前(#530 段⑤b。無い / 読めない = `null`)。省略 = 入っていない。 */
  readonly group?: string | null;
  /** 🔴 グループにできる付箋(グループに入っていない付箋)が板に 2 枚以上在るか(#530 段⑤b)。省略 = 無い。 */
  readonly groupable?: boolean;
  /** 🔴 いまの回転(度。#530 段⑤d。札が無い / 読めない = 0)。省略 = 0。 */
  readonly rotate?: number;
  /** 🔴 `rotate=` の札が書かれているか(読めない値・`rotate=0` も真)。「回転を解く」を出す条件。 */
  readonly rotated?: boolean;
  /**
   * 🔴 既にいちばん前の付箋か(#1087)。真なら「前へ出す」を出さない ── 押しても本文が変わらない口を
   * 作らない(形の項目が「いまの形は出さない」のと同じ作法)。省略 = 出す。
   */
  readonly front?: boolean;
  /** 🔴 既にいちばん後ろの付箋か(依頼 118-1)。真なら「後ろへ送る」を出さない(`front` と対)。省略 = 出す。 */
  readonly back?: boolean;
  /** 🔴 この塊に添付(`asset:`)の参照が在るか(#677)。真のときだけ「添付ごとコピー」を出す。省略 = 無い。 */
  readonly assets?: boolean;
}): readonly EntryAction[] {
  if (!ctx.board) {
    return [
      { action: 'copy-block-md', label: 'このブロックをコピー' },
      ...(ctx.assets === true ? [{ action: 'copy-block-md-assets', label: 'このブロックを添付ごとコピー' }] : []),
    ];
  }
  /**
   * 🔴 **板だけの物**(#676。user 裁定 2026-09-04)── 置けるなら消せる(user 指示
   *   2026-08-23「片道の操作を作らない」)。⚠ 消すと中の字が本文から消える(履歴には積まれる)ので**確認を挟む**
   *   (受け手 `remove-place` が `confirmThen` で聞く)── 一覧の末尾に置く。
   */
  return [
    { action: 'copy-block-md', label: 'この付箋をコピー' },
    ...(ctx.assets === true ? [{ action: 'copy-block-md-assets', label: 'この付箋を添付ごとコピー' }] : []),
    // 🔴 前へ出す(#676 段②)と後ろへ送る(依頼 118-1)。⚠ 戻すのに他の付箋を 1 枚ずつ前へ出し直さなくて済む。
    //    どちらも既にその端なら出さない(押しても本文が変わらない口を作らない)
    ...(ctx.front === true ? [] : [{ action: 'raise-place', label: '前へ出す' }]),
    ...(ctx.back === true ? [] : [{ action: 'lower-place', label: '後ろへ送る' }]),
    // 🔴 数で入れる(#529 W2)。⚠ 窓を開くだけ ── 「やめる」で本文は 1 byte も変わらない
    { action: 'place-rect', label: '位置と大きさ…' },
    /**
     * 🔴 **形を変える**(#530 案 A。user 裁定 2026-09-14)── 置けるのが四角だけだと、
     *   「ここは判断」「ここは始まり」を図の中で書き分けられない。
     *
     * ⚠ **いま付いている形は出さない** ── 押しても 1 ドットも変わらない口を作らない
     *   (この repo がいちばん嫌う無言の dead click)。
     * ⚠ サブメニューの機構がまだ無いので**平らに並べる** ── 出るのは板の上だけで、
     *   本文の右クリック(いつも出る方)は 1 項目も増えない。
     */
    ...PLACE_SHAPES.filter((sh) => sh !== (ctx.shape ?? 'rect')).map((sh) => SHAPE_ACTION[sh]),
    /**
     * 🔴 **色を選ぶ**(#530 段④。Gemini 裁定 A)── 塗りと枠の 2 つ。選ぶ窓は**既存の色の窓**
     *   (`<input type="color">`。本文の色コードの見本を押したときと同じ物)で、新しい部品は作らない。
     * 🔴 **「色を外す」は色の札が在るときだけ**(片道にしない ── 置けるなら外せる)。⚠ 在るのに
     *   出さないと、間違えて付けた色を本文まで開かないと戻せない。⚠ 無いのに出すと、押しても
     *   何も起きない(無言の dead click)。
     * ⚠ 塗りは「塗りの色…」、枠は「枠の色…」── 押す物と効く先を字で分ける(#530 Gemini 裁定 A、
     *   2026-10-03。直す前は塗りが「色…」で、枠の色と並ぶと**どちらが何の色か**読めなかった)。
     *   ⚠ **線の右クリックの「色…」はそのまま**(線には色が 1 つしか無く、分ける相手がいない)。
     */
    { action: 'place-color', label: '塗りの色…', attrs: { [PLACE_STYLE_KEYS_ATTR]: 'fill' } },
    { action: 'place-color', label: '枠の色…', attrs: { [PLACE_STYLE_KEYS_ATTR]: 'stroke' } },
    ...(ctx.styled === true
      ? [
          {
            action: 'place-color-clear',
            label: '色を外す',
            attrs: { [PLACE_STYLE_KEYS_ATTR]: 'fill stroke' },
          },
        ]
      : []),
    /**
     * 🔴 **文字の大きさ**(#530 段⑤a。Gemini 裁定 2026-10-11 依頼 19 Q1)── 4 つを**いつも並べ**、いまの物に ✓。
     * 🔑 「標準」は札を**消す**(置けるなら外せる)。
     */
    ...PLACE_SIZES.map((sz) => ({
      action: 'place-size',
      label: PLACE_SIZE_LABELS[sz],
      attrs: { [PLACE_STYLE_SIZE_ATTR]: sz },
      checked: (ctx.size ?? 'standard') === sz,
    })),
    /**
     * 🔴 **グループ**(#530 段⑤b。Gemini 裁定 2026-10-11 依頼 19 Q3)── 入っていない付箋には「グループにする…」、
     *   入っている付箋には「グループを解く」(置けるなら外せる)。
     * ⚠ どちらか**片方だけ**を出す ── 押しても何も起きない口を作らない(入っているのに「グループにする…」を出さない /
     *   まとめる相手が 1 枚も居ない板に「グループにする…」を出さない)。
     */
    ...(ctx.group != null
      ? [{ action: 'place-ungroup', label: 'グループを解く' }]
      : ctx.groupable === true
        ? [{ action: 'place-group', label: 'グループにする…' }]
        : []),
    /**
     * 🔴 **回す**(#530 段⑤d。Gemini 裁定 2026-10-11 依頼 19 Q2)── 15° ずつ。項目が運ぶのは**押した結果の角度**
     * (押した所から現在値を読み直さない ── メニューを出した時点の本文が正本)。
     * 🔑 「回転を解く」は**回した付箋にだけ**(札が書かれているときだけ。置けるなら外せる)。
     */
    {
      action: 'place-rotate',
      label: PLACE_ROTATE_RIGHT_LABEL,
      attrs: { [PLACE_STYLE_ROTATE_ATTR]: String(stepPlaceRotate(ctx.rotate ?? 0, 1)) },
    },
    {
      action: 'place-rotate',
      label: PLACE_ROTATE_LEFT_LABEL,
      attrs: { [PLACE_STYLE_ROTATE_ATTR]: String(stepPlaceRotate(ctx.rotate ?? 0, -1)) },
    },
    ...(ctx.rotated === true
      ? [
          {
            action: 'place-rotate',
            label: PLACE_ROTATE_CLEAR_LABEL,
            attrs: { [PLACE_STYLE_ROTATE_ATTR]: '0' },
          },
        ]
      : []),
    { action: 'remove-place', label: 'この付箋を消す' },
  ];
}

/**
 * 🔴 **右クリックした線を消す**(#530 段③d)── 掴んで引いた線を、本文を開かずに外す。
 *
 * ⚠ 出るのは**線の上だけ**(板の上・本文の上には出ない)。消すのは**線の宣言 1 つ**で、
 *   繋がれていた付箋は 1 バイトも触らない(付けた名前も残る)。
 * 🔑 取り消せない物ではない(消す前の版が履歴に積まれ、もう一度掴んで繋げる)ので、確認は挟まない
 *   ── 板を消す(中の字が消える)とは重さが違う。
 */
export const REMOVE_PLACE_LINE_ACTION: EntryAction = {
  action: 'remove-place-line',
  label: 'この線を消す',
};

/**
 * 🔴 **線の上で出す物**(#530 段④。Gemini 裁定 A)── 色と太さ。「この線を消す」はいつも最後。
 *
 * ⚠ **いまの太さと同じ物は出さない**(押しても 1 ドットも変わらない口を作らない)。
 * ⚠ **標準の太さ(札が無い)へ戻す口は、太さが書かれているときだけ**(置けるなら外せる)。
 *   🔑 標準は「札を消す」で作る ── `width=2` と書き足すと、標準の太さを変えた日に
 *   書いた線だけ置き去りになる。
 * ⚠ 「色を外す」は**色が書かれているときだけ**(同じ理由)。
 * 🔑 色の窓は付箋と同じ 1 本(`place-color`)── 付箋は `fill`、線は `stroke` を運ぶだけの違い。
 *
 * @param ctx.stroke 線の色の札が書かれているか(読めない値も数える)
 * @param ctx.width いまの太さ(札が無い / 読めないは `null`)
 * @param ctx.widthWritten 太さの札が書かれているか(読めない値も数える)
 * @param ctx.arrow いまの矢じり(札が無い / 読めない = `none`)。⚠ 3 つとも**いつも出す**(いまの物に ✓)
 */
const PLACE_ARROW_ORDER: readonly PlaceArrow[] = ['none', 'end', 'both'];

export function placeLineMenuActions(ctx: {
  readonly stroke: boolean;
  readonly width: number | null;
  readonly widthWritten: boolean;
  readonly arrow: PlaceArrow;
}): readonly EntryAction[] {
  const w = (n: number): Readonly<Record<string, string>> => ({ [PLACE_STYLE_WIDTH_ATTR]: String(n) });
  return [
    { action: 'place-color', label: '色…', attrs: { [PLACE_STYLE_KEYS_ATTR]: 'stroke' } },
    ...(ctx.stroke
      ? [{ action: 'place-color-clear', label: '色を外す', attrs: { [PLACE_STYLE_KEYS_ATTR]: 'stroke' } }]
      : []),
    ...(ctx.width !== PLACE_LINE_WIDTH_THIN
      ? [{ action: 'place-line-width', label: '線を細くする', attrs: w(PLACE_LINE_WIDTH_THIN) }]
      : []),
    ...(ctx.width !== PLACE_LINE_WIDTH_THICK
      ? [{ action: 'place-line-width', label: '線を太くする', attrs: w(PLACE_LINE_WIDTH_THICK) }]
      : []),
    ...(ctx.widthWritten
      ? [{ action: 'place-line-width', label: '線の太さを標準に戻す', attrs: { [PLACE_STYLE_WIDTH_ATTR]: '' } }]
      : []),
    /**
     * 🔴 **矢じり**(#530。Gemini 裁定 2026-10-11 依頼 15)── 3 つを**いつも並べ**、いまの物に ✓ を付ける。
     * ⚠ いまの太さと同じ物を出さない太さの口とは作法が違う ── これは「3 つから 1 つ選ぶ」物なので、
     *   比べられるよう 3 つ見せる(押しても変わらない口は、✓ が「いまここ」と言う)。
     * 🔑 「矢じりなし」は札を**消す**(置けるなら外せる)。
     */
    ...PLACE_ARROW_ORDER.map((a) => ({
      action: 'place-line-arrow',
      label: PLACE_ARROW_LABELS[a],
      attrs: { [PLACE_STYLE_ARROW_ATTR]: a },
      checked: ctx.arrow === a,
    })),
    REMOVE_PLACE_LINE_ACTION,
  ];
}

/**
 * 🔴 **右クリックした場所に板を置く**(#676。user 裁定 2026-09-04)。
 *
 * ⚠ 本文の右クリックに**いつも**出す ── 板の無いノートにも置ける(1 枚目を置くと器が板になり、
 *   付箋が本文の上に重なる ── マニュアルに書いた仕様)。座標はメニューが運ぶ
 *   (`binder.ts` の `data-pkc-menu-x` / `-y`)。
 * ⚠ `BODY_MENU_ACTIONS` には入れない ── あちらは「読んでいる見え方を変える」物の表で、
 *   これは**本文を書き換える**物である(塊の物と同じ並びに置く)。
 */
export const ADD_PLACE_ACTION: EntryAction = { action: 'add-place', label: 'ここに付箋を置く' };

/**
 * 🔴 **付箋の題名を、その場で直す**(#529 W5-b。Gemini 裁定 2026-10-11 依頼 18 Q3 = A)。
 * 付箋の右クリックにだけ出す。⚠ 直すのは**置いたノート自身の題名**なので、一覧・ほかの板の付箋・
 * リンクの表示も一緒に変わる ── 説明(`hint`)で先に言う。
 */
export const PLACE_RENAME_ACTION: EntryAction & { readonly hint: string } = {
  action: 'place-rename-open',
  label: '題名を直す',
  hint: 'このノートの題名が変わります(一覧・ほかの板の付箋・リンクの表示も同じに変わります)',
};

/**
 * 🔴 **テンプレートから板を置く**(#529 W4)── 「ここに付箋を置く」の隣の入口。
 * 押すと 3 つのテンプレートの窓が開き、選ぶと押した位置から本文の末尾へ置かれる。
 * ⚠ 板の無いノートでも出る(`ADD_PLACE_ACTION` と同じ。1 枚目を置くと器が板になる)。
 */
export const ADD_PLACE_TEMPLATE_ACTION: EntryAction = {
  action: 'add-place-template',
  label: 'テンプレートから付箋を置く…',
};

/**
 * 🔴 **ほかのノートを板に置く**(#1662 2。Gemini 裁定 = #1163 依頼 48 の 2 = A)── 「ここに付箋を置く」の隣の入口。
 * 押すと題名で探して選ぶ小窓が開き、選ぶと押した位置へそのノートの付箋が置かれる。
 * 直す前は「参照をコピー」→ 板のノートを編集 → `entry=…` を手で書く、の手順で、書き間違えると付箋に「(見つかりません)」と出るだけだった。
 * ⚠ 板の無いノートでも出る(`ADD_PLACE_ACTION` と同じ。1 枚目を置くと器が板になる)。
 */
export const ADD_PLACE_NOTE_ACTION: EntryAction = {
  action: 'add-place-note',
  label: 'ノートを置く…',
};

/**
 * 🔴 **白紙に手書きして、板に置く**(#1448。板をホワイトボードとして使うときの「手書き」)。
 * 押すと別のウィンドウに白紙が開き、ペンで描いて保存すると、**新しい画像の添付**ができて、押した位置へそのまま付箋として置かれる。
 * 🔑 新しい本文の形は作らない ── 手書きの正体は**画像の添付**(既存の「画像に描き込む」の窓)で、板に置くのは
 *   「ノートを置く…」と同じ付箋(`entry=`)である。置いたあとは付箋の右クリックで消せる(片道にしない)。
 * ⚠ 板の無いノートでも出る(`ADD_PLACE_ACTION` と同じ。1 枚目を置くと器が板になる)。
 */
export const ADD_PLACE_DRAWING_ACTION: EntryAction = {
  action: 'add-place-drawing',
  label: '手書きして置く…',
};

/**
 * 🔴 **右クリックした表の形を変える**(#708 段②。user 裁定 2026-09-04)。
 *
 * > user の物語(#708): 表を書いたあとで「これは升を押して打ちたい」と思っても、
 * > markdown の `| a | b |` を csv の囲みに書き直す道が無かった(逆も同じ)。
 *
 * ⚠ **出るのは 1 つだけ** ── いまの形の**反対側**を出す(いまが markdown なら
 *   「CSV の表にする」)。両方出すと、片方は押しても何も起きない口になる。
 * ⚠ `BODY_MENU_ACTIONS` には入れない ── あちらは「読んでいる見え方を変える」物の表で、
 *   これは**本文を書き換える**(`ADD_PLACE_ACTION` と同じ側)。
 * 🔑 字は**画面で何が起きるか**で書く(user 指示 2026-08-21)── 内部の名前
 *   (`csv fence`)を出さない。
 */
export function tableMenuActions(
  ctx: { readonly from: 'markdown' | 'csv' },
): readonly (EntryAction & { readonly hint: string })[] {
  /**
   * ⚠ **綴りと字を対で書く**(`action: 'x'` の形)── 計器
   *   (`scripts/action-outlets.mjs`)は**その形**で「どの画面から押せるか」を数える。
   *   ⚠ 組み立てて渡すと **「出口を静的に追えない」側**へ落ち、
   *   `tests/action-outlets.test.ts` の等値 pin に載せる羽目になる(実際 1 度落ちた)。
   */
  const item: EntryAction =
    ctx.from === 'markdown'
      ? { action: 'table-to-csv', label: 'CSV の表にする' }
      : { action: 'table-to-markdown', label: 'Markdown の表にする' };
  // ⚠ 説明の出どころは `ENTRY_ACTION_HINTS` 1 か所(`bodyMenuActions` と同じ引き方)
  return [{ ...item, hint: ENTRY_ACTION_HINTS[item.action] ?? '' }];
}

/**
 * 🔴 **右クリックしたチェックリストを、丸ごとそろえる**(#1173)。
 *
 * > user の物語: 旅行の持ち物リストを、出発のたびに全部「未完了」へ戻したい。
 * > いまは 15 個を 1 つずつ押している。
 *
 * ⚠ 出るのは**チェック項目の字の上だけ**(受け手の判定は `binder.ts`)。箱そのものの上は
 *   ブラウザ既定のメニューを残す(`input` を奪わない)。
 * ⚠ 2 つとも**いつも**出す ── 元から全部そろっていれば、押すと「すべて〜になっています」と
 *   知らせる(無言の dead click にしない)。
 * ⚠ `BODY_MENU_ACTIONS` には入れない ── あちらは「読んでいる見え方を変える」物の表で、
 *   これは**本文を書き換える**(`tableMenuActions` と同じ側)。
 * 🔑 綴りと字を対で書く(`tableMenuActions` と同じ理由 ── 出口を静的に追えるように)。
 */
export function taskRunMenuActions(): readonly (EntryAction & { readonly hint: string })[] {
  const items: readonly EntryAction[] = [
    { action: 'task-run-open', label: 'このリストをすべて未完了に戻す' },
    { action: 'task-run-done', label: 'このリストをすべて完了にする' },
  ];
  return items.map((a) => ({ ...a, hint: ENTRY_ACTION_HINTS[a.action] ?? '' }));
}

/**
 * 🔴 **右クリックしたチェック項目 1 つの日付を、その場で付ける・外す**(#426 段②)。
 *
 * > user の物語: 本文のチェックリストの「見積を送る」を今日の予定にしたい。
 * > いまは行末に `@2026-…` と手で書く(`Ctrl+;` は caret の位置に入れる)。右クリックした項目に直接付けたい。
 *
 * ⚠ 「日付を外す」は**日付が書いてある項目にだけ**出す(押しても何も起きない口を作らない)。
 *   置けるなら外せる(片道にしない)。外した日付は履歴から元へ戻せる。
 * ⚠ `BODY_MENU_ACTIONS` には入れない ── 本文を書き換える側(`taskRunMenuActions` と同じ)。
 * 🔑 綴りと字を対で書く(出口を静的に追えるように)。
 */
export function taskItemMenuActions(
  ctx: { readonly dated: boolean },
): readonly (EntryAction & { readonly hint: string })[] {
  const items: EntryAction[] = [
    { action: 'task-item-date-today', label: 'この項目を今日の予定にする' },
    { action: 'task-item-date-tomorrow', label: 'この項目を明日の予定にする' },
  ];
  if (ctx.dated) items.push({ action: 'task-item-date-clear', label: 'この項目の日付を外す' });
  return items.map((a) => ({ ...a, hint: ENTRY_ACTION_HINTS[a.action] ?? '' }));
}

/** 本文のブロックを 1 つ動かす項目の向きの属性(`up` / `down`。受け手 `move-block-step` が読む)。 */
export const BLOCK_STEP_DIR_ATTR = 'data-pkc-block-step-dir';

/**
 * 🔴 **押した本文のブロックを、ひとつ上・ひとつ下へ動かす**(台帳 #1852 束 S1、依頼 238 の案 B)。
 *
 * > 画面の起きること: パソコンでは段落の左のつまみ(⠿)をドラッグしてブロックを並べ替えられるが、スマホでは指で動かす方法が無かった。
 * > 長押しのメニューから「上へ移す / 下へ移す」で動かせる(パソコンの右クリックにも出る)。
 *
 * ⚠ **動かせない向きは出さない**(いちばん上のブロックに「上へ」を出さない ── 押しても何も起きない口を作らない)。
 * ⚠ `BODY_MENU_ACTIONS` には入れない ── あちらは「読んでいる見え方を変える」物の表で、これは**本文を書き換える**。
 * 🔑 綴りと字を対で書く(`tableMenuActions` と同じ理由 ── 出口を静的に追えるように)。
 */
export function blockStepMenuActions(
  ctx: { readonly up: boolean; readonly down: boolean },
): readonly (EntryAction & { readonly hint: string })[] {
  const items: EntryAction[] = [];
  if (ctx.up)
    items.push({ action: 'move-block-step', label: 'このブロックを上へ移す', attrs: { [BLOCK_STEP_DIR_ATTR]: 'up' } });
  if (ctx.down)
    items.push({ action: 'move-block-step', label: 'このブロックを下へ移す', attrs: { [BLOCK_STEP_DIR_ATTR]: 'down' } });
  return items.map((a) => ({ ...a, hint: ENTRY_ACTION_HINTS[a.action] ?? '' }));
}

/** 画像の寄せの項目の値の属性(受け手 `image-align` が読む)。 */
export const IMAGE_ALIGN_ATTR = 'data-pkc-image-align';
/** 画像の大きさの項目の値の属性(受け手 `image-width` が読む。空 = もとの大きさへ戻す)。 */
export const IMAGE_WIDTH_ATTR = 'data-pkc-image-width';

/**
 * 🔴 **右クリックした本文の画像の、大きさと寄せ**(#1640 ③。🟣 Gemini 依頼 37 の答え「A」)。
 *
 * > user の物語: 貼った画像が画面の幅いっぱいで大きすぎる。半分の幅にして、中央に置きたい。
 *
 * ⚠ **いま付いている値は出さない**(押しても何も変わらない口を作らない)。
 * ⚠ **置けるなら外せる**(片道にしない): 大きさ・寄せのどちらかが書かれているときだけ、それぞれの「もとに戻す」を出す。
 * ⚠ 2 つの受け手(`image-width` / `image-align`)に、値は項目の属性で運ぶ。
 * 🔑 字は画面で起きることで書く ── 「大きさ」「寄せ」は本文の `{w=50% align=center}` を書き換える。
 */
export function imageMenuActions(
  cur: { readonly w: number | null; readonly align: 'left' | 'center' | 'right' | null },
): readonly (EntryAction & { readonly hint: string })[] {
  const out: EntryAction[] = [];
  for (const n of [25, 50, 75]) {
    if (cur.w !== n) out.push({ action: 'image-width', label: `画像の大きさ: ${n}%`, attrs: { [IMAGE_WIDTH_ATTR]: String(n) } });
  }
  if (cur.w !== null)
    out.push({ action: 'image-width', label: '画像の大きさ: もとに戻す', attrs: { [IMAGE_WIDTH_ATTR]: '' } });
  if (cur.align !== 'left') out.push({ action: 'image-align', label: '画像を左に寄せる', attrs: { [IMAGE_ALIGN_ATTR]: 'left' } });
  if (cur.align !== 'center') out.push({ action: 'image-align', label: '画像を中央に寄せる', attrs: { [IMAGE_ALIGN_ATTR]: 'center' } });
  if (cur.align !== 'right') out.push({ action: 'image-align', label: '画像を右に寄せる', attrs: { [IMAGE_ALIGN_ATTR]: 'right' } });
  if (cur.align !== null)
    out.push({ action: 'image-align', label: '画像の寄せ: もとに戻す', attrs: { [IMAGE_ALIGN_ATTR]: '' } });
  return out.map((a) => ({ ...a, hint: ENTRY_ACTION_HINTS[a.action] ?? '' }));
}

/**
 * 🔴 **「▾」の小窓に出す、同じ操作の字**(#708 裁定②。user 2026-09-06)。
 *
 * ⚠ **メニューの字と別に要る。** あちらは「表を右クリックした」文脈なので
 *   「CSV の表にする」で読めるが、こちらは**コピーの形が 5 つ並んだ下**に出るので、
 *   同じ字だと「**CSV でコピーする**」と読める ── 押すと本文が書き換わる。
 * 🔑 だから「**本文を**」を頭に置き、「**書き換える**」で締める。
 * ⚠ 向き(どちらの形にするか)は {@link tableMenuActions} と**同じ引数**から出す ──
 *   片方だけ逆になる形を作らない(`tests/features/entry-actions.test.ts` が対で見る)。
 */
export function tableConvertPickLabel(from: 'markdown' | 'csv'): string {
  /**
   * 🔴 **押す前に「何ができて、何が使えなくなるか」を言う**(user 裁定 2026-09-06、
   * 着地前レビュー・動線の「見てほしい点 3」への答え)。
   *
   * ⚠ 直す前は**押した後の 1 行**にしか書いていなかった ── 決める材料は
   *   **押す前**に要る(「CSV の表」が何なのかは、この行だけでは分からない)。
   * ⚠ そして逆向きは**損を 1 文字も言っていなかった** ── 片方だけ得を語る
   *   非対称は、戻した user が「＋ × が消えた」と驚く形で表に出る。
   */
  return from === 'markdown'
    ? '本文を CSV の表に書き換える(式が使えます)'
    : '本文を Markdown の表に書き換える(よそへ貼りやすい形。式は使えなくなります)';
}

/**
 * 🔴 **「▾」の小窓に出す、表の 1 行目の見出しの切り替え**(#1662 3。Gemini 裁定 = #1163 依頼 48 の 3 = A)。
 *
 * ⚠ 形を変えない(CSV の表のまま、旗だけ変える)。押す前に「何が起きるか」を言う:
 *   見出しにすると 1 行目が見出しの行になり、列を押して並べ替えられる。やめると 1 行目も普通の行になる。
 * @param on 見出しにするか(`false` = やめる)
 */
export function tableHeaderPickLabel(on: boolean): string {
  return on
    ? '1 行目を見出しにする(1 行目を押すと、その列で並べ替えられます)'
    : '見出しをやめる(1 行目も普通の行になります)';
}

/**
 * 🔴 **見出し・本文のメニューの項目に添える近道**(#587 改善 C 案 2)。
 *
 * ⚠ 行のメニューの 9 項目は説明欄(C-3)を持つが、見出しの 3 項目・本文の項目には何も
 *   添えていなかった ──「ここから編集する」は `Ctrl`+クリック、「ここに追記する」は
 *   `Alt`+クリックで同じことができる(マニュアル「追記欄」)のに、メニューからは知りようがない。
 *   右クリックは「近道を知らない人の入口」なので、**そこで近道を教える**のがいちばん効く。
 * 🔑 字はメニューの各項目の**右に薄く**出す(`context-menu.ts` の `data-pkc-shortcut`)。
 *   説明欄(C-3)とは両立する ── 見出しのメニューに説明欄は出ないまま。
 * ⚠ 綴りは `chordLabel` の作法に揃える(`Ctrl + N` / mac は `⌘`)。修飾キー + クリックは
 *   鍵の割当ではないので `keymap` には無く、**ここで組む**。鍵の割当がある項目
 *   (`cycle-read-columns`)は**いまの第 1 割当**を引く ── user が変えれば字も変わる
 *   (`applyShortcutHints` と同じ向き。直書きすると mac と割当変更の 2 方向で嘘になる)。
 *
 * @param ctx.mac mac の綴り(`⌘` / `⌥`)にするか
 * @param ctx.chord 命令 id → いまの第 1 割当の綴り(無ければ `null`)。adapter の
 *   `chordHint` を渡す ── features 層は割当の台帳を持たない
 * @returns 近道の字。⚠ 無いものは**空文字**(呼び側は属性を付けない ── 空の欄を出さない)
 */
export function menuShortcutFor(
  action: string,
  ctx: { readonly mac: boolean; readonly chord: (commandId: string) => string | null },
): string {
  if (action === 'edit-from-heading') return `${ctx.mac ? '⌘' : 'Ctrl'} + クリック`;
  if (action === 'append-at-heading') return `${ctx.mac ? '⌥' : 'Alt'} + クリック`;
  /**
   * 🔴 **`start-edit` の割当は `edit-entry`**(#1038 台帳③ C1)。
   * ⚠ `KEY_COMMANDS` の id はボタンの `action` と綴りが違う(`SHORTCUT_BUTTON` が
   *   逆引きする 1 組と同じ食い違い)── そのまま `ctx.chord('start-edit')` を呼ぶと
   *   一致する id が無く、字が空のまま出る(#1038 台帳③ の doc §10.3 が指摘した穴)。
   */
  if (action === 'start-edit') return ctx.chord('edit-entry') ?? '';
  return ctx.chord(action) ?? '';
}

/** 綴り → 字。⚠ 情報ペインはこちらを引く(並びは向こうが決める)。 */
export const ENTRY_ACTION_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  ENTRY_MENU_ACTIONS.map((a) => [a.action, a.label]),
);

/**
 * 🔴 **右の列で「書き出す ▾」の一覧に畳む書き出し系**(#1029 / #501。user 裁定 2026-11-03)。
 *
 * ⚠ 並びは右クリック(`ENTRY_MENU_ACTIONS`)の書き出し群の並びと同じ(その順に抜き出す ── 2 本目の並びを手で書かない)。
 * ⚠ 毎日使う主要操作(参照・リンク・Markdown のコピー / 別のウィンドウ / 履歴 / ゴミ箱)は含めない ── 1 クリックの常設ボタンのまま。
 * 🔑 `this-folder`(フォルダのバックアップ)は group が違うが書き出し系なので含める。
 */
export const INSPECTOR_EXPORT_MENU_ACTIONS: readonly string[] = ENTRY_MENU_ACTIONS.filter(
  (a) => (a.group === 'export' || a.group === 'this-folder') && a.menuOnly !== true,
).map((a) => a.action);

/**
 * 🔴 **綴り → 塊の綴り**(#1029 段 C)。⚠ **情報ペイン(`inspector.ts`)はこちらを引く**
 * ── `group('copy')` のように塊の名前を直書きしない(この file が字の正本になる。§7)。
 * `entryMenuActions()` の返り値にも同じ `group` が乗るので、右クリックの見出しは
 * そちらから引く(この表は「常に全部出す」情報ペイン専用)。
 */
export const ENTRY_ACTION_GROUPS: Readonly<Record<string, string | undefined>> = Object.fromEntries(
  ENTRY_MENU_ACTIONS.map((a) => [a.action, a.group]),
);

/**
 * 🔴 **名前の全角換算の桁数**(#1029 段 C 手 2)。⚠ **ASCII = 1 / それ以外 = 2**
 * (design doc §2.1 規則 1 と同じ数え方)。
 */
export function entryActionLabelWidth(label: string): number {
  let w = 0;
  for (const ch of label) w += ch.codePointAt(0)! <= 0x7f ? 1 : 2;
  return w;
}

/** 幅の段。⚠ **2 つだけ**(#1029 段 C 手 2「段を 3 つ以上にしない」)。 */
export type EntryActionWidthTier = 'short' | 'long';

/**
 * 🔴 **幅は「段」で受ける**(#1029 段 C 手 2)。
 *
 * ⚠ 固定幅にはしない ── これは**下限を選ぶだけ**の関数で、実際の描画は
 *   CSS の `min-width: max(<段>, max-content)` が持つ(名前が段より長ければ
 *   `max-content` が勝つので、字が切れる事故(2026-08-27「+ ノート」が
 *   「+ ノ」に切れた)は起きない)。
 * 🔑 境目は全角 4 字(8 桁)── ここ以下は**短い段**、それを超えるものは**長い段**
 *   (design doc §2.2 の「短 ≤ 8 桁 / 長 ≤ 12 桁」と同じ境目)。
 */
export function entryActionWidthTier(label: string): EntryActionWidthTier {
  return entryActionLabelWidth(label) <= 8 ? 'short' : 'long';
}

/** `data-pkc-width` の属性名。⚠ CSS と unit はこの名前で見る。 */
export const ENTRY_ACTION_WIDTH_ATTR = 'data-pkc-width';

/**
 * 🔴 **押せる操作の説明 ── ここも字の正本**(#587 改善 C-1)。
 *
 * ⚠ 元は `inspector.ts` に在った ── だから**情報ペインの 11 個は全部説明を持つのに、
 *   右クリックの 9 個は 9 個とも空**だった(実測 2026-08-29)。**同じ字・同じ操作**である。
 * 🔑 右クリックは「右の列を畳んだ人のための 2 本目の道」(マニュアル「ペインの表示と幅」)なので、
 *   **説明が要るのはむしろこちら**である。
 *
 * ⚠ `write-back-file` だけは行き先(ファイル名)が入るので {@link entryActionHint} が作る。
 *
 * 押せる操作の説明。⚠ **1 か所に持つ** ── 器を組む所と値を入れる所に別々に
 * 書くと、片方だけ古くなる(この repo が何度も踏んでいる形)。
 */
/**
 * 🔴 **説明 1 件の上限(字数)**(#587 C-3。user 裁定 2026-08-30「一度推奨で入れて、使用感をテストしたい」)。
 *
 * ⚠ 右クリックのメニューは、指している項目の説明を**いちばん下の 2 行の欄**に出す
 *   (`render/context-menu.ts`)。欄の幅は 22rem(全角 28 字 × 12px)なので、2 行に収まるのは
 *   **56 字まで** ── 超えた分は切れて読めない。`tests/features/entry-actions.test.ts` が全件 pin。
 * ⚠ 情報ペインの tooltip も**同じ字**を出す(出所 1 か所)── 短くした文言はそちらにも効く。
 */
export const ENTRY_ACTION_HINT_MAX = 56;

export const ENTRY_ACTION_HINTS: Readonly<Record<string, string>> = {
  /**
   * 🔴 **付箋**(#685 段②)。⚠ 「何枚でも」を書く ── 1 枚しか開けないと
   *   思われると、押す前に諦める(user の要望は「マルチで」である)。
   */
  // 🔴 ブックマーク(#1377)。⚠ 帯の在りかを言う ── 入れた後に「どこへ入ったか」が分かる
  'bookmark-note-add': '2 ペインのブックマークに並べます(そこから押すと、このノートを開けます)',
  'bookmark-note-remove': '2 ペインのブックマークから、このノートを外します(ノートは消えません)',
  'pin-note': 'このノートを左のペインの一覧の上に固定します(いつでも 1 押しで開けます)',
  'sync-select-entry': 'このエントリを、他の端末との同期対象にします(選んだエントリだけ同期しているとき)',
  'sync-unselect-entry': '同期対象から外します。ノートは消えず、他の端末のノートも削除されません',
  'sync-ai-share-entry': 'このノートを AI ピア連携の置き場へ書き出す範囲に含めます(端末間の同期の範囲とは別)',
  'sync-ai-unshare-entry': 'AI ピア連携の範囲から外します。ノートは消えず、AI の側のノートも削除しません',
  'unpin-note': '一覧の上の固定から、このノートを外します(ノートは消えません)',
  'note-label-set': '8 色からこのノートの色ラベルを選びます(左のペインの行の左端に線が出ます)',
  'note-label-clear': 'このノートの色ラベルを外します(ノートは消えません)',
  'open-note-window':
    'このノートだけを別のウィンドウで開きます(何枚でも開けます。閉じれば消えます)',
  'open-note-new-tab': '今のタブはそのままに、このノートを新しいタブで開きます(タブの × で閉じられます)',
  // 🔴 **左の列の道具 4 つ**(#632 段①)。⚠ 字は `shell.ts` のボタンの `title` と
  //    **同じ意味**にする ── 同じ操作に 2 通りの説明を作らない
  'attach-file': 'ファイルを選んで、添付として開いているノートの本文に入れます',
  'start-audio-capture': 'マイクで録音して、このノートに入れます',
  'start-screen-capture': '画面を録画して、このノートに入れます',
  'start-timer': 'このノートの作業時間を計ります(止めると本文に書きます)',
  'export-entry': 'このノートの本文・添付・履歴(過去の版)を保存します(.pkc3-notes.zip)。取り込み直せます',
  // 🔴 **`export-entry` との違いを説明で言い切る**(#400 段④ と同じ作法)──
  //    どちらも「1 ノートを 1 file にする」ので、**何が違うか**を書かないと選べない
  'export-entry-html':
    'ブラウザで開いて読める閲覧用 HTML にします。PKC3 へ取り込み直せません',
  // ⚠ **画面で起きることで書く**(user 指示 2026-08-21)── 「配下を再帰収集」ではなく
  //    「中に入っているものごと」。⚠ **外へ繋がる関連が落ちる**ことも先に言う
  'export-folder':
    '中の本文・添付・履歴を保存します(.pkc3-notes.zip)。取り込み直せます。外へのつながりは入りません',
  'export-folder-site':
    '中のノートと添付・HTML のツールを zip にまとめます。展開して index.html で読めます',
  // 🔴 **実装に合わせる**(2026-08-18)。直す前は「この版では画像は入りません」と
  //    書いてあったが、画像も図もグラフも**入る**(`features/export/docx.ts` の VML /
  //    `svg-emf.ts` のベクタ)。マニュアル(§5)もお知らせ 2 件も「入る」と言っており、
  //    ⚠ **画面の説明だけが古いまま user に嘘をついていた**(押すのを諦めさせる向き)。
  // ⚠ **起きることと、入らない物を先に言う**(押してから「添付が無い」と思わせない)
  'export-entry-srt':
    '文字起こしの行(0:15 こんにちは)を、字幕ファイル(.srt)で保存します。終わりの時刻は次の行の始まりです',
  'export-entry-markdown':
    '本文をそのまま .md ファイルで保存します。添付は入りません(バックアップなら入ります)',
  // 🔴 **起きることを先に言う**(user 指示 2026-08-21)── file は落ちず、クリップボードへ入る。送るのは user
  'copy-entry-mail':
    '件名と本文を、メールに貼れる字にしてコピーします。別のノートの章は中身に展開されます',
  // 🔴 起きることを先に言う(#2132)── 紙の見た目の PNG がクリップボードへ入る。入らない物(外部の画像・HTML のツール)も先に言う
  'copy-entry-image':
    '印刷と同じ見た目(白い紙)の PNG にしてコピーします。外部の画像と HTML のツールは枠になります',
  'export-entry-png':
    '印刷と同じ見た目(白い紙)の PNG で保存します。改ページ(+++)があれば、つなぐか ZIP かを選べます',
  'export-entry-docx':
    'Word 文書(.docx)で保存します。取り込み直せません(画像も、図はベクタで、グラフは絵で入ります)',
  // ⚠ **切れ方を先に言う**(user 指示 2026-08-21「画面で何が起きるかで書く」)──
  //    押してから「なぜ 12 枚もあるのか」と思わせない
  'export-entry-pptx':
    'PowerPoint で保存します。板だけ取り込めます。# が扉、## ### と --- でスライドが切れます',
  // ⚠ **起きることを書く**(user 指示 2026-08-21「画面で何が起きるかで書く」)──
  //    押すと**ブラウザの印刷画面**が開く。PDF にするかはそこで user が選ぶ
  'export-entry-pdf':
    '印刷用に整えてブラウザの印刷画面を開きます。そこで「PDF として保存」を選べます',
  // 🔴 **押すと外へ通信する**ことを先に言う(user 指示 2026-08-21「画面で何が起きるかで書く」)
  //    ⚠ 「取り込みます」だけだと、**押した瞬間に相手のサーバーへ要求が飛ぶ**ことが読めない
  'adopt-external-images':
    '本文の外部の画像を読んで添付にします。押すと外へ通信します。読めなかったものは元の URL のままです',
  // 🔴 **2026-08-29 に足した 2 つ** ── それまで `ACTION_TITLES` に鍵が無く、
  //    loop の `?? ''` で **tooltip が空**のまま配っていた(説明を書いた行は在ったが、
  //    その loop に上書きされて一度も出ていない)。⚠ 字が同じ `copy-` が 2 つ並ぶので、
  //    **何が写るか**を書き分けないと選べない
  'copy-entry-ref':
    'このノートの参照をコピーします。別のノートの本文に貼ると、押して飛べます',
  // 🔴 **参照との違いを先に言う**(2026-10-11)── 貼る先が違う(本文 / ブラウザ・メール)
  'copy-entry-link':
    'このノートのリンクをコピーします。ブラウザやメールに貼ると、この PKC のこのノートが開きます',
  'copy-asset-link':
    'この添付のリンクをコピーします。ブラウザやメールに貼ると、この PKC のこの添付が開きます',
  'copy-plain-markdown':
    'PKC3 独自の記法を外した素の Markdown としてコピーします。他のツールへ貼るための形です',
  /**
   * 🔴 **スタックに載せる**(#633 段①。user 裁定 2026-09-02 設問 3 = A)。
   * ⚠ 帯の名前(スタック)と押す字を**同じ語**にする ── 違うと、帯に並んだ物と
   *   押した物の対応が読めない。説明は**押した後に画面で起きること**で書く。
   */
  'pin-split': '一番上に載ってスタックに出ます。上のバーに並び、押せば一番上へ戻せます',
  // 🔴 保存したスタックを載せる(#633 段③)── 積む(入れ替えない)ことと、消えた物の扱いを先に言う
  'stack-load': 'このノートに並んだリンク先を、いま横に出ている物の上に追加します(消えた物は数えて表示します)',
  // 🔴 **本文の上のボタンと同じ字**(#1038 台帳③ C1)── 押した後に起きることは同じ
  //    (題名欄 + 編集を保存する / 編集をやめる が出る)ので、説明も揃える
  'start-edit': 'このノートの編集に入ります(題名の欄と「編集を保存する」「編集をやめる」が出ます)',
  'show-history': '過去の版を一覧します',
  // ⚠ **行き先は画面に在る名前で書く**(2026-08-29 の動線レビュー)── 直す前は
  //    「フォルダ画面」と書いていたが、**その名前の画面は無い**(タブの字は「フォルダ」で、
  //    `browse.ts` は「場所の名前にしない」と宣言している)。⚠ 消した直後のいちばん
  //    焦っている場面で、案内された先に戻す物が無い ── しかも 2 ペインには
  //    **同じ名前で逆の操作**(選んだ物をゴミ箱へ入れる)が在る。
  //    🔑 字はマニュアル「フォルダで整理する」に揃える。
  'open-trash': '左のペインを「フォルダ」にして、ゴミ箱の中身を出します',
  'delete-entry': 'ゴミ箱へ移します(左のペインの「フォルダ」タブの中のゴミ箱から戻せます)',
  /**
   * 🔴 **表の形を変える 2 つ**(#708 段②)。⚠ **何が変わるか**を書く ──
   *   csv の表は升を押して打てるが、markdown の表は本文の字をそのまま読める。
   *   どちらが欲しいかは user が決めるので、**得る物**を 1 つずつ言う。
   */
  'table-to-csv': 'この表をセルごと押して打てる形にします。⚠ 桁揃え(:---)は CSV に書けないので落ちます',
  'table-to-markdown': 'この表を Markdown の表(| … |)にします。式は入れられません',
  // 🔴 **画像の大きさ・寄せ**(#1640 ③)。⚠ 本文の何が変わるかを言う(画像の直後に {w=50% align=center} を書く)
  'image-width': '本文の幅に対する割合で、この画像の幅を決めます。画像の直後に {w=50%} のように書き込まれます',
  'image-align': 'この画像を本文の左・中央・右に置きます。画像の直後に {align=center} のように書き込まれます',
  // 🔴 **ブロックを 1 つ動かす**(台帳 #1852 束 S1、依頼 238)。⚠ 動かした直後の戻し方を言う
  'move-block-step':
    'このブロック(段落・見出しの章など)を、本文の中で1つ上か下へ動かします。動かした直後は「元に戻す」で戻せます',
  // 🔴 **リストを丸ごとそろえる 2 つ**(#1173)。⚠ 入れ子の項目も動くことと、動かない物・戻し方を先に言う
  'task-run-open':
    'このリストのチェック(入れ子の分も)をすべて外します。繰り返しの項目は触りません。履歴から元へ戻せます',
  'task-run-done':
    'このリストのチェック(入れ子の分も)をすべて付けます。繰り返しの項目は触りません。履歴から元へ戻せます',
  // 🔴 **チェック項目 1 つの日付**(#426 段②)。⚠ 行末に書かれる字と、戻し方を言う
  'task-item-date-today':
    'この項目の行末に今日の日付(@2026-10-26)を書きます。日付があれば書き換えます。履歴から戻せます',
  'task-item-date-tomorrow':
    'この項目の行末に明日の日付(@2026-10-27)を書きます。日付があれば書き換えます。履歴から戻せます',
  'task-item-date-clear':
    'この項目の日付(@2026-10-26 の形)を行から消します。項目は残ります。履歴から戻せます',
  // 🔴 **左の列の行からの整理 3 つ**(#215)。⚠ どれも**画面で起きること**で書く
  //    (user 指示 2026-08-21)── 「改名モードへ遷移」ではなく「入力欄が出る」
  'rename-entry-begin': '行の題名の所に入力欄が出ます。Enter で確定、Esc でやめます',
  'move-to-folder': 'フォルダの一覧から移動先を選びます。選択が複数あれば、その全部を移します',
  'duplicate-entry': '同じフォルダに「題名 (コピー)」を作ります。本文・タグ・添付は引き継ぎ、つながりと履歴は引き継ぎません',
  'create-in-folder': 'このフォルダの中に新しいノートを作って、そのまま編集に入ります',
  // 🔴 種類を変える(台帳 #1852 I2 / 依頼 157)。⚠ 本文が変わらないことと、戻し方を先に言う
  'change-entry-kind':
    'ノートとログを入れ替えます。本文は変わらず、追記の足し方が変わります',
};

/**
 * その操作の説明。⚠ **行き先が入る物だけ、ここで作る**。
 *
 * ⚠ `write-back-file` を静的な字にすると、**どのファイルへ書き戻すのかが読めない**
 *   ── 押す前に確かめられない(上書きは取り消せない)。
 */
/**
 * 🔴 **長い名前は真ん中を省く**(#587 C-3 の着地後レビュー)。
 *
 * ⚠ 頭だけ残すと**拡張子が消える**(`.docx` なのか `.md` なのかが読めない)。
 * ⚠ 尻だけ残すと**どの文書か分からない**。だから両端を残す。
 */
function middleEllipsis(name: string, max: number): string {
  if (max <= 1 || name.length <= max) return name;
  const head = Math.ceil((max - 1) / 2);
  return `${name.slice(0, head)}…${name.slice(name.length - (max - 1 - head))}`;
}

/**
 * `write-back-file` の説明のうち、ファイル名以外の固定部分(字数を数えるため空で組む)。
 *
 * 🔴 **「元の内容は戻せません(押すと確かめの窓が出ます)」を足した**(#587 改善 C 案 1)。
 * ⚠ 直す前の「…上書きします」だけでは、**取り消せないこと**と**押した瞬間に上書きされる
 *   わけではないこと**(確かめの窓が挟まる ── `main.ts` の `writeBackFile` が `ask` する)
 *   の 2 つが読めなかった。押すのを怖がる人と、怖がらずに押す人の両方に要る字である。
 * ⚠ 上限は 2 行 = `ENTRY_ACTION_HINT_MAX`(56 字)。裁定の字を「開いた元のファイル()を、
 *   このノートの内容で」に足すと固定部分だけで 53 字になり、**ファイル名に 3 字しか残らない**
 *   (`.docx` すら出ない)。🔑 だから頭を「元のファイル()を上書きします」へ縮めた ──
 *   何を上書きするか(名前)と、戻せないこと、確かめの窓の 3 つが全部 2 行に収まる
 *   (固定 40 字 / 名前に 16 字)。「このノートの内容で」は操作の名(書き戻す)が既に言っている。
 */
const WRITE_BACK_FRAME = '元のファイル()を上書きします。元の内容は戻せません(押すと確かめのウィンドウが出ます)';

/**
 * 🔴 **フォルダを選んだまま書き出しても、中のノートは入らない**(#1163 依頼 53-1 = A)。
 * 押すと出るのはフォルダ自身(説明文だけ)の 1 件なので、5 つの書き出しは押せなくして理由を先に見せる。
 * ⚠ 右クリックや操作を探すから来ても同じ字で断る(書き出し側の門が `FOLDER_EXPORT_NOTE` を使う)。
 * 🔑 中身ごと出せるのは「このフォルダをバックアップ」だけ。
 */
export const FOLDER_EXPORT_BLOCKED_ACTIONS: ReadonlySet<string> = new Set([
  'export-entry-html',
  'export-entry-docx',
  'export-entry-pptx',
  'export-entry-pdf',
  'export-entry-markdown',
  'export-entry-srt',
  // 🔴 メール下書きも同じ(#1459 段②)── フォルダ自身の説明文しか入らない
  'copy-entry-mail',
  // 🔴 画像の 2 つも同じ(#2132)── フォルダ自身の説明文しか描けない
  'copy-entry-image',
  'export-entry-png',
]);

export const FOLDER_EXPORT_NOTE = 'フォルダの中のノートは入りません。1 件ずつ選んでから書き出してください';

export function entryActionHint(action: string, ctx: EntryMenuContext): string {
  if (ctx.archetype === 'folder' && FOLDER_EXPORT_BLOCKED_ACTIONS.has(action)) return FOLDER_EXPORT_NOTE;
  // 🔴 選択同期(#2066 段 5-B)── フォルダは「配下も」と言う(押すと何が運ばれるかを先に読ませる)
  if (action === 'sync-select-entry' && ctx.archetype === 'folder') return 'このフォルダ配下のエントリを、まとめて他の端末との同期対象にします';
  if (action === 'sync-ai-share-entry' && ctx.archetype === 'folder') return 'このフォルダの中のノートを、まとめて AI ピア連携の範囲に含めます';
  if (action === 'write-back-file') {
    /**
     * 🔴 **この 1 件だけ上限の門の外に在った**(#587 C-3 の着地後レビュー)。
     * ⚠ 表(`ENTRY_ACTION_HINTS`)に無く**その場で組む**ので、全数の上限検査に
     *   一度も当たっていなかった。固定部分が 28 字なので、**名前が 28 字を超えると
     *   3 行目**に落ち、`-webkit-line-clamp: 2` で切れる ── 切れるのは末尾、つまり
     *   「**上書きします**」という、**取り消せない操作だと言っている当の部分**である。
     * 🔑 だから名前のほうを縮める(頭と尻を残す)── 言うべきことは必ず残る。
     */
    const room = ENTRY_ACTION_HINT_MAX - WRITE_BACK_FRAME.length;
    return `元のファイル(${middleEllipsis(ctx.linkedFile ?? '', room)})を上書きします。元の内容は戻せません(押すと確かめのウィンドウが出ます)`;
  }
  return ENTRY_ACTION_HINTS[action] ?? '';
}
