/** @vitest-environment happy-dom */
/**
 * 🔴 #2186 ③ ── 添付の大きさの控え → DuckDB の事前予告(ビュー枠・データフロー図)。
 *
 * 守る主張:
 * 1. 控えるのは主スレッドが手にした数だけ(格納の commit 後 / 取り出し / 評価の読込)。⚠ Blob の中身は読まない
 * 2. 書込が失敗(abort)した添付は控えない / 消したら捨てる / 上限で古い順に捨てる
 * 3. 控えがあればビュー枠に「DuckDB 予定」、データフロー図のボタンの横に予告が出る。控えが無ければ従来どおり出ない
 * 4. 予告を出しても DuckDB も添付の読込も起こさない(読込の口の呼び出し 0 回)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetBlobStore } from '../../src/adapter/platform/storage/asset-blob-store';
import {
  ASSET_BYTE_SIZES_MAX,
  clearAssetByteSizes,
  forgetAssetByteSize,
  knownAssetByteSize,
  rememberAssetByteSize,
  seedAssetByteSizes,
} from '../../src/adapter/platform/storage/asset-byte-sizes';
import { readFileSync } from 'node:fs';
import { duckDbForecastHtml } from '../../src/adapter/ui/render/sql-embed-hydrate';
import { DataflowLineageControl } from '../../src/adapter/ui/render/dataflow-lineage';
import { DataflowEngine } from '../../src/adapter/ui/render/dataflow-engine';
import { DATAFLOW_SQLITE_ASSET_MAX_BYTES } from '../../src/features/dataflow/engine-select';
import { buildNoteDataflow } from '../../src/features/dataflow';
import { renderMarkdown } from '../../src/features/markdown/markdown-render';

type Handler = (() => void) | null;

/** 偽 IDB(`asset-blob-commit.test.ts` と同じ作り)。`outcome` で書込の決着を、`stored` で読みの答えを決める。 */
function installFakeIdb(outcome: 'commit' | 'abort', stored: unknown = null): void {
  const makeTx = (): Record<string, unknown> => {
    const t: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null, error: new Error('quota') };
    const req = (result: unknown, settle: boolean) => {
      const r: Record<string, unknown> = { onsuccess: null, onerror: null, result, error: null };
      queueMicrotask(() => {
        (r['onsuccess'] as Handler)?.();
        if (settle) queueMicrotask(() => (outcome === 'commit' ? (t['oncomplete'] as Handler)?.() : (t['onabort'] as Handler)?.()));
      });
      return r;
    };
    t['objectStore'] = () => ({ put: () => req(undefined, true), delete: () => req(undefined, true), get: () => req(stored, false) });
    return t;
  };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const r: Record<string, unknown> = {
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        result: { objectStoreNames: { contains: () => true }, transaction: () => makeTx() },
      };
      queueMicrotask(() => (r['onsuccess'] as Handler)?.());
      return r;
    },
  });
}

/** Blob の中身を読む口を見張る(呼ばれたら 1 つでも数える)。 */
function watchBlobReads() {
  return [
    vi.spyOn(Blob.prototype, 'arrayBuffer'),
    vi.spyOn(Blob.prototype, 'text'),
    vi.spyOn(Blob.prototype, 'stream'),
    vi.spyOn(Blob.prototype, 'slice'),
  ];
}
const readCalls = (spies: ReturnType<typeof watchBlobReads>): number => spies.reduce((n, s) => n + s.mock.calls.length, 0);

const F = '```';
const NOTE = ['[売上.csv](asset:ast-big)', '', `${F}sql view=v`, 'SELECT * FROM 売上', F].join('\n');

beforeEach(() => clearAssetByteSizes());
afterEach(() => {
  clearAssetByteSizes();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('添付の大きさの控え', () => {
  it('格納(commit 後)で blob.size を控える ── 中身は読まない', async () => {
    installFakeIdb('commit');
    const spies = watchBlobReads();
    await new AssetBlobStore().put('c1', 'k1', new Blob(['abcde']));
    expect(knownAssetByteSize('k1')).toBe(5);
    expect(readCalls(spies)).toBe(0);
  });

  it('🔴 書込が abort したら控えない(在りもしない添付の大きさを持たない)', async () => {
    installFakeIdb('abort');
    await expect(new AssetBlobStore().put('c1', 'k1', new Blob(['abcde']))).rejects.toThrow();
    expect(knownAssetByteSize('k1')).toBeUndefined();
  });

  it('取り出したら控える(読み手が中身を使う前に、大きさだけ)/ 見つからなければ控えない', async () => {
    installFakeIdb('commit', new Blob(['123']));
    const spies = watchBlobReads();
    const b = await new AssetBlobStore().get('c1', 'k2');
    expect(b).not.toBeNull();
    expect(knownAssetByteSize('k2')).toBe(3);
    expect(readCalls(spies)).toBe(0);
    vi.unstubAllGlobals();
    installFakeIdb('commit', null);
    await new AssetBlobStore().get('c1', 'k3');
    expect(knownAssetByteSize('k3')).toBeUndefined();
  });

  it('消したら捨てる・壊れた数は控えない・上限で古い順に捨てる', async () => {
    installFakeIdb('commit');
    rememberAssetByteSize('k4', 9);
    await new AssetBlobStore().delete('c1', 'k4');
    expect(knownAssetByteSize('k4')).toBeUndefined();
    rememberAssetByteSize('k5', Number.NaN);
    rememberAssetByteSize('k5', -1);
    expect(knownAssetByteSize('k5')).toBeUndefined();
    for (let i = 0; i <= ASSET_BYTE_SIZES_MAX; i++) rememberAssetByteSize(`n${String(i)}`, i);
    expect(knownAssetByteSize('n0')).toBeUndefined();
    expect(knownAssetByteSize(`n${String(ASSET_BYTE_SIZES_MAX)}`)).toBe(ASSET_BYTE_SIZES_MAX);
    forgetAssetByteSize(`n${String(ASSET_BYTE_SIZES_MAX)}`);
    expect(knownAssetByteSize(`n${String(ASSET_BYTE_SIZES_MAX)}`)).toBeUndefined();
  });

  it('ノート内データフローが評価のために読んだ大きさも控える', async () => {
    const readAsset = vi.fn(async () => new TextEncoder().encode('a,b\n1,2\n'));
    const engine = new DataflowEngine({ run: null, readAsset });
    await engine.evaluate(NOTE, 'v');
    expect(readAsset).toHaveBeenCalledTimes(1);
    expect(knownAssetByteSize('ast-big')).toBe(8);
  });
});

describe('🔴 控えた大きさで DuckDB を予告する(ビュー枠・データフロー図)', () => {
  const lineageBar = () => {
    document.body.innerHTML = '';
    const slot = document.createElement('div');
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown(NOTE, { sourceLineAnchors: true });
    document.body.append(slot, host);
    const readAsset = vi.fn(async () => null);
    const runDuck = vi.fn();
    const ctl = new DataflowLineageControl(() => new DataflowEngine({ run: null, readAsset, runDuck }));
    ctl.sync(slot, host, 'n1', NOTE);
    return { slot, readAsset, runDuck };
  };

  it('控えが無ければ従来どおり何も出さない(対照群)', () => {
    expect(duckDbForecastHtml(buildNoteDataflow(NOTE), 'v')).toBe('');
    expect(lineageBar().slot.querySelector('[data-pkc-lineage-duckdb]')).toBeNull();
  });

  it('ちょうど 2 MB は SQLite のまま(境界)', () => {
    rememberAssetByteSize('ast-big', DATAFLOW_SQLITE_ASSET_MAX_BYTES);
    expect(duckDbForecastHtml(buildNoteDataflow(NOTE), 'v')).toBe('');
    expect(lineageBar().slot.querySelector('[data-pkc-lineage-duckdb]')).toBeNull();
  });

  it('2 MB + 1 B: ビュー枠に「DuckDB 予定」、図のボタンの横に予告 ── DuckDB も添付の読込も起こさない', () => {
    rememberAssetByteSize('ast-big', DATAFLOW_SQLITE_ASSET_MAX_BYTES + 1);
    const html = duckDbForecastHtml(buildNoteDataflow(NOTE), 'v');
    expect(html).toContain('DuckDB 予定');
    expect(html).toContain('表が大きいため');
    const { slot, readAsset, runDuck } = lineageBar();
    const note = slot.querySelector<HTMLElement>('[data-pkc-lineage-duckdb]')!;
    expect(note).not.toBeNull();
    expect(note.textContent).toContain('1 件');
    expect(note.title).toContain('ビュー「v」: 表が大きいため');
    expect(readAsset).not.toHaveBeenCalled();
    expect(runDuck).not.toHaveBeenCalled();
  });
});

describe('🔴 起動・再読込で登録の大きさを控える(#2197 ①)', () => {
  it('まだ開いていない添付でも、登録の大きさから「DuckDB 予定」が出る ── 中身は読まない', () => {
    const spies = watchBlobReads();
    seedAssetByteSizes([{ key: 'ast-big', size: DATAFLOW_SQLITE_ASSET_MAX_BYTES + 1 }]);
    expect(knownAssetByteSize('ast-big')).toBe(DATAFLOW_SQLITE_ASSET_MAX_BYTES + 1);
    expect(duckDbForecastHtml(buildNoteDataflow(NOTE), 'v')).toContain('DuckDB 予定');
    expect(readCalls(spies)).toBe(0);
  });

  it('size の無い行・壊れた数は控えない / 入れ替えで前の控えは消える', () => {
    seedAssetByteSizes([
      { key: 'a', size: 10 },
      { key: 'b', size: null },
      { key: 'c', size: -1 },
      { key: '', size: 5 },
    ]);
    expect(knownAssetByteSize('a')).toBe(10);
    expect(knownAssetByteSize('b')).toBeUndefined();
    expect(knownAssetByteSize('c')).toBeUndefined();
    seedAssetByteSizes([{ key: 'd', size: 1 }]);
    expect(knownAssetByteSize('a')).toBeUndefined();
    expect(knownAssetByteSize('d')).toBe(1);
  });

  it('手にした数が先 / 消したら起動の控えからも捨てる / 上限の追い出しに巻き込まれない', () => {
    seedAssetByteSizes([{ key: 'k', size: 1 }]);
    rememberAssetByteSize('k', 2);
    expect(knownAssetByteSize('k')).toBe(2);
    forgetAssetByteSize('k');
    expect(knownAssetByteSize('k')).toBeUndefined();
    seedAssetByteSizes([{ key: 'ast-big', size: 7 }]);
    for (let i = 0; i <= ASSET_BYTE_SIZES_MAX; i++) rememberAssetByteSize(`n${String(i)}`, i);
    expect(knownAssetByteSize('ast-big')).toBe(7);
  });

  it('起動と再読込の共通の経路(loadSnapshot)が、同じ往復で登録の大きさを読んで控える', () => {
    const src = readFileSync('src/main.ts', 'utf8');
    const start = src.indexOf('const loadSnapshot = async () => {');
    expect(start).toBeGreaterThan(0);
    const body = src.slice(start, src.indexOf('\n  };', start));
    expect(body).toContain("op: 'listAssetMetas'");
    expect(body).toContain('seedAssetByteSizes(');
  });
});
