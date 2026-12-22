/** @vitest-environment happy-dom */
/**
 * 🔴 Markdown の zip の往復でフォルダの入れ子と空のフォルダを残す(#2225 / #2229、user 裁定 2026-12-21
 * 「zip の中にフォルダの階層をそのまま作る」「空のフォルダも作る」)。
 *
 * 🔑 書き出した zip を**自分の reader で開き、取り込みの計画(`planMarkdownZip`)へそのまま渡して**、
 *   フォルダ・入れ子・本文のリンクが戻ることを見る(書き手と読み手を別々に検めない)。
 */
import { describe, expect, it } from 'vitest';
import {
  planMarkdownLayout,
  relativeZipPath,
  writeMarkdownZip,
} from '../../src/features/export/pkc3-markdown-zip';
import { readZipDirectory, readZipText } from '../../src/features/import/zip-reader';
import {
  isHiddenZipFile,
  isImportableZipFile,
  planMarkdownZip,
  type MarkdownZipFile,
} from '../../src/features/import/markdown-zip';
import type { ArchiveSource } from '../../src/features/export/pkc3-archive';

const NOW = '2026-12-22T00:00:00.000Z';
type E = { lid: string; title: string; archetype?: string; body?: string };
type R = [from: string, to: string, kind?: string];

const meta = (e: E) => ({ lid: e.lid, title: e.title, archetype: e.archetype ?? 'text' });
const rel = (r: readonly (string | undefined)[]) => ({ from_lid: r[0]!, to_lid: r[1]!, kind: r[2] ?? 'structural' });

function source(entries: E[], relations: R[], assets: Array<{ key: string; mime: string }> = []): ArchiveSource {
  const rows = entries.map((e, i) => ({ ...meta(e), body: e.body ?? '', entry_order: i + 1 }));
  return {
    cid: 'c1',
    title: 't',
    listEntryMetas: async () =>
      rows.map((r) => ({
        lid: r.lid,
        title: r.title,
        archetype: r.archetype,
        created_at: null,
        updated_at: null,
        entry_order: r.entry_order,
        status: null,
        date: null,
        archived: 0,
      })),
    listBodies: async () => ({ rows: rows.map((r) => ({ lid: r.lid, body: r.body })), done: true }),
    listRelations: async () =>
      relations.map((r, i) => ({ id: `r${String(i)}`, ...rel(r), created_at: null, updated_at: null })),
    listAssetMetas: async () => assets.map((a) => ({ key: a.key, mime: a.mime, size: 3, hash: null })),
    getAssetBlob: async () => new Blob(['png']),
    listRevisionLids: async () => [],
    getRevisionChain: async () => [],
  };
}

describe('planMarkdownLayout: フォルダはディレクトリ、ノートはその中', () => {
  it('入れ子をそのままパスにする。別のフォルダの同じ題名は番号が要らない', () => {
    const l = planMarkdownLayout(
      [
        meta({ lid: 'F', title: '仕事', archetype: 'folder' }),
        meta({ lid: 'G', title: '会議', archetype: 'folder' }),
        meta({ lid: 'H', title: '私用', archetype: 'folder' }),
        meta({ lid: 'a', title: 'メモ' }),
        meta({ lid: 'b', title: 'メモ' }),
        meta({ lid: 'c', title: 'メモ' }),
        meta({ lid: 'd', title: 'メモ' }),
      ],
      [['F', 'G'], ['G', 'a'], ['H', 'b'], ['H', 'c']].map(rel),
    );
    expect(l.dirs).toEqual(['仕事', '私用', '仕事/会議']);
    expect(l.fileOf.get('a')).toBe('仕事/会議/メモ.md');
    expect(l.fileOf.get('b')).toBe('私用/メモ.md');
    // 同じディレクトリの同じ題名だけ番号で分ける
    expect(l.fileOf.get('c')).toBe('私用/メモ-2.md');
    expect(l.fileOf.get('d')).toBe('メモ.md');
    expect(l.placed).toBe(4);
  });

  it('ノートの子のノートは、いちばん近い祖先のフォルダに置く', () => {
    const l = planMarkdownLayout(
      [meta({ lid: 'F', title: 'F', archetype: 'folder' }), meta({ lid: 'p', title: 'p' }), meta({ lid: 'q', title: 'q' })],
      [['F', 'p'], ['p', 'q']].map(rel),
    );
    expect(l.fileOf.get('q')).toBe('F/q.md');
  });

  it('いちばん上の assets / manifest.json と同じ名前のフォルダには番号を付ける', () => {
    const l = planMarkdownLayout(
      [meta({ lid: 'A', title: 'assets', archetype: 'folder' }), meta({ lid: 'x', title: 'manifest' })],
      [],
    );
    expect(l.dirOf.get('A')).toBe('assets-2');
    expect(l.fileOf.get('x')).toBe('manifest.md');
  });

  it('つながり以外(link)は使わない。輪になっていても止まる。親が 2 つなら最初の親', () => {
    const l = planMarkdownLayout(
      [
        meta({ lid: 'F', title: 'F', archetype: 'folder' }),
        meta({ lid: 'G', title: 'G', archetype: 'folder' }),
        meta({ lid: 'X', title: 'X', archetype: 'folder' }),
        meta({ lid: 'Y', title: 'Y', archetype: 'folder' }),
        meta({ lid: 'n', title: 'n' }),
        meta({ lid: 'm', title: 'm' }),
      ],
      [['F', 'n'], ['G', 'n'], ['X', 'Y'], ['Y', 'X'], ['F', 'm', 'link']].map(rel),
    );
    expect(l.fileOf.get('n')).toBe('F/n.md');
    expect(l.multiParent).toBe(1);
    expect(l.fileOf.get('m')).toBe('m.md');
    expect([...l.dirOf.values()].every((d) => d.split('/').length <= 2)).toBe(true);
  });

  it('相対パス', () => {
    expect(relativeZipPath('a/b/n.md', 'a/c/m.md')).toBe('../c/m.md');
    expect(relativeZipPath('a/n.md', 'assets/x.png')).toBe('../assets/x.png');
    expect(relativeZipPath('n.md', 'assets/x.png')).toBe('assets/x.png');
    expect(relativeZipPath('a/n.md', 'a/m.md')).toBe('m.md');
    expect(relativeZipPath('a/b/n.md', 'a/x/')).toBe('../x/');
  });
});

/** 書き出した zip を取り込みの計画へそのまま渡す。 */
async function roundTrip(src: ArchiveSource) {
  const out = await writeMarkdownZip(src, NOW);
  const dir = await readZipDirectory(out.blob);
  const files: MarkdownZipFile[] = [];
  const dirs: string[] = [];
  for (const e of dir) {
    if (e.isDirectory) {
      dirs.push(e.name);
      continue;
    }
    if (!isImportableZipFile(e.name, true)) continue;
    if (e.name.endsWith('.md')) files.push({ path: e.name, text: await readZipText(out.blob, e) });
    else files.push({ path: e.name, asset: { key: `k:${e.name}`, mime: 'image/png', size: 3, hash: null } });
  }
  let l = 0;
  let r = 0;
  const plan = planMarkdownZip(files, { genLid: () => `L${String(++l)}`, genRelationId: () => `R${String(++r)}` }, dirs);
  const titleOf = new Map(plan.notes.map((n) => [n.lid, n.title]));
  const edges = plan.relations.map((x) => `${titleOf.get(x.fromLid)!} > ${titleOf.get(x.toLid)!}`).sort();
  return { out, names: dir.map((e) => e.name), plan, edges };
}

describe('🔴 往復: 書き出して取り込み直すと、フォルダの入れ子が戻る', () => {
  const entries: E[] = [
    { lid: 'F', title: '仕事', archetype: 'folder' },
    { lid: 'G', title: '会議', archetype: 'folder' },
    { lid: 'Z', title: '空', archetype: 'folder' },
    { lid: 'a', title: '議事録', body: '[戻る](entry:b) ![図](asset:ast-1)\n' },
    { lid: 'b', title: '目次', body: '[議事録](entry:a) [会議](entry:G)\n' },
  ];
  const relations: R[] = [['F', 'G'], ['G', 'a'], ['F', 'b'], ['F', 'Z']];

  it('zip の中: フォルダはディレクトリ(空も)、ノートはその中、フォルダの .md は作らない', async () => {
    const { names, out } = await roundTrip(source(entries, relations, [{ key: 'ast-1', mime: 'image/png' }]));
    expect(names).toContain('仕事/');
    expect(names).toContain('仕事/会議/');
    expect(names).toContain('仕事/空/');
    expect(names).toContain('仕事/会議/議事録.md');
    expect(names).toContain('仕事/目次.md');
    expect(names).toContain('assets/ast-1.png');
    expect(names.some((n) => /(^|\/)(仕事|会議|空)\.md$/.test(n))).toBe(false);
    // 入れ子で表せたつながりは「落ちる」に数えない
    expect(out.dropped.relations).toBe(0);
  });

  it('本文のリンクは置き場所からの相対パス', async () => {
    const out = await writeMarkdownZip(source(entries, relations, [{ key: 'ast-1', mime: 'image/png' }]), NOW);
    const dir = await readZipDirectory(out.blob);
    const read = async (n: string) => readZipText(out.blob, dir.find((e) => e.name === n)!);
    const a = await read('仕事/会議/議事録.md');
    expect(a).toContain('](../%E7%9B%AE%E6%AC%A1.md)');
    expect(a).toContain('](../../assets/ast-1.png)');
    const b = await read('仕事/目次.md');
    expect(b).toContain(`](${encodeURI('会議/議事録.md')})`);
    expect(b).toContain(`](${encodeURI('会議/')})`);
  });

  it('取り込み直すと、フォルダ・入れ子・空のフォルダ・ノート同士のリンクが戻る', async () => {
    const { plan, edges } = await roundTrip(source(entries, relations, [{ key: 'ast-1', mime: 'image/png' }]));
    expect(plan.notes.filter((n) => n.archetype === 'folder').map((n) => n.title).sort()).toEqual(['仕事', '会議', '空'].sort());
    expect(edges).toEqual(['仕事 > 会議', '仕事 > 目次', '仕事 > 空', '会議 > 議事録'].sort());
    const minutes = plan.notes.find((n) => n.title === '議事録')!;
    const toc = plan.notes.find((n) => n.title === '目次')!;
    expect(minutes.body).toContain(`](entry:${toc.lid})`);
    expect(minutes.body).toContain('](asset:k:assets/ast-1.png)');
  });

  it('本文のあるフォルダは中の同じ名前の .md に出し、取り込みでフォルダ自身の本文に戻す', async () => {
    const withBody: E[] = [
      { lid: 'F', title: '仕事', archetype: 'folder', body: 'この棚の説明\n' },
      { lid: 'n', title: 'メモ', body: 'x\n' },
    ];
    const { names, out, plan } = await roundTrip(source(withBody, [['F', 'n']]));
    expect(names).toContain('仕事/仕事.md');
    expect(out.warnings).toContain('本文のあるフォルダ 1 件は、フォルダの中に同じ名前の .md として出しました');
    const folders = plan.notes.filter((n) => n.archetype === 'folder');
    expect(folders).toHaveLength(1);
    expect(folders[0]!.body).toContain('この棚の説明');
    expect(plan.notes.filter((n) => n.archetype !== 'folder').map((n) => n.title)).toEqual(['メモ']);
    expect(plan.counts.notes).toBe(1);
  });
});

describe('🔴 取り込み: ディレクトリの行から空のフォルダも作る(#2229)', () => {
  const ids = () => {
    let l = 0;
    let r = 0;
    return { genLid: () => `L${String(++l)}`, genRelationId: () => `R${String(++r)}` };
  };

  it('空のディレクトリの行(と祖先)をフォルダにする。ゴミの行は作らない', () => {
    const plan = planMarkdownZip([{ path: 'a.md', text: 'x' }], ids(), ['空/', '上/下/', '.obsidian/', '__MACOSX/']);
    const folders = plan.notes.filter((n) => n.archetype === 'folder').map((n) => n.title);
    expect([...folders].sort()).toEqual(['上', '空', '下'].sort());
    // 親が子より先
    expect(folders.indexOf('上')).toBeLessThan(folders.indexOf('下'));
    expect(plan.counts.folders).toBe(3);
  });

  it('参照された画像だけが入っていたディレクトリは、行が在っても作らない(今までどおり)', () => {
    const plan = planMarkdownZip(
      [
        { path: 'a.md', text: '![](img/p.png)' },
        { path: 'img/p.png', asset: { key: 'k', mime: 'image/png', size: 1, hash: null } },
      ],
      ids(),
      ['img/'],
    );
    expect(plan.notes.filter((n) => n.archetype === 'folder')).toEqual([]);
  });

  it('対照群: ディレクトリの行を渡さなければ空のフォルダは作らない', () => {
    const plan = planMarkdownZip([{ path: 'a.md', text: 'x' }], ids());
    expect(plan.notes.filter((n) => n.archetype === 'folder')).toEqual([]);
  });

  it('`.` で始まる名前で除いたファイルを数える(OS の付け足しは数えない)', () => {
    for (const p of ['.hidden/秘密.md', 'a/.obsidian/app.json', '.env']) expect(isHiddenZipFile(p), p).toBe(true);
    for (const p of ['a.md', '__MACOSX/a/._b.md', 'x/.DS_Store', 'x/._p.png', '.obsidian/', 'Thumbs.db']) {
      expect(isHiddenZipFile(p), p).toBe(false);
    }
  });
});
