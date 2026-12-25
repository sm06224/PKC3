/**
 * 🔴 **録った音の前後を削る段取り**(#683 段②a。user 裁定 2026-09-14)。
 *
 * > 録った音の前後を削ったら、**元と同じ形(opus)で保存する**。
 * > 切り出した結果は**新しい添付として 1 つ増え**、元のものは残る。
 *
 * 聞きながら「ここから」「ここまで」を押す → 「切り出す」→ **一覧に 1 件増える**。
 *
 * ## 🔑 ここが持っている判断(`webm-opus.ts` は「切るだけ」)
 *
 * - **元を上書きしない**(裁定)── 作るのは新しい添付だけ
 * - 🔴 **さっきまで見ていたノートを退かさない**(#300 / #666 と同じ)── `CREATE_ENTRY` は
 *   **選択を作った添付へ移す**ので、放っておくと「録音を切っただけなのに、読んでいた
 *   ノートが画面から消える」になる。🔑 だから**返す**(`asset-into-note.ts` と同じ作法)
 * - 🔴 **黙って終わらない** ── 切り出せない形・中身が消えている・**編集している最中**・
 *   添付にできない、どれも**理由を出す**(押したのに無言、を作らない)
 * - **2 本同時に走らせない** ── 12 時間の録音を 2 本ほどくと箱が詰まる
 * - 🔑 **走っている間は画面に出す** ── 長い録音は数秒かかるので、押した所が
 *   何も言わないと「効かなかった」と読まれる
 *
 * ⚠ **取り込み口は `attachOne` の 1 本**(`attach` として注入する)── 2 つ目を作らない。
 * ⚠ **判定を `main.ts` へ出さない**(CLAUDE.md §2:あちらはどの test からも実行されない)。
 */
import { captureBusyText, type CaptureJobGate } from './capture-job-gate';
import { errorText } from '@features/error-text';
import type { Dispatcher } from '@adapter/state/dispatcher';
import { TRIM_REFUSAL_TEXT } from '@features/audio/webm-opus';
import { trimmedCaptureName } from '@features/audio/trim-text';
import { elapsedText } from '@features/elapsed-text';
import { clipTranscript } from '@features/capture/clip-transcript';
import { transcriptHeading } from '@features/asr/asr-text';
import { VIDEO_TRIM_REFUSAL_TEXT, type VideoScan } from '@features/video/webm-vp8';
import { snapConfirm, snapDoneNote } from '@features/video/video-trim-text';
import type { AudioTrimResult } from '@adapter/platform/audio/audio-codec';
import type { VideoCutResult, VideoScanResult } from '@adapter/platform/video/video-codec';
import type { AttachItem, AttachedOne } from './attach';
import { canWriteBody } from './writable-queue';
import { errorMark, newErrorSince } from '@adapter/state/error-raise';

/**
 * 🔴 **いま本文に書き込めないときの断り文**(#683 段②a、着地前の動線レビュー 欠陥 2)。
 *
 * ⚠ 直す前は「切り出したものを保存できませんでした。」だけだった ── `CREATE_ENTRY` は
 *   **`phase !== 'ready'` を黙って捨てる**ので、**編集している最中**は必ずこれが出る。
 *   ⚠ その字は「録音の処理が壊れた」と読めるので、user は**原因(自分が編集中である
 *   こと)に気づけない**。
 * 🔑 **やり直しが安い**ので預からない(録音そのものとは違う ── 元の録音は残っているので、
 *   編集を終えてもう一度押せば同じものが作れる)。⚠ だから**印は消さない**。
 * ⚠ **「編集中」と言い切らない**(着地前レビュー 2-A)── `canWriteBody` は
 *   `phase` だけでなく**追記の短い錠**でも `false` になる。そこで「編集を終えてから」
 *   とだけ書くと、**何も編集していない user**に嘘を言うことになる。
 */
const BUSY_BODY_TEXT =
  'いま本文に書き込めないので、切り出したものを保存できません。編集を終えるか少し待ってから、もう一度押してください(選んだ範囲は残しています)。';

export interface CaptureTrimDeps {
  readonly dispatcher: Dispatcher;
  /** 元の bytes を読む口。⚠ `null` = 中身がもう無い。 */
  readonly readBlob: (assetKey: string) => Promise<Blob | null>;
  /** 切る口(ワーカー)。⚠ **断る理由は値で返る**(例外にしない)。 */
  readonly trim: (blob: Blob, startMs: number, endMs: number) => Promise<AudioTrimResult>;
  /**
   * 🔴 **動画の走査**(#683 段②b-1)。始まりがどこへ戻るかを、**切る前に**知るための口。
   * ⚠ 断る理由は値で返る(例外にしない)。
   */
  readonly scanVideo: (blob: Blob, startMs: number, endMs: number) => Promise<VideoScanResult>;
  /**
   * 動画を切る口(走査の結果を使う)。出力は `Blob`(元の部品を指す = コピーしない)。
   * `precise` = 押した所ぴったり(落ちたら何も作らず `preciseFailed` で返る)/ `snap` = 手前の区切りから。
   */
  readonly cutVideo: (
    blob: Blob,
    scan: VideoScan,
    startMs: number,
    endMs: number,
    mode: 'precise' | 'snap',
  ) => Promise<VideoCutResult>;
  /** 確認を出す口(アプリ自身の `<dialog>`)。⚠ `true` = 切り出す。 */
  readonly confirm: (message: string, opts: { okLabel: string; cancelLabel: string }) => Promise<boolean>;
  /**
   * 添付(ノート)の置き場のフォルダ。ルートなら `null`。
   * 🔴 切り出したものを**元の録音と同じフォルダ**に作るため(台帳 #1852 O1 / 依頼 355 A。Gemini 回答 = 推薦どおり)。⚠ 必須にしてある ──
   *   任意だと配線を落としても型が黙り、ルートに作られるまま気づけない。
   */
  readonly parentOf: (lid: string) => string | null;
  /** bytes を添付にする口。⚠ **`attachOne` を通す**(2 つ目の取込口を作らない)。 */
  readonly attach: (
    item: AttachItem,
    place: { readonly parentLid: string | null; readonly keepSelection: boolean },
  ) => Promise<AttachedOne | null>;
  /**
   * 🔴 **元の録音のノートの本文を読む口**(#1232。範囲にかかる文字起こしの行を、切り出した録音へ移すため)。
   * ⚠ 省略可 ── 無い配線では字は移さない(切り出しそのものは今までどおり)。読めなければ `null`。
   */
  readonly readBody?: (lid: string) => Promise<string | null>;
  /** 一時の知らせ(エラーの行とは別)。 */
  readonly notify: (text: string) => void;
  /** 🔴 録ったものへの重い仕事を 1 本ずつにする門(両方向に断る)。省略 = 門なし(単体の test)。 */
  readonly gate?: CaptureJobGate;
}

export interface CaptureTrimmer {
  /** 範囲を切り出して、新しい添付にする。 */
  run(lid: string, startMs: number, endMs: number): Promise<void>;
  /** いま走っているか(描画が「切り出しています…」を出すための観測点)。 */
  readonly busy: boolean;
}

export function createCaptureTrimmer(deps: CaptureTrimDeps): CaptureTrimmer {
  let running = false;
  const fail = (error: string): void => deps.dispatcher.dispatch({ type: 'OP_FAILED', error });
  /**
   * 🔴 **走っていることを画面へ出す**(着地前の動線レビュー 欠陥 3)。
   * ⚠ **state に置く** ── 描画器は同じ document に 2 つ生きうるので、
   *   ここで覚えると片方の面だけ「切り出しています…」になる(§7)。
   */
  const mark = (busy: boolean): void =>
    deps.dispatcher.dispatch({ type: 'SET_CAPTURE_TRIM_BUSY', busy });

  return {
    get busy(): boolean {
      return running;
    },
    async run(lid: string, startMs: number, endMs: number): Promise<void> {
      // ⚠ 2 本目は**断る**(黙って無視しない ── 押したのに何も起きないのと同じになる)
      if (running) {
        fail('いま別の切り出しをしています。終わるまで待ってください。');
        return;
      }
      const items = deps.dispatcher.getState().captureItems ?? [];
      const item = items.find((i) => i.lid === lid);
      if (item === undefined || item.assetKey === null) {
        fail('この添付が見つかりませんでした。');
        return;
      }
      // 🔑 「録音」と書いた字が動画の行にも出ない(種類は行が持つ)
      const noun = item.kind === 'video' ? '動画' : '録音';
      if (!(endMs > startMs)) {
        fail('切り出す範囲を「ここを始まりにする」「ここを終わりにする」で決めてください。');
        return;
      }
      /**
       * 🔴 **本文に書けない間は、重い仕事を始めない**(動線レビュー 欠陥 2)。
       * ⚠ ここで止めないと、**数秒かけて切ってから断る**ことになる。
       * 🔑 判定は `canWriteBody` の 1 か所(呼び側で `phase` を数えない)。
       */
      if (!canWriteBody(deps.dispatcher)) {
        fail(BUSY_BODY_TEXT);
        return;
      }
      // 🔴 切り出し・取り出し・文字起こし・仕上げは 1 本ずつ(どれが走っていても他を断る)
      const leaveGate = deps.gate?.tryEnter('切り出し');
      if (deps.gate !== undefined && leaveGate === null) {
        fail(captureBusyText(deps.gate.current));
        return;
      }
      running = true;
      mark(true);
      /**
       * ⚠ 「切り出しています…」を出す所は**ここ 1 か所**にする(動画は確認の後でもう一度出す)──
       *   出す側を増やすと `status-lifetime.test.ts` の全数(終わりの合図の表)が増える。
       */
      const announceRunning = (): void => deps.notify('切り出しています…');
      announceRunning();
      /**
       * 🔴 **完了の字を出したら true**(#1017 C5)。⚠ 直す前は、どの失敗の枝でも
       *   「切り出しています…」が画面下に**残った**。失敗の出口は `return` が 6 本あるので、
       *   個々の枝ではなく **`finally` で 1 度だけ**消す(新しい枝を足しても漏れない)。
       */
      let finished = false;
      try {
        const blob = await deps.readBlob(item.assetKey);
        if (blob === null) {
          fail(`この${noun}の中身が見つかりませんでした。`);
          return;
        }
        /**
         * 🔴 **切った結果を 1 つの形に揃える**(音は bytes / 動画は元の部品を指す `Blob`)。
         * `nameStartMs` ── 名前に書く始まり。⚠ 動画は**実際に始まる所**(手前へ戻った後)を書く
         *   (名前が「押した所」を言うと、中身とずれて見える)。
         */
        let made: { blob: Blob; size: number; durationMs: number; nameStartMs: number; snapBackMs: number };
        if (item.kind === 'video') {
          const scanned = await deps.scanVideo(blob, startMs, endMs);
          if (!scanned.ok) {
            fail(VIDEO_TRIM_REFUSAL_TEXT[scanned.reason]);
            return;
          }
          /**
           * 🔴 **押した所ぴったりに切れる環境(`precise`)では、確認を出さない**(段②b-2)。
           * ⚠ 切れない環境(WebCodecs が無い / 実際に 1 枚通して動かない)と、**切っている途中で落ちたとき**だけ、
           *   始まりが手前の区切りへ戻る ── そのとき**裁定の文言**で確認する(戻らない = 押した所がちょうど区切りなら出さない)。
           * ⚠ 「切り出しています…」を出したまま問うと、動いていないのに動いて見える ── 問う間は消す。
           * 🔑 やめたら**何も作らない・印も残す**(押し直せば同じものが作れる)。
           */
          let out: VideoCutResult | null = null;
          if (scanned.precise === 'ready') {
            const tried = await deps.cutVideo(blob, scanned.scan, startMs, endMs, 'precise');
            if (!tried.ok && 'preciseFailed' in tried) {
              // 🔴 途中で落ちた:何も作られていない。手前の区切りへ回す(下で確認を出す)
              out = null;
            } else {
              out = tried;
            }
          }
          if (out === null) {
            const ask = snapConfirm(scanned.snapBackMs, startMs);
            if (ask.needed) {
              deps.notify('');
              const go = await deps.confirm(ask.message, { okLabel: ask.okLabel, cancelLabel: ask.cancelLabel });
              if (!go) return;
              announceRunning();
            }
            out = await deps.cutVideo(blob, scanned.scan, startMs, endMs, 'snap');
          }
          if (!out.ok) {
            // 'snap' の道は preciseFailed を返さない ── 返したら取り違え(黙って握りつぶさない)
            fail('preciseFailed' in out ? '切り出せませんでした。' : VIDEO_TRIM_REFUSAL_TEXT[out.reason]);
            return;
          }
          made = {
            blob: out.blob,
            size: out.blob.size,
            durationMs: out.durationMs,
            nameStartMs: out.snappedStartMs,
            snapBackMs: out.snapBackMs,
          };
        } else {
          const cut = await deps.trim(blob, startMs, endMs);
          if (!cut.ok) {
            fail(TRIM_REFUSAL_TEXT[cut.reason]);
            return;
          }
          made = {
            blob: new Blob([cut.bytes], { type: item.mime.split(';')[0]!.trim() }),
            size: cut.bytes.byteLength,
            durationMs: cut.durationMs,
            nameStartMs: startMs,
            snapBackMs: 0,
          };
        }
        const name = trimmedCaptureName(item.name, made.nameStartMs, endMs);
        /**
         * ⚠ **引数を落とす**(着地前レビュー 2-B)── `;codecs=opus` のまま持ち回ると、
         *   拡張子の逆引きに当たらず**書き出しの名前が `.bin` になる**(#205 と同じ形。
         *   `capture.ts` が録音の取り込みで同じことをしている)。
         */
        const mime = item.mime.split(';')[0]!.trim();
        /**
         * 🔴 **直前に採る**(動線レビュー 欠陥 1)。⚠ 押した時点ではなく**ここ**である ──
         *   切るのに数秒かかるので、その間に user が別のノートを開いていることがある。
         */
        const back = deps.dispatcher.getState().selectedLid;
        /**
         * 🔴 **`attachOne` が先に置いた理由を消さない**(着地前レビュー 1-A)。
         *
         * ⚠ 空き容量が足りない等で落ちると、`attachOne` は**自分で `OP_FAILED` を
         *   撃ってから** `null` を返す。⚠ `OP_FAILED` は `state.error` を**無条件に
         *   上書き**するので、そのまま汎用の断り文を撃つと
         *   **「空き容量が足りません」が user の目に一度も触れずに消える**。
         * 🔑 だから**撃つ前の値を控え**、変わっていたら**そちらを残す**。
         */
        const errorBefore = errorMark(deps.dispatcher.getState());
        /**
         * 🔴 **置き場は元の録音と同じフォルダ**(台帳 #1852 O1 / 依頼 355 A)。⚠ 直す前は、フォルダの中にある録音を切り出すと
         *   切り出した物は**ルート**に作られた(画像の描き込みや PDF の「別の PDF として保存」は元と同じフォルダに作られる)。
         *   選択の戻し方は下の `back` のままで変えない(`keepSelection` は偽)。
         */
        const attached = await deps.attach(
          {
            name,
            // 🔑 **元と同じ形**(裁定)── 入れ物も codec も変えないので mime も変えない
            type: mime,
            size: made.size,
            blob: made.blob.type === mime ? made.blob : made.blob.slice(0, made.blob.size, mime),
          },
          { parentLid: deps.parentOf(lid), keepSelection: false },
        );
        if (attached === null) {
          // 🔑 具体的な理由が既に出ていれば、それを残す(汎用の字で塗り潰さない)
          if (newErrorSince(deps.dispatcher.getState(), errorBefore) === null) {
            // ⚠ 切っている間に編集へ入られると、ここで捨てられる ── 原因を言い分ける
            fail(canWriteBody(deps.dispatcher) ? '切り出したものを保存できませんでした。' : BUSY_BODY_TEXT);
          }
          return;
        }
        /**
         * 🔴 **開いていたノートへ返す**(`asset-into-note.ts` と同じ作法)。
         * ⚠ **何も開いていなかったなら、何も開いていない所へ返す** ── `null` を
         *   「撃たない」にすると、中央が**切り出したばかりの添付**に化ける(#684 ㋑ と同じ形)。
         */
        if (back === null) deps.dispatcher.dispatch({ type: 'DESELECT_ENTRY' });
        else if (back !== attached.lid) deps.dispatcher.dispatch({ type: 'SELECT_ENTRY', lid: back });
        // 🔑 印は消す ── 同じ範囲をもう一度押して**同じものを 2 つ**作らせない
        deps.dispatcher.dispatch({ type: 'CLEAR_CAPTURE_TRIM' });
        /**
         * 🔴 **範囲にかかる文字起こしの行を、切り出した録音へ移す**(#1232。user 指示 2026-10-26)。
         * 時刻は切り出しの始まり(動画は実際に始まる所)を引いて、切り出した録音の中の位置にする。
         * ⚠ 移せなくても切り出しは済んでいる ── 失敗は黙って字を移さないだけ(元の文字起こしは残る)。
         */
        let movedNote = '';
        if (deps.readBody !== undefined) {
          try {
            const src = await deps.readBody(lid);
            const clip = src === null ? null : clipTranscript(src, made.nameStartMs, endMs);
            if (clip !== null) {
              // ⚠ 書き込める間だけ ── 追記が詰まっていると、赤い断りが出て切り出しの結果が隠れる。移せなかったことは一行で言う
              if (canWriteBody(deps.dispatcher) && deps.dispatcher.getState().entryMetas.has(attached.lid)) {
                deps.dispatcher.dispatch({
                  type: 'APPEND_TO_ENTRY',
                  lid: attached.lid,
                  text: clip.text,
                  heading: transcriptHeading(new Date()),
                  target: null,
                });
                movedNote = `。範囲の文字起こし ${clip.lines} 行も移しました`;
              } else {
                movedNote = '。範囲の文字起こしは、本文に書き込めなかったので移していません(元の録音の文字起こしは残っています)';
              }
            }
          } catch {
            /* 字が移せなくても、切り出した録音は出来ている */
          }
        }
        /**
         * 🔴 **一覧を集め直す**(#683 段②a、着地前の実ブラウザ smoke が拾った)。
         *
         * ⚠ この面の一覧(`captureItems`)は**タブを開いた瞬間に 1 度**集めるだけで、
         *   `CREATE_ENTRY` を見ていない ── だから**切り出したものが一覧に出ない**。
         *   🔴 user から見ると「**押したのに何も起きなかった**」と読める
         *   (実体は在るのに、在るはずの場所に出ない = いちばん気づけない壊れ方)。
         * ⚠ `SYS_BOOTED` の枝は集め直すが、あれが飛ぶのは**別タブが書いたとき**である。
         */
        deps.dispatcher.dispatch({ type: 'REFRESH_CAPTURE_SCAN' });
        finished = true; // ⚠ 次の「切り出しました」が進行中の欄を空にする(`status-lifetime.ts` ── 結果は進行中の終わりでもある)
        // 🔑 戻ったときは、済んだ後の一行にも「何秒早く始まるか」を残す(確認で見た数字を後から確かめられる)
        deps.notify(
          `切り出しました:「${name}」(${elapsedText(made.durationMs)})${snapDoneNote(made.snapBackMs)}${movedNote}`,
        );
      } catch (e: unknown) {
        fail(`切り出せませんでした(${errorText(e)})`);
      } finally {
        if (!finished) deps.notify('');
        // ⚠ **必ず解く** ── 解かないと、1 度失敗しただけで以後ずっと断るようになる
        running = false;
        leaveGate?.();
        mark(false);
      }
    },
  };
}
