/** @vitest-environment happy-dom */
/**
 * 🔴 **PNG の符号化のワーカー**(#2138 ⑦)── `WorkerLease` の封筒(`{ id, payload }`)を開け、渡された板を
 * PNG にして同じ id で返し、板はその場で手放す。失敗は id つきで理由を返す(待つ側を永久に待たせない)。
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

let posted: unknown[] = [];
let mod: typeof import('../../src/adapter/platform/render/png-encode-worker');

class FakeOffscreen {
  ctx = { transferFromImageBitmap: vi.fn() };
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext(kind: string) {
    return kind === 'bitmaprenderer' ? this.ctx : null;
  }
  convertToBlob = vi.fn(async (o?: { type?: string }) => new Blob(['png'], { type: o?.type ?? '' }));
}

beforeAll(async () => {
  (self as unknown as { postMessage: (m: unknown) => void }).postMessage = (m: unknown) => void posted.push(m);
  mod = await import('../../src/adapter/platform/render/png-encode-worker');
});
afterEach(() => {
  posted = [];
  vi.unstubAllGlobals();
});

describe('png-encode-worker', () => {
  it('🔴 封筒を開けて PNG にし、同じ id で返す。板は手放す', async () => {
    vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
    const bitmap = { width: 4, height: 3, close: vi.fn() };
    (self as unknown as { onmessage: (ev: MessageEvent) => void }).onmessage({ data: { id: 7, payload: { bitmap } } } as MessageEvent);
    await vi.waitFor(() => expect(posted.length).toBe(1));
    const res = posted[0] as { id: number; ok: boolean; result: Blob };
    expect(res.id).toBe(7);
    expect(res.ok).toBe(true);
    expect(res.result.type).toBe('image/png');
    expect(bitmap.close, '板を手放していない').toHaveBeenCalled();
  });

  it('描けない環境では id つきで理由を返し、板も手放す', async () => {
    vi.stubGlobal(
      'OffscreenCanvas',
      class extends FakeOffscreen {
        override getContext() {
          return null;
        }
      },
    );
    const bitmap = { width: 1, height: 1, close: vi.fn() };
    (self as unknown as { onmessage: (ev: MessageEvent) => void }).onmessage({ data: { id: 3, payload: { bitmap } } } as MessageEvent);
    await vi.waitFor(() => expect(posted.length).toBe(1));
    expect(posted[0]).toEqual({ id: 3, ok: false, error: 'PNG にできませんでした' });
    expect(bitmap.close).toHaveBeenCalled();
    expect(typeof mod.encodePng).toBe('function');
  });
});
