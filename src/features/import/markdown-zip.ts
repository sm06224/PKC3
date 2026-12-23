/**
 * 🔴 **PKC の書き出しではない zip(フォルダごと固めた Markdown)を、階層ごと取り込む**
 * (user 指示 2026-12-17「pkc3 ではない zip でも階層を維持して取り込みたい」)。
 *
 * OS の「圧縮」で作った zip・ほかのノートアプリの書き出し・PKC3 自身の Markdown の zip
 * (`pkc3-markdown`)を、次の形で取り込む。**純関数**(I/O も採番もしない。採番は呼び側の口)。
 *
 * - zip の中のフォルダ → PKC3 のフォルダ(同じ名前・同じ入れ子)。
 * - `.md` / `.markdown` / `.txt` → ノート(題名・種類の決め方は 1 件の取り込みと同じ `readPlainMarkdown`)。
 * - それ以外のファイル(画像・PDF など):
 *   - **どこかのノートの本文から相対パスで参照されている** → 添付の中身(asset)だけにして、
 *     本文の参照を `asset:<key>` へ書き換える(画面で画像がそのまま出る)。
 *   - **どこからも参照されていない** → 置かれていたフォルダの中に**添付のノート**として置く(黙って捨てない)。
 * - ノートからノートへの相対リンク(`[次](../b.md)`)は `entry:<lid>` へ書き換える(取り込んだ後もつながる)。
 *   見出しを指す `b.md#起床` は、PKC3 自身の見出しリンクと同じ `entry:<lid>#h/起床` にする(#2228 / Q-005)。
 * - 中身が無くなったフォルダ(参照された画像だけが入っていた `images/` など)は作らない。
 * - PKC3 の書き出しのフォルダ自身の `.md`(`F/F.md`、前書き `archetype: folder`)は、ディレクトリ `F` の
 *   フォルダそのものにする(題名・本文はその `.md` から。#2225)── 別のノートにしない。
 * - OS が勝手に入れるゴミ(`__MACOSX/`・`.DS_Store`・`Thumbs.db`・`desktop.ini`・`.` で始まる名前)は無視する。
 *   ⚠ OS のゴミ以外の `.` で始まる名前(`.obsidian/` など)は、除いた件数を結果に出す(#2229 / Q-006)。
 * - zip の中の**空のフォルダ**(フォルダの行だけがある物)もフォルダにする(#2229 / Q-006、user 裁定 2026-12-21)。
 *
 * ⚠ **本文は原文のまま**(1 件の取り込みと同じ規律)。書き換えるのは解決できたリンクの宛先だけ。
 */
import { scanLinks, rewriteLinkDests } from '../markdown/link-scan';
import {
  isMarkdownFileName,
  isPlainTextFileName,
  readPlainMarkdown,
  stampOfMeta,
} from './plain-markdown';
import { attachmentBody } from '../flavor/attachment-flavor';
import { foldBreaks, importTitleOf } from './fold-breaks';
import { parseFrontmatter } from '../markdown/frontmatter';
import { STRUCTURAL } from '../relation/kinds';
import { slugifyHeading } from '../markdown/markdown-toc';

/** zip の中の 1 ファイル(フォルダの行は渡さない)。 */
export interface MarkdownZipFile {
  /** zip の中のパス(`/` 区切り)。 */
  readonly path: string;
  /** ノートにするファイル(md / txt)の中身。添付にするファイルは `undefined`。 */
  readonly text?: string;
  /** 添付にするファイルの、置いた後の在り処。ノートにするファイルは `undefined`。 */
  readonly asset?: {
    readonly key: string;
    readonly mime: string;
    readonly size: number;
    readonly hash: string | null;
  };
}

export interface MarkdownZipNote {
  readonly lid: string;
  readonly title: string;
  readonly archetype: string;
  readonly body: string;
  /** 前書きの `created_at`(DB の形)。無い・読めないなら `null`(取り込んだ時刻になる)。#2226 */
  readonly createdAt?: string | null;
  /** 前書きの `updated_at`(DB の形)。無い・読めないなら `null`(取り込んだ時刻になる)。#2226 */
  readonly updatedAt?: string | null;
}

/**
 * 前書きの日付(#2226 / Q-002)。前書きが無ければ読まない。
 * 🔴 前書きに日付が無いノートは**取り込んだ時刻**にする(user 裁定 2026-12-23「今のまま」)── zip の中のファイルの更新日時は使わない。
 */
function datesOf(text: string, nowMs: number): { createdAt: string | null; updatedAt: string | null } {
  if (!text.startsWith('---')) return { createdAt: null, updatedAt: null };
  const { meta } = parseFrontmatter(text);
  return { createdAt: stampOfMeta(meta['created_at'], nowMs), updatedAt: stampOfMeta(meta['updated_at'], nowMs) };
}

export interface MarkdownZipPlan {
  /** フォルダ → ノート・添付の順(フォルダは浅い順。親が子より先)。 */
  readonly notes: MarkdownZipNote[];
  readonly relations: Array<{ id: string; fromLid: string; toLid: string; kind: string }>;
  readonly counts: { folders: number; notes: number; attachments: number; linkedFiles: number };
  readonly warnings: string[];
}

export interface MarkdownZipIds {
  genLid(): string;
  genRelationId(): string;
}

/** PKC3 自身の Markdown の zip の目録(取り込まない)。 */
const OWN_MANIFEST = 'manifest.json';

/**
 * 🔑 **無視するパス**(OS が勝手に入れる物)。
 * ⚠ `.` で始まる名前はフォルダごと無視する(`.git/`・`.obsidian/` など、ノートではない設定の置き場)。
 */
export function isJunkZipPath(path: string): boolean {
  const parts = path.split('/').filter((p) => p !== '');
  if (parts.length === 0) return true;
  if (parts[0] === '__MACOSX') return true;
  if (parts.some((p) => p.startsWith('.'))) return true;
  const base = parts[parts.length - 1]!.toLowerCase();
  return base === 'thumbs.db' || base === 'desktop.ini';
}

/**
 * OS が勝手に入れる物か(`__MACOSX/`・`.DS_Store`・AppleDouble の `._*`・`Thumbs.db`・`desktop.ini`)。
 * ⚠ `isJunkZipPath` の一部 ── こちらは除いても**数えない**(user が入れた物ではない)。
 */
export function isOsJunkZipPath(path: string): boolean {
  const parts = path.split('/').filter((p) => p !== '');
  if (parts.length === 0) return true;
  if (parts[0] === '__MACOSX') return true;
  const base = parts[parts.length - 1]!.toLowerCase();
  return base === '.ds_store' || base.startsWith('._') || base === 'thumbs.db' || base === 'desktop.ini';
}

/**
 * 🔴 **`.` で始まる名前で除いたファイルの数**(#2229 / Q-006)。OS のゴミとフォルダの行は数えない。
 * 直す前は `.hidden/秘密.md` のようなノートが、結果の欄にも件数にも出ずに消えていた。
 */
export function countDotNamedFiles(entries: ReadonlyArray<{ readonly name: string; readonly isDirectory: boolean }>): number {
  let n = 0;
  for (const e of entries) {
    if (e.isDirectory || e.name.endsWith('/')) continue;
    if (isJunkZipPath(e.name) && !isOsJunkZipPath(e.name)) n++;
  }
  return n;
}

/** ノートにするファイルか(1 件の取り込みと同じ判定)。 */
export function isNoteFilePath(path: string): boolean {
  return isMarkdownFileName(path) || isPlainTextFileName(path);
}

/**
 * zip が「フォルダごとの Markdown」として取り込めるか(ファイル名の一覧だけで決める)。
 * ⚠ ゴミを除いて、ノートにするファイルが 1 つ以上あること ── 画像だけの zip は添付で入れる物なので、ここでは受けない。
 */
export function looksLikeMarkdownZip(paths: readonly string[]): boolean {
  return paths.some((p) => !p.endsWith('/') && !isJunkZipPath(p) && isNoteFilePath(p));
}

/** 取り込む対象のファイルか(ゴミと PKC3 の目録を除く)。 */
export function isImportableZipFile(path: string, ownExport: boolean): boolean {
  if (path.endsWith('/') || isJunkZipPath(path)) return false;
  if (ownExport && path === OWN_MANIFEST) return false;
  return true;
}

const dirOf = (path: string): string => {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
};
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * 本文の相対参照を、zip の中のパスへ解く。解けない(外部 URL・絶対パス・zip の外へ出る)なら `null`。
 * ⚠ `?…` と `#…` は外す。`%20` などは戻す(戻せない書き方は字のまま試す)。
 */
export function resolveZipRef(fromPath: string, dest: string): string | null {
  const raw = dest.trim();
  if (raw === '' || raw.startsWith('#') || raw.startsWith('/') || raw.startsWith('//')) return null;
  // 🔴 scheme 付き(`https:` `asset:` `entry:` `mailto:` など)は外の物。Windows のドライブ(`C:\`)も手元の PC の物
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return null;
  let path = raw.replace(/[?#].*$/, '').replace(/\\/g, '/');
  try {
    path = decodeURIComponent(path);
  } catch {
    /* 戻せない書き方は字のまま */
  }
  const out = dirOf(fromPath) === '' ? [] : dirOf(fromPath).split('/');
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null; // zip の外
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.length === 0 ? null : out.join('/');
}

/**
 * 🔴 **リンクの宛先の `#…` を、PKC3 の見出しへの飛び先(`#h/<見出しの id>`)にする**(#2228 / Q-005)。
 * 直す前は `other.md#見出し` の `#` 以降が黙って落ち、リンクは相手のノートの先頭へ飛んでいた。
 * 見出しの id は画面の「章の参照をコピー」と同じ `slugifyHeading`(`## 起床` → `起床`、`## Wake up` → `wake-up`)。
 * 外のアプリが書く `#wake-up`(GitHub の形)も、見出しの字そのもの(`#Wake up`)も同じ id になる。
 * 飛び先が無い・作れないなら `''`(先頭へ飛ぶ。今までと同じ)。
 */
export function headingFragmentOf(dest: string): string {
  const i = dest.indexOf('#');
  if (i < 0) return '';
  let frag = dest.slice(i + 1).trim();
  try {
    frag = decodeURIComponent(frag);
  } catch {
    /* 戻せない書き方は字のまま */
  }
  // PKC3 自身の形(`#h/…`)は中身だけを取り直す
  if (frag.startsWith('h/')) frag = frag.slice(2);
  const id = slugifyHeading(frag);
  return id === '' ? '' : `#h/${id}`;
}

/** 並べ方: 名前順(数字は数として)。⚠ 大小を区別しない。 */
const byName = (a: string, b: string): number =>
  a.localeCompare(b, 'ja', { numeric: true, sensitivity: 'base' });

/**
 * zip の中身から、作るフォルダ・ノート・添付と、そのつながりを決める。
 *
 * @param files ゴミを除いたファイル(フォルダの行は含めない)。`text` か `asset` のどちらかを持つ
 */
export function planMarkdownZip(
  files: readonly MarkdownZipFile[],
  ids: MarkdownZipIds,
  /** zip の中のフォルダの行(`a/b/`)。**中に何も無い**物だけをフォルダとして足す(#2229)。ゴミのパスは無視する。 */
  dirEntries: readonly string[] = [],
  /** いまの時刻(前書きの日付が未来なら捨てる。#2226)。 */
  nowMs: number = Date.now(),
): MarkdownZipPlan {
  const warnings: string[] = [];
  const sorted = [...files].sort((a, b) => byName(a.path, b.path));
  const notesByPath = new Map<string, string>(); // path → lid(md / txt)
  for (const f of sorted) if (f.text !== undefined) notesByPath.set(f.path, ids.genLid());
  // 大小だけ違う参照(`Image.PNG` と書いて `image.png` が在る)も拾う ── Windows / macOS で作った zip では普通に起きる
  const lowerIndex = new Map<string, string>();
  for (const f of sorted) if (!lowerIndex.has(f.path.toLowerCase())) lowerIndex.set(f.path.toLowerCase(), f.path);
  const byPath = new Map(sorted.map((f) => [f.path, f] as const));
  const find = (p: string): MarkdownZipFile | undefined => byPath.get(p) ?? byPath.get(lowerIndex.get(p.toLowerCase()) ?? '');

  // ── ノートの本文: 解けた相対参照だけ書き換える
  const referenced = new Set<string>();
  let ownAttachments = 0;
  const notes: MarkdownZipNote[] = [];
  const placed: Array<{ lid: string; dir: string }> = [];
  /** ディレクトリ → そのフォルダ自身の `.md`(PKC3 の書き出し。#2225)。 */
  const folderMeta = new Map<
    string,
    { lid: string; title: string; body: string; createdAt: string | null; updatedAt: string | null }
  >();
  // 🔑 PKC3 自身の Markdown の zip の添付(`archetype: attachment` の .md + `assets/<旧key>.<ext>`)は、添付のノートへ戻す
  const byStem = new Map<string, MarkdownZipFile>();
  for (const f of sorted) {
    if (f.asset === undefined) continue;
    const base = baseOf(f.path);
    const dot = base.lastIndexOf('.');
    byStem.set(dot > 0 ? base.slice(0, dot) : base, f);
  }
  // PKC3 自身の書き出しの添付の .md は先に見分ける ── 添付のノートへ戻るので、見出しの飛び先は付けない(#2228)
  const ownOf = new Map<string, ReturnType<typeof ownAttachmentOf>>();
  for (const f of sorted) if (f.text !== undefined) ownOf.set(f.path, ownAttachmentOf(f.text, byStem));
  for (const f of sorted) {
    if (f.text === undefined) continue;
    const text = f.text;
    const own = ownOf.get(f.path) ?? null;
    if (own !== null) {
      referenced.add(own.file.path);
      const lid = notesByPath.get(f.path)!;
      const a = own.file.asset!;
      notes.push({
        lid,
        title: importTitleOf(own.title),
        archetype: 'attachment',
        body: attachmentBody({ name: own.name, mime: a.mime, size: a.size, assetKey: a.key, hash: a.hash }),
        ...datesOf(text, nowMs),
      });
      placed.push({ lid, dir: dirOf(f.path) });
      ownAttachments++;
      continue;
    }
    const sites = scanLinks(text).sites;
    const body =
      sites.length === 0
        ? text
        : rewriteLinkDests(text, sites, (site) => {
            const target = resolveZipRef(f.path, site.dest);
            if (target === null) return undefined;
            const hit = find(target);
            if (hit === undefined) return undefined;
            if (hit.asset !== undefined) {
              referenced.add(hit.path);
              return `asset:${hit.asset.key}`;
            }
            const lid = notesByPath.get(hit.path);
            // ⚠ 画像として置かれたノート(`![](a.md)`)は書き換えない ── 埋め込みの意味が変わる
            if (lid === undefined || site.image) return undefined;
            // 🔴 見出しを指していたら、その見出しへ飛ぶ形にする(#2228)。添付に戻る .md には付けない
            const isOwnAttachment = (ownOf.get(hit.path) ?? null) !== null;
            return `entry:${lid}${isOwnAttachment ? '' : headingFragmentOf(site.dest)}`;
          });
    const read = readPlainMarkdown(body, baseOf(f.path));
    for (const w of read.warnings) warnings.push(`「${f.path}」: ${w}`);
    const lid = notesByPath.get(f.path)!;
    const dir = dirOf(f.path);
    // 🔴 フォルダ自身の .md(#2225)── ディレクトリのフォルダの題名・本文にする。ほかのノートからのリンクも同じ lid で届く
    if (read.archetype === 'folder' && dir !== '' && !folderMeta.has(dir)) {
      folderMeta.set(dir, { lid, title: read.title, body: read.body, ...datesOf(text, nowMs) });
      continue;
    }
    // 🔴 前書きの日付を引き継ぐ(#2226 / Q-002)── 取り込み直しで全部が「いま」にならない
    notes.push({ lid, title: read.title, archetype: read.archetype, body: read.body, ...datesOf(text, nowMs) });
    placed.push({ lid, dir });
  }

  // ── 参照されなかったファイルは、置かれていたフォルダの中に添付のノートとして置く
  let attachments = 0;
  for (const f of sorted) {
    if (f.asset === undefined || referenced.has(f.path)) continue;
    const lid = ids.genLid();
    const name = foldBreaks(baseOf(f.path));
    notes.push({
      lid,
      title: importTitleOf(name),
      archetype: 'attachment',
      body: attachmentBody({ name, mime: f.asset.mime, size: f.asset.size, assetKey: f.asset.key, hash: f.asset.hash }),
    });
    placed.push({ lid, dir: dirOf(f.path) });
    attachments++;
  }

  // ── フォルダ: 中身(ノート・添付)を持つフォルダと、その祖先だけを作る
  const dirs = new Set<string>();
  for (const p of placed) {
    for (let d = p.dir; d !== ''; d = dirOf(d)) dirs.add(d);
  }
  // 🔴 zip の中の空のフォルダ(フォルダの行だけ)も作る(#2229 / Q-006、user 裁定 2026-12-21「空フォルダも作る」)。
  //    ⚠ 中にファイルがある行は足さない ── 参照された画像だけが入っていた `img/` を作らない規則を崩さない
  if (dirEntries.length > 0) {
    const occupied = new Set<string>();
    for (const f of files) for (let x = dirOf(f.path); x !== ''; x = dirOf(x)) occupied.add(x);
    for (const raw of dirEntries) {
      const d = raw.replace(/\/+$/, '');
      if (d === '' || isJunkZipPath(`${d}/`) || occupied.has(d)) continue;
      for (let x = d; x !== ''; x = dirOf(x)) dirs.add(x);
    }
  }
  // フォルダ自身の .md があるフォルダは、中が空でも作る(PKC3 の書き出しの空のフォルダ)
  for (const fd of folderMeta.keys()) {
    for (let d = fd; d !== ''; d = dirOf(d)) dirs.add(d);
  }
  const folderLid = new Map<string, string>();
  const folders: MarkdownZipNote[] = [];
  // 浅い順 → 名前順(親が子より先に並ぶ)
  const dirList = [...dirs].sort((a, b) => a.split('/').length - b.split('/').length || byName(a, b));
  for (const d of dirList) {
    const meta = folderMeta.get(d);
    const lid = meta?.lid ?? ids.genLid();
    folderLid.set(d, lid);
    folders.push({
      lid,
      title: meta?.title ?? importTitleOf(baseOf(d)),
      archetype: 'folder',
      body: meta?.body ?? '',
      createdAt: meta?.createdAt ?? null,
      updatedAt: meta?.updatedAt ?? null,
    });
  }
  const relations: MarkdownZipPlan['relations'] = [];
  for (const d of dirList) {
    const parent = dirOf(d);
    if (parent === '') continue;
    relations.push({ id: ids.genRelationId(), fromLid: folderLid.get(parent)!, toLid: folderLid.get(d)!, kind: STRUCTURAL });
  }
  for (const p of placed) {
    if (p.dir === '') continue;
    relations.push({ id: ids.genRelationId(), fromLid: folderLid.get(p.dir)!, toLid: p.lid, kind: STRUCTURAL });
  }

  return {
    notes: [...folders, ...notes],
    relations,
    /**
     * 🔴 **件数は出来上がった物の種類から数える**(#2245 / Q-008)。直す前はパスの数から引いていたので、
     *   フォルダ自身の .md にならなかった `archetype: folder` の .md(いちばん上に置かれた物・同じディレクトリの 2 つ目)が、
     *   フォルダとして作られるのにノートに数えられていた(通知「フォルダ 0 件・ノート 2 件」で実際はフォルダ 1・ノート 1)。
     */
    counts: {
      folders: folders.length + notes.filter((n) => n.archetype === 'folder').length,
      notes: notes.filter((n) => n.archetype !== 'folder' && n.archetype !== 'attachment').length,
      attachments: notes.filter((n) => n.archetype === 'attachment').length,
      linkedFiles: referenced.size - ownAttachments,
    },
    warnings,
  };
}

/**
 * PKC3 の Markdown の zip が書いた添付の .md(前書きに `archetype: attachment` と `attachment.asset_key`)なら、
 * zip の中の本体(`assets/<key>.<ext>`)と組にして返す。本体が無ければ `null`(ふつうのノートとして読む)。
 */
function ownAttachmentOf(
  text: string,
  byStem: ReadonlyMap<string, MarkdownZipFile>,
): { file: MarkdownZipFile; name: string; title: string } | null {
  if (!text.startsWith('---')) return null;
  const { meta } = parseFrontmatter(text);
  if (meta['archetype'] !== 'attachment') return null;
  const key = meta['attachment.asset_key'];
  if (typeof key !== 'string' || key === '') return null;
  const file = byStem.get(key);
  if (file === undefined) return null;
  const nameRaw = meta['attachment.name'];
  const name = foldBreaks(typeof nameRaw === 'string' && nameRaw !== '' ? nameRaw : baseOf(file.path));
  const titleRaw = meta['title'];
  const title = typeof titleRaw === 'string' && titleRaw.trim() !== '' ? titleRaw : name;
  return { file, name, title };
}
