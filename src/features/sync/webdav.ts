/**
 * 🔴 **WebDAV の保管先の純関数**(#2146 段 2)── S3 / R2 の契約なしで、Nextcloud・自宅の NAS などの WebDAV フォルダを
 * 端末間の同期の保管先にする。ここは設定の確かめ・PROPFIND の応答の読み・Basic 認証の見出し・CORS の案内だけ(DOM・fetch を使わない)。
 *
 * ## 設定
 * - `url` = 同期フォルダ(WebDAV のコレクション)の URL。末尾を `/` にそろえる。
 * - 🔴 `https://` だけ(手元の確かめの `http://localhost` / `http://127.0.0.1` は S3 と同じく許す)。
 * - 🔴 URL に利用者名・パスワード(`user:pass@`)・クエリ・断片を入れない(平文で置く物に秘密を紛れ込ませない)。
 *
 * ## PROPFIND の読み(RFC 4918 `207 Multi-Status`)
 * - 名前空間の接頭辞(`D:` / `d:` / `dav:` / 接頭辞なし)に依らず読む。
 * - 返すのは**フォルダ直下のファイルだけ**。フォルダ自身・下のフォルダ・別の場所を指す `href`・`..` や `/` を含む名前は捨てる
 *   (パストラバーサルで別の場所のファイルを同期のファイルと読まない)。
 */

/** WebDAV の保管先の、秘密でない接続情報(画面に出す物)。 */
export interface WebDavBoxConfig {
  readonly kind: 'webdav';
  /** 同期フォルダ(コレクション)の URL。末尾は `/`。 */
  readonly url: string;
  /** 中身を暗号化するか(既定オン = `undefined`)。 */
  readonly encrypt?: boolean;
}

/** 秘密(暗号化して置く)。 */
export interface WebDavBoxSecret {
  readonly username: string;
  readonly password: string;
}

/** 画面で入れた URL をそろえる(前後の空白を落とす・末尾を `/` にする)。⚠ 確かめ(`webdavConfigProblem`)の前に通す。 */
export function normalizeWebDavConfig(c: { url: string; encrypt?: boolean }): WebDavBoxConfig {
  const t = c.url.trim();
  const url = t === '' || t.endsWith('/') ? t : `${t}/`;
  return { kind: 'webdav', url, ...(c.encrypt === false ? { encrypt: false } : {}) };
}

/**
 * 接続先の設定を確かめる。通れば `null`、通らなければ理由(⚠ 理由の字に URL そのものは入れない)。
 */
export function webdavConfigProblem(c: WebDavBoxConfig): string | null {
  let u: URL;
  try {
    u = new URL(c.url);
  } catch {
    return 'URL の形が読めません(https:// で始まる、同期に使うフォルダの URL を入れてください)';
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return 'URL は https:// で始めてください';
  if (u.username !== '' || u.password !== '') return 'URL にユーザー名やパスワードを入れないでください(ユーザー名・パスワードの欄に入れます)';
  if (u.search !== '' || u.hash !== '' || c.url.includes('?') || c.url.includes('#')) return 'URL に ? や # を付けないでください';
  if (!u.pathname.endsWith('/')) return 'URL はフォルダの URL にしてください(末尾は /)';
  // ⚠ `URL` は `.` `..`(`%2e%2e` も)を解いてしまう ── 入れた字のままのパスでも確かめる(別の場所を指す URL を通さない)
  const at = c.url.indexOf('/', c.url.indexOf('//') + 2);
  const rawPath = at < 0 ? '/' : c.url.slice(at);
  const segs = [...u.pathname.split('/'), ...rawPath.split('/')].map(safeDecode);
  if (segs.some((s) => s === null || s === '.' || s === '..' || s.includes('/') || s.includes('\\'))) return 'URL のフォルダの名前が読めません(. や .. や符号化した / を使わないでください)';
  return null;
}

/** ユーザー名・パスワードを確かめる(Basic 認証の決まりで、ユーザー名に `:` は使えない)。 */
export function webdavSecretProblem(s: WebDavBoxSecret): string | null {
  if (s.username === '' || s.password === '') return 'ユーザー名とパスワードを入れてください';
  if (s.username.includes(':')) return 'ユーザー名に : は使えません';
  if (hasControl(s.username + s.password)) return 'ユーザー名とパスワードに制御文字は使えません';
  return null;
}

/** 制御文字(U+0000〜U+001F・U+007F)を含むか。 */
function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** bytes を base64(パディングあり)にする。⚠ `btoa` は Latin-1 しか受けないので自前で組む。 */
export function base64Encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number;
    const b = i + 1 < bytes.length ? (bytes[i + 1] as number) : -1;
    const c = i + 2 < bytes.length ? (bytes[i + 2] as number) : -1;
    const n = (a << 16) | ((b < 0 ? 0 : b) << 8) | (c < 0 ? 0 : c);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (b < 0 ? '=' : B64[(n >> 6) & 63]!) + (c < 0 ? '=' : B64[n & 63]!);
  }
  return out;
}

/** 🔴 Basic 認証の見出し(RFC 7617。UTF-8 で符号化 ── 日本語のパスワードでも壊れない)。 */
export function basicAuthHeader(s: WebDavBoxSecret): string {
  return `Basic ${base64Encode(new TextEncoder().encode(`${s.username}:${s.password}`))}`;
}

/** PROPFIND で頼む属性(最小限)。 */
export const WEBDAV_PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?>\n<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/></d:prop></d:propfind>';

/** XML の字の実体参照を戻す(数値の参照も。`&amp;` は最後)。 */
export function xmlUnescape(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_m, d: string) => safeCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => safeCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function safeCodePoint(n: number): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
}

function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** 接頭辞つき・なしの要素を探す字(`name` は英小文字の局所名)。 */
const el = (name: string): RegExp => new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</(?:[A-Za-z_][\\w.-]*:)?${name}\\s*>)`, 'gi');

function firstText(xml: string, name: string): string | null {
  for (const m of xml.matchAll(el(name))) {
    if (m[1] !== undefined) return xmlUnescape(m[1].trim());
  }
  return null;
}

/** 1 つの `<propstat>` のうち、状態が 200 の物の中身だけ(状態の書かれていない物も受ける)。 */
function okProps(resp: string): string {
  const parts: string[] = [];
  let any = false;
  for (const m of resp.matchAll(el('propstat'))) {
    any = true;
    const body = m[1] ?? '';
    const status = firstText(body, 'status');
    if (status === null || /\s2\d\d\b/.test(status)) parts.push(body);
  }
  return any ? parts.join('\n') : resp;
}

/** パスを `/` で割って 1 つずつ戻す(戻せない字があれば `null`)。 */
function decodedSegments(pathname: string): string[] | null {
  const out: string[] = [];
  for (const s of pathname.split('/')) {
    const d = safeDecode(s);
    if (d === null) return null;
    out.push(d.normalize('NFC'));
  }
  return out;
}

/** PROPFIND で読んだ 1 ファイル。 */
export interface WebDavItem {
  readonly name: string;
  readonly size: number;
  readonly mtime: number;
  readonly version?: string;
}

/** 同期のファイルの名前として使えるか(`/` `\` `..` 制御文字を含まない)。 */
export function isSafeWebDavName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\') && !hasControl(name);
}

/**
 * 🔴 **PROPFIND(Depth: 1)の応答を読む**。`baseUrl` = 頼んだフォルダの URL(末尾 `/`)。
 * フォルダ直下のファイルだけを返す(フォルダ自身・下のフォルダ・別の場所・危ない名前は捨てる)。
 */
export function parseWebDavPropfind(xml: string, baseUrl: string): WebDavItem[] {
  const base = new URL(baseUrl);
  const baseSegs = decodedSegments(base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`);
  if (baseSegs === null) return [];
  // 末尾 `/` で割ると最後が '' になる ── 直下のファイルは「base の '' の位置に名前が 1 つ」
  const prefix = baseSegs.slice(0, -1);
  const out: WebDavItem[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(el('response'))) {
    const resp = m[1] ?? '';
    const href = firstText(resp, 'href');
    if (href === null || href === '') continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.origin !== base.origin) continue;
    const props = okProps(resp);
    const rt = firstText(props, 'resourcetype') ?? '';
    if (/<(?:[A-Za-z_][\w.-]*:)?collection\b/i.test(rt)) continue; // フォルダ(自身・下のフォルダ)
    const segs = decodedSegments(u.pathname);
    if (segs === null || segs.length !== prefix.length + 1) continue;
    if (!prefix.every((s, i) => segs[i] === s)) continue;
    const name = segs[segs.length - 1] as string;
    if (!isSafeWebDavName(name) || seen.has(name)) continue;
    seen.add(name);
    const size = Number(firstText(props, 'getcontentlength') ?? '0');
    const t = Date.parse(firstText(props, 'getlastmodified') ?? '');
    const etag = firstText(props, 'getetag');
    out.push({
      name,
      size: Number.isFinite(size) && size >= 0 ? size : 0,
      mtime: Number.isFinite(t) ? t : 0,
      ...(etag === null || etag === '' ? {} : { version: etag }),
    });
  }
  return out;
}

/**
 * 🔴 応答がこのフォルダ(自身)を指しているか(#2146 段 2 の着地前レビュー)── リバースプロキシが接頭辞を書き換える等で、
 * どの href もフォルダと合わないと、一覧が黙って 0 件になり「他の端末のファイルが見えない」まま回る。呼び手はそれを失敗にする。
 * 応答が 1 つも無いときも偽。
 */
export function propfindHasBase(xml: string, baseUrl: string): boolean {
  const base = new URL(baseUrl);
  const want = decodedSegments(base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`);
  if (want === null) return false;
  const trim = (a: string[]): string[] => (a[a.length - 1] === '' ? a.slice(0, -1) : a);
  const w = trim(want);
  for (const m of xml.matchAll(el('response'))) {
    const href = firstText(m[1] ?? '', 'href');
    if (href === null || href === '') continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.origin !== base.origin) continue;
    const got = decodedSegments(u.pathname);
    if (got === null) continue;
    const g = trim(got);
    if (g.length === w.length && g.every((s, i) => s === w[i])) return true;
  }
  return false;
}

/** 1 ファイルの URL(フォルダの URL + 名前を符号化)。⚠ 名前は `isSafeWebDavName` を通った物だけ。 */
export function webdavFileUrl(baseUrl: string, name: string): string {
  if (!isSafeWebDavName(name)) throw new Error('ファイルの名前が正しくありません');
  return `${baseUrl}${encodeURIComponent(name)}`;
}

/** 🔴 `WebDavBox` が送る見出し・方法(CORS の案内と突き合わせる)。 */
export const WEBDAV_CORS_ALLOWED_METHODS = ['PROPFIND', 'GET', 'PUT', 'DELETE', 'OPTIONS'] as const;
export const WEBDAV_CORS_ALLOWED_HEADERS = ['Authorization', 'Content-Type', 'Depth', 'If-Match', 'If-None-Match'] as const;
export const WEBDAV_CORS_EXPOSE_HEADERS = ['ETag'] as const;

/**
 * 🔴 **WebDAV のサーバーの CORS の設定の案内**(Nextcloud・Apache・nginx・自宅の NAS)。いまの画面の場所(origin)を埋めて出す。
 */
export function webdavCorsGuide(origin: string): string {
  return [
    `Access-Control-Allow-Origin: ${origin}`,
    `Access-Control-Allow-Methods: ${WEBDAV_CORS_ALLOWED_METHODS.join(', ')}`,
    `Access-Control-Allow-Headers: ${WEBDAV_CORS_ALLOWED_HEADERS.join(', ')}`,
    `Access-Control-Expose-Headers: ${WEBDAV_CORS_EXPOSE_HEADERS.join(', ')}`,
    'Access-Control-Max-Age: 3000',
    '',
    '# Apache(mod_headers)の例',
    `Header always set Access-Control-Allow-Origin "${origin}"`,
    `Header always set Access-Control-Allow-Methods "${WEBDAV_CORS_ALLOWED_METHODS.join(', ')}"`,
    `Header always set Access-Control-Allow-Headers "${WEBDAV_CORS_ALLOWED_HEADERS.join(', ')}"`,
    `Header always set Access-Control-Expose-Headers "${WEBDAV_CORS_EXPOSE_HEADERS.join(', ')}"`,
    '# OPTIONS(事前の問い合わせ)には、認証なしで 200 か 204 を返してください',
    '',
    '# nginx の例(location の中)',
    `add_header Access-Control-Allow-Origin "${origin}" always;`,
    `add_header Access-Control-Allow-Methods "${WEBDAV_CORS_ALLOWED_METHODS.join(', ')}" always;`,
    `add_header Access-Control-Allow-Headers "${WEBDAV_CORS_ALLOWED_HEADERS.join(', ')}" always;`,
    `add_header Access-Control-Expose-Headers "${WEBDAV_CORS_EXPOSE_HEADERS.join(', ')}" always;`,
    "if ($request_method = OPTIONS) { return 204; }",
  ].join('\n');
}

/** 画面に出す短い名前(ホスト + フォルダ。末尾の `/` を落とす)。 */
export function webdavLabel(url: string): string {
  try {
    const u = new URL(url);
    const path = (safeDecode(u.pathname) ?? u.pathname).replace(/\/+$/, '');
    return `${u.host}${path}`;
  } catch {
    return url;
  }
}
