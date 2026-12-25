/**
 * P6d 段④: md ZIP(`.md.zip`)── **PKC3 を捨てても読める形で外に出す**。
 *
 * 1 entry = 1 `.md`、添付は `assets/<key>.<ext>`。🔴 フォルダの入れ子は**ディレクトリ**で出す
 * (#2225 / user 裁定 2026-12-21「zip の中にフォルダの階層をそのまま作る」)── フォルダ「F」は `F/`、
 * フォルダ自身の `.md`(題名・種類・本文)は `F/F.md`、中のノートは `F/題名.md`。本文中の `asset:<key>` は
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
import { STRUCTURAL } from '@features/relation/kinds';
import { kindSlot, type KindTally } from '@features/entry-kind-count';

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
    /** 🔴 `entries` の種類ごとの内訳(#2339)── 知らせで全部を「ノート」と数えないため。 */
    kinds: KindTally;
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

  /** 先に使うと決まっている名前(いちばん上の `assets` ・ `manifest.json`)を取っておく。 */
  reserve(name: string): void {
    this.taken.add(fold(name));
  }

  /** ディレクトリの名前(拡張子なし)。⚠ 同じディレクトリのファイルと**同じ名前の集合**で一意にする。 */
  claimDir(base: string): string {
    if (!this.taken.has(fold(base))) {
      this.taken.add(fold(base));
      return base;
    }
    let n = this.next.get(fold(base)) ?? 2;
    for (;;) {
      const name = `${base}-${n}`;
      n++;
      if (!this.taken.has(fold(name))) {
        this.taken.add(fold(name));
        this.next.set(fold(base), n);
        return name;
      }
    }
  }

  claim(base: string, ext: string): string {
    const key = fold(`${base}.${ext}`);
    if (!this.taken.has(key)) {
      this.taken.add(key);
      return `${base}.${ext}`;
    }
    let n = this.next.get(fold(base)) ?? 2;
    for (;;) {
      const name = `${base}-${n}.${ext}`;
      n++;
      if (!this.taken.has(fold(name))) {
        this.taken.add(fold(name));
        this.next.set(fold(base), n);
        return name;
      }
    }
  }
}

const dirOfZipPath = (path: string): string => {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
};
const joinZipPath = (dir: string, name: string): string => (dir === '' ? name : `${dir}/${name}`);

/**
 * `fromDir` の中のファイルから `to`(zip の中のパス)を指す相対パス(`../../assets/x.png`)。
 * ⚠ 区切りは `/` だけ(zip とリンクの宛先の綴り)。
 */
export function relativeZipPath(fromDir: string, to: string): string {
  const from = fromDir === '' ? [] : fromDir.split('/');
  const parts = to.split('/');
  let i = 0;
  while (i < from.length && i < parts.length - 1 && from[i] === parts[i]) i++;
  return [...Array.from({ length: from.length - i }, () => '..'), ...parts.slice(i)].join('/');
}

/** `planMarkdownLayout` の結果。 */
export interface MarkdownLayout {
  /** lid → zip の中の `.md` のパス(`F/G/題名.md`。フォルダは `F/F.md`)。 */
  readonly pathOf: ReadonlyMap<string, string>;
  /** ディレクトリで表したフォルダの数。 */
  readonly folders: number;
  /** ディレクトリで表せた(= 落ちない)フォルダの入れ子のつながりの数。 */
  readonly representedRelations: number;
  /** 2 つ以上のフォルダに入っていて、1 つ目のフォルダにだけ置いたノートの数。 */
  readonly multiParent: number;
  /** 同じ lid を 2 度返す源のために、同じディレクトリで別の名前を配る。 */
  claimAgain(lid: string, title: string): string;
}

/**
 * 🔴 **書き出すノートの置き場所**(#2225 / Q-001)。フォルダ(`archetype: folder`)の入れ子をディレクトリで表す。
 *
 * - 親は「フォルダ → 子」の入れ子のつながり(`structural`)で、**一緒に書き出すフォルダ**だけ。親が書き出しに無い
 *   ノート(フォルダの一部だけの書き出し)は、いちばん上に置く。
 * - 2 つ以上のフォルダに入っているノートは、つながりの順で 1 つ目のフォルダにだけ置く(ほかは落ちるので数えて言う)。
 * - 入れ子が輪になっていたら(壊れたデータ)、輪を切ったフォルダをいちばん上に置く(止まらない)。
 * - 名前はディレクトリごとに一意(大文字小文字・正規化を同一視)。別のフォルダの同じ題名は番号なしで並ぶ。
 * - いちばん上の `assets`(添付)と `manifest.json`(目録)はフォルダの名前に使わない。
 * ⚠ 名前を配る順は一覧の順 ── フォルダの無いデータでは、これまでと 1 字も変わらない。
 */
export function planMarkdownLayout(
  metas: ReadonlyArray<{ lid: string; title: string; archetype: string }>,
  relations: ReadonlyArray<{ from_lid: string; to_lid: string; kind: string }>,
): MarkdownLayout {
  const titleOf = new Map(metas.map((m) => [m.lid, m.title]));
  const isFolder = new Set(metas.filter((m) => m.archetype === 'folder').map((m) => m.lid));
  const parentOf = new Map<string, string>();
  const extra = new Set<string>();
  for (const r of relations) {
    if (r.kind !== STRUCTURAL || !isFolder.has(r.from_lid) || !titleOf.has(r.to_lid) || r.from_lid === r.to_lid) continue;
    const had = parentOf.get(r.to_lid);
    if (had === undefined) parentOf.set(r.to_lid, r.from_lid);
    else if (had !== r.from_lid) extra.add(r.to_lid);
  }
  // 輪を切る(壊れたデータでも止まらない)
  for (const lid of isFolder) {
    const seen = new Set<string>();
    let cur = lid;
    for (let p = parentOf.get(cur); p !== undefined; p = parentOf.get(cur)) {
      seen.add(cur);
      if (seen.has(p)) {
        parentOf.delete(cur);
        break;
      }
      cur = p;
    }
  }

  const allocators = new Map<string, NameAllocator>();
  const allocatorOf = (dir: string): NameAllocator => {
    let a = allocators.get(dir);
    if (a === undefined) {
      a = new NameAllocator();
      if (dir === '') {
        a.reserve(ASSET_DIR.replace(/\/$/, ''));
        a.reserve('manifest.json');
      }
      allocators.set(dir, a);
    }
    return a;
  };
  allocatorOf('');
  const dirOfFolder = new Map<string, string>();
  const folderDir = (lid: string): string => {
    const known = dirOfFolder.get(lid);
    if (known !== undefined) return known;
    const parent = parentOf.get(lid);
    const parentDir = parent === undefined ? '' : folderDir(parent);
    const dir = joinZipPath(parentDir, allocatorOf(parentDir).claimDir(slugForTitle(titleOf.get(lid) ?? lid)));
    dirOfFolder.set(lid, dir);
    return dir;
  };

  const pathOf = new Map<string, string>();
  for (const m of metas) {
    if (pathOf.has(m.lid)) continue;
    let dir: string;
    if (isFolder.has(m.lid)) dir = folderDir(m.lid);
    else {
      const parent = parentOf.get(m.lid);
      dir = parent === undefined ? '' : folderDir(parent);
    }
    pathOf.set(m.lid, joinZipPath(dir, allocatorOf(dir).claim(slugForTitle(m.title), 'md')));
  }
  let representedRelations = 0;
  for (const r of relations) {
    if (r.kind === STRUCTURAL && parentOf.get(r.to_lid) === r.from_lid) representedRelations++;
  }
  return {
    pathOf,
    folders: dirOfFolder.size,
    representedRelations,
    multiParent: extra.size,
    claimAgain(lid, title) {
      const dir = dirOfZipPath(pathOf.get(lid) ?? '');
      return joinZipPath(dir, allocatorOf(dir).claim(slugForTitle(title), 'md'));
    },
  };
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
  const relationRows = await src.listRelations();
  /**
   * 🔴 **書き出す .md の置き場所は先に配る**(#1163 依頼 116-3)── ノート同士のリンクを、リンク先のファイルへ書き換えるため。
   * ⚠ 配る順は一覧の順(本文を読む順と同じ)。同じ題名の番号(`-2`)の付き方は変えない。
   * 🔴 フォルダの入れ子はディレクトリで出す(#2225 / Q-001)。
   */
  const layout = planMarkdownLayout(metas, relationRows);
  const mdNameOf = layout.pathOf;
  const written = new Set<string>();
  const used = new Set<string>();
  /** 控え(`attachment.history` に載っている過去の版)の key。#213 の内訳に使う。 */
  const historyKeys = new Set<string>();
  let entryCount = 0;
  const kinds = { notes: 0, attachments: 0, folders: 0, smart: 0 };
  /** 本文の中のノートへのリンク(`entry:…`)の数。外では開けないので最後に言う(#1087)。 */
  let noteLinkCount = 0;
  /** ファイルへのリンクに書き換えた数 / 題名の字だけにした数(#1163 依頼 116-3)。 */
  let linksToFile = 0;
  let linksToText = 0;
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
      // 🔑 宛先は**このノートのディレクトリからの相対パス**(#2225)── `F/G/n.md` から添付は `../../assets/…`
      const here = dirOfZipPath(mdNameOf.get(r.lid)!);
      const rel = (p: string | undefined): string | undefined => (p === undefined ? undefined : relativeZipPath(here, p));
      const asset = rewriteAssetLinks(r.body, (key) => rel(pathOf.get(key)));
      const { openFence } = asset;
      // 🔴 ノート同士のリンクは、書き出したファイルへのリンクに書き換える(書き出さなかったノートは題名の字だけ)。
      //    触らなかった物(`![](entry:…)` の埋め込みなど)だけを「開けないリンク」として数える
      const noteRewrite = rewriteNoteLinks(asset.text, (lid) => rel(mdNameOf.get(lid)));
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
        const p = rel(pathOf.get(ref.key))!;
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

      // 同じ lid を 2 度返す source でも名前が衝突しない(2 度目は新しい名前を配る ── 前進しないカーソルの検めへ届かせる)
      await w.add(written.has(r.lid) ? layout.claimAgain(r.lid, m.title) : mdNameOf.get(r.lid)!, [doc]);
      written.add(r.lid);
      entryCount++;
      kinds[kindSlot(m.archetype)] += 1;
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
  // 🔴 フォルダの入れ子はディレクトリで表したので落ちない(#2225)。落ちるのはそれ以外のつながり
  const relations = relationRows.length - layout.representedRelations;
  const revisionEntries = (await src.listRevisionLids()).length;
  if (layout.multiParent > 0) {
    warnings.push(
      `2 つ以上のフォルダに入っているノート ${layout.multiParent} 件は、1 つ目のフォルダにだけ置きました`,
    );
  }
  if (relations > 0) warnings.push(`つながり ${relations} 件は markdown では表せないので落ちます`);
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
        note: 'PKC3 から外へ出すための形式です。フォルダの入れ子はディレクトリで表します。フォルダの入れ子以外のつながり・履歴は含まれないので、PKC3 へ取り込み直しても元どおりにはなりません。',
        entry_count: entryCount,
        // フォルダの数(#2225)。フォルダは `entry_count` にも入る(フォルダ自身の .md がある)
        folder_count: layout.folders,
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
    counts: { entries: entryCount, kinds, assets: assetCount, historyAssets: historyCount },
    dropped: { relations, revisionEntries },
  };
}
