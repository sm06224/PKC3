/**
 * 作り物の WebDAV サーバー(メモリの中・ETag・条件付き書き込み・PROPFIND の 207)。
 * 🔴 Basic 認証は **node の `Buffer` で独立に**戻して突き合わせる(実装の `basicAuthHeader` を呼ばない ── 期待値を実装と同じ盲点で作らない)。
 * - フォルダの URL は日本語と空白を含む(`/dav/files/山田 太郎/pkc3/`)── パスの符号化を常に通す。
 * - PROPFIND の応答には、フォルダ自身・下のフォルダ・別のフォルダのファイルも混ぜる(直下のファイルだけを読むかを試す)。
 */
export interface DavSeen {
  method: string;
  url: string;
  headers: Record<string, string>;
  init: RequestInit;
}

export const DAV_ORIGIN = 'https://dav.example.test';
export const DAV_PATH = '/dav/files/山田 太郎/pkc3/';
export const DAV_URL = `${DAV_ORIGIN}${DAV_PATH}`;

export type FakeDav = ReturnType<typeof fakeWebDav>;

const enc = (p: string): string => p.split('/').map((s) => encodeURIComponent(s)).join('/');

export function fakeWebDav(
  secret: { username: string; password: string },
  opts: {
    /** PROPFIND の応答の名前空間の接頭辞(`D` / `d` / `` = 既定の名前空間)。 */
    ns?: string;
    /** PUT の応答に ETag の見出しを付けるか(CORS で見えないサーバーの代わり)。 */
    exposeEtag?: boolean;
    /** fetch そのものが落ちる(CORS の拒否・繋がらない)。 */
    failFetch?: boolean;
    /** PUT の直前に呼ぶ(書く間に別の端末が書いた、を作る)。 */
    beforePut?: (name: string) => void;
    /** PROPFIND の href の接頭辞を書き換える(リバースプロキシの書き換えの代わり)。 */
    hrefPrefix?: string;
    /** 状態コードを決め打ちで返す(方法ごと)。 */
    status?: Partial<Record<string, number>>;
  } = {},
) {
  const files = new Map<string, { body: Uint8Array; etag: string; mtime: number }>();
  const seen: DavSeen[] = [];
  let n = 0;
  const ns = opts.ns ?? 'D';
  const t = (name: string): string => (ns === '' ? name : `${ns}:${name}`);
  const nsDecl = ns === '' ? 'xmlns="DAV:"' : `xmlns:${ns}="DAV:"`;
  const put = (name: string, body: Uint8Array): string => {
    n += 1;
    const etag = `"e${String(n)}-${String(body.byteLength)}"`;
    files.set(name, { body, etag, mtime: 1_700_000_000_000 + n * 1000 });
    return etag;
  };
  const authOk = (h: Record<string, string>): boolean => {
    const m = /^Basic (.+)$/.exec(h['authorization'] ?? '');
    if (m === null) return false;
    return Buffer.from(m[1]!, 'base64').toString('utf8') === `${secret.username}:${secret.password}`;
  };
  const response = (href: string, props: string): string => `<${t('response')}><${t('href')}>${opts.hrefPrefix ?? ''}${href}</${t('href')}><${t('propstat')}><${t('prop')}>${props}</${t('prop')}><${t('status')}>HTTP/1.1 200 OK</${t('status')}></${t('propstat')}></${t('response')}>`;
  const fileProps = (f: { body: Uint8Array; etag: string; mtime: number }): string =>
    `<${t('resourcetype')}/><${t('getcontentlength')}>${String(f.body.byteLength)}</${t('getcontentlength')}><${t('getlastmodified')}>${new Date(f.mtime).toUTCString()}</${t('getlastmodified')}><${t('getetag')}>${f.etag.replace(/"/g, '&quot;')}</${t('getetag')}>`;
  const collProps = `<${t('resourcetype')}><${t('collection')}/></${t('resourcetype')}>`;
  const multi = (rs: string[]): string => `<?xml version="1.0" encoding="utf-8"?><${t('multistatus')} ${nsDecl}>${rs.join('')}</${t('multistatus')}>`;

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const method = init.method ?? 'GET';
    seen.push({ method, url, headers, init });
    if (opts.failFetch === true) throw new TypeError('Failed to fetch');
    const forced = opts.status?.[method];
    if (forced !== undefined) return new Response('', { status: forced });
    if (!authOk(headers)) return new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="dav"' } });
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname);
    if (u.origin !== DAV_ORIGIN || !path.startsWith(DAV_PATH)) return new Response('', { status: 404 });
    const name = path.slice(DAV_PATH.length);
    if (method === 'PROPFIND') {
      if (name === '') {
        if (headers['depth'] !== '1') return new Response('', { status: 400 });
        const rs = [response(enc(DAV_PATH), collProps), response(enc(`${DAV_PATH}sub/`), collProps)];
        // 別のフォルダのファイル(読まない)
        rs.push(response(enc('/dav/files/山田 太郎/other/pkc3-zzz.pkc3-diff.zip'), fileProps({ body: new Uint8Array(1), etag: '"x"', mtime: 0 })));
        for (const [k, f] of files) rs.push(response(enc(`${DAV_PATH}${k}`), fileProps(f)));
        return new Response(multi(rs), { status: 207, headers: { 'Content-Type': 'application/xml' } });
      }
      const f = files.get(name);
      if (f === undefined) return new Response('', { status: 404 });
      return new Response(multi([response(enc(`${DAV_PATH}${name}`), fileProps(f))]), { status: 207 });
    }
    if (name === '' || name.includes('/')) return new Response('', { status: 405 });
    if (method === 'GET') {
      const f = files.get(name);
      return f === undefined ? new Response('', { status: 404 }) : new Response(new Blob([f.body as Uint8Array<ArrayBuffer>]), { status: 200, headers: { ETag: f.etag } });
    }
    if (method === 'PUT') {
      opts.beforePut?.(name);
      const cur = files.get(name);
      const ifMatch = headers['if-match'];
      const ifNone = headers['if-none-match'];
      if (ifMatch !== undefined && (cur === undefined || cur.etag !== ifMatch)) return new Response('', { status: 412 });
      if (ifNone === '*' && cur !== undefined) return new Response('', { status: 412 });
      const body = new Uint8Array(init.body as Uint8Array);
      const etag = put(name, body);
      return new Response(null, { status: cur === undefined ? 201 : 204, headers: opts.exposeEtag === false ? {} : { ETag: etag } });
    }
    if (method === 'DELETE') {
      if (!files.has(name)) return new Response('', { status: 404 });
      files.delete(name);
      return new Response(null, { status: 204 });
    }
    return new Response('', { status: 405 });
  };
  return { fetch, files, seen, put };
}
