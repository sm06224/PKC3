/**
 * 🔴 **貼りたいノートを題名で選ぶ**(#427 段②)── 一覧を組む純関数。
 *
 * ## なぜ要るか(段① の残り)
 *
 * 段① の「参照をコピー」は **相手を開きに行ってから戻る**ので、
 * ⚠ **書いている手が止まる**。書きながら「先週の議事録」と打って選べれば止まらない。
 *
 * ## 【2026-10-26 改訂】`@` の小窓は #1450 で入れた(`features/markdown/inline-complete.ts`。帯・`Ctrl+Shift+K` もそのまま)
 *
 * 以下は入れる前の判断の記録。
 *
 * ## (旧)打鍵に追随する浮き物は作らない(既存の裁定に揃えた)
 *
 * #427 段② の起票は「`[[` か `@` で小窓を出す」と書いていたが、**採らない**。
 * ⚠ この repo は**同じ判断を 2 度している**:
 * - `insert-date`(2026-08-23)── `@` を退けた。`@[card](…)` と **1 打鍵目で衝突**する
 * - `insert-snippet`(#196 段②-b)── `/` を退けた。散文に普通に出る字なので**誤爆する**
 *
 * 🔑 どちらも理由の芯は同じで、不可侵指示
 * 「**マウスだけで完結し、キーボードは近道**」である ──
 * **打鍵でしか出ない道具は、マウスの人には存在しないのと同じ**。
 * ⚠ そして `[[` は PKC3 では**空いていない**(`[[ruby:…]]` / `[[em:…]]`)ので、
 * ルビを打つたびに小窓が出ることになる。
 *
 * 🔑 だから**書式の帯のボタン**を主の口にし、鍵は近道として添える
 * (`insert-date` / `insert-snippet` とまったく同じ形)。
 * ⚠ **失う動線は無い** ── 「書きながら選ぶ」は帯のボタンでも成立する
 * (caret はそのままで、選んだ物がその場に入る)。
 *
 * ⚠ **pure module**。browser API を持たない。
 */
import type { EntryMeta, Relation } from '@core/model/entry-meta';
import { formatStoredDate } from '@features/datetime/stored-date';
import { resolveCanonicalParents } from '@features/relation/tree';
import { foldText } from '@features/filter/fold-text';
import { matchesTitle, normalizeQuery } from '@features/filter/title-filter';
import { archetypeLabel } from '@features/flavor/archetype-label';

/**
 * 一覧に出す上限。
 * ⚠ **切ったことは呼び手が画面に出す**(`entryPickNote`)── 黙って切ると、
 *   探している物が出ていないのに「無い」と読まれる。
 */
export const ENTRY_PICK_LIMIT = 50;

export interface EntryPickRow {
  readonly lid: string;
  readonly title: string;
  /**
   * 種類の名前(同じ題名が並んだときの見分け)。🔴 同じ題名のノートがほかにも在る時は、入っているフォルダ・更新日・
   * 同じ題名の中で一覧の何件目かを添える(#2416 / 外部レビュー Q-092)。
   */
  readonly kind: string;
  /** 同じ題名のノートがほかにも在り、`kind` に見分けの字を足した行(#2423 / 外部レビュー Q-094 ── 小窓はこの行だけ 2 段にする)。 */
  readonly sameTitle?: boolean;
}

/**
 * 題名で絞った候補。
 *
 * 🔴 **自分自身は出さない** ── 開いているノートへのリンクを自分の本文に貼っても
 *   押せば同じ所に戻るだけで、user が欲しかった物ではない(そして
 *   「押しても何も起きない」に見える)。
 *
 * ⚠ **ごみ箱の中は自動的に出ない** ── 捨てた entry は `entryMetas` から外れる
 *   (`trashPanel` は `entryMetas` に**居ないもの**を持つ)。だからここで
 *   除く条件を書かない ── 書くと「2 か所で同じ判定」になる(CLAUDE.md §7)。
 *
 * ⚠ 並びは **`order`(一覧と同じ)** を尊重しつつ、**題名の頭から一致**する物を
 *   先に出す ── 「議事」と打った人が探しているのは、たいてい題名がそれで
 *   始まる物である。
 *
 * @param order 一覧の並び(`state.order`)。⚠ ここに無い lid は出さない
 * @param selfLid いま開いているノート(`null` なら除かない)
 */
export function entryPickRows(
  entryMetas: ReadonlyMap<string, EntryMeta>,
  order: readonly string[],
  query: string,
  selfLid: string | null,
  limit: number = ENTRY_PICK_LIMIT,
  relations?: readonly Relation[],
): EntryPickRow[] {
  const shown = matchedRows(entryMetas, order, query, selfLid).slice(0, limit);
  return sameTitleKinds(shown, entryMetas, selfLid, relations);
}

/** 題名が合う行を、頭から一致する物を先にして全部(切る前)。⚠ 数えるだけの `entryPickTotal` も同じこれを通す(条件を 2 本にしない)。 */
function matchedRows(
  entryMetas: ReadonlyMap<string, EntryMeta>,
  order: readonly string[],
  query: string,
  selfLid: string | null,
): EntryPickRow[] {
  const q = normalizeQuery(query);
  const head: EntryPickRow[] = [];
  const rest: EntryPickRow[] = [];
  for (const lid of order) {
    if (lid === selfLid) continue;
    const meta = entryMetas.get(lid);
    if (meta === undefined) continue;
    if (!matchesTitle(meta.title, q)) continue;
    const row = { lid, title: meta.title, kind: archetypeLabel(meta.archetype) };
    // ⚠ `q === ''` のときは全部が「頭から一致」なので、並びは `order` のまま
    (q !== '' && foldText(meta.title).startsWith(q) ? head : rest).push(row);
  }
  return [...head, ...rest];
}

/**
 * 🔴 **同じ題名のノートを見分ける字**(#2416 / 外部レビュー Q-092)── 直す前は種類しか添えず、題名も種類も同じ 2 件が
 *   同じ行に見え、選び間違えると違う方を指すリンクが入った(候補から入るリンクは番号で決まる)。
 * 🔑 同じ題名が 2 件以上の時だけ、入っているフォルダ(`relations` を渡した時)・更新日・「同じ題名の i/n 件目」
 *   (並びの値の順)を添える。⚠ 候補には片付けたノートも入るので、「1 件目」が `[[題名]]` の開く方とは限らない ── 開く方を
 *   字で言うのは `title-links.ts` の案内(居場所で言う。#2421)だけにする。題名が 1 件のノートは今までどおり種類だけ。
 * ⚠ 数えるのは候補になりうる物(自分を除く)。⚠ 数える題名は出す行の題名だけ(全ノートを 1 回だけ舐め、配列は作らない)。
 */
function sameTitleKinds(
  rows: EntryPickRow[],
  entryMetas: ReadonlyMap<string, EntryMeta>,
  selfLid: string | null,
  relations: readonly Relation[] | undefined,
): EntryPickRow[] {
  if (rows.length === 0) return rows;
  const wanted = new Map<string, EntryMeta[]>();
  for (const r of rows) wanted.set(r.title, []);
  for (const m of entryMetas.values()) {
    if (m.lid === selfLid) continue;
    wanted.get(m.title)?.push(m);
  }
  let parents: Map<string, string> | null = null;
  return rows.map((r) => {
    const same = wanted.get(r.title)!;
    if (same.length < 2) return r;
    if (relations !== undefined && parents === null) parents = resolveCanonicalParents(entryMetas, relations);
    const ranked = [...same].sort((a, b) => a.entryOrder - b.entryOrder || (a.lid < b.lid ? -1 : 1));
    const nth = ranked.findIndex((m) => m.lid === r.lid) + 1;
    const meta = entryMetas.get(r.lid)!;
    const parent = parents === null ? undefined : parents.get(r.lid);
    const folder = parents === null ? null : parent === undefined ? 'フォルダなし' : (entryMetas.get(parent)?.title ?? 'フォルダなし');
    const kind = [r.kind, ...(folder === null ? [] : [folder]), `${formatStoredDate(meta.updatedAt)} 更新`, `同じ題名の ${String(nth)}/${String(same.length)} 件目`].join('・');
    return { ...r, kind, sameTitle: true };
  });
}

/**
 * 一覧の下に出す 1 行(`''` なら何も出さない)。
 *
 * 🔴 **切ったことを必ず言う。** ⚠ 黙って 50 件で切ると、51 件目を探している
 *   user は「そのノートは無い」と読み、**もう一度作ってしまう**。
 */
export function entryPickNote(shown: number, total: number): string {
  if (total === 0) return 'あてはまるノートがありません(題名で探しています)';
  if (shown < total) return `${total} 件のうち ${shown} 件を出しています。題名を打つと絞れます`;
  return '';
}

/**
 * 絞り込む前の総数(`entryPickRows` と**同じ条件**で数える)。
 *
 * ⚠ 呼び手が `order.length` で数えると、**自分自身とごみ箱を含めた数**になり、
 *   「50 件のうち 50 件」と出しながら実は 49 件、という食い違いになる。
 */
export function entryPickTotal(
  entryMetas: ReadonlyMap<string, EntryMeta>,
  order: readonly string[],
  query: string,
  selfLid: string | null,
): number {
  // ⚠ 数えるだけなので見分けの字は作らない(同じ題名の並べ替えを全件ぶん回さない ── #2424 の @ の小窓が打つたびに呼ぶ)
  return matchedRows(entryMetas, order, query, selfLid).length;
}
