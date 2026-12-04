/** @vitest-environment node */
/**
 * 🔴 **AI ピア連携のチャネル(#2160 段 2)を、実物の worker の端末と作り物の S3 / WebDAV で、通常の同期と同時に通す**。
 *
 * 1 台の人の端末(H)に、同期の実体を 2 つ置く(`main.ts` と同じ形):
 * - 通常の同期: S3 の `pkc3/`、暗号化オン(keyring.json + `.enc` だけ)
 * - AI ピア連携: S3 の `pkc3-ai/`、暗号化オフ(既定)、共有範囲は選んだノートだけ、保存の名前は `aiChannelStorageKey(cid)`
 * AI は外部スクリプト視点で(zip と JSON だけで)`pkc3-ai/` に自分の差分を置く(`docs/ai-sync-peer.md` の手順)。
 *
 * 見る物(空振り防止: 届いた / 届かないは端末の DB と、置き場の bytes で見る):
 * - 通常の置き場には `.enc` と keyring.json だけ ── AI 用の平文は 1 バイトも混ざらない
 * - AI の置き場には選んだノートだけが平文で載り、選んでいないノートの字は 0 件 / 0 件選択の間は何も書かない
 * - AI から届いた差分は、`peerKind` が省略でも自動では取り込まず(LED は確認待ち)、確認(自己申告・初めて接続する相手)の後に取り込む
 *   → 取り込んだノートは通常の同期(暗号化)で別の端末へ届く
 * - 同じ S3 の置き場 / 同じ WebDAV の URL は、保存の前に断る(どちらの系統からも)。置き場の名前が違えば通る
 * - 「AI 連携をやめる」(接続を外す・使うをオフ)は、通常の同期の接続・暗号化キー・記録に触れない
 */
import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { EncryptedBox } from '../../src/adapter/platform/encrypted-box';
import { samePlace, SyncFolder, type SyncPlaceProbe, type SyncFolderSaved, type SyncFolderStore, type SyncRemoteDeps, type SyncRemoteForm, type SyncWebDavForm } from '../../src/adapter/platform/sync-folder';
import { S3Box, webSigCrypto } from '../../src/adapter/platform/s3-box';
import { WebDavBox } from '../../src/adapter/platform/webdav-box';
import { SyncKeystore, type S3BoxConfig, type S3BoxSecret, type WebDavBoxSecret } from '../../src/adapter/platform/sync-keystore';
import { SyncE2E } from '../../src/adapter/platform/sync-e2e';
import { applySyncDiff, buildSyncDiff } from '../../src/adapter/ui/actions/sync-diff';
import { readDiffZip } from '../../src/features/sync/diff-file';
import { createKeyMaterial, openDataKey, type E2ECrypto } from '../../src/features/sync/e2e-crypto';
import { encFileName, folderFileName } from '../../src/features/sync/sync-folder';
import {
  aiChannelStorageKey,
  aiScopeOverride,
  SYNC_AI_SAME_PLACE_REFUSAL,
  SYNC_PLACE_CHECK_FAILED,
  SYNC_NORMAL_SAME_PLACE_REFUSAL,
} from '../../src/features/sync/ai-channel';
import { REVIEW_FIRST_CONTACT_LINE } from '../../src/features/sync/sync-review';
import { SyncAiScopeStore } from '../../src/adapter/ui/render/sync-ai-scope-store';
import { SyncPeerStore } from '../../src/adapter/ui/render/sync-peers-store';
import { buildSyncIndicatorModel } from '../../src/adapter/ui/render/sync-indicator';
import { ZipWriter } from '../../src/features/export/zip-writer';
import { readZipDirectory, readZipText } from '../../src/features/import/zip-reader';
import { fakeS3, type FakeS3 } from '../helpers/fake-s3';
import { DAV_URL, fakeWebDav, type FakeDav } from '../helpers/fake-webdav';
import { memKeystoreBackend } from '../helpers/mem-keystore-backend';
import { spawnDevice, type SyncDevice } from '../helpers/sync-device';

const SECRET = { accessKeyId: 'AKIA-AI-CANARY', secretAccessKey: 'ai/CANARY+secret' };
const DAV_SECRET: WebDavBoxSecret = { username: '山田', password: 'パスワード-CANARY-pw-91' };
/** 通常の同期(既定で暗号化)。 */
const NORMAL: SyncRemoteForm = { endpoint: 'https://s3.example.test/', bucket: 'my notes', region: '', prefix: 'pkc3', ...SECRET };
/** AI ピア連携(別の置き場・暗号化オフ)。 */
const AI_FORM: SyncRemoteForm = { endpoint: 'https://s3.example.test/', bucket: 'my notes', region: '', prefix: 'pkc3-ai', ...SECRET, encrypt: false };
const PASS = 'パスフレーズ-CANARY-φ-7731';
const PRIVATE = '非公開の本文 PRIVATE-CANARY-5151';
const PUBLIC = 'AI に渡す本文 PUBLIC-CANARY-2626';
const AI_BODY = 'AI が書いた本文 AIBODY-CANARY-9090';
const AI_DEVICE = 'a1a1a1a1a1a1a1a1';
const wc: E2ECrypto = { subtle: webcrypto.subtle as SubtleCrypto, random: (n) => webcrypto.getRandomValues(new Uint8Array(n)) };

class MemStore implements SyncFolderStore {
  map = new Map<string, SyncFolderSaved>();
  marks = new Map<string, string>();
  async load(cid: string) {
    return (this.map.get(cid) as SyncFolderSaved | undefined) ?? null;
  }
  async save(cid: string, v: SyncFolderSaved) {
    this.map.set(cid, { ...structuredClone({ ...v, handle: null }), handle: v.handle });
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

interface Human {
  d: SyncDevice;
  ks: SyncKeystore;
  store: MemStore;
  normal: SyncFolder;
  ai: SyncFolder;
  aiOn: { v: boolean };
  scope: SyncAiScopeStore;
  peers: SyncPeerStore;
  fails: string[];
  aiFails: string[];
  aiSays: string[];
}

/**
 * 人の端末 1 台(`main.ts` の配線と同じ形 ── 同じ鍵の保管・同じ記録の置き場・同じ暗号化の口を、保存の名前で分けて使う)。
 * @param normalOn 端末間の同期を使うか(`false` = オフでも AI ピア連携だけ使える)
 */
async function human(name: string, s3: FakeS3, opts: { normalOn?: boolean; aiOn?: boolean; dav?: FakeDav } = {}): Promise<Human> {
  const d = await spawnDevice(name);
  devices.push(d);
  // ⚠ worker の同期の記録は、どちらかの系統が入なら入(`main.ts` の `syncWanted`)
  await d.request({ op: 'syncConfigure', enabled: true });
  d.enabled = opts.normalOn ?? true;
  const ks = new SyncKeystore(memKeystoreBackend());
  const store = new MemStore();
  const remote: SyncRemoteDeps = {
    unavailable: () => null,
    open: (cid) => ks.open(cid),
    save: (cid, c, sec) => ks.save(cid, c, sec),
    remove: (cid) => ks.remove(cid),
    box: (config, secret) =>
      config.kind === 'webdav'
        ? new WebDavBox({ config, secret: secret as WebDavBoxSecret, fetch: opts.dav!.fetch })
        : new S3Box({ config: config as S3BoxConfig, secret: secret as S3BoxSecret, crypto: webSigCrypto(), fetch: s3.fetch }),
  };
  const e2e = new SyncE2E({
    crypto: wc,
    keys: {
      load: async (cid) => {
        const v = await ks.openDataKey(cid);
        return v === null ? null : { keyId: v.keyId, key: v.key };
      },
      save: (cid, v) => ks.saveDataKey(cid, v),
      remove: (cid) => ks.removeDataKey(cid),
    },
  });
  const peers = new SyncPeerStore(null);
  const scope = new SyncAiScopeStore(null);
  const aiOn = { v: opts.aiOn ?? true };
  const fails: string[] = [];
  const aiFails: string[] = [];
  const aiSays: string[] = [];
  const device = async () => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string;
  const normalDeps = () => d.deps({ peers });
  const aiDeps = () =>
    d.deps({
      peers,
      enabled: () => aiOn.v,
      scope: () => aiScopeOverride(scope.scope()),
      addScopeLids: (lids) => void scope.add(lids),
    });
  const common = { remote, e2e, store, lock: null, device, onChange: () => undefined, setTimer: () => 0, clearTimer: () => undefined };
  // eslint-disable-next-line prefer-const
  let ai: SyncFolder;
  const normal = new SyncFolder({
    ...common,
    cid: () => d.cid,
    enabled: () => d.enabled,
    picker: null,
    build: (t) => buildSyncDiff(normalDeps(), t),
    apply: async (file, nm, auto) => {
      const diff = await readDiffZip(file);
      return { outcome: await applySyncDiff(normalDeps(), diff, nm, { auto, folder: true }), manifest: diff.manifest };
    },
    say: () => undefined,
    fail: (t) => void fails.push(t),
    guard: async (probe) => {
      const other = ai.currentPlace();
      return other !== null && (await samePlace(probe, other)) ? SYNC_NORMAL_SAME_PLACE_REFUSAL : null;
    },
  });
  ai = new SyncFolder({
    ...common,
    cid: () => aiChannelStorageKey(d.cid),
    enabled: () => aiOn.v,
    picker: null,
    build: (t) => buildSyncDiff(aiDeps(), t),
    apply: async (file, nm, auto) => {
      const diff = await readDiffZip(file);
      return { outcome: await applySyncDiff(aiDeps(), diff, nm, { auto, folder: true, channel: 'ai' }), manifest: diff.manifest };
    },
    say: (t) => void aiSays.push(t),
    fail: (t) => void aiFails.push(t),
    markScope: 'ai:',
    settingLabel: 'AI ピア連携を使う',
    guard: async (probe) => {
      const other = normal.currentPlace();
      return other !== null && (await samePlace(probe, other)) ? SYNC_AI_SAME_PLACE_REFUSAL : null;
    },
  });
  return { d, ks, store, normal, ai, aiOn, scope, peers, fails, aiFails, aiSays };
}

const rawBox = (s3: FakeS3, prefix = 'pkc3/'): S3Box =>
  new S3Box({ config: { kind: 's3', endpoint: 'https://s3.example.test', bucket: 'my notes', region: 'auto', prefix }, secret: SECRET, crypto: webSigCrypto(), fetch: s3.fetch });

/** 通常の同期の暗号化キーを作って束を置く(最初の端末)/ 束から開く(2 台目以降)。 */
async function provisionFirst(h: Human, s3: FakeS3): Promise<void> {
  const km = await createKeyMaterial(wc, PASS);
  await new EncryptedBox({ inner: rawBox(s3), crypto: wc, key: null }).ensureKeyring(km.keyring);
  await h.ks.saveDataKey(h.d.cid, { keyId: km.keyring.keyId, key: km.dataKey });
}
async function provisionNext(h: Human, s3: FakeS3): Promise<void> {
  const have = (await new EncryptedBox({ inner: rawBox(s3), crypto: wc, key: null }).loadKeyring())!;
  const k = await openDataKey(wc, have.keyring, { passphrase: PASS });
  await h.ks.saveDataKey(h.d.cid, { keyId: k.keyId, key: k.dataKey });
}

const titles = async (d: SyncDevice): Promise<string[]> => (await d.request({ op: 'listEntryMetas', cid: d.cid })).map((m) => m.title).sort();
const deviceId = async (d: SyncDevice): Promise<string> => (await d.request({ op: 'syncSnapshot', cid: d.cid, ensureDevice: true })).device as string;
const keysUnder = (s3: FakeS3, prefix: string): string[] => [...s3.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
const bytesHave = (s3: FakeS3, prefix: string, needle: string): number =>
  keysUnder(s3, prefix).filter((k) => Buffer.from(s3.objects.get(k)!.body).includes(Buffer.from(needle))).length;
/** zip の中身(展開した字)に、その字があるか(圧縮されていても見落とさない)。 */
async function zipText(blob: Blob): Promise<string> {
  const dir = await readZipDirectory(blob);
  const parts: string[] = [];
  for (const e of dir) parts.push(await readZipText(blob, e));
  return parts.join('\n');
}
const objectBlob = (s3: FakeS3, key: string): Blob => new Blob([s3.objects.get(key)!.body as Uint8Array<ArrayBuffer>]);

/**
 * 🔴 **外部スクリプト視点の AI**: 人の AI 用のファイルを読み、自分のファイルを zip と JSON だけで書く。
 * `kind` を渡さなければ `peerKind` を書かない(名乗りの省略 ── 旧版の fail-open を突く形)。
 */
async function aiScript(humanFile: Blob, edit: { add: { lid: string; title: string; body: string }[]; change: { lid: string; title: string; body: string }[]; seq: number; kind?: string }): Promise<Blob> {
  const dir = await readZipDirectory(humanFile);
  const text = async (n: string): Promise<string> => readZipText(humanFile, dir.find((e) => e.name === n)!);
  const hm = JSON.parse(await text('manifest.json')) as { device: string; cid: string; title: string };
  const hc = JSON.parse(await text('container.json')) as { fingerprints: Array<{ key: string; c: string; p?: string }> };
  const peerBase = edit.change.map((n) => hc.fingerprints.find((f) => f.key === n.lid)!);
  const manifest = {
    format: 'pkc3-diff',
    version: 3,
    scope: 'selective',
    exported_at: '2026-12-04T10:00:00.000Z',
    device: AI_DEVICE,
    seq: edit.seq,
    cid: hm.cid,
    title: hm.title,
    complete: false,
    pairs: { [hm.device]: hm.cid },
    ...(edit.kind === undefined ? {} : { peerKind: edit.kind }),
    peerLabel: 'Claude CLI',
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

function putObject(s3: FakeS3, key: string, bytes: Uint8Array): void {
  s3.objects.set(key, { body: bytes, etag: `etag-${key}-${String(bytes.byteLength)}`, mtime: new Date(Date.UTC(2026, 11, 4, 12)).toISOString() });
}

/** 通常(暗号化)を H と B で、AI(平文・別の置き場)を H だけで繋いだところ。 */
async function connected(): Promise<{ s3: FakeS3; H: Human; B: Human }> {
  const s3 = fakeS3(SECRET);
  const H = await human('H', s3);
  const B = await human('B', s3, { aiOn: false });
  await H.d.put('pub', '公開メモ', PUBLIC);
  await H.d.put('priv', '非公開メモ', PRIVATE);
  await provisionFirst(H, s3);
  expect(await H.normal.connectRemote(NORMAL)).toBe(true);
  await provisionNext(B, s3);
  expect(await B.normal.connectRemote(NORMAL)).toBe(true);
  await H.normal.syncNow(true);
  expect(H.fails).toEqual([]);
  expect(B.fails).toEqual([]);
  expect(await titles(B.d), '対照群: 通常の同期(暗号化)は届いている').toEqual(['公開メモ', '非公開メモ']);
  expect(await H.ai.connectRemote(AI_FORM)).toBe(true);
  expect(H.aiFails).toEqual([]);
  return { s3, H, B };
}

describe('AI ピア連携のチャネル(#2160 段 2)', () => {
  it('🔴 通常(暗号化)と AI(平文)が別の置き場で同時に回る / 通常の置き場は .enc だけ / AI には選んだノートだけ / 0 件の間は書かない', async () => {
    const { s3, H, B } = await connected();
    const hDev = await deviceId(H.d);
    const bDev = await deviceId(B.d);
    // ── 0 件選択の間は AI の置き場に何も書かない
    await H.ai.syncNow(true);
    expect(keysUnder(s3, 'pkc3-ai/'), '0 件選択の間に書いた').toEqual([]);
    expect(H.ai.view()).toMatchObject({ kind: 's3', phase: 'idle' });
    // ── 選んだノートだけを平文で書く
    H.scope.setShared('pub', true);
    await H.ai.syncNow(true);
    const aiKey = `pkc3-ai/${folderFileName(hDev)}`;
    expect(keysUnder(s3, 'pkc3-ai/'), 'AI の置き場は平文の差分ファイルだけ(keyring も .enc も無い)').toEqual([aiKey]);
    const aiText = await zipText(objectBlob(s3, aiKey));
    expect(aiText).toContain(PUBLIC);
    expect(aiText.includes(PRIVATE), '選んでいないノートの本文が AI の置き場に出た').toBe(false);
    expect(aiText.includes('非公開メモ'), '選んでいないノートの題名が AI の置き場に出た').toBe(false);
    expect(bytesHave(s3, 'pkc3-ai/', 'PRIVATE-CANARY'), '生の bytes にも 0 件').toBe(0);
    // ── 通常の置き場は暗号化した物だけ(AI 用の平文は 1 バイトも混ざらない)
    expect(keysUnder(s3, 'pkc3/')).toEqual([`pkc3/${encFileName(hDev)}`, `pkc3/${encFileName(bDev)}`, 'pkc3/keyring.json'].sort());
    for (const needle of ['PUBLIC-CANARY', 'PRIVATE-CANARY']) expect(bytesHave(s3, 'pkc3/', needle), `通常の置き場に平文(${needle})`).toBe(0);
    expect(keysUnder(s3, 'pkc3/').every((k) => k.endsWith('.enc') || k.endsWith('keyring.json')), '通常の置き場に平文のファイル').toBe(true);
    // ── 保存は系統ごとに独立(通常の接続・暗号化キーと、AI の接続は別の名前)
    expect(await H.ks.config(H.d.cid)).toMatchObject({ prefix: 'pkc3/' });
    expect((await H.ks.config(H.d.cid))?.encrypt, '通常の同期の暗号化が外れた').not.toBe(false);
    expect(H.normal.view().e2e.on, '通常の同期は暗号化したまま').toBe(true);
    expect(await H.ks.config(aiChannelStorageKey(H.d.cid))).toMatchObject({ prefix: 'pkc3-ai/', encrypt: false });
    expect(await H.ks.openDataKey(aiChannelStorageKey(H.d.cid)), 'AI の系統は通常の暗号化キーを持たない').toBeNull();
    expect(H.store.map.has(H.d.cid) && H.store.map.has(aiChannelStorageKey(H.d.cid)), '同期の記録は系統ごと').toBe(true);
    // ── 「すべてのノート」に切り替えると全件
    H.scope.setMode('all');
    await H.ai.syncNow(true);
    expect(await zipText(objectBlob(s3, aiKey))).toContain(PRIVATE);
  });

  it('🔴 AI から届いた差分は、名乗り(peerKind)が省略でも自動では取り込まない → LED は確認待ち → 確認(自己申告・初めての相手)して取り込む → 通常の同期(暗号化)で別の端末へ届く', async () => {
    const { s3, H, B } = await connected();
    H.scope.setShared('pub', true);
    await H.ai.syncNow(true);
    const hDev = await deviceId(H.d);
    const humanAi = objectBlob(s3, `pkc3-ai/${folderFileName(hDev)}`);
    const file = await aiScript(humanAi, { seq: 1, add: [{ lid: 'ai-1', title: 'AI の要約', body: AI_BODY }], change: [] });
    putObject(s3, `pkc3-ai/${folderFileName(AI_DEVICE)}`, new Uint8Array(await file.arrayBuffer()));
    // ── 自動の回: 取り込まない(名乗りが省略でも)
    await H.ai.syncNow(false);
    expect(H.aiFails).toEqual([]);
    expect(await titles(H.d), '自動の回で取り込んだ(fail-open)').toEqual(['公開メモ', '非公開メモ']);
    expect(H.d.confirms).toEqual([]);
    expect(H.ai.view().pending).toBe(1);
    const led = buildSyncIndicatorModel(H.ai.view(), H.ai.statusInput(), H.ai.quickActionsAvailable(), { channel: 'ai', enabled: true });
    expect(led.indicator.tone).toBe('pending');
    expect(led.indicator.srText).toBe('AI 連携: 確認待ち 1 件');
    // 対照群: 通常の LED は確認待ちにならない
    expect(buildSyncIndicatorModel(H.normal.view(), H.normal.statusInput(), true).indicator.tone).toBe('ok');
    // ── 手で同期: 確認(自己申告・初めて接続する相手)してから取り込む
    await H.ai.syncNow(true);
    const ask = H.d.confirms.at(-1) ?? '';
    expect(ask).toContain('AI ピア「Claude CLI」(自己申告・端末 a1a1a1a1)から届いた変更を取り込みますか?');
    expect(ask.split('\n')[1]).toBe(REVIEW_FIRST_CONTACT_LINE);
    expect(await titles(H.d)).toEqual(['AI の要約', '公開メモ', '非公開メモ']);
    expect(H.ai.view().pending).toBe(0);
    expect(buildSyncIndicatorModel(H.ai.view(), H.ai.statusInput(), true, { channel: 'ai', enabled: true }).indicator.tone).toBe('ok');
    // 届いたノートは AI の共有範囲へ加わる(通常の同期の範囲は動かさない)
    expect(H.scope.scope().lids).toContain('ai-1');
    const snap = await H.d.request({ op: 'syncSnapshot', cid: H.d.cid, ensureDevice: true });
    expect(snap.selective.mode, '通常の同期の範囲が変わった').toBe('all');
    // ── 取り込んだノートは、通常の同期(暗号化)で別の端末へ届く
    await H.normal.syncNow(true);
    await B.normal.syncNow(true);
    expect(await titles(B.d)).toEqual(['AI の要約', '公開メモ', '非公開メモ']);
    expect(bytesHave(s3, 'pkc3/', 'AIBODY-CANARY'), '通常の置き場に AI の本文が平文で出た').toBe(0);
    // ── 2 回目の差分は「初めて」と言わない
    const file2 = await aiScript(objectBlob(s3, `pkc3-ai/${folderFileName(hDev)}`), { seq: 2, add: [{ lid: 'ai-2', title: 'AI の 2 本目', body: '2' }], change: [] });
    putObject(s3, `pkc3-ai/${folderFileName(AI_DEVICE)}`, new Uint8Array(await file2.arrayBuffer()));
    await H.ai.syncNow(true);
    expect(H.d.confirms.at(-1)).not.toContain('初めて接続する相手');
  });

  it('🔴 同じ S3 の置き場は保存の前に断る(どちらの系統からも)/ 置き場の名前が違えば通る', async () => {
    const s3 = fakeS3(SECRET);
    const H = await human('H', s3);
    await provisionFirst(H, s3);
    expect(await H.normal.connectRemote(NORMAL)).toBe(true);
    // AI を通常と同じ置き場へ(書き方の揺れ ── 末尾の / や空白 ── も同じ物として断る)
    expect(await H.ai.connectRemote({ ...AI_FORM, prefix: ' pkc3/ ' })).toBe(false);
    expect(H.aiFails.at(-1)).toBe(SYNC_AI_SAME_PLACE_REFUSAL);
    // 設定の結果の欄にも理由を出す(読んだら消える ── 次の失敗に古い理由を出さない)
    expect(H.ai.takePlaceRefusal()).toBe(SYNC_AI_SAME_PLACE_REFUSAL);
    expect(H.ai.takePlaceRefusal()).toBeNull();
    expect(await H.ks.config(aiChannelStorageKey(H.d.cid)), '断ったのに AI の接続を保存した').toBeNull();
    expect(H.ai.view().kind).toBeNull();
    expect(keysUnder(s3, 'pkc3/').every((k) => k.endsWith('.enc') || k.endsWith('keyring.json'))).toBe(true);
    // 確かめるボタンも断る(何も保存しない)
    expect((await H.ai.testRemote({ ...AI_FORM, prefix: 'pkc3' })).ok).toBe(false);
    // 置き場の名前が違えば通る
    expect(await H.ai.connectRemote(AI_FORM)).toBe(true);
    expect(H.ai.takePlaceRefusal(), '通った接続に断りの理由が残る').toBeNull();
    // 🔴 fail-closed: 見比べに失敗したら通さない(何も保存しない)── 着地前レビュー should-fix 2
    await H.ai.stop();
    (H.ai as unknown as { deps: { guard: () => Promise<string | null> } }).deps.guard = () => Promise.reject(new Error('見比べに失敗'));
    expect(await H.ai.connectRemote(AI_FORM)).toBe(false);
    expect(H.ai.takePlaceRefusal()).toBe(SYNC_PLACE_CHECK_FAILED);
    expect(await H.ks.config(aiChannelStorageKey(H.d.cid)), '確かめられないまま AI の接続を保存した').toBeNull();
    (H.ai as unknown as { deps: { guard: (p: SyncPlaceProbe) => Promise<string | null> } }).deps.guard = async (probe) => {
      const other = H.normal.currentPlace();
      return other !== null && (await samePlace(probe, other)) ? SYNC_AI_SAME_PLACE_REFUSAL : null;
    };
    expect(await H.ai.connectRemote(AI_FORM), '門を戻せば繋がる').toBe(true);
    // 逆向き: 通常の同期を AI の置き場へ替えようとしたら断る(いまの通常の接続はそのまま)
    expect(await H.normal.connectRemote({ ...NORMAL, prefix: 'pkc3-ai' })).toBe(false);
    expect(H.fails.at(-1)).toBe(SYNC_NORMAL_SAME_PLACE_REFUSAL);
    expect(await H.ks.config(H.d.cid)).toMatchObject({ prefix: 'pkc3/' });
  });

  it('🔴 同じ WebDAV の URL は保存の前に断る(どちらの系統からも)', async () => {
    const s3 = fakeS3(SECRET);
    const dav = fakeWebDav(DAV_SECRET);
    const H = await human('H', s3, { dav });
    const DAV: SyncWebDavForm = { kind: 'webdav', url: DAV_URL, ...DAV_SECRET, encrypt: false };
    expect(await H.ai.connectRemote(DAV)).toBe(true);
    // 末尾の / の有無は同じ物
    expect(await H.normal.connectRemote({ ...DAV, url: DAV_URL.replace(/\/$/, '') })).toBe(false);
    expect(H.fails.at(-1)).toBe(SYNC_NORMAL_SAME_PLACE_REFUSAL);
    expect(await H.ks.config(H.d.cid), '断ったのに通常の接続を保存した').toBeNull();
    expect(H.normal.view().kind).toBeNull();
  });

  it('🔴 端末間の同期がオフでも、AI ピア連携だけで使える(通常の同期は回らない)', async () => {
    const s3 = fakeS3(SECRET);
    const H = await human('H', s3, { normalOn: false });
    await H.d.put('pub', '公開メモ', PUBLIC);
    H.scope.setShared('pub', true);
    expect(await H.normal.connectRemote(NORMAL), '対照群: 通常の同期はオフなので繋がない').toBe(false);
    expect(await H.ai.connectRemote(AI_FORM), H.aiFails.join('/')).toBe(true);
    expect(H.aiFails).toEqual([]);
    expect(keysUnder(s3, 'pkc3-ai/').length).toBe(1);
    expect(keysUnder(s3, 'pkc3/')).toEqual([]);
  });

  it('🔴 「AI 連携をやめる」(接続を外し、使うをオフ)は、通常の同期の接続・暗号化キー・記録に触れない / AI の LED が消える', async () => {
    const { H, B } = await connected();
    H.scope.setShared('pub', true);
    await H.ai.syncNow(true);
    const normalKey = await H.ks.openDataKey(H.d.cid);
    const normalRecord = JSON.stringify(H.store.map.get(H.d.cid));
    // やめる(main.ts の stopAll と同じ順)
    await H.ai.stop();
    H.aiOn.v = false;
    await H.ai.onEnabledChanged();
    expect(H.ai.view()).toMatchObject({ kind: null, phase: 'off' });
    expect(await H.ks.config(aiChannelStorageKey(H.d.cid)), 'AI の認証情報が残った').toBeNull();
    expect(H.store.map.has(aiChannelStorageKey(H.d.cid))).toBe(false);
    // 通常の同期はそのまま
    expect(await H.ks.config(H.d.cid)).toMatchObject({ prefix: 'pkc3/' });
    expect((await H.ks.config(H.d.cid))?.encrypt, '通常の同期の暗号化が外れた').not.toBe(false);
    expect(H.normal.view().e2e.on, '通常の同期は暗号化したまま').toBe(true);
    expect(await H.ks.openDataKey(H.d.cid)).toEqual(normalKey);
    expect(JSON.stringify(H.store.map.get(H.d.cid))).toBe(normalRecord);
    expect(H.normal.view()).toMatchObject({ kind: 's3', phase: 'idle' });
    // AI の LED は消える(通常の LED は出たまま)
    expect(buildSyncIndicatorModel(H.ai.view(), H.ai.statusInput(), H.ai.quickActionsAvailable(), { channel: 'ai', enabled: false }).visible).toBe(false);
    expect(buildSyncIndicatorModel(H.normal.view(), H.normal.statusInput(), true).visible).toBe(true);
    // 通常の同期は回り続ける
    await H.d.put('n3', 'やめた後のメモ', 'x');
    await H.normal.syncNow(true);
    await B.normal.syncNow(true);
    expect(await titles(B.d)).toContain('やめた後のメモ');
    // ノートは消えない
    expect(await titles(H.d)).toEqual(['やめた後のメモ', '公開メモ', '非公開メモ']);
  });
});
