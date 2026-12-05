/** @vitest-environment happy-dom */
/**
 * #1467: 焼いた図を `<img>` に差し替えるとき、**読み込み前でも場所が決まる**ように縦横を持たせる。
 *
 * 🔴 実ブラウザで起きていたこと ── 読み込み前の `<img>` は高さが決まらず、差し替えた瞬間に器が縮む
 *   (52px → 19px → 143px)。下の図が 33px 上がって 1 コマだけ画面に入り、「見えた図」として、
 *   打っている間に焼き始めていた(`tests/smoke/mermaid.smoke.spec.ts` の #1467 が常に落ちていた)。
 * ⚠ ここは大きさを読む所と、属性を書く所だけを見る。縮まないこと自体は smoke が実レイアウトで見る
 *   (happy-dom は配置を持たない)。
 */
import { describe, expect, it } from 'vitest';
import {
  PNG_SIZE_HEAD_BYTES,
  pngSizeOf,
  readPngSize,
  reserveImageBox,
} from '../../src/adapter/ui/render/png-size';

/** 署名 + IHDR の先頭(幅・高さまで)。⚠ 実装の定数を借りず、仕様の値を直に書く。 */
function head(width: number, height: number, extra = 0): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24 + extra);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0); // \x89PNG\r\n\x1a\n
  bytes.set([0, 0, 0, 13], 8); // IHDR の長さ
  bytes.set([73, 72, 68, 82], 12); // 'IHDR'
  const v = new DataView(bytes.buffer);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return bytes;
}

describe('PNG の大きさを先頭から読む', () => {
  it('🔴 幅と高さを読む(ビッグエンディアン。256 を超える値で桁の取り違えが出る)', () => {
    expect(pngSizeOf(head(1376, 286))).toEqual({ width: 1376, height: 286 });
    expect(pngSizeOf(head(1, 70000))).toEqual({ width: 1, height: 70000 });
  });

  it('⚠ 要る長さは 24 バイト(署名 8 + 長さ 4 + IHDR 4 + 幅 4 + 高さ 4)', () => {
    expect(PNG_SIZE_HEAD_BYTES).toBe(24);
    expect(pngSizeOf(head(640, 200).slice(0, 23)), '足りないのに読んでいる').toBeNull();
    expect(pngSizeOf(head(640, 200, 100)), '後ろが続いていると読めない').toEqual({ width: 640, height: 200 });
  });

  it('🔴 PNG でない物・壊れた物は null(呼ぶ側は今までどおり置く)', () => {
    expect(pngSizeOf(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    // ⚠ 署名は 8 バイト全部を見る(頭の数バイトだけ合っている物を通さない)
    for (let i = 0; i < 8; i++) {
      const badSig = head(640, 200);
      badSig[i] = badSig[i]! ^ 0x01;
      expect(pngSizeOf(badSig), `署名の ${i} バイト目が違うのに読んでいる`).toBeNull();
    }
    const notIhdr = head(640, 200);
    notIhdr[12] = 0x74; // 'tHDR'
    expect(pngSizeOf(notIhdr), '最初のチャンクが IHDR でないのに読んでいる').toBeNull();
    expect(pngSizeOf(head(0, 200)), '幅 0 を通している').toBeNull();
    expect(pngSizeOf(head(640, 0)), '高さ 0 を通している').toBeNull();
  });

  it('⚠ 配列の途中から始まる view でも、自分の先頭から読む', () => {
    const padded = new Uint8Array(40);
    padded.set(head(800, 120), 16);
    expect(pngSizeOf(padded.subarray(16))).toEqual({ width: 800, height: 120 });
  });

  it('🔴 Blob からは先頭だけを読む(全体を読み込まない)', async () => {
    const blob = new Blob([head(1376, 286, 5000)], { type: 'image/png' });
    const sliced: [number | undefined, number | undefined][] = [];
    const real = blob.slice.bind(blob);
    blob.slice = (start?: number, end?: number, type?: string) => {
      sliced.push([start, end]);
      return real(start, end, type);
    };
    expect(await readPngSize(blob)).toEqual({ width: 1376, height: 286 });
    expect(sliced, '先頭 24 バイト以外を読んでいる').toEqual([[0, 24]]);
  });

  it('⚠ PNG でない Blob・読めない Blob は null(投げない)', async () => {
    expect(await readPngSize(new Blob(['png'], { type: 'image/png' }))).toBeNull();
    const broken = {
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error('read failed')) }),
    } as unknown as Blob;
    expect(await readPngSize(broken)).toBeNull();
  });
});

describe('`<img>` に縦横を持たせる', () => {
  it('🔴 置く幅(CSS px)に合わせて書く ── 焼いた画素数(dpr 倍)ではない', () => {
    const img = document.createElement('img');
    // dpr 2 で焼いた 1376×286 を、688px 幅で置く
    reserveImageBox(img, 688, { width: 1376, height: 286 });
    expect(img.getAttribute('width')).toBe('688');
    expect(img.getAttribute('height')).toBe('143');
  });

  it('⚠ 端数は整数に丸め、1 未満にしない', () => {
    const img = document.createElement('img');
    reserveImageBox(img, 123.4, { width: 1000, height: 3 });
    expect(img.getAttribute('width')).toBe('123');
    expect(img.getAttribute('height')).toBe('1');
    // 切り捨てではなく四捨五入(幅 123.6 → 124、高さ 124 × 3 / 8 = 46.5 → 47)
    const up = document.createElement('img');
    reserveImageBox(up, 123.6, { width: 8, height: 3 });
    expect([up.getAttribute('width'), up.getAttribute('height')]).toEqual(['124', '47']);
    // 1px に満たない幅でも 0 を書かない(0 は「大きさなし」になり、場所が確保されない)
    const tiny = document.createElement('img');
    reserveImageBox(tiny, 0.4, { width: 2, height: 1 });
    expect([tiny.getAttribute('width'), tiny.getAttribute('height')]).toEqual(['1', '1']);
  });

  it('⚠ `style` には触らない(見た目の大きさを決めるのは呼ぶ側)', () => {
    const img = document.createElement('img');
    img.style.width = '320px';
    img.style.height = 'auto';
    reserveImageBox(img, 320, { width: 640, height: 200 });
    expect(img.style.width).toBe('320px');
    expect(img.style.height).toBe('auto');
  });

  it('🔴 大きさが読めなかったとき・幅が決まらないときは何も書かない', () => {
    const img = document.createElement('img');
    reserveImageBox(img, 320, null);
    reserveImageBox(img, 0, { width: 640, height: 200 });
    reserveImageBox(img, Number.NaN, { width: 640, height: 200 });
    expect(img.hasAttribute('width')).toBe(false);
    expect(img.hasAttribute('height')).toBe(false);
  });
});
