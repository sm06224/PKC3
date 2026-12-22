/**
 * P6d 段④: md ZIP(`.md.zip`)── **PKC3 を捨てても読める形で外に出す**。
 *
 * 1 entry = 1 `.md`、添付は `assets/<key>.<ext>`。本文中の `asset:<key>` は
 * **相対パスへ書き換える**ので、展開したフォルダをそのまま任意の markdown
 * ビューアで開ける ── ここが「外に出す」の意味であって、書き換えないと
 * PKC3 の外では画像が 1 枚も出ない。
 *
 * ⚠ **片道**。frontmatter に居場所の無いもの(relations / revisions)は落ちる。
 * PKC2 は落ちたことを user に言わずに出していた ── PKC3 は
 * **manifest に刻み、書出し後に画面で言う**(設計 doc §3-2)。
 *
 * ## 🔴 本文は**原文のまま**通す(parse → 再構築をしない)
 * frontmatter を parse して `serializeFrontmatter` で組み直すと、
 * ミニ YAML が未対応の構文(ネスト / ブロックスカラー / 非 ASCII キー /
 * コメント)を**無言で落とす**。16KB を超える frontmatter に至っては
 * `parseFrontmatter` が丸ごと諦めるので、**frontmatter が消えたうえに
 * 本文まで削れた** `.md` が出る(review H-1 で実測:17,584 文字 → 65 文字)。
 *
 * このリポジトリは既に `frontmatter.ts` に
 * 「**既存 body の部分書換には使わず `spliceFrontmatterKeys` を使う**」と
 * 明記してある(P3-4 review #5)。ここもその規律に従う ──
 * `parseFrontmatter` は**読むだけ**、書くのは原文 splice。
 *
 * ## 履歴の「落ちた件数」を数えない理由
 * revision の**本数**を数えるには entry ごとに `listRevisionMetas` を呼ぶしかなく、
 * 5000 件のノートで 5000 往復する ── **数字 1 個のために**。`listRevisionLids`
 * は 1 往復で済むので、**履歴を持つノートの件数**で言う。
 * 「N 本の履歴」ではなく「N 件のノートの履歴」と言えば嘘にならない。
 */
import {
  parseFrontmatter,
  spliceFrontmatterKeys,
  type FrontmatterValue,
} from '../markdown/frontmatter';
import { ZipWriter, type ZipPart } from './zip-writer';
import type { ArchiveSource } from './pkc3-archive';
import { scanLinks, rewriteLinkDests } from '@features/markdown/link-scan';
import { formatAssetRef, isImageAssetMime } from '@features/asset/asset-ref-format';
import { createWarnCollector } from './warn-cap';
import { scanAssetRefsInto } from '@features/asset/asset-ref-scan';
import { readVersions } from '@features/flavor/attachment-versions';
import { humanBytes } from '@features/human-bytes';
import { noteLinkNotice } from './note-link-notice';
import { rewriteNoteLinks } from './note-link-rewrite';

export const MD_FORMAT = 'pkc3-markdown';
export const MD_VERSION = 1;
const BODY_BATCH_BYTES = 4 * 1024 * 1024;
const ASSET_DIR = 'assets/';

/**
 * **書き換え後に残ってしまった参照**を数えるための走査。
 * ⚠ **包含の判定には使わない**(P8 段㉑)── 包含は
 * `features/asset/asset-ref-scan.ts` の正本 1 本に寄せてある。ここに置いた
 * 狭い規則を包含にも流用していた結果、escape 済み参照(`asset:ast\-abc`)を
 * 取りこぼし、**アプリでは見えている添付が書出しでは落ちて**いた。
 * 「書き換えたのに残っている」を数えるぶんには狭くてよい(誤爆しない側)。
 */
const ASSET_REF_RE = /asset:([A-Za-z0-9_.-]+)/g;

/**
 * 書き出し先の口(zip でも PC のフォルダでも**同じ中身**を渡す)。
 * 🔴 内容(パス・バイト列)を組む道は `writeMarkdownTo` の 1 本 ── 書き出し先ごとに
 * 直列化器を持つと、「zip とフォルダで中身が違う」が起きる(§7)。
 * ⚠ 部品の `Blob` は**コピーせず**そのまま渡す(書き終えたら呼び側が手放す)。
 */
export interface MarkdownSink {
  add(path: string, parts: readonly ZipPart[]): Promise<void>;
}

/** `writeMarkdownTo` の結果(書き出し先の実体は含まない)。 */
export interface MarkdownWriteResult {
  warnings: string[];
  counts: {
    entries: number;
    assets: number;
    /** うち**控え**(過去の版)の件数(#213 / 裁定 A)。⚠ `assets` に**含まれる**。 */
    historyAssets: number;
  };
  /** 片道で落ちたもの。**manifest と同じ数字**を UI へ渡す。 */
  dropped: { relations: number; revisionEntries: number };
}

export interface MarkdownZipResult extends MarkdownWriteResult {
  blob: Blob;
}

/**
 * mime → 拡張子。⚠ **付けないと外で開けない**(OS はほぼ拡張子で判定する)。
 * 知らない mime は `.bin` ── 嘘の拡張子を付けるより開けない方がまし。
 */
const EXT_BY_MIME: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/tiff': 'tiff',
  // 🔴 #1163 依頼 296: 取込側(`attach.ts` の `EXT_MIME`)に足した物の逆向き。無いと書き出しが `.bin` になる
  'image/x-icon': 'ico',
  'image/apng': 'apng',
  'image/jxl': 'jxl',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/aac': 'aac',
  'audio/aiff': 'aiff',
  'audio/amr': 'amr',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
  'video/ogg': 'ogv',
  'video/3gpp': '3gp',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'application/zip': 'zip',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  /**
   * 🔴 **録音が実際に出す型**(2026-09-09。**書き出すと `.bin` になっていた**)。
   *
   * ⚠ ブラウザの録音は `audio/webm;codecs=opus` を返す(`capture.ts` が引数を
   *   落として `audio/webm` にする)。⚠ ところがこの表には **`video/webm` しか
   *   無かった**ので、`extForMime('audio/webm')` は **`bin`** を返していた ──
   *   🔴 **書き出した zip の中で、録音が `assets/<hash>.bin` になり、
   *   取り出しても開けない**(実測して確かめた)。
   * ⚠ `capture.ts` のコメントは「引数付きのまま持ち回ると `.bin` になる」と
   *   **同じ事故を名指しで警告していた**のに、引数を落とした先の型が表に無かった。
   * 🔑 `webm` は音と動画で同じ拡張子である(容器が同じ)── 逆向き
   *   (`EXT_MIME`)は `video/webm` のままでよい。
   */
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'application/msword': 'doc',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  // 🔴 **ODF と rtf**(2026-08-16、#205)。⚠ 対称の反対側が抜けていた ──
  //    取込側(`attach.ts` の `EXT_MIME`)に足したとき、**ここが `.bin` のまま**だと
  //    「PKC で開けるのに、書き出すと外で開けない」になる
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/rtf': 'rtf',
  // ⚠ 古い綴り(一部のブラウザ / OS が返す)。⚠ **逆向きには使わない**
  //    (`rtf` → `application/rtf` が正 ── parity test はそちらだけを見る)
  'text/rtf': 'rtf',
  'application/vnd.oasis.opendocument.graphics': 'odg',
  'application/vnd.oasis.opendocument.text-flat-xml': 'fodt',
  'application/vnd.oasis.opendocument.spreadsheet-flat-xml': 'fods',
  'application/vnd.oasis.opendocument.presentation-flat-xml': 'fodp',
};

export function extForMime(mime: string | null): string {
  if (!mime) return 'bin';
  return EXT_BY_MIME[mime.split(';')[0]!.trim().toLowerCase()] ?? 'bin';
}

/** 表に無い種類の添付で、元のファイル名から拡張子を借りるときの長さの上限(`.torrent` `.heic` ほか 8 字まで)。 */
const NAME_EXT_MAX = 8;

/**
 * 🔑 **元のファイル名の拡張子**(#1087)。表(`EXT_BY_MIME`)に無い種類(`.mov` / `.7z` / `.flac` / `.heic` …)が
 * 全部 `.bin` になると、外で開けない。取れるのは**英数字だけ・長さに上限つき**の物だけ ──
 * 取り出した字は書き出す file 名の一部になるので、記号・空白・パスの区切りを含む物は使わない。
 * 取れなければ `null`(呼び側が `bin`)。
 */
export function extFromFileName(name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  const m = new RegExp(`\\.([A-Za-z0-9]{1,${NAME_EXT_MAX}})$`).exec(name.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** 添付 1 件の拡張子: 種類の表 → 元のファイル名 → `bin`。 */
export function extForAsset(mime: string | null, fileName: string | null | undefined): string {
  const byMime = extForMime(mime);
  return byMime !== 'bin' ? byMime : (extFromFileName(fileName) ?? 'bin');
}

/** Windows が**ファイル名として使えない**予約語(拡張子を付けても駄目)。 */
const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

/**
 * 題名 → ファイル名。**CJK は残す**(実データの題名はほぼ日本語で、
 * ローマ字化すると user が自分のノートを見つけられない)。
 */
export function slugForTitle(title: string): string {
  // ⚠ 制御文字は正規表現に書かない(no-control-regex。範囲を読み違えやすく、
  // PKC2 では生バイトがファイル名に入っていた)
  const cleaned = [...title]
    .map((ch) => (ch.codePointAt(0)! < 0x20 || ch === '\u007f' ? '-' : ch))
    .join('');
  const s = cleaned
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[-.\s]+|[-.\s]+$/g, '');
  // ⚠ `slice` はサロゲートペアを割る(絵文字や一部の漢字が壊れる)
  const capped = [...s].slice(0, 60).join('').replace(/[-.\s]+$/, '');
  if (capped === '') return 'untitled';
  // ⚠ Win32 は**最初のドットより前**でデバイス解決する ── `con.txt.md` も作れない
  return RESERVED.has(capped.split('.')[0]!.toLowerCase()) ? `${capped}-` : capped;
}

/**
 * ファイル名の同一視キー。⚠ 小文字化だけでは足りず **NFC 正規化も要る** ──
 * macOS(APFS/HFS+)は正規化に依存せず同一視するので、NFC と NFD の「が」を
 * 両方入れると展開時に片方が消える(review M-2 で実測)。
 */
const fold = (s: string): string => s.normalize('NFC').toLowerCase();

/**
 * ZIP 内で一意な名前を配る。
 *
 * ⚠ **大文字小文字(と正規化)を同一視して**衝突を見る。macOS / Windows は
 * `Memo.md` と `memo.md` を同じファイルとして展開するので、両方入れると
 * **ノートが消える**(review H-3 で実測:3 件入れて展開したら 1 件だけ残った)。
 * ⚠ 番号は base ごとに継続する ── 毎回 2 から数え直すと同題 8000 件で O(k²)
 * になる(実測 7.6 秒 → 159ms)。
 */
class NameAllocator {
  private readonly taken = new Set<string>();
  private readonly next = new Map<string, number>();

  /** `ext` が空なら拡張子なし(フォルダの名前)。 */
  claim(base: string, ext: string): string {
    const dot = ext === '' ? '' : `.${ext}`;
    const key = fold(`${base}${dot}`);
    if (!this.taken.has(key)) {
      this.taken.add(key);
      return `${base}${dot}`;
    }
    let n = this.next.get(fold(base)) ?? 2;
    for (;;) {
      const name = `${base}-${n}${dot}`;
      n++;
      if (!this.taken.has(fold(name))) {
        this.taken.add(fold(name));
        this.next.set(fold(base), n);
        return name;
      }
    }
  }
}

/**
 * 🔴 **zip の中のフォルダの階層**(#2225 / #2229、user 裁定 2026-12-21「zip の中にフォルダの階層をそのまま作る」
 * 「空のフォルダも作る」)。
 *
 * ⚠ 以前は全ノートを zip のいちばん上に平らに置き、フォルダも中身の無い `題名.md` として出していた ──
 *   外で開いても取り込み直しても、どのノートがどのフォルダにあったかが分からなかった。
 * 🔑 フォルダ(`archetype: folder`)はディレクトリにし、ノートはフォルダの親子(`structural`)を辿って
 *   いちばん近いフォルダのディレクトリに置く。名前の一意性はディレクトリごと(別フォルダの同名は番号が要らない)。
 * - いちばん上の `assets/` と `manifest.json` は書き出しが使うので、同じ名前のフォルダには番号を付ける。
 * - フォルダ自身の本文が空でなければ、そのディレクトリの中に `<フォルダ名>.md` として出す(落とさない)。
 * - 親が複数あれば、つながりの並びで最初の親に置く。輪になっていれば輪に入った所でいちばん上に置く。
 * ⚠ pure(I/O なし)。名前を配るのはここだけ ── 書き出しの途中で同じ規則を別に持たない。
 */
export interface MarkdownLayout {
  /** フォルダでないノート → zip の中のパス(`a/b/題名.md`)。 */
  readonly fileOf: ReadonlyMap<string, string>;
  /** フォルダ → ディレクトリのパス(末尾の `/` なし)。 */
  readonly dirOf: ReadonlyMap<string, string>;
  /** フォルダ → 本文が空でないときに使う `.md` のパス(ディレクトリの中)。 */
  readonly folderFileOf: ReadonlyMap<string, string>;
  /** 全フォルダのディレクトリ(親が先)。空のフォルダも含む。 */
  readonly dirs: readonly string[];
  /** ディレクトリの入れ子で表せたつながり(フォルダ → 中身)の数。 */
  readonly placed: number;
  /** 親が 2 つ以上あったノートの数(最初の親に置いた)。 */
  readonly multiParent: number;
  /** 同じディレクトリに、もう 1 つ名前を配る(同じ lid を 2 度返す源のため)。 */
  claimAgain(path: string): string;
}

export function planMarkdownLayout(
  metas: readonly { readonly lid: string; readonly title: string; readonly archetype: string }[],
  relations: readonly { readonly from_lid: string; readonly to_lid: string; readonly kind: string }[],
): MarkdownLayout {
  const isFolder = new Map(metas.map((m) => [m.lid, m.archetype === 'folder'] as const));
  const titleOf = new Map(metas.map((m) => [m.lid, m.title] as const));
  const parentOf = new Map<string, string>();
  const parentCount = new Map<string, number>();
  for (const r of relations) {
    if (r.kind !== 'structural' || r.from_lid === r.to_lid) continue;
    if (!isFolder.has(r.from_lid) || !isFolder.has(r.to_lid)) continue;
    parentCount.set(r.to_lid, (parentCount.get(r.to_lid) ?? 0) + 1);
    if (!parentOf.has(r.to_lid)) parentOf.set(r.to_lid, r.from_lid);
  }
  /** いちばん近い祖先のフォルダ(無ければ `undefined`)。輪は切る。 */
  const folderAbove = (lid: string): string | undefined => {
    const seen = new Set<string>([lid]);
    for (let cur = parentOf.get(lid); cur !== undefined; cur = parentOf.get(cur)) {
      if (seen.has(cur)) return undefined;
      seen.add(cur);
      if (isFolder.get(cur)) return cur;
    }
    return undefined;
  };
  const alloc = new Map<string, NameAllocator>();
  const allocOf = (dir: string): NameAllocator => {
    let a = alloc.get(dir);
    if (!a) {
      a = new NameAllocator();
      if (dir === '') {
        a.claim(ASSET_DIR.slice(0, -1), '');
        a.claim('manifest', 'json');
      }
      alloc.set(dir, a);
    }
    return a;
  };
  const join = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`);

  const dirOf = new Map<string, string>();
  const resolving = new Set<string>();
  const dirFor = (lid: string): string => {
    const known = dirOf.get(lid);
    if (known !== undefined) return known;
    // ⚠ 輪(A の親が B、B の親が A)は folderAbove が切るが、念のため再入も止める
    if (resolving.has(lid)) return '';
    resolving.add(lid);
    const up = folderAbove(lid);
    const parentDir = up === undefined ? '' : dirFor(up);
    const path = join(parentDir, allocOf(parentDir).claim(slugForTitle(titleOf.get(lid) ?? ''), ''));
    dirOf.set(lid, path);
    resolving.delete(lid);
    return path;
  };
  for (const m of metas) if (m.archetype === 'folder') dirFor(m.lid);

  const fileOf = new Map<string, string>();
  let placed = 0;
  for (const m of metas) {
    if (m.archetype === 'folder') continue;
    const up = folderAbove(m.lid);
    const dir = up === undefined ? '' : dirOf.get(up)!;
    if (up !== undefined) placed++;
    fileOf.set(m.lid, join(dir, allocOf(dir).claim(slugForTitle(m.title), 'md')));
  }
  const folderFileOf = new Map<string, string>();
  for (const m of metas) {
    if (m.archetype !== 'folder') continue;
    const dir = dirOf.get(m.lid)!;
    if (folderAbove(m.lid) !== undefined) placed++;
    folderFileOf.set(m.lid, join(dir, allocOf(dir).claim(slugForTitle(m.title), 'md')));
  }
  const dirs = [...dirOf.values()].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0));
  let multiParent = 0;
  for (const n of parentCount.values()) if (n > 1) multiParent++;
  return {
    fileOf,
    dirOf,
    folderFileOf,
    dirs,
    placed,
    multiParent,
    claimAgain(path: string): string {
      const i = path.lastIndexOf('/');
      const dir = i < 0 ? '' : path.slice(0, i);
      const base = (i < 0 ? path : path.slice(i + 1)).replace(/\.md$/, '');
      return join(dir, allocOf(dir).claim(base, 'md'));
    },
  };
}

/**
 * `from`(zip の中のファイルのパス)から `to`(zip の中のパス)への相対パス。
 * 例: `a/b/n.md` → `a/c/m.md` は `../c/m.md`、`a/n.md` → `assets/x.png` は `../assets/x.png`。
 */
export function relativeZipPath(from: string, to: string): string {
  const f = from.split('/').slice(0, -1);
  const t = to.split('/');
  let i = 0;
  while (i < f.length && i < t.length - 1 && f[i] === t[i]) i++;
  return [...Array.from({ length: f.length - i }, () => '..'), ...t.slice(i)].join('/');
}

/** PKC3 側が正とするメタ(最小)。値のあるものだけ書く(`null` を刻まない)。 */
function pkc3Meta(m: {
  title: string;
  archetype: string;
  created_at: string | null;
  updated_at: string | null;
}): Record<string, FrontmatterValue> {
  const meta: Record<string, FrontmatterValue> = { title: m.title, archetype: m.archetype };
  if (m.created_at) meta['created_at'] = m.created_at;
  if (m.updated_at) meta['updated_at'] = m.updated_at;
  return meta;
}

/**
 * `asset:` の宛先だけを相対パスへ書き換える。
 *
 * 🔑 **走査は `features/markdown/link-scan.ts` の 1 本に寄せてある**
 * (P7 段② review M-1 / M-3)── fence / 行内コード / エスケープの扱いを
 * 取込側と別々に持っていた結果、取込側だけが誤差を**両方向**に出していた。
 * ここが決めるのは「どの宛先を書き換えるか」だけ ── **狭く当てる**。
 *
 * ⚠ 参照形式(`[a]: asset:k`)と HTML(`<img src="asset:k">`)も書き換える。
 * 以前は `](…)` しか見ておらず、**添付は ZIP に入るのにリンクだけ繋がらない**
 * (`asset:` のまま残る)状態だった。
 */
function rewriteAssetLinks(
  text: string,
  resolve: (key: string) => string | undefined,
): { text: string; openFence: string | null } {
  const { sites, openFence } = scanLinks(text);
  const out = rewriteLinkDests(text, sites, (site) => {
    const m = /^asset:([A-Za-z0-9_.-]+)$/.exec(site.dest);
    return m ? resolve(m[1]!) : undefined;
  });
  return { text: out, openFence };
}

/**
 * 添付の**元のファイル名**を、添付ノートの frontmatter(`attachment.asset_key` と、同じ prefix の `…name`)から引く。
 * ⚠ 本文を 1 周余計に読むので、**表に無い種類の添付が在るときだけ**走る(`wanted` が空なら何も読まない)。
 * 読むのは `parseFrontmatter` だけ ── 書き換えない。
 */
async function attachmentFileNames(
  src: ArchiveSource,
  wanted: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (wanted.size === 0) return out;
  let after: { entryOrder: number; lid: string } | undefined;
  for (;;) {
    const { rows, done, next } = await src.listBodies(after, BODY_BATCH_BYTES);
    for (const r of rows) {
      const meta = parseFrontmatter(r.body).meta;
      for (const [k, v] of Object.entries(meta)) {
        if (!k.endsWith('asset_key') || typeof v !== 'string' || !wanted.has(v) || out.has(v)) continue;
        const nm = meta[`${k.slice(0, -'asset_key'.length)}name`];
        if (typeof nm === 'string' && nm !== '') out.set(v, nm);
      }
    }
    if (done || !next) break;
    if (
      after !== undefined &&
      !(next.entryOrder > after.entryOrder ||
        (next.entryOrder === after.entryOrder && next.lid > after.lid))
    ) {
      throw new Error('本文の読み出しが進みません(カーソルが前進していません)');
    }
    after = next;
  }
  return out;
}

/**
 * md ZIP を書く。
 * @throws entry 0 件のときは**断る**(「書き出したつもりで空」を作らない)
 */
export async function writeMarkdownZip(
  src: ArchiveSource,
  exportedAt: string,
): Promise<MarkdownZipResult> {
  const w = new ZipWriter();
  const r = await writeMarkdownTo(src, exportedAt, w);
  return { ...r, blob: w.finish() };
}

/**
 * md の中身(`.md` / `assets/` / `manifest.json`)を `w` へ 1 件ずつ渡す。
 * ⚠ 添付は 1 件ずつ取って渡す(全部を heap に載せない)。
 * @throws entry 0 件のときは**断る**(「書き出したつもりで空」を作らない)
 */
export async function writeMarkdownTo(
  src: ArchiveSource,
  exportedAt: string,
  w: MarkdownSink,
): Promise<MarkdownWriteResult> {
  const warnings: string[] = [];
  /**
   * 同種の注意は上限まで ── 3000 件並べると誰も読まない(review L-2)。
   * ⚠ 畳んだ件数を言うとき、**内部の bucket 名を user に見せない**
   * (`overwrite-title` のような英字スラグが日本語 UI に出ていた ── review M-1)。
   */
  // 🔑 規則は `warn-cap.ts` の 1 本(アーカイブ側と共有 ── P8 段㉒)
  const warn = createWarnCollector(warnings);
  const warnCapped = warn.add;

  const metas = await src.listEntryMetas();
  // ⚠ 断るなら読み出しの前に断る(捨てるためだけに store を舐めない)
  if (metas.length === 0) throw new Error('書き出せるノートが 1 件もありません');
  const metaOf = new Map(metas.map((m) => [m.lid, m]));

  // 添付の拡張子は**本文を書く前に**要る(参照を相対パスへ書き換えるため)
  const assetMetas = await src.listAssetMetas();
  const names = new NameAllocator();
  const mimeOf = new Map(assetMetas.map((a) => [a.key, a.mime]));
  // 🔑 表に無い種類の添付だけ、元のファイル名(添付ノートの frontmatter)から拡張子を借りる(#1087)
  const fileNameOf = await attachmentFileNames(
    src,
    new Set(assetMetas.filter((a) => extForMime(a.mime) === 'bin').map((a) => a.key)),
  );
  // ⚠ 名前は**大文字小文字を同一視して**一意にする(`AST-1` と `ast-1` は
  // macOS / Windows で同じファイル ── 片方が別の画像で上書きされる)
  const pathOf = new Map(
    assetMetas.map((a) => [a.key, ASSET_DIR + names.claim(a.key, extForAsset(a.mime, fileNameOf.get(a.key)))]),
  );
  /**
   * 🔴 **書き出す .md の名前は先に配る**(#1163 依頼 116-3)── ノート同士のリンクを、リンク先のファイル名へ書き換えるため。
   * ⚠ 配る順は一覧の順(本文を読む順と同じ)。同じディレクトリでの同じ題名の番号(`-2`)の付き方は変えない。
   * 🔴 **フォルダはディレクトリにする**(#2225 / #2229)── 置き場所は `planMarkdownLayout` の 1 本で決める。
   */
  const allRelations = await src.listRelations();
  const layout = planMarkdownLayout(metas, allRelations);
  const isFolderLid = new Set(metas.filter((m) => m.archetype === 'folder').map((m) => m.lid));
  // ⚠ ディレクトリは**先に**作る(空のフォルダも残す。#2229)。zip では末尾 `/` の行になる
  for (const d of layout.dirs) await w.add(`${d}/`, []);
  const written = new Set<string>();
  const used = new Set<string>();
  /** 控え(`attachment.history` に載っている過去の版)の key。#213 の内訳に使う。 */
  const historyKeys = new Set<string>();
  let entryCount = 0;
  /** 本文の中のノートへのリンク(`entry:…`)の数。外では開けないので最後に言う(#1087)。 */
  let noteLinkCount = 0;
  /** ファイルへのリンクに書き換えた数 / 題名の字だけにした数(#1163 依頼 116-3)。 */
  let linksToFile = 0;
  let linksToText = 0;
  /** 本文があったので、ディレクトリの中に `<フォルダ名>.md` を出したフォルダの数。 */
  let folderBodies = 0;
  let after: { entryOrder: number; lid: string } | undefined;

  for (;;) {
    const { rows, done, next } = await src.listBodies(after, BODY_BATCH_BYTES);
    for (const r of rows) {
      const m = metaOf.get(r.lid);
      if (!m) {
        warnCapped('orphan-body', '一覧に無いノートの注意', `本文はあるが一覧に無いノートを飛ばしました: ${r.lid}`);
        continue;
      }
      // ⚠ **読むだけ**。書くのは原文 splice(冒頭の解説)
      const parsed = parseFrontmatter(r.body);
      for (const pw of parsed.warnings) {
        warnCapped(
          `fm-${pw.kind}`,
          'frontmatter の読み取りの注意',
          `frontmatter を読み切れませんでした(${pw.detail}): ${m.title || m.lid}`,
        );
      }

      const mine = pkc3Meta(m);
      // ⚠ cap 超過で meta が空になった frontmatter では、上書きしたかどうかを
      // **判定できない**。黙ると「上書きしていない」に見える(review H-2)
      const blind = parsed.warnings.some((pw) => pw.kind === 'size_limit');
      if (blind) {
        warnCapped(
          'fm-blind',
          'frontmatter の読み取りの注意',
          `frontmatter を読み切れないので 題名 / 種類を上書きしたか確認できません: ${m.title || m.lid}`,
        );
      } else {
        for (const [k, v] of Object.entries(mine)) {
          if (k in parsed.meta && parsed.meta[k] !== v) {
            warnCapped(
              `overwrite-${k}`,
              `frontmatter の ${k} の上書き`,
              `frontmatter の ${k} をノートの値で上書きしました: ${m.title || m.lid}`,
            );
          }
        }
      }

      // 🔴 **包含は広く、書換は狭く**(review H-1)。
      // 書き換えの規則(リンクの宛先だけ)を「ZIP に入れるか」の判定にも使うと、
      // 参照リンク定義 / 字下げされた閉じ fence / 段落を跨ぐバッククォート のように
      // **アプリでは生きている参照**を取りこぼし、添付が丸ごと消える。しかも
      // 「参照されていない」と嘘の注意まで出る。
      // このリポジトリの規律は `asset-gc.ts` にある ── 誤差は **false-keep 側に
      // しか出さない**(無関係な散文が key を偶然含む)。段③(可搬 HTML)も
      // 同じく本文全体の raw 走査で包含を決めている。ここだけ狭くしない
      const mark = (token: string): string | undefined => {
        // 末尾の句読点を剥がして引き直す(`asset:ast-1.` のような書き方)
        const key = pathOf.has(token) ? token : token.replace(/[.\-_]+$/, '');
        if (!pathOf.has(key)) return undefined;
        used.add(key);
        return pathOf.get(key);
      };
      // 🔴 **包含の判定は正本 1 本**(P8 段㉑)── `features/asset/asset-ref-scan.ts`。
      //    直す前はここに自前の狭い正規表現が 2 本あり、**unescape をしなかった**。
      //    描画側(markdown-it)は宛先を unescape してから解決するので、
      //    `![図](asset:ast\-abc)` は画面では生きているのに書出しでは落ちる ──
      //    しかも注意欄には「どの本文からも参照されていない」と**事実と逆**が出た。
      //    ⚠ 誤差の向きは false-keep 側(広く拾う)。書換(`rewriteAssetLinks`)は
      //      今のとおり狭いまま ── 向きを混ぜるとデータ欠損の側へ反転する
      {
        const remaining = new Set([...pathOf.keys()]);
        scanAssetRefsInto(r.body, remaining, mark);
      }

      /**
       * 🔴 **控え(過去の版)の key を数えておく**(#213、user 裁定 A 2026-08-16)。
       *
       * ⚠ Office で上書き保存すると、入れ替える前の中身が `attachment.history` に
       * 積まれる(5 世代 / 200MiB)。台帳の行は**生の key を本文に含む**ので、
       * 包含の走査(上の `scanAssetRefsInto`)が**控えも「使われている」と拾う** ──
       * それは設計どおり(拾わないと GC が消して**戻せなくなる**)。
       * 🔑 だが user から見ると **zip が理由の分からないまま最大 6 倍**になる。
       * ⚠ **減らす**のではなく**言う** ── user 裁定 A「入れたまま、説明を足す」。
       */
      for (const v of readVersions(r.body)) historyKeys.add(v.assetKey);

      // 添付 entry のリンク行に使う参照(こちらは meta が読めた時だけ = best effort)
      const fmRefs: Array<{ key: string; label: string }> = [];
      for (const [k, v] of Object.entries(parsed.meta)) {
        if (!k.endsWith('asset_key') || typeof v !== 'string' || v === '') continue;
        if (!pathOf.has(v) || fmRefs.some((x) => x.key === v)) continue;
        const nameKey = `${k.slice(0, -'asset_key'.length)}name`;
        const label =
          typeof parsed.meta[nameKey] === 'string' && parsed.meta[nameKey] !== ''
            ? String(parsed.meta[nameKey])
            : m.title || v;
        fmRefs.push({ key: v, label });
      }

      // 🔑 本文の `asset:` 参照 → 相対パス(**宛先だけ**。fence / 素の文章は触らない)。
      // ⚠ **原文全体に掛ける**。`parsed.body` を使って前後を継ぐ形にすると壊れる ──
      // `parseFrontmatter` は返す body の **CRLF を LF へ正規化する**ので、
      // 「残骸は原文の suffix」という長さ演算が CRLF の本文で崩れ、
      // 切り出し位置がずれて**本文に 1 文字混入した**(実測で踏んだ)。
      // 宛先限定の書き換えなら frontmatter 部分を通しても実害が無い
      // 🔑 このノートを置く場所。フォルダは本文が空でなければディレクトリの中の `<フォルダ名>.md`
      const isFolder = isFolderLid.has(r.lid);
      const ownPath = isFolder ? layout.folderFileOf.get(r.lid)! : layout.fileOf.get(r.lid)!;
      const rel = (p: string): string => relativeZipPath(ownPath, p);
      const asset = rewriteAssetLinks(r.body, (key) => {
        const p = pathOf.get(key);
        return p === undefined ? undefined : rel(p);
      });
      const { openFence } = asset;
      // 🔴 ノート同士のリンクは、書き出したファイルへのリンクに書き換える(書き出さなかったノートは題名の字だけ)。
      //    触らなかった物(`![](entry:…)` の埋め込みなど)だけを「開けないリンク」として数える
      //    フォルダへのリンクはディレクトリへ(本文のあるフォルダはその .md へ ── 書くかどうかは本文を読むまで決まらないので、ディレクトリに揃える)
      const noteRewrite = rewriteNoteLinks(asset.text, (lid) => {
        const file = layout.fileOf.get(lid);
        if (file !== undefined) return rel(file);
        const dir = layout.dirOf.get(lid);
        return dir === undefined ? undefined : `${rel(`${dir}/x`).slice(0, -1)}`;
      });
      const text = noteRewrite.text;
      noteLinkCount += noteRewrite.untouched;
      linksToFile += noteRewrite.toFile;
      linksToText += noteRewrite.toText;

      // 書き換えられずに残った参照は**外では開けない** ── 黙って出さない
      ASSET_REF_RE.lastIndex = 0;
      let leftover = 0;
      for (let mm = ASSET_REF_RE.exec(text); mm; mm = ASSET_REF_RE.exec(text)) {
        if (mark(mm[1]!) !== undefined) leftover++;
      }
      if (leftover > 0) {
        warnCapped(
          'leftover-ref',
          'リンクの形になっていない添付への参照の注意',
          `リンクの形になっていない添付への参照 ${leftover} 件はそのまま残ります(外では開けません): ${m.title || m.lid}`,
        );
      }

      // 添付 entry は body が frontmatter だけ ── 何も書かないと**空の .md** になる。
      // 外で開いて中身に辿り着けるよう、参照行を 1 本だけ足す
      const extra: string[] = [];
      for (const ref of fmRefs) {
        const p = rel(pathOf.get(ref.key)!);
        if (text.includes(p) || extra.some((l) => l.includes(p))) continue;
        extra.push(formatAssetRef(ref.label, p, isImageAssetMime(mimeOf.get(ref.key))));
      }

      // 🔴 本文は原文のまま。PKC3 のメタは**原文へ splice** する
      let doc = text;
      if (extra.length > 0) {
        // ⚠ 本文が**開いたままの fence** で終わっていると、足した参照行が
        // コードブロックの中に入って死ぬ ── 添付 entry では唯一の導線(review M-3)
        const close = openFence ? `${doc.endsWith('\n') ? '' : '\n'}${openFence}\n` : '';
        doc += close + `${doc.endsWith('\n') || doc === '' ? '' : '\n'}\n${extra.join('\n')}\n`;
      }
      doc = spliceFrontmatterKeys(doc, mine);

      // 🔴 フォルダはディレクトリとして出してある。本文(前書きを除く)が空なら .md は作らない
      if (isFolder && parsed.body.trim() === '') {
        written.add(r.lid);
        entryCount++;
        continue;
      }
      if (isFolder) folderBodies++;
      // 同じ lid を 2 度返す source でも名前が衝突しない(2 度目は新しい名前を配る ── 前進しないカーソルの検めへ届かせる)
      await w.add(written.has(r.lid) ? layout.claimAgain(ownPath) : ownPath, [doc]);
      written.add(r.lid);
      entryCount++;
    }
    if (done || !next) break;
    if (
      after !== undefined &&
      !(next.entryOrder > after.entryOrder ||
        (next.entryOrder === after.entryOrder && next.lid > after.lid))
    ) {
      throw new Error('本文の読み出しが進みません(カーソルが前進していません)');
    }
    after = next;
  }

  if (entryCount === 0) throw new Error('書き出せるノートが 1 件もありません');
  // 🔴 一覧にあって本文が返らなかった ── 黙って消すと manifest の件数まで嘘になる
  if (entryCount < metas.length) {
    warnings.push(`一覧にあって本文が取れなかったノートが ${metas.length - entryCount} 件あります`);
  }

  // ── 添付: **参照されているものだけ**。中身は Blob をそのまま(コピーしない)
  const missing: string[] = [];
  let assetCount = 0;
  // 🔴 控え(過去の版)の内訳(#213 / 裁定 A)── **入れたうえで言う**
  let historyCount = 0;
  let historyBytes = 0;
  for (const a of assetMetas) {
    if (!used.has(a.key)) continue;
    const blob = await src.getAssetBlob(a.key);
    if (!blob) {
      // 参照は本文に残したまま ── 壊れた参照を隠さない(P6c §4-A と同じ規約)
      missing.push(a.key);
      warnCapped('missing-asset', '中身の無い添付の注意', `添付の中身が見つかりませんでした: ${a.key}`);
      continue;
    }
    await w.add(pathOf.get(a.key)!, [blob]);
    assetCount++;
    // ⚠ **いま使われている実体は数えない** ── 台帳に載っているのは「過去の版」だけで、
    //    いまの版は `attachment.asset_key` に在る(`attachment-versions.ts` の作り)
    if (historyKeys.has(a.key)) {
      historyCount++;
      historyBytes += blob.size;
    }
  }
  if (historyCount > 0) {
    // 🔑 **黙って大きくしない**(#213、裁定 A)。⚠ 「減らせる」とは言わない ──
    //    控えを落とすと、この zip から戻しても履歴が消える(別の話である)
    warnings.push(
      `添付の過去の版 ${historyCount} 件・約 ${humanBytes(historyBytes)} を含みます`,
    );
  }
  const noteLinkWarning = noteLinkNotice(noteLinkCount);
  if (noteLinkWarning !== null) warnings.push(noteLinkWarning);
  if (linksToFile > 0) {
    warnings.push(`ノートへのリンク ${linksToFile} 件を、書き出したノートのファイル(.md)へのリンクに書き換えました`);
  }
  if (linksToText > 0) {
    warnings.push(`書き出さなかったノートへのリンク ${linksToText} 件は、リンクの字だけにしました`);
  }
  const skipped = assetMetas.length - used.size;
  if (skipped > 0) {
    warnings.push(`どの本文からも参照されていない添付 ${skipped} 件は含めませんでした`);
  }

  // ── 落ちるものを刻む(§3-2)
  // 🔑 フォルダの入れ子はディレクトリで表せた ── 落ちるのはそれ以外のつながり(#2225)
  const relations = Math.max(0, allRelations.length - layout.placed);
  const revisionEntries = (await src.listRevisionLids()).length;
  if (folderBodies > 0) {
    warnings.push(`本文のあるフォルダ ${folderBodies} 件は、フォルダの中に同じ名前の .md として出しました`);
  }
  if (layout.multiParent > 0) {
    warnings.push(`2 つ以上のフォルダに入っていたノート ${layout.multiParent} 件は、最初のフォルダにだけ置きました`);
  }
  if (relations > 0) warnings.push(`フォルダの入れ子以外のつながり ${relations} 件は markdown では表せないので落ちます`);
  if (revisionEntries > 0) {
    warnings.push(`履歴を持つノート ${revisionEntries} 件の履歴は落ちます`);
  }
  // 上限で畳んだぶんを最後に言う(黙って減らすと「全部出た」に見える)
  warn.finish();

  await w.add('manifest.json', [
    JSON.stringify(
      {
        format: MD_FORMAT,
        version: MD_VERSION,
        exported_at: exportedAt,
        source_cid: src.cid,
        title: src.title,
        // 🔴 「戻せない」を**機械可読に**刻む。後から見分けられない形にしない
        reversible: false,
        // 🔴 フォルダはディレクトリ、ノートはその中(#2225)。旧い書き出しにはこのキーが無い(平らな形)
        layout: 'folders',
        folder_count: layout.dirs.length,
        note: 'PKC3 から外へ出すための、PKC3 へ取り込み直せない形式です。つながり・履歴は含まれません。',
        entry_count: entryCount,
        asset_count: assetCount,
        // ⚠ `asset_count` に**含まれる**内訳(#213)── 外から見て理由が分かるように
        history_asset_count: historyCount,
        dropped: { relations, revision_entries: revisionEntries },
        missing_assets: missing,
      },
      null,
      2,
    ),
  ]);

  return {
    warnings,
    counts: { entries: entryCount, assets: assetCount, historyAssets: historyCount },
    dropped: { relations, revisionEntries },
  };
}
