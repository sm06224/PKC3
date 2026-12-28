/** @vitest-environment happy-dom */
/**
 * 🔴 **一覧で題名を変えたら、開いているノートの見出しも新しい題名になる**(#2401)。
 *
 * 開発版の画面(ミュゼ、1 回): 一覧で題名を変えても、中央の見出し(`h1`)は古い題名のままだった。
 * 原因: 読む面の描き直しの指紋(選んだノート・本文・段階・版の枠)に題名が無く、題名だけが変わった回は早期 return した
 *   (detail.ts の注記「title 次元は含めていない」)。
 * 見る物: 改名の後に見出しが変わる / 本文の器は作り直さない(読んでいる位置・節点を壊さない)/ 編集中の題名の欄は触らない。
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { initialState, reduce, type AppState } from '../../src/adapter/state/app-state';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';

function meta(lid: string, title: string): EntryMeta {
  return { lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: 1, status: null, date: null, archived: false, bodyChars: null };
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function opened(): AppState {
  let s = reduce(initialState, { type: 'SYS_BOOTED', cid: 'c1', metas: [meta('a', '買い物'), meta('b', '献立')], relations: [] }).state;
  s = reduce(s, { type: 'SELECT_ENTRY', lid: 'a' }).state;
  return reduce(s, { type: 'BODY_LOADED', lid: 'a', body: '牛乳\n\n卵\n' }).state;
}

describe('#2401 一覧で改名した後の見出し', () => {
  it('🔴 読む面: 見出しが新しい題名になり、本文の器は作り直さない', async () => {
    const root = document.createElement('div');
    const detail = new DetailRenderer(buildShell(root).detail);
    const s1 = opened();
    detail.render(s1);
    await settle();
    const h1 = (): string | null => root.querySelector('[data-pkc-field="detail-title"]')?.textContent ?? null;
    expect(h1()).toBe('買い物');
    const bodyBefore = root.querySelector('[data-pkc-field="detail-body"]');
    expect(bodyBefore, '前提: 本文の器が無い').not.toBeNull();
    const s2 = reduce(s1, { type: 'RENAME_ENTRY_TITLE', lid: 'a', title: '週末の買い物' }).state;
    expect(s2.entryMetas.get('a')?.title, '前提: 改名が state に入っていない').toBe('週末の買い物');
    detail.render(s2);
    await settle();
    expect(h1(), '一覧で改名しても見出しが古い題名のまま').toBe('週末の買い物');
    expect(root.querySelector('[data-pkc-field="detail-body"]'), '題名だけの変化で本文の器を作り直した').toBe(bodyBefore);
  });

  it('対照: 別のノートの改名では見出しは変わらない', async () => {
    const root = document.createElement('div');
    const detail = new DetailRenderer(buildShell(root).detail);
    const s1 = opened();
    detail.render(s1);
    await settle();
    detail.render(reduce(s1, { type: 'RENAME_ENTRY_TITLE', lid: 'b', title: '来週の献立' }).state);
    await settle();
    expect(root.querySelector('[data-pkc-field="detail-title"]')?.textContent).toBe('買い物');
  });
});
