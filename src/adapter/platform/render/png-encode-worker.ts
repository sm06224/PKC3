/**
 * 🔴 **PNG の符号化だけを受け持つワーカー**(#2138 ⑦)。
 *
 * 画像の書き出し(`note-image-raster.ts`)が、描き終えた板(`ImageBitmap` を transfer)をここへ渡す。
 * ⚠ メインスレッドの `HTMLCanvasElement.toBlob` / `OffscreenCanvas.convertToBlob` は Chromium で
 *   **メインスレッドが空くのを待ってから**符号化を始める ── 忙しい画面では 1 枚ごとに約 1.1 秒待たされた
 *   (smoke での実測。ワーカーでは同じ板が 53 ms)。ワーカーのスレッドではこの待ちが無い。
 * ⚠ 板はその場で手放す(`close()`。不可侵指示「生成物はライフサイクル終端で即破棄」)。
 */
interface EncodeRequest {
  readonly bitmap: ImageBitmap;
}
type EncodeResponse = { id: number; ok: true; result: Blob } | { id: number; ok: false; error: string };

export async function encodePng(req: EncodeRequest): Promise<Blob> {
  const { bitmap } = req;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('bitmaprenderer');
    if (ctx === null) throw new Error('PNG にできませんでした');
    ctx.transferFromImageBitmap(bitmap);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    bitmap.close();
  }
}

// ⚠ `self.onmessage` に**代入**する(chart-worker.ts と同じ形)。封筒は `WorkerLease` の `{ id, payload }`
const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage: (msg: EncodeResponse) => void;
};

ctx.onmessage = (ev: MessageEvent): void => {
  const { id, payload } = ev.data as { id: number; payload: EncodeRequest };
  encodePng(payload)
    .then((result) => ctx.postMessage({ id, ok: true, result }))
    .catch((e: unknown) => ctx.postMessage({ id, ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }));
};
