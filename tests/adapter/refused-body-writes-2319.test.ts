/** @vitest-environment happy-dom */
/**
 * 🔴 #2319 ── 本文の書き換え・追記が保存側に断られた時も、どのノートの書込かを控える(`errorAbout`)。
 *   先に「ドロップした所に入れました」「本文のいちばん下に入れました」「外部の画像を手元に取り込みました」と言った側が
 *   札から取り下げる手がかり。⚠ ファイル名の書き換えは控えない(題名は書けているので「題名を…に変えました」は事実のまま)。
 */
import { describe, expect, it } from 'vitest';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { initialState, reduce } from '../../src/adapter/state/app-state';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import { connectStoreEffects } from '../../src/adapter/state/store-effects';
import { stubRevisionOps } from '../helpers/revision-stub';
import { stubStamps } from '../helpers/store-stamps';

const meta = (lid: string, archetype = 'text'): EntryMeta => ({
  lid,
  title: lid,
  archetype,
  createdAt: null,
  updatedAt: null,
  entryOrder: 1,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('本文の書込の断りは、そのノートを控える(#2319)', () => {
  it('🔴 追記の断り(APPEND_FAILED)は、そのノートをエラーの番号と対で控える', () => {
    const s0 = { ...initialState, lockGen: 3 };
    const s1 = reduce(s0, { type: 'APPEND_FAILED', lid: 'n1', gen: 3, error: '追記できませんでした' }).state;
    expect(s1.errorAbout).toEqual({ seq: s1.errorSeq, lids: ['n1'] });
  });

  it('🔴 本文の書き換えの断り(ノートが無い)は、そのノートを控える / ⚠ ファイル名の書き換えは控えない', async () => {
    const d = new Dispatcher();
    connectStoreEffects(d, {
      ...stubRevisionOps(),
      getBody: async () => null,
      deleteEntry: async () => {},
      setEntryParent: async () => {},
      renameEntry: async () => stubStamps(),
      replaceAssetRefs: () => Promise.reject(new Error('この test では使わない')),
      reorderEntry: async () => stubStamps(),
      persistEntry: async () => stubStamps(),
    } as never);
    d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [meta('n1'), meta('f1', 'attachment')], relations: [] });
    d.dispatch({ type: 'ADOPT_EXTERNAL_IMAGES', lid: 'n1', adopted: { 'https://example.com/a.png': 'asset-1' } });
    await tick(20);
    expect(d.getState().error ?? '', '前提: 断られていない').not.toBe('');
    expect(d.getState().errorAbout).toEqual({ seq: d.getState().errorSeq, lids: ['n1'] });
    const seqBefore = d.getState().errorSeq;
    d.dispatch({ type: 'SET_ATTACHMENT_NAME', lid: 'f1', name: 'あたらしい' });
    await tick(20);
    expect(d.getState().errorSeq, '前提: ファイル名の書き換えが断られていない').toBeGreaterThan(seqBefore);
    expect(d.getState().errorAbout?.seq, 'ファイル名の断りでノートを控えた(題名の「変えました」まで取り下げる)').not.toBe(d.getState().errorSeq);
  });
});
