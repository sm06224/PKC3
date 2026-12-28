/**
 * 右の付随情報ペイン(P8)。
 *
 * 🔑 **1 画面で完結**(user 指示 2026-08-03。業務画面の作法)── いま選んでいる
 * ものの**素性**と、それに**対する操作**を、本文の隣に常時置く。
 * 以前は素性を見る面が無く、操作は本文の上のツールバーに集約されていて、
 * **編集に入ると両方消えて** textarea 1 枚になっていた。
 *
 * ⚠ ここは**読むだけ**ではない ── 「操作は対象の隣」に従い、その entry に
 * 対する操作(書き出す・履歴・削除)はここが持つ。
 * ⚠ frontmatter を直に編集させる面(user 指示「基本は UI 導線ありき」)は
 * 次の段。この段では**素性を見せて、操作を隣に戻す**ところまで。
 *
 * ─────────────────────────────────────────────
 * 🔴 **器を捨てない。値だけ差し替える**(2026-08-06)。
 *
 * 直す前はこの面が「断面指紋が変わったら `region.textContent = ''` して全部
 * 作り直す」形だった。それで **user が押そうとしているボタンを捨てていた**:
 *
 * - 保存すると storage worker の ack が**遅れて**届き、`ENTRY_STAMPED` が
 *   `entryMetas` の meta を**必ず新しい参照**で差し替える(`app-state.ts` の
 *   `new Map(...).set(lid, {...meta, updatedAt})`)── 参照比較の指紋が外れる
 * - その瞬間にこの面が丸ごと作り直され、`show-history` / `delete-entry` の
 *   `<button>` は**別の node** になる
 * - binder は委譲 + `closest` で拾い、**`root.contains(el)` を通らない target を
 *   黙って捨てる** ── 保存直後に「履歴」を押すと**無言の dead click** になる
 * - しかも出している時刻は**日付だけ**なので、同日中の保存では作り直した結果が
 *   **byte 同一**。つまり「同じ絵を描き直すために、押される寸前のボタンを捨てて」いた
 *
 * ⚠ これは PKC2 の失敗と同型である ── 「編集のたびに一覧を全行作り直す」。
 *   PKC3 は**一覧は直した**(`sidebar.ts` が lid キーで node を使い回す)のに、
 *   P8 で後から生えたこの面が同じ罠を再発明していた。しかもこちらは**ボタンを
 *   持つ面**なので、体感だけでなく**操作が落ちる**ぶん悪い。
 *
 * 🔑 **指紋を廃した**のも意図である ── 「指紋の次元を足し忘れて古い値を出す」
 * バグ族を 2 回踏んでいる(`lastLink` 2026-08-05 / `lastRelations` 2026-08-06)。
 * **毎回値を計算して、違うものだけ書く**なら、その族は原理的に発生しない。
 * ⚠ 器を組み直すのは**形が変わるときだけ**(選択の有無 / 「書き戻す」の有無)。
 */
import { blockedActionNote, bodyLoadFailed, noteLayoutBlockReason, type AppState } from '@adapter/state/app-state';
import type { EntryMeta } from '@core/model/entry-meta';
import { ScrollMemory } from './scroll-memory';
import { hasTranscriptCues } from '@features/asr/srt';
import { archetypeLabel } from '@features/flavor/archetype-label';
import { candidateText, countTitles } from '@features/relation/target-label';
import { formatEntryLink } from '@features/entry-ref/entry-ref-format';
import { ACTION_ICONS, iconButton, markIconOnly, markVariant, menuCaret } from './icons';
import { BAR_STD_ATTR, installBarOverflow, MENU_LABEL_ATTR } from './bar-overflow';
import { hintTitle } from './shortcut-hint';
import { setTagKey, tagColorControls } from './tag-color';
import { COLLECTION_COMMANDS, COLLECTION_PANE_COMMANDS } from './commands';
import { appSyncEnabled } from './sync-enabled';
import { readBundle } from '@adapter/platform/portable-boot';
import { INSIDE_BUNDLE_REFUSAL } from '@adapter/ui/actions/export-portable';
import { windowFolderWritePicker } from '@adapter/platform/md-folder-export';
// ⚠ 日付の切り方は `features/datetime/stored-date` が正本(一覧の行と共有)。
//    ここで独自に parse していた頃は、一覧に日付を出すときに規則が 2 つに増えた
import { formatStoredDate, formatStoredMinute, storedInstantIso } from '@features/datetime/stored-date';
import { humanBytes } from '@features/human-bytes';
import { mimeLabel } from '@features/asset/mime-label';
import { readAttachmentMeta } from '@features/flavor/attachment-flavor';
// 居場所の解決は `features/relation/tree` が正本(ファイラの帯・パンくずと共有)
import { sameTag } from '@features/flavor/tags';
import { foldText } from '@features/filter/fold-text';
import { collectEntryTags } from '@features/flavor/entry-tags';
import { extractHeadingsFromMarkdown } from '@features/markdown/markdown-toc';
import { requestInspectorTocSpy } from './inspector-toc-spy';
import { stripComments, preprocessHeadingNumbers } from '@features/markdown/markdown-render';
import { extractHeadingNumberConfig } from '@features/markdown/document-globals';
import { countDrawnTasks } from '@features/markdown/task-drawn';
import { listAssetUses, type AssetUse } from '@features/asset/asset-refs-in-body';
import { frontmatterProblem, parseFrontmatter } from '@features/markdown/frontmatter';
import { readScheduleOwner } from '@features/schedule/schedule-keys';
import { contactLidFor } from '@features/schedule/owner';
import { externalImageUrls } from '@features/asset/inline-url-adopt';
import { cheapGraphemeCount, countGraphemes, formatBodyStatsFor, formatTaskProgress } from '@features/stats/body-stats';
import { estimateReadingTime, type ReadingTimeEstimate } from '@features/markdown/reading-time';
import {
  CREATABLE_KINDS,
  RELATION_LABELS,
  STRUCTURAL,
  relationLabel,
} from '@features/relation/kinds';

/** 相手の候補に出す上限。⚠ 超えたぶんは**件数を書く**(黙って切らない)。 */
export const RELATION_CANDIDATE_MAX = 200;
/**
 * 編集中に操作の帯の直上へ出す 1 行(#715)。
 * 🔑 **綴りと使い分けは `app-state.ts` の 1 か所**(#761 で寄せた)── 左の列の
 *   「+ ノート」も同じ字で言うので、ここに 2 本目を持たない(CLAUDE.md §7)。
 * ⚠ ここの再輸出は**呼び側の import を変えないため**だけに在る。
 */
export { EDITING_NOTE } from '@adapter/state/app-state';
import { buildStructuralChildrenIndex, getAncestorFolders, resolveCanonicalParents } from '@features/relation/tree';
import { BODY_LINK_KIND, RELATION_MAP_DEPTH, renderRelationMap } from './relation-map';
import { bodyLinkTargets } from '@features/entry-ref/body-links';
import {
  ADOPT_IMAGES_LABEL,
  adoptImagesLabel,
  ENTRY_ACTION_GROUPS,
  ENTRY_ACTION_LABELS,
  ENTRY_ACTION_WIDTH_ATTR,
  entryActionHint,
  FOLDER_EXPORT_BLOCKED_ACTIONS,
  INSPECTOR_EXPORT_MENU_ACTIONS,
  entryActionWidthTier,
} from '@features/entry-actions';
import { STACK_ARCHETYPE } from '@features/flavor/stack-flavor';
import { canChangeKind } from '@features/flavor/kind-change';
import { setTipTitle } from './tooltip';
import { ensureNoteLayoutControls, ensurePageLayoutFold, noteLayoutSummary, paintNoteLayoutControls } from './note-layout-controls';
import { EMPTY_NOTE_LAYOUT, noteLayoutApplies, readNoteLayout, type NoteLayoutSpec } from '@features/page-layout';
import { selectiveActive, SELECTIVE_ADD_LABEL, SELECTIVE_OUTSIDE_LABEL, SELECTIVE_REASON_LABELS, SELECTIVE_REMOVE_LABEL } from '@features/sync/selective-view';
import { isReservedSyncLid } from '@features/sync/sync-guard';
import { tallyKinds } from '@features/entry-kind-count';

/** 素性の行(`data-pkc-field` → 値を入れる `<dd>`)。 */
type Rows = Map<string, HTMLElement>;
/** 操作の行(`data-pkc-action` → その `<button>`)。 */
type Buttons = Map<string, HTMLButtonElement>;

/**
 * 器の**形**。これが変わるときだけ組み直す。
 * ⚠ 形に入れるのは「**要素が在るか無いか**」だけ ── 値は形ではない。
 */
type Shape = 'empty' | 'entry' | 'entry+link';

/** 値が変わっていなければ DOM に触れない(触ると text node が差し替わる)。 */
function setText(el: HTMLElement, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

/** 属性も同じ ── 同じ値の再代入で mutation observer を起こさない。 */
function setAttr(el: HTMLElement, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/**
 * 🔴 **本文を待っている間、場所だけ取っておく印**(フル smoke で「その他 ▾」の押しが外れた件、2026-11-21)。
 *
 * ⚠ ノートを選んだ直後は本文がまだ届いていない。その間に「担当」の行・タグを打つ欄・字数の行を**畳む**と、
 *   本文が届いた瞬間に行が差し込まれ、下の操作の帯(「その他 ▾」)が約 100px 押し下げられる
 *   (1440x900 で 575 → 483 → 583px と跳ねるのを実測)。選んですぐ押すと、押した所に別の物が来ている。
 * 🔑 だから畳まずに**場所を取ったまま見せない**(CSS の `visibility: hidden`)── 「無し」と嘘をつかず、
 *   `inert` で押させも焦点も取らせもしない(押しても何も起きない口を作らない)。届いたら外す。
 * ⚠ 本文を持たない形(フォルダの担当など)・書けない理由がある形(編集中のタグ欄)は、いままでどおり畳む ──
 *   届かない物のために空き地を作らない。
 */
export const PENDING_ATTR = 'data-pkc-pending';
function setPending(el: HTMLElement, on: boolean): void {
  if (el.hasAttribute(PENDING_ATTR) === on) return;
  el.toggleAttribute(PENDING_ATTR, on);
  el.toggleAttribute('inert', on);
}

/**
 * 押せないボタンに乗せたときの字(C11 / #1045)── 何をするボタンかの 1 行の下に、
 * 押せない理由を**そのまま**置く。
 * ⚠ **括弧で包まない** ── 理由の字({@link blockedActionNote})が自分で括弧を
 *   持つので、包むと「名前を変える(編集中は使えません(保存するか…))」の
 *   二重の括弧になる。⚠ 字は**列の上の 1 行と 1 文字も違わない**(同じ関数の値)。
 */
function withBlockedNote(base: string, note: string): string {
  return `${base}\n${note}`;
}

/** 編集中、打鍵が止まってからこの面の本文走査をやり直すまでの待ち(ms)。 */
const SCAN_DEBOUNCE_MS = 250;

/**
 * 🔴 **「書き出す ▾」の字と説明**(#1029 / #501)。⚠ 字は filer の選択バーの「書き出す ▾」と同じ形。
 * 説明は押す前に「何が入っているか」を言う(一覧の中身は選んだノートで変わる)。
 */
export const EXPORT_MENU_LABEL = '書き出す';
/** 🔴 右の列の常用 4 つ目「その他」(#1982 段 1)。残りの操作を 1 つの一覧に畳む。#2177 段 2 でアイコン(⋯)だけにした。 */
export const INSPECTOR_MORE_LABEL = 'その他';
/**
 * 🔴 **右の列の常用ボタンの名前**(#2177 段 2。標準書 §4.3)── 「編集」は見える字(2 字)、ほかはアイコンだけで名前は `aria-label`。
 *   説明(`title`)は「名前: 起きること」。⚠ 字の正本(`ENTRY_ACTION_LABELS`)は右クリックと共有のまま ── ここは名前を引くだけ。
 */
const INSPECTOR_EDIT_LABEL = '編集';
/** 一覧の中での名前(次の一覧が開く物は「…」。標準書 §4)。 */
const EXPORT_MENU_ITEM_LABEL = '書き出す…';
const APP_MENU_ITEM_LABEL = 'アプリで開く…';
/** 根(何も選んでいないとき)の「その他 ▾」に入る元のボタン(書き出す ▾ には入れない。#2001 段 1)。 */
const COLLECTION_MORE_ACTIONS: ReadonlySet<string> = new Set(['export-structure']);
const COLLECTION_MORE_HINT = 'その他: 整理案を AI に頼むための操作(構成をコピー / 整理案を適用)の一覧を出します';
const INSPECTOR_MORE_HINT = 'その他: このノートのそのほかの操作(参照のコピー・書き出し・履歴・名前の変更・フォルダへ移す・複製・ゴミ箱へ移すなど)を選ぶ一覧を出します';
/**
 * 🔴 **「アプリで開く ▾」**(#1966 3-3。🟣 Gemini の裁定 = 案 B)── 開いているノートを、組み込みのアプリへ渡して開く一覧。
 * 中身は「差分マージで履歴と比べる」と、表データの添付のときだけ「SQL で開く」(組むのは binder の `open-app-menu`)。
 */
export const APP_MENU_LABEL = 'アプリで開く';
export const APP_MENU_HINT = 'このノートを、差分マージや SQL などのアプリで開きます';
const COLLECTION_EXPORT_MENU_HINT =
  '書き出す: コレクション全体の書き出し方(閲覧用 HTML / PKC3 入り HTML / PKC2 の HTML / Markdown / Markdown を PC のフォルダに書き出す(Chrome / Edge のみ))を選ぶ一覧を出します';
const EXPORT_MENU_HINT = 'このノートの書き出し方(バックアップ / 閲覧用 HTML / Word / PowerPoint / PDF / Markdown など)を選ぶ一覧を出します';

export class InspectorRenderer {
  /** 「居場所」の祖先の題名(#1087)。鍵は選択 lid と `entryMetas` / `relations` の参照。 */
  private chainMemo: {
    lid: string;
    metas: ReadonlyMap<string, EntryMeta>;
    relations: AppState['relations'];
    titles: string[];
  } | null = null;
  /** 関係の図を組んだときの入力(#1087)。同じなら組み直さない。 */
  private mapMemo: {
    box: HTMLElement;
    lid: string;
    metas: ReadonlyMap<string, EntryMeta>;
    relations: AppState['relations'];
    linkKey: string;
    drawn: number;
  } | null = null;
  /**
   * 🔴 **塗り直さなくてよい行の記憶**(#1087)。行ごとに「前回塗った入力(参照)」を持ち、同じなら
   * 行の DOM に触らない ── 打つたびに描き直す面で、見た目の変わらない行を `textContent = ''` から
   * 作り直していた(同じ node を毎回捨てて作る)。器を組み直したら手放す(`build`)。
   * ⚠ 鍵に入れるのは**その行の見た目を決める入力だけ**。入れ忘れると「入力が変わったのに古い行」になる。
   */
  private readonly rowDeps = new Map<string, readonly unknown[]>();
  private rowSame(name: string, deps: readonly unknown[]): boolean {
    const prev = this.rowDeps.get(name);
    return prev !== undefined && prev.length === deps.length && prev.every((d, i) => d === deps[i]);
  }
  /** 本文の分数の見積り(`imgCount` と同じ作り。字を鍵に 1 つ憶える)。 */
  private statsEstimate: { body: string; estimate: ReadingTimeEstimate; chars: number } | null = null;
  /** フォルダの「中身 N 件」(#1163 依頼 168)。親子の解決は全 relation を歩くので、同じ入力なら憶えておく。 */
  private childrenMemo: {
    lid: string;
    metas: AppState['entryMetas'];
    relations: AppState['relations'];
    n: number;
  } | null = null;
  /** 本文のリンク先(つながりの図の入力)。同じ作り。 */
  private linkTargets: { body: string; cid: string | null | undefined; to: string[] } | null = null;
  /** 組み終わった器の先頭(`region` に繋がっているかで生存を判定する)。 */
  private head: HTMLElement | null = null;
  private shape: Shape | null = null;
  private rows: Rows = new Map();
  private buttons: Buttons = new Map();
  /** 画面に出す常用(`visible`)── 説明を「名前: 起きること」で書く(#2177 段 2)。 */
  private readonly namedActions = new Set<string>();
  /** 「書き出す ▾」(#1029 / #501)。⚠ 一覧の項目の元(`buttons` の書き出し系)は隠した器に残し、押したときに binder が読む。 */
  private exportMenuBtn: HTMLButtonElement | null = null;
  /** 「アプリで開く ▾」(#1966 3-3)。 */
  private appMenuBtn: HTMLButtonElement | null = null;
  private moreMenuBtn: HTMLButtonElement | null = null;
  /** 相手の候補(#185)。⚠ 器は 1 度だけ組み、中身だけ差し替える。 */
  private candidates: HTMLDataListElement | null = null;
  /** 相手の候補の元(#1087)。欄に焦点が当たったとき `fillCandidates` が読む。 */
  private candidateSource: { metas: ReadonlyMap<string, EntryMeta>; relations: AppState['relations']; lid: string } | null = null;
  /**
   * 🔴 打った字で詰め直すための題名の一覧(#1087)。⚠ 打つたびに全ノートの題名を小文字へ直さない ──
   * 作り直すのは `metas` の Map が替わったときだけ(題名の一覧を持つ側の作法と同じ)。
   */
  private candidateIndex: {
    metas: ReadonlyMap<string, EntryMeta>;
    items: { lid: string; title: string; lower: string }[];
    /** 題名ごとの件数(自分を除く)。選んでいるノートが替わったら数え直す。 */
    counts?: Map<string, number>;
    countsFor?: string;
    /** 同じ題名が在るときだけ解く、ノート → 入っているフォルダ。 */
    parents?: Map<string, string>;
    parentsFor?: AppState['relations'];
  } | null = null;
  /** タグの候補(#494 段②)。⚠ 器は 1 度だけ組み、中身だけ差し替える。 */
  private tagCandidates: HTMLDataListElement | null = null;

  /** 関係を足す帯の部品(#513: 編集中に押せなくするために持つ)。 */
  private relAdd: {
    target: HTMLInputElement;
    kind: HTMLSelectElement;
    add: HTMLButtonElement;
  } | null = null;
  /** 「つながり」の行(`dd`)。つながりを追加する欄をこの中に置く(依頼 77-6 C)。 */
  private relDd: HTMLElement | null = null;
  /** タグを打つ欄の器(#494)。⚠ 打てない状況では**畳む**(押せない物を出さない)。 */
  private tagForm: HTMLElement | null = null;
  /** 編集中だけ出る 1 行(#715)。操作の帯の直上 ── 薄くなった理由と出口を字で置く。 */
  private editingNote: HTMLElement | null = null;
  /** 同じノートに戻ったら同じ位置へ(P8 段⑫。溢れるのは題名が長いときだけ)。 */
  private readonly scroll: ScrollMemory;
  /** いま出しているノート。⚠ **切り替わったときだけ**スクロールを触る。 */
  private shownLid: string | null = null;
  /**
   * 🔴 **外部画像の枚数を憶えておく**(#264 段①)。
   *
   * ⚠ この面は**状態が動くたびに render する**(指紋を持たないのが意図 ──
   *   file 冒頭)。`scanLinks` は本文を 1 文字ずつ読む状態機械なので、
   *   **実測: 10KB=0.57ms / 100KB=1.37ms / 1MB=15.9ms**(node 実測 20 回平均)
   *   ── 大きいノートを開いている間、保存の ack が届くたびに 16ms 払うことになる。
   * 🔑 憶えるのは**本文そのもの**である ── `openBody` の器は
   *   `{...ob, persisted}` で作り直されるが、`body` の文字列は同じ物が渡る。
   *   ⚠ lid で憶えると、同じノートを書き換えたときに古い枚数が残る。
   */
  private imgCount: { body: string; count: number } | null = null;
  /** ページ設定の選択欄の控え(本文が同じなら前書きを読み直さない ── v4.0 Phase 1 / PR-03)。 */
  private layoutOf: { body: string | null; spec: NoteLayoutSpec } | null = null;

  /**
   * 🔴 **チェック項目の件数**(#1216)。`imgCount` と同じ作り ── 本文の字を鍵に憶え、
   * 描き直しのたびに行を走査し直さない。⚠ 本文が読めなくなったら手放す(常駐させない)。
   */
  private taskCount: { body: string; total: number; done: number } | null = null;
  /** 字幕ボタンを出すか(時刻つきの行が在るか)。鍵は本文の字(#1447)。 */
  private srtCues: { body: string; has: boolean } | null = null;

  /**
   * 🔴 **目次の見出しの列**(#1467 段 3-i)── `imgCount` と同じ作り。本文の字を鍵に憶え、同じなら
   * 抽出も目次の DOM も触らない。`body` が `null`(本文がまだ届いていない / 別のノート)の回も憶える
   * (空の目次を毎回畳み直さない)。⚠ ノートを切り替えて器を組み直す(`build`)ときは手放す。
   */
  private toc: { body: string | null; headings: ReturnType<typeof extractHeadingsFromMarkdown> } | null = null;

  /**
   * 🔴 **タグの走査結果**(#1087)── `imgCount` と同じ作り。本文の字を鍵に 1 つだけ憶える。
   * 「タグ」の行・本文中タグの行・候補の除外・書けるかの判定が、描き直しのたびに本文を
   * 4 回走査していた(`readTags` ×2 / `collectEntryTags` / `frontmatterProblem`)。
   * ⚠ 本文が読めなくなったら(`null`)手放す ── 大きい本文を常駐させない。
   */
  private tagScan: {
    body: string;
    view: ReturnType<typeof collectEntryTags>;
    problem: ReturnType<typeof frontmatterProblem>;
  } | null = null;

  /**
   * 🔴 **本文が使っている添付の走査結果**(#1087)── `tagScan` と同じ作り。本文に `asset:` が在ると
   * `listAssetUses` は本文全体を markdown として読むので、描き直しのたびに回さない。
   * ⚠ 本文が読めなくなったら(`null`)手放す。
   */
  private assetScan: { body: string; uses: ReturnType<typeof listAssetUses> } | null = null;

  /**
   * 🔴 **編集中の打鍵ごとに、本文を走査し直さない**(#1087)。
   *
   * 編集中は 1 打鍵ごとに `UPDATE_OPEN_BODY` が来てこの面も描き直されるが、本文の字が毎回変わるので
   * 上の記憶(目次 / タグ / 添付 / チェック件数)が毎回外れ、400KB のノートで 1 打鍵あたり約 70ms
   * (半分以上は `listAssetUses` が本文全体を markdown として読む分)を同期で使っていた。
   * 🔑 編集中で、**同じノートの前回の結果が在る**ときは、前回の結果を出したまま、打鍵が止まって
   *   `SCAN_DEBOUNCE_MS` 経ってから**最新の state で 1 回だけ**走査し直す(trailing debounce)。
   * ⚠ 編集中以外(選択の切り替え / 保存後 / 初めて編集に入るノート)は今までどおり**同期**。
   *   前回の結果が無いときに空で出す(ちらつき)ことはしない。
   * ⚠ 遅れて描くのは必ず**最新の state**(`lastState`)で、ノートが替わった / 編集を抜けたなら捨てる
   *   (`render` が通常の同期の道で描くので、飛ばしても取りこぼさない)。
   */
  private scanLid: string | null = null;
  private lastState: AppState | null = null;
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  /** 今回の `render` で前回の結果を出したまま通した走査が在るか。 */
  private scanDeferred = false;

  private clearScanTimer(): void {
    if (this.scanTimer !== null) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
  }

  /** タイマーを手放す(描画器を捨てるとき)。 */
  dispose(): void {
    this.clearScanTimer();
    this.lastState = null;
  }

  private scanAssetUses(body: string, stale: boolean): ReturnType<typeof listAssetUses> {
    if (this.assetScan !== null && this.assetScan.body === body) return this.assetScan.uses;
    if (stale && this.assetScan !== null) {
      this.scanDeferred = true;
      return this.assetScan.uses;
    }
    const uses = listAssetUses(body);
    this.assetScan = { body, uses };
    return uses;
  }

  /** 本文のリンク先。字(と cid)が同じなら前回を使い回し、編集中は止まってから読み直す(#1087)。 */
  private bodyLinks(body: string, cid: string | null | undefined, stale: boolean): string[] {
    const m = this.linkTargets;
    if (m !== null && m.body === body && m.cid === cid) return m.to;
    if (stale && m !== null && m.cid === cid) {
      this.scanDeferred = true;
      return m.to;
    }
    const to = bodyLinkTargets(body, cid);
    this.linkTargets = { body, cid, to };
    return to;
  }

  /** 本文の字が同じなら前回の走査を使い回す。`view.doc` は `readTags(body)` と同じ物。 */
  private scanTags(body: string, stale: boolean): NonNullable<InspectorRenderer['tagScan']> {
    if (this.tagScan !== null && this.tagScan.body === body) return this.tagScan;
    if (stale && this.tagScan !== null) {
      this.scanDeferred = true;
      return this.tagScan;
    }
    const scan = { body, view: collectEntryTags(body), problem: frontmatterProblem(body) };
    this.tagScan = scan;
    return scan;
  }

  /**
   * 🔴 **説明文の空の添付に出す「元の file 名」**(#1207 I4)。
   *
   * 名前は添付ノートの本文(frontmatter)にしか無く、**この面は同期に描く**ので、
   * 引くのは非同期の口(`setAssetNameResolver`)に任せ、**届いたら行の字だけ差し替える**
   * (面全体は描き直さない)。⚠ **状態が動くたびに render する**面なので、
   * 引いた結果は key ごとに憶える(`null` = 引いたが名前が無かった。**引き直さない**)。
   */
  private assetNameResolver: ((key: string) => Promise<string | null>) | null = null;
  private readonly assetNames = new Map<string, string | null>();
  private readonly assetNamesAsked = new Set<string>();
  /**
   * 名前を憶えたときの `entryMetas`(参照)と世代。添付の改名は meta を**新しい参照**で差し替える
   * (`app-state.ts`)ので、参照が替われば憶えた名前を捨てて引き直す。世代は、捨てる前に飛んだ問いの返事が
   * 古い名前を書き戻すのを防ぐ。
   */
  private assetNamesMetas: AppState['entryMetas'] | null = null;
  private assetNamesGen = 0;
  /** いま出している添付の行(key → 使われ方)。届いた名前を当てるときに引く。 */
  private assetUses = new Map<string, AssetUse>();

  /** 添付の元の file 名を引く口(main が渡す)。渡さなければ今までどおり key を短くして出す。 */
  setAssetNameResolver(resolve: (key: string) => Promise<string | null>): void {
    this.assetNameResolver = resolve;
  }

  /** 行に出す字。**説明文 → 元の file 名 → key を短くしたもの** の順。 */
  private assetLabel(u: AssetUse): string {
    if (u.label !== '') return u.label;
    const named = this.assetNames.get(u.key);
    if (named) return named;
    return u.key.length > 12 ? `${u.key.slice(0, 8)}…` : u.key;
  }

  private paintAssetButton(go: HTMLElement, u: AssetUse): void {
    const name = this.assetLabel(u);
    go.title =
      u.count > 1
        ? `本文の「${name}」へ移動します(最初の場所へ。本文で ${u.count} 回使っています)`
        : `本文の「${name}」へ移動します`;
    go.textContent = name;
  }

  /** 説明文の空の行の名前を、まだ引いていなければ 1 度だけ引く。 */
  private askAssetName(u: AssetUse): void {
    const resolve = this.assetNameResolver;
    if (!resolve || u.label !== '' || this.assetNamesAsked.has(u.key)) return;
    this.assetNamesAsked.add(u.key);
    const gen = this.assetNamesGen;
    void resolve(u.key).then(
      (name) => {
        if (gen !== this.assetNamesGen) return;
        this.assetNames.set(u.key, name);
        if (!name) return;
        const use = this.assetUses.get(u.key);
        if (!use) return;
        const box = this.rows.get('inspector-assets');
        const go = [...(box?.querySelectorAll<HTMLElement>('[data-pkc-asset-key]') ?? [])].find(
          (b) => b.getAttribute('data-pkc-asset-key') === u.key,
        );
        if (go) this.paintAssetButton(go, use);
      },
      () => {
        if (gen !== this.assetNamesGen) return;
        // 引けなかったら、また聞けるようにする(今の字 = key の短縮のまま)
        this.assetNamesAsked.delete(u.key);
      },
    );
  }

  constructor(private readonly region: HTMLElement) {
    this.scroll = new ScrollMemory(region);
  }

  render(state: AppState): void {
    this.renderNow(state, false);
  }

  private renderNow(state: AppState, fresh: boolean): void {
    this.lastState = state;
    this.scanDeferred = false;
    try {
      this.paint(state, fresh);
    } finally {
      if (this.scanDeferred) {
        // 打鍵のたびに待ち直す(止まってから 1 回)
        this.clearScanTimer();
        this.scanTimer = setTimeout(() => {
          this.scanTimer = null;
          const st = this.lastState;
          // 編集を抜けた / ノートが替わったなら捨てる(その回の描画が同期で済ませている)
          if (st === null || st.phase !== 'editing' || st.selectedLid !== this.scanLid) return;
          this.renderNow(st, true);
        }, SCAN_DEBOUNCE_MS);
      } else {
        this.clearScanTimer();
      }
    }
  }

  private paint(state: AppState, fresh: boolean): void {
    const meta = state.selectedLid ? state.entryMetas.get(state.selectedLid) : undefined;
    // 🔴 紐づけは**取込の後**に届く(`FILE_LINKED`)── 出す/出さないが形を決める
    const link = (state.selectedLid && state.linkedFiles.get(state.selectedLid)) || null;
    const shape: Shape = !meta ? 'empty' : link !== null ? 'entry+link' : 'entry';
    const lid = meta?.lid ?? null;

    /**
     * ⚠ 生存判定に `isConnected` を使わない ── 器が document に繋がる前に描く経路
     * (骨組みを組んでから親へ入れる / test)を黙って落とす。見るのは
     * 「**自分が組んだ器が、いまも自分の region の子か**」だけ。
     */
    const alive = this.head !== null && this.head.parentElement === this.region;
    if (!alive || this.shape !== shape) {
      // 形が変わった(または器を失った)ときだけ組み直す(位置は `ScrollMemory` が scroll で覚えている)
      this.build(shape);
      this.shape = shape;
    }

    if (!meta) {
      this.updateCollectionInfo(state);
      this.shownLid = null;
      this.scanLid = null;
      return;
    }

    // ── ここから下は**値の差し替えだけ**(器は触らない)
    const noteChanged = this.shownLid !== lid;

    /**
     * 🔴 **編集中に「押せるのに無言で捨てる」口を作らない**(#513)。
     * 操作の帯(`this.buttons`)は下の loop が押せなくするが、日付・関係の×・
     * 関係を足す帯は帯の loop の**対象外**で、reducer が `phase !== 'ready'` を
     * 黙って捨てる ── 欄まで空になり**成功と同じ見た目**になっていた。
     * 判定はここ 1 か所で採り、塗る先それぞれへ配る(§7: 同じ問いに 2 つ答えない)。
     */
    const editing = state.phase !== 'ready';
    // 🔴 前回の走査結果を出したまま通してよい回か(#1087 ── `scanLid` の注釈)
    const stale = !fresh && state.phase === 'editing' && this.scanLid === lid;
    /**
     * 🔴 **理由は phase から導く**(#516)。
     * ⚠ 直す前は一律「編集中は使えません」だったので、`phase === 'error'`
     *   (保存に失敗したときの保護)でも同じ字が出ていた ── user は編集して
     *   いないのに「確定するか取り消してください」と言われ、**存在しない編集を探す**。
     * 🔑 字の出どころは `app-state.ts` の 1 か所(§7)。
     * 🔴 **列の上の 1 行と同じ関数を呼ぶ**(C11 / #1045)── 直す前はここだけ
     *   `phaseDisabledNote` を呼んでいて、同じ画面で**乗せたときの字**は
     *   「確定するか取り消して」、**列の上の 1 行**は「保存するか、キャンセル」と、
     *   別の出口を言っていた。
     */
    const blockedNote = blockedActionNote(state.phase) ?? '';

    this.setRow('inspector-title', meta.title);
    /**
     * 🔴 **添付ノートは、種類にファイルの種類を添える**(#1163 依頼 164。Gemini の裁定:「PDF」などの短い名前)。
     * ⚠ 読むのは開いている本文の先頭の設定(`readAttachmentMeta` ── 添付を読む口は 1 本)。閉じている間は添えない。
     */
    const attach =
      meta.archetype === 'attachment' && state.openBody?.lid === meta.lid
        ? readAttachmentMeta(state.openBody.body)
        : null;
    this.setRow(
      'inspector-kind',
      attach === null ? archetypeLabel(meta.archetype) : `${archetypeLabel(meta.archetype)} (${mimeLabel(attach.mime)})`,
    );
    /**
     * 🔑 **貼れる 1 行を、押される前に載せておく**(#427 段①)── 押した時に
     *   組み立てると、押してから選択が移った場合に**別のノートの参照**が入る
     *   (`view-asset` が同じ理由で「押した要素から運ぶ」形にしてある)。
     *
     * ⚠ **正直に書き直す**(2026-08-29 の着地前レビュー D-2)。この属性が
     *   「押してから選択が移っても安全」を**担保している証拠は無い** ── この面は
     *   `dispatcher.onState` の**同期** listener で描き直されるので、選択が移った
     *   瞬間にここも書き換わり、**属性と再計算が食い違う窓がそもそも開かない**。
     * 🔑 つまり守っているのは**配線の同期性**であって、この属性ではない。
     *   属性を外す変異は**等価変異**になる(test を足しても殺せない)。
     * ⚠ それでも残す理由は 2 つ:① 非同期の描画へ変えた日に**この属性だけが
     *   正しい値を持つ**(そのときこの docstring が予告になる)② 出す字を
     *   `formatEntryLink` 1 本に寄せる出所として在る。
     */
    const refBtn = this.buttons.get('copy-entry-ref');
    /**
     * ⚠ **`title` はここで書かない**(2026-08-29 に外した)── 下の loop が
     *   `entryActionHint(...)` で**必ず上書きする**ので、ここに書いた字は
     *   **一度も画面に出ていなかった**(空の tooltip として配っていた)。
     * 🔑 説明は `ENTRY_ACTION_HINTS`(`features/entry-actions.ts`)に置く ──
     *   **右クリックも同じ所から引く**ので、出所は 1 か所である(§7 / #587 C-1)。
     */
    if (refBtn) refBtn.setAttribute('data-pkc-entry-ref', formatEntryLink(meta.title, meta.lid));
    /**
     * ⚠ **持っていないノートでは行ごと畳む**(`<dt>` と `<dd>` を対で)。
     * 🔑 値は**そのまま出す**(知らない状態を黙って捨てない ── `relationLabel` と同じ向き)。
     */
    const statusBox = this.rows.get('inspector-status');
    if (statusBox) {
      const label =
        meta.status === 'open' ? '未完了' : meta.status === 'done' ? '完了' : meta.status;
      statusBox.textContent = label ?? '';
      const none = meta.status === null || meta.status === '';
      statusBox.hidden = none;
      const dt = statusBox.previousElementSibling;
      if (dt instanceof HTMLElement) dt.hidden = none;
    }
    /**
     * 🔴 **どこに居るかを出す**(2026-08-06。user 報告 minor「一覧タブから
     * 所属フォルダを知る手段が無い」)。
     *
     * 一覧は平置きなので、そのノートがどのフォルダに入っているかは
     * **フォルダタブへ移らないと分からなかった**(移ると探し直しになる)。
     * ⚠ 解決は `features/relation/tree` の 1 本(パンくず・移動の帯と同規則)。
     * ⚠ root 直下は空文字ではなく **「ルート」**と書く ── 空欄は「不明」に見える。
     */
    const chain = this.ancestorTitles(meta.lid, state.entryMetas, state.relations);
    this.setRow('inspector-folder', chain.length === 0 ? 'ルート' : chain.join(' / '));
    /**
     * 🔴 **タグを押せる札にする**(#182)。押すと**そのタグで探す** ── #181 で
     * 本文が検索対象になったので、frontmatter の `tags:` もそのまま引ける。
     * ⚠ **新しい絞り込み機構を足さない**(founding「盛り込みすぎない」)。
     * ⚠ 本文が読めていないとき(一覧を眺めているだけ)は**行ごと空** ── 嘘の
     *   「タグ無し」を出さない。
     */
    /**
     * 🔴 **目次を出す**(#493)。⚠ **本文が読めているときだけ** ── 一覧を眺めて
     * いるだけの状態で「目次 —」を出しても意味が無い。
     * ⚠ **見出しが 0 件なら行ごと畳む**(`<dt>` も一緒に)── PKC2 と同じ作法。
     * 🔑 押すと**本文のその見出しへ飛ぶ**(飛び先の id は `markdown-render` が
     *   同じ `makeSlugCounter` で刻んでいる ── 綴りを 2 か所で作らない)。
     */
    const tocBox = this.rows.get('inspector-toc');
    if (tocBox) {
      const body = state.openBody?.lid === meta.lid ? state.openBody.body : null;
      /**
       * 🔴 **本文の字が同じなら、見出しの抽出も目次の作り直しもしない**(#1467 段 3-i)── この面は
       *   state が動くたびに描く(指紋を廃した作り)ので、追記 1 回で 3 回来るうち本文が変わるのは 1 回。
       *   それでも毎回 `textContent = ''` → 見出しごとに `append` していたので、20,000 行のノートでは
       *   追記 1 回に 2,400 個の `<div>` を挿していた(trace: StyleRecalc 2,556 のうち 2,418)。
       *   鍵は `imgCount` / `taskCount` と同じ**本文の字そのもの**(`openBody` の器は作り直されても
       *   `body` の文字列は同じ物が渡る)。
       * 🔑 本文が変わった回も**丸ごと捨てない** ── 見出しの列を前と index で突き合わせ、同じ位置は
       *   属性と字だけ直し(同じ値なら触らない)、足りない末尾を足し、余りを消す。追記で見出しが
       *   1 つ増えた回は `<div>` 1 個の挿入で済む。⚠ 途中に見出しが入ると後続の slug がずれるので、
       *   全属性を毎回 `setAttr` で比べる(押すと別の見出しへ飛ぶ、を作らない)。
       */
      if (stale && this.toc !== null && this.toc.body !== null && body !== null && this.toc.body !== body) {
        this.scanDeferred = true;
      } else if (this.toc === null || this.toc.body !== body) {
        const headings =
          body === null
            ? []
            : extractHeadingsFromMarkdown(body, {
                stripHidden: (s) => stripComments(s).transformed,
                blockForms: true,
                // 見出し番号が on のとき、見出し id は番号を除いた字から作る(依頼 351。印として渡すだけ)
                numberHeadings: (() => {
                  const cfg = extractHeadingNumberConfig(body);
                  return cfg ? (s: string) => preprocessHeadingNumbers(s, cfg.start) : undefined;
                })(),
              });
        this.toc = { body, headings };
        // ⚠ `<dt>` は `<dd>` の直前 ── 値だけ畳むと**見出しだけ残る**(関係の図と同じ)
        const dt = tocBox.previousElementSibling;
        const empty = headings.length === 0;
        if (tocBox.hidden !== empty) tocBox.hidden = empty;
        if (dt instanceof HTMLElement && dt.hidden !== empty) dt.hidden = empty;
        const items = tocBox.children;
        for (let i = 0; i < headings.length; i++) {
          const h = headings[i]!;
          let item = items[i] as HTMLElement | undefined;
          let go: HTMLButtonElement;
          if (item === undefined) {
            item = document.createElement('div');
            item.setAttribute('data-pkc-field', 'inspector-toc-item');
            go = document.createElement('button');
            go.type = 'button';
            go.setAttribute('data-pkc-action', 'toc-jump');
            go.setAttribute('data-pkc-field', 'inspector-toc-link');
            item.append(go);
            tocBox.append(item);
          } else {
            go = item.firstElementChild as HTMLButtonElement;
          }
          // ⚠ 深さは**属性**で出す(CSS が字下げする)── 空白を字で入れると
          //    読み上げがその空白を読む
          setAttr(item, 'data-pkc-toc-level', String(h.level));
          setAttr(go, 'data-pkc-toc-slug', h.slug);
          setAttr(go, 'title', `本文の「${h.text}」へ移動します`);
          setText(go, h.text);
        }
        while (items.length > headings.length) items[items.length - 1]!.remove();
        // 🔴 作り直した行には現在地の印が無い ── 次のフレームで付け直す(#1966 2-B)
        requestInspectorTocSpy(true);
      }
    }
    /**
     * 🔴 **本文が使っている添付の行**(#1170)。押すと**本文のその場所へ飛んで光る**
     * (目次と同じ作り ── `jump-to-asset-use`)。
     *
     * ⚠ **文字だけの行**(絵は付けない)。⚠ **添付を開くのは本文の絵を押す今までどおり** ──
     *   この行は「どこで使っているか」へ飛ぶだけで、2 つの意味を 1 つの押しに載せない。
     * ⚠ **使っていないノートでは行ごと畳む**(`<dt>` も一緒に)── 目次と同じ作法。
     * ⚠ 同じ添付を何度使っていても 1 行(最初の出現へ飛ぶ)。
     */
    const assetBox = this.rows.get('inspector-assets');
    const assetBody = assetBox && state.openBody?.lid === meta.lid ? state.openBody.body : null;
    if (assetBody === null) this.assetScan = null;
    const assetUses = assetBody === null ? [] : this.scanAssetUses(assetBody, stale);
    // 同じ走査結果(参照)なら行は同じ見た目 ── 作り直さない(本文が無い回は `null` で鍵を揃える)
    if (this.assetNamesMetas !== state.entryMetas) {
      this.assetNamesMetas = state.entryMetas;
      this.assetNames.clear();
      this.assetNamesAsked.clear();
      this.assetNamesGen++;
    }
    const assetDeps = [assetBody === null ? null : assetUses, state.entryMetas];
    if (assetBox && !this.rowSame('assets', assetDeps)) {
      this.rowDeps.set('assets', assetDeps);
      const uses = assetUses;
      assetBox.textContent = '';
      const dt = assetBox.previousElementSibling;
      const empty = uses.length === 0;
      assetBox.hidden = empty;
      if (dt instanceof HTMLElement) dt.hidden = empty;
      this.assetUses = new Map(uses.map((u) => [u.key, u]));
      for (const u of uses) {
        const item = document.createElement('div');
        item.setAttribute('data-pkc-field', 'inspector-asset-item');
        const go = document.createElement('button');
        go.type = 'button';
        go.setAttribute('data-pkc-action', 'jump-to-asset-use');
        go.setAttribute('data-pkc-asset-key', u.key);
        go.setAttribute('data-pkc-field', 'inspector-asset-link');
        this.paintAssetButton(go, u);
        item.append(go);
        assetBox.append(item);
        this.askAssetName(u);
      }
    }
    const tagBox = this.rows.get('inspector-tag-chips');
    const tagBody = state.openBody?.lid === meta.lid ? state.openBody.body : null;
    /**
     * 🔴 **タグを書ける状態か**(#494)。⚠ **1 か所で決める** ── 札の × と
     * 打つ欄で別々に数えると、片方だけ出る形が生まれる(§7)。
     *
     * 3 つとも要る:
     * - **本文が読めている** ── 読めていないのに書くと、その場で組み直した
     *   frontmatter で**元の並びを踏み潰す**
     * - **`ready`** ── `BULK_TAG` は編集中は何もしない(reducer が弾く)ので、
     *   出すと無言の dead click になる
     * - **frontmatter が壊れていない** ── 閉じの `---` を失っている本文に
     *   書き足すと #284 系の実害を広げる(直してから触る)
     */
    const tagScan = tagBody === null ? null : this.scanTags(tagBody, stale);
    if (tagScan === null) this.tagScan = null;
    const canWriteTags =
      tagBody !== null &&
      state.phase === 'ready' &&
      tagScan?.problem?.kind !== 'unreadable' &&
      tagScan?.problem?.kind !== 'tags';
    /**
     * 🔴 **理由(`title`)は行そのものに置く**(#494 で器を割ったときに 1 度落とした)。
     *
     * ⚠ 札の入れ物へ付けると、**札が 1 枚も無いとき**(「無し」/「読めていません」)に
     *   指す場所が実質消える ── 理由はまさにそのときに読みたい。
     * 🔑 だから `title` は `dd`(行)、中身は `chips`(札の入れ物)と分ける。
     */
    const tagRow = this.rows.get('inspector-tags');
    // 札の見た目は「走査結果」と「外せるか」で決まる(同じなら作り直さない。色の「外す」は
    // `syncTagColorControls` が生きた node を直す)
    const tagDeps = [tagScan, canWriteTags];
    if (tagBox && !this.rowSame('tags', tagDeps)) {
      this.rowDeps.set('tags', tagDeps);
      const tags = tagScan === null ? null : tagScan.view.doc;
      /**
       * 🔴 **読めていないときに「無し」と断定しない**(#284)。
       *
       * ⚠ `parseFrontmatter` は読めないときも「そもそも書いていない文書」と
       *   **同じ答え**(`found: false` / `meta: {}`)を返すので、閉じの `---` を
       *   失ったノートに対して、この行は**タグ「無し」と嘘をついていた**
       *   ── すぐ上の「本文が読めていないときは行ごと空(嘘の『タグ無し』を
       *   出さない)」は守られているのに、**対称の反対側だけ空いていた**
       *   (CLAUDE.md「片側を直したら、対称の反対側を必ず疑う」)。
       * 🔑 理由は `frontmatterProblem` が 1 行で返す ── ここで
       *   `warnings.some(...)` を書き直さない(判定を 2 か所にしない)。
       * ⚠ 行は狭いので、**画面には短く / 理由は `title` に**(タグの札と同じ作法)。
       */
      const problem = tagScan === null ? null : tagScan.problem;
      tagBox.textContent = '';
      if (tagRow) setTipTitle(tagRow, null);
      /**
       * 🔴 **`trailing` では、実在するタグを隠さない**(2 巡目レビュー A-2)。
       *
       * ⚠ 1 稿目は「理由が在る = 読めていない」と畳んでいたので、
       *   **1 組目が完全に読めるノート**(本文の先頭にもう 1 組らしき行が続くだけ)で
       *   **実在するタグを画面から消して**いた ── #284 の嘘の裏返しを、こちらで
       *   作っていたことになる。
       * 🔑 出せるものは出し、言うべきことは `title` に添える。
       */
      /**
       * ⚠ **読めている側の種別を並べる**(#641 ①で `overridden` が増えた)──
       *   タグは出したうえで、理由を `title` に添える。
       */
      if (problem !== null && problem.kind !== 'unreadable' && tags !== null) {
        if (tagRow) tagRow.title = problem.detail;
      }
      if (tags === null) {
        tagBox.textContent = '—';
      } else if (problem !== null && problem.kind === 'unreadable') {
        tagBox.textContent = '読めていません';
        if (tagRow) tagRow.title = problem.detail;
      } else if (tags.length === 0) {
        /**
         * 🔴 **`trailing` でも行の字は「無し」のまま**(3 巡目レビュー ②。
         * ⚠ **同日に書いた「行の字にも出す」を、実測で取り下げた判断である**)。
         *
         * 実測:`trailing` は「本文が `---` で始まり、続く ASCII の `key:` の走が
         * 閉じない」で出る。⚠ **健全なノートと #318 の実害形は、構造が同一**である ──
         *
         * | 本文 | 実体 |
         * |---|---|
         * | `---\ntags:…\n---\n---\nTODO: 明日やる` | **健全**(水平線 + 覚書) |
         * | `---\nstatus:…\n---\n---\ntags: [買物]` | **#318 の実害**(2 組目に落ちた) |
         *
         * 見分けられない以上、行の字で**damage だと言い切ってはいけない** ──
         * 健全な側では、user は**存在しない不具合を探しに行く**
         * (CLAUDE.md「常在する警告は、本物の警告を隠す」)。
         * ⚠ しかも「2 組目」は**内部の言葉**である(user は「組」を知らない)。
         *
         * 🔑 実害の側では**タグが消えているという症状が既に見えている**ので、
         *   理由は上で立てた `title` が担う ── 行の字は事実(「無し」)だけにする。
         *   言い切ってよいのは `unreadable`(閉じが無い = **確定**)だけである。
         */
        tagBox.textContent = '無し';
      } else {
        for (const tag of tags) {
          /**
           * 🔴 **札は「探す」と「外す」の 2 つを持つ**(#494)。
           *
           * ⚠ 裁定 2026-08-23「**片道の操作を作らない**」── 打てるのに外せないと、
           *   間違えて付けたタグを消すために**本文を開いて frontmatter を直す**
           *   ことになる(それは動線を 1 つ失うのと同じである)。
           * ⚠ ボタンの中にボタンは置けないので、**包む器**を 1 枚挟む
           *   (関係の行と同じ形 ── 2 つ目の作法を作らない)。
           */
          const chip = document.createElement('span');
          chip.setAttribute('data-pkc-field', 'inspector-tag');
          chip.setAttribute('data-pkc-tag', tag);
          const find = document.createElement('button');
          find.type = 'button';
          find.setAttribute('data-pkc-action', 'filter-by-tag');
          find.setAttribute('data-pkc-tag', tag);
          find.setAttribute('data-pkc-field', 'inspector-tag-find');
          find.title = `「${tag}」が付いたノートだけを並べます`;
          setTagKey(find, tag);
          find.textContent = tag;
          chip.append(find);
          /**
           * ⚠ **外せるのは、いま書ける状態のときだけ** ── 編集中は本文の正本が
           *   画面側に在るので、`BULK_TAG` は `phase === 'ready'` でしか動かない。
           *   押せない物を出すと無言の dead click になるので、**出さない**。
           */
          if (canWriteTags) {
            const off = iconButton('untag-entry', 'タグを外す', null);
            off.setAttribute('data-pkc-tag', tag);
            off.setAttribute('data-pkc-field', 'inspector-tag-off');
            off.title = `このノートから「${tag}」を外します(ノートも本文の他の行も消えません)`;
            chip.append(off);
          }
          // 🔴 色(#1457)── 器のデータなので、本文を書けない状態でも押せる
          chip.append(...tagColorControls(tag));
          tagBox.append(chip);
        }
      }
      /**
       * 🔴 **読み違えているかもしれないときは、その場で言う**(#1163 依頼 318)。⚠ 黙ると、画面は普通に読めているように見えて、
       *   足し引きだけが効かない(止めている理由が見えない)。足す欄・外す × は `canWriteTags` が畳む。
       */
      if (problem !== null && problem.kind === 'tags') {
        const note = document.createElement('span');
        note.setAttribute('data-pkc-field', 'inspector-tags-problem');
        note.textContent = '文書の情報に読めない書き方があります(タグの足し引きは止めています)';
        note.title = problem.detail;
        tagBox.append(note);
      }
    }
    /**
     * 🔴 **本文の中に書いたタグを、どの見出しで付いたかと一緒に出す**(#550)。
     *
     * ⚠ **行ごと畳む**(1 つも無いノートでは出さない)── 右の列は混んでいるので、
     *   常設すると「空の行」を毎回読ませることになる(#500)。
     * ⚠ 本文が読めていないとき(一覧を眺めているだけ)も出さない ── 上の
     *   「タグ」の行と同じ作法で、**知らないことを「無し」と言わない**。
     */
    const bodyTagBox = this.rows.get('inspector-body-tags');
    if (bodyTagBox) {
      const view = tagScan === null ? null : tagScan.view;
      bodyTagBox.textContent = '';
      const dt = bodyTagBox.previousElementSibling;
      const empty = view === null || view.inBody.length === 0;
      bodyTagBox.hidden = empty;
      if (dt instanceof HTMLElement) dt.hidden = empty;
      if (view !== null && !empty) {
        for (const name of view.inBody) {
          const chip = document.createElement('span');
          chip.setAttribute('data-pkc-field', 'inspector-body-tag');
          chip.setAttribute('data-pkc-tag', name);
          const find = document.createElement('button');
          find.type = 'button';
          find.setAttribute('data-pkc-action', 'filter-by-tag');
          find.setAttribute('data-pkc-tag', name);
          find.setAttribute('data-pkc-field', 'inspector-body-tag-find');
          find.title = `「${name}」が付いたノートだけを並べます`;
          setTagKey(find, name);
          find.textContent = name;
          chip.append(find);
          chip.append(...tagColorControls(name));
          /**
           * 🔑 **どこに書いたか**を添える(user 要件の当のもの)。
           * ⚠ 同じタグを何度書いても**場所は畳んで**出す ── 同じ見出しで 3 回書いた
           *   ものを 3 回並べると、読む方が数える羽目になる。
           * ⚠ 見出しの外に書いたものは「(見出しの外)」と言う ── 空欄にすると
           *   「場所が採れなかった」のか「見出しが無い」のかが読めない。
           */
          const where = [
            ...new Set(
              view.uses
                .filter((u) => sameTag(u.name, name))
                .map((u) => (u.heading.length === 0 ? '見出しの外' : u.heading.join(' › '))),
            ),
          ];
          const at = document.createElement('span');
          at.setAttribute('data-pkc-field', 'inspector-body-tag-where');
          at.textContent = `(${where.join(' / ')})`;
          chip.append(at);
          bodyTagBox.append(chip);
        }
      }
    }
    /**
     * 🔴 **打つ欄は「打てるときだけ」出す**(#494)。
     *
     * ⚠ 出しっぱなしにすると、①本文が読めていない(一覧を眺めているだけ)
     *   ②編集中 ③frontmatter が壊れている、のどれでも押せる形になり、
     *   **押しても何も起きない**(無言の dead click)。
     * 🔑 畳む理由は `title` に残す ── 「消えた」ではなく「いまは打てない」と
     *   読めるようにする。
     */
    if (this.tagForm) {
      // 🔑 本文待ち(届けば打てる)は場所を取ったまま見せない(`PENDING_ATTR`)。他の打てない理由は畳む
      const tagPending = tagBody === null && state.phase === 'ready' && !bodyLoadFailed(state);
      this.tagForm.hidden = !(canWriteTags || tagPending);
      setPending(this.tagForm, tagPending);
    }
    /**
     * 🔴 **関係を出す**(#185)。⚠ 出すのは**親子以外** ── 居場所は上の行が既に
     * 出しており、同じものを 2 か所に出すと「消したのに片方に残る」に見える。
     * ⚠ 相手は**押せる**(その関係を辿れないと、一覧しても行き止まりになる)。
     * ⚠ 消すボタンを対で置く ── **作れて消せない導線は dead click の一種**。
     */
    const relBox = this.rows.get('inspector-relations');
    const relDeps = [state.relations, state.entryMetas, meta.lid, editing, blockedNote, state.trashPanel];
    if (relBox && !this.rowSame('relations', relDeps)) {
      this.rowDeps.set('relations', relDeps);
      relBox.textContent = '';
      const mine = state.relations.filter(
        (r) => r.kind !== STRUCTURAL && (r.fromLid === meta.lid || r.toLid === meta.lid),
      );
      if (mine.length === 0) {
        relBox.textContent = '無し';
      } else {
        for (const r of mine) {
          const otherLid = r.fromLid === meta.lid ? r.toLid : r.fromLid;
          const other = state.entryMetas.get(otherLid);
          const item = document.createElement('span');
          item.setAttribute('data-pkc-field', 'inspector-relation');
          item.setAttribute('data-pkc-relation', r.id);
          const label = document.createElement('span');
          // ⚠ 向きを出す(→ / ←)── 出典と関連は向きで意味が変わる
          label.textContent = `${relationLabel(r.kind)} ${r.fromLid === meta.lid ? '→' : '←'} `;
          // 🔴 相手が消えていたら**押せる顔にしない**(#1087)── 押しても選べず、何も起きない
          const go = document.createElement(other === undefined ? 'span' : 'button');
          if (go instanceof HTMLButtonElement) go.type = 'button';
          if (other !== undefined) {
            go.setAttribute('data-pkc-action', 'select-entry');
            // ⚠ 属性名は既存の規約に合わせる(`select-entry` は `data-pkc-entry` を読む)
            //    ── ここで別名を作ると、押しても動かない導線になる(実際 1 度作った)
            go.setAttribute('data-pkc-entry', otherLid);
          }
          go.setAttribute('data-pkc-field', 'relation-target-link');
          /**
           * 🔴 **相手がゴミ箱の中に居るつながりは、そう言う**(台帳 #1852 G2 / 依頼 299 B)。⚠ 直す前は読み込み直すと
           *   「→ (見つかりません)」と出て、壊れたつながりに見えた。つながり自体は、相手を戻せるように残してある。
           *   題名はゴミ箱の一覧を開いていれば分かる(開いていなければ字だけ)。押しても開かない(上のとおり押せる顔にしない)。
           */
          const trashedTitle = state.trashPanel?.items.find((t) => t.entryLid === otherLid)?.title ?? null;
          // ⚠ 見つからない理由はゴミ箱だけではない(取り込んだつながりの相手が無い等)── ゴミ箱の一覧で見つけたときだけ言い切る。
          //   一覧をまだ読んでいなければ断定しない。読んで居なければ、これまでどおり「見つかりません」
          go.textContent =
            other?.title ??
            (trashedTitle !== null
              ? `${trashedTitle}(ゴミ箱の中)`
              : state.trashPanel === null
                ? '(見つかりません。ゴミ箱の中かもしれません)'
                : '(見つかりません)');
          const del = iconButton('remove-relation', 'つながりを消す', null);
          del.setAttribute('data-pkc-relation', r.id);
          // 🔴 編集中は押せなくする(#513)── reducer は黙って捨てるので、口の側で断る
          del.disabled = editing;
          del.title = editing
            ? withBlockedNote('このつながりを消します', blockedNote)
            : 'このつながりを消します(ノートは消えません)';
          item.append(label, go, del);
          relBox.append(item);
        }
      }
    }
    /**
     * 🔴 **このノートを参照しているノート**(#348)。
     *
     * ⚠ **「まだ」と「無い」を区別する** ── `null` は引いている最中であって
     *   0 件ではない。混ぜると「無し」を出したまま結果に追いつかない。
     * ⚠ 相手は**押せる**(辿れないと、一覧しても行き止まりになる ── 関係と同じ)。
     * ⚠ **切ったら言う**(黙って切ると user は「これで全部」と読む)。
     */
    /**
     * 🔴 **どのスマートフォルダに集まっているか**(#283 P1「所属の札」)。
     *
     * ⚠ `smart-tags` は**入れ物の本文**に在るので、これを本当に全数で答えるには
     *   入れ物の数だけ `getBody` が要る ── **選ぶたびに** N 本読むことになる。
     * 🔑 だから**既に集めた結果**(`state.smartHits`)から引く ── あれは
     *   入れ物ごとに「集めた lid の一覧」を持っているので、**この場で同期に**
     *   「自分が入っているか」が言える(I/O ゼロ)。
     *
     * 🔴 **だから「無し」とは絶対に書かない。**
     * ⚠ `smartHits` に居ない入れ物は「集めていない」のではなく
     *   「**まだ集めていない**」だけである ── 「無し」と書くと、
     *   実際には集まっているのに**無いと嘘をつく**。
     * 🔑 分かっているものだけ出し、1 つも無ければ**行ごと畳む**
     *   (すぐ上の「タグ」が「読めていないときは行ごと空」で守っている作法と同じ。
     *   「状態」の行も持たないノートでは畳んでいる)。
     * ⚠ **押すと入れ物へ飛ぶ** ── 「参照元」と同じ `select-entry` を通す
     *   (開く口を増やさない)。
     */
    const smartBox = this.rows.get('inspector-smart');
    if (smartBox) {
      smartBox.textContent = '';
      /** ⚠ 部分的な state(test / 古い保存)では `undefined` になりうる。 */
      const hits = state.smartHits;
      const inside =
        hits === undefined
          ? []
          : [...hits.entries()]
              // ⚠ **自分自身は出さない**(入れ物が自分を集めていても、飛ぶ先にならない)
              .filter(([smartLid, hit]) => smartLid !== meta.lid && hit.lids.includes(meta.lid))
              .map(([smartLid]) => ({
                lid: smartLid,
                title: state.entryMetas.get(smartLid)?.title ?? '(見つかりません)',
              }))
              // 🔑 **並びを決める**(Map の順は集めた順なので、画面が理由なく動く)
              .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
      for (const { lid, title } of inside) {
        // 🔴 入れ物が見つからないときは押せる顔にしない(#1087)
        const gone = !state.entryMetas.has(lid);
        const go = document.createElement(gone ? 'span' : 'button');
        if (go instanceof HTMLButtonElement) go.type = 'button';
        if (!gone) {
          go.setAttribute('data-pkc-action', 'select-entry');
          go.setAttribute('data-pkc-entry', lid);
        }
        go.setAttribute('data-pkc-field', 'inspector-smart-hit');
        go.textContent = title;
        smartBox.append(go);
      }
      /** ⚠ **行ごと畳む**(`<dt>` も一緒に ── 値だけ消すと空の見出しが残る)。 */
      smartBox.hidden = inside.length === 0;
      const dt = smartBox.previousElementSibling;
      if (dt instanceof HTMLElement) dt.hidden = inside.length === 0;
    }
    const backBox = this.rows.get('inspector-backlinks');
    const back = state.backlinks;
    const backDeps = [back, state.entryMetas, meta.lid];
    if (backBox && !this.rowSame('backlinks', backDeps)) {
      this.rowDeps.set('backlinks', backDeps);
      backBox.textContent = '';
      // ⚠ `null`(まだ引いていない)と `undefined`(その field を持たない state)は
      //    どちらも「**データが無い**」── 片方だけ見ると、部分的な state で落ちる
      if (!back || back.lid !== meta.lid) {
        backBox.textContent = '参照元を調べています…';
      } else if (back.failed) {
        // 🔴 調べられなかった(#1087)── 「調べています…」のまま固めず、次の手を言う
        backBox.textContent = '参照元を調べられませんでした。ほかのノートを選んでから、このノートを選び直すと、もう一度調べます';
      } else if (back.lids.length === 0) {
        backBox.textContent = '無し';
      } else {
        for (const otherLid of back.lids) {
          const otherTitle = state.entryMetas.get(otherLid)?.title;
          // ⚠ 相手が消えていても**黙って空にしない**(関係と同じ言い方)。
          //    ただし押しても開けないので、ボタンにしない(#1087)
          const go = document.createElement(otherTitle === undefined ? 'span' : 'button');
          if (go instanceof HTMLButtonElement) go.type = 'button';
          if (otherTitle !== undefined) {
            go.setAttribute('data-pkc-action', 'select-entry');
            go.setAttribute('data-pkc-entry', otherLid);
          }
          go.setAttribute('data-pkc-field', 'inspector-backlink');
          go.textContent = otherTitle ?? '(見つかりません)';
          backBox.append(go);
        }
        if (back.truncated) {
          const more = document.createElement('span');
          more.setAttribute('data-pkc-field', 'inspector-backlinks-more');
          more.textContent = `ほかにもあります(${back.lids.length} 件まで出しています)`;
          backBox.append(more);
        }
      }
    }
    const menBox = this.rows.get('inspector-mentions');
    const men = state.mentions;
    const menDeps = [men, state.entryMetas, meta.lid];
    if (menBox && !this.rowSame('mentions', menDeps)) {
      this.rowDeps.set('mentions', menDeps);
      menBox.textContent = '';
      const items = men !== null && men !== undefined && men.lid === meta.lid ? men.items : [];
      // ⚠ 一覧に居ないノート(消えた・system 領域)は出さない ── 押しても開けない
      const shown = items.filter((it) => state.entryMetas.has(it.lid));
      const empty = shown.length === 0;
      if (menBox.hidden !== empty) menBox.hidden = empty;
      const dt = menBox.previousElementSibling;
      if (dt instanceof HTMLElement && dt.hidden !== empty) dt.hidden = empty;
      for (const it of shown) {
        const line = document.createElement('div');
        line.setAttribute('data-pkc-field', 'inspector-mention');
        const go = document.createElement('button');
        go.type = 'button';
        go.setAttribute('data-pkc-action', 'select-entry');
        go.setAttribute('data-pkc-entry', it.lid);
        go.setAttribute('data-pkc-field', 'inspector-mention-note');
        go.textContent = state.entryMetas.get(it.lid)!.title;
        const n = document.createElement('span');
        n.setAttribute('data-pkc-field', 'inspector-mention-count');
        n.textContent = `${it.count} か所`;
        const make = document.createElement('button');
        make.type = 'button';
        make.setAttribute('data-pkc-action', 'link-mentions');
        make.setAttribute('data-pkc-entry', it.lid);
        make.setAttribute('data-pkc-field', 'inspector-mention-link');
        make.textContent = 'リンクにする';
        make.title = `「${go.textContent}」の本文の ${it.count} か所を、このノートへのリンクにします(コードとリンクの中は変えません)`;
        line.append(go, n, make);
        menBox.append(line);
      }
      if (!empty && men!.truncated) {
        const more = document.createElement('span');
        more.setAttribute('data-pkc-field', 'inspector-mentions-more');
        more.textContent = `ほかにもあります(${shown.length} 件まで出しています)`;
        menBox.append(more);
      }
    }
    /**
     * 🔴 **つながりの図**(#186)。関係(4 種)に加えて、**本文が張っているリンク**も
     * 出す(段③)。
     * ⚠ **点 1 つを図と呼ばない** ── 相手が居なければ行ごと畳む
     *   (「無し」は上の「関係」が既に言っている ── 同じことを 2 回言わない)。
     *
     * ## 🔑 本文のリンクは「新しい問い合わせを 1 つも足さずに」出せる
     *
     * | 向き | どこから取るか | 費用 |
     * |---|---|---|
     * | 出ていく | `state.openBody`(いま開いている本文) | **0**(既に手元にある) |
     * | 入ってくる | `state.backlinks`(#348 で引いている) | **0**(上の「参照元」行と同じ物) |
     *
     * ⚠ **中心の分だけ**である。2 手先のノートが張っているリンクは出ない ──
     *   出すには「N 件の本文を舐める」worker の op が要り、選択のたびに走る。
     *   🔑 **測ってから足す**(founding の「効果が小さいから棄却」ではなく、
     *   「費用を測っていないものを既定にしない」の側)。
     * ⚠ だから図の中で**破線が中心からしか出ていない**のは、そういう仕様である
     *   (「2 手先はリンクを持っていない」ではない)。
     *
     * ⚠ **自己リンクを弾く行は書かない**(2026-08-25、変異試験 L9 が SURVIVED で
     *   教えた)── `buildNeighbourhood` が自己辺を落とすので **no-op** だった。
     *   凡例も `n.edges`(落とした後)を数えるので、件数も嘘にならない。
     *
     * 🔑 **`openBody` の持ち主は見る。** ⚠ ただし「選び替えた直後に前の本文が残る」
     *   からではない ── `SELECT_ENTRY` は `openBody: null` にするので、
     *   **いまの実装ではその状態にならない**(変異試験 L8 が SURVIVED で教えた)。
     *   見る理由は**すぐ上の参照元と同じ**である:この面は
     *   「state がどう作られたか」を知らずに正しくあるべきで、
     *   `backlinks` を `back.lid !== meta.lid` で見ているのと**同じ作法**に揃える。
     *   ⚠ 揃えないと、片方だけ将来の変更に耐える非対称が残る(§7)。
     */
    /**
     * 🔴 **送り先は「開いている窓」1 枚ごとに 1 つ**(同じアプリを 2 枚開いたら 2 つ)。
     * ⚠ 題名が同じ 2 行は見分けにくいが、**送り先が消えるよりはよい** ──
     *   消えるほうは「押せない」ではなく「**押しても違う窓に届く**」形で壊れる。
     */
    const sendBox = this.rows.get('inspector-ext-send');
    if (sendBox) {
      sendBox.textContent = '';
      /**
       * ⚠ **`<dt>` と `<dd>` を対で畳む** ── `<dd>` だけ畳むと、
       *   見出し(「このアプリへ送る」)が中身なしで残る。
       */
      const empty = state.openExtensions.length === 0;
      sendBox.hidden = empty;
      const dt = sendBox.previousElementSibling;
      if (dt instanceof HTMLElement) dt.hidden = empty;
      for (const app of state.openExtensions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('data-pkc-action', 'deliver-to-extension');
        b.setAttribute('data-pkc-ext-link', app.id);
        b.setAttribute('data-pkc-field', 'inspector-ext-send-app');
        // ⚠ 何が渡るかを**具体**で書く(「連携します」では判断できない)
        b.title = `「${meta.title}」の本文を「${app.title}」へ送ります`;
        b.textContent = app.title;
        sendBox.append(b);
      }
    }

    const mapBox = this.rows.get('inspector-relation-map');
    if (mapBox) {
      const linkEdges: { fromLid: string; toLid: string; kind: string }[] = [];
      const openBody = state.openBody?.lid === meta.lid ? state.openBody.body : null;
      if (openBody !== null) {
        for (const to of this.bodyLinks(openBody, state.cid, stale)) {
          linkEdges.push({ fromLid: meta.lid, toLid: to, kind: BODY_LINK_KIND });
        }
      } else {
        this.linkTargets = null; // 本文を閉じたら手放す(常駐させない)
      }
      const backForMap = state.backlinks;
      if (backForMap && backForMap.lid === meta.lid) {
        for (const from of backForMap.lids) {
          linkEdges.push({ fromLid: from, toLid: meta.lid, kind: BODY_LINK_KIND });
        }
      }
      /**
       * 🔴 **入力が前回と同じなら、図を組み直さない**(#1087)。打つたびに `UPDATE_OPEN_BODY` で
       * 届くが、リンクが増減しない限り図の材料(辺・題名)は動かない。
       * ⚠ 計算だけを省く ── 面全体の早期 return ではない(file 冒頭の dead click の戒め)。
       *   図の節点は `data-pkc-action` の委譲で拾われ、組み直しの閉包は持たないので、
       *   残した節点を押しても動く。
       * 🔑 鍵は `relations` / `entryMetas` の**参照**(題名は meta から引く ── ENTRY_STAMPED は
       *   meta を必ず新しい参照にするので、題名の変更は外れない)+ 本文リンクの辺。
       */
      const linkKey = linkEdges.map((e) => `${e.fromLid}>${e.toLid}`).join('\n');
      const m = this.mapMemo;
      let drawn: number;
      if (
        m !== null &&
        m.box === mapBox &&
        m.lid === meta.lid &&
        m.metas === state.entryMetas &&
        m.relations === state.relations &&
        m.linkKey === linkKey
      ) {
        drawn = m.drawn;
      } else {
        const metas = state.entryMetas;
        drawn = renderRelationMap(mapBox, {
          center: meta.lid,
          depth: RELATION_MAP_DEPTH,
          // ⚠ **居場所(親子)は出さない** ── 上の「関係」行と同じ判断である。
          //    入れると図がフォルダの木になり、「つながり」を見に来た user が
          //    見たい物(意味の関係)が埋もれる。
          edges: [
            ...state.relations
              .filter((r) => r.kind !== STRUCTURAL)
              .map((r) => ({ fromLid: r.fromLid, toLid: r.toLid, kind: r.kind })),
            ...linkEdges,
          ],
          // 全ノートの写しを作らない ── 引くのは図に載る数件だけ
          titles: { has: (lid) => metas.has(lid), get: (lid) => metas.get(lid)?.title },
        });
        this.mapMemo = {
          box: mapBox,
          lid: meta.lid,
          metas,
          relations: state.relations,
          linkKey,
          drawn,
        };
      }
      // ⚠ `<dt>` は `<dd>` の直前 ── 値だけ畳むと**見出しだけ残る**
      const dt = mapBox.previousElementSibling;
      mapBox.hidden = drawn === 0;
      if (dt instanceof HTMLElement) dt.hidden = drawn === 0;
    }
    /**
     * 相手の候補。⚠ **出し切れないときは件数を書く**(黙って切らない)。
     * ⚠ 自分自身は候補から外す(張れないものを見せない)。
     */
    /**
     * 🔴 **候補は、欄に焦点が当たったときに詰める**(#1087)。
     *
     * 直す前はノートを選ぶたびに 200 個の `<option>` を作り直していた ── 平置き 3,000 行で
     * 実ブラウザの trace を取ると、選ぶ 1 回あたり style の再計算が約 12ms・JS が約 25ms
     * (`<input list>` が選択肢の増減のたびに無効化されるため)。⚠ 候補が見えるのは**欄を
     * 触ったときだけ**なので、触る前に詰める理由が無い。
     * ⚠ 焦点が既に欄に在るなら、その場で詰め直す(打っている最中に候補が古くならない)。
     */
    this.candidateSource = { metas: state.entryMetas, relations: state.relations, lid: meta.lid };
    if (this.relAdd && this.relAdd.target.ownerDocument.activeElement === this.relAdd.target) {
      this.fillCandidates();
    }
    /**
     * 🔴 **いま使われているタグを候補に出す**(#494 段②)。
     *
     * > issue の求め:「**既にあるタグから選べる**(打ち間違いで別のタグを増やさない)」
     *
     * ⚠ **候補は近道であって、打てる語の一覧ではない** ── `<datalist>` は
     *   打った字をそのまま通すので、新しいタグは今までどおり打てる。
     * ⚠ **自分が既に持っているタグは外す** ── 押しても「既に付いています」に
     *   なるだけで、候補の場所を食う。
     * ⚠ 集めるのは**焦点が当たったとき**(`binder` が `ASK_TAG_SUGGESTIONS` を撃つ)
     *   ── ここで頼むと、ノートを選び替えるたびに全走査が走る。
     */
    if (this.tagCandidates) {
      const mine = new Set(tagScan === null ? [] : tagScan.view.doc);
      this.tagCandidates.textContent = '';
      for (const t of state.tagSuggestions ?? []) {
        if (mine.has(t)) continue;
        const opt = document.createElement('option');
        opt.value = t;
        this.tagCandidates.append(opt);
      }
    }
    // 🔑 字は端末の暦日、`datetime` 属性は UTC の瞬間(機械可読・読み上げ向け。#709)
    this.setTimeRow('inspector-created', meta.createdAt);
    this.setTimeRow('inspector-updated', meta.updatedAt);
    /**
     * 🔴 **本文の文字数と読了目安**(#1112)。
     * フォルダなど本文を持たないエントリでは非表示。
     * 本文を開いているときはその長さ、閉じていれば meta.bodyChars を使う。
     */
    const statsDd = this.rows.get('inspector-stats');
    if (statsDd) {
      const dt = statsDd.previousElementSibling;
      const isFolder = meta.archetype === 'folder';
      // 🔴 添付ノートの本文は「設定の行」だけ ── その長さを文字数として出さない(依頼 164)。大きさ・種類は下の行
      const isAttachment = meta.archetype === 'attachment';
      // ⚠ 分数の元は**開いている本文**(題名の下と同じ字)。閉じている間は字数だけ(#1087)
      const openedBody = state.openBody?.lid === meta.lid ? state.openBody.body : null;
      // 🔑 字数をまだ知らない(本文待ち・保存済みの長さも無い)間は畳まず、場所だけ取る(`PENDING_ATTR`)
      const unknown = openedBody === null && meta.bodyChars === null;
      // ⚠ 読み込みに失敗したら待たない(従来どおり畳む)
      const failed = unknown && bodyLoadFailed(state);
      const pending = !isFolder && !isAttachment && unknown && !failed;
      const hide = isFolder || isAttachment || failed;
      statsDd.hidden = hide;
      if (dt instanceof HTMLElement) dt.hidden = hide;
      setPending(statsDd, pending);
      if (hide || pending) this.statsEstimate = null;
      if (pending) setText(statsDd, '…');
      if (!hide && !pending) {
        /**
         * 🔴 **字数は見た目の字数(書記素)**(依頼 165 / 315)。閉じていて本文が手元に無い間だけ、
         *   保存済みの長さ(UTF-16)をそのまま出す ── 開いたら数え直す。
         * 🔴 **字数も分数も、打鍵が止まってから**(#1087)。分数の元(`estimateReadingTime`)も書記素の数え直しも
         *   本文の全文を読む(400KB で毎打鍵 5〜8ms)。目次・チェック項目と同じく、編集中で前回の見積りが
         *   在るときは**前回の数を出したまま**、止まってから 1 回だけ読み直す。
         */
        let estimate: ReadingTimeEstimate | null = null;
        let chars = meta.bodyChars;
        if (openedBody === null) {
          this.statsEstimate = null;
        } else {
          if (stale && this.statsEstimate !== null && this.statsEstimate.body !== openedBody) {
            this.scanDeferred = true;
            // 分割を要さない本文は常に最新(`length`)。絵文字などを含むときだけ前回の数を出したままにする
            const live = cheapGraphemeCount(openedBody);
            if (live !== null) this.statsEstimate = { ...this.statsEstimate, chars: live };
          } else if (this.statsEstimate?.body !== openedBody) {
            this.statsEstimate = {
              body: openedBody,
              estimate: estimateReadingTime(openedBody),
              chars: countGraphemes(openedBody),
            };
          }
          estimate = this.statsEstimate!.estimate;
          chars = this.statsEstimate!.chars;
        }
        setText(statsDd, formatBodyStatsFor(chars, estimate));
      }
    }
    /**
     * 🔴 **添付ノートの大きさ**(依頼 164)と、**フォルダの中身の件数**(依頼 168)。
     * ⚠ どちらも持たないノートでは**行ごと畳む**(`<dt>` も一緒に ── 目次・添付と同じ作法)。
     * ⚠ 大きさは設定の行に書かれた値(`attachment.size`)。書いていないとき(旧い取り込み)は出さない ── 嘘の「0 B」を出さない。
     */
    const sizeDd = this.rows.get('inspector-file-size');
    if (sizeDd) {
      const text = attach !== null && attach.size !== null ? humanBytes(attach.size) : null;
      sizeDd.hidden = text === null;
      const dt = sizeDd.previousElementSibling;
      if (dt instanceof HTMLElement) dt.hidden = text === null;
      if (text !== null) setText(sizeDd, text);
    }
    const kidsDd = this.rows.get('inspector-children');
    if (kidsDd) {
      let text: string | null = null;
      if (meta.archetype === 'folder') {
        const m = this.childrenMemo;
        if (m === null || m.lid !== meta.lid || m.metas !== state.entryMetas || m.relations !== state.relations) {
          this.childrenMemo = {
            lid: meta.lid,
            metas: state.entryMetas,
            relations: state.relations,
            n: buildStructuralChildrenIndex(state.entryMetas, state.relations)(meta.lid).length,
          };
        }
        text = `${this.childrenMemo!.n.toLocaleString('ja-JP')} 件`;
      }
      kidsDd.hidden = text === null;
      const dt = kidsDd.previousElementSibling;
      if (dt instanceof HTMLElement) dt.hidden = text === null;
      if (text !== null) setText(kidsDd, text);
    }
    /**
     * 🔴 **チェック項目の進み具合**(#1216)。「文字数」の直下に 1 行。
     * ⚠ **0 件なら行ごと畳む**(`<dt>` も一緒に ── 目次・添付と同じ作法)。本文が読めていない
     *   (一覧を眺めているだけ / フォルダ)ときも畳む ── 嘘の「0 件」を出さない。
     * ⚠ 数えるのは `countDrawnTasks`(画面に描かれるチェック欄。かんばんの多めの数え方ではない。依頼 316)。
     * 🔑 押すと本文が書き換わり、この面は状態が動くたびに描き直すので、新しい配線は無い。
     *   ⚠ 編集中は**保存後に**数が動く(文字数と同じ限界)。
     */
    const tasksDd = this.rows.get('inspector-tasks');
    if (tasksDd) {
      const dt = tasksDd.previousElementSibling;
      const taskBody = state.openBody?.lid === meta.lid ? state.openBody.body : null;
      let text: string | null = null;
      if (taskBody === null) {
        this.taskCount = null;
      } else {
        if (stale && this.taskCount !== null && this.taskCount.body !== taskBody) {
          this.scanDeferred = true;
        } else if (this.taskCount?.body !== taskBody) {
          // 🔴 数えるのは画面に描かれるチェック欄(#1163 依頼 316)── かんばんの多めの数え方ではない
          const drawn = countDrawnTasks(taskBody);
          this.taskCount = { body: taskBody, total: drawn.total, done: drawn.done };
        }
        text = formatTaskProgress(this.taskCount!.total, this.taskCount!.done);
      }
      tasksDd.hidden = text === null;
      if (dt instanceof HTMLElement) dt.hidden = text === null;
      if (text !== null) setText(tasksDd, text);
    }
    this.scanLid = state.openBody?.lid === meta.lid ? meta.lid : null;
    this.paintDate(meta, editing, blockedNote);
    this.paintOwner(state, meta, editing, blockedNote);
    this.paintSyncScope(state, meta);
    this.paintPageLayout(state, meta, blockedNote);
    this.paintRelationAdd(editing, blockedNote);
    // 🔴 **どのファイルから来たか**を出す(2026-08-05)── 出さないと、書き戻しが
    //    「どこへ」書くのか分からない操作になる。⚠ 行の有無は形(= build 側)
    if (link !== null) this.setRow('inspector-linked-file', link);

    /**
     * 🔴 **編集中は押せなくする**(P8 段⑲)。
     *
     * 直す前は 3 つとも押せる見た目のまま出ていたが、実際には
     * `DELETE_ENTRY` / `SHOW_HISTORY` が `phase !== 'ready'` で**黙って何もしない**
     * ── 押しても画面が 1 ドットも変わらず、user には「壊れている」としか見えない。
     * ⚠ **消さずに、押せなくする**(業務画面の作法「同じものが常に同じ場所にある」)。
     * ⚠ 理由を `title` に書く ── 押せない理由が分からないほうが困る。
     * (`editing` の判定は上で 1 度だけ採ってある ── #513)
     */
    /**
     * 🔴 **フォルダ書き出しはフォルダのときだけ**(#399 ①)。
     * ⚠ 出しっぱなしにすると、ノートで押したとき `folderSource` が投げて
     *   「書き出しに失敗しました」と出る ── **押せるのに必ず失敗する**のは、
     *   押せない(畳んである)より悪い。
     */
    const folderBtn = this.buttons.get('export-folder');
    // 🔴 配布パッケージ(#2098 後半)もフォルダのときだけ ── 同じ門で畳む(塊の器は下でバックアップと一緒に畳む)
    const folderSiteBtn = this.buttons.get('export-folder-site');
    if (folderSiteBtn) folderSiteBtn.hidden = meta.archetype !== 'folder';
    if (folderBtn) {
      folderBtn.hidden = meta.archetype !== 'folder';
      /**
       * 🔴 **1 件しか持たない塊(`this-folder`)は、畳むとき塊ごと畳む**
       *   (#1029 段 C)。⚠ ボタンだけ `hidden` にすると、**塊を包む器
       *   (`data-pkc-group='this-folder'`)は空のまま残り**、その両隣の間
       *   (`gap`)が二重に空く(§1「これが無いと壊れると書いたら…」の逆 ──
       *   ここは「無くても壊れない」ではなく「**在ると余計な間が空く**」)。
       */
      if (
        folderBtn.parentElement instanceof HTMLElement &&
        folderBtn.parentElement.getAttribute('data-pkc-field') === 'inspector-action-group'
      ) {
        folderBtn.parentElement.hidden = folderBtn.hidden;
      }
    }
    // 🔴 「中にノートを作る」も同じ門(#215)── 入れ物でなければ畳む
    const inFolderBtn = this.buttons.get('create-in-folder');
    if (inFolderBtn) inFolderBtn.hidden = meta.archetype !== 'folder';
    // 🔴 種類を変える口はノートとログにだけ(台帳 #1852 I2 / 依頼 157)── 判定は `canChangeKind` 1 本
    const kindBtn = this.buttons.get('change-entry-kind');
    if (kindBtn) kindBtn.hidden = !canChangeKind(meta.archetype);
    // 🔴 字幕ファイルは、時刻つきの行があるノートにだけ(#1447。本文の読みは `hasTranscriptCues` 1 本)。
    //   鍵は `taskCount` と同じ**本文の字そのもの**(描き直しのたびに全文を読み直さない)。⚠ 編集中(stale)は前回の値のまま
    const srtBtn = this.buttons.get('export-entry-srt');
    if (srtBtn) {
      const body = state.openBody?.lid === meta.lid ? state.openBody.body : null;
      if (body === null) {
        this.srtCues = null;
      } else if (stale && this.srtCues !== null && this.srtCues.body !== body) {
        this.scanDeferred = true;
      } else if (this.srtCues?.body !== body) {
        this.srtCues = { body, has: hasTranscriptCues(body) };
      }
      const show = this.srtCues?.has === true;
      if (srtBtn.hidden === show) srtBtn.hidden = !show;
    }
    // 🔴 保存したスタックにだけ出す(#633 段③)── `export-folder` と同じ作法(消さずに畳む)
    const stackBtn = this.buttons.get('stack-load');
    if (stackBtn) stackBtn.hidden = meta.archetype !== STACK_ARCHETYPE;
    this.paintAdoptImages(state, meta.lid, stale);
    for (const [action, b] of this.buttons) {
      /**
       * 🔴 **判定は `entryActionHint` 1 か所**(着地前レビュー 🔴2)。
       *
       * ⚠ 直す前はここに **2 本目の「どれが動的か」**が生えていた
       *   (`action === 'write-back-file'` の三項)。しかも `archetype: null` を
       *   固定していたので、**情報ペインは文脈で変わる説明を永久に受け取れない** ──
       *   2 つ目の動的な説明を足した日、**右クリックには届き、ここには届かない**。
       * 🔑 いまの出力は 1 バイトも変わらない(`entryActionHint` は `write-back-file`
       *   以外で `ctx` を読まない)。変わるのは**次に足したとき**である。
       */
      const title = entryActionHint(action, {
        archetype: meta.archetype,
        linkedFile: link,
      });
      /**
       * 🔴 **居場所(`data-pkc-entry`)を必ず書き直す** ── ここを落とすと、
       * 選択を切り替えたあとのボタンが**前のノートを指したまま**になる。
       * 「削除」がそれをやると**別のノートを消す**(ファイラの帯で実際に踏んだ形)。
       */
      setAttr(b, 'data-pkc-entry', meta.lid);
      // 🔴 フォルダのときの書き出し 5 つは押せない(中のノートは入らない。理由は `title` に先に出す ── #1163 依頼 53-1)
      const folderBlocked = meta.archetype === 'folder' && FOLDER_EXPORT_BLOCKED_ACTIONS.has(action);
      if (b.disabled !== (editing || folderBlocked)) b.disabled = editing || folderBlocked;
      // 🔴 画面に出す常用(#2177 段 2)は「名前: 起きること」+ ショートカットキー(標準書 §5)。一覧の元(隠したボタン)は名前を繰り返さない
      const named = this.namedActions.has(action)
        ? action === 'start-edit'
          ? hintTitle(`${ENTRY_ACTION_LABELS[action]!}: ${title}`, 'edit-entry')
          : `${ENTRY_ACTION_LABELS[action]!}: ${title}`
        : title;
      const shown = editing ? withBlockedNote(named, blockedNote) : named;
      if (b.title !== shown) b.title = shown;
    }
    /**
     * 🔴 **「書き出す ▾」も同じ門を通す**(#1029 / #501)。一覧の項目は押した瞬間に隠した元のボタンから読む
     *   (`disabled` / `title` / `hidden` は上の loop が書いたもの)── 編集中は一覧そのものを開けない。
     */
    // 🔴 「アプリで開く ▾」も同じ門(#1966 3-3)── 編集中は開けない(理由は帯の直上の字と title)
    const appMenu = this.appMenuBtn;
    if (appMenu) {
      setAttr(appMenu, 'data-pkc-entry', meta.lid);
      if (appMenu.disabled !== editing) appMenu.disabled = editing;
      const appTitle = editing ? withBlockedNote(APP_MENU_HINT, blockedNote) : APP_MENU_HINT;
      if (appMenu.title !== appTitle) appMenu.title = appTitle;
    }
    // 🔴 「ノートを編集する」は中央の帯と**同じ条件**(`detail.ts` の `disabled = !bodyReady`。判定の正本は `withEditReady`)。
    //   編集中は上の loop が既に押せなくしている ── ここは「本文がまだ届いていない」を足すだけ
    const editBtn = this.buttons.get('start-edit');
    if (editBtn && !editing && state.openBody?.lid !== meta.lid) {
      editBtn.disabled = true;
      editBtn.title = `${ENTRY_ACTION_LABELS['start-edit']!}: 本文を読み込んでいます…`;
    }
    const moreMenu = this.moreMenuBtn;
    if (moreMenu) {
      setAttr(moreMenu, 'data-pkc-entry', meta.lid);
      if (moreMenu.disabled !== editing) moreMenu.disabled = editing;
      const moreTitle = editing ? withBlockedNote(INSPECTOR_MORE_HINT, blockedNote) : INSPECTOR_MORE_HINT;
      if (moreMenu.title !== moreTitle) moreMenu.title = moreTitle;
    }
    const exportMenu = this.exportMenuBtn;
    if (exportMenu) {
      setAttr(exportMenu, 'data-pkc-entry', meta.lid);
      if (exportMenu.disabled !== editing) exportMenu.disabled = editing;
      const menuTitle = editing ? withBlockedNote(EXPORT_MENU_HINT, blockedNote) : EXPORT_MENU_HINT;
      if (exportMenu.title !== menuTitle) exportMenu.title = menuTitle;
    }
    /**
     * 🔴 **押せない理由を、帯の直上に字で出す**(#715)。
     * ⚠ 直す前は `disabled` と `title` だけだった ── 見た目は押せるボタンと同じで、
     *   理由は**乗せないと読めない**。押しても何も起きないボタンを user が探していた。
     * ⚠ 字は phase から導く(#516)── 保存に失敗した保護中に「編集中」と言わない。
     *   出口は**ボタンの字**(保存 / キャンセル)で言う(C11 で乗せたときの字と揃えた)。
     */
    if (this.editingNote) {
      /*
       * 🔴 **使い分けごと `blockedActionNote` を呼ぶ**(2026-09-08、着地前レビュー)。
       * ⚠ 直す前はここに `phase === 'editing' ? EDITING_NOTE : blockedNote` という
       *   **同じ三項の 2 本目**が在った ── #761 の commit が「使い分けは 1 か所へ
       *   寄せた」と書いていたのに、寄せたのは**定数だけ**だった(CLAUDE.md §7)。
       * ⚠ 出る字は 1 文字も変わらない(同じ式である)。変わるのは**次に phase が
       *   増えたとき** ── 直す前は左の列だけ新しい字になり、ここが古い字のまま残った。
       */
      const noteText = blockedActionNote(state.phase) ?? '';
      if (this.editingNote.textContent !== noteText) this.editingNote.textContent = noteText;
      if (this.editingNote.hidden !== !editing) this.editingNote.hidden = !editing;
    }

    // ⚠ **中身を入れ終わってから**戻す(空の器に書いても丸められる)。
    //    ⚠ 同じノートを描き直しただけのときは**触らない** ── 触ると、
    //      保存の ack が届いた瞬間にスクロールが戻る
    if (noteChanged) {
      this.shownLid = lid;
      this.scroll.use(meta.lid);
    }
  }

  /**
   * 🔴 **外部の画像を取り込むボタンを塗る**(#264 段①)。
   *
   * ⚠ **本文が手元に在るときだけ**数える(`openBody`)── 一覧を眺めているだけの
   *   ときは 0 枚に見えるので**畳む**。⚠ 「0 枚」と書いて出すと、本当に 0 枚の
   *   ノートと**見分けが付かない**(嘘の断定 ── タグ行と同じ罠)。
   *   ⚠ **`null` を `''` に替えても振る舞いは同じ**である(変異試験 M19 が
   *   SURVIVED で教えた ── どちらも 0 枚 = 畳む)。**等価な変異**なので test を
   *   足して殺すことはできない ── 上の 2 行が守っているのは
   *   「**持ち主を見る**」ことであって、`null` という綴りではない。
   * ⚠ **枚数を文言に入れる** ── 押すとその数だけ外へ通信するので、規模を先に見せる。
   *   ⚠ 数えるのは**宛先の数**である(同じ URL が 2 回出ても 1)。
   */
  private paintAdoptImages(state: AppState, lid: string, stale: boolean): void {
    const b = this.buttons.get('adopt-external-images');
    if (!b) return;
    const body = state.openBody?.lid === lid ? state.openBody.body : null;
    let count = 0;
    if (body === null) {
      // ⚠ **憶えたものを手放す**(不可侵指示 2026-07-27「ライフサイクル終端での
      //   速やかな破棄」)── 本文を閉じたあとも文字列を握っていると、
      //   1 件ぶんの本文が常駐したままになる。
      //   ⚠ **この 1 行は画面を 1 ドットも変えない** ── 外しても畳みも枚数も
      //   同じなので、test では守れない(守っているのは常駐メモリだけである)。
      this.imgCount = null;
    } else {
      // 🔴 編集中で前回の枚数が在るなら、前回の枚数を出したまま止まってから 1 回数え直す(#1087。
      //   400KB で毎打鍵 6〜9ms ── 目次・チェック項目と同じ作り)
      if (stale && this.imgCount !== null && this.imgCount.body !== body) {
        this.scanDeferred = true;
      } else if (this.imgCount?.body !== body) {
        this.imgCount = { body, count: externalImageUrls(body).length };
      }
      count = this.imgCount!.count;
    }
    b.hidden = count === 0;
    if (count === 0) return;
    // ⚠ 字を入れるのは**札の span** ── ボタン自身に入れると図案ごと消える
    //    (`iconButton` が `data-pkc-field="label"` で作っている)
    const label = b.querySelector<HTMLElement>('[data-pkc-field="label"]');
    if (label) setText(label, adoptImagesLabel(count));
  }

  /** 値を入れる。⚠ 器に無い field を書こうとしたら形の宣言が漏れている。 */
  private setRow(field: string, value: string): void {
    const dd = this.rows.get(field);
    if (dd) setText(dd, value);
  }

  /**
   * 時刻の行(作成 / 更新)。字は `formatStoredMinute`(端末の日付と時刻。日付だけの値は日付のみ。#1163 依頼 166)、
   * `<time datetime>` に UTC の瞬間を置く(#709。cowork 推薦 ── 読み上げにも効く)。
   * ⚠ `<time>` は 1 度作って使い回す(`setRow` の textContent 差し替えは子を消す)。
   * ⚠ 瞬間として読めない値(`—` / 形の違う字)は属性を**外す** ── 古い値を残さない。
   */
  private setTimeRow(field: string, value: string | null | undefined): void {
    const dd = this.rows.get(field);
    if (!dd) return;
    let t = dd.querySelector<HTMLTimeElement>('time');
    if (t === null) {
      t = document.createElement('time');
      dd.append(t);
    }
    setText(t, formatStoredMinute(value));
    const iso = storedInstantIso(value);
    if (iso === null) t.removeAttribute('datetime');
    else setAttr(t, 'datetime', iso);
  }

  /**
   * 🔴 **ノート 1 件の日付**を塗る(#292 段④)。
   *
   * ⚠ **「置けるなら外せる」** ── 付ける口だけ出すと、間違えて付けた日付を
   *   本文の frontmatter を開いて手で消すまで戻せない(片道を作らない)。
   * ⚠ 器は使い回す(押す寸前のボタンを作り直さない)。
   */
  private paintDate(meta: EntryMeta, editing: boolean, blockedNote: string): void {
    const dd = this.rows.get('inspector-date');
    if (!dd) return;
    let set = dd.querySelector<HTMLButtonElement>('[data-pkc-action="set-entry-date"]');
    let clear = dd.querySelector<HTMLButtonElement>('[data-pkc-action="clear-entry-date"]');
    if (set === null) {
      set = document.createElement('button');
      set.type = 'button';
      set.setAttribute('data-pkc-action', 'set-entry-date');
      clear = document.createElement('button');
      clear.type = 'button';
      clear.setAttribute('data-pkc-action', 'clear-entry-date');
      clear.textContent = '日付を外す';
      dd.append(set, clear);
    }
    const has = meta.date !== null;
    // 🔑 日付の見せ方は `formatStoredDate` 1 本(一覧・情報列と同じ規則)
    const label = has ? formatStoredDate(meta.date) : '日付を付ける';
    if (set.textContent !== label) set.textContent = label;
    // 🔴 日付が在るとき、このボタンは**値(日付そのもの)**で、押すとピッカーが開く ── 担当の名前と同じく字のまま置く(`app.css` の `data-pkc-has-value`)。
    //   日付が無いとき(「日付を付ける」)は操作なので標準のボタン
    if (has) set.setAttribute('data-pkc-has-value', '');
    else set.removeAttribute('data-pkc-has-value');
    /**
     * 🔴 編集中は押せなくする(#513)── 直す前はピッカーの全手順(開く → 選ぶ →
     * 確定)を**完走させてから**reducer が黙って捨てていた。
     */
    set.disabled = editing;
    const setBase = has ? '日付を選び直します' : 'このノート 1 件を、その日の予定にします';
    set.title = editing ? withBlockedNote(setBase, blockedNote) : setBase;
    // ⚠ **押しても何も起きないボタンを出さない**(日付が無ければ外すものが無い)
    if (clear) {
      clear.hidden = !has;
      clear.disabled = editing;
      clear.title = editing
        ? withBlockedNote('日付を外します', blockedNote)
        : '日付を外します(ノートは消えません)';
    }
  }

  /**
   * 🔴 **ノート 1 件の担当**を塗る(#283)。
   *
   * - 担当の名前は**連絡先のノートの題名と字で一致すれば押せる札**(連絡先へ飛ぶ)。一致しなければ字のまま。
   * - ⚠ **「置けるなら外せる」**(片道を作らない)── 付ける / 変えるボタンと、外すボタンの両方を持つ。
   * - 読むのは**開いている本文の前書き**(列に持たない ── 保存の形を変えない)。本文がまだ来ていない間は何も出さない。
   * - ⚠ 器は使い回す(押す寸前のボタンを作り直さない)。
   */
  private paintOwner(state: AppState, meta: EntryMeta, editing: boolean, blockedNote: string): void {
    const dd = this.rows.get('inspector-owner');
    if (!dd) return;
    const body = state.openBody?.lid === meta.lid ? state.openBody.body : null;
    const dt = dd.previousElementSibling;
    // フォルダなど本文を持たない種類は、行ごと畳む。本文がまだ無い(読み込み中)間は、場所だけ取って見せない
    // (「無し」と嘘をつかない・届いたときに下の操作を押し下げない ── `PENDING_ATTR`)
    const bodyKind = meta.archetype !== 'folder';
    // ⚠ 読み込みに失敗したら待たない(届かない物のために空き地を残さない ── 従来どおり畳む)
    const failed = body === null && bodyLoadFailed(state);
    const pending = bodyKind && body === null && !failed;
    const show = bodyKind && !failed;
    dd.hidden = !show;
    if (dt instanceof HTMLElement) dt.hidden = !show;
    setPending(dd, pending);
    if (!show) return;
    // ⚠ 待っている間は「担当が無い」形で場所を取る(前のノートの担当の名前を持ち越さない)
    const owner = body === null ? null : readScheduleOwner(parseFrontmatter(body).meta);
    let name = dd.querySelector<HTMLElement>('[data-pkc-field="inspector-owner-name"]');
    let set = dd.querySelector<HTMLButtonElement>('[data-pkc-action="set-entry-owner"]');
    let clear = dd.querySelector<HTMLButtonElement>('[data-pkc-action="clear-entry-owner"]');
    if (set === null) {
      set = document.createElement('button');
      set.type = 'button';
      set.setAttribute('data-pkc-action', 'set-entry-owner');
      clear = document.createElement('button');
      clear.type = 'button';
      clear.setAttribute('data-pkc-action', 'clear-entry-owner');
      clear.textContent = '担当を外す';
      dd.append(set, clear);
    }
    const contact = owner === null ? null : contactLidFor(owner, state.contactScan?.cards ?? []);
    // 名前は、連絡先と一致するか(押せる札)・しないか(字)で要素の種類が変わる ── 作り直す
    const wantTag = owner === null ? null : contact === null || contact === meta.lid ? 'span' : 'button';
    if (name !== null && (wantTag === null || name.tagName.toLowerCase() !== wantTag)) {
      name.remove();
      name = null;
    }
    if (wantTag !== null) {
      if (name === null) {
        name = document.createElement(wantTag);
        if (name instanceof HTMLButtonElement) name.type = 'button';
        name.setAttribute('data-pkc-field', 'inspector-owner-name');
        dd.prepend(name);
      }
      if (name.textContent !== owner) name.textContent = owner;
      if (contact !== null && contact !== meta.lid) {
        name.setAttribute('data-pkc-action', 'select-entry');
        name.setAttribute('data-pkc-entry', contact);
        name.title = '連絡先のノートを開きます';
      } else {
        name.removeAttribute('data-pkc-action');
        name.removeAttribute('data-pkc-entry');
        setTipTitle(name, null);
      }
    }
    const label = owner === null ? '担当を付ける' : '担当を変える';
    if (set.textContent !== label) set.textContent = label;
    set.disabled = editing;
    const setBase = owner === null ? 'このノートの担当者を、名前で付けます' : '担当者の名前を書き換えます';
    set.title = editing ? withBlockedNote(setBase, blockedNote) : setBase;
    if (clear) {
      // ⚠ 押しても何も起きないボタンを出さない(担当が無ければ外すものが無い)
      clear.hidden = owner === null;
      clear.disabled = editing;
      clear.title = editing ? withBlockedNote('担当を外します', blockedNote) : '担当を外します(ノートは消えません)';
    }
  }

  /**
   * 🔴 **ページ設定**を塗る(v4.0 Phase 1 / PR-03)。
   *
   * - 印刷レイアウト表示の切替(`aria-pressed`)── この端末の見方(`pkc3.print-layout`)。
   * - このノートの紙面・余白・段組み・字体の 4 つの選択欄。先頭は常に「アプリの設定に従う」(選ぶとキーが前書きから消える)。
   * - 1 つ以上ノート個別の指定があるときだけ「すべてアプリの設定に戻す」を押せる(片道を作らない)。
   * - ⚠ 編集中などは担当・日付と同じ規律で押せなくする(断りの字を添える)。本文がまだ届いていない間は選べない。
   * - ⚠ 器は使い回す(押す寸前の選択欄を作り直さない)。値は前書きから読む(本文が同じなら読み直さない)。
   */
  private paintPageLayout(state: AppState, meta: EntryMeta, blockedNote: string): void {
    const dd = this.rows.get('inspector-page-layout');
    if (!dd) return;
    const dt = dd.previousElementSibling;
    const body = state.openBody?.lid === meta.lid ? state.openBody.body : null;
    const failed = body === null && bodyLoadFailed(state);
    const show = noteLayoutApplies(meta.lid, meta.archetype) && !failed;
    dd.hidden = !show;
    if (dt instanceof HTMLElement) dt.hidden = !show;
    if (!show) return;
    // 🔴 **既定で閉じる**(気づいた点 2 / 2026-12-17)── 常用ではない設定(Tier 4)なので、1 行の要約と
    //   「変える」ボタンだけを出し、切替・4 つの選択欄・戻すボタンは押したときに開く箱の中へ入れる。
    //   ⚠ `<details>` は使わない(主要な導線を畳まない作法 ── `toggle-container-repair` と同じ hidden の付け外し)。
    //   ⚠ 箱は使い回す ── 開いた状態は描き直しても保つ(押した user の意図を描き直しで消さない)。
    const { summary, box } = ensurePageLayoutFold(dd);
    // 🔑 部品と塗り方は書式の帯の「ページ設定 ▾」と同じ 1 本(`note-layout-controls.ts`)
    const controls = ensureNoteLayoutControls(box, 'inspector-print-layout');
    if (this.layoutOf?.body !== body) this.layoutOf = { body, spec: body === null ? EMPTY_NOTE_LAYOUT : readNoteLayout(body) };
    const text = noteLayoutSummary(this.layoutOf.spec);
    if (summary.textContent !== text) summary.textContent = text;
    // 🔴 押せるかは reducer と同じ判定(`noteLayoutBlockReason`)── 編集中のそのノートは下書きへ書ける(PR-04)
    const blocked = noteLayoutBlockReason(state, meta.lid);
    // ⚠ 理由の字は列の上の 1 行と同じ(phase の断りは `blockedActionNote` の言い切り。章の欄などは `blocked` 自身が言い切り)
    const note = blocked === null ? '' : blockedNote !== '' ? blockedNote : blocked;
    paintNoteLayoutControls(controls, this.layoutOf.spec, blocked !== null || body === null, (base) =>
      note === '' ? base : withBlockedNote(base, note),
    );
  }

  /**
   * 🔴 **同期対象**を塗る(#2066 段 5-B)。
   * - 状態を言葉で出す(直接指定 / 親フォルダ配下 / 関連 / 親フォルダの階層のみ / 対象外)。
   * - ⚠ **置けるなら外せる**: 直接指定でなければ「同期対象にする」、直接指定なら「同期対象から外す」。
   * - 親フォルダ配下で含まれているときは、どのフォルダから来ているかを添える。
   * - ⚠ 器は使い回す(押す寸前のボタンを作り直さない)。
   */
  private paintSyncScope(state: AppState, meta: EntryMeta): void {
    const dd = this.rows.get('inspector-sync-scope');
    if (!dd) return;
    const dt = dd.previousElementSibling;
    const view = state.syncScope;
    const show = selectiveActive(view) && !isReservedSyncLid(meta.lid);
    dd.hidden = !show;
    if (dt instanceof HTMLElement) dt.hidden = !show;
    if (!show) return;
    let status = dd.querySelector<HTMLElement>('[data-pkc-field="inspector-sync-scope-status"]');
    let via = dd.querySelector<HTMLElement>('[data-pkc-field="inspector-sync-scope-via"]');
    let add = dd.querySelector<HTMLButtonElement>('[data-pkc-action="sync-select-entry"]');
    let remove = dd.querySelector<HTMLButtonElement>('[data-pkc-action="sync-unselect-entry"]');
    if (status === null || via === null || add === null || remove === null) {
      dd.textContent = '';
      status = document.createElement('span');
      status.setAttribute('data-pkc-field', 'inspector-sync-scope-status');
      via = document.createElement('span');
      via.setAttribute('data-pkc-field', 'inspector-sync-scope-via');
      add = document.createElement('button');
      add.type = 'button';
      add.setAttribute('data-pkc-action', 'sync-select-entry');
      add.textContent = SELECTIVE_ADD_LABEL;
      remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('data-pkc-action', 'sync-unselect-entry');
      remove.textContent = SELECTIVE_REMOVE_LABEL;
      remove.title = '直接指定を外します。ノートは消えず、他の端末のノートも削除されません';
      dd.append(status, via, add, remove);
    }
    const reason = view.reasons.get(meta.lid);
    const text = reason === undefined ? SELECTIVE_OUTSIDE_LABEL : SELECTIVE_REASON_LABELS[reason];
    if (status.textContent !== text) status.textContent = text;
    setAttr(status, 'data-pkc-sync-scope', reason ?? 'outside');
    // 親フォルダ配下: どのフォルダから来ているかを添える
    const from = reason === 'descendant' ? view.via.get(meta.lid) : undefined;
    const fromTitle = from === undefined ? null : (state.entryMetas.get(from)?.title ?? null);
    const viaText = from === undefined ? '' : `親フォルダ「${fromTitle === null || fromTitle === '' ? '(無題)' : fromTitle}」が同期対象のため含まれます`;
    if (via.textContent !== viaText) via.textContent = viaText;
    via.hidden = viaText === '';
    const direct = view.directLids.has(meta.lid);
    add.hidden = direct;
    remove.hidden = !direct;
    // 🔴 フォルダは「配下も」と言う(押すと何が運ばれるかを先に読ませる)
    add.title = meta.archetype === 'folder' ? 'このフォルダ配下を同期対象にします(中のエントリもまとめて同期します)' : 'このエントリを、他の端末との同期対象にします';
    setAttr(add, 'data-pkc-entry', meta.lid);
    setAttr(remove, 'data-pkc-entry', meta.lid);
  }

  /**
   * 🔴 関係を足す帯も編集中は押せなくする(#513)。
   * ⚠ この帯は操作の帯の loop(`this.buttons`)の**対象外**なので、個別に塗る ──
   *   直す前は編集中も押せて、reducer が黙って捨て、**欄だけ空になっていた**。
   */
  private paintRelationAdd(editing: boolean, blockedNote: string): void {
    const bar = this.relAdd;
    if (!bar) return;
    bar.target.disabled = editing;
    bar.kind.disabled = editing;
    bar.add.disabled = editing;
    const base = '選んでいるノートから、つなぐ先のノートへつながりを付けます';
    bar.add.title = editing ? withBlockedNote(base, blockedNote) : base;
  }

  /**
   * 相手の候補を詰める(#1087)。⚠ 自分自身は外す(張れないものを見せない)。
   * ⚠ 出し切れないときは件数を書く(黙って切らない)。
   */
  private fillCandidates(): void {
    const src = this.candidateSource;
    if (!this.candidates || !src) return;
    if (this.candidateIndex === null || this.candidateIndex.metas !== src.metas) {
      this.candidateIndex = {
        metas: src.metas,
        items: [...src.metas.values()].map((m) => ({ lid: m.lid, title: m.title, lower: foldText(m.title) })),
      };
    }
    /**
     * 🔴 **打った字に合うノートを、全部の中から詰める**(#1087)。⚠ 直す前は先頭の 200 件に固定で、
     * 201 件目以降の題名は打っても候補に出なかった。上限(200)は今と同じ。
     */
    const q = foldText(this.relAdd?.target.value ?? '').trim();
    const others = this.candidateIndex.items.filter((m) => m.lid !== src.lid && (q === '' || m.lower.includes(q)));
    /**
     * 🔴 **同じ題名のノートは、フォルダの名前・更新日を添えて見分ける**(#1657、依頼 45 の 3)。
     *   題名が 1 件しかないノートは今までどおり題名だけ。足すときに字から 1 件に戻す口は
     *   `resolveRelationTarget`(`relation/target-label.ts`)── 綴りはその file の 1 組。
     *   ⚠ 件数と親は metas / relations が替わったときだけ数え直す(打つたびに全件を走査しない)。
     */
    const idx = this.candidateIndex;
    if (idx.counts === undefined || idx.countsFor !== src.lid) {
      idx.counts = countTitles(src.metas, src.lid);
      idx.countsFor = src.lid;
      idx.parents = undefined;
    }
    if (idx.parentsFor !== src.relations) {
      idx.parents = undefined;
      idx.parentsFor = src.relations;
    }
    const counts = idx.counts;
    this.candidates.textContent = '';
    for (const m of others.slice(0, RELATION_CANDIDATE_MAX)) {
      const opt = document.createElement('option');
      const dup = (counts.get(m.title) ?? 0) > 1;
      if (dup && idx.parents === undefined) idx.parents = resolveCanonicalParents(src.metas, src.relations);
      const meta = src.metas.get(m.lid);
      opt.value = dup && meta !== undefined ? candidateText(meta, counts.get(m.title) ?? 0, idx.parents!, src.metas) : m.title;
      this.candidates.append(opt);
    }
    if (others.length > RELATION_CANDIDATE_MAX) {
      const more = document.createElement('option');
      more.value = `(候補は ${RELATION_CANDIDATE_MAX} 件まで表示。ほかに ${others.length - RELATION_CANDIDATE_MAX} 件あります)`;
      this.candidates.append(more);
    }
  }

  /**
   * 祖先の題名(根に近い順)。⚠ 解決は `getAncestorFolders` 1 本のまま ── 全 relation を
   * 走査するので、打つたびに解き直さない(#1087)。
   */
  private ancestorTitles(
    lid: string,
    metas: ReadonlyMap<string, EntryMeta>,
    relations: AppState['relations'],
  ): string[] {
    const c = this.chainMemo;
    if (c !== null && c.lid === lid && c.metas === metas && c.relations === relations) {
      return c.titles;
    }
    const titles = getAncestorFolders(lid, metas, relations)
      .reverse()
      .map((f) => f.title);
    this.chainMemo = { lid, metas, relations, titles };
    return titles;
  }

  /** 器を組む(形が変わったときだけ呼ばれる)。 */
  private build(shape: Shape): void {
    this.region.textContent = '';
    this.rows = new Map();
    this.buttons = new Map();
    this.exportMenuBtn = null;
    this.appMenuBtn = null;
    this.moreMenuBtn = null;
    this.relAdd = null;
    this.relDd = null;
    this.editingNote = null;
    this.rowDeps.clear();
    this.toc = null; // 器を組み直したら目次の記憶も手放す(新しい `<dd>` は空なので、同じ本文でも埋め直す)

    const head = document.createElement('div');
    head.setAttribute('data-pkc-field', 'pane-title');
    head.textContent = '情報';
    this.region.append(head);
    this.head = head;

    if (shape === 'empty') {
      this.region.append(this.buildCollectionPane());
      this.scroll.use('');
      return;
    }

    /**
     * 🔴 **情報ペインの 3 つのカード**(B 試作。基本 / 目次 / タグ・つながり ── 4 つ目の「操作」は `actions`)。
     *   行は 1 つの `dl` に積まず、カードごとの `dl` に分ける(`rows` の索引・描き方は変わらない)。
     *   ⚠ 行が全部畳まれたカードは CSS が畳む(`app.css` の `[data-pkc-card]:not(:has(…))`)。
     */
    let dl = document.createElement('dl');
    dl.setAttribute('data-pkc-card', 'basic');
    const dls: HTMLElement[] = [dl];
    const card = (name: string): void => {
      dl = document.createElement('dl');
      dl.setAttribute('data-pkc-card', name);
      dls.push(dl);
    };
    const row = (label: string, field: string): void => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.setAttribute('data-pkc-field', field);
      dl.append(dt, dd);
      this.rows.set(field, dd);
      /**
       * 🔴 **つながりの行も器を 2 つに割る**(台帳 #1852 / 依頼 77-6 C)。⚠ 直す前は、つながりを追加する欄が
       *   ペインのいちばん下(「つながりの図」のさらに下)にあり、スクロールしないと届かなかった。
       *   「タグ」と同じく、**一覧と足す欄を同じ行に置く**(見る場所と足す場所を離さない)。
       * ⚠ 一覧は描き直しのたびに作り直すが、**打つ欄は作り直さない**(打ちかけの相手名と焦点が消える)。
       */
      if (field === 'inspector-relations') {
        const list = document.createElement('span');
        list.setAttribute('data-pkc-field', 'inspector-relation-list');
        dd.append(list);
        this.rows.set(field, list);
        this.relDd = dd;
      }
      // 🔴 **タグの行だけは器を 2 つに割る**(#494)── 下の注記を参照
      if (field === 'inspector-tags') {
        const chips = document.createElement('span');
        chips.setAttribute('data-pkc-field', 'inspector-tag-chips');
        const form = document.createElement('span');
        form.setAttribute('data-pkc-field', 'tag-add');
        const input = document.createElement('input');
        input.type = 'text';
        input.setAttribute('data-pkc-field', 'tag-add-input');
        input.setAttribute('list', 'pkc-tag-candidates');
        input.placeholder = 'タグを入力';
        input.setAttribute('aria-label', '追加するタグ');
        const cands = document.createElement('datalist');
        cands.id = 'pkc-tag-candidates';
        this.tagCandidates = cands;
        const add = iconButton('add-tag', 'タグを追加', null);
        add.title =
          'このノートにタグを追加します(本文の先頭の「この文書の情報」に入ります)。井桁を付けて空白で並べると、まとめて追加できます';
        form.append(input, cands, add);
        dd.append(chips, form);
        this.rows.set('inspector-tag-chips', chips);
        this.tagForm = form;
      }
    };
    row('題名', 'inspector-title');
    row('種類', 'inspector-kind');
    /**
     * 🔴 **状態**(#397 ③)。⚠ `todo` フレーバーが frontmatter から
     *   `status` を**抽出して `entryMetas` に載せていた**のに、
     *   **それを読む画面が 1 つも無かった**(`grep -rn "\.status\b"` が
     *   一覧・情報ペイン・絞り込みで 0 件)── 取り込んだ todo の完了 / 未完了が
     *   **どこにも出ていなかった**。
     * ⚠ 封印(`features/sealed.ts`)が止めているのは **todo の新規作成**であって、
     *   **既に status を持っているノートの表示**ではない。データは実在する。
     * ⚠ 持っていないノートでは**行ごと畳む**(全ノートに「無し」を出さない)。
     */
    row('状態', 'inspector-status');
    row('フォルダ', 'inspector-folder');
    row('作成', 'inspector-created');
    row('更新', 'inspector-updated');
    // 🔴 名前を分ける(依頼 315):右のペインは「全体の字数」(前書きも含む)、題名の下は「本文の字数」
    row('大きさ', 'inspector-file-size');
    row('中身', 'inspector-children');
    row('全体の字数', 'inspector-stats');
    /**
     * 🔴 **字は「チェック」**(2026-12-29 実機評価)。⚠ 以前の「チェック項目」(6 字)はこのカードでいちばん長い字で、
     *   左の列を広げ、右の「作成」「更新」の日時(`2026-12-28 16:45`)を既定の幅で 2 行に折っていた ── しかも
     *   チェックの無いノートでは列が狭いまま 1 行なので、ノートを替えると下の行が上下に動いた。
     *   🔑 このカードの字は「全体の字数」(5 字)より長くしない(`tests/adapter/inspector-tasks.test.ts` が見張る)。
     *   書式のボタンも「チェック」なので、同じ物を同じ字で呼ぶ。
     */
    row('チェック', 'inspector-tasks');
    /**
     * 🔴 **ノート 1 件の日付**(#292 段④。frontmatter の `date:`)。
     *
     * ⚠ 直す前、これを書く口は**カレンダーの日を押すこと 1 つ**だった
     *   ── だから「日を押す前に、左の一覧からノートを選んでください」という
     *   帯が要り、user は**本文を退かして**日付を付けていた(①の実害)。
     * 🔑 いまは掴んで落とすのが主の道(予定の面)。ここは
     *   **まだ日付が無くて掴む札が無いとき**のための口である。
     * ⚠ 右の列に置くのは規則どおり(`browse.ts` の表:**右 = 選んでいるもの**)──
     *   ノートの日付は、まさに選んでいるノートの属性である。
     * ⚠ 値は押せるボタンなので `setRow` ではなく専用の器を持つ。
     */
    row('日付', 'inspector-date');
    /**
     * 🔴 **ノート 1 件の担当**(#283。前書きの `owner:`)。日付の隣 ── 日付・状態に並ぶ「タスクとしての属性」。
     * ⚠ 値は押せる札 + ボタンなので `setRow` ではなく専用の器を持つ(日付と同じ)。
     */
    row('担当', 'inspector-owner');
    /**
     * 🔴 **同期対象**(#2066 段 5-B)── 選択同期の状態と、付け外しのボタン(双方向)。
     * ⚠ 同期が入 かつ「選んだエントリだけ同期」のとき、user 領域のエントリだけ(それ以外は行ごと畳む)。
     */
    row('同期対象', 'inspector-sync-scope');
    /**
     * 🔴 **ページ設定**(v4.0 Phase 1 / PR-03)── 印刷レイアウト表示の切替と、このノートの紙面・余白・段組み・字体。
     * ⚠ user 領域の文書だけ(フォルダ・system 領域では行ごと畳む ── `noteLayoutApplies`)。
     */
    card('page-layout');
    row('ページ設定', 'inspector-page-layout');
    /**
     * 🔴 **見出しから自動で作る目次**(#493)。
     *
     * > user 報告 2026-08-27:「**自動で見出しから生成された TOC が PKC2 にはあるけど、
     * > PKC3 にはない**」
     *
     * ⚠ 「無い」のではなく「**手で `:::toc` と書かないと出ない**」だった ──
     *   見出しの拾い出し(`extractHeadingsFromMarkdown`)も、h1〜h3 への id 刻みも
     *   既に在り、**受け手だけが未実装**だった。実際 `markdown-render.ts` の
     *   id を刻む節には「**right-pane の目次が飛べるように**」と書いてある。
     *
     * 🔑 **置き場は PKC2 が答えを持っていた** ── 好みで決めていない。
     *   PKC2 は `renderer.ts:9056` で **meta ペイン(= 右の列)** に置き、
     *   **見出しが 0 件なら丸ごと出さない**形だった(`docs/development/
     *   table-of-contents-right-pane.md`)。user が既に知っている絵に揃える。
     * ⚠ 右の列は混んでいる(#500)ので、**見出しを持たないノートでは行ごと畳む** ──
     *   常設すると「押せない物」を毎回読ませることになる(#300 の小さい版)。
     * ⚠ 値は押せる札なので `setRow` ではなく専用の器を持つ。
     */
    card('toc');
    row('目次', 'inspector-toc');
    row('本文で使う添付', 'inspector-assets');
    /**
     * 🔴 **タグ**(#182 / 台帳 #180 の A-2)。⚠ 値は文字ではなく**押せる札**なので、
     * `setRow`(textContent 差し替え)ではなく専用の器を持つ。
     */
    card('links');
    row('タグ', 'inspector-tags');
    /**
     * 🔴 **本文の中に書いたタグ**(#550。user 要望 2026-08-29
     *   「**どの見出しや記事でタグがついたのかわかりやすくすべき**」)。
     *
     * ⚠ 上の「タグ」の行は **frontmatter だけ**を出す ── だから本文に
     *   `#買い物` と書いて札が出ているノートでも、右の列は「**無し**」と言っていた
     *   (2026-08-29 の着地後レビューで確定。**札の隣で嘘をつく**形)。
     * 🔑 だから**別の行**にする ── user の要件は「2 種類を分ける」ことなので、
     *   混ぜて 1 つにしない。
     * ⚠ **「外す」は付けない** ── 外す口(`untag-entry`)は frontmatter しか
     *   書き換えないので、本文のタグに付けると
     *   「**0 件に外しました / 1 件は付いていませんでした**」という嘘の帯が出る。
     *   本文に書いたものは本文で消す(そのために**どこに書いたか**を出す)。
     * ⚠ 見出しへ**飛ばさない** ── 同じ見出しが 2 つあるノートで**別の場所へ飛ぶ**。
     *   見出しで飛ぶのは、すぐ上の「目次」の行が担っている。
     */
    row('本文のタグ', 'inspector-body-tags');
    /**
     * 🔴 **タグを「その場で打つ」**(#494。user 指摘 2026-08-27
     * 「**直感的にここにタグを入力!って感じの動作じゃなくて yamlfrontmatter なのは
     * 問題だ。しかも設定動線がよくわからん**」)。
     *
     * ⚠ **打つ口が無かったわけではない** ── 数えたら 3 経路あった:
     *   ①本文の frontmatter に書く ②フォルダの面で行に印を付けて「タグを付ける」
     *   ③スマートフォルダへ掴んで落とす。🔴 **どれも「いま開いているこのノート」の
     *   口ではない** ── ②は別の面へ移って印を付ける必要があり、③は入れ物が要る。
     *   ⚠ そして情報ペインのタグ行は**読み取り専用**だった(押すと「探す」だけ)。
     *   だから user には「無い」に見えた ── **見つけられないのはこちらの動線の
     *   不備であって、user の落ち度ではない**。
     *
     * 🔑 裁定 2026-08-23「**面は『映すだけ』にしない ── 双方向を既定にする**」の
     *   とおり、**映している行そのものに打つ口を置く**(別の帯へ離すと、
     *   「どこで打つのか」を探す動線がまた 1 つ増える)。
     *
     * ⚠ **器は 2 つに割る** ── 札は描き直しのたびに作り直すが、**打つ欄は
     *   作り直さない**(作り直すと打ちかけの字と focus が消える ── 追記欄と
     *   同じ理由。P8 段⑧)。
     */
    /**
     * 🔴 **どのスマートフォルダに集まっているか**(#283 P1「所属の札」)。
     *
     * ⚠ **タグの札とは別物**である ── タグの札は「その語で探す」、こちらは
     *   「**このノートが実際に並んでいる入れ物**」へ飛ぶ。
     * 🔑 **user には自力で計算できない** ── 入れ物は条件を複数持てる
     *   (`smart-tags: [請求, 未処理]`)ので、自分のタグを見ても
     *   「どこに集まっているか」は分からない。
     * ⚠ 値は押せる札なので `setRow` ではなく専用の器を持つ。
     */
    row('スマートフォルダ', 'inspector-smart');
    /**
     * 🔴 **関係**(#185 / 台帳 #180 の A-7)。⚠ 親子(居場所)は上の「居場所」行が
     * 既に出しているので、ここは**それ以外**(関連 / 分類 / 時系列 / 出典)を出す。
     * ⚠ 値は押せる札 + 消すボタンなので、`setRow` ではなく専用の器を持つ。
     */
    row('つながり', 'inspector-relations');
    /**
     * 🔴 **このノートを参照しているノート**(#348、user 裁定 2026-08-23)。
     *
     * ⚠ 上の「関係」と**別物**である ── あちらは user が手で張った辺、
     *   こちらは**本文に書いたリンク**(`entry:<lid>`)から自動で拾ったもの。
     *   だから**消すボタンは置かない**(消すには本文のリンクを消す)。
     * 🔑 **中央の面は奪わない** ── 右の列に置くのは規則どおり
     *   (`browse.ts` の表:右 = 選んでいるもの)。
     */
    row('参照元', 'inspector-backlinks');
    /**
     * 🔴 **リンクのない言及**(#1966 4-1)── このノートの題名が、ほかのノートの本文に**ただの字として**出ている所。
     *   「リンクにする」を押すと、そのノートの言及を全部 `[題名](entry:…)` に包む(包んだノートは上の「参照元」へ移る)。
     * ⚠ 0 件・まだ引いていない・引けない版では**行ごと出さない**(右の列は混んでいる ── #500)。
     */
    row('リンクのない言及', 'inspector-mentions');
    /**
     * 🔴 **つながりの図**(#186 / 台帳 #180 の A-6)。
     *
     * ⚠ 上の「関係」は**一覧**、ここは**形**である ── 一覧では
     * 「どれとどれが繋がっているか」(相手同士の関係)が読めない。
     * 🔑 **右の列に置く**のは規則どおり(`browse.ts` の表:右 = 選んでいるもの)
     * ── 選択に自動で追従するので、別窓に出すときの同期の仕掛けが要らない。
     * ⚠ **中央の面は奪わない**(#300 で user が叱った型)。
     */
    row('つながりの図', 'inspector-relation-map');
    /**
     * 🔴 **開いている拡張へ、いま見ているノートを送る**(#195 / C-5 段②-b)。
     *
     * ⚠ **1 つも開いていないときは行ごと出さない** ── 「送り先がありません」を
     *   常設すると、user は**押せない物**を毎回読むことになる(#300 で叱られた
     *   「主の作業領域を邪魔する」の小さい版)。
     * 🔑 置き場が右の列なのは規則どおり(`browse.ts` の表:右 = 選んでいるもの)
     *   ── 送るのは**いま選んでいる 1 件**なので、選択に自動で追従する。
     *
     * ⚠ **器はここで 1 度だけ組む**(この file の作法)。1 つも開いていないときは
     *   **行ごと畳む** ── 「送り先がありません」を常設すると、user は
     *   **押せない物**を毎回読むことになる。畳みは `paintExtSend` が決める。
     */
    row('送り先のアプリ', 'inspector-ext-send');
    if (shape === 'entry+link') row('元ファイル', 'inspector-linked-file');
    this.region.append(...dls);

    /**
     * 🔴 **関係を作る帯**(#185)。⚠ 器は 1 度しか組まない ── 値だけ差し替える
     * (打ちかけの相手名が再描画で消えない。追記欄と同じ理由)。
     * ⚠ 相手は**題名で指す** ── lid は user に見えない値なので選ばせられない。
     *   候補は `<datalist>` に出し、**出し切れないときは件数を書く**(黙って切らない)。
     */
    const addBar = document.createElement('div');
    addBar.setAttribute('data-pkc-field', 'relation-add');
    const target = document.createElement('input');
    target.type = 'text';
    target.setAttribute('data-pkc-field', 'relation-target');
    target.setAttribute('list', 'pkc-relation-candidates');
    target.placeholder = 'つなぐ先の題名';
    target.setAttribute('aria-label', 'つながりを付ける先の題名');
    const list = document.createElement('datalist');
    list.id = 'pkc-relation-candidates';
    this.candidates = list;
    // 🔑 候補は触る前に詰めない(`paint` の注釈)。欄が作り直されたら listener も一緒に消える
    target.addEventListener('focus', () => this.fillCandidates());
    // 🔴 打つたびに、打った字に合うノートへ詰め直す(先頭の 200 件で固定しない。#1087)
    target.addEventListener('input', () => this.fillCandidates());
    const kind = document.createElement('select');
    kind.setAttribute('data-pkc-field', 'relation-kind');
    kind.setAttribute('aria-label', 'つながりの種類');
    for (const k of CREATABLE_KINDS) {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = RELATION_LABELS[k];
      kind.append(opt);
    }
    const add = iconButton('add-relation', 'つながりを追加', null);
    add.title = '選んでいるノートから、つなぐ先のノートへつながりを付けます';
    addBar.append(target, list, kind, add);
    // 🔴 つながりの行の中に置く(上の `row('つながり', …)` が用意した行。無ければ従来どおりペインの末尾)
    (this.relDd ?? this.region).append(addBar);
    this.relAdd = { target, kind, add };

    // ⚠ **操作は対象の隣**(P8)。共通ツールバーに集約しない
    const actions = document.createElement('div');
    actions.setAttribute('data-pkc-field', 'inspector-actions');
    actions.setAttribute('data-pkc-card', 'actions');
    /**
     * 🔴 **塊は「線」ではなく「間」で切る**(#1029 段 B)。
     *
     * ⚠ 直す前は **17 個が 1 本の帯に流れていた** ── 名前の幅が 17 通り(3〜28 桁)
     *   なので右端がどこも揃わず、押す物を探すたびに**全部読み直す**ことになっていた
     *   (user 指摘 2026-09-21「でこぼこで統一感がなく、ストレス」)。
     * 🔑 **並びは 1 つも変えていない**(押す位置の記憶を壊さない)── 変えたのは
     *   **どこで息を継ぐか**だけである。
     * ⚠ **区切り線を引かない** ── 地は無彩色で、色と線は情報にだけ使う
     *   (user 指示 2026-08-03)。線を 5 本足すと、地のほうが賑やかになる。
     * ⚠ 塊は**それ自身も折り返す**(CSS の `flex-wrap`)── 折り返せないと、
     *   狭い列で塊ごと溢れて「入り切らないから見えない」が起きる。
     */
    /**
     * 🔴 **右の列の操作は「常用 4 つ + その他 ▾」**(#1982 段 1。user 裁定 2026-11-19 = 決定 3)。
     *
     * ⚠ 画面に出すのは「ノートを編集する」「リンクをコピー」「別のウィンドウで開く」「その他 ▾」の 4 つだけ。
     *   残り(参照のコピー・履歴・名前変更・移動・複製・種類・ゴミ箱 …)は**隠した元**(`inspector-more-source`)に
     *   **今までの並びと塊のまま**置き、押すと binder の `open-inspector-more` が**この元のボタンを読んで**一覧にする。
     * 🔑 字・説明・畳む / 押せないの状態は下の `render` が**元のボタンへ**書く(判定を 2 本に分けない)。
     *   「書き出す ▾」と同じ作法(`inspector-export-source` + `exportMenuItemsFrom`)である。
     */
    const primaryGroup = document.createElement('div');
    primaryGroup.setAttribute('data-pkc-field', 'inspector-action-group');
    primaryGroup.setAttribute('data-pkc-group', 'primary');
    /**
     * 🔴 **常用は 1 段のバー**(#2177 段 2。標準書 §4.3)── 「編集」(アイコン + 2 字)と、アイコンだけの
     *   「リンクをコピー」「別のウィンドウで開く」「その他」(⋯)。⚠ 縦に積まない(名前の長さで幅がでこぼこになり、狭い列で 4 段になっていた)。
     */
    primaryGroup.setAttribute(BAR_STD_ATTR, '');
    actions.append(primaryGroup);
    const moreSource = document.createElement('div');
    moreSource.setAttribute('data-pkc-field', 'inspector-more-source');
    moreSource.hidden = true;
    /** 常用の 4 つ(画面に出す)を作る。⚠ 元のボタンと同じく `this.buttons` に入れる(`render` が 1 か所で書く) */
    const visible = (action: string): void => {
      // 🔑 名前(`aria-label`)は右クリックと同じ字の正本。見える字は「編集」だけ(ほかはアイコンだけ ── 名前は器の中に残して見た目だけ隠す)
      const name = ENTRY_ACTION_LABELS[action]!;
      const edit = action === 'start-edit';
      const b = iconButton(action, edit ? INSPECTOR_EDIT_LABEL : name);
      b.setAttribute('aria-label', name);
      if (!edit) markIconOnly(b);
      primaryGroup.append(b);
      this.buttons.set(action, b);
      this.namedActions.add(action);
    };
    let bucket: HTMLElement | null = null;
    let bucketGroup: string | undefined;
    const group = (name: string): void => {
      const g = document.createElement('div');
      g.setAttribute('data-pkc-field', 'inspector-action-group');
      g.setAttribute('data-pkc-group', name);
      // 🔴 塊は隠した「その他 ▾」の元(`moreSource`)の中に積む(下の注記)
      moreSource.append(g);
      bucket = g;
      bucketGroup = name;
    };
    /**
     * 🔴 **書き出し系は隠した器に置く**(#1029 / #501。user 裁定 2026-11-03)。⚠ 画面には「書き出す ▾」1 つだけ出し、
     *   押すと binder の `open-export-menu` が**この器のボタンを読んで**一覧にする(字・説明・押せない / 畳むの状態は
     *   下の `render` が元のボタンへ書く ── 判定を 2 本に分けない。`open-bar-more` と同じ作法)。
     */
    const exportSource = document.createElement('div');
    exportSource.setAttribute('data-pkc-field', 'inspector-export-source');
    exportSource.hidden = true;
    const btn = (action: string, label: string, icon: string | null = null): void => {
      const b = iconButton(action, label, icon);
      (INSPECTOR_EXPORT_MENU_ACTIONS.includes(action) ? exportSource : (bucket ?? moreSource)).append(b);
      this.buttons.set(action, b);
    };
    /**
     * 🔴 **塊は正本(`ENTRY_ACTION_GROUPS`)から引く**(#1029 段 C)。
     *
     * ⚠ 直す前はここに `group('copy')` のように**塊の名前が直書き**されていた ──
     *   `ENTRY_MENU_ACTIONS`(右クリックと共有する字の正本)の側で塊を変えても
     *   **ここが追随しない**ので、2 つの面が食い違う日を作る(§7「同じ値を
     *   複数の描画経路へ渡すものは、経路ごとに pin する」)。
     * 🔑 だから `ENTRY_MENU_ACTIONS` に載っている 16 件はこの 1 本(`entryBtn`)
     *   で描く ── 直前のボタンと塊が違えば新しい塊を開き、同じなら同じ塊へ
     *   続けて足す。**並びは 1 つも変えていない**(呼ぶ順はいままでと同じ)。
     * ⚠ `adopt-external-images`(枚数つきで動的に組むので、この表の外に在る)
     *   だけは、いまも直書きの `group('take-in')` を残す ── 塊が 1 件しか
     *   持たないので、正本から引いても得るものが無い。
     */
    const entryBtn = (action: string): void => {
      const inMenu = INSPECTOR_EXPORT_MENU_ACTIONS.includes(action);
      const g = ENTRY_ACTION_GROUPS[action];
      if (!inMenu && g !== undefined && g !== bucketGroup) group(g);
      const label = ENTRY_ACTION_LABELS[action]!;
      // 🔴 一覧の項目は「アイコン + 名前」(#2177 段 2。標準書 §7)── 元のボタンは絵を持つ(一覧が写す)。絵の表は `ACTION_ICONS`
      btn(action, label, ACTION_ICONS[action] !== undefined ? action : null);
      /**
       * 🔴 **幅は「段」で受ける**(#1029 段 C 手 2)── 段の値そのものは CSS が持つ
       *   (`min-width: max(<段>, max-content)`)。ここは**どちらの段か**だけを書く。
       */
      this.buttons.get(action)?.setAttribute(ENTRY_ACTION_WIDTH_ATTR, entryActionWidthTier(label));
    };
    // ⚠ 文言は**実際に落ちるもの**に合わせる(P8 段⑱)── ここは可逆な
    //    アーカイブで、Markdown ではない(マニュアル「書き出し・取り込み・バックアップ」の表と同じ材料)
    /**
     * 🔴 **このノートの参照をコピー**(#427 段①)。
     *
     * ⚠ 直す前は **PKC3 の中で新しくリンクを張る道が無かった** ── マニュアルは
     *   `[題名](entry:<lid>)` と案内しているのに、**`<lid>` を知る手段が画面に
     *   1 つも無い**(この面は id を出さないし、`copy-` の action 7 つのうち
     *   ノート自身の参照を出すものが 1 つも無かった)。
     * 🔑 **添付の「参照をコピー」と同じ形**にする ── 貼れる 1 行を
     *   `data-pkc-entry-ref` に載せ、binder はそれを渡すだけ(組み立て直さない)。
     */
    /**
     * 🔴 **このノートを別の窓で開く**(#685 段②、user 裁定 2026-09-04)。
     *
     * ⚠ **右クリックにだけ置かない** ── 字の正本は 1 つ
     *   (`ENTRY_ACTION_LABELS`)で、**同じ操作は両方の面に出す**のが
     *   この repo の作法である(`tests/features/entry-actions.test.ts` の
     *   「字は 1 か所から来る」が全数で見ている)。
     */
    // ⚠ **並びは右クリックと揃える**(user 裁定 2026-09-04)── 毎日使う
    //    「参照」を動かさない(1 稿目は付箋を先頭に置いて全部を 1 つ下げた)
    // 🔴 常用 4 つの先頭は「ノートを編集する」(中央の帯の主ボタンと同じ受け手 `start-edit`。こちらは標準の型)
    visible('start-edit');
    entryBtn('copy-entry-ref');
    // 🔴 外から開けるリンク(2026-10-11)── 常用(画面に出す)。字・説明は `ENTRY_MENU_ACTIONS` の 1 か所
    visible('copy-entry-link');
    /**
     * 🔴 **素の Markdown で写す**(#396)。
     *
     * > user 明示要望(PKC2 に記録):「方言記法されたエントリから
     * > ベーシックなマークダウンだけを取り出す機能」
     *
     * ⚠ PKC2 では**押せる口がどこにも無かった**(拡張の RPC の option だけ)──
     *   実装は在ったが**届いていなかった**。ここが PKC3 の動線である。
     * ⚠ 書き出しの 4 つと違い、**file は落ちない**(clipboard へ写す)── 他のツールへ
     *   そのまま貼るための物だからである。
     * 🔑 **「参照」の真横に置く**(#690 I2、2026-09-04)── どちらも clipboard へ
     *   写す物なので隣り合わせにし、右クリックの並び(参照 / Markdown /
     *   開く)と揃える。⚠ 直す前は書き出しの群れの後ろ(10 番目)に
     *   在り、右クリックとは並びが違っていた。
     */
    entryBtn('copy-plain-markdown');
    visible('open-note-window');
    /**
     * 🔴 **保存したスタックを載せる**(#633 段③)。⚠ スタックの入れ物のときだけ出す
     *   (`render` で `hidden` を付け外し ── `export-folder` と同じ作法)。
     */
    entryBtn('stack-load');
    /**
     * 🔴 **外部の画像を手元へ取り込む**(#264 段①)。
     *
     * ⚠ **1 枚も無いときは畳む**(`paintAdoptImages`)── `export-folder` と同じ作法。
     *   常設すると「押しても何も起きない物」を毎回読ませることになる。
     * ⚠ **文言に枚数を入れる** ── 押すと**その枚数ぶん外へ通信する**ので、
     *   押す前に規模が分かる形にする(#264 の棄却理由②)。
     */
    group('take-in');
    btn('adopt-external-images', ADOPT_IMAGES_LABEL, 'adopt-external-images');
    /**
     * 🔴 **「書き出す ▾」**(#1029 / #501。user 裁定 2026-11-03)── 書き出し系 10 件(下の `entryBtn`)を 1 つに畳む。
     * ⚠ 位置は畳む前の `export-entry` と同じ(参照・リンク・開くの次)。押すと一覧(`open-export-menu` → `openContextMenu`)。
     */
    group('export');
    const exportMenu = iconButton('open-export-menu', EXPORT_MENU_LABEL, 'open-export-menu');
    exportMenu.setAttribute('aria-haspopup', 'menu');
    // 🔑 「その他」の一覧の中では「書き出す…」(次の一覧が開く印。標準書 §4)
    exportMenu.setAttribute(MENU_LABEL_ATTR, EXPORT_MENU_ITEM_LABEL);
    exportMenu.title = EXPORT_MENU_HINT;
    (bucket ?? moreSource).append(exportMenu);
    this.exportMenuBtn = exportMenu;
    // 🔴 「アプリで開く ▾」(#1966 3-3)── 「書き出す ▾」の隣(渡す系の並び)。押すと一覧(`open-app-menu` → `openContextMenu`)
    const appMenu = iconButton('open-app-menu', APP_MENU_LABEL, 'open-app-menu');
    appMenu.setAttribute('aria-haspopup', 'menu');
    appMenu.setAttribute(MENU_LABEL_ATTR, APP_MENU_ITEM_LABEL);
    appMenu.title = APP_MENU_HINT;
    (bucket ?? moreSource).append(appMenu);
    this.appMenuBtn = appMenu;
    entryBtn('export-entry');
    /**
     * 🔴 **相手に渡せる 1 枚**(#491)。
     *
     * > user 報告 2026-08-27:「右クリックで気づきましたが、
     * > **書き出しに閲覧配布用HTMLがないのは残念**ですね」
     *
     * ⚠ 在ったのは**設定 → 書き出しと片づけ**の「閲覧用 HTML」だけで、
     *   それは**コレクション全部**を 1 枚にする物だった ── ノート 1 件を
     *   渡す口は**どこにも無かった**。
     * 🔑 隣の `書き出す` の真横に置く ── 「渡したい」と思った人が
     *   最初に見るのはこの群れである。
     */
    entryBtn('export-entry-html');
    /**
     * 🔴 **このフォルダごと書き出す**(#399 ①)。
     *
     * ⚠ **フォルダのときだけ出す**(`render` で `hidden` を付け外しする)──
     *   形(`Shape`)を増やすと `entry+link` との掛け算になり、組み直しが増える。
     * ⚠ **消さずに畳む**のは、隣の並びを動かさないためである(業務画面の作法
     *   「同じものが常に同じ場所にある」)。
     * 🔴 **`export-entry` とは塊が違う**(#1029 段 C)── `ENTRY_ACTION_GROUPS`
     *   `this-folder` が新しい塊を開く(理由は `entry-actions.ts` を見よ)。
     *   ⚠ **1 件だけの塊が畳まれると、間だけが余る** ── だから `render` は
     *   この塊(親の `data-pkc-group='this-folder'`)ごと隠す(下を見よ)。
     */
    entryBtn('export-folder');
    // 🔴 **このフォルダを配布パッケージで書き出す**(#2098 後半)── バックアップと同じ塊・同じ門(フォルダのときだけ)
    entryBtn('export-folder-site');
    // 🔴 **Word で出す**(#187 段①)。⚠ 隣の「書き出す」と**別の物**である ──
    //    あちらは取り込み直せるバックアップ、こちらは片道の Word 文書
    entryBtn('export-entry-docx');
    /**
     * 🔴 **PowerPoint で出す**(#187 段⑤)。⚠ Word と**切れ方が違う** ──
     *   見出しでスライドが切れるので、説明にもそう書く(押す前に分かるように)。
     */
    entryBtn('export-entry-pptx');
    /**
     * 🔴 **紙に出す(= PDF)**(#187、2026-08-23)。⚠ 隣の 2 つと違い、
     *   **file は落ちない** ── ブラウザの印刷画面が開き、そこで user が
     *   「PDF として保存」を選ぶ。⚠ だから文言に「保存します」と書かない。
     */
    entryBtn('export-entry-pdf');
    // 🔴 本文そのままの .md(#1440)。2026-10-11 に右クリックだけから右の列にも並べた
    entryBtn('export-entry-markdown');
    // 🔴 メールに貼れる下書き(#1459 段②)── Markdown の隣(どちらも本文の字を別の形で持ち出す)
    entryBtn('copy-entry-mail');
    // 🔴 印刷イメージを画像にする 2 つ(#2132)── 右クリックと同じ並び(メール下書きの次)。PDF と同じ用意を通る「紙の見た目」の仲間
    entryBtn('copy-entry-image');
    entryBtn('export-entry-png');
    // 🔴 文字起こしの字幕ファイル(#1447)── 時刻つきの行があるノートのときだけ見える(`render` で畳む)
    entryBtn('export-entry-srt');
    if (shape === 'entry+link') entryBtn('write-back-file');
    entryBtn('show-history');
    /**
     * 🔴 **左の列の整理 3 つ**(#215)── 右クリックと**同じ表**から出す(字は 1 か所)。
     * ⚠ `create-in-folder` は**フォルダのときだけ**(`render` で `hidden` を付け外しする ──
     *   `export-folder` と同じ作法。ノートで押すと必ず断られる物を常設しない)。
     * ⚠ 並びは右クリックと揃える(履歴の下・削除の上)。
     */
    entryBtn('rename-entry-begin');
    entryBtn('move-to-folder');
    // 🔴 複製する(依頼 169)── 右クリックと同じ並び(移すの下)
    entryBtn('duplicate-entry');
    // 🔴 色ラベル(#1982 段 4)── 右クリックと同じ受け手。外す口は色の一覧の最後(`note-label-set`)
    entryBtn('note-label-set');
    // 🔴 種類を変える(台帳 #1852 I2 / 依頼 157)── ノートとログだけ(`render` で畳む。`create-in-folder` と同じ作法)
    entryBtn('change-entry-kind');
    entryBtn('create-in-folder');
    entryBtn('open-trash');
    entryBtn('delete-entry');
    // 🔴 消す操作は危険の型(「その他 ▾」の一覧では赤。`exportMenuItemsFrom` が型を項目へ写す)
    markVariant(this.buttons.get('delete-entry')!, 'danger');
    /**
     * 🔴 **「その他 ▾」**(常用の 4 つ目)。押すと一覧(`open-inspector-more` → `openContextMenu`)。
     * ⚠ 元の並びを動かさない ── 一覧の並びは `moreSource` の DOM 順そのもの。
     */
    const moreMenu = markIconOnly(iconButton('open-inspector-more', INSPECTOR_MORE_LABEL));
    moreMenu.setAttribute('aria-haspopup', 'menu');
    moreMenu.setAttribute('aria-label', INSPECTOR_MORE_LABEL);
    moreMenu.title = INSPECTOR_MORE_HINT;
    primaryGroup.append(moreMenu);
    this.moreMenuBtn = moreMenu;
    /**
     * 🔴 **編集中だけ出る 1 行**(#715)── 操作の帯の**直上**に置く(帯と離すと
     *   何の理由か読めない)。字と出し入れは `render` が phase から決める。
     */
    const note = document.createElement('p');
    note.setAttribute('data-pkc-field', 'inspector-editing-note');
    note.hidden = true;
    this.editingNote = note;
    actions.append(moreSource, exportSource);
    this.region.append(note, actions);
  }

  /**
   * 🔴 **何も選んでいない = コレクションを選んでいる**(#1017 段④a)。
   *
   * ⚠ ここは「情報が無い」面ではない ── コレクション全体の件数と、
   *   コレクション全体に効く書き出しをここへ出す
   *   (`docs/development/ui-total-design-2026-09.md` §3.1 / §4.3)。
   * 🔑 値は `render()` が毎回計算して差し替える(`updateCollectionInfo`)。
   *   器は`build()` から 1 度だけ呼ばれる ── file 冒頭「器を捨てない」と同じ作法。
   * ⚠ **添付の合計バイト数はここに出さない** ── 常設で worker を叩かない
   *   (founding「重い処理はワーカーへ」)。合計を測りたいときは「システム」の
   *   「保存領域」→「使用量」(押したときだけ集計する既存の口 `storage-profile`)。
   * ⚠ **押し口の名前は変えていない** ── `COLLECTION_PANE_COMMANDS` の 4 つは
   *   2026-09-21 まで設定の面に在ったのと同じ `data-pkc-action` である。
   */
  private buildCollectionPane(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.setAttribute('data-pkc-field', 'collection-pane');

    const heading = document.createElement('h4');
    heading.setAttribute('data-pkc-field', 'collection-title');
    heading.textContent = 'コレクション';
    wrap.append(heading);

    const info = document.createElement('p');
    info.setAttribute('data-pkc-field', 'collection-info');
    wrap.append(info);
    this.rows.set('collection-info', info);

    const cmds = document.createElement('div');
    cmds.setAttribute('data-pkc-field', 'collection-commands');
    // 🔴 「書き出す ▾」「バックアップ」「その他」(⋯)を 1 段のバーに並べる(#2177 段 2。標準書 §4.3 ── 直す前は縦に 3 段)
    cmds.setAttribute(BAR_STD_ATTR, '');
    const canWriteFolder = windowFolderWritePicker() !== null;
    /**
     * 🔴 **書き出し系は「書き出す ▾」1 つに畳む**(#1029 / #501。user 裁定 2026-11-03)。
     * ⚠ 元のボタンと説明は隠した器に残す ── 押すと binder の `open-export-menu` がここを読んで一覧にする
     *   (字・説明・押せない状態は 1 か所のまま。説明は一覧の下の欄に出る)。「整理案を適用」は書き出しではないので常設のまま。
     */
    const menuBtn = iconButton('open-collection-export-menu', EXPORT_MENU_LABEL, 'open-collection-export-menu');
    menuBtn.setAttribute('aria-haspopup', 'menu');
    menuBtn.setAttribute('aria-label', EXPORT_MENU_LABEL);
    menuBtn.append(menuCaret());
    menuBtn.title = COLLECTION_EXPORT_MENU_HINT;
    const menuItem = document.createElement('div');
    menuItem.setAttribute('data-pkc-field', 'collection-command-item');
    menuItem.append(menuBtn);
    cmds.append(menuItem);
    const exportSource = document.createElement('div');
    exportSource.setAttribute('data-pkc-field', 'collection-export-source');
    exportSource.hidden = true;
    cmds.append(exportSource);
    /**
     * 🔴 **「その他 ▾」の元**(#2001 段 1。user 裁定 2026-11-21 = 根では「書き出す ▾」「バックアップ」だけを出し、整理に使う物は 1 段奥)。
     * ⚠ 「構成をコピー」と「整理案を適用」は**同じ 1 つの用事の前半と後半**なので、同じ「その他 ▾」に置く
     *   (「書き出す ▾」には入れない ── 1 か所だけ。`COLLECTION_MORE_ACTIONS`)。字・説明は元のボタンが持つ(`open-collection-more` が読む)。
     */
    const moreSource = document.createElement('div');
    moreSource.setAttribute('data-pkc-field', 'collection-more-source');
    moreSource.hidden = true;
    for (const { action, label, title, needs } of COLLECTION_PANE_COMMANDS) {
      // 🔴 ブラウザに無い機能のボタンは出さない(dead click を作らない)
      if (needs === 'folder-write' && !canWriteFolder) continue;
      const item = document.createElement('div');
      item.setAttribute('data-pkc-field', 'collection-command-item');
      // 🔑 一覧の項目は「アイコン + 名前」(#2177 段 2。標準書 §7)── 元のボタンが絵を持つ
      const btn = iconButton(action, label, ACTION_ICONS[action] !== undefined ? action : null);
      /**
       * 🔴 **PKC3 入り HTML の中では、押せない見た目にして、理由をいつも書く**(台帳 #1852 束 L2。依頼 84-4 B)。
       * ⚠ 直す前は押すと「ここからは作れません」と断られるだけだった。指で触る端末はマウスを載せた説明が読めず、
       *   出さないと「同じ物が常に同じ場所」から外れるので、ボタンは残して理由を隣に出す。
       */
      const insideBundle = action === 'export-portable' && readBundle(document) !== null;
      const why = insideBundle ? INSIDE_BUNDLE_REFUSAL : title;
      if (insideBundle) btn.disabled = true;
      btn.title = why;
      // 🔴 端末間の同期の入口は設定が入のときだけ(`updateCollectionInfo` が毎回合わせる。切のときは「書き出す ▾」の一覧に出ない)
      if (needs === 'sync') item.setAttribute('data-pkc-sync-only', '');
      item.append(btn);
      /**
       * 🔑 **既存の `title` を、見える 1 行としても出す**(段④a の指示)。
       * ⚠ `title` は消さない(ホバーする人の情報を減らさない ──
       *   `commands.ts` の `rescueNote` と同じ作法)。
       */
      const note = document.createElement('p');
      note.setAttribute('data-pkc-field', `${action}-note`);
      note.className = 'settings-note';
      note.textContent = why;
      item.append(note);
      (COLLECTION_MORE_ACTIONS.has(action) ? moreSource : exportSource).append(item);
    }
    // 🔴 **「構成をコピー」のすぐ隣(下)**(#1017 段④b)── 案を出すのと
    //   当てるのは同じ 1 つの用事の前半と後半である(入口を 2 か所に散らさない)。
    //   ⚠ 押し口は元の器に隠し、貼り付け欄(`plan-apply-box`)だけを画面に置く(隠した器の中では開いても見えない)
    const plan = this.buildPlanApplyItem();
    moreSource.append(plan.toggle);
    cmds.append(moreSource);
    /**
     * 🔴 **根に見えるのは「書き出す ▾」「バックアップ」「その他 ▾」の 3 つ**(#2001 段 1)。
     * 🔑 「バックアップ」は左の列と**同じ action**(`export-archive`。字・説明は `COLLECTION_COMMANDS` が正本)。
     */
    const backup = COLLECTION_COMMANDS.find((c) => c.action === 'export-archive')!;
    const backupItem = document.createElement('div');
    backupItem.setAttribute('data-pkc-field', 'collection-command-item');
    const backupBtn = iconButton(backup.action, backup.label);
    backupBtn.setAttribute('aria-label', backup.label);
    backupBtn.title = `${backup.label}: ${backup.title}`;
    backupItem.append(backupBtn);
    cmds.append(backupItem);
    const moreBtn = markIconOnly(iconButton('open-collection-more', INSPECTOR_MORE_LABEL));
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-label', INSPECTOR_MORE_LABEL);
    moreBtn.title = COLLECTION_MORE_HINT;
    // ⚠ 「その他」は帯の直下(`installBarOverflow` の `moreButton` は置き直さない)
    cmds.append(moreBtn);
    /**
     * 🔴 **狭い列では「バックアップ」を「その他」の一覧の先頭へ引っ込める**(#2177 段 2。標準書 §2.1 = 実測で決める)。
     *   ⚠ 「書き出す ▾」は引っ込めない(コレクションの主の用事)。引っ込めた物は binder の `open-collection-more` が先頭に並べる。
     */
    installBarOverflow(cmds, {
      candidates: () => [menuItem, backupItem],
      protect: (el) => el === menuItem,
      always: true,
      moreButton: moreBtn,
    });
    wrap.append(cmds, plan.box);
    return wrap;
  }

  /**
   * 🔴 **整理案を貼って、下見してから当てる**(#429 段③④。2026-09-21 に
   * `commands.ts`(「システム」)から移した ── #1017 段④b)。
   *
   * ## なぜ「構成をコピー」の隣か
   *
   * 「貼って・見て・直して・押す」は**行き来する**ので、本文を退かす器に置くと
   * 直すたびに開き直すことになる。🔑 出すのと当てるのは**同じ 1 つの用事の
   * 前半と後半**なので、入口を隣に置く(§4.3「同じ型の操作は同じ場所」)。
   *
   * ## 🔴 貼り付け欄は押したときだけ出す(`<details>` は使わない)
   *
   * ⚠ `tests/docs-parity.test.ts` の「主要な導線を畳まない(業務画面の作法)」が
   *   `<details>` を禁じている ── だから `hidden` の付け外しにする
   *   (`toggle-plan-apply`。`toggle-replace` と同じ作法)。畳んでいるのは
   *   **貼り付け欄という補助器具**であって、「整理案を適用」という導線そのものは
   *   常に見えている。
   */
  private buildPlanApplyItem(): { toggle: HTMLElement; box: HTMLElement } {
    const item = document.createElement('div');
    item.setAttribute('data-pkc-field', 'collection-command-item');

    const btn = iconButton('toggle-plan-apply', '整理案を適用');
    btn.title = 'AI から返ってきた整理案(mv / mkdir / rename)を貼ると、何が起きるかを先に見せます';
    btn.setAttribute('aria-expanded', 'false');
    item.append(btn);

    const note = document.createElement('p');
    note.setAttribute('data-pkc-field', 'toggle-plan-apply-note');
    note.className = 'settings-note';
    note.textContent = btn.title;
    item.append(note);

    const box = document.createElement('div');
    box.setAttribute('data-pkc-region', 'plan-apply');
    box.setAttribute('data-pkc-field', 'plan-apply-box');
    // 🔑 押し口(隠した器の中)の `aria-expanded` は読み上げに届かない ── 開いた欄そのものを名前つきの区画にする(着地前レビュー)
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', '整理案を適用');
    box.hidden = true;

    const explain = document.createElement('p');
    explain.setAttribute('data-pkc-field', 'plan-note');
    explain.textContent =
      '「構成をコピー」で出した内容を AI に渡し、返ってきた案をここへ貼ってください。適用する前に、何がどう動くかを全部お見せします。';
    box.append(explain);

    const ta = document.createElement('textarea');
    ta.setAttribute('data-pkc-field', 'plan-input');
    // ⚠ `data-pkc-action` は付けない ── 打鍵の受け口は `onInput` が
    //   **`data-pkc-field` で**拾う(`entry-filter` / `dual-filter` と同じ形)
    ta.rows = 6;
    ta.placeholder = 'mkdir "資料" as @docs';
    // ⚠ `placeholder` は名前ではない(値を入れると読み上げから消える)
    ta.setAttribute('aria-label', '整理案を貼る');
    box.append(ta);

    /** 誤りの一覧(行番号つき)。⚠ 空のときは畳む(空の枠を出さない)。 */
    const errs = document.createElement('ul');
    errs.setAttribute('data-pkc-field', 'plan-errors');
    errs.hidden = true;
    box.append(errs);

    /** 下見。⚠ 同上。 */
    const prev = document.createElement('ul');
    prev.setAttribute('data-pkc-field', 'plan-preview');
    prev.hidden = true;
    box.append(prev);

    const apply = document.createElement('button');
    apply.type = 'button';
    apply.setAttribute('data-pkc-action', 'apply-plan');
    apply.setAttribute('data-pkc-field', 'plan-apply');
    apply.textContent = 'この整理案を適用';
    /**
     * 🔴 **誤りが 1 行でもあれば押せない**(#429 段③)。
     * ⚠ 半分だけ当たると、どこまで進んだのか user にも分からなくなる。
     * ⚠ 既定は `disabled` ── 貼る前から押せる形にしない(dead click を作らない)。
     */
    apply.disabled = true;
    box.append(apply);

    return { toggle: item, box };
  }

  /**
   * コレクション面の件数を、state から毎回計算して差し替える(器は組み直さない)。
   * ⚠ `entryMetas` の走査だけ(worker は叩かない)。
   */
  private updateCollectionInfo(state: AppState): void {
    const info = this.rows.get('collection-info');
    if (!info) return;
    setText(info, collectionCountText(state.entryMetas.values()));
    // 🔴 端末間の同期の入口(#2000 段 2)は設定が入のときだけ。⚠ 元のボタンを隠す(一覧は `hidden` のボタンを飛ばす)
    const syncOn = appSyncEnabled.enabled();
    for (const btn of info.closest('[data-pkc-field="collection-pane"]')?.querySelectorAll<HTMLElement>('[data-pkc-sync-only] button[data-pkc-action]') ?? []) {
      btn.hidden = !syncOn;
    }
  }
}



/**
 * 🔴 **右のペインのコレクションの件数**(#2308、外部レビュー Q-023)。
 * ⚠ 直す前はフォルダと添付のほかを全部「ノート」に数え、スマートフォルダもノートに入っていた ── 左の一覧の種類の絞り
 *   (`kindCounts`)は「スマートフォルダ」を別に数えるので、同じ「ノート」で 1 件食い違い、理由が画面のどこにも無かった。
 * 🔑 スマートフォルダは別に出す(在るときだけ ── 無いコレクションの字は今までどおり)。左の絞りの札と同じ分け方にする。
 *   ⚠ フォルダの数に混ぜない ── 左の札は「フォルダ」と「スマートフォルダ」を分けているので、混ぜると今度はフォルダで食い違う。
 */
export function collectionCountText(metas: Iterable<{ readonly archetype: string }>): string {
  // 🔑 分け方は `tallyKinds` の 1 か所(#2339 ── ワークスペースの一覧や知らせと同じ数え方にする)
  const { notes, attachments, folders, smart } = tallyKinds(metas);
  const base = `ノート ${notes} 件 / 添付 ${attachments} 件 / フォルダ ${folders} 件`;
  return smart === 0 ? base : `${base} / スマートフォルダ ${smart} 件`;
}
