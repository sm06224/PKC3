/** @vitest-environment node */
/**
 * 🔴 **端末間の同期 ── WebDAV の保管先(#2146 段 2)を、実物の worker の端末 2 台 + 作り物の WebDAV サーバーで通す**。
 *
 * 見る物:
 * - 人がファイルを運ばずに届く(S3 と同じ回が `WebDavBox` の口で回る)── フォルダを選べない端末(iPhone)でも
 * - 🔴 同期の記録には**種類だけ**(`kind: 'webdav'`)── URL・ユーザー名・パスワードは鍵の保管(暗号化)にだけ在る
 * - 🔴 既定で暗号化 ── 暗号化キーが無ければ平文で書かずに止まる / 置き場の暗号文に本文が無い
 * - 🔴 PC → iPhone の 1 発の引き継ぎ(合言葉で暗号化した包み)で、欄を打たずに接続 → 暗号化キーを開く → 届く
 * - 🔴 412(書く間に別の端末が書いた)は上書きせずに止める / 認証が違えば何も保存しない / 失敗の字に秘密を混ぜない
 * - 開き直すと鍵の保管から開いて回る / 「切断する」で認証情報を消し、サーバーのファイルは残す
 * - S3 から WebDAV へ切り替えると、S3 の認証情報を上書きし、S3 のファイルは残す(同時には 1 つ)
 */
import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { EncryptedBox } from '../../src/adapter/platform/encrypted-box';
import {
  SyncFolder,
  SYNC_E2E_SETUP_NOTE,
  type SyncFolderSaved,
  type SyncFolderStore,
  type SyncRemoteDeps,
  type SyncRemoteForm,
  type SyncWebDavForm,
} from '../../src/adapter/platform/sync-folder';
import { S3Box, webSigCrypto } from '../../src/adapter/platform/s3-box';
import { WebDavBox } from '../../src/adapter/platform/webdav-box';
import { SyncKeystore, type S3BoxConfig, type S3BoxSecret, type WebDavBoxSecret } from '../../src/adapter/platform/sync-keystore';
import { SyncE2E } from '../../src/adapter/platform/sync-e2e';
import { applySyncDiff, buildSyncDiff } from '../../src/adapter/ui/actions/sync-diff';
import { readDiffZip } from '../../src/features/sync/diff-file';
import { createKeyMaterial, type E2ECrypto } from '../../src/features/sync/e2e-crypto';
import { encFileName, folderFileName } from '../../src/features/sync/sync-folder';
import { generatePasscode, openSyncSetupText, packageToText, sealSyncSetup } from '../../src/features/sync/sync-transfer';
import { fakeS3, type FakeS3 } from '../helpers/fake-s3';
import { DAV_URL, fakeWebDav, type FakeDav } from '../helpers/fake-webdav';
import { memKeystoreBackend } from '../helpers/mem-keystore-backend';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

const USER = '山田';
const PW = 'パスワード-CANARY-pw-91';
const SECRET: WebDavBoxSecret = { username: USER, password: PW };
const FORM: SyncWebDavForm = { kind: 'webdav', url: ` ${DAV_URL.slice(0, -1)} `, username: ` ${USER} `, password: PW };
const PLAIN: SyncWebDavForm = { ...FORM, encrypt: false };
const PASS = 'パスフレーズ-CANARY-φ-7731';
const NOTE_TEXT = '機密の本文 NOTE-CANARY-4242';
const S3_SECRET = { accessKeyId: 'AKIA-S3-CANARY', secretAccessKey: 's3/CANARY+secret' };
const S3_FORM: SyncRemoteForm = { endpoint: 'https://s3.example.test/', bucket: ' my notes ', region: '', prefix: 'pkc3', ...S3_SECRET, encrypt: false };
const wc: E2ECrypto = { subtle: webcrypto.subtle as SubtleCrypto, random: (n) => webcrypto.getRandomValues(new Uint8Array(n)) };

class MemStore implements SyncFolderStore {
  map = new Map<string, SyncFolderSaved>();
  async load(cid: string) {
    return (this.map.get(cid) as SyncFolderSaved | undefined) ?? null;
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

interface Rig {
  d: SyncDevice;
  sf: SyncFolder;
  store: MemStore;
  ks: SyncKeystore;
  says: string[];
  fails: string[];
}

const devices: SyncDevice[] = [];
afterEach(async () => {
  for (const d of devices.splice(0)) await d.close().catch(() => undefined);
});

/** 端末 1 台(フォルダを選べない = iPhone と同じ。保管先は種類で WebDAV / S3 を選ぶ ── 窓の `sync-remote.ts` と同じ分け方)。 */
async function rig(name: string, dav: FakeDav, opts: { d?: SyncDevice; ks?: SyncKeystore; store?: MemStore; s3?: FakeS3 } = {}): Promise<Rig> {
  const d = opts.d ?? (await spawnDevice(name));
  if (opts.d === undefined) {
    devices.push(d);
    await d.setEnabled(true);
  }
  const ks = opts.ks ?? new SyncKeystore(memKeystoreBackend());
  const store = opts.store ?? new MemStore();
  const remote: SyncRemoteDeps = {
    unavailable: () => null,
    open: (cid) => ks.open(cid),
    save: (cid, c, sec) => ks.save(cid, c, sec),
    remove: (cid) => ks.remove(cid),
    box: (config, secret) =>
      config.kind === 'webdav'
        ? new WebDavBox({ config, secret: secret as WebDavBoxSecret, fetch: dav.fetch })
        : new S3Box({ config: config as S3BoxConfig, secret: secret as S3BoxSecret, crypto: webSigCrypto(), fetch: (opts.s3 ?? fakeS3(S3_SECRET)).fetch }),
  };
  const says: string[] = [];
  const fails: string[] = [];
  const sf = new SyncFolder({
    cid: () => d.cid,
    enabled: () => d.enabled,
    picker: null,
    remote,
    e2e: new SyncE2E({
      crypto: wc,
      keys: {
        load: async (cid) => {
          const v = await ks.openDataKey(cid);
          return v === null ? null : { keyId: v.keyId, key: v.key };
        },
        save: (cid, v) => ks.saveDataKey(cid, v),
        remove: (cid) => ks.removeDataKey(cid),
      },
    }),
    store,
    lock: null,
    device: async () => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string,
    build: (t) => buildSyncDiff(d.deps(), t),
    apply: async (file, nm, auto) => {
      const diff = await readDiffZip(file);
      return { outcome: await applySyncDiff(d.deps(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
    },
    say: (t) => void says.push(t),
    fail: (t) => void fails.push(t),
    onChange: () => undefined,
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
  return { d, sf, store, ks, says, fails };
}

const titles = async (d: SyncDevice): Promise<string[]> => (await d.request({ op: 'listEntryMetas', cid: d.cid })).map((m) => m.title).sort();
const deviceId = async (d: SyncDevice): Promise<string> => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string;
const noSecret = (texts: readonly string[]): void => {
  for (const t of texts) for (const c of [PW, PASS, 'CANARY', 'canary']) expect(t, `字に ${c} が入った`).not.toContain(c);
};

describe('WebDAV の保管先(#2146 段 2)', () => {
  it('🔴 フォルダを選べない端末でも、人がファイルを運ばずに届く / 記録には種類だけ / URL は揃えて保存', async () => {
    const dav = fakeWebDav(SECRET);
    const A = await rig('A', dav);
    const B = await rig('B', dav);
    expect(A.sf.view().phase, 'フォルダを選べなくても止めない').toBe('none');
    await A.d.put('n1', '日本語のメモ', '本文');
    expect(await A.sf.connectRemote(PLAIN)).toBe(true);
    expect(A.fails).toEqual([]);
    expect([...dav.files.keys()]).toEqual([folderFileName(await deviceId(A.d))]);
    expect(await titles(B.d), '対照群: B にはまだ無い').toEqual([]);
    expect(await B.sf.connectRemote(PLAIN)).toBe(true);
    expect(B.fails).toEqual([]);
    expect(await titles(B.d)).toEqual(['日本語のメモ']);
    await B.d.put('n2', 'B のメモ', 'b');
    await B.sf.syncNow(false);
    await A.sf.syncNow(false);
    expect(await titles(A.d)).toEqual(['B のメモ', '日本語のメモ']);
    const saved = A.store.map.get(A.d.cid)!;
    expect(saved.kind).toBe('webdav');
    expect(saved.handle).toBeNull();
    noSecret([JSON.stringify(saved)]);
    expect(JSON.stringify(saved), '記録に URL も置かない(鍵の保管にだけ)').not.toContain('dav.example.test');
    expect(await A.ks.config(A.d.cid)).toEqual({ kind: 'webdav', url: DAV_URL, encrypt: false });
    expect((await A.ks.open(A.d.cid))?.secret, 'ユーザー名の前後の空白は落とす').toEqual(SECRET);
    expect(A.sf.view()).toMatchObject({ kind: 'webdav', folderName: 'dav.example.test/dav/files/山田 太郎/pkc3', phase: 'idle' });
    noSecret([...A.says, ...A.fails, ...B.says, ...B.fails, JSON.stringify(A.sf.view())]);
    expect(A.says.join('\n')).toContain('WebDAV の保管先と同期しました');
  });

  it('🔴 既定で暗号化: 暗号化キーが無ければ平文で書かずに止まる / 置き場の暗号文に本文が無い / PC → iPhone の 1 発の引き継ぎで届く', async () => {
    const dav = fakeWebDav(SECRET);
    const A = await rig('PC', dav);
    await A.d.put('n1', 'メモ', NOTE_TEXT);
    expect(await A.sf.connectRemote(FORM)).toBe(true);
    expect(A.sf.view().phase).toBe('stopped');
    expect(A.fails).toContain(SYNC_E2E_SETUP_NOTE);
    expect([...dav.files.keys()], '平文で何も置かない').toEqual([]);
    // PC が暗号化キーを作る(置き場に束を置き、自分の端末に置く)
    const km = await createKeyMaterial(wc, PASS);
    const raw = new WebDavBox({ config: { kind: 'webdav', url: DAV_URL }, secret: SECRET, fetch: dav.fetch });
    expect((await new EncryptedBox({ inner: raw, crypto: wc, key: null }).ensureKeyring(km.keyring)).created).toBe(true);
    await A.ks.saveDataKey(A.d.cid, { keyId: km.keyring.keyId, key: km.dataKey });
    await A.sf.syncNow(true);
    expect(A.sf.view().phase).toBe('idle');
    const aDev = await deviceId(A.d);
    expect([...dav.files.keys()].sort(), '暗号化したファイルと keyring.json だけ').toEqual([encFileName(aDev), 'keyring.json'].sort());
    const stored = Buffer.from(dav.files.get(encFileName(aDev))!.body);
    expect(stored.includes(Buffer.from(NOTE_TEXT))).toBe(false);
    expect(stored.subarray(0, 8).toString()).toBe('PKC3E2E1');
    // 渡す側: 接続先 + 認証情報を開く(秘密はここだけ)
    const got = await A.sf.remoteSetupForTransfer();
    if ('problem' in got || got.webdav === undefined) throw new Error('WebDAV の設定を開けません');
    expect(got.webdav).toEqual({ url: DAV_URL, username: USER, password: PW, encrypt: true });
    const code = generatePasscode(wc);
    const text = packageToText(await sealSyncSetup(wc, { webdav: got.webdav, e2ePassphrase: PASS }, code));
    noSecret([text]);
    expect(text).not.toContain('dav.example.test');
    // 受け取る側(iPhone: 何も入れていない端末・フォルダを選べない)
    const B = await rig('iPhone', dav);
    expect(await titles(B.d), '対照群: まだ無い').toEqual([]);
    const r = await B.sf.adoptRemoteSetup(await openSyncSetupText(wc, text, code.toLowerCase()));
    expect(r).toEqual({ ok: true, text: '保管先に接続し、暗号化キーを開きました。同期を始めます' });
    expect(await titles(B.d)).toEqual(['メモ']);
    expect(B.sf.view()).toMatchObject({ kind: 'webdav', phase: 'idle' });
    expect((await B.ks.open(B.d.cid))?.secret).toEqual(SECRET);
    expect(await B.ks.openDataKey(B.d.cid), '暗号化キーを端末に置いた').not.toBeNull();
    expect(B.fails).toEqual([]);
    noSecret([JSON.stringify(B.store.map.get(B.d.cid)), ...B.says, ...B.fails, JSON.stringify(B.sf.view()), r.text, ...A.says]);
  });

  it('🔴 書く間に別の端末が同じファイルを書いた(412)── 上書きせずに止まり、相手の中身が残る', async () => {
    let race = false;
    const dav = fakeWebDav(SECRET, {
      beforePut: (name) => {
        if (race) dav.put(name, new TextEncoder().encode('他の端末の中身'));
      },
    });
    const A = await rig('A', dav);
    await A.d.put('n1', 'メモ', '1');
    await A.sf.connectRemote(PLAIN);
    const B = await rig('B', dav);
    await B.sf.connectRemote(PLAIN);
    await A.d.put('n1', 'メモ', '2');
    race = true;
    await A.sf.syncNow(true);
    race = false;
    const name = folderFileName(await deviceId(A.d));
    expect(new TextDecoder().decode(dav.files.get(name)!.body), '上書きしていない').toBe('他の端末の中身');
    expect(A.sf.view().phase).toBe('stopped');
    expect(A.fails.at(-1)).toContain('上書きしませんでした');
    noSecret(A.fails);
  });

  it('🔴 接続の確認は保存しない / パスワードが違えば何も保存せず、字に秘密を混ぜない / 欄の確かめ', async () => {
    const dav = fakeWebDav(SECRET);
    const A = await rig('A', dav);
    const ok = await A.sf.testRemote(PLAIN);
    expect(ok.ok).toBe(true);
    expect(await A.ks.config(A.d.cid), '確認だけでは保存しない').toBeNull();
    const wrong: SyncWebDavForm = { ...PLAIN, password: 'wrong-CANARY' };
    const bad = await A.sf.testRemote(wrong);
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain('ユーザー名かパスワードが違います');
    expect(await A.sf.connectRemote(wrong)).toBe(false);
    expect(await A.ks.config(A.d.cid)).toBeNull();
    expect(A.store.map.size).toBe(0);
    expect(A.sf.view().kind).toBeNull();
    noSecret([...A.says, ...A.fails, bad.text, ok.text]);
    expect((await A.sf.testRemote({ ...PLAIN, url: 'http://dav.example.test/x/' })).text).toContain('https://');
    expect((await A.sf.testRemote({ ...PLAIN, url: 'https://u:CANARY@dav.example.test/x/' })).text).not.toContain('CANARY');
    expect((await A.sf.testRemote({ ...PLAIN, password: '' })).text).toContain('ユーザー名とパスワードを入れてください');
    expect(dav.seen.filter((s) => s.url.startsWith('http://')), 'http の URL へは送らない').toEqual([]);
  });

  it('開き直すと鍵の保管から開いて回る / 「切断する」で認証情報を消し、サーバーのファイルは残す', async () => {
    const dav = fakeWebDav(SECRET);
    const A = await rig('A', dav);
    await A.d.put('n1', 'メモ', '1');
    await A.sf.connectRemote(PLAIN);
    const A2 = await rig('A', dav, { d: A.d, store: A.store, ks: A.ks });
    await A2.sf.boot();
    await A2.sf.syncNow(true);
    expect(A2.sf.view()).toMatchObject({ kind: 'webdav', phase: 'idle' });
    expect(A2.fails).toEqual([]);
    const files = [...dav.files.keys()];
    await A2.sf.stop();
    expect(await A2.ks.config(A.d.cid)).toBeNull();
    expect(A2.store.map.has(A.d.cid)).toBe(false);
    expect([...dav.files.keys()], 'サーバーのファイルは残す').toEqual(files);
    expect(A2.says.at(-1)).toContain('WebDAV の保管先との接続を外しました');
  });

  it('S3 から WebDAV へ切り替えると、S3 の認証情報は残さず、S3 のファイルは残す / 記録は最初から', async () => {
    const dav = fakeWebDav(SECRET);
    const s3 = fakeS3(S3_SECRET);
    const A = await rig('A', dav, { s3 });
    await A.d.put('n1', 'メモ', '1');
    expect(await A.sf.connectRemote(S3_FORM)).toBe(true);
    expect(A.sf.view().kind).toBe('s3');
    const s3Keys = [...s3.objects.keys()];
    expect(s3Keys.length).toBe(1);
    expect(await A.sf.connectRemote(PLAIN)).toBe(true);
    expect(A.sf.view().kind).toBe('webdav');
    expect((await A.ks.config(A.d.cid))?.kind).toBe('webdav');
    expect(JSON.stringify(await A.ks.open(A.d.cid)), 'S3 の秘密が残っていない').not.toContain('S3-CANARY');
    expect([...s3.objects.keys()], 'S3 のファイルは残す').toEqual(s3Keys);
    expect([...dav.files.keys()]).toEqual([folderFileName(await deviceId(A.d))]);
    expect(A.store.map.get(A.d.cid)?.kind).toBe('webdav');
  });
});
