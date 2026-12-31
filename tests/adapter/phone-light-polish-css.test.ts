/**
 * 🔴 **スマホ幅の見た目の 2 点**(2026-12-29 の改善ループ。開発版を幅 500px で触って見つけた)。
 *
 * 1. 上部のバーで目次のボタンだけ薄い地と枠が付き、隣のアイコン(情報・同期・メッセージ・その他)と形がそろっていなかった。
 *    🔑 スマホの上部のバーでは地と枠を消し、重ねた時と開いている間だけ出す。
 * 2. 本文の左右の余白が PC と同じ 8px(`--s3`)で、字が画面の端すれすれだった。🔑 スマホでは左右だけ `--s4`(12px)。
 * ⚠ happy-dom は描画しないので原文を読む(道具は `tests/helpers/css-blocks.ts` の 1 本)。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blocksFor, stripComments, withoutMedia } from '../helpers/css-blocks';

const css = withoutMedia(stripComments(readFileSync(join(__dirname, '../../src/styles/app.css'), 'utf-8')));
const tokens = readFileSync(join(__dirname, '../../src/styles/tokens.css'), 'utf-8');
const BTN = "[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-region='phone-bar'] .pkc-quick-toc[data-pkc-docked] .pkc-quick-toc-btn";

describe('スマホの上部のバーの目次のボタン', () => {
  it('🔴 ふだんは地も枠も無い(隣のアイコンと同じ形)', () => {
    const rule = blocksFor(css, BTN).join('\n');
    expect(rule).toMatch(/background:\s*transparent/);
    expect(rule).toMatch(/border-color:\s*transparent/);
  });

  it('🔴 重ねた時と開いている間は地と枠が出る(押せる物だと分かる)', () => {
    for (const sel of [`${BTN}:hover`, `${BTN}[aria-expanded='true']`]) {
      const rule = blocksFor(css, sel).join('\n');
      expect(rule, sel).toMatch(/background:\s*var\(--surface-hover\)/);
      expect(rule, sel).toMatch(/border-color:\s*var\(--hairline\)/);
    }
  });
});

describe('スマホの本文の左右の余白', () => {
  it('🔴 左右だけ --s4 に広げる', () => {
    const rule = blocksFor(css, "[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-view-pane='detail']").join('\n');
    expect(rule).toMatch(/padding-inline:\s*var\(--s4\)/);
  });

  it('空振り防止: --s4 は PC の --s3 より広い', () => {
    const px = (name: string): number => Number(new RegExp(`--${name}:\\s*([\\d.]+)rem`).exec(tokens)?.[1] ?? NaN);
    expect(px('s4')).toBeGreaterThan(px('s3'));
    expect(blocksFor(css, "[data-pkc-view-pane='detail']").join('\n')).toMatch(/padding:\s*var\(--s3\)/);
  });
});
