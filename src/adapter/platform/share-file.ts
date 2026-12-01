/**
 * 🔴 **ファイルを共有シートで渡す(対応端末)/ 渡せなければ従来どおりダウンロード**(#2146 段 1)。
 *
 * iPhone(Safari・ホーム画面の PWA)/ iPad / macOS Safari では、ダウンロードよりも共有シート(AirDrop・iCloud Drive・
 * 「ファイル」に保存)の方が相手の端末へ渡しやすい。⚠ Windows / Linux の Chrome も `navigator.share` を持つが、
 * そこでは従来どおりダウンロードにする(書き出しの見え方を変えない)── 共有を先にするのは Apple の端末と指の端末だけ。
 *
 * - 共有をやめた(`AbortError`)は失敗ではない ── `'cancelled'` を返して静かに終わる。
 * - 共有の窓を出せない(`NotAllowedError` = 押した操作の続きでなくなった・`TypeError` 等)は、ダウンロードへ倒す。
 * - ⚠ ObjectURL はダウンロード側(`downloadBlob`)が寿命を持つ。共有の `File` は呼び側の参照が切れれば解放される。
 */
import { downloadBlob } from './download';

export type ShareOutcome = 'shared' | 'cancelled' | 'downloaded';

export interface ShareEnv {
  /** 共有を先にする端末か(Apple の端末・指の端末)。 */
  preferShare(): boolean;
  canShare?(data: ShareData): boolean;
  share?(data: ShareData): Promise<void>;
  download(name: string, blob: Blob): void;
}

/** 共有を先にする端末か(判定はここ 1 本)。 */
export function prefersShareSheet(ua: string, coarse: boolean): boolean {
  if (/iPhone|iPad|iPod|Macintosh|Mac OS X/.test(ua)) return true;
  return coarse && /Android/.test(ua);
}

function browserEnv(): ShareEnv {
  const nav = globalThis.navigator as (Navigator & { canShare?: (d: ShareData) => boolean }) | undefined;
  return {
    preferShare: () => prefersShareSheet(nav?.userAgent ?? '', globalThis.matchMedia?.('(pointer: coarse)').matches === true),
    ...(typeof nav?.canShare === 'function' ? { canShare: (d: ShareData) => nav.canShare?.(d) === true } : {}),
    ...(typeof nav?.share === 'function' ? { share: (d: ShareData) => nav.share(d) } : {}),
    download: downloadBlob,
  };
}

/** 共有シートで渡せるか(押す前の判定。ボタンの字を変えるのに使う)。 */
export function canShareFile(file: File, env: ShareEnv = browserEnv()): boolean {
  if (!env.preferShare() || env.share === undefined || env.canShare === undefined) return false;
  try {
    return env.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/**
 * 🔴 **共有する / できなければダウンロードする**。⚠ 押した操作の中で呼ぶ(共有の窓は user の操作の続きでしか出ない)。
 */
export async function shareOrDownload(name: string, blob: Blob, opts: { title?: string } = {}, env: ShareEnv = browserEnv()): Promise<ShareOutcome> {
  const file = blob instanceof File && blob.name === name ? blob : new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (canShareFile(file, env) && env.share !== undefined) {
    try {
      await env.share({ files: [file], ...(opts.title === undefined ? {} : { title: opts.title }) });
      return 'shared';
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') return 'cancelled';
      // NotAllowedError(操作の続きでなくなった)など ── ダウンロードへ倒す
    }
  }
  env.download(name, blob);
  return 'downloaded';
}
