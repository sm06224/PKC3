/**
 * 旧仕様の説明が残らないように見張る(#2224)。
 *
 * - マニュアルのレシピ 6(選択同期)は #2222 で「上のフォルダは運ばない」に変わったのに、
 *   手順 4 だけが「上のフォルダだけが一緒に届き」のままだった。同じマニュアルの
 *   「選択同期」の節と同じことを言っているかを見る。
 * - 設定の「本文の置き場所」の説明文は既定を字で書いていた。既定は `DEFAULT_PROSE_ALIGN`
 *   から作るので、原文に既定の名前を直書きしていないかを見る(画面の字は
 *   `tests/adapter/prose-align.test.ts` が見る)。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const manual = readFileSync('docs/manual.md', 'utf-8');

/** `#### レシピ 6:` から次の見出しまで。 */
function recipe6(): string {
  const start = manual.indexOf('#### レシピ 6:');
  expect(start, 'レシピ 6 の見出しが無い').toBeGreaterThanOrEqual(0);
  const rest = manual.slice(start + 1);
  const next = rest.search(/\n#{2,4} /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('旧仕様の説明(#2224)', () => {
  it('レシピ 6 は「上のフォルダは運ばない」と言い、旧仕様の「上のフォルダだけが一緒に届き」を言わない', () => {
    const r6 = recipe6();
    expect(r6).toContain('選択同期');
    expect(r6).not.toContain('上のフォルダだけが一緒に届き');
    expect(r6).toContain('上のフォルダは運びません');
    // 「選択同期」の節も同じことを言っている(片方だけ直した状態を作らない)
    expect(manual.split('上のフォルダは運びません').length - 1).toBeGreaterThanOrEqual(2);
  });

  it('設定の「本文の置き場所」の説明文は既定の名前を直書きしない', () => {
    const src = readFileSync('src/adapter/ui/render/settings/prose-align.ts', 'utf-8');
    // コメントを除いた行だけを見る(コメントの経緯の文で空振りしない)
    const code = src
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|\/\*\*)/.test(l))
      .join('\n');
    expect(code).toContain('buildSettingsNote(');
    expect(code).not.toMatch(/既定は(中央|左)/);
    expect(code).toContain('defaultProseAlignName()');
  });
});
