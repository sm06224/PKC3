/**
 * detail region の描画(P3-5: view + editor)。
 *
 * 差分規律:
 * - view は (selectedLid, openBody の有無, body 文字列) が変わったときだけ描き直す
 *   (BODY_PERSISTED の ack で openBody 参照が変わっても body が同じなら再描画しない)
 * - **編集中は DOM を一切触らない**(1 打鍵ごとの UPDATE_OPEN_BODY で state は
 *   変わるが、textarea が入力の場なのでカーソル・IME を壊さない ── PKC2 renderer の
 *   編集中ガードと同じ規約)
 *
 * innerHTML への流し込みは markdown-render が `html: false`(生 HTML 不通過)で
 * 生成した出力に限る(PKC2 と同じ安全前提)。
 */
import { EMPTY_START_CREATE_LABEL, emptyStartImportLabel } from './empty-start';
import { appTranscriptFollow } from './transcript-follow';
import { DAY_NAV_FIELD, paintDayNav } from './day-nav';
import { PRINT_LAYOUT_CHIP_FIELD, PRINT_LAYOUT_CHOICE_ATTR, isPrintLayoutOn, paintPrintLayoutButton } from './note-layout';
import { appPhone, PHONE_BAR_REGION } from './phone-layout';
import { OVERFLOW_ATTR } from './bar-overflow';
import { renderMarkdown } from '@features/markdown/markdown-render';
import { isOnePaneEditorMode, isRichEditorMode } from '@features/editor-mode';
import { flipTaskInDraft } from '@features/markdown/body-rewrite';
import {
  frontmatterLineCount,
  withFrontmatterOf,
  bodyBelowFrontmatter,
  frontmatterProblem,
  parseFrontmatter,
  extractVars,
} from '@features/markdown/frontmatter';
import { LONG_NOTE_ATTR, syncLongNote } from './long-note';
import { replaceOnMediaError } from './media-error';
import { lineStartOffset, scrollTopForLine } from '@features/markdown/line-offset';
import { isZipAttachment } from '@features/archive/zip-browse';
import { hydrateMermaid, pruneScopes, type HydrateOptions, type MermaidScope } from './mermaid-hydrate';
import { hydrate3d, mount3dViewer, resolveSceneModel, type Hydrate3dOptions } from './viewer-3d';
import { hydrateMath } from './math-hydrate';
import { markViewBig } from './view-big';
import { hydrateChart } from './chart-raster';
import { hydrateGpuChart, refreshDataflowCharts, type HydrateGpuChartOptions } from './gpu-chart';
import { hydratePlotly } from './plotly-raster';
import { hydrateReact } from './react-sandbox';
import { hydrateWidgets, registerWidgetDataflowRoot, remountStaleWidgets, WIDGET_LID_ATTR } from './widget-bridge';
import { SqlEmbedHydrator } from './sql-embed-hydrate';
import { DataflowLineageControl, LINEAGE_SLOT_ATTR } from './dataflow-lineage';
import { fenceAssetUnreadableText, hydrateFenceHosts } from './fence-asset-hydrate';
import { applyHeadingFold, revealBlock } from './heading-fold';
import { LOG_DAYS_HOST_ATTR, syncLogOrderAttr } from './log-days';
import { applyHeadingAnchors, ID_PREFIX_ATTR } from './heading-anchor';
import { applyCodeLangBadges } from './code-lang';
import { appCodeCollapse, applyCodeCollapse, clearCodeCollapse } from './code-collapse';
import { appInlineCodeCopy, applyInlineCodeCopy, clearInlineCodeCopy } from './inline-code-copy';
import { applyTableSort } from './table-sort';
import { applyExternalLinks } from './external-link';
import { applyCardTitles, applyMissingLinks, clearMissingLinks } from './link-missing';
import { applyBodyTocLinks } from './toc-links';
import { appMissingLinks } from './missing-links';
import { applyTitleLinks, titleLinkTargetWhere } from './title-links';
import { resolveCanonicalParents } from '@features/relation/tree';
import type { EntryMeta } from '@core/model/entry-meta';
import { applyPlaceLayout } from './place-board';
import { syncBoardView } from './canvas-viewport';
import { PlaceEmbeds } from './place-embed';
import { placeInlineOf } from './place-inline';
import { SectionEmbeds } from './section-embed';
import { placeFramed } from '@features/markdown/place-embed';
import { knownAppGroupNames, placeBodiesOf } from '@adapter/state/app-state';
import { folderOverview, hasFolderOverview } from '@features/relation/folder-overview';
import { buildFolderOverview } from './folder-overview';
import { DEFAULT_ENTRY_SORT } from '@features/filter/entry-sort';
import { installBlockGrip } from './block-grip';
import { applyStackControls } from './stack-controls';
import { STACK_ARCHETYPE } from '@features/flavor/stack-flavor';
// 🔑 system 領域のノートの判定・題名は 1 か所から引く(設計 doc §7、段②a。CLAUDE.md §7)
import { isSystemMessageLid, SYSTEM_JOB_LID, titleForMessageLid } from '@features/message/message-log';
import { messageKindFilter } from '@adapter/platform/message-filter';
import { buildMessageBar, syncMessageBar } from './message-bar';
import { installBackToTop, type BackToTopHandle } from './back-to-top';
import { installReadingProgress, type ReadingProgressHandle } from './reading-progress';
import { installQuickToc, type QuickTocHandle } from './quick-toc';

/** 目次の押しを操作の帯に入れている印(`app.css` が読む)。 */
const QUICK_TOC_DOCKED_ATTR = 'data-pkc-docked';
import { requestInspectorTocSpy } from './inspector-toc-spy';
import {
  clearHitHighlights,
  collectHitRanges,
  installSearchJumpBar,
  paintHitRanges,
  scrollToHit,
  type SearchJumpBarHandle,
} from './search-jump';
import { wrapHitIndex } from '@features/filter/search-hits';
import { paintReadingTime } from './reading-time';

/**
 * 🔴 **図とグラフは同じ面に出る**(#188)── 器を埋める呼び出しを 1 つに束ねる。
 * ⚠ 片方だけ呼ぶ面が生まれると、その面でだけグラフが空のままになる
 *   (2026-08 に mermaid で実際に起きた「器が空のまま残る」の再演)。
 */
export function hydrateFigures(
  root: ParentNode | readonly ParentNode[],
  opts?: HydrateOptions,
  /** ` ```3d ` の `asset:鍵` を引く口(v4.0 PR-12)。渡さない面ではモデルだけ断る。 */
  opts3d?: Hydrate3dOptions & HydrateGpuChartOptions,
): MermaidScope[] {
  // ⚠ **数式もここに束ねる**(#707)── 面は 6 か所あるので、別の口を作ると
  //    そのうち 1 つで数式だけ字のまま残る(まさに mermaid が踏んだ形)。
  // 🔑 `id=` の在る ` ```html ` のウィジェットも同じ束に乗せる(PR-07 ── 面ごとに呼び忘れない)
  return [
    hydrateMermaid(root, opts),
    hydrateChart(root, opts),
    hydratePlotly(root, opts),
    hydrateReact(root),
    hydrateWidgets(root),
    hydrateMath(root),
    // 🔑 ` ```3d ` の 3D ビューア(v4.0 PR-12)── 器が無ければ何もしない(Three.js を 1 バイトも読まない)。
    //    `asset:鍵` のモデルは呼び側が渡す口(`getAssetBlob`)で引く ── 渡さない面ではモデルだけ断る
    hydrate3d(root, opts3d),
    // 🔑 大量データ・対話のグラフ(v4.1 PR-7、#2095)── 器が無ければ何もしない(Three.js を 1 バイトも読まない)。
    //    `"source": "asset:鍵"` の CSV は 3D と同じ口(`getAssetBlob`)で引く
    hydrateGpuChart(root, opts3d),
  ];
}
import { applyBlocks, EMPTY_VIEW, type BlockView } from './apply-blocks';
import { captureCellInput, reopenCellInput } from './cell-input';
import { installSectionBox, syncSectionBoxSaving } from './section-box';
import { installCodeBox, syncCodeBoxSaving } from './code-box';
import { locateCodeFence } from '@features/markdown/code-fence-edit';
import { locateSection, sectionRange } from '@features/markdown/append-target';
import {
  LIVE_BODY_TRANSFORM_EVENT,
  RowSwap,
  ROW_WHOLE_ATTR,
  replaceChanged,
  rowCaretLineCol,
  rowDraftBody,
  type LiveBodyTransformDetail,
} from './row-swap';
import { takeBodyFocus } from './focus-request';
import { followScroll, refollowScroll } from './scroll-ratio';
import { watchSeekRange } from './seek-range';
import { isTouchOnly } from './touch-device';
import { DIFF_FILE_TOO_LARGE_NOTE, diffSummary, shortStamp } from '@features/revision/diff-view';
import { formatStoredStamp } from '@features/datetime/stored-date';
import { sideRows } from '@features/revision/diff-side';
import { sideRowEls } from './diff-line';
import type { RenderedWithRanges } from '@adapter/platform/render/markdown-client';
import {
  EMPTY_JOURNAL,
  record,
  redo,
  spliceLines,
  stepFor,
  undo,
} from '@features/markdown/edit-journal';
import {
  CANCEL_EDIT_HINT,
  CANCEL_EDIT_NAME,
  COMMIT_EDIT_HINT,
  COMMIT_EDIT_LABEL,
  COMMIT_EDIT_NAME,
  iconButton,
  iconSpan,
  markIconOnly,
  markPrimary,
  markVariant,
  menuCaret,
} from './icons';
import { canDrawOnImage } from '@features/asset/image-draw';
// 🔑 目印の表は**共有の 1 本**(2026-09-13)── 絵の一覧・「なし」・いま選んでいる物の
//    示し方は、この面と小窓で**同じ物**を使う(2 か所に散らさない ── §7)
// ⚠ 件数(「アイコンから選ぶ(49)」)も**同じ file から採る**(#770 ④)── 字で書くと絵を
//    1 つ足した日に嘘になる。⚠ 絵の一覧そのものをここで読むと表が 2 本になるので、
//    数だけを受け取る(門は `tests/adapter/icon-palette.test.ts`)
import { buildIconPalette, ICON_CHOICE_COUNT } from './icon-palette';
import { markTargetLid } from './target-lid';
import { buildFormatBar, EDIT_STATS_FIELD, syncWholeNoteTools, watchFormatBarFit } from './format-bar';
import { watchWrapHint } from './format-wrap-hint';
import { SELECTION_STATS_FIELD, TOTAL_CHARS_FIELD, watchSelectionStats } from './selection-stats';
import { hasSourceSelection } from '../actions/copy-source';
import {
  appExternalImages,
  buildExternalImageBar,
  ExternalImagePolicy,
} from './external-images';
import {
  EXTERNAL_IMAGE_ATTR,
  sandboxBlockedKind,
  sandboxBlockedNote,
  type SandboxBlockedKind,
} from '@features/markdown/external-images';
import { MarkdownClient } from '@adapter/platform/render/markdown-client';
import { ENTRY_ACTION_HINTS, ENTRY_ACTION_LABELS } from '@features/entry-actions';
import {
  extractDocumentGlobals,
  extractHeadingNumberConfig,
  applyDocumentGlobals,
} from '@features/markdown/document-globals';
import {
  ATTACHMENT_NAME_ATTR,
  attachmentFileName,
  readAttachmentMeta,
} from '@features/flavor/attachment-flavor';
import {
  ATTACHMENT_FOLD_FIELD,
  ATTACHMENT_FOLD_NOTE,
  ATTACHMENT_RENAME_LABEL,
  HIDDEN_HEAD_ATTR,
  foldAttachmentHead,
  joinHiddenHead,
  type AttachmentFold,
} from '@features/flavor/attachment-edit-fold';
import { isAppMime } from '@features/launcher/tiles';
import { widgetFenceForAsset } from '@features/markdown/widget-export';
import { buildOfficeEntry, buildOfficeImageNote, buildOfficeSaveNote, officeEntryOf } from './office-entry-view';
import { formatAssetRef, isImageAssetMime } from '@features/asset/asset-ref-format';
import {
  assetPreviewKind,
  canOpenAssetWindow,
  BODY_MEDIA_FIELD,
  BODY_MEDIA_CLASS,
} from '@features/asset/asset-preview-kind';
import { sniffText, sniffedPreview } from '@features/asset/sniff-text';
import { isCodeDraft } from '@adapter/state/app-state';
import type { AppState, AppPhase, PartialDraft, SearchJump } from '@adapter/state/app-state';
import { appEditorMode } from './editor-mode';
import { appKeymap, type KeymapStore } from './keymap';
import { appPhoneLinks } from './phone-links';
import { appDateLinks } from './date-links';
import { appColorSwatch } from './color-swatch';
import { appRelativeDays, syncRelativeDays } from './relative-days';
import { syncCarryBadges, syncTaskScheduleButtons } from './carry-context';
import { syncTaskSetProgress } from './task-set-progress';
import { appVoiceBoostRouter } from './voice-boost';
import {
  appExtensionGrants,
  type ExtensionGrants,
} from '@adapter/platform/extension-grants';
import { HINT_BASE, HINT_COMMAND, hintTitle, setBlocked } from './shortcut-hint';
import { humanBytes } from '@features/human-bytes';
import { mimeLabel } from '@features/asset/mime-label';
/**
 * ⚠ **輪になっているが、実体は一方向である** ── あちらが引くのは `AssetLender` の
 *   **型だけ**(`import type` なので、走る物には残らない)。
 */
import { AssetLends } from './asset-lends';
import {
  captureReadAnchor,
  installReadAnchorHold,
  resolveReadAnchor,
  type ReadAnchor,
  type ReadAnchorHold,
} from './read-anchor';

/** 添付表示のための asset 面(main が AssetBlobStore を cid 束縛で注入)。 */
export interface AssetLender {
  lend(assetKey: string): Promise<{ url: string; dispose: () => void } | null>;
  getBlob(assetKey: string): Promise<Blob | null>;
  /**
   * 添付の登録情報の種類(mime)を**まとめて**引く(#1087)。⚠ Blob の `type` は取り込んだ
   * File の物で、`.m4a` / `.mkv` / `.ogg` は**空**のことがある ── 登録の mime は拡張子から
   * 補ってある(`resolveMime`)。無ければ渡さない(その場合は Blob の `type` で見る)。
   */
  listMimes?(): Promise<ReadonlyMap<string, string>>;
}

type Mode = 'empty' | 'view' | 'editor';

/** 本文の上の操作の**形**。形が変わるときだけ器を組み直す(`renderBar`)。 */
type BarShape = 'edit' | 'retry' | 'none' | 'messages' | 'jobs';

/**
 * 🔴 **ライブエディタの口**。1 面に畳む(2026-08-05)。
 *
 * 来歴: `?pkc-live=1`(URL のみ)→ flag `editor.live`(2026-08-07、
 * 「クエリパラメータを抜け穴にしてはいけない」)→ **正規設定 `pkc3.editor-mode`**
 * (2026-08-14。user 裁定 2026-08-08「既定でONかつ設定で2ペイン編集は
 * できるようにする」── #104 第 2 弾)。🔴 **既定は live**。2 ペインは設定から選ぶ。
 * ⚠ 切替が効くのは**次に編集を開いたとき**(編集の面は入りで 1 度だけ組む)。
 */
export function liveEditorEnabled(): boolean {
  // 🔴 リッチ編集(PR-06)も 1 画面の編集の一種(押したブロックをその場で開く)
  return isOnePaneEditorMode(appEditorMode.getMode());
}

/**
 * 🔴 **同じ理由は同じ言葉で断る**(4 巡目レビュー R3)。3 か所(Ctrl+A / Ctrl+Z /
 * ボタンの title)が同じ文言を持っており、等値 pin は 2 か所しか突き合わせていなかった
 * ── 3 か所目だけ言い回しを変える変異が生き延びる。**実体を 1 つにして構造で守る。**
 * ⚠ 押した場所が違っても理由が同じなら言い方も同じにする(言い換えると user は
 *   別のものを探す)。
 */
const ALREADY_WHOLE_NOTE = 'すでに原文全体を編集しています';

/**
 * 🔴 **いま開いているコンテナの id を、描画へ渡す**(2026-08-08。Issue #100 段①)。
 *
 * markdown は `pkc://<cid>/entry/<lid>` を **`cid` が自分と一致したときだけ**
 * `navigate-entry-ref` に焼く。渡していなかったので既定 `''` で必ず不一致になり、
 * #97 で戻した受け手が**1 度も呼ばれなかった**(押しても無言 ── 押せない
 * placeholder badge に見えるだけ)。
 *
 * ⚠ **未 boot(`null`)は空文字**へ落とす ── 「分からないなら外と見なす」が
 *   安全側(`markdown-render.ts` の枝と同じ判断)。ここで `'default'` のような
 *   既定値を作らない(嘘の一致を生む)。
 * 🔑 **1 か所で決める** ── 面ごとに `state.cid ?? ''` を書くと、片方だけ
 *   書き換える変異が「もう片方は正しい」ので気づかれにくい。
 */
export function selfContainerId(state: AppState): string {
  return state.cid ?? '';
}

/**
 * 🔴 **本文に貼った画像が読めなかったら、壊れた画像で終わらせず理由を 1 行出す**(#1087 A3)。
 * ⚠ 添付の下見・一覧・付箋の画像(`asset-lends.ts`)と**同じ作法・同じ字**。HEIC・壊れた画像・0 バイトが対象。
 */
export function replaceBodyImageError(img: HTMLImageElement): void {
  replaceOnMediaError(img, 'image', '', '元のファイルは添付から保存して開いてください');
}

/** 添付から中身を取るコード枠の断り文(本体は `fence-asset-hydrate.ts`。ここからも引ける)。 */
export { fenceAssetUnreadableText };

/**
 * 🔴 **編集中の下見で押されたチェックの、下見の本文での行番号**(台帳 #1852 I2 / 依頼 78-1)。
 * ⚠ 押したのがチェックの印でなければ `null`(ほかの押しはそのまま通す)。
 */
export function clickedDraftTaskLine(ev: Event, host: HTMLElement): number | null {
  const t = ev.target;
  if (!(t instanceof Element)) return null;
  const box = t.closest('input.pkc-task-checkbox[data-pkc-task-line]');
  if (box === null || !host.contains(box)) return null;
  const n = Number(box.getAttribute('data-pkc-task-line'));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * 🔴 **編集中のプレビューにも、全文から取った `{{vars.x}}` を渡す**(#1087 N1)。
 * ⚠ 読む面は `readingRenderOptions` が `extractVars(body)` を入れる。編集のプレビューは
 *   設定の行を外した本文を描くので、**外す前の全文**から取らないと「未定義の変数」に見える。
 *   打つたびに取り直す(呼び側が現在の全文を渡す)。
 */
function withVars<T extends object>(opts: T, fullBody: string): T & { vars: Record<string, string> } {
  return { ...opts, vars: extractVars(fullBody) };
}

/**
 * 🔴 **読む面の描画の設定を、押せる形の旗を除いて 1 か所で組む**(#1044 段4)。
 *
 * 本文の面(`DetailRenderer`)と章の別ウィンドウ(`chapter-windows.ts`)が**同じ値**で描く
 * ── 別々に組むと、見出しの番号・`{{vars}}`・外部画像の扱いが窓だけ食い違う(§7)。
 * ⚠ **押せる形の旗(`interactive*`)はここに入れない** ── 受け手(binder)が居る面だけが
 *   足す。章の別ウィンドウには受け手が居ないので、押せない形のまま出る。
 */
export function readingRenderOptions(
  body: string,
  env: { readonly allowExternalImages: boolean; readonly currentContainerId: string },
): {
  vars: Record<string, string>;
  sourceLineAnchors: true;
  headingNumber: ReturnType<typeof extractHeadingNumberConfig>;
  allowExternalImages: boolean;
  currentContainerId: string;
  phoneLinks: boolean;
} {
  return {
    vars: extractVars(body),
    sourceLineAnchors: true,
    // heading-number は text レベル前処理(LineMap 不変)── 全文 body から抽出
    headingNumber: extractHeadingNumberConfig(body),
    /**
     * 外部画像(2026-08-06、user 裁定)。⚠ **ノートごと**に決まる ──
     * 「常に確認」で押した同意はこのノートにだけ効く。
     * ⚠ 本文の画像と箱の CSP は**同じ値**で動く(片方だけ開けない)。
     */
    allowExternalImages: env.allowExternalImages,
    /**
     * 🔴 **いま開いているコンテナの id**(2026-08-08。Issue #100 段①)。
     * これが無いと `pkc://<自分>/entry/<lid>` が**必ず**「別の PKC」の枝
     * (押せない placeholder)へ落ちる ── 受け手(`navigate-entry-ref`)は
     * #97 で戻っているのに、**焼かれないので 1 度も呼ばれなかった**。
     */
    currentContainerId: env.currentContainerId,
    /**
     * 🔴 **本文の素の電話番号を押せる字にするか**(#278 段②)。
     *
     * ⚠ 押せる形の旗と違い、**受け手はブラウザ**(`tel:` を OS へ渡す)なので
     *   「この面だけ」ではない ── 決めているのは**設定**である。
     * ⚠ 既定は切なので、選んでいない人の本文は 1 文字も変わらない。
     * ⚠ 描くのはワーカーなので、渡すのは**素の真偽値**である(関数は clone できない)。
     */
    phoneLinks: appPhoneLinks.enabled(),
  };
}

/**
 * 🔴 **「この lid の本文が描けた」印**(#517)。本文の器に付く。
 * ⚠ 綴りを写さない ── 待つ側(`binder.ts` の目次)はここを引く(§7)。
 */
export const PAINTED_ATTR = 'data-pkc-painted';

/**
 * 🔴 **編集のあいだ持ち越している読む面の印**(#1467 段 5)。値は持ち越しているノートの lid。
 *
 * 本文の器を `detail-body` で探す所(`binder.ts` に十数か所・`settings/read-columns.ts`)が、編集中に持ち越した側を
 * 掴まないよう、**探す側がこの印を除く**(`BODY_HOST_SELECTOR`)。
 * 🔴 **器の `data-pkc-field` を替える道は捨てた**(実測 2026-10-11): 本文の器の `data-pkc-field` は `app.css` の子孫選択子
 *   (`[data-pkc-field='detail-body'] img` など)に使われているので、替えて戻すと、戻した瞬間に**本文の全要素のスタイルが
 *   引き直される** ── 20,001 塊のノートで戻す 75 ms が 355 ms になった。この印は選択子に使われていないので、付け外しで
 *   スタイルが動かない。
 * ⚠ 例外は 1 つ: `app.css` の「(+N)」(`.pkc-title-link[data-pkc-link-others]::after`、#2419)── 隠した本文の字が読み上げに
 *   残るので除く。引き直すのはその要素だけ(本文の全部ではない)。選択子に足すときは、右端を狭い要素に絞ること。
 */
export const HELD_ATTR = 'data-pkc-held';
/** 🔴 「全文を編集」が予約に回っている間のボタンの名前(#2159 §2)。⚠ アイコンだけのボタンなので、見た目は CSS(`aria-busy`)が言う。 */
export const EDIT_ALL_OPENING = '開いています…';
/** 「全文を編集」の名前(画面の案内の字 ──「「全文を編集」に切り替えてください」── と同じ)。 */
export const EDIT_ALL_LABEL = '全文を編集';
const EDIT_ALL_HINT = `${EDIT_ALL_LABEL}: 本文全体を 1 つの入力欄で編集します`;
/**
 * 🔴 **読む面の本文の器を探す選択子**(持ち越して隠している器を除く)。⚠ 探す所は**これを引く**(綴りを写さない ── §7)。
 * 編集中は読む面の本文の器は無い、が今までの前提 ── 持ち越した器を掴むと「編集中なのに読む面がある」ことになる。
 */
export const BODY_HOST_SELECTOR = `[data-pkc-field="detail-body"]:not([${HELD_ATTR}])`;
/**
 * 持ち越している間の器の style。`content-visibility: hidden` は中身の配置を捨てずに描かない(戻すとき配置を作り直さない)。
 * `contain-intrinsic-size: 0 0` + 余白 0 + `height: 0` で、編集の面の寸法に出ない。
 * 🔴 `height: 0` は**段組みのために要る**: 段組みのとき器には `fitColumnHeight` が `height: Npx` を inline で書いており、
 *   `contain-intrinsic-size` はそれを上書きしない ── 持ち越した器が段の高さのまま居座り、編集の面を押し下げて
 *   「編集に入ると段組みが解ける」(smoke `read-columns` の 2 本が落ちて分かった)。戻すときは saved の style を書き戻す。
 * 🔴 `min-height: 0` は**印刷レイアウト表示のために要る**(#2159 §3「編集を開いた直後、本文ペインの上部が真っ白」)。
 *   紙のシートの規則(`app.css` の `:root[data-pkc-print-layout='1'] … [data-pkc-field='detail-body']`)は本文の器に
 *   `min-height: var(--pkc-paper-h)`(A4 で 297mm)を付ける。`height: 0` は `min-height` に負けるので、持ち越した器が
 *   **紙 1 枚ぶんの空白**として編集の面の上に居座り、編集の面は画面の下へ押し出されていた(実ブラウザで編集の面の上端が y=1260)。
 */
export const HELD_STYLE =
  'content-visibility:hidden;contain-intrinsic-size:0 0;margin:0;padding:0;border:0;box-shadow:none;height:0;min-height:0;overflow:hidden;flex:none;';

/** 控えの器に付ける style(元の style に {@link HELD_STYLE} を継ぎ足す)。 */
function withHeldStyle(style: string | null): string {
  const s = style ?? '';
  return s === '' || s.trimEnd().endsWith(';') ? s + HELD_STYLE : `${s};${HELD_STYLE}`;
}

/** 編集のあいだ持ち越した読む面(控え)。 */
interface HeldView {
  readonly lid: string;
  /** 持ち越した本文の器。⚠ 区画ごと**同じ節点**を戻す(作り直さない)。 */
  readonly host: HTMLElement;
  /** `applyBlocks` の台帳。⚠ 戻って本文が変わったときの差分の土台。 */
  readonly view: BlockView;
  /** 描き終えた本文(これと同じなら描き直さない)。 */
  readonly body: string;
  /** 描き終えたときの描画設定の鍵(`paintKeyOf`)。 */
  readonly key: string;
  /** 持ち越す前の `style` 属性(戻すとき書き戻す)。 */
  readonly style: string | null;
}

/**
 * 読んでいた場所を憶えておくノートの数(#690 ①)。
 * ⚠ この窓の runtime だけの器なので、上限が無いと開いたノートの数だけ伸びる
 *   (常駐メモリの主張が変わる)。古いものから忘れる。
 */
const READ_POSITION_CAP = 200;
/** 1 画面の編集で、行に打った数値をグラフへ映すまでの静けさ(#2159 §6)。⚠ 打つたびには評価しない。 */
const LIVE_CHART_REFRESH_MS = 250;

/** 読んでいた場所。`anchor` は縦送りで目印が取れたときだけ(#1490)。 */
interface ReadPosition {
  readonly top: number;
  readonly left: number;
  readonly anchor: ReadAnchor | null;
}

/**
 * 🔴 **本文が空のときの案内の字**(#1221)。2 列の欄(`placeholder`)と 1 面の紙
 * (`data-pkc-empty-hint`)が**同じ字**を使う ── 言い分けない。
 * ⚠ 触るだけの端末では「クリック」ではなく「押して」(`append-box.ts` の鍵の名前と同じ作法)。
 */
function emptyBodyHint(): string {
  return isTouchOnly() ? 'ここを押して書き始めます' : 'ここをクリックして書き始めます';
}

/**
 * 🔴 **組み直しをまたいで焦点を戻す押し所**(#856 段②で 1 つ増えた)。
 *
 * ⚠ ここに載っていない押し所は、押した後に焦点が `body` へ落ちる ──
 *   鍵だけで使う人は**画面の先頭から Tab をやり直す**ことになる。
 * ⚠ ただし**押した瞬間に焦点を外す作り**(`disabled` を立てる等)にすると、
 *   ここへ足しても**間に合わない**(組み直しの時点で、もう外れている)。
 */
const REFOCUS_ACTIONS: readonly string[] = ['pick-app-icon', 'adopt-link-icon', 'pick-icon-file'];

/** 添付の改名欄の id の連番(描くたびに進める。同じ document に同じ id を並べない)。 */
let attachmentRenameSeq = 0;

/** 主でない面の `id` の接頭辞の連番。🔴 module に 1 つ(面ごとに数えると 2 枚の枠が同じ接頭辞になる)。 */
let detailFrameSeq = 0;

export class DetailRenderer {
  private readonly region: HTMLElement;
  /** 主でない面(`pinnedLid !== null`)だけが持つ、本文の `id` の接頭辞(`RenderMarkdownOptions.idPrefix`)。 */
  private readonly idPrefix: string | undefined;
  private readonly assets: AssetLender | null;
  private _mode: Mode = 'empty';
  /**
   * 🔴 **いまの面を DOM にも書く**(2026-08-08)。CSS が読む ──
   * 読む面は「中身の高さまで伸ばす」(貼り付いた操作の帯が外れないように)、
   * 編集の面は「スクロール箱の高さで止める」(プレビューが自分で送れるように)。
   * ⚠ 2 つは**逆向きの要求**なので、面を見分けずに片方へ寄せると必ずもう片方が
   *   壊れる(実際、伸ばす側だけ当ててプレビューが送れなくなった)。
   */
  private get mode(): Mode {
    return this._mode;
  }
  private set mode(m: Mode) {
    this._mode = m;
    const el = this.markOn ?? this.region;
    /**
     * 🔴 **同じ値なら書かない**(#1467 段 3)── `renderView` は state が動くたびに通るので、
     *   追記 1 回で 20 回以上ここへ来る。同じ値でも `setAttribute` は MutationObserver
     *   (`read-columns.ts` の `installColumnFit`、`attributeFilter: ['data-pkc-detail-mode']`)を鳴らし、
     *   そのたびに `fitColumnHeight` が描いた直後の DOM を採寸して**強制レイアウト**を払っていた
     *   (profile: 20,000 行の追記 1 回で 23 回・約 4 秒)。
     * ⚠ 見張りは「面が切り替わった」ときに鳴ればよい ── 値が変わるときは今までどおり書く。
     */
    if (el.getAttribute('data-pkc-detail-mode') !== m) el.setAttribute('data-pkc-detail-mode', m);
  }
  private lastSelected: string | null = null;
  /** view で最後に描いた body(null = openBody 不在の loading 表示)。 */
  private lastBody: string | null = null;
  /** phase は toolbar の有無を変える(error では編集ボタンを出さない)。 */
  private lastPhase: AppPhase | null = null;
  /** 履歴 panel の断面(参照比較 ── P5b で view 指紋に加わった次元)。 */
  private lastPanel: AppState['revisionPanel'] = null;
  /** 履歴を開いているときの、選んでいるノートの PC のファイルとの結びつき(#1231 段①。指紋の一部)。 */
  private lastPanelLinked = false;
  private panelLinked(state: AppState): boolean {
    return state.revisionPanel !== null && state.selectedLid !== null && state.linkedFiles.has(state.selectedLid);
  }
  /** 見ている版(#398 段②)。⚠ **指紋の一部**(上の注記)。 */
  private lastPreview: AppState['revisionPreview'] = null;
  /**
   * 🔴 **いま見ている `entryMetas`**(#1174 段①)。⚠ **指紋には入れない** ── 入れると
   * ゴミ箱へ入れる・戻すたびに本文を描き直す(スクロールと図が壊れる)。
   * 参照が変わったときだけ、描き直さずに「無いノートへのリンク」の印だけ当て直す
   * (`syncMissingLinks`)。描画の途中で変わった回のために、worker の描画の後ろ
   * (`paint`)もここから読む(閉じ込めた古い `state` を読まない)。
   */
  private metasRef: AppState['entryMetas'] | null = null;
  /**
   * 🔴 **いま見ている `relations`**(#2421)── `[[題名]]` の案内が言う「開くノートのフォルダ」の材料。フォルダへ移しただけでは
   *   `entryMetas` が変わらないので、これが変わった回も案内だけを当て直す。⚠ 指紋には入れない(`metasRef` と同じ理由)。
   */
  private relationsRef: AppState['relations'] | null = null;
  private cidRef = '';
  /**
   * 🔴 **いま見ている `placeBodies`**(#529 W3-①)。⚠ **指紋には入れない**(`metasRef` と同じ理由)──
   * 抜粋が 1 件届くたびに板のノートの本文を描き直さない。変わったときは**中身の器だけ**当て直す
   * (`syncPlaceEmbeds`)。描画の途中で変わった回のために、worker の描画の後ろ(`paint`)も
   * ここから読む。
   */
  private placeRef: ReturnType<typeof placeBodiesOf> | null = null;
  /** 板に置いたノートの中身を描く(描き直しをまたいで、控えと「もう頼んだ」を持つ)。 */
  private readonly placeEmbeds = new PlaceEmbeds();
  /** 本文の中の `![](entry:ノート#h/見出し)` を節の中身で置き換える(#1459 ①。板と同じ入れ物の抜粋を読む)。 */
  private readonly sectionEmbeds = new SectionEmbeds();
  /** この render pass が貸し出した ObjectURL の dispose 群。**表示の寿命の
   *  終わり(次の render / 選択遷移)で必ず全部呼ぶ**(生成物のライフサイクル
   *  終端での即破棄 ── user 指示 2026-07-27 不可侵)。 */
  /**
   * 借りている ObjectURL(と返し方)。
   *
   * 🔴 **どの要素のために借りたか**を一緒に持つ(P8 段⑲)。持っていないと
   * 「画面から消えた要素ぶんだけ返す」ができず、**同じノートを開いたまま**
   * 本文が差し替わるたびに溜まる ── 実測: 履歴復元を 5 回で
   * **lend 6 回 / dispose 0 回、画面の `<img>` は 1 枚**。
   * 骨組みを使い回す(段⑪)以上、`disposeLends()` は選択が動いたときしか
   * 走らないので、差分描画の側にも返す道が要る(図の `pruneScopes` と同じ形)。
   */
  /**
   * 借りている ObjectURL。⚠ `key` を持つのは**借り直しを避ける**ため(#250)──
   * 編集中は塊が打鍵ごとに作り直されるので、同じ添付を tick ごとに IDB から
   * 読み直して URL を作り足すことになる(user 指示「効くのは定常」)。
   */
  /**
   * 🔴 **帳簿は共有の 1 本**(#880、2026-09-13)。
   *
   * ⚠ 直す前は**この面が自前の配列**を持ち、アプリの一覧は `AssetLends` を持っていた ──
   *   同じ「借りて差して返す」を **2 通りの綴り**で書いていたので、
   *   片方だけ直した日に**もう片方で bytes が常駐する**(CLAUDE.md §7)。
   * 🔑 使い回し・剪定・世代の判定は、全部そちらが持つ。
   */
  private readonly lends = new AssetLends();
  /** 非同期 hydrate の stale 防止(選択が移ったら結果を捨てて即 dispose)。 */
  private hydrateToken = 0;
  /**
   * 🔴 **囲みが読み込んだ添付の字**(#444 段①)。
   *
   * ⚠ 憶えないと、打鍵のたびに塊が作り直されるので **1 打鍵ごとに IDB を読む**。
   * ⚠ **ノートが変わったら捨てる**(`hydrateToken` を進める所で一緒に消す)──
   *   残すと、別のノートの字を握ったまま常駐する(2026-07-27「速やかな破棄」)。
   */
  private fenceTexts = new Map<string, string>();

  /**
   * 🔴 **骨組みは使い回す**(P8 段⑪。user 指示 2026-08-03
   * 「レンダリングした後にスクロールがトップに戻る no-op も塞いでね」)。
   *
   * かつて view の描画は毎回 `region.textContent = ''` から始めていた。本文が
   * 変わるたび(追記 / 保存 / トグルの ack)に DOM が全部作り直され、
   * **読んでいた位置が先頭へ飛んでいた** ── 長いログでは追記した先が見えなくなる。
   * いまは題名・操作・本文の器を残し、**本文だけ差分で**当てる。
   */
  private skeletonLid: string | null = null;
  /**
   * 🔴 **器を作り直す間、付箋の字の欄を預かる**(#2258、外部レビュー Q-029)。
   * ⚠ 章の欄を閉じると、同じノートでも本文の器ごと作り直す ── 器の直下に重ねた付箋の欄が、古い器と一緒に
   *   捨てられ、打っていた字が控えもなく消えていた(設計の文書 `board-edit-in-place-design-2026-10.md` 5 節
   *   「欄が開いている間に付箋が描き直されても、打ちかけを保つ」と合わない)。
   * 🔑 同じノートの器を作り直すときだけ預かり、描き終えた後(板を置く前)に新しい器へ戻す。
   *   書く相手を取り違えないのは、欄が開いたときの付箋の字と開き行で確かめるから(#2256)。
   */
  private carriedPlaceInline: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private readingTimeEl: HTMLElement | null = null;
  private barSlot: HTMLElement | null = null;
  /**
   * 🔴 **操作の帯の高さを `--pkc-detail-bar-h` へ下ろす見張り**(#1232 段 b)。
   * 音の再生機は帯の**直下**に貼り付く(`app.css` の `attachment-preview`)── 帯は幅が狭いと 2 段に折れ
   * (実測 1600px の横 2 枠で 53px)、留めた枠では空(0px)なので、**固定の 34px では帯に重なる / 隙間が空く**。
   * ⚠ 骨組みを捨てるとき `disconnect` する(`dropSkeleton`)。
   */
  private barHeightWatch: ResizeObserver | null = null;
  /**
   * 🔴 **貼り付いた音の再生機の高さを `--pkc-sticky-player-h` へ下ろす見張り**(#1232 段 b)。
   * 目次などで見出しへ飛ぶとき、見出しが帯 + 再生機の**下**に来るよう `scroll-margin-top` が使う
   * (`app.css`)。⚠ 再生機の無いノート・描き直しでは外す(`disposeLends`)── 残すと次のノートの余白になる。
   */
  private playerHeightWatch: ResizeObserver | null = null;
  /**
   * 操作の器の**形**(2026-08-07)。形が同じなら node を使い回す ──
   * 詳細は `renderBar` の注記。⚠ 骨組みを作り直したら `null` へ戻す
   * (古い node を指したまま「形は同じ」と判断すると、外れた node を patch する)。
   */
  private barShape: BarShape | null = null;
  private barButton: HTMLButtonElement | null = null;
  /**
   * 🔴 **閲覧画面の操作のバー(node は 1 つ)**(#2177 段 0。標準書 `docs/development/ui-toolbar-menu-standard-2026-12.md` §4)。
   * 置き場所は {@link placeChrome} が決める ── PC は本文の上(`barSlot`)、スマホ・タブレットは上部のバーの中。
   * ⚠ `barSlot` の外に居ることがあるので、器を作り直すとき・形を変えるときは**この参照から外す**
   *   (`slot.textContent = ''` では消えない ── 上部のバーに古いボタンが残る)。
   */
  private toolbarEl: HTMLElement | null = null;
  /**
   * 🔴 **編集の操作のバー(保存・やめる・全文を編集)**(#2177 段 1)。置き場所は {@link placeEditBar} が決める ──
   *   PC は題名の欄のすぐ下、タブレット・スマホは上部のバーの中(閲覧の「編集」と同じ場所)。
   * ⚠ 上部のバーに居ることがあるので、器を空にしても消えない ── 編集の面を捨てるとき({@link disposeLends})に必ず外す。
   */
  private editBarEl: HTMLElement | null = null;
  /** 書式の帯を 1 段に保つ見張りの解除(#2177 段 1)。 */
  private unwatchFormatFit: (() => void) | null = null;
  /** 印刷レイアウト表示がオンの間だけ出る、解除できる小さな表示(`toolbarEl` の中。日付ノートの操作はこの後ろへ入れる)。 */
  private printChip: HTMLButtonElement | null = null;
  /**
   * 🔴 **直前の描画で編集していたノート**(#1163 依頼 361、推薦 A)。⚠ 編集を抜けた(保存 / やめる)最初の描画で、
   *   キーボードの位置がどこにも無ければ、そのノートの「ノートを編集する」へ戻す ── 戻さないと Tab がページの
   *   先頭から進み、キーボードだけで使う人がさっきのノートまで辿り直すことになる。
   */
  private editedLid: string | null = null;
  /** 🔴 **この描画で編集を抜けたノート**(入口で決め、この描画の中だけ使う)。 */
  private justLeftLid: string | null = null;
  /**
   * 読む面のコピー(2026-08-08。user 裁定「markdown のテキストとしてのコピーと
   * HTML 書式ありのコピーの両方」)。⚠ 器と同じ寿命 ── `dropBarState` で忘れる。
   */
  private barCopy: {
    md: HTMLButtonElement;
    rich: HTMLButtonElement;
    sel: HTMLButtonElement;
    html: HTMLButtonElement;
  } | null = null;
  private panelSlot: HTMLElement | null = null;
  /** いま出している履歴パネル(参照で比べる ── 同じなら触らない)。 */
  private shownPanel: AppState['revisionPanel'] = null;
  /** 外部画像の確認の帯(2026-08-06)。⚠ 本文の器の**外**。 */
  private noticeSlot: HTMLElement | null = null;
  /** 🔴 データフロー図のボタンとパネルの置き場(v4.3 #2130)── 本文の器の外。データフローの無いノートでは空。 */
  private lineageSlot: HTMLElement | null = null;
  /** 日付ノートの「‹ 前の日 / 次の日 ›」(#1640 項 2)。⚠ 本文の器の**外**。主の枠だけ。 */
  private dayNavEl: HTMLElement | null = null;
  /**
   * 🔴 **フォルダの概要の器**(#1222)。⚠ 本文の器の**外**(`applyBlocks` の差分に消されない)。
   * 主の枠だけが持つ(留めた枠は `null` ── スタックのノートには出さない)。
   */
  private overviewSlot: HTMLElement | null = null;
  /**
   * 🔴 **概要の指紋**(#1222)。⚠ 本文の指紋(`lastSelected` / `lastBody` …)には**混ぜない**
   * ── 本文を描き直すと送り位置と図が壊れるので、概要の材料(`entryMetas` / `relations` /
   * 並び)が動いたときは**概要の器だけ**作り直す。`null` = いま何も出していない。
   */
  private overviewFp: readonly unknown[] | null = null;
  /**
   * 🔴 **箱の中で止まった「画像以外」の種別**(#528 段③)。lid ごとに畳む。
   * ⚠ **同意とは別物**(あちらは開けられる / こちらは開けられない)なので、
   *   `externalImages` に混ぜない ── 混ぜると「答えたら消える」形に引き寄せられる。
   */
  private readonly blockedKinds = new Map<string, Set<SandboxBlockedKind>>();
  private bodyHost: HTMLElement | null = null;
  /**
   * いま焦点が**添付の設定の押し所**に在れば、それを指す鍵を返す。
   *
   * ⚠ 面の外に焦点があるときは `null` ── 打っている欄から焦点を奪わないため。
   * 🔴 **絵の一覧だけを見ていた**(2026-09-13、動線レビュー)── 同じ箱に在る
   *   「リンク先の印を取り込む」(#856 段②)も押すと本文が変わって箱ごと作り直される
   *   ので、**鍵だけで使う人の焦点が `body` へ落ちて戻らなかった**。
   * 🔑 だから**押し所の名前で拾う** ── 同じ箱へ押し所を足す人は、
   *   `REFOCUS_ACTIONS` に 1 行足すだけでよくなる。
   */
  private focusedPickName(): { action: string; name: string | null } | null {
    const active = this.region.ownerDocument.activeElement;
    if (!(active instanceof HTMLElement) || !this.region.contains(active)) return null;
    const hit = active.closest<HTMLElement>('[data-pkc-action]');
    if (hit === null || !this.region.contains(hit)) return null;
    const action = hit.getAttribute('data-pkc-action') ?? '';
    if (!REFOCUS_ACTIONS.includes(action)) return null;
    return { action, name: hit.getAttribute('data-pkc-icon-name') };
  }

  /** 組み直したあと、同じ押し所へ焦点を戻す(消えていれば何もしない)。 */
  private refocusPick(at: { action: string; name: string | null }): void {
    // ⚠ 絵の一覧は**同じ名前の押し所が 50 個**在るので、絵の名前まで見て引く
    const sel =
      at.name === null
        ? `[data-pkc-action="${at.action}"]`
        : `[data-pkc-action="${at.action}"][data-pkc-icon-name="${at.name}"]`;
    this.bodyHost?.querySelector<HTMLElement>(sel)?.focus();
  }

  /**
   * 本文の出し方(markdown / 添付)。変わったら器ごと作り直す。
   * ⚠ かつて `'plain'`(記法が無い本文を `<pre>` で出す)が在ったが、
   *   **面ごとに見え方が違う**原因だったので落とした(2026-08-06。user 報告 2-6)。
   */
  private bodyKind: 'md' | 'attachment' | 'loading' | null = null;
  private bodyView: BlockView = EMPTY_VIEW;
  /**
   * 🔴 **編集のあいだ持ち越している読む面**(#1467 段 5)。⚠ 寿命は「その編集が終わるまで」── 別のノートへ移る /
   * ノートが消える / 編集のまま別の画面へ / 窓を閉じる、で必ず捨てる(`dropHeldDom`・`releaseHeld`・`disposeLends()`)。
   * 戻るときの鍵(本文と描画設定)が合えば**ワーカーを呼ばず同じ節点を戻す**。
   */
  private held: HeldView | null = null;
  /** 最後に描き終えた本文と、そのときの描画設定の鍵(持ち越すときの控え)。 */
  private paintedBody: string | null = null;
  /** 読む面で最後に描き始めた本文(`readFigureOpts` が読む)。 */
  private readingBody: { readonly lid: string; readonly body: string } | null = null;
  private paintedKey: string | null = null;
  /** 飛んでいる添付の読み込み(画像・音・動画・囲み)の数。⚠ 0 でなければ持ち越さない(読み込み中の節点を止めない)。 */
  private hydrating = 0;
  /**
   * 図の面倒を**塊ごと**に持つ(全体に掛け直すと生きている `<img>` を壊す)。
   * ⚠ 新しい塊を作る前に `prune()` して、**器が全部外れた塊は畳む**
   * (P8 段⑰。レビュー H-5 ── 積もると PNG の URL と観測器が残り続ける)。
   */
  private readonly mermaidScopes: MermaidScope[] = [];
  /**
   * 🔴 **本文に埋め込んだ SQL の答え**(#1223)。⚠ **読む面と 2 列の下見だけ**が呼ぶ
   * (1 画面編集・添付の説明・添付から取った囲みは呼ばない ── 原文のコード枠のまま)。
   * ⚠ 面ごとに 1 つ(観測器をその中で 1 つに保つ)。手放すのは `disposeLends` と同じ所。
   */
  private readonly sqlEmbeds = new SqlEmbedHydrator();
  /** 🔴 データフロー図(v4.3 #2130)── 評価器は本文の下見と同じ 1 つを借りる(2 つ目のキャッシュを作らない)。 */
  private readonly lineage = new DataflowLineageControl(() => this.sqlEmbeds.dataflowEngine());
  /**
   * 編集へ入る直前の scroll。⚠ 編集の面は別物なので骨組みごと作り直すが、
   * **戻ってきたら元の位置へ戻す** ── 保存しただけで先頭へ飛ぶのも同じ no-op。
   */
  private parkedScroll: { lid: string; top: number; left: number; anchor?: ReadAnchor | null } | null = null;
  /**
   * **ノートごと**に読んでいた場所(#690 ①。user 裁定 2026-09-04、案 A)。
   *
   * 直す前は `parkedScroll`(編集へ入る直前)しか無く、A を中ほどまで読んで B を
   * 選び、A へ戻ると**必ず先頭**だった。🔑 離れる瞬間に憶え、戻ったときに出す ──
   * 付箋(別窓)に限らず、**すべてのノート切替**で効く。
   * ⚠ 観測点は `parkedScroll` と**同じ**(`scroller.scrollTop` / `bodyHost.scrollLeft`)
   *   ── 2 か所で別の要素を読むと、片方だけ効かない形になる。
   * ⚠ Map は挿入順なので、書き直すときは**消してから入れる**(古い順を保つ)。
   */
  private readonly readPositions = new Map<string, ReadPosition>();
  /**
   * 骨組みを組み直した直後に戻したい位置。
   * ⚠ **本文を入れてから**戻す ── 空の器に `scrollTop` を代入しても
   * 「まだ scrollHeight が足りない」ので **0 に丸められる**(実際にそう外した)。
   * 🔴 **段組みのときは横**(`left`)である(#505)── 送りの向きが変わるので、
   *   縦だけ覚えていると**段組みで開き直すたびに先頭へ飛ぶ**
   *   (いまの縦送りでは覚えているので、覚えないのは**動線を 1 つ失う**ことになる)。
   */
  private pendingScroll: ReadPosition | null = null;
  /**
   * 読む面の描画の世代(2026-08-06。user 報告 2-8)。ワーカーへ逃がしたので
   * **古い結果を載せない**ための弁別が要る(選択を素早く動かすと逆順で届く)。
   */
  private viewToken = 0;

  /**
   * 🔴 **いま箱を差し込んでいる下書き(章 / コード枠)の鍵**(#1044 段2 / 段3)。
   *   `null` = 箱は無い。⚠ 鍵は種類ごとに違う({@link partialDraftBoxKey})。
   *   同じノートで別の下書きに変わったら(在り得ないはずだが)必ず作り直す側へ落とす防波堤。
   */
  private sectionBoxFor: string | null = null;
  /**
   * 🔴 **次の paint が終わったら差し込む下書き**(#1044 段2 / 段3)。
   * ⚠ 箱の差し込みは worker の paint が終わった**後**でないと安全でない
   *   (描いたばかりの DOM が要る)── `render()` はここへ予約するだけ。
   */
  private pendingSectionInstall: { key: string; draft: PartialDraft } | null = null;
  /** 🔴 戻した位置を、塊の高さが変わっても目印に合わせ続ける(#1525)。送りが入ったら止まる。 */
  private readAnchorHold: ReadAnchorHold | null = null;
  /** 🔴 長文ノートのページ先頭へ戻るフローティングボタン(#1121)。 */
  private backToTopHandle: BackToTopHandle | null = null;
  /** 🔴 長文ノート閲覧時の読書進捗バー(#1125)。 */
  private readingProgressHandle: ReadingProgressHandle | null = null;
  /** 🔴 長文ノート閲覧時のクイック目次ポップオーバー(#1130)。 */
  private quickTocHandle: QuickTocHandle | null = null;
  /** 🔴 「探す」から送ったときの「1/4 件 ‹ ›」の帯(#1102 段①)。⚠ 主の枠だけ(留めた枠は持たない)。 */
  private searchJumpBar: SearchJumpBarHandle | null = null;
  /** 🔴 いま塗っている「探す」の控え(state の写し)。⚠ 留めた枠は読むだけで、塗りの表には触らない。 */
  private jump: SearchJump | null = null;
  /** 最後に送った世代(`SearchJump.gen`)。⚠ 同じ世代では送り直さない(描き直しのたびに跳ねない)。 */
  private jumpSentGen = 0;

  /** markdown を描く口(既定は自前。⚠ **要るまで worker は作らない**)。 */
  private readonly markdown: MarkdownClient;

  constructor(
    region: HTMLElement,
    assets: AssetLender | null = null,
    markdown: MarkdownClient = new MarkdownClient(),
    /**
     * 🔴 **本文が変わったことを外へ知らせる**(2026-08-05。ライブエディタ S5)。
     *
     * ⚠ renderer は dispatch しない(層規約)── 「変わった」を渡すだけで、
     * `UPDATE_OPEN_BODY` を投げるのは配線側(`main.ts`)の仕事。
     * ⚠ 原文の**継ぎ足しはこちらが 1 か所で**やる(規則を 2 つ書かない)。
     */
    private readonly onBodyChange: ((body: string) => void) | null = null,
    /**
     * 外部画像の設定と、このノートの同意(2026-08-06、user 裁定)。
     * ⚠ 既定はアプリ共有の 1 個 ── test は自分で `new` して渡す。
     */
    private readonly externalImages: ExternalImagePolicy = appExternalImages,
    /**
     * 🔴 **キーの割当**(#256)。この面が名乗る文脈は `live`(全文編集 / 取り消し)。
     * ⚠ 既定はアプリ共有の 1 個 ── test は自分で `new` して渡す。
     */
    private readonly keymap: KeymapStore = appKeymap,
    /**
     * 🔴 **拡張の許可**(#195 / C-5 段①)── 「目次を見せて起動」を出すかどうか。
     * ⚠ 既定はアプリ共有の 1 個 ── test は自分で `new` して渡す。
     */
    private readonly extensionGrants: ExtensionGrants = appExtensionGrants,
    /**
     * 🔴 **留めた枠として描く**(#505 段②)。`null` = 主の枠(これまでどおり)。
     *
     * 立っているとき、この面は:
     * - 出すノートを `state.selectedLid` ではなく**この lid** にする
     * - 本文を `state.splitBodies` から取る(`openBody` は主の枠のものである)
     * - **編集に入らない / 帯も履歴も出さない** ── 読むための枠だからである
     * - 🔴 **`data-pkc-field` の綴りを `detail-` から `split-` へ変える**
     *
     * ⚠ 最後の 1 つが**いちばん大事**である。綴りを変えないと、本文を押したときの
     * 受け手(`binder.ts` の `closest('[data-pkc-field="detail-body"]')` が 4 か所)が
     * **留めた枠の押しを主の枠の押しとして扱う** ── 留めた枠の行番号で
     * **選んでいるノートを書き換える**、という「押した物と効く先が食い違う」事故になる。
     * 🔑 綴りを変える規則は `field()` **1 か所**に置く(呼び側で分岐しない)。
     */
    private readonly pinnedLid: string | null = null,
    /**
     * 🔴 **`data-pkc-detail-mode` を焼く先**(2026-08-29)。既定は自分の器。
     *
     * ⚠ この印は**面の外**から読まれる ── 段組みの `viewPane()` と、
     * `app.css` の `[data-pkc-region='detail'] > [data-pkc-view-pane='detail'][data-pkc-detail-mode='view']`
     * (**直接の子**で当てている)。だから器が 1 段内側へ入ると
     * **両方が当たらなくなる** ── 段組みが永久に切れ、貼り付く帯が外れた
     * (フル smoke が 6 + 3 件で捕まえた)。
     * 🔑 **印は 1 か所で焼き、在り処は配線が決める** ── 主の枠は面へ、
     * 留めた枠は自分の器へ。2 か所で書かない(CLAUDE.md §7)。
     */
    private readonly markOn: HTMLElement | null = null,
    /**
     * 🔴 **板が、置いたノートの本文を欲しがっている**(#529 W3-①)。
     *
     * ⚠ renderer は dispatch しない(層規約)── 撃つのは `main.ts`(`PLACE_BODIES_WANTED`)。
     * ⚠ 渡さなければ**本文は出ない**(題名の行だけ ── この面だけを組む test を壊さない)。
     */
    private readonly onPlaceWanted: ((lids: readonly string[]) => void) | null = null,
  ) {
    this.region = region;
    this.assets = assets;
    this.markdown = markdown;
    this.idPrefix = pinnedLid === null ? undefined : `frame-${String(++detailFrameSeq)}-`;
    /**
     * 選択範囲コピーの活性は selection で決まる(state に無い)。
     * ⚠ 主の面はアプリと同寿命なので外さない。留めた枠は外れるとき `dispose()` が外す。
     */
    region.ownerDocument.addEventListener('selectionchange', this.onSelectionChange);
    /**
     * 🔴 **Widget Bridge v2 の評価器**(v4.2 PR-5)── この面のウィジェットの `readView()` は、` ```sql view= ` の下見・
     * グラフと同じ評価器(同じキャッシュ・同じ worker の経路)を借りる。⚠ 呼ぶたびに引く(`release()` で入れ替わる)。
     */
    this.offWidgetDataflow = registerWidgetDataflowRoot(region, () => this.sqlEmbeds.dataflowEngine());
    /**
     * 🔴 **上部のバーが出た / 隠れた / 版面が変わったら、操作のバーを置き直す**(#2177 段 0)。主の枠だけ
     *   (留めた枠は操作のバーを持たない)。⚠ 描き直しとどちらが先でも同じ場所へ落ち着く(`placeChrome` は冪等)。
     */
    this.offBandChange = pinnedLid === null ? appPhone.onBandChange(() => this.placeChrome()) : null;
  }

  /** 上部のバーの変化の購読の解除(`dispose()`)。 */
  private readonly offBandChange: (() => void) | null;
  /**
   * 🔴 **器の幅やバーの中身が変わったら、操作のバーを収め直す見張り**({@link fitChrome})。
   * 🔑 寿命は操作のバーと同じ(組んだときに張り、{@link dropToolbar} で切る ── 見張る物が無いあいだは 0 本)。
   *   見るのは器(幅が変わる)・バー自身・印刷レイアウトの表示(出入りで中身の幅が変わる)。
   * ⚠ 収め直しは条件の鍵(`fitKey`)が同じなら何もしない ── 自分の変更(引っ込める・戻す)で鳴っても輪にならない。
   */
  private chromeWidthWatch: ResizeObserver | null = null;
  /** 前回収めたときの条件(同じなら測り直さない ── 焦点を握っているボタンを動かさない)。 */
  private fitKey = '';

  /** Widget Bridge v2 の評価器の登録の解除(`dispose()`)。 */
  private readonly offWidgetDataflow: () => void;

  /**
   * `selectionchange` の受け手。⚠ 名前のある field にしてあるのは `dispose()` が外すため
   * (留めた枠は外されるたびに作り捨てられる ── 匿名だと document に積み残す)。
   */
  private readonly onSelectionChange = (): void => {
    const region = this.region;
    {
      /**
       * 🔴 **選択の判定はここでだけ読む**(#1467 段 3-e)── `getSelection()` の `isCollapsed` /
       *   `getRangeAt` は見える選択を決めるために**スタイルと配置を強制する**。描き直しの帯
       *   (`renderBar`)が毎回これを呼ぶと、直前の描き直しが汚した本文全体をそこで払っていた
       *   (trace: 20,000 行の追記 1 回で 327 ms、1.2 万要素)。選択が変わった知らせの中で
       *   1 回読んで覚え、描き直しは覚えた値を使う。
       * ⚠ 読み手を 1 人外しても、同じ task に次の読み手が居れば支払いはそこへ移る(`scroll-memory.ts` の
       *   冒頭)── 実測では 20,000 行の wall は動いていない。ms ではなく「読み手が 1 人減った」が主張。
       */
      const usable = this.bodyHost !== null && hasSourceSelection(this.bodyHost);
      this.selectionUsable = usable;
      /**
       * 🔴 **選択の端のノードも覚える**(着地前レビューが実ブラウザで示した穴)── ノートを切り替える /
       *   別窓の保存で本文の器が作り直されると、**選択はノードごと潰れるのに `selectionchange` は
       *   飛ばない**(chromium / headless_shell の両方で 0 回)。覚えた `true` だけを見ると、選択の
       *   無い新しいノートで「選択範囲をコピー」が押せたまま残る。描き直しは、このノードが
       *   **まだ本文の中に在るか**(`isConnected` / `contains` ── 配置を強いない)を併せて見る。
       */
      this.selectionAnchor = usable ? (region.ownerDocument.getSelection()?.anchorNode ?? null) : null;
      this.syncCopySelection();
    }
  };

  /**
   * この面を捨てる(留めた枠が外れるとき ── `SplitView.sync`)。
   * ⚠ 主の面には呼ばない。⚠ 二度呼んでも安全。借りた ObjectURL・document の購読・
   * ResizeObserver を返し、飛んでいる hydrate は着地させない(`hydrateToken`)。
   */
  dispose(): void {
    this.region.ownerDocument.removeEventListener('selectionchange', this.onSelectionChange);
    this.offWidgetDataflow();
    this.offBandChange?.();
    this.lineage.dispose();
    this.disposeLends();
    this.flushBandBars();
    this.dropSkeleton();
  }

  /** 直近の `selectionchange` で読んだ「選択範囲をコピーできる選択があるか」(描き直しはこれを読む)。 */
  private selectionUsable = false;
  /** そのときの選択の端のノード ── 本文の器が差し替わったら、覚えた `selectionUsable` は古い。 */
  private selectionAnchor: Node | null = null;

  /**
   * 🔴 **この面が名乗る `data-pkc-field`**(#505 段②)。
   *
   * 主の枠は今までどおり `detail-*`、留めた枠は `split-*`。
   * ⚠ **呼び側で分岐しない** ── 分岐を散らすと、1 か所だけ `detail-` のまま
   * 残った瞬間に上の事故が戻る(しかも押すまで分からない)。
   */
  /** 留めた枠の題名の指紋(#505 段②)。⚠ 主の枠では使わない。 */
  private lastPinnedTitle: string | null = null;

  private field(name: string): string {
    return this.pinnedLid === null ? name : name.replace(/^detail-/, 'split-');
  }

  /**
   * 外部画像の答えが変わった ── **次の `render()` で必ず描き直す**。
   *
   * 🔴 指紋(`lastBody` 等)は state しか見ていないので、state が動かない
   * 同意の変化では**早期 return で何も起きない**。だから指紋を 1 つ崩す。
   * ⚠ 骨組みは残す(`skeletonLid` を触らない)── スクロール位置と図が生き残る。
   */
  invalidate(): void {
    this.lastBody = null;
  }

  /**
   * 🔴 **あとから届いた添付で、「見つからない」のまま描いた絵を借り直す**(#2152。大型添付のパックを取り込んだあと)。
   *
   * ⚠ `invalidate()` では足りない ── 本文は変わらないので、`applyBlocks` が塊を**そのまま使い回し**、
   *   新しく入った塊にしか掛けない hydrate が走らない(実ブラウザで踏んだ:取り込んでも絵が出ない)。
   * 🔑 印の付いた `<img>` だけを直接渡す(本文は描き直さない ── scroll も図も生き残る)。
   *   渡すのは `<img>` だけなので、囲みの中身・音や動画の hydrate(env を読む側)は何も拾わない。
   */
  retryMissingAssets(): void {
    const host = this.bodyHost;
    if (host === null) return;
    const imgs = [...host.querySelectorAll<HTMLImageElement>('img[data-pkc-asset-key][data-pkc-asset-missing]')].filter((i) => !i.hasAttribute('src'));
    if (imgs.length === 0) return;
    for (const img of imgs) img.removeAttribute('data-pkc-asset-missing');
    void this.hydrateAssetRefs(imgs, this.hydrateToken, { allowExternalImages: false, currentContainerId: '' });
  }

  /** 編集プレビューの予約を捨てる(編集を抜けるとき)。 */
  private cancelPreview: (() => void) | null = null;
  /**
   * 🔴 **題名で `Enter` を押したときの行き先**(#1221)。⚠ 本文の欄は 2 つの形
   * (1 面 / 2 列)で作りが違うので、**組んだ側が名乗る**(`renderEditor` が
   * 入るたびに空へ戻し、`renderLiveEditor` / 2 列の組み立てが差す)。
   */
  private enterBody: (() => void) | null = null;
  /**
   * 🔴 **外から本文が差し替わったとき、編集欄へ映す**(#1579)。
   *
   * 「すべて置換」などは state の本文だけを書き換える。編集の面は入りで 1 度だけ組み、
   * 打鍵中は描き直さない(カーソル / 変換を壊すため)ので、**欄は古い字のまま**残り、
   * 次に 1 字打つと**古い全文が state へ戻って置換が黙って消えた**。
   * ⚠ 組んだ側(2 列 / 1 面 / 1 面の退避先)が名乗る(`enterBody` と同じ作法)。
   *   引数は state の本文。**欄の内容と同じなら何もしない**(打鍵の echo で再入しない)。
   * ⚠ ここから `onBodyChange` を撃たない ── 呼び元は render の最中で、撃つと
   *   render の中から dispatch する形になる。state はもう新しい本文を持っている。
   */
  private syncBody: ((text: string) => void) | null = null;
  /** `syncBody` を呼ぶかの判定に使う、直前に見た state の本文(編集の面の中だけ)。 */
  private lastOpenBody: string | null = null;
  /**
   * 書式の帯の説明の切替(#950 ①)が持つ `selectionchange` の購読。
   * ⚠ **編集を抜けるとき必ず外す**(`disposeLends`)── 編集セッションと同じ寿命。
   */
  private unwatchWrapHint: (() => void) | null = null;
  /** 選んだ範囲の文字数と行数(#1215)の購読。⚠ 同じく編集を抜けるとき必ず外す。 */
  private unwatchSelectionStats: (() => void) | null = null;
  /** 図の後始末(ObjectURL の revoke と観測の解除)。 */
  private disposeMermaid: (() => void) | null = null;

  /**
   * @param keepView 真なら**読む面が借りている物(画像の URL・図・SQL・板の中身)は返さない**
   *   (編集のあいだ読む面を持ち越すとき ── #1467 段 5)。⚠ 編集の面が借りた分は、戻ったあとの
   *   `pruneLends` / `pruneScopes`(画面に残っていない物だけ返す)が返す。偽なら全部返し、持ち越しも捨てる。
   */
  private disposeLends(keepView = false): void {
    if (!keepView) {
      this.dropHeldDom();
      this.lends.disposeAll();
    }
    this.hydrateToken += 1;
    // 🔴 **囲みが読み込んだ字も手放す**(#444 段①)── 別のノートへ移るときに
    //    握ったままだと、その本文が常駐する(2026-07-27「速やかな破棄」)
    this.fenceTexts.clear();
    this.cancelPreview?.();
    this.cancelPreview = null;
    this.syncBody = null;
    this.unwatchWrapHint?.();
    this.unwatchWrapHint = null;
    this.unwatchSelectionStats?.();
    this.unwatchSelectionStats = null;
    this.unwatchFormatFit?.();
    this.unwatchFormatFit = null;
    // 🔴 編集の操作のバーは上部のバーの中に居ることがある(#2177 段 1)── 器を空にしても残るので、ここで必ず外す
    this.dropEditBar();
    this.disposeMermaid?.();
    this.disposeMermaid = null;
    if (!keepView) {
      for (const sc of this.mermaidScopes.splice(0)) sc.dispose();
      this.sqlEmbeds.release();
      // 🔴 板に置いたノートの図・画像も返す(#529 W3-②)── 面を捨てるとき ObjectURL を残さない
      this.placeEmbeds.release();
      this.sectionEmbeds.release();
    }
    this.readAnchorHold?.dispose();
    this.readAnchorHold = null;
    this.backToTopHandle?.dispose();
    this.backToTopHandle = null;
    this.readingProgressHandle?.dispose();
    this.readingProgressHandle = null;
    this.quickTocHandle?.dispose();
    this.quickTocHandle = null;
    this.disposeSearchJump();
    this.playerHeightWatch?.disconnect();
    this.playerHeightWatch = null;
    this.region.style.removeProperty('--pkc-sticky-player-h');
  }

  /**
   * 🔴 **「探す」の塗りと帯を片付ける**(#1102 段①)。⚠ 塗りは Range(節点)を掴むので、
   *   骨組みを捨てるときに表から外す。⚠ 留めた枠は**表に触らない**(主の枠の塗りを消さない)。
   */
  private disposeSearchJump(): void {
    this.searchJumpBar?.dispose();
    this.searchJumpBar = null;
    this.jumpSentGen = 0;
    if (this.pinnedLid === null) clearHitHighlights();
  }

  /**
   * 画面から消えた要素のぶんだけ返す(図の `pruneScopes` と同じ形)。
   * ⚠ **1 つでも生きていれば残す** ── 同じ key を複数の塊が参照しているとき、
   * 片方が消えただけで返すと生きている `<img>` の src が死ぬ。
   */
  private pruneLends(): void {
    this.lends.prune();
  }

  /**
   * 描いた本文の鍵 ── 読む面の描画に効く**設定**(本文以外)を 1 本に畳む。
   * ⚠ 戻るときこれが同じでなければ持ち越した節点は使わない(旗を切り替えた後に古い装飾が残る)。
   */
  private paintKeyOf(containerId: string, allowExternalImages: boolean): string {
    return [
      containerId,
      allowExternalImages,
      appDateLinks.enabled(),
      appColorSwatch.enabled(),
      appPhoneLinks.enabled(),
      appCodeCollapse.enabled(),
      appInlineCodeCopy.enabled(),
      appRelativeDays.enabled(),
    ].join('|');
  }

  /** 飛んでいる添付の読み込みを数える(持ち越してよい静けさかの判定)。 */
  private tracked<T>(job: Promise<T>): Promise<T> {
    this.hydrating += 1;
    return job.finally(() => {
      this.hydrating -= 1;
    });
  }

  /**
   * 🔴 **編集に入るとき、読む面を捨てずに持ち越す**(#1467 段 5。設計 `long-note-open-save-2026-10.md` §5-A)。
   *
   * 本文の器を**その場に残し**(⚠ 動かさない ── 動かすと配置が壊れ、戻すとき作り直しになる)、`content-visibility: hidden`
   * にして、ほかの子(題名・帯・概要)だけ外す。戻るとき本文と設定の鍵が同じなら**同じ節点を戻すだけ**になる。
   * 持ち越さない(今までの経路: 全部捨てる)のは、描き終えていない / 読み込みが飛んでいる / 章の下書きが開いている /
   * `content-visibility` が使えない、とき。
   * @returns 持ち越したか。⚠ 偽のときは何も触っていない。
   */
  private holdReadingView(lid: string, wasView: boolean): boolean {
    const host = this.bodyHost;
    if (
      host === null ||
      !wasView ||
      this.skeletonLid !== lid ||
      this.bodyKind !== 'md' ||
      !host.isConnected ||
      host.parentElement !== this.region ||
      host.getAttribute(PAINTED_ATTR) !== lid ||
      this.paintedBody === null ||
      this.paintedKey === null ||
      this.hydrating > 0 ||
      this.pendingSectionInstall !== null ||
      this.sectionBoxFor !== null
    )
      return false;
    // ⚠ 使えない環境(古いブラウザ)は今までの経路へ。単体の疑似 DOM は `CSS` を持たないので通す
    if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && !CSS.supports('content-visibility', 'hidden'))
      return false;
    this.held = {
      lid,
      host,
      view: this.bodyView,
      body: this.paintedBody,
      key: this.paintedKey,
      style: host.getAttribute('style'),
    };
    // 🔴 鳴っている音・動画は止める(今までは節点ごと消えて止まっていた ── 見えない所で鳴り続けない)
    for (const m of host.querySelectorAll<HTMLMediaElement>('audio,video')) m.pause?.();
    host.removeAttribute(PAINTED_ATTR);
    host.setAttribute(HELD_ATTR, lid);
    host.setAttribute('style', withHeldStyle(this.held.style));
    return true;
  }

  /** 持ち越した読む面を取り出す(戻るとき)。別のノート・器が外れている・控えが無い、は `null`(= 今までの経路)。 */
  private claimHeld(lid: string): HeldView | null {
    const h = this.held;
    if (h === null || h.lid !== lid || !h.host.isConnected || h.host.parentElement !== this.region) return null;
    return h;
  }

  /** 取り出した器を、読む面として見せる(印と style を戻す)。 */
  private unholdReadingView(h: HeldView): void {
    const host = h.host;
    host.removeAttribute(HELD_ATTR);
    // ⚠ 編集の面の最初の描画を待つ間だけ押せなくしていた(`peekHeld`)── 描画の前に戻ってきても押せないまま残さない
    host.inert = false;
    if (h.style === null) host.removeAttribute('style');
    else host.setAttribute('style', h.style);
    this.held = null;
  }

  /**
   * 持ち越した本文の器(`keep`)以外の子 = 編集の面を外す。
   * 🔴 **焦点を持っている節点は最後に外す**(#1467 段 6)。焦点のある節点(保存ボタンを押した帯)を外すと、ブラウザは
   *   **その場で配置を払う** ── 先に外すと、まだ居る 20,000 行の編集の面の配置を丸ごと払う(20,001 塊で約 40 ms)。
   *   重い物を先に外しておけば、焦点の後始末の配置は軽い。
   */
  private removeEditorFace(keep: HTMLElement): void {
    const focused = document.activeElement;
    const rest: ChildNode[] = [];
    for (const c of Array.from(this.region.childNodes)) {
      if (c === keep) continue;
      if (focused !== null && c.contains(focused)) rest.push(c);
      else c.remove();
    }
    for (const c of rest) c.remove();
    // 🔴 上部のバーへ移した編集の操作のバー(#2177 段 1)も同じ ── 重い編集の面が外れたあとで外す
    this.flushBandBars();
  }

  /** 後へ回した編集の操作のバーを外す(器を片づけた直後に呼ぶ)。 */
  private flushBandBars(): void {
    for (const c of this.bandBarsToDrop.splice(0)) c.remove();
  }

  /** 上部のバー(器の外)に居て、編集の面を外したあとで外す編集の操作のバー(`removeEditorFace` が片づける)。 */
  private readonly bandBarsToDrop: HTMLElement[] = [];

  /**
   * 編集の操作のバーを外す(#2177 段 1)。⚠ 器の中に居るなら器の片づけ(`removeEditorFace` / 器を空にする)に任せる ──
   *   焦点を持つ節点を最後に外す順(#1467 段 6)を崩さない。器の外(上部のバー)に居て焦点を持つなら、編集の面を外したあとへ回す。
   */
  private dropEditBar(): void {
    this.flushBandBars();
    const bar = this.editBarEl;
    this.editBarEl = null;
    if (bar === null || this.region.contains(bar)) return;
    if (bar.contains(document.activeElement)) this.bandBarsToDrop.push(bar);
    else bar.remove();
  }

  /** 持ち越しを捨てる(節点だけ。借りた物の返却は呼び側の `disposeLends` / `pruneLends`)。 */
  private dropHeldDom(): void {
    if (this.held === null) return;
    this.held.host.remove();
    this.held = null;
  }

  /**
   * 🔴 **持ち越しを捨てて、借りていた物を返す**(編集のまま別の画面へ出たとき ── `center.ts` が呼ぶ)。
   * ⚠ 編集は続いている(編集の面はそのまま)。捨てるのは読む面の控えだけ。
   */
  releaseHeld(): void {
    if (this.held === null) return;
    this.dropHeldDom();
    this.pruneLends();
    pruneScopes(this.mermaidScopes);
    // 🔴 板・節の埋め込みが借りた図の URL・画像も返す ── どちらも**読む面の器**(`bodyHost`)にだけ描く物で、
    //    編集の面は使わない(使うのは下見の SQL の答えだけ ── `sqlEmbeds` は編集の下見も共有するので触らない)
    this.placeEmbeds.release();
    this.sectionEmbeds.release();
  }

  /** 持ち越している読む面があるか(test・`center.ts` 用)。 */
  get holdsReadingView(): boolean {
    return this.held !== null;
  }

  /**
   * 操作の帯の高さを、器(`this.region`)の `--pkc-detail-bar-h` へ書く(#1232 段 b)。
   * ⚠ 同じ値なら書かない(書くと見張りがまた鳴って回り続ける ── `read-columns.ts` と同じ作法)。
   * ⚠ `ResizeObserver` を持たない環境(単体の happy-dom)では何もしない ── CSS 側に既定(34px)がある。
   */
  private watchBarHeight(bar: HTMLElement): void {
    this.barHeightWatch?.disconnect();
    this.barHeightWatch = this.watchHeight(bar, '--pkc-detail-bar-h');
  }

  /** 要素の高さを、器(`this.region`)のカスタムプロパティへ書き続ける見張りを返す(無い環境では `null`)。 */
  private watchHeight(el: HTMLElement, prop: string): ResizeObserver | null {
    if (typeof ResizeObserver !== 'function') return null;
    const write = (): void => {
      const value = `${Math.ceil(el.getBoundingClientRect().height)}px`;
      if (this.region.style.getPropertyValue(prop) !== value) {
        this.region.style.setProperty(prop, value);
      }
    };
    const watch = new ResizeObserver(write);
    watch.observe(el);
    return watch;
  }

  /** 骨組みを捨てる(次の描画で組み直す)。 */
  private dropSkeleton(): void {
    this.skeletonLid = null;
    this.titleEl = null;
    this.readingTimeEl = null;
    this.barSlot = null;
    this.barHeightWatch?.disconnect();
    this.barHeightWatch = null;
    this.panelSlot = null;
    this.noticeSlot = null;
    this.lineageSlot = null;
    this.dayNavEl = null;
    this.overviewSlot = null;
    this.overviewFp = null;
    this.bodyHost = null;
    this.bodyKind = null;
    this.bodyView = EMPTY_VIEW;
    this.dropBarState();
    this.readAnchorHold?.dispose();
    this.readAnchorHold = null;
    this.backToTopHandle?.dispose();
    this.backToTopHandle = null;
    this.readingProgressHandle?.dispose();
    this.readingProgressHandle = null;
    this.quickTocHandle?.dispose();
    this.quickTocHandle = null;
    this.disposeSearchJump();
  }

  /**
   * ⚠ **器を作り直したら「いま出している形」も忘れる**(2026-08-07)。
   * 忘れないと、外れた古い node を「形は同じ」と見て patch し続ける ──
   * 画面には何も出ないのに test は通る、いちばん質の悪い形になる。
   */
  private dropBarState(): void {
    this.barShape = null;
    this.barButton = null;
    this.barCopy = null;
    this.shownPanel = null;
    this.dropToolbar();
  }

  /**
   * 🔴 **操作のバーを外す**(#2177 段 0)。⚠ スマホ・タブレットでは上部のバーへ差し込んであるので、
   *   `barSlot` を空にしても残る ── 参照から必ず外す。「目次」は中に入れてあるので、先に器へ戻す。
   */
  private dropToolbar(): void {
    const bar = this.toolbarEl;
    this.toolbarEl = null;
    this.printChip = null;
    this.fitKey = '';
    this.chromeWidthWatch?.disconnect();
    this.chromeWidthWatch = null;
    if (bar === null) return;
    const toc = this.quickTocHandle;
    if (toc !== null && bar.contains(toc.element)) {
      toc.element.removeAttribute(QUICK_TOC_DOCKED_ATTR);
      this.region.prepend(toc.element);
    }
    // 日付ノートの操作は骨組みの持ち物 ── バーと一緒に捨てない
    if (this.dayNavEl !== null && bar.contains(this.dayNavEl)) this.barSlot?.append(this.dayNavEl);
    bar.remove();
  }

  /**
   * 🔴 **上部のクロームの置き場所を決める唯一の場所**(#2177 段 0。標準書 §4)。
   *
   * | 画面 | 操作のバー(`toolbarEl`) | 日付ノートの操作(`dayNavEl`) |
   * |---|---|---|
   * | PC | 本文の上(`barSlot`)の 1 段 | バーの中(同じ 1 段) |
   * | タブレット | 上部のバーの中 | バーの中(同じ 1 段) |
   * | スマホ | 上部のバーの中 | 上部のバーのすぐ下の細い 2 段目(`barSlot`) |
   *
   * ⚠ **node は移すだけで作り直さない** ── 同じ `data-pkc-action="start-edit"` が 2 つ在ると、ショートカットキー・
   *   操作を探す・主の操作の数え上げが「先頭の 1 つ」を取り違える。⚠ 既に居る場所へは動かさない(動かすと焦点が落ちる)。
   * ⚠ 何も出す物が無い `barSlot` は隠す(空のバーを残さない ── 通常ノートのスマホ幅は上部のバーの 1 段だけ)。
   * 🔑 幅の判定は `appPhone` の 1 本(`phone-layout.ts`)── ここは答えを読むだけで、幅を数えない。
   */
  private placeChrome(): void {
    if (this.pinnedLid !== null) return;
    this.placeEditBar();
    const slot = this.barSlot;
    if (slot === null) return;
    const bar = this.toolbarEl;
    if (bar !== null) {
      const host = appPhone.bandActionsHost(this.region) ?? slot;
      if (bar.parentElement !== host) {
        if (host === slot) slot.prepend(bar);
        else host.append(bar);
      }
    }
    this.placeDayNav();
    this.fitChrome();
  }

  /**
   * 🔴 **編集の操作のバーの置き場所を決める唯一の場所**(#2177 段 1。標準書 §4 と同じ置き方)。
   *
   * | 画面 | 置き場所 |
   * |---|---|
   * | PC | 題名の欄のすぐ下の 1 段(その下が書式の帯) |
   * | タブレット・スマホ | 上部のバーの中(閲覧の「編集」が居た場所に「保存」が来る。その下が題名の欄と書式の帯) |
   *
   * ⚠ node は移すだけ(同じ `commit-edit` を 2 つ作らない ── ショートカットキーの受け手・保存の受け手が先頭の 1 つを取り違える)。
   * ⚠ 既に居る場所へは動かさない(焦点が落ちる)。上部のバーに差し込めない間(スマホの情報のページ・設定などの画面)は器へ戻す。
   */
  private placeEditBar(): void {
    const bar = this.editBarEl;
    if (bar === null || this.pinnedLid !== null) return;
    const host = appPhone.bandActionsHost(this.region);
    if (host !== null) {
      if (bar.parentElement !== host) host.append(bar);
      return;
    }
    const title = this.region.querySelector<HTMLElement>(':scope > [data-pkc-field="editor-title"]');
    if (title === null) {
      if (bar.parentElement !== this.region) this.region.prepend(bar);
    } else if (bar.previousElementSibling !== title) title.after(bar);
  }

  /** 日付ノートの操作を、バーの中か 2 段目(`barSlot`)へ置く。⚠ 既に居る場所へは動かさない。 */
  private placeDayNav(): void {
    const slot = this.barSlot;
    if (slot === null) return;
    const bar = this.toolbarEl;
    const nav = this.dayNavEl;
    if (nav !== null) {
      const inBar =
        bar !== null && this.barShape === 'edit' && appPhone.layoutOf(this.region) !== 'phone';
      const after = this.printChip;
      if (inBar && after !== null) {
        if (nav.previousElementSibling !== after) after.after(nav);
      } else {
        // ⚠ バーの外(スマホの 2 段目・バーが無い形)では引っ込めない ── バーの中で付いた合図を持ち越さない。
        //   バーを捨てたとき(`dropToolbar`)は既に器の中に居るので、居場所が同じでも必ず外す(残ると隠れたまま戻らない)
        if (nav.hasAttribute(OVERFLOW_ATTR)) nav.removeAttribute(OVERFLOW_ATTR);
        if (nav.parentElement !== slot) slot.append(nav);
      }
    }
    const shown = [...slot.children].some((c) => !(c as HTMLElement).hidden);
    if (slot.hidden === shown) slot.hidden = !shown;
  }

  /**
   * 🔴 **操作のバーを 1 段に収める**(#2177 段 0。標準書 §2「折り返して段を増やさない」)。
   *
   * 幅が足りないとき、**後ろの物から順に**引っ込める(どれも「その他」の一覧から同じ操作に届く ──
   *   `binder.ts` の `noteMenuItems` が、引っ込んだ物を一覧の先頭へ並べる):
   *   ① 表示 ② コピー ③ ノート内を探す ④ 目次(「情報」の目次から届く) ⑤ バーの中の日付ノートの操作(同じ 4 つが「その他」の一覧に在る)。
   *   「編集」と「その他」は引っ込めない。印刷レイアウトの表示は CSS が先に名前を縮める(消さない)。
   * ⚠ **PC・タブレットでは 2 段目を作らない**(標準書 §2 ── 2 段になってよいのはスマホの日付ノートだけ)。
   *   日付ノートの操作を下の段へ逃がすと、幅の狭い PC・タブレットの日付ノートが 2 段になる。
   * 🔑 測るのは「はみ出しているか」(`scrollWidth > clientWidth`)と「上部のバーの題名が読めないほど縮んだか」
   *   (切れていて、かつ 4 字ぶんに届かない ── 字の大きさから測る)だけ。画面の幅の数字を持たない。
   *   ⚠ 題名は CSS で先に縮む(縮む割合が桁違いに大きい)ので、はみ出しだけを見ると、題名が 0 まで潰れてから初めて引っ込める。
   * ⚠ 条件(器の幅・版面・出ている物)が同じなら測り直さない ── 引っ込める / 戻すは焦点を落としうる。
   * ⚠ 幅 0(出ていない・単体の happy-dom)では何もしない ── 0 で測ると全部引っ込めてしまう。
   */
  private fitChrome(): void {
    if (this.pinnedLid !== null) return;
    const bar = this.toolbarEl;
    const slot = this.barSlot;
    if (bar === null || slot === null || !bar.isConnected) return;
    const band = bar.closest<HTMLElement>(`[data-pkc-region="${PHONE_BAR_REGION}"]`);
    const box = band ?? bar;
    const width = box.clientWidth;
    if (width === 0) return;
    const nav = this.dayNavEl;
    const folds = [
      ...['open-view-menu', 'open-copy-menu', 'find-in-note'].map((a) => bar.querySelector<HTMLElement>(`:scope > [data-pkc-action="${a}"]`)),
      bar.querySelector<HTMLElement>('.pkc-quick-toc'),
      nav !== null && !nav.hidden && nav.parentElement === bar ? nav : null,
    ].filter((b): b is HTMLElement => b !== null);
    const title = band?.querySelector<HTMLElement>('[data-pkc-field="phone-title"]') ?? null;
    const key = [
      width,
      band === null ? 'slot' : 'band',
      appPhone.layoutOf(this.region) ?? 'pc',
      this.barShape,
      nav === null || nav.hidden ? '' : nav.getAttribute('data-pkc-day-nav-key'),
      this.printChip === null || this.printChip.hidden ? '' : 'chip',
      bar.querySelector('.pkc-quick-toc') === null ? '' : 'toc',
      // ⚠ 題名の字も条件 ── `cramped` は題名の寸法を読む。ノートを切り替えてもバーは作り直さないので、
      //   これが無いと、長い題名のノートへ移っても前のノートの収め方のまま残る
      title?.textContent ?? '',
    ].join('|');
    if (key === this.fitKey) return;
    this.fitKey = key;
    const cramped = (): boolean => {
      if (title === null || title.scrollWidth <= title.clientWidth) return false;
      return title.clientWidth < parseFloat(getComputedStyle(title).fontSize) * 4;
    };
    const over = (): boolean => box.scrollWidth > box.clientWidth || bar.scrollWidth > bar.clientWidth || cramped();
    for (const b of folds) b.removeAttribute(OVERFLOW_ATTR);
    if (!over()) return;
    for (const b of folds) {
      b.setAttribute(OVERFLOW_ATTR, '');
      if (!over()) return;
    }
  }

  /**
   * 🔴 **予約されている下書きの箱を、いま描けた DOM へ差し込む**(#1044 段2 / 段3)。
   *
   * ⚠ **章は見出しの名前で、コード枠は身元({@link locateCodeFence})で再び探す**
   *   (行ではない)── `render()` が予約した時点の行は、この paint が終わるまでの
   *   間に(理論上は)ずれうる。どちらも `OPEN_SECTION_DRAFT` / `OPEN_CODE_DRAFT`
   *   を発したときと同じ本文から採っているので、この 1 回の paint の中では
   *   必ず 1 件だけ当たる。
   * ⚠ 当たらなければ**何もしない**(箱を出さない)── 当てずっぽうで別の場所に
   *   箱を出す(押した物と効く先が食い違う)よりは、押しても何も起きないほうが安全
   *   (CLAUDE.md「衝突は、検出するより起こらなくするほうが強い」の隣接判断)。
   */
  private installPendingSectionBox(host: HTMLElement, body: string): void {
    const pending = this.pendingSectionInstall;
    if (pending === null) return;
    this.pendingSectionInstall = null;
    const fm = frontmatterLineCount(body);
    const { draft } = pending;
    if (isCodeDraft(draft)) {
      const located = locateCodeFence(body, draft);
      if (!located.ok) return;
      const box = installCodeBox(host, { line: located.fence.start - fm, text: draft.original });
      if (box !== null) this.sectionBoxFor = pending.key;
      return;
    }
    // 🔴 保存・控えと同じ決め方で探す(同じ字の見出しの数と何番目か。#2255 段 2)
    const located = locateSection(body, draft);
    if (!located.ok) return;
    const range = sectionRange(body, located.slug);
    if (range === null) return;
    const box = installSectionBox(host, {
      from: range.start - fm,
      to: range.end - fm,
      text: draft.original,
    });
    if (box !== null) this.sectionBoxFor = pending.key;
  }

  /**
   * 🔴 **無いノートへのリンクの印を、いま描いてある本文へ当て直す**(#1174 段①)。
   * ⚠ 描き直さない ── `applyMissingLinks` は属性だけを足し引きする(冪等)。
   *   設定が切のときは印を外す(切り替えた直後の描き直しで、差分で残った節点に
   *   前の印が居座らないように)。
   */
  private syncMissingLinks(): void {
    const host = this.bodyHost;
    if (host === null || this.bodyKind !== 'md') return;
    // 🔴 本文の `:::toc` の行は、右のペインの目次と同じ飛び方にする(アドレスを変えない。依頼 86-2)
    applyBodyTocLinks(host);
    if (this.metasRef === null) return;
    const metas = this.metasRef;
    // 🔴 `@[card](entry:…)` の枠は、指したノートの題名で出す(設定に依らない ── 依頼 94-1)
    applyCardTitles(host, (l) => metas.get(l)?.title, this.cidRef);
    if (appMissingLinks.enabled()) applyMissingLinks(host, (l) => metas.has(l), this.cidRef);
    else clearMissingLinks(host);
    // 🔴 `[[題名]]` の「ある / まだ無い」(#1174 段②)。⚠ 設定に依らない(これが機能の核)。上の clear の後に当てる
    applyTitleLinks(host, metas.values(), this.titleLinkWhere(metas));
  }

  /** `[[題名]]` の案内が言う、開くノートの居場所(#2421)。親の解決は、同じ題名が在るリンクに初めて当たった時に 1 回だけ。 */
  private titleLinkWhere(metas: NonNullable<DetailRenderer['metasRef']>): (note: EntryMeta) => string {
    const relations = this.relationsRef ?? [];
    let parents: Map<string, string> | null = null;
    return (note) => {
      parents ??= resolveCanonicalParents(metas, relations);
      const parent = parents.get(note.lid);
      return titleLinkTargetWhere(parent === undefined ? null : (metas.get(parent)?.title ?? null), note.updatedAt);
    };
  }

  /**
   * 🔴 **板に置いたノートの中身を、いま描いてある本文へ当て直す**(#529 W3-①)。
   * ⚠ 本文は描き直さない(`PlaceEmbeds.sync` は器の中だけを触る。冪等)。
   * ⚠ 留めた枠でも板は描くので、主の枠 / 留めた枠で分岐しない。
   */
  private syncPlaceEmbeds(): void {
    const host = this.bodyHost;
    const metas = this.metasRef;
    const bodies = this.placeRef;
    const self = this.skeletonLid;
    if (host === null || this.bodyKind !== 'md' || metas === null || bodies === null || self === null) return;
    const wanted = this.onPlaceWanted;
    this.placeEmbeds.sync(host, {
      selfLid: self,
      excerptOf: (l) => bodies.get(l),
      metaOf: (l) => metas.get(l),
      /**
       * ⚠ **読み取り専用の設定で描く**:押せる旗(`interactive*`。**チェックだけは別**、下の W5-c)も
       *   行番号(`sourceLineAnchors`)も渡さない。外部画像は**同意が取れていない**ので許さない(置いたノートの同意は、
       *   板のノートのものではない)。
       */
      render: (text, lineOffset) => {
        const opts = {
          ...readingRenderOptions(text, { allowExternalImages: false, currentContainerId: this.cidRef }),
          sourceLineAnchors: false,
          // 🔴 付箋のチェックだけ押せる(#529 W5-c)。行は置いたノートの原文の行で焼く(設定行のぶんを足す)
          interactiveTasks: true,
          taskLineOffset: lineOffset,
        };
        return this.markdown.render(text, opts).catch(() => renderMarkdown(text, opts));
      },
      wanted: (lids) => wanted?.(lids),
      // 🔴 図と添付画像は**読む面と同じ口**(`hydrateFigures` / 貸出)に乗せる(#529 W3-②)
      lender: this.assets,
      figures: (roots) => hydrateFigures(roots, undefined, this.figureOpts()),
      currentContainerId: this.cidRef,
      // 🔴 「見えそうな枠」の基準 = 板を送る器(W3-③)
      viewRoot: this.scroller,
    });
    // 🔴 本文の中の見出しの節の埋め込み(#1459 ①)── 板と**同じ読み取り専用の設定・同じ口**で描く
    this.sectionEmbeds.sync(host, {
      selfLid: self,
      excerptOf: (k) => bodies.get(k),
      metaOf: (l) => metas.get(l),
      render: (text) => {
        const opts = {
          ...readingRenderOptions(text, { allowExternalImages: false, currentContainerId: this.cidRef }),
          sourceLineAnchors: false,
        };
        return this.markdown.render(text, opts).catch(() => renderMarkdown(text, opts));
      },
      wanted: (keys) => wanted?.(keys),
      lender: this.assets,
      figures: (roots) => hydrateFigures(roots, undefined, this.figureOpts()),
      currentContainerId: this.cidRef,
    });
    // 🔴 添付ノートは「絵を出せる画像か」が**読んだ後**に分かる ── 既定の大きさを当て直す
    const body = this.lastBody;
    if (body !== null && this.placeFramedChanged(host, metas, bodies, self)) this.layoutPlace(host, body);
  }

  /**
   * 🔴 **板の置き直しが要るか**(#529 W3-②)。塊が持つ「既定の大きさを当てた」印
   * (`data-pkc-place-framed`)と、いま当てるべきかが食い違う塊が 1 つでも在れば真。
   * ⚠ 食い違うのは**添付ノートの抜粋が届いた / 差し替わった回**だけ(本文のノートは最初から当たる)。
   */
  private placeFramedChanged(
    host: HTMLElement,
    metas: NonNullable<DetailRenderer['metasRef']>,
    bodies: NonNullable<DetailRenderer['placeRef']>,
    self: string,
  ): boolean {
    for (const block of host.querySelectorAll<HTMLElement>('.pkc-place[data-pkc-place-entry]')) {
      const lid = block.getAttribute('data-pkc-place-entry') ?? '';
      const m = metas.get(lid);
      const want = lid !== '' && m !== undefined && lid !== self && placeFramed(m.archetype, bodies.get(lid));
      if (want !== block.hasAttribute('data-pkc-place-framed')) return true;
    }
    return false;
  }

  /**
   * 🔴 **置いたノートの題名が変わったら、付箋の題名のバーだけ当て直す**(#529 W5-b)。
   * ⚠ 直す前は、置いたノートの題名を変えても(一覧・情報ペイン・別の窓から)**板を開き直すまで付箋の
   *   バーが古い題名のまま**だった ── 付箋の上で題名を直せるようにしたので、直した字が付箋に出ないと
   *   「効いていない」に見える。`applyPlaceLayout` は題名の変化を自分で見て当て直す(冪等)。
   * ⚠ 板が 1 枚も無い本文では何もしない(`entryMetas` はよく動く ── 板でない本文の描画を増やさない)。
   */
  private syncPlaceTitles(): void {
    const host = this.bodyHost;
    const body = this.lastBody;
    if (host === null || body === null || this.bodyKind !== 'md') return;
    if (host.querySelector('.pkc-place[data-pkc-place-entry]') === null) return;
    this.layoutPlace(host, body);
  }

  /**
   * 🔴 **板の置き(位置・大きさ・線)を、いま描いてある本文へ当てる**(冪等)。
   * ⚠ 描画の後(`paint`)と、添付ノートの抜粋が届いた回(`syncPlaceEmbeds`)の**2 か所が通る 1 本**
   *   ── 別々に書くと、「中身を出す塊」の判定が割れる(§7)。
   */
  private layoutPlace(host: HTMLElement, body: string): void {
    const metas = this.metasRef;
    const self = this.skeletonLid;
    if (metas === null || self === null) return;
    const bodies = this.placeRef;
    applyPlaceLayout(
      host,
      (l) => metas.get(l)?.title ?? null,
      frontmatterLineCount(body),
      // 🔑 中身を出す塊(= 既定の大きさで固定する塊)の判定は 1 本(`placeFramed`)
      (l) => {
        const m = metas.get(l);
        return m !== undefined && l !== self && placeFramed(m.archetype, bodies?.get(l));
      },
    );
    /**
     * 🔴 **板の見え方**(v4.0 Phase 2 / PR-09)── 無限キャンバス / 通常表示のバーと、カメラ・カリング・ミニマップ。
     * ⚠ 置いた**後**に呼ぶ(付箋の位置と大きさが決まってから測る)。付箋の無い本文では何も作らない。
     */
    syncBoardView(host, self, body);
  }

  render(state: AppState): void {
    /**
     * 🔴 **「探す」の控えが動いたら、本文は描き直さず塗りだけ当て直す**(#1102 段①)。
     * ⚠ 本文を描く側(`renderCore`)には早期 return が何本も在り、塗りだけが変わった回は
     *   必ずそこで止まる ── だから**外側**に置く。
     * ⚠ `?? null` で読む(手組みの state fixture は `searchJump` を持たない)。
     * ⚠ 留めた枠は**塗りの表に触らない**(`syncSearchJump` / `disposeSearchJump` の門)── 主の枠の
     *   塗りを、留めた枠が消したり上書きしたりしない。
     */
    const jump = state.searchJump ?? null;
    const jumpChanged = jump !== this.jump;
    this.jump = jump;
    this.renderCore(state);
    if (jumpChanged) this.syncSearchJump();
    this.syncOverview(state);
  }

  /**
   * 🔴 **フォルダの概要を、いまの材料へ当てる**(#1222)。
   *
   * ⚠ 本文を描く側(`renderCore`)には早期 return が何本も在り、**一覧(`entryMetas`)や関係だけが
   *   変わった回は必ずそこで止まる**(中のノートを足した / 消した / 動かした、更新日が変わった)。
   *   だから外側に置き、**自前の指紋**(いま選んでいるフォルダ / `entryMetas` / `relations` /
   *   並び)で比べる ── 「古い一覧が残る」型を避ける。
   * ⚠ 出すのは**読む面で主の枠が `folder` を開いているときだけ**(編集中・留めた枠・
   *   スマートフォルダ・他の種類は出さない)。出さない回は器を空にして指紋も忘れる。
   */
  private syncOverview(state: AppState): void {
    const slot = this.overviewSlot;
    if (slot === null) return;
    const lid = state.selectedLid;
    const show =
      lid !== null &&
      this.mode === 'view' &&
      state.phase !== 'editing' &&
      this.skeletonLid === lid &&
      slot.isConnected &&
      hasFolderOverview(state.entryMetas.get(lid)?.archetype);
    if (!show) {
      if (this.overviewFp !== null) {
        slot.textContent = '';
        this.overviewFp = null;
      }
      return;
    }
    // ⚠ 手組みの state fixture は並びの field を持たない(`?? ` で既定へ)
    const sort = state.entrySort ?? DEFAULT_ENTRY_SORT;
    const sortDesc = state.entrySortDesc ?? false;
    // 🔴 左の列と同じ写し(依頼 274 / 334)── 開いた直後に並びを動かさない
    const openedAt = state.openedAtShown ?? state.openedAt ?? new Map<string, number>();
    const fp = [lid, state.entryMetas, state.relations, sort, sortDesc, openedAt] as const;
    const prev = this.overviewFp;
    if (prev !== null && fp.every((v, i) => v === prev[i])) return;
    this.overviewFp = fp;
    slot.replaceChildren(
      buildFolderOverview(
        lid,
        folderOverview(lid, state.entryMetas, state.relations, { sort, sortDesc, openedAt }),
        new Date().getFullYear(),
      ),
    );
  }

  /**
   * 🔴 **「探す」の塗りと送りを、いまの本文へ当てる**(#1102 段①)。
   *
   * - 控えが無い → 塗りを表から外し、帯を隠す
   * - 本文がまだ描けていない → **何もしない**(描き終わりの `syncSearchJump` が来る)
   * - 描けている → 当たりを数え直して塗り、帯を「n/m 件」にする。送るのは**世代が変わったときだけ**
   *
   * ⚠ 読む画面の本文(`mode === 'view'` の md)だけ ── 編集中は塗らない
   *   (控えは reducer が編集に入った時点で消す)。
   */
  private syncSearchJump(): void {
    if (this.pinnedLid !== null) return;
    const jump = this.jump;
    const host = this.bodyHost;
    if (jump === null) {
      clearHitHighlights();
      this.searchJumpBar?.update(null, 0);
      this.jumpSentGen = 0;
      return;
    }
    if (
      host === null ||
      this.mode !== 'view' ||
      this.bodyKind !== 'md' ||
      this.skeletonLid !== jump.lid ||
      host.getAttribute(PAINTED_ATTR) !== jump.lid
    )
      return;
    const ranges = collectHitRanges(host, jump.query, jump.origin);
    const index = wrapHitIndex(jump.step, ranges.length);
    paintHitRanges(ranges, index);
    // 🔑 「目次」の隣へ置く ── 目次が出ているときだけ、その幅の分を右へ空ける
    const toc = this.quickTocHandle;
    // ⚠ 目次を操作の帯に入れている間は、右の列に居ない(空ける幅は 0)
    const gap = toc !== null && !toc.element.hidden && !toc.element.hasAttribute(QUICK_TOC_DOCKED_ATTR) ? toc.button.offsetWidth + 8 : 0;
    this.searchJumpBar?.update({ total: ranges.length, index, query: jump.query }, gap);
    if (jump.gen === this.jumpSentGen) return;
    this.jumpSentGen = jump.gen;
    const hit = ranges[index];
    if (hit === undefined) return;
    // 🔴 畳んだ章の中なら、開いてから送る(`tocJump` と同じ作法。覆っている畳みだけ開く)
    const at = hit.startContainer.parentElement;
    if (at !== null) revealBlock(host, at);
    scrollToHit(this.scroller, host, hit);
  }

  /**
   * 🔴 **「≡ 目次」は操作の帯の右端に入れる**(実機の崩れ。user 指示 2026-11-22)── 本文の右上に浮かべていた押しは、
   *   帯のボタンより数 px 上に白い地で飛び出し、段違いに見えた(浮かせた箱の `top` は帯の高さから決め打ちで、
   *   送る前は帯の位置と食い違う)。帯の中なら高さ・上端・見た目が他のボタンと同じになり、帯は送っても上に留まる
   *   (#1178「送った先でも押せる」はそのまま)。⚠ 帯が無い形(編集中・保存し直し)では今までどおり本文の右上に戻す。
   */
  private dockQuickToc(): void {
    const toc = this.quickTocHandle;
    if (toc === null) return;
    const bar = this.barShape === 'edit' ? this.toolbarEl : null;
    if (bar !== null) {
      if (toc.element.parentElement !== bar) bar.append(toc.element);
      toc.element.setAttribute(QUICK_TOC_DOCKED_ATTR, '');
      this.fitChrome();
    } else if (toc.element.hasAttribute(QUICK_TOC_DOCKED_ATTR) || !toc.element.isConnected) {
      toc.element.removeAttribute(QUICK_TOC_DOCKED_ATTR);
      this.region.prepend(toc.element);
    }
  }

  private renderCore(state: AppState): void {
    /**
     * 🔴 **編集を抜けたかは、描画の入口で 1 度だけ決める**(#1163 依頼 361 の着地前レビュー ⚠1)。
     * ⚠ 下には早期 return が何本も在る ── 控え(`editedLid`)を下で消すと、抜けた最初の描画が早期 return に当たった回に
     *   **控えが残り**、後で同じノートを選び直した描画で位置を奪う。だから入口で「この描画で抜けた」を確定して控えを捨て、
     *   次の描画へは持ち越さない。
     */
    this.justLeftLid = state.phase !== 'editing' ? this.editedLid : null;
    if (state.phase !== 'editing') this.editedLid = null;
    /**
     * 🔴 **`entryMetas` が変わったら、本文は描き直さず印だけ当て直す**(#1174 段①)。
     * ⚠ **一番上に置く** ── 下には早期 return が何本も在り、ゴミ箱から戻した回は
     *   本文の指紋が同じなので必ずそこで止まる(= 印が消えない)。
     */
    if (state.entryMetas !== this.metasRef) {
      this.metasRef = state.entryMetas;
      this.relationsRef = state.relations;
      this.cidRef = selfContainerId(state);
      this.syncMissingLinks();
      this.syncPlaceTitles();
      // 🔴 節の埋め込みの題・中身(改名 / ごみ箱)も当て直す(#1087 N5)。冪等 ── 器の中だけを触る
      this.syncPlaceEmbeds();
    } else if (state.relations !== this.relationsRef) {
      // 🔴 フォルダへ移しただけの回(#2421)── `[[題名]]` の案内のフォルダだけを当て直す(本文は描き直さない)
      this.relationsRef = state.relations;
      if (this.bodyHost !== null && this.bodyKind === 'md' && this.metasRef !== null) {
        applyTitleLinks(this.bodyHost, this.metasRef.values(), this.titleLinkWhere(this.metasRef));
      }
    }
    /**
     * 🔴 **板のための抜粋が動いたら、本文は描き直さず中身の器だけ当て直す**(#529 W3-①)。
     * ⚠ `metasRef` と同じ理由で**一番上に置く**(下には早期 return が在り、抜粋だけが変わった回は
     *   本文の指紋が同じなので必ずそこで止まる)。
     */
    const placeBodies = placeBodiesOf(state);
    if (placeBodies !== this.placeRef) {
      this.placeRef = placeBodies;
      this.syncPlaceEmbeds();
    }
    /**
     * 🔴 **留めた枠は、選択にも編集にも関係なく「その 1 件」を出す**(#505 段②)。
     *
     * ⚠ ここを通さずに下の指紋へ落とすと、**一覧を押すたびに留めた枠まで
     * 描き直る** ── user から見れば「横に並べたのに、押したら相手が消えた」。
     * 🔑 指紋は (この lid の本文, 題名) の 2 つだけ ── `selectedLid` も `phase` も
     * この枠には効かない。
     */
    if (this.pinnedLid !== null) {
      const pinned = this.pinnedLid;
      const pinnedBody = state.splitBodies.get(pinned) ?? null;
      const pinnedTitle = state.entryMetas.get(pinned)?.title ?? '';
      if (
        this.lastSelected === pinned &&
        this.lastBody === pinnedBody &&
        this.lastPinnedTitle === pinnedTitle
      )
        return;
      this.lastPinnedTitle = pinnedTitle;
      this.renderView(state, pinnedBody);
      return;
    }
    const editing = state.phase === 'editing' && state.openBody !== null;
    if (editing) {
      // 🔴 編集していたノートを控える(抜けた最初の描画で「ノートを編集する」へ位置を戻す。#1163 依頼 361)
      this.editedLid = state.openBody!.lid;
      // 入力中の再描画はカーソル / IME を壊す ── 同一 entry の編集中は何もしない
      if (this.mode === 'editor' && this.lastSelected === state.openBody!.lid) {
        /**
         * 🔴 外から本文が変わっていたら欄へ映す(#1579)。
         * ⚠ 見るのは**state の本文が動いたとき**だけ。欄と state が食い違っているだけ
         *   (打ちかけが state へ戻る前 / 面の出し入れ)で欄を state で上書きしない。
         *   打鍵の echo は動いても欄と同じ字なので、`syncBody` 側の同値判定で何もしない。
         */
        const nowBody = state.openBody!.body;
        if (nowBody !== this.lastOpenBody) {
          this.lastOpenBody = nowBody;
          this.syncBody?.(nowBody);
        }
        return;
      }
      this.renderEditor(state);
      return;
    }
    const body = state.openBody?.body ?? null;
    /**
     * 🔴 **題名だけが変わった回も、見出しを追随させる**(#2401)── 下の指紋(本文・段階・版の枠)には題名が無く、章の下書きの
     *   早期 return もあるので、一覧で改名しても読む面の見出しが古い題名のまま残った(開発版の画面 1 回)。
     * 🔑 見出しの字を替えるだけ(本文の器は作り直さない ── 読んでいる位置も節点もそのまま)。編集の面はここまで来ない
     *   (上の早期 return)ので、打ちかけの題名には触らない。
     */
    this.syncViewTitle(state);
    /**
     * 🔴 **章の下書きが開いている間は、本文を描き直さない**(#1044 段2)。
     *
     * ⚠ アプリ全体は編集中にならない(`phase` は `ready` のまま)ので、上の
     *   `editing` 早期 return には掛からない ── ここで**別に**止める。
     * 🔑 開く / 閉じる(= `boxKey` が変わる)ときだけ描き直す。
     *   開くときは**その場の DOM へ差し込むだけ**(`pendingSectionInstall`。
     *   本文はまだ変わっていないので worker の paint は要らない)。
     *   閉じるときは骨組みから作り直す(`skeletonLid = null`)── 箱が本文の一部を
     *   手で差し替えているので、`applyBlocks` の差分台帳(`bodyView`)を信用しない。
     */
    /**
     * ⚠ **`?? null` で読む**(2026-09-26。全量 test が教えた)── 多数の既存 test が
     *   `AppState` を手組みの fixture(`as AppState`)で作っており、新しく足した
     *   `sectionDraft` field を持たない = `undefined`。`!== null` は
     *   `undefined` を素通しするので、直後の `draft.lid` で丸ごと落ちた
     *   (42 test file が同じ 1 行で落ちた)。
     */
    const draft = state.sectionDraft ?? null;
    const draftLid = this.pinnedLid ?? state.selectedLid;
    /**
     * 🔴 **箱の鍵は種類ごとに違う**(#1044 段3)。章は見出しの名前、コード枠は
     *   身元(行 + 開きの行の字 + 引用の深さ)── どちらも `saving` を含めない
     *   (保存中に切り替わっても箱を作り直さない。下の `boxKey !== null` 分岐参照)。
     */
    const boxKey =
      draft !== null && draftLid !== null && draft.lid === draftLid
        ? isCodeDraft(draft)
          ? `${draft.lid}\u0000code\u0000${draft.line}\u0000${draft.quote}\u0000${draft.openLine}`
          : // 🔴 同じ字の見出しの章どうしは、何番目かで分ける(#2255 段 2)
            `${draft.lid}\u0000section\u0000${draft.heading}\u0000${String(draft.index ?? '')}`
        : null;
    if (boxKey !== this.sectionBoxFor) {
      this.sectionBoxFor = null;
      if (boxKey === null) {
        this.skeletonLid = null;
      } else {
        this.pendingSectionInstall = { key: boxKey, draft: draft! };
      }
      this.renderView(state, body);
      return;
    }
    if (boxKey !== null) {
      /**
       * 🔴 **箱は作り直さないが、「保存中」の押せない見た目だけは追随させる**
       *   (#1044 段2 3巡目の修理、S1 / 段3)。⚠ 打ちかけの字には触らない
       *   (`syncSectionBoxSaving` / `syncCodeBoxSaving` の docstring)。
       */
      if (this.bodyHost !== null) {
        if (isCodeDraft(draft!)) syncCodeBoxSaving(this.bodyHost, draft!.saving);
        else syncSectionBoxSaving(this.bodyHost, draft!.saving);
      }
      return; // 開いている間は、他の理由でも描き直さない
    }
    /**
     * 指紋は (selectedLid, body, phase, revisionPanel 参照, **revisionPreview 参照**)。
     * title 次元は含めていない ── title 編集が入る段階で entryMetas 参照を足すこと。
     *
     * 🔴 **`revisionPreview` を足したのは、押しても画面が変わらなかったから**
     * (#398 段②、test が拾った)。⚠ 版を押すと state は変わるが `revisionPanel` の
     * 参照は**同じまま**なので、ここで早期 return して**差分が一度も描かれなかった**
     * ── この repo が何度も踏んでいる型である(「フォルダを移したのに前の居場所を
     * 出したまま」/ `refreshTaskCards` の 3 か所目)。
     * 🔑 **下流(`renderPanel`)にも同じ指紋を置いてある** ── どちらか一方だけでは
     *   止まる(上で止まるか、下で止まるか、が違うだけ)。
     */
    if (
      this.mode !== 'editor' &&
      state.selectedLid === this.lastSelected &&
      body === this.lastBody &&
      state.phase === this.lastPhase &&
      state.revisionPanel === this.lastPanel &&
      state.revisionPreview === this.lastPreview &&
      // 🔑 履歴を開いている間だけ、PC のファイルとの結びつきも見る(「くらべる相手」の選択肢が変わる。#1231 段①)
      this.panelLinked(state) === this.lastPanelLinked
    )
      return;
    this.renderView(state, body);
  }

  /** 読む面の見出しを、いまの題名に合わせる(#2401)。⚠ 骨組みが同じノートの時だけ(別のノートへ移る回は描き直しが入れる)。 */
  private syncViewTitle(state: AppState): void {
    if (this.mode !== 'view' || this.titleEl === null) return;
    const lid = this.pinnedLid ?? state.selectedLid;
    if (lid === null || lid !== this.skeletonLid) return;
    const title = state.entryMetas.get(lid)?.title ?? (isSystemMessageLid(lid) ? titleForMessageLid(lid) : '');
    if (this.titleEl.textContent !== title) this.titleEl.textContent = title;
  }

  private title(state: AppState, lid: string): HTMLElement {
    // 🔴 **段は h1**(#720)── 理由は下の `renderView` 側の注記を見よ
    const title = document.createElement('h1');
    title.setAttribute('data-pkc-field', this.field('detail-title'));
    // 🔴 **system 領域のノートは `entryMetas` に無い**(設計 doc §1.1)── 題名は
    //    固定 lid から引く(段②a)。⚠ system の 2 lid 以外で `entryMetas` に
    //    無いのは異常系(消えた等)なので、そちらは空のまま(誤った題名を出さない)。
    title.textContent = state.entryMetas.get(lid)?.title ?? (isSystemMessageLid(lid) ? titleForMessageLid(lid) : '');
    return title;
  }

  private renderView(state: AppState, body: string | null): void {
    this.mode = 'view';
    this.lastSelected = this.pinnedLid ?? state.selectedLid;
    this.lastBody = body;
    this.lastPhase = state.phase;
    this.lastPanel = state.revisionPanel;
    this.lastPreview = state.revisionPreview;
    this.lastPanelLinked = this.panelLinked(state);

    const lid = this.pinnedLid ?? state.selectedLid;
    if (!lid) {
      // ⚠ 何も選ばない状態を挟んでも、戻ったときに読んでいた場所へ出す(#690 ①)
      if (this.skeletonLid !== null) this.rememberReadPosition(this.skeletonLid);
      this.disposeLends();
      this.region.textContent = '';
      this.flushBandBars();
      this.dropSkeleton();
      this.mode = 'empty';
      /**
       * 🔑 **何も選んでいないときに案内を出す**(P9 段③)。
       *
       * 前はここが `textContent = ''` だけで、初回起動の中央が
       * **1190×1000px の白紙**だった(実測)── 右の列だけが「左の一覧から選ぶと」と
       * 言っていて、中央は何も言わない。初めて開いた人には**次にどこを押すか**が無い。
       * ⚠ **ボタンを置かない** ── 新規 / 取り込む は左の列が持っている
       *   (「同じものは 1 か所」の規則)。ここは**場所を教える文だけ**にする。
       */
      const guide = document.createElement('p');
      guide.setAttribute('data-pkc-field', this.field('detail-empty'));
      /**
       * 🔴 **短く、見えている字で指す**(#2216 の 6。実機の評価「空のときの案内が長く、アイコンの位置で説明している」)。
       * ⚠ 直す前は 1 段落 4 文で、「左上の作るボタン(マウスを載せると名前が出ます)」「左下の取り込むボタン(受け皿に矢印の絵)」と
       *   **字の無いボタンを場所と絵で**指していた。ノートが 1 件も無いときは、一覧の側に字のあるボタン
       *   (`empty-start.ts`。幅で出し分けない)が在るので、その字で指す。
       * 🔑 1 文目(選ぶと本文が出る)だけを 1 行目に置き、残りは補足として続ける。字は `empty-start.ts` から引く。
       */
      const lead = document.createElement('span');
      lead.setAttribute('data-pkc-field', this.field('detail-empty-lead'));
      lead.textContent = '左の一覧からノートを選ぶと、ここに本文が出ます。';
      guide.append(
        lead,
        `ノートが無いときは、一覧の「${EMPTY_START_CREATE_LABEL}」か「${emptyStartImportLabel()}」から始められます。ファイルをこの画面へドロップすると、添付として入ります。右のペインのコレクションで、書き出しと整理ができます。`,
      );
      this.region.append(guide);
      return;
    }

    // 🔴 骨組みは**同じノートを見ている間は作り直さない**(scroll を殺さない)
    const fresh = this.skeletonLid !== lid || !this.bodyHost?.isConnected;
    /**
     * 🔴 **編集で持ち越した読む面があれば、それを使う**(#1467 段 5)。本文が届いていて(`body !== null`)、
     * 添付ではないときだけ ── それ以外は今までどおり全部作り直す(`disposeLends()` が持ち越しも捨てる)。
     */
    const adopted =
      fresh && body !== null && state.entryMetas.get(lid)?.archetype !== 'attachment' ? this.claimHeld(lid) : null;
    if (fresh) {
      // 🔴 **別のノートへ移る直前に、いまの場所を憶える**(#690 ①)。
      //    ⚠ 器を空にする**前**に読む ── 後だと中身が無く 0 に丸められた値を憶える
      //    (`scroll-memory.ts` の「順番が本体」と同じ罠)
      if (this.skeletonLid !== null && this.skeletonLid !== lid)
        this.rememberReadPosition(this.skeletonLid);
      // 🔴 同じノートの付箋の字の欄は預かる(#2258)── 別のノートへ移るときは預からない
      const inline = this.bodyHost === null ? null : placeInlineOf(this.bodyHost);
      this.carriedPlaceInline = inline !== null && inline.getAttribute('data-pkc-entry') === lid ? inline : null;
      this.carriedPlaceInline?.remove();
      if (adopted === null) {
        this.disposeLends(); // 前の表示が借りた URL はここで寿命終端
        this.region.textContent = '';
        this.flushBandBars();
      } else {
        // 編集の面だけ外す(持ち越した本文の器は**その場に残す** ── 動かすと配置を作り直す)。借りた物は返さない
        this.disposeLends(true);
        this.removeEditorFace(adopted.host);
      }
      this.dropBarState(); // ⚠ slot ごと作り直すので、いま出している形も忘れる
      /**
       * 🔴 **開いているノートの題名は `h1`**(#720。cowork 評価レポート)。
       *
       * ⚠ 直す前、アプリの document には **`h1` が 1 つも無かった**(`grep` で 0 件)──
       *   読み上げで使う人は見出しの一覧から画面の骨格を掴むので、いちばん上の段が
       *   欠けていると「**いま何を開いているのか**」が一覧から読めない。
       * 🔑 本文の中の見出しは**そのまま**(`# 見出し` は `h1` のまま描く)── 本文は
       *   user が書いた物なので、段をこちらで付け替えない(記法は動線である)。
       * ⚠ **見た目は 1 ドットも変わらない** ── `[data-pkc-field='detail-title']` が
       *   `font-size` と `margin` を明示しているので、UA の `h1` 既定は当たらない。
       * ⚠ **書き出した HTML(`export/pkc3-html.ts`)は触らない** ── あちらは
       *   `h1` = ノート束の題名 / `h2` = ノートの題名という別の骨格を既に持っている。
       */
      this.titleEl = document.createElement('h1');
      this.titleEl.setAttribute('data-pkc-field', this.field('detail-title'));
      this.readingTimeEl = document.createElement('div');
      this.readingTimeEl.setAttribute('data-pkc-field', this.field('detail-reading-time'));
      this.readingTimeEl.className = 'pkc-reading-time';
      this.readingTimeEl.hidden = true;
      this.barSlot = document.createElement('div');
      this.barSlot.setAttribute('data-pkc-field', this.field('detail-bar-slot'));
      this.watchBarHeight(this.barSlot);
      this.panelSlot = document.createElement('div');
      this.panelSlot.setAttribute('data-pkc-field', this.field('detail-panel-slot'));
      // ⚠ 確認の帯は**本文の器の外**に置く ── 中に入れると `applyBlocks` の
      //    差分が「知らない子」として消す(そして次の描画で戻るので点滅する)
      this.noticeSlot = document.createElement('div');
      this.noticeSlot.setAttribute('data-pkc-field', this.field('detail-notice-slot'));
      // 🔴 データフロー図(v4.3 #2130)── 確認の帯と同じく本文の器の外(画像化・`applyBlocks` の差分に入らない)
      this.lineageSlot = document.createElement('div');
      this.lineageSlot.setAttribute(LINEAGE_SLOT_ATTR, '');
      this.lineageSlot.hidden = true;
      this.bodyHost = adopted !== null ? adopted.host : document.createElement('div');
      if (adopted === null) this.bodyHost.setAttribute('data-pkc-field', this.field('detail-body-host'));
      // 🔴 日付ノートの前後(#1640 項 2)は主の枠だけ ── 留めた枠は別のノートを出す面で、`detail-*` の field を持たない
      this.dayNavEl = null;
      if (this.pinnedLid === null) {
        this.dayNavEl = document.createElement('div');
        this.dayNavEl.setAttribute('data-pkc-field', DAY_NAV_FIELD);
        this.dayNavEl.hidden = true;
      }
      // 🔑 日付ノートの操作は操作のバーの器へ入れておく(置き場所の細部は `placeChrome` が決める。#2177 段 0)
      if (this.dayNavEl !== null) this.barSlot.append(this.dayNavEl);
      const head = [this.titleEl, this.readingTimeEl, this.barSlot, this.panelSlot, this.noticeSlot, this.lineageSlot];
      // ⚠ 持ち越した器は動かさず、その手前へ差し込む
      if (adopted !== null) this.bodyHost.before(...head);
      else this.region.append(...head, this.bodyHost);
      // 🔴 フォルダの概要は本文の**下**(説明が先、概要が後 ── #1222)。留めた枠には持たない
      this.overviewFp = null;
      if (this.pinnedLid === null) {
        this.overviewSlot = document.createElement('div');
        this.overviewSlot.setAttribute('data-pkc-field', 'detail-overview-slot');
        this.region.append(this.overviewSlot);
      } else {
        this.overviewSlot = null;
      }
      this.readAnchorHold?.dispose();
      this.readAnchorHold = null;
      this.backToTopHandle?.dispose();
      this.backToTopHandle = installBackToTop(this.scroller, this.region);
      this.readingProgressHandle?.dispose();
      this.readingProgressHandle = installReadingProgress(this.scroller, this.region);
      this.quickTocHandle?.dispose();
      this.quickTocHandle = installQuickToc(this.region, this.bodyHost, this.scroller);
      this.dockQuickToc();
      // 🔴 「探す」の帯は主の枠だけ(#1102 段①)── 留めた枠は別のノートを出すので持たない
      if (this.pinnedLid === null) this.searchJumpBar = installSearchJumpBar(this.region);
      this.skeletonLid = lid;
      // 🔑 別のノートへ移った ── 板の中身の控えも「頼んだ」も持ち越さない(読めなかった lid を頼み直せる)
      // 🔑 持ち越した読む面を使うなら**同じノート**なので、板の中身の控えも持ち越す
      if (adopted === null) {
        this.placeEmbeds.reset();
        this.sectionEmbeds.reset();
      }
      this.bodyKind = null;
      this.bodyView = EMPTY_VIEW;
      if (adopted !== null) {
        this.unholdReadingView(adopted);
        this.bodyKind = 'md';
        this.bodyView = adopted.view;
        // 編集の面が借りた物(編集の節点は外した)を返す。⚠ 持ち越した側は画面に残っているので返らない
        this.pruneLends();
        pruneScopes(this.mermaidScopes);
      }
      // ⚠ 編集から戻ったときは**元の位置へ**。それ以外は**そのノートで読んでいた
      //    場所**(#690 ①)── 初めて開くノートだけ先頭から。実際に戻すのは本文を
      //    入れた後。⚠ 憶えた物は写して渡す(器の値を後から書き換えない)
      const remembered = this.readPositions.get(lid);
      this.pendingScroll =
        this.parkedScroll?.lid === lid
          ? { top: this.parkedScroll.top, left: this.parkedScroll.left, anchor: this.parkedScroll.anchor ?? null }
          : remembered !== undefined
            ? { top: remembered.top, left: remembered.left, anchor: remembered.anchor ?? null }
            : { top: 0, left: 0, anchor: null };
      this.parkedScroll = null;
    }
    // 🔴 system 領域のノートは `entryMetas` に無い(設計 doc §1.1、段②a)。
    this.titleEl!.textContent =
      state.entryMetas.get(lid)?.title ?? (isSystemMessageLid(lid) ? titleForMessageLid(lid) : '');
    if (this.readingTimeEl) {
      paintReadingTime(this.readingTimeEl, body);
    }
    // 🔴 日付ノートの前後へ飛ぶ(#1640 項 2)。留めた枠は別のノートを出すので持たない
    if (this.dayNavEl !== null && this.pinnedLid === null) paintDayNav(this.dayNavEl, state.entryMetas, lid);

    if (body === null) {
      /**
       * 🔴 **器は残す**(2026-08-07)。ここで空にしていたので、ノートを選んだ直後
       * ── 本文が worker から届くまでのあいだ ── 「編集」が**DOM に存在しない**
       * 窓が空いていた。押しても binder が黙って捨てるので、user から見ると
       * 「クリックが効かない」。いまは器を残して押せない状態にする。
       */
      this.renderBar(state, false, lid);
      this.renderPanel(state, lid);
      /**
       * 🔴 **同じノートを見ているあいだは、いま出ている本文を残す**(#782。
       * user 報告 2026-09-07「別窓側は再レンダリングでもスクロールは固定して欲しい」)。
       *
       * ⚠ 直す前はここで器を空にしていた ── **本文の高さが潰れるので、ブラウザが
       *   送り位置を 0 に丸める**。本文が戻っても誰も位置を戻さないので、
       *   **読んでいた場所が失われる**。
       * 🔑 実測(2026-09-07、実ブラウザ。別窓で 140 節の本文を開き、主の窓で追記した):
       *
       *   | 観測 | 送り位置 | 本文の高さ | 塊の数 |
       *   |---|---|---|---|
       *   | 追記の前 | **1200** | 10208 | 280 |
       *   | 器を空にした直後 | 🔴 **0** | **756 → 650** | 1 → 0 |
       *   | 本文が戻った後 | 🔴 **0 のまま** | 10240 | 281 |
       *
       * ⚠ **位置を控えて戻す形では足りない** ── 戻すのは本文が届いた後なので、
       *   そのあいだ画面が**先頭へ跳ねて戻る**(user から見れば同じ不具合である)。
       *   🔑 だから**そもそも潰さない**:同じノートの本文が既に出ているなら、
       *   新しい本文が届くまで**それを出したままにする**。
       * ⚠ 出るのは**少し古い同じノートの本文**である(別のノートの本文ではない)──
       *   `fresh` でない = `skeletonLid === lid` が成り立っているときだけここを通る。
       * ⚠ 「編集」は押せないまま(すぐ上の `renderBar(state, false)`)── 本文が
       *   届いていないのは事実なので、そこは変えない。
       */
      if (!fresh && this.bodyKind === 'md') return;
      if (this.bodyKind !== 'loading') {
        this.bodyKind = 'loading';
        this.bodyView = EMPTY_VIEW;
        this.bodyHost!.textContent = '';
        const loading = document.createElement('p');
        loading.setAttribute('data-pkc-field', this.field('detail-loading'));
        loading.textContent = '本文を読み込んでいます…';
        this.bodyHost!.append(loading);
      }
      return;
    }

    this.renderBar(state, true, lid);
    this.restoreFocusAfterEdit(state, lid);
    this.renderPanel(state, lid);

    /**
     * 🔴 **描くのは「物理行だけ落とした本文」**(2026-08-28。着地前レビュー A)。
     *
     * ⚠ `fm.body` を描いてはいけない ── あちらは**閉じの直後の空行を 1 行余分に
     *   食べる**ので、この面が焼く `data-pkc-source-line` と、書き戻す側が使う
     *   `frontmatterLineCount` のずらしが**1 行ずれる**。
     *   実害は 3 つとも無言だった:チェックの印が 1 行上の項目を書き換える /
     *   `Ctrl`+クリックがどの行も開かない / 追記の入り先が 1 つ前の節になる。
     * 🔑 切り方は `bodyBelowFrontmatter` **1 か所**(`frontmatterLineCount` の
     *   注記が指示している形)。
     */
    const shown = bodyBelowFrontmatter(body);
    const meta = state.entryMetas.get(lid);
    if (meta?.archetype === 'attachment') {
      // 添付は器ごと作り直す(preview / blob の貸し借りが絡むので差分にしない)
      // 🔴 **作り直す前に、借りていたものを返す**(P8 段⑰。レビュー H-4)。
      //    骨組みを使い回すようになった段⑪ 以降、`fresh` でない再描画では
      //    `disposeLends()` が走らないのに `textContent=''` で `<img>` だけ消えて
      //    いた ── 実測: 同じノートのまま履歴の開閉を 3 往復すると
      //    **lend 7 回 / dispose 0 回**、画面の `<img>` は 1 枚。
      //    ⚠ `hydrateToken` も進むので、飛んでいる hydratePreview が stale と
      //    判定されて detached な器へ描かなくなる(こちらも同じ穴だった)
      /**
       * 🔴 **押した絵にカーソルを残す**(2026-09-12、#770 段② の動線レビュー 2)。
       *
       * ⚠ 絵を 1 つ選ぶと本文が変わるので、この面は**丸ごと組み直される** ──
       *   押したボタンごと消えるので `document.activeElement` は `body` へ落ち、
       *   **鍵だけで使う人は、次の絵まで画面の頭から Tab で戻ることになる**
       *   (マウスなら 2 回目もその場で押せるのに、片方だけ往復が要る)。
       * 🔑 **壊す側が直す** ── 組み直す直前に「絵の一覧に焦点があったか」を採り、
       *   組み直したあとに**同じ絵**へ戻す(`filer.ts` の前例と同じ作法)。
       * ⚠ 外に焦点があるときは**触らない**(打っている欄から奪わない)。
       * ⚠ 「なし」は名前が空文字なので、**`null` と区別する**(`?? null` で畳まない)。
       */
      const keepPick = this.focusedPickName();
      this.disposeLends();
      this.bodyKind = 'attachment';
      this.bodyView = EMPTY_VIEW;
      this.bodyHost!.textContent = '';
      // 🔴 前に開いたノートの lid を残さない(説明文の中の器が、前のノートの保存を名乗らない ── PR-07 レビュー)
      this.bodyHost!.setAttribute(WIDGET_LID_ATTR, lid);
      this.bodyHost!.removeAttribute(LONG_NOTE_ATTR);
      this.renderAttachment(body, shown, lid, selfContainerId(state), meta.title, knownAppGroupNames(state));
      if (keepPick !== null) this.refocusPick(keepPick);
      this.restoreScroll();
      return;
    }
    /**
     * 🔴 **面ごとに違う見え方にしない**(2026-08-06。user 報告 2-6)。
     *
     * 直す前はここだけ `hasMarkdownSyntax` で門を作り、記法を 1 つも含まない本文を
     * `<pre>` 等幅に落としていた ── **編集プレビューと書き出しは markdown で描く**
     * ので、同じ本文が面によって別物に見えた(しかも `<pre>` は折り返さないので
     * **横にはみ出す**)。PKC3 の founding は「**全 body = PKC-Markdown**」なので、
     * 記法が無い本文も markdown として描くのが正しい。
     * ⚠ 改行は失われない ── `markdown-it` を `breaks: true` で使っているので
     *   1 個の改行が `<br>` になる(実測で確認)。
     * ⚠ `hasMarkdownSyntax` 自体は残す(golden の契約 ── 判定を消したのではなく、
     *   **描き方を分けるのに使わなくした**)。
     */
    {
      if (this.bodyKind !== 'md') {
        this.bodyKind = 'md';
        this.bodyView = EMPTY_VIEW;
        this.bodyHost!.textContent = '';
        this.bodyHost!.className = 'pkc-md-rendered';
        this.bodyHost!.setAttribute('data-pkc-field', this.field('detail-body'));
        // 🔑 散文の読み幅を受ける印(2026-08-08 の紙面フォーマット)。
        //    ⚠ 器の名前(field / region)とは別に名乗る ── 同じ印を編集の 2 面と
        //    書き出しの器も付けており、**4 面 + 書き出しが同じ幅で見える**根拠がこれ
        this.bodyHost!.setAttribute('data-pkc-prose', '');
      }
      const opts = {
        /**
         * 🔑 **押せる形の旗を除いた設定は 1 か所で組む**(#1044 段4)── 章の別ウィンドウも
         *   同じ関数で描く(`readingRenderOptions` の注記)。
         * ⚠ 指紋には足さない(コンテナの id)── コンテナが変わる `SYS_BOOTED` は
         *   `selectedLid` / `openBody` を捨てるので、指紋は必ず一緒に動く。
         */
        ...readingRenderOptions(body, {
          allowExternalImages: this.externalImages.allows(lid),
          currentContainerId: selfContainerId(state),
        }),
        /**
         * 🔴 **チェックの印を押せるようにする**(#277。2026-08-19)。
         * ⚠ **この面だけ**である ── 書き出した HTML・Viewer・印刷には
         *   受け手(`toggle-task`)が居ないので、押せない形のまま出す
         *   (押せるのに本文が変わらないと「チェックしたのに消えた」になる)。
         */
        interactiveTasks: true,
        /**
         * 🔴 **表のセルを押して打てるようにする**(#418 段①)。
         *
         * > user の物語:「表」を作って A1 に「品名」と打ちたい。押すと
         * > **CSV の原文**が出て、どのカンマが A1 かを目で数えることになっていた。
         *
         * ⚠ **この面だけ**である(理由は上の `interactiveTasks` と同じ)──
         *   書き出した HTML・印刷には受け手(`edit-cell`)が居ない。
         */
        interactiveCells: true,
        /**
         * 🔴 **`id=` の在るウィジェットを保存つきの器で出す**(PR-07)。⚠ **この面だけ** ── 保存先は本文の器の lid
         *   (`data-pkc-widget-lid`)で決まる。埋め込み・プレビュー・書き出しは保存しない箱で描く。
         */
        liveWidgets: true,
        /**
         * 🔴 **入力欄の定義(` ```yaml form `)を、打てる形で出す**(#1456)。⚠ **この面だけ**
         *   (受け手 `form-save` ほかが居る面 ── 書き出した HTML・印刷・章の窓は値の表のまま)。
         */
        interactiveForms: true,
        /**
         * 🔴 **コード枠に ✎ を出し、押せるようにする**(#1044 段3)。
         *
         * ⚠ **書ける窓だけ**(本体の読む面 / ノートの別ウィンドウ)── どちらも
         *   この `DetailRenderer` を通るので、ここ 1 か所で両方に効く(§8 追記の
         *   裁定「小窓にも出す」)。書き出した HTML・印刷・読むだけの窓
         *   (章の別ウィンドウ)には渡さないので、押せない形のまま出る。
         */
        interactiveCodeBlocks: true,
        /**
         * 🔴 **本文の中のタグを押せるようにする**(#550 段③)。
         *
         * > user の物語:読んでいて `#買い物` が目に入る → 「この仲間を見たい」と
         * > 思う → **押せる**。押せないと、一覧タブへ戻って自分で打ち直すことになる。
         *
         * ⚠ **この面だけ**である(理由は上の 2 つと同じ)── 書き出した HTML には
         *   受け手(`filter-by-tag`)が居ないので、押せない形のまま出す。
         */
        interactiveTags: true,
        /**
         * 🔴 **本文の `@2026-10-15` を押せるようにする**(#1169)。
         *
         * > user の物語:予定に `@日付` と書いて、その日のノートへ**1 手で**飛びたい。
         *
         * ⚠ **この面だけ**である(理由は上の 3 つと同じ)── 受け手(`open-date-note`)が
         *   居ない書き出した HTML・印刷・章の別ウィンドウ・プレビュー・添付の説明は、
         *   ふつうの字のまま出す。
         * ⚠ 決めているのは**設定**(既定は入)。描くのはワーカーなので素の真偽値で渡す。
         */
        interactiveDates: appDateLinks.enabled(),
        /**
         * 🔴 **本文の `[[題名]]` を押せるようにする**(#1174 段②)。⚠ この面だけ(受け手 `open-title-note` が居る面。
         *   書き出した HTML・印刷・別ウィンドウ・プレビューは押せない字で、括弧を外した表示の字だけを出す)。設定は持たない ── 書いた人が打った記法だから。
         */
        titleLinks: true,
        /**
         * 🔴 **バッククォートで囲んだ色コードの左に、色の見本を出す**(#1224)。
         *
         * > user の物語:`#3b82f6` と書いた覚え書きを読んで、どんな色かを**隣の小さな四角で見たい**。
         *
         * ⚠ **この面だけ**である ── 書き出した HTML・Word・印刷・章の別ウィンドウ・プレビューは
         *   見本を出さない(空の要素が Word で落ち、紙にも載せたくない)。
         * ⚠ 決めているのは**設定**(既定は入)。描くのはワーカーなので素の真偽値で渡す。
         */
        colorSwatches: appColorSwatch.enabled(),
        /**
         * 🔴 **押した行を原文の行で焼く**(N1)。この面は `fm.body`(frontmatter を
         * 剥がした本文)を描くが、受け手(`body-rewrite.ts`)は**原文**を splice する。
         * ⚠ 渡さないと、**frontmatter の行数だけ上の別の行**が書き換わる ──
         *   押した項目と違う所に印が付く、静かなデータ破壊になる。
         * 🔑 ずらす値は live editor(`startLine + fmLines`)と**同じ 1 つ**。
         */
        taskLineOffset: frontmatterLineCount(body),
        /**
         * 🔴 **主でない面(横に留めた枠)は `id` に接頭辞を付ける**(#1087 A7)。⚠ 主の面は付けない
         *   (パーマリンク・目次の飛び先は今の `id` に頼る)。同じ本文を並べても document 内で `id` が重ならない。
         */
        ...(this.idPrefix === undefined ? {} : { idPrefix: this.idPrefix }),
      };
      /**
       * 🔴 **読む面もワーカーで描く**(2026-08-06。user 報告 2-8)。
       *
       * > user 指示 2026-08-03(不可侵)「基本的に重い処理はワーカーにしてください」
       *
       * 直す前はここが**メインスレッドで同期**に描いていた ── 300 節のノートで
       * long task **181〜190ms**(実測)。編集プレビューだけワーカーに逃がしていて、
       * **いちばん長く見ている面**が残っていた。
       * ⚠ **最新だけ載せる**(選択が動いたら古い結果は捨てる)── `viewToken` で弁別。
       * ⚠ 失敗したら**その場で描く**(ワーカーは速さの話であって正しさの話ではない)。
       * ⚠ 前の本文は**消さない**まま待つ ── `applyBlocks` は結果が来てから当てるので、
       *   選択の瞬間に白くならない。
       */
      const token = ++this.viewToken;
      const key = this.paintKeyOf(selfContainerId(state), this.externalImages.allows(lid));
      /**
       * 🔴 **編集から戻ったとき、本文も設定も変わっていなければ、描かずに表示を戻すだけ**(#1467 段 5)。
       * ワーカーも `applyBlocks` も呼ばない ── 持ち越した節点が**そのまま**画面に戻る(図の `<img>` も同じ節点)。
       * ⚠ 帯・目次・送り位置・予約の差し込みなど、**骨組み側が作り直された分**だけ当て直す。
       * 本文が変わっていれば、下の通常の経路で**持ち越した台帳(`bodyView`)を土台に差分**を当てる。
       */
      if (
        adopted !== null &&
        adopted.body === body &&
        adopted.key === key &&
        this.pendingSectionInstall === null
      ) {
        const host = this.bodyHost!;
        // 🔑 ウィジェットの保存先(PR-07)── 器が作り直されていても lid を持たせ直す(冪等)
        host.setAttribute(WIDGET_LID_ATTR, lid);
        remountStaleWidgets(host);
        this.sqlEmbeds.sync(host, body);
        refreshDataflowCharts(host);
        if (this.lineageSlot !== null) this.lineage.sync(this.lineageSlot, host, lid, body);
        this.syncMissingLinks();
        this.syncPlaceEmbeds();
        installBlockGrip(this.region, host, lid, body);
        this.renderExternalImageBar(lid, host);
        this.restoreScroll();
        // 🔴 「あとN日」は**今日が動くと古くなる**(編集のあいだに日付をまたいだ)── 戻すだけでも当て直す(冪等)
        syncRelativeDays(host);
        // 🔴 引き継いだ項目の滞留バッジ(#2153 段 1)。冪等 ── 塊が差し替わるとバッジが消えるため描画のたびに当てる
        syncCarryBadges(host, body, this.metasRef?.get(lid)?.title ?? '', lid, new Date());
        // 🔴 未完了のタスク行の「日時」ボタン(#2153 段 2)。冪等
        syncTaskScheduleButtons(host, body, lid);
        // 🔴 タスクセットの進捗(#2153 段 3)。冪等
        syncTaskSetProgress(host, body, lid);
        host.setAttribute(PAINTED_ATTR, lid);
        this.paintedBody = body;
        this.paintedKey = key;
        this.quickTocHandle?.update();
        // 🔴 右のペインの目次の現在地も付け直す(#1966 2-B)── 主の枠だけ(留めた枠は別のノート)
        if (this.pinnedLid === null) requestInspectorTocSpy();
        this.syncSearchJump();
        return;
      }
      /**
       * 🔴 **「この lid の本文が描けた」を DOM の印で外へ出す**(#517)。
       *
       * ⚠ 本文の描画は worker の promise 越し(下の `.then(paint)`)なので、
       *   面を切り替えた**直後は見出しがまだ DOM に無い** ── 目次を押しても
       *   「その見出しがまだ出ていません」と断られ、**1 回の押しでは届かない**。
       * 🔑 だから **`binder` へ `DetailRenderer` を渡すのではなく、印を焼く** ──
       *   このリポジトリは既に面の状態を `data-pkc-*` で外へ出す作法を持っている
       *   (`data-pkc-columns-on` / `data-pkc-detail-mode`)。配線を増やさない。
       * ⚠ **描き始める前に外す**(ここ)── 前の lid の印が残っていると、
       *   待つ側が**古い本文を「描けた」と読む**。
       */
      this.bodyHost!.removeAttribute(PAINTED_ATTR);
      /**
       * ⚠ 当てていいかの判定は **世代 + 器の同一性**の 2 つ。
       * `isConnected` は使わない ── 器が document に繋がる前に描く経路
       * (骨組みを組んでから親へ入れる / test)を黙って落とす。
       */
      const host = this.bodyHost!;
      const paint = (html: string): void => {
        if (token !== this.viewToken) return; // もっと新しい選択が来ている
        // ⚠ `bodyKind` の側は**等価な変異**(器を捨てるときは `bodyHost` も null に
        //    なるので、同一性の門だけで全部止まる)。読みやすさのために残している
        //    ── test で殺せないことを承知の上(変異試験 R16)
        if (this.bodyKind !== 'md' || this.bodyHost !== host) return; // 器が作り直された
        /**
         * 🔴 **開いている升の欄を控えてから当てる**(#745)。
         *
         * ⚠ 升を打って確定すると本文が変わるので、`applyBlocks` が**その表の塊を
         *   差し替える** ── 続けて隣の升を押していると、開いたばかりの欄が
         *   **打ちかけの字ごと黙って消える**(実測:+50ms は生きていて +150ms で消えた)。
         * 🔑 留める(`pin`)のではなく**開き直す** ── 留めると、さっき確定した升の
         *   新しい字が欄を閉じるまで画面に出ない(打ったのに古い字のまま見える)。
         */
        const keptCell = captureCellInput(host);
        // 🔑 いま描いている本文(連動グラフが読む ── 描き終える前に現在地が届いても、古い本文で時点を作らない)
        this.readingBody = { lid, body };
        /**
         * 🔴 **ウィジェットの保存先の lid を器に持たせる**(PR-07)── 箱が名乗る lid は使わず、ここから引く。
         * ⚠ 塊を当てる**直前**に付け替える(当てる前に付けると、まだ前のノートの塊が新しい lid を名乗る時間が延びる)。
         */
        host.setAttribute(WIDGET_LID_ATTR, lid);
        // 🔴 **長大なノートだけ**、画面の外の塊の配置を飛ばす印を付ける(#1467)。⚠ 塊を入れる**前**に(最初の配置から効かせる)
        syncLongNote(host, body);
        // 🔑 **変わった塊だけ**当てる(P8 段⑩⑪)── scroll も図も生き残る
        const applied = applyBlocks(host, html, this.bodyView);
        this.bodyView = applied.view;
        // 🔴 別のノートから持ち越された塊のウィジェットは、新しい lid で置き直す(前のノートの領域へ書かせない)
        remountStaleWidgets(host);
        if (keptCell !== null) reopenCellInput(host, keptCell);
        // writing / direction / align / layout の属性契約(dir 込みで 1 箇所)
        applyDocumentGlobals(host, extractDocumentGlobals(body));
        // ⚠ 面倒を見るのは**新しく入った所だけ**(全体に掛け直すと、生きている
        //    `<img>` の ObjectURL を revoke してしまう)
        if (applied.inserted.length > 0) {
          void this.hydrateAssetRefs(applied.inserted, this.hydrateToken, opts);
          this.mermaidScopes.push(...hydrateFigures(applied.inserted, undefined, this.readFigureOpts(lid, body)));
        }
        // 🔴 **差し替えで画面から消えた `<img>` のぶんを返す**(P8 段⑲)。
        //    ⚠ `inserted.length > 0` の中に入れてはいけない ── 塊が**消えるだけ**
        //    (差し替えではなく削除)のときは inserted が空で、そこが一番溜まる
        // 🔴 図の側も同じ(P8 段㉗)── 段⑲ で `pruneLends` をここへ出しておきながら、
        //    **1 行上の `pruneScopes` は `if` の中に残していた**。図の塊を消すだけの
        //    編集(図を削る)では inserted が空なので、その図の ObjectURL は
        //    次に何かが挿入されるまで返らない。同じ穴を隣同士で片方だけ塞いでいた。
        pruneScopes(this.mermaidScopes);
        this.pruneLends();
        /**
         * 🔴 **本文に埋め込んだ SQL の答え**(#1223)。⚠ **`inserted` の外**で呼ぶ ── 答えの鮮度は
         * 「本文」で決まる(同じ本文のうちは引き直さない / 保存して本文が変われば、SQL の
         * 枠が差し替わっていなくても引き直す。csv の表だけ編集した場合がまさにこれ)。
         */
        this.sqlEmbeds.sync(host, body);
        refreshDataflowCharts(host);
        if (this.lineageSlot !== null) this.lineage.sync(this.lineageSlot, host, lid, body);
        /**
         * 🔴 **見出しの畳み**(#396)。⚠ **描画のたびに呼ぶ** ── 塊が差し替わると
         *   押す口が消えるので(`applyBlocks` は描画 HTML どうしを比べるため、
         *   ここで足す口は差分に影響しない)。
         * ⚠ 節点は 1 つも動かさない(入れ子にするとライブエディタが死ぬ)。
         */
        /**
         * 🔴 **ログの日の行**(#1441)── ログ(`textlog`)の読む面だけ。⚠ 器は使い回すので
         *   **毎回付け外す**(ログでないノートへ移った描画で、前のログの行を残さない)。
         *   行そのものは `applyHeadingFold` が置く(畳みの数え方を 1 本にするため)。
         */
        // 🔴 メッセージのノートは `entryMetas` に無い(システム用)── `isSystemMessageLid` でも付ける(#1087 M11)
        if (meta?.archetype === 'textlog' || isSystemMessageLid(lid)) host.setAttribute(LOG_DAYS_HOST_ATTR, '');
        else host.removeAttribute(LOG_DAYS_HOST_ATTR);
        // 🔴 新しい順(#2018 1。端末の設定 `pkc3.log-order`)── ログの読む面だけ。⚠ 古い順・ログでない面では印を残さない
        syncLogOrderAttr(host);
        applyHeadingFold(host);
        /**
         * 🔴 **見出しのアンカーリンク（章・見出し参照リンク）ワンクリックコピー**(#1124)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わるとボタンが消えるため。
         */
        if (this.idPrefix !== undefined) host.setAttribute(ID_PREFIX_ATTR, this.idPrefix);
        applyHeadingAnchors(host, lid);
        /**
         * 🔴 **コードブロックの言語名ラベルバッジ**(#1128)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わるとバッジが消えるため。
         */
        applyCodeLangBadges(host);
        /**
         * 🔴 **長大なコードブロックの折りたたみ／展開**(#1139)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると操作子が消えるため。
         * ⚠ 設定(#1087、既定は入)が切なら**付けず、付いていた物は外す** ── 変わっていない塊は
         *   差し替わらず残るので、切り替えた直後の描き直しで外さないと畳まれたままになる。
         */
        if (appCodeCollapse.enabled()) applyCodeCollapse(host);
        else clearCodeCollapse(host);
        /**
         * 🔴 **インラインコード（`code`）のワンクリックコピー**(#1148)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると操作子が消えるため。
         * ⚠ 設定(#1087、既定は入)が切なら**付けず、付いていた物は外す**(上と同じ理由)。
         */
        if (appInlineCodeCopy.enabled()) applyInlineCodeCopy(host);
        else clearInlineCodeCopy(host);
        /**
         * 🔴 **テーブル列ソート機能**(#1150)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると操作子が消えるため。
         */
        applyTableSort(host);
        /**
         * 🔴 **外部リンク識別と安全なドメイン表示**(#1152)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると装飾が消えるため。
         */
        applyExternalLinks(host);
        /**
         * 🔴 **日付の右に「あとN日」を添える**(#1225)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると新しい字には属性が無い。
         * ⚠ 設定が切なら**付けず、付いていた物は外す**(変わっていない塊は残る)。
         */
        syncRelativeDays(host);
        // 🔴 引き継いだ項目の滞留バッジ(#2153 段 1)。冪等 ── 塊が差し替わるとバッジが消えるため描画のたびに当てる
        syncCarryBadges(host, body, this.metasRef?.get(lid)?.title ?? '', lid, new Date());
        // 🔴 未完了のタスク行の「日時」ボタン(#2153 段 2)。冪等
        syncTaskScheduleButtons(host, body, lid);
        // 🔴 タスクセットの進捗(#2153 段 3)。冪等
        syncTaskSetProgress(host, body, lid);
        /**
         * 🔴 **リンク先のノートが無い内部リンクの印**(#1174 段①)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると印が消えるため。
         * ⚠ 読むのは `this.metasRef`(描画を待つ間に変わった回の最新)。
         */
        this.syncMissingLinks();
        /**
         * 🔴 **自由配置の板**(#283 P4)── `.pkc-place` の塊を、書いてある位置に置く。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると掴む口と題名の札が
         *   消えるため(見出しの畳みと同じ理由)。
         */
        // 🔴 預かった付箋の字の欄を新しい器へ戻す(#2258)── 板を置く(`layoutPlace`)が欄の位置も付箋から引き直す
        const carried = this.carriedPlaceInline;
        this.carriedPlaceInline = null;
        if (carried !== null && carried.getAttribute('data-pkc-entry') === lid && placeInlineOf(host) === null) {
          host.append(carried);
        }
        this.layoutPlace(host, body);
        /**
         * 🔴 **置いたノートの中身**(#529 W3-①)── 題名の帯の下に、読み取り専用で描く。
         * ⚠ 板を置いた**後**に呼ぶ(塊に帯が在って初めて、その直後へ器を置ける)。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると器が消えるため(帯と同じ理由)。
         */
        this.syncPlaceEmbeds();
        /**
         * 🔴 **本文の塊を掴む口**(#684 段①)── 面に 1 個だけ置き、乗せた塊の横へ移す。
         * ⚠ 描画のたびに呼ぶ(いま描いてある本文を差し替える)。板の面では出ない。
         * ⚠ 添付の説明(`renderAttachment`)は**別経路**なので、ここを通らない = 口は出ない。
         */
        installBlockGrip(this.region, host, lid, body);
        /**
         * 🔴 **保存したスタックの中は、読む面から並べ替えられる**(#633 段④)── 各行に「上へ / 下へ」。
         * ⚠ 描画のたびに呼ぶ(冪等)── 塊が差し替わると押し所が消えるため(畳み・板と同じ理由)。
         * ⚠ 入れ物(`stack`)だけ ── 普通のノートの箇条書きのリンクに生やさない。
         */
        if (meta?.archetype === STACK_ARCHETYPE) applyStackControls(host, frontmatterLineCount(body));
        // ⚠ 帯は**本文が入ってから**組む(数えるものが DOM に無いと 0 件になる)
        this.renderExternalImageBar(lid, host);
        this.restoreScroll();
        /**
         * 🔴 **予約が在れば、章の箱を差し込む**(#1044 段2)。⚠ **最後**に置く ──
         *   ここより前の後処理(畳み・板・掴む口・スタック)は host の直下の塊を
         *   数えるので、先に塊を箱へ差し替えると数がずれる。
         */
        this.installPendingSectionBox(host, body);
        /**
         * 🔴 **描けた印**(#517)。⚠ **世代と器の門を通った後**に焼く ──
         *   前に置くと、捨てるはずの古い結果が印を付けてしまう。
         */
        host.setAttribute(PAINTED_ATTR, lid);
        // 🔑 持ち越し(#1467 段 5)の控え ── 描き終えた本文と設定。戻るときこれと比べる
        this.paintedBody = body;
        this.paintedKey = key;
        this.quickTocHandle?.update();
        // 🔴 右のペインの目次の現在地も付け直す(#1966 2-B)── 主の枠だけ(留めた枠は別のノート)
        if (this.pinnedLid === null) requestInspectorTocSpy();
        // 🔴 描き終わったので、「探す」の塗りを当て直す(#1102 段①)── 塊が差し替わると Range が
        //   消えた節点を指す。⚠ 送るのは世代が変わったときだけ(`jumpSentGen`)
        this.syncSearchJump();
      };
      void this.markdown
        .render(shown, opts)
        .then(paint)
        .catch(() => paint(renderMarkdown(shown, opts)));
    }
  }

  /**
   * 実際にスクロールする器。
   * ⚠ **`this.region` ではない** ── ここは `CenterRouter` が作った pane で、
   * `overflow: auto` を持つのは 1 つ外の `[data-pkc-region="detail"]` である
   * (pane の `scrollTop` を読み書きしても常に 0 で、位置戻しが黙って効かない ──
   *  実際にそう外した)。
   */
  private get scroller(): HTMLElement {
    /**
     * 🔴 **横に並べているときは、枠ごとに送る**(#505 段②)。
     *
     * ⚠ 並べた枠が**外の器 1 本**で送られると、片方を読み進めるだけで
     * もう片方も動く ── 「突き合わせながら読む」が成立しない。
     * 🔑 **主の枠も留めた枠も同じ規則**で書く(`pinnedLid` で分岐しない)──
     * 分岐すると、主の枠だけ外の器を掴んだままになって噛み合わない。
     * ⚠ 並べていないときは `split-frame` の親が居ないので、**今までどおり**外の器。
     */
    return (
      this.region.closest<HTMLElement>('[data-pkc-region="split-frame"]') ??
      this.region.closest<HTMLElement>('[data-pkc-region="detail"]') ??
      this.region
    );
  }

  /**
   * いまの送り位置を **lid ごとの器**へ憶える(#690 ①)。読んだ値を返す。
   * ⚠ 呼ぶのは**器を空にする前**(中身が無いと 0 に丸められる)。
   * ⚠ NaN や負は書かない ── 戻すときに `scrollTop` へそのまま代入するので、
   *   ここで 0 に落としておく(本文が短くなった分の clamp はブラウザに任せる)。
   */
  private rememberReadPosition(lid: string): ReadPosition {
    const sane = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0);
    const top = sane(this.scroller.scrollTop);
    // 🔴 段組みでは送りが横(#505)── `parkedScroll` と同じく両方持つ
    const left = sane(this.bodyHost?.scrollLeft ?? 0);
    // 🔴 縦送りのときは「先頭の塊 + ずれ」も憶える(#1490)── px だけだと、戻った直後に上側の図の
    //    高さが違うと別の行が出る。⚠ `scrollTop` を読んだ後なので、配置はもう済んでいる(追加の払いは無い)
    const anchor =
      top > 0 && left === 0 && this.bodyHost !== null
        ? captureReadAnchor(this.bodyHost, this.scroller)
        : null;
    const pos: ReadPosition = { top, left, anchor };
    this.readPositions.delete(lid); // 挿入順を「最後に触った順」に保つ
    this.readPositions.set(lid, pos);
    if (this.readPositions.size > READ_POSITION_CAP) {
      const oldest = this.readPositions.keys().next().value;
      if (oldest !== undefined) this.readPositions.delete(oldest);
    }
    return pos;
  }

  /** 骨組みを組み直したときの位置戻し。⚠ **本文が入ってから**呼ぶ。 */
  private restoreScroll(): void {
    if (this.pendingScroll === null) return;
    const { top, left, anchor } = this.pendingScroll;
    this.pendingScroll = null;
    // 🔑 目印の塊が在ればその位置へ(#1490)。無ければ(配置を持たない環境 / 本文が変わった)px で戻す
    const byAnchor =
      anchor && this.bodyHost !== null ? resolveReadAnchor(this.bodyHost, this.scroller, anchor) : null;
    this.scroller.scrollTop = byAnchor ?? top;
    if (this.bodyHost !== null) this.bodyHost.scrollLeft = left;
    // 🔴 図が焼けて高さが変わったら目印へ合わせ直す(#1525)。目印で戻せたときだけ
    this.readAnchorHold?.dispose();
    this.readAnchorHold =
      byAnchor !== null && anchor && this.bodyHost !== null
        ? installReadAnchorHold(this.bodyHost, this.scroller, anchor)
        : null;
    this.backToTopHandle?.update();
    this.readingProgressHandle?.update();
  }

  /**
   * 本文の上の操作。
   *
   * 🔴 **器を捨てない。値だけ差し替える**(2026-08-07)。
   *
   * 直す前はここが毎回 `slot.textContent = ''` から組み直していた ──
   * `inspector.ts` が 2026-08-06 に直したのと**同じ罠の、対称の反対側**である
   * (CLAUDE.md「片側を直したら対称の反対側を必ず疑う」)。実害:
   *
   * - 保存すると storage worker の ack が遅れて届き、`REVISION_LIST_LOADED` /
   *   `ENTRY_RESTORED` が非同期に `renderView` を呼ぶ
   * - その瞬間「編集」のボタンが**別の node** になる。描いている絵は 1 ドットも変わらない
   *   (ボタンの名前は定数)
   * - binder は `root.contains(el)` を通らない target を黙って捨てるので、
   *   保存直後に押すと **無言の dead click**
   *
   * ⚠ **本文待ちのあいだも器を残す**。かつては `body === null` の枝で
   * `barSlot.textContent=''` していたので、ノートを選んだ直後は「編集」が
   * **DOM に存在しない**窓が空いていた(遅い機械 / 大きい本文ほど広い)。
   * いまは器を残して `disabled` にする ── **無言の操作拒否を作らない**ので、
   * 押せない理由は `title` に書く。
   *
   * 🔑 器を組み直すのは**形が変わるときだけ**(編集 / 再保存 / 無し の 3 形)。
   */
  /**
   * 🔴 **編集を抜けたら「ノートを編集する」へキーボードの位置を戻す**(#1163 依頼 361、推薦 A)。
   * 🔑 ここ 1 か所で受ける ── 保存 / やめるは、ボタン・ショートカット・確認の窓と入口が多い(どれを通っても描画はここを通る)。
   * ⚠ **位置がどこにも無いときだけ**(押したボタンや欄が描き直しで消え、`body` へ落ちたとき)── user が既に
   *   別の所(一覧・探す欄)へ移っていたら奪わない。
   */
  private restoreFocusAfterEdit(state: AppState, lid: string): void {
    const left = this.justLeftLid === lid;
    this.justLeftLid = null;
    if (!left || state.phase !== 'ready' || this.barButton === null) return;
    const now = document.activeElement;
    const lost = now === null || now === document.body || !now.isConnected;
    if (lost && this.barButton.isConnected && !this.barButton.disabled) this.barButton.focus({ preventScroll: true });
  }

  private renderBar(state: AppState, bodyReady: boolean, lid: string): void {
    this.paintBar(state, bodyReady, lid);
    // 🔑 形と中身が決まってから、置き場所を決める(#2177 段 0)── 焦点を戻す `restoreFocusAfterEdit` より前
    this.placeChrome();
  }

  /** 操作のバーの器の中身を空にする(日付ノートの操作は骨組みの持ち物なので残す)。 */
  private clearBarSlot(slot: HTMLElement): void {
    this.dropToolbar();
    for (const child of [...slot.children]) if (child !== this.dayNavEl) child.remove();
  }

  private paintBar(state: AppState, bodyReady: boolean, lid: string): void {
    /**
     * 🔴 **留めた枠には出さない**(#505 段②)。
     *
     * ⚠ 出すと「押した物と効く先が食い違う」── 留めた枠の帯の「編集」を押すと、
     * 直るのは**選んでいるノート**(主の枠のほう)である。#426 段② で
     * 本文の右クリックを行の一覧と分けたのと**同じ理由**である。
     */
    if (this.pinnedLid !== null) return;
    const slot = this.barSlot!;
    /**
     * 🔴 **system 領域のノートには出さない**(設計 doc §7、段②a)。
     *
     * ⚠ 「編集・追記・削除・改名・履歴の押し口は system のノートでは出さない」
     *   (§7)── ここが**唯一の抜け穴**だった。`entryMetas` に無いことは
     *   `appendModeOf` / `inspector.ts` を素通りで守るが、この帯だけは
     *   `state.phase` しか見ていなかったので、`MESSAGES_READ` で選んでいる間も
     *   「編集」が出て押せてしまう(START_EDIT 自体は `entryMetas` を見ない)。
     */
    if (isSystemMessageLid(lid)) {
      /**
       * 🔴 **メッセージ・処理の記録の帯**(台帳 #1852 束 L1。依頼 80-3 / 266)── 出すのは「書き出す」と(メッセージだけ)
       *   種類の絞りの 2 つで、編集の口ではない。器は形が変わるときだけ組み直す。
       */
      const messageShape: BarShape = lid === SYSTEM_JOB_LID ? 'jobs' : 'messages';
      if (this.barShape !== messageShape) {
        this.barShape = messageShape;
        this.barButton = null;
        this.barCopy = null;
        this.clearBarSlot(slot);
        slot.prepend(buildMessageBar(lid));
      }
      syncMessageBar(slot, messageKindFilter());
      return;
    }
    // error phase では「編集」を出さない ── START_EDIT は ready 限定なので、
    // 出したまま無言 no-op にしない(review B-1 原則: 無言の操作拒否を作らない)
    const shape: BarShape =
      state.phase === 'ready'
        ? 'edit'
        : state.phase === 'error' &&
            state.openBody &&
            state.openBody.baseline !== state.openBody.persisted &&
            !state.openBody.diskAhead
          ? 'retry'
          : 'none';
    if (shape !== this.barShape) {
      this.barShape = shape;
      this.barButton = null;
      this.barCopy = null;
      this.clearBarSlot(slot);
      if (shape !== 'none') {
        const bar = document.createElement('div');
        bar.setAttribute('data-pkc-field', 'detail-toolbar');
        // 🔑 閲覧画面の操作のバーの印(1 段・折り返さない。編集の面・メッセージのバーは同じ field だが別の並べ方)
        bar.setAttribute('data-pkc-bar', 'read');
        bar.setAttribute('role', 'toolbar');
        bar.setAttribute('aria-label', 'このノートの操作');
        /**
         * 🔴 **コピーの元になるボタン**(2026-08-08。user 裁定「markdown のテキストとしてのコピーと HTML 書式ありのコピーの両方」)。
         * 受け手は binder(`copy-note-md` / `copy-note-rich` / `copy-note-html` / `copy-selection-md`)。
         * 🔑 画面に出すのは「コピー」のメニューのボタン 1 つ(#2177 段 0)── 一覧は隠した元(`copy-more-source`)の**同じボタン**から
         *   読む(押せない状態・説明も元のもの。ショートカットキー・操作を探すも元のボタンを押す)。
         */
        const md = iconButton('copy-note-md', 'Markdown をコピー');
        md.title = '本文の原文(Markdown)をそのままコピーします';
        const rich = iconButton('copy-note-rich', '書式付きでコピー');
        rich.title = '見た目(HTML 書式)ごとコピーします。Word などに貼れます';
        const copyMenu = markIconOnly(iconButton('open-copy-menu', 'コピー'));
        copyMenu.setAttribute('aria-haspopup', 'menu');
        copyMenu.append(menuCaret());
        copyMenu.setAttribute('aria-label', 'コピーの仕方を選ぶ');
        const copySource = document.createElement('div');
        copySource.setAttribute('data-pkc-field', 'copy-more-source');
        // 🔴 ショートカットキー・操作を探すから隠した元を押したときの合図は、メニューのボタンに出す(`flashCopied` が読む)
        copySource.setAttribute('data-pkc-menu-from', 'open-copy-menu');
        copySource.hidden = true;
        if (shape === 'edit') {
          /**
           * 🔴 **閲覧画面の操作のバー**(#2177 段 0。標準書 §3 の 4 段の置き方)。
           *   Tier 1 = 「編集」(主の操作。1 つだけ)/ Tier 2 = 探す・コピー・表示(アイコン)/
           *   Tier 3 = 日付ノートの操作(アイコンの並び + 「その他」のメニューにも説明つきで並べる)/
           *   Tier 4 = 段組み・印刷レイアウト表示は「表示」のメニューの中。
           * 🔑 **書き出す / 履歴 / 削除はここに置かない**(右の情報ペインと「その他」のメニューが持つ)。
           * ⚠ アイコンだけのボタンも名前を器の中に残す(`iconButton` の第 2 引数。見た目だけ CSS が隠す)──
           *   読み上げ・`textContent` を読む検査はそのまま読める。`aria-label` と `title` は必ず付ける。
           */
          this.barButton = markPrimary(iconButton('start-edit', '編集'));
          this.barButton.setAttribute('aria-label', 'ノートを編集する');
          this.barButton.setAttribute(HINT_BASE, 'このノートを編集します');
          this.barButton.setAttribute(HINT_COMMAND, 'edit-entry');
          const sel = iconButton('copy-selection-md', '選択範囲をコピー');
          sel.title = '本文の中を選択すると押せます(選択した範囲を Markdown の原文でコピー)';
          sel.disabled = true;
          // 🔴 HTML ソース(A2。user 裁定 2026-11-22)── 書式付きと同じ掃除をした HTML を、字(`text/plain`)としてコピー
          const html = iconButton('copy-note-html', 'HTML ソースをコピー');
          html.title = '見た目どおりに描いて掃除した HTML を、ソースの字のままコピーします(ブログやメールの HTML 欄に貼れます)';
          this.barCopy = { md, rich, sel, html };
          copySource.append(md, rich, html, sel);
          copyMenu.title = 'コピー: Markdown・書式付き・HTML ソース・選択範囲から選びます';
          // 🔴 ノートの中だけを探す小さな欄(#1163 依頼 163)。⚠ `Ctrl+F` と同じ受け手(`find-in-note`)
          const find = markIconOnly(iconButton('find-in-note', 'ノート内を探す'));
          find.setAttribute('aria-label', 'ノート内を探す');
          find.setAttribute(HINT_BASE, 'ノート内を探す: このノートの本文の中だけを探す小さな欄を開きます');
          find.setAttribute(HINT_COMMAND, 'find-in-note');
          find.title = hintTitle(find.getAttribute(HINT_BASE)!, 'find-in-note', this.keymap);
          /**
           * 🔴 **「表示」のメニュー**(#2177 段 0。Tier 4)── 段組み(1〜4 段)と印刷レイアウト表示を、いまの選択の印つきで選ぶ。
           *   常設していた「段組みを切り替える」と「通常 | 印刷レイアウト」の 2 択はここへ入れた(受け手は同じ
           *   `set-read-columns` / `toggle-print-layout`。`Alt+C` と本文の右クリックの切り替えもそのまま)。
           */
          const view = markIconOnly(iconButton('open-view-menu', '表示'));
          view.setAttribute('aria-haspopup', 'menu');
          view.append(menuCaret());
          view.setAttribute('aria-label', '表示を切り替える');
          view.title = '表示: 本文の段組みと印刷レイアウト表示を切り替えます';
          /**
           * 🔴 **「その他」のメニュー**(#2177 段 0)── このノートにできること。日付ノートの操作もアイコンと説明つきで並ぶ
           *   (アイコンの並びと同じ受け手 ── 片道にしない)。⚠ スマホでは上部のバーの「その他」が同じ一覧を開く。
           */
          const more = markIconOnly(iconButton('open-note-menu', 'その他'));
          more.setAttribute('aria-haspopup', 'menu');
          more.setAttribute('aria-label', 'このノートのその他の操作を開く');
          more.title = 'その他: このノートにできること・操作を探す';
          /**
           * 🔴 **印刷レイアウト表示がオンの間だけ出る、解除できる小さな表示**(#2177 段 0)。常設の 2 択の代わり ──
           *   オンのときだけ状態が見え、押すと通常の表示へ戻る。出し入れは `paintPrintLayoutButton`(状態を当てる側の 1 か所)。
           */
          const chip = iconButton('toggle-print-layout', '印刷レイアウト', 'print-layout-chip');
          chip.setAttribute('data-pkc-field', PRINT_LAYOUT_CHIP_FIELD);
          chip.setAttribute(PRINT_LAYOUT_CHOICE_ATTR, 'off');
          chip.setAttribute('aria-label', '印刷レイアウト表示をやめる');
          const chipClose = iconSpan('close');
          chipClose.setAttribute('data-pkc-field', 'chip-close');
          chip.append(chipClose);
          paintPrintLayoutButton(chip, isPrintLayoutOn(document.documentElement));
          this.printChip = chip;
          bar.append(this.barButton, find, copyMenu, copySource, view, more, chip);
        } else {
          // 保存失敗からの復帰導線: baseline ≠ persisted =「disk に未達の commit が
          // ある」証拠(P3-5 の分離の回収点)。黙って死なせず再送を提示する
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.setAttribute('data-pkc-action', 'retry-persist');
          retry.textContent = 'ノートを保存し直す';
          this.barButton = retry;
          // 🔴 **保存できなかった本文を、外へ持ち出す道を残す**(#1087 D3)── 容量不足で保存し直しが
          //   通らない間も、開いている本文(未保存の commit 済み)をコピーできる。
          //   「コピー」のメニューは閲覧のバーと同じ形・同じ受け手(`copy-note-md` / `copy-note-rich`)。
          copySource.append(md, rich);
          copyMenu.title = 'コピー: Markdown・書式付きから選びます';
          bar.append(this.barButton, copyMenu, copySource);
        }
        this.toolbarEl = bar;
        this.chromeWidthWatch?.disconnect();
        this.chromeWidthWatch = null;
        if (this.pinnedLid === null && typeof ResizeObserver === 'function') {
          const watch = new ResizeObserver(() => this.fitChrome());
          watch.observe(this.region);
          watch.observe(bar);
          if (this.printChip !== null) watch.observe(this.printChip);
          this.chromeWidthWatch = watch;
        }
        slot.prepend(bar);
      }
      this.dockQuickToc();
    }
    // ⚠ 形が同じなら node は使い回し、**状態だけ**当てる
    if (this.barShape === 'edit' && this.barButton) {
      // 🔑 押せない間は理由を説明の末尾に足す(`setBlocked` が `disabled` と説明をそろえる。ショートカットキーの綴りはいまの割当)
      setBlocked(this.barButton, bodyReady ? null : '本文を読み込んでいます…', this.keymap);
    }
    if (this.barShape === 'edit' && this.barCopy) {
      this.barCopy.md.disabled = !bodyReady;
      this.barCopy.rich.disabled = !bodyReady;
      this.barCopy.html.disabled = !bodyReady;
      this.syncCopySelection();
    }
  }

  /**
   * 選択範囲コピーの活性(2026-08-08)。選択は state に無いので、
   * `selectionchange`(constructor で document に 1 本)とバーの描き直しの
   * 両方からここへ来る。⚠ **判定は `hasSourceSelection` の 1 本** ──
   * binder 側の `selectedMarkdown` と同じ端点の規則を使う(規則を 2 つ書かない)。
   */
  private syncCopySelection(): void {
    const btn = this.barCopy?.sel;
    if (!btn || !btn.isConnected) return;
    // ⚠ ここで `hasSourceSelection` を呼ばない(強制レイアウト)── 値は `selectionchange` が覚えている。
    //    ⚠ ただし覚えた選択が**いまの本文の中に残っているか**は見る(器が差し替わっても selectionchange は飛ばない)
    const usable =
      this.mode === 'view' &&
      this.lastBody !== null &&
      this.bodyHost !== null &&
      this.selectionUsable &&
      this.selectionAnchor !== null &&
      this.selectionAnchor.isConnected &&
      this.bodyHost.contains(this.selectionAnchor);
    if (btn.disabled !== !usable) btn.disabled = !usable;
  }

  /**
   * 外部画像の確認の帯(2026-08-06、user 裁定)。
   *
   * 出す条件は **「設定が『常に確認』」+「このノートはまだ答えていない」+
   * 「実際に止まっているものが 1 件以上」** の 3 つ。
   * ⚠ 3 つ目が要る ── 外部画像を 1 枚も持たないノートで帯を出すと、
   *   ほぼ全部のノートで出ることになり、user は中身を読まずに押すようになる。
   * ⚠ 本文の画像は DOM から数える(描いた結果が正)。箱の中は静的に読めないので
   *   **箱からの申告**を使う(`noteBlockedBox`)。
   */
  private renderExternalImageBar(lid: string, host: HTMLElement): void {
    const slot = this.noticeSlot;
    if (!slot) return;
    slot.textContent = '';
    /**
     * 🔴 **画像以外が止まったことは、同意と関係なく言う**(#528 段③)。
     *
     * ⚠ 外部の JavaScript / CSS / `fetch` は **同意で開けられない** ──
     *   だから「まだ答えていないか」(`unanswered`)で出し分けてはいけない。
     *   1 稿目はこの下の早期 return の後ろに置いてしまい、**一度「読み込まない」を
     *   押した user には二度と出なかった**。
     * 🔑 出すのは**理由と、動かしたいときの道**だけ ── 門は 1 つも開けない。
     */
    const kinds = this.blockedKinds.get(lid);
    if (kinds && kinds.size > 0) {
      const note = document.createElement('p');
      note.setAttribute('data-pkc-field', 'sandbox-blocked-note');
      note.textContent = sandboxBlockedNote([...kinds]);
      slot.append(note);
    }
    if (!this.externalImages.unanswered(lid)) return;
    const images = host.querySelectorAll(`[${EXTERNAL_IMAGE_ATTR}]`).length;
    const boxes = this.externalImages.blockedBoxCount(lid);
    if (images === 0 && boxes === 0) return;
    slot.append(buildExternalImageBar(images, boxes));
  }

  /**
   * 箱が「画像を止めた」と申告してきた ── 帯を出し直す。
   * ⚠ **描き直さない**(帯だけ組む)── 箱を作り直すと中身が一度消える。
   */
  noteBlockedBox(lid: string, blocked: number, kinds: readonly string[]): void {
    /**
     * ⚠ **画像 0 件でも来る**(#528 段③)── 外部の script だけ止まった箱は
     *   画像の申告を持たない。`noteBlockedBox` は「増えたか」で false を返すので、
     *   **種別のほうを先に畳む**(そこで return すると理由が出ない)。
     */
    let grew = false;
    for (const raw of kinds) {
      const k = sandboxBlockedKind(raw);
      if (k === null) continue;
      const set = this.blockedKinds.get(lid) ?? new Set<SandboxBlockedKind>();
      if (!set.has(k)) grew = true;
      set.add(k);
      this.blockedKinds.set(lid, set);
    }
    const imagesGrew = blocked > 0 && this.externalImages.noteBlockedBox(lid, blocked);
    if (!grew && !imagesGrew) return;
    if (this.mode !== 'view' || this.skeletonLid !== lid || !this.bodyHost) return;
    this.renderExternalImageBar(lid, this.bodyHost);
  }

  /**
   * 履歴のパネル。
   *
   * 🔴 **中身が同じなら触らない**(2026-08-07)。直す前は `renderView` が走るたび
   * 無条件に `slot.textContent = ''` していたので、**履歴を開いている最中に
   * 無関係な再描画が 1 回でも入ると「この版に戻す」が全部別の node になっていた**
   * ── そこは user がまさに押そうとしている場所である。
   * ⚠ `revisionPanel` は state が差し替わっても**参照が同じなら中身も同じ**
   * (`app-state.ts` は作り直すときだけ新しい object を置く)。
   */
  private renderPanel(state: AppState, lid: string): void {
    /**
     * 🔴 **留めた枠には出さない**(#505 段②)。
     *
     * ⚠ 出すと「押した物と効く先が食い違う」── 留めた枠の帯の「編集」を押すと、
     * 直るのは**選んでいるノート**(主の枠のほう)である。#426 段② で
     * 本文の右クリックを行の一覧と分けたのと**同じ理由**である。
     */
    if (this.pinnedLid !== null) return;
    const slot = this.panelSlot!;
    const shown =
      state.phase === 'ready' && state.revisionPanel && state.revisionPanel.lid === lid
        ? state.revisionPanel
        : null;
    /**
     * 🔴 **見ている版も指紋に入れる**(#398 段②)。
     *
     * ⚠ `revisionPanel` の参照だけを見ていると、**版を押しても画面が
     *   1 ドットも変わらない** ── 一覧の object は変わらないからである
     *   (「フォルダを移したのに前の居場所を出したまま」と同じ型)。
     */
    const preview =
      shown && state.revisionPreview?.lid === lid ? state.revisionPreview : null;
    // 🔑 PC のファイルと結びついたかどうかも指紋に入れる(履歴を開いている間に結びつくと、選択肢が古いまま)
    const linked = shown !== null && state.linkedFiles.has(lid);
    if (shown === this.shownPanel && preview === this.shownPreview && linked === this.shownLinked) return;
    this.shownPanel = shown;
    this.shownPreview = preview;
    this.shownLinked = linked;
    // 🔑 相手を選んだ直後は箱ごと作り直す ── 選んだ `<select>` へ焦点を返す(キーボードで続けて選べる)
    const refocus = slot.contains(document.activeElement) &&
      document.activeElement?.getAttribute('data-pkc-field') === 'revision-compare';
    slot.textContent = '';
    if (shown) {
      slot.append(
        renderHistoryPanel(
          shown.items,
          preview,
          state.openBody?.persisted ?? null,
          linked,
        ),
      );
      if (refocus) slot.querySelector<HTMLElement>('[data-pkc-field="revision-compare"]')?.focus();
    }
  }

  /** いま出している差分(#398 段②)。⚠ 指紋の一部(上の注記)。 */
  private shownPreview: AppState['revisionPreview'] = null;
  /** 「くらべる相手」に PC のファイルを出していたか(#1231 段①)。⚠ 指紋の一部。 */
  private shownLinked = false;

  private renderEditor(state: AppState): void {
    const open = state.openBody!;
    const wasView = this.mode === 'view';
    this.mode = 'editor';
    this.lastSelected = open.lid;
    this.lastBody = null;
    this.lastOpenBody = open.body;

    // ⚠ 編集へ入る前の位置を覚える ── 保存して戻ったときに先頭へ飛ばさない。
    //    🔴 段組みでは送りが横 ── `left` を落とすと、編集から戻ると先頭へ飛ぶ(#505)。
    //    同じ値を lid ごとの器にも入れる(#690 ①)── 編集に入ったまま別のノートへ
    //    移る窓(`parkedScroll` が捨てられる)でも、次に戻ったときに出せる
    if (this.skeletonLid !== null)
      this.parkedScroll = {
        lid: this.skeletonLid,
        ...this.rememberReadPosition(this.skeletonLid),
      };
    /**
     * 🔴 **読む面を捨てずに持ち越す**(#1467 段 5)。本文の器を残して他の子だけ外す。
     * ⚠ 持ち越せないとき・別のノートのときは今までどおり全部捨てる(`disposeLends()` が前の持ち越しも捨てる)。
     */
    if (this.held !== null && this.held.lid !== open.lid) this.disposeLends();
    if (this.holdReadingView(open.lid, wasView)) {
      this.disposeLends(true);
      for (const c of Array.from(this.region.childNodes)) if (c !== this.held!.host) c.remove();
    } else {
      this.disposeLends();
      this.region.textContent = '';
    }
    this.flushBandBars();
    this.dropSkeleton();
    // title は uncontrolled input(commit 時に binder が RENAME を先行 dispatch)
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    /**
     * 🔴 **読み上げから見て無名にしない**(2026-08-19 の全数監査)。
     * ⚠ `data-pkc-field` は**機械の名前**であって、読み上げには届かない ──
     *   `<textarea>` / `<input>` は `<label>` も無いので、直す前は
     *   編集の面が**全部「編集」とだけ読まれる**状態だった。
     */
    titleInput.setAttribute('data-pkc-field', 'editor-title');
    titleInput.setAttribute('aria-label', 'ノートの題名');
    titleInput.value = state.entryMetas.get(open.lid)?.title ?? '';
    // 🔑 編集を始めたときの題名(#1087)── 保存で改名するのは、この欄の字が変わったときだけ(binder の `renameFromEditorInput`)
    titleInput.setAttribute('data-pkc-title-base', titleInput.value);
    /**
     * 🔴 **題名で `Enter` = 本文へ**(#1221)。保存の近道(`Mod+Enter`)とは別 ──
     * 修飾キーが付いたら何もしない(`commit-edit` の鍵に譲る)。
     * ⚠ **変換中は取らない** ── IME の確定の `Enter` で本文へ飛ぶと、題名が確定しない。
     */
    this.enterBody = null;
    titleInput.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
      ev.preventDefault();
      this.enterBody?.();
    });
    this.region.append(titleInput);
    /**
     * 🔴 **作った直後だけ、題名へ焦点を当てて既定の題名を全選択する**(#1221)。
     *
     * ⚠ 印は `state.freshLid === open.lid`(`CREATE_ENTRY` が立て、保存 / 改名で消える)。
     *   **「編集」ボタンで入る既存ノートには当てない** ── 開いただけで題名が選ばれると、
     *   本文を直したいだけの user が題名を打ち消す。
     * ⚠ **触るだけの端末(`isTouchOnly`)では当てない** ── ソフトキーボードが画面の
     *   下半分を隠し、縦の単位(`100vh`)はそれを追わないので本文が見えなくなる。
     *   案内の字(下)だけ出して、押した所から始める。
     * ⚠ 当てるのは**組み終えた後**(下の `focusTitle`)── 先に当てると、後ろの
     *   `ta.focus()` が奪う。`?? null` は手組みの fixture(`freshLid` を持たない)への備え。
     */
    const isFreshOpen = (state.freshLid ?? null) === open.lid;
    /**
     * 🔴 **「今日」で作ったノートだけ、題名ではなく本文へ**(#1087 流れ 29)。題名は日付のまま。
     * ⚠ 札は作った直後(`isFreshOpen`)のときだけ引き取る ── 他の作り方は今までどおり題名へ。
     */
    const wantsBody = isFreshOpen && takeBodyFocus(open.lid);
    const focusTitle = isFreshOpen && !wantsBody && !isTouchOnly();
    const focusBody = wantsBody && !isTouchOnly();
    const settleTitle = (): void => {
      titleInput.focus();
      titleInput.select();
    };

    /**
     * 🔴 **編集の操作のバー**(#2177 段 1。標準書 `docs/development/ui-toolbar-menu-standard-2026-12.md` §3・§6)。
     *   Tier 1 = 「✓ 保存」(主・アイコン + 2 字。**どの幅でも字を落とさない** ── 打った字を残す出口なので、見て分かることを最優先)/
     *   Tier 2 = 「×」編集をやめる(ゴースト・アイコンだけ)・「全文を編集」(1 画面編集のときだけ。アイコンだけ)。
     * 🔑 置き場所は閲覧のバーと同じ規則(`placeEditBar`)── PC は題名の欄のすぐ下、タブレット・スマホは上部のバーの中
     *   (閲覧の「編集」と同じ場所に「保存」が来る)。字数の枠は書式の帯の右端(上部のバーには並べる幅が無い)。
     * ⚠ 未保存の字があるときに聞く等の安全の仕組みは受け手(`binder.ts` の `cancel-edit` / `commit-edit`)のまま ── ここは見た目だけ。
     */
    const bar = document.createElement('div');
    bar.setAttribute('data-pkc-field', 'detail-toolbar');
    bar.setAttribute('data-pkc-bar', 'edit');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '編集の操作');
    // ⚠ 字は綴りのまま書く(`iconButton(action, 字)` の全数検査 #716 が綴りで拾う)。= `COMMIT_EDIT_LABEL` / `CANCEL_EDIT_NAME`
    const commit = markPrimary(iconButton('commit-edit', '保存'));
    commit.setAttribute('aria-label', COMMIT_EDIT_NAME);
    // ⚠ 説明は追記欄の同じ出口と**同じ字**(#716)── 正本は `icons.ts` の 2 定数。ショートカットキーは割当から併記する
    commit.setAttribute(HINT_BASE, `${COMMIT_EDIT_LABEL}: ${COMMIT_EDIT_HINT}`);
    commit.setAttribute(HINT_COMMAND, 'commit-edit');
    commit.title = hintTitle(`${COMMIT_EDIT_LABEL}: ${COMMIT_EDIT_HINT}`, 'commit-edit', this.keymap);
    const cancel = markVariant(markIconOnly(iconButton('cancel-edit', '編集をやめる')), 'ghost');
    cancel.setAttribute('aria-label', CANCEL_EDIT_NAME);
    cancel.setAttribute(HINT_BASE, `${CANCEL_EDIT_NAME}: ${CANCEL_EDIT_HINT}`);
    cancel.setAttribute(HINT_COMMAND, 'cancel-edit');
    cancel.title = hintTitle(`${CANCEL_EDIT_NAME}: ${CANCEL_EDIT_HINT}`, 'cancel-edit', this.keymap);
    bar.append(commit, cancel);
    this.editBarEl = bar;
    this.region.append(bar);
    // 🔑 **書式パネル**(P8 段⑥)。編集欄のすぐ上 ── 押す物と効く先を離さない
    const formatBar = buildFormatBar();
    /**
     * 🔴 **選んだ範囲の文字数と行数の枠**(#1215)と**本文全体の字数**(#2001 段 4)。書式の帯の右端に**常設**
     *   (選んでいないときは空 ── 枠が出入りして帯が動かない)。書くのは `selection-stats.ts`。
     * ⚠ 置き場に「画面下の状態の行」(既定で隠れる)も「右の列」(選択では描き直されない)も使わない。
     */
    const stats = document.createElement('span');
    stats.setAttribute('data-pkc-field', SELECTION_STATS_FIELD);
    const total = document.createElement('span');
    total.setAttribute('data-pkc-field', TOTAL_CHARS_FIELD);
    formatBar.querySelector(`[data-pkc-field="${EDIT_STATS_FIELD}"]`)?.append(total, stats);
    this.region.append(formatBar);
    // 🔴 1 段に収める見張り(#2177 段 1)。⚠ 外すのは `disposeLends`
    this.unwatchFormatFit = watchFormatBarFit(formatBar);
    this.placeEditBar();
    // 🔴 1 行ずつ打つ編集のあいだ、本文全体に効く 2 つは灰色(台帳 #1852 I2 / 依頼 78-4)。⚠ 退避(`fallBack`)で全文の欄になったら戻す
    syncWholeNoteTools(formatBar, liveEditorEnabled());
    // 🔴 選んでいるあいだだけ、帯の 4 つの説明を「選んだ範囲を囲みます」にする(#950 ①)。
    //    ⚠ 外すのは `disposeLends`(編集を抜ける / 別のノートへ移るとき)
    this.unwatchWrapHint = watchWrapHint(this.region);
    this.unwatchSelectionStats = watchSelectionStats(this.region);

    /**
     * 🔑 **書きながら見える**(P8 段②)。3 列にしたので、中央を 2 分割すれば
     * プレビューは「新機能」ではなく**配置の片側**として入る。
     *
     * ⚠ 更新は state ではなく **textarea の `input`** で駆動する ── `render()` は
     * 編集中の同一 entry では早期 return する(カーソルと IME を壊さないため)ので、
     * state 経由では届かない。
     * ⚠ 1 打鍵ごとに描かない。**rAF で 1 フレームに畳む** ── 連打すると
     * markdown の描画が打鍵に追いつかず「もっさり」になる。
     */
    /**
     * 🔴 **ライブエディタ(行の入れ替え)**(2026-08-05。ライブエディタ S5。
     * 設計 doc `live-editor-design-2026-08.md`)。
     *
     * 🔴 **既定は 1 面(ライブ)**(#104 第 2 弾。user 裁定 2026-08-08
     * 「既定でONかつ設定で2ペイン編集はできるようにする」)── 画面は常に
     * 描画済み文書で、クリックした行だけが原文の入力欄になる。
     * 2 列(原文 | プレビュー)は設定 `pkc3.editor-mode` = 'split' で選ぶ。
     * ⚠ flag `editor.live` は設定へ昇格して退役(枠を 1 返した)。
     */
    /**
     * プレビューに渡す既定(2026-08-06)。
     * ⚠ **外部画像の許可は読む面と同じ値**(`allows(lid)`)── 編集中だけ
     *   開いたり閉じたりすると、書いている最中と保存後で見え方が食い違う。
     * ⚠ このノートの分だけ。編集セッション中は変わらない(設定変更は同意を捨てる)。
     */
    const previewOpts = {
      sourceLineAnchors: false,
      allowExternalImages: this.externalImages.allows(open.lid),
      /**
       * 🔴 **コンテナ id も読む面と同じ値**(Issue #100 段①)。渡さないと
       * 書いている最中だけ `pkc://<自分>/…` が押せない placeholder に見える ──
       * 保存した瞬間にリンクへ化ける(面ごとに違う見え方にしない)。
       */
      currentContainerId: selfContainerId(state),
      /**
       * 🔴 **編集中も、本文のチェックを押せる**(台帳 #1852 I2 / 依頼 78-1。推薦 B)。
       * ⚠ 受け手は binder ではなく**この下の 2 面**(`flipDraftTask`)── 押すと**画面の下書き**の `[ ]` が
       *   `[x]` に変わる(保存はいつもどおり「保存」)。押しても何も出ない灰色にしない。
       */
      interactiveTasks: true,
      /** 🔴 編集のプレビュー(v4.2 PR-9 ④)── 添付 HTML の追加権限が効かない旨を枠の上に書く(`fence-asset-hydrate.ts`)。 */
      editPreview: true,
    };
    /**
     * 🔴 **添付ノートは、設定の行を畳んで説明だけ編集させる**(#1220 穴②)。
     *
     * ⚠ **判定はここ 1 か所**で、1 面(ライブ)にも 2 列にも同じ値を渡す
     *   (片方だけ畳むと、畳んでいない側から設定を壊せる ── CLAUDE.md §7)。
     * ⚠ 畳むのは**添付だけ**(普通のノートの情報の塊は今までどおり出る)。
     */
    const isAttachment = state.entryMetas.get(open.lid)?.archetype === 'attachment';
    const folded = isAttachment ? foldAttachmentHead(open.body) : null;
    if (liveEditorEnabled()) {
      this.renderLiveEditor(open.body, previewOpts, state.editOpenAt, folded, isAttachment);
      if (focusTitle) settleTitle();
      else if (focusBody) (this.enterBody as (() => void) | null)?.(); // ⚠ renderLiveEditor が名乗る(TS は代入を追えない)
      return;
    }
    const split = document.createElement('div');
    split.setAttribute('data-pkc-region', 'editor-split');
    const ta = document.createElement('textarea');
    ta.setAttribute('data-pkc-field', 'editor-body');
    ta.setAttribute('aria-label', '本文(原文)');
    /**
     * 🔴 **畳んだ設定の行は、欄の属性に持たせる**(#1220)。出すのは説明だけ。
     * ⚠ 書き戻す側(`binder.ts` の `input`)が `HIDDEN_HEAD_ATTR` を読んで、
     *   **畳んだ行を 1 byte も変えずに前へ戻す**。
     */
    ta.value = folded === null ? open.body : folded.rest;
    if (folded !== null) ta.setAttribute(HIDDEN_HEAD_ATTR, folded.head);
    /** 欄の字を**原文(設定の行込み)へ戻した**もの ── プレビューの材料は常にこちら。 */
    let foldedNow = folded;
    const fullText = (): string =>
      foldedNow === null ? ta.value : joinHiddenHead(foldedNow.head, ta.value);
    // 🔴 空のとき薄い字で書き始めを案内する(#1221)。書けば消えるのは placeholder の仕様
    ta.placeholder = emptyBodyHint();
    this.enterBody = () => {
      ta.focus();
      // ⚠ 本文の**先頭**から(題名の次に読む場所。既存の本文を押しのけない)
      ta.setSelectionRange(0, 0);
    };
    const preview = document.createElement('div');
    preview.setAttribute('data-pkc-region', 'editor-preview');
    preview.className = 'pkc-md-rendered';
    // 🔑 読む面と**同じ読み幅**にする(2026-08-08 の紙面フォーマット)。
    //    ⚠ 印が無いと、同じ文書が「読む面は 42rem・書いている間は全幅」になり、
    //    書いている最中と保存後で行の折り返しが変わる
    preview.setAttribute('data-pkc-prose', '');
    split.append(ta, preview);
    if (folded !== null) this.region.append(foldNote());
    this.region.append(split);
    /**
     * 🔴 **右の表示を、左のスクロールの割合に合わせて送る**(#1163 依頼 249、案 A)。
     * ⚠ 外す手は持たない ── 欄ごと捨てるので listener も一緒に消える(`followScroll` は `isConnected` を見る)。
     */
    followScroll(ta, preview);
    /**
     * 🔴 **2 ペインでも「ここから」を守る**(#596 C)。
     *
     * ⚠ 直す前は `editOpenAt` を読むのが **1 列編集の描画だけ**で、ここは
     *   **1 度も読んでいなかった** ── 300 行のノートの真ん中の見出しを
     *   右クリックして「ここから編集する」を押しても、開くのは**原文の先頭**だった。
     *   ⚠ `Ctrl`+クリックにも前から在った穴である。
     * 🔑 **画面に出ている字は契約** ──「ここから」と書いてある以上、守る。
     *
     * ⚠ **座標の基準が違う**(#596 B で踏んだのと同じ罠):`editOpenAt` は
     *   **frontmatter を剥がした側**の行だが、`ta.value` は**剥がしていない本文**である。
     *   ずらさないと、frontmatter を持つノートで**その行数だけ手前**が開く。
     */
    if (state.editOpenAt !== null)
      this.openSplitAt(ta, open.body, state.editOpenAt, folded === null ? undefined : 0);

    /**
     * 🔑 **描くのはワーカー**(P8 段⑨。user 指示 2026-08-03「基本的に重い処理は
     * ワーカーにしてください」)── markdown の tokenize / render は 1 打鍵ごとに
     * 走る、いちばん定常に効く仕事である。`follower` が
     * 「飛ばすのは 1 件、その間の変更は最後の 1 つに畳む」を持つ。
     * ⚠ HTML の parse(`innerHTML`)はメインに残る ── そこは DOM なので動かせない。
     */
    let shown: BlockView = EMPTY_VIEW;
    /** 図の面倒は**塊ごと**に持つ ── 全体に掛け直すと、生きている `<img>` の
     *  ObjectURL を revoke してしまい、触っていない図が消える。
     *  ⚠ 差し替えで外れた器を持つ塊は `prune()` で畳む(段⑰) */
    const scopes: MermaidScope[] = [];
    const follow = this.markdown.follower(
      (html) => {
        // ⚠ 外された後に描かない(編集を抜けた瞬間の結果で無駄な仕事をしない)
        if (!preview.isConnected) return;
        const applied = applyBlocks(preview, html, shown);
        shown = applied.view;
        // 🔴 描き直しで右の高さが変わったら、左の割合へ合わせ直す(#1163 依頼 249 の着地前レビュー ⚠6)。
        //    ⚠ 右を自分で送って読んでいる間は動かさない(打つたびに引き戻さない ── `refollowScroll`)
        refollowScroll(ta, preview);
        requestInspectorTocSpy();
        /**
         * 🔴 **プレビューにも文書 globals を当てる**(2026-08-06)。
         * 直す前は `applyDocumentGlobals` の呼び出しが読む面の 1 か所だけで、
         * ここと live editor には `dir` も `data-pkc-doc-align` も付かなかった ──
         * `align: right` / `writing: vertical` / `direction: rtl` を書いた文書で
         * **編集中と保存後の見え方が食い違う**(書いている最中は効いていない)。
         * ⚠ 材料は **`ta.value`(frontmatter 込み)** ── 描くのに渡しているのは
         *   frontmatter を剥がした側なので、そちらからでは globals が見えない。
         */
        applyDocumentGlobals(preview, extractDocumentGlobals(fullText()));
        // 🔑 **新しく入った所だけ**図を面倒みる(触っていない図はそのまま)
        if (applied.inserted.length > 0) {
          // 🔴 **添付の画像もここで差す**(#250 で判明)。⚠ 読む面(`paint`)には
          //    在るのに、**編集中の 2 面と 1 面には無かった** ── 本文に
          //    `![…](asset:…)` を書いても、書いている間は **src の無い `<img>`**
          //    (= 何も出ない枠)のままだった。貼付を足して初めて表に出た症状だが、
          //    原因は貼付ではない ── CLAUDE.md §7「片側を直したら反対側を疑う」。
          void this.hydrateAssetRefs(applied.inserted, this.hydrateToken, previewOpts);
          scopes.push(...hydrateFigures(applied.inserted, undefined, this.editFigureOpts(fullText)));
        }
        // 🔴 **積もらせない**(P8 段⑰。レビュー H-5)── 静穏 tick ごとに塊が
        //    増え、画面に無い PNG の URL と観測器が編集中ずっと生きていた
        //    (実測: 5 tick で createObjectURL 5 / revokeObjectURL 0)
        // ⚠ `inserted.length > 0` の**外**で呼ぶ(段㉗)── 図を削る編集では
        //    inserted が空になり、消えた図の URL が返らないまま残る
        pruneScopes(scopes);
        // 🔴 消えた `<img>` のぶんを返す(#250 ── 読む面と同じ規律)
        this.pruneLends();
        /**
         * 🔴 **本文に埋め込んだ SQL の答え**(#1223。2 列の下見も描く)。
         * ⚠ 鍵は**編集に入った時点の保存済みの本文**(`open.body`)── 打っている最中の字では
         *   ない。引く相手は保存済みのノートなので、打鍵では答えの元が動かない
         *   (SQL の字が変われば別の問い合わせとして引く。保存して抜ければ読む面が引き直す)。
         */
        // 🔴 答えに「保存したときの結果」を添える(#1254 §1)── 下見は保存済みの本文で引くので、
        //   打っている最中の SQL の答えではない(読む面は保存済みそのものなので添えない)
        this.sqlEmbeds.sync(preview, open.body, true);
        refreshDataflowCharts(preview);
      },
      (e) => {
        // 🔴 **白紙にしない**。理由を出して原文だけは読めるようにする
        if (!preview.isConnected) return;
        preview.textContent = `プレビューを描けませんでした: ${String(e).slice(0, 120)}`;
      },
    );
    /**
     * ⚠ **ここは `parseFrontmatter` のままでよい**(2026-08-28 に読む面を
     *   `bodyBelowFrontmatter` へ揃えたとき、対称の反対側として検めた)。
     *   2 ペインのプレビューの刻印は**送りの同期**にしか使われず、原文へ書き戻す
     *   側(`taskLineOffset` / `editOpenAt` / 追記の入り先)は 1 つも通らない
     *   ── だから基準がずれても書き換わる行は無い。
     * 🔑 揃えるなら**送りの同期の写像ごと**直す必要があるので、ここでは触らない
     *   (直す理由が出たら、そのときに 1 本の切り方へ寄せる)。
     */
    // 編集に入った直後は待たせない(**その場で 1 回**)
    follow.push(parseFrontmatter(fullText()).body, withVars(previewOpts, fullText()));
    follow.flush();
    /**
     * 🔴 **外から来た本文を欄へ映す**(#1579)。畳んだ設定の行は**畳み直す**
     * (置換の検索語が設定の行に当たっても、欄と属性が食い違わない)。
     * 🔴 **書くのは変わった範囲だけを `insertText`(= `execCommand`)で**(binder の `writeBack` と同じ口)。
     *   `ta.value =` はブラウザの取り消し履歴(Ctrl+Z)を捨てるので、「すべて置換」の後に
     *   Ctrl+Z を押しても戻らなかった。⚠ `insertText` は `input` を撃つ ── その `input` で
     *   binder が同じ本文を state へ返す(すでに同じ字なので変わらない。`Dispatcher` は
     *   処理中の dispatch を待ち行列に積むので、render の中から撃っても入れ子にならない)。
     * ⚠ `execCommand` は焦点の在る欄にしか効かないので、欄へ焦点を入れる(`writeBack` と同じ)。
     */
    this.syncBody = (text) => {
      if (text === fullText()) return;
      foldedNow = isAttachment ? foldAttachmentHead(text) : null;
      if (foldedNow === null) ta.removeAttribute(HIDDEN_HEAD_ATTR);
      else ta.setAttribute(HIDDEN_HEAD_ATTR, foldedNow.head);
      /**
       * 🔴 **ページ設定の選択欄から来た書き換えは、焦点をその欄へ返す**(v4.0 Phase 1 / PR-04 の着地前レビュー)。
       * ⚠ `insertText` のために欄へ焦点を入れると、「ページ設定 ▾」のポップオーバー / 情報ペインの選択欄を操作した瞬間に
       *   焦点が本文の欄へ奪われ、キーボードで続けて選べず、ポップオーバーの `Esc` も効かなくなる。
       *   返すのはページ設定の部品だけ(「すべて置換」などの従来の焦点の動きは変えない)。
       */
      const back = ta.ownerDocument.activeElement;
      ta.focus();
      replaceChanged(ta, foldedNow === null ? text : foldedNow.rest);
      if (
        back instanceof HTMLElement &&
        back !== ta &&
        back.isConnected &&
        back.closest('[data-pkc-region="page-setup-panel"], [data-pkc-field="inspector-page-layout"]') !== null
      )
        back.focus();
      follow.push(parseFrontmatter(text).body, withVars(previewOpts, text));
      follow.flush();
    };
    /**
     * 🔴 **2 列の編集でも、下見のチェックを押すと、左の欄の `[ ]` が `[x]` に変わる**(台帳 #1852 I2 / 依頼 78-1)。
     * ⚠ 書くのは `replaceChanged`(= `insertText`)── 欄の Ctrl+Z で戻せる。保存はいつもどおり「保存」。
     * ⚠ 下見は frontmatter を外した側の行番号。欄(`ta.value`)との差は**行数の差**で戻す
     *   (添付ノートの畳んだ設定の行は欄に出ていないので、その分は差に入らない)。
     */
    preview.addEventListener(
      'click',
      (ev) => {
        const line = clickedDraftTaskLine(ev, preview);
        if (line === null) return;
        ev.stopPropagation();
        ev.preventDefault();
        const full = fullText();
        const shift = ta.value.split('\n').length - parseFrontmatter(full).body.split('\n').length;
        const next = flipTaskInDraft(ta.value, line + shift);
        if (next === null) return;
        ta.focus();
        replaceChanged(ta, next);
      },
      true,
    );
    ta.addEventListener('input', () => {
      // ⚠ rAF で畳まない ── 畳み込みは follower(静穏 + 上限)が持つ。
      //    2 か所で畳むと、どちらが効いているか分からなくなる
      follow.push(parseFrontmatter(fullText()).body, withVars(previewOpts, fullText()));
    });
    // ⚠ 編集を抜けるときに予約と図を畳む(detached なノードへ描かない)
    this.cancelPreview = () => {
      follow.dispose();
      for (const sc of scopes.splice(0)) sc.dispose();
    };
    if (focusTitle) settleTitle();
    else if (focusBody) this.enterBody?.();
    else ta.focus();
  }

  /**
   * 🔴 **1 面のライブエディタ**(S5)。
   *
   * - 画面は**常に描画済み文書**。クリックした所を含む最小の刻印要素だけが
   *   原文の入力欄になる(`RowSwap`)
   * - **打鍵ではレンダリングを 1 回も起こさない**。確定(その行から出た瞬間)に
   *   1 回だけ描いて、その塊にパッチを当てる
   * - 描くのは**ワーカー**(不可侵指示)。行の対応表も一緒に受ける
   *
   * ⚠ 原文の正本は `AppState.openBody.body`。ここが持つのは「窓」で、
   * 継ぎ足した本文は `onBodyChange` で外へ返す(dispatch はしない ── 層規約)。
   */
  /**
   * 原文の欄を、押した行から開く(#596 C)。
   *
   * ⚠ **焦点は当てない** ── ここは描画の途中で、焦点の持ち主は別に決まっている
   *   (当てると、編集に入った直後の `Escape` の行き先が変わる)。
   *   🔑 caret を置いて**送る**だけにする ── user が欄を押した瞬間からそこに居る。
   * ⚠ 折り返しのぶんは見積もれないので、**1/3 上**に置いて画面の中に残す
   *   ({@link scrollTopForLine} の注記)。
   */
  private openSplitAt(
    ta: HTMLTextAreaElement,
    body: string,
    at: number,
    /** 欄に出ている frontmatter の行数。⚠ 添付は**畳んで欄に出さない**ので 0 を渡す(#1220)。 */
    fmLines: number = frontmatterLineCount(body),
  ): void {
    // ⚠ frontmatter のぶんを足して、`ta.value` と同じ基準へ揃える
    const line = at + fmLines;
    const off = lineStartOffset(ta.value, line);
    // ⚠ 範囲外は `setSelectionRange` が丸める(組み直しで短くなっていても落ちない)
    ta.setSelectionRange(off, off);
    const lh = Number.parseFloat(
      ta.ownerDocument.defaultView?.getComputedStyle(ta).lineHeight ?? '',
    );
    ta.scrollTop = scrollTopForLine(
      line,
      // ⚠ `normal` は数にならない ── 既定を渡す(本文の行送りに近い値)
      Number.isFinite(lh) && lh > 0 ? lh : 20,
      ta.clientHeight,
    );
  }

  private renderLiveEditor(
    initialBody: string,
    /** ⚠ 読む面と同じ値を渡す(`renderEditor` が 1 か所で決める)。 */
    previewOpts: {
      sourceLineAnchors: boolean;
      allowExternalImages: boolean;
      currentContainerId: string;
      interactiveTasks: boolean;
      editPreview?: boolean;
    },
    /**
     * 🔴 **入った瞬間に開く行**(#395 段③)。`null` = どこも開かない(既定)。
     * ⚠ 座標は frontmatter を外した側(`RowSwap` と同じ基準)。
     */
    openAt: number | null,
    /**
     * 🔴 **畳んだ設定の行**(#1220 穴②)。`null` = 畳まない(普通のノート)。
     * ⚠ 畳むときは、情報の札の**編集口を出さない**(札から設定の行を壊せてしまう)。
     */
    folded: AttachmentFold | null = null,
    /** 添付ノートか。⚠ 外から本文が来たとき畳み直す判定(2 列と同じ規則)。 */
    isAttachment: boolean = folded !== null,
  ): void {
    const pane = document.createElement('div');
    pane.setAttribute('data-pkc-region', 'editor-live');
    pane.className = 'pkc-md-rendered';
    // 🔑 読む面と**同じ読み幅**(2026-08-08 の紙面フォーマット)。
    // ⚠ 生になった行(`[data-pkc-row-slot]`)は**一律には入らない** ── 置き換えた
    //    塊が散文だったときだけ `row-swap.ts` が印を付ける(表・コード・図を押した
    //    編集欄まで散文の幅に縮めないため)。
    pane.setAttribute('data-pkc-prose', '');
    // 🔴 長大なノートだけ、画面の外の塊の配置を飛ばす印(#1467)。⚠ 塊を入れる**前**に付ける(最初の配置から効かせる)
    syncLongNote(pane, initialBody);
    /**
     * 🔴 **本文が空のとき、薄い字で書き始めを案内する**(#1221)。
     *
     * ⚠ 字は**属性で持ち、出すのは CSS**(`:empty::before`)── 要素を子に足すと
     *   `applyBlocks` の「ノードの数が合っているか」(`intact`)が崩れ、塊を全部
     *   作り直す。`:empty` は**子が 1 つも無い**ときだけ真なので、本文が在る間と
     *   行の欄(`RowSwap` の器)を開いている間は**自然に消える**(こちらから消さない)。
     * ⚠ 押せば開くのは既存の「本文の下の余白を押す」(`RowSwap.handleClick`)── 同じ口。
     */
    pane.setAttribute('data-pkc-empty-hint', emptyBodyHint());
    /** お知らせの行。⚠ **参照で持つ**(querySelector で探すと、退避で作り直した
     *  ときに別のものを掴む ── 実際にそう外した)。 */
    const note = document.createElement('p');
    note.setAttribute('data-pkc-field', 'row-note');
    /**
     * 🔴 **全文編集の可視の導線**(2026-08-08。user 裁定「一旦全てプレーン
     * テキストにして編集」)。機構は S6 の `Ctrl+A` と**同じ口**(`activateAll`)──
     * キーを知らない人にもマウスだけで届くようにする(業務画面の作法)。
     * ⚠ binder を通さず直接配線する ── この面の中の口(`RowSwap`)を呼ぶだけで、
     * dispatch する action が無い。
     */
    const tools = document.createElement('div');
    tools.setAttribute('data-pkc-field', 'live-tools');
    /**
     * 🔴 **アイコンだけのボタン**(#2177 段 1。標準書 §3 の Tier 2)── 名前は器の中の字と `aria-label`、説明は `title`。
     * ⚠ `data-pkc-action` は持たない(この面の中の口を直に呼ぶ ── 上の注記)。印は `data-pkc-field="edit-all"` のまま。
     */
    const editAll = markIconOnly(document.createElement('button'));
    editAll.type = 'button';
    editAll.setAttribute('data-pkc-field', 'edit-all');
    editAll.setAttribute('aria-label', EDIT_ALL_LABEL);
    const editAllText = document.createElement('span');
    editAllText.setAttribute('data-pkc-field', 'label');
    editAllText.textContent = EDIT_ALL_LABEL;
    editAll.append(iconSpan('edit-all'), editAllText);
    editAll.setAttribute(HINT_BASE, EDIT_ALL_HINT);
    editAll.setAttribute(HINT_COMMAND, 'edit-all');
    editAll.title = hintTitle(EDIT_ALL_HINT, 'edit-all');
    /**
     * 🔴 **「全文を編集」は編集の操作のバー(「編集をやめる」の隣)に置く**(縦の場所を空ける。リッチ編集の改善)。
     * ⚠ バーが無い経路(退避など)だけ、従来どおり別の 1 段に置く。
     * ⚠ バーは上部のバーの中に居ることがある(タブレット・スマホ)── 器(`region`)から探さず、参照で持つ
     */
    const toolbar = this.editBarEl;
    if (toolbar !== null) {
      toolbar.append(editAll);
    } else {
      tools.append(editAll);
    }
    /**
     * 🔴 **文書の情報(frontmatter)は「札」として上に出す**(#284)。
     *
     * ⚠ 直す前は**生の本文をそのまま描いていた**ので、`---` が水平線、
     *   中の `tags: [...]` が**見出し**として画面に出ていた ── user から見れば
     *   「消してよさそうな謎の行」であり、実際その場で消せた。閉じの `---` が
     *   1 行消えるだけで `parseFrontmatter` が `{}` を返し、**警告 0 件で
     *   タグが全部消える**(#284 の実測)。
     * 🔑 直し方は「隠す」ではなく **名札を付けて、編集の入口を分ける**
     *   ── 記法は減らさない(CLAUDE.md 不可侵「記法を減らすことは
     *   user の動線を減らすこと」)。本文側からは触れないので**事故で消えない**。
     */
    const fmCard = document.createElement('div');
    fmCard.setAttribute('data-pkc-region', 'live-frontmatter');
    this.region.append(...(tools.childElementCount > 0 ? [tools] : []), fmCard, pane, note);
    /**
     * 🔴 **最初の描き直しが届くまで、持ち越した読む面を見せておく**(#2138 ④「編集直後に本文ペインが真っ白になることがある」)。
     * ⚠ 編集の面の塊は**ワーカーが描く**。ワーカーは休んでいると畳まれる(`MARKDOWN_WORKER_IDLE_MS`)ので、しばらく触らずに
     *   「ノートを編集する」を押すと、起こし直す間**面が空のまま**だった(実ブラウザで 0 塊が約 60〜110 ms。遅い機械・長いノートほど長い)。
     * 🔑 同じ本文を既に描いてある読む面(`held`)を、押せない(`inert`)まま編集の面の位置に出し、面は描き直しの着弾で入れ替える。
     *   中身が同じときだけ(下書きの復元などで本文が違えば出さない)。添付は畳んだ行の扱いが違うので出さない。
     */
    const peekHeld: HeldView | null =
      folded === null && this.held !== null && this.held.host.isConnected && this.held.body === bodyBelowFrontmatter(initialBody)
        ? this.held
        : null;
    if (peekHeld !== null) {
      const host = peekHeld.host;
      if (peekHeld.style === null) host.removeAttribute('style');
      else host.setAttribute('style', peekHeld.style);
      host.inert = true;
      pane.before(host);
      pane.style.display = 'none';
    }
    let peeking = peekHeld !== null;
    /** 見せていた読む面を控えに戻し、編集の面を出す(1 度だけ)。 */
    const endPeek = (): void => {
      if (!peeking) return;
      peeking = false;
      pane.style.removeProperty('display');
      const h = peekHeld!;
      h.host.inert = false;
      // ⚠ 既に読む面へ戻した(保存・やめる)・捨てた控えには触らない
      if (this.held === h && h.host.getAttribute(HELD_ATTR) !== null) h.host.setAttribute('style', withHeldStyle(h.style));
    };

    let body = initialBody;
    /**
     * 🔴 **描く本文と原文の行番号のずれ**(= frontmatter の行数)。
     * ⚠ 行ごとの編集はこの値だけ足して原文へ書き戻す ── **1 行の取り違えが
     *   「別の行が消える」**になるので、数え方は `frontmatterLineCount` 1 か所。
     */
    let fmLines = frontmatterLineCount(body);
    /** 画面に描く側(= 情報を外した本文)。⚠ 切り方も 1 か所に寄せる。 */
    const docOf = (src: string, n: number): string =>
      n === 0 ? src : src.split('\n').slice(n).join('\n');
    const scopes: MermaidScope[] = [];
    /** 塊を跨ぐ取り消しの履歴(S8)。⚠ 行の配列なので 1 件は小さい。 */
    let journal = EMPTY_JOURNAL;

    /** 情報の札を編集中か。⚠ 描き直しで入力欄を消さないための 1 つの旗。 */
    let fmEditing = false;
    /**
     * 🔴 **情報の札を描く**(#284)。frontmatter が無ければ**何も出さない**
     * (空の枠を置くと、書いていない人の画面に意味の無い箱が出る)。
     *
     * ⚠ **打っている最中は描き直さない** ── 札の入力欄は本文の描き直しと
     *   同じ経路で消えるので、旗が無いと 1 文字ごとに入力が飛ぶ。
     */
    const renderFmCard = (): void => {
      if (fmEditing) return;
      fmCard.textContent = '';
      /**
       * 🔴 **畳んだ添付は、札を出さず 1 行だけ言う**(#1220)。要約も編集の口も置かない ──
       * 札の「情報を編集」は設定の行を**原文のまま**開くので、そこが穴になる。
       */
      if (folded !== null) {
        fmCard.setAttribute('data-pkc-has-frontmatter', '');
        fmCard.append(foldNote());
        return;
      }
      /**
       * 🔴 **読めていないときは、札が「読めている」顔をしない**(#284 / #318、
       * 着地前レビュー G)。
       *
       * ⚠ 判定を `fmLines === 0` だけにしていたので、**二重 fence のノート**では
       *   `fmLines > 0` になり、札は 1 本目だけを出して「この文書の情報 status: done」
       *   と自信満々に言っていた ── **同じノートで、右の情報ペインは
       *   「読めていません」**と言う。同じ問いに 2 つの答えが在る状態だった(§7)。
       * 🔑 判定は `frontmatterProblem` 1 本へ寄せる。⚠ `fmLines === 0` でも
       *   理由が在るなら**札を出す**(そこが直せる場所なので、黙るほうが害が大きい)。
       */
      const problem = frontmatterProblem(body);
      /**
       * 🔴 **`unreadable` だけが要約を止める**(2 巡目レビュー A-2)。
       * ⚠ 1 稿目は `trailing`(1 組目は完全に読める)でも要約と編集の口を消して
       *   いたので、**健全なノートから唯一の編集導線が消えて**いた。
       */
      const unreadable = problem !== null && problem.kind === 'unreadable';
      if (fmLines === 0 && problem === null) {
        fmCard.removeAttribute('data-pkc-has-frontmatter');
        return;
      }
      fmCard.setAttribute('data-pkc-has-frontmatter', '');
      const label = document.createElement('span');
      label.setAttribute('data-pkc-field', 'fm-label');
      label.textContent = unreadable ? '文書の情報が読めていません' : 'この文書の情報';
      const why = document.createElement('span');
      why.setAttribute('data-pkc-field', 'fm-problem');
      if (problem !== null) why.textContent = problem.detail;
      /**
       * ⚠ **早期 return は `unreadable` のときだけ**(2 巡目レビュー A-2)──
       *   `trailing` は 1 組目が完全に読めるので、**要約も編集の口もそのまま出す**。
       *   1 稿目はここで種別を見ずに返していたので、健全なノートから
       *   唯一の編集導線が消えていた。
       */
      if (unreadable) {
        fmCard.append(label, why);
        /**
         * 🔴 **読めなくても、触れる所は残す**(2 巡目レビュー A-5)。
         *
         * ⚠ 1 稿目は理由を出したら必ず `return` していたので、**cap を超えた
         *   frontmatter は 1 面編集から手が届かなくなっていた** ── `fmLines > 0`
         *   なので `docOf` が本文から隠すのに、`情報を編集` も出ない。逃げ道は
         *   「設定で 2 ペインへ切り替える」だけだった。
         * 🔑 **読めない原文こそ、そこで直させたい場所**である ── 「読めない情報を
         *   編集させない」は、**触れなくすることと引き換えにする理由になっていない**
         *   (CLAUDE.md 不可侵「記法を減らすことは動線を減らすこと」と同じ向き)。
         * ⚠ `fmLines === 0` のときは出さない ── 切り出す行が無いので編集器が空になる。
         *   その形では**壊れた行が本文にそのまま見えている**(`docOf` が隠さない)ので、
         *   本文側で直せる = 動線は失われていない。
         */
        if (fmLines > 0) fmCard.append(fmEditButton());
        return;
      }
      const summary = document.createElement('span');
      summary.setAttribute('data-pkc-field', 'fm-summary');
      const meta = parseFrontmatter(body).meta;
      const keys = Object.keys(meta);
      /**
       * ⚠ **中身を出す**(名前だけにしない)── 「情報がある」とだけ出しても、
       *   何が入っているか分からなければ user は開いて確かめるしかない。
       */
      summary.textContent =
        keys.length === 0
          ? '(空)'
          : keys
              .map((k) => `${k}: ${Array.isArray(meta[k]) ? (meta[k] as unknown[]).join(', ') : String(meta[k])}`)
              .join(' / ');
      // ⚠ `trailing` のときは、読めている要約の**後ろに**理由を添える
      if (problem === null) fmCard.append(label, summary, fmEditButton());
      else fmCard.append(label, summary, fmEditButton(), why);
    };

    /**
     * 情報を編集する口。⚠ **1 か所で作る** ── 読める札と、読めないが触れる札
     * (`fmLines > 0`)の両方が使うので、2 つ作ると片方だけ直る(§7)。
     */
    const fmEditButton = (): HTMLButtonElement => {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.setAttribute('data-pkc-field', 'fm-edit');
      edit.textContent = '情報を編集';
      edit.title = 'タグなど、この文書に付いている情報を編集します';
      edit.addEventListener('click', () => openFmEditor());
      return edit;
    };

    /**
     * 🔴 **情報を編集する口**(#284)。⚠ 本文側から触れなくした代わりに、
     * **ここから必ず触れる**ようにする ── 触れなくしただけなら、それは
     * 動線を 1 つ減らしたことになる(CLAUDE.md 不可侵)。
     */
    const openFmEditor = (): void => {
      fmEditing = true;
      fmCard.textContent = '';
      const ta = document.createElement('textarea');
      ta.setAttribute('data-pkc-field', 'fm-source');
      ta.setAttribute('aria-label', 'この文書の情報(原文)');
      ta.value = body.split('\n').slice(0, fmLines).join('\n');
      const ok = document.createElement('button');
      ok.type = 'button';
      ok.setAttribute('data-pkc-field', 'fm-commit');
      ok.textContent = '情報を保存する';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.setAttribute('data-pkc-field', 'fm-cancel');
      cancel.textContent = '情報の編集をやめる';
      const close = (): void => {
        fmEditing = false;
        renderFmCard();
      };
      cancel.addEventListener('click', close);
      ok.addEventListener('click', () => {
        const before = fmLines;
        const next = spliceLines(body, 0, before - 1, ta.value);
        fmEditing = false;
        journal = record(journal, stepFor(body, 0, before - 1, ta.value));
        setBody(next);
        /**
         * 🔴 **読めなくなったら、そう言う**(#284 の本題)。⚠ 本文は 1 文字も
         *   失われていない(原文に残っている)が、**情報としては読めていない** ──
         *   ここで黙ると、タグが消えたことに user は気づけない。
         */
        /**
         * ⚠ **判定は `frontmatterProblem` 1 本**(着地前レビュー G)── 1 稿目は
         *   `frontmatterLineCount === 0` で見ていたので、**二重 fence にしてしまった
         *   ときや cap を超えたとき**に「更新しました」と言っていた。
         */
        const why = frontmatterProblem(body);
        /**
         * ⚠ **「読めなくなりました」と言ってよいのは `unreadable` だけ**(#641 ①)。
         *   1 稿目は `!== 'trailing'` と書いていたので、種別を 1 つ足した瞬間に
         *   **読めている文書へ「読めなくなりました」と嘘をつく**側へ倒れた
         *   (CLAUDE.md「置き換えの作法」── 列挙する側は、足されたときに壊れる)。
         */
        note.textContent =
          why === null || why.kind !== 'unreadable'
            ? 'この文書の情報を更新しました'
            : `この文書の情報が読めなくなりました(${why.detail})。書いた内容は本文に残っています`;
      });
      fmCard.append(ta, ok, cancel);
      ta.focus();
    };

    /**
     * 本文を差し替えて描き直す(外へも知らせる)。⚠ **出口は 1 つ**にする。
     * ⚠ 保存されるのは**原文**(`body`)── 情報を外した側ではない。
     *   ここを取り違えると、編集のたびに frontmatter が落ちる。
     */
    const setBody = (next: string): void => {
      body = next;
      // 🔴 情報の行数は**毎回引き直す**(情報そのものを編集したときに動く)
      fmLines = frontmatterLineCount(body);
      renderFmCard();
      this.onBodyChange?.(next);
      follow.push(docOf(body, fmLines), withVars(previewOpts, body));
      follow.flush(); // 🔑 確定は**待たせない**(打鍵では 1 回も描かない代わり)
    };

    /**
     * 🔴 **グラフが読む本文 = 開いている行の打ちかけを継ぎ足した本文**(#2159 §6)。
     * > 実機の報告:「行編集で値を変えた直後、プレビューのグラフに旧値が残って見える(保存後は正しく連動)」
     * ⚠ 1 画面の編集は行を確定するまで打った字が `body` に無い ── グラフは開いている行の旧い値のまま描かれていた。
     *   継ぎ足しの規則は確定と同じ 1 本(`rowDraftBody`)。着弾待ち・変換中は写しが古いので `body` を使う。
     */
    const chartBody = (): string => {
      if (fellBack || !swap.draftSettled) return body;
      const field = pane.querySelector<HTMLElement>(`[data-pkc-field="row-source"], [data-pkc-rich-wrap]`);
      const draft = field === null ? null : rowDraftBody(field);
      if (draft === null) return body;
      // 🔑 frontmatter の付け直しは控え(`draft-writer`)と同じ 1 本(#2252)
      return withFrontmatterOf(body, draft);
    };
    /** 打鍵が落ち着いたらグラフを引き直す(打つたびには評価しない)。 */
    let chartTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleChartRefresh = (): void => {
      if (chartTimer !== null) clearTimeout(chartTimer);
      chartTimer = setTimeout(() => {
        chartTimer = null;
        if (pane.isConnected) refreshDataflowCharts(pane);
      }, LIVE_CHART_REFRESH_MS);
    };
    const onPaneInput = (e: Event): void => {
      if ((e as InputEvent).isComposing === true) return;
      if (pane.querySelector('[data-pkc-gpu-chart-dataflow]') === null) return;
      scheduleChartRefresh();
    };
    pane.addEventListener('input', onPaneInput);
    pane.addEventListener('compositionend', onPaneInput);

    const swap = new RowSwap(pane, {
      commit: (startLine, endLine, text) => {
        /**
         * 🔴 **行番号を原文へ戻す**(#284)── `RowSwap` が見ているのは
         * 情報を外した本文なので、そのまま splice すると **frontmatter の行を
         * 書き潰す**(user から見て「上の数行が消えた」)。
         * ⚠ ずらす値は `fmLines` 1 つ ── ここに 2 本目の計算を置かない。
         */
        const from = startLine + fmLines;
        const to = endLine + fmLines;
        // ⚠ 継ぎ足しの規則は `edit-journal.ts` の 1 か所(取り消しと同じ規則を使う)
        journal = record(journal, stepFor(body, from, to, text));
        // ⚠ 「変わったか」は `RowSwap` が持っている(開いた時の原文と比べる)──
        //    ここに 2 本目の判定を置かない
        setBody(spliceLines(body, from, to, text));
      },
      notify: (message) => {
        note.textContent = message;
      },
      // 🔴 行の中の Ctrl+S / Ctrl+Enter(#1632)── 帯の「保存」を押すのと同じ 1 本
      saveNote: () => {
        // ⚠ 編集の操作のバーは上部のバーの中に居ることがある(#2177 段 1)── 器から探さず参照で持つ
        const save = this.editBarEl?.querySelector<HTMLElement>('[data-pkc-action="commit-edit"]') ?? null;
        if (save !== null && save.isConnected) save.click();
      },
      // 🔴 行の開閉で作り直された塊の面倒をみる(#250)── ここを渡さないと、
      //    画像の塊を押して閉じたときに `<img>` が空の枠になる(実測)
      onInserted: (els) => {
        void this.hydrateAssetRefs(els, this.hydrateToken, previewOpts);
        scopes.push(...hydrateFigures(els, undefined, this.editFigureOpts(chartBody)));
        this.pruneLends();
        // 🔴 1 画面編集の塊にも SQL の答えを出す(#1223 の残り)。⚠ 鍵は編集に入った時点の本文(2 列の下見と同じ)
        this.sqlEmbeds.sync(pane, initialBody, true);
        refreshDataflowCharts(pane);
      },
      // 🔴 リッチ編集(設定「編集の仕方」= リッチ編集。PR-06 で flag `editor.rich` から昇格)── 開くたびに読む
      //    (設定を切り替えたら次に押したブロックから効く)
      richEnabled: () => isRichEditorMode(appEditorMode.getMode()),
    });
    // 🔴 リッチ編集の設定のときだけ、押せるブロックにポインタを載せると薄く縁が出る(CSS。配置は動かさない)
    if (isRichEditorMode(appEditorMode.getMode())) pane.setAttribute('data-pkc-rich-mode', '');
    /**
     * 🔴 **押した行を開いた状態で編集に入る**(#395 段③)。
     *
     * ⚠ **ここで予約する**(`new RowSwap` の直後・最初の `follow.flush()` の前)──
     *   分割はまだ組まれていないので、開くのは最初の描き直しのときである。
     * ⚠ 行の持ち主が居なければ何も起きない ── 修飾クリックの座標が
     *   刻印の無い所(脚注の区切りなど)だったとき、**別の塊を当てずっぽうで
     *   開かない**ほうが正しい(押した所と違う所が開くと user は混乱する)。
     */
    if (openAt !== null) swap.openAt(openAt);
    // 🔴 題名で `Enter` を押したとき(#1221)── 本文の最初の行。空なら書き足す行
    this.enterBody = () => {
      swap.openFirst();
    };
    /**
     * 🔴 **押した直後から「処理中」が分かるようにする**(#2159 §2)── 「全文を編集」は、最初の描き直しの前・変換中・
     *   行数の変わる確定の直後には**予約に回って**、描き直しが届いてから開く。その間ボタンを「開いています…」(`aria-busy`)に
     *   して、押せたのか空振りしたのかを画面で分かるようにする。開いた(または予約が外れた)ら元に戻す(`wholeWatch`)。
     */
    // ⚠ 名前の字(器の中の `label`)と `aria-label` を一緒に替える(読み上げと `textContent` を読む検査が同じ字を読む)。絵は残す
    const syncEditAllBusy = (): void => {
      const busy = swap.pendingAll;
      if (busy === (editAll.getAttribute('aria-busy') === 'true')) return;
      const name = busy ? EDIT_ALL_OPENING : EDIT_ALL_LABEL;
      if (busy) editAll.setAttribute('aria-busy', 'true');
      else editAll.removeAttribute('aria-busy');
      editAllText.textContent = name;
      editAll.setAttribute('aria-label', name);
    };
    const runEditAll = (): void => {
      if (!swap.activateAll()) {
        note.textContent = 'この本文は「全文を編集」に切り替えられません';
        return;
      }
      syncEditAllBusy();
    };
    editAll.addEventListener('click', runEditAll);
    /**
     * 🔴 **本文の全部を 1 つの欄で開いている間は、書式の帯の灰色を外す**(台帳 #1852 I2 / 依頼 78-4)。
     * 「全文を編集」を押すと欄は本文の全部になり、「番号を振り直す」「完了項目を末尾へ」が効く(印は `ROW_WHOLE_ATTR`。
     * 効くかの判定は binder の `isLiveBlockField` が同じ印を読む)。閉じる / 別の塊を開くと灰色に戻る。
     */
    const wholeWatch = new MutationObserver(() => {
      if (editAll.getAttribute('aria-busy') === 'true') syncEditAllBusy();
      if (fellBack) return;
      const bar = this.region?.querySelector<HTMLElement>('[data-pkc-region="format-bar"]');
      if (bar) syncWholeNoteTools(bar, pane.querySelector(`[data-pkc-field="row-source"][${ROW_WHOLE_ATTR}]`) === null);
    });
    wholeWatch.observe(pane, { childList: true, subtree: true });
    /**
     * 🔴 **編集中の本文のチェックを押すと、下書きの `[ ]` が `[x]` に変わる**(台帳 #1852 I2 / 依頼 78-1。推薦 B)。
     * ⚠ 捕まえるのは**捕捉段**(`RowSwap` の「押した行を開く」より先)── 押したチェックの行が入力欄に化けない。
     * ⚠ 書くのは下書き(`setBody`)だけ。保存はいつもどおり「保存」。取り消しの履歴にも 1 手で載る。
     */
    pane.addEventListener(
      'click',
      (ev) => {
        const line = clickedDraftTaskLine(ev, pane);
        if (line === null || fellBack) return;
        ev.stopPropagation();
        ev.preventDefault();
        const at = line + fmLines;
        const next = flipTaskInDraft(body, at);
        if (next === null) {
          note.textContent = 'このチェックは切り替えられませんでした。項目の行を押して書き換えてください';
          return;
        }
        journal = record(journal, stepFor(body, at, at, next.split('\n')[at] ?? ''));
        setBody(next);
      },
      true,
    );

    /**
     * 🔴 **本文の全部に効く書き換え**(#2119 A-3「表をグラフにする」)── 行の欄の上で撃たれた依頼を受ける。
     * ① カーソルの行と桁を控える(確定すると欄は消える)② 開いている行を確定する(打ちかけの字も本文に入る)
     * ③ 本文の全部とカーソルの添字を `run` に渡す ④ 返った本文を**取り消しの 1 手**として下書きへ書く(保存はいつもどおり「保存」)。
     * ⚠ 変わった行の範囲だけを履歴に積む(取り消しは `Ctrl+Z` 1 回で表の前へ戻る)。
     */
    pane.addEventListener(LIVE_BODY_TRANSFORM_EVENT, (ev) => {
      const d = (ev as CustomEvent<LiveBodyTransformDetail>).detail;
      ev.stopPropagation();
      if (fellBack) {
        d.done(false);
        return;
      }
      const t = ev.target;
      /**
       * 🔴 **欄が閉じているときは面そのものに撃たれる**(#2138 ①)── カーソルの代わりに最後に開いていた行を渡す。
       *   一度も開いていなければ `-1`(依頼側が「本文の中のただ 1 つの表」などで決める)。
       */
      const last = t === pane ? swap.lastTouchedLine() : null;
      const at = t instanceof HTMLTextAreaElement ? rowCaretLineCol(t) : t === pane ? { line: last ?? -1, col: 0 } : null;
      if (at === null) {
        d.done(false);
        return;
      }
      const caretIn = (src: string): number => {
        if (at.line < 0) return -1;
        const ls = src.split('\n');
        const line = Math.min(at.line + fmLines, ls.length - 1);
        return ls.slice(0, line).join('\n').length + (line > 0 ? 1 : 0) + Math.min(at.col, (ls[line] ?? '').length);
      };
      // 🔑 打っていなければ先に確かめる(書き換えないなら、開いている行を閉じない)
      if (d.dryRun === true && d.run(body, caretIn(body)) === null) {
        d.done(false);
        return;
      }
      if (!swap.commitActive()) {
        d.done(false);
        return;
      }
      const lines = body.split('\n');
      const out = d.run(body, caretIn(body));
      if (out === null || out.text === body) {
        d.done(false);
        return;
      }
      // 変わった行の範囲(前後で同じ行は履歴に積まない)
      const next = out.text.split('\n');
      let head = 0;
      while (head < lines.length && head < next.length && lines[head] === next[head]) head += 1;
      let tail = 0;
      while (
        tail < lines.length - head &&
        tail < next.length - head &&
        lines[lines.length - 1 - tail] === next[next.length - 1 - tail]
      )
        tail += 1;
      journal = record(journal, stepFor(body, head, lines.length - 1 - tail, next.slice(head, next.length - tail).join('\n')));
      setBody(out.text);
      d.done(true);
    });

    /**
     * 🔴 **塊を跨ぐ Ctrl+Z / Ctrl+Shift+Z(Ctrl+Y)**(S8。設計 §9 論点 C の
     * 「既定 ON の条件」)。
     *
     * ⚠ **行の中では奪わない** ── 入力欄が焦点を持っている間はブラウザ自前の
     * 取り消し(打鍵 1 つずつ)が正しい。境目は「入力欄に居るかどうか」1 つだけ。
     * ⚠ 焦点が本文の外(`<body>`)に在る状態で来るので、`document` で聴く。
     *   面を畳むときに必ず外す(`cancelPreview`)。
     * ⚠ 戻せないときは**無言で無視しない**(押したのに何も起きない理由を出す)。
     */
    /**
     * 分割が組めない本文で編集させないための退避(1 回だけ作る)。
     * ⚠ 宣言が `onKey` より前に在るのは、`Ctrl+A` の側でも見るため(下記)。
     */
    let fellBack = false;
    /** 退避先の欄へ外から来た本文を映す口(退避したときだけ入る)。 */
    let syncFallBack: ((text: string) => void) | null = null;
    const onKey = (ev: KeyboardEvent): void => {
      if (!pane.isConnected) return;
      const t = ev.target;
      if (t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
      /**
       * 🔴 **置換の帯のボタンに焦点が在るときの取り消し / やり直しも、この面の物にする**(#1579)。
       * 「すべて置換」を押した直後は焦点がそのボタンに残る ── 通さないと、置換の直後の
       * Ctrl+Z がどこにも届かず、置換を戻せない(実ブラウザで確認)。
       * ⚠ 欄(`INPUT`)は上で返している(探す語の取り消しはブラウザ自前)。⚠ `Ctrl+A`
       *   (全文を編集)は帯からは奪わない ── 下の `inReplaceBar` で undo / redo だけ通す。
       */
      const inReplaceBar =
        t instanceof Element && t.closest('[data-pkc-region="replace-bar"]') !== null;
      /**
       * ⚠ **この面のための打鍵か**を確かめる。`document` で聴いているので、
       * 左の列のボタンに焦点が在るときの `Ctrl+A` / `Ctrl+Z` まで奪ってしまう
       * ── 確定の直後は焦点が `<body>` に戻っているので、そこと面の中だけを見る。
       */
      if (!(t === document.body || inReplaceBar || (t instanceof Node && pane.contains(t)))) return;
      const cmd = this.keymap.match(ev, 'live');
      if (cmd === null) return;
      if (inReplaceBar && cmd !== 'undo' && cmd !== 'redo') return;
      /**
       * 🔴 **Ctrl+A で全文を 1 つの入力欄にする**(S6)── これで今日の 2 列の
       * 編集画面が 1 面の**縮退形**になる(別物の画面を 2 つ持たない)。
       * ⚠ 境目は取り消しと**同じ 1 判定**(入力欄に居るかどうか)── 行の中の
       * Ctrl+A はその行を選ぶブラウザ既定のままにする。
       */
      if (cmd === 'edit-all') {
        ev.preventDefault();
        /**
         * ⚠ **退避したら Ctrl+A も塞ぐ**(2026-08-08 の 2 巡目レビュー)。
         * ボタン(`editAll.disabled`)だけ塞いで**同じことをする双子**を塞いで
         * いなかった ── `swap.dispose()` は listener と active を落とすだけで
         * `view` / `body` を残すので `activateAll()` は**まだ呼べてしまい**、
         * 退避用の入力欄が入っている pane を上書きする。
         * 🔑 断り文は**ボタンに書いたものと同じ言葉**にする(押した場所が違っても
         * 同じ理由なら同じ言い方 ── 言い換えると user は別のものを探す)。
         */
        if (fellBack) {
          note.textContent = ALREADY_WHOLE_NOTE;
          return;
        }
        runEditAll();
        return;
      }
      const forward = cmd === 'redo';
      ev.preventDefault();
      /**
       * 🔴 **退避したら取り消しも塞ぐ**(2026-08-08 の 3 巡目レビュー。**4 件目の双子**)。
       * ⚠ ここは Ctrl+A より**実害が大きい** ── 退避先は原文をそのまま編集する面で、
       *   follower が `fellBack` で描き直さない。そこで journal を当てると
       *   **`body`(= 保存される値)だけが動いて、画面の入力欄は前のまま**になる。
       *   そのまま保存すると **user が見ていない本文が保存される**(1 文字打てば
       *   `body = ta.value` で戻るが、打たずに保存すると気づけない)。
       * 🔑 退避先の取り消しは**ブラウザ自前**(textarea の履歴)に任せる ── 面が
       *   1 つの入力欄なので、それで筋が通る。
       */
      if (fellBack) {
        note.textContent = ALREADY_WHOLE_NOTE;
        return;
      }
      const moved = forward ? redo(journal, body) : undo(journal, body);
      if (moved === null) {
        note.textContent = forward ? 'やり直せる編集はありません' : '取り消せる編集はありません';
        return;
      }
      journal = moved.journal;
      setBody(moved.text);
      note.textContent = forward ? '1 つやり直しました' : '1 つ取り消しました';
    };
    document.addEventListener('keydown', onKey);

    const fallBack = (reason: string): void => {
      if (fellBack) return;
      fellBack = true;
      endPeek();
      swap.dispose();
      pane.textContent = '';
      const ta = document.createElement('textarea');
      ta.setAttribute('data-pkc-field', 'editor-body');
      ta.setAttribute('aria-label', '本文(原文)');
      /**
       * ⚠ **退避先でも畳む**(#1220)── ここだけ原文を丸ごと出すと、**この道から設定を壊せる**。
       *   繋ぎ直しは binder の 2 列と同じ `joinHiddenHead` 1 本。
       */
      let curFold = folded;
      ta.value = curFold === null ? body : curFold.rest;
      /**
       * ⚠ **印も付ける**(同じ `editor-body` の欄なので、binder の `input` も本文を書く)──
       *   付けないと、**そちらは畳んだ行を戻さずに state を説明だけで上書きする**
       *   (この test が最初に落ちた形)。
       */
      if (curFold !== null) ta.setAttribute(HIDDEN_HEAD_ATTR, curFold.head);
      // 🔴 外から来た本文(置換)を欄へ映す(#1579)。畳みは畳み直す
      syncFallBack = (text) => {
        body = text;
        curFold = isAttachment ? foldAttachmentHead(text) : null;
        if (curFold === null) ta.removeAttribute(HIDDEN_HEAD_ATTR);
        else ta.setAttribute(HIDDEN_HEAD_ATTR, curFold.head);
        /**
         * 🔴 **`ta.value =` で差し替えない**(#1087 A4)── ブラウザの取り消し履歴(Ctrl+Z)が捨てられ、
         *   「すべて置換」の後に戻れなかった。他の 2 面(上の `syncBody` / `row-swap`)と同じ `replaceChanged`
         *   (変わった範囲だけを `insertText`)で書く。⚠ `insertText` は焦点の在る欄にしか効かない。
         *   ⚠ `input` が撃たれるが、上の listener が返す本文は `body` と同じ字(変わらない)。
         */
        ta.focus();
        replaceChanged(ta, curFold === null ? text : curFold.rest);
      };
      ta.addEventListener('input', () => {
        // ⚠ 退避先では**描き直さない**(原文をそのまま編集している面なので)
        body = curFold === null ? ta.value : joinHiddenHead(curFold.head, ta.value);
        this.onBodyChange?.(body);
      });
      note.textContent = `この本文は行ごとに編集できません(${reason})。原文で編集します`;
      /**
       * ⚠ **札を畳む**(#284)── 退避先の入力欄には**原文(情報込み)**が入る。
       *   札を出したままにすると、同じ情報を編集する口が 2 つになり、
       *   どちらの編集が残るか分からなくなる(§7「同じ問いに答える口が 2 つ」)。
       */
      if (folded === null) {
        fmCard.textContent = '';
        fmCard.removeAttribute('data-pkc-has-frontmatter');
      }
      pane.removeAttribute(LONG_NOTE_ATTR); // 退避先の入力欄 1 つに `> *` の規則を掛けない
      pane.append(ta);
      // 退避先は**すでに原文全体**の編集 ── 本文全体に効く道具は使えるようになる
      const bar = this.region?.querySelector<HTMLElement>('[data-pkc-region="format-bar"]');
      if (bar) syncWholeNoteTools(bar, false);
      // 退避先は**すでに原文全体**の編集 ── 押せない理由ごと可視にする
      editAll.disabled = true;
      editAll.title = ALREADY_WHOLE_NOTE;
    };

    const follow = this.markdown.follower<RenderedWithRanges>(
      ({ html, ranges }) => {
        endPeek();
        if (!pane.isConnected || fellBack) return;
        // ⚠ 渡すのは**情報を外した側**(描いた html と行が一致していないと、
        //    塊と原文の対応が 1 行ずつずれる)
        const r = swap.update(docOf(body, fmLines), html, ranges);
        if (!r.ok) {
          // 🔴 **壊れた分割の上で編集させない**(設計 §7-9)── 今日の編集画面へ退避
          fallBack(r.reason ?? '');
          return;
        }
        // 図の面倒は**新しく入った所だけ**(既存の規律と同じ ── 生きた `<img>` の
        // ObjectURL を revoke しない)
        if (r.inserted.length > 0) {
          // 🔴 添付の画像もここで差す(#250 ── 2 面側と同じ穴が在った)
          void this.hydrateAssetRefs(r.inserted, this.hydrateToken, previewOpts);
          // 🔴 編集プレビューは途中の原文を焼く ── 最古扱いで置く(他のノートの図を押し出さない)
          scopes.push(...hydrateFigures(r.inserted, { volatile: true }, this.editFigureOpts(chartBody)));
        }
        pruneScopes(scopes);
        // 🔴 **画面から消えた `<img>` のぶんを返す**(読む面と同じ規律)──
        //    ⚠ `inserted.length > 0` の**外**で呼ぶ(塊が消えるだけのとき
        //    inserted は空で、そこが一番溜まる)
        this.pruneLends();
        // 文書 globals(書字方向・既定の寄せ)── 読む面と同じ見え方にする。
        // ⚠ 材料は**原文**(`body`)── 描いているのは情報を外した側なので、
        //    そちらからでは globals(frontmatter に書く)が 1 つも見えない
        applyDocumentGlobals(pane, extractDocumentGlobals(body));
        /**
         * 🔴 **ライブエディタにも `data-pkc-long-note` を付ける**(#1467。🟣 依頼 28 = B「付けない」を、測り直して覆した)。
         * 依頼 28 の根拠は「20,000 行で打鍵 p50 28 → 33 ms / p95 43 → 55 ms」だった。測り直すと(20,000 行・
         * フル Chromium・n=40 の打鍵を交互 2 回ずつ)p50 22〜25 → 22〜26 ms、p95 26〜27 → 28〜33 ms で**揺れの範囲**。
         * 一方、編集に入る待ちは 1.0〜1.1 秒 → 0.43〜0.63 秒(`docs/development/long-note-open-save-2026-10.md` §11)。
         * ⚠ 塊の差分(`swap.update`)で行数が 5,000 を跨いだら印を付け外しする(判定は `long-note.ts` の 1 本)。
         */
        syncLongNote(pane, body);
        // 🔴 1 画面編集の塊にも SQL の答えを出す(#1223 の残り)。⚠ 鍵は編集に入った時点の本文(2 列の下見と同じ)
        this.sqlEmbeds.sync(pane, initialBody, true);
        refreshDataflowCharts(pane);
      },
      (e) => {
        endPeek();
        if (!pane.isConnected) return;
        note.textContent = `描けませんでした: ${String(e).slice(0, 120)}`;
        /**
         * 🔴 **着弾を待っている予約を外す**(#2174)── 確定の後の「全文を編集」は描き直しの着弾を待って開く。
         *   描けなかったら着弾は来ないので、待ちを解いて開く(または理由を出す)。ボタンの「開いています…」も戻す。
         */
        swap.renderFailed();
        syncEditAllBusy();
      },
      { withRanges: true },
    );

    renderFmCard();
    follow.push(docOf(body, fmLines), withVars(previewOpts, body));
    follow.flush();

    /**
     * 🔴 **外から来た本文を、見えている文書と行の元へ映す**(#1579)。
     *
     * ⚠ `body` はこの面の閉包が持つ正本の写しで、確定のたびに**それを基に**継ぎ足して
     *   state へ返す ── 写しが古いまま次の行を確定すると、**置換が消える**。
     * 🔑 取り消しの履歴には全文の差し替えとして残す(Ctrl+Z で置換の前へ戻れる ──
     *   片道の操作にしない)。開いている行は `swap.update` が閉じて理由を出す。
     * ⚠ `setBody` を使わない(`onBodyChange` を撃つため)。出口の他の仕事は同じ。
     */
    this.syncBody = (text) => {
      if (text === body) return;
      if (fellBack) {
        // 退避先は欄が 1 つの原文編集 ── 欄の値を差し替えるだけでよい(`body` は口の中で更新する)
        syncFallBack?.(text);
        return;
      }
      journal = record(journal, stepFor(body, 0, body.split('\n').length - 1, text));
      body = text;
      fmLines = frontmatterLineCount(body);
      renderFmCard();
      follow.push(docOf(body, fmLines), withVars(previewOpts, body));
      follow.flush();
    };

    this.cancelPreview = () => {
      endPeek();
      document.removeEventListener('keydown', onKey);
      if (chartTimer !== null) clearTimeout(chartTimer);
      pane.removeEventListener('input', onPaneInput);
      pane.removeEventListener('compositionend', onPaneInput);
      follow.dispose();
      swap.dispose();
      for (const sc of scopes.splice(0)) sc.dispose();
    };
  }

  /** attachment フレーバーの view(P4a): メタ + preview + 説明 markdown。 */
  private renderAttachment(
    rawBody: string,
    description: string,
    /** ⚠ **説明文も本文** ── 外部画像の扱いを本文と揃えるのに要る(2026-08-06)。 */
    lid: string,
    /** ⚠ 同じ理由でコンテナ id も要る(Issue #100 段①)── 説明に書いた
     *  `pkc://<自分>/entry/<lid>` が、ここだけ押せないと一貫性が崩れる。 */
    currentContainerId: string,
    /** ⚠ **ノートの題名**(添付の file 名 `meta.name` とは別物)。改名の欄に出す。 */
    entryTitle: string,
    /** 🔴 いま在るグループの名前(依頼 83-2 B)── 「グループ」の欄の候補。 */
    groupNames: readonly string[] = [],
  ): void {
    const host = this.bodyHost ?? this.region;
    const meta = readAttachmentMeta(rawBody);
    const info = document.createElement('div');
    info.setAttribute('data-pkc-field', 'attachment-info');
    const label = document.createElement('span');
    /**
     * 🔴 **種類は日本語の短い名前で出す。元の英字はマウスを載せたときに出す**(#1163 依頼 85-1 / 102-2。推薦 C)。
     * ⚠ 直す前は `image/jpeg` / `application/octet-stream` がそのまま出ていた(後者は何の種類か分からない)。
     *   名前は右のペインの「種類」と同じ口(`mimeLabel`)から引く ── 同じ物に 2 通りの名前を付けない。
     */
    label.textContent = `${meta.name || '(名前なし)'} — ${mimeLabel(meta.mime)}${
      meta.size !== null ? ` — ${humanBytes(meta.size)}` : ''
    }`;
    if (meta.mime !== '') label.title = `ファイルの種類: ${meta.mime}`;
    info.append(label);
    if (meta.assetKey) {
      const dl = document.createElement('button');
      dl.type = 'button';
      dl.setAttribute('data-pkc-action', 'download-asset');
      dl.setAttribute('data-pkc-asset-key', meta.assetKey);
      dl.setAttribute('data-pkc-asset-name', meta.name || 'download');
      dl.textContent = '添付をダウンロード';
      info.append(dl);
      /**
       * 🔴 **ファイルを差し替える**(#1163 依頼 212。Gemini の裁定 = 要る)。
       * ⚠ 直す前は、新しい版にするには「新しいファイルを添付し直して古いノートを消す」しか無く、本文のリンクが切れた。
       *   これは**同じ添付のまま**中身だけを新しい版にする ── 本文のリンクは新しい版を指し、前の版は履歴に残る
       *   (Office で保存したときと同じ道)。押した欄が対象を持つ(留めた枠でも、その枠のノートに効く)。
       */
      const replace = document.createElement('button');
      replace.type = 'button';
      replace.setAttribute('data-pkc-action', 'replace-attachment-file');
      replace.setAttribute('data-pkc-field', 'replace-attachment-file');
      markTargetLid(replace, lid);
      replace.title =
        'ファイルを選んで、この添付の中身を新しい版に入れ替えます。本文のリンクは新しい版を指し、前の版は履歴に残ります';
      replace.textContent = 'ファイルを差し替える';
      info.append(replace);
      /**
       * 🔴 **書庫は、落とさなくても中が見られる**(#818。user 要望 2026-09-09
       * 「アーカイブ形式ファイルを右クリックでファイルエクスプローラ開始して、
       * 階層の異なる複数のファイルを指定して展開できるようにしたい」)。
       *
       * ⚠ **zip のときだけ出す** ── どの添付にも出すと、押しても
       *   「これは書庫ではありません」と返すだけの口になる(押せるのに必ず失敗する
       *   のは、出ないより悪い ── `entry-actions.ts` の `when` と同じ規律)。
       * 🔑 見分けは **mime と名前の両方** ── ブラウザは zip に
       *   `application/x-zip-compressed` を付けることがあり、逆に名前だけ
       *   `.zip` で mime が空の経路も在る(取り込み元によって違う)。
       */
      if (isZipAttachment(meta.mime, meta.name)) {
        const peek = document.createElement('button');
        peek.type = 'button';
        peek.setAttribute('data-pkc-action', 'browse-archive');
        peek.setAttribute('data-pkc-asset-key', meta.assetKey);
        peek.setAttribute('data-pkc-asset-name', meta.name || 'archive.zip');
        peek.title = '中の一覧を出して、選んだ物だけ取り出します';
        peek.textContent = 'zip の中を見る';
        info.append(peek);
      }
      // 🔴 **本文から参照するための導線**(P8 段⑱。レビュー H)。
      //    マニュアル「Markdown と拡張記法」 は `asset:<key>` を「書ける形式」として説明しているのに、
      //    **本文へ入れる経路も key を見る経路も無かった** ── 書けるのに書けない、
      //    という状態だった。ここでコピーして貼れるようにする。
      //    ⚠ 渡すのは**貼れる 1 行そのもの**(裸の `asset:<key>` ではない)──
      //    裸の key は markdown としてはただの文字列で、貼っても何も出ない。
      //    組み立ては `features/asset/asset-ref-format.ts` の 1 本(書出しと同規則)
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.setAttribute('data-pkc-action', 'copy-asset-ref');
      copy.setAttribute('data-pkc-field', 'copy-asset-ref');
      copy.setAttribute('data-pkc-asset-key', meta.assetKey);
      copy.setAttribute(
        'data-pkc-asset-ref',
        formatAssetRef(meta.name || '', `asset:${meta.assetKey}`, isImageAssetMime(meta.mime)),
      );
      copy.title = '本文に貼ると、この添付がそこに出ます';
      copy.textContent = '参照をコピー';
      info.append(copy);
      /**
       * 🔴 **HTML の添付は、ウィジェットとして置く記法もコピーできる**(#2090)── ` ```html asset:鍵 id="…" ` を本文に貼ると、
       *   その場で動き、状態を保存でき、「HTML で保存」で持ち出せる。⚠ 判定は起動の導線と同じ `isAppMime` の 1 本。
       * 🔑 受け手は「参照をコピー」と同じ `copy-asset-ref`(貼れる字を要素が持つ ── 組み立ては純関数 `widgetFenceForAsset`)。
       */
      if (isAppMime(meta.mime)) {
        const widget = document.createElement('button');
        widget.type = 'button';
        widget.setAttribute('data-pkc-action', 'copy-asset-ref');
        widget.setAttribute('data-pkc-field', 'copy-widget-fence');
        widget.setAttribute('data-pkc-asset-key', meta.assetKey);
        widget.setAttribute('data-pkc-asset-ref', widgetFenceForAsset(meta.assetKey, meta.name || ''));
        widget.setAttribute('data-pkc-asset-ref-kind', 'widget');
        widget.title = '本文に貼ると、この HTML がノートの中でウィジェットとして動きます(状態の保存・HTML で保存ができます)';
        widget.textContent = 'ウィジェット記法をコピー';
        info.append(widget);
      }
      /**
       * 🔴 **外から開けるリンク**(2026-10-11)── 「参照」は本文に貼る物、こちらはブラウザやメールに貼る物。
       * ⚠ 字・説明は右クリックと同じ表(`ENTRY_MENU_ACTIONS` の `copy-asset-link`)から引く。
       *   key は押した要素が持つ(`data-pkc-asset-key`)── 押してから選択が移っても別の添付にならない。
       */
      const link = document.createElement('button');
      link.type = 'button';
      link.setAttribute('data-pkc-action', 'copy-asset-link');
      link.setAttribute('data-pkc-field', 'copy-asset-link');
      link.setAttribute('data-pkc-asset-key', meta.assetKey);
      link.setAttribute('data-pkc-asset-owner', lid);
      link.title = ENTRY_ACTION_HINTS['copy-asset-link']!;
      link.textContent = ENTRY_ACTION_LABELS['copy-asset-link']!;
      info.append(link);
      /**
       * 🔴 **詳細画面から起動する**(P10、user 指示 2026-08-05
       * 「HTML アセットの詳細画面から起動できない」)。
       *
       * 直す前は添付の詳細に起動の導線が**1 つも無かった**(ダウンロード /
       * 参照をコピー / アプリとして登録 だけ)。`text/html` は preview も
       * 「preview 無し」に落ちるので、**詳細から中身に触る方法が無かった**。
       * ⚠ 「アプリとして登録」は**要らない** ── 登録はランチャーに並べる設定で、
       *   開けることとは別である。
       */
      /**
       * 🔴 **画像と PDF は別の窓で見られる**(#192 で画像、2026-08-15 に PDF を追加)
       * ── 添付を見ながら本文を書くため。⚠ 出すのは**別窓に出せるときだけ**
       * (押せない導線を置かない)。
       * ⚠ 判定は `features/asset/asset-preview-kind.ts` の 1 本
       * ── 直す前は画面の preview と別の判定を使っていたので、
       * **画面には出せるのに別窓には出せない PDF** という食い違いが生まれていた。
       * ⚠ ObjectURL の寿命は開いた窓の生死に従う(`platform/asset-window.ts`)。
       */
      if (canOpenAssetWindow(meta.mime)) {
        const pdf = assetPreviewKind(meta.mime) === 'pdf';
        const view = iconButton('view-asset', '別のウィンドウで見る');
        view.setAttribute('data-pkc-asset-key', meta.assetKey);
        view.setAttribute('data-pkc-asset-name', meta.name || (pdf ? 'PDF' : '画像'));
        view.setAttribute('data-pkc-asset-mime', meta.mime);
        // 🔴 押した添付のノート(PDF を PKC の画面で読む窓の「ノートへ引く」の起点。#275 段①)
        markTargetLid(view, lid);
        view.title = pdf
          ? 'PDF を別のウィンドウで開きます(大きく開くのでページを読めます)'
          : '画像を別のウィンドウで開きます(本文を書きながら見られます)';
        info.append(view);
      }
      /**
       * 🔴 **画像に描き込む**(#683 段③)。出すのは**描ける種類の画像だけ**
       * (押せない導線を置かない)。判定は `canDrawOnImage` の 1 本。
       * 保存は新しい添付で、元の画像は変わらない。
       */
      if (canDrawOnImage(meta.mime)) {
        const draw = iconButton('draw-on-image', '画像に描き込む');
        draw.setAttribute('data-pkc-asset-key', meta.assetKey);
        draw.setAttribute('data-pkc-asset-name', meta.name || '画像');
        draw.setAttribute('data-pkc-asset-mime', meta.mime);
        // 🔴 押した添付のノート(新しい画像を元と同じフォルダへ入れる起点)
        markTargetLid(draw, lid);
        draw.title =
          '別のウィンドウで画像に線・矢印・四角・文字を描き込んだり、モザイクをかけたりして、元の画像と同じフォルダに新しい画像として加えます(元の画像はそのまま残ります)';
        info.append(draw);
      }
      if (isAppMime(meta.mime)) {
        /**
         * 🔴 **起動する相手は、押したボタンが持つ**(2026-09-12、#770 段②の
         *   着地前レビュー B)。
         *
         * ⚠ 直す前は 3 本とも `selectedLid` だけを見ていた ── **留めた枠**
         *   (横に並べた枠)は選択と関係なく「その 1 件」を出す面なので、
         *   そこで「起動」を押すと**主の枠のノートが開く**。
         *   🔴 とくに「ノートを渡して起動」は**確認に出る題名まで別のノート**に
         *   なる(許してよいか判断する材料が、押した物と食い違う)。
         * 🔑 だから `download-asset` / `open-office` と**同じ作法**にする ──
         *   **押した要素が対象を持つ**。⚠ 属性が無い版(古い DOM)でも壊れないよう、
         *   受け手は「属性 → 無ければ `selectedLid`」の順で読む。
         */
        const launchOf = (b: HTMLElement): HTMLElement => markTargetLid(b, lid);
        const run = launchOf(iconButton('launch-asset', 'アプリを開く', 'launch-asset'));
        run.title = 'PKC3 から切り離して開きます(PKC3 の中身には触れません)';
        info.append(run);
        /**
         * 🔴 **素のまま(同一オリジン)で開く**(P10)。ここだけに置く ──
         * タイルは一覧から 1 クリックで押せる場所なので、素のままの判断は
         * **対象の素性が見えている画面**からだけ入れる。
         * ⚠ 押すと確認が出る。許可は**保存しない**(素のままのアプリは
         *   保存領域に手が届くので、自分の許可記録を自分で書ける)。
         * 設計: `docs/development/p10-launcher-same-origin-2026-08.md`
         */
        const rawRun = launchOf(
          iconButton('launch-asset-raw', 'ノートを渡して開く', 'launch-asset-raw'),
        );
        rawRun.title =
          'PKC3 と同じサイトのデータを使って開きます。自分でデータを保存するアプリも動きますが、このアプリは PKC3 のノートを全部読めますし、書き換えもできます';
        info.append(rawRun);
        /**
         * 🔴 **目次を見せて起動**(#195 / C-5 段①)。
         *
         * ⚠ **まだ許していないときだけ出す** ── 許してあれば普通の「起動」で口が
         *   開くので、同じことをする 2 つ目のボタンを残さない(押す場所が定まらなくなる)。
         * 🔑 代わりに、許してあることは**「起動」の説明**で言う ── ボタンが黙って
         *   消えるだけだと、user は口が開いていることを知る手がかりを失う。
         * ⚠ 取り消しは**システムの面**に在る(ここには置かない ── 詳細画面は
         *   「このノートで何ができるか」の場所であって、台帳の管理の場所ではない)。
         */
        if (this.extensionGrants.isGranted(meta.assetKey)) {
          run.title =
            'PKC3 から切り離して開きます(PKC3 の中身には触れません)。このアプリにはノート一覧を見せます。取り消しはシステムから';
        } else {
          const extRun = launchOf(
            iconButton('launch-asset-extension', 'ノート一覧を見せて開く', 'launch-asset-extension'),
          );
          extRun.title =
            'ノートの題名・種類・日付の一覧だけを見せて開きます。本文と添付は渡りません';
          info.append(extRun);
        }
      }
      /**
       * 🔴 **Office の入口**(#88 / O3-c)。⚠ 出るのは「押せるボタン」か
       * 「名指しの理由」のどちらかだけ ── どちらを出すかは
       * `features/office/office-entry.ts` が決める(ここは置くだけ)。
       * ⚠ Office の添付でなければ `null` が返る = 何も足さない。
       */
      const office = buildOfficeEntry({
        name: meta.name,
        mime: meta.mime,
        assetKey: meta.assetKey,
        // 🔴 **保存の戻り先**(#205)。⚠ ここを渡し忘れると、Office での上書き保存が
        //    このノートを更新せず、**新しい添付ノートを増やす**
        lid,
      });
      if (office) info.append(office);
      const saveNote = buildOfficeSaveNote({ name: meta.name, mime: meta.mime, assetKey: meta.assetKey, lid });
      if (saveNote) info.append(saveNote);
      // 🔴 Office の窓では外部画像が出ないことを、初回だけ(#88 の user 指示 2026-08-09)
      const imageNote = buildOfficeImageNote({ name: meta.name, mime: meta.mime, assetKey: meta.assetKey, lid });
      if (imageNote) info.append(imageNote);
    }
    host.append(info);

    // 🔑 **アプリとして登録**(P8 段⑭)。
    //    🔴 PKC3 の中からタイルを作る手段が**1 つも無かった** ── タイルの元データは
    //    この添付の frontmatter に在るのに、書けるのは PKC2 の取込だけだった。
    //    ⚠ 置き場所は「操作は対象の隣」── その添付の画面に置く
    /**
     * 🔴 **名前を、その添付の画面から変える**(#401 ②)。
     *
     * ⚠ 改名の機構は在ったのに(`RENAME_ENTRY_TITLE`)、**ここに口が無かった** ──
     *   一覧へ戻って `F2` を押すか、編集画面を開くしかなく、情報ペインの原則
     *   「**操作は対象の隣**」(`inspector.ts:9-13`)と自己矛盾していた。
     * ⚠ **新しい改名の規則を作らない** ── 既存の action を撃つだけ。
     */
    /**
     * 🔴 **設定の口は、押した欄のノートへ撃つ**(2026-09-12、#770 段② の動線レビュー 1。
     *   ⚠ 当初は「留めた枠には出さない」形だった ── いまは #848 で `markTargetLid` が押した欄の lid を
     *   持たせるので、留めた枠にも出る。下の経緯はその前の判断の記録である)。
     *
     * ⚠ ここに在る 5 つ(名前 / 登録 / グループ / アイコン / 絵の一覧)は、
     *   どれも **`selectedLid`(主の枠のノート)**へ撃つ ── 留めた枠は
     *   **選択と関係なく「その 1 件」**を出す面なので、そこで押すと
     *   **押していないノートの frontmatter が黙って書き換わる**
     *   (相手が別の登録済みアプリなら、**関係ないタイルの目印が入れ替わる**)。
     * 🔑 **同じ面が、同じ事故を 1 か所で既に止めている** ── 帯は `renderBar` が
     *   `pinnedLid !== null` で出さない(「押した物と効く先が食い違う」)。
     *   添付の設定だけが、その門を通っていなかった。
     * ⚠ **捨てているのは「効かない口」**であって動線ではない ── 留めた枠から
     *   設定できるようにするには、書けた本文を `splitBodies` へ戻す経路が別に要る
     *   (それを足すまでは、**押せて効かない**より**出さない**ほうが害が小さい)。
     * ⚠ 読む側(起動 / ダウンロード / 参照をコピー / 下見)は**そのまま出る** ──
     *   留めた枠は「読むための枠」なので、読む道は 1 本も減らさない。
     * 🔴 **ただし「そのまま出る = 安全」ではなかった**(2026-09-12、着地前レビュー B)──
     *   起動の 3 本も `selectedLid` を読んでいたので、**押した物と効く先が食い違う**
     *   側に居た。いまは**押したボタンが対象を持つ**(上の `launchOf`)。
     *   🔑 CLAUDE.md「門は面ごとではなく**口ごとに**要る」の、まさにその形である。
     */
    {
      const rename = document.createElement('input');
      rename.type = 'text';
      rename.setAttribute('data-pkc-action', 'rename-attachment');
      rename.setAttribute('data-pkc-field', 'attachment-rename');
      /**
       * 🔴 **欄の左に、見える字で「名前」**(#1264 欠陥 7-b)。
       * ⚠ 直す前は `aria-label` だけで、画面には `scan.pdf — application/pdf — 1.2MB` の
       *   直下に**欄だけ**が出ていた ── どちらが何の名前か字で分からなかった。
       * 🔑 `label` を `for` で欄に結ぶ(欄の名前は `label` から決まるので `aria-label` は付けない)。
       *   ⚠ id は**描くたびに別の値**にする ── 留めた枠(横に並べた枠)でも同じ添付を出せるので、
       *   lid から作ると同じ document に同じ id が 2 つ並ぶ。
       */
      attachmentRenameSeq += 1;
      const renameId = `pkc-attachment-rename-${attachmentRenameSeq}`;
      rename.id = renameId;
      const renameLabel = document.createElement('label');
      renameLabel.setAttribute('data-pkc-field', 'attachment-rename-label');
      renameLabel.htmlFor = renameId;
      renameLabel.textContent = ATTACHMENT_RENAME_LABEL;
      // 🔴 **押した欄が対象を持つ**(#848)── 留めた枠でも、その枠のノートに効く
      markTargetLid(rename, lid);
      rename.value = entryTitle;
      // 🔴 いまのファイル名(欄を離れたとき、題名と食い違っていれば揃える ── #1264 §1)
      if (meta.name) rename.setAttribute(ATTACHMENT_NAME_ATTR, meta.name);
      // ⚠ 文言は**起きること**で書く(user 指示 2026-08-21)
      // 🔴 題名とダウンロードのファイル名が一緒に変わる(拡張子は元のまま足される。#1220 裁定 A)
      rename.title =
        'ノートの題名とダウンロードのファイル名を書き換えて、この欄の外を押すと保存されます。ファイル名の拡張子は元のままです';
      const renameRow = document.createElement('div');
      renameRow.setAttribute('data-pkc-field', 'attachment-rename-row');
      renameRow.append(renameLabel, rename);
      host.append(renameRow);
      /**
       * 🔴 **欄の下に、ダウンロードのファイル名を薄く**(#1264 欠陥 7-b)。
       * ⚠ 組む規則は書き込む側と**同じ 1 本**(`attachmentFileName`)── ここに 2 本目を書かない。
       *   欄を打ち替えると追従する(`input`)。⚠ いまのファイル名を持たない添付(ファイルを持たない
       *   タイル)には出さない ── 組む元が無い。
       */
      if (meta.name) {
        const hint = document.createElement('div');
        hint.setAttribute('data-pkc-field', 'attachment-rename-hint');
        const hintId = `${renameId}-hint`;
        hint.id = hintId;
        rename.setAttribute('aria-describedby', hintId);
        const showName = (): void => {
          hint.textContent = `ダウンロードのファイル名: ${attachmentFileName(rename.value, meta.name)}`;
        };
        showName();
        rename.addEventListener('input', showName);
        host.append(hint);
      }

      /**
       * 🔴 **出すかどうかは `appTileControls` が 1 か所で決める**(#856 段①、2026-09-12)。
       * ⚠ 直す前はここで `isAppMime(meta.mime)` を見ていたが、
       *   `readAttachmentMeta` は **mime が無いとき `'application/octet-stream'` を返す**
       *   ので、**URL タイル(mime を持たない)は false に落ちて設定が出なかった**。
       *   ⚠ `isAppMime(undefined)` は `true` なので**名前からは通るように読める** ──
       *   値を呼び側まで追うまで気づけない形だった(CLAUDE.md §1「数えている対象が
       *   名前と違う」)。
       * 🔑 判定を 2 か所に置かない ── 器を出すかは 1 つの関数が答える。
       */
      const tileBox = appTileControls(rawBody, meta.mime, lid, groupNames);
      if (tileBox !== null) host.append(tileBox);
    }

    const previewHost = document.createElement('div');
    previewHost.setAttribute('data-pkc-field', 'attachment-preview');
    // 🔴 どの添付の再生機の器か(#1966 4-3 ①)── リンクで開いた録音を鳴らすとき、描き直しの前に残っていた
    //   **前の録音の再生機**を掴まない(`playOpenedRecording` がこの印で照合する)
    previewHost.setAttribute('data-pkc-preview-lid', lid);
    host.append(previewHost);
    if (this.assets && meta.assetKey) {
      void this.hydratePreview(previewHost, meta.assetKey, meta.mime, meta.name, this.hydrateToken);
    }

    if (description.trim() !== '') {
      const desc = document.createElement('div');
      desc.className = 'pkc-md-rendered';
      /**
       * 🔴 **綴りは `field()` から取る**(2026-08-29、着地前レビュー ⚠5)。
       *
       * ⚠ ここだけ**リテラルで `detail-body` を直書き**していた ── 留めた枠は
       *   `detail-` を `split-` へ変えることで「押した物と効く先が食い違う」を
       *   防いでいるのに(この file の `field()` の説明)、**添付の説明だけ
       *   その仕掛けをすり抜けて**いた。
       * ⚠ 実害:添付を横に留めて、その説明の見出しを右クリックすると、
       *   受け手は `root.querySelector('[data-pkc-field="detail-body"]')` で
       *   **主の枠**を掴む(器の並びは主が先)── 右を押したのに左が畳まれる。
       */
      desc.setAttribute('data-pkc-field', this.field('detail-body'));
      // 🔑 添付の説明も本文と同じ読み幅(2026-08-08)。⚠ ここは**別に描く経路**
      //    なので、読む面に印を付けただけでは届かない(CLAUDE.md「経路ごとに pin」)
      desc.setAttribute('data-pkc-prose', '');
      const kind = assetPreviewKind(meta.mime);
      const playable = kind === 'audio' || kind === 'video';
      desc.innerHTML = renderMarkdown(description, {
        sourceLineAnchors: true,
        // ⚠ 添付の説明も本文と同じ扱い ── ここだけ素通りすると、説明に書いた
        //    追跡画像が設定を無視して飛ぶ(面ごとに違う扱いにしない)
        allowExternalImages: this.externalImages.allows(lid),
        currentContainerId,
        /**
         * 🔴 **文字起こしの行頭の時刻を押せる字にする**(#1232 段 b)。⚠ **再生機(`attachment-media`)が
         *   同じ詳細の中に居る**この 1 か所だけ ── 書き出し・印刷・章の別窓・プレビューには再生機が居ない。
         *   本体の詳細ペインと留めた枠は、どちらもここを通る。
         * ⚠ **音・動画の添付だけ** ── PDF などの説明に `12:30 会議` と書いた行を、再生機の無い所で
         *   押せる字にしない(押しても何も起きない dead click になる)。
         */
        interactiveSeek: playable,
        // 🔴 読む面と同じ設定(#1087)── 添付の説明だけ電話番号が押せない字のままにしない
        phoneLinks: appPhoneLinks.enabled(),
      });
      /**
       * 🔴 文書 globals(書字方向・既定の寄せ)を説明の器にも当てる(#106 /
       * Issue #103 の残面)。書き出し(pkc3-html.ts)は添付 entry にも同じ attrs を
       * 焼いて閲覧側で当てるので、ここだけ素通りすると「align を宣言した添付では、
       * 配った HTML でだけ |> が反対に寄る」── 入れ替え規則は器の doc-align 属性が
       * 無いと発火しない。
       * ⚠ 材料は **rawBody(frontmatter 込み)** ── description(fm.body)からでは
       *   globals が見えない(Split プレビューが ta.value から取るのと同じ注意)。
       */
      applyDocumentGlobals(desc, extractDocumentGlobals(rawBody));
      host.append(desc);
      // 🔴 録音の長さを超える時刻は再生の字にしない(#1163 依頼 373)── 長さは再生機が読んだときに分かる
      // ⚠ 見張るのは再生機の器(`previewHost`、描くたびに作り直す)── 本文の器(`host`)は描き直しても残るので、付けると積もる
      if (playable) watchSeekRange(previewHost, desc);
      /**
       * 🔴 **「再生に合わせて送る」の入 / 切**(#1966 4-3 ①)── 時刻の行が在る音・動画のノートだけ。
       * ⚠ 置くのは再生機と説明の**間**(説明を読み始める所。再生機の器は貼り付くので、その下に流れる)。
       */
      if (playable && desc.querySelector('[data-pkc-seek-line]') !== null) {
        const follow = document.createElement('label');
        follow.setAttribute('data-pkc-field', 'transcript-follow');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.setAttribute('data-pkc-action', 'toggle-transcript-follow');
        box.checked = appTranscriptFollow.enabled();
        follow.append(box, document.createTextNode('再生に合わせて文字起こしを送る'));
        desc.before(follow);
      }
      // 🔴 添付の説明の表も、見出しを押して並べ替えられる(#1163 依頼 223。本文と同じ 1 本)
      applyTableSort(desc);
      void this.hydrateAssetRefs(desc, this.hydrateToken, {
        allowExternalImages: this.externalImages.allows(lid),
        currentContainerId,
      });
      // 🔴 添付の説明にも図が書ける(P8 段⑬ review L-3)。かつてここだけ
      //    `hydrateMermaid` を呼んでおらず、**器が空のまま**残っていた ──
      //    「本文なら描けるのに、添付の説明だと描けない」という一貫性の穴
      this.mermaidScopes.push(...hydrateFigures(desc, undefined, this.figureOpts()));
      // 🔴 添付の説明にも SQL の答えを出す(#1223 の残り。「添付の説明では出ない」を直した)
      this.sqlEmbeds.sync(desc, description);
      refreshDataflowCharts(desc);
    }
  }

  /**
   * 本文 markdown 内の `asset:` 参照(P4b): markdown-render が出した
   * `img[data-pkc-asset-key]`(src 無し placeholder)に blob: URL を差す。
   * - **同一 key は 1 回だけ lend**(同じ asset を N 回参照しても URL は 1 本)
   * - URL は lends に登録し、次 render / 選択遷移で必ず dispose(即破棄規律)
   * - 選択が移っていたら(token 不一致)結果を捨てて即 dispose
   * - 見つからない key は `data-pkc-asset-missing` を立てる(alt が可視 fallback)
   */
  private hydrateAssetRefs(
    rootEls: HTMLElement | readonly Element[],
    token: number,
    env: { readonly allowExternalImages: boolean; readonly currentContainerId: string; readonly liveWidgets?: boolean; readonly editPreview?: boolean },
  ): Promise<void> {
    return this.tracked(this.hydrateAssetRefsInner(rootEls, token, env));
  }

  /** 本体。⚠ 呼ぶ側は `hydrateAssetRefs`(飛んでいる読み込みを数える ── 持ち越しの判定に使う)。 */
  private async hydrateAssetRefsInner(
    /** ⚠ **まとめて渡す**(P8 段⑪)── 1 根ずつ呼ぶと、同じ key を別の塊から
     *  参照しているとき **2 回借りて ObjectURL が 2 本**になる(実際に退行した)。 */
    rootEls: HTMLElement | readonly Element[],
    token: number,
    /**
     * 🔴 **囲みを描き直すのに要る 2 つ**(#444 段①)。
     *
     * ⚠ **必須にしてある**のは、tsc に**呼んでいる所を全部並べさせる**ためである
     *   ── 面ごとに呼び忘れると「本文なら出るのに、添付の説明だと出ない」という
     *   一貫性の穴になる(この file が mermaid で 1 度踏んだ形)。
     * ⚠ 値は**その面が `renderMarkdown` に渡したのと同じ物**でなければならない
     *   ── 違えると、囲みの中の画像だけが設定と逆に振る舞う。
     */
    env: { readonly allowExternalImages: boolean; readonly currentContainerId: string; readonly liveWidgets?: boolean; readonly editPreview?: boolean },
  ): Promise<void> {
    // 🔴 **囲みの中身も添付から来る**(#444 段①)── 同じ lender・同じ世代で埋める
    void this.tracked(this.hydrateFenceAssets(rootEls, token, env));
    // 🔴 **本文に書いた音・動画は、その場で聞ける**(#413 段②)── 同上
    void this.tracked(this.hydrateMediaRefs(rootEls, token));
    if (!this.assets) return;
    const assets = this.assets;
    const roots: readonly Element[] = Array.isArray(rootEls)
      ? (rootEls as readonly Element[])
      : [rootEls as Element];
    /**
     * 🔴 **本文に貼った画像も、押すと別の窓で大きく見られる**(#527、2026-08-28)。
     *
     * ⚠ 図(mermaid)だけ先に着地させたので、**画像は押しても何も起きなかった** ──
     *   user の頼みは「対象は画像だけでなく**レンダリング結果全部**」である。
     * 🔑 **印は差す前に付ける** ── `src` が入るかどうか(添付が見つかるか)と
     *   押し所であることは別の話で、`src` が無い絵は `binder` 側が弾く。
     * ⚠ 判定(読む面か)は `markViewBig` **1 か所**が持つ ── ここに条件を
     *   書き足すと、図と画像で**面ごとに違う動き**になる(§7)。
     * ⚠ **外から取り寄せる画像には付けない** ── あちらは同意の機構が別にあり、
     *   `fetch` し直すと**取り寄せが 1 回増える**(`data-pkc-asset-key` を持つ
     *   = 手元の添付だけを対象にする)。
     */
    for (const r of roots) {
      if (r instanceof HTMLImageElement && r.hasAttribute('data-pkc-asset-key'))
        markViewBig(r);
      for (const img of r.querySelectorAll<HTMLImageElement>('img[data-pkc-asset-key]'))
        markViewBig(img);
    }
    const byKey = new Map<string, HTMLImageElement[]>();
    const collect = (img: HTMLImageElement): void => {
      // ⚠ **既に差してあるものは借り直さない**(#250)── 同じ `<img>` に 2 回
      //   借りると、1 本目の URL が誰にも返されないまま生き残る(`pruneLends` は
      //   「画面から外れた」ときしか返さない)
      if (img.hasAttribute('src')) return;
      const key = img.getAttribute('data-pkc-asset-key') ?? '';
      const group = byKey.get(key);
      if (group) group.push(img);
      else byKey.set(key, [img]);
    };
    for (const r of roots) {
      if (r instanceof HTMLImageElement && r.hasAttribute('data-pkc-asset-key')) collect(r);
      for (const img of r.querySelectorAll<HTMLImageElement>('img[data-pkc-asset-key]'))
        collect(img);
    }
    if (byKey.size === 0) return;
    /**
     * 🔴 **生きている貸出を使い回す**(2026-08-18、着地前レビュー)。
     *
     * 編集中の面は打鍵のたびに塊を作り直すので、そのたびに借りると
     * **IDB 読み + `createObjectURL` が tick ごと**に走る(`lendObjectUrl` は
     * キャッシュを持たない)。⚠ 使い回した `<img>` を貸出の `els` に**足す**
     * ことが要である ── 足さないと、古い `<img>` が消えた時点で `pruneLends` が
     * 返してしまい、**画面に出ている新しい `<img>` の src が死ぬ**。
     */
    for (const [key, imgs] of [...byKey]) {
      const live = this.lends.live(key);
      if (!live) continue;
      live.els.push(...imgs);
      for (const img of imgs) {
        replaceBodyImageError(img);
        img.src = live.url!;
      }
      byKey.delete(key);
    }
    if (byKey.size === 0) return;
    await Promise.all(
      [...byKey].map(async ([key, imgs]) => {
        try {
          const lent = await assets.lend(key);
          if (token !== this.hydrateToken) {
            lent?.dispose(); // stale ── 借りた瞬間に返す(DOM は破棄済み)
            return;
          }
          if (!lent) {
            for (const img of imgs) img.setAttribute('data-pkc-asset-missing', '');
            return;
          }
          this.lends.track({ key, url: lent.url, dispose: lent.dispose, els: imgs });
          for (const img of imgs) {
            replaceBodyImageError(img);
            img.src = lent.url;
          }
        } catch {
          if (token === this.hydrateToken)
            for (const img of imgs) img.setAttribute('data-pkc-asset-missing', '');
        }
      }),
    );
  }

  /**
   * 🔴 **本文に書いた音・動画を、その場で聞ける / 見られるようにする**(#413 段②)。
   *
   * > user 要望 2026-07-16(PKC2 #922):
   * > 「録音と画面収録を**マルチメディアで埋め込め**るようにする」
   *
   * ⚠ **収録に限らない** ── 手で添付した音・動画にも効く(PKC2 のマニュアルも
   *   「手動で添付した音声・動画ファイルも同様に埋め込めます」と書いている)。
   *
   * ## なぜ「リンクの隣」なのか
   *
   * `markdown-render.ts` は `[名前](asset:鍵)` を **`href` を剥がした `<a>`**
   * (保存の導線)にする。⚠ **その `<a>` は残す** ── 器を置き換えると
   * **保存する道が消える**(片道の操作を作らない、user 指示 2026-08-23)。
   * だから**隣に置く**:字は「何のファイルか」、器は「その場で聞く」を持つ。
   *
   * ⚠ **種類は中身の MIME で決める**(名前の拡張子ではない)── 判定は
   *   `assetPreviewKind` の 1 本(添付の面と同じ関数 ── §7)。
   * ⚠ 音・動画**以外**は何もしない(PDF は添付の面で見る / それ以外は保存)。
   * ⚠ 読めない添付でも**黙って壊さない** ── リンクはそのまま残る。
   */
  private async hydrateMediaRefs(
    rootEls: HTMLElement | readonly Element[],
    token: number,
  ): Promise<void> {
    const assets = this.assets;
    if (!assets) return;
    const roots: readonly Element[] = Array.isArray(rootEls)
      ? (rootEls as readonly Element[])
      : [rootEls as Element];
    /** 鍵ごとに集める。⚠ 同じ添付を 2 回書いても、借りるのは 1 本。 */
    const byKey = new Map<string, HTMLAnchorElement[]>();
    const collect = (a: HTMLAnchorElement): void => {
      const key = a.getAttribute('data-pkc-asset-key') ?? '';
      if (key === '') return;
      const group = byKey.get(key);
      if (group) group.push(a);
      else byKey.set(key, [a]);
    };
    for (const r of roots) {
      if (r instanceof HTMLAnchorElement && r.hasAttribute('data-pkc-asset-key')) collect(r);
      for (const a of r.querySelectorAll<HTMLAnchorElement>('a[data-pkc-asset-key]')) collect(a);
    }
    if (byKey.size === 0) return;
    /**
     * 🔴 **種類は添付の登録情報で決める**(#1087)── 添付ノートの再生機(`hydratePreview`)と
     *   同じ source。Blob の `type` は空のことがあり、本文の埋め込みだけリンクのままになっていた。
     *   ⚠ 引くのは 1 回だけ(鍵ごとに全件を読まない)。引けない / 載っていないときだけ Blob の `type`。
     */
    let mimesP: Promise<ReadonlyMap<string, string> | null> | null = null;
    const mimeOf = async (key: string): Promise<string | undefined> => {
      if (!assets.listMimes) return undefined;
      mimesP ??= assets.listMimes().catch(() => null);
      return (await mimesP)?.get(key);
    };
    await Promise.all(
      [...byKey].map(async ([key, links]) => {
        try {
          /**
           * ⚠ **先に種類だけ見る** ── `lend` は ObjectURL を作るので、
           *   音・動画でないものにまで作らせない(2026-07-27「即破棄」の向き)。
           */
          const blob = await assets.getBlob(key);
          if (token !== this.hydrateToken) return;
          const metaMime = await mimeOf(key);
          if (token !== this.hydrateToken) return;
          const mime = metaMime ?? blob?.type;
          const kind = assetPreviewKind(mime);
          if (kind !== 'audio' && kind !== 'video') return;
          const lent = await assets.lend(key);
          if (!lent) return;
          // ⚠ 借りている間に別のノートへ移っていたら、**借りた瞬間に返す**
          if (token !== this.hydrateToken) {
            lent.dispose();
            return;
          }
          const placed: Element[] = [];
          for (const a of links) {
            if (!a.isConnected) continue;
            /**
             * ⚠ **同じリンクへ 2 枚目を置かない**。
             * 🔑 これは**将来のための tripwire** である ── いまの呼び側は
             *   **組み立て直した DOM にしか**この関数を通さないので、
             *   **外しても壊れない**(変異試験 R3 が SURVIVED で教えた)。
             *   承知のうえで残す:呼び側が増えて二重に通った日に、
             *   症状は「再生機が 2 枚並ぶ」という**見れば分かる形**ではなく、
             *   **借りた URL が 1 本ずつ迷子になる**形で出るからである。
             */
            if (a.nextElementSibling?.getAttribute('data-pkc-field') === BODY_MEDIA_FIELD) continue;
            const el = document.createElement(kind);
            // ⚠ **印は 2 つ** ── 探すのは `data-pkc-field`、飾るのは class
            el.setAttribute('data-pkc-field', BODY_MEDIA_FIELD);
            el.className = BODY_MEDIA_CLASS;
            el.controls = true;
            /** ⚠ **中身は開くまで読まない**(長い収録を開くたびに丸ごと運ばない)。 */
            el.preload = 'metadata';
            el.src = lent.url;
            replaceOnMediaError(el, kind, mime ?? '', '上のリンクから保存して開いてください');
            a.after(el);
            // 🔑 **設定が入なら、出口を整える鎖へ通す**(#772 段① B)
            appVoiceBoostRouter.watch(el);
            placed.push(el);
          }
          // ⚠ 1 枚も置けなかった回は**その場で返す**(誰も見ていない URL を残さない)
          if (placed.length === 0) {
            lent.dispose();
            return;
          }
          this.lends.track({ key, url: lent.url, dispose: lent.dispose, els: placed });
        } catch {
          /* 読めない添付 ── リンク(保存の導線)はそのまま残す */
        }
      }),
    );
  }

  /**
   * 🔴 **囲みの中身を添付から取って描く**(#444 段①。user 裁定 2026-08-26)。
   *
   * `markdown-render.ts` は ```` ```csv asset:k ```` を
   * `<div data-pkc-fence-asset-key="k" data-pkc-fence-asset-info="csv">` の
   * **器**にするところまでやる ── 添付は IDB に在り、markdown の描画は同期なので、
   * **埋めるのはここ**である(mermaid と同じ形)。
   *
   * ⚠ **字は憶える**(`fenceTexts`)── この面は打鍵のたびに塊を作り直すので、
   *   憶えないと **1 打鍵ごとに IDB を読む**。⚠ 憶えたものはノートが変われば捨てる
   *   (`hydrateToken` が動く ── 別のノートの字を残さない)。
   * ⚠ **読めなかったら理由を出す**(#264 段② と同じ向き)── 黙って器のままにしない。
   *   囲みに書いてあった控え(`data-pkc-fence-asset-fallback`)は**残す**。
   */
  private async hydrateFenceAssets(
    rootEls: HTMLElement | readonly Element[],
    token: number,
    env: { readonly allowExternalImages: boolean; readonly currentContainerId: string; readonly liveWidgets?: boolean; readonly editPreview?: boolean },
  ): Promise<void> {
    const roots: readonly Element[] = Array.isArray(rootEls)
      ? (rootEls as readonly Element[])
      : [rootEls as Element];
    const hosts: HTMLElement[] = [];
    for (const r of roots) {
      if (r instanceof HTMLElement && r.hasAttribute('data-pkc-fence-asset-key')) hosts.push(r);
      for (const el of r.querySelectorAll<HTMLElement>('[data-pkc-fence-asset-key]'))
        hosts.push(el);
    }
    const assets = this.assets;
    // ⚠ 中身の埋め方は付箋・章の埋め込みと**同じ 1 本**(`fence-asset-hydrate.ts`)。世代が変わったら何も触らない
    await hydrateFenceHosts({
      hosts,
      getBlob: assets ? (k) => assets.getBlob(k) : null,
      texts: this.fenceTexts,
      env,
      stale: () => token !== this.hydrateToken,
      // 🔴 **図とグラフはここでも埋める** ── `asset:` で読み込んだ mermaid が器のまま残らないように
      onReplaced: (next) => {
        this.mermaidScopes.push(...hydrateFigures(next, undefined, this.figureOpts()));
      },
    });
  }

  /**
   * 🔴 **図の塊へ渡す付帯の口**(v4.0 PR-12)── ` ```3d ` の `model: "asset:鍵"` を、この面の添付の貸し出し
   * (`this.assets`)から引く。⚠ 種類は添付の登録情報(`listMimes`)を先に見る(Blob の `type` は空のことがある)。
   */
  /**
   * 🔴 **読む面の図の口**(v4.1 PR-8)── `figureOpts` に、スクロール連動グラフ(`"bind"`)が読む本文・lid・スクロールの器を足す。
   * ⚠ 本文は**読むたびに引く**: このノートで最後に描き始めた本文(`readingBody`)。
   *   保存して本文の塊が差し替わると、見張りが今の 1 通を送り直すので、同じ場所にいてもその場で作り直す(グラフの塊は差し替わらない)。
   * ⚠ 読む面だけが渡す ── 埋め込み・編集のプレビューでは連動の見張りを張らない。
   */
  private readFigureOpts(lid: string, body: string): HydrateGpuChartOptions {
    return {
      ...this.figureOpts(),
      noteLid: lid,
      scrollRoot: this.scroller,
      // 🔑 別ウィンドウの題名(PR-9)── 今出している題名の字を読む(題名の正本は描いた見出し)
      getNoteTitle: () => this.titleEl?.textContent ?? null,
      getNoteBody: () => {
        const r = this.readingBody;
        if (r !== null && r.lid === lid) return r.body;
        return this.bodyHost?.getAttribute(PAINTED_ATTR) === lid && this.paintedBody !== null ? this.paintedBody : body;
      },
    };
  }

  /**
   * 🔴 **編集の面(1 画面・2 ペインの下見)の図の口**(#2138 ①)── ノート内データフローのグラフは**いま書いている原文**から引く。
   * ⚠ 直す前は `sqlEmbeds.currentBody()`(= 編集に入った時点の本文)を読んでいたので、編集中に「表をグラフにする」で付けた名前が
   *   見えず、入れたばかりのグラフが「データセット『表1』が見つかりません」になった(実ブラウザで再現)。
   * ⚠ 埋め込み SQL の答え(`sqlEmbeds.sync`)の鍵は今までどおり保存済みの本文(引く相手が保存済みのノートだから)── 変えるのはグラフの本文だけ。
   */
  private editFigureOpts(draft: () => string): Hydrate3dOptions & HydrateGpuChartOptions {
    return { ...this.figureOpts(), getDataflowBody: draft };
  }

  private figureOpts(): Hydrate3dOptions & HydrateGpuChartOptions {
    // 🔴 ノート内データフローのグラフ(v4.2 PR-4)── ` ```sql view= ` の下見と同じ評価器・同じ本文を引く
    const dataflow: HydrateGpuChartOptions = {
      getDataflowEngine: () => this.sqlEmbeds.dataflowEngine(),
      getDataflowBody: () => this.sqlEmbeds.currentBody(),
    };
    const assets = this.assets;
    if (!assets) return dataflow;
    return {
      ...dataflow,
      getAssetBlob: async (key) => {
        const blob = await assets.getBlob(key);
        if (!blob) return null;
        const mime = assets.listMimes ? (await assets.listMimes().catch(() => null))?.get(key) : undefined;
        return mime === undefined ? { blob } : { blob, mime };
      },
    };
  }

  /**
   * preview の非同期注入。ObjectURL は lends に登録し、次 render で必ず dispose
   * (表示中だけ生きる ── 即破棄規律)。選択が移っていたら結果を捨てて即 dispose。
   */
  private async hydratePreview(
    host: HTMLElement,
    assetKey: string,
    mime: string,
    fileName: string,
    token: number,
  ): Promise<void> {
    const assets = this.assets!;
    const missing = (): void => {
      const p = document.createElement('p');
      p.setAttribute('data-pkc-asset-missing', '');
      p.textContent = '添付の中身が見つかりません';
      host.append(p);
    };
    try {
      // ⚠ 見せ方の判定は `features/asset/asset-preview-kind.ts` の 1 本だけを使う
      //    (別窓の側と同じ規則 ── 片方だけ PDF を知っている状態を作らない)
      // 🔑 名前も渡す ── `.obj` / ASCII の `.stl` は `text/plain`、`.glb` は種類なしで登録されうる(PR-12)
      let kind = assetPreviewKind(mime, fileName);
      if (kind === 'model3d') {
        /**
         * 🔴 **3D モデルはその場の 3D ビューアで見る**(v4.0 PR-12)。描くのは共通の `mount3dViewer`
         * (` ```3d ` と同じ 1 本)。Three.js は描画面が見えて最初の 1 コマを描くときに初めて読む。
         * ⚠ 上の「添付をダウンロード」はそのまま残す(片道の操作を作らない)。
         * ⚠ 後始末は器と同じ寿命(`lends` ── 次の描画・ノートの切替で `dispose()` が走る)。
         */
        const model = await resolveSceneModel(assetKey, async (k) => {
          const blob = await assets.getBlob(k);
          return blob ? { blob, mime, name: fileName } : null;
        });
        if (token !== this.hydrateToken) return;
        if (typeof model === 'string') return missing();
        const viewer = mount3dViewer(host, { kind: 'model', model: model });
        viewer.element.setAttribute('data-pkc-field', 'attachment-3d');
        this.lends.track({ key: null, url: null, dispose: () => viewer.dispose(), els: [host] });
        return;
      }
      /** 🔴 中身で言い当てた種類(#1220)。`null` = 登録された種類のまま。 */
      let retype: { kind: 'image' | 'pdf'; mime: string; blob: Blob } | null = null;
      if (kind === 'text') {
        const blob = await assets.getBlob(assetKey);
        if (token !== this.hydrateToken) return; // stale ── DOM は既に破棄済み
        if (!blob) return missing();
        /**
         * 🔴 **字として出す前に、中身を見る**(#1220)。
         *
         * ⚠ 種類(mime)は**取り込む側が名乗らせた値**で、bytes の持ち主が言った物ではない
         *   (自動操作が PDF に `text/plain` と渡すと、`%PDF-1.7 %äüöß …` が画面に出ていた)。
         *   見るのは先頭の塊だけ(全量を heap に読まない)。判定は
         *   `features/asset/sniff-text.ts` の 1 本。
         */
        const truncated = blob.size > 200_000;
        const head = new Uint8Array(await blob.slice(0, 200_000).arrayBuffer());
        if (token !== this.hydrateToken) return;
        const sniff = sniffText(head, truncated);
        if (sniff.kind === 'text') {
          const pre = document.createElement('pre');
          pre.setAttribute('data-pkc-field', 'attachment-text');
          pre.textContent = truncated ? `${sniff.text}\n…(先頭 200KB のみ表示)` : sniff.text;
          host.append(pre);
          return;
        }
        // 字ではなかった ── 印で分かった種類は**本来の枝**へ回す(回せなければ断り)
        const route = sniffedPreview(sniff.guess);
        kind = route === null ? null : route.kind;
        if (route !== null) retype = { ...route, blob };
      }
      if (!kind) {
        /**
         * 🔴 **出せないことを言う**(2026-08-06。user 報告 minor
         * 「preview を持たない添付は何も出ない」)。
         *
         * 直す前はここが黙って `return` で、器が**空のまま**残っていた ──
         * 画面には題名と操作だけが並び、**中身が空なのか出せないのかが
         * 区別できなかった**(「壊れている」と読まれる)。
         * ⚠ 次にどうすればよいかを書く ── この種類は上の**ダウンロード**で開く。
         * ⚠ `isAppMime`(HTML)はここへ来る ── そちらは**起動**があるので言い方を分ける。
         * 🔑 **字でなかった `text/*` もここへ落ちる**(#1220)── 同じ断り文を使う。
         */
        const p = document.createElement('p');
        p.setAttribute('data-pkc-field', 'attachment-no-preview');
        /**
         * 🔴 **Office で開ける種類は、「ダウンロードして開いてください」へ案内しない**(#1363)。
         * ⚠ 上に「Office で開く」(または入れるボタン)が出ているのに、字だけが
         *   ダウンロードを指すと、user は**目の前の入口を見落とす**。
         * ⚠ `setup` のとき入口は**ボタンではなく理由の 1 行**で、「Office 表示を使えるようにする」
         *   という字は**画面のどこにも出ない**(`office-entry-view.ts` が出すのは `reason`)──
         *   無い字を案内しない(CLAUDE.md §1「押してください」と書いた物が実在するか)。
         *   だから場所(システム → 保存領域 → Office 表示。マニュアルと同じ)で案内する。
         * 🔑 何を出しているかは `officeEntryOf`(入口のボタンと同じ答え)から引く ──
         *   `open` / `setup` 以外(`unsupported` / `none`)は入口が出ないので今までの字のまま。
         */
        const office = officeEntryOf(fileName, mime).kind;
        p.textContent = isAppMime(mime)
          ? 'この種類のファイルは画面に出せません。上の「アプリを開く」で開けます(ダウンロードしても開けます)'
          : office === 'open'
            ? 'この種類は画面に出せません。上の「Office で開く」で開けます(ダウンロードしても開けます)'
            : office === 'setup'
              ? 'この種類は画面に出せません。システム → 保存領域 → Office 表示 で一式を取り込むと開けます(ダウンロードしても開けます)'
              : 'この種類は画面に出せません。上の「添付をダウンロード」で保存して開いてください';
        host.append(p);
        /**
         * 🔴 **取り込む場所へ 1 回で行く**(依頼 61-2。Gemini 裁定 2026-10-13 = 推薦どおり)。
         * ⚠ 場所の言葉(システム → 保存領域 → Office 表示)だけだと、user は 3 段たどる ──
         *   一式が入っていない `setup` のときだけ、押せる入口を添える。
         */
        if (office === 'setup') {
          const go = document.createElement('button');
          go.type = 'button';
          go.setAttribute('data-pkc-action', 'open-system-office');
          go.setAttribute('data-pkc-field', 'attachment-open-system-office');
          go.textContent = 'システムを開く';
          go.title = 'システム → 保存領域 → Office 表示 を開きます';
          host.append(go);
        }
        return;
      }
      /**
       * 🔴 **登録の種類が違っていた添付は、言い当てた種類で借り直す**(#1220)。
       *
       * ⚠ `lend` が作る URL は**登録された種類**(`text/plain`)を持つので、そのまま
       *   `<object type="application/pdf">` へ渡しても、ブラウザは**文字として開く**
       *   (resource の種類が type 属性に勝つ)。Blob を**種類だけ付け替えて**新しい URL にする
       *   (`new Blob([blob])` は中身を複製しない ── ゼロコピー)。
       * ⚠ revoke は表示の寿命終端(`lends.track` の dispose)── 他の借りと同じ規律。
       */
      let lent: { url: string; dispose: () => void } | null;
      if (retype !== null) {
        const url = URL.createObjectURL(new Blob([retype.blob], { type: retype.mime }));
        lent = { url, dispose: () => URL.revokeObjectURL(url) };
      } else {
        lent = await assets.lend(assetKey);
      }
      if (token !== this.hydrateToken) {
        lent?.dispose(); // stale ── 借りた瞬間に返す
        return;
      }
      if (!lent) return missing();
      // 添付の preview は器ごと作り直す(`disposeLends()` が先に走る)ので、
      // 器そのものを持たせておけば「器が外れたら返す」で同じ規則に乗る
      this.lends.track({ key: null, url: null, dispose: lent.dispose, els: [host] });
      if (kind === 'image') {
        const img = document.createElement('img');
        img.setAttribute('data-pkc-field', 'attachment-media');
        img.src = lent.url;
        // 🔴 読めない形式(.heic など)は壊れた画像で終わらせず、理由を 1 行出す(#1087)
        replaceOnMediaError(img, 'image', retype?.mime ?? mime);
        /**
         * 🔴 **読み込めたら、縦横の大きさを先頭の 1 行に足す**(#1163 依頼 85-2。推薦 A ──「4000×3000」)。
         * ⚠ 読み込んだ後にしか分からないので、出るのは読み込み後。SVG は大きさを持たない(既定の 300×150 が返る)ので足さない。
         * ⚠ 選択が移った後に来た load は捨てる(`token`)── 別の添付の行を書き換えない。
         */
        if ((retype?.mime ?? mime) !== 'image/svg+xml') {
          img.addEventListener('load', () => {
            if (token !== this.hydrateToken) return;
            const { naturalWidth: w, naturalHeight: h } = img;
            if (w <= 0 || h <= 0) return;
            const label = host.parentElement?.querySelector(
              ':scope > [data-pkc-field="attachment-info"] > span',
            );
            if (label && !label.hasAttribute('data-pkc-dimensions')) {
              label.setAttribute('data-pkc-dimensions', `${w}x${h}`);
              label.textContent += ` — ${w}×${h}`;
            }
          });
        }
        host.append(img);
      } else if (kind === 'video' || kind === 'audio') {
        const media = document.createElement(kind);
        media.setAttribute('data-pkc-field', 'attachment-media');
        media.controls = true;
        media.src = lent.url;
        replaceOnMediaError(media, kind, mime);
        host.append(media);
        // 🔴 音だけ貼り付く(`app.css`)── その高さを、見出しへ飛ぶ余白へ渡す(#1232 段 b)
        if (kind === 'audio') {
          this.playerHeightWatch?.disconnect();
          this.playerHeightWatch = this.watchHeight(host, '--pkc-sticky-player-h');
        }
        // 🔑 **本文の再生機と同じ扱いにする**(#772 段① B)── 片方だけ整うと、
        //   同じ音が場所で違って聞こえる
        appVoiceBoostRouter.watch(media);
      } else {
        /**
         * 🔴 **PDF はブラウザ内蔵ビューアに委ねる**(依存を足さない)。
         * ⚠ **寸法は CSS で与える**(`app.css` の `object[data-pkc-field=…]`)──
         * `<object>` は固有寸法を持たないので、`img` と規則を共用すると
         * **既定の 300×150** で描かれる。2026-08-15 に user 報告で露見した症状が
         * これで、実測 302×152(器は 925×626 空いていた)。
         * ⚠ **`sandbox` は付けない**(`<object>` は script を実行しない)。
         */
        const obj = document.createElement('object');
        obj.setAttribute('data-pkc-field', 'attachment-media');
        obj.setAttribute('data-pkc-preview', 'pdf');
        obj.type = 'application/pdf';
        obj.data = lent.url;
        /**
         * 🔑 **出せなかったときに空白を残さない**(PKC2 の判断を採る)──
         * `<object>` の fallback 検出はブラウザ差が大きく当てにならないので、
         * **中に断り文を置いて**ブラウザ自身に出させる。
         * ⚠ ダウンロードの導線は上に常に在るので、そこへ案内する。
         */
        /**
         * ⚠ **`attachment-no-preview` と別の名前にする** ── あちらは
         * 「この種類は出せない」、こちらは「出せる種類だが、この browser が
         * 出せない」で**意味が違う**。同じ名前にすると、片方を見る test が
         * もう片方に満たされて空振りする(CLAUDE.md §1)。
         */
        const note = document.createElement('p');
        note.setAttribute('data-pkc-field', 'attachment-pdf-fallback');
        note.textContent =
          'お使いのブラウザは PDF を画面に出せません。上の「添付をダウンロード」で保存して開いてください';
        obj.append(note);
        host.append(obj);
      }
    } catch {
      if (token === this.hydrateToken) missing();
    }
  }
}

/**
 * 畳んだことを言う 1 行(#1220)。⚠ 1 面にも 2 列にも**同じ要素**を置く(字は 1 か所)。
 * 押せる物は置かない ── 畳んだ行へ戻る道は無く、説明だけが書けることを伝える。
 */
function foldNote(): HTMLElement {
  const p = document.createElement('p');
  p.setAttribute('data-pkc-field', ATTACHMENT_FOLD_FIELD);
  p.textContent = ATTACHMENT_FOLD_NOTE;
  return p;
}

/**
 * その版と 1 つ新しい版のちがいを短く出す(#398 段①)。`+` = この版にだけある行 / `−` = 1 つ新しい版にだけある行。
 *
 * > user の物語: 履歴に**同じ題名が 3 つ**並び、日時しか手がかりが無い。
 *
 * ⚠ **数えられない版では何も出さない**(全文で持っている版)── `0` と書くと
 *   「変わっていない」という**嘘**になる。`null` と `0` を潰さない。
 */
function diffBadge(added: number | null, removed: number | null): HTMLElement | null {
  if (added === null || removed === null) return null;
  const span = document.createElement('span');
  span.setAttribute('data-pkc-field', 'revision-delta');
  span.textContent = `+${added} −${removed}`;
  // ⚠ **何との比較かを書く**(数字だけだと、今の本文との差だと読まれる)
  // ⚠ **向きは開いた見出しと同じ**(`+` = この版にだけある行 = 戻すと戻る行)
  span.title = '1 つ新しい版とくらべます(+ はこの版にだけある行 / − は 1 つ新しい版にだけある行)';
  return span;
}

/** 履歴の版 1 件(見出し・選択肢の字に使う分だけ)。 */
interface HistoryItemLike {
  id: string;
  revOrder: number;
  createdAt: string | null;
}

/** 版を名指しする字: `版 7(2026-08-22 10:31)`。日時が無ければ `版 7`。 */
function revName(it: HistoryItemLike): string {
  const st = shortStamp(it.createdAt);
  return st === null ? `版 ${it.revOrder}` : `版 ${it.revOrder}(${st})`;
}

/**
 * 🔴 **戻す前に中身を見る**(#398 段②)。🔴 **くらべる相手を選べる + 左右に並べる**(#1231 段①)。
 *
 * ⚠ **読み取り専用**である ── ここに編集の口を作ると、保存したのがどちらの
 *   本文なのか user から見えなくなる(行ごとの → ← も作らない。🟣 Gemini 裁定 2026-10-02 Q1 = 見るだけ)。
 * ⚠ 既定の相手は **disk で確認できている本文**(`persisted`)── 画面の draft と
 *   比べると「保存していない字」がちがいとして出る。
 * 🔑 左 = 相手 / 右 = **この版**(主役)。`diffRows(相手, この版)` なので、`−` = 相手にだけ在る行(左)、
 *   `+` = この版にだけ在る行(右)。
 *
 * @param currentBody 既定の相手(`null` = 読めていない → `current` のときは何も出さない)
 * @param items 履歴の全件(相手に選べる版の一覧と、相手の名前に使う)
 * @param linked そのノートが PC のファイルと結びついているか(`file` の選択肢を出すか)
 */
function renderRevisionDiff(
  preview: NonNullable<AppState['revisionPreview']>,
  currentBody: string | null,
  items: readonly HistoryItemLike[],
  linked: boolean,
): HTMLElement | null {
  const compare = preview.compare;
  const box = document.createElement('div');
  box.setAttribute('data-pkc-field', 'revision-diff');

  // ── 相手の名前 / 中身(読めていなければ `text: null` と、その理由の字)
  let other: { name: string; same: string; text: string | null; note: string | null };
  if (compare.kind === 'current') {
    if (currentBody === null) return null;
    other = { name: 'いまの本文', same: 'いまの本文と同じです', text: currentBody, note: null };
  } else if (compare.kind === 'rev') {
    const it = items.find((x) => x.id === compare.revId);
    const name = it === undefined ? 'その版' : revName(it);
    const load = compare.load;
    other = {
      name,
      same: 'その版と同じです',
      text: load.state === 'loaded' ? load.text : null,
      note:
        load.state === 'loading'
          ? '読んでいます…'
          : load.state === 'failed'
            ? 'その版の本文を読めませんでした(1 つのノートの版は 100 件までで、超えると古い版から消えます)'
            : null,
    };
  } else {
    const load = compare.load;
    other = {
      name: 'PC のファイル',
      same: 'PC のファイルと同じです',
      text: load.state === 'loaded' ? load.text : null,
      // ⚠ 読めなかったのを「同じ」「違いはありません」と言わない
      note:
        load.state === 'loading'
          ? '読んでいます…'
          : load.state === 'failed'
            ? // 🔴 大きすぎて読まなかったときは、そう言う(「読めませんでした」だと壊れたように聞こえる)
              load.tooLarge === true
              ? DIFF_FILE_TOO_LARGE_NOTE
              : 'ファイルを読めませんでした'
            : null,
    };
  }

  const head = document.createElement('div');
  const label = document.createElement('span');
  label.setAttribute('data-pkc-field', 'revision-diff-summary');
  // 🔑 行の比較は 1 回だけ(#1087)── 総量の字と左右の差分の両方がこの 1 回から出る
  const summary = other.text === null ? null : diffSummary(other.text, preview.body);
  if (summary !== null) {
    // ⚠ 左 = 相手 → 右 = この版
    const counts = summary;
    label.textContent =
      counts.added === 0 && counts.removed === 0
        ? other.same
        : `${other.name}とのちがい: +${counts.added} −${counts.removed}`;
    // 🔴 数字の凡例(#1087)。履歴の行(`revisionDelta`)と同じ向き ── + は見ている版にだけある行 / − は比べている相手にだけある行
    if (counts.added !== 0 || counts.removed !== 0)
      label.title = `+ はこの版にだけある行 / − は${other.name}にだけある行`;
  } else {
    label.textContent = other.note ?? '';
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('data-pkc-action', 'hide-revision-preview');
  close.textContent = 'この版を閉じる';
  head.append(label, close);
  box.append(head);

  // ── くらべる相手(E の仕分け: 閉じた選択肢を 1 つ選ぶ。値 = current / rev:<id> / file)
  const pick = document.createElement('div');
  const pickLabel = document.createElement('label');
  pickLabel.append('比較先 ');
  const select = document.createElement('select');
  select.setAttribute('data-pkc-action', 'set-revision-compare');
  select.setAttribute('data-pkc-field', 'revision-compare');
  const addOption = (value: string, text: string): void => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    select.append(o);
  };
  addOption('current', 'いまの本文');
  // ⚠ 見ている版そのものとは比べない(同じ物どうしで「同じです」と出るだけ)
  // 🔴 並びは「いまの本文」→ 版の新しい順(依頼 68-3)。⚠ 一覧の並びに頼らず、版の通し番号で明示する
  for (const it of [...items].sort((a, b) => b.revOrder - a.revOrder))
    if (it.id !== preview.revId) addOption(`rev:${it.id}`, revName(it));
  // ⚠ PC のファイルは**結びついているノートだけ**(無いのに出すと、押しても読めない dead click)
  if (linked) addOption('file', 'PC のファイル');
  select.value =
    compare.kind === 'current' ? 'current' : compare.kind === 'rev' ? `rev:${compare.revId}` : 'file';
  pickLabel.append(select);
  pick.append(pickLabel);
  box.append(pick);

  if (summary === null) return box;

  // ── 左右に並べた差分(同じ行は同じ高さ。狭いときは CSS が 1 列へ戻す)
  const cols = document.createElement('div');
  cols.setAttribute('data-pkc-field', 'revision-diff-cols');
  const left = document.createElement('span');
  left.textContent = other.name;
  const right = document.createElement('span');
  right.textContent = 'この版';
  cols.append(left, right);
  box.append(cols);
  const list = document.createElement('ul');
  list.setAttribute('data-pkc-diff-layout', 'side');
  for (const row of sideRows(summary.rows)) list.append(...sideRowEls(row));
  box.append(list);
  return box;
}

/** 履歴 panel(P5b)。開いた時点のスナップショット ── 復元・選択遷移で畳まれる。 */
function renderHistoryPanel(
  items: readonly {
    id: string;
    revOrder: number;
    createdAt: string | null;
    title: string | null;
    added: number | null;
    removed: number | null;
  }[],
  /** 開いている版(#398 段②)。⚠ その行の下にだけ差分を置く。 */
  preview: NonNullable<AppState['revisionPreview']> | null,
  /** 既定の相手 ── **disk で確認できている本文**(draft ではない)。 */
  currentBody: string | null,
  /** そのノートが PC のファイルと結びついているか(`くらべる相手` に PC のファイルを出すか。#1231 段①)。 */
  linked: boolean,
): HTMLElement {
  const panel = document.createElement('div');
  panel.setAttribute('data-pkc-field', 'history-panel');
  const head = document.createElement('div');
  const label = document.createElement('span');
  label.textContent = items.length === 0 ? '履歴はありません' : `履歴 ${items.length} 件`;
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('data-pkc-action', 'hide-history');
  close.textContent = '履歴を閉じる';
  head.append(label, close);
  panel.append(head);
  const list = document.createElement('ul');
  for (const item of items) {
    const li = document.createElement('li');
    li.setAttribute('data-pkc-rev-order', String(item.revOrder));
    /**
     * 🔴 **行そのものを押すと中身が出る**(#398 段②)。
     *
     * ⚠ 復元ボタンとは**別の口**にする ── 同じ物にすると「見るつもりが戻った」
     *   が起きる(戻せはするが、履歴に 1 件積まれて手がかりがさらに埋まる)。
     * ⚠ `<button>` にする ── `<li>` に click を付けると**キーボードで押せない**。
     */
    const open = document.createElement('button');
    open.type = 'button';
    open.setAttribute('data-pkc-action', 'preview-revision');
    open.setAttribute('data-pkc-rev-id', item.id);
    open.setAttribute('data-pkc-field', 'revision-open');
    open.setAttribute(
      'aria-expanded',
      preview?.revId === item.id ? 'true' : 'false',
    );
    open.title = 'この版の中身を、いまの本文とくらべて見ます(戻しません)';
    const text = document.createElement('span');
    // 🔴 日時は端末の時刻で(DB の字は UTC ── `formatStoredStamp`)
    // 🔑 「版 N」で書く(比較先の欄・差分の見出しと同じ呼び方 ── #1087 の見直し 2026-10-13。直す前は行だけ「#N」)
    text.textContent = `版 ${item.revOrder} ${formatStoredStamp(item.createdAt)} ${item.title ?? '(無題)'}`;
    open.append(text);
    const badge = diffBadge(item.added, item.removed);
    if (badge) open.append(badge);
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.setAttribute('data-pkc-action', 'restore-revision');
    restore.setAttribute('data-pkc-rev-id', item.id);
    restore.textContent = 'この版に戻す';
    li.append(open, restore);
    // ⚠ **その行の下に置く** ── 一覧の外に出すと、どの版の差分か分からなくなる
    if (preview?.revId === item.id) {
      const diff = renderRevisionDiff(preview, currentBody, items, linked);
      if (diff !== null) li.append(diff);
    }
    list.append(li);
  }
  panel.append(list);
  return panel;
}


/**
 * ランチャーのタイル設定(P8 段⑭)。
 *
 * 🔴 **PKC3 の中からタイルを作れなかった**のを塞ぐ。元データは添付の
 * frontmatter(`registered_as_app` / `app_group` / `app_icon`)に在るのに、
 * 書く導線が PKC2 の取込しか無かった ── PKC3 だけの user は、HTML を添付しても
 * ランチャーに 1 枚も並べられない。
 *
 * ⚠ **汎用の frontmatter エディタは作らない**。ここに要るのは 3 つだけで、
 * 汎用にすると「何を書いていいか分からない欄」になる。
 */
function appTileControls(
  rawBody: string,
  mime: string,
  lid: string,
  groupNames: readonly string[] = [],
): HTMLElement | null {
  const fm = parseFrontmatter(rawBody).meta;
  /**
   * 🔴 **URL のタイルも受ける**(#856 段①)── `attachment.launcher_url` が在れば、
   * mime を持たなくても**すでにアプリの一覧に出ている**(`tiles.ts` の `tileFrom`)。
   */
  const byUrl = typeof fm['attachment.launcher_url'] === 'string';
  // ⚠ どちらでもない添付(画像 / PDF 等)には**何も出さない**(押せない欄を並べない)
  if (!byUrl && !isAppMime(mime)) return null;
  const box = document.createElement('div');
  box.setAttribute('data-pkc-field', 'app-tile-controls');

  /**
   * 🔴 **URL のタイルには「登録」のチェックを出さない**(#856 段①、2026-09-12。
   * user 指示「**自分で追加したアプリのアイコン設定したい**」)。
   *
   * ⚠ 直す前は**チェックを入れるまで中の設定が出なかった**ので、
   *   「リンクを追加」で作ったタイルに絵を付ける道が**画面から見えなかった**。
   * 🔴 そして**チェックを出すほうが害が大きい** ── `tiles.ts` は
   *   `if (!registered && url === undefined) return null;` なので、
   *   **URL が書いてあればチェックと無関係にタイルになる**。つまりチェックを
   *   外しても**タイルは消えない**のに、字は「登録を外した」と読める
   *   = **無言の dead click**(この repo がいちばん嫌う形)。
   * 🔑 **動線は 1 つも減らない** ── チェックを入れて書かれる
   *   `registered_as_app: true` は、URL タイルでは**何も変えない**値である
   *   (タイルを消すのはノートごと消すこと。そこは変えていない)。
   * ⚠ 添付の HTML(本当に登録が要るもの)の画面は **1 ドットも変わらない**。
   */
  if (byUrl) {
    const why = document.createElement('p');
    why.setAttribute('data-pkc-field', 'app-tile-why');
    // ⚠ 文言は**起きていること**で書く(user 指示 2026-08-21)
    // 🔑 外す道も言う(タイルを消すのはノートごと消すこと ── 片道にしない)
    why.textContent =
      'アドレスが書いてあるので、アプリの一覧に出ています(一覧から外すには、このノートをゴミ箱へ移してください)';
    box.append(why);
  } else {
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.setAttribute('data-pkc-action', 'toggle-app-tile');
    check.setAttribute('data-pkc-field', 'app-register');
    markTargetLid(check, lid);
    check.checked = fm['attachment.registered_as_app'] === true;
    check.defaultChecked = check.checked; // 断られたときの戻し先(binder の revertIfRefused)
    const text = document.createElement('span');
    text.textContent = 'アプリとして登録';
    label.append(check, text);
    box.append(label);

    // ⚠ 登録していないときは中の設定を出さない(押せない欄を並べない)
    if (!check.checked) return box;
  }

  const field = (
    name: string,
    action: string,
    heading: string,
    placeholder: string,
    value: unknown,
    size: number,
    candidates: readonly string[] = [],
  ): void => {
    // 🔴 見出しを付ける(依頼 83-5)── 字を入れると案内(placeholder)は消えるので、何の欄か分からなくなっていた
    const label = document.createElement('label');
    const head = document.createElement('span');
    head.textContent = heading;
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-pkc-action', action);
    input.setAttribute('data-pkc-field', name);
    markTargetLid(input, lid);
    input.placeholder = placeholder;
    input.size = size;
    input.value = typeof value === 'string' ? value : '';
    input.defaultValue = input.value; // 断られたときの戻し先(binder の revertIfRefused)
    label.append(head, input);
    /**
     * 🔴 **候補は近道であって、打てる語の一覧ではない**(依頼 83-2 B)── `<datalist>` は打った字をそのまま通す
     *   (新しいグループも作れる)。今あるグループ名を出して、打ち間違いで別のグループができるのを防ぐ。
     */
    if (candidates.length > 0) {
      const list = document.createElement('datalist');
      list.id = `pkc-app-${name}-candidates-${lid}`;
      for (const c of candidates) {
        const opt = document.createElement('option');
        opt.value = c;
        list.append(opt);
      }
      input.setAttribute('list', list.id);
      label.append(list);
    }
    box.append(label);
  };
  // 🔴 見出し + 案内(依頼 83-5。Gemini の回答「推薦どおり」= A)。⚠ 「名前順に並びます」は、並べ替えたグループが
  //    名前順にならないことと食い違っていたので外した
  field('app-group', 'set-app-group', 'グループ', '例: 資料', fm['attachment.app_group'], 16, groupNames);
  field('app-icon', 'set-app-icon', 'アイコン', '絵文字、または下の一覧から選ぶ', fm['attachment.app_icon'], 8);
  /**
   * 🔴 **リンク先の印を取り込む**(#856 段②。user 裁定 2026-09-12)。
   *
   * ⚠ **アドレスの在るタイルにだけ出す** ── 添付の HTML には取りに行く先が無い。
   * 🔑 **絵の一覧のすぐ上に置く** ── 取れなかったときの逃げ道
   *   (絵を選ぶ)が**同じ画面に在る**ようにする、というのが裁定の要である。
   * ⚠ 押すまで 1 バイトも通信しない ── 押した後どうなるかは `binder.ts` が持つ。
   */
  if (byUrl) {
    const adopt = document.createElement('button');
    adopt.type = 'button';
    adopt.setAttribute('data-pkc-action', 'adopt-link-icon');
    adopt.setAttribute('data-pkc-field', 'adopt-link-icon');
    markTargetLid(adopt, lid);
    adopt.textContent = 'リンク先のアイコンを取り込む';
    // ⚠ 押す前に**何が起きるか**を言う(勝手に外へ出ないことを、押す前に伝える)
    adopt.title = '押したときに 1 回だけ、そのサイトへ取りに行きます';
    box.append(adopt);
  }
  /**
   * 🔴 **手元の画像をアイコンにする**(#856 段③)── どのタイルにも出す(アドレスの無い HTML のアプリにも)。
   * ⚠ 通信しない。選んだ画像は端末の中に置くだけ。選ぶ欄は shell に 1 つだけ常設してある。
   */
  const pickFile = document.createElement('button');
  pickFile.type = 'button';
  pickFile.setAttribute('data-pkc-action', 'pick-icon-file');
  pickFile.setAttribute('data-pkc-field', 'pick-icon-file');
  markTargetLid(pickFile, lid);
  pickFile.textContent = '画像を選んでアイコンにする';
  pickFile.title = '手元の画像(2 MB まで)をこのアプリのアイコンにします。通信はしません';
  box.append(pickFile);
  box.append(appIconPick(fm['attachment.app_icon'], lid));
  return box;
}

/**
 * 🔴 **絵の一覧は畳んでおく。ただし既に選んであるときは開く**
 * (#770 ④。user 裁定 2026-09-13)。
 *
 * ## なぜ
 *
 * ⚠ 直す前、この欄には **50 個(「なし」+ 49)が常に並んでいた** ── 添付の設定は
 *   「名前 / 登録 / グループ / アイコン」を触りに来る所なのに、**その下の絵の表が
 *   面の大半を占めて**いた(補助的な物が主の作業領域を奪っている)。
 * 🔑 同じ表を出す他の 2 か所(本文へ図案を挿す / グループの目印を選ぶ)は
 *   **押すまで出ない小窓**で、ここだけが出っぱなしだった。
 *
 * ## ⚠ なぜ小窓にしないか
 *
 * 小窓にすると**設定を触っている最中に別の窓が重なり、いま触っている欄が隠れる**。
 * 🔑 だから畳むだけにする(`<details>`。`render/query.ts` に前例が在る)。
 *
 * ## 🔑 既に選んであるときは開く
 *
 * ⚠ 畳んだままにすると「**いま何を選んでいるか**」が隠れる ── 選んだ絵は
 *   枠と地で示しているので、畳むとその印ごと見えなくなる。
 * ⚠ **開き方を憶えない**(user が開いた状態を覚える仕掛けは置かない)── 覚えると
 *   「選んでいないのに開いている」状態が生まれ、**畳んだ理由が消える**。
 *   🔑 代わりに**選べば開いたままになる**(選んだ瞬間 `current` が埋まる)。
 */
function appIconPick(current: unknown, lid: string): HTMLElement {
  const now = typeof current === 'string' ? current.trim() : '';
  const box = document.createElement('details');
  box.setAttribute('data-pkc-field', 'app-icon-pick');
  box.open = now !== '';
  const head = document.createElement('summary');
  /**
   * ⚠ **件数を書く**(「アイコンから選ぶ」だけにしない)── 開く前に「どれだけ出るか」が
   *   分かると、押すかどうかを決められる。
   * 🔑 数は表を組む file から採る ── 字で書くと、絵を 1 つ足した日に嘘になる。
   */
  head.textContent = `アイコンから選ぶ(${ICON_CHOICE_COUNT})`;
  box.append(head, appIconPalette(current, lid));
  return box;
}

/**
 * 🔴 **目印を絵から選ぶ**(#770 段②、2026-09-12)。
 *
 * > user 要望 2026-09-07:「**アプリで使えるアイコンにも使用したい /
 * > なので、アイコン入力の補助としてパレット機能も欲しい**」
 *
 * ## ⚠ 上の欄は**消さない**
 *
 * 🔑 選ぶ口は**隣に足す**。欄を置き換えると「**絵文字を直に貼る**」道が消える ──
 *   記法や口を減らすのは user の動線を減らすことである(user 裁定 2026-08-07)。
 *   ⚠ いま 🧮 を書いている人の画面は **1 ドットも変わらない**。
 *
 * ## 🔑 表そのものは共有の 1 本(2026-09-13)
 *
 * ⚠ 段② で**グループの見出しにも**目印を置けるようにしたので、同じ表を出す所が
 *   2 つになった ── 器を `render/icon-palette.ts` へ取り出し、**出口だけここが付ける**
 *   (`data-pkc-action="pick-app-icon"` を binder が受ける)。
 */
function appIconPalette(current: unknown, lid: string): HTMLElement {
  return buildIconPalette({
    current: typeof current === 'string' ? current : '',
    field: 'app-icon-palette',
    ariaLabel: 'タイルのアイコンを選ぶ',
    each: (btn) => {
      btn.setAttribute('data-pkc-action', 'pick-app-icon');
      // 🔴 **絵の 1 つ 1 つが効く先を持つ**(#848)── 表は留めた枠にも出る
      markTargetLid(btn, lid);
    },
  });
}

