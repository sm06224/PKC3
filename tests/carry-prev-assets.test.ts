/**
 * 配備の直後に 1 つ前の世代の hash つき資産を残す(#2214 の 3 案目)。
 *
 * 🔑 `scripts/carry-prev-assets.mjs` の判断(何を運ぶか / 取れないときにどうするか)を
 *   偽の `fetch` で全経路走らせ、`pages.yml` がそれを**検品の後・配備の前**に
 *   **配備を止めない形**で呼んでいることを pin する。
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error -- CI script 群は素の .mjs(ビルド対象外)
import { carry, MAX_BYTES, MAX_FILES, pickCarry } from '../scripts/carry-prev-assets.mjs';

const BASE = 'https://example.test/PKC3/dev/';

/** URL → 本文 の表から偽の fetch を作る(表に無い URL は 404)。 */
function fakeFetch(table: Record<string, string | Uint8Array | Error>) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(url);
    const v = table[url];
    if (v instanceof Error) throw v;
    if (v === undefined) return new Response('nope', { status: 404 });
    return new Response(v as BodyInit, { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('pickCarry: 運ぶ物の選び方', () => {
  it('新しいビルドに無い ./assets/ 直下の物だけを選ぶ', () => {
    const list = ['./index.html', './assets/a-OLD.js', './assets/b-SAME.js', './pdf/host.html', './sw.js'];
    expect(pickCarry(list, (n: string) => n === 'b-SAME.js')).toEqual(['a-OLD.js']);
  });

  it('🔴 外のサイトの JSON を信じて任意の path へ書かない(.. / 下の階層 / 先頭の . / 絶対 path)', () => {
    const list = [
      './assets/../index.html',
      './assets/sub/x.js',
      './assets/.hidden',
      '/assets/abs.js',
      'assets/no-dot.js',
      './assets/x..y.js',
      './assets/ok-1_A.b.js',
    ];
    expect(pickCarry(list, () => false)).toEqual(['ok-1_A.b.js']);
  });

  it('配列でない / 文字列でない要素 / 重複は捨てる', () => {
    expect(pickCarry({ a: 1 }, () => false)).toEqual([]);
    expect(pickCarry([1, null, './assets/a.js', './assets/a.js'], () => false)).toEqual(['a.js']);
  });

  it('本数の上限で止まる', () => {
    const list = Array.from({ length: MAX_FILES + 50 }, (_, i) => `./assets/f${i}.js`);
    expect(pickCarry(list, () => false)).toHaveLength(MAX_FILES);
  });
});

describe('carry: 取ってきて置く', () => {
  it('🔴 新しいビルドに無い物だけを取り、assets/ に書く(本物の dir で)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkc3-carry-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'keep-NEW.js'), 'new');
    const { impl, calls } = fakeFetch({
      'https://example.test/PKC3/dev/precache.json': JSON.stringify(['./index.html', './assets/keep-NEW.js', './assets/storage-worker-OLD.js']),
      'https://example.test/PKC3/dev/assets/storage-worker-OLD.js': 'old worker',
    });
    const r = await carry({ base: BASE, dir, fetchImpl: impl, log: () => {} });
    expect(r).toEqual({ carried: ['storage-worker-OLD.js'], skipped: [] });
    expect(readdirSync(join(dir, 'assets')).sort()).toEqual(['keep-NEW.js', 'storage-worker-OLD.js']);
    expect(readFileSync(join(dir, 'assets', 'storage-worker-OLD.js'), 'utf-8')).toBe('old worker');
    // 新しいビルドに在る物は取りに行かない・上書きしない
    expect(readFileSync(join(dir, 'assets', 'keep-NEW.js'), 'utf-8')).toBe('new');
    expect(calls).not.toContain('https://example.test/PKC3/dev/assets/keep-NEW.js');
  });

  it('precache.json が無い(初回・404)ときは何も書かず、理由を返す', async () => {
    const writes: string[] = [];
    const { impl } = fakeFetch({});
    const r = await carry({ base: BASE, dir: '/nowhere', fetchImpl: impl, has: () => false, write: (n: string) => writes.push(n), log: () => {} });
    expect(r.carried).toEqual([]);
    expect(r.reason).toContain('404');
    expect(writes).toEqual([]);
  });

  it('precache.json が壊れている / 通信が落ちる ときも投げずに理由を返す', async () => {
    for (const body of ['{not json', new Error('ECONNRESET')]) {
      const { impl } = fakeFetch({ 'https://example.test/PKC3/dev/precache.json': body });
      const r = await carry({ base: BASE, dir: '/nowhere', fetchImpl: impl, has: () => false, write: () => {}, log: () => {} });
      expect(r.carried).toEqual([]);
      expect(r.reason).toBeTruthy();
    }
  });

  it('🔴 1 本が取れなくても、残りは運ぶ(配備は止めない)', async () => {
    const writes: string[] = [];
    const { impl } = fakeFetch({
      'https://example.test/PKC3/dev/precache.json': JSON.stringify(['./assets/a.js', './assets/b.js', './assets/c.js']),
      'https://example.test/PKC3/dev/assets/a.js': 'a',
      'https://example.test/PKC3/dev/assets/b.js': new Error('timeout'),
    });
    const r = await carry({ base: BASE, dir: '/nowhere', fetchImpl: impl, has: () => false, write: (n: string) => writes.push(n), log: () => {} });
    expect(r.carried).toEqual(['a.js']);
    expect(r.skipped).toEqual(['b.js', 'c.js']);
    expect(writes).toEqual(['a.js']);
  });

  it('合計の上限を超える物は書かない', async () => {
    const big = new Uint8Array(MAX_BYTES - 10);
    const { impl } = fakeFetch({
      'https://example.test/PKC3/dev/precache.json': JSON.stringify(['./assets/big.wasm', './assets/more.js']),
      'https://example.test/PKC3/dev/assets/big.wasm': big,
      'https://example.test/PKC3/dev/assets/more.js': new Uint8Array(100),
    });
    const r = await carry({ base: BASE, dir: '/nowhere', fetchImpl: impl, has: () => false, write: () => {}, log: () => {} });
    expect(r.carried).toEqual(['big.wasm']);
    expect(r.skipped).toEqual(['more.js']);
  });
});

describe('pages.yml: 呼び方', () => {
  const lines = readFileSync('.github/workflows/pages.yml', 'utf-8').split('\n');
  const at = lines.findIndex((l) => l.trim() === 'id: carry_prev');
  const step: string[] = [];
  if (at >= 0) {
    for (let i = at; i < lines.length && !/^ {6}- /.test(lines[i]!); i++) step.push(lines[i]!);
  }
  const code = step.filter((l) => !l.trim().startsWith('#'));

  it('空振り防止: step が 1 つだけ在り、本文が取れている', () => {
    expect(lines.filter((l) => l.trim() === 'id: carry_prev')).toHaveLength(1);
    expect(code.length).toBeGreaterThan(2);
  });

  it('🔴 取れなくても配備を止めない(continue-on-error)', () => {
    expect(code.map((l) => l.trim())).toContain('continue-on-error: true');
  });

  it('🔴 dev の検品と _site/dev への写しの「後」、Pages の artifact の「前」に在る', () => {
    const check = lines.findIndex((l) => /node scripts\/check-dist\.mjs dev\b/.test(l));
    const copy = lines.findIndex((l) => l.trim() === 'cp -r dist/. _site/dev/');
    const upload = lines.findIndex((l) => /uses: actions\/upload-pages-artifact@/.test(l));
    expect(check).toBeGreaterThan(-1);
    expect(copy).toBeGreaterThan(check);
    expect(at).toBeGreaterThan(copy);
    expect(upload).toBeGreaterThan(at);
  });

  it('script を、配備中の /dev/ と _site/dev を渡して呼ぶ', () => {
    const run = code.join('\n');
    expect(run).toMatch(/node scripts\/carry-prev-assets\.mjs "https:\/\/\$\{\{ github\.repository_owner \}\}\.github\.io\/\$\{\{ github\.event\.repository\.name \}\}\/dev\/" _site\/dev/);
  });
});
