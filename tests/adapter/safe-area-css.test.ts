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
  });

  it('🔴 status-bar-style は default を明示し、black-translucent を使わない(#2141)', () => {
    const metas = [...html.matchAll(/<meta\s+name="apple-mobile-web-app-status-bar-style"\s+content="([^"]*)"/g)];
    expect(metas.map((m) => m[1])).toEqual(['default']);
    // ⚠ black-translucent は字が常に白 ── 明るい配色でステータスバーの字が読めなくなり、ぼかしも誘発する
    expect(html).not.toMatch(/black-translucent/);
  });

  it('🔴 上端のセーフエリアに固定の不透明な板を敷く(#2141。縁の無い端末では高さ 0)', () => {
    const plate = blocksFor(css, 'body::before').join(';');
    expect(plate).toMatch(/position:\s*fixed/);
    expect(plate).toMatch(/top:\s*0[;\s]/);
    expect(plate).toMatch(/left:\s*0[;\s]/);
    expect(plate).toMatch(/right:\s*0[;\s]/);
    expect(plate).toMatch(/height:\s*var\(--pkc-safe-top\)/);
    expect(plate).toMatch(/background:\s*var\(--bg\)/);
    expect(plate).toMatch(/pointer-events:\s*none/);
    // 版面より上・メニュー(60)より下
    const z = Number(plate.match(/z-index:\s*(\d+)/)?.[1]);
    expect(z).toBeGreaterThan(20);
    expect(z).toBeLessThan(60);
    // 印刷では消す(`@media print` の中の body::before)
    const print = [...css.matchAll(/@media print\s*\{([\s\S]*?\})\s*\}/g)].map((m) => m[1]).join('\n');
    expect(print).toMatch(/body::before\s*\{\s*display:\s*none;?\s*\}/);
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
