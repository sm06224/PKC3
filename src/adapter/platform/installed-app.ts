/**
 * 🔴 **PKC を「アプリとして入れて」開いているか**(#884 段③)。
 *
 * ブラウザのタブで使っているときは false。入れたアプリの窓(`display-mode` が
 * standalone / minimal-ui / window-controls-overlay)か、iOS のホーム画面から
 * 開いたとき(`navigator.standalone`)に true。
 *
 * ⚠ 使うのは「アプリの開き方」の選択肢を出すかの判定だけ(`appOpenChoicesVisible`)。
 * ⚠ `matchMedia` が無い環境(古い WebView / test)は false ── 呼び側の
 *   「既定と違う値を選んである人には出す」で、選んだ値を戻せない片道は防ぐ。
 */
/**
 * ⚠ `fullscreen` は含めない ── F11 でブラウザを全画面にしただけでも `display-mode: fullscreen` が立つ。
 *   アプリとして入れた窓ではないので、入れている扱いにしてはいけない。
 */
export const INSTALLED_MODES = ['standalone', 'minimal-ui', 'window-controls-overlay'] as const;

export function isInstalledApp(): boolean {
  try {
    if (isIosStandalone()) return true;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return INSTALLED_MODES.some((m) => window.matchMedia(`(display-mode: ${m})`).matches);
  } catch {
    return false;
  }
}

/**
 * 🔴 **iOS のホーム画面から開いた PWA か**(#2141)── `navigator.standalone === true` の 1 本だけで決める。
 *
 * `isInstalledApp` は PC / Android の PWA(`display-mode: standalone`)でも真になるが、上端の縁のぼかし(ステータスバーの
 * 下へ約 38pt 伸びる)は iOS のホーム画面の PWA だけで起きる。⚠ だから `isInstalledApp` とは別の問いとして分ける ──
 * PC・Android の PWA(`navigator.standalone` が無い = undefined)と Safari の通常のタブ(false)は偽。
 */
export function isIosStandalone(): boolean {
  try {
    return typeof navigator !== 'undefined' && (navigator as { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}
