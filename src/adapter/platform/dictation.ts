/**
 * 🔴 **音声入力**(#2170 段 1。追記欄の下段の右、送信ボタンの左)── ブラウザの音声認識(Web Speech API の
 *   `SpeechRecognition` / `webkitSpeechRecognition`)で話した言葉を字にして、追記欄へ入れる。
 *
 * ⚠ **使えないブラウザではボタンを出さない**(押しても何も起きないボタンを作らない)── 判定はここ 1 か所(`dictationSupported`)。
 * ⚠ 認識の処理はブラウザ側にある(Chrome などは声を外部の認識サービスへ送る)── ボタンの説明でそう言う(`DICTATION_TITLE`)。
 *   PKC 自身は声も字も外へ送らない。
 * 🔑 使い捨て: 押すたびに 1 つ作り、止まったら手放す(常駐させない)。
 */

/** ボタンの名前と説明(標準書 §5「名前: 起きること」)。 */
export const DICTATION_NAME = '音声入力';
export const DICTATION_TITLE =
  '音声入力: 話した言葉を追記する内容に入れます。もう一度押すと止めます(ブラウザの音声認識を使います。ブラウザによっては声が外部の認識サービスへ送られます)';

/** 認識の 1 回ぶんの最小の形(型だけ。実物はブラウザの物)。 */
interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}

type RecognitionCtor = new () => RecognitionLike;

function ctorOf(win: Window | null | undefined): RecognitionCtor | null {
  if (win === null || win === undefined) return null;
  const w = win as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** このブラウザで音声入力が使えるか(ボタンを出すかの唯一の判定)。 */
export function dictationSupported(win: Window | null | undefined): boolean {
  return ctorOf(win) !== null;
}

export interface DictationHandlers {
  /** 確定した字(1 区切りずつ)。 */
  readonly onText: (text: string) => void;
  /** 止まった(押して止めた・黙った・断られた のどれでも 1 回だけ)。 */
  readonly onEnd: () => void;
  /** 断られた・聞き取れなかった理由(画面に出す 1 行)。 */
  readonly onError: (message: string) => void;
}

export interface DictationSession {
  /**
   * 押して止める。⚠ ブラウザは止めた**後に**最後の確定した字を届け、それから終わる(`end`)── だから待つ。
   * 終わりが来ないブラウザのために、{@link STOP_GRACE_MS} で打ち切る。
   */
  readonly stop: () => void;
  /** すぐ止める(ノートを移った等)。届いていない字は捨てる。 */
  readonly abort: () => void;
}

/** 押して止めたあと、最後の字と終わりを待つ上限(ミリ秒)。 */
export const STOP_GRACE_MS = 3000;

/** 認識の断り(`error`)を、画面に出す 1 行へ。 */
export function dictationErrorMessage(code: string | undefined): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '音声入力を使えません(マイクの使用が許可されていません。ブラウザの設定で許可してください)';
    case 'no-speech':
      return '声が聞き取れませんでした。もう一度押して話してください';
    case 'audio-capture':
      return '音声入力を使えません(マイクが見つかりません)';
    case 'network':
      return '音声入力を使えません(ブラウザの音声認識サービスにつながりません)';
    case 'aborted':
      return '';
    default:
      return '音声入力が止まりました。もう一度押してください';
  }
}

/**
 * 話し始める。使えなければ `null`(呼び手はボタンを出していないはずだが、念のため黙らない側で扱う)。
 * ⚠ `onEnd` はどの止まり方でも 1 回だけ呼ぶ。
 */
export function startDictation(win: Window | null | undefined, lang: string, h: DictationHandlers): DictationSession | null {
  const Ctor = ctorOf(win);
  if (Ctor === null) return null;
  let rec: RecognitionLike;
  try {
    rec = new Ctor();
  } catch {
    return null;
  }
  let ended = false;
  let grace: ReturnType<typeof setTimeout> | null = null;
  const end = (): void => {
    if (ended) return;
    ended = true;
    if (grace !== null) clearTimeout(grace);
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    h.onEnd();
  };
  rec.lang = lang;
  rec.continuous = true;
  rec.interimResults = false;
  rec.onresult = (ev) => {
    for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
      const r = ev.results[i];
      if (r === undefined || !r.isFinal) continue;
      const text = r[0]?.transcript ?? '';
      if (text.trim() !== '') h.onText(text);
    }
  };
  rec.onerror = (ev) => {
    const msg = dictationErrorMessage(ev.error);
    if (msg !== '') h.onError(msg);
  };
  rec.onend = end;
  try {
    rec.start();
  } catch {
    end();
    return null;
  }
  return {
    stop: () => {
      if (ended || grace !== null) return;
      try {
        rec.stop();
      } catch {
        end();
        return;
      }
      grace = setTimeout(end, STOP_GRACE_MS);
    },
    abort: () => {
      if (ended) return;
      // 先に受け口を外す(止めた後に届く字を入れない)
      end();
      try {
        if (typeof rec.abort === 'function') rec.abort();
        else rec.stop();
      } catch {
        /* 既に止まっている */
      }
    },
  };
}
