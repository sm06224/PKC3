// 見た目(P7b 段⑨)。⚠ **ここから import する**のが唯一の入り口 ── index.html に
// `<link>` を書くと Vite の hash 付き出力に乗らず、SW の precache 一覧からも外れる
import { currentWidgetTheme, installWidgetBridge, remountAssetWidgets, routeWidgetBlocked, setWidgetNoteHost, widgetPermissionGate } from '@adapter/ui/render/widget-bridge';
import { listWidgetNoteAssets, widgetAttachLanded, widgetNoteAssetKeys } from '@adapter/platform/widget-note-assets';
import { hasWidgetStateBlock } from '@features/markdown/widget-state-block';
import { errorText, diagramExportErrorText } from '@features/error-text';
import { APP_GROUP_REORDER_OK_LABEL, FOLDER_EXPORT_NOTE } from '@features/entry-actions';
import { bootFailureText } from '@features/boot-failure-text';
import { rasterizeIcon } from './adapter/platform/export/icon-raster';
import './styles/app.css';
/**
 * 🔴 **数式の書体**(#707)。KaTeX の CSS は 20 書体の `@font-face` を持ち、
 *   Vite が woff2 を生成物へ出して `url(...)` を書き換える。
 * ⚠ **書体の file はブラウザが「使う字が出たときだけ」取りに行く** ──
 *   数式を 1 つも書いていない user には 1 バイトも届かない(定常の側)。
 * ⚠ KaTeX 本体(JS)は**ここには入らない** ── 描くのは
 *   `platform/render/math-worker.ts` の中の遅延 import なので、主の塊に載らない。
 */
import 'katex/dist/katex.min.css';

import { endsInsideOpenBlock } from '@features/markdown/place-notation';
import { Dispatcher } from '@adapter/state/dispatcher';
import { loadSplitLids, saveSplitLids } from '@adapter/platform/split-store';
import { createUnloadGuard } from '@adapter/platform/unload-guard';
import {
  bodyWriteBlockReason,
  PLACE_OPEN_BLOCK_REFUSAL,
  screenBodyOf,
  blockedWithSuffix,
  hasUnsavedTyping,
  isAsidePane,
  phaseBlockReason,
  canNavBack,
  SECTION_DRAFT_NOTE,
  editRevokedNote,
  unsavedTypingLidOf,
  hasUnreachedCommit,
  viewModeLabel,
  AGENT_APPEND_BATCH,
  type ViewMode,
} from '@adapter/state/app-state';
import { appendAvailability } from '@adapter/state/append-settle';
import { bindEditLockRelease } from '@adapter/state/edit-lock-release';
import { connectStoreEffects, type StoreEffects } from '@adapter/state/store-effects';
import { DuckDbRunner } from '@adapter/platform/duckdb/duckdb-runner';
import { openDuckDb } from '@adapter/platform/duckdb/duckdb-open';
import { DuckDbPackStore } from '@adapter/platform/duckdb/duckdb-pack-store';
import { connectOpenedEffects } from '@adapter/platform/opened-effects';
import { connectEntrySortMemory } from '@adapter/platform/entry-sort-effects';
import { connectListPlaceMemory } from '@adapter/platform/list-place-effects';
import { appOpenedStore } from '@adapter/platform/opened-store';
import { isRegisteredApp, tileSelectsEntry } from '@features/launcher/tiles';
import { appEditorMode } from '@adapter/ui/render/editor-mode';
import { ROW_SOURCE_FIELD, rowDraftBody } from '@adapter/ui/render/row-swap';
import { RICH_CELL_FIELD } from '@adapter/ui/render/rich-cell';
import {
  applyTextScale,
  chosenTextScale,
  initialTextScale,
  watchTextScaleFromOtherWindows,
} from '@adapter/ui/render/text-scale';
import { textScaleSpec } from '@features/text-scale';
import {
  applyAccent,
  applyFont,
  initialAccent,
  initialFont,
  watchAppearanceChoiceFromOtherWindows,
} from '@adapter/ui/render/appearance-choice';
import { applyColumnRule, initialColumnRule } from '@adapter/ui/render/column-rule';
import { applyTagBadge, initialTagBadge } from '@adapter/ui/render/tag-badge';
import { watchAppearanceFromOtherWindows } from '@adapter/ui/render/appearance-follow';
import { applyTagColors, currentTagColors } from '@adapter/ui/render/tag-color';
import { appNotePins } from '@adapter/platform/note-pin-store';
import { appNoteLabels } from '@adapter/platform/note-label-store';
import { appPasteToast } from '@adapter/ui/render/paste-toast';
import { importNotePinsInto } from '@adapter/platform/note-pin-import';
import { importNoteLabelsInto } from '@adapter/platform/note-label-import';
import { wireLabelSmartRescan } from '@adapter/platform/note-label-smart';
import { labelsStillAdded } from '@features/note-label';
import { migrateLegacyNotePins } from '@adapter/platform/note-pin-migration';
import { MAX_NOTE_PINS } from '@features/relation/note-pins';
import {
  MAX_TAG_COLORS,
  mergeMissingTagColors,
  tagColorKey,
  tagColorOf,
  withTagColor,
} from '@features/tag-color';
import { normalizeTag } from '@features/flavor/tags';
import {
  applyReadColumns,
  initialReadColumns,
  installColumnFit,
  installColumnWheel,
} from '@adapter/ui/render/read-columns';
import { setFoldNotify } from '@adapter/ui/render/fold-notify';
import { appTooNarrowOk, installTooNarrow } from '@adapter/ui/render/too-narrow';
import { isTouchOnly } from '@adapter/ui/render/touch-device';
import { scheduleNumberFormatWarmup } from '@adapter/ui/render/locale-warmup';
import {
  paintStatusBackup,
  paintStatusCaptureRecovery,
  paintStatusSyncUnlock,
  paintStatusSyncQuick,
  paintStatusCopyRef,
  paintStatusCreate,
  paintStatusOpen,
  paintStatusRescue,
  paintStatusTrash,
  paintStatusUndo,
} from '@adapter/ui/render/status-open';
import {
  fileDragHintLine,
  paintFileDragLabel,
  subscribeFileDragHint,
} from '@adapter/ui/actions/file-drag-hint';
import { ToastDismissal, composeStatusModel, isToastHeld, paintStatusLive, paintToastText, shouldShowToast } from '@adapter/ui/render/status-line';
import { installMessagePopover, snapshotKeptActions } from '@adapter/ui/render/message-entry';
import { buildSyncIndicatorModel, installSyncPopover, type SyncIndicatorModel } from '@adapter/ui/render/sync-indicator';
import { installToastLift } from '@adapter/ui/render/toast-lift';
import { createErrorAutoHide, createStatusNotices, ErrorOccurrence, type StatusNotices } from '@adapter/ui/render/status-lifetime';
import { setNoticeWithdrawer } from '@adapter/ui/render/notice-withdraw';
import { noticeUnlessRefused, settleRefusedNotices } from '@adapter/ui/render/refusal-watch';
import {
  createStatusPoster,
  shouldPostNotice,
  type StatusOptions,
} from '@adapter/ui/render/status-notice';
import { openStorageWithRetry } from '@adapter/platform/storage/open-with-retry';
import { seedAssetByteSizes } from '@adapter/platform/storage/asset-byte-sizes';
import {
  isStorageFallback,
  storageStatusLine,
  storageStatusTitle,
  storageWhereLine,
} from '@features/storage/storage-notice';
import { appOpenInEdit } from '@adapter/ui/render/open-in-edit';
import { appMissingLinks } from '@adapter/ui/render/missing-links';
import { appCodeCollapse } from '@adapter/ui/render/code-collapse';
import { appInlineCodeCopy } from '@adapter/ui/render/inline-code-copy';
import { appPdfReader } from '@adapter/ui/render/pdf-reader-setting';
import { appInlineComplete } from '@adapter/ui/render/inline-complete-setting';
import { appCurrentLine } from '@adapter/ui/render/current-line-setting';
import { PdfReaderHost } from '@adapter/platform/pdf/pdf-window';
import { openInPdfReader } from '@adapter/platform/pdf/open-in-reader';
import { pdfAttachmentsOf } from '@features/pdf/pdf-attachments';
import { quoteIntoNote } from '@adapter/platform/pdf/quote-into-note';
import { createSaveEdited, openPdfStageDir } from '@adapter/platform/pdf/save-edited';
import { resolveCanonicalParents } from '@features/relation/tree';
import { appPhoneLinks } from '@adapter/ui/render/phone-links';
import { appDateLinks } from '@adapter/ui/render/date-links';
import { appColorSwatch } from '@adapter/ui/render/color-swatch';
import { appRelativeDays, syncRelativeDays, watchRelativeDays } from '@adapter/ui/render/relative-days';
import { appPanes, applyPaneVisibility, revealAppendForDraft } from '@adapter/ui/render/pane-visibility';
import { markCollectionView } from '@adapter/ui/render/collection-bar';
import { installAppendAutofold } from '@adapter/ui/render/append-autofold';
import { appPaneSizes, applyPaneSizes } from '@adapter/ui/render/pane-size';
import { appGroupFold } from '@adapter/ui/render/group-fold';
import { installPaneResize } from '@adapter/ui/render/pane-resize';
import { offerPaneRestore } from '@adapter/ui/render/pane-fold-offer';
import { setOfferKeeper } from '@adapter/ui/render/offer-keep';
import { installTooltip } from '@adapter/ui/render/tooltip';
import { installEditorPrint } from '@adapter/ui/render/print-editing';
import { installPlaceConnect } from '@adapter/ui/render/place-connect';
import { installPlaceDrag } from '@adapter/ui/render/place-drag';
import { installCanvasViewport } from '@adapter/ui/render/canvas-viewport';
import { installScheduleDrag } from '@adapter/ui/render/schedule-drag';
import { installScheduleGridDrag } from '@adapter/ui/render/schedule-grid-drag';
import { installScheduleGridCreate } from '@adapter/ui/render/schedule-grid-create';
import { appKeymap } from '@adapter/ui/render/keymap';
import { wireShortcutHints } from '@adapter/ui/render/shortcut-hint';
import { startEmbedBridge } from '@adapter/transport/embed-bridge';
import { startCapture } from '@adapter/transport/capture-bridge';
import { createWebMcpRegistration } from '@adapter/transport/webmcp';
import { agentStoreDeps } from '@adapter/transport/webmcp-deps';
import { createEntryFromOutside as createEntryFromOutsideImpl } from '@adapter/transport/outside-create';
import { appAgentTabStatus } from '@adapter/platform/agent-tab-status';
import { buildAgentTools, AGENT_APPEND_SETTLE_TIMEOUT_MS } from '@adapter/transport/webmcp-tools';
import { appendUnlessEditedElsewhere, editedElsewhereReason, elsewhereCheckNotNeeded, makeEditLockPort, type EditLockPort } from '@adapter/state/edited-elsewhere';
import { createAgentGate } from '@features/agent/agent-gate';
import { appAgentGrants } from '@adapter/platform/agent-grants';
import { AgentGrantsRouter, appAgentOriginGrants } from '@adapter/platform/agent-origin-grants';
import { createAgentEmbed } from '@adapter/transport/agent-embed';
import { appEmbedOrigins } from '@adapter/transport/embed-origins';
import { wireEmbedOrigins } from '@adapter/transport/embed-origins-wiring';
import { appFlags } from '@adapter/platform/flag-store';
import { appAgentWebMcpEnabled, wireAgentWebMcpStorage } from '@adapter/platform/agent-webmcp-enabled';
import {
  FLAG_CAPTURE,
  FLAG_EMBED,
  FLAG_OFFICE_INPUT_LOG,
  FLAG_PASTE_INSPECT,
  registeredFlags,
} from '@features/flags';
import { appBrowseMode, browseScanOf, hasPaneHome, isBrowseMode } from '@adapter/ui/render/browse-mode';
import { SavingIndicator } from '@features/status/saving-line';
import { StoreClient } from '@adapter/platform/storage/store-client';
import { openAssetWindow } from '@adapter/platform/asset-window';
import {
  grabArchiveWindow,
  pickInArchiveWindow,
  showArchiveWindowError,
} from '@adapter/platform/archive-window';
import { isOpenPlace } from '@features/open-place';
import { chooseOpenPlace } from '@adapter/ui/render/open-place';
import { chooseAppOpenTarget, currentAppOpenTarget } from '@adapter/ui/render/app-open-target';
import { isAppOpenTarget, type AppOpenTarget } from '@features/launcher/open-target';
import { assetWindowKind } from '@features/asset/asset-preview-kind';
import {
  createStorePort,
  metaFromRow,
  relationFromRow,
  REVISION_KEEP_LATEST,
} from '@adapter/platform/storage/store-port';
import { acquireWriterLease, isPromotionMemoryFallback, promoteOrReleaseLease } from '@adapter/platform/storage/writer-lease';
import { AutoOptimizer } from '@adapter/platform/storage/auto-optimize';
// 🔴 SQL の面で「手持ちのファイル」を開く(#854 段②)
import {
  readSqlLocalFileBytes,
  pickSqlLocalFileInto,
  releaseSqlLocalFile,
  sqlLocalFileSize,
} from '@adapter/state/sql-local-file';
import { bundleChannelName, bundleLockName } from '@features/portable/bundle';
import { latestPortableStart, readBundle, resolvePortableStart, type PortableStart } from '@adapter/platform/portable-boot';
import {
  remapCid,
  replayEntries,
  type PortableJournal,
  type ReplayResult,
} from '@adapter/platform/storage/portable-journal';
import { connectPortableWiring } from '@adapter/platform/storage/portable-wiring';
import { restoreEmbeddedAssets } from '@adapter/platform/portable-assets';
import { exportPortable, fetchPortableTemplate } from '@adapter/ui/actions/export-portable';
import { exportPkc2Html } from '@adapter/ui/actions/export-pkc2-html';
import { portableClosure } from '@features/export/portable-closure';
import {
  persistStatusText,
  type PortablePersist,
} from '@adapter/platform/storage/portable-persist';
import { ProxyStoreClient, StoreProxyHost } from '@adapter/platform/storage/store-proxy';
import type { Broadcaster, StoreClientLike, TabSync } from '@adapter/platform/storage/store-proxy';
import type { InitResult } from '@adapter/platform/storage/protocol';
import {
  installHtmlSandboxBlockedReporter,
  installHtmlSandboxResizer,
} from '@features/markdown/html-sandbox';
import { AssetBlobStore } from '@adapter/platform/storage/asset-blob-store';
import { connectWipedChannel, WIPED_CHANNEL } from '@adapter/platform/storage/wiped-channel';
import { reloadAfterWipe, resetContainer, wipedElsewhere } from '@features/storage/container-reset';
import { runStartupIntegrity } from '@adapter/platform/storage/startup-integrity';
import type { StartupIntegrityOutcome } from '@features/storage/integrity-schedule';
import { appCopyHistory } from '@adapter/platform/copy-history-store';
// 🔑 メッセージの口は 1 個(設計 doc §7、段②a。CLAUDE.md §7)
import { appMessagePost, postStorageCautionOnce, READ_AT_KEY } from '@adapter/platform/message-post';
import { appSyncAiEnabled, appSyncEnabled } from '@adapter/ui/render/sync-enabled';
import { SYNC_FORGET_CONFIRM, SYNC_FORGET_CONFIRM_ON_OFF, SYNC_FORGET_LABEL, SYNC_MESSAGE_LABELS, syncOffConfirm } from '@features/sync/sync-setting';
import { SHOW_SYNC_CONFLICTS_ACTION } from '@adapter/ui/actions/sync-diff';
import { applySyncDiff, backupSyncSeed, buildSyncDiff, exportSyncDiff, importSyncDiff, seedSyncFromBackup, type SyncDeps } from '@adapter/ui/actions/sync-diff';
import { idbSyncFolderStore, samePlace, SyncFolder, watchSyncResume, type SyncFolderPicker } from '@adapter/platform/sync-folder';
import {
  aiChannelStorageKey,
  aiScopeOverride,
  aiShareSummary,
  SYNC_AI_ENABLED_LABEL,
  SYNC_AI_LABEL,
  SYNC_AI_MESSAGE_HEAD,
  SYNC_AI_ON_NOTICE,
  SYNC_AI_SAME_PLACE_REFUSAL,
  SYNC_AI_SUBJECT,
  SYNC_NORMAL_SAME_PLACE_REFUSAL,
} from '@features/sync/ai-channel';
import { appSyncAiScope } from '@adapter/ui/render/sync-ai-scope-store';
import { windowSyncRemoteAndE2E } from '@adapter/platform/sync-remote';
import { appSyncAiView, appSyncFolderView } from '@adapter/ui/render/sync-folder-view';
import { SyncScopeKeeper, wireSyncScope } from '@adapter/ui/actions/sync-scope';
import { appSyncPeers } from '@adapter/ui/render/sync-peers-store';
import { appSyncAiHistory, appSyncHistory } from '@adapter/ui/render/sync-history-store';
import { appSyncAssetLimit } from '@adapter/ui/render/sync-asset-limit';
import { exportAssetPack, importAssetPack, type SyncAssetsDeps } from '@adapter/ui/actions/sync-assets';
import { parseSyncAssetLimit } from '@features/sync/asset-limit';
import { sha256Hex as assetSha256Hex } from '@adapter/platform/storage/asset-key';
import { readDiffZip } from '@features/sync/diff-file';
import { connectMessageSync, MESSAGES_CHANNEL } from '@adapter/platform/message-sync';
import { appStorageVacuum } from '@adapter/platform/storage/vacuum-run';
import { appWorkspaces } from '@adapter/platform/storage/workspace-run';
import { fixedHeadForLabels, markName, SYSTEM_MESSAGE_LID } from '@features/message/message-log';
import { fixedPartsOfAppText, LAUNCH_GRANT_REVOKED_NOTICE, SYNC_ON_NOTICE } from '@features/message/app-fixed-text';
import {
  purgeBlockReason,
  runExplicitPurge,
  isDurableVfs,
  strayBlobKeys,
  withPendingRefs,
} from '@adapter/platform/storage/asset-gc';
import {
  LEGACY_HOST_NOTICE,
  isUnknownOpError,
  resolveContainerCompat,
} from '@adapter/platform/storage/resolve-container-compat';
import { fitSidebarBars } from '@adapter/ui/render/bar-overflow';
import { buildShell, paintAlarmBar, paintMissedLine, paintCaptureBar, paintTimerBar, showRootText } from '@adapter/ui/render/shell';
import { showBootFailure, showBootProgress } from '@adapter/ui/render/boot-screen';
import { BOOT_RESCUE_WORKING, bootRescueBackup, type BootRescueStore } from '@adapter/ui/actions/boot-rescue';
import { appPhone } from '@adapter/ui/render/phone-layout';
import { installPhoneBack } from '@adapter/ui/actions/phone-back';
import { installNavHistory } from '@adapter/ui/actions/nav-history';
import { installIosPwaTopPad, installStandalone } from '@adapter/ui/render/standalone';
import { showNotices, clearNotices, showJobPanel, hideJobPanel } from '@adapter/ui/render/notices';
import { createJobControl } from '@adapter/ui/actions/job-control';
import { createImportUndo, importFailurePanel, importPanel } from '@adapter/ui/actions/import-undo';
import { createUpdatePrompt } from '@adapter/ui/render/update-card';
import { createAnnounce, announceServices } from '@adapter/ui/render/announce';
import { createDraftOffer, rekeepAppendBox, type DraftOffer } from '@adapter/ui/render/draft-offer';
import { BODY_HOST_SELECTOR } from '@adapter/ui/render/detail';
import { SECTION_BOX_INPUT_FIELD, sectionBoxText } from '@adapter/ui/render/section-box';
import { CODE_BOX_INPUT_FIELD, codeBoxText } from '@adapter/ui/render/code-box';
import { connectDraftWriter, readAfterSettle } from '@adapter/platform/draft-writer';
import { setDraftKeepMark } from '@adapter/ui/render/draft-keep-mark';
import { IdbDraftStore, holdTabLock, liveTabs } from '@adapter/platform/draft-store';
import { announceDraftTab, watchDraftTabs } from '@adapter/platform/draft-tab-watch';
import { DRAFT_LEFT_MESSAGE, type DraftClock } from '@features/draft/draft-recovery';
import {
  fixedHeadOfOpError,
  fixedTailOfOpError,
  messageTextOfOpError,
  messageKindForOpError,
  quotaCaution,
  reservedLockCaution,
} from '@features/message/caution-events';
import { versionText, MANUAL_TEXT } from '@adapter/ui/render/help';
import { manualSections } from '@features/help/manual-find';
import { MANUAL_PAGE_FILE, manualBuildTag } from '@features/help/manual-page';
import {
  openManualWindow,
  MANUAL_WINDOW_TITLE,
  type ManualAppearance,
} from '@adapter/platform/manual-window';
import { portableManualPage } from '@adapter/platform/portable-manual';
import { appNoticeStore } from '@adapter/platform/notice-store';
import { NOTICES } from '@features/notice/notice-log';
import {
  applyTheme,
  chooseTheme,
  initialTheme,
  isThemeChoice,
  syncThemeFollow,
  watchThemeFromOtherWindows,
} from '@adapter/ui/render/theme';
import {
  applyProseAlign,
  chooseProseAlign,
  currentProseAlign,
  initialProseAlign,
} from '@adapter/ui/render/prose-align';
import {
  applyPageFormat,
  choosePageFormat,
  currentPageFormat,
  initialPageFormat,
} from '@adapter/ui/render/page-format';
import { isPageFormat } from '@features/page-format';
import {
  applyPrintLayout,
  effectiveLayoutFor,
  initialPrintLayout,
  watchPrintLayoutFromOtherWindows,
} from '@adapter/ui/render/note-layout';
import { isProseAlign } from '@features/prose-align';
import { appExternalImages } from '@adapter/ui/render/external-images';
import { appPasteSource } from '@adapter/ui/render/paste-source';
import { appDualPrefs } from '@adapter/ui/render/dual-prefs';
import { appFilerFlatten } from '@adapter/ui/render/filer-flatten';
import { isPasteSource } from '@features/markdown/paste-source';
import { launchTile, openAppWindowEarly } from '@adapter/ui/launch-tile';
import { collectExistingLids, collectExistingRelationIds } from '@features/import/existing-lids';
import { appOfficePack } from '@adapter/ui/render/office-entry-view';
import { announceOfficeImageNote, appOfficeImageNote } from '@adapter/ui/render/office-image-note';
import { applyPackResult, syncPackStateFromStore } from '@adapter/ui/render/office-pack-panel';
import { LocalOfficeFiles, provideStagedLocal } from '@adapter/platform/office/local-office-files';
import {
  isOfficeLaunchFile,
  openingNotice,
  stagedLaunchNotice,
} from '@features/office/office-launch';
import { isOfficeUsable, largeDocNotice } from '@features/office/office-entry';
import { attachmentSavedAt } from '@features/office/office-shadow';
import { OFFICE_CONFIRMING_NOTICE, OFFICE_NOT_REACHED_NOTICE, OFFICE_DECLINED_NOTICE, OfficeWindow, shadowFailedNotice } from '@adapter/platform/office/office-window';
import { listNoteImages } from '@adapter/platform/office/office-note-images';
import { createOfficeOpener, type OpenOfficeResult } from '@adapter/platform/office/office-open';
import { createOfficeShadows } from '@adapter/platform/office/office-shadow-shelf';
import { openOfficeTile as openOfficeTileWithShadows, openReservedLocal } from '@adapter/platform/office/office-tile-open';
import { watchOfficeHang } from '@adapter/platform/office/office-hang-watch';
import {
  checkPackUpdate,
  packUpdateNotice,
} from '@adapter/platform/office/office-pack-update';
import { OfficePackStore } from '@adapter/platform/office/office-pack-store';
import {
  OfficePackInstaller,
  PACK_CANCEL_TOO_LATE_MESSAGE,
  type PackResult,
} from '@adapter/platform/office/office-pack-install';
import {
  announceOfficeProfileReset,
  resetOfficeProfile,
} from '@adapter/platform/office/office-profile';
import { readAppStorage } from '@adapter/platform/app-storage';
import { downloadFileName, readAttachmentMeta } from '@features/flavor/attachment-flavor';
import { formatAssetRef, isImageAssetMime } from '@features/asset/asset-ref-format';
import { createNameDeduper, pastedFileName } from '@features/asset/pasted-image-name';
import { adoptUrls, fetchImageBlob, HttpStatusError } from '@adapter/ui/actions/adopt-urls';
import { adoptLinkIcon } from '@adapter/ui/actions/adopt-favicon';
import { adoptIconFile } from '@adapter/ui/actions/adopt-icon-file';
import { LINKED_SHARE_CHANNEL, LinkedFileShare } from '@adapter/platform/linked-file-share';
import { waitForWindowClose } from '@adapter/platform/window-close';
import { copyPlainText } from '@adapter/platform/clipboard';
import { MarkdownClient } from '@adapter/platform/render/markdown-client';
import { AssetClient } from '@adapter/platform/asset/asset-client';
import { watchForUpdate, type UpdateContainer } from '@adapter/platform/sw/update-prompt';
import { reloadOnPrebootSwap, type PrebootTarget } from '@adapter/platform/sw/preboot-swap';
import { applyIsolationReload } from '@adapter/platform/sw/coi-reload';
import { applyBootRecovery } from '@adapter/platform/sw/boot-recovery';
import { InspectorRenderer } from '@adapter/ui/render/inspector';
import { installInspectorTocSpy } from '@adapter/ui/render/inspector-toc-spy';
import { BrowseRouter, type BrowseMode } from '@adapter/ui/render/browse';
// 🔴 探し方のタブの印(見た目 + 読み上げ)は 1 か所へ寄せた(#720)
import { markBrowseTabs } from '@adapter/ui/render/tabs-a11y';
import { NoteTabsBar } from '@adapter/ui/render/note-tabs';
import { externalDiff, visible as noteTabsVisible } from '@features/nav/note-tabs';
import { CenterRouter } from '@adapter/ui/render/center';
import { AppendBoxRenderer } from '@adapter/ui/render/append-box';
import {
  bindActions,
  leaveLauncherIf,
  generateLid,
  runChapterWindowAction,
  runGlobalCommand,
  repaintCommandList,
  startEditRestoring,
  startPartialRestoring,
  jumpToLinkedSection,
  selectEntryOrExplain,
  type BinderServices,
  navigateHistory,
} from '@adapter/ui/actions/binder';
import { ChapterWindows } from '@adapter/ui/chapter-windows';
import { createCaptureService } from '@adapter/ui/actions/capture';
import { createCaptureRecovery } from '@adapter/ui/actions/capture-recovery';
import { createJournalWriter } from '@features/capture/capture-journal-writer';
import {
  holdRecordingLock,
  IdbJournalStore,
  liveRecordingIds,
  storageFreeBytes,
} from '@adapter/platform/capture-journal-store';
import { withRecordedDuration } from '@adapter/platform/media-capture';
import { createCaptureTrimmer } from '@adapter/ui/actions/capture-trim';
import { createCaptureExtractor } from '@adapter/ui/actions/capture-extract';
import { createWiredCaptureProcessor } from '@adapter/ui/actions/capture-process-wiring';
import { createCaptureJobGate } from '@adapter/ui/actions/capture-job-gate';
import { createCaptureTools } from '@adapter/ui/actions/capture-tools';
import { processToolOf } from '@features/capture/capture-process';
import { BLANK_DRAWING_SIDE, createImageDrawer } from '@adapter/ui/actions/image-draw';
import { createDrawPane } from '@adapter/ui/render/draw-pane';
import { openImageDrawInPane, openImageDrawWindow } from '@adapter/platform/image-draw-window';
import { AudioClient } from '@adapter/platform/audio/audio-client';
import { VideoClient } from '@adapter/platform/video/video-client';
import { AsrClient } from '@adapter/platform/asr/asr-client';
import { decodeToMono, decodeToMono16k, decodeToStereo } from '@adapter/platform/asr/asr-decode';
import { STEM_RATE } from '@features/audio/stem-model';
import { VoiceClient } from '@adapter/platform/voice/voice-client';
import { StemClient } from '@adapter/platform/stems/stem-client';
import { StemModelStore } from '@adapter/platform/stems/stem-model-store';
import { StemModelInstaller } from '@adapter/platform/stems/stem-model-install';
import { STEM_MODELS } from '@features/audio/stem-model';
import { appStemModel, applyStemResult } from '@adapter/ui/render/stem-model-panel';
import { VOICE_RATE } from '@features/audio/voice-lab';
import { AsrPackInstaller } from '@adapter/platform/asr/asr-pack-install';
import { AsrPackStore } from '@adapter/platform/asr/asr-pack-store';
import { ASR_PACK_BASE, asrPartOf, asrPackFacts } from '@features/asr/asr-parts';
import { fetchAsrManifest } from '@adapter/platform/asr/asr-pack-acquire';
import { appAsrPack, applyAsrResult } from '@adapter/ui/render/asr-pack-panel';
import { asrReadyFrom, createCaptureTranscriber } from '@adapter/ui/actions/capture-transcribe';
import { writeBackEntry } from '@adapter/ui/actions/write-back';
import { createTimerService } from '@adapter/ui/actions/timer';
import { appTimerRuns } from '@adapter/ui/render/timer-resume';
import { offerReimport } from '@adapter/ui/actions/reimport-file';
import { ALARM_SCAN_FAILED_TEXT, createAlarmService } from '@adapter/ui/actions/alarm';
import { ALARM_BAR_CHANNEL, createAlarmBarSync, type AlarmBarSync } from '@adapter/platform/alarm-bar-sync';
import type { AlarmDue } from '@features/alarm/alarm-due';
import { onHeldChange } from '@adapter/ui/actions/writable-queue';
import { startMissedWatch } from '@adapter/ui/actions/missed-schedule';
import { appScheduleNotify } from '@adapter/ui/render/schedule-notify';
import { appScheduleWeekStart } from '@adapter/ui/render/schedule-week-start';
import { createChime } from '@adapter/platform/chime';
import { appAlarmEnabled } from '@adapter/ui/render/alarm-enabled';
import { appVoiceBoost, appVoiceBoostRouter } from '@adapter/ui/render/voice-boost';
import {
  armLaunchQueue,
  type LaunchTarget,
  type LaunchedItem,
} from '@adapter/platform/launch-queue';
import {
  CHANGED_OUTSIDE_REOPEN_NOTE,
  LaunchedFiles,
  splitAlreadyOpen,
  writeBackFile,
  linkLaunchedFiles,
  type LaunchedHandle,
} from '@adapter/platform/launched-files';
import { whenPhaseReady, whenAcceptingUnrefusedImport } from '@adapter/state/wait-for-ready';
import { reloadSnapshot } from '@adapter/state/reload-snapshot';
import type { ExtWriteOp } from '@features/extension/ext-write';
import { applyExtWriteOps } from '@adapter/state/ext-write-apply';
import { selectWhenPresent } from '@adapter/state/select-when-present';
import {
  attachFiles,
  storeAsset,
  attachOne,
  resolveMime,
  maybeShrink,
  newShrinkRun,
  type AttachDeps,
} from '@adapter/ui/actions/attach';
import { assetKeyFromHash } from '@adapter/platform/storage/asset-key';
import { confirmSavedBack, createOfficeSaveBack, sharedReplaceQuestion, stagedSavedAt } from '@adapter/platform/office/office-save-back';
import { openStageDir } from '@adapter/platform/office/office-stage';
import { importFiles } from '@adapter/ui/actions/import-file';
import { FolderSync, windowSyncLock, windowSyncPicker } from '@adapter/platform/folder-sync';
import { withFolderHome } from '@adapter/ui/actions/import-folder-home';
import { openFolderLid } from '@adapter/ui/actions/open-folder-lid';
import { windowFolderWritePicker, type WritableDirLike } from '@adapter/platform/md-folder-export';
import { LocalFolder, windowDirectoryPicker, windowFilePicker, type LocalFileItem } from '@adapter/platform/local-folder';
import { appPcFolderPlace } from '@adapter/ui/render/pc-folder-place';
import { openLocalOffice } from '@adapter/platform/office/open-local-office';
import { createLocalFileOpener } from '@adapter/ui/actions/open-local-file';
import type { ImportDeps } from '@adapter/ui/actions/import-pkc2';
import { formatArchivePreviewMessage } from '@features/import/archive-preview';
import {
  exportArchive,
  exportEntry,
  exportSelection,
  exportFolder,
  exportMarkdownToFolder,
  createMarkdownFolderFlow,
  type ExportDeps,
  exportEntryDocx,
  exportEntryMarkdown,
  exportEntrySrt,
  copyEntryMailDraft,
  exportEntryPptx,
  type ExportKind,
} from '@adapter/ui/actions/export-archive';
import { createAssetGate } from '@adapter/ui/actions/asset-gate';
import { generateAssetKey } from '@adapter/platform/storage/asset-key';
import { downloadBlob, downloadUrl } from '@adapter/platform/download';
import { canShareFile, shareOrDownload } from '@adapter/platform/share-file';
import { webE2ECrypto } from '@adapter/platform/encrypted-box';
import { runGiveSyncSetup, runTakeSyncSetup, type SyncTransferDeps } from '@adapter/ui/actions/sync-transfer';
import {
  rebuildContainer,
  type RebuildProgress,
} from '@features/storage/container-rebuild';
import { writeArchive } from '@features/export/pkc3-archive';
import { archiveFileName } from '@features/export/archive-kind';
import { downloadSelfhostBundle } from '@adapter/ui/actions/selfhost';
import { dayStamp } from '@features/datetime/date-math';
import { APP_VERSION, BUILD_KIND, BUILT_AT } from '@runtime/release-meta';
import { diagramFileName } from '@features/export/file-name';
import { renderToSvg, readPalette, svgWithIntrinsicSize, rasterize } from '@adapter/ui/render/mermaid-raster';
import { MERMAID_KIND, hydrateAllNow } from '@adapter/ui/render/mermaid-hydrate';
import { preparePrintBody } from '@adapter/ui/render/print-prepare';
import { exportNoteImage, type NoteImageMode } from '@adapter/ui/actions/export-note-image';
import { captureNoteImages, copyPngToClipboard, joinPagePngs } from '@adapter/platform/note-image-raster';
import { noteImageGeometry } from '@features/export/note-image';
import { fontSpec } from '@features/appearance-choice';
import { PRINT_PALETTE, PRINT_THEME } from '@adapter/ui/render/diagram-print';
import { CHART_KIND, chartRasterSize } from '@adapter/ui/render/chart-raster';
import { PAPER_CHART_THEME, readChartTheme, renderGpuChartPng } from '@adapter/ui/render/gpu-chart';
import { PLOTLY_KIND } from '@adapter/ui/render/plotly-raster';
import { askSqlEmbed, connectEmbedViewStale, setEmbedViewRunner, setSqlEmbedRunner } from '@adapter/ui/render/sql-embed-hydrate';
import { setDataflowAssetReader, setDataflowDuckDbRunner, setDataflowRunner } from '@adapter/ui/render/dataflow-engine';
import { createDuckDbDataflowRunner } from '@adapter/platform/duckdb/duckdb-dataflow';
import { createEmbedViewRunner } from '@adapter/ui/render/embed-view-runner';
import { SameOriginGate } from '@adapter/platform/same-origin-grants';
import { appExtensionGrants } from '@adapter/platform/extension-grants';
import { appExtLinks } from '@adapter/platform/extension-links';
import { buildLaunchExt } from '@adapter/platform/launch-ext';
import {
  NOTE_OPEN_HERE_MESSAGE,
  announceOpenedWindow,
  connectViewDeepLink,
  readChartPopoutToken,
  currentBaseUrl,
  linkOpenerFor,
  openAssetOwner,
  isPurposeWindow,
  nextWindowCollapse,
  noteOpenElsewhereMessage,
  noteOpenedByUs,
  windowDeepLinkTarget,
  windowTitleBase,
  windowTitleFor,
  ringingTitle,
} from '@adapter/platform/deep-link';
import {
  SCHEDULE_REGISTRY_CHANNEL,
  applyScheduleDeepLink,
  openOrRaiseWeekWindow,
  weekAnnounceKey,
  weekWindowKey,
  monthWindowKey,
} from '@adapter/platform/schedule-deep-link';
import { dateKey } from '@features/schedule/month-grid';
import { openView, openViewHere } from '@adapter/ui/render/open-view';
import { noteRemoteChange } from '@adapter/state/remote-change';
import {
  ANSWER_MS,
  NOTE_REGISTRY_CHANNEL,
  createNoteRegistry,
  decideNoteOpen,
} from '@adapter/platform/note-window-registry';
import {
  closeViewWindow,
  markHeldView,
  openNoteWindowUrl,
  openViewInWindow,
  openViewWindowUrl,
  promotedLine,
  VIEW_WINDOW_OPENING,
  waitForViewWindow,
} from '@adapter/platform/view-window';
import {
  alertInApp,
  confirmCheckInApp,
  confirmInApp,
  pickOfficeShadowInApp,
  pickOrphanShadowInApp,
  pickAgentGrantInApp,
  pickAppGroupIconInApp,
  pickNoteImagePagesInApp,
  promptInApp,
  type ConfirmOptions,
} from '@adapter/ui/render/app-dialog';
import { printNote, printUntilClosed } from '@adapter/platform/print-note';
import { installNeonGlow, revalidateNeonGlow } from '@adapter/ui/render/neon-glow';
import { installRootScrollGuard } from '@adapter/ui/render/root-scroll-guard';
import { bodyEmbedsLoading } from '@adapter/ui/render/fence-asset-hydrate';
import { SECTION_LOADING_SELECTOR } from '@adapter/ui/render/section-embed';
import { errorMark, newErrorSince } from '@adapter/state/error-raise';

const DB_NAME = 'pkc3';
/** container の題名(書出しのファイル名にも使う ── 1 箇所で決める)。 */
const CONTAINER_TITLE = 'PKC3';
/** 窓の題名の根(開発版だけ「(開発版)」が付く。台帳 #1852 束 L2、依頼 84-3)。 */
const WINDOW_TITLE_BASE = windowTitleBase(CONTAINER_TITLE, BUILD_KIND);


export interface AppHandle {
  dispatcher: Dispatcher;
  storageVfs: InitResult['vfs'];
  /**
   * OS の `launchQueue` から来たファイルを取り込む(P7 段③)。
   * ⚠ **断らない**版 ── 詳細は実装のコメント
   */
  importLaunchFiles(items: LaunchedItem[]): Promise<void>;
  /** 🔴 添付の key から持ち主のノートを開く(`#pkc?…&asset=` のリンクが使う。断りの字は `what` で変わる)。 */
  navigateAssetRef(assetKey: string, what?: '参照' | 'リンク', ownerLid?: string | null): void;
  /**
   * 「新しい版があります」を見せる(P7 段⑤)。押されたら `apply` を呼ぶ。
   * ⚠ 交代を頼むだけ ── 再読込は交代が済んでから(`watchForUpdate` の側)。
   */
  presentUpdate(apply: () => void): void;
  /** 別のタブが新しい版に切り替えたことを見せる(押されたら `reload`。台帳 #1852 束 L2、依頼 131 A)。 */
  presentUpdateElsewhere(reload: () => void): void;
  /**
   * 起動したときのお知らせを見せる(P11 段⑤)。
   * ⚠ **boot が落ち着いてから**呼ぶ ── 何も映っていない画面に帯だけ立てない。
   * ⚠ 未読が 0 件・恒久オフなら**何も出さない**(判定は面の側)。
   */
  presentAnnounce(): void;
  /**
   * 🔴 **起動のたびに、軽く検める**(#1007 段①)。
   * ⚠ **boot の刻印の後**に呼ぶ ── 起動を遅くしない(待つ長さは駆動部が持つ)。
   * ⚠ 判断は `features/storage/integrity-schedule.ts`、順番は
   *   `adapter/platform/storage/startup-integrity.ts` に在る ── ここは配線だけ。
   */
  startupIntegrity(): Promise<StartupIntegrityOutcome>;
  /**
   * 🔴 **状態の行を塗り直す**(#300 段④)。⚠ 配線が「アプリの窓か」の旗を
   * 倒した瞬間に効かせるために要る ── 旗だけ倒しても、次に何かが起きるまで
   * 古い帯が残る(離れた瞬間に「メインのタブ経由です」が戻るべきである)。
   */
  repaintStatus(): void;
  /**
   * 🔴 **窓の題名を塗り直し、台帳へ名乗り直す**(#685 着地前レビュー ⚠3)。
   * ⚠ 状態の行とは**別に**要る ── 付箋の題名は**いま開いているノート**で決まるので、
   * 旗が倒れた瞬間だけでなく**ノートが変わった / 改名された**ときにも塗り直す。
   * ⚠ **名乗りも撃つ**(2026-09-04 に docstring を直した)── 題名だけの口だと
   * 読み違える。付箋の台帳(「2 枚目を作らない」)はこの名乗りで埋まる。
   */
  repaintWindowTitle(): void;
  /**
   * 🔴 **この窓を付箋として整える**(#690 ② A′ / I4、user 裁定 2026-09-04)。
   * ⚠ 呼ぶのは配線が「付箋の旗」を立てた瞬間だけ ── ①追記欄を必ず出し、以後この窓の
   *   畳みを端末の記録から切り離す(`PaneVisibilityStore.sessionOnly`)②本文が届いたら
   *   1 回だけ打つ欄へ焦点を入れる(`AppendBoxRenderer.focusInputOnceReady`)。
   * ⚠ 判断は 2 つとも向こうに在る ── この file はどの test からも実行されない(§2)。
   */
  enterNoteWindow(): void;
  /** ノートの小窓の「× 閉じる」の帯を出し入れする(#1659 ③)。 */
  setNoteWindowBar(shown: boolean): void;
  /** 🔴 別ウィンドウ(組み込みタイルの窓など)では季節の演出を出さない(#2170 段 2)。 */
  setSeasonHeld(held: boolean): void;
  /**
   * 🔴 **探し方(左の列のタブ)を切り替える**(#292 段⑤)。
   * ⚠ 引っ越したディープリンク(`view=calendar` / `view=kanban`)を
   *   「予定」タブへ送るために要る ── boot の外から呼ぶので handle に出す。
   */
  setBrowse(mode: BrowseMode): void;
}

/**
 * 🔴 **保存先を開く。`memory` へ落ちた回は、少し待って開き直す**(#811 の 3 番目)。
 *
 * ⚠ 直す前は**昇格 boot のときだけ**試し直していた ── ところが
 *   **いちばん多い形(タブ 1 枚 = すぐ lease が取れた)は 1 度も通っていなかった**。
 *   旧タブの SAH 解放が lock 解放より遅れる現象は、昇格に限らず
 *   「前のタブを閉じた直後に開き直す」形でも起きる。
 * ⚠ そして**投げない** ── 止めると、端末側の事情で OPFS が取れない iPhone が
 *   **いま在るノートを読むこともできなくなる**。代わりに画面が言う(#811 の 1 と 2)。
 * 🔑 待つ回数も諦め方も `open-with-retry.ts` が持つ ── この file は
 *   **どの test からも実行されない**(CLAUDE.md §2)ので、判断を置かない。
 */
async function initStorage(
  portable: PortableStart | null,
): Promise<{
  client: StoreClient;
  init: InitResult;
  /** 日誌を流し直した件数(0 件 / 素の PKC3 は `null`)。⚠ 流し直したぶんは画像へ畳み直す(`armPersist`)。 */
  replayed: ReplayResult | null;
  /** 日誌の番号の下限(`PortableStart.seqFloor`)。 */
  seqFloor: number;
}> {
  /**
   * 🔴 **可搬単一 HTML は OPFS を試さない**(#400 段③)。
   *
   * `file://` では原理的に取れず(opaque origin)、`https://` に置いたときは
   * **その origin の本体の DB を開いてしまう** ── どちらでも試す理由が無い。
   * ⚠ そして `memory` は fallback ではなく**選んだ形**なので、以下の
   * 「memory なら失敗」の再試行にも入れてはならない(入れると必ず起動に失敗する)。
   */
  const req = portable
    ? ({
        op: 'init' as const,
        dbName: portable.dbName,
        memory: true,
        ...(portable.image ? { image: portable.image } : {}),
      })
    : ({ op: 'init' as const, dbName: DB_NAME });
  const { client, init } = await openStorageWithRetry<StoreClient, InitResult>({
    open: async () => {
      const c = new StoreClient();
      return { client: c, init: await c.request(req) };
    },
    close: (c) => {
      c.terminate();
    },
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    // ⚠ 持ち歩ける 1 枚の HTML は**選んで** `memory` なので、試し直さない
    retryable: portable === null,
    // 🔴 判断は `open-with-retry.ts` が持つ。ここは呼ぶだけ(#1073。CLAUDE.md §2)
    report: ({ init: lastInit, tries }) => {
      console.error(
        `pkc3: 保存先を ${tries} 回開こうとしても memory のままでした`,
        ...(lastInit.fallbackDetail ?? []),
      );
    },
  });
  // 🔴 起動に失敗したら閉じる相手(依頼 208 ── 握ったままだと「バックアップ」が保存領域を開き直せない)
  bootStoreClient = client;
  /**
   * 🔴 **画像のあとに、画像へ入っていない書込を流し直す**(#1589 の根治)。
   * ⚠ 失敗しても起動は止めない(画像だけで開く)── 数えて `console.error` に残す。
   */
  let replayed: ReplayResult | null = null;
  if (portable !== null && portable.replay.length > 0) {
    // 🔑 入れ物の id を先に決める(まだ画像に無い回は、ここで採番される)── 日誌の `cid` をそれに読み替える
    const { cid: dbCid } = await client.request({ op: 'resolveContainer', title: CONTAINER_TITLE });
    replayed = await replayEntries(portable.replay, (r) =>
      client.request(remapCid(r, dbCid) as Parameters<StoreClient['request']>[0]),
    );
    if (replayed.failed > 0)
      console.error(`pkc3: 直前の変更の控えのうち ${replayed.failed} 件を流し直せませんでした`, replayed.firstError);
  }
  return { client, init, replayed, seqFloor: portable?.seqFloor ?? 0 };
}

/**
 * 昇格・待ち明けで storage を開き直すときの入力(多重タブ T1)。⚠ 判断は `latestPortableImage` が持つ。
 * 素の PKC3(`null`)はそのまま。
 */
async function latestPortable(portable: PortableStart | null): Promise<PortableStart | null> {
  return portable === null ? null : { ...portable, ...(await latestPortableStart(portable)) };
}

/**
 * 🔴 **boot が握った書込 lease**(2026-08-06。user 報告 2-14)。
 *
 * boot が失敗しても lease は握られたままだった(`release()` の呼び出しが
 * src に **0 件**)。そのタブを閉じるまで、**他のタブは
 * 「別のタブで開いています」から永久に進めない**(実測)。
 * ⚠ タブを閉じれば browser が返すので、漏れるのは**失敗したまま開き続ける**場合だけ
 * ── だがそれは「起動に失敗しました」の画面を見ている user そのものである。
 */
let bootLease: { release(): void } | null = null;
/**
 * 🔴 **持ち歩ける 1 枚の HTML で起動したか**(#1163 依頼 208)。起動に失敗した画面の「バックアップ」は出さない
 *   (ファイルそのものが控えであり、開き直す保存領域も無い)。⚠ 分かる前に失敗したら `null`(出す側に倒す)。
 */
let bootWasPortable: boolean | null = null;
/**
 * 🔴 **起動が開いた保存領域の口**(#1163 依頼 208 の着地前レビュー)。起動に失敗したら閉じる ── 閉じないと、失敗した起動の
 *   worker が保存領域を握ったままで、「バックアップ」の開き直しがメモリへ落ち、「開けなかった」としか言えない。
 *   ⚠ 閉じれば他のタブも保存領域を取れる(書込 lease を返すのと同じ向き)。
 */
let bootStoreClient: StoreClient | null = null;

/**
 * 🔴 **起動に失敗した画面の「バックアップ」の口**(#1163 依頼 208)。保存領域を開き直して、拾い出しの口を返す。
 * ⚠ 判断(何を集めてどう束ねるか)は `boot-rescue.ts` ── この file はどの test からも実行されない(CLAUDE.md §2)。
 * ⚠ メモリへ落ちた(別のタブが保存領域を握っている等)は「開けなかった」と読む ── 空の器から拾っても 0 件である。
 */
async function openStoreForRescue(): Promise<BootRescueStore> {
  const c = new StoreClient();
  try {
    const init = await c.request({ op: 'init', dbName: DB_NAME });
    if (init.vfs === 'memory') throw new Error('保存領域を開けませんでした(メモリへ落ちた)');
    let cid: string | null = null;
    try {
      cid = (await c.request({ op: 'resolveContainer', title: CONTAINER_TITLE })).cid;
    } catch {
      cid = null;
    }
    return {
      cid,
      pick: (after, chunks) => c.request({ op: 'rescueEntries', afterRowid: after, chunks }),
      pickRelations: (after, chunks) => c.request({ op: 'rescueRelations', afterRowid: after, chunks }),
      pickRevisions: (after, chunks) => c.request({ op: 'rescueRevisions', afterRowid: after, chunks }),
      close: () => c.terminate(),
    };
  } catch (e) {
    c.terminate();
    throw e;
  }
}

/**
 * 🔴 **この窓が「アプリの窓」である間だけ真になる**(#300 段③ の直し、2026-08-22)。
 *
 * ⚠ `connectViewDeepLink` は boot の**後**に配線されるが、`× 閉じる` の受け口は
 * boot の**中**で組む ── だから値を持つのは module 側で、配線が書き込む。
 * ⚠ **判断はここに書かない**(`closeViewWindow` が持つ)── この file は
 * どの test からも実行されない(CLAUDE.md §2)。
 */
let heldViewWindow: ViewMode | null = null;

/**
 * 🔴 **この窓が「付箋」である間だけ真になる**(#685 着地前レビュー 🔴1 / ⚠3、2026-09-04)。
 *
 * ⚠ `heldViewWindow` と**別の軸**である ── あちらは `view=` を指しているとき、
 *   こちらは**ノートを名指した断片**で開いた窓。判断は `deep-link.ts` の
 *   `onHoldEntry` が持つ(この file はどの test からも実行されない)。
 */
let heldNoteWindow = false;
/** 🔴 別のウィンドウの面の畳みを、もう当てたか(#1442 段①。面を開いている間に 1 回だけ ── user が戻したあと畳み直さない。面を離れたら戻して倒す)。 */
let windowPanesApplied = false;

/**
 * 🔴 **組み込みタイルは別窓で開く**(#300 段③、2026-08-22)。
 *
 * ⚠ ここは**配線だけ** ── 判断(窓が出たか)・文言・退避先は `view-window.ts` に在る。
 *   この file はどの test からも実行されないので、判断を置くと
 *   「全 test 緑のまま出荷される」形になる(CLAUDE.md §2)。
 * ⚠ `window.open` は **gesture の中**でしか通らない ── `openViewInWindow` は
 *   `await` より前に `open` を呼ぶ形にしてある。
 */
function openViewTile(
  dispatcher: Dispatcher,
  cid: string,
  /**
   * ⚠ **`dual` だけ**だった期間がある(#292 段⑤、2026-08-23)── カレンダーと
   *   やることの板は**左の列の「予定」タブ**へ引っ越したので。
   * 🔴 **#673 段②(user 裁定 2026-09-04「アプリの基本は別窓」)で予定表が加わった**
   *   ── 絞りは型で持たず、何が来るかは `tiles.ts` の組み込みタイルが決める
   *   (`launch-tile.ts` が `isViewMode(kind)` で渡す)。
   * 🔑 別窓の仕掛け(ディープリンク / 一回限りの合図 / `script-closable` の判定 /
   *   follower の帯)は**共通** ── Office と今後のアプリがそのまま使う土台である。
   */
  view: ViewMode,
  /**
   * 🔴 **左の列のタブを開く口**(#673 段②)── 予定表の退避先は中央の面ではなく
   *   **左の列の「予定」タブ**(本文を退かさない)。判定は `open-view.ts` の
   *   `openViewHere` → `browse-mode.ts` の `homeTabOf` に在り、ここは口を渡すだけ。
   */
  openBrowse: (mode: BrowseMode) => void,
  /**
   * 🔴 **左の列の欄へ焦点を入れる口**(#680)── 探す面の退避先。判定は `openViewHere`、
   *   実体は `binder.ts` の `focus-search`(畳んだ列を戻してから焦点を入れる)。
   */
  focusSearch: () => boolean,
  /** 🔴 予定の面を「週」で開く合図(#855 段 A-2)。⚠ 渡すと窓が出なかったとき退避しない。 */
  schedule?: { mode: 'week' | 'month'; day: string | null },
  /** 右クリックで選んだ「その 1 回だけ」の開き方(依頼 69-B4)。無ければ設定どおり(#1442 段①。既定は別のウィンドウ)。 */
  openTarget?: AppOpenTarget,
  /** 🔴 探す面に入れて開く語(#2216 の 5)。⚠ 面が `search` のときだけ渡す。 */
  find?: string,
): Promise<unknown> {
  return openViewInWindow(view, {
    ...(schedule === undefined ? {} : { schedule }),
    // ⚠ `noopener` で開く ── 別プロセスになり、閉じれば常駐が還る(段③ の実測)。
    //    🔑 **口は `view-window.ts` の 1 つ**(着地前レビュー M2)── 手で書くと、
    //       片方から `noopener` が落ちた日に誰も鳴らない
    open: openViewWindowUrl,
    openTarget: openTarget ?? currentAppOpenTarget(),
    baseUrl: currentBaseUrl,
    // 🔴 **いま読んでいたノートを連れて行く**(段③ の直し)── 渡さないと、
    //    別窓のカレンダーは「ノートを選んでください」で立ち上がる
    selected: () => {
      const lid = dispatcher.getState().selectedLid;
      return lid === null ? null : { containerId: cid, lid };
    },
    newToken: makeViewWindowToken,
    waitForOpen: waitForViewWindow,
    /**
     * ⚠ 退避は `open-view.ts` を通す(開いた後の後始末を落とさない)。
     * 🔴 **`nextViewMode` を通さない**(着地前レビュー 1)── あれは
     *    「タイル再押下で閉じる」ための規則であって、退避は**開く**である。
     *    通すと、塞がれて無反応だからもう一度押した回に**開いた面を閉じる**。
     */
    // 🔴 **予定表は左の列の「予定」タブへ退避する**(#673 段②)── 中央に開くと
    //    本文が消える(#292 段⑤ の理由)。振り分けは `openViewHere` の 1 か所
    openInPane: (v) => openViewHere(dispatcher, v, openBrowse, focusSearch),
    // 🔴 左に居場所が無い面(2 ペイン / SQL)は、塞がれても黙って中央へ落とさない(#1087)。聞いて「開く」と答えた人だけ中央で開く(下の askOpenCentered)
    hasPaneHome,
    fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
    // 🔴 押した瞬間に返事をする(#685 動線レビュー 欠陥 7)── 塞がれた回は
    //    2.5 秒まるごと無反応で、user は「効いていない」と読んでもう一度押す
    notify: (message) => dispatcher.dispatch({ type: 'OP_NOTICE', message }),
    // 🔴 左に居場所が無い面は、聞いて「開く」と答えた人だけ中央で開く(依頼 147)── 黙って本文を隠さない
    askOpenCentered: (message) =>
      confirmInApp(document.querySelector<HTMLElement>('[data-pkc-slot="root"]') ?? document.body, message, {
        okLabel: 'この画面で開く',
        cancelLabel: 'やめる',
      }).then((a) => a === 'ok'),
    openCentered: (v) => openView(dispatcher, v),
    // 🔴 探す面に入れて開く語(#2216 の 5)
    ...(find === undefined || find === '' ? {} : { find }),
  });
}

/**
 * 🔴 **マニュアルを独立した窓で開く**(#645。user 要望 2026-08-31)。
 *
 * > 「**ヘルプの中からマニュアルをアプリとして出してください**」
 *
 * ⚠ **`openViewTile` を通さない** ── あちらは PKC をもう 1 枚読み込む
 *   (実測 +29.6MB / プロセス +1)。しかもその窓でもマニュアルは
 *   `max-height: 60vh` の箱のままで、**読みにくさが 1 ミリも変わらない**。
 * ⚠ ここも**配線だけ** ── 組み立てと文言は `manual-window.ts` /
 *   `features/help/manual-doc.ts` に在る(この file はどの test からも
 *   実行されない ── CLAUDE.md §2)。
 */
/**
 * いまアプリが出している見え方(配色 / 文字の大きさ / 地と字の色)。
 * ⚠ 配色と地の色は**設定の保存ではなく、画面に効いている値**を読む ── OS に従っている人の
 *   配色は保存されていない(`theme.ts` の M-7)ので、属性から取る。
 * 🔴 **文字の大きさだけは保存から読む**(2026-09-02 hotfix)── 画面に効いている値は
 *   選んでいなくても既定の 13px だが、焼いたマニュアルは**選んでいなければ触らない**
 *   (`manual-page.ts` の boot script は保存が無ければ CSS の既定のまま。I6 で揃えるまで
 *   それは 14px だった)。効いている値を渡すと、**何も変えずにもう一度押しただけで窓の字が
 *   14px → 13px に縮んだ**(着地前レビューが拾った)。boot と同じ門(`chosenTextScale`)で
 *   読めば、2 回目は 1px も動かない。
 */
function currentAppearance(): ManualAppearance {
  const root = document.documentElement;
  const computed = getComputedStyle(root);
  const nonEmpty = (v: string): string | null => (v.trim() === '' ? null : v.trim());
  const chosen = chosenTextScale();
  return {
    theme: root.getAttribute('data-pkc-theme'),
    tone: root.getAttribute('data-pkc-tone'),
    accent: root.getAttribute('data-pkc-accent'),
    textSize: chosen === null ? null : textScaleSpec(chosen).size,
    bg: nonEmpty(computed.getPropertyValue('--bg')),
    fg: nonEmpty(computed.getPropertyValue('--fg')),
  };
}

/**
 * 🔴 持ち歩ける 1 枚に焼き込んだマニュアルの page(#648 段③)。⚠ document ごとに 1 つ ──
 *   `blob:` URL は窓 1 枚に 1 回(開いている間は同じ URL、閉じたら revoke して次は新しく作る
 *   ── `portable-manual.ts` の「寿命」)。
 *   素の PKC3(焼き込みが無い)では `url()` が `null` を返すだけで、経路は変わらない。
 */
const portableManual = portableManualPage(document);

function openManualTile(
  dispatcher: Dispatcher,
  markdown: { render(text: string, opts?: { currentContainerId?: string }): Promise<string> },
  /**
   * 一時の知らせ。⚠ **既に開いていた回に何か言う**ため ── `focus()` が窓を手前へ
   * 出せるかはブラウザ次第で、出せなかった回は「押しても何も起きない」に見える。
   */
  notify: (text: string) => void,
): Promise<unknown> {
  const appearance = currentAppearance();
  return openManualWindow({
    title: MANUAL_WINDOW_TITLE,
    version: versionText(),
    text: MANUAL_TEXT,
    sections: manualSections(MANUAL_TEXT),
    render: (text) => markdown.render(text),
    /**
     * 🔴 焼いた 1 枚(`manual.html`)は **build の生成物の隣**に在る(段②)。
     * ⚠ 持ち歩ける 1 枚(portable = この document 自身が bundle を抱えている)には
     *   隣に無い ── 1 枚の中に焼き込んだ同じ page を `blob:` URL で渡す(#648 段③)。
     *   焼き込みの無い旧い 1 枚では `null` → `about:blank` に組む経路へ落ちる。
     * ⚠ `document.baseURI` から引く ── Pages の `/` と `/dev/` の両方で同じビルドが
     *   動く(`base: './'`)ので、絶対 path を書かない。
     */
    pageUrl:
      readBundle(document) === null
        ? new URL(MANUAL_PAGE_FILE, document.baseURI).href
        : portableManual.url(appearance),
    // 🔑 焼いた page と同じ関数で同じ印を組む(`/dev/` でも原文が変われば入れ替わる)
    tag: manualBuildTag(versionText(), MANUAL_TEXT),
    appearance,
  }).then((win) => {
    // 🔴 **開けなかったら理由を出す**(押しても何も起きないボタンにしない)
    if (win === null) {
      dispatcher.dispatch({
        type: 'OP_FAILED',
        error: 'マニュアルのウィンドウを開けませんでした。ブラウザのポップアップの許可を出してください',
      });
      return win;
    }
    // 🔴 窓の寿命を見張る ── 閉じたら blob を返す(持ち歩ける 1 枚だけ。素の PKC3 では何もしない)
    portableManual.watch(win.window);
    // 🔑 **既に開いていた回も、押した手応えを返す**(前へ出せたか分からないので言う)
    if (win.reused)
      notify('マニュアルのウィンドウを前に出しました(見えないときは、ウィンドウを切り替えてください)');
    // 🔑 古い版の窓を入れ替えた回は、読んでいた所が先頭へ戻る ── 理由を言う(動線レビュー I3)
    else if (win.swapped)
      notify(
        // ⚠ **逃げ道の字も揃える**(#649 の着地後レビュー ②)── 前へ出せない環境が在るのは
        //    再利用の回と同じである。片方にだけ書いていると、出なかった回に user が探す所を失う
        'マニュアルが新しくなったので、ウィンドウを入れ替えました(先頭から出ます。見えないときは、ウィンドウを切り替えてください)',
      );
    return win;
  });
}

/**
 * 1 回限りの合図。⚠ `store-proxy.ts` の `makeTabId` と**同じ倒し方**
 * (`randomUUID` が無い箱でも通る)。
 * ⚠ `formatViewDeepLink` は `[A-Za-z0-9_-]+` しか通さないので、`.` を含めない。
 */
function makeViewWindowToken(): string {
  const c = globalThis.crypto;
  return c && 'randomUUID' in c ? c.randomUUID() : `w-${Math.random().toString(36).slice(2)}`;
}

/**
 * 🔴 **この窓は PKC 自身が開いたものか**(#685 着地前レビュー 🔴1)。
 * ⚠ 「断片がノートを名指す」だけでは足りない ── **user が写した URL** でも真になり、
 *   そのふつうのタブで「別の窓で開く」が二度と効かなくなる。判断は
 *   `deep-link.ts` の `noteOpenedByUs` に在る。
 */
let openedByUs = false;

/** boot(設計メモ §1): lease → worker init(または #177 の proxy 接続)→ メタ一覧 → SYS_BOOTED。 */
export async function startApp(root: HTMLElement): Promise<AppHandle> {
  /**
   * 🔴 **可搬単一 HTML かどうかを、いちばん先に決める**(#400 段③)。
   *
   * ⚠ 鍵の名前・放送路の名前・器の名前が**全部これで決まる**ので、lease を
   *   取る前でなければならない。⚠ `file://` では鍵も放送路も scheme 全体で
   *   1 個なので、名前を切らないと**別のバンドルのタブと繋がる**(実測)。
   * ⚠ 素の PKC3 では `null` ── 以下の既定値がそのまま効き、経路は変わらない。
   */
  const portable = await resolvePortableStart(document);
  bootWasPortable = portable !== null;
  const lease = acquireWriterLease(
    portable ? bundleLockName(portable.bundle.id) : undefined,
  );
  const proxyDeps = portable ? { channel: bundleChannelName(portable.bundle.id) } : {};

  /**
   * 🔴 **同じノートの付箋を 2 枚作らない台帳**(#685、user 裁定 2026-09-04)。
   *
   * ⚠ **`main.ts` は判断を持たない** ── 台帳の規則も便りの綴りも
   *   `note-window-registry.ts` に在る(この file はどの test からも実行されない)。
   * ⚠ 放送路が無い箱(古いブラウザ / test)では**常に空**になり、
   *   今までどおり 2 枚目が開く(壊れる方向へは倒れない)。
   * 🔴 **`portable` が解けた後で建てる**(着地前レビュー ⚠5)── 可搬単一 HTML は
   *   `file://` で開かれ **origin が全部 `file://` に潰れる**ので、放送路の名前を
   *   バンドルごとに切らないと、**別のバンドルの窓**が「すでに開いています」と
   *   断り、`raise` が**別の HTML の窓**を手前に出す(台帳の鍵は `lid` = 衝突する)。
   */
  const noteChannel = portable
    ? `${NOTE_REGISTRY_CHANNEL}:${portable.bundle.id}`
    : NOTE_REGISTRY_CHANNEL;
  /**
   * 🔴 **「探す」から開いている窓へ頼まれた語**(#1102 段①)。⚠ `dispatcher` は台帳より
   * **後**に建つので、箱だけ先に置き、建った後で埋める(台帳の便りが先に届いても落ちない)。
   */
  let jumpFromRaise: ((find: string) => void) | null = null;
  /** 🔴 台帳が増減したら、ノートのタブの「別ウィンドウ」印を揃える(#1982 段 5-5)。`dispatcher` が建つ前は空(建った後で埋める)。 */
  let syncExternalTabs: (() => void) | null = null;
  const noteRegistry = createNoteRegistry({
    onChange: () => syncExternalTabs?.(),
    channel: typeof BroadcastChannel === 'function' ? new BroadcastChannel(noteChannel) : null,
    id: makeViewWindowToken(),
    // ⚠ 「前に出る」は実測できていない(headless では親子とも `hasFocus` が真)──
    //    例外を投げないことだけ確かめてある。だから**画面の字では約束しない**
    onRaise: (find) => {
      window.focus();
      // 🔑 前に出すだけで終わらせない ── 「探す」で押したのなら、当たった所へ送って塗る
      if (find !== undefined) jumpFromRaise?.(find);
    },
  });
  /**
   * 🔴 **同じ週のウィンドウは 2 枚作らない台帳**(#855。Gemini 裁定 = #1163 のコメント 6104130726 の 3)。
   * ⚠ 付箋の台帳と**同じ仕掛け・別の放送路**(週の鍵と lid を取り違えない)。判断は
   *   `schedule-deep-link.ts`(`openOrRaiseWeekWindow`)── ここは台帳と窓を渡すだけ。
   */
  const scheduleChannel = portable
    ? `${SCHEDULE_REGISTRY_CHANNEL}:${portable.bundle.id}`
    : SCHEDULE_REGISTRY_CHANNEL;
  const scheduleRegistry = createNoteRegistry({
    channel: typeof BroadcastChannel === 'function' ? new BroadcastChannel(scheduleChannel) : null,
    id: makeViewWindowToken(),
    // ⚠ 付箋と同じく「前に出る」は実測できていない ── 例外を投げないことだけ。字では約束しない
    onRaise: () => window.focus(),
  });
  const todayKey = (): string => {
    const at = new Date();
    return dateKey(at.getFullYear(), at.getMonth() + 1, at.getDate());
  };
  if (typeof window === 'object') {
    // ⚠ **閉じない。名乗りを 1 通出すだけ**(着地前レビュー ⚠2)── `pagehide` は
    //    bfcache へ入るときにも飛ぶので、ここで放送路を閉じると戻ってきた窓が壊れる
    window.addEventListener('pagehide', () => noteRegistry.leave());
    // 🔴 週の窓の台帳も同じ作法(閉じない。名乗りを 1 通出すだけ)
    window.addEventListener('pagehide', () => scheduleRegistry.leave());
  }

  /**
   * 🔴 **「この入れ物は捨てた」を他のタブへ伝える路**(#986 段③)。
   *
   * ⚠ **名前は可搬単一 HTML ごとに切る** ── `file://` では origin が全部
   *   `file://` に潰れるので、切らないと**別のバンドルのタブ**が読み込み直す
   *   (`noteChannel` と同じ理由・同じ形)。
   * 🔑 受けたタブが持っているのは**もう存在しない入れ物の一覧**である ──
   *   書こうとしても worker の `need()` が投げるだけ(幽霊 DB は建たない)だが、
   *   **理由の読めないエラーに当たり続ける**ので読み込み直す。
   * ⚠ ただし**編集中なら黙って捨てない**(`wipedElsewhere`)── 打った字は
   *   `AppState` にしか無い。
   */
  const wipedChannel = connectWipedChannel({
    channel:
      typeof BroadcastChannel === 'function'
        ? new BroadcastChannel(portable ? `${WIPED_CHANNEL}:${portable.bundle.id}` : WIPED_CHANNEL)
        : null,
    id: makeViewWindowToken(),
    /**
     * ⚠ **判断はここに書かない**(`wipedElsewhere`)── この file はどの test からも
     *   実行されない(CLAUDE.md §2)。⚠ `dispatcher` も `ask` もまだ無いので、
     *   **繋がるまでは今までどおり読み込み直す**口にしておく(`repaintStatus` と同じ作法)。
     */
    onWiped: () => onContainerWiped(),
  });
  let onContainerWiped: () => void = () => location.reload();
  /** 本体が戻るのを待っている(依頼 360)。⚠ 待つ間に自分が本体へ昇格したら、読み込み直す。 */
  let wipedWaiting = false;
  bootLease = lease;

  /**
   * 🔴 **可搬単一 HTML の保存**(#400 段③)。
   *
   * 🔑 **holder になったタブだけが armed される** ── 実 worker を持っているのは
   * holder だけなので、器へ書けるのも holder だけである。follower の書込も
   * holder が実行するので、`onMutation` は 1 か所で足りる(CLAUDE.md §7)。
   * ⚠ **昇格した回も arm する** ── 忘れると、本体タブが閉じた後に続きを書いた
   *   ぶんが**丸ごと保存されない**(閉じるまで誰も気づけない)。
   */
  let persist: PortablePersist | null = null;
  let persistState = '';
  /**
   * 🔴 **「保存中…」**(#828 ①。user 推薦)。
   *
   * ⚠ 題名の書換えは画面が**先**、disk が**後**なので、押した直後に読み直すと
   *   **題名だけが元へ戻る**ことがある(混んでいるとき 8 回中 4 回)。
   * 🔑 だから**書いている間だけ**帯に出す ── 消えたら書き終わりである。
   * ⚠ **判断はここに書かない**(`saving-line.ts`)── この file はどの test からも
   *   実行されない(CLAUDE.md §2)。ここは**繋ぐだけ**。
   */
  const saving = new SavingIndicator(() => repaintStatus());
  /**
   * 🔴 **書き込みの最中にタブを閉じる・読み直すときだけ「離れますか」**(#1056)。
   * ⚠ 判断は `unload-guard.ts` ── ここは**繋ぐだけ**(0 件のときは何も出さない)。
   */
  const unloadGuard = createUnloadGuard(window);
  /** ⚠ `paint` はずっと後で組まれるので、繋がるまでは何もしない口にしておく。 */
  let repaintStatus: () => void = () => undefined;
  const armPersist = (storage: {
    client: StoreClient;
    replayed: ReplayResult | null;
    seqFloor: number;
  }): void => {
    const real = storage.client;
    if (portable === null || persist !== null) return;
    /**
     * 🔴 **画像の保存 + 変更分の日誌**(#1589 の根治)。⚠ 繋ぎ方(番号を控える順・捨てる条件・再生後の畳み直し)は
     *   `portable-wiring.ts` が持つ ── この file はどの test からも実行されない(CLAUDE.md §2)。ここは**繋ぐだけ**。
     */
    const wiring = connectPortableWiring({
      backend: portable.journal,
      exportImage: async () => (await real.request({ op: 'exportImage' })).image,
      writeImage: ({ savedAt, image, snapshotSeq }) =>
        portable.store.write({ exportedAt: portable.bundle.exportedAt, savedAt, image, snapshotSeq }),
      replayed: storage.replayed,
      seqFloor: storage.seqFloor,
      onState: (st) => {
        persistState = persistStatusText(st);
        repaintStatus();
      },
      /**
       * 🔴 **器に着くまでの間に離れようとしたら「離れますか」**(#1589)。可搬版の保存は
       *   「溜めて 1.2 秒待つ → 画像を書き出す → 器へ書く」で、**どの段で閉じても**消える。
       *   ⚠ 保存領域への書込(`onWriting`)とは別の持ち主 ── `'portable'` の名前で数える。
       */
      onUnsaved: (unsaved) => unloadGuard.setWriting(unsaved, 'portable'),
      onJournalError: (why) => console.error('pkc3: 変更の控えを書けませんでした', why),
      // 🔴 再生の失敗は黙らない ── メッセージ集積地へ(集積地は後で組まれるので、組まれた後に出す)
      onReplayProblem: (text) => {
        replayProblem = text;
      },
    });
    persist = wiring.persist;
    portableJournal = wiring.journal;
    /** 🔑 「離れますか」を出す瞬間から流し始める(user が留まれば、その分だけ早く着く)。 */
    unloadGuard.onLeave(() => void persist?.flush().catch(() => undefined));
    /**
     * 🔴 **閉じる前に流す。** ⚠ `beforeunload` だけに頼らない ── モバイルでは
     *   飛ばないことがある。`visibilitychange`(hidden)が唯一ほぼ確実な合図で、
     *   `pagehide` がその次点である。
     */
    const flush = (): void => void persist?.flush().catch(() => undefined);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    window.addEventListener('pagehide', flush);
  };
  /** 再生に失敗した op の知らせ(`armPersist` が置き、メッセージ集積地が組まれた後に出す)。 */
  let replayProblem: string | null = null;
  /** 🔴 日誌(`armPersist` が組む)。⚠ 組まれるまで・素の PKC3 では何もしない。 */
  let portableJournal: PortableJournal | null = null;
  /**
   * 🔴 **索引の片づけの係**(#999 段③)。⚠ 組むのは effect 層ができた後(`storeEffects` の下)── ここは
   *   **書込の通知を渡す口だけ**を先に置く(host は何度か作られる: 起動 / 待機からの昇格)。
   * ⚠ 数える場所は `StoreProxyHost.onMutation` の 1 か所(自タブの書込も follower の書込も通る)。
   */
  let autoOptimizer: AutoOptimizer | null = null;
  const persistHook = {
    journal: {
      begin: (req: unknown): { commit(): void; abort(): void } =>
        portableJournal?.begin(req) ?? { commit: (): void => undefined, abort: (): void => undefined },
    },
    onMutation: (): void => {
      persist?.touch();
      autoOptimizer?.noteWrite();
    },
  };
  const immediateHeld = await lease.immediate;

  /**
   * 🔴 多重タブ(#177)。lease を取れたタブ(本体)は実 worker + StoreProxyHost。
   * 取れないタブは ProxyStoreClient(メインのタブ経由)で **同じアプリをそのまま開く**
   * ── PKC2 でできていた「複数タブで別々のノートを開く・編集する」を戻す。
   * 本体が旧ビルド(handshake 応答なし)のときだけ、従来の待機に落ちる。
   * `sync` は編集ロックと changed の口 ── 昇格で実体が host に替わるので let。
   */
  let client: StoreClientLike;
  let init: InitResult;
  /**
   * 🔴 **いまの保存先**(#1087、添付の見直し)。`init` は起動の 1 回だけ決まるが、昇格(`conn.promote`)と
   *   救出の開き直し(`reopenStorage`)は保存先を開き直す ── そこでメモリへ落ちることがある。
   *   添付の整理(残骸の判定)はこちらを読む(起動のときの値で読むと、メモリへ落ちた回に本来の添付を消しうる)。
   */
  let liveVfs: InitResult['vfs'] | null = null;
  let sync: TabSync;
  let followerConn: ProxyStoreClient | null = null;
  /**
   * 🔴 **このタブが writer リースの保持者か**(#205)。⚠ **昇格で真になる** ──
   * 「呼ぶたびに読む」だけでは足りず、**変わる値**を持たないと門が開かない。
   * ⚠ `followerConn` を流用しない(あれは接続の口であって、役ではない)。
   */
  let writerHolder = false;

  if (immediateHeld) {
    writerHolder = true;
    const real = await initStorage(portable);
    armPersist(real);
    const host = new StoreProxyHost({ client: real.client, init: real.init, ...proxyDeps, ...persistHook });
    client = host.localClient();
    init = real.init;
    sync = host;
  } else {
    followerConn = await ProxyStoreClient.connect({ ...proxyDeps });
    if (followerConn?.initResult) {
      client = followerConn;
      init = followerConn.initResult;
      sync = followerConn;
    } else {
      followerConn = null;
      /**
       * 従来の待機 ── ただし**待っている間も本体の名乗りを聞き直す**(レビュー M-5)。
       * 本体がまだ boot 中(worker init が handshake の 1.5 秒に間に合わない)なだけの
       * とき、一度の時間切れで旧式待機に永久落ちしていた。lease が来るか、本体と
       * handshake できるかの早い方で進む。⚠ lease を優先する ── handshake の相手が
       * 死んだ直後なら、こちらが本体になるのが正しい。
       */
      showRootText(root, '別のタブまたはウィンドウで開いています。そちらを閉じると、ここで続きが開きます…');
      let held = false;
      const heldP = lease.whenHeld.then(() => {
        held = true;
      });
      while (!held) {
        await Promise.race([heldP, new Promise((r) => setTimeout(r, 2000))]);
        if (held) break;
        const again = await ProxyStoreClient.connect({ ...proxyDeps, handshakeTimeoutMs: 800 });
        if (held) {
          again?.terminate();
          break;
        }
        if (again) {
          followerConn = again;
          break;
        }
      }
      if (followerConn?.initResult) {
        client = followerConn;
        init = followerConn.initResult;
        sync = followerConn;
      } else {
        followerConn = null;
        await heldP;
        // 🔴 待った間に先のタブが書いた分を落とさない ── 起動の画像ではなく器の最新から開く(T1)
        const real = await initStorage(await latestPortable(portable));
        armPersist(real);
        const host = new StoreProxyHost({ client: real.client, init: real.init, ...proxyDeps, ...persistHook });
        client = host.localClient();
        init = real.init;
        sync = host;
        // 🔴 **待った末に本体になった経路でも控える**(#1409)。ここが無いと `isHolder` /
        //    `holdsWriterLease` / `isHost` が偽のまま ── Office の保存の引き取り・索引の片づけ・
        //    縮める・起動時の検めが、このタブでは閉じたままになる(boot と昇格にだけ在った)
        writerHolder = true;
      }
    }
  }
  /**
   * 🔴 **昇格の購読は 2 枚目の接続ができた直後に張る**(T4)。⚠ 以前は boot の最後に張っていたので、
   *   `resolveContainer` / `loadSnapshot` の途中で本体が閉じると**誰も昇格させず、要求が 10 秒で時間切れ**になった。
   * ⚠ ここでやるのは**接続の乗り換えだけ**(後ろで組まれる `paint` / `onRemoteChanged` などには触れない ──
   *   まだ TDZ)。画面・購読の付け替えは、後ろの `promotion.then(...)` が受ける。
   * ⚠ `whenHeld` は 1 度しか解決しないので、昇格は 1 回しか走らない。
   */
  let promotedHost: StoreProxyHost | null = null;
  let promotedInit: InitResult | null = null;
  const promotion: Promise<{ error: unknown } | null> | null = followerConn
    ? (() => {
        const conn = followerConn;
        return lease.whenHeld.then(async () => {
          try {
            // 🔴 失敗したら握った lock を手放す(#1087)── 動かないタブが握り続けると、
            //    読み込み直したタブが書き手になれない
            await promoteOrReleaseLease(lease, () => conn.promote(async () => {
              const r = await initStorage(await latestPortable(portable));
              // 🔴 保存先が開けず空のメモリへ落ちたら、昇格を失敗にする(T2)── 空のまま書き手を名乗らない
              if (isPromotionMemoryFallback({ portable: portable !== null, vfs: r.init.vfs })) {
                r.client.terminate();
                throw new Error('保存先を開けませんでした');
              }
              liveVfs = r.init.vfs;
              // ⚠ 昇格でも arm する(忘れると、続きを書いたぶんが丸ごと保存されない)
              armPersist(r);
              const host = new StoreProxyHost({
                client: r.client,
                init: r.init,
                heldLocks: conn.heldEditLocks(),
                ...proxyDeps,
                ...persistHook,
              });
              promotedHost = host;
              promotedInit = r.init;
              // 🔑 promote はここが返した client を**以後の全要求 + バッファ吐き出し**に
              //    使う ── localClient()(mutation を放送する包み)を返すことで、
              //    乗り換え直後の書込も残りの follower へ届く
              return { client: host.localClient(), init: r.init };
            }));
            return null;
          } catch (e) {
            return { error: e };
          }
        });
      })()
    : null;
  /**
   * 🔴 **この端末のコンテナ id は、DB に聞いて決める**(#260)。
   *
   * 直す前はここに `'default'` という**全インストール共通の定数**が在った。
   * `pkc://<cid>/entry/<lid>` の「自分のコンテナか」は**文字列の等値**なので
   * (`features/link/permalink.ts`)、**他人の PKC3 が書いた参照**が
   * 「自分のもの」と判定され、押しても居ない lid を指すリンクになっていた。
   *
   * ⚠ **既存の DB は `'default'` のまま返る** ── cid は全テーブルの区画鍵
   *   (`WHERE cid = ?`)なので、採番し直すと既存データがまるごと見えなくなる。
   * ⚠ 「読んで、無ければ作る」を**ここで 2 回に分けない** ── 初回起動に
   *   タブが 2 枚在ると、別々の cid を挿して器が 2 つに割れる(worker 側の
   *   `resolveContainer` が 1 op で閉じている)。
   */
  const resolved = await resolveContainerCompat(
    {
      resolveContainer: (title) => client.request({ op: 'resolveContainer', title }),
      openLegacyContainer: async (legacyCid, title) => {
        await client.request({ op: 'openContainer', cid: legacyCid, title });
      },
    },
    CONTAINER_TITLE,
  );
  const cid = resolved.cid;
  /**
   * 🔴 **編集の錠の口は、このタブで 1 つ**(#1087)。「別のタブが編集中か」の確かめと編集に入る側の取得が
   * **別々の口**だと、同じノートで重なったとき確かめる側の返却が編集の錠まで落とす(`edited-elsewhere.ts`
   * の `probeEditLock`)。別のタブ・窓が編集中のノートへ書き足さないための問い合わせ(#529 W5-d)も
   * ここを通る。⚠ `sync` は昇格で実体が替わるので**呼ぶたびに読む**。
   */
  const editLockPort: EditLockPort = makeEditLockPort(() => sync, cid);
  /**
   * 🔴 **採番した id を器に出す**(#260)。user 向けの表示ではなく、
   * `data-pkc-boot="ready"` と同じ**検査のための契約**である。
   *
   * ⚠ 出さないと、実機で「boot の cid が描画まで届いているか」を確かめる術が
   *   無くなる ── cid が端末ごとに違う値になったので、smoke が自分で
   *   `pkc://<自分>/entry/<lid>` を組み立てられない(#100 段① の smoke は
   *   `'default'` が定数だったからこそ書けていた)。渡し忘れる変異は
   *   「全部よそ扱い」に落ちて**静かに通ってしまう**。
   */
  root.setAttribute('data-pkc-container', cid);
  /**
   * 🔴 **メッセージの口を、client / cid が確定した時点で渡す**(設計 doc §7、段②a)。
   * ⚠ できるだけ早く ── これより後に投げた `postMessage` は、渡すまでの間は
   *   控え(IndexedDB)へ積まれるだけになる(黙って消えはしないが、書けるのが遅れる)。
   */
  appMessagePost.attach({
    cid,
    appendMessage: (req) => client.request({ op: 'appendMessage', ...req }),
  });
  /**
   * 🔴 **端末間の同期(#2000 段 2)の入 / 切を worker に教える**。⚠ 入のときだけ、ノートを消すと削除の記録を残す
   * (切の間は同期の行を 1 本も書かない)。起動時・切り替え時・メインのタブに昇格して新しい worker になったときに送る。
   */
  /** worker に伝え終えた入 / 切(未達 = `null`)。⚠ 失敗を握りつぶさない: メッセージへ積み、次の同期の操作の前にやり直す。 */
  let syncConfiguredAs: boolean | null = null;
  /** 🔴 worker の同期の記録を入にするか ── 端末間の同期か AI ピア連携(#2160 段 2)のどちらかが入なら入。 */
  const syncWanted = (): boolean => appSyncEnabled.enabled() || appSyncAiEnabled.enabled();
  const configureSync = async (): Promise<void> => {
    const want = syncWanted();
    try {
      await client.request({ op: 'syncConfigure', enabled: want });
      syncConfiguredAs = want;
    } catch (e) {
      syncConfiguredAs = null;
      // 🔴 ステータスバーでなくメッセージ(system 領域)へ。入のまま worker が知らないと、同期が断られる(worker 側の門)
      appMessagePost.post({
        kind: 'problem',
        source: 'sync',
        text: `端末間の同期の設定(${want ? 'オン' : 'オフ'})を保存領域へ伝えられませんでした。次に差分を書き出す・取り込むときにやり直します: ${errorText(e)}`,
      });
      throw e;
    }
  };
  /** 同期の操作の前に呼ぶ。伝え済みならすぐ戻り、未達・食い違いならやり直す(失敗は throw)。 */
  const ensureSyncConfigured = async (): Promise<void> => {
    if (syncConfiguredAs === syncWanted()) return;
    await configureSync();
  };
  void configureSync().catch(() => undefined);
  /**
   * 🔴 **job の束ねを、閉じる前に必ず流す**(設計 doc §7、段②b)。
   * ⚠ `beforeunload` だけに頼らない ── モバイルでは飛ばないことがある。
   *   `visibilitychange`(hidden)が唯一ほぼ確実な合図で、`pagehide` がその次点
   *   (上の永続化の flush と同じ理由)。呼ばないと、閉じる直前に溜まった
   *   job のメッセージがそのまま消える。
   */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') appMessagePost.flushJobBuffer();
  });
  window.addEventListener('pagehide', () => appMessagePost.flushJobBuffer());
  // boot と再読込は**同じ経路**で state を作る(取込後に別の作り方をしない ──
  // 分岐が増えると「取込直後だけ壊れる」型の差分が入る)
  // 🔑 2 つは独立なので**同時に送る**(#1087)── 直列に待つと、往復 1 回ぶん起動と再読込が遅れる。
  //   要求は id で待つので取り違えない(本体の StoreClient も follower の ProxyStoreClient も)。
  // 🔴 添付の登録の大きさも同じ往復で読んで控える(#2197 ①)── 再読込のあとでも、まだ開いていない大きい CSV の
  //   DuckDB 予告が出る。⚠ SQLite の行だけ(Blob は読まない)。読めなくても起動は止めない(予告が出ないだけ)。
  const loadSnapshot = async () => {
    const [metaRows, relationRows, assetRows] = await Promise.all([
      client.request({ op: 'listEntryMetas', cid }),
      client.request({ op: 'listRelations', cid }),
      client.request({ op: 'listAssetMetas', cid }).catch(() => null),
    ]);
    if (assetRows !== null) seedAssetByteSizes(assetRows);
    return { metas: metaRows.map(metaFromRow), relations: relationRows.map(relationFromRow) };
  };
  const { metas, relations } = await loadSnapshot();

  const dispatcher = new Dispatcher();
  // 🔴 **「探す」から頼まれた語で、いま開いているノートの当たった所へ送って塗る**(#1102 段①)。
  //   判断(編集中は塗らない / 選んでいない物は塗らない)は reducer の `SEARCH_JUMP_START` が持つ
  jumpFromRaise = (find) => {
    const lid = dispatcher.getState().selectedLid;
    if (lid !== null) dispatcher.dispatch({ type: 'SEARCH_JUMP_START', lid, query: find });
  };
  /**
   * 🔴 **未読の数を state へ写す**(設計 doc §7、段②a)。
   * ⚠ **`appMessagePost` が数の正本**(post のたび・`seedUnread` のたび)、
   *   ここは写すだけ ── 判定を 2 か所に置かない(CLAUDE.md §7)。
   */
  appMessagePost.onUnreadChanged((count) =>
    dispatcher.dispatch({ type: 'MESSAGES_UNREAD_SET', count }),
  );
  /**
   * 🔴 **開いているメッセージのノートは、新しい知らせが書かれたら読み直す**(#1087)。
   * ⚠ 既読にはしない(読み直すだけ。未読の数は上の写しが決める)。連続して書かれる分は 300ms で束ねる。
   */
  {
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    appMessagePost.onWritten((lid) => {
      if (dispatcher.getState().selectedLid !== lid) return; // 開いていなければ要らない
      pending.add(lid);
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        const lids = [...pending];
        pending.clear();
        for (const l of lids) dispatcher.dispatch({ type: 'MESSAGES_BODY_REFRESH', lid: l });
      }, 300);
    });
  }
  /**
   * 🔴 **別のタブの書込 / 既読を受ける**(#1087)。書込の放送路(`NOT_BROADCAST`)は変えず、
   * 軽い合図を別に流す(`message-sync.ts` ── 1 秒に 1 回までにまとめる)。
   * ⚠ 読み直すかはここで決める:**開いている lid が含まれるときだけ**本文を読み直し、
   *   未読は「メッセージ」が含まれるときだけ数え直す(処理の記録の書込では何も読まない)。
   * ⚠ 判断は reducer(`MESSAGES_BODY_REFRESH` は選択中の lid だけ)と `seedUnreadFromDisk` が持つ ──
   *   この file はどの test からも実行されない(CLAUDE.md §2)ので、ここは繋ぐだけ。
   */
  {
    const recountUnread = (): void => {
      void appMessagePost
        .seedUnreadFromDisk(() => client.request({ op: 'getBody', cid, lid: SYSTEM_MESSAGE_LID }))
        .catch(() => {
          /* 読めなかった ── 今の数のまま */
        });
    };
    const sync = connectMessageSync({
      channel:
        typeof BroadcastChannel === 'function'
          ? new BroadcastChannel(portable ? `${MESSAGES_CHANNEL}:${portable.bundle.id}` : MESSAGES_CHANNEL)
          : null,
      id: makeViewWindowToken(),
      win: window,
      readAtKey: READ_AT_KEY,
      onRemoteWritten: (lids) => {
        for (const l of lids) dispatcher.dispatch({ type: 'MESSAGES_BODY_REFRESH', lid: l });
        if (lids.includes(SYSTEM_MESSAGE_LID)) recountUnread();
      },
      onReadElsewhere: recountUnread,
    });
    appMessagePost.onWritten((lid) => sync.changed(lid));
  }
  /**
   * 🔴 **確認はアプリ自身のダイアログ**(#299 段③、2026-08-21。user 裁定
   *   「ブラウザの方のアラートはマウスの動線が多くてウザいから、自前の方が嬉しい」)。
   *
   * ⚠ ここに在った「抑止されたら理由を出す」緩和は**根ごと要らなくなった** ──
   *   Chromium の「このページにこれ以上ダイアログを表示させない」は
   *   native の `confirm` にしか効かないからである。
   * ⚠ **`whenAbsent` も消えた**:「confirm が無い環境」という状態が無くなった。
   */
  const ask = (message: string, opts: ConfirmOptions = {}): Promise<boolean> =>
    confirmInApp(root, message, opts).then((a) => a === 'ok');
  /**
   * 知らせるだけ(native の `alert` の置き換え)。
   * ⚠ **捨てない** ── 断りの理由はこれでしか届かないので、器は重なったら順番に出す。
   * 🔴 **モーダルを出す前に post する**(設計 doc §7、段②a)── `alertInApp` の
   *   3 か所のうちの 1 つ(残り 2 つは `binder.ts` の `db-rescue-*`)。
   */
  const tell = (message: string): Promise<void> => {
    appMessagePost.post({ kind: 'result', source: 'app', text: message });
    return alertInApp(root, message).then(() => undefined);
  };
  /**
   * 🔴 **別のタブが捨てたと聞いたとき、打っていた字を黙って捨てない**(#986 段③)。
   * ⚠ 20 行下の更新の案内(`createUpdatePrompt`)と**同じ答え**にしてある(§7)。
   */
  onContainerWiped = (): void => {
    /**
     * 🔴 **章の欄の打ちかけも守る**(#1044 段2、F-C)。⚠ 直す前は
     *   `phase === 'editing'` だけを見ていたので、章の欄(`phase` は `ready` の
     *   まま)に打っていても**聞かずに読み込み直していた**。
     */
    const plan = wipedElsewhere(hasUnsavedTyping(dispatcher.getState()));
    /**
     * 🔴 **本体のタブが戻るのを待ってから読み込み直す**(依頼 360)。⚠ 直す前は聞いた瞬間に読み込み直し、
     *   まだ結果を表示している途中の本体と話せず「起動に失敗しました」になった(そのタブは本体が戻っても直らない)。
     *   本体の役を持つタブ(本体自身 / 昇格したタブ)はこれまでどおり、すぐ読み込み直す。判断は `reloadAfterWipe`。
     */
    const reloadWhenMainBack = (): void => {
      const conn = followerConn;
      reloadAfterWipe({
        follower: conn !== null && sync === conn,
        onMainBack: (fn) => {
          wipedWaiting = true;
          return conn === null ? () => {} : conn.onHolderBack(fn);
        },
        say: (text) => showStatus(text),
        reload: () => location.reload(),
      });
    };
    if (plan.ask === null) {
      reloadWhenMainBack();
      return;
    }
    // 🔴 danger ── 打った字は AppState にしか無いので、本当に戻せない
    void ask(plan.ask, { okLabel: 'このタブを読み込み直す', danger: true }).then((yes) => {
      if (yes) reloadWhenMainBack();
    });
  };
  // 🎨 配色は**枠より先**に当てる ── 後だと一瞬だけ既定色で描かれて瞬く
  const bootTheme = initialTheme();
  applyTheme(document.documentElement, bootTheme);
  // 「OS に合わせる」(何も保存していない場合を含む)なら、起動後の OS の切り替えにも付いていく
  syncThemeFollow(document.documentElement);
  // 🔴 別のウィンドウで選んだ配色を、開いたままの自分にも当てる(#1087 S2)
  watchThemeFromOtherWindows(document.documentElement, window);
  // 📄 紙面も**枠より先**(同じ理由 ── 後だと 42rem で 1 度組んでから広がる)。
  // ⚠ ここでは**保存しない**(`applyPageFormat` は当てるだけ)── 保存するのは
  //    user が選んだときだけ(`theme.ts` の M-7 と同じ)
  applyPageFormat(document.documentElement, initialPageFormat());
  // 🔴 **印刷レイアウト表示**も枠より先(v4.0 Phase 1 / PR-03)── 後だと 1 度ふつうに組んでから紙になる。⚠ 保存しない(当てるだけ)
  applyPrintLayout(document.documentElement, initialPrintLayout());
  /**
   * 🔴 **本文の置き場所も枠より先**(#722、2026-09-08)── 理由は紙面と同じで、
   *   後だと**一瞬だけ中央で組んでから左へ飛ぶ**。
   * ⚠ ここでは**保存しない**(`applyProseAlign` は当てるだけ)。
   */
  applyProseAlign(document.documentElement, initialProseAlign());
  /**
   * 🔤 **文字の大きさも枠より先**(#504。理由は配色・紙面と同じ ── 後だと
   *   一瞬だけ既定の大きさで組んでから跳ねる)。
   * ⚠ ここでは**保存しない**(`applyTextScale` は当てるだけ)── 保存するのは
   *   user が選んだときだけ。
   */
  applyTextScale(document.documentElement, initialTextScale());
  watchTextScaleFromOtherWindows(document.documentElement, window);
  // 🎨 アクセントの色・字体も枠より先(#1982 段 4。保存しない = 当てるだけ)
  applyAccent(document.documentElement, initialAccent());
  applyFont(document.documentElement, initialFont());
  watchAppearanceChoiceFromOtherWindows(document.documentElement, window);
  /**
   * 🔴 **段組みも枠より先**(#505 段①。理由は上と同じ)。
   * ⚠ **保存しない**(当てるだけ)── 保存は user が選んだときだけ。
   */
  applyReadColumns(document.documentElement, initialReadColumns());
  /**
   * 🔴 **段の境界線の濃さも枠より先**(#525。理由は上と同じ)。
   * ⚠ **保存しない**(当てるだけ)── 保存は user が選んだときだけ。
   */
  applyColumnRule(document.documentElement, initialColumnRule());
  /**
   * 🔴 **本文の中のタグの見せ方を戻す**(#550 段③)。⚠ 段の境界線と**同じ作法** ──
   *   印を 1 つ当てるだけで、描き直しは要らない(骨組みは markdown が常に出す)。
   */
  applyTagBadge(document.documentElement, initialTagBadge());
  // 🔴 紙面・置き場所・段数・段の境界線・タグの見せ方も、別のウィンドウの変更に付いていく(#1087)
  watchAppearanceFromOtherWindows(document.documentElement, window);
  // 🔴 別のウィンドウで切り替えた印刷レイアウト表示にも付いていく(v4.0 Phase 1 / PR-03)
  watchPrintLayoutFromOtherWindows(document.documentElement, window);
  /**
   * 🔴 **タグの色を読んで当てる**(#1457)。色は器のデータ(`settings` 表)── 端末の好みではない。
   * ⚠ 起動を待たせない(読めなくても札は灰色で出るだけ)。
   */
  void client
    .request({ op: 'listTagColors', cid })
    .then((list) => applyTagColors(document, list))
    .catch(() => {});
  /**
   * 🔴 **ノートのピン留め**(#1377)── 色と同じく器のデータ(`settings` 表)。端末の好みではないので、バックアップに入り、
   * 別の端末にも運ばれる。画面の写し(`appNotePins`)は**いつも正本(storage)を読み直して**揃える。
   */
  const reloadNotePins = (): Promise<void> =>
    client
      .request({ op: 'listNotePins', cid })
      .then((list) => appNotePins.setAll(list))
      .catch(() => {});
  appNotePins.attach(
    async (lid, on) => {
      await client.request({ op: 'putNotePin', cid, lid, on });
    },
    // 書けなかった ── 画面だけ留まっている状態を残さない(正本を読み直す)
    () => void reloadNotePins(),
  );
  /**
   * 🔴 **ノートの色ラベル**(#1982 段 4)── ピン留めと同じく器のデータ。画面の写し(`appNoteLabels`)は正本(storage)を読み直して揃える。
   */
  const reloadNoteLabels = (): Promise<void> =>
    client
      .request({ op: 'listNoteLabels', cid })
      .then((list) => appNoteLabels.setAll(list))
      .catch(() => {});
  appNoteLabels.attach(
    async (lid, color) => {
      await client.request({ op: 'putNoteLabel', cid, lid, color });
    },
    () => void reloadNoteLabels(),
  );
  // 写しが動いたら state へ(行の左の線・色の絞りは state を読んで描く)。⚠ 読み込みより先に張る
  appNoteLabels.onChange(() => dispatcher.dispatch({ type: 'SET_NOTE_LABELS', labels: appNoteLabels.all() }));
  // 🔴 色で絞るスマートフォルダ(`smart-label`)は、色の書込が終わってから集め直す(書込を追い越すと古い色で当たる)
  wireLabelSmartRescan(appNoteLabels, () => dispatcher.getState().smartHits, (a) => dispatcher.dispatch(a));
  // 🔴 ピン留めの写しをタブへも渡す(#1982 段 5 ── 追い出し・並びがピン留めを見る)
  appNotePins.onChange(() => dispatcher.dispatch({ type: 'SET_NOTE_PINS', lids: appNotePins.list() }));
  void reloadNoteLabels();
  void (async () => {
    await reloadNotePins();
    /**
     * 🔴 **旧い版が端末(localStorage)に残したピン留めを、一度だけ取り込んで移す**(#1377)。
     * ⚠ この器の分だけ取り込み(他の器の分は、その器を開いたときに)、取り込んだ分は端末の記憶から消す ── 二重に持たない。
     * ⚠ 書けなかったら端末の記憶は消さない(次の起動でやり直す)。
     */
    const moved = await migrateLegacyNotePins(
      cid,
      localStorage,
      (lid) => client.request({ op: 'putNotePin', cid, lid, on: true }).then(() => undefined),
      (lid) => appNotePins.has(lid),
    ).catch(() => -1);
    if (moved !== 0) await reloadNotePins();
  })();
  const regions = buildShell(root);
  /**
   * 🔴 **長い取り込み・書き出しの「やめる」ボタン**(台帳 #1852 束 F2 / 依頼 253)。結果の欄(`regions.notices`)に、仕事が少し長引いたときだけ出す。
   * ⚠ いつ出すか・どの仕事の印かの判断は `job-control.ts`。ここは欄へ描く配線だけ。
   */
  const jobs = createJobControl({
    show: (panel) => showJobPanel(regions.notices, panel),
    hide: () => hideJobPanel(regions.notices),
  });
  /**
   * 🔴 **版面が入れ替わったときに面を描き直す口**(#671)。⚠ `center` はずっと後で
   *   組まれるので、繋がるまでは何もしない口にしておく(`repaintStatus` と同じ形)。
   */
  let repaintOnLayout: () => void = () => undefined;
  /**
   * 🔴 **縦のホイールを横送りへ読み替える**(#505)。⚠ これが無いと段組みは
   *   マウスだけでは読めない(実測: 縦ホイールで 1px も動かない)。
   * 🔑 器ごとではなく **shell に 1 本**(本文の器は開くたびに作り直される)。
   */
  installColumnWheel(root);
  /**
   * 🔴 **段の高さを px で入れ、器の変化に追随させる**(#505)。
   * ⚠ **これが無いと本文が黙って消える** ── flex が決めた高さでは段が増えず、
   *   溢れた分を `overflow-y: hidden` が刈る(実測 87px 見えなくなった)。
   */
  installColumnFit(root);
  /**
   * 🔴 **畳んだペインを起動時に戻す**(#197)。⚠ これをやらないと「覚える」が
   * 成立せず、user 指示「同じものが常に同じ場所にある」に反する ── 畳んで閉じ、
   * 開き直すと全部戻っている、という画面になる。
   */
  /**
   * 🔴 **スマホ用画面の見張りを張る**(#632 段①)。
   *
   * ⚠ ここには「**畳んだペインの復元より前**に張らないと、起動の 1 回だけ
   *   畳まれた列がスマホでも復元される」と書いてあったが、**成り立っていなかった**
   *   (2026-09-02 の着地前レビュー)── `install` は `wasPhone` を `null` から始めるので
   *   **必ず 1 回 `onToggle` を撃つ**。つまり下の 1 行は入れ替えても消しても最終の DOM は
   *   同じで、順序は何も守っていなかった(CLAUDE.md §1 の no-op)。
   * 🔑 守っているのは `applyPaneVisibility` の中の `appPhone.isPhone()` **1 か所**である。
   *   下の呼びを残すのは、**boot の読み手に「畳みを復元している」を見せるため**であって、
   *   順序のためではない。
   * ⚠ 外さない(アプリと同寿命)── `applyPaneVisibility` と同じ。
   */
  /**
   * 🔴 **スマホ⇄パソコンを跨いだら、面も描き直す**(#671 の着地前レビュー G、
   *   2026-09-04 に実測)。
   *
   * ⚠ 直す前は `applyPaneVisibility` しか呼んでおらず、**面の描画は 1 度も
   *   走らなかった** ── 2 ペインの操作の字は「1 枚だけか」で変わるのに、
   *   窓の幅は `state` を 1 バイトも動かさないので `render` に届かない。
   *   実測(375 → 1440 に広げた直後):**2 枚とも出ているのに字は「F6右へ移す」**
   *   のまま(スマホ用の字が残る)。何か 1 つ触るまで直らなかった。
   * 🔑 口は `repaintStatus` と同じ形にする ── `center` はここより後で組まれるので、
   *   繋がるまでは何もしない口にしておく。
   */
  appPhone.install(root, undefined, () => {
    applyPaneVisibility(root, appPanes.getHidden());
    repaintOnLayout();
  });
  applyPaneVisibility(root, appPanes.getHidden());
  /**
   * 🔴 **低い窓では追記欄を最初から畳む**(#701)。⚠ 畳みの復元の**後**に張る ──
   *   こちらの畳みは記録の上に重ねるだけなので順序で壊れはしないが、読み手に
   *   「記録 → こちらの畳み」の順で見せる。⚠ 外さない(アプリと同寿命)。
   */
  installAppendAutofold(root);
  /**
   * 🔴 **決めた大きさも起動時に戻す**(#497)。⚠ 畳んだ状態と**対**である ──
   * 片方だけ戻すと「畳んだのは覚えているのに幅は既定」という半端な画面になる。
   */
  applyPaneSizes(root, appPaneSizes.get());
  /** 🔴 掴んで大きさを変える配線(#497)。⚠ 外さない(アプリと同寿命)。 */
  // 🔴 線を引いて畳んだ直後の「○○を戻す」(#2380 / Q-078)
  installPaneResize(root, { onGripFold: (id) => offerPaneRestore(dispatcher, id) });
  /** 🔴 `title` を上側のツールチップへ引き上げる(#1982 A3)。⚠ 外さない(アプリと同寿命)。 */
  installTooltip(document);
  /** 🔴 編集中に刷っても、編集欄の中身を全部紙に出す(#1163 依頼 71-2)。⚠ 外さない(アプリと同寿命)。 */
  installEditorPrint(window);
  /** 🔴 板の塊を掴んで動かす配線(#283 P4-b)。⚠ 外さない(アプリと同寿命)。 */
  installPlaceDrag(root, dispatcher, editLockPort);
  /** 🔴 付箋に乗せて ● を掴み、別の付箋へ引いて繋ぐ配線(#530 段③d)。⚠ 外さない(アプリと同寿命)。 */
  installPlaceConnect(root, dispatcher, editLockPort);
  /**
   * 🔴 **ボードの無限キャンバスのバー**(v4.0 Phase 2 / PR-09)── 見え方・倍率は画面だけで済ませ、
   * 「いつもキャンバスで開く」だけを本文へ書く(`SET_CANVAS_LAYOUT`)。⚠ 外さない(アプリと同寿命)。
   */
  /**
   * 🔑 別のタブが編集中のノートには書かない(付箋をつなぐ `place-connect.ts` と同じ形)── キャンバスの書く口の共通の門。
   * @returns 書いたか(断ったら理由を出して `false`)
   */
  const canvasWrite = (lid: string, fire: () => void, suffix: string): Promise<boolean> => {
    if (elsewhereCheckNotNeeded(dispatcher, editLockPort, lid)) {
      fire();
      return Promise.resolve(true);
    }
    return editedElsewhereReason(dispatcher, editLockPort, lid).then((why) => {
      if (why !== null) {
        dispatcher.dispatch({ type: 'OP_FAILED', error: `${why}(${suffix})` });
        return false;
      }
      fire();
      return true;
    });
  };
  installCanvasViewport(root, {
    setDefault: (lid, on) => {
      void canvasWrite(lid, () => dispatcher.dispatch({ type: 'SET_CANVAS_LAYOUT', lid, on }), '表示の既定は変えていません');
    },
    // 🔴 複数選択の整列(v4.0 Phase 2 / PR-10)── 1 回の書込 = 1 手の「元に戻す」
    movePlaces: (lid, moves) => {
      void canvasWrite(lid, () => dispatcher.dispatch({ type: 'MOVE_PLACES', lid, moves }), '付箋は動かしていません');
    },
    groupPlaces: (lid, lines) => {
      void canvasWrite(lid, () => dispatcher.dispatch({ type: 'GROUP_PLACES', lid, lines }), 'グループにしていません');
    },
    writeBlocked: (lid) => bodyWriteBlockReason(dispatcher.getState(), lid),
    /**
     * 🔴 **手書きを置く**(v4.0 Phase 2 / PR-10)── 焼いた PNG を既存の添付の経路(`attachOne`。2 つ目の添付口を作らない)で
     * 保存し、描いた場所へ付箋 1 枚を書く(`ADD_PLACE` の `image` = 1 回の本文書込)。
     * ⚠ 添付はボードと同じフォルダへ、開いているボードを動かさずに作る(`keepSelection`)。
     * ⚠ 書く前に門を確かめる ── 書けないのに添付だけ残さない。
     */
    placeDrawing: async (lid, png, rect) => {
      /**
       * 🔑 **書けるかを先に確かめる**(着地前レビュー)── 書けないのに添付だけ残さない。
       *   門は付箋を置くとき(`ADD_PLACE`)と同じ 3 つ: 編集・取り込みの門 / 画面に本文が在る / 末尾が閉じている。
       */
      const refusal = (): string | null => {
        const st = dispatcher.getState();
        const blocked = bodyWriteBlockReason(st, lid);
        if (blocked !== null) return blocked;
        const shown = screenBodyOf(st, lid);
        if (shown === null) return 'ボードが画面に出ていないため、手書きを置けませんでした';
        if (endsInsideOpenBlock(shown)) return PLACE_OPEN_BLOCK_REFUSAL;
        return null;
      };
      const first = refusal();
      if (first !== null) {
        dispatcher.dispatch({ type: 'OP_FAILED', error: first });
        return false;
      }
      let ok = false;
      await canvasWrite(
        lid,
        () => {
          ok = true;
        },
        '手書きは置いていません',
      );
      if (!ok) return false;
      let out: Awaited<ReturnType<typeof attachOne>> = null;
      await withAssetGate.queued(async () => {
        const st = dispatcher.getState();
        const parentLid = resolveCanonicalParents(st.entryMetas, st.relations).get(lid) ?? null;
        out = await attachOne(
          dispatcher,
          attachDeps,
          { name: '手書き.png', type: 'image/png', size: png.size, blob: png },
          undefined,
          { parentLid, keepSelection: true },
        );
      });
      const attached = out as Awaited<ReturnType<typeof attachOne>>;
      if (attached === null) return false;
      /**
       * 🔴 **置けたかは「本文の書換の依頼が出たか」で見る**(エラーの字の差分では見ない ── 同じ字が続くと成功に化ける)。
       *   添付の間に編集が始まった・本文が変わったなどで置けなければ、作った添付を片付けて理由を出す(描いた線は面に残る)。
       */
      let requested = false;
      const off = dispatcher.onEvent((ev) => {
        if (ev.type === 'REQUEST_BODY_REWRITE') requested = true;
      });
      try {
        if (refusal() === null) {
          dispatcher.dispatch({
            type: 'ADD_PLACE',
            lid,
            x: rect.x,
            y: rect.y,
            image: { asset: attached.assetKey, w: rect.w, h: rect.h },
          });
        }
      } finally {
        off();
      }
      if (requested) return true;
      const why = refusal() ?? '手書きを置けませんでした';
      dispatcher.dispatch({ type: 'DELETE_ENTRY', lid: attached.lid });
      dispatcher.dispatch({ type: 'OP_FAILED', error: `${why}(描いた線はそのまま残しています)` });
      return false;
    },
  });
  /**
   * 🔴 **予定の札を、指でも掴んで動かせるようにする配線**(#855 決1)。
   * ⚠ マウスは既存の HTML5 drag(`binder.ts`)のまま ── ここは指・ペンだけを
   *   受ける(`schedule-drag.ts` の docstring)。⚠ 外さない(アプリと同寿命)。
   */
  installScheduleDrag(root, dispatcher);
  /**
   * 🔴 **「日」「週」の時間の目盛りで、札を動かして時刻を変える配線**(#855 段 B-1)。
   * ⚠ 目盛りの札はマウス・ペン・指ともここが掴む(上の `installScheduleDrag` は目盛りの札を受けない)。
   *   外さない(アプリと同寿命)。
   */
  installScheduleGridDrag(root, dispatcher);
  /**
   * 🔴 **「日」「週」の目盛りの空いた所をドラッグして、予定を作る配線**(#855 段 B-2)。
   * ⚠ 札の上で始めたドラッグは受けない(上の `installScheduleGridDrag` の仕事)。外さない(アプリと同寿命)。
   */
  installScheduleGridCreate(root, dispatcher, editLockPort);
  /**
   * 🔴 **別のタブで変えたキー割当を、このタブにも効かせる**(#256)。
   * ⚠ これが無いと「2 枚目のタブで割り当て直したのに、1 枚目は再読込まで古いまま」に
   * なる ── 割当は端末の手癖なので、タブごとに違うのは事故である。
   * ⚠ 外さない(アプリと同寿命)── 外す先が無いのは `applyPaneVisibility` と同じ。
   */
  appKeymap.watchOtherTabs(window);
  /**
   * 🔴 **説明のショートカットを、いまの割当で組み立て直す**(2026-08-19)。
   *
   * ⚠ 直す前はボタンの `title` に `(Ctrl+N)` を**直書き**していたので、
   * **mac では既定のままでも 6/6 が食い違い**、user が割り当てを変えると
   * 説明だけが古い綴りのまま残っていた。
   * ⚠ **boot で 1 回だけでは足りない** ── 割当が変わったら呼び直す
   * (別タブで変えたときも `watchOtherTabs` 経由でここへ来る)。
   */
  wireShortcutHints(root);

  // ⚠ 配色の選択欄は**設定の画面**に在る(段⑨c で移した)。合わせるのは
  //    `settings/theme.ts` の sync の仕事 ── ここに 2 本目を置かない
  //    (P8 段㉕:帯を探す死んだ同期が残っており、常に空振りしていた)
  // 🔑 左の列は**探し方**で切り替わる(P8 段⑤)。中央は常に「開いているノート」
  // assets: bytes は IDB Blob(sqlite には meta のみ)。表示は lend/dispose 規律
  // ⚠ **左の列より先に作る** ── 録ったものの面(#683 段①)が中身を借りるので、
  //    渡せないと「聞く」が出ない(押せない口を出すより、出さないほうが正しい)
  const blobs = new AssetBlobStore();
  /**
   * 🔴 **借りる口は 1 つ**(#683 段①)。⚠ 面ごとに object literal を書くと、
   *   cid の束ね方が 2 か所に散る(§7)── 中央の面も左の列もこれを使う。
   */
  const assetLender = {
    lend: (key: string) => blobs.lendObjectUrl(cid, key),
    getBlob: (key: string) => blobs.get(cid, key),
    // 🔴 本文の音・動画の種類は登録の mime で決める(#1087。Blob の type は空のことがある)
    listMimes: async (): Promise<ReadonlyMap<string, string>> =>
      new Map(
        (await client.request({ op: 'listAssetMetas', cid })).flatMap((m): Array<[string, string]> =>
          m.mime ? [[m.key, m.mime]] : [],
        ),
      ),
  };
  /**
   * 🔴 **借り終えたら面を描き直す口**(#683 段①)。⚠ 借りは非同期なので、
   *   届いた時点で誰かが `render` を呼び直さないと**器が出ない**。
   * ⚠ `browse` / `center` はここより後で組まれるので、繋がるまでは何もしない口
   *   にしておく(`repaintStatus` / `repaintOnLayout` と同じ形)。
   */
  let repaintPanes: () => void = () => undefined;
  /**
   * 🔴 **パソコンのフォルダ**(#215 段①②。🟣 Gemini 裁定 2026-10-01)。
   * ⚠ **handle の持ち主はこの 1 つだけ**(state にも IndexedDB にも置かない ── `local-folder.ts`)。
   *   描画(`browse`)と押し口(`services.localFolder`)に**同じ物**を渡す。
   * ⚠ 取り込みの口(`openLocalFile`)は boot の終わりで繋がる(それまで押されても何も起きない)。
   */
  let openLocalFile: (item: LocalFileItem) => Promise<void> = async () => undefined;
  const localFolder = new LocalFolder({
    picker: windowDirectoryPicker(),
    // 🔴 Office の file を 1 つ選んで開く口(#432)と、開いていた階層の記憶(#215)
    filePicker: windowFilePicker(),
    // 🔴 Office の行を押した瞬間(最初の await より前)に窓を確保する(#432)── 許可・読み込みは後。判断は `open-local-office.ts`
    reserve: (name) => {
      if (!isOfficeUsable(appOfficePack.isInstalled(), appOfficePack.capability())) return false;
      reservedWindowFresh = officeWindow.open({ name, expectDocument: true }).kind === 'opened';
      return true;
    },
    place: appPcFolderPlace,
    open: (item) => openLocalFile(item),
    fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
    onChange: () => repaintPanes(),
  });
  /**
   * 🔴 **パソコンのフォルダとの同期**(#1455 の後半)。⚠ handle の持ち主はこの 1 つだけ(描画と押し口に同じ物を渡す)。
   * 判断は `features/folder-sync/folder-sync.ts`、読み書きは `platform/folder-sync.ts` ── ここは配線だけ。
   * ⚠ `importDeps` / `storeEffects` / `showStatus` はこの後で組まれる(押されるのは boot の後 ── 閉包で引く)。
   */
  /** 同期フォルダ(#2000 段 3)の状態の一言。⚠ 実体は後で組まれる(それまでは空)── 起動の途中の塗りで TDZ に当たらない。 */
  let syncFolderStatus: () => string = () => '';
  /** 🔴 同期が「パスフレーズを入れる」で止まっているときの、状態の欄のボタンの字(段 4b-B。`null` = 出さない)。 */
  let syncUnlockLabel: () => string | null = () => null;
  /** 🔴 端末間の同期の即応の入口(#2151)── 接続している間だけ「今すぐ同期」「同期の詳細」。 */
  let syncQuick: () => { available: boolean; running: boolean } = () => ({ available: false, running: false });
  /** 🔴 常時見える同期の LED(#2160 段 1)の姿。同期の実体ができるまではオフとして描く。 */
  let syncIndicatorModel: () => SyncIndicatorModel = () => buildSyncIndicatorModel(null, null, false);
  /** 🔴 AI ピア連携の LED(#2160 段 2)の姿と、「いまの状態」の 1 行。実体ができるまではオフ(LED は出さない)。 */
  let syncAiIndicatorModel: () => SyncIndicatorModel = () => buildSyncIndicatorModel(null, null, false, { channel: 'ai' });
  let syncAiStatus: () => string = () => '';
  const folderSync = new FolderSync({
    picker: windowSyncPicker(),
    // 🔴 別のタブ・ウィンドウが同じフォルダを同期していたら重ならない(`navigator.locks`。無い環境は排他なし)
    lock: windowSyncLock(),
    cid: () => cid,
    notes: () =>
      [...dispatcher.getState().entryMetas.values()].map((m) => ({
        lid: m.lid,
        title: m.title,
        archetype: m.archetype,
        updatedAt: m.updatedAt,
        chars: m.bodyChars,
      })),
    isBusy: (lid) => unsavedTypingLidOf(dispatcher.getState()) === lid,
    ready: () => {
      const s = dispatcher.getState();
      return s.phase === 'ready' && s.sectionDraft === null;
    },
    settle: async () => {
      await storeEffects?.settled();
    },
    readBody: async (lid) => (await client.request({ op: 'getBody', cid, lid })) ?? null,
    editedElsewhere: async (lid) => {
      try {
        return (await editedElsewhereReason(dispatcher, editLockPort, lid)) !== null;
      } catch {
        return true; // 確かめられないときは置き換えない
      }
    },
    replaceBody: (lid, body) =>
      dispatcher.dispatch({
        type: 'REIMPORT_BODY',
        lid,
        body,
        notice: '「{title}」の本文を、同期しているフォルダのファイルの内容に置き換えました(前の本文は履歴に残っています)',
      }),
    // 🔴 取り込みは既存の 1 本(`importFiles`)。⚠ 同期の途中でノートを開かない・知らせを重ねない(`focus` / `notify` / `report` を外す)
    adopt: async (files) => {
      let got: readonly string[] = [];
      await importFiles(
        dispatcher,
        {
          ...importDeps,
          focus: () => undefined,
          notify: () => undefined,
          report: () => undefined,
          imported: (lids) => {
            got = lids;
          },
        },
        files,
      );
      return got;
    },
    askAdopt: (message) => ask(message, { okLabel: '取り込む', cancelLabel: '取り込まない' }),
    /**
     * 🔴 **同期の結果・失敗の知らせは、メッセージ(システムのノート)へ**(CLAUDE.md §2-3)。ステータスバーに出すのは
     *   状態だけ(`folderSync.statusLine()` ── 「同期しています…」「最終同期 HH:MM」)。⚠ `OP_FAILED` は使わない
     *   (state.error がステータスバーの errorLine に出てしまう)。
     */
    say: (text) => appMessagePost.post({ kind: 'result', source: 'folder-sync', text, fixedHead: fixedHeadForLabels(text, SYNC_MESSAGE_LABELS) }),
    fail: (text) => appMessagePost.post({ kind: 'problem', source: 'folder-sync', text, fixedHead: fixedHeadForLabels(text, SYNC_MESSAGE_LABELS) }),
    // 状態が変わったら、PC タブとステータスバーの両方を描き直す(`paint` は後で組まれる ── 押されるのは boot の後)
    onChange: () => {
      repaintPanes();
      paint();
    },
  });
  const browse = new BrowseRouter(
    regions.sidebar,
    regions.browseHost,
    appBrowseMode.get(),
    undefined,
    assetLender,
    () => repaintPanes(),
    localFolder,
    folderSync,
  );
  const inspector = new InspectorRenderer(regions.inspector);
  // 🔴 右のペインの目次で、いま読んでいる見出しを光らせる(#1966 2-B)。送りは 1 フレームに 1 回まで採寸する
  installInspectorTocSpy(root);
  /**
   * 右の列の「本文で使う添付」で、説明文の空の添付に**元の file 名**を出す(#1207 I4)。
   * 名前は添付ノートの frontmatter にあるので、持ち主の逆引き(`findAssetOwner`)から取る。
   * ⚠ `client` は昇格で実体が替わるので**呼ぶたびに読む**。
   */
  inspector.setAssetNameResolver(
    async (assetKey) =>
      ((await client.request({ op: 'findAssetOwner', cid, assetKey })) as { name: string | null })
        .name,
  );
  /**
   * 🔴 **既定はフォルダ、前回の選択を覚える**(#240 段⑤。user 指示 2026-08-17)。
   * ⚠ 既定は `browse-mode.ts` 1 か所が持つ ── ここに書くと、また 4 か所に散る。
   */
  let browseMode: BrowseMode = appBrowseMode.get();
  /**
   * 🔴 **可搬単一 HTML に焼かれた添付を器へ戻す**(#400 段④)。
   *
   * ⚠ DB 画像が持っているのは添付の**目録の行**だけである(bytes は IDB Blob)──
   *   戻さないと、配られた 1 枚は**画像が全部欠けた状態**で開く。
   * ⚠ 判断と 1 件ずつ流す規律は `portable-assets.ts` が持つ(この file は
   *   どの test からも実行されない ── CLAUDE.md §2)。
   * 🔑 2 回目の起動では器に在るので飛ばす(節点だけ外す)。
   */
  let portableAssetNote = '';
  if (portable !== null) {
    /**
     * 🔴 **焼き込みが読み戻せなかったことを、黙らせない**(#996)。⚠ 直す前は
     *   `choice.why` を**画面のどこへも出していなかった** ── 空の PKC が開いても、user は
     *   理由を知らず、バックアップが壊れたとも気づけない。
     * 🔑 字は `portable-boot.ts` が組む(`choice.why`。この file はどの test からも走らない)。
     *   出すのは**読めなかったときだけ**(ふだんの「新しい保存領域を作ります」等は出さない)。
     *   状態の行(消えやすい)と、メッセージ(残る)の両方へ。
     */
    if (portable.embeddedFailure !== null) {
      portableAssetNote = `⚠ ${portable.choice.why}`;
      appMessagePost.post({ kind: 'problem', source: 'portable-boot', text: portable.choice.why });
    }
    if (replayProblem !== null) {
      portableAssetNote = [portableAssetNote, `⚠ ${replayProblem}`].filter((t) => t !== '').join(' — ');
      appMessagePost.post({ kind: 'problem', source: 'portable-journal', text: replayProblem });
    }
    const r = await restoreEmbeddedAssets(document, cid, blobs);
    if (r.failed > 0)
      portableAssetNote = [
        portableAssetNote,
        `⚠ 添付 ${r.failed} 件を読み込めませんでした(その分は画像が出ません)`,
      ]
        .filter((t) => t !== '')
        .join(' — ');
  }
  /**
   * 🔴 **Office(LibreOffice wasm)の別窓**(#88 / O3-c)。
   *
   * ⚠ ここは**道具を渡すだけ** ── 「開けるか / 開けないならなぜか」の判断は
   * `office-open.ts` が持つ(`main.ts` は原文 pin の test しか無い面なので、
   * 判断を置くと全 tests 緑のまま取り違える ── CLAUDE.md 2026-08-08)。
   * ⚠ 窓も worker も**ここでは起きない**(`OfficeWindow` は放送の口を開くだけ)。
   */
  const officePack = new OfficePackStore();
  /**
   * 一式の設置・削除(#88 / O6-a)。⚠ **判断は実体が持つ** ── ここは
   * 進捗の行き先(画面の控え)を渡すだけ。
   */
  const officeInstaller = new OfficePackInstaller({
    store: officePack,
    onProgress: (text) => appOfficePack.setProgress(text),
  });
  // ⚠ 変数に出すのは **`watchOfficeHang` にも同じ 1 個を渡す**ため(#135)。
  //    2 個作っても放送は両方に届く(同名の別 instance には配られる)ので**動いてしまう** ──
  //    だから壊れ方は静かである:BroadcastChannel が 1 本余計に開きっぱなしになり、
  //    「窓が開いているか」の控えが 2 か所に分かれる。**同じ窓の状態は 1 か所で持つ**
  /**
   * 🔴 **手元のファイルを Office で開く控え**(#432)。⚠ **session 限り** ──
   * 判断も寿命も `local-office-files.ts` が持つ(ここは配線だけ)。
   */
  // 🔴 書き戻せない保存(許可が無い / 対応していないブラウザ)は、ダウンロードで渡す(#432)
  const localOffice = new LocalOfficeFiles((name, bytes) =>
    downloadBlob(name, new Blob([bytes as BlobPart], { type: 'application/octet-stream' })),
  );
  const officeWindow = new OfficeWindow({
    // 🔴 #433 の計測(flag `office.inputLog`)── 窓を開くたびに読み直す
    //    (フラグ画面で切り替えたら、次に開く窓から効く)
    inputLog: () => appFlags.isOn(FLAG_OFFICE_INPUT_LOG.name),
    // 🔴 #88: Office の入口は多いが、窓を開く依頼は必ずここを通る ── 初回の案内(外部画像)はこの 1 か所で出す
    onOpen: () => void announceOfficeImageNote(appOfficeImageNote, (text) => showStatus(text)),
  });
  /**
   * 🔴 **ノート(lid)が「いま」持っている添付の key**(frontmatter が正本)。
   * 🔑 保存の引き取り(`readAttachment`)と、窓を読み直すときの引き直し(`currentAssetKey`)の
   * **同じ問い**なので 1 か所にする(§7)。
   */
  const currentAttachmentKey = async (lid: string): Promise<string | null> => {
    const meta = dispatcher.getState().entryMetas.get(lid);
    if (meta?.archetype !== 'attachment') return null;
    const body = (await client.request({ op: 'getBody', cid, lid })) ?? null;
    if (body === null) return null;
    return readAttachmentMeta(body).assetKey;
  };
  /**
   * 🔴 **保存していない編集の控え(影)**(#1228 段 2)。⚠ 書くのは窓(`public/office/office-shadow.js`)── ここは
   * 「Office で開く」を押したとき**読む**側。判断は `office-shadow-shelf.ts` / `features/office/office-shadow.ts` が持つ。
   * 🔑 正本の更新時刻はノートの `updatedAt`(`entryMetas`)── 呼ぶたびに読む(値を固めない)。
   */
  const officeShadows = createOfficeShadows({
    /**
     * 🔴 比べる相手は**添付の中身が最後に保存された時刻**(`attachment.history` の最新 `savedAt`。無ければ
     *   ノートの作成時刻)。⚠ ノートの `updatedAt` ではない ── 題名やタグを直しただけで動き、控えの門が
     *   黙って閉じる(UX レビュー 2026-10-03)。判断は `attachmentSavedAt`(features)。`client` は昇格で替わるので呼ぶたびに読む。
     */
    savedAt: async (lid) => {
      const body = ((await client.request({ op: 'getBody', cid, lid })) ?? null) as string | null;
      return attachmentSavedAt(body, dispatcher.getState().entryMetas.get(lid)?.createdAt ?? null);
    },
  });
  const officeOpener = createOfficeOpener({
    officeWindow,
    // 🔴 控えが在るなら、開く前に訊く(#1228 段 2)。⚠ 確認の字は `features/office/office-shadow.ts`
    shadow: { ...officeShadows, ask: (offer) => pickOfficeShadowInApp(root, offer.at) },
    // 🔴 窓を「読み込み直す」とき、保存済みの最新を渡す(#1228 穴①)
    currentAssetKey: currentAttachmentKey,
    // 🔴 窓を開く / 読み直す前に、預かってある保存を先に取り込む(O-7)。判断は `office-save-back.ts` の `adoptFor`
    adoptHeld: (lid) => officeSaveBack.adoptFor(lid),
    isPackInstalled: () => appOfficePack.isInstalled(),
    readAsset: async (assetKey) => {
      const blob = await blobs.get(cid, assetKey);
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    },
    /**
     * 🔴 **「挿入 → 画像」に、そのノートの添付(画像)を並べる**(#146 裁定 A)。
     * ⚠ ここは**道具を渡すだけ** ── 何を並べるか・上限・名前は
     * `office-note-images.ts` / `features/office/office-images.ts` が持つ。
     * ⚠ `client` は昇格で実体が替わるので**呼ぶたびに読む**。
     */
    listNoteImages: (lids) =>
      listNoteImages(
        {
          getBody: async (lid) => (await client.request({ op: 'getBody', cid, lid })) ?? null,
          findOwner: async (assetKey) =>
            ((await client.request({ op: 'findAssetOwner', cid, assetKey })) as { lid: string | null })
              .lid,
          // ⚠ bytes は読まない ── IDB の Blob は大きさと種類だけ先に分かる
          blobInfo: async (assetKey) => {
            const blob = await blobs.get(cid, assetKey);
            return blob ? { size: blob.size, type: blob.type } : null;
          },
        },
        lids,
      ),
    openNoteLid: () => dispatcher.getState().selectedLid,
    /**
     * 🔑 既存の全文検索(`searchEntries`)で「その添付の key を本文に持つノート」を引く ──
     * 新しい口は作らない。⚠ 数件で切る(1 つの文書を何十ものノートが使っていても、
     * 並べる画像の元が際限なく増えない。上限は `office-images.ts` の合計 64 MB が最後に止める)。
     */
    usersOfAsset: async (assetKey) =>
      (
        (await client.request({ op: 'searchEntries', cid, query: assetKey, limit: 8, raw: true })) as {
          lids: string[];
        }
      ).lids,
    notify: (text) => showStatus(text),
  });
  /**
   * markdown を描く口。⚠ **アプリ全体で 1 個**(P8 段⑲)── 面や書出しが
   * それぞれ作ると worker lease がその数だけ立ち、常駐が増える。
   * ⚠ 作っただけでは worker は起きない(`WorkerLease` は遅延起動)。
   */
  const markdown = new MarkdownClient();
  const center = new CenterRouter(
    regions.detail,
    undefined,
    assetLender,
    markdown,
    /**
     * 🔴 **ライブエディタの本文書込**(2026-08-05。S5)。renderer は dispatch
     * しない(層規約)ので、`UPDATE_OPEN_BODY` はここで投げる。
     * ⚠ **同期で投げる**── 保存ボタンは textarea の blur(= 確定)より後に
     * 走るので、ここが同期なら state は既に新しい本文を持っている。
     */
    (body) => dispatcher.dispatch({ type: 'UPDATE_OPEN_BODY', body }),
    /**
     * 🔴 **いまどこに保存しているか**(#811 の 2 番目)。⚠ **関数で渡す** ──
     *   このタブは途中で**本体へ昇格**しうるので、boot の一瞬を写すと
     *   古い字を出し続ける(`init` は昇格で差し替わる)。
     * 🔑 字は `storage-notice.ts` が 1 か所で持つ ── ここは値を渡すだけである
     *   (この file はどの test からも実行されない ── CLAUDE.md §2)。
     */
    () => storageWhereLine(init.vfs, init.fallbackReason),
    // 🔴 録ったものの中身を借り終えた合図(#683 段①)── 左の列と同じ口を渡す
    () => repaintPanes(),
    /**
     * 🔴 **板が、置いたノートの本文を欲しがっている**(#529 W3-①)。renderer は dispatch
     * しない(層規約)ので、ここで投げる。⚠ 判断は reducer(`PLACE_BODIES_WANTED`)が持つ。
     */
    (lids) => dispatcher.dispatch({ type: 'PLACE_BODIES_WANTED', lids }),
    // 🔴 パソコンのフォルダ(#300)── 左のタブ・押し口と**同じ 1 つ**
    localFolder,
  );
  // いま居る場所の印(変わったときだけ属性を触る)
  let markedView: string | null = null;
  const markView = (view: string) => {
    if (view === markedView) return;
    // ⚠ 設定ボタンは**左の列**へ移った(P10 で上の帯を撤去)── 探す先も変える。
    // 🔴 探す先は shell 全体(#1206 D1)── 畳んだ縁のボタンも同じ印を持つ
    markCollectionView(root, view);
    markedView = view;
  };
  markView('detail');
  /**
   * 探し方のタブ(左の列)。⚠ **中央のビューとは別の軸**なので印も別に持つ。
   * 🔴 印の付け方は `markBrowseTabs` **1 か所**へ寄せた(#720)── 見た目の印
   *   (`data-pkc-active`)と読み上げの印(`aria-selected`)を同じ 1 回で書く。
   *   ⚠ ここに直書きすると、この file は**どの test からも実行されない**ので
   *   耳側だけ落としても誰も気づけない(CLAUDE.md §2)。
   */
  const markBrowse = (mode: BrowseMode) => {
    // ⚠ タブの器は PC の版面では左端の縦のバーに居る(#1982 ③-a-1)── 器そのものを渡す
    markBrowseTabs(root.querySelector<HTMLElement>('[data-pkc-region="browse-tabs"]') ?? regions.sidebar, mode);
  };
  markBrowse(browseMode);
  // 🔑 追記欄は**本文とは別の器**(P8 段⑧)── 本文は追記のたびに書き換わって
  // 再描画されるので、同じ器に入れると打ちかけの文字も focus も消える
  const appendBox = new AppendBoxRenderer(regions.append);
  /**
   * 🔴 **ここで初めて繋がる**(#671)── 窓の幅がスマホ⇄パソコンを跨いだときに
   *   呼ばれる。⚠ `state` は動いていないので、面の側が**幅を自分で読み直す**
   *   (`dual-filer.ts` の `paintSwitch` が `appPhone` に聞く)。
   */
  repaintOnLayout = () => center.render(dispatcher.getState());
  /**
   * 🔴 **ここで初めて繋がる**(#683 段①)── 録ったものの中身が借り終えたときに
   *   呼ばれる。⚠ **両方描き直す** ── 同じ面が左のタブと別窓の 2 か所に在りうる
   *   ので、片方だけ描くと**もう片方は「聞く」を押したまま器が出ない**。
   */
  repaintPanes = () => {
    const st = dispatcher.getState();
    browse.render(st, browseMode);
    center.render(st);
  };
  const noteTabsBar = new NoteTabsBar(regions.noteTabs);
  syncExternalTabs = (): void => {
    for (const d of externalDiff(dispatcher.getState().noteTabs, (l) => noteRegistry.whereIs(l) === 'other')) {
      dispatcher.dispatch({ type: 'NOTE_TAB_EXTERNAL', ...d });
    }
  };
  dispatcher.onState((state) => {
    browse.render(state, browseMode);
    noteTabsBar.render(state);
    center.render(state);
    appendBox.render(state);
    inspector.render(state);
    markView(state.viewMode);
    // 🔴 別ウィンドウで開いているノートがタブに入った(後からタブで開いた)回も印を付ける。差分が無ければ何も撃たない(ループしない)
    if (!heldNoteWindow) syncExternalTabs?.();
    /**
     * 🔴 **スマホ用画面のページを決める**(#632 段①)。⚠ 描く順は**最後** ──
     *   面の中身が揃ってから `visibility` を切り替える(先に切り替えると、
     *   1 フレームだけ空の面が見える)。
     */
    appPhone.render({
      selectedLid: state.selectedLid,
      viewMode: state.viewMode,
      // 🔴 打っている物が見えない状態を作らない(`features/phone-layout.ts` の docstring)
      editing: state.phase === 'editing',
      title: state.selectedLid === null ? '' : (state.entryMetas.get(state.selectedLid)?.title ?? ''),
      noteTabs: noteTabsVisible(state.noteTabs) ? state.noteTabs.tabs.length : 0,
    });
    /**
     * 🔴 **探す欄に `>` を打っている間の操作の一覧は、描き終えた画面で組む**(#274 段①)。
     *
     * ⚠ 「いま押せるか」は**画面のボタン**(中央の「編集」・右の列の操作)で決まるので、
     *   **全部の面を描き終えた後**でないと 1 手古い答えになる ── だから描画の最後に置く。
     * ⚠ `binder` の中で `dispatcher.onState` を張らない(`bindActions` に渡る
     *   dispatcher の test 替え玉が `onState` を持たない)── 描く順を決めるのはここである。
     * ⚠ `>` でなければ何もしない。描く側が指紋を見るので、同じ中身なら行に触らない。
     */
    repaintCommandList(root, dispatcher, appKeymap);
  });
  /**
   * 🔴 **スマホで端末の「戻る」= 一覧へ**(#1659 ①)。⚠ 状態の購読の後ろに置く ──
   *   ページの変わりは `appPhone.render` が知らせる。PC・タブレットでは何もしない。
   */
  installPhoneBack({
    onPageChange: (cb) => appPhone.onPageChange(cb),
    blockReason: () => phaseBlockReason(dispatcher.getState().phase),
    notifyBlocked: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
    showNote: () => appPhone.showNote(),
    showList: () => appPhone.showList(),
  });
  /**
   * 🔴 **マウスの戻る・進むボタンと PC のブラウザの「戻る」を、ノートの戻る・進むへ**(A1)。スマホの幅では何もしない
   *   (上の `installPhoneBack` が持つ)。アプリとして開いたときだけ `‹ ›` を出す印も同じ所で付ける。
   */
  installNavHistory({
    back: () => navigateHistory(dispatcher, 'back'),
    forward: () => navigateHistory(dispatcher, 'forward'),
    canBack: () => canNavBack(dispatcher.getState()),
    isPhone: () => root.querySelector('[data-pkc-region="shell"]')?.getAttribute('data-pkc-layout') === 'phone',
    onChange: (cb) => dispatcher.onState(cb),
  });
  installStandalone();
  // 🔴 iOS のホーム画面の PWA の縦向きスマホだけ、上端のぼかしの帯から版面を逃がす(#2141)
  installIosPwaTopPad();
  // status: provenance + エラーの可視化(review B-1 ── 無言の操作拒否を作らない)
  // 🔑 常時見えるのは**版だけ**(P8)。`opfs-sahpool` のような開発者語は
  // 出さない ── 出すと user は「何かのエラーか」と読む。
  // ⚠ 捨てはしない ── 不具合報告のときに要るので `title`(ホバー)へ逃がす。
  // ⚠ ただし **fallback(意図しない保存先)は見せる** ── これは user が
  // 知るべき事実で、黙ると「編集が消える」の原因が見えなくなる
  /**
   * 🔴 **版を常設しない**(P10、user 指示「上下の帯は不要 / 大して働いていない」)。
   * 直す前は 99% の時間ここが「pkc3 v3.0.0」だった ── それが「働いていない」の中身。
   * 版は**ヘルプの画面**へ移した(P11。設定は「あなたが選ぶもの」の場所で、版は選べない)。
   * ⚠ ただし **fallback(意図しない保存先)は常に出す** ── これは user が知るべき
   * 事実で、黙ると「編集が消える」の原因が見えなくなる。
   *
   * 🔴 **版の組み立ては `versionText()` 1 本**(2026-08-08、レビュー指摘)。
   * ⚠ 直す前はここが 2 か所目の手組みで、`(dev)` と「(開発版)」の**2 系統の綴り**が
   *   同時に出ていた ── PKC2 が「版が 4 系統でバラバラ」になった芽そのもの。
   *   `docs-parity` が `src/adapter/ui/render/` を全数走査して 1 か所を pin する。
   */
  /**
   * 🔴 **字は `storage-notice.ts` が持つ**(#811。user 報告 2026-09-09)。
   * ⚠ 直す前はここで `⚠ ${init.fallbackReason}` と**ブラウザの例外の綴りそのまま**を
   *   出していた ── iPhone に `⚠ InvalidStateError: The object is in an invalid state.`
   *   とだけ出て、**何を失うか(閉じると消える)が 1 文字も無かった**。
   * 🔑 原因の綴りは**ツールチップ**へ回す(診断は要るが、読ませたいのは実害のほう)。
   */
  const statusBase = storageStatusLine(init.fallbackReason);
  const statusBaseSevere = isStorageFallback(init.fallbackReason);
  // 🔴 警告の隣の「バックアップを書き出す」(#1038 D1)── 常設の警告と同じ寿命なので 1 度だけ出し入れする
  paintStatusBackup(regions.statusBackup, statusBaseSevere);
  // 🔴 実害のある警告は、起動ごとに 1 度、メッセージ(注意)にも残す(浮き札を × で閉じても読み返せる)
  if (statusBaseSevere) postStorageCautionOnce(appMessagePost, statusBase);
  // 🔴 版・保存先の説明は、簡易履歴の「いまの状態」の見出しの `title` へ(画面いちばん下の常設の帯が無くなったので)
  const statusDetail = storageStatusTitle(`${versionText()} — ${init.vfs}`, init.fallbackReason);
  /**
   * 🔴 **メッセージの入口と簡易履歴(ポップオーバー)を据える**(user 指示 2026-11-23。`message-entry.ts`)。
   * 最近のメッセージは `appMessagePost` の記憶(起動時にノート本文から種まき)── 変わったら開いていれば描き直す。
   */
  const messageEntry = installMessagePopover(root, { recent: () => appMessagePost.recent() });
  appMessagePost.onRecentChanged(() => messageEntry.refresh());
  // 🔴 同期の LED と詳細のポップオーバー(#2160 段 1。`sync-indicator.ts`)── 描くのは `paint`(同期の `onChange` から呼ばれる)
  const syncIndicator = installSyncPopover(root);
  // 🔴 浮き札は本文のマスの右下、追記欄の真上(追記欄の丈を測って上げる)
  installToastLift(root);
  /**
   * #177: メインのタブ経由(follower)で開いているときの常設バッジ。fallback 警告と
   * 同型(「意図と違う接続形態は user が知るべき事実」)。昇格で空にする。
   *
   * 🔴 **アプリの窓では出さない**(#300 段④、2026-08-22。動線レビュー §10)。
   * ⚠ 理由は「情報を減らしたい」ではなく、**この帯の存在理由が成り立たない**こと:
   *   #177 が常設にしたのは「**意図と違う**接続形態は user が知るべき事実」だから
   *   だが、アプリの窓は **user が自分で開いた 2 枚目**である ── 意図どおりで、
   *   しかも user がそこで**できることは何も無い**。
   * ⚠ そして**実害がある** ── 状態の行は **1 行**なので、常設の帯が
   *   「別の窓の変更と重なりました…」(#178)のような**本当に読ませたい文**を
   *   横へ押し出す。⚠ ふつうの 2 枚目のタブでは今までどおり出す。
   * 🔑 判定は `heldViewWindow`(ディープリンクを握っている間だけ真)を読む ──
   *   新しい旗を作らない(CLAUDE.md §7)。
   */
  let syncLine = followerConn ? '複数タブ: このタブの保存はメインのタブ経由です' : '';
  // 🔑 浮き札は字が無い間は畳む(`paint` が出し入れする)。⚠ 画面いちばん下の常設の帯は無い
  regions.status.hidden = true;
  /**
   * 🔴 **2 つの経路を分けて持つ**(P10)。以前は 1 つの `showStatus` を
   * 「状態(エラー)」と「一時の知らせ(コピーした・取り込んだ)」が**共有**して
   * いたので、**知らせの直後に無関係な状態変化が来ると黙って消えた**。
   *
   * P9 で書込ごとに時刻の ack(`ENTRY_STAMPED`)が飛ぶようになって顕在化した ──
   * コピーの知らせが ack で上書きされ、smoke が落ちた(実測)。
   * ⚠ 直し方は「順番を祈る」ではなく**優先順位を決める**こと:
   * **エラー > 一時の知らせ > 常設(保存先の警告)**。
   */
  let errorLine = '';
  /** 🔴 浮き札の × で閉じたエラー / 進行中の字(同じ字の間は出さない。字が変わる・消えると解く)。 */
  const toastDismissal = new ToastDismissal();
  /** 🔴 読んでいる間か(時間が来た瞬間に引く。畳まれた札は読まれていない)。 */
  const toastHeld = (): boolean => isToastHeld(regions.status, document.activeElement);
  const errorAutoHide = createErrorAutoHide({
    isHeld: toastHeld,
    // 時間が来たら降ろす(保存データの確認へ送る断り書きは `dismissError` が断る)── 同じ字はメッセージに積まれている
    onExpire: (line) => {
      if (toastDismissal.dismissError(line)) repaintStatus();
    },
  });
  let toastShown = '';
  /** 🔴 復元できる途中で終わった録音・録画の区間数(#1985。`captureRecovery` が更新する)。 */
  let captureRecoveryCount = 0;
  /**
   * 🔴 **知らせ(結果)と進行中は別の欄**(#1017 C5)── 持ち主は `createStatusNotices`(下)。
   * ⚠ `noticeLine` / `progressLine` は**そこから読む**(ここに変数を置き直さない)。
   *   `paint` が先に定義されるので、実体は後から埋まる。
   */
  let statusNotices: StatusNotices | null = null;
  const noticeLine = (): string => statusNotices?.noticeLine() ?? '';
  const progressLine = (): string => statusNotices?.progressLine() ?? '';
  /** ⚠ 同じ知らせで何度も塗り直さない(state は毎回流れてくる)。 */
  let noticeShown: string | null = null;
  /**
   * 🔴 **`state.error` が新しい値に変わった瞬間だけ post する**(設計 doc §7、段②a)。
   * ⚠ 240 か所の `OP_FAILED` を 1 つずつ触らない ── ここが唯一の観測点。
   */
  const errorOccurrence = new ErrorOccurrence();
  /** 🔴 いまのエラーが何回目の出来事か(#2259)── 同じ字でも回が進めば、札を出し直し 10 秒の時計を掛け直す。 */
  let errorNo = 0;
  const paint = () => {
    // ⚠ アプリの窓では常設バッジを畳む(上の理由)── `paint` は面が変わるたび
    //    走るので、`onHold` が旗を倒した次の描画から消える。
    // 🔴 **付箋の窓も同じ**(#685 着地前レビュー 🔴1)── 上の理由 3 つが
    //    そのまま当てはまる(user が自分で開いた 2 枚目 / できることは無い /
    //    状態の行 1 行を占めて「別の窓の変更と重なりました」を押し出す)
    const sync = heldViewWindow === null && !heldNoteWindow ? syncLine : '';
    /**
     * 🔴 **可搬単一 HTML の保存の状態**(#400 段③)。⚠ ふだんは空文字なので
     *   場所を取らない ── 出るのは「長く書けていない」か「書けなかった」ときだけ。
     */
    /**
     * 🔴 **先頭に「いま何をしているか」の 1 語を差し込む**(C4 / #1038 段 D)。
     * ⚠ 判断は `status-line.ts` が持つ(`main.ts` はどの test からも実行されない
     *   ── CLAUDE.md §2)。この窓 / 付箋の窓のどちらでも同じ `paint` が走るので、
     *   `heldNoteWindow` でも状態語は出る(K16。畳むのは上の `sync` だけ)。
     */
    // 🔴 × で閉じたエラー・進行中は、字が変わる(または消える)まで出さない(`dismissToast`)
    const progress = progressLine();
    const rawParts = {
      phase: dispatcher.getState().phase,
      statusBase,
      statusBaseSevere,
      sync,
      folderSyncLine: [folderSync.statusLine(), syncFolderStatus(), syncAiStatus()].filter((t) => t !== '').join(' / '),
      portableAssetNote,
      persistState,
      savingLine: saving.line(),
      progressLine: progress,
      noticeLine: noticeLine(),
      errorLine,
      fileDragLine: fileDragHintLine(root),
      // 🔴 実害のある保存先の警告は浮き札に常設(時間で消えない。× はこのセッションの間だけ)
      severeToastLine: statusBaseSevere ? statusBase : '',
    };
    // 🔴 端末間の同期の即応の入口(#2151)── 同期の状態が変わるたびに描く(`paint` は同期の `onChange` から呼ばれる。知らせの口の描画には載せない)
    paintStatusSyncQuick(regions.statusSyncNow, regions.statusSyncDetail, syncQuick());
    syncIndicator.setModel(syncIndicatorModel());
    syncIndicator.setModel(syncAiIndicatorModel());
    errorAutoHide.track(rawParts.errorLine, errorNo);
    // ⚠ 新しい知らせで「直前の操作」を空にするのは `statusNotices` の `onNewNotice`(#2393)── 描画のたびには消さない
    const parts = toastDismissal.apply(rawParts);
    /**
     * 🔴 **何を出すかを決めるのは `composeStatusModel` 1 本**(`status-line.ts`。判断は `main.ts` に置かない ──
     *   この file はどの test からも実行されない)。
     * - いまの状態(編集中 / 保存先の注意 / 複数タブ / 同期 / 保存中)→ メッセージの入口のバッジ・説明と簡易履歴
     * - 一時の知らせ(進行中 / 結果 / 注意 / エラー)→ 消せる浮き札(`status`)
     * - 読み上げ → 常設の見えない領域(`status-live`)
     * 画面幅不足の断り書きが出ている間は、字が空でも浮き札を畳まない(`OK` が消す口 ── #671 の裁定 3)。
     */
    const model = composeStatusModel(parts);
    // 🔴 外のファイルをドラッグしている間の 1 行(#1380)── 常に左の一覧の下端のラベルへ(帯が無いので、足す先は無い)
    paintFileDragLabel(root, model.fileDrag);
    const st = dispatcher.getState();
    messageEntry.setModel({
      unread: st.messagesUnread,
      state: model.state,
      captureRecovery: captureRecoveryCount,
      detail: statusDetail,
    });
    paintStatusLive(regions.statusLive, model.live);
    const show = shouldShowToast({ toast: model.toast, severe: model.severe, hasTooNarrow: !regions.tooNarrow.hidden });
    // 🔴 保存先の警告は専用の行(他の知らせと混ぜない)── 出し入れは字が変わったときだけ
    if (regions.statusSevereText.textContent !== model.severe) regions.statusSevereText.textContent = model.severe;
    const severeHide = model.severe === '';
    if (regions.statusSevere.hidden !== severeHide) regions.statusSevere.hidden = severeHide;
    paintStatusBackup(regions.statusBackupToast, !severeHide);
    if (model.toast === toastShown && regions.status.hidden === !show) return;
    toastShown = model.toast;
    // 🔴 保存が止まった断り書きの隣の入口(#1010 B)── 判断は `status-open.ts`
    paintStatusRescue(regions.statusRescue, model.toast);
    // 🔴 見つからないノートの知らせの隣の「ゴミ箱を開く」(#1648)── 判断は `status-open.ts`
    paintStatusTrash(regions.statusTrash, model.toast);
    paintToastText(regions.statusText, model.toast);
    regions.status.hidden = !show;
  };
  /** 🔑 ここで初めて `paint` に繋がる(それまでの `onState` は落としてよい)。 */
  repaintStatus = paint;
  /**
   * 🔴 **浮き札の ×**(`dismiss-toast`。user 指示 2026-11-23「消すことも叶わない」)。消すのは画面の札だけ ──
   * 同じ字はメッセージに残っている(結果・注意・問題は post 済み)。知らせは寿命の持ち主(`statusNotices.dismiss`)へ、
   * エラー・進行中は字を覚えて隠す(状態を直すものではない ── 保存に失敗して止まっている間の「状態」は入口に残る)。
   */
  // 🔴 保存先の警告の専用の ×(そのセッションの間だけ。普通の知らせの × では消えない)
  regions.status.addEventListener('pkc-severe-dismiss', () => {
    toastDismissal.dismissSevere();
    paint();
  });
  regions.status.addEventListener('pkc-toast-dismiss', () => {
    // 🔴 保存データの確認へ送る断り書きは × で消さない(押す口ごと無くなる)── 判断は `isToastDismissible`
    if (!toastDismissal.dismiss({ errorLine, progressLine: progressLine() }, toastShown)) return;
    statusNotices?.dismiss();
    paint();
  });

  /**
   * 🔴 **窓の題名を塗る**(#300 段③ / #685 着地前レビュー ⚠3)。
   *
   * ⚠ **タスクバーで見分けるため**に在る ── 付箋は「何枚でも開けます」が売りなので、
   *   この欠陥は**枚数に比例して効く**(3 枚並べると「PKC3」が 3 つ並ぶ)。
   * 🔑 **面と付箋を 1 つの口で塗る** ── 直す前は `onHold` の中で `document.title` を
   *   直に書いていたので、`onHold` を通らない付箋には**永久に届かなかった**。
   * ⚠ 付箋の題名は**旗ではなく、いま開いているノート**で決まる ── だから
   *   `onState` でも塗る(改名しても、別のノートへ移っても追う)。
   * ⚠ 形(`题名 — PKC3`)は `deep-link.ts` の `windowTitleFor` が正本である。
   */
  let titleShown = document.title;
  /** 🔔 アラームが鳴ってから、このタブを開くまでの間だけ真(依頼 75-2)。 */
  let alarmBell = false;
  const paintTitle = (): void => {
    const st = dispatcher.getState();
    const label =
      heldViewWindow !== null
        ? viewModeLabel(heldViewWindow)
        : !heldNoteWindow || st.selectedLid === null
          ? null
          : (st.entryMetas.get(st.selectedLid)?.title ?? null);
    const next = ringingTitle(windowTitleFor(WINDOW_TITLE_BASE, label), alarmBell);
    // ⚠ 同じ字を書かない(`document.title` の代入はタスクバーを触る)
    if (next === titleShown) return;
    titleShown = next;
    document.title = next;
  };
  /**
   * 🔴 **この窓が出している付箋を、他の窓へ伝える**(#685、user 裁定 2026-09-04)。
   * ⚠ 押した瞬間に**同期で**答えられるように、台帳は先に配っておく ──
   *   押してから聞くと `window.open` が gesture の外へ落ちて遮断される。
   */
  const announceNote = (): void =>
    noteRegistry.announce(heldNoteWindow ? dispatcher.getState().selectedLid : null);
  /**
   * 🔴 **この窓が「週」で出している週を、他の窓へ伝える**(#855)。予定の面の窓で、広い面が「週」のときだけ。
   * ⚠ 変わったときだけ放送される(`announce` の作法)。
   */
  const announceWeek = (): void => {
    const st = dispatcher.getState();
    scheduleRegistry.announce(
      weekAnnounceKey(
        heldViewWindow,
        st.scheduleMode,
        st.scheduleDay,
        todayKey(),
        st.calendarMonth ?? null,
        appScheduleWeekStart.get(),
      ),
    );
  };
  dispatcher.onState(() => {
    paintTitle();
    announceNote();
    announceWeek();
  });
  /**
   * ⚠ 起動のときに添付が読めなかったことは、**黙らせない**(#400 段④)。
   * 🔑 保存の状態(`persistState`)とは**別の欄**にする ── 同じ変数に載せると、
   *   次の保存で「画像が出ない理由」が画面から消える。
   */
  if (syncLine !== '' || persistState !== '' || portableAssetNote !== '' || statusBaseSevere) paint();
  // 🔴 外からファイルを掴んで窓に入っている間の状態の字(#1380)。出入りで塗り直す
  subscribeFileDragHint(root, paint);
  /**
   * 🔴 **知らせの隣の「開く」**(#668 A)── 判断は `status-open.ts`(test が届く所)。
   * ⚠ `showStatus` からも撃つ ── 字だけの知らせ(コピーした等)が上書きしたら、
   *   前の知らせに添えた「開く」は**その瞬間に**消えなければならない。
   */
  const paintOpen = (): boolean => {
    const shown = noticeLine();
    const open = paintStatusOpen(regions.statusOpen, dispatcher.getState(), shown);
    // 🔴 PDF を新しい添付にした知らせの隣の「参照をコピー」(#1626)── 出す条件は「開く」と同じ身元 + 保存の知らせの字
    const copyRef = paintStatusCopyRef(regions.statusCopyRef, dispatcher.getState(), shown);
    // 🔴 塊を動かした直後の「元に戻す」も同じ口で出し入れする(#684 段①)
    const undo = paintStatusUndo(regions.statusUndo, dispatcher.getState(), shown);
    // 🔴 日付のノートが無かった直後の「○○のノートを作る」も同じ口で出し入れする(#1169)
    const create = paintStatusCreate(regions.statusCreate, dispatcher.getState(), shown);
    paintStatusCaptureRecovery(regions.statusCaptureRecovery, captureRecoveryCount);
    paintStatusSyncUnlock(regions.statusSyncUnlock, syncUnlockLabel());
    // 🔴 いま押す口を持つ知らせか(持つなら自動で消さない ── `status-lifetime.ts`)
    return open || undo || create || copyRef;
  };
  /**
   * 🔴 **画面下の知らせを、メッセージにも残す**(#1017 C5 段 b1)。判断は `status-notice.ts`。
   * ⚠ 既定は「結果」(未読は増えない)。断り・エラーだけ `kind` を渡す。
   * ⚠ 呼び側が既に積んだ字は `{ post: false }`(二重に積まない)。
   */
  const postStatus = createStatusPoster(
    (m) => appMessagePost.post(m),
    // 🔴 既読(未読が 0 になった)で重複の記憶を空にする ── 読んだ後の再発は新しい出来事(着地後レビュー ⚠2)
    (onRead) => appMessagePost.onUnreadChanged((n) => { if (n === 0) onRead(); }),
  );
  /**
   * 🔴 **画面下の知らせの寿命と進行中の置き場**(#1017 C5 Q1〜Q3。判断は `status-lifetime.ts`)。
   * - 結果(コピーした / 取り込んだ)は**数秒で消える**(同じ字はメッセージにある)
   * - 注意・問題と、操作のボタンを持つ知らせは**次の知らせまで残る**
   * - 全体の処理の進行中(`…` で終わる字)は**別の欄**へ。`notify('')` で空になる
   * ⚠ 状態変化では消えない(時間が切れたときだけ)。
   */
  statusNotices = createStatusNotices({
    post: postStatus,
    paint,
    paintActions: paintOpen,
    // 🔴 state にも載っている知らせは降ろす ── 降ろさないと、同じ字の知らせが次に来ても出ない
    expire: (text) => {
      // 🔴 押し口(元に戻す等)は消す**前**に控えて、簡易履歴の「直前の操作」に残す(消えても操作は片道にならない)
      const keptNow = snapshotKeptActions(regions.status);
      if (keptNow.length > 0) messageEntry.setKeptActions(keptNow);
      dispatcher.dispatch({ type: 'NOTICE_EXPIRED', message: text });
    },
    isHeld: toastHeld,
    /**
     * 🔴 新しい知らせが**自分の押し口を持つ**時だけ、前の「直前の操作」を空にする(#2393・#2397)。
     * ⚠ #2393 は新しい知らせなら何でも空にしたので、「リンクをコピーしました」のような戻す物の無い知らせで、
     *   7 秒の後に残した「元に戻す」が消えた(Q-079 の続き、ミュゼの画面 1 回)。押し口を持つ知らせなら、その押し口が
     *   次の控えになる(同じ種類の「元に戻す」が古い控えのまま新しい操作を戻すことは無い)。
     */
    onNewNotice: () => {
      if (snapshotKeptActions(regions.status).length > 0) messageEntry.setKeptActions([]);
    },
  });
  // 🔴 時計で消える「元に戻す」「○○を戻す」も、消える前に「直前の操作」へ控える(#2384・#2388。寿命の口と同じ控え方)
  setOfferKeeper(() => {
    const keptNow = snapshotKeptActions(regions.status);
    if (keptNow.length > 0) messageEntry.setKeptActions(keptNow);
  });
  const showStatus = (text: string, opts?: StatusOptions): void => statusNotices!.show(text, opts);
  // 🔴 断られて取り消した操作の「…しました」を札から取り下げる口(#2317、Q-024 の直し残し)
  setNoticeWithdrawer((text) => statusNotices?.withdraw(text));
  /**
   * 🔴 **PDF を PKC の画面で読む窓**(#275 段①。設定で選んだ人だけ ── 呼ぶのは `viewAsset`)。
   * ⚠ **最初に使うときまで作らない**(放送の口を使わない人に開かない)。窓の合図は全部ここへ来る。
   * ⚠ ここは**配線だけ**である ── 開く / 渡す / 受ける作法は `PdfReaderHost`、引く先と形は
   *   `features/pdf/pdf-quote.ts` が持つ(`main.ts` は原文を読む test しか持てないので判断を置かない)。
   * 🔑 ノートへ書くのは**既存の追記**(`APPEND_TO_ENTRY`)── 新しい書込経路を作らない。
   */
  /**
   * 🔴 **窓で編集した PDF を、新しい添付にする**(#275 段②-1b)。⚠ 配線だけ ── 経路と守る 5 つは
   *   `save-edited.ts`、置き場と画面を動かさないことは `attachOne` の `place`。
   * 🔑 元の添付は触らない。同じフォルダへ新しい添付を 1 つ足し、つながりは張らず、読んでいるノートの画面も動かさない。
   */
  const pdfSaveEdited = createSaveEdited({
    stage: () => openPdfStageDir(),
    // ⚠ 昇格で変わるので呼ぶたびに読む(`officeSaveBack` と同じ)
    isHolder: () => writerHolder,
    canWrite: () => {
      const phase = dispatcher.getState().phase;
      return phase === 'ready' || phase === 'editing';
    },
    parentOf: (lid) => {
      const st = dispatcher.getState();
      return resolveCanonicalParents(st.entryMetas, st.relations).get(lid) ?? null;
    },
    createAttachment: async ({ name, bytes, parentLid }) => {
      let lid: string | null = null;
      // ⚠ 断る側の門ではなく待つ側(user はもう保存を押している)── `officeSaveBack.createNote` と同じ
      await withAssetGate.queued(async () => {
        const attached = await attachOne(
          dispatcher,
          attachDeps,
          {
            name,
            type: 'application/pdf',
            size: bytes.byteLength,
            blob: new Blob([bytes], { type: 'application/pdf' }),
          },
          undefined,
          { parentLid, keepSelection: true },
        );
        lid = attached?.lid ?? null;
      });
      return lid;
    },
    // 🔴 保存した添付が保存側に断られたら「保存しました」を札から取り下げる(#2319)
    notify: (text, openLid) =>
      noticeUnlessRefused(dispatcher, [openLid], text, () => dispatcher.dispatch({ type: 'OP_NOTICE', message: text, open: openLid })),
  });
  /**
   * 🔴 **PDF の窓の「添付から選ぶ」に出す、この collection の PDF の添付**(#275 結合)。⚠ 配線だけ ──
   * 一覧の規則は `features/pdf/pdf-attachments.ts`。題名は `entryMetas`、種類と鍵は添付ノートの本文(`getBodies` を 1 回)。
   */
  const listPdfAttachments = async (): Promise<ReturnType<typeof pdfAttachmentsOf>> => {
    const titles = new Map<string, string>();
    for (const m of dispatcher.getState().entryMetas.values()) {
      if (m.archetype === 'attachment') titles.set(m.lid, m.title);
    }
    if (titles.size === 0) return [];
    const rows = await client.request({ op: 'getBodies', cid, lids: [...titles.keys()] });
    return pdfAttachmentsOf(rows.map((r) => ({ title: titles.get(r.lid) ?? '', body: r.body })));
  };
  let pdfHost: PdfReaderHost | null = null;
  const pdfReaderHost = (): PdfReaderHost => {
    pdfHost ??= new PdfReaderHost({
      onQuote: (session, text, page) =>
        quoteIntoNote(
          dispatcher,
          session,
          text,
          page,
          // 🔴 開く先を添える(`OP_NOTICE` の `open`)── 追記欄の知らせと同じ口。戻す口は `lastAppend`
          (message, openLid) => dispatcher.dispatch({ type: 'OP_NOTICE', message, open: openLid }),
          undefined,
          editLockPort,
        ),
      onEdited: (session, key) => pdfSaveEdited.receive(session, key),
      // 🔴 窓の F5 で読んでいた PDF が消えないよう、同じ添付を貸し直す(台帳 #1852、依頼 332 = A)。返すのは `PdfReaderHost` が持つ
      relend: (session) => blobs.lendObjectUrl(cid, session.assetKey),
      listAttachments: listPdfAttachments,
      // 🔴 窓の鍵を信用しない ── 一覧(この collection の PDF の添付)に在る鍵だけ貸す
      lendAttachment: async (key) =>
        (await listPdfAttachments()).some((a) => a.key === key) ? blobs.lendObjectUrl(cid, key) : null,
      onFellBack: (session) =>
        showStatus(`「${session.name}」は PDF ビューアで読めなかったため、ブラウザ標準の PDF 表示で開きました`, {
          kind: 'caution',
        }),
      onLoadFailed: (session) =>
        dispatcher.dispatch({ type: 'OP_FAILED', error: `PDF を開けませんでした: 「${session.name}」` }),
      onOpenFailed: () =>
        dispatcher.dispatch({
          type: 'OP_FAILED',
          error: '別のウィンドウを開けませんでした(ポップアップが止められています)',
        }),
      /**
       * 🔴 **遅れて名乗られた**(上の断りは「止められた」と言い切ったが、**遅いだけ**だった)。
       * ⚠ `noopener` では両者を見分けられない ── 後から分かった側を、**誤った理由のまま残さず**言い直す。
       */
      onLateHello: () =>
        dispatcher.dispatch({
          type: 'OP_FAILED',
          error: 'ウィンドウを開くのに時間がかかりすぎました。もう一度押してください',
        }),
    });
    return pdfHost;
  };
  /**
   * 🔴 **起動のたびに、軽く検める**(#1007 段①)。
   * ⚠ `client` は昇格で実体が替わるので**呼ぶたびに読む**(閉じ込めない)。
   * ⚠ 見つけたら**一時の知らせ**(`showStatus`)へ ── `OP_FAILED` にしない。
   *   あちらは**エラーの行**(赤い意味の欄)で、壊れの知らせは「失敗」ではなく
   *   「検めて見つけた」なので別の行に置く。⚠ 2026-09-20 の目線レビュー時点は
   *   `SELECT_ENTRY` が `error: null` で消していたが、**いまは消さない**
   *   (`slices/boot.ts` の `SELECT_ENTRY`)── 理由は上の「別の行」だけである。
   *   こちらは次の一時の知らせが来るまで残り、同じ字を「問題」としてメッセージにも積む。
   *   字は `integritySummary` が持つ(ボタン名の門もそちら)。
   * ⚠ タブが隠れたら次の表へ進まず**待つ**(裏で数 GB を読み続けない / 止めもしない)。
   * 🔑 boot の刻印の後(`bootstrap`)と、**follower が本体へ昇格した直後**の 2 か所から呼ぶ
   *   ── 後者が無いと、本体を閉じて昇格したタブは読み直すまで 1 度も検めない。
   */
  const startupIntegrity = (): Promise<StartupIntegrityOutcome> =>
    runStartupIntegrity({
      request: (req) => client.request(req),
      isHost: () => writerHolder,
      now: () => Date.now(),
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      cancelled: () => unloading,
      visible: () => document.visibilityState !== 'hidden',
      onceVisible: () =>
        new Promise((resolve) => {
          const onVisible = (): void => {
            if (document.visibilityState === 'hidden') return;
            document.removeEventListener('visibilitychange', onVisible);
            resolve();
          };
          document.addEventListener('visibilitychange', onVisible);
        }),
      // 🔴 壊れの知らせは「問題」(未読に数える)。⚠ 同じ字は 1 セッションに 1 回だけ積む(`status-notice.ts`)
      onBroken: (text) => showStatus(text, { kind: 'problem' }),
    });
  /** タブを閉じる合図 ── 検めは次の表を出さない(出した 1 表は worker が読み切る)。 */
  let unloading = false;
  window.addEventListener('pagehide', () => {
    unloading = true;
  });
  // 🔴 戻るで復元されたとき(bfcache)は開いたままのタブなので、立てた印を下ろす(#1087)
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) unloading = false;
  });
  /**
   * 🔴 **自分のパソコンで動かす一式を落とす**(#532 段 B)。
   *
   * ⚠ 取りに行く先は**相対**(`./precache.json` / `./assets/…`)── `base: './'` で
   *   組んであるので、`/dev/` でも sub-path でも同じ 1 本で通る(門は #532 S1 の
   *   `tests/smoke/sub-path.smoke.spec.ts`)。
   * ⚠ **失敗を無言にしない** ── 8 MB ぶん集めるので、黙って終わると user には
   *   「押したのに何も起きない」に見える。
   */
  const runSelfhostDownload = (): void => {
    void downloadSelfhostBundle({
      fetchFile: (path) => fetch(new URL(path, document.baseURI).href, { cache: 'no-store' }),
      download: downloadBlob,
      notify: showStatus,
      stamp: () => dayStamp(new Date()),
      /**
       * 🔴 **どこから作ったかを焼く**(#532 段 C)。
       * ⚠ `document.baseURI`(配信ディレクトリ)であって `location.origin` ではない ──
       *   `base: './'` の相対配信なので、`/PKC3/dev/` まで含めないと戻れない。
       */
      source: {
        version: APP_VERSION,
        kind: BUILD_KIND,
        from: document.baseURI,
        builtAt: BUILT_AT,
      },
    }).catch((e: unknown) => {
      // ⚠ 次にすることを先に言う。内部の file 名や HTTP の番号は括弧へ(#1087)
      showStatus(`自分のパソコンで動かす zip を作れませんでした。ネットワークを確かめて、ページを再読み込みしてから、もう一度押してください(${errorText(e)})`, {
        kind: 'problem',
      });
    });
  };
  /**
   * 🔴 **左の列の欄へ焦点を入れる**(#680)── 探す面の別窓が塞がれたときの退避先。
   * 🔑 `Ctrl+F` と**同じ 1 本**(`runGlobalCommand('focus-search')`)を通す ── 畳んだ列を
   *   戻してから焦点を入れる作法をここへ書き写さない(§7)。返り値は「入れられたか」。
   */
  const focusSearch = (): boolean =>
    runGlobalCommand('focus-search', root, dispatcher, appKeymap, () => {}, showStatus);

  /**
   * 🔴 **幅が足りなくて畳んだら、帯で言う**(#551 / #606)。⚠ 起動時ではなく**ここ**で
   *   配る ── `installColumnFit` を呼ぶ時点では `showStatus` がまだ無い。
   * 🔑 **口は 1 つだけ**(`fold-notify.ts`)── 段組みも**横に並べた枠**もここを通る。
   *   ⚠ #606 まで枠は**別の口**(`CenterRouter` の引数)を要求していて、ここが
   *   渡していなかったので**製品では 1 度も出ていなかった**。
   *   ⚠ この 1 行を落とすと**両方の帯が同時に消える**ので、
   *   `tests/smoke/read-columns.smoke.spec.ts` が鳴る(実測)。
   * ⚠ **別名を作らない**(2 巡目レビュー R-1)── `setColumnFoldNotify` という
   *   委譲用の名前を残したら、台がそこを迂回して**欠陥の再導入を素通り**させた。
   */
  setFoldNotify(showStatus);

  /**
   * 🔴 **狭すぎる端末への断り書き**(user 裁定 2026-09-04、#671 の裁定 2・3)。
   * ⚠ **`setFoldNotify` の後で配る** ── 器を畳むかどうかは `paint` が決めるので、
   *   `repaintStatus` が `paint` に繋がった後でなければ、出しても畳んだままになる。
   */
  installTooNarrow({
    band: regions.tooNarrow,
    text: regions.tooNarrowText,
    ok: regions.tooNarrowOk,
    onChange: () => repaintStatus(),
    // 🔴 小窓 / アプリの窓なら「ウィンドウを広げると直ります」(#690 ③)── 判断は
    //    `deep-link.ts` の `noteOpenedByUs`(`bootstrap` が `startApp` より先に決める)
    popup: () => openedByUs,
    // 🔴 指で触る端末だけ「横向きにすると直ります」。PC のブラウザの窓を細くしたときは「ウィンドウを広げると直ります」(台帳 #1852、依頼 74-2 = B)
    touch: () => isTouchOnly(),
  });

  /**
   * 🔴 **外からの依頼を受ける口**(#189 / C-4 と #194 / C-3)。
   *
   * 門は 2 つあり、**開き方が違う**:
   *
   * | 門 | 誰から | いつ | 何ができるか |
   * |---|---|---|---|
   * | 許可リスト(C-4) | user が名指しで許した origin | flag `transport.embed` が立っている間ずっと | `hello` / `ping` / `createEntry` |
   * | 取り込みの合図(C-3) | **この窓を開いた相手** | `#pkc?capture=1` で開かれた**その起動の 60 秒**、**1 通だけ** | `createEntry` だけ |
   *
   * 🔑 判断は `startEmbedBridge()` / `startCapture()` に在る(ここは呼ぶだけ)──
   * この file は原文を読む test しか無いので、条件をここに書くと取り違えが緑のまま通る。
   */
  const capture = appFlags.isOn(FLAG_CAPTURE.name)
    ? startCapture({
        // 🔑 **アドレスを読むのは `deep-link.ts` だけ**(`tests/features/flags.test.ts` の
        //    全数検査 ── ここで `location.hash` を読むと「クエリの抜け穴」に数えられる)。
        hash: windowDeepLinkTarget().hash,
        opener: typeof window === 'object' ? window.opener : null,
      })
    : null;
  /**
   * 🔴 **ノートを外から作る道は、この 1 本だけ**(#1407)── `pkc.createEntry`(C-4 / C-3)も
   *   ブラウザの AI(WebMCP の `pkc_create_note`)も**同じ関数**を通る。2 つ目を作らない。
   * ⚠ **判断は `outside-create.ts` に在る**(この file はどの test からも実行されない):
   *   許可した相手は読んでいる本文を退かさず(`keepSelection`)、本当に作られたかを見て、
   *   作れなかったら `null` を返す(呼び側が失敗として返す)。ここは道具を渡すだけ。
   */
  const createEntryFromOutside = (
    input: { title: string; body: string },
    origin: string,
    via: 'origin' | 'capture',
  ): string | null =>
    createEntryFromOutsideImpl(
      {
        dispatch: (action) => dispatcher.dispatch(action),
        hasEntry: (lid) => dispatcher.getState().entryMetas.has(lid),
        // 🔴 作ったノートが保存側に断られたら「作りました」を札から取り下げる(#2319)
        notifyOpen: (message, lid) =>
          noticeUnlessRefused(dispatcher, [lid], message, () => dispatcher.dispatch({ type: 'OP_NOTICE', message, open: lid })),
        notify: (message) => showStatus(message),
        generateLid,
      },
      input,
      origin,
      via,
    );
  const agentGate = createAgentGate({
    // 🔴 台帳は 2 つ ── このブラウザの AI と、組み込み先のページの AI(origin ごと)。振り分けは 1 か所
    grants: new AgentGrantsRouter(appAgentGrants, appAgentOriginGrants),
    ask: (target, signal) => pickAgentGrantInApp(root, target, signal),
    now: () => Date.now(),
  });
  // 🔴 ダイアログの答え(常に許す / 最後に使われた時刻)で、設定の一覧が自分から更新される
  //   (設定が開いていない間は `render` が早く戻る)
  appAgentGrants.onChange(() => center.render(dispatcher.getState()));
  appAgentOriginGrants.onChange(() => center.render(dispatcher.getState()));
  /** 道具の材料(このブラウザの AI にも、組み込み先の AI にも同じ物を渡す ── 実行の道は 1 本)。 */
  const agentToolBase = {
    // 🔴 二重の守り: 設定がオフなら、登録が残っていても道具は何もしない(#2119)
    enabled: () => appAgentWebMcpEnabled.enabled(),
    ...agentStoreDeps({
      entryMetas: () => dispatcher.getState().entryMetas,
      client: () => client,
      cid,
    }),
    createEntry: createEntryFromOutside,
    // 🔴 書き足しは既存の追記の 1 本(PDF の「ノートへ引く」と同じ `appendAndSettle`)
    // 🔴 `AGENT_APPEND_BATCH` の印で足す ── 自分の「追記を元に戻す」を消さず、AI の分は別に戻せる(依頼 362)
    append: (id: string, text: string, heading: string | null) =>
      appendUnlessEditedElsewhere(dispatcher, editLockPort, id, text, heading, AGENT_APPEND_SETTLE_TIMEOUT_MS, undefined, AGENT_APPEND_BATCH),
    appendCheck: (id: string) => appendAvailability(dispatcher.getState(), id),
    // 🔴 書き足したら「開く」と「元に戻す」を添えて知らせる(依頼 362)
    notifyAppended: (message: string, lid: string) =>
      dispatcher.dispatch({ type: 'OP_NOTICE', message, open: lid, agentUndo: true }),
    gate: agentGate,
  };
  /**
   * 🔴 **組み込み先のページの AI へ道具を渡す**(#1407 段⑥)。判断は `createAgentEmbed` に在る
   *   (許可リストの origin だけ・取り消すと即座に畳む・flag オフなら何もしない)。
   */
  const agentEmbed = createAgentEmbed({
    enabled: () => appAgentWebMcpEnabled.enabled(),
    allowed: () => (appFlags.isOn(FLAG_EMBED.name) ? appEmbedOrigins.list() : []),
    granted: () => appAgentOriginGrants.origins(),
    host: { document, navigator },
    buildTools: (from) => buildAgentTools({ ...agentToolBase, from }),
  });
  appAgentOriginGrants.onChange(() => agentEmbed.sync());
  // 🔴 設定の「許すページ」の一覧を変えたら(画面でも別のタブでも)今すぐ効かせる(#1407)。判断は `embed-origins-wiring.ts`
  wireEmbedOrigins(appEmbedOrigins, agentEmbed, appAgentOriginGrants, window);
  agentEmbed.sync();
  window.addEventListener('pagehide', () => agentEmbed.stop());
  // ⚠ 戻るで復元されたとき(bfcache)は登録し直す ── しないと、次に台帳が変わるまで組み込み先から見えない
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) agentEmbed.sync();
  });
  startEmbedBridge({
    // ⚠ **合図で来たときは flag に依らず張る** ── flag は「iframe の親から受けるか」
    //    の切替であって、user が自分でブックマークを押した動線とは別物である。
    enabled: appFlags.isOn(FLAG_EMBED.name) || capture !== null,
    origins: () =>
      // 🔑 **flag が下りていれば許可リストは空**(= 全部拒否)── 合図の門だけ開く
      appFlags.isOn(FLAG_EMBED.name) ? appEmbedOrigins.list() : [],
    ...(capture === null ? {} : { capture }),
    createEntry: createEntryFromOutside,
    // 🔴 許可リストの相手の `pkc.createEntry` も「ノートを作る」の許可を同じ門で見る(依頼 364)
    gate: agentGate,
    agent: { ...agentEmbed, enabled: () => appAgentWebMcpEnabled.enabled() },
  });
  /**
   * 🔴 **ブラウザの AI(WebMCP)へ道具を渡す**(#1407 段①)。
   *
   * ⚠ **判断は `createWebMcpRegistration` と `buildAgentTools` に在る**(この file はどの test からも
   *   実行されない)── 条件(flag・メインのタブだけ・入口が無ければ何もしない)も、許可の門も、
   *   ここには書かない。ここは**道具を束ねて、呼ぶ**だけである。
   * 🔴 **作る道は `pkc.createEntry` と同じ `createEntryFromOutside`**(2 つ目を作らない)。
   *   探す・読むは既存の op(`searchEntries` / `getBodies` / `queryScan('tags')`)── SQL は書かない。
   * ⚠ `client` は昇格で差し替わる `let` ── 呼ぶたびに読むので、乗り換えた後も正しい口を叩く。
   */
  const agentRegistration = createWebMcpRegistration({
    enabled: () => appAgentWebMcpEnabled.enabled(),
    host: { document, navigator },
    onStatus: (status) => appAgentTabStatus.set(status),
    tools: () => buildAgentTools(agentToolBase),
  });
  // 🔑 メインのタブだけ(2 枚目以降は、メインへ昇格した瞬間に下の 1 か所で呼ぶ)
  agentRegistration.sync(followerConn === null);
  // タブを閉じるとき消す。⚠ 戻るで復元されたとき(bfcache)は登録し直す
  window.addEventListener('pagehide', () => agentRegistration.stop());
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) agentRegistration.sync(writerHolder || followerConn === null);
  });
  /**
   * 🔴 **設定「ブラウザの AI 連携を有効にする」を切り替えたら、その場で効かせる**(#2119 ── フラグの頃は再起動が要った)。
   * オフ = このタブの登録と組み込み先への登録を消す(取り消し可能)/ オン = メインのタブなら登録する。
   */
  appAgentWebMcpEnabled.onChange(() => {
    agentRegistration.sync(writerHolder || followerConn === null);
    agentEmbed.sync();
  });
  // 🔴 別のタブで切り替えても、このタブ(メインのタブ)の登録へ届ける(取り消しをどのタブからでも効かせる)
  wireAgentWebMcpStorage(appAgentWebMcpEnabled, window);
  /**
   * 🔗 組み込みタイルから Office を開く(#148 / #174)。
   * ⚠ 既存窓への focus-request は user から**無反応に見える**(レポート #11 ──
   *   noopener の別窓は最前面に来たか分からない)。一言を出す。
   */
  const openOfficeTilePlain = () => {
    /**
     * 🔴 **控えてある手元のファイルが在れば、それを開く**(#432)。
     *
     * ⚠ OS からの起動(`launchQueue`)は user の操作ではないので、そこから窓を
     *   開くと**ポップアップ遮断で消える**。⚠ 確認ダイアログを挟んでも駄目である
     *   (`<dialog>` の `close` は別の回で起きる)。
     * 🔑 **ここは user が押した中**なので遮断されない ── だから「受け取ったら
     *   控える / 押されたら渡す」の 2 段にしてある。
     * ⚠ **`take()` は 1 度きり** ── 2 度目に同じファイルが開かないようにする。
     */
    const staged = localOffice.take();
    if (staged !== null) {
      const r = officeWindow.open({ name: staged.name, expectDocument: true });
      provideStagedLocal(officeWindow, localOffice, staged);
      showStatus(
        r.kind === 'already-open'
          ? `「${staged.name}」を開いています(Office のタブをご覧ください)`
          : openingNotice(staged.name, staged.writable),
      );
      // 🔴 大きい文書は、開けないことがあると言う(台帳 #1852 束 A1。依頼 242)。⚠ 言うだけで、開くのは止めない
      const large = largeDocNotice(staged.name, staged.bytes.byteLength);
      if (large !== null) showStatus(large);
      return;
    }
    const r = officeWindow.open({});
    if (r.kind === 'already-open')
      showStatus('Office は既に開いています(そのタブをご覧ください)');
  };
  /**
   * 🔴 **保存していない文書の控えがあれば、開く前に戻す口を出す**(台帳 #1852 束 A1。依頼 367 A)。
   * ⚠ 判断は `office-tile-open.ts` ── ここは道具を渡すだけ。控えが無ければ上の `openOfficeTilePlain`(今までどおり同期)。
   */
  /**
   * 🔴 戻した控えの棚は、戻した窓の次の控え(または保存)が書けてから消す。⚠ すぐ消すと、窓が落ちた直後の数秒の編集が両方なくなる。
   */
  let restoredShelves: string[] = [];
  officeWindow.onEvent((ev) => {
    if ((ev.type === 'shadow-written' || ev.type === 'saved') && restoredShelves.length > 0) {
      const ids = restoredShelves;
      restoredShelves = [];
      for (const id of ids) void officeShadows.discardById(id);
    }
  });
  /** 🔴 窓を先に確保した回に、その窓を**この回で新しく開いたか**(開いていた窓へ頼んだだけなら、閉じない)。 */
  let reservedWindowFresh = false;
  const officeTileDeps = (openPlain: () => void, onReservedCancel?: () => void) => ({
    officeWindow,
    local: localOffice,
    shadows: officeShadows,
    askLocal: (at: number) => pickOfficeShadowInApp(root, at),
    askList: (orphans: Parameters<typeof pickOrphanShadowInApp>[1]) => pickOrphanShadowInApp(root, orphans),
    openPlain,
    notify: (text: string) => showStatus(text),
    afterRestore: (id: string) => { restoredShelves.push(id); },
    ...(onReservedCancel === undefined ? {} : { onReservedCancel }),
  });
  const openOfficeTile = () => openOfficeTileWithShadows(officeTileDeps(openOfficeTilePlain));
  // 🔴 窓を先に確保した回(PC タブの Office の行)も、同じ影の確認を通す(依頼 367 A)。判断は `office-tile-open.ts`
  const openOfficeTileReserved = (openPlain: () => void) => openReservedLocal(
      // 🔴 「やめる」なら、確保した窓を閉じる(新しく開いた窓だけ ── 別の文書を出している窓は閉じない)
      officeTileDeps(openPlain, () => {
        if (reservedWindowFresh) officeWindow.requestClose();
      }),
    );
  /**
   * Office の窓が固まったことに気づく(#135)。⚠ ここは**渡すだけ** ──
   * 物差しも文言も `office-hang-watch.ts` が持つ(`main.ts` は原文 pin の
   * test しか無い面なので、判断を置くと全 tests 緑のまま取り違える)。
   * ⚠ 常駐タイマーは立たない(`visibilitychange` の 1 点だけを見る)。
   */
  /**
   * 🔴 **日をまたいだ「あとN日」を、画面へ戻ってきたときに計算し直す**(#1225)。
   * ⚠ 常駐タイマーは立てない(上の `watchOfficeHang` と同じ ── `visibilitychange` の 1 点だけ)。
   *   ⚠ ここは**渡すだけ** ── 何を差すか・設定を見るかは `relative-days.ts` が持つ。
   */
  watchRelativeDays(document, document, undefined, () => repaintPanes());
  watchOfficeHang({
    onEvent: (fn) => officeWindow.onEvent(fn),
    doc: document,
    // 🔴 固まった知らせは「注意」(#1017 C5)
    notify: (text) => showStatus(text, { kind: 'caution' }),
  });
  /**
   * Office 一式の設置 / 削除の後始末(#88 / O6-a)。
   * ⚠ **判断は `applyPackResult` が持つ** ── ここは道具を渡すだけ。
   */
  const finishOfficePack = (result: PackResult): void =>
    applyPackResult(appOfficePack, result, {
      redrawDetail: () => {
        center.invalidateDetail();
        center.render(dispatcher.getState());
      },
      notify: showStatus,
    });
  // エラー表示は state 駆動のみ(P3-6b: BODY_LOAD_FAILED も state.error に
  // 統一 ── 表示寿命は「次の成功 / 選択まで」で、event の一瞬表示問題は消滅)
  dispatcher.onState((state) => {
    // 🔴 書いたノートが断られた「…しました」を札から取り下げる(#2319)── 控えが無ければ何もしない
    settleRefusedNotices(state, (a) => dispatcher.dispatch(a));
    // ⚠ **エラーの行だけ**を触る ── 一時の知らせを巻き添えにしない
    errorLine = state.error ? `エラー: ${state.error}` : '';
    /**
     * 🔴 **`OP_FAILED` → メッセージ「問題」**(設計 doc §7、段②a)。
     * ⚠ **新しい非 null 値に変わった瞬間だけ** post する(直前と同じ字なら
     *   何度も積まない ── `state` は毎回流れてくる)。
     */
    // 🔴 同じ字でも、新しい出来事なら積み直し、札も出し直す(#2259)── 字だけで比べると 2 回目から出なかった
    const occurrence = errorOccurrence.observe(state.error, state.errorSeq, Date.now());
    errorNo = occurrence.no;
    if (state.error !== null && occurrence.fresh) {
      toastDismissal.revealError();
      // ⚠ 種類は文で決まる(別のタブが編集中 = 「注意」/ それ以外 = 「問題」)。
      //   判断は `caution-events.ts` に在る ── ここに分岐を書かない
      const errorText = messageTextOfOpError(state.error);
      // 🔴 文の終わりの固定の案内(「(「使われていない添付を消す」で消えた可能性があります)」等)も残す(#2084)
      const tableParts = fixedPartsOfAppText(errorText);
      // 🔴 前置きの後ろに付いたアプリの断りの理由も切らない(#2309 Q-025 ── 詳細メッセージ画面で「次にすること」が落ちていた)
      const fixedTail = fixedTailOfOpError(errorText) ?? tableParts.fixedTail;
      appMessagePost.post({
        kind: messageKindForOpError(state.error),
        source: 'app',
        text: errorText,
        // 🔴 アプリが書いた固定の断り文は括弧も字数も潰さない(案内のボタン名と次の一手を残す。#1087)
        fixedHead: fixedHeadOfOpError(state.error) || (tableParts.fixedHead ?? ''),
        ...(fixedTail !== undefined ? { fixedTail } : {}),
      });
    }
    /**
     * 🔴 **state から来る一時の知らせ**(#402 ①)。
     * ⚠ effect の中(一括タグ)は `showStatus` を持たないので、state を通す ──
     *   ⚠ **`showStatus` と同じ行に載せる**(2 本目の行を作ると、優先順位の
     *   規則がここで割れる)。
     */
    // 🔴 時間が切れて降ろされた(`NOTICE_EXPIRED`)── 同じ字の知らせがもう一度来ても出せるように
    if (state.notice === null) noticeShown = null;
    if (state.notice !== null && state.notice !== noticeShown) {
      noticeShown = state.notice;
      // 🔴 **`OP_NOTICE` → メッセージ「結果」**(設計 doc §7、段②a)。
      // ⚠ **空の字と進行中の字は積まない**(#1017 C5)── 進行中を消す `notify('')` や
      //   「別のウィンドウを開いています…」が結果として残っていた。判定は `status-notice.ts`。
      if (shouldPostNotice(state.notice))
        appMessagePost.post({ kind: 'result', source: 'app', text: state.notice, ...fixedPartsOfAppText(state.notice) });
      // ⚠ 上で積んだので、`showStatus` は積まない(二重にしない)
      showStatus(state.notice, { post: false });
      return; // `showStatus` が `paint` を呼ぶ
    }
    paint();
    // ⚠ 選択がその添付へ移ったら「開く」を畳む。畳まれた知らせは、そこから数え始める
    statusNotices?.settle();
  });

  /**
   * 🔴 多重タブの同期(#177)。
   * - 他タブの書込('changed')→ 一覧を取り直す。編集中は**黙って**先送り
   *   (deferNotice: null ── 実行は reload-snapshot が ready を待って持つ)。
   *   連打は 300ms で束ねる(snapshot は発火時に取り直すので取りこぼさない)
   * - 編集ロックの解放は **phase の遷移 1 か所**で束ねる ── editing を離れる経路は
   *   7 つある(app-state.ts の明記)ので、経路ごとに releaseEdit を書かない
   * - follower は lease が回ってきたら実 worker へ乗り換える(このタブが本体になる。
   *   reload しない ── 編集中の下書きをタブの中で生かしたまま)
   */
  let syncReloadQueued = false;
  /** タグの色を storage から読み直して当てる(起動 / 他タブの変更 / 保存の失敗の後。いつも**正本を読む**)。 */
  const reloadTagColors = (): Promise<void> =>
    client
      .request({ op: 'listTagColors', cid })
      .then((list) => applyTagColors(document, list))
      .catch(() => {});
  const onRemoteChanged = (_cid: string, lids: string[] | null): void => {
    /**
     * 🔴 **編集中のタブにも、別の窓が書いたことを届ける**(#178、2026-08-22)。
     * ⚠ 一覧の取り直し(下)は編集中は先送りされるので、**これが無いと編集中の
     *   タブは最後まで気づかない**。判断は `remote-change.ts` に在る ──
     *   この file はどの test からも実行されない(CLAUDE.md §2)。
     */
    void noteRemoteChange(lids, {
      editingLid: () => {
        const st = dispatcher.getState();
        // 🔴 保存に失敗して止まっている間も、未達の字を持っている限り「編集中」(#1087)
        return st.phase === 'editing' || hasUnreachedCommit(st) ? (st.openBody?.lid ?? null) : null;
      },
      getBody: async (lid) => (await client.request({ op: 'getBody', cid, lid })) ?? null,
      apply: (lid, body) => dispatcher.dispatch({ type: 'REMOTE_BODY_CHANGED', lid, body }),
    });
    /**
     * 🔴 **他タブが付け外ししたタグの色を読み直す**(#1457)。⚠ 色は器のデータで、`putTagColor` も
     *   `changed` を放送する(`store-proxy.ts` の `MUTATING_OPS`)── 受け手が無いと、他タブの色は
     *   次の読み直しまで古いまま。1 件の小さな読みなので、どの `changed` でも読み直す。
     */
    queueSnapshotReload();
  };
  /** 一覧と色の取り直しを 300ms で束ねて 1 回積む(他タブの書込 / 昇格の直後)。 */
  const queueSnapshotReload = (): void => {
    if (syncReloadQueued) return;
    syncReloadQueued = true;
    setTimeout(() => {
      syncReloadQueued = false;
      // ⚠ 色の読み直しも**同じ 300ms の束ね**に乗せる(#1087)── 書込のたびに 1 回ずつ読んでいた
      void reloadTagColors();
      void reloadNotePins();
      void reloadNoteLabels();
      void reloadSnapshot(dispatcher, cid, loadSnapshot, { deferNotice: null, settled: () => storeEffects?.settled() });
    }, 300);
  };
  /**
   * 🔴 **書込の途中の巻き戻しが働いていないとき、注意を積む**(#1218 F1)。⚠ 判断は
   * `reservedLockCaution` が持つ ── ここは積む・出すだけ(この file はどの test からも走らない)。
   * 呼ぶのは **自分の worker を開いた直後の 1 回**だけ(起動したタブ / 2 枚目から本体に昇格したタブ)。
   * ⚠ 2 枚目のまま(`followerConn`)の `init` は本体の写しなので呼ばない ── 二重に積まれる。
   */
  const announceReservedLock = (i: InitResult): void => {
    const lockCaution = reservedLockCaution(i);
    if (lockCaution === null) return;
    appMessagePost.post(lockCaution);
    showStatus(lockCaution.text, { post: false });
  };
  let unbindChanged = sync.onChanged(onRemoteChanged);
  // 解放は遷移 1 か所で束ねる(実体と test は edit-lock-release.ts)
  bindEditLockRelease(dispatcher, () => sync, cid);
  if (followerConn) {
    const conn = followerConn;
    conn.onEditRevoked((_cid, lid) => {
      /**
       * ⚠ いま編集している当のノートのときだけ言う(そうでない剥奪は user に関係ない)。
       * 🔴 **章の欄でも同じ**(#1044 段2、F-C)── 直す前は `phase === 'editing'` だけを
       *   見ていたので、章の欄で編集権を取られても**無言**だった(押しても効かない
       *   ロックを握ったまま、理由も出ない)。
       */
      const st = dispatcher.getState();
      if (unsavedTypingLidOf(st) !== lid) return;
      dispatcher.dispatch({
        type: 'OP_FAILED',
        error: editRevokedNote(st),
      });
    });
    // 🔴 接続の乗り換え本体は boot の前半で張った `promotion`(T4)。ここは画面・購読の付け替えだけ
    void promotion?.then(async (failed) => {
      try {
        if (failed !== null) throw failed.error;
        // 🔴 捨てたと聞いて本体を待っている間に、本体が閉じて自分が昇格した(依頼 360)── 古い入れ物の書き手に
        //    なってしまうので、読み込み直して新しい入れ物から始める
        if (promotedHost && wipedWaiting) {
          location.reload();
          return;
        }
        if (promotedHost) {
          // 🔴 昇格したタブは自分の worker を開いた当事者 ── 起動のときの注意は通っていないのでここで 1 回
          if (promotedInit) announceReservedLock(promotedInit);
          // 🔴 死んだ本体が最後に書いた分(適用済みだが放送されなかった)を読み直す(T6)
          queueSnapshotReload();
          unbindChanged();
          sync = promotedHost;
          unbindChanged = sync.onChanged(onRemoteChanged);
          // 🔴 **このタブが本体になったことを控える**(2026-08-16、着地前レビュー R1)。
          //    ⚠ ここを落とすと、Office の保存を引き取る門(`isHolder`)が
          //    **閉じたまま**になり、昇格したタブでは保存が棚に溜まり続けて
          //    **アプリを開き直すまで届かない**。
          //    ⚠ 「呼ぶたびに読む」だけでは足りない、が正体である ── 読む値の側が
          //    変わらなかった(`followerConn` は boot 以外で代入されない)。
          //    🔑 `lease.state()` を直に見ないのは、**lock が granted になる瞬間と
          //    店(store)が使えるようになる瞬間がずれる**からである(`promote` の
          //    中で新しい worker を建てている)── 早すぎると書きに行って失敗する
          writerHolder = true;
          // 🔴 昇格の間に届いた Office の保存を拾う(#1087)── 届いたときは本体でなく黙って見送られ、棚に残っている
          void officeSaveBack.drainAll().catch(() => 0);
          // 🔴 新しい worker は端末間の同期の入 / 切を知らない(#2000 段 2)── 教え直す
          void configureSync().catch(() => undefined);
          // 🔴 メインになったので、ブラウザの AI へ道具を渡す(flag がオンのときだけ。#1407)
          agentRegistration.sync(true);
          /**
           * 🔴 **昇格した直後にも 1 回検める**(#1007 段①、user 目線レビュー 欠陥 5)。
           * ⚠ boot の刻印から呼ぶ 1 回は follower として即終わっているので、
           *   ここが無いと**本体を閉じて昇格したタブは読み直すまで 1 度も検めない**。
           */
          void startupIntegrity().then((outcome) => {
            root.setAttribute('data-pkc-integrity', outcome);
          });
        }
        syncLine = '';
        showStatus(promotedLine(heldViewWindow !== null || heldNoteWindow));
        paint();
      } catch (e) {
        // 🔴 帯の常設も嘘のまま残さない(レビュー H-2)── 「本体経由」はもう成立していない
        syncLine = '⚠ メインのタブへの切り替えに失敗しました(保存できません、タブを再読み込みしてください)';
        paint();
        dispatcher.dispatch({
          type: 'OP_FAILED',
          error: `メインのタブへの切り替えに失敗しました: ${errorText(e)}`,
        });
      }
    });
  }

  // 🔒 attach / import と purge の排他 gate(review F1)。実体と pin は asset-gate.ts
  // 🔑 門が塞がっている間だけ印を立てる(`data-pkc-saving` と同じ検査のための契約。asset-gate.ts の `onBusy`)
  const withAssetGate = createAssetGate(dispatcher, (busy) => root.toggleAttribute('data-pkc-asset-busy', busy));
  /**
   * 🔴 **他のタブが編集中か**(#253)。整理(未参照 GC)の門で使う。
   * ⚠ 3 値をそのまま文言へ落とす ── `unknown` を「編集中」と言わない。
   */
  const editingElsewhere = async (): Promise<{ ok: boolean; reason: string }> => {
    // ⚠ 判定と文言は `purgeBlockReason` の 1 か所(ここは配線だけ)
    const reason = purgeBlockReason(await sync.anyEditing());
    return reason === null ? { ok: true, reason: '' } : { ok: false, reason };
  };
  /**
   * 🔴 **書き出しは、飛んでいる書込が着地してから読む**(2026-08-17 実測)。
   *
   * effect 層の配線はこの下(描画の配線の後)なので、**参照だけ先に置く** ──
   * 購読の順番は動かさない。⚠ `null` で居るのは boot が終わるまでの間だけで、
   * 書き出しの導線はその間まだ画面に無い。
   */
  let storeEffects: StoreEffects | null = null;
  /**
   * 書出しの実行(P6d)。⚠ **asset gate の内側** ── 書出し中に添付が掃除されると
   * 「meta はあるが bytes が無い」を掴んで欠けた書出しができる。
   * 形式が増えても読み出し口は 1 つ(source)で共有する。
   */
  /**
   * 🔴 **拡張からの書き戻しを当てる**(#195 / C-5 段③)。
   *
   * ⚠ **判断は `ext-write-apply.ts` に在る** ── `main.ts` は
   *   **どの test からも実行されない**(原文を読む test しか無い)ので、
   *   ここに判断を書くと「全 test 緑のまま取り違える」形になる
   *   (CLAUDE.md §2「取り出せば test できる」)。ここは**繋ぐだけ**。
   */
  const applyExtWrite = (
    ops: readonly ExtWriteOp[],
    handedOff: ReadonlyMap<string, string>,
  ): Promise<{ ok: true; wrote: number } | { ok: false; why: string }> =>
    applyExtWriteOps(ops, {
      // 🔑 chain に載せる(2 本目の待ち口を作らない)
      run: (job) => (storeEffects ? storeEffects.run(job) : job()),
      phase: () => dispatcher.getState().phase,
      metaOf: (lid) => dispatcher.getState().entryMetas.get(lid) ?? null,
      // 🔴 書く lid ごとの門 ── 追記などの口と同じ 2 本(章・コード欄の打ちかけ / 別のタブの編集)
      bodyBlockReason: (lid) => bodyWriteBlockReason(dispatcher.getState(), lid),
      editedElsewhere: (lid) => editedElsewhereReason(dispatcher, editLockPort, lid),
      getBody: async (lid) => (await client.request({ op: 'getBody', cid, lid })) ?? null,
      write: (entry, { expectHash, keepMeta }) =>
        client.request({
          op: 'upsertEntry',
          cid,
          entry,
          // 🔴 別のアプリが書いた本文 ── 戻せる形にする
          checkpoint: true,
          keepLatest: REVISION_KEEP_LATEST,
          expectHash,
          keepMeta,
        }),
      refresh: () => reloadSnapshot(dispatcher, cid, loadSnapshot, { deferNotice: null, settled: () => storeEffects?.settled() }),
      // 🔴 通ったときも断ったときも画面に知らせる(依頼 75-3。AI の書き足しと同じ「開く」つきの知らせ)
      notify: (message, open) =>
        dispatcher.dispatch(open === null ? { type: 'OP_NOTICE', message } : { type: 'OP_NOTICE', message, open }),
    }, handedOff);

  /**
   * 🔴 **PKC3 入り HTML を書き出す**(全件 / 一覧で選んだ N 件 ── #1038 A2)。
   * 🔑 `selection` を渡すと、worker が選んだ分だけの新しい DB 画像を作る(本体の DB は変えない)。
   */
  const runExportPortable = (selection?: readonly string[]): Promise<void> =>
    withAssetGate(async () => {
      await exportPortable(
        dispatcher,
        {
          title: CONTAINER_TITLE,
          /**
           * ⚠ **雛形は同じ origin から取る** ── 押したときだけ取りに行く
           *   (SW の precache には載せない。載せると全 user が 6.5MB を先に落とす)。
           */
          fetchTemplate: () => fetchPortableTemplate((u) => fetch(u), document.baseURI),
          // 🔴 人に渡すファイルにはメッセージ・処理の記録を入れない(台帳 #1852 束 L1、依頼 216 / 344)
          exportImage: async (only) =>
            (
              await client.request(
                only === undefined
                  ? { op: 'exportImage', withoutMessages: true, keepCid: cid }
                  : { op: 'exportImage', only: { cid, lids: only.lids, assetKeys: only.assetKeys } },
              )
            ).image,
          // 🔴 閉包の読み口は書き出しと同じ op(`runExport` の源と同じ実体)
          closure: (lids) =>
            portableClosure(
              {
                cid,
                listEntryMetas: () => client.request({ op: 'listEntryMetas', cid }),
                getBody: async (lid) => (await client.request({ op: 'getBody', cid, lid })) ?? null,
                listBodies: (after, maxBytes) =>
                  client.request({ op: 'listBodies', cid, maxBytes, ...(after ? { after } : {}) }),
                listRelations: () => client.request({ op: 'listRelations', cid }),
                listAssetMetas: () => client.request({ op: 'listAssetMetas', cid }),
              },
              lids,
            ),
          listAssets: async () =>
            (await client.request({ op: 'listAssetMetas', cid })).map((m) => ({
              key: m.key,
              mime: m.mime ?? 'application/octet-stream',
            })),
          getAsset: (key) => blobs.get(cid, key),
          download: downloadBlob,
          notify: (message) => showStatus(message),
          report: (notes) => showNotices(regions.notices, '書き出し時の注意', notes),
          settle: async () => {
            await storeEffects?.settled();
          },
          insideBundle: () => portable !== null,
          // 🔴 PKC3 入り HTML の書き出しも途中でやめられる(台帳 #1852 の F2・依頼 253。バックアップの書き出しと同じ印と欄)
          job: jobs,
        },
        selection,
      );
    });

  const runExport = (
    kind:
      | ExportKind
      | { entryLid: string; as?: 'archive' | 'html' | 'docx' | 'pptx' | 'folder' | 'folder-site' | 'markdown' | 'mail' | 'srt' }
      | { mdFolder: WritableDirLike }
      // 🔴 一覧で選んだ N 件だけ(#1038 A1)
      | { selection: readonly string[]; as: 'archive' | 'html' | 'site' }
      // 🔴 PKC2 のポータブル形式の HTML(台帳 #1416)。値は user が選んだ PKC2 の HTML の中身
      | { pkc2Html: string },
  ): Promise<void> =>
    withAssetGate(async () => {
      const deps: ExportDeps = {
        source: {
          cid,
          // ⚠ 器を作るとき(`resolveContainer`)に刻んだ題名と**同じ文字列**を
          // 使う(別定数だとファイル名と DB の題名が食い違う ── review L-2)。
          // ⚠ ただし `containers.title` を**読むコードは 1 行も無い**
          // (2026-08-19 に確認)── いま守れているのは「同じ定数を使う」まで
          // であって、食い違いを鳴らす計器は無い
          title: CONTAINER_TITLE,
          listEntryMetas: () =>
            client.request({ op: 'listEntryMetas', cid }),
          // ⚠ 1 件だけの読み口(P6f)── 無いと 1 ノート書出しが全 body を舐める
          getBody: async (lid) =>
            (await client.request({ op: 'getBody', cid, lid })) ?? null,
          listBodies: (after, maxBytes) =>
            client.request({
              op: 'listBodies',
              cid,
              maxBytes,
              ...(after ? { after } : {}),
            }),
          listRelations: () => client.request({ op: 'listRelations', cid }),
          listAssetMetas: () => client.request({ op: 'listAssetMetas', cid }),
          getAssetBlob: (key) => blobs.get(cid, key),
          // 🔴 タグの色(#1457)── 全体のバックアップだけが運ぶ(部分の書き出しの源は持たない)
          listTagColors: () => client.request({ op: 'listTagColors', cid }),
          // 🔴 ノートのピン留めも運ぶ(#1377)。部分の書き出しは `subsetSource` / `singleEntrySource` が含むノートの分に絞る
          listNotePins: () => client.request({ op: 'listNotePins', cid }),
          // 🔴 色ラベルも運ぶ(#1982 段 4)。部分の書き出しは含むノートの分に絞る
          listNoteLabels: () => client.request({ op: 'listNoteLabels', cid }),
          // 🔴 同期の種の指紋(#2000 段 2)── 設定がオンのときの全体のバックアップだけ。書き出す時点の指紋
          syncSeed: async () => backupSyncSeed({ cid, enabled: () => appSyncEnabled.enabled(), request: (req) => client.request(req), ensureConfigured: ensureSyncConfigured }),
          listRevisionLids: () =>
            client.request({ op: 'listRevisionLids', cid }),
          // 🔴 ゴミ箱のノートも運ぶ(台帳 #1852 束 F2 / 依頼 105-2・297 A)── 全体のバックアップだけ(部分の書き出しの源は持たない)
          listTrashHeads: () => client.request({ op: 'listTrashHeads', cid }),
          // ⚠ 鎖は**保存形のまま**取る(P6e)── `getRevision` で版ごとに
          // 全文へ復元すると、アーカイブが N×M に膨らみ kind が中身と食い違う
          getRevisionChain: (entryLid) =>
            client.request({ op: 'exportRevisionChain', cid, entryLid }),
        },
        /**
         * 🔴 **保存領域に問題があるとき、自動で「読める分だけ」へ倒れる口**
         * (#1017 段④b)。⚠ **`rescueEntries`(#971 段③)と同じ実体**を使う ──
         * 2 か所に書くと片方だけ壊れる(CLAUDE.md §7)。
         */
        rescue: {
          pick: (after, chunks) => client.request({ op: 'rescueEntries', afterRowid: after, chunks }),
          // 🔑 つながり・履歴も同じく(#1087。作り直しの口と同じ op)
          pickRelations: (after, chunks) =>
            client.request({ op: 'rescueRelations', afterRowid: after, chunks }),
          pickRevisions: (after, chunks) =>
            client.request({ op: 'rescueRevisions', afterRowid: after, chunks }),
          assets: {
            listKeys: (c: string) => blobs.listKeys(c),
            get: (c: string, key: string) => blobs.get(c, key),
          },
        },
        download: downloadBlob,
        notify: (message) => showStatus(message),
        // 🔴 バックアップなどの書き出しを途中でやめる(依頼 253)
        job: jobs,
        // ⚠ **注意の中身**を出す導線(review M1 で一度落ちた)。無いと user が
        // 見るのは「⚠ 注意 1 件」だけで、**どの添付が欠けたか**が消える ──
        // バックアップで一番知りたい情報がそこにある
        report: (notes) => showNotices(regions.notices, '書き出し時の注意', notes),
        /**
         * 🔴 **保存の直後に押されても、保存した本文を書き出す**(2026-08-17 実測)。
         * 書込は effect 層の chain に直列化されるが、**読みはその外**なので、
         * 待たないと `getBody` が並んでいる書込を追い越す(実測 11/12 で古い本文)。
         */
        settle: async () => {
          await storeEffects?.settled();
        },
        /**
         * 🔴 **図とグラフは画面と同じ産出器で焼く**(#187 段②)。
         * ⚠ ここで別に描くと「レンダラが 2 本」── この機能が PKC2 で失敗した根に戻る。
         * ⚠ 配色は**画面と同じ** ── 「図を保存」(上の `exportDiagram`)と揃える。
         *   見えている図と、書き出した文書の図の色を違えない。
         * ⚠ 幅は**固定**(紙の本文幅なりの 720 CSS px)── 画面の幅で焼くと、
         *   窓の大きさで文書の中の図の大きさが変わる。
         */
        /**
         * 🔴 **図はベクタ(SVG)で起こす**(#238、user 指示 2026-08-17)。
         * ⚠ 画面の PNG キャッシュは使わない ── 書き出しはベクタ
         *   (不可侵指示 2026-08-03「SVG は書き出しのときだけ」)。
         * ⚠ **グラフは `null`** ── chart.js は canvas に描くのでベクタ源が無い
         *   (`chart-raster.ts` が「chart.js はベクタを吐かない」と明記している)。
         */
        // 🔴 `paper` = Word・PowerPoint 用(#1163 依頼 233)── 画面の配色によらず紙の(明るい)配色で描く。閲覧用 HTML は渡さない
        renderFigureVector: async (kind, source, paper) =>
          kind === 'chart' || kind === 'gpu-chart' || kind === 'plotly' ? null : renderToSvg(source, paper === true ? PRINT_PALETTE : readPalette()),
        // 🔴 本文のアイコン(`:home:`)を PNG に焼く(#853。Word に画像で埋める)
        renderIcon: (name) => rasterizeIcon(name),
        renderFigure: async (kind, source, paper, size, data) => {
          // 🔴 ` ```svg ` の囲み(#1163 依頼 235)── 原文が SVG そのもの。EMF にできなかった回の PNG(描く器は図と同じ `rasterize`)
          if (kind === 'svg') {
            const drawn = await rasterize(source, 720, 2);
            return { blob: drawn.png, cssWidth: drawn.cssWidth };
          }
          // 🔑 GPU で直接描くグラフ(v4.1 PR-7)── 画面の 2D の簡易表示と同じ座標・同じ描き方で PNG に焼く(Three.js は読まない)
          if (kind === 'gpu-chart') {
            return renderGpuChartPng(source, {
              width: 720,
              dpr: 2,
              theme: paper === true ? PAPER_CHART_THEME : readChartTheme(document.documentElement),
              // 🔴 囲みに書いた縦横(v4.2 PR-1)── JSON の明示が優先(`parseGpuChartSpec`)
              ...(size === undefined ? {} : { size }),
              // 🔴 添付の CSV・同じノートのビュー / データセット(v4.2 PR-6)── 書き出し 1 回ぶんの口と評価器
              ...(data?.getAssetBlob === undefined ? {} : { getAssetBlob: data.getAssetBlob }),
              ...(data?.noteBody === undefined ? {} : { noteBody: data.noteBody }),
              ...(data?.dataflowEngine === undefined ? {} : { dataflowEngine: data.dataflowEngine }),
            });
          }
          const diagram = kind === 'chart' ? CHART_KIND : kind === 'plotly' ? PLOTLY_KIND : MERMAID_KIND;
          // 🔴 グラフの縦横の固定(v4.2 PR-1)── JSON > 囲み。幅は 720 を基準に解き、高さは鍵に添える(無指定は今までどおり)
          const fixed = kind === 'chart' ? chartRasterSize(source, size ?? {}, 720) : { width: 720 };
          const raster = await diagram.render({
            source,
            kind,
            theme:
              paper === true ? PRINT_THEME : (document.documentElement.getAttribute('data-pkc-theme') ?? 'light'),
            palette: paper === true ? PRINT_PALETTE : readPalette(),
            ...fixed,
            // ⚠ 紙に載るので **2 倍**で焼く(画面の dpr に合わせない ── 同じ文書が
            //    端末ごとに違う解像度になる)
            dpr: 2,
          });
          return { blob: raster.png, cssWidth: raster.cssWidth };
        },
        // 🔑 閲覧用 HTML の本文描画は**ワーカーへ**(P8 段⑲)。渡さないと
        //    件数ぶんメインスレッドで描くことになる
        // ⚠ opts を素通しする(vars / 見出し番号 ── user 報告 2-7)
        renderBody: (text, opts) => markdown.render(text, opts),
        /**
         * 🔴 **書き出した時点の SQL の答えを表にして焼く**(#1223 Q3 = B)。⚠ 閲覧と**同じ入口**
         * (`askSqlEmbed` ── 字の門・上限・直列)。引けなかった SQL は 1 行の注記になる。
         */
        askSql: (sql) => askSqlEmbed(sql),
        /**
         * 🔴 **書き出す HTML に外部画像を焼くのは「常にオン」のときだけ**
         * (2026-08-06、user 裁定)。⚠ ノートごとの同意(`allows(lid)`)は
         * **使わない** ── 書き出した HTML は**別の人が開く文書**であり、
         * 開いた人は追跡に同意していない。URL は属性に残るので情報は失われない。
         */
        allowExternalImages: appExternalImages.getMode() === 'always',
        /**
         * 📄 **書き出した瞬間の紙面を焼く**(2026-08-08、user 裁定)。
         * ⚠ いま**画面に当たっている**値を渡す(保存を読み直さない)── 保存が
         *   使えない環境では画面と保存が食い違い、配った HTML だけ別の幅になる。
         */
        pageFormat: currentPageFormat(document.documentElement),
        /**
         * 🔴 **本文の置き場所も焼く**(#722、2026-09-08)。⚠ 紙面と同じ理由で
         *   **いま画面に当たっている**値を渡す ── 焼かないと、左寄せで読んでいる人が
         *   書き出した HTML だけ中央になる(配った先で見え方が割れる)。
         */
        proseAlign: currentProseAlign(document.documentElement),
        /** 🔴 配布パッケージのツールを単体で開いたときの配色(#2098 後半)── 書き出した時点の画面の配色 */
        toolTheme: currentWidgetTheme(document),
      };
      // 1 ノートだけの書出しも**同じ実行部・同じ形式**を通る(P6f)──
      // 別経路にすると「1 件書出しだけ壊れている」が起きる
      if (typeof kind === 'object' && 'pkc2Html' in kind) {
        await exportPkc2Html(dispatcher, deps, kind.pkc2Html);
      } else if (typeof kind === 'object' && 'mdFolder' in kind) {
        await exportMarkdownToFolder(dispatcher, deps, kind.mdFolder);
      } else if (typeof kind === 'object' && 'selection' in kind) {
        await exportSelection(dispatcher, deps, kind.selection, kind.as);
      } else if (
        typeof kind === 'object' &&
        (kind.as === 'docx' || kind.as === 'pptx' || kind.as === 'html' || kind.as === 'markdown' || kind.as === 'mail' || kind.as === 'srt') &&
        dispatcher.getState().entryMetas.get(kind.entryLid)?.archetype === 'folder'
      ) {
        // 🔴 フォルダを書き出しても中のノートは入らない ── 押せない見た目(情報ペイン)の外から来ても同じ字で断る(#1163 依頼 53-1)
        dispatcher.dispatch({ type: 'OP_FAILED', error: FOLDER_EXPORT_NOTE });
      } else if (typeof kind === 'object') {
        // ⚠ 1 ノートの出口は 4 つ ── バックアップ(取り込み直せる)/ **閲覧用 HTML** /
        //    Word / PowerPoint(後ろの 3 つは片道)
        if (kind.as === 'docx') await exportEntryDocx(dispatcher, deps, kind.entryLid);
        else if (kind.as === 'pptx') await exportEntryPptx(dispatcher, deps, kind.entryLid);
        // 🔴 **フォルダごと**(#399 ①)── 同じ `deps`・同じ形式(.pkc3.zip)を通る。
        //    ⚠ 別経路にすると「フォルダ書出しだけ壊れている」が起きる(P6f と同じ理由)
        else if (kind.as === 'folder') await exportFolder(dispatcher, deps, kind.entryLid, 'archive');
        // 🔴 **フォルダの配布パッケージ**(#2098 後半)── 同じ `deps`・同じ絞り込み(`folderSource`)を通る
        else if (kind.as === 'folder-site') await exportFolder(dispatcher, deps, kind.entryLid, 'site');
        // 🔴 **相手に渡せる 1 枚**(#491)── 同じ `deps`・同じ絞り込み・同じ実行部を通る
        else if (kind.as === 'html') await exportEntry(dispatcher, deps, kind.entryLid, 'html');
        // 🔴 **本文そのままの 1 つの .md**(#1440)── 同じ `deps`(読み口・待ち・知らせ)を通る
        else if (kind.as === 'markdown') await exportEntryMarkdown(dispatcher, deps, kind.entryLid);
        // 🔴 文字起こしの字幕ファイル(#1447)── 同じ `deps` を通る
        else if (kind.as === 'srt') await exportEntrySrt(dispatcher, deps, kind.entryLid);
        else if (kind.as === 'mail') await copyEntryMailDraft(dispatcher, deps, kind.entryLid, copyPlainText);
        else await exportEntry(dispatcher, deps, kind.entryLid, 'archive');
      }
      else await exportArchive(dispatcher, deps, kind);
    });

  /**
   * 添付を展開するワーカーの口(P8 段⑮)。
   * ⚠ **1 つを使い回す** ── 取込のたびに作ると、アイドル kill の意味が消える。
   */
  const assets = new AssetClient();

  /**
   * 添付を取り込む口(P4a)。⚠ **2 か所から使う** ── user の「添付」ボタンと、
   * 🔴 **Office の窓からの保存**(#205)。同じ口を通さないと、片方だけ
   * `hashBlob` を渡し忘れて**メインでハッシュが回る**(実測 500/726ms)。
   */
  const attachDeps: AttachDeps = {
    // 🔴 別のタブ・窓が編集中のノートへは本文に入れない(#1087。追記・収録と同じ 1 本)
    lock: editLockPort,
    putBlob: (key, blob) => blobs.put(cid, key, blob),
    // 🔴 預かった取込は門の中で(#724 ⑤)。断らず待つ側 ── file は既に選ばれている
    gate: (run) => withAssetGate.queued(run),
    putMeta: async (m) => {
      await client.request({
        op: 'putAssetMeta',
        cid,
        meta: { key: m.key, mime: m.mime, size: m.size, hash: m.hash },
      });
    },
    listStoredBlobKeys: () => blobs.listKeys(cid),
    // 🔴 bytes は在るが登録行が無い添付を埋めるため（#1087。作り直しで `assets` 表が消えた後の再付与）
    listMetaKeys: async () =>
      (await client.request({ op: 'listAssetMetas', cid })).map((m) => m.key),
    // 🔴 1 回目の種類が不明なら、2 回目に分かった種類で登録を直す(#1163 依頼 290)
    listMetaMimes: async () =>
      new Map((await client.request({ op: 'listAssetMetas', cid })).map((m): [string, string] => [m.key, m.mime ?? ''])),
    estimate: navigator.storage?.estimate ? () => navigator.storage.estimate() : undefined,
    // 🔴 ハッシュは**ワーカーで**取る(P8 段㉓)。渡さないと
    //    `blob.arrayBuffer()` が最大 64MB をメインの heap に載せる
    //    ── 実測 32MB でメインが 241ms 止まっていた
    hashBlob: async (blob) => (await assets.hash(blob)).hash,
    /**
     * 🔴 **大きな画像を縮める口**(#412)。⚠ 復号と再符号化はハッシュより重い ──
     *   同じワーカー(アイドルで kill される)へ出す。
     */
    shrinkImage: (blob, mime) => assets.shrink(blob, mime),
    /**
     * 🔴 **聞く口**(#412)。⚠ 写真は user のもので、縮めるのは**不可逆**である ──
     *   だから**必ず聞く**。⚠ この口を渡さなければ縮まらない(黙って縮める道が無い)。
     */
    askShrink: async (question, opts) => {
      const labels = { okLabel: '画像を縮める', cancelLabel: 'そのまま' };
      if (opts?.rememberLabel === undefined) return (await confirmInApp(root, question, labels)) === 'ok';
      // 🔑 残りの写真が在るときだけ「残りも同じにする」を付ける(#1652 3)
      const r = await confirmCheckInApp(root, question, { ...labels, checkLabel: opts.rememberLabel });
      return { ok: r.answer === 'ok', remember: r.checked };
    },
  };

  /**
   * 🔴 **添付のファイルを差し替える 1 本の道**(#205 の Office の保存と、#1163 依頼 212 の「ファイルを差し替える」ボタンが同じ道を通る)。
   * ⚠ 実体を置いて、登録して、`OFFICE_ASSET_SAVED`(参照の書き換えと版の台帳は worker の 1 tx)を撃ち、本当に書けたかを
   *   disk のノートで確かめて返す。同じファイルを指す添付がほかにあるときの確かめは、呼び側(Office は `confirmShared`)が先に済ませる。
   */
  const replaceAttachmentBlob = async (lid: string, name: string, blob: Blob, savedAt: string): Promise<boolean> => {
    if (dispatcher.getState().phase !== 'ready') return false;
    let ok = false;
    let newKey = '';
    await withAssetGate.queued(async () => {
      const mime = resolveMime(name, '');
      const { key, hash } = assetKeyFromHash((await assets.hash(blob)).hash);
      newKey = key;
      await blobs.put(cid, key, blob);
      await client.request({
        op: 'putAssetMeta',
        cid,
        meta: { key, mime, size: blob.size, hash },
      });
      dispatcher.dispatch({
        type: 'OFFICE_ASSET_SAVED',
        lid,
        newKey: key,
        newHash: hash,
        newBytes: blob.size,
        /**
         * 🔴 **綴りと中身の種類も運ぶ**(#214)。⚠ 直す前は `mime` を
         * 資産の meta(`putAssetMeta`)にだけ書いて、**frontmatter へは
         * 運んでいなかった** ── `.odt` を `.docx` で上書き保存すると
         * 「Office で開く」が古い綴りのまま LO へ渡していた。
         */
        newName: name,
        newMime: mime,
        // 🔴 保存した時刻(Office の保留した保存は窓が保存した時刻 ── あとに打った控えを「古い」にしない。#1087)
        savedAt,
      });
      // ⚠ reducer は**門を 2 つ**持っている(`ready` か / いまも添付か)── 撃てたかを
      //    ここで確かめる。確かめないと棚から消えて文書が失われる。
      //    ⚠ 2026-08-16 の着地前レビュー R6: `phase` だけ見ていたので、
      //    引き取りの途中でノートが消える / archetype が変わると、
      //    **何も書かずに「取り込みました」と言って棚を空にして**いた
      const after = dispatcher.getState();
      ok = after.phase === 'ready' && after.entryMetas.get(lid)?.archetype === 'attachment';
    });
    /**
     * 🔴 **本当に書けたかを、disk のノートで確かめてから「取り込みました」と言う**(#1087、添付の見直し)。
     * ⚠ 書くのは非同期の効果(`REQUEST_ASSET_REPLACE`)で、容量の拒否・DB の破損で落ちうる。
     *   直す前は撃った直後に成功と返していたので、棚(書きかけの控え)を捨ててから失敗が出て、
     *   新しい版の bytes はどのノートからも指されないまま次の整理で消えていた。
     * ⚠ 待つのは門の**外**(効果の列が門を待つ形になっても固まらないように)。
     * ⚠ 確かめられなければ成功と言わない(棚は残り、次に引き取れる)。
     */
    if (ok) {
      ok = await confirmSavedBack({
        settle: async () => {
          await storeEffects?.settled();
        },
        readBody: async () => (await client.request({ op: 'getBody', cid, lid })) ?? null,
        key: newKey,
      });
    }
    return ok;
  };
  /**
   * 🔴 **Office の窓で保存されたものを引き取る**(#205)。⚠ ここは**道具を渡すだけ** ──
   * 判断(holder か / 編集中か / 新規か差し替えか)は `office-save-back.ts` が持つ。
   */
  const officeSaveBack = createOfficeSaveBack({
    stage: () => openStageDir(),
    // ⚠ **呼ぶたびに読む** ── 昇格でこのタブが本体になることがある(#177)
    isHolder: () => writerHolder,
    canWrite: () => dispatcher.getState().phase === 'ready',
    // 🔴 新しい添付のノートを足すだけなら編集中でも通す(PDF の保存と同じ ── `keepSelection` で選択も編集も動かさない。#1087)
    canCreate: () => {
      const phase = dispatcher.getState().phase;
      return phase === 'ready' || phase === 'editing';
    },
    // 🔴 同じファイルを指す添付がほかにもあれば、差し替える前に確かめる(#1163 依頼 211・293)。
    //    ⚠ 数える規則は worker の `assetShareProbe`(書き換える側と同じ関数)。やめる側は別の添付として取り込む
    confirmShared: async (lid, save) => {
      const probe = await client.request({ op: 'assetShareProbe', cid, targetLid: lid }).catch(() => null);
      if (probe === null || probe.sharers === 0) return 'replace';
      const answer = await confirmInApp(root, sharedReplaceQuestion(save.name, probe.sharers, probe.links, true), {
        okLabel: '新しい版にする',
        cancelLabel: '別の添付として保存',
      });
      return answer === 'ok' ? 'replace' : 'separate';
    },
    // 🔴 別のタブ・ウィンドウが編集中のノートへは差し替えない(依頼 368)。追記などと**同じ問い合わせ**
    //    (`editedElsewhereReason`)── 判断は `office-save-back.ts`。預かった保存は、10 秒おきに撃ち直す
    //    (別のタブが編集をやめただけだと、書込の放送が来ない)
    editedElsewhere: async (lid) => {
      if ((await editedElsewhereReason(dispatcher, editLockPort, lid)) === null) return false;
      window.setTimeout(() => void officeSaveBack.retryDeferred().catch(() => 0), 10_000);
      return true;
    },
    // 🔴 #432 段②: 手元のファイルから開いた回は、元のファイルへ戻す
    //    ⚠ 判断(合言葉が手元のものか / 書けたか)は `local-office-files.ts` が持つ
    writeLocal: (token, bytes) =>
      localOffice.nameOf(token) === null
        ? Promise.resolve(null)
        : localOffice.writeBack(token, bytes),
    // 🔴 手元の合言葉はその窓を開いたタブしか知らない ── 知っているタブが holder でなくても引き取る(#1087)
    knowsLocal: (token) => localOffice.nameOf(token) !== null,
    readAttachment: async (lid) => {
      const key = await currentAttachmentKey(lid);
      return key === null ? null : { assetKey: key };
    },
    createNote: async (save, bytes) => {
      let lid: string | null = null;
      // ⚠ **断る側の gate を使わない**(`launchQueue` と同型 ── 選び直せない)
      await withAssetGate.queued(async () => {
        const attached = await attachOne(dispatcher, attachDeps, {
          name: save.name,
          // ⚠ 窓から戻る bytes に MIME は無い ── **名前の拡張子から引く**
          //    (`EXT_MIME` に Office 10 種を足したのはこのため)
          type: '',
          size: bytes.byteLength,
          // ⚠ **Blob へ写すのはここだけ。** OPFS の `File` をそのまま IDB へ入れると、
          //    棚を消した瞬間に中身が読めなくなる(実測 `ERR_SOURCE_DIED_IN_TRANSIT`)
          blob: new Blob([bytes]),
        },
        undefined,
        // 🔴 読んでいるノートを退かさない(#1087)── 新しい添付のノートへは知らせの「開く」で行く(PDF の保存と同じ作法)
        { parentLid: null, keepSelection: true });
        lid = attached?.lid ?? null;
      });
      return lid;
    },
    replaceAsset: (lid, save, bytes) =>
      replaceAttachmentBlob(lid, save.name, new Blob([bytes]), stagedSavedAt(save.at)),
    // 🔴 **作ったノートを窓へ教える**(#217)── 教えないと 2 回目の保存で
    //    ノートが増える。判断は `office-save-back.ts`、ここは運ぶだけ
    adopt: (key, lid) => { officeWindow.adoptSave(key, lid); },
    notify: (text, openLid) =>
      openLid === undefined ? showStatus(text) : dispatcher.dispatch({ type: 'OP_NOTICE', message: text, open: openLid }),
    fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
    // 🔴 預かった理由を画面の状態で言い分ける(O-10)
    phase: () => dispatcher.getState().phase,
    // 🔴 窓を開いたのが別のタブでも結果が届く(O-8)。⚠ 受けた側は下の `save-result`
    relay: (r) => { officeWindow.relaySaveResult(r); },
  });
  // 🔴 控えの「在るかもしれない」を窓の放送で保つ(#1228 段 2)。⚠ 偽陰性は控えを黙って見逃す ──
  //    書かれた / 保存された / 閉じた のたびに棚を読み直す(棚の読み取りは数件の meta だけ)
  officeWindow.onEvent((ev) => {
    if (ev.type === 'shadow-written' || ev.type === 'saved' || ev.type === 'closed') void officeShadows.refresh();
  });
  officeWindow.onEvent((ev) => {
    if (ev.type === 'saved') void officeSaveBack.receive(ev.key);
    else if (ev.type === 'save-result') {
      // 🔴 別のタブが引き取った保存の結果(O-8)── このタブが窓を開いたときだけ届く。出し口は引き取ったタブと同じ
      if (ev.kind === 'fail') dispatcher.dispatch({ type: 'OP_FAILED', error: ev.text });
      else if (ev.openLid === undefined) showStatus(ev.text);
      else dispatcher.dispatch({ type: 'OP_NOTICE', message: ev.text, open: ev.openLid });
    }
    else if (ev.type === 'save-failed') officeSaveBack.reportWindowFailure(ev.reason);
    else if (ev.type === 'closed') void officeSaveBack.drainAll();
    else if (ev.type === 'not-installed') {
      // 🔴 窓が「一式が入っていない」と言った ── 本体の控えを実物に合わせる(#1087。判断は `syncPackStateFromStore`)
      void syncPackStateFromStore(appOfficePack, () => officeInstaller.readMeta(), () => {
        center.invalidateDetail();
        center.render(dispatcher.getState());
      });
    }
    else if (ev.type === 'reload-declined') {
      // 🔴 **窓の中に保存していない変更が在り、user が「やめる」を選んだ**(#1228 穴②)。
      //    ⚠ 本体は「開いている Office のウィンドウに表示します」と先に言っているので、**取り消す一言**を出す
      //    (言わないと、押したのに何も起きない)。⚠ 字は `office-window.ts` の定数 ── 手書きしない
      // ⚠ **種類は結果のまま**(`caution` にしない)── user 自身が確認で「やめる」を選んだ**結果**で、
      //    こちらが断ったのでも失敗したのでもない(未読に数えると、自分で選んだ結果が「要確認」に化ける)
      showStatus(OFFICE_DECLINED_NOTICE);
    }
    else if (ev.type === 'not-reached') {
      // 🔴 窓を開く指示から応答が無い ── ブラウザが止めたかもしれない(O1)。押しても無言、を作らない
      dispatcher.dispatch({ type: 'OP_FAILED', error: OFFICE_NOT_REACHED_NOTICE });
    }
    else if (ev.type === 'reload-confirming') {
      // 🔴 **窓が「開く / やめる」の確認を出した**(#1264 欠陥 3)。確認は**裏の窓にだけ**出るので、
      //    先に言った「開いている Office のウィンドウに表示します」を**置き換えて**、確認が出ていることを教える
      showStatus(OFFICE_CONFIRMING_NOTICE);
    }
    else if (ev.type === 'shadow-failed') {
      // 🔴 **窓が編集の控え(影)を書けなかった**(#1228 段 1)── 黙らない(user は控えがあるつもりでいる)。
      //    ⚠ 字は `office-window.ts` の関数 ── 手書きしない。成功(`shadow-written`)は言わない(うるさい)
      // 🔴 種類は「注意」(未読に数える)── 控えが無いのに user は有るつもりでいる(着地後レビュー ⚠3)
      showStatus(shadowFailedNotice(ev.reason), { kind: 'caution' });
    }
    else if (ev.type === 'degraded') {
      // 🔴 **窓は生きて見えるが保存が効かない**(#117)。⚠ 2026-08-16 まで、この
      //    放送は受け側の `parseEvent` に case が無く**黙って捨てられていた**
      showStatus('Office が不安定になりました。保存が効きません。ウィンドウを読み込み直してください', {
        kind: 'problem',
      });
    }
  });
  /**
   * 🔴 **編集が終わったら、保留していた保存を撃ち直す**(#205)。
   *
   * ⚠ `CREATE_ENTRY` も `OFFICE_ASSET_SAVED` も reducer が `phase !== 'ready'` を
   * **黙って捨てる** ── だから編集中に届いた保存は棚に残してある。ここで拾わないと
   * 次の起動まで出て来ない。⚠ `retryDeferred` は**保留が無ければ即戻る**ので、
   * 編集を終えるたびに棚を舐めることにはならない。
   */
  let wasReady = false;
  dispatcher.onState((state) => {
    const ready = state.phase === 'ready';
    if (ready && !wasReady) void officeSaveBack.retryDeferred().catch(() => 0);
    wasReady = ready;
  });

  /**
   * 🔴 **開いている拡張の窓を state へ写す**(#195 / C-5 段②-b)。
   *
   * ⚠ 台帳(`extension-links.ts`)が正本で、state はその**写し**である ──
   *   ここで足し引きを計算しない(2 か所で数えない、§7)。
   * 🔑 「いつ変わったか」は台帳が知らせる ── ここは**渡すだけ**にしてある
   *   (`main.ts` は原文 pin の test しか無い層なので、判断を置かない)。
   */
  appExtLinks.subscribe(() => {
    dispatcher.dispatch({ type: 'SET_OPEN_EXTENSIONS', open: appExtLinks.list() });
  });

  /**
   * 🔴 **取り込みの戻り道**(#535 ②)。⚠ 判断(何を憶え、何を出し、どう消すか)は
   *   `import-undo.ts` に在る ── この file はどの test からも実行されないので、
   *   ここに置くと取り違えが全 test 緑のまま通る(CLAUDE.md §2)。
   */
  const importUndo = createImportUndo({
    dispatch: (a) => dispatcher.dispatch(a),
    notify: (message) => showStatus(message),
    notifyUnlessRefused: (lids, message) => noticeUnlessRefused(dispatcher, lids, message, () => showStatus(message)),
    clear: () => clearNotices(regions.notices),
    phase: () => dispatcher.getState().phase,
    fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
    /**
     * 🔴 **取り込みで足したタグの色だけを外す**(台帳 #1852 束 F2 / 依頼 119-5 A)。⚠ **いまも同じ色の物だけ** ──
     * 取り込んだ後に user が選び直した色・前から在った色は触らない。判断は `import-undo.ts`、ここは書く配線だけ。
     */
    /**
     * 🔴 **取り込みで足したピン留めだけを外す**(#1377)。取り消しでノートはゴミ箱へ入る ── ピンは(戻すと戻る仕様で)残るので、
     * 取り込みで足した分はここで外す。前から在ったピンは触らない(足した lid だけが渡る)。
     */
    removeNotePins: async (lids) => {
      for (const lid of lids) await client.request({ op: 'putNotePin', cid, lid, on: false });
      await reloadNotePins();
    },
    /** 🔴 **取り込みで足した色ラベルだけを外す**(#1982 段 4)。⚠ いまも同じ色の物だけ(付け直した色・前から在った色は触らない)。 */
    removeNoteLabels: async (entries) => {
      const now = new Map((await client.request({ op: 'listNoteLabels', cid })).map((e) => [e.lid, e.color] as const));
      for (const e of labelsStillAdded(entries, now)) {
        await client.request({ op: 'putNoteLabel', cid, lid: e.lid, color: null });
      }
      await reloadNoteLabels();
    },
    removeTagColors: async (colors) => {
      const now = await client.request({ op: 'listTagColors', cid });
      let list = now;
      for (const e of colors) {
        if (tagColorOf(now, e.tag) !== e.color) continue;
        const key = tagColorKey(e.tag);
        if (key === null) continue;
        await client.request({ op: 'putTagColor', cid, key, tag: normalizeTag(e.tag), color: null });
        const next = withTagColor(list, e.tag, null);
        if (next.ok) list = next.list;
      }
      applyTagColors(document, list);
    },
  });

  /**
   * 🔴 **端末間の同期(#2000 段 2)の書き出し・取り込みの配線**。判断は `sync-diff.ts` と `features/sync/`、ここは口を渡すだけ。
   * ⚠ ワークスペースの題名は DB に問う(差分ファイルの対応づけと確認の文に出す)。
   */
  const forgetSyncRecords = async (): Promise<void> => {
    try {
      const r = await client.request({ op: 'syncForget' });
      // 🔴 端末 id が変わるので、同期フォルダに前の id で置いた自分のファイルも片付ける(段 3)
      await syncFolder.forgetRecords().catch(() => undefined);
      // 🔴 AI ピア連携(#2160 段 2)も同じ端末 id で置いている
      await syncAi.forgetRecords().catch(() => undefined);
      showStatus(`同期の記録を消しました(${r.removed} 件。ノートは消えていません)`);
      // 🔴 選択同期の設定も消える(#2066 段 5-B)── 写しを読み直す
      void syncScope.refresh();
    } catch (e) {
      appMessagePost.post({ kind: 'problem', source: 'sync', text: `同期の記録を消せませんでした: ${errorText(e)}` });
      showStatus('同期の記録を消せませんでした。メッセージを確認してください');
    }
  };
  /**
   * 🔴 **選択同期の写しの係**(#2066 段 5-B)。判断は `features/sync/selective-view.ts`、ここは口を渡すだけ。
   * ⚠ 同期が切なら worker に聞かない・コレクション全体なら worker はノートを読まない(定常の手間ゼロ)。
   */
  const syncScope = new SyncScopeKeeper({
    cid,
    enabled: () => appSyncEnabled.enabled(),
    request: (req) => client.request(req),
    ensureConfigured: ensureSyncConfigured,
    settle: async () => {
      await storeEffects?.settled();
    },
    publish: (view) => dispatcher.dispatch({ type: 'SET_SYNC_SCOPE', scope: view }),
    current: () => dispatcher.getState().syncScope,
    confirm: (message, opts) => ask(message, opts),
    reportProblem: (text) => appMessagePost.post({ kind: 'problem', source: 'sync', text, fixedHead: fixedHeadForLabels(text, SYNC_MESSAGE_LABELS) }),
  });
  // 起動時(同期がオンのときだけ worker に聞く)
  void syncScope.refresh();
  // 🔴 エントリ・つながりの変化(選んだエントリだけ同期のときだけ束ねて読み直す)と、画面に戻ったとき(別のタブの付け外し)
  wireSyncScope(syncScope, {
    getState: () => dispatcher.getState(),
    onState: (cb) => dispatcher.onState(cb),
    onVisible: (cb) => {
      const h = (): void => {
        if (document.visibilityState === 'visible') cb();
      };
      document.addEventListener('visibilitychange', h);
      return () => document.removeEventListener('visibilitychange', h);
    },
  });
  const syncDeps = async (): Promise<SyncDeps> => {
    const ws = await client.request({ op: 'listWorkspaces' }).catch(() => null);
    const wsTitle = ws?.workspaces.find((w) => w.cid === cid)?.title ?? CONTAINER_TITLE;
    return {
      cid,
      title: () => wsTitle,
      enabled: () => appSyncEnabled.enabled(),
      request: (req) => client.request(req),
      settle: async () => {
        await storeEffects?.settled();
      },
      getAssetBlob: (key) => blobs.get(cid, key),
      // 🔴 同期に含める添付の上限(#2152。端末の設定)── 超える添付は目録だけ運ぶ
      assetLimit: () => appSyncAssetLimit.limit(),
      listStoredBlobKeys: async () => new Set(await blobs.listKeys(cid)),
      putBlob: (key, blob) => blobs.put(cid, key, blob),
      putAssetMeta: async (m) => {
        await client.request({ op: 'putAssetMeta', cid, meta: m });
      },
      download: downloadBlob,
      // 🔴 iPhone・Mac では共有シート(AirDrop・iCloud Drive)で渡す(#2146 段 1)。それ以外は従来どおりダウンロード
      deliver: (name, blob) => shareOrDownload(name, blob, { title: '差分ファイル' }),
      notify: (message) => showStatus(message),
      report: (notes, opts) => {
        const panel = importPanel(notes, importUndo.pending());
        // 🔴 競合のノートを一覧するボタン(題名の「同期の競合」で探す)
        showNotices(regions.notices, panel.title, notes, panel.action, opts?.conflicts === true ? [SHOW_SYNC_CONFLICTS_ACTION] : []);
      },
      ensureConfigured: ensureSyncConfigured,
      reportProblem: (message) => showNotices(regions.notices, '端末間の同期の注意', [message]),
      // 🔴 書き出しの結果に、前の取り込みの「取り込みを取り消す」を出さない(別の回の操作を巻き込まない)
      reportExport: (notes) => showNotices(regions.notices, '差分の書き出し', notes),
      // 🔴 色ラベル・ピン留めも同期で変わる(段 3)── 一覧と一緒に画面の写しを正本から読み直す
      reload: async () => {
        await reloadSnapshot(dispatcher, cid, loadSnapshot);
        await Promise.all([reloadNotePins(), reloadNoteLabels()]);
        // 🔴 取り込み・取り消しで直接指定(`sel:<lid>`)も変わる(#2066 段 5-B)
        await syncScope.refresh();
      },
      confirmAction: (message, opts) => ask(message, { okLabel: opts?.okLabel ?? '取り込む', cancelLabel: opts?.cancelLabel ?? 'やめる' }),
      genLid: generateLid,
      rememberUndo: (info) => importUndo.rememberCustom(info),
      postMessage: (m) => appMessagePost.post(m),
      // 🔴 同期の相手の設定(#2119 C)── 表示名・取り込む前の確認・名乗りの記録
      peers: appSyncPeers,
    };
  };

  /**
   * 🔴 **同期フォルダ(#2000 段 3)**。クラウドドライブのフォルダを通して、人がファイルを運ばずに同期する。
   * 判断は `features/sync/sync-folder.ts`、取り込みの判定は段 1・2 の核(`applySyncDiff`)、handle・許可・タイマーは `platform/sync-folder.ts`。
   * ⚠ 無人の回は結果の面を出さず、メッセージ(system 領域)に残す。確認が要る相手は「今すぐ同期」のときに聞く。
   */
  const syncFolderDeps = async (auto: boolean): Promise<SyncDeps> => {
    const base = await syncDeps();
    if (!auto) return base;
    return {
      ...base,
      notify: () => undefined,
      report: (notes, opts) => {
        appMessagePost.post({ kind: opts?.conflicts === true ? 'caution' : 'result', source: 'sync', text: notes.join('\n') });
      },
      reportProblem: (message) => appMessagePost.post({ kind: 'problem', source: 'sync', text: message }),
      // 無人の回は確認を出さない(`applySyncDiff` が `auto` で確認の要る物を取り込まずに返す)── 念のため「やめる」に倒す
      confirmAction: async () => false,
    };
  };
  const syncRemote = windowSyncRemoteAndE2E();
  const syncFolder: SyncFolder = new SyncFolder({
    cid: () => cid,
    enabled: () => appSyncEnabled.enabled(),
    picker: windowSyncPicker() as SyncFolderPicker | null,
    // 🔴 S3 互換の保管先(#2000 段 4a-4)── 認証情報は鍵の保管(取り出せない鍵で暗号化)にだけ置く
    remote: syncRemote.remote,
    // 🔴 端末間の同期の暗号化(段 4b-B)── 暗号化したい箱で口が無い・暗号化キーが開かれていないときは、平文で書かずに止まる(fail-closed)
    e2e: syncRemote.e2e,
    store: idbSyncFolderStore(),
    lock: windowSyncLock(),
    device: async () => {
      await ensureSyncConfigured();
      const snap = await client.request({ op: 'syncSnapshot', cid, ensureDevice: true });
      if (snap.device === null) throw new Error('端末の記録を作れませんでした');
      return snap.device;
    },
    build: async (target) => buildSyncDiff(await syncFolderDeps(true), target),
    apply: async (file, name, auto, ext) => {
      const diff = await readDiffZip(file);
      // 🔴 保管先の共有添付(#2152 段 2)は、この回の箱(暗号化していれば復号する)から読む
      const fetchExternalBlob = ext?.fetchExternalBlob;
      return {
        outcome: await applySyncDiff(await syncFolderDeps(auto), diff, name, { auto, folder: true, ...(fetchExternalBlob === undefined ? {} : { fetchExternalBlob }) }),
        manifest: diff.manifest,
      };
    },
    say: (text) => appMessagePost.post({ kind: 'result', source: 'sync', text, fixedHead: fixedHeadForLabels(text, SYNC_MESSAGE_LABELS) }),
    fail: (text) => appMessagePost.post({ kind: 'problem', source: 'sync', text, fixedHead: fixedHeadForLabels(text, SYNC_MESSAGE_LABELS) }),
    onChange: () => {
      repaintPanes();
      paint();
    },
    visible: () => document.visibilityState === 'visible',
    // 🔴 直近の同期の記録(#2151。端末ローカル・秘密を入れない)
    history: appSyncHistory,
    // 🔴 「未取得の大型添付」から届いた物を外す(#2152)
    storedAssetKeys: async () => new Set(await blobs.listKeys(cid)),
    // 🔴 AI ピア連携(#2160 段 2)と同じ置き場には繋がない(保存の前に断る ── AI の平文の差分が混ざらない)
    guard: async (probe): Promise<string | null> => {
      const other = syncAi.currentPlace();
      return other !== null && (await samePlace(probe, other)) ? SYNC_NORMAL_SAME_PLACE_REFUSAL : null;
    },
  });
  /**
   * 🔴 **AI ピア連携(#2160 段 2)** ── 端末間の同期とは別の 2 つ目の同期の実体。
   * - 保存の名前(同期フォルダの記録・認証情報・暗号化キー・排他)は `aiChannelStorageKey(cid)` ── 通常の同期の記録・keyring・認証情報・
   *   暗号化キーに一切触れない。設定は「AI ピア連携を使う」(端末間の同期がオフでも使える)。
   * - 暗号化は既定でオフ(欄で選べる)。届いた差分は、名乗りに依らず毎回確認する(`channel: 'ai'`)。
   * - 書き出すのは共有範囲(既定は 0 件 = 何も書き出さない)だけ。取り込みで入った新しいノートは AI の範囲へ足す(通常の同期の範囲は動かさない)。
   * - 🔴 同じ置き場の門: 通常の同期の置き場と同じなら保存の前に断る(両向き)。
   */
  const syncAiDeps = async (auto: boolean): Promise<SyncDeps> => {
    const base = await syncFolderDeps(auto);
    const head = (t: string): string => `${SYNC_AI_MESSAGE_HEAD}${t}`;
    return {
      ...base,
      enabled: () => appSyncAiEnabled.enabled(),
      scope: () => aiScopeOverride(appSyncAiScope.scope()),
      addScopeLids: (lids) => {
        appSyncAiScope.add(lids);
      },
      ...(auto
        ? {
            report: (notes, opts) => {
              appMessagePost.post({ kind: opts?.conflicts === true ? 'caution' : 'result', source: 'sync', text: head(notes.join('\n')) });
            },
            reportProblem: (message) => appMessagePost.post({ kind: 'problem', source: 'sync', text: head(message) }),
          }
        : { reportProblem: (message: string) => showNotices(regions.notices, `${SYNC_AI_LABEL}の注意`, [message]) }),
    };
  };
  const syncAi: SyncFolder = new SyncFolder({
    cid: () => aiChannelStorageKey(cid),
    enabled: () => appSyncAiEnabled.enabled(),
    picker: windowSyncPicker() as SyncFolderPicker | null,
    remote: syncRemote.remote,
    e2e: syncRemote.e2e,
    store: idbSyncFolderStore(),
    lock: windowSyncLock(),
    device: async () => {
      await ensureSyncConfigured();
      const snap = await client.request({ op: 'syncSnapshot', cid, ensureDevice: true });
      if (snap.device === null) throw new Error('端末の記録を作れませんでした');
      return snap.device;
    },
    build: async (target) => buildSyncDiff(await syncAiDeps(true), target),
    apply: async (file, name, auto, ext) => {
      const diff = await readDiffZip(file);
      const fetchExternalBlob = ext?.fetchExternalBlob;
      return {
        outcome: await applySyncDiff(await syncAiDeps(auto), diff, name, {
          auto,
          folder: true,
          channel: 'ai',
          ...(fetchExternalBlob === undefined ? {} : { fetchExternalBlob }),
        }),
        manifest: diff.manifest,
      };
    },
    say: (text) => appMessagePost.post({ kind: 'result', source: 'sync', text: `${SYNC_AI_MESSAGE_HEAD}${text}` }),
    fail: (text) => appMessagePost.post({ kind: 'problem', source: 'sync', text: `${SYNC_AI_MESSAGE_HEAD}${text}` }),
    onChange: () => {
      repaintPanes();
      paint();
    },
    visible: () => document.visibilityState === 'visible',
    history: appSyncAiHistory,
    storedAssetKeys: async () => new Set(await blobs.listKeys(cid)),
    markScope: 'ai:',
    pickerId: 'pkc3-sync-ai-folder',
    settingLabel: SYNC_AI_ENABLED_LABEL,
    guard: async (probe): Promise<string | null> => {
      const other = syncFolder.currentPlace();
      return other !== null && (await samePlace(probe, other)) ? SYNC_AI_SAME_PLACE_REFUSAL : null;
    },
  });
  /**
   * 🔴 **大型添付の直送パック(#2152 段 3-案 A)**。渡す = 設定の「大型添付をまとめて渡す」/ 受け取る = 「取り込む」。
   * 本文は変えない。置いたあとは一覧を読み直して開いているノートの添付を描き直し、「未取得の大型添付」を外す。
   */
  const syncAssetsDeps = async (): Promise<SyncAssetsDeps> => {
    const ws = await client.request({ op: 'listWorkspaces' }).catch(() => null);
    const wsTitle = ws?.workspaces.find((w) => w.cid === cid)?.title ?? CONTAINER_TITLE;
    return {
      cid,
      title: () => wsTitle,
      request: (req) => client.request(req),
      settle: async () => {
        await storeEffects?.settled();
      },
      assetLimit: () => appSyncAssetLimit.limit(),
      getAssetBlob: (key) => blobs.get(cid, key),
      listStoredBlobKeys: async () => new Set(await blobs.listKeys(cid)),
      putBlob: (key, blob) => blobs.put(cid, key, blob),
      sha256Hex: (blob) => assetSha256Hex(blob),
      deliver: (name, blob) => shareOrDownload(name, blob, { title: '大型添付のパック' }),
      notify: (message) => showStatus(message),
      report: (title, lines) => showNotices(regions.notices, title, lines),
      reportProblem: (message) => showNotices(regions.notices, '大型添付のパックの注意', [message]),
      refreshAssets: async () => {
        await reloadSnapshot(dispatcher, cid, loadSnapshot);
        // 🔴 開いているノートの「見つからない」絵を借り直す ── 本文は変わらないので、描き直しでは塊が使い回されて借り直さない
        center.retryMissingAssets();
        await syncFolder.refreshAwaitingAssets();
      },
    };
  };
  appSyncFolderView.attach(() => syncFolder.view());
  syncFolderStatus = () => syncFolder.statusLine();
  syncUnlockLabel = () => syncFolder.unlockButtonLabel();
  syncQuick = () => ({ available: syncFolder.quickActionsAvailable(), running: syncFolder.view().phase === 'running' });
  syncIndicatorModel = () => buildSyncIndicatorModel(syncFolder.view(), syncFolder.statusInput(), syncFolder.quickActionsAvailable());
  // 🔴 AI ピア連携(#2160 段 2)── 画面の写し・LED・「いまの状態」の 1 行
  appSyncAiView.attach(() => syncAi.view());
  const aiScopeSummary = (): string => {
    const s = appSyncAiScope.scope();
    const metas = dispatcher.getState().entryMetas;
    return aiShareSummary(s, s.lids.filter((l) => metas.has(l)).length);
  };
  syncAiIndicatorModel = () =>
    buildSyncIndicatorModel(syncAi.view(), syncAi.statusInput(), syncAi.quickActionsAvailable(), {
      channel: 'ai',
      enabled: appSyncAiEnabled.enabled(),
      scopeSummary: aiScopeSummary(),
    });
  syncAiStatus = () => {
    if (!appSyncAiEnabled.enabled() && syncAi.view().kind === null) return '';
    const line = syncAi.statusLine();
    return line === '' ? '' : `${SYNC_AI_SUBJECT}: ${line}`;
  };
  appSyncAiScope.subscribe(() => {
    repaintPanes();
    paint();
  });
  // 🔴 画面に戻ったら見る ── visibilitychange に加え、iPhone の PWA・戻るのキャッシュの復帰(pageshow)も(#2146 段 1)
  watchSyncResume(window, document, () => {
    syncFolder.onVisible();
    syncAi.onVisible();
  });
  void syncFolder.boot();
  void syncAi.boot();

  const importDeps: ImportDeps = {
      // 🔴 取り込みの最中にタブを閉じる・読み直すときに「離れますか」を出す(書込は保存の効果層を通らない)
      onWriting: (writing) => unloadGuard.setWriting(writing, 'import'),
      // 🔴 端末間の同期の差分ファイル(#2000 段 2)── 設定が切のときの断りも実体側が言う
      importSyncDiff: async (file) => importSyncDiff(await syncDeps(), file, file.name),
      // 🔴 大型添付の直送パック(#2152)── 手元に無い添付だけを置く(本文は変えない)
      importAssetPack: async (file) => importAssetPack(await syncAssetsDeps(), file, file.name),
      // 🔴 バックアップに添えられた同期の種(#2000 段 2)── 設定がオンのときだけ記録にする
      seedSync: async (seed, keptLids) => seedSyncFromBackup({ cid, enabled: () => appSyncEnabled.enabled(), request: (req) => client.request(req), ensureConfigured: ensureSyncConfigured }, seed, keptLids),
      // 🔴 バックアップの取り込みを途中でやめる(依頼 253)── 印と欄は `job-control.ts`。やめたときの取り消しは取り込みの取り消しと同じ道
      job: jobs,
      undoImport: () => importUndo.undo(),
      // ⚠ 生存 entry だけでは足りない ── ゴミ箱の lid(entries に居ないが
      // revisions を持つ)と衝突すると、その item がゴミ箱から消え、
      // 取り込んだ entry が他人の履歴を背負う(review H-1、実 sqlite で実証)
      /**
       * 🔴 **DB に問う。state は射影であって正本ではない**(#328、2026-08-22)。
       * 判定と理由は `features/import/existing-lids.ts` に在る ── ここは配線だけ。
       * ⚠ 直す前はこの場で `entryMetas` を読んでいたが、`main.ts` は**原文 pin の
       *   test しか無い層**なので、state が遅れたら上書きになる性質を誰も見て
       *   いなかった(CLAUDE.md「どの test からも実行されない file に判断を書かない」)。
       */
      existingLids: () =>
        collectExistingLids({
          fromState: () => dispatcher.getState().entryMetas.keys(),
          entryLids: async () =>
            (await client.request({ op: 'listEntryMetas', cid })).map((m) => m.lid),
          revisionLids: () => client.request({ op: 'listRevisionLids', cid }),
        }),
      /**
       * 🔴 **重なりを数えるための頭**(#399 ②)。⚠ 本文は入れない ──
       *   常駐の集約が既に持っている値なので**ただで使える**。
       */
      existingHeads: () =>
        [...dispatcher.getState().entryMetas.values()].map((m) => ({
          lid: m.lid,
          bodyChars: m.bodyChars,
        })),
      /** 🔴 絞った lid の本文だけ読む(#399 ②)。⚠ 全件は読まない。 */
      readBodies: async (lids) =>
        new Map(
          (await client.request({ op: 'getBodies', cid, lids: [...lids] })).map(
            (r) => [r.lid, r.body] as const,
          ),
        ),
      /**
       * 🔴 **relation id も DB に問う**(#1087)── ゴミ箱のノートの辺は disk に在るが
       *   state には無い。判定と理由は `features/import/existing-lids.ts`。
       */
      existingRelationIds: () =>
        collectExistingRelationIds({
          fromState: () => dispatcher.getState().relations.map((r) => r.id),
          dbIds: async () =>
            (await client.request({ op: 'listRelations', cid })).map((r) => r.id),
        }),
      orderBase: () => {
        let max = 0;
        for (const m of dispatcher.getState().entryMetas.values()) {
          if (m.entryOrder > max) max = m.entryOrder;
        }
        return max;
      },
      genLid: generateLid,
      genAssetKey: generateAssetKey,
      /**
       * 🔑 添付の**展開とハッシュはワーカーへ**(P8 段⑮。不可侵指示
       * 「基本的に重い処理はワーカーにしてください」)。
       * ⚠ `WorkerLease` が遅延起動・バッファ・アイドル kill を持つので、
       * ここは口を渡すだけ ── 取込を一度もしない user にワーカーは作られない。
       */
      processAsset: (view, gzipped) => assets.process(view, gzipped),
      genRelationId: () => `rel-${crypto.randomUUID()}`,
      bulkUpsertEntries: async (entries) => {
        await client.request({ op: 'bulkUpsertEntries', cid, entries });
      },
      bulkUpsertRelations: async (relations) => {
        await client.request({
          op: 'bulkUpsertRelations',
          cid,
          relations,
        });
      },
      importRevisionChains: (chains) =>
        client.request({ op: 'importRevisionChains', cid, chains }),
      /**
       * 🔴 **バックアップのピン留めを戻す**(#1377)。⚠ いま留めている物は動かさず、足りない分だけ足す(20 件まで)。
       */
      /** 🔴 **バックアップの色ラベルを戻す**(#1982 段 4)。⚠ いま付いている色は動かさず、付いていないノートの分だけ足す。 */
      importNoteLabels: async (incoming, alsoLids) => {
        const r = await importNoteLabelsInto(incoming, {
          listLids: async () => (await client.request({ op: 'listNoteLabels', cid })).map((e) => e.lid),
          put: (lid, color) => client.request({ op: 'putNoteLabel', cid, lid, color }).then(() => undefined),
          exists: (l) => dispatcher.getState().entryMetas.has(l) || alsoLids?.has(l) === true,
        });
        await reloadNoteLabels();
        return r;
      },
      importNotePins: async (lids) => {
        const r = await importNotePinsInto(lids, {
          list: () => client.request({ op: 'listNotePins', cid }),
          put: (lid) => client.request({ op: 'putNotePin', cid, lid, on: true }).then(() => undefined),
          exists: (l) => dispatcher.getState().entryMetas.has(l),
          limit: MAX_NOTE_PINS,
        });
        await reloadNotePins();
        return r;
      },
      /**
       * 🔴 **バックアップのタグの色を戻す**(#1457)。⚠ いま付けている色は動かさず、
       * **付いていないタグの分だけ足す**(取り込みで user の今の選び方を上書きしない)。
       */
      importTagColors: async (incoming) => {
        const now = await client.request({ op: 'listTagColors', cid });
        const m = mergeMissingTagColors(now, incoming);
        for (const e of m.added) {
          const key = tagColorKey(e.tag);
          if (key !== null) {
            await client.request({ op: 'putTagColor', cid, key, tag: e.tag, color: e.color });
          }
        }
        applyTagColors(document, m.list);
        return { added: m.added.length, kept: m.kept, overLimit: m.overLimit, addedColors: m.added };
      },
      // ⚠ `keepLatest` を**明示で渡す**(review L-2)── 省くと worker の
      // 既定値が使われ、アプリ側の設定と偶然一致しているだけになる。
      // 片方を変えた瞬間に自分のバックアップが黙って削れる
      restoreRevisionChains: (chains) =>
        client.request({
          op: 'restoreRevisionChains',
          cid,
          chains,
          keepLatest: REVISION_KEEP_LATEST,
        }),
      // 🔴 バックアップの中のゴミ箱のノートを、ゴミ箱の中へ戻す(台帳 #1852 束 F2 / 依頼 105-2・297 A)
      restoreTrashNotes: (notes) =>
        client.request({ op: 'restoreTrashNotes', cid, notes, keepLatest: REVISION_KEEP_LATEST }),
      // ⚠ **bytes 側の台帳を見る**(review H-1)── meta 行の有無で判定すると、
      // GC が deleteBlob → deleteMeta の途中で失敗した状態(設計上の想定内)で
      // put を省いてしまい、参照だけが書かれる
      listStoredBlobKeys: async () => new Set(await blobs.listKeys(cid)),
      putBlob: (key, blob) => blobs.put(cid, key, blob),
      putAssetMeta: async (m) => {
        await client.request({ op: 'putAssetMeta', cid, meta: m });
      },
      // 🔑 中身は `reload-snapshot.ts`(段㉕ で切り出し ── closure に居ると
      //    誰も test できず、「案内は出すが実行しない」嘘が残っていた)
      reload: () => reloadSnapshot(dispatcher, cid, loadSnapshot),
      notify: (message) => showStatus(message),
      // 注意は**全件**を専用面へ(1 行の status では 1 件目しか届かない)
      // 🔴 **戻り道も同じ面に出す**(#535 ②)── 題と操作を決めるのは `import-undo.ts`
      report: (notes) => {
        const panel = importPanel(notes, importUndo.pending());
        showNotices(regions.notices, panel.title, notes, panel.action);
      },
      // 🔴 **取り込めなかった理由も同じ面へ**(依頼 70-C1)── 画面下の 1 行は別のノートを選ぶと消える
      reportFailure: (message, undoable) => {
        const panel = importFailurePanel(message, undoable === true ? importUndo.pending() : null);
        showNotices(regions.notices, panel.title, panel.notes, panel.action);
      },
      // 🔴 **取り込んだ id を憶える**(#535 ②)── 戻せるのは直前の 1 回だけ
      imported: (lids, opts) => importUndo.remember(lids, opts),
      // 🔴 **取り込んだノートを開く**(2026-08-05、user 報告「開いたら何も起きずに終わる」)。
      //    ⚠ `reload()` が早く返る場合があるので、素朴な dispatch では
      //    reducer に弾かれて黙って終わる ── 「居たら選ぶ、まだなら待つ」は
      //    `select-when-present.ts` に閉じてある
      focus: (lid) => void selectWhenPresent(dispatcher, lid),
      /**
       * 🔴 **PKC3 のバックアップを取り込む前に中身を言う**(#1017 段④b 追補)。
       * ⚠ 器・列は他の確認と同じ 1 本(`ask` = `confirmInApp`)── 重なったら
       * 順番に出る(CLAUDE.md §7「同じ判定が複数の場所にある」と同じ向き ──
       * 確認の器を 2 本目作らない)。
       */
      confirmArchiveImport: (preview, fileName) =>
        ask(formatArchivePreviewMessage(preview, fileName), { okLabel: '取り込む', cancelLabel: 'やめる' }),
      /**
       * 🔴 **PKC3 入り HTML の中身を読む口**(#1416)。⚠ 渡すだけ ── 一時の DB で読むのも、
       * いまのコレクションに触れないのも worker が持つ(判断を `main.ts` に置かない)。
       */
      readImageArchive: (image) => client.request({ op: 'readImageArchive', image }),
  };

  /**
   * 🔴 **OS から開いた md の元ファイル**(2026-08-05、user 報告
   * 「スポットの編集プレビュー導線も存在しない」)。⚠ **このセッションだけ**の記憶。
   * 実体と理由は `launched-files.ts`(state には名前だけ渡す)。
   */
  const launched = new LaunchedFiles();

  /**
   * 🔴 **PC のファイルとのつながりを、別のウィンドウと分け合う**(差分マージの別ウィンドウのレビュー ⚠4)。
   * ⚠ 判断(同じコレクションか・既に在る lid は上書きしない・複製できないときの扱い)は `linked-file-share.ts`。
   *   ここは口を渡すだけ。聞くのは差分マージで「PC のファイル」を選んだとき(`services.requestLinkedFiles`)。
   */
  const linkShare = new LinkedFileShare({
    open: () =>
      typeof BroadcastChannel === 'function'
        ? (new BroadcastChannel(LINKED_SHARE_CHANNEL) as unknown as Broadcaster)
        : null,
    cid: () => dispatcher.getState().cid,
    list: () => launched.entries(),
    adopt: (items) => {
      dispatcher.batch(() => {
        for (const it of items) {
          // 居ないノート・既につながっているノートは触らない
          if (!dispatcher.getState().entryMetas.has(it.lid) || launched.handleOf(it.lid) !== null) continue;
          launched.remember(it.lid, it.handle, it.name, it.modifiedAt);
          dispatcher.dispatch({ type: 'FILE_LINKED', lid: it.lid, name: it.name });
        }
      });
    },
    newId: () => `ls-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
  });
  linkShare.start();

  /**
   * 取込の本体。⚠ **gate の外**に置く ── 断る版(user のクリック)と
   * 待つ版(OS の launch。断ると選び直せない)の**両方**が同じ処理を呼ぶ。
   * 2 本に分けると片方だけ直す事故が必ず起きる(P7 段③ review H2)
   */
  const runImport = (
    files: File[],
    handles?: readonly LaunchedHandle[],
  ): Promise<void> =>
    importFiles(
      dispatcher,
      // 🔴 取り込んだノートは、いま開いているフォルダの中へ入れる(依頼 340。判断と理由は `import-folder-home.ts`)
      withFolderHome(
        handles === undefined
        ? importDeps
        : {
            ...importDeps,
            // ⚠ **順番で結ぶ**(名前で結ばない)── 同名の別ファイルを同時に開くと
            //    名前では取り違える。`importMarkdownFiles` は files の順で lid を返す
            imported: (lids) => {
              // ⚠ **上書きしているので、記憶も自分で呼ぶ**(#535 ②)──
              //    ここを忘れると「OS から開いた md だけ戻せない」が静かに残る
              importUndo.remember(lids);
              linkLaunchedFiles(dispatcher, launched, lids, handles, files);
            },
          },
        openFolderLid(dispatcher.getState()),
        importDeps.bulkUpsertRelations,
        importDeps.genRelationId,
      ),
      files,
    ).then(() => {});

  /**
   * 📣 起動したときのお知らせ(P11 段⑤。user 指示 2026-08-07
   * 「PKC3 にも PKC2 のようにお知らせポップアップをつけてください」)。
   *
   * ⚠ **自分の行**に出す(`shell.ts` に理由)。⚠ 出すのは boot が落ち着いてから
   *   ── 起動直後に出すと、まだ何も映っていない画面に帯だけが立つ。
   */
  const announce = createAnnounce(regions.announce, appNoticeStore, NOTICES);

  /**
   * 🔴 **空きが尽きる前に、起動のときに 1 度だけ言う**(#971 段②)。
   *
   * ⚠ 直す前は、空きを見るのは**添付を置く瞬間の拒否**だけだった ── つまり
   *   「もう置けません」で初めて知る形で、**減らす時間が残っていない**。
   * ⚠ **危ない段のときだけ言う**(`quotaCaution` が `null` を返したら黙る)──
   *   毎回何か言うと、本当に危ない日の 1 行が同じ顔に埋もれる。
   * ⚠ 読めない端末では黙る(0 と決めつけない)。
   */
  if (navigator.storage?.estimate) {
    void navigator.storage
      .estimate()
      .then((est) => {
        const caution = quotaCaution(est);
        if (caution !== null) {
          // 🔴 画面下の 1 行は今までどおり出し、同じ字をメッセージへ「注意」で積む(#1017)
          appMessagePost.post(caution);
          showStatus(caution.text, { post: false });
        }
      })
      .catch(() => {
        /* 読めないだけ ── 何も言わない(嘘の安心も、嘘の警告も出さない) */
      });
  }

  /**
   * 🔴 **書込の途中でタブが閉じても元へ戻す仕組みが働いていないとき、起動のとき 1 度だけ言う**
   * (#1218 F1)。⚠ 判断は `reservedLockCaution` が持つ(この file はどの test からも走らない)。
   * ⚠ **本体のタブだけ**が言う ── 2 枚目のタブ(`followerConn`)の `init` は本体の写しなので、
   *   言うと同じ注意が 2 度積まれる。
   */
  if (followerConn === null) announceReservedLock(init);

  /** 保存していない編集の 1 行(#1376)。起動が落ち着いてから作る(下の `SYS_BOOTED` の後)。 */
  let draftOfferRef: DraftOffer | null = null;

  /** 更新の案内(P7 段⑤)。面と「押されたら何をするか」は render 側が持つ。 */
  const updatePrompt = createUpdatePrompt(regions.update, {
    // ⚠ 再読込は open editor の下書きを捨てる(本文は AppState にしか無い)。
    // 破壊的操作は confirm を出す、というこのリポジトリの倒し方に揃える(review M-2)
    // 🔴 danger ── 下書きは AppState にしか無く beforeunload も無いので本当に戻せない。
    //    「戻しにくい操作は危険色」の規則(docs-parity の DANGER_SITES)に照らして
    //    付いていないほうが誤りだった(#312 の最初の仕事②)
    // 🔴 章の欄の打ちかけも守る(#1044 段2、F-C。上の `onContainerWiped` と同じ穴)
    isEditing: () => hasUnsavedTyping(dispatcher.getState()),
    confirmDiscard: () =>
      ask('編集中の内容は保存されません。新しいバージョンに切り替えますか?', {
        okLabel: '新しいバージョンに切り替える',
        danger: true,
      }),
    reload: () => location.reload(),
  });

  /**
   * 🔴 フラグの切り替えが再読み込みを要するときも、打ちかけを守る(#1087。更新のカードと同じ確かめ方)。
   * ⚠ 断られたら読み込み直さない ── 設定は保存済みなので、次に読み込んだときから効く。
   */
  center.setFlagRestartGuard({
    isEditing: () => hasUnsavedTyping(dispatcher.getState()),
    confirmDiscard: () =>
      ask('編集中の内容は保存されません。フラグの変更を反映するためにページを再読み込みしますか?', {
        okLabel: '再読み込みしてフラグを反映する',
        danger: true,
      }),
    onDeclined: () =>
      showStatus('フラグの変更は保存しました。ページを再読み込みすると反映されます'),
  });

  /**
   * 🔴 **素のまま起動を許した添付**(P10 → #301 で永続化。user 裁定 2026-08-21)。
   *
   * > 「**同じハッシュのアプリ登録済みの URL もしくは HTML に関しては永続化
   * > (文字通りの永続化、期間とかない)**」
   *
   * 憶え方は **2 通り**あり、**アプリとして登録してあるかどうか**で分かれる:
   *
   * | | 憶える鍵 | どこに | いつまで |
   * |---|---|---|---|
   * | 登録済み | **中身のハッシュ**(`ast-<sha256>`) | localStorage | **ずっと**(中身が変わるまで) |
   * | 登録していない | lid | この closure | **この画面を開いている間だけ** |
   *
   * ⚠ **登録していない添付の記憶を lid のままにしてあるのは意図的**である ──
   *   closure は読み込み直せば消えるので、「lid を保ったまま中身が入れ替わる」
   *   (本文編集 / 履歴復元 / ゴミ箱復元)より寿命が短い。永続化する側は
   *   その保証が無いので、**鍵をハッシュにしないと成り立たない**(→ `same-origin-grants.ts`)。
   * ⚠ こちらの closure への参照経路はアプリ側に無い(`opener` は切り、`parent` は外殻で止まる)。
   *   一方 localStorage の側は**アプリが書き換えられる** ── その判断の根拠は
   *   `same-origin-grants.ts` の冒頭に書いてある。
   */
  const sameOriginGate = new SameOriginGate();

  /**
   * 🔴 **録音・画面録画**(#413)。段取りは `capture.ts` が持ち、ここは口を渡すだけ。
   *
   * ⚠ 取り込みは **`queued`**(断る側ではない)── 収録は**取り直せない**ので、
   *   整理(未参照 GC)と重なったら**待たせる**(Office の保存と同じ判断)。
   */
  const journalStore = new IdbJournalStore();
  const captureService = createCaptureService({
    dispatcher,
    attach: async (item) => {
      let out: Awaited<ReturnType<typeof attachOne>> = null;
      await withAssetGate.queued(async () => {
        // 🔴 収録の経路 ── 空き不足の字が「この収録は残っていません」になる
        out = await attachOne(dispatcher, attachDeps, item, undefined, undefined, true);
      });
      return out;
    },
    // 🔴 途中保存の控えは、ノート + 添付の書込が着地してから消す(#1985 項目 2)
    landed: async () => {
      await storeEffects?.settled();
    },
    onChange: (line, detail) => paintCaptureBar(root, line, detail),
    notify: showStatus,
    notifyOpen: (text, lid) => dispatcher.dispatch({ type: 'OP_NOTICE', message: text, open: lid }),
    /**
     * 🔴 **録っている間・預かっている間にタブを閉じる・読み直すと「離れますか」**(#1087)。
     *   収録の bytes はメモリ上にだけ在り、閉じると 250MB ごとの区切り以後が消える。
     *   ⚠ 途中保存の控えに全部書けている収録を編集中に預けている間は、メモリ上にだけ在るのではないので数えない(復元に出る)。
     *   ⚠ 判断は `capture.ts`、確認は `unload-guard.ts` ── ここは**繋ぐだけ**。
     *   ⚠ 保存領域への書込・可搬の未保存とは別の持ち主 ── `'capture'` の名前で数える。
     */
    onActive: (active) => unloadGuard.setWriting(active, 'capture'),
    // 🔴 別のタブ・窓が編集中のノートへは入れない(#1087。追記・PDF の引用と同じ 1 本)
    lock: editLockPort,
    // 🔴 1 分を超えた録音・録画を残さずにやめるときの確認(自前の確認の器 = 他の確認と同じ 1 本)
    confirm: (message, o) => ask(message, o),
    // 🔴 取り込めなかった録音・録画を、ファイルとして端末へ保存する(台帳 #1852 O1 / 依頼 239)
    saveFile: (name, blob) => downloadBlob(name, blob),
    // 🔴 画面録画にマイクも混ぜるか(#1985 項目 3。録り始めのたびに読む)
    micMix: () => appVoiceBoost.micMixEnabled(),
    /**
     * 🔴 **途中保存**(#1985 項目 2)── 1 秒ごとの断片を収録専用の IndexedDB へ足す。判断は `capture-journal-writer.ts`、
     *   ここは**繋ぐだけ**。⚠ 収録中は Web Locks で「いま録っている」を他のタブへ知らせる(起動時の復元が取り違えない)。
     */
    /**
     * 🔴 編集中に止めた収録は、控えに全部書けていればメモリに持たず、編集が終わってからここで読み戻す(#1985 項目 1 の継ぎ目)。
     *   断片の Blob をそのままつなぎ(写さない)、復元と同じ `withRecordedDuration` で長さを書く。
     */
    readJournal: async (rec, seg) => {
      const chunks = await journalStore.readSegment(rec, seg);
      if (chunks.length === 0) return null;
      const joined = new Blob(chunks.map((c) => c.blob), { type: chunks[0]!.blob.type });
      return withRecordedDuration(joined, chunks[chunks.length - 1]!.elapsedMs);
    },
    journal: (meta, onState) => {
      const release = holdRecordingLock(meta.id);
      return createJournalWriter(journalStore, { ...meta, cid }, {
        freeBytes: storageFreeBytes,
        onState: () => onState(),
        onClosed: release,
      });
    },
  });
  /**
   * 🔴 **前回途中で終わった録音・録画の復元**(#1985 項目 2)── 起動のとき 1 度調べ、あればシステムのメッセージへ 1 件残して、
   *   ステータスバーに静かな 1 行を出す(押すと「復元する / 捨てる」)。判断は `capture-recovery.ts` / `capture-journal.ts`。
   */
  const captureRecovery = createCaptureRecovery({
    store: journalStore,
    cid,
    liveIds: liveRecordingIds,
    service: captureService,
    post: (text) => appMessagePost.post({ kind: 'caution', source: 'capture-journal', text }),
    confirm: (message, o) => ask(message, o),
    notify: showStatus,
    onChange: (n) => {
      captureRecoveryCount = n;
      repaintStatus();
      paintOpen();
    },
    withDuration: withRecordedDuration,
    // 🔴 起動のたびに同じメッセージを積まない(組が変わったときだけ残す。保存先ごと)
    seen: {
      get: () => {
        try {
          return localStorage.getItem(`pkc3:capture-recovery-seen:${cid}`);
        } catch {
          return null;
        }
      },
      set: (sig) => {
        try {
          localStorage.setItem(`pkc3:capture-recovery-seen:${cid}`, sig);
        } catch {
          // 置けなくても、積む回数が増えるだけ
        }
      },
    },
  });
  void captureRecovery.scan();

  /**
   * 🔴 **録った音の前後を削る**(#683 段②a)。段取りは `capture-trim.ts` が持ち、
   * ここは口を渡すだけ(CLAUDE.md §2:この file はどの test からも実行されない)。
   *
   * ⚠ **重い所はワーカー**(`AudioClient`)── 12 時間の録音でも、メインは
   *   `Blob` を参照で渡すだけで bytes を 1 バイトも開かない。
   * ⚠ 取り込みは収録と同じ **`queued`**(切り出しも取り直しが利かない)。
   */
  const audioClient = new AudioClient();
  // 🔴 声の仕上げ(雑音を減らす・話し声とそれ以外に分ける・話者…)のワーカー。遅延起動・アイドルで畳む(`WorkerLease`)
  const voiceClient = new VoiceClient();
  // 🔴 歌声と楽器を分ける(ニューラルの音源分離。#674・#949)のワーカー。遅延起動・アイドルで畳む。重みは公開の配布元から取る
  const stemClient = new StemClient();
  // 🔴 取り込んだモデルは端末(IndexedDB)に残す ── 設定の「音源分離」で取り込み / 消す。次からは取りに行かない
  const stemInstaller = new StemModelInstaller({ store: new StemModelStore() });
  const stemIds = STEM_MODELS.map((m) => m.id);
  // 🔴 入っているモデルの読みは**設定の面を開いたとき**に遅らせる(起動では IDB を読まない)
  appStemModel.setLoader(() => stemInstaller.readInstalled(stemIds));
  /**
   * 🔴 **動画は別のワーカー**(#683 段②b-1)── 動画の長い仕事で音の切り出しを待たせない。
   * 元の `Blob` は窓で読む(250MB を開かない)。始まりが手前へ戻るなら、切る前に確認する。
   */
  const videoClient = new VideoClient();
  // 🔴 切り出し・取り出し・文字起こし・仕上げは 1 本ずつ(どれが走っていても他を断る。両方向)
  const captureJobGate = createCaptureJobGate();
  const captureTrimmer = createCaptureTrimmer({
    gate: captureJobGate,
    dispatcher,
    readBlob: (assetKey) => blobs.get(cid, assetKey),
    trim: (blob, startMs, endMs) => audioClient.trim(blob, startMs, endMs),
    scanVideo: (blob, startMs, endMs) => videoClient.scan(blob, startMs, endMs),
    cutVideo: (blob, scan, startMs, endMs, mode) => videoClient.cut(blob, scan, startMs, endMs, mode),
    confirm: (message, opts) => ask(message, opts),
    // 🔴 切り出した物は元の録音と同じフォルダに作る(台帳 #1852 O1 / 依頼 355 A。下の取り出しと同じ引き方)
    parentOf: (lid) => {
      const st = dispatcher.getState();
      return resolveCanonicalParents(st.entryMetas, st.relations).get(lid) ?? null;
    },
    attach: async (item, place) => {
      let out: Awaited<ReturnType<typeof attachOne>> = null;
      await withAssetGate.queued(async () => {
        out = await attachOne(dispatcher, attachDeps, item, undefined, place);
      });
      return out;
    },
    // 🔴 範囲に入る文字起こしの行を切り出した録音へ移す(#1232)── 読むだけ
    readBody: async (lid) => (await client.request({ op: 'getBodies', cid, lids: [lid] }))[0]?.body ?? null,
    notify: showStatus,
  });

  /**
   * 🔴 **動画から音だけ / 絵だけを取り出す**(#952 A1)。段取りは `capture-extract.ts` が持ち、ここは口を渡すだけ
   * (CLAUDE.md §2:この file はどの test からも実行されない)。⚠ 重い所は上の 2 つのワーカー(切り出しと同じ)。
   * 🔴 置き場は元の添付と同じフォルダ(`imageDrawer` と同じ引き方)。
   */
  const captureExtractor = createCaptureExtractor({
    gate: captureJobGate,
    dispatcher,
    readBlob: (assetKey) => blobs.get(cid, assetKey),
    extractAudio: (blob) => audioClient.extract(blob),
    extractPicture: (blob) => videoClient.pictureOnly(blob),
    parentOf: (lid) => {
      const st = dispatcher.getState();
      return resolveCanonicalParents(st.entryMetas, st.relations).get(lid) ?? null;
    },
    attach: async (item, place) => {
      let out: Awaited<ReturnType<typeof attachOne>> = null;
      await withAssetGate.queued(async () => {
        out = await attachOne(dispatcher, attachDeps, item, undefined, place);
      });
      return out;
    },
    notify: showStatus,
  });

  /**
   * 🔴 **録ったものを仕上げる**(#952 A2・A4・A5・B1・B4・B5・B6、#674)。段取りは `capture-process.ts`、道具の実体は
   * `capture-tools.ts`。ここは口を渡すだけ(CLAUDE.md §2)。⚠ 重い所は動画 / 音のワーカー(`WorkerLease`)。
   */
  const captureProcessor = createWiredCaptureProcessor({
    gate: captureJobGate,
    // 🔴 別のタブ・窓が編集中のノートへは足さない(#1087)/ 仕上げている間にタブを閉じる前に確認する(文字起こしと同じ)
    lock: editLockPort,
    setWriting: (active, key) => unloadGuard.setWriting(active, key),
    dispatcher,
    readBlob: (assetKey) => blobs.get(cid, assetKey),
    readBody: async (lid) => ((await client.request({ op: 'getBody', cid, lid })) as string | null) ?? null,
    tools: createCaptureTools({
      foldStill: (blob) => videoClient.foldStill(blob),
      scenes: (blob) => videoClient.scenes(blob),
      contactSheet: (blob, lines, title) => videoClient.contactSheet(blob, lines, title),
      decode16k: (blob) => decodeToMono16k(blob),
      decode48k: (blob) => decodeToMono(blob, VOICE_RATE),
      voice: (job) => voiceClient.run(job),
      decodeStereo44k: (blob) => decodeToStereo(blob, STEM_RATE),
      obtainStemModel: async (model, onProgress) => {
        const r = await stemInstaller.obtain(model, onProgress);
        if (!r.ok || r.fromStore) return r;
        // 🔴 保存は分離が成功したあと(`save`)。保存した回は、設定の「音源分離」の控えへ写す(写さないと、入っているのに「取り込む」が出る)
        return {
          ...r,
          save: async () => {
            const note = await r.save();
            void stemInstaller.readInstalled(stemIds).then((v) => appStemModel.setInstalled(v));
            return note;
          },
        };
      },
      isStemModelStored: (model) => stemInstaller.isStored(model.id),
      confirmStemFetch: (message) => ask(message, { okLabel: '取得する', cancelLabel: 'やめる' }),
      discardStemModel: async (model) => {
        await stemInstaller.discard(model.id);
        void stemInstaller.readInstalled(stemIds).then((v) => appStemModel.setInstalled(v));
      },
      probeStems: () => stemClient.probe(),
      stems: (req, onProgress, registerCancel) => stemClient.run(req, onProgress, registerCancel),
      jobs,
      cancelStemFetch: () => stemInstaller.cancel(),
      now: () => new Date(),
      ask: (opts) => promptInApp(root, opts),
      fixSpeakers: (lid, renames, at) => dispatcher.dispatch({ type: 'FIX_SPEAKERS', lid, renames, at }),
    }),
    parentOf: (lid) => {
      const st = dispatcher.getState();
      return resolveCanonicalParents(st.entryMetas, st.relations).get(lid) ?? null;
    },
    attach: async (item, place) => {
      let out: Awaited<ReturnType<typeof attachOne>> = null;
      await withAssetGate.queued(async () => {
        out = await attachOne(dispatcher, attachDeps, item, undefined, place);
      });
      return out;
    },
    notify: showStatus,
  });

  /**
   * 🔴 **画像に描き込む**(#683 段③。裁定は #1163)。段取りは `image-draw.ts`、窓は
   * `image-draw-window.ts`。ここは口を渡すだけ(CLAUDE.md §2:この file はどの test からも
   * 実行されない)。⚠ 取り込みは録音の切り出しと同じ `attachOne` の 1 本(門の中で待つ側)。
   */
  /**
   * 🔴 **手書きの退避先: 左の列の「手書き」タブ**(#1448)。別ウィンドウが塞がれたときだけ使う(段取りは `image-draw.ts`)。
   * ⚠ 探し方の切替は `services.setBrowse`(唯一の口)を通す。
   */
  const drawPane = createDrawPane({
    root: browse.drawPaneRoot(),
    setTab: (visible) => browse.setDrawTab(visible),
    current: () => browseMode,
    select: (mode) => services.setBrowse?.(mode),
  });
  const imageDrawer = createImageDrawer({
    dispatcher,
    // 🔴 タブでも描きかけの線が在る間は「離れますか」(窓と同じ持ち主の名前の作法)
    openPane: (args) =>
      openImageDrawInPane(drawPane, {
        ...args,
        onDirty: (dirty) => unloadGuard.setWriting(dirty, `image-draw:${args.windowName}`),
      }),
    // 🔴 白紙の台(#1448)── 白い PNG を 1 枚焼く。⚠ 焼いたあとの canvas は寸法を 0 にして手放す(即破棄)
    blank: () =>
      new Promise<Blob>((resolve, reject) => {
        const c = document.createElement('canvas');
        c.width = BLANK_DRAWING_SIDE.width;
        c.height = BLANK_DRAWING_SIDE.height;
        const g = c.getContext('2d');
        if (g === null) {
          reject(new Error('描く台を作れませんでした'));
          return;
        }
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, c.width, c.height);
        c.toBlob((b) => {
          c.width = 0;
          c.height = 0;
          if (b === null) reject(new Error('画像にできませんでした'));
          else resolve(b);
        }, 'image/png');
      }),
    readBlob: (assetKey) => blobs.get(cid, assetKey),
    // 🔴 置き場は PDF の保存(`save-edited`)と同じ:元の添付と同じフォルダ
    parentOf: (lid) => {
      const st = dispatcher.getState();
      return resolveCanonicalParents(st.entryMetas, st.relations).get(lid) ?? null;
    },
    attach: async (item, place) => {
      let out: Awaited<ReturnType<typeof attachOne>> = null;
      await withAssetGate.queued(async () => {
        out = await attachOne(dispatcher, attachDeps, item, undefined, place);
      });
      return out;
    },
    // 🔴 描きかけの線が在る間は、主ウィンドウを閉じる・読み直すときに「離れますか」(#1087)。
    //   ⚠ 窓ごとに持ち主の名前を分ける(1 枚を保存して閉じても、別の窓の描きかけの確認を消さない)。
    openWindow: (args) =>
      openImageDrawWindow({
        ...args,
        onDirty: (dirty) => unloadGuard.setWriting(dirty, `image-draw:${args.windowName}`),
      }),
    // 🔴 保存した画像が保存側に断られたら「保存しました」を札から取り下げる(#2319)
    notify: (text, openLid) =>
      noticeUnlessRefused(dispatcher, [openLid], text, () => dispatcher.dispatch({ type: 'OP_NOTICE', message: text, open: openLid })),
  });

  /**
   * 🔴 **音声認識(録った音を文字にする)**(#772 段②。裁定 2026-10-01 = 端末の中だけ)。
   * 段取りは `capture-transcribe.ts` が持ち、ここは口を渡すだけ(CLAUDE.md §2:この file は
   * どの test からも実行されない)。
   *
   * ⚠ **部品は押した人にだけ取らせる** ── 取り込みは設定の面の「音声認識」から
   *   (`asrInstaller`)。取った後は端末の保管(IDB の Blob)へ置き、2 回目からは取らない。
   * ⚠ **重い所はワーカー**(`AsrClient`)── 使い捨て(遅延起動 / アイドルで kill)。
   *   ここで作るのは**取っ手だけ**で、worker も部品の読み込みも、最初に押されるまで起きない。
   */
  const asrStore = new AsrPackStore();
  const asrInstaller = new AsrPackInstaller({ store: asrStore, base: ASR_PACK_BASE });
  const asrClient = new AsrClient();
  // 🔴 配布元の目録を引く口(設定の「音声認識」を開いたとき 1 度だけ使う ── 配布元に無い部品は理由つきで選べなくする。#1446 ③)
  appAsrPack.setAvailabilityProbe(async () => {
    try {
      return asrPackFacts(await fetchAsrManifest(ASR_PACK_BASE, (url, init) => fetch(url, init)));
    } catch {
      return null; // 引けない(未配布・オフライン)は「分からない」── 選べない扱いにしない
    }
  });
  const captureTranscriber = createCaptureTranscriber({
    gate: captureJobGate,
    dispatcher,
    readBlob: (assetKey) => blobs.get(cid, assetKey),
    decode: (blob) => decodeToMono16k(blob),
    ready: asrReadyFrom(asrStore),
    transcribe: (job) => asrClient.transcribe(job),
    notify: showStatus,
    // 🔴 文字にしている間にタブを閉じる・読み直すと「離れますか」(結果はまだどこにも書かれていない)
    onActive: (active) => unloadGuard.setWriting(active, 'transcribe'),
    // 🔴 別のタブ・窓が編集中のノートへは足さない(#1087)
    lock: editLockPort,
  });
  const finishAsrPack = (result: Parameters<typeof applyAsrResult>[1]): void =>
    applyAsrResult(appAsrPack, result, { notify: showStatus });

  /**
   * 🔴 **預かっている書込(タイマーの記録・文字起こし・写真)があるうちは、タブを閉じる前に確認する**(#1087)。
   *   預かりはタブの中の物で、閉じると黙って消える ── 録音中と同じ「離れますか」に数える。
   */
  onHeldChange((n) => unloadGuard.setWriting(n > 0, 'held-append'));
  /**
   * 🔴 **タイマー**(#279)。段取りは `timer.ts` が持ち、ここは口を渡すだけ。
   * ⚠ 帯は**走っている間だけ**描き直される(`timer.ts` が刻みを張り外しする)──
   *   ここで `setInterval` を張らない(常駐を作らない ── 不可侵指示 2026-08-03)。
   */
  const timerService = createTimerService({
    dispatcher,
    onChange: (runs) => paintTimerBar(root, runs, Date.now()),
    notify: showStatus,
    // 🔴 計っている間にタブを閉じる・読み直すと「離れますか」(計測はメモリ上にだけ在る。録音・預かりと同じ数え方)
    onActive: (active) => unloadGuard.setWriting(active, 'timer'),
    // 🔴 計っている途中の時刻を端末に控え、開き直したら続けて計る(台帳 #1852 O1 / 依頼 240)
    store: appTimerRuns,
    // 🔴 前に閉じられたタブの計測は、止めたことにして本文に入れるか聞く(依頼 75-1)
    askOrphan: async (message) =>
      (await confirmInApp(root, message, { okLabel: '止めたことにして本文に入れる', cancelLabel: '入れない' })) === 'ok',
  });
  // ノートの一覧が読めてから続ける(消えたノートを見分けるため)
  void whenPhaseReady(dispatcher, () => undefined).then(() => {
    timerService.resume();
    void timerService.resumeOrphans();
  });
  // 🔴 閉じる(または読み直す)印 ── 開き直した同じタブは、続きを計り始めるときに打ち消す
  window.addEventListener('pagehide', () => appTimerRuns.leave());
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) appTimerRuns.beat(true);
  });

  /**
   * 🔴 **アラート**(#280)。段取りは `alarm.ts` が持ち、ここは口を渡すだけ。
   *
   * ⚠ **設定が入のときだけ、起動時に予定を数える** ── 予定の札は
   *   「予定」の面を開いた user にしか集まらない(`app-state.ts` の方針)。
   *   その全走査を、知らせを使わない user に負わせない。
   * ⚠ 見張り自体は常に張る(刻みの中で設定を毎回引く)── 設定を入にした
   *   その場から効かせるため。数えるのは `REFRESH_TASK_SCAN` の側である。
   */
  const alarmChime = createChime();
  /** 帯を描く(本体の鳴った一覧も、ほかのウィンドウから届いた一覧も同じ口 ── 帯の描き方を 2 つ持たない)。 */
  const showAlarmBar = (due: readonly AlarmDue[]): void => {
    paintAlarmBar(root, due);
    // 🔔 見えていないタブでは、題名でも知らせる(開いたら外す ── 下の visibilitychange)
    alarmBell = due.length > 0 && document.visibilityState === 'hidden';
    paintTitle();
  };
  // ⚠ 下の `alarmService` が先に建つので箱だけ先に置く(建った後で埋める。`start()` より前に埋まる)
  let alarmBarSync: AlarmBarSync | null = null;
  const alarmService = createAlarmService({
    dispatcher,
    onChange: (due) => {
      showAlarmBar(due);
      // 🔴 帯は全部のウィンドウに出す(音は本体だけ ── #1163 の依頼 347)
      alarmBarSync?.publish(due);
    },
    chime: alarmChime,
    enabled: () => appAlarmEnabled.enabled(),
    /**
     * 🔴 **鳴らすのは書き込みの本体(holder)のタブだけ**(#1087)。開いているタブの数だけ同じ予定が鳴るのを防ぐ。
     * ⚠ 値は**読むたびに引く**(`writerHolder` は昇格で真になる)── 本体が閉じたら、残ったタブが引き継ぐ。
     */
    isRinger: () => writerHolder,
    // 🔴 眠っていた間の予定は鳴らさず、見逃した予定として 1 件積む(設定が切なら積まない ── 次に開いたときの知らせと同じ)
    post: (text) => {
      if (text === ALARM_SCAN_FAILED_TEXT || appScheduleNotify.missedOn()) {
        appMessagePost.post({ kind: 'result', source: 'schedule', text });
      }
    },
  });
  alarmBarSync = createAlarmBarSync({
    channel:
      typeof BroadcastChannel === 'function'
        ? new BroadcastChannel(portable ? `${ALARM_BAR_CHANNEL}:${portable.bundle.id}` : ALARM_BAR_CHANNEL)
        : null,
    id: makeViewWindowToken(),
    isRinger: () => writerHolder,
    ringing: () => alarmService.ringing(),
    dismiss: (key) => alarmService.dismiss(key),
    dismissAll: () => alarmService.dismissAll(),
    paint: showAlarmBar,
  });
  alarmService.start();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && alarmBell) {
      alarmBell = false;
      paintTitle();
    }
  });
  if (appAlarmEnabled.enabled()) dispatcher.dispatch({ type: 'REFRESH_TASK_SCAN' });
  /**
   * 🔴 **次に開いたとき、見逃した予定を 1 行で言う**(#855 20-C)。段取りは `missed-schedule.ts`。
   * ⚠ 時刻は**このコレクション・この端末**に持つ(ノートには入れない)。閉じる合図(`pagehide` /
   *   `hidden`)でも進める ── 刻みだけだと、閉じる直前の最大 15 秒に始まった予定を見逃しに数える。
   */
  const missedWatch = startMissedWatch({
    dispatcher,
    store: appScheduleNotify,
    cid,
    paint: (n) => paintMissedLine(root, n),
    post: (text) => appMessagePost.post({ kind: 'result', source: 'schedule', text }),
    // 🔴 役は本体のタブだけ(開いているタブの数だけ同じ知らせが出ない)
    isRinger: () => writerHolder,
  });
  // ⚠ 記録がある(= 予定表を使ったことがある)コレクションだけ進める。無いのに書くと「使っていない」が崩れる
  const stampOpenNow = (): void => {
    if (appScheduleNotify.lastOpen(cid) !== null) appScheduleNotify.stampOpen(cid, Date.now());
  };
  window.addEventListener('pagehide', stampOpenNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') stampOpenNow();
  });
  void missedWatch;

  /**
   * 🔴 **タイルを起動する ── 配線は 1 か所**(#884 段②)。
   *
   * ⚠ `openTile`(ふだんの起動)と `openTileAs`(その 1 回だけ違う開き方)は、
   *   **同じ配線**(`readBlob` / `open` / `createUrl` / … 全部)を必要とする。
   *   2 か所に書き写すと、片方だけ直した日に同じ穴が 2 つになる
   *   (CLAUDE.md §7「片側を直したら、対称の反対側を必ず疑う」)。
   * @param openTargetOverride **その 1 回だけ**の出し先(#884 段②)。
   *   渡さなければ `currentAppOpenTarget()`(= 設定どおり)。
   */
  /**
   * 🔴 **拡張の口を組む ── 入口 2 つ(詳細 / 一覧のタイル)で同じ物**(L2)。
   * ⚠ 判断と配線は `launch-ext.ts` に在る(この file はどの test からも実行されない)。
   */
  const buildExtDeps = (o: {
    confirm: (title: string) => Promise<boolean>;
    afterGrant?: () => void;
  }): ReturnType<typeof buildLaunchExt> =>
    buildLaunchExt({
      grants: appExtensionGrants,
      links: appExtLinks,
      metas: () => dispatcher.getState().entryMetas.values(),
      onWrite: (ops, handedOff) => applyExtWrite(ops, handedOff),
      nonce: () => crypto.randomUUID(),
      confirm: o.confirm,
      ...(o.afterGrant === undefined ? {} : { afterGrant: o.afterGrant }),
    });

  const launchLauncherTile = (lid: string, openTargetOverride?: AppOpenTarget): void => {
    const tile = dispatcher.getState().launcherTiles?.find((t) => t.lid === lid);
    if (!tile) return;
    /**
     * 🔴 **タイルは許可を「使う」だけ。「与える」ことはしない**(#301。user 裁定 2026-08-21)。
     *
     * user 裁定は「アプリ登録済みのものは永続化(= 次から聞かれない)」であって、
     * 「タイルから許可を出せるようにする」ではない。⚠ **その差は大きい** ──
     * タイルは一覧から 1 クリックで押せる場所なので、ここを許可の入口にすると
     * 「押しただけで全ノートを渡すか聞かれる」形になる(`detail.ts` が
     * **対象の素性が見えている画面からだけ**入れる、と決めた理由)。
     * 🔑 だから: **与えるのは添付の画面で 1 回だけ。以後はタイルがそれを使う。**
     * ⚠ 許可が無ければ**今までどおり囲いの中**で開く(黙って素のままにはしない)。
     */
    const granted =
      tile.kind === 'app' &&
      sameOriginGate.allows({ lid, assetKey: tile.assetKey, registered: true });
    launchTile(
      tile,
      {
        readBlob: (assetKey) => blobs.get(cid, assetKey),
        open: (url, features) => window.open(url, '_blank', features),
        // 🔴 どこに出すか(#884 段①)── **同期に読む**(gesture の中で使う)
        openTarget: currentAppOpenTarget,
        createUrl: (blob) => URL.createObjectURL(blob),
        revokeUrl: (url) => URL.revokeObjectURL(url),
        whenClosed: waitForWindowClose,
        // 🔑 このアプリが前回保存した中身(P8 段⑭)。**PKC3 と外殻は同じ origin**
        //    なので、ここで読んだものがそのまま外殻の localStorage の中身になる
        readSeed: readAppStorage,
        baseUrl: document.baseURI,
        fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
        // #148 組み込みタイル ── 文書なしで開く = Start Center(#174 の一言込み)
        openOffice: openOfficeTile,
        // 🔴 **自分のパソコンで動かす**(#532 段 B)── 配線は 1 つ(下も同じ物を渡す)
        downloadSelfhost: runSelfhostDownload,
        // 🔴 **組み込みタイルは別窓で開く**(#300 段③)。⚠ 判断と文言は
        //    `view-window.ts` に在る ── この file はどの test からも実行されない
        //    ので、配線だけ置く。⚠ 窓が塞がれたときの退避は `openInPane`(段⑤)。
        //    そちらは `open-view.ts` を通す(開いた後の後始末を落とさない)
        // ⚠ 2 ペインに**予定表が加わった**(#673 段②、user 裁定 2026-09-04)──
        //    何が来るかは `tiles.ts` の組み込みタイルが決める(`isViewMode(kind)`)。
        //    予定表の退避先は**左の列の「予定」タブ**(`openViewHere`)なので、
        //    タブを開く口(`services.setBrowse`)を渡す
        openView: (view, target) =>
          void openViewTile(dispatcher, cid, view, (m) => services.setBrowse?.(m), focusSearch, undefined, target),
        openManual: () => void openManualTile(dispatcher, markdown, showStatus),
        // ⚠ **聞かない。憶えているものを確かめるだけ**(上の granted と同じ判定を
        //    通す ── ここで別の式を書くと、片方だけ直した日に食い違う)
        confirmSameOrigin: async () => granted,
        // 🔴 **憶えた許可は、一覧のタイルから開いても効く**(L2)。⚠ 聞かない ──
        //    許可を新しく出す入口は添付の詳細だけ(`confirm` は常に断る)
        ext: buildExtDeps({ confirm: async () => false }),
      },
      {
        sameOrigin: granted,
        // 🔑 **その 1 回だけ**(#884 段②)── 渡っていなければ `undefined` のまま
        //    (`launchTile` 側が `currentAppOpenTarget()` を使う)
        ...(openTargetOverride === undefined ? {} : { openTarget: openTargetOverride }),
      },
    );
    // ⚠ 押した対象を**選択状態にもする**(P8 段⑭)── 起動しただけだと右の列が
    //    空文のままで、いま何を触ったのかが画面に残らない。「押す = 起動」の
    //    意味は変えず、選択は同時に立つ副作用として入れる。
    // ⚠ 組み込みタイル(#148)は entry を持たないので立てない(tileSelectsEntry)
    if (tileSelectsEntry(tile)) dispatcher.dispatch({ type: 'SELECT_ENTRY', lid });
  };

  /**
   * 🔴 **章の別ウィンドウ(読むだけ)**(#1044 段4。設計 doc §10)。
   *
   * 🔑 アプリをもう 1 つ起動しない ── こちらが空の窓を掴んで中身を組む。描画は本文の面と
   *   **同じ口**(`markdown`)、添付は**同じ貸し手**(`assetLender`)を使う。
   * ⚠ 窓の中で押された口は、本体で押したときと**同じ受け手**で走らせる
   *   (`runChapterWindowAction`)── `services` / `root` はここより後で決まるが、呼ばれるのは
   *   押されたとき(組み上がった後)なので、閉じ込めて読めばよい。
   */
  const chapterWindows = new ChapterWindows({
    getState: () => dispatcher.getState(),
    getBody: async (lid) => {
      // 🔴 **書込の列を待ってから読む** ── `getBody` は列の外なので、並んでいる書込を
      //    追い越すと古い本文を出す(書き出しの `settle` と同じ理由 ── 2026-08-17 実測)
      await storeEffects?.settled();
      return (await client.request({ op: 'getBody', cid, lid })) ?? null;
    },
    render: (text, opts) => markdown.render(text, opts),
    allowExternalImages: (lid) => appExternalImages.allows(lid),
    lend: (key) => assetLender.lend(key),
    getBlob: (key) => assetLender.getBlob(key),
    // 🔴 本文の音・動画を、章の窓でも読む面と同じ再生ボタンにする(#1163 依頼 291)
    listMimes: () => assetLender.listMimes(),
    runAction: (el) => {
      if (!runChapterWindowAction(dispatcher, el, services, root)) return;
      // 🔑 よそへ移る口は、移った先(このウィンドウ)を手前へ出す
      if ((el.getAttribute('data-pkc-action') ?? '').startsWith('navigate-')) {
        try {
          window.focus();
        } catch {
          // 前へ出せない環境が在る ── 移る動き自体は済んでいる
        }
      }
    },
    fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
  });
  dispatcher.onState((state) => chapterWindows.onState(state));
  window.addEventListener('pagehide', (ev) => {
    // ⚠ **bfcache へ入るだけ(`persisted`)なら戻ってくる** ── そのときは窓に
    //    「もう新しくならない」と言わない(`window-close.ts` が踏んだ `pagehide` の罠)
    if (!ev.persisted) chapterWindows.orphanAll();
  });

  /**
   * 🔴 **保存していない編集の控えの置き場**(#1376)。⚠ `forgetLocal`(中身を消してまっさらにする / 建て直し)が
   * 消せるよう、ここで 1 つ作る ── 新しい入れ物は別の cid なので、残すと古い本文が端末に残り続ける。
   */
  const draftStore = new IdbDraftStore();

  /** 🔴 紙に出す用意の控え(#1163 依頼 232 / 234)。`printRun` は刷りの回(用意が遅れて終わったかの見分け)。 */
  let printRun = 0;
  let printRestore: (() => void) | null = null;
  /**
   * 🔴 **刷る直前の用意と、章の埋め込みの読み込み待ち**(#1087)── PDF と画像(#2132)が同じ 2 つを通る(用意を 2 本にしない)。
   */
  // 🔴 画面の外の図は見えるまで描かれない ── 刷る前に本文の図を描き切る(#1087)
  //    ⚠ 本文が state に届いた直後は、図の器がまだ DOM に無いことがある(実測: 押してすぐだと器 0 個で刷った)
  //    ── 1 コマずつ 3 回、器を引き直して描く
  // 🔴 章の埋め込みが読み込み中のあいだは刷らない(#1087)。印は `SectionEmbeds` が器に立てる
  //    `data-pkc-section-key`(`w` で始まる = 読み込み中。抜粋が届いた後の描き待ちも含む)と、
  //    添付から読む囲みの `data-pkc-fence-asset-pending`(判定は `bodyEmbedsLoading` の 1 つ)
  const printEmbedsLoading = (): boolean => bodyEmbedsLoading(document, BODY_HOST_SELECTOR, SECTION_LOADING_SELECTOR);
  const printPrepare = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      await new Promise<void>((r) =>
        typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 16),
      );
      const body = document.querySelector('[data-pkc-field="detail-body"]');
      if (body === null) continue;
      if (printRestore === null) {
        // 🔴 刷る間だけ、折りたたみを開き(#1163 依頼 234)、図を明るい配色で描く(依頼 232 / 349)。
        //    ⚠ 上限時間を超えて終わった回は、終わった瞬間に自分で戻す(`printRun` が進んでいる)
        const run = printRun;
        const restore = await preparePrintBody(body, () => run === printRun);
        // ⚠ 終わるのが遅れて刷りが済んだ後なら、もう戻してある(`restore` を持ち越さない ── 次の刷りの用意が飛ぶ)
        printRestore = run === printRun ? restore : null;
      } else {
        await hydrateAllNow(body);
      }
    }
  };
  /** 🔴 印刷イメージを画像にする(#2132)── 配線だけ。判断は `exportNoteImage`。 */
  const runNoteImage = (lid: string, mode: NoteImageMode): Promise<boolean> =>
    exportNoteImage(
      {
        getState: () => dispatcher.getState(),
        dispatch: (a) => dispatcher.dispatch(a),
        onState: (cb) => dispatcher.onState(cb),
        notify: (message, kind) => showStatus(message, kind === undefined ? undefined : { kind }),
        embedsLoading: printEmbedsLoading,
        prepare: printPrepare,
        capture: async (progress) => {
          printRun += 1;
          try {
            const body = document.querySelector<HTMLElement>('[data-pkc-field="detail-body"]');
            if (body === null) return null;
            const st = dispatcher.getState();
            const eff = effectiveLayoutFor(st.openBody?.lid === lid ? st.openBody.body : null, document);
            return await captureNoteImages(body, {
              geometry: noteImageGeometry(eff.pageFormat, eff.sheetMargin),
              fontFamily: fontSpec(eff.font).ui,
              onProgress: progress,
            });
          } finally {
            // 🔴 描き終えたら、描くために開けた折りたたみと明るくした図を戻す(PDF と同じ後片づけ)
            printRestore?.();
            printRestore = null;
          }
        },
        join: (cap) => joinPagePngs(cap),
        copy: (blob) => copyPngToClipboard(blob),
        download: downloadBlob,
        pickPages: (pages, joinable) => pickNoteImagePagesInApp(document.querySelector<HTMLElement>('[data-pkc-slot="root"]') ?? document.body, pages, joinable),
        titleOf: (id) => dispatcher.getState().entryMetas.get(id)?.title ?? '',
      },
      lid,
      mode,
    );
  /** 🔴 同期の設定の引き継ぎの口(#2146 段 1)。 */
  const syncTransferDeps = (): SyncTransferDeps => ({
    crypto: webE2ECrypto(),
    remoteSetup: () => syncFolder.remoteSetupForTransfer(),
    adopt: (p) => syncFolder.adoptRemoteSetup(p),
    ensureEnabled: async () => appSyncEnabled.enabled() || (await services.setSyncEnabled?.(true)) === true,
    copy: (text, done) => services.copyText?.(text, done),
    deliver: (name, blob) => shareOrDownload(name, blob, { title: 'PKC3 の同期の設定' }),
    canShare: (file) => canShareFile(file),
    say: (text) => appMessagePost.post({ kind: 'result', source: 'sync', text, fixedHead: fixedHeadForLabels(text, SYNC_MESSAGE_LABELS) }),
    fail: (text) => appMessagePost.post({ kind: 'problem', source: 'sync', text, fixedHead: fixedHeadForLabels(text, SYNC_MESSAGE_LABELS) }),
  });
  const services: BinderServices = {
    // 🔴 パソコンのフォルダ(#215)── 描画に渡したものと**同じ 1 つ**
    localFolder,
    // 🔴 フォルダとの同期(#1455 の後半)── 同じく描画に渡したものと**同じ 1 つ**
    folderSync,
    /** 🔴 章を読むだけの別のウィンドウで(#1044 段4)── 窓は**同期で**掴む。 */
    openChapterWindow: (lid, line) => void chapterWindows.open(lid, line),
    // 🔴 添付のファイルの差し替え(#1163 依頼 212)。確かめ(依頼 211・293)も、書く道も Office の保存と同じ
    replaceAttachmentFile: (lid, file) => {
      void (async () => {
        const st = dispatcher.getState();
        if (st.phase !== 'ready') {
          dispatcher.dispatch({ type: 'OP_FAILED', error: `${phaseBlockReason(st.phase)}差し替えてください` });
          return;
        }
        if (st.entryMetas.get(lid)?.archetype !== 'attachment') return;
        const probe = await client.request({ op: 'assetShareProbe', cid, targetLid: lid }).catch(() => null);
        if (probe !== null && probe.sharers > 0) {
          const answer = await confirmInApp(root, sharedReplaceQuestion(st.entryMetas.get(lid)?.title ?? file.name, probe.sharers, probe.links, false), {
            okLabel: 'ファイルを差し替える',
            cancelLabel: 'やめる',
          });
          if (answer !== 'ok') return;
        }
        const done = await replaceAttachmentBlob(lid, file.name, file, new Date().toISOString());
        if (done) showStatus(`ファイルを差し替えました: 「${file.name}」`);
        else dispatcher.dispatch({ type: 'OP_FAILED', error: `ファイルを差し替えられませんでした: 「${file.name}」` });
      })();
    },
    attachFiles: (files, why, at, intoLid) =>
      void withAssetGate(() => attachFiles(dispatcher, attachDeps, files, why, at, intoLid)),
    // 🔴 録音・画面録画(#413)── 押す口は左の列の「添付」の隣に在る
    startCapture: (kind) => void captureService.start(kind),
    stopCapture: () => captureService.stop(),
    discardCapture: () => void captureService.discard(),
    openCaptureRecovery: () => void captureRecovery.open(),
    trimCapture: (lid, startMs, endMs) => void captureTrimmer.run(lid, startMs, endMs),
    // 🔴 録った音を文字にする(#772 段②)── 押す口は「音/動画」の行に在る
    transcribeCapture: (lid) => void captureTranscriber.run(lid),
    // 🔴 動画から音だけ / 絵だけを取り出す(#952 A1)── 押す口は動画の行に在る
    extractCapture: (lid, part) => void captureExtractor.run(lid, part),
    // 🔴 録ったものを仕上げる(#952)── 押す口は「音/動画」の行に在る
    processCapture: (lid, tool) => {
      const spec = processToolOf(tool);
      if (spec !== undefined) void captureProcessor.run(lid, spec.id);
    },
    // 🔴 音声認識の部品を入れる / やめる / 消す(#772 段②)── 判断も文言も実体が持つ
    installAsrPart: (id) => {
      const part = asrPartOf(id);
      if (part === undefined) return;
      void asrInstaller
        .install(part.id, (text) => appAsrPack.setProgress(text))
        .then(finishAsrPack);
    },
    cancelAsrInstall: () => asrInstaller.cancel(),
    // 🔴 音源分離のモデルを取り込む / やめる / 消す(#674 / #949)── 判断も文言も実体が持つ
    installStemModel: (id) => {
      void stemInstaller
        .install(id, (text) => appStemModel.setProgress(text))
        .then((r) => applyStemResult(appStemModel, r, { notify: showStatus }));
    },
    cancelStemInstall: () => stemInstaller.cancel(),
    removeStemModel: (id) => {
      void stemInstaller.remove(id).then((r) => applyStemResult(appStemModel, r, { notify: showStatus }));
    },
    removeAsrPart: (id) => {
      const part = asrPartOf(id);
      if (part === undefined) return;
      void asrInstaller.remove(part.id).then(finishAsrPack);
    },
    // 🔴 タイマー(#279)── 押す口は左の列の「画面」の隣に在る
    startTimer: () => timerService.start(),
    stopTimer: (lid) => timerService.stop(lid),
    discardTimer: (lid) => timerService.discard(lid),
    // 🔴 アラート(#280)── 鳴った知らせを片付ける
    dismissAlarm: (key) => alarmBarSync?.dismiss(key),
    /**
     * 🔴 **狭い画面の断り書きを出すか**(#687 E-1)── 帯の OK で切れた user の戻し道。
     * ⚠ 塗り直しは `installTooNarrow` が store を購読して受ける(ここで帯を触らない)。
     */
    setTooNarrowEnabled: (on) => appTooNarrowOk.setEnabled(on),
    /**
     * 🔴 **入にしたその場から効かせる**(#280)── 入にした user が
     *   「読み込み直すまで鳴らない」に気づく手段は無い。
     * ⚠ 切にしたら**鳴っている知らせも畳む** ── 切ったのに残っていると、
     *   「切れていない」と読まれる。
     */
    /**
     * 🔴 **その場で繋ぎ替える**(#772 段① B)── 保存しただけでは、
     *   いま開いているノートの再生機は素のままである(設定が嘘になる)。
     * ⚠ **切ったら出口へ繋ぎ直す**のも `refresh` の仕事 ── 外したままだと**無音**になる。
     */
    setVoiceBoost: (on) => {
      appVoiceBoost.setEnabled(on);
      appVoiceBoostRouter.refresh();
    },
    setVoiceLevel: (on) => {
      appVoiceBoost.setLevelEnabled(on);
      appVoiceBoostRouter.refresh();
    },
    setCaptureMicMix: (on) => appVoiceBoost.setMicMixEnabled(on),
    setVoiceCrossfeed: (on) => {
      appVoiceBoost.setCrossfeedEnabled(on);
      appVoiceBoostRouter.refresh();
    },
    setSyncEnabled: async (on) => {
      if (!on) {
        // 🔴 切の間の削除は相手へ伝わらない(削除の記録を残さない)── 先に言って確認する。やめたら入のまま(チェックを戻す)
        const ok = await ask(syncOffConfirm(appSyncAiEnabled.enabled()), { okLabel: 'オフにする', cancelLabel: 'やめる' });
        if (!ok) return true;
      }
      appSyncEnabled.setEnabled(on);
      void configureSync().catch(() => undefined);
      // 🔴 選択同期の写し(#2066 段 5-B)── 切なら worker に聞かずに消す。入なら読み直す
      void syncScope.refresh();
      // 🔴 同期フォルダも入 / 切に合わせる(切の間は回らない。handle は憶えたまま)
      void syncFolder.onEnabledChanged();
      showStatus(on ? SYNC_ON_NOTICE : '端末間の同期をオフにしました');
      if (!on) {
        // 🔴 切にするときに、同期の記録も消せる(残すと、次にオンにしたときに古い記録で判定される)
        if (await ask(SYNC_FORGET_CONFIRM_ON_OFF, { okLabel: SYNC_FORGET_LABEL, cancelLabel: '残す' })) await forgetSyncRecords();
      }
      return on;
    },
    forgetSyncRecords: async () => {
      if (!(await ask(SYNC_FORGET_CONFIRM, { okLabel: SYNC_FORGET_LABEL, cancelLabel: 'やめる' }))) return;
      await forgetSyncRecords();
    },
    exportSyncDiff: (all) => void withAssetGate(async () => exportSyncDiff(await syncDeps(), { all })),
    // 🔴 同期に含める添付の上限(#2152)── 端末の設定に書き、同期の画面へ知らせる(次の回で書き直す)
    setSyncAssetLimit: (raw) => {
      appSyncAssetLimit.setLimit(parseSyncAssetLimit(raw));
      syncFolder.setAssetLimit();
    },
    exportAssetPack: () => void withAssetGate(async () => exportAssetPack(await syncAssetsDeps())),
    // 🔴 選択同期(#2066 段 5-B)── 範囲・関連・直接指定の付け外し・一括解除
    syncScope: {
      setMode: (mode) => syncScope.setMode(mode),
      setRelated: (related) => syncScope.setRelated(related),
      setDirect: (lid, on) => syncScope.setDirect(lid, on),
      clearAll: () => syncScope.clearAll(),
    },
    // 🔴 同期フォルダ(#2000 段 3)── 選ぶ・許可を出し直すは押した操作の中で呼ぶ(`pick` / `reconnect` は最初の await の前に picker を撃つ)
    syncFolder: {
      pick: () => syncFolder.pick(),
      syncNow: () => syncFolder.syncNow(true),
      reconnect: () => syncFolder.reconnect(),
      stop: () => syncFolder.stop(),
      setMinutes: (m) => syncFolder.setMinutes(m),
      allowPersist: () => syncFolder.allowPersist(),
      testRemote: (form) => syncFolder.testRemote(form),
      connectRemote: (form) => syncFolder.connectRemote(form),
      takePlaceRefusal: () => syncFolder.takePlaceRefusal(),
      // 🔴 同期の設定の引き継ぎ(#2146 段 1)── 秘密はこの操作の間だけメモリに在る(メッセージには結果の字だけ)
      giveSetup: (host) => runGiveSyncSetup(host, syncTransferDeps()),
      takeSetup: (host) => runTakeSyncSetup(host, syncTransferDeps()),
      e2e: {
        setEncrypt: (on) => syncFolder.setEncrypt(on),
        e2eBeginSetup: (pass, remember) => syncFolder.e2eBeginSetup(pass, remember),
        e2eUnlock: (via, remember) => syncFolder.e2eUnlock(via, remember),
        e2eSetRemember: (remember) => syncFolder.e2eSetRemember(remember),
        e2eChangePassphrase: (via, next) => syncFolder.e2eChangePassphrase(via, next),
        acceptPeerAgain: (device) => syncFolder.acceptPeerAgain(device),
      },
    },
    // 🔴 AI ピア連携(#2160 段 2)── 置き場の操作は通常の同期と同じ形(押した物の系統で振り分ける)。⚠ 通常の同期には触れない
    syncAi: {
      pick: () => syncAi.pick(),
      syncNow: () => syncAi.syncNow(true),
      reconnect: () => syncAi.reconnect(),
      stop: () => syncAi.stop(),
      setMinutes: (m) => syncAi.setMinutes(m),
      allowPersist: () => syncAi.allowPersist(),
      testRemote: (form) => syncAi.testRemote(form),
      connectRemote: (form) => syncAi.connectRemote(form),
      takePlaceRefusal: () => syncAi.takePlaceRefusal(),
      e2e: {
        setEncrypt: (on) => syncAi.setEncrypt(on),
        e2eBeginSetup: (pass, remember) => syncAi.e2eBeginSetup(pass, remember),
        e2eUnlock: (via, remember) => syncAi.e2eUnlock(via, remember),
        e2eSetRemember: (remember) => syncAi.e2eSetRemember(remember),
        e2eChangePassphrase: (via, next) => syncAi.e2eChangePassphrase(via, next),
        acceptPeerAgain: (device) => syncAi.acceptPeerAgain(device),
      },
      setEnabled: async (on) => {
        appSyncAiEnabled.setEnabled(on);
        await configureSync().catch(() => undefined);
        await syncAi.onEnabledChanged();
        showStatus(on ? SYNC_AI_ON_NOTICE : 'AI ピア連携をオフにしました(置き場の接続は残っています。外すときは「AI 連携をやめる」)');
        paint();
      },
      stopAll: async () => {
        // 🔴 すぐに外す(確認を挟まない)── 通常の同期・ノートには触れない。共有範囲の選択は残す
        if (syncAi.view().kind !== null) await syncAi.stop();
        appSyncAiEnabled.setEnabled(false);
        await configureSync().catch(() => undefined);
        await syncAi.onEnabledChanged();
        showStatus('AI ピア連携をやめました(端末間の同期とノートはそのままです)');
        paint();
      },
      setScopeMode: (mode) => {
        appSyncAiScope.setMode(mode);
      },
      setShared: (lid, on) => {
        appSyncAiScope.setShared(lid, on);
      },
      clearScope: () => {
        appSyncAiScope.clear();
      },
    },
    setAgentWebMcp: (on) => appAgentWebMcpEnabled.setEnabled(on),
    setAlarmEnabled: (on) => {
      appAlarmEnabled.setEnabled(on);
      // 🔴 切入の直後に 1 度見る(#1087)── 入にした時刻から見る / 切にしたら見た位置を忘れる。次の刻み(最大 30 秒)を待たない
      alarmService.check();
      if (!on) {
        alarmBarSync?.dismissAll();
        return;
      }
      dispatcher.dispatch({ type: 'REFRESH_TASK_SCAN' });
      /**
       * 🔴 **入にしたその場で 1 度鳴らす**(#280)。理由は 3 つとも user のためである:
       * ① **どんな音か分かる** ── 初めて鳴るのが本番だと、何の音か分からない
       * ② 🔴 **鳴らせるかがその場で分かる** ── ブラウザは「user が触っていない
       *    ページ」の音を止める。⚠ ここは**押した直後**なので必ず通り、
       *    以後の知らせも鳴るようになる(押さずに入れる道が無い形にしてある)
       * ③ **鳴らせなかったときに、そう言える**(下)
       */
      void alarmChime.play().then((rang) => {
        showStatus(
          rang
            ? '予定の時刻に、この音で知らせます(PKC3 を開いている間だけです)'
            : 'この端末では音を出せませんでした。時間になったら画面の下にバーを出してお知らせします',
        );
      });
    },
    // 🔑 一時の知らせ(「3 件を『はこ』へ移しました」)── **エラーの行とは別**
    showStatus,
    /**
     * 🔴 **何が容量を食っているか**(#415)── 数えるのは worker。
     * ⚠ 返るのは**数字だけ**(本文も bytes も境界を越えない)。
     * ⚠ 器が無い(cid が無い)ときは空を返す ── 押しても「調べています…」で止めない。
     */
    // 🔴 コマンドシェルの `find -b`(本文の全文検索)。書込の後ろへ並んでから引く(保存した直後に古い答えを出さない)
    searchDetail: async (query: string) => {
      await storeEffects?.settled();
      const cid = dispatcher.getState().cid;
      if (cid === null) return { rows: [], truncated: false };
      return client.request({ op: 'searchDetail', cid, query });
    },
    storageProfile: async () => {
      const cid = dispatcher.getState().cid;
      if (cid === null) return { rows: [], totalAssetBytes: 0, orphanBytes: 0 };
      return client.request({ op: 'storageProfile', cid });
    },
    /**
     * 🔴 **中身が壊れていないかを調べる**(#971 段③)。
     * ⚠ 数 GB では分の単位になるので、**待たせている間の字は呼び側が出す**。
     */
    checkIntegrity: async () => client.request({ op: 'checkIntegrity' }),
    /**
     * 🔴 **ブラウザが言う使用量**(#971 段②)。
     * ⚠ 読めない端末が在る ── そこでは「読めませんでした」と出す(0 と言わない)。
     */
    quotaEstimate: async () =>
      navigator.storage?.estimate ? await navigator.storage.estimate() : {},
    /**
     * 🔴 **壊れていても読める分だけ拾う**(#971 段③)。
     * ⚠ 1 回で全部返さない ── 数 GB を 1 つの応答に載せると heap に載り切らない。
     */
    rescueEntries: async (afterRowid: number, chunks: number) =>
      client.request({ op: 'rescueEntries', afterRowid, chunks }),
    /**
     * 🔴 **壊れた DB でも拾える添付**(#1005)── ⚠ **sqlite を 1 度も通らない**。
     * 🔑 `AssetBlobStore` は IndexedDB を直に読むので、DB が完全に読めなくても
     *   添付の bytes は列挙できて取り出せる(器が別である)。
     */
    rescueAssets: {
      listKeys: (c: string) => blobs.listKeys(c),
      get: (c: string, key: string) => blobs.get(c, key),
    },
    /**
     * 🔴 **入れ物ごと捨てて、まっさらにする**(#986 段③)。
     *
     * ⚠ **ここに判断を書かない** ── 順番も、失敗の数え方も
     *   `features/storage/container-reset.ts` が持つ(この file はどの test からも
     *   実行されない ── CLAUDE.md §2)。ここは**口を 5 つ渡すだけ**である。
     * 🔴 **添付を先に消す** ── IDB なので sqlite が壊れていても消せる
     *   (逆順だと、DB を捨てた後に添付だけ残る半端になる)。
     */
    resetContainer: async (target: string) =>
      resetContainer(target, {
        listAssetKeys: (c) => blobs.listKeys(c),
        deleteAsset: (c, key) => blobs.delete(c, key),
        countWorkspaces: async () => (await client.request({ op: 'listWorkspaces' })).workspaces.length,
        wipeStorage: async () => client.request({ op: 'wipeStorage' }),
        // ⚠ 消えたノート由来の断片を残さない(貼り付けの一覧にだけ本文が残る)
        forgetLocal: () => {
          appCopyHistory.clear();
          // 🔴 保存していない編集の控えも消す(消えたノートの本文が端末に残らないように)
          void draftStore.clearAll().catch(() => {});
        },
        announceWiped: () => wipedChannel.announce(target),
      }),
    /**
     * 🔴 **拾った中身で、その場に建て直す**（#1006。user 裁定 2026-09-18）。
     *
     * ⚠ **順番と門はここに置かない** ── `features/storage/container-rebuild.ts` が 1 か所で持つ。
     *   ここにあるのは**口だけ**である。
     *
     * 🔴 **`reopenStorage` がこの機能の心臓部である**（実ブラウザで測った、
     *   2026-09-18）。`wipeStorage` は file の中身を消すだけで、
     *   **掴んでいる手（Access Handle）を離していない** ── だから
     *   **旧 worker を `terminate()` してから**新しい worker で開く。
     *   ⚠ 同じ worker に `init` をもう一度投げると、**例外を出さずに**
     *   `memory` へ落ちる（`NoModificationAllowedError`）。
     *
     * 🔑 **開き直した相手はこの 1 回だけ使い捨てる** ── 終わったら画面を
     *   読み込み直すので、`main.ts` が握っている配線を**差し替えない**
     *   （差し替えると、古い client を閉じ込んだ closure が残って静かに壊れる）。
     */
    rebuildContainer: async (
      target: string,
      onProgress?: RebuildProgress,
      /** 🔴 読めた数が一覧より少ないとき、捨てる前に聞く(台帳 #1852 束 F2 / 依頼 119-2 A)。判断と字は features / binder に在る。 */
      few?: { readonly expected: number; readonly confirm: (read: number, expected: number) => Promise<boolean> },
    ) => {
      /** 開き直した相手。⚠ `reopenStorage` を通る前は無い。 */
      let fresh: StoreClient | null = null;
      const reopened = (): StoreClient => {
        // ⚠ 順番を間違えたら**黙って書かない** ── その場で落とす
        if (fresh === null) throw new Error('開き直す前に書き戻そうとしました');
        return fresh;
      };
      return rebuildContainer(target, CONTAINER_TITLE, {
        // 🔴 担当でないタブでは断る(捨てる命令だけが担当のタブへ届いて、こちらは開き直せない)
        holdsWriterLease: () => writerHolder,
        pick: async (afterRowid, chunks) =>
          client.request({ op: 'rescueEntries', afterRowid, chunks }),
        // 🔴 システムのメッセージも捨てる前に読む（台帳 #1852 束 F2 / 依頼 119-1 A）。zip には入れない
        pickSystem: async (afterRowid, chunks) =>
          client.request({ op: 'rescueEntries', afterRowid, chunks, realm: 'system' }),
        ...(few === undefined ? {} : { expectedNotes: few.expected, confirmFewer: few.confirm }),
        // 🔑 つながりと履歴も拾う（#1087。索引だけ壊れた DB は表走査で読める）
        pickRelations: async (afterRowid, chunks) =>
          client.request({ op: 'rescueRelations', afterRowid, chunks }),
        pickRevisions: async (afterRowid, chunks) =>
          client.request({ op: 'rescueRevisions', afterRowid, chunks }),
        // 🔴 色は sqlite の `settings` 表 ── 捨てる前の worker から読む（#1087）
        readTagColors: async () => client.request({ op: 'listTagColors', cid: target }),
        readNotePins: async () => client.request({ op: 'listNotePins', cid: target }),
        readNoteLabels: async () => client.request({ op: 'listNoteLabels', cid: target }),
        // 🔑 添付は **IndexedDB を直に読む**（sqlite を 1 度も通らない）
        assets: {
          listKeys: (c: string) => blobs.listKeys(c),
          get: (c: string, key: string) => blobs.get(c, key),
        },
        // ① ⚠ **保険が先**。ここで落ちたら 1 バイトも消さずに止まる
        // 🔴 **末尾は `part`**(#1017 段④b)── 読めた分だけの形だと file 名で言う
        //   (つながり・履歴も拾えた分は入る(#1087)。中身の形式は `full` と同一)
        saveArchive: async (source) => {
          // 🔴 保険の zip は大きさで断らない(依頼 119-3。断ると大きいコレクションは作り直せない)
          const out = await writeArchive(source, new Date().toISOString(), undefined, 'warn');
          downloadBlob(archiveFileName(`pkc-rescue-${dayStamp(new Date())}`, 'part'), out.blob);
        },
        countWorkspaces: async () => (await client.request({ op: 'listWorkspaces' })).workspaces.length,
        wipeStorage: async () => client.request({ op: 'wipeStorage' }),
        reopenStorage: async () => {
          // 🔴 **掴んでいる手を先に離す** ── これが無いと黙って memory へ落ちる
          client.terminate();
          const re = await initStorage(portable);
          liveVfs = re.init.vfs;
          fresh = re.client;
          return { fallbackReason: re.init.fallbackReason };
        },
        // ⑤ 🔑 **同じ器の id で作り直す** ── これで添付の鍵がそのまま生きる
        openContainer: async (c: string, t: string) => {
          await reopened().request({ op: 'openContainer', cid: c, title: t });
        },
        writeEntries: async (c: string, entries) => {
          await reopened().request({ op: 'bulkUpsertEntries', cid: c, entries: [...entries] });
        },
        // 以下 4 つは #1087。⚠ 開き直した相手（`reopened()`）へ書く ── 旧 client は閉じてある
        writeRelations: async (c: string, relations) => {
          if (relations.length === 0) return;
          await reopened().request({
            op: 'bulkUpsertRelations',
            cid: c,
            relations: relations.map((r) => ({
              id: r.id,
              fromLid: r.fromLid,
              toLid: r.toLid,
              kind: r.kind,
            })),
          });
        },
        writeRevisions: async (c: string, chains) => {
          if (chains.size === 0) return { added: 0, broken: 0 };
          const out = await reopened().request({
            op: 'restoreRevisionChains',
            cid: c,
            // ⚠ 取り込みと同じ `keepLatest` を明示で渡す（上の `importRevisionChains` の注記）
            keepLatest: REVISION_KEEP_LATEST,
            chains: [...chains].map(([entryLid, rows]) => ({
              entryLid,
              rows: rows.map((r) => ({
                revOrder: r.revOrder,
                createdAt: r.createdAt,
                title: r.title,
                archetype: r.archetype,
                kind: r.kind,
                snapshot: r.snapshot,
                contentHash: r.contentHash,
              })),
            })),
          });
          return { added: out.added, broken: out.brokenChains.length };
        },
        // 🔴 ゴミ箱のノートを、ゴミ箱の中へ戻す（台帳 #1852 束 F2 / 依頼 119-1 A）。⚠ 開き直した相手へ書く
        writeTrash: async (c: string, notes) => {
          const out = await reopened().request({
            op: 'restoreTrashNotes',
            cid: c,
            keepLatest: REVISION_KEEP_LATEST,
            notes: notes.map((n) => ({
              entryLid: n.lid,
              title: n.title,
              archetype: n.archetype,
              body: n.body,
              trashedAt: n.trashedAt,
              entryCreatedAt: n.createdAt,
              entryUpdatedAt: n.updatedAt,
              entryOrder: n.entryOrder,
              rows: n.rows.map((r) => ({ ...r })),
            })),
          });
          return { restored: notes.length - out.skippedEntries.length };
        },
        writeAssetMetas: async (c: string, metas) => {
          for (const m of metas) {
            await reopened().request({ op: 'putAssetMeta', cid: c, meta: m });
          }
        },
        writeNoteLabels: async (c: string, entries) => {
          for (const e of entries) {
            await reopened().request({ op: 'putNoteLabel', cid: c, lid: e.lid, color: e.color });
          }
        },
        writeNotePins: async (c: string, lids) => {
          for (const lid of lids) {
            await reopened().request({ op: 'putNotePin', cid: c, lid, on: true });
          }
        },
        writeTagColors: async (c: string, colors) => {
          for (const e of colors) {
            const key = tagColorKey(e.tag);
            if (key === null) continue;
            await reopened().request({
              op: 'putTagColor',
              cid: c,
              key,
              tag: e.tag,
              color: e.color,
            });
          }
        },
        forgetLocal: () => {
          appCopyHistory.clear();
          // 🔴 保存していない編集の控えも消す(消えたノートの本文が端末に残らないように)
          void draftStore.clearAll().catch(() => {});
        },
        announceWiped: () => wipedChannel.announce(target),
        ...(onProgress === undefined ? {} : { onProgress }),
      });
    },
    /**
     * ⚠ 捨てた後の画面は**もう無い物を映している** ── 読み込み直す。
     * 🔑 呼ぶのは「消せなかった数」を読ませた**後**である(`binder.ts`)。
     */
    reloadApp: () => location.reload(),
    /**
     * 🔴 **スクショの貼付**(#250。user 指示 2026-08-18
     * 「PKC3 でスクショ貼付の導線がない。PKC2 と同様以上に実装してください」)。
     *
     * ⚠ **base64 にしない。** PKC2 は貼付のたびに `fileToBase64` で文字列へ起こして
     * いたが、PKC3 の storage は **bytes を Blob のまま IDB へ置く**(不可侵指示
     * 2026-07-27「ゼロコピー」)── 起こすと heap に丸ごと載る。
     * ⚠ 名前は**貼った日時**から作る(クリップボードの画像に名前は無い)。
     * ⚠ 置けなかったものは**返さない** ── 呼び側で件数が合わなくなるので気づける。
     */
    pasteImages: async (files) => {
      const refs: string[] = [];
      // 🔴 **整理(未参照 GC)と排他にする。** ここは「bytes は在るが参照が無い」
      //   窓を**添付より長く**持つ(本文へ差すのは put のあと)── 窓の中で整理が
      //   走ると、貼ったばかりの bytes を未参照と判定して消す(`asset-gate.ts`)。
      // ⚠ 断る側の口を使う(待たせる `queued` は「選び直せない経路」用)──
      //   貼付はクリップボードが残っているので**もう一度貼れる**。
      await withAssetGate(async () => {
        const known = new Set(await attachDeps.listStoredBlobKeys().catch(() => []));
        // 同じ秒に貼った複数枚が同じ名前にならないようにする
        const uniqueName = createNameDeduper();
        // 🔴 **貼った大きな写真も、添付と同じ条件で「縮めますか」と聞く**(#1652 5。Gemini 裁定 A)。
        //   ⚠ 直す前は、携帯の写真をそのまま貼ると原寸で入り、保存領域が急に減った。
        //   名前は先に決める(窓に出す名前と、入る名前を同じにする)。
        const items = files.map((file) => ({
          name: uniqueName(pastedFileName(file, new Date())),
          type: file.type,
          size: file.size,
          blob: file as Blob,
        }));
        const shrinkRun = newShrinkRun(items);
        for (const original of items) {
          const name = original.name;
          try {
            const item = await maybeShrink(attachDeps, original, shrinkRun);
            const stored = await storeAsset(attachDeps, item, known);
            // 🔴 画像だけとは限らない(#1163 依頼 55 の 3 ── 編集中に「添付」で選んだ PDF などもここを通る)。画像は `![…]`、ほかは `[…]`
            refs.push(formatAssetRef(name, `asset:${stored.assetKey}`, isImageAssetMime(stored.mime)));
          } catch (e) {
            // 🔴 英語の理由をそのまま出さない。どの画像か分かる形で(#1087)
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error: `添付の取り込みに失敗しました(「${markName(name)}」): ${errorText(e)}`,
            });
          }
        }
      });
      return refs;
    },
    /**
     * 🔴 **本文の画像を資産にする**(#251 の B + C = 貼付の `data:` / `blob:` /
     * #264 段① = 押して取り込む外部の `https:`)。
     *
     * ⚠ **`blob:` は貼った瞬間しか読めない**(document を閉じれば死ぬ)ので、
     *   ここで bytes を握るのが唯一の機会である。⚠ `data:` は読めるが、本文に
     *   base64 を居座らせると編集・保存・描画のたびに丸ごと運ぶ(不可侵指示
     *   2026-08-03「効くのは定常」)。
     * ⚠ **画像だけ**受ける ── 読んでみるまで種類は分からないので、`fetch` の
     *   あとに判定する。⚠ 入らなかったものは**理由を添えて**返す(#264 段②)。
     * ⚠ 貼付と同じく**整理(未参照 GC)と排他**にする ── 本文へ差すのは put の
     *   あとなので、その窓で整理が走ると貼ったばかりの bytes を消される。
     * ⚠ 1 件ずつ順に処理して都度捨てる(並べると heap に載る)。
     */
    adoptUrls: (urls, namePrefix) =>
      adoptUrls(
        {
          gate: withAssetGate,
          attach: attachDeps,
          // ⚠ **`fetch` を直に渡さない**(#264 段②)── 404 は例外にならないので、
          //   そのままだと「画像ではありませんでした」に化けて**直しようが無くなる**
          fetchBlob: fetchImageBlob,
          now: () => new Date(),
        },
        urls,
        namePrefix,
      ),
    /**
     * 🔴 **リンク先の印を取り込む**(#856 段②)。
     *
     * ⚠ ここは**配線だけ**である ── 取る / 置く / 断る の判断は
     *   `adopt-favicon.ts` に在る(`main.ts` は原文を読む test しか持てないので、
     *   判断を書くと「全 test 緑のまま取り違える」形になる ── CLAUDE.md §2)。
     * ⚠ `fetch` を直に渡さない ── 404 は例外にならないので、そのままだと
     *   「画像ではありませんでした」に化けて**直しようが無くなる**(`adoptUrls` と同じ)。
     * ⚠ ページの原文は `text/html` なので `fetchImageBlob` を通さない(別の口で読む)。
     */
    adoptIconFile: (file) => adoptIconFile({ gate: withAssetGate, attach: attachDeps }, file),
    adoptLinkIcon: (url) =>
      adoptLinkIcon(
        {
          gate: withAssetGate,
          attach: attachDeps,
          fetchBlob: fetchImageBlob,
          fetchText: async (u) => {
            const res = await fetch(u);
            if (!res.ok) throw new HttpStatusError(res.status);
            return res.text();
          },
          parse: (html) => new DOMParser().parseFromString(html, 'text/html'),
        },
        url,
      ),
    /**
     * 🔴 **添付を別の窓で見る**(#192 で画像、2026-08-15 に PDF)。⚠ 貸した ObjectURL は
     * `openAssetWindow` が**窓の生死に合わせて**捨てる(窓が開けなければ即捨てる)。
     */
    /**
     * 🔴 **貼る用に画像を持ち歩ける形へ**(#193)。`blob:` を読み直して `data:` にする。
     * ⚠ 同一 document の blob なので `fetch` で読める。⚠ 読めなかったものは
     *   **入れない**(呼び側が「落とした」と数えて user に言う)。
     * ⚠ 大きい画像を並べると heap に載るので、**1 枚ずつ順に**処理して都度捨てる。
     */
    inlineImages: async (urls) => {
      const out = new Map<string, string>();
      for (const url of urls) {
        try {
          const blob = await (await fetch(url)).blob();
          const data = await new Promise<string>((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result));
            fr.onerror = () => reject(fr.error ?? new Error('read failed'));
            fr.readAsDataURL(blob);
          });
          out.set(url, data);
        } catch {
          // 読めない 1 枚で全部を失わない ── その 1 枚だけ落ちる
        }
      }
      return out;
    },
    drawOnImage: (assetKey, name, mime, lid) => {
      void imageDrawer.run(assetKey, name, mime, lid);
    },
    // 🔴 白紙から手書きして、板に置く(#1448)── 段取りは `image-draw.ts`。ここは口を渡すだけ
    drawBlank: (lid, onSaved) => {
      void imageDrawer.runBlank(lid, onSaved);
    },
    /**
     * 🔴 **本文に入れた添付のリンクを押したとき**(#1163 依頼 55 の 1・2)。
     * PDF は別のウィンドウで開く(`viewAsset`)、ほかは保存(`downloadAsset`)。保存名・窓の題は添付のいまの名前
     * (持ち主の逆引き = `findAssetOwner`。引けなければリンクの字)。
     * ⚠ 種類は登録の mime で決める(リンクの字の拡張子では決めない ── 字は書いた人が自由に付けられる)。
     */
    openAssetLink: (assetKey, label, lid) => {
      void (async () => {
        let name = label;
        let mime = '';
        try {
          const [owner, mimes] = await Promise.all([
            client.request({ op: 'findAssetOwner', cid, assetKey }) as Promise<{ name: string | null }>,
            assetLender.listMimes(),
          ]);
          name = owner.name ?? label;
          mime = mimes.get(assetKey) ?? '';
        } catch {
          // 引けなかった回は今までどおり(リンクの字で保存)── 押して無反応にしない
        }
        if (mime === 'application/pdf') services.viewAsset?.(assetKey, name, mime, lid);
        else services.downloadAsset?.(assetKey, name);
      })();
    },
    viewAsset: (assetKey, name, mime, lid) => {
      void (async () => {
        try {
          // ⚠ 出せない種類は**借りる前に**断る(貸してから捨てる形にしない)
          const kind = assetWindowKind(mime);
          if (!kind) {
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error: `この種類は別のウィンドウで開けません: 「${name}」`,
            });
            return;
          }
          /**
           * 🔴 **PDF は、設定で選んだ人だけ PKC の画面で読む**(#275 段①。裁定: 既定は切)。
           * ⚠ 切のままなら**下の `<object>` の窓が今までどおり開く**(見え方は変わらない)。
           * ⚠ 開けなかったとき・読めなかったときの扱いは `PdfReaderHost` が持つ(読めなければ
           *   窓の側が内蔵の表示へ退避する ── ここへは戻らない)。
           */
          if (
            await openInPdfReader(
              {
                enabled: () => appPdfReader.enabled(),
                // ⚠ 昇格で変わるので呼ぶたびに読む
                isHolder: () => writerHolder,
                host: pdfReaderHost,
                lend: (key) => blobs.lendObjectUrl(cid, key),
                fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
                note: showStatus,
              },
              { kind, assetKey, name, lid: lid ?? null },
            )
          ) {
            return;
          }
          const lent = await blobs.lendObjectUrl(cid, assetKey);
          if (!lent) {
            dispatcher.dispatch({ type: 'OP_FAILED', error: `添付が見つかりません: 「${name}」` });
            return;
          }
          const win = await openAssetWindow({
            lent,
            title: name,
            kind,
            // ⚠ 添付ごとに 1 枚(開き直しても窓が積み上がらない)
            windowName: `pkc3-asset-${assetKey}`,
          });
          if (!win) {
            // ⚠ popup を止められた ── **理由を言う**(押して無反応にしない)
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error: '別のウィンドウを開けませんでした(ポップアップが止められています)',
            });
          }
        } catch (e) {
          dispatcher.dispatch({
            type: 'OP_FAILED',
            error: `添付を開けませんでした(「${markName(name)}」): ${errorText(e)}`,
          });
        }
      })();
    },
    /**
     * 🔴 **画面に出ている絵を、別窓で実寸で見る**(#527。user 指示 2026-08-28
     * 「**別ウィンドウで実寸で開いて拡大縮小できるようにしてほしい**」)。
     * 図(mermaid)と**本文に貼った画像**の両方がここを通る。
     *
     * ⚠ **焼き直さない** ── 画面に出ている bytes をそのまま渡す
     *   (不可侵指示「SVG は書き出しのときだけ」)。
     * 🔴 **URL は貸し直す**(不可侵指示 2026-07-27「生成物は寿命終端で破棄」)──
     *   画面の `<img>` が握っている ObjectURL を**そのまま渡さない**。
     *   あちらは配色が変わった瞬間に revoke される(`mermaid-hydrate.ts`)ので、
     *   渡すと **別窓の絵が突然消える**。⚠ だから bytes を取り直して
     *   **別窓の寿命に紐づく URL** を作る(捨てるのは `openAssetWindow` が持つ)。
     * ⚠ `windowName` は**絵ごと**にしない ── 図に安定した id が無いので、
     *   1 枚に固定して**開き直しは同じ窓へ**出す(積み上がらない)。
     *   ⚠ 添付の窓(`viewAsset`)とは**別の名前**である ── 同じにすると、
     *   添付を見ながら図を開いたときに**添付の窓が図に置き換わる**。
     */
    viewBig: (src, title, diagram, from) => {
      // 🔴 開けたかを返す(拡大の画面の ⧉ が、開けたときだけ拡大を閉じる ── 台帳 #1852 束 T1、依頼 99-2 C)
      return (async (): Promise<boolean> => {
        try {
          /**
           * 🔴 **図は原文からベクタを起こす**(user 報告 2026-08-28
           * 「ラスタ化された方の画像が開くのは BAD / ぽしょぽしょの図になってしまった」)。
           *
           * ⚠ 画面の `<img>` は**本文の表示幅 × dpr** で焼いた PNG なので、
           *   拡大窓で開くと粗い ── とくに段に収めるため縮めた巨大な図ほど粗い。
           * 🔑 ベクタなら**どこまで拡大しても鮮明**で、焼き直しも要らない。
           * ⚠ **実寸を書き込んでから渡す**(`svgWithIntrinsicSize`)── mermaid の SVG は
           *   `<img>` が読む自然幅が 300px なので、そのままだと「実寸」が 300px になる。
           */
          /**
           * ⚠ **図と grafu で作り直し方が違う**(2026-08-29)。
           * 🔑 mermaid は SVG を吐くので**ベクタ**で開ける ── どこまで拡大しても鮮明。
           * 🔴 **chart.js はベクタを吐かない**(`chart-raster.ts` の `savable: false`)ので、
           *   ベクタにはできない ── 代わりに**大きく焼き直す**。画面の器の幅で焼いた
           *   PNG をそのまま拡大すると粗いが、実寸で焼き直せば拡大に耐える。
           */
          const bytes =
            diagram === undefined
              ? // ⚠ `blob:` の取り直しは同一 origin でしか通らない ── 通らなければ断る
                await (await fetch(src)).blob()
              : diagram.kind === 'mermaid'
                ? new Blob([svgWithIntrinsicSize(await renderToSvg(diagram.source, readPalette()))], {
                    type: 'image/svg+xml',
                  })
                : // 🔴 **grafu は大きく焼き直す** ── ベクタにできないので実寸で焼く。
                  //   ⚠ 既存の焼き経路(`CHART_KIND.render`)を使う ── ここで chart.js を
                  //   直に叩くと配色と鍵の作り方が 2 か所になる(CLAUDE.md §7)。
                  //   ⚠ dpr は 2 固定(紙の `renderFigure` と同じ理由 ── 端末ごとに
                  //   違う解像度の絵にしない)。
                  (
                    await (diagram.kind === 'plotly' ? PLOTLY_KIND : CHART_KIND).render({
                      source: diagram.source,
                      kind: diagram.kind,
                      theme: document.documentElement.getAttribute('data-pkc-theme') ?? 'light',
                      palette: readPalette(),
                      width: 2048,
                      dpr: 2,
                    })
                  ).png;
          const url = URL.createObjectURL(bytes);
          const win = await openAssetWindow({
            lent: { url, dispose: () => URL.revokeObjectURL(url) },
            title,
            kind: 'image',
            // 🔴 実寸で出し、拡大縮小できるようにする(既定の `'contain'` は添付用)
            fit: 'natural',
            windowName: 'pkc3-view-big',
            /**
             * 🔴 **押した窓から開く**(#1044 段4 着地前レビュー)── 章の別ウィンドウで押したとき、
             *   押した操作の続きは**その窓**にしか付かない。本体から `window.open` すると
             *   ポップアップ阻止に掛かり、窓を見ている user には何も起きないように見える。
             */
            ...(from !== undefined && from !== window
              ? { open: (u: string, t: string, f: string) => from.open(u, t, f) }
              : {}),
          });
          if (!win) {
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error: '別のウィンドウを開けませんでした(ポップアップが止められています)',
            });
            return false;
          }
          return true;
        } catch (e) {
          dispatcher.dispatch({ type: 'OP_FAILED', error: `絵を開けませんでした: ${errorText(e)}` });
          return false;
        }
      })();
    },
    /**
     * 🔴 **写す(コピー)のために本文をまとめて読む**(#273 段③)。
     * ⚠ **1 往復**で読む(`getBody` を N 回呼ぶと、フォルダを写すたびに N 往復になる)。
     * ⚠ 読めなかった lid は**入れない** ── 呼び側が件数で「落とした」と言える。
     */
    readBodies: async (lids: readonly string[]) =>
      new Map(
        (await client.request({ op: 'getBodies', cid, lids: [...lids] })).map(
          (r) => [r.lid, r.body] as const,
        ),
      ),
    /**
     * 🔴 **差分マージの相手の版**(#1231)。⚠ 読むだけ ── 既存の worker の口(`listRevisionMetas` / `getRevision`)をそのまま使う。
     */
    diffListRevisions: async (lid: string) =>
      (await client.request({ op: 'listRevisionMetas', cid, entryLid: lid })).map((r) => ({
        id: r.id,
        revOrder: r.rev_order,
        createdAt: r.created_at,
        title: r.title,
      })),
    requestLinkedFiles: () => linkShare.request(),
    /** 🔴 取り込みの途中経過を捨てて相手を選び直すか聞く(差分マージ ⚠6)。 */
    confirmDiscardMerge: async (why = 'pick') =>
      (await confirmInApp(
        root,
        why === 'history'
          ? '取り込んだ変更は、まだ保存していません。履歴と比べる形に置き換えると、その取り込みは破棄されます(ノートはまだ書き換わっていません)。'
          : why === 'leave'
            ? '取り込んだ変更は、まだ保存していません。差分マージを離れると、その取り込みは破棄されます(ノートはまだ書き換わっていません)。'
            : '取り込んだ変更は、まだ保存していません。相手を選び直すと、その取り込みは破棄されます(ノートはまだ書き換わっていません)。',
        { okLabel: why === 'history' ? '置き換える' : why === 'leave' ? '離れる' : '選び直す', cancelLabel: 'やめる' },
      )) === 'ok',
    diffReadRevision: async (revId: string) =>
      (await client.request({ op: 'getRevision', cid, id: revId }))?.body ?? null,
    /**
     * 🔴 **飛んでいる書込を待つ口**(#288)。書き出し(`settle`)と**同じ 1 本**を
     * 渡す ── 2 本目の待ち方を作らない(CLAUDE.md §7)。
     */
    settle: () => storeEffects?.settled() ?? null,
    /**
     * 🔴 **開いている拡張へ渡す**(#195 / C-5 段②-b)。⚠ ここは**渡すだけ** ──
     *   台帳も封筒も `extension-links.ts` / `ext-wire.ts` が持つ。
     */
    deliverToExtension: (linkId, entry) => appExtLinks.deliver(linkId, entry),
    /**
     * 🔴 **添付の実体を 1 件読む**(#818)。⚠ ここは**器を貸さない**
     *   (`lendObjectUrl` ではない)── 中を覗くのに URL は要らないし、
     *   借りた URL は返し忘れると残る(2026-07-27 の不可侵指示)。
     */
    readAssetBlob: (assetKey) => blobs.get(cid, assetKey),
    /**
     * 🔴 **ノートの本文を 1 件読む**(#1966 4-3 ②)── 引用のリンクから録音をその場で鳴らすとき、添付の鍵を引く。
     * ⚠ 書込の後ろへ並んでから読む(保存した直後に古い本文を読まない)。
     */
    readNoteBody: async (lid) => {
      await storeEffects?.settled();
      return storePort.getBody(lid);
    },
    downloadAsset: async (assetKey, name) => {
      try {
        const lent = await blobs.lendObjectUrl(cid, assetKey);
        if (!lent) {
          dispatcher.dispatch({
            type: 'OP_FAILED',
            error: `添付が見つかりません: 「${name}」`,
          });
          return;
        }
        // 🔴 とても長い名前は、拡張子を残して切る(#1163 依頼 214)。ノートの題名は変えない
        downloadUrl(downloadFileName(name), lent.url, lent.dispose);
      } catch (e) {
        // IDB 障害等を unhandled rejection にしない(可視で終える)
        dispatcher.dispatch({
          type: 'OP_FAILED',
          error: `ダウンロードに失敗しました(「${markName(name)}」): ${errorText(e)}`,
        });
      }
    },
    // 🔴 履歴の面の「くらべる相手 = PC のファイル」(#1231 段①)。書き戻しの確認と同じ読み口(`readCurrent`)を使う。
    //    ⚠ 読めない・大きすぎる・結びついていない = `null`(「同じ」と言わない)。1 バイトも書かない
    readLinkedFile: (lid) => launched.readForCompare(lid),
    /**
     * 🔴 **元の md へ書き戻す**(2026-08-05、user 報告
     * 「マークダウンファイルに紐付けれるけど、取り込みもスポットの編集プレビュー導線も
     * 存在しない」)。開いた md を直して、**そのファイルへ返す**までが「その場編集」。
     *
     * ⚠ 書くのは **disk の本文**(draft ではない)── 編集中は断る。
     *   下書きを user のファイルへ流し込むと、確定していないものが外へ出る。
     * ⚠ 本文は取込時に**原文のまま**入っている(`import-markdown.ts` の規律)ので、
     *   frontmatter を含めて往復する。ここで組み立て直さない。
     * ⚠ 確認を出す ── **user のファイルを上書きする**(取り消せない)操作である。
     *
     * 🔴 **章の欄が開いている間も断る**(#1044 段2 5巡目の修理、U4)。
     * ⚠ 直す前は `phase !== 'ready'` だけを見ていた ── 章の欄は `phase` を
     *   `ready` のまま保つ(設計 doc §3)ので素通りしていた。断る理由
     *   (「disk の本文が下書きと違いうる。確定していないものを外へ出さない」)は
     *   全文編集と章の欄の両方に当たる ── `import-markdown.ts`(S3)と同じ判定
     *   (`hasUnsavedTyping`)に揃える(§7)。
     * ⚠ `hasUnsavedTyping` は `editing` を既に拾っている ── 残る
     *   `phase !== 'ready'` は `initializing` / `error` の backstop。
     */
    writeBackFile: (lid) => {
      const state = dispatcher.getState();
      const fail = (error: string): void => dispatcher.dispatch({ type: 'OP_FAILED', error });
      if (hasUnsavedTyping(state)) {
        fail(
          state.phase === 'editing' ? `${phaseBlockReason(state.phase)}書き戻してください` : SECTION_DRAFT_NOTE,
        );
        return;
      }
      if (state.phase !== 'ready') {
        fail(`${phaseBlockReason(state.phase)}書き戻してください`);
        return;
      }
      const name = state.linkedFiles.get(lid);
      const handle = launched.handleOf(lid);
      if (name === undefined || handle === null) {
        // 読み直すと handle は死ぬ ── そのときは「もう一度開いてください」が正しい
        fail('元のファイルとの紐づけがありません(この md をもう一度開いてください)');
        return;
      }
      /**
       * 🔴 **順番はここで組まない**(#732)── 確認 → **飛んでいる書込を待つ** →
       *   disk の本文 → ファイルへ書く、の並びは `writeBackEntry` が持つ。
       * ⚠ 直す前はここに直書きで、**待たずに読んでいた** ── 保存の直後に押すと
       *   保存前の本文が user のファイルへ書かれる(取り消せない)。
       *   `main.ts` はどの test からも実行されないので、誰も守れていなかった。
       */
      void writeBackEntry({
        name,
        settle: async () => {
          await storeEffects?.settled();
        },
        // 🔴 書く直前のファイルの今の姿(#1264 §2 欠陥 1 / #1231 段②)── 「外で変わったか」と「今の中身」を
        //    同じ 1 回の読みから採る。判断は `launched-files.ts`。読めなければ差分なし・脅しなし
        inspectFile: async () => (await launched.readCurrent(lid)) ?? { changed: false, text: null },
        // 🔴 確認の小窓は自前の `<dialog>`(`confirmInApp`)── 本文の上に行ごとの差分を出す(#1231 段②)
        confirm: (message, diff) =>
          ask(message, {
            okLabel: '書き戻す',
            cancelLabel: 'やめる',
            danger: true,
            diff: diff ?? undefined,
          }),
        getBody: async () => (await client.request({ op: 'getBody', cid, lid })) ?? null,
        write: async (body) => {
          const result = await writeBackFile(handle, body);
          // 🔴 書いた自分の更新時刻を取り込み時の時刻へ入れ直す ── 入れ直さないと、次の書き戻しと押し直しが
          //    「パソコン側で変わっています」と**自分の書込を外の変更として**言う
          if (result.ok) await launched.refreshModified(lid);
          return result;
        },
        done: showStatus,
        fail,
      });
    },
    // 📥 取込(P6b: PKC2 の書出し / P7 段②: 素の Markdown)。asset gate の内側 ──
    // 取込は putBlob → entry 書込の間に「bytes はあるが参照が無い」窓を持つので、
    // 整理との同時実行は attach と同じ危険。⚠ 振り分けは import-file.ts が持つ
    importFiles: (files) => void withAssetGate(() => runImport(files)),
    dismissNotices: () => clearNotices(regions.notices),
    // 🔴 直前の取込をごみ箱へ(#535 ②)── 記憶も件数も `import-undo.ts` が持つ
    undoImport: () => importUndo.undo(),
    // 🔴 長い取り込み・書き出しを途中でやめる(台帳 #1852 束 F2 / 依頼 253)── 印を立てるだけ。止まる区切りは仕事の側
    cancelJob: () => void jobs.cancelCurrent(),
    /**
     * 🔴 **アプリの窓なら `× 閉じる` で窓ごと閉じる**(#300 段③ の直し)。
     * ⚠ 判断は `view-window.ts` ── ここは `window` を渡すだけである。
     */
    closeViewWindow: () =>
      closeViewWindow({
        holding: () => heldViewWindow !== null,
        close: () => window.close(),
        isClosed: () => window.closed,
      }),
    /**
     * 🔴 **付箋(ノートだけの別ウィンドウ)なら、Escape で窓ごと閉じる**
     * (#1042 followup。裁定:`docs/development/touch-and-unity-design-2026-09.md`
     * §5 Q3「付箋のウィンドウも Escape で閉じます」)。
     *
     * ⚠ **`closeViewWindow`(上)と同じ道に乗せる** ── 閉じ方の作法を 2 つ作らない
     *   (CLAUDE.md §10「置き換えの作法」)。違うのは `holding` だけ
     *   (`heldViewWindow !== null` ではなく `heldNoteWindow`)。
     * ⚠ 判断(この窓は付箋か)は `main.ts` の `heldNoteWindow` に在る ──
     *   binder はこの関数を呼ぶだけで、`heldNoteWindow` を直接読まない。
     * 🔴 **`closeViewWindow` と同じ三値をそのまま返す**(#1042 段④)。
     * ⚠ 直す前は `=== 'closed'` で boolean へ潰していたので、`'refused'`
     *   (付箋だがブラウザが閉じなかった)が `false` に埋もれ、binder 側は
     *   「付箋でない」と区別できずに黙って `deselect-entry` へ進んでいた
     *   (窓は開いたままなのにノートだけ閉じる、という食い違い)。
     *   `CloseViewWindowResult` をそのまま返せば、呼び側(binder)が
     *   `'refused'` を見分けて理由を出せる。
     */
    closeNoteWindow: () =>
      closeViewWindow({
        holding: () => heldNoteWindow,
        close: () => window.close(),
        isClosed: () => window.closed,
      }),
    // 🔴 閉じずに「付箋か」だけ答える(打ちかけがあって閉じない場面で、本体の操作へ流さないため。#1087)
    isNoteWindow: () => heldNoteWindow,
    /**
     * 添付の参照をコピーする(P8 段⑱)。
     * ⚠ **結果を出す** ── コピーは押しても画面が変わらない操作なので、
     *    黙って終わると成功したのか分からない
     */
    copyText: (text, done) => {
      void copyPlainText(text).then((ok) => {
        /**
         * 🔴 **押した側から「何を写したか」を受け取る**(2026-08-29 の動線レビュー 欠陥 2)。
         * ⚠ 直す前は**どれを押しても**「参照をコピーしました」と出ていた ──
         *   本文を全部写す `copy-plain-markdown` でもそう出ており、**字が嘘**だった。
         * ⚠ 既定は**参照と言わない**汎用にする(渡し忘れても嘘にならない側へ倒す)。
         */
        // 🔴 失敗は「注意」(未読に数える。着地後レビュー ⚠3)── 成功は結果のまま
        if (ok) showStatus(done ?? 'コピーしました');
        else showStatus('コピーできませんでした', { kind: 'caution' });
      });
    },
    /**
     * 🚀 ランチャーのタイルを起動する(P7b 段⑩)。
     *
     * ⚠ **新しいタブで開く**。同じタブに載せると、開いた先から戻れない
     * (PKC3 は SPA なので履歴が噛み合わない)。
     * 中身の作法(隔離 / opener / 寿命)は `launch-tile.ts` が持つ ──
     * ここは**この環境の道具を渡すだけ**
     */
    // 🔴 **素のままの許可はここにだけ在る**(P10)。保存しない ── アプリは
    //    保存領域に手が届くので、永続化した許可は**自分で書ける**。
    //    ⚠ このタブを閉じれば消える。⚠ アプリからこの変数への参照経路は無い
    /**
     * 🔴 **許可を外す出口**(#301)。⚠ 永続化そのものは user 裁定だが、
     *   「一度許したら二度と外せない」は裁定に含まれていない。
     * ⚠ **可視に知らせる**(無言の操作拒否・無言の成功を作らない)── 押した結果が
     *   見えないと、外れたのか押せていないのか区別が付かない。
     */
    revokeSameOrigin: (assetKey) => {
      sameOriginGate.revoke(assetKey);
      // ⚠ **自分で描き直す** ── 許可は state に持たない(この端末の判断であって
      //    ノートのデータではない)ので、`showStatus` の `paint()` では設定の面まで
      //    届かない。押しても一覧が消えず「効いていない」に見える(実際に踏んだ)。
      //    `setExternalImages` と同じ倒し方に揃える。
      center.render(dispatcher.getState());
      showStatus(LAUNCH_GRANT_REVOKED_NOTICE);
    },
    /**
     * 🔴 **目次を見せる許可を取り消す**(#195 / C-5 段①)。
     * ⚠ `revokeSameOrigin` と**同じ倒し方**にする ── 許可は state に持たないので、
     *   自分で描き直さないと一覧が消えず「効いていない」に見える。
     */
    /**
     * 🔴 **ブラウザの AI に許した範囲を取り消す**(#1407)。
     * ⚠ `revokeSameOrigin` と**同じ倒し方** ── 許可は state に持たないので、自分で描き直さないと
     *   一覧が消えず「効いていない」に見える。
     */
    revokeAgent: (scope, origin) => {
      if (scope !== 'read' && scope !== 'write' && scope !== 'append') return;
      if (origin !== undefined) {
        // 🔴 組み込み先のページの AI ── 登録・飛んでいる依頼・ダイアログを**今すぐ**畳む(`agentEmbed.revoke`)。
        //   台帳を先に外す(畳んだ後に同じ origin の新しい依頼が許可済みとして通らないように)
        appAgentOriginGrants.revoke(origin, scope);
        agentEmbed.revoke(origin);
        agentEmbed.sync();
        showStatus('組み込み先のページの AI への許可を取り消しました');
        return;
      }
      // ⚠ 描き直しは `appAgentGrants.onChange`(上の配線)が受ける
      appAgentGrants.revoke(scope);
      showStatus('ブラウザの AI への許可を取り消しました');
    },
    /**
     * 🔴 **添付 HTML ウィジェットの追加権限を取り消す**(#2090 ②)。⚠ 判断は `widget-bridge.ts` の 1 本
     *   (`remountAssetWidgets` ── 権限が変わった器だけ厳格な CSP で置き直す)。許可は state に持たないので自分で描き直す。
     */
    revokeWidgetPermission: (assetKey) => {
      widgetPermissionGate().revoke(assetKey);
      remountAssetWidgets(assetKey);
      center.render(dispatcher.getState());
      showStatus('ウィジェットの追加権限を取り消しました');
    },
    revokeAllWidgetPermissions: () => {
      widgetPermissionGate().revokeAll();
      remountAssetWidgets(null);
      center.render(dispatcher.getState());
      showStatus('ウィジェットの追加権限をすべて取り消しました');
    },
    revokeExtension: (assetKey) => {
      appExtensionGrants.revoke(assetKey);
      /**
       * 🔴 **詳細の指紋も崩す**(2026-08-25、許す側で踏んで、反対側も疑って直した)。
       * ⚠ 取り消しは設定の面から押すので、その場の描き直しは設定の一覧に効く ──
       *   ところが**詳細の面は `hidden` で常駐**しており、指紋(selectedLid /
       *   body / phase / revisionPanel)は取り消しで 1 つも動かない。
       *   だから戻ってきたとき「目次を見せて起動」が**出ないまま**になる
       *   (許可は外れているのに、押す口が消えている)。
       */
      center.invalidateDetail();
      center.render(dispatcher.getState());
      showStatus('ノート一覧を見せる許可を取り消しました');
    },
    /**
     * 🔴 **ヘルプの中の「マニュアルを別のウィンドウで開く」**(#645)。
     * ⚠ タイル(`builtin:manual`)と**同じ 1 本**へ落とす ── 2 通りに書くと、
     *   片方だけ直した日に「ヘルプからは開くがタイルからは開かない」になる(§7)。
     */
    openManualWindow: () => void openManualTile(dispatcher, markdown, showStatus),
    /**
     * 🔴 **書庫(zip)の中を別の窓で見る**(#826)。
     * ⚠ **掴むだけ**を同期でやる(`window.open` は user の操作の中でしか通らない)──
     *   目録を読み終えてから `pick` が中身を組む。
     * 🔑 配色は**根から写す** ── ここに色の表を持たない(`theme.ts` と同じ作法)。
     */
    grabArchiveWindow: (title, assetKey) => {
      const got = grabArchiveWindow(title, assetKey, (u, n, f) => globalThis.open?.(u, n, f) ?? null);
      if (got === null) return null;
      return {
        reused: got.reused,
        pick: (deps) =>
          pickInArchiveWindow(got.win, {
            ...deps,
            assetKey,
            title,
            themeFrom: document.documentElement,
            // 🔴 #826 ④: 窓を再読み込みすると一覧が消える ── 窓を閉じ、主の画面に理由を 1 行出す
            onReloaded: () =>
              showStatus(
                `「${title}」のウィンドウは再読み込みすると一覧が消えるため閉じました。もう一度「中を見る」を押してください`,
              ),
          }),
        fail: (text) => showArchiveWindowError(got.win, title, text),
      };
    },
    openTile: (lid) => launchLauncherTile(lid),
    /**
     * 🔴 **その 1 回だけ、選んだ開き方で開く**(#884 段②。右クリックのメニュー)。
     * ⚠ **設定は書き換えない** ── `chooseAppOpenTarget` を呼ばない。配線は
     *   `openTile` と共有する(`launchLauncherTile`。§7「同じ判定が 2 か所」)。
     */
    openTileAs: (lid, target) => {
      if (isAppOpenTarget(target)) launchLauncherTile(lid, target);
    },
    /**
     * 🔴 **詳細画面から添付を起動する**(P10、user 指示 2026-08-05)。
     *
     * ⚠ `openTile` と違って **登録の有無に依存しない** ── タイルの一覧を引かず、
     * その添付の frontmatter から起動に要るものだけ組む(開けることと
     * ランチャーに並べることは別の話)。
     * ⚠ 素のまま(同一オリジン)は**確認してから**開く。許可は**保存しない** ──
     * セッション中の記憶だけ持つ(素のままのアプリは localStorage /
     * IndexedDB / OPFS に手が届くので、**自分の許可記録を自分で書ける**)。
     * この記憶はこのクロージャの中にあり、アプリからの参照経路は無い
     * (`opener` は切り、`parent` は外殻で止まる)。
     * 設計: `docs/development/p10-launcher-same-origin-2026-08.md`
     */
    launchAsset: (lid, launchOpts) => {
      const meta = dispatcher.getState().entryMetas.get(lid);
      if (!meta) return;
      /**
       * 🔴 **押した直後に、空のウィンドウを先に開く**(依頼 243)。⚠ 本文を読む `await` より前に置く ──
       *   後ろに落とすと、Safari は「押した直後」でない窓の開き方を止めて、何も開かないまま案内だけが出る。
       *   起動画面のタイルと同じ形(先に窓を開け、読み終えたら流し込む)。判断は `launch-tile.ts` に在る。
       */
      const early = openAppWindowEarly(
        (url, features) => window.open(url, '_blank', features),
        currentAppOpenTarget(),
        launchOpts,
      );
      const abandonEarly = (): void => {
        if (early.tried) early.win?.close();
      };
      void (async () => {
        const body =
          (await client.request({ op: 'getBody', cid, lid })) ?? null;
        if (body === null) {
          abandonEarly();
          dispatcher.dispatch({
            type: 'OP_FAILED',
            error: '添付が見つかりません(「使われていない添付を消す」で消えた可能性があります)',
          });
          return;
        }
        const att = readAttachmentMeta(body);
        if (att.assetKey === null || att.assetKey === '') {
          abandonEarly();
          dispatcher.dispatch({ type: 'OP_FAILED', error: 'この添付には実体がありません' });
          return;
        }
        launchTile(
          {
            lid,
            title: meta.title || att.name || '(無題)',
            kind: 'app',
            group: '',
            assetKey: att.assetKey,
            mime: att.mime,
          },
          {
            readBlob: (assetKey) => blobs.get(cid, assetKey),
            // 🔴 先に開けた窓があればそれを渡す(依頼 243)。塞がれて `null` だったときも開き直さない
            //    (`launchTile` が「塞がれています」と言う)
            open: (url, features) => (early.tried ? early.win : window.open(url, '_blank', features)),
            // 🔴 どこに出すか(#884 段①)── **同期に読む**(gesture の中で使う)
            openTarget: currentAppOpenTarget,
            createUrl: (blob) => URL.createObjectURL(blob),
            revokeUrl: (url) => URL.revokeObjectURL(url),
            whenClosed: waitForWindowClose,
            readSeed: readAppStorage,
            baseUrl: document.baseURI,
            fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
            // ⚠ 添付起動の経路に組み込みタイルは来ない(kind は 'app' 固定)が、
            //    依存の実体も 1 つに保つ(§7)
            openOffice: openOfficeTile,
            downloadSelfhost: runSelfhostDownload,
            // 🔴 **別窓で開く**(#300 段③)。⚠ 判断と文言は `view-window.ts` に在る
            //    ── 上と同じ配線(§7:依存の実体を 1 つに保つ)
            openView: (view) =>
              void openViewTile(dispatcher, cid, view, (m) => services.setBrowse?.(m), focusSearch),
            // ⚠ 添付起動の経路に組み込みタイルは来ない(kind は 'app' 固定)── それでも
            //    渡すのは、型が**落とせない形**にしてあるからである(§配線を落とすと静かに死ぬ)
            openManual: () => void openManualTile(dispatcher, markdown, showStatus),
            confirmSameOrigin: async (title) => {
              /**
               * 🔴 **「アプリとして登録済みか」で憶え方が変わる**(#301。user 裁定 2026-08-21)。
               * ⚠ 登録の判定は**この添付の本文**から引く(`isRegisteredApp` ── 規則は `tiles.ts` が正本)。
               *   一覧のタイル(`launcherTiles`)から引くと、「アプリ」の画面を開くまで `null` で、
               *   登録済み・許可済みでも毎回聞かれた(L3)。
               */
              const registered = isRegisteredApp({ lid, title: meta.title, body });
              const seen = { lid, assetKey: att.assetKey, registered };
              if (sameOriginGate.allows(seen)) return true;
              // ⚠ 何が起きるかを**具体**で書く(「安全でない」では判断できない)
              // ⚠ 「同じ場所」と書くと**同じ窓**と読まれる(user 指摘 2026-08-21)──
              //    窓はどちらでも別窓で、変わるのは**データの入れ物**のほうである
              const ok = await ask(
                `「${title}」に、この PKC3 のノート・添付・設定を渡して開きます。\n\n` +
                  'このアプリは PKC3 と同じサイトのデータを使うので、PKC3 のノートを' +
                  '全部読めますし、書き換えもできます。\n' +
                  (registered
                    ? 'アプリとして登録済みなので、この中身は次回から聞きません' +
                      '(中身が変わったらまた聞きます。システムでいつでも取り消せます)。\n'
                    : 'このタブを開いている間は、もう一度は聞きません' +
                      '(読み込み直すとまた聞きます)。\n') +
                  '\n開きますか?',
                { okLabel: 'ノートを渡して開く', danger: true },
              );
              if (!ok) return false;
              // 🔑 憶え先の判断は器の側(`SameOriginGate`)── ここに書くと
              //    どの test からも実行されない(CLAUDE.md §2)
              sameOriginGate.remember(seen);
              return true;
            },
            /**
             * 🔴 **拡張の口**(#195 / C-5 段①)。⚠ 配線は `buildLaunchExt` の 1 か所
             *   (一覧のタイルの入口と同じ物 ── L2)。ここが足すのは**聞く UI** と
             *   **憶えた後の描き直し**だけ。
             * ⚠ 見取り図は**呼ばれるたびに常駐の集約から読む**(写しを抱えない)。
             */
            ext: buildExtDeps({
              /**
               * 🔴 **憶えたら、その場で描き直す**(`revokeExtension` と同じ倒し方)。
               * ⚠ 許可は state に持たないので、描き直さないと
               *   **「目次を見せて起動」のボタンが残ったまま**になる ── user から見ると
               *   「押したのに何も変わらない / まだ許していないのか?」である
               *   (取り消し側では踏まずに、こちらだけ落としていた)。
               * 🔴 **指紋を崩してから描く**(外部画像の同意と同じ倒し方)。
               *    ⚠ 詳細の指紋は state しか見ていないので、`render` を呼ぶだけでは
               *      **早期 return で何も起きない**(CLAUDE.md §2)。
               */
              afterGrant: () => {
                center.invalidateDetail();
                center.render(dispatcher.getState());
              },
              confirm: async (title) =>
                // ⚠ 何が見えるかを**具体**で書く(「連携します」では判断できない)
                ask(
                  `「${title}」に、ノート一覧を見せて開きます。\n\n` +
                    '見えるのは、ノートの題名・種類・日付・状態の一覧だけです。\n' +
                    '本文と添付は渡りません。\n\n' +
                    'この中身は次回から聞きません(中身が変わったらまた聞きます。' +
                    'システムでいつでも取り消せます)。\n\n開きますか?',
                  { okLabel: 'ノート一覧を見せて開く' },
                ),
            }),
          },
          { sameOrigin: launchOpts.sameOrigin, extension: launchOpts.extension },
        );
      })();
    },
    /**
     * 🔴 **添付を Office の別窓で開く**(#88 / O3-c)。
     *
     * ⚠ **同期で撃つ**(`await` を挟むと user gesture が切れてポップアップ遮断)。
     * ⚠ 開けなかったときは**必ず理由を出す** ── 押しても無言、を作らない。
     * ⚠ 使い回したときも黙らない ── 別窓が背面に居ると `focus()` が効かない
     *   ことがあり、「押したのに何も起きない」に見える(窓は既に開いている)。
     */
    openOffice: (target) => {
      const report = (r: OpenOfficeResult): void => {
        if (!r.ok) dispatcher.dispatch({ type: 'OP_FAILED', error: r.message });
        else if (r.settled !== undefined) void r.settled.then(report);
        else if (r.reused) showStatus('開いている Office のウィンドウに表示します');
      };
      report(officeOpener.open(target));
    },
    /**
     * 🔴 **Office 一式の設置 / 削除**(#88 / O6-a)。⚠ ここは**渡すだけ** ──
     * 判断も文言も `OfficePackInstaller` が持つ(投げてこない)。
     * ⚠ 終わったら**両方の面を合わせる** ── 添付の入口(中央)と設定の面は
     *   別経路で描かれるので、片方だけ直すと古い値が残る。
     */
    installOfficePack: () => {
      void officeInstaller.installFromUrl().then(finishOfficePack);
    },
    // 🔴 やめられなかった(端末へ書き始めている / 走っていない)ときは理由を言う ── 押して無反応にしない
    cancelOfficeInstall: () => {
      if (officeInstaller.isRunning() && !officeInstaller.cancel()) showStatus(PACK_CANCEL_TOO_LATE_MESSAGE);
    },
    installOfficePackFromFile: (file) => {
      void officeInstaller.installFromZip(file, file.name).then(finishOfficePack);
    },
    /**
     * 🔴 **SQL の面で、手持ちのファイルを選んだ**(#854 段②)。
     *
     * ⚠ **憶えない**(user 裁定 2026-09-12)── ここでやるのは「合成の lid を
     *   発行して bytes を控え、いつもの選び方(`SET_SQL_SOURCE`)へ渡す」だけ。
     *   選んだ file をどこかへ書き残す処理は 1 行も無い(リロードすれば消える)。
     * ⚠ 開く手順・拡張子の判定・断り文は**添付を開くときと同じ 1 本の経路**
     *   (`store-effects.ts` の `REQUEST_SQL_GUEST_OPEN`)を通る。
     */
    pickSqlLocalFile: (file, add) => {
      // 🔴 置き換えるか足すかの分岐は `sql-local-file.ts` に在る(この file はどの test からも実行されない)
      pickSqlLocalFileInto(dispatcher, file, add === true);
    },
    removeOfficePack: () => {
      void officeInstaller.remove().then(finishOfficePack);
    },
    /**
     * 🔴 **Office の設定を初期状態に戻す**(#634)。⚠ 判断は
     * `office-profile.ts` に在る(ここは渡して、言うだけ)── `main.ts` は
     * どの test からも実行されない(CLAUDE.md 2026-08-08)。
     * ⚠ **描き直さない** ── 消したことで設定の面の見た目は 1 つも変わらない
     *   (このボタンは一式の状態でも profile の有無でも押せる)。結果は
     *   `showStatus` の 1 行で言う ── 押して無反応にしないのはそちらである。
     */
    resetOfficeProfile: () => {
      // ⚠ マクロ(IndexedDB)も同じ口で消す(#431 ②)── 実体は `OfficePackStore.dropMacros`
      showStatus(resetOfficeProfile(localStorage, officePack, announceOfficeProfileReset).message);
    },
    // 🎨 配色(P7b 段⑨c、user 指示「最初はライトとダークのみに」)。
    // ⚠ 属性は **`<html>`** に付ける ── `:root` の変数を上書きするため
    // ⚠ **ここだけが保存する** ── 起動時の適用は保存しない(review M-7)
    // ⚠ **一覧は 1 か所**(`THEMES`)。ここに `light | dark` のような
    // 別の一覧を書くと、テーマを足しても**黙って効かない**(実際に踏んだ)
    setTheme: (theme) => {
      if (isThemeChoice(theme)) chooseTheme(document.documentElement, theme);
    },
    /**
     * 📄 紙面(2026-08-08、user 裁定)。⚠ **一覧は 1 か所**(`PAGE_FORMATS`)。
     * 🔑 **描き直さない** ── 変わるのは `--read-w` の値だけで HTML は 1 文字も
     *   変わらないので、ブラウザが reflow する。描き直すと描いた DOM ごと差し替わり、
     *   **図が一度消えてから戻る**。
     *   ⚠ 図のラスタは #722 P2-11 以降**紙面ごとに焼き直される**(塊に左の余白が
     *   付いて焼き幅が変わる)── それは `ResizeObserver` が拾うので、ここは同じ。
     *   ⚠ ここは `setExternalImages` と**わざと違う** ── あちらは描いた HTML
     *   そのものが変わるので描き直しが要る。
     */
    setPageFormat: (format) => {
      if (isPageFormat(format)) choosePageFormat(document.documentElement, format);
    },
    /**
     * 🔴 **本文の置き場所**(#722、2026-09-08)。⚠ **描き直さない** ── 変わるのは
     *   トークン 2 つの値だけで、HTML は 1 文字も変わらない(紙面と同じ道)。
     */
    setProseAlign: (align) => {
      if (isProseAlign(align)) chooseProseAlign(document.documentElement, align);
    },
    /**
     * 🔴 **開く場所**(#826)。⚠ **描き直さない** ── 画面は 1px も変わらず、
     *   次に「中を見る」を押したときから効く(設定の説明文がそう約束している)。
     */
    setOpenPlace: (place) => {
      if (isOpenPlace(place)) chooseOpenPlace(place);
    },
    /**
     * 🔴 **アプリの開き方**(#884 段①)。⚠ **描き直さない** ── 画面は 1px も変わらず、
     *   次にタイルを押したときから効く(設定の説明文がそう約束している)。
     */
    setAppOpenTarget: (target) => {
      if (isAppOpenTarget(target)) chooseAppOpenTarget(target);
    },
    /**
     * ✏️ 編集の仕方(#104 第 2 弾)。⚠ **描き直さない** ── 編集の面は
     * 編集の入りでしか組まれず、開いている編集は壊さない(効くのは次から。
     * 設定の説明文がそう約束している)。判断(検証・保存)は store 側が持つ。
     */
    /**
     * 🔴 **グループを畳む / 開く**(#857 段④)。
     * ⚠ 畳みは**この端末の見え方**なので container に入れない(`pane-size` と同じ側)。
     * 🔑 保存へ書いてから**描き直す** ── 描画器は保存を指紋に入れているので、
     *   同じ state のままでも組み直る(`launcher.ts`)。
     */
    toggleAppGroup: (group) => {
      appGroupFold.toggle(group);
      browse.render(dispatcher.getState(), browseMode);
    },
    toggleAllAppGroups: (groups) => {
      appGroupFold.toggleAll(groups);
      browse.render(dispatcher.getState(), browseMode);
    },
    /**
     * 🔴 **グループの目印を選ぶ小窓**(#857 段②)。
     * ⚠ 並ぶ物は `TILE_ICON_CHOICES` が正本(タイルと**同じ 49 種**)── ここで
     *   選り分けない。器は「1 行選ぶ」の 1 本(`app-dialog.ts`)。
     */
    pickAppGroupIcon: (groupName, current) => pickAppGroupIconInApp(root, groupName, current),
    /**
     * 🔴 **ノートが N 枚増えることを、押す前に聞く**(#857 段③)。
     * ⚠ 聞くのは**初めての並べ替えのときだけ** ── 2 回目からは増えないので出ない。
     * 🔑 字は「何が起きるか」で書く ── 「番号を付けます」ではなく「ノートができます」。
     */
    /**
     * 🔴 **すべての群の並び順をやめてよいか聞く**(#857 段③、2026-09-13)。
     * ⚠ 押した見出し**以外**にも効くので、**範囲を字に出す** ── 戻すには
     *   「上へ / 下へ」を押し直すしかなく、何回押したかは user も憶えていない。
     */
    confirmResetAppGroupOrder: async (count) =>
      (await confirmInApp(
        root,
        `並べ替えをやめて、名前順に戻します。いま並べ替えている ${String(count)} つのグループが、まとめて名前順になります(押した見出しだけではありません)。`,
        { okLabel: 'すべて名前順に戻す', cancelLabel: 'やめる' },
      )) === 'ok',
    confirmAppGroupNotes: async (names) => {
      /**
       * ⚠ **名前を出す**(2026-09-13、動線レビュー D1)── 枚数だけだと
       *   「1 つ動かしただけなのに、なぜか複数のノートが増える」に見える。
       * ⚠ 長い一覧にしない ── 4 つまで並べて、あとは数で言う。
       */
      const listed = names.slice(0, 4).join(' / ');
      const rest = names.length > 4 ? ` ほか ${String(names.length - 4)} 件` : '';
      return (
        (await confirmInApp(
          root,
          `グループの並び順は、グループごとのノートに保存します。順番は全部のグループの位置がそろって決まるので、` +
            `まだノートの無い ${String(names.length)} つにも 1 枚ずつできます(${listed}${rest})。`,
          { okLabel: APP_GROUP_REORDER_OK_LABEL, cancelLabel: 'やめる' },
        )) === 'ok'
      );
    },
    setEditorMode: (mode) => {
      appEditorMode.setMode(mode);
    },
    /**
     * ✏️ **開いたら編集に入るか**(user 裁定 2026-08-18)。⚠ **描き直さない** ──
     * 効くのは次に「開く」を押したときからで、いま開いている面は壊さない
     * (設定の説明文がそう約束している)。判断も保存も store 側が持つ。
     */
    setOpenInEdit: (on) => {
      appOpenInEdit.setEnabled(on);
    },
    /**
     * ✏️🔒 編集権(#177 多重タブ)。⚠ 判断(誰が握っているか)は sync の実体
     * (StoreProxyHost / ProxyStoreClient)が持つ ── ここは渡すだけ。
     * `sync` は昇格で実体が替わるので、**呼ぶたびに読む**(closure に固定しない)。
     */
    acquireEditLock: editLockPort.acquireEditLock,
    releaseEditLock: editLockPort.releaseEditLock,
    /**
     * 🔗 添付の携帯参照 → **所有ノートへ飛ぶ**(#100 段②)。
     * 逆引きは storage worker(狭い判定 ── attachment の asset_key 等値)。
     * ⚠ 見つからないときは**黙らない**(整理済み等 ── 断りを出す)。
     */
    navigateAssetRef: (assetKey, what = '参照', ownerLid = null) => {
      // 🔴 判断は `deep-link.ts` の `openAssetOwner`(この file はどの test からも実行されない)。
      //    ノートを開く口は他のリンクと同じ `selectEntryOrExplain`(編集中の断り / 章の下書き / スマホ幅の本文ページ)
      void openAssetOwner({
        assetKey,
        ownerLid,
        what,
        assetKeyOf: async (lid) => {
          const body = (await client.request({ op: 'getBody', cid, lid })) as string | null;
          return body === null ? null : readAttachmentMeta(body).assetKey || null;
        },
        findOwner: async (key) =>
          ((await client.request({ op: 'findAssetOwner', cid, assetKey: key })) as { lid: string | null }).lid,
        open: (lid) => {
          selectEntryOrExplain(dispatcher, lid, 'この添付のノート', root, services);
        },
        fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
        errorText,
      });
    },
    /**
     * 🖼 外部の画像(2026-08-06、user 裁定「常にオン / 常に確認 / 常にオフ」)。
     * ⚠ 変えたら**いま開いているノートを描き直す** ── 描き直さないと、
     *   「常にオフ」にしても見ているノートの画像は出たままで、設定が嘘になる。
     * ⚠ state は動かないので dispatcher の通知は来ない ── ここで直接描く
     *   (`setBrowse` と同じ作法)。
     */
    setExternalImages: (mode) => {
      if (!appExternalImages.setMode(mode)) return;
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    /**
     * 🔴 **貼付で読み取る形**(user 指示 2026-08-25)。
     * ⚠ 知らない値は**捨てる**(判定は `isPasteSource` の 1 か所)── 画面を
     *   描き直す必要は無い(次に貼るときから効く)が、**設定画面の値は映す**。
     */
    /**
     * 🔴 **本文の素の電話番号を押せる字にするか**(#278 段②)。
     * ⚠ 保存だけでは**いま読んでいるノートは変わらない** ── 切り替えた人には
     *   「効かなかった」に見えるので、`setExternalImages` と同じく
     *   **描き直しまでが 1 組**である(CLAUDE.md §7「設定画面の値の同期」)。
     */
    setPhoneLinks: (on) => {
      appPhoneLinks.setEnabled(on);
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    /**
     * 🔴 **本文の `@日付` を押せる字にするか**(#1169)。⚠ `setPhoneLinks` と同じく
     *   **描き直しまでが 1 組**(保存だけでは、いま読んでいるノートが変わらない)。
     */
    setDateLinks: (on) => {
      appDateLinks.setEnabled(on);
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    /**
     * 🔴 **日付の右に「あとN日」を添えるか**(#1225)。⚠ 添え字は**描いた後に差す**だけなので、
     *   描き直さず**その場で付け直す / 外す**(読んでいる位置・図を動かさない)。
     */
    setRelativeDays: (on) => {
      appRelativeDays.setEnabled(on);
      syncRelativeDays(document);
    },
    /**
     * 🔴 **本文の色コードの左に色の見本を出すか**(#1224)。⚠ 見本は**描くときに焼く**ので、
     *   `setDateLinks` と同じく**描き直しまでが 1 組**(保存だけでは、いま読んでいるノートが変わらない)。
     */
    setColorSwatch: (on) => {
      appColorSwatch.setEnabled(on);
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    /**
     * 🔴 **リンク先のノートが無いリンクの点線**(#1174 段①)。⚠ `setPhoneLinks` と同じく
     *   **描き直しまでが 1 組**(保存だけでは、いま読んでいる本文の印が変わらない)。
     */
    setMissingLinks: (on) => {
      appMissingLinks.setEnabled(on);
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    /**
     * 🔴 **長いコード枠の最初の畳み / 文中の短いコードのコピー**(#1087)。⚠ `setMissingLinks` と同じく
     *   **描き直しまでが 1 組**(保存だけでは、いま読んでいる本文の見え方が変わらない)。
     */
    setCodeCollapse: (on) => {
      appCodeCollapse.setEnabled(on);
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    setPasteToast: (on) => {
      // ⚠ 描き直さない ── 効くのは次の貼り付け
      appPasteToast.setEnabled(on);
    },
    setInlineCodeCopy: (on) => {
      appInlineCodeCopy.setEnabled(on);
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    setInlineComplete: (on) => {
      // ⚠ 描き直さない ── 効くのは次に打つとき
      appInlineComplete.setEnabled(on);
    },
    setCurrentLine: (on) => {
      // ⚠ 描き直さない ── 効くのは次に caret が動くとき
      appCurrentLine.setEnabled(on);
    },
    setPdfReader: (on) => {
      // ⚠ 描き直さない ── 効くのは次に「別のウィンドウで見る」を押したとき
      appPdfReader.setEnabled(on);
    },
    setPasteSource: (id) => {
      if (!isPasteSource(id)) return;
      if (!appPasteSource.set(id)) return;
      center.render(dispatcher.getState());
    },
    /**
     * 🔴 **2 ペインの「留めた場所」**(#273 残件)。⚠ **端末の保存**である ──
     *   だから state を動かさない。⚠ 保存だけでは画面が変わらない
     *   (帯は state ではなく保存を読む)ので、**描き直しまでが 1 組**である
     *   (CLAUDE.md §7「設定画面の値の同期」と同じ形)。
     */
    toggleDualBookmark: (lid) => {
      appDualPrefs.toggleBookmark(lid);
      center.render(dispatcher.getState());
    },
    /**
     * 🔴 **下見を憶える**(#273 残件)。⚠ 効かせるのは reducer(`DUAL_SET_PREVIEW`)
     *   で、ここは**憶えるだけ** ── 描き直しは state が動いた分で起きる。
     */
    rememberDualPreview: (on) => {
      appDualPrefs.setPreview(on);
    },
    /** 🔴 **「中まで全部出す」を憶える**(#813 段②)。⚠ 効かせるのは reducer。 */
    rememberFilerFlatten: (on) => {
      appFilerFlatten.setEnabled(on);
    },
    /**
     * 🚩 フラグ(P11。user 指示 2026-08-07)。⚠ **設定ではない** ──
     * 開発者・パワーユーザー向けで、`foldWhen` の条件が来たら畳まれる。
     * ⚠ 保存は localStorage(裁定 Q6)。state には持たせない。
     */
    setFlag: (name, on) => {
      center.setFlag(name, on);
    },
    /**
     * 🔴 **タグの色を付ける / 外す**(#1457)。画面を先に動かし、書けなければ**戻して言う**
     * (黙って食い違わせない)。色の綴りの検めは `withTagColor`(`#rrggbb` だけ)。
     */
    setTagColor: (tag, color) => {
      const key = tagColorKey(tag);
      if (key === null) return;
      const before = currentTagColors();
      const next = withTagColor(before, tag, color);
      if (!next.ok) {
        showStatus(
          next.reason === 'limit'
            ? `色を付けられるタグは ${MAX_TAG_COLORS} 個までです。そのタグが付いたノートを開き、右のペインのタグの横の「色を外す」で使わない色を外してから付けてください`
            : 'この色は付けられません(#rrggbb の色だけ付けられます)',
        );
        return;
      }
      applyTagColors(document, next.list);
      void client
        .request({ op: 'putTagColor', cid, key, tag: normalizeTag(tag), color })
        .catch(() => {
          // ⚠ 古い写し(`before`)を戻さない ── その間に別タブが付けた色まで巻き戻す。正本を読み直す
          void reloadTagColors();
          showStatus('タグの色を保存できませんでした(保存されている色に戻しました)');
        });
    },
    resetFlags: () => {
      center.resetFlags();
    },
    /** 帯の「外部の画像をこのノートで読み込む」「外部の画像を読み込まない」。⚠ 設定は変えない。 */
    answerExternalImages: (allow) => {
      const lid = dispatcher.getState().selectedLid;
      if (!lid) return;
      if (!appExternalImages.answer(lid, allow ? 'allow' : 'deny')) return;
      // ⚠ 箱の申告は数え直す(許可すれば止まらなくなる / 拒否なら帯は消える)
      appExternalImages.forgetBlockedBoxes(lid);
      center.invalidateDetail();
      center.render(dispatcher.getState());
    },
    // 🔑 探し方の切替(P8 段⑤)。⚠ **state には持たせない** ── これは
    // 「どう探すか」という画面側の都合で、container のデータではない
    setBrowse: (mode) => {
      // ⚠ 妥当性の判定も **`browse-mode.ts` 1 か所**(着地前レビュー 記録)──
      //   ここに書き下すと、探し方を足したときに必ず取りこぼす
      if (!isBrowseMode(mode)) return;
      /**
       * 🔴 **アプリのタブを離れたら、並べ替えモードは終える**(#857 段①b-2)。
       * ⚠ **ここが唯一の口である** ── タブの押し / 行の改名の逃げ / タブへの
       *   ドラッグ / **アドレスの「引っ越した面」**(`deep-link.ts` の `MOVED_VIEWS`)、
       *   どれも最後はこの関数へ落ちる。⚠ 呼び側ごとに対で書かせると、
       *   4 本目(アドレス)のように**足した人が書き忘れた口**が静かに残る。
       * 🔑 判定そのものは `leaveLauncherIf`(`binder.ts`)1 本 ── ここは呼ぶだけ。
       */
      leaveLauncherIf(dispatcher, mode);
      browseMode = mode;
      // 🔴 手書き(#1448)は憶えない ── 次の起動で、描いていない空の面を開かない
      if (mode !== 'draw') appBrowseMode.set(mode); // 次に開いたときも同じ探し方で出す(#240 段⑤)
      markBrowse(mode);
      browse.render(dispatcher.getState(), mode);
      /**
       * 🔑 **中身を開いたときに集めるタブ**(アプリ / 予定 / 連絡先)。
       *
       * ⚠ **表は `browse-mode.ts` の 1 つ**(2026-09-09)── 直す前はここに
       *   `if (mode === '…')` を 3 本並べ、起動側(下の boot)には 1 本しか
       *   無かったので、**前回そのタブで閉じた user が起動直後に止まっていた**。
       * 🔴 **view を借りない**(P8 段⑱)── 中央の面を変える必要が無いのに
       *   `SET_VIEW_MODE 'launcher'` を撃っていたので、タブを切り替えただけで
       *   中央下の追記欄が消えていた。
       * ⚠ 前の一覧・束は消さない(読み直しの間に空白を出さない)。
       */
      const scan = browseScanOf(mode);
      if (scan !== null) dispatcher.dispatch({ type: scan });
      /**
       * 🔴 **面を畳むのは「わきの面」だけ**(2026-08-20。user 指示
       * 「カレンダーを利用するための導線が不足している」の調査で判明)。
       *
       * ⚠ 直す前は `viewMode !== 'detail'` で**一律に畳んで**いた。帰結は
       *   **閉ループ**である ── カレンダーは「ノートを先に選んでから日を押す」
       *   設計なのに、① 開く道はアプリタブのタイルだけ ② そこにノートの一覧は
       *   無い ③ 一覧へ行こうとタブを押すと**カレンダーごと閉じる**。
       *   つまり「カレンダーが開いていて、かつノート一覧が見えている」状態が
       *   **存在し得なかった** = 日付を付ける動線が実質塞がっていた。
       * 🔑 判定は既に在る(`isAsidePane`)── `SELECT_ENTRY` が
       *   「選んだら本文へ戻るか」を決めるのに**同じ関数**を使っている
       *   (`app-state.ts` の `leaveSettings`)。カレンダー / カンバン / 集計は
       *   「選択が面に留まる」側だと**既に決まっていた**のに、
       *   左のタブ経由だけがその意味論を破っていた(CLAUDE.md §7)。
       * ⚠ **帰り道は減る** ── これらの面では、タブを押しても本文へ戻らなくなる。
       *   残る帰り道は **`× 閉じる`** と `Alt+1`(⚠ #300 段③ で**タイルの
       *   再押下は帰り道ではなくなった** ── もう 1 枚窓が開く)。
       *   わきの面(設定 / フラグ / ヘルプ / 2 ペイン)は今までどおり畳む。
       */
      // 🔑 畳むときも `open-view.ts` を通す ── この file から `SET_VIEW_MODE` を
      //    直に撃たない、を**例外なし**の規則にしておく(例外を 1 つ許すと、
      //    次に足す人が「これも例外」と読む)
      if (isAsidePane(dispatcher.getState().viewMode)) openView(dispatcher, 'detail');
    },
    /**
     * 📣 起動したときのお知らせ(P11 段⑤)。
     *
     * 🔴 **中身は `announce.ts` に取り出してある**(2026-08-08、変異試験の指摘)──
     * この file は**どの test からも実行されていない**ので、ここへ直書きすると
     * 「設定を切っただけの user を既読にする」型の取り違えが**全 test 緑のまま**
     * 出荷される(実際に変異で確かめた)。
     * ⚠ 映し直しだけは主語がここ(`center`)なので、注入して渡す。
     */
    ...announceServices(announce, appNoticeStore, () =>
      // ⚠ 器は 1 度しか組まないので、映さないと古い値が見える
      //    (CLAUDE.md「設定画面の値の同期」)
      center.render(dispatcher.getState()),
    ),
    // 🔄 新しい版へ交代する(P7 段⑤)。⚠ 頼むだけ ── 再読込は交代が済んでから
    applyUpdate: () => updatePrompt.apply(),
    // ⚠ 見送っても待機中の worker は残るので、次に開いたときに再び出る
    dismissUpdate: () => updatePrompt.dismiss(),
    // 保存していない編集が残っているときの 1 行(#1376)。⚠ 頼むだけ ── 判断は `draft-offer.ts`
    restoreDraft: () => draftOfferRef?.restore(),
    discardDraft: () => draftOfferRef?.discard(),
    // 📤 バックアップ書出し(P6d)。⚠ **asset gate の内側** ── 書出し中に添付が
    // 掃除されると「meta はあるが bytes が無い」を掴んで欠けたアーカイブができる
    exportArchive: () => void runExport('archive'),
    exportHtml: () => void runExport('html'),
    // 🔴 配布パッケージ(#2098 後半)── 全体・選んだノート・フォルダの 3 つの入り口が同じ `runExport` を通る
    exportSite: () => void runExport('site'),
    exportSelectionSite: (lids) => void runExport({ selection: lids, as: 'site' }),
    exportFolderSite: (lid) => void runExport({ entryLid: lid, as: 'folder-site' }),
    exportMarkdown: () => void runExport('markdown'),
    // 🔴 PC のフォルダへ 1 度だけ(#1455 (b))。⚠ 無いブラウザではボタンごと出ない
    // 🔴 選ぶウィンドウは asset gate の**外**(`createMarkdownFolderFlow`)。書くところだけ gate に入る
    exportMarkdownFolder: (() => {
      const picker = windowFolderWritePicker();
      if (!picker) return () => {};
      const flow = createMarkdownFolderFlow(dispatcher, picker, (root) => runExport({ mdFolder: root }));
      return () => void flow();
    })(),
    /**
     * 🔴 **可搬単一 HTML**(#400 段④)。⚠ 「閲覧用 HTML」とは別の口である ──
     *   あちらは読むだけ、こちらは**アプリごと 1 枚**(続きが書ける)。
     */
    /**
     * 🔴 **貼付でどの形を読むか / 何が届いたかを出すか**(user 指示 2026-08-25)。
     * 🔑 **設定と flag は対**である ── 判定そのものは
     *   `features/markdown/paste-source.ts` の 1 か所に在り、ここは配線だけ。
     */
    pasteSource: () => appPasteSource.get(),
    pasteInspect: () => appFlags.isOn(FLAG_PASTE_INSPECT.name),
    leaveMessage: (m) => appMessagePost.post(m),
    exportPortable: () => void runExportPortable(),
    // 🔴 選ばれた PKC2 の HTML を読んで、その `#pkc-data` を PKC3 のノートで入れ替えて書き出す(台帳 #1416)
    exportPkc2Html: (file) =>
      void file
        .text()
        .then((html) => runExport({ pkc2Html: html }))
        .catch((e: unknown) =>
          dispatcher.dispatch({ type: 'OP_FAILED', error: `選んだファイルを読めませんでした: ${errorText(e)}` }),
        ),
    // 🔴 一覧で選んだ N 件(と参照先・添付・祖先フォルダ)だけの PKC3 入り HTML(#1038 A2)
    exportSelectionPortable: (lids) => void runExportPortable(lids),
    exportEntry: (lid) => void runExport({ entryLid: lid }),
    exportSelectionHtml: (lids) => void runExport({ selection: lids, as: 'html' }),
    exportSelectionArchive: (lids) => void runExport({ selection: lids, as: 'archive' }),
    // 🔴 **このノートを、相手が開けるだけの 1 枚にする**(#491)
    exportEntryHtml: (lid) => void runExport({ entryLid: lid, as: 'html' }),
    // 🔴 **本文そのままの 1 つの .md**(#1440)── 入口は右クリック・右の列・「操作を探す」
    exportEntryMarkdown: (lid) => void runExport({ entryLid: lid, as: 'markdown' }),
    // 🔴 メールに貼れる下書き(#1459 段②)── 読み口・待ち・知らせは書き出しと同じ `deps` を通る
    copyEntryMail: (lid) => void runExport({ entryLid: lid, as: 'mail' }),
    exportEntrySrt: (lid) => void runExport({ entryLid: lid, as: 'srt' }),
    /**
     * 🔴 **このノートを別の窓で開く**(#685 段②、user 裁定 2026-09-04)。
     *
     * 🔑 **`openViewTile` と同じ仕掛けに乗せる**(合図 / 退避 / `noopener`)──
     *   2 か所に別々の「窓を開く作法」を作らない(CLAUDE.md §7)。違うのは
     *   ①`view` を渡さない(面ではなくノートを開く)②退避先が無い
     *   (そのノートは**もう画面に在る**ので、中央の面へ逃がす意味が無い)。
     * ⚠ **押した行のノート**を連れて行く(`selectedLid` ではない)── ⋯ は
     *   行から開くので、選ばれている物と違うことがある。
     */
    /**
     * 🔴 **予定を「週」で、別のウィンドウに開く**(#855 段 A-2)。左の列は狭く 7 日を並べられない。
     * ⚠ 組み込みタイルと**同じ仕掛け**(`openViewTile`)── 窓が出なかったときは左の列の見せ方を変えず、
     *   理由だけ出す(退避しない)。**同期に呼ぶ**(`window.open` は gesture の中でしか通らない)。
     */
    openScheduleWindow: (mode, day) =>
      // 🔴 同じ週の窓が開いているなら、開かずに前に出す(#855)── 判断は `openOrRaiseWeekWindow`
      void openOrRaiseWeekWindow({
        // 🔑 週は週の最初の日、月は今月で台帳を引く(新しく開く月の窓は今月から始まる)
        key:
          mode === 'week'
            ? weekWindowKey(day, todayKey(), appScheduleWeekStart.get())
            : monthWindowKey(null, todayKey()),
        whereIs: (k) => scheduleRegistry.whereIs(k),
        raise: (k) => scheduleRegistry.raise(k),
        reserve: (k) => scheduleRegistry.reserve(k),
        release: (k) => scheduleRegistry.release(k),
        notice: (message) => dispatcher.dispatch({ type: 'OP_NOTICE', message }),
        now: () => Date.now(),
        open: () =>
          openViewTile(
            dispatcher,
            cid,
            'schedule',
            (m) => services.setBrowse?.(m),
            focusSearch,
            { mode, day },
          ),
      }),
    /**
     * 🔴 **左の一覧で絞っている語のまま、探す面を別のウィンドウで開く**(#2216 の 5)。
     * ⚠ 組み込みタイルと**同じ仕掛け**(`openViewTile`)── 窓が出なかったときの退避は左の欄に焦点
     *   (語はもう左の欄に入っている)。**同期に呼ぶ**(`window.open` は gesture の中でしか通らない)。
     */
    openSearchWindow: (query) =>
      void openViewTile(dispatcher, cid, 'search', (m) => services.setBrowse?.(m), focusSearch, undefined, undefined, query),
    openNoteWindow: (lid, find) => {
      /**
       * 🔴 **同じノートの 2 枚目は作らない**(user 裁定 2026-09-04)。
       * ⚠ 判定は**同期**(台帳は放送で先に埋まっている)── ここで待つと
       *   `window.open` が gesture の外へ落ちる。
       * ⚠ 字で「前に出しました」とは**言わない** ── 前に出るかは実測できていない。
       */
      const where = noteRegistry.whereIs(lid);
      // 🔴 頼んだ直後の 2 度目は新しく開く(#1087)── 判断は `decideNoteOpen`(週・月の窓と同じ規則)
      const decision = decideNoteOpen(where, lid, Date.now());
      if (decision !== 'open') {
        // ⚠ **この窓が出している**なら、前に出す相手が居ない(いま見ているのがそれ)
        if (decision === 'raise') noteRegistry.raise(lid, find);
        // 🔑 この窓が出しているなら、前に出す相手が居ない ── ここで塗って送る(#1102 段①)
        else if (find !== undefined) jumpFromRaise?.(find);
        // 🔑 字は `deep-link.ts`(#690 I3 ── 別の窓なら**その窓の題名**を添える。
        //    形は `windowTitleFor` と同じなので、タスクバーの字でそのまま探せる)
        dispatcher.dispatch({
          type: 'OP_NOTICE',
          message:
            decision === 'here'
              ? NOTE_OPEN_HERE_MESSAGE
              : noteOpenElsewhereMessage(
                  WINDOW_TITLE_BASE,
                  dispatcher.getState().entryMetas.get(lid)?.title ?? null,
                ),
        });
        return;
      }
      // 🔴 **見込みを先に載せる**(着地前レビュー ⚠7)── 窓が名乗るのは boot の後なので、
      //    2 度押しの間は台帳が空である
      noteRegistry.reserve(lid);
      syncExternalTabs?.();
      void openViewInWindow(null, {
        // ⚠ `noopener` で開く ── 別プロセスになり、閉じれば常駐が還る。
        //    🔴 **付箋は細い窓で出す**(user 裁定 2026-09-04)── 口は
        //       `view-window.ts` の 1 つで、寸法とずらす位置もそちらが持つ
        open: openNoteWindowUrl,
        baseUrl: currentBaseUrl,
        selected: () => ({ containerId: cid, lid }),
        // 🔴 「探す」で当たった語を連れて行く(#1102 段①)── 開いた窓が本文の当たった所へ送って塗る
        ...(find === undefined ? {} : { find }),
        newToken: makeViewWindowToken,
        waitForOpen: waitForViewWindow,
        // ⚠ 付箋に退避先は無い ── `view === null` のとき呼ばれない
        openInPane: () => false,
        hasPaneHome: () => false,
        fail: (error) => dispatcher.dispatch({ type: 'OP_FAILED', error }),
        // 🔴 押した瞬間に返事をする(#685 動線レビュー 欠陥 7)── 付箋には
        //    退避先が無いので、塞がれた回は**無反応 2.5 秒だけ**が残る
        /**
         * 🔴 **消すのは自分が出した字のときだけ**(2026-09-04、smoke が教えた)。
         * ⚠ 直す前は、1 枚目が開けた瞬間の `notify('')` が、
         *   **その間に 2 度押しで出た「すでに別のウィンドウで開いています」を消して**
         *   いた ── user は理由を読む前に字が消える。
         */
        notify: (message) => {
          if (message === '' && dispatcher.getState().notice !== VIEW_WINDOW_OPENING) return;
          dispatcher.dispatch({ type: 'OP_NOTICE', message });
        },
        // ⚠ 開けなかったら見込みを外す(次の 1 押しで開けるように)
      }).then((where) => {
        if (where !== 'window') {
          noteRegistry.release(lid);
          syncExternalTabs?.();
        }
      });
    },
    focusNoteWindow: (lid) => {
      if (noteRegistry.whereIs(lid) !== 'other') return false;
      // ⚠ 開き途中(予約だけで窓がまだ名乗っていない)は頼めない ── false を返して普通に有効にさせる
      if (!noteRegistry.raise(lid)) return false;
      // 消えた窓(答えが無い)の印は、点呼の待ちが切れた後に外す
      window.setTimeout(() => syncExternalTabs?.(), ANSWER_MS + 100);
      return true;
    },
    /** 🔴 このフォルダと配下をまとめて書き出す(#399 ①)。 */
    exportFolder: (lid) => void runExport({ entryLid: lid, as: 'folder' }),
    /**
     * 🔴 このノートを Word で書き出す(#187 段①)。⚠ **asset gate の内側**で回す
     * ── 画像は段②で入るので、そのとき掃除と競らないように今から内側に置く。
     */
    exportEntryDocx: (lid) => void runExport({ entryLid: lid, as: 'docx' }),
    /**
     * 🔴 このノートを PowerPoint で書き出す(#187 段⑤)。⚠ Word と**同じ道**を通る
     * ── 本文の読み方も画像の入れ方も同じで、違うのは組み立て器だけである。
     */
    exportEntryPptx: (lid) => void runExport({ entryLid: lid, as: 'pptx' }),
    /**
     * 🔑 紙に出す(#187)。⚠ **ここは配線だけ** ── 待つ / 断る / 面を戻すの
     *   判断は `print-note.ts` に在る(`main.ts` は test から 1 度も実行されない)。
     */
    printNote: (lid) =>
      void printNote(
        {
          getState: () => dispatcher.getState(),
          dispatch: (a) => dispatcher.dispatch(a),
          onState: (cb) => dispatcher.onState(cb),
          notify: (message) => showStatus(message),
          // 🔴 刷り終えたら(印刷の画面が閉じたら)、刷るために開けた折りたたみと明るくした図を戻す(#1163 依頼 232 / 234)
          // 🔴 戻すのは印刷の画面が閉じてから(#2131。`afterprint` 起点 ── 判断は `printUntilClosed`)
          print: () => {
            printRun += 1;
            return printUntilClosed(window).finally(() => {
              printRestore?.();
              printRestore = null;
            });
          },
          embedsLoading: printEmbedsLoading,
          prepare: printPrepare,
        },
        lid,
      ),
    /**
     * 🔴 **印刷イメージを画像にする 2 つ**(#2132)。⚠ **ここは配線だけ** ── 断る / 待つ / 選ぶ / 届けるの判断は
     *   `export-note-image.ts`、描くのは `note-image-raster.ts`。用意(折りたたみ・明るい図)は PDF と同じ 2 つ。
     */
    copyEntryImage: (lid) => void runNoteImage(lid, 'copy'),
    exportEntryPng: (lid) => void runNoteImage(lid, 'png'),
    /**
     * 🔑 図 1 枚をベクタで書き出す(P8 段⑦)。
     * ⚠ **asset gate の外**でよい ── store も添付も触らず、原文から焼き直すだけ。
     * ⚠ 画面の PNG キャッシュは使わない(user 指示: 書き出しはベクタ)。
     */
    exportDiagram: (source, index, diagramLid) => {
      // 🔑 図の載っているノート(押した所から引いた lid)を優先する ── 章の別ウィンドウ・留めた枠の
      //    図に、本体で**いま選んでいる**ノートの題名を付けない(#1044 段4 着地前レビュー)
      const lid = diagramLid ?? dispatcher.getState().selectedLid;
      const title = (lid ? dispatcher.getState().entryMetas.get(lid)?.title : '') || '図';
      // ⚠ **Promise を返す**(P8 段⑬ review M-3)── 押した側が待ちを出せるように。
      //    投げない(失敗は OP_FAILED で可視化する)ので、呼び側は finally だけでよい
      return (async () => {
        try {
          // ⚠ 画面と**同じ配色**で起こす(見えている図と落ちる物の色を違えない)
          const svg = await renderToSvg(source, readPalette());
          // ⚠ mermaid は `<?xml?>` を付けない ── 素の `<svg>` でも image/svg+xml で
          // ブラウザは開ける。ここで宣言を足すと二重宣言の壊れた形になりうる
          const name = diagramFileName(title, index);
          downloadBlob(name, new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
          // 🔴 落とした名前を返す ── 押した側が「保存しました」と言う(#1163 依頼 101-3)
          return name;
        } catch (e) {
          // 黙って何も起きないのが一番悪い ── 失敗も可視で終える
          dispatcher.dispatch({
            type: 'OP_FAILED',
            error: diagramExportErrorText(e),
          });
        }
      })();
    },
    // 破壊的操作(削除)を止めるための観測点(P6f review M-2)
    busy: () => withAssetGate.busy,
    purgeOrphanAssets: () =>
      void withAssetGate(async () => {
        try {
          // editing 中は draft が disk と違う参照を持ちうる ── ready 限定で可視ブロック
          /**
           * 🔴 **章の欄が開いている間も断る**(#1044 段2 5巡目の修理、U4)。
           * ⚠ 直す前は `phase !== 'ready'` だけを見ていた ── 章の欄は `phase` を
           *   `ready` のまま保つので素通りしていた。理由は上と同じ(下書きが disk
           *   と違う参照を持ちうる)ので、`import-markdown.ts`(S3)と同じ判定
           *   (`hasUnsavedTyping`)に揃える(§7)。`phase !== 'ready'` は
           *   `initializing` / `error` の backstop として残す。
           */
          const state = dispatcher.getState();
          if (hasUnsavedTyping(state)) {
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error:
                state.phase === 'editing'
                  ? `${phaseBlockReason(state.phase)}整理してください`
                  : SECTION_DRAFT_NOTE,
            });
            return;
          }
          const phase = state.phase;
          if (phase !== 'ready') {
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error: `${phaseBlockReason(phase)}整理してください`,
            });
            return;
          }
          /**
           * 🔴 **他のタブの編集も見る**(#253)。自タブの `phase` は**自タブの
           * ことしか言わない** ── 別のタブが編集中に貼った画像は、bytes は在るのに
           * 参照が**未保存の欄の中**にしか無く、走査からは「使っていない」に見える。
           * ⚠ 本体タブと話せないときは `unknown` ── **断るが、文言を分ける**
           *   (「他のタブで編集中」と言うと、存在しないタブを探させる)。
           */
          const editingBefore = await editingElsewhere();
          if (!editingBefore.ok) {
            dispatcher.dispatch({ type: 'OP_FAILED', error: editingBefore.reason });
            return;
          }
          await runExplicitPurge({
            ports: {
              listMetas: () =>
                client.request({ op: 'listAssetMetas', cid }),
              listBlobKeys: () => blobs.listKeys(cid),
              /**
               * 🔴 **どの器にも属さない bytes を拾う**(#260)。
               *
               * key は `${cid}:${assetKey}` で、`listKeys` は自分の接頭辞しか
               * 見ない。cid が端末ごとの採番になったので、**もう存在しない器**の
               * bytes が誰の候補にも載らなくなった(OPFS を取れず `:memory:` に
               * 落ちた回の器は、次の起動には残らない)。
               *
               * ⚠ **生きている器は DB に聞く。`[cid]` で代用しない** ── 将来
               *   器が増えたとき、掃除が**他の器の bytes を消す**形になる。
               * 🔑 **1 件も返らなかったら何もしない** ── 器の一覧を取り
               *   損ねた回に「全部が残骸」と読むと、user の添付を全部消す。
               *   誤差はこの向きにだけ倒す(§7)。
               */
              listStrayBlobs: async () => {
                /**
                 * ⚠ **旧ビルドの本体はこの op を知らない**(#286)。
                 * 落ち方は「機能が減る」側へ ── 残骸を拾えないだけで、
                 * 整理そのものは今までどおり動かす。
                 */
                let cids: string[];
                try {
                  cids = (await client.request({ op: 'listContainerIds' })).containers.map(
                    (c) => c.cid,
                  );
                } catch (err) {
                  if (!isUnknownOpError(err)) throw err;
                  return [];
                }
                return strayBlobKeys(await blobs.listAll(), cids, isDurableVfs(liveVfs ?? init.vfs));
              },
              deleteStrayBlob: (storeKey: string) => blobs.deleteStoreKey(storeKey),
              /**
               * 🔴 **まだ保存していない字の中の参照も「使っている」に数える**(#1087、添付の見直し。`withPendingRefs`)──
               *   追記欄に貼って送っていない画像と、端末に残った編集の控え。
               * ⚠ 控えを読めなければ整理を止める(投げる)── 読めないまま消すと、控えの中の画像を消しうる。
               */
              scanReferenced: withPendingRefs(
                async (candidates: string[]) =>
                  (
                    await client.request({
                      op: 'scanAssetRefs',
                      cid,
                      candidates,
                    })
                  ).referenced,
                async () => [
                  ...appendBox.pendingTexts(),
                  ...(await draftStore.list(cid)).map((r) => r.body),
                ],
              ),
              deleteBlob: (key: string) => blobs.delete(cid, key),
              deleteMeta: async (key: string) => {
                await client.request({ op: 'deleteAssetMeta', cid, key });
              },
            },
            // ⚠ confirm の**後**にもう一度見る(TOCTOU)── 自タブと他タブの両方
            isReady: async () => {
              /**
               * 🔴 **章の欄が確認の間に開いても中止する**(#1044 段2 5巡目の修理、U4)。
               * ⚠ 直す前は `phase !== 'ready'` だけ ── 上の門と同じ理由・同じ
               *   gap(章の欄は `phase` を動かさない)なので、TOCTOU の再検査
               *   側も揃える(`hasUnsavedTyping` は `phase === 'ready'` かつ
               *   `sectionDraft !== null` の回も真になる ── `||` で足すだけでよい)。
               */
              const state = dispatcher.getState();
              if (hasUnsavedTyping(state) || state.phase !== 'ready')
                return { ok: false, reason: '編集が始まったため中止しました' };
              return editingElsewhere();
            },
            // ⚠ **知らせるほうは捨てない** ── 走査は worker で数秒かかるので、
            //    その間に別の確認が開いていることがある(器が順番に出す)
            ask: (msg) => ask(msg, { okLabel: '使われていない添付を消す', danger: true }),
            tell,
            post: (m) => appMessagePost.post(m),
          });
        } catch (e) {
          dispatcher.dispatch({
            type: 'OP_FAILED',
            error: `添付の整理に失敗しました: ${errorText(e)}`,
          });
        }
      }),
  };
  bindActions(root, dispatcher, services);
  // html sandbox iframe の高さ追従。1 listener が message 内 id で iframe を
  // 特定するので boot で 1 回だけ張る(規約 ── 多重 install ガードは無い)。
  // ⚠ 別 document の surface(Viewer popup 等、P3-8)には効かない ── その
  // document ごとに再結線が要る(PKC2 で entry-window が高さ 0 のままだった教訓)
  installHtmlSandboxResizer();
  // 🔑 ノートに埋め込んだウィジェットのテーマ配信と保存の受け口(PR-07)。配色の見張りは箱が来てから付く
  installWidgetBridge();
  /**
   * 🔴 **ウィジェットとノートの本文をつなぐ口**(PR-08)── 同じノートのデータの読み取り(前書き・表)と、
   *   親のボタン(「ノートへ保存」/「状態を初期化」)からの本文の書込。
   * ⚠ 読ませる本文は**読む面で開いているノート 1 件**(`openBody`)だけ。書込は `SET_WIDGET_STATE` → `REQUEST_BODY_REWRITE`
   *   の 1 本で、別のタブ・ウィンドウがそのノートを編集中なら断る(他の本文の書換と同じ門)。
   */
  const widgetWrite = (lid: string, act: () => void, refused: () => void = () => undefined): void => {
    void editedElsewhereReason(dispatcher, editLockPort, lid)
      .then((why) => {
        if (why !== null) {
          dispatcher.dispatch({ type: 'OP_FAILED', error: why });
          refused();
          return;
        }
        act();
      })
      .catch(() => {
        refused();
        dispatcher.dispatch({
          type: 'OP_FAILED',
          error: 'ウィジェットの状態を書けませんでした(別のタブの編集を確かめられませんでした)。もう一度押してください',
        });
      });
  };
  setWidgetNoteHost({
    bodyOf: (lid) => {
      const ob = dispatcher.getState().openBody;
      return ob !== null && ob.lid === lid ? ob.body : null;
    },
    writeBlockReason: (lid) => {
      const b = bodyWriteBlockReason(dispatcher.getState(), lid);
      return b === null ? null : blockedWithSuffix(b, 'もう一度押してください');
    },
    saveState: (lid, widgetId, state) =>
      widgetWrite(lid, () => dispatcher.dispatch({ type: 'SET_WIDGET_STATE', lid, widgetId, state })),
    /**
     * 🔴 消せたかを返す(レビュー指摘)── 断られた・書けなかった回は、端末の保存を元に戻させる
     *   (端末だけ消えて、本文のブロックが残る食い違いを作らない)。
     * 消せた = 開いている本文からブロックが無くなった。断った = 別のタブの編集中 / 書込の失敗の知らせ(`error` が変わった)。
     * ⚠ どちらも見えないまま時間が過ぎた回(別のノートへ移った等)は「消せた」扱い ── 書けた本文に古い値を戻さない。
     */
    removeState: (lid, widgetId) =>
      new Promise<boolean>((resolve) => {
        let done = false;
        let off: () => void = () => undefined;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (ok: boolean): void => {
          if (done) return;
          done = true;
          off();
          if (timer !== null) clearTimeout(timer);
          resolve(ok);
        };
        const gone = (): boolean => {
          const ob = dispatcher.getState().openBody;
          return ob !== null && ob.lid === lid && !hasWidgetStateBlock(ob.body, widgetId);
        };
        widgetWrite(
          lid,
          () => {
            const errBefore = errorMark(dispatcher.getState());
            off = dispatcher.onState((st) => {
              if (gone()) finish(true);
              // 🔴 同じ字の断りの 2 回目も失敗と読む(#2259 段ウ)
              else if (newErrorSince(st, errBefore) !== null) finish(false);
            });
            timer = setTimeout(() => finish(true), 10_000);
            dispatcher.dispatch({ type: 'SET_WIDGET_STATE', lid, widgetId, state: null });
            if (gone()) finish(true);
          },
          () => finish(false),
        );
      }),
    fail: (message) => dispatcher.dispatch({ type: 'OP_FAILED', error: message }),
    // 🔑 単体の HTML のファイル名・題名(#2090)── 題名は一覧の控え(`entryMetas`)から引く(本文を読まない)
    titleOf: (lid) => dispatcher.getState().entryMetas.get(lid)?.title ?? null,
    /**
     * 🔴 ウィジェットの「このノートへ添付」(#2097)── 添付ボタン・貼付と同じ正規の経路(`attachFiles`)を、
     *   取り込みの門(`withAssetGate`)を通して呼ぶ。⚠ 門が塞がっていれば門が理由を言って断る(`false`)。
     */
    attachFile: async (lid, file) => {
      /**
       * 🔴 **本当に添付できたかで答える**(レビュー指摘)── `attachFiles` は断り・失敗を知らせで言って正常に終わるので、
       *   門をくぐっただけで `true` を返すと、箱は「添付できた」と思い込む。添付ノートが増えたか、
       *   そのノートの本文の添付の参照が増えたか(同じ中身の添付を使い回した回)で決める。
       */
      const st0 = dispatcher.getState();
      const metasBefore = new Set(st0.entryMetas.keys());
      const refsOf = (): number => {
        const ob = dispatcher.getState().openBody;
        return ob !== null && ob.lid === lid ? widgetNoteAssetKeys(ob.body).length : -1;
      };
      const refsBefore = refsOf();
      let ran = false;
      await withAssetGate(async () => {
        ran = true;
        await attachFiles(dispatcher, attachDeps, [file], '', undefined, lid);
      });
      return ran && widgetAttachLanded(metasBefore, dispatcher.getState().entryMetas, refsBefore, refsOf());
    },
    // 🔴 そのノートの添付だけ(本文が使っている添付と、添付ノート自身のファイル)。判断は `widget-note-assets.ts`
    listNoteAssets: (lid) =>
      listWidgetNoteAssets(
        {
          bodyOf: (l) => {
            const ob = dispatcher.getState().openBody;
            return ob !== null && ob.lid === l ? ob.body : null;
          },
          nameOf: async (assetKey) =>
            ((await client.request({ op: 'findAssetOwner', cid, assetKey })) as { name: string | null }).name,
          // ⚠ bytes は読まない ── IDB の Blob は大きさと種類だけ先に分かる
          blobInfo: async (assetKey) => {
            const blob = await blobs.get(cid, assetKey);
            return blob ? { size: blob.size, type: blob.type } : null;
          },
        },
        lid,
      ),
    readAssetBlob: async (key) => (await blobs.get(cid, key)) ?? null,
  });
  /**
   * 🔴 **箱が「外部画像を止めた」と言ってきたら帯を出す**(2026-08-06)。
   *
   * 箱の中身は script なので、外部画像を出すかは**描く前には判らない** ──
   * 実際に CSP が止めた瞬間だけが確かな材料である。これが無いと「常に確認」で
   * 箱の画像を**同意する手段が無い**(聞く材料が無いので帯が出ない)。
   * ⚠ どのノートの箱かは **いま選んでいるノート**で決める ── 箱は選択中の
   *   ノートの本文にしか居ない(別ノートの箱は DOM に無い)。
   *
   * 🔴 **画像以外(`kinds`)もそのまま渡す**(#528 段③、2026-08-28)。
   *   ⚠ 外部の JavaScript / CSS / `fetch` は**同意で開けられない**ので帯には
   *     しないが、**止めたことは言う**(でないと CDN 前提の中身が真っ白になり、
   *     理由が画面のどこにも無い)。⚠ この中継が種別を落としても、
   *     受け側が optional なら tsc は黙る ── だから必須引数にしてある。
   */
  installHtmlSandboxBlockedReporter((iframe, blocked, kinds) => {
    // 🔑 添付 HTML ウィジェットの案内帯(#2090 ②)を先に出し、残りだけ一般の案内へ ── 判断は `routeWidgetBlocked`
    const rest = routeWidgetBlocked(iframe, kinds);
    const lid = dispatcher.getState().selectedLid;
    if (lid && (blocked > 0 || rest.length > 0)) center.noteBlockedBox(lid, blocked, rest);
  });
  /**
   * 🔴 **最近開いたノートを憶える**(#215 残り①)。⚠ 判断は
   *   `opened-effects.ts` が持つ ── この file はどの test からも実行されない
   *   (CLAUDE.md §2)ので、ここは**繋ぐだけ**にする。
   */
  appOpenedStore.scopeTo(portable === null ? null : portable.bundle.id);
  connectOpenedEffects(dispatcher);
  /**
   * 🔴 **DuckDB は「使うときだけ」載る**(#682 段②。user 裁定 2026-09-15)。
   * ⚠ ここで作るのは**取っ手だけ** ── 実体(35MB)は、最初に押されるまで取りに行かない。
   * 🔑 しばらく使わなければ自分で畳んで記憶を返す(`DuckDbLease`)。
   * ⚠ **判断は渡さない** ── 目録を検めるのも、写してから塞ぐ順番も、畳む規律も
   *   `duckdb-runner.ts` が持つ(この file はどの test からも実行されない ── §2)。
   * ⚠ **一式を端末へ置く導線(設定画面)は今回の範囲外**(#682 段③b)── ここで
   *   作る `DuckDbPackStore` は「もし入っていれば読む」だけの受け口であり、
   *   まだ何も入れる口を配っていないので、いまは常に同一オリジンへ `fetch` する
   *   経路のまま変わらない。判断(揃っているかの検め・貸す/貸さない)は
   *   `duckdb-pack-store.ts` の `lendInstalledPack()` に寄せてある。
   */
  const duckDbPackStore = new DuckDbPackStore();
  const storePort = createStorePort(client, cid);
  const openSqliteExport = storePort.openSqliteExport;
  const exportSqliteTable = storePort.exportSqliteTable;
  const closeSqliteExport = storePort.closeSqliteExport;
  const duckDbRunner = new DuckDbRunner({
    fetchText: async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      return res.text();
    },
    open: (urls) => openDuckDb(urls),
    lendInstalled: () => duckDbPackStore.lendInstalledPack(),
    /**
     * 🔴 **`.sqlite` を DuckDB で引くとき、行を読むのは storage worker**(#682 段④d)。
     * ⚠ DuckDB の器の中では `ATTACH` が bytes を読めない(実測)── 表を NDJSON に写して渡す。
     *   判断(天井・BLOB・型・1 表ずつ写す順番)は `sqlite-ndjson.ts` と `duckdb-runner.ts` が持つ ── この file は渡すだけ
     *   (どの test からも実行されない ── CLAUDE.md §2)。
     * ⚠ 口が無い worker(古い版が残った端末)では、渡さない版と同じく runner が理由を言って断る。
     */
    ...(openSqliteExport === undefined ||
    exportSqliteTable === undefined ||
    closeSqliteExport === undefined
      ? {}
      : {
          exportSqlite: async (image) => {
            const opened = await openSqliteExport(image);
            return {
              tables: opened.tables,
              views: opened.views,
              ftsTables: opened.ftsTables,
              table: (name, max) => exportSqliteTable(opened.session, name, max),
              close: async () => {
                await closeSqliteExport(opened.session);
              },
            };
          },
        }),
  });
  /**
   * 🔴 **本文に埋め込んだ SQL(` ```sql embed `)を引く口を差す**(#1223)。
   *
   * ⚠ 判断は `sql-embed-hydrate.ts` が持つ(字の門・上限・直列・断り文)── ここは**繋ぐだけ**
   *   (この file はどの test からも実行されない ── CLAUDE.md §2)。
   * 🔴 **書込の後ろへ並んでから引く**(`settled()`)── 保存した直後に引くと、worker は
   *   まだ新しい本文(csv の表)を書き終えておらず、**古い答えが出て、同じ本文のうちは
   *   そのまま残る**(鮮度は本文で決まる)。⚠ 待つのは書き出し・バックリンクと**同じ 1 本**。
   */
  /**
   * 🔴 **ノート内の仮想ビュー(` ```sql view= `)を評価する口**(#2115 PR-3)。⚠ 判断(計画・キャッシュ・断り文)は
   *   `dataflow-engine.ts` ── ここは繋ぐだけ。評価は worker の使い捨て `:memory:`(主の DB には触れない)。
   * ⚠ 添付の bytes は IDB の blob から読み、worker へ渡したらこちらには残さない(ObjectURL も作らない)。
   */
  setDataflowRunner(async (input) => {
    await storeEffects?.settled();
    const run = storePort.runNoteDataflow;
    if (!run) throw new Error('このタブの PKC3 が古いままのため、ビューを評価できません。再読み込みしてください');
    return run(input);
  });
  /**
   * 🔴 **Parquet / JSON / 大きいデータのノート内ビューは DuckDB で評価する**(v4.2 PR-7)。⚠ 判断(振り分け・写して塞ぐ順番・
   *   掃除)は `engine-select.ts` と `duckdb-dataflow.ts` ── ここは繋ぐだけ。器は SQL で調べる画面と分ける(`newLease`)。
   * 🔑 作るだけでは DuckDB を読まない(呼ばれるまで起こさない・30 秒使わなければ畳む)。
   */
  const dataflowDuck = createDuckDbDataflowRunner(duckDbRunner.newLease());
  setDataflowDuckDbRunner(
    (input) => dataflowDuck.run(input),
    () => {
      void dataflowDuck.release();
    },
  );
  setDataflowAssetReader(async (assetKey) => {
    const blob = await blobs.get(cid, assetKey);
    return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
  });
  setSqlEmbedRunner(async (sql, limits) => {
    await storeEffects?.settled();
    const ask = storePort.runReadOnlySql;
    if (!ask) throw new Error('このタブの PKC3 が古いままのため、SQL を実行できません。再読み込みしてください');
    return ask(sql, limits);
  });
  /**
   * 🔴 **既製の表(` ```embed `)を作る口**(#1966 4-2)。材料は予定表・スマートフォルダの面と同じ走査と、
   *   主スレッドのノートの一覧。⚠ 集める前に書込の後ろへ並ぶ(`settled`)。
   */
  // 🔴 ほかのノートを保存したら(ノートの一覧が差し替わったら)、開いている既製の表を少し待ってから作り直す
  connectEmbedViewStale(dispatcher);
  setEmbedViewRunner(
    createEmbedViewRunner({
      settled: async () => {
        await storeEffects?.settled();
      },
      metas: () => dispatcher.getState().entryMetas,
      taskScan: storePort.taskScan,
      getBody: (lid) => storePort.getBody(lid),
      smartScan: storePort.smartScan,
      weekStart: () => appScheduleWeekStart.get(),
      now: () => Date.now(),
    }),
  );
  storeEffects = connectStoreEffects(dispatcher, storePort, {
    // #148 組み込みタイル ── 一式が入っている端末にだけ Office のタイルを出す。
    // 控えは起動時と設置/削除の直後に setMeta で合っている(officeOpener と同じ値)
    // 動かないブラウザには出さない(押しても行き止まり。添付の入口と同じ規則 = isOfficeUsable)
    officeInstalled: () => isOfficeUsable(appOfficePack.isInstalled(), appOfficePack.capability()),
    /**
     * 🔴 **書いている間だけ印を付ける**(#828)。`data-pkc-boot` と同じ
     *   「**検査のための契約**」で、画面の見え方は 1px も変えない。
     *
     * ⚠ 題名の書換えは画面が**先**、disk が**後**である ── その間に読み直すと
     *   題名だけが戻る(負荷を掛けると 1/6 で出た)。この印が消えたことを見れば
     *   「**届いた**」と言える(CLAUDE.md §4「何を見れば届いたと言えるか」)。
     * ⚠ 判断は `store-effects.ts` が持つ ── この file はどの test からも
     *   実行されない(CLAUDE.md §2)ので、ここは**渡すだけ**にする。
     */
    onWriting: (writing) => {
      root.toggleAttribute('data-pkc-saving', writing);
      saving.setWriting(writing);
      unloadGuard.setWriting(writing);
    },
    /**
     * 🔴 **添付の bytes を読む口**(#681 段③ の 2 つ目)。
     *
     * ⚠ 添付の中身は **IDB** に在る(sqlite の中ではない)ので、store の port からは
     *   取れない ── だからここで blob store を包んで渡す。
     * ⚠ **判断は渡さない**(どれが `.sqlite` かは `features/query/sqlite-attachment.ts`)
     *   ── この file はどの test からも実行されない(CLAUDE.md §2)。
     * ⚠ ObjectURL は作らない ── bytes を worker へ渡したら、こちらには残さない
     *   (不可侵指示 2026-07-27「生成とライフサイクル後の速やかな破棄」)。
     */
    readAssetBytes: async (assetKey) => {
      const blob = await blobs.get(cid, assetKey);
      return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
    },
    /**
     * 🔴 **手持ちのファイルの bytes を読む口**(#854 段②)。
     * ⚠ 判断(控えの持ち方 / 即破棄)は `sql-local-file.ts` が持つ ── この file は
     *   どの test からも実行されない(CLAUDE.md §2)ので、ここは渡すだけ。
     */
    readLocalSqlFile: (lid) => readSqlLocalFileBytes(lid),
    /**
     * 🔴 **中身を読まずに大きさだけ聞く口**(#682 段④c)。
     * ⚠ DuckDB でしか読めない相手は開く時点で 1 バイトも読まないので、
     *   画面へ出す大きさはここから採る。
     */
    localSqlFileSize: (lid) => sqlLocalFileSize(lid),
    /** 🔴 **控えの終端**(#682 段④c)── 相手を選ぶのをやめたら手を放す。 */
    releaseLocalSqlFile: (lid) => {
      releaseSqlLocalFile(lid);
    },
    /**
     * 🔴 **DuckDB で引く口**(#682 段②。user 裁定 2026-09-15)。
     * ⚠ **渡さない版では機能が減るだけ**(選び所には出るが、押すと理由を言って断る)──
     *   黙って sqlite で引かない(選んだ物と違う所で引くのが、いちばん気づけない外し方)。
     */
    runDuckDbSql: (input) => duckDbRunner.run(input),
    /**
     * 🔴 **DuckDB の器の中の構造を採る口**(#918)。⚠ 判断(どの SQL で採る / 元の `.sqlite` の型・外部キーを
     *   重ねる)は `duckdb-runner.ts` と `duckdb-schema.ts` が持つ ── この file は繋ぐだけ
     *   (どの test からも実行されない ── CLAUDE.md §2)。上の `runDuckDbSql` と**同じ器**。
     */
    schemaDuckDb: (input) => duckDbRunner.schema(input.sources, input.onLoad),
    /**
     * 🔴 **DuckDB の答えを Parquet にして落とす口**(#918 段⑥)。⚠ 判断(包み方 / 書き出し用に許した path /
     *   書いた file の即破棄)は `duckdb-export.ts` と `DuckDbRunner.exportParquet` が持つ ── この file は繋ぐだけ
     *   (どの test からも実行されない ── CLAUDE.md §2)。上の `runDuckDbSql` と**同じ器**。
     */
    exportDuckDbParquet: (input) => duckDbRunner.exportParquet(input),
    downloadFile: (fileName, blob) => {
      downloadBlob(fileName, blob);
    },
  });
  /**
   * 🔴 **索引の片づけを、書込が落ち着いたときに自動で打つ**(#999 段③。Gemini 裁定 A)。
   *
   * ⚠ **判断は `features/storage/auto-optimize.ts` と `AutoOptimizer`** ── この file は
   *   どの test からも実行されない(CLAUDE.md §2)ので、ここは**繋ぐだけ**。
   * ⚠ 可搬の単一 HTML(`portable`)では組まない ── DB は器の中の写しで、保存の単位が違う。
   * ⚠ **VACUUM は打たない**(#1218)。切る口も作らない(0.4 秒で害が無い)。
   */
  if (portable === null) {
    autoOptimizer = new AutoOptimizer({
      holdsWriterLease: () => writerHolder,
      // 🔑 書込と同じ 1 本の列に載せる(storeEffects が無い間は直に打つ ── 起きない想定)
      run: (job) => (storeEffects ? storeEffects.run(job) : job()),
      optimize: () => client.request({ op: 'optimizeIndexes' }),
      post: (m) => appMessagePost.post(m),
    });
    /**
     * 🔴 **保存領域を縮める**(#999。Gemini 裁定 A)── 押した user だけが打つ。
     *
     * ⚠ **判断は `features/storage/vacuum.ts` と `StorageVacuum`** ── この file はどの test からも
     *   実行されない(CLAUDE.md §2)ので、ここは**口を渡すだけ**にする。
     * ⚠ 自動の係(`autoOptimizer`)からは呼ばない ── 縮める(VACUUM)は自動では打たない。
     * ⚠ 可搬の単一 HTML では渡さない(DB は器の中の写しで、保存の単位が違う)。
     */
    appStorageVacuum.attach({
      holdsWriterLease: () => writerHolder,
      // 🔑 書込と同じ 1 本の列に載せる(storeEffects が無い間は直に打つ ── 起きない想定)
      run: (job) => (storeEffects ? storeEffects.run(job) : job()),
      gauge: () => client.request({ op: 'storageGauge' }),
      quota: async () => (navigator.storage?.estimate ? await navigator.storage.estimate() : {}),
      vacuum: () => client.request({ op: 'vacuum' }),
      post: (m) => appMessagePost.post(m),
    });
    /**
     * 🔴 **ワークスペースの切り替え**(#1455)── 押した user だけが打つ。判断は `Workspaces`(`workspace-run.ts`)と
     * worker ── この file はどの test からも実行されない(CLAUDE.md §2)ので、ここは**口を渡すだけ**にする。
     * ⚠ 可搬の単一 HTML では渡さない(DB は器の中の写しで、保存の単位が違う)。
     */
    // 🔴 このタブが開いている器を、タブが生きている間 shared で握る(落とさない・返さない。閉じれば自動で外れる)
    if (typeof navigator !== 'undefined' && navigator.locks !== undefined) {
      void navigator.locks.request(`pkc3-ws:${cid}`, { mode: 'shared' }, () => new Promise<void>(() => undefined)).catch(() => undefined);
    }
    appWorkspaces.attach(
      {
        list: () => client.request({ op: 'listWorkspaces' }),
        create: async (title) => (await client.request({ op: 'createWorkspace', title })).cid,
        switchTo: async (target) => {
          await client.request({ op: 'switchWorkspace', cid: target });
        },
        rename: async (target, title) => {
          await client.request({ op: 'renameWorkspace', cid: target, title });
        },
        remove: (target) => client.request({ op: 'deleteWorkspace', cid: target }),
        // 🔑 書込と同じ 1 本の列に載せる(storeEffects が無い間は直に打つ ── 起きない想定)
        run: (job) => (storeEffects ? storeEffects.run(job) : job()),
        // 🔴 切り替える前に打ちかけを守る(更新のカードと同じ型。読み込み直しは本文を確認なしで捨てる)
        isEditing: () => hasUnsavedTyping(dispatcher.getState()),
        confirmDiscard: () =>
          ask('編集中の内容は保存されません。ワークスペースを切り替えますか?', {
            okLabel: '切り替える',
            danger: true,
          }),
        // 🔴 ほかのタブが開いている器の削除を断る(Web Locks)── 各タブは開いている器を shared で握り、削除側は exclusive を即時に試す
        ...(typeof navigator !== 'undefined' && navigator.locks !== undefined
          ? {
              isOpenElsewhere: (target: string) =>
                navigator.locks.request(`pkc3-ws:${target}`, { mode: 'exclusive', ifAvailable: true }, (lock) => lock === null),
            }
          : {}),
        reload: () => {
          // 🔑 ディープリンクの hash は前の器の物 ── 残すと、読み込み直した先で「別のコレクションの参照」と断られる
          try {
            // 🔑 空の hash に置き換える(アドレスを読まずに済ませる ── クエリは触らない)
            history.replaceState(null, '', '#');
          } catch {
            /* 書き換えられなくても読み込み直しは通す */
          }
          location.reload();
        },
      },
      cid,
    );
  }
  /**
   * 🔴 **一式が入っているかを 1 度だけ読み、控えに写す**(#88 / O3-c)。
   *
   * 入口を描くのは click と同じ**同期**の世界だが、IDB は非同期でしか読めない ──
   * だから起動時に読んで `appOfficePack` に控える。
   * ⚠ **読めたら描き直す** ── boot 直後の 1 枚目は「まだ入っていない」で描かれて
   *   いるので、写しただけでは設置カードが残る(設定を変えたときと同じ作法)。
   * ⚠ 失敗しても黙って落とす ── Office を使わない user の起動を、ここで止めない。
   */
  void officeInstaller
    .readMeta()
    .then((meta) => {
      if (appOfficePack.setMeta(meta)) {
        center.invalidateDetail();
        center.render(dispatcher.getState());
      }
      /**
       * 🔴 **配布元と版が違えば知らせる**(user 裁定 2026-08-13「通知のみで OK」)。
       * ⚠ ここは**渡すだけ** ── 取りに行くのは目録(数百バイト)だけで、
       *   一式(77MB)は押した人にしか取らせない。判定も文言も
       *   `office-pack-update.ts` が持つ(`main.ts` は原文 pin の test しか無い面)。
       */
      void checkPackUpdate({
        installedVersion: () => appOfficePack.getMeta()?.version ?? null,
        fetchAvailable: () => officeInstaller.readAvailableVersion(),
      }).then((diff) => {
        appOfficePack.setAvailableVersion(diff.kind === 'differs' ? diff.available : null);
        const notice = packUpdateNotice(diff);
        if (notice !== null) showStatus(notice);
      });
    })
    .catch(() => {});

  /**
   * 🔴 **入れてある音声認識の部品を 1 度だけ読み、控えに写す**(#772 段②)。
   * ⚠ 読めなくても黙って「入っていない」へ倒す(`readInstalled` が受ける)── 使わない user の
   *   起動を、ここで止めない。⚠ 部品そのもの(数十〜数百 MB)は**ここでは読まない**。
   */
  void asrInstaller.readInstalled().then((v) => appAsrPack.setInstalled(v));

  dispatcher.dispatch({
    type: 'SYS_BOOTED',
    cid,
    metas,
    relations, // 常駐(§6: 肥大が数字で出たら SQL query 化へ移す)
  });
  /**
   * 🔴 **起動の要約 → メッセージ「結果」**(設計 doc §7、段②a)。
   *
   * ⚠ **初回だけ** ── `SYS_BOOTED` は `reload-snapshot.ts`(別タブの書込)からも
   *   飛ぶが、あちらは別 module の別経路なのでこの行を通らない。ここは
   *   `main.ts` の boot 関数が**1 度しか実行されない**ことに乗っている。
   * ⚠ **本文・題名は含めない**(§7「中身を漏らさない」)── 版・保存先・フラグの数・
   *   ブラウザ・幅だけの診断行。
   */
  {
    const activeFlags = registeredFlags().filter((f) => appFlags.isOn(f.name)).length;
    // 🔴 アプリが組んだ固定の文なので `fixedHead` で積む(切らない)。80 字で切ると、ブラウザ名の後半と幅が毎回欠けていた(#1087)。
    //   ⚠ UA の全文は題名・本文ではない(ブラウザの名乗り)ので、バグ報告に要る手がかりとして全部残す。
    const bootLine = `起動しました:バージョン ${versionText()} / 保存先 ${init.vfs} / フラグ ${String(activeFlags)} 個 / ブラウザ ${navigator.userAgent} / 幅 ${String(window.innerWidth)}px`;
    appMessagePost.post({
      kind: 'result',
      source: 'app',
      text: bootLine,
      fixedHead: bootLine,
    });
  }
  /**
   * 🔴 **起動直後の未読を、disk の本文から数え直す**(設計 doc §7「既読」)。
   * ⚠ `state.messagesUnread` の既定は 0(app-state.ts)── ここで実際の値に
   *   上書きする(前回のセッションで読み切れなかった注意 / 問題が在れば拾う)。
   */
  // 🔴 数え直している間に積んだ注意 / 問題を消さない(`seedUnreadFromDisk` が差分を足す。#1087)
  void appMessagePost
    .seedUnreadFromDisk(() => client.request({ op: 'getBody', cid, lid: SYSTEM_MESSAGE_LID }))
    .catch(() => {
      /* 読めなかった ── 未読 0 のまま(次に post があれば増える) */
    });
  /**
   * ⚠ **旧ビルドの本体に合わせた回は、黙って劣化しない**(#286)。
   * user から見ると「別のタブを閉じるまで直らない」ので、直し方まで出す。
   * ⚠ `SYS_BOOTED` の**後**に出す ── 前に出すと boot が状態の行を組み直して消える。
   */
  if (resolved.legacy) {
    dispatcher.dispatch({ type: 'OP_FAILED', error: LEGACY_HOST_NOTICE });
  }
  /**
   * 🔑 **前に点けた下見は、次に開いても点いている**(#273 残件)。
   *
   * ⚠ 憶えているのは端末側(`DualPrefsStore`)、効かせるのは state である ──
   *   起動で 1 度だけ写す。⚠ 写さないと「点けたのに次は消えている」になる。
   * ⚠ `SYS_BOOTED` の**後**に出す(前だと boot が state を組み直して消える)。
   */
  if (appDualPrefs.isPreviewOn()) {
    dispatcher.dispatch({ type: 'DUAL_SET_PREVIEW', on: true });
  }
  /**
   * 🔑 **前に入れた「中まで全部出す」は、次に開いても入っている**(#813 段②)。
   * ⚠ 下見と同じ作法 ── 憶えているのは端末側、効かせるのは state で、起動で 1 度だけ写す。
   *   `SYS_BOOTED` の**後**に出す(前だと boot が state を組み直して消える)。
   */
  if (appFilerFlatten.enabled()) {
    dispatcher.dispatch({ type: 'SET_FILER_FLATTEN', on: true });
  }
  // 🔴 一覧の並び順も同じ作法(依頼 82-3)。憶えた並びを写し、以後は変わるたびに憶える
  connectEntrySortMemory(dispatcher);
  // 🔴 開いていたフォルダと種類の札も同じ作法(依頼 277)
  connectListPlaceMemory(dispatcher);
  /**
   * 🔴 **編集中の字を端末に控え、次に開いたとき戻せるようにする**(#1376)。
   *
   * ⚠ 控えは**端末の中だけ**(IndexedDB `pkc3-drafts`)── container・書き出し・履歴・メッセージに
   *   同乗しない(`draft-store.ts`)。⚠ 1 行を出すのは本体の窓だけ(付箋・別窓は出さない ──
   *   同じ控えを 2 つの窓が聞くと、片方で戻したのにもう片方に残る)。控える側は全部の窓。
   * ⚠ `SYS_BOOTED` の**後**に張る(前だと boot の最初の state を「編集に入った」と読む)。
   */
  {
    const draftTab = crypto.randomUUID();
    holdTabLock(draftTab);
    const draftClock: DraftClock = {
      now: () => Date.now(),
      set: (fn, ms) => window.setTimeout(fn, ms),
      clear: (h) => window.clearTimeout(h as number),
    };
    connectDraftWriter({
      dispatcher,
      store: draftStore,
      cid,
      tab: draftTab,
      clock: draftClock,
      readTitle: () =>
        document.querySelector<HTMLInputElement>('[data-pkc-field="editor-title"]')?.value ?? null,
      // 答えていない控えがあるノートは上書きしない / 編集が終わったことを 1 行へ伝える(#1376)
      isPending: (lid, append) => draftOfferRef?.has(lid, append === true) === true,
      onEnded: (lid, committed) => draftOfferRef?.editEnded(lid, committed),
      // 🔴 「控えていません」は注意で出す(#2297 Q-040)── 未読に数え、札も約 10 秒残る
      notifyNotKept: (text) => showStatus(text, { kind: 'caution' }),
      // 🔴 控えられていない間だけ、「保存」のボタンの並びの端に印を出す(#2301 Q-040 の残り + Q-041)
      onKeepState: (slot, reason) => setDraftKeepMark(document, slot, reason),
      // 章の欄 / コード枠の欄に打っている字も控える(#1728)。欄の字は state に無いので欄から読む
      readPartText: () => {
        const host = document.querySelector<HTMLElement>(BODY_HOST_SELECTOR);
        return host === null ? null : (sectionBoxText(host) ?? codeBoxText(host));
      },
      isPartInput: (el) =>
        el.getAttribute('data-pkc-field') === SECTION_BOX_INPUT_FIELD ||
        el.getAttribute('data-pkc-field') === CODE_BOX_INPUT_FIELD,
      // 🔴 1 面の書き方の行の打ちかけも控える(#1163 依頼 248)。⚠ 探すのは 1 面の編集の面(`editor-live`)の中だけ
      // 🔴 リッチ編集のセル(PR-05)の打ちかけも同じ口で控える(セルは `<textarea>` ではないので、欄の名前を 2 つ見る)
      readRowBody: () => {
        const el = document.querySelector<HTMLElement>(
          `[data-pkc-region="editor-live"] textarea[data-pkc-field="${ROW_SOURCE_FIELD}"], [data-pkc-region="editor-live"] [data-pkc-field="${RICH_CELL_FIELD}"]`,
        );
        return el === null ? null : rowDraftBody(el);
      },
      isRowInput: (el) => {
        const f = el.getAttribute('data-pkc-field');
        return f === ROW_SOURCE_FIELD || f === RICH_CELL_FIELD;
      },
      isRestoring: (lid) => draftOfferRef?.isRestoring(lid) === true,
      // 追記欄に打っている字も控える(依頼 330)。欄の字は state に無いので欄から読む
      readAppendText: () =>
        document.querySelector<HTMLTextAreaElement>('[data-pkc-field="append-input"]')?.value ?? null,
      isAppendInput: (el) => el.getAttribute('data-pkc-field') === 'append-input',
      // 🔴 保存の確認の前にノートを離れた控えは、書込の列が済んでから disk を読んで消す(#1087)
      readDiskBody: readAfterSettle(
        async () => {
          await storeEffects?.settled();
        },
        async (lid) => (await client.request({ op: 'getBody', cid, lid })) ?? null,
      ),
    });
    /**
     * 🔴 **書きかけの 1 行は本体の窓だけに出す** ── 判定は `openedByUs`(起動の前に決まる)で見る(台帳 #1852 M1 で見つけた)。
     * ⚠ 直す前は `heldViewWindow === null && !heldNoteWindow` だったが、その 2 つの旗が立つのはディープリンクを当てる
     *   `startApp(...).then` の中 ── ここ(起動の途中)では常に「本体」と読まれ、付箋や別ウィンドウにも同じ 1 行が出ていた。
     */
    if (!openedByUs) {
      draftOfferRef = createDraftOffer({
        region: regions.draftOffer,
        dispatcher,
        store: draftStore,
        cid,
        tab: draftTab,
        now: () => Date.now(),
        liveTabs,
        readBody: async (lid) =>
          (await client.request({ op: 'getBodies', cid, lids: [lid] }))[0]?.body ?? null,
        enterEdit: (body) => startEditRestoring(dispatcher, services, body),
        enterPart: (kind, line) => startPartialRestoring(dispatcher, services, kind, line),
        setPartText: (text) =>
          new Promise<boolean>((resolve) => {
          // 欄は開いた直後の描画で出る ── 出ていなければ 50ms ごとに最大 2 秒待つ(実ブラウザで 5 フレームでは足りなかった)。
          // 入れたら `input` を撃つ
          // (欄の高さが育ち、書き手が控えを取り直す)
          const put = (tries: number): void => {
            const host = document.querySelector<HTMLElement>(BODY_HOST_SELECTOR);
            const ta =
              host?.querySelector<HTMLTextAreaElement>(
                `[data-pkc-field="${SECTION_BOX_INPUT_FIELD}"], [data-pkc-field="${CODE_BOX_INPUT_FIELD}"]`,
              ) ?? null;
            if (ta === null) {
              if (tries > 0) window.setTimeout(() => put(tries - 1), 50);
              else resolve(false);
              return;
            }
            ta.value = text;
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            resolve(true);
          };
          put(40);
          }),
        copyText: copyPlainText,
        // 追記欄の控えを戻す(依頼 330)。欄は選んだ直後の描画で出る ── 出ていなければ 50ms ごとに最大 2 秒待つ。
        // 入れたら `input` を撃つ(欄の高さが育ち、書き手が自分の控えとして書き直す)
        setAppendText: (lid, text) =>
          new Promise<boolean>((resolve) => {
            const put = (tries: number): void => {
              const ta = document.querySelector<HTMLTextAreaElement>('[data-pkc-field="append-input"]');
              const shown = ta !== null && ta.closest('[hidden]') === null;
              if (ta === null || !shown || dispatcher.getState().selectedLid !== lid) {
                if (tries > 0) window.setTimeout(() => put(tries - 1), 50);
                else resolve(false);
                return;
              }
              // 🔴 畳んであれば一時的に見せる(#2367 ── 「戻しました」と出るのに欄が見えない、にしない)
              revealAppendForDraft(ta);
              // 欄に既に別の字が打たれているなら、それを消さない(後ろへ足す)
              ta.value = ta.value === '' ? text : `${ta.value}\n${text}`;
              ta.dispatchEvent(new Event('input', { bubbles: true }));
              resolve(true);
            };
            window.setTimeout(() => put(40), 0);
          }),
        // 🔴 追記の控えに「消す」と答えた ── そのノートの追記欄に字があれば、打ったのと同じく控え直させる(#2304 Q-043)。
        rekeepAppend: (lid) => void rekeepAppendBox(document, dispatcher.getState().selectedLid, lid),
        setTitle: (title) => {
          const set = (): void => {
            const el = document.querySelector<HTMLInputElement>('[data-pkc-field="editor-title"]');
            if (el) el.value = title;
          };
          set();
          requestAnimationFrame(set);
        },
        say: showStatus,
      });
      void draftOfferRef.present();
    }
    /**
     * 🔴 **別のウィンドウ(付箋など)が書きかけのまま閉じたら、本体がその場で知らせる**(依頼 219・329)。
     * ⚠ 直す前は起動のとき 1 度しか聞かず、本体を開いたままの人は次に起動し直すまで気づけなかった。
     *   出すのは①画面の 1 行(押すと戻れる)②「システム」のメッセージ(あとからでも見つけられる)。
     * ⚠ 別のウィンドウかは `openedByUs`(こちらが開いた窓か)で見る ── `heldNoteWindow` などの旗は
     *   この時点ではまだ立っていない(ディープリンクを当てるのは起動の後)ので、読むと常に偽になる。
     */
    if (openedByUs) {
      // 別のウィンドウ:自分の印を本体へ知らせる(閉じたあと、本体が書きかけを探す)
      announceDraftTab(draftTab, cid);
    } else if (draftOfferRef !== null) {
      const offer: DraftOffer = draftOfferRef;
      watchDraftTabs({
        cid,
        onEnded: (tab) => {
          void offer.leftBehind(tab).then((left) => {
            if (left) appMessagePost.post({ kind: 'caution', source: 'draft', text: DRAFT_LEFT_MESSAGE });
          });
        },
      });
    }
  }
  /**
   * 🔑 **前に横へ留めたノートは、次に開いても留まっている**(#505 段②)。
   *
   * ⚠ 憶えているのは端末側(`localStorage`)、効かせるのは state である ──
   *   `DUAL_SET_PREVIEW` と同じ作法で、起動で 1 度だけ写す。
   * ⚠ `SYS_BOOTED` の**後**に出す(前だと boot が state を組み直して消える)。
   * ⚠ 消えたノートの lid が混ざっていても構わない ── 本文が読めなかった分は
   *   effect が `UNPIN_SPLIT_ENTRY` で外す(自己修復)。
   */
  const splitScope = portable === null ? null : portable.bundle.id;
  const restoredSplit = loadSplitLids(splitScope);
  if (restoredSplit.length > 0) {
    dispatcher.dispatch({ type: 'SPLIT_RESTORED', lids: restoredSplit });
  }
  /**
   * 🔴 **憶えるのは、復元の後から**(2026-09-02 hotfix。#633 の調査で「一度も成立して
   *   いなかった」と判明 ── `tests/smoke/split-frames.smoke.spec.ts`「開き直しても
   *   留まったまま」が直す前の dist で赤)。
   * ⚠ 直す前は描画の購読(`browse.render` の隣)の中で書いていた。購読は復元より
   *   **前**に張られるので、boot の最初の state(まだ空)を「変わった」と読んで **'' を
   *   書き**、そのあと上の `loadSplitLids()` が空を読んでいた ── 「次に開いても同じ枠が
   *   出ます」と配っていたのに、開き直すと毎回外れていた。
   * 🔑 だから**復元した後の state を起点**にして張る。⚠ **変わったときだけ**書く ──
   *   毎 state で書くと、打鍵のたびに localStorage を叩く。空でも書く(「全部外した」を憶える)。
   */
  let lastSplit = dispatcher.getState().splitLids;
  dispatcher.onState((state) => {
    if (state.splitLids === lastSplit) return;
    lastSplit = state.splitLids;
    saveSplitLids(state.splitLids, splitScope);
  });
  /**
   * 🔑 **覚えている探し方が「開いたときに集める」タブなら、起動でそのまま集める**
   * (#292 段⑤ → 2026-09-09 に**表へ寄せた**)。
   *
   * 🔴 直す前、ここは **`=== 'schedule'` の名指し 1 本**だった ── その後
   *   「アプリ」と「連絡先」が同じ流儀で足されたのに**ここへは足されなかった**。
   *   帰結:**前回そのタブで閉じた user は、起動直後に止まる**
   *   ──「アプリ」なら**読み込んでいます…**(組み込みアプリを 1 つも開けない)、
   *   「連絡先」なら**集めています…**。⚠ 別のタブへ行って戻るまで動かない。
   * ⚠ かつてここのコメントは「条件は `setBrowse` の 1 行と**同じ綴り**にしておく」と
   *   書いていたが、**綴りを揃える運用では守れなかった**(実際に 2 本落ちた)。
   * 🔑 だから**表は `browse-mode.ts` の 1 つ**にして、押した側と起動側が同じ関数を引く。
   * ⚠ `main.ts` は**どの unit からも実行されない**ので、この配線は
   *   `tests/adapter/bootstrap-wiring.test.ts` が原文で pin する。
   */
  const bootScan = browseScanOf(appBrowseMode.get());
  if (bootScan !== null) {
    dispatcher.dispatch({ type: bootScan });
  }
  /**
   * 🔴 **棚に残っている Office の保存を拾う**(#205、B5 の入口③「起動時」)。
   *
   * ⚠ **これが無いと取りこぼしが永久に残る** ── 窓が引き渡し途中で閉じた / 本体の
   * タブが編集中だった、のどちらでも棚に残るが、放送はもう来ない。
   * 🔑 だから**取りこぼしは遅延にしかならない**(#209 の B5)。⚠ 投げっぱなしにする
   * のは、これが boot を遅らせてよい仕事ではないからである。
   */
  void officeSaveBack.drainAll().catch(() => 0);
  /**
   * 🔴 **編集の控え(影)を掃除して、在るかを控える**(#1228 段 2)。7 日を過ぎた棚を消す(裁定 Q2 = A)。
   * ⚠ boot を遅らせない(投げっぱなし。`sweep` は投げない)。
   */
  void officeShadows.sweep();
  /**
   * OS の `launchQueue` から来たファイルを取り込む(P7 段③)。
   *
   * 🔴 **断らない**。user のクリック起点の取込は「編集中です」「整理中です」で
   * 断ってよい(選び直せる)が、OS の launch は**一発限り**で picker が出ない
   * ── 断った時点でファイルは失われる(review H2 で実証)。
   * ready になるまで待ち、gate は順番待ちする版を使う。
   * ⚠ 取込の**本体は binder と同じ** `runImport`(2 経路にしない)
   */
  const importLaunchFiles: AppHandle['importLaunchFiles'] = async (items) => {
    /**
     * 🔴 **Office の文書は Office へ回す**(#432)。⚠ 回さないと、OS が
     *   PKC3 を起動するのに**誰も受け取らない** ── `import-file.ts` が
     *   markdown 以外を濾すので、user には「開けるファイルがありませんでした」
     *   としか出ない(関連付けを奪ったうえで何もしない、いちばん失礼な形)。
     * ⚠ 振り分けの規則は `office-launch.ts`(manifest と集合で突き合わせてある)。
     * ⚠ ここで窓は開かない ── OS からの起動は user の操作ではないので
     *   **ポップアップ遮断で消える**。控えて、押されたときに渡す。
     */
    const office = items.filter((i) => isOfficeLaunchFile(i.file.name));
    for (const i of office) {
      const buf = new Uint8Array(await i.file.arrayBuffer());
      localOffice.stage(i.handle, i.file.name, buf, i.file.lastModified);
    }
    if (office.length > 0) {
      const last = office[office.length - 1]!;
      const writable = typeof last.handle.createWritable === 'function';
      await whenPhaseReady(dispatcher, () => {});
      /**
       * 🔴 一式の有無は**この場で IDB から読む**(`appOfficePack` の控えは起動時の非同期読みで、
       *   OS 起動の直後は間に合わず「入っていない」と誤って言うことがある)。判断は
       *   `stagedLaunchNotice`(一式が無い / 動かないブラウザにはタイルが出ないので、押させない)。
       */
      const packInstalled = (await officeInstaller.readMeta().catch(() => null)) !== null;
      showStatus(
        stagedLaunchNotice({
          fileName: last.file.name,
          writable,
          packInstalled,
          capability: appOfficePack.capability(),
        }),
      );
    }
    items = items.filter((i) => !isOfficeLaunchFile(i.file.name));
    if (items.length === 0) return;
    /**
     * 🔴 **`phase` だけでなく、章の欄が開いていないことも待つ**
     *   (#1044 段2 4巡目の修理、T3)。
     *
     * ⚠ 章の欄は `phase` を `ready` のまま保つ(設計 doc §3)ので、
     *   `whenPhaseReady`(= `isFullyReady`。`reloadSnapshot` の先送り判定と
     *   共有)だと**章の欄が開いている間も即座に進む** ── その先の
     *   `importMarkdownFiles` / `importVcfFiles` は `hasUnsavedTyping` で
     *   断る(S3)ので、断れない経路(OS の `launchQueue`)なのに
     *   **ファイルを失う**。`whenAcceptingUnrefusedImport` は章の欄が
     *   閉じるまで待つ(`wait-for-ready.ts` 参照)。
     */
    await whenAcceptingUnrefusedImport(dispatcher, () =>
      showStatus('編集を終えると、開いたファイルを取り込みます'),
    );
    // 🔴 **同じファイルを 2 回開いても増やさない**(2026-08-05)。
    //    判定の中身は `launched-files.ts`(ここに書くと test が写しを見るだけになる)
    const { fresh, reopened, changed, changedItems } = await splitAlreadyOpen(items, launched, (lid) =>
      dispatcher.getState().entryMetas.has(lid),
    );
    for (const lid of reopened) selectWhenPresent(dispatcher, lid);
    /**
     * 🔴 **変わっていたファイルは、聞いたうえで「取り込み直す」**(台帳 #1852 N1 / 依頼 97-2 A)。判断は `reimport-file.ts`。
     *   ⚠ 聞くのは先頭の 1 件だけ(複数を同時に開いた回で、確認を連発しない)。残りは下の一行で言う。
     */
    const reimport = changedItems[0];
    if (fresh.length === 0 && reimport !== undefined) {
      const reimported = await offerReimport(
        {
          confirm: (message, o) => ask(message, o),
          readText: async (lid) => {
            const r = await launched.readCurrent(lid);
            if (r === null || r.text === null) throw new Error('unreadable');
            return r.text;
          },
          titleOf: (lid) => dispatcher.getState().entryMetas.get(lid)?.title ?? null,
          replace: (lid, body) => dispatcher.dispatch({ type: 'REIMPORT_BODY', lid, body }),
          refreshModified: (lid) => launched.refreshModified(lid),
          say: showStatus,
        },
        { lid: reimport.lid, name: reimport.item.file.name },
      );
      if (reimported) return;
    }
    if (fresh.length === 0) {
      // ⚠ **黙って終えない** ── 「開いたのに何も起きない」に見える
      // 🔴 取り込んだ後に file が変わっていたら、それを言う(PKC のノートは古いまま ── #1264 §2 欠陥 1)
      showStatus(
        changed.length > 0
          ? CHANGED_OUTSIDE_REOPEN_NOTE
          : reopened.length > 0
            ? 'すでに開いているノートを表示しました'
            : '開けるファイルがありませんでした',
      );
      return;
    }
    await withAssetGate.queued(() =>
      runImport(
        fresh.map((i) => i.file),
        fresh.map((i) => i.handle),
      ),
    );
  };
  /**
   * 🔴 **パソコンのフォルダの行を押したときの取り込み**(#215 段②)。
   * ⚠ 取り込みの本体は**全部既存の口**(Markdown は上の `importLaunchFiles`、添付は `attachOne`、
   *   連絡先は `runImport`)── ここは渡す先を決める `open-local-file.ts` に口を渡すだけ。
   *   ⚠ `main.ts` はどの unit からも実行されないので、判断は置かない(配線は
   *   `tests/adapter/bootstrap-wiring.test.ts` が原文で pin する)。
   */
  openLocalFile = createLocalFileOpener({
    openNote: importLaunchFiles,
    // 🔴 Office の文書は Office の窓で開く(#432)。⚠ 判断は `open-local-office.ts`、使えない環境は添付に落ちる
    openOffice: (item) =>
      openLocalOffice(
        {
          usable: () => isOfficeUsable(appOfficePack.isInstalled(), appOfficePack.capability()),
          local: localOffice,
          officeWindow,
          openTile: openOfficeTile,
          openReserved: openOfficeTileReserved,
          notify: (text) => showStatus(text),
        },
        item,
      ),
    // 🔴 作れた 1 枚目の lid を返す(同じ file の記憶用)。⚠ **handle は渡さない** ── 渡すと
    //    連絡先が「元ファイルへ書き戻す」の相手になり、vCard へ本文を書いて壊す
    importContact: async (file) => {
      const got: { first: string | null } = { first: null };
      await withAssetGate(() =>
        importFiles(
          dispatcher,
          {
            ...importDeps,
            imported: (lids) => {
              importUndo.remember(lids);
              got.first = lids[0] ?? null;
            },
          },
          [file],
        ).then(() => {}),
      );
      return got.first;
    },
    openContacts: () => services.setBrowse?.('contacts'),
    wait: () =>
      whenAcceptingUnrefusedImport(dispatcher, () =>
        showStatus('編集を終えると、開いたファイルを取り込みます'),
      ),
    isPresent: (lid) => dispatcher.getState().entryMetas.has(lid),
    select: (lid) => void selectWhenPresent(dispatcher, lid),
    attach: async (file) => {
      let lid: string | null = null;
      // ⚠ 待つ側の gate(押した後に選び直せない ── `launchQueue` と同じ判断)
      await withAssetGate.queued(async () => {
        const known = new Set(await attachDeps.listStoredBlobKeys().catch(() => []));
        const attached = await attachOne(
          dispatcher,
          attachDeps,
          { name: file.name, type: file.type, size: file.size, blob: file },
          known,
        );
        lid = attached?.lid ?? null;
      });
      return lid;
    },
    say: showStatus,
  });
  return {
    dispatcher,
    storageVfs: init.vfs,
    importLaunchFiles,
    navigateAssetRef: (assetKey, what, ownerLid) => services.navigateAssetRef?.(assetKey, what, ownerLid),
    presentUpdate: (apply) => updatePrompt.present(apply),
    presentUpdateElsewhere: (reload) => updatePrompt.elsewhere(reload),
    presentAnnounce: () => announce.present(),
    // 🔴 起動のたびに軽く検める(#1007 段①)── 実体は `showStatus` の下
    startupIntegrity,
    repaintStatus: () => paint(),
    repaintWindowTitle: () => {
      paintTitle();
      announceNote();
    },
    setNoteWindowBar: (shown) => {
      center.setNoteWindowBar(shown);
      // 🔴 付箋の窓では季節の演出を出さない(#2170 段 2)
      appendBox.setSeasonHeld(shown);
    },
    setSeasonHeld: (held) => appendBox.setSeasonHeld(held),
    enterNoteWindow: () => {
      // ⚠ 追記欄を出してから焦点の約束をする ── 畳んだままの欄には焦点が乗らない
      applyPaneVisibility(root, appPanes.sessionOnly('append'));
      appendBox.focusInputOnceReady();
    },
    // 🔑 判断は `services.setBrowse` 1 か所 ── ここは呼ぶだけ
    //    ⚠ `BinderServices` では optional なので、無い配線では**何もしない**
    setBrowse: (mode) => services.setBrowse?.(mode),
  };
}

function bootstrap(): void {
  const root = document.querySelector<HTMLElement>('[data-pkc-slot="root"]');
  if (!root) return;

  /**
   * 🔴 **GPU グラフの別ウィンドウ**(`#pkc?chart=<token>`。v4.1 PR-9、#2095 後半)── 通常の起動(storage / OPFS / worker /
   * サイドバー)を**一切しない**。DB を握らず、他のタブと書き込みの権利を取り合わない。グラフ表示だけの軽い起動へ分ける。
   * ⚠ 判断は `deep-link.ts`(アドレスを読む唯一の口)、画面は `chart-popout-window.ts`(読み込みは要るときだけ)。
   */
  const chartToken = readChartPopoutToken();
  if (chartToken !== null) {
    void import('@adapter/ui/render/chart-popout-window').then(
      (m) => m.bootChartPopoutWindow(root, chartToken),
      () => {
        root.textContent = 'グラフの別ウィンドウを開けませんでした。メインウィンドウからもう一度開いてください';
      },
    );
    return;
  }

  /**
   * 🔴 **開いた側へ「出ましたよ」と返す**(#300 段③ の直し、2026-08-22)。
   *
   * ⚠ **いちばん最初に呼ぶ** ── storage の初期化を待ってから返すと、開けているのに
   *   開いた側が待ち時間を使い切って**中央の面へ退避する**(本文が消える =
   *   user の苦情そのものの再現)。⚠ 判断・放送・アドレスの後始末は
   *   `deep-link.ts` / `view-window.ts` に在る。
   */
  /**
   * 🔑 **返り値を捨てない**(着地前レビュー 🔴1)── 「この窓はこちらが開いたものか」は
   *   ここでしか分からない(`w=` は直後にアドレスから外れる)。判断と保存は
   *   `deep-link.ts` の `noteOpenedByUs` に在る。
   */
  openedByUs = noteOpenedByUs(
    announceOpenedWindow(),
    typeof sessionStorage === 'object' ? sessionStorage : null,
  );

  /**
   * SW の登録。⚠ **boot と競わせない**(P7 段⑤ round-2 review L-6)。
   *
   * 当初は boot の前に呼んでいたが、`register` は precache(実測 1.6MB)の
   * 取得を始めるので、**初回訪問では boot の wasm / worker chunk と帯域を奪い合う**。
   * 段⑤ の目的は「boot が失敗しても次回オフラインで開ける」だったので、
   * **成功側と失敗側の両方から呼ぶ**ことで、競合させずに同じ性質を保つ。
   */
  const registerSw = (): Promise<ServiceWorkerRegistration | null> =>
    import.meta.env.PROD && 'serviceWorker' in navigator
      ? navigator.serviceWorker.register('./sw.js').catch(() => null)
      : Promise.resolve(null);

  /**
   * 🔴 **boot が終わる前に別タブが交代させたら、このタブは黙って読み直す**
   * (P7 段⑧、段⑤ round-1 review M-4 で「塞いでいない」と記録した窓)。
   * lease 待ちのタブは storage worker をまだ作っておらず、そのまま進むと
   * **旧 build の hash 付き URL** を取りに行って 404 で起動不能になる。
   * ⚠ `startApp` より前に張る ── 待っている窓こそが対象である
   */
  const preboot =
    'serviceWorker' in navigator
      ? reloadOnPrebootSwap(navigator.serviceWorker as unknown as PrebootTarget, () =>
          location.reload(),
        )
      : null;

  // 🔴 起動の間は真っ白にしない(依頼 73-1)── 2 秒を超えたら理由も出る
  showBootProgress(root);
  void startApp(root)
    .then((app) => {
      // 🔴 受け口は**アプリが受け取れるようになってから**張る(P7 段③)。
      // 仕様上 LaunchParams は **consume されるまで無期限にバッファ**され、
      // `setConsumer` 前に溜まっていたぶんは登録直後に渡される ──
      // 早く張って自前バッファへ吸い出すと、**取りこぼしの責任がブラウザから
      // アプリへ移る**だけで、boot が失敗すればファイルは消える(再読込でも戻らない)。
      // ⚠ 当初これを逆に読んで「await より前に張らないと落ちる」と書いていた
      armLaunchQueue(window as unknown as LaunchTarget, app.importLaunchFiles, (message) =>
        app.dispatcher.dispatch({ type: 'OP_FAILED', error: message }),
      );
      /**
       * 🔗 **ディープリンク(`#pkc?view=…`)を当てる**(#300 段②)。
       * ⚠ **boot 完了の刻印より前**に当てる ── 後に置くと、
       *   `data-pkc-boot="ready"` を見て進む smoke / probe が
       *   **本文の面を見てから面が入れ替わる**(競走になる)。
       * ⚠ 判断・文言・断片の消し方は全部 `deep-link.ts` に在る ── この file は
       *   どの test からも実行されないので、ここには**配線しか置かない**。
       */
      connectViewDeepLink({
        // ⚠ **`openView` を渡す**(`SET_VIEW_MODE` 直撃ではない)── 開いた後の
        //   後始末が抜けると、アドレスから開いた集計だけ表が出ない
        openView: (mode) => openView(app.dispatcher, mode),
        /**
         * 🔴 **引っ越した面(カレンダー / 板)は左の列のタブへ送る**(段⑤)。
         * ⚠ 栞にしていた人を「使えません」で突き放さない ── **同じものが在る
         *   場所を開く**のが引っ越しの作法である。
         */
        openBrowse: (mode) => app.setBrowse(mode),
        // 🔴 **連れてきたノートを選ぶ**(段③ の直し)。⚠ **container を検める**
        //    ── 別の container の lid を拾うと、偶然の一致で無関係なノートを選ぶ。
        //    ⚠ 居ない lid は `SELECT_ENTRY` 側が黙って捨てる(判定を写さない)
        selectEntry: (containerId, lid) => {
          if (app.dispatcher.getState().cid !== containerId) return;
          app.dispatcher.dispatch({ type: 'SELECT_ENTRY', lid });
        },
        // 🔴 **開けないリンクは理由を言う**(2026-10-11)── 判断は `deep-link.ts`(別の PKC / 居ないノート / 添付)
        ...linkOpenerFor(app),
        /**
         * 🔴 **アプリの窓であることを、題名と `× 閉じる` に伝える**(段③ の直し)。
         * ⚠ 題名を変えるのは**タスクバーで見分けるため** ── 直す前は
         *   何枚開いても全部「PKC3」で、どれがどれか押すまで分からなかった。
         */
        // 🔴 **「探す」で当たった語で、本文の当たった所へ送って塗る**(#1102 段①)。
        //    ⚠ 選んだ後に呼ばれる ── 判断(選んでいる物か / 編集中でないか)は reducer が持つ
        searchJump: (lid, find) =>
          app.dispatcher.dispatch({ type: 'SEARCH_JUMP_START', lid, query: find }),
        // 🔴 **ログの 1 行(見出し)のリンクを開く**(#1559)。⚠ 判断(選べたか / 見出しが無いか)は binder の
        //    `jumpToLinkedSection` ── 描き終わりを待つので非同期。ここは呼ぶだけ
        sectionJump: (lid, slug) => void jumpToLinkedSection(app.dispatcher, root, lid, slug),
        // 🔴 **予定の面を「週」で開く**(#855 段 A-2)── 左の列の「週」が別のウィンドウで開いたとき
        // ⚠ 判断は `schedule-deep-link.ts`(test される)── ここは呼ぶだけ
        scheduleView: (mode, day) => applyScheduleDeepLink(app.dispatcher, mode, day),
        // 🔴 探す面に語を入れて開く(#2216 の 5)── 欄に打ったのと同じ口(`SET_SEARCH_PAGE_QUERY`)を通す
        searchPageQuery: (query) => app.dispatcher.dispatch({ type: 'SET_SEARCH_PAGE_QUERY', query }),
        onHold: (view) => {
          heldViewWindow = view;
          // 🔴 別ウィンドウでは季節の演出を出さない(#2170 段 2。付箋は `setNoteWindowBar` が同じ口を呼ぶ)
          app.setSeasonHeld(view !== null || heldNoteWindow);
          // 🔴 窓の中では左の列の「週」を隠す(#855)── 印は文書に 1 つ(`markHeldView`。CSS が読む)
          markHeldView(document.documentElement, view);
          // 🔴 別のウィンドウの面は一覧・情報・バーを畳んで始める(#1442 段①。判断は `panesHiddenFor`、畳みは session だけ・面の間 1 回)
          {
            // 判断は `nextWindowCollapse`(test される)── ここは当てるだけ
            const next = nextWindowCollapse(windowPanesApplied, view, false, openedByUs);
            windowPanesApplied = next.applied;
            if (next.step.kind === 'collapse') {
              applyPaneVisibility(root, appPanes.sessionOnly(null, next.step.panes));
            } else if (next.step.kind === 'release') {
              const back = appPanes.releaseWindowCollapse();
              if (back !== null) applyPaneVisibility(root, back);
            }
          }
          // ⚠ **その場で塗り直す** ── 旗を倒しただけでは、次に何かが起きるまで
          //    古い帯が残る(離れた瞬間に「メインのタブ経由です」が戻るべきである)
          app.repaintStatus();
          // 🔑 題名の形は `paintTitle` 1 か所(直前は**ここに直書き**していたので、
          //    `onHold` を通らない付箋には永久に届かなかった ── 着地前レビュー ⚠3)
          app.repaintWindowTitle();
        },
        /**
         * 🔴 **付箋の窓であることを、題名と帯に伝える**(#685 着地前レビュー 🔴1 / ⚠3)。
         * ⚠ 判断(何をもって付箋か)は `deep-link.ts` に在る ── ここは旗を持つだけ。
         */
        onHoldEntry: (holding) => {
          // 🔴 **こちらが開いた窓のときだけ付箋とみなす**(着地前レビュー 🔴1)──
          //    user が写した URL で開いたふつうのタブを付箋扱いにしない
          heldNoteWindow = holding && openedByUs;
          app.repaintStatus();
          app.repaintWindowTitle();
          // 🔴 付箋なら追記欄を出し、本文が届いたら打つ欄へ焦点を入れる(#690 ② A′ / I4)
          app.setNoteWindowBar(heldNoteWindow);
          if (heldNoteWindow) app.enterNoteWindow();
        },
        fail: (error) => app.dispatcher.dispatch({ type: 'OP_FAILED', error }),
        // ⚠ 面が変わったら断片を消す(見ている間だけ残す)
        onViewChange: (fn) => app.dispatcher.onState((s) => fn(s.viewMode)),
        /**
         * 🔴 **住所を、いま見ているノートへ追随させる**(#689 案 B)。
         * ⚠ 判断(名乗っている断片か / 履歴を積まないか)は `deep-link.ts` に在る
         *   ── この file はどの test からも実行されない(CLAUDE.md § 2)。
         */
        onSelectedEntry: (fn) => app.dispatcher.onState((s) => fn(s.cid, s.selectedLid)),
        // ⚠ 開いたままのタブでアドレスへ足したときも効かせる
        onHashChange: (fn) => {
          window.addEventListener('hashchange', fn);
          return () => window.removeEventListener('hashchange', fn);
        },
      });
      // boot 完了の正本契約(P3-8): smoke / probe は DOM 属性で待つ。
      // PKC2 の教訓 ── 「#root 存在待ち」は HTML load 段階で通過して flake 化する
      // 🔴 左の列の帯を、印を立てる前に同期で 1 段へ収める(#1621)
      fitSidebarBars(root);
      root.setAttribute('data-pkc-boot', 'ready');
      // 🔴 輪郭の近接発光(B2)。付けない環境(動きを減らす / 指の端末 / マウス無し / スマホ幅)ではリスナーを付けない
      installNeonGlow(document);
      // 🔴 文書ルートを動かさない(画面全体が下へスクロールして追記欄の下に空白が出る不具合)
      installRootScrollGuard(window);
      // 描き直しでゾーン(ログの本文・情報ペイン)が差し替わっても、ポインタが止まったまま付け直す(ゾーンの外にいる間の仕事は 0)
      app.dispatcher.onState(() => revalidateNeonGlow());
      preboot?.booted(); // 以後は勝手に読み直さない(下書きを巻き込まない)
      // 🔴 数字の整形の初回の読み込み(11〜13ms)を、最初の操作の最中ではなく手が空いた時へ(#878)
      scheduleNumberFormatWarmup(window);
      /**
       * 🔴 **起動のたびに、軽く検める**(#1007 段①)。⚠ **刻印の後**に始める ──
       *   起動を遅くしない。結末は DOM 属性に出す(smoke / probe の観測点 ──
       *   `data-pkc-boot` と同じ検査のための契約)。
       */
      void app.startupIntegrity().then((outcome) => {
        root.setAttribute('data-pkc-integrity', outcome);
      });
      /**
       * 📣 お知らせ(P11 段⑤)。⚠ **boot 完了の刻印より後**に出す ──
       * 先に出すと、まだ何も映っていない画面に帯だけが立つ。
       * ⚠ `watchForUpdate` より前でよい(別の行なので重ならない)。
       */
      /**
       * 🔴 **1 つの物のために開いた窓では出さない**(#685 動線レビュー 欠陥 1)。
       * ⚠ 判断は `deep-link.ts` の `isPurposeWindow` に在る ── この file は
       *   どの test からも実行されないので、条件をここへ書かない。
       */
      if (!isPurposeWindow({ view: heldViewWindow, note: heldNoteWindow })) {
        app.presentAnnounce();
      }
      // 🔄 更新の案内(P7 段⑤)。⚠ 自動では交代させない ── 交代は旧 build の
      // cache を消すので、user が押したときだけ・押したタブだけを再読込する
      const registered = registerSw();
      void watchForUpdate(
        navigator.serviceWorker as unknown as UpdateContainer,
        registered,
        (apply) => app.presentUpdate(apply),
        () => location.reload(),
        (reload) => app.presentUpdateElsewhere(reload),
      );
      /**
       * 🔴 **初回訪問だけ 1 回読み直して分離を成立させる**(#111)。
       *
       * 本番(GitHub Pages)の COOP/COEP は SW が被せるが、**SW は自分を登録した
       * 文書を制御していない** ── その 1 回だけ分離しない。判断(いつ読み直すか /
       * どこで諦めるか)は `coi-reload.ts` に在る。ここは配線だけ。
       *
       * ⚠ **成功側にしか置かない。** boot が失敗した画面を読み直すと、user が
       * 読むべき理由が消える(失敗側は登録だけして終わる)。
       */
      void applyIsolationReload({
        registration: registered,
        ready:
          'serviceWorker' in navigator
            ? (navigator.serviceWorker.ready as unknown as Promise<{ active: unknown }>)
            : null,
        globals: globalThis,
        session: typeof sessionStorage === 'undefined' ? null : sessionStorage,
        reload: () => location.reload(),
      });
      if (import.meta.env.DEV) {
        // probe / 手元検証用の導線(DEV のみ)
        (window as unknown as Record<string, unknown>).__APP__ = app;
      }
    })
    .catch((e: unknown) => {
      // boot 失敗を白画面にしない(review A-1)。とくに「未来ビルドの DB を
      // 明示 reject」(schema-migration-policy)はユーザーに見えなければ意味がない
      root.setAttribute('data-pkc-boot', 'error');
      // ⚠ 失敗しても「boot は終わった」── 勝手な読み直しで理由が消えると、
      // user は何が起きたか分からないまま同じ画面を見続ける
      preboot?.booted();
      /**
       * 🔴 **握った書込 lease を返す**(user 報告 2-14)。返さないと、この失敗した
       * タブが開いている間ずっと**他のタブが待たされる**。
       */
      bootLease?.release();
      bootLease = null;
      bootStoreClient?.terminate();
      bootStoreClient = null;
      const message = e instanceof Error ? e.message : String(e);
      /**
       * 🔴 **OS から渡されたファイルを黙って消さない**(同 2-14)。
       *
       * 受け口(`armLaunchQueue`)は成功側にしか張っていない ── これは**正しい**
       * (張ると LaunchParams が consume され、取りこぼしの責任が browser から
       * アプリへ移る。失敗側で consume したらファイルは本当に消える)。
       * ⚠ だから**消えていないことを伝える** ── 直して読み直せば渡ってくる。
       */
      const handoff =
        'launchQueue' in window
          ? '\n(ファイルから開いた場合、そのファイルはまだ渡されていません。原因を直して再読み込みすると開きます)'
          : '';
      // 🔑 原因が分かる物は日本語で言う(判断は main.ts に置かない ── test から実行されないため)
      /**
       * 🔴 **「バックアップ」も出す**(#1163 依頼 208)── 起動に失敗すると左下のバックアップは画面に無く、ノートを取り出す道が
       *   1 つも無かった。押すと保存領域を開き直して、読める範囲を `.pkc3-part.zip` で保存する(`boot-rescue.ts`)。
       */
      const blobs = new AssetBlobStore();
      showBootFailure(
        root,
        bootFailureText(message),
        handoff,
        undefined,
        bootWasPortable === true
          ? undefined
          : () =>
              bootRescueBackup({
                open: openStoreForRescue,
                assets: { listKeys: (c) => blobs.listKeys(c), get: (c, key) => blobs.get(c, key) },
                title: CONTAINER_TITLE,
                download: downloadBlob,
              }),
        BOOT_RESCUE_WORKING,
      );
      // ⚠ boot が失敗しても登録はする ── 次回この人がオフラインで開けるかは
      // 登録が済んでいるかで決まる(段⑤ の意図。競合を避けて失敗側にも置いた)
      /**
       * 🔴 **待機中の新しい版が在るなら、自分で乗り換える**(#115)。
       *
       * 起動を壊す SW が active になると、直した版を配っても **waiting のまま**で、
       * 交代を促す案内は**起動しないと出ない** ── 詰みになる(2026-08-11 に実際に
       * 作ってしまい、実測で再現した)。起動できていないタブには「開いたままの
       * 作業を巻き込まない」という自動交代を避ける理由が**当てはまらない**。
       *
       * ⚠ 段取り(`SKIP_WAITING` → `controllerchange` → 読み直し)は
       * `watchForUpdate` のものをそのまま使う ── 2 つ目を書かない。
       * ここは「案内を見せずに即押すか」を `applyBootRecovery` に決めさせるだけ。
       */
      void watchForUpdate(
        navigator.serviceWorker as unknown as UpdateContainer,
        registerSw(),
        (apply) =>
          void applyBootRecovery({
            bootFailed: true,
            session: typeof sessionStorage === 'undefined' ? null : sessionStorage,
            apply,
            // 🔴 版ごとに 1 回(#2214)── 本体の script の URL は配備ごとに変わる
            build: import.meta.url,
          }),
        () => location.reload(),
      );
    });

}

bootstrap();
