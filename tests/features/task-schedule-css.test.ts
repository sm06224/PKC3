/**
 * 🔴 **チェックを済みにしても、下の行が動かない**(2026-12-29 実機評価)。
 *
 * 未完了のタスク行の「日時」ボタン(`[data-pkc-task-schedule]`)は、済みにすると外れる。ボタンが行の箱を
 * 押し広げていると、済みの行だけ低くなって下の行が上へ動く(開発版 1440px で約 4px)。
 * 🔑 素の規則で、上下の負の余白(行の箱の計算から外す)と、字の中ほどへの揃え(`middle`)を持つこと。
 * ⚠ happy-dom は描画しないので原文を読む(道具は `tests/helpers/css-blocks.ts` の 1 本)。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blocksFor, stripComments, withoutMedia } from '../helpers/css-blocks';

const css = withoutMedia(stripComments(readFileSync(join(__dirname, '../../src/styles/app.css'), 'utf-8')));

describe('タスク行の「日時」ボタンは行の高さを変えない', () => {
  const rule = blocksFor(css, '[data-pkc-task-schedule]').join('\n');

  it('空振り防止: 素の規則が読めている(inline-flex のボタン)', () => {
    expect(rule).toMatch(/display:\s*inline-flex/);
  });

  it('🔴 上下の負の余白で、行の箱を押し広げない', () => {
    expect(rule).toMatch(/margin-block:\s*-0\.5em/);
  });

  it('🔴 字の中ほどに揃える(baseline のままだと、絵の下がりで行が高くなる)', () => {
    expect(rule).toMatch(/vertical-align:\s*middle/);
    expect(rule).not.toMatch(/vertical-align:\s*baseline/);
  });
});
