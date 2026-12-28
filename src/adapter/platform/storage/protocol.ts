/**
 * storage worker ⇄ main thread の message 契約(設計 doc §4.4)。
 * メインスレッドは query/command を投げるだけで、sqlite は worker 内に閉じる。
 */
import type { DataflowEvalRequest, DataflowEvalResult } from '@features/dataflow/eval-request';
import type {
  StorageProfileResult,
} from '@features/storage/storage-profile';
import type { EntryMetaRow, EntryStamps, EntryUpsert } from './schema';
import type {
  GroupResult as QueryGroupResult,
  KeyResult as QueryKeyResult,
} from '@features/query/group-by';
import type { ImportRemap } from '@features/import/body-remap';
import type { TaskScan } from '@features/schedule/task-cards';
import type { ContactScan } from '@features/contact/contact-card';
import type { WorkLogScan } from '@features/timer/work-log';
import type { SnippetScan } from '@features/snippet/snippet-table';
import type { SearchDetailRow } from '@features/filter/search-snippet';
import type { KindTally } from '@features/entry-kind-count';
// 🔴 「これは何の file か」の正本は features 層に 1 つだけ在る(§7)
import type { SqliteConvertGuestSource } from '@features/query/sql-guest-source';
import type { SqliteExportedTable } from '@features/query/sqlite-ndjson';

export type StorageRequest =
  /**
   * 🔴 **`memory` と `image` は可搬単一 HTML のためだけに在る**(#400 段③)。
   *
   * - `memory: true` ── **OPFS を試さない**。⚠ これは fallback ではないので
   *   `fallbackReason` は載らない(載せると、選んだ形を「落ちた」と告げてしまう)。
   * - `image` ── 器から読んだ、または焼き込まれた DB 画像。**schema を当てる前に**
   *   deserialize する(古い版の画像でも、そのあと移行が走る)。
   *
   * ⚠ 素の PKC3(`https://` 配信)はどちらも渡さない ── **渡さない限り、
   * この op の振る舞いは 1 バイトも変わらない**。`tests/adapter/storage-worker-image.test.ts`
   * が「既定は `opfs-sahpool` を試す」を pin している。
   */
  | {
      op: 'init';
      dbName: string;
      journalMode?: JournalMode;
      memory?: boolean;
      image?: Uint8Array;
    }
  /**
   * 🔴 **いまの DB を 1 枚の画像にする**(#400 段③)。
   *
   * ⚠ 出した画像は **wasm heap に丸ごと割り当てられる**(設計 doc §3 の実測:
   * 33MB の画像を出した走りで heap が 81MB まで伸び、**縮まない**)── だから
   * 呼び側は**束ねて遅らせる**(`portable-persist.ts`)。
   */
  | {
      op: 'exportImage';
      /**
       * 🔴 **メッセージ(・処理の記録)を除いた画像にする**(台帳 #1852 束 L1。依頼 216 / 344)── 人に渡す
       * PKC3 入り HTML 用。送り主の知らせ(使った機能と時刻)を、受け取った人の「未読」に出さない。
       * ⚠ 自動の保存(`portable-persist`)は渡さない ── そちらは自分の DB の全部を残す。
       * ⚠ 除くのは書き出す間だけ:画像を取ったあと、worker が同じ行を元へ戻す(DB のメッセージは減らない)。
       */
      withoutMessages?: boolean;
      /**
       * 🔴 **残す器**(#1455 レビュー 🔴2)── `withoutMessages` のとき、これ以外のワークスペースの行を画像から除く。
       * 呼ぶタブは**自分が開いている器**(`cid`)を渡す。⚠ 渡さないと worker は「次に開く器の印」で決める ──
       * 別のタブで切り替えた後は印 ≠ このタブの器で、別の器が人に渡るファイルに入りうる。
       */
      keepCid?: string;
      /**
       * 🔴 **選んだノートだけの画像にする**(#1038 A2。「選んだ N 件」の PKC3 入り HTML)。
       * 🔑 本体の DB には一切書かない ── worker が**新しい空の DB**を作り、`lids` の行・両端が `lids` の中にあるつながり・
       *   `assetKeys` の添付の目録だけを SQL で写して、その画像を返す(履歴・ゴミ箱・メッセージは写さない)。
       * ⚠ 閉包(何を入れるか)は呼び側が `features/export/portable-closure.ts` で決める。ここは決めない。
       */
      only?: { cid: string; lids: string[]; assetKeys: string[] };
    }
  /**
   * 🔴 **入れ物ごと捨てる**(#986 段③)── **壊れた DB でも効く**唯一の消し方。
   *
   * ⚠ `DELETE FROM …` は使えない ── このボタンが要る場面は「DB が壊れている」で、
   *   そこへ SQL を打つと `rc 11` で落ちる(`storage-worker.ts` の `sahPool` の注記)。
   * ⚠ **これを呼んだ worker は、以後どの op にも答えられない**(DB を閉じて捨てるので)。
   *   呼び側は**必ず読み込み直す**。
   */
  | { op: 'wipeStorage' }
  | { op: 'openContainer'; cid: string; title?: string }
  /**
   * 🔴 **この端末のコンテナ id を決める**(#260)。
   *
   * 直す前は `main.ts` が `'default'` という**全インストール共通の定数**を渡して
   * いた。`pkc://<cid>/entry/<lid>` の「自分のコンテナか」は**文字列の等値**で
   * 決まるので、**他人の PKC3 が書いた参照**が「自分のもの」と判定されていた。
   *
   * 🔑 **選ぶのと作るのを 1 回の op に閉じる。** 既に在ればそれを返し、
   * 無ければその場で採番して挿す ── worker は単一 queue なので、この 1 op の
   * 中では**割り込まれない**。分けて書くと(読んで、無ければ書く)、
   * 初回起動の 2 枚のタブが**別々の cid を挿して器が 2 つに割れる**
   * (follower も holder の worker を通るので、この形なら起きない)。
   *
   * ⚠ **既存の DB は `'default'` のまま返る** ── cid は全テーブルの区画鍵
   * (`WHERE cid = ?`)なので、採番し直すと**既存データがまるごと見えなくなる**。
   * 移行は「既存はそのまま、新規から実体を持つ」でよい(#260 の推薦)。
   */
  | { op: 'resolveContainer'; title?: string }
  /**
   * 生きている器の id を全部返す(#260)。
   * ⚠ **添付の掃除がこれを使う** ── IDB の key は `${cid}:${assetKey}` なので、
   *   「どの器にも属さない接頭辞」= 残骸である、と判定できるのはここだけ。
   *   現に器は 1 つしか作られないが、**`[cid]` で代用しない** ── 将来
   *   器が増えたときに、掃除が**他の器の bytes を消す**形になる。
   */
  | { op: 'listContainerIds' }
  /**
   * 🔴 **ワークスペース(= 器)の一覧**(#1455)。名前・ノートの数・使用中かを返す。
   * ⚠ 使用中 = 次の起動で開く器(`resolveContainer` が返す物)。切り替えの印は `workspaces` 表の 1 行だけ。
   */
  | { op: 'listWorkspaces' }
  /** 🔴 新しいワークスペース(空の器)を足す(#1455)。⚠ 使用中は動かさない(切り替えは `switchWorkspace`)。 */
  | { op: 'createWorkspace'; title: string }
  /**
   * 🔴 使うワークスペースを切り替える(#1455)。次の `resolveContainer` からその器を開く
   * (呼び側が読み込み直す)。⚠ 実在しない cid は断る。
   */
  | { op: 'switchWorkspace'; cid: string }
  | { op: 'renameWorkspace'; cid: string; title: string }
  /**
   * 🔴 ワークスペースを丸ごと削除する(#1455)。⚠ **使用中は削除できない / 最後の 1 つは残す**。
   * 添付の実体(IndexedDB)は、器の一覧から外れた接頭辞として次の整理(残骸の掃除)で消える。
   */
  | { op: 'deleteWorkspace'; cid: string }
  | { op: 'listEntryMetas'; cid: string }
  /**
   * 🔴 **system 領域のノートだけを一覧する**(設計 doc §1.1、段①)。
   *
   * ⚠ `listEntryMetas` は system 領域を**出さない**(領域の判定は `entries.realm`
   *   1 か所 ── schema.ts の `USER_REALM_SQL`)。この op はその裏側で、
   *   段②以降「メッセージ」のノートを開くために使う。段①ではまだ system 領域の
   *   ノートを作る経路が無いので、常に空配列を返す(実害は無い)。
   */
  | { op: 'listSystemEntries'; cid: string }
  /**
   * 🔴 **メッセージ 1 件を追記する**(設計 doc §7、段②a)。
   *
   * ⚠ **1 tx で「無ければ作る + 追記 + 上限で切る」を閉じる** ── 読んでから
   *   書くまでの間に別のタブが書くと、その分を消してしまう(#178 と同じ形)。
   * ⚠ **履歴(revisions)は積まない** ── メッセージは会話の記録であって、
   *   「戻したい過去の版」ではない。
   * ⚠ `section` は呼び側(`postMessage`)が組んだ**そのまま足す完成品**である ──
   *   worker は種類・出所・文の中身を知らない(判断を 1 か所に置く、CLAUDE.md §7)。
   * ⚠ `lid` は `sys-messages` / `sys-jobs` の 2 つだけを想定するが、
   *   worker 側では名指しでは検めない(判定を増やさない ── 呼び側 1 か所で足りる)。
   */
  | { op: 'appendMessage'; cid: string; lid: string; title: string; section: string; cap: number }
  /**
   * 🔴 **タグの色を全部返す**(#1457)。`settings` 表の `scope = 'tag-color:<cid>'` の行。
   * ⚠ 壊れた行(JSON でない / `#rrggbb` でない)は**返さない**(読み手に検めさせない)。
   */
  | { op: 'listTagColors'; cid: string }
  /**
   * 🔴 **タグの色を 1 つ付ける / 外す**(#1457。`color: null` = 外す)。
   * ⚠ 1 タグ 1 行の書込なので、別の窓が別のタグの色を付けても**互いを消さない**
   *   (表ごと書き戻す形にしない)。`key` は `tagColorKey`(大小無視)── 呼び側が作る。
   */
  | { op: 'putTagColor'; cid: string; key: string; tag: string; color: string | null }
  /**
   * 🔴 **ノートのピン留めを留めた順に返す**(#1377)。`settings` 表の `scope = 'note-pin:<cid>'` の行。
   * ⚠ 器(コレクション)に属するデータ ── 端末の好みではない。ノートの本文・更新日時は一切変えない。
   *   バックアップ(`container.json` の `notePins`)と別の端末へ運ばれる。
   */
  | { op: 'listNotePins'; cid: string }
  /**
   * 🔴 **ノートのピン留めを 1 つ付ける / 外す**(#1377)。`prune` = 同じ tx で**消えたノートのピンも掃除する**lid。
   * ⚠ 1 ノート 1 行の書込なので、別の窓が別のノートをピン留めしても**互いを消さない**。
   * ⚠ 上限(`MAX_NOTE_PINS_STORED`)は新しい lid だけ断る(外す・掃除は通す)。
   */
  | { op: 'putNotePin'; cid: string; lid: string; on: boolean }
  /**
   * 🔴 **ノートの色ラベル**(#1982 段 4)。`settings` 表の `scope = 'note-label:<cid>'`(1 ノート 1 行。`k` = lid、`v` = 色の番号 1〜8)。
   * ⚠ 器に属するデータ(ピン留めと同じ)── 本文・更新日時・履歴には触れず、バックアップ(`container.json` の `noteLabels`)と一緒に運ばれる。
   */
  | { op: 'listNoteLabels'; cid: string }
  /** 色ラベルを付ける / 外す(`color: null` = 外す)。1 ノート 1 行の書込なので、別の窓の別ノートを互いに消さない。 */
  | { op: 'putNoteLabel'; cid: string; lid: string; color: number | null }
  /**
   * 🔴 **カンバンの札(チェック項目)を集める**(#277 段②)。
   *
   * ⚠ カンバンが**全ノートの本文を読まない**ための門である ── 面を開くたびの
   *   全文走査を作らない(#212 と同じ穴を掘らない)。
   * 🔑 絞り込みは保存時に書いた列(`task_total`)で、索引が効く。
   * 🔴 **本文は worker から出さない** ── 舐めるのは worker の中で、
   *   主スレッドへ返すのは**項目だけ**である(#184 の全文走査と同じ型。
   *   不可侵指示 2026-07-27「速やかな破棄」)。
   * ⚠ 列は**多めに数えた候補**なので、読んだ結果 0 件のノートは在る
   *   (無害 ── 札が出ないだけ)。
   */
  | { op: 'taskScan'; cid: string }
  /**
   * 🔴 **連絡先を集める**(#278 段①)。⚠ 予定(`taskScan`)と**同じ形**。
   * ⚠ 候補を列で絞れない(「`tel:` を持つ」は抽出列に無い)ので**全件を読む** ──
   *   だから**タブを開いた人にだけ**走らせる(呼び側の規律)。
   */
  | { op: 'contactScan'; cid: string }
  /**
   * 🔴 **計った時間(本文の「作業」の行)を集める**(#683 ①)。⚠ `contactScan` と**同じ形**。
   * 🔑 候補は SQL の `LIKE` で絞る(「作業 」を含む本文だけを JS で読む)── 全部を JS へ運ばない。
   *   それでも全件の表を走るので、**タブを開いた人にだけ**走らせる(呼び側の規律)。
   * 🔴 本文は worker から出さない ── 返るのは行(`WorkRun`)だけ。
   */
  | { op: 'workLogScan'; cid: string }
  /** 🔴 雛形を集める(#196 / B-2)。⚠ 候補は archetype で絞るので普通のノートは読まない。 */
  | { op: 'snippetScan'; cid: string }
  | { op: 'getBody'; cid: string; lid: string }
  /**
   * 指定した lid の本文だけを **1 往復で** 取る(P7b review L-7)。
   *
   * ⚠ `listBodies` とは用途が違う ── あちらは「全件を順に、バイト数で割って」で、
   * こちらは「**この数件だけ**」。ランチャーは添付の frontmatter しか要らないのに
   * `getBody` を添付の件数ぶん呼んでいて、単一 queue の store が
   * その回数ぶん待たされていた(本文読込・保存が後ろに並ぶ)。
   * ⚠ **無い lid は結果に出ない**(呼び側は「読めたものだけ」を受け取る)。
   * ⚠ 呼び側が上限を持つ ── ここは渡された分をそのまま返す
   */
  | { op: 'getBodies'; cid: string; lids: string[] }
  /**
   * 添付の key から**所有 entry** を引く(#100 段② ── 本文の
   * `pkc://<自分>/asset/<key>` を押したとき、所有ノートへ飛ぶための逆引き)。
   * ⚠ 判定は**狭く当てる**(`archetype='attachment'` かつ frontmatter の
   * `attachment.asset_key` が等値)── `scanAssetRefs`(GC の false-keep 側)を
   * 流用しない。本文に `asset:<key>` と**書いただけ**の text ノートへ飛ぶと、
   * 「所有者へ飛ぶ」が別ノートへ飛ぶ誤爆になる(Issue #100 の名指しの罠)。
   */
  | { op: 'findAssetOwner'; cid: string; assetKey: string }
  /**
   * 🔴 **この添付を差し替えると、ほかに何が新しい版になるか**(#1163 依頼 211・293)。
   * ⚠ 読むだけ(書かない)。中身が同じファイルは 1 つにまとめて持っているので、同じファイルを指す添付のノートが
   *   ほかにもあれば、差し替えたときにそのノートを指していた本文のリンクも新しい版になる。保存の前にそれを数えて見せる。
   *   数える規則は書き換える側(`replaceAssetRefs` の `rewriteAssetRefs`)と同じ関数。
   */
  | { op: 'assetShareProbe'; cid: string; targetLid: string }
  /**
   * 🔴 **本文の全文検索**(#181)。題名だけの絞り込みでは、ノートが増えると
   * 辿れない。⚠ **本文は主スレッドに常駐していない**ので、これは SQL 側の仕事。
   * ⚠ 引き方(FTS / LIKE)の規則は `features/filter/search-query.ts` が 1 か所で持つ
   * ── worker は決めない(2 か所に規則を生やさない)。
   */
  | {
      op: 'searchEntries';
      cid: string;
      query: string;
      limit?: number;
      /**
       * 🔴 **書いた字のまま引く**(台帳 #1852 の束 B2)。既定は「揃えた字(全角半角・濁点)・隠したメモとリンクの宛先の字を
       * 除いた本文」を引くが、**リンクの宛先の字(`asset:` の key など)を本文から探す内部の用途**はこちら。
       * ⚠ 1 句として LIKE で引く(語の区切り・揃えは無い)。
       */
      raw?: boolean;
      /**
       * 🔴 **開いているフォルダの中身(その lid の全部)**(#1163 依頼 336 A「200 件で切れる件も直す」)。
       * ⚠ 直す前は全体で先に 200 件集めてから画面がフォルダで絞ったので、一致が多いとフォルダの中の一致が出なかった。
       * 🔑 渡すと、全体の先頭 200 件**に加えて**この中の先頭 200 件も返す(全体の当たりを読む面 ── 2 ペイン・種類の札 ──
       *   は今までどおり)。`truncated` は**この中で**切ったかを言う(「ほかにもあります」を出すのはフォルダの表)。
       */
      within?: readonly string[];
    }
  /**
   * 🔴 **探す面のための検索**(#680)── 題名 + 本文の抜粋 + 関連度を返す。
   * ⚠ `searchEntries` と別の op なのは、返す物が違うからである(あちらは lid だけ ──
   *   左の列の絞り込みは並びを変えない)。抜粋の印は `features/filter/search-snippet.ts`。
   * ⚠ ゴミ箱の中は返さない(行を押すと小窓で開くので、一覧に無い物を開かせない)。
   */
  | { op: 'searchDetail'; cid: string; query: string; limit?: number }
  /**
   * 🔴 **このノートを参照しているのはどれか**(#348、user 裁定 2026-08-23)。
   * ⚠ 探すのは本文の `entry:<lid>` ── ノート間リンクの**唯一の形**である。
   */
  | { op: 'findBacklinks'; cid: string; lid: string; limit?: number }
  /**
   * 🔴 **リンクのない言及**(#1966 4-1)── このノートの題名が、ほかのノートの本文に**ただの字として**出ている所。
   * 合否は `findUnlinkedMentions`(コード・リンクの中は数えない)。返すのはノートと箇所の数だけ(本文は返さない)。
   */
  | { op: 'findUnlinkedMentions'; cid: string; lid: string; limit?: number }
  /**
   * 🔴 **言及をリンクに変える**(#1966 4-1)── `sourceLid` の本文の言及を `[字](entry:<lid>)` に包む。
   * ⚠ 走査も書込も worker の 1 tx(`renameLinkTexts` と同じ理由)。履歴に 1 版積む(包む前へ戻せる)。
   */
  | { op: 'linkMentions'; cid: string; lid: string; sourceLid: string; keepLatest?: number }
  /**
   * 🔴 **前の日の未完了を引き継ぐ**(#1966 4-4)── `sourceLid`(前の日)の未完了を `lid`(今日)の末尾へ写し、
   *   前の日の行は引き継いだ印に変える。⚠ 2 冊の走査と書込を worker の 1 tx に閉じ込める(片方だけ書けた、を作らない)。
   *   どちらにも履歴を 1 版積む。
   */
  | { op: 'carryOverTasks'; cid: string; lid: string; sourceLid: string; keepLatest?: number }
  /**
   * 🔴 **frontmatter で束ねる**(#184 ── 集計の面)。
   *
   * ⚠ **本文を主スレッドへ運ばない**。束ねるには本文が要るが、`getBodies` で全件を
   * 渡すと不可侵指示(2026-07-27「ゼロコピー、生成物の速やかな破棄」)に正面から当たる
   * ── だから**全文検索と同じ型**にする:重い舐めは worker、返すのは**束ねた結果**だけ。
   * 題名は主スレッドの `entryMetas` に既に在るので、表を描くのに本文は要らない。
   *
   * ⚠ worker が読むのは**本文の先頭だけ**(`substr`)。frontmatter は定義上
   * 「本文の先頭の `---` 囲み」なので、全文を読む理由が無い。
   *
   * ⚠ **目録と表は 1 回の走査で返す**(`key` を渡せば表も付く)── 別々の op に
   * すると、面を開くたびに DB の全件走査が **2 回**走る(レビュー B-3)。
   */
  | { op: 'queryScan'; cid: string; key?: string }
  /**
   * 🔴 **スマートフォルダの中身を集める**(#421 段①)。
   *
   * ⚠ **走査は集計と同じ型** ── 本文の**先頭だけ**を 500 件ずつ舐め、
   * 主スレッドへ返すのは **lid だけ**である(不可侵指示「ゼロコピー」)。
   * ⚠ **条件は worker では解釈しない** ── 当て方の規則は
   * `features/smart/smart-spec.ts` が 1 か所で持つ(worker は渡すだけ)。
   * ⚠ `lid` は**そのスマートフォルダ自身** ── 自分を当たりに含めないために要る。
   */
  /**
   * 🔴 **スマートフォルダの走査**(#421)。
   * ⚠ **境目の時刻は呼び側が作って渡す**(`updatedFrom` / `createdFrom`)──
   *   worker に時計を持ち込むと、走らせるたびに答えが変わって test が書けない。
   */
  | {
      op: 'smartScan';
      cid: string;
      lid: string;
      tags: readonly string[];
      kind: string | null;
      updatedFrom: string | null;
      createdFrom: string | null;
      dated: boolean | null;
      /** 題名か本文にこの語(#421 段③)。⚠ 引き方は `planSearch` が 1 か所で持つ。 */
      text: string | null;
      /** チェック項目がある / 無い(#421 段④)。⚠ 確定は本文を読む側が持つ。 */
      tasks: boolean | null;
      /** 未処理のチェック項目がある / 無い(#421 段④)。 */
      openTasks: boolean | null;
      /** 色ラベルの番号(#1982 段 4)。器の `settings` 表(`note-label:<cid>`)を SQL で引く。 */
      label?: number | null;
    }
  /**
   * 本文を **まとめて** 取る(P6d ── 書出し用)。
   *
   * ⚠ `getBody` を N 回呼ぶと 5000 entry の書出しが 5000 往復になる。
   * `after` で続きから読み、**1 メッセージの合計バイト数**で切る
   * (`importRevisionChains` の `REVISION_BATCH_BYTES` と同じ作法 ──
   * postMessage に全量を載せない)。
   * 🔑 **鎖と違って body は割ってよい**(1 entry = 1 独立単位)ので、
   * `batchChains` が持つ「割ると静かに落ちる」問題は無い。
   *
   * 🔴 **カーソルは並び順と同じ複合キー**(`entry_order` + `lid`)。
   * `entry_order` 単独では**取りこぼす** ── `entry_order` に UNIQUE は無く、
   * app-state 自身が「trash 復元と CREATE の並行採番は重複しうる」と明記している。
   * 境界の順序値を共有する残りの行が全部飛び、**バックアップの中身が減る**
   * (実証済み: 同じ entry_order の 5 件 → 1 件しか出ない)。
   * ⚠ lid だけを持ち回って worker 側で順序値を引き直すのも**駄目** ── その行が
   * 消えていると位置が解決できず、先頭から読み直して重複する。
   */
  | {
      op: 'listBodies';
      cid: string;
      after?: { entryOrder: number; lid: string };
      maxBytes: number;
    }
  /**
   * 🔴 **user が打った SQL を、読むだけで走らせる**(#681 段②)。
   *
   * > user の言葉 2026-09-03:「**内蔵の sqlite を最大限活用したインスタントな
   * > csv や sqliteDB のクエリアプリ**」
   *
   * ## ⚠ 安全は**字ではなく engine** に置く
   *
   * 打つ前に `features/query/sql-guard.ts` が字で見分けるが、**あれは断る理由を
   * 読める字で言うための門**であって境ではない(字で見分ける以上、知らない書き方は
   * 漏れうる)。🔑 ここでは 2 つの engine の門を通す ── どちらも同梱 3.53.0 で実測済み
   * (`tests/adapter/sqlite-capabilities.test.ts` が pin):
   * - `PRAGMA query_only = 1` ── 書き込みは `SQLITE_READONLY` で断られる
   * - `sqlite3_progress_handler` ── 終わらない問い合わせを**止められる**
   *
   * ⚠ **どちらも必ず戻す**(`finally`)── 戻し損ねると、この面を 1 度開いた user は
   *   **以後ノートを保存できない**(同じ接続を使うので)。
   * 🔴 **別のワーカーへ逃がせない** ── `THREADSAFE=0` なので 1 つの接続を 2 つの
   *   ワーカーで共有できない(実測)。だから「重いものはワーカーへ」は
   *   **この DB については既に満たされている**(ここがそのワーカーである)。
   */
  | {
      op: 'runReadOnlySql';
      /** 打つ字。⚠ **全角を直した後の字**を渡すこと(`checkReadOnlySql` の `sql`)。 */
      sql: string;
      /** 画面へ返す行の上限。⚠ 全部積むと、それだけで固まる。 */
      maxRows: number;
      /**
       * 進み具合の見張りが我慢する回数。⚠ **歩数**で切ると、端末の速さで意味が
       *   変わらない(test でも実機でも同じ振る舞いになる)。
       */
      maxSteps: number;
      /**
       * 🔴 **実時間の天井(ms)**。⚠ 歩数だけでは**止まるまでの時間が桁でぶれる**
       *   ── 1 歩の重さが 7 倍以上違う(行を返す形は JS への組み立てが支配的で、
       *   そこは歩数にほとんど数えられない)。実測は `storage-worker.ts` の表に在る。
       * 🔑 別窓(follower)は本体タブへの依頼を **10 秒**で諦めるので、engine が
       *   **必ず先に**止まる値を呼び側が引いて渡す(`store-effects.ts` の `SQL_MAX_MS`)。
       */
      maxMs: number;
      /**
       * 🔴 **取り込んだ `.sqlite` の側へ打つ**(#681 段③ の 2 つ目)。
       * ⚠ 既定(省略)は**この PKC の DB**である ── 打つ先を取り違えると、
       *   「ノートを数えたつもりで、よその DB を数えていた」が起きる。
       * ⚠ 客の DB には**本文の csv の表を組み立てない**(あちらは別の器である)。
       *
       * 🔴 **値は真偽ではなく「窓の合言葉」である**(#836)。⚠ 客の DB は
       *   **窓ごとに別**なので、どの窓の客へ打つのかを渡さないと**取り違える**
       *   ── 真偽だけだと、worker には「誰の客か」が分からない。
       */
      guest?: string;
    }
  | {
      /**
       * 🔴 **ノート内データフロー(SQL の仮想ビュー)を、使い捨ての `:memory:` SQLite で評価する**(#2115 PR-3)。
       *
       * ⚠ **このワーカーの主の DB(`entries` / `relations` / `settings` …)には 1 文も打たない** ──
       *   打つ先は毎回 `new oo1.DB(':memory:')` で開いた器だけで、`finally` で必ず閉じる。
       *   主の DB の `query_only` / 見張り / 値の天井には触れないので、保存の接続を巻き込まない。
       * 🔑 運ぶのはノート 1 件分のデータセットとビューの DAG だけ(`DataflowEvalRequest`)。
       */
      op: 'runNoteDataflow';
      input: DataflowEvalRequest;
    }
  | {
      /**
       * 🔴 **取り込んだ `.sqlite` を開く**(#681 段③ の 2 つ目)。
       *
       * ⚠ **ノートの DB とは別の接続**にする(issue の指示)── 混ぜない。
       * ⚠ 開くのは `:memory:` の DB へ画像を流し込む形なので、**書いても
       *   どこにも残らない**(客の file を書き換えない)。
       * ⚠ 常駐メモリを食うので、**外したら必ず閉じる**(`closeSqlGuest`)。
       */
      op: 'openSqlGuest';
      image: Uint8Array;
      /**
       * 🔴 **どの窓の客か**(#836)。⚠ SQL の面は**同じタイルを 2 回押せば 2 枚開く**
       *   (#300 段③ の裁定)ので、客の DB を 1 つしか持たないと**窓が取り合う** ──
       *   窓 A の名札は `売上.sqlite` のまま、中身は窓 B が開いた `顧客.db` から返る。
       * 🔑 合言葉は**窓ごとに 1 回だけ作る**(`store-port.ts`)── 窓が閉じれば
       *   もう誰も名乗らないので、その客は次の追い出しで畳まれる。
       */
      guest: string;
      /**
       * 🔴 **`.sqlite` 以外を開くときだけ渡す**(#854 段① / 段③)。
       *
       * ⚠ **省略 = 今までどおり `.sqlite` の image として開く**(後方互換)。
       * 渡すのは呼び側(`store-effects.ts`)が題名の拡張子で見分けた結果 ──
       * ここでもう一度見分け直さない(判定を 2 か所に置かない)。
       *
       * 🔴 **種類は 1 つの field で名乗る** ── `csv?` と `xlsx?` を並べて持たない。
       *   並べると①**両方渡せてしまう**(どちらが勝つかは worker の `if` の順番次第)
       *   ②種類が増えるたびに worker 側の分岐が**独立に**増え、書き忘れても tsc が黙る。
       *   🔑 `kind` で割った 1 つの field なら、増やしたときに **worker の `switch` が
       *   落ちる**(網羅が型で守られる)。
       *
       * 🔴 **受けるのは「変換して開く種類」(`.csv` / `.xlsx`)だけ**(#682 段④c / 段④d)──
       *   `SqlGuestSource` ではなく `SqliteConvertGuestSource` で受ける
       *   (`.sqlite` は画像そのもの = `source` を渡さない)。
       * ⚠ **「渡ってきたら断る」枝を書かない** ── その枝は誰も通らない死んだ枝に
       *   なり、鳴らない検査が 1 つ増えるだけである。🔑 型で切り出してあるので、
       *   `.parquet` をここへ渡す道は**構造から消えている**
       *   (CLAUDE.md §7「検出するより起こらなくする」)。
       */
      source?: SqliteConvertGuestSource;
    }
  | { op: 'closeSqlGuest'; guest: string }
  | {
      /**
       * 🔴 **取り込んだ `.sqlite` を、DuckDB で引くために開く**(#682 段④d。写しを取る 3 つの口の 1 つ目)。
       *
       * ⚠ **客の DB(`openSqlGuest`)とは別物** ── 窓の合言葉は要らず、客を押し出さない。
       *   開いたまま次の `exportSqliteTable` を待ち、**呼び側が `closeSqliteExport` で必ず閉じる**
       *   (不可侵指示 2026-07-27「ライフサイクル終端での即破棄」)。
       * 🔑 **表ごとに頼む理由**:全部を 1 回で返すと、表が多い file は全表ぶんの NDJSON が
       *   worker と main に**同時に載る**。1 表ずつなら同時に載るのは 1 表ぶんで、
       *   表と表の間で他の依頼(保存・検索)が割り込める。
       * ⚠ 客の file を触る口なので、3 つとも `GUEST_OPS` に入れてある(壊れた `.sqlite` を選んだだけで
       *   「うちの DB が壊れた」と読まない ── #971)。
       */
      op: 'openSqliteExport';
      image: Uint8Array;
    }
  | {
      /**
       * 🔴 **開いてある `.sqlite` の表 1 つを NDJSON にする**(2 つ目)。
       * 🔑 行を読むのは**ここ(worker)の中**で、返すのは組み上がった bytes だけ
       *   (メインへ行の配列を載せない ── 実測で 100k 行の `selectObjects` が 1,365ms)。
       */
      op: 'exportSqliteTable';
      session: string;
      /** 表の名前(`openSqliteExport` が返した元の名前のまま)。 */
      table: string;
      /** 1 表あたりの NDJSON の天井(バイト)。⚠ 呼び側が `SQLITE_NDJSON_TABLE_MAX_BYTES` を渡す。 */
      maxTableBytes: number;
    }
  | {
      /** 🔴 写しを取り終えた `.sqlite` を手放す(3 つ目)。⚠ 開いていなくても落ちない。 */
      op: 'closeSqliteExport';
      session: string;
    }
  | {
      /**
       * 🔴 **PKC3 入り HTML に焼かれた DB の写しから、バックアップの材料を読む**(#1416)。
       *
       * ⚠ **いま開いているコレクションには一切触れない** ── 一時の `:memory:` の DB に画像を流し込み、
       *   既存の読み口(`listEntryMetas` / `listBodies` / `listRelations` / `exportRevisionChain` /
       *   `listAssetMetas` / `listTagColors`)を**そのまま**当てて返し、閉じる(読み口を 2 本目作らない)。
       * 🔑 返すのは `.pkc3-full.zip` を組むのに要る材料だけ。添付の中身は DB に無い(HTML の別要素)。
       * ⚠ 客の file を触る口なので `GUEST_OPS` に入れてある(壊れた画像を選んだだけで本体を止めない)。
       */
      op: 'readImageArchive';
      image: Uint8Array;
    }
  | {
      op: 'upsertEntry';
      cid: string;
      entry: EntryUpsert;
      /** true = 変更前の body を履歴に 1 件積む(既定は amend ── 鎖の頭を張り替えるだけ)。 */
      checkpoint?: boolean;
      /** 生存 entry の保持上限(未指定は worker 既定)。 */
      keepLatest?: number;
      /**
       * 🔴 **同じ tx で居場所も張る**(#258)。⚠ 省略 = 辺に触らない(本文の保存)。
       *
       * 直す前は作成が **2 手**(行を書く → ack → 辺を書く)で、その隙にタブを閉じると
       * **ノートは残るのに親だけ飛んだ**(フォルダの中に作ったのにルートに現れる)。
       * ⚠ 「効果側で 1 回の enqueue にまとめる」では直らない ── `await` で窓が開く。
       * ⚠ 中身は `setEntryParent` と**同じ 1 本**(`writeParent`)を通す。
       */
      parent?: { parentLid: string | null; relationId: string };
      /**
       * 🔴 **読んだ本文の hash**(#178、2026-08-22)。渡すと、**行の本文がそれと
       * 違っていたら書かない**(`conflict: true` を返す)。
       *
       * ⚠ **追記のためにある。** 追記は「この見出しの下にこの塊を足す」なので
       * **本文を本当に必要とする** ── `getBody` → `appendBlock` → 書込 の間に
       * 別のタブ / 窓が書くと、その版を消す(しかも `checkpoint` を渡さないので
       * **履歴にも残らない**)。⚠ 改名は本文に触らない形(`renameEntry`)で
       * **衝突ごと消した**ので、これは要らない。
       * ⚠ 渡さなければ今までどおり(last-write-wins)── 編集の保存はそちらである
       * (断ると user が打った字を捨てさせることになる。#333 の判断)。
       */
      expectHash?: string;
      /**
       * 🔴 **既に在る行の題名・種類・並びを保ち、本文だけを書く**(#1087、複数タブの見直し)。
       * ⚠ 編集の保存のためにある ── 編集中の画面は一覧の読み直しを先送りするので、画面が持つ題名・並びは古い
       *   ことがある。省くと別のタブの改名・並べ替えを黙って巻き戻す。行が無ければ渡した値で作る。
       * ⚠ 旧ビルドの本体はこの欄を知らず、今までどおり全部を書く(壊れはしない)。
       */
      keepMeta?: boolean;
    }
  /**
   * 🔴 **題名だけを書き換える**(#178、2026-08-22)。
   *
   * ⚠ なぜ `upsertEntry` で済ませないのか ── **本文を書き戻すから**である。
   * 改名は `getBody` → 題名を差し替えて**行全体を書く**形だったので、
   * 読んでから書くまでの間に**別のタブ / 窓が本文を書いていると、それを消す**。
   * しかも本文は変わらないので `maintainChain` が呼ばれず、**履歴にも残らない**。
   * 🔑 だから**本文に触らない**。衝突を*検出する*のではなく、**起こらなくする**。
   * ⚠ 抽出列(status / date / archived)は本文由来なので、本文が変わらない限り
   *   そのままで正しい ── だからここでも触らない。
   */
  | { op: 'renameEntry'; cid: string; lid: string; title: string }
  /**
   * 🔴 **並びだけを書き換える**(#178 の残り、2026-08-24)。
   *
   * ⚠ **改名とまったく同じ理由で要る。** 直す前の並べ替えは
   * `getBody` → **本文ごと書き戻す**形だったので、読んでから書くまでの間に
   * 別のタブ / 窓が本文を書いていると、それを消していた ── しかも
   * `checkpoint` を渡さないので **amend** になり、**履歴にも残らない**
   * (`storage-worker.test.ts` の「expectHash を渡さなければ…」が実測している)。
   * 🔑 **本文に触らなければ、衝突は起こりようがない**(検出ではなく消滅)。
   * ⚠ 抽出列(status / date / archived)も本文由来なので触らない。
   */
  | { op: 'reorderEntry'; cid: string; lid: string; entryOrder: number }
  /**
   * 🔴 **並べ替えの何行かを 1 つの tx でまとめて書く**(#2335、外部レビュー Q-051 の残り)。1 行でもノートが無ければ 1 行も書かない。
   * ⚠ 直す前は 1 行ずつ別の依頼で書いていたので、返事の遅れ・別のタブの並べ替えが間に挟まると、片側だけ・古い側だけが載った。
   */
  | { op: 'reorderEntries'; cid: string; rows: Array<{ lid: string; entryOrder: number }> }
  | { op: 'bulkUpsertEntries'; cid: string; entries: EntryUpsert[] }
  | {
      /**
       * 🔴 **添付の実体を差し替え、参照を書き換える**(#205 / #178 の残り、2026-08-25)。
       *
       * ⚠ **なぜ 1 op なのか。** 直す前は主スレッドが `listBodies` で**全ノートの本文**を
       * 読み、`planSaveBack` を掛け、`upsertEntry` を**1 件ずつ**呼んでいた ──
       * 読んでから書くまでの間に別のタブ / 窓が書くと**それを消し**、`checkpoint` を
       * 渡していないので **amend** = **履歴にも残らない**(改名 / 並べ替えで塞いだ穴と
       * まったく同じ形。#178)。
       * 🔑 **走査と書込を同じ `BEGIN IMMEDIATE` に閉じ込めれば、衝突は起こりようがない**
       * ── 検出ではなく消滅である。
       *
       * 🔑 **旧 key はここで読む。** 呼び側から渡すと「呼び側が読んだ時点の値」に
       * なり、隙間がまた開く(#178 で `getBody` → 比べる形を捨てたのと同じ理由)。
       *
       * ⚠ 副産物として **#212** も消える ── 全ノートの走査が主スレッドから出るので、
       * user が字を打っている最中に飛び込まなくなる(不可侵指示 2026-08-03
       * 「基本的に重い処理はワーカーにしてください」)。
       */
      op: 'replaceAssetRefs';
      cid: string;
      /** 保存した添付ノート。 */
      targetLid: string;
      newKey: string;
      newHash: string | null;
      newBytes: number;
      /** 差し替え後の綴りと中身の種類(#214)。⚠ frontmatter に書き戻す。 */
      newName: string;
      newMime: string;
      /** ISO 8601。⚠ **呼び側が渡す**(判断は純関数なので時計を持たない)。 */
      savedAt: string;
      /**
       * ⚠ **上限の knob は置いていない。** `planSaveBack` の既定をそのまま使う ──
       * 直す前の呼び側も渡していなかったので、これは挙動の据え置きである。
       * 🔑 **誰も渡さない field を宣言しない**(PKC2 が `date` を宣言して
       * 一度も読まなかったのと同じ型 ── 在ると次に読む人が「効く」と思う)。
       */
    }
  | {
      /**
       * 🔴 **改名のとき、ほかのノートのリンクの字を新しい題名へ**(#1163 依頼 177、#1648)。
       * ⚠ 走査も書込も **worker の 1 tx**(`replaceAssetRefs` と同じ理由 ── 読んでから書くまでの間に
       * 別の窓が書くと、それを消す)。字が旧い題名と同じリンクだけを書き換える。
       * `skipLids` = 書き換えない(編集中の)ノート。履歴には 1 版積む(書き換え前の本文から戻せる)。
       */
      op: 'renameLinkTexts';
      cid: string;
      /** 改名したノート。 */
      lid: string;
      oldTitle: string;
      newTitle: string;
      skipLids: string[];
      /**
       * 🔴 **改名したノートの題名がいまこれの時だけ書き換える**(#2335)── 別のタブが後から改名していたら、古い題名へ揃えない。
       * ⚠ 旧い worker は知らずに無視する(今までどおり書く)。
       */
      onlyIfTitle?: string;
      keepLatest?: number;
    }
  | {
      op: 'deleteEntry';
      cid: string;
      lid: string;
      /**
       * 🔴 **何も書かれていない作りたてのノート**(#1087)── 立てると、ゴミ箱にも履歴にも**何も残さず**
       * 行ごと消す(「新規 → 何も打たず Esc」でゴミ箱に空のノートが溜まるのを防ぐ)。省略 = ゴミ箱へ移す。
       */
      untouched?: boolean;
      /** 履歴の保持上限(#1087)。ゴミ箱へ移すときに足す版の後も、`upsertEntry` と同じ上限で刈る。省略 = worker の既定 */
      keepLatest?: number;
    }
  | { op: 'listRelations'; cid: string }
  | { op: 'bulkUpsertRelations'; cid: string; relations: RelationUpsert[] }
  /**
   * 関係を 1 件消す(#185)。⚠ **id で消す** ── from/to/kind で消すと、
   * 同じ組の関係が複数あるとき**どれが消えるか決まらない**。
   */
  | { op: 'deleteRelation'; cid: string; id: string }
  | {
      /**
       * 🔴 **居場所を張り替える 1 op**(2026-08-05。フォルダ整理)。
       *
       * ⚠ 「外す」と「入れる」を 2 op に割らない ── 割ると、途中で落ちたときに
       * **親無しの宙ぶらりん**が残る。1 tx で「その子の structural 辺を全部落として、
       * 親が在れば 1 本張る」を行う。`parentLid: null` = ルートへ出す。
       * ⚠ 循環(自分の子孫へ移す)の判定は**呼び側(reducer)**が持つ ──
       * worker は木を知らない(metas を持たない)。
       */
      op: 'setEntryParent';
      cid: string;
      lid: string;
      parentLid: string | null;
      /** 張る辺の id(呼び側が採番 ── worker で乱数を作ると test が読めない)。 */
      relationId: string;
      /**
       * 🔴 同じ tx で足す、2 本目以降の親(依頼 227 A)。省略 = 1 本だけ(従来どおり)。
       * ⚠ 旧い holder は知らずに無視する(1 本目だけ張られる = 従来の動き)。
       */
      alsoIn?: Array<{ parentLid: string; relationId: string }>;
      /**
       * 🔴 **同じ tx で並びも書く**(#2335)── 移し先の末尾へ並べた値。省略 = 並びに触らない。
       * ⚠ 旧い worker は知らずに無視する ── 書いたときだけ `orderWritten` を返すので、呼び側は無ければ別に書く。
       */
      entryOrder?: number;
    }
  | {
      /**
       * 取込の履歴を**鎖として**積む(P5c の符号化 = tip は entries.body、
       * 履歴は逆向きパッチ)。全文で積む経路は持たない ── 持つと取込だけが
       * 設計から外れ、PKC2 と同じ「履歴が本文の N 倍」に戻る。
       */
      op: 'importRevisionChains';
      cid: string;
      chains: RevisionChainInput[];
      keepLatest?: number;
    }
  | {
      /**
       * 鎖を**保存形のまま**取り出す(P6e)。⚠ materialize しない ──
       * `getRevision` は要求駆動で全文へ復元するので、そちらで書き出すと
       * アーカイブが N×M に膨らみ、しかも `kind` が中身と食い違う。
       */
      op: 'exportRevisionChain';
      cid: string;
      entryLid: string;
    }
  | {
      /**
       * 保存形の鎖を**復元する**(P6e)。worker の中で decode して
       * `importRevisionChains` と**同じ書込経路**へ流す ── 移行専用の
       * 書込経路を作らない(PKC2 の教訓)。codec も 1 つのまま。
       */
      op: 'restoreRevisionChains';
      cid: string;
      chains: EncodedChainInput[];
      keepLatest?: number;
    }
  | { op: 'revisionCounts'; cid: string }
  | { op: 'getRevision'; cid: string; id: string }
  | { op: 'listRevisionMetas'; cid: string; entryLid: string }
  | {
      /**
       * 🔴 **版ごとの増減行数**(#398 段①)。
       *
       * > user の物語: 履歴に同じ題名が並び、**どれが目当ての版か押すまで分からない**。
       *
       * 🔴 **本文は 1 バイトも境界を越えない** ── 数だけを返す。
       *   `listRevisionMetas` が「snapshot 列を読まない」規律で作られているのと
       *   同じ向きで、ここは**worker の中で数えて数字だけ返す**。
       * ⚠ 全文で持っている版(`kind: 'full'`)は、**1 つ新しい版と比べられない**
       *   ので `null` を返す ── 0 と潰さない(0 は「変わっていない」、
       *   `null` は「**数えられない**」で意味が違う)。
       */
      op: 'revisionDiffStats';
      cid: string;
      entryLid: string;
    }
  /** revisions が存在する entry_lid の集合(= 生存 + ゴミ箱)。取込の lid 衝突判定用。 */
  | { op: 'listRevisionLids'; cid: string }
  | { op: 'listTrash'; cid: string }
  /**
   * 🔴 **ゴミ箱のノートの頭**(台帳 #1852 束 F2 / 依頼 105-2・297 A)── バックアップに入れるための材料。
   * `listTrash` と同じ「`entries` に居ない lid の最新の行」に、ゴミ箱へ移すとき控えた作成日・更新日時・並びの位置を添える。
   * 本文と古い版は `exportRevisionChain` で引く(頭の行 = ゴミ箱へ移した時点の全文)。
   */
  | { op: 'listTrashHeads'; cid: string }
  /**
   * 🔴 **ゴミ箱のノートを、ゴミ箱の中へ復元する**(台帳 #1852 束 F2)。`restoreRevisionChains` の仲間 ── `entries` には書かず、
   * 古い版(同じ復元の本体)と頭の行(`deleteEntry` が積む行と同じ形)だけを積む。戻す道は「ゴミ箱から戻す」がそのまま使える。
   */
  | { op: 'restoreTrashNotes'; cid: string; notes: TrashNoteInput[]; keepLatest?: number }
  /**
   * ゴミ箱を空にする。🔴 `lid` を渡すと**その 1 件だけ**を完全に消す(台帳 #1852 G2 / 依頼 301 A)── 履歴と、その lid に触る
   * つながりだけを落とし、ほかのゴミ箱のノートの居場所には触らない。⚠ 生きているノート(ゴミ箱に居ない lid)は消さない。
   */
  | { op: 'purgeTrash'; cid: string; lid?: string }
  | { op: 'putAssetMeta'; cid: string; meta: AssetMetaPut }
  | { op: 'listAssetMetas'; cid: string }
  | { op: 'deleteAssetMeta'; cid: string; key: string }
  | { op: 'scanAssetRefs'; cid: string; candidates: string[] }
  /**
   * 🔴 **何が容量を食っているか**(#415)。
   *
   * ⚠ **bytes を境界の外へ出さない**(`revisionDiffStats` と同じ形)── 返すのは
   *   lid ごとの**数字だけ**である。⚠ 本文も Blob も worker の中から出ない。
   * 🔑 添付の大きさは `assets` の列に既に在る(`AssetBlobStore` を読まない)。
   */
  | { op: 'storageProfile'; cid: string }
  | { op: 'counts'; cid: string }
  /**
   * 🔴 **保存領域の太り具合を測る**(#999 段①)── **読むだけ**。
   *
   * ⚠ 返すのは数字だけで、本文・題名は 1 バイトも出ない。⚠ 壊れていても通す
   *   (`quick_check` と同じ扱い ── 読むだけで、`CORRUPT_BLOCKED_OPS` にも
   *   `QUOTA_BLOCKED_OPS` にも入らない)。
   * 🔑 何かを片づける op ではない(段②③ の判断材料を測るための計器)。
   */
  | { op: 'storageGauge' }
  /**
   * 🔴 **索引の片づけを 1 回打つ**(#999 段③、Gemini 裁定 A 2026-10-01)。
   *
   * ⚠ 打つのは **FTS5 の `optimize` だけ**(段①が測ったのはこれ ── 0.4 秒、file は
   *   縮まず空きに変わる)。⚠ **VACUUM は打たない**(途中で止まると DB が開けなくなる ──
   *   #1218。この op に VACUUM を足さない)。
   * ⚠ **書き込みなので** 壊れている間は断り(`CORRUPT_BLOCKED_OPS`)、空きが無いときも
   *   断る(`QUOTA_BLOCKED_OPS` ── 畳む途中で一時的に増える)。
   * 🔑 前後の `storageGauge` と所要を返す(「何が起きたか」を呼び側が 1 行で言える)。
   */
  | { op: 'optimizeIndexes' }
  /**
   * 🔴 **保存領域を縮める**(#999。Gemini 裁定 A)── `VACUUM` を 1 回打つ。
   *
   * ⚠ **押した user だけが打つ**(設定の「保存領域の大きさ」の「縮める」)。
   *   🚫 **自動では打たない**(`optimizeIndexes` にも足さない ── 途中で止まると
   *   DB が開けなくなった、#1218。原因は塞いだが、自動で打つかは別の裁定)。
   * ⚠ 作業中に**いまの大きさと同じだけ**一時的に増える ── 押せるかの判断
   *   (空きが足りるか)は押す前に `features/storage/vacuum.ts` が見る。
   *   worker が断るのは床(`QUOTA_BLOCKED_OPS`)と壊れの門だけ。
   * ⚠ 同期の 1 本なので**終わるまで他の op は待つ**(= 保存できない時間)。
   *   呼び側は書込の列にも載せる(`StorageVacuum`)。
   * 🔑 前後の `storageGauge` と所要を返す(`optimizeIndexes` と同じ形)。
   */
  | { op: 'vacuum' }
  /**
   * 🔴 **中身が壊れていないかを調べる**(#971 段③)。
   *
   * ⚠ **時間の上限を掛けない** ── SQL の面は 8 秒で切るので救出には使えない
   *   (`store-effects.ts` の `SQL_MAX_MS`)。ここは本体タブが待てる口である
   *   (`StoreClient` は timeout を持たない ── 中継の `StoreProxy` は持つので、
   *   この口は**本体タブからしか押せない**)。
   * 🔑 壊れの報告に出る `Tree <N>` を `sqlite_schema.rootpage` と突き合わせて、
   *   **目次か本文かを名前で**返す(実測で対応が取れている)。
   */
  | {
      op: 'checkIntegrity';
      /**
       * 🔴 **1 つの表だけ検める**(#1007 段①)── `PRAGMA quick_check(<表>)`。
       *
       * ⚠ 無ければ**丸ごと**(押した検めはこちら)。
       * 🔑 起動の検めは表ごとに 1 request で回す ── worker は単一 queue なので、
       *   丸ごと 1 回だと数 GB で**分の単位、保存が待たされる**。表ごとなら
       *   表と表の間に保存が割り込め、次の request を出さなければ**止まる**。
       * ⚠ 名前は `sqlite_schema` に在る表に限る(無ければ落とす ── SQL に user の
       *   字を通す口にしない)。
       */
      table?: string;
    }
  /**
   * 🔴 **起動の検めの計画**(#1007 段①)── 前回いつ検めたかと、検める表の一覧。
   *
   * ⚠ 表は **btree を持つもの**(`rootpage > 0`)だけ ── FTS の仮想表そのものは
   *   `rootpage = 0` で、`quick_check` に渡しても何も見ない(影の表のほうを見る)。
   * ⚠ 読むだけ(壊れていても通す)。
   */
  | { op: 'integrityPlan' }
  /**
   * 🔴 **検め終えた印を残す**(#1007 段①)── `settings` 表の 1 行。
   *
   * ⚠ 書き込みなので、壊れていると分かった後は**断られる**(`CORRUPT_BLOCKED_OPS`)
   *   ── それで正しい。壊れている DB に「検めた」印を残すと、次の起動で黙る。
   */
  | { op: 'integrityStamp'; at: string }
  /**
   * 🔴 **壊れていても読める分だけノートを拾う**(#971 段③)。
   *
   * ⚠ **必ず `NOT INDEXED`** ── 索引だけ壊れている DB では、索引を使う形で引くと
   *   無事なデータでも rc 11 で落ちる(実測)。
   * ⚠ **落ちた区画は飛ばして先へ進む** ── 1 か所で諦めると、その先が全部捨たる。
   */
  | {
      op: 'rescueEntries';
      afterRowid?: number;
      chunks?: number;
      /**
       * 🔴 `'system'` で**システムのメッセージ**の行だけを拾う(台帳 #1852 束 F2 / 依頼 119-1 A)。省略 = user のノート(従来どおり)。
       * ⚠ バックアップ(zip)には入れない領域 ── 作り直しが「捨てる前に読んで、同じ領域へ書き戻す」ためだけの口。
       */
      realm?: 'system';
    }
  /**
   * 🔴 **つながりと履歴も拾う**(#1087)。⚠ 同じ作法(`NOT INDEXED` / 落ちた区画は飛ばす)。
   * 索引だけ壊れた DB では表走査で読める(2026-10-14 実測)。
   */
  | { op: 'rescueRelations'; afterRowid?: number; chunks?: number }
  | { op: 'rescueRevisions'; afterRowid?: number; chunks?: number }
  /**
   * 🔴 **端末間の同期(#2000 段 2)**。⚠ 設定「端末間の同期」が入のときだけ呼ばれる(切のときは worker も行を 1 本も書かない)。
   * - `syncConfigure`: worker に「入 / 切」を教える(入のときだけ、ノートを消すと削除の記録を残す)
   * - `syncSnapshot`: 現在の指紋・同期の記録を返す(`ensureDevice` で端末 id が無ければ作る)
   * - `syncCommitExport`: 差分を書き出す前に連番を進め、書き出した指紋の要約を控える
   * - `syncApply`: 差分の取り込みを **1 つの tx** で反映する(失敗したら何も書かない)
   * - `syncUndo`: `syncApply` の結果で返した取り消し用の控えで元へ戻す(その後に編集したノートは触らない)
   */
  | { op: 'syncConfigure'; enabled: boolean }
  | { op: 'syncSnapshot'; cid: string; ensureDevice?: boolean }
  /**
   * `marks`(#2378): 書き出すノートの版の印。`v` の無い物は、進めた連番で新しい印を振る(`<端末 id>.<連番>`)。同じ tx で憶え、
   * 振った後の一覧を返す。⚠ 省略 = 印を憶えない(今までと同じ)。
   */
  | { op: 'syncCommitExport'; cid: string; digest: string; marks?: Array<{ key: string; content: string; place?: string; v?: string }> }
  /** バックアップの種の指紋を、相手(書き出した端末)の「前回の合意」として書く。⚠ 既にその相手の記録が在れば書かない。 */
  | { op: 'syncSeed'; cid: string; peer: string; baseline: Record<string, { content: string; place?: string }>; nowIso: string }
  | { op: 'syncApply'; cid: string; input: SyncApplyInput }
  | { op: 'syncUndo'; cid: string; token: SyncUndoToken }
  /**
   * 🔴 相手のノート(本文つき)の指紋を worker で測る。⚠ 本文の SHA-256 を主スレッドでやらない(重い処理は worker へ)。
   * 渡したノートの数だけ、同じ順で返す。
   */
  | { op: 'syncMeasureNotes'; notes: Array<{ lid: string; title: string; archetype: string; parentLid: string | null; body: string }> }
  /**
   * 🔴 **同期の記録を全部消す**(端末 id・連番・全ワークスペースの対応・前回の同期の記録・削除の記録)。ノートは触らない。
   * ⚠ 同期が切のときも使える(切にするときに消したいことがある)。次にオンにして同期すると初回の同期からになる。
   */
  | { op: 'syncForget' }
  /**
   * 🔴 **選択同期の設定を変える**(#2066 段 5-A)。範囲(`mode`)・関連の範囲(`related`)・直接指定の追加 / 削除を **1 つの tx** で書く。
   * ⚠ 同期が切のときは断る(行を 1 本も書かない)。省略した欄は触らない。戻り = 書いた後の設定。
   */
  /**
   * 🔴 **選択同期の画面の写しの材料を読む**(#2066 段 5-B)。読むだけ(行を作らない)。`'all'` のときはノートを読まない。
   * ⚠ 同期が切のときは断らずに既定を返す(DB を読まない)。
   */
  | { op: 'syncSelectiveView'; cid: string }
  | {
      op: 'syncSetSelectiveScope';
      cid: string;
      mode?: 'all' | 'selective';
      related?: 'off' | '1hop' | 'recursive';
      add?: string[];
      remove?: string[];
    }
  | { op: 'close' };

/** 選択同期の設定(#2066 段 5-A)。 */
export interface SyncSelectiveSetting {
  mode: 'all' | 'selective';
  related: 'off' | '1hop' | 'recursive';
  /** 直接指定の lid(昇順)。 */
  directLids: string[];
}

/** `syncApply` の入力(`features/sync/sync-plan.ts` の計画 + 記録の書き込み)。 */
export interface SyncApplyInput {
  peer: string;
  peerCid: string;
  peerSeq: number;
  /** 端末 id の重複を見つけたときの、作り直す新しい id(この端末の同期の記録を捨てて始め直す)。 */
  regenerateDevice?: string;
  upserts: Array<{
    lid: string;
    content?: { title: string; archetype: string; body: string };
    place?: { parentLid: string | null };
    /** 計画時のこちらの指紋(`null` = 生きていなかった)。tx で測り直し、違えば書かずに `fallback` のコピーを足す。 */
    expect?: { content: string; place?: string } | null;
    fallback?: { lid: string; title: string };
  }>;
  trash: string[];
  /** ゴミ箱へ移す物の計画時の指紋。違えば移さない(こちらの編集を消さない)。 */
  trashExpect?: Record<string, { content: string; place?: string }>;
  /** 🔴 相手の削除で移す物の、元の削除の名前(#2363)。省略 = 自分の名前で記録(今までと同じ)。 */
  trashNames?: Record<string, { device: string; seq: number; deletedAt?: string }>;
  /** 🔴 相手が運んできた戻した記録(#2363)。同じ tx で憶える(次から自分のファイルでも配る)。省略 = 触らない。 */
  revivals?: Array<{ key: string; device: string; seq: number }>;
  relationAdds: Array<{ from: string; to: string; kind: string }>;
  relationRemoves: Array<{ from: string; to: string; kind: string }>;
  /** 色ラベルを付ける・変える / 外す(`null`)(段 3)。⚠ 省略 = 触らない(印を運ばない差分)。 */
  labelSets?: Array<{ lid: string; color: number | null }>;
  /** ピン留めを付ける / 外す(段 3)。 */
  pinSets?: Array<{ lid: string; on: boolean }>;
  /**
   * 🔴 選択同期(#2066 段 5-A): 取り込みで新しく入ったノートを、こちらの直接指定(`sel:<lid>`)へ足す。同じ tx で書き、
   * 取り消しの控え(`rows`)にも入る。⚠ 省略 = 触らない。生きていない lid は足さない。
   */
  selectiveSelectAdds?: string[];
  baseline: Record<string, { content: string; place?: string }>;
  /** 🔴 記録に添える相手の版の印(#2378)。省略 = 添えない。 */
  baselineMarks?: Record<string, string>;
  /** 🔴 こちらの版の印の行を変える物(#2378)。`own: null` = 外す。省略 = 触らない。 */
  markUpdates?: Array<{ key: string; own?: { fp: { content: string; place?: string }; v: string } | null; seen?: string[] }>;
  nowIso: string;
}

export interface SyncApplyResult {
  /** 実際に書いた数。 */
  written: number;
  trashed: number;
  relationsAdded: number;
  relationsRemoved: number;
  /** 親フォルダが張れず(輪になる・宛先が無い)ルートへ置いた数。 */
  placedAtRoot: number;
  /** 実際に変えた色ラベル・ピン留めの数(段 3)。 */
  labelsChanged: number;
  pinsChanged: number;
  /** 計画を立ててから反映するまでの間に、こちらで編集されていた物(書かずに残した)。コピーを足した物は `copyLid` がある。 */
  raced: Array<{ lid: string; title: string; copyLid?: string; copyTitle?: string; trash?: boolean }>;
  /**
   * 🔴 内容を書いたが本文は前と同じだった(題名・種類だけ変わった)ノート(#2408 / Q-088)── 版は積まれない。省略 = 無い
   *   (旧い worker も返さない ── 結果の字は今までどおり)。
   */
  sameBody?: string[];
  undo: SyncUndoToken;
}

/**
 * 取り消し用の控え。⚠ 取り込みで変えたノートの「前の姿」の**題名・位置・履歴の版の id だけ**を持つ(本文は持たない ──
 * 本文は履歴(`revisions`)に残っているので、取り消しはそこから戻す。大きな本文を何件分も主スレッドに持ち続けない)。
 */
export interface SyncUndoToken {
  entries: Array<{
    lid: string;
    /** 取り込む前の姿(null = 無かった = 取り消しはゴミ箱へ移す)。 */
    prior: null | {
      title: string;
      archetype: string;
      entryOrder: number;
      createdAt: string | null;
      live: boolean;
      parents: Array<{ id: string; from: string }>;
      /**
       * 前の本文の取り出し方。`same` = 本文は変わっていない / `rev` = この履歴の版から戻す(`hash` で確かめる)/
       * `unavailable` = 履歴を作れなかった(戻せない = 触らない)。
       */
      body: { kind: 'same' } | { kind: 'rev'; id: string; hash: string } | { kind: 'unavailable' };
    };
    /**
     * 取り込んだ直後の指紋(内容 + 親フォルダ。`syncSnapshot` の指紋と同じ関数)。⚠ 題名・移動・種別の変更も「取り込み後の編集」。
     * 現在の指紋がこれと違えば取り消しで触らない。`null` = 取り込みでゴミ箱へ移した(いま生きていれば、user が戻した = 触らない)。
     */
    appliedFp: { content: string; place?: string } | null;
  }>;
  relationsAdded: string[];
  relationsRemoved: Array<{ id: string; from: string; to: string; kind: string }>;
  rows: Array<{ scope: string; k: string; prev: string | null }>;
  /**
   * 色ラベル・ピン留めの前の値と、取り込みで書いた値(段 3)。⚠ 取り消しは**いまの値が書いた値のままのときだけ**戻す
   * (取り込み後に user が付け直した印は触らない ── ノートの「取り込み後の編集は触らない」と同じ作法)。
   */
  attrs?: Array<{ scope: string; k: string; prev: string | null; applied: string | null }>;
}

export interface SyncSnapshotResult {
  device: string | null;
  seq: number;
  states: Array<{ key: string; content: string; place?: string }>;
  notes: Array<{ lid: string; title: string; archetype: string; parentLid: string | null }>;
  relations: Array<{ from: string; to: string; kind: string }>;
  tombstones: Array<{ key: string; lastFp: { content: string; place?: string }; device: string; seq: number; deletedAt?: string }>;
  /**
   * 🔴 戻した記録(#2363): ゴミ箱から戻したノートに残る削除の記録の名前 + 相手から受け取って憶えている物。
   * 取り込みの判定と、書き出すファイルの両方で使う。
   */
  revivals: Array<{ key: string; device: string; seq: number }>;
  /** 🔴 取り消した版(#2374)。「取り込みを取り消す」で戻した、受け取ったばかりのノートの本文の指紋。いま在るノートの物は除く。 */
  undone: Array<{ key: string; content: string }>;
  /** 相手の端末 id → 相手のワークスペースの cid。 */
  pairs: Record<string, string>;
  /** 生きているノートの色ラベル・ピン留め(段 3)。 */
  labels: Array<{ lid: string; color: number }>;
  pins: string[];
  /** 相手の端末 id → 前回の合意と、その時刻。`marks` = 記録に添えた相手の版の印(#2378。在る時だけ)。 */
  bases: Record<string, { baseline: Record<string, { content: string; place?: string }>; at: string | null; marks?: Record<string, string> }>;
  /**
   * 🔴 版の印の行(#2378。いま在るノートの物)。`own` = こちらの今の版の印(指紋が今と同じ時だけ有効)/ `seen` = 読んだ印。
   * ⚠ 省略 = 印を知らない(書き出しで印を振らない・取り込みで印を見ない)。
   */
  marks?: Array<{ key: string; own?: { content: string; place?: string; v: string }; seen: string[] }>;
  /** 連番 → 書き出した指紋の要約。 */
  outs: Record<number, string>;
  /** 選択同期の設定(#2066 段 5-A)。行が無ければ `'all'` / `'1hop'` / 指定なし。 */
  selective: SyncSelectiveSetting;
  /**
   * 本文の参照(`fromLid → toLids`)。🔴 選択同期で関連をたどるとき(`selective` かつ `related !== 'off'`)だけ、
   * 指紋を測る同じ 1 回の読みで worker が抜き出す。それ以外は空(全部のノートの同期の手間を増やさない)。
   */
  bodyRefs: Record<string, string[]>;
}

/** assets 表は meta のみ(bytes は AssetBlobStore ── §4.2)。hash は遅延計算可。 */
export interface AssetMetaPut {
  key: string;
  /** ⚠ `null` = 分からない（作り直しの組み直しで Blob の `type` が空のとき。#1087）。 */
  mime: string | null;
  size: number | null;
  hash?: string | null;
}

export interface AssetMetaRow {
  key: string;
  mime: string | null;
  size: number | null;
  hash: string | null;
}

/** relations の行(P3-6b: boot 配線)。 */
export interface RelationRow {
  id: string;
  from_lid: string;
  to_lid: string;
  kind: string;
  created_at: string | null;
  updated_at: string | null;
}

/** relations の一括書込(P6 import / 将来の relation 編集が使う)。 */
export interface RelationUpsert {
  id: string;
  fromLid: string;
  toLid: string;
  kind: string;
}

/**
 * 取込む履歴 1 本(entry 1 件ぶん)。snapshots は**古い → 新しい**の順の全文で、
 * worker が tip(entries.body)から遡る逆向きパッチへ符号化する。
 *
 * ⚠ **既に履歴を持つ entry には積まない**(worker が skip する)── 既存の鎖に
 * 割り込ませると符号化の前提(隣接する版の差分)が崩れる。
 */
export interface RevisionChainInput {
  entryLid: string;
  snapshots: Array<{ body: string; createdAt: string }>;
}

/**
 * 保存形のままの revision 1 行(P6e)。`kind='patch'` の `snapshot` は
 * **1 つ新しい版から遡るパッチ**であって全文ではない。
 */
export interface EncodedRevisionRow {
  revOrder: number;
  createdAt: string | null;
  title: string | null;
  archetype: string | null;
  /** `'patch'` = 逆向き差分 / `'full'` = 全文。⚠ **中身と一致していること**。 */
  kind: string;
  snapshot: string;
  /**
   * 🔴 その版の**復元後の本文**のハッシュ。復元時の噛み合わせ検査に使う。
   * ⚠ 無いと「鎖が tip とズレていても行数さえ合えば通る」= **誤った履歴が
   * 静かに書かれ、書いた側が hash を計算し直すので永久に自己証明される**。
   * v1 のアーカイブは持たない(`null`)── その場合は検査しない。
   */
  contentHash: string | null;
}

/**
 * PKC3 入り HTML の DB の写しから読んだ、バックアップ(`.pkc3-full.zip`)の材料(#1416)。
 * ⚠ 全部が必須の field ── 省ける形にすると、worker が書き忘れても tsc が黙る
 * (書き忘れは「つながりや履歴が黙って無い」側へ倒れる)。
 */
export interface ImageArchiveData {
  cid: string;
  title: string;
  metas: EntryMetaRow[];
  /** `metas` と同じ並び(`entry_order, lid`)。 */
  bodies: Array<{ lid: string; body: string }>;
  relations: RelationRow[];
  assets: AssetMetaRow[];
  tagColors: Array<{ tag: string; color: string }>;
  /** ノートごとの履歴の鎖(保存形のまま。新しい → 古い)。ゴミ箱のノートの鎖も入る(頭の行つき)。 */
  chains: Array<{ lid: string; rows: EncodedRevisionRow[] }>;
  /** 🔴 ゴミ箱のノートの頭(台帳 #1852 束 F2)。本文と古い版は `chains` の同じ lid の鎖から取る。 */
  trash: TrashHeadRow[];
}

/** 復元する鎖 1 本。rows は **新しい → 古い**(rev_order の降順)。 */
export interface EncodedChainInput {
  entryLid: string;
  rows: EncodedRevisionRow[];
  /**
   * 🔴 **取り込みで本文の ID を付け替えたとき**だけ付ける(#1087、バックアップ往復の見直し)。
   * ⚠ 鎖は「書き出したときの本文」を起点に戻さないと噛み合わない ── 取り込んだ tip は添付の key や
   *   `entry:` の lid が書き換わっているので、それを起点にすると古い版の hash が合わず、鎖ごと捨てられる。
   * `tip` = 書き出したときの本文。worker は `tip` から戻し、戻した各版に `remap` を当てて積む。
   * ⚠ 当てる規則は `remapImportedBody`(tip を書き換えた口と同じ 1 本)。
   */
  rewrite?: { tip: string; remap: ImportRemap };
}

/**
 * 🔴 **ゴミ箱へ入れ直す 1 件**(台帳 #1852 束 F2)。`rows` は頭より古い版(保存形の鎖。新しい → 古い。頭の行は含めない)。
 * `remap` があるとき、`body` と各版に同じ付け替え(添付の key・`entry:` の lid)を当てて積む。
 */
export interface TrashNoteInput {
  entryLid: string;
  title: string;
  archetype: string;
  /** ゴミ箱へ移した時点の本文(書き出したときのまま)。 */
  body: string;
  trashedAt: string | null;
  entryCreatedAt: string | null;
  entryUpdatedAt: string | null;
  entryOrder: number | null;
  rows: EncodedRevisionRow[];
  remap?: ImportRemap;
}

/** `listTrashHeads` の 1 行。 */
export interface TrashHeadRow {
  lid: string;
  title: string | null;
  archetype: string | null;
  created_at: string | null;
  updated_at: string | null;
  entry_order: number | null;
  trashed_at: string | null;
}

/** importRevisionChains の結果(何が入って何が落ちたかを可視化する)。 */
export interface ImportRevisionsResult {
  /** 実際に積んだ行数。 */
  added: number;
  /** 変更が無くて畳んだ版の数(PKC2 は無変更でも snapshot を作りうる)。 */
  skippedNoChange: number;
  /** 保持上限を超えて捨てた古い版の数。 */
  droppedOverLimit: number;
  /** entry が居ない / 既に履歴を持つ等で丸ごと見送った鎖の entry_lid。 */
  skippedEntries: string[];
  /**
   * 壊れていて復元できなかった鎖(`entry_lid: 理由`)。
   * ⚠ 1 本の破損で**全部**を巻き戻さないための出口 ── 黙って落とさず名指しする。
   */
  brokenChains: string[];
}

/** revision 一覧の行(snapshot は返さない ── 本文は getRevision で 1 行ずつ)。 */
export interface RevisionMetaRow {
  id: string;
  entry_lid: string;
  rev_order: number;
  created_at: string | null;
  title: string | null;
  archetype: string | null;
  /**
   * 保存形('patch' = 逆向き差分 / 'full' = 全文)。
   * P5c の設計そのもの ── 一覧に出しておくと「差分で持っている」が**観測可能**に
   * なる(出さないと、全文で積む実装に退化しても test が気づけない)。
   */
  kind: string | null;
}

/**
 * 🔴 **版 1 つの増減行数**(#398 段①)。
 *
 * ⚠ 向きは見出し(開いた版の `+N −M`)と同じ ── `added` = **この版にだけある行**
 *   (戻すと戻る行)、`removed` = **1 つ新しい版にだけある行**。
 *   保存形は逆向きパッチなので、worker の中で**読み替えてから**数える。
 * ⚠ `added` / `removed` が `null` = **数えられない**(全文で持っている版)。
 *   0 と潰さない ── 0 は「変わっていない」で、意味が違う。
 */
export interface RevisionDiffStat {
  id: string;
  added: number | null;
  removed: number | null;
}

/** getRevision の本文(P5 で JSON 包みを廃止 ── body 原文 + 列)。 */
export interface RevisionBody {
  body: string;
  title: string | null;
  archetype: string | null;
  /**
   * 🔴 **ノートが作られた日時**(#1087)。ゴミ箱へ移すときに worker が控える(`entry_created_at`)── 戻すときに
   * 作成日を「いま」へ作り直さないため。⚠ 控えが無い版(旧ビルドが積んだ・通常の履歴)は `null` / 省略。
   */
  entryCreatedAt?: string | null;
  /** 🔴 ゴミ箱へ移す前の並びの位置(依頼 106 A)。控えが無ければ `null` / 省略。 */
  entryOrder?: number | null;
  /** 🔴 ゴミ箱へ移す前の更新日時(依頼 300 A)。控えが無ければ `null` / 省略。 */
  entryUpdatedAt?: string | null;
}

/** entry ごとの revision 件数(snapshot は読まない ── 常駐ゼロの根拠)。 */
export interface RevisionCountRow {
  entry_lid: string;
  n: number;
}

/** message 経由の値を PRAGMA に流すため allowlist で固定(injection 防止)。 */
export const JOURNAL_MODES = [
  'delete',
  'truncate',
  'persist',
  'memory',
  'wal',
] as const;
export type JournalMode = (typeof JOURNAL_MODES)[number];

export interface StorageOk<T = unknown> {
  id: number;
  ok: true;
  result: T;
}
export interface StorageErr {
  id: number;
  ok: false;
  error: string;
}
export type StorageResponse<T = unknown> = StorageOk<T> | StorageErr;

export interface InitResult {
  vfs: 'opfs-sahpool' | 'memory';
  libVersion: string;
  crossOriginIsolated: boolean;
  /** PRAGMA journal_mode の読み戻し値(要求と違う値になりうる ── 非対応時)。 */
  journalMode: string;
  /**
   * 🔴 **SAHPool の `xCheckReservedLock` を 0 を返す関数に差し替えられたか**(#1218 F1)。
   *
   * ⚠ これが `false` の OPFS 接続は、大きな書込の途中でタブが殺されると
   * **次に開けなくなりうる**(journal が巻き戻されない)。main が user に言う
   * (`caution-events.ts` の `reservedLockCaution`)── **黙って素通りさせない**。
   * `:memory:` の回も `false`(巻き戻しの話が無い)なので、**判断は `vfs` と併せて**する。
   */
  reservedLockPatched: boolean;
  /** 上流が既に 0 を返していたので差し替えなかった(上流が直した日に二重にしない)。 */
  reservedLockUpstreamFixed: boolean;
  /** memory fallback したときだけ入る、落ちた理由(観測可能性 ── review #1)。 */
  fallbackReason?: string;
  /**
   * 🔴 **保存先を開こうとしている間に sqlite が console へ出そうとしたエラー行**
   * (#1073)。⚠ memory fallback した回にだけ、控えが 1 件以上あるときだけ入る
   * (開けた回は捨てる ── `storage-worker.ts` の `beginOpeningStorage` /
   * `endOpeningStorage`)。**console には出さない診断**であり、`open-with-retry.ts` が
   * 再試行の全部が尽きたときだけ `report` を 1 回呼び、`main.ts` がそこで出す。
   */
  fallbackDetail?: string[];
  /**
   * 🔴 **画像を実際に流し込んだバイト数**(#400 段③)。渡さなかった回は載らない。
   *
   * ⚠ **これが無いと「復元した」を test から見分けられない** ── 画像を渡しても
   * 黙って捨てる変異が、**行が読めるという理由で緑のまま**通ってしまう
   * (器が空でも、配られた画像でも、schema を当てれば同じ形の DB になる)。
   * 🔑 だから**渡した量ではなく、当てた量**をここに載せる。
   */
  restoredBytes?: number;
}

/**
 * 🔴 **保存領域の太り具合**(#999 段①)── `storageGauge` の返り値。
 *
 * ⚠ **「file の大きさ」と「中身の大きさ」は別物である**。sqlite は消しても
 *   file を縮めず、空いたページ(freelist)として持ち続ける ── 太った分は
 *   `freeBytes` に出る。🔑 戻せる量の上限が `freeBytes`(`VACUUM` で全部返るとは
 *   限らない ── 返るかどうかは実測の対象)。
 */
export interface StorageGauge {
  /** `PRAGMA page_count`。 */
  pageCount: number;
  /** `PRAGMA page_size`(byte)。 */
  pageSize: number;
  /** `PRAGMA freelist_count` ── 空いたまま持っているページ数。 */
  freelistCount: number;
  /** `pageCount × pageSize`(DB file の大きさ)。 */
  fileBytes: number;
  /** `freelistCount × pageSize`(空いたまま抱えている量)。 */
  freeBytes: number;
  /**
   * FTS5 の索引の**段数の代理**= `entries_fts_idx` の `count(DISTINCT segid)`。
   *
   * ⚠ 段(segment)の数そのものではなく**索引に葉を持つ段の数**。⚠ 数えるのは
   *   索引の表(`_idx`)だけなので本文は読まないが、**葉の数に比例して走査する**
   *   (その時間は `elapsedMs` に含まれる)。表が無い / 読めないときは `null`
   *   (索引を持たない DB で 0 と嘘を言わない)。
   */
  ftsSegments: number | null;
  /** `PRAGMA journal_mode` の実値(`truncate` / `delete` / `memory` …)。 */
  journalMode: string;
  /** `PRAGMA temp_store` の実値(0 = 既定 / 1 = file / 2 = memory)。 */
  tempStore: number;
  /** `PRAGMA synchronous` の実値(0 OFF / 1 NORMAL / 2 FULL / 3 EXTRA)。FULL と決めた(#1007 段③)。 */
  synchronous: number;
  /** 測るのに掛かった時間(ms)── 「読むだけで安い」の裏取り用。 */
  elapsedMs: number;
}

/**
 * 🔴 **索引の片づけ 1 回の結果**(#999 段③)── `optimizeIndexes` の返り値。
 *
 * ⚠ `elapsedMs` は **片づけそのもの**(前後の計測は含まない)。
 */
export interface OptimizeIndexesResult {
  /** 片づけに掛かった時間(ms)。 */
  elapsedMs: number;
  before: StorageGauge;
  after: StorageGauge;
}

/** 🔴 **縮める 1 回の結果**(#999)── 形は `OptimizeIndexesResult` と同じ(前後 + 所要)。 */
export type VacuumResult = OptimizeIndexesResult;

export interface CountsResult {
  entries: number;
  relations: number;
  revisions: number;
  assets: number;
}

/**
 * 🔴 **`PRAGMA quick_check` の生の行と、schema の対応表**(#971 段③)。
 *
 * 🔑 **読み解くのは features 層**(`features/storage/db-rescue.ts`)── ここが
 *   返すのは**測った物だけ**である(worker に日本語の判断を持たせない)。
 * ⚠ `schema` を必ず添える ── これが無いと `Tree <N>` を名前に直せず、
 *   「どこが壊れたか分からない」としか言えなくなる。
 */
export interface IntegrityCheckResult {
  /** `PRAGMA quick_check(N)` が返した行(⚠ 1 行に改行で何十件も入る)。 */
  rows: string[];
  /** `sqlite_schema` の root page 一覧。⚠ 読めなければ空(隠さない)。 */
  schema: Array<{ type: string; name: string; rootpage: number }>;
  /** 掛かった時間(ms)。⚠ 数 GB では分の単位になるので、画面に出す。 */
  elapsedMs: number;
}

/** 🔴 **起動の検めの計画**(#1007 段①)。 */
export interface IntegrityPlan {
  /** 前回検め終えた時刻(ISO)。⚠ 1 度も検めていなければ `null`(0 と言わない)。 */
  lastCheckedAt: string | null;
  /** 検める表(btree を持つものだけ。`rootpage` 順)。 */
  tables: string[];
}

/** 🔴 **拾えた 1 ページ**(#971 段③)。⚠ 拾えなかった区画の数を必ず載せる。 */
export interface RescuePage {
  rows: Array<{
    rowid: number;
    cid: string;
    lid: string;
    title: string;
    archetype: string;
    body: string;
    /** 読めた並び・時刻(#1087)。⚠ 列が NULL / 読めなければ `null`(呼び側が代わりを決める)。 */
    entryOrder: number | null;
    createdAt: string | null;
    updatedAt: string | null;
  }>;
  /** 次に頼むときの `afterRowid`。 */
  lastRowid: number;
  /** 🔴 **読めなかった区画の数**(このページの分)。 */
  skipped: number;
  /** 空で返った区画の数(⚠ 壊れているときは**これが大半**になる)。 */
  empty: number;
  /** ⚠ 読めなければ `null` ── 進み具合を出せないだけで、拾うのは続けられる。 */
  maxRowid: number | null;
  /** `maxRowid` を追い越した = ここで終わってよい。 */
  done: boolean;
}

/** 拾い出しの 1 ページの共通部分(`rows` 以外)。 */
export interface RescuePageBase {
  lastRowid: number;
  skipped: number;
  empty: number;
  maxRowid: number | null;
  done: boolean;
}

export interface RescueRelationsPage extends RescuePageBase {
  rows: Array<{
    rowid: number;
    cid: string;
    id: string;
    fromLid: string;
    toLid: string;
    kind: string;
  }>;
}

export interface RescueRevisionsPage extends RescuePageBase {
  rows: Array<{
    rowid: number;
    cid: string;
    entryLid: string;
    revOrder: number;
    createdAt: string | null;
    title: string | null;
    archetype: string | null;
    kind: string;
    snapshot: string;
    contentHash: string | null;
    /**
     * 🔴 ゴミ箱へ移すときに控えた 作成日・並びの位置・更新日時(台帳 #1852 束 F2 / 依頼 119-1 A)。ゴミ箱のノートの頭の行だけが持つ。
     * ⚠ NULL / 読めなければ `null`(控えが無い。戻すときは従来どおり)。
     */
    entryCreatedAt: string | null;
    entryOrder: number | null;
    entryUpdatedAt: string | null;
  }>;
}

export type RequestFor<Op extends StorageRequest['op']> = Extract<
  StorageRequest,
  { op: Op }
>;

export interface ResultMap {
  init: InitResult;
  /**
   * DB 画像。⚠ **`bytes` が 0 のことがある**(まだ 1 行も無い DB)── 呼び側は
   * 器へ書かない(空を書くと、次の起動が「記録がある」と読んで中身ごと空になる)。
   */
  exportImage: { image: Uint8Array };
  /**
   * 捨てられたか。⚠ `wiped: false` は**失敗ではない** ── この端末では DB が
   * メモリ上にあり(OPFS が使えない)、**ディスクに捨てる物が無い**という意味である。
   */
  wipeStorage: { wiped: boolean; note: string | null };
  openContainer: null;
  /**
   * この端末のコンテナ id。`created` は**採番した回だけ** true
   * (⚠ test の空振り防止に使う ── 「既に在った」と見分けが付かないと、
   * 採番を消す変異が「既存を返しただけ」に見えて生き延びる)。
   */
  resolveContainer: { cid: string; created: boolean };
  /**
   * 生きている器(作られた順)。
   * ⚠ `createdAt` を返すのは**並びの前提を検めるため** ── `ORDER BY created_at`
   *   は「作成時刻が入っている」ことに乗っており、NULL は ASC の先頭に来るので、
   *   埋め忘れると**並びの主張が黙って壊れる**。返さないと test から見えない。
   */
  listContainerIds: { containers: Array<{ cid: string; createdAt: string | null }> };
  listWorkspaces: {
    workspaces: Array<{ cid: string; title: string; createdAt: string | null; kinds: KindTally }>;
    activeCid: string | null;
  };
  createWorkspace: { cid: string };
  switchWorkspace: null;
  renameWorkspace: null;
  deleteWorkspace: { removed: KindTally };
  listEntryMetas: EntryMetaRow[];
  listSystemEntries: EntryMetaRow[];
  /** 追記できたら `null`(設計 doc §7、段②a)。 */
  appendMessage: null;
  listTagColors: Array<{ tag: string; color: string }>;
  putTagColor: null;
  listNotePins: string[];
  putNotePin: null;
  listNoteLabels: Array<{ lid: string; color: number }>;
  putNoteLabel: null;
  /** カンバンの札(ノートの並び → 行番号 順)。⚠ 切ったときは `truncated`。 */
  taskScan: TaskScan;
  /** 連絡先(題名順は描画側)。⚠ 切ったときは `truncated`。 */
  contactScan: ContactScan;
  /** 計った時間(日ごとの束ね方は描画側)。⚠ 切ったときは `truncated`。 */
  workLogScan: WorkLogScan;
  snippetScan: SnippetScan;
  getBody: string | null;
  /** 読めたものだけ(要求順)。⚠ 無い lid は**黙って落ちる**。 */
  getBodies: Array<{ lid: string; body: string }>;
  /**
   * 所有 entry の lid。見つからなければ null(呼び側が user へ断る)。
   * `name` は所有 entry の `attachment.name`(元の file 名)── 読めない / 空なら null
   * (#1207 I4: 右の列の「本文で使う添付」が、説明文の空の添付に file 名を出す)。
   */
  findAssetOwner: { lid: string | null; name: string | null };
  /**
   * `sharers` = 同じファイルを指す、ほかの添付のノートの数 / `linkNotes` = その鍵を指すリンクを持つ、ほかのノートの数 /
   * `links` = そのリンクの数 / 添付のノートが無い・実体が分からないときは `null`。
   */
  assetShareProbe: { sharers: number; linkNotes: number; links: number } | null;
  /**
   * 当たった lid。⚠ **並びは entry_order**(一覧と同じ)── 関連度順にしない。
   * 一覧の並びが検索のたびに変わると、user は「どこへ行ったか」を見失う。
   */
  searchEntries: { lids: string[]; truncated: boolean };
  /**
   * 探す面の行(#680)。⚠ **並びは関連度**(`bm25` 昇順 = 良い順。LIKE 側は entry_order)
   * ── 左の列(`searchEntries`)と違い、こちらは「見つける」ための面なので
   * 並びが変わってよい。⚠ 切ったときは `truncated`。
   */
  searchDetail: { rows: SearchDetailRow[]; truncated: boolean };
  /** `titleOnly` = 題名だけで指していて、同じ題名のノートが残る参照元(#2413)。古い worker は返さない。 */
  findBacklinks: { lids: string[]; truncated: boolean; titleOnly?: string[] };
  findUnlinkedMentions: { items: Array<{ lid: string; count: number }>; truncated: boolean };
  /** ⚠ 書いていなければ `wrote: null`(相手が消えた / もう言及が無い)。 */
  linkMentions: { wrote: { lid: string; body: string; stamps: EntryStamps } | null; links: number };
  /** ⚠ 写す物が無ければ `wrote: []`・`moved: 0`。 */
  carryOverTasks: { wrote: Array<{ lid: string; body: string; stamps: EntryStamps }>; moved: number };
  /**
   * 集計(#184)── **1 回の走査で目録と表を同時に返す**。
   * ⚠ **捨てた数を返す**(`omittedKeys` / `omittedGroups`)── 黙って切ると
   * user は「その項目は無い」と読む。
   * ⚠ `groups` は key を渡していないとき `null`(0 組ではない)。
   */
  queryScan: { keys: QueryKeyResult; groups: QueryGroupResult | null };
  /**
   * スマートフォルダの当たり(#421 段①)。
   * ⚠ `total` は**上限で切る前**の数 ── 黙って切ると user は「これで全部」と読む。
   */
  smartScan: { lids: string[]; total: number };
  /**
   * 打った SQL の答え(#681 段②)。
   * ⚠ `truncated` = **上限で切った**(黙って切ると user は「これで全部」と読む)。
   * ⚠ 値は `postMessage` に載る形だけ ── `Uint8Array`(BLOB)は**大きさの字**へ畳む。
   */
  /** 取り込んだ `.sqlite` / `.csv` / `.tsv` を開いた結果(#681 段③ の 2 つ目、#854 段①)。 */
  openSqlGuest: {
    /** 中に在る表の名前(打つ前に「何が在るか」を見せる)。 */
    tables: string[];
    /** 画像の大きさ(バイト)。⚠ 常駐メモリの目安として画面に出す。 */
    bytes: number;
    /**
     * 🔴 **上限を超えて打ち切ったか**(#854 段①)。⚠ `.sqlite` は常に `false`
     *   (打ち切りは csv / tsv だけの話 ── 中身は開いた時点で丸ごと読める形である)。
     *   黙って切ると user は「これで全部」と読む。
     */
    truncated: boolean;
    /**
     * 🔴 **Shift_JIS と推測して読んだか**(csv / tsv のみ。省略 = そうではない)。⚠ 推測なので、画面は
     *   「文字が崩れて見えるときは UTF-8 で保存し直してください」と添える(取り込みの注意と同じ字)。
     */
    sjis?: boolean;
  };
  closeSqlGuest: null;
  /**
   * 取り込んだ `.sqlite` を写しのために開いた結果(#682 段④d)。`tables` = 元の名前の一覧(名前順)。
   * 🔴 `views` = **写さない**ビューの名前(名前順)。⚠ 必須の field(省ける形にすると、worker が書き忘れても tsc が黙る ──
   *   書き忘れは「ビューが黙って無い」側へ倒れる)。
   * 🔴 `ftsTables` = **写さない**全文検索(FTS5)の仮想表本体の名前(名前順。影の表は含めない)。⚠ 必須(`views` と同じ理由)。
   */
  openSqliteExport: { session: string; tables: string[]; views: string[]; ftsTables: string[] };
  /** 表 1 つ分の NDJSON(#682 段④d)。⚠ 応答は **transfer で渡る**(ゼロコピー)。 */
  exportSqliteTable: SqliteExportedTable;
  closeSqliteExport: null;
  /** PKC3 入り HTML の DB の写しから読んだバックアップの材料(#1416)。 */
  readImageArchive: ImageArchiveData;
  /** ノート内データフローの答え(#2115 PR-3)。 */
  runNoteDataflow: DataflowEvalResult;
  runReadOnlySql: {
    columns: string[];
    rows: Array<Array<string | number | null>>;
    truncated: boolean;
    /** かかった時間(ms)。⚠ 「速いか」を user が見られるようにする。 */
    ms: number;
  };
  /**
   * `done` = これ以上ない。`rows` は `entry_order, lid` 順(並びの正本)。
   * `next` = 続きのカーソル(呼び出し側はこれをそのまま渡す ── 自分で組まない)。
   */
  listBodies: {
    rows: Array<{ lid: string; body: string }>;
    done: boolean;
    next?: { entryOrder: number; lid: string };
  };
  /**
   * 🔑 **DB が刻んだ時刻**(P9 段①)。`datetime('now')` を打つのは worker だけなので、
   * 返さないと主スレッドは次の boot まで作成・更新を知らない。
   * ⚠ **null 許容にしているのは行が消えていた場合だけ** ── 通常は必ず値が入る
   * (`tests/adapter/entry-timestamps.test.ts` が「実際に届くこと」を pin している。
   * optional にすると writer が代入を落としても tsc が黙り、全件で無効化される)
   */
  upsertEntry: EntryStamps;
  /**
   * 🔴 添付の差し替えの結果(#205 / #178 の残り)。
   *
   * 🔑 **書けた本文を返す** ── 呼び側は画面に開いている本文を差し替える
   * 必要がある(返さないと、次に開き直すまで古い情報が出る)。
   * ⚠ `problem` は **null が正常** ── 「添付ノートが無い」「実体が分からない」は
   *   例外ではなく**断りの理由**なので、投げずに名前で返す。
   */
  replaceAssetRefs: {
    problem: 'missing-entry' | 'missing-asset' | null;
    /** 中身が同じ = 何もしなかった(異常ではない)。 */
    unchanged: boolean;
    wrote: Array<{ lid: string; body: string; stamps: EntryStamps }>;
    /** 旧 key を指したまま残った lid(⚠ 0 でなければ呼び側が件数を出す)。 */
    stale: string[];
    overBudget: boolean;
  };
  /** 書き換えたノート(本文と刻印)と、字を直したリンクの総数。 */
  renameLinkTexts: {
    wrote: Array<{ lid: string; body: string; stamps: EntryStamps }>;
    links: number;
    /**
     * 🔴 書き換えなかった `[[旧い題名]]` を持つノートの数と理由(#2406 / Q-086)。`same-title` = 同じ題名のノートがほかに在る
     *   (どれを指すか決められない)、`unwritable` = 新しい題名が `[[ ]]` に書けない。⚠ 旧い worker は返さない(知らせが出ないだけ)。
     */
    kept?: { notes: number; reason: 'same-title' | 'old-title-shared' | 'unwritable' };
    takeover?: { notes: number };
  };
  /** ⚠ 行が無ければ `null`(消えたノートの改名 ack を握り潰さない)。 */
  renameEntry: EntryStamps | null;
  /** ⚠ 行が無ければ `null`(消えたノートの並べ替えを「成功」と言わない)。 */
  reorderEntry: EntryStamps | null;
  /** 1 行でもノートが無ければ `missing` にその lid(何も書いていない)。書けたら行ごとの刻み(頼んだ順)。 */
  reorderEntries: { stamps: EntryStamps[]; missing: null } | { stamps: null; missing: string };
  bulkUpsertEntries: null;
  deleteEntry: null;
  listRelations: RelationRow[];
  bulkUpsertRelations: null;
  deleteRelation: null;
  /** 並びも書いたら `{ orderWritten: true }`。⚠ 旧い worker は `null`(並びは書いていない)。 */
  setEntryParent: { orderWritten: true } | null;
  importRevisionChains: ImportRevisionsResult;
  exportRevisionChain: EncodedRevisionRow[];
  restoreRevisionChains: ImportRevisionsResult;
  revisionCounts: RevisionCountRow[];
  getRevision: RevisionBody | null;
  listRevisionMetas: RevisionMetaRow[];
  revisionDiffStats: RevisionDiffStat[];
  listRevisionLids: string[];
  listTrash: RevisionMetaRow[];
  listTrashHeads: TrashHeadRow[];
  restoreTrashNotes: ImportRevisionsResult;
  purgeTrash: { purged: number };
  putAssetMeta: null;
  listAssetMetas: AssetMetaRow[];
  deleteAssetMeta: null;
  scanAssetRefs: { referenced: string[] };
  storageProfile: StorageProfileResult;
  counts: CountsResult;
  storageGauge: StorageGauge;
  optimizeIndexes: OptimizeIndexesResult;
  vacuum: VacuumResult;
  checkIntegrity: IntegrityCheckResult;
  integrityPlan: IntegrityPlan;
  integrityStamp: null;
  rescueEntries: RescuePage;
  rescueRelations: RescueRelationsPage;
  rescueRevisions: RescueRevisionsPage;
  syncConfigure: null;
  syncSnapshot: SyncSnapshotResult;
  syncCommitExport: { device: string; seq: number; marks?: Array<{ key: string; v: string }> };
  syncSeed: { written: boolean };
  syncApply: SyncApplyResult;
  syncUndo: { restored: number; skipped: number };
  syncMeasureNotes: Array<{ lid: string; content: string; place: string }>;
  syncForget: { removed: number };
  syncSetSelectiveScope: SyncSelectiveSetting;
  syncSelectiveView: {
    selective: SyncSelectiveSetting;
    /** 生きているノートのメタ(`'selective'` のときだけ。`'all'` は空)。 */
    notes: Array<{ lid: string; archetype: string; parentLid: string | null }>;
    relations: Array<{ from: string; to: string; kind: string }>;
    /** 本文の参照(`'selective'` かつ関連をたどるときだけ)。 */
    bodyRefs: Record<string, string[]>;
  };
  close: null;
}
