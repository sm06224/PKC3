/**
 * 🔴 **ノートの印刷イメージを画像(PNG)にする ── 純関数の側**(#2132)。
 *
 * ## 画面の物語
 *
 * 表・数式・図・グラフの入ったノートを、スライド・チャット・メールへ「見た目のまま」貼りたい。
 * 「PDF で書き出す」はブラウザの印刷画面を開くので、貼るまでの手数が多い。
 * 🔑 だから **紙と同じ見た目(白い紙・明るい配色・紙の幅と余白)** を 1 枚の PNG にして、
 *   クリップボードへ入れる / ファイルで保存する口を作る。外部への通信はしない。
 *
 * ## ここが持つ物(DOM・window を使わない)
 *
 * - 紙の幅と余白(mm → CSS px。96dpi)── 値の正本は `page-layout.ts` / `page-margin.ts` の表
 * - Canvas の大きさの上限と、それを超えるときの縮め方・縦の切り方
 * - `+++`(改ページ)でページを分ける区切り
 * - 画像の `src` の仕分け(そのまま / 中身を埋め込む / 外部 = 埋め込めない)
 * - `<svg><foreignObject>` の組み立て(XML として正しい形・使えない制御文字の除去)
 * - 紙の配色の CSS(焼いた本文の CSS + 明るい配色の上書き + 紙の器)
 * - ファイル名と、終わったときの 1 行
 *
 * ⚠ 実際に描く(複製・測る・Canvas に描く・PNG にする)のは `adapter/platform/note-image-raster.ts`。
 */

import { pageMarginSpec, type PageMargin } from '../page-margin';
import { paperSheetSpec } from '../page-layout';
import type { PageFormat } from '../page-format';
import { safeName } from './file-name';
import { toneOverrideCss } from './pkc3-site-zip';

/** 画面の 1 インチの CSS px(CSS の約束)。 */
const CSS_PX_PER_INCH = 96;
const MM_PER_INCH = 25.4;

/** mm を CSS px(96dpi)にする。端数は丸める。 */
export function mmToPx(mm: number): number {
  return Math.round((mm * CSS_PX_PER_INCH) / MM_PER_INCH);
}

/** 紙 1 枚の幾何(CSS px)。 */
export interface NoteImageGeometry {
  /** 紙の幅(A4 縦なら 794)。 */
  readonly pageWidth: number;
  /** 紙の内側の余白(上下左右とも同じ)。 */
  readonly margin: number;
  /** 本文の幅(紙の幅 − 左右の余白)。 */
  readonly contentWidth: number;
}

/**
 * 紙の幅と余白。🔑 印刷レイアウト表示の紙(`paperSheetSpec`)と同じ表から引く ──
 * 画面用のフォーマット(フル HD / 4:3。紙を持たない)は A4 縦を紙の基準にする(印刷レイアウト表示と同じ)。
 */
export function noteImageGeometry(fmt: PageFormat, margin: PageMargin): NoteImageGeometry {
  const widthMm = Number.parseFloat(paperSheetSpec(fmt).width);
  const pageWidth = mmToPx(Number.isFinite(widthMm) && widthMm > 0 ? widthMm : 210);
  const m = mmToPx(pageMarginSpec(margin).mm);
  return { pageWidth, margin: m, contentWidth: Math.max(160, pageWidth - m * 2) };
}

/** 既定の倍率(画面の 2 倍の細かさで描く ── 貼った先で拡大しても字が滲みにくい)。 */
export const NOTE_IMAGE_SCALE = 2;
/** 倍率の下限(これより下げると字が読めない)。足りなければ縦に切る。 */
export const NOTE_IMAGE_MIN_SCALE = 1;
/**
 * 🔴 **Canvas 1 枚の 1 辺の上限(画素)**。ブラウザの上限(Chromium 32767 / Safari 16384 前後)より十分小さく取る
 * ── 上限を超えると例外にならず**真っ白の画像**が返る環境がある。
 */
export const CANVAS_MAX_SIDE = 12000;
/** 🔴 **Canvas 1 枚の画素数の上限**(iOS Safari は約 1,677 万画素で描けなくなる ── 安全側に取る)。 */
export const CANVAS_MAX_PIXELS = 16_000_000;
/** 1 枚につなぐとき、ページとページの間の隙間(CSS px)。 */
export const PAGE_GAP = 16;
/** つないだ画像の隙間の色(紙の外 = 薄い灰色)。 */
export const PAGE_GAP_COLOR = '#d9d9d9';
/** 紙の地の色。 */
export const PAPER_COLOR = '#ffffff';

/** 1 ページの描き方。 */
export interface PageRasterPlan {
  /** 描く倍率。 */
  readonly scale: number;
  /** 縦に切った区間(CSS px)。切らないときは 1 つ。 */
  readonly slices: ReadonlyArray<{ readonly top: number; readonly height: number }>;
  /** 既定の倍率から下げたか(上限に当たった)。 */
  readonly downscaled: boolean;
  /** 縦に切ったか(下げても上限に当たった)。 */
  readonly sliced: boolean;
}

/** その倍率で `w × h`(CSS px)が Canvas 1 枚に収まるか。 */
export function fitsCanvas(w: number, h: number, scale: number): boolean {
  const dw = Math.ceil(w * scale);
  const dh = Math.ceil(h * scale);
  return dw <= CANVAS_MAX_SIDE && dh <= CANVAS_MAX_SIDE && dw * dh <= CANVAS_MAX_PIXELS;
}

/**
 * 🔴 **1 ページを Canvas の上限に収める**。
 * ① 既定の倍率(2 倍)で収まればそのまま ② 収まらなければ倍率を下げる(下限 1 倍)
 * ③ 1 倍でも収まらなければ、1 倍で**縦に切る**(真っ白の画像・落ちるのを避ける)。
 */
export function planPageRaster(width: number, height: number, preferred: number = NOTE_IMAGE_SCALE): PageRasterPlan {
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  if (fitsCanvas(w, h, preferred)) return { scale: preferred, slices: [{ top: 0, height: h }], downscaled: false, sliced: false };
  // 収まる最大の倍率(辺と画素数の両方)── 0.05 刻みで切り下げる(端数で境目を越えない)
  const bySide = Math.min(CANVAS_MAX_SIDE / w, CANVAS_MAX_SIDE / h);
  const byPixels = Math.sqrt(CANVAS_MAX_PIXELS / (w * h));
  const fit = Math.floor(Math.min(bySide, byPixels, preferred) * 20) / 20;
  if (fit >= NOTE_IMAGE_MIN_SCALE && fitsCanvas(w, h, fit)) {
    return { scale: fit, slices: [{ top: 0, height: h }], downscaled: true, sliced: false };
  }
  const scale = NOTE_IMAGE_MIN_SCALE;
  // 1 倍で 1 枚に載る高さ(辺と画素数の小さい方)
  const maxH = Math.max(1, Math.floor(Math.min(CANVAS_MAX_SIDE / scale, CANVAS_MAX_PIXELS / (Math.ceil(w * scale) * scale))));
  const slices: Array<{ top: number; height: number }> = [];
  for (let top = 0; top < h; top += maxH) slices.push({ top, height: Math.min(maxH, h - top) });
  return { scale, slices, downscaled: preferred > scale, sliced: slices.length > 1 };
}

/**
 * 🔴 **ページを 1 枚の PNG に縦につなげるか**。全ページが同じ倍率で切られておらず、
 * つないだ高さ(隙間込み)が Canvas の上限に収まるときだけ。
 */
export function canJoinPages(width: number, heights: readonly number[], plans: readonly PageRasterPlan[]): boolean {
  if (heights.length < 2 || plans.length !== heights.length) return false;
  const scale = plans[0]!.scale;
  if (plans.some((p) => p.sliced || p.scale !== scale)) return false;
  const total = heights.reduce((a, h) => a + Math.ceil(h), 0) + PAGE_GAP * (heights.length - 1);
  return fitsCanvas(width, total, scale);
}

/**
 * 🔴 **`+++`(改ページ)でブロックを分ける**。`isBreak[i]` = i 番目のブロックが改ページの線か。
 * @returns ページごとの `[from, to)`(改ページの線そのものは含めない)。空のページは作らない。
 */
export function pageRanges(isBreak: readonly boolean[]): Array<readonly [number, number]> {
  const out: Array<readonly [number, number]> = [];
  let from = 0;
  for (let i = 0; i <= isBreak.length; i += 1) {
    if (i === isBreak.length || isBreak[i] === true) {
      if (i > from) out.push([from, i]);
      from = i + 1;
    }
  }
  if (out.length === 0) out.push([0, 0]);
  return out;
}

/** 画像の `src` の仕分け。 */
export type ImageSrcKind = 'data' | 'inline' | 'external' | 'none';

/**
 * 🔴 **画像を Canvas に載せられるか**(Canvas を汚さない = 書き出せなくしない)。
 * - `data:` … そのまま
 * - `blob:` / 同じ場所(origin)の URL … 中身を読んで `data:` にして載せる
 * - それ以外の `http(s):` … **外部**。読みに行かない(外部への通信をしない)── 枠に置き換えて数える
 */
export function classifyImageSrc(src: string, origin: string): ImageSrcKind {
  const s = src.trim();
  if (s === '') return 'none';
  if (/^data:/i.test(s)) return 'data';
  if (/^blob:/i.test(s)) return 'inline';
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).origin === origin ? 'inline' : 'external';
    } catch {
      return 'external';
    }
  }
  // 相対(同じ場所)・`file:` 下の相対など ── 読めれば載せる
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return 'external';
  return 'inline';
}

/** 外部の画像を置き換えた枠の字。 */
export const EXTERNAL_IMAGE_PLACEHOLDER = '外部の画像(画像には入りません)';
/** HTML のツール・動く枠(`<iframe>` など)を置き換えた枠の字。 */
export const FRAME_PLACEHOLDER = 'HTML のツール(画像には入りません)';
/** 読めなかった画像を置き換えた枠の字。 */
export const MISSING_IMAGE_PLACEHOLDER = '画像を読み込めませんでした';

/**
 * 🔴 **XML に書けない字を落とす**(制御文字・対になっていないサロゲート・U+FFFE / U+FFFF)。
 * ⚠ 残すと `<svg>` が XML として壊れ、画像が 1 枚も描けない(読み込みの失敗になる)。
 * ⚠ 制御文字は正規表現の文字クラスに直に書かない(`source-editing` の作法)── 符号位置で見る。
 */
export function stripXmlInvalid(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) {
        out += s[i]! + s[i + 1]!;
        i += 1;
      }
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) continue;
    if (c === 0xfffe || c === 0xffff) continue;
    out += s[i]!;
  }
  return out;
}

/** CSS を XML の CDATA に包む(`]]>` は割って書く)。 */
export function cdata(text: string): string {
  return `<![CDATA[${text.split(']]>').join(']]]]><![CDATA[>')}]]>`;
}

/** 紙の器の印(`<svg>` の中の一番外の `div`)。 */
export const NOTE_IMAGE_PAGE_ATTR = 'data-pkc-note-image-page';

/**
 * 🔴 **紙の配色の CSS**(`<svg>` の中に同梱する。`var(--…)` は全部この中で解決できる)。
 *
 * - `bodyCss` … 焼いた本文の CSS(`virtual:pkc-body-css`。本文の見た目の正本は app.css)
 * - 明るい配色の上書き … 焼いた分の明るい層を `[data-pkc-tone=light]` で当てる(暗い環境の層に勝たせる)
 * - 紙の器 … 白い地・紙の幅・余白・字体
 * - `extraCss` … 数式(KaTeX)など、本文の CSS の外にある規則(画像に要る分だけ)
 *
 * ⚠ 値を書き写さない(明るい層は焼いた分から抜く ── 正本は `tokens.css`)。
 */
export function noteImageCss(opts: {
  readonly bodyCss: string;
  readonly geometry: NoteImageGeometry;
  /** 本文の字体(CSS の `font-family` の値)。 */
  readonly fontFamily: string;
  readonly extraCss?: string;
}): string {
  const g = opts.geometry;
  return [
    opts.bodyCss,
    toneOverrideCss(opts.bodyCss),
    // 紙の器 ── 白い地・濃い字。⚠ 字の色は紙と同じ値で解決して置く(`color-scheme` に任せない)
    `[${NOTE_IMAGE_PAGE_ATTR}]{box-sizing:border-box;width:${g.pageWidth}px;padding:${g.margin}px;` +
      `background:${PAPER_COLOR};color:#1f2328;color-scheme:light;` +
      `font:15px/1.7 ${opts.fontFamily};overflow-wrap:break-word}`,
    `[${NOTE_IMAGE_PAGE_ATTR}] .pkc-md-rendered{margin:0;padding:0;max-width:none;background:transparent}`,
    `[${NOTE_IMAGE_PAGE_ATTR}] .pkc-md-rendered>*:first-child{margin-top:0}`,
    `[${NOTE_IMAGE_PAGE_ATTR}] .pkc-md-rendered>*:last-child{margin-bottom:0}`,
    `[${NOTE_IMAGE_PAGE_ATTR}] img{max-width:100%;height:auto}`,
    // コードの長い行は折り返す(紙と同じ ── 画像では横に流せない)
    `[${NOTE_IMAGE_PAGE_ATTR}] pre{white-space:pre-wrap;word-break:break-word}`,
    `[data-pkc-note-image-placeholder]{display:inline-block;box-sizing:border-box;margin:4px 0;padding:6px 10px;` +
      `border:1px dashed #8c959f;border-radius:6px;color:#57606a;background:#f6f8fa;font-size:13px}`,
    // 紙と同じ(app.css の `@media print` の本文の分)── GPU のグラフは焼いた静止画を出し、縮小表示は解く
    `[${NOTE_IMAGE_PAGE_ATTR}] .pkc-gpu-chart-print-img{display:block;width:100%;height:auto;max-height:none}`,
    `[${NOTE_IMAGE_PAGE_ATTR}] .pkc-gpu-chart-viewport{height:auto!important;max-height:none!important;overflow:visible!important}`,
    `[${NOTE_IMAGE_PAGE_ATTR}] .pkc-gpu-chart-sticky{position:static}`,
    opts.extraCss ?? '',
  ].join('\n');
}

/**
 * 🔴 **`<svg><foreignObject>` の文字列を組む**。`xhtml` は `XMLSerializer` で書き出した 1 要素
 * (`xmlns="http://www.w3.org/1999/xhtml"` 付き)。⚠ ここで XML に書けない字を落とす。
 * 🔑 根(`<svg>`)に `data-pkc-tone="light"` を付ける ── 焼いた明るい層(`:root[data-pkc-tone=light]`)が当たる。
 */
export function noteImageSvg(opts: { readonly width: number; readonly height: number; readonly css: string; readonly xhtml: string }): string {
  const w = Math.max(1, Math.ceil(opts.width));
  const h = Math.max(1, Math.ceil(opts.height));
  return stripXmlInvalid(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" data-pkc-tone="light">` +
      `<style>${cdata(opts.css)}</style>` +
      `<foreignObject x="0" y="0" width="${w}" height="${h}">${opts.xhtml}</foreignObject></svg>`,
  );
}

/** `<svg>` を `<img>` で読める URL にする(`data:`)。⚠ `blob:` の SVG は Canvas を汚す環境がある。 */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 1 枚の PNG の名前(`<題名>.png`)。 */
export function noteImageFileName(title: string): string {
  return `${safeName(title || 'ノート')}.png`;
}

/** ページごとの ZIP の名前(`<題名>-png.zip`)と、中の名前(`01.png`, `02.png`, …)。 */
export function noteImageZipName(title: string): string {
  return `${safeName(title || 'ノート')}-png.zip`;
}
export function noteImagePageName(index: number, total: number): string {
  const width = Math.max(2, String(total).length);
  return `${String(index + 1).padStart(width, '0')}.png`;
}

/** 描いた結果のうち、言うべき物。 */
export interface NoteImageReport {
  /** 画像の枚数(つないだら 1)。 */
  readonly images: number;
  /** `+++` で分けたページの数。 */
  readonly pages: number;
  /** 枠に置き換えた外部の画像の数。 */
  readonly externalImages: number;
  /** 枠に置き換えた HTML のツール・動く枠の数。 */
  readonly frames: number;
  /** 読めなかった画像の数。 */
  readonly missingImages: number;
  /** 上限に当たって細かさを下げたか。 */
  readonly downscaled: boolean;
  /** 上限に当たって縦に切ったか。 */
  readonly sliced: boolean;
}

/** 画像に入らなかった物の 1 行(無ければ空)。 */
export function noteImageExclusions(r: NoteImageReport): string {
  const parts: string[] = [];
  if (r.externalImages > 0) parts.push(`外部の画像 ${String(r.externalImages)} 件`);
  if (r.frames > 0) parts.push(`HTML のツール ${String(r.frames)} 件`);
  if (r.missingImages > 0) parts.push(`読み込めなかった画像 ${String(r.missingImages)} 件`);
  return parts.length === 0 ? '' : `(${parts.join('・')}は枠に置き換えました)`;
}

/** 上限に当たったときの 1 行(無ければ空)。 */
export function noteImageLimitNote(r: NoteImageReport): string {
  if (r.sliced) return '長いため、縦に分けて保存しました。';
  if (r.downscaled) return '長いため、細かさを下げて描きました。';
  return '';
}

/** コピーできたとき。 */
export function noteImageCopiedMessage(r: NoteImageReport, onlyFirst: boolean): string {
  const head = onlyFirst
    ? `1 ページ目を画像でコピーしました(全 ${String(r.pages)} ページ。全部は「PNG 画像で書き出す」で保存できます)`
    : r.pages > 1
      ? `${String(r.pages)} ページを縦につないだ画像でコピーしました`
      : '画像でコピーしました';
  return `${head}${noteImageExclusions(r)}`;
}

/** クリップボードに入れられず、ファイルで保存したとき。 */
export function noteImageCopyFallbackMessage(name: string, r: NoteImageReport): string {
  return `このブラウザでは画像をコピーできないため、「${name}」として保存しました${noteImageExclusions(r)}`;
}

/** 保存したとき。 */
export function noteImageSavedMessage(name: string, r: NoteImageReport): string {
  const limit = noteImageLimitNote(r);
  return `書き出しました: 「${name}」 画像 ${String(r.images)} 枚${noteImageExclusions(r)}${limit === '' ? '' : ` ${limit}`}`;
}

/** 進行中の字(`…` で終わる ── 画面下の進行中の欄の約束)。 */
export const NOTE_IMAGE_STARTING = '画像にしています…';

/**
 * 🔴 **何枚目まで描けたか**(#2138 ⑦)── 長いノートは数十秒かかることがあり、同じ字のままだと止まって見える。
 * 1 枚だけのときは出さない(`null`)。⚠ `…` の後ろの括弧は進行中の字の形(`isProgressNotice`)。
 */
export function noteImageProgressMessage(done: number, total: number): string | null {
  if (total <= 1 || done >= total) return null;
  return `${NOTE_IMAGE_STARTING}(${String(done)} / ${String(total)} 枚)`;
}

/** 複数ページのときの選択肢(ダイアログの行)。 */
export type NoteImagePagesChoice = 'join' | 'zip';
export function noteImagePagesChoices(pages: number, joinable: boolean): ReadonlyArray<{ readonly id: NoteImagePagesChoice; readonly label: string }> {
  const zip = { id: 'zip' as const, label: `ページごとの PNG を ZIP にまとめる(01.png 〜 ${noteImagePageName(pages - 1, pages)})` };
  if (!joinable) return [zip];
  return [{ id: 'join' as const, label: `${String(pages)} ページを縦につないだ 1 枚の PNG` }, zip];
}
/** 選択のダイアログの説明。 */
export function noteImagePagesNote(pages: number, joinable: boolean): string {
  return joinable
    ? `このノートは改ページ(+++)で ${String(pages)} ページに分かれています。保存の形を選んでください。`
    : `このノートは改ページ(+++)で ${String(pages)} ページに分かれています。1 枚につなぐと大きすぎるため、ページごとに保存します。`;
}
