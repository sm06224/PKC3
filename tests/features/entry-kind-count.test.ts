/**
 * 🔴 **件数を種類ごとに数える 1 か所**(#2339、外部レビュー Q-053)。
 *
 * > ミュゼの画面: ワークスペースの一覧が「ノート 8 件」、中身はノート 3 とフォルダ 5。
 * > 同じ数え方(全部の行を「ノート」と呼ぶ)が、削除の確認・初期化や作り直しの確認・書き出しや取り込みの知らせ・
 * > 同期の行・フォルダの概要にも残っていた。
 */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_KIND_TALLY,
  asKindTally,
  kindPhrase,
  kindSlot,
  kindTallyFromRow,
  kindTallySql,
  kindTotal,
  listedTotalNote,
  tallyKinds,
} from '../../src/features/entry-kind-count';
import { SMART_ARCHETYPE } from '../../src/features/smart/smart-spec';
import { folderOverview, overviewSummary } from '../../src/features/relation/folder-overview';
import { DEFAULT_ENTRY_SORT } from '../../src/features/filter/entry-sort';
import type { EntryMeta, Relation } from '../../src/core/model/entry-meta';

const a = (archetype: string): { archetype: string } => ({ archetype });

describe('tallyKinds / kindPhrase', () => {
  it('フォルダ・スマートフォルダ・添付を「ノート」に数えない。ログや表はノートに入る', () => {
    const t = tallyKinds([a('text'), a('textlog'), a('folder'), a('folder'), a(SMART_ARCHETYPE), a('attachment')]);
    expect(t).toEqual({ notes: 2, attachments: 1, folders: 2, smart: 1 });
    expect(kindTotal(t)).toBe(6);
    expect(kindPhrase(t)).toBe('ノート 2 件・添付 1 件・フォルダ 2 件・スマートフォルダ 1 件');
  });

  it('ミュゼの画面の形: ノート 3 + フォルダ 5 は「ノート 8 件」ではない', () => {
    const t = tallyKinds([...Array(3)].map(() => a('text')).concat([...Array(5)].map(() => a('folder'))));
    expect(kindPhrase(t)).toBe('ノート 3 件・フォルダ 5 件');
    expect(listedTotalNote(t)).toBe('、合わせて 8 件');
  });

  it('0 件の種類は言わない / 全部 0 なら「ノート 0 件」/ 1 種類なら合計は添えない', () => {
    expect(kindPhrase(EMPTY_KIND_TALLY)).toBe('ノート 0 件');
    expect(kindPhrase({ ...EMPTY_KIND_TALLY, folders: 2 })).toBe('フォルダ 2 件');
    expect(listedTotalNote({ ...EMPTY_KIND_TALLY, notes: 4 })).toBe('');
    expect(kindPhrase({ notes: 1, attachments: 2, folders: 0, smart: 0 }, { sep: ' / ' })).toBe('ノート 1 件 / 添付 2 件');
  });

  it('数 1 つはノートだけの数として読む(古い呼び方)', () => {
    expect(asKindTally(7)).toEqual({ notes: 7, attachments: 0, folders: 0, smart: 0 });
  });

  it('SQL の列名と読み手がそろっている(書き手 `kindTallySql` と読み手 `kindTallyFromRow`)', () => {
    const sql = kindTallySql('e.archetype');
    for (const k of ['k_notes', 'k_attachments', 'k_folders', 'k_smart']) expect(sql).toContain(`AS ${k}`);
    expect(sql).toContain(`'${SMART_ARCHETYPE}'`);
    expect(kindTallyFromRow({ k_notes: 3, k_attachments: null, k_folders: 5, k_smart: 1 })).toEqual({
      notes: 3,
      attachments: 0,
      folders: 5,
      smart: 1,
    });
    // ⚠ 判定の 1 か所と同じ分け方(SQL 側の振り分けの元)
    expect(['folder', SMART_ARCHETYPE, 'attachment', 'text'].map(kindSlot)).toEqual(['folders', 'smart', 'attachments', 'notes']);
  });
});

const meta = (lid: string, order: number, archetype = 'text'): EntryMeta => ({
  lid,
  title: lid,
  archetype,
  createdAt: null,
  updatedAt: null,
  entryOrder: order,
  status: null,
  date: null,
  archived: false,
  bodyChars: null,
});
const rel = (id: string, from: string, to: string): Relation => ({
  id,
  fromLid: from,
  toLid: to,
  kind: 'structural',
  createdAt: null,
  updatedAt: null,
});

describe('フォルダの概要(この中: …)', () => {
  it('🔴 添付を「ノート」に、スマートフォルダを「フォルダ」に混ぜない', () => {
    const metas = new Map(
      [meta('F', 1, 'folder'), meta('n', 2), meta('at', 3, 'attachment'), meta('g', 4, 'folder'), meta('s', 5, SMART_ARCHETYPE)].map(
        (m) => [m.lid, m] as const,
      ),
    );
    const rels = [rel('r1', 'F', 'n'), rel('r2', 'F', 'at'), rel('r3', 'F', 'g'), rel('r4', 'F', 's')];
    const o = folderOverview('F', metas, rels, { sort: DEFAULT_ENTRY_SORT, sortDesc: false, openedAt: new Map() });
    expect([o.notes, o.attachments, o.folders, o.smart]).toEqual([1, 1, 1, 1]);
    expect(overviewSummary(o)).toBe('この中: ノート 1 件 / 添付 1 件 / フォルダ 1 件 / スマートフォルダ 1 件');
    // 対照群: 添付もスマートフォルダも無いフォルダの字は今までどおり
    expect(overviewSummary({ notes: 2, folders: 0, attachments: 0, smart: 0 })).toBe('この中: ノート 2 件 / フォルダ 0 件');
  });
});
