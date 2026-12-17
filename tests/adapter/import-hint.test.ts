/**
 * 🔴 **「取り込む」の入口が、受けられる物を名乗る**(#2216 気づき 4)。
 *
 * ⚠ #2212 で Markdown をフォルダごと固めた zip(PKC3 のバックアップではない zip)を受けるようにしたが、
 *   入口の説明と「取り込めない形式です」の断り文がそれを言っていなかった ── 在るのに見つけられない。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COLLECTION_COMMANDS } from '../../src/adapter/ui/render/commands';

describe('「取り込む」の案内', () => {
  it('🔴 入口の説明が、Markdown の複数選択とフォルダごとの zip を名乗る', () => {
    const imp = COLLECTION_COMMANDS.find((c) => c.action === 'import-file');
    expect(imp, '取り込むの口が消えた(空振り防止)').toBeDefined();
    expect(imp!.title).toContain('Markdown');
    expect(imp!.title, 'フォルダごとの zip を名乗っていない').toMatch(/Markdown[^/]*zip/);
    expect(imp!.title, '階層を保つことを言っていない').toContain('階層');
  });

  it('🔴 「取り込めない形式です」の断り文も、Markdown の zip を受けると言う', () => {
    const src = readFileSync('src/adapter/ui/actions/import-pkc2.ts', 'utf-8');
    const at = src.indexOf('取り込めない形式です');
    expect(at, '断り文が見つからない(空振り防止)').toBeGreaterThan(0);
    const msg = src.slice(at, src.indexOf(');', at));
    expect(msg).toMatch(/Markdown[^。]*zip/);
  });
});
