/** @vitest-environment happy-dom */
/**
 * 🔴 **同じ題名のノートの片方をゴミ箱へ移した時の知らせ**(#2413 / 外部レビュー Q-091)。
 *
 * 直す前は、題名だけで指している `[[題名]]` のリンクも「戻すまで開けません」と数えたが、リンクは残った方の同じ題名の
 * ノートを開いた(開発版の画面 1 回)。見る物: 題名だけで指していて同じ題名のノートが残る参照元は別の 1 文で言う /
 * 対照: 番号で指すリンクは今までどおり「開けません」、残るノートが無ければ今までどおり。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { stubStamps } from '../helpers/store-stamps';
import type { EntryMeta, Relation } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects, type StorePort } from '../../src/adapter/state/store-effects';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { InspectorRenderer } from '../../src/adapter/ui/render/inspector';
import { FilerRenderer } from '../../src/adapter/ui/render/filer';
import { DetailRenderer } from '../../src/adapter/ui/render/detail';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { clearTrashOffer } from '../../src/adapter/ui/render/trash-undo';
import { stubRevisionOps } from '../helpers/revision-stub';

const meta = (lid: string, over: Partial<EntryMeta> = {}): EntryMeta => ({
  lid,
  title: 't-' + lid,
  archetype: 'text',
  createdAt: null,
  updatedAt: null,
  entryOrder: Number(lid.slice(1)) || 1,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
  ...over,
});

beforeEach(() => {
  document.body.textContent = '';
  clearTrashOffer();
});

function boot(metas: EntryMeta[], relations: Relation[] = [], port: Partial<StorePort> = {}) {
  const root = document.createElement('div');
  document.body.append(root);
  const d = new Dispatcher();
  const regions = buildShell(root);
  const detail = new DetailRenderer(regions.detail);
  const inspector = new InspectorRenderer(regions.inspector);
  const filerHost = document.createElement('div');
  root.append(filerHost);
  const filer = new FilerRenderer(filerHost);
  d.onState((s) => {
    detail.render(s);
    inspector.render(s);
    filer.render(s);
  });
  bindActions(root, d, { showStatus: () => {} });
  connectStoreEffects(d, {
    ...stubRevisionOps(),
    getBody: async () => null,
    renameEntry: async () => stubStamps(),
    replaceAssetRefs: () => Promise.reject(new Error('使わない')),
    reorderEntry: async () => stubStamps(),
    persistEntry: async () => stubStamps(),
    deleteEntry: async () => {},
    findBacklinks: () => new Promise(() => {}),
    setEntryParent: async () => {},
    ...port,
  });
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas, relations });
  return { root, d, regions };
}

function trashA(t: ReturnType<typeof boot>): string {
  const btn = document.createElement('button');
  btn.setAttribute('data-pkc-action', 'delete-entry');
  btn.setAttribute('data-pkc-entry', 'a');
  t.root.append(btn);
  btn.click();
  expect(t.d.getState().entryMetas.has('a'), '前提: 移せていない').toBe(false);
  return t.d.getState().notice ?? '';
}

describe('#2413 同じ題名のノートが残る時のゴミ箱の知らせ', () => {
  it('🔴 題名だけで指しているリンクは「同じ題名のほかのノートを開きます」と言い、「開けません」に数えない', () => {
    const t = boot([meta('a', { title: '双子' }), meta('b', { title: '双子' }), meta('c'), meta('d')]);
    t.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    // c は [[双子]] だけ、d は番号(entry:a)で指す
    t.d.dispatch({ type: 'BACKLINKS_LOADED', lid: 'a', lids: ['c', 'd'], truncated: false, titleOnly: ['c'] });
    const notice = trashA(t);
    expect(notice).toContain('1 件のノートの「[[双子]]」は、同じ題名のほかのノートを開きます');
    expect(notice, '番号で指すリンクは開けなくなる(今までどおり)').toContain('1 件のノートからのリンクは、戻すまで開けません');
  });

  it('🔴 全部が題名だけで指しているなら「開けません」は言わない', () => {
    const t = boot([meta('a', { title: '双子' }), meta('b', { title: '双子' }), meta('c')]);
    t.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    t.d.dispatch({ type: 'BACKLINKS_LOADED', lid: 'a', lids: ['c'], truncated: false, titleOnly: ['c'] });
    const notice = trashA(t);
    expect(notice).toContain('1 件のノートの「[[双子]]」は、同じ題名のほかのノートを開きます');
    expect(notice).not.toContain('戻すまで開けません');
  });

  it('対照: 同じ題名のノートが残らない(titleOnly が無い)なら今までどおり「開けません」', () => {
    const t = boot([meta('a', { title: '一人' }), meta('c')]);
    t.d.dispatch({ type: 'SELECT_ENTRY', lid: 'a' });
    t.d.dispatch({ type: 'BACKLINKS_LOADED', lid: 'a', lids: ['c'], truncated: false });
    const notice = trashA(t);
    expect(notice).toContain('1 件のノートからのリンクは、戻すまで開けません');
    expect(notice).not.toContain('同じ題名のほかのノート');
  });
});
