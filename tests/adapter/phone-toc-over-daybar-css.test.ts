/**
 * 🔴 **スマホ幅の日付ノートで目次を開くと、目次の頭(「目次」と「閉じる」)が 2 段目のバーに隠れない**(2026-12-29 の改善ループ)。
 *
 * 上部のバー(`phone-bar`、z 1)と、本文の面の中の sticky な 2 段目のバー(`detail-bar-slot`、z 1)は同じ重なりの段に居て、
 * DOM で後ろの 2 段目が上に描かれる。上部のバーから下へ開く目次の吹き出しは、頭が 2 段目のバーの下へ潜っていた。
 * 🔑 目次を開いている間だけ、上部のバーを 2 段目のバーより上(z 3)へ出す。常に上げると、上部のバーより上に出るはずの
 *   お知らせの全画面(z 2)を突き抜けるので、上げるのは開いている間だけ。
 * ⚠ happy-dom は描画しないので原文を読む。実際に押せるかは `tests/smoke/phone.smoke.spec.ts` が `elementFromPoint` で見る。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blocksFor, stripComments, withoutMedia } from '../helpers/css-blocks';

const css = withoutMedia(stripComments(readFileSync(join(__dirname, '../../src/styles/app.css'), 'utf-8')));
const zOf = (decls: string): number => Number(/z-index:\s*(\d+)/.exec(decls)?.[1] ?? NaN);
const OPEN = ":has(.pkc-quick-toc-popover:not([hidden]))";

describe('目次を開いている間の上部のバーの重なり順', () => {
  for (const layout of ['phone', 'tablet'] as const) {
    const bar = `[data-pkc-region='shell'][data-pkc-layout='${layout}'] [data-pkc-region='phone-bar']`;
    it(`🔴 ${layout}: 開いている間は 2 段目のバーとお知らせの全画面より上`, () => {
      const open = zOf(blocksFor(css, `${bar}${OPEN}`).join('\n'));
      const slot = zOf(blocksFor(css, "[data-pkc-field='detail-bar-slot']").join('\n'));
      const announce = zOf(
        blocksFor(css, "[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-region='announce'][data-pkc-announce-expanded='true']")
          .concat(blocksFor(css, "[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-region='announce']"))
          .join('\n'),
      );
      expect(Number.isFinite(slot), '空振り防止: 2 段目のバーの z-index が読めない').toBe(true);
      expect(open, '目次を開いても上部のバーが 2 段目のバーの下のまま').toBeGreaterThan(slot);
      expect(Number.isFinite(announce), '空振り防止: お知らせの全画面の z-index が読めない').toBe(true);
      expect(open).toBeGreaterThan(announce);
    });

    it(`🔴 ${layout}: 閉じている間は今までどおり(お知らせの全画面を突き抜けない)`, () => {
      const closed = zOf(blocksFor(css, bar).join('\n'));
      expect(Number.isFinite(closed), '空振り防止: 上部のバーの z-index が読めない').toBe(true);
      expect(closed).toBeLessThanOrEqual(2);
    });
  }
});
