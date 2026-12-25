/**
 * 🔴 **ノート本体を書く前に、空きを見る**(#971 段②の残り)。
 *
 * ## ⚠ ここまでの門は、添付にしか掛かっていなかった
 *
 * `storeAsset`(`attach.ts`)の門は **IDB へ bytes を置く直前**にだけ在り、
 * **sqlite が育つ経路は素通り**だった ── 2026-09-16 に user の DB が 4GB を
 * 超えて壊れたのは、こちら側である。
 *
 * ## 🔴 いちばん大事な設計:**減らす操作まで止めない**
 *
 * ⚠ 素直に「書き込みを全部止める」と、**空きが無い user は消すこともできなくなる** ──
 *   詰みである。だから止めるのは**増える側だけ**にする。
 *
 * | | op |
 * |---|---|
 * | 🔴 **止める(増える)** | ノートを書く / まとめて入れる / 履歴を取り込む / 添付の登記 / 関係をまとめて書く / 居場所を張る / 参照の張り替え |
 * | 🟢 **通す(減る・変わらない)** | 消す / ごみ箱を空にする / 添付の登記を消す / 関係を消す / 改名 / 並べ替え |
 *
 * 🔑 **改名と並べ替えを通す理由**は「1 列しか書かないので実質増えない」ことと、
 *   **止めても user が空きを作れない**ことの 2 つである。
 *
 * ## ⚠ 毎回は測らない
 *
 * `estimate()` は安くない ── 打鍵のたびに呼ぶと保存が遅くなる。
 * 🔑 **時間と回数の両方**で間隔を決める(片方だけだと、待っている間に
 *   大量に書く経路 / ほとんど書かない経路のどちらかで外す)。
 *
 * ⚠ **pure module**。ブラウザも時計も読まない ── 測った値を受け取って決めるだけ。
 */

/** ⚠ 読めなければ `undefined`(0 と決めつけない)。 */
export interface QuotaSample {
  readonly usage?: number;
  readonly quota?: number;
}

/**
 * 🔴 **これ以上空きが無いなら、増える書き込みを止める**。
 *
 * ⚠ 値の根拠:sqlite は本体に加えて**巻き戻し記録**を書くので、
 *   1 回の取引で「変える頁ぶん」の余白が要る。64MB は
 *   **普通のノート数千件ぶんの取引より十分大きく**、かつ
 *   **ここで止めれば user がまだ消せる**大きさである。
 * ⚠ 添付の門(`storeAsset`)は**置く物の大きさ × 1.2** で見る ── あちらは
 *   大きさが分かっているので比で見られる。こちらは分からないので**床**で見る。
 */
export const WRITE_FLOOR_BYTES = 64 * 1024 * 1024;

/** 測り直す間隔(⚠ 時間と回数の両方 ── 片方だけだとどちらかの経路で外す)。 */
export const QUOTA_RECHECK_MS = 30_000;
export const QUOTA_RECHECK_WRITES = 50;

/**
 * 🔴 **測る側が遅いとき、保存を待たせない**ための打ち切り。
 *
 * ⚠ `estimate()` は**書き込みの直前**に待つので、これが戻らないと
 *   その書き込みごと止まる ── 別のタブからの依頼は **10 秒**で打ち切られるので、
 *   測っている間にその期限を使い切ると「**保存できなかった**」になる。
 * 🔑 **測れなかった回は、断らない側へ倒す** ── 門の目的は
 *   「一杯のときに壊さない」であって、測ることそのものではない。
 */
export const QUOTA_ESTIMATE_TIMEOUT_MS = 2_000;

/**
 * 🔴 **増やす側の op**(= 止める対象)。
 *
 * ⚠ **`CORRUPT_BLOCKED_OPS` を使い回さない** ── あちらは「壊れているときに
 *   止める書き込み」で、**消す op も入っている**(壊れた DB へは消す書き込みも
 *   したくないので、あれで正しい)。こちらで同じ一覧を使うと
 *   🔴 **空きが無い user が消せなくなる = 詰む**。
 * 🔑 目的が違えば一覧も違う ── 同じ名前の集合に見えても、寄せてはいけない。
 */
export const QUOTA_BLOCKED_OPS: readonly string[] = [
  'upsertEntry',
  'bulkUpsertEntries',
  'bulkUpsertRelations',
  'setEntryParent',
  'putAssetMeta',
  'replaceAssetRefs',
  // 本文を書き換え、履歴に 1 版積む(増える側)。断られたら字が旧いまま残る(壊れない)
  'renameLinkTexts',
  // 言及をリンクに包む(#1966 4-1)── 本文を書き換え、履歴に 1 版積む(増える側)。断られたら字が旧いまま残る
  'linkMentions',
  // 前の日の未完了を引き継ぐ(#1966 4-4)── 2 冊の本文を書き換え、履歴に 1 版ずつ積む(増える側)
  'carryOverTasks',
  'importRevisionChains',
  'restoreRevisionChains',
  'restoreTrashNotes',
  // 🔴 端末間の同期(#2000 段 2)── 取り込みも書き出しの連番も増やす側。断られたら何も書かない(tx ごと)
  'syncApply',
  'syncUndo',
  'syncCommitExport',
  'syncSeed',
  // 🔴 メッセージの追記(設計 doc §7、段②a)── 本文を伸ばす書き込みなので増える側。
  //    断られた分は adapter 側の控え(IndexedDB)へ積む(`message-post.ts`)。
  'appendMessage',
  // 🔴 索引の片づけ(#999 段③)── 畳む途中で新しい段を先に書くので**一時的に増える**。
  //    user が押した操作ではなく自動で打つので、空きが無い端末には打たない側へ倒す
  'optimizeIndexes',
  // 🔴 保存領域を縮める(#999)── 作業中に**いまの大きさと同じだけ**一時的に増える。
  //    ⚠ ここは床(64MB)で断るだけ ── 「いまの大きさぶんの空きが在るか」は
  //    押す前に `features/storage/vacuum.ts` の `vacuumBlock` が見る(押せなくする)
  'vacuum',
  // 🔴 空のワークスペースを足す(#1455)── 器の行が 1 本増える(小さいが「増やす側」)
  'createWorkspace',
];

/**
 * 🟢 **空きが無くても通す書き込み**(減らす / 実質増えない)。
 *
 * 🔑 一覧にしてあるのは、**`QUOTA_BLOCKED_OPS` との和が
 *   `CORRUPT_BLOCKED_OPS` と一致すること**を test で見るためである
 *   (op を足した人が、どちらかへ入れるまで落ちる)。
 */
export const QUOTA_ALLOWED_WRITES: readonly string[] = [
  'deleteEntry',
  'deleteRelation',
  'purgeTrash',
  'deleteAssetMeta',
  'renameEntry',
  'reorderEntry',
  // 並べ替えをまとめて 1 tx で(#2335)── 並びの値を書くだけ(実質増えない)
  'reorderEntries',
  // 起動の検めの印(#1007 段①)── `settings` の 1 行を上書きするだけ(実質増えない)
  'integrityStamp',
  // タグの色(#1457)── `settings` の 1 行(外すときは減る)。空きが無くても付け外しできる
  'putTagColor',
  // ノートのピン留め(#1377)── `settings` の 1 行(外す・掃除するときは減る)。空きが無くても付け外しできる
  'putNotePin',
  // 色ラベル(#1982 段 4)── `settings` の 1 行(外すときは減る)。空きが無くても付け外しできる
  'putNoteLabel',
  // 端末間の同期(#2000 段 2)── 指紋を読むのが本体(端末 id の 1 行を作るだけ。実質増えない)。空きが無くても読める
  'syncSnapshot',
  // 端末間の同期の記録を全部消す(#2000 段 2)── 行を消すだけ(減らす側)。空きが無くても消せる
  'syncForget',
  // 選択同期の設定(#2066 段 5-A)── `settings` の数行(外すときは減る)。空きが無くても対象を付け外しできる
  'syncSetSelectiveScope',
  // ワークスペース(#1455)── 切り替え・改名は 1 行を上書きするだけ。削除は減らす側。空きが無くても通す
  'switchWorkspace',
  'renameWorkspace',
  'deleteWorkspace',
];

/**
 * 測り直すべきか。
 *
 * ⚠ **まだ 1 度も測っていないなら必ず測る**(`lastAt === null`)── 起動直後の
 *   1 回目を飛ばすと、**いちばん危ない瞬間**(既に一杯の DB を開いた直後)を見逃す。
 */
export function shouldRecheck(input: {
  readonly lastAt: number | null;
  readonly now: number;
  readonly writesSince: number;
}): boolean {
  if (input.lastAt === null) return true;
  if (input.now - input.lastAt >= QUOTA_RECHECK_MS) return true;
  return input.writesSince >= QUOTA_RECHECK_WRITES;
}

/**
 * 🔴 **増やす書き込みを断るか**。
 *
 * ⚠ **読めないときは断らない**(`unknown` → 通す)── 測れない端末で
 *   **保存できないアプリ**にしてしまうほうが、はるかに害が大きい。
 * 🔑 つまりこの門は**安全側が「通す」**である ── 壊れの門(`db-corruption`)とは
 *   倒し方が逆で、理由も逆である(あちらは書くほど壊れが広がるので止める側が安全)。
 */
export function refuseWrite(sample: QuotaSample): boolean {
  const room = quotaRoom(sample);
  if (room === null) return false;
  return room < WRITE_FLOOR_BYTES;
}

/**
 * 🔴 **ブラウザが言う、あと置ける量**(`quota − usage`)。
 *
 * ⚠ **読めないときは `null`**(0 と決めつけない)── 「読めない」を「空きが無い」と
 *   取り違えると、測れない端末で保存も縮めるのもできなくなる。
 * 🔑 **空きを問う門は、全部ここを通る**(`refuseWrite` = 増やす書き込み /
 *   `vacuumBlock` = 縮める操作)── 「読めない端末では断らない」の判定を 2 か所に書かない。
 */
export function quotaRoom(sample: QuotaSample): number | null {
  const { usage, quota } = sample;
  if (usage === undefined || quota === undefined) return null;
  if (!Number.isFinite(usage) || !Number.isFinite(quota)) return null;
  if (quota <= 0) return null;
  return quota - usage;
}

const QUOTA_LEAD =
  '保存できる空き容量が足りません。これ以上書き込むと保存に失敗して、' +
  '途中までしか書き込まれないことがあるので止めました。' +
  'まず、このタブの外(ほかのタブや、PKC3 以外のアプリ)で空きを作ってください。';

/**
 * 断るときに画面へ出す字。
 *
 * ⚠ **記法を書かない**(素のテキストとして出る面がある)。
 * 🔑 **できることを 2 つ書く** ── 「空きがありません」だけでは詰みに見える。
 *   ⚠ 「消す操作は止めていません」とは**言い切れない**(#1087 S2c)── 保存に失敗した直後は
 *   `phase` が `error` で、「使われていない添付を消す」は「ノートを保存し直す」を押すまで断られる。
 *   だから**空きを作る先(このタブの外)**を先に書く。
 *   「ノートを保存し直す」は本文の保存が失敗したときだけ在るボタンなので、ここ(どの op でも同じ字)には
 *   書かない ── 本文の保存の失敗には `WRITE_QUOTA_REFUSAL_BODY_SAVE` が順番つきで言う。
 */
export const WRITE_QUOTA_REFUSAL =
  QUOTA_LEAD +
  '空きができたら、システムの「容量の内訳」で重いノートを探すか、' +
  '「使われていない添付を消す」で整理できます。';

/**
 * 🔴 **本文の保存が空き容量で断られ、編集の画面へ戻したとき**の案内(台帳 #1852 束 S1、依頼 104-1 B)。
 * ⚠ 「編集の画面に残してある」は、戻せた場合だけ言う(`SYS_ERROR` の `keepEditing`)── 戻せなかったときは上の `_BODY_SAVE` を使う。
 */
export const WRITE_QUOTA_REFUSAL_EDITING =
  QUOTA_LEAD +
  '書きかけの字は、編集の画面にそのまま残してあります。空きができたら、もう一度「保存」を押してください。';

/**
 * 🔴 **本文の保存が空き容量で落ちたとき**の案内(#1087 D4)。順番は
 * ①タブの外で空きを作る → ②本文の上の「ノートを保存し直す」→ ③整理。
 * ⚠ ②は本文の保存が失敗したときだけ言う(添付・書き出しなど、そのボタンが無い場面には出さない ──
 *   だから `WRITE_QUOTA_REFUSAL`〔worker の断り。どの op でも同じ字〕とは別の定数にした)。
 * ⚠ 整理(③)は保存し直しの後でないと断られる(`phase` が `error` の間)ので、③を②より先に書かない。
 */
export const WRITE_QUOTA_REFUSAL_BODY_SAVE =
  QUOTA_LEAD +
  '空きができたら、まず本文の上の「ノートを保存し直す」を押してください(押すまでは、整理は始められません)。' +
  'そのあと、システムの「容量の内訳」で重いノートを探すか、' +
  '「使われていない添付を消す」で整理できます。';
