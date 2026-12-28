/** @vitest-environment happy-dom */
/**
 * 🔴 **編集中に一覧の行で F2 を押した時の断りの字**(#2411 / 外部レビュー Q-089)。
 *
 * 直す前は「編集を保存するか、編集をやめてからフォルダの操作をしてください」と言い、ノートの名前を変えようとした人に
 * フォルダの話をしていた(開発版の画面で 1 回)。断ること自体と「編集を保存するか、編集をやめてから」は正しいので変えない。
 * 見る物: F2 は「名前を変えてください」で断る / 対照: ほかの鍵(全部選ぶ)は今までどおり「フォルダの操作」。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { BrowseRouter } from '../../src/adapter/ui/render/browse';
import { bindActions } from '../../src/adapter/ui/actions/binder';
import { resetAppDialogForTest } from '../../src/adapter/ui/render/app-dialog';

function meta(lid: string, order: number): EntryMeta {
  return { lid, title: 't-' + lid, archetype: 'text', createdAt: null, updatedAt: null, entryOrder: order, status: null, date: null, archived: false, bodyChars: null };
}

function editingWithRow() {
  const root = document.createElement('div');
  root.setAttribute('data-pkc-slot', 'root');
  document.body.append(root);
  const d = new Dispatcher();
  const regions = buildShell(root);
  const browse = new BrowseRouter(regions.sidebar, regions.browseHost);
  d.onState((s) => browse.render(s, 'filer'));
  bindActions(root, d, { showStatus: () => undefined });
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('n1', 1), meta('n2', 2)], relations: [] });
  root.querySelector<HTMLElement>('[data-pkc-browse="filer"]')?.click();
  d.dispatch({ type: 'SELECT_ENTRY', lid: 'n1' });
  d.dispatch({ type: 'BODY_LOADED', lid: 'n1', body: '本文\n' });
  d.dispatch({ type: 'START_EDIT' });
  const row = root.querySelector<HTMLElement>('[data-pkc-browse-pane="filer"] [data-pkc-entry="n2"]');
  return { d, row };
}

const fire = (target: EventTarget, init: KeyboardEventInit) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

beforeEach(() => {
  document.body.textContent = '';
  resetAppDialogForTest();
});

describe('#2411 編集中の F2 の断り', () => {
  it('🔴 F2 は「名前を変えてください」で断る(フォルダの話をしない)', () => {
    const { d, row } = editingWithRow();
    expect(d.getState().phase, '前提: 編集中').toBe('editing');
    expect(row, '前提: 一覧の行が描かれていない').not.toBeNull();
    row!.focus();
    fire(row!, { key: 'F2', code: 'F2' });
    expect(d.getState().error).toBe('編集を保存するか、編集をやめてから名前を変えてください');
  });

  it('対照: ほかの鍵(全部選ぶ)は今までどおり「フォルダの操作をしてください」', () => {
    const { d, row } = editingWithRow();
    row!.focus();
    fire(row!, { key: 'a', code: 'KeyA', ctrlKey: true });
    expect(d.getState().error).toBe('編集を保存するか、編集をやめてからフォルダの操作をしてください');
  });
});
