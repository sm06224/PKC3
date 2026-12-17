/**
 * 🔴 **閲覧用 HTML に、図とグラフを絵として埋め込む**(#1648 の 4。Gemini 裁定 = 推薦 B)。
 *
 * Word / PowerPoint / PDF では絵で出るのに、閲覧用 HTML だけ原文のコードで出ていた
 * (開く側に mermaid / chart.js を積まないため)。同じノートを 3 通りで渡したとき、
 * 受け取る人には HTML だけ見え方が違う理由が分からない ── 書き出すときに絵にして埋め込む。
 *
 * ## 作り
 *
 * - 図(mermaid)は SVG、グラフは PNG を **`<img src="data:…">` 1 枚**にして置く。
 *   🔑 inline の `<svg>` にしない ── 図ごとの id・style が他の図や本文に漏れず、
 *   絵の中に script が入っていても動かない(`<img>` は script を走らせない)。
 * - 描くのは**画面と同じ産出器**(`ExportDeps.renderFigureVector` / `renderFigure`)── 別に描かない。
 * - 描けなかった図・グラフは**器をそのまま残す**(= 閲覧側が原文の字で出し、件数も注意に数える)。
 *   黙って消さない。
 * - 同じ原文は 1 回しか描かない。描くのは直列(メインスレッドを奪い合わない)。
 * - 器が 0 個なら**何も呼ばない**(図の無いノートの書き出しは 1 バイトも変わらない)。
 *
 * ⚠ 絵にした器からは `data-pkc-mermaid-src` / `data-pkc-chart-src` / `data-pkc-plotly-src` を**外す**。閲覧側の script は
 *   この 3 つの属性を持つ器の中身を原文に戻すので、残すと絵が消える。原文は `data-pkc-figure-src` に残す。
 */

import { svgWithIntrinsicSize } from '../svg-intrinsic-size';
import { fenceSizeFromAttrs, fenceWidthCss, isFenceSizeEmpty, type FenceSize } from '../markdown/fence-size';

export interface FigureBakers {
  /** 図(mermaid)を SVG の字にする。`null` = 描けない。 */
  readonly vector: (kind: string, source: string) => Promise<string | null>;
  /**
   * グラフ等を PNG にする。`null` = 描けない。
   * 🔴 `size` = 囲みに書いた縦横(` ```chart width=640 height=300 `。v4.2 PR-1)。無指定なら `undefined`(今までどおり)。
   * ⚠ 3 つ目は紙の配色(`paper`)── 閲覧用 HTML は渡さない(`undefined`)。
   * 🔴 5 つ目 = そのノートの全文(v4.2 PR-6)── GPU のグラフ(`gpu-chart`)にだけ渡す。`"source": "view:…"` /
   *   `"dataset:…"` は同じノートの名前付きの表・ビューを評価して焼く。⚠ 渡さない呼び手(Word 等)では今までどおり。
   */
  readonly raster: (
    kind: string,
    source: string,
    paper?: boolean,
    size?: FenceSize,
    noteBody?: string,
  ) => Promise<{ blob: Blob; cssWidth: number } | null>;
}

/**
 * 焼ける器の種類。🔑 `gpu-chart` は GPU で直接描くグラフ(v4.1 PR-7)── 書き出しでは同じ座標の 2D canvas で PNG に焼く
 * (本文に直に書いたデータ・添付の CSV・同じノートのビュー / データセット。v4.2 PR-6)。
 * 焼けなかった物(添付が無い・循環・SQL の誤り)は器のまま = 原文の字で残り、件数の注意に数えられる。
 */
type FigureKind = 'mermaid' | 'chart' | 'plotly' | 'gpu-chart';

/**
 * 書き出しでグラフを焼く基準の幅(CSS px。紙の本文幅なり ── `main.ts` の `renderFigure` が渡す 720)。
 * 🔑 焼いた幅がこれと違う = どこかで幅を指定した印(v4.2 PR-8)。
 */
export const FIGURE_BASE_WIDTH = 720;

/**
 * `markdown-render.ts` が出す器(mermaid / chart)。属性の値は HTML の escape 済み。
 * 🔴 3 つ目の組 = 縦横の固定の属性(`data-pkc-fixed-width` / `-height`。v4.2 PR-1)── 無ければ空。
 */
const FIGURE_RE =
  /<div class="pkc-(mermaid|chart|plotly|gpu-chart)-placeholder" data-pkc-(?:mermaid|chart|plotly|gpu-chart)-src="([^"]*)" data-pkc-md-block-kind="(?:mermaid|chart|plotly)"((?: data-pkc-fixed-(?:width|height)="[^"]*")*)><pre[^>]*><code[^>]*>[\s\S]*?<\/code><\/pre><\/div>/g;

/** 器の縦横の属性(正規表現の 3 つ目の組)を読み直す ── 同じ門(`fenceSizeFromAttrs`)を通す。 */
function sizeOfAttrs(attrs: string): FenceSize {
  const pick = (name: string): string | null => new RegExp(` ${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
  return fenceSizeFromAttrs(pick);
}

/** 縦横を鍵に添える(同じ原文でも大きさが違えば別の絵)。無指定なら空。 */
function sizeKey(size: FenceSize): string {
  return isFenceSizeEmpty(size) ? '' : `\n${size.width === undefined ? '' : fenceWidthCss(size.width)}x${String(size.height ?? '')}`;
}

function unescapeAttr(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    bin += String.fromCharCode(...bytes.subarray(i, i + STEP));
  }
  return btoa(bin);
}

function utf8Base64(text: string): string {
  return toBase64(new TextEncoder().encode(text));
}

/** 描いた絵の `<img>`(原文は `alt` に入れない ── 長いので `data-pkc-figure-src` へ)。 */
async function bakeOne(
  kind: FigureKind,
  source: string,
  bakers: FigureBakers,
  size: FenceSize = {},
  noteBody?: string,
): Promise<string | null> {
  if (kind === 'mermaid') {
    const svg = await bakers.vector('mermaid', source).catch(() => null);
    if (svg !== null && svg.trim() !== '') {
      // 🔴 **実寸を書き込んでから埋め込む**(user 報告 2026-12-17「書き出しHTMLでマーメイド図が拡大されすぎて読みにくい」)。
      //   mermaid の SVG は `width="100%"` なので、`<img>` は本来の幅を持たない ── `display:block` の `<img>` は
      //   **本文の幅いっぱいに引き伸ばされ**、2〜3 個の箱の小さい図でも字が何倍にもなっていた。
      //   viewBox の実寸を書けば、小さい図は実寸のまま、大きい図は `max-width:100%` で本文の幅に収まる(画面と同じ見え方)。
      return `<img alt="図" src="data:image/svg+xml;base64,${utf8Base64(svgWithIntrinsicSize(svg))}">`;
    }
  }
  // グラフ(chart.js は canvas に描くのでベクタ源が無い)と、SVG にできなかった図は PNG で
  const fixed = !isFenceSizeEmpty(size);
  // ⚠ 本文は GPU のグラフにだけ添える(他の産出器の呼び方は 1 つも変えない)
  const drawn = await (
    kind === 'gpu-chart' && noteBody !== undefined
      ? bakers.raster(kind, source, undefined, fixed ? size : undefined, noteBody)
      : fixed
        ? bakers.raster(kind, source, undefined, size)
        : bakers.raster(kind, source)
  ).catch(() => null);
  if (drawn === null) return null;
  const bytes = new Uint8Array(await drawn.blob.arrayBuffer());
  if (bytes.length === 0) return null;
  const alt = kind === 'mermaid' ? '図' : 'グラフ';
  // 🔴 縦横を固定したグラフは、焼いた幅で見せ、本文の幅を超えない(v4.2 PR-1)。⚠ 無指定は今までの字のまま
  // 🔴 囲みに書かず JSON の `"width": 320` だけで幅を決めたグラフも同じ(v4.2 PR-8)── 焼いた幅が基準(720)と
  //   違えば幅を添える。⚠ 添えないと PNG の画素(dpr 2 倍 = 640px)の幅で出て、指定の 2 倍に広がる。
  //   ⚠ 図(mermaid の PNG の代わり)は今までの字のまま(グラフの幅の指定ではない)。
  const sized = fixed || (kind !== 'mermaid' && Math.round(drawn.cssWidth) !== FIGURE_BASE_WIDTH);
  const style = sized ? ` style="width:${String(Math.round(drawn.cssWidth))}px;max-width:100%;height:auto"` : '';
  return `<img alt="${alt}"${style} src="data:image/png;base64,${toBase64(bytes)}">`;
}

/**
 * 本文の指紋(FNV-1a 32bit を 2 本 ── 鍵を短く保つため。暗号の強さは要らない)。
 * 🔴 GPU のグラフの鍵に添える(v4.2 PR-6)── 同じ `{ "source": "view:地域別" }` でも、ノートが違えば上流のデータが違う。
 */
export function noteBodyFingerprint(body: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ body.length;
  for (let i = 0; i < body.length; i += 1) {
    const c = body.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return `${a.toString(16)}${b.toString(16)}:${String(body.length)}`;
}

/** 器の鍵(種類・原文・縦横、GPU のグラフは本文の指紋も)。 */
function figureKey(kind: string, source: string, size: FenceSize, bodyPrint: string | null): string {
  const base = `${kind}\n${source}${sizeKey(size)}`;
  return kind === 'gpu-chart' && bodyPrint !== null ? `${base}\n@${bodyPrint}` : base;
}

/**
 * 本文の HTML の中の図・グラフの器を、絵にして置き換える。
 * @param cache 呼び出しをまたいで使い回す(同じ原文を 1 回しか描かない)。⚠ 値は絵の `<img>` か、描けなかった印(`null`)
 * @param noteBody そのノートの全文(v4.2 PR-6)。渡すと GPU のグラフへ添え、鍵にも本文の指紋を入れる
 *   (同じ `cache` を別のノートと共有しても、ノート内のデータを参照するグラフが混ざらない)。
 */
export async function bakeFigures(
  html: string,
  bakers: FigureBakers,
  cache: Map<string, string | null>,
  noteBody?: string,
): Promise<string> {
  if (!html.includes('-placeholder')) return html;
  const hits = [...html.matchAll(FIGURE_RE)];
  if (hits.length === 0) return html;
  const bodyPrint = noteBody === undefined || !html.includes('pkc-gpu-chart-placeholder') ? null : noteBodyFingerprint(noteBody);
  for (const m of hits) {
    const kind = m[1] as FigureKind;
    const source = unescapeAttr(m[2] ?? '');
    const size = sizeOfAttrs(m[3] ?? '');
    const key = figureKey(kind, source, size, bodyPrint);
    if (cache.has(key)) continue;
    cache.set(key, await bakeOne(kind, source, bakers, size, kind === 'gpu-chart' ? noteBody : undefined));
  }
  return html.replace(FIGURE_RE, (whole, kind: string, escaped: string, attrs: string) => {
    const img = cache.get(figureKey(kind, unescapeAttr(escaped), sizeOfAttrs(attrs), bodyPrint));
    if (img === undefined || img === null) return whole;
    return `<div class="pkc-${kind}-placeholder" data-pkc-figure-src="${escaped}" data-pkc-md-block-kind="${kind === 'gpu-chart' ? 'chart' : kind}" data-pkc-figure-baked="${kind}">${img}</div>`;
  });
}
