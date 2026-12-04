/**
 * 🔴 **ノート内データフローの評価器を、本物の worker(実 SQLite)で通す**(#2115 Phase 1 / PR-3)。
 *
 * 見るのは:
 * - 本文の csv + Markdown の表の JOIN・多段のビュー(V1 → V2)・数の列(REAL)の SUM / ORDER BY
 * - 添付の csv のデータセット(読める / 鍵の無い添付は正直に断る)
 * - 🔴 **隔離**: 主の DB に `entries` が在っても、ビューから `entries` は引けない(案内の字)。
 *   ビューの表・ビューは主の DB に 1 つも残らず、主の DB は評価の後も書ける
 * - キャッシュ: 無関係な段落の編集では走らない / 上流の表・ビュー・添付の中身が変われば走る / `release()` で捨てる
 * - 循環・未定義・読み取り専用の門・升の上限・行数の打ち切り(`truncated`)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ResultMap,
  StorageRequest,
  StorageResponse,
} from '../../src/adapter/platform/storage/protocol';
import {
  DataflowEngine,
  evaluateNoteDataflowTarget,
  type DataflowTargetResult,
} from '../../src/adapter/ui/render/dataflow-engine';
import {
  DATAFLOW_RESERVED_HINT,
  type DataflowEvalRequest,
} from '../../src/features/dataflow/eval-request';
import { CSV_TABLE_CELLS_MAX } from '../../src/features/query/csv-tables';

type Op = StorageRequest['op'];
const pending = new Map<number, (resp: StorageResponse) => void>();
let seq = 0;
const workerSelf: {
  onmessage: ((ev: { data: { id: number; req: StorageRequest } }) => void) | null;
} = { onmessage: null };

function request<O extends Op>(req: Extract<StorageRequest, { op: O }>): Promise<ResultMap[O]> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (resp) =>
      resp.ok ? resolve(resp.result as ResultMap[O]) : reject(new Error(resp.error)),
    );
    workerSelf.onmessage!({ data: { id, req } });
  });
}

/** 走った回数を数える口(キャッシュの検査)。 */
let runs = 0;
const run = (input: DataflowEvalRequest): Promise<ResultMap['runNoteDataflow']> => {
  runs += 1;
  return request({ op: 'runNoteDataflow', input });
};
const assets = new Map<string, Uint8Array>();
const readAsset = (key: string): Promise<Uint8Array | null> => Promise.resolve(assets.get(key) ?? null);
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const F = '```';
const body = (...lines: string[]): string => lines.join('\n');

/** 売上(csv)+ 目標(Markdown の表)+ 比較(JOIN)+ 上位(比較の上の多段)。 */
const SALES = body(
  '# 売上の比較',
  '',
  `${F}csv name=売上`,
  '地域,金額',
  '東,100',
  '西,250.5',
  '東,50',
  '南,10',
  F,
  '',
  '%% dataset: 目標 %%',
  '| 地域 | 目標 |',
  '|---|---|',
  '| 東 | 120 |',
  '| 西 | 300 |',
  '| 南 | 5 |',
  '',
  `${F}sql view=比較 embed`,
  'SELECT s.地域, sum(s.金額) AS 実績, t.目標 FROM 売上 s JOIN 目標 t ON s.地域 = t.地域 GROUP BY s.地域 ORDER BY 実績 DESC',
  F,
  '',
  `${F}sql view=達成`,
  'SELECT 地域, 実績 - 目標 AS 差 FROM 比較 WHERE 実績 >= 目標 ORDER BY 地域',
  F,
);

function ok(r: DataflowTargetResult): Extract<DataflowTargetResult, { ok: true }> {
  if (!r.ok) throw new Error(`評価に失敗: ${r.error}`);
  return r;
}
function err(r: DataflowTargetResult): string {
  if (r.ok) throw new Error('成功してしまった');
  return r.error;
}

beforeAll(async () => {
  (globalThis as unknown as Record<string, unknown>).self = workerSelf;
  (globalThis as unknown as Record<string, unknown>).postMessage = (msg: StorageResponse) => {
    const cb = pending.get(msg.id);
    pending.delete(msg.id);
    cb?.(msg);
  };
  await import('../../src/adapter/platform/storage/storage-worker');
  await request({ op: 'init', dbName: 'unit-dataflow' });
  await request({ op: 'openContainer', cid: 'c1', title: 'c1' }).catch(() => undefined);
  await request({
    op: 'upsertEntry',
    cid: 'c1',
    entry: {
      lid: 'n1',
      title: 'ふつうのノート',
      archetype: 'text',
      body: '主の DB のノート',
      entryOrder: 1,
      status: null,
      date: null,
      archived: false,
    },
  });
}, 30_000);

afterAll(async () => {
  await request({ op: 'close' });
});

describe('評価(実 :memory: SQLite)', () => {
  it('🔴 csv + Markdown の表の JOIN ── 数の列は REAL で SUM / ORDER BY が数として効く', async () => {
    const r = ok(await evaluateNoteDataflowTarget(SALES, '比較', { run, readAsset }));
    expect(r.answer.columns).toEqual(['地域', '実績', '目標']);
    // ⚠ 字の並べ替えなら '50…' の位置がずれる ── 数として 250.5 > 150 > 10
    expect(r.answer.rows).toEqual([
      ['西', 250.5, 300],
      ['東', 150, 120],
      ['南', 10, 5],
    ]);
    expect(r.answer.columnTypes).toEqual(['TEXT', 'REAL', 'INTEGER']);
    expect(r.answer.truncated).toBe(false);
    expect(r.deps).toEqual(['売上', '目標']);
  });

  it('🔴 多段のビュー(比較 → 達成)', async () => {
    const r = ok(await evaluateNoteDataflowTarget(SALES, '達成', { run, readAsset }));
    expect(r.answer.rows).toEqual([
      ['南', 5],
      ['東', 30],
    ]);
    // ⚠ 依存元は多めに拾う側(PR-2 の設計 ── `目標` は 比較 の列の名前としても SQL に出る)
    expect(r.deps).toEqual(['目標', '比較']);
  });

  it('データセットそのものも名前で評価できる(行はそのまま)', async () => {
    const r = ok(await evaluateNoteDataflowTarget(SALES, '目標', { run, readAsset }));
    expect(r.targetKind).toBe('dataset');
    expect(r.answer.rows).toEqual([
      ['東', 120],
      ['西', 300],
      ['南', 5],
    ]);
  });

  it('🔴 添付の csv のデータセットを読む / 鍵の無い添付は正直に断る', async () => {
    assets.set('ast-1', enc('品目,数\nりんご,3\nみかん,7\n'));
    const b = body(
      '<!-- dataset: 在庫=asset:ast-1 -->',
      '',
      `${F}sql view=合計`,
      'SELECT sum(数) AS 計 FROM 在庫',
      F,
    );
    expect(ok(await evaluateNoteDataflowTarget(b, '合計', { run, readAsset })).answer.rows).toEqual([[10]]);
    const missing = body('<!-- dataset: 在庫=asset:ast-none -->', '', `${F}sql view=合計`, 'SELECT * FROM 在庫', F);
    const before = runs;
    const e = err(await evaluateNoteDataflowTarget(missing, '合計', { run, readAsset }));
    expect(e).toContain('asset:ast-none');
    expect(e).toContain('見つかりません');
    // ⚠ 添付が無いと分かった時点で止める(SQLite を起動しない)
    expect(runs).toBe(before);
  });
});

describe('🔴 主の DB からの隔離', () => {
  it('主の DB に entries が在っても、ビューからは引けず、案内の字になる', async () => {
    // 対照群: 主の DB には確かに entries が在る
    const main = await request({ op: 'runReadOnlySql', sql: 'SELECT count(*) FROM entries', maxRows: 10, maxSteps: 1e6, maxMs: 5000 });
    expect(Number(main.rows[0]?.[0])).toBeGreaterThan(0);
    const b = body(`${F}sql view=盗み見`, 'SELECT title FROM entries', F);
    const e = err(await evaluateNoteDataflowTarget(b, '盗み見', { run, readAsset }));
    expect(e).toContain(DATAFLOW_RESERVED_HINT);
    expect(e).toContain('entries');
  });

  it('評価した表・ビューは主の DB に残らず、主の DB は評価の後も書ける(query_only を巻き込まない)', async () => {
    ok(await evaluateNoteDataflowTarget(SALES, '達成', { run, readAsset }));
    const leaked = await request({
      op: 'runReadOnlySql',
      sql: "SELECT name FROM sqlite_master WHERE name IN ('売上','目標','比較','達成') UNION ALL SELECT name FROM sqlite_temp_master WHERE name IN ('売上','目標','比較','達成')",
      maxRows: 10,
      maxSteps: 1e6,
      maxMs: 5000,
    });
    expect(leaked.rows).toEqual([]);
    await request({
      op: 'upsertEntry',
      cid: 'c1',
      entry: { lid: 'n2', title: '後から書く', archetype: 'text', body: 'x', entryOrder: 2, status: null, date: null, archived: false },
    });
    const body2 = await request({ op: 'getBody', cid: 'c1', lid: 'n2' } as Extract<StorageRequest, { op: 'getBody' }>);
    expect(body2).toBeTruthy();
  });

  it('評価が失敗しても(構文の誤り)次の評価は正しく走る(器は毎回使い捨て)', async () => {
    const bad = body(`${F}sql view=誤り`, 'SELECT 地域 FROM 売上 WHERE', F, `${F}csv name=売上`, '地域', '東', F);
    expect(err(await evaluateNoteDataflowTarget(bad, '誤り', { run, readAsset }))).toMatch(/書き方|syntax|incomplete/);
    expect(ok(await evaluateNoteDataflowTarget(SALES, '比較', { run, readAsset })).answer.rows.length).toBe(3);
  });
});

describe('キャッシュ(入力の指紋)', () => {
  it('🔴 無関係な段落の編集では走らない / 上流の表・ビュー・添付が変われば走る / release で捨てる', async () => {
    const engine = new DataflowEngine({ run, readAsset });
    runs = 0;
    const first = ok(await engine.evaluate(SALES, '達成'));
    expect(first.cached).toBe(false);
    expect(runs).toBe(1);
    // 無関係な段落を足す(行がずれる)
    const edited = SALES.replace('# 売上の比較', '# 売上の比較\n\n関係のない段落を足した。');
    const again = ok(await engine.evaluate(edited, '達成'));
    expect(again.cached).toBe(true);
    expect(again.hash).toBe(first.hash);
    expect(runs).toBe(1);
    // 上流のデータセットを変える
    const data = edited.replace('南,10', '南,1');
    const r2 = ok(await engine.evaluate(data, '達成'));
    expect(r2.cached).toBe(false);
    expect(runs).toBe(2);
    expect(r2.answer.rows).toEqual([['東', 30]]);
    // 上流のビューを変える
    const viewEdit = data.replace('GROUP BY s.地域 ORDER BY 実績 DESC', 'GROUP BY s.地域');
    expect(ok(await engine.evaluate(viewEdit, '達成')).cached).toBe(false);
    expect(runs).toBe(3);
    // 添付の中身(同じ鍵)が変わる
    assets.set('ast-2', enc('a\n1\n'));
    const ab = body('<!-- dataset: 表=asset:ast-2 -->', '', `${F}sql view=v`, 'SELECT sum(a) AS s FROM 表', F);
    expect(ok(await engine.evaluate(ab, 'v')).answer.rows).toEqual([[1]]);
    expect(ok(await engine.evaluate(ab, 'v')).cached).toBe(true);
    assets.set('ast-2', enc('a\n1\n2\n'));
    const changed = ok(await engine.evaluate(ab, 'v'));
    expect(changed.cached).toBe(false);
    expect(changed.answer.rows).toEqual([[3]]);
    // 手放す
    expect(engine.cacheSizeForTest).toBeGreaterThan(0);
    engine.release();
    expect(engine.cacheSizeForTest).toBe(0);
    const before = runs;
    expect(ok(await engine.evaluate(ab, 'v')).cached).toBe(false);
    expect(runs).toBe(before + 1);
  });

  it('失敗はキャッシュに残さない(直せば同じ入力でも引き直せる)', async () => {
    const engine = new DataflowEngine({ run: () => Promise.reject(new Error('一時的な失敗')), readAsset });
    expect(err(await engine.evaluate(SALES, '比較'))).toContain('一時的な失敗');
    expect(engine.cacheSizeForTest).toBe(0);
  });
});

describe('断る形', () => {
  it('循環・未定義・読み取り専用の門 ── SQLite を起動せずに断る', async () => {
    const before = runs;
    const cyc = body(`${F}sql view=a`, 'SELECT * FROM b', F, `${F}sql view=b`, 'SELECT * FROM a', F);
    expect(err(await evaluateNoteDataflowTarget(cyc, 'a', { run, readAsset }))).toContain('循環');
    expect(err(await evaluateNoteDataflowTarget(SALES, 'ない名前', { run, readAsset }))).toContain('見つかりません');
    const missing = body(`${F}csv name=売上`, 'a', '1', F, `${F}sql view=v`, 'SELECT * FROM 売り上げ', F);
    const m = err(await evaluateNoteDataflowTarget(missing, 'v', { run, readAsset }));
    expect(m).toContain('売り上げ');
    expect(m).toContain('売上');
    const write = body(`${F}sql view=消す`, 'DELETE FROM 売上', F);
    expect(err(await evaluateNoteDataflowTarget(write, '消す', { run, readAsset }))).toContain('消す');
    expect(runs).toBe(before);
  });

  it('🔴 升の上限: 添付の表がノート全体で上限を超えたら切らずに断る', async () => {
    const rows = Math.floor(CSV_TABLE_CELLS_MAX / 2) + 10;
    const text = 'a,b\n' + Array.from({ length: rows }, (_, i) => `${String(i)},${String(i)}`).join('\n');
    assets.set('big', enc(text));
    const b = body('<!-- dataset: 大=asset:big -->', '', `${F}sql view=v`, 'SELECT count(*) FROM 大', F);
    expect(err(await evaluateNoteDataflowTarget(b, 'v', { run, readAsset }))).toMatch(/大きすぎ/);
    // 2 枚で合計が超える(表ごとでは通る大きさ)
    const half = 'a\n' + Array.from({ length: Math.floor(CSV_TABLE_CELLS_MAX * 0.6) }, (_, i) => String(i)).join('\n');
    assets.set('h1', enc(half));
    assets.set('h2', enc(half));
    const two = body(
      '<!-- dataset: 甲=asset:h1 -->',
      '',
      '<!-- dataset: 乙=asset:h2 -->',
      '',
      `${F}sql view=v`,
      'SELECT count(*) FROM 甲, 乙 LIMIT 1',
      F,
    );
    const one = body('<!-- dataset: 甲=asset:h1 -->', '', `${F}sql view=v`, 'SELECT count(*) AS n FROM 甲', F);
    expect(ok(await evaluateNoteDataflowTarget(one, 'v', { run, readAsset })).answer.rows).toEqual([[Math.floor(CSV_TABLE_CELLS_MAX * 0.6)]]);
    expect(err(await evaluateNoteDataflowTarget(two, 'v', { run, readAsset }))).toMatch(/大きすぎ/);
  }, 30_000);

  it('🔴 行数の打ち切り: maxRows を超えた答えは truncated(ちょうどなら false)', async () => {
    const b = body(`${F}csv name=t`, 'n', '1', '2', '3', F, `${F}sql view=v`, 'SELECT n FROM t ORDER BY n', F);
    const limits = { maxRows: 2, maxSteps: 20_000, maxMs: 2000 };
    const cut = ok(await evaluateNoteDataflowTarget(b, 'v', { run, readAsset }, { limits }));
    expect(cut.answer.rows).toEqual([[1], [2]]);
    expect(cut.answer.truncated).toBe(true);
    const exact = ok(await evaluateNoteDataflowTarget(b, 'v', { run, readAsset }, { limits: { ...limits, maxRows: 3 } }));
    expect(exact.answer.rows.length).toBe(3);
    expect(exact.answer.truncated).toBe(false);
  });

  it('終わらない問い合わせは見張りが止める(時間がかかりすぎた)', async () => {
    const b = body(
      `${F}csv name=t`,
      'n',
      '1',
      F,
      `${F}sql view=v`,
      'WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT count(*) FROM r, t',
      F,
    );
    const e = err(
      await evaluateNoteDataflowTarget(b, 'v', { run, readAsset }, { limits: { maxRows: 10, maxSteps: 2000, maxMs: 2000 } }),
    );
    expect(e).toContain('時間がかかりすぎた');
  });
});

describe('🔴 csv の式の列(#2162 §2)', () => {
  it('式で出した小計・計算列を、ビューの SUM / 比較で数として使える', async () => {
    const b = body(
      `${F}csv name=明細`,
      '品目,単価,数量,金額',
      'りんご,120,3,=B2*C2',
      'みかん,80,5,=B3*C3',
      'ぶどう,300,1,=B4*C4',
      F,
      '',
      `${F}sql view=合計`,
      'SELECT sum(金額) AS 合計, max(金額) AS 最大 FROM 明細 WHERE 金額 > 350',
      F,
    );
    const r = ok(await evaluateNoteDataflowTarget(b, '合計', { run, readAsset }));
    expect(r.answer.rows).toEqual([[760, 400]]);
  });
});
