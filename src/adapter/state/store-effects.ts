/**
 * effect 層(P3 設計メモ §1): DomainEvent を購読して store I/O を行い、
 * SystemCommand で reducer に還流する。reducer は純粋のまま。
 *
 * **直列化(storage review #5 の解消)**: store への op は 1 本の promise chain に
 * 直列化する。worker handler が将来 async 化しても、app 側から見た op 順序は
 * ここで保証される(「init 以外は同期」という暗黙 invariant に依存しない)。
 */
import { keepOfferActions } from '@adapter/ui/render/offer-keep';
import {
  kindRefusedText,
  moveRefusedText,
  notYetSavedText,
  quotedTitle,
  relationRefusedText,
  renameRefusedText,
  reorderMissingText,
  reorderRefusedText,
  trashRefusedText,
} from '@features/message/caution-events';
import type { DataflowEvalRequest, DataflowEvalResult } from '@features/dataflow/eval-request';
import { bodySaveEditingText, bodySaveErrorText, errorText } from '@features/error-text';
import type { EntryStamps, EntryUpsert } from '@adapter/platform/storage/schema';
import { extractMeta, type FlavorExtract } from '@features/flavor';
import { appMessagePost } from '@adapter/platform/message-post';
import { messageKindFilter } from '@adapter/platform/message-filter';
import { duckHeldExpiredOf } from '@adapter/platform/duckdb/duckdb-lease';
import { filterMessageBody, SYSTEM_MESSAGE_LID } from '@features/message/message-log';
import { PersistOnce, type PersistState } from '@adapter/platform/storage-persist';
// 🔴 追記の楽観検査(#178)── 「読んだ本文」を worker と突き合わせるための指紋
import { contentHash64Hex } from '@adapter/platform/storage/content-hash';
/**
 * ⚠ **follower の諦める時刻を、こちらの上限の根拠にする**(#681 段②)── 2 か所に
 *   別の数を書かない(§7 同じ値が複数の場所にある)。
 */
import { REQUEST_TIMEOUT_MS, ReplyTimeoutError, type LateReply } from '@adapter/platform/storage/store-proxy';
import { isUnknownOpError } from '@adapter/platform/storage/resolve-container-compat';
import { appendBlock } from '@features/markdown/text-ops';
import { endsInsideOpenBlock } from '@features/markdown/place-notation';
import {
  SCHEMA_COLUMNS_SQL,
  SCHEMA_CSV_SQL,
  SCHEMA_FK_SQL,
  countsSql,
  schemaTableNames,
  renderSchemaDigest,
  schemaNoteTitle,
  type Cell as SqlCell,
  type Grid as SchemaGridView,
} from '@features/query/schema-digest';
import {
  appendIntoSection,
  insertedLines,
  insertedRun,
  resolveAppendAt,
} from '@features/markdown/append-target';
import {
  applyBodyRewrite,
  bodyRewriteRefusal,
  isRepeatAlreadyDone,
  applyTagsToBody,
  applyTaskRun,
  taskRunNotice,
  colorRewriteNotice,
  attachmentNameRewriteNotice,
} from '@features/markdown/body-rewrite';
import { applyChapterRestore } from '@features/markdown/chapter-split';
import { fixSpeakers, speakersFixNotice } from '@features/capture/speakers';
import { transcriptLinesOf } from '@features/capture/contact-sheet-layout';
import { tableFormatDropsInfo } from '@features/markdown/table-convert';
import { placeUndoNotice } from '@features/markdown/place-undo-notice';
import { cutLines, insertLines } from '@features/markdown/line-move';
import { clipPreview } from '@features/relation/dual-pane';
import { collectSubtreeLids, splitRestoredEdges } from '@features/relation/tree';
import { smartLidsOf } from '@features/relation/filer-list';
import {
  EMPTY_SMART,
  isSmartEmpty,
  countUnreadSmartConds,
  readSmartSpec,
  needsRescan,
  smartWriteError,
  smartCondError,
  smartQueryOf,
  withSmartField,
  withSmartTag,
  withSmartTagRenamed,
  writeSmartSpec,
  type SmartCondResult,
  type SmartField,
  type SmartQuery,
  type SmartSpec,
} from '@features/smart/smart-spec';
import { frontmatterLineCount, frontmatterProblem, spliceFrontmatterKeys } from '@features/markdown/frontmatter';
import { buildTiles, withBuiltinTiles, type TileSource } from '@features/launcher/tiles';
import {
  appGroupIconsOf,
  appGroupOrdersOf,
  writeAppGroupIcon,
  writeAppGroupOrder,
} from '@features/launcher/app-group-spec';
import type {
  GroupResult as QueryGroups,
  KeyResult as QueryKeys,
} from '@features/query/group-by';
// ⚠ 「未設定」の綴りは features 側の 1 か所(`''`)── ここで書き写さない(§7)
import { TAGS_KEY, UNSET as QUERY_UNSET } from '@features/query/group-by';
import { readAttachmentMeta } from '@features/flavor/attachment-flavor';
// 🔴 添付の .csv / .tsv / .xlsx を「調べる相手」として選べるようにする(#854 段① / 段③)
import {
  duckDbReadableSourceOf,
  guestTableNameOf,
  isDuckDbOnlySource,
  sqlGuestSourceOf,
  sqliteConvertSourceOf,
  type DuckDbReadableGuestSource,
  type SqliteConvertGuestSource,
} from '@features/query/sql-guest-source';
import type { SqliteExportedTable } from '@features/query/sqlite-ndjson';
import { EMPTY_DUCK_COPY, copyDigestNotes, type DuckDbCopyReport } from '@features/query/duckdb-copy-report';
import { userCopyOf } from '@features/query/duckdb-copy';
// 🔴 手持ちのファイルも同じ選び所から開く(#854 段②)
import { isSqlLocalFileLid } from '@features/query/sql-local-file';
import { duckRunFailureText, sqlRunFailureText } from '@features/query/sql-guard';
import {
  captureItemsFrom,
  type CaptureSource,
} from '@features/capture/capture-item';
import { collectEntryTags } from '@features/flavor/entry-tags';
import { kindChangedNotice } from '@features/flavor/kind-change';
import { MAX_TAGS, sameTag } from '@features/flavor/tags';
import type { TaskScan } from '@features/schedule/task-cards';
import type { ContactScan } from '@features/contact/contact-card';
import type { WorkLogScan } from '@features/timer/work-log';
import type { SnippetScan } from '@features/snippet/snippet-table';
import type { SearchDetailRow } from '@features/filter/search-snippet';
import { tagQueryOf } from '@features/filter/tag-query';
import { splitLabelQuery } from '@features/filter/label-query';
import type { Relation } from '@core/model/entry-meta';
import type { Dispatcher } from './dispatcher';
import type { AppState, TagInputField, TagUndoGroup } from './app-state';
import {
  sectionSaveFailureNote,
  codeSaveFailureNote,
  SECTION_SAVE_ANOTHER_WINDOW_NOTE,
  ENTRY_GONE_NOTE,
  SECTION_SAVE_NOT_FOUND_NOTE,
  CODE_SAVE_NOT_FOUND_NOTE,
  blockedActionNote,
  APPEND_OPEN_BLOCK_REFUSAL,
  APPEND_TEXT_OPEN_BLOCK_REFUSAL,
} from './app-state';
import { baseLidOfKey } from '@features/markdown/section-embed';
import { replaceSectionByHeading } from '@features/markdown/append-target';
import { replaceCodeFenceContent } from '@features/markdown/code-fence-edit';

/**
 * effect 層が必要とする store 面(test では fake を注入)。
 * persistEntry は**行全体(抽出列込み)**を受け取る ── 抽出は reducer の
 * COMMIT_EDIT が FlavorSpec.extract で行い、PERSIST_ENTRY イベントに載せて
 * 届く(review K の解消)。effect 層は実行時に state を参照しない
 * (時間差窓 C-1 の解消 ── 発火時に確定した行をそのまま書く)。
 */
/** 編集の保存で、別のタブが先に消していたノートを作り直したとき(依頼 108 A)。 */
export const RECREATED_BY_SAVE_TEXT =
  'このノートは別のタブでゴミ箱へ移されたか、消されていました。保存したので、ノートとして戻っています';

/** ゴミ箱から戻そうとしたノートが、もう戻っていたとき(別のタブで先に戻した。#1087)。 */
export const TRASH_ALREADY_RESTORED_TEXT = 'このノートはもうゴミ箱から戻っています(別のタブで戻したかもしれません)。上書きしていません';

export interface StorePort {
  getBody(lid: string): Promise<string | null>;
  /**
   * 本文の全文検索(#181)。⚠ **省略可** ── 検索を持たない環境(test の fake や
   * 旧い配線)では題名の絞り込みだけが効く(壊れるのではなく、機能が減るだけ)。
   * ⚠ **`truncated` を捨てない**(#680)── worker は上限(200 件)で切ったことを
   *   返しているのに、直す前はここで `.lids` だけ取って**黙って落としていた**。
   *   user から見ると「201 件目からは無い」に読める(§1「無言の欠落」)。
   */
  /** @param within 🔴 開いているフォルダの中身(依頼 336)── 渡すと、その中の当たりも 200 件まで返す */
  searchEntries?(query: string, within?: readonly string[]): Promise<{ lids: string[]; truncated: boolean }>;
  /**
   * 探す面の検索(#680)── 題名 + 抜粋 + 関連度。⚠ **省略可**(古い worker が
   * service worker のキャッシュに残っている端末では未知の op になる ── そのとき
   * 面は「この版では探せません」と断るだけで、左の列の絞り込みは効いたまま)。
   */
  searchDetail?(query: string): Promise<{ rows: SearchDetailRow[]; truncated: boolean }>;
  /**
   * 🔴 **打った SQL を読むだけで走らせる**(#681 段②)。⚠ **省略可** ── 古い worker が
   *   service worker のキャッシュに残っている端末では未知の op になる。そのとき
   *   面は「この版では打てません」と断るだけで、ほかは今までどおり動く。
   * ⚠ 渡す字は**全角を直した後**(`checkReadOnlySql` の `sql`)── 元の字を渡すと、
   *   日本語入力のまま書いた人だけ構文エラーになる。
   */
  /**
   * 🔴 **ノート内データフロー(SQL の仮想ビュー)を、使い捨ての `:memory:` で評価する**(#2115 PR-3)。
   * ⚠ **省略可** ── 古い worker では未知の op になる(面は「この版では評価できません」と断るだけ)。
   */
  runNoteDataflow?(input: DataflowEvalRequest): Promise<DataflowEvalResult>;
  runReadOnlySql?(
    sql: string,
    limits: { maxRows: number; maxSteps: number; maxMs: number; guest?: boolean },
  ): Promise<{
    columns: string[];
    rows: Array<Array<string | number | null>>;
    truncated: boolean;
    ms: number;
  }>;
  /**
   * 🔴 **取り込んだ `.sqlite` / `.csv` / `.tsv` を開く / 手放す**
   *   (#681 段③ の 2 つ目、#854 段①)。
   * ⚠ 古い口(持っていない port)では**機能が減るだけ**にする ── 落とすと画面ごと止まる。
   * ⚠ `source` は**省略すれば今までどおり `.sqlite` の image**として開く(後方互換)。
   *   `truncated` は上限で切ったときだけ `true`(`.sqlite` は常に `false`)。
   */
  openSqlGuest?(
    image: Uint8Array,
    source?: SqliteConvertGuestSource,
  ): Promise<{ tables: string[]; bytes: number; truncated: boolean; sjis?: boolean }>;
  closeSqlGuest?(): Promise<null>;
  /**
   * 🔴 **`.sqlite` を DuckDB 用の NDJSON の写しにする 3 つの口**(#682 段④d。開く / 表を 1 つ写す / 閉じる)。
   *   ⚠ 省略可(古い worker では機能が減るだけ ── DuckDB で `.sqlite` を引くときに理由を言って断る)。
   *   ⚠ **3 つそろって在るときだけ**使う(1 つでも欠ければ「口が無い」扱い)。
   * ⚠ 呼ぶのは **DuckDB の器**(`duckdb-runner.ts`)で、effect 層は呼ばない ──
   *   DuckDB は storage worker を通さない設計(`runDuckDbSql`)だが、**行を読むのだけは
   *   sqlite を持つ storage worker の仕事**である。
   */
  openSqliteExport?(
    image: Uint8Array,
  ): Promise<{ session: string; tables: string[]; views: string[]; ftsTables: string[] }>;
  exportSqliteTable?(
    session: string,
    table: string,
    maxTableBytes: number,
  ): Promise<SqliteExportedTable>;
  closeSqliteExport?(session: string): Promise<null>;
  /**
   * 🔴 このノートを参照しているノート(#348)。⚠ **optional** ── 古い worker が
   * service worker のキャッシュに残っている端末では未知の op になる。
   */
  findBacklinks?(lid: string): Promise<{ lids: string[]; truncated: boolean; titleOnly?: string[] }>;
  /** 🔴 リンクのない言及(#1966 4-1)。⚠ **optional**(古い worker・test の fake では行ごと出さない)。 */
  findUnlinkedMentions?(lid: string): Promise<{ items: Array<{ lid: string; count: number }>; truncated: boolean }>;
  /** 🔴 前の日の未完了を引き継ぐ(#1966 4-4)。⚠ **optional**。 */
  carryOverTasks?(
    lid: string,
    sourceLid: string,
  ): Promise<{ wrote: Array<{ lid: string; body: string; stamps: EntryStamps }>; moved: number }>;
  /** 🔴 言及をリンクに変える(#1966 4-1)。⚠ **optional**。 */
  linkMentions?(
    lid: string,
    sourceLid: string,
  ): Promise<{ wrote: { lid: string; body: string; stamps: EntryStamps } | null; links: number }>;
  /**
   * 集計(#184)。⚠ **省略可** ── 持たない環境(test の fake / 旧い配線)では
   * 面が「この版では数えられません」と断るだけで、他は壊れない。
   * ⚠ 返るのは**束ねた結果**だけで、本文は 1 バイトも渡らない。
   * ⚠ 目録と表は **1 回の走査**で返る(`key` が `null` なら表は `null`)。
   */
  queryScan?(key: string | null): Promise<{ keys: QueryKeys; groups: QueryGroups | null }>;
  /**
   * 🔴 **スマートフォルダの中身**(#421 段①)。⚠ **省略可** ── 持たない環境
   * (test の fake / service worker に残った旧い worker)では、その入れ物が
   * 「この版では集められません」と断るだけで、他は壊れない。
   * ⚠ 返るのは **lid と件数**だけで、本文は 1 バイトも渡らない。
   */
  smartScan?(lid: string, query: SmartQuery): Promise<{ lids: string[]; total: number }>;
  /**
   * カンバンの札(#277 段②-b)。⚠ **省略可** ── 持たない環境(test の fake /
   * service worker に残った旧い worker)では面が「集められません」と断る。
   * ⚠ 返るのは**項目だけ**で、本文は 1 バイトも渡らない(worker の中で舐める)。
   */
  taskScan?(): Promise<TaskScan>;
  /**
   * 🔴 **連絡先**(#278 段①)。⚠ **省略可** ── 持たない配線では面が
   * 「集められません」と断る(予定と同じ規律)。
   * ⚠ 返るのは**連絡の手段だけ**で、本文は 1 バイトも渡らない。
   */
  contactScan?(): Promise<ContactScan>;
  /** 🔴 計った時間(本文の「作業」の行。#683 ①)。⚠ 省略可 ── 持たない配線では面が「集められません」と断る。 */
  workLogScan?(): Promise<WorkLogScan>;
  /**
   * 🔴 **雛形を集める**(#196 / B-2)。⚠ **省略可** ── 持たない配線では
   * 雛形の機能が丸ごと畳まれる(壊れるのではなく、`/` にも `Tab` にも出ない)。
   */
  snippetScan?(): Promise<SnippetScan>;
  /**
   * 指定した lid の本文を **1 往復で** 取る(P7b review L-7)。
   * ⚠ 無い lid は結果に出ない ── 呼び側は「読めたものだけ」を受け取る。
   */
  getBodies(lids: string[]): Promise<Array<{ lid: string; body: string }>>;
  /**
   * 本文を **まとめて** 取る(P6d ── 書出し用)。
   * `getBody` を N 回呼ぶと 5000 entry の書出しが 5000 往復になる。
   * `maxBytes` は 1 メッセージの合計の目安(1 件目は必ず返る)。
   */
  listBodies(
    after: { entryOrder: number; lid: string } | undefined,
    maxBytes: number,
  ): Promise<{
    rows: Array<{ lid: string; body: string }>;
    done: boolean;
    next?: { entryOrder: number; lid: string };
  }>;
  /**
   * 本文の書込(P5c: 履歴の鎖の維持も worker が同 tx で行う)。
   * `checkpoint: true` = 変更前の body を履歴に 1 件積む。既定(amend)は
   * 履歴を伸ばさず鎖の頭を張り替えるだけ ── toggle / rename はこちら。
   */
  /**
   * ⚠ `parent` を渡すと **同じ tx で居場所も張る**(#258)── 渡さなければ辺に触らない。
   * 作成を 2 手に割ると、その隙にタブを閉じたとき**親だけ飛ぶ**(実測)。
   */
  /**
   * 🔴 **題名だけを書き換える**(#178、2026-08-22)。⚠ optional にしない ──
   * 配線を落としても tsc が黙ると、戻ってくる症状は「改名で別の窓の本文が消える」
   * という**いちばん気づけない形**である(CLAUDE.md §7 の待ちの口と同じ理由)。
   * @returns 行が消えていれば `null`
   */
  renameEntry(lid: string, title: string): Promise<EntryStamps | null>;
  /**
   * 🔴 **並びだけを書き換える**(#178 の残り、2026-08-24)。⚠ optional にしない ──
   * 理由は上と同じで、配線を落としても tsc が黙ると
   * 「並べ替えで別の窓の本文が消える」という**いちばん気づけない形**で戻ってくる。
   * @returns 行が消えていれば `null`
   */
  reorderEntry(lid: string, entryOrder: number): Promise<EntryStamps | null>;
  /**
   * 🔴 **並べ替えの何行かを 1 つの tx で**(#2335)。1 行でもノートが無ければ何も書かず `missing` にその lid。
   * ⚠ **省略可** ── 持たない配線(古い fake)では 1 行ずつ書く(今までどおり)。旧い worker が「未知の op」と断った時も 1 行ずつへ落ちる。
   */
  reorderEntries?(
    rows: ReadonlyArray<{ lid: string; entryOrder: number }>,
  ): Promise<{ stamps: EntryStamps[]; missing: null } | { stamps: null; missing: string }>;
  /**
   * 🔴 **添付の実体を差し替え、参照を書き換える**(#205 / #178 の残り / #212、2026-08-25)。
   *
   * ⚠ **optional にしない** ── 理由は上の 2 つと同じで、配線を落としても tsc が
   * 黙ると「Office で保存すると別の窓の本文が消える」という**いちばん気づけない形**で
   * 戻ってくる。
   * 🔑 **走査も書込も worker の同じ tx** ── 呼び側は本文を 1 バイトも運ばない。
   */
  replaceAssetRefs(input: {
    targetLid: string;
    newKey: string;
    newHash: string | null;
    newBytes: number;
    newName: string;
    newMime: string;
    savedAt: string;
  }): Promise<{
    problem: 'missing-entry' | 'missing-asset' | null;
    unchanged: boolean;
    wrote: Array<{ lid: string; body: string; stamps: EntryStamps }>;
    stale: string[];
    overBudget: boolean;
  }>;
  /**
   * 🔴 **改名のとき、ほかのノートのリンクの字を新しい題名へ**(#1163 依頼 177、#1648)。
   * ⚠ **省略可** ── 持たない配線(古い fake)では**何もしない**(改名そのものは通る。機能が減るだけ)。
   * 🔑 走査も書込も worker の同じ tx。`skipLids` は書き換えない(編集中の)ノート。
   */
  renameLinkTexts?(input: {
    lid: string;
    oldTitle: string;
    newTitle: string;
    skipLids: readonly string[];
    /** 🔴 改名したノートの題名がいまこれの時だけ書き換える(#2335)。 */
    onlyIfTitle?: string;
  }): Promise<{
    wrote: Array<{ lid: string; body: string; stamps: EntryStamps }>;
    links: number;
    /** 🔴 書き換えなかった `[[旧い題名]]` を持つノートの数と理由(#2406)。省略 = 無い(旧い worker も返さない)。 */
    kept?: { notes: number; reason: 'same-title' | 'old-title-shared' | 'unwritable' };
    takeover?: { notes: number };
  }>;
  persistEntry(
    entry: EntryUpsert,
    opts?: {
      checkpoint?: boolean;
      parent?: { parentLid: string | null; relationId: string };
      /**
       * 🔴 **読んだ本文の hash**(#178)。渡すと、行の本文がそれと違っていたら
       * **1 バイトも書かず** `conflict: true` を返す。⚠ 省略時は last-write-wins。
       */
      expectHash?: string;
      /** 🔴 既に在る行の題名・種類・並びを保つ(本文だけ書く。#1087)。 */
      keepMeta?: boolean;
    },
  ): Promise<EntryStamps>;
  /**
   * trash snapshot を積んで entries から落とす(P5a)。冪等。
   * ⚠ **relations は消さない**(2026-08-05)── 消すとゴミ箱から戻しても
   * 居場所が戻らない。本当の処分は `purgeTrash`。
   */
  deleteEntry(lid: string, opts?: { untouched?: boolean }): Promise<void>;
  /**
   * 居場所を張り替える(フォルダ整理)。`parentLid: null` = ルートへ。
   * ⚠ 1 op = 1 tx ── 「落として張る」を割らない。
   */
  setEntryParent(
    lid: string,
    parentLid: string | null,
    relationId: string,
    /** 🔴 2 本目以降の親(依頼 227 A)。省略 = 1 本だけ。 */
    alsoIn?: ReadonlyArray<{ parentLid: string; relationId: string }>,
    /** 🔴 同じ tx で書く並び(#2335)。省略 = 並びに触らない。 */
    entryOrder?: number,
  ): Promise<{ orderWritten: true } | null | void>;
  /**
   * 🔴 **関係を作る・書き換える**(#185)。⚠ **省略可** ── 持たない配線
   * (古い test の fake)では関係の追加が効かないだけで、他は動く。
   */
  upsertRelation?(rel: {
    id: string;
    fromLid: string;
    toLid: string;
    kind: string;
  }): Promise<void>;
  /** 🔴 **関係を消す**(#185)。⚠ 冪等(2 回押しても壊れない)。 */
  deleteRelation?(id: string): Promise<void>;
  /**
   * 🔴 **関係を読む**(2026-08-06。ゴミ箱からの復元で居場所を戻すために要る)。
   *
   * `deleteEntry` は relations を消さない(戻せなくなるので)が、**常駐の
   * `state.relations` からは落ちている** ── 復元のときに disk から読み直さないと
   * 「戻したのにフォルダの外に出ている」になる(user 報告 2-9)。
   */
  listRelations(): Promise<Array<{ id: string; kind: string; from_lid: string; to_lid: string }>>;
  listRevisionMetas(entryLid: string): Promise<
    Array<{
      id: string;
      rev_order: number;
      created_at: string | null;
      title: string | null;
      archetype: string | null;
    }>
  >;
  /**
   * 🔴 **版ごとの増減行数**(#398 段①)。⚠ **本文は返らない**(数だけ)。
   * ⚠ `null` = 数えられない(全文で持っている版)。0 と潰さない。
   */
  revisionDiffStats(
    entryLid: string,
  ): Promise<Array<{ id: string; added: number | null; removed: number | null }>>;
  getRevision(revId: string): Promise<{
    body: string;
    title: string | null;
    archetype: string | null;
    /** 🔴 ゴミ箱へ移した版が控えた作成日時(#1087)。無ければ `null` / 省略(従来どおり「いま」)。 */
    entryCreatedAt?: string | null;
    /** 🔴 ゴミ箱へ移す前の並びの位置・更新日時の控え(依頼 106 A・300 A)。無ければ `null` / 省略。 */
    entryOrder?: number | null;
    entryUpdatedAt?: string | null;
  } | null>;
  listTrash(): Promise<
    Array<{
      id: string;
      entry_lid: string;
      created_at: string | null;
      title: string | null;
      archetype: string | null;
    }>
  >;
  /** 🔴 `lid` を渡すと、その 1 件だけ完全に消す(依頼 301 A)。省略 = ゴミ箱を空にする。 */
  purgeTrash(lid?: string): Promise<{ purged: number }>;
}

/**
 * 購読を解く関数。**`settled()` を生やしてある**(呼び側は今までどおり
 * `dispose()` として呼べる)。
 */
export interface StoreEffects {
  (): void;
  /**
   * 🔴 **飛んでいる書込が着地するまで待つ**(2026-08-17 に実測して判明)。
   *
   * 書込はこの層の 1 本の chain に**直列化**されるが、**読みはその外**にある ──
   * `getBody` を直に呼ぶ経路(書き出し)は、chain に並んでいる書込を**追い越す**。
   * 実測(`vite preview` + 実ブラウザ、保存の直後に Word を押す):
   * **11/12 で保存前の本文**が出た(800ms 待つ対照群は 0/12)。
   * 順番はこうだった ── `upsertEntry`(改名)→ **`getBody`(書き出し)** →
   * `upsertEntry`(本文)。改名の書込が 67ms かかる間に読みが割り込んでいる。
   *
   * ⚠ **待つのは「いま並んでいる分」まで**。待っている間に積まれた仕事も
   * 拾うが、上限を置く ── 書き続ける相手(自動保存)で永久に待たない。
   */
  settled(): Promise<void>;
  /**
   * 🔴 **同じ 1 本の chain に、外からの仕事を載せる**(#195 / C-5 段③)。
   *
   * ⚠ **2 本目の待ち口を作らないため**に在る ── 拡張からの書き戻しは
   *   「読んで、古くないか検めて、書く」で、その途中に**アプリ自身の書込が
   *   割り込むと基底が変わる**。`settled()` で待ってから外で走らせても、
   *   待ち終わった直後に新しい書込が積まれれば同じことである
   *   (CLAUDE.md §7「読みは書込を追い越す」の裏返し)。
   * 🔑 だから**載せる**。載せれば順序は chain が保証する。
   *
   * ⚠ **失敗は呼び側へ返す**(chain は止めない)── ここで throw を飲むと、
   *   拡張は「書けたのか断られたのか」を永久に知れない。
   */
  run<T>(job: () => Promise<T>): Promise<T>;
}

/**
 * 🔴 **探す面が打鍵の後、何 ms 止まってから worker を叩くか**(#680)。
 * ⚠ 左の列の絞り込み(`REQUEST_SEARCH`)は打鍵ごとに叩く ── あちらは lid だけ返す
 *   軽い問い合わせで、題名の当たりが同期に出るので待たせない。こちらは抜粋と
 *   関連度を組むぶん重いので、**止まってから 1 回**にする。
 */
export const SEARCH_DETAIL_DEBOUNCE_MS = 300;

/**
 * 🔴 **SQL の答えを抱える上限**(#681 段② → #918 段③ で 500 から上げた)。
 *
 * ## ⚠ 何を守る数なのかが変わった
 *
 * 🔑 **前は「画面に載せる都合」の数**だった ── 全部 `<tr>` にすると固まるので 500。
 *   ⚠ user 要望 2026-09-14「**取得件数上限もいらない**」はこれに当たっている。
 * 🔑 **いまは描く側が窓になった**(`features/query/sql-window.ts`)ので、
 *   画面の都合は消えた ── 残るのは **抱える費用**(worker の配列 →
 *   `postMessage` の複製 → `AppState`)だけである。
 *
 * ## 🔴 だから「消す」ことはできない
 *
 * ⚠ 止めているのは時間(`SQL_MAX_MS` = 8 秒)と歩数(`SQL_MAX_STEPS` = 20 万)だが、
 *   `storage-worker.ts` に残っている実測が **「再帰 300 万行を返す = 見張り 54,000 回 /
 *   5.6 秒」** と言っている ── **300 万行は 8 秒の内側で返り、歩数の上限にも当たらない**。
 *   消すと、そういう 1 行を打った瞬間にタブが死ぬ。
 *
 * ## 🔑 値の根拠(2026-09-14、窓を入れた版で実測。実アプリ・8 列・各 3 回)
 *
 * | 行数 | `<tbody>` の `<tr>` | 押してから表まで | 引っかかり | 常駐の増分(Pss) |
 * |---|---|---|---|---|
 * | 2,000(窓に入らない) | 2000 | 0.73〜1.37 秒 | **0 本** | +64〜80 MB |
 * | 5,000 | **60** | 1.28〜1.44 秒 | **0 本** | **+19〜26 MB** |
 * | 20,000 | **60** | 1.62〜1.70 秒 | **0 本** | +41〜49 MB |
 * | 50,000 | **60** | 2.18〜2.23 秒 | **0 本** | +62〜81 MB |
 * | 100,000 | **60** | 3.11〜3.39 秒 | **0 本** | +148〜164 MB |
 * | **200,000** | **60** | **4.86〜5.16 秒** | **0 本** | **+237〜266 MB** |
 *
 * 🔑 **`<tr>` が N に依らず 60 本で止まっている**のが、窓が効いている証拠である。
 * 🔑 **20 万行でも引っかかりは 0 本**で、待ちは 5 秒 ── ここから先は
 *   **`SQL_MAX_MS`(8 秒)のほうが先に効く**ので、この数はもう「実質の天井」ではない。
 * ⚠ **20 万より上は測っていない。** 足りなければ測り直して上げる
 *   (⚠ 上げるときは**窓が効いたまま**か = `<tr>` が増えていないかを併せて見る)。
 *
 * 🔴 **測っていない次元がもう 1 つある**(2026-09-14 の着地前レビューが指摘)──
 *   上の実測は**すべて 8 列**である。⚠ `maxRows` / `maxMs` / `maxSteps` の
 *   **どれも列数と 1 升の字数を見ていない**ので、
 *   **多列の結合で 1 升が長い答え**は 1 行あたりの費用がここより高い。
 * 🔑 効いている歯止めは 2 つある(どちらもこの段では触っていない):
 *   ① 1 升は **2000 字**で切る(`storage-worker.ts`)② BLOB は**中身を運ばない**。
 *   ⚠ それでも「8 列で 20 万行が安全」から「多列でも安全」は**導けない** ──
 *   最後に残るのは `SQL_MAX_MS`(8 秒)だけである。
 * ⚠ **測っていないことは主張しない** ── ここが問題になったら、まず
 *   「多列の結合・升いっぱいの字」で同じ 4 つを測り直す。
 * ⚠ 切ったことは `truncated` で言う(黙って切らない)。
 */
export const SQL_MAX_ROWS = 200_000;

/**
 * 🔴 **進み具合の見張りが我慢する回数**(#681 段②)。
 * ⚠ **歩数**で切ると端末の速さで意味が変わらない(test でも実機でも同じになる)。
 *
 * 🔑 根拠(2026-09-09 実測、同梱 sqlite・この箱):
 *   400×400×400 の直積は **128,320 歩 / 1.36 秒**で完走した ── つまり
 *   20 万歩は「**普通に重い問い合わせは通る**」桁である。
 * ⚠ 初稿はここに「直積が **50 歩**で止まった」と書いていたが、**その 50 は
 *   `sqlite-capabilities.test.ts` が自分で切った数**であって、この問い合わせの
 *   性質ではなかった(CLAUDE.md「一致の件数は、因果の証拠ではない」)。
 * 🔴 そして**歩数だけでは足りない** ── 1 歩の重さが 7 倍以上ぶれるので、
 *   下の `SQL_MAX_MS` と**対で**使う。
 */
export const SQL_MAX_STEPS = 200_000;

/**
 * 🔴 **実時間の天井(ms)**(#681 段②、2026-09-09 の着地前レビュー)。
 *
 * ⚠ この面は**別窓**が既定なので、打つ user はたいてい follower に居る ──
 *   follower の依頼は `REQUEST_TIMEOUT_MS` で諦め、面には
 *   「**メインのタブと通信できません(応答がありません)**」という**嘘**が出る
 *   (本体は生きていて、user 自身の問い合わせで塞がっているだけ)。
 *   ⚠ しかも問い合わせは走り続けるので、**その間ノートの保存が進まない**。
 * 🔑 だから engine が**必ず先に**止まる ── `REQUEST_TIMEOUT_MS` から**引いて**決める
 *   (2 か所に別の数を書かない ── §7)。差の 2 秒は、答えを組んで返すための余白である。
 */
export const SQL_MAX_MS = REQUEST_TIMEOUT_MS - 2_000;

/** `settled()` が待つ最大の巡回数(積まれ続ける相手で永久に待たないための上限)。 */
const SETTLE_ROUNDS_MAX = 20;

/** 採ってきた表 1 枚(`runReadOnlySql` が返す形のうち、構造に要る所だけ)。 */
type SchemaGrid = { columns: string[]; rows: Array<Array<SqlCell>> };

/**
 * 🔴 **構造を採る 3 本を、1 か所で打つ**(#918 段① / 段⑤)。
 *
 * ⚠ 構造ノート(段①)と**つながり図**(段⑤)は、採る物が**同じ**である ──
 *   別々に書くと「同じ問いに答える口が 2 つ」になり、片方だけ直す形が必ず起きる
 *   (CLAUDE.md §7)。
 * ⚠ **行数だけは落ちても進む** ── 表の名前が分かってから数えるので、諦めても
 *   構造そのものは出せる(`counts` が `null` なら「行数は採れませんでした」と出る)。
 */
async function fetchSchemaGrids(
  ask: (
    sql: string,
    limits: { maxRows: number; maxSteps: number; maxMs: number; guest?: boolean },
  ) => Promise<SchemaGrid & { truncated: boolean; ms: number }>,
  opts: { maxRows: number; maxSteps: number; maxMs: number; guest?: boolean },
): Promise<{
  columns: SchemaGrid;
  fks: SchemaGrid;
  counts: SchemaGrid | null;
  csv: SchemaGrid | null;
}> {
  const columns = await ask(SCHEMA_COLUMNS_SQL, opts);
  const fks = await ask(SCHEMA_FK_SQL, opts);
  /**
   * 🔴 **本文の名前つき csv**(#918 段⑤d-2)。⚠ **客の DB では引かない** ──
   *   目録(`csv_columns`)は**この PKC の側にしか**組み立てられないので、
   *   客へ向けて打つと「そんな表は無い」で落ちる(#854 段① の作りどおり)。
   * ⚠ **落ちても進む**(行数と同じ扱い)── 目録が無い古い worker とも噛み合う。
   */
  const csv =
    opts.guest === true ? null : await ask(SCHEMA_CSV_SQL, opts).catch(() => null);
  // ⚠ 数える表の決め方は 1 か所(`schemaTableNames`。DuckDB の道と共有)
  const names = schemaTableNames(columns);
  const sql = countsSql(names);
  // ⚠ 行数が採れなくても**構造は出す**(ここだけ握り潰してよい)
  const counts = sql === null ? null : await ask(sql, opts).catch(() => null);
  return { columns, fks, counts, csv };
}

/**
 * 🔴 **表のセルの確定が失敗したとき、打った字を知らせに入れる**(#1087 の見直し 2026-10-14)。
 *
 * ⚠ セルの欄は確定した時点で閉じ(`binder.ts` の `commit` が `restore` する)、失敗しても開き直さない。
 *   知らせに字が無いと、打った字は画面のどこにも残らない。
 * 🔑 欄に開き直す道は取らない ── 表の塊は書換の往復で差し替わり、失敗した回は差し替わらないので
 *   開き直す先の升が画面に残っている保証が無い。知らせなら本文の状態に依らず必ず届く。
 * ⚠ 空にした回(消した)は、失われる字が無いので付けない。長い字は頭だけ。
 */
const CELL_NOTE_CHARS = 30;
export function typedCellNote(rewrite: { kind: string; value?: string }): string {
  if (rewrite.kind !== 'csv-cell' || rewrite.value === undefined || rewrite.value === '') return '';
  const v = rewrite.value.replace(/\s+/g, ' ');
  const head = v.length <= CELL_NOTE_CHARS ? v : `${v.slice(0, CELL_NOTE_CHARS)}…`;
  return `(入力した『${head}』は反映されていません)`;
}

/**
 * 🔴 **左の列の検索を、開いているフォルダの中でも取りこぼさない**(#1163 依頼 336 A「200 件で切れる件も直す」)。
 *
 * ⚠ 直す前は全体で先に 200 件集めてから、フォルダの表が中身だけに絞っていた ── 一致が多いと、フォルダの中の一致が
 *   1 件も出ないことがあった(「無い」と読まれる)。🔑 worker へ中身の lid を渡すと、全体の 200 件に**加えて**
 *   中の 200 件も返る(全体の当たりを読む 2 ペイン・種類の札は今までどおり)。
 * - ルート = 渡さない(全体がそのまま中身)
 * - フォルダ = 配下の全部(語を打っている間の表は配下を平らに出す ── `filerRows` と同じ集合)
 * - スマートフォルダ = 条件で当たった物(`smartLidsOf`。表の中身と同じ 1 本)
 */
export function searchWithin(state: AppState): readonly string[] | undefined {
  const scope = state.scopeLid;
  if (scope === null || !state.entryMetas.has(scope)) return undefined;
  const smart = smartLidsOf(scope, state.smartHits);
  if (smart !== null) return smart;
  const all = collectSubtreeLids(scope, state.entryMetas, state.relations);
  all.delete(scope);
  return [...all];
}

export function connectStoreEffects(
  dispatcher: Dispatcher,
  store: StorePort,
  opts: {
    /**
     * Office 一式が入っているか(#148 の組み込みタイル)。
     * ⚠ 同期で答えられる控え(`appOfficePack.isInstalled` 相当)を渡す。
     * 既定 false = 組み込みタイルを出さない(test の既存呼び出しを変えない)。
     */
    officeInstalled?: () => boolean;
    /**
     * 🔴 保存を「消えない」側へ置いてもらう係(#347)。
     * ⚠ 既定は `navigator.storage` ── **test では持たない環境が普通**なので、
     *   その場合 `unsupported` になって何も起きない(既存の呼び出しを変えない)。
     */
    persist?: PersistOnce;
    /**
     * 🔴 **飛んでいる書込がある間だけ真**(#828)。列が空 -> 非空で `true`、
     * 空に戻ったところで `false` を、**変わったときだけ** 1 回ずつ呼ぶ。
     *
     * ⚠ なぜ要るか: 題名の書換え(`RENAME_ENTRY_TITLE`)は画面を**先に**書き換えて、
     *   disk へは `REQUEST_RENAME` が**後から**飛ぶ。その間に読み直すと
     *   **題名だけが戻る** ── #828 で実測した(CPU に負荷を掛けると 1/6 で出る)。
     * 🔑 ここは**知らせる口**であって、待たせる口ではない(待つのは `settled()`)。
     * ⚠ 数えるのは **`enqueue` に載せた書込だけ** ── `afterWrites`(読み)は数えない。
     */
    onWriting?: (writing: boolean) => void;
    /**
     * 🔴 **添付の bytes を読む口**(#681 段③ の 2 つ目)。
     * ⚠ bytes は sqlite ではなく **IDB** に在るので、port では取れない ──
     *   呼び側(`main.ts`)が blob store を包んで渡す。
     * ⚠ 渡されなければ**機能が減るだけ**(選んでも理由を出して断る)。
     */
    readAssetBytes?: (assetKey: string) => Promise<Uint8Array | null>;
    /**
     * 🔴 **手持ちのファイルの bytes を読む口**(#854 段②)。
     * ⚠ `lid` は `sql-local-file.ts` が発行した合成の物 ── 呼ぶと控えは 1 回で
     *   消える(即破棄)。渡されなければ**機能が減るだけ**(選んでも理由を出して断る)。
     */
    readLocalSqlFile?: (lid: string) => Promise<Uint8Array | null>;
    /**
     * 🔴 **手持ちのファイルの大きさだけを、中身を読まずに聞く口**(#682 段④c)。
     * 🔑 DuckDB でしか読めない相手(`.parquet` / `.json`)は、選んだ時点では
     *   **1 バイトも読まない** ── それでも画面には大きさを出したいので、ここから採る。
     * ⚠ 渡されなければ「大きさは 0」と出るだけ(機能は減らない)。
     */
    localSqlFileSize?: (lid: string) => number | null;
    /**
     * 🔴 **手持ちのファイルの控えを手放す口**(#682 段④c)。
     * ⚠ 控えは**読んでも消えない**(`sql-local-file.ts` の節)ので、終端はここ ──
     *   相手を選ぶのをやめたら呼ぶ。
     * 🔴 **手放す lid を渡す。** 渡さない形にすると、選び直した回に
     *   **いま控えたばかりの file を消す**(`SET_SQL_SOURCE` は `CLOSE` → `OPEN` の順)。
     */
    releaseLocalSqlFile?: (lid: string) => void;
    /**
     * 🔴 **DuckDB で引く口**(#682 段②)。
     * ⚠ **storage worker を通さない** ── DuckDB は別の使い捨てワーカーで走る
     *   (ノートの DB の錠を握る worker に相乗りさせない ── 不可侵指示 2026-08-03)。
     * ⚠ 渡されなければ**機能が減るだけ** ── 選び所に DuckDB は出るが、押すと
     *   「この版では引けません」と断る(黙って sqlite で引かない ── 選んだ物と
     *   違う所で引くのが、いちばん気づけない外し方である)。
     */
    runDuckDbSql?: (input: {
      sql: string;
      /**
       * 🔴 **並べる相手**(1〜4 件。#918 段⑦)。⚠ 1 件目が `sqlPage.guest`、2 件目以降が足した相手。
       */
      sources: readonly {
        source: DuckDbReadableGuestSource;
        /** ⚠ 呼ばれるのは**器へ入れ直すときだけ**(同じ相手を打鍵のたびに読み直さない)。 */
        readBytes: () => Promise<Uint8Array | null>;
      }[];
      /**
       * 🔴 **器が表を読み込み始めた合図**(#682)。⚠ 呼ばれない回(読み込み済みの器で引く回)が在る ──
       *   画面の「時間がかかります」は、これが来た回にだけ出る。
       */
      onLoad: () => void;
    }) => Promise<{
      columns: string[];
      rows: Array<Array<string | number | null>>;
      truncated: boolean;
      ms: number;
      /** 🔴 いまの器へ写した報告(写せなかった表・ビュー / 全列を文字で写した表)。⚠ 省けば「言うことが無い」扱い。 */
      copy?: DuckDbCopyReport;
      /** 🔴 作った表が時間で消えていた回(#1163 依頼 370)。⚠ 落ちた回は例外の印(`duckHeldExpiredOf`)で運ぶ。 */
      heldExpired?: boolean;
    }>;
    /**
     * 🔴 **DuckDB の答えを Parquet の bytes にする口**(#918 段⑥)。⚠ `runDuckDbSql` と**同じ器**を使う。
     * ⚠ 渡されなければ**機能が減るだけ** ── 押すと「この版では書き出せません」と理由を言う
     *   (黙って別の形で書かない)。
     * 🔑 返した bytes は**呼び側(この file)が Blob へ移してすぐ手放す**。
     */
    exportDuckDbParquet?: (input: {
      sql: string;
      sources: readonly {
        source: DuckDbReadableGuestSource;
        readBytes: () => Promise<Uint8Array | null>;
      }[];
      /** 🔴 器が表を読み込み始めた合図(`runDuckDbSql` と同じ。画面の「時間がかかります」)。 */
      onLoad: () => void;
    }) => Promise<Uint8Array>;
    /**
     * 🔴 **できた file を user の手元へ落とす口**(#918 段⑥)。⚠ 渡されなければ `exportDuckDbParquet` も使えない
     *   (落とす先が無い ── 押した時点で理由を言う)。
     * 🔑 `ObjectURL` の寿命は実装が持つ(`download.ts` が終端で revoke ── 不可侵指示 2026-07-27)。
     */
    downloadFile?: (fileName: string, blob: Blob) => void;
    /**
     * 🔴 **DuckDB の器の中の構造を採る口**(#918)。⚠ `runDuckDbSql` と**同じ器**を使う(同じ相手の組なら
     *   差し込み直さない)。渡されなければ**機能が減るだけ** ── つながり図・構造ノートが
     *   「この版では採れません」と断る(黙って空の図を出さない)。
     */
    schemaDuckDb?: (input: {
      sources: readonly {
        source: DuckDbReadableGuestSource;
        readBytes: () => Promise<Uint8Array | null>;
      }[];
      /**
       * 🔴 器が表を読み込み始めた合図(#682)。⚠ 付くのは**構造をノートへ書く回**だけ(つながり図は走っている表示が無いので付けない)。
       */
      onLoad?: () => void;
    }) => Promise<{
      columns: SchemaGridView;
      fks: SchemaGridView;
      counts: SchemaGridView | null;
      /** 🔴 いまの器へ写した報告(`runDuckDbSql` と同じ物)。 */
      copy?: DuckDbCopyReport;
    }>;
  } = {},
): StoreEffects {
  let queue: Promise<void> = Promise.resolve();
  let disposed = false;
  /**
   * 🔴 **タグの名前の変更で、本文にしか書いていなかったノート**(#1163 依頼 314)。1 回目(外す)が決めて、
   * 2 回目(付ける)が読む ── 順に走る(`enqueue`)ので、間に別の頼みは入らない。
   */
  let renameBodyOnly = new Set<string>();
  // 本文の全文検索の合流(REQUEST_SEARCH)── 飛んでいる 1 本と、その間に来た最新の語
  let searchInFlight = false;
  let searchPending: string | null = null;
  // 書込の後の撃ち直しが待っている(#1087)── 飛んでいる語と同じでも送り直す
  let searchAgain = false;
  /**
   * 🔴 **調べる相手の中身を読む、たった 1 か所**(#854 段② / #682 段②)。
   *
   * ⚠ 添付なら**本文から鍵を読んで IDB を引き**、手持ちの file なら**控えを読む** ──
   *   道が 2 本あるが、**呼ぶ側はそれを知らなくてよい**。
   * ⚠ **2026-09-16 に訂正**:ここは「手持ちの file は控えを**1 回で使い捨てる**」と
   *   書いてあったが、🔴 **その形だと DuckDB が 2 人目の読み手になった時点で破れる**
   *   (開いた回が控えを消すので、走らせる回は必ず `null`)── 実測で確かめて
   *   `sql-local-file.ts` の側を直した(終端は「選ぶのをやめたとき」)。
   * 🔑 sqlite で開く道(`REQUEST_SQL_GUEST_OPEN`)と DuckDB で引く道が
   *   **同じ 1 本**を通る(§7「同じ問いに答える口を 2 つ作らない」)── 分けると、
   *   片方だけが添付を読めない、という user から見て理由の無い形になる。
   * ⚠ 読めない理由は**返さない**(`null` 1 つ)── 断り文は呼ぶ側が、その場の
   *   言葉で組む(「選んだ file を読めませんでした」/「添付の中身が見つかりません」)。
   */
  const sqlSourceBytes = async (lid: string): Promise<Uint8Array | null> => {
    if (isSqlLocalFileLid(lid)) {
      const readLocal = opts.readLocalSqlFile;
      return readLocal === undefined ? null : readLocal(lid);
    }
    const readAsset = opts.readAssetBytes;
    if (readAsset === undefined) return null;
    const body = await store.getBody(lid);
    const key = readAttachmentMeta(body ?? '').assetKey;
    return key === null ? null : readAsset(key);
  };
  /**
   * 🔴 **DuckDB の器へ差し込む相手の組を作る**(#682 段④c / #918 段⑦)。
   * 🔑 SQL を走らせる回(`REQUEST_SQL_RUN`)も、構造を採る回(`REQUEST_SQL_ER` / `REQUEST_SQL_SCHEMA`)も
   *   **ここ 1 か所**(§7)── 組み方が 2 つに分かれると、片方だけ「引けるのに構造が出ない」になる。
   * ⚠ 1 件でも組めなければ `null`(読めない相手が混じったまま走らせると、一部の表だけが無い器になる)。
   */
  const duckInputsOf = (d: {
    duck?: { lid: string; name: string };
    duckExtra?: readonly { lid: string; name: string }[];
  }): { source: DuckDbReadableGuestSource; readBytes: () => Promise<Uint8Array | null> }[] | null => {
    const asked = [...(d.duck === undefined ? [] : [d.duck]), ...(d.duckExtra ?? [])];
    const sources = asked.map((x) => duckDbReadableSourceOf(x.lid, x.name));
    const readable = sources.filter((x): x is DuckDbReadableGuestSource => x !== null);
    if (d.duck === undefined || readable.length !== sources.length) return null;
    return readable.map((source) => ({ source, readBytes: () => sqlSourceBytes(source.lid) }));
  };
  /**
   * 🔴 **構造の 3 枚を採る道を選ぶ**(#918)。つながり図(`REQUEST_SQL_ER`)も構造ノート
   *   (`REQUEST_SQL_SCHEMA`)も**ここ 1 か所**を通る(§7)。
   *
   * - `duck` が在る(`.parquet` / `.json` / 2 件以上)→ **DuckDB の器**へ(`schemaDuckDb`)
   * - それ以外 → 内蔵の sqlite へ(`fetchSchemaGrids`。今までどおり)
   *
   * @returns `null` = この版では採れない口(古い worker / 口を渡されていない)。⚠ 呼び側は**理由を言う**
   *   (黙って空の図を出さない)。採る関数を返す形にしてあるのは、`null` の判定を呼ぶ前に済ませるため。
   */
  const schemaGridsFor = (ev: {
    guest?: boolean;
    duck?: { lid: string; name: string };
    duckExtra?: readonly { lid: string; name: string }[];
  }, onLoad?: () => void): (() => Promise<{
    columns: SchemaGridView;
    fks: SchemaGridView;
    counts: SchemaGridView | null;
    csv: SchemaGridView | null;
    /** 🔴 DuckDB の器から採った回だけ(内蔵の sqlite は `null`)。 */
    copy: DuckDbCopyReport | null;
  }>) | null => {
    if (ev.duck !== undefined) {
      const schema = opts.schemaDuckDb;
      const inputs = duckInputsOf(ev);
      if (schema === undefined || inputs === null) return null;
      // 🔴 本文の csv(`csv_tables`)は **この PKC の sqlite にしか無い** ── DuckDB の器の話には出ない
      return async () => {
        const got = await schema({ sources: inputs, ...(onLoad === undefined ? {} : { onLoad }) });
        return { columns: got.columns, fks: got.fks, counts: got.counts, csv: null, copy: got.copy ?? EMPTY_DUCK_COPY };
      };
    }
    const ask = store.runReadOnlySql;
    if (!ask) return null;
    const limits = {
      maxRows: SQL_MAX_ROWS,
      maxSteps: SQL_MAX_STEPS,
      maxMs: SQL_MAX_MS,
      ...(ev.guest === true ? { guest: true } : {}),
    };
    return async () => ({ ...(await fetchSchemaGrids(ask, limits)), copy: null });
  };
  /**
   * 🔴 **中身を読まずに大きさだけ採る**(#682 段④c)。
   *
   * 🔑 DuckDB でしか読めない相手は、選んだ時点で **1 バイトも読まない** ──
   *   それでも画面は「◯◯ を調べています(表 1 個 / 1.2 MB)」と出したいので、
   *   **本文の `attachment.size`** と **`File.size`** から採る。
   * ⚠ 分からなければ `0`(「大きさが出ない」だけで、開くことは止めない)。
   * 🔴 **投げない。** ⚠ 1 稿目は上の 1 行を書きながら `store.getBody` の失敗を
   *   受けておらず、**投げると `SQL_GUEST_OPENED` も `SQL_GUEST_FAILED` も出ない**
   *   (`afterWrites` は rejection を誰も拾わない)── 画面は「調べています」も
   *   「開けません」も出ないまま止まる = この repo がいちばん嫌う**無言の dead click**。
   *   🔑 docstring の主張(「開くことは止めない」)を、実装の側で本当にする。
   */
  const sqlSourceSize = async (lid: string): Promise<number> => {
    try {
      if (isSqlLocalFileLid(lid)) return opts.localSqlFileSize?.(lid) ?? 0;
      const body = await store.getBody(lid);
      return readAttachmentMeta(body ?? '').size ?? 0;
    } catch {
      return 0;
    }
  };
  /** 探す面の debounce の手(#680)。⚠ 解くときに止める ── 解いた後に撃たない。 */
  let detailTimer: ReturnType<typeof setTimeout> | null = null;
  const officeInstalled = opts.officeInstalled ?? ((): boolean => false);
  /**
   * 🔑 タイル一覧の**出口は 1 つ**(CLAUDE.md §7「同じ値を複数の経路へ渡すものは
   * 経路ごとに pin する」の予防形)── 組み込み分の合流を dispatch 側 2 か所へ
   * 書き写さず、ここで 1 度だけ決める。
   */
  const dispatchTiles = (sources: readonly TileSource[]): void => {
    if (disposed) return;
    dispatcher.dispatch({
      type: 'LAUNCHER_TILES_LOADED',
      tiles: withBuiltinTiles(buildTiles(sources), { office: officeInstalled() }),
    });
  };

  /**
   * 🔴 **積んだ書込の通し番号**(2026-09-08、#759)。
   * 走査が「自分は列のどこまでを読むのか」を言えるようにするためだけに在る ──
   * ⚠ これが無いと、待っている走査を畳んでよいかを**判断できない**(下の `scanAfterWrites`)。
   */
  let writeSeq = 0;

  /**
   * 🔴 **いま飛んでいる書込の本数**(#828)。0 に戻った瞬間が「disk へ届いた」である。
   * ⚠ `settled()` とは別物 ── あちらは**待つ**、こちらは**外へ知らせる**。
   */
  let inFlight = 0;
  const tellWriting = (writing: boolean): void => {
    try {
      opts.onWriting?.(writing);
    } catch {
      // ⚠ 知らせ先が投げても書込の列は止めない(知らせはおまけである)
    }
  };

  /** 全 store op を単一 chain に直列化(順序保証)。op の失敗は chain を殺さない。 */
  const enqueue = (op: () => Promise<void>): void => {
    writeSeq += 1;
    inFlight += 1;
    if (inFlight === 1) tellWriting(true);
    // ⚠ **失敗しても減らす** ── 減らさないと「永遠に書いている」で固まる
    const leave = (): void => {
      inFlight -= 1;
      if (inFlight === 0) tellWriting(false);
    };
    queue = queue.then(op, op).then(leave, leave);
  };

  /**
   * 🔴 **いま飛んでいる書込の後ろで走らせる。ただし列には積まない**
   *   (2026-09-05、着地前レビュー 2-A)。
   *
   * 面のための走査に要るのは「**頼んだ時点で飛んでいた書込より後に読む**」だけである。
   * ⚠ `enqueue` に載せると、それ以上のものまで買ってしまう ── 走査が
   *   **列の一員**になるので、
   *   ① **後から積まれた保存が走査の後ろに固定される**
   *   ② 🔴 **`settled()` が走査を待つ**(`settled` は chain 全体を待つ)。
   *      `settled()` を待つのは書き出しだけではない ── **「編集」を押した瞬間**
   *      (`binder.ts` の `beginEdit`)も待つので、「予定」タブを開いた直後に
   *      「編集」を押すと、**全件走査 1 往復ぶん入力欄が出ない**。
   * 🔑 だから**その時点の列の末尾だけを待って、列の外で走らせる**。
   *   得られる保証は同じで、①②を買わずに済む。
   * ⚠ **書込には使わない**(書込は順序そのものが要るので `enqueue`)。
   */
  const afterWrites = (op: () => Promise<void>): void => {
    const tail = queue;
    void tail.then(op, op);
  };

  /**
   * 🔴 **同じ走査が待っているなら、積み増さない**(`REQUEST_SMART_SCAN` の
   *   `queuedScans` と同じ作法 ── #421 段②)。
   *
   * ⚠ 連射する経路が実在する:別タブの書込は 300ms 束ねで `SYS_BOOTED` を撃ち、
   *   そこで予定・連絡先・集計を**毎回**頼み直す(`app-state.ts`)。畳まないと
   *   **全件走査が秒に何本も**飛ぶ。
   * 🔑 **走り出したら鍵を外す** ── 走っている最中に届いた書込は、その走査が
   *   読み逃しているので、次の 1 本は積む必要がある。
   */
  /**
   * 🔴 **畳んでよいのは「読む範囲が同じ」ときだけ**(2026-09-08、#759。
   *   **フル smoke が 2 回落ちて分かった**)。
   *
   * ⚠ 直す前は「待っている 1 本が在れば捨てる」だった。上の docstring は
   *   「走り出したら鍵を外すので、走っている最中に届いた分は次の 1 本が拾う」と
   *   書いてあるが、🔴 **待っている間に届いた分は誰も拾わない**。
   *
   * ⚠ そして待っている 1 本は、**自分が頼まれた時点の列の末尾までしか読まない**
   *   (`afterWrites` がそのとき `queue` を掴むため)── 後から積まれた書込は
   *   **読み逃す**。つまり捨ててよいのは「**その後 1 本も書込が積まれていない**」
   *   ときだけである。
   *
   * 🔴 **実害**:雛形を保存した直後に別のノートを開くと、集め直しが握り潰されて
   *   **短縮語 + `Tab` が何も起きない**(`Tab` は撃ち直しが無いので、user から見ると
   *   「この機能は効かない」)。⚠ 間欠なので、フル smoke でしか出なかった(#759)。
   *
   * 🔑 直しは 1 つ:**待っている 1 本が掴んだ番号と、いまの番号を比べる。**
   *   同じなら畳む(畳む目的 ── 別タブの束ねで全件走査が秒に何本も飛ぶのを止める ──
   *   はそのまま保たれる)。増えていたら印を立て、走り終わってから張り直す。
   * ⚠ 張り直しは `scanAfterWrites` を通す ── そこで `afterWrites` が
   *   **そのときの列の末尾**を取り直すので、後から積まれた書込を必ず読む。
   * ⚠ 積み増しは**最大 1 本**(`Set` なので何度来ても 1 つ)。
   */
  /** key → 待っている走査が掴んだ `writeSeq`(走り出したら消す)。 */
  const pendingScans = new Map<string, number>();
  const againScans = new Set<string>();
  const scanAfterWrites = (key: string, op: () => Promise<void>): void => {
    const waiting = pendingScans.get(key);
    if (waiting !== undefined) {
      // ⚠ 待っている 1 本は `waiting` までしか読まない ── それ以降に積まれた
      //    書込が在るなら、この依頼は畳めない(読み逃す)
      if (writeSeq > waiting) againScans.add(key);
      return;
    }
    pendingScans.set(key, writeSeq);
    afterWrites(async () => {
      pendingScans.delete(key);
      await op();
      // ⚠ 走っている間に来た分は上の `delete` より後なので、ここには来ない
      //    (来るのは**待っている間**に、読む範囲が伸びたせいで畳めなかった分だけ)
      if (againScans.delete(key)) scanAfterWrites(key, op);
    });
  };
  /** 🔴 参照元(と、相乗りする言及)を引く(#348 / #1966 4-1)。`REQUEST_BACKLINKS` と、言及を包んだ後の引き直しが呼ぶ。 */
  const requestBacklinks = (lid: string): void => {
    const ask = store.findBacklinks;
    // 🔴 古い worker(未知の op)でも**「調べています…」のまま固めない**(#1087)。
    //    調べられなかったと言う(選び直せば、もう一度調べる)
    if (!ask) {
      dispatcher.dispatch({ type: 'BACKLINKS_LOADED', lid, lids: [], truncated: false, failed: true });
      return;
    }
    /**
     * 🔴 **書込の後ろで走らせる**(2026-09-05、着地前レビュー ①-A)。
     * ⚠ 直す前は列の外で撃っていたので、**保存の直後に別のノートを選ぶと、
     *   いま書いた `[[…]]` が参照元に出なかった** ── しかも撃ち直しは
     *   「選びが動いたとき」しか来ないので、**選び直すまで戻らない**。
     * 🔑 畳み込みの鍵に lid を含める(A→B→A と押しても、A の 1 本は残す)。
     */
    scanAfterWrites(`backlinks:${lid}`, async () => {
      if (disposed) return;
      try {
        const r = await ask(lid);
        if (!disposed) dispatcher.dispatch({ type: 'BACKLINKS_LOADED', lid, ...r });
      } catch {
        /* ⚠ 操作は止めない(付随情報)。ただし**「調べています…」を残さない**(#1087) */
        if (!disposed)
          dispatcher.dispatch({ type: 'BACKLINKS_LOADED', lid, lids: [], truncated: false, failed: true });
      }
      /**
       * 🔴 **リンクのない言及も同じ回に引く**(#1966 4-1)── 引き直す契機(選択・ノートの増減・改名・別タブの書込)は
       *   参照元と同じなので、口を増やさずに相乗りする。⚠ 引けない版・失敗は行を出さない(付随情報。断り文は出さない)。
       */
      const mentionsOf = store.findUnlinkedMentions;
      if (mentionsOf === undefined || disposed) return;
      try {
        const m = await mentionsOf(lid);
        if (!disposed) dispatcher.dispatch({ type: 'MENTIONS_LOADED', lid, ...m });
      } catch {
        /* 付随情報 ── 行を出さないまま */
      }
    });
  };

  /**
   * 🔑 **書込が返した時刻を state へ流す**(P9 段①)。
   *
   * ⚠ `persistEntry` を呼ぶ**すべての経路**がこれを通ること ── 通し忘れた経路だけ
   * 情報列が「—」に戻る(それが元のバグだった)。`tests/adapter/entry-timestamps.test.ts`
   * が経路ごとに pin している。
   * ⚠ 呼ぶのは **meta を差し替える action の後** ── `ENTRY_RESTORED` のように
   * meta を丸ごと置き換える action が後に来ると、刻んだ時刻が消える
   */
  /**
   * 🔴 **最初の書込が通った所で、永続化を 1 度だけ頼む**(#347、2026-08-23)。
   *
   * ⚠ **boot では頼まない** ── 初回訪問はまだ何も持っていないので、
   *   ブラウザが尋ねる実装では**断る理由しかない瞬間**に聞くことになる。
   * 🔑 ここ(保存の ack)は**全部の書込経路が通る 1 か所**である ──
   *   経路ごとに書くと、必ずどれかが漏れる(#347 がまさにその形だった:
   *   Office 一式の経路にだけ入っていた)。
   * ⚠ 回数は `PersistOnce` が持つ ── ここは書込のたびに呼ぶ。
   */
  const persistOnce = opts.persist ?? new PersistOnce(globalThis.navigator?.storage);
  /**
   * 🔴 **分かったら画面へ伝える**(#347、user 裁定 2026-08-23「気になるから見るだけで」)。
   *
   * ⚠ **`unknown` を弾く門は置かない。** 1 稿目は置いたが、変異試験で
   *   **等価変異**(外しても何も壊れない)と分かった ── 同値を捨てるのは
   *   reducer の仕事で、そちらに既に在る。⚠ 「これが無いと壊れる」と書く前に
   *   外して壊れるのを見る(CLAUDE.md §1。`min-height: 0` と同じ型)。
   */
  const tellPersist = (st: PersistState): void => {
    if (disposed) return;
    dispatcher.dispatch({ type: 'PERSIST_STATE', state: st });
  };
  /**
   * ⚠ **起動時は「尋ねずに聞く」だけ**(`persisted()`)── ブラウザが user に
   * 尋ねることは無いので、ここで呼んでよい。頼む側(`persist()`)は
   * **最初の書込のとき**である(下の `stamp`)。
   */
  void persistOnce.probe().then(tellPersist);

  /**
   * 🔴 **列の条件を持つスマートフォルダは、行を書くたびに集め直す**(#421 段②)。
   *
   * ⚠ タグだけの入れ物は reducer が**その場で**当て直せる(新しい本文が在る)が、
   *   **「更新が N 日以内」は保存した瞬間に変わる**し、`archetype` / `created_at` /
   *   `date` は本文からは決まらない ── 手で継ぎ足すと嘘になる。
   * ⚠ **語の条件も同じ**(段③)── 当てるのは SQL 1 か所である(§7)。
   * 🔑 **ここは「行を書いた」唯一の口である**(`stamp`)── 書く経路の数と
   *   刻む数が一致することを `tests/adapter/entry-timestamps.test.ts` が機械で見ている。
   *   だから 1 か所で足りる(経路ごとに書かない ── §7)。
   * ⚠ 頼みは `REQUEST_SMART_SCAN` 側で**列の中で 1 つに畳む** ── まとめて 100 件に
   *   タグを付けた回に、全件走査が 100 回走らないように。
   */
  /** 走査を頼んだが、まだ走り出していない入れ物(`REQUEST_SMART_SCAN` の畳み込み)。 */
  const queuedScans = new Set<string>();

  const rescanColumnSmarts = (): void => {
    // ⚠ `SMART_RESCAN` は state を変えない(走査の event を出すだけ)ので、batch で囲んでも通知は減らない ── 囲まない
    for (const [smartLid, hit] of dispatcher.getState().smartHits) {
      if (hit.failed || !needsRescan(hit.spec)) continue;
      dispatcher.dispatch({ type: 'SMART_RESCAN', lid: smartLid });
    }
  };

  /**
   * 🔴 **スマートフォルダの条件を本文へ書く、唯一の道**(#421 段①②)。
   *
   * 🔑 タグ(`REQUEST_SMART_COND`)も列の条件(`REQUEST_SMART_FIELD`)も**ここ**を通る
   *   ── 道を 2 本作ると、片方だけ `expectHash` を落とす / 片方だけ刻みを流さない、
   *   が静かに起きる(§7)。
   * ⚠ 書き換えは**原文 splice**(`writeSmartSpec`)── 説明文も他の key も無傷。
   * ⚠ 変わらないとき(既に在る / 元から無い)は**書かないが集め直す**
   *   ── user は押しているので、いまの当たりを出す。
   * ⚠ 受けられなかったときは**なぜ**を出す(黙って捨てない)。
   */
  const writeSmartCond = (
    t: { lid: string; title: string; archetype: string; entryOrder: number },
    apply: (spec: SmartSpec) => SmartCondResult,
    /** ⚠ 断り文に出す**打った字**(#640)。列で引く条件(タグではない)では渡さない。 */
    tag?: string,
    /** ⚠ 断られた字を戻す欄(#640 案 A)。足すときだけ渡す(外すときは欄に字が無い)。 */
    refusedInto?: TagInputField,
    /** ⚠ 打つ欄(語)の断りをタグの字で言わないための印(#1087)。 */
    refusedField?: SmartField,
  ): void => {
    enqueue(async () => {
      if (disposed) return;
      try {
        const body = await store.getBody(t.lid);
        if (disposed || body === null) return;
        /**
         * 🔴 **前書きが読めないスマートフォルダには書かない**(#1087)。⚠ 読めないと条件は空で返るので、
         *   書くと既存の `smart-tags:` の行が新しい 1 つで**差し替わる**(タグ付けと同じ穴)。
         */
        if (frontmatterProblem(body)?.kind === 'unreadable') {
          dispatcher.dispatch({
            type: 'OP_FAILED',
            error: '前書きが読めないので、条件を書き換えられません(ノートを開いて前書きを直してください)',
          });
          return;
        }
        const res = apply(readSmartSpec(body));
        if (!res.ok) {
          const why = smartCondError(res.reason, tag, refusedField);
          if (why !== null) {
            dispatcher.dispatch({ type: 'OP_FAILED', error: why });
            /**
             * 🔴 **断った字は欄へ戻す**(#640 案 A)── 理由の帯に名前を出すだけでは、
             *   3 つ打って 3 つ目だけ断られた人が**打ち直し**になる。欄に `#今月` が
             *   残れば、そのまま直すか 1 つ外して押し直せる。
             * ⚠ 黙ってよい断り(`unchanged`)は戻さない ── 入っているのだから。
             */
            if (refusedInto !== undefined && tag !== undefined && tag !== '')
              dispatcher.dispatch({ type: 'TAGS_REFUSED', field: refusedInto, tags: [tag] });
          } else dispatcher.dispatch({ type: 'SMART_RESCAN', lid: t.lid });
          return;
        }
        const newBody = writeSmartSpec(body, res.spec);
        const ext = extractMeta(t.archetype, newBody);
        const stamps = await store.persistEntry(
          {
            lid: t.lid,
            title: t.title,
            archetype: t.archetype,
            body: newBody,
            entryOrder: t.entryOrder,
            status: ext.status,
            date: ext.date,
            archived: ext.archived,
          },
          { keepMeta: true, expectHash: contentHash64Hex(body) },
        );
        if (disposed) return;
        // ⚠ **刻みを流す** ── 流さないと、条件を直しても一覧の「更新」が古いまま
        //   (`tests/adapter/entry-timestamps.test.ts` が経路の数で機械的に見る)
        stamp(t.lid, stamps);
        dispatcher.dispatch({ type: 'SMART_RESCAN', lid: t.lid });
      } catch {
        if (!disposed)
          dispatcher.dispatch({ type: 'OP_FAILED', error: '条件を書き換えられませんでした' });
      }
    });
  };

  /** 断りの字に置く題名(#2351、Q-057)── 画面にまだ在れば題名、無ければ空(字は題名を置かない形になる)。 */
  const titleOf = (lid: string | undefined): string =>
    lid === undefined ? '' : (dispatcher.getState().entryMetas.get(lid)?.title ?? '');
  /**
   * 🔴 **返事が遅れているだけの失敗か**(#2326、外部レビュー Q-046)── 2 枚目のタブの書き込みで、メインのタブの返事が上限までに
   *   来なかった時(`ReplyTimeoutError`)。そうなら「まだ確かめられていません」と言い、遅れて来た返事で `then` を呼んで真を返す。
   * ⚠ 頼んだ物はメインのタブに並んでいて後から実行される ── ここで画面を戻すと、保存と食い違う。
   */
  const whenLate = (e: unknown, what: string, then: (r: LateReply) => void): boolean => {
    if (!(e instanceof ReplyTimeoutError)) return false;
    dispatcher.dispatch({ type: 'OP_FAILED', error: notYetSavedText(what, e.busy === 'vacuum') });
    void e.late.then((r) => {
      if (!disposed) then(r);
    });
    return true;
  };
  /** 遅れて来た返事で書けたと分かった時の知らせ(#2326)。 */
  const lateSaved = (what: string): void => {
    dispatcher.dispatch({ type: 'OP_NOTICE', message: `${what}を保存しました(メインのタブから遅れて返事が来ました)` });
  };
  /**
   * 🔴 **ノートごとの、保存にあると分かっている居場所と、返事を待っている移動の数**(Q-049)。`REQUEST_SET_PARENT` だけが使う。
   * 待ちが 0 になったら消す(ふだんは空)。
   */
  const parentTracks = new Map<string, { onDisk: Relation[]; orderOnDisk: number | undefined; waiting: number }>();
  /**
   * 🔴 **遅れて来た返事の後に続きを書く前に、あとから同じ物へ別の操作が出ていないかを見る番号**(#2333、Q-050 の直しの穴)。
   * ⚠ #2328 / #2332 は、遅れて「書けた」と届いた後に続き(並べ替えの残りの行・移動の並び・名前のリンクの字・保存済みの印)を
   *   書いた ── 待つ間に元へ戻すなどの操作が挟まると、古い続きが新しい操作の後に書かれ、画面と保存の順番が食い違った
   *   (直す前の版では、続きを書かなかったので食い違わなかった)。
   * 🔑 操作ごとに番号を 1 つ進める。続きは、番号が変わっていない(あとから同じ物に同じ種類の操作が出ていない)時だけ書く。
   * 鍵は「種類:ノート」(`order:` 並び / `rename:` 名前 / `persist:` 保存)。
   */
  const opGens = new Map<string, number>();
  const nextGen = (key: string): number => {
    const g = (opGens.get(key) ?? 0) + 1;
    opGens.set(key, g);
    return g;
  };
  const stillLatest = (key: string, g: number): boolean => opGens.get(key) === g;
  /** 名前を変えた、いちばん新しい題名(遅れて書けた改名のリンクの字は、ここへ揃える。#2333)。 */
  const latestTitles = new Map<string, string>();
  const stamp = (lid: string, s: EntryStamps): void => {
    if (disposed) return;
    void persistOnce.ensure().then(tellPersist);
    dispatcher.dispatch({
      type: 'ENTRY_STAMPED',
      lid,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      // 🔑 worker が書いた本文の字数(名乗らない口では付けない)
      ...(s.bodyChars === undefined ? {} : { bodyChars: s.bodyChars }),
    });
    rescanColumnSmarts();
    /**
     * 🔴 **絞っている語で、本文の検索を撃ち直す**(#1087)。⚠ 検索を撃つのは語を打ったときだけだった
     *   ので、絞ったまま本文を書き換えると、**新しく当たるノートが出ない**(外れたノートも残る)。
     *   検索は書込の列に載らないので、保存の直後に撃つと保存前の本文で走る ── バックリンクと同じ作法で
     *   **書込の後ろ**に置く(`scanAfterWrites`。まとめて書いても 1 本に畳まれる)。語が空なら撃たない
     *   (`REFRESH_SEARCH` の reducer が決める)。
     */
    scanAfterWrites('search', async () => {
      if (!disposed) dispatcher.dispatch({ type: 'REFRESH_SEARCH' });
    });
    /**
     * 🔴 **連絡先の一覧を開いていれば、集め直す**(#1087)。⚠ 直す前は、タブを開いたままノート側で
     *   電話を直して保存しても一覧は古いままで、「vCard で書き出す」が**古い番号を書いていた**
     *   (新しく `tel:` を足したノートも出ない)。ここは行を書いた唯一の口なので 1 か所で足りる。
     * ⚠ 走査は `scanAfterWrites` が畳むので、まとめて書いても全件走査は 1 本にまとまる。
     */
    if (dispatcher.getState().contactScan !== null) dispatcher.dispatch({ type: 'REFRESH_CONTACT_SCAN' });
    // 🔴 計った時間の一覧を開いていれば、集め直す(#683 ①)── 止めたタイマーの行・直した名前・消した行が一覧に追いつく
    if (dispatcher.getState().workLogScan !== null) dispatcher.dispatch({ type: 'REFRESH_WORK_LOG_SCAN' });
  };

  const unsubscribe = dispatcher.onEvent((ev) => {
    switch (ev.type) {
      /**
       * 🔴 **本文の全文検索**(#181)。⚠ **直列 queue に載せない** ── 打鍵ごとに
       * 走るので、載せると保存・本文読込がその後ろに詰まる(体感の主因になる)。
       * 遅れて返った結果は reducer が `query` で捨てるので、順序保証は要らない。
       */
      case 'REQUEST_SEARCH': {
        /**
         * 🔴 **`#タグ` の問い合わせは、題名・本文を探さず、そのタグが付いたノートを集める**(依頼 317)。
         * 🔑 集めるのはスマートフォルダと同じ走査(`smartScan`。文書タグ + 本文中のタグ。突き合わせは `sameTag` 1 本)── 規則を
         *   2 つ作らない(§7)。上限(`SMART_LIMIT`)を超えたら `truncated`(「ほかにもあります」)で言う。
         */
        const searchOf = (rawQuery: string): typeof store.searchEntries => {
          /**
           * 🔴 **色の語(`色:緑`)は本文に当てない**(#1982 段 4)── 色は state の表で当てる(`matchesEntry`)。
           *   残りの語だけを探す。残りが空なら探すものが無い(色だけで絞る)。
           */
          const query = splitLabelQuery(rawQuery).rest;
          if (query === '' && rawQuery.trim() !== '') return async () => ({ lids: [], truncated: false });
          const tagName = tagQueryOf(query);
          if (tagName === null) {
            const base = store.searchEntries;
            if (base === undefined || query === rawQuery) return base;
            return (_q, within) => (within === undefined ? base(query) : base(query, within));
          }
          const scanTag = store.smartScan;
          if (scanTag === undefined) return undefined;
          return async () => {
            const out = await scanTag('', smartQueryOf({ ...EMPTY_SMART, tags: [tagName] }, Date.now()));
            return { lids: out.lids, truncated: out.total > out.lids.length };
          };
        };
        const search = searchOf(ev.query);
        if (ev.query.trim() === '') {
          searchPending = null;
          break;
        }
        const q = ev.query;
        /**
         * ⚠ 検索の失敗でエラーの行を出さない ── 題名の絞り込みは効いたままで、user の操作は止まっていない。
         * 🔴 ただし**失敗したことは state に残す**(#1087)── 残さないと、左の一覧は「一致するものが
         *   ありません」と言い切るか、「本文を探しています…」のまま止まる。
         */
        const failedFor = (query: string): void => {
          if (!disposed)
            dispatcher.dispatch({ type: 'SET_SEARCH_HITS', query, lids: [], truncated: false, failed: true });
        };
        if (!search) {
          failedFor(q);
          break;
        }
        /**
         * 🔴 **飛んでいる問い合わせは 1 本まで**(#1087)。worker は 1 本線なので、打鍵ごとに
         * 投げると 1〜2 文字の検索(LIKE の全走査。5000 件・3KB で語が当たらないと約 50ms)が
         * 列を作り、保存がその後ろで待つ(実測:5 連打のあとの保存が約 360ms 待った)。
         * 飛んでいる間に来た問い合わせは**最新の 1 つだけ**取っておき、返ったら送る
         * (途中の語は捨てる)。⚠ 待ち時間は足さない ── 空いていれば即座に送る。
         * 古い結果は reducer が `query` で捨てる(従来どおり)。
         */
        if (searchInFlight) {
          searchPending = q;
          if (ev.again === true) searchAgain = true;
          break;
        }
        const run = (query: string): void => {
          searchInFlight = true;
          const settle = (): void => {
            searchInFlight = false;
            const next = searchPending;
            const again = searchAgain;
            searchPending = null;
            searchAgain = false;
            if (next !== null && (next !== query || again) && !disposed) run(next);
          };
          // 同期に投げられても飛行中の印を残さない(Promise の中で呼ぶ)
          const ask = searchOf(query);
          const within = searchWithin(dispatcher.getState());
          void new Promise<{ lids: string[]; truncated: boolean }>((r, rej) => {
            if (ask === undefined) rej(new Error('search unavailable'));
            else r(within === undefined ? ask(query) : ask(query, within));
          }).then(
            ({ lids, truncated }) => {
              if (!disposed)
                dispatcher.dispatch({ type: 'SET_SEARCH_HITS', query, lids, truncated });
              settle();
            },
            () => {
              failedFor(query);
              settle();
            },
          );
        };
        run(q);
        break;
      }
      /**
       * 🔴 **打った SQL を走らせる**(#681 段②)。
       *
       * ⚠ **debounce しない** ── 打鍵ごとには走らせない設計(押したときだけ)なので、
       *   待つ理由が無い。⚠ **列(chain)にも入れない** ── 読むだけなので書込の順番に
       *   関係せず、入れると重い問い合わせが保存を待たせる。
       * ⚠ 口が無い版(古い worker がキャッシュに残っている端末)では**断る** ──
       *   押して無反応にしない。
       */
      /**
       * 🔴 **取り込んだ `.sqlite` を開く**(#681 段③ の 2 つ目)。
       *
       * ⚠ **添付の bytes は IDB に在る**(sqlite の中ではない)ので、
       *   本文から key を読んで、呼び側が渡した口で bytes を取る。
       * ⚠ どの段で失敗しても**理由を画面へ返す** ── 黙って何も起きないと、
       *   選んだ人には「選べなかった」ようにしか見えない。
       */
      case 'REQUEST_SQL_GUEST_OPEN': {
        const open = store.openSqlGuest;
        const { lid, name } = ev;
        /**
         * 🔴 **手持ちのファイルは、添付を介さず bytes を直接読む**(#854 段②)。
         * ⚠ 判定は `lid` の頭だけ(`isSqlLocalFileLid`)── 開く手順・拡張子の
         *   判定(`csvLang`)・断り文はこの先**1 本の経路**を通す
         *   (§7「同じ問いに答える口を 2 つ作らない」)。
         * ⚠ **2026-09-15 に、この縛りは外れた**(#682 段②)。ここには
         *   「`afterWrites` の中で余分な async 関数越しに読むな(1 層挟むと
         *   `sql-pane.test.ts` の `settle()` の tick が合わなくなる)」と書いてあったが、
         *   🔑 **縛られていたのは製品の側で、直すべきは test の 1 行だった** ──
         *   `settle()` を macrotask 1 つに変えたら、何段挟んでも流れるようになった。
         *   ⚠ **読む道は 1 本へ寄せてある**(`sqlSourceBytes`)── 添付と手持ちの
         *   file で道が 2 本に割れると、片方だけ読めない形が生まれる(§7)。
         */
        const local = isSqlLocalFileLid(lid);
        const readLocal = opts.readLocalSqlFile;
        const readAsset = opts.readAssetBytes;
        /**
         * 🔴 **何の file かは、ここで題名の拡張子だけを見て決める**
         *   (#854 段① / 段③)。⚠ **判定を 2 か所に置かない** ── worker 側は
         *   渡された `source` の `kind` だけで分岐し、拡張子をもう一度見ない(§7)。
         *   手持ちのファイルも file 名(`name`)は同じ形で来るので、ここは
         *   添付のときと**まったく同じ 1 行**で足りる。
         */
        const source = sqlGuestSourceOf(lid, name);
        /**
         * 🔴 **DuckDB でしか読めない相手は、sqlite worker へ行かない**(#682 段④c)。
         *
         * ⚠ `.parquet` / `.json` の中身を解釈できるのは DuckDB だけなので、
         *   ここで `openSqlGuest` を呼ぶと**必ず断られる**(そして user には
         *   「開けません」としか出ない)。
         * 🔑 **開く仕事そのものが無い** ── DuckDB は「走らせる」を押したときに
         *   相手を器へ差し込む(`DuckDbRunner.load`)ので、選んだ時点でやることは
         *   **表の名前を画面へ出すこと**だけである。
         * ⚠ だから **bytes を 1 つも読まない**:
         *   ①大きい parquet を「選んだだけ」で heap へ載せない
         *    (不可侵指示 2026-07-27)
         *   ②手持ちの file の控えを**ここで消費しない**
         * 🔑 表の名前は `guestTableNameOf` **1 つ**が答える ── 器が `CREATE TABLE` する
         *   名前(`duckdb-runner.ts`)も、画面の案内と手本(`sql-tip.ts`)も、
         *   **同じこの関数**を呼ぶ(§7「同じ問いに答える口を 2 つ作らない」)。
         */
        if (isDuckDbOnlySource(source)) {
          afterWrites(async () => {
            if (disposed) return;
            dispatcher.dispatch({
              type: 'SQL_GUEST_OPENED',
              lid,
              name,
              tables: [guestTableNameOf(source)],
              bytes: await sqlSourceSize(lid),
              truncated: false,
            });
          });
          break;
        }
        if (!open || (local ? readLocal === undefined : readAsset === undefined)) {
          dispatcher.dispatch({
            type: 'SQL_GUEST_FAILED',
            lid,
            error: local
              ? 'このタブの PKC3 が古いままのため、手持ちのファイルを開けません。再読み込みしてください'
              : 'このタブの PKC3 が古いままのため、取り込んだ .sqlite を開けません。再読み込みしてください',
          });
          break;
        }
        afterWrites(async () => {
          if (disposed) return;
          try {
            const bytes = await sqlSourceBytes(lid);
            if (bytes === null) {
              throw new Error(
                local ? '選んだファイルを読めませんでした' : '添付の中身が見つかりません',
              );
            }
            /**
             * ⚠ ここへ来る `source` は **`SqliteReadableGuestSource | null`**(`.sqlite` も入る)に
             *   絞り込まれている(すぐ上の `isDuckDbOnlySource` が型の述語)──
             *   だから「読めない相手が来たら断る」枝は書かない(誰も通らない)。
             */
            /**
             * 🔴 **`.sqlite` は `source` を渡さない**(#682 段④d)── 画像そのものなので、worker は
             *   `source` が無ければ画像として開く。判定は `sqliteConvertSourceOf` 1 か所。
             */
            const opened = await open(bytes, sqliteConvertSourceOf(source));
            if (disposed) return;
            dispatcher.dispatch({
              type: 'SQL_GUEST_OPENED',
              lid,
              name,
              tables: opened.tables,
              bytes: opened.bytes,
              truncated: opened.truncated,
              ...(opened.sjis === true ? { sjis: true } : {}),
            });
          } catch (e) {
            if (disposed) return;
            dispatcher.dispatch({
              type: 'SQL_GUEST_FAILED',
              lid,
              error: errorText(e),
            });
          }
        });
        break;
      }
      /**
       * 🔴 **足した相手の控えを手放す**(#918 段⑦)。⚠ 手持ちの file の控えだけ ── 添付は
       *   bytes を握っていない(読むたびに IDB から引く)ので、放す物が無い。
       * 🔑 `REQUEST_SQL_GUEST_CLOSE` と**同じ口**(`releaseLocalSqlFile`)を通す ── 終端を 2 本にしない。
       */
      case 'REQUEST_SQL_EXTRA_RELEASE': {
        for (const lid of ev.lids) {
          if (isSqlLocalFileLid(lid)) opts.releaseLocalSqlFile?.(lid);
        }
        break;
      }
      /** 客の DB を手放す。⚠ **常駐メモリを返す**ので、失敗しても画面は先へ進める。 */
      case 'REQUEST_SQL_GUEST_CLOSE': {
        const shut = store.closeSqlGuest;
        if (shut) void shut().catch(() => undefined);
        /**
         * 🔴 **手持ちのファイルの控えも、ここで手放す**(#682 段④c)。
         * ⚠ 控えは**読んでも消えない**形に直した(`sql-local-file.ts`)ので、
         *   ここで放さないと「選ぶのをやめたのに `File` を握ったまま」になる
         *   (不可侵指示 2026-07-27「ライフサイクル終端での即破棄」)。
         * 🔴 **手放すのは `ev.prev`(さっきまでの相手)だけ**である ──
         *   ⚠ lid を見ずに全部消す形だと、手持ちのファイルを選び直した瞬間に
         *   **いま控えたばかりの file が消える**(`SET_SQL_SOURCE` は
         *   `CLOSE` → `OPEN` の順に出す)。実際その形で 1 度書いてしまい、
         *   **unit は 1 件も落ちなかった**(この口を `main.ts` からしか
         *   渡していなかったので、test は経路ごと通っていなかった ── §2)。
         */
        if (isSqlLocalFileLid(ev.prev)) opts.releaseLocalSqlFile?.(ev.prev);
        break;
      }
      /**
       * 🔴 **つながり図のために構造を採る**(#918 段⑤)。
       *
       * 🔑 採る物は段① と**同じ**(`fetchSchemaGrids` 1 か所)── ここは
       *   ノートを作らず、**採った表をそのまま state へ返す**だけである。
       * ⚠ **札をそのまま返す** ── 採っている間に相手を変えられるので、
       *   古い答えは reducer が捨てる。
       * ⚠ 落ちたら**黙らない** ── 「採っています」のまま止まると、
       *   開いた図が永久に空になる(無言の dead click と同じ形)。
       */
      case 'REQUEST_SQL_ER': {
        const { token } = ev;
        const grids = schemaGridsFor(ev);
        if (grids === null) {
          dispatcher.dispatch({
            type: 'SQL_ER_FAILED',
            token,
            error: 'このタブの PKC3 が古いままのため、構造を取得できません。再読み込みしてください',
          });
          break;
        }
        void (async (): Promise<void> => {
          const { columns, fks, counts, csv, copy } = await grids();
          if (disposed) return;
          dispatcher.dispatch({ type: 'SQL_ER_LOADED', token, columns, fks, counts, csv, copy });
        })().catch((e: unknown) => {
          if (disposed) return;
          const raw = errorText(e);
          dispatcher.dispatch({
            type: 'SQL_ER_FAILED',
            token,
            error: `構造を取得できませんでした: ${raw}`,
          });
        });
        break;
      }
      /**
       * 🔴 **調べている相手の構造を 1 枚にする**(#918 段①。user 要望 2026-09-14)。
       *
       * ⚠ **門にも worker にも 1 行も足していない** ── 3 本とも `select` である
       *   (`pragma_table_info(...)` は**表の形**なので `select` から引ける)。
       * 🔑 だから `PRAGMA query_only` の境は 1 ミリも緩んでいない。
       *
       * ⚠ **行数だけは落ちても進む** ── 表の名前が分かってから数えるので、
       *   ここで諦めても**構造そのものは出せる**(`counts` を渡さなければ
       *   「行数は採れませんでした」と出る ── **嘘を書かない**)。
       */
      case 'REQUEST_SQL_SCHEMA': {
        const { where, lid, relationId } = ev;
        const parentLid = ev.parentLid ?? null;
        /**
         * 🔴 構造をノートへ書く回も、器が表を読み込み始めたら画面で言う(#682)。
         * ⚠ この回は `runToken` を進めない(`SQL_SCHEMA_TO_NOTE`)── 合図の札は**いまの `runToken`**を読む。
         */
        const grids = schemaGridsFor(ev, () => {
          if (disposed) return;
          dispatcher.dispatch({ type: 'SQL_DUCK_LOADING', token: dispatcher.getState().sqlPage.runToken });
        });
        if (grids === null) {
          dispatcher.dispatch({
            type: 'SQL_SAVE_FAILED',
            error: 'このタブの PKC3 が古いままのため、構造を取得できません。再読み込みしてください',
          });
          break;
        }
        void (async (): Promise<void> => {
          const { columns, fks, counts, csv, copy } = await grids();
          if (disposed) return;
          const title = schemaNoteTitle(new Date(), where);
          dispatcher.dispatch({
            type: 'CREATE_ENTRY',
            archetype: 'text',
            lid,
            title,
            body: renderSchemaDigest({
              source: where ?? 'この PKC3 のノート',
              columns,
              fks,
              ...(counts === null ? {} : { counts }),
              // 🔴 本文の csv も 1 枚に入れる(#918 段⑤d-2)── AI に渡す構造から
              //    「引けるのに書いていない表」が落ちないようにする
              ...(csv === null ? {} : { csv }),
              /**
               * 🔴 **写せなかった表・ビューと、型の丸めを書く**(#682 段④d の着地後レビュー D3 / D6)。
               * ⚠ 並べているか(`duckExtra`)で逃げ道の字が変わる(`sqliteFallbackHint`)。
               */
              notes: copyDigestNotes(copy, (ev.duckExtra?.length ?? 0) > 0),
            }),
            parentLid,
            relationId,
            // 🔴 書き出したノートは**読む面で開く**(兄弟の `sql-to-note` と同じ ── #1087)。
            //   既定(書く状態)だと編集権を取らないまま編集に入り、次の「作る」も断られる
            edit: false,
          });
          /**
           * 🔴 **作れたかを見てから「保存しました」と言う**(#1087)。構造を集める間(大きな表は数秒)に
           *   user が編集を始めると、`CREATE_ENTRY` は黙って捨てられる ── 押した時点の確認は古くなっている。
           *   `sql-to-note`(binder)と同じ作法。
           */
          if (!dispatcher.getState().entryMetas.has(lid)) {
            const blocked = blockedActionNote(dispatcher.getState().phase);
            dispatcher.dispatch({
              type: 'SQL_SAVE_FAILED',
              error: `構造をノートにできませんでした(${blocked ?? 'もう一度押してください'})`,
            });
            return;
          }
          dispatcher.dispatch({ type: 'SQL_SAVED', title, kind: 'note' });
        })().catch((e: unknown) => {
          if (disposed) return;
          const raw = errorText(e);
          dispatcher.dispatch({
            type: 'SQL_SAVE_FAILED',
            error: `構造を取得できませんでした(${raw})`,
          });
        });
        break;
      }
      /**
       * 🔴 **答えを Parquet の file にして落とす**(#918 段⑥)。
       * ⚠ 終わりは必ず `SQL_SAVED` か `SQL_SAVE_FAILED`(どちらも `running` を降ろす)── 降ろし忘れると以後押せない。
       */
      case 'REQUEST_SQL_EXPORT_PARQUET': {
        const exporter = opts.exportDuckDbParquet;
        const download = opts.downloadFile;
        const inputs = duckInputsOf(ev);
        if (exporter === undefined || download === undefined || inputs === null) {
          dispatcher.dispatch({
            type: 'SQL_SAVE_FAILED',
            error: 'このタブの PKC3 が古いままのため、Parquet に書き出せません。再読み込みしてください',
          });
          break;
        }
        const { fileName } = ev;
        void exporter({
          sql: ev.sql,
          sources: inputs,
          onLoad: () => {
            if (disposed) return;
            // ⚠ この回は `runToken` を進めない ── 合図の札は**いまの `runToken`**を読む(構造の書き出しと同じ)
            dispatcher.dispatch({ type: 'SQL_DUCK_LOADING', token: dispatcher.getState().sqlPage.runToken });
          },
        }).then(
          (bytes) => {
            if (disposed) return;
            // ⚠ bytes は Blob へ移したら手放す(この関数の外へ持ち出さない)
            download(fileName, new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/vnd.apache.parquet' }));
            dispatcher.dispatch({ type: 'SQL_SAVED', title: fileName, kind: 'file' });
          },
          (e: unknown) => {
            if (disposed) return;
            const raw = errorText(e);
            dispatcher.dispatch({ type: 'SQL_SAVE_FAILED', error: `Parquet に書き出せませんでした(${raw})` });
          },
        );
        break;
      }
      case 'REQUEST_SQL_RUN': {
        const ask = store.runReadOnlySql;
        const sql = ev.sql;
        // 🔴 走らせた回の札(#681 F3-A)── 答えと一緒に返す。古い回は reducer が捨てる
        const token = ev.token;
        /**
         * 🔴 **DuckDB で引く**(#682 段②)。⚠ **event が運んだ engine で分ける** ──
         *   ここで state を読み直すと、選び直した直後の 1 回が前の engine へ飛ぶ。
         * ⚠ 断りの字は**そのまま出す** ── DuckDB の断りは読める日本語ではないが、
         *   消すと「何も起きない」になる(`sql-guard.ts` と同じ判断)。
         */
        if (ev.engine === 'duckdb') {
          const duck = opts.runDuckDbSql;
          /**
           * 🔴 **DuckDB へ渡せる形へ組み直す**(#682 段④c)── `kind` が無いと
           *   `read_csv_auto` / `read_parquet` / `read_json_auto` を選び分けられない。
           * 🔑 組むのは `duckDbReadableSourceOf` **1 か所**(一覧は
           *   `DUCKDB_READABLE_KINDS` が正本)── `sqlEngineHint` が DuckDB を
           *   選ばせる相手と**同じ一覧から派生**しているので、ここが `null` に
           *   なるのは「そもそも DuckDB を選べない相手」だけである。
           * ⚠ だから `null` は**下の「引けません」へ畳む** ── 新しい断り文を作らない。
           */
          /**
           * 🔴 **足した相手も同じ 1 か所で組む**(#918 段⑦)。⚠ 1 件でも組めなければ
           *   **まとめて「引けません」へ畳む**(`duckInputsOf`)。
           */
          const inputs = duckInputsOf(ev);
          if (duck === undefined || inputs === null) {
            dispatcher.dispatch({
              type: 'SQL_RUN_FAILED',
              token,
              sql,
              error: 'このタブの PKC3 が古いままのため、DuckDB で SQL を実行できません。再読み込みしてください',
            });
            break;
          }
          /**
           * 🔴 **`COPY (…) TO 'x.csv'` は、書いたファイルをダウンロードにする**(#918)。
           * ⚠ 判定は `userCopyOf` の 1 本(字の門 `checkDuckDbRunSql` と同じ)。打った名前は器の中の path にならず、
           *   ダウンロードの名前にだけなる。終わりは必ず `SQL_SAVED` か `SQL_RUN_FAILED`(どちらも `running` を降ろす)。
           */
          const userCopy = userCopyOf(sql);
          if (userCopy !== null && userCopy.ok) {
            const exporter = opts.exportDuckDbParquet;
            const download = opts.downloadFile;
            if (exporter === undefined || download === undefined) {
              dispatcher.dispatch({
                type: 'SQL_RUN_FAILED',
                token,
                sql,
                error: 'このタブの PKC3 が古いままのため、COPY で書き出せません。再読み込みしてください',
              });
              break;
            }
            void exporter({
              sql,
              sources: inputs,
              onLoad: () => {
                if (disposed) return;
                dispatcher.dispatch({ type: 'SQL_DUCK_LOADING', token });
              },
            }).then(
              (bytes) => {
                if (disposed) return;
                // ⚠ bytes は Blob へ移したら手放す(この関数の外へ持ち出さない)
                download(userCopy.fileName, new Blob([bytes as Uint8Array<ArrayBuffer>], { type: userCopy.mime }));
                dispatcher.dispatch({ type: 'SQL_SAVED', title: userCopy.fileName, kind: 'file' });
              },
              (e: unknown) => {
                if (disposed) return;
                dispatcher.dispatch({ type: 'SQL_RUN_FAILED', token, sql, error: duckRunFailureText(errorText(e)) });
              },
            );
            break;
          }
          void duck({
            sql,
            sources: inputs,
            onLoad: () => {
              if (disposed) return;
              dispatcher.dispatch({ type: 'SQL_DUCK_LOADING', token });
            },
          }).then(
            ({ columns, rows, truncated, ms, copy, heldExpired }) => {
              if (disposed) return;
              dispatcher.dispatch({
                type: 'SET_SQL_RESULT',
                token,
                sql,
                columns,
                rows,
                truncated,
                ms,
                // 🔴 DuckDB の答えだけ、写した報告を運ぶ(帯が「写せなかった表」を言う)
                ...(copy === undefined ? {} : { copy }),
                // 🔴 作った表が時間で消えていた回(#1163 依頼 370)
                ...(heldExpired === true ? { heldExpired: true } : {}),
              });
            },
            (e: unknown) => {
              if (disposed) return;
              dispatcher.dispatch({
                type: 'SQL_RUN_FAILED',
                token,
                sql,
                // 🔴 DuckDB の英語は、よく出る 3 つだけ日本語にする(元の文は括弧に残す)
                error: duckRunFailureText(errorText(e)),
                // 🔴 消えた表を引いて落ちた回こそ、理由が要る(#1163 依頼 370)
                ...(duckHeldExpiredOf(e) ? { heldExpired: true } : {}),
              });
            },
          );
          break;
        }
        if (!ask) {
          dispatcher.dispatch({
            type: 'SQL_RUN_FAILED',
            token,
            sql,
            error: 'このタブの PKC3 が古いままのため、SQL を実行できません。再読み込みしてください',
          });
          break;
        }
        void ask(sql, {
          maxRows: SQL_MAX_ROWS,
          maxSteps: SQL_MAX_STEPS,
          maxMs: SQL_MAX_MS,
          // 🔴 **打つ先は event が運ぶ**(#681 段③ の 2 つ目)── ここで state を読み直さない
          ...(ev.guest === true ? { guest: true } : {}),
        }).then(
          ({ columns, rows, truncated, ms }) => {
            if (disposed) return;
            dispatcher.dispatch({ type: 'SET_SQL_RESULT', token, sql, columns, rows, truncated, ms });
          },
          (e: unknown) => {
            if (disposed) return;
            /**
             * ⚠ **engine の字をそのまま出さない**(`SQLITE_READONLY` では読めない)──
             *   ただし**消しもしない**(何が起きたかの手がかりは要る)。
             */
            const raw = e instanceof Error ? e.message : String(e);
            // 🔑 断り文は 1 か所(本文に埋め込んだ SQL も同じ字を出す ── #1223)
            const why = sqlRunFailureText(raw);
            dispatcher.dispatch({ type: 'SQL_RUN_FAILED', token, sql, error: why });
          },
        );
        break;
      }
      /**
       * 🔴 **探す面の検索**(#680)。⚠ **直列 queue に載せない**(左の列の検索と同じ)。
       * 🔑 **300ms 止まってから 1 回**叩く ── 打鍵ごとに来る依頼のうち、最後の 1 つだけを
       *   生かす(前の手は止める)。遅れて返った結果は reducer が `query` で捨てる。
       * ⚠ op を持たない store(古い worker)なら**その場で「探せない」を返す** ──
       *   黙って何も返さないと、面は「探しています…」で永久に止まる。
       */
      case 'REQUEST_SEARCH_DETAIL': {
        const ask = store.searchDetail;
        if (detailTimer !== null) clearTimeout(detailTimer);
        detailTimer = null;
        const q = ev.query;
        if (!ask) {
          dispatcher.dispatch({ type: 'SEARCH_DETAIL_FAILED', query: q, stale: true });
          break;
        }
        detailTimer = setTimeout(() => {
          detailTimer = null;
          if (disposed) return;
          void ask(q).then(
            ({ rows, truncated }) => {
              if (disposed) return;
              dispatcher.dispatch({ type: 'SET_SEARCH_DETAIL', query: q, rows, truncated });
            },
            () => {
              if (!disposed) dispatcher.dispatch({ type: 'SEARCH_DETAIL_FAILED', query: q, stale: false });
            },
          );
        }, SEARCH_DETAIL_DEBOUNCE_MS);
        break;
      }
      /**
       * 🔴 **このノートを参照しているのはどれか**(#348)。
       * ⚠ **直列 queue に載せない**(検索と同じ)── 選ぶたびに走るので、
       *   載せると保存・本文読込がその後ろに詰まる。
       * ⚠ 遅れて返った答えは reducer が `lid` で捨てるので、順序保証は要らない。
       */
      case 'REQUEST_BACKLINKS':
        requestBacklinks(ev.lid);
        break;
      /**
       * 🔴 **スマートフォルダの中身を集める**(#421 段①)。
       *
       * 🔑 **条件はここで読む** ── reducer は本文を持っていないので、
       *   `getBody` → `readSmartSpec` → `smartScan` の 3 手になる。
       *   ⚠ 読む口は `readSmartSpec` **1 本**(§7)。
       * 🔑 **同じ `enqueue` の列に並べる** ── 列の外で `getBody` を呼ぶと、
       *   並んでいる書込を追い越して**保存前の条件**で集める(2026-08-17 の形)。
       * ⚠ 集められない版では**黙らない** ── 面が「集めています…」のまま
       *   永久に止まって見えるのが最悪である(`REQUEST_QUERY_SCAN` と同じ規律)。
       */
      /**
       * 🔴 **スマートフォルダの条件のタグを、選んだノートへ足す / 外す**(#421 段①)。
       *
       * 🔑 **条件はその場で本文から読む** ── 憶えている値(`smartHits.tags`)で
       *   書くと、本文を直に書き換えた直後に**違うタグ**を付ける。
       * 🔑 **書くのは既にある口**(`BULK_TAG`)── タグを本文へ書く規則を
       *   2 つ作らない(§7)。条件が 2 つなら 2 回撃つ。
       * ⚠ 条件が 1 つも無いときは**断る** ── 黙って何もしないと、落とした user は
       *   「入ったはずなのに出てこない」を見る。
       */
      case 'REQUEST_SMART_TAGS': {
        const smartLid = ev.smartLid;
        const lids = [...ev.lids];
        const mode = ev.mode;
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(smartLid);
            if (disposed) return;
            const spec = body === null ? EMPTY_SMART : readSmartSpec(body);
            /**
             * 🔴 **書けない条件しか無いなら、理由を出して止まる**(#421 段②の穴)。
             * ⚠ 直す前は「条件が 1 つも無い」ときしか断っておらず、
             *   **タグを 1 つも持たない入れ物**(「更新が 30 日以内」だけ、など)へ
             *   落とすと**付けるタグが 0 個 = 無言で何も起きなかった**
             *   (2026-08-26 に対照群つきで実測)。
             * 🔑 判定と文言は `smartWriteError` が 1 か所で持つ ── 落とす口と
             *   「ここから外す」口の両方がここを通るので、書き分けない(§7)。
             */
            const refusal = smartWriteError(spec, mode);
            if (refusal !== null) {
              dispatcher.dispatch({ type: 'OP_FAILED', error: refusal });
              return;
            }
            dispatcher.dispatch({ type: 'BULK_TAG', lids, tags: spec.tags, mode });
            /**
             * 🔑 **書いた後に集め直す** ── 同じ `enqueue` の列に並ぶので、
             *   上の書込が終わってから走る(古い本文で集めることはない)。
             * ⚠ 集め直さないと、落とした user は「入れたのに出てこない」を見る。
             */
            dispatcher.dispatch({ type: 'SMART_RESCAN', lid: smartLid });
          } catch {
            if (!disposed)
              dispatcher.dispatch({ type: 'OP_FAILED', error: 'タグを書き換えられませんでした' });
          }
        });
        break;
      }
      /**
       * 🔴 **スマートフォルダの条件を本文へ書く**(#421 段①)。
       *
       * 🔑 書き終えたら**その場で集め直す** ── 条件だけ変わって並びが古いままだと、
       *   user は「効いていない」と読む。⚠ 順番が要るので、同じ `enqueue` の中で続ける。
       * ⚠ 書き換えは**原文 splice**(`writeSmartSpec`)── 説明文も他の key も無傷。
       * ⚠ 変わらないとき(既に在る / 元から無い)は**書かない**が、黙って終える
       *   (赤い帯にしない ── `REQUEST_BULK_TAG` と同じ扱い)。
       */
      case 'REQUEST_SMART_COND': {
        const t = ev.target;
        const tag = ev.tag;
        const mode = ev.mode;
        writeSmartCond(
          t,
          (spec) => withSmartTag(spec, tag, mode),
          tag,
          mode === 'add' ? 'smart-cond' : undefined,
        );
        break;
      }
      /**
       * 🔴 **列で引く条件を書く**(#421 段②)── タグと**同じ書込の道**を通す。
       * ⚠ 道を 2 本作ると、片方だけ `expectHash` を落とす / 片方だけ刻みを流さない、
       *   が静かに起きる(§7)。
       */
      case 'REQUEST_SMART_FIELD': {
        const t = ev.target;
        const field = ev.field;
        const value = ev.value;
        writeSmartCond(t, (spec) => withSmartField(spec, field, value), undefined, undefined, field);
        break;
      }
      case 'REQUEST_SMART_SCAN': {
        const ask = store.smartScan;
        if (!ask) {
          dispatcher.dispatch({ type: 'SMART_SCAN_FAILED', lid: ev.lid });
          break;
        }
        const lid = ev.lid;
        /**
         * 🔴 **同じ入れ物の走査が列に居るなら、積み増さない**(#421 段②)。
         * ⚠ まとめて 100 件にタグを付けると、書くたびに集め直しが飛ぶ ──
         *   畳まないと**全件走査が 100 回**走る。
         * 🔑 走り出したら外す(下)── 走っている最中に届いた書込は
         *   **その走査が読み逃している**ので、次の 1 本を積む必要がある。
         */
        if (queuedScans.has(lid)) break;
        queuedScans.add(lid);
        enqueue(async () => {
          queuedScans.delete(lid);
          if (disposed) return;
          try {
            const body = await store.getBody(lid);
            if (disposed) return;
            // ⚠ 入れ物ごと消えていた ── 集められないのではなく、頼む相手がいない
            if (body === null) {
              dispatcher.dispatch({ type: 'SMART_SCAN_FAILED', lid });
              return;
            }
            const spec = readSmartSpec(body);
            /**
             * 🔴 **条件が 0 件なら worker を呼ばない**(変異試験 S5 が教えた)。
             *
             * ⚠ 呼ぶと **entries を 500 件ずつ全部舐めて 0 件が返る** ──
             *   `matchesSmart` が空を false にするので当たりようがない走査である。
             * ⚠ そしてこれは**作った直後のスマートフォルダの姿**である
             *   (条件はまだ空)── つまり「作って開く」たびに全件走査が走る。
             * 🔑 画面は変わらない ── 空の当たりを置けば帯が
             *   「条件を選んでください」を出す(`renderSmartBar`)。
             */
            if (isSmartEmpty(spec)) {
              dispatcher.dispatch({
                type: 'SMART_SCANNED',
                lid,
                lids: [],
                total: 0,
                spec: EMPTY_SMART,
                unreadable: countUnreadSmartConds(body),
              });
              return;
            }
            /**
             * ⚠ **境目の時刻はここで作る**(#421 段②)── worker に時計を持ち込むと、
             *   走らせるたびに答えが変わって test が書けない。
             */
            const out = await ask(lid, smartQueryOf(spec, Date.now()));
            if (disposed) return;
            // 🔑 **効いていた条件も返す** ── 画面が「何で絞っているか」を出すのに要る
            //    (reducer も描く側も本文を持たないので、ここでしか渡せない)
            dispatcher.dispatch({
              type: 'SMART_SCANNED',
              lid,
              lids: out.lids,
              total: out.total,
              spec,
              unreadable: countUnreadSmartConds(body),
            });
          } catch {
            if (!disposed) dispatcher.dispatch({ type: 'SMART_SCAN_FAILED', lid });
          }
        });
        break;
      }
      /**
       * 🔴 **面のために集める走査は、必ず `enqueue` の列に載せる**(2026-09-05 実測)。
       *
       * ⚠ 直す前は `void ask()` を列の外で呼んでいたので、**並んでいる書込を
       *   追い越して保存前の DB を集めていた**(CLAUDE.md §7「直列化されているのは
       *   片側だけかもしれない」の 2 度目)。実測(`vite preview` + 実ブラウザ、
       *   書込の postMessage だけ 400ms 遅らせた対照群):`taskScan` が
       *   `upsertEntry` より **195ms 先に**飛び、予定の面は **0 枚のまま**だった
       *   (遅らせない群は 1 枚)。
       * 🔴 **そして戻らない** ── これらの走査は「面を開いたとき 1 回」しか走らないので、
       *   古い答えがそのまま居座る。user から見ると「**保存したのに予定に出てこない**」で、
       *   もう一度その面を開き直すまで直らない。
       * 🔑 だから**書込の後ろで走らせる**(`scanAfterWrites`)。
       * ⚠ **打鍵で走るもの**(`REQUEST_SEARCH` / `REQUEST_SEARCH_DETAIL`)は
       *   そのまま列の外で撃つ ── あちらは**次の打鍵が撃ち直す**ので古い答えは
       *   1 手で消える(`REQUEST_SEARCH` は 1 打ごと、`REQUEST_SEARCH_DETAIL` は
       *   止まってから 1 回)。
       * 🔴 ⚠ **`REQUEST_BACKLINKS` は「打鍵で走るもの」ではない**
       *   (2026-09-05、着地前レビュー ①-A で判明。直す前はここに名前を並べていた)──
       *   撃つのは **`SELECT_ENTRY` で選びが動いた 1 回だけ**(`app-state.ts`)で、
       *   撃ち直しは来ない。⚠ しかも**同じ 1 回の選択で本文は `enqueue` に載っている**
       *   ので、直す前は「本文は保存後・参照元は保存前」という食い違いが出ていた。
       *   だから**これも書込の後ろで走らせる**。
       * ⚠ 名前を並べただけの理由は、**次に読む人が検算しない**(「検討して外した」に
       *   見える)── 分類を書くときは、その口を**誰が撃つか**を 1 度読む。
       */
      case 'REQUEST_QUERY_SCAN': {
        const ask = store.queryScan;
        /**
         * 🔴 **持っていないことを画面へ伝える**(レビュー B-5)。⚠ 黙って break すると
         * 面は「数えています…」を出したまま**永久に止まって見える** ── 落ち方は
         * 「機能が減る」でなければならない(古い worker が service worker の
         * キャッシュに残っている端末では、未知の op が reject で返る)。
         */
        if (!ask) {
          dispatcher.dispatch({ type: 'QUERY_FAILED' });
          break;
        }
        const key = ev.key;
        scanAfterWrites(`query:${key}`, async () => {
          if (disposed) return;
          try {
            const out = await ask(key);
            if (disposed) return;
            // ⚠ どの束ね方の答えかを載せる ── reducer が古い結果を捨てる
            dispatcher.dispatch({ type: 'SET_QUERY_SCAN', key, keys: out.keys, groups: out.groups });
          } catch {
            if (!disposed) dispatcher.dispatch({ type: 'QUERY_FAILED' });
          }
        });
        break;
      }
      /**
       * 🔴 **タグの候補を集める**(#494 段②)。
       *
       * 🔑 **口は集計と同じ**(`queryScan('tags')`)── タグを数える走査を 2 本
       *   作らない(§7)。返るのは**値と件数だけ**で、本文は 1 バイトも渡らない。
       * ⚠ 持っていない配線(古い worker が service worker に残っている端末)では
       *   **候補が出ないだけ**にする ── 打つこと自体は動く(機能が減る側へ落ちる)。
       *   そのとき `SET_TAG_SUGGESTIONS` に**空を渡す** ── 渡さないと `null` のまま
       *   なので、焦点が当たるたびに頼み直して**毎回 reject を待つ**ことになる。
       */
      case 'REQUEST_TAG_SUGGESTIONS': {
        const ask = store.queryScan;
        if (!ask) {
          dispatcher.dispatch({ type: 'SET_TAG_SUGGESTIONS', tags: [] });
          break;
        }
        /**
         * ⚠ **ここも列に載せる**(上の docstring)── 候補は
         *   「タグを書いたら捨てて、次に焦点が当たったとき 1 回」しか集め直さないので、
         *   書込を追い越すと**付けたばかりのタグが候補に出ない**まま居座る。
         */
        // 🔑 綴りは `TAGS_KEY` 1 か所(#550 段④ ── 候補と集計が同じ組を見る)
        scanAfterWrites('tags', async () => {
          if (disposed) return;
          try {
            const out = await ask(TAGS_KEY);
            if (disposed) return;
            /**
             * ⚠ **「未設定」の組を捨てる** ── `createQueryScan` は tags を持たない
             *   ノートを 1 つの組にまとめて返す。候補に出すと、押した瞬間に
             *   その字がタグとして本文へ入る。
             * 🔑 並びは `queryScan` が既に**件数の多い順**にしている ── ここで
             *   並べ直さない(2 か所で並べると、集計の面と候補で順が食い違う)。
             */
            const tags = (out.groups?.groups ?? [])
              .map((g) => g.value)
              .filter((v) => v !== QUERY_UNSET);
            /**
             * ⚠ **切った件数を黙って捨てない** ── `queryScan` は組の数に上限を
             *   持つ(`omittedGroups`)。候補が全部でないことは、下の
             *   `<datalist>` の作り(打った字はそのまま通る)が吸収する ──
             *   候補は**近道**であって、打てる語の一覧ではない。
             */
            dispatcher.dispatch({ type: 'SET_TAG_SUGGESTIONS', tags });
          } catch {
            if (!disposed) dispatcher.dispatch({ type: 'SET_TAG_SUGGESTIONS', tags: [] });
          }
        });
        break;
      }
      case 'REQUEST_TASK_SCAN': {
        const ask = store.taskScan;
        /**
         * 🔴 **持っていないことを画面へ伝える**(集計 #184 と同じ落ち方)。
         * ⚠ 黙って break すると、盤面は「集めています…」で**永久に止まって見える**。
         */
        if (!ask) {
          dispatcher.dispatch({ type: 'TASK_SCAN_FAILED' });
          break;
        }
        // 🔑 **書込の後ろで走らせる**(上の docstring ── この面がまさに 0 枚で止まった)
        scanAfterWrites('task', async () => {
          if (disposed) return;
          try {
            const scan = await ask();
            if (disposed) return;
            dispatcher.dispatch({ type: 'SET_TASK_SCAN', scan });
          } catch {
            if (!disposed) dispatcher.dispatch({ type: 'TASK_SCAN_FAILED' });
          }
        });
        break;
      }
      /**
       * 🔴 **連絡先を集める**(#278 段①)。⚠ 予定(`REQUEST_TASK_SCAN`)と**同じ形**
       *   ── 持っていないことは**画面へ伝える**(黙って break すると
       *   「集めています…」で永久に止まって見える)。
       */
      case 'REQUEST_CONTACT_SCAN': {
        const ask = store.contactScan;
        if (!ask) {
          dispatcher.dispatch({ type: 'CONTACT_SCAN_FAILED' });
          break;
        }
        // 🔑 **書込の後ろで走らせる**(予定と同じ ── 上の docstring)
        scanAfterWrites('contact', async () => {
          if (disposed) return;
          try {
            const scan = await ask();
            if (disposed) return;
            dispatcher.dispatch({ type: 'SET_CONTACT_SCAN', scan });
          } catch {
            if (!disposed) dispatcher.dispatch({ type: 'CONTACT_SCAN_FAILED' });
          }
        });
        break;
      }
      /**
       * 🔴 **計った時間を集める**(#683 ①)。⚠ 連絡先(`REQUEST_CONTACT_SCAN`)と**同じ形**:
       *   持っていないことは画面へ伝える / 書込の後ろで走らせる。
       */
      case 'REQUEST_WORK_LOG_SCAN': {
        const ask = store.workLogScan;
        if (!ask) {
          dispatcher.dispatch({ type: 'WORK_LOG_SCAN_FAILED' });
          break;
        }
        scanAfterWrites('workLog', async () => {
          if (disposed) return;
          try {
            const scan = await ask();
            if (disposed) return;
            dispatcher.dispatch({ type: 'SET_WORK_LOG_SCAN', scan });
          } catch {
            if (!disposed) dispatcher.dispatch({ type: 'WORK_LOG_SCAN_FAILED' });
          }
        });
        break;
      }
      /**
       * 🔴 **雛形を集める**(#196 / B-2)。⚠ 予定(`REQUEST_TASK_SCAN`)と**同じ形**だが、
       *   失敗の出し方だけ違う ── 雛形は**入力の補助**なので、出せないときは
       *   `null` を渡して**静かに畳む**(打っている最中に帯を出さない)。
       */
      case 'REQUEST_SNIPPET_SCAN': {
        const askSnippets = store.snippetScan;
        if (!askSnippets) {
          dispatcher.dispatch({ type: 'SET_SNIPPET_SCAN', scan: null });
          break;
        }
        // 🔑 **書込の後ろで走らせる**(予定と同じ ── 上の docstring)
        scanAfterWrites('snippet', async () => {
          if (disposed) return;
          try {
            const scan = await askSnippets();
            if (disposed) return;
            dispatcher.dispatch({ type: 'SET_SNIPPET_SCAN', scan });
          } catch {
            if (!disposed) dispatcher.dispatch({ type: 'SET_SNIPPET_SCAN', scan: null });
          }
        });
        break;
      }
      case 'REQUEST_BODY':
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) {
              // schema 上 body は NOT NULL ── null は「行が存在しない」異常系。
              // 空 body に見せかけない(S3 の芽を摘む ── review C')
              dispatcher.dispatch({
                type: 'BODY_LOAD_FAILED',
                lid: ev.lid,
                error: ENTRY_GONE_NOTE,
              });
              return;
            }
            dispatcher.dispatch({ type: 'BODY_LOADED', lid: ev.lid, body });
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'BODY_LOAD_FAILED',
                lid: ev.lid,
                error: errorText(e),
              });
          }
        });
        break;
      /**
       * 🔴 **メッセージ(system 領域のノート)の本文を読む**(設計 doc §7、段②a)。
       *
       * ⚠ `REQUEST_BODY` と**ここだけ**違う ── `body === null`(行が無い)を
       *   異常系にしない。`sys-jobs`(処理の記録)は段②b で初めて書かれるので、
       *   段②a の時点では `postMessage` が 1 度も無ければ行そのものが無い。
       *   それは壊れではなく「まだ何も無い」なので、**空の本文として受理する**。
       */
      case 'REQUEST_MESSAGES_BODY':
        enqueue(async () => {
          if (disposed) return;
          try {
            // 🔴 書けずに控えへ回った節も含める(#1087 M1)
            const body = await appMessagePost.withSpool(ev.lid, () => store.getBody(ev.lid));
            if (disposed) return;
            // 🔴 種類で絞っているときは、画面に出す本文だけを絞る(台帳 #1852 束 L1、依頼 266。disk の本文は変えない)。
            //   絞りはメッセージのノートだけ(処理の記録は種類が 1 つ)
            dispatcher.dispatch({
              type: 'BODY_LOADED',
              lid: ev.lid,
              body: ev.lid === SYSTEM_MESSAGE_LID ? filterMessageBody(body, messageKindFilter()) : body,
            });
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'BODY_LOAD_FAILED',
                lid: ev.lid,
                error: errorText(e),
              });
          }
        });
        break;
      /**
       * 🔴 **2 ペインの下見の本文を読む**(#273 残件)。
       *
       * 🔑 **同じ `enqueue` の列に並べる** ── `getBody` を列の外で呼ぶと、
       *   並んでいる書込を追い越して**保存前の本文**を映す(2026-08-17 に踏んだ形)。
       * ⚠ **ここで切る**(`clipPreview`)── 切らずに state へ渡すと、
       *   カーソルを合わせただけで長い本文がそのまま常駐する。
       * ⚠ **読めなかったら黙って終える** ── 下見は補助なので、失敗を帯に出すと
       *   フォルダを送るたびに赤い字が出ることになる(user は何もできない)。
       */
      /**
       * 🔴 **留めた枠の本文を読む**(#505 段②)。
       *
       * ⚠ 下見(`REQUEST_DUAL_PREVIEW`)と違い、**切り詰めない** ── 枠に出るのは
       * 「読むための本文」そのものであり、途中で切れたら並べる意味が無い。
       * 🔑 読む口は同じ `store.getBody`、**同じ直列の列**に並べる(2026-08-17 の
       * 「読みが書込を追い越す」を繰り返さない)。
       */
      case 'REQUEST_SPLIT_BODY':
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            /**
             * 🔴 **入れ物ごと消えていたら、留めを外す**(自己修復)。
             * ⚠ 黙って空の枠を出し続けない ── user から見れば「開かない枠」である。
             * 🔑 `SPLIT_RESTORED` が知らない lid を落とさないのは、ここが拾うからである。
             */
            if (body === null) {
              // 🔑 `gone` を添える ── reducer が「消えたので降ろした」と 1 行言う(#633 段①)
              dispatcher.dispatch({ type: 'UNPIN_SPLIT_ENTRY', lid: ev.lid, gone: true });
              return;
            }
            dispatcher.dispatch({ type: 'SPLIT_BODY_LOADED', lid: ev.lid, body });
          } catch {
            // ⚠ 読めなかっただけ ── 留めは外さない(次に開いたときにもう一度読む)
          }
        });
        break;
      /**
       * 🔴 **板に置いたノートの本文を読む**(#529 W3-①)。
       *
       * ⚠ 留めた枠(`REQUEST_SPLIT_BODY`)と違い、**全文を state へ入れない** ──
       *   reducer(`PLACE_BODY_LOADED`)が切る。ここは全文を**運ぶだけ**で、握らない。
       * 🔑 読む口は同じ `store.getBody`、**同じ直列の列**(2026-08-17「読みが書込を追い越す」)。
       * ⚠ **読めなくても黙って終える**(消えたノート = 板は題名の行で断る。補助の表示なので
       *   失敗を帯に出すと、板を開くたびに赤い字が出る)。
       */
      case 'REQUEST_PLACE_BODY':
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(baseLidOfKey(ev.lid));
            if (disposed) return;
            // 🔴 見出しの節(鍵に `#h/`)は、読めなくても**結果を返す**(消えたノートで「読み込んでいます」のまま止めない)
            if (body === null && baseLidOfKey(ev.lid) === ev.lid) return;
            dispatcher.dispatch({ type: 'PLACE_BODY_LOADED', lid: ev.lid, body });
          } catch {
            // ⚠ 板は読めなかっただけ ── 次に描き直されるときにもう一度頼まれる。
            //    見出しの節は「読めなかった」を返す(上と同じ理由)
            if (!disposed && baseLidOfKey(ev.lid) !== ev.lid)
              dispatcher.dispatch({ type: 'PLACE_BODY_LOADED', lid: ev.lid, body: null });
          }
        });
        break;
      /**
       * 🔴 **保存したスタックの本文を読む**(#633 段③)── 画面に無いときだけ来る。
       * ⚠ 読めなければ理由を言う(押しても無言、にしない)。読む口は同じ直列の列。
       */
      case 'REQUEST_STACK_BODY':
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: 'スタックの本文が読めませんでした(消えている可能性があります)',
              });
              return;
            }
            dispatcher.dispatch({ type: 'STACK_BODY_LOADED', lid: ev.lid, body });
          } catch {
            dispatcher.dispatch({ type: 'OP_FAILED', error: 'スタックの本文が読めませんでした' });
          }
        });
        break;
      case 'REQUEST_DUAL_PREVIEW':
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(ev.lid);
            if (disposed || body === null) return;
            dispatcher.dispatch({
              type: 'DUAL_PREVIEW_LOADED',
              lid: ev.lid,
              body: clipPreview(body),
            });
          } catch {
            // 下見が出ないだけ ── 画面は行の一覧のまま使える
          }
        });
        break;
      case 'PERSIST_ENTRY': {
        const persistGen = nextGen(`persist:${ev.entry.lid}`);
        /** 書けた後(遅れて書けた時も同じ。#2331)。 */
        const persisted = async (stamps: EntryStamps): Promise<void> => {
          /**
           * 🔴 **旧ビルドのタブが本体だと `parent` は黙って無視される**
           * (着地前レビュー ⚠-2)。名乗らなかったときだけ 2 手へ落ちる ──
           * ⚠ 新しい worker では**常に名乗る**ので、この追い撃ちは走らない。
           */
          if (ev.parent && stamps.parentWritten !== true) {
            await store.setEntryParent(ev.entry.lid, ev.parent.parentLid, ev.parent.relationId);
          }
          if (!disposed)
            dispatcher.dispatch({
              type: 'BODY_PERSISTED',
              lid: ev.entry.lid,
              body: ev.entry.body,
            });
          stamp(ev.entry.lid, stamps);
          /**
           * 🔴 **別のタブで消されていたノートを保存したら、そう言う**(台帳 #1852 G1 / 依頼 108 A)。
           * ⚠ 直す前は何も言わず、消したはずのノートが元のフォルダに黙って戻ってきた。打った字は失わない(保存する)のが
           *   第一で、そのうえで消した側の人が気づけるようにする。
           */
          if (stamps.recreated === true && !disposed)
            dispatcher.dispatch({ type: 'OP_NOTICE', message: RECREATED_BY_SAVE_TEXT });
        };
        /** @param wrote 行は書けて、その後の手当て(居場所の追い撃ちなど)で落ちた。⚠ この時は一覧から外さない。 */
        const failed = (e: unknown, wrote = false): void => {
          if (disposed) return;
          /**
           * 🔴 **作れなかったノート(複製・コピー)は一覧から外す**(#2382)。⚠ そのノートへあとの保存が並んでいたら外さない(打った字を
           *   書きに行く)。編集中なら reducer が外さない(打った字を守る)。
           */
          if (!wrote && ev.created === true && stillLatest(`persist:${ev.entry.lid}`, persistGen)) dispatcher.dispatch({ type: 'ROLLBACK_CREATE', lid: ev.entry.lid });
          // 🔴 空きが足りない断りは、編集の画面へ戻せるなら戻す(台帳 #1852 束 S1、依頼 104-1 B)
          const editingError = bodySaveEditingText(e);
          dispatcher.dispatch({
            type: 'SYS_ERROR',
            error: bodySaveErrorText(e),
            // 🔴 書けなかったノート(#2319)── 先に「作りました / コピーしました」と言った側が取り下げる
            lids: [ev.entry.lid],
            ...(editingError === null ? {} : { keepEditing: { editingError } }),
          });
        };
        enqueue(async () => {
          if (disposed) return;
          let stamps: EntryStamps;
          try {
            stamps = await store.persistEntry(ev.entry, {
              checkpoint: ev.checkpoint === true,
              ...(ev.keepMeta === true ? { keepMeta: true } : {}),
              // ⚠ 居場所が在るなら**同じ tx で**書かせる(#258)
              ...(ev.parent ? { parent: ev.parent } : {}),
            });
          } catch (e) {
            if (disposed) return;
            /**
             * 🔴 **返事が遅れているだけなら「保存できませんでした」と言わない**(#2331、外部レビュー Q-046 の残り)。
             * ⚠ 直す前は 2 枚目のタブで 10 秒「保存できませんでした」と言い(コピーの「元に戻す」も引っ込めた)、後から書かれた。
             * 🔑 その間は「まだ確かめられていません」(保存済みの印は付けない ── 閉じる前の確認は残る)。返事が来たら決める。
             */
            const what = ev.entry.title === '' ? 'ノート' : `「${ev.entry.title}」`;
            const settled = whenLate(e, what, (r) => {
              if (!r.ok) {
                failed(new Error(r.error));
                return;
              }
              const st = r.result as EntryStamps;
              /**
               * 🔴 待つ間に同じノートをまた保存していたら、保存済みの印・刻みは置かない(#2333)── 新しい保存が後から書かれていて、
               *   古い字を「保存にある字」と記録すると、画面の字が保存と違うのに保存済みに見える(閉じる前の確認も外れる)。
               * 🔴 列に並べずにすぐ置く(#2335)── 別のタブが後から同じノートを保存すると、その知らせ(別の窓が書いた)はこの返事の
               *   すぐ後に届く。列に並べると知らせの後に古い字の「保存済み」を置き、別のタブの字を見落とす。
               */
              const now = stillLatest(`persist:${ev.entry.lid}`, persistGen) ? persisted(st) : Promise.resolve();
              void now.then(
                () => lateSaved(what),
                (e2: unknown) => failed(e2, true),
              );
            });
            if (!settled) failed(e);
            return;
          }
          try {
            await persisted(stamps);
          } catch (e) {
            failed(e, true);
          }
        });
        break;
      }
      case 'REQUEST_DELETE':
        enqueue(async () => {
          if (disposed) return;
          try {
            await store.deleteEntry(ev.lid, ev.untouched === true ? { untouched: true } : undefined);
          } catch (e) {
            // UI からは既に消えている(楽観)── 失敗は通知し、reload で再出現する
            // (非破壊側に倒れる)
            // 🔴 何が起きたかを前置きする(#1087)── 理由だけ(`disk I/O error`)では何の失敗か分からない
            const refused = (why: string): void => {
              // 🔴 一覧へ戻す(#2382)── フォルダの移動を断られた時と同じく、画面だけ消えたままにしない(再読み込みで戻る、を作らない)
              if (ev.restore !== undefined) dispatcher.dispatch({ type: 'ROLLBACK_DELETE', meta: ev.restore.meta, relations: ev.restore.relations });
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: trashRefusedText(ev.title ?? '', why, ev.restore !== undefined),
                // 🔴 先に出した「ゴミ箱へ移しました」と「元に戻す」を取り下げる手がかり(#2319)
                lids: [ev.lid],
              });
            };
            if (disposed) return;
            /**
             * 🔴 **返事が遅れているだけなら「移せませんでした」と言わない**(#2331、外部レビュー Q-046 の残り)。
             * ⚠ 直す前は 2 枚目のタブで 10 秒「移せませんでした」と言い、後からゴミ箱へ入った(「元に戻す」も引っ込めていた)。
             */
            const settled = whenLate(e, 'ゴミ箱への移動', (r) => {
              if (r.ok) lateSaved('ゴミ箱への移動');
              else refused(r.error);
            });
            if (!settled) refused(errorText(e));
          }
        });
        break;
      case 'REQUEST_SET_PARENT': {
        const title = (): string => dispatcher.getState().entryMetas.get(ev.lid)?.title ?? '';
        /**
         * 🔴 **同じノートを続けて移した時は、保存の結果で画面を決める**(#2327 の続き、外部レビュー Q-049)。
         * ⚠ 直す前は、断られた移動が**その移動の 1 つ前の居場所**へ画面を戻していた ── 続けて 2 回移して 1 回目だけ断られると、
         *   画面は最初の場所、保存は 2 回目の場所。両方断られると、画面は 1 回目の場所、保存は最初の場所、と食い違った。
         * 🔑 ノートごとに「保存にあると分かっている居場所」と「返事を待っている移動の数」を持つ。断られた時、あとの移動が
         *   まだ返事待ちなら画面は動かさない(あとの移動の結果で決まる)。待ちが無ければ、保存にある居場所へ戻す。
         */
        const orderGen = ev.reorder === undefined ? 0 : nextGen(`order:${ev.lid}`);
        const st0 = dispatcher.getState();
        const after = st0.relations.filter((r) => r.kind === 'structural' && r.toLid === ev.lid);
        const orderAfter = st0.entryMetas.get(ev.lid)?.entryOrder;
        let track = parentTracks.get(ev.lid);
        if (track === undefined) {
          track = { onDisk: [...(ev.previous ?? [])], orderOnDisk: ev.previousOrder ?? orderAfter, waiting: 0 };
          parentTracks.set(ev.lid, track);
        }
        const tr = track;
        tr.waiting += 1;
        const settle = (): void => {
          tr.waiting -= 1;
          if (tr.waiting <= 0 && parentTracks.get(ev.lid) === tr) parentTracks.delete(ev.lid);
        };
        const written = (): void => {
          tr.onDisk = after;
          tr.orderOnDisk = orderAfter;
          settle();
        };
        // 🔴 画面の移動を元に戻して、赤い字だけを出す(台帳 #1852 N1 / 依頼 115-4 A)。直す前は画面だけ先に移ったままだった
        const refuse = (why: string): void => {
          settle();
          if (tr.waiting > 0) {
            // あとの移動がまだ返事待ち ── 画面はそのまま(あとの移動の結果で決める)
            dispatcher.dispatch({ type: 'OP_FAILED', error: moveRefusedText(title(), why, false) });
            return;
          }
          const nowOrder = dispatcher.getState().entryMetas.get(ev.lid)?.entryOrder;
          dispatcher.dispatch({
            type: 'ROLLBACK_ENTRY_PARENT',
            lid: ev.lid,
            previous: tr.onDisk,
            // 🔴 並びも戻す(#2261)── 末尾へ並べた分は disk へ書いていない(下の `reorder` は居場所が書けてから)
            ...(tr.orderOnDisk !== undefined && tr.orderOnDisk !== nowOrder ? { previousOrder: tr.orderOnDisk } : {}),
          });
          dispatcher.dispatch({
            type: 'OP_FAILED',
            // 🔴 どのノートの断りかを言う(#2323、外部レビュー Q-048)── まとめて移して 2 件断られると、同じ字が 2 回並ぶだけだった
            error: moveRefusedText(title(), why),
            lids: [ev.lid],
          });
        };
        /**
         * 🔴 **居場所が書けてから、移し先の末尾への並びを書く**(#2261、外部レビュー Q-026)。
         * ⚠ 直す前は並びを別の依頼で書いていて、居場所を断られても並びだけ書けた(動かなかった物が一覧の終わりへ)。
         */
        const writeOrder = async (): Promise<void> => {
          const row = ev.reorder;
          if (row === undefined || disposed) return;
          try {
            const stamps = await store.reorderEntry(row.lid, row.entryOrder);
            if (disposed) return;
            if (stamps === null) {
              dispatcher.dispatch({ type: 'OP_FAILED', error: reorderMissingText(titleOf(row.lid)) });
              return;
            }
            stamp(row.lid, stamps);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({ type: 'OP_FAILED', error: reorderRefusedText([titleOf(row.lid)], errorText(e)) });
          }
        };
        enqueue(async () => {
          if (disposed) return;
          let res: { orderWritten: true } | null | undefined;
          try {
            // 🔴 末尾へ並べた値も同じ tx で(#2335)── 別の依頼にすると、返事の遅れ・別のタブの並べ替えが間に挟まって古い並びが後から載った
            res = (await store.setEntryParent(
              ev.lid,
              ev.parentLid,
              ev.relationId,
              ev.alsoIn,
              ev.reorder?.lid === ev.lid ? ev.reorder.entryOrder : undefined,
            )) as { orderWritten: true } | null | undefined;
          } catch (e) {
            // ⚠ 画面は既に動かしている(楽観)── 失敗は**必ず言う**。
            //    黙ると「移したつもりで disk は元のまま」になり、次の再読込で戻る
            if (disposed) return;
            /**
             * 🔴 **返事が遅れているだけなら、画面は戻さない**(#2326、外部レビュー Q-046)。
             * ⚠ 直す前は 2 枚目のタブで、メインのタブが 10 秒より長く塞がると「変えられませんでした(画面は元の場所に戻しました)」と
             *   言って画面を戻したが、頼んだ移動は後から実際に通った ── 画面は元の場所、保存は移した先、と食い違った。
             * 🔑 その間は「まだ確かめられていません」と言い、遅れて来た返事で決める(書けたら並びも書く・断られたらその時に戻す)。
             */
            const settled = whenLate(e, `「${title()}」の移動`, (r) => {
              if (!r.ok) {
                refuse(r.error);
                return;
              }
              written();
              lateSaved(`「${title()}」の移動`);
              const lateOrder = (r.result as { orderWritten?: boolean } | null)?.orderWritten === true;
              // 🔴 待つ間に同じノートの並びが変わっていたら、古い並びは書かない(#2333)。同じ tx で書けていれば書くことも無い(#2335)
              if (!lateOrder && ev.reorder !== undefined && stillLatest(`order:${ev.lid}`, orderGen)) enqueue(writeOrder);
            });
            if (settled) return;
            refuse(errorText(e));
            return;
          }
          written();
          // ⚠ 旧い worker(並びを知らずに無視した)の時だけ、並びを別に書く
          if (res === null || res === undefined || res.orderWritten !== true) await writeOrder();
        });
        break;
      }
      case 'REQUEST_SET_ARCHETYPE':
        /**
         * 🔴 **ノートの種類を書く**(台帳 #1852 I2 / 依頼 157)。本文は 1 バイトも変えない。
         *
         * 本文は disk が正(画面の古い本文を基底にしない ── `REQUEST_RENAME` は本文に触れないが、種類は
         * 抽出列(日付など)も新しい種類の規則で引き直すので、本文を読む)。
         * ⚠ 読んでから書くまでの間に別の窓が本文を書いていたら、**1 バイトも書かず**断る(`expectHash`。
         *   追記・書換と同じ門)。⚠ 履歴には積まない(本文が同じ・もう一度押せば戻る)。
         */
        enqueue(async () => {
          if (disposed) return;
          // 失敗したら画面の種類を元へ戻す(楽観更新のまま残すと、再読み込みで戻って見える)
          const rollback = (): void => {
            if (!disposed)
              dispatcher.dispatch({ type: 'SET_ENTRY_ARCHETYPE_ROLLBACK', lid: ev.lid, from: ev.archetype, to: ev.oldArchetype });
          };
          const written = (stamps: EntryStamps): void => {
            if (stamps.conflict === true) {
              rollback();
              dispatcher.dispatch({
                type: 'OP_FAILED',
                // 🔴 どのノートかを言う(#2351、Q-057)
                error: `別のタブまたはウィンドウが${quotedTitle(ev.title) || 'このノート'}を書き換えたため、種類を変えられませんでした(もう一度押してください)`,
              });
              return;
            }
            stamp(ev.lid, stamps);
            dispatcher.dispatch({ type: 'OP_NOTICE', message: kindChangedNotice(ev.archetype) });
          };
          const refused = (why: string): void => {
            rollback();
            if (!disposed) dispatcher.dispatch({ type: 'OP_FAILED', error: kindRefusedText(ev.title, why) });
          };
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) {
              rollback();
              dispatcher.dispatch({ type: 'OP_FAILED', error: ENTRY_GONE_NOTE });
              return;
            }
            const ext = extractMeta(ev.archetype, body);
            const stamps = await store.persistEntry(
              {
                lid: ev.lid,
                title: ev.title,
                archetype: ev.archetype,
                body,
                entryOrder: ev.entryOrder,
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              },
              { expectHash: contentHash64Hex(body) },
            );
            if (disposed) return;
            written(stamps);
          } catch (e) {
            // 🔴 返事が遅れているだけなら、画面は戻さず遅れて来た返事で決める(#2326、外部レビュー Q-046)
            const settled =
              !disposed &&
              whenLate(e, `「${ev.title}」の種類の変更`, (r) => {
                if (r.ok) written(r.result as EntryStamps);
                else refused(r.error);
              });
            if (!settled) refused(errorText(e));
          }
        });
        break;
      case 'REQUEST_RENAME': {
        /** 名前が書けた後: 刻みを置き、ほかのノートのリンクの字を新しい題名へ(遅れて書けた時も同じ。#2331)。 */
        const renameGen = nextGen(`rename:${ev.lid}`);
        latestTitles.set(ev.lid, ev.title);
        /**
         * @param newTitle リンクの字をどの題名へ揃えるか。🔴 遅れて書けた時、待つ間に名前をまた変えていたら、いちばん新しい題名へ
         *   揃える(#2333)── 古い題名へ揃えると、新しい改名のリンクの書き換えが先に済んでいて、リンクだけ古い題名に戻る。
         */
        const renamed = async (stamps: EntryStamps | null, newTitle: string = ev.title): Promise<void> => {
          if (stamps !== null)
            stamp(ev.lid, stamps);
          /**
           * 🔴 **ほかのノートのリンクの字を新しい題名へ**(#1163 依頼 177、#1648。Gemini の裁定:確認なし・終わってから 1 行)。
           * ⚠ **別の try** ── ここが落ちても「名前を保存できませんでした」と言わない(改名は済んでいる)。
           * ⚠ 改名と同じ列に並べる(改名の書込の後に走る)。走査も書込も worker の 1 tx なので、読んでから書くまでの隙間は無い。
           */
          if (store.renameLinkTexts !== undefined && ev.oldTitle !== newTitle) {
            try {
              const r = await store.renameLinkTexts({
                lid: ev.lid,
                oldTitle: ev.oldTitle,
                newTitle,
                skipLids: ev.skipLids,
                // 🔴 題名がもう別の字(別のタブが後から改名した)なら書き換えない(#2335)
                onlyIfTitle: newTitle,
              });
              if (disposed) return;
              dispatcher.batch(() => {
                for (const w of r.wrote) {
                  stamp(w.lid, w.stamps);
                  // 開いている本文ならその場で差し替える(次に開き直すまで古い字が出る、を作らない)
                  dispatcher.dispatch({ type: 'ENTRY_BODY_REFRESHED', lid: w.lid, body: w.body });
                }
              });
              const keptLine = renameKeptLinksLine(ev.oldTitle, r.kept);
              // 🔴 新しい題名の [[ ]] がこれからこのノートを開く数も言う(#2414 / Q-090)── 行き先が知らせなしで入れ替わっていた
              const takeoverLine = renameTakeoverLine(newTitle, r.takeover);
              if (r.wrote.length > 0 || keptLine !== '' || takeoverLine !== '') {
                // 🔴 改名の「元に戻す」を消さない(#2406)── 次の知らせで畳まれる前に「直前の操作」へ控える
                keepOfferActions();
                dispatcher.dispatch({
                  type: 'OP_NOTICE',
                  message: [r.wrote.length > 0 ? `${r.wrote.length} 件のノートのリンクの字も更新しました` : '', keptLine, takeoverLine]
                    .filter((x) => x !== '')
                    .join('。'),
                });
              }
            } catch (e) {
              if (!disposed)
                dispatcher.dispatch({
                  type: 'OP_FAILED',
                  error: `名前は変えましたが、ほかのノートのリンクの字は更新できませんでした: ${errorText(e)}`,
                });
            }
          }
        };
        // read→write を 1 op に(同一 lid の先行 persist の後に読む)。
        // body は disk が正 ── 編集中 draft には触れない
        enqueue(async () => {
          if (disposed) return;
          try {
            /**
             * 🔴 **本文を読まない。書き戻さない**(#178、2026-08-22)。
             *
             * ⚠ 直す前は `getBody` → 題名を差し替えて**行全体を書く**形だった ──
             * 読んでから書くまでの間に**別のタブ / 窓が本文を書いていると消える**。
             * しかも本文は変わらないので `maintainChain` は呼ばれず、
             * **履歴にも残らない**(= 上書きされた版はどこからも戻せない)。
             * 🔑 衝突を*検出する*のではなく、**起こらなくする** ── 触らなければよい。
             * ⚠ 抽出列(status / date / archived)も本文由来なので触らない。
             */
            const stamps = await store.renameEntry(ev.lid, ev.title);
            if (disposed) return;
            if (stamps === null) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: ENTRY_GONE_NOTE,
              });
              return;
            }
            await renamed(stamps);
          } catch (e) {
            // 🔴 何が書けなかったかを言う(#1087)── 画面の題名は新しいままなので、元の字だけでは改名できたと読まれる
            const refused = (why: string): void => {
              // 🔴 画面の名前を戻す(#2382)。⚠ あとの改名が返事待ちなら戻さない(あとの改名の結果で決まる)
              const back = stillLatest(`rename:${ev.lid}`, renameGen);
              if (back) dispatcher.dispatch({ type: 'ROLLBACK_ENTRY_TITLE', lid: ev.lid, from: ev.title, to: ev.oldTitle });
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: renameRefusedText(ev.title, why, back && dispatcher.getState().entryMetas.get(ev.lid)?.title === ev.oldTitle),
                // 🔴 先に出した「題名を…に変えました」と「元に戻す」を取り下げる手がかり(#2319)
                lids: [ev.lid],
              });
            };
            if (disposed) return;
            // 🔴 返事が遅れているだけなら「保存できませんでした」と言わず、遅れて来た返事で決める(#2331、Q-046 の残り)
            const settled = whenLate(e, '名前の変更', (r) => {
              if (!r.ok) {
                refused(r.error);
                return;
              }
              const st = r.result as EntryStamps | null;
              if (st === null) {
                dispatcher.dispatch({ type: 'OP_FAILED', error: ENTRY_GONE_NOTE });
                return;
              }
              lateSaved('名前の変更');
              // 🔴 待つ間にまた名前を変えていたら、刻みは置かず(新しい改名が置く)、リンクの字はいちばん新しい題名へ(#2333)
              if (stillLatest(`rename:${ev.lid}`, renameGen)) enqueue(() => renamed(st));
              else enqueue(() => renamed(null, latestTitles.get(ev.lid) ?? ev.title));
            });
            if (!settled) refused(errorText(e));
          }
        });
        break;
      }
      /**
       * 🔴 **関係を disk へ**(#185)。⚠ port が持っていない配線(古い fake)では
       *   **黙って何もしない** ── 落とすと画面ごと止まるので、機能が減るだけにする。
       * ⚠ 失敗したら**画面へ言う** ── 常駐 state には既に足してあるので、
       *   黙ると「画面には在るが disk に無い」が残る。
       */
      case 'REQUEST_RELATION_UPSERT': {
        const upsert = store.upsertRelation?.bind(store);
        if (!upsert) break;
        enqueue(async () => {
          if (disposed) return;
          try {
            await upsert({ id: ev.id, fromLid: ev.fromLid, toLid: ev.toLid, kind: ev.kind });
          } catch (e) {
            // 🔴 画面を disk に合わせる(足したままだと、再読み込みで消えて見える)
            const refused = (why: string): void => {
              if (!disposed) dispatcher.dispatch({ type: 'ROLLBACK_RELATION', change: 'added', id: ev.id });
              dispatcher.dispatch({ type: 'OP_FAILED', error: relationRefusedText(titleOf(ev.fromLid), titleOf(ev.toLid), false, why) });
            };
            // 🔴 返事が遅れているだけなら、画面は戻さず遅れて来た返事で決める(#2326)
            const settled =
              !disposed &&
              whenLate(e, 'つながりの追加', (r) => {
                if (r.ok) lateSaved('つながりの追加');
                else refused(r.error);
              });
            if (!settled) refused(errorText(e));
          }
        });
        break;
      }
      case 'REQUEST_RELATION_DELETE': {
        const remove = store.deleteRelation?.bind(store);
        if (!remove) break;
        enqueue(async () => {
          if (disposed) return;
          try {
            await remove(ev.id);
          } catch (e) {
            // 🔴 画面を disk に合わせる(消えたままだと、再読み込みで戻って見える)
            const refused = (why: string): void => {
              if (!disposed && ev.relation !== undefined)
                dispatcher.dispatch({ type: 'ROLLBACK_RELATION', change: 'removed', relation: ev.relation });
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: relationRefusedText(titleOf(ev.relation?.fromLid), titleOf(ev.relation?.toLid), true, why),
              });
            };
            // 🔴 返事が遅れているだけなら、画面は戻さず遅れて来た返事で決める(#2326)
            const settled =
              !disposed &&
              whenLate(e, 'つながりの削除', (r) => {
                if (r.ok) lateSaved('つながりの削除');
                else refused(r.error);
              });
            if (!settled) refused(errorText(e));
          }
        });
        break;
      }
      case 'REQUEST_REORDER':
        /**
         * 🔴 **並べ替えを disk へ**(2026-08-06。user 報告 2-10)。
         *
         * ⚠ 形は `REQUEST_RENAME` と同じ read→write(本文は disk が正)。
         * ⚠ **2 行を 1 つの async で順に書く**。交換は 2 行 1 組で、片側だけ disk に載ると
         *   順序が表現できない(同値の `entryOrder` が残る)。行ごとに enqueue すると、
         *   **1 行目が落ちても 2 行目は書かれる**(以前の注釈は逆を書いていた)ので、
         *   1 つの step にして **1 行目が落ちた / 見つからなかったら 2 行目は試さない**。
         *   直列 queue なので、他の書込との順番は保たれる。
         */
        {
          const lids = ev.entries.map((r) => r.lid);
          const gens = ev.entries.map((r) => nextGen(`order:${r.lid}`));
          const notFound = (lid: string): void => {
            // 🔴 見つからなかった時も、画面の並びを戻す(#2382 / Q-056)── 1 つでも無ければ保存は 1 行も書いていない
            rollback();
            dispatcher.dispatch({ type: 'OP_FAILED', error: reorderMissingText(ev.entries.find((r) => r.lid === lid)?.title ?? titleOf(lid)), lids });
          };
          /**
           * 🔴 **画面の並びを戻す**(#2382 / Q-056。フォルダの移動を断られた時と同じ形)。⚠ あとから同じノートを並べ替えていたら、その行は
           *   戻さない(あとの並べ替えの結果で決まる)。画面の値がもう別の値の行も戻さない(reducer が見る)。
           */
          const rollback = (): boolean => {
            const prev = ev.previous;
            if (prev === undefined) return false;
            const rows = ev.entries
              .map((r, i) => ({ r, i, to: prev.find((p) => p.lid === r.lid)?.entryOrder }))
              .filter((x) => x.to !== undefined && stillLatest(`order:${x.r.lid}`, gens[x.i]!))
              .map((x) => ({ lid: x.r.lid, from: x.r.entryOrder, to: x.to as number }));
            if (rows.length === 0) return false;
            const before = dispatcher.getState().entryMetas;
            dispatcher.dispatch({ type: 'ROLLBACK_ENTRY_ORDER', rows });
            return dispatcher.getState().entryMetas !== before;
          };
          const refused = (why: string): void => {
            const back = rollback();
            // ⚠ 画面は既に動かしている(楽観)── 失敗は必ず言う
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error: reorderRefusedText(
                [...ev.entries].sort((x, y) => Number(y.lid === ev.moved) - Number(x.lid === ev.moved)).map((r) => r.title),
                why,
                back,
              ),
              // 🔴 先に出した「並べ替えました」を取り下げる手がかり(#2319)
              lids,
            });
          };
          /** 書けた 1 行の刻みを置く。行が見つからなかったら言って偽(遅れて書けた時も同じ 1 か所)。 */
          const placed = (lid: string, stamps: EntryStamps | null): boolean => {
            if (stamps === null) {
              notFound(lid);
              return false;
            }
            stamp(lid, stamps);
            return true;
          };
          /**
           * `from` 行目から順に書く。
           * 🔴 **返事が遅れているだけなら、残りの行は返事を待ってから書く**(#2331、外部レビュー Q-050)。
           * ⚠ 直す前は 2 枚目のタブで 1 行目の返事が 10 秒来ないと「保存できませんでした」と言って 2 行目を書かず、1 行目は後から
           *   書かれた ── 入れ替える 2 つのうち 1 つ目だけが保存に載った(同じ並びの値が 2 つ残る)。
           */
          const writeRows = async (from: number, late = false): Promise<boolean> => {
            for (let i = from; i < ev.entries.length; i += 1) {
              const row = ev.entries[i]!;
              if (disposed) return false;
              // 🔴 遅れた返事の後の続きは、あとから同じノートを並べ替えていたら書かない(新しい並べ替えが自分の値を書く。#2333)
              if (late && !stillLatest(`order:${row.lid}`, gens[i]!)) continue;
              try {
                /**
                 * 🔴 **本文に触らない**(#178 の残り、2026-08-24)。
                 *
                 * ⚠ 直す前は `getBody` → **本文ごと書き戻す**形だった ── 改名が
                 * 踏んでいたのと**同じ穴**である。読んでから書くまでの間に別のタブ /
                 * 窓が本文を書いていると、それを消す。しかも `checkpoint` を渡さない
                 * ので **amend** になり、**履歴にも残らない**
                 * (実測: `storage-worker.test.ts`「expectHash を渡さなければ…」)。
                 * 🔑 並べ替えは**本文を必要としていない** ── 触らなければ、
                 * 衝突しうる状態そのものが消える(検出ではなく消滅)。
                 */
                const stamps = await store.reorderEntry(row.lid, row.entryOrder);
                if (disposed) return false;
                if (!placed(row.lid, stamps)) return false; // 残りの行は試さない(片側だけ載せない)
              } catch (e) {
                if (disposed) return false;
                const settled = whenLate(e, '並べ替え', (r) => {
                  if (!r.ok) {
                    refused(r.error);
                    return;
                  }
                  if (!placed(row.lid, r.result as EntryStamps | null)) return;
                  if (i + 1 >= ev.entries.length) lateSaved('並べ替え');
                  else
                    enqueue(async () => {
                      if (await writeRows(i + 1, true)) lateSaved('並べ替え');
                    });
                });
                if (!settled) refused(errorText(e));
                return false; // 残りの行は試さない(片側だけ載せない)── 遅れた返事が書けたと言えば、そこから続ける
              }
            }
            return true;
          };
          /**
           * 🔴 **何行かを 1 つの依頼・1 つの tx で書く**(#2335、外部レビュー Q-051 の残り)。
           * ⚠ 1 行ずつ別の依頼にしていた頃は、返事が遅れた後の続き(残りの行)が、待つ間の別の操作(元へ戻す・別のタブの
           *   並べ替え)の後に書かれて、保存の順番だけ食い違った(#2332 → #2333 と直しを重ねても、別のタブの分が残った)。
           *   1 回で書けば「続き」そのものが無くなる ── メインのタブは届いた順に実行するので、後の並べ替えが必ず勝つ。
           * ⚠ 口を持たない配線・旧い worker(「未知の op」と断る)では 1 行ずつ書く(上の `writeRows`、今までどおり)。
           */
          const batch = store.reorderEntries?.bind(store);
          const applied = (res: { stamps: EntryStamps[]; missing: null } | { stamps: null; missing: string }, late: boolean): boolean => {
            if (res.missing !== null) {
              notFound(res.missing);
              return false;
            }
            res.stamps.forEach((st, i) => {
              const row = ev.entries[i];
              // 遅れて届いた刻みは、あとから同じノートを並べ替えていたら置かない(新しい並べ替えが置く)
              if (row !== undefined && (!late || stillLatest(`order:${row.lid}`, gens[i]!))) placed(row.lid, st);
            });
            return true;
          };
          enqueue(async () => {
            if (batch === undefined) {
              await writeRows(0);
              return;
            }
            if (disposed) return;
            try {
              const res = await batch(ev.entries.map((r) => ({ lid: r.lid, entryOrder: r.entryOrder })));
              if (disposed) return;
              applied(res, false);
            } catch (e) {
              if (disposed) return;
              if (isUnknownOpError(e)) {
                await writeRows(0);
                return;
              }
              const settled = whenLate(e, '並べ替え', (r) => {
                if (!r.ok) {
                  refused(r.error);
                  return;
                }
                if (applied(r.result as { stamps: EntryStamps[]; missing: null } | { stamps: null; missing: string }, true))
                  lateSaved('並べ替え');
              });
              if (!settled) refused(errorText(e));
            }
          });
        }
        break;
      case 'REQUEST_TILE_UPDATE':
        enqueue(async () => {
          if (disposed) return;
          // ⚠ **どの出口でもロックを解く**(P8 段⑯)── 握ったままにすると
          //    user は二度と設定を変えられず、しかも理由が分からない
          const fail = (): void => {
            if (!disposed)
              dispatcher.dispatch({ type: 'APP_TILE_SAVED', lid: ev.lid, gen: ev.gen, body: null });
          };
          try {
            // 🔴 **disk から読んで書き戻す**(P8 段⑭)。state の body を使わない ──
            //    添付は開いていないことのほうが多く、開いていても古いことがある
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: 'アプリの設定を変えられません(ノートが見つかりません)',
              });
              return fail();
            }
            // ⚠ **原文 splice**で書き換える ── 全文を組み直すと、本文・他の key・
            //    空行が byte 単位で変わる(この repo の規律)
            const next = spliceFrontmatterKeys(body, ev.updates);
            if (next === body) return fail(); // 変わらないなら書かない(ロックは解く)
            const ext = extractMeta(ev.archetype, next);
            /**
             * 🔴 **読んでから書くまでの間に別の窓が書いていたら、1 バイトも書かない**
             * (#178 残り、2026-08-23)── 上の `REQUEST_BODY_REWRITE` と同じ理由。
             * ⚠ `expectHash` を渡さない書込は amend なので、消した版は**履歴にも
             * 入らない**(実測:`storage-worker.test.ts`)。
             * 🔑 ⚠ **どの出口でもロックを解く**(P8 段⑯)── 断る側も `fail()` を通る。
             */
            const stamps = await store.persistEntry(
              {
                lid: ev.lid,
                title: ev.title,
                archetype: ev.archetype,
                body: next,
                entryOrder: ev.entryOrder,
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              },
              { keepMeta: true, expectHash: contentHash64Hex(body) },
            );
            if (stamps.conflict === true) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error:
                  '別のタブまたはウィンドウがこのノートを書き換えたため、設定を保存できませんでした(もう一度押してください)',
              });
              return fail();
            }
            if (disposed) return;
            // ⚠ 書いたら**その場で読み直す** ── 読み直さないと、押した結果が
            //    ランチャーに出るのが「次にタブを開き直したとき」になる
            dispatcher.dispatch({ type: 'APP_TILE_SAVED', lid: ev.lid, gen: ev.gen, body: next });
            stamp(ev.lid, stamps);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `アプリの設定を保存できませんでした: ${errorText(e)}`,
              });
            fail();
            return;
          }
          // 🔴 **ack のあとの仕事は別の try**(P8 段㉕)。同じ try に入れていた
          //    ときは、ここが落ちると catch の `fail()` が **2 回目の
          //    `APP_TILE_SAVED`** を撃ち、受け側の計数(`tileWrite.n`)が
          //    1 要求で 2 減っていた ── 連続で 2 つ設定を変えると、2 本目が
          //    飛んでいるのに `tileWrite` が null になって編集へ入れてしまい、
          //    保存で 2 本目の書き戻しの上に旧本文が乗って**設定が黙って消える**
          //    (段⑯ が `tileWrite` を入れて塞いだ H-1 と同型)。
          // ⚠ 読み直しの失敗は **OP_FAILED だけ**で終える(ロックには触らない)
          try {
            // ⚠ 書いたら**その場で読み直す** ── 読み直さないと、押した結果が
            //    ランチャーに出るのが「次にタブを開き直したとき」になる
            const titles = new Map(ev.entries.map((e) => [e.lid, e.title]));
            const rows = await store.getBodies(ev.entries.map((e) => e.lid));
            if (disposed) return;
            const sources: TileSource[] = [];
            for (const row of rows) {
              const title = titles.get(row.lid);
              if (title !== undefined) sources.push({ lid: row.lid, title, body: row.body });
            }
            dispatchTiles(sources);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `アプリの一覧を再読み込みできませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      /**
       * 🔴 **並べ替えを disk へ書く**(#857 段①)── N 件を**1 つの仕事**として。
       *
       * ⚠ `REQUEST_TILE_UPDATE` を N 個出す形にしないのは、あちらが 1 件ごとに
       *   **ack と読み直し**を撃つからである ── 一覧が N 回作り直され、
       *   **掴んでいる手の下で器が入れ替わる**(`filer.ts` が実測で踏んだ罠)。
       * 🔑 ここは ack も読み直しも**最後に 1 回だけ**。
       *
       * 🔴 **どの出口でも読み直す**(成功でも失敗でも)── 画面は既に楽観で
       *   動かしてあるので、途中で止まったまま読み直さないと
       *   **画面と disk が食い違ったまま残る**(いちばん気づけない形)。
       */
      case 'REQUEST_TILE_ORDER':
        enqueue(async () => {
          if (disposed) return;
          /** 動かした当人の新しい本文(開いていれば `APP_TILE_SAVED` が使う)。 */
          let movedBody: string | null = null;
          let failed: string | null = null;
          /**
           * 🔴 **何件まで書けたか**(着地前レビュー 🔴3)。
           * ⚠ 途中で止まると**元でも狙いでもない第 3 の並び**が disk に残る ──
           *   それを「保存できませんでした」と言うと、user は「何も変わっていない」と
           *   読む。**起きたことを言う**ために数える。
           */
          let wrote = 0;
          try {
            // 🔑 読みは 1 往復にまとめる(#1087)。⚠ 書込は 1 件ずつのまま、各書込は
            //    ここで読んだ本文の `expectHash` で守られる(読みを早めても窓は広がらない)
            const bodyRows = await store.getBodies(ev.rows.map((r) => r.lid));
            if (disposed) return;
            const bodyOf = new Map(bodyRows.map((r) => [r.lid, r.body]));
            for (const row of ev.rows) {
              // 🔴 **disk から読んで書き戻す**(`REQUEST_TILE_UPDATE` と同じ)──
              //    添付は開いていないことのほうが多く、開いていても古いことがある
              const body = bodyOf.get(row.lid) ?? null;
              if (body === null) {
                failed = 'ノートが見つかりません';
                break;
              }
              // ⚠ **原文 splice** ── 全文を組み直すと本文・他の key・空行が byte 単位で変わる
              const next = spliceFrontmatterKeys(body, row.updates);
              if (next === body) continue;
              const ext = extractMeta(row.archetype, next);
              /**
               * 🔴 **読んでから書くまでの間に別の窓が書いていたら、1 バイトも書かない**
               * (#178)── `expectHash` を渡さない書込は amend なので、消した版は
               * **履歴にも入らない**。
               */
              const stamps = await store.persistEntry(
                {
                  lid: row.lid,
                  title: row.title,
                  archetype: row.archetype,
                  body: next,
                  entryOrder: row.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                },
                { keepMeta: true, expectHash: contentHash64Hex(body) },
              );
              if (disposed) return;
              if (stamps.conflict === true) {
                failed = '別のタブまたはウィンドウがこのノートを書き換えました';
                break;
              }
              stamp(row.lid, stamps);
              wrote += 1;
              if (row.lid === ev.lid) movedBody = next;
            }
          } catch (e) {
            failed = errorText(e);
          }
          if (disposed) return;
          if (failed !== null)
            dispatcher.dispatch({
              type: 'OP_FAILED',
              // ⚠ **起きたことを言う** ── 途中まで書けた回を「保存できませんでした」と
              //    言うと、user は「何も変わっていない」と読む(並びは変わっている)
              error:
                wrote === 0
                  ? `並べ替えを保存できませんでした: ${failed}`
                  : `並べ替えを途中までしか保存できませんでした(${String(wrote)} 件): ${failed}。一覧を再読み込みしました`,
            });
          // 🔴 **ロックは必ず 1 回だけ解く**(数えているのは 1 つ)
          dispatcher.dispatch({
            type: 'APP_TILE_SAVED',
            lid: ev.lid,
            gen: ev.gen,
            body: movedBody,
          });
          // 🔴 **ack のあとの仕事は別の try**(P8 段㉕ ── 2 回目の ack を撃たない)
          try {
            const titles = new Map(ev.entries.map((e) => [e.lid, e.title]));
            const rows = await store.getBodies(ev.entries.map((e) => e.lid));
            if (disposed) return;
            const sources: TileSource[] = [];
            for (const row of rows) {
              const title = titles.get(row.lid);
              if (title !== undefined) sources.push({ lid: row.lid, title, body: row.body });
            }
            dispatchTiles(sources);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `アプリの一覧を再読み込みできませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      case 'REQUEST_ASSET_REPLACE':
        enqueue(async () => {
          if (disposed) return;
          try {
            /**
             * 🔴 **走査も書込も worker の 1 tx**(#205 / #178 の残り / #212、2026-08-25)。
             *
             * ⚠ 直す前はここが `listBodies` で**全ノートの本文を主スレッドへ運び**、
             * `planSaveBack` を掛け、`persistEntry` を**1 件ずつ**呼んでいた。
             * 読んでから書くまでの間に別のタブ / 窓が書くと**それを消し**、
             * `checkpoint` を渡していないので **amend** = **履歴にも残らない**
             * ── 改名 / 並べ替えで塞いだ穴と**まったく同じ形**である(#178)。
             * 🔑 **本文に触る仕事ごと worker へ渡せば、衝突しうる状態が消える**
             *   (検出ではなく消滅 ── 断りもやり直しも要らない)。
             * 🔑 ついでに **#212** も消える ── 全ノートの走査が主スレッドから出るので、
             *   user が字を打っている最中に飛び込まなくなった
             *   (⚠ **速くなったとは言わない**。動いたのは**場所**である)。
             */
            const r = await store.replaceAssetRefs({
              targetLid: ev.targetLid,
              newKey: ev.newKey,
              newHash: ev.newHash,
              newBytes: ev.newBytes,
              newName: ev.newName,
              newMime: ev.newMime,
              savedAt: ev.savedAt,
            });
            if (disposed) return;
            if (r.problem !== null) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error:
                  r.problem === 'missing-entry'
                    ? 'Office の保存を書き戻せません(ノートが見つかりません)'
                    : 'Office の保存を書き戻せません(添付の実体が分かりません)',
              });
              return;
            }
            // ⚠ 中身が同じ = 版を積まない。**異常ではない**ので黙って終える
            //    (「取り込みました」は呼び側 `office-save-back.ts` が出す)
            if (r.unchanged) return;

            dispatcher.batch(() => {
              for (const w of r.wrote) {
                stamp(w.lid, w.stamps);
                // ⚠ 開いている本文なら**その場で差し替える**(次に開き直すまで
                //    古い情報が出る、を作らない)
                dispatcher.dispatch({ type: 'ENTRY_BODY_REFRESHED', lid: w.lid, body: w.body });
              }
            });
            // 🔴 **おかしなことだけ言う。** 「取り込みました」は呼び側が出す
            //    (この層は `showStatus` を持たない ── 出せるのは `state.error` だけ)。
            // ⚠ 書き換え漏れは**件数を出す**(黙ると切れた参照が静かに残る)
            const bad: string[] = [];
            if (r.wrote.length === 0) bad.push('ノートを 1 件も更新できませんでした');
            if (r.stale.length > 0) bad.push(`旧い参照が残りました: ${r.stale.length} 件`);
            if (r.overBudget) bad.push('版の保管上限を超えています');
            if (bad.length > 0)
              dispatcher.dispatch({ type: 'OP_FAILED', error: `Office の保存: ${bad.join(' / ')}` });
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `Office の保存を書き戻せませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      /**
       * 🔴 **録ったものを集める**(#683 段①)。
       *
       * 🔑 **新しい worker op は要らない** ── `REQUEST_LAUNCHER_TILES` と同じ形で、
       *   **添付だけ**の本文を `getBodies` の**1 往復**で読む。
       *   ⚠ `getBody` を件数ぶん呼ぶと、その回数だけ単一 queue の store が塞がる。
       * ⚠ 判定(音か動画か)は `features/capture/capture-item.ts` が持つ ──
       *   この層に条件を書くと、拡張子で代用する誤りが**test の届かない所**へ入る。
       */
      case 'REQUEST_CAPTURE_ITEMS':
        enqueue(async () => {
          if (disposed) return;
          try {
            const titles = new Map(ev.entries.map((e) => [e.lid, e.title]));
            const rows = await store.getBodies(ev.entries.map((e) => e.lid));
            if (disposed) return;
            const sources: CaptureSource[] = [];
            for (const row of rows) {
              const title = titles.get(row.lid);
              if (title !== undefined) sources.push({ lid: row.lid, title, body: row.body });
            }
            dispatcher.dispatch({
              type: 'SET_CAPTURE_ITEMS',
              items: captureItemsFrom(sources),
            });
          } catch {
            /**
             * ⚠ **帯を出さず、面の中で言う**(連絡先と同じ)── 集め直しは
             *   タブを開くたびに走るので、赤い帯を出すと**開くたびに出る**。
             *   「まだ」と「駄目だった」の区別は面が `captureScanFailed` で出す。
             */
            if (!disposed) dispatcher.dispatch({ type: 'CAPTURE_SCAN_FAILED' });
          }
        });
        break;
      /**
       * 🔴 **グループの並び順を書く**(#857 段③)。
       *
       * ⚠ **N 件を 1 つの仕事**として回す(`REQUEST_TILE_ORDER` と同じ作法)──
       *   N 個の event に割ると、途中の失敗がどこまで効いたか読めなくなる。
       * ⚠ **全か無かではない**(worker の 1 tx が要る ── そこまではやらない)。
       *   途中で衝突したら**そこで打ち切って理由を言う**(黙って半端にしない)。
       * ⚠ ノートがまだ無い群は**作る** ── 本文は目印と同じ雛形に番号だけ書いたもの。
       */
      case 'REQUEST_APP_GROUP_ORDER':
        enqueue(async () => {
          if (disposed) return;
          try {
            // 🔑 読みは 1 往復にまとめる(#1087)。書込は 1 件ずつ・各々 `expectHash` で守る
            const bodyRows = await store.getBodies(ev.rows.map((r) => r.lid));
            if (disposed) return;
            const bodyOf = new Map(bodyRows.map((r) => [r.lid, r.body]));
            for (const row of ev.rows) {
              if (disposed) return;
              const body = bodyOf.get(row.lid) ?? null;
              // ⚠ 消えていたら**その 1 件を飛ばす**(残りは進める ── 全部やめない)
              if (body === null) continue;
              const next = writeAppGroupOrder(body, row.order);
              if (next === body) continue;
              const ext = extractMeta(row.archetype, next);
              const stamps = await store.persistEntry(
                {
                  lid: row.lid,
                  title: row.title,
                  archetype: row.archetype,
                  body: next,
                  entryOrder: row.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                },
                { keepMeta: true, expectHash: contentHash64Hex(body) },
              );
              if (disposed) return;
              if (stamps.conflict === true) {
                dispatcher.dispatch({
                  type: 'OP_FAILED',
                  error:
                    '別のタブまたはウィンドウがグループのノートを書き換えたため、並べ替えを最後まで保存できませんでした(もう一度押してください)',
                });
                return;
              }
              stamp(row.lid, stamps);
            }
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `グループの並べ替えを保存できませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      /**
       * 🔴 **グループ用ノートの目印を書く**(#857 段②)。
       *
       * ⚠ **disk から読んで書き戻す** ── state の本文を使わない(このノートは
       *   開いていないことのほうが多く、開いていても古いことがある)。
       * ⚠ **原文 splice** で書き換える(全文を組み直すと、説明文も他の key も
       *   byte 単位で変わる ── この repo の規律)。
       * 🔴 **読んでから書くまでの間に別の窓が書いていたら、1 バイトも書かない**
       *   (`expectHash`)── 消した版は履歴にも入らないため。
       */
      case 'REQUEST_APP_GROUP_ICON_WRITE':
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: 'グループのアイコンを変えられません(ノートが見つかりません)',
              });
              return;
            }
            const next = writeAppGroupIcon(body, ev.icon);
            // ⚠ 変わらないなら書かない(同じ目印をもう一度選んだとき)
            if (next === body) return;
            const ext = extractMeta(ev.archetype, next);
            const stamps = await store.persistEntry(
              {
                lid: ev.lid,
                title: ev.title,
                archetype: ev.archetype,
                body: next,
                entryOrder: ev.entryOrder,
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              },
              { keepMeta: true, expectHash: contentHash64Hex(body) },
            );
            if (disposed) return;
            if (stamps.conflict === true) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error:
                  '別のタブまたはウィンドウがこのノートを書き換えたため、アイコンを保存できませんでした(もう一度押してください)',
              });
              return;
            }
            stamp(ev.lid, stamps);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `グループのアイコンを保存できませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      /**
       * 🔴 **グループ用ノートを読む**(#857 段②③ ── 目印と並び順)。
       *
       * ⚠ **タイルの読み筋に相乗りさせていない** ── `tileFrom` は archetype を
       *   見ないので、同じ経路へ混ぜた瞬間に「グループを表すノート」と
       *   「そのグループに入っているタイル」が同じ土俵に乗る。
       * 🔑 読むのは **`appgroup` の本文だけ**(どれを読むかは event が持って来る ──
       *   この層は実行時に state を見ない、という file 冒頭の宣言どおり)。
       * 🔑 **1 往復で読む**(`getBody` を件数ぶん呼ぶと、その回数だけ store が塞がる)。
       */
      case 'REQUEST_APP_GROUP_NOTES':
        enqueue(async () => {
          if (disposed) return;
          try {
            // ⚠ 0 件でも**撃つ** ── 最後のグループ用ノートを消したときに
            //    画面から目印が消えないと、「消したのに残る」になる
            const titles = new Map(ev.entries.map((e) => [e.lid, e.title]));
            const rows = ev.entries.length === 0 ? [] : await store.getBodies(ev.entries.map((e) => e.lid));
            if (disposed) return;
            const notes: { title: string; body: string }[] = [];
            // ⚠ **event の並び**で組む(先勝ちの「最初」を、画面の並びと一致させる)
            for (const e of ev.entries) {
              const row = rows.find((r) => r.lid === e.lid);
              const title = titles.get(e.lid);
              if (row !== undefined && title !== undefined) notes.push({ title, body: row.body });
            }
            /**
             * 🔑 **目印も番号も、この 1 回の読みから作る**(#857 段③)── 同じ本文を
             *   2 度読まない(読む口が 2 つに割れると、片方だけ古くなる ── §7)。
             */
            dispatcher.dispatch({
              type: 'APP_GROUP_NOTES_LOADED',
              icons: appGroupIconsOf(notes),
              orders: appGroupOrdersOf(notes),
              // 🔴 **発行したときの世代をそのまま返す**(#857 段③)── 画面が
              //    その後に動いていたら、この答えは**古い本文**なので当ててはいけない。
              //    判定は reducer 側(この層は state を見ない、という file 冒頭の宣言)。
              gen: ev.gen,
            });
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `グループの設定の読込に失敗しました: ${errorText(e)}`,
              });
          }
        });
        break;
      case 'REQUEST_LAUNCHER_TILES':
        enqueue(async () => {
          if (disposed) return;
          try {
            // ⚠ **attachment だけ**を読む ── 全 entry の body を読むと、
            // ランチャーを開くたびに全文を舐めることになる。
            // 🔑 **どれを読むかは event が持って来る**(review L-6)── この層は
            // 実行時に state を見ない、という file 冒頭の宣言に合わせた。
            // 🔑 **1 往復で読む**(review L-7)── `getBody` を添付の件数ぶん
            // 呼ぶと、その回数だけ単一 queue の store が塞がる
            const titles = new Map(ev.entries.map((e) => [e.lid, e.title]));
            const rows = await store.getBodies(ev.entries.map((e) => e.lid));
            if (disposed) return;
            const sources: TileSource[] = [];
            for (const row of rows) {
              const title = titles.get(row.lid);
              if (title !== undefined) sources.push({ lid: row.lid, title, body: row.body });
            }
            dispatchTiles(sources);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `ランチャーの読込に失敗しました: ${errorText(e)}`,
              });
          }
        });
        break;
      /**
       * 🔴 **選んだ全部にタグを追加 / 外す**(#402 ①)。
       *
       * ⚠ **書換の規則は 1 本**(`applyBodyRewrite` の `kind: 'tag'`)── ここで
       *   frontmatter を組み直さない(§7)。ここが持つのは**繰り返しと数え上げ**だけ。
       * ⚠ **1 件ずつ `expectHash` で守る**(#178 と同じ)── 読んでから書くまでに
       *   別の窓が書いていたら、その 1 件だけ飛ばして数に出す。**当て直さない**
       *   (行番号ではなくタグなので当て直しても壊れないが、user が押した後に
       *   本文が変わったなら、黙って上書きするより言うほうが正しい)。
       * ⚠ **1 通だけ言う** ── 12 件のうち 3 件が既に付いていただけで赤い帯が
       *   3 回出るのは、押した人から見て「失敗した」にしか見えない。
       */
      case 'REQUEST_BULK_TAG':
        enqueue(async () => {
          if (disposed) return;
          /**
           * 🔴 **タグごとに数える**(#637。着地前の動線レビューで判明)。
           *
           * ⚠ 直す前は 1 タグ 1 頼みだったので、`#請求 #未払` を 12 件へ足すと
           *   知らせが 2 通出て、**後の 1 通が前を塗り潰して**いた ── 画面に残るのは
           *   「0 件に付けました / 12 件は既に付いていました」(= 未払の話)で、
           *   **請求が 12 件に付いた事実が消えていた**。⚠ しかもフォルダの帯には
           *   タグの札が出ないので、user が結果を確かめる手立てはこの 1 行しか無い。
           * 🔑 だから**名前ごとに数えて、1 通で全部言う**。
           */
          const wroteBy = new Map<string, number>();
          /** 🔴 タグごとに、今回**書いた**ノート(依頼 109 A「元に戻す」で外す相手。もとから付いていた分は入らない)。 */
          const wroteLids = new Map<string, string[]>();
          const skippedBy = new Map<string, number>();
          /** 🔴 **上限で入らなかった数**(#640)── `skippedBy` と混ぜると嘘になる。 */
          const limitBy = new Map<string, number>();
          const bump = (m: Map<string, number>, tag: string): void => {
            m.set(tag, (m.get(tag) ?? 0) + 1);
          };
          /**
           * 🔴 **書けなかった理由は 3 つに分けて数える**(#1087)。⚠ 直す前は 1 つの数に畳み、
           *   固定の字「別のタブが書き換えた可能性」を出していた ── 空き不足で落ちたときも
           *   別のタブのせいに見えた。
           */
          let unread = 0; // 本文を読めなかった
          /**
           * 🔴 **このノートには書けない**(#1087)。前書きが読めない(閉じの `---` が無い / 大きすぎる)と、
           *   書くと既存のタグが消える。字下げした入れ子の中のタグは、読めても書く行が無い。
           *   ⚠ どちらも本文は 1 バイトも動かさない ── 「付けました」「付いていました」に混ぜない。
           */
          let fmUnreadable = 0;
          let fmUnwritable = 0;
          let conflicted = 0; // 読んでから書くまでに別のタブ・ウィンドウが書いた
          let threw = 0; // 書込が例外で落ちた(空き不足など)
          let firstThrown: string | null = null;
          /**
           * 🔴 **本文にも同じタグが書いてあると、外しても外れない**
           *   (2026-08-29 の動線レビューで確定)。
           *
           * ⚠ 外す口が触るのは **frontmatter だけ**なので、本文の行に
           *   `#買い物` と書いてあるノートは、外した後も**そのタグを持ったまま**である
           *   (索引は文書タグと本文中タグを合わせて当てる)。
           * ⚠ それを黙っていると「外したのに、まだそのタグで集まる」に見える ──
           *   user は**壊れている**と読む。🔑 だから**数えて言う**。
           */
          let stillInBody = 0;
          // 🔑 読みは 1 往復にまとめる(#1087)。書込は 1 件ずつ・各々 `expectHash` で守る。
          //    ⚠ 読めなかったときは、従来の「1 件ごとの読みが失敗」と同じく全件「読めなかった」に数える
          let bodyOf = new Map<string, string>();
          try {
            const bodyRows = await store.getBodies(ev.targets.map((t) => t.lid));
            bodyOf = new Map(bodyRows.map((r) => [r.lid, r.body]));
          } catch {
            /* 空のまま ── 下で 1 件ずつ「読めなかった」に数える */
          }
          if (disposed) return;
          /**
           * 🔴 **名前の変更では、本文の行にしか書いていないノートを相手から外す**(#1163 依頼 314。Gemini の裁定 A)。
           * ⚠ 直す前は「外す」が空振り(付いていませんでした)で、「付ける」だけが効いて、旧い名前と新しい名前の
           *   両方が付いた。本文は user が書いた文章なので、機械が書き換えない ── 外した件数を言う。
           */
          let bodyOnly = 0;
          const isFirstRename = ev.renameFirst === true && ev.mode === 'remove' && ev.tags.length === 1;
          const isSecondRename = ev.afterPrevious === true && ev.mode === 'add';
          if (isFirstRename) renameBodyOnly = new Set<string>();
          for (const t of ev.targets) {
            if (disposed) return;
            if (isSecondRename && renameBodyOnly.has(t.lid)) continue;
            try {
              const body = bodyOf.get(t.lid) ?? null;
              if (body === null) {
                unread++;
                continue;
              }
              if (isFirstRename) {
                const view = collectEntryTags(body);
                const tag0 = ev.tags[0]!;
                if (!view.doc.some((x) => sameTag(x, tag0)) && view.inBody.some((x) => sameTag(x, tag0))) {
                  renameBodyOnly.add(t.lid);
                  bodyOnly++;
                  continue;
                }
              }
              /**
               * ⚠ **1 件につき 1 往復**(#637)── 並びを順に当ててから、まとめて
               *   1 回書く。1 タグ 1 往復にすると、2 つ目が 1 つ目の `expectHash` を
               *   追い越しうるうえ、書込の回数がタグの数だけ増える。
               * ⚠ **`null` は失敗ではない** ── 「既に付いている / 元から無い」も
               *   ここへ来る。名前ごとに数だけ分けて、赤い帯にしない。
               */
              /**
               * 🔴 **「既に付いている」と「上限で付かない」を言い分ける**(#640)。
               * ⚠ 直す前は 1 タグずつ `applyBodyRewrite` を呼び、**同じ `null`** を
               *   数えていたので、上限で入らなかったノートにも
               *   「**既に付いていました**」という**事実と違う字**が出ていた。
               */
              const applied = applyTagsToBody(body, ev.tags, ev.mode);
              if (applied.refused === 'unreadable') {
                fmUnreadable++;
                continue;
              }
              if (applied.refused === 'unwritable') {
                fmUnwritable++;
                continue;
              }
              /**
               * 🔴 **数えるのは書けた後**(#1087、本文の書換の見直し)。直す前は書く前に数えていたので、
               *   別のタブと重なって書けなかったノートも「N 件に付けました」に入っていた
               *   (同じ知らせに「3 件は書けませんでした」も出るので、合計が合わなかった)。
               */
              const tally = (): void => {
                for (const [tag, why] of applied.outcomes) {
                  if (why === 'wrote') {
                    bump(wroteBy, tag);
                    const l = wroteLids.get(tag);
                    if (l) l.push(t.lid);
                    else wroteLids.set(tag, [t.lid]);
                  }
                  else if (why === 'limit') bump(limitBy, tag);
                  else bump(skippedBy, tag);
                }
              };
              if (applied.body === null) {
                tally(); // 書かない回(既に付いていた / 上限)はそのまま数える
                continue;
              }
              const newBody = applied.body;
              const ext = extractMeta(t.archetype, newBody);
              const stamps = await store.persistEntry(
                {
                  lid: t.lid,
                  title: t.title,
                  archetype: t.archetype,
                  body: newBody,
                  entryOrder: t.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                },
                { keepMeta: true, expectHash: contentHash64Hex(body) },
              );
              if (stamps.conflict === true) {
                conflicted++;
                continue;
              }
              tally();
              // ⚠ 外した**後の本文**にまだ残っているか(= 本文の行に書いてある)── これも書けた分だけ数える
              if (ev.mode === 'remove') {
                const inBody = collectEntryTags(newBody).inBody;
                if (ev.tags.some((tag) => inBody.some((t2) => sameTag(t2, tag)))) stillInBody++;
              }
              stamp(t.lid, stamps);
              if (!disposed)
                dispatcher.dispatch({
                  type: 'BODY_REWRITTEN',
                  lid: t.lid,
                  body: newBody,
                  rewrite: { kind: 'tag', tags: ev.tags, mode: ev.mode },
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                });
            } catch (e) {
              threw++;
              firstThrown ??= errorText(e);
            }
          }
          if (disposed) return;
          /**
           * ⚠ **何が起きたかを全部言う** ── 「12 件に付けました」だけだと、
           *   3 件が既に付いていたことも 1 件が失敗したことも消える。
           */
          const verb = ev.mode === 'add' ? '付けました' : '外しました';
          // ⚠ 助詞も動詞と対で変える(#1087)──「1 件に外しました」は日本語として誤り
          const particle = ev.mode === 'add' ? 'に' : 'から';
          const already = ev.mode === 'add' ? '既に付いていました' : '付いていませんでした';
          /**
           * 🔑 **1 つのときは、これまでと 1 文字も変えない**(#637)── 既存の pin
           *   (`bulk-tag-wiring.test.ts` / `smart-folder.test.ts`)が留めている字である。
           * 🔑 **2 つ以上のときだけ名前を出す** ── 名前が無いと、どちらのタグの話か
           *   読めない(「0 件に付けました」が、付いた側の話に見えてしまう)。
           */
          const one = ev.tags.length === 1;
          // ⚠ タグ名は「」で囲む ── メッセージへ積むとき `sanitizeMessageText` が「」の中身を潰すので、
          //   素のままだと**タグ名が積まれた記録に残る**(着地後レビュー ⚠4)
          const label = (tag: string): string => (one ? '' : `「${tag}」:`);
          const parts: string[] = [];
          // ⚠ **打った順に並べる**(数の多い順に並べ替えない ── 打った字と読み合わせる)
          for (const tag of ev.tags) {
            const w = wroteBy.get(tag) ?? 0;
            const k = skippedBy.get(tag) ?? 0;
            // ⚠ 1 つのときは 0 件でも言う(押した手応えを消さない)
            if (w > 0 || one) parts.push(`${label(tag)}${w} 件${particle}${verb}`);
            if (k > 0) parts.push(`${label(tag)}${k} 件は${already}`);
            /**
             * 🔴 **上限は別の字で言う**(#640)── 「既に付いていました」に混ぜると、
             *   **付いていないのに付いていると言う**ことになる。
             * ⚠ 何をすれば入るかまで言う(手詰まりにしない)。
             */
            const lim = limitBy.get(tag) ?? 0;
            if (lim > 0)
              parts.push(
                `${label(tag)}${lim} 件はタグが ${String(MAX_TAGS)} 個に達していて付きませんでした(1 つ外してから追加してください)`,
              );
          }
          // ⚠ 理由ごとに言う(#1087)── 例外の側は最初の 1 件の理由を添える(空き不足を別のタブのせいにしない)
          if (unread > 0) parts.push(`${unread} 件は書けませんでした(本文を読めませんでした)`);
          if (fmUnreadable > 0)
            parts.push(`前書きが読めないノート ${fmUnreadable} 件には${ev.mode === 'add' ? '付けません' : '外しません'}でした`);
          if (fmUnwritable > 0)
            parts.push(
              `${fmUnwritable} 件は字下げした行のタグなので、ここからは${ev.mode === 'add' ? '付けられません' : '外せません'}でした`,
            );
          if (conflicted > 0)
            parts.push(`${conflicted} 件は書けませんでした(別のタブまたはウィンドウが書き換えたためです)`);
          if (threw > 0) parts.push(`${threw} 件は書けませんでした(${firstThrown ?? '理由は分かりません'})`);
          /**
           * 🔴 **外しきれていないことを言う**(2026-08-29)。⚠ 黙ると
           *   「外したのに、まだそのタグで集まる」= 壊れて見える。
           */
          if (stillInBody > 0)
            parts.push(`${stillInBody} 件は本文の中にも書いてあるので、まだそのタグが付いています`);
          if (bodyOnly > 0)
            parts.push(`${bodyOnly} 件は本文の中にだけ書いてあるので、名前を変えませんでした(本文は書き換えません)`);
          // 🔴 名前の変更の 2 回目は、1 回目(外す)の知らせに続けて言う ── 上書きすると外せなかった件数が消える(#1087)
          const previous = ev.afterPrevious === true ? dispatcher.getState().notice : null;
          const said = parts.join(' / ');
          /**
           * 🔴 **付けた直後に「元に戻す」を出す**(台帳 #1852 G1 / 依頼 109 A)。⚠ まとめて付ける操作は履歴に版を残さないので、
           *   間違えても履歴から戻せなかった。逆の「外す」で戻そうとすると、もとから付いていたノートからも外れる ──
           *   だから**今回書いたノートだけ**を覚えておき、押すとそこから外す。付ける回(1 回目の名前変更の「外す」は除く)だけ。
           */
          const undoGroups: TagUndoGroup[] = [];
          if (ev.mode === 'add' && ev.afterPrevious !== true) {
            for (const tag of ev.tags) {
              const lids = wroteLids.get(tag) ?? [];
              if (lids.length === 0) continue;
              const key = lids.join('\u0000');
              const g = undoGroups.find((x) => x.lids.join('\u0000') === key);
              if (g) (g.tags as string[]).push(tag);
              else undoGroups.push({ tags: [tag], lids });
            }
          }
          dispatcher.dispatch({
            type: 'OP_NOTICE',
            message: previous ? `${previous} / ${said}` : said,
            ...(undoGroups.length > 0 ? { tagUndo: { groups: undoGroups } } : {}),
          });
          /**
           * 🔴 **上限で入らなかった名前を欄へ戻す**(#640 案 A)── 知らせの字だけでは
           *   打ち直しになる。⚠ 「既に付いていた」は戻さない(入っている)。
           * ⚠ 1 件でも入らなかった名前は戻す ── 12 件のうち 1 件だけ上限だった名前も、
           *   その 1 件に付けるにはもう一度押すことになるからである。
           */
          if (ev.field !== undefined) {
            const left = ev.tags.filter((tag) => (limitBy.get(tag) ?? 0) > 0);
            if (left.length > 0)
              dispatcher.dispatch({ type: 'TAGS_REFUSED', field: ev.field, tags: left });
          }
        });
        break;
      /**
       * 🔴 **タグの名前を変えたとき、スマートフォルダの条件も変える**(#1087)。
       * ⚠ 規則は `withSmartTagRenamed` 1 本、書くのは `writeSmartSpec`(条件を書く既存の口)。
       * ⚠ 前書きが読めないものは書かない(タグ付けと同じ門)。1 件ずつ `expectHash` で守る。
       * 🔑 知らせは**前の知らせ(外す・付ける)に続けて**言う ── 上書きすると外せなかった件数が消える。
       */
      /**
       * 🔴 **言及をリンクに変える**(#1966 4-1)。⚠ 走査も書込も worker の 1 tx(読んでから書くまでの隙間を作らない)。
       * ⚠ 書込の列(`enqueue`)に並べる ── 並んでいる保存を追い越して、保存前の本文を包まない。
       * 終わったら、開いている本文を差し替え、参照元と言及を引き直す(包んだノートが参照元へ移る)。
       */
      case 'REQUEST_LINK_MENTIONS': {
        if (store.linkMentions === undefined) {
          dispatcher.dispatch({ type: 'OP_FAILED', error: 'このバージョンではリンクにできません(再読み込みすると使えます)' });
          break;
        }
        enqueue(async () => {
          if (disposed) return;
          try {
            const r = await store.linkMentions?.(ev.lid, ev.sourceLid);
            if (disposed || r === undefined) return;
            if (r.wrote !== null) {
              const w = r.wrote;
              dispatcher.batch(() => {
                stamp(w.lid, w.stamps);
                dispatcher.dispatch({ type: 'ENTRY_BODY_REFRESHED', lid: w.lid, body: w.body });
              });
            }
            const title = dispatcher.getState().entryMetas.get(ev.sourceLid)?.title ?? '';
            dispatcher.dispatch(
              r.links > 0
                ? { type: 'OP_NOTICE', message: `「${title}」の ${r.links} か所をリンクにしました(履歴から元に戻せます)` }
                : { type: 'OP_NOTICE', message: `「${title}」には、リンクにできる言及がもうありません` },
            );
          } catch (e) {
            if (!disposed) dispatcher.dispatch({ type: 'OP_FAILED', error: `リンクにできませんでした: ${errorText(e)}` });
          }
          if (!disposed && dispatcher.getState().selectedLid === ev.lid)
            requestBacklinks(ev.lid);
        });
        break;
      }
      /**
       * 🔴 **前の日の未完了を引き継ぐ**(#1966 4-4)。⚠ 2 冊の走査と書込は worker の 1 tx。書込の列(`enqueue`)に並べる
       *   (並んでいる保存を追い越して、保存前の本文から写さない)。終わったら開いている本文を差し替え、知らせる。
       */
      case 'REQUEST_CARRY_OVER_TASKS': {
        if (store.carryOverTasks === undefined) {
          dispatcher.dispatch({ type: 'OP_FAILED', error: 'このバージョンでは引き継げません(再読み込みすると使えます)' });
          break;
        }
        enqueue(async () => {
          if (disposed) return;
          try {
            const r = await store.carryOverTasks?.(ev.lid, ev.sourceLid);
            if (disposed || r === undefined) return;
            dispatcher.batch(() => {
              for (const w of r.wrote) {
                stamp(w.lid, w.stamps);
                dispatcher.dispatch({ type: 'ENTRY_BODY_REFRESHED', lid: w.lid, body: w.body });
              }
            });
            const from = dispatcher.getState().entryMetas.get(ev.sourceLid)?.title ?? '';
            dispatcher.dispatch(
              r.moved > 0
                ? { type: 'OP_NOTICE', message: `${from} の未完了 ${r.moved} 件を引き継ぎました(履歴から元に戻せます)` }
                : { type: 'OP_NOTICE', message: `${from} に引き継ぐ未完了はありません` },
            );
          } catch (e) {
            if (!disposed) dispatcher.dispatch({ type: 'OP_FAILED', error: `引き継げませんでした: ${errorText(e)}` });
          }
        });
        break;
      }
      case 'REQUEST_SMART_TAG_RENAME':
        enqueue(async () => {
          if (disposed) return;
          let changed = 0;
          let failed = 0;
          /** 🔴 外しただけ(`to === null`)のとき、そのタグを条件にしたスマートフォルダの数(#1163 依頼 321)。 */
          let using = 0;
          try {
            const rows = await store.getBodies(ev.targets.map((t) => t.lid));
            const bodyOf = new Map(rows.map((r) => [r.lid, r.body]));
            for (const t of ev.targets) {
              if (disposed) return;
              try {
                const body = bodyOf.get(t.lid);
                // ⚠ 前書きが読めないものは条件が空で返る(`withSmartTagRenamed` が `null`)ので、ここで門を足さなくても書かない
                if (body === undefined) continue;
                if (ev.to === null) {
                  // 外しただけ ── 条件は書き換えない。数えて、あとで言う
                  if (readSmartSpec(body).tags.some((x) => sameTag(x, ev.from))) using++;
                  continue;
                }
                const spec = withSmartTagRenamed(readSmartSpec(body), ev.from, ev.to);
                if (spec === null) continue;
                const newBody = writeSmartSpec(body, spec);
                if (newBody === body) continue;
                const ext = extractMeta(t.archetype, newBody);
                const stamps = await store.persistEntry(
                  {
                    lid: t.lid,
                    title: t.title,
                    archetype: t.archetype,
                    body: newBody,
                    entryOrder: t.entryOrder,
                    status: ext.status,
                    date: ext.date,
                    archived: ext.archived,
                  },
                  { keepMeta: true, expectHash: contentHash64Hex(body) },
                );
                if (stamps.conflict === true) {
                  failed++;
                  continue;
                }
                stamp(t.lid, stamps);
                changed++;
                if (!disposed) dispatcher.dispatch({ type: 'SMART_RESCAN', lid: t.lid });
              } catch {
                failed++;
              }
            }
          } catch {
            failed++;
          }
          if (disposed) return;
          const said: string[] = [];
          if (using > 0)
            said.push(`このタグを条件にしたスマートフォルダが ${using} 件あります(条件はそのままです。タグを付け直すと、また集まります)`);
          if (changed > 0) said.push(`スマートフォルダ ${changed} 件の条件も変えました`);
          if (failed > 0) said.push(`スマートフォルダ ${failed} 件の条件は書き換えられませんでした`);
          if (said.length === 0) return;
          const previous = dispatcher.getState().notice;
          const text = said.join(' / ');
          dispatcher.dispatch({ type: 'OP_NOTICE', message: previous ? `${previous} / ${text}` : text });
        });
        break;
      case 'REQUEST_REVISION_LIST':
        enqueue(async () => {
          if (disposed) return;
          try {
            /**
             * 🔴 **一覧と増減を一緒に引く**(#398 段①)。
             *
             * ⚠ **本文は 1 バイトも越えない** ── 増減は worker の中で数えて
             *   数字だけ返る(`revisionDiffStats`)。
             * ⚠ **数が引けなくても一覧は出す** ── 増減は手がかりであって、
             *   無いなら無いで履歴は開けなければならない(片方の失敗で
             *   もう片方まで殺さない)。
             */
            const [rows, stats] = await Promise.all([
              store.listRevisionMetas(ev.lid),
              store.revisionDiffStats(ev.lid).catch(() => []),
            ]);
            if (disposed) return;
            const statOf = new Map(stats.map((x) => [x.id, x]));
            dispatcher.dispatch({
              type: 'REVISION_LIST_LOADED',
              lid: ev.lid,
              items: rows.map((r) => ({
                id: r.id,
                revOrder: r.rev_order,
                createdAt: r.created_at,
                title: r.title,
                // ⚠ 引けなかった版は `null`(0 と潰さない ── 意味が違う)
                added: statOf.get(r.id)?.added ?? null,
                removed: statOf.get(r.id)?.removed ?? null,
              })),
            });
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `履歴の取得に失敗しました: ${errorText(e)}`,
              });
          }
        });
        break;
      /**
       * 🔴 **戻す前に中身を見る**(#398 段②)。⚠ **読むだけ**(1 バイトも書かない)。
       *
       * 🔑 **`enqueue` に載せる** ── 書込と**同じ 1 本の chain** なので、
       *   履歴を開く直前の保存を追い越さない(CLAUDE.md §7、2026-08-17 の実測
       *   「読みは書込の chain の外に居て、11/12 で古い本文を掴んだ」)。
       *   ⚠ **2 本目の待ち口を作らない** ── ここに独自の `settled()` を足すと、
       *   待つ規則が 2 か所になる。
       */
      case 'REQUEST_REVISION_BODY':
        enqueue(async () => {
          if (disposed) return;
          /**
           * 🔴 **くらべる相手として読むとき**(#1231 段①)は、**同じ読み口**で読んで結果だけ別の action に載せる
           *   (新しい読み方を作らない)。⚠ 読めなかったときは赤い帯ではなく**その場の字**で言う
           *   (`REVISION_COMPARE_LOADED` の `text: null`)── 相手を選び直せば済むので。
           */
          const against = ev.forCompareOf === undefined ? null : `rev:${ev.revId}`;
          const compareDone = (text: string | null): void =>
            dispatcher.dispatch({
              type: 'REVISION_COMPARE_LOADED',
              lid: ev.lid,
              previewRevId: ev.forCompareOf!,
              against: against!,
              text,
            });
          try {
            const rev = await store.getRevision(ev.revId);
            if (disposed) return;
            if (rev === null) {
              if (against !== null) {
                compareDone(null);
                return;
              }
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: 'その版の本文を読めませんでした(1 つのノートの版は 100 件までで、超えると古い版から消えます)',
              });
              return;
            }
            if (against !== null) {
              compareDone(rev.body);
              return;
            }
            dispatcher.dispatch({
              type: 'REVISION_PREVIEW_LOADED',
              lid: ev.lid,
              revId: ev.revId,
              body: rev.body,
            });
          } catch (e) {
            if (disposed) return;
            if (against !== null) {
              compareDone(null);
              return;
            }
            dispatcher.dispatch({
              type: 'OP_FAILED',
              error: `版を読み出せませんでした: ${errorText(e)}`,
            });
          }
        });
        break;
      case 'REQUEST_RESTORE':
        // 前進変異(P5 設計 §1): 現状を先に積んでから revision 内容で上書き。
        // rewind ではないので「復元の取り消し」も履歴から戻れる
        enqueue(async () => {
          if (disposed) return;
          try {
            const rev = await store.getRevision(ev.revId);
            if (disposed) return;
            if (!rev) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: '戻す版が履歴に見つかりません(1 つのノートの版は 100 件までで、超えると古い版から消えます)',
              });
              return;
            }
            // 復元先の存在確認(消えた entry を復活させない ── review P5b F2 と対)
            const current = await store.getBody(ev.lid);
            if (disposed) return;
            if (current === null) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: 'このノートが見つからないので、版に戻せません(ゴミ箱へ移した場合は、先にゴミ箱から戻してください)',
              });
              return;
            }
            // title も revision の値へ戻す(無ければ現 title 維持)。archetype は
            // 現在値が正(PKC3 に flavor 変更 UI は無い ── PKC2 の archetype
            // mismatch guard をフレーバー不変で単純化)
            const title = rev.title ?? ev.title;
            const ext = extractMeta(ev.archetype, rev.body);
            // 戻す前の本文が積まれる版を見つけるため、書く前の「いちばん新しい版」を控える
            const newestRev = async (): Promise<string | undefined> => {
              try {
                const rows = await store.listRevisionMetas(ev.lid);
                let best: { id: string; rev_order: number } | undefined;
                for (const r of rows) if (best === undefined || r.rev_order > best.rev_order) best = r;
                return best?.id;
              } catch {
                return undefined;
              }
            };
            const newestBefore = await newestRev();
            // 前進変異(P5 設計 §1): checkpoint で「現在の disk body」が履歴に
            // 積まれてから revision 内容が書かれる ── 復元の取り消しも履歴から戻れる
            const stamps = await store.persistEntry(
              {
                lid: ev.lid,
                title,
                archetype: ev.archetype,
                body: rev.body,
                entryOrder: ev.entryOrder,
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              },
              { checkpoint: true },
            );
            /**
             * 🔴 **「元に戻す」の行き先**(依頼 68-1)── 書く前と後で「いちばん新しい版」が変わっていれば、
             * 増えた 1 件が戻す前の本文。⚠ 変わっていない(本文が同じで積まれなかった)なら渡さない
             * ── 古い別の版へ「戻す」口を出さない。
             */
            const newestAfter = await newestRev();
            let undoRevId = newestAfter !== undefined && newestAfter !== newestBefore ? newestAfter : undefined;
            /**
             * 🔴 **積まれなかったのは「既に同じ本文が一番上に在った」からかもしれない**
             * (ゴミ箱から戻した直後 ── worker は最新の版と同じ内容なら積まない)。
             * そのとき一番上の版の本文が戻す前の本文と同じなら、それが「元に戻す」の行き先。
             * ⚠ 違う本文なら渡さない(古い別の版へ戻す口を出さない)。
             */
            if (undoRevId === undefined && newestAfter !== undefined) {
              try {
                const top = await store.getRevision(newestAfter);
                if (top !== null && top.body === current) undoRevId = newestAfter;
              } catch {
                // 読めなければ口を出さない(従来どおり)
              }
            }
            /**
             * 🔴 **題名だけが変わった復元**(台帳 #1852 G1 / 依頼 229 B)。本文が同じだと版は積まれない(または積まれた版が
             * 別の題名を指す)── 「元に戻す」は戻す前の題名を持たせ、題名だけを戻す。⚠ 版が積まれた回(本文も変わった)は従来どおり。
             */
            const titleOnly = title !== ev.title && rev.body === current;
            if (titleOnly) undoRevId = undefined;
            if (!disposed)
              dispatcher.dispatch({
                type: 'ENTRY_RESTORED',
                mode: 'revision',
                ...(undoRevId === undefined ? {} : { undoRevId }),
                ...(titleOnly ? { undoTitle: ev.title } : {}),
                ...(ev.fromUndo === true ? { fromUndo: true as const } : {}),
                meta: {
                  lid: ev.lid,
                  title,
                  archetype: ev.archetype,
                  createdAt: null,
                  updatedAt: null,
                  entryOrder: ev.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                  // ⚠ worker が同じ本文から数え直す値と**同じ式**で置く(§7)
                  bodyChars: rev.body.length,
                },
                body: rev.body,
              });
            // ⚠ `ENTRY_RESTORED` は meta を丸ごと置き換える(createdAt: null)ので、
            //    刻むのは**その後** ── 前に置くと消える
            stamp(ev.lid, stamps);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `戻せませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      case 'REQUEST_REIMPORT':
        /**
         * 🔴 **パソコン側のファイルの今の中身で、本文を置き換える**(台帳 #1852 N1 / 依頼 97-2 A)。前進変異 ──
         * 現状を履歴へ積んでから書く(`checkpoint: true`)ので、画面の下の「元に戻す」で戻せる(`REQUEST_RESTORE` と同じ作り)。
         * ⚠ 読んでから書くまでに別のタブ・窓が本文を書いていたら、1 バイトも書かず断る(`expectHash`)。
         * ⚠ 本文が同じなら書かない(履歴を増やさない)。題名・種類・並びは触らない(行は発火時に控えた値で組む)。
         */
        enqueue(async () => {
          if (disposed) return;
          try {
            const current = await store.getBody(ev.lid);
            if (disposed) return;
            if (current === null) {
              dispatcher.dispatch({ type: 'OP_FAILED', error: ENTRY_GONE_NOTE });
              return;
            }
            if (current === ev.body) {
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message:
                  ev.notice === undefined
                    ? `「${ev.title}」は、ファイルの今の中身と同じなので、そのままです`
                    : `「${ev.title}」は、同じ内容なので、そのままです`,
              });
              return;
            }
            const ext = extractMeta(ev.archetype, ev.body);
            const newestRev = async (): Promise<string | undefined> => {
              try {
                const rows = await store.listRevisionMetas(ev.lid);
                let best: { id: string; rev_order: number } | undefined;
                for (const r of rows) if (best === undefined || r.rev_order > best.rev_order) best = r;
                return best?.id;
              } catch {
                return undefined;
              }
            };
            const newestBefore = await newestRev();
            const stamps = await store.persistEntry(
              {
                lid: ev.lid,
                title: ev.title,
                archetype: ev.archetype,
                body: ev.body,
                entryOrder: ev.entryOrder,
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              },
              // 🔑 本文だけを書く(題名・種類・並びは disk の値を保つ ── 発火時に控えた画面の値で行を組まない)
              { checkpoint: true, keepMeta: true, expectHash: contentHash64Hex(current) },
            );
            if (disposed) return;
            if (stamps.conflict === true) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: '別のタブまたはウィンドウがこのノートを書き換えたため、取り込み直せませんでした(もう一度押してください)',
              });
              return;
            }
            const newestAfter = await newestRev();
            const undoRevId = newestAfter !== undefined && newestAfter !== newestBefore ? newestAfter : undefined;
            if (!disposed)
              dispatcher.dispatch({
                type: 'ENTRY_RESTORED',
                mode: 'revision',
                ...(undoRevId === undefined ? {} : { undoRevId }),
                notice:
                  ev.notice === undefined
                    ? `「${ev.title}」を、パソコン側のファイルの今の中身に取り込み直しました(前の中身は履歴に残しています)`
                    : // ⚠ 関数で置換する ── 題名に `$&` `$'` が入っていても、置換文の特殊記法として読まれない(そのまま入る)
                      ev.notice.replaceAll('{title}', () => ev.title),
                meta: {
                  lid: ev.lid,
                  title: ev.title,
                  archetype: ev.archetype,
                  createdAt: null,
                  updatedAt: null,
                  entryOrder: ev.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                  // ⚠ worker が同じ本文から数え直す値と**同じ式**で置く(§7)
                  bodyChars: ev.body.length,
                },
                body: ev.body,
              });
            // ⚠ `ENTRY_RESTORED` は meta を丸ごと置き換える(createdAt: null)ので、刻むのは**その後**
            stamp(ev.lid, stamps);
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `取り込み直せませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      case 'REQUEST_TRASH_LIST':
        enqueue(async () => {
          if (disposed) return;
          try {
            const rows = await store.listTrash();
            if (disposed) return;
            dispatcher.dispatch({
              type: 'TRASH_LIST_LOADED',
              items: rows.map((r) => ({
                revId: r.id,
                entryLid: r.entry_lid,
                createdAt: r.created_at,
                title: r.title,
                archetype: r.archetype,
              })),
            });
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `ゴミ箱の取得に失敗しました: ${errorText(e)}`,
              });
          }
        });
        break;
      case 'REQUEST_TRASH_UNDO':
        /**
         * 🔴 **移した直後の「元に戻す」**(#1087 流れ 29)。ゴミ箱の一覧から該当の履歴を引き、
         * 既存の `RESTORE_TRASH` を 1 件ずつ撃つ(復元の経路を 2 本にしない)。
         * ⚠ 列に並べる = 先に積まれた削除の後で一覧を読む。居ない分(空にされた等)は黙って落とす。
         */
        enqueue(async () => {
          if (disposed) return;
          try {
            const rows = await store.listTrash();
            if (disposed) return;
            /**
             * 🔴 **戻せなかった分を数えて言う**(#1087)── 直す前は、ゴミ箱を空にした後に押すと
             *   何も起きず何も出なかった(「元に戻す」は消えるので、戻ったように見える)。
             */
            const missing = ev.lids.filter((lid) => !rows.some((r) => r.entry_lid === lid)).length;
            if (missing > 0) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error:
                  missing === ev.lids.length
                    ? 'ゴミ箱から消えていたので、元に戻せませんでした'
                    : `${missing} 件はゴミ箱から消えていたので、元に戻せませんでした`,
              });
            }
            /**
             * 🔴 **同じ ID のノートが既にある分は、先に数えて 1 回で言う**(レビュー指摘)── 1 件ずつ撃つと
             *   reducer が件数ぶん `error` を上書きし、
             *   メッセージ集積地に最後の 1 件しか残らない。⚠ 断る条件は reducer の衝突門(`RESTORE_TRASH`)と同じ
             *   (`entryMetas.has`)。reducer 側の門は直撃ち(ゴミ箱の画面の「戻す」)の守りとして残す。
             */
            const present = dispatcher.getState().entryMetas;
            const collided: string[] = [];
            // ⚠ `RESTORE_TRASH` は state を変えない(復元の要求 event を出すだけ。state が動くのは書込が終わった後の
            //   `ENTRY_RESTORED`)ので、batch で囲んでも通知は減らない ── 囲まない
            for (const lid of ev.lids) {
              const row = rows.find((r) => r.entry_lid === lid);
              if (!row) continue;
              if (present.has(lid)) {
                collided.push(present.get(lid)?.title ?? '(無題)');
                continue;
              }
              const entryOrder = ev.orders?.[lid];
              dispatcher.dispatch({
                type: 'RESTORE_TRASH',
                entryLid: lid,
                revId: row.id,
                ...(entryOrder !== undefined ? { entryOrder } : {}),
              });
            }
            if (collided.length > 0) {
              const shown = collided.slice(0, 5).join(' / ');
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `${collided.length} 件は同じ ID のノートがあるため戻せませんでした:${shown}${collided.length > 5 ? ' ほか' : ''}`,
              });
            }
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `元に戻せませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      case 'REQUEST_TRASH_RESTORE':
        enqueue(async () => {
          if (disposed) return;
          try {
            const rev = await store.getRevision(ev.revId);
            if (disposed) return;
            if (!rev) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: 'ゴミ箱の中に、そのノートの版が見つかりません(ゴミ箱を空にした後かもしれません)',
              });
              return;
            }
            /**
             * 🔴 **もう戻っているノートへは書かない**(#1087)。⚠ ゴミ箱の画面を古いまま開いていた別のタブで
             *   「戻す」を押すと、戻した後に書き足した本文が、ゴミ箱へ入れたときの版で上書きされていた。
             */
            if ((await store.getBody(ev.entryLid)) !== null) {
              if (disposed) return;
              dispatcher.dispatch({ type: 'OP_FAILED', error: TRASH_ALREADY_RESTORED_TEXT });
              return;
            }
            if (disposed) return;
            // bulk import 由来の行は title / archetype が NULL になりうる(P5a F5)
            const archetype = rev.archetype ?? 'text';
            const title = rev.title ?? '(無題)';
            const ext = extractMeta(archetype, rev.body);
            const stamps = await store.persistEntry({
              lid: ev.entryLid,
              title,
              archetype,
              body: rev.body,
              /**
               * 🔴 **並びの位置はゴミ箱へ移す前の物へ戻す**(台帳 #1852 G2 / 依頼 106 A)。「元に戻す」は移す前の並びを
               *   `ev.entryOrder` に持って来る(`explicitOrder`)── 持たない呼び口(ゴミ箱の一覧の「戻す」)は控えを使う。
               *   控えが無い版(旧ビルドが積んだ行)は従来どおり末尾。
               */
              entryOrder: ev.explicitOrder === true ? ev.entryOrder : (rev.entryOrder ?? ev.entryOrder),
              // 🔴 作成日はゴミ箱へ移すときの控えを戻す(#1087)── 無い版(旧ビルドが積んだ行)は従来どおり「いま」
              ...(rev.entryCreatedAt ? { createdAt: rev.entryCreatedAt } : {}),
              // 🔴 更新日時も控えを戻す(依頼 300 A)── 中身は何も変わっていないのに「更新」順で先頭へ飛ばない
              ...(rev.entryUpdatedAt ? { updatedAt: rev.entryUpdatedAt } : {}),
              status: ext.status,
              date: ext.date,
              archived: ext.archived,
            });
            /**
             * 🔴 **居場所も一緒に戻す**(2026-08-06。user 報告 2-9)。
             *
             * `deleteEntry` は disk の relations を消さない(消すと戻せない)が、
             * 常駐の `state.relations` からは落ちている ── ここで読み直さないと
             * 「ゴミ箱から戻したのにフォルダの外に出ている」になる。
             * ⚠ **その entry に触るものだけ**渡す(全件を撒くと、他で消された
             *   関係が復活しうる)。
             * ⚠ 読めなくても復元は続ける ── 居場所が戻らないより、entry が
             *   戻らないほうが痛い。
             */
            let restored: Relation[] = [];
            try {
              const rows = await store.listRelations();
              restored = rows
                .filter((r) => r.from_lid === ev.entryLid || r.to_lid === ev.entryLid)
                .map((r) => ({
                  id: r.id,
                  kind: r.kind,
                  fromLid: r.from_lid,
                  toLid: r.to_lid,
                  createdAt: null,
                  updatedAt: null,
                }));
            } catch {
              /* 関係が読めなくても entry の復元は進める */
            }
            /**
             * 🔴 **輪を作る居場所の辺は戻さず、disk からも消す**(#1087、ゴミ箱の見直し。`splitRestoredEdges`)。
             * ⚠ 画面だけで捨てると、次に開いたときに disk の辺が読まれて輪が戻る(フォルダが中身ごと消える)。
             * ⚠ 判定と画面への合流の間に `await` を挟まない ── 間に移動が入ると、判定した木と合流先の木がずれる
             *   (着地前レビュー)。disk から消すのは合流の**後**。
             * ⚠ 画面が既に持っている辺(同じ id)は消さない ── 画面と disk がずれる。
             * ⚠ 消せなくても復元は進める(画面には輪を入れない)。
             */
            const current = dispatcher.getState().relations;
            const split = splitRestoredEdges(current, ev.entryLid, restored);
            restored = split.kept;
            const held = new Set(current.map((r) => r.id));
            const toRemove = split.dropped.filter((r) => !held.has(r.id));
            if (!disposed)
              dispatcher.dispatch({
                type: 'ENTRY_RESTORED',
                mode: 'trash',
                meta: {
                  lid: ev.entryLid,
                  title,
                  archetype,
                  createdAt: null,
                  updatedAt: null,
                  entryOrder: ev.explicitOrder === true ? ev.entryOrder : (rev.entryOrder ?? ev.entryOrder),
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                  // ⚠ worker が同じ本文から数え直す値と**同じ式**で置く(§7)
                  bodyChars: rev.body.length,
                },
                body: rev.body,
                relations: restored,
                selectedAtIssue: ev.selectedAtIssue,
              });
            // ⚠ `ENTRY_RESTORED` の後(meta を置き換えるため)
            stamp(ev.entryLid, stamps);
            for (const r of toRemove) {
              try {
                await store.deleteRelation?.(r.id);
              } catch {
                /* 消せなくても画面には入れていない */
              }
            }
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `戻せませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      case 'REQUEST_TRASH_PURGE':
        enqueue(async () => {
          if (disposed) return;
          try {
            const r = await store.purgeTrash(ev.lid);
            if (!disposed)
              dispatcher.dispatch({
                type: 'TRASH_PURGED',
                purged: r.purged,
                ...(ev.lid === undefined ? {} : { lid: ev.lid }),
              });
          } catch (e) {
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: `ゴミ箱を空にできませんでした: ${errorText(e)}`,
              });
          }
        });
        break;
      /**
       * 🔑 **追記**(P8 段⑧)。read→rewrite→write を 1 op として直列 queue に載せる
       * ── 同一 lid の先行 persist の後に読むことが保証される(基底の取り違え防止)。
       *
       * 🔴 **本文は event に載っていない**。ここで disk から読み直す ── 画面が持つ
       * 本文を基底にすると、別経路の書込(toggle / 復元 / 別タブ)を巻き戻す。
       * ⚠ **失敗しても必ず `APPEND_FAILED` を出す**(ロックを解く)。出さないと
       * user は永久に追記できなくなり、理由も分からない。
       */
      case 'REQUEST_APPEND':
        enqueue(async () => {
          if (disposed) return;
          const fail = (error: string): void => {
            if (disposed) return;
            dispatcher.dispatch({ type: 'APPEND_FAILED', lid: ev.lid, gen: ev.gen, error });
          };
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) return fail('追記できません(ノートが見つかりません。ゴミ箱へ移されたかもしれません)');
            /**
             * 🔴 **読んでから書くまでの間に、別の窓が書いていたら足し直す**
             * (#178、2026-08-22)。
             *
             * ⚠ 上の docstring のとおり、この経路は**わざと disk から読み直して**
             * いる ── 画面の古い本文を基底にしない、という防御は既に在る。
             * 残っていたのは **`getBody` と書込の間(数ミリ秒)**だけだが、
             * そこで重なると本文は消え、`checkpoint` を渡していないので
             * **履歴にも残らない**(= どこからも戻せない。改名と同じ形だった)。
             *
             * 🔑 **断るより、やり直すほうが user の意図に近い** ── 追記は
             * 「この見出しの下にこの塊を足す」なので、**新しい本文へ足し直すのが
             * まさに頼まれたこと**である。⚠ ただし **1 回だけ**(無限に回さない)。
             * ⚠ それでも重なったら**黙らない** ── `APPEND_FAILED` で
             * 書込ロックを解き、理由を出す(追記欄の字は残るので押し直せる)。
             */
            const tryAppend = async (
              base: string,
            ): Promise<
              | { stamps: EntryStamps; newBody: string; ext: FlavorExtract; base: string }
              | 'empty'
              | 'missing'
              | 'open'
              | 'textOpen'
            > => {
              /**
               * 🔴 **追記先は、そのつど本文から解く**(#395 段①)。
               *
               * ⚠ 上のとおりこの関数は**足し直しでもう一度呼ばれる** ── 行番号を
               *   握っていると、別の窓が上に足したときに**違う節へ入る**。
               *   だから印(slug)から毎回解き直す。
               * 🔴 **解けなければ末尾へ落とさない** ── user が「決定事項」を選んだのに
               *   黙って文末へ入るのが、この機構でいちばん悪い負け方である。
               */
              // 🔴 末尾へ足す回は、閉じていないブロックの中へ書かない(足した行がコードの字になって見えない)
              if (ev.target === null && endsInsideOpenBlock(base)) return 'open';
              const newBody =
                ev.target === null
                  ? appendBlock(base, ev.heading, ev.text)
                  : resolveAppendAt(base, ev.target) === null
                    ? null
                    : appendIntoSection(base, ev.target, ev.heading, ev.text, { nestHeading: ev.nestHeading === true });
              if (newBody === null) return 'missing';
              if (newBody === base) return 'empty';
              // 🔴 足した結果が閉じていないブロックで終わるなら足さない(以後、末尾へ足す回が全部断られる)
              if (ev.target === null && endsInsideOpenBlock(newBody)) return 'textOpen';
              const ext = extractMeta(ev.archetype, newBody);
              const stamps = await store.persistEntry(
                {
                  lid: ev.lid,
                  title: ev.title,
                  archetype: ev.archetype,
                  body: newBody,
                  entryOrder: ev.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                },
                { keepMeta: true, expectHash: contentHash64Hex(base) },
              );
              return { stamps, newBody, ext, base };
            };

            // ⚠ **理由を分けて言う**(「入りませんでした」だけでは押し直すしかない)
            const refuse = (r: 'empty' | 'missing' | 'open' | 'textOpen'): void =>
              fail(
                r === 'empty'
                  ? '追記する内容がありません'
                  : r === 'open'
                    ? APPEND_OPEN_BLOCK_REFUSAL
                    : r === 'textOpen'
                      ? APPEND_TEXT_OPEN_BLOCK_REFUSAL
                      : '選んだ追記先の見出しが本文に見つかりません(見出しが変わった可能性があります)。追記先を選び直してください',
              );
            let attempt = await tryAppend(body);
            if (typeof attempt === 'string') return refuse(attempt);
            if (attempt.stamps.conflict === true) {
              // ⚠ **読み直してから**足し直す(古い基底で再送しない)
              const fresh = await store.getBody(ev.lid);
              if (disposed) return;
              if (fresh === null) return fail('追記できません(ノートが見つかりません。ゴミ箱へ移されたかもしれません)');
              attempt = await tryAppend(fresh);
              if (typeof attempt === 'string') return refuse(attempt);
              if (attempt.stamps.conflict === true)
                return fail(
                  '別のタブまたはウィンドウがこのノートを書き換えたため、追記できませんでした(もう一度押してください)',
                );
            }
            const { stamps, newBody, ext, base } = attempt;
            if (disposed) return;
            dispatcher.dispatch({
              type: 'ENTRY_APPENDED',
              lid: ev.lid,
              gen: ev.gen,
              body: newBody,
              status: ext.status,
              date: ext.date,
              archived: ext.archived,
              /**
               * 🔴 **足した行を「結果から」取り出す**(#395 段①、取り消しのため)。
               *
               * ⚠ 挿し込みの規則(前後に空行を追加する作法)を**ここで書き写さない** ──
               *   写すと規則が 2 か所になり、片方だけ古くなる(§7)。
               * ⚠ `base` は**実際に書き込みの基底になった本文**である ── 足し直しが
               *   起きた回は読み直した側で、そこから導かないと取り消しが空振りする。
               */
              inserted: insertedLines(base, newBody),
              insertedAt: insertedRun(base, newBody)?.at ?? null,
              // 🔑 取り込みの回の印(#668 C)── ここで読まず、reducer へそのまま返す
              ...(ev.batch === undefined ? {} : { batch: ev.batch }),
            });
            stamp(ev.lid, stamps);
          } catch (e) {
            // ⚠ 例外の前置き「Error:」を画面に出さない(#1087)
            fail(`追記を保存できませんでした(${errorText(e)})`);
          }
        });
        break;
      /**
       * 🔴 **章の欄の保存**(#1044 段2 3巡目の修理、S1)。read→書換→write を
       * 1 op として直列 queue に載せる(同一 lid の先行 persist の後に読むことが
       * 保証される ── 追記(`REQUEST_APPEND`)と同じ理由)。
       *
       * 🔴 **本文は event に載っていない**。ここで disk から読み直す ── 画面が持つ
       * `openBody.body` を基底にすると、章の欄が開いている間ずっと届かない別経路の
       * 書込(別タブ / 別窓)を巻き戻す(`REQUEST_APPEND` の docstring と同じ理由。
       * `SAVE_SECTION_DRAFT` の docstring 参照)。
       * ⚠ **失敗しても必ず `SECTION_SAVE_FAILED` を出す**(保存中の錠 `saving` を解く)。
       *   出さないと user は永久に章を保存できなくなり、理由も分からない。
       */
      case 'REQUEST_SECTION_SAVE':
        enqueue(async () => {
          if (disposed) return;
          const fail = (error: string): void => {
            if (disposed) return;
            dispatcher.dispatch({
              type: 'SECTION_SAVE_FAILED',
              lid: ev.lid,
              gen: ev.gen,
              heading: ev.heading,
              error,
            });
          };
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) return fail(SECTION_SAVE_NOT_FOUND_NOTE);
            /**
             * 🔴 **読んでから書くまでの間に、別の窓が書いていたら読み直してもう一度
             *   当て直す**(#178 と同じ理由。`REQUEST_APPEND` の `tryAppend` 参照)。
             * ⚠ **1 回だけ**(無限に回さない)。それでも重なったら黙らない。
             * ⚠ **`replaceSectionByHeading` の断り(missing / ambiguous / mismatch)は
             *   読み直しても直らない** ── 見出しの名前と原文の一致で決まるので、
             *   もう一度読んでも同じ理由で断られる。断ってよい(disk は 1 バイトも
             *   変わらない ── これが「別の場所でその章自身が書き換えられていた」の
             *   唯一の正しい結果である)。
             */
            const tryReplace = async (
              base: string,
            ): Promise<
              | { readonly ok: true; readonly stamps: EntryStamps; readonly newBody: string; readonly ext: FlavorExtract }
              | { readonly ok: false; readonly reason: 'missing' | 'ambiguous' | 'mismatch' }
            > => {
              const replaced = replaceSectionByHeading(base, ev.heading, ev.original, ev.text, {
                count: ev.count,
                index: ev.index,
              });
              if (!replaced.ok) return { ok: false, reason: replaced.reason };
              const ext = extractMeta(ev.archetype, replaced.body);
              const stamps = await store.persistEntry(
                {
                  lid: ev.lid,
                  title: ev.title,
                  archetype: ev.archetype,
                  body: replaced.body,
                  entryOrder: ev.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                },
                // 🔑 全文編集の保存と同じ形(checkpoint: true ── 章の書換えは文章の書換え)
                { checkpoint: true, keepMeta: true, expectHash: contentHash64Hex(base) },
              );
              return { ok: true, stamps, newBody: replaced.body, ext };
            };
            let attempt = await tryReplace(body);
            if (!attempt.ok) return fail(sectionSaveFailureNote(attempt.reason));
            if (attempt.stamps.conflict === true) {
              // ⚠ **読み直してから**当て直す(古い基底で再送しない)
              const fresh = await store.getBody(ev.lid);
              if (disposed) return;
              if (fresh === null) return fail(SECTION_SAVE_NOT_FOUND_NOTE);
              attempt = await tryReplace(fresh);
              if (!attempt.ok) return fail(sectionSaveFailureNote(attempt.reason));
              if (attempt.stamps.conflict === true)
                return fail(SECTION_SAVE_ANOTHER_WINDOW_NOTE);
            }
            const { stamps, newBody, ext } = attempt;
            if (disposed) return;
            dispatcher.dispatch({
              type: 'SECTION_SAVED',
              lid: ev.lid,
              gen: ev.gen,
              heading: ev.heading,
              body: newBody,
              status: ext.status,
              date: ext.date,
              archived: ext.archived,
            });
            stamp(ev.lid, stamps);
          } catch (e) {
            fail(`章を保存できませんでした: ${errorText(e)}`);
          }
        });
        break;
      /**
       * 🔴 **コード枠の欄の保存**(#1044 段3。`REQUEST_SECTION_SAVE` と全く同じ形)。
       * ⚠ **差し替えの純関数だけが違う**({@link replaceCodeFenceContent})── 直列
       * queue に載せる理由・disk から読み直す理由・失敗しても必ず ack を出す理由は
       * `REQUEST_SECTION_SAVE` の docstring と同じ。
       */
      case 'REQUEST_CODE_SAVE':
        enqueue(async () => {
          if (disposed) return;
          const identity = {
            line: ev.line,
            openLine: ev.openLine,
            original: ev.original,
            quote: ev.quote,
            ...(ev.count !== undefined ? { count: ev.count } : {}),
            ...(ev.index !== undefined ? { index: ev.index } : {}),
            ...(ev.path !== undefined ? { path: ev.path } : {}),
          };
          const fail = (error: string): void => {
            if (disposed) return;
            dispatcher.dispatch({
              type: 'CODE_SAVE_FAILED',
              lid: ev.lid,
              gen: ev.gen,
              line: ev.line,
              openLine: ev.openLine,
              quote: ev.quote,
              error,
            });
          };
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) return fail(CODE_SAVE_NOT_FOUND_NOTE);
            const tryReplace = async (
              base: string,
            ): Promise<
              | { readonly ok: true; readonly stamps: EntryStamps; readonly newBody: string; readonly ext: FlavorExtract }
              | { readonly ok: false; readonly reason: 'missing' | 'ambiguous' }
            > => {
              const replaced = replaceCodeFenceContent(base, identity, ev.text);
              if (!replaced.ok) return { ok: false, reason: replaced.reason };
              const ext = extractMeta(ev.archetype, replaced.body);
              const stamps = await store.persistEntry(
                {
                  lid: ev.lid,
                  title: ev.title,
                  archetype: ev.archetype,
                  body: replaced.body,
                  entryOrder: ev.entryOrder,
                  status: ext.status,
                  date: ext.date,
                  archived: ext.archived,
                },
                // 🔑 全文編集の保存と同じ形(checkpoint: true ── 枠の書換えは文章の書換え)
                { checkpoint: true, keepMeta: true, expectHash: contentHash64Hex(base) },
              );
              return { ok: true, stamps, newBody: replaced.body, ext };
            };
            let attempt = await tryReplace(body);
            if (!attempt.ok) return fail(codeSaveFailureNote(attempt.reason));
            if (attempt.stamps.conflict === true) {
              const fresh = await store.getBody(ev.lid);
              if (disposed) return;
              if (fresh === null) return fail(CODE_SAVE_NOT_FOUND_NOTE);
              attempt = await tryReplace(fresh);
              if (!attempt.ok) return fail(codeSaveFailureNote(attempt.reason));
              if (attempt.stamps.conflict === true)
                return fail(SECTION_SAVE_ANOTHER_WINDOW_NOTE);
            }
            const { stamps, newBody, ext } = attempt;
            if (disposed) return;
            dispatcher.dispatch({
              type: 'CODE_SAVED',
              lid: ev.lid,
              gen: ev.gen,
              line: ev.line,
              openLine: ev.openLine,
              quote: ev.quote,
              body: newBody,
              status: ext.status,
              date: ext.date,
              archived: ext.archived,
            });
            stamp(ev.lid, stamps);
          } catch (e) {
            fail(`コードを保存できませんでした: ${errorText(e)}`);
          }
        });
        break;
      /**
       * 🔴 **本文の塊を、別のノートへ持っていく**(#684 段③)。
       *
       * ## 順番に意味がある ── **入れてから切る**
       *
       * ⚠ 触る本文が 2 つあるので、**片方だけ通る回**が普通に起きる(別の窓の書込)。
       * 🔑 先に切ると、入らなかった回に**本文が消えたまま**になり、どこからも戻せない。
       *   先に入れれば、切れなかった回は**二重になる**だけ ── 見えるし、掴んで捨てられる。
       * ⚠ どちらの本文も**disk から読み直す**(画面の古い本文を基底にしない)。
       * ⚠ 切る側は**掴んだ時点の行と byte 一致**しなければ切らない(`cutLines`)、
       *   入れる側は**落とした所の目印**が合わなければ入れない(`insertLines` の `anchor`)。
       * 🔑 read→write を**同じ 1 op** で回す(直列 queue)── 間に別の書込を挟ませない。
       */
      case 'REQUEST_BLOCK_HANDOFF':
        enqueue(async () => {
          if (disposed) return;
          const fail = (error: string): void => {
            if (!disposed) dispatcher.dispatch({ type: 'OP_FAILED', error });
          };
          try {
            const fromBody = await store.getBody(ev.from.lid);
            const toBody = await store.getBody(ev.to.lid);
            if (disposed) return;
            if (fromBody === null || toBody === null)
              return fail('移動できません(ノートが見つかりません)');
            // ① 切った後の姿と塊を**計算だけ**する(まだ書かない)
            const cut = cutLines(fromBody, ev.from);
            if (cut === null)
              return fail('本文が変わっているため、そのブロックを移動できませんでした(開き直してください)');
            // ② 行き先へ**先に**入れる ── 入らなければ元は 1 バイトも触らない
            /**
             * ⚠ **末尾へ入れるときは、終端の改行の「前」へ**(着地前レビュー D)。
             *   行数をそのまま渡すと**最後の空要素の後ろ**に置かれ、
             *   行き先の本文の**終端の改行が消える**(`appendBlock` は必ず `\n` で閉じる ──
             *   同じ問いに 2 つの答えを作らない。§7)。
             */
            const toRows = toBody.split('\n');
            const at = ev.to.toBefore ?? toRows.length - (toBody.endsWith('\n') ? 1 : 0);
            const newTo = insertLines(toBody, at, cut.chunk, ev.to.anchor);
            if (newTo === null)
              /**
               * ⚠ **断り文は「落とした所」を選んだ回だけ**(2026-09-09 の UX レビュー)──
               *   一覧の行へ落とした user は所を選んでいないので、「落とした所が…」では
               *   何を直せばよいか分からない(しかも開き直しても直らない ── 行き先の本文が
               *   閉じていない ``` で終わっていると、末尾は必ず囲いの中である)。
               */
              return fail(
                ev.to.toBefore === null
                  ? `「${ev.to.title}」の本文が閉じていないブロック(\`\`\` や :::)で終わっているため、そこへは入れられませんでした`
                  : 'ドロップした所が本文から無くなっていたため、移動できませんでした(開き直してください)',
              );
            const toExt = extractMeta(ev.to.archetype, newTo);
            const toStamps = await store.persistEntry(
              {
                lid: ev.to.lid,
                title: ev.to.title,
                archetype: ev.to.archetype,
                body: newTo,
                entryOrder: ev.to.entryOrder,
                status: toExt.status,
                date: toExt.date,
                archived: toExt.archived,
              },
              { keepMeta: true, expectHash: contentHash64Hex(toBody) },
            );
            if (disposed) return;
            if (toStamps.conflict === true)
              return fail(
                '別のタブまたはウィンドウが移動先のノートを書き換えたため、移動できませんでした(もう一度ドラッグしてください)',
              );
            dispatcher.dispatch({
              type: 'BODY_REWRITTEN',
              lid: ev.to.lid,
              body: newTo,
              rewrite: { kind: 'insert-lines', toBefore: at, lines: cut.chunk, anchor: ev.to.anchor ?? null },
              /**
               * 🔴 **「元に戻す」の材料は入れない**(#684 段③)。
               * ⚠ 入れると、行き先で「元に戻す」を押した user が**塊を消す**ことになる
               *   ── 元のノートからは既に切れているので、**どこにも無くなる**。
               * 🔑 戻し方は**掴んで持ち帰る**(同じ ⠿)── 知らせが行き先を名指しし、
               *   隣の「開く」でそこへ行ける。
               */
              status: toExt.status,
              date: toExt.date,
              archived: toExt.archived,
            });
            stamp(ev.to.lid, toStamps);
            // ③ 元から切る ── ここで落ちても**二重になるだけ**(消えるより良い側)
            const fromExt = extractMeta(ev.from.archetype, cut.body);
            const fromStamps = await store.persistEntry(
              {
                lid: ev.from.lid,
                title: ev.from.title,
                archetype: ev.from.archetype,
                body: cut.body,
                entryOrder: ev.from.entryOrder,
                status: fromExt.status,
                date: fromExt.date,
                archived: fromExt.archived,
              },
              { keepMeta: true, expectHash: contentHash64Hex(fromBody) },
            );
            if (disposed) return;
            if (fromStamps.conflict === true)
              return fail(
                '移動先には入りましたが、元の本文からは消せませんでした(別のタブまたはウィンドウが書き換えたためです。元のブロックは残っています)',
              );
            dispatcher.dispatch({
              type: 'BODY_REWRITTEN',
              lid: ev.from.lid,
              body: cut.body,
              rewrite: { kind: 'cut-lines', start: ev.from.start, end: ev.from.end, lines: ev.from.lines },
              status: fromExt.status,
              date: fromExt.date,
              archived: fromExt.archived,
            });
            stamp(ev.from.lid, fromStamps);
            /**
             * 🔑 **どこへ行ったかを名指しし、そこへ行ける口を添える**(#668 A と同じ作法)。
             * ⚠ 画面は動かない(掴んだ側に居るまま)ので、字だけが手がかりである。
             */
            dispatcher.dispatch({
              type: 'OP_NOTICE',
              /**
               * ⚠ **どこに入ったかと、帰り道を同じ 1 行で言う**(2026-09-09 の UX レビュー)──
               *   1 稿目は行き先の名前だけで、①末尾に入ったこと ②戻し方 のどちらも
               *   画面に出ていなかった(マニュアルとお知らせにしか無い = 事故の瞬間に読めない)。
               * 🔑 この repo は既にそう書いている(`app-state.ts` の表の形の知らせ)。
               */
              message:
                ev.to.toBefore === null
                  /**
                   * 🔴 **ノートの名前は `『』`**(#809-3、2026-09-09。user 推薦 A)。
                   * ⚠ 直す前はここだけ `「」` で、file を落とした回の知らせ
                   *   (`asset-into-note.ts`)は `『』` だった ── **同じ「行き先の
                   *   ノートの名前」なのに括弧が 2 系統**あった。
                   * 🔑 揃え方:**ノートの名前 = `『』` / ファイル名・字の名前 = `「」`**。
                   */
                  ? `本文のブロックを『${ev.to.title}』のいちばん下へ移動しました(戻すには、そこで同じ ⠿ をドラッグして元のノートへ移してください)`
                  : `本文のブロックを『${ev.to.title}』へ移動しました(戻すには、そこで同じ ⠿ をドラッグして元のノートへ移してください)`,
              open: ev.to.lid,
            });
          } catch (e) {
            fail(errorText(e));
          }
        });
        break;
      /**
       * 🔴 **切り出した章を元に戻す**(#1439)── 元のノートのリンク 1 行を、切り出し先の本文で置き換える。
       *
       * ## 順番に意味がある ── **先に元へ書き、書けたら切り出し先を削除する**
       *
       * ⚠ 先に消すと、元へ書けなかった回に章がどこにも無くなる。先に書けば、削除に失敗しても**二重になるだけ**
       *   (見えるし、消せる)。削除は通常のノートの削除(ゴミ箱から戻せる)。
       * ⚠ どちらの本文も disk から読み直す。リンクの行が押した時点と byte 一致しなければ書かない。
       */
      case 'REQUEST_CHAPTER_RESTORE':
        enqueue(async () => {
          if (disposed) return;
          const fail = (error: string): void => {
            if (!disposed) dispatcher.dispatch({ type: 'OP_FAILED', error });
          };
          try {
            const intoBody = await store.getBody(ev.into.lid);
            const childBody = await store.getBody(ev.child.lid);
            if (disposed) return;
            if (intoBody === null || childBody === null)
              return fail('章を戻せません(ノートが見つかりません)');
            // 🔴 前書き(タグ・日付など)が書かれた子は、そのままは戻さない(#1439 レビュー ⚠4)。
            //    本文の途中に前書きの `---` が混ざり、書かれていた値も親へは移らず失われる ── 値を黙って捨てない
            if (frontmatterLineCount(childBody) > 0)
              return fail(
                '切り出したノートに前書き(タグ・日付など)が書かれているため、そのままは戻せません(戻すと前書きの値が失われます)。前書きを消すか親へ移してから、もう一度押してください',
              );
            const next = applyChapterRestore(intoBody, {
              line: ev.into.line,
              openLine: ev.into.openLine,
              text: childBody,
            });
            if (next === null)
              return fail('本文が変わっているため、章を戻せませんでした(開き直してください)');
            const ext = extractMeta(ev.into.archetype, next);
            const stamps = await store.persistEntry(
              {
                lid: ev.into.lid,
                title: ev.into.title,
                archetype: ev.into.archetype,
                body: next,
                entryOrder: ev.into.entryOrder,
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              },
              { keepMeta: true, expectHash: contentHash64Hex(intoBody) },
            );
            if (disposed) return;
            if (stamps.conflict === true)
              return fail('別のタブまたはウィンドウが書き換えたため、章を戻せませんでした(もう一度押してください)');
            dispatcher.dispatch({
              type: 'BODY_REWRITTEN',
              lid: ev.into.lid,
              body: next,
              rewrite: { kind: 'chapter-restore', line: ev.into.line, openLine: ev.into.openLine, text: childBody },
              status: ext.status,
              date: ext.date,
              archived: ext.archived,
            });
            stamp(ev.into.lid, stamps);
            dispatcher.dispatch({ type: 'DELETE_ENTRY', lid: ev.child.lid });
            // 🔴 消えたかを**見てから**言う(編集中などで削除が通らない回に「削除しました」と言わない)
            const gone = !dispatcher.getState().entryMetas.has(ev.child.lid);
            dispatcher.dispatch({
              type: 'OP_NOTICE',
              message: gone
                ? `『${ev.child.title}』の章を元のノートに戻しました(切り出し先のノートは削除しました。ゴミ箱から戻せます)`
                : `『${ev.child.title}』の章を元のノートに戻しましたが、切り出し先のノートは残っています(いまの編集を済ませてから削除してください)`,
            });
          } catch (e) {
            fail(errorText(e));
          }
        });
        break;
      case 'REQUEST_BODY_REWRITE':
        // read→rewrite→write を 1 op として直列 queue に載せる ── 同一 lid の
        // 先行 persist の後に読むことが保証される(基底の取り違え防止)
        enqueue(async () => {
          if (disposed) return;
          try {
            const body = await store.getBody(ev.lid);
            if (disposed) return;
            if (body === null) {
              // 行不在: 可視通知(非致命 ── アプリごと止めない)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error: ENTRY_GONE_NOTE + typedCellNote(ev.rewrite),
                // 🔴 先に「入れました」と言った側が取り下げる手がかり(#2319)
                ...rewriteRefusedLids(ev.lid, ev.rewrite.kind),
              });
              return;
            }
            // 原文 splice(本文 byte 無傷)→ 唯一の抽出経路 → 行全体 upsert
            // ⚠ 抽出は**そのノートのアーキタイプ**で行う(#276)── 'todo' に
            //   固定していると、普通のノートの日付が列に入らない
            /**
             * ⚠ **当たらなかったら黙って別の所を書かない**(#277)── 行番号は
             * 描いた時の原文のものなので、その後の書換でずれていることがある。
             */
            const newBody = applyBodyRewrite(body, ev.rewrite);
            if (newBody === null && isRepeatAlreadyDone(body, ev.rewrite)) {
              /**
               * 🔴 **もう済んでいる回に、「本文が変わっている」と言わない**。書込の返事の前に同じ回の
               *   チェックを 2 度押すと、2 度目は同じ行を作ろうとして断られる ── 1 度目で書けているので、
               *   開き直しても何も変わらない。押した結果は出ている(嘘の赤帯にしない)。
               */
              dispatcher.dispatch({ type: 'OP_NOTICE', message: 'この回はもう完了しています' });
              return;
            }
            if (newBody === null) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                // 🔑 理由がはっきりしている断り(最後の 1 行 / 1 列)はその字で言う(#1087 の見直し 2026-10-13)
                error:
                  (bodyRewriteRefusal(body, ev.rewrite) ??
                    '本文が変わっているため反映できませんでした(開き直してください)') +
                  typedCellNote(ev.rewrite),
                ...rewriteRefusedLids(ev.lid, ev.rewrite.kind),
              });
              return;
            }
            /**
             * 🔑 **1 byte も変わらないなら、書かず・言わない**(UX レビュー所見 2)。
             * `place-move` は「値が同じ」を null(= 競合の顔)ではなく同じ body で
             * 返す ── ここで静かに済ませないと、付箋を元の位置へ戻して離した
             * 取りやめ操作に「開き直してください」という嘘の赤帯が出る。
             * ⚠ どの rewrite でも同じ ── 同じ bytes の書き直しは更新日時だけ動かす。
             */
            /**
             * 🔴 **リストをそろえた回の知らせ**(#1173)。⚠ 本文を読んだここでしか数えられない
             *   (reducer は本文を持たない)。数え方は書く側と**同じ `applyTaskRun`**(§7)。
             * ⚠ 何も動かなくても言う ── 黙ると「押したのに何も起きない」になる。
             */
            const runTo = ev.rewrite.kind === 'task-run' ? ev.rewrite.to : null;
            const run =
              ev.rewrite.kind === 'task-run' && runTo !== null
                ? applyTaskRun(body, ev.rewrite.lines, runTo, ev.rewrite.openLines)
                : null;
            if (newBody === body) {
              if (run !== null && runTo !== null && !disposed)
                dispatcher.dispatch({ type: 'OP_NOTICE', message: taskRunNotice(run, runTo) });
              // 🔴 話者を直す回は、何も変わらなくても言う(黙ると「押したのに何も起きない」になる)
              if (ev.rewrite.kind === 'speakers-fix' && !disposed)
                dispatcher.dispatch({ type: 'OP_NOTICE', message: speakersFixNotice(0, 0) });
              // 🔴 「ノートへ保存」を押して何も変わらない回も黙らない(PR-08)
              if (ev.rewrite.kind === 'widget-state' && ev.rewrite.state !== null && !disposed)
                dispatcher.dispatch({ type: 'OP_NOTICE', message: 'ウィジェットの状態は既にノートに保存されています' });
              return;
            }
            const ext = extractMeta(ev.archetype, newBody);
            /**
             * 🔴 **表の行・列を消す回は、消す前の版を控える**(#1662 5)── 書いた後の「元に戻す」の行き先。
             * ⚠ 書く前後で「いちばん新しい版」が変わったときだけ渡す(`checkpoint` が積んだ 1 件 = 消す前の本文)。
             */
            const shapeRemove = ev.rewrite.kind === 'csv-shape' && ev.rewrite.mode === 'remove';
            const newestRevId = async (): Promise<string | undefined> => {
              try {
                let best: { id: string; rev_order: number } | undefined;
                for (const r of await store.listRevisionMetas(ev.lid)) if (best === undefined || r.rev_order > best.rev_order) best = r;
                return best?.id;
              } catch {
                return undefined;
              }
            };
            /**
             * 🔴 **「すべて未完了に戻す」を押した直後の「元に戻す」の材料**(台帳 #1852 I2 / 依頼 114-2。Gemini 回答 = 推薦 A)。
             * ⚠ 何件か動く回だけ(動かない回は書かない)。表の行・列を消す回と同じく、書く前後の「いちばん新しい版」で見る。
             * 🔴 **「すべて完了にする」の回も同じ**(依頼 114-2 の残り)── 15 件がまとめて変わる操作で、件数が見えず戻す口も無いのは同じ。
             */
            const runUndo = run !== null && run.changed > 0;
            /**
             * 🔴 **付箋を動かした・大きさ・色・形・回転を変えた直後の「元に戻す」**(依頼 118-2 / 236)。
             * 書く前の本文を版として積み(下の `checkpoint`)、書いた後の「いちばん新しい版」が変わったときだけ知らせに繋ぐ。
             */
            const placeUndo = placeUndoNotice(ev.rewrite);
            /**
             * 🔴 **計った時間の行を消す回も「元に戻す」を出す**(#683 ①)── 消した行を戻す道が版しか無いのは、
             * 表の行・列を消す回と同じ形。名前の付け替えは 1 行の字なので積まない。
             */
            const workDelete = ev.rewrite.kind === 'work-log' && ev.rewrite.next === null;
            const speakersFix = ev.rewrite.kind === 'speakers-fix';
            /** 🔴 ウィジェットの状態ブロックを書く / 消す回も版を積む(PR-08)── 「元に戻す」の行き先。 */
            const widgetState = ev.rewrite.kind === 'widget-state';
            const revBefore =
              shapeRemove || runUndo || placeUndo !== null || workDelete || speakersFix || widgetState
                ? await newestRevId()
                : undefined;
            /**
             * 🔴 **読んでから書くまでの間に別の窓が書いていたら、1 バイトも書かない**
             * (#178 残り、2026-08-23)。
             *
             * ⚠ 実測(`storage-worker.test.ts`「expectHash を渡さなければ…」)──
             * `expectHash` の無い書込は **amend** なので、上書きされた別の窓の版は
             * **disk からも履歴からも消える**。改名・追記と同じ形がここに残っていた。
             *
             * 🔑 **ここは「当て直す」ではなく「断る」** ── `applyBodyRewrite` は
             * `kind: 'task'` / `'line-date'` で **行番号**を使い、その検査は
             * 「その行が項目か」と「押した時点の行の中身(`openLine`)と byte 一致か」(#1087)。
             * ⚠ `openLine` が見るのは**画面が見ていた本文と、ここで読んだ本文**の食い違いで、
             * 読んでから書くまでの間(ここ)の割り込みは見ない ── そこは `expectHash` の仕事である。
             * ⚠ 別の窓が**行を 1 本足していた**ら、
             * 同じ番号は**別の項目**を指す ── 当て直すと**押していない項目が
             * 裏返る**。⚠ 追記(`REQUEST_APPEND`)が当て直してよいのは、あちらが
             * **見出しの名前**で当てていて、しかも user が打った字を捨てさせない
             * ためである ── ここは押し直しが 1 クリックなので、断るほうが安い。
             */
            const stamps = await store.persistEntry(
              {
                lid: ev.lid,
                title: ev.title,
                archetype: ev.archetype,
                body: newBody,
                entryOrder: ev.entryOrder,
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              },
              /**
               * 🔴 **リストをそろえる回だけ履歴に積む**(#1173)。⚠ 1 回で何件も動くので、
               *   間違えたら版から戻せる(「元に戻す」の知らせは段②)。他の書換(1 件の印・
               *   改名)は amend のまま ── 履歴を印の数だけ伸ばさない。
               * 🔴 **表の行・列を消す回も積む**(#1087 の見直し 2026-10-13)── 1 回で 1 行 / 1 列ぶんの
               *   セルが消え、確認も「元に戻す」も無い。隣の「＋」のつもりで押し違えたら、版から戻すしか無い。
               */
              {
                expectHash: contentHash64Hex(body),
                // 🔴 本文だけを書く(#1087)── 題名・並び・種類は disk の値を保つ
                keepMeta: true,
                ...(ev.rewrite.kind === 'task-run' ||
                (ev.rewrite.kind === 'csv-shape' && ev.rewrite.mode === 'remove') ||
                /**
                 * 🔴 **表の形変えで桁揃え・区切りの字が落ちる回も積む**(#1087 の見直し 2026-10-14)。
                 * ⚠ 落ちない回は積まない(`tableFormatDropsInfo`)── 履歴を形変えの数だけ伸ばさない。
                 */
                (ev.rewrite.kind === 'table-format' &&
                  tableFormatDropsInfo(body, ev.rewrite.line, ev.rewrite.to)) ||
                /**
                 * 🔴 **付箋・線を消す回と、テンプレートでまとめて置く回も積む**(#1087 の見直し 2026-10-14)。
                 * 付箋を消すと中の字、線を消すと色・太さ・矢じりの設定が本文から消え、確認の字は
                 * 「取り消せません」だった。テンプレートは最大 8 枚 + 線を 1 回で置くので、取り消す道が
                 * 版しか無い。⚠ 1 枚だけ置く回(`template` 無し)は積まない ── 置いた物は「この付箋を消す」
                 * で戻せ、履歴を置いた数だけ伸ばさない。
                 */
                ev.rewrite.kind === 'place-remove' ||
                // 🔴 話者を直す回も積む(#952 B6)── 名前の付け替え・統合は元へ戻す道が版しか無い
                ev.rewrite.kind === 'speakers-fix' ||
                widgetState ||
                workDelete ||
                ev.rewrite.kind === 'place-line-remove' ||
                // 🔴 付箋の字を書き換える回も積む(#1662 1)── 書き換えた字は元へ戻す道が版しか無い
                ev.rewrite.kind === 'place-text' ||
                // 🔴 動かす・大きさ・色・形・回転・前後・グループ(依頼 118-2 / 236)── 「元に戻す」の行き先になる版を残す
                placeUndo !== null ||
                (ev.rewrite.kind === 'place-add' && (ev.rewrite.template !== undefined || ev.rewrite.image !== undefined))
                  ? { checkpoint: true }
                  : {}),
              },
            );
            if (stamps.conflict === true) {
              dispatcher.dispatch({
                type: 'OP_FAILED',
                // 🔑 ファイル名の回は、題名だけが先に変わっている ── 何が変わらなかったかを言う(#1220)
                error:
                  ev.rewrite.kind === 'attachment-name'
                    ? 'ファイル名は変えられませんでした(別のタブまたはウィンドウがこのノートを書き換えました。もう一度変えてください)'
                    : '別のタブまたはウィンドウがこのノートを書き換えたため、反映できませんでした(もう一度押してください)' +
                      typedCellNote(ev.rewrite),
                ...rewriteRefusedLids(ev.lid, ev.rewrite.kind),
              });
              return;
            }
            if (!disposed)
              dispatcher.dispatch({
                type: 'BODY_REWRITTEN',
                lid: ev.lid,
                body: newBody,
                rewrite: ev.rewrite,
                /**
                 * 🔴 **足した行を「結果から」取り出す**(#684 段④、取り消しのため)。
                 * ⚠ 挿し込みの規則(前後に空行を追加する作法)を写さない ── `REQUEST_APPEND`
                 *   と**同じ 1 本**(`insertedLines`)を通す(§7)。
                 * ⚠ 差し込み以外では渡さない(`lastAppend` を触るのはこの書換だけ)。
                 */
                ...(ev.rewrite.kind === 'insert-lines'
                  ? {
                      inserted: insertedLines(body, newBody),
                      insertedAt: insertedRun(body, newBody)?.at ?? null,
                    }
                  : {}),
                status: ext.status,
                date: ext.date,
                archived: ext.archived,
              });
            stamp(ev.lid, stamps);
            /**
             * 🔴 **色を選び直した回は、元と新しい綴りを言う**(#1254 §2 欠陥 5)。
             * ⚠ **本文へ入った後**にだけ言う(ここは `persistEntry` が通り、競合でも落ちてもいない
             *   枝)── 書けなかった回に「書き換えました」と言わない。同じ色を選んだ回は上の
             *   `newBody === body` で既に返っている(言う物が無い)。
             */
            if (ev.rewrite.kind === 'color' && !disposed)
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: colorRewriteNotice(ev.rewrite.from, ev.rewrite.to),
              });
            /**
             * 🔴 **ファイル名が実際に変わった回は、元と新しい名前を言う**(#1264 §1)。
             * ⚠ 欄に触れて離れただけでも書き換わるので、黙らない。本文へ入った後にだけ言う
             *   (競合・失敗の枝は上で返っている)。変わらなかった回は上の `newBody === body` で返っている。
             */
            /**
             * 🔴 **話者を直した直後に「元に戻す」を出す**(#952 B6)。置き場は表の行・列を消した直後と同じ。
             * ⚠ 本文へ入った後にだけ言う(競合・失敗の枝は上で返っている)。何が変わったかを数えて言う。
             */
            if (ev.rewrite.kind === 'speakers-fix' && !disposed) {
              const fixed = fixSpeakers(body, ev.rewrite.renames, transcriptLinesOf(body), new Date(ev.rewrite.at));
              const revAfter = await newestRevId();
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: speakersFixNotice(fixed?.renamed ?? 0, fixed?.transcriptLines ?? 0),
                ...(revAfter !== undefined && revAfter !== revBefore
                  ? { restoreUndo: { lid: ev.lid, revId: revAfter } }
                  : {}),
              });
            }
            /**
             * 🔴 **ウィジェットの状態を書いた / 消した回を言う**(PR-08)。本文へ入った後にだけ(競合・失敗の枝は上で返っている)。
             * 「元に戻す」は書く前の版へ(表の行・列を消した直後と同じ置き場)。
             */
            if (ev.rewrite.kind === 'widget-state' && !disposed) {
              const revAfter = await newestRevId();
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message:
                  ev.rewrite.state === null
                    ? 'ノートに保存したウィジェットの状態を削除しました'
                    : 'ウィジェットの状態をノートに保存しました',
                ...(revAfter !== undefined && revAfter !== revBefore
                  ? { restoreUndo: { lid: ev.lid, revId: revAfter } }
                  : {}),
              });
            }
            if (ev.rewrite.kind === 'chapter-split' && !disposed)
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: `この章を『${ev.rewrite.childTitle}』に切り出しました(元のノートには見出しとリンクが残ります。戻すには、見出しを右クリックして「切り出した章を元に戻す」)`,
                open: ev.rewrite.childLid,
              });
            if (ev.rewrite.kind === 'attachment-name' && !disposed)
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: attachmentNameRewriteNotice(
                  readAttachmentMeta(body).name,
                  readAttachmentMeta(newBody).name,
                ),
              });
            if (run !== null && runTo !== null && runUndo && !disposed) {
              // 件数(と、繰り返しを飛ばした数)を言い、隣に「元に戻す」(押すと押す前の版へ戻る)
              const revAfter = await newestRevId();
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: taskRunNotice(run, runTo),
                ...(revAfter !== undefined && revAfter !== revBefore
                  ? { restoreUndo: { lid: ev.lid, revId: revAfter } }
                  : {}),
              });
            } else if (run !== null && runTo !== null && run.skipped.repeat > 0 && !disposed)
              dispatcher.dispatch({ type: 'OP_NOTICE', message: taskRunNotice(run, runTo) });
            /**
             * 🔴 **表の行・列を消した直後に「元に戻す」を出す**(#1662 5。Gemini 裁定 = #1163 依頼 48 の 5 = A)。
             * 追記・移動・ゴミ箱と同じ置き場(画面の下の知らせの隣)。押すと消す前の本文の版へ戻す。
             */
            if (ev.rewrite.kind === 'csv-shape' && shapeRemove && !disposed) {
              const revAfter = await newestRevId();
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: ev.rewrite.what === 'row' ? '表の行を消しました' : '表の列を消しました',
                ...(revAfter !== undefined && revAfter !== revBefore
                  ? { restoreUndo: { lid: ev.lid, revId: revAfter } }
                  : {}),
              });
            }
            /**
             * 🔴 **計った時間の行を消した直後に「元に戻す」を出す**(#683 ①)。置き場は表の行・列を消した直後と同じ。
             */
            if (workDelete && !disposed) {
              const revAfter = await newestRevId();
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: '計った時間の行を消しました',
                ...(revAfter !== undefined && revAfter !== revBefore
                  ? { restoreUndo: { lid: ev.lid, revId: revAfter } }
                  : {}),
              });
            }
            /**
             * 🔴 **付箋を動かした直後に「元に戻す」を出す**(依頼 118-2 / 236)。置き場は表の行・列を消した直後と同じ
             * (画面の下の知らせの隣)。押すと書く前の版へ戻る。
             */
            if (placeUndo !== null && !disposed) {
              const revAfter = await newestRevId();
              dispatcher.dispatch({
                type: 'OP_NOTICE',
                message: placeUndo,
                ...(revAfter !== undefined && revAfter !== revBefore
                  ? { restoreUndo: { lid: ev.lid, revId: revAfter } }
                  : {}),
              });
            }
          } catch (e) {
            // toggle の失敗は非致命(local state は動いておらず、再クリックが
            // retry)── phase を落として app を止めない(P3-6b review #1)
            if (!disposed)
              dispatcher.dispatch({
                type: 'OP_FAILED',
                error:
                  ev.rewrite.kind === 'attachment-name'
                    ? `ファイル名は変えられませんでした(${errorText(e)})`
                    : errorText(e) + typedCellNote(ev.rewrite),
                ...rewriteRefusedLids(ev.lid, ev.rewrite.kind),
              });
          }
        });
        break;
    }
  });

  const dispose: StoreEffects = (): void => {
    disposed = true;
    // ⚠ 探す面の待ちの手も止める(解いた後に worker を叩かない)
    if (detailTimer !== null) clearTimeout(detailTimer);
    detailTimer = null;
    unsubscribe();
  };
  /**
   * ⚠ **その場の tail を掴んでから待つ** ── `queue` は `enqueue` が差し替える
   * 変数なので、待った後にもう一度見て「増えていない」ことまで確かめる。
   * ⚠ chain は `then(op, op)` で失敗しても続くので、ここで reject は起きない。
   */
  /**
   * 🔴 **chain に載せて、結果を返す**(上の注記)。
   * ⚠ chain 自身は `then(op, op)` で**失敗しても続く**ので、ここで投げた仕事が
   *   後続を巻き添えにすることは無い。
   */
  dispose.run = <T,>(job: () => Promise<T>): Promise<T> => {
    const out = queue.then(job, job);
    // ⚠ chain へ戻すのは**失敗を握った版**(呼び側は下の `out` で受け取る)
    queue = out.then(
      () => undefined,
      () => undefined,
    );
    return out;
  };

  dispose.settled = async (): Promise<void> => {
    for (let round = 0; round < SETTLE_ROUNDS_MAX; round += 1) {
      const tail = queue;
      await tail;
      if (queue === tail) return;
    }
  };
  return dispose;
}

/**
 * 🔴 **本文の書き換えが断られたノート**(#2319)── 先に「ドロップした所に入れました」等と言った側が取り下げる手がかり(`errorAbout`)。
 * ⚠ ファイル名の書き換え(`attachment-name`)は載せない ── 題名は先に書けているので、「題名を…に変えました」は事実のまま
 *   (断りの字が「ファイル名は変えられませんでした」と言う)。
 */
function rewriteRefusedLids(lid: string, kind: string): { lids?: readonly string[] } {
  return kind === 'attachment-name' ? {} : { lids: [lid] };
}

/** 題名を知らせに入れる長さの上限(1 行が溢れない。`rename-undo.ts` と同じ)。 */
const KEPT_TITLE_MAX = 24;

/**
 * 🔴 **書き換えなかった `[[旧い題名]]` の 1 行**(#2406 / 外部レビュー Q-086)。無ければ `''`。
 * ⚠ 題名は「」で囲む(メッセージに残す時に中身を伏せる ── `sanitizeMessageText`)。
 */
export function renameKeptLinksLine(oldTitle: string, kept: { notes: number; reason: 'same-title' | 'old-title-shared' | 'unwritable' } | undefined): string {
  if (kept === undefined || kept.notes <= 0) return '';
  const t = [...oldTitle.trim()];
  const shown = t.length > KEPT_TITLE_MAX ? `${t.slice(0, KEPT_TITLE_MAX).join('')}…` : t.join('');
  // 🔴 **今どうなったかを先に書く**(#2410 / Q-086 の足し)── 直す前は理由だけで、リンクが今どこを指すか分からなかった
  const head = `${kept.notes} 件のノートの「[[${shown}]]」は`;
  if (kept.reason === 'old-title-shared') return `${head}、同じ題名のほかのノートを指します(書き換えていません)`;
  const why = kept.reason === 'same-title' ? '同じ題名のノートがほかにあるので' : '新しい題名は [[ ]] の中に書けない字を含むので';
  return `${head}、リンク先が無くなりました(${why}、書き換えていません)`;
}

/** 題名を知らせに入れる時の切り方(「」で囲む。長い題名は `KEPT_TITLE_MAX` 字で切る)。 */
export function shownLinkTitle(title: string): string {
  const t = [...title.trim()];
  return t.length > KEPT_TITLE_MAX ? `${t.slice(0, KEPT_TITLE_MAX).join('')}…` : t.join('');
}

/**
 * 🔴 **新しい題名の `[[題名]]` が、これから名前を変えたノートを開く 1 行**(#2414 / 外部レビュー Q-090)。無ければ `''`。
 * ⚠ 直す前は、同じ題名のノートが既に在る題名へ変え、変えた方が一覧で上に来ると、ほかのノートのリンクの行き先が
 *   字も見た目も同じまま入れ替わり、何も言わなかった(画面 1 回)。
 */
export function renameTakeoverLine(newTitle: string, takeover: { notes: number } | undefined): string {
  if (takeover === undefined || takeover.notes <= 0) return '';
  return `${takeover.notes} 件のノートの「[[${shownLinkTitle(newTitle)}]]」は、これからこのノートを開きます(前は同じ題名のほかのノートを開いていました)`;
}
