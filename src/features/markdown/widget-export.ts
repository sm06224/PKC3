/**
 * 🔴 **ウィジェットを単体の HTML ファイルにする**(#2090 ③。v4.1 Phase 1 / PR-2)。
 *
 * ノートの中の HTML / React のウィジェット(` ```html id="…" ` / ` ```html asset:鍵 ` / ` ```react id="…" `)を、
 * **1 枚の `.html`** としてブラウザで直に開ける形に組む純関数。
 * 🔑 DOM を持たない(後段の #2098 ── 持ち出し用の zip の `tools/*.html` ── でもそのまま使う)。
 *
 * ## 書き出した 1 枚が持つ物
 *
 * 1. 完全な文書(`<!DOCTYPE html><html lang="ja" data-pkc-tone="…">`・`<meta charset>`・`<title>`)
 * 2. 書き出した時点の親の配色(`--pkc-*` を `:root` に焼く ── 親が居なくても同じ見た目で読める)
 * 3. `window.pkcWidget`(`id` / `getTheme` / `onTheme` / `storage` / `readNoteContext` ほか)── 親が居ないので
 *    ノートの参照は**待たずに空**で答える(`widget-bridge.ts` の prelude が `window.parent === window` を見る)
 * 4. `id=` の在るウィジェットは、書き出した時点の保存(`seed`)── 1 行目の同期 `localStorage.getItem` が続きの値を返す。
 *    ブラウザの保存が使えれば**最初に開いたときだけ** `seed` を入れ、以後の変更はそこに残る
 *    (鍵は `pkc3-widget-export.<id>.` の下に分ける ── `file://` では全ファイルが同じ保存を共有するため)。
 *    使えない環境(投げる・opaque origin)ではその場限りの保存に落ちる(止まらない)。
 *
 * ## 🔴 安全の既定
 *
 * - HTML のウィジェットは、画面の箱と**同じ文書の組み方**(`buildHtmlSandboxDoc`)を通す ── CSP
 *   (`connect-src 'none'`・外部の script 不可・外部画像は書き出した人の設定のまま)も同じ。外へ出る口を足さない。
 *   ⚠ 例外は添付 HTML ウィジェットに user が許した権限(#2090 ②)だけ ── 画面の箱と同じ CSP をそのまま引き継ぐ。
 * - `<script>` に埋める値は必ず `inlineJson`(`</script>` / `<!--` で文書を切らせない)。
 */
import { safeName } from '@features/export/file-name';
import { inlineJson, storageShimInvocation } from '@features/launcher/app-storage-shim';
import { buildHtmlSandboxDoc } from './html-sandbox';
import {
  DEFAULT_WIDGET_PERMISSIONS,
  grantedWidgetPermissions,
  WIDGET_PERMISSION_LABELS,
  type WidgetPermissionSet,
} from './widget-permissions';
import {
  safeTokenValue,
  WIDGET_ID_RE,
  WIDGET_STORAGE_LIMIT,
  WIDGET_STORAGE_MESSAGE,
  WIDGET_THEME_MSG_TYPE,
  WIDGET_THEME_TOKENS,
  widgetThemePreludeScript,
  type WidgetTheme,
} from './widget-bridge';

/** 単体の HTML の中の箱の名乗り(親が居ないので照合されない。固定でよい)。 */
export const STANDALONE_WIDGET_FRAME_ID = 'pkc-widget-standalone';

/** 単体の HTML がブラウザの保存に使う前置き(`file://` の共有の保存の中で、他のファイルと混ぜない)。 */
export const STANDALONE_STORAGE_ROOT = 'pkc3-widget-export.';

export interface StandaloneWidgetHeadOptions {
  /** `id=` の在るときだけ(状態を持つ)。 */
  readonly widgetId: string | null;
  /** 書き出した時点の保存(`id=` の在るときだけ使う)。 */
  readonly seed: Readonly<Record<string, string>>;
  /** 書き出した時点の親の配色。 */
  readonly theme: WidgetTheme;
  /**
   * 🔴 **箱の名乗り**(#2098 後半)。省略すると `STANDALONE_WIDGET_FRAME_ID`(親が居ないので照合されない)。
   * 配布パッケージの `tools/*.html` は `index.html` のタブの `<iframe data-pkc-html-render-id="…">` と**同じ字**を渡す ──
   * 親(`portable-widget-bridge`)が送り主を 1 対 1 で照合できるようにするため(高さ・テーマ・確認つきの入出力)。
   */
  readonly frameId?: string;
}

export interface StandaloneWidgetOptions extends StandaloneWidgetHeadOptions {
  /** ウィジェットの HTML(添付の中身 / 本文に書いた HTML。断片でも完全な文書でもよい)。 */
  readonly content: string;
  /** `<title>` の字。 */
  readonly title: string;
  /** 外部の画像を読み込ませるか(書き出した面の設定のまま。⚠ 既定は塞ぐ側)。 */
  readonly allowExternalImages?: boolean;
  /**
   * 添付 HTML ウィジェットに許している追加権限(#2090 ②)── 保存した 1 枚にもそのまま引き継ぐ。
   * ⚠ 既定は全部オフ(厳格な CSP)。直書きの ` ```html ` の呼び手は渡さない。
   */
  readonly permissions?: WidgetPermissionSet;
}

/** 箱の名乗り(渡された字が安全な形のときだけ使う ── 属性・script の字に入るので英数と `-` `_` に限る)。 */
function frameIdOf(opts: { readonly frameId?: string }): string {
  return typeof opts.frameId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(opts.frameId) ? opts.frameId : STANDALONE_WIDGET_FRAME_ID;
}

/** 箱の中の名前(`--pkc-*`)として渡してよい物だけを、値を確かめて残す(呼び手の値を信じない)。 */
function cleanTheme(theme: WidgetTheme): WidgetTheme {
  const allowed = new Set(WIDGET_THEME_TOKENS.map(([n]) => n));
  const tokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(theme.tokens)) {
    if (!allowed.has(k) || typeof v !== 'string') continue;
    const ok = safeTokenValue(v);
    if (ok !== null) tokens[k] = ok;
  }
  return { tone: theme.tone === 'dark' ? 'dark' : 'light', tokens };
}

/** 名前空間の 1 区画を符号化する(`widget-bridge.ts` の保存先と同じ規則 ── `.` も逃がす)。 */
function seg(s: string): string {
  return encodeURIComponent(s).replace(/\./g, '%2E');
}

/**
 * ブラウザの保存の続きを読むか、`seed` を入れるかを**開いたときに**決める台本(ES5)。
 * 返す値が保存の shim の初期値になる。⚠ 本物の `localStorage` を一旦隠す(shim は本物が読めると何もしない)。
 */
const STANDALONE_STORAGE_BOOT =
  '(function(seed,ns,tag){' +
  "'use strict';" +
  'var real=null;var has=Object.prototype.hasOwnProperty;var pre=ns+\'k.\';' +
  "try{real=window.localStorage;real.getItem(ns+'seeded');}catch(e){real=null;}" +
  'var init=seed;' +
  'if(real){try{' +
  "if(real.getItem(ns+'seeded')==='1'){init={};" +
  'for(var i=0;i<real.length;i++){var k=real.key(i);if(k!==null&&k.indexOf(pre)===0)init[k.slice(pre.length)]=real.getItem(k);}}' +
  'else{for(var s in seed){if(has.call(seed,s))real.setItem(pre+s,String(seed[s]));}' +
  "real.setItem(ns+'seeded','1');}" +
  '}catch(e){init=seed;}}' +
  "window.addEventListener('message',function(e){" +
  "if(e.source!==window)return;var d=e.data;if(!d||d.tag!==tag||d.op==='ack')return;" +
  'var ok=true;' +
  'if(real){try{' +
  "if(d.op==='set')real.setItem(pre+d.key,String(d.value));" +
  "else if(d.op==='remove')real.removeItem(pre+d.key);" +
  "else if(d.op==='clear'){var ks=[];for(var j=0;j<real.length;j++){var q=real.key(j);if(q!==null&&q.indexOf(pre)===0)ks.push(q);}" +
  'for(var m=0;m<ks.length;m++)real.removeItem(ks[m]);}' +
  '}catch(err){ok=false;}}' +
  "if(typeof d.seq==='number'){try{window.postMessage({tag:tag,op:'ack',seq:d.seq,ok:ok},'*');}catch(err){}}" +
  '});' +
  "try{Object.defineProperty(window,'localStorage',{value:undefined,writable:true,configurable:true});}catch(e){}" +
  'return init;' +
  '})';

/**
 * 単体の HTML の `<head>` に足す物(配色・保存・`pkcWidget`)。
 * 🔑 HTML のウィジェットと React のウィジェット(adapter が箱の文書を組む)の**両方が使う 1 本**。
 * ⚠ 置く場所は CSP の `<meta>` の後・ウィジェットの中身の前(`buildHtmlSandboxDoc` / `reactFrameDoc` の `headExtra`)。
 */
export function standaloneWidgetHead(opts: StandaloneWidgetHeadOptions): string {
  const theme = cleanTheme(opts.theme);
  const vars = Object.entries(theme.tokens)
    .map(([k, v]) => `${k}:${v};`)
    .join('');
  // 🔑 地の色は `html` に塗る(箱の既定の見た目は `body` を透かすので、親の居ない所では地が要る)
  const style =
    `<style>:root{${vars}color-scheme:${theme.tone};}` +
    'html{background:var(--pkc-bg,#fff);color:var(--pkc-fg,#222);}</style>';
  const widgetId = opts.widgetId !== null && WIDGET_ID_RE.test(opts.widgetId) ? opts.widgetId : null;
  const storage =
    widgetId === null
      ? ''
      : '<script>' +
        storageShimInvocation(
          `${STANDALONE_STORAGE_BOOT}(${inlineJson(opts.seed)},${inlineJson(`${STANDALONE_STORAGE_ROOT}${seg(widgetId)}.`)},${inlineJson(WIDGET_STORAGE_MESSAGE)})`,
          WIDGET_STORAGE_LIMIT,
          WIDGET_STORAGE_MESSAGE,
        ) +
        '</script>';
  // 🔑 `pkcWidget.getTheme()` / `onTheme` にも書き出した時点の配色を渡す(画面の箱と同じ合図を自分へ送る)
  const initialTheme =
    '<script>try{window.postMessage(' +
    `{type:${inlineJson(WIDGET_THEME_MSG_TYPE)},tone:${inlineJson(theme.tone)},tokens:${inlineJson(theme.tokens)}},'*');}catch(e){}` +
    '</script>';
  return style + storage + widgetThemePreludeScript(frameIdOf(opts), widgetId) + initialTheme;
}

/** 箱の文書の組み手(`buildHtmlSandboxDoc` / `reactFrameDoc`)が必ず出す書き出し。 */
const DOC_HEAD_PREFIX = '<!DOCTYPE html><html><head><meta charset="utf-8">';

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 箱の文書を**単体の文書**の外形にする(`lang` / 配色の印 / `<title>`)。
 * ⚠ 受けるのはこのリポジトリの組み手が作った文書だけ(書き出しの形が決まっている)── 形が違えばそのまま返す。
 */
export function standaloneShell(doc: string, title: string, tone: WidgetTheme['tone']): string {
  if (!doc.startsWith(DOC_HEAD_PREFIX)) return doc;
  const t = tone === 'dark' ? 'dark' : 'light';
  const name = title.trim() === '' ? 'ウィジェット' : title.trim();
  return (
    `<!DOCTYPE html><html lang="ja" data-pkc-tone="${t}"><head><meta charset="utf-8">` +
    `<title>${escapeText(name)}</title>` +
    doc.slice(DOC_HEAD_PREFIX.length)
  );
}

/**
 * 🔴 **HTML のウィジェットを単体の 1 枚にする**。
 * 中身は画面の箱と同じ組み方(`buildHtmlSandboxDoc`)で包む ── 断片も、完全な文書(`<!DOCTYPE html>`〜)も
 * 画面と同じに読める(完全な文書は `body` の中に入り、ブラウザが `<html>` / `<head>` の重なりを畳む)。
 */
export function buildStandaloneWidgetHtml(opts: StandaloneWidgetOptions): string {
  const permissions = opts.permissions ?? DEFAULT_WIDGET_PERMISSIONS;
  const doc = buildHtmlSandboxDoc(
    opts.content,
    frameIdOf(opts),
    opts.allowExternalImages === true,
    standaloneWidgetHead(opts) + widgetPermissionsMeta(permissions),
    permissions,
  );
  return withPermissionBanner(standaloneShell(doc, opts.title, opts.theme.tone), permissions);
}

/** 🔴 権限を含めた単体の HTML の機械向けの印(#2162 §1)。`content` は権限の種別をスペースで並べた字。 */
export const WIDGET_PERMISSIONS_META_NAME = 'pkc3-widget-permissions';

/** 受け手向けの帯の印(test と smoke が引く)。 */
export const WIDGET_PERMISSION_BANNER_ATTR = 'data-pkc3-permission-banner';

/** 受け手向けの帯の字(権限の表示名は `WIDGET_PERMISSION_LABELS` の 1 本)。 */
export function widgetPermissionBannerText(permissions: WidgetPermissionSet): string {
  const names = grantedWidgetPermissions(permissions).map((p) => WIDGET_PERMISSION_LABELS[p].label);
  return `このファイルには許可された権限が含まれています: ${names.join('・')}`;
}

/** 権限の印の `<meta>`(権限が 0 件なら空の字 ── 権限なしの 1 枚は従来と 1 バイトも違わない)。 */
function widgetPermissionsMeta(permissions: WidgetPermissionSet): string {
  const granted = grantedWidgetPermissions(permissions);
  if (granted.length === 0) return '';
  // ⚠ 種別は固定の英字(`external-scripts` / `network`)だけ ── それでも属性の字は逃がす
  return `<meta name="${WIDGET_PERMISSIONS_META_NAME}" content="${escapeAttr(granted.join(' '))}">`;
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;');
}

/**
 * 🔴 **権限を含めた単体の HTML の受け手に、一目で分かる控えめな帯を出す**(#2162 §1)。
 * - 文書の `<body>` の直後(ウィジェットの中身より前)に 1 本だけ差す。`×` で閉じられる。
 * - ⚠ 権限が 0 件なら**何も足さない**。
 * - ⚠ 字は `escapeText` を通す(表示名は固定の字だが、HTML に字を焼く所は必ず逃がす)。
 * - 🔑 見た目はウィジェットの CSS に崩されないよう `all:initial` から組む。閉じる操作は inline の属性
 *   (CSP は `script-src 'unsafe-inline'` ── 箱と同じ方針のまま。外へ出る口は増やさない)。
 */
function withPermissionBanner(doc: string, permissions: WidgetPermissionSet): string {
  if (grantedWidgetPermissions(permissions).length === 0) return doc;
  // 🔑 最初の `</head><body>` は組み手の物(`<head>` に入る字は CSP・逃がした JSON・固定の台本だけ)
  const at = doc.indexOf('</head><body>');
  if (at < 0) return doc;
  const cut = at + '</head><body>'.length;
  const banner =
    `<div ${WIDGET_PERMISSION_BANNER_ATTR}="" role="note" style="all:initial;display:flex;align-items:center;gap:8px;` +
    'box-sizing:border-box;width:100%;padding:4px 8px;font:12px/1.5 system-ui,sans-serif;' +
    'color:var(--pkc-fg,#222);background:var(--pkc-surface,#fff8e1);border-bottom:1px solid var(--pkc-border,#e0c870);">' +
    `<span style="all:initial;flex:1;font:inherit;color:inherit;">${escapeText(widgetPermissionBannerText(permissions))}</span>` +
    '<button type="button" aria-label="閉じる" title="閉じる" onclick="this.parentNode.remove()" ' +
    'style="all:initial;cursor:pointer;padding:0 4px;font:14px/1 system-ui,sans-serif;color:inherit;">×</button>' +
    '</div>';
  return doc.slice(0, cut) + banner + doc.slice(cut);
}

/** 拡張子 `.html` / `.htm` を外した名前。 */
function stripHtmlExt(name: string): string {
  return name.replace(/\.x?html?$/i, '');
}

/**
 * 🔴 **書き出すファイルの名前**。サニタイズは `safeName` の 1 本(2 本目を作らない)。
 * 優先は `id=` → 添付のファイル名 → ノートの題名 → `widget`。
 */
export function widgetExportFileName(opts: {
  readonly widgetId?: string | null;
  readonly assetName?: string | null;
  readonly noteTitle?: string | null;
}): string {
  const candidates = [opts.widgetId, opts.assetName ? stripHtmlExt(opts.assetName) : null, opts.noteTitle];
  const base = candidates.find((c): c is string => typeof c === 'string' && c.trim() !== '') ?? 'widget';
  return `${safeName(base)}.html`;
}

/**
 * 添付のファイル名から `id=` に書ける名前を作る(`WIDGET_ID_RE` に合う形)。
 * ⚠ 英数字の残らない名前(日本語だけ等)は `widget` に落とす。
 */
export function widgetIdFromFileName(name: string): string {
  const slug = stripHtmlExt(name)
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 64)
    .replace(/[-_]+$/, '');
  return WIDGET_ID_RE.test(slug) ? slug : 'widget';
}

/**
 * 🔴 **添付の HTML をウィジェットとして本文に置く記法**(添付の画面の「ウィジェット記法をコピー」。#2090)。
 * 中身は空の囲み ── 中身は添付から読む(`fence-asset.ts`)。
 */
export function widgetFenceForAsset(assetKey: string, fileName: string): string {
  return `\`\`\`html asset:${assetKey} id="${widgetIdFromFileName(fileName)}"\n\`\`\``;
}
