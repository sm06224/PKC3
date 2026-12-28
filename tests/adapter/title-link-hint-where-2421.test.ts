/** @vitest-environment happy-dom */
/**
 * 🔴 **同じ題名のリンクの案内は、開くノートの居場所で言う**(#2421 / 外部レビュー Q-093)。
 *
 * #2417 の案内「押すと一覧でいちばん上のノートを開きます」は、一覧を「更新が新しい順」にした時や、2 件が別のフォルダに
 * 居る時に事実と違った(開く方は並びの値で決まり、画面の並びを見ない)。見る物:
 * - 読む面の案内が、開く方(並びの値が小さい方)のフォルダと更新日を言う。順番の言葉(「いちばん上」)を使わない
 * - 開く方が別のフォルダに居ても、そのフォルダを言う / フォルダへ移しただけ(`entryMetas` は同じ)でも当て直す
 * - 対照: 並び順の設定を変えても、案内が言うノートと押して開くノート(`titleNoteIndex`)は同じ
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta, Relation } from '../../src/core/model/entry-meta';
import { initialState, reduce, type AppState } from '../../src/adapter/state/app-state';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { titleLinkTargetWhere } from '../../src/adapter/ui/render/title-links';
import { titleNoteIndex } from '../../src/features/schedule/today-note';

function meta(lid: string, title: string, entryOrder: number, over: Partial<EntryMeta> = {}): EntryMeta {
  return {
    lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder,
    status: null, date: null, archived: false, bodyChars: null, ...over,
  };
}
const folder = (lid: string, title: string, entryOrder: number): EntryMeta => meta(lid, title, entryOrder, { archetype: 'folder' });
const inFolder = (from: string, to: string): Relation =>
  ({ id: `r-${from}-${to}`, fromLid: from, toLid: to, kind: 'structural', createdAt: null, updatedAt: null });
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function boot(metas: EntryMeta[], relations: Relation[]): AppState {
  let s = reduce(initialState, { type: 'SYS_BOOTED', cid: 'c1', metas, relations }).state;
  s = reduce(s, { type: 'SELECT_ENTRY', lid: 'k' }).state;
  s = reduce(s, { type: 'BODY_LOADED', lid: 'k', body: '[[議事録]]\n' }).state;
  return s;
}

async function hintOf(s: AppState, detail: DetailRenderer, root: HTMLElement): Promise<string> {
  detail.render(s);
  await settle();
  const link = root.querySelector<HTMLElement>('[data-pkc-field="detail-body"] .pkc-title-link[data-pkc-title="議事録"]');
  expect(link, '[[議事録]] のリンクが描かれていない(空振り)').not.toBeNull();
  return link!.getAttribute('title') ?? '';
}

describe('#2421 同じ題名のリンクの案内は、開くノートの居場所で言う', () => {
  // x = 並びの値が小さい(開く方)・「週次」フォルダの中。y = 値が大きい・フォルダなし・更新が新しい
  const metas = [
    meta('k', '索引', 5),
    folder('f', '週次', 1),
    meta('x', '議事録', 2, { updatedAt: '2026-12-01T09:00:00.000Z' }),
    meta('y', '議事録', 3, { updatedAt: '2026-12-28T09:00:00.000Z' }),
  ];

  it('🔴 案内は開く方のフォルダと更新日を言い、「いちばん上」とは言わない', async () => {
    const root = document.createElement('div');
    const detail = new DetailRenderer(buildShell(root).detail);
    const hint = await hintOf(boot(metas, [inFolder('f', 'x')]), detail, root);
    expect(hint).toBe(`同じ題名のノートがほかに 1 件あります(押すと${titleLinkTargetWhere('週次', '2026-12-01T09:00:00.000Z')}ノートを開きます)`);
    expect(hint).toContain('「週次」フォルダの');
    expect(hint, '順番の言葉は、並び順やフォルダで事実と違う').not.toContain('いちばん上');
  });

  it('🔴 フォルダへ移しただけ(ノートの一覧は同じ)でも、案内のフォルダが当て直される', async () => {
    const root = document.createElement('div');
    const detail = new DetailRenderer(buildShell(root).detail);
    const s1 = boot(metas, []);
    expect(await hintOf(s1, detail, root)).toContain('フォルダに入っていない');
    const s2: AppState = { ...s1, relations: [inFolder('f', 'x')] };
    expect(s2.entryMetas, '前提: ノートの一覧は同じ物').toBe(s1.entryMetas);
    expect(await hintOf(s2, detail, root)).toContain('「週次」フォルダの');
  });

  it('対照: 案内が言うノートは、押して開くノート(並び順の設定に依らない)', () => {
    const opens = titleNoteIndex(metas).get('議事録');
    expect(opens?.lid, '開くのは並びの値が小さい x').toBe('x');
    expect(titleLinkTargetWhere(null, opens?.updatedAt)).toBe('フォルダに入っていない、2026/12/01 更新の');
  });
});
