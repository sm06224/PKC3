/** @vitest-environment node */
/**
 * 🔴 **AI ピアの同期参加(#2119 セクション C)を、実物の worker の端末と、外部スクリプト視点で作った差分ファイルで通す**。
 *
 * 外部の AI(CLI・エージェント)は `docs/ai-sync-peer.md` の手順どおりに、
 *   ① 同期フォルダの人の端末のファイル(`pkc3-<人>.pkc3-diff.zip`)を読み、
 *   ② 変えるノートの「読んだときの指紋」を `peerBase` に写し、
 *   ③ 自分専用の `pkc3-<AI>.pkc3-diff.zip`(`peerKind: "ai"`・`scope: "selective"`)を**zip と JSON だけで**置く。
 * 見る物: 自動の回は反映せず確認待ちの知らせ(件数つき)を出す / 手で同期すると変更サマリを確認してから反映する /
 * 人も直していたノートは競合として両方残す / 「取り込みを取り消す」で元に戻る / やめたら 1 バイトも書かない。
 * 空振り防止: 「届いた・届かない」は人の端末の DB(`listEntryMetas` / `getBodies`)で見る。対照群として、人の端末(`peerKind` 無し)の
 * 自動の回は確認なしで反映されることも見る。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { applySyncDiff, buildSyncDiff } from '../../src/adapter/ui/actions/sync-diff';
import { readDiffZip } from '../../src/features/sync/diff-file';
import { SyncFolder, type SyncFolderDirLike, type SyncFolderSaved, type SyncFolderStore } from '../../src/adapter/platform/sync-folder';
import { folderFileName } from '../../src/features/sync/sync-folder';
import { ZipWriter } from '../../src/features/export/zip-writer';
import { readZipDirectory, readZipText } from '../../src/features/import/zip-reader';
import { SyncPeerStore } from '../../src/adapter/ui/render/sync-peers-store';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

class FakeFolder implements SyncFolderDirLike {
  readonly name = '選択同期の共有フォルダ';
  files = new Map<string, { blob: Blob; mtime: number }>();
  clock = 1000;
  async *values(): AsyncIterable<{ kind: string; name: string }> {
    for (const name of [...this.files.keys()]) yield { kind: 'file', name };
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name) && options?.create !== true) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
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
          close: async () => void folder.files.set(name, { blob: new Blob(parts), mtime: ++folder.clock }),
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
    return 'granted';
  }
  async requestPermission(): Promise<string> {
    return 'granted';
  }
  put(name: string, blob: Blob): void {
    this.files.set(name, { blob, mtime: ++this.clock });
  }
}

class MemStore implements SyncFolderStore {
  map = new Map<string, SyncFolderSaved>();
  marks = new Map<string, string>();
  async load(cid: string) {
    return this.map.get(cid) ?? null;
  }
  async save(cid: string, v: SyncFolderSaved) {
    this.map.set(cid, v);
  }
  async remove(cid: string) {
    this.map.delete(cid);
  }
  async getMark(k: string) {
    return this.marks.get(k) ?? null;
  }
  async setMark(k: string, v: string | null) {
    if (v === null) this.marks.delete(k);
    else this.marks.set(k, v);
  }
}

const devices: SyncDevice[] = [];
afterEach(async () => {
  for (const d of devices.splice(0)) await d.close().catch(() => undefined);
});

interface Rig {
  d: SyncDevice;
  sf: SyncFolder;
  says: string[];
  fails: string[];
  peers: SyncPeerStore;
  /** 手で同期したときの確認の答え。 */
  answer: { ok: boolean };
}

async function rig(name: string, folder: FakeFolder): Promise<Rig> {
  const d = await spawnDevice(name);
  devices.push(d);
  await d.setEnabled(true);
  const says: string[] = [];
  const fails: string[] = [];
  const peers = new SyncPeerStore(null);
  const answer = { ok: true };
  const deps = () =>
    d.deps({
      peers,
      confirmAction: async (m, o) => {
        d.confirms.push(m);
        d.confirmOpts.push(o);
        return answer.ok;
      },
    });
  const sf = new SyncFolder({
    cid: () => d.cid,
    enabled: () => d.enabled,
    picker: async () => folder,
    store: new MemStore(),
    lock: null,
    device: async () => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string,
    build: (t) => buildSyncDiff(deps(), t),
    apply: async (file, nm, auto) => {
      const diff = await readDiffZip(file);
      return { outcome: await applySyncDiff(deps(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
    },
    say: (t) => void says.push(t),
    fail: (t) => void fails.push(t),
    onChange: () => undefined,
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
  return { d, sf, says, fails, peers, answer };
}

const AI_DEVICE = 'a1a1a1a1a1a1a1a1';

/**
 * 🔴 **外部スクリプト視点**: PKC3 の関数を使わず、zip を開いて JSON を読み、JSON を書いて zip にする(`docs/ai-sync-peer.md` の手順)。
 */
async function aiScript(humanFile: Blob, edit: { add: { lid: string; title: string; body: string }[]; change: { lid: string; title: string; body: string }[]; seq: number; label?: unknown; kind?: unknown }): Promise<Blob> {
  const dir = await readZipDirectory(humanFile);
  const text = async (n: string): Promise<string> => readZipText(humanFile, dir.find((e) => e.name === n)!);
  const hm = JSON.parse(await text('manifest.json')) as { device: string; cid: string; title: string };
  const hc = JSON.parse(await text('container.json')) as { fingerprints: Array<{ key: string; c: string; p?: string }> };
  // 読んだときの指紋を、変えるノートの分だけ写す(人がその後に直していたら、受け手が競合として両方残す)
  const peerBase = edit.change.map((n) => hc.fingerprints.find((f) => f.key === n.lid)!);
  const manifest = {
    format: 'pkc3-diff',
    version: 3,
    scope: 'selective',
    exported_at: '2026-12-02T10:00:00.000Z',
    device: AI_DEVICE,
    seq: edit.seq,
    cid: hm.cid, // 人のワークスペースに参加する(人の cid を使う)
    title: hm.title,
    complete: false,
    pairs: { [hm.device]: hm.cid },
    peerKind: edit.kind ?? 'ai',
    peerLabel: edit.label ?? 'Claude CLI',
    counts: { notes: edit.add.length + edit.change.length, relations: 0, deletions: 0, assets: 0, total: 0 },
  };
  const container = {
    notes: [...edit.add, ...edit.change].map((n) => ({ lid: n.lid, title: n.title, archetype: 'text', parentLid: null, body: n.body })),
    relations: [],
    tombstones: [],
    fingerprints: [],
    peerBase,
    assets: [],
    labels: [],
    pins: [],
  };
  const w = new ZipWriter();
  await w.add('manifest.json', [JSON.stringify(manifest)]);
  await w.add('container.json', [JSON.stringify(container)]);
  return w.finish();
}

const titles = async (d: SyncDevice): Promise<string[]> => (await d.request({ op: 'listEntryMetas', cid: d.cid })).map((m) => m.title).sort();
const bodyOf = async (d: SyncDevice, lid: string): Promise<string | null> => (await d.request({ op: 'getBodies', cid: d.cid, lids: [lid] }))[0]?.body ?? null;
const deviceId = async (d: SyncDevice): Promise<string> => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string;

async function setup(): Promise<{ folder: FakeFolder; H: Rig; aiFile: Blob }> {
  const folder = new FakeFolder();
  const H = await rig('H', folder);
  await H.d.put('n1', '既存メモ', '人の本文 1');
  await H.d.put('n2', '共有メモ', '人の本文 2');
  await H.sf.pick();
  expect(H.fails).toEqual([]);
  const humanFile = folder.files.get(folderFileName(await deviceId(H.d)))!.blob;
  const aiFile = await aiScript(humanFile, {
    seq: 1,
    add: [{ lid: 'ai-1', title: 'AI の要約', body: '# 要約\n\nAI が書いた本文' }],
    change: [
      { lid: 'n1', title: '既存メモ', body: 'AI が直した本文 1' },
      { lid: 'n2', title: '共有メモ', body: 'AI が直した本文 2' },
    ],
  });
  // AI が読んだ後に、人も n2 を直した(= 競合)
  await H.d.put('n2', '共有メモ', '人が後で直した本文 2');
  folder.put(folderFileName(AI_DEVICE), aiFile);
  return { folder, H, aiFile };
}

describe('AI ピアの同期参加(#2119 C)', () => {
  it('自動の回は反映せず確認待ち → 変更サマリを確認して反映(競合は両方残す)→ 取り込みを取り消すで戻る', async () => {
    const { H } = await setup();
    // ── 自動の回: 反映しない。件数つきで知らせる
    await H.sf.syncNow(false);
    expect(H.fails).toEqual([]);
    expect(await titles(H.d), '自動の回は 1 件も書かない').toEqual(['共有メモ', '既存メモ']);
    expect(await bodyOf(H.d, 'n1')).toBe('人の本文 1');
    expect(H.d.confirms, '自動の回は確認を出さない').toEqual([]);
    const note = H.says.find((t) => t.includes('AI ピア「Claude CLI」'));
    expect(note, '確認待ちの知らせ').toBeDefined();
    expect(note).toContain('追加 1・更新 1・削除 0・競合 1');
    expect(note).toContain('今すぐ同期');
    expect(H.sf.view().message ?? '').toContain('AI ピア「Claude CLI」');
    expect(H.peers.get(AI_DEVICE)?.kind, '相手を AI として憶える').toBe('ai');
    // 同じファイルの次の自動の回で、同じ知らせを積み直さない
    const n = H.says.length;
    await H.sf.syncNow(false);
    expect(H.says.length).toBe(n);
    expect(await bodyOf(H.d, 'n1')).toBe('人の本文 1');

    // ── 手で同期: 変更サマリを確認してから反映する
    await H.sf.syncNow(true);
    expect(H.fails).toEqual([]);
    const ask = H.d.confirms.find((m) => m.includes('から届いた変更を取り込みますか'));
    expect(ask, '変更サマリの確認').toBeDefined();
    expect(ask).toContain('AI ピア「Claude CLI」');
    expect(ask).toContain('追加 1・更新 1・削除 0・競合 1・添付 0');
    expect(ask).toContain('「AI の要約」');
    expect(ask).toContain('「既存メモ」');
    expect(await bodyOf(H.d, 'ai-1')).toBe('# 要約\n\nAI が書いた本文');
    expect(await bodyOf(H.d, 'n1')).toBe('AI が直した本文 1');
    expect(await bodyOf(H.d, 'n2'), '人のノートは上書きしない').toBe('人が後で直した本文 2');
    const t = await titles(H.d);
    const copy = t.find((x) => x.startsWith('共有メモ(') && x.includes('同期の競合 2026-'));
    expect(copy, 'AI の版は競合のコピーとして残る').toBeDefined();

    // ── 取り込みを取り消す
    expect(H.d.undo, '取り消しを登録する').not.toBeNull();
    await H.d.undo!.run();
    expect(await titles(H.d)).toEqual(['共有メモ', '既存メモ']);
    expect(await bodyOf(H.d, 'n1')).toBe('人の本文 1');
    expect(await bodyOf(H.d, 'n2')).toBe('人が後で直した本文 2');
  });

  it('確認で「やめる」と答えたら 1 バイトも書かず、確認待ちのまま残る', async () => {
    const { H } = await setup();
    H.answer.ok = false;
    const before = await H.d.request({ op: 'syncSnapshot', cid: H.d.cid });
    await H.sf.syncNow(true);
    expect(H.d.confirms.some((m) => m.includes('から届いた変更を取り込みますか'))).toBe(true);
    expect(await titles(H.d)).toEqual(['共有メモ', '既存メモ']);
    expect(await bodyOf(H.d, 'n1')).toBe('人の本文 1');
    const after = await H.d.request({ op: 'syncSnapshot', cid: H.d.cid });
    expect(after.bases[AI_DEVICE], '同期の記録も書かない').toBeUndefined();
    expect(after.bases).toEqual(before.bases);
    expect(H.sf.view().pending).toBe(1);
    expect(H.d.undo).toBeNull();
  });

  it('対照群: 確認をオフにした相手(名乗りは human)の自動の回は、確認なしで反映する(自分の端末の軽さを保つ)', async () => {
    const folder = new FakeFolder();
    const H = await rig('H', folder);
    await H.d.put('n1', '既存メモ', '人の本文 1');
    await H.sf.pick();
    const humanFile = folder.files.get(folderFileName(await deviceId(H.d)))!.blob;
    folder.put(folderFileName(AI_DEVICE), await aiScript(humanFile, { seq: 1, kind: 'human', add: [{ lid: 'x-1', title: '別端末のメモ', body: 'x' }], change: [] }));
    await H.sf.syncNow(false);
    expect(H.d.confirms).toEqual([]);
    expect(await titles(H.d)).toEqual(['別端末のメモ', '既存メモ']);
  });

  it('一度 AI と名乗った端末は、名乗りを外しても確認を抜けられない。user が「毎回確認する」を外せば自動で取り込む', async () => {
    const { folder, H } = await setup();
    await H.sf.syncNow(false);
    expect(H.peers.get(AI_DEVICE)?.kind).toBe('ai');
    const humanFile = folder.files.get(folderFileName(await deviceId(H.d)))!.blob;
    folder.put(folderFileName(AI_DEVICE), await aiScript(humanFile, { seq: 2, kind: 'human', add: [{ lid: 'ai-2', title: '名乗りを外した', body: 'y' }], change: [] }));
    await H.sf.syncNow(false);
    expect(await titles(H.d), '名乗りを外しても AI のまま確認待ち').toEqual(['共有メモ', '既存メモ']);
    H.peers.update(AI_DEVICE, { review: false });
    await H.sf.syncNow(false);
    expect(await titles(H.d)).toContain('名乗りを外した');
  });

  it('不正な名乗り(peerKind / peerLabel)のファイルは取り込まない', async () => {
    const folder = new FakeFolder();
    const H = await rig('H', folder);
    await H.d.put('n1', '既存メモ', '人の本文 1');
    await H.sf.pick();
    const humanFile = folder.files.get(folderFileName(await deviceId(H.d)))!.blob;
    folder.put(folderFileName(AI_DEVICE), await aiScript(humanFile, { seq: 1, kind: 'robot', add: [{ lid: 'z', title: 'z', body: 'z' }], change: [] }));
    await H.sf.syncNow(true);
    expect(await titles(H.d)).toEqual(['既存メモ']);
    expect(H.fails.join('\n')).toContain('peerKind');
  });
});
