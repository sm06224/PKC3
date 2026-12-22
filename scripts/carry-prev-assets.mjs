#!/usr/bin/env node
/**
 * 配備の直後に、**1 つ前の世代の hash つき資産**を新しい `/dev/` に残す(#2214 の 3 案目)。
 *
 * 🔴 起きていたこと: GitHub Pages の配備は**サイト全体の差し替え**である。
 * 配備の瞬間に古い `index.html`(または古い Service Worker の precache)を
 * 掴んだままのタブは、`assets/storage-worker-<古いhash>.js` のような
 * **もう配られていない名前**を取りに行き、404 で「storage worker error: load failed」
 * になって起動が止まる。1・2 案目(#2215)は「失敗したら新しい版へ乗り換える」
 * 後始末であり、これは**そもそも落ちない**ための手当てである。
 *
 * 🔑 やること: いま配られている `/dev/precache.json` を読み、そこに載っている
 * `./assets/*` のうち**新しいビルドに無いもの**だけを取ってきて置く。
 *   - **1 世代だけ**: 新しいビルドの `precache.json` は build 時に作られるので、
 *     ここで足した古い資産は載らない ── 次の配備では運ばれず、溜まり続けない。
 *   - **ベストエフォート**: 取れなくても配備は止めない(呼ぶ step は
 *     `continue-on-error`、この script も取れない物は飛ばして 0 で終わる)。
 *   - **名前の門**: `./assets/` 直下の、英数字と `._-` だけの名前に限る
 *     (外のサイトの JSON を信じて任意の path へ書かない)。
 *
 * 使い方(`pages.yml` から):
 *   node scripts/carry-prev-assets.mjs <配備中の /dev/ の URL> <_site/dev>
 *
 * ⚠ 判断は `pickCarry` と `carry` に閉じてあり、`tests/carry-prev-assets.test.ts` が
 *   偽の `fetch` で全経路を走らせる(workflow の中に判断を書かない)。
 */
/* global AbortSignal */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 運ぶ物の上限(本数)。今の precache の資産は 130 本ほど。 */
export const MAX_FILES = 400;
/** 運ぶ物の上限(合計バイト)。今の precache の資産は 25 MB ほど。 */
export const MAX_BYTES = 200 * 1024 * 1024;
/** 1 本あたりの待ち時間。 */
export const FETCH_TIMEOUT_MS = 30_000;

const NAME = /^\.\/assets\/([A-Za-z0-9_][A-Za-z0-9_.-]*)$/;

/**
 * precache.json の中身から、運ぶべき資産の名前(`assets/` からの相対名)を選ぶ。
 * @param {unknown} list 配備中の precache.json を JSON.parse した物
 * @param {(name: string) => boolean} has 新しいビルドに同じ名前が在るか
 * @returns {string[]}
 */
export function pickCarry(list, has) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const m = NAME.exec(entry);
    if (!m) continue;
    const name = m[1];
    if (name.includes('..') || seen.has(name)) continue;
    seen.add(name);
    if (has(name)) continue;
    out.push(name);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

/**
 * @param {{ base: string, dir: string, fetchImpl?: typeof fetch,
 *   has?: (name: string) => boolean, write?: (name: string, bytes: Uint8Array) => void,
 *   log?: (line: string) => void }} opts
 * @returns {Promise<{ carried: string[], skipped: string[], reason?: string }>}
 */
export async function carry(opts) {
  const base = opts.base.replace(/\/+$/, '');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const assetsDir = join(opts.dir, 'assets');
  const has = opts.has ?? ((name) => existsSync(join(assetsDir, name)));
  const write =
    opts.write ??
    ((name, bytes) => {
      mkdirSync(assetsDir, { recursive: true });
      writeFileSync(join(assetsDir, name), bytes);
    });
  const log = opts.log ?? ((line) => console.log(line));

  let list;
  try {
    const res = await fetchImpl(`${base}/precache.json`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return { carried: [], skipped: [], reason: `precache.json が取れない(HTTP ${res.status})` };
    list = JSON.parse(await res.text());
  } catch (e) {
    return { carried: [], skipped: [], reason: `precache.json が読めない(${e instanceof Error ? e.message : String(e)})` };
  }
  if (!Array.isArray(list)) return { carried: [], skipped: [], reason: 'precache.json が配列ではない' };

  const carried = [];
  const skipped = [];
  let total = 0;
  for (const name of pickCarry(list, has)) {
    try {
      const res = await fetchImpl(`${base}/assets/${name}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) {
        skipped.push(name);
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (total + bytes.byteLength > MAX_BYTES) {
        skipped.push(name);
        continue;
      }
      total += bytes.byteLength;
      write(name, bytes);
      carried.push(name);
    } catch {
      skipped.push(name);
    }
  }
  log(`1 つ前の世代の資産: ${carried.length} 本を残した(${(total / 1024 / 1024).toFixed(1)} MB)/ 取れなかった ${skipped.length} 本`);
  return { carried, skipped };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [base, dir] = process.argv.slice(2);
  if (!base || !dir) {
    console.error('使い方: node scripts/carry-prev-assets.mjs <配備中の /dev/ の URL> <_site/dev>');
    process.exit(2);
  }
  const r = await carry({ base, dir });
  if (r.reason) console.log(`::notice::1 つ前の世代の資産は残さなかった: ${r.reason}`);
  else if (r.skipped.length > 0) console.log(`::warning::1 つ前の世代の資産のうち ${r.skipped.length} 本を取れなかった`);
}
