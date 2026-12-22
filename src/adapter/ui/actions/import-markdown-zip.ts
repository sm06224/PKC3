/**
 * 🔴 **フォルダごと固めた Markdown の zip の取込**(user 指示 2026-12-17「pkc3 ではない zip でも階層を維持して取り込みたい」)。
 *
 * 入口は `import-pkc2.ts` の 2 か所:
 * - 「PKC の書き出しではない zip」の分岐(旧版のテンプレートでなく、中に .md / .txt が 1 つ以上あるとき)
 * - PKC3 自身の Markdown の zip(`pkc3-markdown`)── これまで「展開して .md を選んで」と断っていた物
 *
 * 読む規則(フォルダ・リンクの付け替え・添付の扱い)は `features/import/markdown-zip.ts`(pure)。
 * ⚠ 順序は **bytes が先、ノートが後**(バックアップの取込と同じ)── ノートを書いてから添付が書けないと、
 *   画面に壊れた画像が残る。書けた添付がどのノートからも指されずに残っても、「使われていない添付を消す」で回収できる。
 */
import { humanBytes } from '@features/human-bytes';
import { errorText, isQuotaFailure } from '@features/error-text';
import { markName } from '@features/message/message-log';
import { readZipDirectory, readZipEntry, unwrapSingleTopDir, ZipReadError } from '@features/import/zip-reader';
import {
  countDotNamedFiles,
  isImportableZipFile,
  isJunkZipPath,
  isNoteFilePath,
  planMarkdownZip,
  type MarkdownZipFile,
} from '@features/import/markdown-zip';
import { IMPORT_TEXT_MAX_BYTES, SJIS_GUESS_NOTE, decodeImportTextInfo } from '@features/import/text-decode';
import { extractMeta } from '@features/flavor';
import type { EntryUpsert } from '@adapter/platform/storage/schema';
import { assetKeyFromHash, identifyBytes } from '@adapter/platform/storage/asset-key';
import { resolveMime } from './attach';
import type { ImportDeps } from './import-pkc2';

/** 1 つの zip から取り込むファイルの数の上限(ゴミを除く)。 */
export const MARKDOWN_ZIP_MAX_FILES = 5000;

/** zip の中にノートにするファイル(.md / .txt)が在るか(中央ディレクトリだけ見る。壊れた zip は false)。 */
export async function isMarkdownZip(file: Blob): Promise<boolean> {
  try {
    return (await readZipDirectory(file)).some((e) => !e.isDirectory && isImportableZipFile(e.name, false) && isNoteFilePath(e.name));
  } catch {
    return false;
  }
}

/**
 * フォルダごとの Markdown の zip を取り込む。⚠ 失敗は `fail`(可視)で終え、成功は取り込んだ件数。
 * @param ownExport PKC3 自身の Markdown の zip か(目録を読まない・包んだフォルダを剥がす)
 */
export async function importMarkdownZip(
  deps: ImportDeps,
  file: File,
  ownExport: boolean,
  fail: (msg: string) => null,
  clearProgress: () => void,
): Promise<number | null> {
  const files: MarkdownZipFile[] = [];
  const skipped: string[] = [];
  /** 読み方の注意(Shift_JIS と判断して読んだファイル。#2227)。取り込みは済んでいる物なので `skipped` とは分ける。 */
  const decodeNotes: string[] = [];
  let quotaHit = false;
  /** zip の中のフォルダの行(空のフォルダを作るため。#2229)。 */
  let dirEntries: string[] | undefined;
  try {
    const raw = await readZipDirectory(file);
    // 🔑 PKC3 の書き出しは、いちばん上に目録(manifest.json)がある形 ── 包んだフォルダ(展開して zip にし直した物)は剥がす。
    //    PKC3 の書き出しのフォルダはディレクトリで入っている(#2225)ので、剥がした後はほかの zip と同じに読む。
    //    ほかの zip は**一番上のフォルダも 1 段のフォルダとして残す**(「X を圧縮」した zip は「X」フォルダになる)
    const dir = ownExport ? unwrapSingleTopDir(raw).entries : raw;
    const targets = dir.filter((e) => !e.isDirectory && isImportableZipFile(e.name, ownExport));
    dirEntries = dir.filter((e) => e.isDirectory && !isJunkZipPath(e.name)).map((e) => e.name);
    // 🔴 `.` で始まる名前で除いた物を黙って消さない(#2229 / Q-006)。除くのは今のまま(設定の置き場とみなす)
    const dotNamed = countDotNamedFiles(dir);
    if (dotNamed > 0) {
      skipped.push(`「.」で始まる名前のファイル ${String(dotNamed)} 件は、設定などの置き場とみなして取り込みませんでした`);
    }
    if (targets.length > MARKDOWN_ZIP_MAX_FILES) {
      return fail(
        `「${markName(file.name)}」はファイルが多すぎます(${String(MARKDOWN_ZIP_MAX_FILES)} 個まで。ノートは 1 件も追加されていません)`,
      );
    }
    const known = new Set(await deps.listStoredBlobKeys());
    for (const e of targets) {
      if (isNoteFilePath(e.name)) {
        if (e.uncompressedSize > IMPORT_TEXT_MAX_BYTES) {
          skipped.push(`「${e.name}」は大きすぎるので取り込みませんでした(${humanBytes(IMPORT_TEXT_MAX_BYTES)} まで)`);
          continue;
        }
        const bytes = new Uint8Array(await (await readZipEntry(file, e)).arrayBuffer());
        // 🔴 Shift_JIS と推測して読んだら、1 件の取り込みと同じ注意を出す(#2227 / Q-004)── 化けても気づけるように
        const read = decodeImportTextInfo(bytes);
        if (read.used === 'sjis') decodeNotes.push(`「${e.name}」: ${SJIS_GUESS_NOTE}`);
        files.push({ path: e.name, text: read.text });
        continue;
      }
      try {
        const blob = await readZipEntry(file, e);
        const view = new Uint8Array(await blob.arrayBuffer());
        // 🔑 key = 中身のハッシュ(添付・バックアップの取込と同じ規則 `assetKeyFromHash`)。口が無い環境はその場で回す
        const { key, hash } = deps.processAsset
          ? assetKeyFromHash((await deps.processAsset(view, false)).hash)
          : await identifyBytes(view);
        const mime = resolveMime(e.name, '');
        if (!known.has(key)) {
          await deps.putBlob(key, new Blob([blob], { type: mime }));
          known.add(key);
        }
        await deps.putAssetMeta({ key, mime, size: blob.size, hash });
        files.push({ path: e.name, asset: { key, mime, size: blob.size, hash } });
      } catch (err) {
        if (isQuotaFailure(err)) {
          quotaHit = true;
          break;
        }
        skipped.push(`「${e.name}」を読めませんでした: ${errorText(err)}`);
      }
    }
  } catch (e) {
    if (e instanceof ZipReadError) {
      return fail(`「${markName(file.name)}」を読めませんでした: ${e.message}(ノートは 1 件も追加されていません)`);
    }
    return fail(`「${markName(file.name)}」を読めませんでした(ノートは 1 件も追加されていません): ${errorText(e)}`);
  }
  if (quotaHit) {
    return fail(
      '空きが足りないため取り込めませんでした(ノートは 1 件も追加されていません)。このタブの外で空きを作ってから、もう一度取り込んでください',
    );
  }

  const plan = planMarkdownZip(files, { genLid: deps.genLid, genRelationId: deps.genRelationId }, dirEntries ?? []);
  if (plan.notes.length === 0) return fail(`「${markName(file.name)}」から取り込めるノートが 1 件も入っていませんでした`);

  let order = deps.orderBase();
  const rows: EntryUpsert[] = plan.notes.map((n) => {
    const ext = extractMeta(n.archetype, n.body);
    return {
      lid: n.lid,
      title: n.title,
      archetype: n.archetype,
      body: n.body,
      entryOrder: ++order,
      // 🔴 前書きの日付(#2226)。無ければ null で、DB が取り込んだ時刻を刻む
      createdAt: n.createdAt ?? null,
      updatedAt: n.updatedAt ?? null,
      status: ext.status,
      date: ext.date,
      archived: ext.archived,
    };
  });
  let wrote = false;
  try {
    await deps.bulkUpsertEntries(rows);
    wrote = true;
    if (plan.relations.length > 0) await deps.bulkUpsertRelations([...plan.relations]);
  } catch (e) {
    await deps.reload().catch(() => {});
    if (wrote) deps.imported?.(rows.map((r) => r.lid), { tagColors: false });
    return fail(
      wrote
        ? `ノートまでは取り込みましたが、フォルダへの配置で失敗しました(「取り込みを取り消す」で戻せます): ${errorText(e)}`
        : `取り込みに失敗しました(ノートは 1 件も追加されていません): ${errorText(e)}`,
    );
  }
  await deps.reload();
  deps.imported?.(rows.map((r) => r.lid), { tagColors: false });
  // 🔴 開くのは**いちばん浅い**ノート(実機評価 2026-12-17: 一番奥のノートが開き、zip の入口の 1 枚が見えなかった)
  const first = shallowestNote(rows, plan.relations);
  if (first) deps.focus?.(first.lid);
  const c = plan.counts;
  /**
   * 🔴 **結果の面へ出すのは注意だけ**(実機評価 2026-12-17)── 件数の 1 行を面へ出すと、何も問題が無いのに
   *   「取り込み時の注意(1 件)」と出ていた(`importPanel` は行があれば題を「注意」にする)。件数は画面下の知らせで言う。
   */
  deps.report?.([...skipped.map((s) => `取り込まなかった物: ${s}`), ...decodeNotes, ...plan.warnings]);
  clearProgress();
  deps.notify?.(
    `取り込み完了: フォルダ ${String(c.folders)} 件・ノート ${String(c.notes)} 件・添付 ${String(c.attachments)} 件` +
      (c.linkedFiles > 0 ? `(本文の画像など ${String(c.linkedFiles)} 個は本文の中に表示)` : '') +
      (skipped.length > 0 ? `(取り込まなかった物 ${String(skipped.length)} 件)` : ''),
  );
  return rows.length;
}

/**
 * フォルダでない行のうち、フォルダの入れ子が**いちばん浅い**もの(同じ深さなら先に並ぶもの)。
 * 深さは計画の `structural` のつながり(親 → 子)から数える。
 */
export function shallowestNote(
  rows: readonly { readonly lid: string; readonly archetype: string }[],
  relations: readonly { readonly fromLid: string; readonly toLid: string; readonly kind: string }[],
): { readonly lid: string } | undefined {
  const parent = new Map<string, string>();
  for (const r of relations) if (r.kind === 'structural') parent.set(r.toLid, r.fromLid);
  const depth = (lid: string): number => {
    let d = 0;
    for (let cur = parent.get(lid); cur !== undefined && d <= rows.length; cur = parent.get(cur)) d++;
    return d;
  };
  let best: { readonly lid: string } | undefined;
  let bestDepth = Infinity;
  for (const r of rows) {
    if (r.archetype === 'folder') continue;
    const d = depth(r.lid);
    if (d < bestDepth) {
      best = r;
      bestDepth = d;
    }
  }
  return best;
}
