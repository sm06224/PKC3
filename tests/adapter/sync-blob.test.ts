/** @vitest-environment node */
/**
 * 🔴 **同期の共有添付(`pkc3-blob-*`。#2152 段 2)を、実物の worker の端末 2 台 + 作り物の S3 / フォルダで通す**。
 *
 * 見る物(平文・暗号化の両方):
 * - 下限以上の添付は `pkc3-blob-<sha256>(.enc)` に 1 度だけ置き、差分ファイルは小さくなる
 * - 本文を 1 字直しても共有添付を送り直さない(`getAssetBlob` も呼ばない)/ 受け手は手元に在る物を再取得しない /
 *   全件(`complete: true`)を書く相手も同じ hash を重ねて置かない
 * - 412(先に置かれた)は成功扱い / 置けなかったら差分ファイルを書かない
 * - 🔴 暗号化の境界: 平文の共有添付を読まない・書かない / 名前の付け替え(AAD)・中身の差し替え(SHA-256)は取り込まない
 * - 上限(段 1)超えは共有添付にしない / hash の無い古い添付も測って外す / 受け取れなかった共有添付を後で受け取り直す
 * 空振り防止: 送受信を S3 の要求の数で数え、対照(手で運ぶ差分ファイル・下限未満の添付)と並べる。
 */
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { EncryptedBox } from '../../src/adapter/platform/encrypted-box';
import { SyncFolder, type SyncFolderDirLike, type SyncFolderSaved, type SyncFolderStore, type SyncRemoteDeps, type SyncRemoteForm } from '../../src/adapter/platform/sync-folder';
import { S3Box, webSigCrypto } from '../../src/adapter/platform/s3-box';
import { SyncKeystore, type S3BoxConfig, type S3BoxSecret } from '../../src/adapter/platform/sync-keystore';
import { SyncE2E } from '../../src/adapter/platform/sync-e2e';
import { applySyncDiff, buildSyncDiff } from '../../src/adapter/ui/actions/sync-diff';
import { readDiffZip } from '../../src/features/sync/diff-file';
import { createKeyMaterial, E2EError, openDataKey, type E2ECrypto, type OpenedKey } from '../../src/features/sync/e2e-crypto';
import { blobFileName } from '../../src/features/sync/sync-blob';
import type { SyncHistoryEntry } from '../../src/features/sync/sync-visibility';
import { encFileName, folderFileName } from '../../src/features/sync/sync-folder';
import { fakeS3, type FakeS3 } from '../helpers/fake-s3';
import { memKeystoreBackend } from '../helpers/mem-keystore-backend';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

const SECRET = { accessKeyId: 'AKIA-BLOB-TEST', secretAccessKey: 'blob/secret+key' };
const FORM: SyncRemoteForm = { endpoint: 'https://s3.example.test/', bucket: 'my notes', region: '', prefix: 'pkc3', accessKeyId: SECRET.accessKeyId, secretAccessKey: SECRET.secretAccessKey };
const PASS = 'パスフレーズ-blob-7731';
const KB = 1024;
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const C: E2ECrypto = { subtle: webcrypto.subtle as SubtleCrypto, random: (n) => webcrypto.getRandomValues(new Uint8Array(n)) };

class MemStore implements SyncFolderStore {
  map = new Map<string, SyncFolderSaved>();
  async load(cid: string) {
    return this.map.get(cid) ?? null;
  }
  async save(cid: string, v: SyncFolderSaved) {
    this.map.set(cid, { ...structuredClone({ ...v, handle: null }), handle: v.handle });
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

class FakeFolder implements SyncFolderDirLike {
  readonly name = 'クラウドの同期フォルダ';
  files = new Map<string, { blob: Blob; mtime: number }>();
  writes: string[] = [];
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
      getFile: async (): Promise<File> => new File([folder.files.get(name)?.blob ?? new Blob([])], name, { lastModified: folder.files.get(name)?.mtime ?? 0 }),
      createWritable: async () => {
        const parts: Blob[] = [];
        return {
          write: async (d: Blob | string) => void parts.push(typeof d === 'string' ? new Blob([d]) : d),
          close: async () => {
            folder.writes.push(name);
            folder.files.set(name, { blob: new Blob(parts), mtime: ++folder.clock });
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
    return 'granted';
  }
}

interface Rig {
  d: SyncDevice;
  sf: SyncFolder;
  ks: SyncKeystore;
  says: string[];
  fails: string[];
  /** `getAssetBlob` を呼んだ key(書き出しで実体を読んだか)。 */
  read: string[];
}

const devices: SyncDevice[] = [];
afterEach(async () => {
  for (const d of devices.splice(0)) await d.close().catch(() => undefined);
});

/** 保管先への要求を外から止める口(`failPut` / `failGet` が真を返す key は 500)。 */
interface Faults {
  failPut?: (key: string) => boolean;
  failGet?: (key: string) => boolean;
}
function faultyFetch(s3: FakeS3, f: Faults): FakeS3['fetch'] {
  return async (url, init) => {
    const key = decodeURIComponent(new URL(url).pathname).split('/').slice(2).join('/');
    if (init.method === 'PUT' && f.failPut?.(key) === true) return new Response('<Error><Code>InternalError</Code></Error>', { status: 500 });
    if ((init.method ?? 'GET') === 'GET' && key !== '' && f.failGet?.(key) === true) return new Response('<Error><Code>InternalError</Code></Error>', { status: 500 });
    return s3.fetch(url, init);
  };
}

async function rig(name: string, s3: FakeS3, opts: { e2e: boolean; faults?: Faults; folder?: FakeFolder; minBytes?: number } = { e2e: false }): Promise<Rig> {
  const d = await spawnDevice(name);
  devices.push(d);
  await d.setEnabled(true);
  const ks = new SyncKeystore(memKeystoreBackend());
  const remote: SyncRemoteDeps = {
    unavailable: () => null,
    open: (cid) => ks.open(cid),
    save: (cid, c, sec) => ks.save(cid, c, sec),
    remove: (cid) => ks.remove(cid),
    box: (config, secret) => new S3Box({ config: config as S3BoxConfig, secret: secret as S3BoxSecret, crypto: webSigCrypto(), fetch: faultyFetch(s3, opts.faults ?? {}) }),
  };
  const says: string[] = [];
  const fails: string[] = [];
  const read: string[] = [];
  const deps = (): ReturnType<SyncDevice['deps']> =>
    d.deps({
      getAssetBlob: async (k) => {
        read.push(k);
        return d.blobs.get(k) ?? null;
      },
    });
  const sf = new SyncFolder({
    cid: () => d.cid,
    enabled: () => d.enabled,
    picker: async () => opts.folder ?? new FakeFolder(),
    remote,
    ...(opts.e2e
      ? {
          e2e: new SyncE2E({
            crypto: C,
            keys: {
              load: async (cid) => {
                const v = await ks.openDataKey(cid);
                return v === null ? null : { keyId: v.keyId, key: v.key };
              },
              save: (cid, v) => ks.saveDataKey(cid, v),
              remove: (cid) => ks.removeDataKey(cid),
            },
          }),
        }
      : {}),
    store: new MemStore(),
    lock: null,
    device: async () => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string,
    build: (t) => buildSyncDiff(deps(), t),
    apply: async (file, nm, auto, ext) => {
      const diff = await readDiffZip(file);
      const fx = ext?.fetchExternalBlob;
      return { outcome: await applySyncDiff(deps(), diff, nm, { auto, folder: true, ...(fx === undefined ? {} : { fetchExternalBlob: fx }) }), manifest: diff.manifest };
    },
    say: (t) => void says.push(t),
    fail: (t) => void fails.push(t),
    onChange: () => undefined,
    setTimer: () => 0,
    clearTimer: () => undefined,
    history: (() => {
      let list: SyncHistoryEntry[] = [];
      return { all: () => list, replace: (l: readonly SyncHistoryEntry[]) => void (list = [...l]) };
    })(),
    ...(opts.minBytes === undefined ? {} : { blobMinBytes: opts.minBytes }),
  });
  return { d, sf, ks, says, fails, read };
}

const s3Config = (): S3BoxConfig => ({ kind: 's3', endpoint: 'https://s3.example.test', bucket: 'my notes', region: 'auto', prefix: 'pkc3/', encrypt: true });
const rawBox = (s3: FakeS3): S3Box => new S3Box({ config: s3Config(), secret: SECRET, crypto: webSigCrypto(), fetch: s3.fetch });

/** 暗号化キーを作って束を置き、端末たちに配る(2 台目以降はパスフレーズで開く)。 */
async function provision(s3: FakeS3, rigs: Rig[]): Promise<OpenedKey> {
  const km = await createKeyMaterial(C, PASS);
  await new EncryptedBox({ inner: rawBox(s3), crypto: C, key: null }).ensureKeyring(km.keyring);
  const k = await openDataKey(C, km.keyring, { passphrase: PASS });
  for (const r of rigs) await r.ks.saveDataKey(r.d.cid, { keyId: k.keyId, key: k.dataKey });
  return k;
}

/** 添付を置いて登録する(中身は乱数 ── 圧縮で小さく見せない)。`hash: null` = hash を持たない古い添付。 */
async function addAsset(d: SyncDevice, key: string, size: number, o: { hash?: 'none' } = {}): Promise<Uint8Array> {
  const b = new Uint8Array(randomBytes(size));
  d.blobs.set(key, new Blob([b], { type: 'video/mp4' }));
  await d.request({ op: 'putAssetMeta', cid: d.cid, meta: { key, mime: 'video/mp4', size, hash: o.hash === 'none' ? null : sha(b) } });
  return b;
}
const deviceId = async (d: SyncDevice): Promise<string> => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string;
const puts = (s3: FakeS3, key: string): number => s3.seen.filter((x) => x.method === 'PUT' && decodeURIComponent(new URL(x.url).pathname) === `/my notes/${key}`).length;
const gets = (s3: FakeS3, key: string): number => s3.seen.filter((x) => x.method === 'GET' && decodeURIComponent(new URL(x.url).pathname) === `/my notes/${key}`).length;
const bytesOf = async (b: Blob | undefined): Promise<Uint8Array | null> => (b === undefined ? null : new Uint8Array(await b.arrayBuffer()));
const diffKey = async (d: SyncDevice, enc: boolean): Promise<string> => `pkc3/${enc ? encFileName(await deviceId(d)) : folderFileName(await deviceId(d))}`;

describe.each([
  ['平文', false],
  ['暗号化', true],
] as const)('🔴 共有添付の往復(%s)', (_label, enc) => {
  const form: SyncRemoteForm = { ...FORM, encrypt: enc };
  it('分離して 1 度だけ置く / 本文の編集で送り直さない・読まない / 受け手は再取得しない / 全件を書く相手も重ねて置かない', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3, { e2e: enc });
    const B = await rig('B', s3, { e2e: enc });
    if (enc) await provision(s3, [A, B]);
    const big = await addAsset(A.d, 'ast-big', 200 * KB);
    const small = await addAsset(A.d, 'ast-small', 2 * KB); // 対照: 下限未満は差分ファイルに入る
    await A.d.put('n1', '動画のメモ', '![動画](asset:ast-big)\n![絵](asset:ast-small)\n本文 v1');
    expect(await A.sf.connectRemote(form)).toBe(true);
    expect(A.fails).toEqual([]);
    const bk = `pkc3/${blobFileName(sha(big), enc)}`;
    const ak = await diffKey(A.d, enc);
    expect(s3.objects.has(bk), '共有添付が置かれていない').toBe(true);
    expect(puts(s3, bk)).toBe(1);
    expect([...s3.objects.keys()].filter((k) => k.includes('pkc3-blob-')), '下限未満は共有添付にしない・形は 1 つ').toEqual([bk]);
    // ⚠ 置いた順: 共有添付 → 差分ファイル
    const order = s3.seen.filter((x) => x.method === 'PUT').map((x) => decodeURIComponent(new URL(x.url).pathname));
    expect(order.indexOf(`/my notes/${bk}`)).toBeLessThan(order.indexOf(`/my notes/${ak}`));
    // 差分ファイルは大きな添付の実体を持たない
    expect(s3.objects.get(ak)!.body.byteLength, '差分ファイルに大きな添付が入った').toBeLessThan(100 * KB);
    const stored = Buffer.from(s3.objects.get(bk)!.body);
    if (enc) {
      expect(stored.subarray(0, 8).toString()).toBe('PKC3E2E1');
      expect(stored.includes(Buffer.from(big.subarray(0, 64))), '暗号化の共有添付に平文が見える').toBe(false);
    } else expect(sha(new Uint8Array(stored)), '平文の共有添付の中身').toBe(sha(big));

    // B: 取り込むと、共有添付を受け取って置く(中身が同じ)
    expect(await B.sf.connectRemote(form)).toBe(true);
    expect(B.fails).toEqual([]);
    expect(await bytesOf(B.d.blobs.get('ast-big'))).toEqual(big);
    expect(await bytesOf(B.d.blobs.get('ast-small'))).toEqual(small);
    expect(gets(s3, bk)).toBe(1);
    const metas = await B.d.request({ op: 'listAssetMetas', cid: B.d.cid });
    expect(metas.find((m) => m.key === 'ast-big')).toMatchObject({ size: 200 * KB, hash: sha(big) });
    // 🔴 B は全件を書いた ── 同じ hash を重ねて置かない
    const bFile = await readDiffZip(await (enc ? new EncryptedBox({ inner: rawBox(s3), crypto: C, key: await (async () => {
      const v = (await B.ks.openDataKey(B.d.cid))!;
      return { keyId: v.keyId, dataKey: v.key } as OpenedKey;
    })() }) : rawBox(s3)).read((await diffKey(B.d, enc)).slice('pkc3/'.length)));
    expect(bFile.manifest.complete).toBe(true);
    expect(bFile.container.assets.find((a) => a.key === 'ast-big')).toMatchObject({ omitted: 'blob', hash: sha(big) });
    expect(puts(s3, bk), 'B が同じ共有添付を置き直した').toBe(1);
    expect(B.sf.view().sharedBlobs).toMatchObject({ count: 1 });
    expect(B.sf.view().totalBytes).toBeGreaterThan(200 * KB);

    // A: 本文を 1 字直す ── 共有添付を送り直さない・実体を読まない
    A.read.length = 0;
    await A.d.put('n1', '動画のメモ', '![動画](asset:ast-big)\n![絵](asset:ast-small)\n本文 v2');
    const before = s3.objects.get(ak)!.etag;
    await A.sf.syncNow(false);
    expect(s3.objects.get(ak)!.etag, '差分ファイルを書いていない(回が空振り)').not.toBe(before);
    expect(puts(s3, bk), '本文の編集で共有添付を送り直した').toBe(1);
    expect(A.read, '本文の編集で大きな添付の実体を読んだ').not.toContain('ast-big');
    expect(A.sf.view().ownStats).toMatchObject({ sharedAssets: 1, sharedAssetBytes: 200 * KB });
    // 記録の書き出しの大きさ = 差分ファイルだけ(既に在った共有添付は入らない)
    expect(A.sf.view().history[0]?.wroteBytes).toBe(s3.objects.get(ak)!.body.byteLength);

    // B: 受け取った後の回は共有添付を読まない
    await B.sf.syncNow(false);
    expect((await B.d.request({ op: 'getBodies', cid: B.d.cid, lids: ['n1'] }))[0]?.body).toContain('本文 v2');
    expect(gets(s3, bk), '手元に在る共有添付を読み直した').toBe(1);
    await B.sf.syncNow(true);
    expect(gets(s3, bk), '手で同期しても手元に在る物は読まない').toBe(1);
  });

  it('同時に置かれた(412)は成功として続ける / 置けなかったら差分ファイルを書かない(次の回に置き直す)', async () => {
    const s3 = fakeS3(SECRET);
    let failBlob = true;
    const A = await rig('A', s3, { e2e: enc, faults: { failPut: (k) => failBlob && k.includes('pkc3-blob-') } });
    if (enc) await provision(s3, [A]);
    const big = await addAsset(A.d, 'ast-big', 100 * KB);
    await A.d.put('n1', 'メモ', '![動画](asset:ast-big)');
    await A.sf.connectRemote(form);
    const ak = await diffKey(A.d, enc);
    const bk = `pkc3/${blobFileName(sha(big), enc)}`;
    expect(s3.objects.has(ak), '共有添付を置けないのに差分ファイルを書いた').toBe(false);
    expect(A.sf.view().phase).toBe('stopped');
    expect(A.sf.view().history[0]).toMatchObject({ ok: false, wroteBytes: null });
    // 次の回: 別の端末が先に同じ共有添付を置いていた(412)── 成功として差分ファイルを書く
    failBlob = false;
    const other = new Uint8Array([1, 2, 3]);
    s3.objects.set(bk, { body: other, etag: '"other"', mtime: new Date().toISOString() });
    await A.sf.syncNow(true);
    expect(A.fails.slice(1)).toEqual([]);
    expect(A.sf.view().phase).toBe('idle');
    expect(s3.objects.has(ak)).toBe(true);
    expect(s3.objects.get(bk)!.etag, '先に在った共有添付を上書きした').toBe('"other"');
  });
});

describe('🔴 412 の競合(同じ回の中で別の端末が先に置いた)', () => {
  it('PUT の直前に同じ名前が置かれても、上書きせず成功として差分ファイルまで書く', async () => {
    let race: string | null = null;
    const s3 = fakeS3(SECRET, {
      beforePut: (key) => {
        if (race === null || key !== race) return;
        s3.objects.set(key, { body: new Uint8Array([9]), etag: '"first"', mtime: new Date().toISOString() });
        race = null;
      },
    });
    const A = await rig('A', s3, { e2e: false });
    const big = await addAsset(A.d, 'ast-big', 80 * KB);
    await A.d.put('n1', 'メモ', '![動画](asset:ast-big)');
    race = `pkc3/${blobFileName(sha(big), false)}`;
    expect(await A.sf.connectRemote({ ...FORM, encrypt: false })).toBe(true);
    expect(race, '競合の仕掛けが通っていない').toBeNull();
    expect(A.fails).toEqual([]);
    expect(A.sf.view().phase).toBe('idle');
    expect(s3.objects.has(await diffKey(A.d, false))).toBe(true);
    expect(s3.objects.get(`pkc3/${blobFileName(sha(big), false)}`)!.etag).toBe('"first"');
  });
});

describe('🔴 暗号化の境界', () => {
  it('平文の共有添付は書かない・読まない(読む前に断る)/ 名前の付け替え(AAD)は開けない', async () => {
    const s3 = fakeS3(SECRET);
    const km = await createKeyMaterial(C, PASS);
    const key = await openDataKey(C, km.keyring, { passphrase: PASS });
    const eb = new EncryptedBox({ inner: rawBox(s3), crypto: C, key });
    const h1 = sha(new Uint8Array([1]));
    const h2 = sha(new Uint8Array([2]));
    await expect(eb.write(blobFileName(h1, false), new Blob([new Uint8Array([1])]), null)).rejects.toBeInstanceOf(E2EError);
    expect(s3.objects.size, '平文の共有添付を書いた').toBe(0);
    s3.objects.set(`pkc3/${blobFileName(h1, false)}`, { body: new Uint8Array([1]), etag: '"p"', mtime: new Date().toISOString() });
    const seen = s3.seen.length;
    await expect(eb.read(blobFileName(h1, false))).rejects.toBeInstanceOf(E2EError);
    expect(s3.seen.length, '平文の共有添付を取りに行った').toBe(seen);
    // 暗号化の共有添付は往復する(対照)
    await eb.write(blobFileName(h1, true), new Blob([new Uint8Array([1])]), null);
    expect(new Uint8Array(await (await eb.read(blobFileName(h1, true))).arrayBuffer())).toEqual(new Uint8Array([1]));
    // 名前の付け替え: h1 の暗号文を h2 の名前へ ── ヘッダの名前(AAD)が違うので開けない
    s3.objects.set(`pkc3/${blobFileName(h2, true)}`, { ...s3.objects.get(`pkc3/${blobFileName(h1, true)}`)! });
    await expect(eb.read(blobFileName(h2, true))).rejects.toMatchObject({ name: 'E2EError' });
  });

  it('暗号化している受け手は、置き場に平文の共有添付しか無くても読まない(足りない添付として残す)/ 付け替え・差し替えは取り込まない', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3, { e2e: true });
    const B = await rig('B', s3, { e2e: true });
    const key = await provision(s3, [A, B]);
    const v1 = await addAsset(A.d, 'ast-1', 100 * KB);
    const v2 = await addAsset(A.d, 'ast-2', 100 * KB);
    const v3 = await addAsset(A.d, 'ast-3', 100 * KB);
    await A.d.put('n1', 'メモ', '![1](asset:ast-1)\n![2](asset:ast-2)\n![3](asset:ast-3)');
    // 置き場に同じ中身の平文の共有添付が先に在っても、暗号化している送り手は「在る」と見なさない(暗号化して置く)
    s3.objects.set(`pkc3/${blobFileName(sha(v1), false)}`, { body: v1, etag: '"plain0"', mtime: new Date().toISOString() });
    await A.sf.connectRemote(FORM);
    expect(A.fails).toEqual([]);
    expect(puts(s3, `pkc3/${blobFileName(sha(v1), true)}`), '平文が在るので暗号化の共有添付を置かなかった').toBe(1);
    const eb = new EncryptedBox({ inner: rawBox(s3), crypto: C, key });
    // ① ast-1: 暗号化した物を消し、平文だけ置く(降格)
    s3.objects.delete(`pkc3/${blobFileName(sha(v1), true)}`);
    s3.objects.set(`pkc3/${blobFileName(sha(v1), false)}`, { body: v1, etag: '"plain"', mtime: new Date().toISOString() });
    // ② ast-2: 別の hash の暗号文に付け替え(名前の AAD が合わない)
    const e3 = s3.objects.get(`pkc3/${blobFileName(sha(v3), true)}`)!;
    s3.objects.set(`pkc3/${blobFileName(sha(v2), true)}`, { ...e3 });
    // ③ ast-3: 正しい名前で、鍵を持つ者が中身を差し替えた(SHA-256 が合わない)
    s3.objects.delete(`pkc3/${blobFileName(sha(v3), true)}`);
    await eb.write(blobFileName(sha(v3), true), new Blob([new Uint8Array(randomBytes(100 * KB))]), null);
    await B.sf.connectRemote(FORM);
    expect(gets(s3, `pkc3/${blobFileName(sha(v1), false)}`), '平文の共有添付を取りに行った').toBe(0);
    expect(B.d.blobs.has('ast-1')).toBe(false);
    expect(B.d.blobs.has('ast-2'), '付け替えた共有添付を置いた').toBe(false);
    expect(B.d.blobs.has('ast-3'), '差し替えた共有添付を置いた').toBe(false);
    const report = B.d.reports.flat().join('\n');
    expect(report).toContain('保管先の共有添付をまだ受け取れていない添付: 1 件');
    expect(report).toContain('取り込まなかった添付: 2 件');
    // ノートは反映する(添付だけ置かない)
    expect((await B.d.request({ op: 'getBodies', cid: B.d.cid, lids: ['n1'] }))[0]?.body).toContain('asset:ast-3');
  });
});

describe('上限・古い添付・手で運ぶ差分ファイル', () => {
  it('上限(段 1)超えは共有添付にしない(size-limit のまま・実体を読まない)', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3, { e2e: false });
    await addAsset(A.d, 'ast-huge', 300 * KB);
    await A.d.put('n1', 'メモ', '![動画](asset:ast-huge)');
    const built = await buildSyncDiff(A.d.deps({ assetLimit: () => 200 * KB }), {
      kind: 'folder',
      others: ['0123456789abcdef'],
      wantedBy: [],
      want: [],
      ownFilePresent: false,
      lastKey: null,
      blobs: { present: new Set(), minBytes: 64 * KB },
    });
    if (built.skipped) throw new Error('skipped');
    expect(built.blobUploads).toEqual([]);
    expect(built.skippedLargeAssets).toBe(1);
    expect((await readDiffZip(built.blob)).container.assets[0]).toMatchObject({ key: 'ast-huge', omitted: 'size-limit' });
  });

  it('hash の無い古い添付も測って外し、目録の hash を埋める(次からは読まない)', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3, { e2e: false });
    const B = await rig('B', s3, { e2e: false });
    const old = await addAsset(A.d, 'ast-old', 90 * KB, { hash: 'none' });
    await A.d.put('n1', 'メモ', '![古い](asset:ast-old)');
    await A.sf.connectRemote({ ...FORM, encrypt: false });
    const bk = `pkc3/${blobFileName(sha(old), false)}`;
    expect(s3.objects.has(bk)).toBe(true);
    expect((await A.d.request({ op: 'listAssetMetas', cid: A.d.cid })).find((m) => m.key === 'ast-old')?.hash).toBe(sha(old));
    await B.sf.connectRemote({ ...FORM, encrypt: false });
    expect(await bytesOf(B.d.blobs.get('ast-old'))).toEqual(old);
    A.read.length = 0;
    await A.d.put('n1', 'メモ', '![古い](asset:ast-old) 直した');
    await A.sf.syncNow(false);
    expect(A.read, '目録の hash を埋めた後も実体を読んだ').not.toContain('ast-old');
    expect(puts(s3, bk)).toBe(1);
  });

  it('対照: 手で運ぶ差分ファイルは共有添付にせず、実体を入れる', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3, { e2e: false });
    await addAsset(A.d, 'ast-big', 200 * KB);
    await A.d.put('n1', 'メモ', '![動画](asset:ast-big)');
    const built = await buildSyncDiff(A.d.deps(), { kind: 'download', all: true });
    if (built.skipped) throw new Error('skipped');
    expect(built.blobUploads).toEqual([]);
    const f = await readDiffZip(built.blob);
    expect(f.container.assets[0]?.omitted).toBeUndefined();
    expect([...f.assetSources.keys()]).toEqual(['ast-big']);
  });
});

describe('受け取り直し', () => {
  it('🔴 通信の一時的な失敗で取りこぼした共有添付を「今すぐ同期」で受け取る(ノートは先に反映済み)', async () => {
    const s3 = fakeS3(SECRET);
    let failGet = true;
    const A = await rig('A', s3, { e2e: true });
    const B = await rig('B', s3, { e2e: true, faults: { failGet: (k) => failGet && k.includes('pkc3-blob-') } });
    await provision(s3, [A, B]);
    const big = await addAsset(A.d, 'ast-big', 120 * KB);
    await A.d.put('n1', 'メモ', '![動画](asset:ast-big)');
    await A.sf.connectRemote(FORM);
    await B.sf.connectRemote(FORM);
    expect((await B.d.request({ op: 'getBodies', cid: B.d.cid, lids: ['n1'] }))[0]?.body, 'ノートが反映されていない').toContain('asset:ast-big');
    expect(B.d.blobs.has('ast-big')).toBe(false);
    expect(B.d.reports.flat().join('\n')).toContain('保管先の共有添付をまだ受け取れていない添付: 1 件');
    failGet = false;
    await B.sf.syncNow(true);
    expect(await bytesOf(B.d.blobs.get('ast-big'))).toEqual(big);
  });

  it('保管先に後から届いた共有添付(クラウドドライブの届きの遅れ)を、無人の回で受け取る / 消したノートの添付は取らない', async () => {
    const folder = new FakeFolder();
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3, { e2e: false, folder });
    const B = await rig('B', s3, { e2e: false, folder });
    const big = await addAsset(A.d, 'ast-big', 70 * KB);
    await A.d.put('n1', 'メモ', '![動画](asset:ast-big)');
    await A.sf.pick();
    const bn = blobFileName(sha(big), false);
    expect(folder.files.has(bn), 'フォルダに共有添付が置かれていない').toBe(true);
    expect(folder.writes.indexOf(bn)).toBeLessThan(folder.writes.indexOf(folderFileName(await deviceId(A.d))));
    // 差分ファイルだけ先に届いた
    const held = folder.files.get(bn)!;
    folder.files.delete(bn);
    await B.sf.pick();
    expect(B.d.blobs.has('ast-big')).toBe(false);
    // 無人の回: まだ届いていない ── 何も起きない
    await B.sf.syncNow(false);
    expect(B.d.blobs.has('ast-big')).toBe(false);
    // 届いた ── 相手のファイルは変わっていないが、無人の回で受け取る
    folder.files.set(bn, held);
    await B.sf.syncNow(false);
    expect(await bytesOf(B.d.blobs.get('ast-big'))).toEqual(big);
    expect(B.sf.view().sharedBlobs).toEqual({ count: 1, bytes: 70 * KB });
  });

  it('消したノートの添付は、受け取り直しで取らない(対照: 生きているノートなら取る)', async () => {
    const s3 = fakeS3(SECRET);
    let failGet = true;
    const A = await rig('A', s3, { e2e: false });
    const B = await rig('B', s3, { e2e: false, faults: { failGet: (k) => failGet && k.includes('pkc3-blob-') } });
    await addAsset(A.d, 'ast-1', 80 * KB);
    await addAsset(A.d, 'ast-2', 80 * KB);
    await A.d.put('n1', '消すメモ', '![1](asset:ast-1)');
    await A.d.put('n2', '残すメモ', '![2](asset:ast-2)');
    await A.sf.connectRemote({ ...FORM, encrypt: false });
    await B.sf.connectRemote({ ...FORM, encrypt: false });
    expect(B.d.blobs.size).toBe(0);
    await B.d.del('n1');
    failGet = false;
    const before = s3.seen.length;
    await B.sf.syncNow(true);
    expect(s3.seen.length).toBeGreaterThan(before);
    expect(B.d.blobs.has('ast-2')).toBe(true);
    expect(B.d.blobs.has('ast-1'), '消したノートの添付を取った').toBe(false);
  });
});
