/**
 * 🔴 **画像に描き込む段取り**(#683 段③。裁定は #1163 のコメント = Gemini への委任)。
 *
 * > 描いたものは**1 枚の新しい画像に焼いて**、新しい添付として保存する。
 * > 元の画像は触らない。やり直しの履歴は持たない。
 *
 * 別ウィンドウで描き、「新しい画像として保存」を押したときにここの `save` が走る。
 * 作りは `capture-trim.ts`(録音の切り出し)・`save-edited.ts`(PDF の保存)に揃えた:
 *
 * - **元を上書きしない** ── 作るのは新しい添付だけ。取り込み口は `attachOne` の 1 本
 * - 🔴 **元の画像と同じフォルダへ入れる**(保存した物が元の隣に見えるように。#275 段②-1b と同じ
 *   `place` ── 2 本目の置き場の規則を作らない)。⚠ 読んでいるノートも選択も動かさない
 *   (`keepSelection`。#300)
 * - 🔴 **黙って終わらない・描いた線を失わせない** ── 本文に書けない間は
 *   **窓を開いたまま**理由を窓の中に出す。もう一度押せば同じものが保存できる
 * - **同時に 1 本** ── 保存の最中にもう 1 回押されても 2 つ作らない
 * - **同じ画像の窓は 1 枚** ── 開いている間に押し直したら、開き直さず手前に出す
 * - 🔴 **窓は押した瞬間(同期)に開く**。画像を読むのを待ってから開くと、Safari / Firefox が
 *   ポップアップを止める
 *
 * ⚠ **判定を `main.ts` へ出さない**(CLAUDE.md §2:あちらはどの test からも実行されない)。
 */
import { errorText } from '@features/error-text';
import type { Dispatcher } from '@adapter/state/dispatcher';
import type {
  ImageDrawSaveResult,
  ImageDrawWindow,
  ImageDrawWindowDeps,
} from '@adapter/platform/image-draw-window';
import { canDrawOnImage, drawnImageName } from '@features/asset/image-draw';
import { phaseBlockReason, type AppPhase } from '@adapter/state/app-state';
import type { AttachItem, AttachedOne } from './attach';
import { errorMark, newErrorSince } from '@adapter/state/error-raise';

/**
 * 保存できないときの断り文。
 * 🔑 断るのは「別の書込が錠を握っている間」だけ。編集中のノートが在っても保存できる
 *   (作るのは新しい添付だけで、`keepSelection` で編集中のノートも開いている本文も動かさない。#1085 と同じ作法)。
 */
export const IMAGE_DRAW_BUSY_TEXT =
  '別の保存の最中です。少し待ってから、もう一度「新しい画像として保存」を押してください(描いた線は残しています)';

/** 錠ではなく画面の状態で保存できないときの断り文(保存に失敗して止まっている / 読み込み中)。 */
export function imageDrawPhaseBlockedText(phase: AppPhase): string {
  return `${phaseBlockReason(phase) ?? ''}もう一度「新しい画像として保存」を押してください(描いた線は残しています)`;
}

/** 窓を開けなかったとき。⚠ 許可の出し方まで言う(他の窓の断り文と同じ言い方)。 */
export const IMAGE_DRAW_POPUP_BLOCKED_TEXT =
  '別のウィンドウを開けませんでした。ブラウザのポップアップの許可を出してから、もう一度押してください';

/** 窓の代わりに左の「手書き」タブへ出したときの知らせ。 */
export const IMAGE_DRAW_PANE_NOTICE =
  '別のウィンドウを開けなかったので、左のペインの「手書き」タブに出しました(保存するか、閉じるまでここで描けます)';

/** 左の「手書き」タブが別の絵で使われているとき。 */
export const IMAGE_DRAW_PANE_BUSY_TEXT =
  '左の「手書き」タブで別の絵を描いている途中です。保存するか閉じてから、もう一度押してください';

export interface ImageDrawDeps {
  readonly dispatcher: Dispatcher;
  /** 元の bytes を読む口。⚠ `null` = 中身がもう無い。 */
  readonly readBlob: (assetKey: string) => Promise<Blob | null>;
  /** 添付(ノート)の置き場のフォルダ。ルートなら `null`。 */
  readonly parentOf: (lid: string) => string | null;
  /** bytes を添付にする口。⚠ **`attachOne` を通す**(2 つ目の取込口を作らない)。 */
  readonly attach: (
    item: AttachItem,
    place: { readonly parentLid: string | null; readonly keepSelection: boolean },
  ) => Promise<AttachedOne | null>;
  /** 描き込みの窓を**同期で**開く口。開けなければ `null`。 */
  readonly openWindow: (deps: ImageDrawWindowDeps) => ImageDrawWindow | null;
  /**
   * 🔴 **窓が開けなかったときの退避先: 左のペインの「手書き」タブ**(#1448)。省略 = 退避先なし(従来どおり断る)。
   * ⚠ 退避先は中央ではない(中央の本文を奪わない)。面は 1 つなので同時に 1 枚。
   */
  readonly openPane?: (deps: ImageDrawWindowDeps) => ImageDrawWindow | null;
  /** 結果の知らせ。`openLid` = 知らせの「開く」が指す、保存した添付のノート。 */
  readonly notify: (text: string, openLid: string) => void;
  /**
   * 🔴 **白紙の画像を作る口**(#1448。板の上で手書きするための台)。省略 = 白紙から描く道は無い。
   * ⚠ 台の大きさは呼び側が決める(`BLANK_DRAWING_SIDE` を使う)。PNG の Blob を返す。
   */
  readonly blank?: () => Promise<Blob>;
  /** 保存名に入れる時刻(test が差せる)。既定は `new Date()`。 */
  readonly now?: () => Date;
}

/** 白紙の台の大きさ(px)。板の標準の付箋(320×240)より一回り大きく、描き込みの上限(4096)に十分収まる。 */
export const BLANK_DRAWING_SIDE = { width: 1280, height: 800 } as const;

/** 白紙から描いた絵の保存名(`手書き-20261026-1540.png`)。同じ分に 2 枚描いても別の添付になる(名前は重複してよい)。 */
export function blankDrawingName(at: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `手書き-${String(at.getFullYear())}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}.png`;
}

export interface ImageDrawer {
  /** @param lid 押した添付のノート(置き場のフォルダを引く起点)。無ければルート。 */
  run(assetKey: string, name: string, mime: string, lid?: string): Promise<void>;
  /**
   * 🔴 **白紙から手書きする**(#1448)。描いた絵は新しい添付になり、`onSaved` にそのノートの lid が渡る
   * (板の上から呼ぶときは、それを板に置く)。置き場は `lid`(呼び出したノート)と同じフォルダ。
   * @param lid 呼び出したノート(置き場のフォルダを引く起点)
   */
  runBlank(lid: string, onSaved?: (attachedLid: string) => void): Promise<void>;
}

export function createImageDrawer(deps: ImageDrawDeps): ImageDrawer {
  let saving = false;
  /** 開いている窓(添付ごとに 1 枚)。 */
  const windows = new Map<string, ImageDrawWindow>();
  /** 左の「手書き」タブに出している窓(面は 1 つ)。 */
  let paneWin: ImageDrawWindow | null = null;
  const fail = (error: string): void => deps.dispatcher.dispatch({ type: 'OP_FAILED', error });

  /**
   * 窓を開いて描かせ、保存を受ける共通の道(`run` と `runBlank` が通る ── 保存の門・同時 1 本・窓 1 枚は 1 か所)。
   * ⚠ 窓は呼び出しの**同期のうち**に開く(後ろへ回すとポップアップが止められる)。
   */
  async function present(opts: {
    readonly key: string;
    readonly title: string;
    readonly parentLid: string | null;
    readonly load: () => Promise<Blob | { readonly error: string }>;
    readonly saveName: () => string;
    readonly onSaved?: (attachedLid: string) => void;
  }): Promise<void> {
    const existing = windows.get(opts.key);
    if (existing !== undefined && !existing.closed) {
      existing.focus();
      return;
    }
    const winDeps: ImageDrawWindowDeps = {
      title: opts.title,
      windowName: `pkc3-draw-${opts.key}`,
      onClosed: () => {
        if (windows.get(opts.key) === win) windows.delete(opts.key);
      },
    };
    let win = deps.openWindow(winDeps);
    if (win === null) {
      // 🔴 窓が塞がれた → 左の「手書き」タブへ退避する(中央は使わない)。面は 1 つ ── 別の絵を描いている途中なら断る
      const busy = paneWin !== null && !paneWin.closed;
      if (deps.openPane === undefined) {
        fail(IMAGE_DRAW_POPUP_BLOCKED_TEXT);
        return;
      }
      if (busy) {
        fail(IMAGE_DRAW_PANE_BUSY_TEXT);
        return;
      }
      win = deps.openPane(winDeps);
      if (win === null) {
        fail(IMAGE_DRAW_POPUP_BLOCKED_TEXT);
        return;
      }
      paneWin = win;
      deps.dispatcher.dispatch({ type: 'OP_NOTICE', message: IMAGE_DRAW_PANE_NOTICE });
    }
    windows.set(opts.key, win);
    const loaded = await opts.load();
    if (!(loaded instanceof Blob)) {
      win.fail(loaded.error);
      return;
    }
    await win.start(loaded, async (png: Blob): Promise<ImageDrawSaveResult> => {
      if (saving) return { ok: false, message: 'いま保存しています。終わるまで待ってください。' };
      // 🔑 編集中でも通す(`CREATE_ENTRY` は `keepSelection` なら editing を受ける)。断るのは書込の錠だけ
      const phase = deps.dispatcher.getState().phase;
      if (deps.dispatcher.getState().writeLock !== null) return { ok: false, message: IMAGE_DRAW_BUSY_TEXT };
      // ⚠ 書込の錠でない理由(保存に失敗して止まっている / 読み込み中)は、その理由を言う ──
      //   「別の保存の最中」と言い切ると、待っても通らない場面で待たせる
      if (phase !== 'ready' && phase !== 'editing') {
        return { ok: false, message: imageDrawPhaseBlockedText(phase) };
      }
      saving = true;
      try {
        const newName = opts.saveName();
        // attachOne が理由を先に OP_FAILED で出すので、撃つ前の値を控えて取り違えない
        const errorBefore = errorMark(deps.dispatcher.getState());
        const attached = await deps.attach(
          { name: newName, type: 'image/png', size: png.size, blob: png },
          // 読んでいるノートも選択も動かさない。置くのは元と同じフォルダ
          { parentLid: opts.parentLid, keepSelection: true },
        );
        if (attached === null) {
          // 🔴 同じ字の断りがもう一度出た回も、その字を出す(#2259 段ウ)
          return {
            ok: false,
            message: newErrorSince(deps.dispatcher.getState(), errorBefore) ?? '保存できませんでした。',
          };
        }
        deps.notify(`描き込んだ画像を保存しました:「${newName}」`, attached.lid);
        opts.onSaved?.(attached.lid);
        return { ok: true };
      } finally {
        saving = false;
      }
    });
  }

  return {
    async run(assetKey: string, name: string, mime: string, lid?: string): Promise<void> {
      // 開けない種類は、窓を開く前に断る
      if (!canDrawOnImage(mime)) {
        fail(`この種類の画像には描き込めません(対応は PNG・JPEG・WebP・BMP です): 「${name}」`);
        return;
      }
      /**
       * 🔴 窓の鍵は「どのノートの、どの画像か」(#1087)。⚠ 画像の鍵は中身で決まるので、同じ写真を 2 つのノートに
       *   入れていると、片方の窓が開いている間にもう片方で押しても前の窓が出るだけで、絵は前のノートの隣へ入っていた。
       */
      const key = lid === undefined ? assetKey : `${assetKey}-${lid}`;
      // 置き場は押した瞬間に採る(読んでいる間に選択が動いても、元の隣へ入る)
      const parentLid = lid === undefined ? null : deps.parentOf(lid);
      await present({
        key,
        title: name,
        parentLid,
        load: async () => {
          try {
            const blob = await deps.readBlob(assetKey);
            return blob ?? { error: '画像の中身が見つかりませんでした' };
          } catch (e) {
            return { error: `画像を読み込めませんでした(${errorText(e)})` };
          }
        },
        saveName: () => drawnImageName(name),
      });
    },
    async runBlank(lid: string, onSaved?: (attachedLid: string) => void): Promise<void> {
      const blank = deps.blank;
      if (blank === undefined) {
        fail('この環境では、白紙から手書きできません');
        return;
      }
      await present({
        key: `blank-${lid}`,
        title: '手書き',
        parentLid: deps.parentOf(lid),
        load: async () => {
          try {
            return await blank();
          } catch (e) {
            return { error: `白紙の画像を作れませんでした(${errorText(e)})` };
          }
        },
        saveName: () => blankDrawingName((deps.now ?? (() => new Date()))()),
        ...(onSaved === undefined ? {} : { onSaved }),
      });
    },
  };
}
