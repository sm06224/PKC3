/** @vitest-environment node */
/**
 * 🔴 **端末間の同期(#2000)段 3 ── 同期フォルダ(全データ)を、実物の worker の端末 2〜3 台と、共有の「フォルダ」で通す**。
 *
 * フォルダは test 用の作り物(メモリ上)で、**全端末が同じ物を見る** = クラウドドライブが同期し終えた状態。
 * 見る物: 人がファイルを運ばずに、片方の変更(本文・色ラベル・削除)がもう片方へ届く / 初めての相手の確認は 1 度で済む /
 * 中身が同じ回は書き直さない / 許可が切れたら止まって言う / 設定がオフなら何も書かない / やめたら記録が消えてファイルは残る /
 * 同じ端末 id の別の端末が書いたら、書かずに止まる。
 * 空振り防止: 「届いた」は相手の DB(`listEntryMetas` / `getBodies` / `listNoteLabels`)で見る。対照群として、回す前に無いことも見る。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { applySyncDiff, buildSyncDiff, importSyncDiff } from '../../src/adapter/ui/actions/sync-diff';
import { readDiffZip } from '../../src/features/sync/diff-file';
import { SyncFolder, SYNC_FOLDER_LOADING_MARK, SYNC_FOLDER_NO_PERSIST_MARK, type SyncFolderDirLike, type SyncFolderSaved, type SyncFolderStore } from '../../src/adapter/platform/sync-folder';
import { folderFileName } from '../../src/features/sync/sync-folder';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

/** 全端末が共有する作り物のフォルダ。 */
class FakeFolder implements SyncFolderDirLike {
  readonly name = 'クラウドの同期フォルダ';
  files = new Map<string, { blob: Blob; mtime: number }>();
  clock = 1000;
  permission: 'granted' | 'prompt' = 'granted';
  grantOnRequest = true;
  writes: string[] = [];
  async *values(): AsyncIterable<{ kind: string; name: string }> {
    for (const name of [...this.files.keys()]) yield { kind: 'file', name };
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name) && options?.create !== true) {
      const e = new Error('not found');
      e.name = 'NotFoundError';
      throw e;
    }
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const folder = this;
    return {
      kind: 'file' as const,
      name,
      async getFile(): Promise<File> {
        const f = folder.files.get(name);
        return new File([f?.blob ?? new Blob([])], name, { lastModified: f?.mtime ?? 0 });
      },
      async createWritable() {
        const parts: Blob[] = [];
        return {
          write: async (d: Blob | string) => void parts.push(typeof d === 'string' ? new Blob([d]) : d),
          close: async () => {
            folder.files.set(name, { blob: new Blob(parts), mtime: ++folder.clock });
            folder.writes.push(name);
          },
        };
      },
    };
  }
  async getDirectoryHandle(): Promise<never> {
    throw new Error('使わない');
  }
  async removeEntry(name: string): Promise<void> {
    this.files.delete(name);
  }
  async queryPermission(): Promise<string> {
    return this.permission;
  }
  async requestPermission(): Promise<string> {
    if (this.grantOnRequest) this.permission = 'granted';
    return this.permission;
  }
}

class MemStore implements SyncFolderStore {
  map = new Map<string, SyncFolderSaved>();
  loads = 0;
  async load(cid: string) {
    this.loads++;
    return this.map.get(cid) ?? null;
  }
  async save(cid: string, v: SyncFolderSaved) {
    this.map.set(cid, structuredClone({ ...v, handle: null }) as unknown as SyncFolderSaved);
    (this.map.get(cid) as SyncFolderSaved).handle = v.handle;
  }
  async remove(cid: string) {
    this.map.delete(cid);
  }
  marks = new Map<string, string>();
  async getMark(k: string) {
    return this.marks.get(k) ?? null;
  }
  async setMark(k: string, v: string | null) {
    if (v === null) this.marks.delete(k);
    else this.marks.set(k, v);
  }
}

interface Rig {
  d: SyncDevice;
  sf: SyncFolder;
  store: MemStore;
  says: string[];
  fails: string[];
}

const devices: SyncDevice[] = [];
afterEach(async () => {
  for (const d of devices.splice(0)) await d.close().catch(() => undefined);
});

/**
 * 🔴 **古い版(#2363 より前)の端末をまねる**: 戻した記録を書かない・読まない・憶えない、削除を受け取ったら自分の名前で記録する。
 * ⚠ 保存側の実物は新しい版のまま。入口と出口で、古い版に無い欄(`revivals` / `trashNames`)を落とすだけでまねる。
 */
function oldVersionDeps(d: SyncDevice): ReturnType<SyncDevice['deps']> {
  const request = (async (req: { op: string; input?: Record<string, unknown> }) => {
    if (req.op === 'syncSnapshot') {
      // 古い版は版の印(#2378)を知らない: 印の行も、記録に添えた印も無い
      const got = (await d.request(req as never)) as unknown as Record<string, unknown>;
      const snap = { ...got, revivals: [], undone: [] } as unknown as Record<string, unknown> & { bases: Record<string, Record<string, unknown>> };
      delete snap.marks;
      snap.bases = Object.fromEntries(Object.entries(snap.bases).map(([k, b]) => [k, { baseline: b.baseline, at: b.at }]));
      return snap;
    }
    if (req.op === 'syncApply' && req.input !== undefined) {
      const rest = { ...req.input };
      delete rest.trashNames;
      delete rest.revivals;
      delete rest.baselineMarks;
      delete rest.markUpdates;
      return d.request({ ...req, input: rest } as never);
    }
    if (req.op === 'syncCommitExport') {
      const rest = { ...(req as Record<string, unknown>) };
      delete rest.marks;
      return d.request(rest as never);
    }
    return d.request(req as never);
  }) as ReturnType<SyncDevice['deps']>['request'];
  return d.deps({ request });
}

async function rig(name: string, folder: SyncFolderDirLike, opts: { enabled?: boolean; store?: MemStore; cid?: string; old?: boolean } = {}): Promise<Rig> {
  const d = await spawnDevice(name, opts.cid);
  devices.push(d);
  const depsOf = (): ReturnType<SyncDevice['deps']> => (opts.old === true ? oldVersionDeps(d) : d.deps());
  await d.setEnabled(opts.enabled ?? true);
  const store = opts.store ?? new MemStore();
  const says: string[] = [];
  const fails: string[] = [];
  const sf = new SyncFolder({
    cid: () => d.cid,
    enabled: () => d.enabled,
    picker: async () => folder,
    store,
    lock: null,
    device: async () => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string,
    build: (t) => buildSyncDiff(depsOf(), t),
    apply: async (file, nm, auto) => {
      const diff = await readDiffZip(file);
      // 古い版は `revivals` の欄を知らない(読み飛ばす)
      if (opts.old === true) {
        delete diff.container.revivals;
        delete diff.container.undone;
        // 古い版は版の印(#2378)の欄を読まない
        const strip = (l: Array<{ v?: string }>): void => l.forEach((f) => delete f.v);
        strip(diff.container.fingerprints);
        strip(diff.container.peerBase);
        for (const l of Object.values(diff.container.peerBases ?? {})) strip(l);
      }
      return { outcome: await applySyncDiff(depsOf(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
    },
    say: (t) => void says.push(t),
    fail: (t) => void fails.push(t),
    onChange: () => undefined,
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
  return { d, sf, store, says, fails };
}

/**
 * A の端末のデータを複製した別の端末が書いたファイルを作る: A 自身の書き出し(A の id・A の中身)で、A の控え(`out:<連番>`、8 件まで)から
 * 押し出された古い物 = A から見て「自分の id なのに自分の記録に無い」ファイル。
 */
async function cloneBlobOf(d: SyncDevice): Promise<Blob> {
  const first = await buildSyncDiff(d.deps(), { kind: 'download', all: true });
  if (first.skipped) throw new Error('書けていない');
  for (let i = 0; i < 9; i++) await buildSyncDiff(d.deps(), { kind: 'download', all: true });
  return first.blob;
}

const titles = async (d: SyncDevice): Promise<string[]> => (await d.request({ op: 'listEntryMetas', cid: d.cid })).map((m) => m.title).sort();
const bodyOf = async (d: SyncDevice, lid: string): Promise<string | null> => (await d.request({ op: 'getBodies', cid: d.cid, lids: [lid] }))[0]?.body ?? null;
const deviceId = async (d: SyncDevice): Promise<string> => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string;

describe('同期フォルダ(段 3)', () => {
  it('人がファイルを運ばずに、本文・色ラベル・削除が届く。初めての相手の確認は片方で 1 度だけ', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', '日本語のメモ', '最初の本文');
    await A.sf.pick();
    expect(A.fails).toEqual([]);
    expect([...folder.files.keys()], 'A のファイルだけが置かれる').toEqual([folderFileName(await deviceId(A.d))]);
    expect(await titles(B.d), '対照群: B にはまだ無い').toEqual([]);

    await B.sf.pick(); // 手で選んだ回 = 初めての相手を確認する
    expect(B.fails).toEqual([]);
    expect(B.d.confirms.length, 'B の側で 1 度だけ確認する').toBe(1);
    expect(await titles(B.d)).toEqual(['日本語のメモ']);
    expect(folder.files.size, '端末ごとに 1 つ').toBe(2);

    // A の定期の回(無人)── B の側で確認済みなので、A では聞かずに取り込む
    await B.d.put('n2', 'B で書いた', 'B の本文');
    await B.sf.syncNow(false);
    await A.sf.syncNow(false);
    expect(A.fails).toEqual([]);
    expect(A.d.confirms, 'A では確認を出さない').toEqual([]);
    expect(await titles(A.d)).toEqual(['B で書いた', '日本語のメモ']);

    // 編集・色・削除が無人の回で届く
    await A.d.put('n1', '日本語のメモ', '直した本文');
    await A.d.request({ op: 'putNoteLabel', cid: A.d.cid, lid: 'n1', color: 4 });
    await A.d.del('n2');
    await A.sf.syncNow(false);
    await B.sf.syncNow(false);
    expect(B.fails).toEqual([]);
    expect(await bodyOf(B.d, 'n1')).toBe('直した本文');
    expect((await B.d.request({ op: 'listNoteLabels', cid: B.d.cid })).map((x) => [x.lid, x.color])).toEqual([['n1', 4]]);
    expect(await titles(B.d), '相手で消したノートはゴミ箱へ').toEqual(['日本語のメモ']);
  });

  it('中身が同じ回は書き直さない(定期の回で同じファイルを書き続けない)。自分しか居ない間も書き直さない', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    expect(folder.writes.length, '対照群: 最初は書く').toBe(1);
    await A.d.put('n1', 'メモ', '一人で直した');
    await A.sf.syncNow(false);
    expect(folder.writes.length, '読む相手が居ない間は書き直さない').toBe(1);
    await B.sf.pick();
    expect(await bodyOf(B.d, 'n1'), '古いファイルでもまず取り込める').toBe('本文');
    await A.sf.syncNow(false); // B が加わった ── 全件を書き直す
    await B.sf.syncNow(false);
    expect(await bodyOf(B.d, 'n1'), '次の回で新しい本文が届く').toBe('一人で直した');
    const n = folder.writes.length;
    await A.sf.syncNow(false);
    await A.sf.syncNow(false);
    await B.sf.syncNow(false);
    await A.sf.syncNow(false);
    const steady = folder.writes.length;
    await A.sf.syncNow(false);
    await B.sf.syncNow(false);
    expect(folder.writes.length, '落ち着いた後は、変わっていないので書かない').toBe(steady);
    expect(steady - n, '落ち着くまでの書き直しは少ない').toBeLessThanOrEqual(4);
    await A.d.put('n1', 'メモ', '本文を直した');
    await A.sf.syncNow(false);
    expect(folder.writes.length, '変わったら書く').toBe(steady + 1);
    await B.sf.syncNow(false);
    expect(await bodyOf(B.d, 'n1')).toBe('本文を直した');
  });

  it('3 台目が加わっても、全員に届く(端末ごとのファイルを全員が読む)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'A のメモ', 'a');
    await A.sf.pick();
    await B.sf.pick();
    await A.sf.syncNow(false);
    const C = await rig('C', folder);
    await C.d.put('c1', 'C のメモ', 'c');
    await C.sf.pick();
    expect(C.fails).toEqual([]);
    expect(await titles(C.d)).toEqual(['A のメモ', 'C のメモ']);
    for (let i = 0; i < 2; i++) for (const r of [A, B, C]) await r.sf.syncNow(false);
    for (const r of [A, B, C]) {
      expect(r.fails, r.d.name).toEqual([]);
      expect(await titles(r.d), r.d.name).toEqual(['A のメモ', 'C のメモ']);
    }
  });

  /**
   * 🔴 **保管先の口(RemoteBox)を通しても、エラーの名前が回まで届く**(#2000 段 4a-1 着地前レビュー ⚠3)── 一覧で
   *   `NotAllowedError` / `NotFoundError` が出たら「許可が切れた / フォルダが消えた」として選び直しを頼む(握り潰して
   *   ふつうの失敗にすると、許可の出し直しの案内が出なくなる)。
   */
  it.each(['NotAllowedError', 'NotFoundError'])('🔴 一覧で %s が出たら、許可・選び直しの状態になる', async (name) => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    await A.sf.pick();
    // 次の回の一覧で投げる
    folder.values = (): AsyncIterable<{ kind: string; name: string }> => ({
      [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(Object.assign(new Error('x'), { name })) }),
    });
    await A.sf.syncNow(false);
    expect(A.sf.view().phase, `${name} が許可・選び直しにならない`).toBe('permission');
    expect(A.fails.at(-1) ?? '').toContain('選び直してください');
  });

  it('許可が切れていたら止まって言い、「許可を出し直す」で戻る(handle は憶えている)', async () => {
    const folder = new FakeFolder();
    const store = new MemStore();
    const A = await rig('A', folder, { store });
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    expect(store.map.has(A.d.cid), 'フォルダを憶えた').toBe(true);
    // 開き直した(新しい SyncFolder)── 許可は「聞き直し」の状態
    folder.permission = 'prompt';
    const writes = folder.writes.length;
    const A2 = new SyncFolder({
      cid: () => A.d.cid,
      enabled: () => true,
      picker: async () => folder,
      store,
      device: async () => deviceId(A.d),
      build: (t) => buildSyncDiff(A.d.deps(), t),
      apply: async (file, nm, auto) => {
        const diff = await readDiffZip(file);
        return { outcome: await applySyncDiff(A.d.deps(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
      },
      say: () => undefined,
      fail: () => undefined,
      onChange: () => undefined,
      setTimer: () => 0,
    });
    await A2.boot();
    expect(A2.view().phase).toBe('permission');
    expect(A2.view().folderName).toBe('クラウドの同期フォルダ');
    // 相手(B)のファイルを置く ── 許可が戻れば取り込む物がある
    const B = await rig('B', new FakeFolder());
    await B.d.put('b1', 'B のメモ', 'b');
    const built = await buildSyncDiff(B.d.deps(), { kind: 'folder', others: [], wantedBy: [], want: [], ownFilePresent: false, lastKey: null });
    if (built.skipped) throw new Error('書けていない');
    folder.files.set(folderFileName(await deviceId(B.d)), { blob: built.blob, mtime: ++folder.clock });
    await A2.syncNow(false);
    expect(A2.view().lastAt, '許可が無い間は回らない').toBeNull();
    expect(folder.writes.length, '許可が無い間は書かない').toBe(writes);
    expect(await titles(A.d), '許可が無い間は取り込まない').toEqual(['メモ']);
    await A2.reconnect();
    expect(A2.view().phase).toBe('idle');
    expect(await titles(A.d), '許可が戻ったら取り込む(手で = 初めての相手を確認する)').toEqual(['B のメモ', 'メモ']);
    expect(folder.writes.length, '相手が居るので全件を書き直す').toBe(writes + 1);
  });

  it('設定「端末間の同期」がオフなら、選べず・何も書かない', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder, { enabled: false });
    await A.sf.boot();
    expect(A.sf.view().phase).toBe('off');
    await A.sf.pick();
    expect(A.fails.join('\n')).toContain('端末間の同期');
    expect(folder.files.size).toBe(0);
    expect(A.store.map.size).toBe(0);
  });

  it('やめると handle と記録が消え、フォルダのファイルは残る(片道にしない)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    expect(A.store.map.size).toBe(1);
    await A.sf.stop();
    expect(A.store.map.size).toBe(0);
    expect(folder.files.size, 'ファイルは消さない').toBe(1);
    expect(A.sf.view().phase).toBe('none');
    await A.sf.syncNow(true);
    expect(folder.writes.length, 'やめた後は書かない').toBe(1);
  });

  it('同じ端末 id の別の端末が同じ名前で書いたら、無人の回では書かずに止まって言う', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await B.d.put('b1', 'B のメモ', 'b');
    await A.sf.pick();
    // A の DB を複製した別の端末が、A の名前で書いた
    const aName = folderFileName(await deviceId(A.d));
    folder.files.set(aName, { blob: await cloneBlobOf(A.d), mtime: ++folder.clock });
    const writes = folder.writes.length;
    await A.sf.syncNow(false);
    expect(A.sf.view().phase).toBe('stopped');
    expect(A.fails.join('\n')).toContain('同じ ID');
    expect(folder.writes.length, '書き合わない').toBe(writes);
    expect(A.d.confirms, '無人の回では確認を出さない').toEqual([]);
  });

  it('🔴 読み込みの見張り: 前に handle を読む途中で落ちていたら、読まずに捨て、以後この端末では handle を憶えない', async () => {
    const folder = new FakeFolder();
    const store = new MemStore();
    const marks = store.marks;
    const fails: string[] = [];
    const d = await spawnDevice('A');
    devices.push(d);
    await d.setEnabled(true);
    const make = () =>
      new SyncFolder({
        cid: () => d.cid,
        enabled: () => true,
        picker: async () => folder,
        store,
        device: async () => deviceId(d),
        build: (t) => buildSyncDiff(d.deps(), t),
        apply: async (file, nm, auto) => {
          const diff = await readDiffZip(file);
          return { outcome: await applySyncDiff(d.deps(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
        },
        say: () => undefined,
        fail: (t) => void fails.push(t),
        onChange: () => undefined,
        setTimer: () => 0,
      });
    const first = make();
    await first.pick();
    expect(store.map.get(d.cid)?.handle, '対照群: ふだんは handle を憶える').toBe(folder);
    // 前の起動が handle を読む途中で落ちた(印が残っている)
    marks.set(SYNC_FOLDER_LOADING_MARK, '1');
    const loadsBefore = store.loads;
    const second = make();
    await second.boot();
    expect(store.loads, '落ちた handle を読み直さない(読むとまた落ちる)').toBe(loadsBefore);
    expect(store.map.has(d.cid), '憶えていた handle を捨てる').toBe(false);
    expect(marks.get(SYNC_FOLDER_NO_PERSIST_MARK)).toBe('1');
    expect(marks.has(SYNC_FOLDER_LOADING_MARK), '印は片付ける').toBe(false);
    expect(fails.join('\n')).toContain('保存しないようにしました');
    expect(second.view().phase).toBe('none');
    // 選び直すと同期はできるが、handle は憶えない
    await second.pick();
    expect(second.view().phase).toBe('idle');
    expect(store.map.get(d.cid)?.handle, 'この端末では handle を書かない').toBeNull();
    const third = make();
    await third.boot();
    expect(third.view().phase, '開き直すと選び直す').toBe('none');
    expect(marks.has(SYNC_FOLDER_LOADING_MARK), 'ふつうに読めた回は印を残さない').toBe(false);
    // 戻す道(片道にしない)── 選び直して「保存するように戻す」と、次に開いたときもそのフォルダを使う
    await third.pick();
    expect(third.view().persist).toBe(false);
    await third.allowPersist();
    expect(third.view().persist).toBe(true);
    expect(store.map.get(d.cid)?.handle, '戻したら handle を保存する').toBe(folder);
    expect(marks.has(SYNC_FOLDER_NO_PERSIST_MARK)).toBe(false);
    const fourth = make();
    await fourth.boot();
    expect(['idle', 'running'], '保存した handle で回り始める').toContain(fourth.view().phase);
    // 別のタブがいま読んでいる途中の印(ついさっきの時刻)は、落ちた跡とみなさない
    marks.set(SYNC_FOLDER_LOADING_MARK, String(Date.now()));
    const fifth = make();
    await fifth.boot();
    expect(['idle', 'running'], '別のタブの読み込み中の印で、保存した handle を捨てない').toContain(fifth.view().phase);
    expect(marks.has(SYNC_FOLDER_NO_PERSIST_MARK)).toBe(false);
  });

  it('「相手の側で確認済み」で確認を省くのは同期フォルダの中だけ(同じファイルを手で選んで取り込むときは聞く)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    await B.sf.pick(); // B の側で A との対応を確認した
    const bName = folderFileName(await deviceId(B.d));
    const bFile = await (await folder.getFileHandle(bName)).getFile();
    expect((await readDiffZip(bFile)).manifest.pairs?.[await deviceId(A.d)], 'B のファイルは A との対応を言う').toBe(A.d.cid);
    // 手で運んだファイルとして取り込む ── 確認を出す
    const r = await importSyncDiff(A.d.deps(), bFile, bName);
    expect(r.ok).toBe(true);
    expect(A.d.confirms.length, '手で選んだファイルは、中身が何と言っても確認する').toBe(1);
  });

  it('両方で同じノートを直しても、競合のコピーは 1 つで止まる(回を重ねても増えない)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    await B.sf.pick();
    await A.sf.syncNow(false);
    await B.sf.syncNow(false);
    await A.d.put('n1', 'メモ', 'A で直した');
    await B.d.put('n1', 'メモ', 'B で直した');
    const copies = async (d: SyncDevice): Promise<number> => (await titles(d)).filter((t) => t.includes('同期の競合')).length;
    for (let i = 0; i < 3; i++) {
      await A.sf.syncNow(false);
      await B.sf.syncNow(false);
    }
    const a1 = await copies(A.d);
    const b1 = await copies(B.d);
    expect(a1 + b1, '競合は残す(消さない)').toBeGreaterThan(0);
    expect(a1, 'A の競合のコピーは 1 つまで').toBeLessThanOrEqual(1);
    expect(b1, 'B の競合のコピーは 1 つまで').toBeLessThanOrEqual(1);
    for (let i = 0; i < 4; i++) {
      await A.sf.syncNow(false);
      await B.sf.syncNow(false);
    }
    expect(await copies(A.d), '回を重ねても増えない').toBe(a1);
    expect(await copies(B.d), '回を重ねても増えない').toBe(b1);
  });

  /** 同じ端末(同じ worker)の別のワークスペースに、同期フォルダの係をもう 1 つ付ける。 */
  async function secondWorkspace(base: Rig, folder: FakeFolder, cid: string): Promise<Rig> {
    await base.d.request({ op: 'openContainer', cid, title: '二つ目のワークスペース' });
    const store = new MemStore();
    const says: string[] = [];
    const fails: string[] = [];
    const deps = () => base.d.deps({ cid, title: () => '二つ目のワークスペース' });
    const sf = new SyncFolder({
      cid: () => cid,
      enabled: () => base.d.enabled,
      picker: async () => folder,
      store,
      device: async () => deviceId(base.d),
      build: (t) => buildSyncDiff(deps(), t),
      apply: async (file, nm, auto) => {
        const diff = await readDiffZip(file);
        return { outcome: await applySyncDiff(deps(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
      },
      say: (t) => void says.push(t),
      fail: (t) => void fails.push(t),
      onChange: () => undefined,
      setTimer: () => 0,
    });
    return { d: base.d, sf, store, says, fails };
  }

  it('同じブラウザの別のワークスペースが同じフォルダを選んだら、書き合わずに止まって言う(言うのは 1 度)', async () => {
    const folder = new FakeFolder();
    const W1 = await rig('A', folder);
    await W1.d.put('n1', 'メモ', '本文');
    await W1.sf.pick();
    const writes = folder.writes.length;
    const W2 = await secondWorkspace(W1, folder, 'c-A-2');
    await W2.sf.pick();
    expect(W2.sf.view().phase).toBe('stopped');
    expect(W2.sf.view().message ?? '').toContain('別の同期フォルダ');
    expect(folder.writes.length, 'W1 のファイルを上書きしない').toBe(writes);
    const before = W1.d.failures.length + W2.fails.length;
    await W2.sf.syncNow(false);
    await W2.sf.syncNow(false);
    expect(W1.d.failures.length + W2.fails.length, '無人の回で同じ問題を積み続けない').toBe(before);
    expect(folder.writes.length).toBe(writes);
    await W1.sf.syncNow(false);
    expect(W1.fails, 'W1 はそのまま回る').toEqual([]);
  });

  it('確認に「やめる」と答えたら取り込んだことにしない(無人の回も確認待ちのまま。次に手で答えれば取り込む)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'A のメモ', 'a');
    await A.sf.pick();
    let answer = false;
    const Bno = new SyncFolder({
      cid: () => B.d.cid,
      enabled: () => true,
      picker: async () => folder,
      store: B.store,
      device: async () => deviceId(B.d),
      build: (t) => buildSyncDiff(B.d.deps(), t),
      apply: async (file, nm, auto) => {
        const diff = await readDiffZip(file);
        return { outcome: await applySyncDiff(B.d.deps({ confirmAction: async () => answer }), diff, nm, { auto, folder: true }), manifest: diff.manifest };
      },
      say: () => undefined,
      fail: () => undefined,
      onChange: () => undefined,
      setTimer: () => 0,
    });
    await Bno.pick();
    expect(await titles(B.d), 'やめたので入らない').toEqual([]);
    expect(Bno.view().pending, '確認待ちとして数える').toBe(1);
    await Bno.syncNow(false);
    expect(Bno.view().pending, '無人の回も確認待ちのまま(読んだことにしていない)').toBe(1);
    answer = true;
    await Bno.syncNow(true);
    expect(await titles(B.d)).toEqual(['A のメモ']);
    expect(Bno.view().pending).toBe(0);
  });

  it('同じ id の複製を手で確認すると、端末 id を作り直して新しい名前で書き、複製元のファイルは消さない', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await B.d.put('b1', 'B のメモ', 'b');
    await A.sf.pick();
    const oldId = await deviceId(A.d);
    folder.files.set(folderFileName(oldId), { blob: await cloneBlobOf(A.d), mtime: ++folder.clock });
    await A.sf.syncNow(true); // 手で = 作り直しの確認(test の確認は「はい」)
    const newId = await deviceId(A.d);
    expect(newId, '端末 id を作り直した').not.toBe(oldId);
    expect(folder.files.has(folderFileName(newId)), '新しい名前で書く').toBe(true);
    expect(folder.files.has(folderFileName(oldId)), '複製元のファイルは消さない').toBe(true);
    expect(A.sf.view().phase).toBe('idle');
    // 次の回でも消さない(前の名前は複製元の物 ── 片付けの対象にしない)
    await A.sf.syncNow(false);
    expect(folder.files.has(folderFileName(oldId)), '次の回で複製元のファイルを消した').toBe(true);
  });

  it('同期の記録を消したら、前の id で置いた自分のファイルを片付けて、新しい id で書く(別の係の回でも片付く)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    await B.sf.pick();
    const oldId = await deviceId(A.d);
    await A.d.request({ op: 'syncForget' });
    await A.sf.forgetRecords();
    const newId = await deviceId(A.d);
    expect(newId).not.toBe(oldId);
    expect(folder.files.has(folderFileName(oldId)), '前の id のファイルを片付ける').toBe(false);
    expect(folder.files.has(folderFileName(newId)), '新しい id で書く').toBe(true);
    // 記録を消したときに係が回っていなかった(オフ・別のワークスペース)── 次の回の最初に片付く
    const id2 = await deviceId(A.d);
    await A.d.request({ op: 'syncForget' });
    await A.sf.syncNow(false);
    const id3 = await deviceId(A.d);
    expect(id3).not.toBe(id2);
    expect(folder.files.has(folderFileName(id2)), '次の回で前の id のファイルを片付ける').toBe(false);
    expect(folder.files.has(folderFileName(id3))).toBe(true);
  });

  it('設定がオフなら「同期の記録を消す」でもフォルダに触らない', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    const files = [...folder.files.keys()];
    A.d.enabled = false;
    await A.sf.forgetRecords();
    expect([...folder.files.keys()]).toEqual(files);
  });

  it('ファイル名と中身の端末が違うファイルは取り込まない(名前で誰のファイルかを決めているため)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await B.d.put('b1', 'B のメモ', 'b');
    await A.sf.pick();
    const built = await buildSyncDiff(B.d.deps(), { kind: 'folder', others: [], wantedBy: [], want: [], ownFilePresent: false, lastKey: null });
    if (built.skipped) throw new Error('書けていない');
    folder.files.set(folderFileName('aaaaaaaaaaaaaaaa'), { blob: built.blob, mtime: ++folder.clock });
    await A.sf.syncNow(true);
    expect(await titles(A.d), '入れない').toEqual(['メモ']);
    expect(A.d.failures.join('\n') + A.fails.join('\n')).toContain('ファイル名と中身の端末が違う');
  });
});

/**
 * 🔴 **片方の端末だけで書き足し続けても、競合のコピーが増えない**(#2355、外部レビュー Q-063)。
 * ⚠ 直す前は、端末 2 台を開いたまま A だけが書き足して「A → B」の順に回すと、3 回目の書き足しから「(同期の競合 日付)」の
 *   コピーが増えた(B は A の版を受け取っただけなのに、A が「両方が変えた」と読んだ)。書いた字は失われなかった。
 * 対照: 本当に両方が書いた時は、今までどおり競合のコピーが残る。
 */
describe('#2355 片方だけが書き足す同期(Q-063)', () => {
  const round = async (A: Rig, B: Rig): Promise<void> => {
    await A.sf.syncNow(false);
    await B.sf.syncNow(false);
    expect(A.fails, 'A の回が失敗した').toEqual([]);
    expect(B.fails, 'B の回が失敗した').toEqual([]);
  };

  it.each([
    ['新しいノート', false],
    ['前からあるノート', true],
  ] as const)('🔴 %s: A だけが 5 回書き足しても、両方の端末にノートは 1 つ(コピーが増えない)', async (_label, preexisting) => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    if (preexisting) await A.d.put('n1', 'メモ', '前からの本文');
    await A.sf.pick();
    await B.sf.pick();
    if (preexisting) for (let i = 0; i < 2; i++) await round(A, B);
    let text = preexisting ? '前からの本文' : '';
    for (let i = 1; i <= 5; i++) {
      text += `${i} 回目の書き足し\n`;
      await A.d.put('n1', 'メモ', text);
      await round(A, B);
    }
    await round(A, B);
    expect(await titles(A.d), 'A に競合のコピーが増えた').toEqual(['メモ']);
    expect(await titles(B.d), 'B に競合のコピーが増えた').toEqual(['メモ']);
    expect(await bodyOf(B.d, 'n1'), '最後の書き足しまで B に届く').toBe(text);
    expect(await bodyOf(A.d, 'n1')).toBe(text);
  });

  it('🔴 対照: 両方が同じノートを書いた時は、今までどおり競合のコピーが残る(字は失われない)', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '初稿');
    await A.sf.pick();
    await B.sf.pick();
    for (let i = 0; i < 2; i++) await round(A, B);
    await A.d.put('n1', 'メモ', 'A の版');
    await B.d.put('n1', 'メモ', 'B の版');
    await round(A, B);
    await round(A, B);
    const a = await titles(A.d);
    const b = await titles(B.d);
    expect(a.filter((t) => t.includes('同期の競合')).length, 'A に競合のコピーが無い').toBe(1);
    expect(b).toEqual(a);
  });
});

/**
 * 🔴 **片方がフォルダへ移しただけでも、競合のコピーが増えない**(#2357、外部レビュー Q-063 の残り)。
 * ⚠ #2355 の後も、A が書き足し続ける間に B がノートをフォルダへ移しただけだと、相手の今の版は置き場所が違うので
 *   「受け取っただけ」と読まれず、字の欄で競合のコピーが増えた。
 * 見る物: 移動も本文も黙って失われない(両方の端末でフォルダの中・最後の書き足しまで)/ 対照: 両方が字を書いた時はコピーが残る。
 */
describe('#2357 片方が移し、もう片方が書き足す同期(Q-063 の残り)', () => {
  const round = async (A: Rig, B: Rig): Promise<void> => {
    await A.sf.syncNow(false);
    await B.sf.syncNow(false);
    expect(A.fails, 'A の回が失敗した').toEqual([]);
    expect(B.fails, 'B の回が失敗した').toEqual([]);
  };
  const parentOf = async (d: SyncDevice, lid: string): Promise<string | null> =>
    (await d.request({ op: 'listRelations', cid: d.cid })).find((r) => r.kind === 'structural' && r.to_lid === lid)?.from_lid ?? null;

  it('🔴 B がフォルダへ移し、A が書き足し続けても、コピーは増えず、移動も本文も両方の端末に残る', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('f1', 'フォルダ', '', { archetype: 'folder' });
    await A.d.put('n1', 'メモ', '前からの本文\n');
    await A.sf.pick();
    await B.sf.pick();
    for (let i = 0; i < 2; i++) await round(A, B);
    let text = '前からの本文\n';
    for (let i = 1; i <= 5; i++) {
      text += `${i} 回目の書き足し\n`;
      await A.d.put('n1', 'メモ', text);
      if (i === 1) await B.d.request({ op: 'setEntryParent', cid: B.d.cid, lid: 'n1', parentLid: 'f1', relationId: 'mv1' });
      await round(A, B);
    }
    await round(A, B);
    expect(await titles(A.d), 'A に競合のコピーが増えた').toEqual(['フォルダ', 'メモ']);
    expect(await titles(B.d), 'B に競合のコピーが増えた').toEqual(['フォルダ', 'メモ']);
    expect(await bodyOf(A.d, 'n1'), 'A の書き足しが失われた').toBe(text);
    expect(await bodyOf(B.d, 'n1'), 'B に最後の書き足しまで届いていない').toBe(text);
    expect(await parentOf(B.d, 'n1'), 'B の移動が失われた').toBe('f1');
    expect(await parentOf(A.d, 'n1'), 'A に移動が届いていない').toBe('f1');
  });

  it('🔴 対照: 片方が移しても、両方が字を書いた時は今までどおり競合のコピーが残る', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('f1', 'フォルダ', '', { archetype: 'folder' });
    await A.d.put('n1', 'メモ', '初稿');
    await A.sf.pick();
    await B.sf.pick();
    for (let i = 0; i < 2; i++) await round(A, B);
    await B.d.request({ op: 'setEntryParent', cid: B.d.cid, lid: 'n1', parentLid: 'f1', relationId: 'mv1' });
    await round(A, B);
    await A.d.put('n1', 'メモ', 'A の版');
    await B.d.put('n1', 'メモ', 'B の版');
    await round(A, B);
    await round(A, B);
    const a = await titles(A.d);
    expect(a.filter((t) => t.includes('同期の競合')).length, 'A に競合のコピーが無い').toBe(1);
    expect(await titles(B.d)).toEqual(a);
  });
});

/**
 * 🔴 **平文の同期ファイルが古い物に戻っても、その後に作ったノートをゴミ箱へ移さない**(#2359、外部レビュー Q-068)。
 * ⚠ 直す前は、連番を見比べるのは暗号化したファイルだけで、平文の相手のファイルがクラウドの「以前の版へ戻す」などで古い物に戻ると、
 *   その後に作ったノートを「相手で消えた」と読み、両方の端末でゴミ箱へ移した。
 * 見る物: 古いファイルは取り込まずに知らせる / 対照: 更新日時だけ変わった同じファイルは断らない / 相手が次に書けば、また取り込む。
 */
describe('#2359 平文の同期ファイルの差し戻し(Q-068)', () => {
  const round = async (A: Rig, B: Rig): Promise<void> => {
    await A.sf.syncNow(false);
    await B.sf.syncNow(false);
  };
  const said = (r: Rig): string => [...r.fails, ...r.says].join('\n');

  async function setupRolledBack(): Promise<{ folder: FakeFolder; A: Rig; B: Rig; nameA: string }> {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', '前からのメモ', '本文');
    await A.sf.pick();
    await B.sf.pick();
    for (let i = 0; i < 2; i++) await round(A, B);
    const nameA = folderFileName(await deviceId(A.d));
    const old = folder.files.get(nameA)!.blob;
    await A.d.put('n2', '後で作ったメモ', '新しい本文');
    for (let i = 0; i < 2; i++) await round(A, B);
    expect(await titles(B.d), '前提: B にも後で作ったノートが届いている').toEqual(['前からのメモ', '後で作ったメモ']);
    // クラウドの「以前の版へ戻す」と同じ形: A のファイルの中身を、後で作ったノートより前の物へ戻す
    folder.files.set(nameA, { blob: old, mtime: ++folder.clock });
    return { folder, A, B, nameA };
  }

  it('🔴 A のファイルが古い物に戻っても、後で作ったノートは両方の端末に残り、B は取り込まずに知らせる', async () => {
    const { A, B } = await setupRolledBack();
    await B.sf.syncNow(false);
    expect(await titles(B.d), 'B でゴミ箱へ移った').toEqual(['前からのメモ', '後で作ったメモ']);
    expect(said(B), '古いファイルを取り込まなかったことを知らせていない').toContain('取り込み済みのものより古いため取り込みませんでした');
    for (let i = 0; i < 2; i++) await round(A, B);
    expect(await titles(A.d), 'A でゴミ箱へ移った').toEqual(['前からのメモ', '後で作ったメモ']);
    expect(await titles(B.d)).toEqual(['前からのメモ', '後で作ったメモ']);
  });

  it('🔴 A が次に書けば(連番が進む)、B はまた取り込む', async () => {
    const { A, B } = await setupRolledBack();
    await B.sf.syncNow(false);
    await A.d.put('n3', 'さらに作ったメモ', '本文 3');
    await round(A, B);
    await round(A, B);
    expect(await titles(B.d)).toEqual(['さらに作ったメモ', '前からのメモ', '後で作ったメモ']);
  });

  it('⚠ 対照: 中身が同じで更新日時だけ変わったファイルは断らない', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.pick();
    await B.sf.pick();
    for (let i = 0; i < 2; i++) await round(A, B);
    const nameA = folderFileName(await deviceId(A.d));
    const same = folder.files.get(nameA)!.blob;
    folder.files.set(nameA, { blob: same, mtime: ++folder.clock });
    await B.sf.syncNow(true);
    expect(said(B)).not.toContain('取り込みませんでした');
    expect(await titles(B.d)).toEqual(['メモ']);
  });
});

/**
 * 🔴 **#2363(Q-071): 同期で消えたノートをゴミ箱から戻しても、次の同期でまた消えない**。
 *
 * ⚠ 直す前は、消した端末の削除の記録がほかの端末のファイルに残り、戻したノートが「相手が消した・こちらは変えていない」と
 *   読まれて、次の同期でまた両方のゴミ箱へ移った(戻した側が消した側でも受け取った側でも、3 台でも)。
 * 直し: 削除を受け取った端末は元の削除の名前を引き継ぎ、戻した端末は「取り消した削除の名前」を配る。受け手はその削除を判定に入れない。
 * ゴミ箱から戻す操作は、同じ lid・同じ題名と本文でノートを書き直して作る(戻した後の姿は消した時と同じ指紋 = 字を直していない)。
 */
describe('#2363 ゴミ箱から戻したノートが、次の同期でまた消えない(Q-071)', () => {
  const roundAll = async (rs: Rig[], times = 3): Promise<void> => {
    for (let i = 0; i < times; i++) for (const r of rs) await r.sf.syncNow(false);
  };
  async function setup(n: 2 | 3): Promise<{ folder: FakeFolder; rs: Rig[] }> {
    const folder = new FakeFolder();
    const rs: Rig[] = [];
    for (const name of ['A', 'B', 'C'].slice(0, n)) rs.push(await rig(name, folder));
    const A = rs[0] as Rig;
    await A.d.put('n1', '戻すメモ', '本文');
    await A.d.put('n2', '残るメモ', '本文 2');
    for (const r of rs) await r.sf.pick();
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `前提: ${r.d.name} に 2 件届いている`).toEqual(['戻すメモ', '残るメモ']);
    // A で消す → 全部の端末のゴミ箱へ
    await A.d.del('n1');
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `前提: ${r.d.name} でゴミ箱へ移った(消しただけなら今までどおり消える)`).toEqual(['残るメモ']);
    return { folder, rs };
  }
  const restore = (r: Rig): Promise<void> => r.d.put('n1', '戻すメモ', '本文');

  it('🔴 受け取った側(B)で戻すと、次の同期の後も両方に残る', async () => {
    const { rs } = await setup(2);
    await restore(rs[1] as Rig);
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `${r.d.name} でまた消えた`).toEqual(['戻すメモ', '残るメモ']);
  });

  it('🔴 消した側(A)で戻しても、次の同期の後も両方に残る', async () => {
    const { rs } = await setup(2);
    await restore(rs[0] as Rig);
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `${r.d.name} でまた消えた`).toEqual(['戻すメモ', '残るメモ']);
  });

  it('🔴 3 台: C で戻すと、A・B にも戻り、何回同期しても残る', async () => {
    const { rs } = await setup(3);
    await restore(rs[2] as Rig);
    await roundAll(rs, 4);
    for (const r of rs) expect(await titles(r.d), `${r.d.name} でまた消えた / 戻っていない`).toEqual(['戻すメモ', '残るメモ']);
  });

  it('🔴 削除を受け取った端末は、自分の名前でなく元の削除の名前(消した端末)で記録する', async () => {
    const { rs } = await setup(2);
    const [A, B] = rs as [Rig, Rig];
    const snapB = await B.d.request({ op: 'syncSnapshot', cid: B.d.cid, ensureDevice: true });
    const t = snapB.tombstones.find((x) => x.key === 'n1');
    expect(t?.device, 'B の削除の記録が A の名前でない').toBe(await deviceId(A.d));
  });

  it('🔴 戻した後にまた消すと、消える(取り消しは前の削除にだけ効く)', async () => {
    const { rs } = await setup(2);
    const [A, B] = rs as [Rig, Rig];
    await restore(B);
    await roundAll(rs);
    expect(await titles(A.d), '前提: 戻った').toEqual(['戻すメモ', '残るメモ']);
    await A.d.del('n1');
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `${r.d.name} で消えない`).toEqual(['残るメモ']);
  });

  it('🔴 戻した記録は同期のファイルで配られ、戻していない回のファイルには欄が無い(古い版と同じ形)', async () => {
    const { folder, rs } = await setup(2);
    const [, B] = rs as [Rig, Rig];
    const nameB = folderFileName(await deviceId(B.d));
    const before = await readDiffZip(folder.files.get(nameB)!.blob);
    expect(before.container.revivals, '戻していないのに欄がある').toBeUndefined();
    await restore(B);
    await B.sf.syncNow(false);
    const after = await readDiffZip(folder.files.get(nameB)!.blob);
    expect(after.container.revivals?.map((r) => r.key), '戻した記録が配られていない').toEqual(['n1']);
  });
});

/**
 * 🔴 **#2363 の後: 新しい版と古い版の端末が同じ同期フォルダを使ったとき**(Mi Su さんへ「直す時に確かめる」と伝えた分)。
 * 古い版は `oldVersionDeps` でまねる(戻した記録を書かない・読まない・憶えない、受け取った削除は自分の名前で記録)。
 * 見る物: ① 古い版が新しい版のファイルを読めるか(断り・失敗が出ないか)② 戻したノートが残るか ③ 字が戻せず失われないか
 *   (生きているか、ゴミ箱の最新の版に居る)④ 戻した後に字を直すと残るか。
 */
describe('#2363 古い版の端末と混ざったとき(まねた古い端末)', () => {
  const roundAll = async (rs: Rig[], times = 3): Promise<void> => {
    for (let i = 0; i < times; i++) for (const r of rs) await r.sf.syncNow(false);
  };
  const trashed = async (r: Rig): Promise<string[]> => (await r.d.request({ op: 'listTrash', cid: r.d.cid })).map((x) => x.title ?? '').sort();
  async function setup(oldIs: 'A' | 'B'): Promise<{ A: Rig; B: Rig; rs: Rig[] }> {
    const folder = new FakeFolder();
    const A = await rig('A', folder, { old: oldIs === 'A' });
    const B = await rig('B', folder, { old: oldIs === 'B' });
    await A.d.put('n1', '戻すメモ', '本文');
    await A.d.put('n2', '残るメモ', '本文 2');
    for (const r of [A, B]) await r.sf.pick();
    await roundAll([A, B]);
    await A.d.del('n1');
    await roundAll([A, B]);
    for (const r of [A, B]) expect(await titles(r.d), `前提: ${r.d.name} でゴミ箱へ移った`).toEqual(['残るメモ']);
    return { A, B, rs: [A, B] };
  }
  const restore = (r: Rig): Promise<void> => r.d.put('n1', '戻すメモ', '本文');
  const noFailures = (rs: Rig[]): void => {
    for (const r of rs) expect([...r.fails, ...r.d.failures], `${r.d.name} で失敗が出た`).toEqual([]);
  };
  /** 字が戻せず失われていない: どの端末でも、生きているかゴミ箱に居る。 */
  const notLost = async (rs: Rig[]): Promise<void> => {
    for (const r of rs) {
      const here = [...(await titles(r.d)), ...(await trashed(r))];
      expect(here, `${r.d.name} でノートが生きてもゴミ箱にも居ない`).toContain('戻すメモ');
    }
  };

  it('① 古い版(B)は、戻した記録の入った新しい版(A)のファイルを読める(断り・失敗なし)', async () => {
    const { A, B, rs } = await setup('B');
    await restore(A);
    await roundAll(rs);
    noFailures(rs);
    expect(B.fails).toEqual([]);
    await notLost(rs);
  });

  it('② 新しい版(A)で戻しても、古い版(B)が居ると、また両方のゴミ箱へ移る(直す前と同じ。字はゴミ箱に残る)', async () => {
    const { A, rs } = await setup('B');
    await restore(A);
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `${r.d.name}`).toEqual(['残るメモ']);
    await notLost(rs);
  });

  it('③ 古い版(B)で戻すと、また両方のゴミ箱へ移る(直す前と同じ。字はゴミ箱に残る)', async () => {
    const { B, rs } = await setup('B');
    await restore(B);
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `${r.d.name}`).toEqual(['残るメモ']);
    await notLost(rs);
  });

  /**
   * ⚠ 古い版(A)は戻ってきたノートを「こちらで消した」と読んで残さず、次の全件のファイルから外す。新しい版(B)は戻した記録で
   *   A の削除の記録を判定に入れないが、A の全件のファイルに無いこと(と、A が見た B の版)から「A が消した」と読んで、やはりゴミ箱へ移す。
   */
  it('④ 古い版(A)が消し、新しい版(B)で戻しても、やがて両方のゴミ箱へ移る(直す前と同じ。字はゴミ箱に残る)', async () => {
    const { rs } = await setup('A');
    await restore(rs[1] as Rig);
    await roundAll(rs, 4);
    for (const r of rs) expect(await titles(r.d), `${r.d.name}`).toEqual(['残るメモ']);
    noFailures(rs);
    await notLost(rs);
  });

  it('⑤ 当面の回り道: 戻した後に字を 1 か所直すと、古い版が居ても両方に残る', async () => {
    const { A, rs } = await setup('B');
    await A.d.put('n1', '戻すメモ', '本文(直した)');
    await roundAll(rs);
    for (const r of rs) expect(await titles(r.d), `${r.d.name}`).toEqual(['戻すメモ', '残るメモ']);
    noFailures(rs);
  });
});

/**
 * 🔴 **#2371(Q-072): フォルダの入れ子を逆にして同期しても、片方がいちばん上へ出ない**。
 * ⚠ 直す前は、受け取る側が 1 件ずつ 1 回だけ置き場所を変えていたので、外側だったフォルダを先に内側へ入れようとした時に
 *   「輪になる」と断り、いちばん上へ置いたままにしていた(ID の順しだいで起きる)。それが元の端末にも返った。
 */
describe('#2371 フォルダの入れ子を逆にして同期する(Q-072)', () => {
  const parentOf = async (d: SyncDevice, lid: string): Promise<string | null> => {
    const rels = await d.request({ op: 'listRelations', cid: d.cid });
    return rels.find((r) => r.kind === 'structural' && r.to_lid === lid)?.from_lid ?? null;
  };
  const roundAll = async (rs: Rig[], times = 2): Promise<void> => {
    for (let i = 0; i < times; i++) for (const r of rs) await r.sf.syncNow(false);
  };
  it.each([
    ['外側の ID が先', 'a-F', 'b-G'],
    ['外側の ID が後', 'b-F', 'a-G'],
  ])('🔴 F の中の G を出してから F を G の中へ入れる → 両方の端末で G の中に F(%s)', async (_l, F, G) => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    const B = await rig('B', folder);
    await A.d.put(F, 'フォルダF', '', { archetype: 'folder', parent: null });
    await A.d.put(G, 'フォルダG', '', { archetype: 'folder', parent: F });
    await A.d.put('n1', '中のメモ', '本文', { parent: G });
    for (const r of [A, B]) await r.sf.pick();
    await roundAll([A, B]);
    expect(await parentOf(B.d, G), '前提: B でも F の中に G').toBe(F);
    // A: G をいちばん上へ出し、同期の前に F を G の中へ
    await A.d.put(G, 'フォルダG', '', { archetype: 'folder', parent: null });
    await A.d.put(F, 'フォルダF', '', { archetype: 'folder', parent: G });
    await roundAll([A, B]);
    for (const r of [A, B]) {
      expect(await parentOf(r.d, F), `${r.d.name}: F が G の中に無い`).toBe(G);
      expect(await parentOf(r.d, G), `${r.d.name}: G がいちばん上に無い`).toBeNull();
      expect(await parentOf(r.d, 'n1'), `${r.d.name}: 中のメモが動いた`).toBe(G);
    }
    expect([...A.says, ...B.says].join('\n'), 'いちばん上へ置いたと知らせた').not.toContain('いちばん上へ置いた');
  });
});

/**
 * 🔴 **#2374(Q-061): 受け取ったノートを「取り込みを取り消す」と、元の端末のノートまでゴミ箱へ移る**。
 * ⚠ 直す前は、間に元の端末の同期がはさまると、取り消した端末の全件のファイルに無いことを「消した」と読んで、元の端末からも消えた。
 * 直し: 取り消した端末は「取り消した版」を配り、読んだ端末は前回の記録からその行を外す。取り消した端末は同じ版を受け取らない。
 * 見る物: 元の端末に残る / 取り消した端末に戻らない(Q-062 の形)/ 字を直した版は届く / 3 台 / 古い版と混ざっても字は失われない。
 */
describe('#2374 取り込みを取り消しても、元の端末のノートは消えない(Q-061)', () => {
  const trashed = async (r: Rig): Promise<string[]> => (await r.d.request({ op: 'listTrash', cid: r.d.cid })).map((x) => x.title ?? '').sort();
  let lastFolder: FakeFolder | null = null;
  async function paired(names: string[], old: Record<string, boolean> = {}): Promise<Rig[]> {
    const folder = new FakeFolder();
    lastFolder = folder;
    const rs: Rig[] = [];
    for (const n of names) rs.push(await rig(n, folder, { old: old[n] === true }));
    await (rs[0] as Rig).d.put('n0', '前からのメモ', '本文 0');
    for (const r of rs) await r.sf.pick();
    for (let i = 0; i < 2; i++) for (const r of rs) await r.sf.syncNow(false);
    return rs;
  }
  /** A が書いた n1 を、B(と C)が手で受け取り、A の同期を 1 回はさんでから B で取り消す。 */
  async function undoAfterPeerSync(rs: Rig[]): Promise<void> {
    const [A, B] = rs as [Rig, Rig];
    await A.d.put('n1', '送ったメモ', '本文 1');
    await A.sf.syncNow(false);
    for (const r of rs.slice(1)) await r.sf.syncNow(true);
    expect(await titles(B.d), '前提: B が受け取った').toContain('送ったメモ');
    await A.sf.syncNow(false);
    expect(B.d.undo, '前提: 取り消しが登録された').not.toBeNull();
    await B.d.undo!.run();
    expect(await titles(B.d), '前提: B から消えた').not.toContain('送ったメモ');
  }
  const rounds = async (rs: Rig[], n = 3): Promise<void> => {
    for (let i = 0; i < n; i++) for (const r of [...rs].reverse()) await r.sf.syncNow(false);
  };
  const notLost = async (rs: Rig[]): Promise<void> => {
    for (const r of rs) {
      const here = [...(await titles(r.d)), ...(await trashed(r))];
      expect(here, `${r.d.name} で送ったメモが生きてもゴミ箱にも居ない`).toContain('送ったメモ');
    }
  };

  it('🔴 2 台: A のノートは残り、B には戻らない(A が別のノートを書いた後も)', async () => {
    const rs = await paired(['A', 'B']);
    const [A, B] = rs as [Rig, Rig];
    await undoAfterPeerSync(rs);
    await rounds(rs);
    expect(await titles(A.d), 'A のノートまで消えた').toContain('送ったメモ');
    expect(await titles(B.d), '取り消したノートが B に戻った').not.toContain('送ったメモ');
    await A.d.put('n2', '別のメモ', '本文 2');
    await rounds(rs);
    expect(await titles(B.d), '前提: 別のメモは届いた').toContain('別のメモ');
    expect(await titles(B.d), 'A が別のノートを書いた後に戻った(Q-062 の形)').not.toContain('送ったメモ');
    expect(await titles(A.d)).toContain('送ったメモ');
    await notLost(rs);
  });

  it('🔴 A が字を直した新しい版は、B に届く', async () => {
    const rs = await paired(['A', 'B']);
    const [A, B] = rs as [Rig, Rig];
    await undoAfterPeerSync(rs);
    await rounds(rs);
    await A.d.put('n1', '送ったメモ', '本文 1(直した)');
    await rounds(rs);
    expect(await titles(B.d), '直した版が届かない').toContain('送ったメモ');
    expect(await bodyOf(B.d, 'n1')).toBe('本文 1(直した)');
  });

  it('🔴 3 台: B で取り消しても、A・C には残り、B には戻らない', async () => {
    const rs = await paired(['A', 'B', 'C']);
    const [A, B, C] = rs as [Rig, Rig, Rig];
    await undoAfterPeerSync(rs);
    await rounds(rs, 4);
    expect(await titles(A.d), 'A').toContain('送ったメモ');
    expect(await titles(C.d), 'C').toContain('送ったメモ');
    expect(await titles(B.d), 'B に戻った').not.toContain('送ったメモ');
    await notLost(rs);
  });

  it('🔴 取り消した版は同期のファイルで配られ、取り消していない回のファイルには欄が無い', async () => {
    const rs = await paired(['A', 'B']);
    const [, B] = rs as [Rig, Rig];
    const nameB = folderFileName(await deviceId(B.d));
    const f = lastFolder as FakeFolder;
    expect((await readDiffZip(f.files.get(nameB)!.blob)).container.undone, '取り消していないのに欄がある').toBeUndefined();
    await undoAfterPeerSync(rs);
    await B.sf.syncNow(false);
    expect((await readDiffZip(f.files.get(nameB)!.blob)).container.undone?.map((u) => u.key)).toEqual(['n1']);
  });

  it('古い版(A)が送り元: 今までどおり A のノートもゴミ箱へ移るが、字はゴミ箱に残る', async () => {
    const rs = await paired(['A', 'B'], { A: true });
    await undoAfterPeerSync(rs);
    await rounds(rs);
    expect(await titles((rs[0] as Rig).d), 'A(古い版)の動きが変わった').not.toContain('送ったメモ');
    await notLost(rs);
  });

  it('古い版(B)が取り消す: 今までどおり A のノートもゴミ箱へ移るが、字はゴミ箱に残る', async () => {
    const rs = await paired(['A', 'B'], { B: true });
    await undoAfterPeerSync(rs);
    await rounds(rs);
    expect(await titles((rs[0] as Rig).d), '古い版の B なのに A に残った(動きが変わった)').not.toContain('送ったメモ');
    await notLost(rs);
  });
});

/**
 * 🔴 **#2376(Q-070): 3 台以上で、1 台だけが直してから消したノートが、次の同期で戻ってこない**。
 * ⚠ 直す前は、消した端末(B)の記録が直す前の版のままだったので、A のファイルに直した版の本文が入っている間に消すと、
 *   「こちらで消したが相手で編集」と読んで、消したノートを全部の端末に戻していた(2 台では起きない)。
 */
describe('#2376 直してから消したノートが戻らない(Q-070)', () => {
  async function three(): Promise<Rig[]> {
    const folder = new FakeFolder();
    const rs: Rig[] = [];
    for (const n of ['A', 'B', 'C']) rs.push(await rig(n, folder));
    await (rs[0] as Rig).d.put('n1', '消すメモ', '本文');
    await (rs[0] as Rig).d.put('n2', '残るメモ', '本文 2');
    for (const r of rs) await r.sf.pick();
    for (let i = 0; i < 2; i++) for (const r of rs) await r.sf.syncNow(false);
    for (const r of rs) expect(await titles(r.d), `前提: ${r.d.name}`).toEqual(['残るメモ', '消すメモ']);
    return rs;
  }
  it.each([
    ['字を直してから消す', (B: Rig) => B.d.put('n1', '消すメモ', '本文(直した)')],
    ['題名を変えてから消す', (B: Rig) => B.d.put('n1', '消すメモ(改)', '本文')],
  ])('🔴 %s → 消えたまま、ほかの端末でもゴミ箱へ移る(C は閉じたまま)', async (_l, edit) => {
    const [A, B] = (await three()) as [Rig, Rig, Rig];
    await edit(B);
    await B.sf.syncNow(false);
    await A.sf.syncNow(false);
    await B.d.del('n1');
    for (let i = 0; i < 3; i++) for (const r of [B, A]) await r.sf.syncNow(false);
    expect(await titles(B.d), 'B に戻った').toEqual(['残るメモ']);
    expect(await titles(A.d), 'A に残った').toEqual(['残るメモ']);
  });
  it('対照: A も後で直していれば、今までどおり戻る(こちらで消したが相手で編集)', async () => {
    const [A, B] = (await three()) as [Rig, Rig, Rig];
    await B.d.put('n1', '消すメモ', '本文(直した)');
    await B.sf.syncNow(false);
    await A.sf.syncNow(false);
    await A.d.put('n1', '消すメモ', '本文(A も直した)');
    await B.d.del('n1');
    for (let i = 0; i < 3; i++) for (const r of [A, B]) await r.sf.syncNow(false);
    expect(await titles(B.d), 'A の編集が残らない').toContain('消すメモ');
  });
});


/** 共有のフォルダを 1 台から見た姿。`stale` に入れたファイルは、入れた時の中身を見せる(クラウドの遅れ・読む順をまねる)。 */
class FolderView implements SyncFolderDirLike {
  stale = new Map<string, Blob>();
  constructor(readonly base: FakeFolder) {}
  get name(): string {
    return this.base.name;
  }
  values(): AsyncIterable<{ kind: string; name: string }> {
    return this.base.values();
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    const h = await this.base.getFileHandle(name, options);
    const st = this.stale.get(name);
    return st === undefined ? h : { ...h, getFile: async (): Promise<File> => new File([st], name, { lastModified: 1 }) };
  }
  hold(name: string): void {
    const f = this.base.files.get(name);
    if (f !== undefined) this.stale.set(name, f.blob);
  }
  async getDirectoryHandle(): Promise<never> {
    throw new Error('使わない');
  }
  async removeEntry(name: string): Promise<void> {
    await this.base.removeEntry(name);
  }
  async queryPermission(): Promise<string> {
    return this.base.queryPermission();
  }
  async requestPermission(): Promise<string> {
    return this.base.requestPermission();
  }
}

/**
 * 🔴 **版の印(#2378 / 外部レビュー Q-064・Q-067)**。見る物: 相手が前の字へ戻した版が黙って消えない(どの端末にも、元か
 * 競合のコピーとして残る)/ 3 台で書き継いだだけならコピーができない(読む順を変えても)/ ふだんの書き足し・往復でコピーが
 * 増えない / 本当に両方が書いた時はコピーが残る(対照)/ 古い版の端末と混ざっても、字が失われず、断り・失敗が出ない。
 */
describe('#2378 版の印(前の字へ戻す・3 台で書き継ぐ)', () => {
  const copies = async (d: SyncDevice): Promise<string[]> => (await titles(d)).filter((t) => t.includes('同期の競合'));
  const bodies = async (d: SyncDevice): Promise<string[]> => {
    const metas = await d.request({ op: 'listEntryMetas', cid: d.cid });
    const got = await d.request({ op: 'getBodies', cid: d.cid, lids: metas.map((m) => m.lid) });
    return got.map((x) => x.body).sort();
  };
  const round = async (rs: Rig[], times = 2): Promise<void> => {
    for (let i = 0; i < times; i++) for (const r of rs) await r.sf.syncNow(false);
  };
  async function setup(names: string[], old: string[] = []): Promise<{ folder: FakeFolder; views: FolderView[]; rs: Rig[] }> {
    const folder = new FakeFolder();
    const views: FolderView[] = [];
    const rs: Rig[] = [];
    for (const n of names) {
      const v = new FolderView(folder);
      views.push(v);
      rs.push(await rig(n, v, { old: old.includes(n) }));
    }
    await (rs[0] as Rig).d.put('n1', 'メモ', '1 回目');
    for (const r of rs) await r.sf.pick();
    await round(rs);
    return { folder, views, rs };
  }
  const nameOf = async (r: Rig): Promise<string> => folderFileName(await deviceId(r.d));

  for (const first of ['B', 'A'] as const) {
    it(`Q-064(2 台): B が前の字へ戻し、A が続きを書く(${first} が先に同期)→ 戻した字も続きも、両方の端末に残る`, async () => {
      const { rs } = await setup(['A', 'B']);
      const [A, B] = rs as [Rig, Rig];
      await A.d.put('n1', 'メモ', '2 回目');
      await round([A, B], 1);
      expect(await bodyOf(B.d, 'n1'), '前提: B が 2 回目を受け取った').toBe('2 回目');
      await B.d.put('n1', 'メモ', '1 回目');
      await A.d.put('n1', 'メモ', '3 回目');
      await round(first === 'B' ? [B, A] : [A, B], 3);
      for (const r of [A, B]) {
        const b = await bodies(r.d);
        expect(b, `${r.d.name}: B が戻した字が消えた`).toContain('1 回目');
        expect(b, `${r.d.name}: A の続きが消えた`).toContain('3 回目');
        expect(await copies(r.d), `${r.d.name}: コピーは 1 つ`).toHaveLength(1);
        expect(r.fails, `${r.d.name}: 失敗が出た`).toEqual([]);
      }
    });
  }

  it('Q-064 の対照: B が受け取った字へ戻しただけ(差し引き何も変えていない)なら、A の続きだけが残る', async () => {
    const { rs } = await setup(['A', 'B']);
    const [A, B] = rs as [Rig, Rig];
    await A.d.put('n1', 'メモ', '2 回目');
    await round([A, B], 1);
    await B.d.put('n1', 'メモ', 'B が書きかけ');
    await B.d.put('n1', 'メモ', '2 回目');
    await A.d.put('n1', 'メモ', '3 回目');
    await round([B, A], 3);
    for (const r of [A, B]) {
      expect(await bodyOf(r.d, 'n1'), r.d.name).toBe('3 回目');
      expect(await copies(r.d), `${r.d.name}: コピーができた`).toEqual([]);
    }
  });

  it('Q-067(3 台): B が書き、A が受け取って続きを書く → C にコピーができず、3 台とも続きの字', async () => {
    const { rs } = await setup(['A', 'B', 'C']);
    const [A, B, C] = rs as [Rig, Rig, Rig];
    await B.d.put('n1', 'メモ', '2 回目');
    await B.sf.syncNow(false);
    await A.sf.syncNow(false);
    await A.d.put('n1', 'メモ', '3 回目');
    await A.sf.syncNow(false);
    await C.sf.syncNow(false);
    expect(await copies(C.d), 'C にコピーができた').toEqual([]);
    expect(await bodyOf(C.d, 'n1'), 'C の元のノートが 3 回目でない').toBe('3 回目');
    await round(rs, 3);
    for (const r of rs) {
      expect(await bodyOf(r.d, 'n1'), r.d.name).toBe('3 回目');
      expect(await copies(r.d), `${r.d.name}: コピーができた`).toEqual([]);
    }
  });

  for (const order of ['B のファイルが先', 'A のファイルが先'] as const) {
    it(`Q-067(3 台、C が読む順を決める: ${order})→ C にコピーができない`, async () => {
      const { views, rs } = await setup(['A', 'B', 'C']);
      const [A, B, C] = rs as [Rig, Rig, Rig];
      const cView = views[2] as FolderView;
      const bName = await nameOf(B);
      const aName = await nameOf(A);
      if (order === 'A のファイルが先') cView.hold(bName);
      await B.d.put('n1', 'メモ', '2 回目');
      await B.sf.syncNow(false);
      if (order === 'B のファイルが先') {
        cView.hold(aName);
        await C.sf.syncNow(false);
        expect(await bodyOf(C.d, 'n1'), '前提: C が B の 2 回目を先に受け取った').toBe('2 回目');
        cView.stale.clear();
      }
      await A.sf.syncNow(false);
      await A.d.put('n1', 'メモ', '3 回目');
      await A.sf.syncNow(false);
      await C.sf.syncNow(false);
      if (order === 'A のファイルが先') {
        expect(await bodyOf(C.d, 'n1'), '前提: C が A の 3 回目を先に受け取った').toBe('3 回目');
        cView.stale.clear();
        await C.sf.syncNow(false);
      }
      expect(await copies(C.d), 'C にコピーができた').toEqual([]);
      expect(await bodyOf(C.d, 'n1')).toBe('3 回目');
      await round(rs, 3);
      for (const r of rs) {
        expect(await bodyOf(r.d, 'n1'), r.d.name).toBe('3 回目');
        expect(await copies(r.d), `${r.d.name}: コピーができた`).toEqual([]);
      }
    });
  }

  it('Q-067(3 台、C は B の字を先に受け取り、A には C の古いファイルしか見えていない)→ C は A の続きを受け取り、コピーができない', async () => {
    const { views, rs } = await setup(['A', 'B', 'C']);
    const [A, B, C] = rs as [Rig, Rig, Rig];
    const aView = views[0] as FolderView;
    const cView = views[2] as FolderView;
    // A には、C が 2 回目を受け取る前の C のファイルを見せる(A の記録では C はまだ 1 回目)
    aView.hold(await nameOf(C));
    await B.d.put('n1', 'メモ', '2 回目');
    await B.sf.syncNow(false);
    cView.hold(await nameOf(A));
    await C.sf.syncNow(false);
    expect(await bodyOf(C.d, 'n1'), '前提: C が B の 2 回目を受け取った').toBe('2 回目');
    cView.stale.clear();
    await A.sf.syncNow(false);
    await A.d.put('n1', 'メモ', '3 回目');
    await A.sf.syncNow(false);
    await C.sf.syncNow(false);
    expect(await copies(C.d), 'C にコピーができた').toEqual([]);
    expect(await bodyOf(C.d, 'n1'), 'C が A の続きを受け取っていない').toBe('3 回目');
    aView.stale.clear();
    await round(rs, 3);
    for (const r of rs) {
      expect(await bodyOf(r.d, 'n1'), r.d.name).toBe('3 回目');
      expect(await copies(r.d), `${r.d.name}: コピーができた`).toEqual([]);
    }
  });

  const orders: Array<[number, number, number]> = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  for (const o of orders) {
    const label = o.map((i) => 'ABC'[i]).join('→');
    it(`形3(3 台): B が前の字へ戻し、A が続きを書く(同期の順 ${label})→ 戻した字も続きも、3 台とも残る`, async () => {
      const { rs } = await setup(['A', 'B', 'C']);
      const [A, B] = rs as [Rig, Rig, Rig];
      await A.d.put('n1', 'メモ', '2 回目');
      await round(rs, 2);
      for (const r of rs) expect(await bodyOf(r.d, 'n1'), `前提: ${r.d.name} が 2 回目`).toBe('2 回目');
      await B.d.put('n1', 'メモ', '1 回目');
      await A.d.put('n1', 'メモ', '3 回目');
      for (const i of o) await (rs[i] as Rig).sf.syncNow(false);
      await round(rs, 3);
      for (const r of rs) {
        const b = await bodies(r.d);
        expect(b, `${r.d.name}: B が戻した字が消えた`).toContain('1 回目');
        expect(b, `${r.d.name}: A の続きが消えた`).toContain('3 回目');
        expect(r.fails, `${r.d.name}: 失敗が出た`).toEqual([]);
      }
    });
    it(`形4(3 台、A には B の古いファイルが見えている。同期の順 ${label})→ 戻した字も続きも、3 台とも残る`, async () => {
      const { views, rs } = await setup(['A', 'B', 'C']);
      const [A, B] = rs as [Rig, Rig, Rig];
      await A.d.put('n1', 'メモ', '2 回目');
      await round(rs, 2);
      const bName = await nameOf(B);
      (views[0] as FolderView).hold(bName);
      await B.d.put('n1', 'メモ', '1 回目');
      await B.sf.syncNow(false);
      await A.d.put('n1', 'メモ', '3 回目');
      for (const i of o) await (rs[i] as Rig).sf.syncNow(false);
      (views[0] as FolderView).stale.clear();
      await round(rs, 3);
      for (const r of rs) {
        const b = await bodies(r.d);
        expect(b, `${r.d.name}: B が戻した字が消えた`).toContain('1 回目');
        expect(b, `${r.d.name}: A の続きが消えた`).toContain('3 回目');
      }
    });
  }

  it('ふだんの書き足し(2 台・3 台で順に書いて同期を 6 回)では、コピーが増えない', async () => {
    const { rs } = await setup(['A', 'B', 'C']);
    for (let i = 0; i < 6; i++) {
      const r = rs[i % 3] as Rig;
      await r.d.put('n1', 'メモ', `書き足し ${i}`);
      await r.sf.syncNow(false);
      await round(rs, 1);
    }
    await round(rs, 2);
    for (const r of rs) {
      expect(await bodyOf(r.d, 'n1'), r.d.name).toBe('書き足し 5');
      expect(await copies(r.d), `${r.d.name}: コピーができた`).toEqual([]);
    }
  });

  it('対照: 本当に両方が書いた(同期の前に A と B が別々に書いた)時は、コピーが残り、両方の字がある', async () => {
    const { rs } = await setup(['A', 'B', 'C']);
    const [A, B] = rs as [Rig, Rig, Rig];
    await A.d.put('n1', 'メモ', 'A の字');
    await B.d.put('n1', 'メモ', 'B の字');
    await round(rs, 3);
    for (const r of rs) {
      const b = await bodies(r.d);
      expect(b, r.d.name).toContain('A の字');
      expect(b, r.d.name).toContain('B の字');
      expect((await copies(r.d)).length, `${r.d.name}: コピーが無い`).toBeGreaterThan(0);
    }
  });

  it('ファイルに印が載る(読み飛ばせる欄 `v`)/ 古い版の端末のファイルには載らない', async () => {
    const { folder, rs } = await setup(['A', 'B'], ['B']);
    const [A, B] = rs as [Rig, Rig];
    const a = await readDiffZip((folder.files.get(await nameOf(A)) as { blob: Blob }).blob);
    expect(a.container.fingerprints.find((f) => f.key === 'n1')?.v, 'A の指紋に印が無い').toMatch(/\.\d+$/);
    const b = await readDiffZip((folder.files.get(await nameOf(B)) as { blob: Blob }).blob);
    expect(b.container.fingerprints.find((f) => f.key === 'n1')?.v, '古い版の B に印がある').toBeUndefined();
    expect(await bodyOf(B.d, 'n1'), '古い版の B が新しい版のファイルを読めた').toBe('1 回目');
  });

  for (const oldIs of ['A', 'B', 'C'] as const) {
    it(`古い版の端末(${oldIs})と混ざっても、書き継ぎ・戻し・両方の書き込みで字が失われず、失敗が出ない`, async () => {
      const { rs } = await setup(['A', 'B', 'C'], [oldIs]);
      const [A, B] = rs as [Rig, Rig, Rig];
      // 書き継ぎ
      await B.d.put('n1', 'メモ', '2 回目');
      await round(rs, 2);
      await A.d.put('n1', 'メモ', '3 回目');
      await round(rs, 3);
      for (const r of rs) expect(await bodies(r.d), `${r.d.name}: 書き継いだ字`).toContain('3 回目');
      // 両方の書き込み
      await A.d.put('n1', 'メモ', 'A の字');
      await B.d.put('n1', 'メモ', 'B の字');
      await round(rs, 3);
      for (const r of rs) {
        const b = await bodies(r.d);
        expect(b, r.d.name).toContain('A の字');
        expect(b, r.d.name).toContain('B の字');
        expect(r.fails, `${r.d.name}: 失敗が出た`).toEqual([]);
        expect((await titles(r.d)).filter((t) => t === 'メモ'), `${r.d.name}: 元のノートが無い`).toHaveLength(1);
      }
    });
  }

  it('印の要約: 何も変えない回は書き直さない(印を書き始めた最初の 1 回の後)', async () => {
    const { folder, rs } = await setup(['A', 'B']);
    await round(rs, 2);
    const before = folder.writes.length;
    await round(rs, 3);
    expect(folder.writes.length - before, '何も変えないのに書き直した').toBe(0);
  });
});

/**
 * 🔴 **初めての端末を迎える確認に、何が入るかと、消したノートが戻りうることを書く**(#2383 / 外部レビュー Q-066)。
 * 見る物: 新しい端末 C の確認に件数と「戻ることがあります」が出る / 相手の側(B)の自動の取り込みは確認なしのまま、結果に
 * 「初めてつないだ端末です」と「戻ることがあります」が出る / 対照: 2 回目からは確認も知らせも出ない。
 */
describe('#2383 初めての端末の確認(Q-066)', () => {
  it('🔴 後から来た端末 C の確認に件数と「消したノートが戻ることがあります」が出て、A の自動の取り込みの結果にも出る', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    await A.d.put('n1', 'A のメモ', '本文');
    await A.sf.pick();
    const C = await rig('C', folder);
    await C.d.put('old', 'C の古いメモ', '古い本文');
    await C.sf.pick();
    const asks = C.d.confirms.filter((m) => m.includes('同じ物として取り込みますか'));
    expect(asks.length, '前提: C で初めての相手の確認が出ない').toBe(1);
    expect(asks[0], '確認に件数が無い').toContain('取り込むと: 新しく入るノート 1 件');
    expect(asks[0], '戻りうることが書かれていない').toContain('この端末で消したノートでも、相手が持っていれば戻ることがあります');
    expect(await titles(C.d), '前提: C に A のメモが入っていない').toContain('A のメモ');
    // A は自動の取り込み(確認なし。C で確認済み)
    const before = A.d.confirms.length;
    const reports0 = A.d.reports.length;
    await A.sf.syncNow(false);
    expect(await titles(A.d), '前提: A に C のノートが入っていない').toContain('C の古いメモ');
    expect(A.d.confirms.length, 'A で確認が出た(確認は片方で 1 度の決まり)').toBe(before);
    const said = A.d.reports.slice(reports0).flat().join('\n');
    expect(said, 'A の結果に初めての端末だと書かれていない').toContain('初めてつないだ端末です');
    expect(said).toContain('この端末で消したノートでも、相手が持っていれば戻ることがあります');
    // 対照: 2 回目からは出ない
    await C.d.put('old2', 'C の次のメモ', '本文');
    await C.sf.syncNow(true);
    const reports1 = A.d.reports.length;
    await A.sf.syncNow(false);
    expect(await titles(A.d), '前提: 2 回目が届いていない').toContain('C の次のメモ');
    expect(A.d.reports.slice(reports1).flat().join('\n'), '2 回目にも初めてと書いた').not.toContain('初めてつないだ端末です');
  });

  it('対照: 何も入らない相手には「変わるノートはありません」と書き、戻りうる一文は出さない', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    await A.sf.pick();
    const C = await rig('C', folder);
    await C.sf.pick();
    const asks = C.d.confirms.filter((m) => m.includes('同じ物として取り込みますか'));
    expect(asks.length, '前提: 確認が出ない').toBe(1);
    expect(asks[0]).toContain('取り込んでも、変わるノートはありません。');
    expect(asks[0]).not.toContain('戻ることがあります');
  });
});

/**
 * 🔴 **初めての端末を迎える確認に、ゴミ箱へ移るノートの題名を書く**(#2395 / 外部レビュー Q-082)と、確認の字の順番(Q-066 の続き)。
 * 同期フォルダの道では、この確認の次に「取り込みますか?」は出ない(確認の要る相手でなければ)── 直す前は「ゴミ箱へ移すノート 1 件」と
 * 件数だけで、どのノートが消えるか分からないまま進んだ(部品で確認)。
 */
describe('#2395 初めての端末の確認にゴミ箱へ移るノートの題名(Q-082)', () => {
  it('🔴 ゴミ箱へ移るノートの題名が、同意の行のすぐ下に出る / 題名が違う時の注意は先頭', async () => {
    const folder = new FakeFolder();
    const A = await rig('A', folder);
    await A.d.put('c1', '共通1', '本文1');
    await A.d.put('c2', '共通2', '本文2');
    await A.sf.pick();
    const C = await rig('C', folder);
    await C.sf.pick();
    for (let i = 0; i < 2; i++) for (const r of [A, C]) await r.sf.syncNow(false);
    await A.d.del('c1');
    await A.sf.syncNow(true);
    // B は同じ 2 件を持っていて、後から同じ同期フォルダへ来る
    const B = await rig('B', folder);
    await B.d.put('c1', '共通1', '本文1');
    await B.d.put('c2', '共通2', '本文2');
    await B.sf.pick();
    const asks = B.d.confirms.filter((m) => m.includes('同じ物として取り込みますか'));
    expect(asks.length, '前提: 初めての相手の確認が出ない').toBeGreaterThan(0);
    const withTrash = asks.find((m) => m.includes('ゴミ箱へ移す'));
    expect(withTrash, '前提: ゴミ箱へ移すノートがある確認が無い').toBeDefined();
    expect(withTrash!, 'ゴミ箱へ移るノートの題名が無い').toContain('ゴミ箱へ移すノート 1 件: 「共通1」(ゴミ箱から戻せます)');
    const lines = withTrash!.split('\n');
    // 順番: (題名の注意) → 同意 → ゴミ箱 → 件数と戻りうること → 手順 → 端末と日時
    const iAsk = lines.findIndex((l) => l.includes('同じ物として取り込みますか'));
    const iTrash = lines.findIndex((l) => l.startsWith('ゴミ箱へ移すノート'));
    expect(iTrash, 'ゴミ箱の行が同意のすぐ下に無い').toBe(iAsk + 1);
    expect(lines[0], '題名が違う時の注意が先頭に無い').toBe('題名が違います。別のワークスペースのつもりなら、いったんやめてください。');
    expect(lines.at(-1)!.startsWith('('), '端末と日時が最後に無い').toBe(true);
  });
});
