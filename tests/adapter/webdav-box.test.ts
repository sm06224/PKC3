/** @vitest-environment node */
/**
 * 🔴 **WebDAV の保管先(`WebDavBox`)**(#2146 段 2)── 作り物の WebDAV サーバー(Basic 認証を `Buffer` で独立に検算)で、
 * 一覧・読む・書く(条件付き)・消す と、失敗の字(401 / 403 / 405 / CORS)に秘密を混ぜないことを見る。
 */
import { describe, expect, it } from 'vitest';
import { WebDavBox, WEBDAV_NETWORK_NOTE } from '../../src/adapter/platform/webdav-box';
import { BoxConflictError } from '../../src/adapter/platform/s3-box';
import { DAV_URL, fakeWebDav } from '../helpers/fake-webdav';

const SECRET = { username: '山田', password: 'パスワード-CANARY-77' };
const box = (dav: ReturnType<typeof fakeWebDav>, secret = SECRET): WebDavBox => new WebDavBox({ config: { kind: 'webdav', url: DAV_URL }, secret, fetch: dav.fetch });
const noSecret = (t: string): void => {
  for (const c of ['CANARY', SECRET.password, 'Basic ', '山田 太郎', 'dav.example.test']) expect(t, `字に ${c} が入った`).not.toContain(c);
};
const errOf = async (p: Promise<unknown>): Promise<Error> => {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('投げなかった');
};

describe('WebDavBox', () => {
  it('🔴 書く → 一覧 → 読む → 消す(直下のファイルだけ・名前を符号化・Basic 認証・Cookie を送らない)', async () => {
    const dav = fakeWebDav(SECRET);
    const b = box(dav);
    expect(b.label).toBe('dav.example.test/dav/files/山田 太郎/pkc3');
    const w = await b.write('pkc3-a.pkc3-diff.zip', new Blob(['hello']), null);
    expect(w).toEqual({ name: 'pkc3-a.pkc3-diff.zip', size: 5, mtime: 0, version: dav.files.get('pkc3-a.pkc3-diff.zip')!.etag });
    const put = dav.seen.find((s) => s.method === 'PUT')!;
    expect(put.url).toBe(`${DAV_URL}pkc3-a.pkc3-diff.zip`);
    expect(put.headers['if-none-match']).toBe('*');
    expect(put.headers['content-type']).toBe('application/zip');
    await b.write('keyring.json', new Blob(['{}']), null);
    const list = await b.list((n) => n !== 'keyring.json');
    expect(list.map((x) => x.name), '下のフォルダ・別のフォルダ・フォルダ自身・accept で外した物は入らない').toEqual(['pkc3-a.pkc3-diff.zip']);
    expect(list[0]!.version).toBe(w.version);
    expect(list[0]!.size).toBe(5);
    const pf = dav.seen.find((s) => s.method === 'PROPFIND')!;
    expect(pf.headers['depth']).toBe('1');
    expect(await (await b.read('pkc3-a.pkc3-diff.zip')).text()).toBe('hello');
    await b.remove('pkc3-a.pkc3-diff.zip');
    expect(dav.files.has('pkc3-a.pkc3-diff.zip')).toBe(false);
    await b.remove('pkc3-a.pkc3-diff.zip'); // 404 は成功扱い
    // 🔴 名前の符号化(空白・日本語・# ?)── 別の名前のファイルを触らない
    await b.write('メモ #1?.zip', new Blob(['x']), null);
    expect(dav.files.has('メモ #1?.zip')).toBe(true);
    expect(dav.seen.at(-1)!.url).toBe(`${DAV_URL}%E3%83%A1%E3%83%A2%20%231%3F.zip`);
    for (const s of dav.seen) expect(Buffer.from(s.headers['authorization']!.slice(6), 'base64').toString('utf8')).toBe('山田:パスワード-CANARY-77');
  });

  it('🔴 条件付き書き込み: 版が在れば If-Match、無ければ If-None-Match: * / 412 は上書きせずに BoxConflictError', async () => {
    const dav = fakeWebDav(SECRET);
    const b = box(dav);
    const first = await b.write('f.zip', new Blob(['1']), null);
    const second = await b.write('f.zip', new Blob(['22']), first);
    expect(dav.seen.at(-1)!.headers['if-match']).toBe(first.version);
    expect(dav.seen.at(-1)!.headers['if-none-match']).toBeUndefined();
    // 別の端末が書き換えた(版が古い)
    dav.put('f.zip', new TextEncoder().encode('他人'));
    const e = await errOf(b.write('f.zip', new Blob(['333']), second));
    expect(e).toBeInstanceOf(BoxConflictError);
    expect(new TextDecoder().decode(dav.files.get('f.zip')!.body), '上書きしていない').toBe('他人');
    // 控えが無いのに在る(その間に誰かが作った)
    const e2 = await errOf(b.write('f.zip', new Blob(['4']), null));
    expect(e2).toBeInstanceOf(BoxConflictError);
    noSecret(e.message);
  });

  it('ETag の見出しが CORS で見えなければ、書いたファイルを PROPFIND(Depth: 0)で読んで版にする', async () => {
    const dav = fakeWebDav(SECRET, { exposeEtag: false });
    const w = await box(dav).write('f.zip', new Blob(['abc']), null);
    expect(w.version).toBe(dav.files.get('f.zip')!.etag);
    expect(dav.seen.at(-1)).toMatchObject({ method: 'PROPFIND', headers: { depth: '0' } });
  });

  it.each(['D', 'd', ''])('PROPFIND の接頭辞「%s」でも一覧を読める', async (ns) => {
    const dav = fakeWebDav(SECRET, { ns });
    const b = box(dav);
    await b.write('a.zip', new Blob(['a']), null);
    expect((await b.list(() => true)).map((x) => x.name)).toEqual(['a.zip']);
  });

  it('🔴 失敗の字: 401(ユーザー名・パスワード)/ 403 / 404 / 405 / CORS ── 秘密も URL も混ぜない', async () => {
    const wrong = await errOf(box(fakeWebDav(SECRET), { username: '山田', password: 'wrong-CANARY' }).list(() => true));
    expect(wrong.name).toBe('NotAllowedError');
    expect(wrong.message).toContain('ユーザー名かパスワードが違います');
    expect(wrong.message).not.toContain('wrong-CANARY');
    const forbidden = await errOf(box(fakeWebDav(SECRET, { status: { PROPFIND: 403 } })).list(() => true));
    expect(forbidden.name).toBe('NotAllowedError');
    expect(forbidden.message).toContain('権限がありません');
    const missing = await errOf(box(fakeWebDav(SECRET, { status: { PROPFIND: 404 } })).list(() => true));
    expect(missing.name).toBe('NotFoundError');
    expect(missing.message).toContain('フォルダが見つかりません');
    const notDav = await errOf(box(fakeWebDav(SECRET, { status: { PROPFIND: 405 } })).list(() => true));
    expect(notDav.message).toContain('WebDAV のフォルダではない');
    const plain200 = await errOf(box(fakeWebDav(SECRET, { status: { PROPFIND: 200 } })).list(() => true));
    expect(plain200.message).toContain('WebDAV の一覧を返しません');
    const cors = await errOf(box(fakeWebDav(SECRET, { failFetch: true })).list(() => true));
    expect(cors.name).toBe('NetworkError');
    expect(cors.message).toContain(WEBDAV_NETWORK_NOTE);
    expect(cors.message).toContain('CORS');
    const readMissing = await errOf(box(fakeWebDav(SECRET)).read('none.zip'));
    expect(readMissing.name).toBe('NotFoundError');
    const putFail = await errOf(box(fakeWebDav(SECRET, { status: { PUT: 507 } })).write('a.zip', new Blob(['a']), null));
    expect(putFail.message).toContain('空き容量');
    for (const e of [wrong, forbidden, missing, notDav, plain200, cors, readMissing, putFail]) noSecret(e.message);
  });

  it('🔴 危ない名前では送らない(パストラバーサル)', async () => {
    const dav = fakeWebDav(SECRET);
    await expect(box(dav).read('../other.zip')).rejects.toThrow();
    await expect(box(dav).write('a/b.zip', new Blob(['x']), null)).rejects.toThrow();
    await expect(box(dav).remove('..')).rejects.toThrow();
    expect(dav.seen).toEqual([]);
  });
});

describe('WebDavBox(着地前レビュー)', () => {
  it('🔴 どの href もフォルダと合わない一覧(プロキシの書き換え)は 0 件と読まずに止める / 対照群: 合えば読む', async () => {
    const bad = fakeWebDav(SECRET, { hrefPrefix: '/proxy' });
    bad.put('pkc3-a.pkc3-diff.zip', new Uint8Array(3));
    const e = await errOf(box(bad).list(() => true));
    expect(e.message).toContain('入れた URL のフォルダと合いません');
    noSecret(e.message);
    const good = fakeWebDav(SECRET);
    good.put('pkc3-a.pkc3-diff.zip', new Uint8Array(3));
    expect((await box(good).list(() => true)).map((x) => x.name)).toEqual(['pkc3-a.pkc3-diff.zip']);
  });

  it('🔴 Cookie を送らない・転送に従わない(Authorization を別の宛先へ運ばない)', async () => {
    const dav = fakeWebDav(SECRET);
    await box(dav).write('a.zip', new Blob(['a']), null);
    await box(dav).list(() => true);
    expect(dav.seen.length).toBeGreaterThan(1);
    for (const s of dav.seen) expect([s.init.credentials, s.init.redirect, s.init.mode], s.method).toEqual(['omit', 'error', 'cors']);
  });
});
