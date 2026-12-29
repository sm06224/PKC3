/**
 * 🔴 **スマホ幅の畳んだお知らせは、タブの行と「本文ごと探す」の欄を覆わない**(2026-12-29 の改善ループ)。
 *
 * 開発版を幅 500px で開くと、畳んだお知らせのバーが本文のセルの上端に重なり、上端に在るタブの行と
 * 探す欄が隠れていた ── お知らせを閉じるまで探すこともタブを替えることもできない。
 * 🔑 本文のセル(`detail`)に重ねるのは「詳しく見る」を開いたときだけ(user 裁定 2026-09-02「全画面でだせばいいじゃん」)。
 *   畳んでいる間は版面の `announce` の行(下の端)に置く。
 * ⚠ happy-dom は描画しないので原文を読む(道具は `tests/helpers/css-blocks.ts` の 1 本)。
 *   実際の重なりは `tests/smoke/phone.smoke.spec.ts` が `elementFromPoint` で見る。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blocksFor, stripComments, withoutMedia } from '../helpers/css-blocks';

const css = withoutMedia(stripComments(readFileSync(join(__dirname, '../../src/styles/app.css'), 'utf-8')));
const PHONE = "[data-pkc-region='shell'][data-pkc-layout='phone'] [data-pkc-region='announce']";

describe('スマホ幅のお知らせの置き場所', () => {
  it('🔴 開いたときだけ本文のセルいっぱいに重ねる', () => {
    const open = blocksFor(css, `${PHONE}[data-pkc-announce-expanded='true']`).join('\n');
    expect(open, '空振り防止: 開いたときの規則が読めていない').toMatch(/grid-area:\s*detail/);
    expect(open).toMatch(/max-height:\s*none/);
    expect(open).toMatch(/z-index:\s*2/);
  });

  it('🔴 開き具合を問わない規則・畳んだときの規則は、本文のセルへ移さない', () => {
    const any = [
      ...blocksFor(css, PHONE),
      ...blocksFor(css, `${PHONE}[data-pkc-announce-expanded='false']`),
    ].join('\n');
    expect(any, '畳んだバーが本文の上端(タブの行・探す欄)に重なる').not.toMatch(/grid-area:\s*detail/);
  });

  it('空振り防止: 畳んだときに置く `announce` の行がスマホの版面に在る', () => {
    const shell = blocksFor(css, "[data-pkc-region='shell'][data-pkc-layout='phone']").join('\n');
    expect(shell).toMatch(/grid-template-areas:[^;]*'announce'/);
  });
});
