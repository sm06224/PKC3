/**
 * 🔴 **件数を種類ごとに数える 1 か所**(#2339、外部レビュー Q-053・Q-052 と同じ型)。
 *
 * ⚠ 直す前は、ワークスペースの一覧・削除の確認・初期化や作り直しの確認・書き出しや取り込みの知らせなど
 *   10 か所以上が**全部の行の数を「ノート N 件」**と言っていた ── フォルダ 5 件とノート 3 件のワークスペースが
 *   「ノート 8 件」と出て、左の一覧の種類の札(`kindCounts`)や右のペインの件数(`collectionCountText`)と食い違った。
 * 🔑 分け方は右のペインの件数と同じ 4 つ ── フォルダ・スマートフォルダ・添付と、そのほか(ノート)。
 *   ログ・表・スタックなどノートの形の違いは「ノート」に入れる(左の札とは粒度が違うが、件数の字では
 *   「ノート以外の物を数えていない」ことが大事)。
 *
 * ⚠ `core` に置かない ── 種類の名前(`SMART_ARCHETYPE`)を features から引くため。
 */
import { SMART_ARCHETYPE } from './smart/smart-spec';

export interface KindTally {
  readonly notes: number;
  readonly attachments: number;
  readonly folders: number;
  readonly smart: number;
}

export const EMPTY_KIND_TALLY: KindTally = { notes: 0, attachments: 0, folders: 0, smart: 0 };

/** 1 件の種類がどの欄に入るか。⚠ 判定はここだけ(SQL 側は `kindTallySql` が同じ分け方を書く)。 */
export function kindSlot(archetype: string): keyof KindTally {
  if (archetype === 'folder') return 'folders';
  if (archetype === SMART_ARCHETYPE) return 'smart';
  if (archetype === 'attachment') return 'attachments';
  return 'notes';
}

export function tallyKinds(items: Iterable<{ readonly archetype: string }>): KindTally {
  const t = { notes: 0, attachments: 0, folders: 0, smart: 0 };
  for (const it of items) t[kindSlot(it.archetype)] += 1;
  return t;
}

export const kindTotal = (t: KindTally): number => t.notes + t.attachments + t.folders + t.smart;

/**
 * 「ノート 3 件・フォルダ 5 件」── **0 件の種類は言わない**(全部 0 なら「ノート 0 件」)。
 * 並びは右のペインの件数と同じ(ノート → 添付 → フォルダ → スマートフォルダ)。
 * 🔑 `attachments` の名前は呼び手が変えられる ── 添付のファイル(中身)の数と並べる所では
 *   「添付の行」と読ませたいことがある。
 */
export function kindPhrase(t: KindTally, opts: { sep?: string; attachmentLabel?: string } = {}): string {
  const sep = opts.sep ?? '・';
  const parts: string[] = [];
  if (t.notes > 0) parts.push(`ノート ${t.notes} 件`);
  if (t.attachments > 0) parts.push(`${opts.attachmentLabel ?? '添付'} ${t.attachments} 件`);
  if (t.folders > 0) parts.push(`フォルダ ${t.folders} 件`);
  if (t.smart > 0) parts.push(`スマートフォルダ ${t.smart} 件`);
  return parts.length === 0 ? 'ノート 0 件' : parts.join(sep);
}

/**
 * SQL で同じ分け方を数える列(`SUM(CASE …)`)。⚠ `kindSlot` と食い違わせない ── テストで両方を突き合わせる。
 * `col` は archetype の列(例 `e.archetype`)。
 */
export function kindTallySql(col: string): string {
  return [
    `SUM(CASE WHEN ${col} = 'folder' THEN 1 ELSE 0 END) AS k_folders`,
    `SUM(CASE WHEN ${col} = '${SMART_ARCHETYPE}' THEN 1 ELSE 0 END) AS k_smart`,
    `SUM(CASE WHEN ${col} = 'attachment' THEN 1 ELSE 0 END) AS k_attachments`,
    `SUM(CASE WHEN ${col} IN ('folder', '${SMART_ARCHETYPE}', 'attachment') THEN 0 ELSE 1 END) AS k_notes`,
  ].join(', ');
}

/** `kindTallySql` の 1 行を読む(列が無い・NULL は 0)。 */
export function kindTallyFromRow(r: Record<string, unknown>): KindTally {
  const n = (k: string): number => Number(r[k] ?? 0) || 0;
  return { notes: n('k_notes'), attachments: n('k_attachments'), folders: n('k_folders'), smart: n('k_smart') };
}

/** 数 1 つはノートだけの数として読む(呼び手が種類を持っていない古い形)。 */
export const asKindTally = (n: number | KindTally): KindTally =>
  typeof n === 'number' ? { ...EMPTY_KIND_TALLY, notes: n } : n;

/** 2 種類以上あるときだけ「、合わせて N 件」を添える(1 種類なら数は同じなので言わない)。 */
export function listedTotalNote(t: KindTally): string {
  const kinds = [t.notes, t.attachments, t.folders, t.smart].filter((n) => n > 0).length;
  return kinds >= 2 ? `、合わせて ${kindTotal(t)} 件` : '';
}
