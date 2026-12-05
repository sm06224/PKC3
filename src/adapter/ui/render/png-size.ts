/**
 * PNG の画素の大きさを、先頭 24 バイト(署名 + IHDR)から読む(#1467)。
 *
 * 🔴 焼いた図を `<img>` で置くとき、**絵が読み込まれるまで縦の大きさが分からない** ──
 *   原文(`<pre>`)を `<img>` に差し替えた瞬間に器が縮み、絵が読めた所で伸び直すので、
 *   その間だけ下の物が上へずれる。ずれた先で「画面に入った」と見なされた図は、
 *   本当は画面の外に在るのに焼き始めてしまう(実測: 器 52px → 19px → 143px、
 *   すぐ下の図が 33px 上がって 1 コマだけ画面に入った)。
 * 🔑 差し替える前に大きさを読んで `<img>` に持たせれば、読み込みを待たずに場所が決まる。
 * ⚠ 絵を復号しない(先頭を読むだけ)。読めなければ `null` を返し、呼ぶ側は今までどおり置く。
 */

/** PNG の署名(8 バイト)。 */
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
/** 大きさを読むのに要る長さ(署名 8 + 長さ 4 + `IHDR` 4 + 幅 4 + 高さ 4)。 */
export const PNG_SIZE_HEAD_BYTES = 24;

export interface PixelSize {
  width: number;
  height: number;
}

/** 先頭のバイト列から読む。PNG でない / 足りない / 0 の辺があるときは `null`。 */
export function pngSizeOf(head: Uint8Array): PixelSize | null {
  if (head.length < PNG_SIZE_HEAD_BYTES) return null;
  for (let i = 0; i < SIGNATURE.length; i++) if (head[i] !== SIGNATURE[i]) return null;
  // ⚠ 最初のチャンクが `IHDR` であること(署名だけ合っている壊れた物を通さない)
  if (head[12] !== 0x49 || head[13] !== 0x48 || head[14] !== 0x44 || head[15] !== 0x52) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

/** Blob の先頭だけを読む(全体を読み込まない)。失敗は `null`。 */
export async function readPngSize(png: Blob): Promise<PixelSize | null> {
  try {
    return pngSizeOf(new Uint8Array(await png.slice(0, PNG_SIZE_HEAD_BYTES).arrayBuffer()));
  } catch {
    return null;
  }
}

/**
 * `<img>` に、置く幅(CSS px)に合わせた縦横を持たせる。
 * 🔑 属性の `width` / `height` は縦横比の手がかりになり、読み込み前でも高さが決まる
 *   (`style` の `width` と `height: auto` はそのまま効く ── 見た目の大きさは変えない)。
 * ⚠ 属性は**置く大きさ**で書く(焼いた画素数ではない ── dpr 倍なので、`style` が外れた先で巨大になる)。
 */
export function reserveImageBox(img: HTMLImageElement, cssWidth: number, natural: PixelSize | null): void {
  if (natural === null || !(cssWidth > 0)) return;
  const width = Math.max(1, Math.round(cssWidth));
  img.setAttribute('width', String(width));
  img.setAttribute('height', String(Math.max(1, Math.round((width * natural.height) / natural.width))));
}
