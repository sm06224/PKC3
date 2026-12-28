/**
 * 🔴 **バックアップ・PKC2 の書き出しを 2 つ以上まとめて取り込む**(#2361、外部レビュー Q-060。Mi Su さんの了解 2026-12-28)。
 *
 * ⚠ 直す前は 2 つ以上選ぶと「1 つずつ取り込んでください」と断り、1 つも入れなかった(Markdown・連絡先などはまとめて入るのに)。
 *
 * 決め(表 61 行 H の案):
 * - 選んだ順に 1 つずつ、今までの道(`importPkc2File`)をそのまま通す ── 取り込みの規則を 2 本作らない。
 * - 確認は最初の 1 回だけ(何個のファイルを続けて入れるかを添える)。そこで「やめる」なら 1 つも入れない。
 * - 「取り込みを取り消す」は、まとめて入れた全部を 1 回で戻す(取り消しの控えは最後に 1 回だけ渡す)。
 * - ファイルのせいの失敗(壊れている・形式が違う)は飛ばして次へ。端末のせい(空き容量・編集が始まった・「やめる」)は止める。
 * - 結果は最後に 1 回まとめて知らせる(取り込めなかったファイルは名前つき)。
 * - 差分ファイルと添付のパックは、まとめて取り込む対象にしない(別の道で、確認と取り消しをそれぞれ持つ)。
 *
 * 🔑 落とし穴: 取り消しの一覧へ足すのは 1 つのファイルが終わった後 ── 途中で「やめる」と、そのファイルの道は書いた分を
 *   自分で取り消す(`finishCancelled` が控えを渡してから取り消しを呼ぶ)。先にまとめの一覧へ足すと、2 つ目をやめただけで
 *   1 つ目まで取り消される。
 */
import { failImport } from './import-failure';
import { importPkc2File, type ImportDeps } from './import-pkc2';
import type { Dispatcher } from '@adapter/state/dispatcher';
import { hasUnsavedTyping } from '@adapter/state/app-state';
import { isQuotaFailure } from '@features/error-text';
import { peekZipFormat } from '@features/import/pkc2-package';
import { DIFF_FORMAT } from '@features/sync/diff-file';
import { ASSET_PACK_FORMAT } from '@features/sync/asset-pack';
import type { CancelToken } from '@features/job-cancel';
import type { TagColorEntry } from '@features/tag-color';

/** まとめて取り込めない物を混ぜたときの断り。 */
export const BATCH_SINGLE_ONLY = '差分ファイルと添付のパックは、まとめずに 1 つずつ取り込んでください';

type UndoOpts = NonNullable<Parameters<NonNullable<ImportDeps['imported']>>[1]>;

/** 取り消しの控えを 1 つにまとめる(ノートの順は取り込んだ順)。 */
function mergeUndo(recs: ReadonlyArray<{ lids: readonly string[]; opts: UndoOpts | undefined }>): { lids: string[]; opts: UndoOpts } {
  const lids: string[] = [];
  const colors: TagColorEntry[] = [];
  const pins: string[] = [];
  const labels: Array<{ lid: string; color: number }> = [];
  let tagColors = false;
  for (const r of recs) {
    lids.push(...r.lids);
    if (r.opts?.tagColors === true) tagColors = true;
    colors.push(...(r.opts?.addedColors ?? []));
    pins.push(...(r.opts?.addedPins ?? []));
    labels.push(...(r.opts?.addedLabels ?? []));
  }
  return {
    lids,
    opts: {
      tagColors,
      ...(colors.length > 0 ? { addedColors: colors } : {}),
      ...(pins.length > 0 ? { addedPins: pins } : {}),
      ...(labels.length > 0 ? { addedLabels: labels } : {}),
    },
  };
}

/** 形式の印だけを見る(読めない zip・zip でない物は `null` ── 取り込みの道が今までどおり断る)。 */
async function formatOf(file: File): Promise<string | null> {
  try {
    return await peekZipFormat(file);
  } catch {
    return null;
  }
}

export async function importPkc2Files(dispatcher: Dispatcher, deps: ImportDeps, files: readonly File[]): Promise<number | null> {
  for (const f of files) {
    const fmt = await formatOf(f);
    if (fmt === DIFF_FORMAT || fmt === ASSET_PACK_FORMAT) return failImport(dispatcher, deps, `${BATCH_SINGLE_ONLY}(「${f.name}」)`);
  }
  const total = files.length;
  /** 1 つのファイルが終わるごとに足す取り消しの控え。 */
  const done: Array<{ lids: readonly string[]; opts: UndoOpts | undefined }> = [];
  const notes: string[] = [];
  const failed: string[] = [];
  let okFiles = 0;
  let rows = 0;
  /** 確認の答え(閉じた関数の中で書くので、入れ物に入れる)。 */
  const answer = { confirmed: false, declined: false };
  /** 止めた理由(端末のせい / やめた)。止めなければ `null`。 */
  let stopped: 'cancelled' | 'device' | null = null;
  let stopMessage: string | null = null;
  let attempted = 0;

  for (const file of files) {
    attempted++;
    /** このファイルの道が渡した控え(終わってから `done` へ移す)。 */
    const mine: Array<{ lids: readonly string[]; opts: UndoOpts | undefined }> = [];
    const seen: { failure: string | null } = { failure: null };
    const tokens: CancelToken[] = [];
    const wrapped: ImportDeps = {
      ...deps,
      imported: (lids, opts) => void mine.push({ lids, opts }),
      // 🔴 やめた時の取り消しは、このファイルで書いた分だけ ── 控えを渡してから取り消す(前のファイルの分は巻き込まない)
      ...(deps.undoImport === undefined
        ? {}
        : {
            undoImport: () => {
              const rec = mine.pop();
              if (rec !== undefined) deps.imported?.(rec.lids, rec.opts);
              deps.undoImport!();
            },
          }),
      ...(deps.confirmArchiveImport === undefined
        ? {}
        : {
            confirmArchiveImport: async (preview, name) => {
              if (answer.confirmed) return true;
              const ok = await deps.confirmArchiveImport!(
                preview,
                total > 1 && name !== undefined ? `${name}(このあと残りの ${String(total - 1)} 個のファイルも続けて取り込みます)` : name,
              );
              if (ok) answer.confirmed = true;
              else answer.declined = true;
              return ok;
            },
          }),
      ...(deps.job === undefined
        ? {}
        : {
            job: {
              start: (kind) => {
                const t = deps.job!.start(kind);
                tokens.push(t);
                return t;
              },
              finish: (t) => deps.job!.finish(t),
              cancelCurrent: () => deps.job!.cancelCurrent(),
            },
          }),
      // 注意と失敗は最後にまとめて出す(途中で出すと、取り消しの操作が前の控えを指したまま面に残る)
      report: (list) => void notes.push(...list.map((n) => `「${file.name}」: ${n}`)),
      reportFailure: (message) => {
        seen.failure = message;
      },
      // 何個も入るので、どれかを開くことはしない(PKC2 の書き出しと同じ考え)
      focus: () => undefined,
    };
    const n = await importPkc2File(dispatcher, wrapped, file);
    done.push(...mine);
    if (n !== null) {
      okFiles++;
      rows += n;
      continue;
    }
    if (answer.declined) break;
    if (tokens.some((t) => t.cancelled)) {
      stopped = 'cancelled';
      break;
    }
    const st = dispatcher.getState();
    const why = seen.failure;
    if (st.phase !== 'ready' || hasUnsavedTyping(st) || (why !== null && isQuotaFailure(why))) {
      stopped = 'device';
      stopMessage = why;
      break;
    }
    if (why !== null) {
      failed.push(file.name);
      notes.push(`「${file.name}」を取り込めませんでした: ${why}`);
    }
  }

  // 🔴 取り消しの控えは最後に 1 回(まとめて入れた全部を 1 回で戻す)
  if (done.length > 0 && deps.imported !== undefined) {
    const m = mergeUndo(done);
    deps.imported(m.lids, m.opts);
  }
  const left = total - attempted;
  if (answer.declined && okFiles === 0 && done.length === 0) {
    deps.notify?.('');
    return null;
  }
  const parts = [`${String(okFiles)} 個のファイルを取り込みました(${String(rows)} 件)`];
  if (failed.length > 0) parts.push(`${String(failed.length)} 個は取り込めませんでした`);
  if (stopped === 'cancelled') parts.push('途中でやめました');
  if (stopped === 'device') parts.push('途中で止めました');
  if (stopped !== null && left > 0) parts.push(`残りの ${String(left)} 個は取り込んでいません`);
  if (stopMessage !== null) notes.push(stopMessage);
  // 面は 1 度だけ(取り消しの操作は、上で渡した控えを指す)
  if (okFiles > 0 || done.length > 0) deps.report?.(notes);
  else if (notes.length > 0) failImport(dispatcher, deps, notes.join(' / '));
  deps.notify?.(parts.join('。'));
  return okFiles > 0 ? rows : null;
}
