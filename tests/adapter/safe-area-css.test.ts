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
import { blocksFor, stripComments, withoutMedia } from '../helpers/css-blocks';
import { safeInsetsOf } from '../../src/adapter/ui/render/context-menu';
import { IOS_STANDALONE_ATTR } from '../../src/adapter/ui/render/standalone';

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

  it('🔴 env(safe-area-inset-*) を読むのは :root の 4 変数だけ(既定 0px。上は縁の値 `--pkc-safe-top-edge` を経る)', () => {
    const uses = css.match(/env\(safe-area-inset-[a-z]+[^)]*\)/g) ?? [];
    expect(uses).toEqual(SIDES.map((s) => `env(safe-area-inset-${s}, 0px)`));
    const root = blocksFor(css, ':root').join(';');
    expect(root).toContain('--pkc-safe-top-edge: env(safe-area-inset-top, 0px)');
    // 🔑 既定(印の無い端末)では上の余白 = 縁の値そのもの ── 1px も足さない
    expect(root).toContain('--pkc-safe-top: var(--pkc-safe-top-edge)');
    for (const s of SIDES.filter((x) => x !== 'top')) expect(root).toContain(`--pkc-safe-${s}: env(safe-area-inset-${s}, 0px)`);
  });

  it('🔴 iOS のホーム画面の PWA の縦向きスマホだけ、上端を逃げ幅の分だけ広げる(#2141。数は 1 か所・@media を使わない)', () => {
    const root = blocksFor(css, ':root').join(';');
    expect(root).toMatch(/--pkc-ios-pwa-blur-clear:\s*38px/);
    // 逃げ幅の数は :root の 1 か所だけ
    expect(css.match(/--pkc-ios-pwa-blur-clear:/g)?.length).toBe(1);
    // 広げる規則は印の 1 つにだけ掛かる(縁の値 + 逃げ幅)
    const pad = blocksFor(css, ':root[data-pkc-ios-pwa-top-pad]');
    expect(pad).toHaveLength(1);
    expect(pad[0]).toMatch(/--pkc-safe-top:\s*calc\(var\(--pkc-safe-top-edge\) \+ var\(--pkc-ios-pwa-blur-clear\)\)/);
    // ⚠ --pkc-safe-top を書き換える規則は既定と印の 2 つだけ(@media の中で幅や向きを見て書き換えない)
    expect(css.match(/--pkc-safe-top:/g)?.length).toBe(2);
    expect(withoutMedia(css).match(/--pkc-safe-top:/g)?.length, '@media の中で --pkc-safe-top を書き換えている').toBe(2);
    expect(withoutMedia(css).match(/data-pkc-ios-pwa-top-pad/g)?.length).toBe(css.match(/data-pkc-ios-pwa-top-pad/g)?.length);
  });

  it('🔴 index.html の先頭の script が iOS のホーム画面の PWA の印を先に立てる(standalone.ts の写し)', () => {
    expect(html).toContain(
      `if (navigator.standalone === true) document.documentElement.setAttribute('${IOS_STANDALONE_ATTR}', '');`,
    );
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
