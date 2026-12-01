/**
 * 🔴 **ノートの印刷イメージを PNG にする ── 描く側**(#2132)。
 *
 * ## 流れ
 *
 * ① 画面の本文(数式・図・グラフ・SQL の答えが描かれた後の DOM)を**複製**する ── 画面には触らない
 * ② 複製を掃除する:操作のボタン・隠してある原文を落とし、外部の画像・HTML のツール(`<iframe>`)・動画は枠に置き換えて数える
 * ③ 画像の中身を `data:` にして埋め込む(`blob:` は SVG の画像の中では読めない)── 外部へは読みに行かない
 * ④ `+++`(改ページ)でページに分ける
 * ⑤ 隠した iframe(同じ場所の空の文書)に紙の配色の CSS と一緒に置いて、ページの高さを測る
 * ⑥ `<svg><foreignObject>` に組み、`<img>` で読んで `<canvas>` に白い地ごと描き、PNG にする
 *
 * 🔑 Canvas を汚さない(= 読み出せなくしない)ために、SVG の中は**自己完結**させる:画像も書体も `data:`、
 *   CSS も同梱(`var(--…)` は同梱の中で解決できる)。外部の画像・`<iframe>` は持ち込まない。
 * ⚠ 図を明るい配色で描き直す・折りたたみを開くのは呼び側(`print-prepare.ts` ── PDF と同じ用意)。
 * ⚠ 決め事(紙の幅・上限・ファイル名・字)は `features/export/note-image.ts`。
 */

import { WorkerLease } from './worker-lease';
import BODY_CSS from 'virtual:pkc-body-css';
import {
  canJoinPages,
  classifyImageSrc,
  EXTERNAL_IMAGE_PLACEHOLDER,
  FRAME_PLACEHOLDER,
  MISSING_IMAGE_PLACEHOLDER,
  NOTE_IMAGE_PAGE_ATTR,
  noteImageCss,
  noteImageSvg,
  PAGE_GAP,
  PAGE_GAP_COLOR,
  PAPER_COLOR,
  pageRanges,
  planPageRaster,
  svgDataUrl,
  type NoteImageGeometry,
  type NoteImageReport,
  type PageRasterPlan,
} from '@features/export/note-image';
import { COPY_CHROME_SELECTOR, COPY_JUNK_CLASSES, isCopyControl } from '@features/export/clipboard-html';

/** 複製から外す、押すための属性(押せる印・並べ替えの向き・読み上げの役割)。 */
const DROP_ATTRS = ['role', 'tabindex', 'title', 'contenteditable', 'data-pkc-sort-direction', 'data-pkc-' + 'action'];

/** 動画・音声を置き換えた枠の字。 */
export const MEDIA_PLACEHOLDER = '動画・音声(画像には入りません)';

/** 掃除した結果(数えた物)。 */
export interface CleanCounts {
  externalImages: number;
  frames: number;
  media: number;
}

/** 枠を 1 つ作る(置き換え先)。 */
function placeholder(doc: Document, text: string): HTMLElement {
  const el = doc.createElement('span');
  el.setAttribute('data-pkc-note-image-placeholder', '');
  el.textContent = text;
  return el;
}

/**
 * 🔴 **本文を複製して掃除する**(画面の DOM には触らない)。
 * @returns 複製の根(`div.pkc-md-rendered`)と数えた物
 */
export function cloneForImage(body: HTMLElement, origin: string): { root: HTMLElement; counts: CleanCounts } {
  const doc = body.ownerDocument;
  const root = body.cloneNode(true) as HTMLElement;
  const counts: CleanCounts = { externalImages: 0, frames: 0, media: 0 };

  // ① 画面の状態を属性へ写す(XML に書き出すと属性しか残らない)── チェックの印・Canvas の絵
  const liveInputs = [...body.querySelectorAll('input')];
  const copyInputs = [...root.querySelectorAll('input')];
  liveInputs.forEach((live, i) => {
    const c = copyInputs[i];
    if (c === undefined) return;
    if (live.checked) c.setAttribute('checked', '');
    else c.removeAttribute('checked');
  });
  const liveCanvases = [...body.querySelectorAll('canvas')];
  const copyCanvases = [...root.querySelectorAll('canvas')];
  liveCanvases.forEach((live, i) => {
    const c = copyCanvases[i];
    if (c === undefined) return;
    let url: string;
    try {
      url = live.width > 0 && live.height > 0 ? live.toDataURL('image/png') : '';
    } catch {
      url = ''; // 汚れた Canvas(外部の絵を描いた)は読めない ── 枠にする
    }
    if (url.startsWith('data:image/png') && url.length > 'data:image/png;base64,'.length) {
      const img = doc.createElement('img');
      img.setAttribute('src', url);
      const w = live.getBoundingClientRect().width || live.width;
      if (w > 0) img.setAttribute('style', `width:${String(Math.round(w))}px;max-width:100%;height:auto`);
      c.replaceWith(img);
    } else {
      c.replaceWith(placeholder(doc, MISSING_IMAGE_PLACEHOLDER));
    }
  });

  // ② 操作のボタンを落とす(押す器だけ。チェックの印は残す ── 済 / 未が読めなくなる)
  for (const el of [...root.querySelectorAll(COPY_CHROME_SELECTOR)]) {
    if (!isCopyControl(el)) continue;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') continue;
    el.remove();
  }
  for (const el of [...root.querySelectorAll('button, select, textarea')]) el.remove();
  // 押せる印は外す ── 印に当たる規則(指で触る端末向けの升の隅の三角・並べ替えの矢印)が、SVG の画像の中では
  //   「マウスの無い端末」として当たってしまう(実測: 表の升ごとに ◢ が出た)
  for (const el of [...root.querySelectorAll('.pkc-table-sort-icon')]) el.remove();
  for (const el of [root, ...root.querySelectorAll('*')]) {
    for (const a of DROP_ATTRS) el.removeAttribute(a);
  }
  // GPU のグラフは、紙と同じく焼いた静止画を出す(動く面と操作の行は持ち込まない)
  for (const chart of [...root.querySelectorAll('.pkc-gpu-chart')]) {
    if (chart.querySelector('.pkc-gpu-chart-print-img') === null) continue;
    for (const el of [...chart.querySelectorAll('.pkc-gpu-chart-stage, .pkc-gpu-chart-bind, .pkc-gpu-chart-compact-hint')]) el.remove();
  }
  // ③ 隠してある原文・画面だけの飾り(CSS が無い所では出てしまう物)
  for (const cls of COPY_JUNK_CLASSES) for (const el of [...root.querySelectorAll(`.${cls}`)]) el.remove();
  // 数式の読み上げ用(MathML)── 見た目用の span が在るので落とす(KaTeX の CSS が届かなくても二重に出さない)
  for (const el of [...root.querySelectorAll('.katex-mathml')]) el.remove();
  // ④ 動く枠(HTML のツール・React・PDF の埋め込み)は持ち込まない ── Canvas を汚す / SVG の画像の中では動かない
  for (const el of [...root.querySelectorAll('iframe, object, embed')]) {
    el.replaceWith(placeholder(doc, FRAME_PLACEHOLDER));
    counts.frames += 1;
  }
  for (const el of [...root.querySelectorAll('video, audio')]) {
    el.replaceWith(placeholder(doc, MEDIA_PLACEHOLDER));
    counts.media += 1;
  }
  // ⑤ 外部の画像は読みに行かない(外部への通信をしない)── 枠に置き換えて数える
  for (const img of [...root.querySelectorAll('img')]) {
    img.removeAttribute('srcset');
    img.removeAttribute('loading');
    const kind = classifyImageSrc(img.getAttribute('src') ?? '', origin);
    if (kind === 'external') {
      img.replaceWith(placeholder(doc, EXTERNAL_IMAGE_PLACEHOLDER));
      counts.externalImages += 1;
    } else if (kind === 'none') {
      img.remove();
    }
  }
  // SVG の中の外部参照(`<image href="https://…">`)も同じ扱い
  for (const im of [...root.querySelectorAll('image')]) {
    const href = im.getAttribute('href') ?? im.getAttribute('xlink:href') ?? '';
    if (classifyImageSrc(href, origin) === 'external') {
      im.remove();
      counts.externalImages += 1;
    }
  }
  return { root, counts };
}

/** Blob を `data:` URL にする。 */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('読めませんでした'));
    r.readAsDataURL(blob);
  });
}

/** 読む口(test から差せる)。⚠ 呼ぶのは `blob:` と同じ場所の URL だけ(`classifyImageSrc` が仕分け済み)。 */
export type FetchBlob = (url: string) => Promise<Blob>;
const defaultFetch: FetchBlob = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  return res.blob();
};

/**
 * 🔴 **画像の中身を埋め込む**(`blob:` / 同じ場所 → `data:`)。読めなかった物は枠に置き換えて数える。
 * ⚠ 同じ URL は 1 回だけ読む。
 * 🔴 **読むのは並べて同時に**(#2138 ⑦)── 1 枚ずつ待つと、画像の多いノートで待ちが枚数ぶん積み上がる。
 *   差し替えは文書の順に行う(数え方・置き換え方は変えない)。
 */
export async function inlineImages(root: HTMLElement, origin: string, read: FetchBlob = defaultFetch): Promise<number> {
  const doc = root.ownerDocument;
  const cache = new Map<string, Promise<string | null>>();
  const targets: Array<{ img: Element; p: Promise<string | null> }> = [];
  for (const img of [...root.querySelectorAll('img')]) {
    const src = img.getAttribute('src') ?? '';
    if (classifyImageSrc(src, origin) !== 'inline') continue;
    let p = cache.get(src);
    if (p === undefined) {
      p = read(src)
        .then(blobToDataUrl)
        .catch(() => null);
      cache.set(src, p);
    }
    targets.push({ img, p });
  }
  let missing = 0;
  for (const { img, p } of targets) {
    const data = await p;
    if (data !== null && data.startsWith('data:')) img.setAttribute('src', data);
    else {
      img.replaceWith(placeholder(doc, MISSING_IMAGE_PLACEHOLDER));
      missing += 1;
    }
  }
  return missing;
}

/** `+++` で分けたページ(各ページは本文の器の浅い複製に、その区間のブロックを入れた物)。 */
export function splitPages(root: HTMLElement): HTMLElement[] {
  const blocks = [...root.children];
  const ranges = pageRanges(blocks.map((b) => b.tagName === 'HR' && b.classList.contains('pkc-section-break')));
  return ranges.map(([from, to]) => {
    const page = root.cloneNode(false) as HTMLElement;
    for (const b of blocks.slice(from, to)) page.append(b);
    return page;
  });
}

/**
 * 🔴 **数式(KaTeX)の CSS を、書体ごと埋め込んで持ち出す**(本文の CSS の外に在る ── 画面の stylesheet から引く)。
 * ⚠ 書体の URL は `data:` にして埋め込む(SVG の画像の中では外の file を読めない)。読めなければ書体を外す(字は既定の書体で出る)。
 */
export async function collectKatexCss(doc: Document, read: FetchBlob = defaultFetch): Promise<string> {
  /**
   * 🔴 **書体は並べて同時に取りに行く**(#2138 ⑦)── KaTeX の書体は 20 本ほどあり、1 本ずつ待つと
   *   通信の往復がその本数ぶん積み上がる(実機の「画像にしています…」が長い一因)。並びは規則の順のまま。
   */
  const parts: Array<string | Promise<string | null>> = [];
  for (const sheet of [...doc.styleSheets]) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    const base = sheet.href ?? doc.baseURI;
    for (const rule of [...rules]) {
      const text = rule.cssText;
      const isFont = /^@font-face/i.test(text) && /KaTeX/i.test(text);
      if (!isFont && !text.includes('.katex')) continue;
      if (!isFont) {
        parts.push(text);
        continue;
      }
      // woff2 の 1 本だけを `data:` にする(無ければ最初の url)
      const urls = [...text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)(?:\s*format\(\s*['"]?([^'")]+)['"]?\s*\))?/g)];
      const pick = urls.find((u) => (u[3] ?? '').includes('woff2') || /\.woff2(?:$|\?)/i.test(u[2] ?? '')) ?? urls[0];
      if (pick === undefined) continue;
      const raw = pick[2] ?? '';
      const fam = /font-family:\s*([^;]+);/i.exec(text)?.[1] ?? '';
      const weight = /font-weight:\s*([^;]+);/i.exec(text)?.[1];
      const style = /font-style:\s*([^;]+);/i.exec(text)?.[1];
      const data: Promise<string | null> = raw.startsWith('data:')
        ? Promise.resolve(raw)
        : (async () => {
            try {
              return await blobToDataUrl(await read(new URL(raw, base).href));
            } catch {
              return null;
            }
          })();
      parts.push(
        data.then((d) =>
          d === null
            ? null
            : `@font-face{font-family:${fam};src:url("${d}") format("woff2");` +
              `${weight ? `font-weight:${weight};` : ''}${style ? `font-style:${style};` : ''}}`,
        ),
      );
    }
  }
  const out: string[] = [];
  for (const p of parts) {
    const v = await p;
    if (v !== null) out.push(v);
  }
  return out.join('\n');
}

/** 描く口(test から差せる)。 */
export interface RasterEnv {
  /** 測る場所(同じ場所の空の文書)を作る。返した関数で片づける。 */
  measureHost(doc: Document): { doc: Document; dispose(): void };
  /** SVG を読んで、描ける絵にする。 */
  loadSvg(url: string): Promise<CanvasImageSource>;
  createCanvas(w: number, h: number): RasterCanvas;
  toPng(canvas: RasterCanvas): Promise<Blob>;
}

/**
 * 描く板(使えるなら `OffscreenCanvas` ── 画面の DOM に載せない)。
 *
 * 🔴 **PNG の符号化はワーカーで行う**(#2138 ⑦)── `HTMLCanvasElement.toBlob` も、メインスレッドの
 *   `OffscreenCanvas.convertToBlob` も、Chromium では**メインスレッドが空くのを待ってから**符号化を始める
 *   (始まりの猶予 約 1 秒・終わりの猶予 約 5.7 秒)。本文の図・ウィジェット・光る枠で忙しい画面では、
 *   ページ(縦の切れ目)ごとにこの待ちが積み上がり、実機で 15〜20 秒かかっていた。
 *   実測(Chromium、1588×2246、メインスレッドを 50ms ごとに 45ms 占有):toBlob 1,104〜1,147 ms /
 *   メインの convertToBlob 1,102〜1,149 ms / **ワーカー 53 ms**。
 * ⚠ ワーカーを使えない・失敗した・30 秒で返らないときは、メインスレッドの符号化へ戻す(書き出し自体は止めない)。
 */
export type RasterCanvas = HTMLCanvasElement | OffscreenCanvas;

/** 符号化のワーカー(遅延起動・アイドルで終了 ── `WorkerLease`)。 */
let encodeLease: WorkerLease | null = null;
/** test が差し替える口(`null` = 本物のワーカー)。 */
let encodeSpawn: (() => Worker) | null = null;

export function setPngEncodeWorkerSpawn(fn: (() => Worker) | null): void {
  encodeLease?.dispose();
  encodeLease = null;
  encodeSpawn = fn;
}

function encodeLeaseOf(): WorkerLease {
  encodeLease ??= new WorkerLease({
    name: 'png-encode',
    spawn: encodeSpawn ?? (() => new Worker(new URL('./render/png-encode-worker.ts', import.meta.url), { type: 'module' })),
  });
  return encodeLease;
}

/** ワーカーが返らないとみなす時間(ms)。過ぎたらメインスレッドで符号化する。 */
const ENCODE_WORKER_TIMEOUT_MS = 30_000;

/** 描く板を作る(使えるなら `OffscreenCanvas`)。 */
export function newRasterCanvas(w: number, h: number): RasterCanvas {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** メインスレッドで PNG にする(ワーカーを使えないときの道)。 */
function encodeOnMain(canvas: RasterCanvas): Promise<Blob> {
  if (typeof OffscreenCanvas === 'function' && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type: 'image/png' });
  }
  return new Promise((resolve, reject) => {
    try {
      (canvas as HTMLCanvasElement).toBlob((b) => (b === null ? reject(new Error('PNG にできませんでした')) : resolve(b)), 'image/png');
    } catch (e) {
      reject(e);
    }
  });
}

/** 板を PNG にする(🔴 ワーカーで。使えなければメインスレッド)。 */
export async function rasterCanvasToPng(canvas: RasterCanvas): Promise<Blob> {
  if (typeof Worker === 'function' && typeof OffscreenCanvas === 'function' && typeof createImageBitmap === 'function') {
    try {
      // ⚠ 板は写して渡す(transfer は写しの方)── ワーカーが失敗したとき、元の板からメインで符号化し直せる
      const bitmap = await createImageBitmap(canvas);
      return await encodeLeaseOf().runWithin<Blob>({ bitmap }, ENCODE_WORKER_TIMEOUT_MS, [bitmap]);
    } catch {
      // 下へ(メインスレッドで)
    }
  }
  return encodeOnMain(canvas);
}

const defaultEnv: RasterEnv = {
  measureHost(doc) {
    const frame = doc.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    // ⚠ 見えない所に置く(display:none だと測れない)。幅は中身(紙の器)が自分で持つ
    frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:4000px;height:100px;border:0;visibility:hidden;pointer-events:none';
    doc.body.append(frame);
    const d = frame.contentDocument;
    if (d === null) {
      frame.remove();
      throw new Error('測る場所を作れませんでした');
    }
    d.open();
    d.write('<!doctype html><html data-pkc-tone="light"><head><meta charset="utf-8"></head><body style="margin:0"></body></html>');
    d.close();
    return { doc: d, dispose: () => frame.remove() };
  },
  loadSvg(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'sync';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('画像を作れませんでした(本文を SVG として読めませんでした)'));
      img.src = url;
    });
  },
  createCanvas: (w, h) => newRasterCanvas(w, h),
  toPng: (canvas) => rasterCanvasToPng(canvas),
};

/** 描いた結果。 */
export interface NoteImageCapture {
  /** 画像(ページ順。縦に切ったページは切った順に並ぶ)。 */
  readonly images: Blob[];
  /** 1 枚につなげるか。 */
  readonly joinable: boolean;
  /** つなぐときの倍率と、各ページの高さ(CSS px)。 */
  readonly scale: number;
  readonly pageWidth: number;
  readonly heights: readonly number[];
  readonly report: NoteImageReport;
}

/** 呼び側が渡す物。 */
export interface CaptureOptions {
  readonly geometry: NoteImageGeometry;
  readonly fontFamily: string;
  /** 本文の CSS(既定 = 焼いた `virtual:pkc-body-css`)。 */
  readonly bodyCss?: string;
  readonly origin?: string;
  readonly fetchBlob?: FetchBlob;
  readonly env?: RasterEnv;
  /** 1 枚ごとに呼ぶ(進み具合)。 */
  readonly onProgress?: (done: number, total: number) => void;
}

/** 測る場所の中で、ページの器ごと画像の読み込みを待つ。 */
async function settleImages(el: Element): Promise<void> {
  await Promise.all(
    [...el.querySelectorAll('img')].map((img) =>
      typeof (img as HTMLImageElement).decode === 'function' ? (img as HTMLImageElement).decode().catch(() => undefined) : undefined,
    ),
  );
}

/**
 * 🔴 **本文を PNG にする**(ページごと。上限を超えるページは縦に切る)。
 * @param body 画面の本文の器(`[data-pkc-field="detail-body"]`)── 複製して使う。画面には触らない
 */
export async function captureNoteImages(body: HTMLElement, opts: CaptureOptions): Promise<NoteImageCapture> {
  const env = opts.env ?? defaultEnv;
  const doc = body.ownerDocument;
  const origin = opts.origin ?? doc.location?.origin ?? '';
  const { root, counts } = cloneForImage(body, origin);
  const missing = await inlineImages(root, origin, opts.fetchBlob);
  const katex = root.querySelector('.katex') !== null ? await collectKatexCss(doc, opts.fetchBlob) : '';
  const css = noteImageCss({ bodyCss: opts.bodyCss ?? BODY_CSS, geometry: opts.geometry, fontFamily: opts.fontFamily, extraCss: katex });
  const pagesSrc = splitPages(root);

  const host = env.measureHost(doc);
  const heights: number[] = [];
  const xhtml: string[] = [];
  try {
    const style = host.doc.createElement('style');
    style.textContent = css;
    host.doc.head.append(style);
    const serializer = new XMLSerializer();
    for (const p of pagesSrc) {
      const page = host.doc.createElement('div');
      page.setAttribute(NOTE_IMAGE_PAGE_ATTR, '');
      page.append(host.doc.importNode(p, true));
      host.doc.body.append(page);
      await settleImages(page);
    }
    // 書体(数式・本文のアイコン)が届いてから測る ── 届く前に測ると高さが足りず、下が切れる
    const fonts = (host.doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
    if (fonts?.ready !== undefined) await Promise.race([fonts.ready, new Promise((r) => setTimeout(r, 3000))]);
    for (const page of [...host.doc.body.children]) {
      const h = page.getBoundingClientRect().height;
      heights.push(Math.max(1, Math.ceil(h > 0 ? h : (page as HTMLElement).scrollHeight || opts.geometry.margin * 2 + 1)));
      xhtml.push(serializer.serializeToString(page));
    }
  } finally {
    host.dispose();
  }

  const w = opts.geometry.pageWidth;
  const plans: PageRasterPlan[] = heights.map((h) => planPageRaster(w, h));
  const total = plans.reduce((a, p) => a + p.slices.length, 0);
  const images: Blob[] = [];
  for (const [i, h] of heights.entries()) {
    const plan = plans[i]!;
    const svg = noteImageSvg({ width: w, height: h, css, xhtml: xhtml[i]! });
    const pic = await env.loadSvg(svgDataUrl(svg));
    for (const slice of plan.slices) {
      const cw = Math.ceil(w * plan.scale);
      const ch = Math.ceil(slice.height * plan.scale);
      const canvas = env.createCanvas(cw, ch);
      try {
        const ctx = canvas.getContext('2d');
        if (ctx === null) throw new Error('Canvas を使えませんでした');
        ctx.fillStyle = PAPER_COLOR;
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(pic, 0, -slice.top * plan.scale, cw, Math.ceil(h * plan.scale));
        images.push(await env.toPng(canvas));
      } finally {
        // 🔴 描き終えた Canvas はすぐ手放す(大きいページは 1 枚で数十 MB)
        canvas.width = 0;
        canvas.height = 0;
      }
      opts.onProgress?.(images.length, total);
    }
  }
  const scale = plans[0]?.scale ?? 1;
  return {
    images,
    joinable: canJoinPages(w, heights, plans),
    scale,
    pageWidth: w,
    heights,
    report: {
      images: images.length,
      pages: heights.length,
      externalImages: counts.externalImages,
      frames: counts.frames + counts.media,
      missingImages: missing,
      downscaled: plans.some((p) => p.downscaled),
      sliced: plans.some((p) => p.sliced),
    },
  };
}

/** つなぐ口(test から差せる)。 */
export interface JoinEnv {
  decode(blob: Blob): Promise<{ image: CanvasImageSource; close(): void }>;
  createCanvas(w: number, h: number): RasterCanvas;
  toPng(canvas: RasterCanvas): Promise<Blob>;
}

const defaultJoinEnv: JoinEnv = {
  async decode(blob) {
    const bmp = await createImageBitmap(blob);
    return { image: bmp, close: () => bmp.close() };
  },
  createCanvas: (w, h) => defaultEnv.createCanvas(w, h),
  toPng: (c) => defaultEnv.toPng(c),
};

/**
 * 🔴 **ページの PNG を縦につないで 1 枚にする**(間に薄い灰色の隙間)。
 * ⚠ つなげるか(上限)は先に `canJoinPages` で決めておく ── ここでは見ない。
 */
export async function joinPagePngs(cap: NoteImageCapture, env: JoinEnv = defaultJoinEnv): Promise<Blob> {
  if (cap.images.length === 1) return cap.images[0]!;
  const s = cap.scale;
  const cw = Math.ceil(cap.pageWidth * s);
  const gap = Math.round(PAGE_GAP * s);
  const hs = cap.heights.map((h) => Math.ceil(h * s));
  const ch = hs.reduce((a, h) => a + h, 0) + gap * (hs.length - 1);
  const canvas = env.createCanvas(cw, ch);
  try {
    const ctx = canvas.getContext('2d');
    if (ctx === null) throw new Error('Canvas を使えませんでした');
    ctx.fillStyle = PAGE_GAP_COLOR;
    ctx.fillRect(0, 0, cw, ch);
    let y = 0;
    for (const [i, blob] of cap.images.entries()) {
      const pic = await env.decode(blob);
      try {
        ctx.drawImage(pic.image, 0, y, cw, hs[i]!);
      } finally {
        pic.close();
      }
      y += hs[i]! + gap;
    }
    return await env.toPng(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** クリップボードの口(test から差せる)。 */
export interface ClipboardPort {
  write?: (items: ClipboardItem[]) => Promise<void>;
}

/**
 * 🔴 **PNG をクリップボードへ入れる**。入れられなかったら `false`(呼び側がファイルで保存する)。
 * ⚠ 投げない ── 権限の拒否・非対応・フォーカスが無い、のどれでも `false`。
 */
export async function copyPngToClipboard(blob: Blob, clip: ClipboardPort | null = globalThis.navigator?.clipboard ?? null): Promise<boolean> {
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (clip?.write === undefined || Item === undefined) return false;
  try {
    await clip.write([new Item({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}
