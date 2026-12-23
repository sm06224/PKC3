/**
 * フォルダごと固めた Markdown の zip の読み方(user 指示 2026-12-17「pkc3 ではない zip でも階層を維持して取り込みたい」)。
 * ⚠ 純関数の検査 ── zip の読み書きは `tests/adapter/import-pkc2.test.ts` の「フォルダごとの Markdown の zip」。
 */
import { describe, expect, it } from 'vitest';
import {
  countDotNamedFiles,
  headingFragmentOf,
  isJunkZipPath,
  isOsJunkZipPath,
  looksLikeMarkdownZip,
  planMarkdownZip,
  resolveZipRef,
  type MarkdownZipFile,
} from '../../src/features/import/markdown-zip';
import { readAttachmentMeta } from '../../src/features/flavor/attachment-flavor';

const ids = () => {
  let l = 0;
  let r = 0;
  return { genLid: () => `L${String(++l)}`, genRelationId: () => `R${String(++r)}` };
};
const asset = (key: string, mime = 'image/png') => ({ key, mime, size: 10, hash: null });

describe('markdown-zip: パスとゴミ', () => {
  it('OS が足す物と . で始まる物は無視する', () => {
    for (const p of ['__MACOSX/a.md', 'x/.DS_Store', '.obsidian/app.json', 'a/.git/HEAD', 'x/Thumbs.db', 'Desktop.ini']) {
      expect(isJunkZipPath(p), p).toBe(true);
    }
    for (const p of ['a.md', 'x/y/b.txt', 'images/p.png']) expect(isJunkZipPath(p), p).toBe(false);
  });

  it('.md / .txt が 1 つ以上ある zip だけを Markdown の zip とみなす(画像だけ・ゴミの md だけは違う)', () => {
    expect(looksLikeMarkdownZip(['X/', 'X/a.md'])).toBe(true);
    expect(looksLikeMarkdownZip(['memo.TXT'])).toBe(true);
    expect(looksLikeMarkdownZip(['a.png', 'b.pdf'])).toBe(false);
    expect(looksLikeMarkdownZip(['__MACOSX/X/._a.md'])).toBe(false);
  });

  it('相対参照を zip の中のパスへ解く(外の物・zip の外へ出る物は解かない)', () => {
    expect(resolveZipRef('X/notes/a.md', 'b.md')).toBe('X/notes/b.md');
    expect(resolveZipRef('X/notes/a.md', './img/p%20q.png?raw=1#top')).toBe('X/notes/img/p q.png');
    expect(resolveZipRef('X/notes/a.md', '../c.md')).toBe('X/c.md');
    expect(resolveZipRef('a.md', '../c.md')).toBeNull();
    for (const d of ['https://example.com/a.md', 'asset:ast-1', 'entry:L1', '#見出し', '/abs.md', '//host/x', 'mailto:x@y', 'C:\\a.md']) {
      expect(resolveZipRef('X/a.md', d), d).toBeNull();
    }
  });
});

describe('markdown-zip: 階層・リンク・添付', () => {
  const files: MarkdownZipFile[] = [
    { path: 'X/README.md', text: '# はじめに\n[次](notes/b.md) と ![図](img/p.png) と [外](https://e.com/a.md)\n' },
    { path: 'X/notes/b.md', text: '---\ntitle: B の題\n---\n[戻る](../README.md)\n' },
    { path: 'X/img/p.png', asset: asset('ast-p') },
    { path: 'X/docs/spec.pdf', asset: asset('ast-pdf', 'application/pdf') },
  ];

  it('フォルダは同じ名前・同じ入れ子で作る(親が子より先)。参照された画像だけのフォルダは作らない', () => {
    const plan = planMarkdownZip(files, ids());
    const folders = plan.notes.filter((n) => n.archetype === 'folder').map((n) => n.title);
    expect(folders).toEqual(['X', 'docs', 'notes']);
    expect(folders).not.toContain('img');
    expect(plan.counts).toEqual({ folders: 3, notes: 2, attachments: 1, linkedFiles: 1 });
    const lidOf = (title: string) => plan.notes.find((n) => n.title === title)!.lid;
    const parentOf = (lid: string) => plan.relations.find((r) => r.toLid === lid)?.fromLid;
    expect(parentOf(lidOf('X'))).toBeUndefined(); // 根(取り込み側が開いているフォルダへ入れる)
    expect(parentOf(lidOf('notes'))).toBe(lidOf('X'));
    expect(parentOf(lidOf('docs'))).toBe(lidOf('X'));
    expect(parentOf(lidOf('はじめに'))).toBe(lidOf('X'));
    expect(parentOf(lidOf('B の題'))).toBe(lidOf('notes'));
    expect(parentOf(lidOf('spec.pdf'))).toBe(lidOf('docs'));
    expect(plan.relations.every((r) => r.kind === 'structural')).toBe(true);
  });

  it('ノート同士の相対リンクは entry:、参照された画像は asset: へ付け替える(外の URL は触らない)', () => {
    const plan = planMarkdownZip(files, ids());
    const readme = plan.notes.find((n) => n.title === 'はじめに')!;
    const b = plan.notes.find((n) => n.title === 'B の題')!;
    expect(readme.body).toBe(`# はじめに\n[次](entry:${b.lid}) と ![図](asset:ast-p) と [外](https://e.com/a.md)\n`);
    expect(b.body).toContain(`[戻る](entry:${readme.lid})`);
  });

  it('どこからも参照されないファイルは、置かれていたフォルダの添付のノートにする(黙って捨てない)', () => {
    const plan = planMarkdownZip(files, ids());
    const pdf = plan.notes.find((n) => n.archetype === 'attachment')!;
    expect(readAttachmentMeta(pdf.body)).toMatchObject({ name: 'spec.pdf', mime: 'application/pdf', assetKey: 'ast-pdf' });
  });

  it('大小だけ違う参照(Image.PNG → image.png)も拾う', () => {
    const plan = planMarkdownZip(
      [
        { path: 'a.md', text: '![](Image.PNG)\n' },
        { path: 'image.png', asset: asset('ast-i') },
      ],
      ids(),
    );
    expect(plan.notes.find((n) => n.archetype === 'text')!.body).toBe('![](asset:ast-i)\n');
    expect(plan.counts.attachments).toBe(0);
  });

  it('対照群: 直下に置いたファイルはフォルダを作らない', () => {
    const plan = planMarkdownZip([{ path: 'a.md', text: 'x' }, { path: 'b.txt', text: 'y' }], ids());
    expect(plan.counts).toEqual({ folders: 0, notes: 2, attachments: 0, linkedFiles: 0 });
    expect(plan.relations).toEqual([]);
  });

  it('PKC3 の Markdown の zip の添付(.md + assets/<旧key>)は、添付のノートへ戻す', () => {
    const plan = planMarkdownZip(
      [
        {
          path: 'report.md',
          text: '---\ntitle: 報告書\narchetype: attachment\nattachment.name: report.pdf\nattachment.asset_key: ast-old\n---\n',
        },
        { path: 'note.md', text: '![](assets/ast-img.png)\n' },
        { path: 'assets/ast-old.pdf', asset: asset('ast-new', 'application/pdf') },
        { path: 'assets/ast-img.png', asset: asset('ast-img2') },
      ],
      ids(),
    );
    const att = plan.notes.find((n) => n.archetype === 'attachment')!;
    expect(att.title).toBe('報告書');
    expect(readAttachmentMeta(att.body)).toMatchObject({ name: 'report.pdf', assetKey: 'ast-new' });
    expect(plan.notes.find((n) => n.archetype === 'text')!.body).toBe('![](asset:ast-img2)\n');
    // 本体を 2 回(添付のノート + 参照されないファイル)作らない。assets/ フォルダも作らない
    expect(plan.notes.filter((n) => n.archetype === 'attachment')).toHaveLength(1);
    expect(plan.counts).toEqual({ folders: 0, notes: 1, attachments: 1, linkedFiles: 1 });
  });
});

/** 🔴 空のフォルダと「.」で始まる名前(#2229 / Q-006、user 裁定 2026-12-21)。 */
describe('markdown-zip: 空のフォルダと「.」で始まる名前(#2229)', () => {
  const files: MarkdownZipFile[] = [
    { path: 'X/a.md', text: '![図](img/p.png)\n' },
    { path: 'X/img/p.png', asset: asset('ast-p') },
  ];

  it('🔴 中に何も無いフォルダの行はフォルダにする(入れ子も)。中にファイルがある行は今までどおり', () => {
    const plan = planMarkdownZip(files, ids(), ['X/', 'X/空/', 'X/空/その下/', 'X/img/', '.hidden/', '__MACOSX/X/']);
    const folders = plan.notes.filter((n) => n.archetype === 'folder');
    expect(folders.map((n) => n.title).sort()).toEqual(['X', 'その下', '空'].sort());
    expect(plan.counts.folders).toBe(3);
    const lidOf = (t: string) => folders.find((n) => n.title === t)!.lid;
    const parentOf = (t: string) => plan.relations.find((r) => r.toLid === lidOf(t))?.fromLid;
    expect(parentOf('空')).toBe(lidOf('X'));
    expect(parentOf('その下')).toBe(lidOf('空'));
  });

  it('対照群: フォルダの行を渡さなければ、これまでどおり空のフォルダは作らない', () => {
    const plan = planMarkdownZip(files, ids());
    expect(plan.notes.filter((n) => n.archetype === 'folder').map((n) => n.title)).toEqual(['X']);
  });

  it('OS のゴミは数えず、それ以外の「.」で始まる名前のファイルだけを数える', () => {
    for (const p of ['__MACOSX/a/._b.md', 'x/.DS_Store', 'x/._a.md', 'Thumbs.db', 'x/desktop.ini']) {
      expect(isOsJunkZipPath(p), p).toBe(true);
    }
    for (const p of ['.hidden/秘密.md', '.obsidian/app.json', 'a.md']) expect(isOsJunkZipPath(p), p).toBe(false);
    expect(
      countDotNamedFiles([
        { name: '.hidden/', isDirectory: true },
        { name: '.hidden/秘密.md', isDirectory: false },
        { name: '.obsidian/app.json', isDirectory: false },
        { name: 'x/.DS_Store', isDirectory: false },
        { name: '__MACOSX/x/._a.md', isDirectory: false },
        { name: 'a.md', isDirectory: false },
      ]),
    ).toBe(2);
  });
});

/** 🔴 前書きの日付を引き継ぐ(#2226 / Q-002)。 */
describe('markdown-zip: 前書きの created_at / updated_at(#2226)', () => {
  const NOW = Date.parse('2026-12-22T00:00:00Z');

  it('🔴 PKC3 の書き出しの形(DB の形)も ISO 8601 も、取り込んだノートの日付になる', () => {
    const plan = planMarkdownZip(
      [
        { path: 'a.md', text: '---\ntitle: A\ncreated_at: 2020-01-02 03:04:05\nupdated_at: 2021-06-07 08:09:10\n---\n本文\n' },
        { path: 'b.md', text: '---\ntitle: B\ncreated_at: "2020-01-02T03:04:05.000Z"\nupdated_at: "2020-01-02T03:04:05.000Z"\n---\n本文\n' },
      ],
      ids(),
      [],
      NOW,
    );
    const byTitle = new Map(plan.notes.map((n) => [n.title, n]));
    expect(byTitle.get('A')?.createdAt).toBe('2020-01-02 03:04:05');
    expect(byTitle.get('A')?.updatedAt).toBe('2021-06-07 08:09:10');
    expect(byTitle.get('B')?.createdAt).toBe('2020-01-02 03:04:05');
    expect(byTitle.get('B')?.updatedAt).toBe('2020-01-02 03:04:05');
  });

  it('前書きが無い・読めない・未来の日付は null(取り込んだ時刻になる)', () => {
    const plan = planMarkdownZip(
      [
        { path: 'none.md', text: '# 前書きなし\n' },
        { path: 'bad.md', text: '---\ntitle: bad\nupdated_at: きのう\n---\nx\n' },
        { path: 'future.md', text: '---\ntitle: future\nupdated_at: 2099-01-01 00:00:00\n---\nx\n' },
      ],
      ids(),
      [],
      NOW,
    );
    for (const n of plan.notes) {
      expect(n.createdAt ?? null, n.title).toBeNull();
      expect(n.updatedAt ?? null, n.title).toBeNull();
    }
  });

  it('フォルダ自身の .md の日付はフォルダに付く(#2225 の形)', () => {
    const plan = planMarkdownZip(
      [{ path: 'F/F.md', text: '---\ntitle: F\narchetype: folder\nupdated_at: 2020-05-06 07:08:09\n---\n' }],
      ids(),
      [],
      NOW,
    );
    expect(plan.notes.find((n) => n.archetype === 'folder')?.updatedAt).toBe('2020-05-06 07:08:09');
  });
});

/** 🔴 相対リンクの「#見出し」を見出しへの飛び先にする(#2228 / Q-005)。 */
describe('markdown-zip: 相対リンクの #見出し(#2228)', () => {
  it('宛先の # 以降を、PKC3 の見出しの id(章の参照をコピーと同じ形)にする', () => {
    expect(headingFragmentOf('1日目/朝.md#起床')).toBe('#h/起床');
    expect(headingFragmentOf('a.md#wake-up')).toBe('#h/wake-up');
    expect(headingFragmentOf('a.md#Wake%20up')).toBe('#h/wake-up');
    expect(headingFragmentOf('a.md?raw=1#top')).toBe('#h/top');
    expect(headingFragmentOf('a.md#h/起床')).toBe('#h/起床');
    expect(headingFragmentOf('a.md')).toBe('');
    expect(headingFragmentOf('a.md#')).toBe('');
    expect(headingFragmentOf('a.md#!!')).toBe('');
  });

  it('🔴 ノートへの相対リンクは見出しへ飛ぶ形になる。添付への参照と、添付に戻る .md へのリンクには付けない', () => {
    const files: MarkdownZipFile[] = [
      {
        path: '計画.md',
        text: '[次の朝へ](1日目/朝.md#起床) ![図](img/p.png#top) [添付](x.md#top) [先頭](1日目/朝.md)\n',
      },
      { path: '1日目/朝.md', text: '## 起床\n' },
      { path: 'img/p.png', asset: asset('ast-p') },
      { path: 'x.md', text: '---\ntitle: p.png\narchetype: attachment\nattachment.asset_key: k1\nattachment.name: p.png\n---\n' },
      { path: 'assets/k1.png', asset: asset('ast-k1') },
    ];
    const plan = planMarkdownZip(files, ids());
    const lidOf = (t: string) => plan.notes.find((n) => n.title === t)!.lid;
    const body = plan.notes.find((n) => n.title === '計画')!.body;
    expect(body).toContain(`[次の朝へ](entry:${lidOf('起床')}#h/起床)`);
    expect(body).toContain(`[先頭](entry:${lidOf('起床')})`);
    expect(body).toContain('![図](asset:ast-p)');
    const att = plan.notes.find((n) => n.archetype === 'attachment' && n.title === 'p.png')!;
    expect(body).toContain(`[添付](entry:${att.lid})`);
  });
});

/** 🔴 取り込みの件数は、出来上がった物の種類から数える(#2245 / Q-008)。 */
describe('markdown-zip: 件数(#2245)', () => {
  const kinds = (plan: ReturnType<typeof planMarkdownZip>) => ({
    folders: plan.notes.filter((n) => n.archetype === 'folder').length,
    notes: plan.notes.filter((n) => n.archetype !== 'folder' && n.archetype !== 'attachment').length,
    attachments: plan.notes.filter((n) => n.archetype === 'attachment').length,
  });

  it('🔴 例 1: いちばん上の archetype: folder の .md(直す前の平らな書き出し)はフォルダに数える', () => {
    const plan = planMarkdownZip(
      [
        { path: 'F3.md', text: '---\ntitle: F3\narchetype: folder\n---\n' },
        { path: 'n3.md', text: '---\ntitle: n3\narchetype: text\n---\n本文\n' },
      ],
      ids(),
    );
    expect(plan.counts).toMatchObject({ folders: 1, notes: 1, attachments: 0 });
    expect(plan.counts).toMatchObject(kinds(plan));
  });

  it('🔴 例 2: 同じディレクトリの 2 つ目の archetype: folder の .md もフォルダに数える', () => {
    const plan = planMarkdownZip(
      [
        { path: 'F/F.md', text: '---\ntitle: F\narchetype: folder\n---\n' },
        { path: 'F/G.md', text: '---\ntitle: G\narchetype: folder\n---\n' },
      ],
      ids(),
    );
    expect(plan.counts).toMatchObject({ folders: 2, notes: 0, attachments: 0 });
    expect(plan.counts).toMatchObject(kinds(plan));
  });

  it('対照群: 今の書き出しの形(F/F.md が 1 つ)・添付・ふつうのノートの混ざった zip でも、件数は種類別の数と一致する', () => {
    const plan = planMarkdownZip(
      [
        { path: 'F/F.md', text: '---\ntitle: F\narchetype: folder\n---\n' },
        { path: 'F/a.md', text: '# a\n![](p.png)\n' },
        { path: 'F/p.png', asset: asset('ast-p') },
        { path: 'F/doc.pdf', asset: asset('ast-pdf', 'application/pdf') },
        { path: 'x.md', text: '---\narchetype: attachment\nattachment.asset_key: k1\nattachment.name: k.png\n---\n' },
        { path: 'assets/k1.png', asset: asset('ast-k1') },
      ],
      ids(),
      ['空/'],
    );
    expect(plan.counts).toMatchObject({ folders: 2, notes: 1, attachments: 2 });
    expect(plan.counts).toMatchObject(kinds(plan));
  });
});
