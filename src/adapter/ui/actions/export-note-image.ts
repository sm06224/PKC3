/**
 * 🔴 **ノートを画像(PNG)でコピー / 書き出す ── 押してから届けるまで**(#2132)。
 *
 * ## 画面の物語
 *
 * 1. 「画像としてコピー」「PNG 画像で書き出す」を押す(右の列の「書き出す ▾」・一覧の右クリック・操作を探す)
 * 2. PDF と同じ道でノートを中央に開き、折りたたみを開いて図を明るい配色で描き切る(`runOnNoteView`)
 * 3. 本文を紙の見た目(白い紙・紙の幅と余白)で PNG にする(`note-image-raster.ts`)── 画面は元に戻る
 * 4. コピー … クリップボードへ入れる。入れられない環境では PNG を保存して、そう言う
 *    書き出し … 1 枚なら `<題名>.png`。`+++` で複数ページなら「縦につないだ 1 枚」か「ページごとの ZIP」を選ぶ
 * 5. 画面下に結果を 1 行(枠に置き換えた外部の画像・HTML のツールがあれば件数も)
 *
 * 🔴 **始めた後の終わりは、成功も失敗も同じ口(`notify`)で告げる**(#2138 ⑦)── 結果 / 問題の知らせは
 *   「画像にしています…」(進行中の欄)を空にし、待たされた後なら長く残る(`status-lifetime.ts`)。
 *   ⚠ 直す前は失敗だけ `OP_FAILED`(別の寿命)で出しており、進行中の字が画面下に居座った。
 *   始める前の断り(編集中・フォルダ・前の書き出しの途中)は今までどおり `OP_FAILED`。
 *
 * ⚠ `main.ts` に判断を置かない(test から実行されない)── 決める所はここ。`main.ts` は配線だけ。
 */

import { FOLDER_EXPORT_NOTE } from '@features/entry-actions';
import { errorText } from '@features/error-text';
import {
  NOTE_IMAGE_STARTING,
  noteImageCopiedMessage,
  noteImageProgressMessage,
  noteImageCopyFallbackMessage,
  noteImageFileName,
  noteImagePageName,
  noteImageSavedMessage,
  noteImageZipName,
  type NoteImagePagesChoice,
  type NoteImageReport,
} from '@features/export/note-image';
import { ZipWriter } from '@features/export/zip-writer';
import { runOnNoteView, type NoteViewTexts, type PrintNoteDeps } from '@adapter/platform/print-note';
import type { NoteImageCapture } from '@adapter/platform/note-image-raster';

/** どちらの口か。 */
export type NoteImageMode = 'copy' | 'png';

/** 押した口ごとの字(断る・本文が来なかった)。 */
export const NOTE_IMAGE_TEXTS: Readonly<Record<NoteImageMode, NoteViewTexts>> = {
  copy: {
    blockedVerb: 'コピーしてください',
    failText: '画像にできませんでした(本文を読み込めませんでした)。ノートを開き直して、もう一度押してください',
    guide: null,
  },
  png: {
    blockedVerb: '書き出してください',
    failText: '画像にできませんでした(本文を読み込めませんでした)。ノートを開き直して、もう一度押してください',
    guide: null,
  },
};

/** 前の回の途中で押されたとき。 */
export const NOTE_IMAGE_BUSY = '前の書き出しの途中です。終わってから、もう一度押してください';

export interface NoteImageDeps extends Omit<PrintNoteDeps, 'print' | 'notify'> {
  /** 画面下へ出す(`problem` = 失敗。進行中を空にし、メッセージへ問題として積む)。 */
  notify(message: string, kind?: 'problem'): void;
  /**
   * 中央に出ている本文を PNG にする(描き切った後に呼ばれる)。⚠ 刷る前の用意(折りたたみ・明るい図)を戻すのも
   *   この中(終わったら必ず戻す)── 本文の器が無ければ `null`。
   * @param progress 1 枚描けるたびに呼ぶ(何枚目か)
   */
  capture(progress: (done: number, total: number) => void): Promise<NoteImageCapture | null>;
  /** ページの PNG を縦につなぐ。 */
  join(cap: NoteImageCapture): Promise<Blob>;
  /** クリップボードへ入れる。入れられなければ `false`。 */
  copy(blob: Blob): Promise<boolean>;
  download(name: string, blob: Blob): void;
  /** 複数ページのときの保存の形を聞く(やめたら `null`)。 */
  pickPages(pages: number, joinable: boolean): Promise<NoteImagePagesChoice | null>;
  /** ノートの題名(ファイル名に使う)。 */
  titleOf(lid: string): string;
}

/** 汚れた Canvas(読み出しを止められた)などを、押した人に分かる字にする。 */
export function noteImageErrorText(e: unknown): string {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === 'SecurityError') {
    return '画像にできませんでした(このブラウザが、描いた画像の読み出しを止めました)。「PDF で書き出す」をお使いください';
  }
  return `画像にできませんでした: ${errorText(e)}`;
}

/**
 * 🔴 **ノートを画像にしてコピー / 保存する**。
 * @returns 届けたか(`false` = 断った・やめた・失敗した ── どれも画面に理由を出してある)
 */
export async function exportNoteImage(deps: NoteImageDeps, lid: string, mode: NoteImageMode): Promise<boolean> {
  const fail = (msg: string): false => {
    deps.dispatch({ type: 'OP_FAILED', error: msg });
    return false;
  };
  /** 始めた後の失敗(進行中を空にして、問題として告げる)。 */
  const problem = (msg: string): false => {
    deps.notify(msg, 'problem');
    return false;
  };
  // 🔴 フォルダは中のノートが入らない ── 右クリック・操作を探すから来ても同じ字で断る(#1163 依頼 53-1)
  if (deps.getState().entryMetas.get(lid)?.archetype === 'folder') return fail(FOLDER_EXPORT_NOTE);

  let cap: NoteImageCapture | null = null;
  let err: unknown = null;
  const r = await runOnNoteView(
    {
      ...deps,
      notify: deps.notify,
      print: async () => {
        deps.notify(NOTE_IMAGE_STARTING);
        try {
          cap = await deps.capture((done, total) => {
            const m = noteImageProgressMessage(done, total);
            if (m !== null) deps.notify(m);
          });
        } catch (e) {
          err = e;
        }
      },
    },
    lid,
    NOTE_IMAGE_TEXTS[mode],
  );
  if (r === 'busy') return fail(NOTE_IMAGE_BUSY);
  if (r !== 'printed') return false; // 断った理由は `runOnNoteView` が出した
  if (err !== null) return problem(noteImageErrorText(err));
  const got = cap as NoteImageCapture | null;
  if (got === null || got.images.length === 0) return problem(NOTE_IMAGE_TEXTS[mode].failText);

  const title = deps.titleOf(lid);
  try {
    if (mode === 'copy') return await deliverCopy(deps, got, title);
    return await deliverPng(deps, got, title);
  } catch (e) {
    return problem(noteImageErrorText(e));
  }
}

/** 何枚届けたかを数え直した報告。 */
function withImages(r: NoteImageReport, images: number): NoteImageReport {
  return { ...r, images };
}

async function deliverCopy(deps: NoteImageDeps, cap: NoteImageCapture, title: string): Promise<boolean> {
  // 1 枚 / つなげる → 全部。つなげない(大きすぎる・縦に切った)→ 1 枚目だけ(そう言う)
  const onlyFirst = cap.images.length > 1 && !cap.joinable;
  const blob = cap.images.length === 1 ? cap.images[0]! : cap.joinable ? await deps.join(cap) : cap.images[0]!;
  const report = withImages(cap.report, 1);
  if (await deps.copy(blob)) {
    deps.notify(noteImageCopiedMessage(report, onlyFirst));
    return true;
  }
  // 🔴 入れられない環境(非対応・権限の拒否)では黙らない ── ファイルで保存してそう言う
  const name = noteImageFileName(title);
  deps.download(name, blob);
  deps.notify(noteImageCopyFallbackMessage(name, report));
  return true;
}

async function deliverPng(deps: NoteImageDeps, cap: NoteImageCapture, title: string): Promise<boolean> {
  if (cap.images.length === 1) {
    const name = noteImageFileName(title);
    deps.download(name, cap.images[0]!);
    deps.notify(noteImageSavedMessage(name, withImages(cap.report, 1)));
    return true;
  }
  // 🔴 複数ページは選ばせる。つなげない(上限を超える)ときはページごとの ZIP だけ(聞かずに、そう言う)
  const choice: NoteImagePagesChoice | null =
    cap.joinable && cap.report.pages > 1 ? await deps.pickPages(cap.report.pages, true) : 'zip';
  if (choice === null) {
    deps.notify('書き出しをやめました(ファイルは作っていません)');
    return false;
  }
  if (choice === 'join') {
    const name = noteImageFileName(title);
    deps.download(name, await deps.join(cap));
    deps.notify(noteImageSavedMessage(name, withImages(cap.report, 1)));
    return true;
  }
  const zip = new ZipWriter();
  for (const [i, b] of cap.images.entries()) await zip.add(noteImagePageName(i, cap.images.length), [b]);
  const name = noteImageZipName(title);
  deps.download(name, zip.finish());
  deps.notify(noteImageSavedMessage(name, withImages(cap.report, cap.images.length)));
  return true;
}
