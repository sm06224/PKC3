/**
 * 🔴 **取り込む前の変更サマリ**(#2119 セクション C-1)── 人が最終の判断者として、相手(AI ピアを含む)の差分を見てから反映する。
 *
 * `planSyncImport` の計画(`SyncPlan`)と相手の情報から、件数(追加・更新・削除・競合・添付)と、影響するノートの題名
 * (上限で丸めて「他 N 件」)と、相手の呼び名を組み立てる。ここは何も書かない。
 *
 * ⚠ pure module。題名は user・相手のデータなので、制御文字を除いて 1 行に畳み、長さで切る(確認の字を崩さない)。
 */
import type { SyncPlan } from './sync-plan';
import { cleanLine, peerDisplayName, type PeerKind, type PeerPref } from './sync-peers';

/** 確認に出す題名の上限(件)。超えた分は「他 N 件」。 */
export const REVIEW_TITLE_LIMIT = 8;
/** 題名 1 件の上限(字)。 */
export const REVIEW_TITLE_CHARS = 40;
/**
 * 🔴 **ゴミ箱へ移すノートの題名の上限(件)**(#2370 / Q-074)。ほかの題名とは別に数える ── 直した物が多いと、消える物が
 * 「他 N 件」に隠れて、人は何が消えるか知らないまま「取り込む」を押していた。
 */
export const REVIEW_TRASH_LIMIT = 20;

export interface SyncReview {
  /** 相手の呼び名(`peerDisplayName`)。 */
  peer: string;
  isAi: boolean;
  added: number;
  updated: number;
  deleted: number;
  conflicts: number;
  /** 新しく入る添付(こちらに無い物)。 */
  assets: number;
  /** つながり・色ラベル・ピン留めの変更。 */
  others: number;
  /** 影響するノートの題名(上限まで)。⚠ ゴミ箱へ移す物は入れない(`trashTitles`)。 */
  titles: string[];
  /** 上限を超えて載せなかった題名の数。 */
  more: number;
  /**
   * 🔴 ゴミ箱へ移すノートの題名(上限まで。#2370)。ピン留め・色ラベルの付いた物を先に並べ、その印を題名の後に書く。
   */
  trashTitles: string[];
  /** 上限を超えて載せなかった、ゴミ箱へ移すノートの数。 */
  trashMore: number;
  /**
   * 🔴 「他 N 件」に入った物のうち、ピン留め・色ラベルの付いた数(#2404 / Q-082 の足し)。両方付いた物は両方に数える。
   * ⚠ 直す前は「他 N 件」とだけ書いたので、印の付いた物が沈んでも字に出なかった。
   */
  trashMorePinned: number;
  trashMoreLabeled: number;
  /** 反映する物が 1 つでもあるか(無ければ確認を出さない)。 */
  hasChanges: boolean;
  /** 🔴 初めて接続する相手か(これまでにこの相手から取り込んだことが無い)。確認に 1 行添える。 */
  firstContact: boolean;
}

export interface ReviewInput {
  plan: Pick<SyncPlan, 'upserts' | 'trash' | 'conflicts' | 'summary'>;
  /** こちらで生きているノートの題名(場所だけ動く・ゴミ箱へ移す物の題名)。 */
  localTitles: ReadonlyMap<string, string>;
  /** 相手の端末 id・名乗り・この端末での設定。 */
  peer: { device: string; kind?: PeerKind; label?: string; pref?: PeerPref };
  /** 新しく入る添付の数(呼び手が数える)。 */
  newAssets?: number;
  /** 初めて接続する相手か(この相手との前回の同期の記録が無い)。省略 = 偽。 */
  firstContact?: boolean;
  /** 🔴 こちらでピン留め・色ラベルが付いているノート(#2370 ── ゴミ箱へ移す物にその印を書く)。省略 = 無し。 */
  pinnedLids?: ReadonlySet<string>;
  labeledLids?: ReadonlySet<string>;
}

const cleanTitle = (t: string): string => {
  const s = cleanLine(t.length > 400 ? t.slice(0, 400) : t);
  const chars = [...s];
  const cut = chars.length > REVIEW_TITLE_CHARS ? `${chars.slice(0, REVIEW_TITLE_CHARS).join('')}…` : s;
  return cut === '' ? '(無題)' : cut;
};

export function buildSyncReview(input: ReviewInput): SyncReview {
  const { plan, localTitles, peer } = input;
  const s = plan.summary;
  const added = s.created + s.restored;
  const updated = s.updated + s.merged;
  const deleted = s.trashed;
  const conflicts = s.conflicts; // ⚠ 初回の同期の競合(`firstSync`)は `conflicts` の内数
  const assets = input.newAssets ?? 0;
  const others = s.relationsAdded + s.relationsRemoved + s.labelsChanged + s.pinsChanged;
  const seen = new Set<string>();
  const all: string[] = [];
  const push = (lid: string, title: string | undefined): void => {
    if (seen.has(lid)) return;
    seen.add(lid);
    all.push(cleanTitle(title ?? localTitles.get(lid) ?? lid));
  };
  for (const c of plan.conflicts) push(c.lid, c.title);
  for (const u of plan.upserts) push(u.lid, u.content?.title);
  const titles = all.slice(0, REVIEW_TITLE_LIMIT);
  // 🔴 ゴミ箱へ移す物は別に並べる(#2370)。印の付いた物を先に、同じなら計画の順
  // 🔴 **ピン留め → 色ラベル → 無し**(#2404 / Q-082 の足し)── 直す前は印の数だけで並べたので、ピン留めと色ラベルが同じ重さになり、
  //   色ラベルの 20 件が先に来ると、後ろのピン留めの 5 件が全部「他 5 件」に沈んだ(部品 1 回)。両方付いた物はいちばん先
  const pinned = input.pinnedLids ?? new Set<string>();
  const labeled = input.labeledLids ?? new Set<string>();
  const trashRows = plan.trash
    .filter((lid) => !seen.has(lid))
    .map((lid, i) => {
      const pin = pinned.has(lid);
      const label = labeled.has(lid);
      const marks = [pin ? 'ピン留め' : null, label ? '色ラベル' : null].filter((x): x is string => x !== null);
      const t = cleanTitle(localTitles.get(lid) ?? lid);
      return { text: marks.length === 0 ? t : `${t}(${marks.join('・')})`, weight: (pin ? 2 : 0) + (label ? 1 : 0), pin, label, i };
    })
    .sort((a, b) => b.weight - a.weight || a.i - b.i);
  const trashTitles = trashRows.slice(0, REVIEW_TRASH_LIMIT).map((x) => x.text);
  const sunk = trashRows.slice(REVIEW_TRASH_LIMIT);
  const kindIsAi = peer.pref?.kind === 'ai' || peer.kind === 'ai';
  return {
    peer: peerDisplayName(peer.device, peer.pref, { ...(peer.kind === undefined ? {} : { kind: peer.kind }), ...(peer.label === undefined ? {} : { label: peer.label }) }),
    isAi: kindIsAi,
    added,
    updated,
    deleted,
    conflicts,
    assets,
    others,
    titles,
    more: all.length - titles.length,
    trashTitles,
    trashMore: trashRows.length - trashTitles.length,
    trashMorePinned: sunk.filter((x) => x.pin).length,
    trashMoreLabeled: sunk.filter((x) => x.label).length,
    hasChanges: added + updated + deleted + conflicts + others > 0 || plan.upserts.length > 0 || plan.trash.length > 0,
    firstContact: input.firstContact === true,
  };
}

/** 件数の 1 行(確認・保留の知らせ・結果で同じ字)。 */
export function reviewCountsLine(r: SyncReview): string {
  const parts = [`追加 ${r.added}`, `更新 ${r.updated}`, `削除 ${r.deleted}`, `競合 ${r.conflicts}`, `添付 ${r.assets}`];
  if (r.others > 0) parts.push(`つながり・色ラベル・ピン留め ${r.others}`);
  return parts.join('・');
}

/**
 * 🔴 ゴミ箱へ移すノートの 1 行(無ければ `null`。#2370)。`withCount` は件数を添える(初めての端末の確認。#2395 / Q-082 ──
 *   その確認の次に件数の行が無いので、ここで「何件のうち、どれ」かを言う)。
 */
export function reviewTrashLine(r: SyncReview, withCount = false): string | null {
  if (r.trashTitles.length === 0) return null;
  const head = withCount ? `ゴミ箱へ移すノート ${String(r.trashTitles.length + r.trashMore)} 件` : 'ゴミ箱へ移すノート';
  return `${head}: ${r.trashTitles.map((t) => `「${t}」`).join('')}${r.trashMore > 0 ? ` 他 ${r.trashMore} 件${trashMoreMarks(r)}` : ''}(ゴミ箱から戻せます)`;
}

/**
 * 🔴 「他 N 件」の内訳(#2404 / Q-082 の足し)── 沈んだ物に印の付いた物がある時だけ「(うちピン留め 5 件)」と書く。
 *   両方ある時はピン留めを先に書く。印の無い物だけなら何も足さない(今までの字のまま)。
 */
function trashMoreMarks(r: SyncReview): string {
  const parts = [
    r.trashMorePinned > 0 ? `ピン留め ${String(r.trashMorePinned)} 件` : null,
    r.trashMoreLabeled > 0 ? `色ラベル ${String(r.trashMoreLabeled)} 件` : null,
  ].filter((x): x is string => x !== null);
  return parts.length === 0 ? '' : `(うち${parts.join('・')})`;
}

/** 対象ノートの 1 行(無ければ `null`)。 */
export function reviewTitlesLine(r: SyncReview): string | null {
  if (r.titles.length === 0) return null;
  return `対象: ${r.titles.map((t) => `「${t}」`).join('')}${r.more > 0 ? ` 他 ${r.more} 件` : ''}`;
}

/** 初対面の相手の 1 行(確認の文・確認待ちの知らせ)。 */
export const REVIEW_FIRST_CONTACT_LINE = '初めて接続する相手です(これまでにこの相手から取り込んだことはありません。名前が自己申告のときは、本当にその相手かを確かめてください)';

/** 取り込む前の確認の文。 */
export function reviewConfirmText(r: SyncReview, from: string): string {
  return [
    `${r.peer}から届いた変更を取り込みますか?`,
    r.firstContact ? REVIEW_FIRST_CONTACT_LINE : null,
    reviewCountsLine(r),
    reviewTrashLine(r),
    reviewTitlesLine(r),
    '相手だけが変えたノートは相手の版に置き換えます(前の本文は履歴に残ります)。両方で変えたノートは競合として両方残し、こちらのノートは上書きしません。',
    '取り込んだ後は「取り込みを取り消す」で 1 回分戻せます。やめると何も書き換えません。',
    `(${from})`,
  ]
    .filter((x): x is string => x !== null)
    .join('\n');
}

/** 自動の同期で確認待ちにしたときの知らせ。 */
export function reviewPendingText(r: SyncReview): string {
  // 🔴 件数は確認と同じ行(#2370 / Q-069 ── 削除・添付・つながりの件数も出す。削除だけが届いても「全部 0」と読めないように)
  return `${r.peer}から変更が届いています(${reviewCountsLine(r)}${r.firstContact ? '・初めて接続する相手' : ''})。「今すぐ同期」を押すと、内容を確認してから取り込みます`;
}
