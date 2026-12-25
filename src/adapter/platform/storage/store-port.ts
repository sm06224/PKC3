/**
 * effect 層の StorePort を StoreClient(sqlite worker)へ配線する adapter。
 *
 * persistEntry が受け取るのは reducer が COMMIT_EDIT 時点で確定した行全体
 * (FlavorSpec.extract 済みの抽出列込み ── review K / C-1 の解消形)。
 * ここでは meta の解決も抽出もしない ── 届いた行をそのまま upsert する。
 */
import type { EntryMeta, Relation } from '@core/model/entry-meta';
import type { StorePort } from '@adapter/state/store-effects';
import type { EntryMetaRow } from './schema';
import type { RelationRow } from './protocol';
import type { StoreClientLike } from './store-proxy';
import { clearAppStorage } from '@adapter/platform/app-storage';
import { clearEntryWidgetStorage } from '@adapter/platform/widget-storage';

export function relationFromRow(row: RelationRow): Relation {
  return {
    id: row.id,
    fromLid: row.from_lid,
    toLid: row.to_lid,
    kind: row.kind,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function metaFromRow(row: EntryMetaRow): EntryMeta {
  return {
    lid: row.lid,
    title: row.title,
    archetype: row.archetype,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    entryOrder: row.entry_order,
    status: row.status,
    date: row.date,
    archived: row.archived !== 0,
    bodyChars: row.body_chars,
  };
}

/**
 * 生存 entry の保持上限(P5c)。**逆向き差分チェーン**により 1 件あたりの容量が
 * 桁で下がったので、PKC2 相当の全文 20 件から 100 件へ引き上げている
 * (実測は P5c-3 の probe で出す)。settings 表へ移す条件: user が変えたいと言ったとき。
 */
export const REVISION_KEEP_LATEST = 100;

/**
 * 🔴 **この窓の合言葉**(#836、2026-09-09)。
 *
 * ⚠ 取り込んだ `.sqlite` の接続は worker に在り、**窓は 2 枚開ける**
 *   (#300 段③ の裁定「同じタイルを 2 回押したら 2 枚開く」)。合言葉が無いと
 *   worker には「誰の客か」が分からないので、**2 枚目が 1 枚目の客を横取りする**。
 * 🔑 `createStorePort` は**窓ごとに 1 回**呼ばれる(`main.ts`)ので、ここで作れば
 *   窓の寿命とちょうど一致する ── 上の層は 1 つも知らずに済む。
 * ⚠ **合言葉が同じになってはいけない**ので、乱数から作る(器の id では、
 *   同じ PKC を 2 枚開いた形で必ず衝突する)。
 */
function newGuestKey(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
  const uuid = c?.randomUUID?.();
  return uuid ?? `w-${String(Date.now())}-${String(Math.random()).slice(2)}`;
}

export function createStorePort(client: StoreClientLike, cid: string): StorePort {
  const guestKey = newGuestKey();
  return {
    getBody: (lid) => client.request({ op: 'getBody', cid, lid }),
    /**
     * 本文の全文検索(#181)。⚠ ここは**渡すだけ** ── 引き方(FTS / LIKE)の規則は
     * `features/filter/search-query.ts` が 1 か所で持ち、実行は worker がする。
     * ⚠ **そのまま返す**(#680)── 直す前は `.lids` だけ取り、worker が返す
     *   `truncated`(200 件で切った)を**ここで捨てていた**。左の列が「ほかにも
     *   あります」と言えなかった唯一の理由がこの 1 行である。
     */
    searchEntries: (query, within) =>
      client.request(
        within === undefined ? { op: 'searchEntries', cid, query } : { op: 'searchEntries', cid, query, within },
      ),
    /**
     * 探す面の検索(#680)。⚠ ここも**渡すだけ** ── 抜粋の作り方と並びは worker、
     * 印の綴りは `features/filter/search-snippet.ts` が持つ。
     */
    searchDetail: (query) => client.request({ op: 'searchDetail', cid, query }),
    /**
     * 🔴 **打った SQL を、読むだけで走らせる**(#681 段②)。⚠ ここも**渡すだけ** ──
     *   engine の門(`PRAGMA query_only` / 進み具合の見張り)は worker が持つ。
     * ⚠ **`cid` を渡さない** ── ほかの op と違い、これは**この DB そのもの**への
     *   問い合わせである(器で絞らない)。
     */
    /**
     * 🔴 **ノート内データフローを使い捨ての `:memory:` で評価する**(#2115 PR-3)。⚠ ここも**渡すだけ** ──
     *   器を開く・閉じる・見張るのは worker。⚠ `cid` を渡さない(主の DB には触れない op である)。
     */
    runNoteDataflow: (input) => client.request({ op: 'runNoteDataflow', input }),
    runReadOnlySql: (sql, limits) =>
      client.request({
        op: 'runReadOnlySql',
        sql,
        maxRows: limits.maxRows,
        maxSteps: limits.maxSteps,
        maxMs: limits.maxMs,
        ...(limits.guest === true ? { guest: guestKey } : {}),
      }),
    /**
     * 🔴 **取り込んだ `.sqlite` を開く**(#681 段③ の 2 つ目)。⚠ ここも**渡すだけ** ──
     *   別の接続にするのも、読めない bytes を断るのも worker が持つ。
     * ⚠ **`cid` を渡さない**(`runReadOnlySql` と同じ ── 器で絞る話ではない)。
     * 🔑 渡すのは**窓の合言葉**だけ(#836)── 上の層は「窓が 2 枚ある」ことを
     *   1 つも知らずに済む(知っているのはここと worker だけ)。
     */
    openSqlGuest: (image, source) =>
      client.request({
        op: 'openSqlGuest',
        image,
        guest: guestKey,
        // 🔴 .sqlite 以外を開くときだけ渡す(#854 段① / 段③、後方互換のため省略可)
        ...(source === undefined ? {} : { source }),
      }),
    closeSqlGuest: () => client.request({ op: 'closeSqlGuest', guest: guestKey }),
    /**
     * 🔴 **`.sqlite` を DuckDB 用の NDJSON の写しにする 3 つの口**(#682 段④d。開く / 表を 1 つ写す / 閉じる)。
     *   ⚠ ここも**渡すだけ** ── 開く・読む・天井で断る・閉じるは worker が持つ(窓の合言葉は要らない)。
     */
    openSqliteExport: (image) => client.request({ op: 'openSqliteExport', image }),
    exportSqliteTable: (session, table, maxTableBytes) =>
      client.request({ op: 'exportSqliteTable', session, table, maxTableBytes }),
    closeSqliteExport: (session) => client.request({ op: 'closeSqliteExport', session }),
    /**
     * 🔴 **このノートを参照しているのはどれか**(#348)。⚠ ここも**渡すだけ** ──
     * 探し方(`entry:<lid>` を LIKE で当てる)の規則は worker が 1 か所で持つ。
     */
    findBacklinks: (lid) => client.request({ op: 'findBacklinks', cid, lid }),
    findUnlinkedMentions: (lid) => client.request({ op: 'findUnlinkedMentions', cid, lid }),
    /** 🔴 言及をリンクに変える(#1966 4-1)。走査も書込も worker の 1 tx。 */
    linkMentions: (lid, sourceLid) =>
      client.request({ op: 'linkMentions', cid, lid, sourceLid, keepLatest: REVISION_KEEP_LATEST }),
    /** 🔴 前の日の未完了を引き継ぐ(#1966 4-4)。2 冊の走査も書込も worker の 1 tx。 */
    carryOverTasks: (lid, sourceLid) =>
      client.request({ op: 'carryOverTasks', cid, lid, sourceLid, keepLatest: REVISION_KEEP_LATEST }),
    /**
     * 集計(#184)。⚠ ここも**渡すだけ** ── 束ね方(並び・上限)の規則は
     * `features/query/group-by.ts` が 1 か所で持つ(PKC2 は描画関数の中に
     * 直書きして 3 実装に増やした)。
     * ⚠ 目録と表は **1 回の走査**で返る(別々に頼むと DB を 2 度舐める)。
     */
    queryScan: (key) => client.request({ op: 'queryScan', cid, ...(key === null ? {} : { key }) }),
    /**
     * スマートフォルダの当たり(#421 段①)。⚠ ここも**渡すだけ** ── 当て方
     * (AND / 大小無視 / 上限 / 自分を除く)の規則は
     * `features/smart/smart-spec.ts` が 1 か所で持つ。
     */
    smartScan: async (lid, q) =>
      (await client.request({ op: 'smartScan', cid, lid, ...q })) as {
        lids: string[];
        total: number;
      },
    /**
     * 予定の札(#277 段②-b / #292 段⑤)。⚠ ここも**頼むだけ** ── 絞り込み(抽出列)も
     * 上限も worker と `features/schedule/task-cards.ts` が持つ。
     */
    taskScan: () => client.request({ op: 'taskScan', cid }),
    contactScan: () => client.request({ op: 'contactScan', cid }),
    workLogScan: () => client.request({ op: 'workLogScan', cid }),
    snippetScan: () => client.request({ op: 'snippetScan', cid }),
    getBodies: (lids) => client.request({ op: 'getBodies', cid, lids }),
    listBodies: (after, maxBytes) =>
      client.request({ op: 'listBodies', cid, maxBytes, ...(after ? { after } : {}) }),
    // 🔑 **刻まれた時刻をそのまま返す**(P9 段①)。捨てると主スレッドは次の boot まで
    // 作成・更新を知らず、情報列が終日「—」になる(実際にそうなっていた)
    /**
     * 🔴 **題名だけを書き換える**(#178)。⚠ `persistEntry` を使わない ──
     * あれは**本文を書き戻す**ので、読んでから書くまでの間に別のタブ / 窓が
     * 本文を書いていると消える(しかも履歴にも残らない)。
     */
    renameEntry: (lid, title) => client.request({ op: 'renameEntry', cid, lid, title }),
    /**
     * 🔴 **並びだけを書き換える**(#178 の残り)。⚠ 改名と**同じ理由** ──
     * 直す前の並べ替えは `getBody` → 本文ごと書き戻す形で、読んでから書くまでの間に
     * 別のタブ / 窓が書いていると**それを消していた**(履歴にも残らない)。
     */
    reorderEntry: (lid, entryOrder) =>
      client.request({ op: 'reorderEntry', cid, lid, entryOrder }),
    /** 🔴 並べ替えの何行かを 1 つの tx で(#2335)。 */
    reorderEntries: (rows) =>
      client.request({ op: 'reorderEntries', cid, rows: rows.map((r) => ({ lid: r.lid, entryOrder: r.entryOrder })) }),
    /**
     * 🔴 **添付の実体を差し替え、参照を書き換える**(#205 / #178 の残り / #212)。
     * ⚠ 改名 / 並べ替えと**同じ理由** ── 直す前は主スレッドが全本文を読んでから
     * 1 件ずつ書いており、その間に別のタブ / 窓が書くと消していた(履歴にも残らない)。
     * 🔑 走査ごと worker の 1 tx へ入れたので、衝突しうる状態が消えた。
     */
    replaceAssetRefs: (input) =>
      client.request({
        op: 'replaceAssetRefs',
        cid,
        targetLid: input.targetLid,
        newKey: input.newKey,
        newHash: input.newHash,
        newBytes: input.newBytes,
        newName: input.newName,
        newMime: input.newMime,
        savedAt: input.savedAt,
      }),
    /** 🔴 改名のとき、ほかのノートのリンクの字を新しい題名へ(#1163 依頼 177)。走査も書込も worker の 1 tx。 */
    renameLinkTexts: (input) =>
      client.request({
        op: 'renameLinkTexts',
        cid,
        lid: input.lid,
        oldTitle: input.oldTitle,
        newTitle: input.newTitle,
        skipLids: [...input.skipLids],
        ...(input.onlyIfTitle !== undefined ? { onlyIfTitle: input.onlyIfTitle } : {}),
        keepLatest: REVISION_KEEP_LATEST,
      }),
    persistEntry: (entry, opts) =>
      client.request({
        op: 'upsertEntry',
        cid,
        entry,
        checkpoint: opts?.checkpoint === true,
        keepLatest: REVISION_KEEP_LATEST,
        // ⚠ 居場所は**同じ tx**で(#258)── 省略時は辺に触らない
        ...(opts?.parent ? { parent: opts.parent } : {}),
        // 🔴 読んだものと違っていたら書かせない(#178)── 省略時は last-write-wins
        ...(opts?.expectHash !== undefined ? { expectHash: opts.expectHash } : {}),
        // 🔴 本文だけ書く(題名・並びは disk の値を保つ。#1087)
        ...(opts?.keepMeta === true ? { keepMeta: true } : {}),
      }),
    /**
     * ノートを消す。⚠ **アプリの保存領域はここでは消さない**(P8 段⑳)。
     *
     * 🔴 段⑯ はここで `clearAppStorage(lid)` を呼んでいたが、**削除は可逆**
     * (ゴミ箱から戻せる)なのに保存領域だけ不可逆に消えていた ── 確認文が
     * 「ゴミ箱から戻せます」と言っているのに、戻すとアプリの中身は 0 件。
     * 家計簿アプリに数か月ぶん貯めた入力が、警告 1 行も無く消える。
     * 後始末は**唯一の不可逆点**(ゴミ箱を空にする)へ移した。
     */
    deleteEntry: async (lid, opts) => {
      await client.request({
        op: 'deleteEntry',
        cid,
        lid,
        keepLatest: REVISION_KEEP_LATEST,
        // 🔴 何も書かれていない作りたてのノートはゴミ箱へ移さず消す(#1087)── 省略時はゴミ箱へ
        ...(opts?.untouched === true ? { untouched: true } : {}),
      });
    },
    setEntryParent: async (lid, parentLid, relationId, alsoIn, entryOrder) => {
      return client.request({
        op: 'setEntryParent',
        cid,
        lid,
        parentLid,
        relationId,
        ...(alsoIn !== undefined && alsoIn.length > 0 ? { alsoIn: [...alsoIn] } : {}),
        // 🔴 並びも同じ tx で(#2335)
        ...(entryOrder !== undefined ? { entryOrder } : {}),
      });
    },
    listRelations: () => client.request({ op: 'listRelations', cid }),
    // 🔴 #185: 1 件の作成・書き換えは既存の bulk を 1 件で使う(op を 2 つにしない)
    upsertRelation: async (rel) => {
      await client.request({ op: 'bulkUpsertRelations', cid, relations: [rel] });
    },
    deleteRelation: async (id) => {
      await client.request({ op: 'deleteRelation', cid, id });
    },
    listRevisionMetas: (entryLid) =>
      client.request({ op: 'listRevisionMetas', cid, entryLid }),
    revisionDiffStats: (entryLid) =>
      client.request({ op: 'revisionDiffStats', cid, entryLid }),
    getRevision: (revId) => client.request({ op: 'getRevision', cid, id: revId }),
    listTrash: () => client.request({ op: 'listTrash', cid }),
    /**
     * ゴミ箱を空にする(**唯一の不可逆点**)。
     * 🔴 ここでアプリの保存領域も畳む ── 戻せなくなるのはここだけなので、
     * 後始末もここに揃える(削除の可逆性と同じ意味論になる)。
     * ⚠ **消す前に lid を取る** ── 消した後では誰のデータだったか分からない。
     */
    purgeTrash: async (only) => {
      const trash = await client.request({ op: 'listTrash', cid });
      const res = await client.request({ op: 'purgeTrash', cid, ...(only === undefined ? {} : { lid: only }) });
      // 🔴 1 件だけ消した回は、その lid の保存領域だけ畳む(ほかのゴミ箱のノートは戻せるまま)
      for (const lid of new Set(trash.map((r) => r.entry_lid)))
        if (only === undefined || lid === only) {
          clearAppStorage(lid);
          // 🔑 ノートに埋め込んだウィジェットの保存も同じ不可逆点で畳む(PR-07 ── ゴミを残さない)
          clearEntryWidgetStorage(lid);
        }
      return res;
    },
  };
}
