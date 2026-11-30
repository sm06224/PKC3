/** @vitest-environment happy-dom */
/**
 * 🔴 **iPhone の縁(セーフエリア)を避けて版面を組む**(#2136)。
 *
 * 実寸(縁に被らない / 縁の無い端末で 1px も動かない)は `phone.smoke.spec.ts` / `layout.smoke.spec.ts` が測る。
 * ここは**配線**を見る:① `index.html` が `viewport-fit=cover` を持つ(無いと `env()` が常に 0 で、smoke の差し込みだけ通る)
 * ② `env(safe-area-inset-*)` を読むのは `:root` の 4 変数だけ(正本 1 か所)③ 縁を避ける規則は変数を読む
 * ④ 右クリックのメニューの JS は root の余白(= 変数)を読み、縁の無い環境では 0。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { blocksFor, stripComments } from '../helpers/css-blocks';
import { safeInsetsOf } from '../../src/adapter/ui/render/context-menu';

const css = stripComments(readFileSync('src/styles/app.css', 'utf-8'));
const html = readFileSync('index.html', 'utf-8').replace(/<!--[\s\S]*?-->/g, '');
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const PAD = 'padding: var(--pkc-safe-top) var(--pkc-safe-right) var(--pkc-safe-bottom) var(--pkc-safe-left)';

describe('iPhone の縁(#2136)', () => {
  it('🔴 index.html の viewport が viewport-fit=cover を持つ(コメントの中ではなく meta に)', () => {
    const meta = html.match(/<meta\s+name="viewport"\s+content="([^"]*)"/);
    expect(meta, 'viewport の meta が無い').not.toBeNull();
    expect((meta?.[1] ?? '').split(',').map((t) => t.trim())).toEqual([
      'width=device-width',
      'initial-scale=1',
      'viewport-fit=cover',
    ]);
    // ⚠ black-translucent は字が常に白 ── 明るい配色でステータスバーの字が読めなくなる
    expect(html).not.toMatch(/apple-mobile-web-app-status-bar-style/);
  });

  it('🔴 env(safe-area-inset-*) を読むのは :root の 4 変数だけ(既定 0px)', () => {
    const uses = css.match(/env\(safe-area-inset-[a-z]+[^)]*\)/g) ?? [];
    expect(uses).toEqual(SIDES.map((s) => `env(safe-area-inset-${s}, 0px)`));
    const root = blocksFor(css, ':root').join(';');
    for (const s of SIDES) expect(root).toContain(`--pkc-safe-${s}: env(safe-area-inset-${s}, 0px)`);
  });

  it('🔴 版面の root と、縁まで広がる面は 4 辺の変数を余白に持つ', () => {
    for (const sel of ["[data-pkc-slot='root'][data-pkc-shell]", '.pkc-lightbox-overlay', '.pkc-chart-popout']) {
      expect(blocksFor(css, sel).join(';'), sel).toContain(PAD);
    }
    // 縁の領域に白い帯・黒い帯を出さない(地の色を敷く)
    expect(blocksFor(css, 'html').join(';')).toMatch(/background:\s*var\(--bg\)/);
  });

  it('🔴 メニューと印刷の設定の高さは、上下の縁の分を引く', () => {
    for (const sel of ["[data-pkc-region='context-menu']", "[data-pkc-region='page-setup-panel']"]) {
      expect(blocksFor(css, sel).join(';'), sel).toContain(
        'max-height: calc(100dvh - 16px - var(--pkc-safe-top) - var(--pkc-safe-bottom))',
      );
    }
  });

  it('🔴 safeInsetsOf: shell の root の計算済みの余白を読み、それ以外は 0', () => {
    const root = document.createElement('div');
    document.body.append(root);
    expect(safeInsetsOf(root)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    root.setAttribute('data-pkc-shell', '');
    root.style.padding = '59px 3px 34px 4px';
    expect(safeInsetsOf(root)).toEqual({ top: 59, right: 3, bottom: 34, left: 4 });
    root.style.padding = '0px';
    expect(safeInsetsOf(root)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    root.remove();
  });
});
