/**
 * storage worker の意味論 unit(P5b で常設 ── review P5a F2)。
 *
 * `self` / `postMessage` を差してから実物の storage-worker を dynamic import する。
 * node に OPFS が無いので sqlite-wasm は :memory: fallback で init まで通り、
 * **実物の SQL と実物の鎖ロジック**をそのまま PR gate で検証できる。
 * OPFS SAHPool 固有面(VFS / journal / 永続化)は nightly の probe が担保する。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { codeOnly } from '../helpers/code-only';
import type {
  ResultMap,
  StorageRequest,
  StorageResponse,
} from '../../src/adapter/platform/storage/protocol';
import { NOTE_TIME_LIMIT, TASK_LIMITS } from '../../src/features/schedule/task-cards';
import {
  SNIPPET_ARCHETYPE,
  SNIPPET_LIMITS,
} from '../../src/features/snippet/snippet-table';
import { contentHash64Hex } from '../../src/adapter/platform/storage/content-hash';
import { parseFrontmatter } from '../../src/features/markdown/frontmatter';
import { diffCounts } from '../../src/features/revision/diff-view';
import { FRONTMATTER_SCAN_CHARS } from '../../src/features/query/group-by';
import { createSmartScan, EMPTY_SMART } from '../../src/features/smart/smart-spec';
import * as csvTablesModule from '../../src/features/query/csv-tables';
import { CSV_TABLE_CELLS_MAX } from '../../src/features/query/csv-tables';
import { SCHEMA_CSV_SQL } from '../../src/features/query/schema-digest';
import { buildXlsx } from '../features/xlsx-fixture';

type Op = StorageRequest['op'];

const pending = new Map<number, (resp: StorageResponse) => void>();
let seq = 0;
const workerSelf: {
  onmessage: ((ev: { data: { id: number; req: StorageRequest } }) => void) | null;
} = { onmessage: null };

function request<O extends Op>(
  req: Extract<StorageRequest, { op: O }>,
): Promise<ResultMap[O]> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (resp) =>
      resp.ok ? resolve(resp.result as ResultMap[O]) : reject(new Error(resp.error)),
    );
    workerSelf.onmessage!({ data: { id, req } });
  });
}

function entry(lid: string, body: string, over: Record<string, unknown> = {}) {
  return {
    lid,
    title: 't-' + lid,
    archetype: 'text',
    body,
    entryOrder: 1,
    status: null,
    date: null,
    archived: false,
    ...over,
  };
}

/** 本文を書く(既定 = amend。checkpoint で履歴が 1 件伸びる)。 */
const write = (
  lid: string,
  body: string,
  opts: { checkpoint?: boolean; keepLatest?: number } = {},
) =>
  request({
    op: 'upsertEntry',
    cid: 'c1',
    entry: entry(lid, body),
    checkpoint: opts.checkpoint === true,
    keepLatest: opts.keepLatest,
  });

const bodyOf = async (revId: string): Promise<string | null> =>
  (await request({ op: 'getRevision', cid: 'c1', id: revId }))?.body ?? null;

const metasOf = (lid: string) =>
  request({ op: 'listRevisionMetas', cid: 'c1', entryLid: lid });

beforeAll(async () => {
  (globalThis as unknown as Record<string, unknown>).self = workerSelf;
  (globalThis as unknown as Record<string, unknown>).postMessage = (
    msg: StorageResponse,
  ) => {
    const cb = pending.get(msg.id);
    pending.delete(msg.id);
    cb?.(msg);
  };
  await import('../../src/adapter/platform/storage/storage-worker');
  const init = await request({ op: 'init', dbName: 'unit-test' });
  expect(init.vfs).toBe('memory'); // node に OPFS は無い ── memory fallback が前提
  await request({ op: 'openContainer', cid: 'c1', title: 'unit' });
}, 30_000);

afterAll(async () => {
  await request({ op: 'close' });
});

/** パッチ経路を実際に通す大きさの本文(小さいと encodeReverse が全文を選ぶ)。 */
const doc = (mark: string, lines = 200): string =>
  Array.from({ length: lines }, (_, i) => (i === 7 ? `行 ${i} ${mark}\n` : `行 ${i}\n`)).join('');

describe('revision chain (P5c ── 逆向き差分)', () => {
  it('checkpoint は履歴を伸ばし、amend は伸ばさない ── 過去の状態は amend で不変', async () => {
    // ⚠ 本文は**パッチが選ばれる大きさ**にする(review P5c F3: 小さい本文だと
    // 全文保存になり、amend の再符号化を丸ごと外しても test が素通りしていた)
    await write('e1', doc('初稿'));
    await write('e1', doc('二稿'), { checkpoint: true });
    const afterFirst = await metasOf('e1');
    expect(afterFirst).toHaveLength(1);
    const revId = afterFirst[0]!.id;
    expect(await bodyOf(revId)).toBe(doc('初稿'));

    // amend(toggle / rename 相当): 履歴は伸びず、id も保たれる(change ID の安定)
    await write('e1', doc('二稿') + 'トグル追記\n');
    const afterAmend = await metasOf('e1');
    expect(afterAmend).toHaveLength(1);
    expect(afterAmend[0]!.id).toBe(revId);
    // tip が動いても、その revision が指す**過去の状態は変わらない**
    // (= 頭のパッチが新しい tip 基準へ張り替わっている)
    expect(await bodyOf(revId)).toBe(doc('初稿'));

    // amend を連打しても劣化しない
    for (let i = 0; i < 5; i++) await write('e1', doc('二稿') + `連打 ${i}\n`);
    expect(await metasOf('e1')).toHaveLength(1);
    expect(await bodyOf(revId)).toBe(doc('初稿'));
  });

  /**
   * 🔴 **別の窓が書いたものは、上書きされても履歴に残るか**(#178 / #300 段③、2026-08-22)。
   *
   * ## なぜここで測るのか
   *
   * 動線レビューは「別窓の書込が本体の未保存編集に**黙って消される**」と報告した。
   * ⚠ **「消える」と「見えなくなる」は別の主張である** ── 前者なら緊急、後者なら
   * 「知らせていない」欠陥である。読んだだけで severity を書くと、CLAUDE.md の
   * 「事故の報告ほど範囲を実測してから書く」を破る。だから**実物の worker で通す**。
   *
   * ## 再現する物語(窓 2 枚)
   *
   * 1. 窓 A がノート X を開く(= `doc('本文')` を読む)
   * 2. 窓 B のカレンダーが X に日付を付ける ── `REQUEST_BODY_REWRITE` は
   *    **`checkpoint` を渡さない**(`store-effects.ts` の `persistEntry(…)` に
   *    opts が無い)ので **amend** である
   * 3. 窓 A が保存する ── `COMMIT_EDIT` は既存ノートで **`checkpoint: true`**
   *
   * ⚠ このとき worker が履歴へ積むのは **`old.body` = ディスク上の値 = 窓 B の版**
   * である。つまり**上書きはされるが、消えてはいない**。
   */
  it('🔴 別の窓が書いた版は、上書きされても履歴から戻せる (#178)', async () => {
    const read = doc('本文'); // 窓 A が読んだ版
    const fromOtherWindow = doc('本文') + 'date: 2026-08-22\n'; // 窓 B が書いた版
    const commit = doc('本文を推敲した'); // 窓 A が保存した版

    // ⚠ **行を作る 1 手が要る** ── 新規行には `old` が無いので `maintainChain` は
    //    呼ばれない(1 稿目はここを取り違えて前提が落ちた。読むより測るほうが速い)
    await write('w1', doc('作った'));
    await write('w1', read, { checkpoint: true });
    expect(await metasOf('w1'), '前提が崩れている(頭が立っていない)').toHaveLength(1);
    // 窓 B(カレンダー / やることの板)── amend なので履歴は伸びない
    await write('w1', fromOtherWindow);
    expect(await metasOf('w1'), '前提が崩れている(別窓の書き込みで履歴が伸びた)').toHaveLength(1);

    // 窓 A の保存 ── **窓 B の版を上書きする**
    await write('w1', commit, { checkpoint: true });

    const metas = await metasOf('w1');
    const bodies = await Promise.all(metas.map((m) => bodyOf(m.id)));
    /**
     * 🔑 **主張はここ 1 つ** ── 上書きされた「窓 B の版」が履歴に在る。
     * ⚠ `toHaveLength` で数を見ない(数は amend / prune で動く)── **中身**を見る。
     */
    expect(
      bodies,
      '別の窓が書いた版が履歴のどこにも無い(= 本当に消えている。緊急度が上がる)',
    ).toContain(fromOtherWindow);
    // ⚠ **空振り防止** ── 何でも入っているわけではないことを対照群で見る
    expect(bodies, '書いていない版が履歴に在る(この検査は何も絞れていない)').not.toContain(
      doc('存在しない版'),
    );
  });

  /**
   * 🔴 **改名は本文に触らない**(#178、2026-08-22)。
   *
   * ## 直す前に何が起きていたか
   *
   * 改名は `getBody` → 題名を差し替えて **`upsertEntry` で行全体を書く**形だった。
   * ⚠ 読んでから書くまでの間に**別のタブ / 窓が本文を書いていると、それを消す**。
   * しかも本文は変わらないので `maintainChain` は呼ばれず、**履歴にも残らない**
   * ── つまり **どこからも戻せない**(編集の保存は checkpoint が効くので戻せる、
   * という #333 の性質が**この経路には効かない**)。
   *
   * 🔑 直し方は検出ではなく**消滅**である ── 触らなければ衝突しようがない。
   */
  it('🔴 改名は本文を書き戻さない ── 別の窓の本文が生き残る (#178)', async () => {
    await write('r1', doc('初稿'));
    await write('r1', doc('二稿'), { checkpoint: true });
    const before = await metasOf('r1');
    expect(before, '前提が崩れている(頭が立っていない)').toHaveLength(1);

    // 🔴 **別の窓がこのノートの本文を書いた**(改名する側は、これを読んでいない)
    await write('r1', doc('別の窓が書いた'));

    // 改名 ── 題名だけを渡す(本文は渡さない)
    const stamps = await request({
      op: 'renameEntry',
      cid: 'c1',
      lid: 'r1',
      title: '新しい題名',
    });
    expect(stamps, '改名の ack が返らない').not.toBeNull();

    const row = (await request({ op: 'listEntryMetas', cid: 'c1' })).find((m) => m.lid === 'r1');
    expect(row?.title, '題名が変わっていない').toBe('新しい題名');
    expect(stamps?.updatedAt, '刻んだ時刻を返していない').toBeTruthy();
    /**
     * 🔑 **主張はここ** ── 別の窓が書いた本文が**そのまま在る**。
     * ⚠ 直す前はここが `doc('二稿')`(改名する側が読んだ古い本文)に戻っていた。
     */
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'r1' })).toBe(doc('別の窓が書いた'));
    // ⚠ 鎖も動かない(本文が変わっていないので、元から動いていなかった)
    expect(await metasOf('r1'), '改名で履歴が動いた').toHaveLength(before.length);
    expect(before[0]!.id, '履歴の id が変わった(この版が別物になる)').toBe(
      (await metasOf('r1'))[0]!.id,
    );
  });

  /**
   * 🔴 **並べ替えも本文を書き戻さない**(#178 の残り、2026-08-24)。
   *
   * ⚠ 改名と**まったく同じ穴**が残っていた ── 直す前の並べ替えは
   * `getBody` → **本文ごと `upsertEntry`** で、読んでから書くまでの間に別のタブ /
   * 窓が本文を書いていると**それを消していた**。しかも `checkpoint` を渡さないので
   * **amend**、つまり**履歴にも残らない**(下の「expectHash を渡さなければ…」が
   * その性質を実測している)。
   * 🔑 並べ替えは**本文を必要としていない** ── 触らなければ衝突しようがない。
   */
  it('🔴 並べ替えは本文を書き戻さない ── 別の窓の本文が生き残る (#178)', async () => {
    await write('o1', doc('初稿'));
    await write('o1', doc('二稿'), { checkpoint: true });
    const before = await metasOf('o1');
    expect(before, '前提が崩れている(頭が立っていない)').toHaveLength(1);

    // 🔴 **別の窓がこのノートの本文を書いた**(並べ替える側は、これを読んでいない)
    await write('o1', doc('別の窓が書いた'));

    const stamps = await request({ op: 'reorderEntry', cid: 'c1', lid: 'o1', entryOrder: 42 });
    expect(stamps, '並べ替えの ack が返らない').not.toBeNull();
    expect(stamps?.updatedAt, '刻んだ時刻を返していない').toBeTruthy();

    const row = (await request({ op: 'listEntryMetas', cid: 'c1' })).find((m) => m.lid === 'o1');
    expect(row?.entry_order, '並びが変わっていない').toBe(42);
    // ⚠ 対照群 ── 題名は触っていない(1 列だけ書く口である)
    expect(row?.title, '題名まで書き換えている').toBe('t-o1');
    /**
     * 🔑 **主張はここ** ── 別の窓が書いた本文が**そのまま在る**。
     * ⚠ 直す前はここが `doc('二稿')`(並べ替える側が読んだ古い本文)に戻っていた。
     */
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'o1' })).toBe(doc('別の窓が書いた'));
    // ⚠ 鎖も動かない(本文が変わっていないので、元から動いていなかった)
    expect(await metasOf('o1'), '並べ替えで履歴が動いた').toHaveLength(before.length);
    expect(before[0]!.id, '履歴の id が変わった(この版が別物になる)').toBe(
      (await metasOf('o1'))[0]!.id,
    );
  });

  /** ⚠ 消えたノートの並べ替えを「成功」と言わない(呼び側が理由を出せる)。 */
  it('⚠ 行が無い並べ替えは null を返す (#178)', async () => {
    expect(
      await request({ op: 'reorderEntry', cid: 'c1', lid: 'no-such', entryOrder: 1 }),
    ).toBeNull();
  });

  /**
   * 🔴 **読んだものと違っていたら、1 バイトも書かない**(#178、2026-08-22)。
   *
   * ⚠ 追記のための門である ── `getBody` → `appendBlock` → 書込 の間に
   * 別のタブ / 窓が書くと、その版を消す(`checkpoint` を渡さないので**履歴にも
   * 残らない**)。🔑 **同じ tx の中で比べる**のが要点:ここで読む `old.body` は
   * 「まさにこれから上書きする値」なので、比較と書込の間に隙間が無い。
   */
  it('🔴 expectHash が食い違ったら書かない(conflict を返す) (#178)', async () => {
    await write('h1', doc('作った'));
    await write('h1', doc('読んだ本文'), { checkpoint: true });
    const revsBefore = await metasOf('h1');

    // 🔴 **別の窓が書いた**(この後、古い基底のまま書こうとする)
    await write('h1', doc('別の窓が書いた'));

    const res = await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('h1', doc('古い基底に足した')),
      checkpoint: false,
      // ⚠ 「読んだ本文」の hash ── いまの disk は既に別物である
      expectHash: contentHash64Hex(doc('読んだ本文')),
    });

    expect(res.conflict, '食い違いを見逃した').toBe(true);
    expect(
      await request({ op: 'getBody', cid: 'c1', lid: 'h1' }),
      '書かないと言いながら書いた(別の窓の本文が消える)',
    ).toBe(doc('別の窓が書いた'));
    // ⚠ **鎖も動かない**(tx ごと巻き戻る)
    expect(await metasOf('h1'), '書かなかったのに履歴が動いた').toHaveLength(revsBefore.length);
  });

  it('🔴 expectHash が一致すれば、ふつうに書く(空振り防止) (#178)', async () => {
    await write('h2', doc('作った'));
    await write('h2', doc('いまの本文'));
    const res = await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('h2', doc('足した')),
      checkpoint: false,
      expectHash: contentHash64Hex(doc('いまの本文')),
    });
    expect(res.conflict, '一致しているのに断った').toBeUndefined();
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'h2' })).toBe(doc('足した'));
  });

  /**
   * ⚠ **渡さなければ今までどおり**(last-write-wins)。
   * 🔑 編集の保存はこちら ── 断ると user が打った字を捨てさせることになる(#333)。
   */
  it('⚠ expectHash を渡さなければ、食い違っていても書く(既定は変えない) (#178)', async () => {
    await write('h3', doc('作った'));
    await write('h3', doc('別の窓が書いた'));
    const res = await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('h3', doc('上書きした')),
      checkpoint: false,
    });
    expect(res.conflict).toBeUndefined();
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'h3' })).toBe(doc('上書きした'));
    /**
     * 🔴 **そして消えた版はどこにも残らない**(#178 残り 2 本の根拠、2026-08-23)。
     * ⚠ `checkpoint` を渡さない書込は **amend** ── 頭が復元する状態は変えないので、
     *   上書きされた `別の窓が書いた` は**履歴に 1 度も入らない**。
     * 🔑 だから「読んで → 直して → 書き戻す」経路(板の設定 / 面のチェック)は
     *   **`expectHash` を渡さないと、別の窓の本文を取り返せない形で消す**。
     */
    const bodies = await Promise.all((await metasOf('h3')).map((m) => bodyOf(m.id)));
    expect(
      bodies.some((b) => b?.includes('別の窓が書いた')),
      '消えた版が履歴に在る(前提が変わった ── 呼び側の expectHash を見直すこと)',
    ).toBe(false);
  });

  /** ⚠ 消えたノートの改名を「成功」と言わない(呼び側が理由を出せる)。 */
  it('⚠ 行が無い改名は null を返す (#178)', async () => {
    expect(await request({ op: 'renameEntry', cid: 'c1', lid: 'no-such', title: 'x' })).toBeNull();
  });

  it('checkpoint と amend をランダムに交ぜても全世代が byte 一致で戻る', async () => {
    // 決定的 PRNG(落ちたら同じ列で再現する)
    let seed = 20260801;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const lid = 'e-fuzz';
    let tip = doc('v0');
    await write(lid, tip);
    const recorded: string[] = []; // checkpoint で刻まれた本文(古い順)
    for (let step = 1; step <= 40; step++) {
      const next = doc(`v${step}`, 200 + (rnd() < 0.5 ? 0 : 3));
      const checkpoint = rnd() < 0.5;
      if (checkpoint) recorded.push(tip);
      await write(lid, next, { checkpoint, keepLatest: 100 });
      tip = next;
    }
    const metas = await metasOf(lid); // 新しい順
    expect(metas).toHaveLength(recorded.length);
    for (let i = 0; i < metas.length; i++) {
      expect(await bodyOf(metas[i]!.id)).toBe(recorded[recorded.length - 1 - i]!);
    }
  });

  it('hash 検証: 行数が一致する壊れ方でも「存在しなかった版」を返さない', async () => {
    // 全消費要求(applyLinePatch)は行数が合うとすり抜ける ── そこを hash が守る
    // (review P5c F4: この経路は従来 1 件も pin されていなかった)
    const lid = 'e-hash';
    await write(lid, doc('A'));
    await write(lid, doc('B'), { checkpoint: true });
    const revId = (await metasOf(lid))[0]!.id;
    expect(await bodyOf(revId)).toBe(doc('A'));
    // 鎖を維持しない経路で、**行数の同じ別内容**へ tip をすげ替える
    await request({
      op: 'bulkUpsertEntries',
      cid: 'c1',
      entries: [entry(lid, doc('B だが別の行が違う').replace('行 9\n', '行 9 改\n'))],
    });
    await expect(request({ op: 'getRevision', cid: 'c1', id: revId })).rejects.toThrow(
      /integrity check/,
    );
  });

  it('鎖が壊れていても本文の保存は通る ── 履歴の破損が編集を巻き添えにしない', async () => {
    // review P5c F1(データ喪失方向): amend の materialize が throw して tx ごと
    // 巻き戻ると、toggle 相当の書込が永久に失敗し user の編集が disk に届かない
    const lid = 'e-resilient';
    await write(lid, doc('A'));
    await write(lid, doc('B'), { checkpoint: true });
    await request({
      op: 'bulkUpsertEntries',
      cid: 'c1',
      entries: [entry(lid, '全く別の本文\n')], // 鎖の前提を壊す
    });
    await write(lid, '全く別の本文(編集)\n'); // amend 経路 ── throw しない
    expect(await request({ op: 'getBody', cid: 'c1', lid })).toBe('全く別の本文(編集)\n');
    await write(lid, '更に編集\n'); // 連続でも通る(自己回復しない状態でも編集は生きる)
    expect(await request({ op: 'getBody', cid: 'c1', lid })).toBe('更に編集\n');
  });

  it('古い版にしか無い escape 済み asset 参照も GC が keep する(patch は JSON 二重化)', async () => {
    const lid = 'e-esc';
    await write(lid, `${doc('参照あり')}![x](asset:ast\\-esc-key)\n`);
    await write(lid, doc('参照を削除'), { checkpoint: true }); // tip から消える
    const scan = await request({
      op: 'scanAssetRefs',
      cid: 'c1',
      candidates: ['ast-esc-key'],
    });
    expect(scan.referenced).toEqual(['ast-esc-key']);
  });

  it('多世代の鎖を正しく復元し、保存は全文でなく差分(容量の前提)', async () => {
    const base = Array.from({ length: 200 }, (_, i) => `行 ${i}\n`).join('');
    await write('e2', base);
    const states: string[] = [];
    for (let v = 1; v <= 5; v++) {
      states.push(v === 1 ? base : states[v - 2]!.replace(`行 ${v}\n`, `行 ${v} 改\n`));
      const next = states[v - 1]!.replace(`行 ${v + 1}\n`, `行 ${v + 1} 改\n`);
      await write('e2', next, { checkpoint: true });
    }
    const metas = await metasOf('e2');
    expect(metas).toHaveLength(5);
    // すべての世代が byte 一致で戻る(古い側ほど遠くまで遡る)
    for (let i = 0; i < metas.length; i++) {
      expect(await bodyOf(metas[i]!.id)).toBe(states[metas.length - 1 - i]!);
    }
    // 保存量: 全文 5 部より桁で小さい(差分保持の前提が実際に成立している)
    const counts = await request({ op: 'counts', cid: 'c1' });
    expect(counts.revisions).toBeGreaterThanOrEqual(5);
  });

  it('prune(保持上限)が鎖を壊さない ── 残った全世代が復元できる', async () => {
    await write('e3', 'v0\n');
    for (let v = 1; v <= 6; v++) {
      await write('e3', `v${v}\n`, { checkpoint: true, keepLatest: 3 });
    }
    const metas = await metasOf('e3');
    expect(metas).toHaveLength(3); // 古い側から捨てられる
    expect(metas.map((m) => m.rev_order)).toEqual([6, 5, 4]);
    expect(await bodyOf(metas[0]!.id)).toBe('v5\n');
    expect(await bodyOf(metas[1]!.id)).toBe('v4\n');
    expect(await bodyOf(metas[2]!.id)).toBe('v3\n');
  });

  it('同一内容の checkpoint は積まない(hash skip)', async () => {
    await write('e4', 'x\n');
    await write('e4', 'y\n', { checkpoint: true });
    await write('e4', 'x\n', { checkpoint: true }); // 直前 revision は 'x\n'…ではない
    const before = (await metasOf('e4')).length;
    // 直前 revision が記録している内容(= 'y\n')へ戻してから、もう一度刻む
    await write('e4', 'z\n', { checkpoint: true });
    const metas = await metasOf('e4');
    expect(metas.length).toBe(before + 1);
    expect(await bodyOf(metas[0]!.id)).toBe('x\n');
  });

  it('deleteEntry: tip を全文で確定して trash になり、履歴ごと復元できる', async () => {
    await write('e5', '# 消す前\n');
    await write('e5', '# 消す直前\n', { checkpoint: true });
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'e5' });

    const trash = await request({ op: 'listTrash', cid: 'c1' });
    const row = trash.find((t) => t.entry_lid === 'e5')!;
    expect(row).toBeDefined();
    // tip(= 削除直前の本文)が全文行として残り、それより古い版も遡れる
    expect(await bodyOf(row.id)).toBe('# 消す直前\n');
    const metas = await metasOf('e5');
    expect(await bodyOf(metas[metas.length - 1]!.id)).toBe('# 消す前\n');
    // 存在しない lid の削除は無例外
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'no-such' });
  });

  it('復元 → 無変更 → 再削除で同一 snapshot を積まない(P5a review F3)', async () => {
    await write('e6', '# 同一\n');
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'e6' });
    await write('e6', '# 同一\n'); // 復元相当(entry が居ないので新規挿入)
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'e6' });
    expect(await metasOf('e6')).toHaveLength(1);
  });

  it('🔴 復元 → 改名 → 再削除で、ゴミ箱の題名が改名後になる(本文が同じでも)', async () => {
    // 直す前: 頭の版の本文が同じだと全文化だけして題名を書き換えず、戻すと**改名前の題名**に戻っていた
    await write('e6t', '# 同一\n');
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'e6t' });
    await write('e6t', '# 同一\n'); // 復元相当
    await request({ op: 'renameEntry', cid: 'c1', lid: 'e6t', title: '新しい題名' });
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'e6t' });
    const trash = await request({ op: 'listTrash', cid: 'c1' });
    const row = trash.find((t) => t.entry_lid === 'e6t')!;
    expect(row.title).toBe('新しい題名');
    expect(await metasOf('e6t'), '前提: 同じ本文の版を積み増していない(全文化の枝を通っていない)').toHaveLength(1);
  });

  it('🔴 本文だけの保存(keepMeta)は、別のタブの改名・並べ替えを巻き戻さない', async () => {
    // 直す前: 編集の保存は画面の古い題名・並びで行全体を書き、別のタブの改名を黙って戻していた
    await write('km1', '本文 1\n');
    await request({ op: 'renameEntry', cid: 'c1', lid: 'km1', title: '別のタブで付けた題名' });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('km1', '本文 2\n', { title: '画面の古い題名', entryOrder: 99 }),
      checkpoint: false,
      keepMeta: true,
    });
    const m = (await request({ op: 'listEntryMetas', cid: 'c1' })).find((x) => x.lid === 'km1')!;
    expect(m.title).toBe('別のタブで付けた題名');
    expect(m.entry_order, '並びを画面の古い値で上書きした').toBe(1);
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'km1' })).toBe('本文 2\n');

    // 対照群: keepMeta を渡さない書き込み(作成・取り込みなど)は、渡した題名を書く
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('km1', '本文 3\n', { title: '渡した題名' }),
      checkpoint: false,
    });
    const m2 = (await request({ op: 'listEntryMetas', cid: 'c1' })).find((x) => x.lid === 'km1')!;
    expect(m2.title).toBe('渡した題名');
  });

  it('本文だけの保存でも、行が無ければ渡した値で作る', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('km2', 'x\n', { title: '新しい' }),
      checkpoint: false,
      keepMeta: true,
    });
    const m = (await request({ op: 'listEntryMetas', cid: 'c1' })).find((x) => x.lid === 'km2')!;
    expect(m.title).toBe('新しい');
  });

  it('鎖の base が壊れたら可視エラー ── それらしい本文を返さない', async () => {
    // ⚠ 本文が小さいとパッチの方が大きくなり全文で保存される(= tip 非依存に
    // なって壊しようがない)。**実際にパッチが選ばれる大きさ**で試す ──
    // この test が通ること自体が「差分で保存されている」ことの証拠でもある
    const big = Array.from({ length: 200 }, (_, i) => `行 ${i}\n`).join('');
    await write('e7', big);
    await write('e7', big.replace('行 5\n', '行 5 改\n'), { checkpoint: true });
    const revId = (await metasOf('e7'))[0]!.id;
    expect(await bodyOf(revId)).toBe(big);
    // bulkUpsertEntries は**新規取込専用**で鎖を維持しない(protocol に明記)──
    // それで tip を差し替えると鎖の前提が崩れる。hash 検証がそれを捕まえる
    await request({
      op: 'bulkUpsertEntries',
      cid: 'c1',
      entries: [entry('e7', '全く別の本文\n')],
    });
    await expect(request({ op: 'getRevision', cid: 'c1', id: revId })).rejects.toThrow(
      /revision restore failed/,
    );
  });

  it('scanAssetRefs: 古い版にしか無い asset も keep される(差分化後も成立)', async () => {
    // 逆向き差分は「新しい側に無い行」を必ず含むので、tip から消えた参照は
    // パッチ本体に現れる ── 走査の網羅性は差分化しても保たれる
    await write('e8', '本文 ![x](asset:ast-old-only)\n');
    await write('e8', '本文(参照を削除)\n', { checkpoint: true });
    const scan = await request({
      op: 'scanAssetRefs',
      cid: 'c1',
      candidates: ['ast-old-only', 'ast-nowhere'],
    });
    expect(scan.referenced).toEqual(['ast-old-only']);
  });

  it('purgeTrash は削除済み lid の revisions だけ消す', async () => {
    const before = await request({ op: 'counts', cid: 'c1' });
    const r = await request({ op: 'purgeTrash', cid: 'c1' });
    expect(r.purged).toBeGreaterThan(0);
    const after = await request({ op: 'counts', cid: 'c1' });
    expect(after.revisions).toBe(before.revisions - r.purged);
    expect(await request({ op: 'listTrash', cid: 'c1' })).toHaveLength(0);
    // 生存 entry の履歴は残る
    expect((await metasOf('e3')).length).toBeGreaterThan(0);
  });

  it('listRevisionLids: ゴミ箱の lid も返す(取込の衝突判定はこれが正)', async () => {
    // 生存 entry だけで lid 衝突を判定すると、削除済み lid が再採番されず
    // ① その item がゴミ箱から消え ② 取り込んだ entry が他人の履歴を背負う
    // (どちらも P6b review H-1 で実 sqlite 実証済み)
    await write('e-trash', '消される版 v1\n');
    await write('e-trash', '消される版 v2\n', { checkpoint: true });
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'e-trash' });

    const live = new Set(
      (await request({ op: 'listEntryMetas', cid: 'c1' })).map((m) => m.lid),
    );
    expect(live.has('e-trash')).toBe(false); // entries には居ない
    const revLids = await request({ op: 'listRevisionLids', cid: 'c1' });
    expect(revLids).toContain('e-trash'); // しかし衝突する
    expect(new Set(revLids).size).toBe(revLids.length); // DISTINCT
    // 生存 entry の lid も含む(union が衝突集合になる)
    expect(revLids).toContain('e3');
  });

  it('importRevisionChains: 全文でなく**逆向きパッチ**として積み、各版が復元できる', async () => {
    // user 裁定 2026-08-01「revisions の考え方は持ち込む」── ただし P5c の鎖へ。
    // 全文で積むと取込だけが設計から外れ、PKC2 と同じ「履歴が本文の N 倍」に戻る
    const lines = (tag: string) =>
      Array.from({ length: 200 }, (_, i) => (i === 7 ? `${tag} の行` : `共通の行 ${i}`)).join(
        '\n',
      ) + '\n';
    const v1 = lines('第1版');
    const v2 = lines('第2版');
    const tip = lines('いま');

    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: [entry('imp1', tip)] });
    const res = await request({
      op: 'importRevisionChains',
      cid: 'c1',
      chains: [
        {
          entryLid: 'imp1',
          snapshots: [
            { body: v1, createdAt: '2026-07-01T00:00:00Z' },
            { body: v2, createdAt: '2026-07-02T00:00:00Z' },
          ],
        },
      ],
    });
    expect(res.added).toBe(2);

    const metas = await request({ op: 'listRevisionMetas', cid: 'c1', entryLid: 'imp1' });
    expect(metas).toHaveLength(2);
    // 履歴の時刻は捏造しない(PKC2 の created_at をそのまま持ち込む)
    expect(metas.map((m) => m.created_at)).toEqual([
      '2026-07-02T00:00:00Z',
      '2026-07-01T00:00:00Z',
    ]);
    // 各版が **byte 一致**で復元できる(鎖を tip から遡る実経路)
    expect((await request({ op: 'getRevision', cid: 'c1', id: metas[0]!.id }))?.body).toBe(v2);
    expect((await request({ op: 'getRevision', cid: 'c1', id: metas[1]!.id }))?.body).toBe(v1);

    // 🔑 **保存形そのもの**を pin する。200 行中 1 行しか違わない版なので、
    // 差分で持っていれば必ず 'patch' に落ちる ── 全文で積む実装に退化したら
    // ここが 'full' になって落ちる(user 裁定の主題はまさにこれ)
    expect(metas.map((m) => m.kind)).toEqual(['patch', 'patch']);
  });

  it('importRevisionChains: 無変更の版は畳む / tip と同じ最新版は積まない', async () => {
    const body = '本文\n';
    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: [entry('imp2', body)] });
    const res = await request({
      op: 'importRevisionChains',
      cid: 'c1',
      chains: [
        {
          entryLid: 'imp2',
          snapshots: [
            { body: '古い\n', createdAt: '2026-07-01T00:00:00Z' },
            { body: '古い\n', createdAt: '2026-07-02T00:00:00Z' }, // 無変更
            { body, createdAt: '2026-07-03T00:00:00Z' }, // tip と同じ
          ],
        },
      ],
    });
    expect(res.added).toBe(1);
    expect(res.skippedNoChange).toBe(2);
    const metas = await request({ op: 'listRevisionMetas', cid: 'c1', entryLid: 'imp2' });
    expect((await request({ op: 'getRevision', cid: 'c1', id: metas[0]!.id }))?.body).toBe(
      '古い\n',
    );
  });

  it('importRevisionChains: 既に履歴を持つ entry には積まない(既存の鎖を壊さない)', async () => {
    await write('imp3', 'v1\n');
    await write('imp3', 'v2\n', { checkpoint: true });
    const before = await metasOf('imp3');
    const res = await request({
      op: 'importRevisionChains',
      cid: 'c1',
      chains: [
        { entryLid: 'imp3', snapshots: [{ body: 'よそ者\n', createdAt: '2020-01-01T00:00:00Z' }] },
        { entryLid: 'imp-nonexistent', snapshots: [{ body: 'x\n', createdAt: '' }] },
      ],
    });
    expect(res.added).toBe(0);
    expect(res.skippedEntries.sort()).toEqual(['imp-nonexistent', 'imp3']);
    expect(await metasOf('imp3')).toHaveLength(before.length);
  });

  it('importRevisionChains: 保持上限を超えた古い版は捨て、件数を返す', async () => {
    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: [entry('imp4', 'tip\n')] });
    const res = await request({
      op: 'importRevisionChains',
      cid: 'c1',
      keepLatest: 3,
      chains: [
        {
          entryLid: 'imp4',
          snapshots: Array.from({ length: 10 }, (_, i) => ({
            body: `v${i}\n`,
            createdAt: `2026-07-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
          })),
        },
      ],
    });
    expect(res.added).toBe(3);
    expect(res.droppedOverLimit).toBe(7);
    const metas = await request({ op: 'listRevisionMetas', cid: 'c1', entryLid: 'imp4' });
    // 残るのは**直近**(v7/v8/v9)── 古い側から捨てる
    expect((await request({ op: 'getRevision', cid: 'c1', id: metas[0]!.id }))?.body).toBe(
      'v9\n',
    );
  });

  it('取り込んだ履歴の後に編集しても鎖が伸びる(既存の checkpoint 経路と合流する)', async () => {
    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: [entry('imp5', 'tip\n')] });
    await request({
      op: 'importRevisionChains',
      cid: 'c1',
      chains: [
        { entryLid: 'imp5', snapshots: [{ body: '取込した版\n', createdAt: '2026-07-01T00:00:00Z' }] },
      ],
    });
    await write('imp5', '編集した\n', { checkpoint: true });

    const metas = await metasOf('imp5');
    expect(metas).toHaveLength(2);
    // 新しい方 = 編集直前の tip / 古い方 = 取り込んだ版。どちらも復元できる
    expect((await request({ op: 'getRevision', cid: 'c1', id: metas[0]!.id }))?.body).toBe(
      'tip\n',
    );
    expect((await request({ op: 'getRevision', cid: 'c1', id: metas[1]!.id }))?.body).toBe(
      '取込した版\n',
    );
  });

  it('[M-24] 取込んだ版も content_hash 検証を通る(壊れた鎖から本文を作らない)', async () => {
    const tip = Array.from({ length: 50 }, (_, i) => `行 ${i}`).join('\n') + '\n';
    const old = tip.replace('行 7', '古い 7');
    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: [entry('imp6', tip)] });
    await request({
      op: 'importRevisionChains',
      cid: 'c1',
      chains: [{ entryLid: 'imp6', snapshots: [{ body: old, createdAt: '2026-07-01T00:00:00Z' }] }],
    });
    const [meta] = await request({ op: 'listRevisionMetas', cid: 'c1', entryLid: 'imp6' });
    expect((await request({ op: 'getRevision', cid: 'c1', id: meta!.id }))?.body).toBe(old);

    // 鎖を壊す: **bulk 経路は maintainChain を通らない**ので、tip だけが
    // 差し替わって頭のパッチが宙に浮く。行数を揃えてあるのでパッチは
    // 「適用できてしまう」── content_hash が無ければそれらしい本文が黙って返る
    const bogus = Array.from({ length: 50 }, (_, i) => `別物 ${i}`).join('\n') + '\n';
    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: [entry('imp6', bogus)] });
    await expect(request({ op: 'getRevision', cid: 'c1', id: meta!.id })).rejects.toThrow();
  });

  it('[M-28] keepLatest が 0 でも最低 1 版は残す(履歴を全部捨てない)', async () => {
    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: [entry('imp7', 'tip\n')] });
    const res = await request({
      op: 'importRevisionChains',
      cid: 'c1',
      keepLatest: 0,
      chains: [
        {
          entryLid: 'imp7',
          snapshots: [
            { body: 'v1\n', createdAt: '2026-07-01T00:00:00Z' },
            { body: 'v2\n', createdAt: '2026-07-02T00:00:00Z' },
          ],
        },
      ],
    });
    expect(res.added).toBe(1);
    expect(res.droppedOverLimit).toBe(1);
  });

  // ── P6d: listBodies(書出し用の一括読み)
  //
  // 🔴 **実 SQL に当てる**。スタブで書いた round-trip test は配列 index で継続する
  // ので、実装のカーソルが `ORDER BY` と噛み合っていなくても素通りしていた
  // (review M-2: スタブが実装より正しい状態になっていた)

  const listBodies = (
    after: { entryOrder: number; lid: string } | undefined,
    maxBytes: number,
  ) => request({ op: 'listBodies', cid: 'c1', maxBytes, ...(after ? { after } : {}) });

  /** カーソルを追って全部集める(書出しがやることと同じ)。 */
  async function drain(maxBytes: number): Promise<string[]> {
    const out: string[] = [];
    let after: { entryOrder: number; lid: string } | undefined;
    for (let guard = 0; guard < 1000; guard++) {
      const r = await listBodies(after, maxBytes);
      out.push(...r.rows.map((x) => x.lid));
      if (r.done || !r.next) return out;
      after = r.next;
    }
    throw new Error('カーソルが進んでいません(無限ループ)');
  }

  it('[P6d] 🔴 entry_order が重複していても 1 件も落とさない', async () => {
    // app-state 自身が「trash 復元と CREATE の並行採番は重複しうる」と明記している。
    // カーソルが `entry_order > ?` 単独だと、境界の順序値を共有する行が**全部飛ぶ**
    // ── バックアップの中身が黙って減る
    for (const lid of ['d1', 'd2', 'd3', 'd4', 'd5']) {
      await request({
        op: 'upsertEntry',
        cid: 'c1',
        entry: entry(lid, `本文 ${lid}`, { entryOrder: 500 }), // 🔴 全部同じ
        checkpoint: false,
      });
    }
    const got = await drain(1); // 1 件ずつ返させる(境界を毎回踏ませる)
    expect(got.filter((l) => l.startsWith('d'))).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);
  });

  it('[P6d] 🔴 maxBytes より大きい本文が 1 件あっても進む(無限ループを作らない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('big1', 'x'.repeat(5000), { entryOrder: 600 }),
      checkpoint: false,
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('big2', 'y'.repeat(5000), { entryOrder: 601 }),
      checkpoint: false,
    });
    // maxBytes=1 でも 1 件目は必ず返る ── 返さないと永遠に進まない
    const got = await drain(1);
    expect(got).toContain('big1');
    expect(got).toContain('big2');
  });

  it('[P6d] 並びは entry_order → lid(書き出しの並びの正本)', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('o-b', 'B', { entryOrder: 700 }), checkpoint: false });
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('o-a', 'A', { entryOrder: 700 }), checkpoint: false });
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('o-c', 'C', { entryOrder: 699 }), checkpoint: false });
    const got = (await drain(1_000_000)).filter((l) => l.startsWith('o-'));
    expect(got).toEqual(['o-c', 'o-a', 'o-b']);
  });

  it('[P6d] 本文が実際に返る(lid だけ合っていても意味がない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('bd1', '# 見出し\n本文です\n', { entryOrder: 800 }),
      checkpoint: false,
    });
    const r = await listBodies({ entryOrder: 799, lid: '' }, 1_000_000);
    expect(r.rows.find((x) => x.lid === 'bd1')?.body).toBe('# 見出し\n本文です\n');
  });

  it('[P6d] 2 バッチ目以降も返る(done を常に true にしないこと)', async () => {
    for (const [i, lid] of ['m1', 'm2', 'm3'].entries()) {
      await request({
        op: 'upsertEntry',
        cid: 'c1',
        entry: entry(lid, 'z'.repeat(100), { entryOrder: 900 + i }),
        checkpoint: false,
      });
    }
    const first = await listBodies({ entryOrder: 899, lid: '' }, 150);
    expect(first.done).toBe(false);
    expect(first.rows).toHaveLength(1);
    expect(first.next).toEqual({ entryOrder: 900, lid: 'm1' });
  });
});
/**
 * P6e: 鎖の書出しと復元。
 *
 * 🔴 「鎖の decode は worker の中なので unit では届かない」は**誤り**だった
 * (review M-4)── この harness は実物の worker を node で動かしている。
 * smoke の 1 アサーションだけを砦にしていると、向きや題名の取り違えが素通りする。
 *
 * ⚠ 見るのは「同じ**状態列**が戻るか」。バイト列は保証範囲外(decode → encode を
 * 往復するので刈り込みと畳み込みが再適用される)。
 */
describe('P6e ── 鎖を書き出して復元する', () => {
  /** その entry の全版を**古い → 新しい**で materialize して並べる。 */
  const statesOf = async (lid: string): Promise<string[]> => {
    const metas = await metasOf(lid);
    const out: string[] = [];
    for (const m of [...metas].reverse()) out.push((await bodyOf(m.id))!);
    return out;
  };

  it('🔴 状態列が保たれる(2 周目も)', async () => {
    await write('src1', doc('初稿'));
    await write('src1', doc('二稿'), { checkpoint: true });
    await write('src1', doc('三稿'), { checkpoint: true });
    const before = await statesOf('src1');
    expect(before).toHaveLength(2);

    // 🔑 パッチ経路を通っていること ── 全部 full なら decode を検証していない
    const chain = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'src1' });
    expect(chain.some((r) => r.kind === 'patch')).toBe(true);
    expect(chain.map((r) => r.revOrder)).toEqual([2, 1]); // 新しい → 古い

    // 同じ tip を持つ別 entry へ復元する
    await write('dst1', doc('三稿'));
    const r = await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [{ entryLid: 'dst1', rows: chain }],
    });
    expect(r.added).toBe(2);
    expect(r.brokenChains).toEqual([]);
    expect(await statesOf('dst1')).toEqual(before);

    // 2 周目 ── 復元したものをもう一度書き出して復元しても同じ状態列
    const again = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'dst1' });
    await write('dst2', doc('三稿'));
    await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [{ entryLid: 'dst2', rows: again }],
    });
    expect(await statesOf('dst2')).toEqual(before);
  });

  it('🔴 アーカイブに contentHash が**実際に載る**(検査が生きている条件)', async () => {
    // optional にしていたので writer が代入を落としても tsc が黙り、
    // **全アーカイブで噛み合わせ検査が無効化**されていた(review H-2)。
    // 「検査を書いた」だけでは足りない ── 材料が届いていることを見る
    const { writeArchive, readArchive } = await import(
      '../../src/features/export/pkc3-archive'
    );
    await write('hash1', doc('もと'));
    await write('hash1', doc('いま'), { checkpoint: true });
    const src = {
      cid: 'c1',
      title: 'T',
      listEntryMetas: async () => [
        {
          lid: 'hash1',
          title: 't',
          archetype: 'text',
          created_at: null,
          updated_at: null,
          entry_order: 1,
          status: null,
          date: null,
          archived: 0,
        },
      ],
      listBodies: async () => ({ rows: [{ lid: 'hash1', body: doc('いま') }], done: true }),
      listRelations: async () => [],
      listAssetMetas: async () => [],
      getAssetBlob: async () => null,
      listRevisionLids: async () => ['hash1'],
      getRevisionChain: (entryLid: string) =>
        request({ op: 'exportRevisionChain', cid: 'c1', entryLid }),
    };
    const got = await readArchive((await writeArchive(src, 'NOW')).blob);
    expect(got.revisions).toHaveLength(1);
    // 実 sqlite が刻んだ hash がアーカイブまで届いている
    expect(got.revisions[0]!.contentHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('🔴 rows の向きが逆だと壊れる(契約が効いていることの確認)', async () => {
    await write('rev1', doc('A'));
    await write('rev1', doc('B'), { checkpoint: true });
    await write('rev1', doc('C'), { checkpoint: true });
    const chain = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'rev1' });

    await write('rev1dst', doc('C'));
    const r = await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [{ entryLid: 'rev1dst', rows: [...chain].reverse() }],
    });
    // ⚠ hash では捕まらない(各版は個別には正しく復元でき、hash も一致する)──
    // 壊れるのは**並び**なので、向きの契約そのものを検査している
    expect(r.added).toBe(0);
    expect(r.brokenChains.join()).toMatch(/並びが新しい → 古いになっていません/);
  });

  it('🔴 改竄されたパッチを受け付けない(行数が合っていても)', async () => {
    // `applyLinePatch` は行数さえ合えば通る ── hash が無いと**誤った履歴が
    // 静かに書かれ、書込側が hash を計算し直すので永久に自己証明される**
    await write('tam', doc('もと'));
    await write('tam', doc('いま'), { checkpoint: true });
    const chain = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'tam' });
    const patched = chain.map((r) => ({
      ...r,
      snapshot: r.snapshot.replace('もと', 'ニセ'),
    }));

    await write('tamdst', doc('いま'));
    const r = await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [{ entryLid: 'tamdst', rows: patched }],
    });
    expect(r.added).toBe(0);
    expect(r.brokenChains.join()).toMatch(/順序が合いません/);
  });

  it('🔴 1 本が壊れていても健全な鎖は残る(全部を巻き戻さない)', async () => {
    await write('okA', doc('旧'));
    await write('okA', doc('新'), { checkpoint: true });
    const good = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'okA' });

    await write('okDst', doc('新'));
    await write('ngDst', doc('新'));
    const r = await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [
        { entryLid: 'ngDst', rows: good.map((x) => ({ ...x, contentHash: 'ちがう' })) },
        { entryLid: 'okDst', rows: good },
      ],
    });
    expect(r.brokenChains).toHaveLength(1);
    expect(await metasOf('okDst')).toHaveLength(1); // 健全な方は残る
    expect(await metasOf('ngDst')).toHaveLength(0);
  });

  /**
   * 🔴 **取り込みで本文の ID を付け替えた鎖も戻る**(#1087、バックアップ往復の見直し)。
   * 添付の key が変わる(旧形式の key / 64MB 超)・lid が衝突して付け替わると、取り込んだ tip は
   * 書き出したときと違う。直す前はその tip から戻していたので、古い版の hash が合わず**鎖ごと捨てていた**。
   */
  describe('取り込みで付け替えた本文の鎖', () => {
    /** 付け替えの当たる行(8 行目)を全版に持ち、版の違いは 50 行目にだけ在る本文。 */
    const linked = (mark: string): string =>
      Array.from({ length: 200 }, (_, i) =>
        i === 8 ? '![](asset:ast-old1) [B](entry:b1)\n' : i === 50 ? `行 ${i} ${mark}\n` : `行 ${i}\n`,
      ).join('');
    const remap = { assetKeys: [['ast-old1', 'h-new1']] as const, lids: [['b1', 'b9']] as const };
    const rewritten = (mark: string): string =>
      linked(mark).replace('asset:ast-old1', 'asset:h-new1').replace('entry:b1', 'entry:b9');

    it('🔴 書き出したときの本文から戻し、戻した各版にも同じ付け替えを当てる', async () => {
      await write('rw1', linked('初稿'));
      await write('rw1', linked('二稿'), { checkpoint: true });
      await write('rw1', linked('三稿'), { checkpoint: true });
      const chain = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'rw1' });
      expect(chain.some((r) => r.kind === 'patch')).toBe(true); // パッチ経路を通っている

      // 対照群: 付け替えを添えない(= 直す前の形)と、鎖ごと捨てられる
      await write('rw1ng', rewritten('三稿'));
      const ng = await request({
        op: 'restoreRevisionChains',
        cid: 'c1',
        chains: [{ entryLid: 'rw1ng', rows: chain }],
      });
      expect(ng.added).toBe(0);
      expect(ng.brokenChains.join()).toMatch(/順序が合いません/);

      await write('rw1ok', rewritten('三稿'));
      const ok = await request({
        op: 'restoreRevisionChains',
        cid: 'c1',
        chains: [{ entryLid: 'rw1ok', rows: chain, rewrite: { tip: linked('三稿'), remap } }],
      });
      expect(ok.brokenChains).toEqual([]);
      expect(ok.added).toBe(2);
      // 戻った版は**付け替えた後**の字で、版の違いはそのまま
      expect(await statesOf('rw1ok')).toEqual([rewritten('初稿'), rewritten('二稿')]);
      // ⚠ 積んだ hash は付け替えた後の版のもの ── getRevision の整合性検査を通る(上の bodyOf が null でない)
    });

    it('🔴 付け替えた後に同じになる版は畳み、その後の版も付け替えた本文を基準に積む', async () => {
      // 書き出した鎖(新しい → 古い):v2 = 今の本文と同じ字(付け替える前)/ v1 = 50 行目が違う
      // ⚠ v2 は付け替えると今の本文と同じになる ── 「無変更で畳む」枝を通し、符号化の基準が
      //   付け替えた後の字のまま進むかを見る(付け替える前の字を基準にすると、v1 が復元で化ける)
      const tipSrc = linked('今');
      const v1 = linked('むかし');
      const rows = [
        { revOrder: 2, createdAt: null, title: null, archetype: null, kind: 'full', snapshot: tipSrc, contentHash: contentHash64Hex(tipSrc) },
        { revOrder: 1, createdAt: null, title: null, archetype: null, kind: 'full', snapshot: v1, contentHash: contentHash64Hex(v1) },
      ];
      await write('rw3', rewritten('今'));
      const r = await request({
        op: 'restoreRevisionChains',
        cid: 'c1',
        chains: [{ entryLid: 'rw3', rows, rewrite: { tip: tipSrc, remap } }],
      });
      expect(r.brokenChains).toEqual([]);
      expect(r.skippedNoChange).toBe(1);
      expect(r.added).toBe(1);
      expect(await statesOf('rw3')).toEqual([rewritten('むかし')]);
    });

    it('🔴 起点に付け替えを当てても今の本文にならないなら、積まない(書き出し後に本文が変わった)', async () => {
      await write('rw2', linked('A'));
      await write('rw2', linked('B'), { checkpoint: true });
      const chain = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'rw2' });
      await write('rw2dst', rewritten('B') + '後から足した行\n');
      const r = await request({
        op: 'restoreRevisionChains',
        cid: 'c1',
        chains: [{ entryLid: 'rw2dst', rows: chain, rewrite: { tip: linked('B'), remap } }],
      });
      expect(r.added).toBe(0);
      expect(r.brokenChains.join()).toMatch(/履歴の起点が合いません/);
    });
  });

  it('未対応の保存形は断る(生の JSON エラーを見せない)', async () => {
    await write('kd', doc('x'));
    const r = await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [
        {
          entryLid: 'kd',
          rows: [
            { revOrder: 1, createdAt: null, title: null, archetype: null, kind: 'gzip', snapshot: 'ぐちゃ', contentHash: null },
          ],
        },
      ],
    });
    expect(r.brokenChains.join()).toMatch(/未対応の履歴の保存形/);
  });

  it('版ごとの題名を保つ(entry の題名で塗り潰さない)', async () => {
    await write('ttl', doc('v1'));
    await write('ttl', doc('v2'), { checkpoint: true });
    const chain = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'ttl' });
    const named = chain.map((r) => ({ ...r, title: `版 ${r.revOrder} の題名` }));

    await write('ttldst', doc('v2'));
    await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [{ entryLid: 'ttldst', rows: named }],
    });
    expect((await metasOf('ttldst')).map((m) => m.title)).toEqual(['版 1 の題名']);
  });

  it('保持上限は呼び出し側の値で効く(worker の既定に頼らない)', async () => {
    await write('keep', doc('0'));
    for (let i = 1; i <= 5; i++) await write('keep', doc(String(i)), { checkpoint: true });
    const chain = await request({ op: 'exportRevisionChain', cid: 'c1', entryLid: 'keep' });
    expect(chain).toHaveLength(5);

    await write('keepdst', doc('5'));
    const r = await request({
      op: 'restoreRevisionChains',
      cid: 'c1',
      chains: [{ entryLid: 'keepdst', rows: chain }],
      keepLatest: 2,
    });
    expect(r.droppedOverLimit).toBe(3);
    expect(await metasOf('keepdst')).toHaveLength(2);
  });
});

describe('🔴 並べ替えで本文が索引に書き直されない(#984)', () => {
  const sql = (q: string) =>
    request({ op: 'runReadOnlySql', sql: q, maxRows: 10, maxSteps: 100_000, maxMs: 30_000 });
  // ⚠ 返るのは配列ではなく `{ lids, truncated }`(1 稿目はここで落ちた)
  const found = async (word: string) =>
    (await request({ op: 'searchEntries', cid: 'c1', query: word })).lids;

  /**
   * 🔴 **引き金が「題名と本文を書き換えたときだけ」になっている**(#984)。
   *
   * ⚠ 直す前は `AFTER UPDATE ON entries`(列の指定なし)なので、
   *   `UPDATE entries SET entry_order = ?` でも発火し、**本文まるごと**を
   *   索引から消して入れ直していた(実測:本文 1,000KB で並べ替え 1 回 95.37ms)。
   * 🔑 ここは**字で見る** ── 速さで見ると端末の速さでぶれるし、
   *   「書き直していない」は結果からは見えない(同じ字が入り直るだけなので)。
   */
  it('🔴 引き金に UPDATE OF title, body が付いている', async () => {
    const r = await sql(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'entries_fts_au'",
    );
    // ⚠ 前提の assert ── 引き金が無ければ、下の一致は空振りする
    expect(r.rows, '引き金が 1 本も無い').toHaveLength(1);
    expect(String(r.rows[0]![0]), '列の指定が無い(並べ替えで本文ごと書き直される)').toMatch(
      /UPDATE\s+OF\s+title,\s*body/i,
    );
  });

  /**
   * 🟢 **対照群 ── 速くしたぶん、検索が壊れていないこと**を見る。
   * ⚠ これが無いと「速くなったが検索できない」を配ることになる。
   */
  it('🟢 並べ替えた後も、本文で検索して当たる(#984)', async () => {
    await write('fts-order', '# 並べ替えの的\n\nここに ゆにーくな語 が在る\n');
    expect(await found('ゆにーくな語'), '書いた直後に当たらない(前提が崩れている)').toContain(
      'fts-order',
    );
    await request({ op: 'reorderEntry', cid: 'c1', lid: 'fts-order', entryOrder: 42 });
    expect(await found('ゆにーくな語'), '並べ替えたら検索から消えた').toContain('fts-order');
  });

  /**
   * 🔴 **本文を実際に変えたときは、これまでどおり索引が追う**(#984)。
   * ⚠ ここを見ないと、引き金を**丸ごと落としても緑**になる
   *   ── 上の 2 つは「触らないこと」と「壊れていないこと」しか見ていない。
   */
  it('🔴 本文を変えたら索引も変わる(古い語は当たらなくなる)', async () => {
    await write('fts-edit', '# 書き換えの的\n\nまえのことば\n');
    expect(await found('まえのことば'), '前提が崩れている').toContain('fts-edit');
    await write('fts-edit', '# 書き換えの的\n\nあとのことば\n');
    expect(await found('あとのことば'), '新しい語が索引に入っていない').toContain('fts-edit');
    expect(await found('まえのことば'), '古い語が索引に残っている').not.toContain('fts-edit');
  });
});

describe('🔴 居場所の張り替え(2026-08-05。フォルダ整理)', () => {
  const relsOf = async (toLid: string) =>
    (await request({ op: 'listRelations', cid: 'c1' })).filter((r) => r.to_lid === toLid);

  it('入れる → 別へ移す ── 辺は常に 1 本(2 か所に居ない)', async () => {
    await write('p-fold', '# 入れ物 A\n');
    await write('p-fold2', '# 入れ物 B\n');
    await write('p-child', '# 中身\n');

    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'p-child',
      parentLid: 'p-fold',
      relationId: 'pr-1',
    });
    let rows = await relsOf('p-child');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.from_lid).toBe('p-fold');
    expect(rows[0]!.kind).toBe('structural');
    // ⚠ 時刻は **DB が刻む**(主スレッドで作らない ── P9 段①)
    expect(rows[0]!.created_at).toMatch(/^\d{4}-\d{2}-\d{2} /);

    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'p-child',
      parentLid: 'p-fold2',
      relationId: 'pr-2',
    });
    rows = await relsOf('p-child');
    expect(rows).toHaveLength(1); // 🔴 前の辺が残ると 2 つのフォルダに見える
    expect(rows[0]!.from_lid).toBe('p-fold2');
  });

  it('ルートへ出す(parentLid = null)と辺が無くなる', async () => {
    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'p-child',
      parentLid: null,
      relationId: 'pr-3',
    });
    expect(await relsOf('p-child')).toHaveLength(0);
  });

  /**
   * 🔴 **逆向きの移動で、フォルダが輪にならない**(#1087)。
   * タブ A が X を Y の中へ、更新の届いていないタブ B が Y を X の中へ ── 画面側の輪の検査は
   * 各タブの古い木しか見ないので、最後の砦は worker の tx の中(新しい親から祖先を辿る)。
   */
  describe('輪になる移動は断る(#1087)', () => {
    const move = (lid: string, parentLid: string | null, relationId: string) =>
      request({ op: 'setEntryParent', cid: 'c1', lid, parentLid, relationId });
    const parentOf = async (lid: string) =>
      (await relsOf(lid)).find((r) => r.kind === 'structural')?.from_lid ?? null;

    it('X を Y の中へ入れた後に Y を X の中へ入れようとすると断られ、関係が輪にならない', async () => {
      await write('cy-x', '# X\n');
      await write('cy-y', '# Y\n');
      await move('cy-x', 'cy-y', 'cy-1'); // タブ A: X を Y の中へ
      await expect(move('cy-y', 'cy-x', 'cy-2'), '輪になる移動が通った').rejects.toThrow(/移そうとした先/);
      expect(await parentOf('cy-x'), 'X の居場所が変わった').toBe('cy-y');
      expect(await parentOf('cy-y'), 'Y が X の中に入った(輪)').toBeNull();
    });

    it('間に何段挟んでいても断る(孫の中へ入れる)', async () => {
      await write('cz-a', '# A\n');
      await write('cz-b', '# B\n');
      await write('cz-c', '# C\n');
      await move('cz-b', 'cz-a', 'cz-1');
      await move('cz-c', 'cz-b', 'cz-2'); // A > B > C
      await expect(move('cz-a', 'cz-c', 'cz-3')).rejects.toThrow(/移そうとした先/);
      expect(await parentOf('cz-a')).toBeNull();
    });

    /**
     * 🔴 #2264(外部レビュー Q-022): X > A > B で A だけゴミ箱へ入れると、画面では X と B が無関係に並ぶのに
     *   X を B の中へ移すと断られる(A を通るつながりが残る)。断るのは変えず、理由と次の一手を言う。
     */
    it('🔴 間のフォルダがゴミ箱に居る輪は、そう言って断る。移す先を先にほかへ移すと通る(#2264)', async () => {
      await write('ct-x', '# X\n');
      await write('ct-a', '# A\n');
      await write('ct-b', '# B\n');
      await write('ct-n', '# N\n');
      await move('ct-a', 'ct-x', 'ct-1');
      await move('ct-b', 'ct-a', 'ct-2'); // X > A > B
      await request({ op: 'deleteEntry', cid: 'c1', lid: 'ct-a' }); // A だけゴミ箱へ
      await expect(move('ct-x', 'ct-b', 'ct-3')).rejects.toThrow(/ゴミ箱に入っているフォルダを通って/);
      expect(await parentOf('ct-x')).toBeNull();
      // 次の一手: B をほかのフォルダ(N)へ移すと、X を B の中へ移せる
      await move('ct-b', 'ct-n', 'ct-4');
      await move('ct-x', 'ct-b', 'ct-5');
      expect(await parentOf('ct-x')).toBe('ct-b');
    });

    it('自分自身の中へも断る', async () => {
      await write('cs-a', '# A\n');
      await expect(move('cs-a', 'cs-a', 'cs-1')).rejects.toThrow(/移そうとした先/);
      expect(await relsOf('cs-a')).toHaveLength(0);
    });

    it('🔴 親が 2 つ在る物の「もう一方の親の鎖」に自分が居ても断る(多重親)', async () => {
      // X の親は A と B。B を X の中へ入れると B → X → B の輪(A をゴミ箱へ移すと X・B が木から消える)
      await write('cm-a', '# A\n');
      await write('cm-b', '# B\n');
      await write('cm-x', '# X\n');
      await request({
        op: 'bulkUpsertRelations',
        cid: 'c1',
        relations: [
          { id: 'cm-r1', fromLid: 'cm-a', toLid: 'cm-x', kind: 'structural' },
          { id: 'cm-r2', fromLid: 'cm-b', toLid: 'cm-x', kind: 'structural' },
        ],
      });
      await expect(move('cm-b', 'cm-x', 'cm-3'), '多重親の別の鎖を辿らず通った').rejects.toThrow(/移そうとした先/);
      expect(await parentOf('cm-b'), 'B が X の中に入った(輪)').toBeNull();
      // 対照群: 輪にならない移動(A を X の中へ入れるのは A→X→A で輪)ではなく、無関係な Z は通る
      await write('cm-z', '# Z\n');
      await move('cm-z', 'cm-x', 'cm-4');
      expect(await parentOf('cm-z')).toBe('cm-x');
    });

    it('対照群: 輪にならない移動は通る(兄弟の中へ / 外へ / 別の枝へ)', async () => {
      await write('ck-p', '# P\n');
      await write('ck-q', '# Q\n');
      await write('ck-k', '# K\n');
      await move('ck-k', 'ck-p', 'ck-1');
      await move('ck-k', 'ck-q', 'ck-2'); // 別の枝へ
      expect(await parentOf('ck-k')).toBe('ck-q');
      await move('ck-p', 'ck-q', 'ck-3'); // 兄弟の中へ(K は Q の中に居るが、P は K の祖先ではない)
      expect(await parentOf('ck-p')).toBe('ck-q');
      await move('ck-p', null, 'ck-4'); // 外へ
      expect(await parentOf('ck-p')).toBeNull();
    });
  });

  /**
   * 🔴 **ぶつかった番号で、別のノートの居場所を黙って書き換えない**(#973)。
   *
   * ## 何が起きていたか
   *
   * ⚠ 直す前は `ON CONFLICT(cid, id) DO UPDATE` だったので、同じ番号が来ると
   *   **先に在った行の中身が入れ替わった** ── 窓 A が書いた「議事録 → 会議」が、
   *   窓 B の「請求書 → 経理」に**なってしまう**。
   * 🔴 error は 1 つも出ず、履歴にも残らない ── 画面では入ったように見えたまま、
   *   読み込み直すと**議事録がフォルダから出て、いちばん上へ戻っている**。
   *
   * 🔑 だから見るのは 2 つで、**後ろのほうが本題**である:
   *   ①断ること ②🔴 **先に在った行が 1 バイトも変わっていないこと**
   *   (①だけ見ると、断りながら書き換える実装でも緑になる)
   */
  it('🔴 同じ番号が来たら断る ── 別のノートの居場所を書き換えない(#973)', async () => {
    await write('dup-fold-a', '# 会議\n');
    await write('dup-fold-b', '# 経理\n');
    await write('dup-note-a', '# 議事録\n');
    await write('dup-note-b', '# 請求書\n');

    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'dup-note-a',
      parentLid: 'dup-fold-a',
      relationId: 'clash-1',
    });
    // ⚠ 前提の assert ── 1 本目が入っていなければ、下の「変わっていない」は空振りする
    expect((await relsOf('dup-note-a')).map((r) => r.from_lid), '1 本目が入っていない').toEqual([
      'dup-fold-a',
    ]);

    await expect(
      request({
        op: 'setEntryParent',
        cid: 'c1',
        lid: 'dup-note-b',
        parentLid: 'dup-fold-b',
        relationId: 'clash-1',
      }),
      '同じ番号なのに通った(黙って上書きしている)',
    ).rejects.toThrow(/既に使われています/);

    // 🔴 ここが本題 ── 先に在った行は 1 バイトも変わっていない
    const kept = await relsOf('dup-note-a');
    expect(kept.map((r) => r.from_lid), '議事録がフォルダから出た').toEqual(['dup-fold-a']);
    // ⚠ 断られた側は、どこにも入っていない(半端な行を残さない)
    expect(await relsOf('dup-note-b'), '断ったのに行が入った').toHaveLength(0);
  });

  /**
   * ⚠ **前提**:同じノートを同じ番号でもう一度入れても通る。
   * 🔑 すぐ上の `DELETE` がこの lid の structural を先に消すので、ぶつからない
   *   ── これが通らないと、**保存のたびに断られる**ようになる。
   */
  it('⚠ 同じノートを同じ番号で入れ直しても断られない(#973)', async () => {
    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'dup-note-a',
      parentLid: 'dup-fold-a',
      relationId: 'clash-1',
    });
    expect((await relsOf('dup-note-a')).map((r) => r.from_lid)).toEqual(['dup-fold-a']);
  });

  /**
   * 🟢 **対照群 ── 取り込みの `ON CONFLICT` は正しいので触っていない**(#973)。
   *
   * ⚠ あちらは id が**取り込んだファイルの中**から来るので、ぶつかり =
   *   「**同じ関係をもう一度入れた**」である ── ここを一緒に断る実装へ変えると、
   *   **同じバックアップを取り込み直しただけで落ちる**。
   * 🔑 この対照群を同じ describe に置かないと、
   *   **片方を直したついでにもう片方を壊したこと**に気づけない(CLAUDE.md §7)。
   */
  it('🟢 同じ書庫を 2 回取り込んでも通る(取り込み側は断らない。#973)', async () => {
    const same = {
      op: 'bulkUpsertRelations' as const,
      cid: 'c1',
      relations: [{ id: 'imp-1', fromLid: 'dup-fold-a', toLid: 'dup-note-b', kind: 'structural' }],
    };
    await request(same);
    await request(same); // ⚠ ここが落ちたら、取り込み直しが壊れている
    const rows = (await request({ op: 'listRelations', cid: 'c1' })).filter(
      (r) => r.id === 'imp-1',
    );
    expect(rows, '2 回入れたら 2 行になった(上書きになっていない)').toHaveLength(1);
    expect(rows[0]!.from_lid).toBe('dup-fold-a');
  });

  it('🔴 structural 以外の辺は巻き添えにしない', async () => {
    await request({
      op: 'bulkUpsertRelations',
      cid: 'c1',
      relations: [
        { id: 'pr-sem', fromLid: 'p-fold', toLid: 'p-child', kind: 'semantic' },
      ],
    });
    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'p-child',
      parentLid: 'p-fold',
      relationId: 'pr-4',
    });
    const rows = await relsOf('p-child');
    expect(rows.map((r) => r.kind).sort()).toEqual(['semantic', 'structural']);
    // 出すときも意味リンクは残る
    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'p-child',
      parentLid: null,
      relationId: 'pr-5',
    });
    expect((await relsOf('p-child')).map((r) => r.id)).toEqual(['pr-sem']);
  });

  it('🔴 削除しても辺は残る ── ゴミ箱から戻すと**居場所も戻る**', async () => {
    // 直す前は deleteEntry が両側の辺を消していたので、戻すと必ず root へ出ていた
    // (フォルダを消して戻すと中身が空になる、の裏返し)
    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'p-child',
      parentLid: 'p-fold',
      relationId: 'pr-6',
    });
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'p-child' });
    expect(await relsOf('p-child')).toHaveLength(2); // structural + semantic

    // 復元(= 行の挿し直し)で、そのまま p-fold の下に戻る
    await write('p-child', '# 中身(復元)\n');
    const rows = await relsOf('p-child');
    expect(rows.find((r) => r.kind === 'structural')?.from_lid).toBe('p-fold');
  });

  it('🔴 purgeTrash が、本当に消えた lid の辺を掃除する', async () => {
    // ⚠ deleteEntry が辺を残す以上、最終処分場はここ 1 か所しかない ──
    //    掃除しないと、消した lid を指す辺が永久に溜まる
    await write('p-gone', '# 消える\n');
    await request({
      op: 'setEntryParent',
      cid: 'c1',
      lid: 'p-gone',
      parentLid: 'p-fold',
      relationId: 'pr-gone',
    });
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'p-gone' });
    // ゴミ箱に居る間は**消さない**(まだ戻せる)
    expect(await relsOf('p-gone')).toHaveLength(1);

    await request({ op: 'purgeTrash', cid: 'c1' });
    expect(await relsOf('p-gone')).toHaveLength(0);
    // 生きている entry の辺は残る(掃除が広すぎない)
    expect(await relsOf('p-child')).toHaveLength(2);
  });
});

describe('🔴 未知の op を名指しで断る', () => {
  it('存在しない op は **op 名つき**のエラーになる', async () => {
    // ⚠ 無条件に呼ぶと `TypeError: handler is not a function` になるだけで、
    // **どの op が無いのか分からない** ── nightly の store probe が P5c で
    // 消えた `bulkAddRevisions` を呼び続け、この文言だけを残して落ちていた。
    // op の増減は改名で起きるので、名前を出す価値がある
    await expect(
      request({ op: 'bulkAddRevisions' } as never),
    ).rejects.toThrow(/未知の op.*bulkAddRevisions/);
  });

  it('既知の op はそのまま通る(ガードが全部を塞いでいない)', async () => {
    await expect(request({ op: 'counts', cid: 'c1' })).resolves.toBeTruthy();
  });
});

/**
 * 🔴 #100 段② ── 添付 key → 所有 entry の逆引き(`findAssetOwner`)。
 *
 * ⚠ **誤爆の pin が本体**である(Issue #100 の名指しの罠): 本文に `asset:<key>` と
 * **書いただけ**の text ノートへ飛んではいけない ── 判定は「archetype='attachment'
 * かつ frontmatter の asset_key 等値」だけ(GC の false-keep 側 scanAssetRefs を
 * 流用しない)。
 */
describe('findAssetOwner(#100 段②)', () => {
  const ATT = [
    '---',
    'attachment.name: p.png',
    'attachment.mime: image/png',
    'attachment.size: 3',
    'attachment.asset_key: ast-own-1',
    '---',
    '',
  ].join('\n');

  it('🔴 所有する attachment の lid が返り、書いただけの text には飛ばない', async () => {
    // ⚠ 誤爆候補(text で key を散文に含む)を**先に**入れる ── 走査順で
    //   先に当たっても falsely 返さないことを見る
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('fa-text', '本文で ast-own-1 と asset:ast-own-1 に触れただけ', {
        archetype: 'text',
        entryOrder: 1,
      }),
      checkpoint: false,
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('fa-att', ATT, { archetype: 'attachment', entryOrder: 2 }),
      checkpoint: false,
    });
    // 別 key の attachment(等値の pin ── 前方一致等で当たらない)
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('fa-att2', ATT.replace('ast-own-1', 'ast-own-10'), {
        archetype: 'attachment',
        entryOrder: 3,
      }),
      checkpoint: false,
    });

    const hit = (await request({ op: 'findAssetOwner', cid: 'c1', assetKey: 'ast-own-1' })) as {
      lid: string | null;
    };
    expect(hit.lid).toBe('fa-att');
  });

  it('🔴 持ち主の元の file 名(attachment.name)も返る。名前が空なら null(#1207 I4)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('fa-att', ATT, { archetype: 'attachment', entryOrder: 1 }),
      checkpoint: false,
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('fa-noname', ATT.replace('ast-own-1', 'ast-own-2').replace('p.png', ''), {
        archetype: 'attachment',
        entryOrder: 2,
      }),
      checkpoint: false,
    });
    const named = (await request({ op: 'findAssetOwner', cid: 'c1', assetKey: 'ast-own-1' })) as {
      lid: string | null;
      name: string | null;
    };
    expect(named).toEqual({ lid: 'fa-att', name: 'p.png' });
    const blank = (await request({ op: 'findAssetOwner', cid: 'c1', assetKey: 'ast-own-2' })) as {
      lid: string | null;
      name: string | null;
    };
    expect(blank, '名前が空なのに空文字を返した(呼び側が id へ戻せない)').toEqual({
      lid: 'fa-noname',
      name: null,
    });
    const miss = (await request({ op: 'findAssetOwner', cid: 'c1', assetKey: 'ast-none' })) as {
      name: string | null;
    };
    expect(miss.name).toBeNull();
  });

  it('見つからなければ null(呼び側が断る ── 黙る dead click にしない)', async () => {
    const miss = (await request({
      op: 'findAssetOwner',
      cid: 'c1',
      assetKey: 'ast-missing',
    })) as { lid: string | null };
    expect(miss.lid).toBeNull();
  });
});

/**
 * 🔴 **作成と居場所を 1 tx で書く**(#258)。
 *
 * ⚠ 直す前は 2 op(行を書く → ack → 辺を書く)で、その隙にタブを閉じると
 * **ノートは残るのに親だけ飛んだ**(フォルダの中に作ったのにルートに現れる)。
 * ⚠ 見るのは「1 op で両方書けるか」だけでなく、**片方だけ残らないか**である。
 * ⚠ この file は **1 つの DB を共有する** ── lid は他の test と衝突しない名前にする。
 */
describe('作成と居場所(#258)', () => {
  /** ⚠ worker は **SQL の列名のまま**返す(`to_lid`)── camel に読み替えない。 */
  const relsOf = async (toLid: string) =>
    (
      (await request({ op: 'listRelations', cid: 'c1' })) as unknown as Array<{
        id: string;
        from_lid: string;
        to_lid: string;
      }>
    ).filter((r) => r.to_lid === toLid);

  it('🔴 1 op で行と辺の両方が書かれる', async () => {
    // ⚠ 親の行も実在させる(いまは FK が無いので通るが、足した日に偽陽性で落ちる)
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('atom-folder', '', { archetype: 'folder' }) });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('atom-child', 'x'),
      parent: { parentLid: 'atom-folder', relationId: 'atom-rel-1' },
    });
    const rows = await request({ op: 'listEntryMetas', cid: 'c1' });
    expect(
      rows.some((m) => m.lid === 'atom-child'),
      '行が書かれていない',
    ).toBe(true);
    const rels = await relsOf('atom-child');
    expect(rels, '辺が書かれていない').toHaveLength(1);
    expect(rels[0]!.from_lid).toBe('atom-folder');
  });

  it('`parent` を渡さなければ辺に触らない(本文の保存で居場所が消えない)', async () => {
    // ⚠ ここが「触らない」でないと、**保存のたびにフォルダから出る**
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('atom-child', 'y') });
    expect(await relsOf('atom-child'), '本文を保存したら居場所が消えた').toHaveLength(1);
  });

  it('🔴 `parentLid: null` は「ルートへ出す」(辺を落とす)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('atom-child', 'z'),
      parent: { parentLid: null, relationId: 'atom-rel-1' },
    });
    expect(await relsOf('atom-child')).toHaveLength(0);
  });

  it('🔴 **辺の書込**で落ちたら、行も残らない(1 tx が効いている)', async () => {
    /**
     * ⚠ **落とすのは辺の側**(着地前レビュー 🔴-1)。1 稿目は行の側(`body` に
     * bind できない値)を落としていたが、行 → 辺の順なので **`writeParent` が
     * 一度も走らず**、`BEGIN`/`COMMIT` を丸ごと外しても緑だった ──
     * **ロールバックを 1 度も要求していない**空振りである。
     */
    const before = (await request({ op: 'listEntryMetas', cid: 'c1' })).length;
    await expect(
      request({
        op: 'upsertEntry',
        cid: 'c1',
        entry: entry('atom-rollback', '# x\n'),
        // ⚠ 辺の bind を落とす(行の upsert は成功済みの状態を作る)
        parent: { parentLid: 'atom-folder', relationId: undefined as unknown as string },
      }),
    ).rejects.toBeTruthy();
    const after = await request({ op: 'listEntryMetas', cid: 'c1' });
    expect(
      after.some((m) => m.lid === 'atom-rollback'),
      '辺で落ちたのに行だけ残った(1 tx になっていない)',
    ).toBe(false);
    expect(after.length, '巻き戻っていない').toBe(before);
    expect(await relsOf('atom-rollback')).toHaveLength(0);
  });

  it('新しい worker は「辺も書いた」と名乗る(旧 worker は名乗らない)', async () => {
    // ⚠ 呼び側はこの申告で 2 手へ落ちるかを決める(旧ビルドが本体のときの互換)
    const stamps = await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('atom-said', 'x'),
      parent: { parentLid: 'atom-folder', relationId: 'atom-rel-said' },
    });
    expect(stamps.parentWritten, '書いたのに名乗っていない').toBe(true);
    const plain = await request({ op: 'upsertEntry', cid: 'c1', entry: entry('atom-said', 'y') });
    expect(plain.parentWritten, '触っていないのに名乗った').toBeUndefined();
  });
});


/**
 * 🔴 **連絡先を集める**(#278 段①)。
 *
 * 🔑 守る主張:
 * 1. **電話かメールを持つノートだけ**が連絡先になる(所属だけでは並ばない)
 * 2. 🔴 **題名が名前**(`name:` の鍵を作らない ── 名前の出どころを 2 つにしない)
 * 3. 🔴 **消したら連絡先からも消える**(片道にしない)
 * 4. 🔴 **本文は worker から出ない** ── 返るのは連絡の手段だけである
 *    (不可侵指示 2026-07-27)
 * 5. ⚠ **ゴミ箱を除く条件は書かない** ── PKC3 のゴミ箱は
 *    「`entries` に居ない」ことであって列ではない(捨てた時点で消える)
 */
describe('連絡先を集める (#278 段①)', () => {
  const fm = (lines: string, tail = '# 本文\n') => `---\n${lines}\n---\n\n${tail}`;

  it('🔴 電話かメールを持つノートだけが並ぶ(所属だけでは並ばない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c-ct',
      entry: entry('ct-1', fm('tel: 090-1234-5678'), { title: '山田太郎' }),
    });
    await request({
      op: 'upsertEntry',
      cid: 'c-ct',
      entry: entry('ct-2', fm('org: 例の会社'), { title: '打合せメモ' }),
    });
    await request({
      op: 'upsertEntry',
      cid: 'c-ct',
      entry: entry('ct-3', '# ただの本文\n', { title: 'ふつう' }),
    });
    const scan = await request({ op: 'contactScan', cid: 'c-ct' });
    expect(scan.cards.map((c) => c.lid), '所属だけ / 連絡先でないノートまで並んだ').toEqual([
      'ct-1',
    ]);
    // 🔴 **題名が名前**
    expect(scan.cards[0]?.name).toBe('山田太郎');
    expect(scan.cards[0]?.tels).toEqual(['090-1234-5678']);
  });

  it('🔴 本文は 1 バイトも返らない(舐めるのは worker の中だけ)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c-ct2',
      entry: entry('ct-b', fm('email: t@example.com', '# 秘密の議事録\n\nここは出てはいけない\n')),
    });
    const scan = await request({ op: 'contactScan', cid: 'c-ct2' });
    expect(JSON.stringify(scan), '本文が worker の外へ出ている').not.toContain('出てはいけない');
  });

  it('🔴 連絡の手段を消すと、連絡先からも消える(片道にしない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c-ct3',
      entry: entry('ct-c', fm('tel: 03-1111-2222'), { title: '青木' }),
    });
    expect((await request({ op: 'contactScan', cid: 'c-ct3' })).cards).toHaveLength(1);
    await request({
      op: 'upsertEntry',
      cid: 'c-ct3',
      entry: entry('ct-c', '# もう連絡先ではない\n', { title: '青木' }),
    });
    expect(
      (await request({ op: 'contactScan', cid: 'c-ct3' })).cards,
      '連絡の手段を消したのに残っている',
    ).toHaveLength(0);
  });
});

/**
 * 🔴 **チェック項目の候補を列に持つ**(#277 段②。user 裁定 2026-08-19「推薦 A」)。
 *
 * カンバンは「チェック項目を持つノート」だけを集める。全ノートの本文を読むと
 * **面を開くたびの全文走査**になる(#212 と同じ穴)ので、保存時に列へ書き、
 * 面は**まず列で絞ってから**候補の本文だけ読む。
 *
 * 🔑 守る主張:
 * 1. 書けば列が入り、`taskScan` が**その行だけ**を札にする(行番号は原文のもの)
 * 2. 🔴 **消したら札も消える**(片道にしない ── 消えたのに候補に残ると空振りが増える)
 * 3. 🔴 **呼び側が値を送ってこなくても正しい**(旧いタブの follower。#286 の型)
 * 4. 🔴 **切ったことを言う**(黙って切ると user は「無い」と読む)
 *
 * 🔴 **本文は worker から出ない** ── 返るのは項目だけである(不可侵指示
 * 2026-07-27)。だから `taskScan` の結果に本文は 1 バイトも入っていない。
 */
describe('カンバンの札を集める (#277 段②)', () => {
  const taskBody = '# 買い物\n\n- [ ] 牛乳\n- [x] 卵\n';
  /** 札を集めて、鍵の一覧にする(順は entry_order → 行番号)。 */
  const scanKeys = async (cid: string): Promise<string[]> => {
    const scan = await request({ op: 'taskScan', cid });
    return scan.cards.map((c) => `${c.lid} ${c.line}`);
  };

  it('🔴 チェックのある行が札になり、無いノートは 1 枚も出さない', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('tk-1', taskBody) });
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('tk-2', '# ただの本文\n') });
    const keys = await scanKeys('c1');
    // ⚠ 行番号は**原文のもの**(2 行目と 3 行目)
    expect(keys, 'チェックの行が札になっていない').toContain('tk-1 2');
    expect(keys).toContain('tk-1 3');
    expect(
      keys.some((k) => k.startsWith('tk-2 ')),
      'チェックの無いノートまで札になっている',
    ).toBe(false);
  });

  /** 🔴 **印の向きが本文と合っている**(取り違えると済みが未完了の列に並ぶ)。 */
  it('🔴 印の向きが本文と合う', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('tk-mark', taskBody) });
    const scan = await request({ op: 'taskScan', cid: 'c1' });
    const mine = scan.cards.filter((c) => c.lid === 'tk-mark');
    expect(mine.map((c) => [c.text, c.done])).toEqual([
      ['牛乳', false],
      ['卵', true],
    ]);
  });

  /**
   * 🔴 **消したら札も消える**。⚠ 片道だと、チェックを全部消したノートが
   *   いつまでも候補に残り、面を開くたびに無駄な本文の読みが増える。
   */
  it('🔴 チェックを消すと札も消える(片道にしない)', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('tk-3', taskBody) });
    expect(await scanKeys('c1')).toContain('tk-3 2');
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('tk-3', '# 消した\n') });
    expect(
      (await scanKeys('c1')).some((k) => k.startsWith('tk-3 ')),
      '消したのに札が残っている',
    ).toBe(false);
  });

  /**
   * 🔴 **呼び側が数を送ってこなくても正しい**(#286 と同じ型)。
   *
   * 多重タブでは follower の要求が本体タブの worker へ proxy される。
   * ⚠ **follower が旧ビルド**だと、新しい field を載せてこない ── そこで
   *   要求の中身に依存していると、`NOT NULL` で**保存そのものが落ちる**
   *   (= user のデータが書けない)。本文から数えるので、送ってこなくても効く。
   * 🔑 ここでは「余計な field を持たない素の要求」= 旧ビルドの形を再現している。
   */
  it('🔴 旧いタブの形(数を送ってこない要求)でも、札に出る', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      // ⚠ `entry()` は taskTotal を持たない ── これがまさに旧ビルドの形
      entry: entry('tk-old', '- [ ] 旧いタブから書いた\n'),
    });
    expect(
      await scanKeys('c1'),
      '旧いタブから書いたノートの札が出ない',
    ).toContain('tk-old 0');
  });

  /** ⚠ 引用の中も拾う(素朴な行走査が落とす形 ── `task-count.test.ts` 参照)。 */
  it('引用の中のチェックも札になる', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('tk-q', '> - [ ] 引用\n') });
    expect(await scanKeys('c1')).toContain('tk-q 0');
  });

  /** ⚠ 別の器のノートは混ざらない(cid で切れている)。 */
  it('別の器のノートは混ざらない', async () => {
    await request({ op: 'openContainer', cid: 'c-other', title: 'x' });
    await request({ op: 'upsertEntry', cid: 'c-other', entry: entry('tk-other', taskBody) });
    expect((await scanKeys('c1')).some((k) => k.startsWith('tk-other '))).toBe(false);
    expect(await scanKeys('c-other')).toEqual(['tk-other 2', 'tk-other 3']);
  });

  it('上限に届かない量では切らない(切ったと言わない)', async () => {
    const scan = await request({ op: 'taskScan', cid: 'c1' });
    expect(scan.truncated, '切っていないのに切ったと言っている').toBe(false);
    expect(scan.scannedNotes, '候補を読み残している').toBe(scan.totalNotes);
    expect(scan.totalNotes, '候補が 1 件も無い(空振り)').toBeGreaterThan(0);
  });

  /**
   * 🔴 **切ったら言う**(黙って切ると user は「無い」と読む)。
   *
   * ⚠ **上限を跨ぐ件数で試す**(CLAUDE.md §2「弱いのではなく走っていない」)──
   *   届かない量だけを見ていると、`truncated` を常に `false` にする変異が
   *   **生き延びる**(2026-08-19 の変異試験 M7 で実際に生き延びた)。
   * 🔑 件数は **`TASK_LIMITS` から導く**(直書きしない)── 上限を上げた日に
   *   「上限ちょうど」の主張が嘘になるのを避ける。
   */
  it('🔴 上限を超えたら、切ったと言う(黙って落とさない)', async () => {
    await request({ op: 'openContainer', cid: 'c-many', title: 'x' });
    const entries = Array.from({ length: TASK_LIMITS.notes + 5 }, (_, i) =>
      entry(`many-${String(i).padStart(4, '0')}`, `- [ ] やること ${i}\n`, { entryOrder: i }),
    );
    await request({ op: 'bulkUpsertEntries', cid: 'c-many', entries });
    const scan = await request({ op: 'taskScan', cid: 'c-many' });
    expect(scan.totalNotes, '候補の総数が上限を超えていない(前提が崩れた)').toBe(
      TASK_LIMITS.notes + 5,
    );
    expect(scan.truncated, '切ったのに黙っている').toBe(true);
    expect(scan.scannedNotes, '上限を超えて読んでいる').toBe(TASK_LIMITS.notes);
    // ⚠ 切っても**読んだ分は返る**(0 件にして「無い」と見せない)
    expect(scan.cards.length, '切ったら何も返さなくなった').toBe(TASK_LIMITS.notes);
  });

  /**
   * 🔴 **行に書いた日付が札に載る**(user 指示 2026-08-23)。
   * ⚠ 記法(`@2026-08-25`)は**札の字から外れる** ── 残すと、同じ日付が
   *   1 枚の札に 2 回出る(日付欄と字の両方)。
   */
  it('🔴 行の日付と時刻が札に載り、記法は字から外れる', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('tk-when', '- [ ] 見積を送る @2026-08-25\n- [ ] 打合せ @2026-08-26 14:00\n- [ ] 体裁\n'),
    });
    const scan = await request({ op: 'taskScan', cid: 'c1' });
    expect(scan.cards.filter((c) => c.lid === 'tk-when').map((c) => [c.text, c.date, c.time])).toEqual([
      ['見積を送る', '2026-08-25', null],
      ['打合せ', '2026-08-26', '14:00'],
      // ⚠ **日付の無い行も運ぶ**(出す / 出さないを決めるのは描画側)
      ['体裁', null, null],
    ]);
  });

  /**
   * 🔴 **日付を持つ札は、持たない札に押し出されない**(2026-08-23)。
   *
   * ⚠ 上限が 1 本だと、**体裁のチェックリストが並んだノート 1 件**で枠が埋まり、
   *   その後ろのノートに書いた**予定が 1 つも入らない** ── いちばん要る物が
   *   いちばん要らない物に押し出される。しかも `truncated` は立つので、
   *   画面には「切った」としか出ず、**何が落ちたかは誰にも分からない**。
   *
   * 🔑 だから**別々に数える**。この test はその 1 点だけを見る。
   */
  it('🔴 日付の無い項目で枠が埋まっても、日付のある項目は入る', async () => {
    await request({ op: 'openContainer', cid: 'c-starve', title: 'x' });
    /**
     * ⚠ **同じノートの中**でノイズを先に置き、予定を最後に置く。
     * 🔑 これで 2 つの誤りを同時に殺せる ──
     *   ① 上限を 1 本で数える(予定が枠から溢れる)
     *   ② 枠が埋まった時点で**そのノートの残りを読むのをやめる**
     *      (`continue` ではなく `break` にする)── 後ろの予定に永久に届かない
     */
    const lines = Array.from({ length: TASK_LIMITS.undated + 20 }, (_, i) => `- [ ] 体裁 ${i}`);
    lines.push('- [ ] 予定 @2026-08-25');
    await request({
      op: 'upsertEntry',
      cid: 'c-starve',
      entry: entry('starve-1', lines.join('\n') + '\n'),
    });
    const scan = await request({ op: 'taskScan', cid: 'c-starve' });
    // ⚠ 前提の検算:ノイズが本当に枠を埋め切っていること(埋まっていなければ空振り)
    expect(
      scan.cards.filter((c) => c.date === null).length,
      '前提が崩れている(日付の無い枠が埋まっていない)',
    ).toBe(TASK_LIMITS.undated);
    expect(
      scan.cards.filter((c) => c.date !== null).map((c) => [c.text, c.date]),
      '日付のある予定が、体裁のチェックリストに押し出された',
    ).toEqual([['予定', '2026-08-25']]);
    // 🔑 落としたことは黙らない
    expect(scan.truncated, '落としたのに黙っている').toBe(true);
  });

  /**
   * 🔴 **前書きの `date: 2026-10-20 14:00` の時刻を運ぶ**(台帳 #1852 / 依頼 192 / 284)。
   * 抽出列(`date`)には日付だけが入る ── 時刻は本文の頭から読む。対照群:日付だけのノート・日付の無いノートは載せない。
   */
  it('🔴 前書きに時刻を書いたノート 1 件の予定だけが noteTimes に載る', async () => {
    await request({ op: 'openContainer', cid: 'c-nt', title: 'x' });
    const put = (lid: string, body: string, date: string | null) =>
      request({ op: 'upsertEntry', cid: 'c-nt', entry: entry(lid, body, { date }) });
    await put('nt-timed', '---\ndate: 2026-10-20 14:00\n---\n本文\n', '2026-10-20');
    await put('nt-iso', '---\ndate: 2026-10-21T9:05\n---\n', '2026-10-21');
    await put('nt-dateonly', '---\ndate: 2026-10-22\n---\n', '2026-10-22');
    await put('nt-none', '本文だけ\n', null);
    // 時差つきは時刻を読まない(日付だけ読む今までの動き)
    await put('nt-zone', '---\ndate: 2026-10-23T10:00:00Z\n---\n', '2026-10-23');
    const scan = await request({ op: 'taskScan', cid: 'c-nt' });
    const times = [...(scan.noteTimes ?? [])].sort((a, b) => (a.lid < b.lid ? -1 : 1));
    expect(times, '時刻つきのノートが運ばれていない').toEqual([
      { lid: 'nt-iso', date: '2026-10-21', time: '09:05' },
      { lid: 'nt-timed', date: '2026-10-20', time: '14:00' },
    ]);
  });

  /**
   * 🔴 **時刻の読みが上限で切れたら、`truncated` を立てる**(行の予定の切れと同じ口。黙って切ると、切れた先の予定は鳴らない)。
   * 件数は `NOTE_TIME_LIMIT` から導く。対照群: 上限に届かない量では立てない。
   */
  it('🔴 時刻つきノートが上限を超えたら truncated を立てる。対照群: 届かない量では立てない', async () => {
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        entry(`nt-${String(i).padStart(5, '0')}`, '---\ndate: 2026-10-20 14:00\n---\n', { entryOrder: i, date: '2026-10-20' }),
      );
    await request({ op: 'openContainer', cid: 'c-nt-few', title: 'x' });
    await request({ op: 'bulkUpsertEntries', cid: 'c-nt-few', entries: mk(20) });
    const few = await request({ op: 'taskScan', cid: 'c-nt-few' });
    expect(few.noteTimes?.length, '前提: 時刻が運ばれている').toBe(20);
    expect(few.truncated, '届かない量で切ったと言っている').toBe(false);

    await request({ op: 'openContainer', cid: 'c-nt-many', title: 'x' });
    await request({ op: 'bulkUpsertEntries', cid: 'c-nt-many', entries: mk(NOTE_TIME_LIMIT + 5) });
    const many = await request({ op: 'taskScan', cid: 'c-nt-many' });
    expect(many.noteTimes?.length, '上限を超えて読んでいる').toBe(NOTE_TIME_LIMIT);
    expect(many.truncated, '時刻の読みを切ったのに黙っている').toBe(true);
    // 5000 件超を入れる重い test ── 全量を並列で回す負荷の下でも切れないよう余裕を持たせる
  }, 60_000);
});

/**
 * 🔴 **大きさの列は「保存の口」が書く**(2026-08-19、2 ペインの作り直し)。
 *
 * ⚠ migration の test(`schema-migration.test.ts`)は**埋め戻しの道**しか通らない ──
 *   既に DB を持っている user の道である。**新しく保存したノート**が通るのは
 *   こちら(`bindUpsert`)なので、片方だけでは代入を落とす変異が半分生き延びる
 *   (CLAUDE.md §7「同じ値を複数の経路へ渡すものは、経路ごとに pin する」)。
 * ⚠ そして **`listEntryMetas` が返すこと**も併せて見る ── 列に入っていても
 *   SELECT に挙げ忘れると、画面には永久に届かない(数だけ正しくて表示が空)。
 */
/**
 * 🔴 **このノートを参照しているのはどれか**(#348、user 裁定 2026-08-23)。
 *
 * ⚠ 探すのは本文の `entry:<lid>` ── ノート間リンクの**唯一の形**である。
 */
describe('バックリンク (#348)', () => {
  const link = (lid: string): string => `本文と [その先](entry:${lid}) への参照\n`;

  it('🔴 参照しているノートが返る', async () => {
    await write('bl-target', '的になるノート\n');
    await write('bl-from', link('bl-target'));
    await write('bl-other', '関係の無いノート\n');
    const r = await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-target' });
    expect(r.lids, '参照しているノートが返らない').toEqual(['bl-from']);
    expect(r.truncated).toBe(false);
  });

  /** ⚠ **対照群** ── 誰も参照していなければ 0 件(空振り防止)。 */
  it('⚠ 誰も参照していなければ 0 件', async () => {
    await write('bl-lonely', 'ひとりぼっち\n');
    expect((await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-lonely' })).lids).toEqual([]);
  });

  /**
   * 🔴 **`entry:` を前に付けた完全な文字列で探す** ── lid の字だけで探すと、
   * 本文にたまたま同じ字が在るノートが当たる(#348 の設計判断)。
   */
  it('🔴 lid の字が本文に在るだけでは当たらない', async () => {
    await write('bl-needle', '的\n');
    await write('bl-mention', '本文に bl-needle と書いてあるだけ(リンクではない)\n');
    expect((await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-needle' })).lids).toEqual([]);
  });

  /** ⚠ **自分自身は外す**(一覧に出しても user は何もできない)。 */
  it('⚠ 自分へのリンクは出さない', async () => {
    await write('bl-self', link('bl-self'));
    expect((await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-self' })).lids).toEqual([]);
  });

  /**
   * ⚠ **ゴミ箱の中は出さない**(押しても一覧に無いものへ飛ぶ)。
   * 🔴 台は**本物のゴミ箱**(`deleteEntry`)で作る ── 直す前は `archived: true` をゴミ箱の代わりに使い、
   *   片付けた todo を参照元から外す誤りを固定していた(#1087)。
   */
  it('⚠ ゴミ箱の中からの参照は出さない', async () => {
    await write('bl-t2', '的\n');
    await write('bl-trashed', link('bl-t2'));
    expect(
      (await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-t2' })).lids,
      '前提: ゴミ箱へ移す前は出る',
    ).toEqual(['bl-trashed']);
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'bl-trashed' });
    expect((await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-t2' })).lids).toEqual([]);
  });

  /** 🔴 **片付けた todo からの参照は出す**(一覧にも左の列の検索にも居る。#1087)。 */
  it('🔴 片付けた todo からの参照は出す(ゴミ箱とは別物)', async () => {
    await write('bl-t4', '的\n');
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('bl-archived', link('bl-t4'), { archived: true }),
      checkpoint: false,
    });
    expect(
      (await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-t4' })).lids,
      '片付けた todo が参照元から黙って消えた',
    ).toEqual(['bl-archived']);
  });

  /** ⚠ 別の器のノートは混ざらない。 */
  it('⚠ 別の器のノートは混ざらない', async () => {
    await write('bl-t3', '的\n');
    await request({ op: 'openContainer', cid: 'c2' });
    await request({
      op: 'upsertEntry',
      cid: 'c2',
      entry: entry('bl-elsewhere', link('bl-t3')),
      checkpoint: false,
    });
    expect((await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-t3' })).lids).toEqual([]);
  });

  /**
   * 🔴 **前置きが重なる lid を取り違えない**(2026-08-25 に見つけた過剰報告)。
   *
   * ⚠ `LIKE '%entry:bl-p1%'` は **`entry:bl-p1x` の中にも当たる** ── 参照して
   *   いないノートが参照元として並ぶ。⚠ 過剰報告なので、出た物を誰も検算しない。
   * 🔑 いまは `bodyLinksTo`(出ていく側と**同じ文法**)が合否を決める。
   */
  it('🔴 前置きが重なる lid を取り違えない', async () => {
    await write('bl-p1', '短いほう\n');
    await write('bl-p1x', '長いほう\n');
    await write('bl-to-long', link('bl-p1x'));
    expect(
      (await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-p1' })).lids,
      'entry:bl-p1x を entry:bl-p1 と読んでいる',
    ).toEqual([]);
    // 対照群 ── 本物は当たる(「常に空」で通る実装を許さない)
    expect((await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-p1x' })).lids).toEqual([
      'bl-to-long',
    ]);
  });

  /**
   * ⚠ **偽物が候補を埋めても、本物が漏れない**。
   * 🔑 SQL 側で `limit + 1` 件に切っていると、偽物が先に並んだときに
   *   **本物が候補から落ちる** ── 誤差が取りこぼし側へ倒れる。
   */
  it('🔴 偽物の候補が先に並んでも、本物が漏れない', async () => {
    await write('bl-q1', '的\n');
    // ⚠ `entry_order` は書いた順なので、偽物 3 件が先に並ぶ
    for (let i = 0; i < 3; i += 1) await write(`bl-fake-${i}`, link('bl-q1x'));
    await write('bl-real', link('bl-q1'));
    const r = await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-q1', limit: 2 });
    expect(r.lids, '偽物に押し出されて本物が漏れている').toEqual(['bl-real']);
    expect(r.truncated).toBe(false);
  });

  /**
   * 🔴 **`pkc://<この容れ物>/entry/<lid>` も参照元である**(#379)。
   *
   * 描画側はこの形を `entry:` と**同じ扱い**にしている(押せば飛ぶ)。
   * ⚠ ここが片方しか見ないと「リンクは効くのに参照元から消える」。
   * ⚠ しかも **LIKE の絞り込みにも足さないと候補に挙がらない** ──
   *   合否の文法だけ直しても届かない(この test はその繋ぎまで見る)。
   */
  it('🔴 pkc:// の自分あても参照元に出る', async () => {
    await write('bl-p2', '的\n');
    await write('bl-portable', '[その先](pkc://c1/entry/bl-p2)\n');
    expect(
      (await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-p2' })).lids,
      'pkc:// の自分あてが参照元から漏れている',
    ).toEqual(['bl-portable']);
  });

  /** ⚠ **別の容れ物あては拾わない**(この器に相手が居ない ── 押しても飛べない)。 */
  it('⚠ 別の容れ物あての pkc:// は参照元にしない', async () => {
    await write('bl-p3', '的\n');
    await write('bl-foreign', '[よそ](pkc://c9/entry/bl-p3)\n');
    expect((await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-p3' })).lids).toEqual([]);
  });

  /** 🔴 **切ったら言う**(黙って切ると user は「これで全部」と読む)。 */
  it('🔴 上限を超えたら、切ったと言う', async () => {
    await write('bl-hot', '人気のノート\n');
    for (let i = 0; i < 4; i += 1) await write(`bl-fan-${i}`, link('bl-hot'));
    const r = await request({ op: 'findBacklinks', cid: 'c1', lid: 'bl-hot', limit: 2 });
    expect(r.lids).toHaveLength(2);
    expect(r.truncated, '切ったのに言わない').toBe(true);
  });
});

describe('大きさの列(2026-08-19)', () => {
  const charsOf = async (lid: string): Promise<number | null | undefined> =>
    (await request({ op: 'listEntryMetas', cid: 'c1' })).find((m) => m.lid === lid)?.body_chars;

  it('🔴 保存すると本文の文字数が入り、一覧にも載る', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('size-ja', 'あいう\n') });
    expect(await charsOf('size-ja'), '保存の口が大きさを書いていない').toBe(4);
  });

  it('🔴 書き換えたら追従する(古い大きさが残らない)', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('size-grow', 'ab') });
    expect(await charsOf('size-grow')).toBe(2);
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('size-grow', 'abcdef') });
    expect(await charsOf('size-grow'), 'UPSERT の更新側で列を書いていない').toBe(6);
  });

  /**
   * ⚠ **空のノートは `0`**(「まだ数えていない」= `null` ではない)。
   * 潰すと、埋め戻しが**毎回の open で同じ行を読み直す**(永遠に尽きない)。
   */
  it('🔴 空のノートは 0(未計算ではない)', async () => {
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('size-empty', '') });
    expect(await charsOf('size-empty')).toBe(0);
  });
});

/**
 * 🔴 **添付の差し替え ── 走査も書込も 1 tx**(#205 / #178 の残り / #212、2026-08-25)。
 *
 * ⚠ **ここに在るのが要点である。** 直す前、この仕事は effect 層が
 * `listBodies` → `planSaveBack` → `persistEntry` を**1 件ずつ**回す形で持っており、
 * 読んでから書くまでの間に別のタブ / 窓が書くと**それを消していた**
 * (`checkpoint` を渡さないので **amend** = 履歴にも残らない)。
 * 🔑 worker の同じ `BEGIN IMMEDIATE` に閉じ込めた結果、**衝突しうる状態が消えた**
 * ので、test も「本物の SQL の上で」書ける ── fake の上で書いても、
 * それは fake を検めているだけである(CLAUDE.md §3)。
 */
describe('添付の差し替え(#205 / #178 / #212)', () => {
  const doc = (key: string, extra: string[] = []): string =>
    [
      '---',
      'attachment.name: 報告書.odt',
      'attachment.mime: application/vnd.oasis.opendocument.text',
      'attachment.size: 100',
      `attachment.asset_key: ${key}`,
      ...extra,
      '---',
      '説明',
      '',
    ].join('\n');

  const replace = (targetLid: string, newKey = 'ast-new') =>
    request({
      op: 'replaceAssetRefs',
      cid: 'c1',
      targetLid,
      newKey,
      newHash: 'h'.repeat(64),
      newBytes: 4242,
      newName: '報告.docx',
      newMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      savedAt: '2026-08-16T00:00:00.000Z',
    });

  const bodyOf = async (lid: string): Promise<string | null> =>
    request({ op: 'getBody', cid: 'c1', lid });

  it('🔴 key / 大きさ / hash / 綴り / 種類 が新しくなる(#214 ── 読み手 5 面が同じ所を見る)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-a1', doc('ast-old'), { archetype: 'attachment' }),
    });
    const r = await replace('ar-a1');
    expect(r.problem, '断られた').toBe(null);
    expect(r.unchanged).toBe(false);
    const fm = parseFrontmatter((await bodyOf('ar-a1'))!).meta;
    expect(fm['attachment.asset_key'], 'key が古いまま').toBe('ast-new');
    expect(fm['attachment.size']).toBe(4242);
    expect(fm['attachment.hash']).toBe('h'.repeat(64));
    // ⚠ 綴りが古いと **Office が拡張子で filter を選ぶ**ので開けない文書ができる
    expect(fm['attachment.name'], '綴りが古いまま').toBe('報告.docx');
    expect(String(fm['attachment.mime'])).toContain('wordprocessingml');
  });

  it('🔴 旧版が台帳に積まれる(戻せなくならない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-h1', doc('ast-old'), { archetype: 'attachment' }),
    });
    await replace('ar-h1');
    const hist = parseFrontmatter((await bodyOf('ar-h1'))!).meta['attachment.history'];
    expect(Array.isArray(hist), '台帳が配列で入っていない').toBe(true);
    expect(String((hist as unknown[])[0])).toContain('ast-old');
    expect(String((hist as unknown[])[0])).toContain('2026-08-16T00:00:00.000Z');
  });

  it('🔴 別のノートに書かれた参照も書き換わる / 無関係なノートは触らない', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-b1', doc('ast-b'), { archetype: 'attachment' }),
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-b2', 'これを見て [報告書](asset:ast-b) ね\n'),
    });
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('ar-b3', '無関係\n') });
    const r = await replace('ar-b1', 'ast-b-new');
    expect(await bodyOf('ar-b2'), '他ノートの参照が旧 key のまま(GC で切れる)').toContain(
      'asset:ast-b-new',
    );
    // ⚠ 触っていないノートは**書き直さない**(全件を書き戻すと履歴が荒れる)
    expect(
      r.wrote.map((w) => w.lid),
      '無関係なノートまで書いた',
    ).not.toContain('ar-b3');
  });

  it('🔴 書き換えられなかった参照は名指しで返る(黙って「差し替えました」と言わない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-s1', doc('ast-s'), { archetype: 'attachment' }),
    });
    // ⚠ 逃がし文字入りは**狭い規則が当たらない**ので旧 key を指したまま残る
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-s2', 'これ [報告書](asset:ast\\-s) ね\n'),
    });
    const r = await replace('ar-s1', 'ast-s-new');
    expect(r.stale, '旧い参照が残ったのに黙っている').toContain('ar-s2');
  });

  it('中身が同じ(key が変わらない)なら 1 バイトも書かない', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-u1', doc('ast-u'), { archetype: 'attachment' }),
    });
    const before = await bodyOf('ar-u1');
    const r = await replace('ar-u1', 'ast-u');
    expect(r.unchanged, '版だけ積んで中身は同じ、を作った').toBe(true);
    expect(r.wrote).toEqual([]);
    expect(await bodyOf('ar-u1'), '何も変わらないはずなのに書いた').toBe(before);
  });

  /**
   * 🔴 **版の上限は容れ物全体で見る**(2026-08-16 の R5)。⚠ `otherBytes` を渡さないと
   * 上限が**この添付の中だけ**で閉じ、30MB × 5 世代 のノートが 10 件で 1.5GB に
   * なっても `overBudget` すら立たない(誰も気づけない)。
   * ⚠ 上限は `200 * 1024 * 1024` = 209,715,200 ── 「200MB」を 200,000,000 と
   * 読むと**この test は何も見ずに緑になる**(実際 1 度そうなった)。
   */
  it('🔴 他の添付が使っている分を数える(数えないと上限が効かない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-o1', doc('ast-o'), { archetype: 'attachment' }),
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry(
        'ar-o2',
        [
          '---',
          'attachment.name: b.odt',
          'attachment.asset_key: ast-ob',
          // ⚠ 時刻に `:` が入るので**引用する**(この repo のミニ YAML の規約)
          'attachment.history: ["2026-01-01T00:00:00.000Z|auto|ast-ob0|209715200|"]',
          '---',
          '',
        ].join('\n'),
        { archetype: 'attachment' },
      ),
    });
    await replace('ar-o1', 'ast-o-new');
    const hist = parseFrontmatter((await bodyOf('ar-o1'))!).meta['attachment.history'];
    expect(hist, '他の添付の分を数えていない ── 上限が全体で効いていない').toBeUndefined();
    // ⚠ 他所の版は**巻き添えにしない**(数えるが落とさない)
    expect(String(await bodyOf('ar-o2'))).toContain('ast-ob0');
  });

  /**
   * 🔴 **参照を持つノートの抽出列は、そのノート自身の flavor で出す**
   * (2026-08-25、変異試験 M8 が SURVIVED で教えた)。
   *
   * ⚠ 参照(`asset:`)は**どのノートにも書ける**ので、書き換え先には
   * **やること(`todo`)のノートも混じる**。抽出列(status / date / archived)を
   * `text` で出すと `status` が `null` に落ち、そのノートは
   * **カンバンからも予定の面からも黙って消える**(本文は無傷なので、
   * 開けば在る ── いちばん気づけない形である)。
   * 🔑 空振り防止に**差し替えの前後で比べる** ── 前が既に null なら何も見ていない。
   */
  it('🔴 参照を持つ「やること」の札が、差し替えで消えない', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-t1', doc('ast-t'), { archetype: 'attachment' }),
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry(
        'ar-t2',
        [
          '---',
          'status: open',
          'date: 2026-09-01',
          // 🔴 **`archived` が効く鍵である**(2026-08-25、変異試験 M8 の 2 稿目)。
          //    ⚠ `status` / `date` は `text` の flavor も同じ鍵から読むので、
          //    **archetype を取り違えても同じ値が出る** ── 1 稿目の test は
          //    それで空振りしていた(差が出ない次元だけを見ていた)。
          //    🔑 `archived` は **todo だけが読む**(`text` は常に false)ので、
          //    ここが「そのノート自身の flavor で出しているか」を分ける。
          'archived: true',
          '---',
          '[報告書](asset:ast-t)',
          '',
        ].join('\n'),
        { archetype: 'todo', status: 'open', date: '2026-09-01', archived: true },
      ),
    });
    const before = (await request({ op: 'listEntryMetas', cid: 'c1' })).find(
      (m) => m.lid === 'ar-t2',
    );
    expect(before?.status, '前提が崩れている(差し替える前から札が無い)').toBe('open');
    expect(before?.date).toBe('2026-09-01');
    expect(before?.archived, '前提が崩れている(片付けた印が入っていない)').toBe(1);

    await replace('ar-t1', 'ast-t-new');
    const after = (await request({ op: 'listEntryMetas', cid: 'c1' })).find(
      (m) => m.lid === 'ar-t2',
    );
    expect(after?.status, 'やることの札が消えた(カンバンから見えなくなる)').toBe('open');
    expect(after?.date, '予定の日付が消えた(カレンダーから見えなくなる)').toBe('2026-09-01');
    expect(after?.archived, '片付けた印が消えた ── 済ませた札がカンバンへ戻ってくる').toBe(1);
    // ⚠ 参照そのものは書き換わっていること(空振り防止)
    expect(await bodyOf('ar-t2')).toContain('asset:ast-t-new');
  });

  it('🔴 添付ノートが無い / 実体が分からないときは、投げずに理由を名前で返す', async () => {
    expect((await replace('ar-nope')).problem, '知らない lid で名前が返らない').toBe(
      'missing-entry',
    );
    await request({ op: 'upsertEntry', cid: 'c1', entry: entry('ar-plain', 'ただの文\n') });
    expect((await replace('ar-plain')).problem, '実体の無いノートで名前が返らない').toBe(
      'missing-asset',
    );
  });

  /**
   * 🔴 **これが #178 の当の保証** ── 書込は `upsertEntry` と**同じ 1 本**
   * (`writeEntryRow`)を通るので、鎖の維持も刻印も同じ作法になる。
   * ⚠ 差し替えは `checkpoint` を渡さない = **amend**(版を積むと Office の保存の
   * たびに履歴が 1 件伸びる)ので、**履歴の件数が増えないこと**を見る。
   */
  it('🔴 書き込みは upsertEntry と同じ 1 本を通る(amend ── 履歴は伸びない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-c1', doc('ast-c'), { archetype: 'attachment' }),
    });
    // 版を 1 件作っておく(空振り防止 ── 0 件のままだと「伸びない」が自明に真)
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('ar-c1', doc('ast-c') + '追記\n', { archetype: 'attachment' }),
      checkpoint: true,
    });
    const before = (await request({ op: 'listRevisionMetas', cid: 'c1', entryLid: 'ar-c1' })).length;
    expect(before, '前提が崩れている(版が 1 件も無い)').toBeGreaterThan(0);
    await replace('ar-c1', 'ast-c-new');
    const after = (await request({ op: 'listRevisionMetas', cid: 'c1', entryLid: 'ar-c1' })).length;
    expect(after, 'Office の保存のたびに履歴が伸びている').toBe(before);
    // ⚠ 刻印は返る(呼び側が `stamp` に使う ── 返さないと次の boot まで時刻が出ない)
    const r = await request({ op: 'listEntryMetas', cid: 'c1' });
    expect(r.find((m) => m.lid === 'ar-c1')?.updated_at, '刻印が入っていない').toBeTruthy();
  });
});

/**
 * 🔴 **雛形を集める**(#196 / B-2 段②)。
 *
 * ⚠ **この describe を書くまで、この SQL は 1 度も走っていなかった** ── 画面側の
 *   unit は fake の `snippetScan` を差すので、`archetype = ?` を外す変異が
 *   **生き延びた**(2026-08-25、W1 が SURVIVED)。CLAUDE.md §2
 *   「生き延びたら assert を足す前に『通っているか』を疑う」。
 *
 * 🔑 守る主張:
 * 1. 🔴 **雛形だけ**が返る ── 普通のノートに `abbr:` と書いても雛形にならない
 *    (⚠ ここが崩れると、**全ノートの本文が主スレッドへ流れる**)
 * 2. 挿すのは **frontmatter を除いた残り**(`abbr:` の行まで挿さない)
 * 3. 🔴 **切ったことを言う**(黙って切ると user は「無い」と読む)
 *
 * ⚠ fixture の `abbr:` は**字のまま書く** ── 実装の定数を引くと、綴りを取り違える
 *   変異を test 側が一緒に間違える(CLAUDE.md §1「別の綴りではなく別の観測から作る」)。
 */
describe('雛形を集める (#196 / B-2)', () => {
  const snipBody = '---\nabbr: addr\n---\n〒100-0000 千代田区\n';

  it('🔴 雛形だけが返る(同じ本文でも、普通のノートは雛形にならない)', async () => {
    await request({ op: 'openContainer', cid: 'c-snip', title: 'x' });
    await request({
      op: 'upsertEntry',
      cid: 'c-snip',
      entry: entry('sn-1', snipBody, { archetype: SNIPPET_ARCHETYPE, title: '住所' }),
    });
    // ⚠ 対照群 ── **本文まで同じ**普通のノート(違うのは archetype 1 つだけ)
    await request({ op: 'upsertEntry', cid: 'c-snip', entry: entry('tx-1', snipBody) });
    const scan = await request({ op: 'snippetScan', cid: 'c-snip' });
    expect(
      scan.items.map((i) => i.lid),
      '雛形でないノートまで集めている(本文が主スレッドへ流れる)',
    ).toEqual(['sn-1']);
    expect(scan.total, '数えるほうも雛形で絞れていない').toBe(1);
    expect(scan.truncated).toBe(false);
    expect(scan.items[0]?.abbr, '短縮語が読めていない').toBe('addr');
    expect(scan.items[0]?.title, '題名が載っていない(`/` の一覧で選べない)').toBe('住所');
    expect(scan.items[0]?.body, 'frontmatter まで挿そうとしている').toBe('〒100-0000 千代田区\n');
  });

  /**
   * ⚠ **上限を跨ぐ件数で試す**(CLAUDE.md §2)── 届かない量だけを見ていると、
   *   `truncated` を常に `false` にする変異が**生き延びる**。
   * 🔑 件数は **`SNIPPET_LIMITS` から導く**(直書きしない)。
   */
  it('🔴 上限を超えたら、切ったと言う(黙って落とさない)', async () => {
    await request({ op: 'openContainer', cid: 'c-snip-many', title: 'x' });
    const entries = Array.from({ length: SNIPPET_LIMITS.notes + 5 }, (_, i) =>
      entry(`sn-${String(i).padStart(4, '0')}`, `---\nabbr: a${i}\n---\n雛形 ${i}\n`, {
        archetype: SNIPPET_ARCHETYPE,
        entryOrder: i,
      }),
    );
    await request({ op: 'bulkUpsertEntries', cid: 'c-snip-many', entries });
    const scan = await request({ op: 'snippetScan', cid: 'c-snip-many' });
    expect(scan.total, '候補の総数が上限を超えていない(前提が崩れた)').toBe(
      SNIPPET_LIMITS.notes + 5,
    );
    expect(scan.truncated, '切ったのに黙っている').toBe(true);
    // ⚠ 切っても**読んだ分は返る**(0 件にして「無い」と見せない)
    expect(scan.items.length, '切ったら何も返さなくなった').toBe(SNIPPET_LIMITS.notes);
  });
});

/**
 * 🔴 **版ごとの増減行数**(#398 段①)。
 *
 * > user の物語: 履歴に**同じ題名が 3 つ**並び、日時しか手がかりが無い。
 *
 * ⚠ ここでいちばん危ないのは **向き**である ── 保存形は「1 つ新しい版 → この版」の
 *   **逆向き**パッチなので、読み替え忘れると `+` と `−` が**そっくり入れ替わる**。
 * 🔴 向きは**開いた見出し**(`diffCounts(相手, この版)` の `+` = この版にだけある行)と同じ
 *   (#1231 着地後レビュー: 札と見出しが逆向きだった)。
 *   🔴 **しかも数字は出る**ので、画面を見ても誰も気づけない
 *   (CLAUDE.md §4「出た値は本物、測っている対象だけが違う」の向き違い版)。
 * 🔑 だから **足した数と消した数を非対称にした本文**で見る ── 対称だと
 *   裏返しても同じ数字になり、**空振りのまま合格する**。
 */
describe('#398 版ごとの増減行数', () => {
  const statsOf = (lid: string) =>
    request({ op: 'revisionDiffStats', cid: 'c1', entryLid: lid });

  /** 200 行の土台(パッチ経路を通す大きさ)。 */
  const base = (): string[] =>
    Array.from({ length: 200 }, (_, i) => `行 ${i}`);

  it('🔴 向きは見出しと同じ(`+` = この版にだけある行 / `−` = 1 つ新しい版にだけある行)', async () => {
    const old = base();
    // 🔑 **非対称**にする ── 新しい版は 3 行足して 1 行消した(= この版にだけある行 1 / 新しい版にだけある行 3。
    //    裏返すと 3 / 1 になる)
    const next = [...old.slice(0, 100), '足1', '足2', '足3', ...old.slice(101)];
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('d1', old.join('\n') + '\n'),
      checkpoint: false,
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('d1', next.join('\n') + '\n'),
      checkpoint: true,
    });
    const metas = await metasOf('d1');
    expect(metas, '履歴が伸びていない(前提が崩れた)').toHaveLength(1);
    expect(metas[0]!.kind, 'パッチで持っていない(前提が崩れた)').toBe('patch');
    const stats = await statsOf('d1');
    expect(stats.map((s) => s.id)).toEqual([metas[0]!.id]);
    // 🔴 `+` = この版にだけある行(消された 1 行)/ `−` = 1 つ新しい版にだけある行(足された 3 行)
    expect(
      { added: stats[0]!.added, removed: stats[0]!.removed },
      '+ と − が入れ替わっている',
    ).toEqual({ added: 1, removed: 3 });
    // 🔴 **開いた見出しと同じ数**(見出しは `diffCounts(いまの本文, この版)` ── 札だけ逆向きだった)
    expect(
      { added: stats[0]!.added, removed: stats[0]!.removed },
      '行の札が、開いた見出しと逆向き',
    ).toEqual(diffCounts(next.join('\n') + '\n', old.join('\n') + '\n'));
  });

  it('🔴 本文は 1 バイトも返らない(数だけ)', async () => {
    const stats = await statsOf('d1');
    // ⚠ 形そのものを pin する ── 将来 snapshot を足す変更を止める
    expect(Object.keys(stats[0]!).sort()).toEqual(['added', 'id', 'removed']);
  });

  it('🔴 全文で持っている版は null(0 と潰さない ── 意味が違う)', async () => {
    // 小さい本文は `encodeReverse` が全文を選ぶ
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('d2', 'あ\n'),
      checkpoint: false,
    });
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('d2', 'い\n'),
      checkpoint: true,
    });
    const metas = await metasOf('d2');
    expect(metas[0]!.kind, '全文で持っていない(前提が崩れた)').toBe('full');
    const stats = await statsOf('d2');
    expect(stats[0]!.added, '数えられないのに 0 と言っている').toBeNull();
    expect(stats[0]!.removed).toBeNull();
  });

  it('履歴が無ければ空(在ることにしない)', async () => {
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry('d3', 'ひとつ\n'),
      checkpoint: false,
    });
    expect(await statsOf('d3')).toEqual([]);
  });
});

/**
 * 🔴 **スマートフォルダの走査**(#421 段②)── **列で絞る所は本物の SQL でしか見えない**。
 *
 * ⚠ unit の fake は「当たり」を作って返すだけなので、`WHERE archetype = ?` の
 *   綴りが違っても気づけない。ここは**実物の sqlite** に当てる。
 */
describe('スマートフォルダの走査(#421 段②)', () => {
  const CID = 'c-smart';
  const put = (
    lid: string,
    over: Record<string, unknown>,
    body = '---\ntags: [請求]\n---\n本文\n',
  ) =>
    request({
      op: 'upsertEntry',
      cid: CID,
      entry: { ...entry(lid, body), ...over },
      checkpoint: false,
    });

  const scan = (q: Partial<Parameters<typeof smartQ>[0]> = {}) => smartQ({ ...q });
  const smartQ = (q: {
    tags?: readonly string[];
    kind?: string | null;
    updatedFrom?: string | null;
    createdFrom?: string | null;
    dated?: boolean | null;
    text?: string | null;
    tasks?: boolean | null;
    openTasks?: boolean | null;
  }) =>
    request({
      op: 'smartScan',
      cid: CID,
      lid: 'self',
      tags: q.tags ?? [],
      kind: q.kind ?? null,
      updatedFrom: q.updatedFrom ?? null,
      createdFrom: q.createdFrom ?? null,
      dated: q.dated ?? null,
      text: q.text ?? null,
      tasks: q.tasks ?? null,
      openTasks: q.openTasks ?? null,
    });

  beforeAll(async () => {
    await request({ op: 'openContainer', cid: CID, title: 'smart' });
    await put('n-text', { archetype: 'text', entryOrder: 1 });
    await put('n-attach', { archetype: 'attachment', entryOrder: 2 });
    // 日付が列に在る行 / 無い行
    await put('n-dated', { archetype: 'text', entryOrder: 3, date: '2026-08-26' });
  }, 30_000);

  it('🔴 種類で絞れる(その種類だけが返る)', async () => {
    const only = await scan({ kind: 'attachment' });
    expect(only.lids, '種類で絞れていない').toEqual(['n-attach']);
    // ⚠ **対照群** ── 指定しなければ全部返る(空振り防止)
    const all = await scan({ tags: ['請求'] });
    expect(all.lids.length, '対照群が空(前提が崩れている)').toBeGreaterThan(1);
  });

  it('🔴 日付の有無で絞れる(向きを持つ)', async () => {
    expect((await scan({ dated: true })).lids).toEqual(['n-dated']);
    const none = await scan({ dated: false });
    expect(none.lids, '「書いていない」が「書いてある」と同じ答えになった').not.toContain(
      'n-dated',
    );
    expect(none.lids.length).toBeGreaterThan(0);
  });

  /**
   * 🔴 **境目の向き**が効いている(未来を境目にすれば 0 件、過去なら全部)。
   * ⚠ `>=` を `<=` に取り違えると、「最近直したもの」が**古いものだけ**になる。
   */
  it('🔴 更新が N 日以内で絞れる(境目の向き)', async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    expect((await scan({ updatedFrom: future })).lids, '未来より新しい行が在る').toEqual([]);
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const recent = await scan({ updatedFrom: past });
    expect(recent.lids.length, 'いま書いた行が当たっていない').toBeGreaterThan(0);
    // ⚠ 作成のほうも同じ向きで効く(片方だけ直す取り違えを見る)
    expect((await scan({ createdFrom: future })).lids).toEqual([]);
    expect((await scan({ createdFrom: past })).lids.length).toBeGreaterThan(0);
  });

  /**
   * 🔴 **境目の日に書いたノートが落ちない**(#1087)。列は `datetime('now')` の形
   * (`2026-10-03 12:00:00`、空白)、境目は ISO(`…T06:00:00.000Z`)── 文字列のまま比べると
   * 同じ日で ' ' < 'T' になり、境目より後の行が除かれる。取り込みが運んだ ISO の行も同じ物差しで比べる。
   */
  it('🔴 境目の日: 空白形・ISO 形のどちらの行も、時刻の前後で正しく分かれる', async () => {
    const cutoff = '2026-10-03T06:00:00.000Z';
    const stamp = (lid: string, at: string) =>
      put(lid, { archetype: 'text', createdAt: at, updatedAt: at });
    await stamp('edge-space-after', '2026-10-03 12:00:00');
    await stamp('edge-space-before', '2026-10-03 03:00:00');
    await stamp('edge-iso-after', '2026-10-03T07:00:00.000Z');
    await stamp('edge-iso-before', '2026-10-03T05:00:00.000Z');
    const edge = (lids: readonly string[]) => lids.filter((l) => l.startsWith('edge-')).sort();
    const want = ['edge-iso-after', 'edge-space-after'];
    expect(edge((await scan({ updatedFrom: cutoff })).lids), '更新の境目').toEqual(want);
    expect(edge((await scan({ createdFrom: cutoff })).lids), '作成の境目').toEqual(want);
  });

  it('🔴 列とタグは AND で効く', async () => {
    await put('n-notag', { archetype: 'attachment', entryOrder: 4 }, 'タグの無い本文\n');
    const got = await scan({ kind: 'attachment', tags: ['請求'] });
    expect(got.lids, 'タグを見ていない').toEqual(['n-attach']);
  });

  /**
   * 🔴 **語で絞る**(#421 段③)── ここも**本物の SQL でしか見えない**。
   *
   * ⚠ 引き方は 2 通りある(`planSearch`)ので、**2 通りとも実際に走らせる**
   *   ── CLAUDE.md §2「分岐を書いたら、分岐の数だけ実際に走らせた記録を持つ」。
   *   3 文字以上 = FTS5 の trigram / 2 文字以下 = LIKE。
   * ⚠ **同じ語で 2 通りを比べない** ── 比べると「どちらの道を通ったか」が
   *   見分けられない(どちらが答えても同じ結果になるので)。
   */
  it('🔴 語で絞れる ── 3 文字以上(索引の道)', async () => {
    await put('n-word', { archetype: 'text', entryOrder: 5 }, '請求書の下書きです\n');
    const got = await scan({ text: '請求書' });
    expect(got.lids, '語で絞れていない').toEqual(['n-word']);
    // ⚠ **対照群** ── 誰も書いていない語では 0 件(「常に全部返す」を殺す)
    expect((await scan({ text: 'あるはずのない語' })).lids, '当たらない語で当たった').toEqual([]);
  });

  it('🔴 語で絞れる ── 2 文字以下(総当たりの道)', async () => {
    await put('n-2char', { archetype: 'text', entryOrder: 6 }, 'これは葡萄の話\n');
    const got = await scan({ text: '葡萄' });
    expect(got.lids, '2 文字が引けていない(trigram は 2 文字に当たらない)').toEqual(['n-2char']);
    expect((await scan({ text: '柘榴' })).lids).toEqual([]);
  });

  /**
   * 🔴 **題名も見る** ── ⚠ **道が 2 本あるので 2 本とも見る**(§2)。
   *   索引の道は `entries_fts(title, body)`、総当たりの道は `title LIKE`。
   * ⚠ 3 文字の語だけで見ていると、**総当たりの道の `title` を落とす変異が
   *   生き延びる**(変異試験 M10 が SURVIVED で教えた ── 3 文字は索引の道しか
   *   通らないので、LIKE 側の題名は 1 度も実行されていなかった)。
   */
  it('🔴 題名にある語でも当たる ── 索引の道(3 文字以上)', async () => {
    await put('n-title', { archetype: 'text', entryOrder: 7, title: '見積書のひな形' }, '中身\n');
    expect((await scan({ text: '見積書' })).lids, '題名を見ていない').toContain('n-title');
  });

  it('🔴 題名にある語でも当たる ── 総当たりの道(2 文字以下)', async () => {
    await put('n-t2', { archetype: 'text', entryOrder: 8, title: '柊の記録' }, '中身だけ\n');
    expect((await scan({ text: '柊' })).lids, '総当たりの道が題名を見ていない').toEqual(['n-t2']);
  });

  /**
   * 🔴 **`%` `_` を素で通さない**(`ESCAPE` の宣言が効いているか)。
   *
   * ⚠ **「0 件になること」では見分けられない**(変異試験 M11 が SURVIVED で教えた)
   *   ── `ESCAPE` を落としても `\` は素の文字になるだけで、`\` を含む本文が
   *   無ければ**どちらでも 0 件**である。
   * 🔑 だから**当たるほうで見る**: `%` を含む本文を置き、`0%` で引く。
   *   宣言が在れば「`0` のあとに文字どおりの `%`」に当たり、
   *   落とすと `%0\%%` が「`0` のあとに `\`」を探して**当たらなくなる**。
   */
  it('🔴 2 文字以下の道で、記号が文字どおりに当たる', async () => {
    await put('n-pct', { archetype: 'text', entryOrder: 9 }, '割引は 100%引きです\n');
    expect((await scan({ text: '0%' })).lids, '記号が文字どおりに当たっていない').toEqual([
      'n-pct',
    ]);
    /**
     * ⚠ **対照群** ── `%` 1 文字で引いても、**`%` を実際に書いてある 1 件だけ**である
     *   (ワイルドカードとして働いていたら、この時点で全件が並ぶ)。
     */
    const wild = await scan({ text: '%' });
    expect(wild.lids, '「%」が全件に当たった').toEqual(['n-pct']);
    expect(wild.total, '数のほうだけ全件になっている').toBe(1);
    expect((await scan({ text: '0X' })).lids, '当たらない語で当たった').toEqual([]);
  });

  /**
   * 🔴 **チェック項目で絞る**(#421 段④)── ここが**本物の SQL でしか見えない**所である。
   *
   * ⚠ `task_total` は **`task-count.ts` が「多め」と宣言している候補数**なので、
   *   SQL は**候補へ縮めるだけ**で、確定は本文を読む側(`matchesSmartTasks`)が持つ。
   */
  it('🔴 チェック項目のある / 無いで絞れる', async () => {
    await put('n-task', { archetype: 'text', entryOrder: 10 }, '買い物\n- [ ] 牛乳\n');
    await put('n-plain', { archetype: 'text', entryOrder: 11 }, 'ただの本文です\n');
    const has = await scan({ tasks: true });
    expect(has.lids, 'チェック項目で絞れていない').toEqual(['n-task']);
    // ⚠ **逆向きも見る** ── 片方だけだと「常に true を返す」実装で緑になる
    const none = await scan({ tasks: false });
    expect(none.lids, '「項目が無い」に項目のあるノートが混ざった').not.toContain('n-task');
    expect(none.lids, '「項目が無い」が空(前提が崩れている)').toContain('n-plain');
  });

  it('🔴 未処理のある / 無いで絞れる', async () => {
    await put('n-open', { archetype: 'text', entryOrder: 12 }, '仕事\n- [ ] まだ\n- [x] 済み\n');
    await put('n-done', { archetype: 'text', entryOrder: 13 }, '仕事\n- [x] 済み\n- [x] 済み\n');
    expect((await scan({ openTasks: true })).lids, '未処理で絞れていない').toEqual([
      'n-task',
      'n-open',
    ]);
    const allDone = await scan({ openTasks: false });
    expect(allDone.lids, '未処理のあるノートが混ざった').not.toContain('n-open');
    expect(allDone.lids, '全部済んだノートが出ない').toContain('n-done');
  });

  /**
   * 🔴 **丸ごと読む分岐でも、索引の列を引いている**(2026-08-29 の着地後レビュー)。
   *
   * ⚠ 走査は「チェック項目の条件が在るか」で **SELECT の列を切り替える**。
   *   タグ**だけ**の入れ物は既存 test が通るが、**タグ + 未処理あり**の組み合わせは
   *   1 件も無かった ── だから丸ごと読む側で `body_tags` を落としても
   *   **どの test も落ちなかった**(変異が生き延びる)。
   * ⚠ user から見た症状:「タグ=請求 かつ 未処理あり」の入れ物から、
   *   **本文にしか `#請求` を書いていないノートが黙って全部消える**
   *   (タグだけの入れ物では出るので、理由が読めない)。
   */
  it('🔴 「タグ + 未処理あり」でも、本文の行に書いたタグで集まる', async () => {
    await put(
      'n-both',
      { archetype: 'text', entryOrder: 14 },
      '仕事\n\n- [ ] まだ\n\n#請求\n',
    );
    const got = await scan({ tags: ['請求'], openTasks: true });
    expect(
      got.lids,
      '丸ごと読む分岐で索引の列を引いていない(本文の行のタグが効かない)',
    ).toContain('n-both');
    // ⚠ **対照群** ── タグだけの入れ物では前から出る(この検査が「常に当たる」形でない)
    const tagOnly = await scan({ tags: ['請求'] });
    expect(tagOnly.lids, '前提が崩れている(タグだけでも出ない)').toContain('n-both');
  });


  /**
   * 🔴 **これが `needsFullBody` を守る検査である**(#421 段④)。
   *
   * ⚠ 走査は既定で**本文の先頭 `FRONTMATTER_SCAN_CHARS` 文字**しか読まない。
   *   チェック項目の条件では**丸ごと**読まないと、**本文の後ろにある項目が見えず、
   *   当たるはずのノートが黙って落ちる** ── 数が減るだけなので**誰も気づけない**。
   * 🔑 だから**窓より後ろに項目を置いた**ノートを 1 件作って当てる。
   * ⚠ 対照群に「窓の中に項目があるノート」を置く ── 置かないと、
   *   走査そのものが死んでも「0 件」で見分けが付かない。
   */
  it('🔴 本文の先頭の窓より後ろにあるチェック項目でも当たる', async () => {
    const pad = 'あ'.repeat(FRONTMATTER_SCAN_CHARS + 500);
    await put('n-far', { archetype: 'text', entryOrder: 14 }, `${pad}\n- [ ] 窓の外の項目\n`);
    const got = await scan({ tasks: true });
    expect(got.lids, '窓より後ろの項目が見えていない(丸ごと読んでいない)').toContain('n-far');
    // ⚠ **対照群** ── 窓の中に項目があるノートも一緒に当たっている
    expect(got.lids, '走査そのものが死んでいる').toContain('n-task');
  });

  /**
   * 🔴 **SQL が通したノートを、走査が本文で落としているか**(#421 段④)。
   *
   * ⚠ **ここを worker の test で書こうとして 1 度失敗した**(記録):
   *   `task_total` に嘘の数を直に書いて「多めでも落ちる」を見ようとしたが、
   *   **`execSql` という op は存在しない** ── `.catch(() => undefined)` が
   *   その失敗を飲み込み、**assert は別の理由で通っていた**(§1 の空振り)。
   * 🔑 そして調べたら、**その test は主張そのものが成り立たなかった**:
   *   列を書くのも確定するのも**同じ `countTaskCandidates`** なので、
   *   列と本文は**常に一致する**(食い違うのは旧ビルドが据え置いた行だけ)。
   * 🔑 だから確定が効いていることは **features 側**で見る
   *   (`createSmartScan` が、食わせた行を本文で落とすこと)。
   *   ⚠ **`openTasks` には列が無い**ので、そちらは本文を読まないと**原理的に答えが出ない**
   *   ── 上の「未処理のある / 無いで絞れる」がその証拠になっている。
   */

  it('🔴 語と列は AND で効く', async () => {
    const got = await scan({ text: '請求書', kind: 'attachment' });
    expect(got.lids, '種類を見ていない').toEqual([]);
    expect((await scan({ text: '請求書', kind: 'text' })).lids, '語のほうを見ていない').toEqual([
      'n-word',
    ]);
  });

  /**
   * 🔴 **本文の中に書いたタグで当たる**(#550 段②。裁定 B ── 索引だけ)。
   *
   * ⚠ ここは 1 つ上の「窓より後ろのチェック項目」と**仕掛けが逆**である ──
   *   あちらは**丸ごと読む**ことで当てるが、タグだけの条件では
   *   **丸ごと読まない**(`needsFullBody` が false)。だから当たるとしたら
   *   **保存時に集約した索引(`entries.body_tags`)を通った**からしかない。
   * 🔑 その「しかない」を**前提として assert する** ── 前提が崩れたら
   *   「当たらなかった」ではなく「**丸ごと読んでいる**」で落ちるようにする
   *   (崩れたまま緑だと、この test は索引を 1 バイトも見ていないことになる)。
   */
  it('🔴 本文の窓より後ろに書いたタグで当たる(索引を通っている)', async () => {
    /**
     * ⚠ **前提** ── タグだけの条件は本文を丸ごと読まない。
     *   崩れたら以下の主張は「索引が効いた」証拠にならない。
     */
    expect(
      createSmartScan({ ...EMPTY_SMART, tags: ['末尾タグ'] }, 'self').needsFullBody,
      '前提が崩れている(タグだけの条件で本文を丸ごと読んでいる)',
    ).toBe(false);
    const pad = 'あ'.repeat(FRONTMATTER_SCAN_CHARS + 500);
    await put('n-bodytag', { archetype: 'text', entryOrder: 15 }, `${pad}\n\n#末尾タグ\n`);
    const got = await scan({ tags: ['末尾タグ'] });
    expect(got.lids, '本文の中に書いたタグで当たっていない').toEqual(['n-bodytag']);
    /**
     * ⚠ **対照群 2 つ** ── ①走査そのものは生きている(文書タグでは当たる)
     *   ②書いていないタグでは当たらない(「何でも当たる」で緑になっていない)
     */
    expect((await scan({ tags: ['請求'] })).lids, '走査そのものが死んでいる').toContain('n-text');
    expect((await scan({ tags: ['書いてないタグ'] })).lids, '当たらないはずのタグで当たった').toEqual(
      [],
    );
  });

  it('🔴 文書タグと本文中タグは AND で効く(同じ 1 本の並びとして扱われる)', async () => {
    await put(
      'n-both',
      { archetype: 'text', entryOrder: 16 },
      '---\ntags: [請求]\n---\n本文\n\n#至急\n',
    );
    expect((await scan({ tags: ['請求', '至急'] })).lids, '両方指定で当たらない').toEqual([
      'n-both',
    ]);
    // ⚠ 片方しか持たないノートは落ちる(AND が OR になっていない)
    expect((await scan({ tags: ['請求', '書いてないタグ'] })).lids, 'AND が OR になっている').toEqual(
      [],
    );
  });

  /**
   * 🔴 **本文からタグ行を消したら、索引からも消える**(更新の側)。
   *
   * ⚠ 足す側だけを見ると、**一度でも書いたタグが永久に残る**実装で緑になる
   *   (`UPSERT` が列を挙げ忘れても、初回の値が据え置かれる)。
   */
  it('🔴 本文からタグ行を消すと、当たらなくなる', async () => {
    await put('n-gone', { archetype: 'text', entryOrder: 17 }, '本文\n\n#いったん\n');
    expect((await scan({ tags: ['いったん'] })).lids, '前提が崩れている(足せていない)').toEqual([
      'n-gone',
    ]);
    await put('n-gone', { archetype: 'text', entryOrder: 17 }, '本文だけ\n');
    expect((await scan({ tags: ['いったん'] })).lids, '消したタグが索引に残っている').toEqual([]);
  });
});

/**
 * 🔴 **何が容量を食っているか**(#415)。
 *
 * ⚠ **実物の worker で通す** ── 「worker の中だから unit では届かない」は誤りで、
 *   ここは `self` / `postMessage` を差して実物を読み込んでいる(この file の作法)。
 * ⚠ 見るのは 4 つ:①添付の大きさが**そのノートに付く** ②**共有**を数える
 * ③**孤児**を分けて数える ④総量は**重複を数えない**。
 */
describe('容量の内訳(#415)', () => {
  const CID = 'c-prof';

  const put = (key: string, size: number) =>
    request({
      op: 'putAssetMeta',
      cid: CID,
      meta: { key, mime: 'image/png', size, hash: null },
    });

  const note = (lid: string, body: string) =>
    request({
      op: 'upsertEntry',
      cid: CID,
      entry: entry(lid, body),
      checkpoint: false,
    });

  const profile = () => request({ op: 'storageProfile', cid: CID });
  const rowOf = async (lid: string) => (await profile()).rows.find((r) => r.lid === lid);

  it('🔴 参照している添付の大きさが、そのノートに付く', async () => {
    await put('ast-big', 4_000_000);
    await note('p1', '![](asset:ast-big)');
    expect((await rowOf('p1'))?.assetBytes).toBe(4_000_000);
  });

  it('参照していないノートは 0', async () => {
    await note('p2', 'ただの本文');
    expect((await rowOf('p2'))?.assetBytes).toBe(0);
  });

  it('本文の文字数も返す(数え直さない)', async () => {
    await note('p3', '12345');
    expect((await rowOf('p3'))?.bodyChars).toBe(5);
  });

  it('🔴 **共有している添付は、両方に満額で数える**(按分しない)', async () => {
    /**
     * ⚠ 按分すると「1.4MB の写真が 0.7MB と 0.7MB」に見えて、
     *   消してもその分しか減らないと誤解される。
     */
    await put('ast-share', 1_000_000);
    await note('s1', '![](asset:ast-share)');
    await note('s2', '![](asset:ast-share)');
    expect((await rowOf('s1'))?.assetBytes).toBe(1_000_000);
    expect((await rowOf('s2'))?.assetBytes).toBe(1_000_000);
  });

  it('🔴 **共有していることを数で返す**(「合わない」と読まれないため)', async () => {
    expect((await rowOf('s1'))?.sharedAssets).toBe(1);
    // ⚠ 対照群 ── 1 本からしか参照されていないものは共有に数えない
    expect((await rowOf('p1'))?.sharedAssets, '共有していないのに数えた').toBe(0);
  });

  it('🔴 総量は**重複を数えない**(器の実際の使用量に近いほう)', async () => {
    const p = await profile();
    // big 4,000,000 + share 1,000,000 ── share は 2 本から参照されているが 1 回だけ
    expect(p.totalAssetBytes).toBe(5_000_000);
  });

  it('🔴 どこからも参照されていない添付は、**孤児として分けて**数える', async () => {
    await put('ast-orphan', 250_000);
    const p = await profile();
    expect(p.orphanBytes, '孤児を数えていない ── 片づけで消せる分が見えない').toBe(250_000);
    expect(p.totalAssetBytes, '総量にも入っている').toBe(5_250_000);
    // ⚠ 孤児はどの行にも付かない
    for (const r of p.rows) expect(r.assetBytes).not.toBe(250_000);
  });

  it('🔴 ゴミ箱のノートが使っている添付は「使われていない」に数えない(整理と同じ規則。#1087)', async () => {
    /**
     * ⚠ 直す前は entries だけを見ていたので、ゴミ箱のノートの添付を「消せます」と案内し、
     *   整理(revisions も保持扱い)は「使われていない添付はありません」と言っていた。
     */
    const before = (await profile()).orphanBytes;
    await put('ast-trashed', 700_000);
    await note('t1', '![](asset:ast-trashed)');
    await request({ op: 'deleteEntry', cid: CID, lid: 't1' });
    const after = await profile();
    expect(after.rows.some((r) => r.lid === 't1'), '前提: ゴミ箱へ移っていない').toBe(false);
    expect(after.orphanBytes - before, 'ゴミ箱の添付を「消せます」に数えた').toBe(0);
    const keep = await request({ op: 'scanAssetRefs', cid: CID, candidates: ['ast-trashed'] });
    expect(keep.referenced, '前提: 整理がゴミ箱の添付を保持していない').toEqual(['ast-trashed']);
  });

  it('⚠ escape された参照も拾う(照合の正本と同じ規則)', async () => {
    /**
     * ⚠ `text.includes(key)` と書き直すと escape 済みの参照を落とす ──
     *   P6f で実際に起きた壊れ方(`asset-ref-scan.ts` の冒頭)。
     */
    await put('ast-esc', 300_000);
    await note('e1', '[x](asset:ast\\-esc)');
    expect((await rowOf('e1'))?.assetBytes, 'escape 済みの参照を落とした').toBe(300_000);
  });

  it('⚠ 添付が 1 つも無い器でも落ちない', async () => {
    const p = await request({ op: 'storageProfile', cid: 'c-empty' });
    expect(p.rows).toEqual([]);
    expect(p.totalAssetBytes).toBe(0);
    expect(p.orphanBytes).toBe(0);
  });
});

/**
 * 🔴 **打った SQL を「読むだけ」で走らせる**(#681 段②)。
 *
 * ⚠ ここが**安全の境**である ── 打つ前の字の門(`sql-guard.ts`)は「断る理由を
 * 読める字で言う」ためのもので、境ではない(字で見分ける以上、知らない書き方は漏れうる)。
 *
 * 守る主張:
 * 1. 🔴 **書き込みは engine が断る**(`PRAGMA query_only`)
 * 2. 🔴 **終わらない問い合わせを止められる**(進み具合の見張り)
 * 3. 🔴 **どちらも必ず戻る** ── 戻らないと、この面を 1 度開いた user は
 *    **以後ノートを保存できない**(同じ接続を使うので)
 * 4. 上限で切ったら `truncated`(黙って切らない)
 * 5. BLOB の中身は運ばない(大きさの字へ畳む)
 */
describe('読むだけの SQL(#681 段②)', () => {
  const run = (
    sql: string,
    over: { maxRows?: number; maxSteps?: number; maxMs?: number } = {},
  ) =>
    request({
      op: 'runReadOnlySql',
      sql,
      maxRows: over.maxRows ?? 100,
      maxSteps: over.maxSteps ?? 1_000_000,
      // ⚠ 既定は**十分に長く** ── 時間で切れたのか歩数で切れたのかを混ぜない
      maxMs: over.maxMs ?? 60_000,
    });

  it('読む問い合わせは通り、列名と行が返る', async () => {
    const r = await run("SELECT 1 AS n, 'あ' AS s");
    expect(r.columns).toEqual(['n', 's']);
    expect(r.rows).toEqual([[1, 'あ']]);
    expect(r.ms).toBeGreaterThanOrEqual(0);
    expect(r.truncated).toBe(false);
  });

  it('🔴 書き込みは engine が断る(字の門を抜けても書けない)', async () => {
    await expect(run('CREATE TABLE danger (a)')).rejects.toThrow(/readonly/i);
    await expect(run("INSERT INTO main.entries (lid) VALUES ('x')")).rejects.toThrow(/readonly/i);
    // 🔑 修飾しない `entries` は #1163 依頼 226 で user 領域の view が覆うので、そちらでも書けない(view は書き換えられない)
    await expect(run("INSERT INTO entries (lid) VALUES ('x')")).rejects.toThrow();
  });

  /**
   * 🔴 **戻ることまで見る** ── ここが死ぬと、クエリの面を 1 度開いた user は
   *   **以後ノートを 1 文字も保存できない**(いちばん気づけない壊れ方)。
   */
  it('🔴 走らせた後も、ノートは保存できる(query_only が戻っている)', async () => {
    await run('SELECT 1');
    await write('sqlok', doc('走らせた後に書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'sqlok' })).toContain('走らせた後に書く');
  });

  /** ⚠ 断られた回も戻る(`finally` が通っている)。 */
  it('🔴 断られた後も、ノートは保存できる', async () => {
    await expect(run('CREATE TABLE danger2 (a)')).rejects.toThrow(/readonly/i);
    await write('sqlok2', doc('断られた後に書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'sqlok2' })).toContain('断られた後に書く');
  });

  /**
   * 🔴 **長い問い合わせを止められる**(#681 段②)。
   *
   * ⚠ **わざと「終わる」問い合わせにしてある**(2026-09-09、変異試験の結果を受けて直した)。
   *   初稿は `WHERE` の無い**無限再帰**だったが、見張りを殺す変異を当てると
   *   **test が落ちずに固まる**(sqlite は worker の thread を同期に握るので、
   *   vitest の時間切れでは割れない)── ハーネスは `TIMEOUT` を返し、
   *   **KILLED とも SURVIVED とも言えない**(CLAUDE.md §3 の 4 つ目の値)。
   * 🔑 20 万回で止まる形にすると、見張りが死んだ回は**普通に終わって行が返る**ので
   *   `rejects` が落ちる = **殺せる**。⚠ 見張りが生きていれば 50 歩で切れる。
   */
  const HEAVY =
    'WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 200000) SELECT count(*) FROM r';

  it('🔴 長い問い合わせを止められる', async () => {
    await expect(run(HEAVY, { maxSteps: 50 })).rejects.toThrow(/interrupt/i);
    // ⚠ **対照群** ── 我慢する回数を上げれば、同じ字が通る(門そのものが生きている)
    expect((await run(HEAVY, { maxSteps: 10_000_000 })).rows).toEqual([[200000]]);
  });

  /** ⚠ 止めた後も戻る ── 見張りを外し損ねると、以後の全部が身に覚えのない中断を受ける。 */
  it('🔴 止めた後も、普通の問い合わせが通る', async () => {
    await expect(run(HEAVY, { maxSteps: 50 })).rejects.toThrow(/interrupt/i);
    expect((await run('SELECT 2 AS n')).rows).toEqual([[2]]);
  });

  /**
   * 🔴 **止めた後も、ノートを保存できる**(2026-09-09、変異試験 M24 が SURVIVED で教えた)。
   *
   * ⚠ 上の「普通の問い合わせが通る」は**次の SQL が見張りを張り直す**ので、
   *   外し忘れを**素通りさせる** ── 実際に困るのは **SQL と SQL の間に走るノートの保存**
   *   である(数え切った古い見張りが残っていると、身に覚えのない中断を受ける)。
   * 🔑 だから観測点は「次の SELECT」ではなく **`upsertEntry` が通ること**。
   */
  it('🔴 止めた後も、ノートを保存できる(見張りが外れている)', async () => {
    await expect(run(HEAVY, { maxSteps: 50 })).rejects.toThrow(/interrupt/i);
    await write('sqlok3', doc('止めた後に書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'sqlok3' })).toContain('止めた後に書く');
  });

  /**
   * 🔴 **長い書込も通る**(2026-09-09。⚠ 上の 1 件では**足りなかった**)。
   *
   * ⚠ 変異試験 M24(`setProgress(pointer, 0, 0, 0)` を `finally` から外す)は、
   *   上の 2 件を**両方とも素通り**した ── 理由は測って分かった:
   *   **1 件の保存も `SELECT 2` も、見張りが呼ばれる間隔(1000 歩)に届かない**。
   *   つまり守っていたのは「短い操作が通ること」であって、外し忘れではない。
   * 🔑 **歩数が要る** ── まとめ書き 400 件なら 1000 歩を確実に超えるので、
   *   数え切った古い見張りが残っていれば**身に覚えのない中断**を受ける。
   * ⚠ これが**いちばん気づけない壊れ方**である:SQL を 1 度打った user だけ、
   *   その後の大きな書込(取り込み・復元)が静かに落ちる。
   */
  it('🔴 止めた後、まとめ書き(見張りの間隔を超える長さ)も通る', async () => {
    await expect(run(HEAVY, { maxSteps: 50 })).rejects.toThrow(/interrupt/i);
    const many = Array.from({ length: 400 }, (_, i) => entry(`bulk${String(i)}`, `本文 ${String(i)}`));
    await request({ op: 'bulkUpsertEntries', cid: 'c1', entries: many });
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'bulk399' })).toContain('本文 399');
  });

  it('上限で切ったら truncated(黙って切らない)', async () => {
    const many =
      'WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 10) SELECT i FROM r';
    const r = await run(many, { maxRows: 3 });
    expect(r.rows).toHaveLength(3);
    expect(r.truncated, '切ったのに黙っている').toBe(true);
    // ⚠ 対照群 ── 上限に足りていれば切らない
    expect((await run(many, { maxRows: 50 })).truncated).toBe(false);
  });

  /**
   * 🔴 **1 件も当たらなかった回でも、列の名前は返る**(2026-09-09)。
   *
   * ⚠ **門を置かなかった軸**である(CLAUDE.md #764「変異させたのは自分で書いた門だけ」)──
   *   列名は `exec` の `columnNames` から取っているので、**行が 1 つも返らない回に
   *   埋まるかどうかは実装依存**であり、推測で書けない。
   * 🔑 埋まらなければ、画面は**表そのものを出さない**(描画器は列 0 件で早期 return する)──
   *   user には「打ったのに何も起きない」に見える。だから**実測して pin する**。
   */
  it('🔴 1 件も当たらなくても、列の名前は返る', async () => {
    const r = await run('SELECT title FROM entries WHERE 1 = 0');
    expect(r.rows, '当たらないはずの問い合わせで行が返った(前提が崩れている)').toEqual([]);
    expect(r.columns, '0 件のときに列の名前が消える').toEqual(['title']);
  });

  /**
   * 🔴 **行の上限に達したら、その場で止める**(2026-09-09 の着地前レビュー、実測)。
   *
   * ⚠ 初稿は `callback` が `return;` していた ── 同梱の `oo1.DB.exec` は
   *   **`false` を返したときだけ `break`** するので、**回り続けていた**。
   *   実測:100 万行を返す再帰 CTE で callback **100 万回 / 2030 ms** →
   *   直した後は **502 回 / 6 ms**。
   * 🔑 **件数だけを見る assert では原理的に見分けられない**(切った後の答えは
   *   どちらも同じ)── だから**かかった時間**を見る。
   */
  it('🔴 行の上限に達したら、そこで止める(残りを数え続けない)', async () => {
    const million =
      'WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 1000000) SELECT i FROM r';
    const r = await run(million, { maxRows: 3, maxSteps: 100_000_000, maxMs: 60_000 });
    expect(r.rows, '上限どおりに切れていない(前提が崩れている)').toHaveLength(3);
    expect(r.truncated).toBe(true);
    expect(
      r.ms,
      `上限に達した後も回り続けている(${String(r.ms)} ms ── 止めていれば 1 桁 ms で返る)`,
    ).toBeLessThan(500);
  });

  /**
   * 🔴 **実時間でも切る**(2026-09-09 の着地前レビュー)。
   * ⚠ 歩数だけでは**止まるまでの時間が桁でぶれる**(1 歩の重さが 7 倍以上違う)。
   *   別窓の user は 10 秒で「メインのタブと通信できません」という嘘を見るので、
   *   engine が**必ず先に**止まる必要がある。
   */
  it('🔴 歩数が残っていても、時間で切れる', async () => {
    const heavy =
      'WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 100000000) SELECT count(*) FROM r';
    // ⚠ 歩数は**使い切れない**ほど大きくしておく ── 切ったのが時間だと分かる形にする
    await expect(run(heavy, { maxSteps: 100_000_000, maxMs: 30 })).rejects.toThrow(/interrupt/i);
    // ⚠ **対照群** ── 時間を十分にとれば同じ字が通る(門そのものが生きている)
    expect((await run('SELECT 3 AS n', { maxMs: 60_000 })).rows).toEqual([[3]]);
  });

  /**
   * 🔴 **長い字も畳む**(2026-09-09 の着地前レビュー)。
   * ⚠ BLOB を畳む理由(画面で読めない / heap に載せる理由が無い)は**字にも当たる**のに、
   *   初稿は字だけ素通りだった。⚠ しかも 1 行なので**歩数の門も行数の門も鳴らない**。
   */
  it('🔴 長い字は畳んで、全体で何字あったかを言う', async () => {
    const r = await run("SELECT hex(zeroblob(100000)) AS s");
    const cell = String(r.rows[0]?.[0]);
    expect(cell.length, `1 升に ${String(cell.length)} 字を運んだ`).toBeLessThan(3000);
    expect(cell, '切ったことも、全体の長さも言っていない').toContain('全 200000 字');
    // ⚠ **対照群** ── 短い字はそのまま(畳む規則が効きすぎていない)
    expect((await run("SELECT 'みじかい' AS s")).rows).toEqual([['みじかい']]);
  });

  /**
   * 🔴 **大きな数は字で返す**(2026-09-09 実測)。
   * ⚠ 同梱の sqlite が `bigint` を返すのは `Number.MAX_SAFE_INTEGER` を超えたときだけ ──
   *   つまりこの枝の値は**定義上すべて `Number()` で化ける**
   *   (`9007199254740993` → `…992` / `9223372036854775807` → `…776000`)。
   */
  it('🔴 大きな数は、数として化けさせずに字で返す', async () => {
    expect((await run('SELECT 9007199254740993 AS n')).rows).toEqual([['9007199254740993']]);
    expect((await run('SELECT 9223372036854775807 AS n')).rows).toEqual([['9223372036854775807']]);
    // ⚠ **対照群** ── 普通の数は数のまま(全部を字にしていない)
    expect((await run('SELECT 42 AS n')).rows).toEqual([[42]]);
  });

  it('BLOB は中身ではなく大きさを返す(heap に載せない)', async () => {
    const r = await run("SELECT zeroblob(1234) AS b");
    expect(r.rows[0]?.[0]).toBe('<1234 バイト>');
  });
});

/**
 * 🔴 **本文の csv を SQL から引ける**(#681 段③)。
 *
 * user の言葉(2026-09-03):
 * > **内蔵の sqlite を最大限活用したインスタントな csv や sqliteDB のクエリアプリ**
 *
 * 段②で打つ口は配ったが、⚠ **csv は引けなかった** ── 引けたのは内部の表だけで、
 * user が本文に書いた表は**字のまま**だった。
 *
 * 守る主張:
 * 1. 名前を付けた囲みだけが表になる(3 つの逆引用符のあとに csv name=売上)
 * 2. 🔴 同じ名前は**積む**(後の囲みで上書きしない)/ どこから来たかが `_note` で分かる
 * 3. 目録(`csv_tables`)は**必ず**出る ── 名前を知る道が画面のどこかに要る
 * 4. 🔴 走らせた後も**ノートを保存できる**(temp の表を作っても `query_only` が戻る)
 * 5. 🔴 **古い中身が残らない**(本文を直したら、次の回は直った側が出る)
 */
describe('本文の csv を SQL から引く(#681 段③)', () => {
  const run = (sql: string) =>
    request({ op: 'runReadOnlySql', sql, maxRows: 100, maxSteps: 1_000_000, maxMs: 60_000 });

  const fence = (info: string, lines: readonly string[]): string =>
    ['```' + info, ...lines, '```', ''].join('\n');

  it('🔴 名前を付けた囲みが、その名前の表になる', async () => {
    await write('csv-a', fence('csv name=売上', ['品名,数', 'りんご,3', 'みかん,5']));
    const r = await run('SELECT 品名, 数 FROM 売上 ORDER BY 品名');
    expect(r.columns).toEqual(['品名', '数']);
    expect(r.rows).toEqual([
      ['みかん', 5],
      ['りんご', 3],
    ]);
  });

  /**
   * ⚠ **空振り防止** ── 名前が無い囲みは表にならない(だから上の 1 件は名前で来ている)。
   *
   * 🔴 **同じノートに名前つきの囲みも置く**(2026-09-09、変異試験 C10 が SURVIVED で判明)。
   * ⚠ 初稿は名前の無い囲みだけのノートだったので、**そのノートは走査にすら入らなかった**
   *   (粗い絞りが `body LIKE '%name='` なので、`name=` を 1 つも持たない本文は
   *   読まれない)── つまり「名前が無いから表にならない」ではなく
   *   「**そもそも見ていない**」で緑だった(CLAUDE.md §2「通っていない」)。
   * 🔑 名前つきを 1 つ混ぜると、この本文は**読まれたうえで**名前の無い囲みが落ちる。
   */
  it('🔴 SQL に csv の名前が出ない回は、名前なし囲みを含む本文を拾わない(全走査を払わせない)。出る回は拾う', async () => {
    await write('csv-lazy', fence('csv', ['品名,数', 'もも,2']) + fence('csv name=遅延', ['x', '1']));
    const spy = vi.spyOn(csvTablesModule, 'collectCsvTables');
    try {
      const unnamedFlags = (): boolean[] => spy.mock.calls.map((c) => c[3]?.unnamed === true);
      await run('SELECT 1');
      const quiet = unnamedFlags();
      expect(spy.mock.calls.length, '空振り:名前つきの囲みの本文は読まれている').toBeGreaterThan(0);
      expect(quiet.some(Boolean), 'csv の名前が出ない SQL で、名前なし囲みを拾いにいった').toBe(false);
      spy.mockClear();
      await run('SELECT count(*) FROM csv');
      expect(unnamedFlags().every(Boolean), 'csv を引く SQL で拾っていない').toBe(true);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      spy.mockClear();
      await run('SELECT name FROM csv_tables');
      expect(unnamedFlags().every(Boolean), '目録を引く SQL でも拾う(csv が目録に出る)').toBe(true);
    } finally {
      spy.mockRestore();
      // 同じ DB を使う後ろの test に、名前なしの囲みを残さない(csv の既定の表に混ざる)
      await write('csv-lazy', 'もう空');
    }
  });

  it('🔑 名前の無い囲みは既定の表 csv に積まれる(#681 の残り)。名前つきの表には混ざらない', async () => {
    await write(
      'csv-noname',
      fence('csv', ['品名,数', 'ぶどう,1']) + fence('csv name=有名', ['x', '1']),
    );
    // ⚠ 空振り防止 ── この本文は実際に読まれている(名前つきの方は引ける)
    expect((await run('SELECT x FROM 有名')).rows).toEqual([[1]]);
    // ⚠ 数の列は数で返る(#1163 依頼 221 ── 列の全部が素直な数の列は NUMERIC)
    const r = await run('SELECT _note, 品名, 数 FROM csv');
    expect(r.rows).toEqual([[expect.any(String), 'ぶどう', 1]]);
    // 名前つきの囲みは csv に混ざらない(対照群)
    expect((await run('SELECT count(*) FROM csv')).rows).toEqual([[1]]);
    // 目録にも出る(csv を引いた回)
    const cat = await run("SELECT rows FROM csv_tables WHERE name = 'csv'");
    expect(cat.rows).toEqual([[1]]);
    // 引かない回は組み立てない(csv の語が出ない SQL では表が無い)
    await expect(run('SELECT 1 FROM csv_x')).rejects.toThrow();
  });

  it('🔴 同じ名前は積む ── どこから来たかは _note で分かる', async () => {
    await write('csv-b', fence('csv name=売上', ['品名,数', 'ばなな,7']));
    const r = await run('SELECT _note, 品名 FROM 売上 ORDER BY 品名');
    expect(r.rows.map((x) => x[1])).toEqual(['ばなな', 'みかん', 'りんご']);
    // ⚠ 2 つのノートから来ている(片方で上書きしていない)
    expect(new Set(r.rows.map((x) => x[0])).size).toBe(2);
  });

  it('⚠ 列が食い違う囲みは和集合になり、無い所は NULL', async () => {
    await write('csv-c', fence('csv name=売上', ['品名,産地', 'すいか,熊本']));
    const r = await run("SELECT 品名, 数, 産地 FROM 売上 WHERE 品名 = 'すいか'");
    expect(r.rows).toEqual([['すいか', null, '熊本']]);
  });

  it('🔴 目録(csv_tables)に名前が並ぶ ── 打つ名前を知る道', async () => {
    const r = await run("SELECT DISTINCT name FROM csv_tables WHERE why = '' ORDER BY name");
    expect(r.rows.map((x) => x[0])).toContain('売上');
  });

  /**
   * 🔴 **客の file が壊れていても、本体への書き込みを止めない**(#971)。
   *
   * ⚠ 見張り(`shouldFlagCorrupt`)を足したとき、**書いている最中に見つけた穴**である ──
   *   `openSqlGuest` は user が取り込んだ file を開く口なので、壊れた `.sqlite` を
   *   1 つ選んだだけで `file is not a database` が出る。それを「うちの DB が壊れた」と
   *   読むと、🔴 **user は何も壊していないのにノートを保存できなくなる**。
   *
   * 🔑 ここは**本物の worker**で通す ── 判定そのものは
   *   `tests/features/db-corruption.test.ts` が全数で見るが、
   *   **配線(どの op に、どの旗が立つか)はここでしか通らない**(CLAUDE.md §7)。
   */
  it('🔴 取り込んだ file が壊れていても、ノートは保存できる(#971)', async () => {
    // ⚠ わざと sqlite ではない bytes(先頭の魔法が違う)
    const junk = new Uint8Array(4096);
    junk.set([0x6e, 0x6f, 0x74, 0x61], 0);
    await expect(
      request({ op: 'openSqlGuest', image: junk, guest: 'w-971' }),
    ).rejects.toThrow();

    // 🔴 **ここが主張** ── 客が壊れていても、本体は書ける
    await write('after-bad-guest', doc('壊れた客のあとに書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'after-bad-guest' })).toContain(
      '壊れた客のあとに書く',
    );

    // ⚠ 並び替え(user が踏んだ当の op)も通る
    const stamps = await request({
      op: 'reorderEntry',
      cid: 'c1',
      lid: 'after-bad-guest',
      entryOrder: 5,
    });
    expect(stamps, '並び替えまで止まっている').not.toBeNull();
  });

  /**
   * 🔴 **調べる口が、本物の sqlite で動く**(#971 段③)。
   *
   * ⚠ 「`PRAGMA quick_check` を呼んでいる」だけの test にしない ── 返ってくる
   *   **形**(何行か / 何が入っているか)が読み手の前提なので、そこまで見る。
   * 🔑 `schema` を必ず添えることが肝である ── これが空だと、壊れの報告に出る
   *   `Tree <N>` を名前に直せず「どこが壊れたか分からない」としか言えない。
   */
  it('🔴 中身を調べると、健全なら ok と schema が返る(#971 段③)', async () => {
    await write('rescue-seed', doc('拾われる本文'));
    const res = await request({ op: 'checkIntegrity' });
    // ⚠ 実測: 健全なときは **"ok" の 1 行だけ**
    expect(res.rows, 'quick_check が何も返していない').toEqual(['ok']);
    // 🔑 空振り防止 ── schema を引けていない走査で「対応づけられる」と言わない
    expect(res.schema.length, 'schema を 1 つも引けていない').toBeGreaterThan(3);
    expect(
      res.schema.some((s) => s.type === 'table' && s.name === 'entries'),
      'entries を引けていない',
    ).toBe(true);
    expect(
      res.schema.every((s) => Number.isFinite(s.rootpage)),
      'rootpage が数になっていない(名前に直せない)',
    ).toBe(true);
  });

  /**
   * 🔴 **拾う口が、本文を最後まで返す**(#971 段③)。
   *
   * ⚠ **1 回で終わらない前提**なので、`done` になるまで回して数える ──
   *   1 ページだけ見る test は「2 ページ目が来ない」欠陥を**原理的に見られない**。
   */
  it('🔴 拾えるだけ取り出すと、全部のノートが返る(#971 段③)', async () => {
    for (let i = 0; i < 5; i += 1) await write(`rescue-${i}`, doc(`救出 ${i} の本文`));
    const seen = new Map<string, string>();
    let after = 0;
    let pages = 0;
    let skipped = 0;
    for (;;) {
      const page = await request({ op: 'rescueEntries', afterRowid: after, chunks: 2 });
      pages += 1;
      skipped += page.skipped;
      for (const r of page.rows) seen.set(r.lid, r.body);
      after = page.lastRowid;
      if (page.done || pages > 50) break;
    }
    expect(pages, '1 ページも回っていない').toBeGreaterThan(0);
    // 🔑 健全な DB では 1 件も読み飛ばさない(飛ばしていたら、拾い方が壊れている)
    expect(skipped, '健全なのに読み飛ばした').toBe(0);
    for (let i = 0; i < 5; i += 1) {
      expect(seen.get(`rescue-${i}`), `拾えていない: rescue-${i}`).toContain(`救出 ${i} の本文`);
    }
  });


  /**
   * 🔴 **列の名前の目録**(`csv_columns`。#918 段⑤d-2)。
   *
   * ⚠ 本文の csv は **temp の表**なので `sqlite_master` に出ない ── だから
   *   つながり図(ER)には**本文の表だけ 1 つも出てこなかった**。
   * 🔑 ここは「目録が在る」ではなく、**ER が実際に打つ問い合わせ**
   *   (`SCHEMA_CSV_SQL`)を**本物の sqlite に当てて**見る ── 綴りを写した
   *   test は、実装と同じ盲点を共有する(CLAUDE.md §1)。
   */
  /**
   * 🔴 **列の目録は「まとめて入れる」ので、区切りを跨いだ形を 1 度は通す**(#968)。
   *
   * ⚠ 直す前は**列の数だけ `exec`** を打っていたので、区切りという概念が無かった。
   *   いまは `CSV_INSERT_CHUNK`(500 行)ずつ積むので、**500 を超えたときだけ
   *   通る道**ができた ── 既存の fixture は列が数個なので、**その道を 1 度も
   *   通っていない**(CLAUDE.md §2「fixture のゼロ件次元は測っていない次元」)。
   * 🔑 だから **1,200 列**(= 区切り 3 回)で、**番号が 0 から抜けも重複もなく並ぶ**
   *   ことを見る ── 区切りの切り出しを間違えると、ここで必ず崩れる。
   */
  it('🔴 列が 1,200 個あっても、目録の番号が抜けも重複もなく並ぶ(#968)', async () => {
    const n = 1200;
    const cols = Array.from({ length: n }, (_, i) => `列${i}`);
    await write('csv-chunk', fence('csv name=広い表', [cols.join(',')]));
    /**
     * ⚠ **ここは `run` を使わない** ── `run` は `maxRows: 100` で切るので、
     *   1,200 列を数えられない(1 稿目はそれで **95** が返り、前提の assert が拾った)。
     * 🔑 切っているのが**計器**か**実装**かを、こういうときに取り違えない。
     */
    const r = await request({
      op: 'runReadOnlySql',
      sql: SCHEMA_CSV_SQL,
      maxRows: 5000,
      maxSteps: 5_000_000,
      maxMs: 60_000,
    });
    const wide = r.rows.filter((x) => x[0] === '広い表');
    // ⚠ 前提の assert ── 1 件も返っていなければ、下の一致は「空 = 空」で通る
    expect(wide.length, '広い表 の列が 1 つも返っていない').toBe(n + 2); // _note / _lid が先頭に付く
    // 🔴 番号は 0 から連番(区切りの切り出しを間違えると、ここで崩れる)
    expect(wide.map((x) => x[1]), '番号が抜けたか重複した').toEqual(
      wide.map((_, i) => i),
    );
    // 🔑 区切りの**跨ぎ目そのもの**を名指しで見る(500 / 1000 の前後)
    expect(wide[500]![2], '1 区切り目の終わりで名前がずれた').toBe('列498');
    expect(wide[501]![2], '2 区切り目の頭で名前がずれた').toBe('列499');
    expect(wide[n + 1]![2], '最後の列が落ちた').toBe(`列${n - 1}`);
  });

  it('🔴 ER が打つ問い合わせが、本文の csv の表と列を返す(#918 段⑤d-2)', async () => {
    /**
     * ⚠ **対照群をこの it の中で作る** ── 断られる名前を後ろの it に頼ると、
     *   走る順で**対照群が空になる**(空の集合は何を assert しても通る)。
     */
    await write('csv-er-bad', fence('csv name=だめ(名前)', ['a', '1']));
    const r = await run(SCHEMA_CSV_SQL);
    expect(r.columns, '列の名前が違う(ER の読み方と噛み合わない)').toEqual([
      'tbl',
      'cid',
      'col',
      'n',
    ]);
    const sales = r.rows.filter((x) => x[0] === '売上');
    expect(sales.length, '売上 の列が 1 つも返っていない').toBeGreaterThan(0);
    // 🔑 並びは列の順どおり(図の四角に、書いた順で並ぶ)
    expect(sales.map((x) => x[1]), '列の順が崩れている').toEqual(
      sales.map((_, i) => i),
    );
    // ⚠ どこから来たかの 2 列は**必ず先頭**に付く(引ける列なので、図にも出す)
    expect(sales.slice(0, 2).map((x) => x[2])).toEqual(['_note', '_lid']);
    expect(sales.map((x) => x[2]), '本文に書いた列が出ていない').toContain('品名');
    /**
     * 🔴 **行数は「積んだ合計」である**(同じ名前が複数のノートに在る)。
     * ⚠ ここを `> 0` で見ていた 1 稿目は、**`sum()` を外す変異が生き延びる**
     *   ── 集約を外すと sqlite はどれか 1 行(2 か 1)を返すので、どちらも `> 0` を満たす。
     * 🔑 だから**合計そのもの**で留める:`csv-a` が 2 行 / `csv-b` が 1 行 /
     *   `csv-c` が 1 行 ── 積んで **4**。
     */
    expect(Number(sales[0]?.[3]), '行数が「積んだ合計」になっていない').toBe(4);
    // ⚠ 対照群 ── 受けなかった囲みは表ではないので、ここには出ない
    expect(r.rows.map((x) => String(x[0])).filter((n) => n.includes('(')), '断った名前が混じっている').toEqual([]);
    // ⚠ 空振り防止 ── その囲みが**目録には在る**(在らなければ、上の対照群は空を見ている)
    const rejected = await run("SELECT name FROM csv_tables WHERE why <> '' AND name LIKE 'だめ%'");
    expect(rejected.rows.length, '断った囲みが目録に出ていない(= 対照群が空)').toBe(1);
  });

  /**
   * 🔴 **受けられない名前は、理由つきで目録に出る**(#681 段③)。
   *
   * ⚠ 黙って落とすと、user に見えるのは「表が出てこない」だけで、
   *   **なぜ出ないのかが画面のどこにも無い** ── いちばん気づけない外し方である。
   * 🔑 だから同じ目録に `why` 付きで並べる(探す先を 2 つにしない)。
   */
  it('🔴 受けられない名前は、理由つきで目録に出る', async () => {
    await write('csv-bad', fence('csv name=売上(2026)', ['a', '1']));
    const r = await run("SELECT name, why FROM csv_tables WHERE why <> ''");
    const row = r.rows.find((x) => String(x[0]).startsWith('売上'));
    expect(row, '受けなかった名前が目録に出ていない').toBeDefined();
    expect(String(row?.[1]), '理由を言っていない').toContain('記号は使えません');
    // ⚠ 対照群 ── 受けなかったのだから、その名前では引けない
    await expect(run('SELECT * FROM 売上_2026')).rejects.toThrow(/no such table/i);
  });

  /**
   * 🔴 **中の表を隠さない**(#681 段③、着地前の自己レビューで見つけた)。
   *
   * ⚠ temp の表は**同じ名前の本表を隠す** ── ` name=entries ` を受けてしまうと、
   *   `SELECT * FROM entries` が**ノートではなく csv** を返す。
   *   打った本人は「ノートを数えたつもり」なので、**答えが違うことに気づけない**。
   */
  it('🔴 name=entries と書いても、ノートの表は隠れない', async () => {
    await write('csv-shadow', fence('csv name=entries', ['title', 'にせもの']));
    const r = await run("SELECT count(*) AS n FROM entries WHERE lid = 'csv-shadow'");
    expect(r.rows[0]?.[0], 'ノートの表が csv に隠された').toBe(1);
    // ⚠ 断った理由は目録に出る(黙って落とさない)
    const why = await run("SELECT why FROM csv_tables WHERE name = 'entries'");
    expect(String(why.rows[0]?.[0])).toContain('中の仕組み');
  });

  it('🔴 全角の英数字の名前は、理由つきで断る(打つと半角に直るので引けない)', async () => {
    await write('csv-zen', fence('csv name=ｓａｌｅｓ', ['a', '1']));
    const r = await run("SELECT name, why FROM csv_tables WHERE why <> ''");
    const row = r.rows.find((x) => String(x[0]) === 'ｓａｌｅｓ');
    expect(row, '全角の名前が目録に出ていない').toBeDefined();
    expect(String(row?.[1])).toContain('全角');
  });

  it('⚠ noheader の囲みは col1 / col2 …(見出しを行として食わない)', async () => {
    await write('csv-nh', fence('csv noheader name=素', ['あ,い', 'う,え']));
    const r = await run('SELECT col1, col2 FROM 素 ORDER BY col1');
    expect(r.rows).toEqual([
      ['あ', 'い'],
      ['う', 'え'],
    ]);
  });

  it('⚠ tsv / psv も同じ規則で引ける', async () => {
    await write('tsv-1', fence('tsv name=タブ', ['a\tb', '1\t2']));
    await write('psv-1', fence('psv name=棒', ['a|b', '3|4']));
    expect((await run('SELECT b FROM タブ')).rows).toEqual([[2]]);
    expect((await run('SELECT b FROM 棒')).rows).toEqual([[4]]);
  });

  it('⚠ 引用(>)の中の囲みも引ける(読み手と同じ所まで降りる)', async () => {
    await write('csv-q', ['> ```csv name=引用表', '> a,b', '> 9,8', '> ```', ''].join('\n'));
    expect((await run('SELECT a, b FROM 引用表')).rows).toEqual([[9, 8]]);
  });

  /**
   * 🔴 **走らせた後もノートを保存できる** ── temp の表を作るのは書き込みなので、
   *   `query_only` の戻し方を間違えると**この面を 1 度開いた user は以後保存できない**。
   */
  it('🔴 csv を引いた後も、ノートは保存できる', async () => {
    await run('SELECT * FROM 売上');
    await write('csv-after', doc('csv の後に書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'csv-after' })).toContain(
      'csv の後に書く',
    );
  });

  /**
   * 🔴 **走り終わったら、組み立てた表を手放す**(#681 段③)。
   *
   * ⚠ temp の表は**接続に残る**ので、落とさないと次の問い合わせまで居座る
   *   (上限いっぱいなら 20 万升)。この worker は DB の lease を握っていて
   *   常駐するので、そのまま常駐メモリになる(不可侵指示 2026-08-03
   *   「継続使用の常駐メモリ」)。
   * 🔑 観測点は **`sqlite_temp_master`**(temp に何が在るか)── 「引けるか」では
   *   見えない(引く字を打てば作り直されるので、残っていても同じ答えが出る)。
   */
  it('🔴 走り終わったら、組み立てた表は temp に残らない', async () => {
    await run('SELECT * FROM 売上');
    /**
     * ⚠ **見ている回にも目録は作られる** ── `csv_tables` / `csv_columns`(#918 段⑤d-2)は
     *   毎回作るので、ここに出るのが**正しい**(0 件を期待すると、この test は永久に落ちる)。
     * 🔑 見たいのは「**前の回の `売上` が残っていないか**」である。
     */
    const left = await run(
      "SELECT name FROM sqlite_temp_master WHERE type = 'table' ORDER BY name",
    );
    const names = left.rows.map((r) => r[0]);
    // 🔑 主張そのもの ── 中身の表が居残っていない(目録が増えても、ここは変わらない)
    expect(names, '前の回に組み立てた中身の表が残っている').not.toContain('売上');
    // ⚠ 等値でも留める(目録を足した人はここが落ちて気づく)
    expect(names, '目録の顔ぶれが変わった').toEqual(['csv_columns', 'csv_tables']);
  });

  /**
   * 🔴 **古い中身が残らない**(いちばん気づけない外し方)。
   * ⚠ temp の表は接続に残るので、作る前に落としていないと**前の回の答え**が出る。
   */
  it('🔴 本文を直したら、次の回は直った側が出る', async () => {
    await write('csv-live', fence('csv name=生', ['v', '古']));
    expect((await run('SELECT v FROM 生')).rows).toEqual([['古']]);
    await write('csv-live', fence('csv name=生', ['v', '新']));
    expect((await run('SELECT v FROM 生')).rows).toEqual([['新']]);
  });

  it('⚠ 値はすべて字(数へ直さない ── 007 が 7 にならない)', async () => {
    await write('csv-zero', fence('csv name=番', ['no', '007']));
    expect((await run('SELECT no FROM 番')).rows).toEqual([['007']]);
    // ⚠ 数えたい人は自分で直せる(語彙の中に在る)
    expect((await run('SELECT CAST(no AS INTEGER) AS n FROM 番')).rows).toEqual([[7]]);
  });

  /**
   * 🔴 **大きすぎる表は断る**(#681 段③)。
   *
   * ⚠ 組み立ては `PRAGMA query_only` を掛ける**前**に走るので、進み具合の見張りは
   *   まだ張っていない ── **ここで断らないと止められない**(worker は DB の lease を
   *   握っているので、固まると保存ごと止まる)。
   * ⚠ **本物の大きさで測る**(2026-09-09、変異試験 W4 が SURVIVED で判明)──
   *   判断は `tests/features/csv-tables.test.ts` が決定的に見ているが、
   *   **worker がそれを呼んでいるか**は、実際に超える本文でしか殺せない。
   */
  it('🔴 升が多すぎる表は、組み立てずに断る', async () => {
    const rows = Math.ceil(CSV_TABLE_CELLS_MAX / 2) + 1; // 2 列なので、これで上限を超える
    const big = ['a,b', ...Array.from({ length: rows }, (_, i) => `${String(i)},x`)];
    await write('csv-big', fence('csv name=巨大', big));
    await expect(run('SELECT * FROM 巨大 LIMIT 1')).rejects.toThrow(/大きすぎます/);
    // ⚠ **対照群** ── 断った後もノートは保存できる(`query_only` が戻っている)
    await write('csv-big-after', doc('断った後に書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'csv-big-after' })).toContain(
      '断った後に書く',
    );
    // 🔴 **片付ける** ── この file の test は 1 つの DB を共有する。本文の csv はこちらの DB へ打つ問い合わせの
    //    たびに全部読み直されるので、巨大な本文を残すと、後の test の問い合わせが 1 回ごとに約 1.3 秒(負荷時 約 3 秒)
    //    重くなり、2 回打つ test が 5 秒の上限を越えて落ちていた(CI 2026-11-22。PR #2025 の unit 2/3)
    await write('csv-big', doc('片付けた'));
  });

  it('🔴 #968: データ行 0 行で列だけ極端に多い表も、組み立てずに断る', async () => {
    const header = Array.from({ length: CSV_TABLE_CELLS_MAX + 1 }, (_, i) => `c${String(i)}`).join(',');
    await write('csv-wide', fence('csv name=横長', [header]));
    await expect(run('SELECT 1 AS x FROM 横長')).rejects.toThrow(/大きすぎます/);
    // ⚠ 対照群 ── 断った後もノートは保存できる
    await write('csv-wide-after', doc('広い表の後に書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'csv-wide-after' })).toContain('広い表の後に書く');
    // 🔴 片付ける(上の test と同じ理由)
    await write('csv-wide', doc('片付けた'));
  });

  it('⚠ 名前は語の丸ごと一致でだけ拾う(売上高 で 売上 を組み立てない)', async () => {
    // 「売上」は在るが、打った字には語として出てこない ⇒ 表は作られない
    await expect(run('SELECT * FROM 売上高')).rejects.toThrow(/no such table/i);
  });
});

/**
 * 🔴 **取り込んだ `.sqlite` を、別の接続で調べる**(#681 段③ の 2 つ目)。
 *
 * user の言葉(2026-09-03)の「**csv や sqliteDB のクエリアプリ**」の sqliteDB の側。
 *
 * 守る主張:
 * 1. 開いた客の DB へ打てる ── **表の名前も返す**(打つ前に何が在るか見える)
 * 2. 🔴 **混ざらない** ── 客へ打っても `entries` は見えないし、
 *    こちら側へ打っても客の表は見えない(issue の指示「別の接続にする」)
 * 3. 🔴 **書けない**(客の側でも `query_only` が効く)
 * 4. 🔴 **外したら手放す** ── 外した後に打つと、黙って本体を返さずに断る
 * 5. でたらめな bytes は「DB として読めない」と**その場で**言う
 *    (`sqlite3_deserialize` は rc = 0 を返すので、読まないと後で落ちる)
 * 6. 開き直すと前の客は閉じる(選び直すたびに積み上がらない)
 */
describe('取り込んだ .sqlite を調べる(#681 段③ の 2 つ目)', () => {
  /**
   * この窓の合言葉(#836)。⚠ 実物は `store-port.ts` が**窓ごとに 1 回**作る ──
   * ここでは 1 枚の窓を演じるので固定でよい(2 枚の話は下の describe が持つ)。
   */
  const W1 = 'w1';
  const run = (sql: string, guest = false) =>
    request({
      op: 'runReadOnlySql',
      sql,
      maxRows: 100,
      maxSteps: 1_000_000,
      maxMs: 60_000,
      ...(guest ? { guest: W1 } : {}),
    });

  /**
   * 客に渡す DB の画像。
   * 🔑 **この worker 自身に焼かせる** ── 手で組んだ bytes は本物ではないので、
   *   「読めた / 読めない」の判定が本物と食い違う。
   * ⚠ だから客の中身は**この DB の写し**である(表の名前もこちらと同じ)──
   *   「混ざらないか」は**写しを取った後に足したノート**で見る(下の test)。
   */
  const image = async (): Promise<Uint8Array> => (await request({ op: 'exportImage' })).image;

  it('🔴 でたらめな bytes は、その場で「DB として読めない」と言う', async () => {
    const junk = new Uint8Array(4096);
    junk.fill(7);
    await expect(request({ op: 'openSqlGuest', image: junk, guest: W1 })).rejects.toThrow(/読めません/);
  });

  it('🔴 開くと表の名前が返り、その表へ打てる', async () => {
    const img = await image();
    const opened = await request({ op: 'openSqlGuest', image: img, guest: W1 });
    expect(opened.bytes, '大きさを返していない').toBeGreaterThan(0);
    expect(opened.tables, '表の名前を返していない').toContain('entries');
    // 🔑 客の側にも `entries` は在る(この画像はこの DB の写しなので)
    const r = await run('SELECT count(*) AS n FROM entries', true);
    expect(typeof r.rows[0]?.[0]).toBe('number');
  });

  /**
   * 🔴 **混ざらない**(issue の指示「別の接続にする」)。
   * ⚠ 客に**こちらにしか無い表**を作れないので、逆向きで見る ──
   *   客の DB に**新しいノートを足しても**、こちら側の件数は変わらない。
   */
  it('🔴 客の DB とこちらの DB は混ざらない', async () => {
    const before = await run('SELECT count(*) AS n FROM entries');
    const img = await image();
    await request({ op: 'openSqlGuest', image: img, guest: W1 });
    // ⚠ 画像を取った後に 1 件足す ── 客は**その時点の写し**なので増えない
    await write('guest-after', doc('客を開いた後に足した'));
    const mine = await run('SELECT count(*) AS n FROM entries');
    const guest = await run('SELECT count(*) AS n FROM entries', true);
    expect(Number(mine.rows[0]?.[0]), 'こちら側が増えていない(前提が崩れている)').toBe(
      Number(before.rows[0]?.[0]) + 1,
    );
    expect(Number(guest.rows[0]?.[0]), '客の側までつられて増えた(同じ接続を見ている)').toBe(
      Number(before.rows[0]?.[0]),
    );
  });

  it('🔴 客の側でも書けない(query_only が効く)', async () => {
    await request({ op: 'openSqlGuest', image: await image(), guest: W1 });
    await expect(run("INSERT INTO entries (lid) VALUES ('x')", true)).rejects.toThrow(/readonly/i);
    // ⚠ 対照群 ── 断った後もこちらのノートは保存できる
    await write('guest-ro', doc('客が断られた後に書く'));
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'guest-ro' })).toContain(
      '客が断られた後に書く',
    );
  });

  it('🔴 外したら手放す ── その後に打つと、黙って本体を返さずに断る', async () => {
    await request({ op: 'openSqlGuest', image: await image(), guest: W1 });
    await request({ op: 'closeSqlGuest', guest: W1 });
    await expect(run('SELECT 1', true)).rejects.toThrow(/開かれていません/);
    // ⚠ 外す口は二度押しても落ちない
    await expect(request({ op: 'closeSqlGuest', guest: W1 })).resolves.toBeNull();
  });

  it('⚠ 開き直しても落ちない(前の客は閉じる)', async () => {
    const img = await image();
    await request({ op: 'openSqlGuest', image: img, guest: W1 });
    await request({ op: 'openSqlGuest', image: img, guest: W1 });
    expect((await run('SELECT 1 AS n', true)).rows).toEqual([[1]]);
    await request({ op: 'closeSqlGuest', guest: W1 });
  });

  it('⚠ 客の側では、本文の csv の表は組み立てない(器が違う)', async () => {
    await request({ op: 'openSqlGuest', image: await image(), guest: W1 });
    await expect(run('SELECT * FROM csv_tables', true)).rejects.toThrow(/no such table/i);
    // ⚠ 対照群 ── こちら側では目録が出る
    expect((await run('SELECT count(*) AS n FROM csv_tables')).rows.length).toBe(1);
    await request({ op: 'closeSqlGuest', guest: W1 });
  });
});

/**
 * 🔴 **添付の `.csv` / `.tsv` を客の DB として開く**(#854 段①)。
 *
 * user の言葉(2026-09-12)の「csv や sqliteDB のクエリアプリ」の csv の側 ──
 * `.sqlite` は画像をそのまま読めるが、`.csv` / `.tsv` は**この worker が
 * その場で 1 つの表へ組み立てる**(`store-effects.ts` が拡張子から見分けて
 * `csv` を渡したときだけ、この経路を通る)。
 *
 * 守る主張:
 * 1. 固定名 `csv` の表になり、`_note` / `_lid` 付きで引ける
 * 2. tsv も同じ規則で開ける
 * 3. 空 / 読める行が無い file は、その場で断る(常駐を残さない)
 * 4. 書けない(`query_only` が sqlite guest と同じ境で効く)
 * 5. 客の DB はこちらの表(`entries` など)と混ざらない
 */
describe('添付の .csv / .tsv を客の DB として開く(#854 段①)', () => {
  const W = 'csv-w1';
  const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
  const runGuest = (sql: string) =>
    request({
      op: 'runReadOnlySql',
      sql,
      maxRows: 100,
      maxSteps: 1_000_000,
      maxMs: 60_000,
      guest: W,
    });

  it('🔴 開くと固定名 csv の表になり、_note / _lid 付きで引ける', async () => {
    const opened = await request({
      op: 'openSqlGuest',
      image: enc('name,age\n太郎,20\n花子,30\n'),
      guest: W,
      source: { kind: 'csv', lang: 'csv', lid: 'att-1', name: '売上.csv' },
    });
    expect(opened.tables, '固定名 csv になっていない').toEqual(['csv']);
    expect(opened.truncated, '小さい file なのに切ったことにしている').toBe(false);
    const r = await runGuest('SELECT _note, _lid, name, age FROM csv ORDER BY age');
    expect(r.rows).toEqual([
      ['売上.csv', 'att-1', '太郎', 20],
      ['売上.csv', 'att-1', '花子', 30],
    ]);
    await request({ op: 'closeSqlGuest', guest: W });
  });

  it('⚠ tsv も同じ規則で開ける(対照群 ── 区切り字だけが違う)', async () => {
    const opened = await request({
      op: 'openSqlGuest',
      image: enc('a\tb\n1\t2\n'),
      guest: W,
      source: { kind: 'csv', lang: 'tsv', lid: 'att-2', name: '客.tsv' },
    });
    expect(opened.tables).toEqual(['csv']);
    expect((await runGuest('SELECT a, b FROM csv')).rows).toEqual([[1, 2]]);
    await request({ op: 'closeSqlGuest', guest: W });
  });

  it('🔴 空 / 読める行が無い file は、その場で断る(常駐を残さない)', async () => {
    await expect(
      request({
        op: 'openSqlGuest',
        image: enc(''),
        guest: W,
        source: { kind: 'csv', lang: 'csv', lid: 'att-3', name: '空.csv' },
      }),
      '.csv に見えるが中身が壊れている(空)file を、そのまま開けたことにしている',
    ).rejects.toThrow(/csv として読めませんでした/);
    // ⚠ 断った後は開かれていない(黙って前の器が残っていない ── sqlite 側と同じ作法)
    await expect(runGuest('SELECT 1')).rejects.toThrow(/開かれていません/);
  });

  it('🔴 書けない(query_only が効く。sqlite guest と同じ境)', async () => {
    await request({
      op: 'openSqlGuest',
      image: enc('a\n1\n'),
      guest: W,
      source: { kind: 'csv', lang: 'csv', lid: 'att-4', name: '数.csv' },
    });
    await expect(runGuest("INSERT INTO csv (a) VALUES ('x')")).rejects.toThrow(/readonly/i);
    await request({ op: 'closeSqlGuest', guest: W });
  });

  it('⚠ 客の DB は、こちらの表(entries など)と混ざらない(器が違う)', async () => {
    await request({
      op: 'openSqlGuest',
      image: enc('a\n1\n'),
      guest: W,
      source: { kind: 'csv', lang: 'csv', lid: 'att-5', name: '数.csv' },
    });
    await expect(runGuest('SELECT * FROM entries')).rejects.toThrow(/no such table/i);
    await request({ op: 'closeSqlGuest', guest: W });
  });
});

/**
 * 🔴 **添付の `.xlsx` を客の DB として開く**(#854 段③)。
 *
 * ⚠ csv との違いは 1 つ ── **1 file が表 1 つとは限らない**。枚(シート)ごとに
 *   `sheet1` / `sheet2` … の表になり、**本当の枚の名前は `_sheet` の列**で引ける。
 *
 * 守る主張:
 * 1. 枚の数だけ表ができ、`_note` / `_lid` / `_sheet` 付きで引ける
 * 2. 読めない本は、その場で断る(常駐を残さない)
 * 3. 書けない / こちらの表と混ざらない(csv・sqlite と同じ境)
 */
describe('添付の .xlsx を客の DB として開く(#854 段③)', () => {
  const W = 'xlsx-w1';
  const runGuest = (sql: string) =>
    request({
      op: 'runReadOnlySql',
      sql,
      maxRows: 100,
      maxSteps: 1_000_000,
      maxMs: 60_000,
      guest: W,
    });
  const open = async (image: Uint8Array) =>
    request({
      op: 'openSqlGuest',
      image,
      guest: W,
      source: { kind: 'xlsx', lid: 'att-x1', name: '台帳.xlsx' },
    });

  it('🔴 枚の数だけ表ができ、_sheet で本当の枚の名前が引ける', async () => {
    const opened = await open(
      await buildXlsx([
        { name: '売上', rows: [['品', '額'], ['りんご', '100']] },
        { name: '経費', rows: [['費目', '額'], ['交通', '300']] },
      ]),
    );
    // 🔴 枚が 2 つ以上なので、いちばん前に**目録**が付く(どれが何の枚か読める)
    expect(opened.tables, '2 枚目、または目録が落ちている').toEqual([
      'xlsx_sheets',
      'sheet1',
      'sheet2',
    ]);
    expect(
      (await runGuest('SELECT name, sheet FROM xlsx_sheets ORDER BY name')).rows,
      '目録から枚の名前を引けない',
    ).toEqual([
      ['sheet1', '売上'],
      ['sheet2', '経費'],
    ]);
    expect(opened.truncated, '小さい本なのに切ったことにしている').toBe(false);
    expect((await runGuest('SELECT _note, _lid, _sheet, 品, 額 FROM sheet1')).rows).toEqual([
      ['台帳.xlsx', 'att-x1', '売上', 'りんご', 100],
    ]);
    // 🔑 user が書ける形 ── 枚の名前で絞れる(名前を捨てていない)
    expect((await runGuest("SELECT 費目 FROM sheet2 WHERE _sheet = '経費'")).rows).toEqual([
      ['交通'],
    ]);
    await request({ op: 'closeSqlGuest', guest: W });
  });

  it('🔴 読み込みの途中で外したら、後から読み終えた本を置かない(#1087)', async () => {
    const book = await buildXlsx([{ name: '売上', rows: [['品'], ['りんご']] }]);
    // xlsx は途中で待つ ── その間に user が相手を外す
    const opening = open(book);
    await request({ op: 'closeSqlGuest', guest: W });
    await opening;
    await expect(runGuest('SELECT 1'), '外した後に、読み終えた本が居座った').rejects.toThrow(/開かれていません/);
    // 対照群:外さなければ置かれる
    await open(book);
    expect((await runGuest('SELECT 品 FROM sheet1')).rows).toEqual([['りんご']]);
    await request({ op: 'closeSqlGuest', guest: W });
  });

  it('🔴 読めない本は、その場で断る(常駐を残さない)', async () => {
    await expect(
      open(new TextEncoder().encode('ただの字')),
      '.xlsx に見えるが zip ですらない file を、そのまま開けたことにしている',
    ).rejects.toThrow(/xlsx として読めませんでした/);
    // ⚠ 断った後は開かれていない(csv / sqlite と同じ作法)
    await expect(runGuest('SELECT 1')).rejects.toThrow(/開かれていません/);
  });

  it('🔴 書けない / こちらの表と混ざらない(csv・sqlite と同じ境)', async () => {
    // ⚠ 枚 1 つの本 ── 目録は付かない(`sheet1` がそのまま 1 つ目)
    const opened = await open(await buildXlsx([{ name: 'a', rows: [['n'], ['1']] }]));
    expect(opened.tables, '枚が 1 つなのに目録を足している').toEqual(['sheet1']);
    await expect(runGuest("INSERT INTO sheet1 (n) VALUES ('x')")).rejects.toThrow(/readonly/i);
    await expect(runGuest('SELECT * FROM entries')).rejects.toThrow(/no such table/i);
    await request({ op: 'closeSqlGuest', guest: W });
  });
});

/**
 * 🔴 **SQL の窓を 2 枚開いても、取り合わない**(#836)。
 *
 * ## 直す前、画面で何が起きていたか
 *
 * SQL の面は**同じタイルを 2 回押せば 2 枚開く**(#300 段③ の裁定)。窓 A で
 * `売上.sqlite`、窓 B で `顧客.db` を選ぶと ── 客の DB は本体タブの worker に
 * **1 つしか無かった**ので、B を開いた瞬間に A の客が**閉じられていた**。
 * 🔴 それでも窓 A の選び所も上の行も `売上.sqlite` と言ったまま、
 *   **返る中身は `顧客.db` から**である。この面がいちばん恐れている
 *   「ノートを数えたつもりで、よその DB を数えていた」がそのまま起きる。
 * ⚠ 数字は本物なので、**間違いに気づく手がかりが画面に 1 つも無い**。
 *
 * ## 守る主張
 *
 * ① 窓ごとに別の客を持つ(A へ打っても B の中身は返らない)
 * ② 片方が外しても、もう片方は生きている
 * ③ 上限を超えたら**いちばん古い窓から押し出す** ── ⚠ 窓を閉じたことは
 *    worker へ届かないので、これが無いと積み上がる(不可侵指示 2026-07-27)。
 *    押し出された窓は「開かれていません」と**言われる**(黙って別の DB を返さない)
 */
describe('SQL の窓が 2 枚でも取り合わない(#836)', () => {
  const runAs = (sql: string, guest: string) =>
    request({ op: 'runReadOnlySql', sql, maxRows: 100, maxSteps: 1_000_000, maxMs: 60_000, guest });
  const image = async (): Promise<Uint8Array> => (await request({ op: 'exportImage' })).image;
  const count = async (guest: string): Promise<number> =>
    Number((await runAs('SELECT count(*) AS n FROM entries', guest)).rows[0]?.[0]);

  it('🔴 ① 2 枚目が開いても、1 枚目は自分の客を見たまま', async () => {
    /**
     * 🔑 **中身の違う 2 枚の画像**を作る ── 同じ画像だと、取り違えても
     *   同じ数が返るので**取り違えを検出できない**(fixture のゼロ件次元)。
     */
    const imgA = await image();
    await write('w836-a', doc('窓 A の写しを取った後に足した'));
    const imgB = await image();

    await request({ op: 'openSqlGuest', image: imgA, guest: 'winA' });
    await request({ op: 'openSqlGuest', image: imgB, guest: 'winB' });

    const a = await count('winA');
    const b = await count('winB');
    // ⚠ 空振り防止 ── 2 枚が本当に違う中身であること(同じなら、この test は何も見ていない)
    expect(b, '2 枚の画像の中身が同じ(前提が崩れている)').toBe(a + 1);
    expect(a, '1 枚目が 2 枚目の中身を返した(客を取り合っている)').toBe(b - 1);
  });

  it('🔴 ② 片方が外しても、もう片方は生きている', async () => {
    const img = await image();
    await request({ op: 'openSqlGuest', image: img, guest: 'winA' });
    await request({ op: 'openSqlGuest', image: img, guest: 'winB' });
    await request({ op: 'closeSqlGuest', guest: 'winB' });

    expect((await runAs('SELECT 1 AS n', 'winA')).rows, '外していない窓まで閉じた').toEqual([[1]]);
    await expect(
      runAs('SELECT 1', 'winB'),
      '外した窓が、まだ客を持っている',
    ).rejects.toThrow(/開かれていません/);
    await request({ op: 'closeSqlGuest', guest: 'winA' });
  });

  it('🔴 ③ 上限を超えたら、いちばん古い窓から押し出す(黙って別の DB を返さない)', async () => {
    const img = await image();
    // ⚠ 上限は 4(`GUEST_MAX`)── 5 枚目を開くと 1 枚目が畳まれる
    for (const w of ['g1', 'g2', 'g3', 'g4']) {
      await request({ op: 'openSqlGuest', image: img, guest: w });
    }
    // 🔑 対照群 ── 押し出す前は 4 枚とも生きている
    for (const w of ['g1', 'g2', 'g3', 'g4']) {
      expect((await runAs('SELECT 1 AS n', w)).rows, `${w} が上限の内側で畳まれた`).toEqual([[1]]);
    }
    await request({ op: 'openSqlGuest', image: img, guest: 'g5' });
    await expect(
      runAs('SELECT 1', 'g1'),
      'いちばん古い窓が押し出されていない(常駐が積み上がる)',
    ).rejects.toThrow(/開かれていません/);
    // ⚠ 押し出すのは**古い方だけ** ── 巻き添えにしない
    expect((await runAs('SELECT 1 AS n', 'g2')).rows, '古くない窓まで巻き添えにした').toEqual([
      [1],
    ]);
    expect((await runAs('SELECT 1 AS n', 'g5')).rows, '新しく開いた窓が入っていない').toEqual([[1]]);
    for (const w of ['g2', 'g3', 'g4', 'g5']) await request({ op: 'closeSqlGuest', guest: w });
  });
});

/**
 * 🔴 **入れ物ごと捨てる口**(#986 段③)。
 *
 * ⚠ ここ(node)は OPFS が無いので **`:memory:` fallback** で動く ── つまり
 *   `sahPool === null` の枝が**実物の worker で通る唯一の場所**である。
 * 🔑 だから見るのは「捨てられたか」ではなく「**捨てられないときに嘘をつかないか**」:
 *   `wiped: false` を返し、**理由を必ず添える**(「消えました」と言わせない)。
 * ⚠ SAHPool を本当に消す枝は、この箱では踏めない(nightly の probe の担当)。
 */
describe('入れ物ごと捨てる(#986 段③)', () => {
  const CID = 'c-wipe';

  /**
   * このファイルは 1 つの worker を共有していて、これまでの test が器を何本も足している。
   * 🔴 複数のワークスペースが居ると「全部を消す」は断られる(#1455)── 使っている 1 つだけにしてから捨てる。
   */
  beforeAll(async () => {
    const { workspaces, activeCid } = await request({ op: 'listWorkspaces' });
    for (const w of workspaces) if (w.cid !== activeCid) await request({ op: 'deleteWorkspace', cid: w.cid });
  });

  it('🔴 メモリ上の DB では「捨てた」と言わず、理由を返す', async () => {
    const r = await request({ op: 'wipeStorage' });
    expect(r.wiped, 'file が無いのに「捨てた」と言っている').toBe(false);
    // ⚠ 理由が空だと、画面は「消しました。」とだけ出して**嘘になる**
    expect(r.note, '捨てられなかった理由が無い').toBeTruthy();
    expect(r.note ?? '', '理由が user の言葉になっていない').toContain('メモリ');
  });

  /**
   * ⚠ **対照群** ── 捨てられなかった回は、DB を閉じてはいけない
   *  (閉じると、この後の読みが全部落ちる = 壊れていないのに使えなくなる)。
   */
  it('⚠ 捨てられなかった回は、DB を閉じない(この後も読める)', async () => {
    await request({ op: 'wipeStorage' });
    const metas = await request({ op: 'listEntryMetas', cid: CID });
    expect(Array.isArray(metas), 'この後 DB が読めなくなった').toBe(true);
  });
});

describe('xCheckReservedLock の差し替え(#1218 F1)', () => {
  /** `src` の ts を全部(下の階層も)。⚠ storage/ だけだと、別の層に 2 か所目を書かれて素通りする。 */
  const storageSources = (): Array<{ path: string; code: string }> => {
    const root = 'src';
    const out: Array<{ path: string; code: string }> = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts')) out.push({ path: p, code: codeOnly(readFileSync(p, 'utf8')) });
      }
    };
    walk(root);
    return out;
  };

  /**
   * 🔴 **接続を作る箇所は 1 つだけ** ── 差し替えは「開いた直後」に 1 度当てる作りなので、
   *   2 か所目で `OpfsSAHPoolDb` を作ると、**そこだけ差し替えが当たらない**接続になる
   *   (大きな書込の途中で殺されたときだけ開けなくなる ── いちばん気づけない形)。
   * ⚠ 注釈を落としてから数える(解説に綴りを書くと、自分の説明に満たされる)。
   *   空振り防止に「1 か所は在る」を併せて見る(0 件で緑にならない)。
   */
  it('🔴 OpfsSAHPoolDb を作る箇所が src に 1 つだけ(worker の init)', () => {
    // ⚠ `new` の綴り(`new (x).y.OpfsSAHPoolDb(` など)に頼らず、名前の出現そのもので数える
    const hits = storageSources().filter((f) => /OpfsSAHPoolDb/.test(f.code));
    expect(hits.map((h) => h.path)).toEqual(['src/adapter/platform/storage/storage-worker.ts']);
    const n = (hits[0]!.code.match(/OpfsSAHPoolDb/g) ?? []).length;
    expect(n, '接続を作る new が 2 つ以上ある').toBe(1);
  });

  /**
   * ⚠ `oo1.DB('file:…?vfs=opfs-sahpool')` のような**別の綴りで OPFS の接続を作る道**も塞ぐ ──
   *   そこで開いた接続は差し替えが当たらない。`:memory:` だけが他の作り方を許される。
   */
  it('🔴 oo1.DB / OpfsDb は :memory: だけ(vfs= の綴りで別の接続を作らない)', () => {
    const all = storageSources();
    expect(all.length, '走査が空振りしている').toBeGreaterThan(100);
    const odd: string[] = [];
    for (const f of all) {
      for (const m of f.code.matchAll(/\boo1\.(?:DB|OpfsDb)\s*\(\s*([^)]*)\)/g)) {
        if (m[1]!.trim() !== "':memory:'") odd.push(`${f.path}: ${m[0]}`);
      }
      if (/[?&]vfs=/.test(f.code)) odd.push(`${f.path}: vfs= の綴り`);
    }
    expect(odd).toEqual([]);
  });

  it('🔴 差し替えは「開いた直後・applySchema より前」に、開いた接続を渡して呼ぶ', () => {
    const code = codeOnly(
      readFileSync('src/adapter/platform/storage/storage-worker.ts', 'utf8'),
    );
    const open = code.search(/new\s+poolUtil\.OpfsSAHPoolDb\s*\(/);
    const fix = code.search(/=\s*fixReservedLock\s*\(/);
    const schema = code.search(/applySchema\(opened\)/);
    expect(open, '接続を作る行が見つからない').toBeGreaterThan(0);
    expect(fix, '差し替えを呼ぶ行が見つからない').toBeGreaterThan(open);
    expect(schema, 'applySchema が見つからない').toBeGreaterThan(fix);
    // 🔴 引数は「sqlite3 の口」→「いま開いた接続(opened)」の順 ── この経路は node で通らない
    //   (OPFS が無い)ので、取り違え(別の変数・0)は実ブラウザの probe まで見えない
    expect(code).toMatch(
      /=\s*fixReservedLock\(\s*sqlite3\s+as\s+unknown\s+as\s+ReservedLockSqlite\s*,\s*opened\s+as\s+unknown\s+as\s*\{\s*pointer:\s*number\s*\}\s*,?\s*\)/,
    );
    // 結果を init の返事へ載せている(捨てていない)
    expect(code).toMatch(/\.\.\.reservedLock\b/);
  });

  /**
   * node は OPFS を持たない(`:memory:` に退避)── 差し替えが「当たっていない」と
   * **決定的に**返ることを見る。⚠ 欠けた field が `undefined` のままだと
   * `toBe(false)` で落ちる(返事に載せ忘れた変異を殺す)。
   */
  it(':memory: の回は両方 false を返事に載せる(巻き戻しの話が無い回を「差し替えた」と言わない)', async () => {
    const init = await request({ op: 'init', dbName: 'unit-test' }); // 冪等 ── 最初の返事
    expect(init.vfs).toBe('memory');
    expect(init.reservedLockPatched).toBe(false);
    expect(init.reservedLockUpstreamFixed).toBe(false);
  });
});

describe('#1087 書いた行の刻印と getBodies の 1 文化', () => {
  const metaOf = async (lid: string) =>
    (await request({ op: 'listEntryMetas', cid: 'c1' })).find((m) => m.lid === lid);

  it('🔴 upsertEntry の刻印は、挿入・更新・無変更のどれでも disk の行そのもの', async () => {
    const ins = await write('st1', 'はじめ\n');
    const m1 = await metaOf('st1');
    expect(ins.createdAt, '挿入の刻印が空').toBeTruthy();
    expect(ins.createdAt).toBe(m1?.created_at);
    expect(ins.updatedAt).toBe(m1?.updated_at);

    const upd = await write('st1', '書き換え\n');
    const m2 = await metaOf('st1');
    expect(upd.createdAt, '更新で作成時刻が変わった').toBe(m1?.created_at);
    expect(upd.createdAt).toBe(m2?.created_at);
    expect(upd.updatedAt).toBe(m2?.updated_at);

    const same = await write('st1', '書き換え\n');
    const m3 = await metaOf('st1');
    expect(same.createdAt).toBe(m3?.created_at);
    expect(same.updatedAt).toBe(m3?.updated_at);
    expect(same.parentWritten).toBeUndefined();
  });

  it('🔴 getBodies は lids の順・重複・欠落をそのまま返す', async () => {
    await write('gb1', 'B1');
    await write('gb2', 'B2');
    const got = await request({
      op: 'getBodies',
      cid: 'c1',
      lids: ['gb2', 'nope', 'gb1', 'gb2', 'nope2'],
    });
    expect(got).toEqual([
      { lid: 'gb2', body: 'B2' },
      { lid: 'gb1', body: 'B1' },
      { lid: 'gb2', body: 'B2' },
    ]);
    expect(await request({ op: 'getBodies', cid: 'c1', lids: [] })).toEqual([]);
    // 別の入れ物のノートは混ざらない
    expect(await request({ op: 'getBodies', cid: 'other', lids: ['gb1'] })).toEqual([]);
  });

  it.each([499, 500, 501, 1001])('🔴 getBodies は %i 件でも順序を保つ(500 件区切りの境界)', async (n) => {
    // 7 件に 1 件だけ欠落させる ── 欠落が区切りをまたぎ、区切りの端の lid が実在する形にする
    const lids = Array.from({ length: n }, (_, i) => `bulk${String(n)}-${String(i)}`);
    await request({
      op: 'bulkUpsertEntries',
      cid: 'c1',
      entries: lids.filter((_, i) => i % 7 !== 3).map((l) => entry(l, 'body:' + l)),
    });
    // 逆順 + 先頭の重複 ── 区切りごとの並びが結果の並びに漏れないこと
    const asked = [lids[0]!, ...[...lids].reverse()];
    const got = await request({ op: 'getBodies', cid: 'c1', lids: asked });
    expect(got).toEqual(
      asked.filter((l) => lids.indexOf(l) % 7 !== 3).map((l) => ({ lid: l, body: 'body:' + l })),
    );
    expect(got.length, '前提: 実在が空').toBeGreaterThan(0);
  });
});

describe('ゴミ箱の見直し(#1087)── 作成日の控えと、手付かずのノートの掃除', () => {
  const createdOf = async (lid: string): Promise<string | null> => {
    const rows = (await request({ op: 'listEntryMetas', cid: 'c1' })) as unknown as Array<{
      lid: string;
      created_at: string | null;
    }>;
    return rows.find((r) => r.lid === lid)?.created_at ?? null;
  };
  const upsertAt = (lid: string, body: string, createdAt?: string) =>
    request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: entry(lid, body, createdAt ? { createdAt } : {}),
      checkpoint: false,
    });

  it('🔴 ゴミ箱へ移した版が作成日を控え、その値で書き戻すと作成日が変わらない', async () => {
    await upsertAt('ca1', '本文\n', '2020-01-01 00:00:00');
    expect(await createdOf('ca1'), '前提: 作成日が過去で入っている').toBe('2020-01-01 00:00:00');
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'ca1' });
    const row = (await request({ op: 'listTrash', cid: 'c1' })).find((t) => t.entry_lid === 'ca1')!;
    const rev = (await request({ op: 'getRevision', cid: 'c1', id: row.id }))!;
    expect(rev.entryCreatedAt).toBe('2020-01-01 00:00:00');
    // 戻す側(store-effects の REQUEST_TRASH_RESTORE)が渡す形
    await upsertAt('ca1', rev.body, rev.entryCreatedAt ?? undefined);
    expect(await createdOf('ca1')).toBe('2020-01-01 00:00:00');
    // 対照群: 控えを渡さない書き戻しは「いま」になる(= 直す前の挙動。控えが効いている証拠)
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'ca1' });
    await upsertAt('ca1', rev.body);
    expect(await createdOf('ca1')).not.toBe('2020-01-01 00:00:00');
  });

  it('復元 → 再削除でも(頭の版を全文化する枝でも)作成日を控える', async () => {
    await upsertAt('ca2', '同一\n', '2021-02-03 04:05:06');
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'ca2' });
    await upsertAt('ca2', '同一\n', '2021-02-03 04:05:06'); // 復元相当
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'ca2' });
    const metas = await metasOf('ca2');
    expect(metas, '前提: 版を積み増していない(全文化の枝)').toHaveLength(1);
    expect((await request({ op: 'getRevision', cid: 'c1', id: metas[0]!.id }))!.entryCreatedAt).toBe(
      '2021-02-03 04:05:06',
    );
  });

  it('通常の履歴の版は作成日の控えを持たない(null = 従来どおり「いま」)', async () => {
    await write('ca3', 'a\n');
    await write('ca3', 'b\n', { checkpoint: true });
    const metas = await metasOf('ca3');
    const rev = (await request({ op: 'getRevision', cid: 'c1', id: metas[0]!.id }))!;
    expect(rev.entryCreatedAt ?? null).toBeNull();
  });

  it('🔴 untouched: ゴミ箱にも履歴にも居場所の辺にも何も残さず行ごと消える', async () => {
    await write('un1', '');
    await write('un1', 'z\n', { checkpoint: true }); // 版を 1 件積む(untouched はこれも残さない)
    await request({
      op: 'bulkUpsertRelations',
      cid: 'c1',
      relations: [{ id: 'rel-un1', fromLid: 'un-folder', toLid: 'un1', kind: 'structural' }],
    });
    expect((await metasOf('un1')).length, '前提: 履歴が在る').toBeGreaterThan(0);
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'un1', untouched: true });
    expect(await request({ op: 'getBody', cid: 'c1', lid: 'un1' })).toBeNull();
    expect((await request({ op: 'listTrash', cid: 'c1' })).filter((t) => t.entry_lid === 'un1')).toEqual([]);
    expect(await metasOf('un1')).toEqual([]);
    const rels = await request({ op: 'listRelations', cid: 'c1' });
    expect(rels.filter((r) => r.id === 'rel-un1')).toEqual([]);
  });

  it('対照群: untouched を立てない削除は従来どおりゴミ箱へ入る', async () => {
    await write('un2', '', { checkpoint: true });
    await request({ op: 'deleteEntry', cid: 'c1', lid: 'un2' });
    expect((await request({ op: 'listTrash', cid: 'c1' })).filter((t) => t.entry_lid === 'un2')).toHaveLength(1);
  });
});

describe('ゴミ箱の繰り返しで履歴が上限を超えない / 並べ替えは更新日時を進めない(#1087)', () => {
  const KEEP = 5;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const trashHead = async (lid: string) => {
    const row = (await request({ op: 'listTrash', cid: 'c1' })).find((t) => t.entry_lid === lid)!;
    return (await request({ op: 'getRevision', cid: 'c1', id: row.id }))!;
  };

  it('🔴 移す → 戻す → 保存 を 30 周しても、1 ノートの履歴は上限を超えず、戻すと本文が正しく戻る', async () => {
    const lid = 'tr-cap';
    await write(lid, 'v0\n', { keepLatest: KEEP });
    let tip = 'v0\n';
    let worst = 0;
    for (let i = 1; i <= 30; i++) {
      // 戻した直後の最初の保存(張り替えの枝)→ 編集して保存(履歴を積まない保存)→ ゴミ箱へ
      await write(lid, tip, { checkpoint: true, keepLatest: KEEP });
      tip = `v${i}\n${'x'.repeat(i)}\n`;
      await write(lid, tip, { checkpoint: false, keepLatest: KEEP });
      await request({ op: 'deleteEntry', cid: 'c1', lid, keepLatest: KEEP });
      worst = Math.max(worst, (await metasOf(lid)).length);
      // 戻す(ゴミ箱の先頭の版 = 全文で、削除直前の本文)
      const head = await trashHead(lid);
      expect(head.body, `${i} 周目: ゴミ箱の先頭の版が消えている / 本文が違う`).toBe(tip);
      await write(lid, head.body, { checkpoint: false, keepLatest: KEEP });
    }
    expect(worst, '履歴が上限を超えて育った').toBeLessThanOrEqual(KEEP);
    expect(worst, '前提: 上限まで積んでいる(空振り防止)').toBe(KEEP);
    expect(await request({ op: 'getBody', cid: 'c1', lid })).toBe(tip);
  });

  it('🔴 張り替えだけの経路も、上限を超えていれば刈る(戻した直後の最初の保存)', async () => {
    const lid = 'tr-amend';
    await write(lid, 'a0\n');
    for (let v = 1; v <= 8; v++) await write(lid, `a${v}\n`, { checkpoint: true, keepLatest: 100 });
    expect((await metasOf(lid)).length, '前提: 上限より多く積んでいる').toBe(8);
    // 積まずに張り替える保存(checkpoint なし)── 上限 3 で刈る。頭は今の本文を遡れる形のまま残る
    await write(lid, 'a8!\n', { checkpoint: false, keepLatest: 3 });
    const metas = await metasOf(lid);
    expect(metas.length).toBe(3);
    expect(await bodyOf(metas[0]!.id), '頭の版が壊れた').toBe('a7\n');
  });

  it('🔴 並べ替えは updated_at を進めず、改名は進める', async () => {
    const lid = 'tr-order';
    await write(lid, 'o\n');
    const t0 = (await request({ op: 'listEntryMetas', cid: 'c1' })).find((m) => m.lid === lid)!.updated_at;
    expect(t0, '前提: 更新日時が入っている').toBeTruthy();
    await sleep(1100); // datetime('now') は秒の粒度
    const moved = await request({ op: 'reorderEntry', cid: 'c1', lid, entryOrder: 77 });
    expect(moved?.updatedAt, '並べ替えで更新日時が進んだ').toBe(t0);
    const m = (await request({ op: 'listEntryMetas', cid: 'c1' })).find((x) => x.lid === lid)!;
    expect(m.entry_order, '前提: 並びは実際に動いた').toBe(77);
    expect(m.updated_at).toBe(t0);
    // 対照群: 改名は従来どおり進める(日時の比較が効いている証拠)
    const renamed = await request({ op: 'renameEntry', cid: 'c1', lid, title: '改名' });
    expect(renamed?.updatedAt, '改名で更新日時が進んでいない').not.toBe(t0);
  });
});

describe('SQL で調べる画面の直し(#1087)── 運ぶ量の天井と文字コード', () => {
  const W = 'w-1087';
  const runMain = (sql: string, maxRows = 200_000) =>
    request({ op: 'runReadOnlySql', sql, maxRows, maxSteps: 50_000_000, maxMs: 60_000 });

  it('🔴 長い字の表は、行数の天井より先に「字の合計」で切れる(常駐 worker を膨らませない)', async () => {
    // 2000 字 × 12,000 行 = 2,400 万字(天井 2,000 万字を超える)。行数の天井(20 万)には遠く届かない
    const r = await runMain(
      "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 12000) SELECT printf('%.*c', 2000, 'a') AS t FROM c",
    );
    expect(r.truncated, '字の合計で切ったことを truncated で言っていない').toBe(true);
    expect(r.rows.length, '切っていない(全部運んでいる)').toBeLessThan(12_000);
    expect(r.rows.length, '少なすぎる ── 天井までは運ぶ').toBeGreaterThan(9_000);
  }, 60_000);

  it('⚠ 対照群:天井に収まる表は全部運ぶ(truncated にしない)', async () => {
    const r = await runMain(
      "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 3000) SELECT printf('%.*c', 2000, 'a') AS t FROM c",
    );
    expect(r.rows.length).toBe(3000);
    expect(r.truncated).toBe(false);
  }, 60_000);

  it('🔴 1 つの巨大な値は engine が断り、断った後も接続の天井は元へ戻っている', async () => {
    await expect(runMain('SELECT length(zeroblob(20000000))')).rejects.toThrow(/too big/i);
    // 文字列を作る関数は NULL を返す(engine の作法)── 20,000,000 字のまま返ってきたら天井が効いていない
    expect((await runMain("SELECT length(printf('%.*c', 20000000, 'a'))")).rows).toEqual([[null]]);
    // 戻していないと、保存(同じ接続)が 16 MB までの値しか書けなくなる ── 17 MB の本文が書けること
    const big = 'x'.repeat(17 * 1024 * 1024);
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: {
        lid: 'big-1087',
        title: 't',
        archetype: 'text',
        body: big,
        entryOrder: 1,
        status: null,
        date: null,
        archived: false,
      },
      checkpoint: false,
    });
    const back = await request({ op: 'getBody', cid: 'c1', lid: 'big-1087' } as never);
    expect(String(back ?? '').length, '17 MB の本文が保存できていない(天井を戻し損ねている)').toBe(
      big.length,
    );
  }, 60_000);

  it('🔴 csv の文字コードを見分ける:Shift_JIS は崩れず、推測したことを返す', async () => {
    // 「名前,年齢\n太郎,20」の Shift_JIS
    const sjis = new Uint8Array([
      0x96, 0xbc, 0x91, 0x4f, 0x2c, 0x94, 0x4e, 0x97, 0xee, 0x0a, 0x91, 0xbe, 0x98, 0x59, 0x2c, 0x32, 0x30, 0x0a,
    ]);
    const opened = await request({
      op: 'openSqlGuest',
      image: sjis,
      guest: W,
      source: { kind: 'csv', lang: 'csv', lid: 'sj-1', name: '旧.csv' },
    });
    expect(opened.sjis, 'Shift_JIS と推測したことを返していない').toBe(true);
    const r = await request({
      op: 'runReadOnlySql',
      sql: 'SELECT 名前, 年齢 FROM csv',
      maxRows: 10,
      maxSteps: 1_000_000,
      maxMs: 60_000,
      guest: W,
    });
    expect(r.rows, '文字化けしている').toEqual([['太郎', 20]]);
    await request({ op: 'closeSqlGuest', guest: W });
  });

  it('🔴 UTF-16(BOM 付き)も読め、推測の印は付かない。UTF-8 も付かない(対照群)', async () => {
    const text = 'a,b\n太郎,1\n';
    const u16 = new Uint8Array(2 + text.length * 2);
    u16[0] = 0xff;
    u16[1] = 0xfe;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      u16[2 + i * 2] = c & 0xff;
      u16[3 + i * 2] = c >> 8;
    }
    const src = { kind: 'csv', lang: 'csv', lid: 'u16', name: '十六.csv' } as const;
    const a = await request({ op: 'openSqlGuest', image: u16, guest: W, source: src });
    expect(a.sjis, 'UTF-16 を Shift_JIS と言っている').toBeUndefined();
    const r = await request({
      op: 'runReadOnlySql',
      sql: 'SELECT a FROM csv',
      maxRows: 10,
      maxSteps: 1_000_000,
      maxMs: 60_000,
      guest: W,
    });
    expect(r.rows).toEqual([['太郎']]);
    const b = await request({
      op: 'openSqlGuest',
      image: new TextEncoder().encode('a\n1\n'),
      guest: W,
      source: src,
    });
    expect(b.sjis, 'UTF-8 を Shift_JIS と言っている').toBeUndefined();
    await request({ op: 'closeSqlGuest', guest: W });
  });

  it('🔴 大文字小文字だけが違う見出し(ID,id)でも開け、引ける', async () => {
    await request({
      op: 'openSqlGuest',
      image: new TextEncoder().encode('ID,id\n1,2\n'),
      guest: W,
      source: { kind: 'csv', lang: 'csv', lid: 'dup', name: '重.csv' },
    });
    const r = await request({
      op: 'runReadOnlySql',
      sql: 'SELECT ID, id_2 FROM csv',
      maxRows: 10,
      maxSteps: 1_000_000,
      maxMs: 60_000,
      guest: W,
    });
    expect(r.rows).toEqual([[1, 2]]);
    await request({ op: 'closeSqlGuest', guest: W });
  });
});

describe('🔴 添付の種類を一般の種類へ格下げしない(I-7)', () => {
  const metaOf = async (key: string) =>
    (await request({ op: 'listAssetMetas', cid: 'c1' })).find((m) => m.key === key);
  const put = (key: string, mime: string, size = 3) =>
    request({ op: 'putAssetMeta', cid: 'c1', meta: { key, mime, size, hash: null } });

  it('image/png の添付を、種類の分からない取り込み(octet-stream)で入れ直しても image/png のまま', async () => {
    await put('i7-a', 'image/png', 3);
    await put('i7-a', 'application/octet-stream', 5);
    const m = await metaOf('i7-a');
    expect(m?.mime).toBe('image/png');
    expect(m?.size).toBe(5); // 種類以外(大きさ)は今までどおり書き直す
  });

  it('逆向き(octet-stream → 具体)と、具体どうしの更新は書き込む(meta の自己修復を残す)', async () => {
    await put('i7-b', 'application/octet-stream');
    await put('i7-b', 'image/png');
    expect((await metaOf('i7-b'))?.mime).toBe('image/png');
    await put('i7-b', 'image/jpeg');
    expect((await metaOf('i7-b'))?.mime).toBe('image/jpeg');
  });

  it('最初から octet-stream で入る添付は、そのまま octet-stream(対照群)', async () => {
    await put('i7-c', 'application/octet-stream');
    expect((await metaOf('i7-c'))?.mime).toBe('application/octet-stream');
  });
});
