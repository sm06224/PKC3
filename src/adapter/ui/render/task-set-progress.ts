/**
 * 🔴 **閲覧画面のタスクセットの進捗**(#2153 段 3)── `**タスクセット: <名前>**` の太字の段落の右に `2 / 5` を添える。
 *
 * - 数え方は `taskSetProgress`(骨組みの 1 本 `outlineTasks` の太字の区切り)── 引き継ぎと同じ読み方
 * - 全部済めば `5 / 5 完了`(`data-pkc-task-set-done`)。色に頼らず字でも言う(`title` / `aria-label`)
 * - 描画のたびに呼ぶ(冪等)── チェックを切り替えると本文が書き換わり、描き直しのたびに数え直す
 * ⚠ 字は `textContent` だけ。付箋・埋め込み(別のノートの塊)の中の段落には付けない。印刷では控えめに出す(CSS)。
 */
import { taskSetProgress, taskSetProgressText } from '@features/schedule/task-set';
import { lidOfNode } from '@adapter/ui/actions/lid-of-node';

export const TASK_SET_PROGRESS_ATTR = 'data-pkc-task-set-progress';

export function syncTaskSetProgress(host: HTMLElement, body: string, lid: string): void {
  const doc = host.ownerDocument;
  const keep = new Set<Element>();
  for (const p of taskSetProgress(body)) {
    const para = Array.from(host.querySelectorAll<HTMLElement>(`[data-pkc-source-line="${String(p.line)}"]`)).find(
      (e) => e.tagName === 'P' && e.closest('[data-pkc-field="place-body"]') === null && lidOfNode(e, lid) === lid,
    );
    if (para === undefined) continue;
    const text = taskSetProgressText(p);
    const done = p.done >= p.total;
    const label = `タスクセット「${p.name}」: 完了 ${String(p.done)} / 合計 ${String(p.total)}${done ? '(すべて完了)' : ''}`;
    const key = `${String(p.line)}|${text}|${label}`;
    let chip = Array.from(para.children).find((c) => c.getAttribute(TASK_SET_PROGRESS_ATTR) === key);
    if (chip === undefined) {
      for (const old of Array.from(para.children)) if (old.hasAttribute(TASK_SET_PROGRESS_ATTR)) old.remove();
      const c = doc.createElement('span');
      c.setAttribute(TASK_SET_PROGRESS_ATTR, key);
      c.setAttribute('data-pkc-field', 'task-set-progress');
      if (done) c.setAttribute('data-pkc-task-set-done', '');
      c.setAttribute('aria-label', label);
      c.title = label;
      c.textContent = text;
      para.append(c);
      chip = c;
    }
    keep.add(chip);
  }
  for (const old of Array.from(host.querySelectorAll(`[${TASK_SET_PROGRESS_ATTR}]`))) if (!keep.has(old)) old.remove();
}
