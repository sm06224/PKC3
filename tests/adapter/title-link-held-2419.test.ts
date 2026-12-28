/** @vitest-environment happy-dom */
/**
 * 🔴 **編集のあいだ持ち越して隠した読む面には「(+N)」を付けない**(#2419 / #2417 の続き)。
 *
 * 編集中、読む面の本文は `data-pkc-held` を付けて隠したまま持ち越す。「(+N)」は CSS の `::after` の字なので、
 * 隠した本文でもその字だけが読み上げに残った(開発版 816dd42 の画面で確認)。見る物:
 * - 編集中は、持ち越した本文のリンクに数の属性が残っている(対照: 除く選択子が要る理由)
 * - 「(+N)」の規則は、持ち越した本文を除く選択子でだけ書かれている(コメントを剥がして規則の行を見る)
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { EntryMeta } from '../../src/core/model/entry-meta';
import { initialState, reduce } from '../../src/adapter/state/app-state';
import { buildShell } from '../../src/adapter/ui/render/shell';
import { DetailRenderer, HELD_ATTR } from '../../src/adapter/ui/render/detail';

const meta = (lid: string, title: string, entryOrder: number): EntryMeta => ({
  lid, title, archetype: 'text', createdAt: null, updatedAt: null, entryOrder,
  status: null, date: null, archived: false, bodyChars: null,
});
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** コメントを剥がした app.css から、`data-pkc-link-others` の `::after` を書く規則の選択子を全部取る。 */
function othersAfterSelectors(): string[] {
  const css = readFileSync('src/styles/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1]!.trim();
    if (sel.includes('data-pkc-link-others') && sel.includes('::after')) out.push(...sel.split(',').map((x) => x.trim()));
  }
  return out;
}

describe('#2419 持ち越した読む面には「(+N)」を付けない', () => {
  it('対照: 編集中は、隠して持ち越した本文のリンクにも数の属性が残る', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    const detail = new DetailRenderer(buildShell(root).detail);
    let s = reduce(initialState, {
      type: 'SYS_BOOTED', cid: 'c1', relations: [],
      metas: [meta('a', '索引', 3), meta('x', '議事録', 1), meta('y', '議事録', 2)],
    }).state;
    s = reduce(s, { type: 'SELECT_ENTRY', lid: 'a' }).state;
    s = reduce(s, { type: 'BODY_LOADED', lid: 'a', body: '[[議事録]]\n' }).state;
    detail.render(s);
    await settle();
    s = reduce(s, { type: 'START_EDIT' }).state;
    detail.render(s);
    await settle();
    const held = root.querySelector(`[${HELD_ATTR}]`);
    expect(held, '編集中に読む面を持ち越していない(この検査の前提が崩れた)').not.toBeNull();
    expect(held!.hasAttribute('data-pkc-prose')).toBe(true);
    expect(held!.querySelector('[data-pkc-link-others]'), '持ち越した本文に数の属性が無い(前提が崩れた)').not.toBeNull();
  });

  it('🔴 「(+N)」の規則は、持ち越した本文を除く選択子でだけ書かれている', () => {
    const sels = othersAfterSelectors();
    expect(sels.length, '「(+N)」の規則が見つからない(空振り)').toBeGreaterThan(0);
    for (const sel of sels) expect(sel, `持ち越した本文を除いていない: ${sel}`).toContain(`:not([${HELD_ATTR}])`);
  });
});
