/**
 * 🔴 **WebDAV の保管先の純関数**(#2146 段 2)── 設定の確かめ・PROPFIND の読み・Basic 認証の見出し・CORS の案内。
 * 期待値は固定の字(実装と同じ正規表現・ヘルパで作らない)か、node の `Buffer`(独立の base64)で突き合わせる。
 */
import { describe, expect, it } from 'vitest';
import {
  base64Encode,
  basicAuthHeader,
  isSafeWebDavName,
  normalizeWebDavConfig,
  parseWebDavPropfind,
  webdavConfigProblem,
  webdavCorsGuide,
  webdavFileUrl,
  webdavLabel,
  webdavSecretProblem,
} from '../../../src/features/sync/webdav';

const BASE = 'https://dav.example.test/dav/files/%E5%B1%B1%E7%94%B0/pkc3/';
const ok = (url: string): string | null => webdavConfigProblem(normalizeWebDavConfig({ url }));

describe('設定の確かめ・正規化', () => {
  it('末尾を / にそろえ、前後の空白を落とす / 暗号化は既定オン(省略)', () => {
    expect(normalizeWebDavConfig({ url: '  https://h.test/dav/pkc3 ' })).toEqual({ kind: 'webdav', url: 'https://h.test/dav/pkc3/' });
    expect(normalizeWebDavConfig({ url: 'https://h.test/dav/', encrypt: false })).toEqual({ kind: 'webdav', url: 'https://h.test/dav/', encrypt: false });
    expect(normalizeWebDavConfig({ url: 'https://h.test/dav/', encrypt: true })).toEqual({ kind: 'webdav', url: 'https://h.test/dav/' });
  });

  it('🔴 https:// だけ(手元の localhost / 127.0.0.1 は http を許す ── S3 と同じ)', () => {
    expect(ok('https://cloud.example.com/remote.php/dav/files/me/pkc3/')).toBeNull();
    expect(ok('http://cloud.example.com/dav/')).toBe('URL は https:// で始めてください');
    expect(ok('ftp://cloud.example.com/dav/')).toBe('URL は https:// で始めてください');
    expect(ok('http://localhost:8080/dav/')).toBeNull();
    expect(ok('http://127.0.0.1/dav/')).toBeNull();
    expect(ok('http://192.168.1.10/dav/')).toBe('URL は https:// で始めてください');
    expect(ok('')).toContain('URL の形が読めません');
    expect(ok('cloud.example.com/dav')).toContain('URL の形が読めません');
  });

  it('🔴 埋め込みの認証情報・クエリ・断片・.. を断り、理由の字に URL(秘密)を入れない', () => {
    const p = ok('https://alice:SECRET-canary@cloud.example.com/dav/');
    expect(p).toContain('ユーザー名やパスワードを入れないで');
    expect(p).not.toContain('SECRET-canary');
    expect(ok('https://alice@cloud.example.com/dav/')).toContain('ユーザー名やパスワード');
    expect(ok('https://cloud.example.com/dav/?token=x')).toContain('? や #');
    expect(ok('https://cloud.example.com/dav/#x')).toContain('? や #');
    expect(ok('https://cloud.example.com/dav/%2e%2e/etc/')).toContain('URL のフォルダの名前が読めません');
    expect(ok('https://cloud.example.com/dav/%2E%2E%2fb/')).toContain('符号化した /');
    expect(webdavConfigProblem({ kind: 'webdav', url: 'https://cloud.example.com/dav' })).toContain('末尾は /');
  });

  it('ユーザー名・パスワードの確かめ(空・: ・制御文字)', () => {
    expect(webdavSecretProblem({ username: 'me', password: 'p' })).toBeNull();
    expect(webdavSecretProblem({ username: '', password: 'p' })).toContain('入れてください');
    expect(webdavSecretProblem({ username: 'me', password: '' })).toContain('入れてください');
    expect(webdavSecretProblem({ username: 'a:b', password: 'p' })).toContain(':');
    expect(webdavSecretProblem({ username: 'me', password: 'a\nb' })).toContain('制御文字');
  });
});

describe('Basic 認証(UTF-8)', () => {
  it('🔴 日本語のパスワードでも壊れない(node の Buffer で独立に戻して突き合わせる)', () => {
    const h = basicAuthHeader({ username: '山田', password: 'パス:ワード🔑 x' });
    expect(h.startsWith('Basic ')).toBe(true);
    expect(Buffer.from(h.slice(6), 'base64').toString('utf8')).toBe('山田:パス:ワード🔑 x');
  });
  it('base64 は RFC 4648 の固定の値(パディング 0・1・2)', () => {
    const e = (s: string): string => base64Encode(new TextEncoder().encode(s));
    expect(e('')).toBe('');
    expect(e('f')).toBe('Zg==');
    expect(e('fo')).toBe('Zm8=');
    expect(e('foo')).toBe('Zm9v');
    expect(e('foobar')).toBe('Zm9vYmFy');
    expect(basicAuthHeader({ username: 'Aladdin', password: 'open sesame' })).toBe('Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==');
  });
});

/** PROPFIND の応答(接頭辞を差し替えられる)。 */
function multistatus(p: string, rs: string[]): string {
  const t = (n: string): string => (p === '' ? n : `${p}:${n}`);
  const decl = p === '' ? 'xmlns="DAV:"' : `xmlns:${p}="DAV:"`;
  return `<?xml version="1.0"?>\n<${t('multistatus')} ${decl}>\n${rs.map((r) => r.replace(/\{(\/?)([a-z]+)(\/?)\}/g, (_m, a: string, n: string, b: string) => `<${a}${t(n)}${b}>`)).join('\n')}\n</${t('multistatus')}>`;
}
const fileResp = (href: string, size: string, etag: string, date = 'Tue, 01 Dec 2026 10:00:00 GMT'): string =>
  `{response}{href}${href}{/href}{propstat}{prop}{resourcetype/}{getcontentlength}${size}{/getcontentlength}{getlastmodified}${date}{/getlastmodified}{getetag}${etag}{/getetag}{/prop}{status}HTTP/1.1 200 OK{/status}{/propstat}{/response}`;
const collResp = (href: string): string => `{response}{href}${href}{/href}{propstat}{prop}{resourcetype}{collection/}{/resourcetype}{/prop}{status}HTTP/1.1 200 OK{/status}{/propstat}{/response}`;

describe('🔴 PROPFIND の読み(RFC 4918 207)', () => {
  const rs = [
    collResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/'),
    collResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/sub/'),
    fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/pkc3-a.pkc3-diff.zip', '120', '&quot;e1&quot;'),
    fileResp('https://dav.example.test/dav/files/%E5%B1%B1%E7%94%B0/pkc3/keyring.json', '40', '"k1"'),
    // 符号化の違い(生の日本語)でも同じフォルダ
    fileResp('/dav/files/山田/pkc3/%E3%83%A1%E3%83%A2%20a.txt', '7', '"m1"'),
  ];
  for (const ns of ['D', 'd', 'dav', '']) {
    it(`接頭辞「${ns === '' ? '(既定の名前空間)' : ns}」でも直下のファイルだけを読む`, () => {
      const got = parseWebDavPropfind(multistatus(ns, rs), BASE);
      expect(got).toEqual([
        { name: 'pkc3-a.pkc3-diff.zip', size: 120, mtime: Date.UTC(2026, 11, 1, 10), version: '"e1"' },
        { name: 'keyring.json', size: 40, mtime: Date.UTC(2026, 11, 1, 10), version: '"k1"' },
        { name: 'メモ a.txt', size: 7, mtime: Date.UTC(2026, 11, 1, 10), version: '"m1"' },
      ]);
    });
  }

  it('🔴 パストラバーサル・別の場所・下のフォルダの中身・危ない名前は捨てる', () => {
    const bad = [
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/../other.zip', '1', '"1"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/%2E%2E', '1', '"2"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/a%2Fb.zip', '1', '"3"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/sub/x.zip', '1', '"4"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/other/x.zip', '1', '"5"'),
      fileResp('https://evil.example/dav/files/%E5%B1%B1%E7%94%B0/pkc3/x.zip', '1', '"6"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/a%5Cb.zip', '1', '"7"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/a%00b.zip', '1', '"8"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/%E0%A4%A', '1', '"9"'),
      fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/ok.zip', '3', '"ok"'),
    ];
    expect(parseWebDavPropfind(multistatus('D', bad), BASE).map((x) => x.name)).toEqual(['ok.zip']);
  });

  it('🔴 末尾に / の無い href で返る下のフォルダも、フォルダ(resourcetype の collection)として捨てる', () => {
    const rs = [collResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/sub'), fileResp('/dav/files/%E5%B1%B1%E7%94%B0/pkc3/ok.zip', '3', '"ok"')];
    for (const ns of ['D', '']) expect(parseWebDavPropfind(multistatus(ns, rs), BASE).map((x) => x.name), ns).toEqual(['ok.zip']);
  });

  it('属性が欠けても読む(大きさ 0・日時 0・版なし)/ 404 の propstat の値は使わない', () => {
    const r = `{response}{href}/dav/files/%E5%B1%B1%E7%94%B0/pkc3/x.zip{/href}{propstat}{prop}{resourcetype/}{getcontentlength}5{/getcontentlength}{/prop}{status}HTTP/1.1 200 OK{/status}{/propstat}{propstat}{prop}{getetag}"stale"{/getetag}{/prop}{status}HTTP/1.1 404 Not Found{/status}{/propstat}{/response}`;
    expect(parseWebDavPropfind(multistatus('d', [r]), BASE)).toEqual([{ name: 'x.zip', size: 5, mtime: 0 }]);
    expect(parseWebDavPropfind('<not-xml', BASE)).toEqual([]);
  });

  it('isSafeWebDavName / webdavFileUrl(名前を符号化する・危ない名前は投げる)', () => {
    expect(isSafeWebDavName('pkc3-a.pkc3-diff.zip')).toBe(true);
    for (const n of ['', '.', '..', 'a/b', 'a\\b', 'a\u0001b']) expect(isSafeWebDavName(n), n).toBe(false);
    expect(webdavFileUrl(BASE, 'メモ a#?.zip')).toBe(`${BASE}%E3%83%A1%E3%83%A2%20a%23%3F.zip`);
    expect(() => webdavFileUrl(BASE, '../x')).toThrow();
  });
});

describe('CORS の案内・画面の名前', () => {
  it('いまの場所・必要な方法・見出し・ETag を出す', () => {
    const g = webdavCorsGuide('https://notes.example.org');
    expect(g).toContain('Access-Control-Allow-Origin: https://notes.example.org');
    for (const m of ['PROPFIND', 'GET', 'PUT', 'DELETE', 'OPTIONS']) expect(g).toContain(m);
    for (const h of ['Authorization', 'Content-Type', 'Depth', 'If-Match', 'If-None-Match']) expect(g).toContain(h);
    expect(g).toContain('Access-Control-Expose-Headers: ETag');
  });
  it('webdavLabel はホスト + フォルダ(日本語を戻す)', () => {
    expect(webdavLabel(BASE)).toBe('dav.example.test/dav/files/山田/pkc3');
  });
});
