/**
 * 🔴 **本文の `[[題名]]` に、「ノートがある / まだ無い」の印を当てる**(#1174 段②)。
 *
 * ## 何をするか
 * `[[題名]]`(markdown が `.pkc-title-link` に焼いた押せる字)のうち、**その題名のノートが無い**ものへ
 * `data-pkc-link-missing` と `title`(押す前の案内)を付ける。ある物は実線の下線のまま、
 * 無い物は薄い字 + 点線(既存の「リンク先が無い」と同じ見え方 ── 同じ意味に同じ見た目)。
 * 押すと、ある物は開き、無い物は画面の下に「○○のノートを作る」が出る(`binder.ts` の `open-title-note`)。
 *
 * ## 🔑 なぜ描画後の DOM 走査か
 * markdown はワーカーで描かれ、`entryMetas` を持っていない(`link-missing.ts` と同じ事情)。
 * 冪等 ── 描画のたびに / `entryMetas` が変わったときに、描き直さずにこれだけを当て直す。
 * 題名の集合は 1 回だけ作る(リンクごとに全ノートを舐めない)。
 *
 * ## 判定は 1 本
 * 「題名で探す」は `findTodayNote`(`schedule/today-note.ts`。片付けたノートを拾わない・同名は一覧で上のほう)と
 * **同じ規則**でなければならない ── 印が「ある」と言うのに押すと「無い」になるのを防ぐため、
 * 規則の本体(`preferTitleNote`)を共有する `titleNoteIndex` を引く。
 *
 * ⚠ 当てるのは中央の読む面だけ(書き出した HTML・別窓には `entryMetas` が無く、1 バイトも変えない)。
 * ⚠ `title` は user が付けたものを潰さない(空のときだけ書き、消すのも自分の字のときだけ)。
 */
import type { EntryMeta } from '@core/model/entry-meta';
import { titleNoteStats } from '@features/schedule/today-note';
import { formatStoredDate } from '@features/datetime/stored-date';
import { getTipTitle, setTipTitle } from './tooltip';

export const TITLE_LINK_MISSING_HINT = 'まだ無いノートです(押すと作る案内が出ます)';
const ATTR = 'data-pkc-link-missing';
/**
 * 🔴 **同じ題名のノートがほかにも在る `[[題名]]` の印**(#2417 / 外部レビュー Q-090 の残り)── 改名・フォルダへの移動・
 *   並べ替え・ゴミ箱のどれで開く先が入れ替わっても、字も見た目も同じなので気づけなかった。印は 1 か所(ここ)で付ける。
 * 🔑 開く先は変えない(並びの値 = 自分で並べた順で先の 1 件)。印は小さな「(+N)」(`app.css`)と、押す前の案内(`title`)。
 * 🔴 案内は**開くノートの居場所**(フォルダ・更新日)で言う(#2421 / 外部レビュー Q-093)── 「一覧でいちばん上」は、一覧を
 *   「更新が新しい順」などにした時や、2 件が別のフォルダに居る時に事実と違った(開く方は画面の並びを見ない)。
 */
const SHARED_ATTR = 'data-pkc-link-others';
/**
 * @param where 開くノートの居場所の字(`titleLinkTargetWhere`)。
 */
export function titleLinkSharedHint(others: number, where?: string): string {
  // ⚠ 居場所を引けない呼び手は、どちらを開くかを言わない(並びの言葉は、フォルダが違う 2 件で事実と食い違う ── #2421)
  const opens = where === undefined ? 'そのうちの 1 件を開きます' : `${where}ノートを開きます`;
  return `同じ題名のノートがほかに ${String(others)} 件あります(押すと${opens})`;
}
/** 開くノートの居場所の字 ──「「週次」フォルダの、2026/12/28 更新の」/「フォルダに入っていない、2026/12/28 更新の」。 */
export function titleLinkTargetWhere(folderTitle: string | null, updatedAt: string | null | undefined): string {
  const date = `${formatStoredDate(updatedAt)} 更新の`;
  return folderTitle === null ? `フォルダに入っていない、${date}` : `「${folderTitle}」フォルダの、${date}`;
}
const isSharedHint = (t: string): boolean => /^同じ題名のノートがほかに \d+ 件あります/.test(t);


/**
 * @param whereOf 開くノート → その居場所の字(`titleLinkTargetWhere`)。同じ題名がほかに在るリンクにだけ引く。
 */
export function applyTitleLinks(
  host: ParentNode,
  metas: Iterable<EntryMeta>,
  whereOf?: (note: EntryMeta) => string,
): void {
  const links = host.querySelectorAll<HTMLElement>('.pkc-title-link[data-pkc-title]');
  if (links.length === 0) return;
  // 🔑 「ある」の規則は `findTodayNote`(押したときに開くノートを選ぶ関数)と同じ 1 本 ── `titleNoteStats`(`titleNoteIndex` と同じ規則)
  const titles = titleNoteStats(metas);
  for (const el of links) {
    const stat = titles.get(el.getAttribute('data-pkc-title') ?? '');
    const missing = stat === undefined;
    const others = stat === undefined ? 0 : stat.count - 1;
    if (stat !== undefined && others > 0) {
      const v = String(others);
      if (el.getAttribute(SHARED_ATTR) !== v) el.setAttribute(SHARED_ATTR, v);
      const cur = getTipTitle(el);
      if (cur.trim() === '' || isSharedHint(cur)) {
        const hint = titleLinkSharedHint(others, whereOf?.(stat.note));
        if (cur !== hint) setTipTitle(el, hint);
      }
    } else if (el.hasAttribute(SHARED_ATTR)) {
      el.removeAttribute(SHARED_ATTR);
      if (isSharedHint(getTipTitle(el))) setTipTitle(el, null);
    }
    if (missing) {
      if (!el.hasAttribute(ATTR)) el.setAttribute(ATTR, '');
      const cur = getTipTitle(el);
      if (cur.trim() === '') setTipTitle(el, TITLE_LINK_MISSING_HINT);
    } else if (el.hasAttribute(ATTR)) {
      el.removeAttribute(ATTR);
      if (getTipTitle(el) === TITLE_LINK_MISSING_HINT) setTipTitle(el, null);
    }
  }
}
