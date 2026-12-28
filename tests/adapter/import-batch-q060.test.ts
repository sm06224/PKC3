/** @vitest-environment happy-dom */
/**
 * 🔴 **バックアップ・PKC2 の書き出しを 2 つ以上まとめて取り込む**(#2361、外部レビュー Q-060)。
 *
 * 1 つのファイルの取り込み(`importPkc2File`)は今までの道のまま ── ここでは、まとめ方の決めを見る
 * (1 つのファイルの道は作り物に替え、ファイル名ごとに「入れた / 失敗した / やめた / 空き容量」を演じさせる)。
 *
 * 守るもの:
 * - 選んだ順に全部入る(直す前は 1 つも入れずに「1 つずつ」と断った ── 下の「対照」)
 * - 確認は最初の 1 回だけで、続けて入れる個数を添える / そこで「やめる」なら 1 つも入れない
 * - 「取り込みを取り消す」の控えは最後に 1 回、全部の分を 1 つにまとめる(色・ピン・色ラベルも)
 * - 2 つ目で「やめる」と、2 つ目の書いた分だけ取り消し、1 つ目は残る(控えは 1 つ目だけ)
 * - ファイルのせいの失敗は飛ばして次へ / 空き容量の失敗は止める
 * - 差分ファイルと添付のパックを混ぜたら、何も入れずに断る
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Dispatcher } from '../../src/adapter/state/dispatcher';
import type { ImportDeps } from '../../src/adapter/ui/actions/import-pkc2';
import { ZipWriter } from '../../src/features/export/zip-writer';
import { WRITE_QUOTA_REFUSAL } from '../../src/features/storage/write-quota';
import type { CancelToken } from '../../src/features/job-cancel';

/** 1 つのファイルの道の作り物。ファイル名で振る舞いを決める。 */
const calls: string[] = [];
vi.mock('../../src/adapter/ui/actions/import-pkc2', () => ({
  importPkc2File: async (_d: unknown, deps: ImportDeps, file: File): Promise<number | null> => {
    calls.push(file.name);
    const n = file.name;
    if (n.startsWith('backup')) {
      const ok = await deps.confirmArchiveImport?.({ counts: {} } as never, n);
      if (ok === false) return null;
    }
    if (n.startsWith('broken')) {
      deps.reportFailure?.(`「${n}」: 取り込めない形式です`);
      return null;
    }
    if (n.startsWith('full')) {
      deps.reportFailure?.(`取り込みに失敗しました: ${WRITE_QUOTA_REFUSAL}`);
      return null;
    }
    const token = deps.job?.start('import');
    const lid = `lid-${n}`;
    if (n.startsWith('cancel')) {
      // 書いた後でやめた: 書いた分の控えを渡してから取り消す(`finishCancelled` と同じ順)
      token?.cancel();
      deps.imported?.([lid], { tagColors: false });
      deps.undoImport?.();
      if (token !== undefined) deps.job?.finish(token);
      return null;
    }
    deps.imported?.([lid], { tagColors: n.includes('color'), addedPins: [`pin-${n}`] });
    deps.report?.([`${n} の注意`]);
    deps.notify?.(`取り込み完了: 1 件`);
    if (token !== undefined) deps.job?.finish(token);
    return 1;
  },
}));

const { importFiles } = await import('../../src/adapter/ui/actions/import-file');

function booted(): Dispatcher {
  const d = new Dispatcher();
  d.dispatch({ type: 'SYS_BOOTED', cid: 'c1', metas: [], relations: [] });
  return d;
}

function rig(opts: { confirm?: boolean } = {}) {
  const seen = {
    imported: [] as Array<{ lids: readonly string[]; opts: unknown }>,
    undone: 0,
    confirms: [] as string[],
    failures: [] as string[],
    reports: [] as string[][],
    notices: [] as string[],
  };
  const tokens: CancelToken[] = [];
  const deps = {
    imported: (lids: readonly string[], o: unknown) => void seen.imported.push({ lids, opts: o }),
    undoImport: () => void seen.undone++,
    confirmArchiveImport: async (_p: unknown, name?: string) => {
      seen.confirms.push(name ?? '');
      return opts.confirm ?? true;
    },
    reportFailure: (m: string) => void seen.failures.push(m),
    report: (notes: readonly string[]) => void seen.reports.push([...notes]),
    notify: (m: string) => void seen.notices.push(m),
    job: {
      start: () => {
        let cancelled = false;
        const t = {
          get cancelled() {
            return cancelled;
          },
          cancel: () => {
            cancelled = true;
          },
          throwIfCancelled: () => undefined,
          onCancel: () => undefined,
        } as unknown as CancelToken;
        tokens.push(t);
        return t;
      },
      finish: () => undefined,
      cancelCurrent: () => false,
    },
  } as unknown as ImportDeps;
  return { deps, seen };
}

const f = (name: string): File => new File(['x'], name);

beforeEach(() => {
  calls.length = 0;
});

describe('#2361 まとめて取り込む(Q-060)', () => {
  it('🔴 2 つのバックアップを選ぶと、選んだ順に両方入り、確認は最初の 1 回だけ(続けて入れる個数を添える)', async () => {
    const { deps, seen } = rig();
    const r = await importFiles(booted(), deps, [f('backup-1.pkc3-notes.zip'), f('backup-2.pkc3-notes.zip')]);
    expect(r).toBe(2);
    expect(calls).toEqual(['backup-1.pkc3-notes.zip', 'backup-2.pkc3-notes.zip']);
    expect(seen.confirms).toEqual(['backup-1.pkc3-notes.zip(このあと残りの 1 個のファイルも続けて取り込みます)']);
    expect(seen.failures).toEqual([]);
    expect(seen.notices.at(-1)).toBe('2 個のファイルを取り込みました(2 件)');
  });

  it('🔴 「取り込みを取り消す」の控えは最後に 1 回、全部の分を 1 つにまとめる(色・ピンも)', async () => {
    const { deps, seen } = rig();
    await importFiles(booted(), deps, [f('a-color.zip'), f('b.zip'), f('c.zip')]);
    expect(seen.imported).toHaveLength(1);
    expect(seen.imported[0]!.lids).toEqual(['lid-a-color.zip', 'lid-b.zip', 'lid-c.zip']);
    expect(seen.imported[0]!.opts).toEqual({ tagColors: true, addedPins: ['pin-a-color.zip', 'pin-b.zip', 'pin-c.zip'] });
    // 注意の面も最後に 1 回(取り消しの操作が、まとめた控えを指す)
    expect(seen.reports).toEqual([['「a-color.zip」: a-color.zip の注意', '「b.zip」: b.zip の注意', '「c.zip」: c.zip の注意']]);
  });

  it('🔴 最初の確認で「やめる」なら、1 つも入れない', async () => {
    const { deps, seen } = rig({ confirm: false });
    const r = await importFiles(booted(), deps, [f('backup-1.zip'), f('backup-2.zip')]);
    expect(r).toBeNull();
    expect(calls).toEqual(['backup-1.zip']);
    expect(seen.imported).toEqual([]);
  });

  it('🔴 2 つ目で「やめる」と、2 つ目の書いた分だけ取り消し、1 つ目は残る(控えは 1 つ目だけ)', async () => {
    const { deps, seen } = rig();
    await importFiles(booted(), deps, [f('first.zip'), f('cancel-second.zip'), f('third.zip')]);
    expect(calls, '3 つ目は始めない').toEqual(['first.zip', 'cancel-second.zip']);
    // 取り消しの前に渡すのは 2 つ目の分だけ / 最後に渡すのは 1 つ目の分だけ
    expect(seen.imported.map((x) => x.lids)).toEqual([['lid-cancel-second.zip'], ['lid-first.zip']]);
    expect(seen.undone).toBe(1);
    expect(seen.notices.at(-1)).toContain('途中でやめました');
    expect(seen.notices.at(-1)).toContain('残りの 1 個は取り込んでいません');
  });

  it('🔴 ファイルのせいの失敗は飛ばして次へ。名前つきで最後に知らせる', async () => {
    const { deps, seen } = rig();
    const r = await importFiles(booted(), deps, [f('broken.zip'), f('ok.zip')]);
    expect(r).toBe(1);
    expect(calls).toEqual(['broken.zip', 'ok.zip']);
    expect(seen.notices.at(-1)).toBe('1 個のファイルを取り込みました(1 件)。1 個は取り込めませんでした');
    expect(seen.reports[0]!.some((n) => n.startsWith('「broken.zip」を取り込めませんでした'))).toBe(true);
  });

  it('🔴 空き容量の失敗は止める(残りは始めない)', async () => {
    const { deps, seen } = rig();
    await importFiles(booted(), deps, [f('ok.zip'), f('full.zip'), f('later.zip')]);
    expect(calls).toEqual(['ok.zip', 'full.zip']);
    expect(seen.notices.at(-1)).toContain('途中で止めました');
    expect(seen.imported.map((x) => x.lids)).toEqual([['lid-ok.zip']]);
  });

  it('🔴 差分ファイルを混ぜたら、何も入れずに断る', async () => {
    const w = new ZipWriter();
    await w.add('manifest.json', [JSON.stringify({ format: 'pkc3-diff' })]);
    const diff = new File([await w.finish()], 'x.pkc3-diff.zip');
    const { deps, seen } = rig();
    const r = await importFiles(booted(), deps, [f('ok.zip'), diff]);
    expect(r).toBeNull();
    expect(calls).toEqual([]);
    expect(seen.failures.join('')).toContain('まとめずに 1 つずつ');
  });

  it('対照: 1 つだけなら、今までどおりそのまま 1 つの道へ(控えも、そのファイルの道が渡す)', async () => {
    const { deps, seen } = rig();
    await importFiles(booted(), deps, [f('one.zip')]);
    expect(calls).toEqual(['one.zip']);
    expect(seen.imported.map((x) => x.lids)).toEqual([['lid-one.zip']]);
    expect(seen.notices.at(-1)).toBe('取り込み完了: 1 件');
  });
});
