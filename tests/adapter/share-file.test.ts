/** @vitest-environment happy-dom */
/**
 * 🔴 **共有シート / ダウンロードの振り分け**(#2146 段 1)。
 * 1. 共有できる端末(Apple・指の端末 + `canShare` が真)では共有し、ダウンロードしない
 * 2. 共有をやめた(`AbortError`)は `'cancelled'` ── ダウンロードもしない(静かに終わる)
 * 3. 共有の窓を出せない(`NotAllowedError`)・`canShare` が偽・API が無い・PC の Chrome は、従来どおりダウンロード
 */
import { describe, expect, it, vi } from 'vitest';
import { canShareFile, prefersShareSheet, shareOrDownload, type ShareEnv } from '../../src/adapter/platform/share-file';

const blob = new Blob(['PK'], { type: 'application/zip' });
const NAME = 'notes-20261201.pkc3-diff.zip';

function env(over: Partial<ShareEnv> = {}): ShareEnv & { download: ReturnType<typeof vi.fn>; share: ReturnType<typeof vi.fn> } {
  return {
    preferShare: () => true,
    canShare: (d) => (d.files?.length ?? 0) > 0,
    share: vi.fn(async () => undefined),
    download: vi.fn(),
    ...over,
  } as ShareEnv & { download: ReturnType<typeof vi.fn>; share: ReturnType<typeof vi.fn> };
}

describe('shareOrDownload', () => {
  it('共有できる端末では共有し、ダウンロードしない(渡すのは名前つきの File)', async () => {
    const e = env();
    expect(await shareOrDownload(NAME, blob, { title: '差分' }, e)).toBe('shared');
    expect(e.download).not.toHaveBeenCalled();
    const data = e.share.mock.calls[0]?.[0] as ShareData;
    expect(data.files?.[0]?.name).toBe(NAME);
    expect(data.files?.[0]?.type).toBe('application/zip');
    expect(data.title).toBe('差分');
  });

  it('共有をやめた(AbortError)は cancelled ── ダウンロードもしない', async () => {
    const e = env({ share: vi.fn(async () => Promise.reject(new DOMException('cancel', 'AbortError'))) });
    expect(await shareOrDownload(NAME, blob, {}, e)).toBe('cancelled');
    expect(e.download).not.toHaveBeenCalled();
  });

  it('共有の窓を出せない(NotAllowedError)はダウンロードへ倒す', async () => {
    const e = env({ share: vi.fn(async () => Promise.reject(new DOMException('no', 'NotAllowedError'))) });
    expect(await shareOrDownload(NAME, blob, {}, e)).toBe('downloaded');
    expect(e.download).toHaveBeenCalledWith(NAME, blob);
  });

  it('canShare が偽 / API が無い / 共有を先にしない端末は、共有を呼ばずにダウンロード', async () => {
    for (const over of [{ canShare: () => false }, { canShare: undefined }, { share: undefined }, { preferShare: () => false }] as Partial<ShareEnv>[]) {
      const e = env(over);
      const share = e.share;
      expect(await shareOrDownload(NAME, blob, {}, e)).toBe('downloaded');
      if (typeof share === 'function' && 'mock' in share) expect(share).not.toHaveBeenCalled();
      expect(e.download).toHaveBeenCalledTimes(1);
    }
  });

  it('canShare が投げても共有できないと読む', () => {
    expect(canShareFile(new File([blob], NAME), env({ canShare: () => { throw new TypeError('x'); } }))).toBe(false);
  });
});

describe('prefersShareSheet', () => {
  it('iPhone / iPad / Mac は共有を先にする。Windows / Linux の Chrome はしない。Android は指の端末のときだけ', () => {
    expect(prefersShareSheet('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', true)).toBe(true);
    expect(prefersShareSheet('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', false)).toBe(true);
    expect(prefersShareSheet('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', false)).toBe(false);
    expect(prefersShareSheet('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', false)).toBe(false);
    expect(prefersShareSheet('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36', true)).toBe(true);
    expect(prefersShareSheet('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', false)).toBe(false);
  });
});
