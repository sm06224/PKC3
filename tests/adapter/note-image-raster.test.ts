/** @vitest-environment happy-dom */
/**
 * 🔴 印刷イメージを PNG にする ── 描く側(#2132)。
 * 複製の掃除(外部の画像・HTML のツールを枠にして数える / 操作のボタンを落とす / チェックの印を属性へ写す)、
 * 画像の埋め込み、改ページの分け方、描く手順(白い地 → 絵)、つなぐ、クリップボード。
 * ⚠ 実際の Canvas の画素は実ブラウザの smoke(`print.smoke.spec.ts`)が見る ── ここは手順と数。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  captureNoteImages,
  cloneForImage,
  collectKatexCss,
  copyPngToClipboard,
  inlineImages,
  joinPagePngs,
  newRasterCanvas,
  rasterCanvasToPng,
  setPngEncodeWorkerSpawn,
  splitPages,
  type NoteImageCapture,
  type RasterEnv,
} from '../../src/adapter/platform/note-image-raster';
import { noteImageGeometry, NOTE_IMAGE_PAGE_ATTR } from '../../src/features/export/note-image';

const ORIGIN = 'http://localhost';

function body(html: string): HTMLElement {
  const b = document.createElement('div');
  b.className = 'pkc-md-rendered';
  b.setAttribute('data-pkc-field', 'detail-body');
  b.innerHTML = html;
  document.body.append(b);
  return b;
}

describe('cloneForImage', () => {
  it('🔴 外部の画像と HTML のツール・動画は枠にして数える(画面の DOM には触らない)', () => {
    const b = body(
      '<p>本文</p><img src="https://example.com/a.png"><img src="data:image/png;base64,AA"><iframe srcdoc="x"></iframe><object></object><video></video>',
    );
    const { root, counts } = cloneForImage(b, ORIGIN);
    expect(counts).toEqual({ externalImages: 1, frames: 2, media: 1 });
    expect(root.querySelectorAll('iframe, object, video, img[src^="https"]').length).toBe(0);
    expect(root.querySelectorAll('[data-pkc-note-image-placeholder]').length).toBe(4);
    expect(root.querySelector('img[src^="data:"]')).not.toBeNull();
    // 画面は元のまま
    expect(b.querySelectorAll('iframe').length).toBe(1);
    expect(b.querySelectorAll('img').length).toBe(2);
  });
  it('🔴 操作のボタンと押せる印を落とし、チェックの印は済 / 未を属性に写して残す', () => {
    const b = body(
      '<table><tr><th data-pkc-action="edit-cell" role="button" tabindex="0" data-pkc-sort-direction="none">A<button data-pkc-action="shape-cell"></button><span class="pkc-table-sort-icon"></span></th></tr></table>' +
        '<ul><li><input type="checkbox" class="pkc-task-checkbox" data-pkc-action="toggle-task"> 済</li><li><input type="checkbox" class="pkc-task-checkbox" checked> 未</li></ul>' +
        '<span class="pkc-mermaid-source">graph</span><span class="katex"><span class="katex-mathml">m</span><span class="katex-html">E</span></span>',
    );
    const boxes = b.querySelectorAll<HTMLInputElement>('input');
    boxes[0]!.checked = true; // 画面で押した
    boxes[1]!.checked = false; // 画面で外した(属性は checked のまま)
    const { root } = cloneForImage(b, ORIGIN);
    expect(root.querySelectorAll('button, .pkc-table-sort-icon, .pkc-mermaid-source, .katex-mathml').length).toBe(0);
    expect(root.querySelectorAll('[data-pkc-action], [role], [tabindex], [data-pkc-sort-direction]').length).toBe(0);
    const copied = root.querySelectorAll('input');
    expect(copied.length).toBe(2);
    expect(copied[0]!.hasAttribute('checked')).toBe(true);
    expect(copied[1]!.hasAttribute('checked')).toBe(false);
    expect(root.querySelector('.katex-html')?.textContent).toBe('E');
  });
});

describe('inlineImages', () => {
  it('🔴 blob: と同じ場所の画像を data: にする。同じ URL は 1 回だけ読む。読めなければ枠にして数える', async () => {
    const b = body('<img src="blob:http://localhost/1"><img src="blob:http://localhost/1"><img src="/x.png"><img src="data:image/png;base64,AA">');
    const { root } = cloneForImage(b, ORIGIN);
    const read = vi.fn(async (url: string) => {
      if (url === '/x.png') throw new Error('404');
      return new Blob(['png'], { type: 'image/png' });
    });
    const missing = await inlineImages(root, ORIGIN, read);
    expect(missing).toBe(1);
    expect(read).toHaveBeenCalledTimes(2);
    const srcs = [...root.querySelectorAll('img')].map((i) => i.getAttribute('src') ?? '');
    expect(srcs.length).toBe(3);
    expect(srcs.every((s) => s.startsWith('data:'))).toBe(true);
    expect(root.querySelectorAll('[data-pkc-note-image-placeholder]').length).toBe(1);
  });

  /** 🔴 #2138 ⑦ ── 1 枚ずつ待つと、画像の多いノートで待ちが枚数ぶん積み上がる。 */
  it('🔴 読むのは同時に(全部の読みが始まってから待つ)。差し替えは文書の順', async () => {
    const b = body('<img src="blob:http://localhost/a"><img src="blob:http://localhost/b"><img src="blob:http://localhost/c">');
    const { root } = cloneForImage(b, ORIGIN);
    const gates: Array<() => void> = [];
    const read = vi.fn(
      (url: string) =>
        new Promise<Blob>((resolve) => {
          gates.push(() => resolve(new Blob([url.slice(-1)], { type: 'image/png' })));
        }),
    );
    const done = inlineImages(root, ORIGIN, read);
    await Promise.resolve();
    expect(read, '1 枚目を待ってから 2 枚目を読んでいる(直列)').toHaveBeenCalledTimes(3);
    // 後ろから届いても、順に差し替わる
    for (const g of [...gates].reverse()) g();
    expect(await done).toBe(0);
    const srcs = [...root.querySelectorAll('img')].map((i) => atob((i.getAttribute('src') ?? '').split(',')[1] ?? ''));
    expect(srcs).toEqual(['a', 'b', 'c']);
  });
});

/**
 * 🔴 #2138 ⑦ ── `HTMLCanvasElement.toBlob` は Chromium でメインスレッドが空くのを待ってから符号化を始めるので、
 * 忙しい画面では 1 枚ごとに最大で秒単位の待ちが積み上がった。使えるなら `OffscreenCanvas.convertToBlob` で符号化する。
 */
describe('描く板と PNG への符号化', () => {
  it('🔴 ワーカーが無くても OffscreenCanvas が使えるなら、それに描いて convertToBlob で PNG にする(toBlob を呼ばない)', async () => {
    const convert = vi.fn(async (o?: { type?: string }) => new Blob(['png'], { type: o?.type ?? '' }));
    class FakeOffscreen {
      constructor(
        public width: number,
        public height: number,
      ) {}
      convertToBlob = convert;
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
    vi.stubGlobal('Worker', undefined);
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob');
    try {
      const c = newRasterCanvas(30, 20);
      expect(c).toBeInstanceOf(FakeOffscreen);
      expect([c.width, c.height]).toEqual([30, 20]);
      const b = await rasterCanvasToPng(c);
      expect(b.type).toBe('image/png');
      expect(convert).toHaveBeenCalledTimes(1);
      expect(toBlob, '空きを待つ toBlob で符号化している').not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      toBlob.mockRestore();
    }
  });

  /** 🔴 メインスレッドの符号化は Chromium で空きを待つ(忙しい画面で 1 枚 約 1.1 秒)── ワーカーで符号化する。 */
  it('🔴 ワーカーが使えるなら、板の写し(ImageBitmap)を transfer してワーカーで PNG にする(メインで符号化しない)', async () => {
    const convert = vi.fn(async () => new Blob(['main'], { type: 'image/png' }));
    class FakeOffscreen {
      constructor(
        public width: number,
        public height: number,
      ) {}
      convertToBlob = convert;
    }
    const bitmap = { width: 30, height: 20, close: vi.fn() };
    const posted: Array<{ data: unknown; transfer: unknown }> = [];
    class FakeWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      postMessage(data: { id: number }, transfer?: unknown) {
        posted.push({ data, transfer });
        queueMicrotask(() => this.onmessage?.({ data: { id: data.id, ok: true, result: new Blob(['w'], { type: 'image/png' }) } } as MessageEvent));
      }
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') this.onmessage = fn;
      }
      removeEventListener() {}
      terminate() {}
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    setPngEncodeWorkerSpawn(() => new FakeWorker() as unknown as Worker);
    try {
      const b = await rasterCanvasToPng(newRasterCanvas(30, 20));
      expect(await b.text()).toBe('w');
      expect(convert, 'メインスレッドで符号化している(空き待ちが積み上がる)').not.toHaveBeenCalled();
      expect(posted.length).toBe(1);
      expect((posted[0]!.data as { payload: { bitmap: unknown } }).payload.bitmap).toBe(bitmap);
      expect(posted[0]!.transfer, '板の写しを transfer していない(コピーで渡している)').toEqual([bitmap]);
    } finally {
      setPngEncodeWorkerSpawn(null);
      vi.unstubAllGlobals();
    }
  });

  it('🔴 ワーカーが失敗したら、メインスレッドで符号化して書き出しを止めない', async () => {
    const convert = vi.fn(async () => new Blob(['main'], { type: 'image/png' }));
    class FakeOffscreen {
      constructor(
        public width: number,
        public height: number,
      ) {}
      convertToBlob = convert;
    }
    class BadWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      postMessage(data: { id: number }) {
        queueMicrotask(() => this.onmessage?.({ data: { id: data.id, ok: false, error: '壊れた' } } as MessageEvent));
      }
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') this.onmessage = fn;
      }
      removeEventListener() {}
      terminate() {}
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
    vi.stubGlobal('Worker', BadWorker);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1, close() {} })));
    setPngEncodeWorkerSpawn(() => new BadWorker() as unknown as Worker);
    try {
      expect(await (await rasterCanvasToPng(newRasterCanvas(3, 3))).text()).toBe('main');
      expect(convert).toHaveBeenCalledTimes(1);
    } finally {
      setPngEncodeWorkerSpawn(null);
      vi.unstubAllGlobals();
    }
  });

  it('使えない環境では今までどおり canvas の toBlob', async () => {
    vi.stubGlobal('OffscreenCanvas', undefined);
    const toBlob = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb: BlobCallback) => cb(new Blob(['x'], { type: 'image/png' })));
    try {
      const c = newRasterCanvas(5, 5);
      expect(c).toBeInstanceOf(HTMLCanvasElement);
      expect((await rasterCanvasToPng(c)).type).toBe('image/png');
      expect(toBlob).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      toBlob.mockRestore();
    }
  });
});

describe('collectKatexCss', () => {
  it('🔴 書体は同時に取りに行き(直列に待たない)、規則の順に並べる。読めない書体は外す', async () => {
    const style = document.createElement('style');
    style.textContent =
      '@font-face{font-family:KaTeX_Main;src:url(/f/main.woff2) format("woff2")}' +
      '@font-face{font-family:KaTeX_Math;src:url(/f/math.woff2) format("woff2")}' +
      '@font-face{font-family:KaTeX_Bad;src:url(/f/bad.woff2) format("woff2")}' +
      '.katex{font:normal 1.21em KaTeX_Main}';
    document.head.append(style);
    try {
      const gates: Array<() => void> = [];
      const read = vi.fn(
        (url: string) =>
          new Promise<Blob>((resolve, reject) => {
            gates.push(() => (url.includes('bad') ? reject(new Error('404')) : resolve(new Blob([url.includes('main') ? 'M' : 'X']))));
          }),
      );
      const done = collectKatexCss(document, read);
      await Promise.resolve();
      expect(read, '書体を 1 本ずつ待っている(直列)').toHaveBeenCalledTimes(3);
      for (const g of [...gates].reverse()) g();
      const css = await done;
      const fams = [...css.matchAll(/font-family:(KaTeX_\w+)/g)].map((m) => m[1]);
      expect(fams).toEqual(['KaTeX_Main', 'KaTeX_Math']);
      expect(css).toContain('data:');
      expect(css.indexOf('.katex')).toBeGreaterThan(css.indexOf('KaTeX_Math'));
    } finally {
      style.remove();
    }
  });
});

describe('splitPages', () => {
  it('🔴 直下の改ページの線(+++)でページを分け、器(class・印)は各ページに写す', () => {
    const b = body('<h1>1</h1><p>a</p><hr class="pkc-section-break"><p>b</p><hr><p>c</p>');
    const { root } = cloneForImage(b, ORIGIN);
    const pages = splitPages(root);
    expect(pages.length).toBe(2);
    expect(pages.map((p) => p.textContent)).toEqual(['1a', 'bc']);
    expect(pages.every((p) => p.classList.contains('pkc-md-rendered'))).toBe(true);
    // 罫線(素の hr)は改ページではない
    expect(pages[1]!.querySelectorAll('hr').length).toBe(1);
  });
});

/** 描く口の偽物(描いた手順を控える)。 */
function fakeEnv(): { env: RasterEnv; calls: string[]; svgs: string[] } {
  const calls: string[] = [];
  const svgs: string[] = [];
  const env: RasterEnv = {
    measureHost: () => {
      const d = document.implementation.createHTMLDocument('m');
      return { doc: d, dispose: () => calls.push('dispose') };
    },
    loadSvg: async (url) => {
      svgs.push(decodeURIComponent(url.replace(/^data:image\/svg\+xml;charset=utf-8,/, '')));
      return {} as CanvasImageSource;
    },
    createCanvas: (w, h) => {
      calls.push(`canvas ${String(w)}x${String(h)}`);
      const ctx = {
        fillStyle: '',
        fillRect: (_x: number, _y: number, cw: number, ch: number) => calls.push(`fill ${ctx.fillStyle} ${String(cw)}x${String(ch)}`),
        drawImage: (_i: unknown, x: number, y: number) => calls.push(`draw ${String(x)},${String(y)}`),
      };
      return { width: w, height: h, getContext: () => ctx } as unknown as HTMLCanvasElement;
    },
    toPng: async () => new Blob(['\x89PNG'], { type: 'image/png' }),
  };
  return { env, calls, svgs };
}

describe('captureNoteImages', () => {
  it('🔴 ページごとに白い地を塗ってから絵を描き、PNG にする。SVG は紙の器と CSS を同梱した XHTML', async () => {
    const b = body('<h1>見出し</h1><img src="https://example.com/a.png"><hr class="pkc-section-break"><p>2 ページ目</p>');
    const { env, calls, svgs } = fakeEnv();
    const cap = await captureNoteImages(b, {
      geometry: noteImageGeometry('a4-portrait', 'normal'),
      fontFamily: 'serif',
      bodyCss: ':root{--surface:#fff}',
      origin: ORIGIN,
      env,
      fetchBlob: async () => new Blob([]),
    });
    expect(cap.images.length).toBe(2);
    expect(cap.report).toMatchObject({ pages: 2, images: 2, externalImages: 1, frames: 0, missingImages: 0, sliced: false });
    expect(cap.joinable).toBe(true);
    expect(cap.pageWidth).toBe(794);
    // 白い地 → 絵 の順(透明な PNG にしない)
    const first = calls.findIndex((c) => c.startsWith('fill'));
    expect(calls[first]).toBe(`fill #ffffff 1588x${String(Math.ceil(cap.heights[0]! * 2))}`);
    expect(calls[first + 1]).toBe('draw 0,0');
    // 測る場所は必ず片づける
    expect(calls).toContain('dispose');
    expect(svgs.length).toBe(2);
    expect(svgs[0]).toContain('data-pkc-tone="light"');
    expect(svgs[0]).toContain(`<div xmlns="http://www.w3.org/1999/xhtml" ${NOTE_IMAGE_PAGE_ATTR}=""`);
    expect(svgs[0]).toContain('見出し');
    expect(svgs[0]).not.toContain('2 ページ目');
    expect(svgs[0]).not.toContain('example.com');
    expect(svgs[1]).toContain('2 ページ目');
  });
});

describe('joinPagePngs', () => {
  it('🔴 ページを隙間つきで縦に並べ、読んだ絵は閉じる', async () => {
    const { env, calls } = fakeEnv();
    const closed: number[] = [];
    let n = 0;
    const cap: NoteImageCapture = {
      images: [new Blob(['a']), new Blob(['b'])],
      joinable: true,
      scale: 2,
      pageWidth: 794,
      heights: [100, 50],
      report: { images: 2, pages: 2, externalImages: 0, frames: 0, missingImages: 0, downscaled: false, sliced: false },
    };
    const out = await joinPagePngs(cap, {
      decode: async () => {
        const id = n++;
        return { image: {} as CanvasImageSource, close: () => closed.push(id) };
      },
      createCanvas: env.createCanvas,
      toPng: env.toPng,
    });
    expect(out.type).toBe('image/png');
    expect(calls).toContain('canvas 1588x332'); // 200 + 32 + 100
    expect(calls.filter((c) => c.startsWith('draw'))).toEqual(['draw 0,0', 'draw 0,232']);
    expect(closed).toEqual([0, 1]);
  });
});

describe('copyPngToClipboard', () => {
  it('🔴 書ければ true、口が無い・拒否されたら false(投げない)', async () => {
    const g = globalThis as { ClipboardItem?: unknown };
    const prev = g.ClipboardItem;
    g.ClipboardItem = class {
      constructor(public items: Record<string, Blob>) {}
    };
    try {
      const blob = new Blob(['x'], { type: 'image/png' });
      const write = vi.fn(async () => undefined);
      expect(await copyPngToClipboard(blob, { write })).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
      expect(await copyPngToClipboard(blob, { write: async () => Promise.reject(new DOMException('no', 'NotAllowedError')) })).toBe(false);
      expect(await copyPngToClipboard(blob, {})).toBe(false);
      expect(await copyPngToClipboard(blob, null)).toBe(false);
    } finally {
      g.ClipboardItem = prev;
    }
  });
});
