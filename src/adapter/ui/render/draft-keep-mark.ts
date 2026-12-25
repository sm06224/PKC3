/**
 * 🔴 **「控えていません」の印**(#2301、外部レビュー Q-040 の残り + Q-041)。
 *
 * 編集中に打った字が控えられていない間だけ、「保存」のボタンの並びの端に短い印を出す。控えられるようになったら消す。
 * - 出す条件は 1 つ ──「打った字があり、控えが書けていない」(理由ごとに並べない)。決めるのは `draft-writer.ts`。
 *   理由(答えていない控え / 2 MB 超 / 書けなかった)は、印の説明の字を選ぶためだけに使う。
 * - 置き場は**「保存」のバーの側**: 全文の編集 = 編集の操作のバー(PC は題名のすぐ下、スマホ・タブレットは上部のバー)/
 *   章の欄・コード枠の欄 = 欄の下のボタンの並び / 追記欄 = 追記の操作の並び。⚠ 編集中の下の 1 行(`append-lock`)は、
 *   スマホの幅では編集中に消える(`app.css` の `data-pkc-lock-editing`)ので使わない。
 * - 印は押す物ではない(状態)。字は短く、スマホの幅ではアイコンだけ(保存のボタン・題名を押しのけない。上部のバーを 2 段にしない)。
 *   説明は `title` と読み上げの名前(`aria-label`)に置く。⚠ 注意の知らせ(メッセージの未読)は `draft-writer.ts` が 1 度出す。
 * ⚠ 編集中は描き直しが止まる(`render()` は同じノートの編集では早く返る)ので、印は state ではなく DOM へ直に書く
 *   (`selection-stats.ts` と同じ作法)。器が描き直されて印が消えても、次に打てば書き手がまた呼ぶ。
 */
import type { KeepSlot, NotKeptReason } from '../../platform/draft-writer';
import { iconSpan } from './icons';

export const DRAFT_KEEP_MARK_FIELD = 'draft-not-kept';
/** 印に見せる字(短く。スマホの幅では隠し、アイコンだけにする)。 */
export const DRAFT_KEEP_MARK_TEXT = '控えていません';

/** 理由ごとの説明(`title` / `aria-label`)。 */
export function draftKeepMarkTitle(reason: NotKeptReason): string {
  const why =
    reason === 'pending'
      ? '前の書きかけの控えに「戻す」か「消す」で答えていないためです'
      : reason === 'too-big'
        ? '本文が 2 MB を超えているためです'
        : '控えの保存先に書けなかったためです';
  return `いま打っている字は控えていません。${why}(保存すれば字は残ります)`;
}

/** 印を置く器(見つからなければ `null` ── 印は出さない)。 */
export function draftKeepMarkHost(doc: Document, slot: KeepSlot): HTMLElement | null {
  if (slot === 'append') return doc.querySelector<HTMLElement>('[data-pkc-field="append-actions"]');
  return doc.querySelector<HTMLElement>(
    '[data-pkc-bar="edit"], [data-pkc-region="section-draft-buttons"], [data-pkc-region="code-draft-buttons"]',
  );
}

/** 印を出す / 消す(同じ値なら何もしない ── 焦点・並びを動かさない)。 */
export function setDraftKeepMark(doc: Document, slot: KeepSlot, reason: NotKeptReason | null): void {
  const sel = `[data-pkc-field="${DRAFT_KEEP_MARK_FIELD}"][data-pkc-slot="${slot}"]`;
  const old = doc.querySelectorAll<HTMLElement>(sel);
  if (reason === null) {
    for (const el of old) el.remove();
    return;
  }
  const host = draftKeepMarkHost(doc, slot);
  const title = draftKeepMarkTitle(reason);
  for (const el of old) if (el.parentElement !== host) el.remove();
  let mark = host?.querySelector<HTMLElement>(`:scope > ${sel}`) ?? null;
  if (host === null) return;
  if (mark === null) {
    mark = doc.createElement('span');
    mark.setAttribute('data-pkc-field', DRAFT_KEEP_MARK_FIELD);
    mark.setAttribute('data-pkc-slot', slot);
    mark.setAttribute('role', 'status');
    const label = doc.createElement('span');
    label.setAttribute('data-pkc-field', 'label');
    label.textContent = DRAFT_KEEP_MARK_TEXT;
    mark.append(iconSpan('callout') /* 絵は注意の丸(warning-circle) */, label);
    // 追記欄は送信のボタンの前(右端の主の操作を動かさない)、他は並びの末尾
    if (slot === 'append') host.prepend(mark);
    else host.append(mark);
  }
  if (mark.getAttribute('data-pkc-reason') !== reason) {
    mark.setAttribute('data-pkc-reason', reason);
    mark.setAttribute('aria-label', title);
    mark.title = title;
  }
}
