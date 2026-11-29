/**
 * 🔴 **ノート内データフローを、本物の DuckDB(node 版)で評価する**(v4.2 PR-7)。
 *
 * mock の取っ手(`tests/adapter/dataflow-duckdb.test.ts`)は「どの順で何を打つか」しか言えない ──
 * **打った字で engine が本当に読めるか**はここで見る(CLAUDE.md §8 と同じ理由。`duckdb-read-formats.test.ts` の作法)。
 *
 * 見るのは:
 * - Parquet / JSON / NDJSON の添付を `read_parquet` / `read_json_auto` で読み、ビューを重ねて引ける
 * - 🔴 **区切りの字と本文の表は、内蔵の SQLite(本物の storage worker)と同じ列の名前・型・値になる**
 *   (`007` / `1.50` / `-0` は字、`120` / `-3.5` は数。見出しの重なりは `_2`。足りない升は空の字)
 * - 🔴 **外を塞いでいる**(評価の後、器から file を読めない)・**差し込んだ file を残さない**
 * - 🔴 **別のノートの表が残らない**(表の組が変われば器を作り直す)・ビューは毎回消える
 * - `truncated`(`maxRows + 1` 行目)
 *
 * ⚠ 拡張は別プロセスの HTTP で配る / node の環境で走らせる(`duckdb-read-formats.test.ts` の冒頭の理由)。
 */
/** @vitest-environment node */
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DuckDbLease, type DuckDbHandle } from '../src/adapter/platform/duckdb/duckdb-lease';
import { createDuckDbDataflowRunner } from '../src/adapter/platform/duckdb/duckdb-dataflow';
import type { DuckDbRaw } from '../src/features/query/duckdb-rows';
import type { DataflowEvalRequest, DataflowWireTable } from '../src/features/dataflow/eval-request';
import { buildParquet } from './features/parquet-fixture';
import type {
  ResultMap,
  StorageRequest,
  StorageResponse,
} from '../src/adapter/platform/storage/protocol';

const require = createRequire(import.meta.url);
const DIST = dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'));
const VENDOR = join(import.meta.dirname, '../vendor/duckdb-extensions');

const SERVER = `
const { createServer } = require('node:http');
const { existsSync, readFileSync } = require('node:fs');
const { join, normalize } = require('node:path');
const ROOT = process.argv[1];
createServer((req, res) => {
  const rel = normalize(decodeURIComponent((req.url || '').split('?')[0]));
  const p = join(ROOT, rel);
  if (!p.startsWith(ROOT) || !existsSync(p)) { res.statusCode = 404; res.end('no'); return; }
  res.setHeader('content-type', 'application/wasm');
  res.end(readFileSync(p));
}).listen(0, '127.0.0.1', function () { console.log(this.address().port); });
`;

interface Conn {
  query: (s: string) => {
    schema: { fields: Array<{ name: string; type: unknown }> };
    toArray: () => Array<Record<string, unknown>>;
  };
  close: () => void;
}
interface Engine {
  instantiate: () => Promise<unknown>;
  connect: () => Conn;
  registerFileBuffer: (name: string, bytes: Uint8Array) => void;
  dropFile: (name: string) => void;
}

let child: ChildProcess | null = null;
let port = 0;
let createDuckDB: (b: unknown, l: unknown, r: unknown) => Promise<Engine>;
let logger: unknown;
let runtime: unknown;
/** 起こした器の数と、いま差し込まれている file(器ごと)。 */
let opened = 0;
const liveFiles: Set<string>[] = [];
const handles: DuckDbHandle[] = [];

async function openReal(): Promise<DuckDbHandle> {
  const db = await createDuckDB(
    {
      mvp: { mainModule: join(DIST, 'duckdb-mvp.wasm'), mainWorker: null },
      eh: { mainModule: join(DIST, 'duckdb-eh.wasm'), mainWorker: null },
    },
    logger,
    runtime,
  );
  await db.instantiate();
  const conn = db.connect();
  conn.query(`SET custom_extension_repository='http://127.0.0.1:${String(port)}'`);
  for (const ext of ['json', 'parquet']) {
    conn.query(`INSTALL ${ext}`);
    conn.query(`LOAD ${ext}`);
  }
  opened += 1;
  const files = new Set<string>();
  liveFiles.push(files);
  const h: DuckDbHandle = {
    put: (name, bytes) => {
      db.registerFileBuffer(name, bytes);
      files.add(name);
      return Promise.resolve();
    },
    drop: (name) => {
      db.dropFile(name);
      files.delete(name);
      return Promise.resolve();
    },
    query: (sql, maxRows) => {
      try {
        const t = conn.query(sql);
        const columns = t.schema.fields.map((f) => f.name);
        const all = t.toArray().map((r) => columns.map((c) => r[c]));
        const raw: DuckDbRaw = {
          columns,
          types: t.schema.fields.map((f) => String(f.type)),
          rows: maxRows === undefined ? all : all.slice(0, maxRows),
        };
        return Promise.resolve(raw);
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
    },
    terminate: () => {
      conn.close();
      return Promise.resolve();
    },
  };
  handles.push(h);
  return h;
}

/** 実物の storage worker(SQLite の道との突き合わせ用)。 */
type Op = StorageRequest['op'];
const pending = new Map<number, (resp: StorageResponse) => void>();
let seq = 0;
const workerSelf: {
  onmessage: ((ev: { data: { id: number; req: StorageRequest } }) => void) | null;
} = { onmessage: null };
function request<O extends Op>(req: Extract<StorageRequest, { op: O }>): Promise<ResultMap[O]> {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (resp) => (resp.ok ? resolve(resp.result as ResultMap[O]) : reject(new Error(resp.error))));
    workerSelf.onmessage!({ data: { id, req } });
  });
}

beforeAll(async () => {
  (globalThis as unknown as Record<string, unknown>).self = workerSelf;
  (globalThis as unknown as Record<string, unknown>).postMessage = (msg: StorageResponse) => {
    const cb = pending.get(msg.id);
    pending.delete(msg.id);
    cb?.(msg);
  };
  await import('../src/adapter/platform/storage/storage-worker');
  await request({ op: 'init', dbName: 'unit-test' });
  port = await new Promise<number>((resolve, reject) => {
    const c = spawn(process.execPath, ['-e', SERVER, VENDOR], { stdio: ['ignore', 'pipe', 'pipe'] });
    child = c;
    c.stdout?.once('data', (b: Buffer) => {
      resolve(Number(b.toString('utf8').trim()));
    });
    c.once('error', reject);
  });
  const mod = (await import(/* @vite-ignore */ join(DIST, 'duckdb-node-blocking.cjs'))) as unknown as {
    default?: Record<string, unknown>;
  };
  const duck = (mod.default ?? mod) as {
    ConsoleLogger: new (l: unknown) => unknown;
    LogLevel: { ERROR: unknown };
    NODE_RUNTIME: unknown;
    createDuckDB: typeof createDuckDB;
  };
  createDuckDB = duck.createDuckDB;
  logger = new duck.ConsoleLogger(duck.LogLevel.ERROR);
  runtime = duck.NODE_RUNTIME;
}, 120_000);

afterAll(async () => {
  child?.kill();
  await request({ op: 'close' });
});

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const LIMITS = { maxRows: 1000, maxSteps: 200_000, maxMs: 4000 };
const req = (
  tables: DataflowWireTable[],
  views: { name: string; sql: string }[],
  target: string,
  maxRows = LIMITS.maxRows,
): DataflowEvalRequest => ({ tables, views, target, limits: { ...LIMITS, maxRows } });
const asset = (name: string, format: 'csv' | 'tsv' | 'parquet' | 'json' | 'ndjson', bytes: Uint8Array, noHeader = false): DataflowWireTable => ({
  kind: 'asset',
  name,
  assetKey: `k-${name}`,
  bytes,
  format,
  noHeader,
});

function newRunner(): { run: ReturnType<typeof createDuckDbDataflowRunner>; lease: DuckDbLease } {
  const lease = new DuckDbLease({ open: openReal, idleMs: 60_000 });
  return { run: createDuckDbDataflowRunner(lease), lease };
}

describe('🔴 DuckDB でノート内データフローを評価する(本物の engine)', () => {
  it('🔴 Parquet の添付にビューを 2 段重ねて引ける(答えに engine: duckdb)', async () => {
    const { run, lease } = newRunner();
    const bytes = buildParquet([
      { name: '地点', type: 'utf8', values: ['東', '西', '東'] },
      { name: '値', type: 'int32', values: [10, 20, 5] },
    ]);
    const r = await run.run(
      req(
        [asset('センサー', 'parquet', bytes)],
        [
          { name: '集計', sql: 'SELECT "地点", SUM("値") AS 計 FROM センサー GROUP BY "地点"' },
          { name: '上位', sql: 'SELECT * FROM 集計 ORDER BY 計 DESC' },
        ],
        '上位',
      ),
    );
    expect(r.engine).toBe('duckdb');
    expect(r.columns).toEqual(['地点', '計']);
    expect(r.rows).toEqual([
      ['西', 20],
      ['東', 15],
    ]);
    expect(r.truncated).toBe(false);
    await lease.release();
  });

  it('🔴 JSON(配列)と NDJSON(.jsonl)を読む', async () => {
    const { run, lease } = newRunner();
    const json = utf8(JSON.stringify([{ id: 1, 名: 'a' }, { id: 2, 名: 'b' }]));
    const nd = utf8('{"id":1,"点":3}\n{"id":2,"点":4}\n');
    const r = await run.run(
      req(
        [asset('ログ', 'json', json), asset('記録', 'ndjson', nd)],
        [{ name: 'v', sql: 'SELECT ログ.名, 記録.点 FROM ログ JOIN 記録 ON ログ.id = 記録.id ORDER BY 記録.点' }],
        'v',
      ),
    );
    expect(r.rows).toEqual([
      ['a', 3],
      ['b', 4],
    ]);
    await lease.release();
  });

  it('🔴 区切りの字の添付は、内蔵の SQLite と同じ列の名前・型・値になる(突き合わせ)', async () => {
    const csv = 'id,コード,金額,金額,率\n1,007,120,1.50,-3.5\n2,010,-0,2,\n3,x,7\n';
    const tables = [asset('売上', 'csv', utf8(csv))];
    const views = [{ name: 'v', sql: 'SELECT * FROM 売上' }];
    const lite = await request({ op: 'runNoteDataflow', input: req(tables, views, 'v') });
    const { run, lease } = newRunner();
    const duck = await run.run(req(tables, views, 'v'));
    expect(lite.columns, '前提が崩れている(SQLite の列)').toEqual(['id', 'コード', '金額', '金額_2', '率']);
    expect(duck.columns).toEqual(lite.columns);
    expect(duck.rows).toEqual(lite.rows);
    // 型の見当も同じ(数の列は数・字の列は字)
    expect(duck.columnTypes).toEqual(lite.columnTypes);
    // 🔴 数の列は本当に数として集計できる(`率` は -3.5 だけ ── 空は NULL)
    const agg = await run.run(req(tables, [{ name: 's', sql: 'SELECT SUM(id) AS a, SUM(率) AS b, MAX(コード) AS c FROM 売上' }], 's'));
    expect(agg.rows).toEqual([[6, -3.5, 'x']]);
    await lease.release();
  });

  it('tsv と noheader(col1..)も SQLite と同じ', async () => {
    const tsv = '東\t1\n西\t2\n';
    const tables = [asset('t', 'tsv', utf8(tsv), true)];
    const views = [{ name: 'v', sql: 'SELECT * FROM t' }];
    const lite = await request({ op: 'runNoteDataflow', input: req(tables, views, 'v') });
    const { run, lease } = newRunner();
    const duck = await run.run(req(tables, views, 'v'));
    expect(lite.columns).toEqual(['col1', 'col2']);
    expect(duck.columns).toEqual(lite.columns);
    expect(duck.rows).toEqual(lite.rows);
    await lease.release();
  });

  it('🔴 本文の表(inline)も SQLite と同じ(空の升は字の列では空の字・数の列では NULL)', async () => {
    const tables: DataflowWireTable[] = [
      {
        kind: 'inline',
        name: '表',
        columns: ['名', '数'],
        types: ['TEXT', 'REAL'],
        rows: [
          ['a, "b"', '1.5'],
          ['', ''],
          ['c', '3'],
        ],
      },
    ];
    const views = [{ name: 'v', sql: 'SELECT 名, 数, 数 IS NULL AS 空 FROM 表' }];
    const lite = await request({ op: 'runNoteDataflow', input: req(tables, views, 'v') });
    const { run, lease } = newRunner();
    const duck = await run.run(req(tables, views, 'v'));
    expect(duck.columns).toEqual(lite.columns);
    // ⚠ 真偽の表し方だけ engine で違う(SQLite は 0/1、DuckDB は字の true/false)── 値で突き合わせる
    const truth = (v: unknown): boolean => v === 1 || v === true || v === 'true';
    expect(duck.rows.map((r) => [r[0], r[1], truth(r[2])])).toEqual(lite.rows.map((r) => [r[0], r[1], truth(r[2])]));
    expect(duck.rows.map((r) => truth(r[2]))).toEqual([false, true, false]);
    expect(duck.rows[1]?.slice(0, 2)).toEqual(['', null]);
    await lease.release();
  });

  it('🔴 外を塞いでいる・差し込んだ file を残さない・ビューを残さない', async () => {
    const { run, lease } = newRunner();
    const before = handles.length;
    await run.run(req([asset('売上', 'csv', utf8('a\n1\n'))], [{ name: 'v', sql: 'SELECT * FROM 売上' }], 'v'));
    const h = handles[before];
    const files = liveFiles[before];
    expect(h, '前提が崩れている(器を起こしていない)').toBeDefined();
    expect([...(files ?? [])], '差し込んだ file が残っている').toEqual([]);
    // 🔴 塞いだ器では file を読めない(差し込み直しても)
    await h!.put('probe.csv', utf8('x\n1\n'));
    await expect(h!.query("SELECT * FROM read_csv_auto('probe.csv')")).rejects.toThrow(/external|Permission/i);
    await h!.drop('probe.csv');
    // 🔴 ビューは消えている(表だけ残る ── 同じ表の組の次の評価のため)
    const views = await h!.query("SELECT view_name FROM duckdb_views() WHERE NOT internal");
    expect(views.rows).toEqual([]);
    const tablesLeft = await h!.query('SELECT table_name FROM duckdb_tables() ORDER BY 1');
    expect(tablesLeft.rows).toEqual([['売上']]);
    await lease.release();
  });

  it('🔴 別のノート(表の組が違う)では器を作り直し、前の表が残らない', async () => {
    const { run, lease } = newRunner();
    const n0 = opened;
    await run.run(req([asset('甲', 'csv', utf8('a\n1\n'))], [{ name: 'v', sql: 'SELECT * FROM 甲' }], 'v'));
    // 同じ表の組なら器を使い回す(起こし直さない)
    await run.run(req([asset('甲', 'csv', utf8('a\n1\n'))], [{ name: 'w', sql: 'SELECT a + 1 AS b FROM 甲' }], 'w'));
    expect(opened - n0).toBe(1);
    // 別のノート: 甲 を引こうとしても無い
    await expect(
      run.run(req([asset('乙', 'csv', utf8('b\n2\n'))], [{ name: 'v', sql: 'SELECT * FROM 甲' }], 'v')),
    ).rejects.toThrow(/甲/);
    expect(opened - n0).toBe(2);
    await lease.release();
  });

  it('truncated(maxRows + 1 行目があれば true)', async () => {
    const { run, lease } = newRunner();
    const csv = 'n\n' + Array.from({ length: 5 }, (_, i) => String(i + 1)).join('\n') + '\n';
    const r = await run.run(req([asset('t', 'csv', utf8(csv))], [{ name: 'v', sql: 'SELECT * FROM t ORDER BY n' }], 'v', 3));
    expect(r.rows).toEqual([[1], [2], [3]]);
    expect(r.truncated).toBe(true);
    const all = await run.run(req([asset('t', 'csv', utf8(csv))], [{ name: 'v', sql: 'SELECT * FROM t ORDER BY n' }], 'v', 5));
    expect(all.truncated).toBe(false);
    await lease.release();
  });

  it('🔴 SQLite の升の天井を超える大きい表も評価できる(20 万升超え)', async () => {
    const { run, lease } = newRunner();
    const n = 120_000;
    const csv = 'a,b\n' + Array.from({ length: n }, (_, i) => `${String(i)},x`).join('\n') + '\n';
    const r = await run.run(req([asset('大', 'csv', utf8(csv))], [{ name: 'v', sql: 'SELECT COUNT(*) AS c, SUM(a) AS s FROM 大' }], 'v'));
    expect(r.rows).toEqual([[n, (n * (n - 1)) / 2]]);
    await lease.release();
  }, 60_000);
});
