/** @vitest-environment node */
/**
 * 🔴 **同期の見え方(#2151)を、実物の worker の端末 2 台と作り物の S3 で通す**。
 *
 * 見る物:
 * - 同期の回のあと `view()` に、保管先のサイズ(`totalBytes` = 保管先の実物の合計)・自分の内訳(`ownStats`)・相手のファイル
 *   (`remoteFiles`)・直近の同期の記録(`history`)が入る
 * - 「接続を外す」で前の接続先のサイズ・内訳を捨てる
 * - 🔴 失敗の記録に秘密(認証情報・URL の署名)が混ざらない(エラーの字には入っていても、記録には決まった言葉だけ)
 * - `statusLine()` が 同期中 / 同期済み(時刻)/ 確認待ち / 止まっている を言い分ける
 * - 何も起きない自動の回は記録を積まない / 記録は 20 件まで
 */
import { afterEach, describe, expect, it } from 'vitest';
import { applySyncDiff, buildSyncDiff, type ApplyOutcome } from '../../src/adapter/ui/actions/sync-diff';
import { readDiffZip } from '../../src/features/sync/diff-file';
import { SyncFolder, type SyncFolderSaved, type SyncFolderStore, type SyncRemoteDeps, type SyncRemoteForm } from '../../src/adapter/platform/sync-folder';
import { S3Box, webSigCrypto } from '../../src/adapter/platform/s3-box';
import { SyncKeystore, type S3BoxConfig, type S3BoxSecret } from '../../src/adapter/platform/sync-keystore';
import { SyncHistoryStore } from '../../src/adapter/ui/render/sync-history-store';
import { SYNC_HISTORY_KEY, SYNC_HISTORY_MAX, SYNC_STATUS_RUNNING, SYNC_STATUS_STOPPED } from '../../src/features/sync/sync-visibility';
import { memKeystoreBackend } from '../helpers/mem-keystore-backend';
import { fakeS3, type FakeS3 } from '../helpers/fake-s3';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

const KEY_ID = 'AKIA-VIS-CANARY-31';
const SECRET_KEY = 'vis/SECRET+canary=Kq7';
const SECRET = { accessKeyId: KEY_ID, secretAccessKey: SECRET_KEY };
const FORM: SyncRemoteForm = { endpoint: 'https://s3.example.test/', bucket: 'my notes', region: '', prefix: 'pkc3', accessKeyId: KEY_ID, secretAccessKey: SECRET_KEY, encrypt: false };
/** 失敗の字に混ぜる「署名入りの URL」(記録に残ってはいけない)。 */
const LEAKY_URL = 'https://s3.example.test/pkc3/x?X-Amz-Signature=CANARYSIG123&X-Amz-Credential=AKIA-VIS-CANARY-31';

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
  async getMark() {
    return null;
  }
  async setMark() {}
}

/** 保管先の読み書き(`broken` を立てると、署名入りの URL を含むエラーで落ちる)。 */
function remoteDeps(s3: FakeS3, ctl: { broken: boolean }): SyncRemoteDeps {
  const ks = new SyncKeystore(memKeystoreBackend());
  const fetch: typeof s3.fetch = async (...a) => {
    if (ctl.broken) throw new Error(`network down: ${LEAKY_URL}`);
    return s3.fetch(...a);
  };
  return {
    unavailable: () => null,
    open: (cid) => ks.open(cid),
    save: (cid, c, sec) => ks.save(cid, c, sec),
    remove: (cid) => ks.remove(cid),
    box: (config, secret) => new S3Box({ config: config as S3BoxConfig, secret: secret as S3BoxSecret, crypto: webSigCrypto(), fetch }),
  };
}

const memStorage = (): Pick<Storage, 'getItem' | 'setItem'> & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
};

interface Rig {
  d: SyncDevice;
  sf: SyncFolder;
  ctl: { broken: boolean; hold: boolean; leak: boolean; gate: { entered: () => void; wait: Promise<void> } | null };
  storage: ReturnType<typeof memStorage>;
  history: SyncHistoryStore;
  lines: string[];
  fails: string[];
}

const devices: SyncDevice[] = [];
afterEach(async () => {
  for (const d of devices.splice(0)) await d.close().catch(() => undefined);
});

async function rig(name: string, s3: FakeS3): Promise<Rig> {
  const d = await spawnDevice(name);
  devices.push(d);
  await d.setEnabled(true);
  const ctl: Rig['ctl'] = { broken: false, hold: false, leak: false, gate: null };
  const storage = memStorage();
  const history = new SyncHistoryStore(storage);
  const lines: string[] = [];
  const fails: string[] = [];
  let minute = 0;
  const sf: SyncFolder = new SyncFolder({
    cid: () => d.cid,
    enabled: () => d.enabled,
    picker: null,
    remote: remoteDeps(s3, ctl),
    store: new MemStore(),
    lock: null,
    device: async () => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string,
    build: async (t) => {
      // `leak` = 失敗の字に署名入りの URL を含めて落ちる(記録に残ってはいけない)
      // `gate` = 書き出しの途中で止めて待つ(その間に接続を外す)
      if (ctl.gate !== null) {
        ctl.gate.entered();
        await ctl.gate.wait;
      }
      if (ctl.leak) throw new Error(`build failed: ${LEAKY_URL}`);
      return buildSyncDiff(d.deps(), t);
    },
    apply: async (file, nm, auto) => {
      const diff = await readDiffZip(file);
      // `hold` = 相手を確認待ちにする(AI ピアなど、毎回確認する相手の代わり)
      if (ctl.hold) return { outcome: { ok: false, count: 0, pending: 'pair', needFull: false, changed: 0, conflicts: 0 } satisfies ApplyOutcome, manifest: diff.manifest };
      return { outcome: await applySyncDiff(d.deps(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
    },
    say: () => undefined,
    fail: (t) => void fails.push(t),
    onChange: () => void lines.push(sf.statusLine()),
    setTimer: () => 0,
    clearTimer: () => undefined,
    // 回ごとに 1 分ずつ進める(記録の時刻が並ぶように)
    now: () => new Date(Date.UTC(2026, 11, 2, 0, minute++)),
    history,
  });
  return { d, sf, ctl, storage, history, lines, fails };
}

const deviceId = async (d: SyncDevice): Promise<string> => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string;
const s3Total = (s3: FakeS3): number => [...s3.objects.values()].reduce((a, o) => a + o.body.byteLength, 0);

describe('同期の見え方(#2151)', () => {
  it('🔴 回のあと view() にサイズ・内訳・相手のファイル・記録が入り、「接続を外す」で前の接続先のサイズ・内訳を捨てる', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3);
    const B = await rig('B', s3);
    await A.d.put('n1', '日本語のメモ', '本文その 1');
    await A.d.put('n2', '二つ目', '本文その 2');
    // 対照群: 接続する前は何も分からない
    expect(A.sf.view()).toMatchObject({ ownStats: null, ownBytes: null, remoteFiles: [], totalBytes: null, history: [] });
    expect(await A.sf.connectRemote(FORM)).toBe(true);
    // 自分の内訳(最初に書いた回 = 全件・ノート 2 件)
    const first = A.sf.view().ownStats;
    expect(first).toMatchObject({ notes: 2, assets: 0, assetBytes: 0, complete: true, selective: false, encrypted: false });
    expect(await B.sf.connectRemote(FORM)).toBe(true);
    await A.d.put('n3', '三つ目', '本文その 3');
    await A.sf.syncNow(true);
    const v = A.sf.view();
    expect(v.ownStats, '書いた回のたびに内訳を取り直す').not.toEqual(first);
    const aId = await deviceId(A.d);
    const aKey = [...s3.objects.keys()].find((k) => k.includes(aId));
    expect(aKey, 'A のファイルが保管先に在る').toBeDefined();
    expect(v.ownStats!.bytes, '自分のファイルの大きさ = 保管先の実物').toBe(s3.objects.get(aKey!)!.body.byteLength);
    // 相手のファイル(B)と合計
    expect(v.remoteFiles).toEqual([{ device: await deviceId(B.d), bytes: expect.any(Number), encrypted: false, pending: false }]);
    expect(v.remoteFiles[0]!.bytes).toBeGreaterThan(0);
    expect(v.totalBytes, '合計 = 保管先の実物の合計').toBe(s3Total(s3));
    // 記録(新しい順。手で押した回が入る)
    expect(v.history.length).toBeGreaterThanOrEqual(2);
    expect(v.history[0]).toMatchObject({ kind: 's3', manual: true, ok: true });
    expect(Date.parse(v.history[0]!.at)).toBeGreaterThan(Date.parse(v.history[1]!.at));
    expect(A.storage.map.get(SYNC_HISTORY_KEY), '端末ローカルに保存した').toBeDefined();
    // 🔴 接続を外す → 前の接続先のサイズ・内訳を捨てる(記録は端末の事実なので残る)
    await A.sf.stop();
    expect(A.sf.view()).toMatchObject({ ownStats: null, ownBytes: null, remoteFiles: [], totalBytes: null });
    expect(A.sf.view().history.length).toBe(v.history.length);
    expect(A.sf.statusLine(), '未接続は出さない').toBe('');
  });

  it('🔴 別の接続先(置き場)へ替えたら、前の接続先のサイズ・内訳・最終同期の時刻を捨てる / 保管先の合計は回のあとの実物と一致する', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3);
    const B = await rig('B', s3);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.connectRemote(FORM);
    await B.sf.connectRemote(FORM);
    await A.d.put('n1', 'メモ', '直した');
    await A.sf.syncNow(true);
    expect(A.sf.view().totalBytes, '合計 = 回のあとの保管先の実物').toBe(s3Total(s3));
    expect(A.sf.view().ownBytes).toBe(A.sf.view().ownStats!.bytes);
    expect(A.sf.statusLine()).toMatch(/^端末間の同期 \d\d:\d\d$/);
    // 別の置き場へ(最初の同期はまだ)
    expect(await A.sf.connectRemote({ ...FORM, prefix: 'other' }, { firstSync: false })).toBe(true);
    expect(A.sf.view()).toMatchObject({ ownStats: null, ownBytes: null, remoteFiles: [], totalBytes: null, lastAt: null });
    expect(A.sf.statusLine(), '替えた直後に前の接続先の時刻を言った').toBe('端末間の同期: 待機中');
  });

  it('🔴 statusLine: 同期中 → 同期済み(時刻)/ 確認待ち(件数が時刻より先)/ 止まっている', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3);
    const B = await rig('B', s3);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.connectRemote(FORM);
    await B.d.put('n2', 'B のメモ', 'b');
    await B.sf.connectRemote(FORM);
    A.lines.length = 0;
    await A.sf.syncNow(true);
    expect(A.lines, '回の途中は「同期しています」').toContain(SYNC_STATUS_RUNNING);
    expect(A.sf.statusLine()).toMatch(/^端末間の同期 \d\d:\d\d$/);
    // 確認待ち(B の変更が届いた・確認が要る)
    await B.d.put('n2', 'B のメモ', 'b を直した');
    await B.sf.syncNow(true);
    A.ctl.hold = true;
    await A.sf.syncNow(false);
    expect(A.sf.view().pending).toBe(1);
    expect(A.sf.statusLine(), '確認待ちは時刻より先に言う').toBe('端末間の同期: 確認待ち 1 件');
    expect(A.sf.view().remoteFiles[0]!.pending).toBe(true);
    // 止まっている(保管先に届かない)
    A.ctl.hold = false;
    A.ctl.broken = true;
    await A.sf.syncNow(true);
    expect(A.sf.view().phase).toBe('stopped');
    expect(A.sf.statusLine()).toBe(SYNC_STATUS_STOPPED);
  });

  it('🔴 失敗の記録に秘密(認証情報・署名入りの URL)が混ざらない ── エラーの字には入っていても、記録は決まった言葉だけ', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.connectRemote(FORM);
    A.ctl.leak = true;
    await A.d.put('n1', 'メモ', '直した');
    await A.sf.syncNow(true);
    // 対照群: 画面に出すエラーの字には URL が入っている(= 記録から落とした効き目が見える)
    expect(A.fails.join('\n')).toContain('CANARYSIG123');
    const h = A.sf.view().history;
    expect(h[0]).toMatchObject({ ok: false, manual: true, note: '同期に失敗しました' });
    const saved = A.storage.map.get(SYNC_HISTORY_KEY) ?? '';
    for (const c of [KEY_ID, SECRET_KEY, 'CANARY', 'X-Amz', 'https://', 's3.example.test']) {
      expect(saved, `記録に ${c} が入った`).not.toContain(c);
      expect(JSON.stringify(h), `view の記録に ${c} が入った`).not.toContain(c);
    }
  });

  it('🔴 回の途中で接続を外したら、その回の失敗を記録しない(前の接続先の結果を残さない)', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.connectRemote(FORM);
    const before = A.sf.view().history.length;
    await A.d.put('n1', 'メモ', '直した');
    let entered!: () => void;
    const inBuild = new Promise<void>((r) => (entered = r));
    let release!: () => void;
    A.ctl.gate = { entered, wait: new Promise<void>((r) => (release = r)) };
    A.ctl.leak = true;
    const round = A.sf.syncNow(true);
    await inBuild;
    const stopping = A.sf.stop();
    A.ctl.gate = null;
    release();
    await round;
    await stopping;
    expect(A.fails.join('\n'), '対照群: その回は失敗している').toContain('CANARYSIG123');
    expect(A.sf.view().history.length, '外した後に古い回の失敗が積まれた').toBe(before);
  });

  it('何も起きない自動の回は積まない / 記録は 20 件まで(新しい順)', async () => {
    const s3 = fakeS3(SECRET);
    const A = await rig('A', s3);
    await A.d.put('n1', 'メモ', '本文');
    await A.sf.connectRemote(FORM);
    const before = A.sf.view().history.length;
    await A.sf.syncNow(false);
    await A.sf.syncNow(false);
    expect(A.sf.view().history.length, '何も起きない自動の回で記録が増えた').toBe(before);
    for (let i = 0; i < SYNC_HISTORY_MAX + 5; i++) await A.sf.syncNow(true);
    const h = A.sf.view().history;
    expect(h.length).toBe(SYNC_HISTORY_MAX);
    for (let i = 1; i < h.length; i++) expect(Date.parse(h[i - 1]!.at)).toBeGreaterThan(Date.parse(h[i]!.at));
  });
});
