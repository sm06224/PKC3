/**
 * 🔴 **同じ題名の候補に添える本文の字を、本文を読んで作る**(#2442 / 外部レビュー Q-092)── 字の決まりは
 *   `features/entry-ref/same-title-diverge.ts`。ここは「どの本文を読むか」と「読んだ物を憶える」だけ。
 *
 * 🔑 読むのは、出している同じ題名の行の**仲間全部**(比べる相手は候補に出ていない仲間のこともある)。
 *   仲間は候補と同じく自分(開いているノート)を除く ──「同じ題名の i/n 件目」と同じ数え方。
 * 🔑 読んだ本文は、更新日時と文字数が同じ間は憶えて使い回す(打つたびに読み直さない)。全部憶えていれば待たずに返す。
 *   ⚠ 同じ秒に同じ文字数で書き換わった時だけ古い字が残りうる(更新日時は秒まで)。開いているノートは比べる仲間に入らない。
 * ⚠ 仲間が多すぎる題名(`SAME_TITLE_DETAIL_MAX` 件を超える、たとえば題名なしが大量)は読まず、字も出さない(何も足さない)。
 */
import type { EntryMeta } from '@core/model/entry-meta';
import { sameTitleDivergence, type DivergeMember } from '@features/entry-ref/same-title-diverge';

/** 本文を読んで比べる仲間の上限(これを超える題名は字を出さない)。 */
export const SAME_TITLE_DETAIL_MAX = 20;
/** 憶えておく本文の件数の上限(超えたら古い物から捨てる)。 */
const CACHE_MAX = 200;

const cache = new Map<string, { readonly key: string; readonly body: string }>();

function cacheKey(m: EntryMeta): string {
  return `${m.updatedAt ?? ''}|${String(m.bodyChars ?? '')}`;
}

/** 試験用: 憶えた本文を捨てる。 */
export function clearSameTitleDetailCache(): void {
  cache.clear();
}

/**
 * 同じ題名の行(`sameTitle`)それぞれに添える字(lid → 字)。字が無い行は入らない。
 * ⚠ 全部憶えていれば `Map` をそのまま、読む物が在れば `Promise` を返す(呼び手はどちらも受ける)。
 */
export function sameTitleDetails(
  entryMetas: ReadonlyMap<string, EntryMeta>,
  rows: readonly { readonly lid: string; readonly title: string; readonly sameTitle?: boolean }[],
  selfLid: string | null,
  readBody: ((lid: string) => Promise<string | null>) | undefined,
): Map<string, string> | Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (readBody === undefined) return out;
  const titles = new Set<string>();
  for (const r of rows) if (r.sameTitle === true) titles.add(r.title);
  if (titles.size === 0) return out;
  const groups = new Map<string, EntryMeta[]>();
  for (const t of titles) groups.set(t, []);
  for (const m of entryMetas.values()) {
    if (m.lid === selfLid) continue;
    groups.get(m.title)?.push(m);
  }
  const usable = [...groups.values()].filter((g) => g.length >= 2 && g.length <= SAME_TITLE_DETAIL_MAX);
  const missing = usable.flat().filter((m) => cache.get(m.lid)?.key !== cacheKey(m));
  const build = (): Map<string, string> => {
    for (const g of usable) {
      const members: DivergeMember[] = g.map((m) => ({ lid: m.lid, entryOrder: m.entryOrder, body: cache.get(m.lid)?.body ?? null }));
      for (const [lid, text] of sameTitleDivergence(members)) out.set(lid, text);
    }
    return out;
  };
  if (missing.length === 0) return build();
  return Promise.all(
    missing.map(async (m) => {
      const body = await readBody(m.lid).catch(() => null);
      cache.delete(m.lid);
      // ⚠ 読めなかった本文は憶えない(次に打った時に読み直す。その組は今回は字を出さない)
      if (body === null) return;
      cache.set(m.lid, { key: cacheKey(m), body });
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    }),
  ).then(build);
}
