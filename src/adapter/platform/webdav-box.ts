/**
 * 🔴 **WebDAV の保管先**(#2146 段 2)── `RemoteBox` の WebDAV の実装(Nextcloud・Apache・nginx・自宅の NAS など)。
 * S3 と同じ口なので、暗号化(既定オン)・選んで同期・競合の保持・Web Locks・iPhone の復帰時の同期をそのまま使う。
 *
 * ## 作法
 * - 一覧 = `PROPFIND`(`Depth: 1`)→ `parseWebDavPropfind`(フォルダ直下のファイルだけ)。
 * - 版の印 = **ETag**(一覧の `getetag` / PUT の応答の `ETag` 見出し。見出しが見えなければ、書いたファイルを `PROPFIND`(`Depth: 0`)で読む)。
 * - 認証 = Basic(UTF-8)。`credentials: 'omit'`(ブラウザの Cookie を送らない)。
 *
 * ## 🔴 条件付き書き込み
 * - 前に自分が書いた版が在れば **`If-Match`**、無ければ **`If-None-Match: *`**。**412 は上書きせずに止める**(`BoxConflictError`)。
 *
 * ## 🔴 失敗の字に秘密を混ぜない
 * - 字は「何をしたか + 状態コード + 対処」だけ。URL・ユーザー名・パスワード・`Authorization` は入れない。
 */
import {
  basicAuthHeader,
  parseWebDavPropfind,
  propfindHasBase,
  webdavFileUrl,
  webdavLabel,
  WEBDAV_PROPFIND_BODY,
  type WebDavBoxConfig,
  type WebDavBoxSecret,
} from '@features/sync/webdav';
import { BoxConflictError, contentTypeOf } from './s3-box';
import type { BoxEntry, RemoteBox, WriteMeta } from './sync-box';

export interface WebDavBoxDeps {
  readonly config: WebDavBoxConfig;
  readonly secret: WebDavBoxSecret;
  /** 既定は窓の `fetch`(test では作り物)。 */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** 接続できなかった(CORS の拒否・繋がらない)ときの字。⚠ 理由は JS から見えない。 */
export const WEBDAV_NETWORK_NOTE =
  'サーバーに接続できませんでした(サーバーの CORS の設定で、この画面の場所・PROPFIND / GET / PUT / DELETE / OPTIONS・必要な見出し(Authorization・Depth など)を許しているか、URL を確かめてください)';

export class WebDavBox implements RemoteBox {
  readonly label: string;
  private readonly fetchFn: (url: string, init: RequestInit) => Promise<Response>;
  private readonly auth: string;

  constructor(private readonly deps: WebDavBoxDeps) {
    this.label = webdavLabel(deps.config.url);
    this.fetchFn = deps.fetch ?? ((u, i) => globalThis.fetch(u, i));
    this.auth = basicAuthHeader(deps.secret);
  }

  private async send(what: string, method: string, url: string, headers: Record<string, string>, body?: BodyInit): Promise<Response> {
    try {
      return await this.fetchFn(url, {
        method,
        headers: { Authorization: this.auth, ...headers },
        ...(body === undefined ? {} : { body }),
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
      });
    } catch {
      throw Object.assign(new Error(`${what}: ${WEBDAV_NETWORK_NOTE}`), { name: 'NetworkError' });
    }
  }

  /** 失敗の応答を、秘密を混ぜない字のエラーにする。 */
  private fail(what: string, res: Response): never {
    const st = res.status;
    const head = `${what}: サーバーがエラーを返しました(${String(st)})`;
    if (st === 412) throw new BoxConflictError(`${head}。別の端末が同じファイルを書き換えたので、上書きしませんでした`);
    if (st === 401) throw Object.assign(new Error(`${head}。ユーザー名かパスワードが違います(Nextcloud などで 2 段階認証を使っているときは、アプリ用のパスワードを作って入れてください)`), { name: 'NotAllowedError' });
    if (st === 403) throw Object.assign(new Error(`${head}。このフォルダを読み書きする権限がありません`), { name: 'NotAllowedError' });
    if (st === 404 || st === 409) throw Object.assign(new Error(`${head}。フォルダが見つかりません(先にサーバーでフォルダを作り、その URL を入れてください)`), { name: 'NotFoundError' });
    if (st === 405 || st === 501) throw new Error(`${head}。この URL は WebDAV のフォルダではないか、サーバーがこの操作を許していません(WebDAV の URL を確かめてください)`);
    if (st === 507) throw new Error(`${head}。サーバーの空き容量が足りません`);
    throw new Error(head);
  }

  async list(accept: (name: string) => boolean): Promise<BoxEntry[]> {
    const what = '一覧を読む';
    const res = await this.send(what, 'PROPFIND', this.deps.config.url, { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, WEBDAV_PROPFIND_BODY);
    if (res.status !== 207) {
      if (res.ok) throw new Error(`${what}: サーバーが WebDAV の一覧を返しません(${String(res.status)})。WebDAV のフォルダの URL を確かめてください`);
      this.fail(what, res);
    }
    const xml = await res.text();
    // 🔴 どの href もこのフォルダと合わない(プロキシが接頭辞を書き換えた等)── 0 件と読まずに止める(他の端末のファイルを見落とさない)
    if (!propfindHasBase(xml, this.deps.config.url))
      throw new Error(`${what}: サーバーが返した一覧が、入れた URL のフォルダと合いません(サーバーが示すフォルダの URL をそのまま入れてください)`);
    const items = parseWebDavPropfind(xml, this.deps.config.url);
    return items.filter((it) => accept(it.name)).map((it) => ({ name: it.name, size: it.size, mtime: it.mtime, ...(it.version === undefined ? {} : { version: it.version }) }));
  }

  async read(name: string): Promise<Blob> {
    const what = 'ファイルを読む';
    const res = await this.send(what, 'GET', webdavFileUrl(this.deps.config.url, name), {});
    if (res.status === 404) throw Object.assign(new Error(`${what}: ファイルが見つかりません(ほかの端末が消した可能性があります。次の回にもう一度読みます)`), { name: 'NotFoundError' });
    if (!res.ok) this.fail(what, res);
    return res.blob();
  }

  async write(name: string, blob: Blob, expect?: BoxEntry | null, _meta?: WriteMeta): Promise<BoxEntry> {
    void _meta;
    const what = '自分のファイルを書く';
    const url = webdavFileUrl(this.deps.config.url, name);
    const body = new Uint8Array(await blob.arrayBuffer());
    // 🔴 条件付き書き込み ── 前に書いた版が在ればその版のときだけ、無ければ無いときだけ書く(412 なら上書きしない)
    const cond: Record<string, string> = expect?.version !== undefined && expect.version !== '' ? { 'If-Match': expect.version } : { 'If-None-Match': '*' };
    const res = await this.send(what, 'PUT', url, { ...cond, 'Content-Type': contentTypeOf(name) }, body);
    if (!res.ok) this.fail(what, res);
    let etag = res.headers.get('etag');
    if (etag === null || etag === '') etag = await this.etagOf(name);
    if (etag === null || etag === '') {
      // ⚠ 版が分からないと、次の回の条件付き書き込みができない ── 理由を言って止まる(ETag に対応していないサーバーでは使えない。
      //   書いたファイルは残るが、次の回も同じ理由で止まり続ける ── 直すのはサーバーの設定である)
      throw new Error(`${what}: サーバーが版(ETag)を返しません(CORS の設定で ETag を見せるようにしてください)`);
    }
    return { name, size: body.byteLength, mtime: 0, version: etag };
  }

  /** 書いたファイルの版を `PROPFIND`(`Depth: 0`)で読む(`ETag` の見出しが CORS で見えないサーバー向け)。 */
  private async etagOf(name: string): Promise<string | null> {
    try {
      const res = await this.send('版を読む', 'PROPFIND', webdavFileUrl(this.deps.config.url, name), { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' }, WEBDAV_PROPFIND_BODY);
      if (res.status !== 207) return null;
      return parseWebDavPropfind(await res.text(), this.deps.config.url).find((it) => it.name === name)?.version ?? null;
    } catch {
      return null;
    }
  }

  async remove(name: string): Promise<void> {
    const res = await this.send('古いファイルを消す', 'DELETE', webdavFileUrl(this.deps.config.url, name), {});
    if (!res.ok && res.status !== 404) this.fail('古いファイルを消す', res);
  }
}
