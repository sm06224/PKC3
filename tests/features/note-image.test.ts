/**
 * 🔴 印刷イメージを画像にする ── 純関数の側(#2132)。
 * 紙の幅・Canvas の上限・改ページの分け方・画像の仕分け・XML に書けない字・SVG の組み立て・字。
 */
import { describe, expect, it } from 'vitest';
import {
  CANVAS_MAX_PIXELS,
  CANVAS_MAX_SIDE,
  canJoinPages,
  cdata,
  classifyImageSrc,
  fitsCanvas,
  mmToPx,
  NOTE_IMAGE_PAGE_ATTR,
  noteImageCopiedMessage,
  noteImageCss,
  noteImageExclusions,
  noteImageFileName,
  noteImageGeometry,
  noteImagePageName,
  noteImagePagesChoices,
  noteImageSavedMessage,
  noteImageSvg,
  noteImageZipName,
  pageRanges,
  planPageRaster,
  stripXmlInvalid,
  svgDataUrl,
  type NoteImageReport,
} from '../../src/features/export/note-image';

const report = (o: Partial<NoteImageReport> = {}): NoteImageReport => ({
  images: 1,
  pages: 1,
  externalImages: 0,
  frames: 0,
  missingImages: 0,
  downscaled: false,
  sliced: false,
  ...o,
});

describe('紙の幅と余白', () => {
  it('A4 縦は 794px(96dpi)、標準の余白 20mm は 76px', () => {
    expect(mmToPx(210)).toBe(794);
    expect(noteImageGeometry('a4-portrait', 'normal')).toEqual({ pageWidth: 794, margin: 76, contentWidth: 642 });
  });
  it('A4 横・A3 縦は 1123px、狭い余白は 45px', () => {
    expect(noteImageGeometry('a4-landscape', 'narrow').pageWidth).toBe(1123);
    expect(noteImageGeometry('a3-portrait', 'narrow')).toMatchObject({ pageWidth: 1123, margin: 45 });
  });
  it('画面用のフォーマット(紙を持たない)は A4 縦を紙の基準にする', () => {
    expect(noteImageGeometry('fullhd', 'wide')).toMatchObject({ pageWidth: 794, margin: 113 });
  });
});

describe('Canvas の上限', () => {
  it('普通のページは 2 倍のまま 1 枚', () => {
    const p = planPageRaster(794, 1123);
    expect(p).toEqual({ scale: 2, slices: [{ top: 0, height: 1123 }], downscaled: false, sliced: false });
  });
  it('長いページは倍率を下げて 1 枚に収める(上限の内側)', () => {
    const p = planPageRaster(794, 7000);
    expect(p.downscaled).toBe(true);
    expect(p.sliced).toBe(false);
    expect(p.scale).toBeGreaterThanOrEqual(1);
    expect(p.scale).toBeLessThan(2);
    expect(fitsCanvas(794, 7000, p.scale)).toBe(true);
  });
  it('1 倍でも収まらないページは縦に切る(切れ目なく全部を覆う)', () => {
    const h = 50_000;
    const p = planPageRaster(794, h);
    expect(p.scale).toBe(1);
    expect(p.sliced).toBe(true);
    expect(p.slices.length).toBeGreaterThan(2);
    let top = 0;
    for (const s of p.slices) {
      expect(s.top).toBe(top);
      expect(s.height * 794).toBeLessThanOrEqual(CANVAS_MAX_PIXELS);
      expect(s.height).toBeLessThanOrEqual(CANVAS_MAX_SIDE);
      top += s.height;
    }
    expect(top).toBe(h);
  });
  it('つなげるのは、全ページが同じ倍率で切られておらず、つないだ高さが上限の内側のとき', () => {
    const hs = [1123, 1123];
    expect(canJoinPages(794, hs, hs.map((h) => planPageRaster(794, h)))).toBe(true);
    // 1 ページだけならつながない(つなぐ物が無い)
    expect(canJoinPages(794, [1123], [planPageRaster(794, 1123)])).toBe(false);
    // 合わせると上限を超える
    const many = Array.from({ length: 12 }, () => 1123);
    expect(canJoinPages(794, many, many.map((h) => planPageRaster(794, h)))).toBe(false);
    // 縦に切ったページがある
    const mixed = [1123, 50_000];
    expect(canJoinPages(794, mixed, mixed.map((h) => planPageRaster(794, h)))).toBe(false);
  });
});

describe('改ページ(+++)で分ける', () => {
  it('線の前後をページにし、線そのものは入れない', () => {
    expect(pageRanges([false, false, true, false])).toEqual([
      [0, 2],
      [3, 4],
    ]);
  });
  it('空のページは作らない(先頭・末尾・連続の線)', () => {
    expect(pageRanges([true, false, true, true, false, true])).toEqual([
      [1, 2],
      [4, 5],
    ]);
  });
  it('線が無ければ 1 ページ、空の本文でも 1 ページ', () => {
    expect(pageRanges([false, false])).toEqual([[0, 2]]);
    expect(pageRanges([])).toEqual([[0, 0]]);
  });
});

describe('画像の仕分け(外部へ読みに行かない)', () => {
  const o = 'http://localhost:5173';
  it.each([
    ['data:image/png;base64,AAAA', 'data'],
    ['blob:http://localhost:5173/abc', 'inline'],
    ['/assets/a.png', 'inline'],
    ['http://localhost:5173/a.png', 'inline'],
    ['https://example.com/a.png', 'external'],
    ['HTTP://EXAMPLE.COM/a.png', 'external'],
    ['ftp://example.com/a.png', 'external'],
    ['', 'none'],
  ])('%s → %s', (src, kind) => {
    expect(classifyImageSrc(src, o)).toBe(kind);
  });
});

describe('XML に書けない字', () => {
  it('制御文字・対になっていないサロゲート・U+FFFE / U+FFFF を落とし、改行・タブ・絵文字・日本語は残す', () => {
    const bad = `a${String.fromCharCode(0)}b${String.fromCharCode(0x1b)}c${String.fromCharCode(0xd800)}d${String.fromCharCode(0xdc00)}e${String.fromCharCode(0xfffe)}f`;
    expect(stripXmlInvalid(bad)).toBe('abcdef');
    expect(stripXmlInvalid('改行\n\tタブ😀')).toBe('改行\n\tタブ😀');
  });
  it('CDATA の終わりの並びは割って書く', () => {
    expect(cdata('a]]>b')).toBe('<![CDATA[a]]]]><![CDATA[>b]]>');
  });
});

describe('SVG と CSS', () => {
  it('根に明るい配色の印、foreignObject に XHTML、CSS は CDATA で同梱', () => {
    const svg = noteImageSvg({ width: 794.2, height: 100, css: 'p{color:red}', xhtml: '<div xmlns="http://www.w3.org/1999/xhtml">x</div>' });
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="795" height="100"/);
    expect(svg).toContain('data-pkc-tone="light"');
    expect(svg).toContain('<style><![CDATA[p{color:red}]]></style>');
    expect(svg).toContain('<foreignObject x="0" y="0" width="795" height="100"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>');
    // 制御文字は SVG にも残さない
    expect(noteImageSvg({ width: 1, height: 1, css: '', xhtml: `<p>${String.fromCharCode(1)}</p>` })).toContain('<p></p>');
    expect(svgDataUrl('<svg/>')).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E');
  });
  it('紙の CSS = 本文の CSS + 明るい層の上書き + 白い紙の器(幅・余白・字体)', () => {
    const body = ':root{--surface:#fff;--fg:#000}\n@media (prefers-color-scheme:dark){:root{--surface:#000;--fg:#fff}}\n.pkc-md-rendered p{color:var(--fg)}';
    const css = noteImageCss({
      bodyCss: body,
      geometry: noteImageGeometry('a4-portrait', 'normal'),
      fontFamily: 'serif',
      extraCss: '.katex{font:1em KaTeX_Main}',
    });
    expect(css.startsWith(body)).toBe(true);
    expect(css).toContain(':root[data-pkc-tone=light]{--surface:#fff;--fg:#000;color-scheme:light}');
    expect(css).toContain(`[${NOTE_IMAGE_PAGE_ATTR}]{box-sizing:border-box;width:794px;padding:76px;background:#ffffff;`);
    expect(css).toContain('font:15px/1.7 serif');
    expect(css).toContain('.katex{font:1em KaTeX_Main}');
  });
});

describe('名前と字', () => {
  it('ファイル名(使えない字は落とす・空なら「ノート」)', () => {
    expect(noteImageFileName('会議 メモ/2026')).toBe('会議-メモ-2026.png');
    expect(noteImageFileName('')).toBe('ノート.png');
    expect(noteImageZipName('議事録')).toBe('議事録-png.zip');
  });
  it('ZIP の中の名前は 2 桁から、ページ数に合わせて桁を揃える', () => {
    expect(noteImagePageName(0, 3)).toBe('01.png');
    expect(noteImagePageName(9, 12)).toBe('10.png');
    expect(noteImagePageName(4, 120)).toBe('005.png');
  });
  it('枠に置き換えた物は件数で言う(無ければ何も言わない)', () => {
    expect(noteImageExclusions(report())).toBe('');
    expect(noteImageExclusions(report({ externalImages: 2, frames: 1, missingImages: 3 }))).toBe(
      '(外部の画像 2 件・HTML のツール 1 件・読み込めなかった画像 3 件は枠に置き換えました)',
    );
  });
  it('コピー・保存の 1 行', () => {
    expect(noteImageCopiedMessage(report(), false)).toBe('画像でコピーしました');
    expect(noteImageCopiedMessage(report({ pages: 3 }), false)).toBe('3 ページを縦につないだ画像でコピーしました');
    expect(noteImageCopiedMessage(report({ pages: 3 }), true)).toContain('1 ページ目を画像でコピーしました(全 3 ページ');
    expect(noteImageSavedMessage('a.png', report({ images: 4, sliced: true }))).toBe(
      '書き出しました: 「a.png」 画像 4 枚 長いため、縦に分けて保存しました。',
    );
  });
  it('複数ページの選択肢 ── つなげないときは ZIP だけ', () => {
    expect(noteImagePagesChoices(3, true).map((c) => c.id)).toEqual(['join', 'zip']);
    expect(noteImagePagesChoices(3, false).map((c) => c.id)).toEqual(['zip']);
    expect(noteImagePagesChoices(3, true)[1]!.label).toContain('01.png 〜 03.png');
  });
});
