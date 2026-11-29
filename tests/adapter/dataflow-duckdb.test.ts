/**
 * 🔴 **ノート内データフローの DuckDB への段階昇格**(v4.2 PR-7)── 振り分けと、mock の取っ手で見る打つ順番。
 *
 * 見るのは:
 * - 窓口(`evaluateNoteDataflowTarget`)の振り分け:Parquet / JSON / 大きい csv は **SQLite の口を一度も呼ばず** DuckDB へ、
 *   ふつうの csv は **DuckDB の口を一度も呼ばず** SQLite で完結する
 * - 答えに `engine: 'duckdb'` が付いてキャッシュされる / 画面の 1 行が「· DuckDB」と言う(SQLite の字は変えない)
 * - DuckDB の口が無い版・DuckDB を起こせない回は理由を正直に言う
 * - mock の取っ手で:`put` → 写す → **直後に `drop`** → 全部写した後に **`DUCKDB_SEAL_SQL`** → ビュー → 引く → ビューを消す
 * - 表の組が変われば器を作り直す(別のノートのデータが残らない)/ ビューの SQL は 2 つの門を通る
 *
 * 本物の engine で「打った字が読める」は `tests/duckdb-dataflow.test.ts`。
 */
import { describe, expect, it } from 'vitest';
import {
  DATAFLOW_DUCKDB_MISSING,
  DataflowEngine,
  evaluateNoteDataflowTarget,
  type DataflowRunner,
  type DataflowTargetResult,
} from '../../src/adapter/ui/render/dataflow-engine';
import {
  DATAFLOW_DUCKDB_NEEDED,
  createDuckDbDataflowRunner,
} from '../../src/adapter/platform/duckdb/duckdb-dataflow';
import { DuckDbLease, type DuckDbHandle } from '../../src/adapter/platform/duckdb/duckdb-lease';
import { DUCKDB_SEAL_SQL } from '../../src/adapter/platform/duckdb/duckdb-runner';
import type { DataflowEvalRequest, DataflowEvalResult } from '../../src/features/dataflow/eval-request';
import { DATAFLOW_SQLITE_ASSET_MAX_BYTES } from '../../src/features/dataflow/engine-select';
import type { DuckDbRaw } from '../../src/features/query/duckdb-rows';
import { sqlViewStatusText } from '../../src/features/markdown/sql-embed';

const F = '```';
const lines = (...l: string[]): string => l.join('\n');
const answer = (rows: Array<Array<string | number | null>> = [[1]]): DataflowEvalResult => ({
  columns: ['n'],
  rows,
  columnTypes: ['INTEGER'],
  truncated: false,
  ms: 1,
});

/** 呼ばれた依頼を数える口。 */
function spy(result: DataflowEvalResult = answer()): { run: DataflowRunner; calls: DataflowEvalRequest[] } {
  const calls: DataflowEvalRequest[] = [];
  return {
    calls,
    run: (input) => {
      calls.push(input);
      return Promise.resolve(result);
    },
  };
}
const ok = (r: DataflowTargetResult): Extract<DataflowTargetResult, { ok: true }> => {
  if (!r.ok) throw new Error(`評価に失敗: ${r.error}`);
  return r;
};
const err = (r: DataflowTargetResult): string => {
  if (r.ok) throw new Error('失敗するはずが通った');
  return r.error;
};

const VIEW = (from: string): string[] => [`${F}sql view=v`, `SELECT * FROM ${from}`, F];

describe('🔴 窓口の振り分け(evaluateNoteDataflowTarget)', () => {
  const smallCsv = new TextEncoder().encode('a\n1\n');

  it.each([
    ['parquet', '[売上.parquet](asset:k1)'],
    ['json', '[売上.json](asset:k1)'],
    ['ndjson', '%% dataset: 売上=asset:k1 ndjson %%'],
    ['parquet(囲み)', `${F}parquet name=売上 asset:k1\n${F}`],
  ])('🔴 %s の添付は SQLite を一度も呼ばず DuckDB へ', async (_l, decl) => {
    const lite = spy();
    const duck = spy();
    const r = ok(
      await evaluateNoteDataflowTarget(lines(decl, ...VIEW('売上')), 'v', {
        run: lite.run,
        runDuck: duck.run,
        readAsset: () => Promise.resolve(new Uint8Array([1, 2, 3])),
      }),
    );
    expect(lite.calls).toHaveLength(0);
    expect(duck.calls).toHaveLength(1);
    expect(r.answer.engine).toBe('duckdb');
    expect(duck.calls[0]?.tables[0]).toMatchObject({ kind: 'asset', name: '売上', assetKey: 'k1' });
  });

  it('🔴 2 MB を超える csv の添付も DuckDB へ(SQLite を呼ばない)', async () => {
    const lite = spy();
    const duck = spy();
    const big = new Uint8Array(DATAFLOW_SQLITE_ASSET_MAX_BYTES + 1);
    ok(
      await evaluateNoteDataflowTarget(lines('[売上.csv](asset:k1)', ...VIEW('売上')), 'v', {
        run: lite.run,
        runDuck: duck.run,
        readAsset: () => Promise.resolve(big),
      }),
    );
    expect(lite.calls).toHaveLength(0);
    expect(duck.calls).toHaveLength(1);
  });

  it('🔴 ふつうの csv・本文の表は DuckDB を一度も呼ばず SQLite で完結(答えの字も印も変えない)', async () => {
    const lite = spy();
    const duck = spy();
    const body = lines('[売上.csv](asset:k1)', `${F}csv name=目標`, 'a', '1', F, ...VIEW('売上 JOIN 目標 USING (a)'));
    const r = ok(
      await evaluateNoteDataflowTarget(body, 'v', {
        run: lite.run,
        runDuck: duck.run,
        readAsset: () => Promise.resolve(smallCsv),
      }),
    );
    expect(duck.calls).toHaveLength(0);
    expect(lite.calls).toHaveLength(1);
    expect(r.answer.engine).toBeUndefined();
  });

  it('🔴 DuckDB の口が無い版は理由を言う(SQLite へ落とさない)', async () => {
    const lite = spy();
    const r = await evaluateNoteDataflowTarget(lines('[売上.parquet](asset:k1)', ...VIEW('売上')), 'v', {
      run: lite.run,
      runDuck: null,
      readAsset: () => Promise.resolve(new Uint8Array([1])),
    });
    expect(err(r)).toBe(DATAFLOW_DUCKDB_MISSING);
    expect(lite.calls).toHaveLength(0);
  });

  it('DuckDB の「表が無い」はこのノートで使える名前の案内にそろえる', async () => {
    const r = await evaluateNoteDataflowTarget(lines('[売上.parquet](asset:k1)', ...VIEW('売上')), 'v', {
      runDuck: () => Promise.reject(new Error('Catalog Error: Table with name 在庫 does not exist!')),
      readAsset: () => Promise.resolve(new Uint8Array([1])),
    });
    expect(err(r)).toMatch(/在庫/);
    expect(err(r)).toMatch(/売上/);
  });

  it('🔴 `FROM 売上.parquet`(拡張子付き)は、拡張子を外して引く案内を添える(v4.2 PR-9 ⑥-1)', async () => {
    for (const msg of [
      'Catalog Error: Table with name parquet does not exist!',
      'IO Error: No files found that match the pattern "売上.parquet"',
      'Catalog Error: Table with name 売上.parquet does not exist!',
    ]) {
      const r = await evaluateNoteDataflowTarget(lines('[売上.parquet](asset:k1)', ...VIEW('売上')), 'v', {
        runDuck: () => Promise.reject(new Error(msg)),
        readAsset: () => Promise.resolve(new Uint8Array([1])),
      });
      expect(err(r), msg).toContain('添付ファイルは拡張子を除いた名前で参照してください');
    }
    // 名前が分かるときは例に出す
    const named = await evaluateNoteDataflowTarget(lines('[売上.parquet](asset:k1)', ...VIEW('売上')), 'v', {
      runDuck: () => Promise.reject(new Error('IO Error: No files found that match the pattern "売上.parquet"')),
      readAsset: () => Promise.resolve(new Uint8Array([1])),
    });
    expect(err(named)).toContain('FROM 売上)');
    // ⚠ 対照: 拡張子の無い「表が無い」には添えない
    const plain = await evaluateNoteDataflowTarget(lines('[売上.parquet](asset:k1)', ...VIEW('売上')), 'v', {
      runDuck: () => Promise.reject(new Error('Catalog Error: Table with name 在庫 does not exist!')),
      readAsset: () => Promise.resolve(new Uint8Array([1])),
    });
    expect(err(plain)).not.toContain('拡張子');
  });

  it('🔴 DuckDB の答えは印つきでキャッシュされ、2 回目は走らない', async () => {
    const duck = spy();
    const engine = new DataflowEngine({ runDuck: duck.run, readAsset: () => Promise.resolve(new Uint8Array([7])) });
    const body = lines('[売上.parquet](asset:k1)', ...VIEW('売上'));
    const a = ok(await engine.evaluate(body, 'v'));
    const b = ok(await engine.evaluate(body, 'v'));
    expect(duck.calls).toHaveLength(1);
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    expect(b.answer.engine).toBe('duckdb');
    engine.release();
    expect(engine.cacheSizeForTest).toBe(0);
  });
});

describe('画面の 1 行(sqlViewStatusText)', () => {
  const a = { columns: ['a', 'b', 'c'], rows: new Array(120).fill([]), truncated: false };
  it('🔴 DuckDB のときだけ「· DuckDB」', () => {
    expect(sqlViewStatusText('集計', ['センサー'], { ...a, engine: 'duckdb' })).toBe(
      'ビュー 集計 ← センサー · 120 行 × 3 列 · DuckDB',
    );
  });
  it('🔴 SQLite の字は 1 文字も変えない(印なし / sqlite)', () => {
    const plain = 'ビュー 集計 ← センサー · 120 行 × 3 列';
    expect(sqlViewStatusText('集計', ['センサー'], a)).toBe(plain);
    expect(sqlViewStatusText('集計', ['センサー'], { ...a, engine: 'sqlite' })).toBe(plain);
  });
});

/** 打った字を順に控える mock の取っ手。 */
function mockHandle(log: string[], target: DuckDbRaw = { columns: ['n'], types: ['Int32'], rows: [[1], [2], [3]] }): DuckDbHandle {
  return {
    put: (name) => {
      log.push(`put ${name}`);
      return Promise.resolve();
    },
    drop: (name) => {
      log.push(`drop ${name}`);
      return Promise.resolve();
    },
    query: (sql, maxRows) => {
      log.push(`query ${sql}`);
      if (/ORDER BY rowid LIMIT 1$/.test(sql)) {
        return Promise.resolve({ columns: ['column0'], types: ['Utf8'], rows: [['n']] });
      }
      if (/LIMIT 0$/.test(sql)) return Promise.resolve({ columns: ['column0'], types: ['Utf8'], rows: [] });
      if (/bool_and/.test(sql)) return Promise.resolve({ columns: ['x'], types: ['Bool'], rows: [[true]] });
      if (/^SELECT \* FROM "v" LIMIT/.test(sql)) {
        return Promise.resolve({ ...target, rows: maxRows === undefined ? target.rows : target.rows.slice(0, maxRows) });
      }
      return Promise.resolve({ columns: [], types: [], rows: [] });
    },
    terminate: () => {
      log.push('terminate');
      return Promise.resolve();
    },
  };
}

const LIMITS = { maxRows: 1000, maxSteps: 1000, maxMs: 1000 };
const parquetReq = (name = '売上', bytes = [1, 2]): DataflowEvalRequest => ({
  tables: [{ kind: 'asset', name, assetKey: 'k', bytes: new Uint8Array(bytes), format: 'parquet', noHeader: false }],
  views: [{ name: 'v', sql: `SELECT * FROM ${name}` }],
  target: 'v',
  limits: LIMITS,
});

describe('🔴 DuckDB の評価器(mock の取っ手 + 本物の DuckDbLease)', () => {
  function setup(target?: DuckDbRaw): { log: string[]; lease: DuckDbLease; opens: () => number } {
    const log: string[] = [];
    let n = 0;
    const lease = new DuckDbLease({
      open: () => {
        n += 1;
        log.push('open');
        return Promise.resolve(mockHandle(log, target));
      },
      idleMs: 60_000,
    });
    return { log, lease, opens: () => n };
  }

  it('🔴 put → 写す → 直後に drop → 全部写してから封印 → ビュー → 引く → ビューを消す(この順)', async () => {
    const { log, lease } = setup();
    const r = await createDuckDbDataflowRunner(lease).run(parquetReq());
    expect(r.engine).toBe('duckdb');
    expect(r.rows).toEqual([[1], [2], [3]]);
    const q = log.filter((l) => l !== 'open');
    expect(q).toEqual([
      'put dataflow_1.parquet',
      `query CREATE OR REPLACE TABLE "売上" AS SELECT * FROM read_parquet('dataflow_1.parquet')`,
      'drop dataflow_1.parquet',
      'query DROP TABLE IF EXISTS "__pkc_dataflow_stage"',
      `query ${DUCKDB_SEAL_SQL}`,
      'query CREATE OR REPLACE VIEW "v" AS SELECT * FROM 売上',
      'query SELECT * FROM "v" LIMIT 1001',
      'query DROP VIEW IF EXISTS "v"',
    ]);
    await lease.release();
  });

  it('🔴 引く文が落ちてもビューは消す(finally)', async () => {
    const log: string[] = [];
    const h = mockHandle(log);
    const base = h.query.bind(h);
    h.query = (sql, m) => (sql.startsWith('SELECT * FROM "v"') ? Promise.reject(new Error('boom')) : base(sql, m));
    const lease = new DuckDbLease({ open: () => Promise.resolve(h), idleMs: 60_000 });
    await expect(createDuckDbDataflowRunner(lease).run(parquetReq())).rejects.toThrow('boom');
    expect(log[log.length - 1]).toBe('query DROP VIEW IF EXISTS "v"');
    await lease.release();
  });

  it('🔴 写すのに失敗しても差し込んだ file は外す / 封印しないまま器を「入っている」と控えない', async () => {
    const log: string[] = [];
    const h = mockHandle(log);
    const base = h.query.bind(h);
    h.query = (sql, m) => (sql.includes('read_parquet') ? Promise.reject(new Error('bad parquet')) : base(sql, m));
    const lease = new DuckDbLease({ open: () => Promise.resolve(h), idleMs: 60_000 });
    await expect(createDuckDbDataflowRunner(lease).run(parquetReq())).rejects.toThrow('bad parquet');
    expect(log).toContain('drop dataflow_1.parquet');
    expect(log.some((l) => l.includes(DUCKDB_SEAL_SQL))).toBe(false);
    await lease.release();
  });

  it('🔴 同じ表の組なら器を使い回し(写し直さない)、表の組が変われば器を作り直す', async () => {
    const { log, lease, opens } = setup();
    const run = createDuckDbDataflowRunner(lease);
    await run.run(parquetReq());
    await run.run(parquetReq());
    expect(opens()).toBe(1);
    expect(log.filter((l) => l.startsWith('put'))).toHaveLength(1);
    // 中身が違う(別のノート)→ 前の器を畳んで起こし直す
    await run.run(parquetReq('売上', [9, 9]));
    expect(opens()).toBe(2);
    expect(log).toContain('terminate');
    // 名前だけ違う → これも作り直す
    await run.run(parquetReq('在庫', [9, 9]));
    expect(opens()).toBe(3);
    await lease.release();
  });

  it('truncated は maxRows + 1 行目で決まる', async () => {
    const { lease } = setup();
    const r = await createDuckDbDataflowRunner(lease).run({ ...parquetReq(), limits: { ...LIMITS, maxRows: 2 } });
    expect(r.rows).toEqual([[1], [2]]);
    expect(r.truncated).toBe(true);
    await lease.release();
  });

  it('🔴 ビューの SQL は門を通す(書き込み・SET・複数文は器を起こさずに断る)', async () => {
    for (const sql of ['DELETE FROM 売上', 'SET enable_external_access=true', 'SELECT 1; SELECT 2', 'INSTALL httpfs']) {
      const { lease, opens } = setup();
      await expect(
        createDuckDbDataflowRunner(lease).run({ ...parquetReq(), views: [{ name: 'v', sql }] }),
      ).rejects.toThrow(/ビュー「v」/);
      expect(opens(), sql).toBe(0);
    }
  });

  it('🔴 DuckDB を起こせない(オフラインの初回など)は理由を正直に言う', async () => {
    const lease = new DuckDbLease({ open: () => Promise.reject(new Error('fetch failed')) });
    await expect(createDuckDbDataflowRunner(lease).run(parquetReq())).rejects.toThrow(DATAFLOW_DUCKDB_NEEDED);
  });

  it('⚠ 起きた後の SQL の失敗は「DuckDB が必要」と言わない', async () => {
    const log: string[] = [];
    const h = mockHandle(log);
    const base = h.query.bind(h);
    h.query = (sql, m) =>
      sql.startsWith('SELECT * FROM "v"') ? Promise.reject(new Error('Binder Error: Referenced column "x" not found')) : base(sql, m);
    const lease = new DuckDbLease({ open: () => Promise.resolve(h), idleMs: 60_000 });
    const run = createDuckDbDataflowRunner(lease);
    await run.run({ ...parquetReq(), views: [{ name: 'w', sql: 'SELECT 1' }], target: 'w' }).catch(() => undefined);
    const e = await run.run(parquetReq()).catch((x: unknown) => x as Error);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).not.toContain(DATAFLOW_DUCKDB_NEEDED);
    await lease.release();
  });

  it('🔴 hold を立てない(30 秒使わなければ畳む ── 常駐しない)', async () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const log: string[] = [];
    const lease = new DuckDbLease({
      open: () => Promise.resolve(mockHandle(log)),
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimer: () => undefined,
    });
    await createDuckDbDataflowRunner(lease).run(parquetReq());
    expect(lease.awake).toBe(true);
    const idle = timers[timers.length - 1];
    expect(idle?.ms).toBe(30_000);
    idle?.fn();
    expect(lease.awake).toBe(false);
  });

  it('区切りの字の添付は仮の表を経て、写した file をすぐ外す', async () => {
    const { log, lease } = setup();
    await createDuckDbDataflowRunner(lease).run({
      ...parquetReq(),
      tables: [{ kind: 'asset', name: '売上', assetKey: 'k', bytes: new TextEncoder().encode('n\n1\n'), format: 'csv', noHeader: false }],
    });
    const i = log.indexOf('put dataflow_1.csv');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(log[i + 1]).toMatch(/^query CREATE OR REPLACE TABLE "__pkc_dataflow_stage" AS SELECT \* FROM read_csv\('dataflow_1\.csv'/);
    expect(log[i + 2]).toBe('drop dataflow_1.csv');
    expect(log.some((l) => /CREATE OR REPLACE TABLE "売上" AS SELECT TRY_CAST\(NULLIF\("column0", ''\) AS DOUBLE\) AS "n"/.test(l))).toBe(true);
    await lease.release();
  });
});
