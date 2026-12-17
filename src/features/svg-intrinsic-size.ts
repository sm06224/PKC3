/**
 * 🔑 **SVG の本来の大きさ**を読み・書き込む純関数(DOM も IDB も触らない)。
 *
 * 画面の焼き(`adapter/ui/render/mermaid-raster.ts`)・拡大窓・閲覧用 HTML の書き出し
 * (`features/export/figure-bake.ts`)の 3 か所が同じ規則を使うので、ここ 1 か所に置く。
 */

/**
 * SVG の**本来の大きさ**を `viewBox` から読む。
 *
 * 🔴 **`img.naturalWidth` を信じない**(P8 段⑱ の変異試験で判明)。mermaid は
 * 既定で `width="100%" style="max-width: Npx"` を出すので、SVG を `Image` に
 * 読ませたときの自然幅は **`min(300, N)`** になる ── 300 は「大きさの分からない
 * 置換要素」に対するブラウザの既定値である。実測: 2 節点の図は 82px(max-width が
 * 効いて正しい)だが、24 節点の図も **300px**(既定値に頭打ち)になり、
 * **大きい図は 300px で焼いて引き伸ばす** = ぼやける、という壊れ方をしていた。
 * `viewBox` は図の実寸で必ず入っているので、そこから読む。
 */
export function svgViewBox(svg: string): { w: number; h: number } | null {
  const m = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/.exec(svg);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return { w, h };
}

/**
 * 🔴 **`<img>` へ渡す SVG に実寸を書き込む**(user 報告 2026-08-28 の直し)。
 *
 * ⚠ mermaid の SVG は `width="100%"` なので、**`<img>` が読む自然幅は 300px** になる
 *   (すぐ下の `rasterize` の注記に残っている実測値)。実寸で開く窓へそのまま渡すと、
 *   **巨大な図が 300px で開く** ── 「粗い」を直したつもりで「小さい」を作る。
 *
 * 🔑 だから `viewBox` の数を **`width` / `height` として書き戻す**。
 *
 * ⚠ **`rasterize` の「書き戻す必要は無い」と矛盾しない** ── あちらは
 *   **canvas に描くとき**の話で、描く大きさを呼び側が決めるので自然幅を読まない。
 *   こちらは **`<img>` が自然幅を読む**経路である(**経路が違う**)。
 *
 * ⚠ `viewBox` が読めない図は**触らない**(壊すより、そのまま渡すほうが安全)。
 */
export function svgWithIntrinsicSize(svg: string): string {
  const box = svgViewBox(svg);
  if (box === null) return svg;
  // ⚠ 根の `<svg …>` だけを見る(中の `<svg>` や文字列の中の `<svg` に当てない)
  const m = /<svg\b[^>]*>/.exec(svg);
  if (m === null) return svg;
  const tag = m[0];
  const sized = tag
    .replace(/\s(width|height)\s*=\s*"[^"]*"/g, '')
    .replace(/\s(width|height)\s*=\s*'[^']*'/g, '')
    .replace(/<svg\b/, `<svg width="${box.w}" height="${box.h}"`);
  return svg.slice(0, m.index) + sized + svg.slice(m.index + tag.length);
}
